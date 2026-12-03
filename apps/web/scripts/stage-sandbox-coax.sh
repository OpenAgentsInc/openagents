#!/usr/bin/env bash
# Firm reason: 5 (thin wrapper: stages oa-worker.c, gitguard.c, and Coax platform runtime headers into apps/web/build/ for Dockerfile.sandbox)
#
# Compiles pure-Coax sandbox binaries (`runtime/agent/runtime/oa-worker.coax` and
# `runtime/agent/workers/gitguard.coax`) plus the Coax entropy policy (`entropy.coax`)
# into portable C under `apps/web/build/c/` and stages Coax platform runtime sources
# and headers into `apps/web/build/platform/` for `apps/web/Dockerfile.sandbox` (#14327).
#
# Usage:
#   apps/web/scripts/stage-sandbox-coax.sh          # Emit and stage C + platform files
#   apps/web/scripts/stage-sandbox-coax.sh --check  # Verify staged C files pass cc -fsyntax-only

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WEB_DIR="$(cd "$HERE/.." && pwd)"
REPO_ROOT="$(cd "$WEB_DIR/../.." && pwd)"
PLATFORM_SRC="$REPO_ROOT/vendor/coax/coax/platform"
COAX="${COAX:-$REPO_ROOT/vendor/coax/coax/bin/coax}"

OUT_DIR="$WEB_DIR/build"
OUT_C="$OUT_DIR/c"
OUT_PLATFORM="$OUT_DIR/platform"

MODE="${1:-stage}"
if [[ "$MODE" != "stage" && "$MODE" != "--check" ]]; then
  echo "usage: apps/web/scripts/stage-sandbox-coax.sh [--check]" >&2
  exit 2
fi

REQUIRED_C_FILES=(
  "oa-worker.c"
  "gitguard.c"
  "entropy.c"
  "entropy-policy.h"
)

REQUIRED_PLATFORM_UNITS=(
  "tool-native.c"
  "process-native.c"
  "store-file-native.c"
  "read-file-native.c"
  "socket-native.c"
  "tls-native.c"
  "entropy-native.c"
  "entropy-foreign.c"
  "agent-signer-none.c"
)

stage_all() {
  [[ -x "$COAX" ]] || {
    echo "stage-sandbox-coax: Coax compiler not found or not executable at $COAX" >&2
    exit 2
  }
  [[ -d "$PLATFORM_SRC" ]] || {
    echo "stage-sandbox-coax: Coax platform directory not found at $PLATFORM_SRC" >&2
    exit 2
  }

  local work
  work="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '$work'" RETURN

  "$COAX" c "$REPO_ROOT/vendor/coax/coax/lib/crypto/entropy.coax" \
    --library --header "$work/entropy-policy.h" > "$work/entropy.c"
  (cd "$REPO_ROOT" && "$COAX" c runtime/agent/runtime/oa-worker.coax --library) > "$work/oa-worker.c"
  (cd "$REPO_ROOT" && "$COAX" c runtime/agent/workers/gitguard.coax --library) > "$work/gitguard.c"

  mkdir -p "$OUT_C" "$OUT_PLATFORM"
  for f in "${REQUIRED_C_FILES[@]}"; do
    [[ -s "$work/$f" ]] || {
      echo "stage-sandbox-coax: failed to emit non-empty $f" >&2
      exit 1
    }
    mv -f "$work/$f" "$OUT_C/$f"
  done

  rm -f "$OUT_PLATFORM"/*.c "$OUT_PLATFORM"/*.h "$OUT_PLATFORM"/*.inc "$OUT_PLATFORM/tls-env.sh"
  cp -f "$PLATFORM_SRC"/*.c "$PLATFORM_SRC"/*.h "$PLATFORM_SRC"/*.inc "$PLATFORM_SRC/tls-env.sh" "$OUT_PLATFORM/"

  echo "stage-sandbox-coax: staged C units in ${OUT_C#"$REPO_ROOT/"} and platform runtime in ${OUT_PLATFORM#"$REPO_ROOT/"}"
}

needs_stage() {
  local f
  for f in "${REQUIRED_C_FILES[@]}"; do
    [[ -s "$OUT_C/$f" ]] || return 0
  done
  for f in "${REQUIRED_PLATFORM_UNITS[@]}"; do
    [[ -s "$OUT_PLATFORM/$f" ]] || return 0
  done
  return 1
}

if [[ "$MODE" == "stage" ]]; then
  stage_all
  exit 0
fi

if needs_stage; then
  stage_all
fi

for f in "${REQUIRED_C_FILES[@]}"; do
  [[ -s "$OUT_C/$f" ]] || {
    echo "stage-sandbox-coax --check: missing staged file $OUT_C/$f" >&2
    exit 1
  }
done
for f in "${REQUIRED_PLATFORM_UNITS[@]}"; do
  [[ -s "$OUT_PLATFORM/$f" ]] || {
    echo "stage-sandbox-coax --check: missing staged platform file $OUT_PLATFORM/$f" >&2
    exit 1
  }
done

CC_BIN="${CC:-cc}"
if [[ "$(uname -s)" == "Darwin" ]]; then
  OS_DEFS=(-D_DARWIN_C_SOURCE)
else
  OS_DEFS=(-D_DEFAULT_SOURCE)
fi

# shellcheck source=/dev/null
source "$OUT_PLATFORM/tls-env.sh"

COMMON_FLAGS=(
  "${OS_DEFS[@]}"
  -std=c11
  -ffp-contract=off
  -fno-fast-math
  -fno-builtin-pow
  -I"$OUT_C"
  -I"$OUT_PLATFORM"
)

# shellcheck disable=SC2206
TLS_FLAGS=(${CXTLS_CFLAGS:-})

for unit in "$OUT_C/oa-worker.c" "$OUT_C/gitguard.c" "$OUT_C/entropy.c"; do
  "$CC_BIN" -fsyntax-only "${COMMON_FLAGS[@]}" "$unit"
done

for punit in "${REQUIRED_PLATFORM_UNITS[@]}"; do
  if [[ "$punit" == "tls-native.c" ]]; then
    "$CC_BIN" -fsyntax-only "${COMMON_FLAGS[@]}" ${TLS_FLAGS[@]+"${TLS_FLAGS[@]}"} "$OUT_PLATFORM/$punit"
  else
    "$CC_BIN" -fsyntax-only "${COMMON_FLAGS[@]}" "$OUT_PLATFORM/$punit"
  fi
done

echo "stage-sandbox-coax --check: ok (oa-worker.c, gitguard.c, entropy.c, and ${#REQUIRED_PLATFORM_UNITS[@]} platform units passed $CC_BIN -fsyntax-only)"
