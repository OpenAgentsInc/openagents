#!/usr/bin/env bash
# Firm reason: 5 (thin wrapper; holds no logic)
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d "${TMPDIR:-/tmp}/verse-cast.XXXXXX")
trap 'rm -rf "$work"' EXIT
coax/bin/coax c metaverse/worlds/cast.coax --library --header "$work/Cast.h" > "$work/Cast.c"
coax/bin/coax c metaverse/engine/move/player.coax --library --header "$work/Player.h" > "$work/Player.c"
"${CC:-cc}" -std=c11 -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer \
  -I "$work" "$work/Cast.c" "$work/Player.c" metaverse/worlds/cast_smoke.c -lm -o "$work/test"
"$work/test" metaverse/worlds/stage-resources/Cast.bin
