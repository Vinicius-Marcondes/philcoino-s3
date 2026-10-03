/* The account: sign-in, revocation by epoch, the reset link, and the limits.
 *
 * Driven through the whole app (app.ts) rather than the route modules alone,
 * because the thing most likely to break here is ORDER — an open route mounted
 * below requireSession, or a guarded one above it — and only the assembled app
 * can show that.
 */

import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Hono } from "hono";

import { app } from "../src/app.js";
import { db } from "../src/db.js";
import { account, passwordResets } from "../src/schema.js";
import { ensureAccount } from "../src/auth.js";
import { useTransport, type Mail } from "../src/mail.js";
import { passwordRoutes } from "../src/routes/password.js";
import { clientIp, limiter } from "../src/ratelimit.js";

const PASSWORD = "correct horse battery";
const EMAIL = "operator@example.com";

let n = 0;
/** A fresh client address per call, so the app's shared login limiter never
 *  trips a test that is not about it. */
const ip = () => `198.51.100.${++n}`;

function call(path: string, init: RequestInit & { cookie?: string; from?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  if (init.cookie !== undefined) headers.set("cookie", init.cookie);
  headers.set("x-forwarded-for", init.from ?? ip());
  return app.request(path, { ...init, headers });
}

const post = (path: string, body: unknown, extra: { cookie?: string; from?: string } = {}) =>
  call(path, { method: "POST", body: JSON.stringify(body), ...extra });

/** The name=value half of the session Set-Cookie, ready to send back. */
function cookieOf(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  const pair = raw.split(";")[0] ?? "";
  if (!pair.startsWith("journal_session=")) throw new Error(`no session cookie in: ${raw}`);
  return pair;
}

async function signIn(password = PASSWORD): Promise<string> {
  const res = await post("/api/session", { password });
  expect(res.status).toBe(200);
  return cookieOf(res);
}

beforeEach(async () => {
  await db.delete(passwordResets);
  await db.delete(account);
  await db.insert(account).values({ email: EMAIL, passwordHash: await Bun.password.hash(PASSWORD) });
});

afterAll(async () => {
  useTransport(undefined);
  await db.delete(passwordResets);
  await db.delete(account);
});

describe("bootstrap", () => {
  test("seeds once from the environment, then ignores it", async () => {
    await db.delete(account);
    const saved = { p: process.env["JOURNAL_PASSWORD"], e: process.env["JOURNAL_EMAIL"] };
    try {
      process.env["JOURNAL_PASSWORD"] = "seeded password one";
      process.env["JOURNAL_EMAIL"] = "seed@example.com";
      await ensureAccount();
      process.env["JOURNAL_PASSWORD"] = "a different password";
      await ensureAccount();
      expect((await post("/api/session", { password: "seeded password one" })).status).toBe(200);
      expect((await post("/api/session", { password: "a different password" })).status).toBe(401);
    } finally {
      process.env["JOURNAL_PASSWORD"] = saved.p;
      process.env["JOURNAL_EMAIL"] = saved.e;
    }
  });

  test("with no account and no email, startup refuses", async () => {
    await db.delete(account);
    const saved = process.env["JOURNAL_EMAIL"];
    try {
      delete process.env["JOURNAL_EMAIL"];
      await expect(ensureAccount()).rejects.toThrow(/JOURNAL_EMAIL/);
    } finally {
      process.env["JOURNAL_EMAIL"] = saved;
    }
  });
});

describe("sessions", () => {
  test("a wrong password is refused and a right one opens the guarded routes", async () => {
    expect((await post("/api/session", { password: "nope" })).status).toBe(401);
    expect((await call("/api/session")).status).toBe(401);
    const cookie = await signIn();
    expect((await call("/api/session", { cookie })).status).toBe(200);
  });

  test("the cookie is Secure behind a TLS-terminating proxy, and not on plain http", async () => {
    const plain = await post("/api/session", { password: PASSWORD });
    expect(plain.headers.get("set-cookie")).not.toMatch(/Secure/i);
    const proxied = await call("/api/session", {
      method: "POST",
      body: JSON.stringify({ password: PASSWORD }),
      headers: { "x-forwarded-proto": "https" },
    });
    expect(proxied.headers.get("set-cookie")).toMatch(/Secure/i);
    expect(proxied.headers.get("set-cookie")).toMatch(/Path=\//);
  });

  test("changing the password signs every other browser out and keeps this one in", async () => {
    const other = await signIn();
    const mine = await signIn();
    const res = await post("/api/account/password", { current: PASSWORD, next: "a brand new password" }, { cookie: mine });
    expect(res.status).toBe(200);
    expect((await call("/api/session", { cookie: other })).status).toBe(401);
    expect((await call("/api/session", { cookie: mine })).status).toBe(401);
    expect((await call("/api/session", { cookie: cookieOf(res) })).status).toBe(200);
    expect((await post("/api/session", { password: "a brand new password" })).status).toBe(200);
  });

  test("account changes need the current password, and refuse with 403 rather than 401", async () => {
    const cookie = await signIn();
    /* 401 would make the client think the session ended and show the login. */
    const wrong = await post("/api/account/password", { current: "nope", next: "a brand new password" }, { cookie });
    expect(wrong.status).toBe(403);
    expect((await post("/api/account/password", { current: PASSWORD, next: "short" }, { cookie })).status).toBe(400);
    const email = await call("/api/account", {
      method: "PATCH",
      cookie,
      body: JSON.stringify({ email: "new@example.com", current: PASSWORD }),
    });
    expect(email.status).toBe(200);
    expect(await (await call("/api/account", { cookie })).json()).toEqual({ email: "new@example.com" });
  });

  test("the account page is not open", async () => {
    expect((await call("/api/account")).status).toBe(401);
    expect((await post("/api/account/password", { current: PASSWORD, next: "a brand new password" })).status).toBe(401);
  });

  test("the eleventh sign-in from one address in the window is refused", async () => {
    const from = ip();
    for (let i = 0; i < 10; i++) {
      expect((await post("/api/session", { password: "nope" }, { from })).status).toBe(401);
    }
    expect((await post("/api/session", { password: PASSWORD }, { from })).status).toBe(429);
    /* Another address is unaffected. */
    expect((await post("/api/session", { password: PASSWORD })).status).toBe(200);
  });
});

describe("reset", () => {
  const sent: Mail[] = [];
  const env = { SMTP_URL: "smtp://localhost:2525", MAIL_FROM: "journal@example.com", PUBLIC_URL: "https://j.example.com/platform/p1/" };
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    sent.length = 0;
    useTransport(async (m) => void sent.push(m));
    for (const [k, v] of Object.entries(env)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
  });
  afterAll(() => {
    for (const k of Object.keys(env)) process.env[k] = saved[k];
  });

  /* A fresh mount per test, so its per-client and global limits start empty. */
  const routes = () => new Hono().route("/", passwordRoutes());
  const forgot = (r: Hono, email: string) =>
    r.request("/forgot", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  const reset = (token: string, password: string) => post("/api/password/reset", { token, password });
  const tokenIn = (m: Mail) => /token=([A-Za-z0-9_-]+)/.exec(m.text)?.[1] ?? "";

  test("a known and an unknown address get the same answer; only the known one gets mail", async () => {
    const r = routes();
    const known = await forgot(r, "  Operator@Example.com ");
    const unknown = await forgot(r, "someone@else.com");
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(await known.json()).toEqual(await unknown.json());
    await Bun.sleep(0);
    expect(sent.map((m) => m.to)).toEqual([EMAIL]);
  });

  test("the link is built from PUBLIC_URL, never from the request's host", async () => {
    const r = routes();
    await r.request("/forgot", {
      method: "POST",
      headers: { "content-type": "application/json", host: "evil.example", "x-forwarded-host": "evil.example" },
      body: JSON.stringify({ email: EMAIL }),
    });
    await Bun.sleep(0);
    expect(sent[0]?.text).toContain("https://j.example.com/platform/p1/reset?token=");
    expect(sent[0]?.text).not.toContain("evil");
  });

  test("a link works once, signs this browser in and every other one out", async () => {
    const other = await signIn();
    await forgot(routes(), EMAIL);
    await Bun.sleep(0);
    const token = tokenIn(sent[0]!);

    const res = await reset(token, "the reset password");
    expect(res.status).toBe(200);
    expect((await call("/api/session", { cookie: cookieOf(res) })).status).toBe(200);
    expect((await call("/api/session", { cookie: other })).status).toBe(401);
    expect((await post("/api/session", { password: "the reset password" })).status).toBe(200);

    expect((await reset(token, "yet another password")).status).toBe(400);
  });

  test("an expired link is refused", async () => {
    await forgot(routes(), EMAIL);
    await Bun.sleep(0);
    const token = tokenIn(sent[0]!);
    await db.update(passwordResets).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await reset(token, "the reset password")).status).toBe(400);
  });

  test("using one link kills the others, and so does a password change", async () => {
    const r = routes();
    await forgot(r, EMAIL);
    await forgot(r, EMAIL);
    await Bun.sleep(0);
    const [a, b] = sent.map(tokenIn);
    expect((await reset(a!, "the reset password")).status).toBe(200);
    expect((await reset(b!, "the reset password")).status).toBe(400);

    sent.length = 0;
    await forgot(routes(), EMAIL);
    await Bun.sleep(0);
    const cookie = await signIn("the reset password");
    await post("/api/account/password", { current: "the reset password", next: "changed by hand now" }, { cookie });
    expect((await reset(tokenIn(sent[0]!), "the reset password")).status).toBe(400);
  });

  test("only a hash of the token is stored", async () => {
    await forgot(routes(), EMAIL);
    await Bun.sleep(0);
    const token = tokenIn(sent[0]!);
    const [row] = await db.select().from(passwordResets);
    expect(row?.tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(row?.tokenHash).not.toContain(token);
  });

  test("unconfigured, it says so instead of pretending to send", async () => {
    delete process.env["SMTP_URL"];
    const res = await forgot(routes(), EMAIL);
    expect(res.status).toBe(503);
    expect(sent).toEqual([]);
  });

  test("the reset routes answer signed out — they are mounted above the guard", async () => {
    expect((await post("/api/password/forgot", { email: "nobody@example.com" })).status).toBe(200);
    expect((await reset("not-a-token", "long enough password")).status).toBe(400);
  });
});

describe("limits", () => {
  test("a window allows its limit and then refuses, until it rolls over", () => {
    const l = limiter(2, 1000);
    expect([l.take("a", 0), l.take("a", 1), l.take("a", 2)]).toEqual([true, true, false]);
    expect(l.take("b", 2)).toBe(true);
    expect(l.take("a", 1000)).toBe(true);
  });

  test("the client is the LAST X-Forwarded-For entry, the one the proxy appended", async () => {
    const r = new Hono().get("/", (c) => c.text(clientIp(c)));
    const res = await r.request("/", { headers: { "x-forwarded-for": "6.6.6.6, 203.0.113.9" } });
    expect(await res.text()).toBe("203.0.113.9");
  });
});
