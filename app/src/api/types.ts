/* The wire format.
 *
 * docs/03-api.md IS THE CONTRACT. It is hand-synced to exactly two places: this
 * file and the C serialiser in firmware/components/api/json.c. Change one,
 * change all three, in the same commit.
 */

/* `manual` is the open-loop heater, `cooldown` is the flush back to brew
 * temperature after steaming. Neither is settable through /api/mode — each has
 * its own endpoint, because each drives an actuator and must be asked for
 * explicitly rather than arrived at by a mode change. */
export type Mode =
  | "idle"
  | "brew"
  | "steam"
  | "cooldown"
  | "manual"
  | "fault";

/** The modes a user can actually select. */
export const SELECTABLE_MODES = ["idle", "brew", "steam"] as const;
export type SelectableMode = (typeof SELECTABLE_MODES)[number];

/** Why the last shot ended. `none` before the first shot of a session. */
export type ShotEnd =
  | "none"
  | "recipe_complete"
  | "sensor_lost"
  | "target"
  | "timeout"
  | "scale_stalled"
  | "no_progress"
  | "stopped"
  | "fault";

/** Where the shot is in the profile.
 *
 * Preinfusion wets the puck, the soak lets the water spread with the pump OFF,
 * then extraction proper. The soak is the one worth showing by name: nothing
 * appears to be happening and the operator needs to know that is deliberate.
 *
 * `done` persists after the shot, alongside the frozen clocks below.
 */
export type ShotPhase = "idle" | "preinfusion" | "soak" | "extracting" | "done";

export interface ShotState {
  sequence?: number;
  recipe_id?: string;
  step_index?: number;
  step_name?: string;
  step_elapsed_ms?: number;
  control?: "pressure" | "flow" | "soak" | "legacy";
  active: boolean;
  phase: ShotPhase;
  /** The three clocks. `preinfusion_ms` covers the whole pre-extraction block,
   *  soak included, so the two halves sum to `elapsed_ms` exactly.
   *
   *  All three FREEZE at the ending and keep reporting the finished shot until
   *  the next one starts. A shot timer that blanks the moment the pump stops
   *  erases the number at the one instant anybody wants to read it. */
  elapsed_ms: number;
  preinfusion_ms: number;
  extraction_ms: number;
  /** Always "weight" — brew-by-time was dropped. */
  by: string;
  /** Grams asked for. NOT where the pump cuts out: that is target - stop_lead_g. */
  target: number;
  /** What the stop decision runs on: per-tick gains, each limited to what the
   *  pump could physically pour, so a knock cannot push it to target. */
  delivered_g: number;
  /** What the scale literally says. Keeps moving after the shot ends, which is
   *  how stop_lead_g gets tuned. Equal to delivered_g on a clean shot — the GAP
   *  between them is the size of whatever disturbed the cell. */
  net_g: number;
  /** A reading was rejected as physically impossible at some point. */
  disturbed: boolean;
  /** The boiler was within tolerance when the shot STARTED. Advisory only. */
  temp_ok: boolean;
  last_end: ShotEnd;
}

/** A pump-flow calibration window.
 *
 * The machine never runs the pump for this — it only measures a span of time
 * the operator opens and closes, so the same window covers a bench flush, a
 * run through the bare group, or a slice of a live shot.
 *
 * The fit is exact at any pressure: flow-per-click is affine in
 * `pump_flow_at_zero` with a slope that does not depend on pressure, so the
 * whole pressure trajectory cancels into `ml_modelled`. The derivation lives in
 * `firmware/components/machine/include/pump_pressure.h`; do not reimplement the
 * arithmetic here. */
export interface PumpCal {
  seconds: number;
  strokes: number;
  /** What the flow model claimed the pump delivered over the window. */
  ml_modelled: number;
  /** What the scale gained over the same window. Grams: the pump displaces COLD
   *  millilitres and mass is conserved through the boiler, so this converts at
   *  the cold density however hot the output was. */
  g_measured: number;
  /** Stroke-weighted mean pressure — which point on the curve the fit is
   *  taken at, and therefore where the model is being made right. */
  mean_bar: number;
  /** The `pump_flow_at_zero` that would have made the two agree. **NULL when
   *  there is nothing to fit**: no strokes yet, or `model_changed`. */
  suggest: number | null;
  /** True when `pump_flow_at_zero` changed while the window was open, which
   *  makes `ml_modelled` a mixture of two models and the fit meaningless.
   *  Saving a previous suggestion mid-window is how this happens. Start again. */
  model_changed: boolean;
}

