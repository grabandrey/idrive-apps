'use strict';
/*
 * Rear Camera: the app's screens, drawn by the head unit's renderer (gpu.js) over the HMI page. Pure: draw(rec, model)
 * records a frame (renderd draw ops) and returns what a tap can press. The recorder and glyph atlases are Light
 * Logger's (as AirPlay's). Tested and previewed on a desktop.
 *
 *   home     recording or not, the gear, the source, the storage; the newest clip; the buttons
 *   clips    the clips, newest first, eight a page
 *   play     one clip: play, back and forth, keep, delete (pressed twice)
 *   source   what each display plane showed in the last reverse: tap the one with the camera
 *   logs     the app's and the recorder's log, newest first
 *
 * Pictures are uploaded by the app under PIC ids: the newest clip's, a page's, the player's, the sources'.
 */
const FONT = require('./ui_font.js');

const OP = { CLEAR: 1, RECT: 2, RRECT: 4, RSTROKE: 5, GLYPHS: 11, QUAD: 15, IMAGE: 18 };


function pack(c) { return (((c[0] & 255) << 24) | ((c[1] & 255) << 16) | ((c[2] & 255) << 8) | (c[3] & 255)) >>> 0; }

/* ---- glyph atlases: one per style, packed in rows, built once ---- */
const atlases = {};
function atlas(style) {
    if (atlases[style]) return atlases[style];
    const f = FONT[style], AW = 1024, pad = 2;
    const glyphs = {};
    let x = pad, y = pad, rowH = 0;
    const place = [];
    Object.keys(f.glyphs).forEach((ch) => {
        const g = f.glyphs[ch], w = g[3], h = g[4];
        if (x + w + pad > AW) { x = pad; y += rowH + pad; rowH = 0; }
        place.push([ch, x, y]);
        glyphs[ch] = { adv: g[0], ox: g[1], oy: g[2], w: w, h: h, x: x, y: y };
        x += w + pad;
        rowH = Math.max(rowH, h);
    });
    let AH = 64;
    while (AH < y + rowH + pad) AH *= 2;
    const alpha = Buffer.alloc(AW * AH);
    place.forEach((p) => {
        const g = f.glyphs[p[0]], w = g[3], h = g[4];
        if (!w || !h) return;
        const src = Buffer.from(g[5], 'base64');
        for (let r = 0; r < h; r++) src.copy(alpha, (p[2] + r) * AW + p[1], r * w, r * w + w);
    });
    let id = 0;
    const key = 'ida_rearcam/' + style + '@' + f.px;
    for (let i = 0; i < key.length; i++) id = (Math.imul(id, 31) + key.charCodeAt(i)) >>> 0;
    atlases[style] = { id: (id | 1) >>> 0, w: AW, h: AH, alpha: alpha, glyphs: glyphs, px: f.px, ascent: f.ascent };
    return atlases[style];
}

