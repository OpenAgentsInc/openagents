#!/usr/bin/env bash
# Firm reason: 5 (thin Windows cross-build wrapper around coax, zig cc, pnpm and the pinned WebView2 SDK; holds no logic).
# Builds the bare OpenAgents Desktop for Windows 10/11 from Linux, WSL or macOS with zig:
#   apps/desktop/windows/build.sh [--arch x64|arm64] [--out DIR] [--open]
# Output: $OA_DESKTOP_BUILD (default apps/desktop/build/windows-ARCH) holding OpenAgents.exe,
# WebView2Loader.dll and resources/{WebUI,oa-worker.exe}. --out also copies that folder to DIR
# (for WSL, a Windows path such as /mnt/c/Users/me/OpenAgents). --open launches it when the
# build runs on Windows (WSL or Git Bash).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
desktop_dir="$(cd "$here/.." && pwd)"
repo="$(cd "$desktop_dir/../.." && pwd)"

arch=x64
out_dir=""
open_app=0
channel="${OA_BUILD_CHANNEL:-dev}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch) shift; arch="${1:-}" ;;
    --out) shift; out_dir="${1:-}" ;;
    --open) open_app=1 ;;
    --channel) shift; channel="${1:-dev}" ;;
    --production) channel="production" ;;
    --install) ;;  # accepted for parity with linux/build.sh; Windows has no launcher entry yet
    *) echo "windows/build.sh: unknown argument: $1 (usage: windows/build.sh [--arch x64|arm64] [--channel dev|production] [--out DIR] [--open])" >&2; exit 2 ;;
  esac
  shift
done
case "$channel" in
  dev|production) ;;
  *) echo "windows/build.sh: --channel must be dev or production" >&2; exit 2 ;;
esac
case "$arch" in
  x64) target=x86_64-windows-gnu ;;
  arm64) target=aarch64-windows-gnu ;;
  *) echo "windows/build.sh: --arch is x64 or arm64" >&2; exit 2 ;;
esac

# zig and pnpm: from the PATH, else from nix on a build host
if { ! command -v zig >/dev/null || ! command -v pnpm >/dev/null; } && [[ -z "${OA_BARE_WINDOWS_NIX:-}" ]] && command -v nix-shell >/dev/null 2>&1; then
  export OA_BARE_WINDOWS_NIX=1
  cmd="$(printf '%q ' "$here/build.sh" "$@")"
  exec nix-shell -p zig nodejs pnpm unzip --run "exec $cmd"
fi
command -v zig >/dev/null || { echo "windows/build.sh: zig is needed (https://ziglang.org/download/)" >&2; exit 1; }
command -v pnpm >/dev/null || { echo "windows/build.sh: pnpm is needed (corepack enable pnpm)" >&2; exit 1; }

coax="${COAX:-$repo/coax/bin/coax}"
if [[ ! -x "$coax" ]]; then
  "$repo/coax/build.sh"
fi

# The WebView2 SDK (headers + WebView2Loader.dll), pinned by version and hash.
wv2_version=1.0.4370.26
wv2_sha256=1c0dacac84b70109b3fd42f90c53a0ba942abc3a87590d7a4e0ccd86e4a06cf4
wv2="${OA_WEBVIEW2_SDK:-${XDG_CACHE_HOME:-$HOME/.cache}/openagents/webview2-sdk/$wv2_version}"
if [[ ! -f "$wv2/x/build/native/include/WebView2.h" ]]; then
  mkdir -p "$wv2"
  curl -fsSL "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$wv2_version/microsoft.web.webview2.$wv2_version.nupkg" -o "$wv2/pkg.nupkg.part"
  got="$( (sha256sum "$wv2/pkg.nupkg.part" 2>/dev/null || shasum -a 256 "$wv2/pkg.nupkg.part") | awk '{print $1}')"
  [[ "$got" == "$wv2_sha256" ]] || { echo "windows/build.sh: WebView2 SDK hash mismatch ($got)" >&2; rm -f "$wv2/pkg.nupkg.part"; exit 1; }
  mv "$wv2/pkg.nupkg.part" "$wv2/pkg.nupkg"
  rm -rf "$wv2/x"
  if command -v unzip >/dev/null; then unzip -q "$wv2/pkg.nupkg" 'build/native/*' -d "$wv2/x"
  else python3 -c "import sys,zipfile;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "$wv2/pkg.nupkg" "$wv2/x"; fi
