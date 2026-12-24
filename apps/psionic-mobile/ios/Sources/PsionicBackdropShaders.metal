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
    float _pad0;
    float _pad1;
};

struct VertexOut {
    float4 position [[position]];
    float2 uv;
};

// Fullscreen triangle (zero vertex buffers required).
vertex VertexOut psionicBackdropVertex(uint vid [[vertex_id]]) {
    float2 pos = float2((vid == 1) ? 3.0 : -1.0, (vid == 2) ? 3.0 : -1.0);
    VertexOut out;
    out.position = float4(pos, 0.0, 1.0);
    out.uv = pos * 0.5 + 0.5;
    return out;
}

static inline float2x2 rot2(float a) {
    float c = cos(a);
    float s = sin(a);
    return float2x2(c, -s, s, c);
}

static inline float sdOctahedron(float3 p, float s) {
    p = abs(p);
    float m = p.x + p.y + p.z - s;
    float3 q;
    if (3.0 * p.x < m) q = p.xyz;
    else if (3.0 * p.y < m) q = p.yzx;
    else if (3.0 * p.z < m) q = p.zxy;
    else return m * 0.57735027;
    float k = clamp(0.5 * (q.z - q.y + s), 0.0, s);
    return length(float3(q.x, q.y - s + k, q.z - k));
}

static inline float sdTorus(float3 p, float2 t) {
    float2 q = float2(length(p.xz) - t.x, p.y);
    return length(q) - t.y;
}

static inline float sdSmoothUnion(float d1, float d2, float k) {
    float h = clamp(0.5 + 0.5 * (d2 - d1) / k, 0.0, 1.0);
    return mix(d2, d1, h) - k * h * (1.0 - h);
}

// Returns (distance, materialId):
// 0 = obsidian core, 1 = orbital ring, 2 = inner filament ring
static inline float2 mapCore(float3 p, float t) {
    float3 q = p - float3(0.0, 0.72 + 0.05 * sin(t * 0.7), 0.0);

    // Outer crystalline obsidian octahedron (slowly rotating)
    float3 cp = q;
    cp.xz = rot2(t * 0.32) * cp.xz;
    cp.xy = rot2(0.22 * sin(t * 0.21)) * cp.xy;
    float core = sdOctahedron(cp, 0.62) - 0.035;

    // Slight faceted bevel carve via intersecting box
    float3 bp = cp;
    bp.yz = rot2(0.785398) * bp.yz;
    float bevel = length(max(abs(bp) - float3(0.39), 0.0)) - 0.03;
    float body = sdSmoothUnion(core, bevel, 0.06);

    // Primary inclined orbital ring
    float3 r1 = q;
    r1.yz = rot2(0.58 + 0.10 * sin(t * 0.27)) * r1.yz;
    r1.xz = rot2(t * 0.42) * r1.xz;
    float ring1 = sdTorus(r1, float2(1.06, 0.017));

    // Secondary counter-rotating orbital ring
    float3 r2 = q;
    r2.xy = rot2(-0.46 + 0.08 * cos(t * 0.23)) * r2.xy;
    r2.xz = rot2(-t * 0.29 + 1.1) * r2.xz;
    float ring2 = sdTorus(r2, float2(1.34, 0.011));

    float2 res = float2(body, 0.0);
    if (ring1 < res.x) res = float2(ring1, 1.0);
    if (ring2 < res.x) res = float2(ring2, 2.0);
    return res;
}

static inline float3 calcNormal(float3 p, float t) {
    const float e = 0.0018;
    float2 k = float2(1.0, -1.0);
    return normalize(
        k.xyy * mapCore(p + k.xyy * e, t).x +
        k.yyx * mapCore(p + k.yyx * e, t).x +
        k.yxy * mapCore(p + k.yxy * e, t).x +
        k.xxx * mapCore(p + k.xxx * e, t).x
    );
}

