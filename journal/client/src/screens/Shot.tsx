import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Coffee, ShotDetail, ShotSamples, ShotSummary } from "shared";

import { api, type CoffeeWithCount } from "../api/client.js";
import { linkProps, navigate } from "../router.js";
import { RecipeDetails } from "../components/RecipeDetails.js";
import { ShotChart, type ChartLayer } from "../components/ShotChart.js";
import { SERIES, SHOT_TOKENS } from "../components/series.js";
import {
  Button,
  buttonClass,
  Callout,
  Chip,
  cx,
  EndBadge,
  ErrorNote,
  Field,
  FigureRow,
  formatDay,
  Kbd,
  Menu,
  Num,
  Readout,
  Scale,
  Select,
  Spinner,
  StarInput,
  Tag,
  TextArea,
  TextInput,
  toast,
} from "../components/Common.js";
import * as I from "../components/Icons.js";

export function Shot({ id }: { id: string }) {
  const [shot, setShot] = useState<ShotDetail | null>(null);
  const [samples, setSamples] = useState<ShotSamples | null>(null);
  const [coffees, setCoffees] = useState<CoffeeWithCount[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [visible, setVisible] = useState<string[]>(
    SERIES.filter((s) => s.on).map((s) => s.key),
  );
  const near = useNeighbours(id);
  const [tab, setTab] = useTab();

  useEffect(() => {
    setShot(null);
    setSamples(null);
    /* Cleared too. Without this, navigating from a shot that failed to load to
     * one that is fine leaves the old error on screen — and the error branch
     * returns early, so the good shot never renders. */
    setError(null);
    api.shots.get(id).then(setShot).catch((e: Error) => setError(e.message));
    api.shots.samples(id).then(setSamples).catch(() => undefined);
    void api.coffees.list().then((r) => setCoffees(r.coffees));
  }, [id]);

  /* Memoised because `layers` is the chart's rebuild key — an array literal
   * here would destroy and reconstruct uPlot on every keystroke in the journal
   * form below. */
  const layers = useMemo<ChartLayer[]>(
    () =>
      samples === null
        ? []
        : [
            {
              key: samples.id,
              label: "shot",
              samples,
              offset: 0,
              /* Unused here — this chart colours by SERIES, as the machine's
               * does. Required rather than optional so the compare screen,
               * where it decides which trace is which shot, cannot forget it. */
              colorToken: SHOT_TOKENS[0],
            },
          ],
    [samples],
  );

  if (error !== null) return <ErrorNote>{error}</ErrorNote>;
  if (shot === null) return <Spinner />;

  const saveRecipe = () => {
    if (shot.recipe === null) return;
    void api.recipes
      .save(shot.recipe)
      .then((r) =>
        toast(r.imported > 0 ? "Recipe saved to the library" : "That recipe is already in the library"),
      )
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), "bad"));
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3 text-[13px]">
        <a {...linkProps("/shots")} className="inline-flex items-center gap-1.5 text-dim hover:text-text">
          <I.ChevronLeft size={14} />
          Shots
        </a>
        <span className="text-line-strong">/</span>
        <span className="text-dim">{formatDay(shot.pulled_at)}</span>
        <span className="flex-1" />
        <NeighbourLink to={near.newer} label="Newer" kbd="K" dir="left" />
        <NeighbourLink to={near.older} label="Older" kbd="J" dir="right" />
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-[24px] font-semibold leading-tight tracking-[-0.025em] sm:text-[28px]">
              {shot.pulled_at === null
                ? "Undated shot"
                : new Date(shot.pulled_at).toLocaleString(undefined, {
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
            </h1>
            <EndBadge ended={shot.ended} />
            {shot.sim && <Tag>simulated</Tag>}
            {shot.truncated && <Tag tone="warn">truncated at the sample cap</Tag>}
          </div>
          <span className="break-all font-mono text-xs text-faint">
            {[
              shot.filename,
              shot.firmware_version === null ? null : `firmware ${shot.firmware_version}`,
              shot.app_version === null ? null : `app ${shot.app_version}`,
            ]
              .filter((x) => x !== null)
              .join(" · ")}
          </span>
        </div>
        <div className="ml-auto flex gap-2">
          <a href={api.shots.rawUrl(shot.id)} download className={buttonClass("plain")}>
            <I.Download size={14} />
            CSV
          </a>
          <Menu
            label="More actions"
            items={[
              ...(shot.recipe !== null
                ? [{ label: "Save recipe to the library", onSelect: saveRecipe }]
                : []),
              ...(shot.recipe !== null ? (["divider"] as const) : []),
              {
                label: "Delete this shot…",
                danger: true,
                onSelect: () => {
                  if (!window.confirm("Delete this shot and its samples?")) return;
                  void api.shots.remove(shot.id).then(() => {
                    toast("Shot deleted");
                    navigate("/shots");
                  });
                },
              },
            ]}
          />
        </div>
      </div>

      <Summary shot={shot} />

      {/* Derived from the field, never from a stored sentence — which is why
        * this clears the moment a date is saved. `warnings` below is written
        * once at ingest and cannot. */}
      {shot.pulled_at_source === "manual" ? (
        /* A statement, not a caution: the operator set this and it is correct.
         * It stays amber-free so a corrected shot does not keep looking like a
         * problem that was never fixed. */
        <Callout>This date was set by hand — the file did not carry a usable one.</Callout>
      ) : shot.pulled_at_source !== "filename" ? (
        <Callout kind="warn">
          {shot.pulled_at_source === "mtime"
            ? "This date came from the file's modified time, not its name — it may be wrong."
            : "This shot has no date. Set one in your notes below."}
        </Callout>
      ) : null}

      {shot.scale_disturbed_after && (
        <Callout kind="warn">
          The scale read <strong className="font-mono font-medium">{shot.net_g?.toFixed(1)} g</strong>{" "}
          when this file was saved, which is{" "}
          {shot.delivered_g === null || shot.net_g === null
            ? "well"
            : `${(shot.delivered_g - shot.net_g).toFixed(0)} g`}{" "}
          below what the pump poured — the cup had left the scale. The yield shows the weight at
          the cut instead.
          {shot.net_at === null && <> This file predates the fix that captures the weight when the shot ends.</>}
        </Callout>
      )}

      {shot.warnings.map((w) => (
        <Callout key={w} kind="warn">
          {w}
        </Callout>
      ))}

      {/* Two tabs. Shot is the page: the trace, then the notes it prompts, then
          the derived figures folded away under them. Raw is everything else the
          file carried. BOTH STAY MOUNTED and only the inactive one is hidden —
          unmounting Shot would silently drop an unsaved write-up and take ⌘S
          with it, and the chart keeps its zoom across a switch. (A first cut
          had Notes and Numbers apart; in use the chart and the notes belong in
          one view, because the notes are written while reading the curve.) */}
      <ShotTabs tab={tab} onTab={setTab} />

      <div role="tabpanel" id="panel-shot" aria-labelledby="tab-shot" hidden={tab !== "shot"} className="flex flex-col gap-5">
        <section
          aria-label="Shot trace"
          className="rounded-md border border-line bg-card shadow-raised"
        >
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3.5">
            {SERIES.map((s) => {
              const on = visible.includes(s.key);
              return (
                <Chip
                  key={s.key}
                  on={on}
                  swatch={s.token}
                  dashed={s.dash !== undefined}
                  onClick={() =>
                    setVisible((v) => (on ? v.filter((k) => k !== s.key) : [...v, s.key]))
                  }
                >
                  {s.label}
                </Chip>
              );
            })}
            <span className="ml-auto hidden text-xs text-faint lg:inline">
              drag to zoom · double-click to reset
            </span>
          </div>
          <div className="p-3 sm:p-4">
            {samples === null ? (
              <Spinner label="reading samples" />
            ) : (
              <ShotChart layers={layers} visible={visible} height={360} colorBy="series" />
            )}
          </div>
        </section>
        <Journal
          shot={shot}
          coffees={coffees}
          onSaved={setShot}
          onNext={near.older === null ? undefined : () => navigate(`/shots/${near.older}`)}
        />
        {/* Folded by default: the sentence at the top of the page already states
            the headline figures, and the summary line repeats them while shut,
            so opening it is only for the evidence behind them. */}
        <Fold title="What happened" summary={<FiguresLine shot={shot} />}>
          <Figures shot={shot} bare />
        </Fold>
      </div>

      <div role="tabpanel" id="panel-raw" aria-labelledby="tab-raw" hidden={tab !== "raw"} className="flex flex-col gap-5">
        <Fold
          title="Recipe"
          summary={
            shot.recipe === null ? (
              "not recorded in this file"
            ) : (
              <span className="font-mono">
                {shot.recipe.name} · {shot.recipe.brew_c} °C · {shot.recipe.target_g} g ·{" "}
                {shot.recipe.steps.length} steps
              </span>
            )
          }
          right={
            shot.recipe !== null && (
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  saveRecipe();
                }}
                className={buttonClass("ghost", "sm")}
              >
                Save to library
              </button>
            )
          }
        >
          {shot.recipe === null ? (
            <p className="text-sm text-dim">Recipe information is unavailable for this shot.</p>
          ) : (
            <RecipeDetails recipe={shot.recipe} />
          )}
        </Fold>
        <Config shot={shot} />
      </div>
    </div>
  );
}

