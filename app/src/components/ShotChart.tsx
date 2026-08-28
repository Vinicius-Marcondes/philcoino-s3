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
 */

import { useEffect, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";

import type { ShotPhase } from "../api/types";
import { chartSnapshot, SERIES, subscribeChart, useChartPrefs } from "../store/chart";

/** Plot area height. The legend uPlot draws sits below this. */
const PLOT_H = 200;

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
  ctx.font = `${Math.round(10 * devicePixelRatio)}px system-ui, sans-serif`;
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

export function ShotChart() {
  const holder = useRef<HTMLDivElement>(null);
  /* Which series are drawn, read once per construction. */
  const show = useChartPrefs((s) => s.show);
  const [hasData, setHasData] = useState(() => chartSnapshot().x.length > 0);

  /* Rebuilt rather than mutated when the palette changes: it is a rare event,
   * and swapping nine strokes plus both axes in place and forcing a redraw is
   * more code than throwing the instance away. */
  const [theme, setTheme] = useState(0);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setTheme((n) => n + 1);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const el = holder.current;
    if (!el) return;

    const axisStroke = token("--pc-dim");
    const gridStroke = token("--pc-line");

    const chart = new uPlot(
      {
        width: el.clientWidth || 320,
        height: PLOT_H,
        /* Seconds from shot start, not wall-clock. uPlot's time formatting
         * would render these as dates. */
        scales: {
          x: { time: false },
          /* Bar, g/s and ml/s share one axis. They are different units, and
           * that is deliberate: on an espresso shot they land in comparable
           * ranges and reading them against each other is the entire point.
           * It is also what Gaggiuino does. */
          bar: { range: [0, BAR_FULL_SCALE] },
          /* Auto-ranged, unlike the others. A shot moves the boiler by a few
           * degrees; against a fixed 0–140 that is a flat line.
           *
           * Padded ASYMMETRICALLY on purpose, which is not cosmetic. Pressure
           * runs 0–9 of a 0–14 scale, so it lives in the lower two thirds;
           * pushing the temperature band into the top quarter keeps the two
           * apart. Symmetric padding put the setpoint dash exactly on top of
           * the 9 bar target dash — two different reference lines drawn as one,
           * which is worse than either being slightly cramped. */
          c: {
            range: (_u, min, max) =>
              Number.isFinite(min) && Number.isFinite(max) ? [min - 6, max + 1.5] : [88, 96],
          },
          /* A little headroom, so a shot that lands exactly on target does not
           * draw its last few seconds along the top border looking clipped. */
          g: { range: (_u, _min, max) => [0, Number.isFinite(max) ? Math.max(max * 1.08, 1) : 40] },
          pct: { range: [0, 100] },
        },
        axes: [
          {
            stroke: axisStroke,
            grid: { stroke: gridStroke, width: 1 },
            ticks: { stroke: gridStroke },
            values: (_u, splits) => splits.map((s) => `${s}s`),
          },
          {
            scale: "bar",
            side: 3,
            stroke: axisStroke,
            grid: { stroke: gridStroke, width: 1 },
            ticks: { stroke: gridStroke },
          },
          {
            scale: "c",
            side: 1,
            stroke: axisStroke,
            /* One grid is enough; two sets of horizontal lines at different
             * spacings is just noise. */
            grid: { show: false },
            ticks: { stroke: gridStroke },
            values: (_u, splits) => splits.map((s) => `${Math.round(s)}°`),
          },
        ],
        series: [
          { label: "t" },
          ...SERIES.map((spec) => ({
            label: `${spec.label} (${spec.unit})`,
            scale: spec.scale,
            show: show[spec.key],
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
      buildData(),
      el,
    );

    /* Straight into the canvas. No setState, so the shot draws itself without
     * React hearing about it — the empty-state flag below is the one exception
     * and it flips once. */
    let seen = chartSnapshot().x.length > 0;
    const unsubscribe = subscribeChart(() => {
      chart.setData(buildData(), true);
      if (!seen) {
        seen = true;
        setHasData(true);
      }
    });

    const ro = new ResizeObserver(() => {
      chart.setSize({ width: el.clientWidth || 320, height: PLOT_H });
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
     * at no other time. `theme` is the palette flip. */
  }, [show, theme]);

  return (
    <>
      <div ref={holder} className="w-full" />
      {hasData ? null : (
        <span className="text-xs/[17px] text-dim">
          Waiting for a shot. Recording starts when one does and stops when it ends; the finished
          curve stays here until the next one. Nothing is stored — a reload loses it.
        </span>
      )}
    </>
  );
}

/** The buffer, in the shape uPlot wants: x first, then one column per series in
 *  SERIES order — which is also the order they are declared above. */
function buildData(): uPlot.AlignedData {
  const { x, cols } = chartSnapshot();
  return [x, ...SERIES.map((spec) => cols[spec.key])];
}
