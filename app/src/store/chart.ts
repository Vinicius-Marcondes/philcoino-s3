import { api } from "../api/client";
import { parseRecipe, type Recipe } from "../recipes";
/* The shot graph's buffer, the log behind it, and the switches that decide what
 * it draws.
 *
 * Deliberately NOT shot history. Nothing here is persisted, on the machine or
 * in the browser: the buffer lives as long as the page does, and a reload loses
 * the curve. That keeps the "no shot history" non-goal in docs/00-overview.md
 * intact — this is a display artefact, not a record. The CSV export in
 * ../shotCsv.ts hands a copy to the browser on request, which is the same act
 * as screenshotting it; the argument for why that does not cross the non-goal
 * is written out in docs/06-roadmap.md where the non-goal itself lives.
 *
 * TWO tables of columns, and they are not the same table. SERIES says how a
 * value is DRAWN; LOG_COLUMNS says how it is RECORDED. They disagree on
 * purpose — see the comment above LOG_COLUMNS.
 *
 * The buffer sits outside React and outside the zustand store, for the same
 * reason the socket and the retry timer do in machine.ts: it is not state,
 * nothing renders from it, and putting it in the store would churn a reference
 * on every frame on the screen that already re-renders at 10 Hz. ShotChart
 * subscribes to it directly and writes into uPlot's canvas, so a running shot
 * costs zero React renders.
 *
 * Only the SWITCHES are store-backed, because Settings does render from them.
 */

import { create } from "zustand";

import type { Config, ShotPhase, Telemetry } from "../api/types";
import { linked } from "../api/journal";
import { useMachine } from "./machine";
import { useRecipes } from "./recipes";

/* ------------------------------------------------------------------ series */

export type SeriesKey =
  | "heater"
  | "pump"
  | "pump_applied"
  | "setpoint"
  | "temp"
  | "weight"
  | "pump_flow"
  | "flow"
  | "pressure_target"
  | "pressure";

export interface SeriesSpec {
  key: SeriesKey;
  /** Legend and Settings label. */
  label: string;
  unit: string;
  /** Which y scale it shares. See ShotChart for why there are only four. */
  scale: "bar" | "c" | "g" | "pct";
  /** The CSS custom property holding its colour. A NAME, not a value — the
   *  palette still lives in index.css and nothing here knows a hex code. */
  token: string;
  dashed: boolean;
  defaultOn: boolean;
  /** Shown under the switch in Settings, where there is room to be honest
   *  about what a number is worth. */
  hint?: string;
}

/* Order is draw order: later series are drawn on top, so this runs from least
 * to most important and puts pressure above everything. Each dashed reference
 * sits immediately before the line it refers to, so the legend reads in pairs.
 */
