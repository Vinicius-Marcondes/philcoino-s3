/* Which of the two weights is the yield.
 *
 * Every case below is a real shot out of the operator's first nine, except the
 * last two which are what the writer produces now.
 */

import { describe, expect, test } from "bun:test";
import { shotYield } from "../src/metrics.js";

describe("legacy files, with no net_at", () => {
  test("the cup was lifted before save — net is impossible, use delivered", () => {
    /* shot-2026-09-08-0926: poured 30.21 g, filed as -296.46 g because the
     * portafilter came off the scale before the button was pressed. This is
     * the shot whose brew ratio read 1:-19. */
    const y = shotYield(30.21, -296.46, null);
    expect(y.g).toBe(30.21);
    expect(y.source).toBe("delivered");
    expect(y.disturbedAfter).toBe(true);
  });

  test("a partial lift is caught too", () => {
    /* shot-2026-09-06-1637: 30.21 delivered, 15.26 net. Not absurd on its
     * face, which is exactly why a threshold rather than a sign test. */
    const y = shotYield(30.21, 15.26, null);
    expect(y.g).toBe(30.21);
    expect(y.disturbedAfter).toBe(true);
  });

  test("a clean shot keeps net, because net carries the drip", () => {
    /* shot-2026-09-06-1046: 30.63 delivered, 35.52 net. Net is HIGHER — that
     * gap is the group draining after the cut, and it is the weight actually
     * in the cup. Using delivered here would under-report every good shot. */
    const y = shotYield(30.63, 35.52, null);
    expect(y.g).toBe(35.52);
    expect(y.source).toBe("net");
    expect(y.disturbedAfter).toBe(false);
  });

  test("a shot that barely poured is not mistaken for a disturbance", () => {
    /* shot-2026-09-08-0917: delivered -0.73 (clipped noise), net 2.43. Net is
     * above delivered, so nothing left the scale. */
    const y = shotYield(-0.73, 2.43, null);
    expect(y.g).toBe(2.43);
    expect(y.source).toBe("net");
  });

  test("a drip inside the slack is not flagged", () => {
    /* Net 1.5 g below delivered is within what a settling cell can explain. */
    expect(shotYield(36.0, 34.5, null).disturbedAfter).toBe(false);
  });

  test("`live` is treated as legacy, because that is what it means", () => {
    /* The writer says so honestly when the file was saved before the settle
     * window closed. Honest, but no better than an unlabelled old file. */
    const y = shotYield(30.21, -296.46, "live");
    expect(y.source).toBe("delivered");
    expect(y.disturbedAfter).toBe(true);
  });
});

describe("files the latch wrote", () => {
  test("settled is believed", () => {
    const y = shotYield(30.1, 32.3, "settled+3.0s");
    expect(y.g).toBe(32.3);
    expect(y.source).toBe("net");
    expect(y.disturbedAfter).toBe(false);
  });

  test("cup-removed is believed — the value is already the peak", () => {
    /* The writer latched the weight BEFORE the cup left, so this is a good
     * figure even though the words sound alarming. Re-applying the legacy
     * fallback here would second-guess a defence that already ran. */
    const y = shotYield(30.1, 31.2, "cup-removed+1.5s");
    expect(y.g).toBe(31.2);
    expect(y.source).toBe("net");
    expect(y.disturbedAfter).toBe(false);
  });

  test("rising is believed, and reads slightly light on purpose", () => {
    expect(shotYield(30.1, 31.0, "rising+3.0s").g).toBe(31.0);
  });
});

describe("missing figures", () => {
  test("no net falls back to delivered", () => {
    expect(shotYield(30.1, null, null)).toEqual({
      g: 30.1,
      source: "delivered",
      disturbedAfter: false,
    });
  });

  test("no delivered leaves net alone — there is nothing to check it against", () => {
    expect(shotYield(null, 35.0, null).g).toBe(35.0);
  });

  test("neither is null, not zero", () => {
    /* Zero would be a reading. There isn't one. */
    expect(shotYield(null, null, null)).toEqual({
      g: null,
      source: "none",
      disturbedAfter: false,
    });
  });
});
