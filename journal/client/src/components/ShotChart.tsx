/* One or more shots on one set of axes.
 *
 * Ported from the compare work that was rolled back out of app/ (stash@{0}),
 * widened from two layers to four, and moved somewhere it cannot cost the
 * machine a reload. Everything below that is stated as a rule was learned
 * there or in app/, and the comments say which.
 *
 * TWO TRAPS, both of which bit that work and will bite again:
 *
 *   1. uPlot matches data columns to series POSITIONALLY. The series array and
 *      the data array must be built from the same list, in the same order, in
 *      the same pass — or every trace silently takes another's colour and
 *      scale, which is a wrong chart that looks entirely plausible.
 *
 *   2. An array literal in JSX is a new identity every render. `layers` is a
 *      rebuild key here, so a caller that inlines it destroys and reconstructs
 *      the chart on every parent render. Callers memoise.
 */

import { useEffect, useRef, useState } from "react";
import uPlot from "uplot";
import type { ShotSamples } from "shared";

import { useResolvedTheme } from "../theme.js";
import { tooltipPlugin, type TipSeries } from "./chartTooltip.js";

import {
  BAR_FULL_SCALE,
  SERIES,
  TEMP_PAD_ABOVE,
  TEMP_PAD_BELOW,
  token,
  type SeriesSpec,
} from "./series.js";

export interface ChartLayer {
  /** Stable identity. Changing it rebuilds the chart, so it must not be
   *  regenerated per render — include anything that genuinely changes the
   *  shape of the plot (the shot id, the alignment) and nothing else. */
  key: string;
  label: string;
  samples: ShotSamples;
  /** Seconds to subtract from t_s. Non-zero only when aligning on first drop. */
  offset: number;
  /** CSS custom property naming this shot's colour, used when colorBy is
   *  "shot". CARRIED RATHER THAN DERIVED FROM POSITION, and that is the whole
   *  point: the caller hides shots by filtering this array, so an index into
   *  SHOT_TOKENS here would shift every later shot's colour the moment one was
   *  hidden — in the chart only, while the caller's own swatches, built from
   *  the unfiltered list, stayed put. Two views of the same four shots
   *  disagreeing about which is which, silently. */
  colorToken: string;
}

export type ColorBy = "series" | "shot";

interface Props {
  layers: readonly ChartLayer[];
  /** Series keys to draw. Switched-off series are NOT handed to uPlot with
   *  `show: false` — that renders as a greyed legend row, and app/ measured
   *  nine of those taking more vertical space than the plot. */
  visible: readonly string[];
  height: number;
  colorBy: ColorBy;
}

interface Trace {
  spec: SeriesSpec;
  layer: ChartLayer;
}

/** The one list. Both the series options and the data columns are built from
 *  it, which is what keeps trap 1 above from happening. */
function traces(layers: readonly ChartLayer[], visible: readonly string[]): Trace[] {
  const specs = SERIES.filter((s) => visible.includes(s.key));
  return layers.flatMap((layer) => specs.map((spec) => ({ spec, layer })));
}

function columnFor(t: Trace): (number | null)[] {
  const raw = t.layer.samples.columns[t.spec.column] ?? [];
  const from = t.spec.from;
  if (from === undefined) return raw;
  /* A null stays null through the transform. `from` answers what a REAL reading
   * draws as; handing it a missing one would put it in the position of
   * inventing something. */
  return raw.map((v) => (v === null ? null : from(v)));
}

function buildData(list: Trace[], layers: readonly ChartLayer[]): uPlot.AlignedData {
  if (layers.length === 0) return [[]];

  const first = layers[0]!;
  if (layers.length === 1) {
    /* Single layer: no join, no allocation beyond the columns themselves. */
    const x = first.samples.t_s.map((t) => t - first.offset);
    return [x, ...list.map(columnFor)] as uPlot.AlignedData;
  }

  /* Several shots do not share an x axis — different lengths, and different
   * offsets once aligned on first drop. uPlot.join outer-joins them onto one
   * union x, filling the gaps with undefined. That is deliberately NOT null:
   * uPlot draws a null as a break in the line, which is what a non-reporting
   * sensor means, while undefined means "this series has no sample here" and is
   * interpolated over. Confusing the two makes a shorter shot look like a
   * broken sensor. */
  const tables = layers.map((layer) => {
    const mine = list.filter((t) => t.layer === layer);
    return [layer.samples.t_s.map((t) => t - layer.offset), ...mine.map(columnFor)] as uPlot.AlignedData;
  });
  return uPlot.join(tables as uPlot.AlignedData[]);
}

/* The stroke for one trace. Compare colours by SHOT and distinguishes the
 * channel by dash, because on that screen the shot is what needs telling apart;
 * a single shot colours by series, as the machine's chart does. */
function strokeFor(t: Trace, colorBy: ColorBy): string {
  return colorBy === "shot" ? token(t.layer.colorToken) : token(t.spec.token);
}

