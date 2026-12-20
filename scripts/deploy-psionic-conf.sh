#!/usr/bin/env bash
# Zero-Downtime N+1 Rolling Upgrade Script for OpenAgents Confidential GPU TEE Replicas (#14680).
#
# Safeguards enforced on every deploy:
#   1. Sibling Quorum Gate: verifies >= 1 healthy sibling TEE replica in the pool returns
#      HTTP 200 (status=ok) BEFORE touching the target replica (refuses to drain the last node!).
#   2. Zero-Reload Caddy Drain Gate: touches /etc/openagents/qwen4.drain so new /health and
#      /v1/chat/completions probes return HTTP 503 (triggering instant oaFleetRouter failover)
#      while already-active SSE streams finish cleanly until active_slots == 0.
#   3. Versioned Release Staging: installs candidate binary + .ptxb into /opt/psionic/releases/<ver>/
#      and flips /mnt/nvme/bin symlinks atomically via mv -Tf (never overwrites an active binary).
#   4. Controlled systemd Lock Cycle: temporarily unlocks 10-prod-lock.conf (RefuseManualStop=yes)
#      under an EXIT trap, restarts the target unit, and immediately restores 10-prod-lock.conf.
#   5. Loopback Health + Streaming SSE Smoke Test: verifies local /health == 200 (zdr=true) AND
#      a real streaming /v1/chat/completions turn (non-empty content/thinking + usage tokens),
#      automatically rolling back to the previous release if either check fails.
#   6. Undrain & External Verification: removes /etc/openagents/qwen4.drain and verifies external
#      HTTPS /health == 200 + X-OpenAgents-Served-Tier: confidential + RefuseManualStop=yes.
#
# Usage:
#   scripts/deploy-psionic-conf.sh --target oa-conf-h100-us-2 [--binary ./psionic-qwen4-serve] [--kernels ./qwen4-kernels-cuda.ptxb]
#   scripts/deploy-psionic-conf.sh --roll-all --version v2026.12.14
set -euo pipefail

PROJECT="${GCP_PROJECT:-openagentsgemini}"
TARGET_HOST=""
TARGET_ZONE=""
ROLL_ALL="0"
SERVICE_UNIT="psionic-qwen4-conf.service"
SERVE_PORT="8093"
SMOKE_MODEL="qwen4-35b-a3b"
RELEASE_VERSION=""
LOCAL_BINARY=""
LOCAL_KERNELS=""
GCS_PREFIX=""
POOL_URLS_RAW="${OA_CONFIDENTIAL_QWEN4_URLS:-}"
AUTH_TOKEN="${OA_CONFIDENTIAL_QWEN4_TOKEN:-}"
TOKEN_SECRET="oa-confidential-qwen4-token"
DRAIN_TIMEOUT_SEC="90"
ROUTER_PROPAGATION_SEC="6"
DRY_RUN="0"
BIN_NAME=""
PTXB_NAME=""
DRAIN_BASENAME=""
DRAIN_MATCHER=""

