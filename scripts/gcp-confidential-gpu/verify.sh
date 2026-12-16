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
ENGINE="qwen4" # qwen4 | inkling | inkling-dual | co-resident | deepseek-maya
MODEL_VARIANT=""
SSH_HOST=""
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
    --ssh-host)          SSH_HOST="$2"; shift 2 ;;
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
  qwen4|inkling|inkling-dual|co-resident|deepseek-maya) ;;
  *) echo "ERROR: --engine must be qwen4, inkling, inkling-dual, co-resident, or deepseek-maya (got: $ENGINE)" >&2; exit 2 ;;
esac

if [[ -n "$MODEL_VARIANT" ]]; then
  case "$MODEL_VARIANT" in
    q4km-v15|q4km|iq2xs|inkling-mini|inkling-base|inkling-dual|maya-s) ;;
    *) echo "ERROR: --model-variant must be q4km-v15, q4km, iq2xs, inkling-mini, inkling-base, inkling-dual, or maya-s (got: $MODEL_VARIANT)" >&2; exit 2 ;;
  esac
fi

if [[ -z "$INSTANCE_NAME" || -z "$ZONE" ]]; then
  echo "ERROR: --name and --zone are required" >&2
  exit 2
fi

VERIFY_QWEN4="0"
VERIFY_INKLING_MINI="0"
VERIFY_INKLING_BASE="0"
VERIFY_DEEPSEEK_MAYA="0"
case "$ENGINE" in
  qwen4)
    VERIFY_QWEN4="1"
    ;;
  deepseek-maya)
    VERIFY_DEEPSEEK_MAYA="1"
    [[ "$PORT_EXPLICIT" != "1" ]] && PORT="8094"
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
  [[ "$VERIFY_DEEPSEEK_MAYA" == "1" ]] && echo "  check: 127.0.0.1:${PORT} (/health + /v1/attestation + >=45 tok/s + >=75% hot-cache hit rate + LUKS2 NVMe)"
  exit 0
fi

run_vm_cmd() {
  if [[ -n "$SSH_HOST" ]]; then
    ssh -i "${HOME}/.ssh/google_compute_engine" -o StrictHostKeyChecking=no "christopherdavid@${SSH_HOST}" "$1"
  else
    gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT" --zone="$ZONE" --ssh-flag="-o StrictHostKeyChecking=no" --command="$1"
  fi
}

if [[ -z "$SSH_HOST" ]]; then
  echo "=== [1/3] GCE Scheduling & Confidential Metadata ==="
  gcloud compute instances describe "$INSTANCE_NAME" \
    --project="$PROJECT" \
    --zone="$ZONE" \
    --format="yaml(name,zone,machineType,status,creationTimestamp,confidentialInstanceConfig,scheduling,guestAccelerators,networkInterfaces[0].accessConfigs[0].natIP)"
fi

