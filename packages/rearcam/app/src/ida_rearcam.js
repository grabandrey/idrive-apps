'use strict';
/*
 * Rear Camera: records the rear parking camera while you reverse, on a car without the 360 cameras or BMW's own Drive
 * Recorder. An iDrive 8 app; the recording itself is the root tool's (packages/rearcam/tool), which reads the picture
 * the head unit is showing. The app
 *
 *   - starts with the head unit (package.json mguAppStartType autostart) and tells the tool when the car goes in and out
 *     of reverse (VehicleInformation, reverse.js), with or without its screen open;
 *   - shows the clips and plays them while parked, picks the source, and copies the clips to a USB stick.
 *
 * Built on the head unit by MGU Store against the car's own oap-sdk (mgu-app.json).
 */
const os = require('os');
const fs = require('fs');
const path = require('path');
const OnlineApp = require('oap-sdk/src/core/OnlineApp.js');
const logging = require('oap-sdk/src/logging/logging');
const { SomeipLink } = require('./someip_link.js');
const { Gpu } = require('./gpu.js');
const ui = require('./ui.js');
const { JsonLink, REC_SOCKET } = require('./links.js');
const { LogRing } = require('./log_ring.js');
const { Gate } = require('./gate.js');
const reverse = require('./reverse.js');

const LOGFILE = settingsFile('rearcam.log');
const logger = new LogRing(logging.getSDKLogger(), LOGFILE);

const STATE = 'ST_OnlineApps_RearCam';
const STATUS = 'rcStatus';
const LIST_BUTTONS = ['rcAuto', 'rcRecord', 'rcUsb', 'rcLogs', 'rcOlder', 'rcNewer'];
const LINE_ROWS = 30;
const RENDER_MS = 1000;
const FRAME_MS = 100;
const THUMB_W = 480, PLAY_W = 720;
const PLAY_MS = 100;                // the player looks for its next picture this often
const SURE_MS = 4000;               // Delete, pressed again within this
const ID8_AREA = { x: 0, y: 76, w: 2880, h: 764 };
const FOREGROUND_REASONS = ['ENTRY_POINT', 'LUM', 'BOOKMARK', 'START_WIDGET', 'TRIGGER_HMI', 'SPEECH_COMMAND'];
const isTrue = (v) => v === true || v === 1 || v === 'true' || v === '1';

function within(p, ms, what) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => { logger.warn(what + ': no answer after ' + ms + ' ms, going on'); resolve(); }, ms); });
    return Promise.race([Promise.resolve(p), late])
        .catch((err) => logger.warn(what + ' failed: ' + (err && err.message)))
        .then((v) => { clearTimeout(timer); return v; });
}

function settingsFile(name) {
    const dirs = [process.env.HOME, process.cwd(), os.tmpdir()];
    for (let i = 0; i < dirs.length; i++) {
        if (!dirs[i]) continue;
        const p = path.join(dirs[i], name);
        try { fs.appendFileSync(p, ''); return p; } catch (e) { /* next */ }
    }
    return null;
}

