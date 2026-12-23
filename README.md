# iDrive apps

Apps and cluster widgets for BMW head units, installed from **MGU Store**. One source gives you every
package in this repository.

## Packages

| Package | What it is | Head unit | Components | Status |
|---|---|---|---|---|
| [**Vitals**](packages/vitals) | Water, engine oil and gearbox oil temperatures on M-style bars, and each tyre's temperature and pressure, in the middle of the cluster | iDrive 8 | `ida-vitals-cluster` (tool) · `ida_vitals` (app) | Experimental, untested on a car |
| [**Light Logger**](packages/lightlog) | Finds what switches the seat logos off (the lights that may be them, the body controller's lamp outputs, a finder), then **Keep on** holds that lamp output on while the car is on | iDrive 8 | `ida_lightlog` (app) | Experimental, untested on a car |
| [**Seat Lights**](packages/seatlights) | One switch that keeps the seat (headrest) logos lit with the car on, until you switch it off | iDrive 8 | `ida_seatlights` (app) | Experimental; the hold itself tested on a G87 M2 with Light Logger |
| [**Remote Play**](packages/remoteplay) | Your PS5 on the centre screen while parked, at home over the internet or on the car's network: QR sign-in from your phone, the stream through its own engine (built on chiaki-ng), video at full frame rate through the head unit's hardware decoder, touch controls or a USB gamepad | iDrive 8 | `ida-remoteplay-video` (tool) · `ida-remoteplay-engine` (tool, AGPL-3.0) · `ida_remoteplay` (app) | Experimental, untested on a car |
| [**AirPlay**](packages/airplay) | An iPhone's or iPad's screen on the centre screen while parked (AirPlay screen mirroring): a PIN on the car's screen the first time, the picture through the head unit's hardware decoder, and an aspect ratio button: Fit, Stretch, 16:9, 16:10, 4:3, 21:9, 1:1; decoded by the engine on head units without GStreamer; a Wi-Fi screen (the car's access point and the devices on it, scan, connect) | iDrive 8 | `ida-airplay-engine` (tool, GPL-3.0) · `ida-remoteplay-video` (tool) · `ida-airplay-wifi` (tool) · `ida_airplay` (app) | Experimental, untested on a car |
| [**Dash**](packages/dash) | Your own layouts in the middle of the cluster: Dual (two needle dials, frosted cards), Sport (one big rev dial), Minimal (big digital speed in a thin ring), or a layout file of your own; speed, revs, gear, water and oil temperatures | iDrive 8 | `ida-dash-cluster` (tool) · `ida_dash` (app) | Experimental, untested on a car |
| [**Rear Camera**](packages/rearcam) | Records the rear parking camera while you reverse, without the 360 cameras or BMW's Drive Recorder: clips on the head unit, playback while parked, copy to USB | iDrive 8 | `ida-rearcam` (tool) · `ida_rearcam` (app) | Experimental, untested on a car |
| [**DRL Colour**](packages/drlcolor) | Switches an aftermarket DRL module between yellow and white by flashing the high beams three times (learns which body controller outputs the high beams are first) | iDrive 8 | `ida_drlcolor` (app) | Experimental, untested on a car |

<img src="packages/vitals/tool/preview.png" width="360" alt="Vitals widget">

## Install

1. On the car, open **MGU Store**, go to **Settings → Add source**, enter `grabandrey/idrive-apps`, and pick the
   `main` branch.
2. Install the packages you want. Each package's README lists what it needs first (for example cluster-render)
   and any steps after installing.

The Store builds the apps on the head unit from source, against the car's own BMW SDK. This repository contains
no BMW code.

## Layout

```
mgu-repo.json             every component MGU Store offers from this repository
packages/<name>/          one product: its tool and/or app, its README, its design files
  tool/                   a root tool kit (component.json): services, renderer clients
  app/                    an iDrive app as a source package (mgu-app.json): screens, the car's data
  design/                 previews you open in a browser
shared/                   things packages share (fonts)
scripts/                  repository scripts: test_all.js (CI), bake_font.py
docs/                     how to add a package
```

## Develop

- `node scripts/test_all.js` checks `mgu-repo.json` against the packages and runs every package's tests. CI runs
  it on every push.
- [docs/ADDING_A_PACKAGE.md](docs/ADDING_A_PACKAGE.md) covers ids, versions, the manifest and tests for the next app.

## Disclaimer

Not affiliated with BMW. These packages change software on your car's head unit. Install them at your own risk,
and keep an eye on the cluster's warning lights. The packages draw only in the areas the head unit gives
third-party content. BMW keeps drawing the speedometer, warning lights and driver assistance.

MIT licensed, except `packages/remoteplay/engine` (AGPL-3.0: it's built on chiaki-ng) and `packages/airplay/engine`
(GPL-3.0: it's built on UxPlay). Fonts in `shared/fonts` keep their own licence (SIL OFL 1.1).
