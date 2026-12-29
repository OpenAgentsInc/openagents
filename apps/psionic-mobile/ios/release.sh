#!/usr/bin/env bash
# Archive Psionic Code Mobile (com.openagents.psioniccode + extensions), verify Info.plist
# version + ITSAppUsesNonExemptEncryption=false + WebUI bundle purity, export
# the signed IPA, and upload to App Store Connect / TestFlight.
#
# Usage: apps/psionic-mobile/ios/release.sh [--archive-only] /absolute/output/directory
set -euo pipefail

cd "$(dirname "$0")"
ios_dir="$(pwd -P)"
app_dir="$(cd .. && pwd -P)"
repo_dir="$(cd ../../.. && pwd -P)"

archive_only=0
if [[ "${1:-}" == "--archive-only" ]]; then
  archive_only=1
  shift
fi
out="${1:?usage: $0 [--archive-only] /absolute/output/directory}"

[[ "$out" = /* ]] || { echo "Output directory must be absolute" >&2; exit 2; }
[[ ! -e "$out/PsionicMobile.xcarchive" && ! -e "$out/upload" ]] || {
  echo "Use a fresh output directory ($out already has an archive/upload)" >&2
  exit 2
}

if [[ -z "${ASC_API_KEY_ID:-}" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$HOME/work/.secrets/appstoreconnect.env"
  set +a
fi
: "${ASC_API_KEY_ID:?}" "${ASC_API_ISSUER_ID:?}" "${ASC_API_PRIVATE_KEY_PATH:?}"

mkdir -p "$out"

coax_bin="${COAX:-$repo_dir/vendor/coax/coax/bin/coax}"
echo "==> [1/6] Testing & generating #authority Coax C11 core + Zealot Gym bundle..."
"$coax_bin" test "$repo_dir/runtime/local/mobile/psionic-mobile-core.coax" --library
"$coax_bin" test "$repo_dir/runtime/local/coalesce/coalesce-core.coax" --library
"$coax_bin" test "$repo_dir/runtime/local/coalesce/edge-decoder-policy.coax" --library
"$coax_bin" test "$repo_dir/runtime/local/mobile/zealot-gym-policy.coax" --library
"$coax_bin" test "$repo_dir/runtime/local/mobile/zealot-gym-bundle.coax" --library
"$coax_bin" test "$repo_dir/runtime/local/mobile/dragoon-dq8.coax" --library
"$coax_bin" test "$repo_dir/runtime/local/mobile/coalesce-ui3d-demo.coax" --library
"$coax_bin" test "$repo_dir/runtime/local/mobile/voice-whisper-bundle.coax" --library
"$coax_bin" test "$repo_dir/runtime/local/mobile/zeratul-local-loop.coax" --library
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

echo "==> [2/6] Building @openagentsinc/psionic-mobile Darklit WebUI bundle..."
node "$repo_dir/scripts/check-psionic-mobile-bridge.mjs"
node "$repo_dir/scripts/check-coalesce-bridge.mjs"
pnpm --dir "$app_dir" check
pnpm --dir "$app_dir" exec vitest run --maxWorkers=2
if [[ -z "${PSIONIC_EMBEDDED_GENERATION:-}" ]]; then
  PSIONIC_EMBEDDED_GENERATION="$(node --input-type=module -e '
import path from "node:path";
import { pathToFileURL } from "node:url";
const repoDir = process.argv[1];
const { computeMobileRuntimeFingerprint } = await import(
  pathToFileURL(path.join(repoDir, "apps/psionic-mobile/scripts/pmu1-format.mjs")).href
);
const fp = computeMobileRuntimeFingerprint(repoDir);
const feed = (process.env.PSIONIC_OTA_FEED_URL || "https://releases.openagents.com/psionic-mobile/ota").replace(/\/+$/, "");
const channel = process.env.PSIONIC_OTA_CHANNEL || "prod";
let nextGen = 1;
try {
  const res = await fetch(`${feed}/${channel}/${fp}/latest.pmu1.json`, { signal: AbortSignal.timeout(3000) });
  if (res.ok) {
    const json = await res.json();
    if (Number.isInteger(json?.generation) && json.generation >= 1) {
      nextGen = json.generation + 1;
    }
  }
} catch {}
process.stdout.write(String(nextGen));
' "$repo_dir" 2>/dev/null || echo 1)"
fi
echo "    Using PSIONIC_EMBEDDED_GENERATION=${PSIONIC_EMBEDDED_GENERATION}"
PSIONIC_EMBEDDED_GENERATION="${PSIONIC_EMBEDDED_GENERATION}" pnpm --dir "$app_dir" build
rm -rf "$ios_dir/Generated/WebUI"
cp -R "$app_dir/dist" "$ios_dir/Generated/WebUI"
cp "$repo_dir/docs/design/psionic-typeface/fonts/PsionicSans-Variable.ttf" "$ios_dir/Generated/PsionicSans-Variable.ttf"
cp "$repo_dir/docs/design/psionic-typeface/fonts/PsionicMono-Variable.ttf" "$ios_dir/Generated/PsionicMono-Variable.ttf"
echo "==> [2.2/6] Packing compressed OpenAgents demo repo (OARP1 + zstd -19)..."
node "$app_dir/scripts/build-mobile-repo-pack.mjs" --out "$ios_dir/Generated/DemoRepo/openagents-demo.oarp1.zst"
echo "==> [2.5/6] Staging bundled 3-tier Zeratul weights (S1 Zealot 96M + 8 carts, S1.5 Dragoon 300M, S2 Qwen3-1.7B-Q4_0)..."
mkdir -p "$ios_dir/Generated/Models"

zealot_src_dir="${PSIONIC_ZEALOT_MODEL_DIR:-$HOME/.openagents/models/zealot-gate-96m-q8-v1}"
zealot_carts_src="${PSIONIC_ZEALOT_CARTS_DIR:-$zealot_src_dir/cartridges-v3.4c-active8}"
rm -rf "$ios_dir/Generated/Models/Zealot"
mkdir -p "$ios_dir/Generated/Models/Zealot/cartridges"
for zf in zealot-gate-96m-q8-v1.zq8 config.json zealot-bpe-32k.zbpe; do
  [[ -f "$zealot_src_dir/$zf" ]] || { echo "ERROR: Missing S1 Zealot file $zealot_src_dir/$zf" >&2; exit 1; }
  cp -c "$zealot_src_dir/$zf" "$ios_dir/Generated/Models/Zealot/$zf" 2>/dev/null || cp "$zealot_src_dir/$zf" "$ios_dir/Generated/Models/Zealot/$zf"
done
shopt -s nullglob
cart_files=("$zealot_carts_src"/*.zct1)
shopt -u nullglob
(( ${#cart_files[@]} >= 8 )) || { echo "ERROR: Expected >= 8 ZCT1 cartridges in $zealot_carts_src (got ${#cart_files[@]})" >&2; exit 1; }
for cf in "${cart_files[@]}"; do
  cp -c "$cf" "$ios_dir/Generated/Models/Zealot/cartridges/$(basename "$cf")" 2>/dev/null || cp "$cf" "$ios_dir/Generated/Models/Zealot/cartridges/$(basename "$cf")"
done

dragoon_src_dir="${PSIONIC_DRAGOON_MODEL_DIR:-$HOME/.openagents/models/dragoon-compact-300m-q8-v3}"
rm -rf "$ios_dir/Generated/Models/Dragoon"
mkdir -p "$ios_dir/Generated/Models/Dragoon"
for df in oa.dragoon.compact-300m.v3.q8.dq8 oa.dragoon.compact-300m.v3.q8.dq8.manifest.json; do
  [[ -f "$dragoon_src_dir/$df" ]] || { echo "ERROR: Missing S1.5 Dragoon file $dragoon_src_dir/$df" >&2; exit 1; }
  cp -c "$dragoon_src_dir/$df" "$ios_dir/Generated/Models/Dragoon/$df" 2>/dev/null || cp "$dragoon_src_dir/$df" "$ios_dir/Generated/Models/Dragoon/$df"
done

edge_gguf_src="${PSIONIC_EDGE_GGUF_PATH:-$HOME/.openagents/models/Qwen3-1.7B-Q4_0.gguf}"
edge_gguf_sha="c876f159707a4e4f70e045106c69db15bfc935a4981706fd4f65c6e7ea1e81c5"
if [[ ! -f "$edge_gguf_src" ]]; then
  mkdir -p "$(dirname "$edge_gguf_src")"
  echo "    Downloading Qwen3-1.7B-Q4_0.gguf (1.01 GiB) into $edge_gguf_src..."
  curl -fSL --retry 3 -o "${edge_gguf_src}.part" \
    "https://huggingface.co/unsloth/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q4_0.gguf"
  actual_sha="$(shasum -a 256 "${edge_gguf_src}.part" | awk '{print $1}')"
  if [[ "$actual_sha" != "$edge_gguf_sha" ]]; then
    rm -f "${edge_gguf_src}.part"
    echo "ERROR: Qwen3-1.7B-Q4_0.gguf SHA-256 mismatch ($actual_sha != $edge_gguf_sha)" >&2
    exit 1
  fi
  mv "${edge_gguf_src}.part" "$edge_gguf_src"
fi
cp -c "$edge_gguf_src" "$ios_dir/Generated/Models/zeratul-edge.gguf" 2>/dev/null || cp "$edge_gguf_src" "$ios_dir/Generated/Models/zeratul-edge.gguf"
node -e '
const m = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
if (!Number.isInteger(m.embeddedGeneration) || !/^[0-9a-f]{64}$/.test(m.runtimeFingerprint ?? "")) {
  throw new Error("Missing embeddedGeneration or 64-hex runtimeFingerprint in WebUI/manifest.json");
}
' "$ios_dir/Generated/WebUI/manifest.json"

echo "==> [3/6] Generating PsionicMobile.xcodeproj & App Store provisioning profiles..."
xcodegen generate --spec "$ios_dir/project.yml"
cert="${OPENAGENTS_CERT_ID:-GCN7Q59Y27}"
app_profile_name="Psionic Code App Store"
notify_ext_profile_name="Psionic Code NotificationExt App Store"

sha1="$(python3 "$ios_dir/tools/app_store.py" cert-sha1 "$cert")"
security find-identity -v -p codesigning | /usr/bin/grep -q "$sha1" || {
  echo "Apple Distribution identity ($sha1) unavailable in Keychain" >&2
  exit 1
}

install_profile() {
  local file_path="$1"
  local prof_uuid
  prof_uuid="$(security cms -D -i "$file_path" | plutil -extract UUID raw -)"
  for profile_dir in \
    "$HOME/Library/MobileDevice/Provisioning Profiles" \
    "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"; do
    mkdir -p "$profile_dir"
    cp "$file_path" "$profile_dir/$prof_uuid.mobileprovision"
  done
}

python3 "$ios_dir/tools/app_store.py" profile \
  --cert "$cert" \
  --bundle-id "com.openagents.psioniccode" \
  --bundle-name "Psionic Code" \
  --capability PUSH_NOTIFICATIONS \
  --capability APP_GROUPS \
  --name "$app_profile_name" \
  --out "$out/PsionicCode.mobileprovision"
install_profile "$out/PsionicCode.mobileprovision"

python3 "$ios_dir/tools/app_store.py" profile \
  --cert "$cert" \
  --bundle-id "com.openagents.psioniccode.NotificationExtension" \
  --bundle-name "Psionic Code Notification Extension" \
  --capability APP_GROUPS \
  --name "$notify_ext_profile_name" \
  --out "$out/PsionicCodeNotifyExt.mobileprovision"
install_profile "$out/PsionicCodeNotifyExt.mobileprovision"

python3 "$ios_dir/tools/app_store.py" sync-entitlements \
  --template "$ios_dir/PsionicMobile.entitlements" \
  --profile "$out/PsionicCode.mobileprovision" \
  --out "$out/PsionicMobile.release.entitlements"

python3 "$ios_dir/tools/app_store.py" sync-entitlements \
  --template "$ios_dir/NotificationExtension/NotificationExtension.entitlements" \
  --profile "$out/PsionicCodeNotifyExt.mobileprovision" \
  --out "$out/NotificationExtension.release.entitlements"

extra_xcode_args=()
export_profiles_args=(
  "com.openagents.psioniccode=$app_profile_name"
  "com.openagents.psioniccode.NotificationExtension=$notify_ext_profile_name"
)

if grep -q "ShareExtension:" "$ios_dir/project.yml"; then
  share_ext_profile_name="Psionic Code ShareExt App Store"
  python3 "$ios_dir/tools/app_store.py" profile \
    --cert "$cert" \
    --bundle-id "com.openagents.psioniccode.ShareExtension" \
    --bundle-name "Psionic Code Share Extension" \
    --capability APP_GROUPS \
    --name "$share_ext_profile_name" \
    --out "$out/PsionicCodeShareExt.mobileprovision"
  install_profile "$out/PsionicCodeShareExt.mobileprovision"
  extra_xcode_args+=("PSIONIC_SHARE_EXT_PROVISIONING_PROFILE=$share_ext_profile_name")
  if [[ -f "$ios_dir/ShareExtension/ShareExtension.entitlements" ]]; then
    python3 "$ios_dir/tools/app_store.py" sync-entitlements \
      --template "$ios_dir/ShareExtension/ShareExtension.entitlements" \
      --profile "$out/PsionicCodeShareExt.mobileprovision" \
      --out "$out/ShareExtension.release.entitlements"
    extra_xcode_args+=("PSIONIC_SHARE_EXT_ENTITLEMENTS=$out/ShareExtension.release.entitlements")
  fi
  export_profiles_args+=("com.openagents.psioniccode.ShareExtension=$share_ext_profile_name")
fi

if grep -q "LiveActivityExtension:" "$ios_dir/project.yml"; then
  live_ext_profile_name="Psionic Code LiveActivity App Store"
  python3 "$ios_dir/tools/app_store.py" profile \
    --cert "$cert" \
    --bundle-id "com.openagents.psioniccode.LiveActivity" \
    --bundle-name "Psionic Code Live Activity" \
    --capability APP_GROUPS \
    --name "$live_ext_profile_name" \
    --out "$out/PsionicCodeLiveActivity.mobileprovision"
  install_profile "$out/PsionicCodeLiveActivity.mobileprovision"
  extra_xcode_args+=("PSIONIC_LIVE_ACTIVITY_PROVISIONING_PROFILE=$live_ext_profile_name")
  if [[ -f "$ios_dir/LiveActivityExtension/LiveActivityExtension.entitlements" ]]; then
    python3 "$ios_dir/tools/app_store.py" sync-entitlements \
      --template "$ios_dir/LiveActivityExtension/LiveActivityExtension.entitlements" \
      --profile "$out/PsionicCodeLiveActivity.mobileprovision" \
      --out "$out/LiveActivityExtension.release.entitlements"
    extra_xcode_args+=("PSIONIC_LIVE_ACTIVITY_ENTITLEMENTS=$out/LiveActivityExtension.release.entitlements")
  fi
  export_profiles_args+=("com.openagents.psioniccode.LiveActivity=$live_ext_profile_name")
fi

echo "==> [4/6] Archiving Release PsionicMobile.xcarchive..."
xcodebuild \
  -project "$ios_dir/PsionicMobile.xcodeproj" \
  -scheme PsionicMobile \
  -configuration Release \
  -destination "generic/platform=iOS" \
  -derivedDataPath "$out/dd" \
  -archivePath "$out/PsionicMobile.xcarchive" \
  DEVELOPMENT_TEAM=HQWSG26L43 \
  CODE_SIGN_STYLE=Manual \
  CODE_SIGN_IDENTITY="$sha1" \
  PSIONIC_APP_PROVISIONING_PROFILE="$app_profile_name" \
  PSIONIC_NOTIFY_EXT_PROVISIONING_PROFILE="$notify_ext_profile_name" \
  PSIONIC_APP_ENTITLEMENTS="$out/PsionicMobile.release.entitlements" \
  PSIONIC_NOTIFY_EXT_ENTITLEMENTS="$out/NotificationExtension.release.entitlements" \
  "${extra_xcode_args[@]}" \
  archive | tail -n 30

archived_plist="$out/PsionicMobile.xcarchive/Products/Applications/PsionicMobile.app/Info.plist"
bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$archived_plist")"
short_ver="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$archived_plist")"
build_num="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$archived_plist")"
non_exempt="$(/usr/libexec/PlistBuddy -c 'Print :ITSAppUsesNonExemptEncryption' "$archived_plist")"

echo "Archived Info.plist: id=$bundle_id version=$short_ver build=$build_num ITSAppUsesNonExemptEncryption=$non_exempt"
[[ "$bundle_id" == "com.openagents.psioniccode" ]] || {
  echo "Unexpected CFBundleIdentifier: $bundle_id" >&2
  exit 1
}
[[ "$non_exempt" == "false" ]] || {
  echo "ITSAppUsesNonExemptEncryption must be false (got: $non_exempt)" >&2
  exit 1
}
if [[ ! -d "$out/PsionicMobile.xcarchive/Products/Applications/PsionicMobile.app/PlugIns/NotificationExtension.appex" ]]; then
  echo "Missing embedded NotificationExtension.appex in archive" >&2
  exit 1
fi
if grep -q "ShareExtension:" "$ios_dir/project.yml" && [[ ! -d "$out/PsionicMobile.xcarchive/Products/Applications/PsionicMobile.app/PlugIns/ShareExtension.appex" ]]; then
  echo "Missing embedded ShareExtension.appex in archive" >&2
  exit 1
fi
if grep -q "LiveActivityExtension:" "$ios_dir/project.yml" && [[ ! -d "$out/PsionicMobile.xcarchive/Products/Applications/PsionicMobile.app/PlugIns/LiveActivityExtension.appex" ]]; then
  echo "Missing embedded LiveActivityExtension.appex in archive" >&2
  exit 1
fi
if find "$out/PsionicMobile.xcarchive/Products/Applications/PsionicMobile.app" -type f \( -iname '*.wasm' -o -iname '*.dylib' -o -iname '*.so' \) | grep -q .; then
  echo "Forbidden .wasm/.dylib/.so artifact found in archive" >&2
  exit 1
fi
for appex in "$out/PsionicMobile.xcarchive/Products/Applications/PsionicMobile.app/PlugIns"/*.appex; do
  [[ -d "$appex" ]] || continue
  ext_name="$(basename "$appex" .appex)"
  ext_bin="$appex/$ext_name"
  if [[ -f "$ext_bin" ]] && nm "$ext_bin" | grep -Eq 'pmc_zealot|pmc_zg_metal|zgp_|fe_zealot|pmc_voice|psionic_whisper|vdf_|dcl_|vmp_'; then
    echo "Forbidden Zealot/Voice symbol linked into archived app extension $ext_name (< 4 MB RSS violated)" >&2
    exit 1
  fi
done
app_bin="$out/PsionicMobile.xcarchive/Products/Applications/PsionicMobile.app/PsionicMobile"
if otool -L "$app_bin" | grep -Eqi 'Contacts\.framework|AddressBook'; then
  echo "Forbidden Contacts/AddressBook framework linked into archived PsionicMobile binary" >&2
  exit 1
fi
if nm -u "$app_bin" | grep -Eq 'CNContact|ABAddressBook'; then
  echo "Forbidden Contacts/AddressBook symbol referenced in archived PsionicMobile binary" >&2
  exit 1
fi
echo "Verified archived binary links 0 Contacts/AddressBook frameworks or symbols."

echo "==> [5/6] Exporting signed IPA..."
python3 - "$out/ExportOptions.plist" "$sha1" "${export_profiles_args[@]}" <<'PY'
import plistlib, sys
profiles = {}
for item in sys.argv[3:]:
    bid, pname = item.split("=", 1)
    profiles[bid] = pname
with open(sys.argv[1], "wb") as fh:
    plistlib.dump({
        "method": "app-store-connect",
        "destination": "export",
        "signingStyle": "manual",
        "teamID": "HQWSG26L43",
        "signingCertificate": sys.argv[2],
        "provisioningProfiles": profiles,
        "manageAppVersionAndBuildNumber": False,
        "uploadSymbols": True,
    }, fh)
PY

xcodebuild \
  -exportArchive \
  -archivePath "$out/PsionicMobile.xcarchive" \
  -exportOptionsPlist "$out/ExportOptions.plist" \
  -exportPath "$out/upload" | tail -n 25

ipa_path="$(find "$out/upload" -maxdepth 1 -name '*.ipa' | head -n 1)"
[[ -n "$ipa_path" && -f "$ipa_path" ]] || {
  echo "No .ipa produced under $out/upload" >&2
  exit 1
}

if [[ "$archive_only" == "1" ]]; then
  echo "Verified signed IPA export ($ipa_path) in --archive-only mode."
  exit 0
fi

echo "==> [6/6] Uploading $ipa_path ($short_ver build $build_num) to TestFlight..."
keys="$(mktemp -d)"
trap 'rm -f "$keys/AuthKey_$ASC_API_KEY_ID.p8"; rmdir "$keys"' EXIT
cp "$ASC_API_PRIVATE_KEY_PATH" "$keys/AuthKey_$ASC_API_KEY_ID.p8"
API_PRIVATE_KEYS_DIR="$keys" xcrun altool \
  --upload-app \
  -t ios \
  -f "$ipa_path" \
  --apiKey "$ASC_API_KEY_ID" \
  --apiIssuer "$ASC_API_ISSUER_ID"

echo "Psionic Code $short_ver ($build_num) uploaded to App Store Connect / TestFlight."
