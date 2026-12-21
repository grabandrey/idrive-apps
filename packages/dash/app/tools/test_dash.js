'use strict';
/* node packages/dash/app/tools/test_dash.js: layouts and their checks, the shader, the view, the demo,
 * the service's checks and user layouts, the car-data decoding, the settings rows */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TOOL = path.join(__dirname, '../../tool');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-test-'));
process.env.DASH_DATA = tmp;                     // read by dash.js when it is loaded

const LY = require(path.join(TOOL, 'layouts.js'));
const BUILTIN = require(path.join(TOOL, 'layouts/builtin.js'));
const CH = require(path.join(TOOL, 'channels.js'));
const view = require(path.join(TOOL, 'view.js'));
const shader = require(path.join(TOOL, 'shader.js'));
const svc = require(path.join(TOOL, 'dash.js'));
const decode = require('../src/decode.js');
const m = require('../src/settings_model.js');

/* ---- the built-in layouts: valid, with no warnings, and a shader each that fits cluster-render ---- */
assert.ok(BUILTIN.length >= 3);
const ids = {};
BUILTIN.forEach((raw) => {
    const r = LY.validate(raw);
    assert.ok(r.layout, raw.id + ': ' + r.errors.join('; '));
    assert.deepStrictEqual(r.errors, [], raw.id + ' has warnings');
    assert.ok(!ids[raw.id], raw.id + ' twice');
    ids[raw.id] = true;
    const src = shader.build(r.layout);
    assert.ok(src.length < 65536, raw.id + ' shader is ' + src.length + ' bytes');
    ['u_ch', 'u_ok', 'u_misc', 'u_acc', 'u_tex', 'u_size'].forEach((u) => assert.ok(src.indexOf('uniform') >= 0 && src.indexOf(u) >= 0, u));
    assert.ok(!/NaN|undefined/.test(src), raw.id + ': NaN or undefined in the shader');
    /* every text element's colour box stays on the stage's sensible side */
    r.layout.elements.filter((e) => ['number', 'gear', 'label'].indexOf(e.type) >= 0).forEach((e) => {
        const b = shader.textBox(e);
        assert.ok(b.x1 > b.x0 && b.y1 > b.y0, raw.id + ' text box');
    });
});
assert.ok(ids[svc.DEFAULTS.layout], 'the default layout is built in');

/* ---- the checks: bad layouts and fields ---- */
assert.strictEqual(LY.validate(null).layout, null);
assert.strictEqual(LY.validate({ id: '../x', elements: [{ type: 'gear' }] }).layout, null, 'an id that is a path');
assert.strictEqual(LY.validate({ id: 'empty', elements: [] }).layout, null, 'nothing to draw');
let r = LY.validate({ id: 'mixed', colors: { text: 'red', warn: '#00FF00' }, elements: [
    { type: 'laser' },
    { type: 'arc', channel: 'boost', r: 9999, color: 'pink' },
    { type: 'bar', min: 100, max: 50 },
    { type: 'label', text: 'HELLO', style: 'giant' },
] });
assert.ok(r.layout);
assert.strictEqual(r.layout.elements.length, 2, 'the unknown type and the empty range are dropped');
assert.deepStrictEqual([r.layout.elements[0].channel, r.layout.elements[0].r, r.layout.elements[0].color], ['rpm', 180, 'accent']);
assert.strictEqual(r.layout.elements[1].style, 'label');
assert.strictEqual(r.layout.colors.text, LY.PALETTE.text, 'a colour that is not #rrggbb');
assert.strictEqual(r.layout.colors.warn, '#00ff00');
assert.ok(r.errors.length >= 5, r.errors.join('; '));
const many = { id: 'many', elements: [] };
for (let i = 0; i < 80; i++) many.elements.push({ type: 'line' });
assert.strictEqual(LY.validate(many).layout.elements.length, LY.MAX_ELEMENTS);
/* even the biggest layout's shader fits */
const big = { id: 'big', elements: [] };
for (let i = 0; i < LY.MAX_ELEMENTS; i++) big.elements.push({ type: ['arc', 'bar', 'number', 'shift', 'needle', 'scale', 'card', 'circle'][i % 8] });
assert.ok(shader.build(LY.validate(big).layout).length < 65536);

