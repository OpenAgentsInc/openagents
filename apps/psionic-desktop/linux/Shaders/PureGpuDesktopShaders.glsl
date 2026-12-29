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
    float pad = max(8.0, aParams.y * 1.5);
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

float cuiErfPoly(float x) {
    float ax = abs(x);
    float t = 1.0 / (1.0 + 0.3275911 * ax);
    float poly = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
    float mag = clamp(1.0 - poly * exp(-(ax * ax)), 0.0, 1.0);
    return (x < 0.0) ? -mag : mag;
}

float cuiShadowRoundedBox(vec2 p, vec2 halfSize, float r, float sigma, bool sharp) {
    vec2 hs = max(halfSize, vec2(0.0));
    float s = max(sigma, 0.0001);
    float inv = 0.70710678 / s;
    vec2 ap = abs(p);
    float ix = 0.5 * (cuiErfPoly((ap.x + hs.x) * inv) - cuiErfPoly((ap.x - hs.x) * inv));
    float iy = 0.5 * (cuiErfPoly((ap.y + hs.y) * inv) - cuiErfPoly((ap.y - hs.y) * inv));
    float sep = clamp(ix * iy, 0.0, 1.0);
    float rad = clamp(r, 0.0, min(hs.x, hs.y));
    if (sharp || rad <= 0.01) return sep;
    float dBox = cuiSdRoundBox(p, hs - rad, rad);
    float edgeMask = 0.5 * (1.0 - cuiErfPoly(dBox * inv));
    float tx = smoothstep(hs.x - rad - s, hs.x - rad + s, ap.x);
    float ty = smoothstep(hs.y - rad - s, hs.y - rad + s, ap.y);
    return mix(sep, edgeMask, tx * ty);
}

vec2 cuiSpinnerDash(vec2 lp, float lpLen, float thDeg, float rRing, float hw, float aa, float pull, float amp, float cDeg) {
    float dlRaw = pull - cDeg;
    float dl = dlRaw - 360.0 * floor(dlRaw / 360.0 + 0.5);
    float sig = (dl < 0.0) ? 26.0 : 40.0;
    float g = amp * exp(-(dl * dl) / (sig * sig));
    float sgnDl = (dl >= 0.0) ? 1.0 : -1.0;
    float centerDeg = cDeg + sgnDl * 9.0 * g;
    float ha = 10.95 * (1.0 + 1.3 * g);
    float daRaw = thDeg - centerDeg;
    float da = daRaw - 360.0 * floor(daRaw / 360.0 + 0.5);
    float dArc;
    if (abs(da) <= ha) {
        dArc = abs(lpLen - rRing) - hw;
    } else {
        float sgnDa = (da >= 0.0) ? 1.0 : -1.0;
        float eRad = (centerDeg + sgnDa * ha) * (PI / 180.0);
        vec2 endPt = vec2(sin(eRad) * rRing, -cos(eRad) * rRing);
        dArc = length(lp - endPt) - hw;
    }
    float cov = 1.0 - smoothstep(-aa, aa, dArc);
    return vec2(cov, g * cov);
}

