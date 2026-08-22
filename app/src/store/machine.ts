/* One store, one socket.
 *
 * Telemetry arrives at 10 Hz over a single WebSocket; commands go over REST.
 * The socket is server-push only — the client sends nothing but protocol
 * pongs — which keeps the firmware free of request correlation and RPC framing.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState, Platform, type AppStateStatus } from "react-native";
import { create } from "zustand";

import { api, ApiFailure, wsUrl } from "../api/client";
import type { Config, SelectableMode, Telemetry } from "../api/types";

export type Connection = "connecting" | "open" | "retrying" | "offline";

const HOST_KEY = "philcoino.host";
const MDNS_HOST = "philcoino-s3.local";

/* On the web build the page was almost certainly served BY the machine, so the
 * browser already knows the right host and using it skips .local resolution
 * altogether — no mDNS, no permission prompt, works from a raw IP for free.
 *
 * The exception is the dev server: `expo start --web` runs on localhost, and
 * pointing the API at localhost:8081 would just fetch the bundler. Fall back to
 * the mDNS name there, which is what a laptop wants anyway. */
const webHost = () => {
  const { hostname, host } = window.location;
  const dev = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  return dev ? MDNS_HOST : host;
};

export const DEFAULT_HOST = Platform.OS === "web" ? webHost() : MDNS_HOST;

/* Backoff with jitter. The floor is short because the common case is the
 * machine rebooting after a flash and coming back in seconds; the ceiling stops
 * a machine that is genuinely off from being polled forever. */
const BACKOFF_MIN_MS = 500;
const BACKOFF_MAX_MS = 15000;

interface MachineState {
  host: string;
  connection: Connection;
  telemetry: Telemetry | null;
  config: Config | null;
  /** Last command failure, for a transient banner. Commands are the only thing
   *  that can fail in a way the user needs to read. */
  lastError: string | null;

  hydrate: () => Promise<void>;
  setHost: (host: string) => Promise<void>;
  connect: () => void;
  disconnect: () => void;
  /** loud: surface failures as a banner. Background refetches stay quiet —
   *  a machine that is switched off is a STATE, not an error. */
  refreshConfig: (loud?: boolean) => Promise<void>;

  setMode: (mode: SelectableMode) => Promise<void>;
  startShot: (target?: number) => Promise<void>;
  stopShot: () => Promise<void>;
  cooldown: () => Promise<string | null>;
  clearFault: () => Promise<void>;
  patchConfig: (patch: Partial<Config>) => Promise<void>;
  tare: () => Promise<void>;
  calibrate: (knownG: number) => Promise<void>;
  clearError: () => void;
}

/* Socket and timers live outside the store: they are not state, nothing renders
 * from them, and putting them in would mean every frame churns a reference. */
let socket: WebSocket | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let attempt = 0;
let wanted = false;      /* whether the app currently wants a connection at all */

const clearRetry = () => {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
};

const closeSocket = () => {
  if (socket) {
    /* Drop the handlers first. Otherwise close() fires onclose, which schedules
     * a reconnect for a socket we are deliberately discarding. */
    socket.onopen = null;
    socket.onclose = null;
    socket.onerror = null;
    socket.onmessage = null;
    socket.close();
    socket = null;
  }
};

