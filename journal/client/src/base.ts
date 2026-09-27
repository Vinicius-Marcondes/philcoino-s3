/* The path prefix this page is served under, and the only place that knows it.
 *
 * A hosting platform may put the journal at /platform/<id>/ and strip that
 * prefix before the request reaches Hono. The server never sees it, but the
 * browser does — so every URL the client builds, and every pathname it reads,
 * has to pass through here. The server injects the value into index.html at
 * request time (server/src/spa.ts) because it is only known at runtime; a
 * build-time constant would mean one image per mount point.
 *
 * Absent — `vite` dev, or served at a domain root — it is "", and every helper
 * below is the identity.
 */

export const BASE: string = (globalThis as { __BASE__?: string }).__BASE__ ?? "";

/** An app path, `/shots/abc`, as the browser must see it. */
export function withBase(path: string, base = BASE): string {
  return base + path;
}

/** A browser pathname as the app's routes know it. A pathname outside the base
 *  is returned untouched rather than mangled; the router then shows its
 *  not-found screen, which is the honest answer. */
export function stripBase(pathname: string, base = BASE): string {
  if (base === "") return pathname;
  if (pathname === base) return "/";
  return pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : pathname;
}
