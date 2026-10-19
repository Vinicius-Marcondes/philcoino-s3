# The shot journal

A standalone Bun/Hono + Postgres + React stack that reads the CSVs `app/` writes, keeps them, and
lets the operator record the half of a shot the machine cannot see — bean, grind, dose, taste.
It runs in Docker on a VPS, public behind Project Hub's Caddy.

**Grind and taste decide a shot, and neither is on the wire.** That is the whole reason this
exists, and it is why it cannot be a feature of the machine's UI.

Read `docs/07-journal.md` for the design. This file is the rules.

## It does not talk to the machine. At all.

**`journal/` must never import from `app/src`, and must never call the machine's REST or
WebSocket API.** It holds no credentials for it. Its one address for it is `MACHINE_URL`, written
into the header as a **plain link the browser follows** to the machine's own UI — never fetched,
proxied or embedded from here. Its inputs are files the operator uploads and the calls the
machine's page makes in, below.

Serving the machine's UI from the journal was asked for and turned down; `docs/07-journal.md`
says why (mDNS does not reach the VPS, browsers block https→LAN http, and the alternative is a
public proxy to a mains boiler). **A link is the ceiling.** Anything that makes the server or the
page *request* the machine is the line, whatever it is called.

**The machine's page may call IN, and that is the only traffic.** With a device token (Account →
Devices) it reads and edits the recipe library and uploads finished shots — `requireSessionOrToken`
on exactly those routes, CORS for `MACHINE_ORIGINS` only, never with credentials. The token is
served by the machine to anyone on its Wi-Fi, so **do not widen what it opens**: a new route goes
behind `requireSession` unless `docs/06-roadmap.md` argues otherwise first.
`server/test/tokens.test.ts` checks both the scope and the CORS rules.

That is not fastidiousness, it is what keeps two rules in the repo's root `AGENTS.md` intact:

**"No shot history."** `docs/06-roadmap.md` names exactly what would cross it — *"the machine
keeping the file, an endpoint that lists past shots, or the browser persisting one across a
reload."* None of those is here. The non-goal governs what **the machine** carries. A separate
system the operator feeds by hand is not that system, and the machine still stores nothing, offers
no list, and cannot be asked for a shot it has already pulled.

> **The constraint that puts on the future.** Integration runs one way: `app/` calls *out* to
> this server — POSTing its finished buffer, and (argued in `docs/06-roadmap.md`) reading and
> editing the recipe library. The machine offers no endpoint for shots and remembers nothing. A
> machine-side `GET /api/shots` is still the line, and still needs its own argument made in
> `docs/06-roadmap.md` before anyone writes it.

**"Do not add a fourth home for the wire format."** This project consumes the **CSV file format**,
which is a different contract from the wire format. `docs/03-api.md` still has exactly three
implementations. Importing `app/src/api/types.ts` here would make it four, which is why the rule
above is absolute rather than stylistic.

## The CSV is now a two-implementation contract

The honest cost of this project. `app/src/shotCsv.ts` **writes** the format;
`shared/src/columns.ts` **reads** it; they are in two projects that build separately, with no
codegen and no shared package between them.

The reader is **lenient** so that most of that cost never comes due — see below. What leniency
cannot absorb is a column **renamed** or its **unit changed**. There is no way to detect either
from here: a renamed column reads as one column vanishing and another appearing, and a unit change
reads as nothing at all. **That edit must touch both, in the same commit**, and `app/AGENTS.md`
says so from the other side.

## Lenient here, strict there — and both are right

`app/src/shotCsvImport.ts` matches the header as one exact string and reads columns positionally.
Correct **there**: it reads its own build's files inside one browser session, and refusing a file
outright beats silently drawing three series out of nine and looking like a shot where half the
sensors failed.

**An archive is the opposite case.** It holds files from firmware builds spanning years. Under a
strict header match, the day a column is added is the day every file already in the database stops
being re-readable — and re-reading them is the entire point of keeping `raw_csv`.

So `parseShotCsv` resolves columns **by name**; unknown columns are kept in `extra`, missing ones
read as null, and the raw header is stored so "which build wrote this" stays answerable.

What is still strict, and must stay strict:

- **`t_s` must be present and must ascend.** A file that goes backwards is wrong data, not an old
  format — drawn, it folds over itself rather than erroring.
