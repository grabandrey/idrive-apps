/*
 * Dash: the car data a layout can show, how old a value may get before it shows as a dash,
 * how each is written as text, and the demo drive.
 *
 * Values arrive in metric (speed km/h, temperatures C); the units settings only change the text.
 * Works in Node (module.exports) and in a browser (window.DASH_CHANNELS).
 */
(function (root) {
    /* stale: ms after the last value; warn: the default warn point where a layout sets none
     * (rpm's is the redline setting) */
    var CHANNELS = {
        speed: { stale: 3000, warn: null, chars: 3 },
        rpm: { stale: 3000, warn: 'redline', chars: 4 },
        coolant: { stale: 15000, warn: 115, chars: 3 },
        oil: { stale: 15000, warn: 135, chars: 3 },
    };
    var GEAR_STALE = 10000;
    var DASH = '\u2013';

    function speedIn(kmh, unit) { return unit === 'mph' ? kmh / 1.609344 : kmh; }
    function tempIn(c, unit) { return unit === 'F' ? c * 9 / 5 + 32 : c; }

    /* the value of a channel now, or null when there is none or it is too old */
    function value(car, ch, now) {
        var d = car && car[ch];
        var at = car && car[ch + 'At'];
        if (typeof d !== 'number' || !isFinite(d)) return null;
        if (!CHANNELS[ch] || !(now - at <= CHANNELS[ch].stale)) return null;
        return d;
    }

    function text(ch, v, S) {
        if (v === null) return DASH;
        if (ch === 'speed') return String(Math.round(speedIn(Math.max(0, v), S.speedUnit)));
        if (ch === 'rpm') return String(Math.round(Math.max(0, v) / 50) * 50);
        return String(Math.round(tempIn(v, S.tempUnit)));
    }

    /* P, R, N, the gear number, D (in drive with no gear known), or a dash */
    function gearText(car, now) {
        if (!car || !(now - car.gearAt <= GEAR_STALE)) return DASH;
        if (car.stage === 'P' || car.stage === 'R' || car.stage === 'N') return car.stage;
        if (typeof car.gear === 'number' && car.gear >= 1 && car.gear <= 9) return String(car.gear);
        if (car.gear === -1) return 'R';
        if (car.stage === 'D') return 'D';
        if (car.gear === 0) return 'N';
        return DASH;
    }

    function tokens(s, S) {
        return s.replace(/\{speedUnit\}/g, S.speedUnit === 'mph' ? 'mph' : 'km/h')
            .replace(/\{tempUnit\}/g, S.tempUnit === 'F' ? '\u00b0F' : '\u00b0C');
    }

    /*
     * The demo: a 36 s loop from a stop through the gears to the redline and back, warming up
     * over the first minutes, so every element moves without driving. All of it a function of
     * time, so the preview and the car show the same thing.
     */
    var RATIOS = [0, 4.7, 3.1, 2.1, 1.67, 1.29, 1.0, 0.84, 0.67];
    function demo(now, redline) {
        var t = (now / 1000) % 36;
        var warm = Math.min(1, (now / 1000 % 600) / 240);
        var kmh;
        if (t < 2) kmh = 0;
        else if (t < 22) kmh = 245 * (1 - Math.exp(-(t - 2) / 8.5)) / (1 - Math.exp(-20 / 8.5));
        else if (t < 28) kmh = 245 - (t - 22) * 18;
        else kmh = Math.max(0, 137 - (t - 28) * 19);
        /* the gear that keeps the revs under the redline: rpm = kmh * ratio * k */
        var k = 27, gear = 1, rpm;
        while (gear < 8 && kmh * RATIOS[gear] * k > redline - 150) gear++;
        if (t >= 22) { gear = 8; while (gear > 1 && kmh * RATIOS[gear] * k < 1700) gear--; }      /* slowing down: the highest gear that pulls */
        rpm = kmh < 3 ? 850 : Math.max(1100, kmh * RATIOS[gear] * k);
        var out = {
            speed: kmh, rpm: rpm,
            coolant: 40 + warm * 52 + (t > 14 && t < 24 ? 6 : 0), oil: 35 + warm * 75 + Math.max(0, kmh - 160) * 0.12,
            gear: kmh < 3 && t > 30 ? 0 : gear, stage: kmh < 3 && t > 30 ? 'P' : 'D',
        };
        ['speed', 'rpm', 'coolant', 'oil', 'gear'].forEach(function (k2) { out[k2 + 'At'] = now; });
        return out;
    }

    var API = { CHANNELS: CHANNELS, DASH: DASH, value: value, text: text, gearText: gearText, tokens: tokens, demo: demo, speedIn: speedIn, tempIn: tempIn };
    if (typeof module !== 'undefined' && module.exports) module.exports = API;
    else root.DASH_CHANNELS = API;
})(this);
