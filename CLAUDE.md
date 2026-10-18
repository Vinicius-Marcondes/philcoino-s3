# Philcoino-S3

A retrofit controller for a single-boiler espresso machine. ESP32-S3 firmware in C, and a
React/TypeScript web client in `app/`, built by Vite and served by the machine from its own
flash. **The browser is the only client** — there is no mobile app (see M13 in
`docs/06-roadmap.md` for why the iOS one was dropped).

**This machine heats water and switches mains.** `docs/01-hardware.md` carries the mains safety
notes; `firmware/components/machine/safety.c` carries the interlocks. Nothing in the networking
path may touch an actuator directly, and no convenience feature is allowed to compromise the
control path.

Read `docs/00-overview.md` first. The docs are a flat numbered set and are **authoritative** —
if you change behaviour, change the doc in the same commit.

## Build and flash

`./pc` at the repo root is the entry point. Run `./pc help`. A `Makefile` forwards to it.

```sh
./pc deploy              # compile web UI + firmware, flash both
./pc deploy --web-only   # UI only: ~10 s, no firmware write
./pc dev                 # web UI with hot reload, no flashing
./pc test                # host tests      ./pc check   # app typecheck
./pc idf <args...>       # any raw idf.py command inside the IDF env
./pc journal <sub>       # the journal stack — dev, test, up, down, …
./pc release <c> <ver>   # bump, commit and tag — 'all' and bump levels too
```

Do not hand-roll `source .../activate_idf...sh` in a script. It guards itself on `${0##*/}` and
calls `exit 1` when sourced from a non-shell, which exits *your* script — and it exposes `idf.py`
as a shell function that cannot survive an `exec`. `scripts/with-idf.sh` already solves both.

**Compiling the client and flashing are separate steps, in that order.** `./pc firmware` packs
whatever is already in `firmware/web/` into the SPIFFS image; it does not run vite. After
touching `app/src`, use `./pc deploy` or `./pc build`.

## Upstream: Gaggiuino

The control system is a **deliberate port**, not an invention. The operator asked for the same
system rather than a new one, so upstream is the reference — where this machine differs, it is
because something forced it, and every such deviation is recorded in `docs/05-control.md`.

**https://github.com/Zer0-bit/gaggiuino** — branch **`release/stm32-blackpill`** (not `main`;
`main` carries only the README).

**Before changing pump, pressure or shot-profile behaviour, read how Gaggiuino does it first.**
Diverging by accident is the failure to avoid: it costs a working control law and there is no
test that catches it. Diverging on purpose is fine — write down why, next to the code.

| What | Where upstream |
|---|---|
| Shot phases, transitions, stop conditions | `lib/Common/profiling_phases.{h,cpp}` |
| How a profile is assembled from settings  | `src/gaggiuino.ino` — `updateProfilerPhases()`, `addPreinfusionPhases()`, `addSoakPhase()` |
| The pump control law and flow model       | `src/peripherals/pump.cpp` |
| Their defaults                            | `src/eeprom_data/default_profiles.h` |

Fetch a file with `curl -sL
https://raw.githubusercontent.com/Zer0-bit/gaggiuino/release/stm32-blackpill/<path>` — the repo
is large and cloning it to read three files is not worth it.

**Licence: CC BY-NC 4.0 — attribution required, non-commercial only.** This is stricter than
anything else in the tree and it is not optional. `firmware/components/machine/pump_pressure.{c,h}`
is ported code and keeps its notice; `README.md` carries the attribution. Anything further
ported from upstream must do both.

## Invariants that bite

These are all silent failures. Each one cost real debugging; none is theoretical.

**One wire format, three implementations, hand-synced.** `docs/03-api.md` is the contract;
`firmware/components/api/json.c` serialises it; `app/src/api/types.ts` types it. Change one,
change all three, in the same commit. There is no codegen. **Do not add a fourth** — in
particular, do not write a second UI, and do not reintroduce React Native to get one
(see `app/AGENTS.md`). `journal/` does not count and must never start to: it reads the CSV file
format, not the wire format, and importing `app/src/api/types.ts` there would make it four.

