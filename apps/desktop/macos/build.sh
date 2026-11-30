#!/usr/bin/env bash
# Firm reason: 5 (thin macOS build wrapper around coax, clang, swiftc, pnpm, and codesign; holds no logic).
# Builds $OA_DESKTOP_BUILD/OpenAgents.app (default: apps/desktop/build/OpenAgents.app).
#   apps/desktop/macos/build.sh [--open]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
desktop_dir="$(cd "$here/.." && pwd)"
repo="$(cd "$desktop_dir/../.." && pwd)"
coax="${COAX:-$repo/coax/bin/coax}"
open_app=0
channel="${OA_BUILD_CHANNEL:-dev}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --open) open_app=1 ;;
    --channel) shift; channel="${1:-dev}" ;;
    --production) channel="production" ;;
    *) echo "macos/build.sh: unknown argument: $1 (usage: macos/build.sh [--channel dev|production] [--open])" >&2; exit 2 ;;
  esac
  shift
done
case "$channel" in
  dev|production) ;;
  *) echo "macos/build.sh: --channel must be dev or production" >&2; exit 2 ;;
esac

if [[ ! -x "$coax" ]]; then
  "$repo/coax/build.sh"
fi

work="${OA_DESKTOP_BUILD:-$desktop_dir/build}"
app="$work/OpenAgents.app"
stage="$work/OpenAgents.app.staging"
res="$stage/Contents/Resources"
rm -rf "$stage"
mkdir -p "$work/c" "$stage/Contents/MacOS" "$res/WebUI"

# 1. Compile Coax core + oa-worker binary in parallel
COAX_TOOL_BUILD_ONLY=1 COAX="$coax" "$repo/coax/web/tool.sh" "$repo/openagents/runtime/oa-worker.coax" < /dev/null > /dev/null &
worker_pid=$!

"$coax" c "$desktop_dir/core.coax" --library --header "$work/c/core.h" > "$work/c/core.c"
/usr/bin/clang -std=gnu11 -mmacosx-version-min=14.0 -O2 -w -c "$work/c/core.c" -o "$work/c/core.o"

# 2. Build bare @effect/ui bundle directly from in-repo web/
if [[ ! -d "$repo/web/node_modules" ]]; then
  pnpm --dir "$repo/web" install --offline || pnpm --dir "$repo/web" install
fi
pnpm --dir "$repo/web" build:bare
cp -R "$repo/web/dist/bare/." "$res/WebUI/"

# 3. Compile thin AppKit + WKWebView Swift host linked directly against Coax core.o
arch="$(uname -m)"
target_triple="arm64-apple-macos14.0"
if [[ "$arch" == "x86_64" ]]; then
  target_triple="x86_64-apple-macos14.0"
fi
xcrun -sdk macosx swiftc -O -swift-version 5 -parse-as-library -target "$target_triple" \
  -import-objc-header "$desktop_dir/Bridge.h" \
  "$here/main.swift" \
  "$work/c/core.o" \
  -framework AppKit -framework WebKit -framework AuthenticationServices \
  -o "$stage/Contents/MacOS/OpenAgents"

# 4. Stage bundled Coax oa-worker + metadata + desktop icon + ad-hoc codesign
wait "$worker_pid"
coax_hash="$(shasum -a 256 "$coax" | cut -d " " -f 1)"
cp "$repo/coax/web/build/tools/oa-worker-$coax_hash" "$res/oa-worker"
chmod +x "$res/oa-worker"

cp "$here/Info.plist" "$stage/Contents/Info.plist"
cp "$desktop_dir/resources/OpenAgents.icns" "$res/OpenAgents.icns"

# Stamp build identity (channel, version, build, commit, persistent repo root) for auto-updater (#14189)
oa_version="$(tr -d '[:space:]' < "$desktop_dir/VERSION" 2>/dev/null || echo "1.0.0")"
oa_commit="${OA_BUILD_COMMIT:-$(git -C "$repo" rev-parse HEAD 2>/dev/null || echo "0000000000000000000000000000000000000000")}"
oa_short="${oa_commit:0:10}"
oa_build="${OA_BUILD_NUMBER:-$(git -C "$repo" rev-list --count HEAD 2>/dev/null || echo "1")}"
oa_built_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
oa_arch="arm64"
[[ "$arch" == "x86_64" ]] && oa_arch="x64"
oa_repo_path=""
if [[ "$channel" == "dev" ]]; then
  if [[ -n "${OA_BUILD_REPO_PATH:-}" ]]; then
    oa_repo_path="$OA_BUILD_REPO_PATH"
  else
    git_common="$(git -C "$repo" rev-parse --git-common-dir 2>/dev/null || true)"
    if [[ -n "$git_common" ]]; then
      [[ "$git_common" = /* ]] || git_common="$repo/$git_common"
      oa_repo_path="$(cd "$git_common/.." 2>/dev/null && pwd || echo "$repo")"
    else
      oa_repo_path="$repo"
    fi
  fi
fi
oa_build_schema="$(sed -n 's/^OA_BUILD_INFO_SCHEMA :: "\([^"]*\)";/\1/p' "$repo/coax/lib/agent/desktop/app-update.coax" | head -n 1)"
python3 - "$res/build-info.json" "$stage/Contents/Info.plist" "$oa_build_schema" "$channel" "$oa_version" "$oa_build" "$oa_commit" "$oa_short" "$oa_built_at" "$oa_arch" "$oa_repo_path" <<'PY'
import json, plistlib, sys
bi_path, plist_path, schema_id, channel, version, build_s, commit, short_c, built_at, arch, repo_path = sys.argv[1:]
build_n = int(build_s) if build_s.isdigit() else 1
info = {
    "schema": schema_id,
    "app": "desktop-bare",
    "channel": channel,
    "version": version,
    "build": build_n,
    "commit": commit,
    "shortCommit": short_c,
    "builtAt": built_at,
    "platform": "macos",
    "arch": arch,
    "repoPath": repo_path,
}
with open(bi_path, "w", encoding="utf-8") as f:
    json.dump(info, f, indent=2)
    f.write("\n")
with open(plist_path, "rb") as f:
    pl = plistlib.load(f)
pl["CFBundleShortVersionString"] = version
pl["CFBundleVersion"] = str(build_n)
pl["OAChannel"] = channel
pl["OACommit"] = commit
pl["OABuild"] = build_n
pl["OARepoRoot"] = repo_path
with open(plist_path, "wb") as f:
    plistlib.dump(pl, f)
PY
codesign --force --sign - "$stage" >/dev/null

rm -rf "$work/OpenAgents.app.old"
[[ -e "$app" ]] && mv "$app" "$work/OpenAgents.app.old"
mv "$stage" "$app"
rm -rf "$work/OpenAgents.app.old"
echo "built $app"
[[ "$open_app" == "1" ]] && open -n "$app"
exit 0
