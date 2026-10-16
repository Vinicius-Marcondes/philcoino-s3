/* Device tokens — the machine panel's way in.
 *
 * The panel is served by the machine over plain http on the LAN and calls this
 * server cross-origin. It cannot use the session cookie: SameSite=Lax keeps it
 * off cross-site requests, and allowing credentials over CORS would let any
 * listed origin act as the signed-in operator. So it presents a bearer token
 * instead, scoped by WHERE it is accepted rather than by anything in it: only
 * the routes app.ts guards with requireSessionOrToken.
 *
 * Only the sha256 is stored, like password_resets. 32 random bytes need no
 * slow hash: there is nothing to brute-force that a lookup table would help
 * with, and verification runs on every recipe call.
 */

import { createHash, randomBytes } from "node:crypto";
import { desc, eq } from "drizzle-orm";

import { db } from "./db.js";
import { deviceTokens } from "./schema.js";

const PREFIX = "pjt_";
/* PREFIX plus 43 base64url characters. The machine validates the same shape
 * before storing one; keep the two in step. */
export const TOKEN_PATTERN = /^pjt_[A-Za-z0-9_-]{43}$/;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export async function createDeviceToken(name: string): Promise<{ id: string; token: string }> {
  const token = PREFIX + randomBytes(32).toString("base64url");
  const [row] = await db
    .insert(deviceTokens)
    .values({ name, tokenHash: hash(token) })
    .returning({ id: deviceTokens.id });
  return { id: row!.id, token };
}

export async function verifyDeviceToken(token: string): Promise<boolean> {
  if (!TOKEN_PATTERN.test(token)) return false;
  const [row] = await db
    .update(deviceTokens)
    .set({ lastUsedAt: new Date() })
    .where(eq(deviceTokens.tokenHash, hash(token)))
    .returning({ id: deviceTokens.id });
  return row !== undefined;
}

export const listDeviceTokens = () =>
  db
    .select({
      id: deviceTokens.id,
      name: deviceTokens.name,
      created_at: deviceTokens.createdAt,
      last_used_at: deviceTokens.lastUsedAt,
    })
    .from(deviceTokens)
    .orderBy(desc(deviceTokens.createdAt));

export async function revokeDeviceToken(id: string): Promise<boolean> {
  const gone = await db.delete(deviceTokens).where(eq(deviceTokens.id, id)).returning({ id: deviceTokens.id });
  return gone.length > 0;
}

/* The origins allowed to call the token routes cross-origin: the machine's own
 * page, by every name it is reached under. Read once at startup, like
 * MACHINE_URL, so a malformed value stops the server rather than the first
 * call.
 *
 * MACHINE_URL's origin is always included (unless it is `off`). It is already
 * the journal's one address for the machine — the header link — so it is by
 * definition a name the panel is opened under, and it means a host that
 * passes only the variables its own config names still works. That bit on
 * Project Hub: MACHINE_ORIGINS was stored there but the app service's config
 * did not reference it, so the container started with none and the browser
 * refused every call from the panel while the token itself was valid.
 * MACHINE_ORIGINS adds the other names, an IP or localhost for `./pc dev`. */
export function machineOrigins(raw = process.env["MACHINE_ORIGINS"], machine = ""): string[] {
  const list = (raw ?? "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter((s) => s !== "");
  for (const o of list) {
    if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(o)) {
      throw new Error(`MACHINE_ORIGINS entries must look like http://philcoino-s3.local, got ${JSON.stringify(o)}`);
    }
  }
  if (machine !== "" && !list.includes(machine)) list.unshift(machine);
  return list;
}
