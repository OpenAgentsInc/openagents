#!/usr/bin/env bash
# Firm reason: 5 (thin Electron macOS release packager, Apple notarytool wrapper, and GCS release uploader).
# Builds, Developer ID signs, notarizes, staples, checksums, and uploads OpenAgents Electron Desktop
# installers (DMG + ZIP) to the public GCP release bucket `gs://openagentsgemini-cli-releases/desktop/<tag>/`
# and mirrors the active channel pointer (`desktop/latest/`, `desktop/beta/`, or `desktop/dev/`) for auto-updates.
#
# Usage:
#   apps/desktop/publish-gcs-release.sh --version 1.0.0-rc1 [--arch arm64|x64] [--channel prod|beta|dev] [--bucket gs://openagentsgemini-cli-releases/desktop] [--no-sync-channel] [--skip-notarize] [--dry-run]
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"

VERSION=""
ARCH="$(uname -m)"
[[ "$ARCH" == "arm64" || "$ARCH" == "aarch64" ]] && ARCH="arm64" || ARCH="x64"
BUCKET="${OA_DESKTOP_RELEASE_BUCKET:-gs://openagentsgemini-cli-releases/desktop}"
CHANNEL="prod"
SYNC_CHANNEL=1
SKIP_NOTARIZE=0
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version) shift; VERSION="${1:-}" ;;
    --arch) shift; ARCH="${1:-}" ;;
    --bucket) shift; BUCKET="${1:-}" ;;
    --channel) shift; CHANNEL="${1:-prod}" ;;
    --sync-channel) SYNC_CHANNEL=1 ;;
    --no-sync-channel) SYNC_CHANNEL=0 ;;
    --skip-notarize) SKIP_NOTARIZE=1 ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help)
      sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "publish-gcs-release.sh: unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

if [[ -z "$VERSION" ]]; then
  echo "ERROR: --version is required (e.g. --version 1.0.0-rc1)" >&2
  exit 2
fi
VERSION="${VERSION#v}"
TAG="v${VERSION}"
BUCKET="${BUCKET%/}"

case "$CHANNEL" in
  prod|latest) CHANNEL="prod"; CHANNEL_DIR="latest" ;;
  beta) CHANNEL_DIR="beta" ;;
  dev) CHANNEL_DIR="dev" ;;
  *) echo "ERROR: unsupported --channel '$CHANNEL' (expected prod, beta, or dev)" >&2; exit 2 ;;
esac

if [[ "$ARCH" != "arm64" && "$ARCH" != "x64" ]]; then
  echo "ERROR: unsupported --arch '$ARCH' (expected arm64 or x64)" >&2
  exit 2
fi

if [[ -z "${CLOUDSDK_CONFIG:-}" && -d "$HOME/work/.secrets/gcloud-sa-config" ]]; then
  export CLOUDSDK_CONFIG="$HOME/work/.secrets/gcloud-sa-config"
fi

