'use strict';
/*
 * Dash: your own layouts for the middle of the BMW iDrive 8 cluster. A root tool installed by MGU Store;
 * it draws through cluster-render on its own iDrive 8 widget target ("Dash" in the cluster's widget menu).
 *
 * What draws what:
 *   layouts.js         the layout format and its checks; layouts/builtin.js the built-in layouts
 *   shader.js          a layout -> one fragment shader with every shape (dials, bars, shift lights, lines)
 *   text.js, font.js   the numbers and labels into one r8 texture, with baked Barlow glyphs
 *   view.js            settings + car data -> the shader's uniforms and the text
 *   channels.js        the car data a layout can show, its text, and the demo drive
 *
 * Car data comes from the Dash app (packages/dash/app), which reads it through BMW's own SDK and sends it
 * here. This service runs as root and has no SDK.
 *
 * Your own layouts: /var/opt/ida-dash-cluster/layouts/<id>.json, looked at every 5 s (a file with a
 * built-in layout's id replaces it). Design them in packages/dash/design/preview.html.
 *
 * Control socket /run/ida-dash-cluster/ctl.sock, JSON lines, one reply per request:
 *   -> {"op":"get"}                                  <- {"ok":true,"settings":{...},"status":{...},"layouts":[{id,name,source}]}
 *   -> {"op":"set","settings":{"layout":"track"}}    (only the keys in EDITABLE; every value checked)
 *   -> {"op":"reset"}
 *   -> {"op":"data","data":{"speed":88.5,"rpm":2350,"coolant":91,"oil":104,"gear":4,"stage":"D"}}
 *
 * Node 8 compatible (the head unit's /usr/bin/node).
 */
const fs = require('fs');
const net = require('net');
const path = require('path');
const LY = require('./layouts.js');
const BUILTIN = require('./layouts/builtin.js');
const view = require('./view.js');
const shader = require('./shader.js');
const FONT = require('./font.js');
const { TextCanvas } = require('./text.js');

const VERSION = '0.3.0';
const CLIENT = process.env.CLUSTER_RENDER_CLIENT || '/var/opt/cluster-render/current/cluster_render_client.js';
const DATA_DIR = process.env.DASH_DATA || '/var/opt/ida-dash-cluster';
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const LAYOUT_DIR = path.join(DATA_DIR, 'layouts');
const CTL = process.env.DASH_CTL || '/run/ida-dash-cluster/ctl.sock';
const TICK_MS = 250;            // staleness and the shift lights' flash
const DEMO_TICK_MS = 50;        // the demo moves
const MIN_FRAME_MS = 40;        // car data is drawn at most this often
const SCAN_MS = 5000;           // the layouts folder

/* the stage's place in the 2240x896 widget canvas: cluster-render's README has a big picture fit best at
 * 1140x480 at 550,220 (layout 4). shiftY moves it (px, positive = lower); zoom (%) scales it about its top centre */
const DEFAULTS = {
    layout: 'dual',
    accent: 'layout',          // the layout's own, or view.js ACCENTS
    speedUnit: 'kmh',          // kmh, mph
    tempUnit: 'C',             // C, F
    redline: 7000,             // rpm: the red zone of rpm dials and bars, and the shift lights
    demo: false,
    canvas: 'middle',          // middle: the stage at 1140x480 where the cluster shows it best; fill: scaled up to the
                               // whole part the cluster shows (about 1320x622 at 400,143); whole: scaled up over the
                               // whole 2240x896 widget canvas (EXPERIMENTAL: BMW's gauge panels stay on top)
    shiftY: 0,
    zoom: 100,
    x: 550, y: 220,
    target: 'dash',
    fallbackTarget: 'widget',
};
const EDITABLE = ['layout', 'accent', 'speedUnit', 'tempUnit', 'redline', 'demo', 'canvas', 'shiftY', 'zoom'];
const CHOICES = {
    accent: Object.keys(view.ACCENTS),
    speedUnit: ['kmh', 'mph'],
    tempUnit: ['C', 'F'],
    canvas: ['middle', 'fill', 'whole'],
};
/* the whole canvas: the stage scaled until it is as tall as the widget's canvas, centred (x 56..2184, y 0..896) */
const CANVAS_W = 2240, CANVAS_H = 896;
const WHOLE_SCALE = Math.min(CANVAS_W / 1140, CANVAS_H / 480);
/* fill: as big as the part the cluster shows in its normal view (cluster-render README: about x 400-1720, y 143-765),
 * centred in it (so x 400..1720, y 176..732) */
