#!/usr/bin/env bash
# End-to-end verification and live streaming benchmark for a GCP Confidential GPU
# Psionic endpoint (checks TDX/SEV, NVIDIA CC ON/PRODUCTION/ready, loopback isolation,
# ConfigFS-TSM hardware quote, /health, and 3-turn streaming tok/s).
#
# Usage:
#   scripts/gcp-confidential-gpu/verify.sh --name oa-conf-h100-us-1 --zone us-central1-a
set -euo pipefail

PROJECT="${GCP_PROJECT:-openagentsgemini}"
INSTANCE_NAME=""
ZONE=""
ENGINE="qwen4" # qwen4 | inkling | inkling-dual | co-resident
MODEL_VARIANT=""
PORT="8093"
PORT_EXPLICIT="0"
INKLING_MINI_PORT="8094"
INKLING_BASE_PORT="8095"
DRY_RUN="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --name)              INSTANCE_NAME="$2"; shift 2 ;;
    --zone)              ZONE="$2"; shift 2 ;;
    --project)           PROJECT="$2"; shift 2 ;;
    --engine)            ENGINE="$2"; shift 2 ;;
    --model-variant)     MODEL_VARIANT="$2"; shift 2 ;;
    --port)              PORT="$2"; PORT_EXPLICIT="1"; shift 2 ;;
    --inkling-mini-port) INKLING_MINI_PORT="$2"; shift 2 ;;
    --inkling-base-port) INKLING_BASE_PORT="$2"; shift 2 ;;
    --dry-run)           DRY_RUN="1"; shift ;;
    -h|--help)
      echo "Usage: scripts/gcp-confidential-gpu/verify.sh --name NAME --zone ZONE [--project PROJECT] [--engine qwen4|inkling|inkling-dual|co-resident] [--model-variant inkling-mini|inkling-base|inkling-dual] [--port 8093] [--inkling-mini-port 8094] [--inkling-base-port 8095] [--dry-run]"
      exit 0
      ;;
    *) echo "Unknown flag: $1" >&2; exit 2 ;;
  esac
done

case "$ENGINE" in
  qwen4|inkling|inkling-dual|co-resident) ;;
  *) echo "ERROR: --engine must be qwen4, inkling, inkling-dual, or co-resident (got: $ENGINE)" >&2; exit 2 ;;
esac

if [[ -n "$MODEL_VARIANT" ]]; then
  case "$MODEL_VARIANT" in
    q4km-v15|q4km|iq2xs|inkling-mini|inkling-base|inkling-dual) ;;
    *) echo "ERROR: --model-variant must be q4km-v15, q4km, iq2xs, inkling-mini, inkling-base, or inkling-dual (got: $MODEL_VARIANT)" >&2; exit 2 ;;
  esac
fi

if [[ -z "$INSTANCE_NAME" || -z "$ZONE" ]]; then
  echo "ERROR: --name and --zone are required" >&2
  exit 2
fi

VERIFY_QWEN4="0"
VERIFY_INKLING_MINI="0"
VERIFY_INKLING_BASE="0"
case "$ENGINE" in
  qwen4)
    VERIFY_QWEN4="1"
    ;;
  inkling)
    if [[ "$MODEL_VARIANT" == "inkling-base" ]]; then
      VERIFY_INKLING_BASE="1"
      [[ "$PORT_EXPLICIT" == "1" ]] && INKLING_BASE_PORT="$PORT"
    else
      VERIFY_INKLING_MINI="1"
      [[ "$PORT_EXPLICIT" == "1" ]] && INKLING_MINI_PORT="$PORT"
    fi
    ;;
  inkling-dual)
    VERIFY_INKLING_MINI="1"
    VERIFY_INKLING_BASE="1"
    ;;
  co-resident)
    VERIFY_QWEN4="1"
    VERIFY_INKLING_MINI="1"
    ;;
esac

if [[ "$DRY_RUN" == "1" ]]; then
  echo "[verify] DRY-RUN instance=${INSTANCE_NAME} zone=${ZONE} project=${PROJECT} engine=${ENGINE}"
  [[ "$VERIFY_QWEN4" == "1" ]] && echo "  check: 127.0.0.1:${PORT} (/health + /v1/chat/completions qwen4-35b-a3b)"
  [[ "$VERIFY_INKLING_MINI" == "1" ]] && echo "  check: 127.0.0.1:${INKLING_MINI_PORT} (/health + /v1/chat/completions inkling-2-mini)"
  [[ "$VERIFY_INKLING_BASE" == "1" ]] && echo "  check: 127.0.0.1:${INKLING_BASE_PORT} (/health + /v1/completions inkling-2-mini-base)"
  exit 0
fi

echo "=== [1/3] GCE Scheduling & Confidential Metadata ==="
gcloud compute instances describe "$INSTANCE_NAME" \
  --project="$PROJECT" \
  --zone="$ZONE" \
  --format="yaml(name,zone,machineType,status,creationTimestamp,confidentialInstanceConfig,scheduling,guestAccelerators,networkInterfaces[0].accessConfigs[0].natIP)"

echo "=== [2/3] Guest TEE, NVIDIA CC, Loopback Socket & /health ==="
gcloud compute ssh "$INSTANCE_NAME" \
  --project="$PROJECT" \
  --zone="$ZONE" \
  --ssh-flag="-o StrictHostKeyChecking=no" \
  --command="
