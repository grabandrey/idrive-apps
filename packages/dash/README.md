# Dash: your own layouts in the iDrive 8 cluster

Layouts you can switch between, and make yourself, for the middle of the BMW iDrive 8 cluster, installed from
**MGU Store**.

![Dual](design/dual.png)

| Sport | Minimal |
|---|---|
| ![Sport](design/sport.png) | ![Minimal](design/minimal.png) |

The look is a modern phone-style cluster: black, round dial faces with fine ticks and numbers, slim needles with a
glowing trail, frosted rounded cards, Inter type.

- **Three built-in layouts**, and a **Canvas test** grid: Dual (two needle dials, speed and revs with the gear, temperatures on cards between
  them), Sport (one big rev dial with the gear and speed inside, a card either side), Minimal (a large digital speed
  in a thin ring, a small rev ring with the gear, one card of temperatures).
- **Your own layouts**: a layout is a small JSON file of elements (dials, needles, dial numbers, cards, bars, shift
  lights, numbers, the gear, labels, lines). Design it in `design/preview.html`, which draws it live as you type, with the same code the car
  runs. Then copy it to the car and it shows up in the app's Layout row.
- Speed, revs, gear, water and oil temperature. A colour of your choice, km/h or mph, °C or °F, and a redline for
  the red zones and shift lights.
- Its own **Dash** entry in the cluster's widget menu, on black (the cluster's own artwork behind it is blacked out).
- Move it up or down and make it bigger or smaller from the app.

> **⚠️ Experimental: not yet tested on a car.** Like Vitals, it follows the documented MGU Store and
> cluster-render formats. Its code passes desktop tests, and every layout's shader compiles and renders
> under WebGL 1 / GLSL ES 1.00. But it hasn't run on an iDrive 8 head unit yet. The car data fields (speed, revs,
> gear) are the ones iDrive 7 cluster kits read; which of them an iDrive 8 car offers is not known yet (see below).

## What it can and can't replace

On iDrive 8, cluster-render can't replace the whole cluster: there is no full-screen target like iDrive 7's
`panel`. Dash draws on a **widget**, a 2240 x 896 canvas of which the middle shows (about x 400-1720,
y 143-765), between BMW's own gauge panels. Dash's stage is the 1140 x 480 that cluster-render's README says fits
best there (at 550,220). **BMW keeps drawing its speedometer and rev counter at the sides, its warning lights and
its driver assistance.** That's a limit of the renderer on iDrive 8, and it keeps the warnings yours.

## Drawing area

| Setting | Where the 1140 x 480 stage goes on the 2240 x 896 widget canvas |
|---|---|
| **Middle** (default) | at its own size at 550,220, where cluster-render says a big picture fits best |
| **Fill the middle** | scaled ×1.16 to the part the cluster shows in its normal view (about x 400-1720, y 143-765) |
| **Whole cluster** (experimental) | scaled ×1.87 over the whole canvas (x 56-2184, y 0-896) |

**Whole cluster doesn't hide BMW's gauges.** On iDrive 8 the cluster draws its gauge panels and bottom bar on top
of every widget, so whatever Dash draws under them is dimmed or covered. The mode is there to find out, on your car,
exactly what shows. Pick the **Canvas test** layout with it: a grid labelled in stage pixels with an orange border
at the stage's edges. Note which numbers you can see in each cluster view, and the layouts can be fitted to them.

| Fill the middle | Whole cluster (experimental) |
|---|---|
| ![Fill the middle](design/cluster_fill.png) | ![Whole cluster](design/cluster_whole.png) |

