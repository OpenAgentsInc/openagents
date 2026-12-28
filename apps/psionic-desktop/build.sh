#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
app_dir="$(pwd -P)"

if [[ "$(uname -s)" == "Linux" ]]; then
  exec bash "$app_dir/linux/build-linux.sh" "$@"
fi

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

echo "==> [1.5/4] Compiling #authority Coax 3D JARVIS UI kernel (zeratul-workbench-3d.coax -> C11)..."
"$coax_bin" c "$repo_dir/runtime/local/mobile/zeratul-workbench-3d.coax" \
  --release --library \
  --header "$gen_dir/zeratul_workbench_3d.h" \
  > "$gen_dir/zeratul_workbench_3d.c"

clang -std=c11 -O2 -Wall -Wextra -Wno-unused-parameter -Wno-unused-function -Wno-unused-variable -ffp-contract=off -fno-fast-math \
  -I"$macos_dir" -I"$gen_dir" \
  -c "$gen_dir/zeratul_workbench_3d.c" \
  -o "$obj_dir/zeratul_workbench_3d.o"

clang -std=c11 -O2 -Wall -Wextra \
  -I"$repo_dir/apps/psionic-mobile/ios" -I"$gen_dir" \
  -c "$repo_dir/apps/psionic-mobile/ios/zeratul-jarvis-bridge.c" \
  -o "$obj_dir/zeratul-jarvis-bridge.o"

echo "==> [1.6/4] Compiling #authority Coax UI3D Desktop & Core kernel (coalesce-ui3d-desktop.coax -> C11)..."
"$coax_bin" c "$repo_dir/runtime/local/ui/ui3d/coalesce-ui3d-desktop.coax" \
  --release --library \
  --header "$gen_dir/coalesce_ui3d_desktop.h" \
  > "$gen_dir/coalesce_ui3d_desktop.c"

clang -std=c11 -O2 -Wall -Wextra -Wno-unused-parameter -Wno-unused-function -Wno-unused-variable -ffp-contract=off -fno-fast-math \
  -I"$gen_dir" \
  -c "$gen_dir/coalesce_ui3d_desktop.c" \
  -o "$obj_dir/coalesce_ui3d_desktop.o"

clang -std=c11 -O2 -Wall -Wextra \
  -DCUI3D_CORE_GENERATED_HEADER=\"coalesce_ui3d_desktop.h\" \
  -I"$repo_dir/runtime/local/ui/ui3d" -I"$gen_dir" \
  -c "$repo_dir/runtime/local/ui/ui3d/coalesce-ui3d-core-bridge.c" \
  -o "$obj_dir/coalesce-ui3d-core-bridge.o"

clang -std=c11 -O2 -Wall -Wextra \
  -I"$repo_dir/runtime/local/ui/ui3d" -I"$gen_dir" \
  -c "$repo_dir/runtime/local/ui/ui3d/coalesce-ui3d-desktop-bridge.c" \
  -o "$obj_dir/coalesce-ui3d-desktop-bridge.o"

echo "==> [1.65/4] Compiling #authority Coax UI3D Zeron Component Suite (coalesce-ui3d-zeron.coax -> C11)..."
"$coax_bin" c "$repo_dir/runtime/local/ui/ui3d/coalesce-ui3d-zeron.coax" \
  --release --library \
  --header "$gen_dir/coalesce_ui3d_zeron.h" \
  > "$gen_dir/coalesce_ui3d_zeron.c"

clang -std=c11 -O2 -Wall -Wextra -Wno-unused-parameter -Wno-unused-function -Wno-unused-variable -ffp-contract=off -fno-fast-math \
  -I"$gen_dir" \
  -c "$gen_dir/coalesce_ui3d_zeron.c" \
  -o "$obj_dir/coalesce_ui3d_zeron.o"

clang -std=c11 -O2 -Wall -Wextra \
  -I"$repo_dir/runtime/local/ui/ui3d" -I"$gen_dir" \
  -c "$repo_dir/runtime/local/ui/ui3d/coalesce-ui3d-zeron-bridge.c" \
  -o "$obj_dir/coalesce-ui3d-zeron-bridge.o"

