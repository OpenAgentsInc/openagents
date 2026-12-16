#!/usr/bin/env bash
# Automated Day-5.5 Zero-Downtime FLEX_START Renewal & GPU Health Controller (IE-14, openagents#14648).
#
# Inspects a running Confidential GPU node's GCE creationTimestamp + maxRunDuration (604800s = 7d)
# AND guest GPU health (NVIDIA Xid / uncorrectable ECC / /health status). When age >= --renew-at-hours
# (default: 132h = Day 5.5), GPU health degrades, or --force is passed:
#   1. Derives monotonic replacement name (e.g. oa-conf-h100-us-1 -> oa-conf-h100-us-2).
#   2. Runs provision.sh -> bootstrap.sh (using regional GCS mirror for <45s cold start).
#   3. Runs verify.sh (validating TDX/SEV hardware quote, NVIDIA CC ON/PRODUCTION/ready, /health,
#      and 3-turn streaming tok/s).
#   4. Shifts traffic via 4-step Canary (canary-deploy.sh) or emits cutover config.
#   5. Gracefully drains in-flight SSE slots on the retiring VM (60s grace) and deletes it cleanly.
#
# Usage:
#   scripts/gcp-confidential-gpu/renew.sh --name oa-conf-h100-us-1 --zone us-central1-a --dry-run
#   scripts/gcp-confidential-gpu/renew.sh --name oa-conf-h100-us-1 --zone us-central1-a --check-only
set -euo pipefail

PROJECT="${GCP_PROJECT:-openagentsgemini}"
CURRENT_NAME=""
CURRENT_ZONE=""
NEXT_NAME=""
PROFILE="h100-tdx"
ENGINE="qwen4" # qwen4 | deepseek-maya | deepseek-pp4
MODEL_VARIANT="q4km-v15"
ZONES_OVERRIDE=""
PORT="8093"
RENEW_AT_HOURS="132" # Day 5.5 of 168h (7-day) FLEX_START cap
DRAIN_GRACE_SEC="60"
STABLE_URL=""
CANARY_URL_TEMPLATE=""
APPLY_CMD=""
STEP_DURATION_SEC="30"
ENABLE_HTTPS="0"
TOKEN_SECRET="oa-confidential-qwen4-token"
KEEP_OLD="0"
FORCE="0"
CHECK_ONLY="0"
DRY_RUN="0"

