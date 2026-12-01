#!/usr/bin/env bash
# Firm reason: 5 (thin wrapper around coax cuda, a C compiler, and optional nvcc --ptx bundle packing; holds no runtime logic)
# Builds the native Psionic CUDA runtime for Inkling 2 Mini on Linux, or
# cross-compiles it for Windows:
#   - inkling-kernels-cuda.cu   (emitted from psionic/lib/inkling/kernels-cuda.coax via coax cuda)
#   - inkling-kernels-cuda.ptxb (optional: when PTX_BUNDLE=1 or PTX_BUNDLE=only, multi-arch PTX bundle via nvcc --ptx)
#   - psionic-inkling-serve     (local HTTP /v1/chat/completions & /v1/responses server on CUDA)
#   - psionic-inkling-cli       (standalone CLI runner on CUDA)
# The default build needs no CUDA toolkit: the driver and NVRTC are opened at run time.
# With PTX_BUNDLE=1, nvcc precompiles multi-arch PTX so consumer NVIDIA drivers run with zero NVRTC.
# Usage: psionic/platform/inkling-cuda-build.sh [OUT_DIR]
#        PTX_BUNDLE=1 psionic/platform/inkling-cuda-build.sh [OUT_DIR]
#        PTX_BUNDLE=only psionic/platform/inkling-cuda-build.sh [OUT_DIR]
#        TARGET=windows CC=x86_64-w64-mingw32-gcc psionic/platform/inkling-cuda-build.sh [OUT_DIR]
# Env:   PTX_ARCHES="75 80 89 90 100 120" (filtered to virtual arches supported by host nvcc)
#        NVCC=/path/to/nvcc
#        LDFLAGS is passed to the link, for a toolchain whose libraries are not on its default path.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
coax="${COAX:-}"
if [[ -z "$coax" ]]; then
  prov="$repo/coax/provenance.sh"
  verify_coax_dir() {
    local dir="$1"
    [[ -x "$dir/coax" && -x "$dir/provenance-check" && -f "$dir/provenance.record" ]] || return 1
    "$prov" verify "$repo" "$dir/coax" "$dir/provenance-check" "$dir/provenance.record" >/dev/null 2>&1
  }
  if [[ -x "$prov" ]]; then
    if verify_coax_dir "$repo/coax/bin"; then
      coax="$repo/coax/bin/coax"
    else
      fp="$("$prov" fingerprint "$repo" 2>/dev/null || true)"
      cache_dir="${COAX_RELEASE_CACHE:-$HOME/.cache/coax-release}/$fp"
      if [[ -n "$fp" ]] && verify_coax_dir "$cache_dir"; then
        coax="$cache_dir/coax"
      else
        main_wt="$(git -C "$repo" worktree list --porcelain 2>/dev/null | awk '/^worktree /{print substr($0, 10); exit}')"
        if [[ -n "$main_wt" ]] && verify_coax_dir "$main_wt/coax/bin"; then
          coax="$main_wt/coax/bin/coax"
        elif [[ -x "$repo/coax/build.sh" ]]; then
          "$repo/coax/build.sh"
          coax="$repo/coax/bin/coax"
        fi
      fi
    fi
  elif [[ -x "$repo/coax/bin/coax" ]]; then
    coax="$repo/coax/bin/coax"
  fi
fi
[[ -x "$coax" ]] || { echo "inkling-cuda-build.sh: coax not found at ${coax:-$repo/coax/bin/coax} (run coax/build.sh or set COAX)" >&2; exit 1; }
target="${TARGET:-linux}"
ptx_bundle="${PTX_BUNDLE:-0}"
out="${1:-$repo/psionic/build}"
mkdir -p "$out/obj"

"$coax" cuda "$repo/psionic/lib/inkling/kernels-cuda.coax" --release > "$out/inkling-kernels-cuda.cu"

