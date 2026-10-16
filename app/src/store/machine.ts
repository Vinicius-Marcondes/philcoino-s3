/* One store, one socket.
 *
 * Telemetry arrives at 10 Hz over a single WebSocket; commands go over REST.
 * The socket is server-push only — the client sends nothing but protocol
 * pongs — which keeps the firmware free of request correlation and RPC framing.
 */

import { useRecipes } from "./recipes";
import { create } from "zustand";

import { api, ApiFailure, wsUrl } from "../api/client";
import type {
  Config,
  OtaStatus,
  PumpCalResult,
  SelectableMode,
  Telemetry,
} from "../api/types";

export type Connection = "connecting" | "open" | "retrying" | "offline";

const HOST_KEY = "philcoino.host";

/* Injected by vite.config.ts, which is also what the REST proxy targets — so
 * the two cannot disagree. Defaults to philcoino-s3.local; override with
 * VITE_MACHINE_HOST when the browser will not resolve mDNS. */
declare const __MACHINE_HOST__: string;

/* The page was served BY the machine, so the browser already knows the right
 * host — which skips .local resolution altogether and works from a raw IP for
 * free.
 *
 * In development this is the Vite server, which proxies /api through to the
 * machine — so it is the right answer for REST there too. The socket is the one
 * exception; see socketHost below. */
export const DEFAULT_HOST = window.location.host;

/* Where the WEBSOCKET goes, which in development is NOT where REST goes.
 *
 * WS is exempt from CORS, so the socket never needed proxying — only REST did.
 * And Vite's ws proxy cannot complete the ESP-IDF handshake in any case: the
 * upgrade dies with `write EPIPE` and the client sits in CONNECTING forever,
 * while the same socket opened straight at the machine streams telemetry fine.
 * So in dev the socket skips the proxy and goes to the machine directly.
 *
 * MEASURED, and the reason __MACHINE_HOST__ is overridable: Chrome does not
 * resolve `.local` for a WebSocket. `ws://philcoino-s3.local/ws` sits in
 * CONNECTING forever from a Chrome page while `ws://<ip>/ws` returns a frame at
 * once. Safari, on CFNetwork, resolves it fine. This is the same resolver trap
 * docs/04-app.md records for Bun, in a third client.
 *
 * Guarded on `host` still being the dev server's own: once someone types a real
 * host into Settings, that wins here too. `import.meta.env.DEV` is a compile-time
 * constant, so none of this survives a production build — where the machine
 * served the page and `host` is already correct for both. */
const socketHost = (host: string) =>
  import.meta.env.DEV && host === window.location.host ? __MACHINE_HOST__ : host;

/* The saved override, read once at module load rather than fetched by an action.
 *
 * localStorage is synchronous, so unlike AsyncStorage there is no hydrate step
 * and therefore no window in which a first connection attempt could go to the
 * default while the real host was still loading.
 *
 * Wrapped because the accessor ITSELF throws in some privacy modes rather than
 * returning null, and a storage read must never be the thing that stops a
 * control panel from starting. */
const storedHost = (): string | null => {
  try {
    return localStorage.getItem(HOST_KEY);
  } catch {
    return null;
  }
};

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
  /** What is flashed on the machine, fetched once per connect. Null until it
   *  arrives, and on a machine too old to answer /api/ota — both read as "not
   *  known", which is what the About card and the shot CSV both show. */
  ota: OtaStatus | null;
  /** Last command failure, for a transient banner. Commands are the only thing
   *  that can fail in a way the user needs to read. */
  lastError: string | null;

  setHost: (host: string) => void;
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
  pumpCalStart: () => Promise<void>;
  /** The closed window, or null when the command failed — the banner has the
   *  reason. Nothing is saved: the caller PATCHes the suggestion if it likes
   *  the numbers it came with. */
  pumpCalStop: () => Promise<PumpCalResult | null>;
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
    host: storedHost() ?? DEFAULT_HOST,
    connection: "offline",
    telemetry: null,
    config: null,
    ota: null,
    lastError: null,

    setHost: (host) => {
      const trimmed = host.trim() || DEFAULT_HOST;
      try {
        localStorage.setItem(HOST_KEY, trimmed);
      } catch {
        /* Out of quota, or storage blocked outright. The host still applies for
         * this session, which is more useful than refusing the change. */
      }
      set({ host: trimmed, telemetry: null, config: null, ota: null });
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
      /* The journal link, and with it where recipes come from. Quiet too: the
       * recipe store keeps its last source if the machine does not answer. */
      void useRecipes.getState().loadLink(host);

      /* And what is flashed. Quiet like the config fetch, and for a stronger
       * reason: a machine running firmware older than /api/ota is not broken,
       * it just cannot say what it is. The About card shows a dash and the
       * shot CSV writes an empty field. */
      api
        .ota(host)
        .then((o) => set({ ota: o }))
        .catch(() => undefined);

      const ws = new WebSocket(wsUrl(socketHost(host)));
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
      /* onerror is always followed by onclose, so only onclose schedules the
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
    startShot: (target) => command(() => {
      const lib=useRecipes.getState(); const recipe=lib.recipes.find(r=>r.id===lib.selected);
      return recipe ? api.startRecipe(get().host,recipe) : api.startShot(get().host,target);
    }),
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

    pumpCalStart: () => command(() => api.pumpCalStart(get().host)),
    pumpCalStop: async () => {
      try {
        set({ lastError: null });
        return await api.pumpCalStop(get().host);
      } catch (e) {
        fail(e);
        return null;
      }
    },

    clearError: () => set({ lastError: null }),
  };
});

/* Come back live the instant the page does.
 *
 * This deliberately does NOT drop the socket when the page hides, which is what
 * the native app did. There it was not a choice: iOS severs background sockets
 * regardless, so dropping ours was only being honest about it. A desktop browser
 * does not, and tearing down a working socket because someone switched tab is
 * pure loss for a panel that is meant to be left open on a kitchen counter.
 *
 * Mobile browsers still sever it in the background, and that path still works:
 * onclose schedules retries that climb to the 15 s ceiling while nobody is
 * looking, and this handler collapses that back to an immediate attempt on the
 * way in — which is the part that actually matters, since waiting out an
 * accumulated backoff in front of the user is what reads as broken. */
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  const store = useMachine.getState();
  if (store.connection === "open") return;
  attempt = 0;
  store.connect();
});
