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

Planning. The documentation below is written; no code exists yet. See
[`docs/06-roadmap.md`](docs/06-roadmap.md) for the build order.

## Scope

Deliberately minimal. Local network only, single user, no authentication, no TLS, no OTA.
iOS first; Android later. This is a rewrite of an earlier project that grew past the point of
being fun to work on — the goal here is a working machine with the least code that does the job.

## Layout

```
docs/          the design — read 00-overview.md first
firmware/      ESP-IDF v6.0.2 project (C)
app/           Expo React Native app (TypeScript)
```

## Documentation

| Document | Contents |
| --- | --- |
| [`00-overview.md`](docs/00-overview.md) | System diagram, MVP scope, glossary |
| [`01-hardware.md`](docs/01-hardware.md) | Pin map, wiring, **mains safety**, machine parameters |
| [`02-firmware.md`](docs/02-firmware.md) | Task and core split, module boundaries, state machine |
| [`03-api.md`](docs/03-api.md) | REST + WebSocket contract — the seam between the two halves |
| [`04-app.md`](docs/04-app.md) | Screens, connection handling, iOS specifics |
| [`05-control.md`](docs/05-control.md) | PID, the swappable controller interface, temperature curves |
| [`06-roadmap.md`](docs/06-roadmap.md) | Milestones |

## Building

### Firmware

```sh
source /Users/vinicius/.espressif/tools/activate_idf_v6.0.2.sh
cd firmware
idf.py set-target esp32s3
idf.py build
idf.py -p /dev/cu.usbmodem* flash monitor
```

Requires ESP-IDF **v6.0.2**. The board is an ESP32-S3-N16R8 (16 MB flash, 8 MB octal PSRAM),
flashed over native USB.

To run without any peripherals wired up, enable the simulator:

```sh
idf.py menuconfig   # Philcoino → Simulate hardware
```

A bare dev board then serves the real API with a modelled boiler and scale.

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
