#!/usr/bin/env bash
# Build unified #authority Coax Sovereign Agent core (runtime/local/sovereign/sovereign-core.coax)
# into BOTH:
#   1. packages/agent/generated/sovereign-core.wasm  (wasm32 reactor module)
#   2. packages/agent/build/liboa_sovereign_core.a + sovereign-core.h (native C11)
#   3. packages/agent/build/sovereign-core-parity    (native C11 parity oracle)
# Usage: scripts/build-sovereign-core.sh [--skip-native]
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"

coax="${COAX:-$repo/vendor/coax/coax/bin/coax}"
if [[ ! -x "$coax" ]]; then
  fp="$("$repo/vendor/coax/coax/provenance.sh" fingerprint "$repo/vendor/coax")"
  if [[ -f "$HOME/.cache/coax-release/$fp/provenance.record" ]]; then
    "$repo/vendor/coax/coax/provenance.sh" install "$repo/vendor/coax" "$HOME/.cache/coax-release/$fp"
  else
    "$repo/vendor/coax/coax/build.sh"
  fi
fi

build_dir="$repo/packages/agent/build"
gen_dir="$repo/packages/agent/generated"
face="$repo/packages/agent/native/sovereign-core-wasm-face.c"
parity_src="$repo/packages/agent/native/sovereign-core-parity.c"

mkdir -p "$build_dir" "$gen_dir"

"$coax" c runtime/local/sovereign/sovereign-core.coax --run-steps 250000000 --release --library --header "$build_dir/sovereign-core.h" > "$build_dir/sovereign-core.c"

# shellcheck source=/dev/null
source "$repo/vendor/coax/coax/web/toolchain.sh"
wasm_clang="$COAXIAL_CLANG"
wasm_sysroot="$COAXIAL_SYSROOT"
wasm_res="${COAXIAL_RESOURCES:-}"

wasm_flags=(
  --target=wasm32-wasip1
  "--sysroot=$wasm_sysroot"
  -O2
  -fno-exceptions
  -Wno-unused-function
  -Wno-unused-parameter
  "-I$build_dir"
)
if [[ -n "$wasm_res" ]]; then
  wasm_flags+=("-resource-dir=$wasm_res")
fi

"$wasm_clang" "${wasm_flags[@]}" -c "$build_dir/sovereign-core.c" -o "$build_dir/sovereign-core.wasm.o"
"$wasm_clang" "${wasm_flags[@]}" -c "$face" -o "$build_dir/sovereign-core-wasm-face.wasm.o"
tmp_wasm="$gen_dir/sovereign-core.wasm.tmp.$$"
"$wasm_clang" "${wasm_flags[@]}" \
  -mexec-model=reactor \
  -Wl,-z,stack-size=1048576 \
  -Wl,--no-entry \
  -Wl,--strip-debug \
  "$build_dir/sovereign-core.wasm.o" \
  "$build_dir/sovereign-core-wasm-face.wasm.o" \
  -o "$tmp_wasm"
mv -f "$tmp_wasm" "$gen_dir/sovereign-core.wasm"

wasm_bytes="$(wc -c < "$gen_dir/sovereign-core.wasm" | tr -d ' ')"
echo "sovereign-core: built $gen_dir/sovereign-core.wasm ($wasm_bytes bytes)"

if [[ "${1:-}" != "--skip-native" ]]; then
  host_cc="${CC:-cc}"
  "$host_cc" -O2 -std=c11 -Wno-unused-function -Wno-unused-parameter -I"$build_dir" -c "$build_dir/sovereign-core.c" -o "$build_dir/sovereign-core.native.o"
  ar rcs "$build_dir/liboa_sovereign_core.a" "$build_dir/sovereign-core.native.o"
  "$host_cc" -O2 -std=c11 -I"$build_dir" "$parity_src" "$build_dir/liboa_sovereign_core.a" -lm -o "$build_dir/sovereign-core-parity"
  echo "sovereign-core: built $build_dir/liboa_sovereign_core.a + sovereign-core-parity"
fi
