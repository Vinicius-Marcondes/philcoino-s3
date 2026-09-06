/* What every line reads at the moment under the cursor.
 *
 * uPlot's own answer is `legend: { live: true }`, which writes the values into
 * the legend below the plot. That is fine for one series and poor for nine
 * across four shots: the numbers end up furthest from the thing you are
 * pointing at, and you lose your place looking down and back up.
 *
 * So: a tag that follows the cursor, listing every visible series at that time
 * with the one NEAREST THE POINTER emphasised. Showing all of them rather than
 * only the hovered line is deliberate — reading pressure against flow against
 * weight at the same instant is the question a shot graph exists to answer, and
 * one-at-a-time would make you hover three times to ask it. The emphasis is
 * what answers "I am pointing at pressure".
 *
 * Plain DOM and no React, for the same reason ShotChart itself writes straight
 * into the canvas: this fires on every mousemove and must not cost a render.
 */

import type uPlot from "uplot";

export interface TipSeries {
  /** Already assembled — "pressure", or "pressure #2" when comparing. */
  readonly label: string;
  readonly unit: string;
  readonly dp: number;
  /** The resolved stroke, handed over rather than looked up: the plugin names
   *  no colour of its own. */
  readonly colour: string;
  readonly scale: string;
}

/** One value, formatted — or `null` meaning the row does not belong here.
 *
 * THREE CASES, and they are three different things. Verified against uPlot's
 * join implementation rather than assumed, because two of them only arise once
 * several shots share an axis:
 *
 *   undefined  This shot has no sample at this time. `uPlot.join` fills the
 *              aligned gaps with undefined, so a 19 s shot on a chart with a
 *              29 s one reads undefined past its own end. The row is OMITTED:
 *              the shot was over, and printing anything at all would invent a
 *              reading for a machine that had stopped.
 *
 *   null       The sensor was not reporting. Retained through the join
 *              (NULL_RETAIN is the default), drawn as a gap in the line, and
 *              shown here as an em dash.
 *
 *   0          A REAL READING. 0 bar is what an idle machine measures, and the
 *              whole pipeline — parser, database, `Num` — exists to keep it
 *              distinct from the two above. It must print as "0.00 bar".
 *
 * Exported and pure so all three are tested rather than eyeballed on a chart.
 */
export function tipValue(
  v: number | null | undefined,
  spec: Pick<TipSeries, "unit" | "dp">,
): string | null {
  if (v === undefined) return null;
  if (v === null || !Number.isFinite(v)) return "—";
  return `${v.toFixed(spec.dp)}${spec.unit === "" ? "" : ` ${spec.unit}`}`;
}

/** Gap between the pointer and the tag, and the margin it keeps from an edge
 *  before flipping to the other side of the cursor. */
const OFFSET = 14;

export function tooltipPlugin(series: readonly TipSeries[]): uPlot.Plugin {
  let box: HTMLDivElement | null = null;

  return {
    hooks: {
      init: (u: uPlot) => {
        box = document.createElement("div");
        box.className = "pc-tip";
        box.hidden = true;
        u.over.appendChild(box);
      },

      setCursor: (u: uPlot) => {
        if (box === null) return;

        const idx = u.cursor.idx;
        const left = u.cursor.left ?? -1;
        const top = u.cursor.top ?? -1;

        /* uPlot reports the pointer having left the plot as a negative
         * position, and a cursor over empty space as a null index. */
        if (idx === null || idx === undefined || left < 0 || top < 0) {
          box.hidden = true;
          return;
        }

        const xs = u.data[0];
        const t = xs?.[idx];
        if (t === undefined || t === null) {
          box.hidden = true;
          return;
        }

        /* Which line is the pointer actually on? Distance is measured in
         * PIXELS, not in values: the series sit on four different scales, so a
         * comparison in data units would make whichever scale has the largest
         * numbers always win. */
        let nearest = -1;
        let best = Infinity;
        const rows: string[] = [];

        for (let i = 0; i < series.length; i++) {
          const spec = series[i];
          if (spec === undefined) continue;
          /* +1: u.data[0] is the x axis, so series i is data column i + 1. The
           * same positional rule that binds the series options to the data,
           * now binding the labels to both. */
          const v = u.data[i + 1]?.[idx] as number | null | undefined;
          const text = tipValue(v, spec);
          if (text === null) continue;

          if (typeof v === "number" && Number.isFinite(v)) {
            const d = Math.abs(u.valToPos(v, spec.scale) - top);
            if (d < best) {
              best = d;
              nearest = rows.length;
            }
          }
          rows.push(
            `<div class="pc-tip-row" data-i="${rows.length}">` +
              `<span class="pc-tip-dot" style="background:${spec.colour}"></span>` +
              `<span class="pc-tip-name">${escapeHtml(spec.label)}</span>` +
              `<span class="pc-tip-val">${escapeHtml(text)}</span>` +
              `</div>`,
          );
        }

        if (rows.length === 0) {
          box.hidden = true;
          return;
        }

        if (nearest >= 0) {
          rows[nearest] = rows[nearest]!.replace(
            'class="pc-tip-row"',
            'class="pc-tip-row is-near"',
          );
        }

        box.innerHTML =
          `<div class="pc-tip-head">${(t as number).toFixed(2)} s</div>` + rows.join("");
        box.hidden = false;

        /* Flip rather than clip. Measured after the content is written, since
         * the width depends on the longest label currently in it. */
        const w = box.offsetWidth;
        const h = box.offsetHeight;
        const x = left + OFFSET + w > u.over.clientWidth ? left - OFFSET - w : left + OFFSET;
        const y = Math.max(0, Math.min(top + OFFSET, u.over.clientHeight - h));
        box.style.transform = `translate(${Math.max(0, x)}px, ${y}px)`;
      },

      destroy: () => {
        box?.remove();
        box = null;
      },
    },
  };
}

/* Labels come from SERIES and from a shot's position, so neither can currently
 * contain markup. Escaped anyway: this is the only place in the client that
 * writes innerHTML, and the day a label starts carrying a coffee name typed by
 * a person is not the day to remember this was missing. */
function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
}
