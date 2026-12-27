// ============================================================================
// Psionic Code Desktop (Linux) — Coalesce Tier-3 Pure-GPU 3-Pass GLSL 330 Core
// 1:1 port of macos/Shaders/PureGpuDesktopShaders.metal (zero WebKit/Electron)
// ============================================================================

// --- SECTION: COMMON_UNIFORMS ---
layout(std140) uniform Cui3dUniforms {
    vec2 viewportPt;
    float time;
    float reducedMotion;
    float accentR;
    float accentG;
    float accentB;
    float voiceEnergy;
    float groundR;
    float groundG;
    float groundB;
    float themeCode;
    vec4 voiceBars0;
    vec4 voiceBars1;
    vec4 voiceBars2;
    vec4 voiceBars3;
} u;

// --- SECTION: BG_VERT ---
#version 330 core
out vec2 vUv;
void main() {
    vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
    gl_Position = vec4(pos, 0.0, 1.0);
    vUv = pos * 0.5 + 0.5;
}

// --- SECTION: BG_FRAG ---
#version 330 core
in vec2 vUv;
out vec4 fragColor;

layout(std140) uniform Cui3dUniforms {
    vec2 viewportPt;
    float time;
    float reducedMotion;
    float accentR;
    float accentG;
    float accentB;
    float voiceEnergy;
    float groundR;
    float groundG;
    float groundB;
    float themeCode;
    vec4 voiceBars0;
    vec4 voiceBars1;
    vec4 voiceBars2;
    vec4 voiceBars3;
} u;

float cuiHash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

void main() {
    vec2 res = max(u.viewportPt, vec2(1.0));
    vec2 p = (vUv - 0.5) * 2.0;
    float aspect = res.x / res.y;
    p.x *= aspect;

    float t = (u.reducedMotion > 0.5) ? 1.0 : u.time;
    vec3 accent = vec3(u.accentR, u.accentG, u.accentB);
    vec3 baseGround = vec3(u.groundR, u.groundG, u.groundB);
    vec3 deepTone = mix(baseGround, accent * 0.12, 0.15);

    vec3 ro = vec3(0.0, 0.34, 5.35);
    vec3 ta = vec3(0.0, 0.0, 0.0);
    vec3 forward = normalize(ta - ro);
    vec3 right = normalize(cross(forward, vec3(0.0, 1.0, 0.0)));
    vec3 up = cross(right, forward);
    vec3 rd = normalize(p.x * right + p.y * up + 1.92 * forward);

    vec3 col = baseGround;
    float isDarklit = (u.themeCode < 0.5) ? 1.0 : 0.0;
    float glowScale = mix(0.42, 0.18, isDarklit);

    float skyGlow = exp(-pow(max(rd.y + 0.03, 0.0) * 2.4, 2.0));
    float centerGlow = exp(-length(p * vec2(0.65, 1.18)) * 1.48);
    col += mix(deepTone, accent, 0.18) * (skyGlow * 0.075 + centerGlow * 0.062) * glowScale;

    vec2 pxPt = vUv * res;
    vec2 dotCell = fract(pxPt / 26.0) - 0.5;
    float dotDist = length(dotCell * 26.0);
    float dotAlpha = smoothstep(1.15, 0.35, dotDist);
    col += mix(vec3(0.18, 0.19, 0.22), accent, 0.22) * dotAlpha * (0.048 * glowScale + 0.012);

    if (u.reducedMotion < 0.5) {
        float scanY = fract(t * 0.068);
        float scanLine = exp(-abs(vUv.y - scanY) * 95.0);
        col += mix(vec3(0.30, 0.34, 0.40), accent, 0.45) * scanLine * 0.026 * glowScale;
    }

    const float planeY = -1.32;
    if (rd.y < -0.002) {
        float tp = (planeY - ro.y) / rd.y;
        if (tp > 0.0 && tp < 56.0) {
            vec3 gp = ro + rd * tp;
            vec2 gridUv = gp.xz * 0.72;
            gridUv.y += t * 0.14;

            vec2 fw = max(fwidth(gridUv), vec2(0.0005));
            vec2 cell = abs(fract(gridUv - 0.5) - 0.5) / fw;
            float majorLine = 1.0 - min(min(cell.x, cell.y), 1.0);

            vec2 subUv = gridUv * 2.0;
            vec2 subCell = abs(fract(subUv - 0.5) - 0.5) / max(fwidth(subUv), vec2(0.0005));
            float minorLine = (1.0 - min(min(subCell.x, subCell.y), 1.0)) * 0.24;

            float distFade = exp(-tp * 0.105);
            float radial = length(gp.xz - vec2(0.0, -0.8));
            float wave = smoothstep(0.11, 0.0, abs(fract(radial * 0.09 - t * 0.12) - 0.5));
            float pulse = wave * exp(-radial * 0.068);

            vec3 gridBase = mix(vec3(0.09, 0.10, 0.12), accent, 0.20);
            col += gridBase * (majorLine * 0.18 + minorLine * 0.07) * distFade * mix(1.0, 0.45, isDarklit);
            col += mix(accent, vec3(0.84, 0.90, 0.95), 0.30) * majorLine * pulse * 0.20 * distFade * mix(1.0, 0.35, isDarklit);
        }
    }

    float vig = smoothstep(1.95, 0.22, length(vUv - 0.5) * 2.0);
    col *= mix(1.0, 0.54 + 0.46 * vig, 1.0 - isDarklit * 0.6);

    float dither = (cuiHash21(vUv * res + fract(u.time)) - 0.5) / 255.0;
    fragColor = vec4(max(col + dither, vec3(0.0)), 1.0);
}

