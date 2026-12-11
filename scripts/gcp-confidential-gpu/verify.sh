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
PORT="8093"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --name)    INSTANCE_NAME="$2"; shift 2 ;;
    --zone)    ZONE="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --port)    PORT="$2"; shift 2 ;;
    -h|--help)
      echo "Usage: scripts/gcp-confidential-gpu/verify.sh --name NAME --zone ZONE [--project PROJECT] [--port 8093]"
      exit 0
      ;;
    *) echo "Unknown flag: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$INSTANCE_NAME" || -z "$ZONE" ]]; then
  echo "ERROR: --name and --zone are required" >&2
  exit 2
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
echo '-- Socket (must be 127.0.0.1 only) --'
ss -tlnp | grep ':${PORT} '
echo '-- /health --'
curl -fsS http://127.0.0.1:${PORT}/health; echo ''

echo '=== [3/3] Live 3-turn /v1/chat/completions streaming benchmark ==='
python3 - << 'PY'
import json, time, urllib.request

def run_turn(prompt, max_tokens=200):
    body = json.dumps({
        'model': 'qwen4-35b-a3b',
        'messages': [{'role': 'user', 'content': prompt}],
        'max_tokens': max_tokens,
        'temperature': 0.0,
        'stream': True,
        'stream_options': {'include_usage': True}
    }).encode()
    req = urllib.request.Request('http://127.0.0.1:${PORT}/v1/chat/completions', data=body, headers={'Content-Type': 'application/json'})
    t0 = time.perf_counter()
    ttft = None
    chunks = 0
    text = []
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
                text.append(tok)
    dt = time.perf_counter() - t0
    comp_toks = (usage or {}).get('completion_tokens') or chunks
    assert comp_toks > 0, 'Zero completion tokens returned!'
    decode_s = max(0.001, dt - ttft / 1000.0)
    print(f'TTFT={ttft:.1f}ms total={dt*1000:.1f}ms comp_toks={comp_toks} decode_tps={comp_toks/decode_s:.1f} e2e_tps={comp_toks/dt:.1f}')

run_turn('Write a concise Python function implementing binary search on a sorted list and explain its time complexity.', 160)
run_turn('Implement an LRU cache in TypeScript with O(1) get and put using Map, with clean comments.', 256)
run_turn('Explain in 4 concise bullet points how Intel TDX and NVIDIA Hopper Confidential Computing protect LLM prompts and weights in memory.', 256)
PY
"
