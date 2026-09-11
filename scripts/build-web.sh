#!/usr/bin/env bash
# Build the web UI and stage it for the `web` SPIFFS partition.
#
# The web UI is the ONLY UI: app/src/, a React SPA built by Vite. There is no
# native app and no second copy of the screens. See docs/04-app.md.
#
# Output lands in firmware/web/, which firmware/CMakeLists.txt turns into a
# SPIFFS image and `idf.py flash` writes to the machine.

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="$here/firmware/web"

# This script is run directly as often as it is run from `pc`, so it derives
# its own version rather than relying on one being exported for it.
. "$here/scripts/version.sh"

# Must match the `web` partition size in firmware/partitions.csv. SPIFFS also
# needs room for its own metadata, so the usable figure is a little under this.
PARTITION_BYTES=$((2 * 1024 * 1024))

echo "==> building web bundle"
# Wipe first: the build does not remove files whose content hash changed, and a
# stale chunk left behind is dead weight in a size-limited partition. Vite would
# empty the directory itself, but it refuses to when outDir is outside its root.
rm -rf "$out"
mkdir -p "$out"
# The bundle is stamped with its own version at compile time — see the
# `define` block in app/vite.config.ts. Without this the UI cannot say what
# it is, and a stale browser cache against new firmware stays invisible.
( cd "$here/app" && PHILCOINO_APP_VER="$(pc_version app)" \
    bunx vite build --outDir "$out" --emptyOutDir )

# Sourcemaps are off in vite.config.ts, but a config change would quietly add
# megabytes of something no device can use.
find "$out" -name '*.map' -delete

echo "==> compressing"
# NOTE: no -k. The plain copy is deliberately NOT kept — storing both would
# spend a large part of the partition on files nothing ever asks for, since
# web_ui.c prefers the .gz for every client that will take one.
#
# Serving gzip to a client that sent no Accept-Encoding is legal: RFC 9110 says
# an absent Accept-Encoding means any content coding is acceptable. `curl` sends
# none by default, so it receives compressed bytes — use `curl --compressed`.
# Images are already compressed and are left alone, so they keep a plain path.
find "$out" -type f \
  \( -name '*.html' -o -name '*.js' -o -name '*.css' \
     -o -name '*.json' -o -name '*.svg' -o -name '*.txt' \) \
  -exec gzip -9 -f {} +

touch "$out/.gitkeep"

# SPIFFS has no directories: the whole path is one flat object name, capped by
# CONFIG_SPIFFS_OBJ_NAME_LEN.
#
# Vite's content-hashed paths run about 30 characters, so there is a lot of room
# now — this used to be tight because expo-router bundled its navigation icons
# under assets/node_modules/expo-router/..., which reached 117. The check stays
# anyway: the limit is a silent one, an over-long name simply never gets served,
# and it costs nothing to keep proving we are under it.
obj_name_len=160
echo "==> checking path lengths (CONFIG_SPIFFS_OBJ_NAME_LEN=$obj_name_len)"
longest=0
while IFS= read -r f; do
  rel="/${f#"$out/"}"
  n=${#rel}
  if [ "$n" -gt "$longest" ]; then longest=$n; longest_path=$rel; fi
done < <(find "$out" -type f)
echo "    longest: $longest chars  ${longest_path:-}"
if [ "$longest" -ge "$obj_name_len" ]; then
  echo "!!! path is too long for SPIFFS (limit $((obj_name_len - 1)) chars)." >&2
  echo "!!! raise CONFIG_SPIFFS_OBJ_NAME_LEN in firmware/sdkconfig.defaults." >&2
  exit 1
fi

# Only the .gz copies really need to fit, but both are flashed, so both count.
echo "==> size"
bytes=$(find "$out" -type f -exec stat -f%z {} + | awk '{s+=$1} END {print s}')
files=$(find "$out" -type f | wc -l | tr -d ' ')
pct=$((bytes * 100 / PARTITION_BYTES))
printf "    %s bytes in %s files — %s%% of the %s byte web partition\n" \
  "$bytes" "$files" "$pct" "$PARTITION_BYTES"
if [ "$bytes" -ge "$PARTITION_BYTES" ]; then
  echo '!!! does not fit. Grow the web partition in firmware/partitions.csv.' >&2
  exit 1
fi

# Usually reached via ./pc, which continues on to the firmware build and flash.
# Only print the next step when run directly, or it reads as if ./pc has stopped.
if [ -z "${PC_RUN:-}" ]; then
  echo "==> done. Next: ./pc firmware && ./pc flash --web-only   (or just ./pc deploy)"
else
  echo "==> web UI staged"
fi
