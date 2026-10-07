/* Light, dark, or whatever the OS says.
 *
 * The journal followed the OS with no switch, the same call app/ makes. That
 * left an operator whose desktop is dark with no way to see the light palette
 * at all, so there is a switch now, defaulting to System so nothing changes
 * for anyone who never touches it.
 *
 * The choice lives in this browser's localStorage and nowhere else: it is a
 * preference about a screen, not about the archive, and it has no business on
 * the server. index.html carries a few lines that apply it before the bundle
 * loads — without them every reload would paint the OS theme first and then
 * flip — and they must resolve it by the same rule as resolve() below.
 */

import { create } from "zustand";

export type ThemePref = "system" | "light" | "dark";
export type Theme = "light" | "dark";

/* Read by the head script in index.html as well. Rename both or neither. */
const KEY = "pc-theme";

/* Null outside a browser. The module is imported, through the charts, by
 * tests that run with no DOM (test/buildLayers.test.ts imports Compare), and
 * a module that touches `window` on load fails the whole file there. */
const media: MediaQueryList | null =
  typeof window === "undefined" ? null : window.matchMedia("(prefers-color-scheme: dark)");

function load(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    /* Private windows and blocked storage throw on access. */
    return "system";
  }
}

const resolve = (pref: ThemePref): Theme =>
  pref === "system" ? (media?.matches === true ? "dark" : "light") : pref;

function apply(theme: Theme) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset["theme"] = theme;
  root.style.colorScheme = theme;
}

interface ThemeState {
  pref: ThemePref;
  resolved: Theme;
  setPref: (p: ThemePref) => void;
}

const initial = load();

export const useTheme = create<ThemeState>((set) => ({
  pref: initial,
  resolved: resolve(initial),
  setPref: (pref) => {
    try {
      if (pref === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, pref);
    } catch {
      /* Still switches for this visit; it just will not be remembered. */
    }
    const resolved = resolve(pref);
    apply(resolved);
    set({ pref, resolved });
  },
}));

apply(useTheme.getState().resolved);

/* On System, the OS flipping mid-visit flips the page with it. */
media?.addEventListener("change", () => {
  const { pref } = useTheme.getState();
  if (pref !== "system") return;
  const resolved = resolve(pref);
  apply(resolved);
  useTheme.setState({ resolved });
});

/** The theme actually on screen. The charts key their rebuild on it: uPlot
 *  reads its colours once at construction, so a switch by hand has to rebuild
 *  them exactly as an OS change does. */
export const useResolvedTheme = (): Theme => useTheme((s) => s.resolved);
