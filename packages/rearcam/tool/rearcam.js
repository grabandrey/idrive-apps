'use strict';
/*
 * Rear Camera Recorder: a root tool that records what the head unit shows of the rear camera, while it shows it. The app
 * (packages/rearcam/app) knows when the car is in reverse and says so here; ida-rearcap reads the display plane and makes
 * JPEGs of it; mov.js and clips.js keep them.
 *
 * It only ever reads the picture the head unit has already put on the screen. It doesn't open the camera, its stream or
 * its devices, so it can't take the picture from the driver.
 *
 * Which plane? The one picked in the app, else a guess: planes() is taken in and out of reverse, and the one that came
 * with the camera is it (pick). In reverse a small picture of every plane is taken (looks), for the app's Source screen.
 *
 * Control socket /run/ida-rearcam/ctl.sock (0666; the app runs as its own user), JSON lines, one reply per request ("id"
 * echoed), events ("ev") at any time:
 *   {"op":"status"}                              <- the state (also sent as {"ev":"state",..} when it changes)
 *   {"op":"reverse","on":true}                   the gear, from the app
 *   {"op":"record","on":true}                    by hand, for at most MANUAL_MS
 *   {"op":"set","auto","tail","source"}          settings; source: {card,plane,crtc} or null (guess)
 *   {"op":"looks"}  {"op":"look","n":0}          what each plane showed in the last reverse; one of them as a picture
 *   {"op":"clips"}  {"op":"frame","clip","ms","w"}  {"op":"keep","clip","on"}  {"op":"delete","clip"}  {"op":"usb"}
 *   <- {"ev":"clips"}  {"ev":"log","level","text"}
 * Pictures come as {"w","h","rgba":base64}.
 *
 * Settings: /var/opt/ida-rearcam/settings.json (DEFAULTS). Node 8 compatible.
 */
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, execFile } = require('child_process');
const mov = require('./mov.js');
const { Clips, mkdirs } = require('./clips.js');

const VERSION = '0.1.0';
const MB = 1024 * 1024;
const ARCH = { x64: 'x86_64', arm64: 'aarch64' }[process.arch] || process.arch;
const CAPTURE = path.join(__dirname, 'bin', ARCH, 'ida-rearcap');
const DEFAULTS = { auto: true, tail: 5, source: null, fps: 12, width: 1440, quality: 75, clipSeconds: 120, limitMB: 1024, reserveMB: 500 };
const RANGE = { tail: [0, 30], fps: [1, 25], width: [320, 2880], quality: [30, 92], clipSeconds: [10, 600], limitMB: [50, 20000], reserveMB: [100, 5000] };
const MANUAL_MS = 10 * 60 * 1000;
const LOOK_W = 480;
const T = { settle: 1500, app: 4000, retry: 2000, room: 15000, base: 10000 };   // ms; tests shorten them

function clean(s) {
    const o = Object.assign({}, DEFAULTS);
    s = s && typeof s === 'object' ? s : {};
    if (typeof s.auto === 'boolean') o.auto = s.auto;
    Object.keys(RANGE).forEach((k) => { if (typeof s[k] === 'number' && isFinite(s[k])) o[k] = Math.max(RANGE[k][0], Math.min(RANGE[k][1], Math.round(s[k]))); });
    const c = s.source;
    if (c && /^(\/dev\/dri\/card\d+|test:[a-z0-9:]+)$/.test(c.card) && c.plane >= 0 && isFinite(c.plane)) o.source = { card: c.card, plane: c.plane | 0, crtc: c.crtc | 0 };
    return o;
}

/* ida-rearcap planes -> { cards: [..], planes: [..], error } */
function parsePlanes(text) {
    const out = { cards: [], planes: [], error: null };
    String(text).split('\n').forEach((l) => {
        let m;
        try { m = JSON.parse(l); } catch (e) { return; }
        if (m.plane !== undefined) out.planes.push(m);
        else if (m.driver !== undefined) out.cards.push(m);
        else if (m.error) out.error = m.error;
    });
    return out;
}
const same = (a, b) => !!a && !!b && a.card === b.card && a.plane === b.plane;
const usable = (p) => !p.error && p.readable && p.w >= 400 && p.h >= 200;

