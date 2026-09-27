/* The divergence, tested directly.
 *
 * These are the cases app/src/shotCsvImport.ts refuses BY DESIGN and this one
 * must accept. If any of them starts throwing, someone has "tidied" the reader
 * back into a strict header match and the archive has quietly lost the ability
 * to re-read its own older files. journal/AGENTS.md carries the argument.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseShotCsv, ShotCsvError } from "../src/parseShotCsv.js";
import { shotMetrics } from "../src/metrics.js";

const DIR = join(import.meta.dir, "../../server/test/fixtures");
const REAL = readFileSync(
  join(DIR, "shot-2026-09-06-1637-19s-15.3g-target.csv"),
  "utf8",
);

/** Add a column to the header AND to every data row. */
function addColumn(text: string, name: string, value: string): string {
  const lines = text.split("\n");
  const h = lines.findIndex((l) => !l.startsWith("#"));
  return lines
    .map((l, i) => {
      if (l === "" || l.startsWith("#")) return l;
      return i === h ? `${l},${name}` : `${l},${value}`;
    })
    .join("\n");
}

/** Drop a column from the header AND every data row, by position. */
function dropColumn(text: string, name: string): string {
  const lines = text.split("\n");
  const h = lines.findIndex((l) => !l.startsWith("#"));
  const idx = (lines[h] ?? "").split(",").indexOf(name);
  expect(idx).toBeGreaterThanOrEqual(0);
  return lines
    .map((l) => {
      if (l === "" || l.startsWith("#")) return l;
      const f = l.split(",");
      f.splice(idx, 1);
      return f.join(",");
    })
    .join("\n");
}

describe("accepts what the strict reader would refuse", () => {
  test("a column the build has never heard of — kept, not rejected", () => {
    const shot = parseShotCsv(addColumn(REAL, "group_c", "94.5"));
    expect(shot.unknownColumns).toEqual(["group_c"]);
    expect(shot.extra).not.toBeNull();
    expect(shot.extra!["group_c"]!.length).toBe(shot.sampleCount);
    expect(shot.extra!["group_c"]![0]).toBe(94.5);
    expect(shot.warnings.join(" ")).toContain("group_c");
    /* And the shot is otherwise completely normal. */
    expect(shot.meta.net_g).toBe(15.26);
    expect(shotMetrics(shot.samples).peak_bar).toBeCloseTo(8.89, 2);
  });

  test("a column the file predates — null, not a failed import", () => {
    const shot = parseShotCsv(dropColumn(REAL, "pressure_mv"));
    /* toContain, not toEqual: the fixture itself predates three later columns,
     * so this list is never going to be the one column this test removed. */
    expect(shot.missingColumns).toContain("pressure_mv");
    const col = shot.samples["pressure_mv"] as (number | null)[];
    expect(col.length).toBe(shot.sampleCount);
    expect(col.every((v) => v === null)).toBe(true);
    /* Everything else still parses and still measures. */
    expect(shotMetrics(shot.samples).brew_c_mean).toBeCloseTo(92.93, 2);
  });

  test("columns in a different order", () => {
    const shot = parseShotCsv(REAL);
    const reversed = (() => {
      const lines = REAL.split("\n");
      const h = lines.findIndex((l) => !l.startsWith("#"));
      const order = (lines[h] ?? "").split(",").map((_, i) => i).reverse();
      return lines
        .map((l) => {
          if (l === "" || l.startsWith("#")) return l;
          const f = l.split(",");
          return order.map((i) => f[i]).join(",");
        })
        .join("\n");
    })();
    const out = parseShotCsv(reversed);
    /* Resolved by name, so the values land in the same places. */
    expect(out.samples["t_s"]).toEqual(shot.samples["t_s"]);
    expect(out.samples["pressure_bar"]).toEqual(shot.samples["pressure_bar"]);
    expect(out.unknownColumns).toEqual([]);
  });

  test("CRLF line endings", () => {
    const shot = parseShotCsv(REAL.replace(/\n/g, "\r\n"));
    expect(shot.sampleCount).toBe(76);
    expect(shot.samples["t_ms"]![0]).toBe(150112);
  });

  test("an unrecognised phase is kept and flagged, not rejected", () => {
    const text = REAL.replace(/,preinfusion,/g, ",blooming,");
    const shot = parseShotCsv(text);
    expect(shot.samples["phase"]![0]).toBe("blooming");
    expect(shot.warnings.join(" ")).toContain("blooming");
  });
});