function labelFor(t: Trace, multi: boolean): string {
  return multi ? `${t.spec.label} ${t.layer.label}` : t.spec.label;
}

export function ShotChart({ layers, visible, height, colorBy }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<uPlot | null>(null);
  const [width, setWidth] = useState(0);
  /* The theme on screen, chosen or inherited from the OS. uPlot reads its
   * colours once at construction, so the instance is rebuilt rather than
   * mutated when it changes — the same approach app/src/components/ShotChart.tsx
   * takes for the OS alone. */
  const theme = useResolvedTheme();

  useEffect(() => {
    const el = box.current;
    if (el === null) return;
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.floor(entry?.contentRect.width ?? 0);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const layerKeys = layers.map((l) => l.key).join("|");
  const visibleKey = visible.join("|");

  useEffect(() => {
    const el = box.current;
    if (el === null || width === 0 || layers.length === 0) return;

    const list = traces(layers, visible);
    const data = buildData(list, layers);
    const multi = layers.length > 1;

    /* The uPlot series and the tooltip's labels are built FROM THE SAME LIST,
     * IN THE SAME PASS. uPlot already matches series to data columns
     * positionally; the tooltip now matches labels to series positionally too,
     * so that is two things depending on one order. Producing them together is
     * what keeps them from drifting — derived separately, a filter added to one
     * and not the other would put every value under the wrong name, and it
     * would look entirely plausible. */
    const seriesOptions = (t: Trace): uPlot.Series => ({
      label: labelFor(t, multi),
      scale: t.spec.scale,
      stroke: strokeFor(t, colorBy),
      width: t.spec.dash === undefined ? 1.5 : 1,
      dash: t.spec.dash === undefined ? undefined : [...t.spec.dash],
      /* A null is a gap, not a fall to zero. An idle machine also reads 0 bar
       * and the two must not look the same. */
      spanGaps: false,
      points: { show: false },
    });

    const tipSeries = (t: Trace): TipSeries => ({
      label: labelFor(t, multi),
      unit: t.spec.unit,
      dp: t.spec.dp,
      colour: strokeFor(t, colorBy),
      scale: t.spec.scale,
    });

    const axisColor = token("--pc-faint");
    const gridColor = token("--pc-line");
    /* The figures on the axes are set in the same mono as every other figure
     * on the page. A canvas cannot inherit a font, so it is named here — the
     * family only, never a colour. */
    const font = '10px "JetBrains Mono Variable", ui-monospace, monospace';

    const axis = {
      stroke: axisColor,
      grid: { stroke: gridColor, width: 1, dash: [2, 4] },
      ticks: { show: false },
      font,
    };

    const opts: uPlot.Options = {
      width,
      height,
      /* Off: several shots on one chart is exactly when a shared cursor across
       * traces of different lengths reads as noise. */
      cursor: { show: true, y: false },
      /* One shot: the chip row above the chart is the legend, and uPlot's
       * would say it twice. Several: uPlot's rows are the only place the line
       * style is keyed against the series name, so they stay. */
      legend: { show: colorBy === "shot", live: false },
      scales: {
        x: { time: false },
        /* FIXED. A scale that resizes itself between shots makes two shots
         * impossible to compare, which on this page is the entire feature. */
        bar: { range: [0, BAR_FULL_SCALE] },
        c: {
          /* Ranged on the brew temperature alone, not on everything sharing the
           * axis. Handed the min and max across every series on the scale, a
           * setpoint the boiler is nowhere near drags the axis open until the
           * real curve is a flat line at the bottom — app/ measured a machine
           * warming up at 45 °C against a 93 °C target stretching it to 40–95.
           * The padding is asymmetric so the temperature band sits in the top
           * quarter, clear of the pressure trace below it. */
          range: (_u, lo, hi) => [lo - TEMP_PAD_BELOW, hi + TEMP_PAD_ABOVE],
        },
        g: { range: (_u, _lo, hi) => [0, Math.max(hi * 1.08, 1)] },
        pct: { range: [0, 100] },
      },
      axes: [
        { ...axis, label: "seconds", labelSize: 20, labelFont: font },
        { ...axis, scale: "bar", side: 3 },
        { ...axis, scale: "c", side: 1, grid: { show: false } },
      ],
      series: [{ label: "t" }, ...list.map(seriesOptions)],
      plugins: [tooltipPlugin(list.map(tipSeries))],
    };

    const u = new uPlot(opts, data, el);
    chart.current = u;
    return () => {
      u.destroy();
      chart.current = null;
    };
    /* layerKeys and visibleKey stand in for the arrays, whose identity churns.
     * eslint-disable is not needed because they ARE the deps that matter. */
  }, [width, height, layerKeys, visibleKey, colorBy, theme, layers, visible]);

  return (
    <div ref={box} className="w-full" style={{ minHeight: height }}>
      {layers.length === 0 && (
        <div
          className="flex items-center justify-center text-sm text-dim"
          style={{ height }}
        >
          nothing selected
        </div>
      )}
    </div>
  );
}
