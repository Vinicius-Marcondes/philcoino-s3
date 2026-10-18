# 04 — Web client

React 19.2 + TypeScript, built by Vite, styled with Tailwind, served by the machine from its own
flash. **One client and one render target: the browser.** There is no iOS app and no Android app.

> **The original three screens were verified on the machine.** The Recipes screen and
> recipe execution have automated checks but await browser/hardware commissioning. Pushed with `./pc ota --web-only`; all three
> screens render against live telemetry, Settings reads all 28 fields, and the operator has
> confirmed a field edit commits on blur and round-trips through `PATCH /api/config`. `app/`
> builds in well under a second and typechecks under `strict`.
>
> Two **firmware** checks carry over from M9 — see *Verifying on the machine* below. Neither is
> about this client.

Deliberately plain. This is a control panel for one machine, used by one person, standing in a
kitchen. It needs to be legible at a glance and it needs to not lie about the machine's state.

## Why the browser, and only the browser

This app was originally an Expo project rendering to iOS **and** the browser from one source
through `react-native-web`, and that was a deliberate decision — see M9 in
[06-roadmap](06-roadmap.md). It was reversed just as deliberately.

What killed it was signing. The app needed a development build rather than Expo Go — Expo Go is a
fixed binary and cannot carry the two Info.plist keys a `.local` connection needs — and on a free
Apple ID a development build's provisioning profile **expires every seven days**. A control
panel for a kitchen appliance that stops working weekly unless you re-run a build is not a
control panel. Meanwhile the browser client is served by the machine itself over the LAN, opens
from a bookmark, and needs no signing, no store, and no Apple ID at all.

The cost of keeping both was also real and ongoing: every screen had to be expressed in the
intersection of two platforms, which is what kept charts, SVG and animation out of the project.
Dropping the native half means the remaining client can simply be a web page — and it got
smaller doing it, from **328 KB in 21 files to 75 KB in 5**.

What did *not* change: the wire contract, the store, the reconnect logic and the number
formatting all came across untouched. See [03-api](03-api.md), which is client-agnostic.

## Discovery and connection

**Nothing to discover.** The machine serves the page, so the browser already knows the host it
loaded from and `DEFAULT_HOST` is simply `window.location.host`. There is no mDNS resolution to
get wrong, no permission prompt, and a raw IP address works for free.

### Host override

The host is still a **persisted, user-editable field**, stored in `localStorage` under
`philcoino.host` and read synchronously at module load — so there is no window in which the first
connection attempt goes to the default while a saved value is still loading.

It is now a fallback rather than a routine need: the only reason to touch it is to point the page
at a different machine, or to work around a `.local` name that does not resolve on a particular
client.

> **Measured against the real device during M0, and still worth knowing:** `.local` resolution is
> resolver-specific, not universal. `curl` and macOS resolve `philcoino-s3.local` fine because
> they call `getaddrinfo`, but **Bun's WebSocket client silently fails** on it — it uses its own
> resolver, never consults mDNS, and the socket simply never opens with no error.
> `scripts/ws-probe.ts` works around this by resolving with `dns.lookup()` first and connecting
> by IP.
>
> This no longer affects the served page, which never resolves a name at all. It still applies to
> the bench harnesses in `scripts/`, and to the dev proxy below. The general lesson holds: "the
> hostname doesn't work" usually means the *client's* resolver, not a broken device — try the IP
> before suspecting the firmware.

### The dev loop, and the three things it taught us

`vite.config.ts` proxies **`/api` only**, which makes REST same-origin exactly as it is in
production. Everything below was measured against the live machine, not reasoned about.

**1. REST must be proxied.** The firmware sends no `Access-Control-*` headers at all, so a page
on `localhost` calling the machine directly gets every REST response withheld by the browser.
The fix belongs in the dev server, not in `web_ui.c`: adding CORS to the firmware would widen its
surface for a development convenience.

**2. The WebSocket must NOT be proxied, and does not need to be.** WS is exempt from CORS, so the
socket never needed a proxy — and Vite's cannot complete the ESP-IDF handshake anyway: the upgrade
dies with `write EPIPE` and the client sits in `CONNECTING` forever, while the same socket opened
straight at the machine streams telemetry fine (`bun scripts/ws-probe.ts`). So `machine.ts` points
the socket at the machine directly in development — see `socketHost` there. The asymmetry is the
design, not an oversight.

**3. Chrome will not resolve `.local` for a WebSocket.** `ws://philcoino-s3.local/ws` sits in
`CONNECTING` forever from a Chrome page; `ws://192.168.100.11/ws` returns a frame at once. Safari,
on CFNetwork, resolves it fine — which is why the served page works on an iPhone and can look
broken on a desktop Chrome that reached the machine by name. This is the **same resolver trap**
this document already records for Bun, now in a third client. Hence one knob:

```sh
VITE_MACHINE_HOST=192.168.1.42 ./pc dev
```

It sets both the proxy target and the dev socket host, so they cannot disagree. It defaults to
`philcoino-s3.local` and is compiled out of production builds.

> **A consequence worth knowing for the served page too:** if a desktop Chrome reaches the machine
> at `http://philcoino-s3.local/`, the page loads (HTTP resolves) but the socket may not (WS does
> not), leaving a permanently amber dot on an otherwise working UI. **Browse by IP from Chrome**,
> or type the IP into the host field. Nothing in the firmware is wrong when this happens.

**One more the proxy surfaced:** `CONFIG_HTTPD_MAX_REQ_HDR_LEN` is **1024**, and a real Chrome
request set plus the three `x-forwarded-*` headers a proxy adds goes over it. The machine then
answers `Header fields are too long for server to interpret` — which `refreshConfig()` swallows
by design, so Settings would render 28 empty fields with no error anywhere. The proxy therefore
strips every header the firmware does not read, by allowlist. A browser talking directly to the
machine fits inside 1024, which is why production is unaffected.

