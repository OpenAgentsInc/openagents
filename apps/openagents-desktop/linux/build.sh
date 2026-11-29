#!/usr/bin/env bash
# Firm reason: 5 (thin wrapper around coax, cc, wayland-scanner and pkg-config; holds no logic)
# Builds OpenAgents Desktop for Linux (GitHub #13781): page.coax + desktop core
# (coax/lib/agent/desktop/) + shared Wayland/Vulkan host (apps/shared/host/linux/).
#   apps/openagents-desktop/linux/build.sh [--stage-dir DIR] [--verify] [--smoke] [--flow-test] [--input-test] [--open] [--no-worker] [--web]
# --web: also build OpenAgentsWeb (web-main.c: GTK 4 + WebKitGTK 6 host for the shared web UI, #14167)
#        and stage the pinned web UI (../web-ui.tar.gz) as resources/WebUI. The native app links none of it.
# OpenAgents Desktop builds a single unified profile (#14116); --minimal and --full are accepted as no-op aliases.
# --stage-dir DIR: stage a clean release layout into DIR.
# --verify: run apps/openagents-desktop/v1-bundle-check.coax against the staged layout.
# --flow-test: the chat flow test (flow-test.sh) on the mock worker, headless.
# --input-test: the real window typed into and pressed in a headless compositor (input-test.sh).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
app_dir="$(cd "$here/.." && pwd)"
repo="$(cd "$here/../../.." && pwd)"

if [[ -z "${OA_DESKTOP_LINUX_BUILD:-}" ]] && command -v nix-shell >/dev/null 2>&1; then
  export OA_DESKTOP_LINUX_BUILD=1
  cmd="$(printf '%q ' "$here/build.sh" "$@")"
  web_pkgs=""
  for arg in "$@"; do if [[ "$arg" == --web ]]; then web_pkgs="gtk4 webkitgtk_6_0 json-glib libsoup_3 glib-networking"; fi; done
  # shellcheck disable=SC2086
  exec nix-shell -p gcc pkg-config openssl vulkan-headers vulkan-loader wayland wayland-scanner wayland-protocols wlr-protocols libxkbcommon dbus systemd mesa $web_pkgs \
    --run "exec $cmd"
fi

want_worker=1
stage_dir=""
want_verify=0
want_input_test=0
want_web=0
actions=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --minimal|--full) ;;  # unified build profile (#14116); kept as compatibility aliases
    --no-worker) want_worker=0 ;;
    --stage-dir)
      shift
      [[ $# -gt 0 && -n "${1:-}" ]] || { echo "build.sh: --stage-dir requires a directory" >&2; exit 2; }
      stage_dir="$1"
      ;;
    --verify) want_verify=1 ;;
    --web) want_web=1 ;;
    --smoke|--flow-test|--open) actions+=("$1") ;;
    --input-test) want_input_test=1; actions+=("$1") ;;
    *) echo "build.sh: unknown argument $1" >&2; exit 2 ;;
  esac
  shift
done

coax="${COAX:-$repo/coax/bin/coax}"
if [[ ! -x "$coax" ]]; then "$repo/coax/build.sh"; fi

work="$here/build"
mkdir -p "$work/c" "$work/wl" "$work/resources"

# 1. Compile page (app.coax), desktop core bridge (host-core.coax), entropy policy, and Wayland input/text.
app_src="$app_dir/app.coax"
"$coax" c "$app_src" --library --header "$work/c/gallery.h" > "$work/c/gallery.c"
"$coax" c "$app_dir/host-core.coax" --library --header "$work/c/core.h" > "$work/c/core.c"
"$coax" c "$repo/coax/lib/crypto/entropy.coax" --library --header "$work/c/entropy-policy.h" > "$work/c/entropy.c"
"$coax" c "$repo/metaverse-engine/host/wayland-input.coax" --library --header "$work/c/wayland-input.h" > "$work/c/wayland-input.c"
"$coax" c "$repo/metaverse-engine/host/wayland-text.coax" --library --header "$work/c/wayland-text.h" > "$work/c/wayland-text.c"

