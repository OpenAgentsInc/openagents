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
pnpm --dir "$app_dir" build
rm -rf "$ios_dir/Generated/WebUI"
cp -R "$app_dir/dist" "$ios_dir/Generated/WebUI"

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
