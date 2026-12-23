'use strict';
/*
 * node packages/rearcam/app/tools/preview_ui.js [out.html] [home|recording|clips|play|source|empty|logs]: the app's drawn
 * screen (src/ui.js), played back onto a browser canvas the way the renderer draws its ops (Light Logger's player). Open
 * it in a browser. The camera pictures are drawn stand-ins, not from a car.
 */
const fs = require('fs');
const path = require('path');
const ui = require('../src/ui.js');

const variant = process.argv[3] || 'home';
const out = process.argv[2] || path.join(__dirname, '..', '..', 'design', 'app_' + variant + '.html');

/* a stand-in: a car park behind the car, with guide lines (kind 1: a menu, 2: dials) */
function stand(id, w, h, shade, kind) {
    const d = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const u = x / w - 0.5, v = y / h;
        let c;
        if (kind === 1) c = v > 0.2 && v < 0.9 && (x / w * 5) % 1 > 0.08 ? [28, 34, 50] : [9, 11, 16];
        else if (kind === 2) { const r = Math.hypot((Math.abs(u) - 0.28) * w, (v - 0.5) * h) / h; c = r < 0.4 && r > 0.35 ? [200, 205, 215] : [6, 7, 10]; }
        else if (v < 0.34) c = [shade + 60 - v * 60, shade + 75 - v * 60, shade + 100 - v * 60];
        else {
            const z = (v - 0.3) / 0.7, g = shade * 0.45 + z * 30;
            c = [g, g, g + 4];
            const lane = u / z;
            if (Math.abs(Math.abs(lane) - 0.85) < 0.035) c = [215, 215, 210];
            const e = Math.abs(lane) - 0.42, col = v > 0.82 ? [229, 67, 46] : v > 0.62 ? [240, 160, 48] : [60, 192, 122];
            if (v > 0.45 && (Math.abs(e) < 0.012 || (e < 0 && [0.46, 0.63, 0.83].some((q) => Math.abs(v - q) < 0.008)))) c = col;
        }
        const i = (y * w + x) * 4;
        c.forEach((q, k) => { d[i + k] = Math.min(255, q); }); d[i + 3] = 255;
    }
    return { id: id, w: w, h: h, data: d.toString('base64') };
}
const size = { w: 480, h: 180 };
const tool = { auto: true, manual: false, recording: false, waiting: false, problem: null, clips: 14, mb: 412, limitMB: 1024, source: { card: '/dev/dri/card0', plane: 47 }, copying: false };
const ids = ['20261223-181500', '20261223-080212', '20261222-190744', '20261222-173120', '20261221-121033', '20261220-200518', '20261220-154409', '20261219-091727', '20261218-184501'];
const list = ids.map((id, i) => ({ id: id, ms: [23400, 41200, 18900, 35600, 12800, 64100, 27700, 31000, 22000][i], kept: i === 2 }));
const T = new Date(2026, 11, 23, 18, 14, 0).getTime();
const looks = [{ card: '/dev/dri/card0', plane: 31, ok: true, text: 'plane 31 (2880x1080 XR24 on 2880x1080)' }, { card: '/dev/dri/card0', plane: 47, ok: true, guess: true, text: 'plane 47 (1280x480 NV12 on 2880x1080)' },
    { card: '/dev/dri/card0', plane: 62, ok: true, text: 'plane 62 (1920x720 XR24 on 1920x720)' }];
const models = {
    home: { view: 'home', tool: tool, reverse: false, last: { id: ids[0], ms: 23400, pic: size } },
    recording: { view: 'home', tool: Object.assign({}, tool, { recording: true }), reverse: true, last: { id: ids[0], ms: 23400, pic: size } },
    empty: { view: 'home', tool: null, reverse: null, last: null },
    clips: { view: 'clips', tool: tool, clips: list, page: 0, pics: list.slice(0, 8).map(() => size) },
    play: { view: 'play', parked: true, play: { clip: list[2], ms: 7300, playing: true, pic: { w: 720, h: 270 } } },
    source: { view: 'source', tool: tool, looks: looks, pics: looks.map(() => size) },
    logs: { view: 'logs', logPage: 0, logs: [[0, 'info', 'Rear Camera ida_rearcam starting'], [1, 'info', 'recorder 0.1.0: 13 clips'], [58, 'info', 'gear: gearbox R/R'], [58, 'info', 'recording: reverse'],
        [58, 'info', 'clip 20261223-181500: 1280x480'], [82, 'info', 'out of reverse'], [87, 'info', 'clip 20261223-181500 saved: 23.4 s, 281 pictures, 21.6 MB']].map((x) => ({ t: T + x[0] * 1000, level: x[1], text: x[2] })) },
};
const m = Object.assign({ focus: null, parked: true }, models[variant]);
const { rec } = ui.draw(new ui.Recorder(), m);
const words = Array.from(rec.words());
const atlases = rec.atlases.map((a) => ({ id: a.id, w: a.w, h: a.h, alpha: a.alpha.toString('base64') }));
const pics = rec.images.map((id, i) => stand(id, id === ui.PIC.play ? 720 : 480, id === ui.PIC.play ? 270 : 180, 90 + (i * 37) % 80, variant === 'source' && i !== 1 ? (i ? 2 : 1) : 0));