export const SERIES: readonly SeriesSpec[] = [
  {
    key: "heater",
    label: "heater",
    unit: "%",
    scale: "pct",
    token: "--pc-chart-heater",
    dashed: false,
    defaultOn: false,
    hint: "Boiler duty. Useful for judging whether the shot is pulling the temperature down faster than the element can answer.",
  },
  {
    key: "pump",
    label: "pump cmd",
    unit: "%",
    scale: "pct",
    token: "--pc-chart-pump",
    dashed: true,
    defaultOn: false,
    /* The hint used to say this was what the loop asked for. It never was —
     * under pressure control this sits flat at the phase's configured
     * percentage while the loop modulates around it, which is how a shot that
     * opened at full duty was filed as a flat 55 %. */
    hint: "What the PHASE commanded — flat across a phase. Under pressure control this is not what the pump did; plot \u201cpump\u201d for that.",
  },
  {
    key: "pump_applied",
    label: "pump",
    unit: "%",
    scale: "pct",
    token: "--pc-chart-pump",
    dashed: false,
    defaultOn: false,
    hint: "What the pump ACTUALLY got — the peak since the last sample, after the control law, the minimum and cap, and the overpressure taper. This is the one that shows a soft start working.",
  },
  {
    key: "setpoint",
    label: "setpoint",
    unit: "°C",
    scale: "c",
    token: "--pc-chart-temp",
    dashed: true,
    defaultOn: true,
  },
  {
    key: "temp",
    label: "brew temp",
    unit: "°C",
    scale: "c",
    token: "--pc-chart-temp",
    dashed: false,
    defaultOn: true,
  },
  {
    key: "weight",
    label: "weight",
    unit: "g",
    scale: "g",
    token: "--pc-chart-weight",
    dashed: false,
    defaultOn: true,
  },
  {
    key: "pump_flow",
    label: "pump flow",
    unit: "ml/s",
    scale: "bar",
    token: "--pc-chart-pumpflow",
    dashed: false,
    defaultOn: true,
    hint: "MODELLED from the pump's stroke count and the pressure — there is no flowmeter. Good enough to control on, which is what it is for. Do not read it as a gauge.",
  },
  {
    key: "flow",
    label: "flow",
    unit: "g/s",
    scale: "bar",
    token: "--pc-chart-flow",
    dashed: false,
    defaultOn: true,
    hint: "From the scale, and SMOOTHED HERE for display. The raw figure was measured at ±40 % noise; the firmware still publishes it unfiltered.",
  },
  {
    key: "pressure_target",
    label: "target",
    unit: "bar",
    scale: "bar",
    token: "--pc-chart-pressure",
    dashed: true,
    defaultOn: true,
    hint: "What the pressure loop is holding to, per phase. Absent where a phase runs open loop.",
  },
  {
    key: "pressure",
    label: "pressure",
    unit: "bar",
    scale: "bar",
    token: "--pc-chart-pressure",
    dashed: false,
    defaultOn: true,
  },
];

/** Pulls one series' value out of a telemetry frame.
 *
 * `flowEma` is threaded in rather than read from a frame because it is the one
 * value that needs history — see FLOW_EMA_ALPHA below.
 */
const VALUE: Record<SeriesKey, (t: Telemetry, flowEma: number) => number | null> = {
  heater: (t) => t.heater * 100,
  pump: (t) => t.pump_pct,
  pump_applied: (t) => t.pump_applied_pct,
  setpoint: (t) => t.setpoint_c,
  temp: (t) => t.brew_c,
  weight: (t) => t.weight_g,
  pump_flow: (t) => t.pump_flow_mls,
  flow: (_t, ema) => ema,
  /* Zero means that phase runs open loop, not that the loop is holding 0 bar.
   * A flat line along the bottom would claim the opposite, so it becomes a gap
   * — the same distinction Live.tsx draws with `target > 0`. */
  pressure_target: (t) => (t.pressure_target_bar > 0 ? t.pressure_target_bar : null),
  /* null when the transducer is not reporting. Passed straight through: uPlot
   * renders null as a break in the line, which is the honest drawing of a
   * sensor that stopped answering. Zero would look like a real reading. */
  pressure: (t) => t.pressure_bar,
};

/* ------------------------------------------------------------------- log */

/** One column of the CSV.
 *
 * `dp` is fixed per column rather than derived, so a column reads the same in
 * every row and diffs between two shots line up.
 */
export interface LogColumn {
  /** The CSV header. Follows docs/03-api.md's field names wherever the value
   *  is a wire field, so the file speaks the same vocabulary as the API, the
   *  firmware and scripts/log-telemetry.ts. */
  header: string;
  value: (t: Telemetry, flowEma: number) => number | string | null;
  /** Decimal places. Omitted for strings and for values that are already
   *  integers — a count with a decimal point on it invites a false precision. */
  dp?: number;
}

/** What a sample RECORDS, as against what SERIES says it draws.
 *
 * Kept apart from SERIES deliberately, and the two are not merged because they
 * disagree in ways that matter:
 *
 *   - `heater` draws as a percentage and logs as the 0.0–1.0 duty the wire
 *     carries. The log follows the wire, so a row can be compared against a
 *     `curl /api/state` without a mental conversion.
 *   - `flow_gs` draws SMOOTHED and logs BOTH. See FLOW_EMA_ALPHA.
 *   - Half of these are never drawn at all — pressure_mv, the raw
 *     temperatures, delivered_g against net_g — because they are the figures a
 *     calibration is argued from rather than the ones a shot is watched by.
 *
 * A field that leaves the wire format therefore breaks this file at `tsc`
 * rather than silently emptying a column, which is the whole reason the value
 * functions take a typed `Telemetry` instead of indexing by name.
 */
