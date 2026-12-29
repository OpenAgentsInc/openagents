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
    // Authentic Zeron-Psionic OLED #000000 canvas ground (calm, zero noisy grid/scanlines)
    float2 res = max(u.viewportPt, float2(1.0));
    float dither = (cuiHash21(in.uv * res + fract(u.time)) - 0.5) / 255.0;
    return float4(max(float3(0.0) + dither, float3(0.0)), 1.0);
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

static inline float4 cuiOver(float4 dst, float3 srcRgb, float srcA) {
    float sa = clamp(srcA, 0.0, 1.0);
    if (sa <= 0.0005) return dst;
    float inv = 1.0 - sa;
    return float4(srcRgb * sa + dst.rgb * inv, clamp(sa + dst.a * inv, 0.0, 1.0));
}

static inline float cuiHash2(float2 p) {
    return fract(sin(dot(p, float2(127.1, 311.7))) * 43758.5453);
}

static inline float cuiGlyph5x7(float gid, float gx, float gy) {
    if (gx < 0.0 || gx > 4.0 || gy < 0.0 || gy > 6.0) return 0.0;
    if (gid < 1.5) return (abs(gx - 2.0) < 0.5 && abs(gy - 3.0) < 0.5) ? 1.0 : 0.0;
    if (gid < 2.5) return (abs(gx - 2.0) < 0.5 && (abs(gy - 2.0) < 0.5 || abs(gy - 4.0) < 0.5)) ? 1.0 : 0.0;
    if (gid < 3.5) return (abs(gy - 3.0) < 0.5 && gx >= 1.0 && gx <= 3.0) ? 1.0 : 0.0;
    if (gid < 4.5) return ((abs(gx - 2.0) < 0.5 && gy >= 1.0 && gy <= 5.0) || (abs(gy - 3.0) < 0.5 && gx >= 0.0 && gx <= 4.0)) ? 1.0 : 0.0;
    if (gid < 5.5) return (abs(gx - 2.0) <= 1.0 && (abs(gy - 2.0) < 0.5 || abs(gy - 4.0) < 0.5)) ? 1.0 : 0.0;
    if (gid < 6.5) return (abs((gx - 2.0) - (gy - 3.0) * 0.5) < 0.65 || abs((gx - 2.0) + (gy - 3.0) * 0.5) < 0.65) ? 1.0 : 0.0;
    if (gid < 7.5) return ((abs(gx - 1.0) < 0.5 || abs(gx - 3.0) < 0.5) && gy >= 1.0 && gy <= 5.0) ? 1.0 : 0.0;
    if (gid < 8.5) return ((abs(gx - 1.0) < 0.5 || abs(gx - 3.0) < 0.5) || (abs(gy - 2.0) < 0.5 || abs(gy - 4.0) < 0.5)) ? 1.0 : 0.0;
    return (gx >= 0.5 && gx <= 3.5 && gy >= 1.0 && gy <= 5.0) ? 1.0 : 0.0;
}

