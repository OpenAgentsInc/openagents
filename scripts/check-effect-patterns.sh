#!/usr/bin/env bash
# Firm reason: 6 (Effect v4 ast-grep & TypeScript AST lint guardrail runner for #14798).
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

TEST_ONLY=0
SCAN_PATHS=()
for arg in "$@"; do
  if [[ "$arg" == "--test" ]]; then
    TEST_ONLY=1
  else
    SCAN_PATHS+=("$arg")
  fi
done

if [[ "${#SCAN_PATHS[@]}" -eq 0 ]]; then
  SCAN_PATHS=("packages/shared/src/effect")
fi

AST_GREP_CMD=""
if command -v ast-grep >/dev/null 2>&1; then
  AST_GREP_CMD="ast-grep"
elif command -v sg >/dev/null 2>&1 && sg --version 2>/dev/null | grep -qi "ast-grep"; then
  AST_GREP_CMD="sg"
fi

if [[ -n "$AST_GREP_CMD" ]]; then
  "$AST_GREP_CMD" test -c scripts/ast-grep/sgconfig.yml
  "$AST_GREP_CMD" test -c scripts/ast-grep/effect-simplifications/sgconfig.yml
  if [[ "$TEST_ONLY" -eq 0 ]]; then
    "$AST_GREP_CMD" scan -c scripts/ast-grep/sgconfig.yml "${SCAN_PATHS[@]}"
    "$AST_GREP_CMD" scan -c scripts/ast-grep/effect-simplifications/sgconfig.yml --off=unused-suppression "${SCAN_PATHS[@]}"
  fi
fi

if [[ "$TEST_ONLY" -eq 1 ]]; then
  node scripts/ast-grep/check-effect-patterns.mjs --test
else
  node scripts/ast-grep/check-effect-patterns.mjs "${SCAN_PATHS[@]}"
fi