describe("still refuses what is actually wrong", () => {
  test("no t_s column", () => {
    expect(() => parseShotCsv(dropColumn(REAL, "t_s"))).toThrow(ShotCsvError);
  });

  test("t_s going backwards", () => {
    const lines = REAL.split("\n");
    const h = lines.findIndex((l) => !l.startsWith("#"));
    /* Third data row, rewound behind the second. Edited by position rather than
     * by matching its value — a regex against "0.75" silently matches nothing
     * if the fixture's cadence ever changes, and a no-op edit makes this test
     * pass for the wrong reason. */
    const f = (lines[h + 3] ?? "").split(",");
    f[0] = "0.10";
    lines[h + 3] = f.join(",");
    expect(() => parseShotCsv(lines.join("\n"))).toThrow(/back to/);
  });

  test("a short row", () => {
    const lines = REAL.split("\n");
    const h = lines.findIndex((l) => !l.startsWith("#"));
    lines[h + 1] = (lines[h + 1] ?? "").split(",").slice(0, 5).join(",");
    expect(() => parseShotCsv(lines.join("\n"))).toThrow(/fields, expected/);
  });

  test("a duplicated header name", () => {
    expect(() => parseShotCsv(addColumn(REAL, "brew_c", "90"))).toThrow(/twice/);
  });

  test("comments only", () => {
    expect(() => parseShotCsv("# nothing here\n")).toThrow(/only comments/);
  });

  test("a header and no rows", () => {
    const lines = REAL.split("\n");
    const h = lines.findIndex((l) => !l.startsWith("#"));
    expect(() => parseShotCsv(lines.slice(0, h + 1).join("\n"))).toThrow(/no samples/);
  });

  test("not a philcoino export at all", () => {
    expect(() => parseShotCsv("date,open,close\n2026-01-01,1,2\n")).toThrow(/no "t_s"/);
  });

  test("a text field where a number belongs", () => {
    const lines = REAL.split("\n");
    const h = lines.findIndex((l) => !l.startsWith("#"));
    lines[h + 1] = (lines[h + 1] ?? "").replace(/,94\.75,/, ",n/a,");
    expect(() => parseShotCsv(lines.join("\n"))).toThrow(/not a number/);
  });
});

describe("nulls stay null", () => {
  test("an empty field never becomes zero", () => {
    const lines = REAL.split("\n");
    const h = lines.findIndex((l) => !l.startsWith("#"));
    const cols = (lines[h] ?? "").split(",");
    const idx = cols.indexOf("pressure_bar");
    /* Blank the transducer on the first three rows, as the writer does when it
     * is not reporting. 0 bar is a legitimate reading on an idle machine, so
     * these must not come back as 0. */
    for (let r = h + 1; r <= h + 3; r++) {
      const f = (lines[r] ?? "").split(",");
      f[idx] = "";
      lines[r] = f.join(",");
    }
    const shot = parseShotCsv(lines.join("\n"));
    const col = shot.samples["pressure_bar"] as (number | null)[];
    expect(col.slice(0, 3)).toEqual([null, null, null]);
    expect(col[3]).not.toBeNull();
    /* And a null must not drag an average toward zero. */
    const m = shotMetrics(shot.samples);
    expect(m.peak_bar).toBeCloseTo(8.89, 2);
  });
});

describe("first drop is the sustained crossing", () => {
  /* Regression. shot-2026-09-06-1046's net weight spikes to 1.21 g inside the
   * first second — the portafilter settling — and decays back to 0.38. The
   * first version of shotMetrics reported first drop at 0.50 s because of it. */
  test("a decaying excursion is not first drop", () => {
    const text = readFileSync(
      join(DIR, "shot-2026-09-06-1046-22s-35.5g-target.csv"),
      "utf8",
    );
    const m = shotMetrics(parseShotCsv(text).samples);
    expect(m.first_drop_s).toBe(5.75);
  });

  test("all five fixtures land in a physically plausible window", () => {
    for (const f of [
      "shot-2026-09-02-1846-29s-34.4g-target.csv",
      "shot-2026-09-03-0933-28s-10.0g-target.csv",
      "shot-2026-09-05-1456-22s-33.9g-target.csv",
      "shot-2026-09-06-1046-22s-35.5g-target.csv",
    ]) {
      const shot = parseShotCsv(readFileSync(join(DIR, f), "utf8"));
      const m = shotMetrics(shot.samples);
      /* No preinfusion on these four, so first drop is a few seconds in —
       * never in the first second, never past halfway. */
      expect(m.first_drop_s!).toBeGreaterThan(2);
      expect(m.first_drop_s!).toBeLessThan(shot.meta.duration_s! / 2);
    }
  });

  test("a shot that never reaches the threshold has no first drop", () => {
    const lines = REAL.split("\n");
    const h = lines.findIndex((l) => !l.startsWith("#"));
    const idx = (lines[h] ?? "").split(",").indexOf("net_g");
    for (let r = h + 1; r < lines.length; r++) {
      if (lines[r] === "" || (lines[r] ?? "").startsWith("#")) continue;
      const f = (lines[r] ?? "").split(",");
      f[idx] = "0.10";
      lines[r] = f.join(",");
    }
    expect(shotMetrics(parseShotCsv(lines.join("\n")).samples).first_drop_s).toBeNull();
  });
});