echo "==> [1.75/4] Compiling shared C11 RFC 8878 single-frame Zstd decompressor (pmc_zstd.c)..."
clang -std=c11 -O2 -Wall -Wextra -Wno-unused-parameter -Wno-unused-function \
  -I"$repo_dir/apps/psionic-mobile/native-zstd" \
  -c "$repo_dir/apps/psionic-mobile/native-zstd/pmc_zstd.c" \
  -o "$obj_dir/pmc_zstd.o"

echo "==> [1.85/4] Compiling #authority FenixNS policy + Tassadar C11 Tier-0A engine (psionic-exec-call.c)..."
"$coax_bin" c "$repo_dir/runtime/local/fenix/fenix-ns-policy.coax" \
  --release --library \
  --header "$gen_dir/fenix_ns_policy.h" \
  > "$gen_dir/fenix_ns_policy.c"

clang -std=c11 -O2 -Wall -Wextra -Wno-unused-parameter -Wno-unused-function -Wno-unused-variable -ffp-contract=off -fno-fast-math \
  -I"$gen_dir" \
  -c "$gen_dir/fenix_ns_policy.c" \
  -o "$obj_dir/fenix_ns_policy.o"

clang -std=c11 -O2 -Wall -Wextra -Wno-unused-parameter -Wno-unused-function \
  -I"$repo_dir/vendor/psionic/psionic/platform" \
  -c "$repo_dir/vendor/psionic/psionic/platform/psionic-exec-call.c" \
  -o "$obj_dir/psionic-exec-call.o"

clang -std=c11 -O2 -Wall -Wextra -Wno-unused-parameter -Wno-unused-function \
  -I"$repo_dir/runtime/local/fenix" -I"$gen_dir" -I"$repo_dir/vendor/psionic/psionic/platform" \
  -c "$repo_dir/runtime/local/fenix/fenix-tassadar-bridge.c" \
  -o "$obj_dir/fenix-tassadar-bridge.o"

echo "==> [2/4] Compiling single-source Coax HUD shaders (Metal / SPIR-V / WGSL) + onboarding JPEG blit..."
COAX="$coax_bin" bash "$repo_dir/runtime/local/ui/ui3d/shaders/compile-shaders.sh" "$gen_dir/shaders"
for shader_name in hud_backdrop hud_slab hud_glyph; do
  if [[ -f "$gen_dir/shaders/${shader_name}.metallib" ]]; then
    cp "$gen_dir/shaders/${shader_name}.metallib" "$resources_dir/${shader_name}.metallib"
  fi
  if [[ -f "$gen_dir/shaders/${shader_name}.metal" ]]; then
    cp "$gen_dir/shaders/${shader_name}.metal" "$resources_dir/${shader_name}.metal"
  fi
done
cp "$macos_dir/Shaders/PureGpuDesktopShaders.metal" "$resources_dir/PureGpuDesktopShaders.metal"
if xcrun -sdk macosx -find metal >/dev/null 2>&1 && xcrun -sdk macosx -find metallib >/dev/null 2>&1; then
  xcrun -sdk macosx metal -O2 -c "$macos_dir/Shaders/PureGpuDesktopShaders.metal" -o "$obj_dir/PureGpuDesktopShaders.air"
  xcrun -sdk macosx metallib "$obj_dir/PureGpuDesktopShaders.air" -o "$resources_dir/default.metallib"
fi

echo "==> [3/4] Staging Psionic Sans & Psionic Mono variable fonts, Zeratul backdrop & macOS AppIcon..."
cp "$repo_dir/docs/design/psionic-typeface/fonts/PsionicSans-Variable.ttf" "$resources_dir/PsionicSans-Variable.ttf"
cp "$repo_dir/docs/design/psionic-typeface/fonts/PsionicMono-Variable.ttf" "$resources_dir/PsionicMono-Variable.ttf"
if [[ -f "$macos_dir/Assets/zeratul-onboarding-bg.jpg" ]]; then
  cp "$macos_dir/Assets/zeratul-onboarding-bg.jpg" "$resources_dir/zeratul-onboarding-bg.jpg"
fi

# Stage bundled OARP1 compressed OpenAgents demo repo pack (shared with Psionic Mobile Build 33)
demo_pack_out="$resources_dir/DemoRepo/openagents-demo.oarp1.zst"
demo_pack_cache="$build_dir/openagents-demo.oarp1.zst"
demo_pack_sha_file="$build_dir/openagents-demo.head"
head_sha="$(git -C "$repo_dir" rev-parse --short=10 HEAD 2>/dev/null || echo unknown)"
mkdir -p "$resources_dir/DemoRepo"
if [[ -f "$demo_pack_cache" && -f "$demo_pack_sha_file" && "$(cat "$demo_pack_sha_file" 2>/dev/null || true)" == "$head_sha" ]]; then
  cp "$demo_pack_cache" "$demo_pack_out"
