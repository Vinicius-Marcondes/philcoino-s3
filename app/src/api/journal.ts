/* The journal's own API, called from this page with the machine's device token.
 *
 * NOT the machine's wire format, and deliberately not typed from types.ts: this
 * is another project's HTTP API, and these few shapes are written down here
 * from journal/server/src/routes/{recipes,shots}.ts. If they drift the calls
 * fail loudly — a 4xx with the journal's own error sentence — rather than
 * quietly drawing the wrong thing, which is the property that matters.
 *
 * The direction is one way: this page calls OUT. The firmware never does, and
 * the journal never calls the machine. See docs/06-roadmap.md.
 *
 * credentials: "omit", always. The journal's CORS allows no credentials, and
 * a cookie riding a cross-origin request is precisely what it is built to
 * refuse; the token is the only thing that should identify this page there.
 */

import { parseRecipe, type Recipe } from "../recipes";
import type { JournalLink } from "./types";

/** Longer than the machine's 4 s: this one crosses the internet, and the
 *  shot upload carries a ~12 KB file. Short enough that an offline journal is
 *  noticed and the cached copy shown before anyone gives up on the page. */
const TIMEOUT_MS = 10000;

export interface JournalRecipe {
  /** The journal's row id — what PUT and DELETE take. Not the recipe's own id. */
  id: string;
  content_hash: string;
  recipe: Recipe;
  shot_count: number;
}

export interface ShotUploadResult {
  imported: number;
  duplicates: number;
  errors: number;
  results: { filename: string; outcome: "imported" | "duplicate" | "error"; message?: string }[];
}

export class JournalFailure extends Error {
  constructor(
    /** 0 means the journal never answered: offline, DNS, CORS or a timeout. */
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "JournalFailure";
  }
}

export const linked = (l: JournalLink | null): l is JournalLink => !!l && l.url !== "" && l.token !== "";

async function call<T>(link: JournalLink, path: string, init: RequestInit = {}): Promise<T> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${link.token}`);
    if (typeof init.body === "string") headers.set("content-type", "application/json");
    const res = await fetch(`${link.url}/api${path}`, {
      ...init,
      headers,
      credentials: "omit",
      signal: abort.signal,
    });
    const text = await res.text();
    let body: unknown = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      /* An HTML page here is a wrong URL — the journal's SPA, a proxy's error
       * page — not a journal error. Say which. */
      throw new JournalFailure(res.status, `${link.url} did not answer like a journal`);
    }
    if (!res.ok) {
      const msg = (body as { error?: string }).error ?? `HTTP ${res.status}`;
      throw new JournalFailure(res.status, res.status === 401 ? `journal refused the token (${msg})` : msg);
    }
    return body as T;
  } catch (e) {
    if (e instanceof JournalFailure) throw e;
    if (e instanceof Error && e.name === "AbortError") throw new JournalFailure(0, "journal did not respond");
    /* fetch rejects with a bare TypeError for offline, DNS failure AND a CORS
     * refusal alike, and the page cannot tell them apart. Name the likely
     * causes rather than echoing "Failed to fetch". */
    throw new JournalFailure(0, "journal unreachable (offline, wrong URL, or this page's origin is not in its MACHINE_ORIGINS)");
  } finally {
    clearTimeout(timer);
  }
}

export const journal = {
  listRecipes: (l: JournalLink) => call<{ recipes: JournalRecipe[] }>(l, "/recipes"),
  /** One recipe or a whole philcoino.recipes library file; the journal dedups by content. */
  uploadRecipes: (l: JournalLink, body: Recipe | { format: "philcoino.recipes"; version: 1; recipes: Recipe[] } | string) =>
    call<{ imported: number; duplicates: number }>(l, "/recipes", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  putRecipe: (l: JournalLink, rowId: string, recipe: Recipe) =>
    call<{ ok: true }>(l, `/recipes/${rowId}`, { method: "PUT", body: JSON.stringify(parseRecipe(recipe)) }),
  deleteRecipe: (l: JournalLink, rowId: string) => call<{ ok: true }>(l, `/recipes/${rowId}`, { method: "DELETE" }),
  /** The same file save CSV writes, through the same ingest path as a dropped file. */
  uploadShot: (l: JournalLink, csv: string, filename: string) => {
    const form = new FormData();
    form.append("files", new File([csv], filename, { type: "text/csv" }));
    return call<ShotUploadResult>(l, "/shots", { method: "POST", body: form });
  },
};