/* ------------------------------------------------- summary and tabs -- */

/** The tags the machine's taste question becomes (server/src/ingest.ts). */
const TASTE_TAGS = ["sour", "just right", "bitter"];

/** The shot read back as a sentence, before any table: what came out, from
 *  what, in how long, and what the person at the machine said about it.
 *
 * Built only from fields the record HAS — a figure that is null is left out of
 * the sentence rather than guessed, and nothing here is stored, so improving
 * the wording reaches every shot. Figures are mono, the words around them are
 * not, the same split the rest of the system draws. */
function Summary({ shot }: { shot: ShotDetail }) {
  const fig = (v: number, dp: number, unit: string) => (
    <>
      <strong className="font-mono font-medium">{v.toFixed(dp)}</strong> {unit}
    </>
  );
  const taste = shot.tags.find((t) => TASTE_TAGS.includes(t));
  if (shot.yield_g === null && shot.duration_s === null && taste === undefined) return null;
  return (
    <p className="max-w-[70ch] text-[17px] leading-7">
      {shot.yield_g !== null && <>{fig(shot.yield_g, 1, "g")}</>}
      {shot.yield_g !== null && shot.dose_g !== null && <> from {fig(shot.dose_g, 1, "g")}</>}
      {shot.duration_s !== null && (
        <>
          {shot.yield_g === null ? "Ran for " : " in "}
          {fig(shot.duration_s, 0, "s")}
        </>
      )}
      {shot.ratio !== null && (
        <>
          , a <strong className="font-mono font-medium">1:{shot.ratio.toFixed(1)}</strong> ratio
        </>
      )}
      {shot.peak_bar !== null && <>, peaking at {fig(shot.peak_bar, 1, "bar")}</>}.
      {taste !== undefined && (
        <>
          {" "}
          At the machine it tasted <strong className="font-semibold text-brass-ink">{taste}</strong>.
        </>
      )}
    </p>
  );
}