/** What `POST /api/pump/cal/stop` answers: the closed window, plus `ok`. The
 *  suggestion is NOT saved — PATCH it after a human has read the numbers. */
export interface PumpCalResult extends PumpCal {
  ok: boolean;
}

export interface Telemetry {
  flow_target_mls?: number;
  prepared_brew_c?: number;
  /** Milliseconds since boot. Monotonic — use it to order frames and spot gaps. */
  t: number;
  mode: Mode;
  fault: string | null;
  /** TRUE WHEN THE PERIPHERALS ARE SIMULATED. Must be shown prominently: a
   *  plausible 93 °C that is actually a simulation is dangerous on a machine
   *  that heats water. */
  sim: boolean;

  brew_c: number;
  steam_c: number;
  /** Uncorrected, for calibrating the offsets against a reference thermometer. */
  brew_raw_c: number;
  steam_raw_c: number;
  setpoint_c: number;
  /** Duty, 0.0–1.0. */
  heater: number;
  /** What the current phase COMMANDED. Under open loop this is also what the
   *  pump got; under pressure control it is not — it sits at the phase's
   *  configured percentage while the loop modulates freely around it. */
  pump_pct: number;
  /** What the pump ACTUALLY got: the PEAK duty applied since the last
   *  telemetry tick, after the control law, the min/cap window and the
   *  overpressure taper.
   *
   *  Peak, not instantaneous — the pump loop runs at 100 Hz and this arrives at
   *  4, so a point sample would alias. This is the one to plot: reading
   *  `pump_pct` and believing it describes the pump is what made a full-duty
   *  shot start look like a flat 55 % on the graph. */
  pump_applied_pct: number;

  weight_g: number;
  /** Derived, and MEASURED AT ±40 % NOISE. Do not present it as precise. */
  flow_gs: number;

  /** NULL when the transducer is not reporting — disconnected, unpowered, or
   *  the divider has failed. Null rather than 0 on purpose: 0 bar is a
   *  legitimate reading on an idle machine, so a numeric fallback would be
   *  indistinguishable from a working sensor at rest.
   *
   *  A missing pressure sensor is a STATE, not a fault. The machine keeps
   *  running open-loop; show the reading as unavailable, do not raise a banner. */
  pressure_bar: number | null;
  /** Millivolts at the ADC pin, uncorrected. For calibrating the two constants
   *  below against a gauge — the job brew_raw_c does for the temperature
   *  offsets. Always present, even when pressure_bar is null: it is what tells
   *  you WHY the reading is being rejected. */
  pressure_mv: number;
  /** What the pressure loop is holding to. 0 means open loop — no shot running,
   *  or that phase has no target set. */
  pressure_target_bar: number;
  /** Millilitres per second, MODELLED from the pump's stroke count and the
   *  pressure, not measured — there is no flowmeter. Good enough to control on,
   *  which is what it is for. Do not present it as a gauge. */
  pump_flow_mls: number;

  /** The open pump-flow calibration window, or NULL when none is running —
   *  which is nearly always. See PumpCal. */
  pump_cal: PumpCal | null;

  /** Steam water fill: TRUE ONLY WHILE THE PUMP IS ACTUALLY DOSING. Even with
   *  the feature working this is false most of the time — a dose is followed by
   *  a mandatory settle window, because the transducer sits between pump and
   *  boiler and reads pump discharge while the pump runs. */
  steam_fill: boolean;
  /** Seconds of pump-on already spent from this steam session's budget
   *  (`steam_fill_max_s`). Resets on leaving steam mode. Steps at the end of
   *  each dose rather than ramping through one. */
  steam_fill_s: number;

  shot: ShotState;
}

export interface Config {
  brew_setpoint_c: number;
  steam_setpoint_c: number;
  brew_offset_c: number;
  steam_offset_c: number;
  /** Read-only at 90. Writes are clamped by the firmware. */
  pump_cap_pct: number;
  /** 50 on this pump. Below it the ULKA buzzes without moving water. */
  pump_min_pct: number;
  preinfusion_pct: number;
  preinfusion_s: number;
  extract_pct: number;
  shot_target_g: number;
  /** Unused — brew-by-time was dropped. Retained only so the stored config
   *  struct does not shrink. */
  shot_target_s: number;
  scale_factor: number;
  /** Tare point in raw counts. Writable so a calibration can be backed up. */
  scale_offset: number;
  stop_lead_g: number;

