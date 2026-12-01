#!/usr/bin/env bash
# Firm reason: 5 (thin harness orchestrating a live heterogeneous Apple M5 Max + NVIDIA RTX 4080 DiLoCo swarm round over Tailscale)
# Chapter 280: Live multi-node heterogeneous Pylon DiLoCo swarm across Apple
# M5 Max (macOS ARM64, Coax-C) and NVIDIA GeForce RTX 4080 (Linux CUDA, Coax
# CUDA) over Tailscale, with Coax #authority Byzantine trimmed-mean outer
# Nesterov aggregation rejecting an active 1000x sign-flip attacker every round.
set -euo pipefail
cd "$(dirname "$0")/../.."

remote_host="${OLMICRO_CUDA_HOST:-coderos-4080}"
remote_repo="${OLMICRO_REMOTE_REPO:-~/work/oa-olmicro-cuda}"
coax="${COAX:-$PWD/coax/bin/coax}"
cc="${COAX_CC:-/usr/bin/clang}"
corpus="${OLMICRO_CORPUS:-psionic/lib/olmicro-config.coax}"
rounds="${OLMICRO_DILOCO_ROUNDS:-3}"
inner_steps="${OLMICRO_DILOCO_INNER:-30}"

local_out=$(mktemp -d "${TMPDIR:-/tmp}/psionic-olmicro-diloco.XXXXXX")
trap 'rm -rf "$local_out"' EXIT

# 1. Build local Apple M5 Max Coax-C worker + #authority trimmed-mean Nesterov coordinator.
"$coax" c psionic/lib/device/olmicro-train-kernels.coax --library --release --header "$local_out/olmicro-train-kernels.h" > "$local_out/omt.c"
"$coax" c psionic/lib/olmicro-swarm.coax --library --release --header "$local_out/olmicro-swarm.h" > "$local_out/swarm.c"
cflags=(-std=c11 -O2 -ffp-contract=off -fno-fast-math -Wall -Wextra -Werror -Wno-unknown-pragmas -Wno-unused-function -Wno-unused-parameter -Wno-missing-field-initializers)
"$cc" "${cflags[@]}" -I"$local_out" -c "$local_out/omt.c" -o "$local_out/omt.o"
"$cc" "${cflags[@]}" -I"$local_out" -c "$local_out/swarm.c" -o "$local_out/swarm.o"
"$cc" "${cflags[@]}" -DOLMICRO_CPU_ONLY -I"$local_out" -c psionic/platform/olmicro-train-cuda.c -o "$local_out/train.o"
"$cc" -O2 "$local_out/omt.o" "$local_out/swarm.o" "$local_out/train.o" -lm -o "$local_out/olmicro-mac"

if ! timeout 10 ssh -o BatchMode=yes -o ConnectTimeout=5 "$remote_host" true 2>/dev/null; then
    echo "SKIP: remote Tailscale CUDA host '$remote_host' unreachable"
    exit 0
fi

