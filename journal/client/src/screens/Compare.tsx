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

export function Compare({ ids }: { ids: string[] }) {
  const [shots, setShots] = useState<ShotSummary[] | null>(null);
  const [samples, setSamples] = useState<ShotSamples[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [align, setAlign] = useState<Align>("start");
  /* Fewer series than the single-shot view by default. Four shots × five series
   * is twenty traces, and the chart stops being readable long before that. */
  const [visible, setVisible] = useState<string[]>(["pressure", "flow", "weight"]);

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

  const layers = useMemo<ChartLayer[]>(() => {
    if (shots === null) return [];
    return samples.map((s, i) => {
      const shot = shots[i];
      /* Aligning on first drop is the honest comparison when preinfusion
       * differs: two shots that both took 6 s to first drop but ran 4 s and 9 s
       * of preinfusion are not comparable from t=0, and overlaying them that
       * way makes one look slow when it was only started earlier. A shot with
       * no first drop cannot be shifted, so it stays where it is. */
      const offset = align === "first_drop" ? (shot?.first_drop_s ?? 0) : 0;
      return {
        key: `${s.id}:${align}`,
        label: shot === undefined ? "?" : labelFor(shot, i),
        samples: s,
        offset,
      };
    });
  }, [shots, samples, align]);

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
                <tr key={s.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-2">
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ background: `var(${SHOT_TOKENS[i % SHOT_TOKENS.length]})` }}
                      />
                      <Link to={`/shots/${s.id}`}>{formatWhen(s.pulled_at)}</Link>
                    </span>
                  </td>
                  <td className="px-2 py-2 text-dim">{s.coffee?.name ?? "—"}</td>
                  <td className="px-2 py-2 tnum">{s.grind ?? "—"}</td>
                  <td className="px-2 py-2 tnum"><Num v={s.dose_g} dp={1} /></td>
                  <td className="px-2 py-2 tnum"><Num v={s.net_g} dp={1} /></td>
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
            title={
              <span className="flex items-center gap-2">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ background: `var(${SHOT_TOKENS[i % SHOT_TOKENS.length]})` }}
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

function labelFor(s: ShotSummary, i: number): string {
  const bits = [`#${i + 1}`];
  if (s.grind !== null) bits.push(`grind ${s.grind}`);
  if (s.rating !== null) bits.push(`${s.rating}★`);
  return bits.join(" ");
}
