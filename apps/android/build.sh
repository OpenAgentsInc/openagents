#!/usr/bin/env bash
# Firm reason: 5 (thin Android Gradle + @effect/ui mobile bundle staging build wrapper).
# Builds the shared @effect/ui mobile SPA (web/dist/mobile/), stages it into
# apps/android/app/src/main/assets/WebUI/ (zero .wasm), runs JVM unit tests,
# and builds the Android APK (debug by default, or --release).
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$APP_DIR/../.." && pwd)"
ASSETS_DIR="$APP_DIR/app/src/main/assets/WebUI"
VARIANT="debug"
SKIP_WEB_BUILD="${OA_WEB_UI_SKIP_BUILD:-0}"

for arg in "$@"; do
  case "$arg" in
    --release) VARIANT="release" ;;
    --debug) VARIANT="debug" ;;
    --skip-web-build) SKIP_WEB_BUILD="1" ;;
    -h|--help)
      echo "Usage: apps/android/build.sh [--debug|--release] [--skip-web-build]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

# Resolve Android SDK & JDK 17 cleanly.
if [[ -z "${ANDROID_HOME:-}" && -d "$HOME/Library/Android/sdk" ]]; then
  export ANDROID_HOME="$HOME/Library/Android/sdk"
fi
export ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
if [[ -z "${ANDROID_HOME:-}" || ! -d "$ANDROID_HOME/platforms" ]]; then
  echo "ERROR: Android SDK not found (set ANDROID_HOME or install ~/Library/Android/sdk)." >&2
  exit 1
fi

need_jdk17=0
if [[ -z "${JAVA_HOME:-}" || ! -x "${JAVA_HOME}/bin/java" ]]; then
  need_jdk17=1
else
  java_ver_line="$("${JAVA_HOME}/bin/java" -version 2>&1 | head -n 1 || true)"
  if [[ ! "$java_ver_line" =~ \"(17|21)(\.|\"|-) ]]; then
    need_jdk17=1
  fi
fi

if [[ "$need_jdk17" == "1" ]]; then
  if [[ -d "/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home" ]]; then
    export JAVA_HOME="/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"
  elif [[ -d "/usr/local/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home" ]]; then
    export JAVA_HOME="/usr/local/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"
  elif [[ -x "/usr/libexec/java_home" ]] && resolved_java_home="$(/usr/libexec/java_home -v 17 2>/dev/null)" && [[ -n "$resolved_java_home" && -d "$resolved_java_home" ]]; then
    export JAVA_HOME="$resolved_java_home"
  elif [[ -d "/usr/lib/jvm/java-17-openjdk-amd64" ]]; then
    export JAVA_HOME="/usr/lib/jvm/java-17-openjdk-amd64"
  fi
fi

# 1. Build and stage shared @effect/ui mobile SPA bundle (zero .wasm).
if [[ "$SKIP_WEB_BUILD" != "1" || ! -f "$REPO_ROOT/apps/web/dist/mobile/index.html" ]]; then
  if [[ ! -d "$REPO_ROOT/node_modules" ]]; then
    pnpm --dir "$REPO_ROOT" install --offline || pnpm --dir "$REPO_ROOT" install
  fi
  pnpm --dir "$REPO_ROOT/packages/voice" build
  pnpm --dir "$REPO_ROOT/apps/web" build:mobile
fi

rm -rf "$ASSETS_DIR"
mkdir -p "$ASSETS_DIR"
cp -R "$REPO_ROOT/apps/web/dist/mobile/." "$ASSETS_DIR/"
if [[ ! -f "$ASSETS_DIR/index.html" || ! -f "$ASSETS_DIR/manifest.json" ]]; then
  echo "ERROR: staged WebUI bundle missing index.html or manifest.json" >&2
  exit 1
fi
if [[ "${OA_STAGE_GAMEBUILDER:-0}" == "1" ]]; then
  GAMEBUILDER_BASE=/gamebuilder/ pnpm --dir "$REPO_ROOT" build:gamebuilder
fi
if [[ -f "$REPO_ROOT/apps/gamebuilder/dist/web/index.html" ]]; then
  rm -rf "$ASSETS_DIR/gamebuilder"
  mkdir -p "$ASSETS_DIR/gamebuilder"
  cp -R "$REPO_ROOT/apps/gamebuilder/dist/web/." "$ASSETS_DIR/gamebuilder/"
  find "$ASSETS_DIR/gamebuilder" -name "*.wasm" -delete 2>/dev/null || true
fi
if find "$ASSETS_DIR" -name "*.wasm" | grep -q .; then
  echo "ERROR: .wasm assets are forbidden inside mobile WebUI bundle" >&2
  exit 1
fi

# 2. Ensure Gradle wrapper or local Gradle 8.x is available.
cd "$APP_DIR"
GRADLE_BIN=""
if [[ -x "$APP_DIR/gradlew" ]]; then
  GRADLE_BIN="$APP_DIR/gradlew"
else
  GRADLE_BIN="gradle"
fi

if [[ "$VARIANT" == "release" ]]; then
  "$GRADLE_BIN" --no-daemon testDebugUnitTest assembleRelease
  if [[ -f "$APP_DIR/app/build/outputs/apk/release/app-release.apk" ]]; then
    APK="$APP_DIR/app/build/outputs/apk/release/app-release.apk"
  else
    APK="$APP_DIR/app/build/outputs/apk/release/app-release-unsigned.apk"
  fi
else
  "$GRADLE_BIN" --no-daemon testDebugUnitTest assembleDebug
  APK="$APP_DIR/app/build/outputs/apk/debug/app-debug.apk"
fi

if [[ ! -f "$APK" ]]; then
  echo "ERROR: Expected APK not found at $APK" >&2
  exit 1
fi
"$APP_DIR/check.sh" "$APK"
echo "Built OpenAgents Android APK: $APK ($(du -h "$APK" | awk '{print $1}'))"