# 2. Emit the shared component and composition-v2 SPIR-V shaders.
"$coax" spirv "$repo/components/backend/gpu-shader.coax" --vertex chat_fx_vs --fragment chat_fx_fs -o "$work/resources/components.spv" 2> "$work/resources/components.spv.bindings"
"$coax" spirv "$repo/components/backend/composition-shader.coax" --vertex uc_vs --fragment uc_fs -o "$work/resources/composition.spv" 2> "$work/resources/composition.spv.bindings"

# 3. Generate Wayland protocol C bindings.
protocols="$(pkg-config --variable=pkgdatadir wayland-protocols)"
for spec in stable/xdg-shell/xdg-shell unstable/xdg-decoration/xdg-decoration-unstable-v1 unstable/text-input/text-input-unstable-v3; do
  name="$(basename "$spec")"
  wayland-scanner client-header "$protocols/$spec.xml" "$work/wl/$name-client-protocol.h"
  wayland-scanner private-code "$protocols/$spec.xml" "$work/wl/$name-protocol.c"
done

# 4. Compile C units and link OpenAgents.
p="$repo/coax/platform"
cflags=(-std=gnu11 -O2 -ffp-contract=off -fno-fast-math -fno-builtin-pow -w \
  -D_DEFAULT_SOURCE -DENGINE_WAYLAND_INPUT_V1 -DENGINE_WAYLAND_TEXT_V1 \
  -I"$work/c" -I"$work/wl" -I"$app_dir" -I"$repo/apps/shared/host/linux" \
  -I"$repo/metaverse/gpu" -I"$repo/metaverse/kms" -I"$p")

# shellcheck disable=SC2046
cc "${cflags[@]}" \
  "$here/main.c" \
  "$app_dir/carrier.c" \
  "$repo/apps/shared/host/linux/ui-host.c" \
  "$repo/apps/shared/host/linux/portal.c" \
  \
  "$work/c/gallery.c" "$work/c/core.c" "$work/c/entropy.c" \
  "$work/c/wayland-input.c" "$work/c/wayland-text.c" \
  "$repo/metaverse/gpu/vkc.c" "$repo/metaverse/gpu/vks.c" "$repo/metaverse/gpu/vkp.c" \
  "$work/wl/xdg-shell-protocol.c" "$work/wl/xdg-decoration-unstable-v1-protocol.c" "$work/wl/text-input-unstable-v3-protocol.c" \
  "$p/process-native.c" "$p/store-file-native.c" "$p/read-file-native.c" \
  "$p/socket-native.c" "$p/entropy-native.c" "$p/entropy-foreign.c" \
  $(pkg-config --cflags --libs wayland-client wayland-cursor xkbcommon libsystemd) \
  -Wl,--allow-multiple-definition -lvulkan -lpthread -lm -o "$work/OpenAgents.new"

rm -rf "$work/resources/fonts" "$work/resources/icons"
mkdir -p "$work/resources/fonts" "$work/resources/icons"
cp "$repo/components/fonts/"Geist* "$work/resources/fonts/"
cp "$repo/components/icons/"*.svg "$work/resources/icons/"
cp "$repo/components/NOTICE" "$work/resources/NOTICE"
mv "$work/OpenAgents.new" "$work/OpenAgents"
echo "built $work/OpenAgents"