usage() {
  cat <<'EOF'
Usage: scripts/deploy-psionic-conf.sh [options]

Target selection (one required):
  --target HOST                 Target Confidential GPU VM name (e.g. oa-conf-h100-us-2)
  --roll-all                    Roll sequentially across every RUNNING Confidential Qwen4 VM in the pool

Options:
  --zone ZONE                   GCE zone for --target (auto-discovered if omitted)
  --project PROJECT             GCP project ID (default: openagentsgemini)
  --service UNIT                systemd unit to roll (default: psionic-qwen4-conf.service)
  --port PORT                   Loopback port on target VM (default: 8093)
  --model MODEL                 Model ID for streaming smoke test (default: qwen4-35b-a3b)
  --version VER                 Version directory name under /opt/psionic/releases/<VER>/
  --binary PATH                 Local candidate binary (default: re-stage current VM binary)
  --kernels PATH                Local candidate .ptxb bundle (default: re-stage current VM .ptxb)
  --gcs-prefix URI              GCS directory containing <bin> and <ptxb> (pulled directly on VM at GCE speed)
  --pool-urls CSV               Explicit comma-separated TEE replica URLs or oaFleetRouter specs
  --token-secret SECRET         Secret Manager secret for Caddy bearer token (default: oa-confidential-qwen4-token)
  --drain-timeout-sec SEC       Max seconds to wait for active_slots == 0 (default: 90)
  --router-propagation-sec SEC  Wait after 503 drain before checking active_slots (default: 6)
  --dry-run                     Validate inputs and print planned rollout steps without mutating VMs
  -h, --help                    Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target)                 TARGET_HOST="$2"; shift 2 ;;
    --zone)                   TARGET_ZONE="$2"; shift 2 ;;
    --roll-all)               ROLL_ALL="1"; shift ;;
    --project)                PROJECT="$2"; shift 2 ;;
    --service)                SERVICE_UNIT="$2"; shift 2 ;;
    --port)                   SERVE_PORT="$2"; shift 2 ;;
    --model)                  SMOKE_MODEL="$2"; shift 2 ;;
    --version)                RELEASE_VERSION="$2"; shift 2 ;;
    --binary)                 LOCAL_BINARY="$2"; shift 2 ;;
    --kernels)                LOCAL_KERNELS="$2"; shift 2 ;;
    --gcs-prefix)             GCS_PREFIX="${2%/}"; shift 2 ;;
    --pool-urls)              POOL_URLS_RAW="$2"; shift 2 ;;
    --token-secret)           TOKEN_SECRET="$2"; shift 2 ;;
    --drain-timeout-sec)      DRAIN_TIMEOUT_SEC="$2"; shift 2 ;;
    --router-propagation-sec) ROUTER_PROPAGATION_SEC="$2"; shift 2 ;;
    --dry-run)                DRY_RUN="1"; shift ;;
    -h|--help)                usage; exit 0 ;;
    *)                        echo "Unknown flag: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "$TARGET_HOST" && "$ROLL_ALL" != "1" ]]; then
  echo "ERROR: Specify --target <vm-name> or --roll-all" >&2
  exit 2
fi
if [[ -n "$TARGET_HOST" && "$ROLL_ALL" == "1" ]]; then
  echo "ERROR: --target and --roll-all are mutually exclusive" >&2
  exit 2
fi
if [[ -n "$LOCAL_BINARY" && ! -f "$LOCAL_BINARY" ]]; then
  echo "ERROR: --binary file not found: $LOCAL_BINARY" >&2
  exit 2
fi
if [[ -n "$LOCAL_KERNELS" && ! -f "$LOCAL_KERNELS" ]]; then
  echo "ERROR: --kernels file not found: $LOCAL_KERNELS" >&2
  exit 2
fi

export CLOUDSDK_CONFIG="${CLOUDSDK_CONFIG:-$HOME/work/.secrets/gcloud-sa-config}"

if [[ -z "$BIN_NAME" ]]; then
  if [[ "$SERVICE_UNIT" == *inkling* ]]; then
    BIN_NAME="psionic-inkling-serve"
    PTXB_NAME="inkling-kernels-cuda.ptxb"
    DRAIN_BASENAME="inkling-${SERVE_PORT}.drain"
    DRAIN_MATCHER="draining_inkling_${SERVE_PORT}"
  elif [[ "$SERVICE_UNIT" == *glimmer* ]]; then
    BIN_NAME="psionic-glimmer-serve"
    PTXB_NAME="glimmer-kernels-cuda.ptxb"
    DRAIN_BASENAME="glimmer-${SERVE_PORT}.drain"
    DRAIN_MATCHER="draining_glimmer_${SERVE_PORT}"
  else
    BIN_NAME="psionic-qwen4-serve"
    PTXB_NAME="qwen4-kernels-cuda.ptxb"
    DRAIN_BASENAME="qwen4.drain"
    DRAIN_MATCHER="draining"
  fi
fi

if [[ -z "$RELEASE_VERSION" ]]; then
  RELEASE_VERSION="rel-$(date -u +%Y%m%dT%H%M%SZ)"
fi

discover_fleet_json() {
  local flt="status=RUNNING AND (labels.purpose=confidential-inference OR name~'^oa-conf-(h100|g4)-') AND NOT name~'^oa-conf-(glimmer|ds41)-'"
  if [[ "$SERVICE_UNIT" == *glimmer* ]]; then
    flt="status=RUNNING AND (labels.engine=glimmer OR name~'^oa-conf-glimmer-')"
  fi
  gcloud compute instances list \
    --project="$PROJECT" \
    --filter="$flt" \
    --format=json
}

