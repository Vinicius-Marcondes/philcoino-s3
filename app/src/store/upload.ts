/* Sending the finished shot to the journal — one state for the whole page.
 *
 * Two controls can send it: Live's result card (one tap, with how it tasted)
 * and the Upload button in the graph overlay. They used to be one, holding its
 * state locally. With two, local state would let both send — and they would
 * send DIFFERENT bytes, because the card adds a `taste=` line the overlay does
 * not. The journal deduplicates by sha256, so that pair would arrive as two
 * shots. Here the first send wins and the other control reports it.
 *
 * Like the buffer it sends, this lives no longer than the shot: it clears when
 * the recorder holds no finished shot any more — the next start edge — and
 * nothing is kept anywhere (the "no shot history" non-goal, docs/06-roadmap.md).
 */

import { create } from "zustand";

import { journal, linked } from "../api/journal";
import { buildShotCsv, shotFilename, type Taste } from "../shotCsv";
import { hasCompletedShot, subscribeChart } from "./chart";
import { useRecipes } from "./recipes";

export interface Upload {
  state: "busy" | "done" | "dupe" | "error";
  /** Why it failed, in the journal's words where it gave any. */
  text?: string;
  /** What was sent with it, so the card can say it back. */
  taste?: Taste;
}

interface UploadStore {
  upload: Upload | null;
  /** Send the finished shot, with an answer or without. A no-op while a send
   *  is in flight or once one has landed; an error may be retried. */
  send: (taste?: Taste) => void;
}

export const useUpload = create<UploadStore>((set, get) => ({
  upload: null,
  send: (taste) => {
    const now = get().upload;
    if (now && now.state !== "error") return;
    const link = useRecipes.getState().link;
    if (!linked(link) || !hasCompletedShot()) return;

    set({ upload: { state: "busy", taste } });
    /* Named at the press, exactly as the download is: shotFilename() reads the
     * clock, and the file name is the journal's only record of when. */
    journal
      .uploadShot(link, buildShotCsv(taste), shotFilename())
      .then((r) => {
        const row = r.results[0];
        if (row?.outcome === "error") {
          set({ upload: { state: "error", text: row.message ?? "the journal could not read it", taste } });
        } else {
          set({ upload: { state: row?.outcome === "duplicate" ? "dupe" : "done", taste } });
        }
      })
      .catch((e: unknown) =>
        set({ upload: { state: "error", text: e instanceof Error ? e.message : "upload failed", taste } }),
      );
  },
}));

/* Cleared when the buffer stops holding a finished shot — the next start edge —
 * so a new shot's controls never report the last one's "uploaded". */
subscribeChart(() => {
  if (!hasCompletedShot() && useUpload.getState().upload !== null) useUpload.setState({ upload: null });
});
