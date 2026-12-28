// Firm reason: 6 (Auto-generated Metal GPU ABI struct header derived from single-source Coax definitions; do not edit by hand — run `node scripts/gen-ui3d-abi.mjs`).
#ifndef COALESCE_UI3D_TYPES_METAL_INC
#define COALESCE_UI3D_TYPES_METAL_INC
#include <metal_stdlib>
using namespace metal;

// ThemeGpuGlobals (vendor/coax/coax/lib/ui_core/backend/gpu.coax): 192 B, align 16 B, 0 pad bytes
struct ThemeGpuGlobals {
    float4 viewport_and_dpr;
    float4 timing_and_theme;
    float4 camera_pos_focal;
    float4 canvas_ground;
    float4 ink_primary;
    float4 ink_muted;
    float4 accent_tint;
    float4 frame_line;
    float4 sem_ok;
    float4 sem_alert;
    float4 sem_warn;
    float4 sem_info;
};
static_assert(sizeof(ThemeGpuGlobals) == 192, "ThemeGpuGlobals: size");
static_assert(alignof(ThemeGpuGlobals) == 16, "ThemeGpuGlobals: align");
static_assert(__builtin_offsetof(ThemeGpuGlobals, viewport_and_dpr) == 0, "ThemeGpuGlobals.viewport_and_dpr: offset");
static_assert(__builtin_offsetof(ThemeGpuGlobals, timing_and_theme) == 16, "ThemeGpuGlobals.timing_and_theme: offset");
static_assert(__builtin_offsetof(ThemeGpuGlobals, camera_pos_focal) == 32, "ThemeGpuGlobals.camera_pos_focal: offset");
static_assert(__builtin_offsetof(ThemeGpuGlobals, canvas_ground) == 48, "ThemeGpuGlobals.canvas_ground: offset");
static_assert(__builtin_offsetof(ThemeGpuGlobals, ink_primary) == 64, "ThemeGpuGlobals.ink_primary: offset");
static_assert(__builtin_offsetof(ThemeGpuGlobals, ink_muted) == 80, "ThemeGpuGlobals.ink_muted: offset");
static_assert(__builtin_offsetof(ThemeGpuGlobals, accent_tint) == 96, "ThemeGpuGlobals.accent_tint: offset");
static_assert(__builtin_offsetof(ThemeGpuGlobals, frame_line) == 112, "ThemeGpuGlobals.frame_line: offset");
static_assert(__builtin_offsetof(ThemeGpuGlobals, sem_ok) == 128, "ThemeGpuGlobals.sem_ok: offset");
static_assert(__builtin_offsetof(ThemeGpuGlobals, sem_alert) == 144, "ThemeGpuGlobals.sem_alert: offset");
static_assert(__builtin_offsetof(ThemeGpuGlobals, sem_warn) == 160, "ThemeGpuGlobals.sem_warn: offset");
static_assert(__builtin_offsetof(ThemeGpuGlobals, sem_info) == 176, "ThemeGpuGlobals.sem_info: offset");

// Ui3dInstance (vendor/coax/coax/lib/ui_core/backend/gpu.coax): 96 B, align 16 B, 0 pad bytes
struct Ui3dInstance {
    float4 rect;
    float4 clip_rect;
    float4 fill_color;
    float4 accent_color;
    float4 params;
    float4 extra;
};
static_assert(sizeof(Ui3dInstance) == 96, "Ui3dInstance: size");
static_assert(alignof(Ui3dInstance) == 16, "Ui3dInstance: align");
static_assert(__builtin_offsetof(Ui3dInstance, rect) == 0, "Ui3dInstance.rect: offset");
static_assert(__builtin_offsetof(Ui3dInstance, clip_rect) == 16, "Ui3dInstance.clip_rect: offset");
static_assert(__builtin_offsetof(Ui3dInstance, fill_color) == 32, "Ui3dInstance.fill_color: offset");
static_assert(__builtin_offsetof(Ui3dInstance, accent_color) == 48, "Ui3dInstance.accent_color: offset");
static_assert(__builtin_offsetof(Ui3dInstance, params) == 64, "Ui3dInstance.params: offset");
static_assert(__builtin_offsetof(Ui3dInstance, extra) == 80, "Ui3dInstance.extra: offset");

// GlyphQuadInstance (vendor/coax/coax/lib/ui_core/backend/gpu.coax): 64 B, align 16 B, 0 pad bytes
struct GlyphQuadInstance {
    float4 dst_rect;
    float4 uv_rect;
    float4 color;
    float4 clip_rect;
};
static_assert(sizeof(GlyphQuadInstance) == 64, "GlyphQuadInstance: size");
static_assert(alignof(GlyphQuadInstance) == 16, "GlyphQuadInstance: align");
static_assert(__builtin_offsetof(GlyphQuadInstance, dst_rect) == 0, "GlyphQuadInstance.dst_rect: offset");
static_assert(__builtin_offsetof(GlyphQuadInstance, uv_rect) == 16, "GlyphQuadInstance.uv_rect: offset");
static_assert(__builtin_offsetof(GlyphQuadInstance, color) == 32, "GlyphQuadInstance.color: offset");
static_assert(__builtin_offsetof(GlyphQuadInstance, clip_rect) == 48, "GlyphQuadInstance.clip_rect: offset");

