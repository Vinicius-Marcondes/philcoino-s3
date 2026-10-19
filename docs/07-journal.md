# 07 — The shot journal

A standalone stack in `journal/` that reads the CSVs the machine's client writes, keeps them, and
lets the operator record the half of a shot the machine cannot see. Bun + Hono + Postgres behind a
React SPA, in Docker on a VPS, public behind Project Hub's Caddy.

**It does not talk to the machine.** Not today and not by accident later — see *The boundary*
below, which is the part of this document that is a rule rather than a description. The machine's
**page** talks to it, with a device token, for the recipe library and shot upload — one way, and
argued in `docs/06-roadmap.md`.

> **Built and running against real data.** Five genuine exports go in and come back out byte for
> byte; the parser and metrics carry 30 tests; the full compose stack has been driven end to end
> on the development machine. **Not yet deployed to the VPS**, and **not yet looked at in a
> browser** — every screen below is verified through its API and by `tsc`, not by eye.

## Why it exists

The machine holds no history, on purpose. `docs/00-overview.md` lists that as a non-goal and
`docs/06-roadmap.md` defends it. The shot graph in `app/` is a buffer in one browser tab that a
reload throws away, and `save CSV` hands the operator a copy the machine has never heard of.

That is the right design for a control panel and a poor one for answering *why was Tuesday
better*. Two shots cannot be compared from memory, and the variables that actually decide a shot —
**which bean, how fine, how much, and what it tasted like** — are not on the wire and never will
be. The machine knows its pressure to two decimal places and has never heard of your grinder.

So the analysis lives somewhere else entirely.

### And why not in `app/`

It was tried there first, as a fourth tab. That work is in `stash@{0}` and was rolled back after
the machine's webserver became unstable during it.

Being precise about the cause, because it shapes this: **the stashed work touches `app/` and two
docs only — no firmware, no C, no wire-format change** — and `/graph` issues no network request at
all. It cannot have changed server behaviour. What it was is the *occasion*. A large,
headlessly-verified, browser-unverified feature means many flash-and-reload cycles, and
`docs/06-roadmap.md` already records the socket pool wedging under exactly that treatment during
M13 — two half-open `CONNECTING` sockets, the server still answering ping and nothing else.

The feature was right; the place was wrong. Every reload spent tuning a chart is a reload spent
on the thing that heats water.

## The boundary

**`journal/` must never import from `app/src`, and must never call the machine's REST or WebSocket
API.** It holds no credentials for it, and its only address for it is a **link the browser
follows** — the header's "Machine ↗", which opens the machine's own UI in a new tab. The journal
never fetches from that address, proxies to it or embeds it. Its only input is a file the operator
uploads. `journal/AGENTS.md` states this where it will be read.

> **Why a link and not the machine's UI served from here.** It was asked for, to offload the
> ESP32. It does not survive contact: the VPS cannot resolve or reach `philcoino-s3.local`, since
> mDNS never leaves the home LAN; a page served over https from the VPS cannot call `http://` or
> `ws://` on a LAN address, which browsers block as mixed content and as a public-to-private
> request; and making it work means the VPS proxying live control of a mains boiler onto the
> internet. The offload is also close to nil: Vite's hashed assets are cached after the first
> load, and what costs the ESP32 is the WebSocket telemetry and the REST calls, which would still
> land on it. The link costs nothing and crosses no rule: navigation is not the journal talking to
> the machine.

Two rules in the repo look like they forbid this project. Neither does, and both need the argument
made rather than assumed.

### "No shot history" is intact

`docs/06-roadmap.md` names exactly what would cross it — *"the machine keeping the file, an
endpoint that lists past shots, or the browser persisting one across a reload."* None of those is
here. The non-goal governs what **the machine** carries. It still stores nothing, offers no list,
and cannot be asked for a shot it has already pulled; a separate system the operator feeds by hand
is not that system, any more than a downloads folder is.

> **The constraint this puts on the future.** Integration is wanted eventually, and there is
> exactly one shape it may take: **`app/` POSTing its finished buffer out to this server.** The
> machine offers no endpoint and remembers nothing. A machine-side `GET /api/shots` is still the
> line, and still needs its own argument in `docs/06-roadmap.md` before anyone writes it.

