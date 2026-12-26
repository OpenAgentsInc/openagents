#include <metal_stdlib>
using namespace metal;

// ---------------------------------------------------------------------------
// Shared Uniforms
// ---------------------------------------------------------------------------
struct Cui3dUniforms {
    float2 viewportPt;   // logical points (width, height)
    float time;
    float reducedMotion;
    float accentR;
    float accentG;
    float accentB;
    float voiceEnergy;   // 0..1 ribbon energy boost
    float4 voiceBars0;   // bars 0..3 (0..1 live native PCM spectrum, or < 0 for synthetic carrier)
    float4 voiceBars1;   // bars 4..7
    float4 voiceBars2;   // bars 8..11
    float4 voiceBars3;   // bars 12..15
};

// ---------------------------------------------------------------------------
// Pass 1: Calm Psionic #6bc3d8 3D Perspective Horizon Grid (0 WebKit, 0 idle spin)
// ---------------------------------------------------------------------------
struct BgVertOut {
    float4 position [[position]];
    float2 uv;
};

vertex BgVertOut cui3dBgVertex(uint vid [[vertex_id]]) {
    float2 pos = float2((vid == 1) ? 3.0 : -1.0, (vid == 2) ? 3.0 : -1.0);
    BgVertOut out;
    out.position = float4(pos, 0.0, 1.0);
    out.uv = pos * 0.5 + 0.5;
    return out;
}

