# Philcoino-S3

An ESP32-S3 controller for an espresso machine, with a web UI it serves itself over the local
network.

One boiler, one heating element, two thermocouples, a vibratory pump on a triac dimmer, and a
load cell under the cup. The firmware runs the machine on one CPU core and serves an HTTP +
WebSocket API on the other. The UI sets temperatures, drives the pump, and stops the shot on
time or on weight.

**Project site, with a step-by-step install guide in Portuguese, and in English under `/en/`:**
<https://vinicius-marcondes.github.io/philcoino-s3/> — the source is [`site/`](site/).

> ⚠️ **This project switches mains voltage into a water-filled metal vessel.**
> Read [`docs/01-hardware.md`](docs/01-hardware.md) before wiring anything. The machine's
> original thermal fuse and mechanical over-temperature thermostat **must stay in circuit**.
> No firmware interlock replaces them.

## Status

Well past M0 — see [`docs/06-roadmap.md`](docs/06-roadmap.md) for what is done, what is written
but unverified, and what is still open. Milestones through M12 are built, and **M13 replaced the
React Native client with a plain web SPA**, now running on the machine with reads and writes both
confirmed against real hardware.

The machine layer can also run against a simulated boiler, so a bare ESP32-S3 with nothing wired
to it serves the real API.

## Scope

Deliberately minimal. Local network only, single user, no authentication, no TLS. One client: a
browser, served by the machine itself. There is no mobile app — there was an iOS one, and it was
dropped because a free-Apple-ID development build re-signs every seven days, which is untenable
for a control panel. This is a rewrite of an earlier project that grew past the point of being
fun to work on — the goal here is a working machine with the least code that does the job.

## Layout

```
pc             build / flash / run — start here, or `./pc help`
docs/          the design — read 00-overview.md first
firmware/      ESP-IDF v6.0.2 project (C)
app/           the web UI — React + TypeScript, built by Vite
scripts/       bench harnesses, smoke tests, web build
site/          the project site — home page and install guide, static, EN + PT
```

`app/` is the whole front-end, and there is only one: it builds to a static bundle that lives in
the machine's own flash and is served by the firmware. A phone reaches it through its browser
like anything else.

## Documentation

| Document | Contents |
| --- | --- |
| [`00-overview.md`](docs/00-overview.md) | System diagram, MVP scope, glossary |
| [`01-hardware.md`](docs/01-hardware.md) | Pin map, wiring, **mains safety**, machine parameters |
| [`02-firmware.md`](docs/02-firmware.md) | Task and core split, module boundaries, state machine |
| [`03-api.md`](docs/03-api.md) | REST + WebSocket contract — the seam between the two halves |
| [`04-app.md`](docs/04-app.md) | The web client — screens, connection handling, how it is built |
| [`05-control.md`](docs/05-control.md) | PID, the swappable controller interface, temperature curves |
| [`06-roadmap.md`](docs/06-roadmap.md) | Milestones |
| [`07-journal.md`](docs/07-journal.md) | The shot journal — a separate stack that never talks to the machine |
| [`08-releases.md`](docs/08-releases.md) | Versions, git tags and how a release is cut |
| [`09-git.md`](docs/09-git.md) | Branches, commit messages, pull requests |

## Building

### Firmware

One command builds the web UI and the firmware and flashes both:

```sh
./pc deploy          # or: make deploy
./pc help            # every other command
```

`./pc` handles sourcing the ESP-IDF environment and finding the serial port. A `Makefile`
forwards to it, so `make deploy` and tab completion work too.

| | |
| --- | --- |
| `./pc deploy` | compile web + firmware, flash both |
| `./pc deploy --web-only` | reflash just the UI, ~10 s, no firmware write |
| `./pc dev` | vite dev server for the web UI — hot reload, no flashing |
| `./pc build` | compile both, no flashing |
| `./pc ota` | build and push over Wi-Fi — no cable |
| `./pc monitor` | serial monitor |
| `./pc test` / `./pc check` | host tests / app typecheck |

Then the machine is at `http://philcoino-s3.local/` in a browser, and `/api/state` for the
JSON.

**Compiling React and flashing are separate steps, in that order.** `./pc firmware` packs
whatever is already in `firmware/web/` into the SPIFFS image — it does not run vite. After
changing anything in `app/src`, use `./pc deploy` or `./pc build`, not `./pc firmware` alone.

Once a board has been flashed once, `./pc ota` pushes over Wi-Fi instead — firmware **and** the
web UI, no cable. It needs the machine **idle**. By default it always sends the firmware and
sends the UI only if it has changed, so a one-line C tweak does not drag 2 MB of unchanged
SPIFFS along with it; `--app-only` and `--web-only` narrow it.

