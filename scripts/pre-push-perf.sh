#!/usr/bin/env bash
# Push-time Psionic Code Instant-Boot & Responsiveness Guard (#15119).
# Runs automatically when Psionic Code Desktop or TUI startup-sensitive files change,
# or unconditionally when invoked with `--all`.
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$repo_root"

force_all=0
base_ref="origin/main"
for arg in "$@"; do
  case "$arg" in
    --all) force_all=1 ;;
    --base=*) base_ref="${arg#--base=}" ;;
  esac
done

run_desktop=0
run_tui=0

if [[ "$force_all" -eq 1 ]]; then
  run_desktop=1
  run_tui=1
else
  changed="$(git diff --name-only "${base_ref}...HEAD" 2>/dev/null || git diff --name-only HEAD~1..HEAD 2>/dev/null || true)"
  if printf '%s\n' "$changed" | grep -Eq '^(apps/psionic-desktop/|packages/ui/native/|apps/psionic-mobile/ios/Sources/RepoPackWorkspace\.swift|scripts/psionic-perf-guard\.mjs|docs/audits/psionic-perf-baseline\.json)'; then
    run_desktop=1
  fi
  if printf '%s\n' "$changed" | grep -Eq '^(apps/psionic-code/src/(cli|cliArgs|index|telemetry/startupProfiler)|scripts/psionic-perf-guard\.mjs|docs/audits/psionic-perf-baseline\.json)'; then
    run_tui=1
  fi
fi

if [[ "$run_desktop" -eq 0 && "$run_tui" -eq 0 ]]; then
  echo "pre-push-perf: no Psionic Code startup-sensitive files changed; skipping."
  exit 0
fi

if [[ "$run_desktop" -eq 1 ]]; then
  if [[ "$(uname -s)" == "Darwin" ]]; then
    node scripts/psionic-perf-guard.mjs --check --surface desktop --samples 5
  else
    echo "pre-push-perf: skipping macOS Metal desktop bench on $(uname -s)."
  fi
fi

if [[ "$run_tui" -eq 1 ]]; then
  if command -v bun >/dev/null 2>&1; then
    node scripts/psionic-perf-guard.mjs --check --surface tui --samples 5
  else
    echo "pre-push-perf: bun not installed; skipping TUI cold-start bench."
  fi
fi
