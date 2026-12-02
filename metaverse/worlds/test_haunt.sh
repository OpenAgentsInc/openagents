#!/usr/bin/env bash
# Firm reason: 5 (thin wrapper; holds no logic)
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d "${TMPDIR:-/tmp}/verse-haunt.XXXXXX")
python3 metaverse/worlds/tools/check_haunt_doors.py
coax/bin/coax test metaverse/worlds/haunt.coax
coax/bin/coax test metaverse/worlds/hud.coax
coax/bin/coax test metaverse/worlds/haunt-light.coax
coax/bin/coax mutate metaverse/worlds/haunt-buffer.coax
coax/bin/coax c metaverse/worlds/haunt.coax --library --header "$work/Haunt.h" > "$work/Haunt.c"
coax/bin/coax c metaverse/worlds/haunt-buffer.coax --library --header "$work/HauntBuffer.h" > "$work/HauntBuffer.c"
"${CC:-cc}" -std=c11 -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer -Wno-unused-value -I "$work" "$work/Haunt.c" "$work/HauntBuffer.c" metaverse/worlds/haunt_smoke.c -lm -o "$work/test"
"$work/test" metaverse/worlds/stage-resources
if [[ -n "${PROTOC:-}" && -n "${PROTO_PYTHON:-}" ]]; then
  "$PROTO_PYTHON" metaverse/worlds/haunt_oracle.py "$work/test"
fi
