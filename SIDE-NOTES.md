# Side notes

Deferred items, open questions and things to watch. Written down so they stop living in
conversation and get lost.

Each entry says **what**, **why it matters**, and **when to deal with it**. Delete entries once
they are resolved — this is a working list, not a changelog.

---

## Verification owed

### `no_progress` fires between 15 s and 30 s, not at a fixed 15
**Why:** Measured twice: 15.7 s after a mid-extraction detach, but 30.3 s when the cell was
already detached at the start. Drift on a floating input occasionally clears the 1 g progress
bar and resets the window. Correct behaviour and comfortably inside the 60 s ceiling, but the
abort time is a range, not a guarantee — worth knowing before someone treats 15 s as a spec.
**When:** Only if 30 s of pumping into a failure ever proves too much. Tightening the bar risks
false-tripping a genuinely slow puck, which is the worse failure.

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

### Steam holds ±2.4 °C and the peak now happens during the HOLD, not the approach
**Why:** `pid_steam_kd` is 0.80, double the brew value, because derivative action is what cuts
the heater early enough to absorb the coast — it moved the cut from 117 °C to 108.75 °C and the
peak from 136.25 to 133.75 °C. The cost is noise: `kd` acts on rate of change and the MAX6675
quantises to 0.25 °C, so the steady hold widened from 2.75 to 4.75 °C peak-to-peak and the mean
sits 1.5 °C high instead of 0.4 °C. The overall peak is now a hold excursion at 201 s rather
than the approach.
**Next lever is NOT more kd.** `PID_DERIV_TAU_S` is 3 s, chosen for the slow brew probe. A
longer filter for steam would keep the anticipation (the climb lasts tens of seconds) while
rejecting quantisation steps.
**When:** If 6.25 °C of ceiling margin ever proves too thin, or the hold quality matters.

### A COLD steam start has never been run
**Why:** Every steam measurement so far started warm — 85–94 °C. A cold start climbs 90–110 °C
instead of 40, giving the integral far longer to accumulate and putting more energy in flight,
so it is the case with the least margin and the one that decides whether 130 °C is safe. The
best warm figure is a 133.75 °C peak against a 140 °C ceiling.
**When:** Next time the machine is genuinely cold, before anything else.
`HOLD_S=240 bun scripts/steam-climb.ts <host> 130`. If it exceeds ~137 °C, lower
`steam_setpoint_c` rather than raising the ceiling.

### The maximum settable steam setpoint is 137 °C — only 3 °C of headroom
**Why:** The default is a comfortable 130 against the 140 ceiling, but the clamp still allows
137. Same shape as the brew entry below: the default is comfortable, the maximum is tight. Not a
defect — the clamp is doing its job — but worth knowing before someone wonders why a high steam
setpoint faults.
**When:** If the 115 °C characterisation shows overshoot above ~3 °C, lower
`PHILCOINO_STEAM_SETPOINT_MAX` to match what the machine can actually hold.

### The mechanical thermostat's trip point is unknown
**Why:** M6 is the first milestone that deliberately drives the boiler to steam temperature, and
nothing in the documentation records what temperature the machine's original thermostat opens at.
If the element stops heating with no fault code while duty is still commanded, that is the
thermostat doing its job — not a firmware bug. It is in series with the element and cannot be
observed from the ESP32.
**When:** Before debugging any "heater not responding" symptom during steam work. Check for a
rising commanded duty with a flat or falling boiler temperature.

### Maximum settable brew setpoint of 96 °C leaves only 2.5 °C of headroom
**Why:** A setpoint step to 96 °C peaked at 97.5 °C against the 100 °C cutoff. Comfortable at
93–94 °C, tight at 96. Not a defect — the clamp is doing its job — but worth knowing before
someone wonders why a high setpoint faults.
**When:** Only if you actually want to brew at 96 °C.

---

## Instrument limitations

### The plant model cannot rank STEAM gains — it has no stored-energy coast
**Why:** The standing rule was "good for ranking, bad for absolutes". For steam mode that is too
generous: it ranked gain sets **backwards**. It said raising `pid_steam_kp` cut overshoot
monotonically across the whole swept range; on the machine that change latched
`overtemp_steam` at 140.25 °C.
The defect is structural. In the model the steam reading is `brew + 68 * duty`, so cutting duty
makes it FALL immediately. The real probe keeps climbing with the element off — measured
128 → 140.25 °C at zero duty — because steam overshoot is almost entirely coast. A model with no
coast cannot rank anything whose whole difficulty is coast.
**When:** Never use it for steam-mode gains. For brew it is still useful for ranking, since the
brew probe's overshoot was characterised against it and matched. `sim_model.h` is worse again —
its steam probe is `boiler + 10 °C` with no duty coupling whatsoever.

