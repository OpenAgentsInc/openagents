#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
app_dir="$(pwd -P)"
linux_dir="$app_dir/linux"
macos_dir="$app_dir/macos"
repo_dir="$(cd ../.. && pwd -P)"
coax_bin="${COAX:-$repo_dir/vendor/coax/coax/bin/coax}"

if [[ ! -x "$coax_bin" ]]; then
  if [[ -x "$repo_dir/vendor/coax/coax/build.sh" ]]; then
    echo "==> [0/4] Bootstrapping Coax compiler via vendor/coax/coax/build.sh..."
    (cd "$repo_dir" && bash ./vendor/coax/coax/build.sh)
  fi
fi

if [[ ! -x "$coax_bin" ]]; then
  cached_coax="$(ls -1t "${HOME:-/tmp}"/.cache/coax-release/*/coax 2>/dev/null | head -n 1 || true)"
  if [[ -n "$cached_coax" && -x "$cached_coax" ]]; then
    coax_bin="$cached_coax"
  fi
fi

if [[ ! -x "$coax_bin" ]]; then
  echo "ERROR: Coax compiler not found at $coax_bin (run ./vendor/coax/coax/build.sh first)." >&2
  exit 1
fi

CC_BIN="${CC:-$(command -v gcc || command -v clang || true)}"
CXX_BIN="${CXX:-$(command -v g++ || command -v clang++ || true)}"
if [[ -z "$CC_BIN" || -z "$CXX_BIN" ]]; then
  echo "ERROR: C/C++ compiler (gcc/g++ or clang/clang++) not found." >&2
  exit 1
fi

for pkg in sdl3 freetype2 libcurl libpng libjpeg gl egl; do
  if ! pkg-config --exists "$pkg"; then
    echo "ERROR: Required pkg-config dependency '$pkg' is missing on Linux." >&2
    exit 1
  fi
done

build_dir="$app_dir/build/linux"
gen_dir="$build_dir/Generated"
obj_dir="$build_dir/obj"
resources_dir="$build_dir/Resources"
out_bin="$build_dir/PsionicCodeDesktop"

mkdir -p "$gen_dir" "$obj_dir" "$resources_dir"

echo "==> [1/4] Compiling #authority Coax 3D UI kernel (coalesce-ui3d-demo.coax -> C11)..."
"$coax_bin" c "$repo_dir/runtime/local/mobile/coalesce-ui3d-demo.coax" \
  --release --library \
  --header "$gen_dir/coalesce_ui3d_demo.h" \
  > "$gen_dir/coalesce_ui3d_demo.c"

"$CC_BIN" -std=c11 -O2 -Wall -Wextra -Wno-unused-parameter -Wno-unused-function -Wno-unused-variable -Wno-unknown-pragmas \
  -I"$macos_dir" -I"$gen_dir" \
  -c "$gen_dir/coalesce_ui3d_demo.c" \
  -o "$obj_dir/coalesce_ui3d_demo.o"

"$CC_BIN" -std=c11 -O2 -Wall -Wextra -Wno-unused-parameter \
  -I"$macos_dir" -I"$gen_dir" \
  -c "$macos_dir/coalesce-ui3d-bridge.c" \
  -o "$obj_dir/coalesce-ui3d-bridge.o"

echo "==> [2/4] Staging Pure-GPU GLSL shaders, Psionic fonts, Zeratul backdrop & icon..."
cp "$linux_dir/Shaders/PureGpuDesktopShaders.glsl" "$resources_dir/PureGpuDesktopShaders.glsl"
cp "$repo_dir/docs/design/psionic-typeface/fonts/PsionicSans-Variable.ttf" "$resources_dir/PsionicSans-Variable.ttf"
cp "$repo_dir/docs/design/psionic-typeface/fonts/PsionicMono-Variable.ttf" "$resources_dir/PsionicMono-Variable.ttf"
if [[ -f "$macos_dir/Assets/zeratul-onboarding-bg.jpg" ]]; then
  cp "$macos_dir/Assets/zeratul-onboarding-bg.jpg" "$resources_dir/zeratul-onboarding-bg.jpg"
fi
if [[ -f "$repo_dir/apps/psionic-mobile/ios/Assets.xcassets/AppIcon.appiconset/AppIcon.png" ]]; then
  cp "$repo_dir/apps/psionic-mobile/ios/Assets.xcassets/AppIcon.appiconset/AppIcon.png" "$resources_dir/AppIcon.png"
fi

echo "==> [3/4] Compiling Linux SDL3 + OpenGL 3.3 Core + FreeType2 Pure-GPU binary (0 WebKit / 0 Electron)..."
PKG_CFLAGS="$(pkg-config --cflags sdl3 freetype2 libcurl libpng libjpeg gl egl)"
PKG_LIBS="$(pkg-config --libs sdl3 freetype2 libcurl libpng libjpeg gl egl)"

# shellcheck disable=SC2086
"$CXX_BIN" -std=c++20 -O2 -Wall -Wextra -Wno-unused-parameter \
  -I"$linux_dir/src" -I"$macos_dir" -I"$gen_dir" \
  $PKG_CFLAGS \
  "$linux_dir/src/GlyphAtlas.cpp" \
  "$linux_dir/src/GlRenderer.cpp" \
  "$linux_dir/src/ZeratulClient.cpp" \
  "$linux_dir/src/DesktopEngine.cpp" \
  "$linux_dir/src/main.cpp" \
  "$obj_dir/coalesce_ui3d_demo.o" \
  "$obj_dir/coalesce-ui3d-bridge.o" \
  $PKG_LIBS -lpthread -lm \
  -o "$out_bin"

echo "==> [4/4] Verifying zero WebKit / JavaScriptCore / Electron linkage..."
if ldd "$out_bin" | grep -Eiq 'webkit|javascriptcore|electron|chromium'; then
  echo "ERROR: Forbidden WebKit/JavaScriptCore/Electron linkage detected in $out_bin!" >&2
  exit 1
fi

echo "==> Built $out_bin"
