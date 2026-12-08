#!/usr/bin/env bash
# Build unified #authority Coax wallet policy core (runtime/pay/wallet-core.coax)
# into BOTH:
#   1. packages/wallet/generated/wallet-policy.wasm  (wasm32 for Node/Electron/Web/Cloud)
#   2. packages/wallet/build/liboa_wallet_policy.a + wallet-policy.h (native C11)
#   3. packages/wallet/build/wallet-policy-parity    (native C11 parity oracle)
# Usage: scripts/build-wallet-policy.sh [--skip-native]
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"

coax="${COAX:-$repo/vendor/coax/coax/bin/coax}"
if [[ ! -x "$coax" ]]; then
  "$repo/vendor/coax/coax/build.sh"
fi

build_dir="$repo/packages/wallet/build"
gen_dir="$repo/packages/wallet/generated"
face="$repo/packages/wallet/native/wallet-core-wasm-face.c"
parity_src="$repo/packages/wallet/native/wallet-policy-parity.c"

mkdir -p "$build_dir" "$gen_dir"

# 1. Emit checked C11 library + header from runtime/pay/wallet-core.coax
"$coax" c runtime/pay/wallet-core.coax --release --library --header "$build_dir/wallet-policy.h" > "$build_dir/wallet-policy.c"

# 2. Compile wasm32 standalone reactor module (no _start; zero-alloc linear scratch)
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

"$wasm_clang" "${wasm_flags[@]}" -c "$build_dir/wallet-policy.c" -o "$build_dir/wallet-policy.wasm.o"
"$wasm_clang" "${wasm_flags[@]}" -c "$face" -o "$build_dir/wallet-core-wasm-face.wasm.o"
"$wasm_clang" "${wasm_flags[@]}" \
  -mexec-model=reactor \
  -Wl,--no-entry \
  -Wl,--strip-debug \
  "$build_dir/wallet-policy.wasm.o" \
  "$build_dir/wallet-core-wasm-face.wasm.o" \
  -o "$gen_dir/wallet-policy.wasm"

wasm_bytes="$(wc -c < "$gen_dir/wallet-policy.wasm" | tr -d ' ')"
echo "wallet-policy: built $gen_dir/wallet-policy.wasm ($wasm_bytes bytes)"

# 3. Compile native C11 static library + parity oracle binary (unless --skip-native)
if [[ "${1:-}" != "--skip-native" ]]; then
  host_cc="${CC:-cc}"
  "$host_cc" -O2 -std=c11 -Wno-unused-function -Wno-unused-parameter -I"$build_dir" -c "$build_dir/wallet-policy.c" -o "$build_dir/wallet-policy.native.o"
  ar rcs "$build_dir/liboa_wallet_policy.a" "$build_dir/wallet-policy.native.o"
  "$host_cc" -O2 -std=c11 -I"$build_dir" "$parity_src" "$build_dir/liboa_wallet_policy.a" -o "$build_dir/wallet-policy-parity"
  echo "wallet-policy: built $build_dir/liboa_wallet_policy.a + wallet-policy-parity"
fi
