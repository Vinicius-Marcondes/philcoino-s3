# Philcoino-S3

An ESP32-S3 controller for an espresso machine, with an iOS app over the local network.

One boiler, one heating element, two thermocouples, a vibratory pump on a triac dimmer, and a
load cell under the cup. The firmware runs the machine on one CPU core and serves an HTTP +
WebSocket API on the other. The app sets temperatures, drives the pump, and stops the shot on
time or on weight.

> ⚠️ **This project switches mains voltage into a water-filled metal vessel.**
> Read [`docs/01-hardware.md`](docs/01-hardware.md) before wiring anything. The machine's
> original thermal fuse and mechanical over-temperature thermostat **must stay in circuit**.
> No firmware interlock replaces them.

## Status

**M0 complete** — skeleton, simulator, and the full API surface. Builds clean for esp32s3 and
host tests pass; on-device verification is pending a board.

The machine layer runs against a simulated boiler, so a bare ESP32-S3 with nothing wired to it
serves the real API. No peripheral is driven yet — that starts at M1. See
[`docs/06-roadmap.md`](docs/06-roadmap.md).

## Scope

Deliberately minimal. Local network only, single user, no authentication, no TLS, no OTA.
iOS first, plus a browser UI served by the machine itself; Android later. This is a rewrite of an earlier project that grew past the point of
being fun to work on — the goal here is a working machine with the least code that does the job.

## Layout

```
pc             build / flash / run — start here, or `./pc help`
docs/          the design — read 00-overview.md first
firmware/      ESP-IDF v6.0.2 project (C)
app/           Expo React Native app (TypeScript) — iOS and the web UI
scripts/       bench harnesses, smoke tests, web build
```

The web UI is not a separate front-end: it is `app/` built for `react-native-web` and served
from the machine's own flash, so the browser and the phone render the same source.

## Documentation

| Document | Contents |
| --- | --- |
| [`00-overview.md`](docs/00-overview.md) | System diagram, MVP scope, glossary |
| [`01-hardware.md`](docs/01-hardware.md) | Pin map, wiring, **mains safety**, machine parameters |
| [`02-firmware.md`](docs/02-firmware.md) | Task and core split, module boundaries, state machine |
| [`03-api.md`](docs/03-api.md) | REST + WebSocket contract — the seam between the two halves |
| [`04-app.md`](docs/04-app.md) | Screens, connection handling, iOS specifics, the web UI |
| [`05-control.md`](docs/05-control.md) | PID, the swappable controller interface, temperature curves |
| [`06-roadmap.md`](docs/06-roadmap.md) | Milestones |

## Building

### Firmware

One command builds the web UI and the firmware and flashes both:

```sh
./pc deploy          # or: make deploy
./pc help            # every other command
```

`./pc` handles sourcing the ESP-IDF environment and finding the serial port. A `Makefile`
forwards to it, so `make deploy` and tab completion work too.

| | |
| --- | --- |
| `./pc deploy` | compile web + firmware, flash both |
| `./pc deploy --web-only` | reflash just the UI, ~10 s, no firmware write |
| `./pc dev` | Expo dev server for the web UI — hot reload, no flashing |
| `./pc build` | compile both, no flashing |
| `./pc ota` | build and push over Wi-Fi — no cable |
| `./pc monitor` | serial monitor |
| `./pc test` / `./pc check` | host tests / app typecheck |

Then the machine is at `http://philcoino-s3.local/` in a browser, and `/api/state` for the
JSON.

**Compiling React and flashing are separate steps, in that order.** `./pc firmware` packs
whatever is already in `firmware/web/` into the SPIFFS image — it does not run Expo. After
changing anything in `app/src`, use `./pc deploy` or `./pc build`, not `./pc firmware` alone.

Once a board has been flashed once, `./pc ota` pushes over Wi-Fi instead — firmware **and** the
web UI, no cable. It needs the machine **idle**. By default it always sends the firmware and
sends the UI only if it has changed, so a one-line C tweak does not drag 2 MB of unchanged
SPIFFS along with it; `--app-only` and `--web-only` narrow it.

The two halves behave differently and it is worth knowing which you are doing. The firmware
lands in the spare app slot and takes effect on a reboot, and a push that fails to boot is
rolled back by the bootloader. The UI overwrites the only copy there is and needs no reboot, but
has nothing to fall back to — a failed web push leaves the UI answering 503 until you push
again. Neither can hurt the machine. See [03-api](docs/03-api.md).

Flash over the board's **UART bridge** port; the native USB port cannot auto-reset. A board
being set up for the first time needs the target selected once:

```sh
./pc idf set-target esp32s3
```

`./pc idf <args...>` forwards anything to `idf.py` inside the IDF environment, for the commands
that are not wrapped — `erase-flash`, `partition-table`, `reconfigure`, and so on.

<details>
<summary>Doing it by hand, without <code>./pc</code></summary>

```sh
./scripts/build-web.sh
source /Users/vinicius/.espressif/tools/activate_idf_v6.0.2.sh
cd firmware
idf.py set-target esp32s3
idf.py build
idf.py -p /dev/cu.usbmodem* flash monitor
```
</details>

Requires ESP-IDF **v6.0.2**. The board is an ESP32-S3-N16R8 (16 MB flash, 8 MB octal PSRAM),
flashed over native USB.

Wi-Fi credentials and the simulator flag live in menuconfig, under **Philcoino**:

```sh
idf.py menuconfig
```

They are written to `sdkconfig`, which is gitignored — no credentials reach the repo.

The simulator (`CONFIG_PHILCOINO_SIM`) defaults to **on**, so a bare dev board serves the real
API with a modelled boiler and scale.

### Tests

```sh
cd firmware/host-tests
cmake -B build && cmake --build build && ctest --test-dir build --output-on-failure
```

Native, no hardware, no ESP-IDF. Covers the config clamping rules and the boiler model.

### On-device checks

```sh
./scripts/smoke-test.sh              # every endpoint, clamping, and heating
bun scripts/ws-probe.ts              # 10 Hz telemetry + contract check
```

Both take an optional hostname if `philcoino-s3.local` does not resolve.

### App

```sh
cd app
bun install
bunx expo run:ios --device
```

Requires a development build — not Expo Go. A free Apple ID works; the provisioning profile
expires every 7 days and re-signs on the next `run:ios`.

## Conventions

- Documentation is a flat, numbered set under `docs/`. No PRDs, no tracker.
- `docs/03-api.md` is the single source of truth for the wire format. It is hand-synced to one
  TypeScript types file in the app and one C serialiser in the firmware. When you change one,
  change all three in the same commit.

## Attribution

The pressure-controlled pump (M8) is **ported from
[Gaggiuino](https://github.com/Zer0-bit/gaggiuino)** — its flow model and control law, not a
reimplementation. Gaggiuino is licensed **CC BY-NC 4.0**: attribution required, non-commercial
use only. The ported files are `firmware/components/machine/pump_pressure.{c,h}` and they
carry the same notice.

The steam water fill (M12) is ported from the same project — their **DreamSteam**, in
`src/functional/just_do_coffee.cpp`. `firmware/components/machine/steam_fill.{c,h}` carry the
notice too, and record the four places this machine forced a change.

The one-dimensional Kalman filter it depends on is a port of
[SimpleKalmanFilter](https://github.com/denyssene/SimpleKalmanFilter) (MIT).