/* the new elements: a scale's numbers, red past the redline; booleans checked */
r = LY.validate({ id: 'el', elements: [
    { type: 'scale', channel: 'rpm', max: 8000, step: 1000, divide: 1000 },
    { type: 'scale', max: 100, step: 1 },
    { type: 'card', border: 'yes', opacity: 2 },
    { type: 'arc', track: false, fill: false, minor: 4 },
] });
assert.strictEqual(r.layout.elements.length, 3, 'a scale of over 40 numbers is dropped');
assert.deepStrictEqual([r.layout.elements[1].border, r.layout.elements[1].opacity], [true, 0.78]);
const pts = view.scalePoints(r.layout.elements[0]);
assert.deepStrictEqual(pts.map((p) => p.text), ['0', '1', '2', '3', '4', '5', '6', '7', '8']);
assert.ok(pts[4].x === 570 && pts[4].y < 240 - 150 + 20, 'the middle number is at the top of the dial');
const elSrc = shader.build(r.layout);
assert.ok(/8000\.0 >= u_misc\.x/.test(elSrc), 'numbers past the redline are red');
assert.ok(/arc\(p - .*, 0\.0, 0\.0, u_ch\.y/.test(elSrc), 'an arc with no track and no fill');
const sv = view.compose(r.layout, svc.normalize({}), {}, 0);
assert.strictEqual(sv.fields.filter((x) => /^e0_/.test(x.id)).length, 9);

/* ---- the view ---- */
const classic = LY.validate(BUILTIN[0]).layout;          // dual
const S = svc.normalize({});
const now = 1000000;
const car = svc.cleanData({ speed: 100, rpm: 7400, coolant: 120, oil: 90, gear: 4, stage: 'D' }, now - 500);
let v = view.compose(classic, S, car, now);
assert.deepStrictEqual(v.uniforms.u_ch, [100, 7400, 120, 90]);
assert.deepStrictEqual(v.uniforms.u_size, [LY.W, LY.H], 'the shader needs the stage size: without it nothing is drawn');
assert.deepStrictEqual(v.uniforms.u_ok, [1, 1, 1, 1]);
assert.strictEqual(v.uniforms.u_misc[0], 7000);
assert.strictEqual(v.uniforms.u_acc.length, 3);
const text = (vv) => vv.fields.map((f) => f.text + (f.suffix ? f.suffix.text : ''));
assert.ok(text(v).indexOf('100') >= 0 && text(v).indexOf('4') >= 0 && text(v).indexOf('120°C') >= 0, text(v).join(' '));
assert.ok(text(v).indexOf('km/h') >= 0);
assert.deepStrictEqual(v.live, { speed: true, rpm: true, temps: true, gear: true });
v = view.compose(classic, Object.assign({}, S, { speedUnit: 'mph', tempUnit: 'F' }), car, now);
assert.ok(text(v).indexOf('62') >= 0 && text(v).indexOf('mph') >= 0 && text(v).indexOf('248°F') >= 0, text(v).join(' '));
/* stale: speed and revs after 3 s, the gear after 10 s, temperatures after 15 s */
v = view.compose(classic, S, car, now + 5000);
assert.deepStrictEqual(v.uniforms.u_ok, [0, 0, 1, 1]);
assert.ok(text(v).indexOf(CH.DASH) >= 0);
v = view.compose(classic, S, car, now + 20000);
assert.deepStrictEqual(v.uniforms.u_ok, [0, 0, 0, 0]);
assert.strictEqual(v.live.gear, false);
v = view.compose(classic, S, {}, now);
assert.deepStrictEqual(v.uniforms.u_ch, [0, 0, 0, 0]);
/* the gear */
const g = (d) => CH.gearText(Object.assign({ gearAt: now }, d), now);
assert.strictEqual(g({ stage: 'P', gear: 0 }), 'P');
assert.strictEqual(g({ stage: 'R', gear: -1 }), 'R');
assert.strictEqual(g({ gear: -1 }), 'R');
assert.strictEqual(g({ stage: 'D', gear: 6 }), '6');
assert.strictEqual(g({ stage: 'D' }), 'D');
assert.strictEqual(g({ gear: 0 }), 'N');
assert.strictEqual(CH.gearText({ gear: 3, gearAt: now - 20000 }, now), CH.DASH);
/* rpm text is rounded to 50 */
assert.strictEqual(CH.text('rpm', 2374, S), '2350');
assert.strictEqual(CH.text('speed', -3, S), '0');

/* ---- the demo: plausible numbers all the way round ---- */
let maxGear = 0, sawPark = false;
for (let t = 0; t < 700000; t += 250) {
    const d = CH.demo(t, 7000);
    assert.ok(d.speed >= 0 && d.speed <= 250, 'speed ' + d.speed);
    assert.ok(d.rpm >= 800 && d.rpm <= 7000, 'rpm ' + d.rpm + ' at ' + t);
    assert.ok(d.gear >= 0 && d.gear <= 8);
    assert.ok(d.coolant > 30 && d.coolant < 110 && d.oil > 30 && d.oil < 125);
    maxGear = Math.max(maxGear, d.gear);
    sawPark = sawPark || d.stage === 'P';
}
assert.ok(maxGear >= 5 && sawPark);
v = view.compose(classic, Object.assign({}, S, { demo: true }), null, 270000);
assert.deepStrictEqual(v.uniforms.u_ok, [1, 1, 1, 1]);

/* ---- the service's checks ---- */
const bad = svc.normalize({ layout: 'nope', accent: 'pink', speedUnit: 'knots', tempUnit: 'K', redline: 99999, demo: 1, shiftY: 900, zoom: 5, target: '../x' }, { dual: {} });
assert.deepStrictEqual([bad.layout, bad.accent, bad.speedUnit, bad.tempUnit, bad.redline, bad.demo, bad.shiftY, bad.zoom, bad.target],
    ['dual', 'layout', 'kmh', 'C', 7000, false, 0, 100, 'dash']);
const cd = svc.cleanData({ speed: 1e6, rpm: 3000, coolant: 'hot', gear: 12, stage: 'X', evil: 1 }, 42);
assert.deepStrictEqual(cd, { speed: null, speedAt: 0, rpm: 3000, rpmAt: 42, coolant: null, coolantAt: 0, gear: null, stage: null, gearAt: 42 });

/* ---- the drawing area ---- */
assert.strictEqual(svc.normalize({}).canvas, 'middle');
assert.strictEqual(svc.normalize({ canvas: 'fill' }).canvas, 'fill');
assert.strictEqual(svc.normalize({ canvas: 'everything' }).canvas, 'middle');
assert.ok(Math.abs(LY.H * svc.WHOLE_SCALE - 896) < 0.5, 'whole: as tall as the widget canvas');
assert.ok(LY.W * svc.FILL_SCALE <= 1320 + 0.5 && LY.H * svc.FILL_SCALE <= 622 + 0.5, 'fill: inside the part the cluster shows');

/* ---- your own layouts: a file replaces a built-in one, a bad file is skipped ---- */
fs.mkdirSync(path.join(tmp, 'layouts'));
fs.writeFileSync(path.join(tmp, 'layouts/mine.json'), JSON.stringify({ id: 'mine', name: 'Mine', elements: [{ type: 'gear' }] }));
fs.writeFileSync(path.join(tmp, 'layouts/classic.json'), JSON.stringify({ id: 'classic', name: 'My classic', elements: [{ type: 'arc' }] }));
fs.writeFileSync(path.join(tmp, 'layouts/dual.json'), JSON.stringify({ id: 'dual', name: 'My dual', elements: [{ type: 'needle' }] }));
fs.writeFileSync(path.join(tmp, 'layouts/broken.json'), '{ "id": ');
fs.writeFileSync(path.join(tmp, 'layouts/empty.json'), JSON.stringify({ id: 'empty', elements: [] }));
const logs = [];
const write = process.stdout.write;
process.stdout.write = (s) => { logs.push(String(s)); return true; };
let all;
try { all = svc.loadLayouts(); } finally { process.stdout.write = write; }
assert.deepStrictEqual(Object.keys(all).sort(), ['classic', 'dual', 'grid', 'mine', 'minimal', 'sport']);
assert.strictEqual(all.classic.layout.name, 'My classic');
assert.strictEqual(all.mine.source, 'mine.json');
assert.strictEqual(all.dual.layout.name, 'My dual', 'a file replaces the built-in layout of its id');
assert.ok(logs.some((l) => /broken\.json unreadable/.test(l)) && logs.some((l) => /empty\.json skipped/.test(l)), logs.join(''));

/* ---- decoding the car's values ---- */
assert.strictEqual(decode.speed({ speedVehicleCentreOfGravity: 6400 }), 100);
assert.strictEqual(decode.speed({ speedVehicleCentreOfGravity: 65535 }), null);
assert.strictEqual(decode.rpm({ actualValueRPMEngineCrankshaft: 8000 }), 2000);
assert.strictEqual(decode.rpm({}), null);
assert.deepStrictEqual(decode.engine({ temperatureEngineDrive: 138, temperatureEngineOilDrive: 255 }), { coolant: 90, oil: null });
assert.deepStrictEqual(decode.gearbox({ statusActualGearDrive: 'G3', statusActualStageDrive: 'D' }), { gear: 3, stage: 'D' });
assert.deepStrictEqual(decode.gearbox({ statusActualGearDrive: 5, statusActualStageDrive: 1 }), { gear: 3, stage: 'P' });
assert.deepStrictEqual(decode.gearbox({ statusActualGearDrive: 'R' }), { gear: -1 });
assert.deepStrictEqual(decode.gearbox({}), {});
assert.deepStrictEqual(decode.selection({ statusGearSelectionDrive: '_4' }), { stage: 'D', gear: 4 });
assert.deepStrictEqual(decode.selection({ statusGearSelectionDrive: 3 }), { stage: 'P', gear: 0 });
assert.strictEqual(decode.selection({ statusGearSelectionDrive: 'INIT' }), null);

/* ---- settings rows, through the service's own checks ---- */
const reply = { layouts: BUILTIN.map((l) => ({ id: l.id, name: l.name })) };
const row = (name) => m.ROWS.find((x) => x.name === name);
const names = { dual: true, sport: true, minimal: true };
let s = svc.normalize({}, names);
function press(name) {
    const change = row(name).press(s, reply);
    s = change === 'reset' ? svc.normalize({}, names) : svc.normalize(Object.assign({}, s, change), names);
    return s;
}
assert.strictEqual(row('dsLayout').value(s, reply), 'Dual');
assert.strictEqual(press('dsLayout').layout, 'sport');
assert.strictEqual(press('dsLayout').layout, 'minimal');
assert.strictEqual(press('dsLayout').layout, 'dual');      // grid is not in this reply's list
assert.strictEqual(row('dsLayout').press(s, {}), null, 'no list yet: nothing to cycle');
assert.strictEqual(row('dsCanvas').value(s), 'Middle');
assert.strictEqual(press('dsCanvas').canvas, 'fill');
assert.strictEqual(press('dsCanvas').canvas, 'whole');
assert.strictEqual(row('dsCanvas').value(s), 'Whole cluster (experimental)');
assert.strictEqual(press('dsCanvas').canvas, 'middle');
assert.strictEqual(press('dsAccent').accent, 'blue');
assert.strictEqual(row('dsAccent').value(s), 'Blue');
assert.strictEqual(press('dsSpeedUnit').speedUnit, 'mph');
assert.strictEqual(press('dsTempUnit').tempUnit, 'F');
assert.strictEqual(press('dsRedline').redline, 7500);
for (let i = 0; i < 4; i++) press('dsRedline');
assert.strictEqual(s.redline, 5000, 'wraps round');
for (let i = 0; i < 40; i++) press('dsUp');
assert.strictEqual(s.shiftY, -150, 'stops at the top of its range');
for (let i = 0; i < 40; i++) press('dsZoomIn');
assert.strictEqual(s.zoom, 130);
assert.strictEqual(press('dsDemo').demo, true);
press('dsReset');
assert.strictEqual(s.canvas, 'middle');
assert.deepStrictEqual([s.layout, s.accent, s.speedUnit, s.tempUnit, s.redline, s.demo, s.shiftY, s.zoom], ['dual', 'layout', 'kmh', 'C', 7000, false, 0, 100]);
assert.ok(/not running/.test(m.statusText(null, false)));
assert.ok(/Live: speed, rpm/.test(m.statusText({ settings: s, status: { renderer: 'connected', target: 'dash', speed: true, rpm: true } }, true)));
/* every service setting a row changes is one the service lets the app edit */
m.ROWS.forEach((x) => {
    const c = x.press(s, reply);
    if (c && c !== 'reset') Object.keys(c).forEach((k) => assert.ok(svc.EDITABLE.indexOf(k) >= 0, k));
});

/* ---- the package: every row has its button, in the same order ---- */
const ui = JSON.parse(fs.readFileSync(path.join(__dirname, '../package/rhmiData/uiDescriptions/ID8/uiDescription.json'), 'utf8'));
const comps = ui.containers[1].components;
const buttons = Object.keys(comps).filter((k) => comps[k].type === 'button').map((k) => comps[k].name);
assert.deepStrictEqual(buttons, m.ROWS.map((x) => x.name));

/* ---- Node 8: no syntax it lacks in anything that runs on the car ---- */
const shipped = ['dash.js', 'layouts.js', 'layouts/builtin.js', 'channels.js', 'view.js', 'shader.js', 'text.js'].map((f) => path.join(TOOL, f))
    .concat(fs.readdirSync(path.join(__dirname, '../src')).map((f) => path.join(__dirname, '../src', f)));
shipped.forEach((f) => {
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(!/\?\.[a-zA-Z_[(]|\?\?|Object\.fromEntries|\.flat\(|\.flatMap\(|recursive: true/.test(src), path.basename(f) + ' uses something Node 8 lacks');
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log('ok');
