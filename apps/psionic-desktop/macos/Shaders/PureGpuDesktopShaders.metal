#include <metal_stdlib>
using namespace metal;

// ---------------------------------------------------------------------------
// Onboarding Hero JPEG Backdrop Blit Helper (Pass 1b only).
// Passes 1, 2, and 3 (`hud_backdrop.metallib`, `hud_slab.metallib`,
// `hud_glyph.metallib`) are compiled directly from single-source Coax
// (`runtime/local/ui/ui3d/shaders/{hud_backdrop,hud_slab,hud_glyph}.coax`).
// ---------------------------------------------------------------------------
struct ThemeGpuGlobals {
    float4 viewport_and_dpr; // (width_phys, height_phys, dpr, reduced_motion)
    float4 timing_and_theme; // (time_sec, delta_sec, theme_code, voice_energy)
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

struct OnboardingBgVertOut {
    float4 position [[position]];
    float2 uv;
};

vertex OnboardingBgVertOut cui3dOnboardingBgVertex(uint vid [[vertex_id]]) {
    float2 pos = float2((vid == 1) ? 3.0 : -1.0, (vid == 2) ? 3.0 : -1.0);
    OnboardingBgVertOut out;
    out.position = float4(pos, 0.0, 1.0);
    out.uv = pos * 0.5 + 0.5;
    return out;
}

static inline float cuiOnbHash21(float2 p) {
    p = fract(p * float2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

fragment float4 cui3dOnboardingBgFragment(
    OnboardingBgVertOut in [[stage_in]],
    constant ThemeGpuGlobals& g [[buffer(0)]],
    texture2d<float, access::sample> bgTex [[texture(0)]]
) {
    float dpr = clamp(g.viewport_and_dpr.z, 1.0, 4.0);
    float2 res = max(g.viewport_and_dpr.xy / dpr, float2(1.0));
    float2 screenUv = float2(in.uv.x, 1.0 - in.uv.y);

    float vpAspect = res.x / res.y;
    float imgAspect = float(max(bgTex.get_width(), 1u)) / float(max(bgTex.get_height(), 1u));
    float2 uv = screenUv - 0.5;
    if (vpAspect > imgAspect) {
        uv.y *= imgAspect / vpAspect;
    } else {
        uv.x *= vpAspect / imgAspect;
    }
    uv += 0.5;

    constexpr sampler bgSampler(filter::linear, address::clamp_to_edge);
    float3 img = bgTex.sample(bgSampler, uv).rgb;

    float reduced = g.viewport_and_dpr.w;
    float t = (reduced > 0.5) ? 0.0 : g.timing_and_theme.x;
    float3 accent = g.accent_tint.xyz;

    float breath = 1.0 + 0.04 * sin(t * 1.35);
    float3 col = img * (0.94 * breath);

    float2 centered = (screenUv - float2(0.5, 0.5)) * float2(1.35, 1.55);
    float centerScrim = exp(-dot(centered, centered) * 1.65) * 0.34;
    col *= (1.0 - centerScrim);

    float edgeDist = length((screenUv - 0.5) * float2(1.85, 1.95));
    float vig = smoothstep(1.65, 0.45, edgeDist);
    col *= (0.48 + 0.52 * vig);

    if (reduced < 0.5) {
        float scanY = fract(t * 0.055);
        float scanLine = exp(-abs(screenUv.y - scanY) * 110.0);
        col += mix(float3(0.24, 0.32, 0.40), accent, 0.55) * scanLine * 0.022;
    }

    float dither = (cuiOnbHash21(screenUv * res + fract(g.timing_and_theme.x)) - 0.5) / 255.0;
    return float4(max(col + dither, float3(0.0)), 1.0);
}