  pid_kp: number;
  pid_ki: number;
  pid_kd: number;
  pid_kff: number;
  /** Steam gains. Only kd differs from the brew set, and it is DOUBLE — steam
   *  overshoot is stored-energy coast, and derivative action is what cuts the
   *  heater early enough to absorb it. */
  pid_steam_kp: number;
  pid_steam_ki: number;
  pid_steam_kd: number;

  /** Pressure transducer calibration. Same shape as scale_offset/scale_factor:
   *  the sensor's real zero and the divider's real resistor ratio are
   *  per-machine, so they are trimmed here rather than compiled in.
   *
   *  Defaults 250.0 and 145.03 assume an exact 2:1 divider on a 0.5–4.5 V /
   *  200 psi sensor. Trim the offset from pressure_mv at atmosphere, and the
   *  scale from the measured resistors — neither needs a reference gauge. */
  pressure_offset_mv: number;
  pressure_scale_mv_bar: number;
  /** Added after the electrical conversion and filter. This machine reads
   *  6 bar at the transducer when the group gauge reads 5, so the default is
   *  -1.0. The corrected value drives every pressure feature. */
  pressure_offset_bar: number;

  /** Target pressure per shot phase. ZERO MEANS OFF — that phase falls back to
   *  its open-loop percentage. Same sentinel pattern as preinfusion_s. */
  preinfusion_bar: number;
  extract_bar: number;
  /** Millilitres the pump delivers per stroke at zero pressure. Per-pump, and
   *  the flow model is wrong without it. Ships as Gaggiuino's 0.2225, which is
   *  a placeholder for their ULKA rather than a calibration of ours. */
  pump_flow_at_zero: number;

  /** The soak: a dwell between preinfusion and extraction, with the pump off.
   *
   *  `soak_s` of 0 removes the phase and restores the old two-phase shot, so it
   *  is the off switch — matching `preinfusion_s`. Turning preinfusion off
   *  takes the soak with it: a dwell with nothing to dwell after is just a
   *  delayed start against a dry puck.
   *
   *  `soak_bar` of 0 — the default — means the pump is OFF for the duration.
   *  Above 0 it is a pressure to hold through the dwell instead. Same zero
   *  sentinel as `preinfusion_bar` and `extract_bar`, and like them it falls
   *  back to open loop — here, off — when the transducer is not reporting. */
  soak_s: number;
  soak_bar: number;

  /** Flow restriction per phase, ml/s — Gaggiuino's
   *  `preinfusionPressureFlowTarget` / `tpProfilingFlowRestriction`, both 3.0
   *  in their default profile. ZERO MEANS UNRESTRICTED.
   *
   *  This is what stops the pump slamming at the start of a shot. Without it
   *  the control law opens at full duty whenever the target is more than
   *  ~3.75 bar away, which at the start of a shot it always is.
   *
   *  NOTE WHAT IT LIMITS. The flow is MODELLED from the stroke count and knows
   *  nothing about this machine's 5-bar shower spring, so below that spring it
   *  is really a stroke-rate limit rather than millilitres into the cup. Both
   *  behaviours are wanted; do not read it as a delivery rate during
   *  preinfusion. */
  preinfusion_flow_mls: number;
  soak_flow_mls: number;
  extract_flow_mls: number;

  /** Ramp the pressure target into the phase over this many seconds, instead
   *  of stepping to it. 0 = step, which is the default and what the machine
   *  did before this existed.
   *
   *  Each ramp begins at the pressure actually in the group when the phase
   *  started, not at zero — which is what keeps the soak→extraction ramp
   *  continuous. Only upward boundaries ramp; the soak is a dwell. */
  preinfusion_ramp_s: number;
  extract_ramp_s: number;

  /** Ramp shape, Gaggiuino's `TransitionCurve` numbering:
   *  0 ease-in-out, 1 ease-in, 2 ease-out, 3 linear, 4 instant.
   *
   *  Defaults to 3 (linear), NOT upstream's 2. Theirs ramps into extraction
   *  from a pressurised soak across ~3 bar; the ramp that matters here is into
   *  preinfusion from atmosphere across more than 6, and over that distance
   *  ease-out front-loads the climb — the exact thing being calmed down. */
  ramp_curve: number;

