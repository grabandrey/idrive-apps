# Rear Camera: records your parking camera in reverse

An iDrive 8 app and a root tool for cars with the plain rear camera: no 360 cameras, no BMW Drive Recorder. Select
reverse and it records. Clips stay on the head unit, play on its screen while parked, and copy to a USB stick.

| Home | Clips |
|---|---|
| ![Home](design/app_home.png) | ![Clips](design/app_clips.png) |
| ![Player](design/app_play.png) | ![Source](design/app_source.png) |

(The camera pictures above are drawn stand-ins.)

> **⚠️ Experimental, untested on a car.** The recorder, the movie files and the app are tested together on a desktop with
> made-up pictures. What isn't known is whether the head unit lets its display be read this way. If it doesn't, the app
> says why, and nothing is recorded.

> **An extra, not a safety system.** Don't rely on it for evidence, and watch your surroundings when you reverse. Check
> your local rules on recording in public.

## What it can and can't record

It records **what the car shows of the camera, while it shows it**. On this head-unit generation the camera's video is
reported to flow only while a camera view is on the screen, so this is **not a dashcam**: it doesn't record while you
drive forwards. The parking lines and anything else drawn over the camera may be in the picture. There's no sound.

## Install

1. In MGU Store, add the source `grabandrey/idrive-apps` and install **Rear Camera** (`ida_rearcam`). It brings
   **Rear Camera Recorder** (`ida-rearcam`) with it.
2. For the drawn screens, also install **Renderer** (`mgu-render`) from MGU Store's own source. Without it there's a
   plain list: Auto, Record now, Copy to USB, Logs. Clips can't be watched and the source can't be picked from the list.

## The first time

1. With the car parked safely, open Rear Camera once and wait about 15 seconds.
2. Select reverse, foot on the brake, for about 10 seconds with the camera on the screen. Go back to P.
3. Open **Source**. It shows a picture of each part of the display as it was in reverse. **Tap the one with the camera.**
   Until you do, it uses its best guess.
4. Reverse again, then look at the clip on the home screen.

**Auto** (on at first) records in reverse and 5 seconds after. **Record now** records the source by hand, for at most 10
minutes: press it, then open the camera view.

## Clips

- QuickTime movies (Motion JPEG, 12 pictures a second, up to 1440 wide). VLC and most computers and phones play them.
- At most 2 minutes each, 1 GB together. The oldest go first. **Keep** protects a clip.
- At least 500 MB of the head unit's storage stays free: below that, clips are removed, then recording stops.
- **Copy to USB** puts the clips that aren't there yet in `Rear Camera/` on the stick.
- Losing power while recording loses the last seconds at most: the clip is repaired at the next start.

Settings: `/var/opt/ida-rearcam/settings.json`, read when the tool starts: `tail` (seconds after reverse), `fps`, `width`,
`quality` (30-92), `clipSeconds`, `limitMB`, `reserveMB`.

## If it doesn't work

Open **Logs** (also `rearcam.log` in the app's home folder):

| The log says | It means |
|---|---|
| no `gear:` line when you select reverse | The car doesn't send its gear in either message the app knows (perhaps with the manual gearbox). Use **Record now**; the `gear:` lines there are help to add it |
| `planes in reverse: ...` | Every part of the display and its size and format. Send this line if the camera isn't under Source |
| `no display driver`, `not root?` | The head unit's display can't be read this way |
| `picture layout ... isn't supported` | The picture is compressed in memory. Send the line |

## How it works

| Part | What it does |
|---|---|
| `app/` | Tells the tool when the car is in reverse (`VehicleInformation`: `statusGearboxDrive`, `DataPowerTrain2`), started with the head unit; the screens |
| `tool/rearcam.js` | When to record and from which display plane; the app's socket `/run/ida-rearcam/ctl.sock` |
| `tool/ida-rearcap.c` | Copies the picture a display plane shows (DRM, read-only), scales it, makes JPEGs |
| `tool/mov.js`, `tool/clips.js` | The movie files, the repair, the space, USB |

**It never opens the camera.** BMW's camera view is the camera's reader, and a second one could take the picture away
from you. `ida-rearcap` sets nothing on the display, and gives up display ownership at once if the driver offers it. It
runs at a lower priority than the head unit's own programs.

**Which plane?** The planes in reverse are compared with those out of reverse. A video plane that appeared is the best
guess, then any plane that appeared, then the centre screen itself.

## Develop

- `node packages/rearcam/app/tools/test_rearcam.js`: the tests. `test:<format>:<tiling>` in place of a card gives
  `ida-rearcap` a made-up picture.
- `packages/rearcam/tool/build.sh`: builds `ida-rearcap` (needs `pip install ziglang`).
- `node packages/rearcam/app/tools/preview_ui.js out.html clips`: a screen in the browser.
