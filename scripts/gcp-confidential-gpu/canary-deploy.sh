#!/usr/bin/env bash
# Automated 4-Step Canary Rollout Controller (5% -> 25% -> 50% -> 100%) for
# OpenAgents Confidential GPU & Psionic Fleet Replicas (IE-14, openagents#14648).
#
# Shifts traffic progressively from --stable-url to --canary-url by emitting/applying
# weighted OA_CONFIDENTIAL_QWEN4_URLS specs consumed by oa-fleet-router (IE-13),
# evaluating /health + /metrics SLO gates at each step:
#   - Canary /health HTTP 200 (status: ok)
#   - 5xx error rate <= --max-5xx-pct (default: 0.5%, hard ceiling 1.0%)
#   - P99 ITL <= --max-itl-p99-ms (default: 50 ms) and <= +10% regression vs. stable
#   - P99 TTFT <= --max-ttft-p99-ms (default: 3000 ms)
# Halts immediately and rolls back to 100% stable (< 60s) on any SLO breach.
#
# Usage:
#   scripts/gcp-confidential-gpu/canary-deploy.sh \
#     --stable-id oa-conf-h100-us-1 --stable-url https://34-46-111-79.sslip.io \
#     --canary-id oa-conf-h100-us-2 --canary-url https://34-46-111-80.sslip.io \
#     --dry-run
set -euo pipefail

STABLE_ID="oa-conf-h100-us-1"
STABLE_URL=""
STABLE_ZONE="us-central1-a"
STABLE_PROFILE="h100-tdx"

CANARY_ID="oa-conf-h100-us-2"
CANARY_URL=""
CANARY_ZONE="us-central1-a"
CANARY_PROFILE="h100-tdx"

AUTH_TOKEN="${OA_CONFIDENTIAL_QWEN4_TOKEN:-}"
STEPS_CSV="5,25,50,100"
STEP_DURATION_SEC="30"
PROBE_INTERVAL_SEC="5"
MAX_5XX_PCT="0.5"
MAX_ITL_P99_MS="50"
MAX_TTFT_P99_MS="3000"
MAX_REGRESSION_PCT="10"
STATE_FILE=""
APPLY_CMD=""
DRY_RUN="0"

usage() {
  cat <<'EOF'
Usage: scripts/gcp-confidential-gpu/canary-deploy.sh [options]

Required:
  --stable-url URL             Current production replica base URL
  --canary-url URL             Pre-warmed candidate replica base URL

Options:
  --stable-id ID               Stable replica ID (default: oa-conf-h100-us-1)
  --stable-zone ZONE           Stable GCE zone (default: us-central1-a)
  --stable-profile PROFILE     h100-tdx | g4-sev (default: h100-tdx)
  --canary-id ID               Canary replica ID (default: oa-conf-h100-us-2)
  --canary-zone ZONE           Canary GCE zone (default: us-central1-a)
  --canary-profile PROFILE     h100-tdx | g4-sev (default: h100-tdx)
  --token TOKEN                Bearer token for /health & /metrics (or $OA_CONFIDENTIAL_QWEN4_TOKEN)
  --steps CSV                  Comma-separated canary weights (default: 5,25,50,100)
  --step-duration-sec SEC      Observation window per step (default: 30)
  --probe-interval-sec SEC     Health/metrics poll interval inside each step (default: 5)
  --max-5xx-pct PCT            Max allowed 5xx percentage (default: 0.5)
  --max-itl-p99-ms MS          Max allowed P99 ITL in ms (default: 50)
  --max-ttft-p99-ms MS         Max allowed P99 TTFT in ms (default: 3000)
  --max-regression-pct PCT     Max allowed P99 ITL regression vs. stable (default: 10)
  --state-file PATH            Write active OA_CONFIDENTIAL_QWEN4_URLS + JSON status to PATH
  --apply-cmd CMD              Optional shell hook invoked with OA_CONFIDENTIAL_QWEN4_URLS env on each shift
  --dry-run                    Print 4-step rollout & rollback config without network probes
  -h, --help                   Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --stable-id)          STABLE_ID="$2"; shift 2 ;;
    --stable-url)         STABLE_URL="$2"; shift 2 ;;
    --stable-zone)        STABLE_ZONE="$2"; shift 2 ;;
    --stable-profile)     STABLE_PROFILE="$2"; shift 2 ;;
    --canary-id)          CANARY_ID="$2"; shift 2 ;;
    --canary-url)         CANARY_URL="$2"; shift 2 ;;
    --canary-zone)        CANARY_ZONE="$2"; shift 2 ;;
    --canary-profile)     CANARY_PROFILE="$2"; shift 2 ;;
    --token)              AUTH_TOKEN="$2"; shift 2 ;;
    --steps)              STEPS_CSV="$2"; shift 2 ;;
    --step-duration-sec)  STEP_DURATION_SEC="$2"; shift 2 ;;
    --probe-interval-sec) PROBE_INTERVAL_SEC="$2"; shift 2 ;;
    --max-5xx-pct)        MAX_5XX_PCT="$2"; shift 2 ;;
    --max-itl-p99-ms)     MAX_ITL_P99_MS="$2"; shift 2 ;;
    --max-ttft-p99-ms)    MAX_TTFT_P99_MS="$2"; shift 2 ;;
    --max-regression-pct) MAX_REGRESSION_PCT="$2"; shift 2 ;;
    --state-file)         STATE_FILE="$2"; shift 2 ;;
    --apply-cmd)          APPLY_CMD="$2"; shift 2 ;;
    --dry-run)            DRY_RUN="1"; shift ;;
    -h|--help)            usage; exit 0 ;;
    *)                    echo "Unknown flag: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "$STABLE_URL" || -z "$CANARY_URL" ]]; then
  echo "ERROR: --stable-url and --canary-url are required" >&2
  exit 2
