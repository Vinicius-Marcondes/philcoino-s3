#!/usr/bin/env bash
# Where a version number comes from. SOURCED, never executed — `pc` and
# build-web.sh both need the same answer, and two derivations that drift are
# worse than none at all.
#
# Three components, three independent versions, three tag prefixes. See
# docs/08-releases.md for why they are independent and what that costs.
#
#   firmware  firmware/version.txt    tag firmware-vX.Y.Z
#   app       app/package.json        tag app-vX.Y.Z
#   journal   journal/package.json    tag journal-vX.Y.Z

# The repo root, however this file was sourced from.
pc_version_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# The paths that belong to each component, for the dirty check below.
pc_version_paths() {
  case "$1" in
    firmware) echo "firmware scripts/with-idf.sh" ;;
    app)      echo "app scripts/build-web.sh" ;;
    journal)  echo "journal" ;;
    *)        return 1 ;;
  esac
}

# The released number, from that component's one version file.
#
# firmware/version.txt is not a file we invented: ESP-IDF reads it natively as
# precedence 2 for PROJECT_VER (tools/cmakev2/project.cmake). That matters —
# it means a bare `idf.py build`, run without going through `pc`, still reports
# the firmware's own number instead of falling through to `git describe`, which
# would cheerfully report an app-v* or journal-v* tag as the firmware version.
pc_version_base() {
  case "$1" in
    firmware) cat "$pc_version_root/firmware/version.txt" ;;
    app)      pc_version_json "$pc_version_root/app/package.json" ;;
    journal)  pc_version_json "$pc_version_root/journal/package.json" ;;
    *)        return 1 ;;
  esac
}

# "version": "1.2.3" out of a package.json, without needing node or jq in the
# path. The field is written by `pc release` and by hand, so it is always a
# plain string on its own line.
pc_version_json() {
  sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1" | head -1
}

# The full build string: <version>+<short-sha>[-dirty].
#
# The suffix is the whole point. A bare 1.0.0 cannot tell the tagged release
# apart from 1.0.0 plus four uncommitted commits, and the latter is the state a
# machine spends most of its life flashed with. `+` is semver build metadata,
# and the result fits esp_app_desc_t's version[32] with room to spare:
# 1.0.0+750b273-dirty is 19 characters.
#
# The dirty check is scoped to the component's own paths, so editing the journal
# does not mark the firmware dirty. Both halves degrade quietly outside a git
# checkout — a tarball build gets a bare number rather than an error.
pc_version() {
  local component="$1" base sha dirty="" paths
  base="$(pc_version_base "$component")" || return 1
  paths="$(pc_version_paths "$component")"

  sha="$(git -C "$pc_version_root" rev-parse --short HEAD 2>/dev/null)" || {
    echo "$base"
    return 0
  }

  # shellcheck disable=SC2086  # paths is a deliberate word list
  if [ -n "$(git -C "$pc_version_root" status --porcelain -- $paths 2>/dev/null)" ]; then
    dirty="-dirty"
  fi

  echo "${base}+${sha}${dirty}"
}
