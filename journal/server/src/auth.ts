/* One account, one cookie.
 *
 * This began as the second lock behind Tailscale: a password read from the
 * environment and compared in constant time. The journal is now public behind
 * Project Hub's Caddy, so it is the only lock, and that changed three things.
 *
 * The password is stored, hashed (argon2id, via Bun.password), in a single-row
 * `account` table — so it can be changed and reset from the browser rather than
 * by editing .env on the VPS. JOURNAL_PASSWORD only seeds that row on the first
 * boot and is IGNORED afterwards; ensureAccount() says so in the log, because
 * "I changed .env and the old password still works" is otherwise baffling.
 *
 * The cookie carries the account's session_epoch, and every password change or
 * reset bumps it. A signed cookie is stateless, so without that a reset would
 * leave a stolen session valid for its full thirty days — which is the one case
 * a reset most needs to cover. Rotating SESSION_SECRET still works too, and
 * still signs everyone out.
 *
 * Sign-in and the reset request are rate limited per client; see ratelimit.ts.
 *
 * Still no user table and no registration. There is one person.
 */

import { createMiddleware } from "hono/factory";
import { getSignedCookie, setSignedCookie, deleteCookie } from "hono/cookie";
import type { Context } from "hono";
import { eq, isNull, sql } from "drizzle-orm";

import { db } from "./db.js";
import { account, passwordResets } from "./schema.js";
import { basePath } from "./spa.js";
import { verifyDeviceToken } from "./tokens.js";

const COOKIE = "journal_session";
const THIRTY_DAYS = 60 * 60 * 24 * 30;

/** Shorter than this and the form refuses it. The account is on the public
 *  internet now; the rate limit slows guessing, it does not make "coffee" safe. */
export const MIN_PASSWORD = 12;

/* Scoped to the prefix. Under Project Hub's path routing every app shares one
 * host, and a cookie at "/" would be sent to all of them. Read once: the
 * prefix cannot change under a running process. */
const COOKIE_PATH = basePath() || "/";

function secret(): string {
  const s = process.env["SESSION_SECRET"];
  if (s === undefined || s === "" || s === "change-me-too") {
    throw new Error("SESSION_SECRET is unset or still the example value");
  }
  return s;
}

/* The executor a write runs through: the db itself or a transaction on it. */
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Exec = typeof db | Tx;

/** Create the account from the environment if there is none yet. Called once at
 *  startup; idempotent, and a no-op on every boot after the first. */
export async function ensureAccount(): Promise<void> {
  const [row] = await db.select({ id: account.id }).from(account);
  if (row !== undefined) {
    if ((process.env["JOURNAL_PASSWORD"] ?? "") !== "") {
      console.log(
        "account exists: JOURNAL_PASSWORD is ignored. Change the password from the " +
          "account page, a reset email, or `bun run set-password`.",
      );
    }
    return;
  }
  const password = process.env["JOURNAL_PASSWORD"] ?? "";
  const email = (process.env["JOURNAL_EMAIL"] ?? "").trim();
  if (password === "" || email === "") {
    throw new Error(
      "no account yet, so JOURNAL_PASSWORD and JOURNAL_EMAIL must both be set to create it",
    );
  }
  await db
    .insert(account)
    .values({ email, passwordHash: await Bun.password.hash(password) })
    .onConflictDoNothing();
  console.log(`account created for ${email}`);
}

export async function accountEmail(): Promise<string | undefined> {
  const [row] = await db.select({ email: account.email }).from(account);
  return row?.email;
}

export async function setEmail(email: string): Promise<void> {
  await db.update(account).set({ email, updatedAt: new Date() }).where(eq(account.id, 1));
}

export async function verifyPassword(attempt: string): Promise<boolean> {
  const [row] = await db.select({ hash: account.passwordHash }).from(account);
  if (row === undefined || attempt === "") return false;
  return Bun.password.verify(attempt, row.hash);
}

