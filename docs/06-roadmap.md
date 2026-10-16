# 06 — Roadmap

Eight milestones, plus two added after the fact once the hardware made them worth doing (M8
pressure, M9 web UI). Each one ends with something that demonstrably works, so the project is
never in a state where nothing can be shown.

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
- [x] Wi-Fi station, mDNS advertising `philcoino-s3.local`
- [x] `GET /api/state`, `GET`/`PATCH /api/config`, NVS-backed config store
- [x] Remaining contract endpoints answering 501, so the API surface is visible
- [x] WebSocket telemetry pushing at 10 Hz via `httpd_queue_work`
- [x] `CONFIG_PHILCOINO_SIM` with a first-order boiler model and a fake scale
- [x] Host tests for config clamping and the boiler model
- [x] On-device verification
- [x] Client: connection handling, host override, Live tab (Expo at the time; a web SPA since —
      see M13)

**Done when** a bare ESP32-S3 with nothing wired to it appears as `philcoino-s3.local`,
`curl http://philcoino-s3.local/api/state` returns JSON, and telemetry streams at 10 Hz.

> Originally `philcoino`. Something else on the network answered to that name, so the device
> silently renamed itself to `philcoino-2.local` and was unreachable under the name every client
> had been told to use. Found only when the app could not connect. See docs/03-api.md.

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
| **Drip after stop, free flow** | **+4.04 g** — no puck |
| Drip after stop, free flow at 4.34 g/s | **+3.65 g** (M5) — corroborates the above, and the flow dependence |
| Drip after stop, with a puck | ~2 g — operator figure, still not logged |
| Weight-stop latency | **0.82 g** past the cut point, one 250 ms tick |

The reproducibility figure is the strongest evidence here. Two independent calibrations, with
the cell repositioned and its cables rerouted in between, agreed to better than a tenth of a
percent. Reading back the mass you calibrated *against* only proves the arithmetic round-trips.

**`pump_min_pct` = 50 is confirmed usable, not proven minimal.** 50 % delivers 2.30 g/s, which
is ample; we chose not to probe below it. If a gentler preinfusion is ever wanted, the floor can
be lowered and re-measured.

**The load cell is mechanically isolated** — it sits on a support around the drip tray without
touching the machine, so pump vibration does not couple into the reading. Worth preserving.

---

## M5 — Shots — **the MVP** (firmware written, hardware pending)

**Stopping is by weight only.** Brew-by-time was dropped deliberately: a shot is defined by what
lands in the cup, not by how long the pump ran.

- [x] `shot.{c,h}` — pure phase machine, preinfusion → extraction → stop, host-tested
- [x] Brew-by-weight stopping at `target - stop_lead_g`
- [x] `stop_lead_g` **defaults to 2.0 g** — the with-a-puck figure, configurable over the API.
      Free flow drips 4.04 g; a puck roughly halves it, and a puck is how the machine runs.
- [x] `POST /api/shot/start` and `/stop` implemented; the `shot.*` telemetry fields populated
- [x] Shot-local zero rather than an NVS-writing tare, so no flash write per shot
- [x] **60 s hard abort**, a **no-progress abort** (the one that matters), and a narrow 5 s
      frozen-reading check
- [x] **Plausibility limit on weight** — 12 g/s, ~2.6x measured maximum flow — so a knock
      cannot hand a shot a finished verdict
- [x] Both aborts verified on hardware: mid-extraction detach (15.7 s) and already-detached
      (30.3 s), against a 60 s ceiling
- [x] Off-temperature warns but does not block
- [x] **A shot that ends on target** — 30 g requested, cut at 28.82 g against a 28.00 g cut
      point (0.82 g latency, one control tick), settled 32.47 g, `disturbed` false,
      `delivered` and `net` in agreement throughout
- [ ] Reconfirm `stop_lead_g` from a COFFEE shot — every measurement so far is free flow
- [ ] Reconfirm `stop_lead_g` from a logged coffee shot; 2 g is an operator recollection
- [x] Start/Stop in the app, shot timer, live weight and flow — **app pass**. The timer is
      three numbers (pre-infusion / extraction / total), firmware-driven and frozen at the
      ending. Charts are still deliberately out — see `docs/04-app.md`.
- [ ] **Tune `pid_kff` against real shots.** With 850 W into ~100 ml a shot is a large thermal
      disturbance and feedback alone reacts too late. The term exists and is seeded at 0.60;
      nobody has yet watched a real extraction to see whether that is right.

### Why time survives as an abort

Dropping brew-by-time removed a stop *mode*, not the need for a time *limit*. Weight is now the
only stop condition, so a scale that stops reporting would leave the pump running until the tank
empties. At 4.64 g/s, 60 s is ~275 ml — unpleasant, bounded.

The 60 s ceiling alone is not enough, though. A frozen sensor reads a plausible value forever, so
the target is simply never reached and the machine pumps for a full minute before noticing. The
liveness check catches that in 5 s, and it tests **exact equality** rather than a threshold: a
live load cell jitters in its low bits every single sample, so bit-identical readings mean
nothing is arriving. The 0.22 g noise band that makes weighing annoying makes this trivial.

That is the M2 lesson again — a supervisor that only watches the happy path is not a supervisor.

**Done when** a real shot stops on target weight within a gram or so, repeatably, every abort
path has been triggered deliberately, and boiler temperature holds through the extraction
instead of sagging.

At this point the machine does everything that was asked of it.

---

## M6 — Steam mode

**All four original bullets were already implemented before this milestone started** — probe
retargeting, `reset()` on mode change, the mode-aware bottom-probe ceiling, and
`steam_forgotten` (reachable, 10 min, two host tests). The real work was two defects that would
have made steam mode fault on essentially every session, plus the tuning nobody had done.

### The two defects

- [x] **Leaving steam always faulted.** Switching back to brew re-armed the 100 °C ceiling
      against a boiler at 110–120 °C, latching `overtemp_brew` on the first tick. There was no
      path out of steam that did not go through a fault — including just switching off. Fixed by
      keying the relaxed ceiling to the **boiler** rather than the mode: it holds until the
      boiler is back under 95 °C.
- [x] **The bottom-probe ceiling equalled the steam setpoint**, both 130 °C, and the probes
      converge as the boiler soaks. Raised to 140 °C — one vessel, one hazard — and given a
      proportional throttle so it eases instead of latching.

