#!/usr/bin/env bash
# Offline tests for retaining the status of a gcloud deployment command.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=deploy-command.sh
source "$here/deploy-command.sh"
work="$(mktemp -d)"
trap 'find "$work" -depth -delete' EXIT
cat > "$work/fake" <<'MOCK'
#!/usr/bin/env bash
case "$1" in
 failed) printf 'provider refused deployment\n' >&2; exit 42 ;;
 ready) printf 'revision new-revision is ready\n'; exit 0 ;;
 silent) printf 'operation finished\n'; exit 0 ;;
 *) exit 2 ;;
esac
MOCK
chmod +x "$work/fake"
status=0
api_run_deploy "$work/fake" failed >"$work/fail.log" 2>&1 || status=$?
[[ "$status" == 42 ]] || { echo "deployment failure was masked: $status" >&2; exit 1; }
grep -q 'provider refused deployment' "$work/fail.log"
api_run_deploy "$work/fake" ready >"$work/ready.log"
grep -q 'revision new-revision is ready' "$work/ready.log"
api_run_deploy "$work/fake" silent >"$work/silent.log"
status=0
api_run_deploy "$work/missing" >"$work/missing.log" 2>&1 || status=$?
[[ "$status" == 127 ]] || { echo "missing command status was masked: $status" >&2; exit 1; }
mkdir -p "$work/api/migrations" "$work/bin"
cp "$here/deploy.sh" "$here/deploy-command.sh" "$here/deploy-rollout.sh" "$here/deploy_verify.py" "$work/api/"
touch "$work/api/fixture.c" "$work/api/fixture.h" "$work/api/Dockerfile" "$work/api/admins.conf" "$work/api/migrations/fixture.sql"
cat > "$work/api/test.sh" <<'MOCK'
#!/usr/bin/env bash
exit 0
MOCK
cat > "$work/bin/git" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == -C ]] || exit 91
shift 2
case "${1:-} ${2:-}" in
  'rev-parse --show-toplevel') printf '%s\n' "$DEPLOY_FIXTURE_REPO" ;;
  'rev-parse --verify') printf '%s\n' 1111111111111111111111111111111111111111 ;;
  'status --porcelain') ;;
  'worktree add')
    [[ "${3:-}" == --detach ]] || exit 92
    mkdir -p "$4/services/api" "$4/coax/bin"
    cp -R "$DEPLOY_FIXTURE_API"/. "$4/services/api/"
    mkdir -p "$4/coax/platform"
    touch "$4/coax/platform/fixture.c" "$4/coax/platform/fixture.h" "$4/coax/platform/fixture.inc"
    # deploy.sh installs the compiler and emits the Coax modules as C: stand-ins that do nothing
    printf '#!/usr/bin/env bash\nexit 0\n' > "$4/coax/build.sh"
    printf '#!/usr/bin/env bash\nexit 0\n' > "$4/coax/bin/coax"
    chmod +x "$4/coax/build.sh" "$4/coax/bin/coax" ;;
  'worktree remove') ;;
  'ls-files -z') ;;
  *) exit 93 ;;
