/*
 * Dash: the layout format, and the check every layout goes through before it is drawn.
 *
 * A layout is plain JSON: a name, a colour palette and a list of elements on a 1140 x 480 stage
 * (the part of iDrive 8's widget canvas that is shown in the middle of the cluster). Built-in
 * layouts are in layouts/builtin.js; your own go in /var/opt/ida-dash-cluster/layouts/<id>.json.
 *
 *   {
 *     "id": "mine", "name": "Mine",
 *     "colors": { "text": "#f4f5f7", "dim": "#8a8e98", "track": "#24262c", "warn": "#ff3b30" },
 *     "elements": [
 *       { "type": "arc", "channel": "rpm", "cx": 570, "cy": 260, "r": 200, "max": 8000 },
 *       { "type": "gear", "x": 570, "y": 300 },
 *       { "type": "number", "channel": "speed", "x": 570, "y": 400, "style": "mid" },
 *       { "type": "label", "text": "{speedUnit}", "x": 570, "y": 440 }
 *     ]
 *   }
 *
 * Element types (every field but `type` has a default; see TYPES below):
 *   arc     a dial: track, fill up to the value, ticks (and `minor` ones between), a red zone from `warn`
 *           (rpm: the redline setting); `track` and `fill` false leave just the ticks
 *   needle  a needle from `inner` to `r`, with a glowing `trail` (degrees) behind it
 *   scale   the numbers round a dial: min to max every `step`, shown divided by `divide`; red from `warn`
 *   card    a rounded, translucent panel (`opacity`), with a fine light border
 *   circle  a dial face (filled, darker to its edge with `glow`) or a ring (`ring` px wide)
 *   bar     a horizontal bar, optionally in segments, with a warn tick
 *   shift   shift lights: `count` dots that fill over the last `band` rpm before the redline, then flash
 *   number  a channel's value as text (`suffix` after it, in `suffixStyle`)
 *   gear    the gear: P, R, N, D or the gear number
 *   label   fixed text; {speedUnit} and {tempUnit} are replaced with the units in use
 *   line    a straight line, for dividers
 *
 * Channels: speed (km/h), rpm, coolant (C), oil (C). Colours: a palette name (accent, text, dim,
 * track, warn, card) or "#rrggbb". `accent` follows the Colour setting.
 *
 * Works in Node (module.exports) and in a browser (window.DASH_LAYOUTS).
 */