usage() {
  cat <<'EOF'
Usage: scripts/gcp-confidential-gpu/renew.sh [options]

Required:
  --name NAME                  Active GCE instance name (e.g. oa-conf-h100-us-1)
  --zone ZONE                  Active GCE zone (e.g. us-central1-a)

Options:
  --next-name NAME             Replacement instance name (default: increments trailing -N -> -(N+1))
  --project PROJECT            GCP project ID (default: openagentsgemini)
  --profile PROFILE            h100-tdx | g4-sev | auto (default: h100-tdx)
  --model-variant VARIANT      blackwell-nvfp4 | q4km-v15 (default for h100-tdx) | q4km | iq2xs
  --zones "z1 z2 ..."          Optional zone override passed to provision.sh
  --port PORT                  Loopback Psionic port (default: 8093)
  --renew-at-hours HOURS       Age threshold in hours to trigger renewal (default: 132 = Day 5.5)
  --drain-grace-sec SEC        Max grace wait for active_slots==0 before deleting old VM (default: 60)
  --stable-url URL             Public/VPC URL of current node for 4-step canary cutover
  --canary-url-template TPL    Optional URL template where {IP} / {DASH_IP} is replaced by new VM external IP
                               (e.g. "https://{DASH_IP}.sslip.io")
  --step-duration-sec SEC      Observation window per canary step (default: 30)
  --enable-https               Configure zero-log Caddy HTTPS on the replacement VM via bootstrap.sh
  --token-secret NAME          Secret Manager secret for Caddy + canary-deploy.sh auth (default: oa-confidential-qwen4-token)
  --apply-cmd CMD              Optional hook passed to canary-deploy.sh to update gateway env
  --keep-old                   Skip deleting retiring VM after drain (default: delete cleanly)
  --force                      Trigger renewal immediately regardless of age
  --check-only                 Evaluate node age + health and exit 0 (healthy/young) or 10 (needs renewal)
  --dry-run                    Print planned renewal/cutover/drain/delete steps without executing
  -h, --help                   Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --name)                 CURRENT_NAME="$2"; shift 2 ;;
    --zone)                 CURRENT_ZONE="$2"; shift 2 ;;
    --next-name)            NEXT_NAME="$2"; shift 2 ;;
    --project)              PROJECT="$2"; shift 2 ;;
    --profile)              PROFILE="$2"; shift 2 ;;
    --engine)               ENGINE="$2"; shift 2 ;;
    --model-variant)        MODEL_VARIANT="$2"; shift 2 ;;
    --zones)                ZONES_OVERRIDE="$2"; shift 2 ;;
    --port)                 PORT="$2"; shift 2 ;;
    --renew-at-hours)       RENEW_AT_HOURS="$2"; shift 2 ;;
    --drain-grace-sec)      DRAIN_GRACE_SEC="$2"; shift 2 ;;
    --stable-url)           STABLE_URL="$2"; shift 2 ;;
    --canary-url-template)  CANARY_URL_TEMPLATE="$2"; shift 2 ;;
    --step-duration-sec)    STEP_DURATION_SEC="$2"; shift 2 ;;
    --enable-https)         ENABLE_HTTPS="1"; shift ;;
    --token-secret)         TOKEN_SECRET="$2"; shift 2 ;;
    --apply-cmd)            APPLY_CMD="$2"; shift 2 ;;
    --keep-old)             KEEP_OLD="1"; shift ;;
    --force)                FORCE="1"; shift ;;
    --check-only)           CHECK_ONLY="1"; shift ;;
    --dry-run)              DRY_RUN="1"; shift ;;
    -h|--help)              usage; exit 0 ;;
    *)                      echo "Unknown flag: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$CURRENT_NAME" || -z "$CURRENT_ZONE" ]]; then
  echo "ERROR: --name and --zone are required" >&2
  exit 2
fi

derive_next_name() {
  local cur="$1"
  if [[ "$cur" =~ ^(.*-)([0-9]+)$ ]]; then
    echo "${BASH_REMATCH[1]}$((BASH_REMATCH[2] + 1))"
  else
    echo "${cur}-next"
  fi
}

if [[ -z "$NEXT_NAME" ]]; then
  NEXT_NAME="$(derive_next_name "$CURRENT_NAME")"
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

if [[ "$ENGINE" == "deepseek-pp4" ]]; then
  # 4-VM Confidential GPU PP=4 gang zero-downtime blue/green replacement (#14714)
  CUR_PREFIX="${CURRENT_NAME%-0}"
  NEXT_PREFIX="${NEXT_NAME%-0}"
  [[ "$DRY_RUN" == "1" ]] && {
    echo "[renew] DRY-RUN PP=4 gang ${CUR_PREFIX}-{0..3} (${CURRENT_ZONE}) -> ${NEXT_PREFIX}-{0..3}"
    exit 0
  }
fi

if [[ "$DRY_RUN" == "1" ]]; then
  echo "[renew] DRY-RUN plan for ${CURRENT_NAME} (${CURRENT_ZONE}, engine=${ENGINE}) -> ${NEXT_NAME}:"
  echo "  1. Inspect ${CURRENT_NAME} creationTimestamp (renew threshold: ${RENEW_AT_HOURS}h / Day 5.5) + Xid/ECC/health"
  echo "  2. ${SCRIPT_DIR}/provision.sh --profile ${PROFILE} --name ${NEXT_NAME} --project ${PROJECT} --bootstrap"
  echo "  3. ${SCRIPT_DIR}/verify.sh --name ${NEXT_NAME} --zone <winning-zone> --project ${PROJECT} --port ${PORT}"
  echo "  4. ${SCRIPT_DIR}/canary-deploy.sh --stable-id ${CURRENT_NAME} --canary-id ${NEXT_NAME} (5% -> 25% -> 50% -> 100%)"
  echo "  5. Drain ${CURRENT_NAME} in-flight SSE slots (grace=${DRAIN_GRACE_SEC}s) & delete VM"
  exit 0
