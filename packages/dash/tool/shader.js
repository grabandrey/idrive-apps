/*
 * Dash: builds the fragment shader cluster-render runs for a layout (an `effect` layer, GLSL ES 1.00,
 * `varying vec2 v_uv` with its origin top-left). Every element's geometry is written into the source as
 * constants, so a layout is one shader; switching layouts builds a new one.
 *
 * Uniforms (view.js), the same for every layout, so the count never grows with the elements:
 *   u_ch    the channels' values: speed (km/h), rpm, coolant (C), oil (C)
 *   u_ok    1 where that value is live, 0 where it is missing or too old
 *   u_misc  x the redline (rpm), y the shift lights' flash (0/1)
 *   u_acc   the accent colour (the Colour setting)
 *   u_tex   the text (an r8 texture text.js fills; its colour per element is chosen here)
 *
 * Transparent wherever nothing is drawn: the cluster's own picture shows there.
 * Works in Node (module.exports) and in a browser (window.DASH_SHADER).
 */
(function (root) {
    var node = typeof module !== 'undefined' && module.exports;
    var LY = node ? require('./layouts.js') : root.DASH_LAYOUTS;
    var CH = node ? require('./channels.js') : root.DASH_CHANNELS;
    var FONT = node ? require('./font.js') : root.DASH_FONT;
    var VW = node ? require('./view.js') : root.DASH_VIEW;

    var SLOT = { speed: 'x', rpm: 'y', coolant: 'z', oil: 'w' };

    function f(n) { var s = String(Math.round(n * 10000) / 10000); return /[.e]/.test(s) ? s : s + '.0'; }
    function v2(x, y) { return 'vec2(' + f(x) + ', ' + f(y) + ')'; }
    function rgb(hex) {
        var n = parseInt(hex.slice(1), 16);
        return 'vec3(' + [n >> 16 & 255, n >> 8 & 255, n & 255].map(function (c) { return f(c / 255); }).join(', ') + ')';
    }
    function colour(name, layout) {
        if (name === 'accent') return 'u_acc';
        return rgb(name.charAt(0) === '#' ? name : layout.colors[name]);
    }

    /* the warn point as GLSL: the redline uniform for rpm when the layout sets none, else a constant, or null */
    function warnOf(el) {
        if (el.warn !== null && el.warn !== undefined) return f(el.warn);
        if (!el.channel) return null;
        var w = CH.CHANNELS[el.channel].warn;
        if (w === 'redline') return 'u_misc.x';
        return w === null ? null : f(w);
    }

    /* how wide a text element can get: its widest text in its style, for the box its colour applies in */
    function measure(style, s, spacing) {
        var st = FONT[style], w = 0;
        for (var i = 0; i < s.length; i++) { var g = st.glyphs[s[i]] || st.glyphs[' ']; w += g[0] + (i < s.length - 1 ? spacing || 0 : 0); }
        return w;
    }
    function widest(style, s, spacing) {
        var a = CH.tokens(s, { speedUnit: 'kmh', tempUnit: 'C' }), b = CH.tokens(s, { speedUnit: 'mph', tempUnit: 'F' });
        return Math.max(measure(style, a, spacing), measure(style, b, spacing));
    }
    /* how far the glyphs of s reach above (top, negative) and below (bottom) the baseline */
    function vext(style, s) {
        var st = FONT[style], top = 0, bottom = 0;
        for (var i = 0; i < s.length; i++) {
            var g = st.glyphs[s[i]];
            if (!g || !g[4]) continue;
            top = Math.min(top, g[2]); bottom = Math.max(bottom, g[2] + g[4]);
        }
        return { top: top, bottom: bottom };
    }
    function textBox(el) {
        var w, style = el.style, v;
        if (el.type === 'number') {
            w = measure(style, '0', 0) * CH.CHANNELS[el.channel].chars + 2;
            v = vext(style, '0123456789');
            if (el.suffix) {
                w += 4 + widest(el.suffixStyle, el.suffix, 0);
                var sv = vext(el.suffixStyle, CH.tokens(el.suffix, { speedUnit: 'kmh', tempUnit: 'C' }) + CH.tokens(el.suffix, { speedUnit: 'mph', tempUnit: 'F' }));
                v = { top: Math.min(v.top, sv.top), bottom: Math.max(v.bottom, sv.bottom) };
            }
        } else if (el.type === 'gear') { w = measure(style, 'M', 0); v = vext(style, 'PRNDSM0123456789'); }
        else {
            w = widest(style, el.text, el.spacing);
            v = vext(style, CH.tokens(el.text, { speedUnit: 'kmh', tempUnit: 'C' }) + CH.tokens(el.text, { speedUnit: 'mph', tempUnit: 'F' }));
        }
        var x0 = el.align === 'center' ? el.x - w / 2 : el.align === 'right' ? el.x - w : el.x;
        return { x0: x0 - 4, x1: x0 + w + 4, y0: el.y + v.top - 3, y1: el.y + v.bottom + 3 };
    }

    var LIB = [
        'float aa(float d) { return 1.0 - smoothstep(-0.75, 0.75, d); }',
        'void over(inout vec3 col, inout float a, vec3 c, float m) { col = mix(col, c, m); a = max(a, m); }',
        'float sdBox(vec2 p, vec2 b, float r) {',
        '    vec2 q = abs(p) - b + r;',
        '    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;',
        '}',
        '/* px from a point at angle rel (deg) on radius L to the angular interval [a0, a1] (negative inside) */',
        'float angD(float rel, float a0, float a1, float L) {',
        '    float x = abs(rel - (a0 + a1) * 0.5);',
        '    x = min(x, 360.0 - x);',
        '    return (x - (a1 - a0) * 0.5) * 0.0174533 * L;',
        '}',
        '',
        '/* a dial: track, fill to the value (warn colour past the warn point), major and minor ticks with their',
        '   outer end at TR, a red zone outside; TRK / FIL 0 leave the track / the fill out */',
        'void arc(vec2 q, float R, float HW, float START, float SWEEP, float NT, float MINOR, float TR, float TL, float TRK, float FIL,',
        '         float v, float ok, float mn, float mx, float warnV, float hasWarn, vec3 fc, inout vec3 col, inout float a) {',
        '    float L = length(q);',
        '    if (L > max(R + HW, TR) + 12.0 || L < min(R - HW, TR - TL) - 4.0) return;',
        '    float rel = mod(degrees(atan(q.x, -q.y)) - START, 360.0);',
        '    float dr = abs(L - R) - HW;',
        '    if (TRK > 0.5) over(col, a, TRACK, aa(max(dr, angD(rel, 0.0, SWEEP, L))));',
        '    float wf = hasWarn > 0.5 ? clamp((warnV - mn) / (mx - mn), 0.0, 1.0) : 2.0;',
        '    float rr = (TRK > 0.5 || FIL > 0.5) ? R + HW + 5.0 : TR + 5.0;',
        '    if (wf < 0.999) over(col, a, WARN, aa(max(abs(L - rr) - 1.5, angD(rel, wf * SWEEP, SWEEP, L))) * 0.9);',
        '    float fr = clamp((v - mn) / (mx - mn), 0.0, 1.0);',
        '    if (FIL > 0.5 && ok > 0.5 && fr > 0.001) over(col, a, (hasWarn > 0.5 && v >= warnV) ? WARN : fc, aa(max(dr, angD(rel, 0.0, fr * SWEEP, L))));',
        '    if (NT > 1.5) {',
        '        float NS = (NT - 1.0) * (MINOR + 1.0);',
        '        float rs = rel > SWEEP + (360.0 - SWEEP) * 0.5 ? rel - 360.0 : rel;',
        '        float tt = rs / SWEEP * NS;',
        '        float k = floor(tt + 0.5);',
        '        if (k >= 0.0 && k <= NS) {',
        '            float major = mod(k, MINOR + 1.0) < 0.5 ? 1.0 : 0.0;',
        '            float len = major > 0.5 ? TL : TL * 0.5;',
        '            float off = (tt - k) * SWEEP / NS * 0.0174533 * L;',
        '            float dt = max(abs(off) - (major > 0.5 ? 1.3 : 0.8), abs(L - (TR - len * 0.5)) - len * 0.5);',
        '            vec3 tcol = (wf < 0.999 && k / NS >= wf - 0.001) ? WARN : (major > 0.5 ? TEXT : DIM);',
        '            over(col, a, tcol, aa(dt) * (major > 0.5 ? 0.95 : 0.6));',
        '        }',
        '    }',
        '}',
        '',
        '/* a needle from R0 to R1, thinner to its tip, with a soft glow and a fading trail of TRAIL degrees behind it */',
        'void needle(vec2 q, float R0, float R1, float W, float START, float SWEEP, float v, float ok, float mn, float mx,',
        '            float TRAIL, vec3 c, inout vec3 col, inout float a) {',
        '    float L = length(q);',
        '    if (L > R1 + 14.0) return;',
        '    float fr = ok > 0.5 ? clamp((v - mn) / (mx - mn), 0.0, 1.0) : 0.0;',
        '    float th = radians(START + fr * SWEEP);',
        '    vec2 dir = vec2(sin(th), -cos(th));',
        '    float along = dot(q, dir);',
        '    float side = abs(q.x * dir.y - q.y * dir.x);',
        '    float hw = mix(W * 0.5, W * 0.22, clamp((along - R0) / max(R1 - R0, 1.0), 0.0, 1.0));',
        '    float d = max(side - hw, max(R0 - along, along - R1));',
        '    if (TRAIL > 0.5 && ok > 0.5 && L > R0 && L < R1) {',
        '        float behind = fr * SWEEP - mod(degrees(atan(q.x, -q.y)) - START, 360.0);',
        '        if (behind > 0.0 && behind < TRAIL) { float k = 1.0 - behind / TRAIL; over(col, a, c, k * k * 0.32 * smoothstep(R0, R1, L)); }',
        '    }',
        '    float m = ok > 0.5 ? 1.0 : 0.35;',
        '    over(col, a, c, exp(-max(d, 0.0) / 5.0) * 0.45 * (1.0 - aa(d)) * m);',
        '    over(col, a, mix(c, vec3(1.0), 0.15), aa(d) * m);',
        '}',
        '',
        '/* a rounded translucent panel, a little lighter at its top, with a fine light border */',
        'void card(vec2 p, vec2 c, vec2 hb, float RAD, vec3 fc, float OP, float BRD, inout vec3 col, inout float a) {',
        '    vec2 q = p - c;',
        '    if (abs(q.x) > hb.x + 3.0 || abs(q.y) > hb.y + 3.0) return;',
        '    float d = sdBox(q, hb, RAD);',
        '    over(col, a, fc * (1.0 + 0.22 * clamp(-q.y / hb.y, -1.0, 1.0)), aa(d) * OP);',
        '    if (BRD > 0.5) over(col, a, vec3(1.0), aa(abs(d + 0.75) - 0.6) * 0.13);',
        '}',
        '',
        '/* a dial face (darker to its edge with GLOW), or a ring RING px wide */',
        'void circle(vec2 q, float R, float RING, vec3 fc, float OP, float GLOW, inout vec3 col, inout float a) {',
        '    float L = length(q);',
        '    if (L > R + RING + 3.0) return;',
        '    if (RING > 0.0) { over(col, a, fc, aa(abs(L - R) - RING * 0.5) * OP); return; }',
        '    over(col, a, GLOW > 0.5 ? fc * mix(1.6, 0.3, pow(L / R, 1.6)) : fc, aa(L - R) * OP);',
        '}',
        '',
        '/* a horizontal bar: track (in segments when SEG > 0), fill, a warn tick */',
        'void bar(vec2 p, float X, float Y, float BW, float BH, float SEG, float v, float ok, float mn, float mx,',
        '         float warnV, float hasWarn, vec3 fc, inout vec3 col, inout float a) {',
        '    vec2 q = p - vec2(X + BW * 0.5, Y + BH * 0.5);',
        '    if (abs(q.x) > BW * 0.5 + 8.0 || abs(q.y) > BH * 0.5 + 10.0) return;',
        '    float m = aa(sdBox(q, vec2(BW, BH) * 0.5, min(BH * 0.5, 3.0)));',
        '    if (SEG > 0.5) {',
        '        float sw = BW / SEG, sx = mod(p.x - X, sw);',
        '        if (p.x > X + 2.0 && p.x < X + BW - 2.0) m *= smoothstep(1.0, 2.0, min(sx, sw - sx));',
        '    }',
        '    over(col, a, TRACK, m);',
        '    float fr = clamp((v - mn) / (mx - mn), 0.0, 1.0);',
        '    if (ok > 0.5) over(col, a, (hasWarn > 0.5 && v >= warnV) ? WARN : fc, m * aa(p.x - (X + fr * BW)));',
        '    float wf = hasWarn > 0.5 ? clamp((warnV - mn) / (mx - mn), 0.0, 1.0) : 2.0;',
        '    if (wf < 0.999) over(col, a, WARN, aa(max(abs(p.x - (X + wf * BW)) - 1.0, abs(q.y) - BH * 0.5 - 5.0)));',
        '}',
        '',
        '/* shift lights: N dots, green, amber, red, lit over the band before the redline; all flash past it */',
        'void shift(vec2 p, float X, float Y, float SW, float N, float SZ, float band, inout vec3 col, inout float a) {',
        '    if (abs(p.y - Y) > SZ + 8.0 || p.x < X - SZ - 8.0 || p.x > X + SW + SZ + 8.0) return;',
        '    float sp = SW / (N - 1.0);',
        '    float k = clamp(floor((p.x - X) / sp + 0.5), 0.0, N - 1.0);',
        '    float d = length(p - vec2(X + k * sp, Y)) - SZ;',
        '    float pos = k / (N - 1.0);',
        '    vec3 lc = pos < 0.4 ? GREEN : pos < 0.75 ? AMBER : WARN;',
        '    float fr = clamp((u_ch.y - (u_misc.x - band)) / band, 0.0, 1.0);',
        '    float lit = u_ok.y > 0.5 && fr * N >= k + 0.999 ? 1.0 : 0.0;',
        '    if (u_ok.y > 0.5 && u_ch.y >= u_misc.x) { lit = u_misc.y; lc = WARN; }',
        '    over(col, a, TRACK, aa(d));',
        '    over(col, a, lc, aa(d) * lit);',
        '    over(col, a, lc, exp(-max(d, 0.0) / 4.0) * 0.45 * lit * (1.0 - aa(d)));',
        '}',
        '',
        'void segment(vec2 p, vec2 a0, vec2 a1, float hw, vec3 c, inout vec3 col, inout float a) {',
        '    vec2 pa = p - a0, ba = a1 - a0;',
        '    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.0001), 0.0, 1.0);',
        '    over(col, a, c, aa(length(pa - ba * h) - hw));',
        '}',
    ];

    /* the GLSL for one layout (validated by layouts.js) */
    function build(layout) {
        var body = [], text = [];
        layout.elements.forEach(function (el, i) {
            var c = el.channel && SLOT[el.channel];
            var v = c ? 'u_ch.' + c : '', ok = c ? 'u_ok.' + c : '';
            var w = el.channel || el.warn !== undefined ? warnOf(el) : null;
            var warnArgs = w === null ? '0.0, 0.0' : w + ', 1.0';
            var line = '    /* ' + i + ' ' + el.type + (el.channel ? ' ' + el.channel : '') + ' */ ';
            if (el.type === 'arc') {
                var tickR = el.tickR === null || el.tickR === undefined ? el.r - el.width / 2 - 7 : el.tickR;
                body.push(line + 'arc(p - ' + v2(el.cx, el.cy) + ', ' + [f(el.r), f(el.width / 2), f(el.start), f(el.sweep), f(el.ticks),
                    f(el.minor), f(tickR), f(el.tickLen), f(el.track ? 1 : 0), f(el.fill ? 1 : 0),
                    v, ok, f(el.min), f(el.max), warnArgs, colour(el.color, layout)].join(', ') + ', col, a);');
            } else if (el.type === 'needle') {
                body.push(line + 'needle(p - ' + v2(el.cx, el.cy) + ', ' + [f(el.inner), f(el.r), f(el.width), f(el.start), f(el.sweep),
                    v, ok, f(el.min), f(el.max), f(el.trail), colour(el.color, layout)].join(', ') + ', col, a);');
            } else if (el.type === 'card') {
                body.push(line + 'card(p, ' + v2(el.x + el.w / 2, el.y + el.h / 2) + ', ' + v2(el.w / 2, el.h / 2) + ', ' +
                    [f(Math.min(el.radius, el.w / 2, el.h / 2)), colour(el.color, layout), f(el.opacity), f(el.border ? 1 : 0)].join(', ') + ', col, a);');
            } else if (el.type === 'circle') {
                body.push(line + 'circle(p - ' + v2(el.cx, el.cy) + ', ' + [f(el.r), f(el.ring), colour(el.color, layout), f(el.opacity), f(el.glow ? 1 : 0)].join(', ') + ', col, a);');
            } else if (el.type === 'scale') {
                VW.scalePoints(el).forEach(function (pt) {
                    var hw = measure(el.style, pt.text, 0) / 2 + 4, ve = vext(el.style, pt.text);
                    var inB = 'p.x > ' + f(pt.x - hw) + ' && p.x < ' + f(pt.x + hw) + ' && p.y > ' + f(pt.y + ve.top - 3) + ' && p.y < ' + f(pt.y + ve.bottom + 3);
                    var red = w !== null ? ' && ' + f(pt.v) + ' >= ' + w + ' - 0.5' : '';
                    text.push('    if (' + inB + ') tc = ' + colour(el.color, layout) + ';');
                    if (red) text.push('    if (' + inB + red + ') tc = WARN;');
                });
            } else if (el.type === 'bar') {
                body.push(line + 'bar(p, ' + [f(el.x), f(el.y), f(el.w), f(el.h), f(el.segments), v, ok, f(el.min), f(el.max),
                    warnArgs, colour(el.color, layout)].join(', ') + ', col, a);');
            } else if (el.type === 'shift') {
                body.push(line + 'shift(p, ' + [f(el.x), f(el.y), f(el.w), f(el.count), f(el.size), f(el.band)].join(', ') + ', col, a);');
            } else if (el.type === 'line') {
                body.push(line + 'segment(p, ' + v2(el.x0, el.y0) + ', ' + v2(el.x1, el.y1) + ', ' + f(el.width / 2) + ', ' + colour(el.color, layout) + ', col, a);');
            } else {
                var b = textBox(el);
                var inBox = 'p.x > ' + f(b.x0) + ' && p.x < ' + f(b.x1) + ' && p.y > ' + f(b.y0) + ' && p.y < ' + f(b.y1);
                text.push('    if (' + inBox + ') tc = ' + colour(el.color, layout) + ';');
                if (el.type === 'number' && w !== null) text.push('    if (' + inBox + ' && ' + ok + ' > 0.5 && ' + v + ' >= ' + w + ') tc = WARN;');
            }
        });
        return [
            'precision mediump float;',
            'varying vec2 v_uv;',
            'uniform vec2 u_size;',
            'uniform vec4 u_ch;',
            'uniform vec4 u_ok;',
            'uniform vec4 u_misc;',
            'uniform vec3 u_acc;',
            'uniform sampler2D u_tex;',
            '',
            '/* layout ' + layout.id + ' */',
            'const vec3 TEXT = ' + rgb(layout.colors.text) + ';',
            'const vec3 DIM = ' + rgb(layout.colors.dim) + ';',
            'const vec3 TRACK = ' + rgb(layout.colors.track) + ';',
            'const vec3 WARN = ' + rgb(layout.colors.warn) + ';',
            'const vec3 GREEN = vec3(0.20, 0.85, 0.35);',
            'const vec3 AMBER = vec3(1.0, 0.70, 0.10);',
            '',
        ].concat(LIB, [
            '',
            'void main() {',
            '    vec2 p = v_uv * u_size;',
            '    vec3 col = vec3(0.0);',
            '    float a = 0.0;',
        ], body, [
            '',
            '    /* text: each element\'s colour inside its box, warn colour on a warned value */',
            '    vec3 tc = TEXT;',
        ], text, [
            '    over(col, a, tc, texture2D(u_tex, v_uv).r);',
            '',
            '    /* straight alpha (cluster-render blends that way): over() mixed col from black where nothing',
            '       was under it, so take that back out, or edges and faint text come out too dark */',
            '    gl_FragColor = vec4(a > 0.001 ? min(col / a, vec3(1.0)) : vec3(0.0), a);',
            '}',
        ]).join('\n');
    }

    var API = { build: build, textBox: textBox };
    if (node) module.exports = API;
    else root.DASH_SHADER = API;
})(this);
