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
