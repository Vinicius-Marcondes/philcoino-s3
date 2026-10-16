import { Hono, type Context } from "hono";
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { ShotSamples, UploadResponse, UploadResult } from "shared";
import { CONSTANT_COLUMNS, COLUMNS } from "shared";

import { db } from "../db.js";
import { coffees, shots, shotSamples } from "../schema.js";
import { ingestFile } from "../ingest.js";
import { toDetail, toSummary } from "../serialise.js";

export const shotRoutes = new Hono();

/** Sample columns, resolved once. Excludes t_s and phase, which are returned
 *  as their own top-level arrays because every consumer wants them separately. */
const SAMPLE_KEYS = COLUMNS.map((c) => c.header).filter(
  (h) => !CONSTANT_COLUMNS.includes(h) && h !== "t_s" && h !== "phase",
);

/* ---------------------------------------------------------------- upload -- */

/* Bulk is the same path called once per file, so a folder drop and a single
 * file cannot behave differently. Each file gets its own outcome: one bad CSV
 * in a folder of forty must not fail the other thirty-nine. */
export const uploadShots = async (c: Context) => {
  const form = await c.req.formData();
  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  if (files.length === 0) return c.json({ error: "no files" }, 400);

  const results: UploadResult[] = [];
  for (const file of files) {
    try {
      results.push(
        await ingestFile({
          filename: file.name,
          text: await file.text(),
          mtime: file.lastModified > 0 ? new Date(file.lastModified) : undefined,
        }),
      );
    } catch (err) {
      /* An unexpected throw is this server's bug, but it must not take the rest
       * of the batch with it. */
      results.push({
        filename: file.name,
        outcome: "error",
        id: null,
        message: err instanceof Error ? err.message : String(err),
        warnings: [],
      });
    }
  }

  const body: UploadResponse = {
    results,
    imported: results.filter((r) => r.outcome === "imported").length,
    duplicates: results.filter((r) => r.outcome === "duplicate").length,
    errors: results.filter((r) => r.outcome === "error").length,
  };
  return c.json(body);
};
/* Mounted here for the session, and in app.ts a second time ahead of the
 * session gate for the machine's panel, which uploads with a device token. */
shotRoutes.post("/", uploadShots);

/* ------------------------------------------------------------------ list -- */

shotRoutes.get("/", async (c) => {
  const q = c.req.query();
  const limit = Math.min(Number(q["limit"] ?? 100) || 100, 500);
  const offset = Number(q["offset"] ?? 0) || 0;

  const where = [];
  if (q["recipe"]) where.push(eq(shots.recipeHash, q["recipe"]));
  if (q["coffee"] !== undefined && q["coffee"] !== "") {
    where.push(eq(shots.coffeeId, q["coffee"]));
  }
  if (q["from"] !== undefined && q["from"] !== "") {
    where.push(gte(shots.pulledAt, new Date(q["from"])));
  }
  if (q["to"] !== undefined && q["to"] !== "") {
    where.push(lte(shots.pulledAt, new Date(q["to"])));
  }
  if (q["rated"] === "1") where.push(isNotNull(shots.rating));
  if (q["rated"] === "0") where.push(isNull(shots.rating));
  /* "Needs notes": no rating AND no written note. A shot with a note but no
   * star has been dealt with. */
  if (q["unjournaled"] === "1") {
    where.push(and(isNull(shots.rating), isNull(shots.notes)));
  }
  if (q["q"] !== undefined && q["q"] !== "") {
    const term = `%${q["q"]}%`;
    where.push(
      or(ilike(shots.notes, term), ilike(shots.filename, term), ilike(shots.grindNote, term)),
    );
  }
  const filter = where.length > 0 ? and(...where) : undefined;

  const rows = await db
    .select({ shot: shots, coffee: coffees })
    .from(shots)
    .leftJoin(coffees, eq(shots.coffeeId, coffees.id))
    .where(filter)
    /* Newest first, and NULLS LAST so undated shots do not sit above today's.
     * A shot with no date is a problem to fix, not the most recent thing. */
    .orderBy(sql`${shots.pulledAt} desc nulls last`, desc(shots.createdAt))
    .limit(limit)
    .offset(offset);

  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(shots)
    .where(filter);

  return c.json({
    shots: rows.map((r) => toSummary(r.shot, r.coffee)),
    total: count?.n ?? 0,
  });
});

/* ---------------------------------------------------------------- detail -- */

async function loadShot(id: string) {
  const rows = await db
    .select({ shot: shots, coffee: coffees })
    .from(shots)
    .leftJoin(coffees, eq(shots.coffeeId, coffees.id))
    .where(eq(shots.id, id))
    .limit(1);
  return rows[0];
}

shotRoutes.get("/:id", async (c) => {
  const row = await loadShot(c.req.param("id"));
  if (row === undefined) return c.json({ error: "no such shot" }, 404);
  return c.json(toDetail(row.shot, row.coffee));
});

/* Columnar: uPlot's own data shape, and about a third the bytes of row
 * objects. Do not "tidy" this into an array of objects. */
