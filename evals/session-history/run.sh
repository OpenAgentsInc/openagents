#!/bin/sh
# Firm reason: 5 (thin wrapper with no logic)
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)"
HERE="$ROOT/evals/session-history"
CMD="${1:-help}"
if [ "$#" -gt 0 ]; then shift; fi

case "$CMD" in
  ingest)
    exec "$ROOT/vendor/coax/coax/web/tool.sh" "$HERE/tools/ingest.coax" "$@"
    ;;
  mine)
    exec "$ROOT/vendor/coax/coax/web/tool.sh" "$HERE/tools/mine.coax" "$@"
    ;;
  sanitize)
    exec "$ROOT/vendor/coax/coax/web/tool.sh" "$HERE/tools/sanitize.coax" "$@"
    ;;
  compare)
    exec "$ROOT/vendor/coax/coax/web/tool.sh" "$HERE/tools/compare.coax" "$@"
    ;;
  friction)
    exec "$ROOT/vendor/coax/coax/web/tool.sh" "$HERE/tools/friction.coax" "$@"
    ;;
  *)
    echo "Usage: $0 <ingest|mine|sanitize|compare|friction> [args...]"
    exit 0
    ;;
esac
