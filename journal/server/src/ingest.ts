import { recipeHash } from "./recipeHash.js";
/* One uploaded file becomes one shot.
 *
 * The only way a shot enters the archive. Bulk upload is this, called once per
 * file — there is no separate bulk path, so a folder drop and a single file
 * cannot diverge in behaviour.
 */

import { eq } from "drizzle-orm";
import {
  CONSTANT_COLUMNS,
  COLUMNS,
  parseShotCsv,
  parseShotFilename,
  shotMetrics,
  stepIndexOf,
  ShotCsvError,
  type PulledAtSource,
  type Taste,
  type UploadResult,
} from "shared";

import { db } from "./db.js";
import { shots, shotSamples } from "./schema.js";
import { SHOT_TZ } from "./zone.js";

/** Postgres will take far more in one statement, but a 400-sample shot is one
 *  round trip at this size and a pathological file stays bounded. */
const INSERT_CHUNK = 500;

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface IngestInput {
  filename: string;
  text: string;
  /** Last-modified, when the browser supplied one. The fallback clock, used
   *  only when the filename does not carry a stamp. */
  mtime?: Date | undefined;
}

/** The tag each answer becomes. Words a person would write, not the CSV's. */
const TASTE_TAG: Record<Taste, string> = { sour: "sour", right: "just right", bitter: "bitter" };