The third instance of the same shape: **a limit sitting where the controller is trying to
operate.** M2 found it in brew mode, and we hit it again at 135-vs-140 during M5.

- [x] Symmetric override selector: each mode throttles the probe it is *not* controlling
- [x] `safety_input_t.steam_mode` split into `boiler_hot` (ceiling) and `steam_mode` (dwell), so
      cooling down gets the relaxed ceiling without advancing the forgotten-steam clock
- [x] `POST /api/cooldown` — bounded flush, explicitly requested, never automatic
- [x] Pump zeroed on **every** mode change; it used to survive brew → steam
- [x] Characterised on hardware at 105, 115 and 130 °C
- [x] Steam-specific PID gains — **only `kd` differs, and it is DOUBLE the brew value**
- [x] Config migration, so adding fields no longer wipes calibration
- [x] `/api/cooldown` verified on hardware
- [x] Boot with a hot boiler no longer faults
  - **It came back, and it could not be cleared.** The latch was seeded from tick one, and
    `8490077` later established that tick one is often a clean 0.00 °C. The seed missed, tick two
    read the real temperature against the 100 °C ceiling, and the fault latched. A clear did not
    re-seed, so it re-latched 500 ms later, forever. The seed now waits for the first plausible
    reading, and re-arms on clearing any fault that latched with the heater off — never one that
    latched while heating, which keeps the 100 °C ceiling. **Not yet re-run on hardware.**
- [x] Cooldown stops on a **prediction** (`brew_c + rate × cooldown_lead_s`), not at
      `setpoint + 3 °C`, and hands over to brew mode when started from brew or steam — see [05-control](05-control.md#cooldown)
- [ ] **Tune `cooldown_lead_s` on hardware** from the logged `cooldown coast` line; 10 s is an
      estimate
- [ ] **A COLD steam start** — deferred; every run so far started at 85–94 °C
- [ ] Mode control in the app — **app pass**

### Measured

| Setpoint | Overshoot | Peak | Steady hold |
| --- | --- | --- | --- |
| 105 °C | +1.50 | 106.50 | 3.25 pk-pk |
| 115 °C | +3.25 | 118.25 | 5.25 pk-pk |
| 130 °C, brew gains `kd` 0.40 | +6.25 | 136.25 | 2.75 pk-pk |
| 130 °C, `kd` 0.10 | **faulted** | 140.25 | — |
| **130 °C, `kd` 0.80 (shipped)** | **+3.75** | **133.75** | 4.75 pk-pk |

**Steam overshoot is stored-energy coast, not controller aggression.** The heater cut correctly
at 117 °C and the boiler still climbed 19 °C with the element off. The only lever is cutting
earlier, which is what derivative action does — so `kd` goes UP for steam, not down.

Two predictions were wrong before measurement settled it: lowering the gains (which latched
`overtemp_steam`), and the host model's ranking (which is backwards for steam, because its
steam probe falls when duty is cut and so has no coast). See SIDE-NOTES.

### Commissioning is capped at 115 °C

Steam mode controls on the fast element-side probe using gains detuned for the slow one, so it is
effectively untuned — and this project's thermal predictions have been wrong by as much as 15 °C.
No characterisation run commands above 115 °C, and the runs are armed with
`SAFETY_LIMITS_STEAM_COMMISSION` (125 °C) rather than merely intended to stay low. Commanding a
setpoint is a request; a fault is a guarantee.

**Done when** a steam session heats, holds, and returns to brew without a single fault, and every
abort path has been triggered deliberately. Reaching 130 °C is **not** required — if the
measurement says the setpoint should be lower, a lower setpoint is the correct outcome.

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

## M8 — Pressure

Added after the fact, not part of the original eight. A 5 V G1/4 transducer turned up, so the
pump can stop being open loop: hold a target pressure through the shot instead of guessing a
percentage. The control law **follows Gaggiuino's** rather than being invented here — it is a
model-based feed-forward over an empirical ULKA flow curve, not a PID. See
[05-control](05-control.md).

- [x] **Step 0** — bench probe on a spare DevKit v1, `scripts/bench/pressure_probe/`. Prove the
      sensor and the divider on a board nobody minds losing before either meets the S3.
- [x] **Step 1** — ADC1 driver, calibration in config, `pressure_bar`/`pressure_mv` in
      telemetry. No control change. Also fixed a **pre-existing sim-build link failure**: M3 and
      M4 added calls to `phal.h` without updating `hal_sim.c`, and nothing caught it because
      `sdkconfig` here has `CONFIG_PHILCOINO_SIM` off.
- [x] **Step 2** — flow model and `getPumpPct` ported, host-tested against Gaggiuino's own
      expected values, plus a check that the de-singularised expansion equals their original
- [x] **Step 3** — `pump_task` at 100 Hz, the exact analogue of `heater_task`. It is now the
      sole caller of `phal_pump_set_pct()`.
- [x] **Step 4** — overpressure taper in the pump task, sustained-overpressure interlock in
      `safety.c`. Writing it surfaced a real bug: `safety_reset()` enumerates every field and
      the two new ones were missed, leaving `over_running` as stack garbage — a spurious fault
      on boot. Caught by the tests, fixed.
- [x] **Step 5** — loop closed, and **off by default**. Both targets ship at 0 so a machine
      gaining this firmware keeps pulling the shots it pulled before.
- [x] **Step 6** — pressure bar on Live, target + calibration cards in Settings

**Not yet done, and required before the loop can be trusted:** measure `pump_flow_at_zero` for
this pump, and set `SAFETY_MAX_PRESSURE_BAR` from the measured blind-basket peak.

