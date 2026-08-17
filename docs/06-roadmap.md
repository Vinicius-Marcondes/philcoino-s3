# 06 — Roadmap

Eight milestones. Each one ends with something that demonstrably works, so the project is never
in a state where nothing can be shown.

**M2 is the first genuinely useful machine.** **M5 is the MVP.** M7 is the "last thing", as
scoped.

---

## M0 — Skeleton and simulator ✅

Everything except the machine. **Firmware done**; the app half moves to its own pass.

Built and **verified on hardware**: 15/15 smoke tests, telemetry at exactly 10.0 Hz, NVS
persistence confirmed across a power cycle.

Three things the implementation taught us, now recorded in [02-firmware.md](02-firmware.md):

- **`hal` is a reserved component name** in ESP-IDF, and `hal_init` is a symbol inside the
  closed-source Wi-Fi blob `libpp.a`. Ours is `philcoino_hal` with `phal_*` functions.
- **`httpd_err_code_t` has no 409 or 503** — it only covers statuses the server generates while
  parsing. Those are set with `httpd_resp_set_status()` instead.
- **`max_open_sockets` is bounded by `CONFIG_LWIP_MAX_SOCKETS - 3`**; exceeding it makes
  `httpd_start()` reject the entire config. Crash-looped the board until the pool was raised.
- **The native USB port cannot reset the chip from the host** — DTR maps to GPIO0 internally,
  and macOS asserts it on CDC open, so every host reset lands in download mode. Console moved to
  UART0; flash and monitor over the bridge port. See [01-hardware.md](01-hardware.md).
- A **bang-bang placeholder** sits behind `temp_controller.h` so the vtable is exercised now;
  M2 changes one constructor call.

- [x] ESP-IDF project, `sdkconfig.defaults`, partition table, both cores' tasks spawned
- [x] Wi-Fi station, mDNS advertising `philcoino.local`
- [x] `GET /api/state`, `GET`/`PATCH /api/config`, NVS-backed config store
- [x] Remaining contract endpoints answering 501, so the API surface is visible
- [x] WebSocket telemetry pushing at 10 Hz via `httpd_queue_work`
- [x] `CONFIG_PHILCOINO_SIM` with a first-order boiler model and a fake scale
- [x] Host tests for config clamping and the boiler model
- [x] On-device verification
- [ ] Expo app: connection handling, host override, Live tab — **separate pass**

**Done when** a bare ESP32-S3 with nothing wired to it appears as `philcoino.local`,
`curl http://philcoino.local/api/state` returns JSON, and telemetry streams at 10 Hz.

This milestone is worth doing carefully. Everything after it is easier if the plumbing is
solid, and all of it can be built on a desk with no machine present.

---

## M1 — Thermocouples ✅

- [x] Dual MAX6675 shared-clock bit-bang driver, 250 ms sampling
- [x] Offsets applied at the point of reading; raw values exposed for calibration
- [x] `safety.c` with all sensor-derived interlocks (pulled forward from M2)
- [x] Host tests: word decoding and every interlock
- [ ] Settings tab — **app pass**

**Verified on hardware.** Both probes read room temperature and drift independently;
`tc_open_brew` latched on unplug, survived reconnection, and cleared on request; offset of 5 °C
moved `brew_c` by exactly −5.00 with raw unchanged; smoke test 14/14.

### Measured: the boiler's step response

Switching the machine on gave us M2's tuning data for free:

| t | brew | steam |
| --- | --- | --- |
| 0 s | 21.00 | 21.50 |
| 54 s | 21.75 | **36.00** |
| 72 s | 38.50 | 47.00 |
| peak | 38.50 | **65.75** |

The steam probe rose 14 °C before the brew probe moved at all, and brew peaked roughly 20 s
after steam had already begun falling. **That dead time is much larger than a textbook estimate**
and is the main constraint on derivative gain — the brew sensor, which is the controlled variable
in brew mode, is the slow one. Design against overshoot.

Sensor noise at rest is 2–3 LSBs (0.5–0.75 °C). At 4 Hz that reads as ±2 °C/s of phantom rate of
change. M1 ships unfiltered deliberately so this could be measured honestly; revisit as a
median-of-3 at M2, judged against a real loop rather than added blind.

---

## M2 — Heat, PID and safety

The first milestone that makes coffee possible.

- `heater_ssr` slow-PWM driver, 1 s window
- `temp_controller` interface plus the PID implementation
- Host tests for the PID against a first-order-plus-dead-time plant
- **Every interlock in the safety table**, with the fault path actively re-asserting outputs
- Step-response measurement and gain tuning on the real boiler

**Done when** the boiler holds the brew setpoint without overshoot from cold, and every
interlock has been triggered *on purpose* and observed to cut the heater.

> Do not move past this milestone until the interlocks have been tested deliberately. This is
> the point where the project can start a fire, and testing safety code by waiting for it to be
> needed is not testing it.

---

## M3 — Pump ✅ (firmware)

