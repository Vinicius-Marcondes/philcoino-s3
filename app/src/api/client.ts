/* Thin fetch wrappers over the REST API. No retries and no caching: the machine
 * is on the same Wi-Fi, and a command that failed should surface as a failure
 * rather than be quietly repeated against a boiler.
 */

import { parseRecipe, type Recipe } from "../recipes";

import type {
  ApiError,
  RecipeExecutionResponse,
  Config,
  CooldownResponse,
  JournalLink,
  OtaStatus,
  PumpCalResult,
  SelectableMode,
  ShotStartResponse,
  Telemetry,
} from "./types";

/** Long enough for a slow response, short enough that a dead machine does not
 *  leave the UI waiting. Tare and calibrate take ~1 s of averaging, so they get
 *  their own longer bound. */
const TIMEOUT_MS = 4000;
const SLOW_TIMEOUT_MS = 15000;

export class ApiFailure extends Error {
  constructor(
    /** HTTP status, or 0 when the machine could not be reached at all. */
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiFailure";
  }

  /** The machine never answered — switched off, asleep, or off the network.
   *  This is a CONNECTION STATE, not a command failure, and the difference
   *  decides whether the user is shown a banner or just the status line. */
  get unreachable() {
    return this.status === 0;
  }
}

export const baseUrl = (host: string) => `http://${host}`;
export const wsUrl = (host: string) => `ws://${host}/ws`;

async function request<T>(
  host: string,
  path: string,
  init?: RequestInit,
  timeoutMs = TIMEOUT_MS,
): Promise<T> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const res = await fetch(baseUrl(host) + path, {
      ...init,
      signal: abort.signal,
      headers: { "content-type": "application/json", ...init?.headers },
    });
    const text = await res.text();
    const body = text ? (JSON.parse(text) as unknown) : {};
    if (!res.ok) {
      /* The firmware answers errors as {"error": "..."}. Surface that string
       * rather than a status code — "brew mode required" tells the user what to
       * do; "409" does not. */
      const msg = (body as ApiError)?.error ?? `HTTP ${res.status}`;
      throw new ApiFailure(res.status, msg);
    }
    return body as T;
  } catch (e) {
    if (e instanceof ApiFailure) throw e;
    if (e instanceof Error && e.name === "AbortError") {
      throw new ApiFailure(0, "machine did not respond");
    }
    throw new ApiFailure(0, e instanceof Error ? e.message : "request failed");
  } finally {
    clearTimeout(timer);
  }
}

const post = <T>(host: string, path: string, body?: unknown, timeout?: number) =>
  request<T>(
    host,
    path,
    { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) },
    timeout,
  );

export const api = {
  executionRecipe: (host: string) => request<RecipeExecutionResponse>(host,"/api/shot/recipe"),
  prepareRecipe: (host: string, brew_c: number) => post<{ok:boolean}>(host,"/api/recipe/prepare",{brew_c}),
  startRecipe: (host: string, recipe: Recipe) => post<{ok:boolean}>(host,"/api/shot/recipe",parseRecipe(recipe)),
  state: (host: string) => request<Telemetry>(host, "/api/state"),
  config: (host: string) => request<Config>(host, "/api/config"),

  /** What is flashed on the machine. Fetched once on connect, not polled: it
   *  cannot change without a reboot, and the reconnect that follows refetches
   *  it anyway. */
  ota: (host: string) => request<OtaStatus>(host, "/api/ota"),

  /** Returns the config as actually stored — values are CLAMPED rather than
   *  rejected, so the response may differ from what was sent. Show what came
   *  back, not what was typed. */
  patchConfig: (host: string, patch: Partial<Config>) =>
    request<Config>(host, "/api/config", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  /** Where the journal is and the device token for it. The machine only keeps
   *  these; api/journal.ts makes the calls. */
  journalLink: (host: string) => request<JournalLink>(host, "/api/journal"),
  setJournalLink: (host: string, link: JournalLink) =>
    request<JournalLink>(host, "/api/journal", { method: "PUT", body: JSON.stringify(link) }),

  setMode: (host: string, mode: SelectableMode) =>
    post<{ ok: boolean }>(host, "/api/mode", { mode }),

  setPump: (host: string, pct: number) =>
    post<{ ok: boolean }>(host, "/api/pump", { pct }),

  /* The pump-flow calibration window. NEITHER of these runs the pump: the
     operator does that with setPump, or a shot does. They only mark the span
     of time the machine measures over, which is why one may be opened during a
     shot — the only way to reach 9 bar on a machine that cannot free-flow. */
  pumpCalStart: (host: string) => post<{ ok: boolean }>(host, "/api/pump/cal/start"),
  pumpCalStop: (host: string) => post<PumpCalResult>(host, "/api/pump/cal/stop"),

  startShot: (host: string, target?: number) =>
    post<ShotStartResponse>(host, "/api/shot/start", {
      by: "weight",
      ...(target === undefined ? {} : { target }),
    }),

  /** Idempotent by contract — stopping when nothing runs succeeds. */
  stopShot: (host: string) => post<{ ok: boolean }>(host, "/api/shot/stop"),

  /** Bounded flush back to brew temperature after steaming. Returns
   *  cooling:false and does nothing if the boiler is already cool enough. */
  cooldown: (host: string) => post<CooldownResponse>(host, "/api/cooldown"),

  clearFault: (host: string) => post<{ ok: boolean }>(host, "/api/fault/clear"),

  /* Both average several readings, so they take about a second. */
  tare: (host: string) =>
    post<{ ok: boolean; offset: number }>(host, "/api/scale/tare", undefined, SLOW_TIMEOUT_MS),
  calibrate: (host: string, knownG: number) =>
    post<{ ok: boolean; scale_factor: number }>(
      host,
      "/api/scale/calibrate",
      { known_g: knownG },
      SLOW_TIMEOUT_MS,
    ),
};