set -euo pipefail
echo '-- TEE --'
ls -l /dev/tdx_guest 2>/dev/null || sudo dmesg | grep -i -E 'tdx|sev|confidential' | head -n 5
if [ -s /mnt/nvme/attestation/tdx_quote.bin ]; then
  echo \"Quote: \$(cat /mnt/nvme/attestation/tdx_provider.txt) (\$(wc -c < /mnt/nvme/attestation/tdx_quote.bin) bytes)\"
elif [ -s /mnt/nvme/attestation/tee_quote.bin ]; then
  echo \"Quote: \$(cat /mnt/nvme/attestation/tee_provider.txt) (\$(wc -c < /mnt/nvme/attestation/tee_quote.bin) bytes)\"
fi
echo '-- NVIDIA CC --'
sudo nvidia-smi conf-compute -f
sudo nvidia-smi conf-compute -e
sudo nvidia-smi conf-compute -grs
nvidia-smi --query-gpu=name,driver_version,memory.used,memory.total,utilization.gpu --format=csv
echo '-- Sockets (must be 127.0.0.1 only) & /health --'
if [ '${VERIFY_QWEN4}' = '1' ]; then
  ss -tlnp | grep ':${PORT} '
  curl -fsS http://127.0.0.1:${PORT}/health; echo ''
fi
if [ '${VERIFY_INKLING_MINI}' = '1' ]; then
  ss -tlnp | grep ':${INKLING_MINI_PORT} '
  curl -fsS http://127.0.0.1:${INKLING_MINI_PORT}/health; echo ''
fi
if [ '${VERIFY_INKLING_BASE}' = '1' ]; then
  ss -tlnp | grep ':${INKLING_BASE_PORT} '
  curl -fsS http://127.0.0.1:${INKLING_BASE_PORT}/health; echo ''
fi

echo '=== [3/3] Live streaming & completions verification ==='
python3 - << 'PY'
import json, time, urllib.request

def run_chat_turn(port, model, prompt, max_tokens=200):
    body = json.dumps({
        'model': model,
        'messages': [{'role': 'user', 'content': prompt}],
        'max_tokens': max_tokens,
        'temperature': 0.0,
        'stream': True,
        'stream_options': {'include_usage': True}
    }).encode()
    req = urllib.request.Request(f'http://127.0.0.1:{port}/v1/chat/completions', data=body, headers={'Content-Type': 'application/json'})
    t0 = time.perf_counter()
    ttft = None
    chunks = 0
    usage = None
    with urllib.request.urlopen(req, timeout=90) as resp:
        for raw in resp:
            line = raw.decode('utf-8', errors='ignore').strip()
            if not line.startswith('data:'):
                continue
            payload = line[5:].strip()
            if not payload or payload == '[DONE]':
                continue
            d = json.loads(payload)
            if d.get('usage'):
                usage = d['usage']
            ch = (d.get('choices') or [{}])[0].get('delta') or {}
            tok = ch.get('content') or ch.get('reasoning_content') or ch.get('reasoning') or ''
            if tok:
                if ttft is None:
                    ttft = (time.perf_counter() - t0) * 1000.0
                chunks += 1
    dt = time.perf_counter() - t0
    comp_toks = (usage or {}).get('completion_tokens') or chunks
    assert comp_toks > 0, f'Zero completion tokens returned on port {port}!'
    decode_s = max(0.001, dt - (ttft or 0.0) / 1000.0)
    print(f'[chat:{model}:{port}] TTFT={ttft:.1f}ms total={dt*1000:.1f}ms comp_toks={comp_toks} decode_tps={comp_toks/decode_s:.1f} e2e_tps={comp_toks/dt:.1f}')

def run_base_completion(port, model, prompt, max_tokens=64):
    body = json.dumps({
        'model': model,
        'prompt': prompt,
        'max_tokens': max_tokens,
        'temperature': 0.0,
        'logprobs': 5,
        'stream': False
    }).encode()
    req = urllib.request.Request(f'http://127.0.0.1:{port}/v1/completions', data=body, headers={'Content-Type': 'application/json'})
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=90) as resp:
        d = json.loads(resp.read().decode('utf-8'))
    dt = (time.perf_counter() - t0) * 1000.0
    text = ((d.get('choices') or [{}])[0]).get('text') or ''
    assert len(text) > 0, f'Empty /v1/completions text returned on port {port}!'
    print(f'[completions:{model}:{port}] total={dt:.1f}ms chars={len(text)}')

if '${VERIFY_QWEN4}' == '1':
    run_chat_turn(${PORT}, 'qwen4-35b-a3b', 'Write a concise Python function implementing binary search on a sorted list and explain its time complexity.', 160)
    run_chat_turn(${PORT}, 'qwen4-35b-a3b', 'Implement an LRU cache in TypeScript with O(1) get and put using Map, with clean comments.', 256)
    run_chat_turn(${PORT}, 'qwen4-35b-a3b', 'Explain in 4 concise bullet points how Intel TDX and NVIDIA Hopper Confidential Computing protect LLM prompts and weights in memory.', 256)

if '${VERIFY_INKLING_MINI}' == '1':
    run_chat_turn(${INKLING_MINI_PORT}, 'inkling-2-mini', 'Write a concise Python function implementing binary search on a sorted list.', 128)

if '${VERIFY_INKLING_BASE}' == '1':
    run_base_completion(${INKLING_BASE_PORT}, 'inkling-2-mini-base', 'def fibonacci(n: int) -> int:\n', 64)
PY
"
