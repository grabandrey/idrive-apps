'use strict';
/*
 * Rear Camera: is the car in reverse, from the car's gear messages (VehicleInformation, notify only). Dash reads the
 * same fields; which of them an iDrive 8 car sends isn't known yet, so either will do and the newest one counts.
 *
 *   statusGearboxDrive   statusActualStageDrive (P, R, N, D; or 1..4), statusActualGearDrive (R = 1, N_OR_P = 2, G1 = 3 ..)
 *   DataPowerTrain2      statusGearSelectionDrive (N = 1, R = 2, P = 3, NP = 4, _1 = 5 ...)
 *
 * -> true | false | null (the message doesn't say: initialising, invalid)
 */
function gearbox(v) {
    if (!v) return null;
    const s = v.statusActualStageDrive, g = v.statusActualGearDrive;
    if (s === 'R' || s === 2) return true;
    if (['P', 'N', 'D', 1, 3, 4].indexOf(s) >= 0) return false;
    if (g === 'R' || g === 1) return true;
    if (g === 'N_OR_P' || /^G\d+$/.test(String(g)) || (typeof g === 'number' && g >= 2 && g <= 12)) return false;
    return null;
}
function selection(v) {
    const x = v && v.statusGearSelectionDrive;
    if (x === 'R' || x === 2) return true;
    if (['N', 'P', 'NP', 1, 3, 4].indexOf(x) >= 0 || /^_\d+$/.test(String(x)) || (typeof x === 'number' && x >= 5 && x <= 13)) return false;
    return null;
}
module.exports = { gearbox, selection };
