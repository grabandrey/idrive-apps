'use strict';
/*
 * Dash: what each settings row shows and what a press changes. Pure functions, no SDK: tested on a
 * desktop by tools/test_dash.js.
 *
 * A press cycles a row to its next value; the service (ida-dash-cluster) checks and saves it and
 * answers with the settings it now uses, which the screen then shows. `reply` is the service's last
 * answer: its `layouts` list is where the Layout row cycles.
 */
const ACCENTS = ['layout', 'blue', 'cyan', 'red', 'orange', 'green', 'white'];
const NAMES = {
    layout: "Layout's own", blue: 'Blue', cyan: 'Cyan', red: 'Red', orange: 'Orange', green: 'Green', white: 'White',
    kmh: 'km/h', mph: 'mph', C: '°C', F: '°F',
};
const CANVASES = { middle: 'Middle', fill: 'Fill the middle', whole: 'Whole cluster (experimental)' };
const REDLINES = [5000, 5500, 6000, 6500, 7000, 7500, 8000, 8500, 9000];
const SHIFT = { min: -150, max: 200, step: 10 };   // px, positive = lower (the service's range)
const ZOOM = { min: 60, max: 130, step: 5 };       // %

function next(list, v) { return list[(list.indexOf(v) + 1) % list.length]; }
function clamp(v, r) { return Math.max(r.min, Math.min(r.max, v)); }
function shift(v) { return !v ? 'Default' : v > 0 ? v + ' px lower' : -v + ' px higher'; }
function layoutsOf(reply) { return (reply && Array.isArray(reply.layouts) ? reply.layouts : []); }

const ROWS = [
    {
        name: 'dsLayout', label: 'Layout',
        value: (s, reply) => { const l = layoutsOf(reply).find((x) => x.id === s.layout); return l ? l.name : s.layout; },
        press: (s, reply) => { const ids = layoutsOf(reply).map((x) => x.id); return ids.length ? { layout: next(ids, s.layout) } : null; },
    },
    {
        name: 'dsCanvas', label: 'Drawing area',
        value: (s) => CANVASES[s.canvas] || 'Middle',
        press: (s) => ({ canvas: next(Object.keys(CANVASES), s.canvas) }),
    },
    { name: 'dsAccent', label: 'Colour', value: (s) => NAMES[s.accent], press: (s) => ({ accent: next(ACCENTS, s.accent) }) },
    { name: 'dsSpeedUnit', label: 'Speed unit', value: (s) => NAMES[s.speedUnit], press: (s) => ({ speedUnit: s.speedUnit === 'mph' ? 'kmh' : 'mph' }) },
    { name: 'dsTempUnit', label: 'Temperature unit', value: (s) => NAMES[s.tempUnit], press: (s) => ({ tempUnit: s.tempUnit === 'F' ? 'C' : 'F' }) },
    { name: 'dsRedline', label: 'Redline (shift lights)', value: (s) => s.redline + ' rpm', press: (s) => ({ redline: next(REDLINES, s.redline) }) },
    { name: 'dsUp', label: 'Move up', value: (s) => shift(s.shiftY), press: (s) => ({ shiftY: clamp((s.shiftY || 0) - SHIFT.step, SHIFT) }) },
    { name: 'dsDown', label: 'Move down', value: (s) => shift(s.shiftY), press: (s) => ({ shiftY: clamp((s.shiftY || 0) + SHIFT.step, SHIFT) }) },
    { name: 'dsZoomIn', label: 'Bigger', value: (s) => (s.zoom || 100) + ' %', press: (s) => ({ zoom: clamp((s.zoom || 100) + ZOOM.step, ZOOM) }) },
    { name: 'dsZoomOut', label: 'Smaller', value: (s) => (s.zoom || 100) + ' %', press: (s) => ({ zoom: clamp((s.zoom || 100) - ZOOM.step, ZOOM) }) },
    { name: 'dsDemo', label: 'Demo drive', value: (s) => (s.demo ? 'On' : 'Off'), press: (s) => ({ demo: !s.demo }) },
    { name: 'dsReset', label: 'Reset to defaults', value: () => '', press: () => 'reset' },
];

/* the status line under the title */
function statusText(reply, connected) {
    if (!connected) return 'Dash service not running. Install "Dash Cluster" and restart the head unit.';
    if (!reply || !reply.status) return 'Connecting to the Dash service...';
    const st = reply.status;
    const parts = ['Cluster: ' + (st.renderer === 'connected' ? 'on (' + st.target + ')' : st.renderer)];
    if (reply.settings && reply.settings.demo) parts.push('demo drive');
    else {
        const live = ['speed', 'rpm', 'gear', 'temps'].filter((k) => st[k]);
        parts.push(live.length ? 'Live: ' + live.join(', ') : 'No car data yet');
    }
    return parts.join('  |  ');
}

module.exports = { ROWS, CANVASES, ACCENTS, REDLINES, SHIFT, ZOOM, NAMES, next, statusText };
