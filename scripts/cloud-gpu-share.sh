#!/usr/bin/env sh
# One-Command Signed Cloud GPU Bootstrapper (`docs/agent-q/CLOUD_GPU_TUNNEL_SPEC.md` §6, #14413 Wave C3).
#
# Runs on ANY rented or ephemeral Linux CUDA GPU VM (GCP Spot RTX PRO 6000, RunPod, Lambda, Vast.ai)
# with ZERO Tailscale account, ZERO SSH keys, and ZERO inbound firewall ports:
#   curl -fsSL https://tunnel.openagents.com/gpu | sh -s -- --model qwen4-35b-a3b-q4km --zdr --ttl 4h
#
# Supply-chain boundary (stronger than OpenTunnel's same-origin checksums):
#   When downloading binaries from a release feed (`--manifest-url`), verifies the manifest
#   against an offline pinned hybrid Ed25519 + ML-DSA-65 release public key (`--release-pubkey` /
#   `--release-mldsa65-key`, or `OA_RELEASE_PUBKEY_HEX` / `OA_RELEASE_MLDSA65_KEY`) via
#   `openagents-host release-verify --require-hybrid` before executing anything.
set -eu

RELAY_URL="${OA_TUNNEL_RELAY_URL:-https://tunnel.openagents.com}"
MODEL_VARIANT="qwen4-35b-a3b-q4km"
UPSTREAM_PORT="8093"
TTL_SECONDS="14400"
CLAIM_TIMEOUT="300"
IDLE_TIMEOUT="1800"
ZDR_FLAG="--zdr"
LABEL="$(hostname 2>/dev/null || echo cloud-gpu)"
RELEASE_MANIFEST_URL="${OA_RELEASE_MANIFEST_URL:-}"
RELEASE_PUBKEY_HEX="${OA_RELEASE_PUBKEY_HEX:-}"
RELEASE_MLDSA65_KEY="${OA_RELEASE_MLDSA65_KEY:-}"
RELEASE_KEY_ID="${OA_RELEASE_KEY_ID:-openagents-desktop-2026-v1}"
ALLOW_LEGACY_V1="0"
HOST_BIN="${OPENAGENTS_HOST_BIN:-}"
PSIONIC_SERVE_BIN="${PSIONIC_QWEN4_SERVE_BIN:-}"
MODEL_PATH="${OA_QWEN4_MODEL_PATH:-}"
DRY_RUN="0"

parse_duration_seconds() {
  raw="$1"
  case "$raw" in
    *h) echo $(( ${raw%h} * 3600 )) ;;
    *m) echo $(( ${raw%m} * 60 )) ;;
    *s) echo $(( ${raw%s} )) ;;
    *)  echo "$raw" ;;
  esac
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --relay)          RELAY_URL="$2"; shift 2 ;;
    --model)          MODEL_VARIANT="$2"; shift 2 ;;
    --model-path)     MODEL_PATH="$2"; shift 2 ;;
    --upstream-port)  UPSTREAM_PORT="$2"; shift 2 ;;
    --ttl)            TTL_SECONDS="$(parse_duration_seconds "$2")"; shift 2 ;;
    --claim-timeout)  CLAIM_TIMEOUT="$(parse_duration_seconds "$2")"; shift 2 ;;
    --idle-timeout)   IDLE_TIMEOUT="$(parse_duration_seconds "$2")"; shift 2 ;;
    --label)          LABEL="$2"; shift 2 ;;
    --zdr)            ZDR_FLAG="--zdr"; shift ;;
    --no-zdr)         ZDR_FLAG="--no-zdr"; shift ;;
    --manifest-url)   RELEASE_MANIFEST_URL="$2"; shift 2 ;;
    --release-pubkey) RELEASE_PUBKEY_HEX="$2"; shift 2 ;;
    --release-mldsa65-key) RELEASE_MLDSA65_KEY="$2"; shift 2 ;;
    --release-key-id) RELEASE_KEY_ID="$2"; shift 2 ;;
    --allow-legacy-v1) ALLOW_LEGACY_V1="1"; shift ;;
    --host-bin)       HOST_BIN="$2"; shift 2 ;;
    --dry-run)        DRY_RUN="1"; shift ;;
    -h|--help)
      cat <<'EOF'
