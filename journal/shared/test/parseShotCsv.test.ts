/* The parser and the metrics, against six REAL exports.
 *
 * app/ has no tests and says so — "typecheck is the only automated gate" — and
 * for a UI driven by hand against a live machine that is a defensible call. It
 * is not defensible here. A parser bug does not look like a broken screen; it
 * looks like a plausible shot with a wrong number in it, filed away and
 * compared against for years. firmware/host-tests/ is the precedent in this
 * repo: pure logic gets tested because pure logic is where the silent failures
 * live.
 *
 * The fixtures are genuine files from the machine, not synthesised, which is
 * the point — they carry the negative opening weights, the delivered/net
 * divergence and the exact 4 Hz cadence that a hand-written fixture would
 * tidy away. See the !journal/... exception in the repo's .gitignore.
 */

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parseShotCsv } from "../src/parseShotCsv.js";
import { parseShotFilename } from "../src/filename.js";
import { shotMetrics } from "../src/metrics.js";
import { COLUMNS } from "../src/columns.js";

const DIR = join(import.meta.dir, "../../server/test/fixtures");
const FILES = readdirSync(DIR).filter((f) => f.endsWith(".csv")).sort();
const read = (f: string) => readFileSync(join(DIR, f), "utf8");

/** The 19 s shot, measured by hand before any of this was written. Every
 *  figure below was read out of the file itself, so a change here is either a
 *  parser regression or a fixture someone replaced. */
const KNOWN = "shot-2026-09-06-1637-19s-15.3g-target.csv";

/** THE FIXTURE SET SPANS BUILDS ON PURPOSE, which is the whole case for an
 *  archive being lenient and is now testable rather than merely argued.
 *
 *  Five of the six predate pump_applied_pct, step_index and flow_target_mls,
 *  so the reader says so on each of them and reads those columns as null. The
 *  2026-09-21 export is from a writer current with columns.ts and carries no
 *  warning at all. Both are correct; the assertion is that nothing OTHER than
 *  a predates-sentence ever appears, spelled by shape rather than by the
 *  literal text so the next column added to COLUMNS does not have to be
 *  written out again in three test files.
 *
 *  What must never appear is an UNKNOWN column — asserted separately below,
 *  and it is the one that means the writer has moved ahead of this table
 *  again. That is the drift this whole file cannot otherwise see.
 */
function onlyPredatesWarnings(warnings: readonly string[]): void {
  for (const w of warnings) {
    expect(w).toContain("columns absent from this file, stored as null");
  }
}

test("there are fixtures at all", () => {
  /* Guards the .gitignore trap: the repo ignores *.csv globally, so on a fresh
   * clone without the exception this directory is empty and every test below
   * would vacuously pass. */
  expect(FILES.length).toBe(6);
});

describe("every fixture", () => {
  for (const f of FILES) {
    test(f, () => {
      const shot = parseShotCsv(read(f));

      expect(shot.sampleCount).toBeGreaterThan(0);
      expect(shot.meta.samples).toBe(shot.sampleCount);
      onlyPredatesWarnings(shot.warnings);
      expect(shot.unknownColumns).toEqual([]);
      expect(shot.config).not.toBeNull();
      expect(shot.truncated).toBe(false);

      /* t_s strictly ascending, which the parser enforces but which is worth
       * asserting from the outside too. */
      const t = shot.samples["t_s"] as number[];
      for (let i = 1; i < t.length; i++) expect(t[i]!).toBeGreaterThan(t[i - 1]!);

      /* Every known non-constant column present and the same length as t. */
      for (const c of COLUMNS) {
        if (c.header === "sim") continue;
        const col = shot.samples[c.header];
        expect(col, `${c.header} missing`).toBeDefined();
        expect(col!.length, `${c.header} length`).toBe(t.length);
      }

      /* The filename agrees with the preamble. If these ever disagree the file
       * was renamed by hand and its date cannot be trusted either. */
      const facts = parseShotFilename(f);
      expect(facts.pulledAt).not.toBeNull();
      expect(facts.ended).toBe(shot.meta.ended);
      expect(facts.netG).toBeCloseTo(shot.meta.net_g!, 1);
    });
  }
});

