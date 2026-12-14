#!/usr/bin/env bash
# Idempotent GCP Cloud Monitoring Uptime Check + Alert Policy provisioner for
# OpenAgents Confidential GPU TEE `/health` endpoints (#14680).
#
# Creates/updates masked-Bearer HTTPS uptime checks (`period=60s`, `maskHeaders=true`)
# for every active Confidential Qwen4 replica (`34-10-63-135.sslip.io`, `8-231-45-72.sslip.io`,
# `oa-conf-g4-us-1`, etc.) and wires a CRITICAL AlertPolicy alerting on `/health != 200`.
set -euo pipefail

PROJECT="${GCP_PROJECT:-openagentsgemini}"
TOKEN_SECRET="${HTTPS_TOKEN_SECRET:-oa-confidential-qwen4-token}"
DRY_RUN="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project)      PROJECT="$2"; shift 2 ;;
    --token-secret) TOKEN_SECRET="$2"; shift 2 ;;
    --dry-run)      DRY_RUN="1"; shift ;;
    *)              echo "Unknown flag: $1" >&2; exit 2 ;;
  esac
done

export CLOUDSDK_CONFIG="${CLOUDSDK_CONFIG:-$HOME/work/.secrets/gcloud-sa-config}"

FLEET_JSON="$(gcloud compute instances list \
  --project="$PROJECT" \
  --filter="status=RUNNING AND (labels.purpose=confidential-inference OR name~'^oa-conf-(h100|g4)-')" \
  --format=json)"

if [[ "$DRY_RUN" == "1" ]]; then
  python3 - "$FLEET_JSON" <<'PY'
import json, sys
for it in sorted(json.loads(sys.argv[1]), key=lambda x: x["name"]):
    ip = ""
    for nic in it.get("networkInterfaces", []):
        for ac in nic.get("accessConfigs", []):
            if ac.get("natIP"): ip = ac["natIP"]
    if ip:
        print(f"[dry-run] Would ensure Cloud Monitoring uptime check + alert policy for {it['name']} -> https://{ip.replace('.', '-')}.sslip.io/health")
PY
  exit 0
fi

GCP_ACCESS_TOKEN="$(gcloud auth print-access-token)"
BEARER_TOKEN="$(gcloud secrets versions access latest --secret="$TOKEN_SECRET" --project="$PROJECT" | tr -d '\r\n')"

python3 - "$PROJECT" "$GCP_ACCESS_TOKEN" "$BEARER_TOKEN" "$FLEET_JSON" <<'PY'
import json, sys, urllib.request, urllib.error

project, gcp_tok, bearer_tok, fleet_raw = sys.argv[1:5]
fleet = sorted(json.loads(fleet_raw), key=lambda x: x["name"])

def api(method, url, body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Authorization": f"Bearer {gcp_tok}", "Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode("utf-8"))

base = f"https://monitoring.googleapis.com/v3/projects/{project}"
existing_checks = api("GET", f"{base}/uptimeCheckConfigs?pageSize=200").get("uptimeCheckConfigs", [])
by_display = {c.get("displayName"): c for c in existing_checks}

check_ids = []
active_hosts = []

for it in fleet:
    vm_name = it["name"]
    ip = ""
    for nic in it.get("networkInterfaces", []):
        for ac in nic.get("accessConfigs", []):
            if ac.get("natIP"):
                ip = ac["natIP"]
    if not ip:
        continue
    host = f"{ip.replace('.', '-')}.sslip.io"
    active_hosts.append((vm_name, host))
    display_name = f"OpenAgents Confidential TEE /health ({vm_name})"
    desired = {
        "displayName": display_name,
        "monitoredResource": {
            "type": "uptime_url",
            "labels": {
                "project_id": project,
                "host": host,
            },
        },
        "httpCheck": {
            "requestMethod": "GET",
            "useSsl": True,
            "validateSsl": True,
            "path": "/health",
            "port": 443,
            "headers": {
                "Authorization": f"Bearer {bearer_tok}",
            },
            "maskHeaders": True,
            "acceptedResponseStatusCodes": [{"statusValue": 200}],
        },
        "period": "60s",
        "timeout": "10s",
        "contentMatchers": [
            {
                "content": "\"status\":\"ok\"",
                "matcher": "CONTAINS_STRING",
            }
        ],
        "selectedRegions": ["USA_IOWA", "USA_VIRGINIA", "USA_OREGON"],
        "checkerType": "STATIC_IP_CHECKERS",
        "userLabels": {
            "service": "psionic-qwen4-conf",
            "vm": vm_name,
            "issue": "14680",
        },
    }
    if display_name in by_display:
        cur = by_display[display_name]
        # Note: maskHeaders cannot be re-updated in place once masked if headers are unchanged;
        # recreate cleanly if host changed, otherwise keep existing masked uptimeCheckConfig.
        cur_host = cur.get("monitoredResource", {}).get("labels", {}).get("host")
        if cur_host != host:
            api("DELETE", f"https://monitoring.googleapis.com/v3/{cur['name']}")
            created = api("POST", f"{base}/uptimeCheckConfigs", desired)
            cid = created["name"].rsplit("/", 1)[-1]
            check_ids.append((vm_name, host, cid, "recreated"))
        else:
            cid = cur["name"].rsplit("/", 1)[-1]
            check_ids.append((vm_name, host, cid, "unchanged"))
    else:
        created = api("POST", f"{base}/uptimeCheckConfigs", desired)
        cid = created["name"].rsplit("/", 1)[-1]
        check_ids.append((vm_name, host, cid, "created"))

