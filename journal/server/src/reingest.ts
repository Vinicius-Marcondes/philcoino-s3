import { recipeHash } from "./recipeHash.js";
/* Rebuild every derived field from the stored file.
 *
 * This is the command journal/AGENTS.md and docs/07-journal.md both cite as the
 * reason raw_csv is worth its ~12 KB a shot: metrics are computed once at
 * ingest, so a fix in metrics.ts or parseShotCsv.ts does not reach shots
 * already imported. Rather than asking the operator to find and re-upload
 * everything, this re-reads what is already stored.
 *
 *     bun run reingest          apply
 *     bun run reingest --dry    say what would change, touch nothing
 *
 * WHAT IT MUST NOT TOUCH, and this is the whole risk of the command:
 *
 *   - Every journal field. The bean, dose, grind, rating and notes came from a
 *     person and exist nowhere else. There is no re-deriving them.
 *   - A pulled_at that was set BY HAND. The filename parser has improved before
 *     and will again, so a reingest can now find a date where it once found
 *     none — but if the operator has already corrected one, the file is exactly
 *     the thing that was wrong about it. Overwriting that would be this command
 *     silently undoing the fix it exists to deliver.
 */

import { eq } from "drizzle-orm";
import { parseShotCsv, parseShotFilename, shotMetrics, ShotCsvError, stepIndexOf } from "shared";

import { db } from "./db.js";
import { shots, shotSamples } from "./schema.js";
import { sampleRows } from "./ingest.js";
import { SHOT_TZ } from "./zone.js";

const dry = process.argv.includes("--dry");

const rows = await db
  .select({
    id: shots.id,
    filename: shots.filename,
    rawCsv: shots.rawCsv,
    pulledAt: shots.pulledAt,
    pulledAtSource: shots.pulledAtSource,
    warnings: shots.warnings,
    firstDropS: shots.firstDropS,
  })
  .from(shots);

console.log(`${rows.length} shot${rows.length === 1 ? "" : "s"}${dry ? " (dry run)" : ""}\n`);

let changed = 0;
let failed = 0;

for (const row of rows) {
  let parsed;
  try {
    parsed = parseShotCsv(row.rawCsv);
  } catch (err) {
    failed++;
    console.log(
      `  FAILED  ${row.filename}\n          ${err instanceof ShotCsvError ? err.message : String(err)}`,
    );
    continue;
  }

  const facts = parseShotFilename(row.filename, SHOT_TZ);
  const metrics = shotMetrics(parsed.samples, parsed.recipe?.extraction_step, stepIndexOf(parsed));

  /* A hand-set date is the operator's, not the file's. See the header. */
  const manual = row.pulledAtSource === "manual";
  const pulledAt = manual ? row.pulledAt : (facts.pulledAt ?? row.pulledAt);
  const pulledAtSource = manual
    ? "manual"
    : facts.pulledAt !== null
      ? "filename"
      : row.pulledAt !== null
        ? "mtime"
        : null;

  const warnings = [...parsed.warnings];
  if (facts.ended !== null && parsed.meta.ended !== null && facts.ended !== parsed.meta.ended) {
    warnings.push(
      `the filename says the shot ended "${facts.ended}" but the file says ` +
        `"${parsed.meta.ended}". The file has been renamed, so its date may be wrong too.`,
    );
  }

  const notes: string[] = [];
  const was = (row.warnings ?? []).join("|");
  if (was !== warnings.join("|")) {
    notes.push(`warnings ${(row.warnings ?? []).length} → ${warnings.length}`);
  }
  if (row.pulledAtSource !== pulledAtSource) {
    notes.push(`date ${row.pulledAtSource ?? "none"} → ${pulledAtSource ?? "none"}`);
  } else if ((row.pulledAt?.getTime() ?? null) !== (pulledAt?.getTime() ?? null)) {
    /* Same source, different instant: the parser read the same stamp
     * differently. The UTC-container fix moved every filename date by three
     * hours, and without this a dry run reported all of them as "same". */
    notes.push(`date ${row.pulledAt?.toISOString() ?? "none"} → ${pulledAt?.toISOString() ?? "none"}`);
  }
  if (row.firstDropS !== metrics.first_drop_s) {
    notes.push(`first_drop ${row.firstDropS ?? "—"} → ${metrics.first_drop_s ?? "—"}`);
  }

  if (notes.length > 0) changed++;
  const line = `  ${notes.length > 0 ? "UPDATED" : "same   "}  ${row.filename}`;
  console.log(notes.length > 0 ? `${line}\n          ${notes.join(", ")}` : line);

  if (dry) continue;

  await db.transaction(async (tx) => {
    await tx
      .update(shots)
      .set({
        pulledAt,
        pulledAtSource,
        ended: parsed.meta.ended,
        netAt: parsed.meta.net_at,
        /* Re-derived like everything else here. A file uploaded before the
         * writer stamped itself has no versions to find and stays null — this
         * cannot invent them, it just stops them being missed on files that do
         * carry them and were ingested before the columns existed. */
        appVersion: parsed.meta.app_version,
        firmwareVersion: parsed.meta.firmware_version,
        durationS: parsed.meta.duration_s,
        deliveredG: parsed.meta.delivered_g,
        netG: parsed.meta.net_g,
        sampleCount: parsed.sampleCount,
        truncated: parsed.truncated,
        config: parsed.config,
        recipeSnapshot: parsed.recipe,
        recipeHash: parsed.recipe ? await recipeHash(parsed.recipe) : null,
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
        /* Every journal column is absent from this object on purpose. */
      })
      .where(eq(shots.id, row.id));

    await tx.delete(shotSamples).where(eq(shotSamples.shot_id, row.id));
    const fresh = sampleRows(row.id, parsed.samples, parsed.extra);
    for (let i = 0; i < fresh.length; i += 500) {
      await tx.insert(shotSamples).values(fresh.slice(i, i + 500));
    }
  });
}

console.log(
  `\n${changed} changed, ${rows.length - changed - failed} unchanged` +
    (failed > 0 ? `, ${failed} failed` : ""),
);
process.exit(failed > 0 ? 1 : 0);
