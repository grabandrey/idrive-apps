'use strict';
/*
 * Rear Camera Recorder: the clips kept on the head unit. The oldest make room for new ones: together they stay under a
 * limit, and the disk is never filled past a reserve (it's the head unit's own). Kept clips are never removed by that.
 * Node 8 compatible.
 */
const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const mov = require('./mov.js');

const ID = /^\d{8}-\d{6}(-\d+)?$/;
const FOLDER = 'Rear Camera';
const MB = 1024 * 1024;
const pad = (n) => (n < 10 ? '0' : '') + n;

/* free bytes where dir is (df: Node 8 has no statfs) | null */
function freeBytes(dir) {
    try {
        const l = execFileSync('df', ['-kP', dir], { encoding: 'utf8', timeout: 5000 }).trim().split('\n').pop().split(/\s+/);
        const kb = Number(l[l.length - 3]);
        return isFinite(kb) ? kb * 1024 : null;
    } catch (e) { return null; }
}

/* USB sticks in /proc/mounts: [{ dir, ro }] */
function usbMounts(text) {
    return String(text).split('\n').map((l) => l.split(' ')).filter((f) => /^\/dev\/(sd[a-z]|usb)/.test(f[0]) && f[1] && f[1] !== '/')
        .map((f) => ({ dir: f[1].replace(/\\(\d{3})/g, (m, o) => String.fromCharCode(parseInt(o, 8))), ro: /(^|,)ro(,|$)/.test(f[3] || '') }));
}

class Clips {
    constructor(dir, o) {
        this.dir = dir;
        this.log = (o && o.log) || (() => {});
        this.free = (o && o.free) || (() => freeBytes(dir));
        this.mounts = (o && o.mounts) || (() => usbMounts(fs.readFileSync('/proc/mounts', 'utf8')));
        this.keptFile = path.join(dir, 'kept.json');
        this.kept = {};
        this.list = [];             // oldest first: { id, at, ms, bytes, w, h, n }
        this.recording = null;      // the id being written: left alone
        this.copying = false;
    }

    /* reads the folder; whatever the power went away on is repaired */
    open() {
        mkdirs(this.dir);
        try { this.kept = JSON.parse(fs.readFileSync(this.keptFile, 'utf8')) || {}; } catch (e) { this.kept = {}; }
        const names = fs.readdirSync(this.dir);
        names.filter((f) => /\.part$/.test(f) && ID.test(f.slice(0, -5))).forEach((f) => {
            const base = path.join(this.dir, f.slice(0, -5));
            try { const k = mov.repair(base); this.log('info', f + (k ? ': an unfinished clip, ' + k + ' pictures saved' : ': nothing in it, removed')); } catch (e) { this.log('warn', f + ' not repaired: ' + e.message); }
        });
        this.list = [];
        fs.readdirSync(this.dir).filter((f) => /\.mov$/.test(f) && ID.test(f.slice(0, -4))).sort().forEach((f) => this.add(f.slice(0, -4)));
        return this;
    }

    base(id) { if (!ID.test(id)) throw new Error('no such clip'); return path.join(this.dir, id); }
    has(id) { return this.list.some((c) => c.id === id); }

    add(id) {
        const base = this.base(id), ix = mov.readIndex(base);
        let bytes = 0;
        try { bytes = fs.statSync(base + '.mov').size; } catch (e) { return; }
        this.list.push({ id: id, ms: ix ? ix.ms : 0, bytes: bytes, w: ix ? ix.w : 0, h: ix ? ix.h : 0, n: ix ? ix.frames.length : 0 });
    }

    /* a new clip's id: the local time, and a number when that's taken (the clock was set back) */
    newId(now) {
        const d = now || new Date();
        const t = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
        for (let i = 1; ; i++) {
            const id = i === 1 ? t : t + '-' + i;
            if (!['.mov', '.part', '.idx'].some((x) => fs.existsSync(path.join(this.dir, id + x)))) return id;
        }
    }