float cuiIconSdf0To10(vec2 np, float iconId, float param) {
    float sw = 0.044;
    if (iconId < 0.5) {
        return min(cuiSdSeg(np, vec2(-0.26, 0.0), vec2(0.26, 0.0)), cuiSdSeg(np, vec2(0.0, -0.26), vec2(0.0, 0.26))) - sw;
    }
    if (iconId < 1.5) {
        float stem = cuiSdSeg(np, vec2(0.0, 0.27), vec2(0.0, -0.25));
        float lh = cuiSdSeg(np, vec2(0.0, -0.27), vec2(-0.21, -0.05));
        float rh = cuiSdSeg(np, vec2(0.0, -0.27), vec2(0.21, -0.05));
        return min(stem, min(lh, rh)) - 0.052;
    }
    if (iconId < 2.5) {
        return cuiSdRoundBox(np, vec2(0.18, 0.18), 0.08);
    }
    if (iconId < 3.5) {
        float cap = abs(cuiSdRoundBox(np - vec2(0.0, -0.10), vec2(0.01, 0.085), 0.105)) - 0.036;
        vec2 cp = np - vec2(0.0, -0.04);
        float cradle = (cp.y >= 0.0)
            ? (abs(length(cp) - 0.21) - 0.036)
            : (length(vec2(abs(cp.x) - 0.21, cp.y - clamp(cp.y, -0.06, 0.0))) - 0.036);
        float stem = cuiSdSeg(np, vec2(0.0, 0.17), vec2(0.0, 0.30)) - 0.036;
        float foot = cuiSdSeg(np, vec2(-0.12, 0.30), vec2(0.12, 0.30)) - 0.036;
        return min(min(cap, cradle), min(stem, foot));
    }
    if (iconId < 4.5) {
        float ca = cos(param);
        float sa = sin(param);
        vec2 rp = vec2(np.x * ca + np.y * sa, -np.x * sa + np.y * ca);
        return min(cuiSdSeg(rp, vec2(-0.10, -0.22), vec2(0.13, 0.0)), cuiSdSeg(rp, vec2(0.13, 0.0), vec2(-0.10, 0.22))) - 0.050;
    }
    if (iconId < 5.5) {
        float frame = abs(cuiSdRoundBox(np, vec2(0.32, 0.25), 0.08)) - 0.036;
        float p1 = cuiSdSeg(np, vec2(-0.17, -0.08), vec2(-0.05, 0.02)) - 0.036;
        float p2 = cuiSdSeg(np, vec2(-0.05, 0.02), vec2(-0.17, 0.11)) - 0.036;
        float p3 = cuiSdSeg(np, vec2(0.03, 0.11), vec2(0.18, 0.11)) - 0.036;
        return min(frame, min(min(p1, p2), p3));
    }
    if (iconId < 6.5) {
        float doc = abs(cuiSdRoundBox(np, vec2(0.24, 0.31), 0.07)) - 0.036;
        float l1 = cuiSdSeg(np, vec2(-0.11, -0.10), vec2(0.11, -0.10)) - 0.032;
        float l2 = cuiSdSeg(np, vec2(-0.11, 0.02), vec2(0.11, 0.02)) - 0.032;
        float l3 = cuiSdSeg(np, vec2(-0.11, 0.14), vec2(0.04, 0.14)) - 0.032;
        return min(doc, min(l1, min(l2, l3)));
    }
    if (iconId < 7.5) {
        float body = cuiSdSeg(np, vec2(-0.22, 0.22), vec2(0.20, -0.20)) - 0.048;
        float base = cuiSdSeg(np, vec2(-0.28, 0.28), vec2(-0.14, 0.26)) - 0.036;
        float under = cuiSdSeg(np, vec2(-0.02, 0.30), vec2(0.28, 0.30)) - 0.034;
        return min(min(body, base), under);
    }
    if (iconId < 8.5) {
        float circ = abs(length(np - vec2(-0.05, -0.05)) - 0.22) - 0.038;
        float handle = cuiSdSeg(np, vec2(0.11, 0.11), vec2(0.29, 0.29)) - 0.044;
        return min(circ, handle);
    }
    vec2 q = vec2(abs(np.x), np.y);
    float s1 = cuiSdSeg(q, vec2(0.0, -0.33), vec2(0.28, -0.21)) - 0.038;
    float s2 = cuiSdSeg(q, vec2(0.28, -0.21), vec2(0.25, 0.06)) - 0.038;
    float s3 = cuiSdSeg(q, vec2(0.25, 0.06), vec2(0.0, 0.34)) - 0.038;
    float ck1 = cuiSdSeg(np, vec2(-0.11, 0.02), vec2(-0.02, 0.11)) - 0.036;
    float ck2 = cuiSdSeg(np, vec2(-0.02, 0.11), vec2(0.13, -0.07)) - 0.036;
    return min(min(s1, min(s2, s3)), min(ck1, ck2));
}