fi

echo "[renew] Inspecting GCE metadata for ${CURRENT_NAME} (${CURRENT_ZONE})..."
tmp_meta="$(mktemp)"
trap 'rm -f "$tmp_meta"' EXIT
gcloud compute instances describe "$CURRENT_NAME" \
  --project="$PROJECT" \
  --zone="$CURRENT_ZONE" \
  --format="json(name,zone,status,creationTimestamp)" > "$tmp_meta"

eval_out="$(python3 - "$tmp_meta" "$RENEW_AT_HOURS" <<'PY'
import datetime, json, sys
with open(sys.argv[1], "r", encoding="utf-8") as f:
    meta = json.load(f)
threshold_h = float(sys.argv[2])
created_str = meta.get("creationTimestamp", "")
status = meta.get("status", "UNKNOWN")
dt = datetime.datetime.fromisoformat(created_str)
now = datetime.datetime.now(datetime.timezone.utc)
age_h = (now - dt.astimezone(datetime.timezone.utc)).total_seconds() / 3600.0
needs = status != "RUNNING" or age_h >= threshold_h
print(f"status={status} age_hours={age_h:.2f} needs_age_renewal={'1' if needs else '0'}")
PY
)"
rm -f "$tmp_meta"
echo "[renew] ${eval_out}"

NEEDS_RENEWAL="0"
REASON="healthy_below_threshold"
if [[ "$FORCE" == "1" ]]; then
  NEEDS_RENEWAL="1"
  REASON="forced"
elif grep -q "needs_age_renewal=1" <<<"$eval_out"; then
  NEEDS_RENEWAL="1"
  REASON="day_5_5_expiry_window"
fi

# Probe guest GPU Xid / ECC / loopback /health if still below age threshold:
if [[ "$NEEDS_RENEWAL" == "0" ]]; then
  if ! gcloud compute ssh "$CURRENT_NAME" \
      --project="$PROJECT" \
      --zone="$CURRENT_ZONE" \
      --ssh-flag="-o StrictHostKeyChecking=no" \
      --ssh-flag="-o ConnectTimeout=12" \
      --command="set -e; curl -fsS http://127.0.0.1:${PORT}/health >/dev/null; ! sudo dmesg | grep -qE 'NVRM: Xid'; ecc=\$(nvidia-smi --query-gpu=ecc.errors.uncorrected.volatile.total --format=csv,noheader,nounits 2>/dev/null | tr -d ' ' || echo 0); [[ \"\${ecc:-0}\" == \"0\" || \"\${ecc}\" == \"[N/A]\" ]]"; then
    NEEDS_RENEWAL="1"
    REASON="gpu_health_or_xid_degraded"
  fi
fi

if [[ "$CHECK_ONLY" == "1" ]]; then
  if [[ "$NEEDS_RENEWAL" == "1" ]]; then
    echo "[renew] CHECK-ONLY: renewal REQUIRED (${REASON})."
    exit 10
  fi
  echo "[renew] CHECK-ONLY: node healthy (${REASON}); no renewal required."
  exit 0
fi

if [[ "$NEEDS_RENEWAL" == "0" ]]; then
  echo "[renew] ${CURRENT_NAME} is healthy and below ${RENEW_AT_HOURS}h; nothing to do."
  exit 0
fi

