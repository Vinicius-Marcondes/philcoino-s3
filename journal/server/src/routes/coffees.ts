import { Hono } from "hono";
import { asc, eq, sql } from "drizzle-orm";

import { db } from "../db.js";
import { coffees, shots } from "../schema.js";
import { toCoffee } from "../serialise.js";

export const coffeeRoutes = new Hono();

const FIELDS: Record<string, string> = {
  name: "name",
  roaster: "roaster",
  origin: "origin",
  process: "process",
  roast_date: "roastDate",
  opened_on: "openedOn",
  notes: "notes",
  archived: "archived",
};

function patchFrom(body: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const [api, col] of Object.entries(FIELDS)) {
    if (!(api in body)) continue;
    const v = body[api];
    if (api === "archived") patch[col] = Boolean(v);
    else patch[col] = v === null || v === "" ? null : String(v);
  }
  return patch;
}

coffeeRoutes.get("/", async (c) => {
  /* The shot count comes back with the bag, because every screen that lists
   * coffees wants it and a second query per row is the classic way to make a
   * list of twelve cost thirteen round trips. */
  const rows = await db
    .select({
      coffee: coffees,
      shots: sql<number>`count(${shots.id})::int`,
      last: sql<Date | null>`max(${shots.pulledAt})`,
    })
    .from(coffees)
    .leftJoin(shots, eq(shots.coffeeId, coffees.id))
    .groupBy(coffees.id)
    .orderBy(asc(coffees.archived), sql`max(${shots.pulledAt}) desc nulls last`);

  return c.json({
    coffees: rows.map((r) => ({
      ...toCoffee(r.coffee),
      shot_count: r.shots,
      last_pulled: r.last === null ? null : new Date(r.last).toISOString(),
    })),
  });
});

coffeeRoutes.post("/", async (c) => {
  const body = (await c.req.json()) as Record<string, unknown>;
  const name = String(body["name"] ?? "").trim();
  if (name === "") return c.json({ error: "a coffee needs a name" }, 400);

  const inserted = await db
    .insert(coffees)
    .values({ ...patchFrom(body), name })
    .returning();
  return c.json(toCoffee(inserted[0]!), 201);
});

coffeeRoutes.patch("/:id", async (c) => {
  const body = (await c.req.json()) as Record<string, unknown>;
  const patch = patchFrom(body);
  /* patchFrom() reads "" as null, which is right for every other field and
   * wrong for this one: name is NOT NULL, so a blanked name would reach
   * Postgres and come back as a 500 rather than the 400 POST gives. */
  if ("name" in body) {
    const name = String(body["name"] ?? "").trim();
    if (name === "") return c.json({ error: "a coffee needs a name" }, 400);
    patch["name"] = name;
  }
  if (Object.keys(patch).length === 0) return c.json({ error: "nothing to change" }, 400);

  const updated = await db
    .update(coffees)
    .set(patch)
    .where(eq(coffees.id, c.req.param("id")))
    .returning();
  if (updated.length === 0) return c.json({ error: "no such coffee" }, 404);
  return c.json(toCoffee(updated[0]!));
});

coffeeRoutes.delete("/:id", async (c) => {
  /* Shots keep their history: the FK is ON DELETE SET NULL, so deleting a bag
   * orphans its shots rather than destroying them. Archiving is the intended
   * action and this is the escape hatch for a mistyped entry. */
  const gone = await db
    .delete(coffees)
    .where(eq(coffees.id, c.req.param("id")))
    .returning({ id: coffees.id });
  if (gone.length === 0) return c.json({ error: "no such coffee" }, 404);
  return c.json({ ok: true });
});
