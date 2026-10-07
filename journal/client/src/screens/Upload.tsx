import { useCallback, useRef, useState } from "react";
import type { UploadResponse } from "shared";

import { api } from "../api/client.js";
import { linkProps } from "../router.js";
import { buttonClass, cx, ErrorNote, PageHeader } from "../components/Common.js";
import * as I from "../components/Icons.js";

export function Upload() {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(0);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<UploadResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = useCallback((files: File[]) => {
    if (files.length === 0) return;
    setBusy(true);
    setError(null);
    api.shots
      .upload(files)
      .then(setResult)
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  }, []);

  return (
    <div className="mx-auto flex max-w-[840px] flex-col gap-6">
      <PageHeader
        title="Import shots"
        description={
          <>
            Drop the CSVs the machine's <strong className="font-medium text-text">Save CSV</strong>{" "}
            button wrote. Re-dropping a whole folder is safe — files already here are recognised by
            their contents and reported as already in.
          </>
        }
      />

      {/* A button, so it is reachable by keyboard and announced as an action;
          the drop handlers ride on it. `over` counts enter/leave pairs because
          dragleave fires when the pointer crosses into a child element. */}
      <button
        type="button"
        onDragEnter={(e) => {
          e.preventDefault();
          setOver((n) => n + 1);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={() => setOver((n) => Math.max(0, n - 1))}
        onDrop={(e) => {
          e.preventDefault();
          setOver(0);
          /* No filtering by MIME type. A .csv arriving from iCloud Drive has an
           * EMPTY `type`, so a filter on "text/csv" silently drops exactly the
           * files a phone hands over. The server is the thing that decides
           * whether a file is a shot, and it says why when it is not. */
          send([...e.dataTransfer.files]);
        }}
        onClick={() => input.current?.click()}
        disabled={busy}
        className={cx(
          "flex min-h-[220px] flex-col items-center justify-center gap-3 rounded-2xl border-[1.5px] border-dashed px-6 py-10 text-center transition-colors",
          over > 0
            ? "border-accent bg-accent/10"
            : "border-line-strong bg-card hover:border-accent hover:bg-accent/5",
        )}
      >
        <span
          className={cx(
            "flex h-[52px] w-[52px] items-center justify-center rounded-[14px] border border-line bg-card shadow-raised text-accent",
            busy && "animate-pulse",
          )}
        >
          <I.File size={22} />
        </span>
        <span className="text-base font-medium">
          {busy ? "Reading…" : over > 0 ? "Release to import" : "Drop shot CSVs here"}
        </span>
        <span className="text-[13px] text-dim">
          or <span className="text-accent underline underline-offset-[3px]">choose files</span> ·
          one file or a whole folder's worth
        </span>
        <input
          ref={input}
          type="file"
          multiple
          /* A hint to the file picker, not a gate: see the drop handler. */
          accept=".csv,text/csv"
          className="hidden"
          onChange={(e) => {
            send([...(e.target.files ?? [])]);
            /* So choosing the same file twice in a row fires again — without
             * this the input's value is unchanged and onChange never runs, and
             * a re-upload after fixing something looks like a dead button. */
            e.target.value = "";
          }}
        />
      </button>

      {error !== null && <ErrorNote>{error}</ErrorNote>}

      {result !== null && <Result result={result} />}

      <ol className="grid gap-3 sm:grid-cols-3">
        {[
          ["Pull the shot", "The machine's graph shows Save CSV once the shot ends."],
          ["Drop it here", "The date comes from the filename — keep the name the machine gave it."],
          ["Write it up", "Bean, grind and taste: the half the machine can't see."],
        ].map(([t, d], i) => (
          <li key={t} className="flex flex-col gap-1.5 rounded-xl border border-line p-4">
            <span className="font-mono text-[11px] text-accent">{String(i + 1).padStart(2, "0")}</span>
            <span className="text-sm font-medium">{t}</span>
            <span className="text-[13px] leading-relaxed text-dim">{d}</span>
          </li>
        ))}
      </ol>
      <p className="text-xs leading-relaxed text-faint">
        A renamed file falls back to its modified time, and the shot says so — a wrong date is
        invisible on a chart of shots over time.
      </p>
    </div>
  );
}

function Result({ result }: { result: UploadResponse }) {
  const total = Math.max(result.results.length, 1);
  const imported = result.results.filter((r) => r.outcome === "imported" && r.id !== null);

  return (
    <section
      aria-labelledby="res"
      className="overflow-hidden rounded-[14px] border border-line bg-card shadow-raised"
    >
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-5 py-3.5">
        <h2 id="res" className="text-[15px] font-semibold">
          Import
        </h2>
        <span className="text-[13px] text-ok-ink">
          <span className="font-mono font-medium">{result.imported}</span> imported
        </span>
        <span className="text-[13px] text-dim">
          <span className="font-mono font-medium">{result.duplicates}</span> already here
        </span>
        {result.errors > 0 && (
          <span className="text-[13px] text-bad-ink">
            <span className="font-mono font-medium">{result.errors}</span> failed
          </span>
        )}
        <div className="flex h-1.5 min-w-[120px] flex-1 overflow-hidden rounded-full bg-sunken">
          <span className="bg-ok" style={{ width: `${(result.imported / total) * 100}%` }} />
          <span className="bg-line-strong" style={{ width: `${(result.duplicates / total) * 100}%` }} />
          <span className="bg-bad" style={{ width: `${(result.errors / total) * 100}%` }} />
        </div>
      </header>
      <ul>
        {result.results.map((r) => (
          <li key={r.filename} className="flex items-start gap-3 border-b border-line px-5 py-3 last:border-0">
            <span
              className={cx(
                "mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full",
                r.outcome === "imported" && "bg-ok/10 text-ok",
                r.outcome === "duplicate" && "bg-sunken text-dim",
                r.outcome === "error" && "bg-bad/10 text-bad",
              )}
              aria-label={r.outcome}
            >
              {r.outcome === "imported" ? (
                <I.Check size={11} />
              ) : r.outcome === "duplicate" ? (
                <I.Minus size={11} />
              ) : (
                <I.Close size={10} />
              )}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              {r.id === null ? (
                <span className="break-all font-mono text-[13px] text-dim">{r.filename}</span>
              ) : (
                <a
                  {...linkProps(`/shots/${r.id}`)}
                  className="break-all font-mono text-[13px] text-text hover:text-accent"
                >
                  {r.filename}
                </a>
              )}
              {r.message !== null && r.outcome === "error" && (
                <span className="text-xs text-bad-ink">{r.message}</span>
              )}
              {r.warnings.map((w) => (
                <span key={w} className="text-xs text-warn-ink">
                  {w}
                </span>
              ))}
            </div>
            <span
              className={cx(
                "shrink-0 text-xs",
                r.outcome === "error" ? "text-bad-ink" : "text-faint",
              )}
            >
              {r.outcome === "duplicate" ? "already in" : r.outcome === "error" ? "failed" : ""}
            </span>
          </li>
        ))}
      </ul>
      {imported.length > 0 && (
        <footer className="flex flex-wrap items-center gap-3 border-t border-line bg-surface-2 px-5 py-3.5">
          <span className="text-[13px] text-dim">
            {imported.length === 1 ? "The new shot has" : `${imported.length} new shots have`} no
            notes yet.
          </span>
          <span className="flex-1" />
          <a {...linkProps("/shots?show=unjournaled")} className={buttonClass("plain")}>
            View in shots
          </a>
          {/* Straight into the first of them; "Next shot" on the save bar and
              J/K carry on from there without a trip back to the list. */}
          <a {...linkProps(`/shots/${imported[0]!.id}`)} className={buttonClass("accent")}>
            Journal them now <I.ChevronRight size={12} />
          </a>
        </footer>
      )}
    </section>
  );
}
