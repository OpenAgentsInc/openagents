#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
app_dir="$(pwd -P)"
macos_dir="$app_dir/macos"
repo_dir="$(cd ../.. && pwd -P)"
coax_bin="${COAX:-$repo_dir/vendor/coax/coax/bin/coax}"

if [[ ! -x "$coax_bin" ]]; then
  echo "ERROR: Coax compiler not found at $coax_bin (run ./vendor/coax/coax/build.sh first)." >&2
  exit 1
fi

build_dir="$app_dir/build"
gen_dir="$macos_dir/Generated"
obj_dir="$build_dir/obj"
bundle_dir="$build_dir/PsionicCodeDesktop.app"
contents_dir="$bundle_dir/Contents"
macos_bin_dir="$contents_dir/MacOS"
resources_dir="$contents_dir/Resources"

mkdir -p "$gen_dir" "$obj_dir" "$macos_bin_dir" "$resources_dir"

echo "==> [1/4] Compiling #authority Coax 3D UI kernel (coalesce-ui3d-demo.coax -> C11)..."
"$coax_bin" c "$repo_dir/runtime/local/mobile/coalesce-ui3d-demo.coax" \
  --release --library \
  --header "$gen_dir/coalesce_ui3d_demo.h" \
  > "$gen_dir/coalesce_ui3d_demo.c"

clang -std=c11 -O2 -Wall -Wextra -Wno-unused-parameter -Wno-unused-function \
  -I"$macos_dir" -I"$gen_dir" \
  -c "$gen_dir/coalesce_ui3d_demo.c" \
  -o "$obj_dir/coalesce_ui3d_demo.o"

clang -std=c11 -O2 -Wall -Wextra \
  -I"$macos_dir" -I"$gen_dir" \
  -c "$macos_dir/coalesce-ui3d-bridge.c" \
  -o "$obj_dir/coalesce-ui3d-bridge.o"

echo "==> [2/4] Compiling PureGpuDesktopShaders.metal..."
cp "$macos_dir/Shaders/PureGpuDesktopShaders.metal" "$resources_dir/PureGpuDesktopShaders.metal"
if xcrun -sdk macosx -find metal >/dev/null 2>&1 && xcrun -sdk macosx -find metallib >/dev/null 2>&1; then
  xcrun -sdk macosx metal -O2 -c "$macos_dir/Shaders/PureGpuDesktopShaders.metal" -o "$obj_dir/PureGpuDesktopShaders.air"
  xcrun -sdk macosx metallib "$obj_dir/PureGpuDesktopShaders.air" -o "$resources_dir/default.metallib"
fi

echo "==> [3/4] Staging Psionic Sans & Psionic Mono variable fonts..."
cp "$repo_dir/docs/design/psionic-typeface/fonts/PsionicSans-Variable.ttf" "$resources_dir/PsionicSans-Variable.ttf"
cp "$repo_dir/docs/design/psionic-typeface/fonts/PsionicMono-Variable.ttf" "$resources_dir/PsionicMono-Variable.ttf"
cp "$macos_dir/Info.plist" "$contents_dir/Info.plist"

echo "==> [4/4] Compiling Swift 6 AppKit + MetalKit Pure-GPU binary (0 WebKit / 0 Electron)..."
swiftc -O \
  -parse-as-library \
  -import-objc-header "$macos_dir/Bridge.h" \
  -I "$macos_dir" \
  -I "$gen_dir" \
  "$macos_dir/Sources/Cui3dGlyphAtlas.swift" \
  "$macos_dir/Sources/ZeratulDaemonClient.swift" \
  "$macos_dir/Sources/PureGpuDesktopEngine.swift" \
  "$macos_dir/Sources/PureGpuZeratulController.swift" \
  "$macos_dir/Sources/PureGpuDesktopApp.swift" \
  "$obj_dir/coalesce_ui3d_demo.o" \
  "$obj_dir/coalesce-ui3d-bridge.o" \
  -framework AppKit \
  -framework Metal \
  -framework MetalKit \
  -framework CoreText \
  -framework CoreGraphics \
  -framework QuartzCore \
  -framework ImageIO \
  -framework UniformTypeIdentifiers \
  -o "$macos_bin_dir/PsionicCodeDesktop"

if otool -L "$macos_bin_dir/PsionicCodeDesktop" | grep -Eiq 'WebKit|JavaScriptCore|Electron'; then
  echo "ERROR: Forbidden WebKit/JavaScriptCore/Electron linkage detected in PsionicCodeDesktop!" >&2
  exit 1
fi

codesign --force --deep -s - "$bundle_dir"
echo "==> Built $bundle_dir"
