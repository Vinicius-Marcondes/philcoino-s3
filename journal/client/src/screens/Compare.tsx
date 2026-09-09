import { useEffect, useMemo, useState } from "react";
import type { ShotSamples, ShotSummary } from "shared";

import { api } from "../api/client.js";
import { ShotChart, type ChartLayer } from "../components/ShotChart.js";
import { SERIES, SHOT_TOKENS } from "../components/series.js";
import {
  Card,
  cx,
  ErrorNote,
  formatWhen,
  Link,
  Num,
  Spinner,
  Stars,
} from "../components/Common.js";

type Align = "start" | "first_drop";

/** A shot's colour, from its position in the FULL list.
 *
 * Everything that draws a swatch goes through this — the chips, the chart
 * layers, the table, the notes cards — so hiding a shot cannot make two of them
 * disagree. The index is into `shots`, never into whatever subset is currently
 * on the chart. */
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
        <div className="p-8 text-center text-sm text-dim">
          Pick two to four shots on the{" "}
          <Link to="/shots" className="text-accent">
            shots
          </Link>{" "}
          page and press compare.
        </div>
      </Card>
    );
  }
  if (error !== null) return <ErrorNote>{error}</ErrorNote>;
  if (shots === null) return <Spinner />;

  return (
    <div className="space-y-4">
      <Card
        title={`${shots.length} shots`}
        right={
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex gap-1">
              {SERIES.map((s) => {
                const on = visible.includes(s.key);
                return (
                  <button
                    key={s.key}
                    onClick={() =>
                      setVisible((v) => (on ? v.filter((k) => k !== s.key) : [...v, s.key]))
                    }
                    className={cx(
                      "rounded px-1.5 py-0.5 text-[11px] transition-colors",
                      on ? "bg-accent/10 text-accent" : "text-dim hover:text-text",
                    )}
                  >
                    {s.label}
                  </button>
                );
              })}
            </div>
            <div className="flex overflow-hidden rounded-lg border border-line text-[11px]">
              {(
                [
                  ["start", "from t=0"],
                  ["first_drop", "at first drop"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => setAlign(k)}
                  className={cx(
                    "px-2 py-1 transition-colors",
                    align === k ? "bg-accent text-white" : "text-dim hover:text-text",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        }
      >
        <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 py-2">
          {shots.map((s, i) => {
            const off = hidden.has(s.id);
            return (
              <button
                key={s.id}
                onClick={() => toggleShot(s.id)}
                title={off ? "show this shot" : "hide this shot"}
                className={cx(
                  "flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs transition-colors",
                  off ? "border-line text-dim" : "border-line bg-card hover:border-dim",
                )}
              >
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{
                    background: `var(${colourOf(i)})`,
                    /* Kept visible when hidden, just faded: the swatch is how
                     * you know which one you are turning back on. */
                    opacity: off ? 0.3 : 1,
                  }}
                />
                <span className={cx(off && "line-through opacity-70")}>
                  #{i + 1} {formatWhen(s.pulled_at)}
                </span>
                {s.grind !== null && <span className="text-dim">grind {s.grind}</span>}
                {s.rating !== null && <span className="text-warn">{s.rating}★</span>}
              </button>
            );
          })}
          {hidden.size > 0 && (
            <button
              onClick={() => setHidden(new Set())}
              className="ml-1 text-xs text-accent hover:underline"
            >
              show all
            </button>
          )}
        </div>

        <div className="p-3">
          <ShotChart layers={layers} visible={visible} height={380} colorBy="shot" />
        </div>
        <p className="border-t border-line px-4 py-2 text-xs text-dim">
          Colour is the shot; the line style is the channel. Aligning at first drop shifts each
          curve so the moment coffee arrived sits at zero — the fair comparison when the shots ran
          different preinfusions.
        </p>
      </Card>

      <Card title="side by side">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-[11px] uppercase tracking-wider text-dim">
                <th className="px-4 py-2 font-medium">shot</th>
                <th className="px-2 py-2 font-medium">bean</th>
                <th className="px-2 py-2 font-medium">grind</th>
                <th className="px-2 py-2 font-medium">dose</th>
                <th className="px-2 py-2 font-medium">yield</th>
                <th className="px-2 py-2 font-medium">ratio</th>
                <th className="px-2 py-2 font-medium">time</th>
                <th className="px-2 py-2 font-medium">1st drop</th>
                <th className="px-2 py-2 font-medium">peak bar</th>
                <th className="px-2 py-2 font-medium">avg bar</th>
                <th className="px-2 py-2 font-medium">brew °C</th>
                <th className="px-2 py-2 font-medium">rating</th>
              </tr>
            </thead>
            <tbody>
              {shots.map((s, i) => (
                <tr
                  key={s.id}
                  /* Dimmed to match the chip, so the table and the chart never
                   * disagree about what is currently drawn. */
                  className={cx(
                    "border-b border-line last:border-0",
                    hidden.has(s.id) && "opacity-40",
                  )}
                >
                  <td className="px-4 py-2">
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ background: `var(${colourOf(i)})` }}
                      />
                      <Link to={`/shots/${s.id}`}>{formatWhen(s.pulled_at)}</Link>
                    </span>
                  </td>
                  <td className="px-2 py-2 text-dim">{s.coffee?.name ?? "—"}</td>
                  <td className="px-2 py-2 tnum">{s.grind ?? "—"}</td>
                  <td className="px-2 py-2 tnum"><Num v={s.dose_g} dp={1} /></td>
                  <td className="px-2 py-2 tnum">
                    <Num v={s.yield_g} dp={1} />
                    {s.scale_disturbed_after && <span className="text-warn">*</span>}
                  </td>
                  <td className="px-2 py-2 tnum text-dim">
                    {s.ratio === null ? "—" : `1:${s.ratio.toFixed(1)}`}
                  </td>
                  <td className="px-2 py-2 tnum"><Num v={s.duration_s} dp={1} /></td>
                  <td className="px-2 py-2 tnum"><Num v={s.first_drop_s} dp={1} /></td>
                  <td className="px-2 py-2 tnum"><Num v={s.peak_bar} dp={1} /></td>
                  <td className="px-2 py-2 tnum"><Num v={s.avg_extract_bar} dp={1} /></td>
                  <td className="px-2 py-2 tnum"><Num v={s.brew_c_mean} dp={1} /></td>
                  <td className="px-2 py-2"><Stars n={s.rating} className="text-xs" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        {shots.map((s, i) => (
          <Card
            key={s.id}
            className={cx(hidden.has(s.id) && "opacity-40")}
            title={
              <span className="flex items-center gap-2">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ background: `var(${colourOf(i)})` }}
                />
                {formatWhen(s.pulled_at)}
              </span>
            }
          >
            <p className="px-4 py-3 text-sm">
              {s.notes ?? <span className="italic text-dim">no notes on this one</span>}
            </p>
          </Card>
        ))}
      </div>
    </div>
  );
}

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