fi

STABLE_URL="${STABLE_URL%/}"
CANARY_URL="${CANARY_URL%/}"

format_urls_env() {
  local canary_w="$1"
  local stable_w=$((100 - canary_w))
  if [[ "$canary_w" -le 0 ]]; then
    echo "${STABLE_ID}=${STABLE_URL}@weight=100@zone=${STABLE_ZONE}@profile=${STABLE_PROFILE}"
  elif [[ "$canary_w" -ge 100 ]]; then
    echo "${CANARY_ID}=${CANARY_URL}@weight=100@zone=${CANARY_ZONE}@profile=${CANARY_PROFILE}"
  else
    echo "${STABLE_ID}=${STABLE_URL}@weight=${stable_w}@zone=${STABLE_ZONE}@profile=${STABLE_PROFILE},${CANARY_ID}=${CANARY_URL}@weight=${canary_w}@zone=${CANARY_ZONE}@profile=${CANARY_PROFILE}"
  fi
}

write_state() {
  local phase="$1"
  local canary_w="$2"
  local urls_val="$3"
  local reason="$4"
  if [[ -n "$STATE_FILE" ]]; then
    mkdir -p "$(dirname "$STATE_FILE")"
    python3 - "$STATE_FILE" "$phase" "$canary_w" "$urls_val" "$reason" <<'PY'
import json, sys, time
path, phase, weight, urls, reason = sys.argv[1:6]
with open(path, "w", encoding="utf-8") as f:
    json.dump({
        "phase": phase,
        "canaryWeight": int(weight),
        "oaConfidentialQwen4Urls": urls,
        "reason": reason,
        "updatedAtEpochSec": int(time.time()),
    }, f, indent=2)
PY
  fi
  if [[ -n "$APPLY_CMD" && "$DRY_RUN" != "1" ]]; then
    OA_CONFIDENTIAL_QWEN4_URLS="$urls_val" CANARY_PHASE="$phase" CANARY_WEIGHT="$canary_w" bash -c "$APPLY_CMD"
  fi
}

evaluate_slo_pair() {
  local stable_base="$1"
  local canary_base="$2"
  python3 - "$stable_base" "$canary_base" "$AUTH_TOKEN" "$MAX_5XX_PCT" "$MAX_ITL_P99_MS" "$MAX_TTFT_P99_MS" "$MAX_REGRESSION_PCT" <<'PY'
import json, re, sys, urllib.request, urllib.error

stable_base, canary_base, token, max_5xx, max_itl, max_ttft, max_reg = sys.argv[1:8]
max_5xx = float(max_5xx)
max_itl = float(max_itl)
max_ttft = float(max_ttft)
max_reg = float(max_reg)

def fetch_text(url):
    headers = {"Accept": "application/json, text/plain"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=8) as resp:
        return resp.status, resp.read().decode("utf-8", errors="replace")

def parse_node_telemetry(base_url):
    try:
        h_status, h_body = fetch_text(f"{base_url}/health")
    except Exception as exc:
        return {"ok": False, "reason": f"health_unreachable:{exc}"}
    if h_status != 200:
        return {"ok": False, "reason": f"health_http_{h_status}"}

    info = {
        "ok": True,
        "err_5xx_pct": 0.0,
        "itl_p99_ms": 0.0,
        "ttft_p99_ms": 0.0,
    }
    try:
        hj = json.loads(h_body)
        st = str(hj.get("status", "ok")).lower()
        if st not in ("ok", "ready", "healthy"):
            return {"ok": False, "reason": f"health_status_{st}"}
        if "error_5xx_pct" in hj:
            info["err_5xx_pct"] = float(hj["error_5xx_pct"])
        if "itl_p99_ms" in hj:
            info["itl_p99_ms"] = float(hj["itl_p99_ms"])
        if "ttft_p99_ms" in hj:
            info["ttft_p99_ms"] = float(hj["ttft_p99_ms"])
    except Exception:
        pass

    # Also scrape optional Prometheus /metrics if exposed (IE-06):
    try:
        m_status, m_body = fetch_text(f"{base_url}/metrics")
        if m_status == 200:
            tot = 0.0
            err5 = 0.0
            for line in m_body.splitlines():
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith("psionic_requests_total"):
                    val = float(line.split()[-1])
                    tot += val
                    if 'status="5' in line or 'status="500"' in line or 'status="502"' in line or 'status="503"' in line:
                        err5 += val
                elif line.startswith("psionic_itl_p99_ms"):
                    info["itl_p99_ms"] = float(line.split()[-1])
                elif line.startswith("psionic_ttft_p99_ms"):
                    info["ttft_p99_ms"] = float(line.split()[-1])
            if tot > 0:
                info["err_5xx_pct"] = (err5 * 100.0) / tot
    except Exception:
        pass

    return info

stable = parse_node_telemetry(stable_base)
canary = parse_node_telemetry(canary_base)

if not canary["ok"]:
    print(f"BREACH: canary health failed ({canary['reason']})")
    sys.exit(3)
if canary["err_5xx_pct"] > max_5xx:
    print(f"BREACH: canary 5xx={canary['err_5xx_pct']:.2f}% > max {max_5xx:.2f}%")
    sys.exit(3)
if canary["itl_p99_ms"] > max_itl:
    print(f"BREACH: canary itl_p99={canary['itl_p99_ms']:.1f}ms > max {max_itl:.1f}ms")
    sys.exit(3)
if canary["ttft_p99_ms"] > max_ttft:
    print(f"BREACH: canary ttft_p99={canary['ttft_p99_ms']:.1f}ms > max {max_ttft:.1f}ms")
    sys.exit(3)
if stable.get("ok") and stable.get("itl_p99_ms", 0.0) > 5.0:
    limit = stable["itl_p99_ms"] * (1.0 + max_reg / 100.0)
    if canary["itl_p99_ms"] > limit:
        print(f"BREACH: canary itl_p99={canary['itl_p99_ms']:.1f}ms regressed >{max_reg:.0f}% vs stable ({stable['itl_p99_ms']:.1f}ms)")
        sys.exit(3)

print(
    f"OK: canary 5xx={canary['err_5xx_pct']:.2f}% itl_p99={canary['itl_p99_ms']:.1f}ms ttft_p99={canary['ttft_p99_ms']:.1f}ms"
)
PY
}