if [[ "$DRY_RUN" == "1" ]]; then
  echo "[deploy-psionic-conf] DRY-RUN release=${RELEASE_VERSION} project=${PROJECT} service=${SERVICE_UNIT} port=${SERVE_PORT} bin=${BIN_NAME}"
  echo "  target=${TARGET_HOST:-<all-running-confidential-replicas>} zone=${TARGET_ZONE:-<auto>}"
  echo "  step 1: verify >= 1 sibling TEE replica returns HTTP 200 on /health (refuse if last healthy replica)"
  echo "  step 2: ensure zero-reload Caddy @${DRAIN_MATCHER} file matcher, touch /etc/openagents/${DRAIN_BASENAME} -> HTTP 503, wait ${ROUTER_PROPAGATION_SEC}s + active_slots==0 (timeout ${DRAIN_TIMEOUT_SEC}s)"
  echo "  step 3: stage candidate (${BIN_NAME}, ${PTXB_NAME}) into /opt/psionic/releases/${RELEASE_VERSION}/ and atomically flip /mnt/nvme/bin symlinks"
  echo "  step 4: controlled unlock /etc/systemd/system/${SERVICE_UNIT}.d/10-prod-lock.conf -> restart -> restore RefuseManualStop=yes"
  echo "  step 5: verify http://127.0.0.1:${SERVE_PORT}/health == 200 (zdr=true) + streaming /v1/chat/completions smoke test (auto-rollback on failure)"
  echo "  step 6: rm -f /etc/openagents/${DRAIN_BASENAME} and verify external HTTPS /health == 200 + RefuseManualStop=yes"
  exit 0
fi

if [[ -z "$AUTH_TOKEN" ]]; then
  AUTH_TOKEN="$(gcloud secrets versions access latest --secret="$TOKEN_SECRET" --project="$PROJECT" | tr -d '\r\n')"
fi
if [[ -z "$AUTH_TOKEN" ]]; then
  echo "ERROR: Empty bearer token from Secret Manager (${TOKEN_SECRET})" >&2
  exit 1
fi

FLEET_JSON="$(discover_fleet_json)"

resolve_pool_urls() {
  if [[ -n "$POOL_URLS_RAW" ]]; then
    python3 - "$POOL_URLS_RAW" <<'PY'
import sys
raw = sys.argv[1]
for part in raw.split(","):
    part = part.strip()
    if not part:
        continue
    if "=" in part and ("://" not in part or part.index("=") < part.index("://")):
        part = part.split("=", 1)[1].strip()
    url = part.split("@", 1)[0].strip().rstrip("/")
    if url.endswith("/v1/chat/completions"):
        url = url[:-len("/v1/chat/completions")]
    if url:
        print(url)
PY
  else
    python3 - "$FLEET_JSON" <<'PY'
import json, sys
for it in sorted(json.loads(sys.argv[1]), key=lambda x: x["name"]):
    ip = ""
    for nic in it.get("networkInterfaces", []):
        for ac in nic.get("accessConfigs", []):
            if ac.get("natIP"):
                ip = ac["natIP"]
    if ip:
        print(f"https://{ip.replace('.', '-')}.sslip.io")
PY
  fi
}

POOL_URLS=()
while IFS= read -r _u; do
  [[ -n "$_u" ]] && POOL_URLS+=("$_u")
done < <(resolve_pool_urls)

resolve_host_meta() {
  local host="$1"
  python3 - "$FLEET_JSON" "$host" <<'PY'
import json, sys
items = json.loads(sys.argv[1])
target = sys.argv[2]
for it in items:
    if it.get("name") == target:
        zone = it["zone"].rsplit("/", 1)[-1]
        ip = ""
        for nic in it.get("networkInterfaces", []):
            for ac in nic.get("accessConfigs", []):
                if ac.get("natIP"):
                    ip = ac["natIP"]
        url = f"https://{ip.replace('.', '-')}.sslip.io" if ip else ""
        print(f"{zone}|{ip}|{url}")
        sys.exit(0)
sys.exit(1)
PY
}

probe_external_health() {
  local base_url="$1"
  python3 - "$base_url" "$AUTH_TOKEN" <<'PY'
import json, sys, urllib.request, urllib.error
url = sys.argv[1].rstrip("/") + "/health"
tok = sys.argv[2]
req = urllib.request.Request(url, headers={"Authorization": f"Bearer {tok}", "Accept": "application/json"})
try:
    with urllib.request.urlopen(req, timeout=8) as resp:
        body = resp.read().decode("utf-8", errors="replace")
        tier = resp.headers.get("X-OpenAgents-Served-Tier", "")
        data = json.loads(body)
        ok = resp.status == 200 and str(data.get("status", "")).lower() in ("ok", "ready", "healthy")
        print(f"{resp.status}|{'ok' if ok else 'bad'}|{tier}|{data.get('active_slots', 0)}")
except urllib.error.HTTPError as e:
    print(f"{e.code}|http_err||0")
except Exception as e:
    print(f"0|unreachable:{type(e).__name__}||0")
PY
}

