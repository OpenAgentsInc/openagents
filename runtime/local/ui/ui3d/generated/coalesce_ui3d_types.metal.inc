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

#endif // COALESCE_UI3D_TYPES_METAL_INC