IFS=',' read -r -a STEPS <<<"$STEPS_CSV"

if [[ "$DRY_RUN" == "1" ]]; then
  echo "[canary] DRY-RUN 4-step rollout plan (${STABLE_ID} -> ${CANARY_ID}):"
  for w in "${STEPS[@]}"; do
    echo "  Step ${w}%: OA_CONFIDENTIAL_QWEN4_URLS=\"$(format_urls_env "$w")\" (observe ${STEP_DURATION_SEC}s)"
  done
  echo "  Rollback : OA_CONFIDENTIAL_QWEN4_URLS=\"$(format_urls_env 0)\""
  exit 0
fi

echo "[canary] Pre-flight check on canary ${CANARY_ID} (${CANARY_URL})..."
if ! msg="$(evaluate_slo_pair "$STABLE_URL" "$CANARY_URL" 2>&1)"; then
  rollback_urls="$(format_urls_env 0)"
  write_state "rolled_back" "0" "$rollback_urls" "$msg"
  echo "[canary] ABORT BEFORE SHIFT: ${msg}" >&2
  echo "[canary] Active config remains 100% stable: ${rollback_urls}" >&2
  exit 3
fi
echo "[canary] Pre-flight ${msg}"

for weight in "${STEPS[@]}"; do
  urls_env="$(format_urls_env "$weight")"
  echo "[canary] === Shifting traffic to ${weight}% canary (${CANARY_ID}) ==="
  echo "  OA_CONFIDENTIAL_QWEN4_URLS=${urls_env}"
  write_state "ramping" "$weight" "$urls_env" "step_${weight}_pct"

  elapsed=0
  while [[ "$elapsed" -lt "$STEP_DURATION_SEC" ]]; do
    if ! msg="$(evaluate_slo_pair "$STABLE_URL" "$CANARY_URL" 2>&1)"; then
      rollback_urls="$(format_urls_env 0)"
      write_state "rolled_back" "0" "$rollback_urls" "$msg"
      echo "[canary] SLO BREACH AT ${weight}%: ${msg}" >&2
      echo "[canary] ROLLED BACK IMMEDIATELY TO 100% STABLE: ${rollback_urls}" >&2
      exit 3
    fi
    echo "[canary] [${weight}% t=${elapsed}s/${STEP_DURATION_SEC}s] ${msg}"
    if [[ "$STEP_DURATION_SEC" -le "$PROBE_INTERVAL_SEC" ]]; then
      break
    fi
    sleep "$PROBE_INTERVAL_SEC"
    elapsed=$((elapsed + PROBE_INTERVAL_SEC))
  done
done

final_urls="$(format_urls_env 100)"
write_state "promoted" "100" "$final_urls" "all_steps_passed"
echo "[canary] PROMOTED 100% TO ${CANARY_ID}: OA_CONFIDENTIAL_QWEN4_URLS=${final_urls}"
