import { parseRecipe, type Recipe } from "./recipes.js";
/* A philcoino shot CSV, read back.
 *
 * The mirror of app/src/shotCsv.ts, and a deliberate DIVERGENCE from the
 * importer in that project (app/src/shotCsvImport.ts, currently stashed).
 *
 * THAT ONE IS STRICT AND IS RIGHT TO BE. It matches the header as one exact
 * string and reads columns positionally, because it reads its own build's files
 * inside one browser session: a file that does not match is a file somebody
 * edited in a spreadsheet, and refusing it outright beats silently drawing
 * three series out of nine and looking like a shot where half the sensors
 * failed.
 *
 * AN ARCHIVE IS THE OPPOSITE CASE. This one will hold files written by firmware
 * builds spanning years. Under a strict header match, the day a column is added
 * to LOG_COLUMNS is the day every file already in the database stops being
 * re-readable — and re-reading them is the whole point of keeping raw_csv. So
 * columns here are resolved BY NAME, unknown ones are kept rather than
 * rejected, missing ones become null, and the raw header is stored so "which
 * build wrote this" stays answerable.
 *
 * What is still strict, and must stay strict:
 *   - t_s must be present. Without it there is no time series.
 *   - t_s must ascend. A file that goes backwards is wrong data, not an old
 *     format, and drawn it folds over itself rather than erroring.
 *   - a row's field count must match the header's. A short row is corruption.
 *   - an empty field is NULL, never 0.
 *
 * Pure and dependency-free: no Bun, no node, no DOM. That is what lets the same
 * function run in the ingest endpoint and in a test.
 */

import {
  COLUMNS,
  CONSTANT_COLUMNS,
  KNOWN_PHASES,
  TIME_COLUMN,
  type ColumnKind,
} from "./columns.js";

/** The `ended=… duration_s=… …` line, which the writer reads LIVE at export
 *  rather than from its buffer — so `net_g` here is the settled figure after
 *  the group finished dripping, and is larger than the last sample's. Prefer
 *  these over anything derived from the samples. */
export interface ShotMeta {
  ended: string | null;
  duration_s: number | null;
  delivered_g: number | null;
  net_g: number | null;
  samples: number | null;
  sim: boolean;
  /** WHEN `net_g` was taken — `settled+3.0s`, `cup-removed+1.5s`, `rising+3.0s`
   *  or `live`. Null on a file written before the writer latched it at all, and
   *  that absence is load-bearing: `shotYield()` uses it to decide whether the
   *  figure may be believed. See app/src/store/chart.ts. */
  net_at: string | null;
  /** The UI build that wrote the file, e.g. `1.0.0+750b273`. Null on a file
   *  written before the writer stamped itself. */
  app_version: string | null;
  /** The firmware the machine was running, as the UI read it from /api/ota at
   *  export time. Null both on an old writer and on a writer that could not
   *  reach the endpoint — the two are indistinguishable from here, and neither
   *  is an error. */
  firmware_version: string | null;
  /** How the shot tasted, answered on the machine's result card before it
   *  sent the file — one of three words, nothing finer. Null when nobody
   *  answered, on every file from before the question existed, and on any
   *  value this build does not know (a misspelt word is not a fact about the
   *  shot). Ingest files it as a tag; it is never a setting. */
  taste: Taste | null;
}

/** The machine's three answers, as `app/src/shotCsv.ts` writes them. */
export type Taste = "sour" | "right" | "bitter";
const TASTES: readonly Taste[] = ["sour", "right", "bitter"];

/** Columnar, because that is uPlot's own data shape and roughly a third the
 *  bytes of row objects over the wire. `extra` holds columns this build has
 *  never heard of. */
export interface ColumnarSamples {
  [header: string]: (number | null)[] | (string | null)[] | undefined;
}

export interface ParsedShot {
  recipe: Recipe | null;
  /** The header line verbatim. Stored on the shot: it identifies the writing
   *  build more precisely than anything else in the file. */
  header: string;
  /** The `#` block, marker stripped, in order. Kept verbatim as well as parsed
   *  — it is the only record of a config field this build does not know. */
  preamble: string[];
  meta: ShotMeta;
  /** The config in force when the shot STARTED, flattened from the preamble.
   *  Null when the file says `config=unavailable`. */
  config: Record<string, string> | null;
  truncated: boolean;
  samples: ColumnarSamples;
  sampleCount: number;
  /** Columns in the file this build has no entry for. They are still parsed,
   *  into `extra`. Non-empty means the writer has moved ahead of columns.ts. */
  unknownColumns: string[];
  /** Known columns the file does not carry. They read as null. Non-empty means
   *  the file predates a column, which is the case leniency exists for. */
  missingColumns: string[];
  /** Values of the unknown columns, one array per header, aligned with t_s.
   *  Null when the file carried none. This is where a column added by a future
   *  firmware lands, and it is why an unknown column costs nothing: the data is
   *  kept, and columns.ts can learn about it later without a re-upload. */
  extra: Record<string, (number | string | null)[]> | null;
  warnings: string[];
}

