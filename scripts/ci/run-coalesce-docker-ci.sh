#!/usr/bin/env bash
# Local & Build-Host Multi-Service Docker CI Runner for Effuse / Coalesce (`#15086`).
# Boots real `pgvector/pgvector:pg18`, `mysql:8.4`, `redis:7-alpine`, `minio/minio`,
# and `softwaremill/elasticmq-native`, runs `packages/effuse/tests/dockerMultiService.test.ts`
# live, and unconditionally tears down all containers and volumes on exit.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMPOSE_FILE="${SCRIPT_DIR}/docker-compose.coalesce.yml"
PROJECT_NAME="coalesce-c10-ci"

cleanup() {
  echo "[coalesce-docker-ci] Tearing down ${PROJECT_NAME} containers and volumes..."
  docker compose -p "${PROJECT_NAME}" -f "${COMPOSE_FILE}" down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

cd "${REPO_ROOT}"

echo "[coalesce-docker-ci] Starting multi-service Docker stack (${PROJECT_NAME})..."
docker compose -p "${PROJECT_NAME}" -f "${COMPOSE_FILE}" down -v --remove-orphans >/dev/null 2>&1 || true
docker compose -p "${PROJECT_NAME}" -f "${COMPOSE_FILE}" up -d

wait_for_cmd() {
  local label="$1"
  local max_secs="$2"
  shift 2
  local start_ts
  start_ts="$(date +%s)"
  while true; do
    if "$@" >/dev/null 2>&1; then
      echo "[coalesce-docker-ci] Ready: ${label}"
      return 0
    fi
    local now_ts
    now_ts="$(date +%s)"
    if (( now_ts - start_ts >= max_secs )); then
      echo "[coalesce-docker-ci] ERROR: Timed out after ${max_secs}s waiting for ${label}" >&2
      docker compose -p "${PROJECT_NAME}" -f "${COMPOSE_FILE}" logs "${label}" | tail -n 50 >&2 || true
      return 1
    fi
    perl -e 'select(undef, undef, undef, 0.5)'
  done
}

wait_for_cmd "postgres" 90 docker compose -p "${PROJECT_NAME}" -f "${COMPOSE_FILE}" exec -T postgres pg_isready -U coalesce -d coalesce_test
wait_for_cmd "mysql" 120 docker compose -p "${PROJECT_NAME}" -f "${COMPOSE_FILE}" exec -T mysql mysqladmin ping -h 127.0.0.1 -u coalesce -pcoalesce_mysql_secret --silent
wait_for_cmd "redis" 45 docker compose -p "${PROJECT_NAME}" -f "${COMPOSE_FILE}" exec -T redis redis-cli ping
wait_for_cmd "minio" 60 curl -fsS "http://127.0.0.1:19000/minio/health/live"
wait_for_cmd "elasticmq" 60 curl -fsS "http://127.0.0.1:19324/?Action=ListQueues&Version=2012-11-05"

echo "[coalesce-docker-ci] Executing live multi-service E2E suite (packages/effuse/tests/dockerMultiService.test.ts)..."
EFFUSE_DOCKER_CI=1 \
  COALESCE_DOCKER_CI=1 \
  EFFUSE_PG_URL="postgres://coalesce:coalesce_pg_secret@127.0.0.1:15432/coalesce_test" \
  COALESCE_PG_URL="postgres://coalesce:coalesce_pg_secret@127.0.0.1:15432/coalesce_test" \
  EFFUSE_MYSQL_URL="mysql://coalesce:coalesce_mysql_secret@127.0.0.1:13306/coalesce_test" \
  COALESCE_MYSQL_URL="mysql://coalesce:coalesce_mysql_secret@127.0.0.1:13306/coalesce_test" \
  EFFUSE_REDIS_URL="redis://127.0.0.1:16379/0" \
  COALESCE_REDIS_URL="redis://127.0.0.1:16379/0" \
  EFFUSE_MINIO_ENDPOINT="http://127.0.0.1:19000" \
  COALESCE_MINIO_ENDPOINT="http://127.0.0.1:19000" \
  EFFUSE_MINIO_ACCESS_KEY="coalesce_minio" \
  COALESCE_MINIO_ACCESS_KEY="coalesce_minio" \
  EFFUSE_MINIO_SECRET_KEY="coalesce_minio_secret" \
  COALESCE_MINIO_SECRET_KEY="coalesce_minio_secret" \
  EFFUSE_SQS_ENDPOINT="http://127.0.0.1:19324" \
  COALESCE_SQS_ENDPOINT="http://127.0.0.1:19324" \
  pnpm --dir packages/effuse exec vitest run --config vitest.config.ts tests/dockerMultiService.test.ts --testTimeout=120000