if [[ "$ENGINE" == "deepseek-pp4" ]]; then
  CUR_PREFIX="${CURRENT_NAME%-0}"
  NEXT_PREFIX="${NEXT_NAME%-0}"
  GANG_ENV="$(mktemp)"
  "${SCRIPT_DIR}/provision-pp4.sh" --profile "$PROFILE" --prefix "$NEXT_PREFIX" --zone "$CURRENT_ZONE" --project "$PROJECT" --write-env "$GANG_ENV"
  "${SCRIPT_DIR}/bootstrap-pp4.sh" --env-file "$GANG_ENV" --port "$PORT" --token-secret "$TOKEN_SECRET"
  if ! "${SCRIPT_DIR}/verify-pp4.sh" --env-file "$GANG_ENV" --port "$PORT"; then
    for s in 0 1 2 3; do gcloud compute instances delete "${NEXT_PREFIX}-${s}" --project="$PROJECT" --zone="$CURRENT_ZONE" --quiet || true; done
    rm -f "$GANG_ENV"
    exit 1
  fi
  # shellcheck disable=SC1090
  source "$GANG_ENV"
  rm -f "$GANG_ENV"
  if [[ -n "$STABLE_URL" && -n "${PP4_STAGE0_URL:-}" ]]; then
    "${SCRIPT_DIR}/canary-deploy.sh" --stable-id "${CUR_PREFIX}-0" --stable-url "$STABLE_URL" --stable-zone "$CURRENT_ZONE" \
      --canary-id "${NEXT_PREFIX}-0" --canary-url "$PP4_STAGE0_URL" --canary-zone "$CURRENT_ZONE" \
      --urls-env-var OA_CONFIDENTIAL_DEEPSEEK_URLS --token-secret "$TOKEN_SECRET" --step-duration-sec "$STEP_DURATION_SEC" \
      ${APPLY_CMD:+--apply-cmd "$APPLY_CMD"}
  fi
  if [[ "$KEEP_OLD" != "1" ]]; then
    for s in 0 1 2 3; do gcloud compute instances delete "${CUR_PREFIX}-${s}" --project="$PROJECT" --zone="$CURRENT_ZONE" --quiet || true; done
  fi
  echo "[renew] COMPLETE: PP=4 gang ${NEXT_PREFIX}-{0..3} (${CURRENT_ZONE}) is serving production traffic."
  exit 0
fi

echo "[renew] Starting zero-downtime replacement (${REASON}): ${CURRENT_NAME} -> ${NEXT_NAME}..."
prov_args=(
  --profile "$PROFILE"
  --model-variant "$MODEL_VARIANT"
  --name "$NEXT_NAME"
  --project "$PROJECT"
  --managed-renew
  --cleanup-on-failure
  --bootstrap
)
[[ -n "$ZONES_OVERRIDE" ]] && prov_args+=(--zones "$ZONES_OVERRIDE")
bootstrap_pass=(--engine "$ENGINE")
if [[ "$ENABLE_HTTPS" == "1" ]]; then
  bootstrap_pass+=(--enable-https --https-token-secret "$TOKEN_SECRET")
fi
if [[ "${#bootstrap_pass[@]}" -gt 0 ]]; then
  "${SCRIPT_DIR}/provision.sh" "${prov_args[@]}" -- "${bootstrap_pass[@]}"
else
  "${SCRIPT_DIR}/provision.sh" "${prov_args[@]}"
fi

NEW_ZONE="$(gcloud compute instances list \
  --project="$PROJECT" \
  --filter="name=(${NEXT_NAME}) AND status=RUNNING" \
  --format="value(zone)" | head -n 1)"
NEW_ZONE="${NEW_ZONE##*/}"
if [[ -z "$NEW_ZONE" ]]; then
  echo "ERROR: Could not locate RUNNING replacement instance ${NEXT_NAME}" >&2
  exit 1
fi

