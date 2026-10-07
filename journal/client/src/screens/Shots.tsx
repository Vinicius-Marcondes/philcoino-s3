import { useEffect, useMemo, useRef, useState } from "react";
import type { ShotSummary } from "shared";

import { api, type CoffeeWithCount } from "../api/client.js";
import { linkProps, navigate } from "../router.js";
import { SHOT_TOKENS } from "../components/series.js";
import {
  buttonClass,
  Card,
  cx,
  Empty,
  EndBadge,
  formatDay,
  formatTime,
  Num,
  PageHeader,
  SearchInput,
  Segmented,
  Select,
  Skeleton,
  Stars,
  Tag,
} from "../components/Common.js";
import * as I from "../components/Icons.js";

type Show = "all" | "unjournaled" | "rated";

/** The most shots compare draws at once. Four shots × five series is twenty
 *  traces, and the chart stops being readable long before that. */
const MAX_PICK = 4;

/* The data columns only. The checkbox is NOT a track here: in a row it has to
 * sit outside the anchor (an input inside an <a> is invalid, and clicking it
 * would navigate), so header and row are both "checkbox slot, then this grid",
 * built the same way. This once carried the checkbox as a tenth track, which
 * the header filled with a blank cell and the row's anchor did not — every
 * value slid one column left of its heading and the time ran into the
 * duration. */
const CELLS =
  "grid grid-cols-[56px_64px_72px_56px_52px_112px_84px_minmax(0,1fr)_120px] items-center gap-3";

/** Shared by the header and every row so the two cannot drift apart. */
const ROW = "flex items-center pl-5";
const CHECK_SLOT = "h-4 w-4 shrink-0";
const GRID = "min-w-0 flex-1 pl-3 pr-5";

