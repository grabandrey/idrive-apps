# AirPlay: your iPhone's screen on the car's screen, parked

An iDrive 8 app and a root tool that make the car an **AirPlay screen-mirroring receiver**. On the iPhone or iPad:
**Control Center > Screen Mirroring > iDrive**, and the phone's screen appears on the centre screen, decoded by the
head unit's hardware decoder (or, on a head unit without GStreamer, by the engine itself). An **aspect ratio button**
sets the picture's shape: **Fit**, **Stretch**, **16:9**, **16:10**, **4:3**, **21:9** or **1:1**, and it changes at once
while the phone mirrors. A **Wi-Fi screen** shows what the car's Wi-Fi is doing and connects it to a network.

**With wireless CarPlay connected and running.** The same iPhone can mirror while it's on CarPlay, and **CarPlay-safe**
(on by itself whenever the car is running CarPlay) makes sure mirroring leaves CarPlay alone: the phone's sound stays on
CarPlay, the stream is lighter, and nothing touches CarPlay's Wi-Fi radio. See [Next to CarPlay](#next-to-carplay).

| Home | A new phone: the PIN |
|---|---|
| ![Home](design/app_home.png) | ![PIN](design/app_pin.png) |
| ![Mirror, Fit](design/app_mirror.png) | ![Mirror, Stretch](design/app_stretch.png) |
| ![Wi-Fi](design/app_wifi.png) | ![Wi-Fi networks](design/app_networks.png) |
| ![Wi-Fi password](design/app_wifipass.png) | |

The Home screen's **CarPlay** row and **CarPlay-safe** button, and the Wi-Fi screen holding back on CarPlay's radio, are
in `design/app_home.png` and `design/app_wifi.png`.

> **⚠️ Experimental, untested on a car or with an iPhone.** Every part runs and is tested on a desktop: the engine
> announces itself and answers an iPhone's first request, and the video tool's shapes and restarts are checked with
> a real H.264 stream. The AirPlay pairing and mirroring code is UxPlay's, which is widely used, but the whole chain
> (iPhone, car, head-unit decoder) hasn't been tried together yet.

> **Only while parked.** The receiver is on only while the app is open and the car reports 0 km/h. Anything over
> 3 km/h drops the phone and the picture at once. So does losing the speed signal.

## The parts

