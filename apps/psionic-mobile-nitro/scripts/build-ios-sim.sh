#!/usr/bin/env bash
# Canonical iOS Simulator build script for Psionic Code (Nitro UI).
# Never uses CODE_SIGNING_ALLOWED=NO (which strips entitlements and breaks Keychain -34018).
set -euo pipefail

APP_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CONFIG="${1:-Debug}"
UDID="${SIMULATOR_UDID:-}"
DERIVED="${DERIVED_DATA_PATH:-$APP_ROOT/.nitro/build}"

if [[ -n "$UDID" ]]; then
  DEST="platform=iOS Simulator,id=$UDID"
else
  DEST="generic/platform=iOS Simulator"
fi

cd "$APP_ROOT"
exec xcodebuild \
  -project ios/PsionicCode.xcodeproj \
  -scheme PsionicCode \
  -configuration "$CONFIG" \
  -destination "$DEST" \
  -derivedDataPath "$DERIVED" \
  CODE_SIGN_IDENTITY=- \
  CODE_SIGNING_REQUIRED=NO \
  build