- **A row's field count must match the header's.** A short row is corruption.
- **An empty field is NULL, never 0.** The writer emits nothing for a transducer that is not
  reporting, because 0 bar is a legitimate reading on an idle machine. Reading it back as 0
  invents the reading the writer went out of its way not to claim, and an idle machine and a dead
  sensor then plot identically.

`shared/test/leniency.test.ts` tests each of these directly. If one starts failing, someone has
tidied the reader back into a strict match.

## Things that are load-bearing, not cosmetic

- **The filename is the only clock.** `t_ms` is milliseconds since boot and resets when the
  machine does; `t_s` is relative to the shot. Nothing inside a philcoino export says when it was
  pulled. `shotFilename()` in `app/src/shotCsv.ts` stamps it, and `shared/src/filename.ts` reads
  it back as wall time **in `JOURNAL_TZ`** (default `America/Sao_Paulo`), matching the writer's
  local getters — never in the server's own zone. It used to read the process's local time, the
  container is UTC, and every shot was stored three hours early; it never showed on a laptop in São
  Paulo, and the whole archive shifted together. Tests assert ISO instants, never local getters.
  A renamed file falls back to mtime and records `pulled_at_source` saying so. **Never present an
  mtime as a pull time without that flag**: a file copied between machines carries a today that is
  a lie, and a lie on a time axis cannot be seen.
- **First drop is the SUSTAINED crossing of 0.5 g, not the first one.** Measured: in
  `shot-2026-09-06-1046` the net weight spikes to 1.21 g inside the first second — the portafilter
  settling and the group pressurising against the cell — then decays back to 0.38. A
  sample-by-sample threshold reports first drop at 0.50 s on a shot whose coffee had not started.
  A disturbance decays; coffee does not. `sustainedCrossing()` walks back from the end.
- **Metrics are derived at ingest, and `raw_csv` is kept so that is reversible.** A fix in
  `metrics.ts` does not reach shots already imported. `bun run reingest` re-derives every metric
  and sample row from the stored file, so the archive can be made consistent without asking the
  operator to re-upload anything. **Never delete `raw_csv` to save space** — it is the source of
  truth, and at ~12 KB a shot it is not the thing costing you disk.
- **`warnings` holds only facts about the FILE, never anything an edit can
  resolve.** It is written once at ingest and never revisited, so a sentence in
  it that stops being true cannot be dismissed. This bit: "no date could be
  determined, set it by hand" was stored *and* derivable, so setting the date
  updated `pulled_at_source` and the live banner while the frozen sentence went
  on insisting the shot had no date. Anything a row's own field already states —
  the date, its source — is **derived by the client from that field**. What
  belongs here is what no later edit changes: a column this build does not know,
  a column the file predates, a sample count that disagrees with the preamble, a
  filename whose figures contradict the contents.
- **The filename's date does not depend on its figures.** `parseShotFilename`
  matches the stamp, the duration, the weight and the ending *separately*. It
  began as one anchored pattern, and real data broke it within days: a knocked
  scale produced `shot-2026-09-08-0926-57s--296.5g-target.csv`, the weight group
  did not allow a minus, the whole match failed, and a file with the date
  written on its face was filed as having none. The stamp is the only clock this
  archive has; it must never be hostage to a decorative figure.
- **`bun run reingest` rebuilds every derived field from `raw_csv`**, and must
  never touch a journal field or a **hand-set** `pulled_at`. The parser improves,
  so a reingest can now find a date where it once found none — but if the
  operator has already corrected one, the file is precisely what was wrong about
  it, and overwriting would be this command undoing the fix it exists to
  deliver. `--dry` says what would change.
- **The yield is `shotYield()`, never `net_g` straight.** A shot file carries two weights and
  neither is the yield on its own: `delivered_g` is the weight at the cut, frozen by the firmware
  and short by the drip; `net_g` is what the scale read, which carries the drip and is therefore
  the true cup weight — right up until something comes off the scale. Which to believe turns on
  `net_at`, the key the writer added when it started latching net at the end of the shot. Absent
  (or `live`) means the figure was read whenever the operator pressed save, and five of the first
  nine real shots are that: net of −296 g against 30 g actually poured, and a brew ratio of 1:−19.
  **Anything showing a weight to a person goes through `shotYield()`**, and it is derived in
  `serialise.ts` rather than stored, so improving the rule reaches every row without a migration.
