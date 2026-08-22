# 00 — Overview

## What this is

A retrofit controller for a single-boiler espresso machine. An ESP32-S3 reads two thermocouples
and a load cell, drives the heating element through a solid-state relay and the pump through a
triac dimmer, and exposes the whole thing over the local Wi-Fi — to an iOS app, and to any
browser on the network via a web UI the firmware serves from its own flash.

## What it does

- Hold a **brew temperature** and a separate **steam temperature** on the same boiler
- Control **pump power** before and during extraction, capped at 90 %
- **Extract by weight** — stop when the cup reaches a target
- **Extract by time** — stop after a target duration
- **Calibrate the scale** and **offset each temperature sensor**
- Stream live telemetry to every connected client at 10 Hz
- Serve its **own web UI**, so a browser is a first-class client and no app install is needed

Later, once the machine works: shape the brew temperature over the course of a shot.

## What it deliberately does not do

No authentication, no TLS, no OTA, no cloud, no user accounts, no shot history, no Android
build. One machine, one person, one Wi-Fi network. Every one of these is a thing the previous
version of this project grew and then had to carry.

## System shape

```
        ┌─────────────────────── ESP32-S3 (N16R8) ───────────────────────┐
        │                                                                 │
        │   CORE 0 — real time              CORE 1 — networking           │
        │   ┌──────────────────┐            ┌──────────────────┐          │
        │   │ ctrl    250 ms   │            │ httpd            │          │
        │   │  read sensors    │  snapshot  │  REST handlers   │          │
        │   │  tick controller │ ─────────► │  web UI files    │          │
        │   │  set duty        │            │ telemetry 100 ms │ ───────► │ WebSocket
        │   ├──────────────────┤            │  push WS frames  │          │
        │   │ heater   20 ms   │            └──────────────────┘          │
        │   │ scale    12 ms   │  commands           ▲                    │
        │   │ ZC ISR  120 Hz   │ ◄───────────────────┘                    │
        │   └──────────────────┘   (queue)                                │
        └─────────────────────────────────────────────────────────────────┘
             │        │        │        │
       ┌─────┴──┐ ┌───┴───┐ ┌──┴───┐ ┌──┴────┐
       │ 2×     │ │ HX711 │ │ SSR  │ │ triac │
       │MAX6675 │ │ scale │ │heater│ │ pump  │
       └────────┘ └───────┘ └──────┘ └───────┘
                                                    ┌──────────────┐
                                            ┌───────┤  iOS app     │
                        philcoino-s3.local  │       └──────────────┘
                        HTTP + WebSocket  ◄─┤       ┌──────────────┐
                                            └───────┤   browser    │
                                                    │ served from  │
                                                    │  own flash   │
                                                    └──────────────┘
```

The control core owns all machine state. The networking core reads a guarded snapshot of it and
posts commands back through a queue. **No networking task ever touches an actuator directly.**

## Key decisions

| Decision | Rationale |
| --- | --- |
| One heater, mode-switched between brew and steam | There is one heating element. Brew targets the bottom sensor, steam the top. |
| Pump driven by **PSM cycle-skipping**, not phase-angle | A vibratory pump buzzes when you chop its waveform. Whole-cycle skipping is gentler and makes power exactly linear. See [05-control](05-control.md). |
| Temperature controller behind a **C vtable** | PID today, a curve-following implementation later, without touching the API or the app. |
| Both thermocouples **bit-banged on one shared clock** | ESP-IDF binds one MISO per SPI bus, and two SPI hosts cannot both drive the clock pad. Bit-banging reads both in a single pass. |
| App talks **straight to the ESP32** | No intermediate server. Nothing to keep running, nothing to drift. |
| The web UI is **the same source as the app**, via react-native-web | One set of screens, two render targets. A hand-written second UI would mean maintaining `settings.tsx`'s 28 config fields twice. See [04-app](04-app.md). |
| Web assets live in a **separate SPIFFS partition**, not the app binary | The bundler emits content-hashed names an `EMBED_FILES` list cannot track, and it kept the app partition's headroom free for the OTA layout M10 went on to use. |
| Simulator lives **in the firmware**, not a separate app | A build flag fakes the sensors, so a bare board serves the real API. One implementation, not two. |
| Documentation is a **flat numbered set** | Small project, solo developer. No PRD ceremony. |

## Glossary

| Term | Meaning |
| --- | --- |
| **Brew sensor** | The MAX6675 on the *bottom* of the boiler, used as the brew-water reference |
| **Steam sensor** | The MAX6675 on the *top*, near the heating element and steam valve |
| **Duty** | Heater output as a fraction 0.0–1.0, realised as a 1 s time-proportional window |
| **PSM** | Pulse-Skip Modulation — conducting or skipping whole mains cycles |
| **ZC** | Zero cross — the mains voltage crossing 0 V, 120 times/second at 60 Hz |
| **Full cycle** | 16.7 ms at 60 Hz. The quantum of pump control, because the ULKA's internal diode means one stroke per full cycle. |
| **Stroke** | One pump plunger cycle. 60/s at full power, 30/s at the 50 % minimum. |
| **Shot** | One extraction, ended by time, by weight, or by hand |
| **Offset** | A fixed per-sensor correction, subtracted at the point of reading |
| **Fault** | A latched safety condition. Heater and pump off until explicitly cleared. |
| **SIM** | The `CONFIG_PHILCOINO_SIM` build, which fakes all peripherals |
| **Web UI** | The browser client, built from `app/src` through react-native-web and served out of the `web` SPIFFS partition |

## Reading order

New to the project: this document, then [01-hardware](01-hardware.md) for what is physically
wired, then [02-firmware](02-firmware.md) for how the code is arranged.

Working on the app or the web UI: [03-api](03-api.md) then [04-app](04-app.md) — they are the
same codebase.

Building or flashing anything: `./pc help` at the repo root.

Working on control behaviour: [05-control](05-control.md).

Deciding what to build next: [06-roadmap](06-roadmap.md).
