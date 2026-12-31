#!/usr/bin/env bash
# Archive OpenAgents (com.openagents.app), verify Info.plist version/build +
# ITSAppUsesNonExemptEncryption=false + bundled Psionic fonts, export the signed
# App Store IPA, and upload to TestFlight (INTERNAL TESTING ONLY — never submits
# to external beta tester groups).
#
# Usage: ios/release.sh [--archive-only] /absolute/output/directory
set -euo pipefail

cd "$(dirname "$0")"
ios_dir="$(pwd -P)"
app_dir="$(cd .. && pwd -P)"

archive_only=0
if [[ "${1:-}" == "--archive-only" ]]; then
  archive_only=1
  shift
fi
out="${1:?usage: $0 [--archive-only] /absolute/output/directory}"

[[ "$out" = /* ]] || { echo "Output directory must be absolute" >&2; exit 2; }
[[ ! -e "$out/OpenAgents.xcarchive" && ! -e "$out/upload" ]] || {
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

asc_tool="${OPENAGENTS_ASC_TOOL:-$HOME/work/openagents/apps/psionic-mobile/ios/tools/app_store.py}"
[[ -f "$asc_tool" ]] || { echo "Missing app_store.py helper at $asc_tool" >&2; exit 1; }

echo "==> [1/5] Type-checking & preparing Nitro UI native packages..."
(cd "$app_dir" && pnpm run check && pnpm run prepare:native)

echo "==> [2/5] Fetching App Store provisioning profile for com.openagents.app..."
cert="${OPENAGENTS_CERT_ID:-GCN7Q59Y27}"
app_profile_name="OpenAgents App Store"

sha1="$(python3 "$asc_tool" cert-sha1 "$cert")"
security find-identity -v -p codesigning | /usr/bin/grep -q "$sha1" || {
  echo "Apple Distribution identity ($sha1) unavailable in Keychain" >&2
  exit 1
}

python3 "$asc_tool" profile \
  --cert "$cert" \
  --bundle-id "com.openagents.app" \
  --bundle-name "OpenAgents" \
  --capability PUSH_NOTIFICATIONS \
  --capability ASSOCIATED_DOMAINS \
  --capability MULTICAST_NETWORKING \
  --name "$app_profile_name" \
  --out "$out/OpenAgents.mobileprovision"

prof_uuid="$(security cms -D -i "$out/OpenAgents.mobileprovision" | plutil -extract UUID raw -)"
for profile_dir in \
  "$HOME/Library/MobileDevice/Provisioning Profiles" \
  "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"; do
  mkdir -p "$profile_dir"
  cp "$out/OpenAgents.mobileprovision" "$profile_dir/$prof_uuid.mobileprovision"
done

python3 "$asc_tool" sync-entitlements \
  --template "$ios_dir/OpenAgents/OpenAgents.entitlements" \
  --profile "$out/OpenAgents.mobileprovision" \
  --out "$out/OpenAgents.release.entitlements"

echo "==> [3/5] Archiving Release OpenAgents.xcarchive..."
xcodebuild \
  -project "$ios_dir/OpenAgents.xcodeproj" \
  -scheme OpenAgents \
  -configuration Release \
  -destination "generic/platform=iOS" \
  -derivedDataPath "$out/dd" \
  -archivePath "$out/OpenAgents.xcarchive" \
  DEVELOPMENT_TEAM=HQWSG26L43 \
  CODE_SIGN_STYLE=Manual \
  CODE_SIGN_IDENTITY="$sha1" \
  PROVISIONING_PROFILE_SPECIFIER="$app_profile_name" \
  CODE_SIGN_ENTITLEMENTS="$out/OpenAgents.release.entitlements" \
  archive | tail -n 35

archived_app="$out/OpenAgents.xcarchive/Products/Applications/OpenAgents.app"
archived_plist="$archived_app/Info.plist"
bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$archived_plist")"
short_ver="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$archived_plist")"
build_num="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$archived_plist")"
non_exempt="$(/usr/libexec/PlistBuddy -c 'Print :ITSAppUsesNonExemptEncryption' "$archived_plist")"

echo "Archived Info.plist: id=$bundle_id version=$short_ver build=$build_num ITSAppUsesNonExemptEncryption=$non_exempt"
[[ "$bundle_id" == "com.openagents.app" ]] || { echo "Unexpected CFBundleIdentifier: $bundle_id" >&2; exit 1; }
[[ "$non_exempt" == "false" ]] || { echo "ITSAppUsesNonExemptEncryption must be false (got: $non_exempt)" >&2; exit 1; }
[[ -f "$archived_app/PsionicSans-Variable.ttf" && -f "$archived_app/PsionicMono-Variable.ttf" ]] || {
  echo "Missing PsionicSans-Variable.ttf or PsionicMono-Variable.ttf in archived bundle" >&2
  exit 1
}

echo "==> [4/5] Exporting signed App Store IPA..."
python3 - "$out/ExportOptions.plist" "$sha1" "$app_profile_name" <<'PY'
import plistlib, sys
with open(sys.argv[1], "wb") as fh:
    plistlib.dump({
        "method": "app-store-connect",
        "destination": "export",
        "signingStyle": "manual",
        "teamID": "HQWSG26L43",
        "signingCertificate": sys.argv[2],
        "provisioningProfiles": {"com.openagents.app": sys.argv[3]},
        "manageAppVersionAndBuildNumber": False,
        "uploadSymbols": True,
    }, fh)
PY

xcodebuild \
  -exportArchive \
  -archivePath "$out/OpenAgents.xcarchive" \
  -exportOptionsPlist "$out/ExportOptions.plist" \
  -exportPath "$out/upload" | tail -n 25

ipa_path="$(find "$out/upload" -maxdepth 1 -name '*.ipa' | head -n 1)"
[[ -n "$ipa_path" && -f "$ipa_path" ]] || { echo "No .ipa produced under $out/upload" >&2; exit 1; }

if [[ "$archive_only" == "1" ]]; then
  echo "Verified signed IPA export ($ipa_path) in --archive-only mode."
  exit 0
fi

echo "==> [5/5] Uploading $ipa_path ($short_ver build $build_num) to TestFlight (INTERNAL ONLY — no external testers)..."
keys="$(mktemp -d)"
trap 'rm -f "$keys/AuthKey_$ASC_API_KEY_ID.p8"; rmdir "$keys"' EXIT
cp "$ASC_API_PRIVATE_KEY_PATH" "$keys/AuthKey_$ASC_API_KEY_ID.p8"
API_PRIVATE_KEYS_DIR="$keys" xcrun altool \
  --upload-app \
  -t ios \
  -f "$ipa_path" \
  --apiKey "$ASC_API_KEY_ID" \
  --apiIssuer "$ASC_API_ISSUER_ID"

echo "OpenAgents $short_ver ($build_num) uploaded to App Store Connect / TestFlight (internal testing only)."
