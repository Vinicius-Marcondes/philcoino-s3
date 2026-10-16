/* Device tokens: what one opens, what it does not, and CORS for the machine's
 * page. Driven through the assembled app, because the property that matters is
 * which routes sit ahead of requireSession — only app.ts can show that. */

import { afterAll, beforeEach, describe, expect, test } from "bun:test";

import { app } from "../src/app.js";
import { db } from "../src/db.js";
import { account, deviceTokens, recipes } from "../src/schema.js";
import { machineOrigins } from "../src/tokens.js";
import type { Recipe } from "shared";

const PASSWORD = "correct horse battery";
const MACHINE = "http://philcoino-s3.local";
let n = 0;
const ip = () => `203.0.113.${++n}`;

const recipe: Recipe = {
  format: "philcoino.recipe", version: 1, id: "token-test", name: "Token test", notes: "",
  brew_c: 93, target_g: 36, extraction_step: 0,
  steps: [{ name: "Extract", mode: "pressure", start: null, target: 9, ramp_s: 0, curve: 3, limit: 0,
    until: { time_s: 30, weight_g: 0, pressure_above: 0, pressure_below: 0, flow_above: 0, flow_below: 0, volume_ml: 0 } }],
};

function call(path: string, init: RequestInit & { cookie?: string; token?: string; origin?: string } = {}) {
  const headers = new Headers(init.headers);
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  if (init.cookie) headers.set("cookie", init.cookie);
  if (init.token !== undefined) headers.set("authorization", `Bearer ${init.token}`);
  if (init.origin) headers.set("origin", init.origin);
  headers.set("x-forwarded-for", ip());
  return app.request(path, { ...init, headers });
}

async function signIn(): Promise<string> {
  const res = await call("/api/session", { method: "POST", body: JSON.stringify({ password: PASSWORD }) });
  expect(res.status).toBe(200);
  return (res.headers.get("set-cookie") ?? "").split(";")[0]!;
}

async function mint(cookie: string, name = "Philcoino"): Promise<{ id: string; token: string }> {
  const res = await call("/api/tokens", { method: "POST", cookie, body: JSON.stringify({ name }) });
  expect(res.status).toBe(200);
  return (await res.json()) as { id: string; token: string };
}

const shotForm = () => {
  const form = new FormData();
  form.append("files", new File(["not a shot"], "shot-2026-10-16-1200-20s-36.0g-target.csv"));
  return form;
};

beforeEach(async () => {
  await db.delete(deviceTokens);
  await db.delete(recipes);
  await db.delete(account);
  await db.insert(account).values({ email: "op@example.com", passwordHash: await Bun.password.hash(PASSWORD) });
});

afterAll(async () => {
  await db.delete(deviceTokens);
  await db.delete(recipes);
  await db.delete(account);
});

describe("minting", () => {
  test("a token is shown once and listed without its secret", async () => {
    const cookie = await signIn();
    const { token } = await mint(cookie);
    expect(token).toMatch(/^pjt_[A-Za-z0-9_-]{43}$/);
    const list = (await (await call("/api/tokens", { cookie })).json()) as { tokens: Record<string, unknown>[] };
    expect(list.tokens).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(token);
    expect(list.tokens[0]!["name"]).toBe("Philcoino");
  });

  test("a token cannot mint, list or revoke tokens", async () => {
    const { id, token } = await mint(await signIn());
    expect((await call("/api/tokens", { token })).status).toBe(401);
    expect((await call("/api/tokens", { method: "POST", token, body: JSON.stringify({ name: "x" }) })).status).toBe(401);
    expect((await call(`/api/tokens/${id}`, { method: "DELETE", token })).status).toBe(401);
  });

  test("a name is required", async () => {
    const cookie = await signIn();
    expect((await call("/api/tokens", { method: "POST", cookie, body: JSON.stringify({ name: " " }) })).status).toBe(400);
  });
});

describe("scope", () => {
  test("a token reads, writes, edits and deletes recipes", async () => {
    const { token } = await mint(await signIn());
    expect((await call("/api/recipes", { method: "POST", token, body: JSON.stringify(recipe) })).status).toBe(200);
    const list = (await (await call("/api/recipes", { token })).json()) as { recipes: { id: string }[] };
    const id = list.recipes[0]!.id;
    const edited = await call(`/api/recipes/${id}`, { method: "PUT", token, body: JSON.stringify({ ...recipe, brew_c: 94 }) });
    expect(edited.status).toBe(200);
    expect((await call(`/api/recipes/${id}`, { method: "DELETE", token })).status).toBe(200);
  });

  test("a token uploads a shot", async () => {
    const { token } = await mint(await signIn());
    const res = await call("/api/shots", { method: "POST", token, body: shotForm() });
    expect(res.status).toBe(200);
    /* The file is junk, so the outcome is an error row — but it reached
     * ingest, which is the property: the gate let it through. */
    expect(((await res.json()) as { errors: number }).errors).toBe(1);
  });

  test("a token opens nothing else", async () => {
    const { token } = await mint(await signIn());
    for (const path of ["/api/shots", "/api/account", "/api/coffees", "/api/dashboard", "/api/session"]) {
      expect((await call(path, { token })).status).toBe(401);
    }
  });

  test("a bad or revoked token is refused, and never falls back to the cookie", async () => {
    const cookie = await signIn();
    const { id, token } = await mint(cookie);
    expect((await call("/api/recipes", { token: "pjt_" + "x".repeat(43) })).status).toBe(401);
    expect((await call(`/api/tokens/${id}`, { method: "DELETE", cookie })).status).toBe(200);
    expect((await call("/api/recipes", { token })).status).toBe(401);
    expect((await call("/api/recipes", { token, cookie })).status).toBe(401);
  });

  test("the journal's own pages still work on the cookie alone", async () => {
    const cookie = await signIn();
    expect((await call("/api/recipes", { cookie })).status).toBe(200);
    expect((await call("/api/recipes")).status).toBe(401);
  });

  test("using a token stamps last_used_at", async () => {
    const cookie = await signIn();
    const { token } = await mint(cookie);
    await call("/api/recipes", { token });
    const list = (await (await call("/api/tokens", { cookie })).json()) as { tokens: { last_used_at: string | null }[] };
    expect(list.tokens[0]!.last_used_at).not.toBeNull();
  });
});