**The shot CSV is now a contract too, with two implementations.** `app/src/shotCsv.ts` writes it
and `journal/shared/src/columns.ts` reads it, in two projects that build separately. The reader is
deliberately lenient — it resolves columns by name and keeps ones it does not know — so **adding**
a column is safe and needs no coordination. **Renaming a column, or changing its units, is not**:
a rename reads as one column vanishing and another appearing, a unit change reads as nothing at
all, and neither is detectable from the reading side. That edit touches both, in the same commit.

**Three components, three versions, three tag prefixes.** `firmware/version.txt`,
`app/package.json` and `journal/package.json`, tagged `firmware-vX.Y.Z`, `app-vX.Y.Z` and
`journal-vX.Y.Z`. `./pc release <component> <version> [...]` is the only thing that should
edit those files — it takes several components at once (`all patch`, or explicit pairs) and makes
one commit with a tag per component. Every build stamps itself, and the shot CSV records the pair that produced it — so
**adding a CSV column is a minor version, renaming one or changing its units is a major**, which
is the same distinction the CSV rule above draws. `docs/08-releases.md` is the contract.

**`sdkconfig.defaults` only applies to symbols not already in `sdkconfig`.** A misspelled symbol
is ignored outright, and a symbol the generated `sdkconfig` already sets explicitly will *not*
pick up a new default. After editing, always confirm:
```sh
grep -E "YOUR_SYMBOL" firmware/sdkconfig
```
`firmware/sdkconfig` is gitignored and holds the Wi-Fi credentials — patch it in place, never
delete it to force regeneration.

**The HTTP catch-all must be registered last.** `web_ui_start()` registers a wildcard route, and
`httpd_register_uri_handler()` checks for duplicates by running the server's matcher over the
existing table — so once that route exists, every later registration returns
`ESP_ERR_HTTPD_HANDLER_EXISTS`. `main.c` wraps the others in `ESP_ERROR_CHECK`, so getting the
order wrong panics the board on every boot. **New routes go above the `web_ui_start()` call.**

**The socket pool has to allow for a browser.** `max_open_sockets` may not exceed
`CONFIG_LWIP_MAX_SOCKETS - 3` or `httpd_start()` rejects the config. It also needs real
headroom: a browser opens several parallel connections, and with `lru_purge_enable` a full pool
evicts the *least recently used* socket — which is whichever telemetry socket has been quietly
receiving. Shrinking this silently kills one client's live view whenever another loads the UI.
The reasoning was written around a phone app that no longer exists; **two browsers are the same
problem**, so do not shrink it on those grounds. And every socket needs a TCP control block
from a *separate* pool: `CONFIG_LWIP_MAX_ACTIVE_TCP` must stay at or above
`CONFIG_LWIP_MAX_SOCKETS`, or lwIP drops SYNs silently before httpd's LRU purge can fire.

**One WebSocket client must never be able to stall the httpd task.** Each telemetry frame is a
blocking `send()` in the task that also accepts connections. `ws_telemetry.c` allows one frame in
flight per client and drops a client whose send fails. Without that, one phone asleep with the page
open wedged the whole server: it answered ping and refused browsers for minutes. **Never call
`httpd_queue_work()` (or `httpd_sess_trigger_close()`) from inside a work item.** Under
`CONFIG_HTTPD_QUEUE_WORK_BLOCKING` that can deadlock the httpd task on itself. See
`docs/02-firmware.md`.

**SPIFFS has no directories.** It stores each file's entire path as one flat object name, capped
by `CONFIG_SPIFFS_OBJ_NAME_LEN` (default 32, ours 160, ceiling 188). Vite's hashed paths run
~30 characters, so there is plenty of room — the 160 dates from `expo-router`'s bundled asset
paths, which reached 117. Left as-is deliberately: `web_ui.c` sizes buffers from it and there is
nothing to gain. `scripts/build-web.sh` fails the build if a path outgrows it.

**Flash operations disable the flash cache**, stalling any ISR that is not IRAM-resident. The
zero-cross ISR is `IRAM_ATTR` with `ESP_INTR_FLAG_IRAM` for exactly this reason. Anything that
reads flash at runtime — NVS writes, serving web assets — is safe only because of that; do not
weaken it. See `docs/02-firmware.md`.