const html = `<!doctype html><meta charset="utf-8"><title>Rear Camera preview</title>
<style>body{margin:0;background:#000}canvas{width:100%;display:block}</style>
<canvas id="c" width="${ui.W}" height="${ui.H}"></canvas>
<script>
const words = new Uint32Array(${JSON.stringify(words)});
const f = new Float32Array(words.buffer);
const atl = {};
${JSON.stringify(atlases)}.forEach((a) => { const b = atob(a.alpha); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); atl[a.id] = { w: a.w, h: a.h, a: u }; });
const g = document.getElementById('c').getContext('2d');
const pics = {};
${JSON.stringify(pics)}.forEach((p) => {
  const b = atob(p.data), c = document.createElement('canvas'); c.width = p.w; c.height = p.h;
  const cx = c.getContext('2d'), im = cx.createImageData(p.w, p.h);
  for (let i = 0; i < b.length; i += 4) { const a = b.charCodeAt(i + 3); for (let k = 0; k < 3; k++) im.data[i + k] = a ? Math.min(255, b.charCodeAt(i + k) * 255 / a) : 0; im.data[i + 3] = a; }
  cx.putImageData(im, 0, 0); pics[p.id] = c;
});
const col = (v) => 'rgba(' + (v >>> 24) + ',' + ((v >>> 16) & 255) + ',' + ((v >>> 8) & 255) + ',' + ((v & 255) / 255) + ')';
const rr = (x, y, w, h, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };
let i = 0;
while (i < words.length) {
  const op = words[i];
  if (op === 1) { if (words[i + 1] & 255) { g.fillStyle = col(words[i + 1]); g.fillRect(0, 0, ${ui.W}, ${ui.H}); } i += 2; }
  else if (op === 2) { g.fillStyle = col(words[i + 5]); g.fillRect(f[i + 1], f[i + 2], f[i + 3], f[i + 4]); i += 6; }
  else if (op === 4) { g.fillStyle = col(words[i + 6]); rr(f[i + 1], f[i + 2], f[i + 3], f[i + 4], f[i + 5]); g.fill(); i += 7; }
  else if (op === 5) { g.strokeStyle = col(words[i + 7]); g.lineWidth = f[i + 6]; rr(f[i + 1], f[i + 2], f[i + 3], f[i + 4], f[i + 5]); g.stroke(); i += 8; }
  else if (op === 18) { const c = pics[words[i + 6]]; if (c) { g.imageSmoothingQuality = 'high'; g.drawImage(c, f[i + 1], f[i + 2], f[i + 3], f[i + 4]); } i += 7; }
  else if (op === 15) { g.fillStyle = col(words[i + 9]); g.beginPath(); g.moveTo(f[i + 1], f[i + 2]); for (let k = 1; k < 4; k++) g.lineTo(f[i + 1 + 2 * k], f[i + 2 + 2 * k]); g.closePath(); g.fill(); i += 10; }
  else if (op === 11) {
    const a = atl[words[i + 1]], c = words[i + 2], n = words[i + 3];
    let j = i + 4;
    for (let k = 0; k < n; k++, j += 8) {
      const x = f[j], y = f[j + 1], w = f[j + 2], h = f[j + 3], u0 = f[j + 4], v0 = f[j + 5];
      const im = g.getImageData(x, y, w, h);
      for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
        const al = a.a[(v0 + yy) * a.w + u0 + xx] / 255 * ((c & 255) / 255), p = (yy * w + xx) * 4;
        im.data[p] = im.data[p] * (1 - al) + (c >>> 24) * al; im.data[p + 1] = im.data[p + 1] * (1 - al) + ((c >>> 16) & 255) * al;
        im.data[p + 2] = im.data[p + 2] * (1 - al) + ((c >>> 8) & 255) * al;
      }
      g.putImageData(im, x, y);
    }
    i = j;
  } else { console.log('unknown op ' + op); break; }
}
</script>`;
fs.writeFileSync(out, html);
console.log('wrote ' + out);