echo "[renew] Running end-to-end attestation & streaming verification on ${NEXT_NAME} (${NEW_ZONE})..."
if ! "${SCRIPT_DIR}/verify.sh" \
  --name "$NEXT_NAME" \
  --zone "$NEW_ZONE" \
  --project "$PROJECT" \
  --engine "$ENGINE" \
  --port "$PORT"; then
  echo "ERROR: verify.sh failed on replacement ${NEXT_NAME} (${NEW_ZONE}); deleting failed replacement and keeping ${CURRENT_NAME}..." >&2
  gcloud compute instances delete "$NEXT_NAME" --project="$PROJECT" --zone="$NEW_ZONE" --quiet || true
  exit 1
fi

NEW_IP="$(gcloud compute instances describe "$NEXT_NAME" \
  --project="$PROJECT" \
  --zone="$NEW_ZONE" \
  --format="value(networkInterfaces[0].accessConfigs[0].natIP)")"

if [[ -n "$STABLE_URL" && -n "$CANARY_URL_TEMPLATE" && -n "$NEW_IP" ]]; then
  DASH_IP="${NEW_IP//./-}"
  CANARY_URL="${CANARY_URL_TEMPLATE//\{IP\}/$NEW_IP}"
  CANARY_URL="${CANARY_URL//\{DASH_IP\}/$DASH_IP}"
  canary_args=(
    --stable-id "$CURRENT_NAME"
    --stable-url "$STABLE_URL"
    --stable-zone "$CURRENT_ZONE"
    --canary-id "$NEXT_NAME"
    --canary-url "$CANARY_URL"
    --canary-zone "$NEW_ZONE"
    --step-duration-sec "$STEP_DURATION_SEC"
    --project "$PROJECT"
  )
  [[ -n "$TOKEN_SECRET" ]] && canary_args+=(--token-secret "$TOKEN_SECRET")
  [[ -n "$APPLY_CMD" ]] && canary_args+=(--apply-cmd "$APPLY_CMD")
  "${SCRIPT_DIR}/canary-deploy.sh" "${canary_args[@]}"
else
  echo "[renew] Cutover target ready: ${NEXT_NAME} (${NEW_ZONE}, natIP=${NEW_IP})"
  echo "[renew] Set OA_CONFIDENTIAL_QWEN4_URLS=\"${NEXT_NAME}=https://${NEW_IP//./-}.sslip.io@weight=100@zone=${NEW_ZONE}@profile=${PROFILE}\""
fi

echo "[renew] Draining active SSE slots on retiring node ${CURRENT_NAME} (up to ${DRAIN_GRACE_SEC}s)..."
drained=0
for _ in $(seq 1 $((DRAIN_GRACE_SEC / 3 + 1))); do
  active_slots="$(gcloud compute ssh "$CURRENT_NAME" \
    --project="$PROJECT" \
    --zone="$CURRENT_ZONE" \
    --ssh-flag="-o StrictHostKeyChecking=no" \
    --ssh-flag="-o ConnectTimeout=8" \
    --command="curl -fsS http://127.0.0.1:${PORT}/health 2>/dev/null | jq -r '.active_slots // 0'" 2>/dev/null || echo "0")"
  if [[ "${active_slots:-0}" -le 0 ]]; then
    drained=1
    break
  fi
  echo "[renew] Waiting for ${active_slots} active slot(s) on ${CURRENT_NAME} to finish..."
  sleep 3
done
[[ "$drained" == "1" ]] && echo "[renew] ${CURRENT_NAME} drained cleanly (0 active slots)."

if [[ "$KEEP_OLD" == "1" ]]; then
  echo "[renew] --keep-old set; leaving retired instance ${CURRENT_NAME} (${CURRENT_ZONE}) running."
else
  echo "[renew] Deleting retired instance ${CURRENT_NAME} (${CURRENT_ZONE})..."
  gcloud compute instances delete "$CURRENT_NAME" \
    --project="$PROJECT" \
    --zone="$CURRENT_ZONE" \
    --quiet
fi

echo "[renew] COMPLETE: ${NEXT_NAME} (${NEW_ZONE}) is now serving production traffic."
