#!/usr/bin/env bash
# Firm reason: 5 (thin wrapper around otool, nm, strings and find: fails if any disallowed framework, resource, or legacy symbol is present).
# Enforces the OpenAgents iOS Cloud + shared @effect/ui WKWebView (#14168) invariants:
#   - Bundled @effect/ui static SPA (WebUI/index.html, WebUI/manifest.json, WebUI/assets/*.js & *.css) is present
#   - Zero WebAssembly (.wasm) or legacy .cnu resources, and zero stray .js/.html outside WebUI/
#   - Shared Components/components.metal shader, Geist.ttf font, and bip39-english.txt wordlist are present
#   - No legacy removed AppCore / JSContext / LAN pairing symbols
#   apps/openagents-ios/check.sh [PATH/OpenAgents.app]
set -euo pipefail
app="${1:-$(dirname "$0")/build/Build/Products/Debug-iphonesimulator/OpenAgents.app}"
[ -d "$app" ] || { echo "check: no app at $app"; exit 2; }
bad=0
while IFS= read -r b; do
  [ -n "$b" ] || continue
  if otool -L "$b" 2>/dev/null | grep -E 'JavaScriptCore'; then
    echo "check: $b links legacy JavaScriptCore framework"; bad=1
  fi
  if nm -U "$b" 2>/dev/null | grep -E 'NativeProgram|NativeControls|NativeChrome|NativeMessage|NativeTool|NativeWorkspace|NativeUpdates|NativeWorldHost|NativeArcadeSurface|JSContext|chat_frame|oc_open|oa_core_|AppRelaySocket|ForemanScreen|ProjectScreen|AntigravityStore|ComputersView|QRScannerSheetView' | head -5 | grep .; then
    echo "check: $b has symbols of a removed legacy/LAN pairing system"; bad=1
  fi
done < <(find "$app" -type f \( -name OpenAgents -o -name '*.dylib' -o -path '*.framework/*' \) -perm +111 2>/dev/null; find "$app" -name '*.debug.dylib' 2>/dev/null)
if find "$app" -type f \( -name '*.wasm' -o -name '*.cnu' \) | grep .; then
  echo "check: the app contains forbidden WebAssembly or .cnu update resources"; bad=1
fi
if find "$app" -type f \( -name '*.js' -o -name '*.html' \) ! -path "$app/WebUI/*" | grep .; then
  echo "check: found stray .js/.html files outside WebUI/"; bad=1
fi
[ -f "$app/WebUI/index.html" ] || { echo "check: missing WebUI/index.html (@effect/ui SPA bundle)"; bad=1; }
[ -f "$app/WebUI/manifest.json" ] || { echo "check: missing WebUI/manifest.json (@effect/ui SPA manifest)"; bad=1; }
find "$app/WebUI/assets" -type f -name '*.js' 2>/dev/null | grep -q . || { echo "check: missing WebUI/assets/*.js bundle"; bad=1; }
find "$app/WebUI/assets" -type f -name '*.css' 2>/dev/null | grep -q . || { echo "check: missing WebUI/assets/*.css bundle"; bad=1; }
[ -f "$app/Components/components.metal" ] || { echo "check: missing Components/components.metal shader"; bad=1; }
[ -f "$app/Components/fonts/Geist.ttf" ] || { echo "check: missing Components/fonts/Geist.ttf font"; bad=1; }
[ -f "$app/bip39-english.txt" ] || { echo "check: missing bip39-english.txt wordlist"; bad=1; }
[ "$bad" = 0 ] && echo "check: clean OpenAgents iOS Cloud binary (@effect/ui WebUI SPA + WKWebView MobileBridge + Metal fallback + Spark Wallet + Account/Cloud Chat, zero legacy AppCore/LAN pairing) in $app"
exit "$bad"
