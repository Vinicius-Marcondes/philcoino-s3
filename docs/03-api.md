# 03 — API contract

**This document is the source of truth for the wire format.** It is hand-synced to one
TypeScript types file in the app and one C serialiser in the firmware. Change one, change all
three, in the same commit.

Base URL: `http://philcoino-s3.local` (mDNS hostname `philcoino-s3`, service `_http._tcp`,
port 80).

> The name is `philcoino-s3`, not `philcoino`, and the reason is worth knowing. Something else
> on the network already answered to the bare name, so Bonjour's conflict resolution renamed the
> device to `philcoino-2.local` at boot. The machine was then unreachable under the name every
> client had been told to use — **silently**, because the rename happens device-side and nothing
> reports it. If a `.local` name ever stops working, check what the service record actually
> points at before suspecting the client:
>
> ```sh
> dns-sd -L "Philcoino Espresso" _http._tcp local
> ```

No authentication, no TLS, no versioning. Local network only, one user. JSON throughout,
`Content-Type: application/json`.

**Everything under `/api/` is this contract; everything else is the web UI.** The firmware
serves a client-rendered SPA from its `web` partition, so any non-API path returns
`index.html` with status 200 so the client-side router can handle it. An unmatched path that
*does* start with `/api/` still returns a JSON 404 — a client expecting an object must never be
handed HTML. See `docs/04-app.md`.

## Conventions

- Temperatures are °C, floats.
- Weights are grams, floats.
- Durations in a request body are **seconds**; durations in telemetry are **milliseconds**.
- Percentages are integers 0–100.
- `heater` duty is a float 0.0–1.0.
- Unknown fields in a request body are ignored. Missing fields in `PATCH` are left unchanged.
- Errors return a non-2xx status and `{"error":"<message>"}`.

---

## REST

### `GET /api/state`

