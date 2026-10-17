/* The shot graph.
 *
 * Draws straight into uPlot's canvas from the buffer in store/chart.ts, without
 * going through React at all: the component renders one empty div, and every
 * sample after that is a setData() call on the instance. A running shot
 * therefore costs ZERO React renders, on the one screen that already re-renders
 * at 10 Hz for everything else. That is LiveWeight in screens/Scale.tsx taken
 * to its conclusion.
 *
 * The only re-renders here are the two things that genuinely change the
 * component: the first sample of a shot arriving, and the OS appearance
 * flipping.
 *
 * It is mounted ONLY inside the expanded overlay on Live. Live itself draws no
 * chart — see the comment on the button there. That costs nothing, because the
 * buffer this reads from lives in module scope and records regardless of what
 * is mounted.
 */

import { useEffect, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";

import type { ShotPhase } from "../api/types";
import { useResolvedTheme } from "../theme";
import {
  chartSnapshot,
  SERIES,
  subscribeChart,
  useChartPrefs,
  type SeriesKey,
  type SeriesSpec,
} from "../store/chart";

/** The transducer's full scale, matching Live's pressure bar. Fixed rather than
 *  fitted to the data for the same reason that one is: a scale that resizes
 *  itself between shots makes two shots impossible to compare, and the whole
 *  point of the graph is comparing them. */
const BAR_FULL_SCALE = 14;

/** Reads one of the chart palette tokens. The ONE place this app reads a colour
 *  in JavaScript, and only because a canvas cannot be given a class — see the
 *  note above the tokens in index.css. */
const token = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Short names for the phase bands. Long enough to recognise, short enough to
 *  sit inside a two-second soak on a phone. */
const PHASE_LABEL: Record<ShotPhase, string> = {
  idle: "",
  preinfusion: "pre",
  soak: "soak",
  extracting: "extract",
  done: "",
};

/** The temperature scale's range, computed from the TEMPERATURE rather than
 *  from everything sharing that axis.
 *
 * uPlot hands a range callback the min and max across every series on the
 * scale, which includes the setpoint — and a setpoint the boiler is nowhere
 * near drags the axis open until the actual curve is a flat line at the bottom.
 * A cold machine reading 45 °C against a 93 °C target stretched it to 40–95 and
 * squashed every other trace into the lower half.
 *
 * So the range follows the curve, and the setpoint clips out of the plot when
 * it is far away. That loses a reference you cannot act on at 45 °C anyway, and
 * keeps the one you can read. Through an actual shot the two are within a few
 * degrees and both are on screen, which is the case that matters.
 *
 * Falls back to the setpoint when the temperature is switched OFF — the buffer
 * holds every series whether or not it is drawn, so ranging on a hidden series
 * would leave a visible one dangling off-scale.
 */
const tempRange = (visible: Set<SeriesKey>) => (): [number, number] => {
  const { cols } = chartSnapshot();
  const src = visible.has("temp") ? cols.temp : visible.has("setpoint") ? cols.setpoint : [];

  let lo = Infinity;
  let hi = -Infinity;
  for (const v of src) {
    if (v === null || !Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (lo > hi) return [88, 96];

  /* Asymmetric on purpose, and not cosmetic. Pressure runs 0–9 of a 0–14 axis,
   * so it lives in the lower two thirds; holding the temperature band in the
   * top quarter keeps them apart. Symmetric padding once put the 93 °C setpoint
   * dash exactly on top of the 9 bar target dash — two different reference
   * lines drawn as one. */
  return [lo - 6, hi + 1.5];
};

/** Rules off the phase transitions and names each band.
 *
 * The soak is why this is worth the code: the pump is off and the pressure is
 * falling on purpose, so without a label that stretch of the graph reads as a
 * machine that stopped working — the same confusion PHASE_TEXT on Live exists
 * to clear up.
 */
function phaseBands(u: uPlot) {
  const { phases, x } = chartSnapshot();
  if (x.length === 0) return;

  const { ctx } = u;
  const { left, top, width, height } = u.bbox;
  const dim = token("--pc-dim");

  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, width, height);
  ctx.clip();
  ctx.font = `${Math.round(10 * devicePixelRatio)}px "JetBrains Mono", ui-monospace, monospace`;
  ctx.textBaseline = "top";

  for (let i = 0; i < x.length; i++) {
    const phase = phases[i];
    if (phase === undefined) continue;
    /* A band starts at the first sample and at every change after it. */
    if (i > 0 && phases[i - 1] === phase) continue;
    if (!PHASE_LABEL[phase]) continue;

    const px = u.valToPos(x[i] ?? 0, "x", true);
    if (i > 0) {
      /* Dashed, so a phase boundary is not mistaken for one of the regular
       * vertical gridlines it would otherwise be identical to. */
      ctx.strokeStyle = dim;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, top);
      ctx.lineTo(px, top + height);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.fillStyle = dim;
    ctx.fillText(PHASE_LABEL[phase], px + 3 * devicePixelRatio, top + 2 * devicePixelRatio);
  }

  ctx.restore();
}

export function ShotChart({
  height,
  waitingHint = true,
}: {
  /** Required, and no default: the expanded overlay is the only caller and it
   *  always measures its own content area. A fallback here would be a number
   *  nothing ever asks for. */
  height: number;
  /** The "waiting for a shot" line under an empty plot. Kept in portrait and
   *  suppressed in the side-by-side layout, where the control column says the
   *  same thing and there is no spare height to give it — that paragraph
   *  wrapping to two lines was enough to push the plot past its box and clip
   *  the bottom axis. */
  waitingHint?: boolean;
}) {
  const holder = useRef<HTMLDivElement>(null);
  /* Which series are drawn, read once per construction. */
  const show = useChartPrefs((s) => s.show);
  const [hasData, setHasData] = useState(() => chartSnapshot().x.length > 0);

  /* Rebuilt rather than mutated when the palette changes: it is a rare event,
   * and swapping nine strokes plus both axes in place and forcing a redraw is
   * more code than throwing the instance away. Keyed on the theme ON SCREEN —
   * picked in Settings or inherited from the OS — not on the OS query alone,
   * which would leave the old palette up after a switch by hand. */
  const theme = useResolvedTheme();

  /* Only the switched-on series reach uPlot at all, rather than being handed
   * over with `show: false`. uPlot renders a hidden series as a greyed legend
   * entry, and on a phone the key wraps by width — so two switched-off series
   * were costing a whole row of a legend that was already taller than the plot.
   *
   * The RECORDER still captures everything regardless; that invariant is the
   * reason the per-series switches are safe to flip mid-shot. The filtering is
   * a drawing decision, made here at construction. */
  const visible = SERIES.filter((spec) => show[spec.key]);
  const visibleKeys = new Set(visible.map((spec) => spec.key));

  useEffect(() => {
    const el = holder.current;
    if (!el || visible.length === 0) return;

    const axisStroke = token("--pc-faint");
    const gridStroke = token("--pc-line");
    /* The figures on the axes in the same mono as every other figure on the
     * panel. A canvas cannot inherit a font, so it is named — never a colour. */
    const font = '10px "JetBrains Mono", ui-monospace, monospace';

    const chart = new uPlot(
      {
        width: el.clientWidth || 320,
        height,
        /* Seconds from shot start, not wall-clock. uPlot's time formatting
         * would render these as dates. */
        scales: {
          x: { time: false },
          /* Bar, g/s and ml/s share one axis. They are different units, and
           * that is deliberate: on an espresso shot they land in comparable
           * ranges and reading them against each other is the entire point.
           * It is also what Gaggiuino does. */
          bar: { range: [0, BAR_FULL_SCALE] },
          /* Auto-ranged, unlike the others — a shot moves the boiler by a few
           * degrees and against a fixed 0–140 that is a flat line — but ranged
           * off the buffer rather than off the scale. See tempRange. */
          c: { range: tempRange(visibleKeys) },
          /* A little headroom, so a shot that lands exactly on target does not
           * draw its last few seconds along the top border looking clipped. */
          g: { range: (_u, _min, max) => [0, Number.isFinite(max) ? Math.max(max * 1.08, 1) : 40] },
          pct: { range: [0, 100] },
        },
        axes: [
          {
            stroke: axisStroke,
            font,
            grid: { stroke: gridStroke, width: 1, dash: [2, 4] },
            ticks: { show: false },
            values: (_u, splits) => splits.map((s) => `${s}s`),
          },
          {
            scale: "bar",
            side: 3,
            stroke: axisStroke,
            font,
            grid: { stroke: gridStroke, width: 1, dash: [2, 4] },
            ticks: { show: false },
          },
          {
            scale: "c",
            side: 1,
            stroke: axisStroke,
            font,
            /* One grid is enough; two sets of horizontal lines at different
             * spacings is just noise. */
            grid: { show: false },
            ticks: { show: false },
            /* Decimals keyed to the tick spacing uPlot actually chose. Rounding
             * to whole degrees looked fine at 200 px and fell apart in the
             * expanded view, where a 7 °C range over 660 px earns fourteen
             * ticks and half of them printed as duplicates — "52° 52° 51° 51°".
             * A repeated label reads as a rendering fault, which is worse than
             * a decimal point. */
            values: (_u, splits, _i, _space, incr) =>
              splits.map((s) => `${incr < 1 ? s.toFixed(1) : Math.round(s)}°`),
          },
        ],
        series: [
          { label: "t" },
          ...visible.map((spec) => ({
            /* No parentheses around the unit: nine of "pump flow (ml/s)" wrapped
             * the key to five rows on a phone. */
            label: `${spec.label} ${spec.unit}`,
            scale: spec.scale,
            stroke: token(spec.token),
            width: spec.dashed ? 1 : 1.5,
            dash: spec.dashed ? [4, 4] : undefined,
            points: { show: false },
            /* A null is a sensor that is not reporting, or a phase with no
             * target. Bridging it would invent a reading. */
            spanGaps: false,
          })),
        ],
        /* No live values: the numeric cards directly above this one already
         * carry them, hover does not exist on a kitchen touch panel, and a
         * static key is what screenshots correctly. */
        legend: { show: true, live: false },
        cursor: { show: true, y: false },
        padding: [10, 6, 0, 0],
        /* drawClear, not draw: it fires after the canvas is cleared and
         * before the grid and series go down, so the bands sit UNDER the
         * curves instead of over them. */
        hooks: { drawClear: [phaseBands] },
      },
      buildData(visible),
      el,
    );

    /* Straight into the canvas. No setState, so the shot draws itself without
     * React hearing about it — the empty-state flag below is the one exception
     * and it flips once. */
    let seen = chartSnapshot().x.length > 0;
    const unsubscribe = subscribeChart(() => {
      chart.setData(buildData(visible), true);
      if (!seen) {
        seen = true;
        setHasData(true);
      }
    });

    const ro = new ResizeObserver(() => {
      chart.setSize({ width: el.clientWidth || 320, height });
    });
    ro.observe(el);

    return () => {
      unsubscribe();
      ro.disconnect();
      /* StrictMode double-invokes this in development — main.tsx keeps it on
       * deliberately — so without the destroy you get two charts stacked. */
      chart.destroy();
    };
    /* `show` is a new object only when a switch is flipped — setEnabled leaves
     * its reference alone — so this rebuilds when the visible set changes and
     * at no other time. `theme` is the palette flip, `height` the expand. */
  }, [show, theme, height]);

  return (
    <>
      <div ref={holder} className="w-full" />
      {visible.length === 0 ? (
        <span className="text-xs/[18px] text-dim">
          Every series is switched off. Turn one back on under Settings → Shot graph.
        </span>
      ) : hasData || !waitingHint ? null : (
        <span className="text-xs/[18px] text-dim">
          Waiting for a shot. Recording starts when one does and stops when it ends. Nothing is
          stored: the curve lasts until the next shot, and a reload loses it — save it as CSV
          first.
        </span>
      )}
    </>
  );
}

/** The buffer, in the shape uPlot wants: x first, then one column per DRAWN
 *  series, in the same order the series options are built.
 *
 *  uPlot matches data columns to series positionally, so this list and the one
 *  passed to `series` must be the identical filtered array — hand it a different
 *  subset and every trace silently takes another's colour and scale. */
function buildData(visible: readonly SeriesSpec[]): uPlot.AlignedData {
  const { x, cols } = chartSnapshot();
  return [x, ...visible.map((spec) => cols[spec.key])];
}