static inline float2 cuiSpinDash(float2 lp, float lpLen, float thDeg, float rRing, float hw, float aa, float pull, float amp, float cDeg) {
    float dlRaw = pull - cDeg;
    float dl = dlRaw - 360.0 * rint(dlRaw / 360.0);
    float sig = (dl < 0.0) ? 26.0 : 40.0;
    float gv = amp * exp(-(dl * dl) / (sig * sig));
    float sgnDl = (dl >= 0.0) ? 1.0 : -1.0;
    float centerDeg = cDeg + sgnDl * 9.0 * gv;
    float ha = 10.95 * (1.0 + 1.3 * gv);
    float daRaw = thDeg - centerDeg;
    float da = daRaw - 360.0 * rint(daRaw / 360.0);
    float dArc;
    if (abs(da) <= ha) {
        dArc = abs(lpLen - rRing) - hw;
    } else {
        float sgnDa = (da >= 0.0) ? 1.0 : -1.0;
        float eRad = (centerDeg + sgnDa * ha) * (M_PI_F / 180.0);
        float2 endPt = float2(sin(eRad) * rRing, -cos(eRad) * rRing);
        dArc = length(lp - endPt) - hw;
    }
    float cov = 1.0 - smoothstep(-aa, aa, dArc);
    return float2(cov, gv * cov);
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

    // Pure Zeron circular rounded rect SDF (0 chamfers, 0 tactical brackets)
    float d = cuiSdRoundBox(lp, max(halfSz - radius, float2(0.0)), radius);
    float aa = max(fwidth(d), 0.65);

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

    // Kind 3: Zeron 8-Dash Elastic Spinner (when ringProg < 0.99) or crisp Zeron StatusDot (ringProg >= 0.99)
    if (kind > 2.5 && kind < 3.5) {
        float progress = in.extra.w;
        if (progress >= 0.99) {
            float dotR = min(halfSz.x, halfSz.y) * 0.72;
            float cov = 1.0 - smoothstep(-0.65, 0.65, length(lp) - dotR);
            float outA = cov * in.accentColor.a;
            if (outA < 0.003) discard_fragment();
            return float4(in.accentColor.rgb, outA);
        }
        float uScale = max(min(halfSz.x, halfSz.y) * 2.0 / 24.0, 0.28);
        float rRing = 10.0 * uScale;
        float hw = max(0.85, uScale);
        float runS = 3.9;
        float periodS = 4.8;
        float rawTime = max(u.time, 0.0);
        float tMod = (u.reducedMotion >= 0.5) ? 1.2 : fmod(rawTime, periodS);
        float ph = clamp(tMod, 0.0, runS);
        float amp = smoothstep(0.0, 0.55, ph) * (1.0 - smoothstep(runS - 0.75, runS, ph));
        float tau = clamp(ph / runS, 0.0, 1.0);
        float lead = 720.0 * (0.5 - 0.5 * cos(M_PI_F * tau));
        float pull = lead - 14.0 * sin(M_PI_F * tau);
        float lpLen = length(lp);
        float thDeg = atan2(lp.x, -lp.y) * (180.0 / M_PI_F);
        float a = 0.0;
        float lit = 0.0;
        for (int i = 0; i < 8; ++i) {
            float2 dv = cuiSpinDash(lp, lpLen, thDeg, rRing, hw, 0.65, pull, amp, float(i) * 45.0);
            a = max(a, dv.x);
            lit = max(lit, dv.y);
        }
        float outA = clamp(a, 0.0, 1.0) * in.accentColor.a;
        if (outA < 0.003) discard_fragment();
        float3 rgb = mix(in.accentColor.rgb, float3(0.96, 0.98, 1.0), clamp(0.6 * lit / max(a, 0.001), 0.0, 1.0));
        return float4(rgb, outA);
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

    // Kind 5: Authentic Zeron VoiceWave (3px rounded capsule bars, 3px gap, live PCM spectrum)
    if (kind > 4.5 && kind < 5.5) {
        float bodyA = smoothstep(aa, -aa, d);
        if (bodyA < 0.002) discard_fragment();
        float lx = in.ptPos.x - in.rect.x;
        float ly = in.ptPos.y - in.rect.y;
        float rw = max(in.rect.z, 1.0);
        float rh = max(in.rect.w, 1.0);
        float t = (u.reducedMotion > 0.5) ? 0.8 : u.time;
        float pitch = 6.0;
        float k = floor(lx / pitch);
        float inCell = lx - k * pitch;
        float3 rgb = in.fillColor.rgb;
        if (inCell <= 3.2) {
            int bIdx = clamp(int(floor((lx / rw) * 16.0)), 0, 15);
            float liveBar = (bIdx < 4) ? u.voiceBars0[bIdx] : ((bIdx < 8) ? u.voiceBars1[bIdx - 4] : ((bIdx < 12) ? u.voiceBars2[bIdx - 8] : u.voiceBars3[bIdx - 12]));
            float wave = t / 1.4 - k / 18.0;
            float swell = pow(max(0.5 + 0.5 * sin(wave * 2.0 * M_PI_F), 0.0), 3.0);
            float synthLvl = clamp(0.16 + 0.72 * swell * (0.45 + 0.55 * cuiHash2(float2(k, 3.0))), 0.08, 0.95);
            float lvl = (liveBar >= 0.0)
                ? clamp(max(0.14 * clamp(in.extra.x, 0.2, 1.0), 0.12 + liveBar * 0.82), 0.08, 0.95)
                : synthLvl * clamp(in.extra.x + u.voiceEnergy, 0.22, 1.0);
            float barH = max(3.5, lvl * (rh - 10.0));
            float dBar = cuiSdRoundBox(float2(inCell - 1.5, ly - rh * 0.5), float2(0.0, max(barH * 0.5 - 1.5, 0.0)), 1.5);
            float cov = 1.0 - smoothstep(-0.65, 0.65, dBar);
            float fadeEdges = smoothstep(0.0, 20.0, lx) * smoothstep(0.0, 20.0, rw - lx);
            rgb = mix(rgb, in.accentColor.rgb, cov * fadeEdges * (0.55 + 0.45 * lvl));
        }
        if (in.extra.z > 0.01) {
            float innerCov = 1.0 - smoothstep(-aa, aa, d + 1.0);
            rgb = mix(rgb, in.accentColor.rgb, clamp(bodyA - innerCov, 0.0, 1.0) * in.extra.z * 0.45);
        }
        return float4(rgb, bodyA * in.fillColor.a);
    }

    // Kind 8: Crisp Zeron SDF Vector Icons (0=Mic, 1=Check, 2=CloseX, 3=Soundwave, 4=ArrowUp, 5=Plus, 6=Ellipsis)
    if (kind > 7.5 && kind < 8.5) {
        float scale = min(halfSz.x, halfSz.y) * 2.0;
        float2 np = lp / max(scale, 1.0);
        float dIcon = 1.0;
        if (in.extra.x < 0.5) {
            float dCap = abs(cuiSdRoundBox(np - float2(0.0, -0.10), float2(0.0, 0.085), 0.105)) - 0.036;
            float2 cp = np - float2(0.0, -0.045);
            float dCradle = (cp.y >= 0.0)
                ? (abs(length(cp) - 0.21) - 0.036)
                : (length(float2(abs(cp.x) - 0.21, cp.y - clamp(cp.y, -0.06, 0.0))) - 0.036);
            float dStem = cuiSdSeg(np, float2(0.0, 0.165), float2(0.0, 0.30)) - 0.036;
            float dFoot = cuiSdSeg(np, float2(-0.12, 0.30), float2(0.12, 0.30)) - 0.036;
            dIcon = min(min(dCap, dCradle), min(dStem, dFoot));
        } else if (in.extra.x < 1.5) {
            float d1 = cuiSdSeg(np, float2(-0.25, 0.02), float2(-0.06, 0.21)) - 0.050;
            float d2 = cuiSdSeg(np, float2(-0.06, 0.21), float2(0.27, -0.19)) - 0.050;
            dIcon = min(d1, d2);
        } else if (in.extra.x < 2.5) {
            float d1 = cuiSdSeg(np, float2(-0.21, -0.21), float2(0.21, 0.21)) - 0.046;
            float d2 = cuiSdSeg(np, float2(-0.21, 0.21), float2(0.21, -0.21)) - 0.046;
            dIcon = min(d1, d2);
        } else if (in.extra.x < 3.5) {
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
        } else if (in.extra.x < 4.5) {
            // 4: ArrowUp (Send)
            float stem = cuiSdSeg(np, float2(0.0, 0.27), float2(0.0, -0.25)) - 0.052;
            float lh = cuiSdSeg(np, float2(0.0, -0.27), float2(-0.21, -0.05)) - 0.052;
            float rh = cuiSdSeg(np, float2(0.0, -0.27), float2(0.21, -0.05)) - 0.052;
            dIcon = min(stem, min(lh, rh));
        } else if (in.extra.x < 5.5) {
            // 5: Plus
            dIcon = min(cuiSdSeg(np, float2(-0.26, 0.0), float2(0.26, 0.0)), cuiSdSeg(np, float2(0.0, -0.26), float2(0.0, 0.26))) - 0.046;
        } else {
            // 6: Ellipsis (3 crisp dots)
            float d0 = length(np - float2(-0.24, 0.0)) - 0.068;
            float d1 = length(np) - 0.068;
            float d2 = length(np - float2(0.24, 0.0)) - 0.068;
            dIcon = min(d0, min(d1, d2));
        }
        float a = smoothstep(0.032, -0.016, dIcon) * in.accentColor.a;
        if (a < 0.004) discard_fragment();
        return float4(in.accentColor.rgb, a);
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

    // Kind 11: Zeron Switch (`36x20` / `40x24` pill track + circular white thumb, extra.x = onT 0..1)
    if (kind > 10.5 && kind < 11.5) {
        float onT = clamp(in.extra.x, 0.0, 1.0);
        float pillR = min(halfSz.x, halfSz.y);
        float dPill = cuiSdRoundBox(lp, max(halfSz - pillR, float2(0.0)), pillR);
        float aaP = max(fwidth(dPill), 0.65);
        float trCov = 1.0 - smoothstep(-aaP, aaP, dPill);
        float3 trCol = mix(in.fillColor.rgb, in.accentColor.rgb, onT);
        float trA = mix(in.fillColor.a, in.accentColor.a, onT);
        float4 outP = float4(trCol * (trCov * trA), trCov * trA);
        if (onT < 0.98) {
            float inCov = 1.0 - smoothstep(-aaP, aaP, dPill + 1.0);
            outP = cuiOver(outP, float3(0.95, 0.95, 0.96), clamp(trCov - inCov, 0.0, 1.0) * 0.14 * (1.0 - onT));
        }
        float knobR = max(pillR - 3.0, 2.0);
        float travel = max(halfSz.x - pillR, 0.0);
        float knobX = mix(-travel, travel, onT);
        float dKnob = length(float2(lp.x - knobX, lp.y)) - knobR;
        float dKsh = length(float2(lp.x - knobX, lp.y - 1.0)) - knobR;
        outP = cuiOver(outP, float3(0.0), (1.0 - smoothstep(-1.0, 2.2, dKsh)) * 0.28 * trCov);
        float kCov = 1.0 - smoothstep(-0.65, 0.65, dKnob);
        outP = cuiOver(outP, mix(float3(0.86, 0.86, 0.90), float3(0.98, 0.99, 1.0), onT), kCov);
        if (outP.a < 0.002) discard_fragment();
        return float4(outP.rgb / max(outP.a, 0.001), outP.a);
    }

    // Kind 12: Zeron AgentLoader 5x3 Squircle-Flip Grid (`"###.# / ##.## / #.###"`)
    if (kind > 11.5 && kind < 12.5) {
        float cols = 5.0, rows = 3.0;
        float uX = clamp((in.ptPos.x - in.rect.x) / max(in.rect.z, 1.0), 0.0, 1.0) * cols;
        float vY = clamp((in.ptPos.y - in.rect.y) / max(in.rect.w, 1.0), 0.0, 1.0) * rows;
        float ci = clamp(floor(uX), 0.0, cols - 1.0);
        float ri = clamp(floor(vY), 0.0, rows - 1.0);
        float on = 0.0;
        if (ri < 0.5) on = (abs(ci - 3.0) < 0.5) ? 0.0 : 1.0;
        else if (ri < 1.5) on = (abs(ci - 2.0) < 0.5) ? 0.0 : 1.0;
        else on = (abs(ci - 1.0) < 0.5) ? 0.0 : 1.0;
        if (on < 0.5) discard_fragment();
        float t = (u.reducedMotion >= 0.5) ? 0.45 : max(u.time, 0.0);
        float ph = fract(t / 1.05 + (ri + ci) / (cols + rows));
        float ang = (ph < 0.09) ? ((ph / 0.09) * M_PI_F) : ((ph < 0.55) ? (M_PI_F + ((ph - 0.09) / 0.46) * M_PI_F) : 0.0);
        float cs = cos(ang);
        float hw = max(0.08, 0.42 * abs(cs));
        float qx = abs((uX - ci) - 0.5) / hw;
        float qy = abs((vY - ri) - 0.5) / 0.40;
        float sq = pow(max(qx, 0.0001), 4.0) + pow(max(qy, 0.0001), 4.0);
        float cov = 1.0 - smoothstep(0.72, 1.15, sq);
        float faceA = (cs >= 0.0) ? 0.88 : 0.28;
        float outA = cov * faceA * in.accentColor.a;
        if (outA < 0.002) discard_fragment();
        return float4(in.accentColor.rgb, outA);
    }

    // Kind 13: Zeron EffortSlider 12fps 5x7 Glyph-Field Bar (extra.x = density 0.24..0.96)
    if (kind > 12.5 && kind < 13.5) {
        float mask = 1.0 - smoothstep(-aa, aa, d);
        if (mask <= 0.002) discard_fragment();
        float4 outP = float4(in.accentColor.rgb * (mask * 0.16 * in.accentColor.a), mask * 0.16 * in.accentColor.a);
        float lx = in.ptPos.x - in.rect.x;
        float ly = in.ptPos.y - in.rect.y;
        float uX = clamp(lx / max(in.rect.z, 1.0), 0.0, 1.0);
        float cx = floor(lx / 6.0), cy = floor(ly / 8.0);
        float gx = floor(lx - cx * 6.0), gy = floor(ly - cy * 8.0);
        float tRaw = (u.reducedMotion >= 0.5) ? 0.5 : max(u.time, 0.0);
        float t12 = floor(tRaw * 12.0) * 0.13;
        float nVal = cuiHash2(float2(cx + floor(t12 * 3.0), cy * 7.0 + floor(t12)));
        float dens = mix(0.06, clamp(in.extra.x, 0.18, 0.96), pow(max(uX, 0.001), 1.35));
        if (nVal < dens) {
            float gid = clamp(floor((nVal / max(dens, 0.01)) * 9.0) + 1.0, 1.0, 9.0);
            if (cuiGlyph5x7(gid, gx, gy) > 0.5) {
                outP = cuiOver(outP, in.accentColor.rgb, mask * (0.40 + 0.52 * uX) * in.accentColor.a);
            }
        }
        float inCov = 1.0 - smoothstep(-aa, aa, d + 1.0);
        outP = cuiOver(outP, in.accentColor.rgb, clamp(mask - inCov, 0.0, 1.0) * 0.36 * in.accentColor.a);
        if (outP.a < 0.002) discard_fragment();
        return float4(outP.rgb / max(outP.a, 0.001), outP.a);
    }

    // Kind 14: Zeron Kbd Keycap (subtle bottom lip + 1px hairline)
    if (kind > 13.5 && kind < 14.5) {
        float fillCov = 1.0 - smoothstep(-aa, aa, d);
        float lipD = cuiSdRoundBox(float2(lp.x, lp.y - 1.0), max(halfSz - radius, float2(0.0)), radius);
        float lipCov = (1.0 - smoothstep(-aa, aa, lipD)) * (1.0 - fillCov);
        float4 outP = float4(float3(0.0), lipCov * 0.48 * in.fillColor.a);
        outP = cuiOver(outP, in.fillColor.rgb, fillCov * in.fillColor.a);
        float bp = (in.extra.z > 0.0) ? clamp(in.extra.z, 0.0, 1.0) : 0.72;
        float inCov = 1.0 - smoothstep(-aa, aa, d + 1.0);
        outP = cuiOver(outP, in.accentColor.rgb, clamp(fillCov - inCov, 0.0, 1.0) * bp * in.accentColor.a);
        if (outP.a < 0.002) discard_fragment();
        return float4(outP.rgb / max(outP.a, 0.001), outP.a);
    }

    // Kind 15: Zeron ProgressBar (smooth rounded track + fill, extra.x = frac 0..1)
    if (kind > 14.5 && kind < 15.5) {
        float trCov = 1.0 - smoothstep(-aa, aa, d);
        if (trCov <= 0.002) discard_fragment();
        float baseA = trCov * max(in.fillColor.a, 0.35);
        float4 outP = float4(in.fillColor.rgb * baseA, baseA);
        float frac = clamp(in.extra.x, 0.0, 1.0);
        if (frac > 0.005) {
            float fillW = max(in.rect.z * frac, radius * 2.0);
            float2 fHalf = float2(min(fillW * 0.5, halfSz.x), halfSz.y);
            float fCx = -halfSz.x + fHalf.x;
            float fRad = min(radius, min(fHalf.x, fHalf.y));
            float dBar = cuiSdRoundBox(float2(lp.x - fCx, lp.y), max(fHalf - fRad, float2(0.0)), fRad);
            outP = cuiOver(outP, in.accentColor.rgb, (1.0 - smoothstep(-aa, aa, dBar)) * trCov * in.accentColor.a);
        }
        if (outP.a < 0.002) discard_fragment();
        return float4(outP.rgb / max(outP.a, 0.001), outP.a);
    }

    // Kinds 0, 1, 2: Authentic Zeron-Psionic Pure Circular Rounded Surfaces
    // (0 chamfers, 0 tactical corner brackets, 0 specular top glare, 0 CRT scanlines)
    float fillMask = 1.0 - smoothstep(-aa, aa, d);
    float4 outP = float4(0.0);

    // Subtle soft neutral drop shadow on elevated cards & buttons
    if (bevel > 0.35 && kind != 1.0) {
        float shBlur = clamp(bevel * 6.0, 2.0, 8.0);
        float dSh = cuiSdRoundBox(float2(lp.x, lp.y - 1.5), max(halfSz - radius, float2(0.0)), radius);
        float shA = (1.0 - smoothstep(-1.0, shBlur, dSh)) * (1.0 - fillMask) * 0.32 * in.fillColor.a;
        outP = float4(float3(0.0), shA);
    }

    float pressSat = clamp(press, 0.0, 1.0);
    float3 rgb = mix(in.fillColor.rgb, float3(1.0), pressSat * 0.05);

    // Optional shimmer sweep (e.g., Copy confirmation)
    float sweepPos = in.extra.y;
    if (sweepPos > 0.01 && sweepPos < 0.99) {
        float sx = ((in.ptPos.x - in.rect.x) / max(in.rect.z, 1.0)) - mix(-0.35, 1.35, sweepPos);
        float sweep = exp(-sx * sx * 22.0);
        rgb += mix(in.accentColor.rgb, float3(0.92, 0.96, 1.0), 0.45) * sweep * 0.24;
    }

    outP = cuiOver(outP, rgb, fillMask * in.fillColor.a);

    // Uniform 1px crisp structural hairline border (neutral at rest, semantic/Psionic when accented)
    float borderAmt = (in.extra.z >= 0.0) ? clamp(in.extra.z, 0.0, 1.0) : (kind > 1.5 ? 0.32 : 0.22);
    if (borderAmt > 0.005) {
        float isSemantic = smoothstep(0.45, 0.68, borderAmt + pressSat * 0.45);
        float3 neutralRim = float3(1.0, 1.0, 1.0);
        float3 rimCol = mix(neutralRim, in.accentColor.rgb, isSemantic);
        float rimAlpha = mix(borderAmt * 0.34, borderAmt * 0.85, isSemantic) * in.accentColor.a;
        float innerCov = 1.0 - smoothstep(-aa, aa, d + 1.0);
        outP = cuiOver(outP, rimCol, clamp(fillMask - innerCov, 0.0, 1.0) * rimAlpha);
    }

    if (outP.a < 0.002) discard_fragment();
    return float4(outP.rgb / max(outP.a, 0.001), outP.a);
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
