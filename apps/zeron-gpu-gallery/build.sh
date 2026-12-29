#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
app_dir="$(pwd -P)"
repo_dir="$(cd ../.. && pwd -P)"
coax_bin="${COAX:-$repo_dir/vendor/coax/coax/bin/coax}"

if [[ ! -x "$coax_bin" ]]; then
  echo "ERROR: Coax compiler not found at $coax_bin" >&2
  exit 1
fi

macos_dir="$app_dir/macos"
build_dir="$app_dir/build"
gen_dir="$macos_dir/Generated"
obj_dir="$build_dir/obj"
bundle_dir="$build_dir/ZeronGpuGallery.app"
contents_dir="$bundle_dir/Contents"
bin_dir="$contents_dir/MacOS"
res_dir="$contents_dir/Resources"

mkdir -p "$gen_dir" "$obj_dir" "$bin_dir" "$res_dir"

echo "==> [1/4] Compiling single-source Coax Zeron GPU Gallery kernel -> C11..."
need_coax=0
if [[ ! -f "$obj_dir/coalesce_zeron_gallery.o" || ! -f "$gen_dir/coalesce_zeron_gallery.h" ]]; then
  need_coax=1
else
  for cf in "$repo_dir"/runtime/local/ui/zeron_kit/*.coax; do
    if [[ "$cf" -nt "$obj_dir/coalesce_zeron_gallery.o" ]]; then
      need_coax=1
      break
    fi
  done
fi

if [[ "$need_coax" -eq 1 ]]; then
  "$coax_bin" c "$repo_dir/runtime/local/ui/zeron_kit/zeron_gallery.coax" \
    --release --library \
    --header "$gen_dir/coalesce_zeron_gallery.h" \
    > "$gen_dir/coalesce_zeron_gallery.c"

  clang -std=c11 -O1 -Wall -Wextra -Wno-unused-parameter -Wno-unused-function -Wno-unused-variable -ffp-contract=off -fno-fast-math \
    -I"$gen_dir" \
    -c "$gen_dir/coalesce_zeron_gallery.c" \
    -o "$obj_dir/coalesce_zeron_gallery.o"
else
  echo "    (cached coalesce_zeron_gallery.o up to date)"
fi

clang -std=c11 -O2 -Wall -Wextra \
  -I"$repo_dir/runtime/local/ui/zeron_kit" -I"$repo_dir/runtime/local/ui/ui3d" -I"$gen_dir" \
  -c "$repo_dir/runtime/local/ui/zeron_kit/coalesce-zeron-gallery-bridge.c" \
  -o "$obj_dir/coalesce-zeron-gallery-bridge.o"

echo "==> [2/4] Compiling single-source Coax Zeron GPU shaders (Metal / SPIR-V / WGSL)..."
COAX="$coax_bin" bash "$repo_dir/runtime/local/ui/zeron_kit/shaders/compile-zeron-shaders.sh" "$gen_dir/shaders"
cp "$gen_dir/shaders/zeron_ui.metallib" "$res_dir/zeron_ui.metallib"
cp "$gen_dir/shaders/zeron_glyph.metallib" "$res_dir/zeron_glyph.metallib"

echo "==> [3/4] Staging Psionic Sans & Psionic Mono variable fonts..."
cp "$repo_dir/docs/design/psionic-typeface/fonts/PsionicSans-Variable.ttf" "$res_dir/PsionicSans-Variable.ttf"
cp "$repo_dir/docs/design/psionic-typeface/fonts/PsionicMono-Variable.ttf" "$res_dir/PsionicMono-Variable.ttf"
cp "$macos_dir/Info.plist" "$contents_dir/Info.plist"

echo "==> [4/4] Compiling thin Swift 6 Metal Pure-GPU Gallery binary..."
swiftc -O -wmo -num-threads 8 \
  -parse-as-library \
  -import-objc-header "$macos_dir/Bridge.h" \
  -I "$macos_dir" \
  -I "$repo_dir/runtime/local/ui/zeron_kit" \
  -I "$repo_dir/runtime/local/ui/ui3d" \
  -I "$gen_dir" \
  "$macos_dir/Sources/ZeronGlyphAtlas.swift" \
  "$macos_dir/Sources/ZeronGalleryHost.swift" \
  "$obj_dir/coalesce_zeron_gallery.o" \
  "$obj_dir/coalesce-zeron-gallery-bridge.o" \
  -framework AppKit \
  -framework Metal \
  -framework MetalKit \
  -framework CoreText \
  -framework CoreGraphics \
  -framework ImageIO \
  -framework UniformTypeIdentifiers \
  -o "$bin_dir/ZeronGpuGallery"

if otool -L "$bin_dir/ZeronGpuGallery" | grep -Eiq 'WebKit|JavaScriptCore|Electron'; then
  echo "ERROR: Forbidden WebKit/Electron linkage detected!" >&2
  exit 1
fi

codesign --force --deep -s - "$bundle_dir"
echo "==> Built $bundle_dir"