export const LOG_COLUMNS: readonly LogColumn[] = [
  /* The x axis, and the same dedupe key the chart plots against — so a row
   * here and a sample there are the same instant by construction. */
  { header: "t_s", value: (t) => t.shot.elapsed_ms / 1000, dp: 2 },
  { header: "phase", value: (t) => t.shot.phase },

  /* null when the transducer is not reporting, and it stays null: see the
   * formatter in shotCsv.ts for why that becomes an empty field rather than a
   * zero. 0 means open loop for the target, which IS a real value. */
  { header: "pressure_bar", value: (t) => t.pressure_bar, dp: 2 },
  { header: "pressure_target_bar", value: (t) => t.pressure_target_bar, dp: 2 },

  { header: "brew_c", value: (t) => t.brew_c, dp: 2 },
  { header: "setpoint_c", value: (t) => t.setpoint_c, dp: 2 },
  /* Uncorrected, which is what a brew_offset_c is trimmed against. */
  { header: "brew_raw_c", value: (t) => t.brew_raw_c, dp: 2 },
  { header: "steam_c", value: (t) => t.steam_c, dp: 2 },

  { header: "weight_g", value: (t) => t.weight_g, dp: 2 },
  /* delivered_g is what the stop decision runs on, net_g is what the cell
   * literally says. The GAP between them over a shot is the size of whatever
   * disturbed the scale — which is only readable with both columns present. */
  { header: "delivered_g", value: (t) => t.shot.delivered_g, dp: 2 },
  { header: "net_g", value: (t) => t.shot.net_g, dp: 2 },

  /* Raw first difference over the 250 ms control tick, unfiltered, measured at
   * ±40 % noise — and the reason this file now keeps a log at all. */
  { header: "flow_gs", value: (t) => t.flow_gs, dp: 3 },
  /* The drawn curve, so the plot is reproducible from the file alone. */
  { header: "flow_gs_ema", value: (_t, ema) => ema, dp: 3 },

  /* Modelled from stroke count and pressure. Not a gauge. */
  { header: "pump_flow_mls", value: (t) => t.pump_flow_mls, dp: 3 },
  /* Two percentages, and they are different numbers whenever the pressure
   * loop is running. pump_pct is what the PHASE commanded; pump_applied_pct
   * is what the pump got. Added rather than redefined: changing what an
   * existing column means is invisible to the journal reader. */
  { header: "pump_pct", value: (t) => t.pump_pct },
  { header: "pump_applied_pct", value: (t) => t.pump_applied_pct },
  { header: "heater", value: (t) => t.heater, dp: 3 },

  /* Millivolts at the ADC pin. Always present, even when pressure_bar is null
   * — it is what says WHY the reading is being rejected. */
  { header: "pressure_mv", value: (t) => t.pressure_mv, dp: 1 },

  /* 0/1 rather than true/false: these plot as a trace alongside the numbers,
   * and a boolean column that has to be mapped first does not. */
  { header: "disturbed", value: (t) => (t.shot.disturbed ? 1 : 0) },
  /* A simulated 93 °C is dangerous on a machine that heats water, so it is on
   * every row and in the filename rather than in a note somebody may not read. */
  { header: "sim", value: (t) => (t.sim ? 1 : 0) },

  /* Milliseconds since boot, monotonic. The one column that is not about the
   * coffee: it is how a dropped frame or a stalled socket shows up, which is
   * otherwise invisible once samples are deduped onto the shot clock. */
  { header: "t_ms", value: (t) => t.t },
  { header: "step_index", value: t => t.shot.step_index ?? null },
  { header: "flow_target_mls", value: t => t.flow_target_mls ?? null, dp: 2 },
];