// StrokeInstance (runtime/local/ui/ui3d/slab_v2.coax): 80 B, align 16 B, 0 pad bytes
struct StrokeInstance {
    float4 ctrl;
    float4 end_w;
    float4 arc_dash;
    float4 ink;
    float4 meta;
};
static_assert(sizeof(StrokeInstance) == 80, "StrokeInstance: size");
static_assert(alignof(StrokeInstance) == 16, "StrokeInstance: align");
static_assert(__builtin_offsetof(StrokeInstance, ctrl) == 0, "StrokeInstance.ctrl: offset");
static_assert(__builtin_offsetof(StrokeInstance, end_w) == 16, "StrokeInstance.end_w: offset");
static_assert(__builtin_offsetof(StrokeInstance, arc_dash) == 32, "StrokeInstance.arc_dash: offset");
static_assert(__builtin_offsetof(StrokeInstance, ink) == 48, "StrokeInstance.ink: offset");
static_assert(__builtin_offsetof(StrokeInstance, meta) == 64, "StrokeInstance.meta: offset");

// TriInstance (runtime/local/ui/ui3d/slab_v2.coax): 96 B, align 16 B, 0 pad bytes
struct TriInstance {
    float4 ab;
    float4 c_meta;
    float4 ink_a;
    float4 ink_b;
    float4 ink_c;
    float4 clip_rect;
};
static_assert(sizeof(TriInstance) == 96, "TriInstance: size");
static_assert(alignof(TriInstance) == 16, "TriInstance: align");
static_assert(__builtin_offsetof(TriInstance, ab) == 0, "TriInstance.ab: offset");
static_assert(__builtin_offsetof(TriInstance, c_meta) == 16, "TriInstance.c_meta: offset");
static_assert(__builtin_offsetof(TriInstance, ink_a) == 32, "TriInstance.ink_a: offset");
static_assert(__builtin_offsetof(TriInstance, ink_b) == 48, "TriInstance.ink_b: offset");
static_assert(__builtin_offsetof(TriInstance, ink_c) == 64, "TriInstance.ink_c: offset");
static_assert(__builtin_offsetof(TriInstance, clip_rect) == 80, "TriInstance.clip_rect: offset");

// ImageInstance (runtime/local/ui/ui3d/slab_v2.coax): 64 B, align 16 B, 0 pad bytes
struct ImageInstance {
    float4 rect;
    float4 uv;
    float4 tint;
    float4 meta;
};
static_assert(sizeof(ImageInstance) == 64, "ImageInstance: size");
static_assert(alignof(ImageInstance) == 16, "ImageInstance: align");
static_assert(__builtin_offsetof(ImageInstance, rect) == 0, "ImageInstance.rect: offset");
static_assert(__builtin_offsetof(ImageInstance, uv) == 16, "ImageInstance.uv: offset");
static_assert(__builtin_offsetof(ImageInstance, tint) == 32, "ImageInstance.tint: offset");
static_assert(__builtin_offsetof(ImageInstance, meta) == 48, "ImageInstance.meta: offset");

// ClipRect (runtime/local/ui/ui3d/clip_table.coax): 32 B, align 16 B, 0 pad bytes
struct ClipRect {
    float4 rect;
    float4 radii;
};
static_assert(sizeof(ClipRect) == 32, "ClipRect: size");
static_assert(alignof(ClipRect) == 16, "ClipRect: align");
static_assert(__builtin_offsetof(ClipRect, rect) == 0, "ClipRect.rect: offset");
static_assert(__builtin_offsetof(ClipRect, radii) == 16, "ClipRect.radii: offset");

// HudFrostQuad (runtime/local/ui/ui3d/shaders/hud_frost.coax): 80 B, align 16 B, 0 pad bytes
struct HudFrostQuad {
    float4 rect;
    float4 radii;
    float4 clip_rect;
    float4 tint;
    float4 params;
};
static_assert(sizeof(HudFrostQuad) == 80, "HudFrostQuad: size");
static_assert(alignof(HudFrostQuad) == 16, "HudFrostQuad: align");
static_assert(__builtin_offsetof(HudFrostQuad, rect) == 0, "HudFrostQuad.rect: offset");
static_assert(__builtin_offsetof(HudFrostQuad, radii) == 16, "HudFrostQuad.radii: offset");
static_assert(__builtin_offsetof(HudFrostQuad, clip_rect) == 32, "HudFrostQuad.clip_rect: offset");
static_assert(__builtin_offsetof(HudFrostQuad, tint) == 48, "HudFrostQuad.tint: offset");
static_assert(__builtin_offsetof(HudFrostQuad, params) == 64, "HudFrostQuad.params: offset");

#endif // COALESCE_UI3D_TYPES_METAL_INC