esac
MOCK
cat > "$work/bin/gcloud" <<'MOCK'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DEPLOY_FIXTURE_LOG"
if [[ ${1:-} == builds && ${2:-} == submit ]]; then
  args=("$@"); tag=""
  for ((i=0;i<${#args[@]};i++)); do [[ "${args[i]}" == --tag ]] && tag="${args[i+1]}"; done
  printf '{"status":"SUCCESS","results":{"images":[{"name":"%s","digest":"sha256:%064d"}]}}\n' "$tag" 0
  exit 0
fi
if [[ ${1:-} == secrets && ${2:-} == describe ]]; then exit 1; fi
if [[ ${1:-} == run && ${2:-} == jobs && ${3:-} == deploy ]]; then exit 0; fi
if [[ ${1:-} == run && ${2:-} == services && ${3:-} == describe ]]; then
  if [[ ${4:-} == oa-api-staging ]]; then printf '{}\n'; exit 0; fi
  exit 1
fi
if [[ ${1:-} == run && ${2:-} == deploy && ${3:-} == oa-api-staging ]]; then
  echo 'simulated deployment failure' >&2
  exit 42
fi
echo 'unexpected cloud command' >&2
exit 91
MOCK
cat > "$work/bin/curl" <<'MOCK'
#!/usr/bin/env bash
touch "$DEPLOY_FIXTURE_CURL"
printf '{"ok":true}\n'
MOCK
# deploy.sh asks for staging's lock first (coax/web/room/vm-deploy.sh lock check, #13398): a stand-in
# beside the fixture's api folder, which records the ask and answers as DEPLOY_FIXTURE_LOCK says
mkdir -p "$work/metaverse/room"
cat > "$work/metaverse/room/vm-deploy.sh" <<'MOCK'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DEPLOY_FIXTURE_LOCK_LOG"
[[ "${DEPLOY_FIXTURE_LOCK:-free}" == free ]] || { echo 'room-vm: REFUSED. Staging is held by release-set fixture.1' >&2; exit 1; }
MOCK
chmod +x "$work/api/test.sh" "$work/bin/git" "$work/bin/gcloud" "$work/bin/curl" "$work/metaverse/room/vm-deploy.sh"
# a release holds staging: the deploy stops before it builds or asks the cloud for anything
status=0
PATH="$work/bin:$PATH" DEPLOY_FIXTURE_REPO="$work" DEPLOY_FIXTURE_API="$work/api" DEPLOY_FIXTURE_LOG="$work/calls" DEPLOY_FIXTURE_CURL="$work/curl-called" \
  DEPLOY_FIXTURE_LOCK=held DEPLOY_FIXTURE_LOCK_LOG="$work/lock-calls" OA_STAGING_LOCK="" OA_ROOM_VM_STANDIN="" bash "$work/api/deploy.sh" >"$work/held.log" 2>&1 || status=$?
[[ "$status" == 1 ]] || { echo "a deploy under another release's lock returned $status" >&2; exit 1; }
grep -q 'api: REFUSED' "$work/held.log" && grep -q 'release-set fixture.1' "$work/held.log" || { echo 'the refusal did not name the holder' >&2; exit 1; }
[[ ! -e "$work/calls" ]] || { echo 'a deploy under the lock reached the cloud' >&2; exit 1; }
grep -qx 'lock check' "$work/lock-calls" || { echo 'the lock was not asked' >&2; exit 1; }
# the release's own deploy passes its token on
status=0; : > "$work/lock-calls"
PATH="$work/bin:$PATH" DEPLOY_FIXTURE_REPO="$work" DEPLOY_FIXTURE_API="$work/api" DEPLOY_FIXTURE_LOG="$work/calls" DEPLOY_FIXTURE_CURL="$work/curl-called" \
  DEPLOY_FIXTURE_LOCK=held DEPLOY_FIXTURE_LOCK_LOG="$work/lock-calls" OA_STAGING_LOCK="" OA_ROOM_VM_STANDIN="" bash "$work/api/deploy.sh" --lock abc123 --staging >/dev/null 2>&1 || status=$?
grep -qx 'lock check --lock abc123' "$work/lock-calls" || { echo "the release's token was not passed to the lock" >&2; exit 1; }
[[ ! -e "$work/calls" ]] || { echo 'a refused deploy reached the cloud' >&2; exit 1; }
status=0
PATH="$work/bin:$PATH" DEPLOY_FIXTURE_REPO="$work" DEPLOY_FIXTURE_API="$work/api" DEPLOY_FIXTURE_LOG="$work/calls" DEPLOY_FIXTURE_CURL="$work/curl-called" \
  DEPLOY_FIXTURE_LOCK=free DEPLOY_FIXTURE_LOCK_LOG="$work/lock-calls" OA_STAGING_LOCK="" OA_ROOM_VM_STANDIN="" bash "$work/api/deploy.sh" >"$work/callsite.log" 2>&1 || status=$?
[[ "$status" != 0 ]] || { echo 'failed staging deploy returned success' >&2; exit 1; }
grep -q '^run deploy oa-api-staging ' "$work/calls" || { echo 'fixture did not reach staging deploy' >&2; exit 1; }
grep -q 'simulated deployment failure' "$work/callsite.log"
[[ ! -e "$work/curl-called" ]] || { echo 'health check ran after failed deploy' >&2; exit 1; }
if grep -q '^run deploy oa-api ' "$work/calls"; then
  echo 'production promotion ran after failed staging deploy' >&2
  exit 1
fi
echo 'deployment command failures propagate; successful output filtering is non-fatal'
