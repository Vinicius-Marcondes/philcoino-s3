# One render target: the browser

`app/src` is a React SPA built by Vite, served from the machine's own flash. That is the only
client. There is no iOS app, no Android app and no React Native — see `docs/04-app.md`.

**Do not reintroduce `react-native`, `react-native-web`, `expo` or `expo-router`.** This tree
carried them until the native target was dropped, and the reasons it was dropped have not
changed: an iOS development build needs re-signing with a free Apple ID every seven days, which
is absurd for a control panel on a kitchen appliance, while the browser client costs nothing to
open and needs no signing. Adding the second target back means paying that again *and* going
back to expressing every screen in the intersection of two platforms.

So the vocabulary here is the DOM's. `div`, `span`, `button`, `input`, real CSS. If you find
yourself reaching for `StyleSheet`, `Platform.select`, array-style props or `hairlineWidth`, you
are writing for a runtime that is no longer here.

## Do not add a second UI

The original rule said: `src/api/types.ts` is hand-synced to exactly two places, `settings.tsx`
alone carries 28 config fields, and a hand-written web SPA would make that three places and 56
fields.

**That objection is spent, not overruled.** It was an argument against *forking* the screens
while the native app still existed. Dropping the native target removed the other copy, so the
SPA is the one UI rather than a second one, and the field count went back to 28.

What survives is the part that was always the real rule: **there is exactly one implementation of
each screen, and one copy of the wire types.** If a screen feels hard to express, change the
screen. Do not fork it, do not add a "simple" alternative panel, and do not add a fourth home for
the wire format.

**The Simple / Barista depth on Live is not a second panel, and the line is worth stating.** It
is ONE `Live` component in which a browser-only preference (`src/depth.ts`, `philcoino.depth`)
shows or hides detail cards and changes a few words. There is one copy of every control, one
data path and one place each behaviour lives. What would cross the line is a second component
that renders Live again for beginners, which is a fork however it is named. Keep depth to
showing and hiding:

- Barista only ever *adds* cards between ones Simple already shows. A depth that reorders or
  moves a control moves it under a thumb that already learned where it was.
- Nothing safety-relevant is depth-dependent: the shot slot, a fault, the connection lamp and
  SIMULATED.

## Display preferences stay in the browser

The shot graph's switches live in `localStorage` under `philcoino.chart`, the Live depth under
`philcoino.depth` and the theme under `philcoino.theme`, all following the `philcoino.host`
precedent in `store/machine.ts` — read synchronously at module load, every
access wrapped, because the accessor itself throws in some privacy modes.

They are **not** config fields, and that is deliberate: ten booleans on the wire would mean ten
new fields in three hand-synced places plus an NVS config migration, for something that has no
effect whatsoever on the machine. The rule is the split, not the mechanism — anything the
machine acts on goes through `/api/config`; anything only this browser cares about does not.

## The wire format is still hand-synced

`docs/03-api.md` **IS THE CONTRACT**. It is hand-synced to exactly two implementations: this
app's `src/api/types.ts` and the C serialiser in `firmware/components/api/json.c`. Change one,
change all three, in the same commit. There is no codegen.

`journal/` does **not** make that four and must never be allowed to: it consumes the CSV file
format, not the wire format, and it is forbidden from importing anything under `src/` or calling
the machine at all. See `journal/AGENTS.md`.

**This page may call the journal, and only in that direction.** `src/api/journal.ts` reads and
writes the recipe library and uploads a finished shot, with the device token the machine stores
(`GET /api/journal`). Its shapes are the journal's HTTP API written down there by hand — **not**
`types.ts`, and not an import from `journal/`, which this bundle must never contain. Always
`credentials: "omit"`. The firmware never calls out; the journal never calls in.

## The bundle stamps itself

`src/version.ts` exports `APP_VERSION`, injected by `vite.config.ts` as a compile-time constant in
the same way as `__MACHINE_HOST__`. Two places read it: the About card in `screens/Settings.tsx`,
and the shot CSV preamble.

**That is not decoration.** The machine serves this bundle from its own flash, and
`./pc deploy --web-only` updates it without touching the firmware — so a browser holding a cached
bundle is running neither the code you flashed nor anything you can identify. The About card shows
this build beside the firmware's, which is the only way to see that from inside the browser. A
version ending in `-dev` was built by a bare vite and stamped by nobody. See
`docs/08-releases.md`.

## `shotCsv.ts` now has a reader, in another project