/* the plane with the camera on it: one that wasn't there out of reverse, video (YUV) before anything else; else the
 * largest screen's largest plane, where the camera is drawn into the head unit's own picture. before: null when not known */
function pick(before, now) {
    const score = (p) => {
        const came = before && !before.some((b) => same(b, p) && b.w === p.w && b.h === p.h);
        const screen = (p.screen || [0, 0]);
        return (p.yuv && came ? 4e9 : p.yuv ? 3e9 : came ? 2e9 : 0) + screen[0] * screen[1] * 10 + p.w * p.h / 10;
    };
    return now.filter(usable).sort((a, b) => score(b) - score(a))[0] || null;
}

/* the stream of pictures from ida-rearcap grab: "RCF1", bytes, ms (u32), w, h (u16), JPEG */
class FrameReader {
    constructor(on) { this.on = on; this.chunks = []; this.have = 0; this.need = 16; }
    push(d) {
        this.chunks.push(d);
        this.have += d.length;
        while (this.have >= this.need) {
            const b = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.have);
            this.chunks = [b];
            if (b.toString('latin1', 0, 4) !== 'RCF1') throw new Error('not a picture');
            const n = 16 + b.readUInt32LE(4);
            if (b.length < n) { this.need = n; return; }
            const rest = b.slice(n);
            this.chunks = rest.length ? [rest] : []; this.have = rest.length; this.need = 16;
            this.on(b.slice(16, n), b.readUInt32LE(8), b.readUInt16LE(12), b.readUInt16LE(14));
        }
    }
}
/* "RCS1", w, h, RGBA -> { w, h, rgba } | null */
function parseStill(b) {
    if (!b || b.length < 12 || b.toString('latin1', 0, 4) !== 'RCS1') return null;
    const w = b.readUInt32LE(4), h = b.readUInt32LE(8);
    return w && h && b.length >= 12 + w * h * 4 ? { w: w, h: h, rgba: b.slice(12, 12 + w * h * 4) } : null;
}

/* one ida-rearcap decode, kept running while clips are looked at */
class Decoder {
    constructor(cmd) { this.cmd = cmd; this.proc = null; this.queue = []; this.buf = Buffer.alloc(0); }
    ask(jpeg, maxw) {
        return new Promise((resolve, reject) => {
            if (!this.proc) this._start();
            const h = Buffer.alloc(8);
            h.writeUInt32LE(jpeg.length, 0); h.writeUInt32LE(maxw, 4);
            this.queue.push({ resolve: resolve, reject: reject });
            this.proc.stdin.write(h);
            this.proc.stdin.write(jpeg);
            clearTimeout(this.idle);
            this.idle = setTimeout(() => this.stop(), 30000);
        });
    }
    _start() {
        const p = this.proc = spawn(this.cmd, ['decode'], { stdio: ['pipe', 'pipe', 'ignore'] });
        this.buf = Buffer.alloc(0);
        const gone = () => { if (this.proc !== p) return; this.proc = null; this.queue.splice(0).forEach((q) => q.reject(new Error('the picture could not be read'))); };
        p.on('error', gone); p.on('exit', gone);
        p.stdin.on('error', () => { /* exits */ });
        p.stdout.on('data', (d) => {
            if (this.proc !== p) return;
            this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
            while (this.buf.length >= 12) {
                const n = 12 + this.buf.readUInt32LE(4) * this.buf.readUInt32LE(8) * 4;
                if (this.buf.length < n) return;
                const s = parseStill(this.buf.slice(0, n)), q = this.queue.shift();
                this.buf = this.buf.slice(n);
                if (q) { if (s) q.resolve(s); else q.reject(new Error('the picture is broken')); }
            }
        });
    }
    stop() { clearTimeout(this.idle); if (this.proc) { try { this.proc.stdin.end(); } catch (e) { /* gone */ } } }
}

