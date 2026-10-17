import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { cx } from "../cx";
import { useDepth } from "../depth";
import { useMachine } from "../store/machine";
import { useRecipes } from "../store/recipes";

/* Recipes as cards you pick with a thumb, in a horizontal rail that snaps, with
 * the next card always peeking so it is obvious there are more.
 *
 * Each card says what a beginner needs (the name, the first line of the
 * recipe's own notes) and then what an expert reads (temperature and yield).
 * There is deliberately NO line drawing of the profile on these cards: "no chart
 * on Live" (app/AGENTS.md) is kept to the letter rather than argued around. The
 * shape lives on the Recipes tab. */

/** The first line of a recipe's notes, as its one-sentence description. */
function blurb(notes: string): string {
  const line = notes.split("\n").find((l) => l.trim() !== "")?.trim() ?? "";
  return line.length > 90 ? `${line.slice(0, 88)}…` : line;
}

function Pick({
  name,
  sub,
  figs,
  on,
  disabled,
  onClick,
}: {
  name: string;
  sub: string;
  figs: string[];
  on: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        "flex min-w-0 snap-start flex-col gap-2 rounded-md border p-3.5 text-left transition-colors",
        "disabled:cursor-not-allowed disabled:opacity-50",
        on
          ? "border-accent bg-accent-soft shadow-[inset_0_0_0_1px_var(--pc-accent)]"
          : "border-line bg-card shadow-raised enabled:hover:bg-surface-2",
      )}
    >
      <span className="text-[16px] font-semibold leading-snug">{name}</span>
      {sub ? <span className="text-[13px] leading-[18px] text-dim">{sub}</span> : null}
      <span className="mt-auto flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[12px] tabular-nums text-dim">
        {figs.map((f) => (
          <span key={f} className="whitespace-nowrap">
            {f}
          </span>
        ))}
      </span>
    </button>
  );
}

export function RecipeSelector() {
  const recipes = useRecipes((s) => s.recipes);
  const selected = useRecipes((s) => s.selected);
  const select = useRecipes((s) => s.select);
  const host = useMachine((s) => s.host);
  const tel = useMachine((s) => s.telemetry);
  const cfg = useMachine((s) => s.config);
  const storageError = useRecipes((s) => s.error);
  const barista = useDepth((s) => s.depth) === "barista";
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const r = recipes.find((x) => x.id === selected);

  /* Selecting a recipe applies its temperature on its own. The firmware zeroes
   * the override on every mode change, so a recipe picked in idle used to sit
   * unapplied until someone pressed Prepare after entering brew. This watches
   * for that state instead. One attempt per (mode, recipe, temperature): a 409
   * or a dropped request must not be retried at telemetry rate. */
  const mode = tel?.mode, active = tel?.shot.active, prepared = tel?.prepared_brew_c ?? 0;
  const tried = useRef("");
  useEffect(() => {
    if (mode !== "brew" || active || !r || busy) {
      if (mode !== "brew") tried.current = "";
      return;
    }
    const key = `${r.id}:${r.brew_c}`;
    if (prepared === r.brew_c || tried.current === key) return;
    tried.current = key;
    void api.prepareRecipe(host, r.brew_c).catch((e) => setError(e instanceof Error ? e.message : "Preparation failed"));
  }, [mode, active, r, prepared, busy, host]);

  const prepare = async (id: string) => {
    setBusy(true);
    setError("");
    try {
      const next = recipes.find((x) => x.id === id);
      await api.prepareRecipe(host, next?.brew_c ?? 0);
      select(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Preparation failed");
    } finally {
      setBusy(false);
    }
  };

  /* Picking "Machine settings" in brew clears the override now; picking a
   * recipe only selects, and the effect above applies it. */
  const choose = (id: string) => {
    if (id === "" && tel?.mode === "brew") void prepare("");
    else {
      setError("");
      select(id);
    }
  };
  const locked = busy || tel?.shot.active === true;

  /* Bring the chosen card into view — on arrival and whenever the choice
   * changes. scrollLeft on the rail rather than scrollIntoView(), which would
   * also scroll the PAGE to it and yank the screen away from the dial. */
  const rail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = rail.current;
    const card = el?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (el && card) el.scrollLeft = card.offsetLeft - el.offsetLeft - 16;
  }, [r?.id]);

  return (
    <section className="flex flex-col gap-3">
      <h2 className="label">Recipe</h2>
      <div
        ref={rail}
        role="group"
        aria-label="Recipe"
        className="-mx-4 grid scroll-px-4 [scrollbar-width:none] auto-cols-[minmax(200px,72%)] grid-flow-col gap-3 overflow-x-auto px-4 pb-1 snap-x snap-mandatory md:mx-0 md:px-0"
      >
        <Pick
          name="Machine settings"
          sub="The temperature and shot set in Settings."
          figs={[`${cfg?.brew_setpoint_c ?? "—"} °C`, `${cfg?.shot_target_g ?? "—"} g`]}
          on={!r}
          disabled={locked}
          onClick={() => choose("")}
        />
        {recipes.map((x) => (
          <Pick
            key={x.id}
            name={x.name}
            sub={blurb(x.notes)}
            figs={[`${x.brew_c} °C`, `${x.target_g} g`, ...(barista ? [`${x.steps.length} steps`] : [])]}
            on={x.id === r?.id}
            disabled={locked}
            onClick={() => choose(x.id)}
          />
        ))}
      </div>
      {r && tel?.mode !== "brew" ? (
        <p className="text-xs text-dim">
          Heats to <span className="font-mono">{r.brew_c}</span> °C when you switch to {barista ? "brew" : "Coffee"}.
        </p>
      ) : null}
      {r && r.steps.some((s) => s.mode === "flow" || (s.mode === "pressure" && s.limit > 0)) && (cfg?.pump_min_pct ?? 0) > 0 ? (
        <p className="text-xs/[18px] text-dim">
          Pump minimum is {cfg?.pump_min_pct}%. Low modelled-flow targets can leave this pump off. Check calibration and pump
          settings before brewing.
        </p>
      ) : null}
      {r && tel?.pressure_bar === null ? <p className="text-xs/[18px] text-hot-ink">Recipe brewing requires the pressure sensor.</p> : null}
      {barista && (tel?.prepared_brew_c ?? 0) > 0 ? (
        <p className="text-xs text-dim">
          Machine prepared at <span className="font-mono">{tel?.prepared_brew_c} °C</span>{" "}
          <button className="ml-1 font-medium text-accent" disabled={locked} onClick={() => void prepare("")}>
            Clear
          </button>
        </p>
      ) : null}
      {barista && tel?.shot.recipe_id ? (
        <p className="text-[13px]">
          <span className="label mr-1.5 text-[10px]">{tel.shot.active ? "Running" : "Last recipe"}</span>
          step {(tel.shot.step_index ?? 0) + 1} · {tel.shot.step_name} · {tel.shot.control}
          {tel.shot.control === "flow" ? <span className="font-mono"> → {tel.flow_target_mls ?? 0} ml/s</span> : ""}
        </p>
      ) : null}
      {error || storageError ? (
        <p role="alert" className="text-xs text-hot-ink">
          {error || storageError}
        </p>
      ) : null}
    </section>
  );
}
