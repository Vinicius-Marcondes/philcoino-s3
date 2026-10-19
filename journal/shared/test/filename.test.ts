/* The stamp is São Paulo wall time, and must read as such wherever this runs.
 *
 * The parser once used the PROCESS's local time. In the journal's container that
 * is UTC, so every shot was stored three hours early — and these assertions
 * would have passed on the operator's laptop, which is in São Paulo. So every
 * expectation here is an ISO instant, never a local getter, and the suite is
 * run under TZ=UTC as well as the developer's own zone.
 */

import { describe, expect, test } from "bun:test";
import { parseShotFilename } from "../src/filename.js";

describe("the stamp is read in the operator's zone", () => {
  test("16:37 in São Paulo is 19:37Z, by default", () => {
    const f = parseShotFilename("shot-2026-09-06-1637-19s-15.3g-target.csv");
    expect(f.pulledAt!.toISOString()).toBe("2026-09-06T19:37:00.000Z");
  });

  test("the zone is an argument, not the environment", () => {
    const f = parseShotFilename("shot-2026-09-06-1637-19s-15.3g-target.csv", "UTC");
    expect(f.pulledAt!.toISOString()).toBe("2026-09-06T16:37:00.000Z");
  });

  test("a zone with DST lands on the right side of it", () => {
    /* Europe/Lisbon is +01:00 in July and +00:00 in January. */
    expect(parseShotFilename("shot-2026-07-01-0900.csv", "Europe/Lisbon").pulledAt!.toISOString())
      .toBe("2026-07-01T08:00:00.000Z");
    expect(parseShotFilename("shot-2026-01-15-0900.csv", "Europe/Lisbon").pulledAt!.toISOString())
      .toBe("2026-01-15T09:00:00.000Z");
  });

  test("late evening crosses midnight UTC without losing the day", () => {
    const f = parseShotFilename("shot-2026-09-06-2330-25s-36.0g-target.csv");
    expect(f.pulledAt!.toISOString()).toBe("2026-09-07T02:30:00.000Z");
  });

  test("a simulated shot and a knocked scale still carry the stamp", () => {
    const sim = parseShotFilename("shot-sim-2026-09-06-1637-19s-15.3g-target.csv");
    expect(sim.sim).toBe(true);
    expect(sim.pulledAt!.toISOString()).toBe("2026-09-06T19:37:00.000Z");

    const knocked = parseShotFilename("shot-2026-09-08-0926-57s--296.5g-target.csv");
    expect(knocked.netG).toBe(-296.5);
    expect(knocked.pulledAt!.toISOString()).toBe("2026-09-08T12:26:00.000Z");
  });

  test("an unknown zone is refused, not guessed", () => {
    expect(() => parseShotFilename("shot-2026-09-06-1637.csv", "Mars/Olympus")).toThrow();
  });
});