**`LOG_COLUMNS` is no longer written for this tab alone.** `journal/shared/src/columns.ts` reads
these files back and keeps them for years — `docs/07-journal.md` explains why that does not cross
the "no shot history" non-goal, and `docs/06-roadmap.md` carries the argument next to the non-goal
itself.

What it means for edits here:

- **Adding a column is free.** That reader resolves columns by NAME and keeps ones it has never
  heard of, precisely so this file can grow without a coordinated release.
- **RENAMING a column, or changing its units, is not.** A rename reads over there as one column
  vanishing and another appearing; a unit change reads as nothing at all, and silently rescales
  every chart drawn from every file ever exported. Neither is detectable from the reading side.
  **Change `journal/shared/src/columns.ts` in the same commit**, and check
  `journal/shared/test/` still passes against the fixtures.
- **A new PREAMBLE key is the same as a new column, with one difference: it must be added to
  `META_KEYS` in `journal/shared/src/parseShotCsv.ts`.** Otherwise the reader files it under
  `config` and shows it as a machine setting. `app_version`, `firmware_version` and `taste` are
  all there for that reason. `taste` is written only when Live's result card got an answer, and
  the journal turns it into a tag.
- The distinction between `SERIES` and `LOG_COLUMNS` below is now mirrored over there as well —
  `columns.ts` records, `client/src/components/series.ts` draws. Do not collapse it in either
  place.

## Things that are load-bearing, not cosmetic

- **`Field` in `screens/Settings.tsx` is memoised and commits on BLUR, not per keystroke.** Both
  matter. Telemetry re-renders this screen at 10 Hz, and a controlled input re-rendered that
  often has its caret yanked back before the user can place it — you could not tap the end of a
  number to edit it, only select-all and retype. And every PATCH writes NVS, which stalls the
  flash cache. Blur is one write; a debounce would still be dozens. The `committers` map at the
  top of the file exists so the `onCommit` prop is stable and the memo actually holds.
- **`LiveWeight` in `screens/Scale.tsx` subscribes to telemetry itself** for the same reason: a
  screen-level subscription re-rendered the calibration input at 10 Hz.
