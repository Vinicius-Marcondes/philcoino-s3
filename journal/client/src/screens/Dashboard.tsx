import { useEffect, useState } from "react";
import type { DashboardResponse, DialInPoint, Spread } from "shared";

import { api } from "../api/client.js";
import { navigate } from "../router.js";
import { BAR_FULL_SCALE } from "../components/series.js";
import { Sparkline } from "../components/Sparkline.js";
import {
  Card,
  cx,
  Empty,
  EndBadge,
  ErrorNote,
  formatWhen,
  Link,
  Num,
  Spinner,
  Stars,
} from "../components/Common.js";

export function Dashboard() {
  const [d, setD] = useState<DashboardResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.dashboard().then(setD).catch((e: Error) => setError(e.message));
  }, []);

  if (error !== null) return <ErrorNote>{error}</ErrorNote>;
  if (d === null) return <Spinner />;

  if (d.total_shots === 0) {
    return (
      <Card>
        <Empty>
          Nothing here yet.{" "}
          <Link to="/upload" className="text-accent">
            Upload the CSVs
          </Link>{" "}
          your machine saved.
        </Empty>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
        <Count n={d.total_shots} label="shots" />
        <Count n={d.shots_this_week} label="this week" />
        {d.unjournaled > 0 && (
          <button
            onClick={() => navigate("/shots")}
            className="text-left transition-colors hover:text-accent"
          >
            <div className="tnum text-2xl font-semibold text-warn">{d.unjournaled}</div>
            <div className="text-xs uppercase tracking-wider text-dim">need notes →</div>
          </button>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <DialIn d={d} />
        <LastShot d={d} />
      </div>

      <Consistency spreads={d.consistency} />
      <Recent d={d} />
    </div>
  );
}

function Count({ n, label }: { n: number; label: string }) {
  return (
    <div>
      <div className="tnum text-2xl font-semibold">{n}</div>
      <div className="text-xs uppercase tracking-wider text-dim">{label}</div>
    </div>
  );
}

/* ---------------------------------------------------------- the dial-in -- */

function DialIn({ d }: { d: DashboardResponse }) {
  const c = d.current_coffee;
  if (c === null) {
    return (
      <Card title="dialling in" className="lg:col-span-3">
        <div className="px-4 py-6 text-sm text-dim">
          <p>
            No bean attached to any shot yet. Add one on the{" "}
            <Link to="/coffees" className="text-accent">
              coffees
            </Link>{" "}
            page and set it on a few shots — this panel then plots how the grind moved the taste.
          </p>
          <p className="mt-2">
            That is the one thing the machine can never tell you: it knows the pressure exactly,
            and it has never heard of your grinder.
          </p>
        </div>
      </Card>
    );
  }

  return (
    <Card
      title="dialling in"
      className="lg:col-span-3"
      right={
        <span className="text-xs text-dim">
          {d.current_coffee_shots} shot{d.current_coffee_shots === 1 ? "" : "s"}
        </span>
      }
    >
      <div className="px-4 pt-3">
        <div className="text-sm font-medium">
          {c.name}
          {c.roaster !== null && <span className="ml-2 font-normal text-dim">{c.roaster}</span>}
        </div>
        <div className="mt-0.5 text-xs text-dim">
          {[c.origin, c.process, c.roast_date === null ? null : `roasted ${c.roast_date}`]
            .filter((x) => x !== null && x !== "")
            .join(" · ")}
        </div>
      </div>

      <Scatter points={d.dial_in} />

      {d.dial_in_hint !== null && (
        <p className="border-t border-line px-4 py-2.5 text-sm">{d.dial_in_hint}</p>
      )}
    </Card>
  );
}

/** Rating against grind, as a scatter.
 *
 * Inline SVG rather than a chart library: nine points on two axes does not
 * warrant uPlot, and this way the points can be links.
 */
function Scatter({ points }: { points: DialInPoint[] }) {
  const rated = points.filter((p): p is DialInPoint & { rating: number } => p.rating !== null);
  if (rated.length === 0) {
    return (
      <div className="px-4 py-6 text-sm text-dim">
        No rated shots with a grind setting on this bean yet. Fill in the grind and a rating on a
        few and the pattern shows up here.
      </div>
    );
  }

  const W = 520;
  const H = 150;
  const PAD = { l: 26, r: 12, t: 12, b: 24 };

  const grinds = rated.map((p) => p.grind);
  let lo = Math.min(...grinds);
  let hi = Math.max(...grinds);
  /* A single grind value would divide by zero and stack every point on one x.
   * Widen it so the column sits in the middle and the axis still reads. */
  if (hi - lo < 0.001) {
    lo -= 0.5;
    hi += 0.5;
  }
  const pad = (hi - lo) * 0.12;
  lo -= pad;
  hi += pad;

  const x = (g: number) => PAD.l + ((g - lo) / (hi - lo)) * (W - PAD.l - PAD.r);
  const y = (r: number) => PAD.t + ((5 - r) / 4) * (H - PAD.t - PAD.b);

  return (
    <div className="overflow-x-auto px-4 py-3">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ minWidth: 340 }}>
        {[1, 2, 3, 4, 5].map((r) => (
          <g key={r}>
            <line
              x1={PAD.l}
              x2={W - PAD.r}
              y1={y(r)}
              y2={y(r)}
              stroke="var(--pc-line)"
              strokeWidth="1"
            />
            <text x={PAD.l - 6} y={y(r) + 3.5} textAnchor="end" fontSize="10" fill="var(--pc-dim)">
              {r}★
            </text>
          </g>
        ))}
        {[lo + pad, (lo + hi) / 2, hi - pad].map((g, i) => (
          <text
            key={i}
            x={x(g)}
            y={H - 6}
            textAnchor="middle"
            fontSize="10"
            fill="var(--pc-dim)"
          >
            {g.toFixed(2)}
          </text>
        ))}
        <text x={W - PAD.r} y={H - 6} textAnchor="end" fontSize="9" fill="var(--pc-dim)">
          coarser →
        </text>

        {rated.map((p) => (
          <a key={p.id} {...{ href: `/shots/${p.id}` }} onClick={(e) => {
            e.preventDefault();
            navigate(`/shots/${p.id}`);
          }}>
            <circle
              cx={x(p.grind)}
              cy={y(p.rating)}
              r="6"
              fill="var(--pc-accent)"
              fillOpacity={0.25 + (p.rating / 5) * 0.6}
              stroke="var(--pc-accent)"
              strokeWidth="1.5"
              className="cursor-pointer"
            >
              <title>
                {`grind ${p.grind} · ${p.rating}★` +
                  (p.duration_s === null ? "" : ` · ${p.duration_s}s`) +
                  (p.net_g === null ? "" : ` · ${p.net_g}g`)}
              </title>
            </circle>
          </a>
        ))}
      </svg>
    </div>
  );
}

