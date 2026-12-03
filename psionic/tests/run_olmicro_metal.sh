#!/usr/bin/env bash
# Firm reason: 5 (thin harness compiling Coax Metal/CUDA/C kernels and running real 275M-base parity check)
# Chapter 276 real-weights verification for Olmicro 275M-base on Apple Silicon Metal + Coax-C CPU
# plus Coax CUDA emission check.
set -euo pipefail
cd "$(dirname "$0")/../.."

coax="${COAX:-$PWD/coax/bin/coax}"
cc="${COAX_CC:-/usr/bin/clang}"
model_dir="${OLMICRO_275M_DIR:-$HOME/.openagents/models/olmicro-275m-base}"
out=$(mktemp -d "${TMPDIR:-/tmp}/psionic-olmicro-metal.XXXXXX")
trap 'rm -rf "$out"' EXIT

# 1. Verify Coax Metal and CUDA lowering cleanly on all devices.
"$coax" metal-compute psionic/lib/device/project.coax --release > "$out/project.metal"
"$coax" metal-compute psionic/lib/device/layer.coax --release > "$out/layer.metal"
"$coax" metal-compute psionic/lib/device/olmicro-kernels.coax --release > "$out/olmicro-kernels.metal"
"$coax" metal-compute psionic/lib/device/olmicro-fast-kernels.coax --release > "$out/olmicro-fast-kernels.metal"
"$coax" cuda psionic/lib/device/olmicro-kernels.coax --release > "$out/olmicro-kernels.cu"
"$coax" cuda psionic/lib/device/olmicro-fast-kernels.coax --release > "$out/olmicro-fast-kernels.cu"
echo "coax_emit: project.metal=$(wc -l < "$out/project.metal" | tr -d ' ') layer.metal=$(wc -l < "$out/layer.metal" | tr -d ' ') olmicro-kernels.metal=$(wc -l < "$out/olmicro-kernels.metal" | tr -d ' ') olmicro-fast-kernels.metal=$(wc -l < "$out/olmicro-fast-kernels.metal" | tr -d ' ') olmicro-fast-kernels.cu=$(wc -l < "$out/olmicro-fast-kernels.cu" | tr -d ' ')"

if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "SKIP: Metal execution requires macOS"
    exit 0
fi
if [[ ! -f "$model_dir/model.safetensors" ]]; then
    echo "SKIP: weights not found at $model_dir/model.safetensors"
    exit 0
fi

# 2. Emit Coax C library sources + headers for the exact same kernels + sidecar admission gate.
"$coax" c psionic/lib/device/project.coax --library --release --header "$out/project.h" > "$out/project.c"
"$coax" c psionic/lib/device/layer.coax --library --release --header "$out/layer.h" > "$out/layer.c"
"$coax" c psionic/lib/device/olmicro-kernels.coax --library --release --header "$out/olmicro-kernels.h" > "$out/olmicro-kernels.c"
"$coax" c psionic/lib/device/olmicro-fast-kernels.coax --library --release --header "$out/olmicro-fast-kernels.h" > "$out/olmicro-fast-kernels.c"
"$coax" c psionic/lib/olmicro-sidecar.coax --library --release --header "$out/olmicro-sidecar.h" > "$out/olmicro-sidecar.c"

# 3. Compile Metal host + Coax C kernels + Olmicro Metal parity driver.
cflags=(-std=c11 -O2 -ffp-contract=off -fno-fast-math -Wall -Wextra -Werror -Wno-unknown-pragmas -Wno-unused-function -Wno-unused-parameter)
"$cc" -fobjc-arc -mmacosx-version-min=14.0 -O2 -Ipsionic/platform -c psionic/platform/metal-host.m -o "$out/metal-host.o"
"$cc" "${cflags[@]}" -I"$out" -c "$out/project.c" -o "$out/project.o"
"$cc" "${cflags[@]}" -I"$out" -c "$out/layer.c" -o "$out/layer.o"
"$cc" "${cflags[@]}" -I"$out" -c "$out/olmicro-kernels.c" -o "$out/olmicro-kernels.o"
"$cc" "${cflags[@]}" -I"$out" -c "$out/olmicro-fast-kernels.c" -o "$out/olmicro-fast-kernels.o"
"$cc" "${cflags[@]}" -I"$out" -c "$out/olmicro-sidecar.c" -o "$out/olmicro-sidecar.o"
"$cc" "${cflags[@]}" -I"$out" -Ipsionic/platform -c psionic/platform/olmicro-metal.c -o "$out/olmicro-metal.o"
"$cc" -O2 "$out/metal-host.o" "$out/project.o" "$out/layer.o" "$out/olmicro-kernels.o" "$out/olmicro-fast-kernels.o" "$out/olmicro-sidecar.o" "$out/olmicro-metal.o" \
    -framework Metal -framework Foundation -lm -o "$out/olmicro-metal"

# 4. Run real 275M-base (default: "Paris is the capital of" [60704 374 279 6864 315] + 16 greedy tokens).
if [[ $# -ge 2 ]]; then
    run_args=("$@")
else
    run_args=(16 60704 374 279 6864 315)
fi
"$out/olmicro-metal" "$model_dir" "$out" "${run_args[@]}" | tee "$out/run.log"

# 5. Decode generated token IDs using pure-stdlib Python reading the pinned tokenizer.json.
if [[ -f "$model_dir/tokenizer.json" ]]; then
    python3 - "$model_dir/tokenizer.json" "$out/run.log" "${run_args[@]:1}" <<'PY'
import json, sys

tok_path, log_path = sys.argv[1], sys.argv[2]
prompt_ids = [int(x) for x in sys.argv[3:]]
with open(tok_path, "r", encoding="utf-8") as f:
    tj = json.load(f)
id_to_tok = {v: k for k, v in tj["model"]["vocab"].items()}
for at in tj.get("added_tokens", []):
    id_to_tok[at["id"]] = at["content"]

# GPT-2 byte-level unicode decoder map (standard HuggingFace ByteLevel).
bs = list(range(ord("!"), ord("~") + 1)) + list(range(ord("¡"), ord("¬") + 1)) + list(range(ord("®"), ord("ÿ") + 1))
cs = bs[:]
n = 0
for b in range(256):
    if b not in bs:
        bs.append(b)
        cs.append(256 + n)
        n += 1
u2b = {chr(c): b for b, c in zip(bs, cs)}

def decode(ids):
    raw = bytearray()
    for i in ids:
        t = id_to_tok.get(i, "")
        for ch in t:
            if ch in u2b:
                raw.append(u2b[ch])
            else:
                raw.extend(ch.encode("utf-8"))
    return raw.decode("utf-8", errors="replace")

gen_ids = []
with open(log_path, "r", encoding="utf-8") as f:
    for line in f:
        if line.startswith("generated_ids:"):
            gen_ids = [int(x) for x in line.split()[1:]]
print("decoded_prompt:", repr(decode(prompt_ids)))
print("decoded_continuation:", repr(decode(gen_ids)))
PY
fi