class RearCamApp extends OnlineApp {
    constructor() {
        super();
        this._state = null;
        this._comps = {};
        this._byId = {};
        this._written = {};
        this._visible = false;
        this._shutdown = null;
        this._opening = null;
        this._dirty = true;
        this._timers = [];
        this._gpu = null;
        this._placement = null;
        this._ui = { rec: new ui.Recorder(), targets: [], focus: null, pressed: null, down: null, downX: 0, key: '', timer: null };

        this._view = 'home';
        this._note = null;
        this._warn = false;
        this._logPage = 0;
        this._page = 0;
        this._tool = null;              // the recorder's state
        this._clips = [];
        this._last = null;              // the newest clip: { id, ms, pic }
        this._pics = [];                // the page's (or the sources') pictures: { w, h, n } once uploaded
        this._picJob = 0;
        this._looks = [];
        this._play = null;              // { clip, ms, playing, pic, asking, sure }
        this._n = 0;
        this._reverse = null;
        this._gearSeen = [];
        this._rec = new JsonLink('recorder', REC_SOCKET, logger);
        this._link = new SomeipLink(logger);
        this._gate = new Gate({ log: logger });
        this._gate.on('change', (parked) => { if (!parked && this._play) this._play.playing = false; this._dirty = true; });
        logger.on('line', () => { if (this._view === 'logs') this._dirty = true; });

        this.on('initialized', () => { this._init().catch((err) => logger.error('init failed: ' + (err && err.message))); });
        this.on('shutdown', (reason) => this._stop(reason));
        this.on('error', (err) => logger.warn('OnlineApp error: ' + (err && err.message)));
        this.on('entryPointExecute', (uuid) => this._open(uuid));
        this.on('changeVisibility', (data) => { if (data && data.visible === false) this._setVisible(false); });
    }

    _init() {
        logger.info('Rear Camera ' + this.getAppId() + ' starting; log ' + (LOGFILE || 'not kept'));
        this._startLink();
        this._watchCar();                           // with or without the screen
        this._timers.push(setInterval(() => { if (this._dirty) this._render(); }, RENDER_MS));
        this._timers.push(setInterval(() => this._playTick(), PLAY_MS));
        if (!this.rhmiApplication) { logger.info('no RhmiApplication for this start reason; running without a screen'); return this.initialized(); }
        const data = this.getVisibilityData && this.getVisibilityData();
        const reason = (data && data.reason) || this.startReason;
        const foreground = FOREGROUND_REASONS.indexOf(reason) >= 0;
        return this._setupRhmi()
            .then(() => this._startGpu())
            .then(() => this._pushRows())
            .then(() => this._registerEntryPoint().catch((err) => logger.warn('entry point: ' + (err && err.message) + '; starting without it')))
            .then(() => { if (foreground) this.registerActive(); return this.initialized(); })
            .then(() => {
                if (foreground) this._setVisible(true);
                const last = this.getLastExecutedEntryPointUuid && this.getLastExecutedEntryPointUuid();
                return last ? this._open(last) : undefined;
            });
    }

    /* ---- the car ---- */
    _watchCar() {
        const gear = (name, read, raw) => (v) => {
            const r = String(raw(v));
            if (this._gearSeen.length < 24 && this._gearSeen.indexOf(name + r) < 0) { this._gearSeen.push(name + r); logger.info('gear: ' + name + ' ' + r); }
            const on = read(v);
            if (on === null || on === this._reverse) return;
            this._reverse = on;
            this._dirty = true;
            this._tellReverse();
        };
        this._link.open('de.bmw.infrastructure.VehicleInformation', '1', { fields: {
            statusGearboxDrive: gear('gearbox', reverse.gearbox, (v) => v && v.statusActualStageDrive + '/' + v.statusActualGearDrive),
            DataPowerTrain2: gear('selection', reverse.selection, (v) => v && v.statusGearSelectionDrive),
        } }).catch(() => logger.warn('gear not available yet: Auto can\'t know when the car is in reverse'));
        this._link.open('de.bmw.infotainment.vehicle.Vehicle2', '1', { fields: { statusCarSpeed2: (v) => {
            const raw = v && v.speedVehicleCentreOfGravity;
            if (typeof raw === 'number' && raw !== 65535) this._gate.speed(raw * 0.015625);
        } } }).catch(() => logger.warn('speed not available: clips can\'t be played (only while parked)'));
        this._timers.push(setInterval(() => this._gate.tick(), 1000));
    }
    _tellReverse() {
        if (this._reverse !== null && this._rec.ready) this._rec.ask({ op: 'reverse', on: this._reverse }).catch((err) => logger.warn('recorder: ' + err.message));
    }