static inline float hash21(float2 p) {
    p = fract(p * float2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

fragment float4 psionicBackdropFragment(
    VertexOut in [[stage_in]],
    constant BackdropUniforms& u [[buffer(0)]]
) {
    float2 res = max(u.resolution, float2(1.0));
    float2 frag = in.uv * res;
    // Aspect-corrected NDC with subtle upward shift so core sits above Pair card.
    float2 p = (in.uv - 0.5) * 2.0;
    float aspect = res.x / res.y;
    p.x *= aspect;
    p.y -= 0.10;

    float t = (u.reducedMotion > 0.5) ? 1.4 : u.time;
    float3 accent = float3(u.accentR, u.accentG, u.accentB);
    float3 voidColor = float3(0.0117, 0.0117, 0.0117); // #030303 Darklit ground

    // Camera with smooth CoreMotion parallax + gentle idle sway
    float2 sway = (u.reducedMotion > 0.5)
        ? float2(0.0, 0.0)
        : float2(sin(t * 0.22) * 0.22, cos(t * 0.17) * 0.08);
    float2 eyeShift = clamp(u.tilt, float2(-1.0), float2(1.0)) * 0.55 + sway;
    float3 ro = float3(eyeShift.x, 0.92 + eyeShift.y, 5.55);
    float3 ta = float3(0.0, 0.22, 0.0);

    float3 forward = normalize(ta - ro);
    float3 right = normalize(cross(float3(0.0, 1.0, 0.0), forward));
    float3 up = cross(forward, right);
    float3 rd = normalize(p.x * right + p.y * up + 2.05 * forward);

    float3 col = voidColor;

    // 1. Subtle deep-space atmospheric glow behind the core
    float coreDir = max(dot(rd, normalize(float3(0.0, 0.72, 0.0) - ro)), 0.0);
    float halo = pow(coreDir, 10.0) * 0.12 + pow(coreDir, 36.0) * 0.20;
    col += mix(float3(0.18, 0.21, 0.26), accent, 0.45) * halo;

    // 2. Crisp 3D perspective receding horizon grid (y = -1.18)
    const float planeY = -1.18;
    if (rd.y < -0.002) {
        float tp = (planeY - ro.y) / rd.y;
        if (tp > 0.0 && tp < 46.0) {
            float3 gp = ro + rd * tp;
            float2 gridUv = gp.xz * 0.85;
            gridUv.y += t * 0.22; // gentle forward drift

            float2 cell = abs(fract(gridUv - 0.5) - 0.5) / max(fwidth(gridUv), float2(0.0005));
            float majorLine = 1.0 - min(min(cell.x, cell.y), 1.0);

            float2 subUv = gridUv * 2.0;
            float2 subCell = abs(fract(subUv - 0.5) - 0.5) / max(fwidth(subUv), float2(0.0005));
            float minorLine = (1.0 - min(min(subCell.x, subCell.y), 1.0)) * 0.28;

            float distFade = exp(-tp * 0.115);
            float radial = length(gp.xz);
            float pulsePhase = fract(radial * 0.14 - t * 0.18);
            float pulseRing = smoothstep(0.06, 0.0, abs(pulsePhase - 0.5)) * exp(-radial * 0.09);

            float3 gridColor = mix(float3(0.36, 0.40, 0.46), accent, 0.36);
            col += gridColor * (majorLine * 0.44 + minorLine * 0.20) * distFade;
            col += accent * majorLine * pulseRing * 0.65 * distFade;

            // Ground specular reflection beneath floating core
            float underCore = exp(-dot(gp.xz, gp.xz) * 0.42);
            col += accent * underCore * 0.09 * distFade;
        }
    }

    // Horizon mist line
    float horizon = exp(-abs(rd.y + 0.03) * 18.0);
    col += mix(float3(0.14, 0.16, 0.20), accent, 0.25) * horizon * 0.14;

    // 3. Subtle 2D parallax depth dust / micro-motes
    float2 mUv = p * 5.0 + eyeShift * 0.35;
    float2 mCell = floor(mUv);
    float2 mF = fract(mUv) - 0.5;
    float rnd = hash21(mCell);
    if (rnd > 0.90) {
        float2 offset = float2(hash21(mCell + 7.3), hash21(mCell + 19.1)) - 0.5;
        float d = length(mF - offset * 0.65);
        float twinkle = 0.55 + 0.45 * sin(t * (1.2 + rnd * 2.0) + rnd * 40.0);
        float mote = smoothstep(0.042, 0.0, d) * twinkle;
        col += mix(float3(0.75), accent, 0.4) * mote * 0.28;
    }

    // 4. Raymarch the floating 3D obsidian core + orbital rings
    float dist = 0.0;
    float matId = -1.0;
    float glowAccum = 0.0;
    bool hit = false;

    for (int i = 0; i < 64; i++) {
        float3 pos = ro + rd * dist;
        float2 d = mapCore(pos, t);
        if (d.y > 0.5) {
            glowAccum += 0.0022 / (0.014 + abs(d.x));
        }
        if (d.x < 0.0022) {
            hit = true;
            matId = d.y;
            break;
        }
        dist += d.x;
        if (dist > 11.0) break;
    }

    // Volumetric glow from orbital filaments
    col += accent * min(glowAccum * 0.18, 0.42);

    if (hit) {
        float3 pos = ro + rd * dist;
        float3 n = calcNormal(pos, t);
        float3 v = normalize(ro - pos);

        float3 keyDir = normalize(float3(0.65, 0.85, 0.72));
        float3 rimDir = normalize(float3(-0.80, 0.35, -0.55));
        float ndl = max(dot(n, keyDir), 0.0);
        float fres = pow(1.0 - max(dot(n, v), 0.0), 3.2);
        float spec = pow(max(dot(normalize(keyDir + v), n), 0.0), 56.0);
        float rimSpec = pow(max(dot(n, rimDir), 0.0), 2.5);

        if (matId < 0.5) {
            // Faceted dark liquid-obsidian monolith
            float3 base = float3(0.024, 0.026, 0.032);
            float3 shaded = base * (0.45 + 0.85 * ndl);
            shaded += float3(0.90, 0.94, 0.98) * spec * 0.92;
            shaded += mix(float3(0.55, 0.62, 0.70), accent, 0.62) * fres * 0.78;
            shaded += accent * rimSpec * 0.22;
            col = shaded;
        } else {
            // Razor-thin luminous orbital rings
            float ringBright = (matId < 1.5) ? 0.95 : 0.62;
            float3 ringCol = mix(float3(0.84, 0.92, 0.96), accent, 0.72);
            col = ringCol * (0.35 + 0.65 * fres + 0.45 * ndl) * ringBright;
        }

        float fog = exp(-max(dist - 4.0, 0.0) * 0.14);
        col = mix(voidColor, col, fog);
    }

    // Soft vignette so edges blend seamlessly into OLED bezel & text stays legible
    float vig = smoothstep(1.65, 0.22, length(in.uv - 0.5) * 2.0);
    col = mix(voidColor, col, 0.38 + 0.62 * vig);

    // Apply intensity fade from RPC control plane
    col = mix(voidColor, col, clamp(u.intensity, 0.0, 1.0));

    // Tiny anti-banding dither on dark OLED gradients
    float dither = (hash21(frag + fract(u.time)) - 0.5) / 255.0;
    col = max(col + dither, float3(0.0));

    return float4(col, 1.0);
}
