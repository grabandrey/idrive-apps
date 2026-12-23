'use strict';
/* node packages/rearcam/app/tools/test_rearcam.js: the screens, reverse from the car's messages, the package's car-side
 * rules, the clip files (an interrupted one too), the clip store, which plane is picked, and (Linux x86_64) the real
 * recorder with the real ida-rearcap on made-up framebuffers, driven by the real app on a stand-in for BMW's SDK */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const cp = require('child_process');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
const TOOL = path.join(ROOT, '..', 'tool');
const BIN = path.join(TOOL, 'bin/x86_64/ida-rearcap');
const RUNS = process.arch === 'x64' && process.platform === 'linux';
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = (f, ms, what) => { const t0 = Date.now(); const go = () => (f() ? Promise.resolve() : Date.now() - t0 > ms ? Promise.reject(new Error('no ' + what)) : wait(30).then(go)); return go(); };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rearcam-'));
const tmp = (name) => { const d = path.join(TMP, name); fs.mkdirSync(d); return d; };
process.on('exit', () => cp.spawnSync('rm', ['-rf', TMP]));

const ui = require('../src/ui.js');
const reverse = require('../src/reverse.js');
const mov = require(path.join(TOOL, 'mov.js'));
const { Clips, usbMounts } = require(path.join(TOOL, 'clips.js'));
const tool = require(path.join(TOOL, 'rearcam.js'));

test('screens', () => {
    const keys = (m) => ui.draw(new ui.Recorder(), m).targets.map((t) => t.key);
    const t = { auto: true, clips: 2, mb: 3, limitMB: 1024 };
    eq(keys({ view: 'home', tool: null }), ['rcLogs'], 'no recorder: only the logs');
    eq(keys({ view: 'home', tool: t, last: { id: '20261223-181500', ms: 1 } }), ['rcLast', 'rcAuto', 'rcRecord', 'rcClips', 'rcSource', 'rcUsb', 'rcLogs']);
    ok(keys({ view: 'home', tool: Object.assign({}, t, { clips: 0 }) }).indexOf('rcUsb') < 0, 'nothing to copy');
    const clips = Array.apply(null, Array(9)).map((_, i) => ({ id: '20261223-18150' + i, ms: 1000 }));
    eq(keys({ view: 'clips', tool: t, clips: clips, page: 1 }), ['rcC_20261223-181508', 'rcClose', 'rcUsb', 'rcNewer'], 'the last page');
    ok(keys({ view: 'play', parked: true, play: { clip: clips[0], ms: 0 } }).indexOf('rcPlay') >= 0);
    const moving = ui.draw(new ui.Recorder(), { view: 'play', parked: false, play: { clip: clips[0], ms: 0, pic: { w: 720, h: 270 } } });
    ok(moving.targets.every((x) => x.key !== 'rcPlay') && !moving.rec.images.length, 'not parked: no picture, no Play');
    eq(keys({ view: 'source', tool: t, looks: [{ ok: true, text: 'a' }, { ok: false, text: 'b', why: 'no' }] }), ['rcS_0', 'rcClose'], 'only a plane with a picture can be picked');
    ['home', 'clips', 'play', 'source', 'logs'].forEach((v) => ui.draw(new ui.Recorder(), { view: v, tool: t, clips: clips, looks: [] }).targets
        .forEach((x) => ok(x.x >= 0 && x.y >= 0 && x.x + x.w <= ui.W && x.y + x.h <= ui.H, v + ': ' + x.key + ' is on the screen')));
    eq([ui.when('20261223-181500'), ui.duration(64100)], ['23.12.2026  18:15:00', '1:04']);
    eq(ui.status({ tool: Object.assign({ problem: 'x' }, t) }), ['x', 'bad'], 'a problem shows');
});

test('reverse, from either message', () => {
    eq([{ statusActualStageDrive: 'R' }, { statusActualStageDrive: 2 }, { statusActualStageDrive: 'D', statusActualGearDrive: 'G1' }, { statusActualGearDrive: 'R' }, { statusActualGearDrive: 1 },
        { statusActualGearDrive: 'N_OR_P' }, { statusActualGearDrive: 5 }, { statusActualStageDrive: 15 }, {}, null].map(reverse.gearbox), [true, true, false, true, true, false, false, null, null, null]);
    eq(['R', 2, 'P', 3, '_4', 8, 0, 15, undefined].map((x) => reverse.selection({ statusGearSelectionDrive: x })), [true, true, false, false, false, false, null, null, null]);
});