/* ----------------------------------------------------------------- buffer */

/** 100 s at the 4 Hz the snapshot actually moves at, comfortably past the
 *  firmware's 60 s SHOT_MAX_MS abort ceiling. Past it we stop appending rather
 *  than shifting: a shot that long is a bug, and silently dropping its start
 *  would hide the evidence. */
const MAX_SAMPLES = 400;

/** Display-only smoothing for `flow_gs`, which the firmware publishes as a raw
 *  first difference over the 250 ms control tick with no filter at all.
 *  SIDE-NOTES.md measured it on a real 80 g pour: −0.31 to 6.50 around a 4.62
 *  mean, about σ 1.7 g/s. Undrawn it is hair, not a curve.
 *
 *  0.2 was chosen by running EMAs over that noise figure rather than by eye:
 *
 *      alpha   tau     residual σ   worst    lag on the ramp
 *      1.00    0.25 s    1.53 g/s    4.09     0.14 g/s
 *      0.30    0.83 s    0.66 g/s    2.09     0.46 g/s
 *      0.20    1.25 s    0.50 g/s    1.38     0.69 g/s
 *      0.10    2.50 s    0.30 g/s    0.89     1.38 g/s
 *
 *  0.2 takes the residual to about ±14 % of a 3.5 g/s plateau, which is legible,
 *  and costs ~1.2 s of lag through the opening ramp. Going further starts to
 *  flatten that ramp — and the shape of the ramp is the part of a flow trace
 *  that says anything about the puck.
 *
 *  BOTH values are kept. The smoothed one is what the chart draws; the raw one
 *  goes to the log, because a filtered figure is the wrong thing to tune a
 *  filter against — and because α 0.20 was chosen from a raw capture, so the
 *  next such decision needs raw numbers to argue from. This file used to keep
 *  the smoothed value alone and point at scripts/log-telemetry.ts as the
 *  logger; that harness still exists and still records the whole session, but
 *  it needs a laptop and a decision made before the shot.
 *
 *  Nothing here reaches the control path — the firmware filter SIDE-NOTES asks
 *  for is still owed. */
const FLOW_EMA_ALPHA = 0.2;

const emptyCols = (): Record<SeriesKey, (number | null)[]> => ({
  heater: [],
  pump: [],
  pump_applied: [],
  setpoint: [],
  temp: [],
  weight: [],
  pump_flow: [],
  flow: [],
  pressure_target: [],
  pressure: [],
});

/** The log, one array per LOG_COLUMNS entry and in that order. Parallel to `x`
 *  — the same push writes both, so row i and sample i are the same instant. */
const emptyLog = (): (number | string | null)[][] => LOG_COLUMNS.map(() => []);

let x: number[] = [];
let cols = emptyCols();
let phases: ShotPhase[] = [];
let log = emptyLog();
let flowEma = 0;

/** The config as it stood when the shot STARTED, not as it stands now.
 *
 * Captured rather than read at export time because Settings is two taps away:
 * a target changed while looking at the finished curve must not rewrite what
 * the preamble claims was in force. Null when the config had not arrived yet,
 * and the preamble says so rather than printing defaults that never ran. */
let startConfig: Config | null = null;

/** Whether a shot is currently being captured. Set on the shot-start edge and
 *  cleared on the frame that ends it, so it is also the answer to "is the curve
 *  on screen finished or still growing". */
let recording = false;
let lastElapsedMs = -1;

/** `shot.active` on the previous frame, and NULL until the first frame arrives.
 *
 *  Three states, not two, and the third is the whole point: `active && !recording`
 *  is not an edge — it is true on every frame of a shot that is already under
 *  way, so a page opened mid-extraction would start recording from wherever it
 *  happened to load. Null means "no previous frame to compare against", which
 *  is exactly the case that must NOT arm. */
let wasActive: boolean | null = null;

