#!/usr/bin/env bash
# Firm reason: 5 (thin cross-platform build dispatcher routing Darwin -> macos/build.sh and Linux -> linux/build.sh; holds no logic).
# Builds OpenAgents Desktop for the current host OS:
#   apps/desktop/build.sh [--install] [--open]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
case "$(uname -s)" in
  Darwin) exec "$here/macos/build.sh" "$@" ;;
  Linux)  exec "$here/linux/build.sh" "$@" ;;
  *)
    echo "apps/desktop/build.sh: unsupported OS '$(uname -s)' (macOS and Linux supported; Windows host next)" >&2
    exit 2
    ;;
esac
