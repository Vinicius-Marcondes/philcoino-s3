/* Versioned recipe FILE contract, independent of the machine telemetry API.
 * Kept independently in app and journal; docs/10-recipes.md defines the format. */
export interface RecipeStep {
  name: string;
  mode: "pressure" | "flow" | "soak";
  start: number | null;
  target: number;
  ramp_s: number;
  curve: number;
  limit: number;
  until: { time_s: number; weight_g: number; pressure_above: number; pressure_below: number;
    flow_above: number; flow_below: number; volume_ml: number;
    /* Version 2 only, and only when nonzero: see parseRecipe(). */
    step_weight_g?: number };
}
export interface Recipe {
  format: "philcoino.recipe";
  version: 1 | 2;
  id: string;
  name: string;
  notes: string;
  brew_c: number;
  target_g: number;
  extraction_step: number;
  steps: RecipeStep[];
}
const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Expected a recipe object");
  return v as Record<string, unknown>;
};
const text = (v: unknown, label: string, max: number, empty = false): string => {
  if (typeof v !== "string" || (!empty && !v.trim()) || new TextEncoder().encode(v).length > max || v.includes("\0"))
    throw new Error(`${label} must be ${empty ? "0" : "1"}–${max} UTF-8 bytes`);
  return v;
};
const num = (v: unknown, label: string, lo: number, hi: number): number => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) throw new Error(`${label} must be ${lo}–${hi}`);
  return Math.round(v * 1000) / 1000;
};
export function parseRecipe(value: unknown): Recipe {
  const r = object(value);
  if (r.format !== "philcoino.recipe" || (r.version !== 1 && r.version !== 2)) throw new Error("Unsupported recipe format/version");
  const version = r.version;
  if (!Array.isArray(r.steps) || r.steps.length < 1 || r.steps.length > 16) throw new Error("A recipe needs 1–16 steps");
  const extraction = num(r.extraction_step, "First extraction step", 0, r.steps.length - 1);
  if (!Number.isInteger(r.extraction_step)) throw new Error("Invalid extraction step");
  const count = r.steps.length;
  const steps = r.steps.map((raw, i): RecipeStep => {
    const s = object(raw), u = object(s.until);
    if (s.mode !== "pressure" && s.mode !== "flow" && s.mode !== "soak") throw new Error("Unknown control mode");
    const max = s.mode === "flow" ? 15 : 10;
    const until: RecipeStep["until"] = {
      time_s: num(u.time_s, "Step time", 0, 60), weight_g: num(u.weight_g, "Total weight", 0, 200),
      pressure_above: num(u.pressure_above, "Pressure above", 0, 10), pressure_below: num(u.pressure_below, "Pressure below", 0, 10),
      flow_above: num(u.flow_above, "Flow above", 0, 15), flow_below: num(u.flow_below, "Flow below", 0, 15),
      volume_ml: num(u.volume_ml, "Step volume", 0, 1000),
    };
    /* VERSION 2 EXISTS ONLY TO CARRY step_weight_g, and there is exactly one way
     * to spell each recipe. The key is forbidden in version 1, so every file
     * written before it keeps its seven keys and its content hash — the journal
     * matches shots to recipes by that hash, and adding a zero to every file
     * would have orphaned all of them. In version 2 it appears only where it is
     * nonzero, and at least one step must carry it. Anything else is a second
     * spelling that would hash apart from the first. docs/10-recipes.md. */
    if ("step_weight_g" in u) {
      if (version === 1) throw new Error("Step weight needs recipe version 2");
      const g = num(u.step_weight_g, "Step weight in cup", 0, 200);
      if (!(g > 0)) throw new Error("A zero step weight is written by leaving it out");
      until.step_weight_g = g;
    }
    if (i < count - 1 && !Object.values(until).some(v => (v ?? 0) > 0)) throw new Error("Intermediate steps need an exit condition");
    const step: RecipeStep = { name: text(s.name, "Step name", 63), mode: s.mode,
      start: s.start === null ? null : num(s.start, "Ramp start", 0, max), target: num(s.target, "Target", 0, max),
      ramp_s: num(s.ramp_s, "Ramp duration", 0, 60), curve: num(s.curve, "Curve", 0, 4),
      limit: num(s.limit, "Limit", 0, s.mode === "flow" ? 10 : 15), until };
    if (!Number.isInteger(s.curve)) throw new Error("Invalid ramp curve");
    if (step.mode === "soak" && (step.target || step.limit || step.ramp_s)) throw new Error("Soak must have zero target, limit and ramp");
    return step;
  });
  const result: Recipe = { format: "philcoino.recipe", version, id: text(r.id, "Recipe id", 63),
    name: text(r.name, "Recipe name", 63), notes: text(r.notes, "Notes", 255, true),
    brew_c: num(r.brew_c, "Brew temperature", 20, 100), target_g: num(r.target_g, "Target yield", 0.1, 200),
    extraction_step: extraction, steps };
  if (version === 2 && !steps.some(s => s.until.step_weight_g))
    throw new Error("A version 2 recipe must use step weight; write it as version 1");
  if (new TextEncoder().encode(JSON.stringify(result)).length >= 16384) throw new Error("Recipe exceeds 16 KB");
  return result;
}
/* The editor holds step_weight_g as a plain number, zero included, because a
 * form field cannot be "absent". This turns a draft into the one canonical
 * spelling parseRecipe() accepts: zeros dropped, version 2 exactly when a step
 * still carries the key. Only for drafts — a FILE is parsed as written, and a
 * v1 file that carries the key is an error, not something to repair. */
export function withContractVersion(r: Recipe): Recipe {
  const steps = r.steps.map((s): RecipeStep => {
    const { step_weight_g, ...until } = s.until;
    return { ...s, until: step_weight_g ? { ...until, step_weight_g } : until };
  });
  return { ...r, version: steps.some(s => s.until.step_weight_g) ? 2 : 1, steps };
}
export function parseRecipeFile(text: string): Recipe[] {
  if (new TextEncoder().encode(text).length > 1048576) throw new Error("Recipe file exceeds 1 MB");
  const v = object(JSON.parse(text));
  if (v.format === "philcoino.recipes" && v.version === 1 && Array.isArray(v.recipes)) {
    if (v.recipes.length > 256) throw new Error("A library file can contain at most 256 recipes");
    return v.recipes.map(parseRecipe);
  }
  return [parseRecipe(v)];
}
/* Identity labels can change when a copy is imported. Compare the recipe's
 * contents, including its descriptive metadata, independently of that label. */
export function recipeContent(r: Recipe): string {
  const { id: _id, ...content } = parseRecipe(r);
  return JSON.stringify(content);
}