Full snapshot. Identical in shape to a telemetry frame — see [below](#telemetry-frame).

### `GET /api/config`

> The response below shows a **calibrated** machine. Three of these fields are
> per-machine measurements and ship as "uncalibrated" from the factory, because
> inheriting someone else's calibration is worse than having none:
> `brew_offset_c` and `steam_offset_c` default to **0.0**, and `scale_factor` to
> **1.0** (not 0 — weight is derived by dividing by it). Everything else
> defaults to the value shown.
>
> `stop_lead_g` is deliberately **not** in that list. It is not calibration —
> it is plumbing draining after the pump quits, and defaulting it to 0 would
> mean every machine pours long until somebody tuned it.

```json
{
  "brew_setpoint_c": 93.0,
  "steam_setpoint_c": 130.0,
  "brew_offset_c": -2.5,
  "steam_offset_c": 0.0,
  "pump_cap_pct": 90,
  "pump_min_pct": 50,
  "preinfusion_pct": 55,
  "preinfusion_s": 6.0,
  "extract_pct": 80,
  "shot_target_g": 36.0,
  "shot_target_s": 30.0,
  "scale_factor": 412.7,
  "scale_offset": 192605,
  "stop_lead_g": 2.0,
  "pid_steam_kp": 0.05,
  "pid_steam_ki": 0.0004,
  "pid_steam_kd": 0.80,
  "pressure_offset_mv": 250.0,
  "pressure_scale_mv_bar": 145.03,
  "pressure_offset_bar": -1.0,
  "preinfusion_bar": 3.0,
  "extract_bar": 9.0,
  "pump_flow_at_zero": 0.2225,
  "preinfusion_flow_mls": 3.0,
  "soak_flow_mls": 0.0,
  "extract_flow_mls": 3.0,
  "preinfusion_ramp_s": 5.0,
  "extract_ramp_s": 0.0,
  "ramp_curve": 3,
  "steam_fill_pct": 0,
  "steam_fill_on_bar": 1.5,
  "steam_fill_dose_s": 1.5,
  "steam_fill_max_s": 60.0,
  "cooldown_lead_s": 10.0,
  "steam_timeout_s": 900.0
}
```

| Field | Meaning |
| --- | --- |
| `brew_setpoint_c` | Target for brew mode, measured on the bottom sensor. Clamped to **20–100**, and 100 is also the `overtemp_brew` cutoff — unlike the steam setpoint, no margin is reserved. A step to the top of the range overshoots into the fault; see [05-control](05-control.md). |
| `steam_setpoint_c` | Target for steam mode, measured on the top sensor. **Defaults to 130**, giving 10 °C under the 140 °C cutoff — the PID controls on this same probe in steam mode, so its overshoot counts against its own limit. |
| `brew_offset_c` | Subtracted from the raw bottom-sensor reading before anything sees it. **Signed, clamped to ±20** — a probe reading LOW needs a negative offset. |
| `steam_offset_c` | Same, for the top sensor |
| `pump_cap_pct` | Hard ceiling on pump power. **Read-only at 90** — writes are clamped. |
| `pump_min_pct` | Below this the ULKA buzzes without moving water. **50** for this pump — the usable range is 50–90, not 0–90. Any non-zero request below it is raised to it; 0 means off. **Under pressure control it rounds DOWN to off instead**, and that interacts badly with the soft start: a flow restriction permits ~28 % at 0 bar, which is under this floor, so the applied duty is 0 — and with the pump off the pressure cannot rise to lift the cap. It **latches off**. `extract_flow_mls` then aborts the shot with `no_progress` after 15 s; `preinfusion_flow_mls` runs the phase silently with a dead pump. Lower this before enabling either. |
| `preinfusion_pct` | Pump power during preinfusion |
| `preinfusion_s` | Preinfusion duration. **0 means no preinfusion** — the shot starts extracting on the first tick, and the soak goes with it. |
| `soak_s` | **The soak**: a dwell between preinfusion and extraction with the pump off, letting the water spread through the puck before pressure arrives. 0 removes the phase and restores the old two-phase shot. **Defaults to 4.** Clamped to 30 s — half of `preinfusion_s`'s range, because the no-progress guard is suspended for the soak's whole length and `SHOT_PROGRESS_MS` is 15 s. Turning preinfusion off takes the soak with it: a dwell with nothing to dwell after is just a delayed start against a dry puck. |
| `extract_pct` | Pump power during extraction proper |
| `shot_target_g` | Default target for brew-by-weight, used when `/api/shot/start` omits `target` |
| `shot_target_s` | **Unused.** Brew-by-time was dropped. Retained only because `config_store` falls back to defaults when the stored blob changes size, and removing a field would silently wipe someone's scale calibration on the next boot. |
| `scale_factor` | HX711 counts per gram, set by calibration |
| `scale_offset` | Tare point in raw counts. Writable, so a calibration can be backed up and restored over the API instead of needing the scale emptied and re-tared. |
| `pid_steam_kp/ki/kd` | PID gains used in **steam mode**, separate from the brew set. Only `kd` differs, and it is **double** the brew value: steam overshoot is stored-energy coast, and derivative action is what cuts the heater early enough to absorb it. See [05-control](05-control.md). |
| `stop_lead_g` | Stop this many grams early to account for drip after shutoff. **Defaults to 2.0**, measured with a puck — see [the drip allowance](#the-drip-allowance). |
| `pressure_offset_mv` | Millivolts at the ADC pin at 0 bar. Nominally **250** — the sensor's 0.5 V live zero through a 2:1 divider. Trim it from `pressure_mv` with the machine at rest. |
| `pressure_offset_bar` | Signed correction **added after** the electrical conversion and filter. This machine's transducer reads 6 bar when the group gauge reads 5, so it defaults to **−1.0**. It is writable and clamped to ±2 bar; use −1.0 for a one-bar high reading. |
| `preinfusion_bar` | Target pressure during preinfusion. **0 means off** — that phase runs open-loop on `preinfusion_pct` instead. Sentinel rather than a flag, matching `preinfusion_s`. |
| `soak_bar` | Target pressure during the soak. **0 — the default — means the pump is simply OFF for the duration**, which is the usual choice and the point of the phase. Above 0 it holds that pressure instead, keeping the puck loaded while it wets. Same sentinel and same cap as the two below. |
| `extract_bar` | Target pressure during extraction. **0 means off** → `extract_pct`. **Both default to 0**: a machine gaining this firmware keeps pulling exactly the shots it pulled before until someone enables the loop. Capped at 10, which is where the overpressure taper begins. |
| `preinfusion_flow_mls` / `soak_flow_mls` / `extract_flow_mls` | **Flow restriction per phase, ml/s** — Gaggiuino's `preinfusionPressureFlowTarget` and `tpProfilingFlowRestriction`, both **3.0** in their default profile. **0 means unrestricted, and 0 is the default.** This is what stops the pump slamming: unrestricted, the control law returns full duty whenever the target is more than ~3.75 bar away, which at the start of a shot it always is. **Note what it limits** — the flow is modelled from the stroke count and knows nothing about this machine's 5-bar shower spring, so below that spring it is a *stroke-rate* limit, not millilitres into the cup. Capped at 15, which is above anything this pump can deliver. See [05-control](05-control.md). |
| `preinfusion_ramp_s` / `extract_ramp_s` | **Ramp the pressure target into that phase** over this many seconds instead of stepping to it. **0 = step, and 0 is the default** — the behaviour before this existed. Each ramp starts from the pressure actually in the group when the phase began, not from zero, which is what keeps the soak→extraction ramp continuous. Only these two boundaries ramp; the soak is a dwell. Capped at 15 s. |
| `ramp_curve` | Ramp shape, Gaggiuino's `TransitionCurve` numbering: **0** ease-in-out, **1** ease-in, **2** ease-out, **3** linear, **4** instant. **Defaults to 3 (linear), not upstream's 2.** Theirs ramps into extraction from a pressurised soak across ~3 bar; the ramp that matters here is into preinfusion from atmosphere across more than 6, and over that distance ease-out front-loads the climb — the exact thing being calmed down. Out-of-range values are clamped back to 3 rather than silently behaving as ease-in-out. |
| `pump_flow_at_zero` | Millilitres the pump delivers per stroke at 0 bar. **Per-pump, and the flow model is meaningless without it.** Ships as Gaggiuino's ULKA figure of 0.2225 — a placeholder, not a calibration. Range 0.210–0.310. |
| `pressure_scale_mv_bar` | Millivolts at the ADC pin per bar. Nominally **145.03** — 4000 mV over 13.79 bar, halved by the divider. Trim it from the *measured* resistors: `290.06 × R2/(R1+R2)`. Neither constant needs a reference gauge. |
| `steam_fill_pct` | **Steam water fill** — Gaggiuino's DreamSteam, see [05-control](05-control.md#steam-water-fill). Pump power for one injection while steaming. **0 means off, and 0 is the default.** Deliberately allowed *below* `pump_min_pct` and clamped only against `pump_cap_pct`: under cycle-skipping a low percentage is fewer full-energy strokes rather than weak ones, so 3 % is a real ~0.4 ml/s trickle. Upstream's value is 3. |
| `steam_fill_on_bar` | Inject when the **settled** pressure is below this. **Must be measured, not copied.** It is a statement about saturation pressure at your steam setpoint: at 130 °C a sealed boiler sits near 1.7 bar, so Gaggiuino's 2.0 — which belongs to their ~155 °C setpoint — would inject into an idle machine. Read the pressure sealed at setpoint, then with the steam tap open, and set this between the two. Defaults to **1.5**, which leaves only ~0.2 bar under saturation at a 130 °C setpoint — a thin margin, and the first number to drop if injection ever fires on a sealed boiler. Capped at 10. |
| `steam_fill_dose_s` | How long one injection runs. Each dose is followed by a fixed 2 s settle window, because the transducer sits between pump and boiler and reads pump *discharge* while the pump runs. Default **1.5**, range 0.2–5.0. |
| `steam_fill_max_s` | Cumulative pump-on budget for one steam session, reset on leaving steam mode. Upstream has no such bound; this machine has **no water-level sensor**, so nothing else stops the pump emptying the tank into a boiler that is boiling it away. When spent, injection stops for the rest of the session — steaming continues, and this is **not** a fault. Default **60**, capped at 180. |
| `cooldown_lead_s` | How far ahead, in seconds, [`POST /api/cooldown`](#post-apicooldown) predicts the brew probe. The flush stops once `brew_c + rate × cooldown_lead_s` reaches `brew_setpoint_c`, and the probe's own lag carries it the rest of the way. **Raise it if the probe undershoots setpoint after a cooldown; lower it if the flush stops while the boiler is still well above.** 0 stops exactly when the probe reads setpoint. Default **10**, clamped 0–30 — **not yet tuned on hardware.** |
| `steam_timeout_s` | **Read-only, and not a config field at all** — it is the firmware's `SAFETY_STEAM_IDLE_MS`, the dwell in steam mode after which `steam_forgotten` latches. It rides on this payload so a client can *state* the limit instead of hard-coding it; a client that prints the figure itself will be wrong the next time the interlock is retimed. Writes are ignored, not clamped: `PATCH` has no key for it. |

### `PATCH /api/config`

Partial update. Send only the fields you want changed. Persists to NVS and returns the full
config as `GET /api/config` would.

```json
{ "brew_setpoint_c": 94.0, "brew_offset_c": -2.0 }
```

Values are clamped to sane ranges rather than rejected. `pump_cap_pct` cannot be raised above
90 by any request. `steam_timeout_s` is not settable at all — it is a compile-time safety
constant that this endpoint reports and silently ignores on write.

> Writing config commits to NVS, which disables the flash cache for tens of milliseconds. This
> is safe by design — see the IRAM discussion in [02-firmware](02-firmware.md) — but avoid
> writing config on every slider tick. The app debounces.

### `POST /api/mode`

```json
{ "mode": "idle" }
```

One of `idle`, `brew`, `steam`. Returns `409` if a fault is latched.

`cooldown` and `manual` are not settable here — each has its own endpoint, because each runs an
actuator and must be asked for explicitly rather than arrived at by a mode change.

**Switching out of steam with a hot boiler is allowed** and does not fault. The relaxed
over-temperature ceiling is keyed to the boiler, not the mode, and stays in force until the
boiler comes back under 95 °C.

### `POST /api/shot/start`

```json
{ "by": "weight", "target": 36.0 }
```

**Stopping is by weight only.** Brew-by-time was dropped: a shot is defined by what is in the
cup, not by how long the pump ran. `by` is still accepted, but any value other than `"weight"`
returns `400` rather than quietly doing something else. `target` is grams; if omitted,
`shot_target_g` is used.

Requires mode `brew`; returns `409` otherwise, and `409` if a shot is already running or a fault
is latched. Returns `500` if the scale is not reporting — weight is the only stop condition, so
without it the shot could only end on the timeout.

The shot captures its own starting weight rather than taring, so **a cup already on the scale
does not count toward the target**. This is not a real tare: a tare writes `scale_offset` to
NVS, and nothing here needs to outlive the shot.

```json
{
  "ok": true,
  "by": "weight",
  "target": 36.0,
  "stop_at": 34.0,
  "temp_ok": true,
  "warning": null
}
```

`stop_at` is `target - stop_lead_g` — where the pump actually cuts out. With the default
2 g lead, a 36 g target cuts at 34 g. See
[the drip allowance](#the-drip-allowance) below.

**Off temperature warns, it does not block.** If the boiler is more than 3 °C from setpoint the
shot still starts, with `temp_ok: false` and a `warning` string. Refusing to pull a shot is the
more obstructive failure during commissioning.

#### Endings

A shot ends for one of five reasons, reported as `shot.last_end` in telemetry:

| `last_end` | Meaning |
| --- | --- |
| `target` | The cup reached `stop_at`. The only good ending. |
| `timeout` | **60 s safety abort.** A real espresso is 25–35 s, so this only fires on a fault — but without it a scale that stops reporting would leave the pump running until the tank empties. |
| `no_progress` | **Pumping, but the cup is not filling** — no 1 g gain within 15 s of extraction. Preinfusion is exempt, since a dry puck legitimately gives up nothing. This is the guard that catches a detached load cell, a dead cell, a missing cup or an empty tank. Measured on hardware: fires 15–30 s in, against a 60 s ceiling. |
| `scale_stalled` | The reading was bit-identical for 5 s. **Narrow** — it only catches a reading that stops arriving at all, e.g. the HX711 losing power. It does **not** catch a detached load cell; see the warning below. |
| `stopped` | The operator called `/api/shot/stop`, or left brew mode. |
| `fault` | An interlock latched. |

### `POST /api/shot/stop`

Ends the current extraction and sets pump power to 0. Idempotent — stopping when no shot is
running succeeds and does nothing.

### Why the scale is not trusted

Weight is the only thing that can end a shot normally, so the guards around it are physical
rather than electrical. Both were added after hardware runs defeated the first design.

**A detached load cell is invisible electrically.** The HX711 stays powered and keeps converting
a floating input into plausible, jittering numbers — measured at 113 counts of noise against a
live cell's 146. Nothing freezes, nothing goes out of range. The original liveness check looked
for a frozen value and saw a perfectly healthy sensor; the shot simply never reached target and
ran until a host-side abort stopped it at 22 s. `no_progress` exists for this.

**A disturbance reads as coffee.** Reaching for the scale mid-shot added ~7 g inside one 250 ms
tick, and the shot reported `target` two seconds early. So weight changes faster than
**12 g/s** — about 2.6× the measured 4.64 g/s maximum flow — are clipped to what the pump could
actually have poured. The sign is kept when clipping: clamping negatives to zero would let
symmetric sensor noise ratchet upward and manufacture the very progress `no_progress` is
watching for.

This is why telemetry carries both `delivered_g` and `net_g`. On a clean shot they agree; the
gap between them is the size of whatever disturbed the cell.

### The drip allowance

`stop_lead_g` exists because the pump stopping is not the coffee stopping. Left uncorrected, a
36 g shot pours long by however much the group drains afterward.

**It depends on whether a puck is fitted, and the difference is about 2×:**

| | Drip after shutoff |
| --- | --- |
| Free flow, no puck | **4.04 g** — measured: cut at 80.61 g, settled at 84.65 g |
| **With a puck** | **~2 g** — how the machine actually runs |

A puck holds water back rather than letting the group free-drain. So the shot stops at
`target - stop_lead_g` and **`stop_lead_g` defaults to 2.0** — the puck figure. Using the
free-flow 4 g would leave every real shot about 2 g light, which is the same error as having no
allowance at all, just in the other direction.

It also **scales with flow rate**: 4 g came from 4.64 g/s, and a slower extraction drips less
again. One constant is the right MVP answer and still an approximation.

Re-tune over `PATCH /api/config` — no reflash needed. The allowance is capped at half the target
internally, so a large lead against a small target cannot stop the pump before anything pours.

### `POST /api/cooldown`

Pumps cold water through a steam-hot boiler until it can brew again. **Single-boiler machines
have to do this** — there is no way to get from steam temperature to brew temperature quickly
except by moving water through the boiler.

Explicitly requested, never automatic. The pump does not start on its own.

```json
{ "ok": true, "cooling": true, "brew_c": 118.4, "target_c": 93.0, "lead_s": 10.0, "pump_pct": 80, "max_s": 90 }
```

Returns `cooling: false` and does nothing if the boiler is within **3 °C** of brew setpoint — not an
error, just nothing to do, and running the pump anyway would waste water and overshoot downward.
`409` if a fault is latched or a cooldown is already running.

`target_c` is `brew_setpoint_c`; `pump_pct` is what will actually run (`extract_pct` after the
pump floor and cap).

While it runs, `mode` reports `cooldown` and the heater is forced off. It ends one of four ways:

| Ending | When | Then |
| --- | --- | --- |
| **Predicted** | `brew_c + rate × cooldown_lead_s ≤ brew_setpoint_c`, where `rate` is the smoothed cooling rate in °C/s. Armed after 2 s. | **`brew`** if it was started from `brew` or `steam` — the PID takes over and holds setpoint. `idle` if it was started from `idle`. |
| Reached | `brew_c ≤ brew_setpoint_c` — the backstop, and the whole law when `cooldown_lead_s` is 0 | same as above |
| Hard cap | **90 s** | `idle` |
| Stall abort | no 2 °C drop in **20 s** — a dry tank or a blocked line | `idle` |

**Why a prediction.** The brew probe trails the water, so when the pump stops it keeps falling
by roughly *rate × lag*. Stopping when it reads setpoint lands well under it, and no fixed margin
fixes that because the coast scales with the rate. See [05-control](05-control.md#cooldown).

**Why it ends in `brew`.** Pressed from brew or steam, it was pressed in order to brew. An
undershoot then costs a short reheat by the brew PID rather than a trip back to the mode switch.
Pressed from `idle` it returns to `idle`, so a flush never leaves the heater holding a boiler
nobody asked to heat — brew mode has no forgotten-machine timeout. The two failure endings go to
`idle` as well: something is wrong with the water path, and the heater stays off.

**The brew ceiling re-arms at the landing.** A cooldown holds the relaxed 140 °C brew-probe
ceiling, which normally lasts until the boiler is under 95 °C. After a landing it re-arms as soon
as the probe reaches `brew_setpoint_c` instead. Otherwise, with a setpoint of 95–100 °C, the PID
would hold the boiler above 95 °C indefinitely and brew would run on the 140 °C ceiling.

The stall abort is the M5 lesson: a cap alone is not a supervisor.

**Expect a lot of water.** Cooling ~25 °C takes 100–200 ml on measured figures. That is inherent
to a 100 ml single boiler.

> You do **not** have to run this to leave steam mode. The relaxed over-temperature ceiling
> follows the boiler rather than the mode, so switching to `brew` or `idle` with a hot boiler is
> legal and simply lets it cool on its own. Cooldown makes that fast.

### `POST /api/pump`

```json
{ "pct": 45 }
```

Manual pump power, for flushing and for testing. Clamped to `pump_cap_pct`. Ignored during an
active shot, which owns the pump — ignored by the machine rather than rejected here, so a
request racing the end of a shot cannot slip between the two checks.

Ignored for the same reason during a **cooldown**, and in **steam mode when `steam_fill_pct` is
non-zero** — the fill cycle re-asserts the pump every control tick, so a manual percentage would
be overwritten within 250 ms and only look like it worked. With the fill off, which is the
default, manual pumping in steam works normally; that is what commissioning
`steam_fill_on_bar` needs.

### `POST /api/pump/cal/start`, `POST /api/pump/cal/stop`

The pump-flow calibration window, which is how `pump_flow_at_zero` gets measured. The procedure
and the arithmetic are in [05-control](05-control.md#calibrating-the-flow-model).

**Neither of these runs the pump.** The window only marks the span of time the machine measures
over — the operator starts the water with `/api/pump`, or a shot does. That is why one may be
opened during an active shot, and why nothing here touches an actuator.

`start` answers `{"ok": true}`, or **500** when the scale is not reporting: a window is a weight
gain, so there is nothing to measure without one. Opening a window discards any window already
open.

`stop` closes it and answers what it measured:

```json
{
  "ok": true,
  "seconds": 20.4,
  "strokes": 1093,
  "ml_modelled": 138.42,
  "g_measured": 149.80,
  "mean_bar": 6.94,
  "suggest": 0.2327,
  "model_changed": false
}
```

**409** when no window is open.

`suggest` is the `pump_flow_at_zero` that would have made `ml_modelled` and `g_measured` agree.
It is **not saved** — PATCH it yourself once a human has read the numbers it came from, and
expect the stored value to come back clamped if it falls outside the config range.

`suggest` is **null** when the window cannot be fitted: no strokes, or `model_changed`.
`model_changed` means `pump_flow_at_zero` changed while the window was open, which makes
`ml_modelled` a mixture of two models. The usual cause is saving a previous suggestion while a
second window is still running. Start again.

### `POST /api/heater`

```json
{ "duty": 0.40, "seconds": 120 }
```

**Open-loop heater at a fixed duty**, for step tests and for driving a known power while
exercising interlocks. The controller is bypassed; the safety layer is not.

Deliberately fenced, because it is a hole in the control loop:

- `duty` 0.0–1.0; anything outside returns `400`
- `seconds` is **capped at 300** and the run **expires on its own**, so a dropped connection
  cannot leave the element on
- only from `idle` (or from `manual` itself) — returns `409` from brew or steam, so open-loop
  power cannot silently replace a running control loop
- `409` if a fault is latched
- every interlock still gates it, and the heater-task deadman still applies
- `{"duty":0,"seconds":0}` cancels immediately

While active, `mode` reports `manual` so the app can show it plainly.

### `POST /api/scale/tare`

Zeroes the scale. Averages several readings, so it takes a moment.

### `POST /api/scale/calibrate`

```json
{ "known_g": 100.0 }
```

Place a known mass on the scale first. Computes and stores `scale_factor`. Returns the updated
config.

### `POST /api/fault/clear`

Clears a latched fault and returns to `idle`. Returns `409` if the condition that caused the
fault is still present — a thermocouple that is still open cannot be cleared past.

---

## Firmware updates

Both halves of what is on the machine can be replaced over the air: the **app** at `/api/ota`
and the **web UI** at `/api/ota/web`. They are not the same operation and the differences are
not cosmetic — see each below.

### `GET /api/ota`

```json
{
  "running": "ota_0",
  "next": "ota_1",
  "state": "valid",
  "project": "philcoino",
  "version": "1.0.0+750b273",
  "idf": "v6.0.2",
  "built": "Aug 22 2026 16:56:41",
  "slot_bytes": 3145728,
  "web_bytes": 2097152,
  "web_used": 336842,
  "web_ok": true
}
```

`version` is the firmware's own version, from `firmware/version.txt`, with the commit it was
built from appended — and `-dirty` after that when the tree had uncommitted changes, meaning the
image corresponds to no commit at all. Builds from before this scheme report a bare git hash like
`478d88b`. See [08-releases](08-releases.md).

This is also the only endpoint that answers **what is on this machine**, which is why the client
fetches it once on connect and shows it under Settings → About beside its own build. It is not
polled: nothing here changes without a reboot.

`state` is the running image's rollback status: `valid` once confirmed, `pending_verify` in the
window between boot and confirmation, and `unknown` for an image flashed over serial, which has
no `otadata` entry at all. `next` is the slot the next upload lands in.

The `web_*` fields describe the UI partition, reported here because the two are updated
separately and therefore drift apart — which is exactly the thing worth being able to see.
`web_ok` is false when the partition will not mount **or** mounts but holds no `index.html`; a
freshly formatted partition mounts perfectly and serves nothing.

### `POST /api/ota`

Body is the **raw `.bin`**, `Content-Type: application/octet-stream`. Not multipart — there is
nothing to name and nothing else to send, and `curl --data-binary` puts the file on the wire
as-is.

```sh
curl -X POST -H 'Content-Type: application/octet-stream' -H 'Expect:' \
     --data-binary @firmware/build/philcoino.bin \
     http://philcoino-s3.local/api/ota
```

> `-H 'Expect:'` matters. curl adds `Expect: 100-continue` for bodies over 1 MB, the firmware
> never answers it, and curl waits out its full second before sending. The image is around
> 950 KB today. `./pc ota` does all of this for you.

```json
{ "ok": true, "slot": "ota_1", "bytes": 963536, "reboot_in_ms": 1000 }
```

The response is sent first and the reboot follows a second later, so the client sees the result
rather than a dropped socket.

**`409` — the machine must be idle.** Not brewing, steaming, cooling down, faulted or in manual,
and no shot running. The error names the mode it found (`{"error":"machine is in steam, must be
idle"}`), because steaming, cooling down and sitting on a latched fault call for three different
things to do about it. This is not about the write, which lands in the slot that is *not*
executing; it is that the update ends in a reboot, and a reboot mid-extraction drops the pump
and the heater in the middle of a shot.

**`400`** — empty body, larger than the slot, not an ESP32 image, no IDF app descriptor, or an
image whose `project_name` is not `philcoino`. All four are checked from the first 4 KB
**before anything is erased**, so a mistyped `--data-binary @web.bin` leaves the standby slot
intact. A `400` from `esp_ota_end` means the bytes arrived corrupt.

**The rest of the API stalls for the duration.** `esp_http_server` runs a single task, so for
the ~10–20 s of the upload `/api/state`, the web UI and the `/ws` telemetry push all wait.
Telemetry blocks rather than dropping frames and resumes afterwards. Requiring an idle machine
is what makes that acceptable.

### `POST /api/ota/web`

Body is the **whole 2 MB SPIFFS image** (`firmware/build/web.bin`), raw. `./pc ota --web-only`
does it for you.

```json
{ "ok": true, "bytes": 2097152, "used": 336842, "reboot": false }
```

**No reboot.** This is a data partition — the filesystem is unmounted, rewritten and remounted
in place. Rebooting an espresso machine to change a stylesheet would be absurd, and the ~40 s
this takes is not a good moment to drop the boiler.

**There is no standby copy.** Unlike the app, which lands in the slot that is *not* executing,
this overwrites the only web image there is. A failed write leaves the UI answering 503 until
you push again — which the API and the machine survive untouched by design (see
`docs/02-firmware.md`), and which a second `./pc ota --web-only` fixes without a cable.

**The whole 2 MB goes over the wire.** `spiffsgen` writes a magic into every block, so there is
no all-`0xFF` tail to trim: the image is genuinely 2 MB even though only ~330 KB of it is files.

**`400`** — anything other than exactly 2,097,152 bytes (a truncated upload, or the wrong file),
or a body starting with the ESP image magic, which means the firmware was posted here by
mistake. Both are checked before a single sector is erased. After the write, an image that
does not mount as SPIFFS or mounts without an `index.html` also returns `400` — but by then the
old UI is gone, so that one is a report, not a rescue.

**`409`** — same idle requirement as the app update. Not for the write, which is harmless, but
because erasing 2 MB stalls the flash cache in bursts and core 0 is running the control loop out
of that same flash.

### Rollback

A new image boots on probation and confirms itself at the end of `app_main`, once storage, the
HAL, the machine and the HTTP server are all up. An image that cannot get that far aborts,
resets, and the bootloader puts the previous firmware back — no timeout, no intervention. What
this does *not* catch is a bug that only appears minutes in. See `docs/02-firmware.md`.

---

## WebSocket

`ws://philcoino-s3.local/ws`

**Server-push only.** The server sends telemetry at 10 Hz; the client sends nothing but
protocol-level pongs. Commands go over REST. This keeps the firmware trivial — no request
correlation, no RPC framing, no command parsing on the socket.

At most **17 concurrent clients**. `max_open_sockets` is 20 with 3 reserved internally by the
server, which in turn requires `CONFIG_LWIP_MAX_SOCKETS=24` — `httpd_start()` rejects the whole
config if `max_open_sockets` exceeds the lwIP pool minus 3. The least-recently-used connection
is purged when an eighteenth connects.

> That pool was 10 (7 usable) until the web UI arrived, and the limit was not academic. A
> browser opens several parallel connections for the page and its assets, so one client loading
> the UI could fill the pool — and the LRU victim is whichever quiet server-push telemetry socket
> has gone longest without a byte, i.e. a *second* browser sitting on the Live screen. **Do not
> shrink this**; the argument was originally phrased around a phone, and dropping the native app
> did not remove the problem, it only renamed the victim. See `docs/02-firmware.md`.

### Telemetry frame

```json
{
  "t": 184320,
  "mode": "brew",
  "fault": null,
  "sim": false,
  "brew_c": 93.1,
  "steam_c": 118.4,
  "brew_raw_c": 95.6,
  "steam_raw_c": 118.4,
  "setpoint_c": 93.0,
  "heater": 0.42,
  "pump_pct": 80,
  "pump_applied_pct": 68,
  "weight_g": 18.24,
  "flow_gs": 1.82,
  "pressure_bar": 8.97,
  "pressure_mv": 1551,
  "pressure_target_bar": 9.0,
  "pump_flow_mls": 2.14,
  "pump_cal": null,
  "steam_fill": false,
  "steam_fill_s": 0.0,
  "shot": {
    "active": true,
    "phase": "extracting",
    "elapsed_ms": 12300,
    "preinfusion_ms": 10000,
    "extraction_ms": 2300,
    "by": "weight",
    "target": 36.0,
    "delivered_g": 18.24,
    "net_g": 18.24,
    "disturbed": false,
    "temp_ok": true,
    "last_end": "target"
  }
}
```

| Field | Type | Meaning |
| --- | --- | --- |
| `t` | int | Milliseconds since boot. Monotonic; use it to order frames and detect gaps. |
| `mode` | string | `idle`, `brew`, `steam`, `cooldown`, `manual` (open-loop heater), or `fault` |
| `fault` | string \| null | Fault code when latched, otherwise `null` |
| `sim` | bool | **True when the peripherals are simulated.** The app must show this prominently — a plausible 93 °C that is actually a simulation is dangerous on a machine that heats water. |
| `brew_c` | float | Bottom sensor, **offset applied** |
| `steam_c` | float | Top sensor, **offset applied** |
| `brew_raw_c` | float | Bottom sensor, **uncorrected**. For calibrating `brew_offset_c` against a reference thermometer without zeroing and restoring the offset. |
| `steam_raw_c` | float | Top sensor, uncorrected |
| `setpoint_c` | float | Active target for the current mode |
| `heater` | float | Duty 0.0–1.0 |
| `pump_pct` | int | Pump power the current phase **commanded**. Flat across a phase; under pressure control it is *not* what the pump did. |
| `pump_applied_pct` | int | **Peak** pump power actually applied since the previous telemetry frame, after the control law, the min/cap window and the overpressure taper. Peak rather than instantaneous because `pump_task` runs at 100 Hz and telemetry at 4 — a point sample aliases and can miss the opening. **This is the one to plot.** |
| `weight_g` | float | Filtered scale reading |
| `flow_gs` | float | Grams per second, derived |
| `pressure_bar` | float \| null | Final pressure after the persisted signed `pressure_offset_bar` correction. It is the value used by pressure control, flow, taper and safety. **`null` when the transducer is not reporting** — disconnected, unpowered, or the divider has failed. Null rather than 0, because 0 bar is a legitimate reading on an idle machine and a numeric fallback could not be told apart from a working sensor at rest. A missing sensor is a **state, not a fault**: the machine keeps running open-loop and no banner is raised. |
| `pressure_target_bar` | float | What the pump loop is holding to, for whichever phase `shot.phase` reports. **0 means open loop** — no shot running, or that phase has no target. Note it reads 0 on both sides of a default soak, which is why `shot.phase` exists rather than leaving a client to infer the profile from this. |
| `pump_flow_mls` | float | Millilitres per second, **modelled** from the pump's stroke count and the pressure, not measured — there is no flowmeter. It is what the controller runs on; do not present it as a gauge. |
| `pump_cal` | object \| null | The open calibration window, or **null when none is running** — which is nearly always, so the frame does not grow in the common case. Fields: `seconds`, `strokes`, `ml_modelled`, `g_measured`, `mean_bar`, `suggest` (float \| null), `model_changed` (bool) — the same values `/api/pump/cal/stop` returns, updating live. |
| `steam_fill` | bool | **True only while the pump is actually injecting** during steam. False most of the time even when the feature is working, because every dose is followed by a settle window. Always false when `steam_fill_pct` is 0. |
| `steam_fill_s` | float | Seconds of pump-on already spent from this steam session's budget (`steam_fill_max_s`). Resets on leaving steam mode. **Steps at the end of each dose** rather than ramping through one — the credit is booked when the dose finishes. |
| `pressure_mv` | int | Millivolts at the ADC pin, uncorrected. For calibrating the two constants above, the same job `brew_raw_c` does for the temperature offsets. **Always present, even when `pressure_bar` is null** — it is what tells you why the reading is being rejected. Under 50 or over 2400 mV is outside what a working sensor can produce. Readings under the 0-bar zero are normal while the pump fills an empty line: stroke ripple troughs sit there. |
| `shot.active` | bool | Whether an extraction is running |
| `shot.phase` | string | Where the shot is in the profile: `idle`, `preinfusion`, `soak`, `extracting`, or `done`. The soak is the one worth naming on screen — the pump is off and the pressure is falling on purpose, which from outside is indistinguishable from a machine that has stopped. |
| `shot.elapsed_ms` | int | Total, in milliseconds. **Freezes at the ending** and keeps reporting the finished shot until the next one starts; 0 only before the first shot. A shot timer that blanks the moment the pump stops erases the number at the one instant anybody wants to read it. |
| `shot.preinfusion_ms` | int | The whole pre-extraction block, **soak included**. Same freeze. |
| `shot.extraction_ms` | int | Extraction proper. `preinfusion_ms + extraction_ms == elapsed_ms` exactly — the second is derived by subtraction, not recomputed from config, so config PATCHed mid-shot cannot move a boundary already gone past. |
| `shot.by` | string | Always `weight` |
| `shot.target` | float | Grams asked for — **not** the early-stop point. That is `target - stop_lead_g`. |
| `shot.delivered_g` | float | Grams since the shot's own zero, accumulated tick by tick with each step clipped to what the pump could have poured. **FREEZES at the ending** — `shot_update()` returns early once the shot is inactive — so it is the weight at the cut. |
| `shot.net_g` | float | What the scale literally says, relative to the shot's zero: one subtraction, recomputed every frame. Equal to `delivered_g` on a clean shot, and the **gap** between them is the size of whatever disturbed the cell. **Keeps moving after the shot ends**, on purpose — watching the drip land is how `stop_lead_g` gets tuned — and reads negative once the cup is lifted. |
| `shot.disturbed` | bool | True once any tick had to be clipped as physically impossible. A shot that was knocked is worth knowing about even though it completed. |
| `shot.temp_ok` | bool | False when the boiler was more than 3 °C off setpoint **at the moment the shot started**. Advisory only. |
| `shot.last_end` | string | Why the last shot ended — see [Endings](#endings). `none` before the first shot. |

`brew_c`/`steam_c` are the **offset-corrected** values — the offset is applied at the point of
reading, so exactly one corrected number circulates through the controller, safety and the app.
The `*_raw_c` pair is reported alongside purely for calibration and for judging sensor noise;
nothing in the control path consumes it.

### Fault codes

| Code | Meaning |
| --- | --- |
| `overtemp_brew` | Bottom sensor above the hard ceiling |
| `overtemp_steam` | Top sensor above the hard ceiling |
| `tc_open_brew` | Bottom thermocouple open circuit |
| `tc_open_steam` | Top thermocouple open circuit |
| `tc_implausible` | Reading ≤ 0 °C, above 300 °C (probe is rated to 250 °C), NaN, or a jump over 50 °C between samples. The **first sample after power-on or a fault clear cannot raise this** — the thermocouple amplifier may not have converted yet, and a not-yet-converted read decodes as a clean 0.00 °C. One 250 ms tick; every other interlock is armed immediately. |
| `tc_stale` | No valid reading for over 2 s |
| `runaway` | Full duty with no temperature rise |
| `steam_forgotten` | Dwell in steam mode longer than `steam_timeout_s` — see [`GET /api/config`](#get-apiconfig). Timed on **time in steam mode**, not on idleness. |
| `overpressure` | Line pressure over the ceiling **continuously for 1.5 s**. Not instant — wetting a dry puck spikes legitimately, and the pump-side taper is easing power off throughout that window. Reaching the fault means the taper is losing. Never fires without a transducer reading. |
| `zc_lost` | No mains zero crossing detected |
| `watchdog` | Control task stopped checking in |

When `fault` is non-null, the heater and pump are off and stay off until
`POST /api/fault/clear`.

---

## mDNS

The device advertises:

- hostname `philcoino-s3` → resolvable as `philcoino-s3.local`
- service `_http._tcp` on port 80
- TXT records: `fw` (firmware version, same string as `/api/ota`), `dev` (`philcoino-s3`)

The client needs no discovery code and does not use this: the machine serves the page, so the
browser already knows the host it loaded from. mDNS is for getting there in the first place —
typing `philcoino-s3.local` into a browser, or pointing a bench script or the dev proxy at it.
Whether the name resolves is the *client's* business; see the resolver note in
[04-app](04-app.md).

## Keeping the three copies in sync

Three copies, not two: this document, the C serialiser, and the TypeScript types. Dropping the
native client did not reduce that count — there was never a fourth.

There is no code generation. No off-the-shelf tool generates plain C structs from a TypeScript
or JSON Schema definition, and building one is not worth it for an API this size.

Instead:

- `firmware/components/api/json.c` — carries a comment pointing here
- `app/src/api/types.ts` — carries a comment pointing here
- This document is authoritative when they disagree

**`GET /api/ota` is the exception, and it is two copies rather than three.** It is serialised in
`firmware/components/api/ota.c` — not `json.c` — because it reports partition and image state that
nothing else touches. Its TypeScript side is `OtaStatus` in `app/src/api/types.ts`. Changing it
means editing `ota.c`, `types.ts` and this document; `json.c` is not involved and its absence from
such a commit is not an oversight.

If the contract grows past roughly twenty fields, revisit that decision.

## Recipe execution

See [10-recipes](10-recipes.md) for the versioned recipe object and all numeric bounds.
`POST /api/shot/recipe` starts a recipe; its body is that entire file object, not a recipe id.
It has a dedicated body limit of less than 16384 bytes rather than expanding every small API
request. Returns `400` for malformed/unsupported recipes, `409` unless in brew mode with no
active shot and live pressure/scale sensors, `503` on queue/memory exhaustion, and
`{"ok":true}` when queued. The control task rechecks eligibility. Existing
`POST /api/shot/start` retains its weight-only legacy body and response.

`POST /api/recipe/prepare` accepts `{"brew_c":93}` (20–100 °C), or `{"brew_c":0}` to clear.
Requires brew mode without an active shot (`409` otherwise); returns `{"ok":true}` when
queued. This override lives only in RAM, clears when leaving brew or rebooting, and cannot
start heating from idle. Recipe start atomically applies its own temperature. Preparation
remains after the shot to allow another; legacy start clears it. Off-temperature shots remain
allowed and report `shot.temp_ok=false`.

### `GET /api/journal`, `PUT /api/journal`

```json
{"url":"https://journal.example","token":"pjt_…"}
```

Where the shot journal is, and the device token minted for this machine on the journal's
Account → Devices. **The firmware never uses either**: it opens no connection to anything. It
stores the pair (NVS, its own keys, not the config blob) so every browser that opens the panel
finds them, and the **page** calls the journal with them. See [06-roadmap](06-roadmap.md) for
why the line sits there.

- `PUT` takes both fields, both strings. Valid is **both empty** (unlinked) or **both set**: `url`
  is `http(s)://host[:port][/path]`, at most 128 characters, no query or fragment, one trailing
  slash stripped; `token` is `pjt_` plus 43 base64url characters, the shape the journal mints.
  Half a link is a `400`. Returns the stored pair. It writes NVS, so the client sends it on
  commit, not per keystroke.
- **No authentication, like every route here, so anyone on the Wi-Fi can read the token.** That
  is accepted because the journal scopes it: a token opens the recipe library and shot upload,
  nothing else, and is revoked on the journal's Account page. Do not give it more there.

`GET /api/shot/recipe` returns `{"sequence":1,"recipe":<recipe object>}` or `recipe:null`
for legacy/no shot. Sequence increments for every accepted start and resets on reboot. This
is only the current/most recent execution copy, replaced by the next start: no history list,
no persistent storage. Read it against telemetry's sequence to avoid attaching another shot.

Telemetry adds top-level `prepared_brew_c` (0 when absent) and `flow_target_mls` (0 outside
an active flow step). `shot` adds `sequence`, `recipe_id` (empty for legacy), `step_index`
(-1 for legacy), `step_name`, `step_elapsed_ms` (frozen at ending), and `control`
(`legacy`, `pressure`, `flow`, `soak`). Existing phase and split timers remain. Step identity
survives completion. `pressure_target_bar` means the pressure limit during a flow step.

Recipe endings add `recipe_complete` (final condition reached) and `sensor_lost` (required
feedback unavailable: the scale absent, or pressure implausible for 50 ms of consecutive samples,
not one sample). Target weight and the existing safety endings remain. Recipe shots
require the sensors throughout; the documented legacy pressure-sensor fallback is unchanged.

Request-body receive timeouts return `408` instead of retrying indefinitely, so an incomplete
recipe upload cannot monopolize the HTTP task. Recipe JSON nesting is limited to eight levels
before recursive parsing; embedded JSON NUL is rejected rather than truncating strings.