export async function ingestFile(input: IngestInput): Promise<UploadResult> {
  const { filename, text } = input;

  const hash = await sha256(text);

  /* Dedupe before parsing. The common bulk case is re-dropping a folder that is
   * mostly already here, and hashing is far cheaper than parsing 400 rows to
   * discover we have it. */
  const existing = await db
    .select({ id: shots.id })
    .from(shots)
    .where(eq(shots.sha256, hash))
    .limit(1);
  const already = existing[0];
  if (already !== undefined) {
    return {
      filename,
      outcome: "duplicate",
      id: already.id,
      message: "already in the archive",
      warnings: [],
    };
  }

  let parsed;
  try {
    parsed = parseShotCsv(text);
  } catch (err) {
    /* A ShotCsvError names the line and the column. Anything else is a bug
     * here rather than a bad file, and saying so stops the operator hunting
     * through a perfectly good CSV. */
    const message =
      err instanceof ShotCsvError
        ? err.message
        : `could not read this file: ${err instanceof Error ? err.message : String(err)}`;
    return { filename, outcome: "error", id: null, message, warnings: [] };
  }

  const facts = parseShotFilename(filename, SHOT_TZ);
  const warnings = [...parsed.warnings];

  /* THE FILENAME IS THE ONLY CLOCK — see shared/src/filename.ts. Which source
   * won is recorded, because an mtime presented as a pull time is a lie that
   * cannot be seen on a time axis: a file copied between machines carries a
   * today, and every copied file carries the same one. */
  let pulledAt: Date | null = facts.pulledAt;
  let pulledAtSource: PulledAtSource | null = pulledAt === null ? null : "filename";
  if (pulledAt === null && input.mtime !== undefined) {
    pulledAt = input.mtime;
    pulledAtSource = "mtime";
  }

  /* NEITHER OF THOSE ADDS A WARNING, and that is the fix for a real bug rather
   * than an omission.
   *
   * They used to. But `warnings` is written once at ingest and never touched
   * again, while "this shot has no date" stops being true the moment the
   * operator types one — so the shot screen showed a live banner derived from
   * pulled_at_source that correctly said "set by hand", directly above a frozen
   * sentence still insisting the date could not be determined. It could not be
   * dismissed because nothing was wrong any more.
   *
   * The rule this leaves behind: `warnings` holds only facts about the FILE,
   * which no later edit can change — a column this build does not know, a
   * column the file predates, a sample count that disagrees with the preamble,
   * a name whose figures contradict the contents. Anything that a field on the
   * row already states, and that an edit can resolve, is DERIVED by the client
   * from that field. `pulled_at` and `pulled_at_source` say everything those
   * two sentences said, and they stay true. */

  /* A renamed file whose stamp survived but whose figures did not. The date is
   * the thing at risk, and it is the thing nothing else can check. */
  if (
    facts.ended !== null &&
    parsed.meta.ended !== null &&
    facts.ended !== parsed.meta.ended
  ) {
    warnings.push(
      `the filename says the shot ended "${facts.ended}" but the file says ` +
        `"${parsed.meta.ended}". The file has been renamed, so its date may be wrong too.`,
    );
  }

  const metrics = shotMetrics(parsed.samples, parsed.recipe?.extraction_step, stepIndexOf(parsed));

  /* sim is a per-shot constant that rides on every row. Hoisted rather than
   * repeated 400 times. The preamble carries it too; prefer that, and fall back
   * to the column for a file whose preamble predates it. */
  const simColumn = parsed.samples["sim"];
  const sim =
    parsed.meta.sim ||
    facts.sim ||
    (Array.isArray(simColumn) && simColumn.some((v) => v === 1));

  const contentHash = parsed.recipe ? await recipeHash(parsed.recipe) : null;
  const id = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(shots)
      .values({
        sha256: hash,
        filename,
        rawCsv: text,
        recipeSnapshot: parsed.recipe,
        recipeHash: contentHash,
        pulledAt,
        pulledAtSource,
        ended: parsed.meta.ended,
        netAt: parsed.meta.net_at,
        appVersion: parsed.meta.app_version,
        firmwareVersion: parsed.meta.firmware_version,
        durationS: parsed.meta.duration_s,
        deliveredG: parsed.meta.delivered_g,
        netG: parsed.meta.net_g,
        sampleCount: parsed.sampleCount,
        truncated: parsed.truncated,
        sim,
        config: parsed.config,
        preamble: parsed.preamble,
        header: parsed.header,
        unknownColumns: parsed.unknownColumns,
        missingColumns: parsed.missingColumns,
        warnings,
        peakBar: metrics.peak_bar,
        avgExtractBar: metrics.avg_extract_bar,
        peakFlowGs: metrics.peak_flow_gs,
        avgExtractFlowGs: metrics.avg_extract_flow_gs,
        firstDropS: metrics.first_drop_s,
        preinfusionS: metrics.preinfusion_s,
        extractS: metrics.extract_s,
        brewCMean: metrics.brew_c_mean,
        brewCSd: metrics.brew_c_sd,
        /* The one journal field the FILE may fill, and only here, on first
         * insert: how the shot tasted, if the machine's result card asked and
         * got an answer. A tag rather than a column because it is exactly what
         * a tag already is — a word the operator could have typed — and it
         * stays editable like any other. reingest.ts never writes `tags`, so a
         * tag removed by hand is not resurrected from the file. */
        ...(parsed.meta.taste ? { tags: [TASTE_TAG[parsed.meta.taste]] } : {}),
      })
      .returning({ id: shots.id });

    const shotId = inserted[0]?.id;
    if (shotId === undefined) throw new Error("insert returned no id");

    const rows = sampleRows(shotId, parsed.samples, parsed.extra);
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      await tx.insert(shotSamples).values(rows.slice(i, i + INSERT_CHUNK));
    }
    return shotId;
  });

  return { filename, outcome: "imported", id, message: null, warnings };
}

type SampleRow = typeof shotSamples.$inferInsert;

/** Columnar to rows.
 *
 * The one place the two shapes meet. Every key is a CSV header on both sides —
 * that is why schema.ts names its sample properties in snake_case — so this is
 * a lookup rather than a mapping table that could drift.
 */
export function sampleRows(
  shotId: string,
  samples: Record<string, unknown>,
  extra: Record<string, (number | string | null)[]> | null,
): SampleRow[] {
  const t = samples["t_s"] as number[];
  const headers = COLUMNS.map((c) => c.header).filter(
    (h) => !CONSTANT_COLUMNS.includes(h) && h !== "t_s",
  );
  const extraKeys = extra === null ? [] : Object.keys(extra);

  return t.map((tv, i) => {
    const row = { shot_id: shotId, t_s: tv } as Record<string, unknown>;
    for (const h of headers) {
      const col = samples[h] as (number | string | null)[] | undefined;
      row[h] = col === undefined ? null : (col[i] ?? null);
    }
    if (extraKeys.length > 0 && extra !== null) {
      const bag: Record<string, number | string | null> = {};
      for (const k of extraKeys) bag[k] = extra[k]?.[i] ?? null;
      row["extra"] = bag;
    }
    return row as SampleRow;
  });
}
