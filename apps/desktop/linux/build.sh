#!/usr/bin/env bash
# Firm reason: 5 (thin Linux build wrapper around coax, cc, pkg-config, pnpm, and nix-shell; holds no logic).
# Builds $OA_DESKTOP_BUILD/OpenAgents (default: apps/desktop/build/linux/OpenAgents) on Linux / CoderOS.
#   apps/desktop/linux/build.sh [--install] [--open]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
desktop_dir="$(cd "$here/.." && pwd)"
repo="$(cd "$desktop_dir/../.." && pwd)"

# On NixOS / CoderOS, re-exec inside nix-shell when GTK4/WebKitGTK/pnpm dev packages are not in PATH.
need_nix=0
if ! command -v cc >/dev/null 2>&1 || ! command -v pkg-config >/dev/null 2>&1 || ! command -v pnpm >/dev/null 2>&1; then
  need_nix=1
elif ! pkg-config --exists gtk4 webkitgtk-6.0 json-glib-1.0 libsoup-3.0 2>/dev/null; then
  need_nix=1
fi
if [[ "$need_nix" == "1" && -z "${OA_BARE_LINUX_NIX:-}" ]] && command -v nix-shell >/dev/null 2>&1; then
  export OA_BARE_LINUX_NIX=1
  cmd="$(printf '%q ' "$here/build.sh" "$@")"
  exec nix-shell -p gcc pkg-config perl gtk4 webkitgtk_6_0 json-glib libsoup_3 glib-networking nodejs pnpm \
    --run "exec $cmd"
fi

open_app=0
install_desktop=0
channel="${OA_BUILD_CHANNEL:-dev}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --open) open_app=1 ;;
    --install) install_desktop=1 ;;
    --channel) shift; channel="${1:-dev}" ;;
    --production) channel="production" ;;
    *) echo "linux/build.sh: unknown argument: $1 (usage: linux/build.sh [--channel dev|production] [--install] [--open])" >&2; exit 2 ;;
  esac
  shift
done
case "$channel" in
  dev|production) ;;
  *) echo "linux/build.sh: --channel must be dev or production" >&2; exit 2 ;;
esac

coax="${COAX:-$repo/coax/bin/coax}"
if [[ ! -x "$coax" ]]; then
  "$repo/coax/build.sh"
fi

work="${OA_DESKTOP_BUILD:-$desktop_dir/build/linux}"
stage="$work.staging"
res="$stage/resources"
rm -rf "$stage"
mkdir -p "$stage/c" "$res/WebUI"

# 1. Compile Coax core + oa-worker binary in parallel
COAX_TOOL_BUILD_ONLY=1 COAX="$coax" "$repo/coax/web/tool.sh" "$repo/openagents/runtime/oa-worker.coax" < /dev/null > /dev/null &
worker_pid=$!

"$coax" c "$desktop_dir/core.coax" --library --header "$stage/c/core.h" > "$stage/c/core.c"
cc -std=gnu11 -O2 -w -c "$stage/c/core.c" -o "$stage/c/core.o"

# 2. Build bare @effect/ui bundle directly from in-repo web/
if [[ ! -d "$repo/web/node_modules" ]]; then
  pnpm --dir "$repo/web" install --offline || pnpm --dir "$repo/web" install
fi
pnpm --dir "$repo/web" build:bare
cp -R "$repo/web/dist/bare/." "$res/WebUI/"

# 3. Compile thin GTK 4 + WebKitGTK 6.0 host linked directly against Coax core.o
# shellcheck disable=SC2046
cc -std=gnu11 -O2 -Wall -Wextra -Wno-unused-parameter -D_GNU_SOURCE \
  -I"$desktop_dir" \
  "$here/main.c" \
  "$stage/c/core.o" \
  $(pkg-config --cflags --libs gtk4 webkitgtk-6.0 json-glib-1.0 libsoup-3.0) \
  -lm \
  -o "$stage/OpenAgents.bin"

# 4. Stage bundled Coax oa-worker + icon
wait "$worker_pid"
if command -v sha256sum >/dev/null 2>&1; then
  coax_hash="$(sha256sum "$coax" | awk '{print $1}')"
else
  coax_hash="$(shasum -a 256 "$coax" | awk '{print $1}')"
fi
cp "$repo/coax/web/build/tools/oa-worker-$coax_hash" "$res/oa-worker"
chmod +x "$res/oa-worker"
cp "$desktop_dir/resources/OpenAgents.png" "$res/OpenAgents.png"

