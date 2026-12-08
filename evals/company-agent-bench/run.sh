#!/bin/sh
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)"
HERE="$ROOT/evals/company-agent-bench"

exec node "$HERE/tools/cli.ts" "$@"
