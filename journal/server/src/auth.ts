/* One password, one cookie.
 *
 * The whole stack sits behind Tailscale, so this is the second lock rather than
 * the only one — but it is not decoration. A tailnet has other devices on it,
 * Tailscale ACLs are easy to get subtly wrong, and `tailscale serve` publishes
 * to the whole tailnet by default. The cost of being wrong about that is an
 * archive of everything the operator drinks, writable by anyone who guessed.
 *
 * No accounts, no user table, no registration. There is one person.
 */

import { createMiddleware } from "hono/factory";
import { getSignedCookie, setSignedCookie, deleteCookie } from "hono/cookie";
import type { Context } from "hono";

const COOKIE = "journal_session";
const THIRTY_DAYS = 60 * 60 * 24 * 30;

function secret(): string {
  const s = process.env["SESSION_SECRET"];
  if (s === undefined || s === "" || s === "change-me-too") {
    throw new Error("SESSION_SECRET is unset or still the example value");
  }
  return s;
}

function password(): string {
  const p = process.env["JOURNAL_PASSWORD"];
  if (p === undefined || p === "") throw new Error("JOURNAL_PASSWORD is not set");
  return p;
}

/** Constant time, so the comparison cannot be used to learn the password one
 *  character at a time. Cheap to do properly; embarrassing not to. */
function sameSecret(a: string, b: string): boolean {
  const ab = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  /* Lengths differ: still walk the longer one so the timing does not leak it. */
  let diff = ab.length ^ bb.length;
  const n = Math.max(ab.length, bb.length);
  for (let i = 0; i < n; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

export async function login(c: Context, attempt: string): Promise<boolean> {
  if (!sameSecret(attempt, password())) return false;
  await setSignedCookie(c, COOKIE, "ok", secret(), {
    httpOnly: true,
    /* Lax rather than Strict: Strict drops the cookie when the page is reached
     * by following a link from anywhere else, which on a bookmarked tailnet URL
     * reads as being logged out at random. */
    sameSite: "Lax",
    path: "/",
    maxAge: THIRTY_DAYS,
    /* Set only behind TLS, which `tailscale serve` provides. Hard-coding it on
     * would break the plain-HTTP dev loop, where the cookie would be set and
     * then never sent back. */
    secure: c.req.url.startsWith("https://"),
  });
  return true;
}

export function logout(c: Context): void {
  deleteCookie(c, COOKIE, { path: "/" });
}

/** Gate everything except the login route and the health check. */
export const requireSession = createMiddleware(async (c, next) => {
  const v = await getSignedCookie(c, secret(), COOKIE);
  if (v !== "ok") return c.json({ error: "not signed in" }, 401);
  await next();
});