    remove(id) {
        if (!this.has(id)) throw new Error('no such clip');
        mov.remove(this.base(id));
        this.list = this.list.filter((c) => c.id !== id);
        if (this.kept[id]) { delete this.kept[id]; this._save(); }
    }
    keep(id, on) {
        if (!this.has(id)) throw new Error('no such clip');
        if (on) this.kept[id] = true; else delete this.kept[id];
        this._save();
    }
    _save() { fs.writeFileSync(this.keptFile + '.tmp', JSON.stringify(this.kept)); fs.renameSync(this.keptFile + '.tmp', this.keptFile); }

    bytes() { return this.list.reduce((a, c) => a + c.bytes, 0); }

    /* the oldest clips not kept go until there's room. extra: bytes of the clip being written.
     * -> null, or why there's no room to record */
    makeRoom(capBytes, reserveBytes, extra) {
        let free = this.free();
        const over = () => this.bytes() + (extra || 0) > capBytes, low = () => free !== null && free < reserveBytes;
        while (over() || low()) {
            const old = this.list.filter((c) => !this.kept[c.id])[0];
            if (!old) return low() ? 'The head unit\'s storage is almost full (' + Math.round(free / MB) + ' MB free)' : 'Kept clips fill the space for clips: delete some';
            this.log('info', 'removing the oldest clip, ' + old.id + ' (' + Math.round(old.bytes / MB) + ' MB)');
            this.remove(old.id);
            if (free !== null) free += old.bytes;
        }
        return null;
    }

    /* every clip not yet on the USB stick, copied there -> { copied, there, dir } */
    toUsb() {
        if (this.copying) return Promise.reject(new Error('Already copying'));
        let sticks;
        try { sticks = this.mounts(); } catch (e) { sticks = []; }
        if (!sticks.length) return Promise.reject(new Error('No USB stick found'));
        const stick = sticks.filter((s) => !s.ro)[0];
        if (!stick) return Promise.reject(new Error('The head unit has the USB stick read-only (' + sticks[0].dir + ')'));
        const dir = path.join(stick.dir, FOLDER);
        try { mkdirs(dir); } catch (e) { return Promise.reject(new Error('Can\'t write to the USB stick: ' + e.message)); }
        this.copying = true;
        const out = { copied: 0, there: 0, dir: dir };
        const one = (c) => {
            const from = this.base(c.id) + '.mov', to = path.join(dir, c.id + '.mov'), tmp = to + '.tmp';
            try { if (fs.statSync(to).size === c.bytes) { out.there++; return Promise.resolve(); } } catch (e) { /* not there */ }
            if (!this.has(c.id)) return Promise.resolve();              // removed meanwhile
            return copy(from, tmp).then(() => { fs.renameSync(tmp, to); out.copied++; }, (e) => { try { fs.unlinkSync(tmp); } catch (e2) { /* none */ } throw e; });
        };
        const done = () => { this.copying = false; };
        return this.list.slice().reduce((p, c) => p.then(() => one(c)), Promise.resolve())
            .then(() => new Promise((resolve) => execFile('sync', [], { timeout: 120000 }, () => resolve())))
            .then(() => { done(); return out; }, (e) => { done(); throw new Error(e.code === 'ENOSPC' ? 'The USB stick is full (' + out.copied + ' copied)' : 'Copy: ' + e.message); });
    }
}

function copy(from, to) {
    return new Promise((resolve, reject) => {
        const r = fs.createReadStream(from), w = fs.createWriteStream(to);
        const bad = (e) => { r.destroy(); w.destroy(); reject(e); };
        r.on('error', bad); w.on('error', bad); w.on('close', resolve);
        r.pipe(w);
    });
}
function mkdirs(d) {
    if (fs.existsSync(d)) return;
    mkdirs(path.dirname(d));
    try { fs.mkdirSync(d); } catch (e) { if (e.code !== 'EEXIST') throw e; }
}

module.exports = { Clips, usbMounts, freeBytes, mkdirs, ID, FOLDER };