- [x] **Step 7** — `pump_flow_at_zero` has a ROUTE. The calibration window
      (`/api/pump/cal/start` and `/stop`, and the *Flow calibration* card) measures a span of
      time and reports the flow-per-stroke that would have made the model agree with the scale.
      The number itself is still Gaggiuino's until someone runs it.

      Writing it surfaced that the procedure this milestone assumed **cannot be performed**:
      the shower's ~5 bar spring means there is no free-flow state to measure, which is now in
      [01-hardware](01-hardware.md#the-shower-carries-a-5-bar-spring--there-is-no-free-flow-state).
      The fit is taken at ~7 bar through the bare group instead — where the machine actually
      works — and it is exact at any pressure because flow-per-click is affine in the parameter.
      See [05-control](05-control.md#calibrating-the-flow-model).

`pressure_scale_mv_bar` is **done** — the divider, supply and ADC were measured end to end on
2026-08-24 and came out nominal; see [01-hardware](01-hardware.md#measured-on-this-machine--2026-08-24).
The useful result is negative: the electrical path is clean, so the ~1 bar this transducer reads
above the group gauge is physical rather than a calibration error.

The blind-basket peak has no route yet — **this machine has no solenoid valve**, so the pump
cannot be run against a blind basket the way the note above assumes. `SAFETY_MAX_PRESSURE_BAR`
stays at its conservative 12 until someone finds another way to establish the real ceiling.

**Done when** a shot holds its target pressure without hunting, and pulling the transducer's
plug mid-shot drops cleanly back to open-loop rather than faulting.

> The pump is quantised to whole mains cycles and `pump_min_pct` is 50, so the low end of
> Gaggiuino's controller cannot be reproduced exactly. Whether that 50 % floor is even real
> under PSM is worth re-measuring — it describes a phase-angle failure mode, and under
> cycle-skipping a low percentage is fewer **full-energy** strokes rather than weak ones.

---

## M9 — Web UI ✅

> **Superseded in part by M13**, which dropped the native app and made this the only UI. The
> firmware work below is untouched and still describes what runs; the *client* is no longer
> shared React Native source. Left as written, because the reasoning that led here is what M13
> then followed to its conclusion.

Added after the fact, like M8. The iOS app needs a development build re-signed every seven days
against a free Apple ID, which makes the control panel awkward to reach from a laptop and
impossible from anything that is not the one provisioned phone. So the firmware now serves a
browser UI from its own flash at `http://philcoino-s3.local/`.

**It is the same source as the app**, rendered through `react-native-web` — not a second
implementation. The screens use only `View`/`Text`/`Pressable`/`ScrollView`/`TextInput`/`Switch`
and plain `fetch`, so they compiled to web essentially unmodified. A hand-written SPA would have
meant maintaining `settings.tsx`'s 28 config fields in two places, in a repo whose own
`api/types.ts` already opens by warning that the wire format is hand-synced to two.

- [x] **Step 0** — `react-dom`, `react-native-web`, `@expo/metro-runtime`, and
      `web: { bundler: "metro", output: "single" }`. `single` gives one client-rendered
      `index.html`; `static` would pre-render one file per route, which is useless for a live
      control panel and multiplies the file count.
- [x] **Step 1** — a 2 MB `web` SPIFFS partition in the ~13 MB of flash that was unallocated,
      built and flashed by `spiffs_create_partition_image(... FLASH_IN_PROJECT)`. The app
      partition's headroom is left alone for a future OTA layout — which M10 then used.
- [x] **Step 2** — `components/api/web_ui.c`: mounts the partition read-only and serves it off
      the existing server, gzip-first, with unmatched non-API paths falling back to
      `index.html`. Unmatched `/api/` paths still 404 as JSON.
- [x] **Step 3** — `./pc`, one command for the whole pipeline. Compiling the web bundle and
      flashing are separate steps and only the first builds the bundle, so doing it by hand
      silently flashes stale assets.

**Three things this surfaced**, all of which would have failed on first run:

- **A guaranteed boot panic.** `httpd_register_uri_handler()` checks for duplicates by running
  the server's own matcher over the existing table, so once a wildcard route is registered every
  later registration returns `ESP_ERR_HTTPD_HANDLER_EXISTS`. `/ws` registers *after*
  `http_api_start()` under `ESP_ERROR_CHECK`, so the catch-all had to move into its own
  `web_ui_start()` called last. New routes go above that call, forever.
- **`CONFIG_LWIP_MAX_SOCKETS` silently ignored** — exactly what `sdkconfig.defaults`' own header
  warns about. The symbol was already set explicitly in the generated `sdkconfig`, so raising it
  in the defaults file did nothing, and `max_open_sockets = 20` against a pool of 16 would have
  been rejected by `httpd_start()`. It needed raising because a browser opens several parallel
  connections, and with `lru_purge_enable` the socket evicted when the pool fills is the
  *least recently used* — a quiet telemetry socket. Opening the web UI on one client would have
  killed another's live view. (Written as "the phone's" at the time; M13 removed the phone app
  and not the problem.)
- **`CONFIG_SPIFFS_OBJ_NAME_LEN` defaults to 32.** SPIFFS has no directories: it stores each
  file's entire path as one flat object name, and Expo's content-hashed asset paths ran to 117
  characters. `scripts/build-web.sh` now fails the build if a path outgrows the configured limit.
  (Vite's run to ~30, so the 160 is now generous rather than tight — see M13.)

Serving from SPIFFS means bursts of flash reads, which disable the flash cache. That is safe
here only because the zero-cross ISR and its direct code/data path are in IRAM/DRAM; it is
registered with `ESP_INTR_FLAG_IRAM` and `scripts/check-isr-iram.sh` verifies those direct
references after every build.

**Done when** the three screens work in a browser with a second client connected alongside,
neither disturbing the other. ✅

> At the time the UI was **327 KB in 21 files, 15% of the partition** — one 299 KB gzipped JS
> bundle (1.1 MB raw), `index.html.gz`, and 18 small PNGs `expo-router` pulled in. Only the
> gzipped copy of each text asset is stored; keeping both would have spent 70% of the partition
> on files nothing requests. See M13 for the current figures.

---

## M10 — OTA ✅

Flashing meant unplugging the machine, carrying it to a laptop and finding the UART bridge port
— the native USB port cannot auto-reset, so it is a real trip, not a cable swap. With the
firmware working and in daily use, that friction was the thing standing between a small fix and
actually shipping it.

**The layout was reserved for this in M9.** `factory` becomes `ota_0`/`ota_1` at 3 MB each plus
an `otadata` selector, `web` slides from `0x310000` to `0x620000`, and `nvs` does not move, so
calibration survives. One full serial flash per board buys every later update over Wi-Fi.

- [x] **Step 1** — the partition table above, and `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y`.
      No `factory` slot on purpose: with one, an invalid `otadata` sends the bootloader to
      whatever was flashed at the bench instead of to the firmware that was running an hour ago.
- [x] **Step 2** — `components/api/ota.c`: `GET /api/ota` reports the running slot and version,
      `POST /api/ota` takes the raw `.bin` and reboots into it. Registered before the web UI's
      catch-all, like every other route.
- [x] **Step 3** — `POST /api/ota/web` rewrites the `web` SPIFFS partition too, so the cable is
      only for recovery. Not the same operation as an app push: no reboot, because a data
      partition remounts in place — and no fallback, because there is no standby web slot.
- [x] **Step 4** — `./pc ota`, which builds and pushes both. The firmware always; the UI only
      when it has changed, detected by comparing the content-hashed bundle named in
      `index.html` against what the machine serves. Sending 2 MB of unchanged SPIFFS on every C
      tweak would be silly; silently NOT sending it after an `app/src` change would be worse,
      because the build regenerates `web.bin` either way and the whole thing looks like it
      worked.

### Three things that were not obvious

**An upload is refused unless the machine is idle.** Not because writing the standby slot is
risky — it is not the slot executing — but because the update ends in a reboot, and a reboot
mid-extraction drops the pump and the heater in the middle of a shot.

**The image is checked before anything is erased.** `esp_ota_write` validates the magic byte
itself, but only after `esp_ota_begin` has already erased the slot, so a mistyped
`--data-binary @web.bin` would destroy the standby image on its way to failing. Reading the
header out of the first 4 KB — magic byte, app descriptor, `project_name` — costs nothing and
turns that into a `400` with the slot intact.

**Rollback is a placement decision, not a feature.** `ota_mark_valid()` sits at the very end of
`app_main`, behind every `ESP_ERROR_CHECK` in the boot path, so an image that cannot start
storage, the HAL, the machine or the server never reaches it — it aborts, resets, and the
bootloader restores the previous slot. No timer, no soak. It catches a push that does not boot,
which is the failure that strands the machine; it does not catch a bug that surfaces ten minutes
later, and a soak long enough to catch those would revert good images on a slow boot or a power
blip.

**Done when** a firmware change reaches the machine without a cable, and a deliberately broken
image reverts itself. ✅

> Cost of the layout: 8.125 MB of 16 MB committed, up from 5.06 MB. The app binary is ~950 KB,
> so each 3 MB slot is 69% empty. On the wire: ~15 s for the firmware, ~30 s for the UI.

---

## M11 — Soak

Preinfusion had no dwell after it: the pressure target stepped straight from `preinfusion_bar` to
`extract_bar` and the water was pushed through a puck that had only been wetted on top. Added the
phase Gaggiuino calls the soak, and made the profile visible from outside while doing it.

- [x] Third shot phase, `SHOT_SOAKING`, between preinfusion and extraction. `soak_s` long,
      pump off, or holding `soak_bar` when that is set and the transducer is reporting.
- [x] The no-progress guard suspended for it — without that a soak longer than 15 s aborts its
      own shot. Host-tested.
- [x] `shot.phase`, `shot.preinfusion_ms` and `shot.extraction_ms` in telemetry, frozen at the
      ending so a finished shot keeps its split.
- [x] Three-column timer on Live; `soak_s` and `soak_bar` in Settings.
- [x] `AGENTS.md` (now `CLAUDE.md`) gained an **Upstream: Gaggiuino** section — the provenance and the CC BY-NC
      licence used to live only in `README.md` and source comments, so nothing told a
      contributor to read upstream *before* writing pump or shot code.

**Not yet run on hardware.** Everything above is host-tested and compiles; the phase → target
selection lives in `machine.c` and is not host-compilable, so `pressure_target_bar` actually
stepping 3 → 0 → 9 across a real shot is unverified. So is whether 4 s is the right default
dwell — that is a taste question and needs shots pulled.

**Done when** a real shot shows the pump genuinely quiet through the soak and the split on
screen matches a stopwatch.

> No ramp phase between the soak and extraction, unlike upstream's
> `insertRampPhaseIfNeeded()`. The control law's proportional term already ramps rather than
> stepping. Revisit if a shot shows the step channelling.

---

## M12 — Steam water fill

Gaggiuino's **DreamSteam**, ported. While steaming, inject a trickle of water so a ~100 ml boiler
does not run its level down. Written after the operator asked for it directly; upstream is the
reference as always, and where this deviates the reason is recorded in
[05-control](05-control.md#steam-water-fill) and next to the code.

- [x] `machine/steam_fill.{c,h}` — pure C, CC BY-NC notice, dose/settle cycle
- [x] Four config fields, appended, **off by default** (`steam_fill_pct` 0)
- [x] `ctrl_task` wiring: steam owns the pump when the fill is enabled, `min_pct = 0` for the
      duration of a dose, `fill_pct` cleared on the fault tick
- [x] `POST /api/pump` ignored in steam when the fill is on — the dose cycle would overwrite it
- [x] Telemetry `steam_fill` / `steam_fill_s`, config fields in all three implementations
- [x] Settings card and a Live-screen indicator
- [x] 18 host tests, including the warm-up-from-cold case and the contaminated-reading case
- [x] Flashed and checked on the bench with the board on USB and the **machine unpowered**: the
      four fields round-trip through `GET`/`PATCH /api/config`, the config migration kept the
      stored calibration, telemetry carries `steam_fill` / `steam_fill_s`, and a `steam_fill_pct`
      of 3 is **not** raised to `pump_min_pct`. That is the plumbing only — no dose has ever run.
- [ ] **Step 0, and it gates everything below** — with a hot boiler and the steam tap SHUT, read
      `pressure_bar`. It must be ≈1.7 bar at 130 °C. If it reads ~0 there is a check valve
      between the tee and the boiler, the transducer cannot see boiler pressure, and this
      feature does not work as designed. **No dose has ever run on hardware.**
- [ ] Record the pair — sealed at setpoint, and steaming with the tap open — and set
      `steam_fill_on_bar` between them. It ships at **1.5** on the operator's figure, which is
      0.2 bar under saturation at 130 °C. That margin is thin enough that the measurement
      decides whether it stays.
- [ ] Confirm 3 % actually moves water: `POST /api/pump {"pct":3}` from idle into a measuring
      jug for 60 s. This is the M8 open question about the 50 % floor under PSM, finally
      measured. If it only buzzes, the fallback is a short dose at 50 % — which is why
      `steam_fill_dose_s` is config and not a constant.
- [ ] First live run at 3 % with `steam_fill_max_s` cut to 10 s
- [ ] Trigger every abort deliberately: transducer unplugged mid-session, mode change mid-dose,
      budget expiry
- [ ] Steam a jug with it on and off, and record whether the sag actually improves

**Done when** the measurements above are in this document and a steam session runs the full
budget without a fault. If the answer is that it does not help this machine, the default stays 0
and that goes in the docs — the honest outcome is a result, not a failure.

> **It cannot raise steam pressure.** Cold water lowers boiler temperature and therefore
> pressure; what it buys is keeping the element submerged and having water left to boil. If the
> sag here turns out to be heat-limited rather than water-limited, 850 W is the answer and no
> firmware feature changes that.

---

## M13 — Drop the native app ✅

**A deliberate reversal of M9's central decision**, and the roadmap is where that belongs.

M9 chose to share one React Native source between an iOS app and the browser, on the grounds that
a hand-written SPA would mean maintaining `settings.tsx`'s 28 config fields in two places. That
reasoning was sound *while both targets existed*. What it did not weigh heavily enough is what
M9's own opening paragraph already said: the iOS development build re-signs every seven days on a
free Apple ID. A control panel that stops working weekly is not a control panel, and after M9 the
browser could do everything the app could.

So the native target is gone, and with it the argument for sharing: there is no second copy to
keep in step, and the field count went back to 28. `app/` is now a plain React SPA.

- [x] Vite + Tailwind replace Metro and Expo. `app/app.config.ts` deleted; `tsconfig.json`
      written out in full, since `expo/tsconfig.base` supplied everything but `strict` and
      `noUncheckedIndexedAccess`.
- [x] **11 of 17 dependencies removed.** Four of them (`expo-constants`, `expo-linking`,
      `expo-localization`, `react-native-screens`) were not imported by any source file. Three
      runtime dependencies remain: `react`, `react-dom`, `zustand`. (`uplot` became a fourth at
      M14, for the shot graph.)
- [x] Screens rewritten to the DOM. `api/types.ts`, `api/client.ts` and `format.ts` — 468 lines,
      a quarter of the client — moved **unchanged**, because they never touched React Native.
- [x] `useTheme()` → CSS custom properties. This removed ~60 inline style merges *and* a
      subscription re-running at 10 Hz; dark mode now costs zero renders.
- [x] `AsyncStorage` → `localStorage`, which being synchronous let `hydrate()` be deleted
      outright rather than ported — the saved host is read at module load, so the first
      connection attempt can no longer race it.
- [x] `AppState` → `visibilitychange`, and **deliberately no longer disconnects when hidden**.
      That was never a choice on iOS, which severs background sockets regardless; a browser does
      not, and dropping a working socket on tab-switch is pure loss. See
      [04-app](04-app.md#reconnection).
- [x] `expo-router` → ~25 lines over `history.pushState`. Three flat routes with no parameters do
      not justify a dependency, and `web_ui.c` already did the server half.
- [x] `scripts/build-web.sh`, `pc` and the `Makefile`: one build command swapped, `./pc ios`
      deleted. Every gate in the script — gzip, path length, partition size — was
      bundler-agnostic and needed no change.
- [x] Verified with the production bundle served over the gzip-first / rewrite-to-index rules
      `web_ui.c` implements: all three screens render, deep links and history work,
      `window.location.host` is picked up correctly, both palettes are defined, and the
      connection dot cycles correctly with no machine present.
- [x] **Run it against the live machine.** Pushed with `./pc ota --web-only` (`web_used` 338348
      → 77559 bytes, no reboot). Verified: the machine serves the new bundle, deep links rewrite
      to index, an unmatched `/api/` path still 404s as JSON, all three screens render against
      live telemetry with a green dot, and Settings populates all 28 fields from
      `GET /api/config`. The REST path was checked **specifically**, because a green dot only
      proves the WebSocket — see the header-length note below for why that distinction bites.
- [x] **Writes confirmed by the operator** on the real machine: editing a Settings field commits
      on blur and the value round-trips through `PATCH /api/config`. That was the last piece of
      the client the rewrite could break, since the commit path runs through the memoised `Field`
      and its stable committer map.

**Two things this surfaced:**

- **The firmware sends no `Access-Control-*` headers, and never did.** So the old `./pc dev` loop
  — page on `localhost`, API on `philcoino-s3.local` — could not read any REST response, while
  the WebSocket worked fine because WS is exempt from CORS. That is a "telemetry is live and
  every button silently does nothing" failure, and it is not clear it was ever noticed. The dev
  server now **proxies `/api`** so the page is same-origin in development exactly as in
  production, with no CORS surface added to the firmware.

  Getting that working measured three more things, all in [04-app](04-app.md): Vite's **ws proxy
  cannot complete the ESP-IDF handshake**, so the socket deliberately bypasses it; **Chrome will
  not resolve `.local` for a WebSocket** where Safari will, which is why `VITE_MACHINE_HOST`
  exists and why a desktop Chrome browsing the machine *by name* can show a permanently amber dot
  on an otherwise healthy UI; and **`CONFIG_HTTPD_MAX_REQ_HDR_LEN` is 1024**, which Chrome's
  headers plus `x-forwarded-*` exceed — the machine's complaint being one `refreshConfig()`
  swallows, so the symptom was 28 silently empty Settings fields.
- **The partition is now mostly empty.** The UI went from 327 KB in 21 files to **75 KB in 5**,
  3% of the 2 MB `web` partition — 18 of those 21 files were `expo-router` navigation icons this
  UI never displayed. `node_modules` went from 532 MB to 83 MB and the dev server starts in about
  100 ms. The partition has deliberately **not** been shrunk: flash is not scarce here and
  repartitioning costs a full serial flash.

**Done when** all three screens work against the live machine, reads and writes both. ✅

> **Two M9 checks carry over rather than blocking this**, because neither is about the client and
> both need the machine doing something rather than sitting idle. They are firmware properties the
> rewrite cannot have changed — it touches no C — but they are silent when they fail, so they stay
> written down until somebody actually watches them:
>
> - Repeated hard reload with a second browser watching, for the M9 socket-pool eviction.
> - A page load during an extraction not disturbing heater duty or pump percentage.
>
> A near-miss worth recording: the HTTP server stopped answering during this work while still
> replying to ping, and recovered the moment a browser tab was closed. The cause was two
> diagnostic WebSockets left half-open in `CONNECTING` and never closed — self-inflicted, not a
> normal client — but it is the pool exhaustion those checks exist for, arriving unprompted. **Do
> not shrink `max_open_sockets`.**

---

## M14 — Shot graph

The machine has streamed 32 telemetry fields at 10 Hz since M0 and the client rendered every one
of them as a number. Two of those fields — `flow_gs` and `pump_flow_mls` — were never rendered at
all. The operator asked to *see* a shot: pressure, temperature, weight and flow over the
extraction, live and afterwards, and screenshotable.

**No firmware change.** This was the first surprise of the milestone: flow was assumed to need
implementing, and both flow figures already existed on the wire — `flow_gs` from the scale since
M4, `pump_flow_mls` from Gaggiuino's ported flow model since M8. `docs/03-api.md`, `json.c` and
`api/types.ts` are untouched, so the three-way hand-sync never came into play. The whole milestone
is `app/`.

- [x] `app/src/store/chart.ts` — the buffer, the recorder, the series table, the switches
- [x] `app/src/components/ShotChart.tsx` — uPlot, nine series over four scales, phase bands
- [x] A "Shot graph" section in Settings; the graph card on Live below the readouts
- [x] `flow_gs` also added to the Live weight line — streamed since M4, shown nowhere until now
- [x] `Toggle` gained a `disabled` state, because a switch that ignores taps while still looking
      live reads as broken rather than locked

### It is deliberately not shot history

Nothing is persisted, on the machine or in the browser. The buffer lives as long as the page does
and a reload loses the curve. That is what was asked for, and it is why this does not contradict
the non-goal below — there is no store, no endpoint and no file.

### Two things that would have been silent failures

**Recording armed on the wrong condition.** The first version tested `active && !recording`, which
is not an edge at all: it is true on every frame of a shot already under way, so opening the page
mid-extraction would have started recording from wherever it loaded and produced half a curve that
looks exactly like a whole one — the precise failure the "locked during a shot" rule exists to
prevent. Caught by driving the recorder with synthetic frames rather than by looking at it.

**The two dashed reference lines landed on top of each other.** With the temperature scale padded
symmetrically, a 93 °C setpoint and a 9 bar target came out at the same height, drawn as one line
in two colours. Fixed by padding the temperature scale asymmetrically so it sits in the top
quarter, clear of where pressure lives. Only visible in a rendered chart; no amount of reading the
code would have found it.

### Measured

| | |
| --- | --- |
| Samples for a 40 s shot | **161** — 4 Hz, deduped from a 10 Hz push |
| Bundle | 75 KB → **101 KB in 5 files**, 4.9 % of the `web` partition |
| uPlot's share | ~26 KB gzipped, no dependencies of its own |
| React renders during a shot | **zero** — samples go straight into the canvas |
| Flow EMA α | **0.20**, chosen against the measured ±40 % noise — see [04-app](04-app.md) |

### The second pass: it was too small on a phone

The first version reached the machine and was photographed, and the answer was that it did not
read. Three things, all measured against the operator's own screenshot rather than guessed at:

- [x] **The key cost more than the chart.** uPlot's stock legend at 14px wrapped nine series to
      five rows — **154 px against a 200 px plot, 40 % of the card**. Compacted in `index.css`,
      units unbracketed, and switched-off series no longer handed to uPlot at all (they used to
      arrive with `show: false` and render as greyed rows nobody wanted). **154 px → 52 px.**
- [x] **A cold boiler wrecked the temperature axis.** 45 °C against a 93 °C setpoint stretched it
      to 40–95° and squashed every other trace into the lower half, because uPlot ranges a scale
      over every series on it. Now ranged on the brew temperature alone, with the setpoint allowed
      to clip out.
- [x] **`expand`**, opening the chart as a full-screen overlay, which sideways is where the graph
      is actually worth reading.
- [x] **The overlay carries START/STOP too**, asked for once the expanded view had been used:
      sideways with the chart full screen is a good place to watch a shot, so it has to be a place
      you can run one from. It mirrors the button on Live exactly — same label, tone and brew-mode
      gate — rather than becoming a second control that behaves slightly differently.
- [x] **Sideways, the controls sit beside the chart rather than under it.** The first attempt
      stacked them, which spends the scarce dimension: a phone held sideways is short of height and
      has width going spare, so a full-width button across the bottom cost a fifth of the plot for
      space nothing needed. Beside it, the plot went from 820 × 209 to **656 × 310**. The same
      attempt also clipped the bottom axis, because the chart's empty-state paragraph wrapped to
      two lines that nothing had reserved room for.

Two things that only showed up in a rendered chart, both fixed:

- **Duplicate axis labels.** Whole-degree rounding was fine at 200 px and fell apart expanded,
  where a 7 °C range over 660 px earns fourteen ticks and printed "52° 52° 51° 51°". The tick
  format now follows the increment uPlot chose.
- **More pixels made a worse chart.** Given the whole of a portrait phone the plot came out
  366 × 663 and spent two thirds of the canvas on empty headroom. A shot graph is a time series;
  time is the axis that wants room. Capped at 0.9 × width, which holds portrait to ~330 px and
  leaves landscape alone — and portrait now says to turn the phone rather than pretending it is
  the better orientation.

### The third pass: the graph left the home screen

Two passes of work went into making the inline card readable on a phone, and the third pass deleted
it. That is not a reversal — it is what the second pass was already saying. Every fix in it landed
in the overlay: the compacted legend, the aspect cap, the START/STOP control, the side-by-side
layout. Sideways in the overlay is where a shot actually gets read, and what was left on Live was a
280 px strip of chrome on the screen that has to stay glanceable with a cup in the other hand.

- [x] **Live carries a `shot graph` button where the card was**, and only when the graph is
      switched on. Shaped like the mode buttons below it so it joins a family that already exists;
      in the accent colour so it does not read as a fourth mode.
- [x] **`ShotChart` is mounted only inside the overlay.** `height` became a required prop with
      `PLOT_H` deleted along with it — the overlay measures its own content area and was the only
      caller left, so the default was a number nothing asked for.

The bundle barely moved — **103,568 bytes in 5 files, 36 fewer than the card version**. uPlot is
still in it, because the overlay still draws with it; only the card's markup went. The saving was
never the point, and saying so is more useful than implying otherwise.

**Nothing is lost by not drawing.** The recorder subscribes to the store at module scope in
`store/chart.ts`, so it fills whether or not a chart is mounted: open the overlay ten seconds into
an extraction and the curve starts at t = 0, not at the moment it was opened. That is the reason
the buffer was put in module scope in M14 rather than in a store, and this pass is the first thing
that depends on it.

### The fourth pass: keeping a shot

The buffer was a *display* buffer and said so — it kept only the nine drawn series and threw the
raw `flow_gs` away, because the EMA was all uPlot needed. The only way to keep a shot was a
screenshot. `scripts/log-telemetry.ts` was the answer to wanting numbers, and it needs a laptop,
a host address and a decision made *before* the shot.

- [x] **The recorder became a log.** A second column table, `LOG_COLUMNS`, beside `SERIES` —
      *recorded* against *drawn*, deliberately not merged. `heater` draws as a percentage and
      logs as the wire's 0–1 duty; `flow_gs` draws smoothed and logs both; half the columns
      (`pressure_mv`, `brew_raw_c`, `delivered_g` against `net_g`) are never drawn at all,
      because those are what a calibration is argued from rather than what a shot is watched by.
- [x] **`save CSV` in the overlay**, appearing only once a shot has finished and vanishing when
      the next one starts. Styled like `close`, not like START/STOP — it touches nothing on the
      machine, and it materialises at the moment a thumb may be moving toward STOP, so it sits at
      the far end of the layout from it.
- [x] **A `#` preamble carrying the config that was in force when the shot STARTED**, captured on
      the start edge rather than read at export. Settings is two taps away and a target changed
      while reading the curve must not rewrite what the file claims. `pandas` takes it with
      `comment="#"`.
- [x] **Still no `Date.now()` behind a rendered number.** The one place the client reads the
      browser's clock is the downloaded file's *name*, which nothing renders from and nothing is
      compared against. It buys a downloads folder that sorts — `t` is milliseconds since boot and
      resets with the machine.

**The end of a shot was not always announced, and nothing had noticed.** `recording` was cleared
down three paths and only one called `notify()`, which was harmless while nothing observed the
flag. But the clocks freeze at the ending, so a frame carrying `active: false` can repeat the
previous `elapsed_ms` and end the shot down the *dedupe* path — appending nothing, telling nobody.
The button would have failed to appear on exactly those shots. Same class as the arming edge at
the top of this milestone, and found the same way: by asking what the *edges* do, not by watching
it work.

**Not yet run against a real shot.** Everything above was verified against a synthetic replay
speaking the same wire format at the same rates, at phone viewports in both orientations and both
palettes, and against the live machine sitting idle. What a real extraction looks like on it —
whether the scales are right, whether the flow trace is legible at α 0.20 — needs coffee.

The fourth pass was verified the same way and a little further: the recorder driven directly with
synthetic frames — including the three cases that are invisible from the outside, a page joining
mid-shot, a shot ending on a frozen `elapsed_ms`, and Settings edited between the shot and the
download — and then end to end in a headless browser at both phone orientations, saving the file
by clicking the button. The file was read back with `pandas`: row count against the chart's sample
count, `t_s` strictly increasing, a null pressure landing as an empty field rather than a zero,
and `flow_gs` measurably noisier than `flow_gs_ema` (σ 0.95 against 0.54 — if those two columns
match, the raw value is not being logged). **The bundle went 103,568 → 105,030 bytes**, still 5 %
of the web partition; a 38 s shot exports as about 18 KB.

**Done when** a real shot has been pulled with the graph on and the curve is worth keeping.

---

## M15 — Compare two shots in `app/` ❌ withdrawn

A fourth `/graph` tab that opened one or two saved CSVs and drew them on one set of axes. Written,
headlessly verified, never rendered in a browser, and **rolled back to `stash@{0}`** after the
machine's HTTP server became unstable during the work.

Worth recording precisely what that means, because the obvious reading is wrong. **The stash
touches `app/` and two docs only — no firmware, no C, no wire-format change** — and `/graph`
issues no network request at all. It cannot have changed server behaviour. What it was is the
*occasion*: a large browser-unverified feature meant many flash-and-reload cycles, against a
socket pool this document already records wedging under exactly that treatment in M13.

So the feature was not wrong, the venue was. **The reasoning that killed it is the same reasoning
in M14's opening**: nothing on the networking side may cost the control path, and a chart being
tuned by reload is a cost the machine should never have been asked to carry. It came back as M16,
somewhere it cannot.

The stash is source material rather than dead work — its parser, its `ChartLayer` seam, its
resize hook and its drag-drop card all crossed over. **Drop it once M16 has been used in anger.**

---

## M16 — The shot journal (built, not yet deployed)

A standalone Bun/Hono + Postgres + React stack in `journal/`, in Docker on a VPS behind Tailscale.
It reads the CSVs `save CSV` writes, keeps them, and records what the machine cannot see: which
bean, how fine, how much, and what it tasted like. Full design in
[07-journal](07-journal.md).

**Grind and taste decide a shot and neither is on the wire.** That is the whole argument for the
project, and also the argument for why it cannot be a feature of the machine's UI: it is not
telemetry, it is the operator's own notes, and it has to outlive a page load.

- [x] `shared/` — a **lenient** CSV reader, deliberately diverging from the strict one in
      `app/src/shotCsvImport.ts`. That one is right to refuse a header it does not recognise; an
      archive spanning years of firmware builds is the opposite case, and under a strict match the
      day a column is added is the day every stored file stops being re-readable.
- [x] Ingest deduped on a content hash, so re-dropping a folder is the normal way to catch up.
      `raw_csv` kept verbatim and round-tripping byte for byte, which is what makes a metrics fix
      re-derivable instead of a re-upload.
- [x] Dashboard, shots, shot detail with the journal editor, compare, upload, coffees.
- [x] 39 tests against **five genuine exports**, and the whole compose stack driven end to end.
- [ ] **Deployed to the VPS**, and **looked at in a browser** — every screen is verified through
      its API and by `tsc`, and by nothing else.

### Two things measured rather than assumed

**First drop is the sustained crossing of 0.5 g.** The first implementation tested sample by
sample and reported first drop at 0.50 s on `shot-2026-09-06-1046`, whose net weight spikes to
1.21 g inside the first second — the portafilter settling against the cell — and then decays back
to 0.38. A disturbance decays; coffee does not.

**Four of the five real fixtures ran with preinfusion off**, so `preinfusion_s = 0` is a genuine
reading and not a parse failure. Worth knowing before someone fixes it.

### The dial-in hint refuses to guess

It needs four rated shots and two distinct grinds before it says anything, splits at the median
rather than fitting a line through five points, leaves the median shot out of both halves so one
shot cannot decide the direction, and reports *no clear direction* below half a star. A dashboard
that always has an opinion is one nobody believes twice.

**Done when** it is running on the VPS, reachable over the tailnet, and a week of shots has gone
into it by hand.

---

## Deliberately not on this roadmap

Authentication, TLS, shot history, cloud sync, an Android build, flow sensing, a group-head
thermocouple, profile sharing.

> **The shot graph in M14 is not shot history**, and the line between them is worth keeping sharp.
> History means a shot outliving the session that produced it — a store, an endpoint, a list to
> scroll. The graph is a buffer in one browser tab that a reload throws away. If it ever gains a
> "save this shot" button, that is this list being crossed, and it needs the argument made rather
> than assumed.
>
> **It gained one, and here is the argument.** The non-goal is about the *system* carrying
> history, not about the operator being unable to keep a copy. `save CSV` adds no store on the
> machine, no endpoint, no list, and nothing that survives a reload: it serialises the buffer that
> was already in the tab and hands it to the browser, which is the same act as the screenshot this
> project already recommended, in a format you can plot the next shot against. The file belongs to
> a downloads folder; philcoino has never heard of it. Every rule the non-goal was protecting
> still holds — the buffer is still wiped on the next shot's start edge, the machine still stores
> nothing, and there is still no way to ask it for a shot it has already pulled.
>
> What would cross the line is the machine keeping the file, an endpoint that lists past shots, or
> the browser persisting one across a reload. None of those is here, and the same argument has to
> be made again before any of them is.
>
> **A file that goes somewhere and stays there — M16, and here is that argument.** `journal/` is a
> separate stack on a separate host that reads the downloaded CSVs and keeps them for years. It
> looks like the thing this non-goal forbids and it is not, because the non-goal is about **the
> system on the machine** carrying history. The machine still stores nothing, still offers no
> endpoint, still has no list, and still cannot be asked for a shot it has already pulled — it has
> no idea the journal exists, holds no address for it, and nothing was added to the firmware or to
> `app/` to make it possible. What the operator does with a file after it reaches their downloads
> folder was never in scope for a rule about the ESP32, any more than a screenshot was.
>
> **What would still cross the line**, unchanged: the machine keeping the file, a machine endpoint
> that lists past shots, or `app/` persisting one across a reload. And one addition — **the
> integration M16 leaves for later may only run one way.** `app/` may POST its finished buffer out
> to the journal; the machine may not grow an endpoint the journal pulls from. The first adds no
> store, no list and nothing that survives a reload, which is the same argument `save CSV` made.
> The second is the line, and needs its own argument here before anyone writes it.
>
> **The panel links to the journal — and here is that argument.** The operator asked for the
> journal to become the recipe library and for a finished shot to upload with one press. Both
> are built as the **page calling out**, which keeps the direction above:
>
> - **Shot upload is the sanctioned shape, exactly.** `app/` POSTs the finished buffer — the same
>   bytes `save CSV` writes — and keeps nothing. No store, no list, nothing that survives a reload.
> - **The recipe library moves to the journal.** Recipes were never shot history; they are
>   definitions, and the browser already kept them across reloads. Moving their home from
>   `localStorage` to the journal gives the machine nothing new to remember. The browser keeps the
>   last synced copy so a shot can still be pulled with the internet down.
> - **The machine holds an address and a token for the journal**, which the M16 paragraph said it
>   did not. That is a credential, like the Wi-Fi password, not history: `GET /api/journal` returns
>   one URL and one string, and nothing about any shot. The firmware never uses them — it opens no
>   connection to anything; it only hands them to the page.
> - **The journal still never requests the machine.** Its server has no address for it beyond the
>   header link, and no route the machine's page calls can reach back.
>
> What still crosses the line, unchanged: the machine keeping a shot, a machine endpoint that lists
> past shots, `app/` persisting a shot across a reload, the firmware itself calling out, or the
> journal calling in. The token is scoped by where the journal accepts it — recipes and shot
> upload only — because the machine serves it to anyone on its Wi-Fi.

> **Pressure sensing came off this list** once a transducer was actually on hand — see M8, and
> **OTA came off it** once the machine was in daily use and the walk to the bench had become the
> tax on every small fix — see M10. The reasoning below still stands for everything left: none
> of it is needed to pull good coffee, and neither M8 nor M10 started before M5 had the machine
> working.

Several of these are good ideas. None of them are needed to pull good coffee, and the previous
version of this project demonstrated what happens when they get added before the machine works
properly.

An Android build is no longer on the table in any form: **M13 removed the native client
entirely**, and a phone reaches the machine through its browser like everything else. If a
native app is ever wanted again, it starts from nothing — and the seven-day signing problem that
killed the last one has not gone away.

## Browser recipes

Recipes now support ordered pressure, modelled-flow and pump-off steps, browser persistence,
JSON file exchange, and a separate journal recipe library. See [10-recipes](10-recipes.md).
This does not persist shots in the machine or browser: only recipe definitions survive a page
reload; the shot recorder remains ephemeral. Firmware holds one temporary execution copy so
browser disconnection cannot interrupt its control sequence. Hardware tracking validation is
still pending; temperature-per-step and measured cup-flow control remain outside this version.
