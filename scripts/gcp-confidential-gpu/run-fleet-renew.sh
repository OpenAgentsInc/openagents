#!/usr/bin/env bash
# Cloud Run Job entrypoint: Multi-Zone Confidential GPU Fleet Health & Day-5.5 FLEX_START Renewal Controller (OO-10, #14648, #14680).
#
# Executed every 6 hours by Cloud Scheduler (oa-conf-gpu-renew-6h):
#   1. Enumerates RUNNING managed Confidential GPU inference VMs (`labels.managed_renew=true` — never touches ad-hoc benchmark VMs).
#   2. Writes GCE JSON metadata to a temp file (avoiding Linux MAX_ARG_STRLEN E2BIG on large startup-script metadata) and fails closed on parse errors.
#   3. Verifies each node's zero-log Caddy HTTPS /health endpoint and age against RENEW_AT_HOURS (default 132h = Day 5.5 of 168h FLEX_START cap).
#   4. Blue-green replaces & drains only nodes reaching Day 5.5 or failing repeated health checks, and caps total managed fleet size at MAX_MANAGED_REPLICAS.
set -euo pipefail

export CLOUDSDK_CORE_DISABLE_PROMPTS=1
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT="${GCP_PROJECT:-openagentsgemini}"
RENEW_AT_HOURS="${RENEW_AT_HOURS:-132}"
MIN_ACTIVE_REPLICAS="${MIN_ACTIVE_REPLICAS:-2}"
MAX_MANAGED_REPLICAS="${MAX_MANAGED_REPLICAS:-3}"
MODEL_VARIANT="${MODEL_VARIANT:-q4km-v15}"
TOKEN_SECRET="${HTTPS_TOKEN_SECRET:-oa-confidential-qwen4-token}"
DRY_RUN="${DRY_RUN:-0}"

tmp_json="$(mktemp)"
tmp_rows="$(mktemp)"
trap 'rm -f "$tmp_json" "$tmp_rows"' EXIT

echo "[fleet-renew] Scanning managed Confidential GPU fleet in project=${PROJECT} (renew_at_hours=${RENEW_AT_HOURS}, min_replicas=${MIN_ACTIVE_REPLICAS}, max_replicas=${MAX_MANAGED_REPLICAS})..."

gcloud compute instances list \
  --project="$PROJECT" \
  --filter="status=RUNNING AND labels.managed_renew=true" \
  --format="json(name,zone,machineType,labels,networkInterfaces,creationTimestamp,status)" > "$tmp_json"

bearer_tok="$(gcloud secrets versions access latest --secret="$TOKEN_SECRET" --project="$PROJECT" | tr -d '\r\n')"
if [[ -z "$bearer_tok" ]]; then
  echo "ERROR: Empty token from Secret Manager (${TOKEN_SECRET})" >&2
  exit 1
fi

python3 - "$tmp_json" "$RENEW_AT_HOURS" > "$tmp_rows" <<'PY'
import datetime, json, sys
with open(sys.argv[1], "r", encoding="utf-8") as f:
    items = json.load(f)
thresh = float(sys.argv[2])
now = datetime.datetime.now(datetime.timezone.utc)
for it in items:
    name = it["name"]
    zone = it["zone"].rsplit("/", 1)[-1]
    mtype = it.get("machineType", "").rsplit("/", 1)[-1]
    labels = it.get("labels") or {}
    profile = labels.get("profile") or ("g4-sev" if mtype.startswith("g4-") else "h100-tdx")
    variant = labels.get("model_variant") or ("blackwell-nvfp4" if profile == "g4-sev" else "")
    nat_ip = ""
    for nic in it.get("networkInterfaces") or []:
        for ac in nic.get("accessConfigs") or []:
            if ac.get("natIP"):
                nat_ip = ac["natIP"]
                break
    created = datetime.datetime.fromisoformat(it["creationTimestamp"]).astimezone(datetime.timezone.utc)
    age_h = (now - created).total_seconds() / 3600.0
    needs_age = "1" if age_h >= thresh else "0"
    print(f"{name}|{zone}|{profile}|{variant}|{nat_ip}|{age_h:.2f}|{needs_age}")
PY

nodes=()
while IFS= read -r line; do
  [[ -n "$line" ]] && nodes+=("$line")
done < "$tmp_rows"
total_managed=0
active_healthy=0
occupied_zones=()