# 4b. --web: OpenAgentsWeb, the same units with web-main.c (which includes main.c) and GTK 4 + WebKitGTK 6.
if [[ "$want_web" == 1 ]]; then
  # shellcheck disable=SC2046
  cc "${cflags[@]}" -D_GNU_SOURCE \
    "$here/web-main.c" \
    "$app_dir/carrier.c" \
    "$repo/apps/shared/host/linux/ui-host.c" \
    "$repo/apps/shared/host/linux/portal.c" \
    \
    "$work/c/gallery.c" "$work/c/core.c" "$work/c/entropy.c" \
    "$work/c/wayland-input.c" "$work/c/wayland-text.c" \
    "$repo/metaverse/gpu/vkc.c" "$repo/metaverse/gpu/vks.c" "$repo/metaverse/gpu/vkp.c" \
    "$work/wl/xdg-shell-protocol.c" "$work/wl/xdg-decoration-unstable-v1-protocol.c" "$work/wl/text-input-unstable-v3-protocol.c" \
    "$p/process-native.c" "$p/store-file-native.c" "$p/read-file-native.c" \
    "$p/socket-native.c" "$p/entropy-native.c" "$p/entropy-foreign.c" \
    $(pkg-config --cflags --libs wayland-client wayland-cursor xkbcommon libsystemd gtk4 webkitgtk-6.0 json-glib-1.0 libsoup-3.0) \
    -Wl,--allow-multiple-definition -lvulkan -lpthread -lm -o "$work/OpenAgentsWeb.new"
  mv "$work/OpenAgentsWeb.new" "$work/OpenAgentsWeb"
  rm -rf "$work/resources/WebUI"
  mkdir -p "$work/resources/WebUI"
  if [[ -n "${OA_WEB_UI_DIR:-}" && -f "${OA_WEB_UI_DIR}/index.html" ]]; then
    cp -R "${OA_WEB_UI_DIR}/." "$work/resources/WebUI/"
  else
    if [[ "${OA_WEB_UI_SKIP_BUILD:-0}" != "1" || ! -f "$repo/web/dist/desktop/index.html" ]]; then
      if [[ ! -d "$repo/web/node_modules" ]]; then
        pnpm --dir "$repo/web" install --offline || pnpm --dir "$repo/web" install
      fi
      pnpm --dir "$repo/web" build:desktop
    fi
    cp -R "$repo/web/dist/desktop/." "$work/resources/WebUI/"
  fi
  echo "built $work/OpenAgentsWeb"
fi

# The input test's virtual pointer (vpointer.c), when the wlroots protocols are here.
wlr="$(pkg-config --variable=pkgdatadir wlr-protocols 2>/dev/null || true)"
if [[ -n "$wlr" && -f "$wlr/unstable/wlr-virtual-pointer-unstable-v1.xml" ]]; then
  wayland-scanner client-header "$wlr/unstable/wlr-virtual-pointer-unstable-v1.xml" "$work/wl/wlr-virtual-pointer-unstable-v1-client-protocol.h"
  wayland-scanner private-code "$wlr/unstable/wlr-virtual-pointer-unstable-v1.xml" "$work/wl/wlr-virtual-pointer-unstable-v1-protocol.c"
  # shellcheck disable=SC2046
  cc -std=gnu11 -O2 -w -I"$work/wl" "$here/vpointer.c" "$work/wl/wlr-virtual-pointer-unstable-v1-protocol.c" \
    $(pkg-config --cflags --libs wayland-client) -o "$work/vpointer"
fi

# 5. Build workers, gitguard and resident daemon beside OpenAgents unless --no-worker is passed.
if [[ "$want_worker" == 1 ]]; then
  coax_hash="$(sha256sum "$coax" | cut -d " " -f 1)"
  worker_pairs=("openagents/runtime/oa-worker.coax:oa-worker:oa-worker" "openagents/workers/claudeworker.coax:claudeworker:claudeworker" "openagents/workers/gitguard.coax:gitguard:gitguard" "openagents/daemon/host.coax:host:coder-host")
  rm -f "$work/inky" "$work/mcworker" "$work/agyworker"
  for pair in "${worker_pairs[@]}"; do
    IFS=: read -r src_rel src_name dst_name <<< "$pair"
    if [[ -f "$repo/$src_rel" ]]; then
      COAX="$coax" "$repo/coax/web/tool.sh" "$repo/$src_rel" build-only < /dev/null > "$work/.$dst_name.log" 2>&1 || true
      built="$repo/coax/web/build/tools/$src_name-$coax_hash"
      # beside, then renamed over: a running daemon (coder-host serve outlives the app) keeps its old file
      if [[ -x "$built" ]]; then
        cp "$built" "$work/.$dst_name.new" && mv -f "$work/.$dst_name.new" "$work/$dst_name"
        rm -f "$work/.$dst_name.log"
      fi
    fi
  done
fi

# 6. Bundle native Psionic Inkling runtime and kernels when already built under psionic/build/.
inkling_dir="${OA_INKLING_BUILD_DIR:-$repo/psionic/build}"
if [[ -x "$inkling_dir/psionic-inkling-serve" ]]; then
  cp "$inkling_dir/psionic-inkling-serve" "$work/.psionic-inkling-serve.new"
  chmod 0755 "$work/.psionic-inkling-serve.new"
  mv -f "$work/.psionic-inkling-serve.new" "$work/psionic-inkling-serve"
