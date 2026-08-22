#!/usr/bin/env bash
# Run a command inside the ESP-IDF environment, from the firmware/ directory.
#
# ESP-IDF needs its toolchain, idf.py and Python venv on PATH. Make runs every
# recipe line in its own shell, so sourcing an env script in a Makefile recipe
# only affects that one line. This wrapper sets the environment up and then
# execs whatever it was given:
#
#   scripts/with-idf.sh idf.py build
#   scripts/with-idf.sh python -m esptool --chip esp32s3 erase-region 0x620000 0x200000
#
# Override the activate script with IDF_ACTIVATE=/path/to/activate_idf_vX.Y.Z.sh.
#
# NOTE: the activate script cannot simply be sourced from here. It guards itself
# with a check on `${0##*/}` against a list of shell names, and when sourced from
# a script that check fails and it calls `exit 1` — which exits US. So we use its
# documented `-e` mode, which prints the environment as KEY=VALUE lines instead.

set -eo pipefail

IDF_ACTIVATE="${IDF_ACTIVATE:-$HOME/.espressif/tools/activate_idf_v6.0.2.sh}"

if [ ! -f "$IDF_ACTIVATE" ]; then
  echo "ESP-IDF activate script not found:" >&2
  echo "  $IDF_ACTIVATE" >&2
  echo >&2
  echo "Install ESP-IDF v6.0.2, or point IDF_ACTIVATE at your own:" >&2
  echo "  make firmware IDF_ACTIVATE=/path/to/activate_idf_v6.0.2.sh" >&2
  exit 1
fi

if [ "$#" -eq 0 ]; then
  echo "usage: $(basename "$0") <command> [args...]" >&2
  exit 2
fi

# `-e` prints the environment rather than applying it. PATH comes back split in
# two: the IDF tool directories, and the pre-existing system PATH.
idf_paths=""
system_path=""
while IFS='=' read -r key value; do
  [ -z "$key" ] && continue
  case "$key" in
    PATH)        idf_paths="$value" ;;
    SYSTEM_PATH) system_path="$value" ;;
    *)           export "$key=$value" ;;
  esac
done < <(bash "$IDF_ACTIVATE" -e)

if [ -z "$idf_paths" ]; then
  echo "Could not read the ESP-IDF environment from:" >&2
  echo "  $IDF_ACTIVATE -e" >&2
  exit 1
fi

# idf.py is NOT on the PATH that `-e` reports — the activate script exposes it as
# a shell function, which cannot survive an exec. But tools/idf.py is executable
# with a `#!/usr/bin/env python` shebang, and the IDF Python venv is already
# first on the PATH above, so simply adding tools/ makes `idf.py` resolve to the
# right interpreter with no wrapper trickery.
export PATH="$idf_paths:$IDF_PATH/tools:${system_path:-$PATH}"

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/firmware"
exec "$@"
