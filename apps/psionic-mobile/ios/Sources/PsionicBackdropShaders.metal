#include <metal_stdlib>
using namespace metal;

struct BackdropUniforms {
    float2 resolution;
    float time;
    float intensity;
    float2 tilt;
    float accentR;
    float accentG;
    float accentB;
    float reducedMotion;
    float hasFeedTexture;
    float groundLuma;
};

struct VertexOut {
    float4 position [[position]];
    float2 uv;
};

// Fullscreen triangle (zero vertex buffers required; clipped in hardware via MTLScissorRect).
vertex VertexOut psionicBackdropVertex(uint vid [[vertex_id]]) {
    float2 pos = float2((vid == 1) ? 3.0 : -1.0, (vid == 2) ? 3.0 : -1.0);
    VertexOut out;
    out.position = float4(pos, 0.0, 1.0);
    out.uv = pos * 0.5 + 0.5;
    return out;
}

static inline float hash21(float2 p) {
    p = fract(p * float2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

fragment float4 psionicBackdropFragment(
    VertexOut in [[stage_in]],
    constant BackdropUniforms& u [[buffer(0)]],
    texture2d<float, access::sample> visionFeedTex [[texture(0)]]
) {
    float2 res = max(u.resolution, float2(1.0));
    float2 frag = in.uv * res;
    float2 p = (in.uv - 0.5) * 2.0;
    float aspect = res.x / res.y;
    p.x *= aspect;

    float t = (u.reducedMotion > 0.5) ? 1.4 : u.time;
    float3 accent = float3(u.accentR, u.accentG, u.accentB);
    float3 deepBlue = float3(0.08, 0.22, 0.36);
    float gLvl = clamp(u.groundLuma, 0.0, 0.05);
    float3 voidColor = float3(gLvl, gLvl, gLvl);

    // Zero-copy CVPixelBuffer / IOSurface / PmBuffer feed (`qwen4-vision` / camera preview)
    if (u.hasFeedTexture > 0.5) {
        constexpr sampler feedSampler(coord::normalized, address::clamp_to_edge, filter::linear);
        float2 sampleUv = float2(in.uv.x, 1.0 - in.uv.y);
        float4 texel = visionFeedTex.sample(feedSampler, sampleUv);
        float edgeVig = smoothstep(1.85, 0.32, length((in.uv - 0.5) * 2.0));
        float3 feedCol = mix(voidColor, texel.rgb, clamp(u.intensity, 0.0, 1.0) * (0.65 + 0.35 * edgeVig));
        // Subtle 1px interior HUD accent frame
        float2 borderDist = min(in.uv, 1.0 - in.uv) * res;
        float rimMask = 1.0 - smoothstep(0.5, 2.0, min(borderDist.x, borderDist.y));
        feedCol = mix(feedCol, accent, rimMask * 0.32 * clamp(u.intensity, 0.0, 1.0));
        return float4(feedCol, 1.0);
    }

    // Camera with smooth CoreMotion parallax + gentle idle sway
    float2 sway = (u.reducedMotion > 0.5)
        ? float2(0.0, 0.0)
        : float2(sin(t * 0.18) * 0.35, cos(t * 0.14) * 0.07);
    float2 eyeShift = clamp(u.tilt, float2(-1.0), float2(1.0)) * 0.65 + sway;
    float3 ro = float3(eyeShift.x, 1.25 + eyeShift.y, 4.2);
    float3 ta = float3(0.0, -0.05, -6.0);

    float3 forward = normalize(ta - ro);
    float3 right = normalize(cross(float3(0.0, 1.0, 0.0), forward));
    float3 up = cross(forward, right);
    float3 rd = normalize(p.x * right + p.y * up + 1.85 * forward);

    float3 col = voidColor;

    // 1. Calm deep Psionic-blue upper sky gradient
    float skyGlow = exp(-pow(max(rd.y - 0.04, 0.0) * 2.4, 2.0));
    float upperGlow = exp(-length((p - float2(0.0, 0.24)) * float2(0.65, 1.15)) * 1.45);
    col += mix(deepBlue, accent, 0.28) * (skyGlow * 0.16 + upperGlow * 0.22);

    // 2. Crisp 3D perspective receding horizon grid (y = -1.15)
    const float planeY = -1.15;
    if (rd.y < -0.002) {
        float tp = (planeY - ro.y) / rd.y;
        if (tp > 0.0 && tp < 54.0) {
            float3 gp = ro + rd * tp;
            float2 gridUv = gp.xz * 0.72;
            gridUv.y += t * 0.26;

            float2 fw = max(fwidth(gridUv), float2(0.0005));
            float2 cell = abs(fract(gridUv - 0.5) - 0.5) / fw;
            float majorLine = 1.0 - min(min(cell.x, cell.y), 1.0);

            float2 subUv = gridUv * 2.0;
            float2 subCell = abs(fract(subUv - 0.5) - 0.5) / max(fwidth(subUv), float2(0.0005));
            float minorLine = (1.0 - min(min(subCell.x, subCell.y), 1.0)) * 0.26;

            float distFade = exp(-tp * 0.088);
            float radial = length(gp.xz - float2(0.0, -3.5));

            float wave1 = smoothstep(0.11, 0.0, abs(fract(radial * 0.095 - t * 0.16) - 0.5));
            float wave2 = smoothstep(0.08, 0.0, abs(fract(radial * 0.065 - t * 0.11 + 0.45) - 0.5));
            float pulse = (wave1 * 0.85 + wave2 * 0.45) * exp(-radial * 0.055);

            float3 gridBase = mix(float3(0.24, 0.36, 0.48), accent, 0.42);
            float3 gridHighlight = mix(accent, float3(0.66, 0.89, 0.96), 0.35);

            col += gridBase * (majorLine * 0.42 + minorLine * 0.18) * distFade;
            col += gridHighlight * majorLine * pulse * 0.82 * distFade;

            float floorWash = exp(-radial * 0.09);
            col += mix(deepBlue, accent, 0.35) * floorWash * 0.12 * distFade;
        }
    }

    // 3. Soft horizon atmospheric line
    float horizon = exp(-abs(rd.y + 0.03) * 14.0);
    col += mix(deepBlue, accent, 0.42) * horizon * 0.26;

    // 4. Layered parallax depth micro-motes
    float2 mUv = p * 5.2 + eyeShift * 0.30 + float2(0.0, t * 0.015);
    float2 mCell = floor(mUv);
    float2 mF = fract(mUv) - 0.5;
    float rnd = hash21(mCell);
    if (rnd > 0.88) {
        float2 offset = float2(hash21(mCell + 7.3), hash21(mCell + 19.1)) - 0.5;
        float d = length(mF - offset * 0.65);
        float twinkle = 0.50 + 0.50 * sin(t * (1.1 + rnd * 1.9) + rnd * 40.0);
        float mote = smoothstep(0.038, 0.0, d) * twinkle;
        col += mix(float3(0.70, 0.84, 0.96), accent, 0.48) * mote * 0.38;
    }

    float vig = smoothstep(1.75, 0.18, length(in.uv - 0.5) * 2.0);
    col = mix(voidColor, col, 0.34 + 0.66 * vig);
    col = mix(voidColor, col, clamp(u.intensity, 0.0, 1.0));

    float dither = (hash21(frag + fract(u.time)) - 0.5) / 255.0;
    col = max(col + dither, float3(0.0));

    return float4(col, 1.0);
}
