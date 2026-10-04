/* The reset flow, and the signed-in account page's two forms.
 *
 * passwordRoutes are OPEN — they are for someone who cannot sign in — so they
 * are mounted in app.ts ABOVE requireSession. accountRoutes are mounted below
 * it. Swapping either is a silent failure: the reset link 401s for the one
 * person who needs it, or the account page answers to anyone.
 */

import { Hono } from "hono";
import { createHash, randomBytes } from "node:crypto";
import { and, gt, isNull, lt, eq } from "drizzle-orm";

import { db } from "../db.js";
import { passwordResets } from "../schema.js";
import {
  accountEmail,
  issueSession,
  MIN_PASSWORD,
  setEmail,
  setPassword,
  verifyPassword,
} from "../auth.js";
import { mailConfig, sendMail } from "../mail.js";
import { limiter, rateLimit, type Limiter } from "../ratelimit.js";

const THIRTY_MINUTES = 30 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

const tooShort = { error: `at least ${MIN_PASSWORD} characters` };

async function body(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  const b = await c.req.json().catch(() => ({}));
  return typeof b === "object" && b !== null ? (b as Record<string, unknown>) : {};
}

export interface ResetLimits {
  /** Requests per client. */
  perClient: Limiter;
  /** Emails actually sent, across everyone: the cap on what this route can do
   *  to the operator's inbox however many addresses ask. */
  sent: Limiter;
}

export function passwordRoutes(
  limits: ResetLimits = { perClient: limiter(3, HOUR), sent: limiter(5, HOUR) },
) {
  const r = new Hono();

  /* Always the same answer for a known and an unknown address. There is one
   * account, so the address is hardly a secret — but a route that confirms it
   * is a route that confirms which address to phish. */
  r.post("/forgot", rateLimit(limits.perClient), async (c) => {
    const config = mailConfig();
    if (typeof config === "string") {
      console.error(`password reset requested but not configured: ${config}`);
      return c.json({ error: "email reset is not configured" }, 503);
    }
    const email = String((await body(c))["email"] ?? "").trim().toLowerCase();
    const on = (await accountEmail())?.toLowerCase();
    if (email === "" || email !== on || !limits.sent.take("all")) return c.json({ ok: true });

    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    await db.delete(passwordResets).where(lt(passwordResets.expiresAt, new Date(now - HOUR)));
    await db
      .insert(passwordResets)
      .values({ tokenHash: hashToken(token), expiresAt: new Date(now + THIRTY_MINUTES) });

    const link = `${config.publicUrl}/reset?token=${token}`;
    /* Not awaited: an SMTP round trip is seconds, and making the known address
     * the slow one would undo the identical answer above. A delivery failure is
     * logged — the operator is the only one who would act on it anyway. */
    void sendMail(config, {
      to: on,
      subject: "philcoino journal: reset your password",
      text:
        `Someone — hopefully you — asked to reset the journal's password.\n\n` +
        `${link}\n\n` +
        `The link works once and expires in 30 minutes. If this was not you, ` +
        `ignore it: nothing changes until the link is used.\n`,
    }).catch((e: unknown) => console.error("reset email failed:", e));

    return c.json({ ok: true });
  });

  r.post("/reset", rateLimit(limits.perClient), async (c) => {
    const b = await body(c);
    const token = String(b["token"] ?? "");
    const password = String(b["password"] ?? "");
    if (password.length < MIN_PASSWORD) return c.json(tooShort, 400);

    const epoch = await db.transaction(async (tx) => {
      /* Claimed by the UPDATE itself, so two requests racing on one link
       * cannot both win: the second finds used_at already set. */
      const [claimed] = await tx
        .update(passwordResets)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(passwordResets.tokenHash, hashToken(token)),
            isNull(passwordResets.usedAt),
            gt(passwordResets.expiresAt, new Date()),
          ),
        )
        .returning({ tokenHash: passwordResets.tokenHash });
      if (claimed === undefined) return undefined;
      return setPassword(password, tx);
    });
    if (epoch === undefined) return c.json({ error: "link expired or already used" }, 400);

    await issueSession(c, epoch);
    return c.json({ ok: true });
  });

  return r;
}

export const accountRoutes = new Hono();

accountRoutes.get("/", async (c) => c.json({ email: (await accountEmail()) ?? "" }));

/* Both changes ask for the current password, although the session is already
 * proven. A browser left signed in for thirty days is not the operator, and
 * the reset address is the key to the account. */
accountRoutes.patch("/", async (c) => {
  const b = await body(c);
  const email = String(b["email"] ?? "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return c.json({ error: "not an email address" }, 400);
  if (!(await verifyPassword(String(b["current"] ?? "")))) {
    return c.json({ error: "current password is wrong" }, 403);
  }
  await setEmail(email);
  return c.json({ email });
});

accountRoutes.post("/password", async (c) => {
  const b = await body(c);
  const next = String(b["next"] ?? "");
  if (next.length < MIN_PASSWORD) return c.json(tooShort, 400);
  if (!(await verifyPassword(String(b["current"] ?? "")))) {
    return c.json({ error: "current password is wrong" }, 403);
  }
  /* Every other browser is signed out by the epoch bump; this one is signed
   * straight back in, so changing the password does not end the visit. */
  await issueSession(c, await setPassword(next));
  return c.json({ ok: true });
});
