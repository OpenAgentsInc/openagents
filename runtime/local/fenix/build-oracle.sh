#!/usr/bin/env bash
# Firm reason: 5 (builds standalone zero-skew C11 fenix-bind-oracle binary from #authority fenix-ns-policy.coax + fenix-wasm-cartridge.coax + fenix-tassadar-bridge.c + psionic-exec-call.c — #15125)
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd -P)"
repo_dir="$(cd "$script_dir/../../.." && pwd -P)"
coax_bin="${COAX:-$repo_dir/vendor/coax/coax/bin/coax}"
out_bin="${1:-${TMPDIR:-/tmp}/fenix-bind-oracle}"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

"$coax_bin" c "$script_dir/fenix-ns-policy.coax" \
  --release --library \
  --header "$tmp_dir/fenix_ns_policy.h" \
  > "$tmp_dir/fenix_ns_policy.c"

"$coax_bin" c "$script_dir/fenix-wasm-cartridge.coax" \
  --release --library \
  --header "$tmp_dir/fenix_wasm_cartridge.h" \
  > "$tmp_dir/fenix_wasm_cartridge.c"

cc -std=c11 -O2 -Wall -Wextra -Wno-unused-parameter -Wno-unused-function -Wno-unused-variable -ffp-contract=off -fno-fast-math \
  -DFENIX_WITH_WASM_CARTRIDGE_COAX=1 \
  -I"$tmp_dir" -I"$script_dir" -I"$repo_dir/vendor/psionic/psionic/platform" \
  "$tmp_dir/fenix_ns_policy.c" \
  "$tmp_dir/fenix_wasm_cartridge.c" \
  "$repo_dir/vendor/psionic/psionic/platform/psionic-exec-call.c" \
  "$script_dir/fenix-tassadar-bridge.c" \
  "$script_dir/fenix-bind-oracle.c" \
  -lm -lpthread \
  -o "$out_bin"

echo "Built $out_bin"
