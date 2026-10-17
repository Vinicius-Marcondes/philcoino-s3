# 10 — Recipes

Recipes are files describing a shot. The machine keeps a single execution copy in RAM; it has no
recipe library and writes no recipe to NVS. **Where the library lives depends on whether the
machine is linked to the journal** (Settings → Journal, stored by `PUT /api/journal`):

- **Linked: the journal is the source of truth.** The panel lists, creates, edits (`PUT`) and
  deletes recipes there with the device token. It keeps the last synced copy under
  `philcoino.recipes.journal` so a shot can still be pulled with the journal unreachable; that copy
  is **read-only** until a sync succeeds, which a reconnect retries. Browser recipes the journal
  lacks are offered for upload (or discard), and are never overwritten by linking. A browser
  recipe the journal holds is handed over: the first sync that finds it there drops it from
  `philcoino.recipes`. Keeping it meant deleting the journal's copy from the panel brought the
  hidden browser original back as "not in the journal".
- **Not linked: browser-owned, as before.** The library lives under `philcoino.recipes`; clearing
  site data removes it. Export files to retain it, or link the journal.

The two keys are separate on purpose: linking must not destroy browser recipes nobody has uploaded,
and unlinking hands back the browser recipes the journal never took. The selection is kept per library.

## Editing and execution

The Recipes tab creates, duplicates, edits, reorders, imports, exports and deletes recipes.
The editor draws the recipe as a graph — target pressure and target pump flow against time,
limits dotted, one band per step — redrawn as edits settle, and the journal draws the same graph
on its library and on each shot's executed recipe. See "The recipe graph" below.
Live selects one; Machine settings selects the existing fixed profile. Selecting a recipe prepares its
temperature with no further step: in brew mode at once, and outside it the moment the machine
enters brew. The page re-applies it because the firmware clears the override on every mode
change, and it tries once per mode, recipe and temperature, so a refused request is not retried
at telemetry rate. There is no Prepare button any more; Clear (or selecting Machine settings)
drops the override. Starting always submits the complete saved recipe and applies its
temperature. Unsaved edits never affect a running shot. Preparing neither enters brew nor starts
the pump, and it only happens while a page is open: the machine itself still keeps no
selection.

A recipe has one brew temperature and target yield, and 1–16 steps. The first extraction step
is an explicit zero-based index: everything before it is preinfusion. Each step controls
pressure in bar, modelled pump flow in ml/s, or a pump-off soak. A pressure step can limit flow;
a flow step can limit pressure. Zero limit means unrestricted. There is no cup-flow controller.

Targets can rise or fall from an explicit start or the measured value on entry. Curves retain
Gaggiuino's numbering: 0 ease-in-out, 1 ease-in, 2 ease-out, 3 linear, 4 instant. Zero ramp time
is instant. Ramps hold their final target until a transition condition fires.

Conditions are OR: the first satisfied condition advances the step. Time is step-relative.
Two conditions read the scale, both in disturbance-filtered delivered grams: `weight_g` counts
from the start of the shot, `step_weight_g` from entry to this step. Volume is modelled pump
volume since step entry. Pressure/flow thresholds use smoothed readings, strictly above/below;
the flow ones are **modelled pump flow**, not what reaches the cup. Both weights are strictly
greater-than; time and volume use greater-than-or-equal. Zero disables a condition.
Intermediate steps need at least one condition; the final step may have none and then holds
until target yield. The editor groups the conditions by what they measure — scale, time,
pressure, pump — because one flat grid put cup grams next to pump millilitres.

The shot ends at target yield (with the existing drip allowance) or final-step completion.
The latter reports `recipe_complete`, a normal ending. Existing timeout, scale-stall,
no-progress, manual stop and fault endings remain. The 60 s ceiling is not editable.

## File contract, versions 1 and 2

One UTF-8 JSON object per recipe, below 16 KiB encoded. All fields below are required; absent
conditions are represented by zero. Numeric recipe values are normalized to three decimal
places in browser/journal files and execution snapshots. Identity is a nonempty opaque string.
Names and ids allow 63 UTF-8 bytes, notes 255; NUL is forbidden.

```json
{
  "format": "philcoino.recipe",
  "version": 1,
  "id": "example-declining",
  "name": "Declining pressure",
  "notes": "Example, not a hardware-validated preset",
  "brew_c": 93,
  "target_g": 36,
  "extraction_step": 0,
  "steps": [{
    "name": "Extract",
    "mode": "pressure",
    "start": 9,
    "target": 6,
    "ramp_s": 20,
    "curve": 3,
    "limit": 0,
    "until": {
      "time_s": 30,
      "weight_g": 0,
      "pressure_above": 0,
      "pressure_below": 0,
      "flow_above": 0,
      "flow_below": 0,
      "volume_ml": 0
    }
  }]
}
```

