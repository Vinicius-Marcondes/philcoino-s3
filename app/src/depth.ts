/* How much of the machine Live shows: Simple or Barista.
 *
 * Two people use this panel. One wants a coffee and should never have to learn
 * what a duty cycle is; the other wants the pressure against its target, the
 * three clocks and the graph. Simple shows a sentence, the dial, the mode, the
 * recipe and START; Barista adds everything else. It is ONE Live screen with
 * the detail cards shown or not — not a second implementation of it, which is
 * what app/AGENTS.md "Do not add a second UI" forbids.
 *
 * Per browser, in localStorage under `philcoino.depth`, following the
 * `philcoino.theme` and `philcoino.chart` precedent: a phone on the counter can
 * stay Simple while a laptop stays Barista, and it is never a config field —
 * the machine does nothing differently either way (app/AGENTS.md, "Display
 * preferences stay in the browser").
 *
 * Nothing that keeps the machine safe depends on it. The shot slot, a fault,
 * the connection lamp and SIMULATED read the same at both depths.
 */

import { create } from "zustand";

export type Depth = "simple" | "barista";

const KEY = "philcoino.depth";

function load(): Depth {
  try {
    return localStorage.getItem(KEY) === "barista" ? "barista" : "simple";
  } catch {
    /* Private windows and blocked storage throw on access. */
    return "simple";
  }
}

interface DepthState {
  depth: Depth;
  setDepth: (d: Depth) => void;
}

export const useDepth = create<DepthState>((set) => ({
  depth: load(),
  setDepth: (depth) => {
    try {
      if (depth === "simple") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, depth);
    } catch {
      /* Still switches for this visit; it just will not be remembered. */
    }
    set({ depth });
  },
}));
