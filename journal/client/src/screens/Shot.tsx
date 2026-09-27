import { RecipeDetails } from "../components/RecipeDetails.js";
import { useEffect, useMemo, useState } from "react";
import type { Coffee, ShotDetail, ShotSamples } from "shared";

import { api, type CoffeeWithCount } from "../api/client.js";
import { navigate } from "../router.js";
import { ShotChart, type ChartLayer } from "../components/ShotChart.js";
import { SERIES, SHOT_TOKENS } from "../components/series.js";
import {
  Button,
  Card,
  cx,
  EndBadge,
  ErrorNote,
  formatWhen,
  Num,
  Spinner,
} from "../components/Common.js";

export function Shot({ id }: { id: string }) {
  const [shot, setShot] = useState<ShotDetail | null>(null);
  const [samples, setSamples] = useState<ShotSamples | null>(null);
  const [coffees, setCoffees] = useState<CoffeeWithCount[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [visible, setVisible] = useState<string[]>(
    SERIES.filter((s) => s.on).map((s) => s.key),
  );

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

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-line bg-card p-4 space-y-2">
        <h2 className="text-sm font-medium">Recipe used</h2>
        {shot.recipe ? <><RecipeDetails recipe={shot.recipe}/><button className="text-sm text-accent" onClick={()=>void api.recipes.save(shot.recipe!).then(()=>alert("Recipe saved to library")).catch(e=>setError(String(e)))}>Save to recipe library</button></> : <p className="text-sm text-dim">Recipe information unavailable for this shot.</p>}
      </section>
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="text-lg font-semibold">{formatWhen(shot.pulled_at)}</h1>
        <EndBadge ended={shot.ended} />
        {shot.sim && (
          <span className="rounded bg-warn/10 px-1.5 py-0.5 text-[11px] text-warn">
            simulated
          </span>
        )}
        {shot.truncated && (
          <span className="rounded bg-warn/10 px-1.5 py-0.5 text-[11px] text-warn">
            truncated at the sample cap
          </span>
        )}
        <span className="font-mono text-xs text-dim">{shot.filename}</span>
        <div className="ml-auto flex gap-2">
          <a href={api.shots.rawUrl(shot.id)} download>
            <Button>download CSV</Button>
          </a>
          <Button
            kind="danger"
            onClick={() => {
              if (!window.confirm("Delete this shot and its samples?")) return;
              void api.shots.remove(shot.id).then(() => navigate("/shots"));
            }}
          >
            delete
          </Button>
        </div>
      </header>

      {/* Derived from the field, never from a stored sentence — which is why
        * this clears the moment a date is saved. `warnings` below is written
        * once at ingest and cannot. */}
      {shot.pulled_at_source === "manual" ? (
        /* A statement, not a caution: the operator set this and it is correct.
         * It stays amber-free so a corrected shot does not keep looking like a
         * problem that was never fixed. */
        <div className="rounded-lg border border-line px-3 py-2 text-sm text-dim">
          This date was set by hand — the file did not carry a usable one.
        </div>
      ) : shot.pulled_at_source !== "filename" ? (
        <div className="rounded-lg border border-warn/40 bg-warn/5 px-3 py-2 text-sm text-warn">
          {shot.pulled_at_source === "mtime"
            ? "This date came from the file's modified time, not its name — it may be wrong."
            : "This shot has no date. Set one below."}
        </div>
      ) : null}

      {shot.scale_disturbed_after && (
        <div className="rounded-lg border border-warn/40 bg-warn/5 px-3 py-2 text-sm text-warn">
          The scale read <strong>{shot.net_g?.toFixed(1)} g</strong> when this file was saved,
          which is {shot.delivered_g === null || shot.net_g === null
            ? "well"
            : `${(shot.delivered_g - shot.net_g).toFixed(0)} g`}{" "}
          below what the pump poured — the cup had left the scale. The yield above is the weight
          at the cut instead.
          {shot.net_at === null && (
            <> This file predates the fix that captures the weight when the shot ends.</>
          )}
        </div>
      )}

      {shot.warnings.map((w) => (
        <div
          key={w}
          className="rounded-lg border border-warn/40 bg-warn/5 px-3 py-2 text-sm text-warn"
        >
          {w}
        </div>
      ))}

      <Card
        title="the shot"
        right={
          <div className="flex flex-wrap gap-1">
            {SERIES.map((s) => {
              const on = visible.includes(s.key);
              return (
                <button
                  key={s.key}
                  onClick={() =>
                    setVisible((v) =>
                      on ? v.filter((k) => k !== s.key) : [...v, s.key],
                    )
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
        }
      >
        <div className="p-3">
          {samples === null ? (
            <Spinner label="reading samples" />
          ) : (
            <ShotChart layers={layers} visible={visible} height={340} colorBy="series" />
          )}
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="what happened">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 px-4 py-3 text-sm sm:grid-cols-3">
            <Figure label="duration" v={shot.duration_s} dp={2} unit="s" />
            <Figure label="yield" v={shot.yield_g} dp={2} unit="g" />
            {/* Both kept in view, because this is the screen where the
              * difference should be legible: `delivered` is the weight at the
              * cut, `net` is what the scale read. */}
            <Figure label="at the cut" v={shot.delivered_g} dp={2} unit="g" />
            <Figure label="scale said" v={shot.net_g} dp={2} unit="g" />
            <Figure label="peak pressure" v={shot.peak_bar} dp={2} unit="bar" />
            <Figure label="avg extract" v={shot.avg_extract_bar} dp={2} unit="bar" />
            <Figure label="peak flow" v={shot.peak_flow_gs} dp={2} unit="g/s" />
            <Figure label="first drop" v={shot.first_drop_s} dp={2} unit="s" />
            <Figure label="preinfusion" v={shot.preinfusion_s} dp={2} unit="s" />
            <Figure label="extraction" v={shot.extract_s} dp={2} unit="s" />
            <Figure label="brew temp" v={shot.brew_c_mean} dp={2} unit="°C" />
            <Figure label="temp spread" v={shot.brew_c_sd} dp={3} unit="°C" />
            <Figure label="samples" v={shot.sample_count} dp={0} />
          </dl>
          <p className="border-t border-line px-4 py-2 text-xs text-dim">
            Pressure and flow figures are averaged over the extraction phase only — the soak runs
            with the pump off on purpose, and including it describes no part of the shot.
          </p>
        </Card>

        <Journal shot={shot} coffees={coffees} onSaved={setShot} />
      </div>

      <Config shot={shot} />
    </div>
  );
}

function Figure({
  label,
  v,
  dp,
  unit,
}: {
  label: string;
  v: number | null;
  dp: number;
  unit?: string;
}) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-wider text-dim">{label}</dt>
      <dd className="tnum font-medium">
        <Num v={v} dp={dp} unit={unit === undefined ? undefined : ` ${unit}`} />
      </dd>
    </div>
  );
}

/* --------------------------------------------------------------- journal -- */

function Journal({
  shot,
  coffees,
  onSaved,
}: {
  shot: ShotDetail;
  coffees: Coffee[];
  onSaved: (s: ShotDetail) => void;
}) {
  /* Local draft, committed on save rather than per keystroke. Not for the
   * reason app/'s Settings does it — nothing here writes NVS — but because a
   * PATCH per character would make the notes field fight the network. */
  const [draft, setDraft] = useState(() => fromShot(shot));
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  useEffect(() => setDraft(fromShot(shot)), [shot]);

  const set = (k: keyof Draft, v: string) => {
    setDraft((d) => ({ ...d, [k]: v }));
    setState("idle");
  };

  const save = () => {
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
      });
  };

  return (
    <Card
      title="journal"
      right={
        <span className="text-xs text-dim">
          {state === "saving" ? "saving…" : state === "saved" ? "saved" : ""}
        </span>
      }
    >
      <div className="space-y-3 px-4 py-3">
        <label className="block">
          <span className="text-[11px] uppercase tracking-wider text-dim">bean</span>
          <select
            value={draft.coffee_id}
            onChange={(e) => set("coffee_id", e.target.value)}
            className="mt-1 w-full rounded-lg border border-line bg-card px-2 py-1.5 text-sm"
          >
            <option value="">—</option>
            {coffees.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.roaster === null ? "" : ` · ${c.roaster}`}
              </option>
            ))}
          </select>
        </label>

        <div className="grid grid-cols-3 gap-2">
          <Field label="dose" unit="g" value={draft.dose_g} onChange={(v) => set("dose_g", v)} />
          <Field label="grind" value={draft.grind} onChange={(v) => set("grind", v)} />
          <div>
            <span className="text-[11px] uppercase tracking-wider text-dim">ratio</span>
            <div className="mt-1 py-1.5 text-sm tnum text-dim">
              {shot.ratio === null ? "—" : `1 : ${shot.ratio.toFixed(2)}`}
            </div>
          </div>
        </div>

        <Field
          label="grind note"
          value={draft.grind_note}
          onChange={(v) => set("grind_note", v)}
          text
          placeholder="18 clicks, half past 2 — anything the number cannot carry"
        />

        <div>
          <span className="text-[11px] uppercase tracking-wider text-dim">rating</span>
          <div className="mt-1 flex gap-1">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                onClick={() => set("rating", draft.rating === String(n) ? "" : String(n))}
                className={cx(
                  "text-xl leading-none transition-colors",
                  Number(draft.rating) >= n ? "text-warn" : "text-line hover:text-dim",
                )}
              >
                ★
              </button>
            ))}
            {draft.rating !== "" && (
              <button
                onClick={() => set("rating", "")}
                className="ml-2 self-center text-xs text-dim hover:text-text"
              >
                clear
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <Scale label="acidity" value={draft.acidity} onChange={(v) => set("acidity", v)} />
          <Scale label="bitterness" value={draft.bitterness} onChange={(v) => set("bitterness", v)} />
          <Scale label="body" value={draft.body} onChange={(v) => set("body", v)} />
        </div>

        <label className="block">
          <span className="text-[11px] uppercase tracking-wider text-dim">notes</span>
          <textarea
            value={draft.notes}
            onChange={(e) => set("notes", e.target.value)}
            rows={3}
            placeholder="how did it taste?"
            className="mt-1 w-full resize-y rounded-lg border border-line bg-card px-2 py-1.5 text-sm"
          />
        </label>

        {shot.pulled_at === null && (
          <label className="block">
            <span className="text-[11px] uppercase tracking-wider text-warn">
              when was this pulled?
            </span>
            <input
              type="datetime-local"
              value={draft.pulled_at}
              onChange={(e) => set("pulled_at", e.target.value)}
              className="mt-1 w-full rounded-lg border border-line bg-card px-2 py-1.5 text-sm"
            />
          </label>
        )}

        <Button kind="accent" onClick={save} disabled={state === "saving"}>
          save
        </Button>
      </div>
    </Card>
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

function Field({
  label,
  unit,
  value,
  onChange,
  text,
  placeholder,
}: {
  label: string;
  unit?: string;
  value: string;
  onChange: (v: string) => void;
  text?: boolean;
  placeholder?: string;
}) {
  return (
    <label className="block">
      <span className="text-[11px] uppercase tracking-wider text-dim">
        {label}
        {unit !== undefined && <span className="ml-1 normal-case">({unit})</span>}
      </span>
      <input
        /* `inputMode` rather than type="number": a spinner on a grind setting is
         * clutter, and type="number" silently refuses a comma decimal on some
         * locales' keyboards. */
        inputMode={text === true ? "text" : "decimal"}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-lg border border-line bg-card px-2 py-1.5 text-sm tnum"
      />
    </label>
  );
}

function Scale({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div>
      <span className="text-[11px] uppercase tracking-wider text-dim">{label}</span>
      <div className="mt-1 flex gap-0.5">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            onClick={() => onChange(value === String(n) ? "" : String(n))}
            className={cx(
              "h-6 flex-1 rounded text-[11px] transition-colors",
              value === String(n)
                ? "bg-accent text-white"
                : "border border-line text-dim hover:border-dim",
            )}
          >
            {n}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- config -- */

function Config({ shot }: { shot: ShotDetail }) {
  const [open, setOpen] = useState(false);
  return (
    <Card
      title="the machine's settings for this shot"
      right={
        <button onClick={() => setOpen((o) => !o)} className="text-xs text-dim hover:text-text">
          {open ? "hide" : "show"}
        </button>
      }
    >
      {open && (
        <div className="px-4 py-3">
          <p className="mb-3 text-xs text-dim">
            Captured when the shot <strong>started</strong>, not when the file was saved — so a
            setting changed while looking at the finished curve does not rewrite what this says.
          </p>
          {shot.config === null ? (
            <p className="text-sm text-dim">
              The config had not been fetched when this shot began, so the file does not carry it.
            </p>
          ) : (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
              {Object.entries(shot.config)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-2 border-b border-line py-1">
                    <dt className="truncate font-mono text-dim">{k}</dt>
                    <dd className="tnum font-mono">{v}</dd>
                  </div>
                ))}
            </dl>
          )}
          <details className="mt-4">
            <summary className="cursor-pointer text-xs text-dim">the file's preamble</summary>
            <pre className="mt-2 overflow-x-auto rounded-lg border border-line bg-bg p-3 text-[11px] leading-relaxed">
              {shot.preamble.map((l) => `# ${l}`).join("\n")}
              {"\n"}
              {shot.header}
            </pre>
          </details>
        </div>
      )}
    </Card>
  );
}