test('package: modules, requires, Node 8, the manifest, shared files, the component', () => {
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'mgu-app.json'), 'utf8'));
    const builtins = ['events', 'fs', 'path', 'os', 'net', 'child_process'];
    eq(fs.readdirSync(path.join(ROOT, 'src')).map((f) => 'src/' + f).sort(), app.modules.slice().sort(), 'mgu-app.json lists every module');
    const comp = JSON.parse(fs.readFileSync(path.join(TOOL, 'component.json'), 'utf8'));
    const js = app.modules.map((m) => path.join(ROOT, m)).concat(comp.files.filter((f) => /\.js$/.test(f.from)).map((f) => path.join(TOOL, f.from)));
    js.forEach((f) => {
        const src = fs.readFileSync(f, 'utf8');
        (src.match(/require\('([^']+)'\)/g) || []).map((r) => r.slice(9, -2)).forEach((r) => ok(r[0] === '.' || app.sdk.indexOf(r) >= 0 || builtins.indexOf(r) >= 0, f + ': may require ' + r));
        const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
        ok(!/\?\.|\?\?|Object\.fromEntries|\bBigInt\b|\.flat\(|\.finally\(|recursive|catch \{/.test(code), f + ': Node 8 only');
    });
    ['someip_link.js', 'gpu.js', 'ui_font.js', 'log_ring.js', 'gate.js'].forEach((f) => ok(fs.readFileSync(path.join(ROOT, 'src', f), 'utf8') ===
        fs.readFileSync(path.join(ROOT, '..', '..', 'airplay', 'app', 'src', f), 'utf8'), f + ' is the same as AirPlay\'s (copy it again)'));
    const cls = (p) => { const s = fs.readFileSync(p, 'utf8'); return s.slice(s.indexOf('class JsonLink'), s.indexOf('module.exports')); };
    ok(cls(path.join(ROOT, 'src/links.js')) === cls(path.join(ROOT, '../../remoteplay/app/src/links.js')), 'JsonLink is Remote Play\'s');
    const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'package/manifest.json'), 'utf8')).proxies;
    eq(man['de.bmw.infrastructure.VehicleInformation'], { instances: ['1'], attributes: { statusGearboxDrive: 's', DataPowerTrain2: 's' } }, 'the gear is declared');
    ok(man['de.bmw.infotainment.vehicle.Vehicle2'] && !Object.keys(man).some((k) => /Tasu/i.test(k)), 'the speed; no diagnostic link');
    eq(JSON.parse(fs.readFileSync(path.join(ROOT, 'package/package.json'), 'utf8')).mguAppStartType, 'autostart', 'it knows about reverse without being opened');
    const rows = fs.readFileSync(path.join(ROOT, 'package/rhmiData/uiDescriptions/ID8/uiDescription.json'), 'utf8');
    ['rcStatus', 'rcAuto', 'rcRecord', 'rcUsb', 'rcLogs', 'rcOlder', 'rcNewer', 'rcLine29'].forEach((r) => ok(rows.indexOf('"' + r + '"') > 0, 'the list has ' + r));
    eq(tool.VERSION, comp.version, 'the recorder says its component\'s version');
    ok(!/SETPLANE|SETCRTC|ATOMIC|PAGE_FLIP|SET_MASTER|PROT_WRITE, MAP_SHARED|videodev2|VIDIOC/.test(fs.readFileSync(path.join(TOOL, 'ida-rearcap.c'), 'utf8')), 'ida-rearcap changes nothing on the display and opens no camera');
    [['x86_64', 62], ['aarch64', 183]].forEach((a) => {
        const b = fs.readFileSync(path.join(TOOL, 'bin', a[0], 'ida-rearcap'));
        eq([b.toString('latin1', 1, 4), b.readUInt16LE(18)], ['ELF', a[1]], a[0] + ' program');
    });
});

