// Firm reason: 6 (Auto-generated WGSL GPU ABI struct definitions & byte-stride constants derived from single-source Coax definitions; do not edit by hand — run `node scripts/gen-ui3d-abi.mjs`).

// ThemeGpuGlobals (vendor/coax/coax/lib/ui_core/backend/gpu.coax): 192 B, align 16 B, 0 pad bytes
const THEME_GPU_GLOBALS_STRIDE_BYTES: u32 = 192u;
struct ThemeGpuGlobals {
    viewport_and_dpr: vec4<f32>, // offset 0 (16 B)
    timing_and_theme: vec4<f32>, // offset 16 (16 B)
    camera_pos_focal: vec4<f32>, // offset 32 (16 B)
    canvas_ground: vec4<f32>, // offset 48 (16 B)
    ink_primary: vec4<f32>, // offset 64 (16 B)
    ink_muted: vec4<f32>, // offset 80 (16 B)
    accent_tint: vec4<f32>, // offset 96 (16 B)
    frame_line: vec4<f32>, // offset 112 (16 B)
    sem_ok: vec4<f32>, // offset 128 (16 B)
    sem_alert: vec4<f32>, // offset 144 (16 B)
    sem_warn: vec4<f32>, // offset 160 (16 B)
    sem_info: vec4<f32>, // offset 176 (16 B)
};

// Ui3dInstance (vendor/coax/coax/lib/ui_core/backend/gpu.coax): 96 B, align 16 B, 0 pad bytes
const UI3D_INSTANCE_STRIDE_BYTES: u32 = 96u;
struct Ui3dInstance {
    rect: vec4<f32>, // offset 0 (16 B)
    clip_rect: vec4<f32>, // offset 16 (16 B)
    fill_color: vec4<f32>, // offset 32 (16 B)
    accent_color: vec4<f32>, // offset 48 (16 B)
    params: vec4<f32>, // offset 64 (16 B)
    extra: vec4<f32>, // offset 80 (16 B)
};

// GlyphQuadInstance (vendor/coax/coax/lib/ui_core/backend/gpu.coax): 64 B, align 16 B, 0 pad bytes
const GLYPH_QUAD_INSTANCE_STRIDE_BYTES: u32 = 64u;
struct GlyphQuadInstance {
    dst_rect: vec4<f32>, // offset 0 (16 B)
    uv_rect: vec4<f32>, // offset 16 (16 B)
    color: vec4<f32>, // offset 32 (16 B)
    clip_rect: vec4<f32>, // offset 48 (16 B)
};

// StrokeInstance (runtime/local/ui/ui3d/slab_v2.coax): 80 B, align 16 B, 0 pad bytes
const STROKE_INSTANCE_STRIDE_BYTES: u32 = 80u;
struct StrokeInstance {
    ctrl: vec4<f32>, // offset 0 (16 B)
    end_w: vec4<f32>, // offset 16 (16 B)
    arc_dash: vec4<f32>, // offset 32 (16 B)
    ink: vec4<f32>, // offset 48 (16 B)
    meta: vec4<f32>, // offset 64 (16 B)
};

// TriInstance (runtime/local/ui/ui3d/slab_v2.coax): 96 B, align 16 B, 0 pad bytes
const TRI_INSTANCE_STRIDE_BYTES: u32 = 96u;
struct TriInstance {
    ab: vec4<f32>, // offset 0 (16 B)
    c_meta: vec4<f32>, // offset 16 (16 B)
    ink_a: vec4<f32>, // offset 32 (16 B)
    ink_b: vec4<f32>, // offset 48 (16 B)
    ink_c: vec4<f32>, // offset 64 (16 B)
    clip_rect: vec4<f32>, // offset 80 (16 B)
};

// ImageInstance (runtime/local/ui/ui3d/slab_v2.coax): 64 B, align 16 B, 0 pad bytes
const IMAGE_INSTANCE_STRIDE_BYTES: u32 = 64u;
struct ImageInstance {
    rect: vec4<f32>, // offset 0 (16 B)
    uv: vec4<f32>, // offset 16 (16 B)
    tint: vec4<f32>, // offset 32 (16 B)
    meta: vec4<f32>, // offset 48 (16 B)
};

// ClipRect (runtime/local/ui/ui3d/clip_table.coax): 32 B, align 16 B, 0 pad bytes
const CLIP_RECT_STRIDE_BYTES: u32 = 32u;
struct ClipRect {
    rect: vec4<f32>, // offset 0 (16 B)
    radii: vec4<f32>, // offset 16 (16 B)
};

// HudFrostQuad (runtime/local/ui/ui3d/shaders/hud_frost.coax): 80 B, align 16 B, 0 pad bytes
const HUD_FROST_QUAD_STRIDE_BYTES: u32 = 80u;
struct HudFrostQuad {
    rect: vec4<f32>, // offset 0 (16 B)
    radii: vec4<f32>, // offset 16 (16 B)
    clip_rect: vec4<f32>, // offset 32 (16 B)
    tint: vec4<f32>, // offset 48 (16 B)
    params: vec4<f32>, // offset 64 (16 B)
};
