#!/usr/bin/env bash
# Firm reason: 5 (thin build wrapper around coax, clang, swiftc, pnpm, and codesign; holds no logic).
# Builds apps/desktop/build/OpenAgents.app: bare Coax core + oa-worker + @effect/ui WKWebView desktop app.
#   apps/desktop/build.sh [--open]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
coax="${COAX:-$repo/coax/bin/coax}"
open_app=0
for arg in "$@"; do
  case "$arg" in
    --open) open_app=1 ;;
    *) echo "build.sh: unknown argument: $arg (usage: build.sh [--open])" >&2; exit 2 ;;
  esac
done

work="${OA_DESKTOP_BUILD:-$here/build}"
app="$work/OpenAgents.app"
stage="$work/OpenAgents.app.staging"
res="$stage/Contents/Resources"
rm -rf "$stage"
mkdir -p "$work/c" "$stage/Contents/MacOS" "$res/WebUI"

# 1. Compile Coax core + oa-worker binary in parallel
COAX_TOOL_BUILD_ONLY=1 COAX="$coax" "$repo/coax/web/tool.sh" "$repo/openagents/runtime/oa-worker.coax" < /dev/null > /dev/null &
worker_pid=$!

"$coax" c "$here/core.coax" --library --header "$work/c/core.h" > "$work/c/core.c"
/usr/bin/clang -std=gnu11 -mmacosx-version-min=14.0 -O2 -w -c "$work/c/core.c" -o "$work/c/core.o"

# 2. Build bare @effect/ui bundle directly from in-repo web/
if [[ ! -d "$repo/web/node_modules" ]]; then
  pnpm --dir "$repo/web" install --offline || pnpm --dir "$repo/web" install
fi
pnpm --dir "$repo/web" build:bare
cp -R "$repo/web/dist/bare/." "$res/WebUI/"

# 3. Compile thin AppKit + WKWebView Swift host linked directly against Coax core.o
xcrun -sdk macosx swiftc -O -swift-version 5 -parse-as-library -target arm64-apple-macos14.0 \
  -import-objc-header "$here/Bridge.h" \
  "$here/main.swift" \
  "$work/c/core.o" \
  -framework AppKit -framework WebKit \
  -o "$stage/Contents/MacOS/OpenAgents"

# 4. Stage bundled Coax oa-worker + metadata + desktop icon + ad-hoc codesign
wait "$worker_pid"
coax_hash="$(shasum -a 256 "$coax" | cut -d " " -f 1)"
cp "$repo/coax/web/build/tools/oa-worker-$coax_hash" "$res/oa-worker"
chmod +x "$res/oa-worker"

cp "$here/Info.plist" "$stage/Contents/Info.plist"
cp "$here/resources/OpenAgents.icns" "$res/OpenAgents.icns"
codesign --force --sign - "$stage" >/dev/null

rm -rf "$work/OpenAgents.app.old"
[[ -e "$app" ]] && mv "$app" "$work/OpenAgents.app.old"
mv "$stage" "$app"
rm -rf "$work/OpenAgents.app.old"
echo "built $app"
[[ "$open_app" == "1" ]] && open -n "$app"
exit 0
