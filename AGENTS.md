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
(see `app/AGENTS.md`).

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
problem**, so do not shrink it on those grounds.

**SPIFFS has no directories.** It stores each file's entire path as one flat object name, capped
by `CONFIG_SPIFFS_OBJ_NAME_LEN` (default 32, ours 160, ceiling 188). Vite's hashed paths run
~30 characters, so there is plenty of room — the 160 dates from `expo-router`'s bundled asset
paths, which reached 117. Left as-is deliberately: `web_ui.c` sizes buffers from it and there is
nothing to gain. `scripts/build-web.sh` fails the build if a path outgrows it.

**Flash operations disable the flash cache**, stalling any ISR that is not IRAM-resident. The
zero-cross ISR is `IRAM_ATTR` with `ESP_INTR_FLAG_IRAM` for exactly this reason. Anything that
reads flash at runtime — NVS writes, serving web assets — is safe only because of that; do not
weaken it. See `docs/02-firmware.md`.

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
scripts/        build-web.sh, with-idf.sh, smoke-test.sh, bench harnesses
```

## Conventions

Comments explain **why**, at length where the reason is non-obvious, and record what was measured
or what failed. Match that: a comment restating the code is noise here, but a comment recording
why a constant is 160 rather than 32 is the point. Keep the existing voice — direct, specific,
no hedging.

Prefer fixing a cause over adding a workaround, and say plainly when something is unverified.
Several docs carry explicit "not yet run on hardware" markers; keep them honest.