### The plant model under-predicts absolute temperatures, consistently
**Why:** Optimistic about peak steam by 15 °C (said 121.9, reality 136.75), and it put the
shipped gains at +1.50 °C of overshoot at a 130 °C setpoint where the machine gave +6.25 °C —
under by about 4x.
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

### Weight-stop accuracy is proven, but only WITHOUT a puck
**Why:** A 30 g free-flow shot cut at 28.82 g against a 28.00 g cut point — 0.82 g of latency,
one control tick at 4.34 g/s — and settled at 32.47 g. `delivered` and `net` agreed to the
hundredth of a gram throughout, and `disturbed` stayed false. The mechanism works.
The +2.47 g final error was entirely the wrong lead for the pour: free flow dripped **3.65 g**
against a `stop_lead_g` of 2.0, which is the with-a-puck figure. At a 4 g lead the same shot
lands at 30.45 g. Nothing here is calibrated for coffee yet.
**When:** First coffee shot. That is the run that validates 2.0.

### The 2 g drip allowance is an operator recollection, not a logged measurement
**Why:** `stop_lead_g` defaults to 2.0 g, which is the with-a-puck figure the operator reports
from earlier coffee runs. The logged numbers are both FREE FLOW: **4.04 g** at 4.64 g/s (M4) and
**3.65 g** at 4.34 g/s (M5). Those two corroborate each other and confirm the flow-rate
dependence — but neither involves a puck, so 2 g still has no telemetry behind it.
**Also note the prediction went the RIGHT way for once.** The plan expected a puck to drip
*more* than free flow, on the reasoning that a pressurised system has more to bleed off.
Reality was the opposite: the puck holds water back instead. Chalk one more up to the standing
rule that this project's models are for ranking, not for absolutes.
**When:** Next coffee shot. Run `bun scripts/shot.ts <host> <target>` — it waits 15 s for the
drip to settle and prints the `PATCH` to apply.

### `stop_lead_g` on THIS board came from NVS, not from the new default
**Why:** Defaults only apply when NOTHING is stored. The scale calibration during M4 had already
written the whole config blob to NVS with `stop_lead_g` at its old default of 0, so flashing the
new default changed nothing — the board kept reading 0. Every shot would have poured long, and
the code would have looked wrong when the stored value was what was wrong. Patched explicitly on
2026-08-17.
**When:** Any time a config DEFAULT changes. Changing `config_set_defaults()` does not migrate
an existing board; it has to be `PATCH`ed. Applies to any board flashed from an earlier
milestone.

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

### `smoke-test.sh` is no longer read-only — it runs the pump and re-tares the scale
**Why:** Its pump-clamping section posts 100 %, then 10 %, then 0, roughly a second each. That
was harmless at M0 when no pump was wired; now it puts **~7 g of water** through the machine and
into whatever is under the group. It also calls `POST /api/scale/tare`, which overwrites
`scale_offset` in NVS with whatever is sitting on the cell, and patches `brew_setpoint_c` to
94.5 and leaves it there. All three were observed on 2026-08-17 — the mystery 8 g on the scale
after a smoke-test run was the pump, not sensor drift.
**When:** Before running it. Have the drip tray empty and expect to restore `brew_setpoint_c`
and re-tare afterwards. Worth splitting into read-only and actuating halves.

### `/api/debug/zc` used to kill the pump until reboot — FIXED, but the shape recurs
**Why:** `zc_probe_run()` borrows the zero-cross pin with its own ANYEDGE handler, and
`gpio_isr_handler_remove()` restored nothing — leaving NO handler on the line. The triac never
fired again and `zc_lost` latched the instant anything tried to pump. Cost one confusing shot on
2026-08-17, diagnosed only because the fault appeared immediately after a readiness probe.
Fixed by `ac_dimmer_zc_rearm()`, which the probe now calls on the way out.
**When:** Any time a diagnostic borrows a pin or an ISR from a driver. Hand it back explicitly;
removing your own handler is not the same as restoring theirs.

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