The dashed box is about what the cluster shows (cluster-render's README); the preview's **Cluster** buttons draw
these views.

## How it fits together

```
 car (SOME/IP)                     Dash app (app/)                    Dash service (tool/)                     cluster
 Vehicle2  speed            -->    reads via BMW's SDK,       -->     layout -> shader + text texture    -->   cluster-render
 CDS       revs, temperatures      decodes, up to 20x a second        /var/opt/ida-dash-cluster/layouts/       widget "Dash"
 VehicleInformation  gear          settings list (Apps menu)  <-->    /run/ida-dash-cluster/ctl.sock
```

- **The service** (`ida-dash-cluster`) runs as root without BMW's SDK. Each layout becomes one fragment shader
  (`shader.js`), with every element's geometry written in as constants, and the same five uniforms for every layout
  (the four values, which are live, the redline and flash, the accent colour). So a layout with 40 elements costs
  no more uniforms than one with 4. Numbers and labels go into one 8-bit texture with baked Inter glyphs. When a
  number changes, only its rectangle is uploaded again. Switching layouts builds the new shader and replaces the
  layer.
- **The app** (`ida_dash`) reads the car's data and holds the settings. The list in the Apps menu: a status line
  (cluster, which data is live), then Layout, Colour, Speed unit, Temperature unit, Redline, Move up/down,
  Bigger/Smaller, Demo drive, Reset.

## Install (MGU Store)

1. Install **Cluster renderer** (`cluster-render`) 0.6.9 or newer from the official `robertnisipeanu/idrive-apps` source.
2. In MGU Store, add the source `grabandrey/idrive-apps` (branch `main`) if you haven't already.
3. Install **Dash Cluster** (`ida-dash-cluster`) and **Dash** (`ida_dash`).
4. **Restart the head unit once.** cluster-render reads the Dash widget entry only when it starts.
5. Open the **Dash** app once, so it starts reading the car. Then pick **Dash** in the cluster's widget menu.

Until the restart, it draws on cluster-render's generic `widget` entry. Turn on **Demo drive** in the app to see a
layout move without driving.

## Making a layout

Open `design/preview.html` in a browser. Pick a built-in layout, change its JSON below the picture, and watch it
redraw. Mistakes are listed under the editor: a field that isn't allowed falls back to its default, and an unknown
element is left out. Then save the JSON as `/var/opt/ida-dash-cluster/layouts/<id>.json` on the car.
The service looks at that folder every 5 s. A file with a built-in layout's id replaces that layout.

```json
{
  "id": "mine",
  "name": "Mine",
  "colors": { "accent": "#30d158" },
  "elements": [
    { "type": "circle", "cx": 570, "cy": 240, "r": 228, "color": "#121316", "glow": true },
    { "type": "arc", "channel": "rpm", "cx": 570, "cy": 240, "r": 204, "track": false, "fill": false,
      "max": 8000, "ticks": 9, "minor": 4, "tickR": 204, "tickLen": 14 },
    { "type": "scale", "channel": "rpm", "cx": 570, "cy": 240, "r": 168, "max": 8000, "step": 1000, "divide": 1000 },
    { "type": "needle", "channel": "rpm", "cx": 570, "cy": 240, "inner": 118, "r": 204, "max": 8000 },
    { "type": "gear", "x": 570, "y": 270, "color": "text" },
    { "type": "card", "x": 860, "y": 180, "w": 220, "h": 104 },
    { "type": "number", "channel": "speed", "x": 970, "y": 250, "style": "mid" }
  ]
}
```

The stage is 1140 x 480 px, with its origin at the top left. Every field but `type` has a default
(`tool/layouts.js` has them all, with their ranges):

| Element | Draws | Fields |
|---|---|---|
| `arc` | a dial: track, fill to the value, major and `minor` ticks, a red zone from `warn`; `track`/`fill` false for ticks only | `channel cx cy r width start sweep min max warn ticks minor tickR tickLen track fill color` (angles in degrees, 0 = up, clockwise) |
| `needle` | a needle from `inner` to `r`, with a glowing `trail` (degrees) behind it | `channel cx cy r inner width start sweep min max trail color` |
| `scale` | the numbers round a dial, every `step`, shown divided by `divide`; red from `warn` | `channel cx cy r start sweep min max step divide warn style color` |
| `card` | a frosted rounded panel, a little lighter at the top, with a fine border | `x y w h radius color opacity border` |
| `circle` | a dial face (darker to its edge with `glow`) or a ring `ring` px wide | `cx cy r ring color opacity glow` |
| `bar` | a horizontal bar, in `segments` if you like, with a warn tick | `channel x y w h min max warn segments color` |
| `shift` | shift lights over the last `band` rpm before the redline; all flash past it | `x y w count size band` |
| `number` | a channel's value as text, with an optional `suffix` | `channel x y style align color suffix suffixStyle` |
| `gear` | P, R, N, D or the gear number | `x y style align color` |
| `label` | fixed text; `{speedUnit}` and `{tempUnit}` become the units in use | `text x y style align color spacing` |
| `line` | a straight line | `x0 y0 x1 y1 width color` |

- **Channels:** `speed` (km/h), `rpm`, `coolant` and `oil` (°C). Dial and bar ranges are in these units, whatever
  the units setting shows. `warn` defaults to the redline setting for `rpm`, 115 °C for water and 135 °C for oil,
  and none for speed. A value past it turns the fill and its number red.
- **Text styles** (Inter): `huge` (180 px), `big` (100), `gear` (110), `mid` (52), `dial` (26), `small` (26),
  `label` (19). `huge`, `big`, `gear` and `dial` have digits only (and the gear letters for `gear`); digits are all
  one width, so a changing number stays put.
- **Colours:** `accent` (the layout's, or the Colour setting), `text`, `dim`, `track`, `warn`, `card`, or `#rrggbb`.
  A layout sets its palette in `colors`.
- Elements are drawn in their order (faces and cards first); text always goes on top.
- At most 48 elements. Text `y` is the baseline.

## Settings (the Dash app)

| Row | A press… |
|---|---|
| Layout | the next layout: the built-in ones, then yours |
| Drawing area | Middle → Fill the middle → Whole cluster (experimental); see below |
| Colour | Layout's own → Blue → Cyan → Red → Orange → Green → White |
| Speed unit | km/h ↔ mph |
| Temperature unit | °C ↔ °F |
| Redline (shift lights) | 5000 → 9000 rpm in 500 rpm steps (default 7000) |
| Move up / down | 10 px a press, from 150 px higher to 200 px lower |
| Bigger / Smaller | 5 % a press, 60 … 130 % (it grows downwards from its top) |
| Demo drive | On / Off: a drive through the gears to the redline and back, warming up |
| Reset to defaults | everything back |

Settings are stored in `/var/opt/ida-dash-cluster/settings.json`. The file is kept over updates, can be edited by
hand, and is reloaded within 2 s.

Logs: `journalctl -u ida-dash-cluster` for the service; the app logs under `DASH`.

## Car data

| Value | Interface, field | Scaling |
|---|---|---|
| speed | `Vehicle2.statusCarSpeed2` `speedVehicleCentreOfGravity` | × 0.015625 km/h |
| revs | `CDS.statusEngineSpeed2` `actualValueRPMEngineCrankshaft` | × 0.25 rpm |
| water, oil | `CDS.statusEngineTemperature` | − 48 °C (as Vitals) |
| gear | `VehicleInformation.statusGearboxDrive`, or `DataPowerTrain2` `statusGearSelectionDrive` | enums (`app/src/decode.js`) |

Speed and revs show as dashes 3 s after their last update, the gear after 10 s, temperatures after 15 s. If they
stay dashes, the app's status line says how far each interface got. **To check on the car:** BMW's installer
refuses an app whose manifest names an interface or field the car lacks. If **Dash** won't install, the
`manifest.json` entries for `Vehicle2` or `VehicleInformation` are the first suspects.

## Package layout

```
tool/                         the service (a root tool kit, id ida-dash-cluster)
  component.json              files, systemd unit, requirements, mguHmi ID8
  dash.js                     the service (Node 8): settings, layouts folder, control socket, cluster-render layer
  layouts.js                  the layout format and its checks
  layouts/builtin.js          the built-in layouts
  shader.js                   a layout -> its GLSL ES 1.00 fragment shader
  channels.js                 the values: staleness, text, units, the demo drive
  view.js                     settings + car data -> uniforms and text
  text.js, font.js            text into an 8-bit texture; the baked Inter glyphs (scripts/bake_font.py dash)
  cluster-render.d/dash.conf  the "Dash" widget-menu entry
  preview.png                 the widget-menu picture
app/                          the Dash app (source package, id ida_dash, built on the head unit)
  src/ida_dash.js             the app: the settings list, car data -> the service
  src/car_data.js, decode.js  Vehicle2 / CDS / VehicleInformation through typed SOME/IP proxies; raw -> units
  src/settings_model.js       the settings rows
  src/ctl_client.js           the service's control socket
  tools/gen_package.js        writes package/ (run after changing the rows, manifest or version)
  tools/test_dash.js          tests
design/preview.html           the layouts in a browser, with a live layout editor
```

## Develop

- `node scripts/test_all.js` (from the repository root): all tests.
- `node packages/dash/app/tools/gen_package.js`: after changing the app's rows, manifest or version.
- `python scripts/bake_font.py dash`: after changing the text styles (needs Pillow).
- `design/preview.html?still&layout=sport&t=270000`: one frame of the demo, for screenshots (`&bg=checker` shows
  the transparency).

## Next steps

- Try it on a car: that the widget shows, where the stage sits in each cluster view, and which data fields exist.
- More element types: a needle, a vertical bar, a G-meter, images.
- More data: fuel and range, boost, oil pressure, lateral and longitudinal g, lap timing.
- Copy layouts to the car without a shell: from a USB stick, or a QR code from the preview.

## Credits

Built on [cluster-render](https://github.com/robertnisipeanu/idrive-apps/tree/main/native/cluster-render) and
[MGU Store](https://github.com/robertnisipeanu/mgu-store). Data fields and scalings as the MIT-licensed
[BMW cluster themes](https://github.com/shezj/bmw-cluter-themes) kit reads them. The SOME/IP watcher and the text
renderer are the Vitals package's. Font: [Inter](https://github.com/rsms/inter) (SIL OFL 1.1, `shared/fonts/OFL-Inter.txt`).

Not affiliated with BMW or Apple. No BMW or Apple artwork, fonts, logos or trademarks are used.

MIT licensed (the fonts keep their own licence).
