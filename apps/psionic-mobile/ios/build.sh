#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
ios_dir="$(pwd -P)"
app_dir="$(cd .. && pwd -P)"
repo_dir="$(cd ../../.. && pwd -P)"
coax_bin="${COAX:-$repo_dir/vendor/coax/coax/bin/coax}"

echo "==> [1/4] Generating #authority Coax C11 library (Generated/psionic_mobile_core.{c,h})..."
mkdir -p "$ios_dir/Generated"
"$coax_bin" c "$repo_dir/runtime/local/mobile/psionic-mobile-core.coax" \
  --release --library \
  --header "$ios_dir/Generated/psionic_mobile_core.h" \
  > "$ios_dir/Generated/psionic_mobile_core.c"

echo "==> [2/4] Building @openagentsinc/psionic-mobile Darklit WebUI bundle..."
PSIONIC_EMBEDDED_GENERATION="${PSIONIC_EMBEDDED_GENERATION:-1}" pnpm --dir "$app_dir" build
rm -rf "$ios_dir/Generated/WebUI"
cp -R "$app_dir/dist" "$ios_dir/Generated/WebUI"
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
    codesign --force --sign - --entitlements "$sim_ent" "$appex"
  done
fi
codesign --force --sign - --entitlements "$sim_ent" "$sim_app"
