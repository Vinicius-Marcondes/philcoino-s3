/* Correcting a saved bag.
 *
 * A bag with shots on it cannot be deleted (the screen only offers delete at
 * zero shots), so PATCH is the only way a mistyped entry gets fixed. Driven
 * through the assembled app, like auth.test.ts, so the session guard is in the
 * path the way it is in production.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { inArray } from "drizzle-orm";

import { app } from "../src/app.js";
import { db } from "../src/db.js";
import { account, coffees } from "../src/schema.js";

const PASSWORD = "correct horse battery";
let cookie = "";
const made: string[] = [];

function call(path: string, method: string, body?: unknown) {
  const headers = new Headers({ cookie, "x-forwarded-for": "198.51.100.200" });
  if (body !== undefined) headers.set("content-type", "application/json");
  return app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeAll(async () => {
  await db.delete(account);
  await db
    .insert(account)
    .values({ email: "operator@example.com", passwordHash: await Bun.password.hash(PASSWORD) });
  const res = await call("/api/session", "POST", { password: PASSWORD });
  expect(res.status).toBe(200);
  cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
});

afterAll(async () => {
  if (made.length > 0) await db.delete(coffees).where(inArray(coffees.id, made));
  await db.delete(account);
});

async function create(body: Record<string, unknown>) {
  const res = await call("/api/coffees", "POST", body);
  expect(res.status).toBe(201);
  const coffee = (await res.json()) as { id: string };
  made.push(coffee.id);
  return coffee;
}

describe("editing a coffee", () => {
  test("every field can be corrected, and an emptied one is cleared", async () => {
    const { id } = await create({ name: "Typo", roaster: "Wrong", origin: "Kenya" });
    const res = await call(`/api/coffees/${id}`, "PATCH", {
      name: "  Gesha  ",
      roaster: "Right",
      origin: "",
      roast_date: "2026-09-30",
      opened_on: "2026-10-02",
      notes: "fruity",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id,
      name: "Gesha",
      roaster: "Right",
      origin: null,
      roast_date: "2026-09-30",
      opened_on: "2026-10-02",
      notes: "fruity",
    });
  });

  test("a blanked name is refused with a 400, not a constraint error", async () => {
    const { id } = await create({ name: "Keeps its name" });
    expect((await call(`/api/coffees/${id}`, "PATCH", { name: "   " })).status).toBe(400);
    const list = (await (await call("/api/coffees", "GET")).json()) as {
      coffees: { id: string; name: string }[];
    };
    expect(list.coffees.find((c) => c.id === id)?.name).toBe("Keeps its name");
  });

  test("an unknown id is a 404", async () => {
    const res = await call("/api/coffees/00000000-0000-0000-0000-000000000000", "PATCH", {
      name: "x",
    });
    expect(res.status).toBe(404);
  });
});
