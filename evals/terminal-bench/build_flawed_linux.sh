#!/usr/bin/env bash
# Firm reason: 5 (thin Docker/musl cross-compile build wrapper around coax c and gcc; holds no agent logic)
# Build static Linux musl binary of runtime/agent/runtime/oa-worker.coax for native Terminal-Bench execution.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="${FLAWED_LINUX_OUT_DIR:-$HOME/.openagents/tbench/flawed-linux-build}"
mkdir -p "$OUT_DIR"

if [ -z "${DOCKER_HOST:-}" ]; then
  for sock in \
    "$HOME/.docker/run/docker.sock" \
    "$HOME/.orbstack/run/docker.sock" \
    "/var/run/docker.sock" \
    "$HOME"/.colima/*/docker.sock; do
    if [ -S "$sock" ]; then
      export DOCKER_HOST="unix://$sock"
      break
    fi
  done
fi

echo "[build_flawed_linux] Emitting Coax C..."
"$REPO/vendor/coax/coax/bin/coax" c "$REPO/vendor/coax/coax/lib/crypto/entropy.coax" --library --header "$OUT_DIR/entropy-policy.h" > "$OUT_DIR/entropy.c"
"$REPO/vendor/coax/coax/bin/coax" c "$REPO/runtime/agent/runtime/oa-worker.coax" --library --release > "$OUT_DIR/flawedworker.c"

cat > "$OUT_DIR/flawedworker_wrap.c" <<'EOF'
#include <stdio.h>
#include <stdint.h>
#include <stddef.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#undef stdin
#undef stdout
#undef stderr
#include "flawedworker.c"
EOF

RAW_ARCH="${FLAWED_ARCH:-$(uname -m)}"
case "$RAW_ARCH" in
  x86_64|amd64) TARGET_ARCH="amd64" ;;
  aarch64|arm64) TARGET_ARCH="arm64" ;;
  *) echo "error: unsupported FLAWED_ARCH='$RAW_ARCH' (expected arm64 or amd64)" >&2; exit 2 ;;
esac
BUILDER_IMAGE="oa-flawed-musl-builder-${TARGET_ARCH}"

if ! docker image inspect "$BUILDER_IMAGE" >/dev/null 2>&1; then
  echo "[build_flawed_linux] Building $BUILDER_IMAGE image (linux/${TARGET_ARCH})..."
  docker build --platform "linux/${TARGET_ARCH}" -t "$BUILDER_IMAGE" - <<'DOCKER'
FROM alpine:3.21
RUN apk add --no-cache gcc musl-dev
DOCKER
fi

echo "[build_flawed_linux] Compiling static Linux ${TARGET_ARCH} binary..."
docker run --rm --platform "linux/${TARGET_ARCH}" \
  -v "$OUT_DIR:/work" \
  -v "$REPO/vendor/coax/coax/platform:/plat:ro" \
  "$BUILDER_IMAGE" sh -c "
    gcc -static -std=c11 -O2 -ffp-contract=off -fno-fast-math -fno-builtin-pow \
      -I/work -I/plat \
      -o /work/flawedworker-linux-${TARGET_ARCH} \
      /work/flawedworker_wrap.c \
      /plat/tool-native.c /plat/process-native.c /plat/store-file-native.c \
      /plat/read-file-native.c /plat/socket-native.c /plat/entropy-native.c \
      /plat/entropy-foreign.c /plat/agent-signer-none.c \
      /work/entropy.c -lm -lpthread
  "

ls -lh "$OUT_DIR/flawedworker-linux-${TARGET_ARCH}"