/* ---- a frame's draw ops ---- */
class Recorder {
    constructor() { this.u = new Uint32Array(16384); this.f = new Float32Array(this.u.buffer); this.n = 0; this.atlases = []; this.images = []; }
    reset() { this.n = 0; this.atlases = []; this.images = []; return this; }
    /* an uploaded picture over x, y, w, h, corner radius r (op 18: x y w h r as floats, then the id) */
    image(id, x, y, w, h, r) {
        this._grow(7); const i = this.n, f = this.f;
        this.u[i] = OP.IMAGE; f[i + 1] = x; f[i + 2] = y; f[i + 3] = w; f[i + 4] = h; f[i + 5] = r || 0; this.u[i + 6] = id >>> 0;
        this.n += 7;
        if (this.images.indexOf(id) < 0) this.images.push(id);
        return this;
    }
    words() { return this.u.subarray(0, this.n); }
    _grow(k) {
        if (this.n + k <= this.u.length) return;
        const u = new Uint32Array(Math.max(this.u.length * 2, this.n + k));
        u.set(this.u.subarray(0, this.n));
        this.u = u; this.f = new Float32Array(u.buffer);
    }
    clear(c) { this._grow(2); this.u[this.n++] = OP.CLEAR; this.u[this.n++] = pack(c); return this; }
    rect(x, y, w, h, c) {
        if (!(w > 0 && h > 0)) return this;
        this._grow(6); const i = this.n, f = this.f;
        this.u[i] = OP.RECT; f[i + 1] = x; f[i + 2] = y; f[i + 3] = w; f[i + 4] = h; this.u[i + 5] = pack(c);
        this.n += 6; return this;
    }
    rrect(x, y, w, h, r, c) {
        if (!(w > 0 && h > 0)) return this;
        this._grow(7); const i = this.n, f = this.f;
        this.u[i] = OP.RRECT; f[i + 1] = x; f[i + 2] = y; f[i + 3] = w; f[i + 4] = h; f[i + 5] = r; this.u[i + 6] = pack(c);
        this.n += 7; return this;
    }
    stroke(x, y, w, h, r, width, c) {
        this._grow(8); const i = this.n, f = this.f;
        this.u[i] = OP.RSTROKE; f[i + 1] = x; f[i + 2] = y; f[i + 3] = w; f[i + 4] = h; f[i + 5] = r; f[i + 6] = width; this.u[i + 7] = pack(c);
        this.n += 8; return this;
    }
    /* a filled convex quad, points in order (a triangle: one point twice) */
    quad(pts, c) {
        this._grow(10); let i = this.n; const f = this.f;
        this.u[i++] = OP.QUAD;
        pts.forEach((p) => { f[i++] = p[0]; f[i++] = p[1]; });
        this.u[i++] = pack(c);
        this.n = i; return this;
    }
    width(style, s, spacing) {
        const a = atlas(style);
        let w = 0;
        for (const ch of String(s)) { const g = a.glyphs[ch] || a.glyphs['?']; if (g) w += g.adv; }
        return w + (spacing || 0) * Math.max(0, String(s).length - 1);
    }
    /* text, y the baseline; align 'left' | 'right' | 'center'; returns its width */
    text(style, s, x, y, c, align, spacing) {
        s = String(s);
        const a = atlas(style), sp = spacing || 0, w = this.width(style, s, sp);
        let pen = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
        const head = this.n;
        this._grow(4 + s.length * 8);
        let i = head + 4, cnt = 0;
        const f = this.f;
        for (const ch of s) {
            const g = a.glyphs[ch] || a.glyphs['?'];
            if (!g) continue;
            if (g.w && g.h) {
                f[i++] = Math.round(pen + g.ox); f[i++] = y + g.oy; f[i++] = g.w; f[i++] = g.h;
                f[i++] = g.x; f[i++] = g.y; f[i++] = g.x + g.w; f[i++] = g.y + g.h;
                cnt++;
            }
            pen += g.adv + sp;
        }
        if (cnt) {
            this.u[head] = OP.GLYPHS; this.u[head + 1] = a.id; this.u[head + 2] = pack(c); this.u[head + 3] = cnt;
            this.n = i;
            if (this.atlases.indexOf(a) < 0) this.atlases.push(a);
        }
        return w;
    }
}



const W = 2880, H = 764;
const C = {
    bg: [9, 11, 16, 255], card: [17, 20, 28, 255], line: [36, 41, 54, 255], tile: [25, 29, 40, 255],
    text: [242, 244, 248, 255], dim: [138, 147, 166, 255], faint: [86, 93, 110, 255],
    green: [60, 192, 122, 255], orange: [240, 160, 48, 255], red: [229, 67, 46, 255], accent: [30, 123, 224, 255],
    white: [255, 255, 255, 255], black: [0, 0, 0, 255], clear: [0, 0, 0, 0], control: [20, 24, 34, 200], controlOn: [30, 123, 224, 230],
};

/* s cut to fit maxW (with an ellipsis) */
function fit(rec, style, s, maxW) {
    s = String(s);
    if (rec.width(style, s) <= maxW) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (rec.width(style, s.slice(0, mid) + '...') <= maxW) lo = mid; else hi = mid - 1; }
    return s.slice(0, lo) + '...';
}

