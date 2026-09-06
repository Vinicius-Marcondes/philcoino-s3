/* The one thing about compare that cannot be verified by reading it.
 *
 * Hiding a shot filters it out of the chart's layers. Colour used to be
 * SHOT_TOKENS[positionInThatArray], so hiding the first shot renumbered every
 * survivor and silently recoloured them — in the chart only, while the table
 * and the chips, which colour from the unfiltered list, stayed put. Two views
 * of the same four shots disagreeing about which one is which.
 *
 * That is invisible in a diff and invisible in a screenshot unless you happen
 * to check the chart against the table. So it is tested here instead.
 */

import { describe, expect, test } from "bun:test";
import type { ShotSamples, ShotSummary } from "shared";

import { buildLayers } from "../src/screens/Compare.js";

const shot = (id: string, firstDrop: number | null): ShotSummary =>
  ({
    id,
    filename: `${id}.csv`,
    pulled_at: "2026-09-06T16:37:00.000Z",
    first_drop_s: firstDrop,
    grind: 2.4,
    rating: 4,
  }) as ShotSummary;

const samples = (id: string): ShotSamples => ({
  id,
  t_s: [0, 0.25, 0.5],
  phase: ["extracting", "extracting", "extracting"],
  columns: { pressure_bar: [1, 5, 9] },
  extra: null,
});

const IDS = ["a", "b", "c", "d"];
const SHOTS = IDS.map((id, i) => shot(id, i + 1));
const SAMPLES = IDS.map(samples);

const none = new Set<string>();
const colours = (hidden: Set<string>) =>
  Object.fromEntries(
    buildLayers(SHOTS, SAMPLES, "start", hidden).map((l) => [l.samples.id, l.colorToken]),
  );

describe("colour survives hiding", () => {
  const all = colours(none);

  test("four shots get four distinct colours", () => {
    expect(Object.keys(all)).toEqual(IDS);
    expect(new Set(Object.values(all)).size).toBe(4);
  });

  test("hiding the FIRST shot does not recolour the rest", () => {
    /* The regression. Under the old positional scheme b, c and d each shifted
     * down one token here and nothing else on the screen moved with them. */
    const after = colours(new Set(["a"]));
    expect(Object.keys(after)).toEqual(["b", "c", "d"]);
    for (const id of ["b", "c", "d"]) expect(after[id]).toBe(all[id]!);
  });

  test("hiding any subset leaves every survivor's colour alone", () => {
    for (const hide of [["b"], ["a", "b"], ["a", "c"], ["b", "c", "d"], ["a", "b", "c"]]) {
      const after = colours(new Set(hide));
      for (const [id, c] of Object.entries(after)) {
        expect(c, `${id} moved when hiding ${hide.join("+")}`).toBe(all[id]!);
      }
    }
  });

  test("hiding everything is a legitimate empty chart, not a crash", () => {
    expect(buildLayers(SHOTS, SAMPLES, "start", new Set(IDS))).toEqual([]);
  });
});

describe("alignment", () => {
  test("from t=0, nothing is shifted", () => {
    for (const l of buildLayers(SHOTS, SAMPLES, "start", none)) expect(l.offset).toBe(0);
  });

  test("at first drop, each shot shifts by its own", () => {
    const l = buildLayers(SHOTS, SAMPLES, "first_drop", none);
    expect(l.map((x) => x.offset)).toEqual([1, 2, 3, 4]);
  });

  test("a shot with no first drop is not shifted", () => {
    const l = buildLayers([shot("a", null)], [samples("a")], "first_drop", none);
    expect(l[0]!.offset).toBe(0);
  });

  test("the key changes with alignment, so the chart rebuilds", () => {
    const a = buildLayers(SHOTS, SAMPLES, "start", none)[0]!.key;
    const b = buildLayers(SHOTS, SAMPLES, "first_drop", none)[0]!.key;
    expect(a).not.toBe(b);
  });

  test("hiding does NOT change a surviving layer's key", () => {
    /* Otherwise every toggle rebuilds every trace rather than just dropping
     * one, and the chart flickers through a full reconstruction. */
    const before = buildLayers(SHOTS, SAMPLES, "start", none);
    const after = buildLayers(SHOTS, SAMPLES, "start", new Set(["a"]));
    expect(after.map((l) => l.key)).toEqual(before.slice(1).map((l) => l.key));
  });
});
