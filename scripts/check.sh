#!/usr/bin/env bash
# Firm reason: 4 (the bootstrap: no Coax tool runs before this tree's compiler is installed); then
# a thin wrapper (5): orchestrates contributor-check.coax alongside proto, book, and pnpm checks.
# The one check an outside contributor runs before opening a pull request (CONTRIBUTING.md,
# GitHub #13663, #14323). It needs no secrets, no logins and no private hosts: it installs this tree's
# Coax compiler (vendor/coax/coax/build.sh: the published build, else a bootstrap from source), runs
# contributor-check against the point where your branch left main, and runs schema, book, and
# TypeScript package/app checks + unit tests. The compiler's own mutation gates are off
# (COAX_MUTATION=0, AGENTS.md "Getting the compiler"): they judge compiler changes, take over an
# hour on a bootstrap, and run on the team's release hosts after a merge.
#   scripts/check.sh               every check
#   scripts/check.sh --list        the commands, none run
#   scripts/check.sh --base REF    compare with REF (default: upstream/main, else origin/main)
set -euo pipefail
cd "$(dirname "$0")/.."

for arg in "$@"; do
  if [[ "$arg" == "--help" ]]; then
    COAX_MUTATION=0 vendor/coax/coax/build.sh
    COAX="$PWD/vendor/coax/coax/bin/coax" exec vendor/coax/coax/web/tool.sh contributor-check "$@"
  fi
done

list_only=0
for arg in "$@"; do
  if [[ "$arg" == "--list" ]]; then
    list_only=1
  fi
done

COAX_MUTATION=0 vendor/coax/coax/build.sh

if [[ "$list_only" -eq 1 ]]; then
  COAX="$PWD/vendor/coax/coax/bin/coax" vendor/coax/coax/web/tool.sh contributor-check "$@"
  echo "scripts/proto.sh check"
  echo "scripts/check-books.sh --check"
  if command -v pnpm >/dev/null 2>&1; then
    echo "node scripts/ci/check-thin-core.mjs --bench-cold-start"
    echo "node --test scripts/tests/psionic-perf-guard.test.mjs"
    if [[ "${PSIONIC_PERF_INCREMENTAL:-0}" == "1" ]]; then
      echo "bash scripts/pre-push-perf.sh $*"
    else
      echo "pnpm perf:psionic:check"
    fi
    echo "pnpm audit:wordiness:check"
    echo "pnpm design:lint:check"
    echo "pnpm lint"
    echo "pnpm check"
    echo "pnpm test:packages"
    echo "pnpm test:tear"
    echo "pnpm --dir apps/desktop test"
  fi
  exit 0
fi

status=0
run_gate() {
  local label="$1"
  shift
  echo "check.sh: $label ($*)"
  if "$@"; then
    echo "check.sh: $label passed"
  else
    echo "check.sh: $label FAILED"
    status=1
  fi
}

COAX="$PWD/vendor/coax/coax/bin/coax" run_gate "contributor-check" vendor/coax/coax/web/tool.sh contributor-check "$@"
run_gate "proto" scripts/proto.sh check
run_gate "books" scripts/check-books.sh --check
if command -v pnpm >/dev/null 2>&1; then
  run_gate "thin-core" node scripts/ci/check-thin-core.mjs --bench-cold-start
  run_gate "psionic-perf-guard-unit" node --test scripts/tests/psionic-perf-guard.test.mjs
  if [[ "${PSIONIC_PERF_INCREMENTAL:-0}" == "1" ]]; then
    run_gate "pre-push-perf" bash scripts/pre-push-perf.sh "$@"
  else
    run_gate "psionic-perf" pnpm perf:psionic:check
  fi
  run_gate "wordiness-audit" pnpm audit:wordiness:check
  run_gate "design-lint" pnpm design:lint:check
  run_gate "pnpm-lint" pnpm lint
  run_gate "pnpm-check" pnpm check
  run_gate "docs" pnpm --dir apps/web check:docs
  run_gate "docs-coupling" node scripts/check-docs-coupling.mjs
  run_gate "doctest" pnpm doctest
  run_gate "pnpm-test-packages" pnpm test:packages
  run_gate "pnpm-test-tear" pnpm test:tear
  run_gate "desktop-test" pnpm --dir apps/desktop test
fi

exit "$status"
