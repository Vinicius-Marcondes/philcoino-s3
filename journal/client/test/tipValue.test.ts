/* Three ways a value can be absent, and only two of them are absences.
 *
 * This distinction runs the whole length of the project — the parser refuses to
 * read an empty field as 0, the database keeps the column nullable, `Num`
 * renders an em dash — and the hover tag is the last place it can be thrown
 * away. It is also the place where getting it wrong is least visible: a tooltip
 * reading "0.00 bar" over a shot that had ended looks like a measurement.
 *
 * `undefined` only ever arises once several shots share an axis, which is
 * exactly the case nobody checks by hand.
 */

import { describe, expect, test } from "bun:test";
import { tipValue } from "../src/components/chartTooltip.js";

const bar = { unit: "bar", dp: 2 };
const pct = { unit: "%", dp: 0 };

describe("tipValue", () => {
  test("undefined omits the row — this shot has no sample here", () => {
    /* uPlot.join fills the aligned gaps with undefined, so a 19 s shot reads
     * undefined on a chart whose longest shot ran 29 s. The machine had
     * stopped; there is nothing to report and reporting anything invents it. */
    expect(tipValue(undefined, bar)).toBeNull();
  });

  test("null shows a dash — the sensor was not reporting", () => {
    expect(tipValue(null, bar)).toBe("—");
  });

  test("ZERO IS A READING and prints as one", () => {
    /* The one that matters. 0 bar is what an idle machine measures. If this
     * ever returns null or "—", the tag has started hiding real data. */
    expect(tipValue(0, bar)).toBe("0.00 bar");
    expect(tipValue(0, pct)).toBe("0 %");
  });

  test("negative readings print — early net weight really does go below zero", () => {
    expect(tipValue(-0.03, { unit: "g", dp: 2 })).toBe("-0.03 g");
  });

  test("rounds to the series' own precision", () => {
    expect(tipValue(9.137, bar)).toBe("9.14 bar");
    expect(tipValue(42.6, pct)).toBe("43 %");
    expect(tipValue(92.94, { unit: "°C", dp: 1 })).toBe("92.9 °C");
  });

  test("a unitless series gets no trailing space", () => {
    expect(tipValue(1.5, { unit: "", dp: 1 })).toBe("1.5");
  });

  test("NaN and Infinity read as absent rather than as themselves", () => {
    /* Neither should reach here, but "NaN bar" in a tooltip is worse than a
     * dash and gives no clue where it came from. */
    expect(tipValue(NaN, bar)).toBe("—");
    expect(tipValue(Infinity, bar)).toBe("—");
  });
});