static inline float cuiHash21(float2 p) {
    p = fract(p * float2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

fragment float4 cui3dBgFragment(
    BgVertOut in [[stage_in]],
    constant Cui3dUniforms& u [[buffer(0)]]
) {
    float2 res = max(u.viewportPt, float2(1.0));
    float2 p = (in.uv - 0.5) * 2.0;
    float aspect = res.x / res.y;
    p.x *= aspect;

    float t = (u.reducedMotion > 0.5) ? 1.0 : u.time;
    float3 accent = float3(u.accentR, u.accentG, u.accentB);
    float3 voidBlack = float3(0.0, 0.0, 0.0); // True OLED obsidian #000000
    float3 deepTone = mix(voidBlack, accent * 0.12, 0.15);

    float3 ro = float3(0.0, 0.30, 5.45);
    float3 ta = float3(0.0, 0.0, 0.0);
    float3 forward = normalize(ta - ro);
    float3 right = normalize(cross(forward, float3(0.0, 1.0, 0.0)));
    float3 up = cross(right, forward);
    float3 rd = normalize(p.x * right + p.y * up + 1.92 * forward);

    float3 col = voidBlack;
    float skyGlow = exp(-pow(max(rd.y + 0.03, 0.0) * 2.4, 2.0));
    float centerGlow = exp(-length(p * float2(0.75, 1.18)) * 1.48);
    col += mix(deepTone, accent, 0.18) * (skyGlow * 0.036 + centerGlow * 0.030);

    // Subtle darklit micro-dot lattice (neutral steel with faint accent whisper)
    float2 pxPt = in.uv * res;
    float2 dotCell = fract(pxPt / 26.0) - 0.5;
    float dotDist = length(dotCell * 26.0);
    float dotAlpha = smoothstep(1.15, 0.35, dotDist);
    col += mix(float3(0.18, 0.19, 0.22), accent, 0.22) * dotAlpha * 0.032;

    // Subtle electrochromic horizon sweep scanline (disabled under Reduce Motion)
    if (u.reducedMotion < 0.5) {
        float scanY = fract(t * 0.075);
        float scanLine = exp(-abs(in.uv.y - scanY) * 95.0);
        col += mix(float3(0.30, 0.34, 0.40), accent, 0.45) * scanLine * 0.014;
    }

    const float planeY = -1.35;
    if (rd.y < -0.002) {
        float tp = (planeY - ro.y) / rd.y;
        if (tp > 0.0 && tp < 54.0) {
            float3 gp = ro + rd * tp;
            float2 gridUv = gp.xz * 0.72;
            gridUv.y += t * 0.14;

            float2 fw = max(fwidth(gridUv), float2(0.0005));
            float2 cell = abs(fract(gridUv - 0.5) - 0.5) / fw;
            float majorLine = 1.0 - min(min(cell.x, cell.y), 1.0);

            float2 subUv = gridUv * 2.0;
            float2 subCell = abs(fract(subUv - 0.5) - 0.5) / max(fwidth(subUv), float2(0.0005));
            float minorLine = (1.0 - min(min(subCell.x, subCell.y), 1.0)) * 0.24;

            float distFade = exp(-tp * 0.105);
            float radial = length(gp.xz - float2(0.0, -0.8));
            float wave = smoothstep(0.11, 0.0, abs(fract(radial * 0.09 - t * 0.12) - 0.5));
            float pulse = wave * exp(-radial * 0.068);

            float3 gridBase = mix(float3(0.09, 0.10, 0.12), accent, 0.20);
            col += gridBase * (majorLine * 0.18 + minorLine * 0.07) * distFade;
            col += mix(accent, float3(0.84, 0.90, 0.95), 0.30) * majorLine * pulse * 0.20 * distFade;
        }
    }

    float vig = smoothstep(1.90, 0.22, length(in.uv - 0.5) * 2.0);
    col *= (0.50 + 0.50 * vig);

    float dither = (cuiHash21(in.uv * res + fract(u.time)) - 0.5) / 255.0;
    return float4(max(col + dither, float3(0.0)), 1.0);
}

// ---------------------------------------------------------------------------
// Pass 2: Instanced 3D Beveled Slabs (cards, wells, buttons, rings, icons, waveform)
// ---------------------------------------------------------------------------
struct SlabInstance {
    float4 rect;        // x, y, w, h (pt, top-left origin)
    float4 clipRect;    // minX, minY, maxX, maxY (pt)
    float4 fillColor;   // rgba
    float4 accentColor; // rgba
    float4 params;      // x: cornerRadius, y: bevelDepth(0..1), z: pressDepth(0..1), w: kind
    float4 extra;       // x: morphOrPhase, y: sheenPos, z: borderAlpha, w: ringProgress
};

struct SlabVertOut {
    float4 position [[position]];
    float2 ptPos;
    float4 rect;
    float4 clipRect;
    float4 fillColor;
    float4 accentColor;
    float4 params;
    float4 extra;
};

static inline float cuiSdRoundBox(float2 p, float2 b, float r) {
    float2 q = abs(p) - b;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

// UNN / Agatha King 45-degree chamfered electrochromic glass panel SDF
static inline float cuiSdChamferBox(float2 p, float2 b, float c) {
    float2 q = abs(p) - b;
    float dBox = max(q.x, q.y);
    float dDiag = (q.x + q.y + c) * 0.70710678;
    return max(dBox, dDiag);
}

static inline float cuiCornerBrackets(float2 lp, float2 halfBox, float armLen, float thick) {
    float2 q = abs(lp);
    float onV = smoothstep(thick, 0.0, abs(q.x - halfBox.x + 0.6)) * step(halfBox.y - armLen, q.y) * step(q.y, halfBox.y + 0.6);
    float onH = smoothstep(thick, 0.0, abs(q.y - halfBox.y + 0.6)) * step(halfBox.x - armLen, q.x) * step(q.x, halfBox.x + 0.6);
    return max(onV, onH);
}

static inline float cuiSdSeg(float2 p, float2 a, float2 b) {
    float2 pa = p - a;
    float2 ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
    return length(pa - ba * h);
}

vertex SlabVertOut cui3dSlabVertex(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant Cui3dUniforms& u [[buffer(0)]],
    const device SlabInstance* slabs [[buffer(1)]]
) {
    SlabInstance s = slabs[iid];
    float2 corners[6] = {
        float2(0, 0), float2(1, 0), float2(0, 1),
        float2(1, 0), float2(1, 1), float2(0, 1)
    };
    float pad = 8.0; // margin for crisp 3D rim glow / drop shadow
    float2 c = corners[vid];
    float2 pt = float2(
        mix(s.rect.x - pad, s.rect.x + s.rect.z + pad, c.x),
        mix(s.rect.y - pad, s.rect.y + s.rect.w + pad, c.y)
    );
    float2 vp = max(u.viewportPt, float2(1.0));
    float2 ndc = float2((pt.x / vp.x) * 2.0 - 1.0, 1.0 - (pt.y / vp.y) * 2.0);

    SlabVertOut out;
    out.position = float4(ndc, 0.0, 1.0);
    out.ptPos = pt;
    out.rect = s.rect;
    out.clipRect = s.clipRect;
    out.fillColor = s.fillColor;
    out.accentColor = s.accentColor;
    out.params = s.params;
    out.extra = s.extra;
    return out;
}

fragment float4 cui3dSlabFragment(
    SlabVertOut in [[stage_in]],
    constant Cui3dUniforms& u [[buffer(0)]]
) {
    // Hardware-exact scroll viewport clipping
    if (in.ptPos.x < in.clipRect.x || in.ptPos.x > in.clipRect.z ||
        in.ptPos.y < in.clipRect.y || in.ptPos.y > in.clipRect.w) {
        discard_fragment();
    }

    float2 center = in.rect.xy + in.rect.zw * 0.5;
    float2 halfSz = max(in.rect.zw * 0.5, float2(0.5));
    float2 lp = in.ptPos - center;
    float radius = min(in.params.x, min(halfSz.x, halfSz.y));
    float bevel = in.params.y;
    float press = in.params.z;
    float kind = in.params.w;

    float d = cuiSdRoundBox(lp, halfSz - radius, radius);
    if (kind < 0.5) {
        // UNN electrochromic glass cards: crisp 45-deg chamfers (skip huge full-bleed sheets)
        float ch = min(radius * 0.68, 9.0);
        if (ch >= 3.0) {
            d = cuiSdChamferBox(lp, halfSz, ch);
        }
    } else if (kind < 1.5) {
        // Recessed wells: tighter subtle chamfer
        float ch = min(radius * 0.48, 5.5);
        if (ch >= 2.5) {
            d = cuiSdChamferBox(lp, halfSz, ch);
        }
    } else if (kind < 2.5) {
        // UNN bevel buttons: crisp chamfered corners
        float ch = min(radius * 0.62, 6.5);
        if (ch >= 2.5 && halfSz.x > 16.0 && halfSz.y > 10.0) {
            d = cuiSdChamferBox(lp, halfSz, ch);
        }
    }
    float aa = max(fwidth(d), 0.7);

    // Kind 6: crisp solid/rounded bar (diff gutter, cursor pill, inline code chip)
    if (kind > 5.5 && kind < 6.5) {
        float a = smoothstep(aa, -aa, d) * in.fillColor.a;
        if (a < 0.002) discard_fragment();
        float3 c = in.fillColor.rgb;
        if (in.extra.z > 0.01) {
            float border = smoothstep(1.2, 0.0, abs(d + 0.5));
            c = mix(c, in.accentColor.rgb, border * in.extra.z);
        }
        return float4(c, a);
    }

    // Kind 3: Animated SDF RingGlyph (working/ok/warn/alert)
    if (kind > 2.5 && kind < 3.5) {
        float rOuter = min(halfSz.x, halfSz.y) - 1.5;
        float thick = max(1.6, rOuter * 0.24);
        float dRing = abs(length(lp) - rOuter) - thick * 0.5;
        float trackA = smoothstep(aa, -aa, dRing) * 0.22;

        float angle = atan2(lp.y, lp.x);
        float phase = in.extra.x;
        float progress = in.extra.w;
        float arcA = 0.0;
        if (progress < 0.99) {
            float rel = fract((angle - phase) / (2.0 * M_PI_F));
            float arcMask = step(rel, max(progress, 0.14));
            arcA = smoothstep(aa, -aa, dRing) * arcMask;
        } else {
            arcA = smoothstep(aa, -aa, dRing);
        }
        float glow = exp(-max(dRing, 0.0) * 0.55) * 0.26 * (progress < 0.99 ? 1.0 : 0.65);
        float alpha = clamp(max(trackA, arcA) + glow, 0.0, 1.0) * in.accentColor.a;
        if (alpha < 0.003) discard_fragment();
        float3 rgb = mix(in.fillColor.rgb, in.accentColor.rgb, clamp(arcA + glow * 1.4, 0.0, 1.0));
        return float4(rgb, alpha);
    }

    // Kind 4: SDF Copy -> Checkmark morph icon
    if (kind > 3.5 && kind < 4.5) {
        float scale = min(halfSz.x, halfSz.y) * 2.0;
        float2 np = lp / max(scale, 1.0);
        np.y = -np.y;
        float morph = in.extra.x;

        float backSq = abs(cuiSdRoundBox(np - float2(-0.10, 0.10), float2(0.18, 0.18), 0.05)) - 0.042;
        float frontSq = abs(cuiSdRoundBox(np - float2(0.10, -0.10), float2(0.18, 0.18), 0.05)) - 0.042;
        float dCopy = min(backSq, frontSq);

        float c1 = cuiSdSeg(np, float2(-0.26, -0.02), float2(-0.06, -0.22)) - 0.060;
        float c2 = cuiSdSeg(np, float2(-0.06, -0.22), float2(0.30, 0.22)) - 0.060;
        float dCheck = min(c1, c2);

        float aCopy = smoothstep(0.04, -0.02, dCopy) * (1.0 - smoothstep(0.0, 0.45, morph));
        float aCheck = smoothstep(0.04, -0.02, dCheck) * smoothstep(0.35, 0.85, morph);
        float a = max(aCopy, aCheck);
        if (a < 0.004) discard_fragment();
        float3 rgb = mix(in.fillColor.rgb, in.accentColor.rgb, morph);
        return float4(rgb, a * in.accentColor.a);
    }

    // Kind 5: Live 120 Hz 16-bar Voice Waveform / Telemetry Ribbon
    if (kind > 4.5 && kind < 5.5) {
        float bodyA = smoothstep(aa, -aa, d);
        if (bodyA < 0.002) discard_fragment();
        float2 uv = (in.ptPos - in.rect.xy) / max(in.rect.zw, float2(1.0));
        float barCount = 16.0;
        float bx = uv.x * barCount;
        int bIdx = clamp(int(floor(bx)), 0, 15);
        float idx = float(bIdx);
        float fbx = fract(bx) - 0.5;
        float t = (u.reducedMotion > 0.5) ? 0.8 : u.time;

        float liveBar = -1.0;
        if (bIdx < 4) liveBar = u.voiceBars0[bIdx];
        else if (bIdx < 8) liveBar = u.voiceBars1[bIdx - 4];
        else if (bIdx < 12) liveBar = u.voiceBars2[bIdx - 8];
        else liveBar = u.voiceBars3[bIdx - 12];

        float h1 = 0.5 + 0.5 * sin(t * 4.2 + idx * 0.72);
        float h2 = 0.5 + 0.5 * sin(t * 6.9 - idx * 1.15);
        float env = sin(clamp((idx + 0.5) / barCount, 0.0, 1.0) * M_PI_F);
        float synth = 0.12 + 0.72 * (h1 * 0.62 + h2 * 0.38) * (0.35 + 0.65 * env);

        float barH;
        if (liveBar >= 0.0) {
            float breath = (0.10 + 0.10 * (h1 * 0.6 + h2 * 0.4) * (0.4 + 0.6 * env)) * clamp(in.extra.x, 0.20, 1.0);
            barH = clamp(max(breath, 0.10 + liveBar * 0.82 * (0.58 + 0.42 * env)), 0.08, 0.92);
        } else {
            float energy = clamp(in.extra.x + u.voiceEnergy, 0.20, 1.0);
            barH = synth * energy;
        }

        float distY = abs(uv.y - 0.5) * 2.0;
        float inBarX = smoothstep(0.34, 0.22, abs(fbx));
        float inBarY = smoothstep(barH, max(barH - 0.10, 0.0), distY);
        float bar = inBarX * inBarY;
        float barGlow = inBarX * exp(-max(distY - barH, 0.0) * 6.5) * 0.30;
        float3 brightIce = float3(0.76, 0.93, 0.98);
        float3 rgb = in.fillColor.rgb;
        float topShadow = smoothstep(-halfSz.y, -halfSz.y + 14.0, lp.y);
        rgb *= (0.80 + 0.20 * topShadow);
        rgb += mix(in.accentColor.rgb, brightIce, clamp(1.0 - distY, 0.0, 1.0) * 0.55) * (bar * 0.92 + barGlow);
        if (in.extra.z > 0.01) {
            float border = smoothstep(1.25, 0.0, abs(d + 0.65));
            rgb += in.accentColor.rgb * border * in.extra.z;
        }
        return float4(rgb, bodyA * in.fillColor.a);
    }

    // Kind 8: Analytic SDF Voice & Action Icons (0=Mic, 1=Check, 2=CancelCross, 3=SoundwaveMode)
    if (kind > 7.5 && kind < 8.5) {
        float scale = min(halfSz.x, halfSz.y) * 2.0;
        float2 np = lp / max(scale, 1.0);
        float dIcon = 1.0;
        if (in.extra.x < 0.5) {
            // Studio condenser microphone: capsule + C1 U-cradle + stem + base
            float dCap = cuiSdRoundBox(np - float2(0.0, -0.105), float2(0.0, 0.085), 0.108);
            float2 cp = np - float2(0.0, -0.055);
            float dCradle;
            if (cp.y >= 0.0) {
                dCradle = abs(length(cp) - 0.205) - 0.034;
            } else {
                float uy = clamp(cp.y, -0.065, 0.0);
                dCradle = length(float2(abs(cp.x) - 0.205, cp.y - uy)) - 0.034;
            }
            float dStem = cuiSdSeg(np, float2(0.0, 0.155), float2(0.0, 0.295)) - 0.034;
            float dFoot = cuiSdSeg(np, float2(-0.125, 0.295), float2(0.125, 0.295)) - 0.034;
            dIcon = min(min(dCap, dCradle), min(dStem, dFoot));
        } else if (in.extra.x < 1.5) {
            // Crisp checkmark "✓"
            float d1 = cuiSdSeg(np, float2(-0.25, 0.02), float2(-0.06, 0.21)) - 0.056;
            float d2 = cuiSdSeg(np, float2(-0.06, 0.21), float2(0.27, -0.19)) - 0.056;
            dIcon = min(d1, d2);
        } else if (in.extra.x < 2.5) {
            // Crisp cancel cross "✕"
            float d1 = cuiSdSeg(np, float2(-0.21, -0.21), float2(0.21, 0.21)) - 0.054;
            float d2 = cuiSdSeg(np, float2(-0.21, 0.21), float2(0.21, -0.21)) - 0.054;
            dIcon = min(d1, d2);
        } else {
            // 5-bar Voice Mode soundwave icon
            float t = (u.reducedMotion > 0.5) ? 0.0 : u.time;
            float activeAnim = in.extra.y;
            const float xs[5] = { -0.26, -0.13, 0.0, 0.13, 0.26 };
            const float hs[5] = { 0.09, 0.20, 0.30, 0.18, 0.10 };
            for (int bi = 0; bi < 5; ++bi) {
                float anim = activeAnim * 0.06 * sin(t * 6.4 + float(bi) * 1.15);
                float hBar = clamp(hs[bi] + anim, 0.06, 0.35);
                float db = cuiSdSeg(np, float2(xs[bi], -hBar), float2(xs[bi], hBar)) - 0.036;
                dIcon = min(dIcon, db);
            }
        }
        float a = smoothstep(0.032, -0.016, dIcon);
        float glow = exp(-max(dIcon, 0.0) * 14.0) * 0.22;
        float outA = clamp(a + glow, 0.0, 1.0) * in.accentColor.a;
        if (outA < 0.004) discard_fragment();
        float3 rgb = mix(in.fillColor.rgb, in.accentColor.rgb, clamp(a + glow * 0.6, 0.0, 1.0));
        return float4(rgb, outA);
    }

    // Kind 7: 4-tile component grid glyph (or back chevron when extra.x > 0.5)
    if (kind > 6.5 && kind < 7.5) {
        float scale = min(halfSz.x, halfSz.y) * 2.0;
        float2 np = lp / max(scale, 1.0);
        float a = 0.0;
        if (in.extra.x > 0.5) {
            // Crisp left chevron "<"
            float d1 = cuiSdSeg(np, float2(0.16, -0.32), float2(-0.18, 0.0)) - 0.075;
            float d2 = cuiSdSeg(np, float2(-0.18, 0.0), float2(0.16, 0.32)) - 0.075;
            a = smoothstep(0.04, -0.02, min(d1, d2));
        } else {
            // 4-tile component grid
            float2 q = abs(np) - float2(0.17, 0.17);
            float dTile = cuiSdRoundBox(q, float2(0.10, 0.10), 0.04);
            a = smoothstep(0.03, -0.015, dTile);
        }
        if (a < 0.004) discard_fragment();
        return float4(in.accentColor.rgb, a * in.accentColor.a);
    }

    // Kind 9: 120 Hz Pure-OLED 3D `voice_orb` (extra.x = energy 0..1, extra.y = phase 0=listening,1=thinking,2=speaking)
    if (kind > 8.5 && kind < 9.5) {
        float minHalf = max(min(halfSz.x, halfSz.y), 1.0);
        float2 np = lp / minHalf;
        float r = length(np);
        if (r > 1.35) discard_fragment();

        float t = (u.reducedMotion > 0.5) ? 0.0 : u.time;
        float energy = clamp(in.extra.x + u.voiceEnergy * 0.45, 0.08, 1.0);
        float ang = atan2(np.y, np.x);

        float harmonic = 0.0;
        if (u.reducedMotion < 0.5) {
            harmonic = 0.045 * energy * sin(ang * 3.0 + t * 3.8)
                     + 0.032 * energy * cos(ang * 5.0 - t * 5.1)
                     + 0.020 * energy * sin(ang * 7.0 + t * 7.3);
        }
        float orbR = 0.56 + 0.08 * energy + harmonic;
        float dOrb = r - orbR;

        // Concentric acoustic ripple rings
        float ring1 = smoothstep(0.018, 0.0, abs(r - (orbR + 0.16 + 0.04 * sin(t * 2.6)))) * (0.28 + 0.35 * energy);
        float ring2 = smoothstep(0.014, 0.0, abs(r - (orbR + 0.32 + 0.05 * cos(t * 2.1)))) * (0.16 + 0.24 * energy);

        float coreA = smoothstep(0.022, -0.022, dOrb);
        float haloA = exp(-max(dOrb, 0.0) * 5.8) * (0.36 + 0.38 * energy);
        float z = sqrt(max(0.0, 1.0 - min(1.0, (r * r) / max(orbR * orbR, 0.04))));
        float3 n3 = normalize(float3(np.x, -np.y, z + 0.001));
        float fresnel = pow(1.0 - max(n3.z, 0.0), 2.4);
        float spec = pow(max(dot(n3, normalize(float3(-0.32, 0.52, 0.79))), 0.0), 22.0);

        float3 ice = float3(0.76, 0.92, 0.99);
        float3 deepCore = in.fillColor.rgb * 0.42;
        float3 sphereRgb = mix(deepCore, in.accentColor.rgb, clamp(0.32 + 0.68 * fresnel, 0.0, 1.0));
        sphereRgb += ice * (spec * 0.48 + fresnel * 0.28 * energy);

        float outA = clamp(coreA + haloA + ring1 + ring2, 0.0, 1.0) * in.accentColor.a;
        if (outA < 0.004) discard_fragment();
        float3 outRgb = mix(in.accentColor.rgb * (0.72 + 0.28 * energy), sphereRgb, coreA)
                      + ice * (ring1 * 0.55 + ring2 * 0.35);
        return float4(outRgb, outA);
    }

    // Kind 10: Psionic Code Brand Emblem (matches AppIcon: blueprint grid + glowing cyan power-ring & vertical bar)
    if (kind > 9.5 && kind < 10.5) {
        float bodyA = smoothstep(aa, -aa, d);
        if (bodyA < 0.002) discard_fragment();

        float scale = min(halfSz.x, halfSz.y) * 2.0;
        float2 np = lp / max(scale, 1.0);

        float rad = length(np);
        float3 bg = mix(float3(0.014, 0.042, 0.095), float3(0.002, 0.006, 0.016), smoothstep(0.0, 0.68, rad));

        float2 gUv = (np + 0.5) * 6.0;
        float2 gDist = abs(fract(gUv) - 0.5);
        float gLine = 1.0 - smoothstep(0.42, 0.495, max(gDist.x, gDist.y));
        float gFade = 1.0 - smoothstep(0.18, 0.66, rad);
        bg += float3(0.08, 0.34, 0.62) * (1.0 - gLine) * (0.28 + 0.34 * gFade);

        float2 ap = np - float2(0.0, 0.055);
        float arcR = 0.255;
        float strokeR = 0.052;
        float openHalf = 0.74;
        float angFromTop = atan2(abs(ap.x), -ap.y);
        float dArc;
        if (angFromTop >= openHalf) {
            dArc = abs(length(ap) - arcR) - strokeR;
        } else {
            float2 capPt = float2(sin(openHalf) * arcR, -cos(openHalf) * arcR);
            dArc = length(float2(abs(ap.x), ap.y) - capPt) - strokeR;
        }
        float dBar = cuiSdSeg(np, float2(0.0, -0.310), float2(0.0, 0.015)) - strokeR;
        float dMark = min(dArc, dBar);

        float markCore = smoothstep(0.022, -0.016, dMark);
        float markGlow = exp(-max(dMark, 0.0) * 11.5) * 0.62;
        float markHalo = exp(-max(dMark, 0.0) * 4.5) * 0.24;

        float3 coreCol = float3(0.23, 0.77, 1.00);
        float3 glowCol = float3(0.06, 0.48, 0.96);
        float3 rgb = bg + glowCol * (markGlow + markHalo);
        rgb = mix(rgb, coreCol, markCore);

        float border = smoothstep(1.25, 0.0, abs(d + 0.65));
        rgb += float3(0.22, 0.68, 0.96) * border * 0.42;
        return float4(rgb, bodyA);
    }

    // Standard 3D Beveled Slabs:
    //   0 = glassCard, 1 = recessedWell, 2 = bevelButton
    float fillA = smoothstep(aa, -aa, d);
    float borderAmt = (in.extra.z > 0.0 ? in.extra.z : (kind > 1.5 ? 0.42 : 0.24));
    float isActiveOrSemantic = smoothstep(0.42, 0.62, borderAmt + press * 0.65);
    float outerGlow = exp(-max(d, 0.0) * 0.34) * (isActiveOrSemantic * (kind > 1.5 ? (0.08 + 0.12 * press) : 0.055));
    if (fillA < 0.002 && outerGlow < 0.004) discard_fragment();

    // Pseudo-3D analytic bevel normal for crisp Obsidian/Glass lighting
    float2 bevelN = float2(0.0);
    float edgeDist = clamp(-d / max(radius * 0.55 + 6.0, 6.0), 0.0, 1.0);
    if (edgeDist < 1.0) {
        bevelN = normalize(lp + float2(0.0, 0.0001)) * (1.0 - edgeDist) * bevel;
    }
    float3 n = normalize(float3(bevelN.x * 0.55, -bevelN.y * 0.55, 1.0));
    float3 keyDir = normalize(float3(0.20, 0.65, 0.90));
    float ndl = max(dot(n, keyDir), 0.0);
    float spec = pow(max(dot(normalize(keyDir + float3(0, 0, 1)), n), 0.0), 28.0);

    float3 specNeutral = float3(0.84, 0.87, 0.92);
    float3 neutralBorder = float3(0.32, 0.34, 0.39);
    float3 rgb = in.fillColor.rgb;
    if (kind < 0.5) {
        float topGrad = smoothstep(halfSz.y, -halfSz.y, lp.y);
        rgb *= (0.86 + 0.22 * ndl + 0.08 * topGrad);
        rgb += specNeutral * spec * 0.12 * bevel;
        float scan = 0.5 + 0.5 * sin(in.ptPos.y * 1.5708);
        rgb *= (0.985 + 0.015 * scan);
        rgb += in.accentColor.rgb * press * 0.08;
    } else if (kind < 1.5) {
        float topShadow = smoothstep(-halfSz.y, -halfSz.y + 18.0, lp.y);
        rgb *= (0.76 + 0.24 * topShadow);
        rgb += in.accentColor.rgb * isActiveOrSemantic * 0.025;
    } else {
        rgb *= (0.82 + 0.28 * ndl);
        rgb += in.accentColor.rgb * (0.015 + 0.14 * press + 0.04 * isActiveOrSemantic);
        rgb += specNeutral * spec * 0.16 * (1.0 - 0.35 * press);
    }

    // Crisp darklit neutral steel hairline at rest; vivid accent rim when active/focused/semantic
    float border = smoothstep(1.25, 0.0, abs(d + 0.65));
    float topRim = smoothstep(0.0, -halfSz.y, lp.y) * 0.32;
    float accentMix = mix(kind > 1.5 ? 0.14 : 0.08, 0.92, isActiveOrSemantic);
    float3 rimTint = mix(neutralBorder, in.accentColor.rgb, accentMix);
    rgb += mix(rimTint, specNeutral, topRim * 0.45) * border * (borderAmt * 0.78 + 0.34 * press);

    // Subtle 1px top specular catchlight
    if (kind < 0.5 || kind > 1.5) {
        float topEdge = smoothstep(1.3, 0.0, abs(lp.y + halfSz.y - 0.8)) * smoothstep(halfSz.x, halfSz.x - 10.0, abs(lp.x));
        rgb += specNeutral * topEdge * (kind < 0.5 ? 0.10 : 0.14);
    }

    // Micro corner L-brackets on highlighted/active cards only
    if (kind < 0.5 && in.extra.z >= 0.48 && halfSz.x > 40.0 && halfSz.y > 24.0) {
        float br = cuiCornerBrackets(lp, halfSz, 11.0, 1.35);
        rgb = mix(rgb, mix(in.accentColor.rgb, specNeutral, 0.30), br * 0.58);
    }

    // Left 2px active indicator bar on highlighted/active cards
    if (kind < 0.5 && in.extra.z >= 0.54 && halfSz.x > 50.0) {
        float leftBar = smoothstep(2.4, 0.8, lp.x + halfSz.x) * step(abs(lp.y), halfSz.y - 8.0);
        rgb = mix(rgb, mix(in.accentColor.rgb, specNeutral, 0.25), leftBar * 0.85);
    }

    // Optional shimmer sweep (e.g., on Copy confirmation)
    float sweepPos = in.extra.y;
    if (sweepPos > 0.01 && sweepPos < 0.99) {
        float sx = ((in.ptPos.x - in.rect.x) / max(in.rect.z, 1.0)) - mix(-0.35, 1.35, sweepPos);
        float sweep = exp(-sx * sx * 22.0);
        rgb += mix(in.accentColor.rgb, float3(0.90, 0.96, 1.0), 0.45) * sweep * 0.28;
    }

    float outA = clamp(fillA * in.fillColor.a + outerGlow * (1.0 - fillA), 0.0, 1.0);
    float3 outRgb = mix(in.accentColor.rgb * 0.85, rgb, fillA);
    return float4(outRgb, outA);
}

// ---------------------------------------------------------------------------
// Pass 3: Instanced Tiled Glyph Atlas Quad Batcher (Psionic Sans + Psionic Mono)
// ---------------------------------------------------------------------------
struct GlyphInstance {
    float4 dstRect;  // x, y, w, h (pt, top-left origin)
    float4 uvRect;   // u0, v0, u1, v1 (normalized atlas coords)
    float4 color;    // r, g, b, a (includes Coax cui3d_stream_token_alpha)
    float4 clipRect; // minX, minY, maxX, maxY (pt)
};

struct GlyphVertOut {
    float4 position [[position]];
    float2 ptPos;
    float2 uv;
    float4 color;
    float4 clipRect;
};

vertex GlyphVertOut cui3dGlyphVertex(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant Cui3dUniforms& u [[buffer(0)]],
    const device GlyphInstance* glyphs [[buffer(1)]]
) {
    GlyphInstance g = glyphs[iid];
    float2 corners[6] = {
        float2(0, 0), float2(1, 0), float2(0, 1),
        float2(1, 0), float2(1, 1), float2(0, 1)
    };
    float2 c = corners[vid];
    float2 pt = g.dstRect.xy + c * g.dstRect.zw;
    float2 vp = max(u.viewportPt, float2(1.0));
    float2 ndc = float2((pt.x / vp.x) * 2.0 - 1.0, 1.0 - (pt.y / vp.y) * 2.0);

    GlyphVertOut out;
    out.position = float4(ndc, 0.0, 1.0);
    out.ptPos = pt;
    out.uv = mix(g.uvRect.xy, g.uvRect.zw, c);
    out.color = g.color;
    out.clipRect = g.clipRect;
    return out;
}

fragment float4 cui3dGlyphFragment(
    GlyphVertOut in [[stage_in]],
    texture2d<float, access::sample> atlasTex [[texture(0)]]
) {
    if (in.ptPos.x < in.clipRect.x || in.ptPos.x > in.clipRect.z ||
        in.ptPos.y < in.clipRect.y || in.ptPos.y > in.clipRect.w) {
        discard_fragment();
    }
    constexpr sampler s(filter::linear, address::clamp_to_edge);
    float cov = atlasTex.sample(s, in.uv).r;
    float alpha = cov * in.color.a;
    if (alpha < 0.01) discard_fragment();
    return float4(in.color.rgb, alpha);
}