/* ---------------------------------------------------------------- the net --
 *
 * WHAT LANDED IN THE CUP, decided at the end of the shot rather than whenever
 * the button is pressed.
 *
 * The preamble used to read `shot.net_g` LIVE out of telemetry at export time,
 * on the reasoning that net keeps climbing as the group drips and the settled
 * figure is the one stop_lead_g is tuned against. That reasoning is right and
 * the implementation was unbounded: nothing said how long after. In practice
 * the operator lifts the cup and THEN saves, so the file recorded a scale with
 * no cup on it — a real shot that poured 30.2 g was filed as -296.5 g, and its
 * brew ratio came out at 1:-19.
 *
 * So the recorder watches the drip land itself. It already receives every frame
 * after the shot ends — record() returns early down the dedupe path rather than
 * unsubscribing — so this costs no new subscription and no timer.
 */

/** How long after the ending the drip is allowed to keep counting.
 *
 * Three seconds, chosen by the operator over the 15 s scripts/shot.ts waits.
 * That script is a bench measurement with nobody standing over it; this runs
 * while someone is reaching for the cup, and a window they will outlast is
 * worse than one that ends slightly early. A puck still dripping at 3 s is
 * reported as `rising` rather than silently truncated — see NetAt. */
const NET_SETTLE_MS = 3000;

/** A fall this far below the running peak is the cup leaving, not the drip.
 *
 * Drip only ever ADDS weight, so any meaningful fall is something being taken
 * off the scale. Two grams is the same order as stop_lead_g's measured puck
 * figure and far above the cell's noise; the real cases fall by 300. */
const NET_DROP_G = 2.0;

/** How much net may still gain over the last second and count as settled.
 *
 * MEASURED AGAINST FRAME RATE, not against the previous frame, and that is the
 * point. The first version compared consecutive frames, which is meaningless
 * because the answer depends entirely on how fast they arrive: at the real
 * 10 Hz a puck draining at 0.5 g/s gains 0.05 g between frames and reads as
 * settled, while the same puck sampled once a second reads as rising. A rate
 * over a fixed interval says the same thing at any frame rate.
 *
 * 0.2 g in the final second is comfortably above the cell's noise and well
 * below the ~2 g a puck drips in total, so it separates "still draining" from
 * "quiet" without either verdict being an accident. */
const NET_RISING_G = 0.2;
const NET_RISING_WINDOW_MS = 1000;

/** Where the recorded net came from, written into the preamble verbatim so a
 *  reader — including journal/ — can tell a defended figure from a legacy one. */
export type NetAt =
  /** Quiet for the whole window. The drip finished and this is the cup. */
  | "settled"
  /** Weight left the scale. The value is the peak before it did. */
  | "cup-removed"
  /** Still climbing when the window closed. Reads slightly light, and says so
   *  rather than pretending 3 s was enough. */
  | "rising";

export interface NetLatch {
  g: number;
  at: NetAt;
  /** Seconds after the ending, from the MACHINE's clock. */
  afterS: number;
}

let netLatch: NetLatch | null = null;
/* Machine time of the ending frame. `t.t` is ms since boot and monotonic —
 * app/AGENTS.md keeps the browser clock out of everything but a filename. */
let endedAtMs: number | null = null;
let netPeak = 0;
/** Net as it stood one second before the window closes, so the final second's
 *  gain can be measured. Null until that moment is reached. */
let netAtLookback: number | null = null;

/** The latched net, or null while a shot is running or before one has ended.
 *  Null is also what a page opened mid-extraction has, which is correct: it
 *  never saw the ending and has nothing to claim. */
export const netAtEnd = (): NetLatch | null => netLatch;

/** Fold one post-ending frame into the settle. Called only after the shot has
 *  stopped, and only until a value is latched. */