/** Store a new password and sign every browser out. Outstanding reset links die
 *  with the old password — one sent before a change must not undo it later.
 *  Returns the new epoch, so the caller can sign the current browser back in. */
export async function setPassword(next: string, exec: Exec = db): Promise<number> {
  const passwordHash = await Bun.password.hash(next);
  const [row] = await exec
    .update(account)
    .set({ passwordHash, sessionEpoch: sql`${account.sessionEpoch} + 1`, updatedAt: new Date() })
    .where(eq(account.id, 1))
    .returning({ epoch: account.sessionEpoch });
  if (row === undefined) throw new Error("no account row to set a password on");
  await exec
    .update(passwordResets)
    .set({ usedAt: new Date() })
    .where(isNull(passwordResets.usedAt));
  return row.epoch;
}

/* Read per request rather than cached. It is a single-row primary-key read, and
 * `bun run set-password` bumps the epoch from ANOTHER process — a cache here
 * would leave every session that command meant to end alive until a restart. */
async function currentEpoch(): Promise<number | undefined> {
  const [row] = await db.select({ epoch: account.sessionEpoch }).from(account);
  return row?.epoch;
}

/** Behind Caddy the request reaches Hono as plain http with the scheme in
 *  X-Forwarded-Proto, so the URL alone would never mark the cookie Secure. A
 *  spoofed header can only ADD Secure, which costs the spoofer, not us. */
function isHttps(c: Context): boolean {
  return c.req.header("x-forwarded-proto") === "https" || c.req.url.startsWith("https://");
}

export async function issueSession(c: Context, epoch: number): Promise<void> {
  await setSignedCookie(c, COOKIE, `v1.${epoch}`, secret(), {
    httpOnly: true,
    /* Lax rather than Strict: Strict drops the cookie when the page is reached
     * by following a link from anywhere else — including the reset email —
     * which reads as being logged out at random. */
    sameSite: "Lax",
    path: COOKIE_PATH,
    maxAge: THIRTY_DAYS,
    /* Not hard-coded on: the plain-HTTP dev loop would set the cookie and then
     * never get it back. */
    secure: isHttps(c),
  });
}

export async function login(c: Context, attempt: string): Promise<boolean> {
  if (!(await verifyPassword(attempt))) return false;
  const epoch = await currentEpoch();
  if (epoch === undefined) return false;
  await issueSession(c, epoch);
  return true;
}

export function logout(c: Context): void {
  deleteCookie(c, COOKIE, { path: COOKIE_PATH });
}

async function hasSession(c: Context): Promise<boolean> {
  const v = await getSignedCookie(c, secret(), COOKIE);
  const epoch = await currentEpoch();
  return typeof v === "string" && epoch !== undefined && v === `v1.${epoch}`;
}

/** Gate everything except the routes that must answer signed out. */
export const requireSession = createMiddleware(async (c, next) => {
  if (!(await hasSession(c))) return c.json({ error: "not signed in" }, 401);
  await next();
});

/** The cookie, or a device token — for the few routes the machine's panel
 *  calls (see app.ts for exactly which).
 *
 *  A request that PRESENTS an Authorization header is judged on it alone and
 *  never falls back to the cookie. Cross-origin calls carry no cookie anyway
 *  (CORS allows no credentials), but a same-origin request with a bad token and
 *  a good cookie passing would make "is this token revoked?" depend on which
 *  browser asked. */
export const requireSessionOrToken = createMiddleware(async (c, next) => {
  const header = c.req.header("authorization");
  if (header !== undefined) {
    const m = /^Bearer\s+(\S+)$/i.exec(header);
    if (!m || !(await verifyDeviceToken(m[1]!))) return c.json({ error: "invalid token" }, 401);
  } else if (!(await hasSession(c))) {
    return c.json({ error: "not signed in" }, 401);
  }
  await next();
});
