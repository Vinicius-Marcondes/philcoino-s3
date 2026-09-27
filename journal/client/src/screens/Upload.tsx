import { useCallback, useRef, useState } from "react";
import type { UploadResponse } from "shared";

import { api } from "../api/client.js";
import { withBase } from "../base.js";
import { Button, Card, cx, ErrorNote, Link } from "../components/Common.js";

export function Upload() {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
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
    <div className="mx-auto max-w-3xl space-y-4">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          /* No filtering by MIME type. A .csv arriving from iCloud Drive has an
           * EMPTY `type`, so a filter on "text/csv" silently drops exactly the
           * files a phone hands over. The server is the thing that decides
           * whether a file is a shot, and it says why when it is not. */
          send([...e.dataTransfer.files]);
        }}
        onClick={() => input.current?.click()}
        className={cx(
          "cursor-pointer rounded-xl border-2 border-dashed px-6 py-14 text-center transition-colors",
          over ? "border-accent bg-accent/5" : "border-line hover:border-dim",
        )}
      >
        <div className="text-sm font-medium">
          {busy ? "reading…" : "Drop shot CSVs here"}
        </div>
        <div className="mt-1 text-xs text-dim">
          one file or a whole folder's worth — or click to choose
        </div>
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
      </div>

      {error !== null && <ErrorNote>{error}</ErrorNote>}

      {result !== null && (
        <Card
          title="result"
          right={
            <span className="text-xs text-dim">
              {result.imported} imported · {result.duplicates} already here ·{" "}
              {result.errors} failed
            </span>
          }
        >
          <ul className="divide-y divide-line">
            {result.results.map((r) => (
              <li key={r.filename} className="px-4 py-2.5 text-sm">
                <div className="flex items-baseline gap-2">
                  <span
                    className={cx(
                      "w-20 shrink-0 text-xs font-medium",
                      r.outcome === "imported" && "text-ok",
                      r.outcome === "duplicate" && "text-dim",
                      r.outcome === "error" && "text-bad",
                    )}
                  >
                    {r.outcome === "duplicate" ? "already in" : r.outcome}
                  </span>
                  {r.id === null ? (
                    <span className="font-mono text-xs">{r.filename}</span>
                  ) : (
                    <Link to={`/shots/${r.id}`} className="font-mono text-xs">
                      {r.filename}
                    </Link>
                  )}
                </div>
                {r.message !== null && r.outcome === "error" && (
                  <p className="mt-1 pl-22 text-xs text-bad">{r.message}</p>
                )}
                {r.warnings.map((w) => (
                  <p key={w} className="mt-1 pl-22 text-xs text-warn">
                    {w}
                  </p>
                ))}
              </li>
            ))}
          </ul>
          {result.imported > 0 && (
            <div className="border-t border-line px-4 py-2.5">
              <Button kind="accent" onClick={() => (window.location.href = withBase("/shots"))}>
                see them
              </Button>
            </div>
          )}
        </Card>
      )}

      <Card title="where these come from">
        <div className="space-y-2 px-4 py-3 text-sm text-dim">
          <p>
            The machine's shot graph has a <strong className="text-text">save CSV</strong> button
            that appears once a shot has finished. It writes one file per shot into your downloads
            folder. Those are what this reads.
          </p>
          <p>
            Uploading the same file twice is safe — files are matched on their contents, so a
            repeat is reported as <em>already in</em> rather than filed a second time. That makes
            re-dropping a whole folder the normal way to catch up.
          </p>
          <p>
            The date comes from the filename. If you have renamed a file, the journal falls back to
            its modified time and says so on the shot, because a wrong date is invisible on a chart
            of shots over time.
          </p>
        </div>
      </Card>
    </div>
  );
}
