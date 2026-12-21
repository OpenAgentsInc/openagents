#!/usr/bin/env bash
# OpenAgents PQ4A Day-1 Swarm Seeder (PirateFace + NostrFace BEP 52 unified 6-tracker mesh)
#
# Verifies and seeds all pinned PQ4A first-run artifacts:
#   - Qwen4-35B-A3B Q4_K_M (3 shards, 32.9 GB)
#   - Qwen4-35B-A3B UD-IQ2_XS (2 shards, 24.5 GB)
#   - PQ4A v35_L11_24 Surgical LoRA (86.3 MiB)
#   - OpenAgents/psionic-qwen4-dflash2 PQ4A-distilled DFlash2 B=8 drafter (754 MiB)
#
# Usage:
#   scripts/seed-pq4a-swarm.sh [--models-dir DIR] [--port PORT] [--max-upload-mbps N] [--publish-nostrface]
set -euo pipefail

MODELS_DIR="${OA_MODELS_DIR:-$HOME/.openagents/models}"
QWEN4_DIR="$MODELS_DIR/qwen4-35b-a3b"
SWARM_BIN="${OPENAGENTS_SWARM_BIN:-$HOME/.openagents/bin/openagents-swarm}"
PORT="${OPENAGENTS_SWARM_PORT:-6881}"
MAX_UPLOAD_MBPS="${OPENAGENTS_SWARM_MAX_UPLOAD_MBPS:-0}"
PUBLISH_NOSTRFACE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --models-dir) MODELS_DIR="$2"; QWEN4_DIR="$MODELS_DIR/qwen4-35b-a3b"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --max-upload-mbps) MAX_UPLOAD_MBPS="$2"; shift 2 ;;
    --publish-nostrface) PUBLISH_NOSTRFACE=1; shift ;;
    -h|--help)
      sed -n '2,15p' "$0"
      exit 0
      ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [[ ! -x "$SWARM_BIN" ]]; then
  REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
  if [[ -x "$REPO_ROOT/runtime/local/build/openagents-swarm" ]]; then
    SWARM_BIN="$REPO_ROOT/runtime/local/build/openagents-swarm"
  else
    echo "Building native openagents-swarm binary..."
    bash "$REPO_ROOT/runtime/local/swarm-build.sh" "$REPO_ROOT/runtime/local/build"
    SWARM_BIN="$REPO_ROOT/runtime/local/build/openagents-swarm"
  fi
fi

mkdir -p "$QWEN4_DIR/psionic-surgical-lora" "$QWEN4_DIR/dflash2"

# Pinned PQ4A first-run artifacts (must match packages/agent/src/sidecars/catalog.ts)
ensure_artifact() {
  local rel="$1"
  local url="$2"
  local expected_bytes="$3"
  local sha="$4"
  local root="$5"
  local btmh="$6"
  local btih="$7"
  local target="$QWEN4_DIR/$rel"
  if [[ -f "$target" ]]; then
    local sz
    sz="$(wc -c < "$target" | tr -d ' ')"
    if [[ "$sz" == "$expected_bytes" ]]; then
      echo "[ok] $rel ($expected_bytes B)"
      return 0
    fi
  fi
  echo "[fetch] $rel ($expected_bytes B) via PirateFace + NostrFace swarm + HF Range..."
  "$SWARM_BIN" fetch \
    --url "$url" \
    --out "$target.part" \
    --final \
    --expected-bytes "$expected_bytes" \
    --sha256 "$sha" \
    --pieces-root "$root" \
    --btmh "$btmh" \
    --repo-btih "$btih" \
    --json-progress
}

ensure_artifact \
  "Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf" \
  "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf" \
  10948032 \
  "3541f3a49fa532033534566924d059f408365636fb0bb7e43743e3a1868e972c" \
  "2a517db904b11652b67ba537fc52e72e7af3f7e2fbdfe3f7bdd802c1ec9daa4e" \
  "9e498f35fe28ed3c7219a173e9af73e497df36beab706a1515c4507808ed2623" \
  "c971f0010f2e8eacb5f57a3832482a0748fd3cb4"