export const useMachine = create<MachineState>((set, get) => {
  /* Banners are for a machine that ANSWERED AND REFUSED — 409 brew mode
   * required, 400 bad target, 500 no scale. Those tell the user something they
   * can act on.
   *
   * A machine that cannot be reached is not one of those. It is the state the
   * connection dot exists to show, and raising it here as well produced a
   * dismissable error every time the machine was switched off. Suppressing it
   * at this single point makes that true for EVERY caller, rather than for
   * whichever ones were remembered — the previous attempt fixed one path and
   * missed the rest. */
  const fail = (e: unknown) => {
    if (e instanceof ApiFailure && e.unreachable) return;
    const msg = e instanceof ApiFailure ? e.message : "request failed";
    set({ lastError: msg });
  };

  /** Run a command, then reconcile. The next telemetry frame is authoritative
   *  within 100 ms, so there is no optimistic state to unwind — the machine
   *  decides, and we watch. */
  const command = async (fn: () => Promise<unknown>) => {
    try {
      set({ lastError: null });
      await fn();
    } catch (e) {
      fail(e);
    }
  };

  const scheduleRetry = () => {
    if (!wanted) return;
    clearRetry();
    const backoff = Math.min(BACKOFF_MIN_MS * 2 ** attempt, BACKOFF_MAX_MS);
    /* Jitter matters even with one client: without it, an app resuming at the
     * same moment as the machine rebooting retries in lockstep with its boot
     * loop and looks dead for far longer than it is. */
    const delay = backoff * (0.5 + Math.random() * 0.5);
    attempt += 1;
    /* Drop any stale banner on the way down: whatever it said, the machine
     * being gone is now the more accurate and more useful message. */
    set({ connection: "retrying", lastError: null });
    retryTimer = setTimeout(() => get().connect(), delay);
  };

  return {
    host: DEFAULT_HOST,
    connection: "offline",
    telemetry: null,
    config: null,
    lastError: null,

    hydrate: async () => {
      const stored = await AsyncStorage.getItem(HOST_KEY);
      if (stored) set({ host: stored });
    },

    setHost: async (host) => {
      const trimmed = host.trim() || DEFAULT_HOST;
      await AsyncStorage.setItem(HOST_KEY, trimmed);
      set({ host: trimmed, telemetry: null, config: null });
      attempt = 0;
      get().connect();
    },

    connect: () => {
      wanted = true;
      clearRetry();
      closeSocket();
      const { host } = get();
      set({ connection: "connecting" });

      /* Fetch state and config over REST alongside opening the socket, so the
       * screen is correct before the first frame lands rather than showing
       * placeholder dashes for a beat. */
      api
        .state(host)
        .then((t) => set((s) => ({ telemetry: s.telemetry ?? t })))
        .catch(() => undefined);
      get().refreshConfig().catch(() => undefined);   /* quiet: see above */

      const ws = new WebSocket(wsUrl(host));
      socket = ws;

      ws.onopen = () => {
        attempt = 0;
        set({ connection: "open" });
      };
      ws.onmessage = (ev) => {
        try {
          set({ telemetry: JSON.parse(String(ev.data)) as Telemetry });
        } catch {
          /* A malformed frame is not worth tearing the connection down for. */
        }
      };
      /* onerror is followed by onclose on iOS, so only onclose schedules the
       * retry — reacting to both double-counts the attempt and doubles the
       * backoff on every failure. */
      ws.onerror = () => undefined;
      ws.onclose = () => {
        if (socket !== ws) return;   /* superseded; not our business */
        socket = null;
        scheduleRetry();
      };
    },

    disconnect: () => {
      wanted = false;
      clearRetry();
      closeSocket();
      set({ connection: "offline" });
    },

    refreshConfig: async (loud = false) => {
      try {
        set({ config: await api.config(get().host) });
      } catch (e) {
        /* Silent by default. This runs on every reconnect attempt, so raising a
         * banner here meant switching the machine off produced an endless
         * stream of errors for something the connection dot already says
         * plainly. Only an explicit "reload" should be able to complain. */
        if (loud) fail(e);
      }
    },

    setMode: (mode) => command(() => api.setMode(get().host, mode)),
    startShot: (target) => command(() => api.startShot(get().host, target)),
    stopShot: () => command(() => api.stopShot(get().host)),
    clearFault: () => command(() => api.clearFault(get().host)),

    cooldown: async () => {
      try {
        set({ lastError: null });
        const r = await api.cooldown(get().host);
        return r.cooling ? null : (r.note ?? "already at brew temperature");
      } catch (e) {
        fail(e);
        return null;
      }
    },

    patchConfig: async (patch) => {
      try {
        set({ lastError: null, config: await api.patchConfig(get().host, patch) });
      } catch (e) {
        fail(e);
      }
    },

    tare: async () => {
      await command(() => api.tare(get().host));
      await get().refreshConfig();
    },
    calibrate: async (knownG) => {
      await command(() => api.calibrate(get().host, knownG));
      await get().refreshConfig();
    },

    clearError: () => set({ lastError: null }),
  };
});

/* iOS severs background sockets regardless, so drop ours deliberately instead
 * of pretending it survived and rendering stale numbers as live ones. On the
 * way back, reconnect IMMEDIATELY rather than waiting out whatever backoff had
 * accumulated. */
let appState: AppStateStatus = AppState.currentState;
AppState.addEventListener("change", (next) => {
  const store = useMachine.getState();
  if (appState === "active" && next !== "active") {
    store.disconnect();
  } else if (appState !== "active" && next === "active") {
    attempt = 0;
    store.connect();
  }
  appState = next;
});