const SHOWN = { x: 400, y: 143, w: 1320, h: 622 };
const FILL_SCALE = Math.min(SHOWN.w / 1140, SHOWN.h / 480);
const RANGES = { redline: [3000, 10000], shiftY: [-150, 200], zoom: [60, 130] };

function log(msg) { process.stdout.write(new Date().toISOString() + ' dash: ' + msg + '\n'); }

/* every value checked: anything wrong falls back to its default (the layout: to one that exists) */
function normalize(raw, layouts) {
    const out = Object.assign({}, DEFAULTS, raw || {});
    Object.keys(CHOICES).forEach((k) => { if (CHOICES[k].indexOf(out[k]) < 0) out[k] = DEFAULTS[k]; });
    Object.keys(RANGES).forEach((k) => {
        const v = out[k], r = RANGES[k];
        out[k] = typeof v === 'number' && isFinite(v) && v >= r[0] && v <= r[1] ? Math.round(v) : DEFAULTS[k];
    });
    out.demo = typeof out.demo === 'boolean' ? out.demo : DEFAULTS.demo;
    if (typeof out.layout !== 'string' || (layouts && !layouts[out.layout])) out.layout = DEFAULTS.layout;
    ['x', 'y'].forEach((k) => { const v = out[k]; out[k] = typeof v === 'number' && v >= 0 && v <= 2240 ? Math.round(v) : DEFAULTS[k]; });
    ['target', 'fallbackTarget'].forEach((k) => { if (typeof out[k] !== 'string' || !/^[a-z0-9]+$/.test(out[k])) out[k] = DEFAULTS[k]; });
    return out;
}

/* car data from the app: numbers in range or null, each stamped with when it came; the rest dropped */
function cleanData(d, now) {
    const num = (v, lo, hi) => (typeof v === 'number' && isFinite(v) && v >= lo && v <= hi ? v : null);
    const out = {};
    const put = (k, v) => { out[k] = v; out[k + 'At'] = v === null ? 0 : now; };
    if ('speed' in d) put('speed', num(d.speed, 0, 400));
    if ('rpm' in d) put('rpm', num(d.rpm, 0, 12000));
    if ('coolant' in d) put('coolant', num(d.coolant, -40, 200));
    if ('oil' in d) put('oil', num(d.oil, -40, 200));
    if ('gear' in d || 'stage' in d) {
        if ('gear' in d) out.gear = num(d.gear, -1, 9);
        if ('stage' in d) out.stage = ['P', 'R', 'N', 'D'].indexOf(d.stage) >= 0 ? d.stage : null;
        out.gearAt = now;
    }
    return out;
}