type Tab = "shot" | "raw";
const TABS: { key: Tab; label: string; hint?: string }[] = [
  { key: "shot", label: "Shot" },
  { key: "raw", label: "Raw", hint: "csv" },
];

/** Which tab, kept in the URL hash so a reload — or a shared link — lands on
 *  it. Only `#raw` means anything; every other hash, including the `#notes`
 *  and `#numbers` of the short-lived three-tab version, lands on Shot.
 *  replaceState rather than pushState: switching tabs is not a navigation,
 *  and Back should leave the shot, not step through its tabs. */
function useTab(): [Tab, (t: Tab) => void] {
  const read = (): Tab => (window.location.hash === "#raw" ? "raw" : "shot");
  const [tab, set] = useState<Tab>(read);
  const choose = useCallback((t: Tab) => {
    set(t);
    window.history.replaceState(window.history.state, "", t === "shot" ? window.location.pathname + window.location.search : `#${t}`);
  }, []);
  return [tab, choose];
}

function ShotTabs({ tab, onTab }: { tab: Tab; onTab: (t: Tab) => void }) {
  return (
    <div role="tablist" aria-label="Shot detail" className="flex gap-5 border-b border-line">
      {TABS.map((t) => {
        const on = tab === t.key;
        return (
          <button
            key={t.key}
            id={`tab-${t.key}`}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls={`panel-${t.key}`}
            onClick={() => onTab(t.key)}
            className={cx(
              "relative -mb-px flex h-10 items-center gap-1 border-b-2 px-0.5 text-[14px] transition-colors",
              on ? "border-accent font-semibold text-text" : "border-transparent font-medium text-dim hover:text-text",
            )}
          >
            {t.label}
            {t.hint !== undefined && <span className="font-mono text-[10px] text-faint">{t.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* --------------------------------------------------------- neighbours -- */

/** The shots either side of this one in the list, for Newer/Older and J/K.
 *
 * From the same list the Shots page shows, newest first, so "older" is the
 * next row down. Fetched per shot rather than handed over from the list: a shot
 * opened from Home, a link or a fresh tab has no list behind it. */
function useNeighbours(id: string): { newer: string | null; older: string | null } {
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    void api.shots
      .list({ limit: "500" })
      .then((r) => setIds(r.shots.map((s: ShotSummary) => s.id)))
      .catch(() => undefined);
  }, []);

  const at = ids.indexOf(id);
  const newer = at > 0 ? ids[at - 1]! : null;
  const older = at >= 0 && at < ids.length - 1 ? ids[at + 1]! : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (e.key === "j" && older !== null) navigate(`/shots/${older}`);
      if (e.key === "k" && newer !== null) navigate(`/shots/${newer}`);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newer, older]);

  return { newer, older };
}

function isTyping(t: EventTarget | null): boolean {
  return (
    t instanceof HTMLInputElement ||
    t instanceof HTMLTextAreaElement ||
    t instanceof HTMLSelectElement ||
    (t instanceof HTMLElement && t.isContentEditable)
  );
}

function NeighbourLink({
  to,
  label,
  kbd,
  dir,
}: {
  to: string | null;
  label: string;
  kbd: string;
  dir: "left" | "right";
}) {
  const body = (
    <>
      {dir === "left" && <I.ChevronLeft size={12} />}
      {dir === "right" && <Kbd className="hidden sm:inline">{kbd}</Kbd>}
      {label}
      {dir === "left" && <Kbd className="hidden sm:inline">{kbd}</Kbd>}
      {dir === "right" && <I.ChevronRight size={12} />}
    </>
  );
  const cls = "inline-flex h-[30px] items-center gap-1.5 rounded-sm border border-line px-2.5";
  if (to === null) {
    return (
      <span className={cx(cls, "text-faint opacity-50")} aria-disabled="true">
        {body}
      </span>
    );
  }
  return (
    <a {...linkProps(`/shots/${to}`)} className={cx(cls, "text-dim hover:border-line-strong hover:text-text")}>
      {body}
    </a>
  );
}

/* --------------------------------------------------------------- figures -- */

/** The fold's one-line summary while shut: the three headline figures, each
 *  only if the record has it. */
function FiguresLine({ shot }: { shot: ShotDetail }) {
  const parts = [
    shot.duration_s === null ? null : `${shot.duration_s.toFixed(1)} s`,
    shot.yield_g === null ? null : `${shot.yield_g.toFixed(1)} g`,
    shot.peak_bar === null ? null : `peak ${shot.peak_bar.toFixed(1)} bar`,
  ].filter((p) => p !== null);
  return parts.length === 0 ? null : <span className="font-mono">{parts.join(" · ")}</span>;
}

/** The derived figures. `bare` drops the card and heading, for when a Fold
 *  around it already supplies both. */
function Figures({ shot, bare }: { shot: ShotDetail; bare?: boolean }) {
  const body = (
    <>
      <Readout
        className={bare === true ? "" : "mx-5 mt-4"}
        items={[
          { label: "Time", v: shot.duration_s, dp: 1, unit: "s" },
          { label: "Yield", v: shot.yield_g, dp: 1, unit: "g" },
          { label: "Peak", v: shot.peak_bar, dp: 2, unit: "bar" },
        ]}
      />
      <dl className={bare === true ? "pt-1" : "px-5 pb-2 pt-1"}>
        {/* Both kept in view, because this is the screen where the difference
          * should be legible: `delivered` is the weight at the cut, `net` is
          * what the scale read. */}
        <FigureRow label="At the cut">
          <Num v={shot.delivered_g} dp={2} unit=" g" />
        </FigureRow>
        <FigureRow label="Scale said">
          <span className={cx(shot.scale_disturbed_after && "text-warn-ink")}>
            <Num v={shot.net_g} dp={2} unit=" g" />
          </span>
        </FigureRow>
        <FigureRow label="Avg extraction pressure">
          <Num v={shot.avg_extract_bar} dp={2} unit=" bar" />
        </FigureRow>
        <FigureRow label="Peak flow">
          <Num v={shot.peak_flow_gs} dp={2} unit=" g/s" />
        </FigureRow>
        <FigureRow label="First drop">
          <Num v={shot.first_drop_s} dp={2} unit=" s" />
        </FigureRow>
        <FigureRow label="Preinfusion · extraction">
          <Num v={shot.preinfusion_s} dp={1} /> · <Num v={shot.extract_s} dp={1} unit=" s" />
        </FigureRow>
        <FigureRow label="Brew temp">
          <Num v={shot.brew_c_mean} dp={2} /> ± <Num v={shot.brew_c_sd} dp={3} unit=" °C" />
        </FigureRow>
        <FigureRow label="Samples">
          <Num v={shot.sample_count} dp={0} />
        </FigureRow>
      </dl>
      <p
        className={cx(
          "border-t border-line text-xs leading-relaxed text-dim",
          bare === true ? "mt-2 pt-3" : "px-5 py-3",
        )}
      >
        Pressure and flow figures cover the extraction only — the soak runs with the pump off on
        purpose, and including it describes no part of the shot.
      </p>
    </>
  );
  if (bare === true) return body;
  return (
    <section className="min-w-0 rounded-md border border-line bg-card shadow-raised">
      <header className="border-b border-line px-5 py-3.5">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em]">What happened</h2>
      </header>
      {body}
    </section>
  );
}

/* --------------------------------------------------------------- journal -- */

function Journal({
  shot,
  coffees,
  onSaved,
  onNext,
}: {
  shot: ShotDetail;
  coffees: Coffee[];
  onSaved: (s: ShotDetail) => void;
  onNext?: () => void;
}) {
  /* Local draft, committed on save rather than per keystroke. Not for the
   * reason app/'s Settings does it — nothing here writes NVS — but because a
   * PATCH per character would make the notes field fight the network. */
  const [draft, setDraft] = useState(() => fromShot(shot));
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  useEffect(() => {
    setDraft(fromShot(shot));
  }, [shot]);
  /* A new shot starts clean: "Saved" belongs to the one just left. */
  useEffect(() => setState("idle"), [shot.id]);

  /* Dirty is measured against the shot, not tracked per edit, so typing a
   * value and typing it back reads as clean — which it is. */
  const dirty = useMemo(() => {
    const base = fromShot(shot);
    return (Object.keys(base) as (keyof Draft)[]).some((k) => base[k] !== draft[k]);
  }, [shot, draft]);

  const set = (k: keyof Draft, v: string) => {
    setDraft((d) => ({ ...d, [k]: v }));
    setState("idle");
  };

  const save = useCallback(() => {
    setState("saving");
    void api.shots
      .patch(shot.id, {
        coffee_id: draft.coffee_id === "" ? null : draft.coffee_id,
        dose_g: draft.dose_g,
        grind: draft.grind,
        grind_note: draft.grind_note,
        rating: draft.rating,
        acidity: draft.acidity,
        bitterness: draft.bitterness,
        body: draft.body,
        notes: draft.notes,
        ...(shot.pulled_at === null && draft.pulled_at !== ""
          ? { pulled_at: draft.pulled_at }
          : {}),
      })
      .then((s) => {
        onSaved(s);
        setState("saved");
      })
      .catch((e: unknown) => {
        setState("idle");
        toast(e instanceof Error ? e.message : "That did not save.", "bad");
      });
  }, [shot, draft, onSaved]);

  /* ⌘S / Ctrl+S saves from anywhere on the page, including mid-sentence in
   * the notes — the browser's own "save page" is never what is meant here. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (dirty) save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dirty, save]);

  /* Closing the tab on a half-written note asks first. Navigating inside the
   * journal does not — that is a pushState, and the browser offers no hook. */
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  return (
    <section
      aria-labelledby="journal"
      className="min-w-0 flex-[3_1_560px] rounded-md border border-line bg-card shadow-raised"
    >
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line px-5 py-3.5">
        <h2 id="journal" className="text-[15px] font-semibold">
          Your notes
        </h2>
        <span className="text-[13px] text-dim">What the machine can't measure.</span>
      </header>

      <div className="flex flex-col gap-5 p-5">
        {shot.pulled_at === null && (
          <Field label="When was this pulled?" tone="warn">
            <TextInput
              type="datetime-local"
              value={draft.pulled_at}
              onChange={(e) => set("pulled_at", e.target.value)}
            />
          </Field>
        )}

        <Field label="Bean">
          <Select value={draft.coffee_id} onChange={(e) => set("coffee_id", e.target.value)}>
            <option value="">—</option>
            {coffees.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.roaster === null ? "" : ` · ${c.roaster}`}
              </option>
            ))}
          </Select>
        </Field>

        <div className="grid grid-cols-3 gap-3">
          {/* `inputMode` rather than type="number": a spinner on a grind
            * setting is clutter, and type="number" silently refuses a comma
            * decimal on some locales' keyboards. */}
          <Field label="Dose">
            <TextInput
              inputMode="decimal"
              mono
              unit="g"
              value={draft.dose_g}
              onChange={(e) => set("dose_g", e.target.value)}
            />
          </Field>
          <Field label="Grind">
            <TextInput
              inputMode="decimal"
              mono
              value={draft.grind}
              onChange={(e) => set("grind", e.target.value)}
            />
          </Field>
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="label">Ratio</span>
            <span className="flex h-10 items-center font-mono text-sm text-dim">
              {shot.ratio === null ? "—" : `1 : ${shot.ratio.toFixed(2)}`}
            </span>
          </div>
        </div>

        <Field label="Grind note">
          <TextInput
            value={draft.grind_note}
            placeholder="18 clicks, half past 2 — anything the number can't carry"
            onChange={(e) => set("grind_note", e.target.value)}
          />
        </Field>

        <div className="flex flex-wrap gap-x-8 gap-y-4 rounded-sm border border-line bg-surface-2 p-4">
          <div className="flex flex-col gap-1.5">
            <span className="label">Overall</span>
            <div className="-ml-1.5">
              <StarInput value={draft.rating} onChange={(v) => set("rating", v)} />
            </div>
          </div>
          <div className="flex min-w-[260px] flex-1 flex-col gap-2">
            <Scale label="Acidity" value={draft.acidity} onChange={(v) => set("acidity", v)} />
            <Scale label="Bitterness" value={draft.bitterness} onChange={(v) => set("bitterness", v)} />
            <Scale label="Body" value={draft.body} onChange={(v) => set("body", v)} />
          </div>
        </div>

        <Field label="Tasting notes">
          <TextArea
            value={draft.notes}
            onChange={(e) => set("notes", e.target.value)}
            rows={9}
            placeholder="How did it taste? What would you change next time?"
            className="text-[15px]"
          />
        </Field>
      </div>

      {/* Sticky to the bottom of the viewport while the form is on screen, so
          the save is never a scroll away from the field just typed in. */}
      <footer className="sticky bottom-[72px] flex flex-wrap items-center gap-3 rounded-b-md border-t border-line bg-card/95 px-5 py-3 backdrop-blur md:bottom-0">
        <span
          className={cx(
            "h-[7px] w-[7px] rounded-full",
            dirty ? "bg-warn" : state === "saved" ? "bg-ok" : "bg-line-strong",
          )}
        />
        <span className="text-[13px] text-dim" role="status">
          {state === "saving" ? "Saving…" : dirty ? "Unsaved changes" : state === "saved" ? "Saved" : "Up to date"}
        </span>
        <span className="flex-1" />
        {dirty && (
          <Button kind="ghost" onClick={() => setDraft(fromShot(shot))}>
            Discard
          </Button>
        )}
        {!dirty && onNext !== undefined && (
          <Button onClick={onNext}>
            Next shot <I.ChevronRight size={12} />
          </Button>
        )}
        <Button kind="accent" onClick={save} disabled={!dirty || state === "saving"}>
          Save notes
          <span className="hidden font-mono text-[10px] opacity-70 sm:inline">⌘S</span>
        </Button>
      </footer>
    </section>
  );
}

