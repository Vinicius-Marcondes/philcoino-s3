/* Ingest against a real Postgres.
 *
 * Needs `docker compose up -d db`. Not mocked: the things worth testing here
 * are the unique constraint, the transaction and the columnar-to-rows pivot,
 * and a fake database has opinions about none of them.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";

import { shots, shotSamples } from "../src/schema.js";
/* Safe only because bunfig.toml preloads server/test/setup.ts, which rewrites
 * DATABASE_URL to a test database before this module is evaluated. Read that
 * file before changing how any test reaches the database. */
import { db } from "../src/db.js";
import { ingestFile } from "../src/ingest.js";

const DIR = join(import.meta.dir, "fixtures");
const FILES = readdirSync(DIR).filter((f) => f.endsWith(".csv")).sort();
const read = (f: string) => readFileSync(join(DIR, f), "utf8");

/** Five of the six fixtures predate pump_applied_pct, step_index and
 *  flow_target_mls, so each of those carries exactly one warning saying so;
 *  the 2026-09-21 export is current with columns.ts and carries none. What the
 *  tests below actually need from this is that a DATE never produced a stored
 *  sentence, so the assertion is "nothing here is about anything else". The
 *  same helper, and the same argument, is in shared/test/parseShotCsv.ts. */
function onlyPredatesWarnings(warnings: readonly string[] | null): void {
  for (const w of warnings ?? []) {
    expect(w).toContain("columns absent from this file, stored as null");
  }
}

async function wipe() {
  await db.delete(shotSamples);
  await db.delete(shots);
}

beforeAll(wipe);
afterAll(wipe);

