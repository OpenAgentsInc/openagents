#include <metal_stdlib>
using namespace metal;

// ---------------------------------------------------------------------------
// Shared Uniforms (Psionic Code Desktop · Coalesce Tier-3 Pure GPU)
// ---------------------------------------------------------------------------
struct Cui3dUniforms {
    float2 viewportPt;   // logical points (width, height)
    float time;
    float reducedMotion;
    float accentR;
    float accentG;
    float accentB;
    float voiceEnergy;   // 0..1 ribbon energy boost
    float groundR;
    float groundG;
    float groundB;
    float themeCode;     // 0=Darklit, 1=Arcade, 2=Psionic
    float4 voiceBars0;   // bars 0..3 (0..1 live spectrum, or < 0 for synthetic carrier)
    float4 voiceBars1;   // bars 4..7
    float4 voiceBars2;   // bars 8..11
    float4 voiceBars3;   // bars 12..15
};

// ---------------------------------------------------------------------------
// Pass 1: Theme-Responsive 3D Perspective Horizon Grid (0 WebKit, 0 Electron)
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
    float3 baseGround = float3(u.groundR, u.groundG, u.groundB);
    float3 deepTone = mix(baseGround, accent * 0.12, 0.15);

    // Theme 3: Psionic × UNN Sci-Fi HUD Obsidian-Navy Canvas (Oblivion dot-grid + Star Citizen peripheral hex visor + subtle horizon deck)
    if (u.themeCode > 2.5) {
        float2 screenUv = float2(in.uv.x, 1.0 - in.uv.y);
        float2 pxPt = screenUv * res;
        float3 psiCyan = float3(0.420, 0.765, 0.847);     // PSIONIC_TOKENS.tint #6BC3D8
        float3 elecCyan = float3(0.220, 0.741, 0.973);    // UNN electric cyan   #38BDF8

        // Deep obsidian-navy substrate with darker electrochromic center reading lane (Andor S2 BG3D-09 readability)
        float centerDistX = abs(pxPt.x - res.x * 0.5);
        float inReadLane = 1.0 - smoothstep(320.0, 460.0, centerDistX);
        float3 col = mix(float3(0.014, 0.025, 0.047), float3(0.008, 0.014, 0.026), inReadLane);

        // Soft zenith electrochromic glow behind top telemetry strip
        float topBreath = exp(-length((screenUv - float2(0.5, 0.0)) * float2(1.05, 2.35)) * 1.55);
        col += mix(psiCyan, elecCyan, 0.45) * topBreath * 0.095;

        // Oblivion structural dot-grid anchor (BG3D-05): 24pt lattice, quieter inside center prose column
        float2 dotCell = fract(pxPt / 24.0) - 0.5;
        float dotDist = length(dotCell * 24.0);
        float dotMask = smoothstep(1.15, 0.30, dotDist);
        float dotVis = mix(0.115, 0.028, inReadLane);
        col += psiCyan * dotMask * dotVis;

        // Star Citizen peripheral hex-mesh visor (BG3D-03): radial-masked to outer viewport flanks
        float edgeRad = length((screenUv - 0.5) * float2(1.72, 1.85));
        float hexEdgeMask = smoothstep(0.56, 1.18, edgeRad);
        if (hexEdgeMask > 0.002) {
            float2 hp = pxPt / 24.0;
            float2 hr = float2(1.0, 1.7320508);
            float2 hh = hr * 0.5;
            float2 ha = fmod(hp + 1000.0, hr) - hh;
            float2 hb = fmod(hp + 1000.0 - hh, hr) - hh;
            float2 hgv = (dot(ha, ha) < dot(hb, hb)) ? ha : hb;
            float hexDist = max(abs(hgv.x), dot(abs(hgv), normalize(hr)));
            float hexLine = smoothstep(0.452, 0.494, hexDist);
            col += elecCyan * hexLine * hexEdgeMask * 0.090;
        }

        // Subtle Psionic 3D perspective horizon deck whisper beneath floating composer (bottom 28% only)
        if (screenUv.y > 0.68) {
            float3 roH = float3(0.0, 0.36, 5.2);
            float3 fwdH = normalize(float3(0.0, -0.06, -1.0));
            float3 rgtH = normalize(cross(fwdH, float3(0.0, 1.0, 0.0)));
            float3 upH = cross(rgtH, fwdH);
            float3 rdH = normalize(p.x * rgtH + p.y * upH + 1.88 * fwdH);
            if (rdH.y < -0.08) {
                float tpH = (-1.30 - roH.y) / rdH.y;
                if (tpH > 0.0 && tpH < 44.0) {
                    float3 gpH = roH + rdH * tpH;
                    float2 gUv = gpH.xz * 0.68;
                    gUv.y += t * 0.09;
                    float2 fwH = max(fwidth(gUv), float2(0.0005));
                    float2 cellH = abs(fract(gUv - 0.5) - 0.5) / fwH;
                    float lineH = 1.0 - min(min(cellH.x, cellH.y), 1.0);
                    float deckFade = smoothstep(0.68, 0.96, screenUv.y) * exp(-tpH * 0.125);
                    col += mix(psiCyan, elecCyan, 0.35) * lineH * deckFade * 0.13;
                }
            }
        }

        // Silent Sea electrochromic horizontal scanline whisper (disabled under Reduce Motion)
        if (u.reducedMotion < 0.5) {
            float scanY = fract(t * 0.052);
            float scanLine = exp(-abs(screenUv.y - scanY) * 110.0);
            col += psiCyan * scanLine * mix(0.026, 0.011, inReadLane);
        }

        // Crisp 10pt corner HUD calibration reticles (inset 14pt, below 38pt drag bar)
        float2 topCornerL = abs(pxPt - float2(14.0, 48.0));
        float2 topCornerR = abs(pxPt - float2(res.x - 14.0, 48.0));
        float2 botCornerL = abs(pxPt - float2(14.0, res.y - 14.0));
        float2 botCornerR = abs(pxPt - float2(res.x - 14.0, res.y - 14.0));
        float tickL = (smoothstep(1.1, 0.0, topCornerL.x) * step(pxPt.y, 58.0) * step(48.0, pxPt.y))
                    + (smoothstep(1.1, 0.0, topCornerL.y) * step(pxPt.x, 24.0) * step(14.0, pxPt.x));
        float tickR = (smoothstep(1.1, 0.0, topCornerR.x) * step(pxPt.y, 58.0) * step(48.0, pxPt.y))
                    + (smoothstep(1.1, 0.0, topCornerR.y) * step(res.x - 24.0, pxPt.x) * step(pxPt.x, res.x - 14.0));
        float tickBL = (smoothstep(1.1, 0.0, botCornerL.x) * step(res.y - 24.0, pxPt.y) * step(pxPt.y, res.y - 14.0))
                     + (smoothstep(1.1, 0.0, botCornerL.y) * step(pxPt.x, 24.0) * step(14.0, pxPt.x));
        float tickBR = (smoothstep(1.1, 0.0, botCornerR.x) * step(res.y - 24.0, pxPt.y) * step(pxPt.y, res.y - 14.0))
                     + (smoothstep(1.1, 0.0, botCornerR.y) * step(res.x - 24.0, pxPt.x) * step(pxPt.x, res.x - 14.0));
        float cornerTick = clamp(max(max(tickL, tickR), max(tickBL, tickBR)), 0.0, 1.0);
        col += psiCyan * cornerTick * 0.28;

        // Gentle obsidian edge vignette
        float vig = smoothstep(1.88, 0.24, length(screenUv - 0.5) * 2.0);
        col *= (0.72 + 0.28 * vig);

        float dither = (cuiHash21(pxPt + fract(u.time)) - 0.5) / 255.0;
        return float4(max(col + dither, float3(0.0)), 1.0);
    }

    float3 ro = float3(0.0, 0.34, 5.35);
    float3 ta = float3(0.0, 0.0, 0.0);
    float3 forward = normalize(ta - ro);
    float3 right = normalize(cross(forward, float3(0.0, 1.0, 0.0)));
    float3 up = cross(right, forward);
    float3 rd = normalize(p.x * right + p.y * up + 1.92 * forward);

    float3 col = baseGround;
    float isDarklit = (u.themeCode < 0.5) ? 1.0 : 0.0;
    float glowScale = mix(0.42, 0.18, isDarklit);

    float skyGlow = exp(-pow(max(rd.y + 0.03, 0.0) * 2.4, 2.0));
    float centerGlow = exp(-length(p * float2(0.65, 1.18)) * 1.48);
    col += mix(deepTone, accent, 0.18) * (skyGlow * 0.075 + centerGlow * 0.062) * glowScale;

    // Subtle darklit micro-dot lattice (neutral steel with faint accent whisper)
    float2 pxPt = in.uv * res;
    float2 dotCell = fract(pxPt / 26.0) - 0.5;
    float dotDist = length(dotCell * 26.0);
    float dotAlpha = smoothstep(1.15, 0.35, dotDist);
    col += mix(float3(0.18, 0.19, 0.22), accent, 0.22) * dotAlpha * (0.048 * glowScale + 0.012);

    // Subtle electrochromic horizon sweep scanline (disabled under Reduce Motion)
    if (u.reducedMotion < 0.5) {
        float scanY = fract(t * 0.068);
        float scanLine = exp(-abs(in.uv.y - scanY) * 95.0);
        col += mix(float3(0.30, 0.34, 0.40), accent, 0.45) * scanLine * 0.026 * glowScale;
    }

    const float planeY = -1.32;
    if (rd.y < -0.002) {
        float tp = (planeY - ro.y) / rd.y;
        if (tp > 0.0 && tp < 56.0) {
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
            col += gridBase * (majorLine * 0.18 + minorLine * 0.07) * distFade * mix(1.0, 0.45, isDarklit);
            col += mix(accent, float3(0.84, 0.90, 0.95), 0.30) * majorLine * pulse * 0.20 * distFade * mix(1.0, 0.35, isDarklit);
        }
    }

    float vig = smoothstep(1.95, 0.22, length(in.uv - 0.5) * 2.0);
    col *= mix(1.0, 0.54 + 0.46 * vig, 1.0 - isDarklit * 0.6);

    float dither = (cuiHash21(in.uv * res + fract(u.time)) - 0.5) / 255.0;
    return float4(max(col + dither, float3(0.0)), 1.0);
}