### The panel calls in, with a device token

The one integration the constraint above allows, now built, and widened to the recipe library by
the argument in `docs/06-roadmap.md`. The direction is unchanged: **the machine's page calls the
journal; the journal never calls the machine, and the firmware never calls anything.**

- **Device tokens** are minted on Account → Devices: `pjt_` plus 32 random bytes, shown once,
  stored as a sha256 (`device_tokens`), revoked by deleting the row. Each use stamps
  `last_used_at`.
- **A token opens exactly these:** `GET/POST /api/recipes`, `PUT/DELETE /api/recipes/:id`, and
  `POST /api/shots`. They are mounted above `requireSession` behind `requireSessionOrToken`, so
  the journal's own pages keep working on the cookie. Everything else — the archive, shot edits,
  coffees, the account, minting tokens — is cookie-only. That scope is the point: the machine
  serves its copy of the token to anyone on its Wi-Fi.
- **A request presenting `Authorization` is judged on it alone** and never falls back to the
  cookie, so "is this token revoked?" cannot depend on which browser asked.
- **CORS** is allowed on those routes only, for **`MACHINE_URL`'s origin** (default
  `http://philcoino-s3.local`; `off` drops it) plus any extra names in **`MACHINE_ORIGINS`** (its
  IP, `http://localhost:5173` for `./pc dev`), and **never with credentials**. Read at startup and
  validated. `MACHINE_URL` counts because it is already the journal's one address for the machine,
  and because Project Hub passes the container only the variables its own config names: on 0.6.0,
  `MACHINE_ORIGINS` was stored there but never referenced, so the journal allowed nobody and the
  panel was refused while its token was valid.
- **Mixed content does not bite in this direction**: the panel is an `http://` LAN page calling
  an `https://` public one, which browsers allow. The reverse — the case argued against above —
  is still blocked, and still unwanted.
- `PUT /api/recipes/:id` exists for the panel's editor: identity is the content hash, so an edit
  used to be an import plus a delete. Shots keep their own `recipe_snapshot`, so replacing a row
  rewrites no history. Content another row already holds is a 409.

`server/test/tokens.test.ts` pins each of these.

**How a shot tasted arrives inside the file, not through a new route.** The machine's result card
asks "how did it taste?" and writes the answer as a `taste=sour|right|bitter` preamble key on the
upload. Ingest files it, on first insert only, as a tag: "sour", "just right" or "bitter".

- **A tag, not a column.** It is exactly what a tag already is, a word the operator could have
  typed, and it stays editable.
- **It does not mark the shot as journaled.** It still waits in "needs notes".
- **`reingest` never writes `tags`**, so a tag removed by hand is not resurrected from the file.
- **No route was widened.** The token still opens only `POST /api/shots`, as `tokens.test.ts`
  pins. Setting a tag after upload would have needed `PATCH /api/shots/:id` on a token, which is
  the widening the rule above forbids.
- **An unknown word is dropped, not stored** (`meta.taste` is null). `taste` is in `META_KEYS`, so
  it never reaches `config`.
- **The order is part of the contract.** A journal older than this would file the key under
  `config` as if it were a machine setting, so the journal is deployed before the machine page
  that sends it.

### The wire format still has three implementations

`app/AGENTS.md` forbids a fourth home for the wire format. This project consumes the **CSV file
format**, which is a different contract — that is why the import ban above is absolute rather than
stylistic. `docs/03-api.md` is still hand-synced to exactly `app/src/api/types.ts` and
`firmware/components/api/json.c`.

### What this DOES cost, honestly

The CSV becomes a **two-implementation contract**: `app/src/shotCsv.ts` writes it,
`journal/shared/src/columns.ts` reads it, in two projects that build separately with no codegen.

The reader is lenient so most of that cost never comes due. What leniency cannot absorb is a
column **renamed** or its **unit changed** — a rename reads as one column vanishing and another
appearing, and a unit change reads as nothing at all. **That edit must touch both**, and
`app/AGENTS.md` says so from the other side.

