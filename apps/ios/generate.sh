#!/usr/bin/env bash
# Firm reason: 5 (thin wrapper: builds in-repo effect/ui WebUI bundle, compiles headless apps/ios/ios-app.coax to C, enforces 512 KB stack-frame budget).
# Generates apps/ios/Generated/gallery.{c,h} and Generated/WebUI/.
set -euo pipefail
cd "$(dirname "$0")/../.."
repo="$(pwd -P)"
gen="$repo/apps/ios/Generated"
mkdir -p "$gen"
rm -rf "$gen/Components" "$gen/SparkSDK" "$gen/bip39-english.txt"
rm -f "$gen/client_core.c" "$gen/client_core.h" "$gen/mobile_core.c" "$gen/mobile_core.h"

# Stage effect/ui mobile SPA bundle built directly from in-repo web/ (CONSOL-3 #69).
rm -rf "$gen/WebUI"
mkdir -p "$gen/WebUI"
if [[ -n "${OA_WEB_UI_DIR:-}" && -f "${OA_WEB_UI_DIR}/index.html" ]]; then
  cp -R "${OA_WEB_UI_DIR}/." "$gen/WebUI/"
else
  if [[ "${OA_WEB_UI_SKIP_BUILD:-0}" != "1" || ! -f "$repo/apps/web/dist/mobile/index.html" ]]; then
    if [[ ! -d "$repo/node_modules" ]]; then
      pnpm --dir "$repo" install --offline || pnpm --dir "$repo" install
    fi
    pnpm --dir "$repo/packages/voice" build
    pnpm --dir "$repo/apps/web" build:mobile
  fi
  cp -R "$repo/apps/web/dist/mobile/." "$gen/WebUI/"
fi
if [[ ! -f "$gen/WebUI/index.html" || ! -f "$gen/WebUI/manifest.json" ]]; then
  echo "generate.sh: staged WebUI bundle is missing index.html or manifest.json" >&2
  exit 1
fi

# Optionally stage built GameBuilder web bundle inside WebUI/gamebuilder/ (zero .wasm, keeps check.sh green).
if [[ "${OA_STAGE_GAMEBUILDER:-0}" == "1" ]]; then
  GAMEBUILDER_BASE=/gamebuilder/ pnpm --dir "$repo" build:gamebuilder
fi
if [[ -f "$repo/apps/gamebuilder/dist/web/index.html" ]]; then
  rm -rf "$gen/WebUI/gamebuilder"
  mkdir -p "$gen/WebUI/gamebuilder"
  cp -R "$repo/apps/gamebuilder/dist/web/." "$gen/WebUI/gamebuilder/"
  find "$gen/WebUI/gamebuilder" -name '*.wasm' -delete 2>/dev/null || true
fi

coax="${COAX:-$repo/vendor/coax/coax/bin/coax}"
if [[ -x "$coax" ]]; then
  "$coax" c apps/ios/ios-app.coax --library --header "$gen/gallery.h" > "$gen/gallery.c"
else
  vendor/coax/coax/remote/remote.sh run -- bash -ec '
    g=apps/ios/Generated; mkdir -p "$g"
    vendor/coax/coax/bin/coax c apps/ios/ios-app.coax --library --header "$g/gallery.h" > "$g/gallery.c"
  '
fi

# Frame budget (#13747): no generated C function may hold a stack frame over 512 KB at -Os,
# with and without inlining, matching iOS Release builds. Needs Xcode; skipped elsewhere.
if command -v xcrun > /dev/null && sdk="$(xcrun --sdk iphoneos --show-sdk-path 2> /dev/null)"; then
  for inline in "" -fno-inline; do
    xcrun clang -target arm64-apple-ios18.0 -isysroot "$sdk" -Os $inline -c "$gen/gallery.c" \
      -I "$gen" -o /dev/null -Wframe-larger-than=524288 -Werror=frame-larger-than \
      || { echo "generate.sh: a stack frame is over the 512 KB budget${inline:+ ($inline)}; move the large local into caller-owned state (#13747)" >&2; exit 1; }
  done
fi
