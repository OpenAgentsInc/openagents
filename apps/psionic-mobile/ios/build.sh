#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
ios_dir="$(pwd -P)"
app_dir="$(cd .. && pwd -P)"
repo_dir="$(cd ../../.. && pwd -P)"
coax_bin="${COAX:-$repo_dir/vendor/coax/coax/bin/coax}"

echo "==> [1/4] Generating #authority Coax C11 libraries & Metal shader header..."
mkdir -p "$ios_dir/Generated"
"$coax_bin" c "$repo_dir/runtime/local/mobile/psionic-mobile-core.coax" \
  --release --library \
  --header "$ios_dir/Generated/psionic_mobile_core.h" \
  > "$ios_dir/Generated/psionic_mobile_core.c"
"$coax_bin" c "$repo_dir/runtime/local/coalesce/coalesce-core.coax" \
  --release --library \
  --header "$ios_dir/Generated/coalesce_core.h" \
  > "$ios_dir/Generated/coalesce_core.c"
"$coax_bin" c "$repo_dir/runtime/local/coalesce/edge-decoder-policy.coax" \
  --release --library \
  --header "$ios_dir/Generated/edge_decoder_policy.h" \
  > "$ios_dir/Generated/edge_decoder_policy.c"
"$coax_bin" c "$repo_dir/runtime/local/mobile/zealot-gym-bundle.coax" \
  --release --library \
  --header "$ios_dir/Generated/zealot_gym_bundle.h" \
  > "$ios_dir/Generated/zealot_gym_bundle.c"
"$coax_bin" c "$repo_dir/runtime/local/mobile/dragoon-dq8.coax" \
  --release --library \
  --header "$ios_dir/Generated/dragoon_dq8.h" \
  > "$ios_dir/Generated/dragoon_dq8.c"
"$coax_bin" c "$repo_dir/runtime/local/mobile/coalesce-ui3d-demo.coax" \
  --release --library \
  --header "$ios_dir/Generated/coalesce_ui3d_demo.h" \
  > "$ios_dir/Generated/coalesce_ui3d_demo.c"
"$coax_bin" c "$repo_dir/runtime/local/mobile/zeratul-workbench-3d.coax" \
  --release --library \
  --header "$ios_dir/Generated/zeratul_workbench_3d.h" \
  > "$ios_dir/Generated/zeratul_workbench_3d.c"
"$coax_bin" c "$repo_dir/runtime/local/mobile/voice-whisper-bundle.coax" \
  --release --library \
  --header "$ios_dir/Generated/voice_whisper_bundle.h" \
  > "$ios_dir/Generated/voice_whisper_bundle.c"
"$coax_bin" c "$repo_dir/runtime/local/mobile/voice-call-policy.coax" \
  --release --library \
  --header "$ios_dir/Generated/voice_call_policy.h" \
  > "$ios_dir/Generated/voice_call_policy.c"
"$coax_bin" c "$repo_dir/runtime/local/mobile/zeratul-local-loop.coax" \
  --release --library \
  --header "$ios_dir/Generated/zeratul_local_loop.h" \
  > "$ios_dir/Generated/zeratul_local_loop.c"
"$coax_bin" c "$repo_dir/runtime/local/fenix/fenix-ns-policy.coax" \
  --release --library \
  --header "$ios_dir/Generated/fenix_ns_policy.h" \
  > "$ios_dir/Generated/fenix_ns_policy.c"
"$coax_bin" c "$repo_dir/runtime/local/fenix/fenix-wasm-cartridge.coax" \
  --release --library \
  --header "$ios_dir/Generated/fenix_wasm_cartridge.h" \
  > "$ios_dir/Generated/fenix_wasm_cartridge.c"
(
  cd "$repo_dir/vendor/psionic"
  "$coax_bin" c psionic/lib/parakeet/rescore.coax \
    --pkg "coax=$repo_dir/vendor/coax/coax/lib" \
    --release --library \
    --header "$ios_dir/Generated/parakeet-runtime.h" \
    > "$ios_dir/Generated/parakeet_rescore_gen.c"
  "$coax_bin" header psionic/lib/parakeet/fast.coax \
    --pkg "coax=$repo_dir/vendor/coax/coax/lib" \
    > "$ios_dir/Generated/parakeet-fast.h"
  "$coax_bin" metal-compute psionic/lib/parakeet/device-tdt-metal.coax \
    --pkg "coax=$repo_dir/vendor/coax/coax/lib" \
    --release > "$ios_dir/Generated/parakeet.metal"
  "$coax_bin" c psionic/lib/incremental/runtime.coax \
    --pkg "coax=$repo_dir/vendor/coax/coax/lib" \
    --release --library \
    --header "$ios_dir/Generated/incremental-runtime.h" \
    > "$ios_dir/Generated/incremental_runtime_gen.c"
  "$coax_bin" metal-compute psionic/lib/incremental/kernels.coax \
    --pkg "coax=$repo_dir/vendor/coax/coax/lib" \
    --release > "$ios_dir/Generated/incremental.metal"
  "$coax_bin" c psionic/lib/qwen4/constrained-decode.coax \
    --pkg "coax=$repo_dir/vendor/coax/coax/lib" \
    --release --library \
    --header "$ios_dir/Generated/qwen4_constrained_decode.h" \
    > "$ios_dir/Generated/qwen4_constrained_decode.c"
)
node -e '
const fs = require("node:fs");
for (const [srcPath, dstPath, sym] of [
  [process.argv[1], process.argv[2], "parakeet_metal_source"],
  [process.argv[3], process.argv[4], "incremental_metal_source"],
]) {
  const buf = fs.readFileSync(srcPath);
  const lines = [`unsigned char ${sym}[] = {`];
  for (let i = 0; i < buf.length; i += 16) {
    lines.push("  " + Array.from(buf.subarray(i, i + 16), (b) => `0x${b.toString(16).padStart(2, "0")}`).join(", ") + ",");
  }
  lines.push(`};`, `unsigned int ${sym}_len = ${buf.length};`, "");
  fs.writeFileSync(dstPath, lines.join("\n"));
}
' \
  "$ios_dir/Generated/parakeet.metal" "$ios_dir/Generated/parakeet-metal-source.h" \
  "$ios_dir/Generated/incremental.metal" "$ios_dir/Generated/incremental-metal-source.h"
