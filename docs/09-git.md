# 09 — Git: branches, commits, pull requests

The repo has had these conventions since the first commit and every one of them
follows it. They were never written down, which means they have been enforced by
imitation alone — fine while one person writes every commit, and not fine now that
`AGENTS.md` is read by agents that have no history to imitate.

Nothing here is novel. The one part worth reading properly is
[what goes in a commit body](#the-body-is-the-point), which is the repo's actual
character and the first thing a hurried commit loses.

## Branches

```
<type>/<kebab-description>
```

`feat/pressure-soft-start`, `fix/no-fault-on-first-sample`, `bench/portafilter-probe`,
`test/change-brew-temp-limit`. The type matches the commit types below. Descriptions
are what changed, not a ticket number — there is no tracker and there is not going to
be one.

**Branch off `main`, merge back to `main`.** There is no develop branch and no release
branch; releases are tags, not branches (see [08-releases](08-releases.md)).

Work directly on `main` only for a change you would not open a PR for — a typo, a doc
line. Anything that touches behaviour gets a branch, because the branch name is what
makes `git log --oneline --graph` readable a year later.

## Commits

[Conventional Commits](https://www.conventionalcommits.org), with this repo's
particulars:

```
<type>(<scope>): <subject>

<body>
```

- **type** — `feat`, `fix`, `docs`, `refactor`, `test`, `perf`, `chore`.
  `chore(release):` is written by `./pc release` and by nothing else.
- **scope** — lowercase, the part of the system that moved: `control`, `app`,
  `journal`, `firmware`, `store`, `safety`, `ota`, `pump`, `pressure`, `steam`,
  `shot`, `config`, `net`, `web`, `bench`, `tooling`. Optional, but almost always
  worth it. Early commits used milestone scopes (`m0`, `m2`) — that was for the
  build-out and is not the pattern now.
- **subject** — **a sentence, lowercase, no full stop.** Not a noun phrase.
  `the ramp disarmed the very loop it was meant to soften`, not `fix ramp bug`. It
  should say what was true, not what you did — the diff already says what you did.
- **breaking** — `!` after the scope, and a `BREAKING CHANGE:` paragraph in the body.
  Rare here, and it forces a major version on whichever component it touches.

Subject line ≤ 72 characters where it can be. An em dash to append the mechanism is
idiomatic here: `feat(control): soft-start the pressure loop — flow restriction and
target ramp`.

### The body is the point

Wrap at 80. Write in prose, not bullets, unless the content is genuinely a list.

**A body explains why, records what was measured, and says what was ruled out.** The
comment convention in `AGENTS.md` says the same thing about code, and for the same
reason: this is a machine where the failures are silent, and six months later the
question is never *what* changed but *what made anyone think that was the problem*.

A good body answers:

- **What was observed.** Real numbers from a real run, with the file or shot named.
  `In shot-2026-09-11-0842 the pressure went 0.32 -> 0.37 -> 0.50 -> 0.80 -> 6.46 bar
  across four 250 ms samples.`
- **Why the obvious reading was wrong.** `Not a tuning problem. Two upstream
  mechanisms were never wired up.`
- **What the fix actually does**, and where it came from — upstream Gaggiuino, a
  datasheet, a measurement.
- **What was deliberately not done**, and the condition that would change that.
  `sizeof is deliberately not pinned — growing the struct is the migration, and
  asserting the total would fail on every honest append.`

Two real examples worth reading before writing your first one: `7dd3c7b`
(`feat(control): soft-start the pressure loop`) and `e89c58a` (`fix(store): append the
soft-start fields`). Both run 20–40 lines and neither is padding.

A one-line commit is fine when the change genuinely carries no reasoning — a version
bump, a typo, a doc link. If you find yourself writing a one-liner for a behaviour
change, the reasoning exists and you are dropping it.

### The template

`.gitmessage` carries the section prompts as comments. It is **not** active in a fresh
clone — `commit.template` is a local config value and git does not ship it with the
repository. Turn it on once:

```sh
git config commit.template .gitmessage
```

Then `git commit` with no `-m` opens the editor pre-filled. Comment lines are stripped.

### Trailers

`Claude-Session: <url>` appears on commits written in a Claude Code session and is
injected at commit time. **Do not put it in `.gitmessage`** — a static one would
outlive its session and point at the wrong transcript.

## Pull requests

One PR per branch, merged into `main`. `.github/PULL_REQUEST_TEMPLATE.md` is filled in
automatically when you open one.

A PR body is not a second copy of the commit bodies. It says what the branch is for,
**what was actually verified and what was not**, and what a reviewer should look at
first. The verification section is the one that matters: several docs in this set carry
explicit *"not yet run on hardware"* markers, and a PR that quietly drops that
distinction is how one of them becomes wrong.

Squash only when a branch is genuinely one change that grew messy. Otherwise merge and
keep the commits — the bodies are the record, and squashing concatenates them into
something nobody reads.

### CI deploys the journal, and does nothing else

One workflow exists: `.github/workflows/journal-deploy.yml`. A `journal-v*` tag runs the
journal's `check` and `test` against a throwaway Postgres and, if both pass, calls Project
Hub's deploy hook with the tagged sha. The hook's address is the `HUB_DEPLOY_URL` repository
variable; its token is the `HUB_DEPLOY_HOOK` repository secret.

That is the whole of it. Nothing builds on a push to a branch, a `firmware-v*` or `app-v*`
tag triggers nothing, and **no second workflow may join this one** — see
[08-releases](08-releases.md) for why the firmware and the client stay off it. Run the gates
yourself before opening a PR:

```sh
./pc test            # host ctest suite
./pc check           # app typecheck
./pc journal check   # tsc across the journal workspaces
./pc journal test    # the parser and metrics
./pc build           # web bundle + firmware
```

## Things that must move together

Not git conventions as such, but they are commit-shaped rules and this is where someone
will look for them. Each is stated in full in the root `AGENTS.md`:

- **The wire format has three copies** — [`03-api.md`](03-api.md),
  `firmware/components/api/json.c`, `app/src/api/types.ts`. Changing one changes all
  three, **in the same commit**. (`GET /api/ota` is the exception: it is serialised in
  `ota.c`, so it is two copies.)
- **The shot CSV has two, in projects that build separately** —
  `app/src/shotCsv.ts` writes it, `journal/shared/` reads it. Adding a column is safe
  alone; **renaming one, or changing its units, is not** and must touch both.
- **Behaviour and its documentation.** `docs/` is authoritative — if you change
  behaviour, change the doc in the same commit.

`/release` checks the first two across a release range, which is a backstop and not a
substitute for getting it right in the commit.

## See also

- [08-releases](08-releases.md) — versions, tags, and cutting a release
- root `AGENTS.md` — the invariants, and the comment conventions the body rule mirrors