describe("the 19 s shot, figure by figure", () => {
  const shot = parseShotCsv(read(KNOWN));

  test("preamble", () => {
    expect(shot.meta).toEqual({
      ended: "target",
      duration_s: 18.75,
      delivered_g: 30.21,
      net_g: 15.26,
      samples: 76,
      sim: false,
      /* Null, and that is the point: every fixture predates the latch in
       * app/src/store/chart.ts, so their net_g was read live at save time and
       * shotYield() must not believe it blindly. */
      net_at: null,
      /* Null for the same reason: the fixtures predate the writer stamping
       * itself. A file that cannot say which build produced it is the state
       * this whole field exists to end, not an error. */
      app_version: null,
      firmware_version: null,
      /* Nobody was asked: the question on the machine's result card is newer
       * than every fixture. */
      taste: null,
    });
  });

  test("config is flattened out of the preamble", () => {
    expect(shot.config).toMatchObject({
      brew_setpoint_c: "94.0",
      brew_offset_c: "-3.00",
      pid: "0.05/0.0004/0.4/0.6",
      preinfusion_pct: "3",
      soak_s: "5",
      extract_bar: "9.0",
      pump_cap_pct: "90",
    });
    /* The meta keys must NOT leak into the config map — they describe the shot,
     * not the settings that produced it. */
    expect(shot.config).not.toHaveProperty("ended");
    expect(shot.config).not.toHaveProperty("net_g");
  });

  test("4 Hz, not 10", () => {
    const t = shot.samples["t_s"] as number[];
    expect(t.slice(0, 4)).toEqual([0, 0.25, 0.5, 0.75]);
  });

  test("negative opening weights survive, and are not clamped", () => {
    const w = shot.samples["weight_g"] as (number | null)[];
    expect(w[1]).toBe(-0.03);
    expect(w.some((v) => v !== null && v < 0)).toBe(true);
  });

  test("delivered_g and net_g are different columns and stay different", () => {
    expect(shot.meta.delivered_g).not.toBe(shot.meta.net_g);
  });

  test("filename", () => {
    const f = parseShotFilename(KNOWN);
    expect(f.sim).toBe(false);
    expect(f.durationS).toBe(19);
    expect(f.netG).toBe(15.3);
    expect(f.ended).toBe("target");
    /* Local time, matching the writer's own local getters. */
    expect(f.pulledAt!.getFullYear()).toBe(2026);
    expect(f.pulledAt!.getMonth()).toBe(8);
    expect(f.pulledAt!.getDate()).toBe(6);
    expect(f.pulledAt!.getHours()).toBe(16);
    expect(f.pulledAt!.getMinutes()).toBe(37);
  });

  test("metrics", () => {
    const m = shotMetrics(shot.samples);
    expect(m.peak_bar).toBeGreaterThan(0);
    expect(m.first_drop_s).not.toBeNull();
    /* First drop must not fire on the opening negative wobble. */
    expect(m.first_drop_s!).toBeGreaterThan(0.75);
    expect(m.preinfusion_s).not.toBeNull();
    expect(m.extract_s).not.toBeNull();
    expect(m.brew_c_mean).toBeGreaterThan(80);
    expect(m.brew_c_sd).not.toBeNull();
  });
});

describe("the filename, when the figures are odd", () => {
  /* REGRESSION, from real data on 2026-09-08. The scale was knocked during a
   * shot, the writer put a negative net weight in the name, and the original
   * all-or-nothing pattern rejected the whole thing — recording a file with
   * "2026-09-08 09:26" written on its face as having no date at all. The date
   * is the only clock this archive has; it must not be hostage to a figure. */
  test("a negative net weight does not cost the date", () => {
    const f = parseShotFilename("shot-2026-09-08-0926-57s--296.5g-target.csv");
    expect(f.pulledAt).not.toBeNull();
    expect(f.pulledAt!.getFullYear()).toBe(2026);
    expect(f.pulledAt!.getMonth()).toBe(8);
    expect(f.pulledAt!.getDate()).toBe(8);
    expect(f.pulledAt!.getHours()).toBe(9);
    expect(f.pulledAt!.getMinutes()).toBe(26);
    expect(f.netG).toBe(-296.5);
    expect(f.durationS).toBe(57);
    expect(f.ended).toBe("target");
  });

  test("the stamp alone is enough", () => {
    const f = parseShotFilename("shot-2026-09-08-0926.csv");
    expect(f.pulledAt).not.toBeNull();
    expect(f.durationS).toBeNull();
    expect(f.netG).toBeNull();
    expect(f.ended).toBeNull();
  });

  test("a missing figure does not take the others with it", () => {
    const f = parseShotFilename("shot-2026-09-08-0926-57s-target.csv");
    expect(f.pulledAt).not.toBeNull();
    expect(f.durationS).toBe(57);
    expect(f.netG).toBeNull();
    expect(f.ended).toBe("target");
  });

  test("sim still reads, with odd figures", () => {
    const f = parseShotFilename("shot-sim-2026-09-08-0926-57s--296.5g-stopped.csv");
    expect(f.sim).toBe(true);
    expect(f.pulledAt).not.toBeNull();
    expect(f.netG).toBe(-296.5);
    expect(f.ended).toBe("stopped");
  });

  test("a file with no stamp still has no date", () => {
    /* The fallback to mtime depends on this staying strict. */
    for (const n of ["my-best-shot-ever.csv", "shot-2026-9-8-0926.csv", "notes.csv"]) {
      expect(parseShotFilename(n).pulledAt, n).toBeNull();
    }
  });
});