    /* ---- the recorder ---- */
    _startLink() {
        const r = this._rec;
        r.on('ready', () => {
            r.ask({ op: 'status' }).then((s) => { this._tool = s; logger.info('recorder ' + s.version + ': ' + s.clips + ' clips'); this._dirty = true; }, (err) => logger.warn('recorder: ' + err.message));
            this._tellReverse();
            this._loadClips();
        });
        r.on('lost', () => { this._tool = null; this._dirty = true; });
        r.on('state', (s) => {
            const looks = this._tool && this._tool.looks;
            this._tool = s;
            if (this._view === 'source' && s.looks !== looks) this._loadLooks();
            this._dirty = true;
        });
        r.on('clips', () => this._loadClips());
        r.on('log', (m) => (m.level === 'warn' || m.level === 'error' ? logger.warn : logger.info).call(logger, String(m.text)));
        r.connect();
    }

    _say(text, warn) { this._note = text; this._warn = !!warn; this._dirty = true; }
    _ask(msg, what, ms) { return this._rec.ask(msg, ms).catch((err) => { logger.warn(what + ': ' + err.message); this._say(what + ': ' + err.message, true); throw err; }); }

    /* a picture from the recorder, uploaded under an id -> { w, h, n } */
    _upload(id, p) {
        if (this._gpu) this._gpu.picture(id, p.w, p.h, Buffer.from(p.rgba, 'base64'));
        return { w: p.w, h: p.h, n: ++this._n };
    }
    _thumb(id, clip) { return this._rec.ask({ op: 'frame', clip: clip.id, ms: Math.min(1500, clip.ms / 2), w: THUMB_W }).then((p) => this._upload(id, p)); }

    _loadClips() {
        this._rec.ask({ op: 'clips' }).then((r) => {
            this._clips = r.clips;
            const newest = r.clips[0];
            if (!newest) this._last = null;
            else if (!this._last || this._last.id !== newest.id) this._last = { id: newest.id, ms: newest.ms, pic: null };
            if (this._play) this._play.clip = r.clips.filter((c) => c.id === this._play.clip.id)[0] || this._play.clip;
            this._page = Math.min(this._page, ui.clipPages(r.clips.length) - 1);
            this._dirty = true;
            this._loadPics();
        }, (err) => logger.warn('clips: ' + err.message));
    }

    /* the pictures the screen shows, one after another; a newer call takes over. Nothing while the screen is closed */
    _loadPics() {
        if (!this._visible || !this._gpu || !this._rec.ready) return;
        const job = ++this._picJob, todo = [];
        const last = this._last;
        if (this._view === 'home' && last && !last.pic) todo.push(() => this._thumb(ui.PIC.last, last).then((p) => { last.pic = p; }));
        if (this._view === 'clips') {
            const page = this._clips.slice(this._page * ui.PER_PAGE, (this._page + 1) * ui.PER_PAGE);
            const had = this._pics;
            this._pics = page.map((c, i) => (had[i] && had[i].id === c.id ? had[i] : null));
            const pics = this._pics;
            page.forEach((c, i) => { if (!pics[i]) todo.push(() => this._thumb(ui.PIC.clip + i, c).then((p) => { pics[i] = Object.assign({ id: c.id }, p); })); });
        }
        if (this._view === 'source') {
            const pics = this._pics = [];
            this._looks.slice(0, ui.PER_PAGE).forEach((l, i) => { if (l.ok) todo.push(() => this._rec.ask({ op: 'look', n: i }).then((p) => { pics[i] = this._upload(ui.PIC.source + i, p); })); });
        }
        todo.reduce((p, f) => p.then(() => (job === this._picJob ? f().then(() => { this._dirty = true; this._frame(); }, (err) => logger.warn('picture: ' + err.message)) : undefined)), Promise.resolve());
    }
    _loadLooks() {
        this._rec.ask({ op: 'looks' }).then((r) => { this._looks = r.looks; this._dirty = true; if (this._view === 'source') this._loadPics(); }, (err) => logger.warn('sources: ' + err.message));
    }