describe("cors", () => {
  const preflight = (path: string, origin: string, method = "GET") =>
    call(path, {
      method: "OPTIONS",
      origin,
      headers: { "access-control-request-method": method, "access-control-request-headers": "authorization" },
    });

  test("the machine's page may call the token routes, without credentials", async () => {
    for (const [path, method] of [["/api/recipes", "GET"], ["/api/recipes/x", "PUT"], ["/api/shots", "POST"]] as const) {
      const res = await preflight(path, MACHINE, method);
      expect(res.status).toBe(204);
      expect(res.headers.get("access-control-allow-origin")).toBe(MACHINE);
      expect(res.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("authorization");
      expect(res.headers.get("access-control-allow-credentials")).toBeNull();
    }
  });

  test("MACHINE_URL's origin is allowed with no MACHINE_ORIGINS at all", async () => {
    /* The Project Hub case: a host that passes only the variables its config
     * names. A fresh app built with MACHINE_ORIGINS unset must still let the
     * machine's own address in. */
    const saved = process.env["MACHINE_ORIGINS"];
    const savedUrl = process.env["MACHINE_URL"];
    try {
      delete process.env["MACHINE_ORIGINS"];
      process.env["MACHINE_URL"] = "http://192.0.2.7";
      const { app: fresh } = await import(`../src/app.js?fresh=${Date.now()}`);
      const res = await fresh.request("/api/recipes", {
        method: "OPTIONS",
        headers: { origin: "http://192.0.2.7", "access-control-request-method": "GET", "x-forwarded-for": ip() },
      });
      expect(res.headers.get("access-control-allow-origin")).toBe("http://192.0.2.7");
    } finally {
      process.env["MACHINE_ORIGINS"] = saved;
      process.env["MACHINE_URL"] = savedUrl;
      if (savedUrl === undefined) delete process.env["MACHINE_URL"];
    }
  });

  test("any other origin is not allowed", async () => {
    const res = await preflight("/api/recipes", "https://evil.example");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("the rest of the API grants no cross-origin access", async () => {
    const res = await call("/api/account", { origin: MACHINE });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("MACHINE_ORIGINS is validated at startup", () => {
    expect(machineOrigins("http://philcoino-s3.local, http://192.168.100.50/")).toEqual([
      "http://philcoino-s3.local",
      "http://192.168.100.50",
    ]);
    expect(machineOrigins("")).toEqual([]);
    /* MACHINE_URL's origin comes first and is not duplicated. */
    expect(machineOrigins("", "http://philcoino-s3.local")).toEqual(["http://philcoino-s3.local"]);
    expect(machineOrigins("http://philcoino-s3.local,http://10.0.0.2", "http://philcoino-s3.local")).toEqual([
      "http://philcoino-s3.local",
      "http://10.0.0.2",
    ]);
    expect(() => machineOrigins("philcoino-s3.local")).toThrow();
    expect(() => machineOrigins("http://x/path")).toThrow();
  });
});

describe("put", () => {
  test("an edit that duplicates another recipe is a 409", async () => {
    const cookie = await signIn();
    await call("/api/recipes", { method: "POST", cookie, body: JSON.stringify(recipe) });
    await call("/api/recipes", { method: "POST", cookie, body: JSON.stringify({ ...recipe, id: "other", name: "Other" }) });
    const list = (await (await call("/api/recipes", { cookie })).json()) as { recipes: { id: string; recipe: Recipe }[] };
    const other = list.recipes.find((r) => r.recipe.name === "Other")!;
    const res = await call(`/api/recipes/${other.id}`, { method: "PUT", cookie, body: JSON.stringify(recipe) });
    expect(res.status).toBe(409);
  });

  test("an invalid recipe or id is a 400, an unknown id a 404", async () => {
    const cookie = await signIn();
    expect((await call("/api/recipes/nope", { method: "PUT", cookie, body: JSON.stringify(recipe) })).status).toBe(400);
    const missing = "00000000-0000-4000-8000-000000000000";
    expect((await call(`/api/recipes/${missing}`, { method: "PUT", cookie, body: JSON.stringify({ ...recipe, brew_c: 300 }) })).status).toBe(400);
    expect((await call(`/api/recipes/${missing}`, { method: "PUT", cookie, body: JSON.stringify(recipe) })).status).toBe(404);
  });
});