// --- SECTION: ONBOARDING_BG_FRAG ---
#version 330 core
in vec2 vUv;
out vec4 fragColor;

layout(std140) uniform Cui3dUniforms {
    vec2 viewportPt;
    float time;
    float reducedMotion;
    float accentR;
    float accentG;
    float accentB;
    float voiceEnergy;
    float groundR;
    float groundG;
    float groundB;
    float themeCode;
    vec4 voiceBars0;
    vec4 voiceBars1;
    vec4 voiceBars2;
    vec4 voiceBars3;
} u;

uniform sampler2D uBgTex;

float cuiHash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

void main() {
    vec2 res = max(u.viewportPt, vec2(1.0));
    vec2 screenUv = vec2(vUv.x, 1.0 - vUv.y);

    float vpAspect = res.x / res.y;
    ivec2 texSz = max(textureSize(uBgTex, 0), ivec2(1));
    float imgAspect = float(texSz.x) / float(texSz.y);
    vec2 uv = screenUv - 0.5;
    if (vpAspect > imgAspect) {
        uv.y *= imgAspect / vpAspect;
    } else {
        uv.x *= vpAspect / imgAspect;
    }
    uv += 0.5;

    vec3 img = texture(uBgTex, uv).rgb;
    float t = (u.reducedMotion > 0.5) ? 0.0 : u.time;
    vec3 accent = vec3(u.accentR, u.accentG, u.accentB);

    float breath = 1.0 + 0.04 * sin(t * 1.35);
    vec3 col = img * (0.94 * breath);

    vec2 centered = (screenUv - vec2(0.5, 0.5)) * vec2(1.35, 1.55);
    float centerScrim = exp(-dot(centered, centered) * 1.65) * 0.34;
    col *= (1.0 - centerScrim);

    float edgeDist = length((screenUv - 0.5) * vec2(1.85, 1.95));
    float vig = smoothstep(1.65, 0.45, edgeDist);
    col *= (0.48 + 0.52 * vig);

    if (u.reducedMotion < 0.5) {
        float scanY = fract(t * 0.055);
        float scanLine = exp(-abs(screenUv.y - scanY) * 110.0);
        col += mix(vec3(0.24, 0.32, 0.40), accent, 0.55) * scanLine * 0.022;
    }

    float dither = (cuiHash21(screenUv * res + fract(u.time)) - 0.5) / 255.0;
    fragColor = vec4(max(col + dither, vec3(0.0)), 1.0);
}

// --- SECTION: SLAB_VERT ---
#version 330 core
layout(location = 0) in vec4 aRect;
layout(location = 1) in vec4 aClipRect;
layout(location = 2) in vec4 aFillColor;
layout(location = 3) in vec4 aAccentColor;
layout(location = 4) in vec4 aParams;
layout(location = 5) in vec4 aExtra;

layout(std140) uniform Cui3dUniforms {
    vec2 viewportPt;
    float time;
    float reducedMotion;
    float accentR;
    float accentG;
    float accentB;
    float voiceEnergy;
    float groundR;
    float groundG;
    float groundB;
    float themeCode;
    vec4 voiceBars0;
    vec4 voiceBars1;
    vec4 voiceBars2;
    vec4 voiceBars3;
} u;

out vec2 vPtPos;
flat out vec4 vRect;
flat out vec4 vClipRect;
flat out vec4 vFillColor;
flat out vec4 vAccentColor;
flat out vec4 vParams;
flat out vec4 vExtra;

void main() {
    const vec2 corners[6] = vec2[6](
        vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(0.0, 1.0),
        vec2(1.0, 0.0), vec2(1.0, 1.0), vec2(0.0, 1.0)
    );
    float pad = 8.0;
    vec2 c = corners[gl_VertexID];
    vec2 pt = vec2(
        mix(aRect.x - pad, aRect.x + aRect.z + pad, c.x),
        mix(aRect.y - pad, aRect.y + aRect.w + pad, c.y)
    );
    vec2 vp = max(u.viewportPt, vec2(1.0));
    vec2 ndc = vec2((pt.x / vp.x) * 2.0 - 1.0, 1.0 - (pt.y / vp.y) * 2.0);

    gl_Position = vec4(ndc, 0.0, 1.0);
    vPtPos = pt;
    vRect = aRect;
    vClipRect = aClipRect;
    vFillColor = aFillColor;
    vAccentColor = aAccentColor;
    vParams = aParams;
    vExtra = aExtra;
}

// --- SECTION: SLAB_FRAG ---
#version 330 core
#define PI 3.14159265359

in vec2 vPtPos;
flat in vec4 vRect;
flat in vec4 vClipRect;
flat in vec4 vFillColor;
flat in vec4 vAccentColor;
flat in vec4 vParams;
flat in vec4 vExtra;