## Reading a shot file

Nine `#` preamble lines, then a header row, then one row per sample. Five of the six real
exports in `server/test/fixtures/` share a byte-identical 20-column header:

```
t_s,phase,pressure_bar,pressure_target_bar,brew_c,setpoint_c,brew_raw_c,steam_c,weight_g,
delivered_g,net_g,flow_gs,flow_gs_ema,pump_flow_mls,pump_pct,heater,pressure_mv,disturbed,sim,t_ms
```

**THE SIXTH IS THERE BECAUSE THEY ALL PREDATE THREE COLUMNS**, and a fixture set that only
knows one era cannot see the writer move. `shot-2026-09-21` is a current export carrying
`pump_applied_pct` after `pump_pct`, and `step_index` and `flow_target_mls` after `t_ms`; the
other five import with a warning saying they predate those, which is leniency working rather
than a fault. What the tests assert across the whole set is that no fixture has an **unknown**
column — that is the shape writer/reader drift takes, and `journal/` may not import `app/src`,
so a fixture from the current era is the only thing on this side that can notice it.

`docs/04-app.md` documents it from the writing side. What matters from the reading side:

- **~4 Hz, not 10.** `ctrl_task` writes the snapshot every 250 ms and the recorder dedupes on
  `elapsed_ms`, so a 19 s shot is 76 rows. Capped at 400, with a `# TRUNCATED` line past it.
- **An empty field is null, never zero**, and that survives to the database, the JSON and the
  chart. The writer emits nothing for a transducer that is not reporting; 0 bar is a legitimate
  reading on an idle machine, and an idle machine must not look like a dead sensor.
- **`heater` is the wire's 0.0–1.0 duty**, not a percentage. Only the chart scales it.
- **Two pump columns, and they are different numbers.** `pump_pct` is what the phase commanded —
  flat across a phase, and under pressure control not what the pump did. `pump_applied_pct` is
  what it got, after the control law, the min/cap window and the overpressure taper.
  `docs/03-api.md` calls the second one the one to plot; the chart here labels them `pump cmd`
  and `pump`, matching the machine's own screen so one curve does not read as two measurements.
- **Early weights go negative** — `-0.03`, `-0.07` in real files. The shot's zero is taken at the
  start edge and the cell drifts and rings under the group.
- **`delivered_g` and `net_g` diverge**, by a lot: 30.21 against 15.26 in one measured file.

### Lenient here, strict in `app/` — and both are right

`app/src/shotCsvImport.ts` matches the header as one exact string and reads columns positionally.
Correct there: it reads its own build's files inside one session, and refusing outright beats
silently drawing three series out of nine and looking like a shot where half the sensors failed.

**An archive is the opposite case.** It holds files from firmware builds spanning years, and under
a strict match the day a column is added is the day every file already stored stops being
re-readable — which is the entire point of keeping the raw file. So:

| | |
| --- | --- |
| Columns resolve **by name** | reordering is not a breaking change |
| Unknown columns are **kept** in `extra` | a future firmware column is never lost |
| Missing columns read as **null** | an older file still imports |
| The raw header is **stored** | "which build wrote this" stays answerable |
| An unknown `phase` is kept and flagged | a sixth phase must not cost the shot |

Still strict, and staying that way: `t_s` present and **ascending** (a file that goes backwards is
wrong data, not an old format — drawn, it folds over itself), a row's field count matching the
header's, and the null rule above. `shared/test/leniency.test.ts` tests each of these directly.

### The filename is the only clock

Nothing inside an export says when it was pulled: `t_ms` is milliseconds since boot and resets when
the machine does, `t_s` is relative to the shot. `shotFilename()` stamps the wall clock into the
name — `shot-2026-09-06-1637-19s-15.3g-target.csv` — and that is the only date this archive will
ever have. The name carries no offset, so it is read back as wall time **in `JOURNAL_TZ`**
(default `America/Sao_Paulo`), matching the writer's local getters. Not in the server's own zone:
it once was, the container runs in UTC, and every shot was stored three hours early — invisibly,
because the whole archive shifted together and a laptop in São Paulo never showed it. Shots
imported before the fix are corrected by `bun run reingest`, which reports each moved date; a
hand-set date is left alone.

