'use strict';
/*
 * Dash: reads speed, revs, gear and engine temperatures through BMW's SDK (typed SOME/IP proxies, as
 * manifest.json declares them) and emits them as numbers the layouts show (decode.js).
 *
 *   const car = new CarData(logger); car.on('data', (partial) => ...); car.start();
 *
 * Each interface is set up one after another, in its own tick, the way the SDK's own code does; a missing
 * interface or field is logged and the rest carry on (_watch is the Vitals app's, packages/vitals).
 */
const EventEmitter = require('events');
const someipBuilders = require('oap-sdk/src/someip/someipBuilders');
const decode = require('./decode.js');

const IF_CDS = 'de.bmw.infotainment.vehicle.CDS';
const IF_VEHICLE2 = 'de.bmw.infotainment.vehicle.Vehicle2';
const IF_VINFO = 'de.bmw.infrastructure.VehicleInformation';
const TEMPS_POLL_MS = 10000;        // temperatures change slowly and some cars only answer reads

const tick = () => new Promise((resolve) => setImmediate(resolve));

class CarData extends EventEmitter {
    constructor(log) {
        super();
        this.log = log;
        this.proxies = {};
        this.timers = [];
        this.diag = {};                     // per interface: { state, updates, at, error }
        this.stopped = false;
        this.gearSeen = [];
    }

    start() {
        let chain = Promise.resolve();
        const step = (fn) => { chain = chain.then(tick).then(fn).catch((err) => this.log.warn('car data: ' + (err && err.message))); };
        step(() => this._watch(IF_VEHICLE2, '1', {
            statusCarSpeed2: (v) => this.emit('data', { speed: decode.speed(v) }),
        }));
        step(() => this._watch(IF_CDS, '1', {
            statusEngineSpeed2: (v) => this.emit('data', { rpm: decode.rpm(v) }),
            statusEngineTemperature: (v) => this.emit('data', decode.engine(v)),
        }, TEMPS_POLL_MS));
        // both gear fields are notify-only (no getter): subscribed, never read
        step(() => this._watch(IF_VINFO, '1', {
            statusGearboxDrive: (v) => {
                const g = decode.gearbox(v);
                if (Object.keys(g).length) this.emit('data', g);
            },
            DataPowerTrain2: (v) => {
                const raw = v && v.statusGearSelectionDrive;
                if (this.gearSeen.length < 12 && this.gearSeen.indexOf(String(raw)) < 0) { this.gearSeen.push(String(raw)); this.log.info('gear selection raw ' + JSON.stringify(raw)); }
                const g = decode.selection(v);
                if (g) this.emit('data', g);
            },
        }, 0, ['statusGearboxDrive', 'DataPowerTrain2']));
        return chain;
    }

    stop() {
        this.stopped = true;
        this.timers.forEach((t) => { clearInterval(t); clearTimeout(t); });
        Object.keys(this.proxies).forEach((k) => {
            const p = this.proxies[k];
            try { if (p && p.shutdown) p.shutdown(); } catch (e) { /* stopping anyway */ }
        });
    }

    /* one line per interface for the screen: how far it got */
    diagText() {
        return Object.keys(this.diag).map((k) => {
            const d = this.diag[k];
            return k + ' ' + d.state + (d.updates ? ' (' + d.updates + ')' : '') + (d.error ? ': ' + d.error : '');
        }).join(', ');
    }

    /*
     * One interface, on its own: the proxy is built and set up in turn with the others (the SDK's native
     * binding wants one at a time), then each field is subscribed, and read (except noRead's notify-only
     * ones) once the car's side is there, and every pollMs. Nothing waits on another interface, and a
     * step that fails is tried again: an interface whose provider comes up late (or restarts) still gets
     * its data. this.diag[name] says how far it got and what came, for the app's screen and its log.
     */
    _watch(iface, instance, handlers, pollMs, noRead) {
        const name = iface.split('.').pop();
        const dg = this.diag[name] || (this.diag[name] = { state: 'starting', updates: 0, at: 0, error: null });
        const fields = Object.keys(handlers);
        const subscribed = {};
        let proxy = null;
        const wrap = (f) => (v) => {
            dg.updates++; dg.at = Date.now();
            if (dg.state !== 'live') { dg.state = 'live'; this.log.info(name + '.' + f + ': first update'); }
            try { handlers[f](v); } catch (e) { this.log.warn(name + '.' + f + ': ' + e.message); }
        };
        const subscribeAll = () => {
            let chain = Promise.resolve();
            fields.forEach((f) => {
                if (subscribed[f]) return;
                chain = chain.then(tick).then(() => {
                    const field = proxy && proxy[f];
                    if (!field || !field.subscribe) { dg.error = 'no field ' + f; this.log.warn(name + ': no field ' + f); return undefined; }
                    return Promise.resolve(field.subscribe(wrap(f)))
                        .then(() => { subscribed[f] = true; this.log.info(name + '.' + f + ' subscribed'); })
                        .catch((err) => { dg.error = 'subscribe: ' + (err && err.message); });
                });
            });
            return chain;
        };
        const read = () => fields.filter((f) => !noRead || noRead.indexOf(f) < 0).forEach((f) => {
            const field = proxy && proxy[f];
            if (!field || !field.getValue) return;
            Promise.resolve(field.getValue()).then((v) => { if (v !== undefined && v !== null) wrap(f)(v); })
                .catch((err) => { dg.error = 'read: ' + (err && err.message); });
        });
        /* waits for the car's side, 15 s at a time, for as long as it takes */
        const waitForCar = () => {
            if (this.stopped) return;
            Promise.resolve(proxy.waitUntilAvailable(15000)).then(() => {
                if (dg.state !== 'live') dg.state = 'available';
                this.log.info(iface + ' available');
                return subscribeAll().then(() => {
                    read();
                    if (pollMs) this.timers.push(setInterval(read, pollMs));
                });
            }, () => {
                if (dg.state === 'set up') this.log.info(iface + ': not available yet, waiting');
                if (dg.state !== 'live') dg.state = 'waiting for the car';
                setTimeout(waitForCar, 1000);
            });
        };
        return someipBuilders.buildTypedProxy(iface, instance)
            .then((p) => { proxy = p; this.proxies[iface] = p; return proxy.init(); })
            .then(() => {
                dg.state = 'set up';
                // subscribed at once as well: some providers send without answering availability first
                subscribeAll().catch(() => { /* again once available */ });
                setImmediate(waitForCar);
            })
            .catch((err) => {
                dg.state = 'error';
                dg.error = (err && err.message) || String(err);
                this.log.warn(iface + ' unavailable: ' + dg.error + '; trying again in 30 s');
                if (!this.stopped) setTimeout(() => this._watch(iface, instance, handlers, pollMs, noRead), 30000);
            });
    }
}

module.exports = { CarData };