fi
wv2_inc="$wv2/x/build/native/include"
wv2_dll="$wv2/x/build/native/$arch/WebView2Loader.dll"

work="${OA_DESKTOP_BUILD:-$desktop_dir/build/windows-$arch}"
stage="$work.staging"
rm -rf "$stage"
mkdir -p "$stage/c" "$stage/inc" "$stage/resources/WebUI"

# 1. The Coax core and the oa-worker, as C (in parallel with the WebUI bundle)
"$coax" c "$desktop_dir/core.coax" --library --header "$stage/c/core.h" > "$stage/c/core.c"
"$coax" c "$repo/coax/lib/crypto/entropy.coax" --library --header "$stage/c/entropy-policy.h" > "$stage/c/entropy.c"
"$coax" c "$repo/openagents/runtime/oa-worker.coax" --run-steps 250000000 --library > "$stage/c/oa-worker.c" &
worker_c_pid=$!

# 2. The bare @effect/ui bundle from web/
# (run inside web/ so corepack honours its pinned packageManager)
if [[ ! -d "$repo/web/node_modules" ]]; then
  (cd "$repo/web" && { pnpm install --frozen-lockfile --offline || pnpm install --frozen-lockfile; })
fi
(cd "$repo/web" && pnpm build:bare)
cp -R "$repo/web/dist/bare/." "$stage/resources/WebUI/"
wait "$worker_c_pid"

# 3. Windows resources: the icon (the 512px PNG inside an .ico) and the manifest
# MinGW has no EventToken.h, which WebView2.h includes; it is one struct.
printf '#pragma once\ntypedef struct EventRegistrationToken { __int64 value; } EventRegistrationToken;\n' > "$stage/inc/EventToken.h"
png="$desktop_dir/resources/OpenAgents.png"
bytes=$(wc -c < "$png" | tr -d ' ')
{
  le16() { printf "\\$(printf %03o $(($1 & 255)))\\$(printf %03o $((($1 >> 8) & 255)))"; }
  le32() { le16 $(($1 & 65535)); le16 $((($1 >> 16) & 65535)); }
  le16 0; le16 1; le16 1
  printf '\000\000\000\000'; le16 1; le16 32; le32 "$bytes"; le32 22
  cat "$png"
} > "$stage/c/OpenAgents.ico"
cp "$here/app.manifest" "$stage/c/app.manifest"
printf '#include <windows.h>\n1 ICON "OpenAgents.ico"\n1 24 "app.manifest"\n' > "$stage/c/app.rc"

# 4. Compile: the host (Win32 + WebView2) linked with the Coax core; the worker with coax/platform's Win32 effects
p="$repo/coax/platform"
h="$repo/apps/shared/host/windows"
common=(-std=gnu11 -O2 -ffp-contract=off -fno-fast-math -fno-builtin-pow -DUNICODE -D_UNICODE)
zig cc -target "$target" "${common[@]}" -w -I"$stage/c" -c "$stage/c/core.c" -o "$stage/c/core.o"
zig cc -target "$target" "${common[@]}" -Wall -Wno-unused-parameter -Wno-missing-braces -Wno-unknown-pragmas \
  -municode -Wl,--subsystem,windows \
  -I"$desktop_dir" -I"$stage/inc" -I"$wv2_inc" -I"$h" \
  "$here/main.c" "$h/portal.c" "$stage/c/core.o" "$stage/c/app.rc" \
  -lole32 -luuid -lshell32 -luser32 -lgdi32 -ldwmapi -ladvapi32 -lws2_32 -lwinhttp -lbcrypt \
  -o "$stage/OpenAgents.exe"