/* ---- the Logs screen: newest first, a page at a time ---- */
const LOG_PER_PAGE = 11;
const pad2 = (n) => (n < 10 ? '0' : '') + n;
function clock(t) { const d = new Date(t); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()); }
function logPages(n, per) { return Math.max(1, Math.ceil(n / (per || LOG_PER_PAGE))); }
function logLines(lines, page, per) {
    per = per || LOG_PER_PAGE;
    return (lines || []).slice().reverse().slice(page * per, page * per + per);
}
function logText(l) { return clock(l.t) + '  ' + (l.level === 'info' ? '' : l.level.toUpperCase() + '  ') + l.text; }

function pill(rec, m, targets, key, label, x, y, w, h, o) {
    o = o || {};
    const off = !!o.disabled;
    rec.rrect(x, y, w, h, Math.min(h / 2, 32), o.fill || (m.focus === key ? [33, 43, 64, 255] : C.tile));
    rec.text(o.style || 'body', label, x + w / 2, y + h / 2 + 12, off ? C.faint : (o.color || C.text), 'center');
    if (!off && m.pressed === key) rec.rrect(x, y, w, h, Math.min(h / 2, 32), [255, 255, 255, 30]);
    if (m.focus === key) rec.stroke(x, y, w, h, Math.min(h / 2, 32), 4, C.accent);
    if (!off) targets.push({ key: key, x: x, y: y, w: w, h: h });
}

function dot(rec, x, y, c) { rec.rrect(x - 9, y - 9, 18, 18, 9, c); }

/* one row of the home screen's status card */
function row(rec, x, y, w, label, value, state) {
    rec.text('small', label.toUpperCase(), x, y, C.faint, 'left', 3);
    dot(rec, x + 10, y + 42, state === 'ok' ? C.green : state === 'warn' ? C.orange : state === 'bad' ? C.red : C.faint);
    rec.text('body', fit(rec, 'body', value, w - 40), x + 34, y + 54, state === 'none' ? C.dim : C.text);
}

const PER_PAGE = 8;
const PIC = { last: 0x52430001, play: 0x52430002, clip: 0x52430010, source: 0x52430020 };

function duration(ms) { const s = Math.round((ms || 0) / 1000); return Math.floor(s / 60) + ':' + pad2(s % 60); }
/* "20261223-181500" -> "23.12.2026  18:15:00" */
function when(id) { const m = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/.exec(id || ''); return m ? m[3] + '.' + m[2] + '.' + m[1] + '  ' + m[4] + ':' + m[5] + ':' + m[6] : String(id || ''); }
function size(mb) { return mb >= 1000 ? (mb / 1024).toFixed(1) + ' GB' : Math.round(mb) + ' MB'; }
function clipPages(n) { return Math.max(1, Math.ceil(n / PER_PAGE)); }

/* a picture in a box, whole and centred; without one, a line of text */
function picture(rec, id, pic, b, none) {
    rec.rrect(b.x, b.y, b.w, b.h, 16, C.black);
    if (!pic) { rec.text('small', none, b.x + b.w / 2, b.y + b.h / 2 + 8, C.faint, 'center'); return; }
    const s = Math.min(b.w / pic.w, b.h / pic.h), w = Math.round(pic.w * s), h = Math.round(pic.h * s);
    rec.image(id, b.x + Math.round((b.w - w) / 2), b.y + Math.round((b.h - h) / 2), w, h, 0);
}
function pressed(rec, m, key, x, y, w, h, r) {
    if (m.pressed === key) rec.rrect(x, y, w, h, r, [255, 255, 255, 30]);
    if (m.focus === key) rec.stroke(x, y, w, h, r, 4, C.accent);
}
function title(rec, m, text) {
    const w = rec.text('title', text, 90, 86, C.text);
    if (m.note) rec.text('body', fit(rec, 'body', m.note, W - 90 - w - 150), 90 + w + 60, 84, m.warn ? C.orange : C.dim);
}