/* -------------------------------------------------------------- the last -- */

function LastShot({ d }: { d: DashboardResponse }) {
  const s = d.last_shot;
  if (s === null) return null;

  return (
    <Card title="last shot" className="lg:col-span-2">
      <div className="px-4 py-3">
        <Link to={`/shots/${s.id}`} className="block">
          <div className="flex items-baseline gap-2">
            <span className="text-sm font-medium">{formatWhen(s.pulled_at)}</span>
            <EndBadge ended={s.ended} />
          </div>
        </Link>

        {d.last_shot_pressure !== null && (
          <div className="my-2 text-accent">
            <Sparkline
              values={d.last_shot_pressure.pressure_bar}
              width={280}
              height={44}
              max={BAR_FULL_SCALE}
              className="w-full"
            />
            <div className="text-[10px] uppercase tracking-wider text-dim">
              pressure · 0–{BAR_FULL_SCALE} bar
            </div>
          </div>
        )}

        <dl className="grid grid-cols-3 gap-2 border-t border-line pt-2 text-sm">
          <Small label="time" v={s.duration_s} dp={1} unit="s" />
          <Small label="yield" v={s.yield_g} dp={1} unit="g" />
          <Small label="peak" v={s.peak_bar} dp={1} unit="bar" />
        </dl>

        <div className="mt-3 border-t border-line pt-2">
          {s.rating === null && s.notes === null ? (
            <Link to={`/shots/${s.id}`} className="text-sm text-accent">
              write this one up →
            </Link>
          ) : (
            <>
              <Stars n={s.rating} className="text-sm" />
              {s.notes !== null && <p className="mt-1 text-sm text-dim">{s.notes}</p>}
            </>
          )}
        </div>
      </div>
    </Card>
  );
}

function Small({
  label,
  v,
  dp,
  unit,
}: {
  label: string;
  v: number | null;
  dp: number;
  unit: string;
}) {
  return (
    <div>
      <dt className="text-[10px] uppercase tracking-wider text-dim">{label}</dt>
      <dd className="tnum font-medium">
        <Num v={v} dp={dp} unit={` ${unit}`} />
      </dd>
    </div>
  );
}

/* ------------------------------------------------------- how consistent -- */

function Consistency({ spreads }: { spreads: Spread[] }) {
  return (
    <Card title="how repeatable, last 20 shots">
      <div className="grid gap-4 px-4 py-3 sm:grid-cols-2 lg:grid-cols-4">
        {spreads.map((s) => (
          <div key={s.label}>
            <div className="text-[11px] uppercase tracking-wider text-dim">{s.label}</div>
            <div className="tnum text-lg font-semibold">
              <Num v={s.mean} dp={1} />
              <span className="ml-1 text-sm font-normal text-dim">
                ± <Num v={s.sd} dp={1} /> {s.unit}
              </span>
            </div>
            <div className="mt-1 text-dim">
              {/* Oldest to newest, so it reads left to right like time. The
                  server returns newest first because every other panel wants
                  that order. */}
              <Sparkline values={[...s.values].reverse()} width={140} height={22} />
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------ the recent -- */

function Recent({ d }: { d: DashboardResponse }) {
  return (
    <Card
      title="recent"
      right={
        <Link to="/shots" className="text-xs text-dim">
          all shots →
        </Link>
      }
    >
      <ul className="divide-y divide-line">
        {d.recent.slice(0, 8).map((s) => (
          <li key={s.id} className="flex items-center gap-3 px-4 py-2 text-sm">
            <Link to={`/shots/${s.id}`} className="w-32 shrink-0 text-dim">
              {formatWhen(s.pulled_at)}
            </Link>
            <span className="w-14 shrink-0 tnum">
              <Num v={s.duration_s} dp={1} unit="s" />
            </span>
            <span className="w-16 shrink-0 tnum">
              <Num v={s.yield_g} dp={1} unit="g" />
            </span>
            <span className="w-20 shrink-0">
              <Stars n={s.rating} className="text-xs" />
            </span>
            <span
              className={cx(
                "min-w-0 flex-1 truncate",
                s.notes === null ? "italic text-dim opacity-60" : "text-dim",
              )}
            >
              {s.notes ?? "no notes"}
            </span>
            <span className="hidden shrink-0 text-xs text-dim sm:block">
              {s.coffee?.name ?? ""}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