fi
for kfile in inkling-kernels-cuda.cu inkling-kernels-vulkan.spv; do
  if [[ -f "$inkling_dir/$kfile" ]]; then
    cp "$inkling_dir/$kfile" "$work/$kfile"
  fi
done

# 7. Stage a clean release directory when --stage-dir is passed.
out_stage=""
if [[ -n "$stage_dir" ]]; then
  out_stage="$stage_dir"
  rm -rf "$out_stage"
  mkdir -p "$out_stage/resources/fonts" "$out_stage/resources/icons"
  install -m 0755 "$work/OpenAgents" "$out_stage/OpenAgents"
  stage_bins=(oa-worker claudeworker coder-host gitguard psionic-inkling-serve)
  for bin in "${stage_bins[@]}"; do
    if [[ -x "$work/$bin" ]]; then
      install -m 0755 "$work/$bin" "$out_stage/$bin"
    fi
  done
  for kfile in inkling-kernels-cuda.cu inkling-kernels-vulkan.spv; do
    if [[ -f "$work/$kfile" ]]; then
      install -m 0644 "$work/$kfile" "$out_stage/$kfile"
    fi
  done
  cp "$work/resources/components.spv" "$work/resources/composition.spv" "$out_stage/resources/"
  cp "$work/resources/fonts/"Geist* "$out_stage/resources/fonts/"
  cp "$work/resources/icons/"*.svg "$out_stage/resources/icons/"
  cp "$work/resources/NOTICE" "$out_stage/resources/NOTICE"
  cp "$here/openagents-desktop.desktop" "$out_stage/openagents-desktop.desktop"
  if [[ "$want_web" == 1 ]]; then
    install -m 0755 "$work/OpenAgentsWeb" "$out_stage/OpenAgentsWeb"
    cp -R "$work/resources/WebUI" "$out_stage/resources/WebUI"
  fi
  cp "$repo/components/NOTICE" "$out_stage/NOTICE"
  echo "staged bundle at $out_stage ($(du -sh "$out_stage" | cut -f 1))"

  if [[ "$want_verify" == 1 ]]; then
    v1_stage="${OA_V1_STAGE:-}"
    if [[ -z "$v1_stage" ]]; then
      if [[ -x "$out_stage/psionic-inkling-serve" ]]; then v1_stage=2; else v1_stage=1; fi
    fi
    vbc_args=(--platform linux --stage "$v1_stage")
    if [[ "$(uname -s)" != Linux ]]; then
      vbc_args+=(--skip-ld)
    fi
    COAX="$coax" "$repo/coax/web/tool.sh" "$app_dir/v1-bundle-check.coax" "${vbc_args[@]}" "$out_stage"
  fi
fi

# Headless runs draw on Mesa's software Vulkan (lavapipe) when no driver is set.
software_vulkan() {
  if [[ -z "${VK_DRIVER_FILES:-}" && -z "${VK_ICD_FILENAMES:-}" ]]; then
    for d in $(echo "${NIX_PROFILES:-} ${XDG_DATA_DIRS:-} /usr/share /run/opengl-driver/share" | tr ':' ' '); do
      for icd in "$d"/vulkan/icd.d/lvp_icd*.json "$d"/share/vulkan/icd.d/lvp_icd*.json; do
        if [[ -f "$icd" ]]; then export VK_DRIVER_FILES="$icd"; return; fi
      done
    done
    if [[ -d /nix/store ]]; then
      icd="$(ls -1 /nix/store/*mesa*/share/vulkan/icd.d/lvp_icd*.json 2>/dev/null | head -n 1 || true)"
      if [[ -n "$icd" ]]; then export VK_DRIVER_FILES="$icd"; fi
    fi
  fi
}

run_root="$work"

for arg in ${actions[@]+"${actions[@]}"}; do
  if [[ "$arg" == --smoke ]]; then
    software_vulkan
    "$run_root/OpenAgents" --smoke --resources "$run_root/resources"
  elif [[ "$arg" == --flow-test ]]; then
    software_vulkan
    "$here/flow-test.sh" --no-build
  elif [[ "$arg" == --input-test ]]; then
    "$here/input-test.sh" --no-build
  elif [[ "$arg" == --open ]]; then
    exec "$run_root/OpenAgents" --resources "$run_root/resources"
  fi
done