/* what it's doing, in words: [text, state] */
function status(m) {
    const t = m.tool;
    if (!t) return ['Rear Camera Recorder is not installed or not running', 'bad'];
    if (t.recording) return [t.manual ? 'Recording by hand' : 'Recording', 'rec'];
    if (t.problem) return [t.problem, 'bad'];
    if (t.waiting) return ['Waiting for the picture...', 'warn'];
    return t.auto ? ['Ready: records in reverse', 'ok'] : ['Off: only by hand', 'none'];
}
function sourceText(t) {
    if (!t) return ['', 'none'];
    if (t.source) return ['Plane ' + t.source.plane + ', picked by you', 'ok'];
    if (t.guess) return ['Plane ' + t.guess.plane + ', a guess: check it under Source', 'warn'];
    return ['Found the first time you reverse', 'none'];
}

function home(rec, m, targets) {
    title(rec, m, 'Rear Camera');
    const t = m.tool, S = { x: 90, y: 120, w: 900, h: 520 };
    rec.rrect(S.x, S.y, S.w, S.h, 28, C.card);
    const line = (j) => S.y + 60 + j * 120, x = S.x + 50, w = S.w - 80;
    const st = status(m), so = sourceText(t);
    row(rec, x, line(0), w, 'Recorder', st[0], st[1] === 'rec' ? 'bad' : st[1]);
    row(rec, x, line(1), w, 'Gear', m.reverse === true ? 'Reverse' : m.reverse === false ? 'Not in reverse' : 'Waiting for the car to say', m.reverse === null || m.reverse === undefined ? 'warn' : 'ok');
    row(rec, x, line(2), w, 'Source', so[0], so[1]);
    row(rec, x, line(3), w, 'Clips', t ? t.clips + (t.clips === 1 ? ' clip' : ' clips') + '  ·  ' + size(t.mb) + ' of ' + size(t.limitMB) : '', t ? 'ok' : 'none');

    const P = { x: 1020, y: 120, w: 900, h: 520 };
    rec.rrect(P.x, P.y, P.w, P.h, 28, C.card);
    picture(rec, PIC.last, m.last && m.last.pic, { x: P.x + 24, y: P.y + 24, w: P.w - 48, h: P.h - 110 }, t && t.clips ? 'Loading...' : 'No clips yet');
    if (m.last) {
        rec.text('body', when(m.last.id), P.x + 34, P.y + P.h - 32, C.text);
        rec.text('body', duration(m.last.ms), P.x + P.w - 34, P.y + P.h - 32, C.dim, 'right');
        targets.push({ key: 'rcLast', x: P.x, y: P.y, w: P.w, h: P.h });
        pressed(rec, m, 'rcLast', P.x, P.y, P.w, P.h, 28);
    }

    const bx = 1960, g = 24, bw = (W - 90 - bx - g) / 2, bh = 157;
    const b = (i, j, key, label, o) => pill(rec, m, targets, key, label, bx + j * (bw + g), 120 + i * (bh + g), bw, bh, o);
    b(0, 0, 'rcAuto', t && t.auto ? 'Auto: on' : 'Auto: off', { fill: t && t.auto ? C.accent : null, disabled: !t });
    b(0, 1, 'rcRecord', t && t.manual ? 'Stop' : 'Record now', { fill: t && t.manual ? [120, 34, 28, 255] : null, disabled: !t });
    b(1, 0, 'rcClips', 'Clips', { disabled: !t });
    b(1, 1, 'rcSource', 'Source', { disabled: !t });
    b(2, 0, 'rcUsb', t && t.copying ? 'Copying...' : 'Copy to USB', { disabled: !t || !t.clips || t.copying });
    b(2, 1, 'rcLogs', 'Logs');
    rec.text('small', 'An extra, not a safety system: watch your surroundings when you reverse. Records only while the car shows the camera.', 90, 700, C.faint);
}

