#!/usr/bin/env bash
# Firm reason: 5 (thin dev-channel artifact packaging and GitHub Release dev-latest publisher; holds no product logic).
# Cross-builds the bare OpenAgents Windows x64 dev bundle, computes its SHA-256, writes
# dev-manifest.json, and uploads both to the `dev-latest` prerelease on OpenAgentsInc/openagents
# so Windows dev installations self-update over HTTPS via GET /api/updates/manifest?channel=dev.
#   apps/desktop/publish-dev-release.sh [--arch x64] [--dry-run]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"

arch="x64"
dry_run=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch) shift; arch="${1:-x64}" ;;
    --dry-run) dry_run=1 ;;
    *) echo "publish-dev-release.sh: unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

version="$(tr -d '[:space:]' < "$here/VERSION" 2>/dev/null || echo "1.0.0")"
commit="$(git -C "$repo" rev-parse HEAD)"
short_commit="${commit:0:10}"
build_num="$(git -C "$repo" rev-list --count HEAD)"
published_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

out_root="${OA_DEV_RELEASE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/openagents/dev-release}"
win_dir="$out_root/windows-$arch"
zip_name="OpenAgents-windows-${arch}.zip"
zip_path="$out_root/$zip_name"
manifest_path="$out_root/dev-manifest.json"
mkdir -p "$out_root"

OA_BUILD_CHANNEL=dev OA_DESKTOP_BUILD="$win_dir" "$here/windows/build.sh" --arch "$arch"

rm -f "$zip_path"
python3 - "$win_dir" "$zip_path" <<'PY'
import os, sys, zipfile
src, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for root, dirs, files in os.walk(src):
        dirs.sort()
        files.sort()
        for f in files:
            if f == ".DS_Store":
                continue
            full = os.path.join(root, f)
            rel = os.path.relpath(full, src)
            arc = os.path.join("OpenAgents", rel).replace("\\", "/")
            zf.write(full, arc)
PY

sha256="$( (sha256sum "$zip_path" 2>/dev/null || shasum -a 256 "$zip_path") | awk '{print $1}' )"
size="$(wc -c < "$zip_path" | tr -d ' ')"
gh_repo="${OA_RELEASE_REPO:-OpenAgentsInc/openagents}"
asset_url="https://github.com/${gh_repo}/releases/download/dev-latest/${zip_name}"

oa_dev_schema="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["dev_release_index"]["schema"])' "$repo/protocols/proto/coder/app-update-v2.json")"
python3 - "$manifest_path" "$oa_dev_schema" "$commit" "$version" "$build_num" "$published_at" "$arch" "$asset_url" "$sha256" "$size" <<'PY'
import json, sys
out, schema_id, commit, version, build_s, pub, arch, url, sha, size_s = sys.argv[1:]
manifest = {
    "schema": schema_id,
    "commit": commit,
    "shortCommit": commit[:10],
    "version": version,
    "build": int(build_s),
    "publishedAt": pub,
    "assets": {
        f"windows-{arch}": {
            "url": url,
            "sha256": sha,
            "size": int(size_s),
            "format": "zip",
            "commit": commit,
            "version": version,
            "build": int(build_s),
        }
    },
}
with open(out, "w", encoding="utf-8") as f:
    json.dump(manifest, f, indent=2)
    f.write("\n")
PY

echo "packaged $zip_path ($size bytes, sha256=$sha256)"
echo "wrote $manifest_path (commit=$short_commit, version=$version, build=$build_num)"

if [[ "$dry_run" == "1" ]]; then
  exit 0
fi

command -v gh >/dev/null || { echo "publish-dev-release.sh: gh CLI required to publish dev-latest release" >&2; exit 1; }
notes="Automated dev-channel build for commit \`${short_commit}\` (v${version}, build ${build_num})."
if gh release view dev-latest --repo "$gh_repo" >/dev/null 2>&1; then
  gh release edit dev-latest --repo "$gh_repo" --target "$commit" --title "OpenAgents Dev Latest (${short_commit})" --notes "$notes"
  gh release upload dev-latest "$zip_path" "$manifest_path" --repo "$gh_repo" --clobber
else
  gh release create dev-latest "$zip_path" "$manifest_path" --repo "$gh_repo" --prerelease --target "$commit" --title "OpenAgents Dev Latest (${short_commit})" --notes "$notes"
fi
echo "published dev-latest on $gh_repo ($short_commit)"
