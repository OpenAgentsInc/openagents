#!/usr/bin/env bash
# Self-contained markdown vendoring script for Modules/PsiMarkdown.
# Reads the pinned enriched-markdown archive from ../../vendor-sources/enriched-markdown/
# (zero external ../mobile references) and verifies its SHA-256 against MANIFEST.json.
set -euo pipefail

APP_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ARCHIVE="$APP_ROOT/vendor-sources/enriched-markdown/enriched-markdown-1.2.0-cc403e25.tgz"
MANIFEST="$APP_ROOT/vendor-sources/MANIFEST.json"
MODULE_DIR="$APP_ROOT/Modules/PsiMarkdown"

if [[ ! -f "$ARCHIVE" ]]; then
  echo "Missing pinned enriched-markdown archive: $ARCHIVE" >&2
  exit 1
fi

EXPECTED_SHA="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).artifacts["enriched-markdown/enriched-markdown-1.2.0-cc403e25.tgz"].sha256' "$MANIFEST")"
ACTUAL_SHA="$(shasum -a 256 "$ARCHIVE" | awk '{print $1}')"
if [[ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]]; then
  echo "SHA-256 mismatch for $ARCHIVE: expected $EXPECTED_SHA, got $ACTUAL_SHA" >&2
  exit 1
fi

if [[ ! -d "$MODULE_DIR" ]]; then
  echo "PsiMarkdown module not yet scaffolded (Wave N1); archive integrity verified ($ACTUAL_SHA)."
  exit 0
fi

# Always sync dereferenced native vendor copies from vendor-sources/ so git stores each
# artifact once while SwiftPM/CMake see local real files inside each module (zero symlinks).
if [[ -d "$APP_ROOT/Modules/PsiHighlights" && ! -f "$APP_ROOT/Modules/PsiHighlights/lexer/psi_highlights.c" ]]; then
  rm -rf "$APP_ROOT/Modules/PsiHighlights/lexer"
  cp -R "$APP_ROOT/vendor-sources/highlights-c" "$APP_ROOT/Modules/PsiHighlights/lexer"
fi

if [[ -d "$APP_ROOT/Modules/PsiTerminal" && ! -f "$APP_ROOT/Modules/PsiTerminal/Vendor/ghostty-vt.xcframework/Info.plist" ]]; then
  mkdir -p "$APP_ROOT/Modules/PsiTerminal/Vendor"
  rm -rf "$APP_ROOT/Modules/PsiTerminal/Vendor/ghostty-vt.xcframework"
  cp -R "$APP_ROOT/vendor-sources/ghostty-vt/ios/ghostty-vt.xcframework" "$APP_ROOT/Modules/PsiTerminal/Vendor/ghostty-vt.xcframework"
fi

# Sync #authority Coax C11 mobile core into Modules/PsiPlatform/coax/generated (zero duplicate git blobs).
COAX_SRC_DIR="$APP_ROOT/../psionic-mobile/ios/Generated"
if [[ -d "$APP_ROOT/Modules/PsiPlatform" && -f "$COAX_SRC_DIR/psionic_mobile_core.c" && -f "$COAX_SRC_DIR/psionic_mobile_core.h" ]]; then
  mkdir -p "$APP_ROOT/Modules/PsiPlatform/coax/generated"
  cmp -s "$COAX_SRC_DIR/psionic_mobile_core.c" "$APP_ROOT/Modules/PsiPlatform/coax/generated/psionic_mobile_core.c" || cp "$COAX_SRC_DIR/psionic_mobile_core.c" "$APP_ROOT/Modules/PsiPlatform/coax/generated/psionic_mobile_core.c"
  cmp -s "$COAX_SRC_DIR/psionic_mobile_core.h" "$APP_ROOT/Modules/PsiPlatform/coax/generated/psionic_mobile_core.h" || cp "$COAX_SRC_DIR/psionic_mobile_core.h" "$APP_ROOT/Modules/PsiPlatform/coax/generated/psionic_mobile_core.h"
fi