roll_single_host() {
  local host="$1"
  local explicit_zone="$2"

  local meta=""
  if meta="$(resolve_host_meta "$host")"; then
    :
  elif [[ -n "$explicit_zone" ]]; then
    local ip
    ip="$(gcloud compute instances describe "$host" --project="$PROJECT" --zone="$explicit_zone" --format='value(networkInterfaces[0].accessConfigs[0].natIP)')"
    meta="${explicit_zone}|${ip}|https://${ip//./-}.sslip.io"
  else
    echo "ERROR: Could not resolve RUNNING Confidential VM '${host}' in project ${PROJECT}" >&2
    return 1
  fi

  local zone="${meta%%|*}"
  local rest="${meta#*|}"
  local ip="${rest%%|*}"
  local target_url="${rest#*|}"
  [[ -n "$explicit_zone" ]] && zone="$explicit_zone"

  echo "=================================================================="
  echo "[deploy-psionic-conf] Target: ${host} (${zone}, ${target_url}) -> release ${RELEASE_VERSION}"
  echo "=================================================================="

  # 1. Sibling Quorum Gate: require >= 1 OTHER healthy TEE replica before draining target!
  local healthy_siblings=0
  local healthy_sibling_list=()
  for u in "${POOL_URLS[@]}"; do
    u="${u%/}"
    [[ "$u" == "$target_url" ]] && continue
    local p
    p="$(probe_external_health "$u")"
    local code="${p%%|*}"
    local st_rest="${p#*|}"
    local st="${st_rest%%|*}"
    echo "[deploy-psionic-conf] Sibling probe ${u}/health -> HTTP ${code} (${st})"
    if [[ "$code" == "200" && "$st" == "ok" ]]; then
      healthy_siblings=$((healthy_siblings + 1))
      healthy_sibling_list+=("$u")
    fi
  done

  if [[ "$healthy_siblings" -lt 1 ]]; then
    echo "ERROR: [QUORUM REFUSAL] 0 healthy sibling TEE replicas found in pool (${POOL_URLS[*]})." >&2
    echo "Refusing to drain ${host} (${target_url}) because doing so would cause HTTP 502/503 on live --zdr traffic!" >&2
    return 1
  fi
  echo "[deploy-psionic-conf] Quorum OK: ${healthy_siblings} healthy sibling replica(s): ${healthy_sibling_list[*]}"

  # Upload candidate artifacts if local paths were supplied.
  local remote_stage_dir="/tmp/oa-deploy-stage-${RELEASE_VERSION}"
  gcloud compute ssh "$host" --project="$PROJECT" --zone="$zone" --tunnel-through-iap \
    --ssh-flag="-o StrictHostKeyChecking=no" \
    --command="rm -rf ${remote_stage_dir} && mkdir -p ${remote_stage_dir}" </dev/null

  local has_uploaded_bin="0"
  local has_uploaded_ptxb="0"
  if [[ -n "$GCS_PREFIX" ]]; then
    echo "[deploy-psionic-conf] Pulling candidate artifacts from ${GCS_PREFIX}/ directly on ${host}..."
    gcloud compute ssh "$host" --project="$PROJECT" --zone="$zone" --tunnel-through-iap \
      --ssh-flag="-o StrictHostKeyChecking=no" \
      --command="gsutil -q -m cp '${GCS_PREFIX}/${BIN_NAME}' '${GCS_PREFIX}/${PTXB_NAME}' '${remote_stage_dir}/' && chmod +x '${remote_stage_dir}/${BIN_NAME}'" </dev/null
    has_uploaded_bin="1"
    has_uploaded_ptxb="1"
  fi
  if [[ -n "$LOCAL_BINARY" ]]; then
    echo "[deploy-psionic-conf] Uploading candidate binary ${LOCAL_BINARY} -> ${host}:${remote_stage_dir}/${BIN_NAME}"
    gcloud compute scp "$LOCAL_BINARY" "${host}:${remote_stage_dir}/${BIN_NAME}" \
      --project="$PROJECT" --zone="$zone" --tunnel-through-iap --quiet
    has_uploaded_bin="1"
  fi
  if [[ -n "$LOCAL_KERNELS" ]]; then
    echo "[deploy-psionic-conf] Uploading candidate kernels ${LOCAL_KERNELS} -> ${host}:${remote_stage_dir}/${PTXB_NAME}"
    gcloud compute scp "$LOCAL_KERNELS" "${host}:${remote_stage_dir}/${PTXB_NAME}" \
      --project="$PROJECT" --zone="$zone" --tunnel-through-iap --quiet
    has_uploaded_ptxb="1"
  fi

  # Steps 2..6 run atomically on the target VM with an EXIT trap guaranteeing 10-prod-lock.conf restoration & undrain on rollback.
  gcloud compute ssh "$host" --project="$PROJECT" --zone="$zone" --tunnel-through-iap \
    --ssh-flag="-o StrictHostKeyChecking=no" \
    --ssh-flag="-o ServerAliveInterval=15" \
    --command="sudo env \
      OA_DEPLOY_VERSION='${RELEASE_VERSION}' \
      OA_SERVICE_UNIT='${SERVICE_UNIT}' \
      OA_SERVE_PORT='${SERVE_PORT}' \
      OA_SMOKE_MODEL='${SMOKE_MODEL}' \
      OA_BIN_NAME='${BIN_NAME}' \
      OA_PTXB_NAME='${PTXB_NAME}' \
      OA_DRAIN_BASENAME='${DRAIN_BASENAME}' \
      OA_DRAIN_MATCHER='${DRAIN_MATCHER}' \
      OA_STAGE_DIR='${remote_stage_dir}' \
      OA_HAS_BIN='${has_uploaded_bin}' \
      OA_HAS_PTXB='${has_uploaded_ptxb}' \
      OA_DRAIN_TIMEOUT_SEC='${DRAIN_TIMEOUT_SEC}' \
      OA_ROUTER_PROPAGATION_SEC='${ROUTER_PROPAGATION_SEC}' \
      OA_DASH_HOST='${ip//./-}.sslip.io' \
      bash -s" <<'REMOTEEOF'
set -euo pipefail

LOCK_DIR="/etc/systemd/system/${OA_SERVICE_UNIT}.d"
LOCK_FILE="${LOCK_DIR}/10-prod-lock.conf"
DRAIN_DIR="/etc/openagents"
DRAIN_FILE="${DRAIN_DIR}/${OA_DRAIN_BASENAME}"
REL_ROOT="/opt/psionic/releases"
NEW_REL_DIR="${REL_ROOT}/${OA_DEPLOY_VERSION}"
BIN_LINK="/mnt/nvme/bin/${OA_BIN_NAME}"
PTXB_LINK="/mnt/nvme/bin/${OA_PTXB_NAME}"

restore_lock() {
  mkdir -p "$LOCK_DIR"
  cat > "$LOCK_FILE" <<'LOCKEOF'
[Unit]
RefuseManualStop=yes
LOCKEOF
  # Ensure base unit file does not duplicate RefuseManualStop so drop-in governs cleanly.
  if [[ -f "/etc/systemd/system/${OA_SERVICE_UNIT}" ]] && grep -q '^RefuseManualStop=yes' "/etc/systemd/system/${OA_SERVICE_UNIT}"; then
    sed -i '/^RefuseManualStop=yes$/d' "/etc/systemd/system/${OA_SERVICE_UNIT}"
  fi
  systemctl daemon-reload
}

cleanup_on_exit() {
  local rc=$?
  restore_lock || true
  rm -rf "${OA_STAGE_DIR}" || true
  if [[ $rc -ne 0 ]]; then
    echo "[remote] Deploy exited with rc=${rc}; removing drain file if local backend is healthy..." >&2
    if curl -fsS --max-time 4 "http://127.0.0.1:${OA_SERVE_PORT}/health" >/dev/null 2>&1; then
      rm -f "$DRAIN_FILE" || true
    fi
  fi
}
trap cleanup_on_exit EXIT

mkdir -p "$DRAIN_DIR" "$REL_ROOT"
chmod 0755 "$DRAIN_DIR"

# 2a. Ensure Caddyfile has zero-reload @draining file matcher on target site block (if proxied by Caddy).
if grep -q "reverse_proxy 127\.0\.0\.1:${OA_SERVE_PORT} " /etc/caddy/Caddyfile && ! grep -qF "${OA_DRAIN_BASENAME}" /etc/caddy/Caddyfile; then
  echo "[remote] Installing zero-reload @${OA_DRAIN_MATCHER} matcher into /etc/caddy/Caddyfile..."
  python3 - "${OA_DASH_HOST}" "${OA_SERVE_PORT}" "${OA_DRAIN_BASENAME}" "${OA_DRAIN_MATCHER}" <<'PY'
import pathlib, shutil, sys
dash_host, port, drain_name, matcher = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
p = pathlib.Path("/etc/caddy/Caddyfile")
src = p.read_text(encoding="utf-8")
needle = f"reverse_proxy 127.0.0.1:{port} {{"
drain_block = f"""@{matcher} {{
\t\t\tpath /health /v1/chat/completions /v1/completions
\t\t\tfile {{
\t\t\t\troot /etc/openagents
\t\t\t\ttry_files {drain_name}
\t\t\t}}
\t\t}}
\t\thandle @{matcher} {{
\t\t\theader Content-Type "application/json"
\t\t\trespond `{{"status":"draining","code":"draining"}}` 503
\t\t}}
\t\t""" + needle
if needle not in src:
    raise SystemExit(f"Could not find '{needle}' in /etc/caddy/Caddyfile")
patched = src.replace(needle, drain_block, 1)
tmp = p.with_suffix(".tmp")
tmp.write_text(patched, encoding="utf-8")
tmp.chmod(0o600)
shutil.chown(tmp, user="caddy", group="caddy")
tmp.replace(p)
PY
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
  # Wait for idle slots before one-time Caddyfile upgrade; subsequent deploys never touch caddy.service!
  python3 - "${OA_SERVE_PORT}" <<'PY'
import json, sys, time, urllib.request
port = sys.argv[1]
deadline = time.time() + 30
while time.time() < deadline:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=3) as r:
            d = json.loads(r.read().decode())
            if int(d.get("active_slots", 0)) == 0:
                break
    except Exception:
        break
    time.sleep(0.5)