build_ptx_bundle() {
  local cu_in="$1"
  local bundle_out="$2"
  local nvcc_bin="${NVCC:-}"
  if [ -z "$nvcc_bin" ]; then
    if command -v nvcc >/dev/null 2>&1; then
      nvcc_bin="$(command -v nvcc)"
    elif [ -n "${CUDA_TOOLKIT_PATH:-}" ] && [ -x "${CUDA_TOOLKIT_PATH}/bin/nvcc" ]; then
      nvcc_bin="${CUDA_TOOLKIT_PATH}/bin/nvcc"
    elif [ -n "${CUDA_HOME:-}" ] && [ -x "${CUDA_HOME}/bin/nvcc" ]; then
      nvcc_bin="${CUDA_HOME}/bin/nvcc"
    elif [ -x "/usr/local/cuda/bin/nvcc" ]; then
      nvcc_bin="/usr/local/cuda/bin/nvcc"
    elif [ -x "$HOME/cuda-13.2/bin/nvcc" ]; then
      nvcc_bin="$HOME/cuda-13.2/bin/nvcc"
    fi
  fi
  if [ -z "$nvcc_bin" ] || [ ! -x "$nvcc_bin" ]; then
    echo "inkling-cuda-build.sh: PTX_BUNDLE=${ptx_bundle} requires nvcc (set NVCC or CUDA_HOME)" >&2
    exit 1
  fi
  # Resolve symlinks (e.g. NixOS /run/current-system/sw/bin/nvcc) so nvcc finds ../nvvm/bin/cicc and ../include.
  if command -v readlink >/dev/null 2>&1; then
    local resolved
    resolved="$(readlink -f "$nvcc_bin" 2>/dev/null || true)"
    [ -n "$resolved" ] && [ -x "$resolved" ] && nvcc_bin="$resolved"
  fi

  local nvcc_flags=(--ptx --fmad=false --prec-div=true --prec-sqrt=true --ftz=false --std=c++17)
  local nvcc_root
  nvcc_root="$(cd "$(dirname "$nvcc_bin")/.." && pwd)"
  if [ ! -f "$nvcc_root/include/cuda_runtime.h" ] && [ -n "${CUDA_TOOLKIT_PATH:-}" ] && [ -f "${CUDA_TOOLKIT_PATH}/include/cuda_runtime.h" ]; then
    nvcc_flags+=(-I"${CUDA_TOOLKIT_PATH}/include")
  fi

  # Adapt Coax's standalone NVRTC CUDA source for nvcc:
  # 1) Replace the standalone stdint typedef/macro preamble with #include <stdint.h>
  #    (nvcc pre-includes cuda_runtime.h -> <stdint.h>, where int64_t is long on LP64).
  # 2) Guard sm_80+ Tensor Core bf16 MMA inline PTX with __CUDA_ARCH__ >= 800 so
  #    compute_75 (Turing fallback, where inkling-cuda.c sets no_mma=1) assembles cleanly.
  local nvcc_src="$out/obj/inkling-kernels-nvcc.cu"
  python3 - "$cu_in" "$nvcc_src" << 'PY'
import sys
src_path, dst_path = sys.argv[1], sys.argv[2]
with open(src_path, "r", encoding="utf-8") as f:
    lines = f.readlines()
out = ["#include <stdint.h>\n"]
for ln in lines:
    if (ln.startswith("typedef signed char int8_t;")
        or ln.startswith("typedef unsigned char uint8_t;")
        or ln.startswith("#define INT64_")
        or ln.startswith("#define UINT64_")):
        continue
    if "mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32" in ln:
        out.append("#if defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 800\n")
        out.append(ln)
        out.append("#else\n__trap();\n#endif\n")
    else:
        out.append(ln)
with open(dst_path, "w", encoding="utf-8") as f:
    f.writelines(out)
PY

  local supported_list=""
  supported_list="$("$nvcc_bin" --list-gpu-arch 2>/dev/null || true)"
  local requested="${PTX_ARCHES:-75 80 89 90 100 120}"
  local arches=()
  local probe_cu="$out/obj/arch-probe.cu"
  printf '__global__ void oa_probe(void) {}\n' > "$probe_cu"
  for sm in $requested; do
    if [ -n "$supported_list" ]; then
      if printf '%s\n' "$supported_list" | grep -qx "compute_${sm}"; then
        arches+=("$sm")
      fi
    else
      if "$nvcc_bin" --ptx -arch="compute_${sm}" "$probe_cu" -o "$out/obj/arch-probe.ptx" >/dev/null 2>&1; then
        arches+=("$sm")
      fi
    fi
  done
  rm -f "$probe_cu" "$out/obj/arch-probe.ptx"
  if [ "${#arches[@]}" -eq 0 ]; then
    echo "inkling-cuda-build.sh: nvcc ($nvcc_bin) supports none of requested PTX_ARCHES ($requested)" >&2
    exit 1
  fi

  local pids=()
  local ptx_args=()
  for sm in "${arches[@]}"; do
    local ptx_file="$out/obj/inkling-kernels-sm${sm}.ptx"
    "$nvcc_bin" "${nvcc_flags[@]}" -arch="compute_${sm}" "$nvcc_src" -o "$ptx_file" &
    pids+=($!)
    ptx_args+=("${sm}:${ptx_file}")
  done
  local failed=0
  for p in "${pids[@]}"; do
    if ! wait "$p"; then failed=1; fi
  done
  if [ "$failed" -ne 0 ]; then
    echo "inkling-cuda-build.sh: nvcc --ptx compilation failed" >&2
    exit 1
  fi

  # Pack little-endian PSPTX1 v1 multi-arch bundle (see psionic/platform/cuda-host.h).
  python3 - "$bundle_out" "${ptx_args[@]}" << 'PY'
import hashlib, os, struct, sys

out_path = sys.argv[1]
items = []
for spec in sys.argv[2:]:
    sm_str, ptx_path = spec.split(":", 1)
    sm = int(sm_str)
    with open(ptx_path, "rb") as f:
        data = f.read().rstrip(b"\x00")
    if not data:
        raise SystemExit(f"empty PTX image for sm_{sm}: {ptx_path}")
    items.append((sm, data, hashlib.sha256(data).digest()))
items.sort(key=lambda x: x[0])

header_size = 16
entry_size = 56
offset = header_size + len(items) * entry_size
offset = (offset + 7) & ~7

table = bytearray()
payloads = bytearray()
cur = offset
for sm, data, digest in items:
    pad = ((cur + 7) & ~7) - cur
    if pad:
        payloads.extend(b"\x00" * pad)
        cur += pad
    table.extend(struct.pack("<IIQQ32s", sm, 0, cur, len(data), digest))
    payloads.extend(data)
    payloads.append(0)  # mandatory NUL terminator for cuModuleLoadDataEx()
    cur += len(data) + 1

head_pad = offset - (header_size + len(table))
tmp_path = out_path + f".tmp.{os.getpid()}"
with open(tmp_path, "wb") as f:
    f.write(struct.pack("<6sHII", b"PSPTX1", 1, len(items), 0))
    f.write(table)
    if head_pad:
        f.write(b"\x00" * head_pad)
    f.write(payloads)
os.replace(tmp_path, out_path)

arch_summary = ", ".join(f"sm_{sm}({len(d) // 1024}KB)" for sm, d, _ in items)
total_bytes = os.path.getsize(out_path)
print(f"packed {out_path} ({total_bytes} bytes, {len(items)} arches: {arch_summary})")
PY
}