**The firmware version comes from the environment only because `CMakeLists.txt` copies it there.**
ESP-IDF documents `PROJECT_VER` as environment-first, but that describes `tools/cmakev2/`.
`firmware/CMakeLists.txt` includes `tools/cmake/project.cmake`, which tests
`if(NOT DEFINED PROJECT_VER)` against the **CMake variable** and never reads the environment — so
without the explicit copy, `firmware/version.txt` wins and an exported `PROJECT_VER` is ignored
with no warning. Worse, `PROJECT_VER` is read at *configure* time and cmake cannot notice an
environment variable changing, so after a commit ninja relinks an image still stamped with the
previous sha. `pc` compares against `firmware/build/project_description.json` and reconfigures when
they differ. Both halves are silent when broken: the build succeeds and the number is merely wrong.
Check with:
```sh
grep project_version firmware/build/project_description.json
```

**`-Werror=comment` is on.** Writing `/*` inside a C comment fails the build. Refer to the
wildcard route in prose, not as a literal.

## Layout

```
pc              build / flash / run
docs/           the design, flat and numbered — authoritative
firmware/       ESP-IDF v6.0.2, C. components/{api,machine,store,philcoino_hal}
  host-tests/   native ctest suite for the pure logic — run it, it catches real bugs
  web/          built web UI, gitignored except .gitkeep (CMake needs the dir)
app/            the web client — React + Vite + Tailwind. See app/AGENTS.md
journal/        the shot journal — a SEPARATE stack, not part of the machine.
                Bun/Hono + Postgres + React in Docker. See journal/AGENTS.md
scripts/        build-web.sh, with-idf.sh, version.sh, smoke-test.sh, bench harnesses
site/           the project's home page and install guide — static HTML, EN + PT,
                published to the gh-pages branch by ./pc site publish
```

**`journal/` is outside the machine.** Its own toolchain, its own compose file, its own dependency
list; nothing in it may ever end up in the SPIFFS image. `./pc journal <sub>` forwards to its
`bun` and `docker compose` commands as a convenience — a launcher, not a wiring-together, and
`scripts/build-web.sh` must never learn it exists. It reads the CSVs
`app/` writes and **never talks to the machine** — no import from `app/src`, no call to the REST
API or the WebSocket. **The traffic runs one way: the machine's page calls the journal**, with a
device token the machine stores and hands to the page (`GET /api/journal`), for the recipe library
and shot upload only. The firmware itself never opens a connection to anything, and the journal
server never requests the machine. `docs/07-journal.md` makes the argument for why that keeps the
"no shot history" non-goal intact, and `docs/06-roadmap.md` the one for moving recipes there;
`journal/AGENTS.md` carries the rules. Outside that link, if you are working on the firmware or the
client, that directory is not your concern and changing it is not part of your change.

**`site/` summarises the docs; it does not replace them.** Every number in the install guide
(pins, ratings, measured values) links to the `docs/` section that owns it, and the doc wins a
disagreement. It still goes stale silently, so **a change to the pin map, the parts, the bring-up
order, the `./pc` flashing commands or a menuconfig option updates `site/guide/` (Portuguese, the
default) and `site/en/guide/` in the same commit** — both languages, step and section ids identical between
them, because the language switch carries the hash across. Plain HTML and one stylesheet, no
build step and no workflow: `./pc site dev` serves it, `./pc site publish` pushes the committed
tree to `gh-pages` and asks first. Its design is the "Philcoino Site" canvas,
**https://claude.ai/artifact/Fux4yD4DNgexprWvmemEM1**, composed from the Rebrand canvas below.

## Git

`docs/09-git.md` is the full set. The short version:

- Branches `<type>/<kebab-description>` off `main` — `feat/pressure-soft-start`.
- Commits are Conventional, lowercase scope, and the subject is **a sentence with no
  full stop** saying what was true: `fix(control): the ramp disarmed the very loop it
  was meant to soften`.
- **The body is the point.** Wrap at 80, prose not bullets, and record what was
  measured, why the obvious reading was wrong, and what you deliberately did not do.
  Read `7dd3c7b` before writing your first one. A one-liner is for a change that
  genuinely carries no reasoning; a behaviour change is never one.
- `git config commit.template .gitmessage` once per clone — `commit.template` is local
  config and does not travel with the repo.
