/* A shape, not a chart.
 *
 * Inline SVG rather than uPlot: a list of two hundred rows would otherwise mean
 * two hundred canvases, each with its own ResizeObserver. This draws one path
 * and reads no colour — `currentColor` inherits from the row, so the palette
 * rule holds without getComputedStyle.
 */

interface Props {
  values: (number | null)[];
  width?: number;
  height?: number;
  /** Fixed, so two sparklines are comparable at a glance. Pressure is drawn
   *  against 0–14 for the same reason the real chart is. */
  max?: number;
  className?: string;
}

export function Sparkline({ values, width = 72, height = 20, max, className }: Props) {
  const real = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (real.length < 2) return <span className="inline-block" style={{ width, height }} />;

  const top = max ?? Math.max(...real, 1);
  const n = values.length;

  /* Nulls break the path rather than dropping it to the baseline — the same
   * distinction the full chart draws, at 20 px. */
  let d = "";
  let pen = false;
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      pen = false;
      return;
    }
    const x = (i / (n - 1)) * width;
    const y = height - Math.min(v / top, 1) * height;
    d += `${pen ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)} `;
    pen = true;
  });

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={className}
      aria-hidden="true"
    >
      <path
        d={d.trim()}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}
