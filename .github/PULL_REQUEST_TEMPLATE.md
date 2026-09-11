## What this is for

<!-- What the branch changes, and why it was worth doing. One or two paragraphs.
     Not a copy of the commit bodies — link to them if the detail lives there. -->

## Verified

<!-- What you actually ran, and what you did NOT. Be exact about the difference.

     Several docs in this repo carry explicit "not yet run on hardware" markers.
     A PR that quietly drops that distinction is how one of them becomes wrong. -->

- [ ] `./pc test` — host ctest suite
- [ ] `./pc check` — app typecheck
- [ ] `./pc journal check` / `./pc journal test` — if `journal/` is touched
- [ ] `./pc build` — web bundle and firmware both compile
- [ ] Run on real hardware

**Not verified:**

<!-- Say so plainly. "Not flashed" / "simulator only" / "not seen in a browser". -->

## Things that must move together

<!-- Tick only what applies; delete the rest. Each is an invariant in AGENTS.md. -->

- [ ] **Wire format** — `docs/03-api.md`, `firmware/components/api/json.c` and
      `app/src/api/types.ts` all updated
- [ ] **Shot CSV** — a column was **renamed** or its **units changed**, and both
      `app/src/shotCsv.ts` and `journal/shared/` are updated
- [ ] **Behaviour changed** — the doc in `docs/` changed in the same commit
- [ ] **Ported from Gaggiuino** — attribution and the CC BY-NC notice are in place,
      and the deviation is recorded in `docs/05-control.md`

## Look at this first

<!-- Where a reviewer's attention is best spent. The mains path, the control law,
     an interlock, a migration — say which and why. -->
