#!/usr/bin/env bash
# Firm reason: 5 (thin toolchain wrapper invoking coax c --freestanding, clang --target=wasm32, and wasm-opt for peon-core.wasm)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
OUT_WASM="${1:-$ROOT/packages/peon/src/wasm/peon-core.wasm}"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/peon-core-wasm.XXXXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

mkdir -p "$(dirname "$OUT_WASM")" "$WORK_DIR/inc"

# Minimal freestanding libc shims so pmc_zstd.c compiles with 0 WASI/libc imports.
cat > "$WORK_DIR/inc/stdlib.h" <<'EOF'
#ifndef PEON_FS_STDLIB_H
#define PEON_FS_STDLIB_H
#include <stddef.h>
void *malloc(size_t n);
void *calloc(size_t count, size_t size);
void *realloc(void *ptr, size_t new_size);
void free(void *ptr);
#endif
EOF

cat > "$WORK_DIR/inc/string.h" <<'EOF'
#ifndef PEON_FS_STRING_H
#define PEON_FS_STRING_H
#include <stddef.h>
void *memcpy(void *dst, const void *src, size_t n);
void *memmove(void *dst, const void *src, size_t n);
void *memset(void *dst, int c, size_t n);
#endif
EOF

source "$ROOT/vendor/coax/coax/web/toolchain.sh"
COAX_BIN="$ROOT/vendor/coax/coax/bin/coax"
WASM_OPT="${COAXIAL_WASM_OPT:-$(command -v wasm-opt)}"

"$COAX_BIN" c "$ROOT/runtime/local/peon/peon-core.coax" \
  --release --freestanding --no-float --library \
  --header "$WORK_DIR/peon-core.h" \
  > "$WORK_DIR/peon-core.c"

"$COAXIAL_CLANG" --target=wasm32 -std=c11 -ffreestanding -fno-builtin -nostdlib -Os -flto \
  -I"$WORK_DIR" -I"$WORK_DIR/inc" -I"$ROOT/apps/psionic-mobile/native-zstd" \
  -Wl,--no-entry -Wl,--initial-memory=2097152 -Wl,--export-memory -Wl,--export=__heap_base \
  -Wl,--gc-sections -Wl,--strip-all -Wl,-z,stack-size=262144 \
  "$WORK_DIR/peon-core.c" \
  "$ROOT/apps/psionic-mobile/native-zstd/pmc_zstd.c" \
  "$ROOT/runtime/local/peon/peon-core-face.c" \
  -o "$WORK_DIR/peon-core.raw.wasm"

"$WASM_OPT" "$WORK_DIR/peon-core.raw.wasm" -Oz -o "$OUT_WASM"

RAW_BYTES="$(wc -c < "$OUT_WASM" | tr -d ' ')"
GZ_BYTES="$(gzip -c -9 "$OUT_WASM" | wc -c | tr -d ' ')"
SHA="$(shasum -a 256 < "$OUT_WASM" | cut -c1-64)"
printf 'peon-core.wasm: raw=%s bytes  gzip=%s bytes  sha256=%s\n' "$RAW_BYTES" "$GZ_BYTES" "$SHA"

# Enforce hard MVP CI ceiling: <= 180 KiB gzipped (184,320 B) and <= 450 KiB raw (460,800 B).
if (( GZ_BYTES > 184320 )); then
  echo "ERROR: peon-core.wasm gzip size ($GZ_BYTES B) exceeds 180 KiB ceiling" >&2
  exit 1
fi
if (( RAW_BYTES > 460800 )); then
  echo "ERROR: peon-core.wasm raw size ($RAW_BYTES B) exceeds 450 KiB ceiling" >&2
  exit 1
fi
