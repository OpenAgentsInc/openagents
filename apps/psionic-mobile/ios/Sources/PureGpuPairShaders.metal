#include <metal_stdlib>
using namespace metal;

struct PureGpuPairUniforms {
    float2 resolution;
    float time;
    float mode;            // 0 = home, 1 = scanner, 2 = confirm, 3 = lanResults
    float pressScan;       // Scan QR / Confirm Pair button spring press
    float pressCmd;        // "$ psi pair" command strip spring press
    float pressConnect;    // "Connect" button spring press
    float pressLan;        // "Scan network" / "Scan again" spring press
    float pressCancel;     // "Cancel" / "Back" spring press
    float copyMorph;       // 0 = copy icon, 1 = checkmark
    float copySweep;       // 0..1 shimmer sweep across command strip
    float inputFocused;    // 0..1 focus glow on Paste pair link input
    float waveTime;        // shockwave elapsed
    float waveActive;      // 0 or 1
    float accentR;
    float accentG;
    float accentB;
    float reducedMotion;
    float buttonScale;
    float showModalCancel; // 1 when presented from "Pair new Mac"
    float hasCameraFrame;  // 1 when CVMetalTextureCache frame is bound
    float scanLinePos;     // 0..1 laser scanline progress
    float cameraAspect;    // video width / height
    float exitFade;        // 0..1 fade out
    float lanCount;        // 0..4 discovered LAN rows shown
    float pressLab;        // bottom-right Component Library icon button spring press
    float4 labRect;        // normalized (x, y, w, h) in top-left UV space (0..1)
    float4 voiceRect;      // normalized (x, y, w, h) in top-left UV space (0..1)
    float pressVoice;      // bottom-right Voice Test icon button spring press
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

static inline float pHash21(float2 p) {
    p = fract(p * float2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

static inline float sdRoundBox3D(float3 p, float3 b, float r) {
    float3 q = abs(p) - b;
    return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

// UNN 45-degree chamfered electrochromic glass slab in 3D (keeps exact outer bounds for 1:1 hit-testing)
static inline float sdChamferBox3D(float3 p, float3 b, float ch) {
    float3 q = abs(p) - b;
    float dBox = max(q.x, max(q.y, q.z));
    float dDiag = (q.x + q.y + ch) * 0.70710678;
    return max(dBox, dDiag);
}

static inline float sdRoundBox2D(float2 p, float2 b, float r) {
    float2 q = abs(p) - b;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

static inline float sdSegment(float2 p, float2 a, float2 b) {
    float2 pa = p - a;
    float2 ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
    return length(pa - ba * h);
}

static inline float cornerBrackets(float2 lp, float2 halfBox, float armLen, float thick) {
    float2 q = abs(lp);
    float onVert = smoothstep(thick, 0.0, abs(q.x - halfBox.x)) * step(halfBox.y - armLen, q.y) * step(q.y, halfBox.y + thick);
    float onHorz = smoothstep(thick, 0.0, abs(q.y - halfBox.y)) * step(halfBox.x - armLen, q.x) * step(q.x, halfBox.x + thick);
    return max(onVert, onHorz);
}

static inline float evaluateCopyCheckIcon(float2 localIcon, float copyMorph) {
    float backSq = abs(sdRoundBox2D(localIcon - float2(-0.015, 0.015), float2(0.036, 0.036), 0.010)) - 0.0075;
    float frontSq = abs(sdRoundBox2D(localIcon - float2(0.015, -0.015), float2(0.036, 0.036), 0.010)) - 0.0075;
    float dCopy = min(backSq, frontSq);

    float c1 = sdSegment(localIcon, float2(-0.042, -0.002), float2(-0.010, -0.034)) - 0.0095;
    float c2 = sdSegment(localIcon, float2(-0.010, -0.034), float2(0.048, 0.032)) - 0.0095;
    float dCheck = min(c1, c2);

    float copyAlpha = smoothstep(0.006, -0.003, dCopy) * (1.0 - smoothstep(0.0, 0.45, copyMorph));
    float checkAlpha = smoothstep(0.006, -0.003, dCheck) * smoothstep(0.35, 0.85, copyMorph);
    return max(copyAlpha, checkAlpha);
}

// Shared rock-solid stationary layout constants (matched 1:1 in Swift).
constant float PANEL_HALF_W = 0.90;
constant float CMD_Y        =  0.54;
constant float SCAN_Y       =  0.07;
constant float ROW_Y        = -0.40;
constant float LAN_Y        = -0.82;

constant float INPUT_X      = -0.31;
constant float INPUT_HALF_W =  0.545;
constant float CONN_X       =  0.625;
constant float CONN_HALF_W  =  0.260;

constant float CANCEL_Y     = -0.92;
constant float SCAN_FRAME_Y =  0.24;
constant float SCAN_FRAME_H =  0.74;
constant float SCAN_FRAME_R =  0.09;

// Returns (distance, matId):
//  0: command strip ($ psi pair)
//  1: Scan QR primary button
//  2: Paste pair link input box
//  3: Connect button
//  4: Scan network button
//  5: QR camera viewport frame
//  6: Cancel / Back pill button
//  7: Confirm host card
//  8: LAN results card
static inline float2 mapHud(float3 p, constant PureGpuPairUniforms& u) {
    float s = max(u.buttonScale, 0.5);
    float2 res = float2(1e6, -1.0);

    if (u.mode < 0.5) {
        // Home mode — crisp UNN 45-deg chamfered electrochromic glass panels
        float dCmd = sdChamferBox3D((p - float3(0.0, CMD_Y, -u.pressCmd * 0.14)) / s, float3(PANEL_HALF_W, 0.160, 0.044), 0.055) * s;
        res = float2(dCmd, 0.0);

        float dScan = sdChamferBox3D((p - float3(0.0, SCAN_Y, -u.pressScan * 0.20)) / s, float3(PANEL_HALF_W, 0.200, 0.062), 0.072) * s;
        if (dScan < res.x) res = float2(dScan, 1.0);

        float dInput = sdChamferBox3D((p - float3(INPUT_X * s, ROW_Y, 0.0)) / s, float3(INPUT_HALF_W, 0.155, 0.040), 0.052) * s;
        if (dInput < res.x) res = float2(dInput, 2.0);

        float dConn = sdChamferBox3D((p - float3(CONN_X * s, ROW_Y, -u.pressConnect * 0.14)) / s, float3(CONN_HALF_W, 0.155, 0.046), 0.052) * s;
        if (dConn < res.x) res = float2(dConn, 3.0);

        float dLan = sdChamferBox3D((p - float3(0.0, LAN_Y, -u.pressLan * 0.14)) / s, float3(PANEL_HALF_W, 0.150, 0.044), 0.052) * s;
        if (dLan < res.x) res = float2(dLan, 4.0);
    } else if (u.mode < 1.5) {
        // Live QR scanner mode (clean gap above Cancel pill)
        float dFrame = sdRoundBox3D((p - float3(0.0, SCAN_FRAME_Y, 0.0)) / s, float3(0.80, SCAN_FRAME_H, 0.046), SCAN_FRAME_R) * s;
        res = float2(dFrame, 5.0);

        float dCancel = sdChamferBox3D((p - float3(0.0, CANCEL_Y, -u.pressCancel * 0.14)) / s, float3(0.58, 0.140, 0.046), 0.050) * s;
        if (dCancel < res.x) res = float2(dCancel, 6.0);
    } else if (u.mode < 2.5) {
        // Host confirmation card mode
        float dCard = sdChamferBox3D((p - float3(0.0, 0.24, 0.0)) / s, float3(PANEL_HALF_W, 0.62, 0.050), 0.075) * s;
        res = float2(dCard, 7.0);

        float dConfirm = sdChamferBox3D((p - float3(0.0, -0.52, -u.pressScan * 0.20)) / s, float3(PANEL_HALF_W, 0.185, 0.060), 0.068) * s;
        if (dConfirm < res.x) res = float2(dConfirm, 1.0);

        float dCancel = sdChamferBox3D((p - float3(0.0, -0.92, -u.pressCancel * 0.14)) / s, float3(0.62, 0.145, 0.044), 0.055) * s;
        if (dCancel < res.x) res = float2(dCancel, 6.0);
    } else {
        // LAN discovery results mode
        float dCard = sdChamferBox3D((p - float3(0.0, 0.18, 0.0)) / s, float3(PANEL_HALF_W, 0.72, 0.050), 0.075) * s;
        res = float2(dCard, 8.0);

        float dScanAgain = sdChamferBox3D((p - float3(-0.44 * s, -0.78, -u.pressLan * 0.14)) / s, float3(0.42, 0.148, 0.046), 0.055) * s;
        if (dScanAgain < res.x) res = float2(dScanAgain, 4.0);

        float dCancel = sdChamferBox3D((p - float3(0.44 * s, -0.78, -u.pressCancel * 0.14)) / s, float3(0.42, 0.148, 0.046), 0.055) * s;
        if (dCancel < res.x) res = float2(dCancel, 6.0);
    }

    return res;
}

static inline float3 calcHudNormal(float3 p, constant PureGpuPairUniforms& u) {
    const float e = 0.0018;
    float2 k = float2(1.0, -1.0);
    return normalize(
        k.xyy * mapHud(p + k.xyy * e, u).x +
        k.yyx * mapHud(p + k.yyx * e, u).x +
        k.yxy * mapHud(p + k.yxy * e, u).x +
        k.xxx * mapHud(p + k.xxx * e, u).x
    );
}

fragment float4 pureGpuPairFragment(
    PairVertexOut in [[stage_in]],
    constant PureGpuPairUniforms& u [[buffer(0)]],
    texture2d<float, access::sample> hudOverlayTex [[texture(0)]],
    texture2d<float, access::sample> cameraFeedTex [[texture(1)]]
) {
    constexpr sampler texSampler(filter::linear, address::clamp_to_edge);

    float2 res = max(u.resolution, float2(1.0));
    float2 frag = in.uv * res;
    float2 p = (in.uv - 0.5) * 2.0;
    float aspect = res.x / res.y;
    p.x *= aspect;

    float t = (u.reducedMotion > 0.5) ? 1.2 : u.time;
    float3 accent = float3(u.accentR, u.accentG, u.accentB); // UNN #38bdf8
    float3 deepBlue = float3(0.035, 0.115, 0.245);
    float3 brightIce = float3(0.729, 0.902, 0.992); // UNN #bae6fd
    float3 voidColor = float3(0.016, 0.031, 0.067); // UNN #040811

    // Locked, rock-solid right-handed camera matching Swift hit-testing 1:1.
    float3 ro = float3(0.0, 0.28, 5.45);
    float3 ta = float3(0.0, 0.00, 0.0);
    float3 forward = normalize(ta - ro);
    float3 right = normalize(cross(forward, float3(0.0, 1.0, 0.0)));
    float3 up = cross(right, forward);
    float3 rd = normalize(p.x * right + p.y * up + 1.92 * forward);

    float3 col = voidColor;

    // 1. Calm UNN naval electrochromic atmosphere + structural dot-grid lattice
    float skyGlow = exp(-pow(max(rd.y + 0.02, 0.0) * 2.5, 2.0));
    float centerGlow = exp(-length(p * float2(0.72, 1.15)) * 1.40);
    col += mix(deepBlue, accent, 0.30) * (skyGlow * 0.18 + centerGlow * (0.22 + 0.24 * u.pressScan));

    float2 dotCell = fract(frag / (res.y * 0.032)) - 0.5;
    float dotDist = length(dotCell * (res.y * 0.032));
    float dotA = smoothstep(max(res.y * 0.0018, 1.6), max(res.y * 0.0006, 0.5), dotDist);
    col += accent * dotA * 0.095;

    if (u.reducedMotion < 0.5) {
        float scanY = fract(t * 0.07);
        float scanBand = exp(-abs(in.uv.y - scanY) * 85.0);
        col += mix(accent, brightIce, 0.35) * scanBand * 0.048;
    }

    // 2. Crisp 3D perspective receding horizon grid (y = -1.32)
    const float planeY = -1.32;
    if (rd.y < -0.002) {
        float tp = (planeY - ro.y) / rd.y;
        if (tp > 0.0 && tp < 54.0) {
            float3 gp = ro + rd * tp;
            float2 gridUv = gp.xz * 0.72;
            gridUv.y += t * 0.22;

            float2 fw = max(fwidth(gridUv), float2(0.0005));
            float2 cell = abs(fract(gridUv - 0.5) - 0.5) / fw;
            float majorLine = 1.0 - min(min(cell.x, cell.y), 1.0);

            float2 subUv = gridUv * 2.0;
            float2 subCell = abs(fract(subUv - 0.5) - 0.5) / max(fwidth(subUv), float2(0.0005));
            float minorLine = (1.0 - min(min(subCell.x, subCell.y), 1.0)) * 0.26;

            float distFade = exp(-tp * 0.09);
            float radial = length(gp.xz - float2(0.0, -0.6));

            float wave = smoothstep(0.11, 0.0, abs(fract(radial * 0.095 - t * 0.16) - 0.5));
            float pulse = wave * exp(-radial * 0.06);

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

            float shadowDist = length(gp.xz * float2(0.70, 1.30));
            float pool = exp(-shadowDist * shadowDist * 0.90);
            col += accent * pool * (0.14 + 0.32 * u.pressScan) * distFade;
        }
    }

    float horizon = exp(-abs(rd.y + 0.05) * 14.0);
    col += mix(deepBlue, accent, 0.42) * horizon * 0.22;

    float2 mUv = p * 5.2 + float2(0.0, t * 0.015);
    float2 mCell = floor(mUv);
    float2 mF = fract(mUv) - 0.5;
    float rnd = pHash21(mCell);
    if (rnd > 0.88) {
        float2 offset = float2(pHash21(mCell + 7.3), pHash21(mCell + 19.1)) - 0.5;
        float d = length(mF - offset * 0.65);
        float twinkle = 0.50 + 0.50 * sin(t * (1.1 + rnd * 1.9) + rnd * 40.0);
        float mote = smoothstep(0.038, 0.0, d) * twinkle;
        col += mix(float3(0.70, 0.84, 0.96), accent, 0.48) * mote * 0.34;
    }

    // 3. Raymarch stationary 3D glass widgets
    float dist = 0.0;
    float matId = -1.0;
    float glowAccum = 0.0;
    bool hit = false;

    for (int i = 0; i < 64; i++) {
        float3 pos = ro + rd * dist;
        float2 resD = mapHud(pos, u);
        float glowWt = (resD.y == 1.0 || resD.y == 5.0 || resD.y == 7.0) ? 0.0022 : 0.0010;
        glowAccum += glowWt / (0.048 + abs(resD.x));
        if (resD.x < 0.0018) {
            hit = true;
            matId = resD.y;
            break;
        }
        dist += max(resD.x, 0.0);
        if (dist > 9.5) break;
    }

    col += accent * min(glowAccum * (0.24 + 0.42 * u.pressScan + 0.24 * u.copyMorph + 0.20 * u.inputFocused), 0.56);

    if (hit) {
        float3 pos = ro + rd * dist;
        float3 n = calcHudNormal(pos, u);
        float3 v = normalize(ro - pos);
        float s = max(u.buttonScale, 0.5);

        float3 keyDir = normalize(float3(0.35, 0.78, 0.88));
        float ndl = max(dot(n, keyDir), 0.0);
        float fres = pow(1.0 - max(dot(n, v), 0.0), 2.8);
        float spec = pow(max(dot(normalize(keyDir + v), n), 0.0), 42.0);
        float frontMask = smoothstep(0.35, 0.82, n.z);

        if (matId < 0.5) {
            // Command strip ($ psi pair)
            float3 lp = pos - float3(0.0, CMD_Y, -u.pressCmd * 0.14);
            float3 sc = mix(float3(0.018, 0.025, 0.036), col * 0.52, 0.28) * (0.62 + 0.62 * ndl);
            sc += mix(accent, brightIce, 0.25) * fres * (0.58 + 0.95 * u.copyMorph + 0.70 * u.pressCmd);
            sc += float3(0.82, 0.92, 0.98) * spec * 0.36;

            float sweepX = (lp.x / s) - mix(-1.25, 1.25, u.copySweep);
            float sweep = exp(-sweepX * sweepX * 14.0) * smoothstep(0.0, 0.08, u.copySweep) * (1.0 - smoothstep(0.92, 1.0, u.copySweep));
            sc += mix(accent, brightIce, 0.4) * sweep * 0.42 * frontMask;

            float2 innerBox = abs(lp.xy / s) - float2(0.865, 0.128);
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.056;
            sc += mix(float3(0.42, 0.50, 0.60), accent, 0.45 + 0.55 * u.copyMorph) * smoothstep(0.010, 0.0, abs(innerEdge)) * frontMask * (0.42 + 0.60 * u.copyMorph);

            if (frontMask > 0.01) {
                float2 iconLocal = (lp.xy / s) - float2(0.73, 0.0);
                float iconAlpha = evaluateCopyCheckIcon(iconLocal, u.copyMorph);
                float3 iconCol = mix(float3(0.66, 0.72, 0.80), mix(accent, brightIce, 0.35), u.copyMorph);
                sc = mix(sc, iconCol, iconAlpha * frontMask);
            }
            sc += accent * u.pressCmd * 0.10;
            col = sc;
        } else if (matId < 1.5) {
            // Primary button (Scan QR / Confirm Pair)
            float baseY = (u.mode < 0.5) ? SCAN_Y : -0.52;
            float3 lp = pos - float3(0.0, baseY, -u.pressScan * 0.20);
            float3 bc = mix(float3(0.032, 0.048, 0.068), col * 0.85, 0.42) * (0.58 + 0.72 * ndl);
            bc += mix(accent, brightIce, 0.35) * fres * (0.95 + 0.95 * u.pressScan);
            bc += float3(0.86, 0.94, 0.99) * spec * 0.65;

            float sheenCoord = (lp.x * 0.65 - lp.y * 0.45) - (fmod(t * 0.75, 4.2) - 2.1);
            float sheen = exp(-sheenCoord * sheenCoord * 16.0) * frontMask;
            bc += brightIce * sheen * (0.12 + 0.26 * u.pressScan);

            float2 halfB = (u.mode < 0.5) ? float2(0.86, 0.172) : float2(0.86, 0.155);
            float2 innerBox = abs(lp.xy / s) - halfB;
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.072;
            bc += mix(accent, brightIce, 0.45) * smoothstep(0.011, 0.0, abs(innerEdge)) * frontMask * (0.42 + 0.65 * u.pressScan);

            if (u.mode < 0.5) {
                float brackets = cornerBrackets(lp.xy / s, float2(0.865, 0.178), 0.14, 0.018) * frontMask;
                bc += mix(accent, brightIce, 0.35) * brackets * (0.85 + 0.65 * u.pressScan);
            }
            bc += accent * u.pressScan * 0.16;
            col = bc;
        } else if (matId < 2.5) {
            // Paste pair link input box
            float3 lp = pos - float3(INPUT_X * s, ROW_Y, 0.0);
            float3 ic = mix(float3(0.012, 0.017, 0.025), col * 0.42, 0.22) * (0.65 + 0.55 * ndl);
            ic += mix(float3(0.45, 0.54, 0.64), accent, 0.25 + 0.75 * u.inputFocused) * fres * (0.48 + 0.75 * u.inputFocused);
            float2 innerBox = abs(lp.xy / s) - float2(0.515, 0.124);
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.052;
            ic += mix(float3(0.38, 0.46, 0.56), accent, u.inputFocused) * smoothstep(0.010, 0.0, abs(innerEdge)) * frontMask * (0.38 + 0.58 * u.inputFocused);
            col = ic;
        } else if (matId < 3.5) {
            // Connect button
            float3 lp = pos - float3(CONN_X * s, ROW_Y, -u.pressConnect * 0.14);
            float3 cc = mix(float3(0.024, 0.036, 0.050), col * 0.58, 0.30) * (0.62 + 0.64 * ndl);
            cc += mix(accent, brightIce, 0.28) * fres * (0.62 + 0.85 * u.pressConnect);
            cc += float3(0.84, 0.92, 0.98) * spec * 0.42;
            float2 innerBox = abs(lp.xy / s) - float2(0.228, 0.124);
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.052;
            cc += mix(float3(0.46, 0.56, 0.66), accent, 0.48 + 0.52 * u.pressConnect) * smoothstep(0.010, 0.0, abs(innerEdge)) * frontMask * (0.40 + 0.55 * u.pressConnect);
            col = cc;
        } else if (matId < 4.5) {
            // Scan network / Scan again button
            float3 lc = (u.mode < 0.5)
                ? float3(0.0, LAN_Y, -u.pressLan * 0.14)
                : float3(-0.44 * s, -0.78, -u.pressLan * 0.14);
            float3 lp = pos - lc;
            float3 lcCol = mix(float3(0.016, 0.023, 0.034), col * 0.45, 0.24) * (0.64 + 0.56 * ndl);
            lcCol += mix(float3(0.50, 0.60, 0.70), accent, 0.35 + 0.55 * u.pressLan) * fres * (0.48 + 0.70 * u.pressLan);
            float2 hb = (u.mode < 0.5) ? float2(0.865, 0.120) : float2(0.388, 0.118);
            float2 innerBox = abs(lp.xy / s) - hb;
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.054;
            lcCol += float3(0.45, 0.54, 0.64) * smoothstep(0.010, 0.0, abs(innerEdge)) * frontMask * (0.35 + 0.45 * u.pressLan);
            col = lcCol;
        } else if (matId < 5.5) {
            // Live QR Camera viewport frame
            float3 lp = pos - float3(0.0, SCAN_FRAME_Y, 0.0);
            float3 fc = float3(0.020, 0.028, 0.038);
            fc += mix(accent, brightIce, 0.3) * fres * 0.88;
            if (frontMask > 0.01) {
                float2 innerB = float2(0.75, 0.69);
                float innerR = 0.07;
                // Match total visual extent (b + r) so fuv spans strictly [0, 1] with zero edge smear!
                float2 viewHalf = (innerB + innerR) * s;
                float2 fuv = float2(lp.x / (2.0 * viewHalf.x) + 0.5, 0.5 - lp.y / (2.0 * viewHalf.y));
                float dInner = sdRoundBox2D(lp.xy / s, innerB, innerR);
                if (dInner < 0.0) {
                    if (u.hasCameraFrame > 0.5) {
                        float2 camUv = fuv - 0.5;
                        float ca = max(u.cameraAspect, 0.25);
                        if (ca > 1.0) camUv.x /= ca;
                        else camUv.y *= ca;
                        camUv += 0.5;
                        float3 feed = cameraFeedTex.sample(texSampler, clamp(camUv, 0.001, 0.999)).rgb;
                        fc = mix(feed, feed * float3(0.92, 0.97, 1.02), 0.18);
                    } else {
                        fc = float3(0.022, 0.032, 0.044);
                    }
                    float scanY = mix(-0.56, 0.56, u.scanLinePos);
                    float laser = exp(-abs(lp.y / s - scanY) * 28.0) * smoothstep(0.68, 0.54, abs(lp.x / s));
                    fc += mix(accent, brightIce, 0.4) * laser * (u.hasCameraFrame > 0.5 ? 0.68 : 0.32);
                    float reticle = cornerBrackets(lp.xy / s, float2(0.62, 0.56), 0.16, 0.014);
                    fc += mix(accent, brightIce, 0.38) * reticle * 0.92;
                }
            }
            col = fc;
        } else if (matId < 6.5) {
            // Cancel / Back pill
            float3 lc = (u.mode < 1.5)
                ? float3(0.0, CANCEL_Y, -u.pressCancel * 0.14)
                : (u.mode < 2.5 ? float3(0.0, -0.92, -u.pressCancel * 0.14) : float3(0.44 * s, -0.78, -u.pressCancel * 0.14));
            float3 lp = pos - lc;
            float3 cCol = mix(float3(0.016, 0.022, 0.032), col * 0.42, 0.24) * (0.64 + 0.55 * ndl);
            cCol += mix(float3(0.55, 0.64, 0.74), accent, 0.35 + 0.55 * u.pressCancel) * fres * (0.52 + 0.65 * u.pressCancel);
            float2 hb = (u.mode < 2.5) ? float2(0.58, 0.118) : float2(0.388, 0.118);
            float2 innerBox = abs(lp.xy / s) - hb;
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.056;
            cCol += float3(0.52, 0.60, 0.68) * smoothstep(0.010, 0.0, abs(innerEdge)) * frontMask * 0.42;
            col = cCol;
        } else {
            // Confirm host card (7) or LAN results card (8)
            float baseY = (matId < 7.5) ? 0.24 : 0.18;
            float3 lp = pos - float3(0.0, baseY, 0.0);
            float3 cardCol = mix(float3(0.020, 0.028, 0.040), col * 0.52, 0.28) * (0.62 + 0.58 * ndl);
            cardCol += mix(accent, brightIce, 0.30) * fres * 0.78;
            float2 hb = (matId < 7.5) ? float2(0.865, 0.585) : float2(0.865, 0.685);
            float2 innerBox = abs(lp.xy / s) - hb;
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.075;
            cardCol += mix(accent, brightIce, 0.35) * smoothstep(0.011, 0.0, abs(innerEdge)) * frontMask * 0.48;
            col = cardCol;
        }
    }

    float vig = smoothstep(1.78, 0.18, length(in.uv - 0.5) * 2.0);
    col = mix(voidColor, col, 0.40 + 0.60 * vig);

    // 4. Crisp full-screen dynamic CoreText HUD overlay (Psionic Sans + Psionic Mono)
    float2 hudUv = float2(in.uv.x, 1.0 - in.uv.y);
    float4 hudSample = hudOverlayTex.sample(texSampler, hudUv);
    col = mix(col, hudSample.rgb, hudSample.a);

    // 5. Bottom-right Component Library icon button (home mode only, stationary 3D glass)
    if (u.mode < 0.5 && u.labRect.z > 0.001 && u.labRect.w > 0.001) {
        float2 topUv = hudUv;
        float2 px = topUv * res;
        float2 bPos = u.labRect.xy * res;
        float2 bSize = u.labRect.zw * res;
        float2 bCenter = bPos + bSize * 0.5;
        float2 lp = px - bCenter;
        float2 hb = bSize * 0.5;
        float cornerR = min(hb.x, hb.y) * 0.44;
        float dBtn = sdRoundBox2D(lp, hb - cornerR, cornerR);
        float aa = max(fwidth(dBtn), 1.0);
        float btnA = smoothstep(aa, -aa, dBtn);
        float glow = exp(-max(dBtn, 0.0) * 0.14) * (0.20 + 0.25 * u.pressLab);

        float3 bCol = float3(0.028, 0.042, 0.060);
        float topGrad = smoothstep(hb.y, -hb.y, lp.y);
        bCol *= (0.78 + 0.34 * topGrad);
        bCol += accent * u.pressLab * 0.14;
        float rim = smoothstep(aa * 1.6, 0.0, abs(dBtn + aa * 0.6));
        bCol += mix(accent, brightIce, topGrad * 0.45) * rim * (0.72 + 0.45 * u.pressLab);

        // Crisp 4-tile component grid SDF icon
        float2 np = lp / max(min(bSize.x, bSize.y), 1.0);
        float2 q = abs(np) - float2(0.145, 0.145);
        float dTile = sdRoundBox2D(q, float2(0.088, 0.088), 0.032);
        float iconA = smoothstep(0.020, -0.012, dTile);
        bCol = mix(bCol, mix(accent, brightIce, 0.25 + 0.40 * u.pressLab), iconA);

        col = mix(col, col + accent * glow * 0.55, 1.0 - btnA);
        col = mix(col, bCol, btnA * 0.94);
    }

    // Bottom-right Voice Test icon button (5-bar soundwave SDF next to Gallery)
    if (u.mode < 0.5 && u.voiceRect.z > 0.001) {
        float2 px = hudUv * res;
        float2 bPos = u.voiceRect.xy * res;
        float2 bSize = u.voiceRect.zw * res;
        float2 bCenter = bPos + bSize * 0.5;
        float2 lp = px - bCenter;
        float2 hb = bSize * 0.5;
        float cornerR = min(hb.x, hb.y) * 0.44;
        float dBtn = sdRoundBox2D(lp, hb - cornerR, cornerR);
        float aa = max(fwidth(dBtn), 1.0);
        float btnA = smoothstep(aa, -aa, dBtn);
        float glow = exp(-max(dBtn, 0.0) * 0.14) * (0.20 + 0.28 * u.pressVoice);

        float3 bCol = float3(0.028, 0.042, 0.060);
        float topGrad = smoothstep(hb.y, -hb.y, lp.y);
        bCol *= (0.78 + 0.34 * topGrad);
        bCol += accent * u.pressVoice * 0.16;
        float rim = smoothstep(aa * 1.6, 0.0, abs(dBtn + aa * 0.6));
        bCol += mix(accent, brightIce, topGrad * 0.45) * rim * (0.72 + 0.48 * u.pressVoice);

        // Crisp 5-bar soundwave SDF icon (matches Zeratul Voice Mode glyph)
        float2 np = lp / max(min(bSize.x, bSize.y), 1.0);
        float dWave = 1e5;
        float barX[5] = { -0.24, -0.12, 0.0, 0.12, 0.24 };
        float barH[5] = { 0.08, 0.17, 0.23, 0.14, 0.07 };
        for (int i = 0; i < 5; i++) {
            float dBar = sdRoundBox2D(np - float2(barX[i], 0.0), float2(0.020, barH[i]), 0.020);
            dWave = min(dWave, dBar);
        }
        float iconA = smoothstep(0.020, -0.012, dWave);
        bCol = mix(bCol, mix(accent, brightIce, 0.30 + 0.45 * u.pressVoice), iconA);

        col = mix(col, col + accent * glow * 0.58, 1.0 - btnA);
        col = mix(col, bCol, btnA * 0.94);
    }

    col *= clamp(1.0 - u.exitFade, 0.0, 1.0);
    float dither = (pHash21(frag + fract(u.time)) - 0.5) / 255.0;
    col = max(col + dither, float3(0.0));

    return float4(col, 1.0);
}
