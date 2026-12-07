#!/usr/bin/env bash
# Firm reason: 5 (Reproducible release packaging wrapper: compiles openagents-host, packages tarball, and signs Ed25519 manifest via native update.coax verifier).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"

VERSION=""
URL=""
OUT_DIR=""
KEY_ID=""
KEY_HEX="${OA_UPDATE_SIGN_KEY_HEX:-${OA_UPDATE_SIGN_SEED_HEX:-}}"
MLDSA65_SEED_HEX="${OA_UPDATE_SIGN_MLDSA65_SEED_HEX:-}"
USE_V2=1
EPHEMERAL=0
BUILD_NUM=""
NOTES=""
PREBUILT_BIN=""

usage() {
  cat <<'EOF'
Usage: release-host-binary.sh --version X.Y.Z --url HTTPS_URL --out-dir DIR [options]

Builds (or packages --binary PATH) openagents-host into a reproducible tarball,
signs the openagents.desktop.update.v1 or hybrid openagents.desktop.update.v2
manifest (Ed25519 + ML-DSA-65) via host.coax's native update.coax codec, and
self-verifies signature(s) and SHA-256 checksum.

Production signing seeds live in GCP Secret Manager (project: openagentsgemini):
  OA_UPDATE_SIGN_KEY_HEX           <- secret: oa-update-sign-ed25519-seed-hex
  OA_UPDATE_SIGN_MLDSA65_SEED_HEX  <- secret: oa-update-sign-mldsa65-seed-hex

Options:
  --version X.Y.Z          SemVer version string (required)
  --url URL                Download URL embedded in signed manifest (required)
  --out-dir DIR            Output directory for tarball + manifest JSON (required)
  --binary PATH            Package an already-compiled binary instead of rebuilding
  --v2                     Dual-sign hybrid Ed25519 + ML-DSA-65 (openagents.desktop.update.v2, default)
  --legacy-v1              Opt-in classical-only Ed25519 (openagents.desktop.update.v1)
  --key-id ID              Trusted key ID (default: openagents-desktop-2026-v2 for --v2, openagents-desktop-2026-v1 for --legacy-v1)
  --key-hex HEX64          64-hex Ed25519 seed (or OA_UPDATE_SIGN_KEY_HEX / OA_UPDATE_SIGN_SEED_HEX)
  --mldsa65-seed-hex HEX64 64-hex ML-DSA-65 seed for --v2 (or OA_UPDATE_SIGN_MLDSA65_SEED_HEX)
  --ephemeral-test-key     Generate ephemeral keypair(s) for local/CI drills
  --build N                Optional integer build number
  --notes TEXT             Optional release notes
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    --url) URL="$2"; shift 2 ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    --binary) PREBUILT_BIN="$2"; shift 2 ;;
    --v2) USE_V2=1; shift ;;
    --legacy-v1) USE_V2=0; shift ;;
    --key-id) KEY_ID="$2"; shift 2 ;;
    --key-hex) KEY_HEX="$2"; shift 2 ;;
    --mldsa65-seed-hex) MLDSA65_SEED_HEX="$2"; USE_V2=1; shift 2 ;;
    --ephemeral-test-key) EPHEMERAL=1; shift ;;
    --build) BUILD_NUM="$2"; shift 2 ;;
    --notes) NOTES="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "release-host-binary.sh: unknown option $1" >&2; usage >&2; exit 2 ;;
  esac
done

[[ -n "$VERSION" && -n "$URL" && -n "$OUT_DIR" ]] || { usage >&2; exit 2; }
mkdir -p "$OUT_DIR"

OS_TAG="$(uname -s | tr '[:upper:]' '[:lower:]')"
ARCH_TAG="$(uname -m)"
case "$ARCH_TAG" in
  aarch64) ARCH_TAG="arm64" ;;
  x86_64|amd64) ARCH_TAG="x64" ;;
esac

COAX_BIN="${COAX:-$REPO/vendor/coax/coax/bin/coax}"
COAX_HASH="$(shasum -a 256 "$COAX_BIN" | cut -d ' ' -f 1)"
HOST_BIN="$REPO/vendor/coax/coax/web/build/tools/host-$COAX_HASH"

if [[ -z "$PREBUILT_BIN" ]]; then
  COAX_TOOL_BUILD_ONLY=1 COAX="$COAX_BIN" "$REPO/vendor/coax/coax/web/tool.sh" "$REPO/apps/daemon/host.coax" >/dev/null
  PREBUILT_BIN="$HOST_BIN"
elif [[ ! -x "$HOST_BIN" ]]; then
  COAX_TOOL_BUILD_ONLY=1 COAX="$COAX_BIN" "$REPO/vendor/coax/coax/web/tool.sh" "$REPO/apps/daemon/host.coax" >/dev/null
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cp "$PREBUILT_BIN" "$WORK/openagents-host"
chmod 755 "$WORK/openagents-host"
printf '%s\n' "$VERSION" > "$WORK/version"

ARCHIVE="${OUT_DIR}/openagents-host-${VERSION}-${OS_TAG}-${ARCH_TAG}.tar.gz"
MANIFEST="${OUT_DIR}/openagents-host-${VERSION}-${OS_TAG}-${ARCH_TAG}.update.json"

tar -C "$WORK" -czf "$ARCHIVE" openagents-host version

if [[ -z "$KEY_ID" ]]; then
  if [[ "$USE_V2" == "1" ]]; then
    KEY_ID="openagents-desktop-2026-v2"
  else
    KEY_ID="openagents-desktop-2026-v1"
  fi
fi

sign_args=(
  release-sign
  --version "$VERSION"
  --url "$URL"
  --archive "$ARCHIVE"
  --out "$MANIFEST"
  --bundle-id "com.openagents.environment"
  --key-id "$KEY_ID"
)
if [[ "$USE_V2" == "1" ]]; then
  sign_args+=(--v2)
fi
[[ -n "$BUILD_NUM" ]] && sign_args+=(--build "$BUILD_NUM")
[[ -n "$NOTES" ]] && sign_args+=(--notes "$NOTES")

if [[ "$EPHEMERAL" == "1" ]]; then
  sign_args+=(--ephemeral-test-key)
  OA_UPDATE_SIGN_KEY_HEX="" OA_UPDATE_SIGN_SEED_HEX="" OA_UPDATE_SIGN_MLDSA65_SEED_HEX="" "$HOST_BIN" "${sign_args[@]}"
else
  [[ -n "$KEY_HEX" ]] || { echo "release-host-binary.sh: provide --key-hex, OA_UPDATE_SIGN_KEY_HEX, OA_UPDATE_SIGN_SEED_HEX, or --ephemeral-test-key" >&2; exit 2; }
  if [[ "$USE_V2" == "1" ]]; then
    [[ -n "$MLDSA65_SEED_HEX" ]] || { echo "release-host-binary.sh: --v2 requires --mldsa65-seed-hex, OA_UPDATE_SIGN_MLDSA65_SEED_HEX, or --ephemeral-test-key" >&2; exit 2; }
    OA_UPDATE_SIGN_KEY_HEX="$KEY_HEX" OA_UPDATE_SIGN_MLDSA65_SEED_HEX="$MLDSA65_SEED_HEX" "$HOST_BIN" "${sign_args[@]}"
  else
    OA_UPDATE_SIGN_KEY_HEX="$KEY_HEX" OA_UPDATE_SIGN_MLDSA65_SEED_HEX="" "$HOST_BIN" "${sign_args[@]}"
  fi
fi
