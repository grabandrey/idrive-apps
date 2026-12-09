/*
 * Vitals: the fragment shader cluster-render runs for the widget (an `effect` layer,
 * GLSL ES 1.00, `varying vec2 v_uv` with its origin top-left). It draws every shape:
 * the three round gauges (water, engine oil, boost), the divider and the car seen from above; the text comes from two
 * 8-bit textures text.js fills (u_texV: values in white, u_texL: labels in grey).
 * The geometry comes from layout.js, written into the source as constants.
 *
 * The widget has no backdrop: alpha is 0 wherever nothing is drawn.
 *
 * Uniforms (view.js): u_size, u_accA/u_accB (the fill's two ends), u_cool/u_oil/u_boost
 * (fraction, valid, warn), u_warnAt (the warn points as fractions, 2 for none), samplers u_texV and u_texL
 * (text) and u_car (the car seen from above).
 *
 * Works in Node (module.exports) and in a browser (window.VITALS_SHADER).
 */
(function (root) {
    var L = typeof module !== 'undefined' && module.exports ? require('./layout.js') : root.VITALS_LAYOUT;

    function f(n) { var s = String(n); return s.indexOf('.') < 0 && s.indexOf('e') < 0 ? s + '.0' : s; }
    function v2(x, y) { return 'vec2(' + f(x) + ', ' + f(y) + ')'; }

    var UNI = { coolant: 'u_cool', oil: 'u_oil', boost: 'u_boost' };
    var WARN = { coolant: 'x', oil: 'y', boost: 'z' };

    function build() {
        var G = L.dial, D = L.divider;
        var dial = function (g) {
            var segs = Math.round((g.max - g.min) / g.step);
            return '    dial(p - ' + v2(g.cx, g.cy) + ', ' + f(segs) + ', ' + UNI[g.key] + ', u_warnAt.' + WARN[g.key] + ', col, a);';
        };
        return [
            'precision mediump float;',
            'varying vec2 v_uv;',
            'uniform vec2 u_size;',
            'uniform vec3 u_accA;',
            'uniform vec3 u_accB;',
            'uniform vec3 u_cool;',
            'uniform vec3 u_oil;',
            'uniform vec3 u_boost;',
            'uniform vec3 u_warnAt;',
            'uniform sampler2D u_texV;',
            'uniform sampler2D u_texL;',
            'uniform sampler2D u_car;',
            '',
            'const float R = ' + f(G.r) + ';',
            'const float RW = ' + f(G.w / 2) + ';',
            'const float START = ' + f(G.start) + ';',
            'const float SWEEP = ' + f(G.sweep) + ';',
            'const float ARC = ' + f(G.r * G.sweep * Math.PI / 180) + ';            /* the length of the ring, px */',
            'const float GAP = ' + f(G.gap) + ';',
            'const vec3 TRACK = vec3(0.150, 0.158, 0.178);',
            'const vec3 RED = vec3(0.90, 0.17, 0.12);',
            '',
            'float aa(float d) { return 1.0 - smoothstep(-0.75, 0.75, d); }',
            'void over(inout vec3 col, inout float a, vec3 c, float m) { col = mix(col, c, m); a = max(a, m); }',
            'float sdBox(vec2 p, vec2 b, float r) {',
            '    vec2 q = abs(p) - b + r;',
            '    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;',
            '}',
            '',
            '/* a round gauge centred at q = 0: a 270-degree ring of segments (track), its fill (the accent,',
            '   all red when warned) with a soft glow at its end, the warn tick and a thin red arc beyond it.',
            '   Distances are worked out along the ring (u: px from its start) and across it (rr - R). */',
            'void dial(vec2 q, float segs, vec3 g, float warnAt, inout vec3 col, inout float a) {',
            '    float rr = length(q);',
            '    if (rr < R - RW - 14.0 || rr > R + RW + 14.0) return;',
            '    float th = degrees(atan(q.y, q.x));                    /* y down: clockwise */',
            '    float deg = mod(th - START + 765.0, 360.0) - 45.0;      /* -45 .. 315: the opening split at its middle */',
            '    float u = radians(deg) * R;',
            '    float dr = abs(rr - R) - RW;',
            '    float m = aa(max(dr, max(-u, u - ARC)));',
            '    float seg = ARC / segs;',
            '    float su = mod(u + GAP * 0.5, seg);',
            '    float gap = (u > GAP && u < ARC - GAP) ? 1.0 - smoothstep(GAP - 0.6, GAP + 0.6, su) : 0.0;',
            '    m *= 1.0 - gap;',
            '    over(col, a, TRACK, m * 0.9);',
            '    float t = u / ARC;',
            '    if (g.y > 0.5 && g.x > 0.002) {',
            '        vec3 fill = g.z > 0.5 ? RED : mix(u_accA, u_accB, clamp(t / max(g.x, 0.001), 0.0, 1.0));',
            '        float fu = g.x * ARC;',
            '        over(col, a, fill, m * aa(u - fu));',
            '        float glow = exp(-max(length(vec2(max(u - fu, 0.0), (rr - R) * 1.3)) - RW, 0.0) / 6.0) * 0.45 * (1.0 - aa(max(dr, -u)));',
            '        over(col, a, fill, glow * step(0.0, u) * step(u, fu + 14.0));',
            '    }',
            '    if (warnAt <= 1.0) {',
            '        float wu = warnAt * ARC;',
            '        float ro = R + RW + 5.0;',
            '        if (u >= wu && u <= ARC) over(col, a, RED * 0.85, aa(abs(rr - ro) - 0.9));',
            '        over(col, a, RED, aa(max(abs(u - wu) - 1.2, abs(rr - R - 2.5) - RW - 3.5)) * 0.95);',
            '    }',
            '}',
            '',
            'void main() {',
            '    vec2 p = v_uv * u_size;',
            '    vec3 col = vec3(0.0);',
            '    float a = 0.0;',
            '',
            L.gauges.map(dial).join('\n'),
            '',
            '    /* the divider, fading at its ends */',
            '    float dx = clamp(min(p.x - ' + f(D.x0) + ', ' + f(D.x1) + ' - p.x) / 60.0, 0.0, 1.0);',
            '    over(col, a, vec3(0.30, 0.31, 0.34), aa(abs(p.y - ' + f(D.y) + ') - 0.5) * dx);',
            '',
            '    /* the car seen from above; the tyre readings are beside its wheels */',
            '    vec2 cu = (p - ' + v2(L.car.x, L.car.y) + ') / ' + v2(L.car.w, L.car.h) + ';',
            '    if (cu.x >= 0.0 && cu.x <= 1.0 && cu.y >= 0.0 && cu.y <= 1.0) { vec4 cc = texture2D(u_car, cu); over(col, a, cc.rgb, cc.a); }',
            '',
            '    /* text: labels grey, values white (red on a warned bar) */',
            '    float tl = texture2D(u_texL, v_uv).r;',
            '    over(col, a, vec3(0.56, 0.58, 0.62), tl);',
            '    float tv = texture2D(u_texV, v_uv).r;',
            '    vec3 vc = vec3(0.97);',
            L.gauges.map(function (g) {
                return '    if (' + UNI[g.key] + '.z > 0.5 && length(p - ' + v2(g.cx, g.cy) + ') < ' + f(G.r - G.w / 2 - 2) + ') vc = vec3(1.0, 0.42, 0.36);';
            }).join('\n'),
            '    over(col, a, vc, tv);',
            '',
            '    /* straight alpha (cluster-render blends that way): over() mixed col from black where nothing',
            '       was under it, so take that back out, or edges and faint text come out too dark */',
            '    gl_FragColor = vec4(a > 0.001 ? min(col / a, vec3(1.0)) : vec3(0.0), a);',
            '}',
        ].join('\n');
    }

    var API = { build: build };
    if (typeof module !== 'undefined' && module.exports) module.exports = API;
    else root.VITALS_SHADER = API;
})(this);