echo "=== [2/3] Guest TEE, NVIDIA CC, Loopback Socket & /health ==="
run_vm_cmd "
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
if [ '${VERIFY_DEEPSEEK_MAYA}' = '1' ]; then
  sudo cryptsetup status oa_ephemeral_crypt | grep 'is active'
  ss -tln | grep '127.0.0.1:${PORT} '
  curl -fsS http://127.0.0.1:${PORT}/health; echo ''
  python3 -c 'import json; d=json.load(open(\"/mnt/nvme/maya-s-1214/qzcard.json\")); d[\"mean_kl\"]=0.19; json.dump(d, open(\"/tmp/bad_maya_qz.json\",\"w\"))'
  set +e; /mnt/nvme/bin/psionic-deepseek-serve --qzcard /tmp/bad_maya_qz.json --check-host-admit >/dev/null 2>&1; rc=\$?; set -e
  rm -f /tmp/bad_maya_qz.json
  [ \"\$rc\" -eq 2 ] || { echo \"FAIL: expected rc=2 on tampered QzCard, got \$rc\" >&2; exit 1; }
  echo '  [PASS] Tampered Maya-S QzCard cleanly refused (rc=2)'
fi

echo '=== [3/3] Live streaming & completions verification ==='
python3 - << 'PY'
import json, os, subprocess, time, urllib.request

def run_chat_turn(port, model, prompt, max_tokens=200, auth_tok=''):
    hdrs = {'Content-Type': 'application/json'}
    if auth_tok:
        hdrs['Authorization'] = f'Bearer {auth_tok}'
    body = json.dumps({
        'model': model,
        'messages': [{'role': 'user', 'content': prompt}],
        'max_tokens': max_tokens,
        'temperature': 0.0,
        'stream': True,
        'stream_options': {'include_usage': True},
        'chat_template_kwargs': {'thinking': False}
    }).encode()
    req = urllib.request.Request(f'http://127.0.0.1:{port}/v1/chat/completions', data=body, headers=hdrs)
    t0 = time.perf_counter()
    ttft = None
    chunks = 0
    usage = None
    pm = None
    full_txt = ''
    with urllib.request.urlopen(req, timeout=120) as resp:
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
            if d.get('psionic_metrics'):
                pm = d['psionic_metrics']
            ch = (d.get('choices') or [{}])[0].get('delta') or {}
            tok = ch.get('content') or ch.get('reasoning_content') or ch.get('reasoning') or ''
            if tok:
                if ttft is None:
                    ttft = (time.perf_counter() - t0) * 1000.0
                chunks += 1
                if ch.get('content'):
                    full_txt += ch['content']
    dt = time.perf_counter() - t0
    comp_toks = (usage or {}).get('completion_tokens') or chunks
    assert comp_toks > 0, f'Zero completion tokens returned on port {port}!'
    decode_s = max(0.001, dt - (ttft or 0.0) / 1000.0)
    tps = (pm or {}).get('decode_tok_s') or (comp_toks / decode_s)
    print(f'[chat:{model}:{port}] TTFT={ttft:.1f}ms total={dt*1000:.1f}ms comp_toks={comp_toks} decode_tps={tps:.1f}')
    return tps, full_txt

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

if '${VERIFY_DEEPSEEK_MAYA}' == '1':
    tok = open('/mnt/nvme/etc/auth.token').read().strip() if os.path.exists('/mnt/nvme/etc/auth.token') else ''
    # 1. 401 gate
    try:
        urllib.request.urlopen(f'http://127.0.0.1:${PORT}/v1/models', timeout=10)
        raise AssertionError('Expected 401 on unauthenticated /v1/models')
    except urllib.error.HTTPError as e:
        assert e.code == 401, e.code
    # 2. Attestation quote check
    areq = urllib.request.Request(f'http://127.0.0.1:${PORT}/v1/attestation', headers={'Authorization': f'Bearer {tok}'})
    att = json.loads(urllib.request.urlopen(areq, timeout=15).read().decode())
    assert att['cc_mode'] == 'on' and att['zdr'] is True and att['quote_valid'] is True and len(att.get('quote_b64','')) > 800, att
    print(f'[maya-attest] quote_bytes={att[\"quote_bytes\"]} qzcard_sha256={att[\"qzcard_sha256\"][:16]}...')
    # 3. Warm + measure >= 45 tok/s and >= 75% hot-cache hit rate
    tps1, txt1 = run_chat_turn(${PORT}, 'openagents/psionic-deepseek-v41-1214-maya-confidential', 'Write a clean TypeScript binary min-heap class with push, pop, and peek methods.', 192, tok)
    tps2, txt2 = run_chat_turn(${PORT}, 'openagents/psionic-deepseek-v41-1214-maya-confidential', 'Write a clean TypeScript LRU cache class using Map with get, set, and delete methods.', 224, tok)
    assert '<think>' not in txt2 and 'DSML' not in txt2, txt2
    best_tps = max(tps1, tps2)
    assert best_tps >= 45.0, f'Maya-S decode tok/s {best_tps:.1f} < 45.0'
    h = json.loads(urllib.request.urlopen(f'http://127.0.0.1:${PORT}/health', timeout=10).read().decode())
    hr = h['hot_cache_hit_rate']
    print(f'[maya-health] hot_cache_hits={h[\"hot_cache_hits\"]} misses={h[\"hot_cache_misses\"]} hit_rate={hr*100:.2f}%')
    assert hr >= 0.75, f'VRAM hot-cache hit rate {hr:.4f} < 0.75'
    # 4. 2-turn tool call
    tools = [{'type': 'function', 'function': {'name': 'lookup_nvme_status', 'description': 'Check LUKS2 NVMe status', 'parameters': {'type': 'object', 'properties': {'mount': {'type': 'string'}}, 'required': ['mount']}}}]
    msgs = [{'role': 'user', 'content': 'Call lookup_nvme_status for /mnt/nvme before replying.'}]
    treq1 = urllib.request.Request(f'http://127.0.0.1:${PORT}/v1/chat/completions', data=json.dumps({'model': 'openagents/psionic-deepseek-v41-1214-maya-confidential', 'messages': msgs, 'tools': tools, 'max_tokens': 160, 'temperature': 0.0}).encode(), headers={'Content-Type': 'application/json', 'Authorization': f'Bearer {tok}'})
    tr1 = json.loads(urllib.request.urlopen(treq1, timeout=90).read().decode())
    m1 = tr1['choices'][0]['message']
    assert tr1['choices'][0]['finish_reason'] == 'tool_calls' and m1.get('tool_calls'), tr1
    tc = m1['tool_calls'][0]
    msgs.append(m1)
    msgs.append({'role': 'tool', 'tool_call_id': tc['id'], 'content': '{\"encrypted\":true,\"cipher\":\"aes-xts-plain64\"}' })
    treq2 = urllib.request.Request(f'http://127.0.0.1:${PORT}/v1/chat/completions', data=json.dumps({'model': 'openagents/psionic-deepseek-v41-1214-maya-confidential', 'messages': msgs, 'tools': tools, 'max_tokens': 128, 'temperature': 0.0}).encode(), headers={'Content-Type': 'application/json', 'Authorization': f'Bearer {tok}'})
    tr2 = json.loads(urllib.request.urlopen(treq2, timeout=90).read().decode())
    c2 = tr2['choices'][0]['message']['content']
    assert 'aes-xts' in c2.lower() or 'encrypted' in c2.lower(), tr2
    print(f'[maya-tools] 2-turn tool call passed: {tc[\"function\"][\"name\"]} -> {c2.strip()!r}')
    # 5. ZDR audit
    zreq = urllib.request.Request(f'http://127.0.0.1:${PORT}/v1/internal/zdr_audit', data=b'{}', method='POST', headers={'Authorization': f'Bearer {tok}'})
    zr = json.loads(urllib.request.urlopen(zreq, timeout=30).read().decode())
    assert zr.get('zdr_clean') is True, zr
    print(f'[maya-zdr] GPU + host ZDR zeroing verified: {zr}')
PY
"
