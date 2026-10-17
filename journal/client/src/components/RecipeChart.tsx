/* The recipe's plan as a graph: target pressure and target pump flow against
 * time, one band per step. The shot graph's palette and axes, so a recipe and
 * the shot it produced read the same way.
 *
 * Rebuilt whole on every change rather than fed through setData — it is a few
 * hundred points drawn when an edit settles, not a 10 Hz stream, and a rebuild
 * is what picks up a new step count, a new x range and a new set of bands.
 *
 * A copy of app/src/components/RecipeChart.tsx, which this project may not
 * import. Same palette tokens, so a recipe draws identically in both. */
import { useEffect, useRef } from "react";
import uPlot from "uplot";
import { previewRecipe, type Recipe, type RecipePreview } from "shared";

import { useResolvedTheme } from "../theme.js";
import { token } from "./series.js";

/** Recipe targets and limits are validated to 10 bar and 15 ml/s. A fixed
 *  axis, as on the shot graph, so two recipes can be compared by eye. */
const FULL_SCALE = 10;

/** Step bands, under the curves. An estimated step is hatched and its width
 *  prefixed with ≈: it ends on grams, bar or pump flow, which the puck decides,
 *  and drawing it like a timed step would promise a shot that never runs. */
function stepBands(preview: RecipePreview) {
  return (u: uPlot) => {
    const { ctx } = u;
    const { top, height } = u.bbox;
    const dim = token("--pc-dim"), line = token("--pc-line"), accent = token("--pc-accent");
    const px = devicePixelRatio;
    ctx.save();
    ctx.beginPath();
    ctx.rect(u.bbox.left, top, u.bbox.width, height);
    ctx.clip();
    ctx.font = `${Math.round(10 * px)}px "JetBrains Mono Variable", ui-monospace, monospace`;
    ctx.textBaseline = "top";
    preview.steps.forEach((s, i) => {
      const x0 = u.valToPos(s.t0, "x", true), x1 = u.valToPos(s.t1, "x", true);
      if (s.estimated) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, top, x1 - x0, height);
        ctx.clip();
        ctx.strokeStyle = line;
        ctx.lineWidth = px;
        for (let d = -height; d < x1 - x0; d += 8 * px) {
          ctx.beginPath();
          ctx.moveTo(x0 + d, top + height);
          ctx.lineTo(x0 + d + height, top);
          ctx.stroke();
        }
        ctx.restore();
      }
      if (i > 0) {
        ctx.strokeStyle = s.extraction ? accent : dim;
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = px;
        ctx.beginPath();
        ctx.moveTo(x0, top);
        ctx.lineTo(x0, top + height);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.fillStyle = s.extraction ? accent : dim;
      ctx.fillText(`${i + 1}. ${s.name}`, x0 + 3 * px, top + 2 * px, Math.max(0, x1 - x0 - 6 * px));
      ctx.fillStyle = dim;
      const width = s.t1 - s.t0;
      ctx.fillText(`${s.estimated ? "≈" : ""}${Math.round(width * 10) / 10} s`, x0 + 3 * px, top + 14 * px,
        Math.max(0, x1 - x0 - 6 * px));
    });
    ctx.restore();
  };
}

export function RecipeChart({ recipe, height = 220 }: { recipe: Recipe; height?: number }) {
  const holder = useRef<HTMLDivElement>(null);
  /* Rebuilt when the theme changes, by hand or by the OS — see ShotChart. */
  const theme = useResolvedTheme();
  const preview = previewRecipe(recipe);

  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const axis = token("--pc-faint"), grid = token("--pc-line");
    const font = '10px "JetBrains Mono Variable", ui-monospace, monospace';
    const pressure = token("--pc-chart-pressure"), flow = token("--pc-chart-pumpflow");
    const chart = new uPlot({
      width: el.clientWidth || 320,
      height,
      scales: { x: { time: false }, y: { range: [0, FULL_SCALE] } },
      axes: [
        { stroke: axis, font, grid: { stroke: grid, width: 1, dash: [2, 4] }, ticks: { show: false }, values: (_u, s) => s.map(v => `${v}s`) },
        { stroke: axis, font, grid: { stroke: grid, width: 1, dash: [2, 4] }, ticks: { show: false } },
      ],
      series: [
        { label: "t" },
        { label: "Pressure bar", stroke: pressure, width: 2, points: { show: false }, spanGaps: false },
        { label: "Pump flow ml/s", stroke: flow, width: 2, points: { show: false }, spanGaps: false },
        { label: "Pressure limit", stroke: pressure, width: 1, dash: [2, 4], points: { show: false }, spanGaps: false },
        { label: "Flow limit", stroke: flow, width: 1, dash: [2, 4], points: { show: false }, spanGaps: false },
      ],
      legend: { show: true, live: false },
      cursor: { show: false },
      padding: [28, 6, 0, 0],
      hooks: { drawClear: [stepBands(preview)] },
    }, [preview.t, preview.pressure, preview.flow, preview.pressureCap, preview.flowCap], el);
    const ro = new ResizeObserver(() => chart.setSize({ width: el.clientWidth || 320, height }));
    ro.observe(el);
    return () => { ro.disconnect(); chart.destroy(); };
    /* `preview` is rebuilt every render; key on the recipe instead, which the
     * editor replaces rather than mutates. */
  }, [recipe, theme, height]);

  return <figure className="space-y-2">
    <div ref={holder} className="w-full" />
    <figcaption className="text-xs text-dim">
      The plan, not a prediction. Hatched steps end on a condition the puck decides, so their width is
      nominal. A measured start is drawn from the previous step’s target.
      <ol className="mt-1 list-decimal pl-5">{preview.steps.map((s, i) =>
        <li key={i}><span className="text-text">{s.name}</span> — until {s.exit}</li>)}</ol>
    </figcaption>
  </figure>;
}
