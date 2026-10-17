# 00 — Overview

## What this is

A retrofit controller for a single-boiler espresso machine. An ESP32-S3 reads two thermocouples
and a load cell, drives the heating element through a solid-state relay and the pump through a
triac dimmer, and exposes the whole thing over the local Wi-Fi — to any browser on the network,
via a web UI the firmware serves from its own flash.

## What it does

- Hold a **brew temperature** and a separate **steam temperature** on the same boiler
- Control **pump power** before and during extraction, capped at 90 %
- **Extract by weight** — stop when the cup reaches a target. Brew-by-time was dropped on
  purpose; time survives only as a safety abort (see [05-control](05-control.md#stopping-by-weight))
- Build browser-stored **recipes** with pressure/flow steps, ramps, JSON files and journal storage
- **Calibrate the scale** and **offset each temperature sensor**
- Stream live telemetry to every connected client at 10 Hz
- Serve its **own web UI**, so a browser is the only client and nothing has to be installed
- **Update over Wi-Fi** — one serial flash per board, then `./pc ota` pushes the firmware and
  the web UI with no cable; a firmware image that does not boot is rolled back. See
  [06-roadmap](06-roadmap.md#m10--ota-) M10.

Later, once the machine works: shape the brew temperature over the course of a shot.

## What it deliberately does not do

No authentication, no TLS, no cloud, no user accounts, no shot history, no Android build. One
machine, one person, one Wi-Fi network. Every one of these is a thing the previous version of
this project grew and then had to carry.

OTA used to be on this list. It came off at M10, once the machine was in daily use and carrying
it to the bench for a cable had become the tax on every small fix — it works, and after the
first flash the cable is only for recovery.

> **"No shot history" means the MACHINE keeps none**, and that qualifier is now load-bearing.
> `journal/` is a separate stack on a separate host that reads the CSVs the operator downloads —
> see [07-journal](07-journal.md). The machine still stores nothing, offers no list, and cannot be
> asked for a shot it has already pulled. It does not know that project exists.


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
        │   │ heater   10 ms   │            │ scale     20 ms  │          │
        │   │  (1 s window)    │            └──────────────────┘          │
        │   │ pump     10 ms   │  commands           ▲                    │
        │   │ ZC ISR  120 Hz   │ ◄───────────────────┘                    │
        │   └──────────────────┘   (queue)                                │
        └─────────────────────────────────────────────────────────────────┘
             │        │        │        │
       ┌─────┴──┐ ┌───┴───┐ ┌──┴───┐ ┌──┴────┐
       │ 2×     │ │ HX711 │ │ SSR  │ │ triac │
       │MAX6675 │ │ scale │ │heater│ │ pump  │
       └────────┘ └───────┘ └──────┘ └───────┘
                                                   ┌──────────────┐
                        philcoino-s3.local         │   browser    │
                        HTTP + WebSocket  ◄────────┤ served from  │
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
| Temperature controller behind a **C vtable** | PID today, a curve-following implementation later, without touching the API or the client. |
| Both thermocouples **bit-banged on one shared clock** | ESP-IDF binds one MISO per SPI bus, and two SPI hosts cannot both drive the clock pad. Bit-banging reads both in a single pass. |
| App talks **straight to the ESP32** | No intermediate server. Nothing to keep running, nothing to drift. |
| The web UI is the **only** UI — a React SPA, no native app | Reversed from the original decision, which shared one React Native source between iOS and the browser. An iOS development build re-signs every seven days on a free Apple ID, which is untenable for a control panel; the browser client is served by the machine and needs no signing. The "don't maintain 28 config fields twice" argument that justified sharing died with the second target. See [04-app](04-app.md). |
| Web assets live in a **separate SPIFFS partition**, not the app binary | The bundler emits content-hashed names an `EMBED_FILES` list cannot track, and it kept the app partition's headroom free for the OTA layout M10 went on to use. |
| Simulator lives **in the firmware**, not in the client | A build flag fakes the sensors, so a bare board serves the real API. One implementation, not two. |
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
| **Web UI** | The browser client — the only client. A React SPA built from `app/src` by Vite and served out of the `web` SPIFFS partition |

## Reading order

New to the project: this document, then [01-hardware](01-hardware.md) for what is physically
wired, then [02-firmware](02-firmware.md) for how the code is arranged.

Working on the client: [03-api](03-api.md) then [04-app](04-app.md) — the API doc is the
contract, and `app/src/api/types.ts` is hand-synced to it.

Building or flashing anything: `./pc help` at the repo root.

Building one from scratch: the install guide on the project site, `site/guide/` (Portuguese)
and `site/en/guide/` (English) in this repo,
and published from it to GitHub Pages. It walks the hardware and flashing sections of these
docs in order and links back to them; where it and a doc disagree, the doc is right.

Working on control behaviour: [05-control](05-control.md).

Working on the shot journal — the separate analysis stack in `journal/`, which is not part of
the machine and must never talk to it: [07-journal](07-journal.md).

Deciding what to build next: [06-roadmap](06-roadmap.md).

Cutting a release, or working out which build a machine is running:
[08-releases](08-releases.md).

Branching, commit messages and pull requests: [09-git](09-git.md).

Recipe editing, execution, file exchange and journal storage: [10-recipes](10-recipes.md).
