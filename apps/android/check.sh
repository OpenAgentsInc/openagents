#!/usr/bin/env bash
# Firm reason: 5 (thin Android WebUI bundle, manifest security flag, source-guard, and APK archive verifier wrapping grep, find, and unzip).
# Enforces the OpenAgents Android Cloud + shared @effect/ui WebView (#14315) invariants:
#   - Staged/built WebUI static SPA (index.html, manifest.json, assets/*.js & *.css) is present
#   - Strict <meta http-equiv="Content-Security-Policy" ...> is present in WebUI/index.html, with no hardcoded data-mobile-os="ios"
#   - Zero WebAssembly (.wasm), Metal UI shaders (.metal), or legacy .cnu resources
#   - AndroidManifest.xml enforces android:usesCleartextTraffic="false" and android:allowBackup="false"
#   - MainActivity.kt enforces no wildcard CORS, bootstrap idempotency sentinel, and main-frame WebUI origin verification
#   - When an APK exists (or is passed explicitly as apps/android/check.sh PATH/app.apk), verifies packaged assets/WebUI/* and zero .wasm
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$APP_DIR/../.." && pwd)"
ASSETS_DIR="$APP_DIR/app/src/main/assets/WebUI"
MANIFEST_XML="$APP_DIR/app/src/main/AndroidManifest.xml"
MAIN_ACTIVITY_KT="$APP_DIR/app/src/main/java/com/openagents/app/MainActivity.kt"

explicit_apk="${1:-}"
if [[ -n "$explicit_apk" && ! -f "$explicit_apk" ]]; then
  echo "check: no APK at $explicit_apk" >&2
  exit 2
fi

bad=0

# Stage dist/mobile into gitignored app/src/main/assets/WebUI when check.sh is run standalone after build:mobile.
if [[ ! -f "$ASSETS_DIR/index.html" && -f "$REPO_ROOT/apps/web/dist/mobile/index.html" ]]; then
  mkdir -p "$ASSETS_DIR"
  cp -R "$REPO_ROOT/apps/web/dist/mobile/." "$ASSETS_DIR/"
fi

if [[ ! -f "$ASSETS_DIR/index.html" ]]; then
  echo "check: missing staged WebUI/index.html ($ASSETS_DIR/index.html)" >&2
  bad=1
else
  if ! grep -qi 'http-equiv="Content-Security-Policy"' "$ASSETS_DIR/index.html"; then
    echo "check: missing Content-Security-Policy meta tag in staged WebUI/index.html" >&2
    bad=1
  fi
  if ! grep -q "script-src 'self'" "$ASSETS_DIR/index.html" || ! grep -q "object-src 'none'" "$ASSETS_DIR/index.html"; then
    echo "check: staged WebUI/index.html CSP is missing strict script-src 'self' or object-src 'none'" >&2
    bad=1
  fi
  if grep -qi 'data-mobile-os="ios"' "$ASSETS_DIR/index.html"; then
    echo "check: hardcoded data-mobile-os=\"ios\" still present in staged WebUI/index.html" >&2
    bad=1
  fi
fi

if [[ ! -f "$ASSETS_DIR/manifest.json" ]]; then
  echo "check: missing staged WebUI/manifest.json ($ASSETS_DIR/manifest.json)" >&2
  bad=1
fi

if ! find "$ASSETS_DIR/assets" -type f -name '*.js' 2>/dev/null | grep -q .; then
  echo "check: missing staged WebUI/assets/*.js bundle" >&2
  bad=1
fi

if ! find "$ASSETS_DIR/assets" -type f -name '*.css' 2>/dev/null | grep -q .; then
  echo "check: missing staged WebUI/assets/*.css bundle" >&2
  bad=1
fi

if find "$ASSETS_DIR" -type f \( -name '*.wasm' -o -name '*.cnu' -o -name '*.metal' \) 2>/dev/null | grep .; then
  echo "check: staged WebUI contains forbidden .wasm, .cnu, or .metal resources" >&2
  bad=1
fi