- [x] `ac_dimmer` PSM driver, ZC ISR in IRAM
- [x] Pump deadman — the M2 heater hazard in a different costume
- [x] `zc_lost` interlock on a periodic timer, independent of both core-0 tasks
- [x] 90 % cap enforced inside the driver
- [x] `POST /api/pump`
- [ ] `pump_min_pct` — **deferred to M4**, where the scale can weigh flow per level
- [ ] App control — **app pass**

### Measured ZC signal

120 pulses/s, gap 8335 µs [8330–8343], ~480 µs wide, push-pull output. Exactly one per mains
half-cycle at 60 Hz.

The first probe read **zero edges**, and the cause was not wiring: the dimmer's mains sense sits
downstream of the pump switch, which was off. Worth remembering before chasing a fault.

### Verified on hardware

Clamping exact (100→90, 10→50, 0→0, 60→60). Pump moves ~7 ml/s. `zc_lost` latched when the
pump switch was cut mid-run — functionally the same as pulling the ZC wire, since both remove
the dimmer's mains sense — and the driver forced the gate low before the fault was even
reported.

> **Pump tests must be single short pulses, not ramps.** An automated 7-step ramp holding each
> level 6 s put 350 ml through the machine before it could be stopped, and had to be killed at
> the pump switch. At ~7 ml/s an unattended sequence empties a tank quickly.
> `scripts/pump-step.ts` runs one level, capped at 8 s, and stops the pump on Ctrl-C.

---

## M4 — Scale ✅ (firmware)

- [x] `hx711` driver, critical-section read, **on core 1** so it cannot delay the ZC ISR
- [x] Median-of-3 filter — deliberately light, see below
- [x] Tare and two-point calibration, both persisted in NVS
- [x] `pump_min_pct` confirmed usable at 50 %
- [ ] Scale tab — **app pass**

### Measured

| | |
| --- | --- |
| Sample rate | **11 conv/s** — confirms 10 SPS, not the 80 the docs assumed |
| Scale factor | 663.972 counts/g |
| **Reproducibility across a physical move** | **0.07 %** (664.465 → 663.972) |
| Noise band | 0.22 g |
| Return to zero after removing the mass | +0.28 g |
| Calibration survives power cycle | yes |
| Flow at 50 % pump | **2.30 g/s** |
| Flow at 90 % pump | **4.64 g/s** (~12 % above linear) |
| Stop precision at target | 0.61 g late |
| **Drip after stop** | **+4.04 g** — free flow, no puck |

The reproducibility figure is the strongest evidence here. Two independent calibrations, with
the cell repositioned and its cables rerouted in between, agreed to better than a tenth of a
percent. Reading back the mass you calibrated *against* only proves the arithmetic round-trips.

**`pump_min_pct` = 50 is confirmed usable, not proven minimal.** 50 % delivers 2.30 g/s, which
is ample; we chose not to probe below it. If a gentler preinfusion is ever wanted, the floor can
be lowered and re-measured.

**The load cell is mechanically isolated** — it sits on a support around the drip tray without
touching the machine, so pump vibration does not couple into the reading. Worth preserving.

---

## M5 — Shots — **the MVP**

- `shot` module: preinfusion, then extraction
- Brew-by-time
- Brew-by-weight with the `stop_lead_g` predictive stop
- Measure the actual drip mass and set the lead
- Start/Stop in the app, shot timer, live weight and flow
- **Pump-power feed-forward on the heater** — with 850 W into ~100 ml, a shot is a large
  thermal disturbance and feedback alone reacts too late. Tune `k_ff` against real shots.

**Done when** a real shot stops on target weight within a gram or so, repeatably, and boiler
temperature holds through the extraction instead of sagging.

At this point the machine does everything that was asked of it.

---

## M6 — Steam mode

- Mode switch retargets the PID to the top sensor and the steam setpoint
- `reset()` on mode change so brew integral state does not carry over
- Steam ceiling on the bottom sensor stays armed
- `steam_forgotten` interlock
- Mode control in the app

**Done when** switching to steam heats to the steam setpoint, switching back settles at brew
temperature without overshoot, and leaving steam on for ten minutes latches a fault.

---

## M7 — Temperature curves

The last thing, as scoped.

- Piecewise-linear profile representation, stored in NVS
- A profile-following `temp_controller` implementation
- Swap it in by changing which constructor `machine.c` calls
- Profile editing in the app
- Decide time-indexed versus weight-indexed against real shots

**Done when** a declining brew profile is followed over the course of a shot and the change
touched exactly one firmware file plus the app.

If the vtable was designed correctly at M2, this milestone is small. If it turns out not to be,
that is worth knowing — and the fix belongs in `temp_controller.h`, not in a special case
inside `machine.c`.

---

## Deliberately not on this roadmap

OTA, authentication, TLS, shot history, cloud sync, an Android build, pressure sensing, flow
sensing, a group-head thermocouple, profile sharing.

Several of these are good ideas. None of them are needed to pull good coffee, and the previous
version of this project demonstrated what happens when they get added before the machine works
properly.

Android is the most likely first addition once the machine is in daily use — the app has no
iOS-specific logic beyond the Info.plist keys and the `.local` resolution behaviour, both of
which need checking rather than rewriting.
