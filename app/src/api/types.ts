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
  | "target"
  | "timeout"
  | "scale_stalled"
  | "no_progress"
  | "stopped"
  | "fault";

export interface ShotState {
  active: boolean;
  elapsed_ms: number;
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

export interface Telemetry {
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
  pump_pct: number;

  weight_g: number;
  /** Derived, and MEASURED AT ±40 % NOISE. Do not present it as precise. */
  flow_gs: number;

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
  pump_pct?: number;
  max_s?: number;
  note?: string;
}

export interface ApiError {
  error: string;
}