export function Shots({
  recipeHash = "",
  initialFilter = "all",
  initialCoffee = "",
}: {
  recipeHash?: string;
  initialFilter?: Show;
  initialCoffee?: string;
}) {
  const [shots, setShots] = useState<ShotSummary[] | null>(null);
  const [coffees, setCoffees] = useState<CoffeeWithCount[]>([]);
  const [recipeName, setRecipeName] = useState<string | null>(null);
  const [picked, setPicked] = useState<ShotSummary[]>([]);
  const [coffee, setCoffee] = useState(initialCoffee);
  const [show, setShow] = useState<Show>(initialFilter);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void api.coffees.list().then((r) => setCoffees(r.coffees));
  }, []);

  /* The filter chip names the recipe rather than showing its hash. */
  useEffect(() => {
    if (recipeHash === "") return setRecipeName(null);
    void api.recipes
      .list()
      .then((r) =>
        setRecipeName(r.recipes.find((e) => e.content_hash === recipeHash)?.recipe.name ?? "a recipe"),
      );
  }, [recipeHash]);

  /* A pause before searching, so typing "chocolate" is one request and not
   * nine, and the list does not flash empty between keystrokes. */
  useEffect(() => {
    const t = setTimeout(() => setQuery(q), 220);
    return () => clearTimeout(t);
  }, [q]);

  /* "/" focuses the search, the convention every list on the web has taught. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || isTyping(e.target)) return;
      e.preventDefault();
      search.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    setShots(null);
    void api.shots
      .list({
        recipe: recipeHash,
        coffee,
        q: query,
        unjournaled: show === "unjournaled" ? "1" : "",
        limit: "200",
      })
      .then((r) => setShots(r.shots));
  }, [coffee, query, show, recipeHash]);

  /* "Rated" is filtered here rather than by the server, which has no such
   * parameter: it is a view of the same two hundred rows, not a new query. */
  const visible = useMemo(
    () => (shots === null ? null : show === "rated" ? shots.filter((s) => s.rating !== null) : shots),
    [shots, show],
  );

  /* Grouped by day, which is how anyone thinks about their own shots — "the
   * three I pulled on Sunday", not "rows 41 to 43". */
  const days = useMemo(() => {
    const out: { day: string; shots: ShotSummary[] }[] = [];
    for (const s of visible ?? []) {
      const day = formatDay(s.pulled_at);
      const last = out[out.length - 1];
      if (last !== undefined && last.day === day) last.shots.push(s);
      else out.push({ day, shots: [s] });
    }
    return out;
  }, [visible]);

  /* Picked shots are kept whole, not as ids, so the tray can name them after
   * a filter change has taken them off the screen. */
  const toggle = (s: ShotSummary) =>
    setPicked((p) =>
      p.some((x) => x.id === s.id)
        ? p.filter((x) => x.id !== s.id)
        : p.length >= MAX_PICK
          ? p
          : [...p, s],
    );

  return (
    <div className="flex flex-col gap-5 pb-24">
      <PageHeader title="Shots" count={shots === null ? undefined : (visible?.length ?? 0)} />

      <div className="sticky top-[57px] z-10 -mx-1 flex flex-wrap items-center gap-2.5 rounded-[14px] border border-line bg-card/95 p-2.5 shadow-raised backdrop-blur md:top-[69px]">
        <SearchInput value={q} onChange={setQ} placeholder="Search notes" shortcut="/" inputRef={search} />
        <Select
          aria-label="Bean"
          value={coffee}
          onChange={(e) => setCoffee(e.target.value)}
          className="w-auto min-w-40"
        >
          <option value="">Every bean</option>
          {coffees.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({c.shot_count})
            </option>
          ))}
        </Select>
        <Segmented
          label="Show"
          value={show}
          onChange={setShow}
          options={[
            { value: "all", label: "All" },
            { value: "unjournaled", label: "Needs notes" },
            { value: "rated", label: "Rated" },
          ]}
        />
        {recipeHash !== "" && (
          <span className="inline-flex h-[30px] items-center gap-1.5 rounded-full border border-line-strong pl-3 pr-1.5 text-xs">
            Recipe · {recipeName ?? "…"}
            <a
              {...linkProps("/shots")}
              aria-label="Remove recipe filter"
              className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-sunken text-dim hover:text-text"
            >
              <I.Close size={10} />
            </a>
          </span>
        )}
      </div>

      {visible === null ? (
        <Card>
          <Skeleton rows={6} />
        </Card>
      ) : visible.length === 0 ? (
        <Card>
          <Empty
            action={
              <a {...linkProps("/upload")} className={buttonClass("plain")}>
                <I.Upload size={14} /> Import shots
              </a>
            }
          >
            {show === "unjournaled" ? "Every shot here has notes. Nicely done." : "No shots match."}
          </Empty>
        </Card>
      ) : (
        <div className="overflow-x-auto rounded-[14px] border border-line bg-card shadow-raised">
          <div className="min-w-[960px]">
            <div className={cx(ROW, "h-10 border-b border-line")}>
              <span className={CHECK_SLOT} />
              <div className={cx(CELLS, GRID)}>
                {["Time", "Shot", "Yield", "Ratio", "Peak", "Ended", "Rating", "Notes"].map((h) => (
                  <span key={h} className="label text-[10px] text-faint">
                    {h}
                  </span>
                ))}
                <span className="label text-right text-[10px] text-faint">Bean</span>
              </div>
            </div>
            {days.map(({ day, shots: rows }) => (
              <section key={day}>
                <h2 className="flex items-baseline gap-3 border-b border-line bg-surface-2 px-5 pb-2 pt-4">
                  <span className="text-sm font-semibold">{day}</span>
                  <span className="font-mono text-xs text-faint">{daySummary(rows)}</span>
                </h2>
                <ul>
                  {rows.map((s) => {
                    const at = picked.findIndex((p) => p.id === s.id);
                    return (
                      <ShotRow
                        key={s.id}
                        shot={s}
                        pickIndex={at}
                        full={picked.length >= MAX_PICK}
                        onPick={() => toggle(s)}
                      />
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        </div>
      )}

      {picked.length > 0 && (
        <CompareTray picked={picked} onRemove={toggle} onClear={() => setPicked([])} />
      )}
    </div>
  );
}

function daySummary(rows: ShotSummary[]): string {
  const mean = (xs: (number | null)[]) => {
    const r = xs.filter((x): x is number => x !== null);
    return r.length === 0 ? null : r.reduce((a, b) => a + b, 0) / r.length;
  };
  const t = mean(rows.map((s) => s.duration_s));
  const y = mean(rows.map((s) => s.yield_g));
  const n = `${rows.length} shot${rows.length === 1 ? "" : "s"}`;
  if (rows.length < 2 || t === null || y === null) return n;
  return `${n} · avg ${t.toFixed(1)} s · ${y.toFixed(1)} g`;
}

function isTyping(t: EventTarget | null): boolean {
  return (
    t instanceof HTMLInputElement ||
    t instanceof HTMLTextAreaElement ||
    t instanceof HTMLSelectElement ||
    (t instanceof HTMLElement && t.isContentEditable)
  );
}

function ShotRow({
  shot,
  pickIndex,
  full,
  onPick,
}: {
  shot: ShotSummary;
  pickIndex: number;
  full: boolean;
  onPick: () => void;
}) {
  const picked = pickIndex >= 0;
  /* The colour this shot will be drawn in on compare, shown on the row as
   * soon as it is picked — so the tray, the list and the chart agree before
   * the chart exists. */
  const token = picked ? SHOT_TOKENS[pickIndex % SHOT_TOKENS.length]! : undefined;
  const unwritten = shot.notes === null && shot.rating === null;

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
        ROW,
        "group border-b border-line text-sm transition-colors last:border-0",
        !picked && "hover:bg-surface-2",
      )}
      style={
        token === undefined
          ? undefined
          : {
              background: `color-mix(in srgb, var(${token}) 7%, transparent)`,
              boxShadow: `inset 2px 0 0 var(${token})`,
            }
      }
    >
      <input
        type="checkbox"
        checked={picked}
        disabled={!picked && full}
        onChange={onPick}
        aria-label="Select for compare"
        title={!picked && full ? `Compare takes up to ${MAX_PICK}` : "Select for compare"}
        className={CHECK_SLOT}
      />
      <a
        {...linkProps(`/shots/${shot.id}`)}
        className={cx(CELLS, GRID, "py-3.5")}
      >
        <span className="font-mono text-dim">{formatTime(shot.pulled_at)}</span>
        <span>
          <Num v={shot.duration_s} dp={1} unit="s" />
        </span>
        <span>
          <Num v={shot.yield_g} dp={1} unit="g" />
          {shot.scale_disturbed_after && (
            <span
              className="ml-0.5 text-warn"
              title="The scale was disturbed after this shot — showing the weight at the cut."
            >
              *
            </span>
          )}
        </span>
        <span className="font-mono text-dim">
          {shot.ratio === null ? <span className="text-faint">—</span> : `1:${shot.ratio.toFixed(1)}`}
        </span>
        <span className="text-dim">
          <Num v={shot.peak_bar} dp={1} />
        </span>
        <span className="flex items-center gap-1.5">
          <EndBadge ended={shot.ended} />
          {shot.sim && <Tag>sim</Tag>}
        </span>
        <span>
          {unwritten ? (
            <span className="inline-flex h-6 items-center rounded-md border border-dashed border-warn px-2 text-[11px] text-warn-ink">
              add notes
            </span>
          ) : (
            <Stars n={shot.rating} size={12} />
          )}
        </span>
        <span className={cx("truncate", shot.notes === null ? "italic text-faint" : "text-dim")}>
          {shot.notes ?? "no notes"}
        </span>
        <span className="flex items-center justify-end gap-2 text-xs text-faint">
          <span className="truncate">{shot.coffee?.name ?? ""}</span>
          <span className="text-dim opacity-0 transition-opacity group-hover:opacity-100">
            <I.ChevronRight size={14} />
          </span>
        </span>
      </a>
    </li>
  );
}

/** The selection, floating over the list. It names what is picked in the
 *  colour each will be drawn in, so "which two did I tick?" never needs a
 *  scroll back up. */
function CompareTray({
  picked,
  onRemove,
  onClear,
}: {
  picked: ShotSummary[];
  onRemove: (s: ShotSummary) => void;
  onClear: () => void;
}) {
  return (
    <div
      role="region"
      aria-label="Compare selection"
      className="fixed inset-x-0 bottom-[88px] z-20 flex justify-center px-4 md:bottom-6"
    >
      <div className="flex max-w-full flex-wrap items-center gap-2.5 rounded-2xl border border-line bg-card py-2.5 pl-4 pr-2.5 shadow-pop">
        <span className="label hidden sm:inline">Compare</span>
        {picked.map((s, i) => (
          <span
            key={s.id}
            className="inline-flex h-[30px] items-center gap-2 rounded-lg border border-line bg-surface-2 pl-2.5 pr-1 text-[13px]"
          >
            <span
              className="h-[3px] w-3.5 rounded-full"
              style={{ background: `var(${SHOT_TOKENS[i % SHOT_TOKENS.length]})` }}
            />
            {formatDay(s.pulled_at)} {formatTime(s.pulled_at)}
            <button
              type="button"
              aria-label="Remove from compare"
              onClick={() => onRemove(s)}
              className="flex h-5 w-5 items-center justify-center rounded text-faint hover:text-text"
            >
              <I.Close size={10} />
            </button>
          </span>
        ))}
        {picked.length < 2 && <span className="text-xs text-faint">pick one more</span>}
        <button type="button" onClick={onClear} className={buttonClass("ghost", "sm")}>
          Clear
        </button>
        <button
          type="button"
          disabled={picked.length < 2}
          onClick={() => navigate(`/compare?ids=${picked.map((s) => s.id).join(",")}`)}
          className={buttonClass("accent")}
        >
          Compare {picked.length}
        </button>
      </div>
    </div>
  );
}