const settleNet = (t: Telemetry) => {
  if (netLatch !== null || endedAtMs === null) return;
  const net = t.shot.net_g;
  const afterS = Math.max(0, (t.t - endedAtMs) / 1000);

  if (net > netPeak) netPeak = net;

  /* Checked before the window, so a cup lifted at 1.5 s latches the peak rather
   * than waiting to record whatever the empty scale reads at 3 s. */
  if (net < netPeak - NET_DROP_G) {
    netLatch = { g: netPeak, at: "cup-removed", afterS };
    notify();
    return;
  }

  /* Snapshot the value one second out, on the first frame past that mark. */
  const lookbackS = (NET_SETTLE_MS - NET_RISING_WINDOW_MS) / 1000;
  if (netAtLookback === null && afterS >= lookbackS) netAtLookback = net;

  if (afterS >= NET_SETTLE_MS / 1000) {
    /* Still draining, or quiet? Judged on the gain over the final second — see
     * NET_RISING_G for why it is a rate and not a frame-to-frame difference. A
     * window that closed with no lookback frame at all (telemetry gapped) is
     * reported as settled rather than inventing a verdict. */
    const gained = netAtLookback === null ? 0 : net - netAtLookback;
    netLatch = { g: net, at: gained > NET_RISING_G ? "rising" : "settled", afterS };
    notify();
    return;
  }
};

const listeners = new Set<() => void>();

const notify = () => {
  for (const fn of listeners) fn();
};

/** Subscribe to new samples. Returns the unsubscribe. Deliberately a plain
 *  listener rather than a hook: the consumer draws to a canvas, and routing
 *  this through React state would re-render Live on every sample for nothing. */