if [ "$ptx_bundle" = "only" ]; then
  build_ptx_bundle "$out/inkling-kernels-cuda.cu" "$out/inkling-kernels-cuda.ptxb"
  echo "built $out/inkling-kernels-cuda.ptxb and $out/inkling-kernels-cuda.cu"
  exit 0
fi

"$coax" c "$repo/psionic/lib/inkling/json-schema.coax" --release --library --header "$out/obj/json-schema.h" > "$out/obj/json-schema.c"

cflags=(-std=c11 -O2 -ffp-contract=off -fno-fast-math -Wall -Wextra -I"$here" -I"$out/obj")
if [ "$target" = windows ]; then
  cc="${CC:-x86_64-w64-mingw32-gcc}"
  exe=.exe
  # The UTF-8 code page manifest, so paths outside the system code page work.
  windres="${WINDRES:-${cc%gcc}windres}"
  (cd "$here" && "$windres" -O coff inkling-utf8.rc -o "$out/obj/inkling-utf8.res")
  libs=("$out/obj/inkling-utf8.res" -lws2_32 -lm)
else
  cc="${CC:-cc}"
  exe=
  cflags+=(-D_POSIX_C_SOURCE=200809L)
  libs=(-ldl -lpthread -lm)
fi

"$cc" -std=c11 -O2 -Wno-unused-function -Wno-unused-variable -c "$out/obj/json-schema.c" -o "$out/obj/json-schema.o"
for unit in cuda-host inkling-gguf inkling-cuda inkling-serve inkling-cli; do
  "$cc" "${cflags[@]}" -c "$here/$unit.c" -o "$out/obj/$unit.o"
done

"$cc" "$out/obj/cuda-host.o" "$out/obj/inkling-gguf.o" "$out/obj/inkling-cuda.o" "$out/obj/json-schema.o" "$out/obj/inkling-serve.o" \
  ${LDFLAGS:-} "${libs[@]}" -o "$out/psionic-inkling-serve$exe"
"$cc" "$out/obj/cuda-host.o" "$out/obj/inkling-gguf.o" "$out/obj/inkling-cuda.o" "$out/obj/inkling-cli.o" \
  ${LDFLAGS:-} "${libs[@]}" -o "$out/psionic-inkling-cli$exe"

if [ "$ptx_bundle" != "0" ]; then
  build_ptx_bundle "$out/inkling-kernels-cuda.cu" "$out/inkling-kernels-cuda.ptxb"
  echo "built $out/psionic-inkling-serve$exe, $out/psionic-inkling-cli$exe, $out/inkling-kernels-cuda.ptxb, and $out/inkling-kernels-cuda.cu"
else
  echo "built $out/psionic-inkling-serve$exe, $out/psionic-inkling-cli$exe, and $out/inkling-kernels-cuda.cu"
fi