/* eight tiles: { key, pic, label, right, on } */
function tiles(rec, m, targets, list, id, none) {
    const g = 24, w = (W - 180 - 3 * g) / 4, h = 262;
    list.forEach((c, i) => {
        const x = 90 + (i % 4) * (w + g), y = 116 + Math.floor(i / 4) * (h + 20);
        rec.rrect(x, y, w, h, 20, c.on ? [33, 43, 64, 255] : C.card);
        picture(rec, id + i, c.pic, { x: x + 12, y: y + 12, w: w - 24, h: h - 66 }, c.why || none);
        rec.text('small', fit(rec, 'small', c.label, w - 180), x + 18, y + h - 20, C.text);
        rec.text('small', c.right, x + w - 18, y + h - 20, c.on ? C.accent : C.dim, 'right');
        if (c.on) rec.stroke(x, y, w, h, 20, 4, C.accent);
        if (!c.key) return;
        pressed(rec, m, c.key, x, y, w, h, 20);
        targets.push({ key: c.key, x: x, y: y, w: w, h: h });
    });
}
function foot(rec, m, targets, list) {
    let x = W - 90;
    list.slice().reverse().forEach((b) => { x -= b[2]; pill(rec, m, targets, b[0], b[1], x, 688, b[2], 64, b[3]); x -= 20; });
}

function clips(rec, m, targets) {
    title(rec, m, 'Clips');
    const all = m.clips || [], pages = clipPages(all.length), page = Math.min(m.page || 0, pages - 1);
    if (!all.length) rec.text('body', 'No clips yet. They come when you reverse with Auto on.', 90, 200, C.dim);
    tiles(rec, m, targets, all.slice(page * PER_PAGE, page * PER_PAGE + PER_PAGE).map((c, i) => ({
        key: 'rcC_' + c.id, pic: m.pics && m.pics[i], label: when(c.id), right: (c.kept ? 'kept  ' : '') + duration(c.ms),
    })), PIC.clip, 'Loading...');
    rec.text('small', 'Page ' + (page + 1) + ' of ' + pages + '  ·  newest first', 90, 730, C.faint);
    foot(rec, m, targets, [['rcOlder', 'Older', 200, { disabled: page >= pages - 1 }], ['rcNewer', 'Newer', 200, { disabled: page <= 0 }],
        ['rcUsb', m.tool && m.tool.copying ? 'Copying...' : 'Copy to USB', 320, { disabled: !all.length || !m.tool || m.tool.copying }], ['rcClose', 'Back', 220]]);
}

const PLAY = { x: 0, y: 0, w: 2400, h: 690 };
function play(rec, m, targets) {
    const p = m.play || {}, c = p.clip || {};
    rec.rect(PLAY.x, PLAY.y, PLAY.w, H, C.black);
    if (m.parked !== true) rec.text('strong', 'Clips play only while parked', PLAY.w / 2, PLAY.h / 2, C.dim, 'center');
    else if (p.pic) {
        const s = Math.min(PLAY.w / p.pic.w, PLAY.h / p.pic.h), w = Math.round(p.pic.w * s), h = Math.round(p.pic.h * s);
        rec.image(PIC.play, Math.round((PLAY.w - w) / 2), Math.round((PLAY.h - h) / 2), w, h, 0);
    } else rec.text('strong', p.error || 'Loading...', PLAY.w / 2, PLAY.h / 2, C.dim, 'center');
    const bx = 330, bw = PLAY.w - 2 * bx, at = c.ms ? Math.min(1, p.ms / c.ms) : 0;
    rec.text('small', duration(p.ms), bx - 24, 738, C.text, 'right');
    rec.rrect(bx, 724, bw, 10, 5, C.line);
    rec.rrect(bx, 724, Math.max(10, bw * at), 10, 5, C.accent);
    rec.text('small', duration(c.ms), bx + bw + 24, 738, C.dim);
    targets.push({ key: 'rcSeek', x: bx, y: 694, w: bw, h: 70 });

    const x = PLAY.w + 40, w = W - 90 - x, h = 92, y = (i) => 96 + i * (h + 16);
    rec.text('small', fit(rec, 'small', when(c.id), w), x, 58, C.text);
    pill(rec, m, targets, 'rcPlay', p.playing ? 'Pause' : 'Play', x, y(0), w, h, { fill: C.accent, disabled: m.parked !== true });
    pill(rec, m, targets, 'rcBack5', '- 5 s', x, y(1), (w - 16) / 2, h);
    pill(rec, m, targets, 'rcFwd5', '+ 5 s', x + (w + 16) / 2, y(1), (w - 16) / 2, h);
    pill(rec, m, targets, 'rcKeep', c.kept ? 'Kept (let go)' : 'Keep', x, y(2), w, h, { fill: c.kept ? [33, 43, 64, 255] : null });
    pill(rec, m, targets, 'rcDelete', p.sure ? 'Delete? Again' : 'Delete', x, y(3), w, h, { fill: p.sure ? [120, 34, 28, 255] : null });
    pill(rec, m, targets, 'rcClose', 'Back', x, y(4) + 20, w, h);
}