describe("ingest", () => {
  test("all six real exports import", async () => {
    for (const f of FILES) {
      const r = await ingestFile({ filename: f, text: read(f) });
      expect(r.outcome, `${f}: ${r.message}`).toBe("imported");
      expect(r.id).not.toBeNull();
      onlyPredatesWarnings(r.warnings);
    }
    const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(shots);
    expect(row!.n).toBe(6);
  });

  test("uploading the same folder again is six duplicates, not six more shots", async () => {
    for (const f of FILES) {
      const r = await ingestFile({ filename: f, text: read(f) });
      expect(r.outcome).toBe("duplicate");
      expect(r.id).not.toBeNull();
    }
    const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(shots);
    expect(row!.n).toBe(6);
  });

  test("samples land, one row per sample, with the file's own values", async () => {
    const f = "shot-2026-09-06-1637-19s-15.3g-target.csv";
    const [shot] = await db.select().from(shots).where(eq(shots.filename, f));
    expect(shot!.sampleCount).toBe(76);

    const rows = await db
      .select()
      .from(shotSamples)
      .where(eq(shotSamples.shot_id, shot!.id))
      .orderBy(shotSamples.t_s);
    expect(rows.length).toBe(76);

    const first = rows[0]!;
    expect(first.t_s).toBe(0);
    expect(first.phase).toBe("preinfusion");
    expect(first.t_ms).toBe(150112);
    expect(first.brew_c).toBeCloseTo(94.75, 2);
    /* The wire's duty, not a percentage. */
    expect(first.heater).toBe(0);
    expect(rows[1]!.weight_g).toBeCloseTo(-0.03, 2);
  });

  test("the preamble, the metrics and the date are all stored", async () => {
    const f = "shot-2026-09-06-1637-19s-15.3g-target.csv";
    const [shot] = await db.select().from(shots).where(eq(shots.filename, f));
    expect(shot!.ended).toBe("target");
    expect(shot!.netG).toBeCloseTo(15.26, 2);
    expect(shot!.deliveredG).toBeCloseTo(30.21, 2);
    expect(shot!.sim).toBe(false);
    expect(shot!.truncated).toBe(false);
    expect(shot!.config).toMatchObject({ brew_setpoint_c: "94.0" });
    expect(shot!.header).toStartWith("t_s,phase,pressure_bar");
    expect(shot!.firstDropS).toBe(11.5);
    expect(shot!.preinfusionS).toBe(9);

    /* From the filename, and it says so. */
    expect(shot!.pulledAtSource).toBe("filename");
    expect(shot!.pulledAt!.getFullYear()).toBe(2026);
    expect(shot!.pulledAt!.getHours()).toBe(16);
  });

  test("raw_csv round-trips byte for byte", async () => {
    for (const f of FILES) {
      const [shot] = await db.select().from(shots).where(eq(shots.filename, f));
      expect(shot!.rawCsv).toBe(read(f));
    }
  });

  test("a renamed file falls back to mtime and SAYS SO", async () => {
    const mtime = new Date(2020, 0, 2, 3, 4);
    const r = await ingestFile({
      filename: "my-best-shot-ever.csv",
      text: read(FILES[0]!),
      mtime,
    });
    /* Same bytes as an already-imported file, so this is a duplicate — which is
     * itself the right answer, and proves the hash is over content and not the
     * name. */
    expect(r.outcome).toBe("duplicate");

    /* Now with content nothing has seen. */
    const altered = read(FILES[0]!).replace("# philcoino", "# philcoino (copy)");
    const r2 = await ingestFile({ filename: "renamed.csv", text: altered, mtime });
    expect(r2.outcome).toBe("imported");
    const [shot] = await db.select().from(shots).where(eq(shots.filename, "renamed.csv"));
    expect(shot!.pulledAtSource).toBe("mtime");
    expect(shot!.pulledAt!.getFullYear()).toBe(2020);
    /* The SOURCE says it came from an mtime. It is not also said in a stored
     * sentence — see the two tests above. */
    onlyPredatesWarnings(shot!.warnings);
  });

  test("an odd figure in the name does not cost the date", async () => {
    /* REGRESSION, from real data. The scale was knocked mid-shot, so the writer
     * put a negative net weight in the filename and the original all-or-nothing
     * pattern rejected the whole name — filing a shot stamped 2026-09-08 09:26
     * as having no date, and then telling the operator to set one by hand. */
    const r = await ingestFile({
      filename: "shot-2026-09-08-0926-57s--296.5g-target.csv",
      text: read(FILES[0]!).replace("# philcoino", "# philcoino (knocked)"),
    });
    expect(r.outcome).toBe("imported");
    const [shot] = await db.select().from(shots).where(eq(shots.id, r.id!));
    expect(shot!.pulledAtSource).toBe("filename");
    expect(shot!.pulledAt!.getFullYear()).toBe(2026);
    expect(shot!.pulledAt!.getMonth()).toBe(8);
    expect(shot!.pulledAt!.getDate()).toBe(8);
    expect(shot!.pulledAt!.getHours()).toBe(9);
    expect(shot!.pulledAt!.getMinutes()).toBe(26);
  });

  test("a date the operator must supply carries no stored warning about it", async () => {
    /* `warnings` is written once at ingest and never revisited, so anything in
     * it that an edit can resolve becomes a sentence that cannot be dismissed.
     * The absence of a date is said by the FIELD — pulled_at null, source null
     * — which the client reads live. */
    const r = await ingestFile({
      filename: "renamed-by-hand.csv",
      text: read(FILES[1]!).replace("# philcoino", "# philcoino (renamed)"),
    });
    expect(r.outcome).toBe("imported");
    const [shot] = await db.select().from(shots).where(eq(shots.id, r.id!));
    expect(shot!.pulledAt).toBeNull();
    expect(shot!.pulledAtSource).toBeNull();
    onlyPredatesWarnings(shot!.warnings);
    onlyPredatesWarnings(r.warnings);
  });

  test("an mtime fallback carries no stored warning either", async () => {
    const r = await ingestFile({
      filename: "also-renamed.csv",
      text: read(FILES[2]!).replace("# philcoino", "# philcoino (also)"),
      mtime: new Date(2020, 0, 2, 3, 4),
    });
    const [shot] = await db.select().from(shots).where(eq(shots.id, r.id!));
    expect(shot!.pulledAtSource).toBe("mtime");
    onlyPredatesWarnings(shot!.warnings);
  });

  test("a file that is not a shot export is an error, not a crash", async () => {
    const r = await ingestFile({ filename: "budget.csv", text: "a,b\n1,2\n" });
    expect(r.outcome).toBe("error");
    expect(r.message).toContain("t_s");
    expect(r.id).toBeNull();
  });

  test("an unknown column survives into extra", async () => {
    const text = read(FILES[0]!)
      .split("\n")
      .map((l, i, all) => {
        const h = all.findIndex((x) => !x.startsWith("#"));
        if (l === "" || l.startsWith("#")) return l;
        return i === h ? `${l},group_c` : `${l},93.5`;
      })
      .join("\n");
    const r = await ingestFile({ filename: "future-build.csv", text });
    expect(r.outcome).toBe("imported");
    const [shot] = await db.select().from(shots).where(eq(shots.id, r.id!));
    expect(shot!.unknownColumns).toEqual(["group_c"]);
    const rows = await db
      .select()
      .from(shotSamples)
      .where(eq(shotSamples.shot_id, r.id!))
      .limit(1);
    expect(rows[0]!.extra).toEqual({ group_c: 93.5 });
  });

  test("a recipe column lands in its own column, not in extra", async () => {
    /* The other half of the test above, and the reason it is worth having:
     * step_index spent a release in `extra` and the metrics read it from
     * there. Once columns.ts knows a name, the bag must not still be where the
     * value is — a row with both would mean two answers to one question. */
    const text = read(FILES[0]!)
      .split("\n")
      .map((l, i, all) => {
        const h = all.findIndex((x) => !x.startsWith("#"));
        if (l === "" || l.startsWith("#")) return l;
        return i === h ? `${l},step_index,flow_target_mls` : `${l},2,2.5`;
      })
      .join("\n");
    const r = await ingestFile({ filename: "recipe-build.csv", text });
    expect(r.outcome, r.message ?? "").toBe("imported");
    const [shot] = await db.select().from(shots).where(eq(shots.id, r.id!));
    expect(shot!.unknownColumns).toEqual([]);
    const rows = await db
      .select()
      .from(shotSamples)
      .where(eq(shotSamples.shot_id, r.id!))
      .limit(1);
    expect(rows[0]!.step_index).toBe(2);
    expect(rows[0]!.flow_target_mls).toBeCloseTo(2.5, 5);
    expect(rows[0]!.extra).toBeNull();
  });

  test("a taste answer from the machine becomes a tag, never a setting", async () => {
    /* The machine's result card adds `taste=` to the preamble when someone
     * answers "how did it taste?". It must land as an editable tag and be held
     * out of `config`, where an unknown key would read as a machine setting. */
    const base = read("shot-2026-09-21-0934-30s-33.3g-target.csv");
    const text = base.replace(/^(#[^\n]*\n)/, "$1# taste=right\n");
    const r = await ingestFile({ filename: "tasted.csv", text });
    expect(r.outcome, r.message ?? "").toBe("imported");
    const [shot] = await db.select().from(shots).where(eq(shots.id, r.id!));
    expect(shot!.tags).toEqual(["just right"]);
    expect(Object.keys(shot!.config ?? {})).not.toContain("taste");
    expect(shot!.journaledAt).toBeNull();
    await db.delete(shots).where(eq(shots.id, r.id!));
  });

  test("deleting a shot takes its samples with it", async () => {
    const [shot] = await db.select().from(shots).where(eq(shots.filename, "renamed.csv"));
    await db.delete(shots).where(eq(shots.id, shot!.id));
    const rows = await db
      .select()
      .from(shotSamples)
      .where(eq(shotSamples.shot_id, shot!.id));
    expect(rows.length).toBe(0);
  });
});
