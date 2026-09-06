/* The figures a shot is compared BY, derived once at ingest.
 *
 * Computed on the way in rather than on the way out, because every one of them
 * is wanted in a list of two hundred shots and none of them is cheap to do in
 * SQL over a samples table. The cost of that choice is that a fix here does not
 * reach shots already imported — which is exactly why raw_csv is kept and
 * `bun run reingest` exists. Change a metric, run the reingest, and the archive
 * is consistent again without asking the operator for anything.
 *
 * Every field is nullable and every one of them means it. A file that predates
 * the pressure transducer genuinely has no peak pressure, and a zero there
 * would be a reading nobody took.
 */

import { EXTRACT_PHASE } from "./columns.js";
import type { ColumnarSamples } from "./parseShotCsv.js";

export interface ShotMetrics {
  peak_bar: number | null;
  avg_extract_bar: number | null;
  peak_flow_gs: number | null;
  avg_extract_flow_gs: number | null;
  first_drop_s: number | null;
  preinfusion_s: number | null;
  extract_s: number | null;
  brew_c_mean: number | null;
  brew_c_sd: number | null;
}

/** Grams of NET weight that count as "coffee is arriving".
 *
 * Not `> 0`, and that is measured rather than cautious: real exports open with
 * weights of -0.03 and -0.07 g, because the shot's zero is taken at the start
 * edge and the cell drifts and rings under the group. Any threshold at or near
 * zero fires on the first negative-to-positive wobble, which on a 4 Hz series
 * is usually the first or second sample — reporting a first drop before the
 * pump has built any pressure at all.
 *
 * Half a gram is comfortably past that noise and still well inside the first
 * drops of a real extraction. */
const FIRST_DROP_G = 0.5;

/** First drop is the SUSTAINED crossing, not the first one.
 *
 * MEASURED, and the first version of this function got it wrong. In
 * shot-2026-09-06-1046 the net weight runs 0.00, -0.08, 0.56, 1.21, 1.09, 0.88,
 * 0.70 … and then decays back to 0.38 — a clean 1.2 g excursion inside the
 * first second, which is the portafilter settling and the group pressurising
 * against the cell, not coffee. A threshold tested sample-by-sample fires on it
 * and reports first drop at 0.50 s on a shot whose coffee had not started.
 *
 * The distinguishing property is not the size of the crossing, it is whether it
 * LASTS: a disturbance decays and coffee does not. So this walks back from the
 * end and returns the start of the final unbroken run above the threshold.
 * net_g keeps climbing after the pump stops — the group drips, which is the
 * same behaviour stop_lead_g is tuned against — so on any real shot that run
 * reaches the last sample and the answer is well defined.
 *
 * Nulls do not break the run. A missing sample is the scale not reporting, and
 * treating that as "the coffee stopped" would restart the search at the gap. */
function sustainedCrossing(
  net: readonly (number | null)[],
  t: readonly (number | null)[],
): number | null {
  let start: number | null = null;
  for (let i = net.length - 1; i >= 0; i--) {
    const v = net[i];
    if (v === null || v === undefined) continue;
    if (v < FIRST_DROP_G) break;
    start = t[i] ?? start;
  }
  return start;
}

function nums(samples: ColumnarSamples, header: string): (number | null)[] | null {
  const col = samples[header];
  if (col === undefined) return null;
  /* A column of strings here would be a columns.ts bug rather than a bad file,
   * but returning null beats throwing during an import that is otherwise fine. */
  if (col.length > 0 && typeof col.find((v) => v !== null) === "string") return null;
  return col as (number | null)[];
}

function phases(samples: ColumnarSamples): (string | null)[] | null {
  const col = samples["phase"];
  return col === undefined ? null : (col as (string | null)[]);
}