/* the built-in layouts, then every readable <id>.json in the layouts folder: id -> { layout, source, errors } */
function loadLayouts() {
    const all = {};
    BUILTIN.forEach((raw) => {
        const r = LY.validate(raw);
        if (r.layout) all[r.layout.id] = { layout: r.layout, source: 'built-in', errors: r.errors };
        else log('built-in layout ' + raw.id + ' invalid: ' + r.errors.join('; '));
    });
    let files = [];
    try { files = fs.readdirSync(LAYOUT_DIR).filter((f) => /\.json$/.test(f)).sort(); } catch (e) { /* no folder yet */ }
    files.forEach((f) => {
        let raw;
        try { raw = JSON.parse(fs.readFileSync(path.join(LAYOUT_DIR, f), 'utf8')); } catch (e) { log('layout ' + f + ' unreadable: ' + e.message); return; }
        const r = LY.validate(raw);
        if (!r.layout) { log('layout ' + f + ' skipped: ' + r.errors.join('; ')); return; }
        let src;
        try { src = shader.build(r.layout); } catch (e) { log('layout ' + f + ' skipped: ' + e.message); return; }
        if (src.length > 65536) { log('layout ' + f + ' skipped: its shader is over 64 KB'); return; }
        if (all[r.layout.id]) log('layout ' + f + ' replaces the ' + all[r.layout.id].source + ' layout ' + r.layout.id);
        if (r.errors.length) log('layout ' + f + ': ' + r.errors.join('; '));
        all[r.layout.id] = { layout: r.layout, source: f, errors: r.errors };
    });
    return all;
}
function folderStamp() {
    try {
        return fs.readdirSync(LAYOUT_DIR).filter((f) => /\.json$/.test(f)).sort().map((f) => {
            const st = fs.statSync(path.join(LAYOUT_DIR, f));
            return f + ':' + st.size + ':' + st.mtime.getTime();
        }).join('|');
    } catch (e) { return ''; }
}

function readRaw() {
    try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch (e) {
        if (e.code !== 'ENOENT') log('settings.json unreadable, using defaults: ' + e.message);
        return {};
    }
}
function saveSettings(s) {
    const raw = readRaw(), keep = {};
    Object.keys(raw).forEach((k) => { if (EDITABLE.indexOf(k) < 0) keep[k] = raw[k]; });
    EDITABLE.forEach((k) => { keep[k] = s[k]; });
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR);
    const tmp = SETTINGS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(keep, null, 2) + '\n');
    fs.renameSync(tmp, SETTINGS_FILE);
}

function startControl(api) {
    const isPipe = /^\\\\/.test(CTL);
    if (!isPipe) { try { fs.unlinkSync(CTL); } catch (e) { /* none yet */ } }
    const srv = net.createServer((sock) => {
        let buf = '';
        sock.setEncoding('utf8');
        sock.on('error', () => { /* the app went */ });
        sock.on('data', (d) => {
            buf += d;
            if (buf.length > 65536) { sock.destroy(); return; }
            for (let n; (n = buf.indexOf('\n')) >= 0; buf = buf.slice(n + 1)) {
                let reply;
                try { reply = api(JSON.parse(buf.slice(0, n))); } catch (e) { reply = { ok: false, error: 'bad request: ' + e.message }; }
                if (reply) sock.write(JSON.stringify(reply) + '\n');
            }
        });
    });
    srv.on('error', (e) => log('control socket: ' + e.message));
    srv.listen(CTL, () => {
        if (!isPipe) { try { fs.chmodSync(CTL, 0o666); } catch (e) { log('control socket chmod: ' + e.message); } }
        log('control socket ' + CTL);
    });
    return srv;
}