**Version 2** differs in one key: a step's `until` may carry `step_weight_g` (0–200 g, above
zero). There is exactly one spelling of each recipe, because the journal matches shots to
recipes by a hash of the content and two spellings of one recipe would hash apart:

- version 1 never carries `step_weight_g`; a v1 file that does is rejected;
- version 2 carries it only on steps where it is nonzero — an explicit `0` is rejected — and at
  least one step must carry it; a v2 with none is rejected;
- writers pick the version from the content: the app's editor, `json_recipe()` on the machine.

Adding the key to every file instead would have re-hashed every recipe already stored and cut
every recorded shot off from its library entry. This way a v1 file hashes exactly as it always
did, and a build that predates step weight **rejects** a recipe using it rather than silently
running it without the condition. The library wrapper stays `philcoino.recipes` version 1; it
may hold recipes of either version.

`start: null` means measured at entry. Temperatures span 20–100 °C, yield 0.1–200 g,
pressure targets/limits/thresholds 0–10 bar, flow values 0–15 ml/s, time/ramp 0–60 s, and
step volume 0–1000 ml. Soak requires target, limit and ramp to be zero. Extraction index and
curve must be integers. Empty lists, non-finite numbers and unknown versions are rejected.

Library files wrap recipes as `{"format":"philcoino.recipes","version":1,"recipes":[...]}`,
up to 256 recipes and 1 MiB. Import validates the whole file before saving. Identical contents
are skipped; reused ids with different contents become separate browser copies. Journal
matching uses SHA-256 over canonical content excluding id, so copies associate with the same
shots. This is a Philcoino file format, not a Gaggiuino import format.

The app and journal have independent validators of this FILE contract. Journal never imports
`app/src` or machine telemetry types. Shared fixtures/tests and this document define the seam.

## Recording and journal

At the shot start edge, the browser fetches the firmware execution copy and checks its shot
sequence before attaching it to the recorder. It never substitutes a possibly edited local
recipe. The CSV preamble carries `recipe_json=<compact JSON>` on a single comment line. If
retrieval failed, it explicitly says `recipe_json=unavailable`. Existing start-edge recording
rules still prevent exporting a page loaded halfway through a shot as a complete shot.

CSV appends `step_index` (zero-based; -1 for legacy) and `flow_target_mls`. Existing numeric
columns and units are unchanged. Both are **first-class sample columns in the journal** as of
`journal-v0.2.0` — `shared/src/columns.ts` knows them and `shot_samples` stores them, rather
than the lenient reader keeping them in `extra`. They landed in `extra` for one release, which
is what leniency is for; `extra` remains the landing place for whatever the writer adds next.
Recipe step indices determine the extraction timing boundary, including a boundary that starts
with soak; pressure/flow averages still exclude pump-off soak samples. A file carrying a recipe
snapshot but no step column falls back to the phase column — `stepIndexOf()` in
`parseShotCsv.ts` reads an absent column as absent rather than as a row of nulls, which is not
the same thing. Recipe JSON is parsed separately from whitespace-separated config tokens, so
spaces or equals signs in notes cannot fabricate settings.

Journal stores the snapshot and content hash on the shot, separately from its recipe library.
Deleting a library entry leaves every shot intact. Importing the matching file later restores
its association by content. Shot details can export the executed recipe or save it to the
library. Reingest reconstructs snapshots from raw CSV. Old files have no snapshot; unsupported
snapshots produce a warning while their original CSV remains preserved.

## Control differences and verification

The executor and flow law follow Gaggiuino `release/stm32-blackpill`, specifically
`lib/Common/profiling_phases.{h,cpp}` and `src/peripherals/pump.cpp` (CC BY-NC 4.0).
Our bounded C array replaces their vector; an iterative transition loop replaces recursion.
We retain our filtered weight, drip allowance and 60 s ceiling. Explicit zero ramp starts are
supported, rather than upstream's nonpositive-start sentinel — `start: 0` and `start: null`
stay distinguishable, but a **pressure** step's anchor is floored at `RAMP_MIN_BAR` (0.05 bar),
measured or explicit. Zero is `machine.c`'s open-loop sentinel, so an anchor there disarms the
pressure loop for the first ticks of the very ramp that exists to soften the start, and with the
stock `pressure_offset_bar` of −1.0 a group at rest reads negative and lands on it every time.
0.05 bar is far below anything the group resolves, so the floor costs nothing physically. Only
the floor is applied, not `ramp_setpoint()`'s upward clamp: a recipe step must be able to ramp
down, and that clamp would turn 9 → 4 bar into a step at 4. Flow steps keep a genuine zero.
Pressure/flow recipe execution
requires pressure and scale feedback; sensor loss ends the recipe, unlike legacy open-loop
fallback. Pump task cuts output on pressure loss and latches even a one-tick dropout until the slower
shot task reports it. Recovery cannot silently resume a recipe.

