#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
android_dir="$(pwd -P)"
app_dir="$(cd .. && pwd -P)"
repo_dir="$(cd ../../.. && pwd -P)"
coax_bin="${COAX:-$repo_dir/vendor/coax/coax/bin/coax}"

if [ -z "${ANDROID_HOME:-}" ] && [ -d "${HOME}/Library/Android/sdk" ]; then
  export ANDROID_HOME="${HOME}/Library/Android/sdk"
fi
if [ -n "${ANDROID_HOME:-}" ]; then
  export ANDROID_SDK_ROOT="${ANDROID_HOME}"
  escaped_sdk="${ANDROID_HOME//\\/\\\\}"
  escaped_sdk="${escaped_sdk//:/\\:}"
  echo "sdk.dir=${escaped_sdk}" > "$android_dir/local.properties"
fi

echo "==> [1/4] Generating #authority Coax C11 libraries (app/src/main/cpp/Generated/)..."
mkdir -p "$android_dir/app/src/main/cpp/Generated"
"$coax_bin" c "$repo_dir/runtime/local/mobile/psionic-mobile-core.coax" \
  --release --library \
  --header "$android_dir/app/src/main/cpp/Generated/psionic_mobile_core.h" \
  > "$android_dir/app/src/main/cpp/Generated/psionic_mobile_core.c"
"$coax_bin" c "$repo_dir/runtime/local/coalesce/coalesce-core.coax" \
  --release --library \
  --header "$android_dir/app/src/main/cpp/Generated/coalesce_core.h" \
  > "$android_dir/app/src/main/cpp/Generated/coalesce_core.c"
"$coax_bin" c "$repo_dir/runtime/local/coalesce/edge-decoder-policy.coax" \
  --release --library \
  --header "$android_dir/app/src/main/cpp/Generated/edge_decoder_policy.h" \
  > "$android_dir/app/src/main/cpp/Generated/edge_decoder_policy.c"
"$coax_bin" c "$repo_dir/runtime/local/mobile/coalesce-ui3d-demo.coax" \
  --release --library \
  --header "$android_dir/app/src/main/cpp/Generated/coalesce_ui3d_demo.h" \
  > "$android_dir/app/src/main/cpp/Generated/coalesce_ui3d_demo.c"
"$coax_bin" c "$repo_dir/runtime/local/mobile/zealot-gym-bundle.coax" \
  --release --library \
  --header "$android_dir/app/src/main/cpp/Generated/zealot_gym_bundle.h" \
  > "$android_dir/app/src/main/cpp/Generated/zealot_gym_bundle.c"
"$coax_bin" c "$repo_dir/runtime/local/mobile/voice-whisper-bundle.coax" \
  --release --library \
  --header "$android_dir/app/src/main/cpp/Generated/voice_whisper_bundle.h" \
  > "$android_dir/app/src/main/cpp/Generated/voice_whisper_bundle.c"
"$coax_bin" c "$repo_dir/runtime/local/mobile/voice-call-policy.coax" \
  --release --library \
  --header "$android_dir/app/src/main/cpp/Generated/voice_call_policy.h" \
  > "$android_dir/app/src/main/cpp/Generated/voice_call_policy.c"
"$coax_bin" c "$repo_dir/runtime/local/mobile/zeratul-local-loop.coax" \
  --release --library \
  --header "$android_dir/app/src/main/cpp/Generated/zeratul_local_loop.h" \
  > "$android_dir/app/src/main/cpp/Generated/zeratul_local_loop.c"
(
  cd "$repo_dir/vendor/psionic"
  "$coax_bin" c psionic/lib/parakeet/rescore.coax \
    --pkg "coax=$repo_dir/vendor/coax/coax/lib" \
    --release --library \
    --header "$android_dir/app/src/main/cpp/Generated/parakeet-runtime.h" \
    > "$android_dir/app/src/main/cpp/Generated/parakeet_rescore_gen.c"
  "$coax_bin" header psionic/lib/parakeet/fast.coax \
    --pkg "coax=$repo_dir/vendor/coax/coax/lib" \
    > "$android_dir/app/src/main/cpp/Generated/parakeet-fast.h"
  "$coax_bin" c psionic/lib/incremental/runtime.coax \
    --pkg "coax=$repo_dir/vendor/coax/coax/lib" \
    --release --library \
    --header "$android_dir/app/src/main/cpp/Generated/incremental-runtime.h" \
    > "$android_dir/app/src/main/cpp/Generated/incremental_runtime_gen.c"
)

echo "==> [2/4] Building @openagentsinc/psionic-mobile Darklit WebUI bundle..."
PSIONIC_EMBEDDED_GENERATION="${PSIONIC_EMBEDDED_GENERATION:-1}" pnpm --dir "$app_dir" build
rm -rf "$android_dir/app/src/main/assets/WebUI"
mkdir -p "$android_dir/app/src/main/assets" "$android_dir/app/src/main/assets/fonts"
cp -R "$app_dir/dist" "$android_dir/app/src/main/assets/WebUI"
cp "$repo_dir/docs/design/psionic-typeface/fonts/PsionicSans-Variable.ttf" \
   "$android_dir/app/src/main/assets/fonts/PsionicSans-Variable.ttf"
cp "$repo_dir/docs/design/psionic-typeface/fonts/PsionicMono-Variable.ttf" \
   "$android_dir/app/src/main/assets/fonts/PsionicMono-Variable.ttf"
node -e '
const m = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
if (!Number.isInteger(m.embeddedGeneration) || !/^[0-9a-f]{64}$/.test(m.runtimeFingerprint ?? "")) {
  throw new Error("Missing embeddedGeneration or 64-hex runtimeFingerprint in WebUI/manifest.json");
}
' "$android_dir/app/src/main/assets/WebUI/manifest.json"

echo "==> [3/4] Verifying Coalesce & mobile bridge RPC/SHM lockstep..."
node "$repo_dir/scripts/check-psionic-mobile-bridge.mjs"
node "$repo_dir/scripts/check-coalesce-bridge.mjs"

echo "==> [4/4] Building app-debug.apk (arm64-v8a + x86_64 JNI .so) and running testDebugUnitTest..."
chmod +x "$android_dir/gradlew"
"$android_dir/gradlew" assembleDebug testDebugUnitTest --no-daemon --console=plain </dev/null