node "$app_dir/native-zealot/emit-metal-header.mjs" \
  "$repo_dir/vendor/psionic/psionic/platform/zealot-gate-metal.metal" \
  "$ios_dir/Generated/zealot_gate_metal_src.h"

echo "==> [2/4] Building @openagentsinc/psionic-mobile Darklit WebUI bundle..."
PSIONIC_EMBEDDED_GENERATION="${PSIONIC_EMBEDDED_GENERATION:-1}" pnpm --dir "$app_dir" build
rm -rf "$ios_dir/Generated/WebUI"
cp -R "$app_dir/dist" "$ios_dir/Generated/WebUI"
cp "$repo_dir/docs/design/psionic-typeface/fonts/PsionicSans-Variable.ttf" "$ios_dir/Generated/PsionicSans-Variable.ttf"
cp "$repo_dir/docs/design/psionic-typeface/fonts/PsionicMono-Variable.ttf" "$ios_dir/Generated/PsionicMono-Variable.ttf"
echo "==> [2.2/4] Packing compressed OpenAgents demo repo (OARP1 + zstd -19)..."
node "$app_dir/scripts/build-mobile-repo-pack.mjs" --out "$ios_dir/Generated/DemoRepo/openagents-demo.oarp1.zst"
# Big model weights (S1 Zealot 96M, S1.5 Dragoon 300M, S2 Qwen3-1.7B) are NEVER bundled in the app binary;
# users opt in to download them separately from the dedicated Local Models window.
rm -rf "$ios_dir/Generated/Models"
node -e '
const m = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
if (!Number.isInteger(m.embeddedGeneration) || !/^[0-9a-f]{64}$/.test(m.runtimeFingerprint ?? "")) {
  throw new Error("Missing embeddedGeneration or 64-hex runtimeFingerprint in WebUI/manifest.json");
}
' "$ios_dir/Generated/WebUI/manifest.json"

echo "==> [3/4] Generating PsionicMobile.xcodeproj with xcodegen..."
xcodegen generate --spec "$ios_dir/project.yml"

echo "==> [4/4] Building PsionicMobile.app for iOS Simulator..."
xcodebuild \
  -project "$ios_dir/PsionicMobile.xcodeproj" \
  -scheme PsionicMobile \
  -configuration Debug \
  -sdk iphonesimulator \
  -derivedDataPath "$ios_dir/build" \
  CODE_SIGNING_ALLOWED=NO \
  build | tail -n 25

sim_app="$ios_dir/build/Build/Products/Debug-iphonesimulator/PsionicMobile.app"
sim_ent="$ios_dir/build/SimAdHoc.entitlements"
cat > "$sim_ent" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>com.apple.security.application-groups</key>
	<array>
		<string>group.com.openagents.psioniccode</string>
	</array>
</dict>
</plist>
PLIST

if [[ -d "$sim_app/PlugIns" ]]; then
  for appex in "$sim_app/PlugIns"/*.appex; do
    [[ -d "$appex" ]] || continue
    ext_name="$(basename "$appex" .appex)"
    ext_bin="$appex/$ext_name"
    if [[ -f "$ext_bin" ]] && nm "$ext_bin" | grep -Eq 'pmc_zealot|pmc_zg_metal|zgp_|fe_zealot|pmc_dragoon|dq8_validate|pmc_qwen3|pmc_voice|psionic_whisper|pk_pq8|psionic_parakeet|psionic_incremental|vdf_|dcl_|vmp_|vcmd_|vcp_'; then
      echo "ERROR: Forbidden Zealot/Voice symbol linked into app extension $ext_name!" >&2
      exit 1
    fi
    codesign --force --sign - --entitlements "$sim_ent" "$appex"
  done
fi
if find "$sim_app" -type f \( -iname '*.gguf' -o -iname '*.zq8' -o -iname '*.dq8' -o -iname '*.zct1' -o -iname '*.pq8' -o -iname '*.safetensors' \) | grep -q .; then
  echo "ERROR: Forbidden model weight artifact bundled inside PsionicMobile.app!" >&2
  exit 1
fi
codesign --force --sign - --entitlements "$sim_ent" "$sim_app"