| Component | What it does |
|---|---|
| `ida_airplay` (app) | The screens, the picture's shape, the PIN, parked-only mirroring |
| `ida-airplay-engine` (tool, root, **GPL-3.0**) | The AirPlay receiver: announces the car on its Wi-Fi, pairs with the phone, receives its screen. Built on [UxPlay](https://github.com/FDH2/UxPlay)'s AirPlay library |
| `ida-remoteplay-video` (tool, root) | Remote Play's video tool, 1.3.0 or later: the head unit's GStreamer and **hardware decoder**, with the shapes |
| `ida-airplay-wifi` (tool, root) | The Wi-Fi screen's tool: the head unit's Wi-Fi through its own wpa_supplicant and hostapd |

```
iPhone ──AirPlay (Wi-Fi)──▶ ida-airplay-engine ──H.264──▶ ida-remoteplay-video ──▶ hardware decoder ──▶ the screen
                                     ▲                            ▲
                                     └──── ida_airplay (app) ─────┘   start/stop, the shape, the PIN
```

## Use

1. In MGU Store, add the source `grabandrey/idrive-apps` (branch `main`) if you haven't, and install **AirPlay**
   (`ida_airplay`, which installs **AirPlay Engine** and **Remote Play Video** first). For the drawn screens, also
   install **Renderer** (`mgu-render`) from MGU Store's own source.
2. Put the phone and the car on the same Wi-Fi: the car's Wi-Fi (the one wireless CarPlay uses works), the **car's
   hotspot**, or the car on the **phone's hotspot**.
3. Park, and open **AirPlay** on the car, and keep it open: the receiver is on only while the app is on the screen.
   The Receiver row says `"iDrive" · through the car's Bonjour` (or the networks it announces on) when it's ready.
4. On the phone: **Control Center > Screen Mirroring > iDrive**. The first time, the car shows a 4-digit PIN:
   type it on the phone. The car remembers the phone after that.
5. The phone's screen fills the screen right of the band. Pick its shape in the band; **Disconnect** drops the phone.

### Next to CarPlay

Wireless CarPlay puts the iPhone on the car's own Wi-Fi access point. The receiver listens there too, so the phone
that's on CarPlay can also mirror: **Control Center > Screen Mirroring > iDrive**, with CarPlay still connected.
CarPlay keeps running underneath while the AirPlay app is on the screen; leave the app (the Home button, the map,
CarPlay's own tile) and CarPlay is back at once, still connected. Mirroring stops when you leave.

**CarPlay-safe** is what keeps mirroring from getting in CarPlay's way. The button on Home (and in the plain list) goes
**Auto → On → Off**:

| | Auto (the default) | On | Off |
|---|---|---|---|
| When | whenever CarPlay is running: a CarPlay process on the head unit, or a phone on the car's access point (and until the Wi-Fi tool has said, to be safe) | always | never |

While it's on:

| | What it does | Why |
|---|---|---|
| **Sound** | The receiver doesn't offer AirPlay audio: feature bit 9 left out of its announcement, and no `_raop._tcp` service (AirPlay audio's own) | Mirroring to a receiver that offers audio moves the phone's sound to it, and the car can't play it: music, calls, Siri and directions would go silent. Without either, iOS mirrors the screen alone and keeps its sound on the phone (seen with another receiver that did the same), which with CarPlay connected means on CarPlay |
| **Stream** | The phone is asked for 1280x720 at 30 fps, not 1920x1080 at 60 | The head unit's hardware decoder is decoding CarPlay at the same time. `"carplayStream": "full"` in `airplay.json` asks for the full stream anyway |
| **Wi-Fi** | No scan, connect or disconnect on an interface that shares a radio with the access point a phone is on (the Wi-Fi tool refuses them; the buttons are greyed out and say why). An interface on a radio of its own is left free | A scan or another network on that radio moves it off CarPlay's channel, and wireless CarPlay drops |

What it never changes, on or off: the receiver has its **own identity** (a random, locally administered id kept in
`/var/opt/ida-airplay-engine/id`, never the car's), **its own ports** (picked free each time, never CarPlay's), and
finds the phone **through the head unit's own Bonjour daemon** when there is one, the one wireless CarPlay runs on, as a
second, separate service beside CarPlay's. It only listens; it changes nothing on the car's access point.

**If "iDrive" doesn't show** under Screen Mirroring with CarPlay-safe on, the iOS version on that phone may want the
audio offer: switch CarPlay-safe **Off** and try again. Mirroring then works as before, but the phone's sound goes to the receiver
(and nowhere) while it mirrors; in Control Center, the phone's audio output picker can send it back to the car.

**Tested together** (`tools/test_airplay.js`, "CarPlay and AirPlay together"): a stand-in wireless CarPlay (its service
in the head unit's Bonjour, its own AirPlay server on port 7000, a phone's session with it) runs while the real engine
starts, restarts three times and stops beside it. CarPlay's registration, server and the phone's session stay up
throughout; the receiver uses its own id and port, adds only its own `_airplay._tcp` service (no audio service), and
leaves UDP 5353 to the head unit's Bonjour.

> Untested with CarPlay on a car. Whether iOS shows Screen Mirroring while that phone is on CarPlay is iOS's choice and
> may change between versions; the receiver is reachable on CarPlay's Wi-Fi link either way.

### The picture's shape

| Button | The picture |
|---|---|
| **Fit** | The phone's own shape, as large as the screen allows (a phone held upright is tall and narrow; turned on its side it's wide) |
| **Stretch** | The whole screen, whatever the phone's shape |
| **16:9**, **16:10**, **4:3**, **21:9**, **1:1** | That shape, as large as the screen allows, centred |

The shape is kept for next time. It's on the Home screen too, and in the plain HMI list (**Picture shape**: each press
the next one), which works with the iDrive controller.

How it works: the video tool puts the picture in a rectangle of that shape (`render-rectangle`) and gives the picture
the pixel aspect ratio that makes it that shape (`capssetter`, before the decoder), so a display element that keeps a
picture's own shape fills the rectangle too. A shape changed while the phone mirrors starts the pipeline again and
hands it the stream from its last keyframe, so the picture is back at once. The same happens when the phone turns:
its picture changes size, and the shape is worked out again. If the head unit's GStreamer has no `capssetter`, the
logs say so: the rectangle alone sets the shape then, which works with displays that scale to it.

### Access

- **A PIN the first time** (the default): a phone the car hasn't seen shows a PIN prompt; the car shows the PIN.
  **Forget phones** makes every phone ask again.
- **Open** (**No PIN** on Home): any phone on the network can mirror. Everyone on your hotspot can see the car.

### Without GStreamer