The two halves behave differently and it is worth knowing which you are doing. The firmware
lands in the spare app slot and takes effect on a reboot, and a push that fails to boot is
rolled back by the bootloader. The UI overwrites the only copy there is and needs no reboot, but
has nothing to fall back to — a failed web push leaves the UI answering 503 until you push
again. Neither can hurt the machine. See [03-api](docs/03-api.md).

Flash over the board's **UART bridge** port; the native USB port cannot auto-reset. A board
being set up for the first time needs the target selected once:

```sh
./pc idf set-target esp32s3
```

`./pc idf <args...>` forwards anything to `idf.py` inside the IDF environment, for the commands
that are not wrapped — `erase-flash`, `partition-table`, `reconfigure`, and so on.

<details>
<summary>Doing it by hand, without <code>./pc</code></summary>

```sh
./scripts/build-web.sh
source /Users/vinicius/.espressif/tools/activate_idf_v6.0.2.sh
cd firmware
idf.py set-target esp32s3
idf.py build
idf.py -p /dev/cu.usbmodem* flash monitor
```
</details>

Requires ESP-IDF **v6.0.2**. The board is an ESP32-S3-N16R8 (16 MB flash, 8 MB octal PSRAM),
flashed over its UART bridge port — see above.

Wi-Fi credentials and the simulator flag live in menuconfig, under **Philcoino**:

```sh
idf.py menuconfig
```

They are written to `sdkconfig`, which is gitignored — no credentials reach the repo.

The simulator (`CONFIG_PHILCOINO_SIM`) defaults to **on**, so a bare dev board serves the real
API with a modelled boiler and scale.

### Tests

```sh
cd firmware/host-tests
cmake -B build && cmake --build build && ctest --test-dir build --output-on-failure
```

Native, no hardware, no ESP-IDF. Covers the config clamping rules and the boiler model.

### Releases

Three things ship separately and each carries its own version and tag prefix — `firmware-vX.Y.Z`,
`app-vX.Y.Z`, `journal-vX.Y.Z`.

```sh
./pc release firmware 1.1.0    # bump, commit, tag. does NOT push
./pc release all patch         # all three at once — one commit, three tags
```

Every build stamps itself with `<version>+<commit>`, plus `-dirty` when the tree had uncommitted
changes. Read it back from Settings → About in the UI, from `GET /api/ota`, or off the boot log.
[`docs/08-releases.md`](docs/08-releases.md) has the rest.

`/release` in Claude Code drives the whole flow — what changed, what to bump, the
gates — and stops before pushing.

### Contributing

```sh
git config commit.template .gitmessage    # once per clone
```

`commit.template` is local config and does not travel with the repository, so a fresh
clone needs that line. [`docs/09-git.md`](docs/09-git.md) has the branch and commit
conventions — in particular what belongs in a commit body, which is the one convention
here that is not obvious from the log.

### On-device checks

```sh
./scripts/smoke-test.sh              # every endpoint, clamping, and heating
bun scripts/ws-probe.ts              # 10 Hz telemetry + contract check
```

Both take an optional hostname if `philcoino-s3.local` does not resolve.

## Conventions

- Documentation is a flat, numbered set under `docs/`. No PRDs, no tracker.
- `docs/03-api.md` is the single source of truth for the wire format. It is hand-synced to one
  TypeScript types file in `app/` and one C serialiser in the firmware. When you change one,
  change all three in the same commit.

## Attribution

The pressure-controlled pump (M8) is **ported from
[Gaggiuino](https://github.com/Zer0-bit/gaggiuino)** — its flow model and control law, not a
reimplementation. Gaggiuino is licensed **CC BY-NC 4.0**: attribution required, non-commercial
use only. The ported files are `firmware/components/machine/pump_pressure.{c,h}` and they
carry the same notice.

The pressure setpoint ramps are ported from the same project — their `mapRange()` and
`TransitionCurve` in `lib/Common/utils.{h,cpp}`, and `Phase::getTarget()` in
`lib/Common/profiling_phases.cpp`. `firmware/components/machine/pressure_ramp.{c,h}` carry the
notice and record where the default curve deliberately differs from theirs.

The steam water fill (M12) is ported from the same project — their **DreamSteam**, in
`src/functional/just_do_coffee.cpp`. `firmware/components/machine/steam_fill.{c,h}` carry the
notice too, and record the four places this machine forced a change.

The one-dimensional Kalman filter it depends on is a port of
[SimpleKalmanFilter](https://github.com/denyssene/SimpleKalmanFilter) (MIT).

The recipe step executor (`firmware/components/machine/recipe.{c,h}`) and flow-mode pump
control also derive from Gaggiuino's `release/stm32-blackpill` branch: its PhaseProfiler and
`setPumpFlow()`. They retain CC BY-NC 4.0 attribution and non-commercial restrictions.
See [Recipes](docs/10-recipes.md) for file exchange, browser storage and journal support.
