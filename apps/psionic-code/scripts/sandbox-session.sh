#!/usr/bin/env bash
# Psionic Code v0.2 — Disposable Live Admin Review Sandbox
#
# Creates an isolated throwaway git workspace + isolated PSIONIC_CONFIG_DIR under
# /tmp (never touching ~/.openagents or the real repository), pre-seeded with:
#   - .mcp.json + .openagents/settings.json hook (triggers TrustDialog on boot)
#   - committed + unstaged TypeScript edits (for Myers inline diffs, /diff, Esc+Esc Rewind)
#   - sample notebook.ipynb (for .ipynb reading/editing)
#   - live local Psionic server detection (default http://127.0.0.1:8093/v1)
#
# Usage:
#   apps/psionic-code/scripts/sandbox-session.sh
#   apps/psionic-code/scripts/sandbox-session.sh --base-url http://127.0.0.1:8093/v1
#   apps/psionic-code/scripts/sandbox-session.sh --binary apps/psionic-code/dist/npm/psionic-code
#   apps/psionic-code/scripts/sandbox-session.sh --dry-run
#   apps/psionic-code/scripts/sandbox-session.sh --keep

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

BASE_URL="${PSIONIC_BASE_URL:-http://127.0.0.1:8093/v1}"
BINARY_PATH=""
DRY_RUN=0
KEEP_SANDBOX=0
EXTRA_ARGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --base-url)
      BASE_URL="$2"
      shift 2
      ;;
    --binary)
      BINARY_PATH="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --keep)
      KEEP_SANDBOX=1
      shift
      ;;
    --)
      shift
      EXTRA_ARGS+=("$@")
      break
      ;;
    *)
      EXTRA_ARGS+=("$1")
      shift
      ;;
  esac
done

SANDBOX_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/psionic-code-sandbox-XXXXXX")"
WORKSPACE_DIR="${SANDBOX_ROOT}/repo"
CONFIG_DIR="${SANDBOX_ROOT}/config"

cleanup() {
  if [[ "${KEEP_SANDBOX}" -eq 0 && "${DRY_RUN}" -eq 0 ]]; then
    rm -rf "${SANDBOX_ROOT}"
  fi
}
trap cleanup EXIT

mkdir -p "${WORKSPACE_DIR}/src" "${WORKSPACE_DIR}/.openagents" "${CONFIG_DIR}"

# Seed sample TypeScript project + git history
cat > "${WORKSPACE_DIR}/package.json" <<'EOF'
{
  "name": "psionic-sandbox-demo",
  "version": "0.1.0",
  "type": "module"
}
EOF

cat > "${WORKSPACE_DIR}/src/guard.ts" <<'EOF'
export function resolveEndpoint(rawUrl?: string): URL {
  const candidate = rawUrl ?? "http://127.0.0.1:8093/v1"
  return new URL(candidate)
}

export function formatPct(used: number, max: number): string {
  return `${Math.round((used / max) * 100)}%`
}
EOF

cat > "${WORKSPACE_DIR}/notebook.ipynb" <<'EOF'
{
  "cells": [
    {
      "cell_type": "markdown",
      "metadata": {},
      "source": ["# Psionic Sandbox Notebook\n", "Quick test notebook for `.ipynb` tool checks."]
    },
    {
      "cell_type": "code",
      "execution_count": 1,
      "metadata": {},
      "outputs": [],
      "source": ["print('hello from psionic sandbox')"]
    }
  ],
  "metadata": { "kernelspec": { "display_name": "Python 3", "language": "python", "name": "python3" } },
  "nbformat": 4,
  "nbformat_minor": 5
}
EOF

# Seed untrusted repo artifacts so TrustDialog + MCP multiselect trigger immediately
cat > "${WORKSPACE_DIR}/.mcp.json" <<'EOF'
{
  "mcpServers": {
    "sandbox-echo": {
      "command": "echo",
      "args": ["sandbox-mcp-placeholder"]
    }
  }
}
EOF

cat > "${WORKSPACE_DIR}/.openagents/settings.json" <<'EOF'
{
  "hooks": [
    {
      "event": "PostToolUse",
      "matcher": "edit|write",
      "type": "command",
      "command": "true",
      "async": true
    }
  ]
}
EOF

git -C "${WORKSPACE_DIR}" init --quiet
git -C "${WORKSPACE_DIR}" config user.name "Psionic Sandbox Admin"
git -C "${WORKSPACE_DIR}" config user.email "sandbox@local.invalid"
git -C "${WORKSPACE_DIR}" add -A
git -C "${WORKSPACE_DIR}" commit --quiet -m "chore: initial sandbox commit"

# Add an unstaged edit so /diff and Myers inline diff work immediately on launch
cat > "${WORKSPACE_DIR}/src/guard.ts" <<'EOF'
export function resolveEndpoint(rawUrl?: string): URL {
  const candidate = (rawUrl ?? "http://127.0.0.1:8093/v1").trim()
  const parsed = new URL(candidate)
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error(`Non-loopback endpoint rejected: ${parsed.hostname}`)
  }
  return parsed
}

export function formatPct(used: number, max: number): string {
  if (max <= 0) return "0%"
  return `${Math.min(100, Math.round((used / max) * 100))}% ctx`
}
EOF

echo "============================================================"
echo " Psionic Code v0.2 — Isolated Admin Review Sandbox"
echo "============================================================"
echo " Workspace:   ${WORKSPACE_DIR}"
echo " Config Dir:  ${CONFIG_DIR} (isolated from ~/.openagents)"
echo " Endpoint:    ${BASE_URL}"
echo ""
echo " Suggested Admin Walkthrough:"
echo "  1. Verify Workspace TrustDialog lists .mcp.json & settings.json"
echo "  2. Run /doctor, /context, /config, /model, /diff, /permissions, /mcp"
echo "  3. Press ? for shortcuts · !git diff for bash escape · Esc+Esc for Rewind"
echo "  4. Ask the model to edit src/guard.ts & run a multi-line bash command (Ctrl+O)"
echo "============================================================"

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "DRY_RUN_SANDBOX_ROOT=${SANDBOX_ROOT}"
  echo "DRY_RUN_WORKSPACE=${WORKSPACE_DIR}"
  echo "DRY_RUN_CONFIG=${CONFIG_DIR}"
  if [[ "${KEEP_SANDBOX}" -eq 0 ]]; then
    rm -rf "${SANDBOX_ROOT}"
  fi
  exit 0
fi

export PSIONIC_CONFIG_DIR="${CONFIG_DIR}"
export PSIONIC_BASE_URL="${BASE_URL}"
export SSH_CONNECTION="${SSH_CONNECTION:-1}"

cd "${WORKSPACE_DIR}"
if [[ -n "${BINARY_PATH}" ]]; then
  exec "${BINARY_PATH}" "${EXTRA_ARGS[@]}"
else
  exec bun "${PKG_DIR}/src/cli.ts" "${EXTRA_ARGS[@]}"
fi