zig cc -target "$target" "${common[@]}" -w -include "$p/win32-stdio.h" -I"$stage/c" -I"$p" \
  "$stage/c/oa-worker.c" "$p/tool-win32.c" "$p/process-win32.c" "$p/store-file-win32.c" "$p/socket-win32.c" \
  "$p/tls-win32.c" "$p/entropy-native.c" "$p/entropy-foreign.c" "$p/agent-signer-none.c" "$stage/c/entropy.c" \
  -lbcrypt -lws2_32 -lshell32 -ladvapi32 -o "$stage/resources/oa-worker.exe"
cp "$wv2_dll" "$stage/WebView2Loader.dll"

# Stamp build identity for auto-updater (#14189)
oa_version="$(tr -d '[:space:]' < "$desktop_dir/VERSION" 2>/dev/null || echo "1.0.0")"
oa_commit="${OA_BUILD_COMMIT:-$(git -C "$repo" rev-parse HEAD 2>/dev/null || echo "0000000000000000000000000000000000000000")}"
oa_short="${oa_commit:0:10}"
oa_build="${OA_BUILD_NUMBER:-$(git -C "$repo" rev-list --count HEAD 2>/dev/null || echo "1")}"
oa_built_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
oa_repo_path="${OA_BUILD_REPO_PATH:-}"
oa_esc() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
oa_build_schema="$(sed -n 's/^OA_BUILD_INFO_SCHEMA :: "\([^"]*\)";/\1/p' "$repo/coax/lib/agent/desktop/app-update.coax" | head -n 1)"
cat > "$stage/resources/build-info.json" <<JSON
{
  "schema": "$(oa_esc "$oa_build_schema")",
  "app": "desktop-bare",
  "channel": "$(oa_esc "$channel")",
  "version": "$(oa_esc "$oa_version")",
  "build": ${oa_build},
  "commit": "$(oa_esc "$oa_commit")",
  "shortCommit": "$(oa_esc "$oa_short")",
  "builtAt": "$(oa_esc "$oa_built_at")",
  "platform": "windows",
  "arch": "$(oa_esc "$arch")",
  "repoPath": "$(oa_esc "$oa_repo_path")"
}
JSON

rm -rf "$stage/c" "$stage/inc"
rm -f "$stage"/*.pdb "$stage"/resources/*.pdb "$stage"/*.lib "$stage"/resources/*.lib

# Swap the staged output into place
rm -rf "$work.old"
[[ -e "$work" ]] && mv "$work" "$work.old"
mv "$stage" "$work"
rm -rf "$work.old"
echo "built $work/OpenAgents.exe ($(du -sh "$work" | cut -f 1))"

run_dir="$work"
if [[ -n "$out_dir" ]]; then
  mkdir -p "$out_dir"
  rm -rf "$out_dir.new"
  cp -R "$work" "$out_dir.new"
  rm -rf "$out_dir.old"
  mv "$out_dir" "$out_dir.old" && mv "$out_dir.new" "$out_dir" && rm -rf "$out_dir.old"
  run_dir="$out_dir"
  echo "copied to $out_dir"
fi

if [[ "$open_app" == "1" ]]; then
  if grep -qi microsoft /proc/version 2>/dev/null && command -v wslpath >/dev/null; then
    win_exe="$(wslpath -w "$run_dir/OpenAgents.exe")"
    powershell.exe -NoProfile -Command "Start-Process -FilePath '$win_exe'" >/dev/null
  elif [[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* ]]; then
    start "" "$run_dir/OpenAgents.exe"
  else
    echo "windows/build.sh: --open needs Windows (WSL or Git Bash); copy $run_dir to a Windows computer" >&2
  fi
fi
exit 0