class RearCam {
    constructor(o) {
        o = o || {};
        this.run = o.run || '/run/ida-rearcam';
        this.data = o.data || '/var/opt/ida-rearcam';
        this.capture = o.capture || CAPTURE;
        this.t = Object.assign({}, T, o.times);
        this.settingsFile = path.join(this.data, 'settings.json');
        this.clients = new Set();
        this.clips = new Clips(path.join(this.data, 'clips'), { log: (l, t) => this.log(l, t), free: o.free, mounts: o.mounts });
        this.decoder = new Decoder(this.capture);
        this.reverse = false;
        this.reverser = null;           // the connection that said so
        this.manual = false;
        this.before = null;             // planes() out of reverse
        this.looks = [];                // the last reverse: [{ plane.., still }]
        this.lookAt = 0;
        this.guess = null;
        this.proc = null;               // ida-rearcap grab
        this.writer = null;
        this.wanted = false;
        this.problem = null;            // why it isn't recording, for the screen
        this.timers = {};
    }

    log(level, text) {
        process.stdout.write('[' + level + '] ' + text + '\n');
        this._broadcast({ ev: 'log', level: level, text: text });
    }

    start() {
        mkdirs(this.data);
        mkdirs(this.run);
        let s = null;
        try { s = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')); } catch (e) { /* first start */ }
        this.settings = clean(s);
        this.clips.open();
        const sock = path.join(this.run, 'ctl.sock');
        try { fs.unlinkSync(sock); } catch (e) { /* none */ }
        return new Promise((resolve, reject) => {
            this.server = net.createServer((c) => this._client(c));
            this.server.on('error', reject);
            this.server.listen(sock, () => {
                fs.chmodSync(sock, 0o666);
                this.log('info', 'Rear Camera Recorder ' + VERSION + ': ' + this.clips.list.length + ' clips, ' + Math.round(this.clips.bytes() / MB) + ' MB');
                resolve(this);
            });
        });
    }

    /* ends the clip being written, for good */
    stop() {
        this.wanted = false;
        Object.keys(this.timers).forEach((k) => clearTimeout(this.timers[k]));
        this._endGrab();
        this.decoder.stop();
        this.clients.forEach((c) => c.destroy());
        if (this.server) this.server.close();
    }

    _after(name, ms, fn) { clearTimeout(this.timers[name]); this.timers[name] = setTimeout(fn, ms); }

    /* ---- when to record ---- */
    _setReverse(on, client) {
        this.reverser = on ? client : null;
        if (on === this.reverse) return;
        this.reverse = on;
        this.log('info', on ? 'reverse' : 'out of reverse');
        if (on) {
            clearTimeout(this.timers.tail);
            clearTimeout(this.timers.base);
            this._after('looks', this.t.settle, () => this._look());
            if (this.settings.auto) this._want('reverse');
        } else {
            clearTimeout(this.timers.looks);
            this._after('base', this.t.base, () => this._baseline());
            if (this.wanted && !this.manual) this._after('tail', this.settings.tail * 1000, () => { if (!this.reverse && !this.manual) this._unwant('out of reverse'); });
        }
        this._state();
    }

    _setManual(on) {
        clearTimeout(this.timers.manual);
        this.manual = on;
        if (on) {
            this._want('by hand');
            this._after('manual', MANUAL_MS, () => { this.log('info', 'recording by hand: stopped after ' + MANUAL_MS / 60000 + ' minutes'); this._setManual(false); });
        } else if (!(this.reverse && this.settings.auto)) this._unwant('by hand');
        this._state();
    }

    _want(why) {
        if (this.wanted) return;
        this.wanted = true;
        this.problem = null;
        this.log('info', 'recording: ' + why);
        const src = this.settings.source || this.guess;
        if (src) this._grab(src);
        else if (this.manual) this._findAndGrab();
        // else the first reverse: _look() finds the plane
    }
    _unwant(why) {
        if (!this.wanted) return;
        this.wanted = false;
        this.log('info', 'recording ends: ' + why);
        this._endGrab();
        this._state();
    }

    /* ---- the planes ---- */
    _planes() {
        return new Promise((resolve) => {
            execFile(this.capture, ['planes'], { timeout: 5000, maxBuffer: MB }, (err, out) => {
                const p = parsePlanes(out);
                if (err && !p.error && !p.planes.length) p.error = err.code === 'ENOENT' ? 'ida-rearcap doesn\'t run here' : err.message;
                resolve(p);
            });
        });
    }
    /* what's shown out of reverse, to compare with (never at start: the head unit opens its display first) */
    _baseline() {
        if (this.reverse || this.manual) return Promise.resolve();
        return this._planes().then((p) => { if (!this.reverse && p.planes.length) this.before = p.planes; });
    }
    _findAndGrab() {
        return this._planes().then((p) => {
            const c = pick(this.before, p.planes);
            if (!c) { this._trouble(p.error || 'No picture on the display that can be read'); return; }
            this.log('info', 'source: ' + describe(c) + ' (guessed)');
            if (this.wanted && !this.proc) this._grab(c);
        });
    }

    /* in reverse, the camera on the screen: which plane is it, and a small picture of each */
    _look() {
        if (!this.reverse || this.looking) return Promise.resolve();
        this.looking = true;
        return this._planes().then((p) => {
            if (!this.reverse) return undefined;
            this.log('info', 'planes in reverse: ' + (p.planes.map(describe).join('; ') || p.error || 'none') + (this.before ? '; before: ' + (this.before.map(describe).join('; ')) : ''));
            const g = pick(this.before, p.planes);
            if (g) this.guess = { card: g.card, plane: g.plane, crtc: g.crtc };
            else this._trouble(p.error || 'No picture on the display that can be read');
            const chosen = this.settings.source;
            if (this.wanted && this.guess && !chosen && !(this.proc && same(this.source, this.guess))) { this._endGrab(); this._grab(this.guess); }
            else if (this.wanted && chosen && p.planes.length && !p.planes.some((x) => same(x, chosen))) this._trouble('The source picked shows nothing: pick it again');
            const looks = [];
            return p.planes.filter((x) => !x.error && x.w >= 200 && x.h >= 100).slice(0, 8).reduce((chain, x) => chain.then(() => this._still(x)).then((s) => looks.push(Object.assign({}, x, s))), Promise.resolve())
                .then(() => { if (looks.length && this.reverse) { this.looks = looks; this.lookAt = Date.now(); } });
        }).catch((e) => this.log('warn', 'looking for the camera: ' + e.message)).then(() => { this.looking = false; this._state(); });
    }
    _still(p) {
        return new Promise((resolve) => {
            execFile(this.capture, ['still', p.card, String(p.plane), String(LOOK_W)], { timeout: 5000, maxBuffer: 8 * MB, encoding: 'buffer' }, (err, out, errOut) => {
                const s = err ? null : parseStill(out);
                resolve(s ? { still: s } : { still: null, why: String(errOut || '').replace(/^ERROR /, '').trim() || 'not readable' });
            });
        });
    }

    /* ---- recording ---- */
    _trouble(text) {
        if (this.problem !== text) this.log('warn', text);
        this.problem = text;
        this._state();
    }

    _room() { return this.clips.makeRoom(this.settings.limitMB * MB, this.settings.reserveMB * MB, this.writer ? this.writer.bytes : 0); }

    _grab(src) {
        const s = this.settings, full = this._room();
        if (full) { this._trouble(full); return; }
        const args = ['grab', src.card, String(src.plane), String(s.fps), String(s.width), String(s.quality)];
        const p = this.proc = spawn(this.capture, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        this.source = src;
        this.roomAt = Date.now();
        const reader = new FrameReader((jpeg, ms, w, h) => { if (this.proc === p) this._frame(jpeg, ms, w, h); });
        let last = '';
        p.stdout.on('data', (d) => {
            if (this.proc !== p) return;
            try { reader.push(d); } catch (e) { this._endGrab(); this._trouble('Recording: ' + (e.code === 'ENOSPC' ? 'the storage is full' : e.message)); this._again(); }
        });
        p.stderr.on('data', (d) => String(d).split('\n').filter(Boolean).forEach((l) => { last = l.replace(/^ERROR /, ''); if (this.proc === p) this.log('info', 'source ' + src.plane + ': ' + last); }));
        const gone = (e) => {
            if (this.proc !== p) return;
            this.proc = null;
            this._endClip();
            this._trouble('The display can\'t be read: ' + ((e && e.message) || last || 'it stopped'));
            this._again();
        };
        p.on('error', gone);
        p.on('exit', () => gone());
        this._state();
    }
    _again() { if (this.wanted) this._after('again', this.t.retry, () => { if (this.wanted && !this.proc) this._grab(this.settings.source || this.guess || this.source); }); }

    _frame(jpeg, ms, w, h) {
        const wr = this.writer;
        if (wr && (wr.w !== w || wr.h !== h || ms - wr.first >= this.settings.clipSeconds * 1000)) this._endClip();
        if (Date.now() - this.roomAt > this.t.room) {
            this.roomAt = Date.now();
            const full = this._room();
            if (full) { this._endGrab(); this._trouble(full); return; }
        }
        if (!this.writer) {
            const id = this.clips.newId();
            this.writer = new mov.Writer(this.clips.base(id), w, h);
            this.writer.id = id;
            this.problem = null;
            this.log('info', 'clip ' + id + ': ' + w + 'x' + h);
            this.writer.add(jpeg, ms);
            this._state();
            return;
        }
        this.writer.add(jpeg, ms);
    }

    _endGrab() {
        clearTimeout(this.timers.again);
        const p = this.proc;
        this.proc = null;
        if (p) {
            try { p.kill('SIGTERM'); } catch (e) { /* gone */ }
            const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) { /* gone */ } }, 1500);
            p.on('exit', () => clearTimeout(t));
        }
        this._endClip();
    }

    _endClip() {
        const w = this.writer;
        if (!w) return;
        this.writer = null;
        try {
            if (w.finish()) {
                this.clips.add(w.id);
                this.log('info', 'clip ' + w.id + ' saved: ' + (w.ms / 1000).toFixed(1) + ' s, ' + w.frames.length + ' pictures, ' + (w.bytes / MB).toFixed(1) + ' MB');
            }
        } catch (e) {
            w.abandon();
            this.log('warn', 'clip ' + w.id + ' not finished (repaired at the next start): ' + e.message);
        }
        this._broadcast({ ev: 'clips' });
        this._state();
    }

    /* ---- the app ---- */
    state() {
        const s = this.settings, w = this.writer;
        return {
            version: VERSION, auto: s.auto, tail: s.tail, source: s.source, guess: this.guess, reverse: this.reverse, manual: this.manual,
            recording: !!w, clip: w ? w.id : null, waiting: this.wanted && !w, problem: this.problem,
            clips: this.clips.list.length, mb: Math.round(this.clips.bytes() / MB), limitMB: s.limitMB, looks: this.looks.length, copying: this.clips.copying,
        };
    }
    _state() {
        const s = JSON.stringify(this.state());
        if (s === this.sent) return;
        this.sent = s;
        this._broadcast(Object.assign({ ev: 'state' }, this.state()));
    }
    _broadcast(m) { this.clients.forEach((c) => this._send(c, m)); }
    _send(c, m) { if (!c.destroyed) c.write(JSON.stringify(m) + '\n'); }

    _client(c) {
        this.clients.add(c);
        c.setEncoding('utf8');
        let buf = '';
        c.on('data', (d) => {
            buf += d;
            if (buf.length > MB) { c.destroy(); return; }
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, i);
                buf = buf.slice(i + 1);
                let m;
                try { m = JSON.parse(line); } catch (e) { continue; }
                if (!m || typeof m !== 'object') continue;
                Promise.resolve().then(() => this._handle(m, c)).then((r) => this._send(c, Object.assign({ id: m.id, ok: true }, r)),
                    (e) => this._send(c, { id: m.id, ok: false, error: e.message }));
            }
        });
        c.on('error', () => { /* closes */ });
        c.on('close', () => {
            this.clients.delete(c);
            // the app went away in reverse: nobody would say when reverse ends
            if (this.reverser === c) this._after('app', this.t.app, () => { if (this.reverser === c) { this.log('warn', 'the app went away in reverse'); this._setReverse(false, null); } });
        });
        // the app is there, so the head unit's display is long up
        if (!this.before && !this.reverse) this._after('base', this.t.base, () => this._baseline());
    }

    _handle(m, c) {
        const clip = () => { if (!this.clips.has(m.clip)) throw new Error('No such clip'); return m.clip; };
        switch (m.op) {
        case 'status': return this.state();
        case 'reverse': this._setReverse(m.on === true, c); return {};
        case 'record': this._setManual(m.on === true); return {};
        case 'set': return this._set(m);
        case 'looks': return { at: this.lookAt, looks: this.looks.map((l) => ({ card: l.card, plane: l.plane, crtc: l.crtc, text: describe(l), ok: !!l.still, why: l.why || null, guess: same(l, this.guess) })) };
        case 'look': {
            const l = this.looks[m.n];
            if (!l || !l.still) throw new Error('No picture');
            return picture(l.still);
        }
        case 'clips': return { clips: this.clips.list.map((x) => Object.assign({ kept: !!this.clips.kept[x.id] }, x)).reverse() };
        case 'frame': return this._clipFrame(clip(), Number(m.ms) || 0, Math.max(64, Math.min(1024, Number(m.w) || 640)));
        case 'keep': this.clips.keep(clip(), m.on === true); this._broadcast({ ev: 'clips' }); return {};
        case 'delete': this.log('info', 'clip ' + clip() + ' deleted'); this.clips.remove(m.clip); this._broadcast({ ev: 'clips' }); this._state(); return {};
        case 'usb': {
            const p = this.clips.toUsb();
            this._state();
            const end = () => this._state();
            p.then(end, end);
            return p;
        }
        default: throw new Error('unknown op ' + m.op);
        }
    }

    _set(m) {
        const s = Object.assign({}, this.settings);
        ['auto', 'tail', 'source'].forEach((k) => { if (m[k] !== undefined) s[k] = m[k]; });
        const next = clean(s);
        if (m.source && !next.source) throw new Error('No such source');
        const was = this.settings;
        this.settings = next;
        fs.writeFileSync(this.settingsFile + '.tmp', JSON.stringify(next, null, 1));
        fs.renameSync(this.settingsFile + '.tmp', this.settingsFile);
        if (was.auto !== next.auto && this.reverse && !this.manual) { if (next.auto) this._want('switched on in reverse'); else this._unwant('switched off'); }
        if (JSON.stringify(was.source) !== JSON.stringify(next.source)) {
            this.log('info', 'source: ' + (next.source ? 'plane ' + next.source.plane + ' of ' + next.source.card : 'guessed'));
            const src = next.source || this.guess;
            if (this.wanted && src) { this._endGrab(); this._grab(src); }
        }
        this._state();
        return this.state();
    }

    /* the picture at a time in a clip */
    _clipFrame(id, ms, w) {
        if (!this.index || this.index.id !== id) {
            const ix = mov.readIndex(this.clips.base(id));
            if (!ix || !ix.frames.length) throw new Error('The clip\'s index is missing');
            this.index = { id: id, ix: ix };
        }
        const fr = this.index.ix.frames;
        let lo = 0, hi = fr.length - 1;
        while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (fr[mid].ms <= ms) lo = mid; else hi = mid - 1; }
        const f = fr[lo], b = Buffer.alloc(f.size), fd = fs.openSync(this.clips.base(id) + '.mov', 'r');
        try { fs.readSync(fd, b, 0, f.size, f.at); } finally { fs.closeSync(fd); }
        return this.decoder.ask(b, w).then((s) => Object.assign({ ms: f.ms, end: lo === fr.length - 1 }, picture(s)));
    }
}

function picture(s) { return { w: s.w, h: s.h, rgba: s.rgba.toString('base64') }; }
function describe(p) { return p.error ? 'plane ' + p.plane + ': ' + p.error : 'plane ' + p.plane + ' (' + p.w + 'x' + p.h + ' ' + p.format + (p.screen ? ' on ' + p.screen.join('x') : '') + ')'; }

if (require.main === module) {
    const cam = new RearCam({ run: process.env.IDA_REARCAM_RUN, data: process.env.IDA_REARCAM_DATA });
    const end = () => { cam.stop(); process.exit(0); };
    process.on('SIGTERM', end);
    process.on('SIGINT', end);
    cam.start().catch((e) => { process.stdout.write('[error] ' + e.message + '\n'); process.exit(1); });
}

module.exports = { RearCam, FrameReader, parsePlanes, parseStill, pick, clean, DEFAULTS, VERSION };
