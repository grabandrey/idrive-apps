/*
 * Dash: the built-in layouts. Each is the same JSON a layout file in /var/opt/ida-dash-cluster/layouts/
 * holds (layouts.js describes the format); open design/preview.html to see them and to make your own.
 *
 * The look: black, round dial faces with fine ticks and numbers, slim needles with a glowing trail, frosted
 * rounded cards, Inter type. Every layout here shares one palette; only the accent differs.
 *
 * Works in Node (module.exports) and in a browser (window.DASH_BUILTIN).
 */
(function (root) {
    var PALETTE = { text: '#ffffff', dim: '#8e8e93', track: '#2c2c2e', warn: '#ff453a', card: '#1c1c1e' };
    function palette(accent) { var p = { accent: accent }; Object.keys(PALETTE).forEach(function (k) { p[k] = PALETTE[k]; }); return p; }

    /* a dial: face, rim, a thin progress ring, ticks, numbers, needle */
    function dial(ch, cx, cy, max, ticks, minor, step, divide) {
        return [
            { type: 'circle', cx: cx, cy: cy, r: 228, color: '#121316', glow: true },
            { type: 'circle', cx: cx, cy: cy, r: 228, ring: 1.5, color: '#ffffff', opacity: 0.1 },
            { type: 'arc', channel: ch, cx: cx, cy: cy, r: 216, width: 3, max: max, ticks: 0 },
            { type: 'arc', channel: ch, cx: cx, cy: cy, r: 204, track: false, fill: false, max: max, ticks: ticks, minor: minor, tickR: 204, tickLen: 14 },
            { type: 'scale', channel: ch, cx: cx, cy: cy, r: 168, max: max, step: step, divide: divide },
            { type: 'needle', channel: ch, cx: cx, cy: cy, inner: 118, r: 204, width: 6, max: max, trail: 50 },
        ];
    }
    /* a frosted card with a label, a value and a thin bar */
    function tempCard(ch, label, x, y, w, max) {
        return [
            { type: 'card', x: x, y: y, w: w, h: 104 },
            { type: 'label', text: label, x: x + 18, y: y + 32, align: 'left', spacing: 2 },
            { type: 'number', channel: ch, x: x + w - 18, y: y + 74, style: 'mid', align: 'right', suffix: '{tempUnit}', suffixStyle: 'small' },
            { type: 'bar', channel: ch, x: x + 18, y: y + 86, w: w - 36, h: 5, min: 40, max: max },
        ];
    }

    var BUILTIN = [
        {
            id: 'dual',
            name: 'Dual',
            description: 'Two dials with needles, speed on the left, revs and the gear on the right, temperatures on cards between them.',
            colors: palette('#ff6a2b'),
            elements: [].concat(
                dial('speed', 235, 240, 260, 14, 1, 20, 1),
                [
                    { type: 'number', channel: 'speed', x: 235, y: 272, style: 'big' },
                    { type: 'label', text: '{speedUnit}', x: 235, y: 308, style: 'small' },
                ],
                dial('rpm', 905, 240, 8000, 9, 4, 1000, 1000),
                [
                    { type: 'gear', x: 905, y: 282, color: 'text' },
                    { type: 'label', text: 'x1000 RPM', x: 905, y: 326, spacing: 1 },
                ],
                tempCard('coolant', 'WATER', 470, 136, 200, 140),
                tempCard('oil', 'OIL', 470, 256, 200, 160)
            ),
        },
        {
            id: 'sport',
            name: 'Sport',
            description: 'One big rev dial with the gear and speed inside it, temperatures on cards either side.',
            colors: palette('#4cc9ff'),
            elements: [].concat(
                [
                    { type: 'card', x: 60, y: 160, w: 250, h: 150 },
                    { type: 'label', text: 'WATER', x: 82, y: 198, align: 'left', spacing: 2 },
                    { type: 'number', channel: 'coolant', x: 82, y: 262, style: 'mid', align: 'left', suffix: '{tempUnit}', suffixStyle: 'small' },
                    { type: 'bar', channel: 'coolant', x: 82, y: 282, w: 206, h: 5, min: 40, max: 140 },
                    { type: 'card', x: 830, y: 160, w: 250, h: 150 },
                    { type: 'label', text: 'OIL', x: 852, y: 198, align: 'left', spacing: 2 },
                    { type: 'number', channel: 'oil', x: 852, y: 262, style: 'mid', align: 'left', suffix: '{tempUnit}', suffixStyle: 'small' },
                    { type: 'bar', channel: 'oil', x: 852, y: 282, w: 206, h: 5, min: 40, max: 160 },
                ],
                dial('rpm', 570, 240, 8000, 9, 4, 1000, 1000),
                [
                    { type: 'gear', x: 570, y: 250, color: 'text' },
                    { type: 'number', channel: 'speed', x: 570, y: 316, style: 'mid' },
                    { type: 'label', text: '{speedUnit}', x: 570, y: 344, style: 'small' },
                ]
            ),
        },
        {
            id: 'minimal',
            name: 'Minimal',
            description: 'A large digital speed in a thin ring, a small rev ring with the gear, temperatures on one card.',
            colors: palette('#ffffff'),
            elements: [
                { type: 'arc', channel: 'speed', cx: 570, cy: 240, r: 212, width: 8, max: 260, ticks: 0 },
                { type: 'number', channel: 'speed', x: 570, y: 296, style: 'huge' },
                { type: 'label', text: '{speedUnit}', x: 570, y: 344, style: 'small' },
                { type: 'arc', channel: 'rpm', cx: 190, cy: 250, r: 124, width: 8, max: 8000, ticks: 0 },
                { type: 'gear', x: 190, y: 290 },
                { type: 'number', channel: 'rpm', x: 190, y: 336, style: 'small', color: 'dim' },
                { type: 'card', x: 820, y: 140, w: 260, h: 200 },
                { type: 'label', text: 'WATER', x: 842, y: 184, align: 'left', spacing: 2 },
                { type: 'number', channel: 'coolant', x: 1058, y: 200, style: 'mid', align: 'right', suffix: '{tempUnit}', suffixStyle: 'small' },
                { type: 'bar', channel: 'coolant', x: 842, y: 216, w: 216, h: 5, min: 40, max: 140 },
                { type: 'label', text: 'OIL', x: 842, y: 278, align: 'left', spacing: 2 },
                { type: 'number', channel: 'oil', x: 1058, y: 294, style: 'mid', align: 'right', suffix: '{tempUnit}', suffixStyle: 'small' },
                { type: 'bar', channel: 'oil', x: 842, y: 310, w: 216, h: 5, min: 40, max: 160 },
            ],
        },
    ];
    /* Canvas test: a grid over the whole stage, labelled in stage pixels, to read off on the car which part of it
     * shows and where BMW's gauge panels cover it (most useful with the Drawing area set to Whole cluster) */
    var grid = { id: 'grid', name: 'Canvas test', description: 'A labelled grid over the whole stage, to see what the cluster shows.', colors: palette('#ff9f0a'), elements: [] };
    var x, y;
    for (x = 0; x <= 1100; x += 100) grid.elements.push({ type: 'line', x0: x + 1, y0: 0, x1: x + 1, y1: 480, width: x % 200 ? 1 : 2, color: x % 200 ? 'track' : 'dim' });
    grid.elements.push({ type: 'line', x0: 1138, y0: 0, x1: 1138, y1: 480, width: 3, color: 'accent' });
    grid.elements.push({ type: 'line', x0: 1, y0: 0, x1: 1, y1: 480, width: 3, color: 'accent' });
    for (y = 80; y <= 400; y += 80) grid.elements.push({ type: 'line', x0: 0, y0: y, x1: 1140, y1: y, width: 1, color: 'track' });
    grid.elements.push({ type: 'line', x0: 0, y0: 1.5, x1: 1140, y1: 1.5, width: 3, color: 'accent' });
    grid.elements.push({ type: 'line', x0: 0, y0: 478.5, x1: 1140, y1: 478.5, width: 3, color: 'accent' });
    for (x = 200; x <= 1000; x += 200) grid.elements.push({ type: 'label', text: 'x ' + x, x: x + 6, y: 26, align: 'left', style: 'small', color: 'text' });
    for (y = 80; y <= 400; y += 80) grid.elements.push({ type: 'label', text: 'y ' + y, x: 8, y: y - 6, align: 'left', style: 'small', color: 'text' });
    grid.elements.push({ type: 'label', text: 'CANVAS TEST', x: 570, y: 236, spacing: 3, color: 'accent' });
    grid.elements.push({ type: 'gear', x: 570, y: 360, color: 'text' });
    BUILTIN.push(grid);

    if (typeof module !== 'undefined' && module.exports) module.exports = BUILTIN;
    else root.DASH_BUILTIN = BUILTIN;
})(this);