- **`sha256` is what makes bulk upload safe to repeat.** Drop the same folder in twice and the
  second run reports duplicates per file rather than doubling the archive. A duplicate is a
  successful answer to "did I already upload this?", not an error.
- **Samples are returned columnar**, `{ t_s: [...], pressure_bar: [...] }`. That is uPlot's own
  data shape and about a third the bytes of row objects. Do not "tidy" it into rows.
- **The password is in the database, not the environment.** `JOURNAL_PASSWORD` and
  `JOURNAL_EMAIL` seed the one `account` row on the first boot and are ignored after. Changing
  `.env` does not change the password; the account page, a reset email or `bun run set-password`
  does. Each bumps `session_epoch`, and **that bump is the only thing that signs other browsers
  out** — a change that writes the hash without it leaves every stolen cookie valid.
- **The reset link is built from `PUBLIC_URL`, never from the request.** Not `Host`, not
  `X-Forwarded-Host`, not `c.req.url`. A link built from the request lets anyone with the address
  put a genuine token in the operator's inbox pointing at their own server.
- **The open routes are mounted ABOVE `requireSession`, the account routes below it.**
  `/api/session` (POST), `/api/health` and `/api/password/*` must answer signed out;
  `/api/account*` must not. Moved the wrong way, the reset link 401s for the one person who needs
  it, or the account page answers to anyone. `server/test/auth.test.ts` checks both directions.
- **The client address is the LAST `X-Forwarded-For` entry.** Project Hub's Caddy appends the
  peer it saw; the entries before it are whatever the client sent. Taking the first one turns the
  rate limit into a suggestion.
- **The base path may arrive or not.** Project Hub's path routing forwards `/platform/<id>/...`
  unstripped by default; its `stripPrefix`, and the health probe, send it bare.
  `stripRequestBase()` accepts both. Do not "simplify" it into assuming either.
- **The SPA catch-all is registered LAST**, after every `/api` route. Registered first, every API
  call returns `index.html` and the client fails with a JSON parse error that names nothing. Same
  shape of bug as `web_ui_start()` on the machine; much cheaper failure.
- **Every URL the client builds goes through `withBase()`**, and every pathname it reads through
  `stripBase()` (`client/src/base.ts`). The journal may be mounted under a prefix that only the
  browser sees. A bare `"/api/..."` or `href="/shots"` works at a domain root — which is where it
  gets tested — and 404s under the prefix. `linkProps()` and `navigate()` already add it; route
  them through those rather than writing an `href` by hand.
- **Two column tables, not one** — the split `app/AGENTS.md` insists on survives the move.
  `shared/src/columns.ts` says how a value is **recorded**; `client/src/components/series.ts` says
  how it is **drawn**. They disagree on purpose: `heater` records as the wire's 0–1 duty and draws
  as a percentage, `flow` records raw *and* smoothed, and half the recorded columns are never
  drawn. Merging them means one of the two jobs quietly losing.
- **uPlot matches data columns to series POSITIONALLY.** The filtered series list and the array
  handed to `setData` must be the same list, or every trace silently takes another's colour and
  scale — a wrong chart that looks entirely plausible. This bit the stashed compare work; it will
  bite again.
- **A `layers` array literal in JSX rebuilds the chart every render.** Keep the identity stable
  (module const, or `useMemo` whose deps genuinely do not churn).

## The palette: one design system, two copies

