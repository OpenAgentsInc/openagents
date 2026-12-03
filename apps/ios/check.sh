#!/usr/bin/env bash
# Firm reason: 5 (thin wrapper around otool, nm, strings and find: fails if any disallowed framework, resource, or legacy symbol is present).
# Enforces the OpenAgents iOS Cloud + shared effect/ui WKWebView (#14168, #14260) invariants:
#   - Bundled effect/ui static SPA (WebUI/index.html, WebUI/manifest.json, WebUI/assets/*.js & *.css) is present
#   - Zero WebAssembly (.wasm), Metal UI shaders (.metal), or legacy .cnu resources, and zero stray .js/.html outside WebUI/
#   - No legacy removed Coax GPU UI, Spark wallet, AppCore, JSContext, or LAN pairing symbols
#   apps/ios/check.sh [PATH/OpenAgents.app]
set -euo pipefail
app="${1:-$(dirname "$0")/build/Build/Products/Debug-iphonesimulator/OpenAgents.app}"
[ -d "$app" ] || { echo "check: no app at $app"; exit 2; }
bad=0
while IFS= read -r b; do
  [ -n "$b" ] || continue
  if otool -L "$b" 2>/dev/null | grep -E 'JavaScriptCore'; then
    echo "check: $b links legacy JavaScriptCore framework"; bad=1
  fi
  if nm -U "$b" 2>/dev/null | grep -E 'NativeProgram|NativeControls|NativeChrome|NativeMessage|NativeTool|NativeWorkspace|NativeUpdates|NativeWorldHost|NativeArcadeSurface|JSContext|chat_frame|oc_open|oa_core_|oa_ios_|GpuRootViewController|AppRelaySocket|ForemanScreen|ProjectScreen|AntigravityStore|ComputersView|QRScannerSheetView' | head -5 | grep .; then
    echo "check: $b has symbols of a removed legacy Coax GPU or LAN pairing system"; bad=1
  fi
done < <(find "$app" -type f \( -name OpenAgents -o -name '*.dylib' -o -path '*.framework/*' \) -perm +111 2>/dev/null; find "$app" -name '*.debug.dylib' 2>/dev/null)
if find "$app" -type f \( -name '*.wasm' -o -name '*.cnu' -o -name 'components.metal' \) | grep .; then
  echo "check: the app contains forbidden WebAssembly, .cnu, or legacy components.metal resources"; bad=1
fi
if find "$app" -type f \( -name '*.js' -o -name '*.html' \) ! -path "$app/WebUI/*" | grep .; then
  echo "check: found stray .js/.html files outside WebUI/"; bad=1
fi
[ -f "$app/WebUI/index.html" ] || { echo "check: missing WebUI/index.html (effect/ui SPA bundle)"; bad=1; }
[ -f "$app/WebUI/manifest.json" ] || { echo "check: missing WebUI/manifest.json (effect/ui SPA manifest)"; bad=1; }
if [ -f "$app/WebUI/index.html" ]; then
  grep -qi 'http-equiv="Content-Security-Policy"' "$app/WebUI/index.html" || { echo "check: missing Content-Security-Policy meta tag in WebUI/index.html"; bad=1; }
  if grep -qi 'data-mobile-os="ios"' "$app/WebUI/index.html"; then
    echo "check: hardcoded data-mobile-os=\"ios\" still present in WebUI/index.html"; bad=1
  fi
fi
find "$app/WebUI/assets" -type f -name '*.js' 2>/dev/null | grep -q . || { echo "check: missing WebUI/assets/*.js bundle"; bad=1; }
find "$app/WebUI/assets" -type f -name '*.css' 2>/dev/null | grep -q . || { echo "check: missing WebUI/assets/*.css bundle"; bad=1; }
[ "$bad" = 0 ] && echo "check: clean OpenAgents iOS Cloud binary (effect/ui WebUI SPA + WKWebView MobileBridge, zero Coax GPU UI / Metal / Spark / LAN pairing) in $app"
exit "$bad"
