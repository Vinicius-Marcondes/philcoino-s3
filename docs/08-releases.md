# 08 — Versions, tags and releases

Three things ship out of this repo and they ship separately: the **firmware**, the **web client**
that the machine serves from its own flash, and the **journal**, which is not part of the machine
at all. Each carries its own version and its own tag prefix.

> **Written and exercised on the development machine; not yet run on hardware.** The version
> string is confirmed present in `philcoino.bin`'s `esp_app_desc_t` and in the built web bundle,
> and the drift and fallback paths below were tested directly. The **boot log**, **`/api/ota`**
> and the **mDNS `fw` record** have not been read off a running board. The compatibility table
> has one row and no history behind it yet.

## The question this answers

**Is the build I flashed actually the one running?**

Before this there was no way to ask. `PROJECT_VER` was never set, so ESP-IDF fell back to
`git describe`, and with no tags in the repo that produced a bare commit hash. `app/package.json`
carried a `1.0.0` that nothing read. The journal had no version at all.

It bites hardest where the two halves of the machine move independently. `./pc deploy --web-only`
writes the SPIFFS image and never touches the firmware — and a browser holding a cached bundle
moves *neither* while looking like it did. That is a silent failure, and the whole of this
document exists to turn it into a visible one.

## Three versions, not one

| Component | Version file | Tag | Starts at |
|---|---|---|---|
| Firmware | `firmware/version.txt` | `firmware-vX.Y.Z` | 1.0.0 |
| Web client | `app/package.json` | `app-vX.Y.Z` | 1.0.0 |
| Journal | `journal/package.json` | `journal-vX.Y.Z` | 0.1.0 |

Independent, because they change at wildly different rates and a shared number would lie in both
directions: a Tailwind class fixed in the client does not make the control law newer, and the
journal is a different stack on a different host with a different release cadence.

**The cost is a compatibility question**, and it is a real one — see the table at the end. A
single repo-wide version would have answered it for free. It would also have meant that every
`journal` release claimed the firmware had changed, which is the more expensive lie: the firmware
is the half that heats water.

`firmware/version.txt` is not an arbitrary choice of filename. ESP-IDF reads it natively, so a
bare `idf.py build` outside `./pc` still reports the firmware's own number rather than falling
through to a `git describe` that would cheerfully report an `app-v*` tag as the firmware version.

## What a version string means

```
1.0.0+750b273-dirty
└─┬─┘ └──┬──┘ └─┬─┘
  │      │      └─ the tree had uncommitted changes
  │      └──────── the commit it was built from
  └─────────────── the version file
```

The suffix is the point. A bare `1.0.0` cannot distinguish the tagged release from `1.0.0` plus
four uncommitted commits, and the latter is the state a machine spends most of its life flashed
with. `+` is semver build metadata; the whole string fits `esp_app_desc_t`'s `version[32]`.

**`-dirty` means the build corresponds to no commit at all.** Treat it as untraceable. It is the
normal state during development and should never be on a machine you intend to reason about
later — a shot CSV stamped `-dirty` records a control law nobody can retrieve.

A version ending in `-dev` (`1.0.0-dev`) is a client bundle built by a bare `vite`, usually
`./pc dev`. Same meaning: nobody stamped it.

The derivation lives in `scripts/version.sh`, sourced by both `pc` and `scripts/build-web.sh` so
the two cannot drift on what a version looks like. The dirty check is scoped per component, so
uncommitted journal work does not mark the firmware dirty.

## Where a version is visible

| Where | What it shows | How to read it |
|---|---|---|
| Boot log | firmware | `./pc monitor` — first line out of `app_main` |
| `GET /api/ota` | firmware, IDF, build date, slots | `curl -s philcoino-s3.local/api/ota` |
| mDNS TXT `fw` | firmware | `dns-sd -L "Philcoino Espresso" _http._tcp` |
| Settings → About | **both**, side by side | in the UI |
| Shot CSV preamble | both, per shot | `app_version=` / `firmware_version=` |
| Journal header | journal | in the UI |
| `GET /api/health` | journal | `curl -s localhost:8080/api/health` |

The serial console is the only one of these that works with no network, which is exactly the
situation a bad flash leaves you in.

**Settings → About is the one that matters day to day.** It shows the UI build and the firmware
version on adjacent lines. If they disagree with what you just deployed, reload with the cache
disabled — the browser, not the machine, is usually the stale one.

## Cutting a release

```sh
./pc release firmware 1.1.0                     # one component
./pc release all patch                          # all three
./pc release firmware 1.1.0 journal 0.2.0       # some of them, explicit versions
```

A version is `X.Y.Z`, or one of `major`, `minor`, `patch` to bump from wherever that component
currently is. It bumps the version file(s), commits, and tags — and refuses on a dirty tree, on a
tag that already exists, on a component named twice, on a version that is not `X.Y.Z`, and on a
component that is already at the version asked for. It warns when you are not on `main`.

**The first release of a component is a tag and nothing else.** Its version file already
holds the starting number — that is what the table above means by "starts at" — so there
is nothing to bump and no commit to make. `./pc release firmware 1.0.0` on an untagged
firmware tags the commit as it stands and says so. An empty commit would be a lie about
what happened, and refusing would make the first release impossible to cut with the tool
built for it.