A renamed file falls back to the filesystem mtime and records `pulled_at_source` saying so, and the
shot screen says it out loud. **A wrong date is invisible on a time axis** — a file copied between
machines carries a today, and every copied file carries the same one.

### First drop is the sustained crossing

Measured, and the first implementation got it wrong. In `shot-2026-09-06-1046` the net weight runs
0.00, −0.08, **0.56, 1.21**, 1.09, 0.88, 0.70 … and then decays back to 0.38. That is the
portafilter settling and the group pressurising against the cell, not coffee. A threshold tested
sample by sample reports first drop at **0.50 s** on a shot whose coffee had not started.

The distinguishing property is not the size of the crossing but whether it **lasts**: a disturbance
decays and coffee does not. `sustainedCrossing()` walks back from the end and returns the start of
the final unbroken run above 0.5 g. Across the five real files that gives 5.25, 6.25, 6.75, 5.75
and 11.5 s — the last being a shot with 9 s of preinfusion, so 2.5 s into its extraction.

## Which weight is the yield

A shot file carries two, and neither is the answer alone.

| | |
| --- | --- |
| `delivered_g` | Accumulated tick by tick, each step clipped to what the pump could have poured, and **frozen at the ending** by the firmware. The weight at the cut — defensible, and short by the drip (~2 g through a puck). |
| `net_g` | What the scale literally reads. It carries the drip, so it is the true cup weight — until something comes **off** the scale, when it is nonsense. |

Which to believe turns on **`net_at`**, added to the preamble when `app/` started latching net at
the end of the shot rather than reading it when `save CSV` is pressed. A file with no `net_at`
(or `net_at=live`) had its net read at an arbitrary later moment — usually after the cup was
lifted. Five of the operator's first nine shots are that, reading −296 g against 30 g poured, and
one of them produced a brew ratio of **1:−19**.

`shotYield()` in `shared/src/metrics.ts` decides: believe `net` when the writer latched it,
otherwise believe it unless it sits more than 2 g **below** `delivered`, which can only mean weight
left the scale — a clean shot only ever gains after the ending. The threshold comes from the drip
figures measured in `docs/03-api.md`, 2.0 g through a puck and 4.04 g free-flow, both of which push
net up.

It is **derived in `serialise.ts`, not stored**, so the rule can improve without a migration, and
`net_g` and `delivered_g` stay exactly as the file gave them.

## What is stored

Four tables. Journal fields live **on the shots row**: the relation is one-to-one and every list
query wants them, so a join would buy nothing but a join.

```
coffees        name, roaster, origin, process, roast_date, opened_on, notes, archived

recipes        content_hash UNIQUE, recipe jsonb, created_at

shots          sha256 UNIQUE, filename, raw_csv, recipe_snapshot jsonb, recipe_hash
               pulled_at, pulled_at_source
               ended, duration_s, delivered_g, net_g, sample_count, truncated, sim
               config jsonb, preamble[], header, unknown_columns[], missing_columns[]
               peak_bar, avg_extract_bar, peak_flow_gs, avg_extract_flow_gs,
               first_drop_s, preinfusion_s, extract_s, brew_c_mean, brew_c_sd
               coffee_id, dose_g, grind, grind_note, rating,
               acidity, bitterness, body, notes, tags[], journaled_at

shot_samples   (shot_id, t_s) PK, phase, the 17 numeric columns, extra jsonb
```

- **`sha256` is what makes bulk upload safe to repeat.** Drop the same folder in twice and the
  second run reports duplicates per file rather than doubling the archive. Hashing happens *before*
  parsing, because the common bulk case is re-dropping a folder that is mostly already here.
- **`raw_csv` is kept**, ~12 KB a shot, and round-trips byte for byte. Metrics are derived at
  ingest, so a fix in `metrics.ts` does not reach shots already imported — the stored file is what
  makes that reversible without asking the operator to re-upload. **Do not drop it to save space.**