PY
  systemctl restart caddy
fi

# 2b. Mark replica draining (atomic touch -> Caddy immediately answers 503 on new probes while active SSE streams finish).
install -m 0644 /dev/null "$DRAIN_FILE"
echo "[remote] Drain active (${DRAIN_FILE}); waiting ${OA_ROUTER_PROPAGATION_SEC}s for fleet router propagation..."
python3 -c "import time,sys; time.sleep(float(sys.argv[1]))" "${OA_ROUTER_PROPAGATION_SEC}"

echo "[remote] Waiting up to ${OA_DRAIN_TIMEOUT_SEC}s for active_slots == 0 on 127.0.0.1:${OA_SERVE_PORT}..."
python3 - "${OA_SERVE_PORT}" "${OA_DRAIN_TIMEOUT_SEC}" <<'PY'
import json, sys, time, urllib.request
port = sys.argv[1]
timeout_s = float(sys.argv[2])
deadline = time.time() + timeout_s
while True:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=4) as r:
            d = json.loads(r.read().decode("utf-8", errors="replace"))
            active = int(d.get("active_slots", 0))
            queued = int(d.get("queued_requests", 0))
            if active == 0 and queued == 0:
                print(f"[remote] Drain complete: active_slots=0 queued_requests=0")
                sys.exit(0)
            print(f"[remote] Draining in-flight turns: active_slots={active} queued_requests={queued}...")
    except Exception as exc:
        print(f"[remote] Local health unreachable during drain ({exc}); proceeding.")
        sys.exit(0)
    if time.time() >= deadline:
        print("ERROR: Timed out waiting for active_slots == 0", file=sys.stderr)
        sys.exit(1)
    time.sleep(1.0)