ensure_artifact \
  "Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf" \
  "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf" \
  27989660224 \
  "5adee87dac6970b651dae0221d822f8ffbe99f3dbd49b9f654c750ae091a0634" \
  "ec309574315288678d12ad8b4bb9933a9ee20c2d94826324b6c3731524d17595" \
  "29e507789f3e15b07dad244964aa0558327acb917670c3d842f5b671710b933d" \
  "c971f0010f2e8eacb5f57a3832482a0748fd3cb4"

ensure_artifact \
  "Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf" \
  "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf" \
  4897230240 \
  "70d8ede707bb6c36bdd91c3d728b76378e61a991177cdcc7b65bee70dde5f5e7" \
  "e1b87769005d0d59d76719a3febbd7f7d3d37c77b508ece0e71a75dd4539d2cf" \
  "1ce3fa8f05d45205672695a416b30fa4f50ab069608835863fcca196446847e3" \
  "c971f0010f2e8eacb5f57a3832482a0748fd3cb4"

ensure_artifact \
  "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf" \
  "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf" \
  12954108000 \
  "cce1a248ac223b741c02c8acb73d50686ce45b9fd2f6ee803a97900217272569" \
  "4ed7fffbcfad2109049cc95793d623f4616a538e3900d0d7421fc8d84ab7f3ac" \
  "a70bc8803d3c66faea0e7fded0aa36fb9efcfa61523eeecc06fb1ff6c026560a" \
  "235f158a6f230d3447e7b7563e952997c712fccb"

ensure_artifact \
  "Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf" \
  "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf" \
  11520258240 \
  "419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4" \
  "515358ea0b975c8e47799fd57e2ecf37415af42e80f3ce9062d6686d06b38636" \
  "ced5a8635efbe5bcd2ba252d532de685e0f531e767475975054aee7b3bccf0a2" \
  "235f158a6f230d3447e7b7563e952997c712fccb"

ensure_artifact \
  "psionic-surgical-lora/adapter_model.safetensors" \
  "https://huggingface.co/OpenAgents/psionic-qwen4-abliterated/resolve/c7a246f5b6205fe4f47983460d6179618128955c/adapter_model.safetensors" \
  90470232 \
  "8872c9f5cadfda57e4cd0f9740fbfe5371e10fde0d15f013c13bbf6444bb795a" \
  "f9438ac5f9e4eea7d331aa191facfc325d7239b9cd5bc75a2665753d299b75c9" \
  "aa3ca038aeedd2d8e40b02dd5f54305873e20e5337bd0e9802e4ae0b63b6f82e" \
  "e85a8f83597430e0506076ca35678d2302d04f1f"

ensure_artifact \
  "dflash2/model.safetensors" \
  "https://huggingface.co/OpenAgents/psionic-qwen4-dflash2/resolve/5113d9cd09a25fcc1bf06bccd7ae8dd45d329231/model.safetensors" \
  790326328 \
  "40dd3fc7aa8072e70ac5a47e1711b9690f22d0399b1a9040b0ec936b128e7e97" \
  "a663bc12d69a0331c1449c901ee033db5c8b696028d4e5c9a04a5b744e53c71f" \
  "62f427a800a5b4f8d2509eeed1a22ee5503a17fc5038ae25070c3ab97065968a" \
  "2556c71ab6e89512dfb354d88f6890b719998848"

if [[ "$PUBLISH_NOSTRFACE" == "1" ]]; then
  echo "[publish] Dual-publishing PQ4A LoRA + DFlash2 NIP-35 kind:2003 events..."
  "$SWARM_BIN" submit --repo "OpenAgents/psionic-qwen4-abliterated" "$QWEN4_DIR/psionic-surgical-lora" --publish-nostrface --json
  "$SWARM_BIN" submit --repo "OpenAgents/psionic-qwen4-dflash2" "$QWEN4_DIR/dflash2" --publish-nostrface --json
fi

echo "[seed] Starting unified PirateFace + NostrFace BEP 52 seeder on port $PORT..."
SEED_ARGS=("seed" "--port" "$PORT" "--json")
if [[ "$MAX_UPLOAD_MBPS" != "0" ]]; then
  SEED_ARGS+=("--max-upload-mbps" "$MAX_UPLOAD_MBPS")
fi
exec "$SWARM_BIN" "${SEED_ARGS[@]}" "$QWEN4_DIR"
