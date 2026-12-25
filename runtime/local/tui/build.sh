#!/usr/bin/env bash
# Firm reason: 5 (thin wrapper; holds no logic)
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"
coax_bin="${COAX_BIN:-$root/vendor/coax/coax/bin/coax}"
tmp="$(mktemp -d /tmp/psi-coax-build.XXXXXX)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$root/runtime/local/tui/bin"
"$coax_bin" c "runtime/local/tui/tui-render.coax" --release --library --header "$tmp/tui-render-gen.h" > "$tmp/tui-render-gen.c"
"$coax_bin" c "runtime/local/tui/psi-coax.coax" --release --library --header "$tmp/psi-coax-gen.h" > "$tmp/psi-coax-gen.c"
/usr/bin/clang -std=c11 -D_DARWIN_C_SOURCE -Oz -flto -Wframe-larger-than=262144 -Werror=frame-larger-than= -Wl,-dead_strip -I"$root/runtime/local/tui" -I"$tmp" "$tmp/tui-render-gen.c" "$tmp/psi-coax-gen.c" "$root/runtime/local/tui/psi-coax-host.c" -o "$tmp/psi-coax"
/usr/bin/strip -x "$tmp/psi-coax"
/usr/bin/codesign -s - -f "$tmp/psi-coax"
/bin/mv -f "$tmp/psi-coax" "$root/runtime/local/tui/bin/psi-coax"
