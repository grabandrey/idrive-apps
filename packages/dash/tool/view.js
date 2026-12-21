/*
 * Dash: settings + car data + a layout -> the shader's uniforms and the text to draw.
 *
 *   const v = view.compose(layout, S, car, now);   // car: { speed, speedAt, rpm, rpmAt, ..., gear, stage, gearAt }
 *   v.uniforms   { u_ch: [4], u_ok: [4], u_misc: [4], u_acc: [3] }
 *   v.fields     [{ id, style, x, y, align, spacing, text, suffix }] for text.js
 *
 * With S.demo on, the car data is the demo drive (channels.js).
 * Works in Node (module.exports) and in a browser (window.DASH_VIEW).
 */
(function (root) {
    var node = typeof module !== 'undefined' && module.exports;
    var CH = node ? require('./channels.js') : root.DASH_CHANNELS;

    var ACCENTS = {
        layout: null,
        blue: '#2f8cff', cyan: '#36c6ff', red: '#ff3b30', orange: '#ff7a1a', green: '#30d158', white: '#f4f5f7',
    };
    var BLINK_MS = 120;

    function hex3(h) { var n = parseInt(h.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; }

    function compose(layout, S, car, now) {
        var data = S.demo ? CH.demo(now, S.redline) : (car || {});
        var vals = [], oks = [];
        ['speed', 'rpm', 'coolant', 'oil'].forEach(function (ch) {
            var v = CH.value(data, ch, now);
            vals.push(v === null ? 0 : v);
            oks.push(v === null ? 0 : 1);
        });
        var accent = ACCENTS[S.accent] || layout.colors.accent;
        var uniforms = {
            u_ch: vals,
            u_ok: oks,
            u_misc: [S.redline, Math.floor(now / BLINK_MS) % 2, 0, 0],
            u_acc: hex3(accent),
        };
        var fields = [];
        layout.elements.forEach(function (el, i) {
            var f = { id: 'e' + i, style: el.style, x: el.x, y: el.y, align: el.align, spacing: el.spacing || 0, text: '' };
            if (el.type === 'number') {
                var v = CH.value(data, el.channel, now);
                f.text = CH.text(el.channel, v, S);
                if (el.suffix) f.suffix = { style: el.suffixStyle, text: CH.tokens(el.suffix, S), gap: 4, dim: 0.75 };
            } else if (el.type === 'gear') f.text = CH.gearText(data, now);
            else if (el.type === 'label') f.text = CH.tokens(el.text, S);
            else return;
            fields.push(f);
        });
        return {
            uniforms: uniforms, fields: fields,
            live: { speed: oks[0] === 1, rpm: oks[1] === 1, temps: oks[2] === 1 || oks[3] === 1, gear: CH.gearText(data, now) !== CH.DASH },
        };
    }

    var API = { compose: compose, ACCENTS: ACCENTS };
    if (node) module.exports = API;
    else root.DASH_VIEW = API;
})(this);
