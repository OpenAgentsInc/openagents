#!/usr/bin/env bash
# Firm reason: 5 (thin verification wrapper around coax test, coax mutate, and clang C11 ASan/UBSan fuzzing).
# Verifies coax-libs/convex-sync/ (#14160):
#   1. coax test on checks.coax, transport.coax, and c_unit.coax
#   2. coax mutate --root-only and multi-unit checks.coax across every #authority module (0 survivors required)
#   3. C11 emission + native ASan/UBSan 5,000-frame fuzz harness + -O2 object size check (<100 KiB)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(git -C "$here" rev-parse --show-toplevel)"
coax="${COAX:-$repo/coax/bin/coax}"
modules=(ts wire chunk session sync_token)

cd "$repo"

echo "==> [1/3] coax test"
"$coax" test coax-libs/convex-sync/checks.coax
"$coax" test coax-libs/convex-sync/transport.coax
"$coax" test coax-libs/convex-sync/c_unit.coax

echo "==> [2/3] coax mutate (0 survivors required)"
for m in "${modules[@]}"; do
  echo "  mutating coax-libs/convex-sync/$m.coax (--root-only)"
  "$coax" mutate "coax-libs/convex-sync/$m.coax" --root-only --native
done
"$coax" mutate coax-libs/convex-sync/checks.coax \
  --unit coax-libs/convex-sync/ts.coax \
  --unit coax-libs/convex-sync/wire.coax \
  --unit coax-libs/convex-sync/chunk.coax \
  --unit coax-libs/convex-sync/session.coax \
  --unit coax-libs/convex-sync/sync_token.coax \
  --native

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

echo "==> [3/3] C11 emission + ASan/UBSan 5000-frame fuzz + object size check"
"$coax" c coax-libs/convex-sync/c_unit.coax --library --header "$work/convex_sync.h" > "$work/convex_sync.c"
cc="${CC:-clang}"
"$cc" -std=c11 -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer \
  -Wall -Wno-unused-function -Wno-unused-variable \
  -I"$work" "$work/convex_sync.c" coax-libs/convex-sync/c_fuzz_check.c -o "$work/c_fuzz_check"
ASAN_OPTIONS="${ASAN_OPTIONS:-detect_leaks=0}" "$work/c_fuzz_check"

"$cc" -std=c11 -O2 -Wall -Wno-unused-function -Wno-unused-variable \
  -c "$work/convex_sync.c" -o "$work/convex_sync.o"
obj_bytes="$(wc -c < "$work/convex_sync.o" | tr -d ' ')"
echo "convex_sync.o size (-O2): ${obj_bytes} bytes"
if (( obj_bytes >= 102400 )); then
  echo "ERROR: convex_sync.o (${obj_bytes} bytes) exceeded 100 KiB budget" >&2
  exit 1
fi

echo "==> coax-libs/convex-sync/ verification PASSED"