Extraction's no-progress window survives step transitions. Pump-off soak pauses the remaining
window; it does not renew it. Before the extraction boundary, preinfusion remains exempt.
The scale-stall check and global ceiling apply even during soak. Recipe execution retains
pressure taper, fault interlocks, actuator deadmen and the IRAM zero-cross path.

The documented pump minimum can latch low-flow requests off. Recipe selection explicitly
shows this limitation; it never changes pump limits or calibration. Modelled flow is not cup
flow, especially below the shower spring's opening pressure. Recipe heater feed-forward uses
observed applied pump duty, because recipe commands have no open-loop percentage.

The recipe reaches the control task through a single staging slot rather than inside the command
union. A `recipe_t` is ~2.2 KB, and carrying it by value made every queue item that size — ~18 KB
of internal DRAM reserved at boot, and a 2.2 KB memcpy to post an eight-byte mode change.
`machine_post_recipe()` claims the slot, copies once, and queues a payload-free command; a second
start while one is in flight answers 409. The execution copy is published under a seqlock rather
than the control spinlock, because that spinlock is contended by the zero-cross ISR and the
reader is a `GET /api/shot/recipe` the browser fires on the shot start edge.

## The recipe graph

`recipePreview.ts` turns a recipe into the curve it asks for; the app and the journal each keep
a copy (the journal may not import `app/src`), and the journal's carries the tests. It is the
plan, not a prediction of the shot:

- a step that ends on **time alone** is drawn to scale;
- any other step ends on something the puck decides — grams, bar, pump flow, pumped volume —
  so it gets a nominal width (4 s, or its ramp if longer; 8 s for a final step holding to
  target yield), is **hatched**, and its duration is prefixed `≈`. Drawing it as if timed
  would promise a shot the machine never runs;
- a measured start (`start: null`) is drawn from the previous step's target, as if it had
  been met. The machine reads the real value, floored as described below for pressure;
- soak draws no target at all — the pump is off, and a line at zero would read as a command;
- ramps use a TypeScript port of `pressure_ramp.c`, curve numbering and exponent included.

## Compared with upstream

Reviewed against `release/stm32-blackpill` `profiling_phases.{h,cpp}` and the profile builder in
`gaggiuino.ino`. At parity: pressure and flow phases (plus our explicit soak), the five curves,
the restriction (`limit`), every per-phase stop condition — time, weight, pressure above/below,
pump flow above/below, water pumped in phase — OR semantics and chained transitions.

- **Profile graph.** Upstream's web UI previews a profile; so do we now.
- **Step weight** is ours, not upstream's: their per-phase `weight` is shot-cumulative only.
- **Scale flow is not a condition in either.** `PhaseStopConditions::isReached()` computes a
  `flow` from `smoothedWeightFlow` and never uses it; their flow thresholds read pump flow, as
  ours do. Nothing is missing here, and nothing was added.
- **Global weight stop.** Upstream predicts the stop with `predictTargerAchieved()` — stop when
  the current weight flow would reach target within 0.5 s. We keep the tuned `stop_lead_g` drip
  allowance. Switching is a change to the yield stop, and it needs its own hardware session.
- **Global `waterPumped` cap** is not ported. The 60 s ceiling and the no-progress window
  already end the runaway it guards against.
- **Builder presets** — basket prefill (7 ml/s until above 0.1 bar), soak that keeps a pressure
  or a flow, the automatic ramp phase — are not separate features here, because each one is
  expressible as recipe steps: a flow step with `pressure_above: 0.1`, a pressure or flow step
  in place of a pump-off soak, and a step with a ramp.

Host tests cover transitions, ramps, the pressure anchor floor, wraparound, filtered weight
stop, step weight (counted from entry, re-captured on chained transitions), sensor loss,
progress windows, soak and timeout. Journal tests cover files, invalid input, matching,
immutable snapshots, the one-spelling rule for versions 1 and 2, and the graph's timing and
ramps. **Not yet run on hardware:** recipe tracking, step-weight transitions on a real pull,
pressure-cap handover, temperature recovery, and low-flow performance require supervised
commissioning. Firmware and web builds are separate deployment artifacts; install both together
when enabling recipes.