#include <metal_stdlib>
using namespace metal;

// ---------------------------------------------------------------------------
// Single-Source Coax GPU ABI Compile-Time Verification Unit (#15157).
//
// Hand-maintained Pass 1b (`cui3dOnboardingBgVertex` / `cui3dOnboardingBgFragment`)
// is retired: all 7 desktop HUD shaders (`hud_backdrop`, `hud_slab`, `hud_glyph`,
// `hud_stroke`, `hud_tri`, `hud_image`, `hud_frost`) compile directly from
// single-source Coax (`runtime/local/ui/ui3d/shaders/*.coax`) to Metal, SPIR-V,
// and WGSL.
//
// Compiling this file during `apps/psionic-desktop/build.sh` enforces every
// Metal `static_assert` for size, alignment, and `__builtin_offsetof` across
// all GPU-shared ABI structs emitted by `scripts/gen-ui3d-abi.mjs`.
// ---------------------------------------------------------------------------
#include "coalesce_ui3d_types.metal.inc"

kernel void cui3dAbiParityProbe(
    constant ThemeGpuGlobals& globals [[buffer(0)]],
    device const Ui3dInstance* instances [[buffer(1)]],
    device const GlyphQuadInstance* glyphs [[buffer(2)]],
    device const StrokeInstance* strokes [[buffer(3)]],
    device const TriInstance* tris [[buffer(4)]],
    device const ImageInstance* images [[buffer(5)]],
    device const ClipRect* clips [[buffer(6)]],
    device const HudFrostQuad* frosts [[buffer(7)]]
) {
    (void)globals;
    (void)instances;
    (void)glyphs;
    (void)strokes;
    (void)tris;
    (void)images;
    (void)clips;
    (void)frosts;
}