  /** Steam water fill — Gaggiuino's DreamSteam. While steaming, inject a
   *  trickle of water so a ~100 ml boiler does not run its level down.
   *
   *  `steam_fill_pct` of 0 is the off switch, same sentinel as `soak_bar`, and
   *  it is the DEFAULT. Note it deliberately sits BELOW `pump_min_pct`: under
   *  cycle-skipping a low percentage is fewer full-energy strokes rather than
   *  weak ones, so 3 % is a real trickle. Upstream's raw value is 3.
   *
   *  `steam_fill_on_bar` MUST BE MEASURED, not taken from upstream. It is a
   *  statement about saturation pressure at the steam setpoint: at 130 °C a
   *  sealed boiler sits near 1.7 bar, so Gaggiuino's 2.0 would inject into an
   *  idle machine. Read the pressure sealed at setpoint, then with the steam
   *  tap open, and put this between the two. The 1.5 default leaves only
   *  0.2 bar of margin, and only holds at a 130 °C setpoint.
   *
   *  `steam_fill_max_s` bounds cumulative pump-on per steam session. There is
   *  no water-level sensor on this machine and nothing else stops the pump
   *  emptying the tank; when the budget is spent, injection stops for the rest
   *  of the session and steaming carries on unassisted. */
  steam_fill_pct: number;
  steam_fill_on_bar: number;
  steam_fill_dose_s: number;
  steam_fill_max_s: number;

  /** How far ahead, in seconds, the cooldown predicts the brew probe. The
   *  flush stops once `brew_c + rate * cooldown_lead_s` reaches the brew
   *  setpoint, and the probe coasts the rest of the way. 0 stops exactly at
   *  setpoint. Default 10, clamped 0–30, not yet tuned on hardware. */
  cooldown_lead_s: number;

  /** How long steam mode may run before `steam_forgotten` latches.
   *
   *  NOT A SETTING. It is the firmware's compile-time SAFETY_STEAM_IDLE_MS,
   *  published here so the UI can state the limit without hard-coding it —
   *  PATCH ignores the key. Optional because `./pc dev` runs this UI against
   *  whatever firmware is currently flashed, which may predate the field. */
  steam_timeout_s?: number;
}

export interface ShotStartResponse {
  ok: boolean;
  by: string;
  target: number;
  /** Where the pump actually cuts out: target - stop_lead_g. */
  stop_at: number;
  temp_ok: boolean;
  warning: string | null;
}

export interface CooldownResponse {
  ok: boolean;
  cooling: boolean;
  brew_c: number;
  target_c: number;
  /** `cooldown_lead_s` at the moment the flush started. */
  lead_s?: number;
  pump_pct?: number;
  max_s?: number;
  note?: string;
}

/** `GET /api/ota` — what is actually on this machine.
 *
 * Two halves that are flashed separately and therefore drift: the app image and
 * the `web` SPIFFS partition. `./pc deploy --web-only` moves one and not the
 * other, which is exactly the case this endpoint exists to make visible.
 *
 * Serialised by firmware/components/api/ota.c, not by json.c — so this type is
 * one of TWO copies to keep in step (with docs/03-api.md), not the usual three.
 */
export interface OtaStatus {
  /** Partition label the running image booted from — `ota_0` or `ota_1`. */
  running: string;
  /** Where the next upload would land. */
  next: string;
  /** OTA image state: `valid`, `pending_verify`, `aborted`, … */
  state: string;
  /** Always `philcoino`; the uploader refuses an image whose name differs. */
  project: string;
  /** `1.0.0+750b273`, or a bare git hash on a build that predates
   *  firmware/version.txt. See docs/08-releases.md. */
  version: string;
  /** The ESP-IDF that built it, e.g. `v6.0.2`. */
  idf: string;
  /** Compile date and time, space-separated, from `esp_app_desc_t`. */
  built: string;
  slot_bytes: number;
  web_bytes: number;
  web_used: number;
  /** False when the `web` partition holds no index.html — a firmware-only
   *  flash on a fresh board. web_ui.c answers 503 in that state. */
  web_ok: boolean;
}

export interface ApiError {
  error: string;
}

/** Recipe files are a separate, versioned contract (docs/10-recipes.md). The
 * execution endpoint transports one such file without inventing another type. */
export interface RecipeExecutionResponse {
  sequence: number;
  recipe: import("../recipes").Recipe | null;
}
export interface RecipePrepareRequest { brew_c: number; }

/** GET /api/journal, and the PUT body. Both empty means not linked. The
 *  firmware only stores these; the page makes the journal calls itself. */
export interface JournalLink {
  url: string;
  token: string;
}