    /* ---- the player: the picture for the clip's time now, as fast as they come ---- */
    _openClip(id) {
        const clip = this._clips.filter((c) => c.id === id)[0];
        if (!clip) return;
        this._go('play');
        this._play = { clip: clip, ms: 0, playing: this._gate.parked === true, pic: null, at: Date.now(), shown: -1, asking: false, sure: 0, error: null };
        this._playTick();
    }
    _playTick() {
        const p = this._play;
        if (!p || this._view !== 'play') return;
        const now = Date.now();
        if (p.sure && now - p.sure > SURE_MS) { p.sure = 0; this._dirty = true; }
        if (p.playing) p.ms = Math.min(p.clip.ms, p.ms + now - p.at);
        p.at = now;
        if (p.playing && p.ms >= p.clip.ms) p.playing = false;
        if (this._gate.parked !== true || !this._visible || p.asking || p.shown === p.ms || !this._rec.ready) return;
        if (this._gpu && this._gpu.waiting && now - this._gpu.sentAt < 1000) return;
        const ms = p.ms;
        p.asking = true;
        this._rec.ask({ op: 'frame', clip: p.clip.id, ms: ms, w: PLAY_W }).then((r) => {
            if (this._play !== p) return;
            p.pic = this._upload(ui.PIC.play, r);
            p.shown = ms;
            this._frame();
        }, (err) => { p.playing = false; p.shown = ms; p.error = err.message; this._dirty = true; }).then(() => { p.asking = false; });
    }
    _seek(ms) { const p = this._play; if (!p) return; p.ms = Math.max(0, Math.min(p.clip.ms, Math.round(ms))); p.at = Date.now(); this._playTick(); }

    /* ---- what the buttons do ---- */
    _go(view) {
        this._view = view;
        this._note = null; this._warn = false;
        this._pics = [];
        this._picJob++;
        if (view !== 'play') this._play = null;
        this._written = {};
        this._loadPics();
    }

    _press(name, x) {
        const now = Date.now();
        this._pressedAt = this._pressedAt || {};
        if (now - (this._pressedAt[name] || 0) < 400) return;        // the same press by both paths
        this._pressedAt[name] = now;
        const t = this._tool, p = this._play, quiet = () => null;
        const clip = /^rcC_(.+)$/.exec(name), src = /^rcS_(\d)$/.exec(name);
        if (clip) this._openClip(clip[1]);
        else if (src) {
            const l = this._looks[+src[1]];
            if (l) this._ask({ op: 'set', source: { card: l.card, plane: l.plane, crtc: l.crtc } }, 'Source').then((s) => { this._tool = s; this._say('Records this one from now on.'); }, quiet);
        } else if (name === 'rcGuess') this._ask({ op: 'set', source: null }, 'Source').then((s) => { this._tool = s; this._say('Guesses the source.'); }, quiet);
        else if (name === 'rcAuto' && t) this._ask({ op: 'set', auto: !t.auto }, 'Auto').then((s) => { this._tool = s; this._dirty = true; }, quiet);
        else if (name === 'rcRecord' && t) {
            const on = !t.manual;
            this._ask({ op: 'record', on: on }, 'Record').then(() => this._say(on ? 'Recording what the display shows: open the camera view now. Stop it here (at most 10 minutes).' : 'Stopped.'), quiet);
        } else if (name === 'rcUsb' && t && !t.copying) {
            this._say('Copying to the USB stick...');
            this._ask({ op: 'usb' }, 'USB', 60 * 60 * 1000).then((r) => {
                const text = r.copied + (r.copied === 1 ? ' clip' : ' clips') + ' copied' + (r.there ? ', ' + r.there + ' there already' : '') + '. You can take the stick out.';
                logger.info('USB: ' + text + ' (' + r.dir + ')');
                this._say(text);
            }, quiet);
        } else if (name === 'rcClips') { this._page = 0; this._go('clips'); }
        else if (name === 'rcLast' && this._last) this._openClip(this._last.id);
        else if (name === 'rcSource') { this._looks = []; this._go('source'); this._loadLooks(); }
        else if (name === 'rcLogs') { this._logPage = 0; this._go(this._view === 'logs' ? 'home' : 'logs'); }
        else if (name === 'rcOlder' || name === 'rcNewer') {
            const d = name === 'rcOlder' ? 1 : -1;
            if (this._view === 'logs') this._logPage = Math.max(0, Math.min(ui.logPages(logger.lines.length, this._perPage()) - 1, this._logPage + d));
            else if (this._view === 'clips') { this._page = Math.max(0, Math.min(ui.clipPages(this._clips.length) - 1, this._page + d)); this._loadPics(); }
        } else if (name === 'rcClose') this._go(this._view === 'play' ? 'clips' : 'home');
        else if (p && name === 'rcPlay') {
            if (!p.playing && p.ms >= p.clip.ms) p.ms = 0;
            p.playing = !p.playing && this._gate.parked === true;
            p.at = now;
        } else if (p && name === 'rcBack5') this._seek(p.ms - 5000);
        else if (p && name === 'rcFwd5') this._seek(p.ms + 5000);
        else if (p && name === 'rcSeek' && x !== undefined) this._seek(p.clip.ms * x);
        else if (p && name === 'rcKeep') this._ask({ op: 'keep', clip: p.clip.id, on: !p.clip.kept }, 'Keep').catch(quiet);
        else if (p && name === 'rcDelete') {
            if (!p.sure) p.sure = now;
            else { p.playing = false; this._ask({ op: 'delete', clip: p.clip.id }, 'Delete').then(() => this._go('clips'), quiet); }
        }
        this._dirty = true;
        this._render();
        this._frame();
    }