## Screens

Four routes — `/`, `/recipes`, `/scale`, `/settings` — with a tab bar. Real URLs, so a screen is
bookmarkable and a reload stays where it was: `web_ui.c` rewrites any unmatched non-`/api/` path
to `index.html`, and the client reads `window.location.pathname` on load.

The router is about twenty-five lines over `history.pushState` and `popstate` in `src/App.tsx`.
Four flat routes with no parameters do not justify a routing dependency, and the server half
already existed.

### Live

The default screen and the one that matters.

**It is used by two people at two depths.** A switch in the header, Simple or Barista, decides
how much of it shows. It is kept per browser in `localStorage` under `philcoino.depth`, beside
`philcoino.theme` and `philcoino.chart`, and is never a config field: a phone on the counter
can stay Simple while a laptop stays Barista. `src/depth.ts` holds it; Settings → Display has
the same switch.

- **Simple** (the default) reads top to bottom:
  - a sentence saying what the machine is doing and what to do next ("Ready for coffee.",
    "Warming up.", "Pulling your shot · 24 g so far"), built by `statusFor()` in
    `screens/Live.tsx` from the same telemetry as everything else;
  - the temperature on a VU-style dial, with **pressure as a thinner inner arc** in the shot
    graph's pressure colour and a small "Pressure 8.6 bar → 9.0" caption under the reading. The
    arc has the same sweep as the bar, scaled to the transducer's full scale like the Barista bar,
    so the two never disagree. The target is a mark across the arc. A silent sensor draws the track
    alone and reads "—". It is shown at both depths, and not in steam, where the pump line's
    pressure means nothing;
  - the recipe cards;
  - the mode, worded **Rest · Coffee · Steam milk**;
  - START.
- **Barista** adds what the sketch below shows: the setpoint and other probe, the heater, pump
  and pressure bars, the scale card with the three clocks, the water fill and the shot graph
  button. The mode reads **Idle · Brew · Steam**.

It is **one** Live screen with cards shown or hidden, not a second implementation of it. A card
Barista adds only appears between two that Simple already shows, so switching never moves a
control someone has already found. The values posted to `/api/mode` are the API's whatever the
words say. **Nothing that keeps the machine safe depends on the depth**: the shot slot, a fault,
the connection lamp and SIMULATED read the same at both.

The status sentence gives **no time estimate**. Every clock on this panel comes from telemetry
(below), and "ready in about two minutes" guessed from a heating rate would be the first
invented number on the screen. The dial shows how far there is to go instead.

When a shot ends, a dismissible card says how it went ("Nice: 36.2 g in 35 s."). It reads
`delivered_g`, which the firmware freezes at the ending, never `net_g`, which goes negative the
moment the cup is lifted. It is local state, re-armed by the next start edge, and dies with the
page.

**When the machine is linked to the journal, the card asks one question: how did it taste?**

- **The answers are Sour · Just right · Bitter.** They need no coffee vocabulary, and each comes
  back with the one adjustment it implies ("Next time, grind a little finer"). The tap is the
  save: it sends the finished shot to the journal exactly as `upload shot` does, with a
  `taste=sour|right|bitter` key added to the preamble. The journal files that key as a tag.
- **"Save without rating"** sends it with no key.
- **The card and the overlay's `upload shot` share one state** (`store/upload.ts`). The first
  send wins and the other reports it. That matters because they would otherwise send different
  bytes, which the journal's sha256 dedupe would take for two shots.
- **Nothing is kept here**: the state clears at the next start edge, like the buffer it sends.

For that card to have anything to send, **a linked journal arms the recorder too**. Before, only
the graph's master switch did, which left the person most likely to answer — at Simple depth, with
the graph off — with no recording at all. Arming is still decided once, at the start edge, so a
page opened mid-shot still records nothing. The graph switch still decides whether a chart is
drawn.

The sketch is the Barista layout:

```
┌─────────────────────────────┐
│  ●  philcoino-s3.local         │   connection dot: green / amber / red
├─────────────────────────────┤
│                             │
│      93.1 °C                │   brew temp, large
│      ──────────── 93.0      │   setpoint marker
│                             │
│      118.4 °C   steam       │   secondary
│                             │
│  heater  ████████░░░░  42%  │
│  pump    ██████████░░  68%  │
├─────────────────────────────┤
│  18.24 g   soaking — pump   │
│            off, spreading   │
│  ─────────────────────────  │
│  pre-inf   extract   total  │
│   0:10      0:02     0:12   │   the running phase in accent
│                             │
│  18.24 g delivered → 36.0 g │
│                     2.2 g/s │
├─────────────────────────────┤
│  ┌───────────────────────┐  │   opens the graph full screen;
│  │      shot graph       │  │   only when it is switched on
│  └───────────────────────┘  │   in Settings
├─────────────────────────────┤
│  [ Idle ] [ Brew ] [ Steam ]│
│                             │
│      ┌───────────────┐      │
│      │     STOP      │      │
│      └───────────────┘      │
└─────────────────────────────┘
```

- **The shot timer is three numbers**: pre-infusion (soak folded in), extraction, and total.
  The column for the running phase is drawn in the accent colour, and the phase is also named in
  words beside the weight — the soak is the one that needs saying, because the pump is off and
  the pressure is falling on purpose, which from outside looks like a machine that has stopped.
- **The clocks come from telemetry, not from a local timer.** There is no `setInterval` and no
  `Date.now()` behind a single rendered number; the firmware owns the clock, publishes at 10 Hz,
  and freezes all three at the ending — so a finished shot keeps its split on screen instead of
  blanking to 0:00 at the one moment it is worth reading.
  > The client reads the browser's clock in exactly **one** place, `src/shotCsv.ts`, and only to
  > put a timestamp in a downloaded file's name. Nothing renders from it, no duration is computed
  > from it and it is never compared against a machine figure, so there is nothing for it to be
  > wrong about. It buys a download folder that sorts, which telemetry cannot: `t` is
  > milliseconds since boot and resets whenever the machine is switched off.
