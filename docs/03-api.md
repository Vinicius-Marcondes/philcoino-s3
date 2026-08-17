# 03 — API contract

**This document is the source of truth for the wire format.** It is hand-synced to one
TypeScript types file in the app and one C serialiser in the firmware. Change one, change all
three, in the same commit.

Base URL: `http://philcoino.local` (mDNS hostname `philcoino`, service `_http._tcp`, port 80).

No authentication, no TLS, no versioning. Local network only, one user. JSON throughout,
`Content-Type: application/json`.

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

> The response below shows a **calibrated** machine. Four of these fields are
> per-machine measurements and ship as "uncalibrated" from the factory, because
> inheriting someone else's calibration is worse than having none:
> `brew_offset_c` and `steam_offset_c` default to **0.0**, `stop_lead_g` to
> **0.0**, and `scale_factor` to **1.0** (not 0 — weight is derived by dividing
> by it). Everything else defaults to the value shown.

```json
{
  "brew_setpoint_c": 93.0,
  "steam_setpoint_c": 135.0,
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
  "stop_lead_g": 1.4
}
```

| Field | Meaning |
| --- | --- |
| `brew_setpoint_c` | Target for brew mode, measured on the bottom sensor |
| `steam_setpoint_c` | Target for steam mode, measured on the top sensor |
| `brew_offset_c` | Subtracted from the raw bottom-sensor reading before anything sees it |
| `steam_offset_c` | Same, for the top sensor |
| `pump_cap_pct` | Hard ceiling on pump power. **Read-only at 90** — writes are clamped. |
| `pump_min_pct` | Below this the ULKA buzzes without moving water. **50** for this pump — the usable range is 50–90, not 0–90. Any non-zero request below it is raised to it; 0 means off. |
| `preinfusion_pct` | Pump power during preinfusion |
| `preinfusion_s` | Preinfusion duration |
| `extract_pct` | Pump power during extraction proper |
| `shot_target_g` | Default target for brew-by-weight |
| `shot_target_s` | Default target for brew-by-time |
| `scale_factor` | HX711 counts per gram, set by calibration |
| `stop_lead_g` | Stop this many grams early to account for drip after shutoff |

### `PATCH /api/config`

Partial update. Send only the fields you want changed. Persists to NVS and returns the full
config as `GET /api/config` would.

```json
{ "brew_setpoint_c": 94.0, "brew_offset_c": -2.0 }
```

Values are clamped to sane ranges rather than rejected. `pump_cap_pct` cannot be raised above
90 by any request.

> Writing config commits to NVS, which disables the flash cache for tens of milliseconds. This
> is safe by design — see the IRAM discussion in [02-firmware](02-firmware.md) — but avoid
> writing config on every slider tick. The app debounces.

### `POST /api/mode`

```json
{ "mode": "idle" }
```

One of `idle`, `brew`, `steam`. Returns `409` if a fault is latched.

### `POST /api/shot/start`

```json
{ "by": "weight", "target": 36.0 }
```

`by` is `weight` or `time`. `target` is grams or seconds respectively. If `target` is omitted,
the configured default is used.

Requires mode `brew`; returns `409` otherwise. Tares the scale automatically when `by` is
`weight`.

### `POST /api/shot/stop`

Ends the current extraction and sets pump power to 0. Idempotent — stopping when no shot is
running succeeds and does nothing.

### `POST /api/pump`

```json
{ "pct": 45 }
```

Manual pump power, for flushing and for testing. Clamped to `pump_cap_pct`. Ignored during an
active shot, which owns the pump.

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

## WebSocket

`ws://philcoino.local/ws`

**Server-push only.** The server sends telemetry at 10 Hz; the client sends nothing but
protocol-level pongs. Commands go over REST. This keeps the firmware trivial — no request
correlation, no RPC framing, no command parsing on the socket.

At most **7 concurrent clients**. `max_open_sockets` is 10 with 3 reserved internally by the
server, which in turn requires `CONFIG_LWIP_MAX_SOCKETS=16` — `httpd_start()` rejects the whole
config if `max_open_sockets` exceeds the lwIP pool minus 3. The least-recently-used connection
is purged when an eighth connects.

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
  "pump_pct": 68,
  "weight_g": 18.24,
  "flow_gs": 1.82,
  "shot": {
    "active": true,
    "elapsed_ms": 12300,
    "by": "weight",
    "target": 36.0
  }
}
```

| Field | Type | Meaning |
| --- | --- | --- |
| `t` | int | Milliseconds since boot. Monotonic; use it to order frames and detect gaps. |
| `mode` | string | `idle`, `brew`, `steam`, `manual` (open-loop heater), or `fault` |
| `fault` | string \| null | Fault code when latched, otherwise `null` |
| `sim` | bool | **True when the peripherals are simulated.** The app must show this prominently — a plausible 93 °C that is actually a simulation is dangerous on a machine that heats water. |
| `brew_c` | float | Bottom sensor, **offset applied** |
| `steam_c` | float | Top sensor, **offset applied** |
| `brew_raw_c` | float | Bottom sensor, **uncorrected**. For calibrating `brew_offset_c` against a reference thermometer without zeroing and restoring the offset. |
| `steam_raw_c` | float | Top sensor, uncorrected |
| `setpoint_c` | float | Active target for the current mode |
| `heater` | float | Duty 0.0–1.0 |
| `pump_pct` | int | Current pump power |
| `weight_g` | float | Filtered scale reading |
| `flow_gs` | float | Grams per second, derived |
| `shot.active` | bool | Whether an extraction is running |
| `shot.elapsed_ms` | int | Milliseconds since the shot started; 0 when inactive |
| `shot.by` | string | `weight` or `time` |
| `shot.target` | float | Grams or seconds |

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
| `tc_implausible` | Reading ≤ 0 °C, above 300 °C (probe is rated to 250 °C), NaN, or a jump over 50 °C between samples |
| `tc_stale` | No valid reading for over 2 s |
| `runaway` | Full duty with no temperature rise |
| `steam_forgotten` | Steam mode idle over 10 minutes |
| `zc_lost` | No mains zero crossing detected |
| `watchdog` | Control task stopped checking in |

When `fault` is non-null, the heater and pump are off and stay off until
`POST /api/fault/clear`.

---

## mDNS

The device advertises:

- hostname `philcoino` → resolvable as `philcoino.local`
- service `_http._tcp` on port 80
- TXT records: `fw` (firmware version), `dev` (`philcoino-s3`)

iOS resolves `.local` names through mDNSResponder at the OS level, so the app needs no Bonjour
library — a plain `fetch()` or `WebSocket` against `philcoino.local` works, provided the
Info.plist keys in [04-app](04-app.md) are present.

## Keeping the three copies in sync

There is no code generation. No off-the-shelf tool generates plain C structs from a TypeScript
or JSON Schema definition, and building one is not worth it for an API this size.

Instead:

- `firmware/components/api/json.c` — carries a comment pointing here
- `app/src/api/types.ts` — carries a comment pointing here
- This document is authoritative when they disagree

If the contract grows past roughly twenty fields, revisit that decision.