- **The palette is CSS custom properties in `src/index.css`, not a hook.** It used to be
  `useTheme()`, which meant ~60 sites merging colours as inline objects and a re-render on a
  screen that already re-renders at 10 Hz. Nothing should read colour values in JS; use the
  `bg-*` / `text-*` / `border-*` utilities. A theme switch costs zero renders. Keep the two
  `theme-color` meta tags in `index.html` in step with the tokens.

  **The palette is the Philcoino design system's Walnut & Brass**
  (https://claude.ai/artifact/FruVmP5KtHuYstNnp4oyR7). This panel moved to it first; the journal
  follows in its own rollout, so for now the two differ in everything except the `--pc-chart-*`
  series. Those stay byte for byte the same as `journal/client/src/index.css` and move together
  when the journal does: a curve has to read the same on both pages.

  The token *names* did not change (the design's `surface` is this file's `card`), so the move
  was a change of values plus what the system added:

  - `accent-soft` and the `*-soft` status grounds;
  - `brass` / `brass-ink` / `brass-soft`, for identity only and never a state;
  - `on-warn`, the dark text on SIMULATED;
  - the `well` and `key` shadows;
  - `--radius-sm/md/lg` (10/16/24). These override Tailwind's own `rounded-sm/md/lg` on purpose,
    so use those three names for radii rather than pixel values.

  Plus this panel's own three: `hot` (heat: steam, the heater bar — orange, never red), and
  `go` / `stop` (the shot control and Clear fault, and nothing else). **Copied, not imported**:
  `journal/` must never enter this bundle. The *sizing* is not shared — readouts here are
  glance-sized.

  `components/Dial.tsx` draws the VU arc behind the hero figure with `stroke-*` / `fill-*`
  classes, so it names no colour either.

  **`components/ShotChart.tsx` is the one exception, and it is bounded.** uPlot strokes a
  canvas, and a canvas cannot be given a class — so it reads the `--pc-chart-*` tokens by NAME
  through `getComputedStyle` at construction, and rebuilds the instance when the theme on screen
  changes — `useResolvedTheme()`, not the OS media query, which would leave the old palette up
  after a switch by hand. The values still live only in `index.css`, which is the part of
  this rule that was ever load-bearing. Do not widen it: nothing else may read a colour, and no
  hex code belongs in a `.ts` or `.tsx` file.
- **The theme is an attribute, not a media query.** `src/theme.ts` sets `data-theme` on `<html>`
  from a Light / Dark / System choice in Settings → Display, kept in `localStorage` under
  `philcoino.theme` (a display preference, so never a config field — see above). The inline
  script in `index.html` sets it before first paint so a reload never flashes the wrong palette;
  it and `resolve()` in `theme.ts` must agree. The dark values exist once, under
  `:root[data-theme="dark"]`.
- **`ShotChart` never re-renders while a shot is running.** It renders one empty div and writes
  every sample straight into uPlot with `setData`, subscribing to `store/chart.ts` through a
  plain listener rather than a hook. That is `LiveWeight` taken to its conclusion, on the screen
  that can least afford another 10 Hz subscription. Routing the buffer through React state would
  undo it.
- **The shot buffer is not state and does not live in a store**, and the RECORDER runs at module
  scope whether or not a chart is mounted. `store/chart.ts` keeps both there for the same reason
  `machine.ts` keeps the socket and the retry timer there. Only the SWITCHES are store-backed,
  because Settings renders from those. That is what makes a graph living only inside an overlay
  safe: Live draws no chart at all, and opening the overlay ten seconds into an extraction still
  shows the curve from t = 0. Tie the buffer to a component's lifetime and that breaks silently —
  half a curve looks exactly like a whole one once the shot has ended.
- **The expanded overlay is the ONLY place the chart exists**, reached by the `shot graph` button
  on Live. There is no inline chart: it was removed after two passes of trying to make one readable
  on a phone, and every fix from those passes lives in the overlay now. Do not put a chart back on
  Live — a preview there is precisely the thing that was deleted.
- **That overlay carries the full START/STOP control, always mounted.** It mirrors
  the button on Live — same label, same tone, same brew-mode gate — rather than reimplementing it;
  two stop controls that behaved differently would be worse than one. It is always present rather
  than appearing when a shot starts, because a control that materialises on a state change moves
  the target under the user's thumb at the moment they are reaching for it. If the overlay grows
  more chrome, this button is the part that does not get traded away — leaving the overlay to
  reach a stop control now means leaving the graph entirely. Sideways it moves BESIDE the
  chart rather than under it — height is what a landscape phone is short of, and anything stacked
  there is paid for out of the plot. That box is sized by a fixed allowance, so anything else added
  inside it has to be reserved for or it clips the axis.
- **`store/chart.ts` carries TWO column tables and they are not one table.** `SERIES` says how a
  value is *drawn*; `LOG_COLUMNS` says how it is *recorded* for the CSV. They disagree on purpose
  — `heater` draws as a percentage and logs as the wire's 0–1 duty, `flow_gs` draws smoothed and
  logs both, and half the log columns are never drawn at all. Merging them means one of the two
  jobs quietly losing. The recorder fills both from the same frame in the same push, which is what
  keeps a row and a sample the same instant.
- **The recorder arms on the start edge when the graph switch is on OR the journal is linked**
  (`record()` in `store/chart.ts`). The second condition exists so Live's result card can save a
  shot for someone at Simple depth with the graph off. Do not move the check off the start edge:
  armed mid-shot is half a curve.
- **One upload state for the page, in `store/upload.ts`.** The result card and the overlay's
  `upload shot` both send the finished shot. With local state each, both could send, and the
  card's `taste=` line makes its bytes differ, so the journal's sha256 dedupe would keep two
  shots. The first send wins.
- **`save CSV` appears only when a shot has FINISHED** (`hasCompletedShot()`), never mid-shot: a
  file saved halfway through is half a shot that looks exactly like a whole one — the same
  confusion the start-edge arming rule exists to prevent. The export changes nothing about
  ephemerality: the buffer is still wiped on the next start edge and still dies with the page, and
  the machine still stores nothing. Persisting a shot anywhere — NVS, `localStorage`, an endpoint
  — is the "no shot history" non-goal, and `docs/06-roadmap.md` requires the argument be made
  before it is crossed again.
- **`net_g` in the export is LATCHED, not read live.** `store/chart.ts` freezes it 3 s after the
  ending, or the moment weight leaves the scale, and `net_at` in the preamble says which. The old
  code read `tel.shot.net_g` when the button was pressed — which is *after* the operator lifts the
  cup, so a shot that poured 30.2 g was filed as −296.5 g. The settle runs **above** the
  `if (!recording)` guard in `record()`, and that placement is the whole thing: below it, every
  post-ending frame returns before the drip is ever seen. `delivered_g` is still read live and
  should stay that way — the firmware freezes it at the ending.
- **`src/shotCsv.ts` holds the only `new Date()` in `app/src`, and it names a file.** Every clock
  the UI displays comes from telemetry, because the firmware owns the shot clock. Do not read the
  browser's clock for anything that renders, and do not "tidy" this one away — a downloads folder
  that sorts is the one thing telemetry cannot give, since `t` resets whenever the machine does.
- **`ShotChart` is handed only the series that are switched on**, and `buildData` must be given
  the identical filtered list. uPlot matches data columns to series POSITIONALLY, so handing the
  two different subsets makes every trace silently take another's colour and scale — a wrong chart
  that looks entirely plausible. The recorder still captures all nine either way; that is what
  keeps the per-series switches safe to flip mid-shot.
- **`DEFAULT_HOST` in `src/store/machine.ts` is `window.location.host`**, because the machine
  served the page. `vite.config.ts` proxies `/api` and `/ws` to the machine so this is true in
  development too — see below.
- **The saved host is read synchronously at module load.** There is no `hydrate()` step any more,
  and therefore no window in which the first connection attempt goes to the wrong host.
- **`noUncheckedIndexedAccess` is on** and `FAULTS` / `PHASE_TEXT` in `screens/Live.tsx` depend
  on it: they are `Record<string, …>` lookups over values the firmware chooses, and the
  `| undefined` is what forces the fallback text.

## The dev loop is asymmetric on purpose

`vite.config.ts` proxies **`/api` only**. The WebSocket goes straight to the machine. Do not
"tidy" this into one rule — each half was measured. Full detail in `docs/04-app.md`; the short
version:

- **REST is proxied** because the firmware sends no `Access-Control-*` headers, so a `localhost`
  page cannot read a direct response. Fix it here, never by adding CORS to the firmware.
- **The socket is not**, because WS is exempt from CORS and Vite's ws proxy cannot complete the
  ESP-IDF handshake (`write EPIPE`, client stuck in `CONNECTING`).
- **`VITE_MACHINE_HOST` overrides the machine's address** for both, because **Chrome will not
  resolve `.local` for a WebSocket** — Safari will. If the dot stays amber in Chrome, use the IP.
- **The proxy strips request headers by allowlist**, because `CONFIG_HTTPD_MAX_REQ_HDR_LEN` is
  1024 and Chrome's headers plus `x-forwarded-*` exceed it. The machine's complaint is swallowed
  by `refreshConfig()`, so the symptom is 28 silently empty Settings fields.

## Building

Use `./pc` at the repo root, not raw vite/idf commands — `./pc help`.

`./pc dev` runs the UI against the real machine with hot reload and no flashing. That is the
fastest loop, and it needs no board attached beyond the machine being on the network.

**Compiling the bundle and flashing are separate steps, in that order.** `./pc firmware` packs
whatever is already in `firmware/web/` — it does not run vite. After changing anything here, use
`./pc deploy` or `./pc build`.

Typecheck is the only automated gate: `bun run tsc` (or `./pc check`) must stay clean under
`strict`. There are no tests in this directory, so anything you change is verified by running it.

Four runtime dependencies now: `react`, `react-dom`, `zustand` and `uplot`. uPlot ships JS and
CSS only — no wasm, no worker chunk — which matters because **`web_ui.c` serves from a fixed
content-type table**. After adding any dependency, check `firmware/web/` still contains nothing
but `.js.gz`, `.css.gz`, `.html.gz`, the favicon and the two fonts.

**The fonts are files in `src/fonts/`, not a dependency.** Bricolage Grotesque and JetBrains
Mono, Latin subset, weight axis only, copied from `@fontsource-variable` 5.3.0 with their licence
(`src/fonts/OFL.txt`). The packages ship every subset — cyrillic, vietnamese, latin-ext — and the
machine has a 2 MB partition and no use for them. The two Latin files are ~81 KB together.
Bricolage's optical-size file would be 77 KB on its own and was not worth it.

`.woff2` is in `web_ui.c`'s table as `font/woff2`, and `build-web.sh` leaves it uncompressed, as
it does images. The two canvases (`ShotChart`, `RecipeChart`) name the mono face by string,
because a canvas cannot inherit a font, so a font change touches them too.

Measured with Walnut & Brass: 210 KB across 7 files, 10 % of the partition (174 KB, 8 %, before).