- **Sample columns keep the CSV's own names**, snake_case, from file to row to JSON. Against the
  style everywhere else in this repo, and deliberately: the alternative is twenty entries of pure
  restatement and one more place to drift.
- **`grind` is numeric** so it can be plotted against rating. `grind_note` takes whatever the
  number cannot carry.

## The screens

Seven routes. Four are places — **Home, Shots, Beans, Recipes** — and sit in the header (a bottom
bar on a phone); **Import** is an action and is the one filled button beside them. Account, the
build number, sign-out and the **Light / Dark / System** appearance switch live behind the round
account button (the sign-in page carries the switch on its own). System is the default; a choice
is kept in this browser's `localStorage` and nowhere else.

**The look is the Philcoino design system**
(https://claude.ai/artifact/FruVmP5KtHuYstNnp4oyR7), "a well-kept hi-fi in a warm kitchen", in its
**Walnut & Brass** palette, the same as the machine's (`docs/04-app.md`, "The look"). Its values
live in `journal/client/src/index.css`:

- linen and walnut grounds;
- one petrol-teal accent for actions;
- brass for identity only: the steam in the mark, star ratings, the product name, and the one
  featured card on Home;
- Bricolage Grotesque for words and JetBrains Mono for every figure and label.

The fonts come from `@fontsource-variable`, bundled rather than fetched.

The two stylesheets are copies, not imports, because these build separately. They share the token
*names*, the values and the `--pc-chart-*` series byte for byte, because a curve has to look the
same here as it does in the kitchen. What differs is the machine's larger type and its three extra
colours for heat and the shot control.

**The theme key stays `pc-theme`.** The journal is on a different origin from the machine, so a
shared key would share nothing, and renaming it would drop every saved choice.

- **Home** — opens with a sentence about you ("7 shots are waiting for notes."), then the shots
  still waiting, because taste fades and that is the one job here with a clock on it. A shot saved
  from the machine's result card already shows what it tasted like ("tasted "just right""). Below
  are the dial-in loop (the page's one brass-washed card), the last shot, repeatability and
  recent.
- **Shots** — a sticky filter bar (search with `/`, bean, all / needs notes / rated), grouped by
  day; ticking up to four opens a compare tray that shows each shot in the colour compare will
  draw it in.
- **Shot** — first a sentence reading the shot back in plain words, built only from fields the
  record has: "**33.3** g from **18.0** g in **30** s, a **1:1.9** ratio, peaking at **9.1** bar.
  At the machine it tasted just right." A null figure is left out of it, never guessed. Then two
  tabs:
  - **Shot** is the page: the chart with its series chips, then the journal editor under it, then
    "What happened" with the derived figures. That section is folded by default, with its
    headline figures on the summary line.
  - **Raw** is the recipe and the machine config in force when the shot *started*.

  A first cut split the chart and the notes into separate tabs. In use they belong in one view,
  because the notes are written while reading the curve. The tab is kept in the URL hash (`#raw`).
  Both panels stay mounted and only the inactive one is hidden: unmounting Shot would silently drop
  an unsaved write-up and take ⌘S with it. The editor tracks unsaved changes, saves with ⌘S, and
  J/K (or "Next shot") step through the list without going back to it.
- **Compare** — two to four shots on one set of axes, **coloured by shot** with the channel as line
  style, because on that screen the shot is what needs telling apart. An alignment toggle switches
  between t=0 and first drop: two shots that both took 6 s to first drop but ran 4 s and 9 s of
  preinfusion are not comparable from zero, and overlaying them that way makes one look slow when
  it was only started earlier.
- **Import** (`/upload`) — drag-drop, one file or a folder's worth, with a per-file result and a
  straight route into writing the new shots up.
- **Beans** (`/coffees`) — bags as cards with days off roast, open / finished. Every field of a
  saved bag can be edited, because a bag with shots on it cannot be deleted and entered again.
- **Recipes** — file library as a list beside the chosen recipe: step details and the recipe
  graph, export, and a link to the shots that used it. A shot's executed recipe draws the same
  graph.

### The dial-in loop

The homepage's reason to exist. For the bean currently in play it plots **rating against grind**
and says, in a sentence, whether finer or coarser is winning.

It is deliberately reluctant. It needs **four rated shots and two distinct grinds** before it says
anything at all; it splits at the median rather than fitting a line through five points; on an odd
count it leaves the median shot out of both halves so one shot cannot decide the direction; and
below half a star of separation it reports *no clear direction yet*. **A dashboard that always has
an opinion is one nobody believes twice**, and a hint that turns out to be noise costs a bag of
coffee to disprove.

Underneath: a consistency strip over the last 20 shots — shot time, yield, peak pressure and brew
temperature, each as mean ± σ with a sparkline — and the recent log.

## Security

The journal began Tailscale-only, with the password as a second lock. It is now **public**, behind
Project Hub's Caddy, so the password is the only lock and is treated as one.

- **One account, stored.** A single-row `account` table holds the reset address and an argon2id
  hash (`Bun.password`). `JOURNAL_PASSWORD` and `JOURNAL_EMAIL` seed it on the **first boot only**
  and are ignored afterwards — the server logs that on every boot, because "I changed `.env` and
  the old password still works" is otherwise baffling. Still no user table and no registration:
  there is one person.
- **Sessions can be revoked.** The signed HTTP-only cookie carries the account's
  `session_epoch`, and every password change or reset bumps it, so every cookie already issued
  goes stale at once. A stateless cookie has no other revocation, and a reset that left a stolen
  session alive for thirty days would miss the case it most exists for. The epoch is read per
  request, not cached, because `bun run set-password` bumps it from another process. Rotating
  `SESSION_SECRET` still works too.
- **The cookie is `Secure` behind the proxy.** Caddy ends TLS and forwards plain http with
  `X-Forwarded-Proto: https`; the cookie follows that header, since the URL alone would never say
  https. Its path is the base path, so under path routing it is not sent to sibling apps on the
  same host.
- **Reset by email.** "Forgot the password?" sends a single-use link that expires in 30 minutes.
  Only the token's sha256 is stored. The answer is identical for a known and an unknown address,
  and the mail is sent without being awaited so the timing does not differ either. Using a link,
  or changing the password, kills every other outstanding link. **The link is built from
  `PUBLIC_URL` and never from `Host` or `X-Forwarded-Host`** — a link built from the request is
  the classic reset-poisoning hole, where a forged host puts a genuine token in the operator's
  inbox pointing at someone else's server. Without `PUBLIC_URL`, `SMTP_URL` and `MAIL_FROM` the
  route answers 503 rather than pretending. **Not yet sent through a real SMTP provider**: the
  flow is tested with a stub transport and the nodemailer path only seen failing against a closed
  port.
- **Rate limits**, in memory, per client: ten sign-ins per 15 minutes, three reset requests an hour,
  and five reset emails an hour across everyone. The client is the **last** `X-Forwarded-For`
  entry — Project Hub's Caddy sets no trusted proxies, so it appends the peer it saw and anything
  earlier is whatever the client chose to send.
- **Account changes ask for the current password**, although the session is already proven: a
  browser left signed in is not the operator, and the reset address is the key to the account.
  They refuse with 403, not 401, which the client would read as being signed out.
- **The way back in when mail is broken:** `bun run set-password` in the container (`docker
  compose exec app bun run set-password`). It signs everyone out like any other change.
- **Compose publishes to `127.0.0.1` only.** Never `0.0.0.0`. Self-hosted, a proxy on the same host
  reaches it on loopback; under Project Hub the mapping is unused and Caddy dials the container on
  the project network. Postgres is never reachable from outside.
- `PATCH /api/shots/:id` can only write journal fields. A measurement that came out of the machine
  is not editable.

## Running it

```sh
cd journal
cp .env.example .env          # set JOURNAL_PASSWORD, JOURNAL_EMAIL and SESSION_SECRET
docker compose up --build     # the whole thing

bun install && bun run dev    # or: client on :5173, server on :3001
bun test                      # the parser and the metrics — run it
bun run check                 # tsc across all three workspaces
```

Both published ports are configurable (`APP_HOST_PORT`, `DB_HOST_PORT`) because 8080 and 3000 are
among the most contended ports on any machine running more than one stack, and docker only
complains at `up`, after the image has built.

### Under a path prefix, or on a subdomain

Project Hub routes an app one of two ways, and the journal runs under both with the same image.

**Subdomain** serves it at `/` and sets no `BASE_PATH`. Nothing to do.

**Path** mounts it at `/platform/<id>` and injects `BASE_PATH` with that value. By default it
forwards the prefix **unstripped**; its `stripPrefix` option takes it off. The server accepts both:
`stripRequestBase()` in `server/src/spa.ts` removes the prefix from any request that carries it,
on a whole-segment match, and passes the rest through untouched — which is also what the health
probe sends, since it dials the container directly. The routes never see the prefix either way.

The browser does see it, so the server writes it into `index.html` at request time: asset URLs
become absolute under it, and `window.__BASE__` carries it to `client/src/base.ts`, which the
router, the API client and every built href go through. Vite builds with `base: "./"` so the bundle
assumes no mount point; one image serves any prefix, or none. The session cookie's path is the
prefix.

For Project Hub: health path `/api/health` (open, 2xx in either mode); production secrets
`JOURNAL_PASSWORD`, `JOURNAL_EMAIL`, `SESSION_SECRET`, `PUBLIC_URL`, `SMTP_URL`, `MAIL_FROM`.
`PUBLIC_URL` must include the prefix in path mode — Project Hub does not tell the app its own
public address.

Deploys are driven by a `journal-v*` tag: `.github/workflows/journal-deploy.yml` runs `check` and
`test`, then POSTs the tagged sha to the hook URL in the `HUB_DEPLOY_URL` repository variable,
authorised by the `HUB_DEPLOY_HOOK` repository secret. Not yet run — the workflow has never fired.

**`journal/` is outside the machine's build.** Its own toolchain, its own compose file. Nothing
here may ever end up in the SPIFFS image, and the machine's partition budget is not this project's
concern.

`./pc journal <sub>` forwards to `bun` or `docker compose` inside this directory, which is a
launcher and not a wiring-together: no import crosses, no config is shared, and
`scripts/build-web.sh` never learns this project exists. The rule it replaced said "do not wire it
into `pc`" — the version that survives is **`pc` may start it; nothing from here may enter the
machine's build.** It is also versioned and released on its own cadence, with its own tag prefix;
see [08-releases](08-releases.md).

## Unlike `app/`, this has tests

`app/` says typecheck is its only gate, and for a UI driven by hand against a live machine that is
defensible. It is not defensible here: **a parser bug does not look like a broken screen, it looks
like a plausible shot with a wrong number in it**, filed away and compared against for years.
`firmware/host-tests/` is the precedent — pure logic gets tested because pure logic is where the
silent failures live.

The fixtures are **genuine exports**, not synthesised, which is the point: they carry the negative
opening weights, the delivered/net divergence and the real 4 Hz cadence a hand-written file would
tidy away.

> The repo's `.gitignore` has a blanket `*.csv`, so there is an explicit
> `!journal/server/test/fixtures/*.csv` exception. Without it the fixtures never commit and the
> suite is green locally and empty on a fresh clone — which is why the first test asserts there
> are six of them.

## Recipe files and shot associations

The Recipes screen imports, displays, exports and deletes versioned recipe files. Postgres
adds a `recipes` table (`id`, unique `content_hash`, `recipe` JSONB, `created_at`); shots add
nullable `recipe_snapshot` and `recipe_hash`. Hash matching associates entries with shots
without a foreign key that could rewrite history on deletion. Shot details can save a snapshot
into the library. Authenticated `/api/recipes` GET lists entries with matching shot counts;
POST imports a single/library file and returns imported/duplicate counts; DELETE `/:id` removes
only the library entry. [10-recipes](10-recipes.md) defines the separate file contract.
Journal still never connects to the machine or imports its API types.

`GET /api/shots?recipe=<content_hash>` filters the shot list for recipe-library links.
