/* Light, dark, or whatever the OS says.
 *
 * This panel followed the OS with no switch, on the argument that the kitchen
 * is dark or it is not and one fewer setting is a win. The rebrand reverses
 * that because the journal's operator found the same argument left a dark
 * desktop with no way to see the light palette — and the two UIs should agree.
 * It defaults to System, so nothing changes for anyone who never touches it.
 *
 * Copied from journal/client/src/theme.ts (the two build separately). The key
 * follows this app's `philcoino.*` precedent — see store/machine.ts and
 * store/chart.ts — and lives in localStorage only: it is a preference about a
 * screen, never a config field the machine acts on (app/AGENTS.md, "Display
 * preferences stay in the browser"). index.html applies it before the bundle
 * loads, so a reload never paints the OS theme and then flips; those lines must
 * resolve it by the same rule as resolve() below.
 */

import { create } from "zustand";

export type ThemePref = "system" | "light" | "dark";
export type Theme = "light" | "dark";

/* Read by the head script in index.html as well. Rename both or neither. */
const KEY = "philcoino.theme";

const media = window.matchMedia("(prefers-color-scheme: dark)");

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
  pref === "system" ? (media.matches ? "dark" : "light") : pref;

function apply(theme: Theme) {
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
media.addEventListener("change", () => {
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