elif [[ -f "$repo_dir/apps/psionic-mobile/ios/Generated/DemoRepo/openagents-demo.oarp1.zst" ]]; then
  cp "$repo_dir/apps/psionic-mobile/ios/Generated/DemoRepo/openagents-demo.oarp1.zst" "$demo_pack_cache"
  cp "$demo_pack_cache" "$demo_pack_out"
  printf '%s' "$head_sha" > "$demo_pack_sha_file"
elif command -v node >/dev/null 2>&1 && [[ -f "$repo_dir/apps/psionic-mobile/scripts/build-mobile-repo-pack.mjs" ]]; then
  echo "==> [3.2/4] Building OARP1 compressed OpenAgents demo pack ($head_sha)..."
  if node "$repo_dir/apps/psionic-mobile/scripts/build-mobile-repo-pack.mjs" --out "$demo_pack_cache" >/dev/null 2>&1; then
    cp "$demo_pack_cache" "$demo_pack_out"
    printf '%s' "$head_sha" > "$demo_pack_sha_file"
  else
    echo "WARN: OARP1 demo pack build skipped (zstd unavailable?); Desktop will still support sync/mount." >&2
  fi
fi

cp "$macos_dir/Info.plist" "$contents_dir/Info.plist"

mobile_icon_png="$repo_dir/apps/psionic-mobile/ios/Assets.xcassets/AppIcon.appiconset/AppIcon.png"
cached_icns="$obj_dir/AppIcon.icns"
if [[ -f "$mobile_icon_png" ]]; then
  if [[ ! -f "$cached_icns" || "$mobile_icon_png" -nt "$cached_icns" ]]; then
    iconset_dir="$obj_dir/AppIcon.iconset"
    masked_png="$obj_dir/AppIcon-macos-1024.png"
    rm -rf "$iconset_dir" "$masked_png"
    mkdir -p "$iconset_dir"
    # Apply standard macOS squircle padding (824x824 centered in 1024x1024 with subtle shadow & rim)
    swift - "$mobile_icon_png" "$masked_png" <<'SWIFT'
import AppKit
import CoreGraphics

let args = CommandLine.arguments
let srcUrl = URL(fileURLWithPath: args[1])
let dstUrl = URL(fileURLWithPath: args[2])
guard let srcImg = NSImage(contentsOf: srcUrl),
      let srcCg = srcImg.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fputs("ERROR: Failed to load mobile AppIcon.png\n", stderr)
    exit(1)
}
let size = 1024
let colorSpace = CGColorSpaceCreateDeviceRGB()
guard let ctx = CGContext(
    data: nil,
    width: size,
    height: size,
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: colorSpace,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else { exit(1) }

ctx.interpolationQuality = .high
let inset: CGFloat = 100.0
let iconRect = CGRect(x: inset, y: inset, width: CGFloat(size) - inset * 2.0, height: CGFloat(size) - inset * 2.0)
let cornerRadius: CGFloat = 185.0
let squircle = CGPath(roundedRect: iconRect, cornerWidth: cornerRadius, cornerHeight: cornerRadius, transform: nil)

// Subtle macOS Dock drop shadow
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -18), blur: 32, color: CGColor(red: 0, green: 0, blue: 0, alpha: 0.45))
ctx.setFillColor(CGColor(red: 0.01, green: 0.02, blue: 0.05, alpha: 1.0))
ctx.addPath(squircle)
ctx.fillPath()
ctx.restoreGState()

// Draw mobile AppIcon clipped cleanly to macOS squircle
ctx.saveGState()
ctx.addPath(squircle)
ctx.clip()
ctx.draw(srcCg, in: iconRect)
ctx.restoreGState()

// Subtle specular cyan-blue outer rim so icon reads cleanly on dark & light Docks
ctx.saveGState()
ctx.addPath(squircle)
ctx.setStrokeColor(CGColor(red: 0.22, green: 0.72, blue: 0.98, alpha: 0.32))
ctx.setLineWidth(6.0)
ctx.strokePath()
ctx.restoreGState()

