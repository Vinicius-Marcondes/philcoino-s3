# `.claude/`

Configuration for Claude Code, committed so it applies to any clone.

```
skills/release/SKILL.md   cutting a release — see docs/08-releases.md
settings.json             permissions
```

`settings.local.json` is per-person and gitignored. Put personal overrides there, not
in `settings.json`.

## Why some commands are in `ask` rather than `allow`

`settings.json` is JSON and cannot hold comments, so the reasoning lives here.

**`./pc deploy`, `flash`, `ota`, `erase-web`, `monitor`, `smoke`** write to, or hold
the serial port of, **a machine that heats water and switches mains**. `docs/01-hardware.md`
carries the safety notes and `firmware/components/machine/safety.c` carries the
interlocks, but neither helps if a build agent reflashes the board while someone is
pulling a shot. These are not risky because they might fail — they are risky because
they succeed, on real hardware, out of sight of whoever is standing next to it.

`./pc ota` additionally needs the machine **idle**, and `erase-web` deliberately leaves
the UI answering 503 until the next push.

**`./pc release`, `git tag -a`, `git tag -d`, `git push`, `gh release`** are the
irreversible half of a release. A tag is cheap to delete before a push and expensive
after; a published GitHub release is visible immediately. `./pc release` is in `ask`
even though it does not push, because it writes a commit and tags.

**`./pc journal up`/`down`** start and stop a Postgres container holding the operator's
shot archive.

**`./pc site publish`** pushes `gh-pages`, which is the public site going live. It asks
before pushing anyway, but a prompt inside a command is invisible to whoever approved
the command.

Everything in `allow` is read-only, a local build, or a test suite — repeatable, and
touching nothing but this working tree.

## The `release` skill

`/release` analyses what changed per component since each one's last tag, proposes a
bump for each, runs the gates, cuts the release, and **stops before pushing**.
`docs/08-releases.md` stays authoritative; the skill drives it rather than restating
it.
