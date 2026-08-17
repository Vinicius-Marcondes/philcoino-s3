# Side notes

Deferred items, open questions and things to watch. Written down so they stop living in
conversation and get lost.

Each entry says **what**, **why it matters**, and **when to deal with it**. Delete entries once
they are resolved — this is a working list, not a changelog.

---

## Verification owed

### Cold start has not been re-tested since the anti-windup fix
**Why:** The genuine cold start from ~30 °C peaked at **98 °C** against a 100 °C cutoff and made
steam. The anti-windup fix cut a warm start's overshoot from 5 °C to 1 °C and its settling error
from +2.4 °C to +0.37 °C, so the cold case should improve too — but that is a prediction, not a
measurement. Every other time this project predicted a thermal number, it was wrong.
**When:** Next time the machine genuinely starts cold. Run
`bun scripts/log-telemetry.ts <host> cold.csv 420` before switching to brew.

### The simulator has not been re-verified since its thermal mass was corrected
**Why:** `SIM_THERMAL_MASS_J_K` went 644 → 1350 after measurement. The host test was updated,
but nobody has watched the simulated machine behave since. The iOS app will be developed against
this simulator, so if it is wrong the app is being built against a fiction.
**When:** Before the app pass. Flash with `CONFIG_PHILCOINO_SIM=y` and confirm the PID behaves
like the real one.

---

## Known tight margins

### Steam ceiling 140 °C vs steam setpoint 135 °C — only 5 °C
**Why:** In steam mode the PID controls *on* the steam probe, so its own overshoot could trip
`overtemp_steam`. This is structurally the same bug M2 found in brew mode, where the machine
could not reach setpoint because a limit sat too close. It has not bitten yet only because steam
mode is not implemented.
**When:** Before M6, not during. Check what a steam-mode approach actually overshoots to.

### Maximum settable brew setpoint of 96 °C leaves only 2.5 °C of headroom
**Why:** A setpoint step to 96 °C peaked at 97.5 °C against the 100 °C cutoff. Comfortable at
93–94 °C, tight at 96. Not a defect — the clamp is doing its job — but worth knowing before
someone wonders why a high setpoint faults.
**When:** Only if you actually want to brew at 96 °C.

---

## Instrument limitations

### The plant model under-predicts, consistently
**Why:** It was optimistic about peak steam by 15 °C (said 121.9, reality 136.75) and it
recommended lowering `kp` to reduce overshoot, which made the modelled peak *worse* and was
addressing the wrong cause entirely. It is a good tool for **ranking** options against each
other and a bad one for **absolute** predictions.
**When:** Every time it is used. Treat its numbers as relative, then measure.

### `pump_min_pct` = 50 is confirmed usable, not proven minimal
**Why:** At 50 % the pump delivers 2.30 g/s, which is ample, so we chose not to probe below it.
The physical threshold where flow actually starts is still unknown. Only matters if a gentler
preinfusion is ever wanted.
**When:** If M5 or M7 profiling wants flow below 2.3 g/s. Lower the floor in config and
re-measure with `scripts/pump-step.ts`.

### Flow rate needs its own smoothing, separate from weight — CONFIRMED, and worse than expected
**Why:** Weight is clean and monotonic. Flow is not. Measured during a real 80 g pour at
4.64 g/s, the reported `flow_gs` swung **−0.31 to 6.50 around a 4.62 mean — about ±40 %**.
Sample-to-sample weight delta had a 0.613 g standard deviation, which at 10 SPS reads as 6 g/s
of apparent noise. Differentiating a 0.22 g band at 100 ms intervals simply cannot produce a
usable rate without smoothing.
**When:** M5. Weight can drive the stop decision directly; flow needs a filter before it is
shown or used for anything.

### Drip after the pump stops is ~4 g, and it scales with flow rate
**Why:** Measured: stopped at 80.61 g, settled at **84.65 g**. On an 80 g pour that is 5 %; on a
36 g shot the same 4 g would be **11 % overshoot** — ask for 36, get 40. This is what
`stop_lead_g` is for, and it is far larger than a guess would have suggested.
**Caveat:** measured with FREE FLOW and no puck. A real shot is pressurised, so bleed-down after
the pump stops will differ — probably more. Re-measure with a puck before trusting the number.
**When:** M5, before brew-by-weight can be accurate.

### Moving the load cell or its cables invalidates calibration
**Why:** Cable tension pulls on the cell body. Repositioning the scale under the machine shifted
the reading enough to need a full recalibration. The factor came back within 0.07 %, so the
sensor is sound — but the tare and factor must both be redone after any mechanical change.
**When:** After moving the scale, rerouting its cable, or anything that changes what the cell
is resting on.

### HX711 runs at 10 SPS, not 80
**Why:** RATE is grounded on this breakout. 100 ms between samples is 0.2 g of quantisation at
2 g/s, plus ~400 ms of settling after a step. Fine for espresso; the constraint shows up when
stopping accurately on weight.
**When:** Revisit if M5 proves it too coarse. Lifting the RATE pin is a solder job on the
breakout, not a firmware change.

---

## Build and environment

### `sdkconfig` diverges from `sdkconfig.defaults`
**Why:** Several settings were applied by hand because `sdkconfig.defaults` only seeds a *new*
config and is silently ignored when one already exists — `CONFIG_LWIP_MAX_SOCKETS=16`, the UART
console choice, and `CONFIG_ESP_TASK_WDT_PANIC=y`. Deleting `sdkconfig` to regenerate loses both
those settings **and** the Wi-Fi credentials.
**When:** If the build ever behaves unexpectedly, diff the two files before assuming code is at
fault.

### Two USB ports, only one of which resets the board properly
**Why:** Flash and monitor over the **UART bridge** port. The native USB port maps DTR to GPIO0
internally, and macOS asserts DTR on open, so every host-initiated reset lands in ROM download
mode. Documented fully in `docs/01-hardware.md`, repeated here because it cost an hour once.
**When:** Any time the board appears stuck in `waiting for download`.

---

## Operational

### Never run the pump unattended
**Why:** ~7 ml/s. An automated 7-step ramp holding each level 6 s put over 350 ml through the
machine before it could be stopped, and had to be killed at the pump switch.
**When:** Always. Use `scripts/pump-step.ts` — one level, one pulse, capped at 8 s, stops on
Ctrl-C.

### The pump can cool the boiler for repeated testing
**Why:** Waiting for natural cooling takes an hour. Three bounded 8 s pulses at 80 % dropped it
92.75 → 79.5 °C, about 170 ml.
**When:** Any time a test needs temperature headroom.

### No zero-cross signal usually means the pump switch is off
**Why:** The dimmer's mains sense sits downstream of that switch. An initial probe reading of
zero edges looked like a wiring fault and was not.
**When:** Before chasing dimmer wiring.
