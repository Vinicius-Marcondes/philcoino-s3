/* The server. One origin: /api handlers, then the built SPA underneath.
 *
 * ROUTE ORDER IS LOAD-BEARING, and it is the same shape of mistake as
 * web_ui_start() on the machine, where a wildcard registered too early makes
 * every later registration fail. Here the failure is quieter: register the SPA
 * catch-all first and every /api call returns index.html, so the client fails
 * with "Unexpected token '<'" and names nothing. API routes first, always.
 */

import { Hono } from "hono";
import { logger } from "hono/logger";
import { serveStatic } from "hono/bun";

import { login, logout, requireSession } from "./auth.js";
import { recipeRoutes } from "./routes/recipes.js";
import { accountRoutes, passwordRoutes } from "./routes/password.js";
import { limiter, rateLimit } from "./ratelimit.js";
import { shotRoutes, compareRoute } from "./routes/shots.js";
import { coffeeRoutes } from "./routes/coffees.js";
import { dashboardRoutes } from "./routes/dashboard.js";
import { JOURNAL_VERSION } from "./version.js";
import { basePath, injectBase, machineUrl, stripRequestBase } from "./spa.js";

/* Read once, at startup, so a malformed BASE_PATH or MACHINE_URL stops the
 * server here rather than on the first page load. */
export const BASE = basePath();
const MACHINE = machineUrl();

export const app = new Hono();
/* Not under `bun test`, where the auth suite drives the whole app and would
 * bury its own output under a request log. */
if (process.env["NODE_ENV"] !== "test") app.use("*", logger());

const api = new Hono();

/* Open: the routes that cannot require a session. */
/* The version rides on /health because /health answers without a session — "what is deployed here" must be answerable before you can
 * log in, which is exactly when you are asking it. */
api.get("/health", (c) => c.json({ ok: true, version: JOURNAL_VERSION }));

/* Ten tries per client per quarter hour. A person who has forgotten does not
 * need more than that; they need the reset link below. */
api.post("/session", rateLimit(limiter(10, 15 * 60 * 1000)), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { password?: unknown };
  const ok = await login(c, String(body.password ?? ""));
  /* No detail on failure. There is one password and one user; "wrong password"
   * and "no such user" are the same sentence here anyway. */
  return ok ? c.json({ ok: true }) : c.json({ error: "no" }, 401);
});

api.delete("/session", (c) => {
  logout(c);
  return c.json({ ok: true });
});

/* The reset flow, for someone who by definition cannot sign in. */
api.route("/password", passwordRoutes());

/* Everything past this line needs the cookie. */
api.use("*", requireSession);

api.get("/session", (c) => c.json({ ok: true }));
api.route("/account", accountRoutes);
api.route("/shots", shotRoutes);
api.route("/compare", compareRoute);
api.route("/coffees", coffeeRoutes);
api.route("/recipes", recipeRoutes);
api.route("/dashboard", dashboardRoutes);

app.route("/api", api);

/* An unmatched /api path must 404 as JSON. Without this it falls through to the
 * SPA below and answers 200 with HTML, which is the confusing failure this
 * file's header warns about — just reached by a typo instead of by ordering. */
app.all("/api/*", (c) => c.json({ error: "no such endpoint" }, 404));

/* ---- the SPA, last ---- */

const DIST = "./client/dist";
app.use("/assets/*", serveStatic({ root: DIST }));
app.use("/favicon.ico", serveStatic({ root: DIST }));

/* Deep links. Any non-API path is a client route, so hand back index.html and
 * let the router sort it out — the same rewrite web_ui.c does on the machine,
 * for the same reason: a reload must stay where it was.
 *
 * Rewritten rather than served as-is, for the path prefix: see spa.ts. Cached
 * after the first read, since the bundle cannot change under a running
 * process — and read lazily, because under `bun run dev` there is no dist and
 * vite serves the page instead. */
let indexHtml: string | undefined;
app.get("*", async (c) => {
  if (indexHtml === undefined) {
    const file = Bun.file(`${DIST}/index.html`);
    if (!(await file.exists())) return c.notFound();
    indexHtml = injectBase(await file.text(), BASE, MACHINE);
  }
  return c.html(indexHtml);
});

/** The entry point Bun serves: the prefix comes off first, if the request
 *  carries one. See stripRequestBase() for why both forms arrive. */
export function handle(req: Request, server?: unknown): Response | Promise<Response> {
  const url = stripRequestBase(req.url, BASE);
  return app.fetch(url === req.url ? req : new Request(url, req), server);
}
