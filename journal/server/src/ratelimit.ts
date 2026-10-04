/* Fixed-window rate limits, in memory.
 *
 * In memory is enough: there is one process, and a restart forgiving a few
 * attempts is not the threat. What this stops is a script trying passwords at
 * line rate against a login that is now on the public internet, and the reset
 * route being used to fill the operator's inbox.
 */

import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { getConnInfo } from "hono/bun";

export interface Limiter {
  /** Count one hit against `key`; false once the window's limit is spent. */
  take(key: string, now?: number): boolean;
}

export function limiter(limit: number, windowMs: number): Limiter {
  const hits = new Map<string, { n: number; reset: number }>();
  return {
    take(key, now = Date.now()) {
      /* Bounded: an attacker rotating addresses must not be able to grow this
       * without limit. Expired windows are dropped once it gets large. */
      if (hits.size > 10_000) {
        for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
      }
      const h = hits.get(key);
      if (h === undefined || h.reset <= now) {
        hits.set(key, { n: 1, reset: now + windowMs });
        return true;
      }
      h.n += 1;
      return h.n <= limit;
    },
  };
}

/** The client's address. Project Hub's Caddy sets no trusted_proxies, so it
 *  APPENDS the peer it saw to X-Forwarded-For: the last entry is the real
 *  client and anything before it is whatever the client chose to send. Taking
 *  the first entry would let a script name a fresh address on every attempt. */
export function clientIp(c: Context): string {
  const xff = c.req.header("x-forwarded-for");
  if (xff !== undefined) {
    const last = xff.split(",").at(-1)?.trim();
    if (last !== undefined && last !== "") return last;
  }
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    /* No server in the env — app.request() in a test. */
    return "unknown";
  }
}

export function rateLimit(l: Limiter) {
  return createMiddleware(async (c, next) => {
    if (!l.take(clientIp(c))) return c.json({ error: "slow down" }, 429);
    await next();
  });
}