out vec4 fragColor;

layout(std140) uniform Cui3dUniforms {
    vec2 viewportPt;
    float time;
    float reducedMotion;
    float accentR;
    float accentG;
    float accentB;
    float voiceEnergy;
    float groundR;
    float groundG;
    float groundB;
    float themeCode;
    vec4 voiceBars0;
    vec4 voiceBars1;
    vec4 voiceBars2;
    vec4 voiceBars3;
} u;

float cuiSdRoundBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float cuiSdChamferBox(vec2 p, vec2 b, float c) {
    vec2 q = abs(p) - b;
    float dBox = max(q.x, q.y);
    float dDiag = (q.x + q.y + c) * 0.70710678;
    return max(dBox, dDiag);
}

float cuiCornerBrackets(vec2 lp, vec2 halfBox, float armLen, float thick) {
    vec2 q = abs(lp);
    float onV = smoothstep(thick, 0.0, abs(q.x - halfBox.x + 0.6)) * step(halfBox.y - armLen, q.y) * step(q.y, halfBox.y + 0.6);
    float onH = smoothstep(thick, 0.0, abs(q.y - halfBox.y + 0.6)) * step(halfBox.x - armLen, q.x) * step(q.x, halfBox.x + 0.6);
    return max(onV, onH);
}

float cuiSdSeg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a;
    vec2 ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
    return length(pa - ba * h);
}