float cuiIconSdf11To20(vec2 np, float iconId) {
    if (iconId < 11.5) {
        float stem = cuiSdSeg(np, vec2(-0.16, -0.20), vec2(-0.16, 0.20)) - 0.038;
        float d1 = abs(length(np - vec2(-0.16, -0.24)) - 0.09) - 0.036;
        float d2 = abs(length(np - vec2(-0.16, 0.24)) - 0.09) - 0.036;
        float d3 = abs(length(np - vec2(0.18, -0.10)) - 0.09) - 0.036;
        float curve = cuiSdSeg(np, vec2(0.18, 0.0), vec2(-0.16, 0.18)) - 0.036;
        return min(min(stem, curve), min(d1, min(d2, d3)));
    }
    if (iconId < 12.5) {
        float qx = max(abs(np.x), 0.0001);
        float qy = max(abs(np.y), 0.0001);
        return (pow(qx, 0.58) + pow(qy, 0.58) - 0.58) * 0.26;
    }
    if (iconId < 14.5) {
        float stem = cuiSdSeg(np, vec2(0.0, -0.26), vec2(0.0, 0.24));
        float lh = cuiSdSeg(np, vec2(0.0, 0.26), vec2(-0.20, 0.06));
        float rh = cuiSdSeg(np, vec2(0.0, 0.26), vec2(0.20, 0.06));
        return min(stem, min(lh, rh)) - 0.048;
    }
    if (iconId < 15.5) {
        float circ = abs(length(np) - 0.34) - 0.038;
        float dotTop = length(np - vec2(0.0, -0.14)) - 0.042;
        float stem = cuiSdSeg(np, vec2(0.0, -0.02), vec2(0.0, 0.17)) - 0.038;
        return min(circ, min(dotTop, stem));
    }
    if (iconId < 16.5) {
        return min(cuiSdSeg(np, vec2(-0.21, -0.21), vec2(0.21, 0.21)), cuiSdSeg(np, vec2(-0.21, 0.21), vec2(0.21, -0.21))) - 0.046;
    }
    if (iconId < 17.5) {
        float l1 = cuiSdSeg(np, vec2(-0.28, -0.20), vec2(0.28, -0.20)) - 0.036;
        float l2 = cuiSdSeg(np, vec2(-0.28, 0.0), vec2(0.20, 0.0)) - 0.036;
        float l3 = cuiSdSeg(np, vec2(-0.28, 0.20), vec2(0.06, 0.20)) - 0.036;
        float hook = cuiSdSeg(np, vec2(0.22, 0.0), vec2(0.22, 0.20)) - 0.036;
        return min(min(l1, l2), min(l3, hook));
    }
    if (iconId < 18.5) {
        float l1 = cuiSdSeg(np, vec2(-0.04, -0.18), vec2(0.28, -0.18)) - 0.036;
        float l2 = cuiSdSeg(np, vec2(-0.04, 0.02), vec2(0.28, 0.02)) - 0.036;
        float l3 = cuiSdSeg(np, vec2(-0.04, 0.22), vec2(0.28, 0.22)) - 0.036;
        float b1 = cuiSdRoundBox(np - vec2(-0.22, -0.18), vec2(0.06, 0.06), 0.02);
        float b2 = cuiSdRoundBox(np - vec2(-0.22, 0.02), vec2(0.06, 0.06), 0.02);
        return min(min(l1, min(l2, l3)), min(b1, b2));
    }
    if (iconId < 19.5) {
        float frame = abs(cuiSdRoundBox(np, vec2(0.32, 0.26), 0.08)) - 0.036;
        float rail = cuiSdSeg(np, vec2(-0.10, -0.25), vec2(-0.10, 0.25)) - 0.034;
        float r1 = cuiSdSeg(np, vec2(-0.23, -0.11), vec2(-0.17, -0.11)) - 0.028;
        float r2 = cuiSdSeg(np, vec2(-0.23, 0.01), vec2(-0.17, 0.01)) - 0.028;
        return min(min(frame, rail), min(r1, r2));
    }
    if (iconId < 20.5) {
        float body = abs(cuiSdRoundBox(np - vec2(0.0, 0.06), vec2(0.32, 0.21), 0.05)) - 0.036;
        float tLeft = cuiSdSeg(np, vec2(-0.32, -0.13), vec2(-0.32, -0.24)) - 0.036;
        float tTop = cuiSdSeg(np, vec2(-0.32, -0.24), vec2(-0.07, -0.24)) - 0.036;
        float tDiag = cuiSdSeg(np, vec2(-0.07, -0.24), vec2(0.02, -0.15)) - 0.036;
        return min(body, min(tLeft, min(tTop, tDiag)));
    }
    if (iconId < 21.5) {
        return min(cuiSdSeg(np, vec2(-0.27, 0.02), vec2(-0.07, 0.22)), cuiSdSeg(np, vec2(-0.07, 0.22), vec2(0.29, -0.20))) - 0.044;
    }
    if (iconId < 22.5) {
        float o = abs(length(np) - 0.23) - 0.036;
        float inn = abs(length(np) - 0.09) - 0.036;
        vec2 q = abs(np);
        float t1 = cuiSdSeg(q, vec2(0.23, 0.0), vec2(0.32, 0.0)) - 0.036;
        float t2 = cuiSdSeg(q, vec2(0.0, 0.23), vec2(0.0, 0.32)) - 0.036;
        float t3 = cuiSdSeg(q, vec2(0.16, 0.16), vec2(0.23, 0.23)) - 0.036;
        return min(min(o, inn), min(t1, min(t2, t3)));
    }
    if (iconId < 23.5) {
        float b1 = abs(cuiSdRoundBox(np - vec2(-0.16, -0.16), vec2(0.11, 0.11), 0.03)) - 0.032;
        float b2 = abs(cuiSdRoundBox(np - vec2(0.16, 0.16), vec2(0.11, 0.11), 0.03)) - 0.032;
        float b3 = abs(cuiSdRoundBox(np - vec2(-0.16, 0.16), vec2(0.11, 0.11), 0.03)) - 0.032;
        float b4 = cuiSdRoundBox(np - vec2(0.16, -0.16), vec2(0.10, 0.10), 0.03);
        return min(min(b1, b2), min(b3, b4));
    }
    if (iconId < 24.5) {
        return min(cuiSdSeg(np, vec2(-0.22, -0.09), vec2(0.0, 0.13)), cuiSdSeg(np, vec2(0.0, 0.13), vec2(0.22, -0.09))) - 0.044;
    }
    float b1 = abs(cuiSdRoundBox(np - vec2(-0.09, -0.09), vec2(0.17, 0.17), 0.04)) - 0.034;
    float b2 = abs(cuiSdRoundBox(np - vec2(0.09, 0.09), vec2(0.17, 0.17), 0.04)) - 0.034;
    return min(b1, b2);
}

