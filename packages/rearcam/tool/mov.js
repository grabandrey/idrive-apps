'use strict';
/*
 * Rear Camera Recorder: a clip on disk. A QuickTime movie of JPEG pictures (phones, computers and VLC play it), written
 * so that losing power in the middle loses at most the last seconds:
 *
 *   <id>.part   the movie's start and the pictures, one after another, while recording
 *   <id>.idx    "RCI1", width, height (u16), then per picture its bytes and time in ms (u32 each)
 *   <id>.mov    the .part with its index (moov) added at the end: finish(), or repair() at the next start
 *
 * The .idx stays: it's how a clip is played in the car. Node 8 compatible.
 */
const fs = require('fs');

const HEAD = 36;            // ftyp (20) and mdat's 64-bit header (16); the pictures start here
const SYNC_MS = 2000;

const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v, 0); return b; };
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0, 0); return b; };
const u64 = (v) => Buffer.concat([u32(Math.floor(v / 4294967296)), u32(v % 4294967296)]);
const str = (s) => Buffer.from(s, 'latin1');
function atom(type) {
    const body = Buffer.concat(Array.prototype.slice.call(arguments, 1));
    return Buffer.concat([u32(body.length + 8), str(type), body]);
}
function head(end) { return Buffer.concat([atom('ftyp', str('qt  '), u32(0x20050300), str('qt  ')), u32(1), str('mdat'), u64(end - 20)]); }