void main() {
    if (vPtPos.x < vClipRect.x || vPtPos.x > vClipRect.z ||
        vPtPos.y < vClipRect.y || vPtPos.y > vClipRect.w) {
        discard;
    }

    vec2 center = vRect.xy + vRect.zw * 0.5;
    vec2 halfSz = max(vRect.zw * 0.5, vec2(0.5));
    vec2 lp = vPtPos - center;
    float radius = min(vParams.x, min(halfSz.x, halfSz.y));
    float bevel = vParams.y;
    float press = vParams.z;
    float kind = vParams.w;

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

    // Kind 6: crisp solid/rounded bar
    if (kind > 5.5 && kind < 6.5) {
        float a = smoothstep(aa, -aa, d) * vFillColor.a;
        if (a < 0.002) discard;
        vec3 c = vFillColor.rgb;
        if (vExtra.z > 0.01) {
            float border = smoothstep(1.2, 0.0, abs(d + 0.5));
            c = mix(c, vAccentColor.rgb, border * vExtra.z);
        }
        fragColor = vec4(c, a);
        return;
    }

    // Kind 3: Animated SDF RingGlyph
    if (kind > 2.5 && kind < 3.5) {
        float rOuter = min(halfSz.x, halfSz.y) - 1.5;
        float thick = max(1.6, rOuter * 0.24);
        float dRing = abs(length(lp) - rOuter) - thick * 0.5;
        float trackA = smoothstep(aa, -aa, dRing) * 0.24;

        float angle = atan(lp.y, lp.x);
        float phase = vExtra.x;
        float progress = vExtra.w;
        float arcA = 0.0;
        if (progress < 0.99) {
            float rel = fract((angle - phase) / (2.0 * PI));
            float arcMask = step(rel, max(progress, 0.14));
            arcA = smoothstep(aa, -aa, dRing) * arcMask;
        } else {
            arcA = smoothstep(aa, -aa, dRing);
        }
        float glow = exp(-max(dRing, 0.0) * 0.55) * 0.26 * (progress < 0.99 ? 1.0 : 0.65);
        float alpha = clamp(max(trackA, arcA) + glow, 0.0, 1.0) * vAccentColor.a;
        if (alpha < 0.003) discard;
        vec3 rgb = mix(vFillColor.rgb, vAccentColor.rgb, clamp(arcA + glow * 1.4, 0.0, 1.0));
        fragColor = vec4(rgb, alpha);
        return;
    }

    // Kind 4: SDF Copy -> Checkmark morph icon
    if (kind > 3.5 && kind < 4.5) {
        float scale = min(halfSz.x, halfSz.y) * 2.0;
        vec2 np = lp / max(scale, 1.0);
        np.y = -np.y;
        float morph = vExtra.x;

        float backSq = abs(cuiSdRoundBox(np - vec2(-0.10, 0.10), vec2(0.18, 0.18), 0.05)) - 0.042;
        float frontSq = abs(cuiSdRoundBox(np - vec2(0.10, -0.10), vec2(0.18, 0.18), 0.05)) - 0.042;
        float dCopy = min(backSq, frontSq);

        float c1 = cuiSdSeg(np, vec2(-0.26, -0.02), vec2(-0.06, -0.22)) - 0.060;
        float c2 = cuiSdSeg(np, vec2(-0.06, -0.22), vec2(0.30, 0.22)) - 0.060;
        float dCheck = min(c1, c2);

        float aCopy = smoothstep(0.04, -0.02, dCopy) * (1.0 - smoothstep(0.0, 0.45, morph));
        float aCheck = smoothstep(0.04, -0.02, dCheck) * smoothstep(0.35, 0.85, morph);
        float a = max(aCopy, aCheck);
        if (a < 0.004) discard;
        vec3 rgb = mix(vFillColor.rgb, vAccentColor.rgb, morph);
        fragColor = vec4(rgb, a * vAccentColor.a);
        return;
    }

    // Kind 5: Live 120 Hz 16-bar Voice Waveform / Telemetry Ribbon
    if (kind > 4.5 && kind < 5.5) {
        float bodyA = smoothstep(aa, -aa, d);
        if (bodyA < 0.002) discard;
        vec2 uv = (vPtPos - vRect.xy) / max(vRect.zw, vec2(1.0));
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
        float env = sin(clamp((idx + 0.5) / barCount, 0.0, 1.0) * PI);
        float synth = 0.14 + 0.72 * (h1 * 0.62 + h2 * 0.38) * (0.35 + 0.65 * env);

        float barH;
        if (liveBar >= 0.0) {
            float breath = (0.10 + 0.10 * (h1 * 0.6 + h2 * 0.4) * (0.4 + 0.6 * env)) * clamp(vExtra.x, 0.20, 1.0);
            barH = clamp(max(breath, 0.10 + liveBar * 0.82 * (0.58 + 0.42 * env)), 0.08, 0.92);
        } else {
            float energy = clamp(vExtra.x + u.voiceEnergy, 0.22, 1.0);
            barH = synth * energy;
        }

        float distY = abs(uv.y - 0.5) * 2.0;
        float inBarX = smoothstep(0.34, 0.22, abs(fbx));
        float inBarY = smoothstep(barH, max(barH - 0.10, 0.0), distY);
        float bar = inBarX * inBarY;
        float barGlow = inBarX * exp(-max(distY - barH, 0.0) * 6.5) * 0.30;
        vec3 brightIce = vec3(0.76, 0.93, 0.98);
        vec3 rgb = vFillColor.rgb;
        float topShadow = smoothstep(-halfSz.y, -halfSz.y + 14.0, lp.y);
        rgb *= (0.80 + 0.20 * topShadow);
        rgb += mix(vAccentColor.rgb, brightIce, clamp(1.0 - distY, 0.0, 1.0) * 0.55) * (bar * 0.92 + barGlow);
        if (vExtra.z > 0.01) {
            float border = smoothstep(1.25, 0.0, abs(d + 0.65));
            rgb += vAccentColor.rgb * border * vExtra.z;
        }
        fragColor = vec4(rgb, bodyA * vFillColor.a);
        return;
    }

    // Kind 8: Analytic SDF Voice & Action Icons
    if (kind > 7.5 && kind < 8.5) {
        float scale = min(halfSz.x, halfSz.y) * 2.0;
        vec2 np = lp / max(scale, 1.0);
        float dIcon = 1.0;
        if (vExtra.x < 0.5) {
            float dCap = cuiSdRoundBox(np - vec2(0.0, -0.105), vec2(0.0, 0.085), 0.108);
            vec2 cp = np - vec2(0.0, -0.055);
            float dCradle;
            if (cp.y >= 0.0) {
                dCradle = abs(length(cp) - 0.205) - 0.034;
            } else {
                float uy = clamp(cp.y, -0.065, 0.0);
                dCradle = length(vec2(abs(cp.x) - 0.205, cp.y - uy)) - 0.034;
            }
            float dStem = cuiSdSeg(np, vec2(0.0, 0.155), vec2(0.0, 0.295)) - 0.034;
            float dFoot = cuiSdSeg(np, vec2(-0.125, 0.295), vec2(0.125, 0.295)) - 0.034;
            dIcon = min(min(dCap, dCradle), min(dStem, dFoot));
        } else if (vExtra.x < 1.5) {
            float d1 = cuiSdSeg(np, vec2(-0.25, 0.02), vec2(-0.06, 0.21)) - 0.056;
            float d2 = cuiSdSeg(np, vec2(-0.06, 0.21), vec2(0.27, -0.19)) - 0.056;
            dIcon = min(d1, d2);
        } else if (vExtra.x < 2.5) {
            float d1 = cuiSdSeg(np, vec2(-0.21, -0.21), vec2(0.21, 0.21)) - 0.054;
            float d2 = cuiSdSeg(np, vec2(-0.21, 0.21), vec2(0.21, -0.21)) - 0.054;
            dIcon = min(d1, d2);
        } else {
            float t = (u.reducedMotion > 0.5) ? 0.0 : u.time;
            float activeAnim = vExtra.y;
            const float xs[5] = float[5](-0.26, -0.13, 0.0, 0.13, 0.26);
            const float hs[5] = float[5](0.09, 0.20, 0.30, 0.18, 0.10);
            for (int bi = 0; bi < 5; ++bi) {
                float anim = activeAnim * 0.06 * sin(t * 6.4 + float(bi) * 1.15);
                float hBar = clamp(hs[bi] + anim, 0.06, 0.35);
                float db = cuiSdSeg(np, vec2(xs[bi], -hBar), vec2(xs[bi], hBar)) - 0.036;
                dIcon = min(dIcon, db);
            }
        }
        float a = smoothstep(0.032, -0.016, dIcon);
        float glow = exp(-max(dIcon, 0.0) * 14.0) * 0.22;
        float outA = clamp(a + glow, 0.0, 1.0) * vAccentColor.a;
        if (outA < 0.004) discard;
        vec3 rgb = mix(vFillColor.rgb, vAccentColor.rgb, clamp(a + glow * 0.6, 0.0, 1.0));
        fragColor = vec4(rgb, outA);
        return;
    }

    // Kind 9: Psionic Code Brand Emblem
    if (kind > 8.5 && kind < 9.5) {
        float bodyA = smoothstep(aa, -aa, d);
        if (bodyA < 0.002) discard;

        float scale = min(halfSz.x, halfSz.y) * 2.0;
        vec2 np = lp / max(scale, 1.0);

        float rad = length(np);
        vec3 bg = mix(vec3(0.014, 0.042, 0.095), vec3(0.002, 0.006, 0.016), smoothstep(0.0, 0.68, rad));

        vec2 gUv = (np + 0.5) * 6.0;
        vec2 gDist = abs(fract(gUv) - 0.5);
        float gLine = 1.0 - smoothstep(0.42, 0.495, max(gDist.x, gDist.y));
        float gFade = 1.0 - smoothstep(0.18, 0.66, rad);
        bg += vec3(0.08, 0.34, 0.62) * (1.0 - gLine) * (0.28 + 0.34 * gFade);

        vec2 ap = np - vec2(0.0, 0.055);
        float arcR = 0.255;
        float strokeR = 0.052;
        float openHalf = 0.74;
        float angFromTop = atan(abs(ap.x), -ap.y);
        float dArc;
        if (angFromTop >= openHalf) {
            dArc = abs(length(ap) - arcR) - strokeR;
        } else {
            vec2 capPt = vec2(sin(openHalf) * arcR, -cos(openHalf) * arcR);
            dArc = length(vec2(abs(ap.x), ap.y) - capPt) - strokeR;
        }

        float dBar = cuiSdSeg(np, vec2(0.0, -0.310), vec2(0.0, 0.015)) - strokeR;
        float dMark = min(dArc, dBar);

        float markCore = smoothstep(0.022, -0.016, dMark);
        float markGlow = exp(-max(dMark, 0.0) * 11.5) * 0.62;
        float markHalo = exp(-max(dMark, 0.0) * 4.5) * 0.24;

        vec3 coreCol = vec3(0.23, 0.77, 1.00);
        vec3 glowCol = vec3(0.06, 0.48, 0.96);
        vec3 rgb = bg + glowCol * (markGlow + markHalo);
        rgb = mix(rgb, coreCol, markCore);

        float border = smoothstep(1.25, 0.0, abs(d + 0.65));
        rgb += vec3(0.22, 0.68, 0.96) * border * 0.42;

        fragColor = vec4(rgb, bodyA);
        return;
    }

    // Kind 10: Onboarding Left-Column Status Indicator
    if (kind > 9.5 && kind < 10.5) {
        float scale = min(halfSz.x, halfSz.y) * 2.0;
        vec2 np = lp / max(scale, 1.0);
        float state = vExtra.x;
        float anim = clamp(vExtra.y, 0.0, 1.0);

        if (state < 0.5) {
            float dBox = cuiSdRoundBox(np, vec2(0.31, 0.31), 0.10);
            float fillMask = smoothstep(0.025, -0.025, dBox);
            float borderMask = smoothstep(0.048, 0.008, abs(dBox));
            float alpha = max(fillMask * vFillColor.a, borderMask * 0.78);
            if (alpha < 0.004) discard;
            vec3 rgb = mix(vFillColor.rgb, vAccentColor.rgb, borderMask * 0.75);
            fragColor = vec4(rgb, alpha);
            return;
        } else if (state < 1.5) {
            float rRing = 0.34;
            float thick = 0.088;
            float dRing = abs(length(np) - rRing) - thick * 0.5;
            float trackA = smoothstep(0.030, -0.015, dRing) * 0.22;

            float angle = atan(np.y, np.x);
            float spin = (u.reducedMotion > 0.5) ? 0.6 : (u.time * 5.2);
            float rel = fract((angle - spin) / (2.0 * PI));
            float arcTail = smoothstep(0.0, 0.72, rel) * step(rel, 0.74);
            float headCap = smoothstep(0.08, 0.0, length(np - vec2(cos(spin + 0.74 * 2.0 * PI), sin(spin + 0.74 * 2.0 * PI)) * rRing) - thick * 0.45);
            float arcMask = max(arcTail, headCap);
            float arcA = smoothstep(0.030, -0.015, dRing) * arcMask;
            float glow = exp(-max(dRing, 0.0) * 10.0) * 0.34 * (0.25 + 0.75 * arcMask);
            float alpha = clamp(max(trackA, arcA) + glow, 0.0, 1.0) * vAccentColor.a;
            if (alpha < 0.004) discard;
            vec3 rgb = mix(vFillColor.rgb, vAccentColor.rgb, clamp(arcA + glow * 1.3, 0.0, 1.0));
            fragColor = vec4(rgb, alpha);
            return;
        } else if (state < 2.5) {
            float pop = 0.86 + 0.14 * anim;
            vec2 sp = np / max(pop, 0.5);
            float dBox = cuiSdRoundBox(sp, vec2(0.32, 0.32), 0.11);
            float boxFill = smoothstep(0.025, -0.025, dBox);
            float boxBorder = smoothstep(0.044, 0.006, abs(dBox));

            float c1 = cuiSdSeg(sp, vec2(-0.18, 0.01), vec2(-0.04, 0.15)) - 0.058;
            float c2 = cuiSdSeg(sp, vec2(-0.04, 0.15), vec2(0.20, -0.14)) - 0.058;
            float dCheck = min(c1, c2);
            float checkA = smoothstep(0.028, -0.014, dCheck);
            float checkGlow = exp(-max(dCheck, 0.0) * 13.0) * 0.32 * boxFill;

            vec3 bgCol = mix(vFillColor.rgb, vAccentColor.rgb, 0.18 + 0.52 * boxBorder);
            vec3 brightGreen = mix(vAccentColor.rgb, vec3(0.76, 1.0, 0.86), 0.30);
            vec3 rgb = mix(bgCol, brightGreen, clamp(checkA + checkGlow, 0.0, 1.0));
            float alpha = clamp(max(boxFill * 0.92, max(boxBorder * 0.95, checkA)), 0.0, 1.0) * vAccentColor.a;
            if (alpha < 0.004) discard;
            fragColor = vec4(rgb, alpha);
            return;
        } else {
            float dBox = cuiSdRoundBox(np, vec2(0.32, 0.32), 0.11);
            float boxFill = smoothstep(0.025, -0.025, dBox);
            float boxBorder = smoothstep(0.044, 0.006, abs(dBox));
            float dStem = cuiSdSeg(np, vec2(0.0, -0.16), vec2(0.0, 0.04)) - 0.048;
            float dDot = length(np - vec2(0.0, 0.17)) - 0.050;
            float dMark = min(dStem, dDot);
            float markA = smoothstep(0.026, -0.014, dMark);
            vec3 bgCol = mix(vFillColor.rgb, vAccentColor.rgb, 0.16 + 0.48 * boxBorder);
            vec3 rgb = mix(bgCol, vAccentColor.rgb, markA);
            float alpha = clamp(max(boxFill * 0.90, max(boxBorder * 0.92, markA)), 0.0, 1.0) * vAccentColor.a;
            if (alpha < 0.004) discard;
            fragColor = vec4(rgb, alpha);
            return;
        }
    }

    // Kind 11: Onboarding Subsystem Table Icons
    if (kind > 10.5 && kind < 11.5) {
        float scale = min(halfSz.x, halfSz.y) * 2.0;
        vec2 np = lp / max(scale, 1.0);
        float iconIdx = vExtra.x;
        float dIcon = 1.0;

        if (iconIdx < 0.5) {
            float frame = abs(cuiSdRoundBox(np, vec2(0.34, 0.28), 0.08)) - 0.032;
            float p1 = cuiSdSeg(np, vec2(-0.18, -0.08), vec2(-0.06, 0.01)) - 0.032;
            float p2 = cuiSdSeg(np, vec2(-0.06, 0.01), vec2(-0.18, 0.10)) - 0.032;
            float p3 = cuiSdSeg(np, vec2(0.02, 0.10), vec2(0.18, 0.10)) - 0.032;
            dIcon = min(frame, min(min(p1, p2), p3));
        } else if (iconIdx < 1.5) {
            float outer = abs(cuiSdRoundBox(np, vec2(0.24, 0.24), 0.06)) - 0.030;
            float core = cuiSdRoundBox(np, vec2(0.10, 0.10), 0.03);
            float pinV = min(
                cuiSdSeg(vec2(abs(np.x), abs(np.y)), vec2(0.10, 0.26), vec2(0.10, 0.38)) - 0.026,
                cuiSdSeg(vec2(abs(np.x), abs(np.y)), vec2(0.26, 0.10), vec2(0.38, 0.10)) - 0.026
            );
            dIcon = min(min(outer, core), pinV);
        } else if (iconIdx < 2.5) {
            vec2 q = vec2(abs(np.x), np.y);
            float sTop = cuiSdSeg(q, vec2(0.0, -0.35), vec2(0.29, -0.22)) - 0.030;
            float sSide = cuiSdSeg(q, vec2(0.29, -0.22), vec2(0.26, 0.06)) - 0.030;
            float sBot = cuiSdSeg(q, vec2(0.26, 0.06), vec2(0.0, 0.35)) - 0.030;
            float dDia = (abs(np.x) + abs(np.y + 0.01) - 0.11) * 0.7071;
            dIcon = min(min(sTop, min(sSide, sBot)), dDia);
        } else if (iconIdx < 3.5) {
            vec2 q = vec2(abs(np.x), np.y);
            float t1 = cuiSdSeg(q, vec2(0.0, -0.27), vec2(0.32, -0.11)) - 0.028;
            float t2 = cuiSdSeg(q, vec2(0.32, -0.11), vec2(0.0, 0.05)) - 0.028;
            float b1 = cuiSdSeg(q, vec2(0.30, 0.05), vec2(0.0, 0.20)) - 0.028;
            float b2 = cuiSdSeg(q, vec2(0.30, 0.18), vec2(0.0, 0.33)) - 0.028;
            dIcon = min(min(t1, t2), min(b1, b2));
        } else if (iconIdx < 4.5) {
            float t = (u.reducedMotion > 0.5) ? 0.0 : u.time;
            float activeAnim = vExtra.y;
            const float xs[5] = float[5](-0.28, -0.14, 0.0, 0.14, 0.28);
            const float hs[5] = float[5](0.10, 0.22, 0.33, 0.20, 0.11);
            for (int bi = 0; bi < 5; ++bi) {
                float anim = activeAnim * 0.07 * sin(t * 7.0 + float(bi) * 1.2);
                float hBar = clamp(hs[bi] + anim, 0.06, 0.36);
                float db = cuiSdSeg(np, vec2(xs[bi], -hBar), vec2(xs[bi], hBar)) - 0.034;
                dIcon = min(dIcon, db);
            }
        } else {
            vec2 q = vec2(abs(np.x), np.y);
            float e1 = cuiSdSeg(q, vec2(0.0, -0.34), vec2(0.30, -0.17)) - 0.028;
            float e2 = cuiSdSeg(q, vec2(0.30, -0.17), vec2(0.30, 0.17)) - 0.028;
            float e3 = cuiSdSeg(q, vec2(0.30, 0.17), vec2(0.0, 0.34)) - 0.028;
            float e4 = cuiSdSeg(q, vec2(0.0, 0.0), vec2(0.30, -0.17)) - 0.026;
            float e5 = cuiSdSeg(np, vec2(0.0, 0.0), vec2(0.0, 0.34)) - 0.026;
            dIcon = min(min(e1, e2), min(e3, min(e4, e5)));
        }

        float a = smoothstep(0.030, -0.014, dIcon);
        float glow = exp(-max(dIcon, 0.0) * 14.0) * 0.22;
        float outA = clamp(a + glow, 0.0, 1.0) * vAccentColor.a;
        if (outA < 0.004) discard;
        vec3 rgb = mix(vFillColor.rgb, vAccentColor.rgb, clamp(a + glow * 0.5, 0.0, 1.0));
        fragColor = vec4(rgb, outA);
        return;
    }

    // Kind 7: 4-tile Coalesce component grid glyph or chevron
    if (kind > 6.5 && kind < 7.5) {
        float scale = min(halfSz.x, halfSz.y) * 2.0;
        vec2 np = lp / max(scale, 1.0);
        float a = 0.0;
        if (vExtra.x > 0.5) {
            float d1 = cuiSdSeg(np, vec2(0.16, -0.32), vec2(-0.18, 0.0)) - 0.075;
            float d2 = cuiSdSeg(np, vec2(-0.18, 0.0), vec2(0.16, 0.32)) - 0.075;
            a = smoothstep(0.04, -0.02, min(d1, d2));
        } else {
            vec2 q = abs(np) - vec2(0.17, 0.17);
            float dTile = cuiSdRoundBox(q, vec2(0.10, 0.10), 0.04);
            a = smoothstep(0.03, -0.015, dTile);
        }
        if (a < 0.004) discard;
        fragColor = vec4(vAccentColor.rgb, a * vAccentColor.a);
        return;
    }

    // Standard 3D Beveled Slabs (0 = glassCard, 1 = recessedWell, 2 = bevelButton)
    float fillA = smoothstep(aa, -aa, d);
    float borderAmt = (vExtra.z > 0.0 ? vExtra.z : (kind > 1.5 ? 0.42 : 0.24));
    float isActiveOrSemantic = smoothstep(0.42, 0.62, borderAmt + press * 0.65);
    float outerGlow = exp(-max(d, 0.0) * 0.34) * (isActiveOrSemantic * (kind > 1.5 ? (0.08 + 0.12 * press) : 0.055));
    if (fillA < 0.002 && outerGlow < 0.004) discard;

    vec2 bevelN = vec2(0.0);
    float edgeDist = clamp(-d / max(radius * 0.55 + 6.0, 6.0), 0.0, 1.0);
    if (edgeDist < 1.0) {
        bevelN = normalize(lp + vec2(0.0, 0.0001)) * (1.0 - edgeDist) * bevel;
    }
    vec3 n = normalize(vec3(bevelN.x * 0.55, -bevelN.y * 0.55, 1.0));
    vec3 keyDir = normalize(vec3(0.20, 0.65, 0.90));
    float ndl = max(dot(n, keyDir), 0.0);
    float spec = pow(max(dot(normalize(keyDir + vec3(0.0, 0.0, 1.0)), n), 0.0), 28.0);

    vec3 specNeutral = vec3(0.84, 0.87, 0.92);
    vec3 neutralBorder = vec3(0.32, 0.34, 0.39);
    vec3 rgb = vFillColor.rgb;
    if (kind < 0.5) {
        float topGrad = smoothstep(halfSz.y, -halfSz.y, lp.y);
        rgb *= (0.86 + 0.22 * ndl + 0.08 * topGrad);
        rgb += specNeutral * spec * 0.12 * bevel;
        float scan = 0.5 + 0.5 * sin(vPtPos.y * 1.5708);
        rgb *= (0.985 + 0.015 * scan);
        rgb += vAccentColor.rgb * press * 0.08;
    } else if (kind < 1.5) {
        float topShadow = smoothstep(-halfSz.y, -halfSz.y + 18.0, lp.y);
        rgb *= (0.76 + 0.24 * topShadow);
        rgb += vAccentColor.rgb * isActiveOrSemantic * 0.025;
    } else {
        rgb *= (0.82 + 0.28 * ndl);
        rgb += vAccentColor.rgb * (0.015 + 0.14 * press + 0.04 * isActiveOrSemantic);
        rgb += specNeutral * spec * 0.16 * (1.0 - 0.35 * press);
    }

    float border = smoothstep(1.25, 0.0, abs(d + 0.65));
    float topRim = smoothstep(0.0, -halfSz.y, lp.y) * 0.32;
    float accentMix = mix(kind > 1.5 ? 0.14 : 0.08, 0.92, isActiveOrSemantic);
    vec3 rimTint = mix(neutralBorder, vAccentColor.rgb, accentMix);
    rgb += mix(rimTint, specNeutral, topRim * 0.45) * border * (borderAmt * 0.78 + 0.34 * press);

    if (kind < 0.5 || kind > 1.5) {
        float topEdge = smoothstep(1.3, 0.0, abs(lp.y + halfSz.y - 0.8)) * smoothstep(halfSz.x, halfSz.x - 10.0, abs(lp.x));
        rgb += specNeutral * topEdge * (kind < 0.5 ? 0.10 : 0.14);
    }

    if (kind < 0.5 && vExtra.z >= 0.48 && halfSz.x > 40.0 && halfSz.y > 24.0) {
        float br = cuiCornerBrackets(lp, halfSz, 11.0, 1.35);
        rgb = mix(rgb, mix(vAccentColor.rgb, specNeutral, 0.30), br * 0.58);
    }

    if (kind < 0.5 && vExtra.z >= 0.54 && halfSz.x > 50.0) {
        float leftBar = smoothstep(2.4, 0.8, lp.x + halfSz.x) * step(abs(lp.y), halfSz.y - 8.0);
        rgb = mix(rgb, mix(vAccentColor.rgb, specNeutral, 0.25), leftBar * 0.85);
    }

    float sweepPos = vExtra.y;
    if (sweepPos > 0.01 && sweepPos < 0.99) {
        float sx = ((vPtPos.x - vRect.x) / max(vRect.z, 1.0)) - mix(-0.35, 1.35, sweepPos);
        float sweep = exp(-sx * sx * 22.0);
        rgb += mix(vAccentColor.rgb, vec3(0.90, 0.96, 1.0), 0.45) * sweep * 0.28;
    }

    float outA = clamp(fillA * vFillColor.a + outerGlow * (1.0 - fillA), 0.0, 1.0);
    vec3 outRgb = mix(vAccentColor.rgb * 0.85, rgb, fillA);
    fragColor = vec4(outRgb, outA);
}

