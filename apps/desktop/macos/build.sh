#!/usr/bin/env bash
# Firm reason: 5 (thin macOS build wrapper around coax, clang, swiftc, pnpm, and codesign; holds no logic).
# Builds $OA_DESKTOP_BUILD/OpenAgents.app (default: apps/desktop/build/OpenAgents.app).
#   apps/desktop/macos/build.sh [--open]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
desktop_dir="$(cd "$here/.." && pwd)"
repo="$(cd "$desktop_dir/../.." && pwd)"
coax="${COAX:-$repo/coax/bin/coax}"
open_app=0
for arg in "$@"; do
  case "$arg" in
    --open) open_app=1 ;;
    *) echo "macos/build.sh: unknown argument: $arg (usage: macos/build.sh [--open])" >&2; exit 2 ;;
  esac
done

if [[ ! -x "$coax" ]]; then
  "$repo/coax/build.sh"
fi

work="${OA_DESKTOP_BUILD:-$desktop_dir/build}"
app="$work/OpenAgents.app"
stage="$work/OpenAgents.app.staging"
res="$stage/Contents/Resources"
rm -rf "$stage"
mkdir -p "$work/c" "$stage/Contents/MacOS" "$res/WebUI"

# 1. Compile Coax core + oa-worker binary in parallel
COAX_TOOL_BUILD_ONLY=1 COAX="$coax" "$repo/coax/web/tool.sh" "$repo/openagents/runtime/oa-worker.coax" < /dev/null > /dev/null &
worker_pid=$!

"$coax" c "$desktop_dir/core.coax" --library --header "$work/c/core.h" > "$work/c/core.c"
/usr/bin/clang -std=gnu11 -mmacosx-version-min=14.0 -O2 -w -c "$work/c/core.c" -o "$work/c/core.o"

# 2. Build bare @effect/ui bundle directly from in-repo web/
if [[ ! -d "$repo/web/node_modules" ]]; then
  pnpm --dir "$repo/web" install --offline || pnpm --dir "$repo/web" install
fi
pnpm --dir "$repo/web" build:bare
cp -R "$repo/web/dist/bare/." "$res/WebUI/"

# 3. Compile thin AppKit + WKWebView Swift host linked directly against Coax core.o
arch="$(uname -m)"
target_triple="arm64-apple-macos14.0"
if [[ "$arch" == "x86_64" ]]; then
  target_triple="x86_64-apple-macos14.0"
fi
xcrun -sdk macosx swiftc -O -swift-version 5 -parse-as-library -target "$target_triple" \
  -import-objc-header "$desktop_dir/Bridge.h" \
  "$here/main.swift" \
  "$work/c/core.o" \
  -framework AppKit -framework WebKit -framework AuthenticationServices \
  -o "$stage/Contents/MacOS/OpenAgents"

# 4. Stage bundled Coax oa-worker + metadata + desktop icon + ad-hoc codesign
wait "$worker_pid"
coax_hash="$(shasum -a 256 "$coax" | cut -d " " -f 1)"
cp "$repo/coax/web/build/tools/oa-worker-$coax_hash" "$res/oa-worker"
chmod +x "$res/oa-worker"

cp "$here/Info.plist" "$stage/Contents/Info.plist"
cp "$desktop_dir/resources/OpenAgents.icns" "$res/OpenAgents.icns"
codesign --force --sign - "$stage" >/dev/null

rm -rf "$work/OpenAgents.app.old"
[[ -e "$app" ]] && mv "$app" "$work/OpenAgents.app.old"
mv "$stage" "$app"
rm -rf "$work/OpenAgents.app.old"
echo "built $app"
[[ "$open_app" == "1" ]] && open -n "$app"
exit 0