PY

# 3. Stage candidate binary + kernels into /opt/psionic/releases/<version>/ without mutating running inode.
CUR_BIN_REAL="$(readlink -f "$BIN_LINK")"
CUR_PTXB_REAL="$(readlink -f "$PTXB_LINK")"

# Preserve a baseline release directory if /mnt/nvme/bin still holds regular files instead of symlinks.
if [[ ! -L "$BIN_LINK" || ! -L "$PTXB_LINK" ]]; then
  BASE_DIR="${REL_ROOT}/baseline-initial"
  mkdir -p "$BASE_DIR"
  [[ ! -f "${BASE_DIR}/${OA_BIN_NAME}" ]] && cp -f "$CUR_BIN_REAL" "${BASE_DIR}/${OA_BIN_NAME}"
  [[ ! -f "${BASE_DIR}/${OA_PTXB_NAME}" ]] && cp -f "$CUR_PTXB_REAL" "${BASE_DIR}/${OA_PTXB_NAME}"
  chmod 0755 "${BASE_DIR}/${OA_BIN_NAME}"
  chmod 0644 "${BASE_DIR}/${OA_PTXB_NAME}"
  CUR_BIN_REAL="${BASE_DIR}/${OA_BIN_NAME}"
  CUR_PTXB_REAL="${BASE_DIR}/${OA_PTXB_NAME}"
