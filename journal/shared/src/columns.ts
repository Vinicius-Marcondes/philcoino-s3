/* What a philcoino shot CSV contains, as READ.
 *
 * The counterpart of LOG_COLUMNS in app/src/store/chart.ts, which is the table
 * that WRITES these files. Two tables in two projects that build separately —
 * that is a real cost and journal/AGENTS.md records it. The leniency in
 * parseShotCsv.ts is what keeps the cost bounded: this table may lag the
 * writer's by any number of ADDED columns without anything breaking. What it
 * may not lag by is a RENAME or a unit change, and there is no way to detect
 * one from here, which is why that edit has to touch both by hand.
 *
 * Deliberately NOT a copy of the drawing table. app/AGENTS.md is emphatic that
 * SERIES (how a value is drawn) and LOG_COLUMNS (how it is recorded) are two
 * tables that disagree on purpose — heater draws as a percentage and records as
 * the wire's 0–1 duty; flow records raw AND smoothed; half the recorded columns
 * are never drawn. That split survives the move: this file is the recording
 * side, and client/src/components/series.ts is the drawing side.
 */

/** Field names are the CSV headers, unchanged, all the way to the Postgres
 *  column. The headers are already snake_case and already exactly the set we
 *  want to store, so a rename layer here would buy nothing and cost a mapping
 *  that can drift. `t_s` in the file is `t_s` in the row is `t_s` in the JSON. */
export type ColumnKind = "number" | "phase" | "bool";

export interface CsvColumn {
  readonly header: string;
  readonly kind: ColumnKind;
  /** Shown beside a value. Empty for the dimensionless ones. */
  readonly unit: string;
  readonly label: string;
}

/* Order here is the order the writer emits, which makes this table diffable
 * against LOG_COLUMNS by eye. Nothing depends on the order — columns are
 * resolved by NAME — so a writer that reorders them is not a breaking change. */
export const COLUMNS = [
  { header: "t_s", kind: "number", unit: "s", label: "time" },
  { header: "phase", kind: "phase", unit: "", label: "phase" },
  { header: "pressure_bar", kind: "number", unit: "bar", label: "pressure" },
  { header: "pressure_target_bar", kind: "number", unit: "bar", label: "pressure target" },
  { header: "brew_c", kind: "number", unit: "°C", label: "brew temp" },
  { header: "setpoint_c", kind: "number", unit: "°C", label: "setpoint" },
  { header: "brew_raw_c", kind: "number", unit: "°C", label: "brew temp, uncorrected" },
  { header: "steam_c", kind: "number", unit: "°C", label: "steam temp" },
  { header: "weight_g", kind: "number", unit: "g", label: "scale" },
  { header: "delivered_g", kind: "number", unit: "g", label: "delivered" },
  { header: "net_g", kind: "number", unit: "g", label: "net" },
  { header: "flow_gs", kind: "number", unit: "g/s", label: "flow, raw" },
  { header: "flow_gs_ema", kind: "number", unit: "g/s", label: "flow" },
  { header: "pump_flow_mls", kind: "number", unit: "ml/s", label: "pump flow" },
  { header: "pump_pct", kind: "number", unit: "%", label: "pump" },
  /* What the pump actually GOT, as against what the phase asked for. The two
   * are different numbers whenever the pressure loop is running — pump_pct is
   * the phase's command, this is the figure left after the control law, the
   * min/cap window and the overpressure taper, and docs/03-api.md calls it the
   * one to plot. The writer added it rather than redefining pump_pct, because
   * changing what an existing column means is invisible from this side. */
  { header: "pump_applied_pct", kind: "number", unit: "%", label: "pump, applied" },
  /* 0.0–1.0, NOT a percentage. The writer logs the wire's duty so a row reads
   * against `curl /api/state` without a conversion; only the chart scales it. */
  { header: "heater", kind: "number", unit: "", label: "heater duty" },
  { header: "pressure_mv", kind: "number", unit: "mV", label: "transducer" },
  { header: "disturbed", kind: "bool", unit: "", label: "disturbed" },
  { header: "sim", kind: "bool", unit: "", label: "simulated" },
  { header: "t_ms", kind: "number", unit: "ms", label: "since boot" },

  /* The recipe columns. Zero-based into the snapshot's `steps`, and the two
   * absences mean different things: -1 is a shot the machine ran without a
   * recipe, an EMPTY field is firmware that predates the field entirely. Read
   * one as the other and a legacy shot acquires a step it never had. */
  { header: "step_index", kind: "number", unit: "", label: "recipe step" },
  /* 0 outside an active flow step, which is not a target of zero. */
  { header: "flow_target_mls", kind: "number", unit: "ml/s", label: "flow target" },
] as const satisfies readonly CsvColumn[];

export type ColumnHeader = (typeof COLUMNS)[number]["header"];

/** The x axis. A file without it is not a time series and cannot be drawn. */
export const TIME_COLUMN = "t_s";

/** Per-shot constants that ride on every row. Parsed once from the first row
 *  and hoisted onto the shot rather than repeated 400 times in shot_samples. */
export const CONSTANT_COLUMNS: readonly string[] = ["sim"];

/** Columns that become a shot_samples field. Everything known, less the
 *  constants — which is the exact set the samples table declares. */
export const SAMPLE_COLUMNS = COLUMNS.filter(
  (c) => !CONSTANT_COLUMNS.includes(c.header),
);

/** The five the firmware can currently report.
 *
 * A check, not a whitelist: an unrecognised phase is KEPT and flagged, never
 * rejected. app/src/shotCsvImport.ts rejects, and is right to — it reads its
 * own build's files inside one session. An archive spans firmware versions, and
 * refusing a file because the machine grew a sixth phase would lose the shot
 * over a label. See the leniency note in parseShotCsv.ts. */
export const KNOWN_PHASES: readonly string[] = [
  "idle",
  "preinfusion",
  "soak",
  "extracting",
  "done",
];

/** The phase the pump is actually pushing in. Every "during the extraction"
 *  metric windows on this, because averaging pressure across a 5 s soak with
 *  the pump off drags the figure toward nothing that happened. */
export const EXTRACT_PHASE = "extracting";
