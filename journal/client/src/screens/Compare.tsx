import { useEffect, useMemo, useState } from "react";
import type { ShotSamples, ShotSummary } from "shared";

import { api } from "../api/client.js";
import { linkProps } from "../router.js";
import { ShotChart, type ChartLayer } from "../components/ShotChart.js";
import { SERIES, SHOT_TOKENS } from "../components/series.js";
import {
  buttonClass,
  Card,
  Chip,
  cx,
  Empty,
  ErrorNote,
  formatWhen,
  Num,
  PageHeader,
  Segmented,
  Spinner,
  Stars,
} from "../components/Common.js";
import * as I from "../components/Icons.js";

type Align = "start" | "first_drop";

/** A shot's colour, from its position in the FULL list.
 *
 * Everything that draws a swatch goes through this — the cards, the chart
 * layers, the table — so hiding a shot cannot make two of them disagree. The
 * index is into `shots`, never into whatever subset is currently on the
 * chart. */
const colourOf = (i: number): string => SHOT_TOKENS[i % SHOT_TOKENS.length]!;

export function Compare({ ids }: { ids: string[] }) {
  const [shots, setShots] = useState<ShotSummary[] | null>(null);
  const [samples, setSamples] = useState<ShotSamples[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [align, setAlign] = useState<Align>("start");
  /* Fewer series than the single-shot view by default. Four shots × five series
   * is twenty traces, and the chart stops being readable long before that. */
  const [visible, setVisible] = useState<string[]>(["pressure", "flow", "weight"]);
  /** Shot ids currently off the chart. Ids rather than indices, so the set
   *  stays meaningful if the response order ever changes. */
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  const toggleShot = (id: string) =>
    setHidden((h) => {
      const next = new Set(h);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  useEffect(() => {
    if (ids.length === 0) return;
    api
      .compare(ids)
      .then((r) => {
        setShots(r.shots);
        setSamples(r.samples);
      })
      .catch((e: Error) => setError(e.message));
  }, [ids.join(",")]);

  const layers = useMemo(
    () => buildLayers(shots ?? [], samples, align, hidden),
    [shots, samples, align, hidden],
  );

  if (ids.length === 0) {
    return (
      <Card>
        <Empty
          action={
            <a {...linkProps("/shots")} className={buttonClass("plain")}>
              Go to shots
            </a>
          }
        >
          Tick two to four shots in the list and press Compare.
        </Empty>
      </Card>
    );
  }
  if (error !== null) return <ErrorNote>{error}</ErrorNote>;
  if (shots === null) return <Spinner />;

  return (
    <div className="flex flex-col gap-5">
      <a {...linkProps("/shots")} className="inline-flex items-center gap-1.5 self-start text-[13px] text-dim hover:text-text">
        <I.ChevronLeft size={14} />
        Shots
      </a>
      <PageHeader title={`Comparing ${shots.length === 2 ? "two" : shots.length === 3 ? "three" : shots.length === 4 ? "four" : shots.length} shots`} />

      <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr))]">
        {shots.map((s, i) => {
          const off = hidden.has(s.id);
          return (
            <div
              key={s.id}
              className={cx(
                "flex flex-col gap-2 rounded-xl border border-line bg-card px-4 py-3.5 shadow-raised transition-opacity",
                off && "opacity-50",
              )}
              style={{ borderTop: `3px solid var(${colourOf(i)})` }}
            >
              <div className="flex items-center gap-2">
                <a {...linkProps(`/shots/${s.id}`)} className="truncate text-sm font-semibold hover:text-accent">
                  {formatWhen(s.pulled_at)}
                </a>
                <Stars n={s.rating} size={11} />
                <button
                  type="button"
                  onClick={() => toggleShot(s.id)}
                  aria-pressed={!off}
                  aria-label={off ? "Show this shot" : "Hide this shot"}
                  title={off ? "Show this shot" : "Hide this shot"}
                  className="ml-auto flex h-7 w-7 items-center justify-center rounded-md text-dim hover:bg-sunken hover:text-text"
                >
                  {/* Kept visible when hidden, just faded: the card is how you
                    * know which one you are turning back on. */}
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
                    <circle cx="12" cy="12" r="3" />
                    {off && <path d="M3 3l18 18" />}
                  </svg>
                </button>
              </div>
              <div className="font-mono text-[13px] text-dim">
                <Num v={s.duration_s} dp={1} unit=" s" /> · <Num v={s.yield_g} dp={1} unit=" g" />
                {s.grind !== null && <> · grind {s.grind}</>}
              </div>
            </div>
          );
        })}
      </div>

      <section aria-label="Overlaid traces" className="rounded-[14px] border border-line bg-card shadow-raised">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3.5">
          {SERIES.map((s) => {
            const on = visible.includes(s.key);
            return (
              <Chip
                key={s.key}
                on={on}
                onClick={() =>
                  setVisible((v) => (on ? v.filter((k) => k !== s.key) : [...v, s.key]))
                }
              >
                {s.label}
              </Chip>
            );
          })}
          <span className="flex-1" />
          <Segmented
            label="Align"
            size="sm"
            value={align}
            onChange={setAlign}
            options={[
              { value: "start", label: "From t = 0" },
              { value: "first_drop", label: "At first drop" },
            ]}
          />
        </div>
        <div className="p-3 sm:p-4">
          <ShotChart layers={layers} visible={visible} height={380} colorBy="shot" />
        </div>
        <p className="border-t border-line px-5 py-3 text-xs leading-relaxed text-dim">
          Colour is the shot; the line style is the channel. Aligning at first drop shifts each
          curve so the moment coffee arrived sits at zero — the fair comparison when the shots ran
          different preinfusions.
        </p>
      </section>

      <section aria-label="Side by side" className="overflow-x-auto rounded-[14px] border border-line bg-card shadow-raised">
        <table className="w-full min-w-[720px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-line">
              <th className="label px-5 py-3 text-left text-[10px] font-normal" />
              {shots.map((s, i) => (
                <th key={s.id} className={cx("px-4 py-3 text-right text-[13px] font-medium", hidden.has(s.id) && "opacity-40")}>
                  <span className="mr-2 inline-block h-[3px] w-2.5 rounded-full align-middle" style={{ background: `var(${colourOf(i)})` }} />
                  {formatWhen(s.pulled_at)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((r) => (
              <tr key={r.label} className="border-b border-line last:border-0">
                <td className="px-5 py-2.5 text-[13px] text-dim">{r.label}</td>
                {shots.map((s) => (
                  /* Dimmed to match the card, so the table and the chart never
                   * disagree about what is currently drawn. */
                  <td key={s.id} className={cx("px-4 py-2.5 text-right font-mono text-[13px]", hidden.has(s.id) && "opacity-40")}>
                    {r.cell(s)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        {shots.map((s, i) => (
          <Card
            key={s.id}
            className={cx(hidden.has(s.id) && "opacity-40")}
            title={
              <span className="flex items-center gap-2">
                <span className="h-[3px] w-3 rounded-full" style={{ background: `var(${colourOf(i)})` }} />
                {formatWhen(s.pulled_at)}
              </span>
            }
          >
            <p className="whitespace-pre-line px-5 py-4 text-sm leading-relaxed">
              {s.notes ?? <span className="italic text-faint">No notes on this one.</span>}
            </p>
          </Card>
        ))}
      </div>
    </div>
  );
}

/** The side-by-side table, one figure per row so the shots line up as columns
 *  — reading across a row is the comparison. */
const ROWS: { label: string; cell: (s: ShotSummary) => React.ReactNode }[] = [
  { label: "Bean", cell: (s) => <span className="font-sans">{s.coffee?.name ?? "—"}</span> },
  { label: "Grind", cell: (s) => s.grind ?? <span className="text-faint">—</span> },
  { label: "Dose", cell: (s) => <Num v={s.dose_g} dp={1} unit=" g" /> },
  {
    label: "Yield",
    cell: (s) => (
      <>
        <Num v={s.yield_g} dp={1} unit=" g" />
        {s.scale_disturbed_after && <span className="text-warn">*</span>}
      </>
    ),
  },
  { label: "Ratio", cell: (s) => (s.ratio === null ? <span className="text-faint">—</span> : `1:${s.ratio.toFixed(1)}`) },
  { label: "Time", cell: (s) => <Num v={s.duration_s} dp={1} unit=" s" /> },
  { label: "First drop", cell: (s) => <Num v={s.first_drop_s} dp={1} unit=" s" /> },
  { label: "Peak pressure", cell: (s) => <Num v={s.peak_bar} dp={1} unit=" bar" /> },
  { label: "Avg extraction", cell: (s) => <Num v={s.avg_extract_bar} dp={1} unit=" bar" /> },
  { label: "Brew temp", cell: (s) => <Num v={s.brew_c_mean} dp={1} unit=" °C" /> },
  { label: "Rating", cell: (s) => <Stars n={s.rating} size={12} /> },
];

/** Just the number.
 *
 * It used to append the grind and the rating, which made every legend entry
 * read `pressure · #1 grind 2.4 4★` — nine of those is a wall. The chip row
 * directly above the plot now carries the grind and the rating against the same
 * colour swatch, so the long form was saying it twice and crowding the one
 * place it has to be short: the hover tag, where this becomes `pressure #1`.
 */
function labelFor(_s: ShotSummary, i: number): string {
  return `#${i + 1}`;
}


/** The chart's layers, from the shots and their samples.
 *
 * Exported and pure so `buildLayers.test.ts` can check the one property that
 * matters and cannot be seen by reading the code: a shot keeps its colour when
 * another is hidden. Everything here used to be inline in the component, where
 * the only way to verify it was to look at a chart.
 */
export function buildLayers(
  shots: readonly ShotSummary[],
  samples: readonly ShotSamples[],
  align: Align,
  hidden: ReadonlySet<string>,
): ChartLayer[] {
  return (
    samples
      .map((s, i) => {
        const shot = shots[i];
        /* Aligning on first drop is the honest comparison when preinfusion
         * differs: two shots that both took 6 s to first drop but ran 4 s and
         * 9 s of preinfusion are not comparable from t=0, and overlaying them
         * that way makes one look slow when it was only started earlier. A shot
         * with no first drop cannot be shifted, so it stays where it is. */
        const offset = align === "first_drop" ? (shot?.first_drop_s ?? 0) : 0;
        return {
          key: `${s.id}:${align}`,
          label: shot === undefined ? "?" : labelFor(shot, i),
          samples: s,
          offset,
          /* Stamped from the index in the FULL list, before anything is
           * dropped. */
          colorToken: colourOf(i),
        };
      })
      /* BUILD EVERY LAYER, THEN FILTER — never filter and then index. Doing it
       * the other way round renumbers the survivors, and since the table colours
       * from the unfiltered list, hiding the first shot would recolour the rest
       * of the chart and nothing else. */
      .filter((l) => !hidden.has(l.samples.id))
  );
}
