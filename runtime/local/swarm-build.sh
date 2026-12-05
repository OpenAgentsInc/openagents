#!/usr/bin/env bash
# Firm reason: 5 (thin build wrapper compiling runtime/local/torrent-swarm-agent.coax to native openagents-swarm binary)
# Usage:
#   runtime/local/swarm-build.sh [OUT_DIR]
# Produces:
#   <OUT_DIR>/openagents-swarm (defaults to runtime/local/build/openagents-swarm)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
p="$repo/vendor/coax/coax/platform"
out_dir="${1:-$here/build}"
coax="${COAX:-$repo/vendor/coax/coax/bin/coax}"

[[ -x "$coax" ]] || {
  COAX_MUTATION=0 "$repo/vendor/coax/coax/build.sh"
}

if [[ "$(uname -s)" == Darwin ]]; then
  cc=(/usr/bin/clang -D_DARWIN_C_SOURCE)
  libs=(-framework Security -framework CoreFoundation)
else
  cc=("${CC:-gcc}" -D_DEFAULT_SOURCE)
  libs=(-lpthread)
fi

# shellcheck source=/dev/null
. "$p/tls-env.sh"

units=(
  "$here/swarm-native.c"
  "$p/tool-native.c"
  "$p/process-native.c"
  "$p/store-file-native.c"
  "$p/read-file-native.c"
  "$p/file-io-native.c"
  "$p/socket-native.c"
  "$p/sha256-fast.c"
  "$p/entropy-native.c"
  "$p/entropy-foreign.c"
  "$p/agent-signer-none.c"
  "$p/tls-native.c"
)

mkdir -p "$out_dir"
bin_out="$out_dir/openagents-swarm"
cache="${COAX_TOOL_CACHE:-$HOME/.cache/coax-tools}"
key=""

if [[ "$cache" != 0 ]] && loads="$(cd "$repo" && COAX="$coax" vendor/coax/coax/web/tool.sh wasm-size sources runtime/local/torrent-swarm-agent.coax 2>/dev/null)" && [[ -n "$loads" ]]; then
  # shellcheck disable=SC2086
  key="$({
    echo openagents-swarm-1
    shasum -a 256 < "$coax"
    (cd "$repo" && shasum -a 256 $loads) || echo unreadable "$RANDOM$RANDOM"
    shasum -a 256 "$here/swarm-native.c" "$here/swarm-native.h" "$p"/*.c "$p"/*.h "$p"/*.inc "$p/tls-env.sh" | sed "s|  $repo/|  |"
    "${cc[0]}" --version
    uname -sm
    printf '%s\n' "${cc[@]}" "${libs[@]}" "$CXTLS_CFLAGS" "$CXTLS_LIBS"
  } 2>/dev/null | shasum -a 256 | cut -c1-64)"
fi

if [[ -n "$key" && -x "$cache/swarm-$key" ]] && cp "$cache/swarm-$key" "$bin_out.tmp.$$" 2>/dev/null; then
  chmod +x "$bin_out.tmp.$$"
  mv -f "$bin_out.tmp.$$" "$bin_out"
  echo "$bin_out"
  exit 0
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

"$coax" c "$repo/vendor/coax/coax/lib/crypto/entropy.coax" --library --header "$work/entropy-policy.h" > "$work/entropy.c"
(cd "$repo" && "$coax" c runtime/local/torrent-swarm-agent.coax --library --run-steps 250000000) > "$work/swarm.c"

# shellcheck disable=SC2086
"${cc[@]}" -std=c11 -O2 $CXTLS_CFLAGS -I"$work" -I"$p" -I"$here" \
  -o "$work/openagents-swarm" \
  "$work/swarm.c" "${units[@]}" "$work/entropy.c" \
  "${libs[@]}" $CXTLS_LIBS -lm

if [[ -n "$key" && "$cache" != 0 ]]; then
  mkdir -p "$cache" 2>/dev/null || true
  cp "$work/openagents-swarm" "$cache/swarm-$key.$$" 2>/dev/null && mv -f "$cache/swarm-$key.$$" "$cache/swarm-$key" 2>/dev/null || true
fi

cp "$work/openagents-swarm" "$bin_out.tmp.$$"
chmod +x "$bin_out.tmp.$$"
mv -f "$bin_out.tmp.$$" "$bin_out"
echo "$bin_out"