function main() {
    /* no { recursive } on Node 8 */
    [DATA_DIR, LAYOUT_DIR].forEach((d) => { try { if (!fs.existsSync(d)) fs.mkdirSync(d); } catch (e) { log('could not make ' + d + ': ' + e.message); } });
    let layouts = loadLayouts();
    let stamp = folderStamp();
    try { if (!fs.existsSync(SETTINGS_FILE)) saveSettings(normalize({}, layouts)); } catch (e) { log('could not write default settings: ' + e.message); }
    let S = normalize(readRaw(), layouts);
    const car = {};
    const status = { version: VERSION, renderer: 'connecting', target: S.target, layer: 'none', layout: S.layout, speed: false, rpm: false, temps: false, gear: false };

    let ClusterRender;
    try { ClusterRender = require(CLIENT).ClusterRender; } catch (e) {
        log('cluster-render client not found at ' + CLIENT + ' (' + e.message + '); retrying in 30 s');
        status.renderer = 'not installed';
        setTimeout(main, 30000);
        return;
    }

    const cr = new ClusterRender('ida-dash-cluster', process.env.CLUSTER_RENDER_SOCKET);
    let target = S.target, triedFallback = false;
    let layer = 0, tex = 0, canvas = null, lastUni = {}, drawn = null;
    let lastFrame = 0, frameTimer = null;

    const current = () => layouts[S.layout].layout;
    /* the layer's rect and its scale about its top centre (px, py: the pivot from the rect's top-left) */
    const place = () => {
        const c = S.canvas;
        const k = (c === 'whole' ? WHOLE_SCALE : c === 'fill' ? FILL_SCALE : 1) * S.zoom / 100;
        const y = c === 'whole' ? 0 : c === 'fill' ? Math.round(SHOWN.y + (SHOWN.h - LY.H * FILL_SCALE) / 2) : S.y;
        const cx = c === 'fill' ? SHOWN.x + SHOWN.w / 2 : CANVAS_W / 2;
        return { x: c === 'middle' ? S.x : cx - LY.W / 2, y: y + S.shiftY, sx: k, sy: k, px: LY.W / 2, py: 0 };
    };

    function build() {
        const lay = current();
        canvas = new TextCanvas(LY.W, LY.H, FONT);
        tex = cr.asset({ target: target, format: 'r8', w: LY.W, h: LY.H, sampling: 'bilinear', wrap: 'clamp' });
        layer = cr.effect(Object.assign({ target: target, klass: 'content', w: LY.W, h: LY.H, fs: shader.build(lay), visible: 1 }, place()));
        status.target = target;
        status.layout = lay.id;
        drawn = lay;
        if (!layer || !tex) { log('layer or texture rejected by the client'); status.layer = 'rejected'; return; }
        cr.bind(layer, 'u_tex', tex);
        lastUni = {};
        log('layout ' + lay.id + ' on layer ' + layer + ', target ' + target + ', canvas ' + S.canvas + ' ' + JSON.stringify(place()));
        render(true);
    }
    function teardown() {
        if (layer) cr.drop(layer);
        if (tex) cr.drop(tex);
        layer = 0; tex = 0;
    }
    function rebuild() { teardown(); build(); }
    function fallback(why) {
        if (triedFallback || target === S.fallbackTarget) return;
        triedFallback = true;
        log('target ' + target + ' unusable (' + why + '); falling back to ' + S.fallbackTarget);
        teardown();
        target = S.fallbackTarget;
        build();
    }

    function render(whole) {
        if (!layer) return;
        lastFrame = Date.now();
        const v = view.compose(drawn, S, car, lastFrame);
        Object.assign(status, v.live);
        Object.keys(v.uniforms).forEach((n) => {
            const vals = v.uniforms[n], key = vals.map((x) => x.toFixed(3)).join(' ');
            if (lastUni[n] === key) return;
            lastUni[n] = key;
            cr.uniform(layer, n, vals);
        });
        const rects = canvas.apply(v.fields);
        if (whole) cr.pixels(tex, null, Buffer.from(canvas.px.buffer, canvas.px.byteOffset, canvas.px.length));
        else if (rects.length) {
            const packed = canvas.pack(rects);
            cr.pixels(tex, rects, Buffer.from(packed.buffer, packed.byteOffset, packed.length));
        }
    }
    /* car data comes up to 20 times a second: drawn at once, or as soon as MIN_FRAME_MS has passed */
    function soon() {
        if (frameTimer) return;
        const wait = Math.max(0, MIN_FRAME_MS - (Date.now() - lastFrame));
        frameTimer = setTimeout(() => { frameTimer = null; render(false); }, wait);
    }

    function apply(next, why) {
        const prev = S;
        S = next;
        log('settings ' + why + ': ' + EDITABLE.map((k) => k + '=' + S[k]).join(' '));
        if (S.layout !== prev.layout) { rebuild(); return; }
        const moved = next.x !== prev.x || next.y + next.shiftY !== prev.y + prev.shiftY || next.zoom !== prev.zoom || next.canvas !== prev.canvas;
        if (moved && layer) { cr.set(layer, place()); log('placed ' + JSON.stringify(place())); }
        render(false);
    }

    /* the settings file (edited by hand) and the layouts folder */
    fs.watchFile(SETTINGS_FILE, { interval: 2000 }, () => {
        const next = normalize(readRaw(), layouts);
        if (EDITABLE.concat(['x', 'y']).some((k) => next[k] !== S[k])) apply(next, 'reloaded');
    });
    setInterval(() => {
        const st = folderStamp();
        if (st === stamp) return;
        stamp = st;
        layouts = loadLayouts();
        log('layouts: ' + Object.keys(layouts).join(', '));
        const next = normalize(S, layouts);
        if (next.layout !== S.layout) apply(next, 'layout ' + S.layout + ' gone');
        else if (JSON.stringify(current()) !== JSON.stringify(drawn)) { log('layout ' + S.layout + ' changed on disk'); rebuild(); }
    }, SCAN_MS);

    cr.on('ready', () => {
        status.renderer = 'connected';
        log('connected, backend ' + cr.backend + ', targets ' + JSON.stringify(cr.targets));
        if (cr.backend && cr.backend !== 'id8') log('warning: built for iDrive 8, this head unit is ' + cr.backend);
        if (Array.isArray(cr.targets) && cr.targets.indexOf(target) < 0) fallback('not offered by this renderer yet (restart the head unit once)');
    });
    cr.on('disconnected', () => { status.renderer = 'reconnecting'; log('renderer went away; the client reconnects'); });
    cr.on('layer', (ref, state, reason) => {
        if (ref !== layer) return;
        status.layer = state;
        log('layer ' + state + (reason ? ' (' + reason + ')' : ''));
        if (state === 'error') fallback(reason || 'error');
    });
    cr.on('target', (name, state, holder, reason) => {
        log('target ' + name + ' ' + state + (reason ? ' (' + reason + ')' : ''));
        if (name === target && state === 'unavailable') fallback(reason || 'unavailable');
    });
    cr.on('refused', (op, ref, reason) => {
        log('refused ' + op + ' ' + ref + ': ' + reason);
        if ((ref === layer || ref === tex) && (op === 'layer' || op === 'effect' || op === 'asset')) fallback(reason);
    });
    cr.connect();
    build();

    startControl((req) => {
        if (req.op === 'data') {
            if (!req.data || typeof req.data !== 'object') return { ok: false, error: 'no data' };
            Object.assign(car, cleanData(req.data, Date.now()));
            soon();
            return req.quiet ? null : { ok: true };
        }
        if (req.op === 'set' || req.op === 'reset') {
            let next;
            if (req.op === 'reset') {
                const d = Object.assign({}, S);
                EDITABLE.forEach((k) => { d[k] = DEFAULTS[k]; });
                next = normalize(d, layouts);
            } else {
                const ask = req.settings || {}, merged = Object.assign({}, S);
                EDITABLE.forEach((k) => { if (Object.prototype.hasOwnProperty.call(ask, k)) merged[k] = ask[k]; });
                next = normalize(merged, layouts);
            }
            try { saveSettings(next); } catch (e) { return { ok: false, error: 'could not save: ' + e.message }; }
            apply(next, req.op === 'reset' ? 'reset by the app' : 'set by the app');
        } else if (req.op !== 'get') return { ok: false, error: 'unknown op' };
        const out = {};
        EDITABLE.forEach((k) => { out[k] = S[k]; });
        const list = Object.keys(layouts).map((id) => ({ id: id, name: layouts[id].layout.name, source: layouts[id].source }));
        return { ok: true, settings: out, status: status, layouts: list, choices: CHOICES, ranges: RANGES };
    });

    let lastTick = 0;
    setInterval(() => {
        const now = Date.now();
        if (S.demo || now - lastTick >= TICK_MS) { lastTick = now; render(false); }
    }, DEMO_TICK_MS);
    process.on('SIGTERM', () => { try { cr.close(); } catch (e) { /* exiting */ } process.exit(0); });
}

if (require.main === module) main();
module.exports = { main, normalize, cleanData, loadLayouts, DEFAULTS, EDITABLE, CHOICES, RANGES, WHOLE_SCALE, FILL_SCALE };