# Discover email notification channels in project
channels_resp = api("GET", f"{base}/notificationChannels?pageSize=100").get("notificationChannels", [])
email_channels = [c["name"] for c in channels_resp if c.get("type") == "email"]

policy_display = "OpenAgents Confidential TEE /health != 200 (#14680)"
existing_policies = api("GET", f"{base}/alertPolicies?pageSize=200").get("alertPolicies", [])
matching_policy = next((p for p in existing_policies if p.get("displayName") == policy_display), None)

conditions = []
for vm_name, host, cid, _ in check_ids:
    conditions.append({
        "displayName": f"TEE /health != 200 on {vm_name} ({host})",
        "conditionThreshold": {
            "filter": (
                f'resource.type="uptime_url" '
                f'AND metric.type="monitoring.googleapis.com/uptime_check/check_passed" '
                f'AND metric.labels.check_id="{cid}"'
            ),
            "comparison": "COMPARISON_LT",
            "thresholdValue": 1.0,
            "duration": "60s",
            "trigger": {"count": 2},
            "aggregations": [
                {
                    "alignmentPeriod": "60s",
                    "perSeriesAligner": "ALIGN_NEXT_OLDER",
                    "crossSeriesReducer": "REDUCE_COUNT_FALSE",
                    "groupByFields": ["resource.label.host"],
                }
            ],
        },
    })

# Wait: when using REDUCE_COUNT_FALSE, count of failing regions > 1 (`COMPARISON_GT`, `thresholdValue: 1`) triggers alert!
for cond in conditions:
    ct = cond["conditionThreshold"]
    ct["comparison"] = "COMPARISON_GT"
    ct["thresholdValue"] = 1.0
    ct["trigger"] = {"count": 1}

policy_body = {
    "displayName": policy_display,
    "combiner": "OR",
    "conditions": conditions,
    "notificationChannels": email_channels,
    "enabled": True,
    "severity": "CRITICAL",
    "alertStrategy": {"autoClose": "1800s"},
    "documentation": {
        "mimeType": "text/markdown",
        "content": (
            "Confidential GPU TEE `/health` returned `!= 200` or failed TLS/status check across >= 2 regions.\n\n"
            "- Never silently downgrade `--zdr` / `confidential/*` traffic to non-TEE capacity (`#14680`).\n"
            "- Inspect replica status via `scripts/deploy-psionic-conf.sh` and `systemctl status psionic-qwen4-conf.service`."
        ),
    },
}

if matching_policy is not None:
    policy_body["name"] = matching_policy["name"]
    saved = api("PATCH", f"https://monitoring.googleapis.com/v3/{matching_policy['name']}", policy_body)
    policy_action = "updated"
else:
    saved = api("POST", f"{base}/alertPolicies", policy_body)
    policy_action = "created"

print(json.dumps({
    "uptimeChecks": [
        {"vm": vm, "host": h, "checkId": cid, "action": act}
        for vm, h, cid, act in check_ids
    ],
    "alertPolicy": {
        "name": saved["name"],
        "displayName": saved["displayName"],
        "action": policy_action,
        "enabled": saved.get("enabled"),
        "notificationChannelsCount": len(saved.get("notificationChannels", [])),
        "conditionsCount": len(saved.get("conditions", [])),
    },
}, indent=2))
PY
