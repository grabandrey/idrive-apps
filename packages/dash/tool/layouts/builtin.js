/*
 * Dash: the built-in layouts. Each is the same JSON a layout file in /var/opt/ida-dash-cluster/layouts/
 * holds (layouts.js describes the format); open design/preview.html to see them and to make your own.
 *
 * Works in Node (module.exports) and in a browser (window.DASH_BUILTIN).
 */
(function (root) {
    var BUILTIN = [
        {
            id: 'classic',
            name: 'Classic',
            description: 'Two dials: speed on the left, revs on the right, the gear and temperatures between them.',
            elements: [
                { type: 'arc', channel: 'speed', cx: 250, cy: 245, r: 195, width: 14, max: 260, ticks: 14 },
                { type: 'number', channel: 'speed', x: 250, y: 282, style: 'big' },
                { type: 'label', text: '{speedUnit}', x: 250, y: 326, style: 'small' },
                { type: 'arc', channel: 'rpm', cx: 890, cy: 245, r: 195, width: 14, max: 8000, ticks: 9 },
                { type: 'number', channel: 'rpm', x: 890, y: 272, style: 'mid' },
                { type: 'label', text: 'RPM', x: 890, y: 310, spacing: 3 },
                { type: 'gear', x: 570, y: 250 },
                { type: 'label', text: 'WATER', x: 480, y: 330, align: 'left', spacing: 2 },
                { type: 'number', channel: 'coolant', x: 660, y: 330, style: 'small', align: 'right', suffix: '{tempUnit}', suffixStyle: 'label' },
                { type: 'bar', channel: 'coolant', x: 480, y: 342, w: 180, h: 8, min: 40, max: 140 },
                { type: 'label', text: 'OIL', x: 480, y: 392, align: 'left', spacing: 2 },
                { type: 'number', channel: 'oil', x: 660, y: 392, style: 'small', align: 'right', suffix: '{tempUnit}', suffixStyle: 'label' },
                { type: 'bar', channel: 'oil', x: 480, y: 404, w: 180, h: 8, min: 40, max: 160 },
            ],
        },
        {
            id: 'digital',
            name: 'Digital',
            description: 'A big digital speed, a segmented rev bar with shift lights across the top, the gear on the right.',
            colors: { accent: '#36c6ff' },
            elements: [
                { type: 'shift', x: 300, y: 36, w: 540, count: 12, size: 10 },
                { type: 'bar', channel: 'rpm', x: 100, y: 78, w: 940, h: 18, min: 0, max: 8000, segments: 40 },
                { type: 'label', text: 'RPM', x: 100, y: 128, align: 'left', spacing: 3 },
                { type: 'number', channel: 'rpm', x: 1040, y: 130, style: 'small', align: 'right' },
                { type: 'number', channel: 'speed', x: 570, y: 340, style: 'huge' },
                { type: 'label', text: '{speedUnit}', x: 570, y: 386, style: 'small' },
                { type: 'label', text: 'GEAR', x: 960, y: 180, spacing: 3 },
                { type: 'gear', x: 960, y: 335 },
                { type: 'label', text: 'WATER', x: 120, y: 210, align: 'left', spacing: 2 },
                { type: 'number', channel: 'coolant', x: 120, y: 270, style: 'mid', align: 'left', suffix: '{tempUnit}' },
                { type: 'label', text: 'OIL', x: 120, y: 320, align: 'left', spacing: 2 },
                { type: 'number', channel: 'oil', x: 120, y: 380, style: 'mid', align: 'left', suffix: '{tempUnit}' },
                { type: 'line', x0: 100, y0: 430, x1: 1040, y1: 430 },
            ],
        },
        {
            id: 'track',
            name: 'Track',
            description: 'One big rev dial with the gear inside, shift lights over it, temperatures and revs at the sides.',
            colors: { accent: '#ff7a1a' },
            elements: [
                { type: 'shift', x: 370, y: 24, w: 400, count: 10, size: 9 },
                { type: 'arc', channel: 'rpm', cx: 570, cy: 280, r: 215, width: 24, start: -120, sweep: 240, max: 9000, ticks: 10 },
                { type: 'gear', x: 570, y: 315 },
                { type: 'number', channel: 'speed', x: 570, y: 402, style: 'mid', color: 'text' },
                { type: 'label', text: '{speedUnit}', x: 570, y: 436 },
                { type: 'label', text: 'WATER', x: 40, y: 380, align: 'left', spacing: 2 },
                { type: 'number', channel: 'coolant', x: 260, y: 380, style: 'small', align: 'right', suffix: '{tempUnit}', suffixStyle: 'label' },
                { type: 'bar', channel: 'coolant', x: 40, y: 394, w: 220, h: 10, min: 40, max: 140, segments: 10 },
                { type: 'label', text: 'OIL', x: 40, y: 438, align: 'left', spacing: 2 },
                { type: 'number', channel: 'oil', x: 260, y: 438, style: 'small', align: 'right', suffix: '{tempUnit}', suffixStyle: 'label' },
                { type: 'bar', channel: 'oil', x: 40, y: 452, w: 220, h: 10, min: 40, max: 160, segments: 12 },
                { type: 'label', text: 'RPM', x: 1100, y: 380, align: 'right', spacing: 3 },
                { type: 'number', channel: 'rpm', x: 1100, y: 448, style: 'mid', align: 'right' },
            ],
        },
    ];
    if (typeof module !== 'undefined' && module.exports) module.exports = BUILTIN;
    else root.DASH_BUILTIN = BUILTIN;
})(this);