/** Indices where the pump is actually pushing.
 *
 * Every "during the extraction" figure windows on this rather than on the whole
 * file. Averaging pressure across a 5 s soak — where the pump is OFF and the
 * pressure is falling on purpose — drags the mean toward something that
 * describes no part of the shot. That soak is the same phase docs/04-app.md
 * says has to be named in words on the Live screen, because from outside it
 * looks like a machine that has stopped. */
function extractMask(samples: ColumnarSamples): boolean[] | null {
  const p = phases(samples);
  if (p === null) return null;
  const mask = p.map((v) => v === EXTRACT_PHASE);
  return mask.some(Boolean) ? mask : null;
}

function maxOf(col: (number | null)[] | null): number | null {
  if (col === null) return null;
  let best: number | null = null;
  for (const v of col) {
    if (v === null) continue;
    if (best === null || v > best) best = v;
  }
  return best;
}

function meanOf(col: (number | null)[] | null, mask: boolean[] | null): number | null {
  if (col === null) return null;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < col.length; i++) {
    if (mask !== null && mask[i] !== true) continue;
    const v = col[i];
    if (v === null || v === undefined) continue;
    sum += v;
    n++;
  }
  return n === 0 ? null : sum / n;
}

/** Population σ, not sample σ.
 *
 * These are every sample of one shot, not a sample drawn from a larger set, so
 * dividing by n is the correct one. It also cannot divide by zero on a
 * single-sample window, which the n-1 form would. */
function sdOf(
  col: (number | null)[] | null,
  mask: boolean[] | null,
  mean: number | null,
): number | null {
  if (col === null || mean === null) return null;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < col.length; i++) {
    if (mask !== null && mask[i] !== true) continue;
    const v = col[i];
    if (v === null || v === undefined) continue;
    sum += (v - mean) ** 2;
    n++;
  }
  return n === 0 ? null : Math.sqrt(sum / n);
}

function round(v: number | null, dp: number): number | null {
  if (v === null) return null;
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

export function shotMetrics(samples: ColumnarSamples): ShotMetrics {
  const t = nums(samples, "t_s") ?? [];
  const mask = extractMask(samples);
  const p = phases(samples);

  const pressure = nums(samples, "pressure_bar");
  /* The SMOOTHED flow, deliberately. SIDE-NOTES.md measured raw flow_gs at
   * σ ≈ 1.7 g/s around a 4.62 mean on a real pour — undrawn it is hair, not a
   * curve, and its maximum is a noise spike rather than the shot's peak. The
   * writer records both for exactly this reason: raw to tune a filter against,
   * smoothed to describe the shot. A peak taken off the raw column would be a
   * number nobody could reproduce by looking at the chart. */
  const flow = nums(samples, "flow_gs_ema");
  const brew = nums(samples, "brew_c");
  const net = nums(samples, "net_g");

  const firstDrop = net === null ? null : sustainedCrossing(net, t);

  /* Where the pump takes over. Everything before it — preinfusion and the soak
   * together — is what the Live screen shows as one number, and the two halves
   * summing to the total is a property the firmware guarantees. */
  let preinfusionS: number | null = null;
  if (p !== null) {
    const first = p.findIndex((v) => v === EXTRACT_PHASE);
    if (first > 0) preinfusionS = t[first] ?? null;
    else if (first === 0) preinfusionS = 0;
  }

  const last = t[t.length - 1] ?? null;
  const extractS =
    preinfusionS === null || last === null ? null : Math.max(0, last - preinfusionS);

  const brewMean = meanOf(brew, mask);

  return {
    peak_bar: round(maxOf(pressure), 2),
    avg_extract_bar: round(meanOf(pressure, mask), 2),
    peak_flow_gs: round(maxOf(flow), 3),
    avg_extract_flow_gs: round(meanOf(flow, mask), 3),
    first_drop_s: round(firstDrop, 2),
    preinfusion_s: round(preinfusionS, 2),
    extract_s: round(extractS, 2),
    brew_c_mean: round(brewMean, 2),
    brew_c_sd: round(sdOf(brew, mask, brewMean), 3),
  };
}