for row in "${nodes[@]+"${nodes[@]}"}"; do
  [[ -z "$row" ]] && continue
  total_managed=$((total_managed + 1))
  IFS='|' read -r name zone profile node_variant nat_ip age_h needs_age <<<"$row"
  effective_variant="${node_variant:-$MODEL_VARIANT}"
  occupied_zones+=("$zone")
  dash_ip="${nat_ip//./-}"
  https_ok="0"
  if [[ -n "$nat_ip" ]]; then
    for _try in 1 2 3; do
      if curl -fsS --max-time 12 -H "Authorization: Bearer ${bearer_tok}" "https://${dash_ip}.sslip.io/health" >/dev/null 2>&1; then
        https_ok="1"
        break
      fi
      sleep 3
    done
  fi
  echo "[fleet-renew] Node ${name} (${zone}, ${profile}, variant=${effective_variant}, ip=${nat_ip}, age=${age_h}h, https_ok=${https_ok}, needs_age=${needs_age})"

  if [[ "$needs_age" == "1" || "$https_ok" != "1" ]]; then
    echo "[fleet-renew] Triggering replacement for ${name} (${zone}): needs_age=${needs_age} https_ok=${https_ok}"
    if [[ "$DRY_RUN" == "1" ]]; then
      "${SCRIPT_DIR}/renew.sh" --name "$name" --zone "$zone" --profile "$profile" --model-variant "$effective_variant" --enable-https --token-secret "$TOKEN_SECRET" --dry-run
    else
      "${SCRIPT_DIR}/renew.sh" --name "$name" --zone "$zone" --profile "$profile" --model-variant "$effective_variant" --enable-https --token-secret "$TOKEN_SECRET" --force
      active_healthy=$((active_healthy + 1))
    fi
  else
    active_healthy=$((active_healthy + 1))
  fi
done

unset bearer_tok

if [[ "$active_healthy" -lt "$MIN_ACTIVE_REPLICAS" ]]; then
  if [[ "$total_managed" -ge "$MAX_MANAGED_REPLICAS" ]]; then
    echo "WARNING: active_healthy=${active_healthy} < min=${MIN_ACTIVE_REPLICAS}, but total_managed=${total_managed} >= max=${MAX_MANAGED_REPLICAS}; refusing to spawn extra VMs." >&2
    exit 1
  fi
  missing=$((MIN_ACTIVE_REPLICAS - active_healthy))
  echo "[fleet-renew] Active healthy replicas (${active_healthy}) < target (${MIN_ACTIVE_REPLICAS}); provisioning 1 replica this cycle (missing=${missing})..."
  candidate_zones=()
  for z in us-central1-a us-east5-a europe-west4-c; do
    skip=0
    for oz in "${occupied_zones[@]+"${occupied_zones[@]}"}"; do
      [[ "$oz" == "$z" ]] && skip=1
    done
    [[ "$skip" == "0" ]] && candidate_zones+=("$z")
  done
  [[ "${#candidate_zones[@]}" -eq 0 ]] && candidate_zones=("us-east5-a" "us-central1-a")

  new_name="oa-conf-h100-auto-$(date -u +%Y%m%d-%H%M)"
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "[fleet-renew] DRY-RUN: would provision ${new_name} across zones (${candidate_zones[*]})"
  else
    if ! "${SCRIPT_DIR}/provision.sh" \
        --profile h100-tdx \
        --zones "${candidate_zones[*]}" \
        --name "$new_name" \
        --project "$PROJECT" \
        --managed-renew \
        --cleanup-on-failure \
        --bootstrap -- \
        --model-variant blackwell-nvfp4 \
        --enable-https \
        --https-token-secret "$TOKEN_SECRET"; then
      "${SCRIPT_DIR}/provision.sh" \
        --profile g4-sev \
        --zones "us-south1-a us-south1-b us-east5-a us-east5-b" \
        --name "oa-conf-g4-auto-$(date -u +%Y%m%d-%H%M)" \
        --project "$PROJECT" \
        --managed-renew \
        --cleanup-on-failure \
        --bootstrap -- \
        --model-variant blackwell-nvfp4 \
        --enable-https \
        --https-token-secret "$TOKEN_SECRET"
    fi
  fi
fi

echo "[fleet-renew] Fleet check complete (active_healthy=${active_healthy}, total_managed=${total_managed}, min_target=${MIN_ACTIVE_REPLICAS})."