/* a stand-in JPEG: only its ends matter to the movie */
const jpg = (k) => { const b = Buffer.alloc(40 + k, k); b.writeUInt16BE(0xffd8, 0); b.writeUInt16BE(0xffd9, b.length - 2); return b; };
test('a clip: written, finished, read back', () => {
    const base = path.join(tmp('mov'), 'a');
    const w = new mov.Writer(base, 1280, 480);
    [500, 583, 667, 750].forEach((ms, i) => w.add(jpg(i), ms));
    ok(fs.existsSync(base + '.part') && !fs.existsSync(base + '.mov'));
    w.finish(1e9);
    const b = fs.readFileSync(base + '.mov'), ix = mov.readIndex(base);
    eq([ix.w, ix.h, ix.ms, ix.frames.map((f) => f.ms)], [1280, 480, 250, [0, 83, 167, 250]]);
    ix.frames.forEach((f, i) => ok(b.slice(f.at, f.at + f.size).equals(jpg(i)), 'picture ' + i + ' is where the index says'));
    const l = ix.frames[3], end = l.at + l.size;
    eq([b.toString('latin1', 4, 8), b.toString('latin1', 24, 28), b.readUInt32BE(32), b.toString('latin1', end + 4, end + 8), end + b.readUInt32BE(end)], ['ftyp', 'mdat', end - 20, 'moov', b.length], 'the atoms fill the file');
    const none = new mov.Writer(base + '2', 100, 100);
    eq([none.finish(), fs.existsSync(base + '2.part'), fs.existsSync(base + '2.idx')], [null, false, false], 'no picture: no clip');
});

test('the power goes away: what\'s whole is kept', () => {
    const dir = tmp('power'), id = '20261223-120000', base = path.join(dir, id);
    const w = new mov.Writer(base, 640, 240);
    for (let i = 0; i < 6; i++) w.add(jpg(i), i * 80);
    w.abandon();
    const ix = mov.readIndex(base);
    fs.truncateSync(base + '.part', ix.frames[5].at + 7);                      // the last picture cut off
    const fd = fs.openSync(base + '.part', 'r+'); fs.writeSync(fd, Buffer.alloc(ix.frames[4].size), 0, ix.frames[4].size, ix.frames[4].at); fs.closeSync(fd);   // and one never reached the disk
    fs.writeFileSync(path.join(dir, '20261223-110000.part'), 'x');              // nothing to save
    fs.writeFileSync(path.join(dir, 'notes.part'), 'x');                        // not ours
    const c = new Clips(dir).open();
    eq(c.list.map((x) => [x.id, x.n, x.ms]), [[id, 4, 240]], 'four of six');
    eq(fs.readdirSync(dir).sort(), [id + '.idx', id + '.mov', 'notes.part'].sort());
});

test('the store: room, kept clips, ids, USB', () => {
    const dir = tmp('store');
    for (let i = 0; i < 5; i++) { fs.writeFileSync(path.join(dir, '20261223-10000' + i + '.mov'), Buffer.alloc(1000)); }
    let free = 1e6;
    const stick = tmp('stick');
    let mounts = [];
    const c = new Clips(dir, { free: () => free, mounts: () => mounts }).open();
    c.keep('20261223-100000', true);
    eq([c.makeRoom(3500, 0, 0), c.list.map((x) => x.id.slice(-1))], [null, ['0', '3', '4']], 'the oldest not kept go');
    eq([c.makeRoom(3500, 0, 1000), c.list.map((x) => x.id.slice(-1))], [null, ['0', '4']], 'the clip being written counts');
    free = 100;
    ok(/storage is almost full/.test(c.makeRoom(1e6, 5000, 0)), 'the head unit\'s reserve');
    eq(c.list.map((x) => x.id.slice(-1)), ['0'], 'a kept clip is never removed');
    ok(new Clips(dir).open().kept['20261223-100000'], 'kept over a restart');
    ['../x', 'kept.json', '20261223-100000/..', ''].forEach((id) => assert.throws(() => c.base(id), /no such clip/)); n++;
    const at = new Date(2026, 11, 23, 10, 0, 0);
    eq(c.newId(at), '20261223-100000-2', 'a taken name');
    eq(usbMounts('/dev/sda1 /media/usb\\040one vfat rw,noatime 0 0\n/dev/mmcblk0p3 /var/opt ext4 rw 0 0\n/dev/sdb1 /mnt/b vfat ro,nosuid 0 0\n'), [{ dir: '/media/usb one', ro: false }, { dir: '/mnt/b', ro: true }]);
    const no = (re, m) => c.toUsb().then(() => { throw new Error('copied'); }, (e) => ok(re.test(e.message), m + ': ' + e.message));
    return no(/No USB stick/, 'none').then(() => { mounts = [{ dir: stick, ro: true }]; return no(/read-only/, 'read-only'); })
        .then(() => { mounts = [{ dir: stick, ro: false }]; return c.toUsb(); })
        .then((r) => { eq([r.copied, r.there], [1, 0]); return c.toUsb(); })
        .then((r) => { eq([r.copied, r.there], [0, 1], 'again: nothing to do'); eq(fs.readdirSync(path.join(stick, 'Rear Camera')), ['20261223-100000.mov']); });
});

