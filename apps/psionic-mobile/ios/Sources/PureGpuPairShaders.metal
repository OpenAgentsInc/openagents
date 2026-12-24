#include <metal_stdlib>
using namespace metal;

struct PureGpuPairUniforms {
    float2 resolution;
    float time;
    float press;
    float2 tilt;
    float waveTime;
    float waveActive;
    float accentR;
    float accentG;
    float accentB;
    float reducedMotion;
    float buttonScale;
    float exitFade;
    float _pad0;
    float _pad1;
};

struct PairVertexOut {
    float4 position [[position]];
    float2 uv;
};

vertex PairVertexOut pureGpuPairVertex(uint vid [[vertex_id]]) {
    float2 pos = float2((vid == 1) ? 3.0 : -1.0, (vid == 2) ? 3.0 : -1.0);
    PairVertexOut out;
    out.position = float4(pos, 0.0, 1.0);
    out.uv = pos * 0.5 + 0.5;
    return out;
}

static inline float2x2 pRot2(float a) {
    float c = cos(a);
    float s = sin(a);
    return float2x2(c, -s, s, c);
}

static inline float pHash21(float2 p) {
    p = fract(p * float2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

static inline float sdRoundBox3D(float3 p, float3 b, float r) {
    float3 q = abs(p) - b;
    return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

// Transform world point into the sculpted 3D "Pair" button's local frame.
static inline float3 toButtonLocal(float3 p, float2 tilt, float press, float t, float reduced) {
    float3 q = p - float3(0.0, -0.02 + (reduced > 0.5 ? 0.0 : sin(t * 0.95) * 0.028), -press * 0.24);
    float yaw = tilt.x * 0.34 + (reduced > 0.5 ? 0.0 : sin(t * 0.45) * 0.06);
    float pitch = tilt.y * 0.26 + (reduced > 0.5 ? 0.0 : cos(t * 0.37) * 0.04);
    q.xz = pRot2(-yaw) * q.xz;
    q.yz = pRot2(-pitch) * q.yz;
    return q;
}

static inline float mapPairButton(float3 p, constant PureGpuPairUniforms& u, float t) {
    float3 lp = toButtonLocal(p, u.tilt, u.press, t, u.reducedMotion);
    float s = max(u.buttonScale, 0.5);
    float3 halfExt = float3(0.72, 0.215, 0.072) * s;
    float radius = 0.12 * s;
    return sdRoundBox3D(lp / s, halfExt / s, radius / s) * s;
}

static inline float3 calcButtonNormal(float3 p, constant PureGpuPairUniforms& u, float t) {
    const float e = 0.0018;
    float2 k = float2(1.0, -1.0);
    return normalize(
        k.xyy * mapPairButton(p + k.xyy * e, u, t) +
        k.yyx * mapPairButton(p + k.yyx * e, u, t) +
        k.yxy * mapPairButton(p + k.yxy * e, u, t) +
        k.xxx * mapPairButton(p + k.xxx * e, u, t)
    );
}

fragment float4 pureGpuPairFragment(
    PairVertexOut in [[stage_in]],
    constant PureGpuPairUniforms& u [[buffer(0)]],
    texture2d<float, access::sample> labelTex [[texture(0)]]
) {
    constexpr sampler texSampler(filter::linear, address::clamp_to_edge);

    float2 res = max(u.resolution, float2(1.0));
    float2 frag = in.uv * res;
    float2 p = (in.uv - 0.5) * 2.0;
    float aspect = res.x / res.y;
    p.x *= aspect;

    float t = (u.reducedMotion > 0.5) ? 1.2 : u.time;
    float3 accent = float3(u.accentR, u.accentG, u.accentB); // Psionic #6bc3d8
    float3 deepBlue = float3(0.07, 0.20, 0.34);
    float3 brightIce = float3(0.76, 0.93, 0.98);
    float3 voidColor = float3(0.0, 0.0, 0.0);

    // Subtle parallax camera driven by CoreMotion + touch drag
    float2 sway = (u.reducedMotion > 0.5)
        ? float2(0.0, 0.0)
        : float2(sin(t * 0.20) * 0.16, cos(t * 0.15) * 0.04);
    float2 eyeShift = clamp(u.tilt, float2(-1.0), float2(1.0)) * 0.42 + sway;
    float3 ro = float3(eyeShift.x, 0.36 + eyeShift.y * 0.65, 5.45);
    float3 ta = float3(0.0, -0.06, 0.0);

    float3 forward = normalize(ta - ro);
    float3 right = normalize(cross(forward, float3(0.0, 1.0, 0.0)));
    float3 up = cross(right, forward);
    float3 rd = normalize(p.x * right + p.y * up + 1.92 * forward);

    float3 col = voidColor;

    // 1. Deep Psionic ice-blue atmospheric backdrop (zero green/teal cast)
    float skyGlow = exp(-pow(max(rd.y + 0.02, 0.0) * 2.5, 2.0));
    float centerGlow = exp(-length(p * float2(0.75, 1.25)) * 1.45);
    col += mix(deepBlue, accent, 0.26) * (skyGlow * 0.16 + centerGlow * (0.20 + 0.28 * u.press));

    // 2. Crisp 3D perspective receding horizon grid (y = -1.16)
    const float planeY = -1.16;
    if (rd.y < -0.002) {
        float tp = (planeY - ro.y) / rd.y;
        if (tp > 0.0 && tp < 54.0) {
            float3 gp = ro + rd * tp;
            float2 gridUv = gp.xz * 0.72;
            gridUv.y += t * 0.25;

            float2 fw = max(fwidth(gridUv), float2(0.0005));
            float2 cell = abs(fract(gridUv - 0.5) - 0.5) / fw;
            float majorLine = 1.0 - min(min(cell.x, cell.y), 1.0);

            float2 subUv = gridUv * 2.0;
            float2 subCell = abs(fract(subUv - 0.5) - 0.5) / max(fwidth(subUv), float2(0.0005));
            float minorLine = (1.0 - min(min(subCell.x, subCell.y), 1.0)) * 0.26;

            float distFade = exp(-tp * 0.09);
            float radial = length(gp.xz - float2(0.0, -0.6));

            // Ambient slow radial pulse across floor
            float wave = smoothstep(0.11, 0.0, abs(fract(radial * 0.095 - t * 0.16) - 0.5));
            float pulse = wave * exp(-radial * 0.06);

            // Tap shockwave ripple expanding outward across the 3D grid!
            float shock = 0.0;
            if (u.waveActive > 0.5) {
                float shockRadius = u.waveTime * 11.5;
                shock = exp(-abs(radial - shockRadius) * 1.45) * exp(-u.waveTime * 1.5);
            }

            float3 gridBase = mix(float3(0.24, 0.36, 0.48), accent, 0.42);
            float3 gridHi = mix(accent, brightIce, 0.38);

            col += gridBase * (majorLine * 0.42 + minorLine * 0.18) * distFade;
            col += gridHi * majorLine * (pulse * 0.78 + shock * 2.6) * distFade;
            col += accent * shock * 0.22 * distFade;

            // Grounded soft shadow + cool blue light pool directly beneath floating Pair button
            float shadowDist = length(gp.xz * float2(0.72, 1.35));
            float pool = exp(-shadowDist * shadowDist * 0.95);
            col += accent * pool * (0.14 + 0.34 * u.press) * distFade;
        }
    }

    // Soft ice-blue horizon band
    float horizon = exp(-abs(rd.y + 0.05) * 14.0);
    col += mix(deepBlue, accent, 0.42) * horizon * 0.24;

    // Subtle parallax micro-motes
    float2 mUv = p * 5.2 + eyeShift * 0.28 + float2(0.0, t * 0.015);
    float2 mCell = floor(mUv);
    float2 mF = fract(mUv) - 0.5;
    float rnd = pHash21(mCell);
    if (rnd > 0.88) {
        float2 offset = float2(pHash21(mCell + 7.3), pHash21(mCell + 19.1)) - 0.5;
        float d = length(mF - offset * 0.65);
        float twinkle = 0.50 + 0.50 * sin(t * (1.1 + rnd * 1.9) + rnd * 40.0);
        float mote = smoothstep(0.038, 0.0, d) * twinkle;
        col += mix(float3(0.70, 0.84, 0.96), accent, 0.48) * mote * 0.36;
    }

    // 3. Raymarch the sculpted 3D bevelled obsidian-glass "Pair" button
    float dist = 0.0;
    float glowAccum = 0.0;
    bool hit = false;

    for (int i = 0; i < 64; i++) {
        float3 pos = ro + rd * dist;
        float d = mapPairButton(pos, u, t);
        glowAccum += 0.0028 / (0.045 + abs(d));
        if (d < 0.0018) {
            hit = true;
            break;
        }
        dist += d;
        if (dist > 8.5) break;
    }

    // Soft atmospheric halo hugging the 3D button perimeter
    float haloStrength = 0.28 + 0.52 * u.press;
    col += accent * min(glowAccum * haloStrength, 0.62);

    if (hit) {
        float3 pos = ro + rd * dist;
        float3 n = calcButtonNormal(pos, u, t);
        float3 v = normalize(ro - pos);
        float3 lp = toButtonLocal(pos, u.tilt, u.press, t, u.reducedMotion);
        float3 ln = n;
        {
            float yaw = u.tilt.x * 0.34 + (u.reducedMotion > 0.5 ? 0.0 : sin(t * 0.45) * 0.06);
            float pitch = u.tilt.y * 0.26 + (u.reducedMotion > 0.5 ? 0.0 : cos(t * 0.37) * 0.04);
            ln.xz = pRot2(-yaw) * ln.xz;
            ln.yz = pRot2(-pitch) * ln.yz;
        }

        // Key + rim lighting + traveling specular sheen sweep
        float3 keyDir = normalize(float3(0.45, 0.78, 0.85));
        float3 rimDir = normalize(float3(-0.75, -0.35, 0.55));
        float ndl = max(dot(n, keyDir), 0.0);
        float fres = pow(1.0 - max(dot(n, v), 0.0), 2.8);
        float spec = pow(max(dot(normalize(keyDir + v), n), 0.0), 42.0);
        float rim = pow(max(dot(n, rimDir), 0.0), 3.0);

        // Dark translucent obsidian glass body tinted by background refraction
        float3 glassTint = mix(float3(0.032, 0.048, 0.068), col * 0.85, 0.42);
        float3 btnCol = glassTint * (0.55 + 0.75 * ndl);

        // Crisp glowing Psionic ice-blue beveled edge rim
        float edgeRim = fres * (0.95 + 0.95 * u.press);
        btnCol += mix(accent, brightIce, 0.35) * edgeRim;
        btnCol += float3(0.86, 0.94, 0.99) * spec * 0.72;
        btnCol += accent * rim * 0.32;

        // Traveling subtle specular sheen diagonally across front face
        float sheenCoord = (lp.x * 0.65 - lp.y * 0.45) - (fmod(t * 0.75, 4.2) - 2.1);
        float sheen = exp(-sheenCoord * sheenCoord * 16.0) * smoothstep(0.25, 0.75, ln.z);
        btnCol += brightIce * sheen * (0.14 + 0.28 * u.press);

        // Crisp recessed border groove just inside the bevel
        float s = max(u.buttonScale, 0.5);
        float2 innerBox = abs(lp.xy / s) - float2(0.69, 0.185);
        float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.095;
        float lineMask = smoothstep(0.012, 0.0, abs(innerEdge)) * smoothstep(0.45, 0.85, ln.z);
        btnCol += mix(accent, brightIce, 0.55) * lineMask * (0.48 + 0.65 * u.press);

        // 3×-Retina CoreText "Pair" label mapped directly in 3D onto the front face
        float frontMask = smoothstep(0.35, 0.82, ln.z);
        if (frontMask > 0.01) {
            float2 labelHalf = float2(0.74, 0.26) * s;
            float2 textUv = float2(
                lp.x / (2.0 * labelHalf.x) + 0.5,
                0.5 - lp.y / (2.0 * labelHalf.y)
            );
            if (textUv.x >= 0.0 && textUv.x <= 1.0 && textUv.y >= 0.0 && textUv.y <= 1.0) {
                float alpha = labelTex.sample(texSampler, textUv).a;
                float3 textCol = mix(float3(0.96, 0.97, 0.99), brightIce, 0.28 * u.press + sheen * 0.45);
                btnCol = mix(btnCol, textCol, alpha * frontMask);
            }
        }

        // Press flare
        btnCol += accent * u.press * 0.16;

        col = btnCol;
    }

    // Soft OLED vignette + smooth transition fade + anti-banding dither
    float vig = smoothstep(1.78, 0.18, length(in.uv - 0.5) * 2.0);
    col = mix(voidColor, col, 0.38 + 0.62 * vig);
    col *= clamp(1.0 - u.exitFade, 0.0, 1.0);

    float dither = (pHash21(frag + fract(u.time)) - 0.5) / 255.0;
    col = max(col + dither, float3(0.0));

    return float4(col, 1.0);
}
