import { describeExit, type Recipe } from "shared";

import { RecipeChart } from "./RecipeChart.js";
import { cx } from "./Common.js";

export function downloadRecipe(recipe: Recipe) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(recipe, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "philcoino-recipe.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

const CURVES = ["ease in/out", "ease in", "ease out", "linear", "instant"];

/* describeExit() answers "what ends this step", which reads as "until 30 g in
 * cup" — except its one non-condition, which must not become "until no exit
 * condition". */
const untilText = (exit: string) => (exit === "no exit condition" ? exit : `until ${exit}`);

/** A recipe as the machine will run it: notes, the planned curve, then the
 *  steps as a numbered list with each one's exit condition on the right —
 *  "until 30 g" is what decides a step, so it sits where the eye lands. */
export function RecipeDetails({ recipe }: { recipe: Recipe }) {
  return (
    <div className="flex flex-col gap-4">
      {recipe.notes !== "" && (
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-dim">{recipe.notes}</p>
      )}
      <div className="rounded-[10px] border border-line bg-surface-2 p-2">
        <RecipeChart recipe={recipe} />
      </div>
      <ol className="flex flex-col">
        {recipe.steps.map((s, i) => {
          const extraction = i === recipe.extraction_step;
          const unit = s.mode === "flow" ? "ml/s" : "bar";
          return (
            <li
              key={i}
              className={cx(
                "grid grid-cols-[28px_minmax(0,1fr)_auto] gap-3 border-t border-line py-3 text-sm first:border-t-0",
                extraction && "-ml-2 pl-2 shadow-[inset_2px_0_0_var(--pc-accent)]",
              )}
            >
              <span className={cx("font-mono text-xs leading-5", extraction ? "text-accent" : "text-faint")}>
                {String(i + 1).padStart(2, "0")}
              </span>
              <div className="min-w-0">
                <div className="font-medium">
                  {s.name}
                  {extraction && <span className="label ml-2 text-[10px] text-accent">extraction begins</span>}
                </div>
                <div className="text-[13px] text-dim">
                  {s.mode === "soak"
                    ? "pump off"
                    : `${s.mode} · ${s.start === null ? "measured" : s.start} → ${s.target} ${unit}`}
                  {s.ramp_s > 0 && ` over ${s.ramp_s} s, ${CURVES[s.curve]}`}
                  {s.limit > 0 && ` · limit ${s.limit} ${s.mode === "flow" ? "bar" : "ml/s"}`}
                </div>
              </div>
              <span className="text-right font-mono text-[13px] text-dim">
                {untilText(describeExit(s.until, i === recipe.steps.length - 1, recipe.target_g))}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