guard let outCg = ctx.makeImage() else { exit(1) }
let rep = NSBitmapImageRep(cgImage: outCg)
guard let pngData = rep.representation(using: .png, properties: [:]) else { exit(1) }
try pngData.write(to: dstUrl)
SWIFT
    for px in 16 32 128 256 512; do
      sips -z "$px" "$px" "$masked_png" --out "$iconset_dir/icon_${px}x${px}.png" >/dev/null
      px2=$((px * 2))
      sips -z "$px2" "$px2" "$masked_png" --out "$iconset_dir/icon_${px}x${px}@2x.png" >/dev/null
    done
    iconutil -c icns "$iconset_dir" -o "$cached_icns"
  fi
  cp "$cached_icns" "$resources_dir/AppIcon.icns"
fi

echo "==> [4/4] Compiling Swift 6 AppKit + MetalKit Pure-GPU binary (0 WebKit / 0 Electron)..."
swiftc -O -wmo -num-threads 8 \
  -parse-as-library \
  -import-objc-header "$macos_dir/Bridge.h" \
  -I "$macos_dir" \
  -I "$repo_dir/runtime/local/ui/ui3d" \
  -I "$repo_dir/apps/psionic-mobile/ios" \
  -I "$repo_dir/apps/psionic-mobile/native-zstd" \
  -I "$repo_dir/runtime/local/fenix" \
  -I "$repo_dir/vendor/psionic/psionic/platform" \
  -I "$gen_dir" \
  "$repo_dir/packages/ui/native/PureGpuMarkdownTableCore.swift" \
  "$repo_dir/apps/psionic-mobile/ios/Sources/RepoPackWorkspace.swift" \
  "$repo_dir/apps/psionic-mobile/ios/Sources/FenixTassadarBridge.swift" \
  "$repo_dir/apps/psionic-mobile/ios/Sources/FenixHttpfsSyncClient.swift" \
  "$macos_dir/Sources/Cui3dGlyphAtlas.swift" \
  "$macos_dir/Sources/ZeratulDaemonClient.swift" \
  "$macos_dir/Sources/PureGpuTBenchWorkbench.swift" \
  "$macos_dir/Sources/PureGpuPluginRegistry.swift" \
  "$macos_dir/Sources/PureGpuSlashCommands.swift" \
  "$macos_dir/Sources/PureGpuZeronThemeAndComposer.swift" \
  "$macos_dir/Sources/PureGpuZeronActivityTree.swift" \
  "$macos_dir/Sources/PureGpuZeronSidebar.swift" \
  "$macos_dir/Sources/PureGpuSidebarErgonomicsHost.swift" \
  "$macos_dir/Sources/PureGpuZeronSuiteHost.swift" \
  "$macos_dir/Sources/PureGpuDesktopEngine.swift" \
  "$macos_dir/Sources/PureGpuDesktopJarvisSupport.swift" \
  "$macos_dir/Sources/PureGpuDesktopFenixSandbox.swift" \
  "$macos_dir/Sources/PureGpuMinimalChatController.swift" \
  "$macos_dir/Sources/PureGpuOnboardingController.swift" \
  "$macos_dir/Sources/PureGpuZeratulController.swift" \
  "$macos_dir/Sources/PureGpuDesktopPerfBench.swift" \
  "$macos_dir/Sources/PureGpuDesktopApp.swift" \
  "$obj_dir/coalesce_ui3d_demo.o" \
  "$obj_dir/coalesce-ui3d-bridge.o" \
  "$obj_dir/coalesce_ui3d_desktop.o" \
  "$obj_dir/coalesce-ui3d-core-bridge.o" \
  "$obj_dir/coalesce-ui3d-desktop-bridge.o" \
  "$obj_dir/coalesce_ui3d_zeron.o" \
  "$obj_dir/coalesce-ui3d-zeron-bridge.o" \
  "$obj_dir/zeratul_workbench_3d.o" \
  "$obj_dir/zeratul-jarvis-bridge.o" \
  "$obj_dir/pmc_zstd.o" \
  "$obj_dir/fenix_ns_policy.o" \
  "$obj_dir/psionic-exec-call.o" \
  "$obj_dir/fenix-tassadar-bridge.o" \
  -framework AppKit \
  -framework CryptoKit \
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
