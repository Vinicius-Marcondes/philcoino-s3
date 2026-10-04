---
name: release
description: Cut a release of the philcoino-s3 firmware, web client or journal. Works out which components changed since their last tag, proposes a version bump for each, runs the test gates, then tags via ./pc release and stops for approval before pushing or publishing. Use when the user asks to cut, tag, publish or ship a release, bump a version, or asks what has changed since the last tag. Trigger phrases: "release", "cut a release", "tag a release", "bump the version", "ship it", "what changed since the last tag", "publish a release", "gh release".
---

# Release

Three components version independently: **firmware**, **app**, **journal**.
`docs/08-releases.md` is authoritative for what a version string means, when to bump
what, and the compatibility table. Read it before proposing anything — do not restate
its rules from memory here.

## Workflow

### 1. Refuse early

```sh
git status --porcelain          # must be empty
git rev-parse --abbrev-ref HEAD # warn if not main
```

A release must name a commit. `./pc release` refuses a dirty tree itself, but
finding out after running the gates wastes several minutes.

### 2. Find what changed, per component

Each component owns a set of paths. **They come from `pc_version_paths()` in
`scripts/version.sh` and must match it** — if that function changes, this changes:

| Component | Paths |
|---|---|
| firmware | `firmware`, `scripts/with-idf.sh` |
| app | `app`, `scripts/build-web.sh` |
| journal | `journal` |

```sh
git describe --tags --match 'firmware-v*' --abbrev=0    # last tag, or fails
git log <tag>..HEAD --oneline -- firmware scripts/with-idf.sh
```

**If no tag exists** `git describe` exits `fatal: No names found, cannot describe
anything`. That is the first release, not an error: report the full history for that
component instead of a range. Guard it:

```sh
tag=$(git describe --tags --match 'app-v*' --abbrev=0 2>/dev/null) || tag=""
git log ${tag:+$tag..}HEAD --oneline -- app scripts/build-web.sh
```

**Write the paths literally, never through a variable.** The shell here is zsh, which
does *not* word-split an unquoted `$paths`, so `-- $paths` becomes one argument
`"firmware scripts/with-idf.sh"`, matches nothing, and reports **0 commits**. That
reads as "this component did not change, skip it" and silently drops a whole component
from the release. Measured: the same loop reports firmware 0 in zsh and 34 in bash.

**Paths no component owns** — `pc`, `Makefile`, `docs/`, `README.md`, `AGENTS.md`,
`CLAUDE.md`, `scripts/version.sh`, `.github/`, `.claude/`. Changes there belong to no
version. **Surface them and ask**; never drop them silently and never let them alone
justify a release.

### 3. Propose a level per component

Start from the commit types in the range — `feat` → minor, `fix`/`refactor`/`perf` →
patch, `!` or `BREAKING CHANGE` → major — then **correct against `docs/08-releases.md`**,
which overrides the mechanical reading. In particular: adding a shot CSV column is a
minor; renaming one or changing its units is a major.

A component with no commits in its range is **not released**. Do not propose a no-op
bump; `./pc release` refuses one anyway.

### 4. Check the two hand-synced contracts

Both are silent failures that `AGENTS.md` warns about, and a release is the one moment
someone is guaranteed to be looking. Report a partial touch; do not block on it.

**Wire format — three copies.** If the range touches any of these but not all three:

```sh
git diff --name-only <tag>..HEAD -- docs/03-api.md \
  firmware/components/api/json.c app/src/api/types.ts
```

`GET /api/ota` is the documented exception: it lives in
`firmware/components/api/ota.c`, not `json.c`, so it is two copies rather than three.

**Shot CSV — two implementations, two projects.** Same check across:

```sh
git diff --name-only <tag>..HEAD -- app/src/shotCsv.ts \
  journal/shared/src/columns.ts journal/shared/src/parseShotCsv.ts
```

A writer change with no reader change is fine for an **added** column and wrong for a
renamed one. Say which you think it is.

### 5. Run the gates

```sh
./pc test            # host ctest suite
./pc check           # app typecheck, strict
./pc journal check   # tsc across all three journal workspaces
./pc journal test    # the parser and metrics
./pc build           # web bundle + firmware
```

`./pc build` is not optional padding: it is the only thing that proves the version
actually reaches the image. Confirm it afterwards —

```sh
grep -o 'project_version[^,]*' firmware/build/project_description.json
```

**Any gate failing stops the release.** Report the failure; do not tag.

### 6. Present the proposal and get agreement

```
firmware  1.0.0 -> 1.1.0   4 commits   feat(control) soft-start, 2 fixes
app       1.0.0 -> 1.0.1   2 commits   fixes only
journal   unchanged        0 commits   not releasing

unowned:  3 commits touching docs/ and pc — not part of any component
gates:    all passed
```

### 7. Cut it

```sh
./pc release firmware 1.1.0 app 1.0.1
```

`all <level>` is the right form when every component moves — the three are not on the
same number, so a literal version with `all` flattens that. Then show what happened:

```sh
git show --stat HEAD
git tag --points-at HEAD
```

### 8. Stop

**Do not push and do not publish without explicit approval.** `./pc release` prints
the commands rather than running them, for the reason in `docs/08-releases.md`: a tag
is cheap to delete before a push and expensive after.

Ask. On approval only:

```sh
git push origin main
git push origin firmware-v1.1.0 app-v1.0.1      # the tags just cut, by name
gh release create firmware-v1.1.0 --generate-notes --title "firmware v1.1.0"
```

Name the tags; `--follow-tags` pushes every annotated tag reachable from the pushed
commits, and a stray local `journal-v*` among them is a production deploy. When a
`journal-v*` tag is pushed, watch the run as `journal/AGENTS.md` describes.

One `gh release create` per tag. If the user declines, leave the commit and tags in
place and tell them the undo line `./pc release` already printed.

## Stop Conditions

Stop and ask before doing anything if:

- the working tree is dirty, or HEAD is not on `main`
- any gate in step 5 fails
- a component's commits suggest a **major** — that invalidates something previously
  true, and `docs/08-releases.md` wants it argued, not inferred
- a hand-synced contract in step 4 was touched on one side only and you cannot tell
  from the diff whether it is an addition or a rename
- the only changes in range are in paths no component owns
- the user asks to push or publish before the gates have run

## Do not

- Do not edit `firmware/version.txt`, `app/package.json` or `journal/package.json` by
  hand. `./pc release` owns them.
- Do not add to `.github/workflows/`. Its one workflow deploys the journal and
  nothing else is meant to join it — see `docs/08-releases.md`.
- Do not push a `journal-v*` tag as a side effect of pushing the others. That tag
  deploys the journal to Project Hub the moment it lands; say so when asking.
- Do not invent a version to make components match. They are independent; that is the
  decision, and the compatibility table is how it is paid for.
