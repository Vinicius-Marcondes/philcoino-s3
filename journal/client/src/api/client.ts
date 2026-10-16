import type { DeviceToken, Recipe, RecipeEntry } from "shared";
/* Typed fetch wrappers.
 *
 * Same origin in production — Hono serves this bundle — and proxied to the same
 * place in development, so there is no host to configure and nothing to store.
 * That is the one simplification over app/src/api/client.ts, which carries a
 * user-editable host because the machine's address can move.
 */

import type {
  Coffee,
  DashboardResponse,
  ShotDetail,
  ShotListResponse,
  ShotSamples,
  ShotSummary,
  UploadResponse,
} from "shared";

import { withBase } from "../base.js";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(withBase(`/api${path}`), {
    ...init,
    headers: {
      ...(init?.body !== undefined && !(init.body instanceof FormData)
        ? { "content-type": "application/json" }
        : {}),
      ...init?.headers,
    },
  });

  if (!res.ok) {
    /* The server answers JSON for every error it generates. Anything else means
     * the response did not come from a route — most likely the SPA fallback,
     * which is what a mis-ordered route table looks like from out here. Say so,
     * rather than letting JSON.parse throw "Unexpected token '<'". */
    let message = res.statusText;
    try {
      const body = (await res.json()) as { error?: string };
      if (typeof body.error === "string") message = body.error;
    } catch {
      message = `the server answered ${res.status} with something that is not JSON`;
    }
    throw new ApiError(message, res.status);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export interface CoffeeWithCount extends Coffee {
  shot_count: number;
  last_pulled: string | null;
}

export const api = {
  recipes: {
    list: () => req<{recipes:RecipeEntry[]}>("/recipes"),
    upload: (text:string) => req<{imported:number;duplicates:number}>("/recipes",{method:"POST",body:text}),
    save: (recipe:Recipe) => req<{imported:number;duplicates:number}>("/recipes",{method:"POST",body:JSON.stringify(recipe)}),
    remove: (id:string) => req<{ok:true}>(`/recipes/${id}`,{method:"DELETE"}),
  },
  tokens: {
    list: () => req<{ tokens: DeviceToken[] }>("/tokens"),
    create: (name: string) => req<{ id: string; token: string }>("/tokens", { method: "POST", body: JSON.stringify({ name }) }),
    revoke: (id: string) => req<{ ok: true }>(`/tokens/${id}`, { method: "DELETE" }),
  },
  session: {
    check: () => req<{ ok: true }>("/session"),
    login: (password: string) =>
      req<{ ok: true }>("/session", { method: "POST", body: JSON.stringify({ password }) }),
    logout: () => req<{ ok: true }>("/session", { method: "DELETE" }),
  },

  /* Open: for someone who cannot sign in. */
  password: {
    forgot: (email: string) =>
      req<{ ok: true }>("/password/forgot", { method: "POST", body: JSON.stringify({ email }) }),
    reset: (token: string, password: string) =>
      req<{ ok: true }>("/password/reset", {
        method: "POST",
        body: JSON.stringify({ token, password }),
      }),
  },

  account: {
    get: () => req<{ email: string }>("/account"),
    setEmail: (email: string, current: string) =>
      req<{ email: string }>("/account", {
        method: "PATCH",
        body: JSON.stringify({ email, current }),
      }),
    setPassword: (current: string, next: string) =>
      req<{ ok: true }>("/account/password", {
        method: "POST",
        body: JSON.stringify({ current, next }),
      }),
  },

  dashboard: () => req<DashboardResponse>("/dashboard"),

  shots: {
    list: (query: Record<string, string> = {}) => {
      const qs = new URLSearchParams(
        Object.entries(query).filter(([, v]) => v !== ""),
      ).toString();
      return req<ShotListResponse>(`/shots${qs === "" ? "" : `?${qs}`}`);
    },
    get: (id: string) => req<ShotDetail>(`/shots/${id}`),
    samples: (id: string) => req<ShotSamples>(`/shots/${id}/samples`),
    patch: (id: string, body: Record<string, unknown>) =>
      req<ShotDetail>(`/shots/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
    remove: (id: string) => req<{ ok: true }>(`/shots/${id}`, { method: "DELETE" }),
    rawUrl: (id: string) => withBase(`/api/shots/${id}/raw`),
    upload: (files: File[]) => {
      const form = new FormData();
      for (const f of files) form.append("files", f);
      return req<UploadResponse>("/shots", { method: "POST", body: form });
    },
  },

  compare: (ids: string[]) =>
    req<{ shots: ShotSummary[]; samples: ShotSamples[] }>(
      `/compare?ids=${ids.join(",")}`,
    ),

  coffees: {
    list: () => req<{ coffees: CoffeeWithCount[] }>("/coffees"),
    create: (body: Record<string, unknown>) =>
      req<Coffee>("/coffees", { method: "POST", body: JSON.stringify(body) }),
    patch: (id: string, body: Record<string, unknown>) =>
      req<Coffee>(`/coffees/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
    remove: (id: string) => req<{ ok: true }>(`/coffees/${id}`, { method: "DELETE" }),
  },
};