export class ShotCsvError extends Error {}

/** The `step_index` column, or undefined when this file has no usable one.
 *
 * SAMPLES FIRST, `extra` SECOND, AND THE ORDER IS THE POINT. Both call sites
 * used to read `parsed.extra["step_index"]` directly, which worked only while
 * columns.ts had never been taught the name. The day it was, the array moved
 * into `samples`, `extra` went null, and every recipe shot would have quietly
 * reverted to deriving its extraction boundary from the phase column —
 * shotMetrics takes `undefined` as "no step data" and falls back, so nothing
 * would have failed and the metric would still have looked plausible.
 *
 * THE ALL-NULL CASE IS WHY THIS IS NOT JUST A LOOKUP. A known column absent
 * from a file reads as nulls for every row, not as a missing key — so a shot
 * carrying a recipe snapshot written by firmware that does not report the step
 * would hand back a full-length array of nothing, and the phase fallback would
 * never be reached. A column with no number in it is no column.
 */
export function stepIndexOf(parsed: ParsedShot): readonly (number | string | null)[] | undefined {
  const col = parsed.samples["step_index"] ?? parsed.extra?.["step_index"];
  if (col === undefined) return undefined;
  return col.some((v) => typeof v === "number") ? col : undefined;
}

/** One numeric field.
 *
 * AN EMPTY FIELD IS NULL, NEVER ZERO — the single most important line in this
 * file. The writer emits nothing for a transducer that is not reporting,
 * because 0 bar is a legitimate reading on an idle machine. Reading it back as
 * 0 invents the reading the writer went out of its way not to claim, and an
 * idle machine and a dead sensor then plot identically.
 *
 * Number() rather than parseFloat, which stops at the first character it
 * dislikes and would take "9,5" as 9. These files are always dot-decimal: they
 * speak the same C floats as the API and the firmware, whatever the operator's
 * locale.
 */
function num(raw: string, line: number, header: string): number | null {
  const s = raw.trim();
  if (s === "") return null;
  const v = Number(s);
  if (!Number.isFinite(v)) {
    throw new ShotCsvError(`line ${line}: ${header} is "${s}", which is not a number`);
  }
  return v;
}

function bool(raw: string, line: number, header: string): boolean | null {
  const s = raw.trim();
  if (s === "") return null;
  if (s === "0") return false;
  if (s === "1") return true;
  throw new ShotCsvError(`line ${line}: ${header} is "${s}", expected 0 or 1`);
}

/** Every `key=value` token in the preamble, flattened into one map.
 *
 * Token-based rather than line-based on purpose: it does not care which line a
 * field is on, so the writer regrouping its preamble across lines — which it
 * has already done once — is not a breaking change. Tokens without an `=` are
 * prose and are skipped, which is what makes the two header sentences and the
 * trailing clause of `config=unavailable — it had not been fetched…` harmless.
 */
function preambleFields(lines: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of lines) {
    if (line.startsWith("recipe_json=")) continue;
    for (const token of line.split(/\s+/)) {
      const eq = token.indexOf("=");
      if (eq <= 0) continue;
      out.set(token.slice(0, eq), token.slice(eq + 1));
    }
  }
  return out;
}

/* Keys that describe the SHOT rather than the settings that produced it. They
 * are held out of the config map — a new one added to the writer's preamble and
 * not added here lands in `config` and reads as a machine setting. */
const META_KEYS = new Set([
  "ended",
  "duration_s",
  "delivered_g",
  "net_g",
  "net_at",
  "samples",
  "sim",
  "app_version",
  "firmware_version",
  "taste",
]);

function metaString(fields: Map<string, string>, key: string): string | null {
  const raw = fields.get(key);
  return raw === undefined || raw === "" ? null : raw;
}

function metaNumber(fields: Map<string, string>, key: string): number | null {
  const raw = fields.get(key);
  if (raw === undefined) return null;
  const v = Number(raw);
  return Number.isFinite(v) ? v : null;
}