export function subscribeChart(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export interface ChartSnapshot {
  /** Seconds since shot start. Strictly increasing — see the recorder. */
  x: number[];
  cols: Record<SeriesKey, (number | null)[]>;
  /** The shot phase at each sample, so the chart can rule off the transitions. */
  phases: ShotPhase[];
  recording: boolean;
}

export const chartSnapshot = (): ChartSnapshot => ({ x, cols, phases, recording });

let startRecipe: Recipe | null = null;
let recipeCapture = 0;
export interface LogSnapshot {
  recipe: Recipe | null;
  columns: readonly LogColumn[];
  /** One array per column, in `columns` order. */
  rows: (number | string | null)[][];
  config: Config | null;
  /** The sample cap was reached and the tail of the shot is missing. */
  truncated: boolean;
}

export const logSnapshot = (): LogSnapshot => ({
  columns: LOG_COLUMNS,
  rows: log,
  config: startConfig,
  recipe: startRecipe,
  truncated: x.length >= MAX_SAMPLES,
});

/** A FINISHED shot is sitting in the buffer, which is the one question the
 *  export button asks.
 *
 *  Not "a shot has ended": a page loaded mid-extraction never sees the start
 *  edge and records nothing, so there is nothing to offer. And not "there is
 *  data", which is also true halfway through an extraction that is still
 *  growing — a file saved then is half a shot that looks exactly like a whole
 *  one, the same confusion the start-edge rule exists to prevent.
 *
 *  A primitive, deliberately: chartSnapshot() returns a fresh object per call
 *  and would spin useSyncExternalStore forever. */
export const hasCompletedShot = (): boolean => !recording && x.length > 0;

const reset = () => {
  x = [];
  cols = emptyCols();
  phases = [];
  log = emptyLog();
  startConfig = useMachine.getState().config;
  startRecipe = null;
  recipeCapture++;
  flowEma = 0;
  lastElapsedMs = -1;
  /* The previous shot's settle goes with its curve. Left behind, the next
   * export would carry the last shot's net — which is the same class of
   * mistake as the live read this replaces, just staler. */
  netLatch = null;
  endedAtMs = null;
  netPeak = 0;
  netAtLookback = null;
};

/* --------------------------------------------------------------- recorder */

/** Stop capturing, and SAY SO.
 *
 * The notify is the point. Recording stops down three different paths and only
 * one of them used to announce it, because nothing observed the flag — the
 * chart only ever redrew on a new sample. The export button keys off it, and
 * the two silent paths are not edge cases:
 *
 * The clocks FREEZE at the ending, so the frame that carries `active: false`
 * can repeat the previous frame's elapsed_ms exactly — in which case the shot
 * ends down the dedupe path below, with no sample appended and, before this,
 * nothing told. The button would then fail to appear on precisely the shots
 * that end that way, which is not a class of shot anybody can predict from the
 * outside.
 *
 * Guarded, so a run of already-stopped frames does not notify on every one. */
const stopRecording = (t: Telemetry) => {
  if (!recording) return;
  recording = false;
  /* Arm the settle window from the ending frame. All three stop paths come
   * through here, which is why they were funnelled into one guarded function in
   * the first place — a shot that ends down the dedupe path must start its
   * window like any other, or its net is never latched and the export falls
   * back to reading live. */
  endedAtMs = t.t;
  netPeak = t.shot.net_g;
  netAtLookback = null;
  notify();
};

const record = (t: Telemetry) => {
  const shot = t.shot;
  /* Older firmware sends no shot object at all; `./pc dev` runs this UI against
   * whatever is currently flashed. */
  if (!shot) return;

  const startEdge = shot.active && wasActive === false;
  wasActive = shot.active;

  if (startEdge && !recording) {
    /* The shot-start edge, and the ONLY place the master switch is read. A page
     * loaded in the middle of a shot never sees this edge and therefore records
     * nothing — which is right: half a curve is indistinguishable from a whole
     * one once the shot has ended, and that is the confusion the whole
     * "locked during extraction" rule exists to prevent. It also means turning
     * the switch on mid-shot does nothing until the next one, which is what the
     * disabled control in Settings promises.
     *
     * A linked journal arms it too. Saving a shot from Live's result card — one
     * tap, with how it tasted — needs this buffer, and the person most likely to
     * tap it is the one at Simple depth with the graph switched off. The rule
     * is unchanged otherwise: armed at the start edge or not at all, wiped at the
     * next, and gone with the page. The graph switch still decides whether a
     * chart is DRAWN; it no longer decides alone whether the shot is kept long
     * enough to save. */
    if (!useChartPrefs.getState().enabled && !linked(useRecipes.getState().link)) return;
    reset();
    recording = true;
    if (shot.recipe_id) {
      const capture=recipeCapture, sequence=shot.sequence;
      const host=useMachine.getState().host;
      void api.executionRecipe(host).then(result=>{
        if(capture===recipeCapture && host===useMachine.getState().host && result.sequence===sequence && result.recipe) {
          startRecipe=parseRecipe(result.recipe);
        }
      }).catch(()=>{ /* CSV explicitly reports unavailable; never substitute an edited local recipe. */ });
    }
  }

  /* THE SETTLE RUNS ABOVE THE RECORDING GUARD, and it has to.
   *
   * Once stopRecording() has fired, `recording` is false and every later frame
   * would exit on the next line — including the frames carrying the drip this
   * is trying to measure. Putting the call below that return is the obvious
   * placement and captures nothing at all.
   *
   * Harmless when no shot has ended: settleNet() is a no-op while endedAtMs is
   * null, which covers a page opened mid-extraction and a chart switched off. */
  if (!recording) {
    settleNet(t);
    return;
  }

  /* Dedupe on the shot clock, and note it does two jobs.
   *
   * ctrl_task writes the machine snapshot at 4 Hz (CTRL_PERIOD_MS 250) while
   * ws_telemetry pushes it at 10 Hz, so roughly two frames in three repeat the
   * previous one exactly. Recording them buys nothing.
   *
   * More importantly uPlot needs a STRICTLY INCREASING x series, and
   * elapsed_ms freezes at the ending along with the rest of the timer — so
   * undeduped frames would pile a stack of samples onto one x value and break
   * the cursor's binary search. */
  if (shot.elapsed_ms <= lastElapsedMs) {
    if (!shot.active) stopRecording(t);
    return;
  }
  lastElapsedMs = shot.elapsed_ms;

  if (x.length >= MAX_SAMPLES) {
    if (!shot.active) stopRecording(t);
    return;
  }

  /* Seed the filter with the first sample rather than climbing to it from a
   * fictional zero — the same reasoning pump_pressure.c's Kalman uses for
   * priming, and for the same reason: the climb would draw as a flow ramp that
   * never happened. */
  flowEma = x.length === 0 ? t.flow_gs : flowEma + FLOW_EMA_ALPHA * (t.flow_gs - flowEma);

  x.push(shot.elapsed_ms / 1000);
  phases.push(shot.phase);
  for (const spec of SERIES) cols[spec.key].push(VALUE[spec.key](t, flowEma));
  /* The same push fills the log, from the same frame and the same EMA state.
   * Two loops rather than one because the two tables are different lengths and
   * different shapes; one frame, so they cannot drift. */
  for (const [i, col] of LOG_COLUMNS.entries()) log[i]?.push(col.value(t, flowEma));

  /* The frame that ends the shot is captured before recording stops, so the
   * curve reaches the ending rather than stopping a tick short of it. The
   * finished curve then stays on screen until the next shot starts — the same
   * reasoning the firmware uses for freezing the three clocks. */
  if (!shot.active) {
    stopRecording(t);
    return;
  }

  notify();
};

/* One subscription, made at module load, outside any component. zustand calls
 * this on every set(), so the reference check is what limits the work to actual
 * telemetry frames — a config refetch or an error banner must not be mistaken
 * for a sample. */
useMachine.subscribe((s, prev) => {
  if (s.telemetry && s.telemetry !== prev.telemetry) record(s.telemetry);
});

/* ------------------------------------------------------------ preferences */

const PREFS_KEY = "philcoino.chart";

interface ChartPrefs {
  /** The master switch. Locked while a shot runs — see Settings. */
  enabled: boolean;
  show: Record<SeriesKey, boolean>;
  setEnabled: (v: boolean) => void;
  setShow: (key: SeriesKey, v: boolean) => void;
}

const defaultShow = (): Record<SeriesKey, boolean> => {
  const out = {} as Record<SeriesKey, boolean>;
  for (const spec of SERIES) out[spec.key] = spec.defaultOn;
  return out;
};

/* These are DISPLAY preferences and they stay in the browser.
 *
 * The obvious alternative is the machine's config, which is where every other
 * setting lives — and it is wrong here. Ten booleans on the wire means ten new
 * fields in three hand-synced places plus an NVS config migration, all for
 * something that has no effect whatsoever on the machine. philcoino.host is the
 * precedent: client-only concerns live in localStorage.
 *
 * Read synchronously at module load, and every access wrapped, because the
 * accessor ITSELF throws in some privacy modes rather than returning null — and
 * a storage read must never be the thing that stops a control panel starting. */
const storedPrefs = (): { enabled: boolean; show: Record<SeriesKey, boolean> } => {
  const fallback = { enabled: false, show: defaultShow() };
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<{ enabled: boolean; show: Partial<Record<SeriesKey, boolean>> }>;
    const show = defaultShow();
    for (const spec of SERIES) {
      const v = parsed.show?.[spec.key];
      if (typeof v === "boolean") show[spec.key] = v;
    }
    return { enabled: parsed.enabled === true, show };
  } catch {
    /* Absent, blocked, or written by an older version of this file. Defaults
     * are always a usable answer, so there is nothing to report. */
    return fallback;
  }
};

const savePrefs = (enabled: boolean, show: Record<SeriesKey, boolean>) => {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ enabled, show }));
  } catch {
    /* Out of quota, or storage blocked outright. The preference still applies
     * for this session, which is more useful than refusing the change. */
  }
};

export const useChartPrefs = create<ChartPrefs>((set, get) => ({
  ...storedPrefs(),

  setEnabled: (v) => {
    savePrefs(v, get().show);
    set({ enabled: v });
  },

  /* Not locked during a shot, unlike the master switch, and the asymmetry is
   * deliberate. Every series is recorded whenever the graph is on, whatever
   * these say — they only drive uPlot's `show`. Flipping one mid-shot changes
   * what is drawn and never what was captured, so there is no data to protect. */
  setShow: (key, v) => {
    const show = { ...get().show, [key]: v };
    savePrefs(get().enabled, show);
    set({ show });
  },
}));