const MATRIX = Buffer.concat([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(u32));

/* frames: [{ size, ms }]; when: seconds since 1970 */
function moov(w, h, frames, when) {
    const t = u32(when + 2082844800);
    // each picture lasts until the next; the last as long as the one before it
    const d = frames.map((f, i) => (i + 1 < frames.length ? Math.max(1, frames[i + 1].ms - f.ms) : 0));
    d[d.length - 1] = d.length > 1 ? d[d.length - 2] : 100;
    const total = d.reduce((a, b) => a + b, 0);
    const stts = [];
    d.forEach((v) => { const l = stts[stts.length - 1]; if (l && l[1] === v) l[0]++; else stts.push([1, v]); });
    let at = HEAD;
    const offsets = frames.map((f) => { const o = at; at += f.size; return u64(o); });
    const jpeg = atom('jpeg', u32(0), u16(0), u16(1), u16(0), u16(0), str('ida '), u32(0), u32(512), u16(w), u16(h), u32(0x480000), u32(0x480000),
        u32(0), u16(1), Buffer.concat([Buffer.from([12]), str('Photo - JPEG'), Buffer.alloc(19)]), u16(24), u16(0xffff));
    const stbl = atom('stbl',
        atom('stsd', u32(0), u32(1), jpeg),
        atom('stts', u32(0), u32(stts.length), Buffer.concat(stts.map((x) => Buffer.concat([u32(x[0]), u32(x[1])])))),
        atom('stsc', u32(0), u32(1), u32(1), u32(1), u32(1)),
        atom('stsz', u32(0), u32(0), u32(frames.length), Buffer.concat(frames.map((f) => u32(f.size)))),
        atom('co64', u32(0), u32(frames.length), Buffer.concat(offsets)));
    const hdlr = (a, b, name) => atom('hdlr', u32(0), str(a), str(b), Buffer.alloc(12), Buffer.from([name.length]), str(name));
    return atom('moov',
        atom('mvhd', u32(0), t, t, u32(1000), u32(total), u32(0x10000), u16(0x100), Buffer.alloc(10), MATRIX, Buffer.alloc(24), u32(2)),
        atom('trak',
            atom('tkhd', u32(7), t, t, u32(1), u32(0), u32(total), Buffer.alloc(16), MATRIX, u32(w * 65536), u32(h * 65536)),
            atom('mdia',
                atom('mdhd', u32(0), t, t, u32(1000), u32(total), u16(0x55c4), u16(0)),
                hdlr('mhlr', 'vide', 'Video'),
                atom('minf',
                    atom('vmhd', u32(1), u16(0x40), u16(0x8000), u16(0x8000), u16(0x8000)),
                    hdlr('dhlr', 'url ', 'Data'),
                    atom('dinf', atom('dref', u32(0), u32(1), atom('url ', u32(1)))),
                    stbl))));
}

class Writer {
    /* base: the path without its ending */
    constructor(base, w, h) {
        this.base = base; this.w = w; this.h = h;
        this.frames = []; this.bytes = HEAD; this.first = null;
        this.fd = fs.openSync(base + '.part', 'wx');
        try { this.ix = fs.openSync(base + '.idx', 'wx'); } catch (e) { fs.closeSync(this.fd); fs.unlinkSync(base + '.part'); throw e; }
        writeAll(this.fd, head(HEAD));
        const b = Buffer.alloc(8);
        b.write('RCI1', 0, 'latin1'); b.writeUInt16LE(w, 4); b.writeUInt16LE(h, 6);
        writeAll(this.ix, b);
        this.syncing = false;
        this.synced = Date.now();
    }
    get ms() { return this.frames.length ? this.frames[this.frames.length - 1].ms : 0; }

    add(jpeg, ms) {
        if (this.first === null) this.first = ms;
        const f = { size: jpeg.length, ms: ms - this.first }, b = Buffer.alloc(8);
        b.writeUInt32LE(f.size, 0); b.writeUInt32LE(f.ms, 4);
        writeAll(this.fd, jpeg);
        writeAll(this.ix, b);
        this.frames.push(f);
        this.bytes += f.size;
        if (!this.syncing && Date.now() - this.synced > SYNC_MS) {
            this.syncing = true;
            fs.fdatasync(this.fd, () => fs.fdatasync(this.ix, () => { this.syncing = false; this.synced = Date.now(); if (this.closing) this._close(); }));
        }
    }

    /* the movie made whole; null when there was no picture */
    finish(when) {
        if (!this.frames.length) { this._done(); remove(this.base); return null; }
        complete(this.fd, this.w, this.h, this.frames, this.bytes, when);
        fs.renameSync(this.base + '.part', this.base + '.mov');
        this._done();
        return this.base + '.mov';
    }
    /* a write failed (the disk is full): what's there stays for repair() */
    abandon() { this._done(); }
    _done() { this.closing = true; if (!this.syncing) this._close(); }
    _close() { this.closing = false; [this.fd, this.ix].forEach((fd) => { try { fs.closeSync(fd); } catch (e) { /* closed */ } }); }
}

function writeAll(fd, b, at) {
    let off = 0;
    while (off < b.length) off += fs.writeSync(fd, b, off, b.length - off, at === undefined ? null : at + off);
}

function complete(fd, w, h, frames, end, when) {
    writeAll(fd, moov(w, h, frames, when || Math.floor(Date.now() / 1000)), end);
    fs.fsyncSync(fd);                       // the index first: until the header says so, the file is still a .part to repair
    writeAll(fd, head(end), 0);
    fs.fsyncSync(fd);
}

function remove(base) { ['.part', '.mov', '.idx'].forEach((x) => { try { fs.unlinkSync(base + x); } catch (e) { /* none */ } }); }

/* a clip's .idx -> { w, h, ms, frames: [{ size, ms, at }] } | null */
function readIndex(base) {
    let b;
    try { b = fs.readFileSync(base + '.idx'); } catch (e) { return null; }
    if (b.length < 8 || b.toString('latin1', 0, 4) !== 'RCI1') return null;
    const out = { w: b.readUInt16LE(4), h: b.readUInt16LE(6), ms: 0, frames: [] };
    let at = HEAD;
    for (let i = 8; i + 8 <= b.length; i += 8) {
        const f = { size: b.readUInt32LE(i), ms: b.readUInt32LE(i + 4), at: at };
        if (!f.size || f.ms < out.ms) break;
        out.frames.push(f);
        out.ms = f.ms;
        at += f.size;
    }
    return out;
}

/* a .part the power went away on: every picture that's whole is kept. -> pictures kept (0: nothing, removed) */
function repair(base) {
    const ix = readIndex(base);
    let fd, when;
    const good = [];
    if (ix) {
        fd = fs.openSync(base + '.part', 'r+');
        try {
            const st = fs.fstatSync(fd), a = Buffer.alloc(2), z = Buffer.alloc(2);
            when = Math.floor(st.mtime.getTime() / 1000);
            for (let i = 0; i < ix.frames.length; i++) {
                const f = ix.frames[i];
                if (f.at + f.size > st.size) break;
                fs.readSync(fd, a, 0, 2, f.at);
                fs.readSync(fd, z, 0, 2, f.at + f.size - 2);
                if (a.readUInt16BE(0) !== 0xffd8 || z.readUInt16BE(0) !== 0xffd9) break;
                good.push(f);
            }
            if (good.length) {
                const l = good[good.length - 1], end = l.at + l.size;
                fs.ftruncateSync(fd, end);
                complete(fd, ix.w, ix.h, good, end, when);
            }
        } finally { fs.closeSync(fd); }
    }
    if (!good.length) { remove(base); return 0; }
    fs.truncateSync(base + '.idx', 8 + good.length * 8);
    fs.renameSync(base + '.part', base + '.mov');
    return good.length;
}

module.exports = { Writer, readIndex, repair, remove, HEAD };