# Sync native Zealot (Metal/NEON + Coax bundle) and Dragoon C11 sources into Modules/PsiLocalAI/vendor-native.
MOBILE_ROOT="$APP_ROOT/../psionic-mobile"
if [[ -d "$APP_ROOT/Modules/PsiLocalAI" && -d "$MOBILE_ROOT/native-zealot" && -d "$MOBILE_ROOT/native-dragoon" ]]; then
  LOCALAI_VENDOR="$APP_ROOT/Modules/PsiLocalAI/vendor-native"
  mkdir -p "$LOCALAI_VENDOR/zealot/include" "$LOCALAI_VENDOR/dragoon/include"
  for f in pmc_zealot.c pmc_zealot_metal.m; do
    cmp -s "$MOBILE_ROOT/native-zealot/$f" "$LOCALAI_VENDOR/zealot/$f" || cp "$MOBILE_ROOT/native-zealot/$f" "$LOCALAI_VENDOR/zealot/$f"
  done
  for f in pmc_zealot.h pmc_zealot_cartridge.h pmc_zealot_metal.h; do
    cmp -s "$MOBILE_ROOT/native-zealot/$f" "$LOCALAI_VENDOR/zealot/include/$f" || cp "$MOBILE_ROOT/native-zealot/$f" "$LOCALAI_VENDOR/zealot/include/$f"
  done
  for f in zealot_gym_bundle.c; do
    cmp -s "$COAX_SRC_DIR/$f" "$LOCALAI_VENDOR/zealot/$f" || cp "$COAX_SRC_DIR/$f" "$LOCALAI_VENDOR/zealot/$f"
  done
  for f in zealot_gym_bundle.h zealot_gate_metal_src.h; do
    cmp -s "$COAX_SRC_DIR/$f" "$LOCALAI_VENDOR/zealot/include/$f" || cp "$COAX_SRC_DIR/$f" "$LOCALAI_VENDOR/zealot/include/$f"
  done
  cmp -s "$MOBILE_ROOT/native-dragoon/pmc_dragoon.c" "$LOCALAI_VENDOR/dragoon/pmc_dragoon.c" || cp "$MOBILE_ROOT/native-dragoon/pmc_dragoon.c" "$LOCALAI_VENDOR/dragoon/pmc_dragoon.c"
  cmp -s "$COAX_SRC_DIR/dragoon_dq8.c" "$LOCALAI_VENDOR/dragoon/dragoon_dq8.c" || cp "$COAX_SRC_DIR/dragoon_dq8.c" "$LOCALAI_VENDOR/dragoon/dragoon_dq8.c"
  for f in pmc_dragoon.h dragoon-coax.h dragoon-model.h dragoon-prompt.h; do
    cmp -s "$MOBILE_ROOT/native-dragoon/$f" "$LOCALAI_VENDOR/dragoon/include/$f" || cp "$MOBILE_ROOT/native-dragoon/$f" "$LOCALAI_VENDOR/dragoon/include/$f"
  done
  cmp -s "$COAX_SRC_DIR/dragoon_dq8.h" "$LOCALAI_VENDOR/dragoon/include/dragoon_dq8.h" || cp "$COAX_SRC_DIR/dragoon_dq8.h" "$LOCALAI_VENDOR/dragoon/include/dragoon_dq8.h"
fi

# Always sync bundled link, file, and context-chip icons into Modules/PsiMarkdown/vendor/icons.
ICONS_SRC="$APP_ROOT/vendor-sources/icons"
ICONS_DEST="$MODULE_DIR/vendor/icons"
mkdir -p "$ICONS_DEST"
rm -rf "$ICONS_DEST/link-icons" "$ICONS_DEST/file-icons" "$ICONS_DEST/context-chip-icons"
cp -R "$ICONS_SRC/link-icons" "$ICONS_SRC/file-icons" "$ICONS_SRC/context-chip-icons" "$ICONS_DEST/"

DEST="$MODULE_DIR/vendor/enrm"
STAMP="$DEST/.tarball"
FINGERPRINT="$(basename "$ARCHIVE"):$ACTUAL_SHA"

if [[ -f "$STAMP" && "$(cat "$STAMP")" == "$FINGERPRINT" ]]; then
  exit 0
fi

rm -rf "$DEST"
mkdir -p "$DEST"
tar -xzf "$ARCHIVE" -C "$DEST" --strip-components=1 \
  package/ios package/cpp package/LICENSE package/vendor-grammars.mjs package/vendor-ratex.mjs package/ratex-version.json
node "$DEST/vendor-grammars.mjs" --from-npm \
  --vendor-dir "$DEST/cpp/highlight/vendor" \
  --manifest "$DEST/cpp/highlight/grammar-versions.json"
node "$DEST/vendor-ratex.mjs" \
  --manifest "$DEST/ratex-version.json" \
  --output "$DEST/ios/vendor"
echo "$FINGERPRINT" > "$STAMP"