- **CI is the journal's deploy, and nothing else.** `.github/workflows/journal-deploy.yml`
  runs the journal's gates and deploys it to Project Hub on a `journal-v*` tag. Nothing
  builds the firmware or the client, and no other workflow may join it. Run `./pc test`,
  `./pc check`, `./pc journal test` and `./pc build` yourself.
  **Pushing a `journal-v*` tag is a production deploy** — when one is needed and the
  whole branch → PR → tag → push sequence with `gh` are in `journal/AGENTS.md`.

`.claude/skills/release/` drives `./pc release`; `.claude/README.md` says why the
hardware-touching `./pc` commands sit behind a permission prompt.

## Conventions

Comments explain **why**, at length where the reason is non-obvious, and record what was measured
or what failed. Match that: a comment restating the code is noise here, but a comment recording
why a constant is 160 rather than 32 is the point. Keep the existing voice — direct, specific,
no hedging.

Prefer fixing a cause over adding a workaround, and say plainly when something is unverified.
Several docs carry explicit "not yet run on hardware" markers; keep them honest.

## Design: the Philcoino design system, rolling out over the Rebrand canvas

**https://claude.ai/artifact/FruVmP5KtHuYstNnp4oyR7** — the "Philcoino" Design System artifact,
"a well-kept hi-fi in a warm kitchen", palette **Walnut & Brass**. It is the design for all three
surfaces and is being rolled out one at a time:

- **The machine panel (`app/`) and the journal (`journal/client/`) follow it now.** Read its
  README and the section for the surface (`03-machine.md` or `04-journal.md`) and the component
  cards before touching either. The tokens are in `app/src/index.css` and
  `journal/client/src/index.css`. `docs/04-app.md` "The look" and `docs/07-journal.md` "The
  screens" record the choices that are each surface's own.
- **The site still follows its own canvas, composed from the Rebrand canvas below**, until its
  rollout. When it moves, update this section in the same change.

Read it with the Artifact tool (`action: "read"`, `path: "project/README.md"`), never with
WebFetch or curl. Three alternative palettes (Aluminium & Cobalt, Oat & Plum, Valve & Dial) are
recorded in its Palettes section for a possible future theme picker, and are not in use.

### The Rebrand canvas (the site, until it moves)

**https://claude.ai/artifact/7rJ58Ynd85txCHFVyqrnWm** — the "Philcoino Rebrand" Design canvas.
It is the design both UIs were rebuilt from. It remains the reference for `site/`, through the site
canvas. Its `Machine*` and journal boards are superseded by the design system above and are kept
only as history. Read it with the Artifact tool (`action: "read"`, `path:
"project/<board>.dc.html"`), never with WebFetch or curl.

| Boards | What they are |
|---|---|
| `Components`, `MachineFoundations` | the shared parts and the machine's tokens, type scale and colours — read these first |
| `Machine*` (`LiveReady`, `LiveShot`, `LiveSteam`, `Fault`, `Graph`, `Recipes`, `Scale`, `Settings`, `Desktop`) | the machine panel **as it was** — superseded for `app/` |
| `Main`, `Home`, `Shots`, `Shot`, `Compare`, `Beans`, `Recipes`, `Import`, `SignIn`, `Phone*` | the journal **as it was** — superseded for `journal/client/` |

**Before touching any screen, component or style, read the board for it and match it** — layout,
spacing, radii, type, colour and the states it draws. A new screen or control is composed from
what `Components` already has; do not invent a new colour, font, radius or component style to
get one. If the canvas has nothing close, say so and ask rather than improvising a look.

For both, the design is the reference and the stylesheets are the values. `app/src/index.css` and
`journal/client/src/index.css` hold the tokens, and the "no hex in a `.ts`/`.tsx`" rule in
`app/AGENTS.md` and `journal/AGENTS.md` still holds — match the canvas *through* those tokens,
never by pasting its hex codes into a component. Where code and design disagree on purpose (the
machine's glance-sized readouts, `hot` / `go` / `stop`, START/STOP in one slot that is never scrolled away), the
reason is written in `docs/04-app.md` "The look" and wins; a disagreement with no written reason
is drift, and the design wins.

Do not edit the canvas or the design system unless asked. If a change to the UI is deliberate and the canvas should
follow it, say so in the reply.
