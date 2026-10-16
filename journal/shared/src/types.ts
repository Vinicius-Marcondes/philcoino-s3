import type { Recipe } from "./recipes.js";
/* The API contract, imported by both halves.
 *
 * This is the ONE place where sharing types is worth a package boundary, and it
 * is the reason the bhvr shape earns its keep here: there is no hand-syncing
 * and no codegen, because the server and the browser import the same file.
 *
 * Note the contrast with the machine, deliberately. docs/03-api.md is hand-
 * synced to app/src/api/types.ts and firmware/components/api/json.c because one
 * of those three is C and there is no way around it. Nothing here is C, so
 * nothing here gets hand-synced. Do not import THAT contract into THIS one —
 * journal/AGENTS.md explains why the two must stay unaware of each other.
 */

import type { ShotMetrics } from "./metrics.js";
import type { PulledAtSource } from "./filename.js";

export interface Coffee {
  id: string;
  name: string;
  roaster: string | null;
  origin: string | null;
  process: string | null;
  roast_date: string | null;
  opened_on: string | null;
  notes: string | null;
  archived: boolean;
}

/** What the operator adds that the machine cannot know. The whole reason this
 *  project exists: grind and taste decide a shot and neither is on the wire. */
export interface Journal {
  coffee_id: string | null;
  dose_g: number | null;
  /** Numeric so it can be plotted against rating on the dashboard. */
  grind: number | null;
  /** Anything the number cannot carry — "18 clicks", "half past 2". */
  grind_note: string | null;
  rating: number | null;
  acidity: number | null;
  bitterness: number | null;
  body: number | null;
  notes: string | null;
  tags: string[];
  journaled_at: string | null;
}

/** A list row. Everything needed to render the log and the dashboard without
 *  touching shot_samples. */
export interface ShotSummary extends ShotMetrics, Journal {
  id: string;
  filename: string;
  pulled_at: string | null;
  pulled_at_source: PulledAtSource | null;
  ended: string | null;
  duration_s: number | null;
  delivered_g: number | null;
  net_g: number | null;
  sample_count: number;
  truncated: boolean;
  sim: boolean;
  /** What actually landed in the cup — see shotYield(). This is the number a
   *  screen should show; net_g and delivered_g are the evidence for it. */
  yield_g: number | null;
  yield_source: "net" | "delivered" | "none";
  /** The scale was disturbed AFTER the shot, so net was unusable and the weight
   *  at the cut is being shown instead. The shot itself is fine. */
  scale_disturbed_after: boolean;
  /** When net_g was captured, or null on a file that predates the latch. */
  net_at: string | null;
  /** The UI build and the firmware that produced the shot, as recorded in the
   *  file's preamble. Null on files written before either was stamped, and
   *  firmware_version is also null when the UI could not reach /api/ota. */
  app_version: string | null;
  firmware_version: string | null;

  coffee: Coffee | null;
  /** Brew ratio, yield_g / dose_g. Null until a dose is journalled. */
  ratio: number | null;
}

export interface ShotDetail extends ShotSummary {
  recipe: Recipe | null;
  recipe_hash: string | null;
  /** The config in force when the shot STARTED, as the writer captured it on
   *  the start edge — not read at export time. A target changed while looking
   *  at the finished curve does not rewrite what this claims. */
  config: Record<string, string> | null;
  preamble: string[];
  header: string;
  unknown_columns: string[];
  missing_columns: string[];
  warnings: string[];
}

/** Columnar, matching uPlot's data shape. Keys are CSV headers unchanged. */
export interface ShotSamples {
  id: string;
  t_s: number[];
  phase: (string | null)[];
  columns: Record<string, (number | null)[]>;
  extra: Record<string, (number | string | null)[]> | null;
}

export type UploadOutcome = "imported" | "duplicate" | "error";

export interface UploadResult {
  filename: string;
  outcome: UploadOutcome;
  /** Present when imported or duplicate — the shot it became, or the one it
   *  matched. A duplicate is not a failure: it is the answer to "did I already
   *  upload this folder?" and it links straight to the shot. */
  id: string | null;
  message: string | null;
  warnings: string[];
}

export interface UploadResponse {
  results: UploadResult[];
  imported: number;
  duplicates: number;
  errors: number;
}

export interface ShotListResponse {
  shots: ShotSummary[];
  total: number;
}

/** One point on the dial-in scatter: what was changed, and what it tasted like. */
export interface DialInPoint {
  id: string;
  grind: number;
  rating: number | null;
  duration_s: number | null;
  net_g: number | null;
  dose_g: number | null;
  pulled_at: string | null;
}

/** Mean and spread of one figure across a recent window. The consistency
 *  panel is a row of these. */
export interface Spread {
  label: string;
  unit: string;
  mean: number | null;
  sd: number | null;
  values: (number | null)[];
}

export interface DashboardResponse {
  total_shots: number;
  shots_this_week: number;
  unjournaled: number;
  /** The bean the most recent shot was pulled on, if it was journalled. */
  current_coffee: Coffee | null;
  current_coffee_shots: number;
  dial_in: DialInPoint[];
  /** A plain-language read of the scatter, or null when there is not enough to
   *  say anything honest. Never guesses from two shots. */
  dial_in_hint: string | null;
  best_shot: ShotSummary | null;
  last_shot: ShotSummary | null;
  last_shot_pressure: { t_s: number[]; pressure_bar: (number | null)[] } | null;
  consistency: Spread[];
  recent: ShotSummary[];
}

export interface RecipeEntry { id:string; content_hash:string; recipe:Recipe; shot_count:number; }
/** A device token as the account page lists it. The secret is never in here:
 *  it exists only in the one POST /api/tokens response that created it. */
export interface DeviceToken { id: string; name: string; created_at: string; last_used_at: string | null; }