- **The shot graph is not on this screen**, only behind a button that opens it full screen, and
  only when it is switched on. It used to be a card here and two passes went into making that
  card readable on a phone; see below for why it left.
- Mode is a segmented control; changing it posts `/api/mode`.
- Recipes are cards, two to a row and wrapping. Each shows the name, the first two lines of the
  recipe's notes, the temperature and the yield. A first cut used a horizontal snap rail with the
  next card peeking, and in use the peeking card read as a card cut off. **There is no line
  drawing of the profile on them.** That keeps the "no chart on Live" rule to the letter; the
  shape lives on the Recipes tab.
- The big button is Start when idle and Stop during a shot. It is the largest touch target on
  the screen, because it is the one you reach for with a cup in the other hand.
- When a fault is latched, the whole screen is replaced by the fault code, an explanation, and
  a Clear button. No partial UI, no ambiguity about whether the machine is live.

### Settings

Plain list of numeric fields, each writing `PATCH /api/config` **on blur, not per keystroke** —
every write commits to NVS, which stalls the flash cache, so one write per edit is the point.

- Brew setpoint, steam setpoint
- Brew offset, steam offset — with a note explaining these correct boiler-metal readings
  against actual water temperature
- Preinfusion power and duration, **soak time**, extraction power
- Pressure targets per phase — preinfusion, **soak** (0 = pump off), extraction
- Pump minimum
- Pump cap — **displayed but not editable**, fixed at 90 %
- Default shot targets, weight and time
- Stop lead (grams)
- Shot graph — the master switch, and one per series
- Host address

### Scale

- Live weight, large
- **Tare** — posts `/api/scale/tare`
- **Calibrate** — prompts for a known mass, posts `/api/scale/calibrate`

## State and plumbing

One Zustand store, fed by a single WebSocket connection. REST calls are plain `fetch` wrappers
that optimistically update and reconcile on the next telemetry frame.

```
useMachine()
  ├── telemetry     latest frame, 10 Hz
  ├── config        from GET /api/config, refetched after any PATCH
  ├── connection    'connecting' | 'open' | 'retrying' | 'offline'
  └── actions       setMode, startShot, stopShot, setPump, tare, calibrate, clearFault
```

### Reconnection

Hand-rolled, roughly forty lines — no library warrants a dependency here.

- Exponential backoff with jitter, starting ~500 ms, capped at ~15 s.
- A `visibilitychange` listener reconnects **immediately** when the page becomes visible, without
  waiting out whatever backoff had accumulated, and `connect()` refetches `/api/state` and
  `/api/config` so the UI is correct before the first frame arrives.
- It deliberately does **not** drop the socket when the page hides. The native app did, but there
  it was not a choice: iOS severs background sockets regardless, so dropping ours was only being
  honest about it. A desktop browser does not, and tearing down a working socket because someone
  switched tab is pure loss for a panel meant to be left open on a counter. Mobile browsers still
  sever it in the background, and that path still works — `onclose` climbs the backoff to the
  ceiling while nobody is looking, and the visibility handler collapses that to one immediate
  attempt on the way back in, which is the part that actually matters.
- The connection dot reflects real socket state. It never shows green optimistically.
- **Green open, amber only on the first attempt, red once an attempt has failed**, with
  `machine off` in the status line. Switching the machine off is a STATE, not an error: it
  belongs in the header, not in a banner that has to be dismissed. Background refetches are
  therefore silent.
- **A banner means the machine answered and refused** — 409 brew mode required, 400 bad target,
  500 no scale. Those are actionable. An unreachable machine never raises one, and that is
  enforced at a single point in the store rather than per caller, so it holds for every code
  path instead of the ones somebody remembered.

### Telemetry rate

10 Hz JSON is nothing for a browser. No batching or throttling needed.

What it does cost is **re-renders**, and that is why two things in the client look
over-engineered and are not:

- `Field` in `screens/Settings.tsx` is memoised and commits on blur. A controlled input
  re-rendered ten times a second has its caret yanked back before you can place it, so a number
  could not be edited, only retyped — and every PATCH writes NVS, which stalls the flash cache.
- `LiveWeight` in `screens/Scale.tsx` subscribes to telemetry itself rather than letting the
  screen do it, for exactly the same reason.

The palette used to be a third source of this churn, as a `useColorScheme()` hook feeding inline
style objects. It is now CSS custom properties in `src/index.css`, so a theme change costs zero
renders and no component reads a colour.

### The look

