#!/usr/bin/env bash
# Firm reason: 5 (thin wrapper; holds no logic)
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d "${TMPDIR:-/tmp}/verse-sanitized.XXXXXX")
trap 'rm -rf "$work"' EXIT
coax/bin/coax c metaverse/worlds/home.coax --library --header "$work/Home.h" > "$work/Home.c"
"${CC:-cc}" -std=c11 -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer \
  -I "$work" -I metaverse/worlds/platform "$work/Home.c" metaverse/worlds/platform/host.c \
  metaverse/worlds/sanitized.c -lm -o "$work/test"
"$work/test" metaverse/worlds/stage-resources/Home.pb
