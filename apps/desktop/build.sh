#!/usr/bin/env bash
# Firm reason: 5 (thin Electron desktop build/pack wrapper invoking pnpm build and pack; holds no logic).
# Builds and packages OpenAgents Electron Desktop for the current OS (or OA_TARGET):
#   apps/desktop/build.sh [--dev|--pack|--installer] [--channel dev|beta|prod] [--open]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"

mode="pack"
open_app=0
installer_flag=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dev) mode="dev" ;;
    --bundle-only) mode="build" ;;
    --pack) mode="pack" ;;
    --installer) mode="pack"; installer_flag="--installer" ;;
    --channel) shift; export OA_CHANNEL="${1:-prod}" ;;
    --target) shift; export OA_TARGET="${1:-}" ;;
    --open) open_app=1 ;;
    --install) ;;
    *) echo "apps/desktop/build.sh: unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

if [[ ! -d "$repo/web/node_modules" ]]; then
  pnpm --dir "$repo/web" install --offline || pnpm --dir "$repo/web" install
fi
if [[ ! -d "$here/node_modules" ]]; then
  pnpm --dir "$here" install --offline || pnpm --dir "$here" install
fi

if [[ "$mode" == "dev" ]]; then
  exec pnpm --dir "$here" dev
fi

pnpm --dir "$here" build

if [[ "$mode" == "pack" ]]; then
  if [[ -n "$installer_flag" ]]; then
    pnpm --dir "$here" run package -- "$installer_flag"
  else
    pnpm --dir "$here" run package
  fi
fi

if [[ "$open_app" == "1" ]]; then
  case "$(uname -s)" in
    Darwin)
      app_bundle="$(find "$here/build" -maxdepth 1 -name '*.app' -print -quit)"
      [[ -n "$app_bundle" ]] && open -n "$app_bundle"
      ;;
    Linux)
      arch="$(uname -m)"
      [[ "$arch" == "aarch64" ]] && cpu="arm64" || cpu="x64"
      bin="$(find "$here/build/linux-$cpu" -maxdepth 1 -type f -executable -name 'com.openagents*' -print -quit)"
      [[ -n "$bin" ]] && "$bin" &
      ;;
  esac
fi