describe("the version stamp", () => {
  /* A real fixture with the writer's version line spliced into its preamble,
   * exactly as app/src/shotCsv.ts emits it. Synthesised rather than a new
   * fixture on purpose: no machine has yet written one of these, and a fixture
   * that claims otherwise would be a lie in a directory whose whole value is
   * that its files are genuine. */
  const withVersions = (line: string) => {
    const text = read(KNOWN);
    const nl = text.indexOf("\n");
    return text.slice(0, nl + 1) + `# ${line}\n` + text.slice(nl + 1);
  };

  test("both versions are read off the preamble", () => {
    const shot = parseShotCsv(
      withVersions("app_version=1.2.0+abc1234 firmware_version=1.0.0+750b273"),
    );
    expect(shot.meta.app_version).toBe("1.2.0+abc1234");
    expect(shot.meta.firmware_version).toBe("1.0.0+750b273");
  });

  /* THE REGRESSION THIS FILE EXISTS FOR. preambleFields() flattens every
   * key=value token in the block into one map, and anything not held out by
   * META_KEYS falls through into `config` — where a build number would sit
   * among the espresso settings and read as one. Adding a key to the writer
   * without adding it there is silent both ways: nothing throws, and the value
   * is still present, just filed as a machine setting. */
  test("neither lands in config", () => {
    const shot = parseShotCsv(
      withVersions("app_version=1.2.0+abc1234 firmware_version=1.0.0+750b273"),
    );
    expect(shot.config).not.toBeNull();
    expect(shot.config).not.toHaveProperty("app_version");
    expect(shot.config).not.toHaveProperty("firmware_version");
    /* And the real settings are still there, so the filter is not simply
     * eating the whole map. */
    expect(shot.config).toHaveProperty("brew_setpoint_c");
  });

  /* The writer emits `firmware_version=` with an empty value when /api/ota did
   * not answer. That must read as "not known", the same as the key being
   * absent — not as the empty string, which would reach a text column and make
   * "unknown" and "known to be blank" indistinguishable in the journal. */
  test("an empty firmware_version reads as null, not as an empty string", () => {
    const shot = parseShotCsv(withVersions("app_version=1.2.0+abc1234 firmware_version="));
    expect(shot.meta.app_version).toBe("1.2.0+abc1234");
    expect(shot.meta.firmware_version).toBeNull();
  });

  /* Old files carry neither token. This is the leniency the format already
   * relies on for net_at, restated for the thing most likely to be added next. */
  test("a file with no version line is not an error", () => {
    const shot = parseShotCsv(read(KNOWN));
    expect(shot.meta.app_version).toBeNull();
    expect(shot.meta.firmware_version).toBeNull();
    onlyPredatesWarnings(shot.warnings);
  });
});

describe("the taste answer", () => {
  const base = read("shot-2026-09-21-0934-30s-33.3g-target.csv");
  const withLine = (line: string) => base.replace(/^(#[^\n]*\n)/, `$1# ${line}\n`);

  test("is absent, and null, on every file written before the question", () => {
    for (const f of readdirSync(DIR).filter((n) => n.endsWith(".csv"))) {
      expect(parseShotCsv(read(f)).meta.taste).toBeNull();
    }
  });

  test("each of the three words is read, and none of them is config", () => {
    for (const t of ["sour", "right", "bitter"] as const) {
      const p = parseShotCsv(withLine(`taste=${t}`));
      expect(p.meta.taste).toBe(t);
      expect(Object.keys(p.config ?? {})).not.toContain("taste");
    }
  });

  test("a word this build does not know is not a fact about the shot", () => {
    const p = parseShotCsv(withLine("taste=meh"));
    expect(p.meta.taste).toBeNull();
    expect(Object.keys(p.config ?? {})).not.toContain("taste");
  });
});
