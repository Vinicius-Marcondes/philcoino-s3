import { useEffect, useState } from "react";
import type { RecipeEntry } from "shared";

import { api } from "../api/client.js";
import { linkProps } from "../router.js";
import { downloadRecipe, RecipeDetails } from "../components/RecipeDetails.js";
import {
  Button,
  buttonClass,
  Card,
  cx,
  Empty,
  ErrorNote,
  PageHeader,
  Spinner,
  toast,
} from "../components/Common.js";
import * as I from "../components/Icons.js";

/** The recipe library: a list on the left, the chosen recipe on the right.
 *  It was one long column of every recipe drawn in full, which made finding
 *  one a scroll through all the others' charts. */
export function Recipes() {
  const [entries, setEntries] = useState<RecipeEntry[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = () =>
    api.recipes.list().then((r) => {
      setEntries(r.recipes);
      return r.recipes;
    });
  useEffect(() => {
    void refresh().catch((e) => setError(String(e)));
  }, []);

  const current = entries?.find((e) => e.id === selected) ?? entries?.[0] ?? null;

  const importFiles = (files: File[]) => {
    setBusy(true);
    setError("");
    void (async () => {
      try {
        let count = 0;
        let duplicates = 0;
        for (const f of files) {
          if (f.size > 1048576) throw new Error(`${f.name} is over 1 MB`);
          const r = await api.recipes.upload(await f.text());
          count += r.imported;
          duplicates += r.duplicates;
        }
        await refresh();
        toast(
          `Imported ${count}` + (duplicates > 0 ? ` · ${duplicates} already in the library` : ""),
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Recipes"
        count={entries?.length}
        description="The machine's recipe library. A machine linked with a device token (Account → Devices) reads and edits this list directly; files can still be imported by hand. The journal itself never connects to the machine."
      >
        <label className={cx(buttonClass("plain"), "cursor-pointer", busy && "pointer-events-none opacity-40")}>
          <I.Upload size={14} />
          {busy ? "Importing…" : "Import recipe files"}
          <input
            className="hidden"
            type="file"
            accept=".json,application/json"
            multiple
            disabled={busy}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              if (files.length > 0) importFiles(files);
            }}
          />
        </label>
      </PageHeader>

      {error !== "" && <ErrorNote>{error}</ErrorNote>}

      {entries === null ? (
        <Spinner />
      ) : entries.length === 0 ? (
        <Card>
          <Empty>
            No recipes stored yet. Export one from the machine's recipe screen and import the file
            here, or save one from any shot that carries it.
          </Empty>
        </Card>
      ) : (
        <div className="flex flex-wrap items-start gap-5">
          <nav
            aria-label="Recipe library"
            className="w-full overflow-hidden rounded-[14px] border border-line bg-card shadow-raised md:w-[340px] md:shrink-0"
          >
            {entries.map((e) => {
              const on = current?.id === e.id;
              return (
                <button
                  key={e.id}
                  type="button"
                  aria-current={on}
                  onClick={() => setSelected(e.id)}
                  className={cx(
                    "flex w-full flex-col gap-1 border-b border-line px-[18px] py-3.5 text-left last:border-0 transition-colors",
                    on ? "bg-accent/10 shadow-[inset_2px_0_0_var(--pc-accent)]" : "hover:bg-surface-2",
                  )}
                >
                  <span className="flex items-baseline justify-between gap-3 text-sm">
                    <span className={cx("truncate", on && "font-medium")}>{e.recipe.name}</span>
                    <span className={cx("shrink-0 font-mono text-xs", e.shot_count === 0 ? "text-faint" : "text-dim")}>
                      {e.shot_count} shot{e.shot_count === 1 ? "" : "s"}
                    </span>
                  </span>
                  <span className="font-mono text-xs text-dim">
                    {e.recipe.brew_c} °C · {e.recipe.target_g} g · {e.recipe.steps.length} step
                    {e.recipe.steps.length === 1 ? "" : "s"}
                  </span>
                </button>
              );
            })}
          </nav>

          {current !== null && (
            <article className="min-w-0 flex-1 basis-[480px] rounded-[14px] border border-line bg-card shadow-raised">
              <header className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-4">
                <div className="flex min-w-0 flex-col gap-1">
                  <h2 className="text-xl font-semibold tracking-[-0.015em]">{current.recipe.name}</h2>
                  <span className="font-mono text-xs text-dim">
                    {current.recipe.brew_c} °C · target {current.recipe.target_g} g · extraction
                    from step {current.recipe.extraction_step + 1}
                  </span>
                </div>
                <span className="flex-1" />
                {current.shot_count > 0 && (
                  <a
                    {...linkProps(`/shots?recipe=${current.content_hash}`)}
                    className={buttonClass("ghost", "sm")}
                  >
                    {current.shot_count} shot{current.shot_count === 1 ? " uses" : "s use"} it
                  </a>
                )}
                <Button size="sm" onClick={() => downloadRecipe(current.recipe)}>
                  <I.Download size={13} /> Export
                </Button>
                <Button
                  size="sm"
                  kind="danger"
                  disabled={busy}
                  onClick={() => {
                    if (
                      !confirm(
                        `Delete “${current.recipe.name}” from the library? Recorded shots keep their recipe.`,
                      )
                    )
                      return;
                    setBusy(true);
                    void api.recipes
                      .remove(current.id)
                      .then(refresh)
                      .then(() => {
                        setSelected(null);
                        toast("Recipe deleted");
                      })
                      .catch((e) => setError(String(e)))
                      .finally(() => setBusy(false));
                  }}
                >
                  Delete
                </Button>
              </header>
              <div className="p-5">
                <RecipeDetails recipe={current.recipe} />
              </div>
            </article>
          )}
        </div>
      )}
    </div>
  );
}