// --- SECTION: GLYPH_VERT ---
#version 330 core
layout(location = 0) in vec4 aDstRect;
layout(location = 1) in vec4 aUvRect;
layout(location = 2) in vec4 aColor;
layout(location = 3) in vec4 aClipRect;

layout(std140) uniform Cui3dUniforms {
    vec2 viewportPt;
    float time;
    float reducedMotion;
    float accentR;
    float accentG;
    float accentB;
    float voiceEnergy;
    float groundR;
    float groundG;
    float groundB;
    float themeCode;
    vec4 voiceBars0;
    vec4 voiceBars1;
    vec4 voiceBars2;
    vec4 voiceBars3;
} u;

out vec2 vPtPos;
out vec2 vUv;
flat out vec4 vColor;
flat out vec4 vClipRect;

void main() {
    const vec2 corners[6] = vec2[6](
        vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(0.0, 1.0),
        vec2(1.0, 0.0), vec2(1.0, 1.0), vec2(0.0, 1.0)
    );
    vec2 c = corners[gl_VertexID];
    vec2 pt = aDstRect.xy + c * aDstRect.zw;
    vec2 vp = max(u.viewportPt, vec2(1.0));
    vec2 ndc = vec2((pt.x / vp.x) * 2.0 - 1.0, 1.0 - (pt.y / vp.y) * 2.0);

    gl_Position = vec4(ndc, 0.0, 1.0);
    vPtPos = pt;
    vUv = mix(aUvRect.xy, aUvRect.zw, c);
    vColor = aColor;
    vClipRect = aClipRect;
}

// --- SECTION: GLYPH_FRAG ---
#version 330 core
in vec2 vPtPos;
in vec2 vUv;
flat in vec4 vColor;
flat in vec4 vClipRect;

out vec4 fragColor;

uniform sampler2D uAtlasTex;

void main() {
    if (vPtPos.x < vClipRect.x || vPtPos.x > vClipRect.z ||
        vPtPos.y < vClipRect.y || vPtPos.y > vClipRect.w) {
        discard;
    }
    float cov = texture(uAtlasTex, vUv).r;
    float alpha = cov * vColor.a;
    if (alpha < 0.01) discard;
    fragColor = vec4(vColor.rgb, alpha);
}