test('which plane has the camera', () => {
    const hmi = { card: 'c', plane: 31, w: 2880, h: 1080, format: 'XR24', yuv: false, readable: true, screen: [2880, 1080] };
    const dials = { card: 'c', plane: 60, w: 1920, h: 720, format: 'XR24', yuv: false, readable: true, screen: [1920, 720] };
    const cam = { card: 'c', plane: 47, w: 1280, h: 480, format: 'NV12', yuv: true, readable: true, screen: [2880, 1080] };
    const layer = Object.assign({}, cam, { format: 'XR24', yuv: false });
    const p = (a, b) => { const x = tool.pick(a, b); return x && x.plane; };
    eq(p([hmi, dials], [hmi, dials, cam]), 47, 'video that came with reverse');
    eq(p([hmi, dials], [hmi, dials, layer]), 47, 'a layer that came with reverse');
    eq(p(null, [hmi, dials, layer]), 31, 'nothing to compare with: the centre screen');
    eq(p([hmi, dials], [hmi, dials]), 31, 'drawn into the head unit\'s picture: the centre screen');
    eq(p([], [Object.assign({}, cam, { readable: false })]), null, 'not readable');
    eq(p([], [Object.assign({}, cam, { w: 64, h: 64 })]), null, 'a cursor');
    const s = tool.clean({ tail: 99, fps: 'x', source: { card: '/etc/passwd', plane: 1 }, auto: false });
    eq([s.tail, s.fps, s.source, s.auto], [30, 12, null, false], 'settings are checked');
});

/* ---- the real programs. "planes" is made up (planes.txt), the rest is the real ida-rearcap */
function capture(dir) {
    const f = path.join(dir, 'capture');
    fs.writeFileSync(f, '#!/bin/sh\nif [ "$1" = planes ]; then cat "' + dir + '/planes.txt"; exit 0; fi\nexec "' + BIN + '" "$@"\n', { mode: 0o755 });
    return f;
}
const line = (fmt, plane, o) => JSON.stringify(Object.assign({ card: 'test:' + fmt, plane: plane, crtc: 1, screen: [2880, 1080], w: 1280, h: 480, format: 'NV12', yuv: /nv12/.test(fmt), readable: true }, o)) + '\n';

test('ida-rearcap: every format and layout gives the right colours', () => {
    if (!RUNS) return;
    eq(cp.spawnSync(BIN, ['nonsense']).status, 64);
    ok(/ERROR /.test(cp.spawnSync(BIN, ['still', '/dev/no-such-card', '1', '480']).stderr), 'no card: says so');
    ['xr24', 'xb24', 'rg16', 'xr30', 'nv12', 'yuyv', 'uyvy'].forEach((f) => ['linear', 'x', 'y'].forEach((t) => {
        const s = tool.parseStill(cp.spawnSync(BIN, ['still', 'test:' + f + ':' + t, '1', '320']).stdout);
        const at = (x, y) => Array.from(s.rgba.slice((y * s.w + x) * 4, (y * s.w + x) * 4 + 3)).map((v) => (v > 240 ? 1 : v < 15 ? 0 : -1)).join('');
        eq([s.w, s.h, at(80, 30), at(240, 30), at(80, 90), at(240, 90)], [320, 120, '100', '010', '001', '111'], f + ' ' + t);
    }));
});