interface Draft {
  coffee_id: string;
  dose_g: string;
  grind: string;
  grind_note: string;
  rating: string;
  acidity: string;
  bitterness: string;
  body: string;
  notes: string;
  pulled_at: string;
}

const str = (v: number | string | null): string => (v === null ? "" : String(v));

function fromShot(s: ShotDetail): Draft {
  return {
    coffee_id: str(s.coffee_id),
    dose_g: str(s.dose_g),
    grind: str(s.grind),
    grind_note: str(s.grind_note),
    rating: str(s.rating),
    acidity: str(s.acidity),
    bitterness: str(s.bitterness),
    body: str(s.body),
    notes: str(s.notes),
    pulled_at: "",
  };
}

/* ----------------------------------------------------------------- folds -- */

/** A section that starts closed. Native <details>, so it is keyboard- and
 *  find-in-page-friendly for free. */
function Fold({
  title,
  summary,
  right,
  children,
  defaultOpen,
}: {
  title: string;
  summary: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  return (
    <details
      open={defaultOpen}
      className="group rounded-md border border-line bg-card shadow-raised"
    >
      <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-5 py-4">
        <span className="text-dim transition-transform group-open:rotate-90">
          <I.ChevronRight size={14} />
        </span>
        <span className="text-[17px] font-semibold tracking-[-0.01em]">{title}</span>
        <span className="text-[13px] text-dim">{summary}</span>
        {right !== undefined && <span className="ml-auto">{right}</span>}
      </summary>
      <div className="border-t border-line px-5 py-4">{children}</div>
    </details>
  );
}

function Config({ shot }: { shot: ShotDetail }) {
  const count = shot.config === null ? 0 : Object.keys(shot.config).length;
  return (
    <Fold
      title="Machine settings"
      summary={
        shot.config === null
          ? "not captured · file preamble"
          : `captured when the shot started · ${count} values · file preamble`
      }
    >
      <p className="mb-4 text-xs leading-relaxed text-dim">
        Captured when the shot <strong className="font-medium text-text">started</strong>, not when
        the file was saved — so a setting changed while looking at the finished curve does not
        rewrite what this says.
      </p>
      {shot.config === null ? (
        <p className="text-sm text-dim">
          The config had not been fetched when this shot began, so the file does not carry it.
        </p>
      ) : (
        <dl className="grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(shot.config)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3 border-b border-line py-1.5 text-xs">
                <dt className="truncate font-mono text-dim">{k}</dt>
                <dd className="font-mono">{v}</dd>
              </div>
            ))}
        </dl>
      )}
      <details className="mt-5">
        <summary className="cursor-pointer text-xs text-dim hover:text-text">The file's preamble</summary>
        <pre className="mt-2 overflow-x-auto rounded-sm border border-line bg-surface-2 p-3 font-mono text-[11px] leading-relaxed">
          {shot.preamble.map((l) => `# ${l}`).join("\n")}
          {"\n"}
          {shot.header}
        </pre>
      </details>
    </Fold>
  );
}
