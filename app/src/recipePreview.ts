/* What a recipe asks the machine for, as a curve — Gaggiuino's profile preview.
 *
 * This is the PLAN, not a prediction of the shot. The machine advances a step
 * on whichever condition fires first, and most of them (grams, bar, pump flow)
 * depend on the puck, so their time on the x axis is unknowable here. Those
 * steps get a nominal width and `estimated: true`, and the chart has to say so;
 * a preview that drew them as if they were timed would promise a shot the
 * machine never runs. Only a step that can end on time alone is drawn to scale.
 *
 * The journal keeps an independent copy in journal/shared/src/recipePreview.ts
 * — it may not import app/src — and that copy carries the tests, because the
 * app has no test runner. Change both, the same way. */
import type { Recipe, RecipeStep } from "./recipes";

/** Nominal width for a step that ends on a condition rather than a clock. */
export const PREVIEW_UNTIMED_S = 4;
/** Nominal width for a final step that simply holds until target yield. */
export const PREVIEW_TAIL_S = 8;
const SAMPLE_S = 0.1;

/* A port of rampShape()/ramp_target() in firmware/components/machine/
 * pressure_ramp.c, curve numbering and all. The exponent is theirs. */
const EASE_EXP = 1.675;
export function rampShape(pct: number, curve: number): number {
  const p = !(pct > 0) ? 0 : pct > 1 ? 1 : pct;
  switch (curve) {
    case 3: return p;
    case 1: return p ** EASE_EXP;
    case 2: return 1 - (1 - p) ** EASE_EXP;
    case 4: return 1;
    default: return 0.5 * (Math.sin((p - 0.5) * Math.PI) + 1);
  }
}
export function rampTarget(start: number, end: number, elapsed: number, duration: number, curve: number): number {
  if (!(duration > 0) || curve === 4 || !(elapsed < duration)) return end;
  return start + (end - start) * rampShape(elapsed > 0 ? elapsed / duration : 0, curve);
}

export interface PreviewStep {
  name: string;
  mode: RecipeStep["mode"];
  t0: number;
  t1: number;
  /** The width is nominal: the step ends on a condition the puck decides. */
  estimated: boolean;
  /** How the step ends, in words — "4 g this step or 8 s". */
  exit: string;
  extraction: boolean;
}
/** Columnar, because that is the shape uPlot draws. Null is "no target". */
export interface RecipePreview {
  t: number[];
  pressure: (number | null)[];
  flow: (number | null)[];
  /** A limit, drawn dotted: the ceiling the OTHER quantity is held under. */
  pressureCap: (number | null)[];
  flowCap: (number | null)[];
  steps: PreviewStep[];
}

const hasCondition = (u: RecipeStep["until"]) => Object.values(u).some(v => (v ?? 0) > 0);

export function describeExit(u: RecipeStep["until"], last: boolean, targetG: number): string {
  const parts: string[] = [];
  if (u.time_s > 0) parts.push(`${u.time_s} s`);
  if (u.weight_g > 0) parts.push(`${u.weight_g} g in cup`);
  if ((u.step_weight_g ?? 0) > 0) parts.push(`${u.step_weight_g} g this step`);
  if (u.pressure_above > 0) parts.push(`> ${u.pressure_above} bar`);
  if (u.pressure_below > 0) parts.push(`< ${u.pressure_below} bar`);
  if (u.flow_above > 0) parts.push(`pump > ${u.flow_above} ml/s`);
  if (u.flow_below > 0) parts.push(`pump < ${u.flow_below} ml/s`);
  if (u.volume_ml > 0) parts.push(`${u.volume_ml} ml pumped`);
  if (!parts.length) return last ? `target yield ${targetG} g` : "no exit condition";
  return parts.join(" or ");
}

export function previewRecipe(r: Recipe): RecipePreview {
  const out: RecipePreview = { t: [], pressure: [], flow: [], pressureCap: [], flowCap: [], steps: [] };
  /* What a `start: null` step would measure on entry, approximated by what the
   * previous step was asking for. The machine reads the real value; the preview
   * can only assume the previous target was met. Zero at rest. */
  let lastPressure = 0, lastFlow = 0, t0 = 0;
  r.steps.forEach((s, i) => {
    const last = i === r.steps.length - 1;
    const timed = s.until.time_s > 0;
    const others = hasCondition({ ...s.until, time_s: 0 });
    const width = timed ? s.until.time_s : Math.max(s.ramp_s, last && !others ? PREVIEW_TAIL_S : PREVIEW_UNTIMED_S);
    const t1 = t0 + width;
    const from = s.mode === "flow" ? s.start ?? lastFlow : s.start ?? lastPressure;
    /* The first sample sits a hair after the boundary, so the previous step's
     * last point and this one's first are distinct x values and a step change
     * draws as a vertical edge rather than two points at one x. */
    for (let k = 0; ; k++) {
      const e = Math.min(k * SAMPLE_S, width);
      const target = s.mode === "soak" ? null : rampTarget(from, s.target, e, s.ramp_s, s.curve);
      out.t.push(t0 + (k === 0 && i > 0 ? 0.001 : e));
      out.pressure.push(s.mode === "pressure" ? target : null);
      out.flow.push(s.mode === "flow" ? target : null);
      out.pressureCap.push(s.mode === "flow" && s.limit > 0 ? s.limit : null);
      out.flowCap.push(s.mode === "pressure" && s.limit > 0 ? s.limit : null);
      if (e >= width) break;
    }
    out.steps.push({ name: s.name, mode: s.mode, t0, t1, estimated: !timed || others,
      exit: describeExit(s.until, last, r.target_g), extraction: i === r.extraction_step });
    if (s.mode === "pressure") lastPressure = s.target;
    else if (s.mode === "flow") { lastFlow = s.target; if (s.limit > 0) lastPressure = Math.min(lastPressure, s.limit); }
    else lastFlow = 0;
    t0 = t1;
  });
  return out;
}
