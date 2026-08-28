/* The shot graph's buffer, and the switches that decide what it draws.
 *
 * Deliberately NOT shot history. Nothing here is persisted, on the machine or
 * in the browser: the buffer lives as long as the page does, and a reload loses
 * the curve. That keeps the "no shot history" non-goal in docs/00-overview.md
 * intact — this is a display artefact, not a record.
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

import type { ShotPhase, Telemetry } from "../api/types";
import { useMachine } from "./machine";

/* ------------------------------------------------------------------ series */

export type SeriesKey =
  | "heater"
  | "pump"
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
    label: "pump",
    unit: "%",
    scale: "pct",
    token: "--pc-chart-pump",
    dashed: false,
    defaultOn: false,
    hint: "What the pressure loop actually asked the pump for, after the minimum and the cap.",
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
 *  Only the smoothed value is kept: this is a display buffer, not a log.
 *  scripts/log-telemetry.ts is the logger, and it records raw. Nothing here
 *  reaches the control path — the firmware filter SIDE-NOTES asks for is still
 *  owed. */
const FLOW_EMA_ALPHA = 0.2;

const emptyCols = (): Record<SeriesKey, (number | null)[]> => ({
  heater: [],
  pump: [],
  setpoint: [],
  temp: [],
  weight: [],
  pump_flow: [],
  flow: [],
  pressure_target: [],
  pressure: [],
});

let x: number[] = [];
let cols = emptyCols();
let phases: ShotPhase[] = [];
let flowEma = 0;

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

const reset = () => {
  x = [];
  cols = emptyCols();
  phases = [];
  flowEma = 0;
  lastElapsedMs = -1;
};

/* --------------------------------------------------------------- recorder */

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
     * disabled control in Settings promises. */
    if (!useChartPrefs.getState().enabled) return;
    reset();
    recording = true;
  }
  if (!recording) return;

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
    if (!shot.active) recording = false;
    return;
  }
  lastElapsedMs = shot.elapsed_ms;

  if (x.length >= MAX_SAMPLES) {
    if (!shot.active) recording = false;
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

  /* The frame that ends the shot is captured before recording stops, so the
   * curve reaches the ending rather than stopping a tick short of it. The
   * finished curve then stays on screen until the next shot starts — the same
   * reasoning the firmware uses for freezing the three clocks. */
  if (!shot.active) recording = false;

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