// ---------------------------------------------------------------------------
// Pass 1b: Full-Screen Zeratul Onboarding Hero Backdrop (Aspect-Fill + Vignette)
// ---------------------------------------------------------------------------
fragment float4 cui3dOnboardingBgFragment(
    BgVertOut in [[stage_in]],
    constant Cui3dUniforms& u [[buffer(0)]],
    texture2d<float, access::sample> bgTex [[texture(0)]]
) {
    float2 res = max(u.viewportPt, float2(1.0));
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

    float t = (u.reducedMotion > 0.5) ? 0.0 : u.time;
    float3 accent = float3(u.accentR, u.accentG, u.accentB);

    // Subtle breathing psionic rim boost without washing out obsidian blacks
    float breath = 1.0 + 0.04 * sin(t * 1.35);
    float3 col = img * (0.94 * breath);

    // Gentle center scrim behind the floating checklist table so text stays razor-sharp,
    // while keeping Zeratul's hood, glowing cyan eyes, and warp-blade vivid around the frame
    float2 centered = (screenUv - float2(0.5, 0.5)) * float2(1.35, 1.55);
    float centerScrim = exp(-dot(centered, centered) * 1.65) * 0.34;
    col *= (1.0 - centerScrim);

    // Deep obsidian edge vignette
    float edgeDist = length((screenUv - 0.5) * float2(1.85, 1.95));
    float vig = smoothstep(1.65, 0.45, edgeDist);
    col *= (0.48 + 0.52 * vig);

    // Subtle electrochromic horizon whisper
    if (u.reducedMotion < 0.5) {
        float scanY = fract(t * 0.055);
        float scanLine = exp(-abs(screenUv.y - scanY) * 110.0);
        col += mix(float3(0.24, 0.32, 0.40), accent, 0.55) * scanLine * 0.022;
    }

    float dither = (cuiHash21(screenUv * res + fract(u.time)) - 0.5) / 255.0;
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
    float pad = (s.params.w > 11.5 && s.params.w < 12.5) ? max(8.0, s.params.y * 1.65) : 8.0;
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
        float ch = min(radius * 0.68, 9.0);
        if (ch >= 3.0) {
            d = cuiSdChamferBox(lp, halfSz, ch);
        }
    } else if (kind < 1.5) {
        float ch = min(radius * 0.48, 5.5);
        if (ch >= 2.5) {
            d = cuiSdChamferBox(lp, halfSz, ch);
        }
    } else if (kind < 2.5) {
        float ch = min(radius * 0.62, 6.5);
        if (ch >= 2.5 && halfSz.x > 16.0 && halfSz.y > 10.0) {
            d = cuiSdChamferBox(lp, halfSz, ch);
        }
    }
    float aa = max(fwidth(d), 0.7);

    // Kind 12: Psionic × Zeron Electrochromic Switchglass & HUD Geometry
    //   extra.w > 0.5 : vertical fade scrim (1.0 = top-to-bottom, 2.0 = bottom-to-top)
    //   extra.x < 0.5 : Mode 0 — Electrochromic glass rounded rect + ice-cyan top specular catchlight
    //   extra.x < 1.5 : Mode 1 — Psionic HUD Corner-Bracket Frame (chamfered/tight corners + 9pt L-brackets)
    //   extra.x < 2.5 : Mode 2 — Chamfered Tactical Slate/Deck (45° chamfer + specular rim + optional L/R accent bar via extra.y: 1=left, 2=right)
    //   extra.x >= 2.5: Mode 3 — Andor S2 Segmented 16-Tick Meter (BG3D-08; extra.y = fill fraction 0..1)
    if (kind > 11.5 && kind < 12.5) {
        // Optional vertical gradient fade mask (extra.w > 0.5: 1.0 = top-to-bottom fade, 2.0 = bottom-to-top fade)
        if (in.extra.w > 0.5) {
            float uvY = clamp((in.ptPos.y - in.rect.y) / max(in.rect.w, 1.0), 0.0, 1.0);
            float grad = (in.extra.w > 1.5) ? uvY : (1.0 - uvY);
            float a = smoothstep(aa, -aa, d) * in.fillColor.a * (grad * grad);
            if (a < 0.002) discard_fragment();
            return float4(in.fillColor.rgb, a);
        }

        float hudMode = in.extra.x;

        // Mode 3: Andor S2 Segmented Vertical Tick-Bar Meter (BG3D-08)
        if (hudMode >= 2.5) {
            float2 uv = (in.ptPos - in.rect.xy) / max(in.rect.zw, float2(1.0));
            if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard_fragment();
            float segCount = max(8.0, min(20.0, floor(in.rect.z / 6.5)));
            float sx = uv.x * segCount;
            float idx = floor(sx);
            float fx = fract(sx);
            float fillFrac = clamp(in.extra.y, 0.0, 1.0);
            float segMask = smoothstep(0.11, 0.17, fx) * smoothstep(0.89, 0.83, fx)
                          * smoothstep(0.14, 0.22, uv.y) * smoothstep(0.86, 0.78, uv.y);
            float isLit = step((idx + 0.35) / segCount, fillFrac);
            float boxEdge = smoothstep(1.1, 0.0, abs(d + 0.5));
            float3 trackBg = float3(0.012, 0.025, 0.048);
            float3 dimSlot = in.fillColor.rgb;
            float3 litCol = mix(in.accentColor.rgb, float3(0.86, 0.96, 1.0), 0.18);
            float3 rgb = mix(trackBg, mix(dimSlot, litCol, isLit), segMask);
            rgb += in.accentColor.rgb * boxEdge * 0.26;
            float outA = max(0.82, max(segMask, boxEdge * 0.6)) * in.accentColor.a;
            if (outA < 0.003) discard_fragment();
            return float4(rgb, outA);
        }

        // Shape SDF: rounded rect (Mode 0), crisp 2pt tactical corner-bracket box (Mode 1), or 45° chamfered deck (Mode 2)
        float dShape = d;
        float chamferCut = 0.0;
        if (hudMode >= 1.5) {
            chamferCut = clamp(radius * 0.78, 3.0, min(11.0, min(halfSz.x, halfSz.y) * 0.42));
            dShape = cuiSdChamferBox(lp, halfSz, chamferCut);
        } else if (hudMode >= 0.5) {
            float sharpR = min(2.0, min(halfSz.x, halfSz.y));
            dShape = cuiSdRoundBox(lp, halfSz - sharpR, sharpR);
        }
        float aaS = max(fwidth(dShape), 0.7);
        float fillMask = smoothstep(aaS, -aaS, dShape);

        float shadowBlur = in.params.y;
        float shadowA = 0.0;
        if (shadowBlur > 0.5) {
            float2 sp = lp - float2(0.0, shadowBlur * 0.28);
            float ds = (chamferCut > 0.5) ? cuiSdChamferBox(sp, halfSz, chamferCut) : cuiSdRoundBox(sp, halfSz - radius, radius);
            shadowA = exp(-max(ds, 0.0) / max(shadowBlur * 0.40, 1.0)) * (1.0 - fillMask) * 0.46 * in.fillColor.a;
        }

        // Subtle Star Citizen Z-elevation outer cyan bloom on active/focused HUD cards (BG3D-01)
        float bloomStrength = (hudMode >= 0.5) ? (0.08 + 0.14 * in.params.z + 0.07 * smoothstep(0.84, 1.0, in.extra.z)) : (0.06 * in.params.z);
        float outerGlow = exp(-max(dShape, 0.0) * 0.24) * (1.0 - fillMask) * bloomStrength * in.accentColor.a;

        // Subtle top-to-bottom electrochromic glass sheen inside the card
        float topGrad = smoothstep(halfSz.y, -halfSz.y, lp.y);
        float3 rgb = in.fillColor.rgb * (0.94 + 0.10 * topGrad) + in.accentColor.rgb * (in.params.z * 0.08);
        float bodyA = fillMask * in.fillColor.a;

        // Uniform 1px structural hairline border
        float borderA = 0.0;
        if (in.extra.z > 0.005) {
            float innerEdge = smoothstep(0.95, 0.0, abs(dShape + 0.5));
            borderA = innerEdge * in.extra.z * in.accentColor.a;
        }

        // Crisp ice-cyan top specular catchlight rim (unn-psionic-hud.html inset 0 1px 0 specular)
        if (in.extra.z > 0.08 && halfSz.x > 16.0 && halfSz.y > 10.0) {
            float edgeInset = max(chamferCut + 1.5, radius * 0.65);
            float topRim = smoothstep(1.25, 0.0, abs(lp.y + halfSz.y - 0.85))
                         * smoothstep(halfSz.x - edgeInset + 3.0, halfSz.x - edgeInset - 4.0, abs(lp.x))
                         * fillMask;
            float3 specIce = mix(in.accentColor.rgb, float3(0.73, 0.90, 0.99), 0.55);
            rgb += specIce * topRim * (hudMode >= 0.5 ? 0.34 : 0.16);
        }

        // Mode 1: Luminous L-shaped corner brackets (`exp-bracket-frame` + `PSIONIC_TOKENS.corner`)
        if (hudMode >= 0.5 && hudMode < 1.5 && halfSz.x > 26.0 && halfSz.y > 16.0) {
            float arm = min(10.0, min(halfSz.x, halfSz.y) * 0.42);
            float br = cuiCornerBrackets(lp, halfSz, arm, 1.35) * fillMask;
            float3 brCol = mix(in.accentColor.rgb, float3(0.78, 0.95, 1.0), 0.35);
            rgb = mix(rgb, brCol, br * 0.78);
        }

        // Mode 2: Optional 3px active edge bar (extra.y == 1.0 -> left bar Rocinante/UNN, extra.y == 2.0 -> right bar user slate)
        if (hudMode >= 1.5 && halfSz.y > 12.0) {
            if (in.extra.y > 0.5 && in.extra.y < 1.5) {
                float leftBar = smoothstep(2.6, 0.8, lp.x + halfSz.x) * step(abs(lp.y), halfSz.y - chamferCut - 1.5) * fillMask;
                rgb = mix(rgb, mix(in.accentColor.rgb, float3(0.80, 0.96, 1.0), 0.30), leftBar * 0.92);
            } else if (in.extra.y >= 1.5) {
                float rightBar = smoothstep(2.6, 0.8, halfSz.x - lp.x) * step(abs(lp.y), halfSz.y - chamferCut - 1.5) * fillMask;
                rgb = mix(rgb, mix(in.accentColor.rgb, float3(0.80, 0.96, 1.0), 0.30), rightBar * 0.88);
            }
            // Subtle corner focus ticks on wide decks (composer pill / telemetry bar)
            if (in.extra.z >= 0.88 && halfSz.x > 80.0 && halfSz.y > 18.0) {
                float arm2 = min(9.0, halfSz.y * 0.36);
                float br2 = cuiCornerBrackets(lp, halfSz, arm2, 1.25) * fillMask;
                rgb = mix(rgb, mix(in.accentColor.rgb, float3(0.82, 0.96, 1.0), 0.42), br2 * 0.55);
            }
        }

        // Composite shadow + cyan outer glow behind body, border over body
        float bgA = max(shadowA, outerGlow);
        float3 bgRgb = (outerGlow > shadowA * 0.35) ? (in.accentColor.rgb * (outerGlow / max(bgA, 0.001))) : float3(0.0);
        float outA = bodyA + bgA * (1.0 - bodyA);
        float3 outRgb = (outA > 0.001) ? ((rgb * bodyA + bgRgb * bgA * (1.0 - bodyA)) / outA) : float3(0.0);
        if (borderA > 0.002) {
            float nextA = borderA + outA * (1.0 - borderA);
            outRgb = (in.accentColor.rgb * borderA + outRgb * outA * (1.0 - borderA)) / max(nextA, 0.001);
            outA = nextA;
        }
        if (outA < 0.002) discard_fragment();
        return float4(outRgb, outA);
    }

    // Kind 13: Psionic Entity-Core + Zeron 8-Dash Elastic Working Spinner (BG3D-11 + status.luau)
    if (kind > 12.5 && kind < 13.5) {
        float2 sz = in.rect.zw;
        float uScale = min(sz.x, sz.y) / 24.0;
        float R = 10.0 * uScale;
        float hw = max(0.85, uScale);
        float RUN = 3.9;
        float PERIOD = 4.8;
        float tMod = (u.reducedMotion > 0.5) ? 0.0 : fmod(max(u.time, 0.0), PERIOD);
        float ph = clamp(tMod, 0.0, RUN);
        float amp = smoothstep(0.0, 0.55, ph) * (1.0 - smoothstep(RUN - 0.75, RUN, ph));
        float tau = clamp(ph / RUN, 0.0, 1.0);
        float lead = 720.0 * (0.5 - 0.5 * cos(M_PI_F * tau));
        float speed = sin(M_PI_F * tau);
        float pull = lead - 14.0 * speed;

        float a = 0.0;
        float lit = 0.0;
        float thDeg = atan2(lp.x, -lp.y) * (180.0 / M_PI_F);
        for (int i = 0; i < 8; ++i) {
            float c = 45.0 * float(i);
            float dl = pull - c;
            dl = dl - 360.0 * round(dl / 360.0);
            float sig = (dl < 0.0) ? 26.0 : 40.0;
            float g = amp * exp(-(dl * dl) / (sig * sig));
            float centerDeg = c + ((dl >= 0.0) ? 1.0 : -1.0) * 9.0 * g;
            float ha = 10.95 * (1.0 + 1.3 * g);
            float da = thDeg - centerDeg;
            da = da - 360.0 * round(da / 360.0);
            float dArc;
            if (abs(da) <= ha) {
                dArc = abs(length(lp) - R) - hw;
            } else {
                float eRad = (centerDeg + ((da >= 0.0) ? 1.0 : -1.0) * ha) * (M_PI_F / 180.0);
                dArc = length(lp - float2(sin(eRad), -cos(eRad)) * R) - hw;
            }
            float cov = smoothstep(aa, -aa, dArc);
            a = max(a, cov);
            lit = max(lit, g * cov);
        }

        // Calm glowing Entity AI core dot at center (MI: Dead Reckoning BG3D-11)
        float dCore = length(lp) - 2.35 * uScale;
        float corePulse = (u.reducedMotion > 0.5) ? 0.85 : (0.76 + 0.24 * sin(u.time * 4.2));
        float coreA = smoothstep(aa, -aa, dCore) * 0.92 * corePulse;
        float coreGlow = exp(-max(dCore, 0.0) * 0.65) * 0.34 * corePulse;

        float combinedA = clamp(max(a, coreA) + coreGlow, 0.0, 1.0);
        float outA = combinedA * in.accentColor.a;
        if (outA < 0.003) discard_fragment();
        float liftT = clamp((0.6 * lit / max(a, 0.001)) + coreA * 0.55, 0.0, 1.0);
        float3 rgb = mix(in.accentColor.rgb, float3(0.86, 0.97, 1.0), liftT);
        return float4(rgb, outA);
    }

    // Kind 14: Psionic Circuit-Node Activity Tree Branch Connector (tree_line.luau: trunk=8.5, bend=6, tip=20 + node pip)
    if (kind > 13.5 && kind < 14.5) {
        float2 pLocal = in.ptPos - in.rect.xy;
        float mode = in.extra.x; // 0 = L-bend (last), 1 = T-branch (continuing), 2 = vertical trunk
        float trunkX = 8.5;
        float midY = (in.extra.y > 0.5) ? in.extra.y : 14.0;
        float bend = 6.0;
        float tipX = min(in.rect.z, 20.0);
        float dLine = 1e6;
        float dPip = 1e6;

        if (mode > 1.5) {
            // Pure vertical trunk
            dLine = cuiSdSeg(pLocal, float2(trunkX, 0.0), float2(trunkX, in.rect.w));
        } else {
            // Upper vertical trunk down to bend start
            dLine = min(dLine, cuiSdSeg(pLocal, float2(trunkX, 0.0), float2(trunkX, max(0.0, midY - bend))));
            // Smooth circular quarter-arc bend from (trunkX, midY - bend) to (trunkX + bend, midY)
            float2 arcC = float2(trunkX + bend, midY - bend);
            float2 rel = pLocal - arcC;
            if (rel.x <= 0.0 && rel.y >= 0.0) {
                dLine = min(dLine, abs(length(rel) - bend));
            } else {
                dLine = min(dLine, length(pLocal - float2(trunkX, midY - bend)));
                dLine = min(dLine, length(pLocal - float2(trunkX + bend, midY)));
            }
            // Horizontal tip from (trunkX + bend, midY) to (tipX, midY)
            dLine = min(dLine, cuiSdSeg(pLocal, float2(trunkX + bend, midY), float2(tipX - 1.2, midY)));
            dPip = length(pLocal - float2(tipX - 1.0, midY)) - 1.35;
            if (mode > 0.5) {
                // Continuing lower vertical trunk
                dLine = min(dLine, cuiSdSeg(pLocal, float2(trunkX, max(0.0, midY - bend)), float2(trunkX, in.rect.w)));
            }
        }
        float strokeA = smoothstep(0.95, 0.15, dLine) * in.accentColor.a;
        float pipA = smoothstep(0.75, -0.15, dPip) * min(1.0, in.accentColor.a * 1.9);
        float outA = max(strokeA, pipA);
        if (outA < 0.003) discard_fragment();
        float3 rgb = mix(in.accentColor.rgb, float3(0.76, 0.95, 1.0), pipA * 0.65);
        return float4(rgb, outA);
    }

    // Kind 15: Zeron Crisp Vector UI Icons (1px-1.5px stroke SDF icons, retina-sharp at any scale)
    if (kind > 14.5 && kind < 15.5) {
        float scale = min(halfSz.x, halfSz.y) * 2.0;
        float2 np = lp / max(scale, 1.0); // -0.5 .. +0.5, +Y down
        float iconId = in.extra.x;
        float param = in.extra.y;
        float sw = 0.044;
        float dIcon = 1.0;

        if (iconId < 0.5) {
            // 0: Plus (+)
            dIcon = min(cuiSdSeg(np, float2(-0.26, 0.0), float2(0.26, 0.0)), cuiSdSeg(np, float2(0.0, -0.26), float2(0.0, 0.26))) - sw;
        } else if (iconId < 1.5) {
            // 1: Arrow Up (↑)
            float stem = cuiSdSeg(np, float2(0.0, 0.27), float2(0.0, -0.25));
            float l = cuiSdSeg(np, float2(0.0, -0.27), float2(-0.21, -0.05));
            float r = cuiSdSeg(np, float2(0.0, -0.27), float2(0.21, -0.05));
            dIcon = min(stem, min(l, r)) - 0.052;
        } else if (iconId < 2.5) {
            // 2: Stop Rounded Square (filled)
            dIcon = cuiSdRoundBox(np, float2(0.18, 0.18), 0.08);
        } else if (iconId < 3.5) {
            // 3: Microphone (outline)
            float cap = abs(cuiSdRoundBox(np - float2(0.0, -0.10), float2(0.01, 0.085), 0.105)) - 0.036;
            float2 cp = np - float2(0.0, -0.04);
            float cradle = (cp.y >= 0.0)
                ? (abs(length(cp) - 0.21) - 0.036)
                : (length(float2(abs(cp.x) - 0.21, cp.y - clamp(cp.y, -0.06, 0.0))) - 0.036);
            float stem = cuiSdSeg(np, float2(0.0, 0.17), float2(0.0, 0.30)) - 0.036;
            float foot = cuiSdSeg(np, float2(-0.12, 0.30), float2(0.12, 0.30)) - 0.036;
            dIcon = min(min(cap, cradle), min(stem, foot));
        } else if (iconId < 4.5) {
            // 4: Chevron (rotates by param radians: 0 = right ›, pi/2 = down ⌄)
            float ca = cos(param);
            float sa = sin(param);
            float2 rp = float2(np.x * ca + np.y * sa, -np.x * sa + np.y * ca);
            float c1 = cuiSdSeg(rp, float2(-0.10, -0.22), float2(0.13, 0.0));
            float c2 = cuiSdSeg(rp, float2(0.13, 0.0), float2(-0.10, 0.22));
            dIcon = min(c1, c2) - 0.050;
        } else if (iconId < 5.5) {
            // 5: Terminal (>_)
            float frame = abs(cuiSdRoundBox(np, float2(0.32, 0.25), 0.08)) - 0.036;
            float p1 = cuiSdSeg(np, float2(-0.17, -0.08), float2(-0.05, 0.02)) - 0.036;
            float p2 = cuiSdSeg(np, float2(-0.05, 0.02), float2(-0.17, 0.11)) - 0.036;
            float p3 = cuiSdSeg(np, float2(0.03, 0.11), float2(0.18, 0.11)) - 0.036;
            dIcon = min(frame, min(min(p1, p2), p3));
        } else if (iconId < 6.5) {
            // 6: Document (read)
            float doc = abs(cuiSdRoundBox(np, float2(0.24, 0.31), 0.07)) - 0.036;
            float l1 = cuiSdSeg(np, float2(-0.11, -0.10), float2(0.11, -0.10)) - 0.032;
            float l2 = cuiSdSeg(np, float2(-0.11, 0.02), float2(0.11, 0.02)) - 0.032;
            float l3 = cuiSdSeg(np, float2(-0.11, 0.14), float2(0.04, 0.14)) - 0.032;
            dIcon = min(doc, min(l1, min(l2, l3)));
        } else if (iconId < 7.5) {
            // 7: Pen (edit/diff)
            float body = cuiSdSeg(np, float2(-0.22, 0.22), float2(0.20, -0.20)) - 0.048;
            float base = cuiSdSeg(np, float2(-0.28, 0.28), float2(-0.14, 0.26)) - 0.036;
            float under = cuiSdSeg(np, float2(-0.02, 0.30), float2(0.28, 0.30)) - 0.034;
            dIcon = min(min(body, base), under);
        } else if (iconId < 8.5) {
            // 8: Search magnifying glass
            float circ = abs(length(np - float2(-0.05, -0.05)) - 0.22) - 0.038;
            float handle = cuiSdSeg(np, float2(0.11, 0.11), float2(0.29, 0.29)) - 0.044;
            dIcon = min(circ, handle);
        } else if (iconId < 9.5) {
            // 9: Copy / Check morph (param 0..1)
            float backSq = abs(cuiSdRoundBox(np - float2(-0.10, -0.10), float2(0.16, 0.16), 0.05)) - 0.038;
            float frontSq = abs(cuiSdRoundBox(np - float2(0.10, 0.10), float2(0.16, 0.16), 0.05)) - 0.038;
            float dCopy = min(backSq, frontSq);
            float c1 = cuiSdSeg(np, float2(-0.24, 0.02), float2(-0.06, 0.20)) - 0.052;
            float c2 = cuiSdSeg(np, float2(-0.06, 0.20), float2(0.28, -0.20)) - 0.052;
            float dCheck = min(c1, c2);
            float aCopy = smoothstep(0.035, -0.015, dCopy) * (1.0 - smoothstep(0.0, 0.45, param));
            float aCheck = smoothstep(0.035, -0.015, dCheck) * smoothstep(0.35, 0.85, param);
            float a = max(aCopy, aCheck) * in.accentColor.a;
            if (a < 0.004) discard_fragment();
            return float4(in.accentColor.rgb, a);
        } else if (iconId < 10.5) {
            // 10: Shield (access/permissions)
            float2 q = float2(abs(np.x), np.y);
            float s1 = cuiSdSeg(q, float2(0.0, -0.33), float2(0.28, -0.21)) - 0.038;
            float s2 = cuiSdSeg(q, float2(0.28, -0.21), float2(0.25, 0.06)) - 0.038;
            float s3 = cuiSdSeg(q, float2(0.25, 0.06), float2(0.0, 0.34)) - 0.038;
            float ck1 = cuiSdSeg(np, float2(-0.11, 0.02), float2(-0.02, 0.11)) - 0.036;
            float ck2 = cuiSdSeg(np, float2(-0.02, 0.11), float2(0.13, -0.07)) - 0.036;
            dIcon = min(min(s1, min(s2, s3)), min(ck1, ck2));
        } else if (iconId < 11.5) {
            // 11: Git branch
            float stem = cuiSdSeg(np, float2(-0.16, -0.20), float2(-0.16, 0.20)) - 0.038;
            float d1 = abs(length(np - float2(-0.16, -0.24)) - 0.09) - 0.036;
            float d2 = abs(length(np - float2(-0.16, 0.24)) - 0.09) - 0.036;
            float d3 = abs(length(np - float2(0.18, -0.10)) - 0.09) - 0.036;
            float curve = cuiSdSeg(np, float2(0.18, 0.0), float2(-0.16, 0.18)) - 0.036;
            dIcon = min(min(stem, curve), min(d1, min(d2, d3)));
        } else if (iconId < 12.5) {
            // 12: 4-point Sparkle (model)
            float2 q = abs(np);
            float dStar = (pow(q.x, 0.58) + pow(q.y, 0.58) - 0.58) * 0.26;
            dIcon = dStar;
        } else if (iconId < 13.5) {
            // 13: Context Usage Ring (12x12, r=5.25, 1.5px stroke, track=fillColor, progress=accentColor)
            float rRing = 0.41;
            float thick = 0.115;
            float dRing = abs(length(np) - rRing) - thick * 0.5;
            float ringCov = smoothstep(0.038, -0.018, dRing);
            float trackA = ringCov * in.fillColor.a;
            float frac = clamp(param, 0.0, 1.0);
            float ang = atan2(np.x, -np.y); // 0 at top, clockwise
            if (ang < 0.0) ang += 2.0 * M_PI_F;
            float rel = ang / (2.0 * M_PI_F);
            float arcMask = (frac > 0.005) ? step(rel, frac) : 0.0;
            float arcA = ringCov * arcMask * in.accentColor.a;
            float outA = max(trackA, arcA);
            if (outA < 0.004) discard_fragment();
            float3 rgb = mix(in.fillColor.rgb, in.accentColor.rgb, clamp(arcA / max(outA, 0.001), 0.0, 1.0));
            return float4(rgb, outA);
        } else if (iconId < 14.5) {
            // 14: Arrow Down (↓ Jump to latest)
            float stem = cuiSdSeg(np, float2(0.0, -0.26), float2(0.0, 0.24));
            float l = cuiSdSeg(np, float2(0.0, 0.26), float2(-0.20, 0.06));
            float r = cuiSdSeg(np, float2(0.0, 0.26), float2(0.20, 0.06));
            dIcon = min(stem, min(l, r)) - 0.048;
        } else if (iconId < 15.5) {
            // 15: Info circle (i)
            float circ = abs(length(np) - 0.34) - 0.038;
            float dotTop = length(np - float2(0.0, -0.14)) - 0.042;
            float stem = cuiSdSeg(np, float2(0.0, -0.02), float2(0.0, 0.17)) - 0.038;
            dIcon = min(circ, min(dotTop, stem));
        } else if (iconId < 16.5) {
            // 16: Close (×)
            float c1 = cuiSdSeg(np, float2(-0.21, -0.21), float2(0.21, 0.21));
            float c2 = cuiSdSeg(np, float2(-0.21, 0.21), float2(0.21, -0.21));
            dIcon = min(c1, c2) - 0.046;
        } else if (iconId < 17.5) {
            // 17: Wrap text (CodeBlock wrap toggle)
            float l1 = cuiSdSeg(np, float2(-0.28, -0.20), float2(0.28, -0.20)) - 0.036;
            float l2 = cuiSdSeg(np, float2(-0.28, 0.0), float2(0.20, 0.0)) - 0.036;
            float l3 = cuiSdSeg(np, float2(-0.28, 0.20), float2(0.06, 0.20)) - 0.036;
            float hook = cuiSdSeg(np, float2(0.22, 0.0), float2(0.22, 0.20)) - 0.036;
            dIcon = min(min(l1, l2), min(l3, hook));
        } else if (iconId < 18.5) {
            // 18: Checklist (todo)
            float l1 = cuiSdSeg(np, float2(-0.04, -0.18), float2(0.28, -0.18)) - 0.036;
            float l2 = cuiSdSeg(np, float2(-0.04, 0.02), float2(0.28, 0.02)) - 0.036;
            float l3 = cuiSdSeg(np, float2(-0.04, 0.22), float2(0.28, 0.22)) - 0.036;
            float b1 = cuiSdRoundBox(np - float2(-0.22, -0.18), float2(0.06, 0.06), 0.02);
            float b2 = cuiSdRoundBox(np - float2(-0.22, 0.02), float2(0.06, 0.06), 0.02);
            dIcon = min(min(l1, min(l2, l3)), min(b1, b2));
        } else if (iconId < 19.5) {
            // 19: Panel Left (Sidebar toggle)
            float frame = abs(cuiSdRoundBox(np, float2(0.32, 0.26), 0.08)) - 0.036;
            float rail = cuiSdSeg(np, float2(-0.10, -0.25), float2(-0.10, 0.25)) - 0.034;
            float r1 = cuiSdSeg(np, float2(-0.23, -0.11), float2(-0.17, -0.11)) - 0.028;
            float r2 = cuiSdSeg(np, float2(-0.23, 0.01), float2(-0.17, 0.01)) - 0.028;
            dIcon = min(min(frame, rail), min(r1, r2));
        } else {
            // 20: Folder (Repo/Project group)
            float body = abs(cuiSdRoundBox(np - float2(0.0, 0.05), float2(0.32, 0.21), 0.06)) - 0.036;
            float tab = cuiSdSeg(np, float2(-0.28, -0.17), float2(-0.04, -0.17)) - 0.036;
            float tabStep = cuiSdSeg(np, float2(-0.04, -0.17), float2(0.04, -0.10)) - 0.034;
            dIcon = min(body, min(tab, tabStep));
        }

        float a = smoothstep(0.034, -0.016, dIcon) * in.accentColor.a;
        if (a < 0.004) discard_fragment();
        return float4(in.accentColor.rgb, a);
    }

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
        float trackA = smoothstep(aa, -aa, dRing) * 0.24;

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
        float synth = 0.14 + 0.72 * (h1 * 0.62 + h2 * 0.38) * (0.35 + 0.65 * env);

        float barH;
        if (liveBar >= 0.0) {
            float breath = (0.10 + 0.10 * (h1 * 0.6 + h2 * 0.4) * (0.4 + 0.6 * env)) * clamp(in.extra.x, 0.20, 1.0);
            barH = clamp(max(breath, 0.10 + liveBar * 0.82 * (0.58 + 0.42 * env)), 0.08, 0.92);
        } else {
            float energy = clamp(in.extra.x + u.voiceEnergy, 0.22, 1.0);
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
            float d1 = cuiSdSeg(np, float2(-0.25, 0.02), float2(-0.06, 0.21)) - 0.056;
            float d2 = cuiSdSeg(np, float2(-0.06, 0.21), float2(0.27, -0.19)) - 0.056;
            dIcon = min(d1, d2);
        } else if (in.extra.x < 2.5) {
            float d1 = cuiSdSeg(np, float2(-0.21, -0.21), float2(0.21, 0.21)) - 0.054;
            float d2 = cuiSdSeg(np, float2(-0.21, 0.21), float2(0.21, -0.21)) - 0.054;
            dIcon = min(d1, d2);
        } else {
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

    // Kind 9: Psionic Code Brand Emblem (matches mobile AppIcon: blueprint grid + glowing cyan power-ring & vertical bar)
    if (kind > 8.5 && kind < 9.5) {
        float bodyA = smoothstep(aa, -aa, d);
        if (bodyA < 0.002) discard_fragment();

        float scale = min(halfSz.x, halfSz.y) * 2.0;
        float2 np = lp / max(scale, 1.0); // -0.5 .. +0.5, +Y down

        // Deep dark navy-black background with radial vignette
        float rad = length(np);
        float3 bg = mix(float3(0.014, 0.042, 0.095), float3(0.002, 0.006, 0.016), smoothstep(0.0, 0.68, rad));

        // Subtle cyan blueprint grid (matches mobile AppIcon grid)
        float2 gUv = (np + 0.5) * 6.0;
        float2 gDist = abs(fract(gUv) - 0.5);
        float gLine = 1.0 - smoothstep(0.42, 0.495, max(gDist.x, gDist.y));
        float gFade = 1.0 - smoothstep(0.18, 0.66, rad);
        bg += float3(0.08, 0.34, 0.62) * (1.0 - gLine) * (0.28 + 0.34 * gFade);

        // Open circular arc centered at (0, +0.055), open at top +/- 42 deg with exact rounded endcaps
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

        // Centered vertical bar extending cleanly into the open top gap
        float dBar = cuiSdSeg(np, float2(0.0, -0.310), float2(0.0, 0.015)) - strokeR;
        float dMark = min(dArc, dBar);

        float markCore = smoothstep(0.022, -0.016, dMark);
        float markGlow = exp(-max(dMark, 0.0) * 11.5) * 0.62;
        float markHalo = exp(-max(dMark, 0.0) * 4.5) * 0.24;

        float3 coreCol = float3(0.23, 0.77, 1.00);
        float3 glowCol = float3(0.06, 0.48, 0.96);
        float3 rgb = bg + glowCol * (markGlow + markHalo);
        rgb = mix(rgb, coreCol, markCore);

        // Crisp subtle bezel border around rounded emblem
        float border = smoothstep(1.25, 0.0, abs(d + 0.65));
        rgb += float3(0.22, 0.68, 0.96) * border * 0.42;

        return float4(rgb, bodyA);
    }

    // Kind 10: Onboarding Left-Column Status Indicator (0=EmptyBox, 1=LoadSpinner, 2=GreenCheck, 3=AmberFallback)
    if (kind > 9.5 && kind < 10.5) {
        float scale = min(halfSz.x, halfSz.y) * 2.0;
        float2 np = lp / max(scale, 1.0); // -0.5 .. +0.5
        float state = in.extra.x;
        float anim = clamp(in.extra.y, 0.0, 1.0);

        if (state < 0.5) {
            // Pending: crisp empty rounded checkbox
            float dBox = cuiSdRoundBox(np, float2(0.31, 0.31), 0.10);
            float fillMask = smoothstep(0.025, -0.025, dBox);
            float borderMask = smoothstep(0.048, 0.008, abs(dBox));
            float alpha = max(fillMask * in.fillColor.a, borderMask * 0.78);
            if (alpha < 0.004) discard_fragment();
            float3 rgb = mix(in.fillColor.rgb, in.accentColor.rgb, borderMask * 0.75);
            return float4(rgb, alpha);
        } else if (state < 1.5) {
            // Loading: smooth animated cyan circular spinner arc + faint track
            float rRing = 0.34;
            float thick = 0.088;
            float dRing = abs(length(np) - rRing) - thick * 0.5;
            float trackA = smoothstep(0.030, -0.015, dRing) * 0.22;

            float angle = atan2(np.y, np.x);
            float spin = (u.reducedMotion > 0.5) ? 0.6 : (u.time * 5.2);
            float rel = fract((angle - spin) / (2.0 * M_PI_F));
            float arcTail = smoothstep(0.0, 0.72, rel) * step(rel, 0.74);
            float headCap = smoothstep(0.08, 0.0, length(np - float2(cos(spin + 0.74 * 2.0 * M_PI_F), sin(spin + 0.74 * 2.0 * M_PI_F)) * rRing) - thick * 0.45);
            float arcMask = max(arcTail, headCap);
            float arcA = smoothstep(0.030, -0.015, dRing) * arcMask;
            float glow = exp(-max(dRing, 0.0) * 10.0) * 0.34 * (0.25 + 0.75 * arcMask);
            float alpha = clamp(max(trackA, arcA) + glow, 0.0, 1.0) * in.accentColor.a;
            if (alpha < 0.004) discard_fragment();
            float3 rgb = mix(in.fillColor.rgb, in.accentColor.rgb, clamp(arcA + glow * 1.3, 0.0, 1.0));
            return float4(rgb, alpha);
        } else if (state < 2.5) {
            // Done: emerald-tinted rounded checkbox + razor-sharp glowing green checkmark
            float pop = 0.86 + 0.14 * anim;
            float2 sp = np / max(pop, 0.5);
            float dBox = cuiSdRoundBox(sp, float2(0.32, 0.32), 0.11);
            float boxFill = smoothstep(0.025, -0.025, dBox);
            float boxBorder = smoothstep(0.044, 0.006, abs(dBox));

            float c1 = cuiSdSeg(sp, float2(-0.18, 0.01), float2(-0.04, 0.15)) - 0.058;
            float c2 = cuiSdSeg(sp, float2(-0.04, 0.15), float2(0.20, -0.14)) - 0.058;
            float dCheck = min(c1, c2);
            float checkA = smoothstep(0.028, -0.014, dCheck);
            float checkGlow = exp(-max(dCheck, 0.0) * 13.0) * 0.32 * boxFill;

            float3 bgCol = mix(in.fillColor.rgb, in.accentColor.rgb, 0.18 + 0.52 * boxBorder);
            float3 brightGreen = mix(in.accentColor.rgb, float3(0.76, 1.0, 0.86), 0.30);
            float3 rgb = mix(bgCol, brightGreen, clamp(checkA + checkGlow, 0.0, 1.0));
            float alpha = clamp(max(boxFill * 0.92, max(boxBorder * 0.95, checkA)), 0.0, 1.0) * in.accentColor.a;
            if (alpha < 0.004) discard_fragment();
            return float4(rgb, alpha);
        } else {
            // Amber fallback / contested indicator
            float dBox = cuiSdRoundBox(np, float2(0.32, 0.32), 0.11);
            float boxFill = smoothstep(0.025, -0.025, dBox);
            float boxBorder = smoothstep(0.044, 0.006, abs(dBox));
            float dStem = cuiSdSeg(np, float2(0.0, -0.16), float2(0.0, 0.04)) - 0.048;
            float dDot = length(np - float2(0.0, 0.17)) - 0.050;
            float dMark = min(dStem, dDot);
            float markA = smoothstep(0.026, -0.014, dMark);
            float3 bgCol = mix(in.fillColor.rgb, in.accentColor.rgb, 0.16 + 0.48 * boxBorder);
            float3 rgb = mix(bgCol, in.accentColor.rgb, markA);
            float alpha = clamp(max(boxFill * 0.90, max(boxBorder * 0.92, markA)), 0.0, 1.0) * in.accentColor.a;
            if (alpha < 0.004) discard_fragment();
            return float4(rgb, alpha);
        }
    }

    // Kind 11: Onboarding Subsystem Table Icons (0=Daemon, 1=PQ4A Chip, 2=Zealot Shield, 3=Dragoon Layers, 4=Voice Wave, 5=JARVIS 3D Cube)
    if (kind > 10.5 && kind < 11.5) {
        float scale = min(halfSz.x, halfSz.y) * 2.0;
        float2 np = lp / max(scale, 1.0); // -0.5 .. +0.5
        float iconIdx = in.extra.x;
        float dIcon = 1.0;

        if (iconIdx < 0.5) {
            // 0: Daemon / Terminal (>_)
            float frame = abs(cuiSdRoundBox(np, float2(0.34, 0.28), 0.08)) - 0.032;
            float p1 = cuiSdSeg(np, float2(-0.18, -0.08), float2(-0.06, 0.01)) - 0.032;
            float p2 = cuiSdSeg(np, float2(-0.06, 0.01), float2(-0.18, 0.10)) - 0.032;
            float p3 = cuiSdSeg(np, float2(0.02, 0.10), float2(0.18, 0.10)) - 0.032;
            dIcon = min(frame, min(min(p1, p2), p3));
        } else if (iconIdx < 1.5) {
            // 1: PQ4A Neural Weights Silicon Chip
            float outer = abs(cuiSdRoundBox(np, float2(0.24, 0.24), 0.06)) - 0.030;
            float core = cuiSdRoundBox(np, float2(0.10, 0.10), 0.03);
            float pinV = min(
                cuiSdSeg(float2(abs(np.x), abs(np.y)), float2(0.10, 0.26), float2(0.10, 0.38)) - 0.026,
                cuiSdSeg(float2(abs(np.x), abs(np.y)), float2(0.26, 0.10), float2(0.38, 0.10)) - 0.026
            );
            dIcon = min(min(outer, core), pinV);
        } else if (iconIdx < 2.5) {
            // 2: Zealot Gate Shield + Psionic Diamond Core
            float2 q = float2(abs(np.x), np.y);
            float sTop = cuiSdSeg(q, float2(0.0, -0.35), float2(0.29, -0.22)) - 0.030;
            float sSide = cuiSdSeg(q, float2(0.29, -0.22), float2(0.26, 0.06)) - 0.030;
            float sBot = cuiSdSeg(q, float2(0.26, 0.06), float2(0.0, 0.35)) - 0.030;
            float dDia = (abs(np.x) + abs(np.y + 0.01) - 0.11) * 0.7071;
            dIcon = min(min(sTop, min(sSide, sBot)), dDia);
        } else if (iconIdx < 3.5) {
            // 3: Dragoon Dual Specialists (Stacked Isometric Layers)
            float2 q = float2(abs(np.x), np.y);
            float t1 = cuiSdSeg(q, float2(0.0, -0.27), float2(0.32, -0.11)) - 0.028;
            float t2 = cuiSdSeg(q, float2(0.32, -0.11), float2(0.0, 0.05)) - 0.028;
            float b1 = cuiSdSeg(q, float2(0.30, 0.05), float2(0.0, 0.20)) - 0.028;
            float b2 = cuiSdSeg(q, float2(0.30, 0.18), float2(0.0, 0.33)) - 0.028;
            dIcon = min(min(t1, t2), min(b1, b2));
        } else if (iconIdx < 4.5) {
            // 4: Native Voice & 120 Hz Carrier (5-bar waveform)
            float t = (u.reducedMotion > 0.5) ? 0.0 : u.time;
            float activeAnim = in.extra.y;
            const float xs[5] = { -0.28, -0.14, 0.0, 0.14, 0.28 };
            const float hs[5] = { 0.10, 0.22, 0.33, 0.20, 0.11 };
            for (int bi = 0; bi < 5; ++bi) {
                float anim = activeAnim * 0.07 * sin(t * 7.0 + float(bi) * 1.2);
                float hBar = clamp(hs[bi] + anim, 0.06, 0.36);
                float db = cuiSdSeg(np, float2(xs[bi], -hBar), float2(xs[bi], hBar)) - 0.034;
                dIcon = min(dIcon, db);
            }
        } else {
            // 5: JARVIS 3D Spatial Cube
            float2 q = float2(abs(np.x), np.y);
            float e1 = cuiSdSeg(q, float2(0.0, -0.34), float2(0.30, -0.17)) - 0.028;
            float e2 = cuiSdSeg(q, float2(0.30, -0.17), float2(0.30, 0.17)) - 0.028;
            float e3 = cuiSdSeg(q, float2(0.30, 0.17), float2(0.0, 0.34)) - 0.028;
            float e4 = cuiSdSeg(q, float2(0.0, 0.0), float2(0.30, -0.17)) - 0.026;
            float e5 = cuiSdSeg(np, float2(0.0, 0.0), float2(0.0, 0.34)) - 0.026;
            dIcon = min(min(e1, e2), min(e3, min(e4, e5)));
        }

        float a = smoothstep(0.030, -0.014, dIcon);
        float glow = exp(-max(dIcon, 0.0) * 14.0) * 0.22;
        float outA = clamp(a + glow, 0.0, 1.0) * in.accentColor.a;
        if (outA < 0.004) discard_fragment();
        float3 rgb = mix(in.fillColor.rgb, in.accentColor.rgb, clamp(a + glow * 0.5, 0.0, 1.0));
        return float4(rgb, outA);
    }

    // Kind 7: 4-tile Coalesce component grid glyph (or chevron when extra.x > 0.5)
    if (kind > 6.5 && kind < 7.5) {
        float scale = min(halfSz.x, halfSz.y) * 2.0;
        float2 np = lp / max(scale, 1.0);
        float a = 0.0;
        if (in.extra.x > 0.5) {
            float d1 = cuiSdSeg(np, float2(0.16, -0.32), float2(-0.18, 0.0)) - 0.075;
            float d2 = cuiSdSeg(np, float2(-0.18, 0.0), float2(0.16, 0.32)) - 0.075;
            a = smoothstep(0.04, -0.02, min(d1, d2));
        } else {
            float2 q = abs(np) - float2(0.17, 0.17);
            float dTile = cuiSdRoundBox(q, float2(0.10, 0.10), 0.04);
            a = smoothstep(0.03, -0.015, dTile);
        }
        if (a < 0.004) discard_fragment();
        return float4(in.accentColor.rgb, a * in.accentColor.a);
    }

    // Standard 3D Beveled Slabs (0 = glassCard, 1 = recessedWell, 2 = bevelButton)
    float fillA = smoothstep(aa, -aa, d);
    float borderAmt = (in.extra.z > 0.0 ? in.extra.z : (kind > 1.5 ? 0.42 : 0.24));
    float isActiveOrSemantic = smoothstep(0.42, 0.62, borderAmt + press * 0.65);
    float outerGlow = exp(-max(d, 0.0) * 0.34) * (isActiveOrSemantic * (kind > 1.5 ? (0.08 + 0.12 * press) : 0.055));
    if (fillA < 0.002 && outerGlow < 0.004) discard_fragment();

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

    float border = smoothstep(1.25, 0.0, abs(d + 0.65));
    float topRim = smoothstep(0.0, -halfSz.y, lp.y) * 0.32;
    float accentMix = mix(kind > 1.5 ? 0.14 : 0.08, 0.92, isActiveOrSemantic);
    float3 rimTint = mix(neutralBorder, in.accentColor.rgb, accentMix);
    rgb += mix(rimTint, specNeutral, topRim * 0.45) * border * (borderAmt * 0.78 + 0.34 * press);

    if (kind < 0.5 || kind > 1.5) {
        float topEdge = smoothstep(1.3, 0.0, abs(lp.y + halfSz.y - 0.8)) * smoothstep(halfSz.x, halfSz.x - 10.0, abs(lp.x));
        rgb += specNeutral * topEdge * (kind < 0.5 ? 0.10 : 0.14);
    }

    if (kind < 0.5 && in.extra.z >= 0.48 && halfSz.x > 40.0 && halfSz.y > 24.0) {
        float br = cuiCornerBrackets(lp, halfSz, 11.0, 1.35);
        rgb = mix(rgb, mix(in.accentColor.rgb, specNeutral, 0.30), br * 0.58);
    }

    if (kind < 0.5 && in.extra.z >= 0.54 && halfSz.x > 50.0) {
        float leftBar = smoothstep(2.4, 0.8, lp.x + halfSz.x) * step(abs(lp.y), halfSz.y - 8.0);
        rgb = mix(rgb, mix(in.accentColor.rgb, specNeutral, 0.25), leftBar * 0.85);
    }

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