(function (root) {
    var W = 1140, H = 480;
    var MAX_ELEMENTS = 48;
    var STYLES = ['huge', 'big', 'gear', 'mid', 'dial', 'small', 'label'];
    var CHANNELS = ['speed', 'rpm', 'coolant', 'oil'];
    var PALETTE = { text: '#f4f5f7', dim: '#8a8e98', track: '#24262c', warn: '#ff3b30', accent: '#2f8cff', card: '#1c1c1f' };

    /* per type: field -> [kind, default, min, max] (kind: n number, s string, c channel, st style, col colour,
     * a align, b boolean) */
    var TYPES = {
        arc: {
            channel: ['c', 'rpm'], cx: ['n', 570, 0, W], cy: ['n', 240, 0, H], r: ['n', 180, 20, 400],
            width: ['n', 14, 2, 80], start: ['n', -135, -360, 360], sweep: ['n', 270, 20, 360],
            min: ['n', 0, -100, 20000], max: ['n', 8000, 1, 20000], warn: ['n', null, -100, 20000],
            ticks: ['n', 9, 0, 41], minor: ['n', 0, 0, 9], tickR: ['n', null, 10, 420], tickLen: ['n', 12, 2, 60],
            track: ['b', true], fill: ['b', true], color: ['col', 'accent'],
        },
        needle: {
            channel: ['c', 'rpm'], cx: ['n', 570, 0, W], cy: ['n', 240, 0, H], r: ['n', 180, 20, 400], inner: ['n', 0, 0, 380],
            width: ['n', 6, 1, 30], start: ['n', -135, -360, 360], sweep: ['n', 270, 20, 360],
            min: ['n', 0, -100, 20000], max: ['n', 8000, 1, 20000], trail: ['n', 40, 0, 180], color: ['col', 'accent'],
        },
        scale: {
            channel: ['c', null], cx: ['n', 570, 0, W], cy: ['n', 240, 0, H], r: ['n', 150, 20, 400],
            start: ['n', -135, -360, 360], sweep: ['n', 270, 20, 360], min: ['n', 0, -100, 20000], max: ['n', 8000, 1, 20000],
            step: ['n', 1000, 1, 20000], divide: ['n', 1, 1, 10000], warn: ['n', null, -100, 20000], style: ['st', 'dial'], color: ['col', 'text'],
        },
        card: {
            x: ['n', 100, 0, W], y: ['n', 100, 0, H], w: ['n', 240, 10, W], h: ['n', 120, 10, H], radius: ['n', 22, 0, 200],
            color: ['col', 'card'], opacity: ['n', 0.78, 0, 1], border: ['b', true],
        },
        circle: {
            cx: ['n', 570, 0, W], cy: ['n', 240, 0, H], r: ['n', 200, 4, 400], ring: ['n', 0, 0, 100],
            color: ['col', 'card'], opacity: ['n', 1, 0, 1], glow: ['b', false],
        },
        bar: {
            channel: ['c', 'coolant'], x: ['n', 100, 0, W], y: ['n', 400, 0, H], w: ['n', 300, 10, W], h: ['n', 12, 2, 120],
            min: ['n', 40, -100, 20000], max: ['n', 140, 1, 20000], warn: ['n', null, -100, 20000],
            segments: ['n', 0, 0, 64], color: ['col', 'accent'],
        },
        shift: {
            x: ['n', 370, 0, W], y: ['n', 30, 0, H], w: ['n', 400, 20, W], count: ['n', 10, 2, 24],
            size: ['n', 9, 2, 30], band: ['n', 1500, 200, 6000],
        },
        number: {
            channel: ['c', 'speed'], x: ['n', 570, 0, W], y: ['n', 300, 0, H], style: ['st', 'big'], align: ['a', 'center'],
            color: ['col', 'text'], suffix: ['s', ''], suffixStyle: ['st', 'small'],
        },
        gear: { x: ['n', 570, 0, W], y: ['n', 300, 0, H], style: ['st', 'gear'], align: ['a', 'center'], color: ['col', 'accent'] },
        label: {
            text: ['s', ''], x: ['n', 570, 0, W], y: ['n', 300, 0, H], style: ['st', 'label'], align: ['a', 'center'],
            color: ['col', 'dim'], spacing: ['n', 0, 0, 20],
        },
        line: { x0: ['n', 100, 0, W], y0: ['n', 400, 0, H], x1: ['n', 1040, 0, W], y1: ['n', 400, 0, H], width: ['n', 1, 0.5, 20], color: ['col', 'track'] },
    };

    function isColour(v) { return typeof v === 'string' && (/^#[0-9a-fA-F]{6}$/.test(v) || Object.prototype.hasOwnProperty.call(PALETTE, v)); }

    /* returns { layout, errors }: layout is null when nothing usable is left; errors name what was dropped */
    function validate(raw) {
        var errors = [];
        if (!raw || typeof raw !== 'object') return { layout: null, errors: ['not an object'] };
        var id = typeof raw.id === 'string' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(raw.id) ? raw.id : null;
        if (!id) return { layout: null, errors: ['id: 1-32 lowercase letters, digits, - or _'] };
        var out = {
            id: id,
            name: typeof raw.name === 'string' && raw.name.length ? raw.name.slice(0, 32) : id,
            description: typeof raw.description === 'string' ? raw.description.slice(0, 200) : '',
            colors: {},
            elements: [],
        };
        Object.keys(PALETTE).forEach(function (k) {
            var v = raw.colors && raw.colors[k];
            out.colors[k] = typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : PALETTE[k];
        });
        var list = Array.isArray(raw.elements) ? raw.elements : [];
        if (list.length > MAX_ELEMENTS) errors.push('more than ' + MAX_ELEMENTS + ' elements: the rest dropped');
        list.slice(0, MAX_ELEMENTS).forEach(function (e, i) {
            var where = 'element ' + i;
            var spec = e && TYPES[e.type];
            if (!spec) { errors.push(where + ': unknown type ' + (e && e.type)); return; }
            var el = { type: e.type };
            Object.keys(spec).forEach(function (k) {
                var f = spec[k], v = e[k], ok;
                if (v === undefined) { el[k] = f[1]; return; }
                if (f[0] === 'n') ok = (typeof v === 'number' && isFinite(v) && v >= f[2] && v <= f[3]) || (v === null && f[1] === null);
                else if (f[0] === 's') ok = typeof v === 'string' && v.length <= 40;
                else if (f[0] === 'c') ok = CHANNELS.indexOf(v) >= 0 || (v === null && f[1] === null);
                else if (f[0] === 'b') ok = typeof v === 'boolean';
                else if (f[0] === 'st') ok = STYLES.indexOf(v) >= 0;
                else if (f[0] === 'a') ok = v === 'left' || v === 'center' || v === 'right';
                else if (f[0] === 'col') ok = isColour(v);
                if (ok) el[k] = f[0] === 'n' && v !== null ? Math.round(v * 100) / 100 : v;
                else { el[k] = f[1]; errors.push(where + ' (' + e.type + '): ' + k + ' ' + JSON.stringify(v) + ' not allowed, using ' + JSON.stringify(f[1])); }
            });
            if (el.max !== undefined && el.max <= el.min) { errors.push(where + ': max must be above min'); return; }
            if (el.type === 'scale' && (el.max - el.min) / el.step > 40) { errors.push(where + ': more than 40 numbers on the scale'); return; }
            out.elements.push(el);
        });
        if (!out.elements.length) return { layout: null, errors: errors.concat(['no elements to draw']) };
        return { layout: out, errors: errors };
    }

    var API = { W: W, H: H, STYLES: STYLES, CHANNELS: CHANNELS, PALETTE: PALETTE, TYPES: TYPES, MAX_ELEMENTS: MAX_ELEMENTS, validate: validate };
    if (typeof module !== 'undefined' && module.exports) module.exports = API;
    else root.DASH_LAYOUTS = API;
})(this);