The look is the **Philcoino design system**, Walnut & Brass
(https://claude.ai/artifact/FruVmP5KtHuYstNnp4oyR7). `client/src/index.css` holds its values —
tokens, the `label` utility, the uPlot chrome — and `client/src/components/Common.tsx` the
component recipes built on it.

`app/src/index.css` carries the same system for the machine. They use the same token **names**
(`--pc-bg`, `--pc-card`, `--pc-line`, `--pc-text`, `--pc-dim`, `--pc-accent`, the `*-soft`
grounds, `brass*`), and both name no colour outside the stylesheet. Use the radius tokens
(`rounded-sm/md/lg` = 10/16/24, which deliberately override Tailwind's) rather than pixel values,
and brass for identity only (the mark, stars, the one featured card), never a state.

The two files **must agree on `--pc-chart-*`** (and `--pc-shot-*` here), byte for byte, light and
dark. **Copied, not imported** — these two build separately and always will. Change a series colour
in one and you change it in both, in the same commit, or accept that a curve looks different
depending on which page you are on — which defeats the point of comparing them.

So the rule from `app/AGENTS.md` holds here too: **no hex code in a `.ts` or `.tsx` file.** The
one sanctioned exception is the chart reading `--pc-chart-*` by name through `getComputedStyle`,
because uPlot strokes a canvas and a canvas cannot be given a class.

**The theme is an attribute, not a media query.** `client/src/theme.ts` sets `data-theme` on
`<html>` from the operator's choice (or the OS, on System), and a few lines in
`client/index.html` set it before first paint so a reload never flashes the wrong palette. Those
lines and `resolve()` in `theme.ts` must agree, and both read the `pc-theme` key. The dark values
exist once, under `:root[data-theme="dark"]`. The charts rebuild on `useResolvedTheme()` — uPlot
reads colours once, so a chart keyed only on the OS media query would keep the old palette after
a switch by hand.

The key stays `pc-theme` although `app/` uses `philcoino.theme`. The two are different origins, so
a shared name would share nothing, and renaming this one would drop every saved choice.

The fonts (Bricolage Grotesque, JetBrains Mono) are **bundled** from `@fontsource-variable`, not
linked from a font CDN, because the same system has to work on the machine, which has no internet.
`app/` ships the same faces as files. The two chart canvases name the mono face by string
(`"JetBrains Mono Variable"`), because a canvas cannot inherit a font.

## This project is outside the machine's build

It has its own toolchain and its own compose file. **Nothing here may ever end up in the SPIFFS
image; the machine's partition budget and content-type table are not this project's concern, and
this project's dependency list must never become the machine's problem.** That is the rule, and
`scripts/build-web.sh` is the line to check it against: if a change to this project would touch
that file or the firmware build, it is wrong.

**`pc` may LAUNCH these commands, and that is the only concession.** `./pc journal <sub>` exec's
`bun` or `docker compose` with `cwd=journal/` and adds nothing else — no import in either
direction, no shared config, nothing entering the machine's image. It exists because the repo
ships three things and one entry point is worth having. It must stay a forwarder: **new commands
are added to `package.json` below, never reimplemented in `pc`.**

The narrower rule that replaced "do not wire it into `pc`": **`pc` may start it; nothing from here
may enter the machine's build.**

```sh
bun install
bun run dev            # client on :5173, server on :3000
bun test               # the parser and the metrics — run it
bun run check          # tsc --noEmit across all three workspaces
docker compose up      # the real thing, locally

./pc journal dev       # the same things, from the repo root
./pc journal test
./pc journal up
```

## The tests run against their own database, and that is not optional

`bunfig.toml` preloads `server/test/setup.ts`, which rewrites `DATABASE_URL` to `<name>_test`,
creates that database if absent and migrates it — **before any module is evaluated**.

**This exists because the tests destroyed a real archive.** `ingest.test.ts` wipes `shots` and
`shot_samples` around every run, which is right for a test and catastrophic against the running
app. It reached the database the way the server does, through `src/db.ts` reading `DATABASE_URL`,
so `bun test` with an ordinary development environment set pointed that wipe at the operator's own
shots and emptied them. Every run, silently, because a passing suite looks identical either way.

A guard inside the test file would not have helped: `ingestFile()` writes through `src/db.ts`
whatever handle the test itself holds, so the only place early enough is before the first import.
**Do not "simplify" the preload away, and do not give a DB-touching test its own connection.**

## Unlike `app/`, this project has tests. Keep it that way.

`app/` says typecheck is its only gate, and for a UI driven by hand against a live machine that is
defensible. It is not defensible here. **A parser bug does not look like a broken screen; it looks
like a plausible shot with a wrong number in it**, filed away and compared against for years.
`firmware/host-tests/` is the precedent in this repo: pure logic gets tested because pure logic is
where the silent failures live.

The fixtures in `server/test/fixtures/` are **genuine exports**, not synthesised — they carry the
negative opening weights, the `delivered_g`/`net_g` divergence and the real 4 Hz cadence that a
hand-written fixture would tidy away.

> The repo's root `.gitignore` has a blanket `*.csv`. There is an explicit
> `!journal/server/test/fixtures/*.csv` exception. Without it the fixtures silently never commit,
> and the suite is green locally and empty on a fresh clone — which is why the first test asserts
> there are six of them.

## Shipping it: a merged PR, then a tag, and the tag is the deploy

**A `journal-v*` tag pushed to GitHub deploys the journal to Project Hub.** Nothing else does — not
a push to a branch, not a merge to `main`. `.github/workflows/journal-deploy.yml` runs `check` and
`test` against a throwaway Postgres and, if both pass, calls Project Hub's deploy hook with the
tagged sha. So "is it live?" has one answer: the newest `journal-v*` tag whose run went green.

### When a tag is needed

- **Something under `journal/` merged to `main` and should be live.** That is the whole test. A
  fix nobody can reach until it is tagged is not shipped, however long it has been on `main`.
- **Not** for changes outside `journal/` — `docs/`, `AGENTS.md`, `pc`, `.github/`. They belong to
  no version (`docs/08-releases.md`) and deploying would change nothing that runs. Not for a
  firmware or app release either; those tags trigger nothing.
- **Not** from a feature branch. A tag on an unmerged commit deploys code `main` does not have,
  and the next tag from `main` silently takes it away again.
- Several journal PRs can ride one tag. Tag when you want them live, not once per PR.

Level, briefly — `docs/08-releases.md` is the authority: `fix` → patch, `feat` → minor, and
anything that invalidates something previously true (a migration that drops data, a CSV column
the reader no longer accepts) → major, argued rather than inferred.

### The whole sequence, for an agent

**Never push or merge without the operator's explicit go-ahead at each step that says so below.**
A pushed tag is a production deploy, and a pushed tag is expensive to take back.

**1. The branch and the PR.** Run the gates first; CI runs them again, but only after a tag, which
is too late to find out.

```sh
git switch -c feat/<kebab-description> main     # docs/09-git.md for naming
# ...work, commit...
./pc journal check && ./pc journal test
git push -u origin HEAD                         # ask first
gh pr create --base main --title "<the commit subject>" --body-file <filled template>
```

Fill `.github/PULL_REQUEST_TEMPLATE.md` for the body — write it to a scratch file and pass
`--body-file`; `--fill` copies the commit bodies, which the template says the PR is not. Say
plainly in **Not verified** that nothing has been deployed yet: a merged PR is not a live one.

**2. Merge.** The operator merges, or says to:

```sh
gh pr merge <n> --merge --delete-branch        # --merge, not --squash: docs/09-git.md
```

**3. Cut the release on `main`.** The `release` skill (`.claude/skills/release/`) drives this
and runs the gates; by hand it is:

```sh
git switch main && git pull --ff-only
git describe --tags --match 'journal-v*' --abbrev=0          # the last release
git log "$(git describe --tags --match 'journal-v*' --abbrev=0)"..HEAD --oneline -- journal
./pc release journal patch                                   # or minor / major / X.Y.Z
```

`./pc release` commits the bump to `journal/package.json`, makes an annotated tag, and **pushes
nothing**. If the log above is empty there is nothing to release; do not tag.

**4. Push — this is the deploy.** Ask, and say in the question that it deploys. Then push the
commit and the one tag, by name:

```sh
git push origin main
git push origin journal-vX.Y.Z
```

Name the tag rather than using `--follow-tags`, which pushes every annotated tag reachable from
the pushed commits — a forgotten local `firmware-v*` or a second `journal-v*` would go with it.

**5. Watch it, and report what actually happened.**

```sh
gh run list --workflow journal-deploy.yml --limit 3
gh run watch <run-id> --exit-status
gh release create journal-vX.Y.Z --generate-notes --title "journal vX.Y.Z"   # ask first
```

A green run means the hook accepted the revision, not that the new container is serving. Check
`/api/health` on the public address before saying it is live, and say which one you checked.

### When the run fails, or the deploy was wrong

- **`gates` failed:** nothing was deployed. Fix on a branch, merge, and release the **next**
  patch. Do not move or re-push the existing tag — a tag that changes meaning under the same name
  is the thing versions exist to prevent.
- **`deploy` failed:** read the step's log first — it prints the hub's response body. An unset
  `HUB_DEPLOY_URL` variable says so by name; a 401/403 is the `HUB_DEPLOY_HOOK` secret missing or
  rotated; a 5xx is the hub itself. Fix that side, then
  `gh run rerun <run-id> --failed`.
- **Roll back** by redeploying an earlier tag — `gh workflow run journal-deploy.yml --ref
  journal-vA.B.C`. It only works for tags cut after the workflow existed; an older ref has no
  workflow file to run. A rollback does not undo a migration the newer version applied.