Some head units have no GStreamer at all (the Video row says `GStreamer is not on this head unit: no libgstreamer-1.0
anywhere`). Then the engine decodes the phone's picture itself (FFmpeg's H.264 decoder, built into the engine), scales
it to at most 1024 pixels a side, and the app draws it through the Renderer, the way it draws its own screens. The
phone is asked for 720p at 30 fps. It works on any head unit, in every shape, but at fewer frames a second than a
hardware decoder: fine for maps, photos and menus, not for fast video. The Video row says `Decoded by the engine, drawn
here`. `"video": "soft"` (or `"hw"`) in `airplay.json` picks one way regardless.

### Wi-Fi

**Wi-Fi** (Home) shows each of the head unit's Wi-Fi interfaces:

- **an access point** (the car's Wi-Fi, the one wireless CarPlay uses, the hotspot): its name, channel and band, its
  addresses, and **the devices on it** with their names and addresses: whether your iPhone is really on the car's
  network, and at which address
- **a client** (an interface that can join another network): the network it's on, the signal, its address

and the head unit's other networks. **Scan networks** lists the networks around the car (strongest first); tap one,
type its password on the keyboard (letters, **#+=** for symbols), and **Connect** joins it: for example the car on your
phone's hotspot. **Disconnect** leaves it. Connecting can drop wireless CarPlay for a while, so with
[CarPlay-safe](#next-to-carplay) on, scan, connect and disconnect are refused on CarPlay's radio.

The tool works through the head unit's own wpa_supplicant (a client) and hostapd (an access point), with their control
sockets, and `iw` when it's there. When the head unit's Wi-Fi is managed some other way, the screen still shows the
interfaces and their addresses, and says what it can't do.

### Sound

Not played. The car's audio belongs to BMW's system, so the phone's sound goes nowhere while it mirrors.

## The engine

`engine/` is the receiver: `engine.c`, a small program around UxPlay's library (`lib/`: the AirPlay HTTP/RTSP server,
pairing, FairPlay, the mirror stream), linked **unmodified** from upstream at a pinned commit, with libplist (also the
engine's JSON) and OpenSSL's libcrypto. Each frame (H.264, Annex B) goes to the video tool's stream socket, with the
app's place and shape in the header line.

**Finding the car.** UxPlay's own mDNS responder answers on one interface, the one the default route uses. A head unit
has several, and the phone is rarely on the default one. So `mdns_ifaces.c` takes its place (same interface):

1. When the head unit runs Apple's Bonjour daemon (mDNSResponder: wireless CarPlay runs on it), the receiver is
   registered with it, over its socket, the way `DNSServiceRegister` does. The daemon then announces it on every
   network it serves, the CarPlay Wi-Fi link included, over IPv4 and IPv6.
2. Otherwise it answers itself, on **every interface** that's up, over **IPv4 and IPv6** (the link-local address: what
   an iPhone on the car's Wi-Fi reaches), each with that interface's own address, and looks for new interfaces every
   5 s (a hotspot that comes up later).

`/var/opt/ida-airplay-engine/env` can change that: `IDA_MDNS_IFACES=wlan0,uap0` (only these), `IDA_MDNS_SKIP=eth0`
(not these), `IDA_MDNS_SYSTEM=0` (never the head unit's daemon), `IDA_MDNS_SOCKET=/path` (its socket, elsewhere).

The phone is told the screen is 1920x1080 at up to 60 fps. It sends its own shape inside that.

Because it links UxPlay's library, the engine is **GPL-3.0** (`engine/LICENSE`). Its source and build script are
installed with it on the car, and the other libraries' licences are in `engine/licenses/`. The rest of this repository
stays MIT.

`engine/bin/x86_64/` and `engine/bin/aarch64/` hold the programs, static (musl). `start.sh` picks the right one. To
rebuild them:

```
pip install ziglang                       # and git, make, perl
packages/airplay/engine/build.sh          # both, or: build.sh x86_64 | aarch64 | native
```

`build.sh` clones UxPlay (commit `48f5ce4`), libplist 2.7.0, OpenSSL 3.0.15 and FFmpeg 7.1.5 (its H.264 decoder and
scaler only), and builds everything with `zig cc`.

The app talks to it on `/run/ida-airplay-engine/engine.sock`, in JSON lines (see `app/src/links.js`):

| → engine | ← reply / event |
|---|---|
| `{"op":"hello"}` | `{"ok":true,"name","version","deviceId"}` |
| `{"op":"start","name":"iDrive","access":"pin"\|"open","video":{"socket","rect","aspect"},"carplay":{"keepSound":true,"width","height","fps"}}` | `{"ok":true,"name","port"}`; `carplay`: CarPlay-safe (no audio offered, at most that stream) |
| `{"op":"view","video":{"aspect","rect"}}` | for the next stream |
| `{"op":"stop"}`, `{"op":"status"}`, `{"op":"forget"}` | |
| | `{"ev":"client","name","model","deviceId"}`, `{"ev":"pin","pin":"1234"}`, `{"ev":"conn","open":1}` |
| | `{"ev":"mirror","state":"started"\|"paused"\|"resumed"\|"stopped","width","height","codec","reason"}` |

And to the video tool, `{"op":"view","aspect":"4:3"}` on `/run/ida-remoteplay-video/ctl.sock` changes the playing
stream's shape.

## Settings and logs

- App: `airplay.json` (the receiver's name, access, shape, on or off, `"carplay": "auto"|"on"|"off"`,
  `"carplayStream": "light"|"full"`) and `airplay.log`, in the first writable folder
  of the app's home, its working folder and the temp folder. The **Logs** screen shows the same lines, as does the
  head unit's log (`ARPL`). The name can be changed in `airplay.json` (`"name": "M2"`).
- Engine: `journalctl -u ida-airplay-engine`: each network it announces on, each phone, the PIN, the stream. Its
  identity (`id`, `airplay.pem`) and the phones that typed the PIN (`clients.txt`) are in `/var/opt/ida-airplay-engine/`.
- Video tool: see [Remote Play](../remoteplay/README.md#settings-and-logs).

**If the phone doesn't list "iDrive"** under Screen Mirroring:

- The app must be open on the car's screen, the car parked, and the receiver on. The Logs screen says
  `receiver on: "iDrive"` and `the phone finds the car ...` (through the car's Bonjour, or which networks).
- With wireless CarPlay on, the phone's Wi-Fi link to the car is CarPlay's. If "iDrive" still doesn't show, try the
  car on the phone's hotspot instead (CarPlay off for that phone, or over USB).
- `journalctl -u ida-airplay-engine` has each network it announces on (`mdns: on wlan0 (...)`) or the Bonjour daemon
  it registered with. If it's listed but won't connect, the head unit's firewall may be blocking it.

## Package layout

```
app/                       the app (source package, id ida_airplay, built on the head unit)
  src/ida_airplay.js       the app: the receiver on and off, the phone, the PIN, the shape, parked-only mirroring
  src/ui.js                the drawn screens: home (and the PIN), mirror, Wi-Fi, the password keyboard, logs
  src/links.js             the video tool's, the engine's and the Wi-Fi tool's sockets (Remote Play's JsonLink)
  src/frames.js            without GStreamer: the engine's decoded pictures
  src/gate.js              parked or not, from the speed (Remote Play's)
  src/gpu.js, ui_font.js, log_ring.js, someip_link.js
                           Seat Lights' (the same files; the test fails when they differ)
  tools/test_airplay.js    tests: the screens, the shapes, the links, the pictures, the package, the engine (its
                           component, both programs, the real x86_64 one answering the app, mDNS, /info and a stand-in
                           Bonjour daemon), and the Wi-Fi tool (its parsing, and status, scan and connect against a
                           stand-in head unit)
  tools/preview_ui.js      design/app_<screen>.html (home | pin | mirror | stretch | wifi | networks | wifipass | logs)
  tools/gen_package.js     the package tree
engine/                    the root tool (id ida-airplay-engine), GPL-3.0
  engine.c                 the engine: the socket, the receiver, the video out
  mdns_ifaces.c            finding the car: the head unit's Bonjour, else its own responder (every network, IPv4 and IPv6)
  soft_video.c             without GStreamer: the picture decoded (FFmpeg) and handed to the app
  build.sh                 builds bin/<arch>/ida-airplay-engine from upstream sources
  start.sh                 runs the one for this processor
  bin/x86_64, bin/aarch64  the built programs (static)
  LICENSE, licenses/       GPL-3.0; the linked libraries' licences
wifi/                      the root tool (id ida-airplay-wifi)
  wifi.js                  status, scan, connect, disconnect, on /run/ida-airplay-wifi/ctl.sock
  ida-wpactl.c, bin/<arch> a request to a wpa_supplicant / hostapd control socket, for head units without wpa_cli
                           (build_wpactl.sh)
```

Not affiliated with Apple. AirPlay, iPhone and iPad are Apple's trademarks, named here only to say what the app works
with. MIT licensed, except `engine/` (GPL-3.0).