Usage: cloud-gpu-share.sh [options]
  --relay URL              Stateless E2EE rendezvous relay origin (default: https://tunnel.openagents.com)
  --model VARIANT          Model variant label (default: qwen4-35b-a3b-q4km)
  --model-path FILE        Path to local GGUF weights (when starting loopback psionic-qwen4-serve)
  --upstream-port PORT     Loopback psionic-qwen4-serve port (default: 8093)
  --zdr | --no-zdr         Zero-Data-Retention RAM-only mode (default: --zdr)
  --ttl DURATION           Maximum tunnel lifetime, e.g. 4h or 14400 (default: 4h)
  --claim-timeout DUR      Phase-1 one-shot claim window (default: 5m)
  --idle-timeout DUR       Idle auto-revoke timeout (default: 30m)
  --label NAME             Display label shown in Agent Q (default: hostname)
  --manifest-url URL       Signed release manifest URL (verified against pinned offline hybrid pubkey)
  --release-pubkey HEX     Offline pinned release signing Ed25519 public key (64-hex)
  --release-mldsa65-key K  Offline pinned release signing ML-DSA-65 public key (base64 or hex)
  --allow-legacy-v1        Allow classical Ed25519-only v1 manifest when no ML-DSA-65 key is supplied
  --dry-run                Probe GPU, check binaries, and print resolved launch plan without starting
EOF
      exit 0
      ;;
    *) echo "[openagents-gpu] unknown argument: $1" >&2; exit 2 ;;
  esac
done

# 1. Auto-detect NVIDIA GPU architecture (sm_89..sm_120) and VRAM
GPU_NAME="Unknown GPU"
GPU_VRAM_MIB="0"
GPU_CC="unknown"
if command -v nvidia-smi >/dev/null 2>&1; then
  GPU_LINE="$(nvidia-smi --query-gpu=name,memory.total,compute_cap --format=csv,noheader,nounits 2>/dev/null | head -n 1 || true)"
  if [ -n "$GPU_LINE" ]; then
    GPU_NAME="$(printf '%s' "$GPU_LINE" | awk -F',' '{gsub(/^[ \t]+|[ \t]+$/, "", $1); print $1}')"
    GPU_VRAM_MIB="$(printf '%s' "$GPU_LINE" | awk -F',' '{gsub(/^[ \t]+|[ \t]+$/, "", $2); print $2}')"
    GPU_CC="$(printf '%s' "$GPU_LINE" | awk -F',' '{gsub(/^[ \t]+|[ \t]+$/, "", $3); gsub(/\./, "", $3); print "sm_" $3}')"
  fi
fi

echo "[openagents-gpu] GPU: ${GPU_NAME} (${GPU_VRAM_MIB} MiB · ${GPU_CC})"
echo "[openagents-gpu] Relay: ${RELAY_URL} · Mode: ${ZDR_FLAG} · TTL: ${TTL_SECONDS}s · Claim Window: ${CLAIM_TIMEOUT}s"

# 2. Resolve openagents-host binary
if [ -z "$HOST_BIN" ]; then
  if command -v openagents-host >/dev/null 2>&1; then
    HOST_BIN="$(command -v openagents-host)"
  elif [ -x "$HOME/.openagents/bin/openagents-host" ]; then
    HOST_BIN="$HOME/.openagents/bin/openagents-host"
  elif [ -x "./apps/daemon/openagents-host" ]; then
    HOST_BIN="./apps/daemon/openagents-host"
  fi
fi

# 3. Offline pinned signature verification if release manifest + pubkey are supplied
if [ -n "$RELEASE_MANIFEST_URL" ]; then
  if [ -z "$RELEASE_PUBKEY_HEX" ]; then
    echo "[openagents-gpu] ERROR: --manifest-url requires an offline pinned --release-pubkey (never trust same-origin checksums alone)" >&2
    exit 1
  fi
  if [ -z "$RELEASE_MLDSA65_KEY" ] && [ "$ALLOW_LEGACY_V1" != "1" ]; then
    echo "[openagents-gpu] ERROR: --manifest-url requires an offline pinned --release-mldsa65-key (hybrid Ed25519 + ML-DSA-65) or explicit --allow-legacy-v1" >&2
    exit 1
  fi
  if [ -z "$HOST_BIN" ]; then
    echo "[openagents-gpu] ERROR: openagents-host binary required to execute release-verify against pinned pubkey" >&2
    exit 1
  fi
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT INT TERM
  MANIFEST_FILE="$TMP_DIR/release-manifest.json"
  if [ "$DRY_RUN" = "1" ]; then
    echo "[openagents-gpu] [dry-run] would fetch & verify $RELEASE_MANIFEST_URL against key $RELEASE_KEY_ID (ed25519=${RELEASE_PUBKEY_HEX}, hybrid=$(if [ -n "$RELEASE_MLDSA65_KEY" ]; then echo yes; else echo legacy-v1; fi))"
  else
    curl -fsSL "$RELEASE_MANIFEST_URL" -o "$MANIFEST_FILE"
    if [ -n "$RELEASE_MLDSA65_KEY" ]; then
      "$HOST_BIN" release-verify --manifest "$MANIFEST_FILE" --key-id "$RELEASE_KEY_ID" --key-hex "$RELEASE_PUBKEY_HEX" --mldsa65-key "$RELEASE_MLDSA65_KEY" --require-hybrid
      echo "[openagents-gpu] Offline hybrid Ed25519 + ML-DSA-65 release manifest signature verified."
    else
      "$HOST_BIN" release-verify --manifest "$MANIFEST_FILE" --key-id "$RELEASE_KEY_ID" --key-hex "$RELEASE_PUBKEY_HEX"
      echo "[openagents-gpu] Offline legacy Ed25519 release manifest signature verified (--allow-legacy-v1)."
    fi
  fi
