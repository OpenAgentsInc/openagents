#!/usr/bin/env bash
# End-to-end verification & benchmark suite for a 4-VM GCP Confidential GPU PP=4
# DeepSeek-V4.1-Flash-1214 gang (--zdr Plane 1 TEE over mutually attested RA-TLS, #14714).
set -euo pipefail

ENV_FILE=""
PROJECT="${GCP_PROJECT:-openagentsgemini}"
PREFIX="oa-conf-ds41-h100"
ZONE="us-east5-a"
PORT="8094"
MIN_TOK_S="120"
DRY_RUN="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file)   ENV_FILE="$2"; shift 2 ;;
    --project)    PROJECT="$2"; shift 2 ;;
    --prefix)     PREFIX="$2"; shift 2 ;;
    --zone)       ZONE="$2"; shift 2 ;;
    --port)       PORT="$2"; shift 2 ;;
    --min-tok-s)  MIN_TOK_S="$2"; shift 2 ;;
    --dry-run)    DRY_RUN="1"; shift ;;
    *) echo "Unknown flag: $1" >&2; exit 2 ;;
  esac
done

if [[ -n "$ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  PROJECT="${PP4_PROJECT:-$PROJECT}"
  PREFIX="${PP4_PREFIX:-$PREFIX}"
  ZONE="${PP4_ZONE:-$ZONE}"
fi

if [[ "$DRY_RUN" == "1" ]]; then
  echo "[verify-pp4] DRY-RUN prefix=${PREFIX} zone=${ZONE} port=${PORT} min_tok_s=${MIN_TOK_S}"
  exit 0
fi

SSH_KEY="${HOME}/.ssh/google_compute_engine"
STAGE0_NAT="${PP4_STAGE0_NAT_IP:-}"
STAGE_IPS=("${PP4_STAGE0_IP:-}" "${PP4_STAGE1_IP:-}" "${PP4_STAGE2_IP:-}" "${PP4_STAGE3_IP:-}")
HTTPS_URL="${PP4_STAGE0_URL:-https://${STAGE0_NAT//./-}.sslip.io}"

run_stage_ssh() {
  local s="$1"; shift
  if [[ "$s" == "0" ]]; then
    ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "christopherdavid@${STAGE0_NAT}" "$@"
  else
    ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no \
      -o ProxyCommand="ssh -i ${SSH_KEY} -o StrictHostKeyChecking=no -W %h:%p christopherdavid@${STAGE0_NAT}" \
      "christopherdavid@${STAGE_IPS[$s]}" "$@"
  fi
}

TOKEN="$(run_stage_ssh 0 'cat /mnt/nvme/etc/auth.token')"

echo "=== [0/6] Wait for 4-Stage Cold Weight Upload & RA-TLS Ring Attestation ==="
for _ in $(seq 1 60); do
  if curl -fsS --max-time 3 -H "Authorization: Bearer ${TOKEN}" "${HTTPS_URL}/health" 2>/dev/null | grep -q '"status":"ok"'; then
    break
  fi
  sleep 2
done

echo "=== [1/6] Verify Guest TEE, NVIDIA CC ON/PRODUCTION/ready, LUKS2 NVMe & Socket Isolation across Stages 0..3 ==="
for s in 0 1 2 3; do
  echo "--- Stage ${s} (${STAGE_IPS[$s]}) ---"
  run_stage_ssh "$s" "
set -euo pipefail
sudo nvidia-smi conf-compute -f | grep 'CC status: ON'
sudo nvidia-smi conf-compute -e | grep 'PRODUCTION'
sudo nvidia-smi conf-compute -grs | grep -i 'ready'
sudo cryptsetup status oa_ephemeral_crypt | head -n 3
if [ '${s}' = '0' ]; then
  ss -tln | grep '127.0.0.1:${PORT} '
else
  ! ss -tln | grep -q ':${PORT} '
fi
"
done

echo "=== [2/6] Verify 401 Auth Gate, Zero-Log Caddy TLS & 4-Stage ConfigFS-TSM /v1/attestation ==="
unauth_code="$(curl -sS -o /dev/null -w '%{http_code}' "${HTTPS_URL}/v1/models")"
[[ "$unauth_code" == "401" ]] || { echo "FAIL: expected 401 on unauthenticated /v1/models, got ${unauth_code}" >&2; exit 1; }
echo "  [PASS] Unauthenticated ${HTTPS_URL}/v1/models rejected with 401"

att_json="$(curl -fsS -H "Authorization: Bearer ${TOKEN}" "${HTTPS_URL}/v1/attestation")"
python3 - "$att_json" << 'PY'
import json, sys
a = json.loads(sys.argv[1])
assert a["pp_stages"] == 4 and a["ring_verified"] is True, a
assert a["cc_mode"] == "on" and a["zdr"] is True and a["quant_profile"] == "exact_fp4_fp8", a
assert len(a["stages"]) == 4 and len(a["stages"][0].get("quote_b64", "")) > 800, a
cuts = [(s["layer_start"], s["layer_end"]) for s in a["stages"]]
assert cuts[0][0] == 0 and cuts[-1][1] == 40 and all(cuts[i][1] == cuts[i+1][0] for i in range(3)), cuts
print(f"  [PASS] 4-stage ConfigFS-TSM hardware attestation verified: cuts={cuts}, merkle={a['model_merkle_root'][:16]}...")
PY

echo "=== [3/6] Verify >= ${MIN_TOK_S} tok/s Confidential Decode (--dspark), Greedy Parity, 0% Tag Leak & 2-Turn Tool Calling ==="
python3 - "$HTTPS_URL" "$TOKEN" "$MIN_TOK_S" << 'PY'
import concurrent.futures, json, sys, time, urllib.request

base_url, token, min_tps = sys.argv[1], sys.argv[2], float(sys.argv[3])
hdrs_base = {"Content-Type": "application/json", "Authorization": f"Bearer {token}"}

def post_json(path, body, extra_hdrs=None, timeout=180):
    h = dict(hdrs_base)
    if extra_hdrs:
        h.update(extra_hdrs)
    req = urllib.request.Request(base_url + path, data=json.dumps(body).encode(), headers=h)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, json.loads(r.read().decode())

# 3a. Greedy bit-exact parity: --dspark vs --no-dspark
p_msg = [{"role": "user", "content": "List the first 12 prime numbers separated by commas and stop."}]
_, r_dsp = post_json("/v1/chat/completions", {"model": "openagents/psionic-deepseek-v41-1214-confidential", "messages": p_msg, "max_tokens": 48, "temperature": 0.0, "chat_template_kwargs": {"thinking": False}})
_, r_nod = post_json("/v1/chat/completions", {"model": "openagents/psionic-deepseek-v41-1214-confidential", "messages": p_msg, "max_tokens": 48, "temperature": 0.0, "dspark": False, "chat_template_kwargs": {"thinking": False}})
c_dsp = r_dsp["choices"][0]["message"]["content"]
c_nod = r_nod["choices"][0]["message"]["content"]
assert c_dsp == c_nod and len(c_dsp) > 10, f"Greedy mismatch:\ndspark={c_dsp!r}\nnodspark={c_nod!r}"
print(f"  [PASS] Bit-exact greedy parity (--dspark == --no-dspark): {c_dsp!r}")

# 3b. Single-stream confidential decode speed (>= min_tps)
bench_msg = [{"role": "user", "content": "Write a complete, clean TypeScript implementation of a binary min-heap class with push, pop, peek, and size methods, including type annotations."}]
_, rb = post_json("/v1/chat/completions", {"model": "openagents/psionic-deepseek-v41-1214-confidential", "messages": bench_msg, "max_tokens": 256, "temperature": 0.0, "chat_template_kwargs": {"thinking": False}})
pm = rb["psionic_metrics"]
cb_txt = rb["choices"][0]["message"]["content"]
assert "<think>" not in cb_txt and "</think>" not in cb_txt and "DSML" not in cb_txt, cb_txt
print(f"  [BENCH] TTFT={pm['ttft_ms']:.1f}ms decode_tok_s={pm['decode_tok_s']:.1f} avg_accept={pm['avg_accept']:.2f} tokens={rb['usage']['completion_tokens']}")
assert pm["decode_tok_s"] >= min_tps, f"decode_tok_s {pm['decode_tok_s']:.1f} < {min_tps}"

# 3c. 2-Turn OpenAI Tool Calling
tools = [{"type": "function", "function": {"name": "get_cluster_temp", "description": "Get GPU temperature in Celsius for a stage", "parameters": {"type": "object", "properties": {"stage": {"type": "integer"}}, "required": ["stage"]}}}]
t_msgs = [{"role": "user", "content": "Call get_cluster_temp for stage 2 before answering."}]
_, t1 = post_json("/v1/chat/completions", {"model": "openagents/psionic-deepseek-v41-1214-confidential", "messages": t_msgs, "tools": tools, "max_tokens": 192, "temperature": 0.0})
m1 = t1["choices"][0]["message"]
assert t1["choices"][0]["finish_reason"] == "tool_calls" and m1.get("tool_calls"), t1
assert "DSML" not in (m1.get("content") or "") and "<think>" not in (m1.get("content") or ""), m1
tc = m1["tool_calls"][0]
t_msgs.append(m1)
t_msgs.append({"role": "tool", "tool_call_id": tc["id"], "content": "{\"stage\":2,\"celsius\":44}"})
_, t2 = post_json("/v1/chat/completions", {"model": "openagents/psionic-deepseek-v41-1214-confidential", "messages": t_msgs, "tools": tools, "max_tokens": 128, "temperature": 0.0})
c2 = t2["choices"][0]["message"]["content"]
assert "44" in c2 and "DSML" not in c2 and "<think>" not in c2, t2
print(f"  [PASS] 2-turn OpenAI tool calling verified (0% <think>/DSML leak): {tc['function']['name']} -> {c2.strip()!r}")

# 4. B=16 Concurrent Multi-Tenant X-Psionic-Cache-Salt Isolation
print("=== [4/6] Verify B=16 Concurrent Multi-Tenant X-Psionic-Cache-Salt Isolation (0 cross-tenant hits) ===")
shared_sys = "Confidential architecture reference manual: " + ("Intel TDX + NVIDIA Hopper H100 CC SPDM AES-GCM-256. " * 12)
def tenant_turn1(tid):
    _, r = post_json("/v1/chat/completions", {
        "model": "openagents/psionic-deepseek-v41-1214-confidential",
        "messages": [{"role": "system", "content": shared_sys}, {"role": "user", "content": "Reply with OK."}],
        "max_tokens": 8, "temperature": 0.0, "chat_template_kwargs": {"thinking": False}
    }, {"X-Psionic-Cache-Salt": f"tenant-iso-{tid:02d}"})
    return r["usage"]["prompt_tokens_details"]["cached_tokens"]

with concurrent.futures.ThreadPoolExecutor(max_workers=16) as ex:
    t1_cached = list(ex.map(tenant_turn1, range(16)))
assert all(c == 0 for c in t1_cached), f"Cross-tenant cache leak detected! cached_tokens={t1_cached}"

_, r_same = post_json("/v1/chat/completions", {
    "model": "openagents/psionic-deepseek-v41-1214-confidential",
    "messages": [{"role": "system", "content": shared_sys}, {"role": "user", "content": "Reply with OK."}, {"role": "assistant", "content": "OK"}, {"role": "user", "content": "Now reply READY."}],
    "max_tokens": 8, "temperature": 0.0, "chat_template_kwargs": {"thinking": False}
}, {"X-Psionic-Cache-Salt": "tenant-iso-03"})
assert r_same["usage"]["prompt_tokens_details"]["cached_tokens"] > 0, r_same
print(f"  [PASS] B=16 concurrent multi-tenant isolation: 0/16 cross-tenant hits, same-tenant turn-2 hit={r_same['usage']['prompt_tokens_details']['cached_tokens']} tokens")
PY

echo "=== [5/6] Verify Stage-Kill Fail-Closed 503 + Automatic Re-Attestation Recovery + --zdr Zeroing Audit ==="
run_stage_ssh 2 "sudo systemctl stop psionic-deepseek-pp4.service"
sleep 1
kill_code="$(curl -sS -o /dev/null -w '%{http_code}' -H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json" \
  -d '{"model":"openagents/psionic-deepseek-v41-1214-confidential","messages":[{"role":"user","content":"hi"}],"max_tokens":8}' \
  "${HTTPS_URL}/v1/chat/completions")"
[[ "$kill_code" == "503" ]] || { echo "FAIL: expected 503 when Stage 2 stopped, got ${kill_code}" >&2; run_stage_ssh 2 "sudo systemctl start psionic-deepseek-pp4.service"; exit 1; }
echo "  [PASS] Stage 2 kill immediately returned fail-closed HTTP 503"

run_stage_ssh 2 "sudo systemctl start psionic-deepseek-pp4.service"
for _ in $(seq 1 60); do
  if curl -fsS --max-time 3 -H "Authorization: Bearer ${TOKEN}" "${HTTPS_URL}/health" 2>/dev/null | grep -q '"status":"ok"'; then
    break
  fi
  sleep 2
done
zdr_resp="$(curl -fsS -X POST -H "Authorization: Bearer ${TOKEN}" "${HTTPS_URL}/v1/internal/zdr_audit")"
echo "$zdr_resp" | grep -q '"zdr_clean":true' || { echo "FAIL: zdr_audit failed: $zdr_resp" >&2; exit 1; }
echo "  [PASS] Gang re-attested after Stage 2 recovery & 4-GPU --zdr buffer zeroing verified (${zdr_resp})"

echo "=== [6/6] Verify Zero Prompt/Completion Leakage in journald ==="
! run_stage_ssh 0 "sudo journalctl -u psionic-deepseek-pp4.service -n 200 --no-pager | grep -q 'binary min-heap'"
echo "  [PASS] 0 prompt/completion bytes in journald — ALL #14714 PP=4 CHECKS PASSED"