vec4 cuiOver(vec4 dst, vec3 srcRgb, float srcA) {
    float sa = clamp(srcA, 0.0, 1.0);
    if (sa <= 0.0005) return dst;
    float inv = 1.0 - sa;
    return vec4(srcRgb * sa + dst.rgb * inv, clamp(sa + dst.a * inv, 0.0, 1.0));
}

float cuiHash2(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float cuiGlyph5x7(float gid, float gx, float gy) {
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

    // Kind 12: Zeron v0.3.39 Pure-GPU Psionic Surface & Widget Shaders (1:1 parity with Coax hud_slab.coax)
    if (kind > 11.5 && kind < 12.5) {
        vec3 inkCol = vec3(0.95, 0.95, 0.96);
        if (vExtra.w >= 0.5 && vExtra.w < 2.5) {
            float uvY = clamp((vPtPos.y - vRect.y) / max(vRect.w, 1.0), 0.0, 1.0);
            float grad = (vExtra.w > 1.5) ? uvY : (1.0 - uvY);
            float a = (1.0 - smoothstep(-aa, aa, d)) * vFillColor.a * (grad * grad);
            if (a < 0.002) discard;
            fragColor = vec4(vFillColor.rgb, a);
            return;
        }
        float hudMode = vExtra.x;
        float aaS = max(fwidth(d), 0.65);

        // Mode 8: Zeron Avatar WAVES
        if (hudMode >= 7.5) {
            float rAv = min(halfSz.x, halfSz.y);
            float cov = 1.0 - smoothstep(-0.65, 0.65, length(lp) - rAv);
            if (cov <= 0.002) discard;
            float seed = vExtra.y;
            float ang = seed * 1.7 + 0.6;
            float ca = cos(ang), sa = sin(ang);
            vec2 uv = vec2(lp.x * ca - lp.y * sa, lp.x * sa + lp.y * ca) / max(rAv, 1.0);
            float k = 2.2 + fract(seed * 0.37) * 2.4;
            float w1 = 0.5 + 0.5 * sin(uv.x * k + sin(uv.y * 1.9 + seed) * 1.4);
            float w2 = 0.5 + 0.5 * sin(uv.y * (k * 0.85) - cos(uv.x * 2.1 - seed) * 1.2);
            vec3 cC = mix(vFillColor.rgb, vec3(1.0), 0.38);
            vec3 rgb = mix(vFillColor.rgb, vAccentColor.rgb, smoothstep(0.15, 0.85, w1));
            rgb = mix(rgb, cC, 0.62 * smoothstep(0.30, 0.95, w2));
            fragColor = vec4(rgb, cov * max(vFillColor.a, vAccentColor.a));
            return;
        }
        // Mode 7: Zeron Kbd Keycap
        if (hudMode >= 6.5) {
            float fillCov = 1.0 - smoothstep(-aaS, aaS, d);
            float lipD = cuiSdRoundBox(vec2(lp.x, lp.y - 1.0), max(halfSz - radius, vec2(0.0)), radius);
            float lipCov = (1.0 - smoothstep(-aaS, aaS, lipD)) * (1.0 - fillCov);
            vec4 outP = vec4(vec3(0.0), lipCov * 0.45 * vFillColor.a);
            outP = cuiOver(outP, vFillColor.rgb, fillCov * vFillColor.a);
            float bp = clamp(vExtra.z, 0.0, 1.0);
            if (bp > 0.005) {
                float inCov = 1.0 - smoothstep(-aaS, aaS, d + 1.0);
                outP = cuiOver(outP, vAccentColor.rgb, clamp(fillCov - inCov, 0.0, 1.0) * bp * vAccentColor.a);
            }
            if (outP.a < 0.002) discard;
            fragColor = vec4(outP.rgb / max(outP.a, 0.001), outP.a);
            return;
        }
        // Mode 6: Zeron EffortSlider 12fps 5x7 Glyph-Field
        if (hudMode >= 5.5) {
            float mask = 1.0 - smoothstep(-aaS, aaS, d);
            if (mask <= 0.002) discard;
            vec4 outP = vec4(vAccentColor.rgb * (mask * 0.16 * vAccentColor.a), mask * 0.16 * vAccentColor.a);
            float lx = vPtPos.x - vRect.x;
            float ly = vPtPos.y - vRect.y;
            float uX = clamp(lx / max(vRect.z, 1.0), 0.0, 1.0);
            float cx = floor(lx / 6.0), cy = floor(ly / 8.0);
            float gx = floor(lx - cx * 6.0), gy = floor(ly - cy * 8.0);
            float tRaw = (u.reducedMotion >= 0.5) ? 0.5 : max(u.time, 0.0);
            float t12 = floor(tRaw * 12.0) * 0.13;
            float nVal = cuiHash2(vec2(cx + floor(t12 * 3.0), cy * 7.0 + floor(t12)));
            float dens = mix(0.06, clamp(vExtra.y, 0.18, 0.96), pow(max(uX, 0.001), 1.35));
            if (nVal < dens) {
                float gid = clamp(floor((nVal / max(dens, 0.01)) * 9.0) + 1.0, 1.0, 9.0);
                if (cuiGlyph5x7(gid, gx, gy) > 0.5) {
                    outP = cuiOver(outP, vAccentColor.rgb, mask * (0.40 + 0.52 * uX) * vAccentColor.a);
                }
            }
            float inCov = 1.0 - smoothstep(-aaS, aaS, d + 1.0);
            outP = cuiOver(outP, vAccentColor.rgb, clamp(mask - inCov, 0.0, 1.0) * 0.36 * vAccentColor.a);
            if (outP.a < 0.002) discard;
            fragColor = vec4(outP.rgb / max(outP.a, 0.001), outP.a);
            return;
        }
        // Mode 5: Zeron AgentLoader 5x3 Squircle-Flip Grid
        if (hudMode >= 4.5) {
            float cols = 5.0, rows = 3.0;
            float uX = clamp((vPtPos.x - vRect.x) / max(vRect.z, 1.0), 0.0, 1.0) * cols;
            float vY = clamp((vPtPos.y - vRect.y) / max(vRect.w, 1.0), 0.0, 1.0) * rows;
            float ci = clamp(floor(uX), 0.0, cols - 1.0);
            float ri = clamp(floor(vY), 0.0, rows - 1.0);
            float on = 0.0;
            if (ri < 0.5) on = (abs(ci - 3.0) < 0.5) ? 0.0 : 1.0;
            else if (ri < 1.5) on = (abs(ci - 2.0) < 0.5) ? 0.0 : 1.0;
            else on = (abs(ci - 1.0) < 0.5) ? 0.0 : 1.0;
            if (on < 0.5) discard;
            float t = (u.reducedMotion >= 0.5) ? 0.45 : max(u.time, 0.0);
            float ph = fract(t / 1.05 + (ri + ci) / (cols + rows));
            float ang = (ph < 0.09) ? ((ph / 0.09) * PI) : ((ph < 0.55) ? (PI + ((ph - 0.09) / 0.46) * PI) : 0.0);
            float cs = cos(ang);
            float hw = max(0.08, 0.42 * abs(cs));
            float qx = abs((uX - ci) - 0.5) / hw;
            float qy = abs((vY - ri) - 0.5) / 0.40;
            float sq = pow(max(qx, 0.0001), 4.0) + pow(max(qy, 0.0001), 4.0);
            float cov = 1.0 - smoothstep(0.72, 1.15, sq);
            float faceA = (cs >= 0.0) ? 0.88 : 0.28;
            float outA = cov * faceA * vAccentColor.a;
            if (outA < 0.002) discard;
            fragColor = vec4(vAccentColor.rgb, outA);
            return;
        }
        // Mode 4: Zeron Switch (pill track + thumb)
        if (hudMode >= 3.5) {
            float onT = clamp(vExtra.y, 0.0, 1.0);
            float pillR = min(halfSz.x, halfSz.y);
            float dPill = cuiSdRoundBox(lp, max(halfSz - pillR, vec2(0.0)), pillR);
            float aaP = max(fwidth(dPill), 0.65);
            float trCov = 1.0 - smoothstep(-aaP, aaP, dPill);
            vec3 trCol = mix(vFillColor.rgb, vAccentColor.rgb, onT);
            float trA = mix(vFillColor.a, vAccentColor.a, onT);
            vec4 outP = vec4(trCol * (trCov * trA), trCov * trA);
            if (onT < 0.98) {
                float inCov = 1.0 - smoothstep(-aaP, aaP, dPill + 1.0);
                outP = cuiOver(outP, inkCol, clamp(trCov - inCov, 0.0, 1.0) * 0.14 * (1.0 - onT));
            }
            float knobR = max(pillR - 3.0, 2.0);
            float travel = max(halfSz.x - pillR, 0.0);
            float knobX = mix(-travel, travel, onT);
            float dKnob = length(vec2(lp.x - knobX, lp.y)) - knobR;
            float dKsh = length(vec2(lp.x - knobX, lp.y - 1.0)) - knobR;
            outP = cuiOver(outP, vec3(0.0), (1.0 - smoothstep(-1.0, 2.2, dKsh)) * 0.28 * trCov);
            float kCov = 1.0 - smoothstep(-0.65, 0.65, dKnob);
            outP = cuiOver(outP, mix(vec3(0.86, 0.86, 0.90), vec3(0.98, 0.99, 1.0), onT), kCov);
            if (outP.a < 0.002) discard;
            fragColor = vec4(outP.rgb / max(outP.a, 0.001), outP.a);
            return;
        }
        // Mode 3: Zeron ProgressBar
        if (hudMode >= 2.5) {
            float trCov = 1.0 - smoothstep(-aaS, aaS, d);
            if (trCov <= 0.002) discard;
            float baseA = trCov * max(vFillColor.a, 0.35);
            vec4 outP = vec4(vFillColor.rgb * baseA, baseA);
            float fillFrac = clamp(vExtra.y, 0.0, 1.0);
            if (fillFrac > 0.005) {
                float fillW = max(vRect.z * fillFrac, radius * 2.0);
                vec2 fHalf = vec2(min(fillW * 0.5, halfSz.x), halfSz.y);
                float fCx = -halfSz.x + fHalf.x;
                float fRad = min(radius, min(fHalf.x, fHalf.y));
                float dBar = cuiSdRoundBox(vec2(lp.x - fCx, lp.y), max(fHalf - fRad, vec2(0.0)), fRad);
                outP = cuiOver(outP, vAccentColor.rgb, (1.0 - smoothstep(-aaS, aaS, dBar)) * trCov * vAccentColor.a);
            }
            if (outP.a < 0.002) discard;
            fragColor = vec4(outP.rgb / max(outP.a, 0.001), outP.a);
            return;
        }

        // Modes 0 / 1 / 2: Authentic Zeron Pure-GPU Circular Rounded Surface
        float dShape = cuiSdRoundBox(lp, max(halfSz - radius, vec2(0.0)), radius);
        float aaR = max(fwidth(dShape), 0.65);
        float fillMask = 1.0 - smoothstep(-aaR, aaR, dShape);

        vec4 outP = vec4(0.0);
        float shadowBlur = max(bevel, 0.0);
        if (shadowBlur > 0.5) {
            vec2 sp = vec2(lp.x, lp.y - shadowBlur * 0.22);
            float sigma = max(shadowBlur * 0.45, 1.0);
            float shadowA = cuiShadowRoundedBox(sp, halfSz, radius, sigma, false) * (1.0 - fillMask) * 0.44 * vFillColor.a;
            outP = vec4(vec3(0.0), shadowA);
        }

        float pressSat = clamp(press, 0.0, 1.0);
        vec3 rgb = mix(vFillColor.rgb, vec3(1.0), pressSat * 0.04);
        outP = cuiOver(outP, rgb, fillMask * vFillColor.a);

        float borderParam = clamp(vExtra.z, 0.0, 1.0);
        if (borderParam > 0.005) {
            float inCov = 1.0 - smoothstep(-aaR, aaR, dShape + 1.0);
            outP = cuiOver(outP, vAccentColor.rgb, clamp(fillMask - inCov, 0.0, 1.0) * borderParam * vAccentColor.a);
        }

        if (hudMode >= 1.5 && vExtra.y > 0.5 && vExtra.y < 1.5 && halfSz.y > 10.0) {
            float pillHh = max(halfSz.y - 6.0, 3.0);
            float dInd = cuiSdRoundBox(vec2(lp.x + halfSz.x - 1.5, lp.y), vec2(0.0, max(pillHh - 1.0, 0.0)), 1.0);
            outP = cuiOver(outP, vAccentColor.rgb, (1.0 - smoothstep(-0.65, 0.65, dInd)) * fillMask * 0.85 * vAccentColor.a);
        }

        if (outP.a < 0.002) discard;
        fragColor = vec4(outP.rgb / max(outP.a, 0.001), outP.a);
        return;
    }

    // Kind 13: Zeron 8-Dash Elastic Working Spinner
    if (kind > 12.5 && kind < 13.5) {
        vec3 inkCol = vec3(0.95, 0.95, 0.96);
        float uScale = max(min(halfSz.x, halfSz.y) * 2.0 / 24.0, 0.25);
        float rRing = 10.0 * uScale;
        float hw = max(0.85, uScale);
        float runS = 3.9;
        float periodS = 4.8;
        float rawTime = max(u.time, 0.0);
        float tMod = (u.reducedMotion >= 0.5) ? 0.0 : mod(rawTime, periodS);
        float ph = clamp(tMod, 0.0, runS);
        float amp = smoothstep(0.0, 0.55, ph) * (1.0 - smoothstep(runS - 0.75, runS, ph));
        float tau = clamp(ph / runS, 0.0, 1.0);
        float lead = 720.0 * (0.5 - 0.5 * cos(PI * tau));
        float speed = sin(PI * tau);
        float pull = lead - 14.0 * speed;
        float lpLen = length(lp);
        float thDeg = atan(lp.x, -lp.y) * (180.0 / PI);
        float aaSp = 0.65;
        float a = 0.0;
        float lit = 0.0;
        for (int i = 0; i < 8; ++i) {
            vec2 dv = cuiSpinnerDash(lp, lpLen, thDeg, rRing, hw, aaSp, pull, amp, float(i) * 45.0);
            a = max(a, dv.x);
            lit = max(lit, dv.y);
        }
        float dCore = lpLen - 1.55 * uScale;
        float coreA = (1.0 - smoothstep(-aaSp, aaSp, dCore)) * 0.72;
        float outA = clamp(max(a, coreA), 0.0, 1.0) * vAccentColor.a;
        if (outA < 0.003) discard;
        float liftT = clamp((0.6 * lit / max(a, 0.001)) + coreA * 0.35, 0.0, 1.0);
        vec3 rgb = mix(vAccentColor.rgb, inkCol, liftT);
        fragColor = vec4(rgb, outA);
        return;
    }

    // Kind 14: Zeron Hairline Activity Tree Branch Connector
    if (kind > 13.5 && kind < 14.5) {
        vec2 pLocal = vPtPos - vRect.xy;
        float mode = vExtra.x;
        float trunkX = 8.5;
        float midY = (vExtra.y > 0.5) ? vExtra.y : 14.0;
        float bend = 6.0;
        float tipX = min(vRect.z, 20.0);
        float dLine = 1000000.0;
        if (mode > 1.5) {
            dLine = cuiSdSeg(pLocal, vec2(trunkX, 0.0), vec2(trunkX, vRect.w));
        } else {
            float bendTop = max(0.0, midY - bend);
            dLine = min(dLine, cuiSdSeg(pLocal, vec2(trunkX, 0.0), vec2(trunkX, bendTop)));
            vec2 arcC = vec2(trunkX + bend, midY - bend);
            vec2 rel = pLocal - arcC;
            if (rel.x <= 0.0 && rel.y >= 0.0) {
                dLine = min(dLine, abs(length(rel) - bend));
            } else {
                dLine = min(dLine, length(pLocal - vec2(trunkX, midY - bend)));
                dLine = min(dLine, length(pLocal - vec2(trunkX + bend, midY)));
            }
            dLine = min(dLine, cuiSdSeg(pLocal, vec2(trunkX + bend, midY), vec2(tipX, midY)));
            if (mode > 0.5) {
                dLine = min(dLine, cuiSdSeg(pLocal, vec2(trunkX, bendTop), vec2(trunkX, vRect.w)));
            }
        }
        float strokeA = (1.0 - smoothstep(0.15, 0.92, dLine)) * vAccentColor.a;
        if (strokeA < 0.003) discard;
        fragColor = vec4(vAccentColor.rgb, strokeA);
        return;
    }

    // Kind 15: ALL 21 Crisp Retina SDF Vector Icons (iconId 0..20)
    if (kind > 14.5 && kind < 15.5) {
        float scale = max(min(halfSz.x, halfSz.y) * 2.0, 1.0);
        vec2 np = lp / scale;
        float iconId = vExtra.x;
        float param = vExtra.y;
        if (iconId >= 8.5 && iconId < 9.5) {
            float m = clamp(param, 0.0, 1.0);
            float backSq = abs(cuiSdRoundBox(np - vec2(-0.10, -0.10), vec2(0.16, 0.16), 0.05)) - 0.038;
            float frontSq = abs(cuiSdRoundBox(np - vec2(0.10, 0.10), vec2(0.16, 0.16), 0.05)) - 0.038;
            float dCopy = min(backSq, frontSq);
            float c1 = cuiSdSeg(np, vec2(-0.24, 0.02), vec2(-0.06, 0.20)) - 0.052;
            float c2 = cuiSdSeg(np, vec2(-0.06, 0.20), vec2(0.28, -0.20)) - 0.052;
            float dCheck = min(c1, c2);
            float aCopy = (1.0 - smoothstep(-0.015, 0.035, dCopy)) * (1.0 - smoothstep(0.0, 0.45, m));
            float aCheck = (1.0 - smoothstep(-0.015, 0.035, dCheck)) * smoothstep(0.35, 0.85, m);
            float a = max(aCopy, aCheck) * vAccentColor.a;
            if (a < 0.004) discard;
            fragColor = vec4(vAccentColor.rgb, a);
            return;
        }
        if (iconId >= 12.5 && iconId < 13.5) {
            float rRing = 0.41;
            float thick = 0.115;
            float dRing = abs(length(np) - rRing) - thick * 0.5;
            float ringCov = 1.0 - smoothstep(-0.018, 0.038, dRing);
            float trackA = ringCov * vFillColor.a;
            float frac = clamp(param, 0.0, 1.0);
            float ang = atan(np.x, -np.y);
            if (ang < 0.0) ang += 2.0 * PI;
            float rel = ang / (2.0 * PI);
            float arcMask = (frac > 0.005) ? step(rel, frac) : 0.0;
            float arcA = ringCov * arcMask * vAccentColor.a;
            float outA = max(trackA, arcA);
            if (outA < 0.004) discard;
            vec3 rgb = mix(vFillColor.rgb, vAccentColor.rgb, clamp(arcA / max(outA, 0.001), 0.0, 1.0));
            fragColor = vec4(rgb, outA);
            return;
        }
        float dIcon = (iconId < 10.5) ? cuiIconSdf0To10(np, iconId, param) : cuiIconSdf11To20(np, iconId);
        float a = (1.0 - smoothstep(-0.016, 0.034, dIcon)) * vAccentColor.a;
        if (a < 0.004) discard;
        fragColor = vec4(vAccentColor.rgb, a);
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