    _perPage() { return this._gpu && this._gpu.ready ? ui.LOG_PER_PAGE : LINE_ROWS; }

    _model() {
        const v = this._view, p = this._play;
        return {
            view: v, focus: this._ui.focus, pressed: this._ui.pressed, note: this._note, warn: this._warn,
            tool: this._tool, reverse: this._reverse, parked: this._gate.parked, last: v === 'home' ? this._last : null,
            clips: v === 'clips' ? this._clips : null, page: this._page, pics: v === 'clips' || v === 'source' ? this._pics : null,
            looks: v === 'source' ? this._looks : null,
            play: v === 'play' && p ? { clip: p.clip, ms: p.ms, playing: p.playing, pic: p.pic, sure: !!p.sure, error: p.error } : null,
            logs: v === 'logs' ? logger.lines : null, logPage: this._logPage,
        };
    }

    /* ---- the HMI ---- */
    _setupRhmi() {
        const rhmi = this.rhmiApplication;
        this._state = rhmi.getByName(STATE);
        if (!this._state) return Promise.reject(new Error('uiDescription has no ' + STATE));
        this._comps[STATUS] = rhmi.getByName(STATUS);
        LIST_BUTTONS.forEach((name) => {
            const comp = rhmi.getByName(name);
            if (!comp) { logger.warn('uiDescription has no ' + name); return; }
            this._comps[name] = comp;
            try { this._byId[Number(comp.getId())] = name; } catch (e) { /* events from the component only */ }
            comp.on('action', () => this._press(name));
            comp.on('focus', (ev) => this._focus(name, isTrue(ev && ev.value)));
        });
        for (let i = 0; i < LINE_ROWS; i++) this._comps['rcLine' + i] = rhmi.getByName('rcLine' + i);
        rhmi.on('userEvent', (ev) => {
            const name = ev && this._byId[Number(ev.sourceId)];
            if (!name) return;
            if (ev.eventType === 'ACTION') this._press(name);
            if (ev.eventType === 'FOCUS') this._focus(name, isTrue((ev.parameterMap || {})[0]));
        });
        rhmi.on('applicationStackChanged', (stack) => {
            const keys = stack && typeof stack === 'object' ? Object.keys(stack) : [];
            if (keys.length) this._setVisible(Object.prototype.hasOwnProperty.call(stack, 'ROOT_APP'));
        });
        rhmi.on('restoreHmi', () => { this._written = {}; this._render(); });
        this._state.on('visible', (ev) => { if (ev && isTrue(ev.value)) this._setVisible(true); });
        return Promise.resolve();
    }