async function samplesFor(id: string): Promise<ShotSamples> {
  const rows = await db
    .select()
    .from(shotSamples)
    .where(eq(shotSamples.shot_id, id))
    .orderBy(asc(shotSamples.t_s));

  const columns: Record<string, (number | null)[]> = {};
  for (const k of SAMPLE_KEYS) columns[k] = [];
  const extra: Record<string, (number | string | null)[]> = {};

  const t_s: number[] = [];
  const phase: (string | null)[] = [];

  for (const r of rows) {
    t_s.push(r.t_s);
    phase.push(r.phase);
    const row = r as unknown as Record<string, number | null>;
    for (const k of SAMPLE_KEYS) columns[k]!.push(row[k] ?? null);
    if (r.extra !== null && r.extra !== undefined) {
      for (const [k, v] of Object.entries(r.extra)) {
        (extra[k] ??= []).push(v);
      }
    }
  }

  return {
    id,
    t_s,
    phase,
    columns,
    extra: Object.keys(extra).length > 0 ? extra : null,
  };
}

shotRoutes.get("/:id/samples", async (c) => {
  const id = c.req.param("id");
  const row = await loadShot(id);
  if (row === undefined) return c.json({ error: "no such shot" }, 404);
  return c.json(await samplesFor(id));
});

/* The file back, unchanged. The archive must be able to give back exactly what
 * it was given — that is what makes keeping raw_csv worth the disk. */
shotRoutes.get("/:id/raw", async (c) => {
  const rows = await db
    .select({ raw: shots.rawCsv, filename: shots.filename })
    .from(shots)
    .where(eq(shots.id, c.req.param("id")))
    .limit(1);
  const row = rows[0];
  if (row === undefined) return c.json({ error: "no such shot" }, 404);
  return new Response(row.raw, {
    headers: {
      "content-type": "text/csv;charset=utf-8",
      "content-disposition": `attachment; filename="${row.filename.replace(/"/g, "")}"`,
    },
  });
});

/* --------------------------------------------------------------- journal -- */

/** Only these. A PATCH must never be able to rewrite a figure that came out of
 *  the machine — the journal is what the operator adds, and the measurements
 *  are what the file said. `pulled_at` is the one exception, because a file
 *  with no parseable date needs some way to get one. */
const JOURNAL_FIELDS = [
  "coffee_id",
  "dose_g",
  "grind",
  "grind_note",
  "rating",
  "acidity",
  "bitterness",
  "body",
  "notes",
  "tags",
  "pulled_at",
] as const;

const COLUMN_FOR: Record<string, string> = {
  coffee_id: "coffeeId",
  dose_g: "doseG",
  grind: "grind",
  grind_note: "grindNote",
  rating: "rating",
  acidity: "acidity",
  bitterness: "bitterness",
  body: "body",
  notes: "notes",
  tags: "tags",
  pulled_at: "pulledAt",
};

shotRoutes.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json()) as Record<string, unknown>;

  const patch: Record<string, unknown> = {};
  for (const f of JOURNAL_FIELDS) {
    if (!(f in body)) continue;
    const v = body[f];
    const col = COLUMN_FOR[f]!;
    if (f === "pulled_at") {
      patch[col] = v === null || v === "" ? null : new Date(String(v));
      /* Set by hand, and the shot should say so rather than keep claiming the
       * filename or an mtime it no longer reflects. */
      patch["pulledAtSource"] = v === null || v === "" ? null : "manual";
    } else if (f === "tags") {
      patch[col] = Array.isArray(v) ? v.map(String) : [];
    } else if (v === null || v === "") {
      patch[col] = null;
    } else if (f === "notes" || f === "grind_note" || f === "coffee_id") {
      patch[col] = String(v);
    } else {
      const n = Number(v);
      patch[col] = Number.isFinite(n) ? n : null;
    }
  }

  if (Object.keys(patch).length === 0) return c.json({ error: "nothing to change" }, 400);

  /* Stamped whenever the journal is touched, so "n shots need notes" can mean
   * something and the dashboard can order by when it was written rather than
   * when the shot was pulled. */
  patch["journaledAt"] = new Date();

  const updated = await db
    .update(shots)
    .set(patch)
    .where(eq(shots.id, id))
    .returning({ id: shots.id });
  if (updated.length === 0) return c.json({ error: "no such shot" }, 404);

  const row = await loadShot(id);
  return c.json(toDetail(row!.shot, row!.coffee));
});

shotRoutes.delete("/:id", async (c) => {
  /* Samples go with it — the FK is ON DELETE CASCADE. */
  const gone = await db
    .delete(shots)
    .where(eq(shots.id, c.req.param("id")))
    .returning({ id: shots.id });
  if (gone.length === 0) return c.json({ error: "no such shot" }, 404);
  return c.json({ ok: true });
});

/* --------------------------------------------------------------- compare -- */

/* One request for up to four shots. Four round trips would each cost a
 * connection and arrive at different times, which on a chart means the traces
 * pop in one by one. */
export const compareRoute = new Hono().get("/", async (c) => {
  const ids = (c.req.query("ids") ?? "").split(",").filter((s) => s !== "");
  if (ids.length === 0) return c.json({ error: "no ids" }, 400);
  if (ids.length > 4) return c.json({ error: "at most four shots" }, 400);

  const rows = await db
    .select({ shot: shots, coffee: coffees })
    .from(shots)
    .leftJoin(coffees, eq(shots.coffeeId, coffees.id))
    .where(inArray(shots.id, ids));

  /* Answer in the order asked for, not the order Postgres returned. The client
   * assigns colours by position and a reordered response would silently
   * recolour every trace between one load and the next. */
  const byId = new Map(rows.map((r) => [r.shot.id, r]));
  const ordered = ids.map((id) => byId.get(id)).filter((r) => r !== undefined);

  return c.json({
    shots: ordered.map((r) => toSummary(r.shot, r.coffee)),
    samples: await Promise.all(ordered.map((r) => samplesFor(r.shot.id))),
  });
});
