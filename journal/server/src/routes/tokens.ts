/* The account page's device list. Behind the session: a token can never mint
 * or list tokens, or a leaked one could replace itself before it was revoked. */

import { Hono } from "hono";

import { createDeviceToken, listDeviceTokens, revokeDeviceToken } from "../tokens.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const tokenRoutes = new Hono();

tokenRoutes.get("/", async (c) => c.json({ tokens: await listDeviceTokens() }));

tokenRoutes.post("/", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { name?: unknown };
  const name = String(body.name ?? "").trim();
  if (name === "" || name.length > 64) return c.json({ error: "name: 1-64 characters" }, 400);
  /* The only time the plaintext exists outside the caller. */
  return c.json(await createDeviceToken(name));
});

tokenRoutes.delete("/:id", async (c) => {
  const id = c.req.param("id");
  if (!UUID.test(id)) return c.json({ error: "Invalid token id" }, 400);
  return (await revokeDeviceToken(id)) ? c.json({ ok: true }) : c.json({ error: "No such token" }, 404);
});