fi

mkdir -p "$NEW_REL_DIR"
if [[ "$OA_HAS_BIN" == "1" ]]; then
  install -m 0755 "${OA_STAGE_DIR}/${OA_BIN_NAME}" "${NEW_REL_DIR}/${OA_BIN_NAME}"
else
  install -m 0755 "$CUR_BIN_REAL" "${NEW_REL_DIR}/${OA_BIN_NAME}"
fi

if [[ "$OA_HAS_PTXB" == "1" ]]; then
  install -m 0644 "${OA_STAGE_DIR}/${OA_PTXB_NAME}" "${NEW_REL_DIR}/${OA_PTXB_NAME}"
else
  install -m 0644 "$CUR_PTXB_REAL" "${NEW_REL_DIR}/${OA_PTXB_NAME}"
fi

(cd "$NEW_REL_DIR" && sha256sum "${OA_BIN_NAME}" "${OA_PTXB_NAME}" > SHA256SUMS)
echo "[remote] Staged versioned release ${NEW_REL_DIR}:"
cat "${NEW_REL_DIR}/SHA256SUMS"

atomic_flip_links() {
  local bin_target="$1"
  local ptxb_target="$2"
  ln -sfn "$bin_target" "${BIN_LINK}.next"
  mv -Tf "${BIN_LINK}.next" "$BIN_LINK"
  ln -sfn "$ptxb_target" "${PTXB_LINK}.next"
  mv -Tf "${PTXB_LINK}.next" "$PTXB_LINK"
}

controlled_restart() {
  rm -f "$LOCK_FILE"
  if [[ -f "/etc/systemd/system/${OA_SERVICE_UNIT}" ]] && grep -q '^RefuseManualStop=yes' "/etc/systemd/system/${OA_SERVICE_UNIT}"; then
    sed -i '/^RefuseManualStop=yes$/d' "/etc/systemd/system/${OA_SERVICE_UNIT}"
  fi
  systemctl daemon-reload
  systemctl restart "${OA_SERVICE_UNIT}"
  restore_lock
}

verify_local_health_and_stream() {
  python3 - "${OA_SERVE_PORT}" "${OA_SMOKE_MODEL}" <<'PY'
import json, sys, time, urllib.request

port, model = sys.argv[1], sys.argv[2]
base = f"http://127.0.0.1:{port}"

# A) Wait up to 60s for /health == 200 with status=ok & zdr=true
deadline = time.time() + 60.0
health_json = None
while time.time() < deadline:
    try:
        with urllib.request.urlopen(f"{base}/health", timeout=4) as r:
            if r.status == 200:
                d = json.loads(r.read().decode("utf-8", errors="replace"))
                if str(d.get("status", "")).lower() in ("ok", "ready", "healthy") and d.get("zdr") is True:
                    health_json = d
                    break
    except Exception:
        pass
    time.sleep(1.0)

if health_json is None:
    print("ERROR: Timed out waiting for loopback /health == 200 (status=ok, zdr=true)", file=sys.stderr)
    sys.exit(1)

# B) Real SSE streaming /v1/chat/completions smoke test checking content/thinking + token usage
payload = json.dumps({
    "model": model,
    "stream": True,
    "stream_options": {"include_usage": True},
    "max_tokens": 24,
    "temperature": 0,
    "messages": [
        {"role": "user", "content": "Reply with the exact word READY."}
    ],
}).encode("utf-8")

req = urllib.request.Request(
    f"{base}/v1/chat/completions",
    data=payload,
    headers={"Content-Type": "application/json", "Accept": "text/event-stream"},
    method="POST",
)

text_parts = []
thinking_parts = []
prompt_toks = 0
comp_toks = 0
saw_done = False

with urllib.request.urlopen(req, timeout=30) as resp:
    if resp.status != 200:
        raise RuntimeError(f"Smoke stream HTTP {resp.status}")
    for raw_line in resp:
        line = raw_line.decode("utf-8", errors="replace").strip()
        if not line.startswith("data:"):
            continue
        data_str = line[5:].strip()
        if data_str == "[DONE]":
            saw_done = True
            break
        frame = json.loads(data_str)
        for ch in frame.get("choices") or []:
            delta = ch.get("delta") or {}
            if delta.get("content"):
                text_parts.append(str(delta["content"]))
            if delta.get("reasoning_content"):
                thinking_parts.append(str(delta["reasoning_content"]))
            if delta.get("thinking"):
                thinking_parts.append(str(delta["thinking"]))
        usage = frame.get("usage")
        if isinstance(usage, dict):
            prompt_toks = max(prompt_toks, int(usage.get("prompt_tokens") or 0))
            comp_toks = max(comp_toks, int(usage.get("completion_tokens") or 0))

combined_len = len("".join(text_parts).strip()) + len("".join(thinking_parts).strip())
if not saw_done or combined_len == 0 or comp_toks <= 0:
    print(
        f"ERROR: Streaming smoke test failed: saw_done={saw_done} combined_len={combined_len} comp_toks={comp_toks}",
        file=sys.stderr,
    )
    sys.exit(1)

print(
    json.dumps({
        "smoke_ok": True,
        "model": health_json.get("model"),
        "zdr": health_json.get("zdr"),
        "prompt_tokens": prompt_toks,
        "completion_tokens": comp_toks,
        "content_preview": "".join(text_parts).strip()[:48],
        "thinking_chars": len("".join(thinking_parts)),
    })
)
PY
}