# 2. Build remote NVIDIA RTX 4080 CUDA worker once inside remote /tmp workspace.
remote_tmp=$(timeout 60 ssh -o BatchMode=yes "$remote_host" "
  set -euo pipefail
  cd $remote_repo
  rd=\$(mktemp -d /tmp/psionic-olmicro-diloco-cuda.XXXXXX)
  ./coax/bin/coax cuda psionic/lib/device/olmicro-train-kernels.coax --release > \"\$rd/omt.cu\"
  ./coax/bin/coax c psionic/lib/device/olmicro-train-kernels.coax --library --release --header \"\$rd/olmicro-train-kernels.h\" > \"\$rd/omt.c\"
  ./coax/bin/coax c psionic/lib/olmicro-swarm.coax --library --release --header \"\$rd/olmicro-swarm.h\" > \"\$rd/swarm.c\"
  cc -std=c11 -O2 -ffp-contract=off -fno-fast-math -Wall -Wextra -Werror \
     -Wno-unknown-pragmas -Wno-unused-function -Wno-unused-parameter -Wno-missing-field-initializers \
     -I\"\$rd\" -Ipsionic/platform psionic/platform/cuda-host.c \"\$rd/omt.c\" \"\$rd/swarm.c\" \
     psionic/platform/olmicro-train-cuda.c -ldl -lm -o \"\$rd/olmicro-cuda\"
  echo \"\$rd\"
")
cleanup_remote() {
    timeout 15 ssh -o BatchMode=yes "$remote_host" "rm -rf '$remote_tmp'" 2>/dev/null || true
    rm -rf "$local_out"
}
trap cleanup_remote EXIT

run_remote_cuda() {
    timeout 120 ssh -o BatchMode=yes "$remote_host" "
      set -euo pipefail
      cd $remote_repo
      export PSIONIC_NVRTC=\$(ls /nix/store/*cuda*/lib/libnvrtc.so.13 /nix/store/*cuda*/lib/libnvrtc.so.12 2>/dev/null | head -n 1)
      '$remote_tmp/olmicro-cuda' $*
    "
}

echo "=== Ch 280 Live Heterogeneous DiLoCo Swarm: Apple M5 Max (ARM64) + $remote_host (RTX 4080 CUDA) ==="
# 3. Initialize theta_0 on Mac, upload over Tailscale, and evaluate baseline held-out loss on RTX 4080.
"$local_out/olmicro-mac" diloco-cpu "$corpus" INIT "$local_out/theta.bin" 0 0
ckpt_bytes=$(wc -c < "$local_out/theta.bin" | tr -d ' ')
scp -q -o BatchMode=yes "$local_out/theta.bin" "$remote_host:$remote_tmp/theta.bin"
val0_line=$(run_remote_cuda "diloco-cuda '$remote_tmp/omt.cu' '$corpus' '$remote_tmp/theta.bin' NONE 0 0")
echo "round=0 (baseline on RTX 4080): $val0_line | ckpt_bytes=$ckpt_bytes"
val0=$(echo "$val0_line" | sed -n 's/.*val_loss=\([0-9.eE+-]*\).*/\1/p')

total_wan_bytes=$ckpt_bytes
for r in $(seq 1 "$rounds"); do
    echo "--- Outer DiLoCo Round $r / $rounds (H=$inner_steps inner steps/worker, 2 CUDA + 2 Apple M5 Max + 1 active Byzantine 1000x attacker) ---"
    # Launch CUDA workers on RTX 4080 and Apple M5 Max workers IN PARALLEL across Tailscale!
    (
      run_remote_cuda "diloco-cuda '$remote_tmp/omt.cu' '$corpus' '$remote_tmp/theta.bin' '$remote_tmp/w0_cuda.bin' 0 $inner_steps"
      run_remote_cuda "diloco-cuda '$remote_tmp/omt.cu' '$corpus' '$remote_tmp/theta.bin' '$remote_tmp/w2_cuda.bin' 2 $inner_steps"
    ) > "$local_out/cuda_r${r}.log" &
    pid_cuda=$!
    (
      "$local_out/olmicro-mac" diloco-cpu "$corpus" "$local_out/theta.bin" "$local_out/w1_mac.bin" 1 "$inner_steps"
      "$local_out/olmicro-mac" diloco-cpu "$corpus" "$local_out/theta.bin" "$local_out/w3_mac.bin" 3 "$inner_steps"
    ) > "$local_out/mac_r${r}.log" &
    pid_mac=$!
    wait "$pid_cuda"
    wait "$pid_mac"
    cat "$local_out/cuda_r${r}.log"
    cat "$local_out/mac_r${r}.log"

    # Pull RTX 4080 worker checkpoints back across Tailscale.
    scp -q -o BatchMode=yes "$remote_host:$remote_tmp/w0_cuda.bin" "$local_out/w0_cuda.bin"
    scp -q -o BatchMode=yes "$remote_host:$remote_tmp/w2_cuda.bin" "$local_out/w2_cuda.bin"
    total_wan_bytes=$((total_wan_bytes + 2 * ckpt_bytes))

    # Aggregate 4 honest heterogeneous workers + 1 active Byzantine 1000x attacker via Coax #authority trimmed-mean Nesterov!
    "$local_out/olmicro-mac" diloco-agg "$local_out/theta.bin" "$local_out/vel.bin" "$local_out/theta_next.bin" 1 \
        "$local_out/w0_cuda.bin" "$local_out/w1_mac.bin" "$local_out/w2_cuda.bin" "$local_out/w3_mac.bin"
    mv "$local_out/theta_next.bin" "$local_out/theta.bin"

    # Broadcast merged checkpoint back to RTX 4080 over Tailscale and evaluate held-out val loss on RTX 4080!
    scp -q -o BatchMode=yes "$local_out/theta.bin" "$remote_host:$remote_tmp/theta.bin"
    total_wan_bytes=$((total_wan_bytes + ckpt_bytes))
    valr_line=$(run_remote_cuda "diloco-cuda '$remote_tmp/omt.cu' '$corpus' '$remote_tmp/theta.bin' NONE 0 0")
    echo "round=$r (merged eval on RTX 4080): $valr_line"
    val_last=$(echo "$valr_line" | sed -n 's/.*val_loss=\([0-9.eE+-]*\).*/\1/p')
done

python3 - "$val0" "$val_last" "$total_wan_bytes" "$rounds" <<'PY'
import sys
v0, v1, wb, rnds = float(sys.argv[1]), float(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
print(f"diloco_summary: rounds={rnds} val_loss={v0:.6f}->{v1:.6f} delta={v1-v0:+.6f} total_tailscale_wan_mib={wb/(1024*1024):.2f}")
if v1 >= v0:
    print("FAIL: heterogeneous DiLoCo swarm did not improve held-out validation loss", file=sys.stderr)
    sys.exit(1)
print("PASS: Live Apple M5 Max + NVIDIA RTX 4080 Tailscale DiLoCo swarm converged under active 1000x Byzantine attack!")
PY