The panel follows the **Philcoino design system**
(https://claude.ai/artifact/FruVmP5KtHuYstNnp4oyR7), "a well-kept hi-fi in a warm kitchen", in
its **Walnut & Brass** palette. The palette has light and dark themes:

- linen and walnut grounds;
- one petrol-teal accent for actions;
- brass for identity only: the steam in the mark, the dial's needle, the product name;
- Bricolage Grotesque for words and JetBrains Mono for every figure.

The values live in `src/index.css`. The journal carries the same system in its own copy
(`docs/07-journal.md`, "The screens"), and the two agree byte for byte on the chart series.

Two things are the machine's own:

- **The type scale.** A reading is 64–72 px, because this is glanced at standing up with a cup
  in the other hand.
- **Three colours.** `hot` is heat, orange so a steaming boiler never reads as a fault. `go`
  and `stop` are for the shot control alone.

Brass is never a state: amber already means warn, and the two must not be confused.

What the redesigns did **not** change, because none of it is style:

- **START / STOP is never scrolled away and never moved by a card appearing above it.**
  - On a phone it sits in one slot pinned under the scrolling column.
  - From `md` up, it sits under the mode control at the foot of the right-hand column. That column
    is sticky, so it stays in view while the readouts scroll. The full-width bar under two columns
    read as detached from everything it acts on.
  - It is one control in whichever slot the layout shows. Its place follows the width, never the
    machine's state.
  - Disabled, it keeps its size and says why inside itself ("START SHOT · switch to brew").
  - A latched fault puts Clear fault in the pinned slot, at every width.
- **No chart on Live**, on any width. The laptop layout has room for one and still does not —
  see `app/AGENTS.md`.
- The connection dot, "machine off", SIMULATED, and a silent transducer reading "—" behave as
  before. The pressure bar is hatched only when telemetry is arriving without a pressure; before
  the first frame nothing is known, and it says nothing.

Settings keeps the everyday sections open (Temperature, Shot, Pressure, Display) and folds the
commissioning ones — steam fill, both calibrations, pump, both PID sets, connection — under
"Advanced & calibration", so a setpoint is not a scroll past the PID gains. Display carries the
Light / Dark / System switch (`src/theme.ts`, browser-only). From `md` up the tab bar moves to
the top and Live takes two columns; the other screens keep a phone-width measure. Display also
carries the Simple / Barista switch described under [Live](#live).

## The shot graph

**Built.** The reason charts were deferred had already expired: they were awkward because anything
added had to work on both render targets, and M13 left only one. This section used to say "still
not built" and to name `react-native-gifted-charts`, which was never added.

It is **not shot history**, and that distinction is the whole design. Nothing is persisted, on the
machine or in the browser: the buffer lives as long as the page does and a reload loses the curve.
That is what was asked for — see it during the shot, read it after, and keep a copy if it is worth
keeping, as a screenshot or as a CSV — and it leaves the "no shot history" non-goal in
[00-overview](00-overview.md) intact. The argument for why a download does not cross that non-goal
is in [06-roadmap](06-roadmap.md), written where the non-goal itself is.

Drawn with **uPlot**, the fourth runtime dependency. It is ~26 KB gzipped in this bundle, has no
dependencies of its own, ships its own types, and emits JS and CSS only — which matters, because
`web_ui.c` serves from a fixed content-type table.

**Nine series over four scales**, declared once in `src/store/chart.ts`:

| Scale | Range | Axis | Series |
| --- | --- | --- | --- |
| `bar` | 0–14, fixed | left | pressure, pressure target (dashed), scale flow (g/s), pump flow (ml/s) |
| `c` | auto, padded upward | right | brew temp, setpoint (dashed) |
| `g` | 0 to the shot's own max | hidden | weight |
| `pct` | 0–100 | hidden | pump, heater — both off by default |

Bar, g/s and ml/s share one axis deliberately: on an espresso shot those three land in comparable
ranges, reading them against each other is the point, and it is what Gaggiuino does. The `bar`
scale is FIXED rather than fitted, for the same reason the pressure bar on Live is — a scale that
resizes itself between shots makes two shots impossible to compare.

The temperature scale is padded **asymmetrically**, six degrees below and one and a half above,
and that is not cosmetic. Pressure occupies the lower two thirds of a 0–14 axis; pushing the
temperature band into the top quarter keeps them apart. Symmetric padding put the 93 °C setpoint
dash exactly on top of the 9 bar target dash — two different reference lines drawn as one.

It is also ranged on the **brew temperature alone**, not on everything sharing that axis. uPlot
hands a range callback the min and max across every series on the scale, so a setpoint the boiler
is nowhere near drags the axis open until the real curve is a flat line at the bottom: a machine
warming up at 45 °C against a 93 °C target stretched it to 40–95 and squashed every other trace
into the lower half. So the range follows the curve and the setpoint clips out of the plot when it
is far away — a reference you cannot act on at 45 °C is worth less than a readable chart, and
through an actual shot the two are within a few degrees and both on screen anyway. When the
temperature series is switched off the range falls back to the setpoint, because the buffer holds
every series whether or not it is drawn.

Phase transitions are ruled off and named, from the phase recorded alongside each sample. The soak
is why that is worth the code: the pump is off and the pressure is falling on purpose, which from
outside is a machine that has stopped — the same confusion the phase text beside the weight exists
to clear up.

### Three things that are load-bearing

**Samples are deduped on `shot.elapsed_ms`, and it does two jobs.** `ctrl_task` writes the
snapshot at 4 Hz while `ws_telemetry` pushes it at 10 Hz, so roughly two frames in three repeat
the previous one exactly — a 40 s shot records 161 samples, not 400. More importantly uPlot needs
a **strictly increasing** x series, and `elapsed_ms` freezes at the ending along with the rest of
the timer; undeduped frames would pile a stack of samples onto one x value.

**Recording arms on the false → true edge of `shot.active`, which needs a previous frame to
compare against.** `active && !recording` is not an edge — it is true on every frame of a shot
already under way, so a page opened mid-extraction would start recording from wherever it happened
to load, and half a curve is indistinguishable from a whole one once the shot has ended. The
previous value is therefore tracked as three states, the third being "no frame yet". This was
written the wrong way first and caught by driving the recorder with synthetic frames.

**Nothing renders from the buffer, and nothing has to be mounted for it to fill.** `ShotChart`
renders one empty div and writes each sample straight into uPlot's canvas, so a running shot costs
**zero React renders** on the screen that already re-renders at 10 Hz for everything else. The
buffer lives in module scope, like the socket and the retry timer in `machine.ts`, and the recorder
subscribes to the store there at import time — so it records whether or not a chart exists. That is
what makes a graph that lives only inside an overlay safe: open it ten seconds into an extraction
and the curve is there from t = 0, not from the moment you opened it.

### Reading it on a phone

**The graph lives in a full-screen overlay, and nowhere else.** Live carries a `shot graph` button
where the chart used to be — shaped like the mode buttons under it so it joins a family that
already exists, in the accent colour so it does not read as a fourth mode — and that button is the
only way in.

It shipped the other way round, as a card on Live with an `expand` link in its corner, and two
passes of work went into making that card readable on a phone. The answer from using it was that
the card was not where anyone read a shot: the overlay was, sideways, which is why the overlay is
where the compacted legend, the aspect cap, the side-by-side layout and the START/STOP control all
ended up. What was left on Live was a 280 px strip of chrome on the one screen that has to stay
glanceable with a cup in the other hand, so it went. Everything below survived the move — it was
all overlay work already.

A button rather than tapping a preview, for the reason `expand` was a button: the plot area owns
uPlot's cursor and drag-to-select, and overloading it would make one of the two feel broken.

The first version shipped with uPlot's stock legend — 14px, `line-height: 1.5`, 4px of padding per
cell — and on a 390px phone nine series wrapped to **five rows, measured at 154 px against a 200 px
plot**. Forty per cent of the card was the key. Compacting it in `index.css` and dropping the
parentheses around the units takes that to **52 px in three rows**; only the legend and title are
DOM, so none of it touches the plot. Those figures were taken on the inline card, which no longer
exists — the compaction outlived it, because the overlay's key is the same key.

**Switched-off series are not handed to uPlot at all.** They used to arrive with `show: false`,
which uPlot renders as a greyed legend entry — so two series nobody wanted to see were costing a
whole row of a legend that was already taller than the plot. The recorder still captures everything regardless,
which is what keeps the per-series switches safe to flip mid-shot; the filtering is a drawing
decision made at construction.

**The overlay is `fixed`, not the Fullscreen API**, which iOS Safari does not implement for
anything but a video — and being `fixed` it escapes App's `max-w-lg` column, so turning the phone
sideways gives a genuinely wide trace. It closes on its own button and on Escape.

The overlay suppresses the chart's own "waiting for a shot" paragraph, because its control column
already says as much — and because those two wrapped lines were enough to push the plot past its
box and clip the bottom axis behind the legend. Anything added inside that box has to be paid for
out of the plot.

**The overlay carries the full START/STOP control**, and that part is not cosmetic. Sideways with
the chart full screen is a good place to watch a shot, so it has to be a place you can run one
from — otherwise you start a shot, expand, and then have to collapse it again to stop. It mirrors
the button on Live rather than reimplementing it: same label, same tone, same brew-mode gate, and
the header says *switch to brew to pull a shot* when that gate is closed, so a greyed control is
never unexplained.

It is **always mounted**, not only during a shot. A control that appears when the machine changes
state moves the target under your thumb at the exact moment you are reaching for it.

**Sideways the controls sit BESIDE the chart, not under it**, and that is the whole reason the
expanded view is worth having. Stacked, they spend the scarce dimension: a phone held sideways has
about 370 px of height and close to a thousand of width, so a full-width button across the bottom
costs a fifth of the plot to buy horizontal space nothing needed. Beside it the column is free —
the chart could not have used that width. On a 844 × 390 phone the switch took the plot from
820 × 209 to **656 × 310**: 48 % more of the dimension it was short of, for width it had to spare.
The layout keys off the shape of the viewport rather than a media query, because what decides it is
which dimension the chart is short of, with hysteresis at 1.3 so a nearly-square window does not
flip on a few pixels of resize. Portrait keeps the stacked layout and the header row.

The side button is **bounded rather than `flex-1`**. Letting it take the whole column produced a
700 px button, which is not a bigger target so much as a wall; it is capped and pushed to the
bottom of the column, where a thumb holding a phone sideways already is.

**The expanded plot is capped at 0.9 × its own width.** Given the whole of a portrait phone it came
out 366 × 663, which spent two thirds of the canvas on empty headroom and crushed every trace into
the bottom fifth — more pixels and a worse chart. A shot graph is a time series and time is the
axis that wants room. The cap holds portrait to ~330 px, still two thirds taller than the 200 px
card this replaced, and leaves landscape untouched because width binds first that way round. Portrait says so
rather than pretending otherwise: it carries a line suggesting you turn the phone.

### Downloading a shot

The overlay carries a **`save CSV`** button, and it appears **only once a shot has finished** —
`hasCompletedShot()` in `store/chart.ts`, which is `!recording && samples > 0`. Not "a shot has
ended": a page opened mid-extraction never sees the start edge, records nothing and is offered
nothing. Not "there is data" either, which is also true halfway through an extraction that is
still growing — a file saved then is half a shot that looks exactly like a whole one, the same
confusion the start-edge rule exists to prevent. It disappears the instant the next shot starts.

**Nothing about the ephemerality changed.** The buffer is still module scope, still wiped on the
next start edge, still gone on reload. The button hands the browser a copy and philcoino keeps
nothing — there is no store, no endpoint and no list, which is the whole argument for why this
does not cross the "no shot history" non-goal. That argument is made in full in
[06-roadmap](06-roadmap.md), next to the non-goal that demanded it.

**`upload shot`** sits beside it when the machine is linked to the journal. It sends the bytes
`save CSV` writes, named at the press the same way, through the journal's ordinary ingest path, so
a second press reports the duplicate rather than doubling the archive. It keeps nothing either:
the file leaves, and the buffer is wiped on the next start edge as before. That is the one
integration shape the roadmap always allowed — `app/` POSTing its finished buffer out. A failure
is spelled out in the overlay's status line, since a phone has no hover. Live's result card sends
the same file, optionally with a `taste=` answer, and shares this button's state so a shot goes
once (see [Live](#live)).

It is styled like `close` and deliberately **not** like `START/STOP`: it touches nothing on the
machine, and a third button in that idiom invites exactly one wrong tap. It also materialises at
the moment a shot ends, when a thumb may already be moving toward STOP — so in both layouts it
sits at the opposite end from that button. Portrait puts it in the header row, which already
exists and is `shrink-0`, so the plot pays nothing for it; landscape puts it at the top of the
control column, above the spacer that pins START/STOP to the bottom.

#### The buffer became a log

The recorder used to keep only what was drawn, and threw the raw `flow_gs` away — the EMA was the
only thing uPlot needed. `store/chart.ts` now carries **two tables of columns**, and they are not
the same table:

| | |
| --- | --- |
| `SERIES` | how a value is **drawn** — scale, colour token, dash, default, hint |
| `LOG_COLUMNS` | how a value is **recorded** — header, raw accessor, decimal places |

They disagree on purpose. `heater` draws as a percentage and logs as the 0.0–1.0 duty the wire
carries, so a row can be read against a `curl /api/state` without a mental conversion. `flow_gs`
draws smoothed and logs **both** — raw, because a filtered figure is the wrong thing to tune a
filter against, and α 0.20 was itself chosen from a raw capture; and smoothed, so the drawn curve
is reproducible from the file alone. Half the log columns are never drawn at all — `pressure_mv`,
`brew_raw_c`, `delivered_g` against `net_g` — because those are the figures a calibration is
argued from rather than the ones a shot is watched by.

The value functions take a typed `Telemetry`, so a wire field that changes name breaks `tsc`
rather than silently emptying a column.

The file is the preamble, then the header row, then one row per plotted sample — the same samples
the chart drew, deduped on `elapsed_ms` and capped at the same 400:

```
# philcoino shot graph export — a copy of one browser tab's buffer, not a machine record.
# docs/04-app.md explains what is in it and why nothing is kept on the machine.
# ended=target duration_s=38.40 delivered_g=36.02 net_g=36.21 net_at=settled+3.0s samples=161 sim=0
# config in force when the shot STARTED:
# brew_setpoint_c=93.0 brew_offset_c=-2.50 pid=2.1/0.05/12/0.3
# preinfusion_pct=30 preinfusion_s=8 preinfusion_bar=3.0 soak_s=4 soak_bar=0.0
# extract_pct=90 extract_bar=9.0 pump_min_pct=50 pump_cap_pct=90 pump_flow_at_zero=0.2225
# shot_target_g=36.0 stop_lead_g=1.20 scale_factor=1234.5
# pressure_offset_bar=-1.00 pressure_offset_mv=250.0 pressure_scale_mv_bar=145.03
t_s,phase,pressure_bar,pressure_target_bar,brew_c,setpoint_c,brew_raw_c,steam_c,weight_g,
delivered_g,net_g,flow_gs,flow_gs_ema,pump_flow_mls,pump_pct,heater,pressure_mv,disturbed,sim,t_ms
0.00,preinfusion,1.20,3.00,92.81,93.00,95.31,118.40,0.00,0.00,0.00,0.000,0.000,1.204,30,0.412,424.1,0,0,918342
```

*(the header is one line in the file; it is wrapped here to fit the page.)*

Four things about it are decisions rather than defaults:

- **The config is the config that was in force when the shot STARTED**, captured on the start
  edge, not read at export time. Settings is two taps away, and a target changed while looking at
  the finished curve must not rewrite what the preamble claims. When the config had not been
  fetched at all, the line says `config=unavailable` rather than printing defaults that never ran.
- **`net_g` is latched at the END OF THE SHOT, not read when the button is pressed** — and
  `net_at` in the preamble says exactly when. This was a real bug, and an instructive one.

  It used to be read live out of telemetry at export time, on reasoning that was correct as far
  as it went: the pump stopping is not the coffee stopping, `net_g` keeps climbing as the group
  drips, and the settled figure is the one `stop_lead_g` is tuned against — the same reason
  `scripts/shot.ts` waits for the drip before it reports. **What it never said was how long
  after.** In practice the operator lifts the cup off the scale and *then* presses save, so the
  file recorded a scale with nothing on it: a shot that poured 30.2 g was filed as **−296.5 g**,
  and downstream its brew ratio came out at 1:−19.

  `store/chart.ts` now watches the drip land itself. It already receives every frame after the
  ending — `record()` returns early down the dedupe path rather than unsubscribing — so this cost
  no new subscription and no timer. It freezes a value **3 s after the ending**, or the instant
  weight leaves the scale, whichever comes first:

  | `net_at` | Meaning |
  | --- | --- |
  | `settled+3.0s` | Quiet for the last second. This is the cup. |
  | `cup-removed+1.5s` | Weight left the scale. The value is the **peak before it did**. |
  | `rising+3.0s` | Still draining at 3 s, so it reads slightly light — and says so. |
  | `live` | Saved before the window closed; the old behaviour, and the value is whatever the scale read just then. |

  **A file with no `net_at` at all predates this**, and its `net_g` cannot be trusted —
  `journal/shared/src/metrics.ts` uses precisely that absence to decide whether to believe the
  figure or fall back to `delivered_g`.

  Two constants, both with reasons. The window is **3 s** rather than the 15 s `scripts/shot.ts`
  uses: that script is a bench measurement with nobody standing over it, while this runs as
  someone reaches for the cup, and a window they will outlast is worse than one that ends
  slightly early. "Still rising" is judged on the **gain over the final second (0.2 g)**, not on
  the difference between consecutive frames — that first version was frame-rate dependent and
  gave opposite answers at 10 Hz and at 1 Hz for the same physical drip.

- **`ended` and `delivered_g` are still read live**, and for `delivered_g` that is correct: the
  *firmware* freezes it at the ending — `shot_update()` returns early once the shot is inactive —
  so there is nothing for it to drift into.
- **A null is an empty field, never a zero.** `pressure_bar` is null when the transducer is not
  reporting and 0 bar is a legitimate reading on an idle machine; writing 0 would invent a
  reading. That is the same distinction the chart draws as a gap and Live draws as `—`.
- **There is no quoting or escaping, and none is possible to need.** `phase` is one of five fixed
  identifiers and every number goes through `toFixed` or `String`, both of which always emit a
  dot. Note that `DECIMAL_SEPARATOR` in `format.ts` deliberately does *not* apply here — that
  constant is about what a person reads on a screen, and this is a data file speaking the same C
  floats as the API and the firmware.

A shot that hits the 400-sample cap gets an extra `# TRUNCATED` line, because a short file for a
long shot is otherwise indistinguishable from a short shot.

The filename carries both a timestamp and the shot's own figures —
`shot-2026-09-02-1432-38s-36.2g-target.csv`, with `-sim` inserted after `shot` when the frame was
simulated. `sim` is also a column on every row: a simulated shot filed alongside real ones is the
one confusion here that would actually matter.

#### The end of a shot is now announced

Adding the button surfaced a real bug in the recorder. It clears `recording` down three paths and
only one of them used to call `notify()` — nothing observed the flag, because the chart only ever
redrew when a sample arrived. But **the clocks freeze at the ending**, so the frame carrying
`active: false` can repeat the previous frame's `elapsed_ms` exactly and end the shot down the
*dedupe* path, appending nothing and telling nobody. A button keyed off that flag would have
failed to appear on precisely those shots, which is not a class of shot anybody can predict from
the outside. All three paths now go through one guarded `stopRecording()`.

### Nulls are drawn as gaps

`pressure_bar` is null when the transducer is not reporting, and `pressure_target_bar` is zero in
a phase that runs open loop. Both become breaks in the line rather than a fall to zero — an idle
machine also reads 0 bar, and the two must not look the same. That is the distinction Live already
draws with `target > 0`, now in a second place.

### Flow is smoothed HERE, and only for display

`flow_gs` is a raw first difference over the 250 ms control tick with no firmware filter at all.
SIDE-NOTES.md measured it on a real 80 g pour: −0.31 to 6.50 around a 4.62 mean, σ ≈ 1.7 g/s.
Undrawn it is hair, not a curve.

The chart applies an EMA, and α was chosen by running filters over that measured noise rather than
by eye:

| α | τ | residual σ | worst error | lag on the ramp |
| --- | --- | --- | --- | --- |
| 1.00 | 0.25 s | 1.53 g/s | 4.09 | 0.14 g/s |
| 0.30 | 0.83 s | 0.66 g/s | 2.09 | 0.46 g/s |
| **0.20** | **1.25 s** | **0.50 g/s** | **1.38** | **0.69 g/s** |
| 0.10 | 2.50 s | 0.30 g/s | 0.89 | 1.38 g/s |

0.20 takes the residual to about ±14 % of a 3.5 g/s plateau and costs ~1.2 s of lag through the
opening ramp. Going further flattens that ramp, and the shape of the ramp is the part of a flow
trace that says anything about the puck.

**This is display only.** The firmware filter [05-control](05-control.md) asks for is still owed,
nothing here reaches the control path, and `scripts/log-telemetry.ts` still records raw.

### The switches

A master toggle plus one per series, in Settings, persisted in `localStorage` under
`philcoino.chart` — display preferences, so they stay in the browser rather than becoming ten
config fields, an NVS migration and three more hand-synced places.

**The master toggle is locked while a shot runs**, greyed and inert, because turning it on
mid-extraction would draw half a curve that looks exactly like a whole one. **The per-series
switches are not locked**, and the asymmetry is deliberate: every series is captured whenever the
graph is on, so those only change what is drawn, never what was recorded.

## Safety note

The pump slider clamps to `pump_cap_pct` client-side, but **the firmware clamps independently
in the dimmer driver**. The UI is a convenience, not a safety device — never rely on it to
enforce a limit, and never add a control that would be unsafe if the app had a bug.

Note the pump slider's range is **50–90 %**, not 0–90 %. Below 50 the ULKA buzzes without
moving water, so the slider bottoms out at `pump_min_pct` and a separate off state handles 0.
A slider that travels through a dead zone is a slider that feels broken.

## As built — deltas from this spec

Three things the machine grew after this document was written, now in the app:

- **Cool down** on Live, shown whenever the boiler is well above brew setpoint. Single-boiler
  machines have to flush to get from steam temperature back to brew. Pressed from brew or steam it
  lands in brew mode, and its one tuning number, **Cooldown lead**, sits under Temperature in Settings.
- **Fault explanations.** The fault screen carries a sentence per code rather than the bare
  string — `zc_lost` meaning "the pump switch is probably off" is not something to rediscover
  while standing at a stopped machine.
- **Steam PID fields** in Settings, separate from the brew set.
- **A preinfusion on/off switch.** The firmware disables preinfusion with a duration of zero —
  `shot.c` falls straight through to extraction — but exposing only the number means the user has
  to *know* that 0 is the off switch. The toggle writes it for them and remembers the duration to
  restore, so no config field and no migration were needed for it.

One thing in this spec that is **not** built: the pump slider referenced under *Safety note*
below. Manual pump control has no place in these screens, and `/api/pump` is a
commissioning tool. The safety reasoning still applies to whatever eventually exposes it.

## Building and flashing

```sh
./pc deploy                # web + firmware + flash, one command
./pc deploy --web-only     # UI changed only: ~10 s, no firmware write
./pc dev                   # hot reload against the real machine, no flashing
```

`./pc` is the repo's entry point (`./pc help`); a `Makefile` forwards to it. Under the hood that
is `scripts/build-web.sh` followed by `idf.py build` and a flash.

`build-web.sh` runs `vite build` into `firmware/web/`, which `firmware/CMakeLists.txt` turns into
a SPIFFS image via `spiffs_create_partition_image(... FLASH_IN_PROJECT)`. `spiffsgen.py` has no
dependency tracking so the image is rebuilt on every `idf.py build` — the only staleness risk is
forgetting to rebuild the bundle, which is exactly what `./pc deploy` removes. Today that is
**101 KB in 5 files, 4.9% of the 2 MB `web` partition**: one 95 KB gzipped JS bundle, a 4.7 KB
gzipped stylesheet, `index.html.gz`, and the favicon. It was 75 KB before the shot graph; uPlot
is ~26 KB of that JS bundle and the rest is the chart and its store.

> For scale, under Expo it was **327 KB in 21 files, 15%** — a 299 KB JS bundle plus 18 small
> PNGs that `expo-router` pulled in for navigation chrome this UI never showed. The partition
> could now be shrunk considerably; it has not been, because flash is not scarce here and
> repartitioning costs a full serial flash.

Two non-obvious things the script guards:

- **Only the gzipped copy of each text asset is stored.** Keeping both would spend a large part
  of the partition on files nothing requests, since `web_ui.c` prefers the `.gz` for every client
  that will take one. Serving it to a client that sent no `Accept-Encoding` is legal — RFC 9110
  says an absent header means any coding is acceptable — so use `curl --compressed`, since curl
  sends none.
- **SPIFFS has no directories.** It stores each file's *entire path* as one flat object name,
  capped by `CONFIG_SPIFFS_OBJ_NAME_LEN`, which defaults to **32**. We set 160 (the ceiling is
  188, from `SPIFFS_PAGE_SIZE - 64 - SPIFFS_META_LENGTH`) and the script fails the build if a
  path outgrows it.

  Vite's hashed paths run about **30 characters**, so there is a great deal of room now. The
  limit was raised because `expo-router` bundled its navigation icons under
  `assets/node_modules/expo-router/...`, which reached **117**. The setting has been left at 160
  rather than lowered: `web_ui.c` sizes two buffers from it, `sdkconfig.defaults` cannot override
  a value the generated `sdkconfig` already sets, and there is nothing to gain. The build-time
  check stays regardless — an over-long name is a silent failure, the file simply never gets
  served, and it costs nothing to keep proving we are under the limit.

A missing or unflashed `web` partition is not an error: `web_ui.c` logs a warning and answers
503 with a pointer at `build-web.sh`. The REST API, the WebSocket and the machine are
unaffected — a static asset is not allowed to matter that much on something that heats water.

## Verifying on the machine

There are **no tests and no lint** in `app/`. `tsc --noEmit` under `strict` is the only automated
gate, and `scripts/smoke-test.sh` makes no assertions about the served UI. So verification is
deliberate and manual.

Two checks are worth doing on purpose, because both are **silent** failures rather than obvious
ones. Both are properties of the firmware rather than the client, and both are **still
outstanding** — they need the machine doing something rather than sitting idle:

- **A hard reload, repeatedly, while a second browser is watching.** This is the socket-pool
  problem from M9: `max_open_sockets` needs real headroom because a browser opens several
  parallel connections, and with `lru_purge_enable` a full pool evicts the least recently used
  socket — which is the quiet telemetry socket of whoever is *not* reloading. Do not shrink that
  pool. The reasoning used to be phrased around "the phone"; two browsers on the LAN is the same
  problem wearing different clothes.
- **A page load during an extraction not disturbing heater duty or pump percentage.** Serving
  assets means bursts of flash reads, which disable the flash cache; that is safe only because
  the zero-cross ISR and its direct code and data are in IRAM/DRAM. See [02-firmware](02-firmware.md).

> A near-miss on the first of those, worth recording: during the M13 work the HTTP server stopped
> answering while still replying to ping, and recovered the instant a browser tab was closed. The
> cause was two diagnostic WebSockets left half-open in `CONNECTING` and never closed — a
> self-inflicted client, not a normal one — but it is exactly the pool exhaustion the check exists
> for. It is also a reminder that a half-open socket costs a slot until it times out.

Also worth a glance, since it is cheap: both palettes render (Settings → Display → Light and
Dark, and System with the OS appearance flipped, rather than trusting the CSS), and the connection dot cycles red "machine off" → amber
"connecting" → red when the machine is switched off, rather than sticking on amber.

## Tooling

```sh
bun install                  # package manager
./pc dev                     # vite dev server against a real machine, no flashing
./pc check                   # tsc --noEmit under strict
```

`node_modules` is **90 MB**, down from 532 MB under Expo, and the dev server is ready in about
100 ms. Four runtime dependencies: `react`, `react-dom`, `zustand` and `uplot` — the last added
for the shot graph, and it brings no dependencies of its own.

## Recipe library

Recipes adds a fourth tab with an ordered step editor, a graph of the recipe above it
(`components/RecipeChart.tsx` over `recipePreview.ts`, uPlot, the shot graph's palette), and
JSON file import/export. Unlinked, the library and selected id live under `philcoino.recipes`;
linked to the journal, the journal holds the library and `philcoino.recipes.journal` the last
synced, read-only-when-offline copy — see [10-recipes](10-recipes.md). Settings → Journal stores
the link on the machine with an explicit Save rather than on blur, because the machine refuses
half a link.
The recipe selector sits at the top of the normal Live screen, above the temperature card.
The fault screen shows fault recovery only.
Failed storage writes preserve the open editor and expose an export path. Live selects recipes and
prepares the selected one's temperature automatically whenever the machine is in brew; both existing START controls submit the saved recipe through the same store
action. No browser timer drives execution. [10-recipes](10-recipes.md) defines the editor,
file contract and limits. CSV snapshots come from the machine's immutable execution copy,
not the browser library, and add step/flow-target columns without altering existing units.
