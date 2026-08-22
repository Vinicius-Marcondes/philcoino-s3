#!/usr/bin/env bash
# Reject direct references from GPIO IRAM ISRs into mapped flash.
#
# `IRAM_ATTR` only places the handler itself. A called function or read-only
# datum may still be placed at 0x42000000, where it faults while another core
# has disabled the flash cache for NVS or OTA. The Xtensa long-call sequence is
# l32r + callx8, so its relocation — not the disassembly instruction — names
# the direct callee.
#
# The registry below is deliberately explicit. Add an entry whenever a handler
# is installed through gpio_install_isr_service(ESP_INTR_FLAG_IRAM). A missing
# object or symbol is a failure: silently dropping a renamed ISR would make this
# check worse than no check at all.
#
# This catches direct calls and direct `.rodata` addresses only. A function
# pointer remains a manual review item.

set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
firmware="$root/firmware"
build_dir="${BUILD_DIR:-$firmware/build}"
elf="$build_dir/philcoino.elf"
with_idf="$root/scripts/with-idf.sh"

# Object path, ISR symbol. zc_probe is only compiled when fault injection is
# enabled, so only register it in builds that contain the handler.
isrs=(
  "esp-idf/philcoino_hal/CMakeFiles/__idf_philcoino_hal.dir/ac_dimmer.c.obj:zc_isr"
)
if grep -q '^CONFIG_PHILCOINO_FAULT_INJECT=y$' "$firmware/sdkconfig"; then
  isrs+=(
    "esp-idf/philcoino_hal/CMakeFiles/__idf_philcoino_hal.dir/zc_probe.c.obj:probe_isr"
  )
fi

if [ ! -f "$elf" ]; then
  echo "IRAM ISR check: missing ELF: $elf" >&2
  exit 1
fi

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/philcoino-isr-iram.XXXXXX")"
trap 'rm -rf "$tmp_dir"' EXIT
nm_map="$tmp_dir/nm.txt"

# One complete final-image symbol map; object symbols have section-relative
# addresses, which cannot tell whether the linked result ends up in flash.
"$with_idf" xtensa-esp32s3-elf-nm -n "$elf" > "$nm_map"

lookup_address() {
  awk -v symbol="$1" '
    $1 ~ /^[[:xdigit:]]+$/ && $3 == symbol { address = $1 }
    END { print address }
  ' "$nm_map"
}

is_object_rodata() {
  local target="$1"
  local symbols="$2"

  case "$target" in
    .rodata*) return 0 ;;
  esac
  awk -v symbol="$target" '
    $NF == symbol {
      for (i = 1; i <= NF; i++) {
        if ($i ~ /^\.rodata/) found = 1
      }
    }
    END { exit !found }
  ' "$symbols"
}

failed=0
for entry in "${isrs[@]}"; do
  object_rel="${entry%%:*}"
  isr="${entry#*:}"
  object="$build_dir/$object_rel"
  disassembly="$tmp_dir/$isr.disassembly"
  symbols="$tmp_dir/$isr.symbols"
  relocations="$tmp_dir/$isr.relocations"

  if [ ! -f "$object" ]; then
    echo "IRAM ISR check: $isr: missing object: $object" >&2
    failed=1
    continue
  fi

  "$with_idf" xtensa-esp32s3-elf-objdump -dr "$object" > "$disassembly"
  "$with_idf" xtensa-esp32s3-elf-objdump -t "$object" > "$symbols"
  "$with_idf" xtensa-esp32s3-elf-objdump -r "$object" > "$relocations"

  section="$(awk -v symbol="$isr" '
    $NF == symbol && $(NF - 3) == "F" { print $(NF - 2); exit }
  ' "$symbols")"
  if [ -z "$section" ]; then
    echo "IRAM ISR check: $isr: symbol not found in $object" >&2
    failed=1
    continue
  fi

  isr_address="$(lookup_address "$isr")"
  if [ -z "$isr_address" ]; then
    echo "IRAM ISR check: $isr: absent from $elf" >&2
    failed=1
    continue
  fi
  isr_address_dec=$((16#$isr_address))
  if (( isr_address_dec >= 0x42000000 && isr_address_dec <= 0x42ffffff )); then
    printf 'IRAM ISR check: %s @ 0x%s is mapped flash\n' \
      "$isr" "$isr_address" >&2
    failed=1
  fi

  targets="$tmp_dir/$isr.targets"
  awk -v symbol="$isr" '
    $0 ~ ("<" symbol ">:") { inside = 1; next }
    inside && /^$/ { exit }
    inside && /R_XTENSA_ASM_EXPAND/ { print $NF }
  ' "$disassembly" > "$targets"

  while IFS= read -r target; do
    [ -n "$target" ] || continue
    address="$(lookup_address "$target")"
    if [ -z "$address" ]; then
      echo "IRAM ISR check: $isr -> $target: absent from $elf" >&2
      failed=1
      continue
    fi

    address_dec=$((16#$address))
    if (( address_dec >= 0x42000000 && address_dec <= 0x42ffffff )); then
      printf 'IRAM ISR check: %s -> %s @ 0x%s is mapped flash\n' \
        "$isr" "$target" "$address" >&2
      failed=1
    fi
  done < "$targets"

  # IRAM functions use a paired `.literal` section. Its relocations are the
  # direct data addresses loaded by this ISR, including any accidental table.
  literal_section="$section.literal"
  literal_targets="$tmp_dir/$isr.literal-targets"
  awk -v section="$literal_section" '
    $0 == "RELOCATION RECORDS FOR [" section "]" { inside = 1; next }
    inside && /^$/ { exit }
    inside { print $NF }
  ' "$relocations" > "$literal_targets"
  while IFS= read -r target; do
    [ -n "$target" ] || continue
    if is_object_rodata "$target" "$symbols"; then
      printf 'IRAM ISR check: %s -> %s is object .rodata\n' \
        "$isr" "$target" >&2
      failed=1
    fi
  done < "$literal_targets"
done

if [ "$failed" -ne 0 ]; then
  echo "IRAM ISR check failed: all direct ISR code and data references must avoid mapped flash." >&2
  exit 1
fi

echo "IRAM ISR check passed"