if [[ -f "$HOME/work/.secrets/appstoreconnect.env" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$HOME/work/.secrets/appstoreconnect.env"
  set +a
fi

SIGN_IDENTITY="${CSC_NAME:-${OA_DEVELOPER_ID_APPLICATION:-OpenAgents, Inc. (HQWSG26L43)}}"
SIGN_IDENTITY="${SIGN_IDENTITY#Developer ID Application: }"
export CSC_NAME="$SIGN_IDENTITY"
export CSC_IDENTITY_AUTO_DISCOVERY=true
export OA_VERSION="$VERSION"
export OA_CHANNEL="$CHANNEL"
export OA_TARGET="darwin-${ARCH}"

COMMIT="$(git -C "$REPO" rev-parse HEAD)"
SHORT_COMMIT="${COMMIT:0:12}"
PUBLISHED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
GCS_PREFIX="${BUCKET}/${TAG}"
PUBLIC_BASE="https://storage.googleapis.com/${GCS_PREFIX#gs://}"

echo "=== OpenAgents Electron Desktop macOS Release ==="
echo "Version:  ${VERSION} (${TAG})"
echo "Target:   darwin-${ARCH} (channel=${CHANNEL})"
echo "Commit:   ${SHORT_COMMIT}"
echo "Bucket:   ${GCS_PREFIX}"
echo "Identity: ${SIGN_IDENTITY}"

if [[ ! -d "$REPO/node_modules" ]]; then
  pnpm --dir "$REPO" install --offline || pnpm --dir "$REPO" install
fi
if [[ ! -d "$REPO/apps/web/node_modules" ]]; then
  pnpm --dir "$REPO/apps/web" install --offline || pnpm --dir "$REPO/apps/web" install
fi
if [[ ! -d "$HERE/node_modules" ]]; then
  pnpm --dir "$HERE" install --offline || pnpm --dir "$HERE" install
fi

# 1. Build renderer + main + preload and package signed DMG + ZIP via electron-builder.
pnpm --dir "$HERE" build
pnpm --dir "$HERE" run package -- --installer

DMG_PATH="$HERE/dist/openagents-desktop-mac-${ARCH}.dmg"
ZIP_PATH="$HERE/dist/openagents-desktop-mac-${ARCH}.zip"
YML_PATH="$HERE/dist/latest-mac.yml"

for f in "$DMG_PATH" "$ZIP_PATH"; do
  if [[ ! -f "$f" ]]; then
    echo "ERROR: expected packaged artifact missing: $f" >&2
    ls -la "$HERE/dist" >&2 || true
    exit 1
  fi
done

# 2. Verify code signature and embedded auto-updater config on the signed .app bundle.
APP_DIR="$HERE/dist/$([[ "$ARCH" == "arm64" ]] && echo "mac-arm64" || echo "mac")/OpenAgents.app"
if [[ -d "$APP_DIR" ]]; then
  if [[ ! -f "$APP_DIR/Contents/Resources/app-update.yml" ]]; then
    echo "ERROR: missing embedded auto-updater config: $APP_DIR/Contents/Resources/app-update.yml" >&2
    exit 1
  fi
  codesign --verify --deep --strict --verbose=2 "$APP_DIR"
fi

# 3. Notarize + staple DMG (and notarize ZIP) using App Store Connect API key.
NOTARIZED=false
if [[ "$SKIP_NOTARIZE" == "0" ]]; then
  if [[ -n "${ASC_API_PRIVATE_KEY_PATH:-}" && -f "${ASC_API_PRIVATE_KEY_PATH}" && -n "${ASC_API_KEY_ID:-}" && -n "${ASC_API_ISSUER_ID:-}" ]]; then
    echo "Submitting DMG to Apple notary service..."
    xcrun notarytool submit "$DMG_PATH" \
      --key "$ASC_API_PRIVATE_KEY_PATH" \
      --key-id "$ASC_API_KEY_ID" \
      --issuer "$ASC_API_ISSUER_ID" \
      --wait
    xcrun stapler staple "$DMG_PATH"
    xcrun stapler validate "$DMG_PATH"
    spctl -a -vv --type open --context context:primary-signature "$DMG_PATH" || true

    echo "Submitting ZIP to Apple notary service..."
    xcrun notarytool submit "$ZIP_PATH" \
      --key "$ASC_API_PRIVATE_KEY_PATH" \
      --key-id "$ASC_API_KEY_ID" \
      --issuer "$ASC_API_ISSUER_ID" \
      --wait
    NOTARIZED=true
  else
    echo "ERROR: Missing ASC_API_KEY_ID / ASC_API_ISSUER_ID / ASC_API_PRIVATE_KEY_PATH for notarization (pass --skip-notarize only for unsigned local tests)." >&2
    exit 1
  fi
fi

# 4. Generate SHA256SUMS and release-manifest.json.
STAGE="$HERE/dist/gcs-${TAG}-${ARCH}"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp "$DMG_PATH" "$STAGE/openagents-desktop-mac-${ARCH}.dmg"
cp "$ZIP_PATH" "$STAGE/openagents-desktop-mac-${ARCH}.zip"
[[ -f "$YML_PATH" ]] && cp "$YML_PATH" "$STAGE/latest-mac.yml"

DMG_SHA="$(shasum -a 256 "$STAGE/openagents-desktop-mac-${ARCH}.dmg" | awk '{print $1}')"
DMG_SIZE="$(wc -c < "$STAGE/openagents-desktop-mac-${ARCH}.dmg" | tr -d ' ')"
ZIP_SHA="$(shasum -a 256 "$STAGE/openagents-desktop-mac-${ARCH}.zip" | awk '{print $1}')"
ZIP_SIZE="$(wc -c < "$STAGE/openagents-desktop-mac-${ARCH}.zip" | tr -d ' ')"

cat > "$STAGE/SHA256SUMS" <<SUMS
${DMG_SHA}  openagents-desktop-mac-${ARCH}.dmg
${ZIP_SHA}  openagents-desktop-mac-${ARCH}.zip
SUMS

python3 - "$STAGE/release-manifest.json" "$VERSION" "$TAG" "$COMMIT" "$SHORT_COMMIT" "$PUBLISHED_AT" "$ARCH" "$PUBLIC_BASE" "$DMG_SHA" "$DMG_SIZE" "$ZIP_SHA" "$ZIP_SIZE" "$NOTARIZED" <<'PY'
import json, sys
out, version, tag, commit, short_commit, published_at, arch, base, dmg_sha, dmg_size, zip_sha, zip_size, notarized = sys.argv[1:]
manifest = {
    "manifestFormat": "desktop-gcs-release-v1",
    "version": version,
    "tag": tag,
    "commit": commit,
    "shortCommit": short_commit,
    "publishedAt": published_at,
    "notarized": notarized == "true",
    "artifacts": {
        f"darwin-{arch}": {
            "dmg": {
                "filename": f"openagents-desktop-mac-{arch}.dmg",
                "url": f"{base}/openagents-desktop-mac-{arch}.dmg",
                "sha256": dmg_sha,
                "sizeBytes": int(dmg_size),
            },
            "zip": {
                "filename": f"openagents-desktop-mac-{arch}.zip",
                "url": f"{base}/openagents-desktop-mac-{arch}.zip",
                "sha256": zip_sha,
                "sizeBytes": int(zip_size),
            },
        }
    },
}
with open(out, "w", encoding="utf-8") as f:
    json.dump(manifest, f, indent=2)
    f.write("\n")
PY

echo "DMG: ${DMG_SIZE} bytes  sha256=${DMG_SHA}"
echo "ZIP: ${ZIP_SIZE} bytes  sha256=${ZIP_SHA}"
cat "$STAGE/release-manifest.json"

GCS_CHANNEL_PREFIX="${BUCKET}/${CHANNEL_DIR}"

if [[ "$DRY_RUN" == "1" ]]; then
  echo "[dry-run] Skipping GCS upload to ${GCS_PREFIX} (channel pointer: ${GCS_CHANNEL_PREFIX}, sync=${SYNC_CHANNEL})"
  exit 0
fi

# 5. Upload versioned artifacts to public GCS release bucket.
gcloud storage cp \
  --cache-control="public, max-age=31536000, immutable" \
  "$STAGE/openagents-desktop-mac-${ARCH}.dmg" \
  "$STAGE/openagents-desktop-mac-${ARCH}.zip" \
  "${GCS_PREFIX}/"

gcloud storage cp \
  --cache-control="public, max-age=60" \
  "$STAGE/SHA256SUMS" \
  "$STAGE/release-manifest.json" \
  "${GCS_PREFIX}/"

if [[ -f "$STAGE/latest-mac.yml" ]]; then
  gcloud storage cp \
    --cache-control="public, max-age=60" \
    "$STAGE/latest-mac.yml" \
    "${GCS_PREFIX}/"
fi

# 6. Mirror release artifacts + updater metadata into the mutable channel pointer (`desktop/latest/`, etc.)
#    using a short cache-control TTL (never immutable) so openagents.com `/update/api/<channel>/desktop/openagents/*`
#    serves updates immediately without redeploying the web app.
if [[ "$SYNC_CHANNEL" == "1" ]]; then
  CHANNEL_FILES=(
    "${GCS_PREFIX}/openagents-desktop-mac-${ARCH}.dmg"
    "${GCS_PREFIX}/openagents-desktop-mac-${ARCH}.zip"
    "${GCS_PREFIX}/SHA256SUMS"
    "${GCS_PREFIX}/release-manifest.json"
  )
  if [[ -f "$STAGE/latest-mac.yml" ]]; then
    CHANNEL_FILES+=("${GCS_PREFIX}/latest-mac.yml")
  fi
  gcloud storage cp \
    --cache-control="public, max-age=60" \
    "${CHANNEL_FILES[@]}" \
    "${GCS_CHANNEL_PREFIX}/"
  echo "SYNCED channel pointer (${CHANNEL_DIR}) => ${GCS_CHANNEL_PREFIX}/"
fi

echo "PUBLISHED ${TAG} (darwin-${ARCH}) => ${PUBLIC_BASE}/"