# Verify AndroidManifest.xml cleartext & backup hardening.
if [[ ! -f "$MANIFEST_XML" ]]; then
  echo "check: missing AndroidManifest.xml at $MANIFEST_XML" >&2
  bad=1
else
  if ! grep -q 'android:usesCleartextTraffic="false"' "$MANIFEST_XML"; then
    echo "check: AndroidManifest.xml must set android:usesCleartextTraffic=\"false\"" >&2
    bad=1
  fi
  if ! grep -q 'android:allowBackup="false"' "$MANIFEST_XML"; then
    echo "check: AndroidManifest.xml must set android:allowBackup=\"false\"" >&2
    bad=1
  fi
fi

# Verify Android WebView host source invariants.
if grep -rn 'Access-Control-Allow-Origin' "$APP_DIR/app/src/main" 2>/dev/null | grep -q .; then
  echo "check: wildcard/custom Access-Control-Allow-Origin header still present in Android main sources" >&2
  bad=1
fi

if ! grep -q '__OA_ANDROID_BOOTSTRAPPED__' "$MAIN_ACTIVITY_KT"; then
  echo "check: MainActivity.kt missing window.__OA_ANDROID_BOOTSTRAPPED__ idempotency guard" >&2
  bad=1
fi

if ! grep -q 'isTrustedWebUiUrl' "$MAIN_ACTIVITY_KT"; then
  echo "check: MainActivity.kt missing main-frame trusted WebUI origin check (isTrustedWebUiUrl)" >&2
  bad=1
fi

# Inspect packaged APK(s) when present.
apk_candidates=()
if [[ -n "$explicit_apk" ]]; then
  apk_candidates+=("$explicit_apk")
else
  for cand in \
    "$APP_DIR/app/build/outputs/apk/release/app-release.apk" \
    "$APP_DIR/app/build/outputs/apk/release/app-release-unsigned.apk" \
    "$APP_DIR/app/build/outputs/apk/debug/app-debug.apk"; do
    if [[ -f "$cand" ]]; then
      apk_candidates+=("$cand")
    fi
  done
fi

checked_apks=0
for apk in "${apk_candidates[@]+"${apk_candidates[@]}"}"; do
  [[ -n "$apk" && -f "$apk" ]] || continue
  checked_apks=$((checked_apks + 1))
  entries="$(unzip -Z1 "$apk")"
  if ! printf '%s\n' "$entries" | grep -qx 'assets/WebUI/index.html'; then
    echo "check: $apk missing assets/WebUI/index.html" >&2
    bad=1
  fi
  if ! printf '%s\n' "$entries" | grep -qx 'assets/WebUI/manifest.json'; then
    echo "check: $apk missing assets/WebUI/manifest.json" >&2
    bad=1
  fi
  if ! printf '%s\n' "$entries" | grep -qE '^assets/WebUI/assets/.*\.js$'; then
    echo "check: $apk missing assets/WebUI/assets/*.js" >&2
    bad=1
  fi
  if ! printf '%s\n' "$entries" | grep -qE '^assets/WebUI/assets/.*\.css$'; then
    echo "check: $apk missing assets/WebUI/assets/*.css" >&2
    bad=1
  fi
  if printf '%s\n' "$entries" | grep -E '\.wasm$'; then
    echo "check: $apk contains forbidden WebAssembly (.wasm) resources" >&2
    bad=1
  fi
  apk_html="$(unzip -p "$apk" assets/WebUI/index.html 2>/dev/null || true)"
  if ! printf '%s\n' "$apk_html" | grep -qi 'http-equiv="Content-Security-Policy"'; then
    echo "check: $apk assets/WebUI/index.html missing Content-Security-Policy meta tag" >&2
    bad=1
  fi
  if printf '%s\n' "$apk_html" | grep -qi 'data-mobile-os="ios"'; then
    echo "check: $apk assets/WebUI/index.html still contains hardcoded data-mobile-os=\"ios\"" >&2
    bad=1
  fi
done

if [[ "$bad" -eq 0 ]]; then
  echo "check: clean OpenAgents Android WebUI + manifest + WebView bridge guards (checked_apks=$checked_apks) in $APP_DIR"
fi
exit "$bad"
