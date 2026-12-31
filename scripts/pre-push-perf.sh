#!/usr/bin/env bash
# Push-time Psionic Code Instant-Boot & Responsiveness Guard (#15119).
# Runs automatically when Psionic Code Desktop, OpenTUI, or Mobile startup-sensitive files change,
# or unconditionally across all 3 surfaces when invoked with `--all`.
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$repo_root"

force_all=0
base_ref=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --all)
      force_all=1
      shift
      ;;
    --base)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "pre-push-perf: ERROR: --base requires a git ref argument." >&2
        exit 2
      fi
      base_ref="$2"
      shift 2
      ;;
    --base=*)
      base_ref="${1#--base=}"
      shift
      ;;
    *)
      shift
      ;;
  esac
done

if [[ -z "$base_ref" ]]; then
  if git rev-parse --verify --quiet upstream/main >/dev/null 2>&1; then
    base_ref="upstream/main"
  else
    base_ref="origin/main"
  fi
fi

run_desktop=0
run_tui=0
run_mobile=0

if [[ "$force_all" -eq 1 ]]; then
  run_desktop=1
  run_tui=1
  run_mobile=1
else
  changed="$(git diff --name-only "${base_ref}...HEAD" 2>/dev/null || git diff --name-only HEAD~1..HEAD 2>/dev/null || true)"
  if [[ -d apps/psionic-desktop ]] && printf '%s\n' "$changed" | grep -Eq '^(apps/psionic-desktop/|packages/ui/native/|apps/psionic-mobile/ios/Sources/RepoPackWorkspace\.swift|scripts/psionic-perf-guard\.mjs|docs/audits/psionic-perf-baseline\.json)'; then
    run_desktop=1
  fi
  if printf '%s\n' "$changed" | grep -Eq '^(apps/psionic-code/src/(cli|cliArgs|index|telemetry/startupProfiler|tui/)|scripts/psionic-perf-guard\.mjs|docs/audits/psionic-perf-baseline\.json)'; then
    run_tui=1
  fi
  if printf '%s\n' "$changed" | grep -Eq '^(apps/psionic-mobile/(ios/Sources/|android/app/src/main/)|scripts/psionic-perf-guard\.mjs|docs/audits/psionic-perf-baseline\.json)'; then
    run_mobile=1
  fi
fi

if [[ "$run_desktop" -eq 0 && "$run_tui" -eq 0 && "$run_mobile" -eq 0 ]]; then
  echo "pre-push-perf: no Psionic Code startup-sensitive files changed; skipping."
  exit 0
fi

if [[ "$run_desktop" -eq 1 ]]; then
  if [[ "$(uname -s)" == "Darwin" || "$(uname -s)" == "Linux" ]]; then
    node scripts/psionic-perf-guard.mjs --check --surface desktop --samples 5
  else
    echo "pre-push-perf: skipping Pure-GPU desktop bench on $(uname -s)."
  fi
fi

if [[ "$run_tui" -eq 1 ]]; then
  if command -v bun >/dev/null 2>&1; then
    node scripts/psionic-perf-guard.mjs --check --surface tui --samples 5
  else
    echo "pre-push-perf: bun not installed; skipping TUI cold-start & PTY echo bench."
  fi
fi

if [[ "$run_mobile" -eq 1 ]]; then
  if [[ "$(uname -s)" == "Darwin" ]] && command -v xcrun >/dev/null 2>&1; then
    if [[ "$force_all" -eq 1 ]]; then
      PSIONIC_PERF_REQUIRE_MOBILE=1 node scripts/psionic-perf-guard.mjs --check --surface mobile --samples 5
    else
      PSIONIC_PERF_REQUIRE_MOBILE="${PSIONIC_PERF_REQUIRE_MOBILE:-0}" node scripts/psionic-perf-guard.mjs --check --surface mobile --samples 5
    fi
  else
    echo "pre-push-perf: skipping iOS Simulator mobile bench on $(uname -s)."
  fi
fi