atomic_flip_links "${NEW_REL_DIR}/${OA_BIN_NAME}" "${NEW_REL_DIR}/${OA_PTXB_NAME}"
echo "[remote] Performing controlled unlock -> restart ${OA_SERVICE_UNIT} -> re-lock..."
controlled_restart

if ! verify_local_health_and_stream; then
  echo "ERROR: [SMOKE FAILED] Rolling back ${OA_SERVICE_UNIT} to ${CUR_BIN_REAL}!" >&2
  atomic_flip_links "$CUR_BIN_REAL" "$CUR_PTXB_REAL"
  controlled_restart
  verify_local_health_and_stream
  rm -f "$DRAIN_FILE"
  exit 1
fi

# 6. Undrain Caddy and verify RefuseManualStop=yes is restored.
rm -f "$DRAIN_FILE"
refuse_prop="$(systemctl show -p RefuseManualStop --value "${OA_SERVICE_UNIT}")"
if [[ "$refuse_prop" != "yes" ]]; then
  echo "ERROR: RefuseManualStop=${refuse_prop} after deploy (expected yes)!" >&2
  exit 1
fi
echo "[remote] Undrained ${OA_DASH_HOST}; RefuseManualStop=${refuse_prop}; symlink=$(readlink -f "$BIN_LINK")"
REMOTEEOF

  # Verify external HTTPS /health == 200 and confidential tier header after undrain.
  local post_probe
  post_probe="$(probe_external_health "$target_url")"
  local post_code="${post_probe%%|*}"
  local post_rest="${post_probe#*|}"
  local post_st="${post_rest%%|*}"
  local post_tier_rest="${post_rest#*|}"
  local post_tier="${post_tier_rest%%|*}"
  echo "[deploy-psionic-conf] External post-deploy probe ${target_url}/health -> HTTP ${post_code} (${post_st}, tier=${post_tier})"
  if [[ "$post_code" != "200" || "$post_st" != "ok" || "$post_tier" != "confidential" ]]; then
    echo "ERROR: External post-deploy verification failed on ${target_url}" >&2
    return 1
  fi
  echo "[deploy-psionic-conf] SUCCESS: ${host} (${target_url}) rolled to ${RELEASE_VERSION} with zero dropped turns."
}

if [[ "$ROLL_ALL" == "1" ]]; then
  ALL_HOSTS=()
  while IFS= read -r _h; do
    [[ -n "$_h" ]] && ALL_HOSTS+=("$_h")
  done < <(python3 - "$FLEET_JSON" <<'PY'
import json, sys
for it in sorted(json.loads(sys.argv[1]), key=lambda x: x["name"]):
    print(it["name"])
PY
  )
  if [[ "${#ALL_HOSTS[@]}" -lt 2 ]]; then
    echo "ERROR: --roll-all requires >= 2 RUNNING Confidential GPU replicas (found ${#ALL_HOSTS[@]})" >&2
    exit 1
  fi
  for h in "${ALL_HOSTS[@]}"; do
    roll_single_host "$h" ""
    # Allow fleet routers (>5s health poll) to observe recovered replica before draining next node.
    python3 -c "import time,sys; time.sleep(float(sys.argv[1]))" "$ROUTER_PROPAGATION_SEC"
  done
else
  roll_single_host "$TARGET_HOST" "$TARGET_ZONE"
fi