    _pushRows() {
        if (!this._state || !this._state.updateResources) return Promise.resolve();
        return within(this._state.updateResources(), 4000, 'screen resources').then(() => { this._written = {}; this._render(); });
    }

    _registerEntryPoint() {
        const descriptions = (this.appDescription && this.appDescription.application.entryPoints) || [];
        const ours = this.getEntryPoints().find((ep) => descriptions.some((d) => d.uuid === ep.getDescription().uuid));
        if (!ours) return Promise.reject(new Error('no entry point handed over by the manager'));
        const description = ours.getDescription();
        return ours.init()
            .then(() => this.rhmiApplication.mapEntryState(description.uuid, this._state))
            .then(() => ours.setAvailability('ENABLED'))
            .then(() => logger.info('entry point ' + description.name + ' ENABLED'));
    }

    _open(uuid, tries) {
        if (this._shutdown || !this.rhmiApplication || !uuid) return Promise.resolve();
        if (this._opening) return this._opening;
        if (tries === undefined) tries = 3;
        let again = false;
        this._opening = this._pushRows()
            .then(() => this.rhmiApplication.openEntryState(uuid))
            .then(() => { this._setVisible(true); this._written = {}; this._render(); })
            .catch((err) => {
                const text = String(err && err.message ? err.message : err) + ' ' + JSON.stringify(err || {});
                if (tries > 1 && /INVALID/.test(text)) again = true;
                else logger.warn('openEntryState failed: ' + text);
            })
            .then(() => { this._opening = null; if (again) setTimeout(() => this._open(uuid, tries - 1), 800); });
        return this._opening;
    }

    _setVisible(visible) {
        if (this._shutdown || this._visible === visible) return;
        this._visible = visible;
        if (!visible && this._play) this._play.playing = false;
        this._syncGpu();
        if (visible) { this._written = {}; this._render(); this._loadPics(); }
        const reports = visible ? [this.registerActive(), this.registerHmiVisible()] : [this.unregisterHmiVisible(), this.registerInactive()];
        reports.forEach((r) => Promise.resolve(r).catch((err) => logger.warn('app status report failed: ' + (err && err.message))));
    }

    _set(name, cell, value) {
        const comp = this._comps[name];
        const key = name + '.' + cell;
        if (!comp || this._written[key] === value) return;
        this._written[key] = value;
        Promise.resolve(comp.setValue(0, cell, value, typeof value === 'boolean' ? 'Bool' : 'Text'))
            .catch((err) => logger.warn('render ' + key + ' failed: ' + (err && err.message)));
    }

    /* the plain list: a status line, the buttons the list can do, and the log */
    _render() {
        this._dirty = false;
        if (!this.rhmiApplication || !this._state) return;
        const t = this._tool, logs = this._view === 'logs';
        this._set(STATUS, 'Text', this._note || ui.status({ tool: t })[0] + (t ? ' · ' + t.clips + ' clips' : ''));
        this._set('rcAuto', 'PrimaryText', logs || !t ? '' : t.auto ? 'Record in reverse: on (switch off)' : 'Record in reverse: off (switch on)');
        this._set('rcRecord', 'PrimaryText', logs || !t ? '' : t.manual ? 'Stop recording' : 'Record now');
        this._set('rcUsb', 'PrimaryText', logs || !t ? '' : t.copying ? 'Copying...' : 'Copy the clips to USB');
        this._set('rcLogs', 'PrimaryText', logs ? 'Close the logs' : 'Logs');
        this._set('rcOlder', 'PrimaryText', logs ? 'Older' : '');
        this._set('rcNewer', 'PrimaryText', logs ? 'Newer' : '');
        const lines = logs ? ui.logLines(logger.lines, this._logPage, LINE_ROWS) : [];
        for (let i = 0; i < LINE_ROWS; i++) this._set('rcLine' + i, 'PrimaryText', lines[i] ? ui.logText(lines[i]) : '');
        Promise.resolve(this.rhmiApplication.flush && this.rhmiApplication.flush()).catch(() => { /* next render */ });
    }

