/* How a value is DRAWN.
 *
 * The counterpart of shared/src/columns.ts, which says how a value is RECORDED.
 * app/AGENTS.md is emphatic that these are two tables and not one, and the
 * split survives the move: they disagree on purpose.
 *
 *   heater   records as the wire's 0.0-1.0 duty, draws as a percentage
 *   flow     records raw AND smoothed, draws only the smoothed one
 *   and half the recorded columns are never drawn at all — pressure_mv,
 *   brew_raw_c, delivered_g against net_g — because those are the figures a
 *   calibration is argued from rather than the ones a shot is watched by.
 *
 * Merging the two means one of the jobs quietly losing.
 */

export type ScaleKey = "bar" | "c" | "g" | "pct";

export interface SeriesSpec {
  readonly key: string;
  readonly label: string;
  /** The recorded column this reads. The only statement anywhere of which
   *  stored column feeds which drawn one. */
  readonly column: string;
  readonly scale: ScaleKey;
  /** The unit this is DRAWN in, and the precision to read it at.
   *
   * The drawn unit, not the recorded one, and they differ where `from` does the
   * differing: `heater` is stored as the wire's 0.0-1.0 duty and drawn as a
   * percentage, so taking the unit off shared/src/columns.ts would label the
   * hover readout wrongly. Same two-table split as everything else here. */
  readonly unit: string;
  readonly dp: number;
  /** CSS custom property name. Read through getComputedStyle at construction —
   *  a canvas cannot be given a class, which is the one sanctioned reason to
   *  name a colour from TypeScript. No hex codes in this file. */
  readonly token: string;
  readonly dash?: readonly number[];
  readonly on: boolean;
  /** Applied to a real reading on its way to the canvas. A null stays null: a
   *  transform's job is to say what a reading draws as, not to invent one. */
  readonly from?: (v: number) => number | null;
}

export const SERIES: readonly SeriesSpec[] = [
  { key: "pressure", label: "pressure", column: "pressure_bar", scale: "bar", unit: "bar", dp: 2, token: "--pc-chart-pressure", on: true },
  {
    key: "pressure_target",
    label: "target",
    column: "pressure_target_bar",
    scale: "bar", unit: "bar", dp: 2,
    token: "--pc-chart-pressure",
    dash: [6, 4],
    on: true,
    /* Zero means open loop, not zero bar. Drawn as a gap, the same distinction
     * the Live screen draws with `target > 0`. */
    from: (v) => (v > 0 ? v : null),
  },
  { key: "flow", label: "flow", column: "flow_gs_ema", scale: "bar", unit: "g/s", dp: 2, token: "--pc-chart-flow", on: true },
  { key: "pump_flow", label: "pump flow", column: "pump_flow_mls", scale: "bar", unit: "ml/s", dp: 2, token: "--pc-chart-pumpflow", on: false },
  { key: "weight", label: "weight", column: "net_g", scale: "g", unit: "g", dp: 1, token: "--pc-chart-weight", on: true },
  { key: "temp", label: "brew", column: "brew_c", scale: "c", unit: "°C", dp: 1, token: "--pc-chart-temp", on: true },
  { key: "setpoint", label: "setpoint", column: "setpoint_c", scale: "c", unit: "°C", dp: 1, token: "--pc-chart-temp", dash: [6, 4], on: false },
  /* TWO PUMP TRACES, and the labels are app/src/store/chart.ts's, deliberately.
   * `pump cmd` is what the PHASE asked for — flat across a phase, and under
   * pressure control not what the pump did; the machine's own hint records a
   * shot that opened at full duty being read as a flat 55 %. `pump` is what it
   * actually got. Naming them differently on the two screens would make the
   * same curve look like two different measurements. */
  { key: "pump", label: "pump cmd", column: "pump_pct", scale: "pct", unit: "%", dp: 0, token: "--pc-chart-pump", dash: [6, 4], on: false },
  { key: "pump_applied", label: "pump", column: "pump_applied_pct", scale: "pct", unit: "%", dp: 0, token: "--pc-chart-pump", on: false },
  { key: "heater", label: "heater", column: "heater", scale: "pct", unit: "%", dp: 0, token: "--pc-chart-heater", on: false, from: (v) => v * 100 },
];

/** FIXED 0–14, not fitted.
 *
 * The same call app/ makes, and for the same reason: an axis that resizes
 * itself between shots makes two shots impossible to compare — which on THIS
 * page is not a nicety, it is the entire feature. Bar, g/s and ml/s share it
 * deliberately: on an espresso shot those three land in comparable ranges,
 * reading them against each other is the point, and it is what Gaggiuino does. */
export const BAR_FULL_SCALE = 14;

/** Six degrees below and one and a half above, asymmetric on purpose.
 *
 * Pressure occupies the lower two thirds of a 0–14 axis; pushing the
 * temperature band into the top quarter keeps them apart. Symmetric padding put
 * the setpoint dash exactly on top of the 9 bar target dash — two different
 * reference lines drawn as one. */
export const TEMP_PAD_BELOW = 6;
export const TEMP_PAD_ABOVE = 1.5;

export const SHOT_TOKENS = [
  "--pc-shot-1",
  "--pc-shot-2",
  "--pc-shot-3",
  "--pc-shot-4",
] as const;

/** Values live in index.css; this only reads them by name. */
export function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
