import { useEffect, useMemo, useState } from "react";
import type { ShotSummary } from "shared";

import { api, type CoffeeWithCount } from "../api/client.js";
import { linkProps, navigate } from "../router.js";
import {
  Button,
  Card,
  cx,
  Empty,
  EndBadge,
  formatDay,
  Link,
  Num,
  Spinner,
  Stars,
} from "../components/Common.js";

export function Shots({ recipeHash = "" }: { recipeHash?: string }) {
  const [shots, setShots] = useState<ShotSummary[] | null>(null);
  const [coffees, setCoffees] = useState<CoffeeWithCount[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [coffee, setCoffee] = useState("");
  const [needsNotes, setNeedsNotes] = useState(false);
  const [q, setQ] = useState("");

  useEffect(() => {
    void api.coffees.list().then((r) => setCoffees(r.coffees));
  }, []);

  useEffect(() => {
    setShots(null);
    void api.shots
      .list({ recipe: recipeHash, coffee, q, unjournaled: needsNotes ? "1" : "", limit: "200" })
      .then((r) => setShots(r.shots));
  }, [coffee, q, needsNotes, recipeHash]);

  /* Grouped by day, which is how anyone thinks about their own shots — "the
   * three I pulled on Sunday", not "rows 41 to 43". */
  const days = useMemo(() => {
    const out: { day: string; shots: ShotSummary[] }[] = [];
    for (const s of shots ?? []) {
      const day = formatDay(s.pulled_at);
      const last = out[out.length - 1];
      if (last !== undefined && last.day === day) last.shots.push(s);
      else out.push({ day, shots: [s] });
    }
    return out;
  }, [shots]);

  const toggle = (id: string) =>
    setPicked((p) =>
      p.includes(id) ? p.filter((x) => x !== id) : p.length >= 4 ? p : [...p, id],
    );

  return (
    <div className="space-y-4">
      {recipeHash && <p className="text-sm text-dim">Showing shots using this recipe. <a {...linkProps("/shots")} className="text-accent">Show all shots</a></p>}
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="search notes"
          className="w-52 rounded-lg border border-line bg-card px-3 py-1.5 text-sm"
        />
        <select
          value={coffee}
          onChange={(e) => setCoffee(e.target.value)}
          className="rounded-lg border border-line bg-card px-2 py-1.5 text-sm"
        >
          <option value="">every bean</option>
          {coffees.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({c.shot_count})
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-sm text-dim">
          <input
            type="checkbox"
            checked={needsNotes}
            onChange={(e) => setNeedsNotes(e.target.checked)}
          />
          needs notes
        </label>

        <div className="ml-auto flex items-center gap-2">
          {picked.length > 0 && (
            <span className="text-xs text-dim">
              {picked.length} selected{picked.length >= 4 && " (max)"}
            </span>
          )}
          <Button
            kind="accent"
            disabled={picked.length < 2}
            onClick={() => navigate(`/compare?ids=${picked.join(",")}`)}
          >
            compare
          </Button>
        </div>
      </div>

      {shots === null ? (
        <Spinner />
      ) : shots.length === 0 ? (
        <Card>
          <Empty>
            No shots match. <Link to="/upload" className="text-accent">Upload some CSVs</Link>.
          </Empty>
        </Card>
      ) : (
        days.map(({ day, shots: rows }) => (
          <Card key={day} title={day} right={<span className="text-xs text-dim">{rows.length}</span>}>
            <ul className="divide-y divide-line">
              {rows.map((s) => (
                <ShotRow
                  key={s.id}
                  shot={s}
                  picked={picked.includes(s.id)}
                  onPick={() => toggle(s.id)}
                />
              ))}
            </ul>
          </Card>
        ))
      )}
    </div>
  );
}

function ShotRow({
  shot,
  picked,
  onPick,
}: {
  shot: ShotSummary;
  picked: boolean;
  onPick: () => void;
}) {
  const time =
    shot.pulled_at === null
      ? "—"
      : new Date(shot.pulled_at).toLocaleTimeString(undefined, {
          hour: "2-digit",
          minute: "2-digit",
        });

  /* THE WHOLE ROW OPENS THE SHOT. It shipped with the duration cell as the only
   * link — a w-16 span reading "18.8s", which looks like data because it is
   * data, and the detail screen was effectively unreachable as a result.
   *
   * An anchor rather than an onClick on the <li>, so cmd-click and "open in new
   * tab" keep working; linkProps() intercepts only a plain left click for
   * exactly that reason. The checkbox stays OUTSIDE it — nesting an input in an
   * anchor is invalid, and clicking it would navigate instead of selecting. */
  return (
    <li
      className={cx(
        "group flex items-center gap-3 px-4 text-sm transition-colors",
        picked ? "bg-accent/5" : "hover:bg-line/40",
      )}
    >
      <input
        type="checkbox"
        checked={picked}
        onChange={onPick}
        onClick={(e) => e.stopPropagation()}
        aria-label="select for compare"
        className="shrink-0"
      />
      <a
        {...linkProps(`/shots/${shot.id}`)}
        className="flex min-w-0 flex-1 items-center gap-3 py-2.5"
      >
        <span className="tnum w-12 shrink-0 text-dim">{time}</span>
        <span className="w-16 shrink-0 tnum">
          <Num v={shot.duration_s} dp={1} unit="s" />
        </span>
        <span className="w-16 shrink-0 tnum">
          <Num v={shot.yield_g} dp={1} unit="g" />
          {shot.scale_disturbed_after && (
            <span className="ml-0.5 text-warn" title="The scale was disturbed after this shot — showing the weight at the cut.">
              *
            </span>
          )}
        </span>
        <span className="w-14 shrink-0 tnum text-dim">
          {shot.ratio === null ? "—" : `1:${shot.ratio.toFixed(1)}`}
        </span>
        <span className="w-14 shrink-0 tnum text-dim">
          <Num v={shot.peak_bar} dp={1} unit=" bar" />
        </span>
        <span className="hidden w-24 shrink-0 sm:block">
          <EndBadge ended={shot.ended} />
        </span>
        <span className="w-20 shrink-0">
          <Stars n={shot.rating} className="text-xs" />
        </span>
        <span className="min-w-0 flex-1 truncate text-dim">
          {shot.notes ?? <span className="italic opacity-60">no notes</span>}
        </span>
        {shot.sim && (
          <span className="shrink-0 rounded bg-warn/10 px-1.5 py-0.5 text-[11px] text-warn">
            sim
          </span>
        )}
        {shot.coffee !== null && (
          <span className="hidden shrink-0 text-xs text-dim md:block">{shot.coffee.name}</span>
        )}
        {/* The affordance the duration cell never gave. */}
        <span className="shrink-0 text-dim opacity-0 transition-opacity group-hover:opacity-100">
          →
        </span>
      </a>
    </li>
  );
}