export function parseShotCsv(text: string): ParsedShot {
  /* The writer only ever emits \n, but a file that has been through a
   * spreadsheet, an email client or a Windows editor comes back with \r\n — and
   * a stray \r would otherwise attach itself to the last column of every row
   * and fail the numeric check on t_ms alone, for every row, on a file that is
   * otherwise perfect. Normalising a line ending is not the same as relaxing
   * anything above. */
  const lines = text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));

  const warnings: string[] = [];
  const preamble: string[] = [];
  let i = 0;
  while (i < lines.length && (lines[i] ?? "").startsWith("#")) {
    preamble.push((lines[i] ?? "").replace(/^#\s?/, ""));
    i++;
  }

  const headerLine = lines[i];
  /* Blank as well as absent: every file ends in a newline, so a file that is
   * nothing but comments leaves a trailing "" here rather than running out of
   * lines. Without this the column checks below complain that column 1 is "",
   * which is true and useless. */
  if (headerLine === undefined || headerLine.trim() === "") {
    throw new ShotCsvError("the file has no rows — only comments.");
  }
  i++;

  /* Resolve by NAME. This is the divergence; everything else follows from it. */
  const fileHeaders = headerLine.split(",").map((h) => h.trim());
  const indexOf = new Map<string, number>();
  fileHeaders.forEach((h, idx) => {
    if (h === "") return;
    if (indexOf.has(h)) {
      throw new ShotCsvError(`the header names "${h}" twice — column ${idx + 1} is a duplicate.`);
    }
    indexOf.set(h, idx);
  });

  if (!indexOf.has(TIME_COLUMN)) {
    throw new ShotCsvError(
      `the header has no "${TIME_COLUMN}" column, so there is no time axis. ` +
        `This is probably not a philcoino shot export — its header begins ` +
        `"${fileHeaders.slice(0, 3).join(",")}".`,
    );
  }

  const known = new Map<string, ColumnKind>(COLUMNS.map((c) => [c.header, c.kind]));
  const unknownColumns = fileHeaders.filter((h) => h !== "" && !known.has(h));
  const missingColumns = COLUMNS.map((c) => c.header).filter((h) => !indexOf.has(h));

  /* A file carrying t_s, phase and nothing else parses cleanly and draws
   * nothing, which looks exactly like a shot where every sensor failed. That is
   * the one shape worth refusing outright. */
  const dataColumns = fileHeaders.filter(
    (h) => h !== "" && h !== TIME_COLUMN && h !== "phase",
  );
  if (dataColumns.length === 0) {
    throw new ShotCsvError("the file has a time column but no data columns.");
  }

  if (unknownColumns.length > 0) {
    warnings.push(
      `columns this build does not know, kept as extra: ${unknownColumns.join(", ")}. ` +
        `The machine's exporter is ahead of journal/shared/src/columns.ts.`,
    );
  }
  if (missingColumns.length > 0) {
    warnings.push(
      `columns absent from this file, stored as null: ${missingColumns.join(", ")}. ` +
        `The file predates them.`,
    );
  }

  const fields = preambleFields(preamble);
  const meta: ShotMeta = {
    ended: fields.get("ended") ?? null,
    duration_s: metaNumber(fields, "duration_s"),
    delivered_g: metaNumber(fields, "delivered_g"),
    net_g: metaNumber(fields, "net_g"),
    samples: metaNumber(fields, "samples"),
    sim: fields.get("sim") === "1",
    net_at: fields.get("net_at") ?? null,
    /* The writer emits `firmware_version=` with nothing after it when /api/ota
     * did not answer, so an empty string means the same thing as an absent key
     * and must not reach a column as "". */
    app_version: metaString(fields, "app_version"),
    firmware_version: metaString(fields, "firmware_version"),
    taste: (TASTES as readonly string[]).includes(fields.get("taste") ?? "") ? (fields.get("taste") as Taste) : null,
  };

  const configUnavailable = fields.get("config") === "unavailable";
  let config: Record<string, string> | null = null;
  if (!configUnavailable) {
    const entries = [...fields].filter(([k]) => !META_KEYS.has(k) && k !== "config");
    config = entries.length > 0 ? Object.fromEntries(entries) : null;
  }

  const truncated = preamble.some((l) => l.startsWith("TRUNCATED"));

  /* Columnar accumulators, one per column the file actually carries plus one
   * per known column it does not (so a consumer can rely on every key being
   * present, holding nulls). */
  const samples: ColumnarSamples = {};
  const kindOf = new Map<string, ColumnKind>();
  for (const c of COLUMNS) {
    if (CONSTANT_COLUMNS.includes(c.header)) continue;
    samples[c.header] = [];
    kindOf.set(c.header, c.kind);
  }
  const extra: Record<string, (number | string | null)[]> = {};
  for (const h of unknownColumns) extra[h] = [];

  const width = fileHeaders.length;
  const t: number[] = [];
  let unknownPhaseSeen = false;

  for (; i < lines.length; i++) {
    const line = lines[i] ?? "";
    /* The writer ends the file with a newline, so the final split is empty. */
    if (line === "") continue;
    /* A comment after the header. The writer never emits one, but pandas would
     * accept it and so should this — dropping it costs nothing. */
    if (line.startsWith("#")) continue;

    /* No quote handling, and none is possible to need: app/src/shotCsv.ts
     * cannot emit a field that would want it — `phase` is one of five fixed
     * identifiers and every number goes through toFixed or String. Do not add
     * escaping machinery to a format that cannot produce a field needing it. */
    const row = line.split(",");
    if (row.length !== width) {
      throw new ShotCsvError(
        `line ${i + 1} has ${row.length} fields, expected ${width}.`,
      );
    }

    const tRaw = row[indexOf.get(TIME_COLUMN) ?? 0] ?? "";
    const tv = num(tRaw, i + 1, TIME_COLUMN);
    if (tv === null) {
      throw new ShotCsvError(`line ${i + 1}: ${TIME_COLUMN} is empty, and it is the time axis.`);
    }
    const prev = t[t.length - 1];
    if (prev !== undefined && tv <= prev) {
      throw new ShotCsvError(
        `line ${i + 1}: ${TIME_COLUMN} goes from ${prev} back to ${tv}. Rows must be in order.`,
      );
    }
    t.push(tv);

    for (const [header, kind] of kindOf) {
      const idx = indexOf.get(header);
      const col = samples[header];
      if (col === undefined) continue;
      if (idx === undefined) {
        /* Absent from this file. Null, for every row, so the column exists and
         * is honestly empty rather than absent and ambiguous. */
        (col as (number | null)[]).push(null);
        continue;
      }
      const raw = row[idx] ?? "";
      if (kind === "phase") {
        const p = raw.trim();
        if (p !== "" && !KNOWN_PHASES.includes(p) && !unknownPhaseSeen) {
          unknownPhaseSeen = true;
          warnings.push(
            `phase "${p}" is not one of ${KNOWN_PHASES.join(", ")}. Kept as written.`,
          );
        }
        (col as (string | null)[]).push(p === "" ? null : p);
      } else if (kind === "bool") {
        const b = bool(raw, i + 1, header);
        (col as (number | null)[]).push(b === null ? null : b ? 1 : 0);
      } else {
        (col as (number | null)[]).push(num(raw, i + 1, header));
      }
    }

    for (const h of unknownColumns) {
      const idx = indexOf.get(h);
      const raw = idx === undefined ? "" : (row[idx] ?? "").trim();
      const arr = extra[h];
      if (arr === undefined) continue;
      if (raw === "") arr.push(null);
      else {
        const v = Number(raw);
        arr.push(Number.isFinite(v) ? v : raw);
      }
    }
  }

  if (t.length === 0) {
    throw new ShotCsvError("the file has a header but no samples.");
  }

  samples[TIME_COLUMN] = t;

  /* The preamble's own count against what we read. They disagree only if the
   * file was truncated by something other than the writer's own cap — a partial
   * download, a full disk — which is worth saying rather than silently
   * importing three quarters of a shot. */
  if (meta.samples !== null && meta.samples !== t.length) {
    warnings.push(
      `the preamble claims ${meta.samples} samples but the file carries ${t.length}. ` +
        `The file may be incomplete.`,
    );
  }

  let recipe: Recipe | null = null;
  const recipeLine = preamble.find(l => l.startsWith("recipe_json="));
  if (recipeLine && recipeLine !== "recipe_json=unavailable") {
    try { recipe = parseRecipe(JSON.parse(recipeLine.slice("recipe_json=".length))); }
    catch { warnings.push("Recipe snapshot is invalid or unsupported; the original file has been retained."); }
  }
  return {
    recipe,
    header: headerLine,
    preamble,
    meta,
    config,
    truncated,
    samples,
    sampleCount: t.length,
    unknownColumns,
    missingColumns,
    extra: Object.keys(extra).length > 0 ? extra : null,
    warnings,
  };
}