**`all` with a bump level is the form that means something.** The three are deliberately not on
the same number — the journal is at 0.x while the machine is at 1.x — so one literal version
cannot serve all three, and `./pc release all 1.1.0` would flatten that difference rather than
respect it. `all patch` bumps each from where it is:

```
==> releasing
    firmware  1.0.0 -> 1.1.0    firmware-v1.1.0
    app       1.0.0 -> 1.1.0    app-v1.1.0
    journal   0.1.0 -> 0.2.0    journal-v0.2.0
```

That summary prints before anything is written, and everything is validated before anything is
written — a typo in the third pair cannot leave the first two committed.

**Several components in one invocation make ONE commit and one tag per component**, all pointing
at it. That is the honest shape: the version files moved together, and three commits each touching
one line would only pretend otherwise. It does not make the versions dependent on each other —
the next release can move one of them alone.

**It does not push and does not publish.** It prints what to run:

```sh
git push --follow-tags
gh release create firmware-v1.1.0 --generate-notes --title "firmware v1.1.0"
```

releasing several prints one `gh release create` line per tag.

That separation is deliberate. A tag is cheap to delete before a push and expensive after, so the
last step stays a decision rather than a side effect. To undo before pushing:

```sh
git tag -d firmware-v1.1.0 && git reset --hard HEAD~1
```

The command prints that line with every tag it just made, so undoing a three-component release is
still one paste.

`/release` drives all of this — it works out which components changed since their last
tag, proposes a bump for each, runs the gates, cuts the release and stops before
pushing. See `.claude/skills/release/SKILL.md`. This document stays authoritative; the
skill follows it.

The firmware and the client have no CI. Nothing builds them on a push, and their tags trigger
nothing — they are cut from the machine that does the flashing, which is the same machine that can
verify them.

The journal is the exception, because it is not verified by flashing: it runs on a VPS, and a
`journal-v*` tag is what deploys it there. `.github/workflows/journal-deploy.yml` runs the
journal's `check` and `test` and then calls Project Hub's deploy hook with the tagged sha — so
**pushing a `journal-v*` tag is publishing**, and the release skill's stop-before-pushing applies
to it with more force than to the others. That one workflow is all `.github/workflows/` may hold.

## When to bump what

Ordinary semver, read against *the operator*, not the code:

- **Patch** — a fix that changes no behaviour the operator would describe differently.
- **Minor** — new behaviour, new settings, new screens. Anything that makes the previous version
  describable as "before we had X".
- **Major** — a change that invalidates something previously true: a wire-format field removed, a
  CSV column renamed or its units changed, a stored config that will not load.

The CSV rules in the root `CLAUDE.md` decide the last one more often than anything else. **Adding
a CSV column is a minor**; the journal's reader is lenient by design and an unknown column is
kept. **Renaming one, or changing its units, is a major** — neither is detectable from the reading
side.

## Compatibility

The machine serves the client it was flashed with, so the pair is usually consistent by
construction. It comes apart in exactly three ways: `--web-only` and `--app-only` deploys, an OTA
push of one half, and a stale browser cache.

| Firmware | Client | Notes |
|---|---|---|
| 1.0.x | 1.0.x | The pair this table starts from. |

A client is generally safe against **older** firmware: unknown config fields are ignored and
missing telemetry reads as null. The reverse — **new firmware, old client** — is the dangerous
direction, because a config field the client does not know is a field it cannot set and may
overwrite on a PATCH. When the wire format changes, add a row here saying so.

None of this is enforced in code, and deliberately so: a version check that refuses to connect
would turn a cosmetic mismatch into a machine you cannot reach. Making the mismatch *visible* is
the whole intervention.

## Where the version comes from, per component

Worth writing down because each one is injected differently, and each has a fallback that fires
when the normal path does not.

**Firmware** — `pc`'s `idf()` wrapper exports `PROJECT_VER`, which `firmware/CMakeLists.txt`
copies into the CMake variable of the same name before `project()`. That copy is **not**
redundant: `tools/cmake/project.cmake` — the one the build actually includes — tests
`if(NOT DEFINED PROJECT_VER)` against the CMake variable and never reads the environment. Without
the copy, `version.txt` silently wins and the exported value is ignored. (The environment-first
precedence in ESP-IDF's docs describes `tools/cmakev2/project.cmake`, which this project does not
use.) A bare `idf.py build` falls back to `version.txt`.

`PROJECT_VER` is read at **configure** time, and cmake has no way to notice that an environment
variable changed — so after a commit, ninja would relink an image still stamped with the previous
sha. `pc` compares the desired version against `firmware/build/project_description.json` and runs
`idf.py reconfigure` when they differ. That costs a few seconds on the first build after a commit
and nothing otherwise.

**Web client** — `scripts/build-web.sh` exports `PHILCOINO_APP_VER`; `app/vite.config.ts` turns it
into the `__APP_VERSION__` compile-time constant, read by `app/src/version.ts`. Falls back to
`package.json` plus `-dev`.

**Journal** — `JOURNAL_VERSION` is a Docker build arg, because the image is built from a checkout
that is not present at runtime and nothing inside a container can ask git. The server reads it
from the environment (`server/src/version.ts`), the client gets it baked in by vite. Both fall
back to `journal/package.json` plus `-dev`.

## See also

- [03-api](03-api.md) — `GET /api/ota` and the mDNS records
- [07-journal](07-journal.md) — why the journal is a separate stack with its own cadence
- [09-git](09-git.md) — branches, commit messages and pull requests