# Stamp build identity for auto-updater (#14189)
oa_version="$(tr -d '[:space:]' < "$desktop_dir/VERSION" 2>/dev/null || echo "1.0.0")"
oa_commit="${OA_BUILD_COMMIT:-$(git -C "$repo" rev-parse HEAD 2>/dev/null || echo "0000000000000000000000000000000000000000")}"
oa_short="${oa_commit:0:10}"
oa_build="${OA_BUILD_NUMBER:-$(git -C "$repo" rev-list --count HEAD 2>/dev/null || echo "1")}"
oa_built_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
oa_arch="x64"
[[ "$(uname -m)" == "aarch64" || "$(uname -m)" == "arm64" ]] && oa_arch="arm64"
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
oa_esc() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
oa_build_schema="$(sed -n 's/^OA_BUILD_INFO_SCHEMA :: "\([^"]*\)";/\1/p' "$repo/coax/lib/agent/desktop/app-update.coax" | head -n 1)"
cat > "$res/build-info.json" <<JSON
{
  "schema": "$(oa_esc "$oa_build_schema")",
  "app": "desktop-bare",
  "channel": "$(oa_esc "$channel")",
  "version": "$(oa_esc "$oa_version")",
  "build": ${oa_build},
  "commit": "$(oa_esc "$oa_commit")",
  "shortCommit": "$(oa_esc "$oa_short")",
  "builtAt": "$(oa_esc "$oa_built_at")",
  "platform": "linux",
  "arch": "$(oa_esc "$oa_arch")",
  "repoPath": "$(oa_esc "$oa_repo_path")"
}
JSON

# 5. Emit launcher wrapper preserving NixOS GSettings schemas (GtkFileDialog) & GIO TLS modules outside nix-shell
gtk_schemas="$(pkg-config --variable=prefix gtk4 2>/dev/null || true)/share"
webkit_share="$(pkg-config --variable=prefix webkitgtk-6.0 2>/dev/null || true)/share"
extra_xdg=""
add_xdg_dir() {
  local d="$1"
  [[ -d "$d" ]] || return 0
  case ":${extra_xdg}:" in
    *":${d}:"*) return 0 ;;
  esac
  extra_xdg="${extra_xdg:+${extra_xdg}:}${d}"
}
for d in "$gtk_schemas" "$webkit_share"; do
  add_xdg_dir "$d"
  if [[ -d "$d/gsettings-schemas" ]]; then
    for sd in "$d/gsettings-schemas/"*; do
      add_xdg_dir "$sd"
    done
  fi
done
if [[ -n "${XDG_DATA_DIRS:-}" ]]; then
  for d in ${XDG_DATA_DIRS//:/ }; do
    if [[ "$d" == *gsettings-schemas* ]]; then
      add_xdg_dir "$d"
    fi
  done
fi
gio_mods="${GIO_EXTRA_MODULES:-}"
add_gio_dir() {
  local d="$1"
  [[ -d "$d" ]] || return 0
  case ":${gio_mods}:" in
    *":${d}:"*) return 0 ;;
  esac
  gio_mods="${gio_mods:+${gio_mods}:}${d}"
}
# Ensure glib-networking TLS backend (libgiognutls.so) is available to libsoup-3.0 outside nix-shell.
for d in ${GIO_EXTRA_MODULES//:/ } /nix/store/*glib-networking*/lib/gio/modules; do
  if [[ -f "$d/libgiognutls.so" ]]; then
    add_gio_dir "$d"
    break
  fi
done

cat > "$stage/OpenAgents" <<EOF
#!/usr/bin/env bash
set -euo pipefail
here="\$(cd "\$(dirname "\$0")" && pwd)"
if [[ -n "${extra_xdg}" ]]; then
  export XDG_DATA_DIRS="\${XDG_DATA_DIRS:+\${XDG_DATA_DIRS}:}${extra_xdg}"
fi
if [[ -n "${gio_mods}" ]]; then
  export GIO_EXTRA_MODULES="\${GIO_EXTRA_MODULES:+\${GIO_EXTRA_MODULES}:}${gio_mods}"
fi
exec "\$here/OpenAgents.bin" "\$@"
EOF
chmod +x "$stage/OpenAgents"
rm -rf "$stage/c"

# Swap staged output into place cleanly
rm -rf "${work}.old"
[[ -e "$work" ]] && mv "$work" "${work}.old"
mkdir -p "$(dirname "$work")"
mv "$stage" "$work"
rm -rf "${work}.old"
echo "built $work/OpenAgents"

if [[ "$install_desktop" == "1" ]]; then
  app_dir="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
  icon_dir="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/512x512/apps"
  mkdir -p "$app_dir" "$icon_dir"
  cp "$work/resources/OpenAgents.png" "$icon_dir/openagents.png"
  sed "s|__OPENAGENTS_EXEC__|$work/OpenAgents|g" "$here/openagents.desktop" > "$app_dir/openagents.desktop"
  if command -v xdg-mime >/dev/null 2>&1; then
    xdg-mime default openagents.desktop x-scheme-handler/openagents 2>/dev/null || true
  fi
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$app_dir" 2>/dev/null || true
  fi
  echo "installed $app_dir/openagents.desktop"
fi

if [[ "$open_app" == "1" ]]; then
  nohup "$work/OpenAgents" >/tmp/openagents-bare-linux.log 2>&1 &
  disown || true
fi
exit 0