const app = () => {
    /* BMW's SDK, as far as the app uses it */
    const EventEmitter = require('events');
    const fields = {};
    class OnlineApp extends EventEmitter {
        start() { setImmediate(() => this.emit('initialized')); return Promise.resolve(); }
        getAppId() { return 'ida_rearcam'; }
        initialized() { return Promise.resolve(); }
        registerActive() { return Promise.resolve(); } registerHmiVisible() { return Promise.resolve(); }
        unregisterHmiVisible() { return Promise.resolve(); } registerInactive() { return Promise.resolve(); }
        destroyBundles() { return Promise.resolve(); }
    }
    const made = [];
    class Spy extends OnlineApp { constructor() { super(); made.push(this); } }
    const lines = [];
    const sdk = {
        'oap-sdk/src/core/OnlineApp.js': Spy,
        'oap-sdk/src/logging/logging': { getSDKLogger: () => ({ info: (t) => lines.push(t), warn: (t) => lines.push('W ' + t), error: (t) => lines.push('E ' + t) }) },
        'oap-sdk/src/someip/someipBuilders': { buildTypedProxy: () => Promise.resolve({ init: () => Promise.resolve(), waitUntilAvailable: () => Promise.resolve(),
            statusGearboxDrive: field('statusGearboxDrive'), DataPowerTrain2: field('DataPowerTrain2'), statusCarSpeed2: field('statusCarSpeed2') }) },
    };
    function field(name) { return { subscribe: (fn) => { fields[name] = fn; return Promise.resolve(); }, getValue: () => Promise.resolve(null) }; }
    return { sdk: sdk, fields: fields, made: made, lines: lines };
};

