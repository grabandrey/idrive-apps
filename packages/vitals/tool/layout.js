/*
 * Vitals: the widget's geometry, in layer pixels (632 x 572, the iDrive 8 widget's safe rect).
 * One place for it: shader.js draws the graphics from it, view.js places the text with it.
 * Works in Node (module.exports) and in a browser (window.VITALS_LAYOUT).
 *
 * Top: three round gauges in one row (water, engine oil, turbo boost): a 270-degree ring of segments,
 * open at the bottom, its value in the middle and its name in the opening.
 * No backdrop: everything outside the shapes and text is transparent.
 * Bottom: the car seen from above, each tyre's temperature and pressure beside its wheel.
 */
(function (root) {
    var L = {
        W: 632, H: 572,
        /* the round gauges: ring radius r (to its middle) and width w, a sweep of `sweep` degrees from `start`
         * (clockwise, 0 = right, so 135 starts bottom left), segments of `step` with gaps of `gap` px; the value's
         * baseline valueDy under the centre, the name's labelDy under it */
        dial: { r: 84, w: 16, start: 135, sweep: 270, gap: 4, valueDy: 17, labelDy: 74 },
        gauges: [
            { key: 'coolant', label: 'WATER', cx: 112, cy: 112, min: 40, max: 140, step: 10 },
            { key: 'oil', label: 'ENGINE OIL', cx: 316, cy: 112, min: 40, max: 160, step: 10 },
            { key: 'boost', label: 'BOOST', cx: 520, cy: 112, min: 0, max: 2, step: 0.2 },
        ],
        divider: { y: 238, x0: 40, x1: 592 },
        tyreHead: { y: 280 },
        /* the car seen from above (car.js, drawn by scripts/draw_car.py), its tyres over its wheels */
        car: { x: 256, y: 294, w: 120, h: 250 },
        /* where the car's wheels are, for the tyre readings beside them: centres dx either side of cx, a front
         * and a rear row (the car's axles: car.y + its frontAxle / rearAxle, dx its track / 2); hw its half width */
        tyre: { cx: 316, dx: 42, yFront: 344, yRear: 488, hw: 11, hh: 24, r: 5 },
        /* the text beside a tyre: gap px from the tyre's outer edge; temperature and pressure baselines */
        tyreText: { gap: 26, dyT: 2, dyP: 42 },
    };
    L.corners = [
        { key: 'FL', x: L.tyre.cx - L.tyre.dx, y: L.tyre.yFront, side: 'left' },
        { key: 'FR', x: L.tyre.cx + L.tyre.dx, y: L.tyre.yFront, side: 'right' },
        { key: 'RL', x: L.tyre.cx - L.tyre.dx, y: L.tyre.yRear, side: 'left' },
        { key: 'RR', x: L.tyre.cx + L.tyre.dx, y: L.tyre.yRear, side: 'right' },
    ];
    if (typeof module !== 'undefined' && module.exports) module.exports = L;
    else root.VITALS_LAYOUT = L;
})(this);
