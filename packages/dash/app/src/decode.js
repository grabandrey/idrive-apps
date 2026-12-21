'use strict';
/*
 * Dash: the car's raw SOME/IP values -> numbers the layouts show (km/h, rpm, C), null when the car says
 * "no value". Pure functions, tested on a desktop by tools/test_dash.js.
 *
 * Vehicle2.statusCarSpeed2              speedVehicleCentreOfGravity: km/h / 0.015625, 65535 = none
 * CDS.statusEngineSpeed2                actualValueRPMEngineCrankshaft: rpm / 0.25, 65535 = none
 * CDS.statusEngineTemperature           temperatureEngineDrive (coolant), temperatureEngineOilDrive: C + 48, 255 = none
 * VehicleInformation.statusGearboxDrive statusActualGearDrive (G1..G10, R, N_OR_P; or wire numbers G1 = 3 ...,
 *                                       R = 1, N_OR_P = 2), statusActualStageDrive (P, R, N, D; or 1..4)
 * VehicleInformation.DataPowerTrain2    statusGearSelectionDrive (N = 1, R = 2, P = 3, NP = 4, _1 = 5 ... _9 = 13),
 *                                       for cars that never send statusGearboxDrive
 *
 * Fields and scalings as the MIT-licensed cluster kits for these cars read them (BMW's own type converters).
 * They come from iDrive 7 cars: which of them an iDrive 8 car offers is not known yet.
 */
function num(v) { return typeof v === 'number' && isFinite(v); }
function scaled(raw, factor, offset, invalid) { return num(raw) && raw >= 0 && raw < invalid ? raw * factor + offset : null; }

function speed(v) { return scaled(v && v.speedVehicleCentreOfGravity, 0.015625, 0, 65535); }
function rpm(v) { return scaled(v && v.actualValueRPMEngineCrankshaft, 0.25, 0, 65535); }
function engine(v) {
    return { coolant: scaled(v && v.temperatureEngineDrive, 1, -48, 255), oil: scaled(v && v.temperatureEngineOilDrive, 1, -48, 255) };
}

const GEARS = { G1: 1, G2: 2, G3: 3, G4: 4, G5: 5, G6: 6, G7: 7, G8: 8, G9: 9, R: -1, N_OR_P: 0 };
const STAGES = { P: 'P', R: 'R', N: 'N', D: 'D', 1: 'P', 2: 'R', 3: 'N', 4: 'D' };
function gearOf(x) {
    if (num(x)) return x >= 3 && x <= 11 ? x - 2 : x === 1 ? -1 : x === 2 ? 0 : undefined;
    return GEARS[x];
}

/* statusGearboxDrive -> { gear?, stage? } (only what the car said) */
function gearbox(v) {
    const out = {}, g = gearOf(v && v.statusActualGearDrive), s = STAGES[v && v.statusActualStageDrive];
    if (g !== undefined) out.gear = g;
    if (s !== undefined) out.stage = s;
    return out;
}

/* DataPowerTrain2.statusGearSelectionDrive -> { gear, stage? }, or null (initialising, invalid) */
function selection(v) {
    const x = v && v.statusGearSelectionDrive;
    const n = num(x) ? x : ({ N: 1, R: 2, P: 3, NP: 4 })[x] || (/^_\d$/.test(String(x)) ? 4 + Number(String(x).slice(1)) : undefined);
    if (n === 1) return { stage: 'N', gear: 0 };
    if (n === 2) return { stage: 'R', gear: -1 };
    if (n === 3) return { stage: 'P', gear: 0 };
    if (n === 4) return { gear: 0 };
    if (n >= 5 && n <= 13) return { stage: 'D', gear: n - 4 };
    return null;
}

module.exports = { speed, rpm, engine, gearbox, selection };
