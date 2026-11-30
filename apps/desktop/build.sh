#!/usr/bin/env bash
# Firm reason: 5 (thin cross-platform build dispatcher routing Darwin -> macos/build.sh, Linux -> linux/build.sh and Windows (Git Bash) -> windows/build.sh; holds no logic).
# Builds OpenAgents Desktop for the current host OS:
#   apps/desktop/build.sh [--install] [--open]
# For Windows from Linux / WSL / macOS, run apps/desktop/windows/build.sh directly.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
case "$(uname -s)" in
  Darwin) exec "$here/macos/build.sh" "$@" ;;
  Linux)  exec "$here/linux/build.sh" "$@" ;;
  MINGW*|MSYS*|CYGWIN*) exec "$here/windows/build.sh" "$@" ;;
  *)
    echo "apps/desktop/build.sh: unsupported OS '$(uname -s)' (macOS, Linux and Windows supported)" >&2
    exit 2
    ;;
esac