test('reverse to clip: the app, the recorder and ida-rearcap together', () => {
    if (!RUNS) return undefined;
    const dir = tmp('all'), run = tmp('run'), stick = tmp('usb');
    const planes = (t) => fs.writeFileSync(path.join(dir, 'planes.txt'), t);
    const hmi = line('xr24:x', 31, { format: 'XR24', w: 2880, h: 1080 }), cam = line('nv12:y', 47);
    planes(hmi);
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"tail":0,"fps":20,"clipSeconds":10}');
    const quiet = process.stdout.write;
    const cam1 = new tool.RearCam({ run: run, data: dir, capture: capture(dir), free: () => 1e12, mounts: () => [{ dir: stick, ro: false }],
        times: { settle: 100, app: 300, retry: 200, room: 300, base: 50 } });
    cam1.log = function (l, t) { this._broadcast({ ev: 'log', level: l, text: t }); };
    // the app, its socket path pointed at the test's
    const S = app(), links = require('../src/links.js'), load = Module._load;
    links.REC_SOCKET = path.join(run, 'ctl.sock');
    const home = process.env.HOME;
    process.env.HOME = tmp('home');
    const pics = {};
    let a;
    return cam1.start().then(() => {
        Module._load = function (r) { return S.sdk[r] || load.apply(this, arguments); };
        try { require('../src/ida_rearcam.js'); } finally { Module._load = load; process.env.HOME = home; }
        a = S.made[0];
        a._gpu = { ready: true, visible: true, waiting: false, sentAt: 0, picture: (id, w, h, d) => { pics[id] = [w, h, d.length]; }, claim: () => 0, frame: () => 0, show: () => 0, close: () => 0 };
        a._visible = true;
        return until(() => a._tool && S.fields.statusGearboxDrive && cam1.before, 5000, 'start');
    }).then(() => {
        eq([a._reverse, cam1.reverse, cam1.wanted], [null, false, false], 'nothing said yet');
        S.fields.statusCarSpeed2({ speedVehicleCentreOfGravity: 0 });
        planes(hmi + cam);
        S.fields.statusGearboxDrive({ statusActualStageDrive: 'R' });
        return until(() => cam1.writer && cam1.writer.frames.length > 5 && cam1.looks.length === 2, 5000, 'recording');
    }).then(() => {
        eq([cam1.source.plane, cam1.writer.w, cam1.writer.h], [47, 1280, 480], 'the first reverse finds the camera\'s plane');
        S.fields.statusGearboxDrive({ statusActualStageDrive: 'D' });
        return until(() => a._clips.length === 1 && a._last.pic, 5000, 'clip in the app');
    }).then(() => {
        eq([cam1.proc, cam1.writer, a._tool.recording], [null, null, false], 'out of reverse: it ends');
        eq(pics[ui.PIC.last], [426, 160, 426 * 160 * 4], 'its picture is on the home screen');
        const ff = cp.spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,width,height,nb_read_frames', '-of', 'csv=p=0', path.join(dir, 'clips', a._clips[0].id + '.mov')], { encoding: 'utf8' });
        if (!ff.error) eq(ff.stdout.trim() + ff.stderr, 'mjpeg,1280,480,' + a._clips[0].n, 'ffmpeg reads the movie');
        a._press('rcLast');
        return until(() => a._play && a._play.pic && !a._play.playing, 8000, 'played to the end');
    }).then(() => {
        eq([a._play.ms, pics[ui.PIC.play]], [a._clips[0].ms, [640, 240, 640 * 240 * 4]]);
        a._press('rcKeep');
        return until(() => a._clips[0].kept, 2000, 'kept');
    }).then(() => {
        S.fields.statusCarSpeed2({ speedVehicleCentreOfGravity: 64 * 20 });
        a._press('rcPlay');
        eq(a._play.playing, false, 'driving: no playing');
        a._press('rcClose'); a._pressedAt = {}; a._press('rcClose');
        a._press('rcSource');
        return until(() => a._pics[0] && a._pics[1], 3000, 'the sources');
    }).then(() => {
        eq(a._looks.map((l) => [l.plane, l.guess, l.ok]), [[31, false, true], [47, true, true]]);
        a._press('rcS_0');
        return until(() => a._tool.source, 2000, 'picked');
    }).then(() => {
        eq(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).source, { card: 'test:xr24:x', plane: 31, crtc: 1 }, 'the pick is kept');
        S.fields.DataPowerTrain2({ statusGearSelectionDrive: 2 });
        return until(() => cam1.writer && cam1.writer.frames.length > 2, 3000, 'recording again');
    }).then(() => {
        eq(cam1.source.plane, 31, 'from the plane picked');
        const w = cam1.writer;
        cam1.settings.clipSeconds = 0.2;
        return until(() => cam1.writer && cam1.writer !== w, 3000, 'the next clip').then(() => { cam1.settings.clipSeconds = 600; });
    }).then(() => {
        const p = cam1.proc;
        p.kill('SIGKILL');
        return until(() => cam1.proc && cam1.proc !== p && cam1.writer, 3000, 'started again after the reader died');
    }).then(() => {
        a._rec.closed = true; a._rec.sock.destroy();           // the app dies in reverse
        return until(() => !cam1.wanted && !cam1.proc, 3000, 'the end without the app');
    }).then(() => {
        cam1.clips.free = () => 1000;
        cam1._setManual(true);
        return until(() => cam1.problem, 2000, 'the storage said');
    }).then(() => {
        ok(/almost full/.test(cam1.problem) && !cam1.proc && !cam1.writer, 'no room: no recording');
        eq(cam1.clips.list.length, 1, 'only the kept clip is left');
        // what anyone on the socket could ask for
        const c = net.createConnection(path.join(run, 'ctl.sock'));
        let got = '';
        c.on('data', (d) => { got += d; });
        c.write('nonsense\n[]\nnull\n{"id":1,"op":"delete","clip":"../settings"}\n{"id":2,"op":"frame","clip":"../../etc/passwd"}\n{"id":3,"op":"set","source":{"card":"/dev/sda","plane":1}}\n{"id":4,"op":"status"}\n');
        return until(() => /"id":4/.test(got), 2000, 'answers').then(() => {
            c.destroy();
            const r = got.trim().split('\n').map((l) => JSON.parse(l));
            [1, 2, 3].forEach((i) => eq(r.filter((m) => m.id === i)[0].ok, false, 'refused: ' + i));
        });
    }).then(() => { cam1.stop(); process.stdout.write = quiet; });
});

/* run them in order */
tests.reduce((p, t) => p.then(() => Promise.resolve().then(t[1]).catch((e) => { e.message = t[0] + ': ' + e.message; throw e; })), Promise.resolve())
    .then(() => { console.log(n + ' checks passed'); process.exit(0); },
        (e) => { console.error('FAIL ' + e.message + '\n' + (e.stack || '').split('\n').slice(1, 5).join('\n')); process.exit(1); });
