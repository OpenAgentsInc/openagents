#!/usr/bin/env bash
# Cloud Run Job entrypoint: Multi-Zone Confidential GPU Fleet Health & Day-5.5 FLEX_START Renewal Controller (OO-10, #14648, #14680).
#
# Executed every 6 hours by Cloud Scheduler (oa-conf-gpu-renew-6h):
#   1. Enumerates all RUNNING Confidential GPU inference VMs (labels.purpose=confidential-inference or oa-conf-(h100|g4)-*).
#   2. Verifies each node's zero-log Caddy HTTPS /health endpoint and age against RENEW_AT_HOURS (default 132h = Day 5.5 of 168h FLEX_START cap).
#   3. Automatically blue-green replaces & drains any node reaching Day 5.5 or failing health checks via renew.sh.
#   4. Restores multi-zone active-active redundancy (MIN_ACTIVE_REPLICAS, default 2) across distinct regions if a replica was lost.
set -euo pipefail

export CLOUDSDK_CORE_DISABLE_PROMPTS=1
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT="${GCP_PROJECT:-openagentsgemini}"
RENEW_AT_HOURS="${RENEW_AT_HOURS:-132}"
MIN_ACTIVE_REPLICAS="${MIN_ACTIVE_REPLICAS:-2}"
MODEL_VARIANT="${MODEL_VARIANT:-q4km-v15}"
TOKEN_SECRET="${HTTPS_TOKEN_SECRET:-oa-confidential-qwen4-token}"
DRY_RUN="${DRY_RUN:-0}"

echo "[fleet-renew] Scanning Confidential GPU fleet in project=${PROJECT} (renew_at_hours=${RENEW_AT_HOURS}, min_replicas=${MIN_ACTIVE_REPLICAS})..."

instances_json="$(gcloud compute instances list \
  --project="$PROJECT" \
  --filter="status=RUNNING AND (labels.purpose=confidential-inference OR name~'^oa-conf-(h100|g4)-')" \
  --format=json)"

bearer_tok="$(gcloud secrets versions access latest --secret="$TOKEN_SECRET" --project="$PROJECT" | tr -d '\r\n')"
if [[ -z "$bearer_tok" ]]; then
  echo "ERROR: Empty token from Secret Manager (${TOKEN_SECRET})" >&2
  exit 1
fi

mapfile -t nodes < <(python3 - "$instances_json" "$RENEW_AT_HOURS" <<'PY'
import datetime, json, sys
items = json.loads(sys.argv[1])
thresh = float(sys.argv[2])
now = datetime.datetime.now(datetime.timezone.utc)
for it in items:
    name = it["name"]
    zone = it["zone"].rsplit("/", 1)[-1]
    mtype = it.get("machineType", "").rsplit("/", 1)[-1]
    profile = it.get("labels", {}).get("profile") or ("g4-sev" if mtype.startswith("g4-") else "h100-tdx")
    nat_ip = ""
    for nic in it.get("networkInterfaces", []):
        for ac in nic.get("accessConfigs", []):
            if ac.get("natIP"):
                nat_ip = ac["natIP"]
                break
    created = datetime.datetime.fromisoformat(it["creationTimestamp"]).astimezone(datetime.timezone.utc)
    age_h = (now - created).total_seconds() / 3600.0
    needs_age = "1" if age_h >= thresh else "0"
    print(f"{name}|{zone}|{profile}|{nat_ip}|{age_h:.2f}|{needs_age}")
PY
)

active_healthy=0
occupied_zones=()

for row in "${nodes[@]}"; do
  [[ -z "$row" ]] && continue
  IFS='|' read -r name zone profile nat_ip age_h needs_age <<<"$row"
  occupied_zones+=("$zone")
  dash_ip="${nat_ip//./-}"
  https_ok="0"
  if [[ -n "$nat_ip" ]]; then
    if curl -fsS --max-time 12 -H "Authorization: Bearer ${bearer_tok}" "https://${dash_ip}.sslip.io/health" >/dev/null 2>&1; then
      https_ok="1"
    fi
  fi
  echo "[fleet-renew] Node ${name} (${zone}, ${profile}, ip=${nat_ip}, age=${age_h}h, https_ok=${https_ok}, needs_age=${needs_age})"

  if [[ "$needs_age" == "1" || "$https_ok" != "1" ]]; then
    echo "[fleet-renew] Triggering replacement for ${name} (${zone}): needs_age=${needs_age} https_ok=${https_ok}"
    if [[ "$DRY_RUN" == "1" ]]; then
      "${SCRIPT_DIR}/renew.sh" --name "$name" --zone "$zone" --profile "$profile" --model-variant "$MODEL_VARIANT" --enable-https --token-secret "$TOKEN_SECRET" --dry-run
    else
      "${SCRIPT_DIR}/renew.sh" --name "$name" --zone "$zone" --profile "$profile" --model-variant "$MODEL_VARIANT" --enable-https --token-secret "$TOKEN_SECRET" --force
      active_healthy=$((active_healthy + 1))
    fi
  else
    active_healthy=$((active_healthy + 1))
  fi
done

unset bearer_tok

if [[ "$active_healthy" -lt "$MIN_ACTIVE_REPLICAS" ]]; then
  missing=$((MIN_ACTIVE_REPLICAS - active_healthy))
  echo "[fleet-renew] Active healthy replicas (${active_healthy}) < target (${MIN_ACTIVE_REPLICAS}); provisioning ${missing} additional replica(s)..."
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
        --bootstrap -- \
        --model-variant "$MODEL_VARIANT" \
        --enable-https \
        --https-token-secret "$TOKEN_SECRET"; then
      "${SCRIPT_DIR}/provision.sh" \
        --profile g4-sev \
        --zones "us-south1-a us-south1-b us-east5-a us-east5-b" \
        --name "oa-conf-g4-auto-$(date -u +%Y%m%d-%H%M)" \
        --project "$PROJECT" \
        --bootstrap -- \
        --model-variant "$MODEL_VARIANT" \
        --enable-https \
        --https-token-secret "$TOKEN_SECRET"
    fi
  fi
fi

echo "[fleet-renew] Fleet check complete (active_healthy=${active_healthy}, min_target=${MIN_ACTIVE_REPLICAS})."