function source(rec, m, targets) {
    title(rec, m, 'Source');
    const l = m.looks || [], t = m.tool || {};
    if (!l.length) {
        rec.text('body', 'Put the car in reverse for a few seconds, with the camera on the screen, then come back here.', 90, 200, C.text);
        rec.text('body', 'You\'ll see a picture of each part of the display: tap the one that shows the camera.', 90, 256, C.dim);
    } else if (!m.note) rec.text('body', 'From the last time in reverse: tap the picture with the camera.', 420, 84, C.dim);
    tiles(rec, m, targets, l.slice(0, PER_PAGE).map((x, i) => {
        const on = !!t.source && t.source.card === x.card && t.source.plane === x.plane;
        return { key: x.ok ? 'rcS_' + i : null, pic: m.pics && m.pics[i], label: x.text, right: on ? 'picked' : x.guess ? 'guess' : '', on: on, why: x.why ? fit(rec, 'small', x.why, 560) : null };
    }), PIC.source, 'Loading...');
    foot(rec, m, targets, [['rcGuess', 'Let it guess', 320, { disabled: !t.source }], ['rcClose', 'Back', 220]]);
}

function logs(rec, m, targets) {
    rec.text('title', 'Rear Camera', 90, 86, C.text);
    rec.text('head', 'LOGS', 90 + rec.width('title', 'Rear Camera') + 50, 84, C.faint, 'left', 6);
    const L = { x: 90, y: 120, w: W - 180, h: 520 };
    rec.rrect(L.x, L.y, L.w, L.h, 28, C.card);
    const all = m.logs || [];
    const pages = logPages(all.length), page = Math.min(m.logPage || 0, pages - 1);
    const lines = logLines(all, page);
    if (!lines.length) rec.text('body', 'Nothing logged yet.', L.x + 44, L.y + 80, C.dim);
    lines.forEach((l, i) => {
        const y = L.y + 62 + i * 44;
        rec.text('small', clock(l.t), L.x + 44, y, C.faint);
        const col = l.level === 'error' ? C.red : l.level === 'warn' ? C.orange : C.dim;
        rec.text('small', fit(rec, 'small', l.text, L.w - 260), L.x + 190, y, col);
        if (i < lines.length - 1) rec.rect(L.x + 44, y + 15, L.w - 88, 1, C.line);
    });
    rec.text('small', 'Page ' + (page + 1) + ' of ' + pages + '  ·  newest first  ·  also in rearcam.log', L.x, 700, C.faint);
    foot(rec, m, targets, [['rcOlder', 'Older', 200], ['rcNewer', 'Newer', 200], ['rcClose', 'Close', 220]]);
}

/* model.view: 'home' | 'clips' | 'play' | 'source' | 'logs'. Returns { rec, targets: [{ key, x, y, w, h }] } */
function draw(rec, m) {
    rec.reset();
    const targets = [];
    rec.clear(C.bg);
    ({ clips: clips, play: play, source: source, logs: logs }[m.view] || home)(rec, m, targets);
    return { rec: rec, targets: targets };
}

function hit(targets, x, y) {
    for (let i = targets.length - 1; i >= 0; i--) {
        const t = targets[i];
        if (x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h) return t;
    }
    return null;
}

/* the placement that fits the logical screen into the app area (screen px) */
function placement(area) {
    const scale = Math.min(area.w / W, area.h / H);
    return { x: area.x, y: area.y, w: area.w, h: area.h, scale: scale,
        ox: Math.round((area.w - W * scale) / 2), oy: Math.round((area.h - H * scale) / 2) };
}

module.exports = { W, H, OP, C, PIC, PER_PAGE, LOG_PER_PAGE, Recorder, draw, hit, placement, atlas, pack, fit, status, sourceText, when, duration, clipPages, logPages, logLines, logText };