fi

if [ "$DRY_RUN" = "1" ]; then
  echo "[openagents-gpu] [dry-run] resolved host_bin=${HOST_BIN:-<missing>} upstream=127.0.0.1:${UPSTREAM_PORT} model=${MODEL_VARIANT}"
  exit 0
fi

if [ -z "$HOST_BIN" ]; then
  echo "[openagents-gpu] ERROR: openagents-host not found on PATH or ~/.openagents/bin/openagents-host" >&2
  exit 1
fi

SERVE_PID=""
cleanup() {
  if [ -n "$SERVE_PID" ]; then
    kill -TERM "$SERVE_PID" 2>/dev/null || true
    wait "$SERVE_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

# 4. Ensure loopback psionic-qwen4-serve is running on 127.0.0.1:<UPSTREAM_PORT> (never 0.0.0.0!)
if ! curl -fsS "http://127.0.0.1:${UPSTREAM_PORT}/health" >/dev/null 2>&1; then
  if [ -z "$PSIONIC_SERVE_BIN" ] && command -v psionic-qwen4-serve >/dev/null 2>&1; then
    PSIONIC_SERVE_BIN="$(command -v psionic-qwen4-serve)"
  fi
  if [ -n "$PSIONIC_SERVE_BIN" ] && [ -n "$MODEL_PATH" ] && [ -f "$MODEL_PATH" ]; then
    echo "[openagents-gpu] Starting loopback psionic-qwen4-serve on 127.0.0.1:${UPSTREAM_PORT} (${ZDR_FLAG})..."
    if [ "$ZDR_FLAG" = "--zdr" ]; then
      "$PSIONIC_SERVE_BIN" --host 127.0.0.1 --port "$UPSTREAM_PORT" --model "$MODEL_PATH" --zdr >/tmp/oa-qwen4-serve.log 2>&1 &
    else
      "$PSIONIC_SERVE_BIN" --host 127.0.0.1 --port "$UPSTREAM_PORT" --model "$MODEL_PATH" >/tmp/oa-qwen4-serve.log 2>&1 &
    fi
    SERVE_PID="$!"
    waited=0
    while [ "$waited" -lt 120 ]; do
      if curl -fsS "http://127.0.0.1:${UPSTREAM_PORT}/health" >/dev/null 2>&1; then
        break
      fi
      sleep 1
      waited=$((waited + 1))
    done
  else
    echo "[openagents-gpu] WARNING: 127.0.0.1:${UPSTREAM_PORT}/health not reachable yet (start psionic-qwen4-serve on loopback or pass --model-path)." >&2
  fi
fi

# 5. Launch ephemeral 2-phase Claim-and-Pin E2EE tunnel & print /infer connect snippet
echo "[openagents-gpu] Opening ephemeral E2EE tunnel to ${RELAY_URL} (Ctrl+C revokes immediately)..."
"$HOST_BIN" infer share --ephemeral \
  --require-pqc \
  --relay "$RELAY_URL" \
  --upstream-port "$UPSTREAM_PORT" \
  --claim-timeout "$CLAIM_TIMEOUT" \
  --idle-timeout "$IDLE_TIMEOUT" \
  --ttl "$TTL_SECONDS" \
  --label "$LABEL" \
  "$ZDR_FLAG" | while IFS= read -r line; do
    case "$line" in
      INVITE=oat1_*)
        inv="${line#INVITE=}"
        echo ""
        echo "  Paste into Agent Q on your Mac (single-use, burned on first claim):"
        echo "    /infer connect ${inv}"
        echo ""
        echo "  Press Ctrl+C at any time to close the tunnel and revoke access permanently."
        ;;
      *)
        printf '%s\n' "$line"
        ;;
    esac
  done