    /* ---- the drawn screen ---- */
    _startGpu() {
        if (this._gpu) return;
        const gpu = new Gpu('ida_rearcam', logger);
        this._gpu = gpu;
        gpu.on('ready', (scr, area) => {
            const a = area && area.w >= 1000 && area.h >= 400 ? area : scr.w === 2880 ? ID8_AREA : { x: 0, y: 0, w: scr.w, h: scr.h };
            this._placement = ui.placement(a);
            gpu.place(this._placement);
            this._ui.key = '';
            this._syncGpu();
        });
        gpu.on('touch', (phase, x, y) => this._touch(phase, x, y));
        gpu.on('closed', () => setTimeout(() => this._syncGpu(true), 700));
        gpu.on('lost', () => { this._ui.key = ''; });
        gpu.connect();
        this._ui.timer = setInterval(() => this._frame(), FRAME_MS);
    }

    _syncGpu(again) {
        const gpu = this._gpu;
        if (!gpu) return;
        const on = this._visible && gpu.ready && !this._shutdown;
        if (again && on) gpu.visible = false;
        gpu.show(on);
        if (on) { this._ui.key = ''; this._frame(); }
    }

    _frame() {
        const gpu = this._gpu, u = this._ui;
        if (!gpu || !gpu.ready || !gpu.visible) return;
        const m = this._model();
        const last = logger.lines[logger.lines.length - 1];
        const key = JSON.stringify(Object.assign({}, m, { logs: m.logs ? m.logs.length + ':' + (last && last.t + last.text) : null }));
        const now = Date.now();
        if (gpu.waiting && now - gpu.sentAt < 1000) return;
        if (key === u.key && now - gpu.sentAt < 1000) return;
        u.key = key;
        u.targets = ui.draw(u.rec, m).targets;
        gpu.claim([{ x: 0, y: 0, w: ui.W, h: ui.H }]);
        gpu.frame(u.rec);
    }

    _focus(name, on) {
        if (on) this._ui.focus = name;
        else if (this._ui.focus === name) this._ui.focus = null;
    }

    _touch(phase, x, y) {
        const u = this._ui, t = ui.hit(u.targets, x, y);
        if (phase === 1) { u.down = t ? t.key : null; u.pressed = u.down; this._frame(); return; }
        if (phase === 2) { if (!t || t.key !== u.down) u.pressed = null; return; }
        if (phase !== 3) return;
        const key = u.down;
        u.down = null;
        setTimeout(() => { if (!u.down) { u.pressed = null; this._frame(); } }, 150);
        if (t && t.key === key) this._press(key, (x - t.x) / t.w);
    }

    _stop(reason) {
        if (this._shutdown) return this._shutdown;
        logger.info('shutting down (' + reason + ')');
        this._timers.forEach((t) => { clearInterval(t); clearTimeout(t); });
        clearInterval(this._ui.timer);
        if (this._gpu) this._gpu.close();
        this._rec.close();              // in reverse, the recorder ends the clip by itself
        this._shutdown = within(Promise.resolve(this._link.stop()), 2000, 'stop')
            .then(() => this.destroyBundles().catch((err) => logger.info('destroyBundles: ' + (err && err.message))))
            .then(() => process.exit(0));
        return this._shutdown;
    }
}

const app = new RearCamApp();
app.start().catch((err) => { logger.error('failed to start: ' + (err && err.message)); });
