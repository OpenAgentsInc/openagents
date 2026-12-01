#!/usr/bin/env bash
# Firm reason: 5 (thin harness compiling Coax CUDA/C training kernels and running Ch 277-281 GPU parity, pretraining, and RLVR)
# Chapters 277, 278, 281: Live NVIDIA CUDA qualification of Coax-generated
# Olmicro hybrid training kernels (parity, from-scratch pretraining + NaN-safe
# SkipStepAdamW + bit-exact resume, and zero-SFT GRPO RLVR).
set -euo pipefail
cd "$(dirname "$0")/../.."

coax="${COAX:-$PWD/coax/bin/coax}"
cc="${COAX_CC:-cc}"
corpus="${OLMICRO_CORPUS:-psionic/lib/olmicro-config.coax}"
out=$(mktemp -d "${TMPDIR:-/tmp}/psionic-olmicro-train-cuda.XXXXXX")
trap 'rm -rf "$out"' EXIT

# 1. Verify Coax CUDA and Metal lowering cleanly on all devices.
"$coax" cuda psionic/lib/device/olmicro-train-kernels.coax --release > "$out/olmicro-train-kernels.cu"
"$coax" metal-compute psionic/lib/device/olmicro-train-kernels.coax --release > "$out/olmicro-train-kernels.metal"
echo "coax_emit: olmicro-train-kernels.cu=$(wc -l < "$out/olmicro-train-kernels.cu" | tr -d ' ') olmicro-train-kernels.metal=$(wc -l < "$out/olmicro-train-kernels.metal" | tr -d ' ')"

if [[ "$(uname -s)" == "Darwin" ]]; then
    echo "SKIP: CUDA training requires Linux or Windows with an NVIDIA GPU"
    exit 0
fi

# Auto-discover NVRTC on NixOS / toolkit installs when PSIONIC_NVRTC is unset.
if [[ -z "${PSIONIC_NVRTC:-}" ]]; then
    if command -v nvcc >/dev/null 2>&1; then
        nvcc_real=$(readlink -f "$(command -v nvcc)")
        cuda_root=$(dirname "$(dirname "$nvcc_real")")
        for cand in "$cuda_root/lib/libnvrtc.so.13" "$cuda_root/lib/libnvrtc.so.12" "$cuda_root/lib64/libnvrtc.so.13" "$cuda_root/lib/libnvrtc.so"; do
            if [[ -f "$cand" ]]; then export PSIONIC_NVRTC="$cand"; break; fi
        done
    fi
    if [[ -z "${PSIONIC_NVRTC:-}" ]]; then
        for cand in /nix/store/*cuda*/lib/libnvrtc.so.13 /nix/store/*cuda*/lib/libnvrtc.so.12; do
            if [[ -f "$cand" ]]; then export PSIONIC_NVRTC="$cand"; break; fi
        done
    fi
fi

# 2. Emit Coax C libraries for olmicro-train-kernels and olmicro-swarm (includes olmicro-optim).
"$coax" c psionic/lib/device/olmicro-train-kernels.coax --library --release --header "$out/olmicro-train-kernels.h" > "$out/olmicro-train-kernels.c"
"$coax" c psionic/lib/olmicro-swarm.coax --library --release --header "$out/olmicro-swarm.h" > "$out/olmicro-swarm.c"

# 3. Compile CUDA host + Coax C libraries + Olmicro CUDA trainer.
cflags=(-std=c11 -O2 -ffp-contract=off -fno-fast-math -Wall -Wextra -Werror -Wno-unknown-pragmas -Wno-unused-function -Wno-unused-parameter -Wno-missing-field-initializers)
"$cc" "${cflags[@]}" -Ipsionic/platform -c psionic/platform/cuda-host.c -o "$out/cuda-host.o"
"$cc" "${cflags[@]}" -I"$out" -c "$out/olmicro-train-kernels.c" -o "$out/omt.o"
"$cc" "${cflags[@]}" -I"$out" -c "$out/olmicro-swarm.c" -o "$out/swarm.o"
"$cc" "${cflags[@]}" -I"$out" -Ipsionic/platform -c psionic/platform/olmicro-train-cuda.c -o "$out/train.o"
"$cc" -O2 "$out/cuda-host.o" "$out/omt.o" "$out/swarm.o" "$out/train.o" -ldl -lm -o "$out/olmicro-train-cuda"

mode="${1:-all}"
if [[ "$mode" == "all" ]]; then
    echo "=== [1/3] Ch 277: Full 5-layer hybrid Olmicro CUDA backward parity + GPU finite differences ==="
    "$out/olmicro-train-cuda" parity "$out/olmicro-train-kernels.cu" "$corpus"
    echo "=== [2/3] Ch 278: Real RTX 4080 from-scratch pretraining + NaN-safe SkipStepAdamW + bit-exact resume ==="
    "$out/olmicro-train-cuda" pretrain "$out/olmicro-train-kernels.cu" "$corpus" "${OLMICRO_PRETRAIN_STEPS:-120}"
    echo "=== [3/3] Ch 281: Live RTX 4080 zero-SFT GRPO RLVR on verifiable in-context KV recall ==="
    "$out/olmicro-train-cuda" rlvr "$out/olmicro-train-kernels.cu" "${OLMICRO_RLVR_STEPS:-300}"
else
    shift
    "$out/olmicro-train-cuda" "$mode" "$out/olmicro-train-kernels.cu" "$@"
fi
