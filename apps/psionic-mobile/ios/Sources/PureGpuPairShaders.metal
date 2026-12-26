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
    float dpr;             // physical pixels per UIKit point (e.g. 3.0 on iPhone)
    float safeAreaTopPt;   // safeAreaInsets.top in UIKit points
    float safeAreaRightPt; // safeAreaInsets.right in UIKit points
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

[[maybe_unused]] static inline float sdRoundBox3D(float3 p, float3 b, float r) {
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

// Shared rock-solid stationary layout constants (matched 1:1 with ui3d/layout.coax).
constant float PANEL_HALF_W = 0.90;
constant float CMD_Y        =  0.54;
constant float SCAN_Y       =  0.07;
constant float ROW_Y        = -0.40;
constant float LAN_Y        = -0.82;

constant float INPUT_X      = -0.347;
constant float INPUT_HALF_W =  0.555;
constant float CONN_X       =  0.640;
constant float CONN_HALF_W  =  0.260;

constant float CANCEL_Y     = -0.92;
constant float SCAN_FRAME_Y =  0.24;
constant float SCAN_FRAME_H =  0.74;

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
// Front faces sit on z = 0.0 when unpressed (center.z = -hz * s) with exact outer half-extents (hx, hy)
// so 3D raymarching has <= 2.5 pt perspective parity vs camera.coax::project_world_rect across all viewports.
static inline float2 mapHud(float3 p, constant PureGpuPairUniforms& u) {
    float s = max(u.buttonScale, 0.5);
    float2 res = float2(1e6, -1.0);

    if (u.mode < 0.5) {
        // Home mode — crisp UNN 45-deg chamfered electrochromic glass panels
        float dCmd = sdChamferBox3D((p - float3(0.0, CMD_Y, -0.044 * s - u.pressCmd * 0.14)) / s, float3(PANEL_HALF_W, 0.160, 0.044), 0.055) * s;
        res = float2(dCmd, 0.0);

        float dScan = sdChamferBox3D((p - float3(0.0, SCAN_Y, -0.062 * s - u.pressScan * 0.20)) / s, float3(PANEL_HALF_W, 0.200, 0.062), 0.072) * s;
        if (dScan < res.x) res = float2(dScan, 1.0);

        float dInput = sdChamferBox3D((p - float3(INPUT_X * s, ROW_Y, -0.040 * s)) / s, float3(INPUT_HALF_W, 0.155, 0.040), 0.052) * s;
        if (dInput < res.x) res = float2(dInput, 2.0);

        float dConn = sdChamferBox3D((p - float3(CONN_X * s, ROW_Y, -0.046 * s - u.pressConnect * 0.14)) / s, float3(CONN_HALF_W, 0.155, 0.046), 0.052) * s;
        if (dConn < res.x) res = float2(dConn, 3.0);

        float dLan = sdChamferBox3D((p - float3(0.0, LAN_Y, -0.044 * s - u.pressLan * 0.14)) / s, float3(PANEL_HALF_W, 0.150, 0.044), 0.052) * s;
        if (dLan < res.x) res = float2(dLan, 4.0);
    } else if (u.mode < 1.5) {
        // Live QR scanner mode (exact match to layout.coax qr_frame & cancel_btn)
        float dFrame = sdChamferBox3D((p - float3(0.0, SCAN_FRAME_Y, -0.046 * s)) / s, float3(0.86, SCAN_FRAME_H, 0.046), 0.085) * s;
        res = float2(dFrame, 5.0);

        float dCancel = sdChamferBox3D((p - float3(0.0, CANCEL_Y, -0.046 * s - u.pressCancel * 0.14)) / s, float3(0.62, 0.145, 0.046), 0.050) * s;
        if (dCancel < res.x) res = float2(dCancel, 6.0);
    } else if (u.mode < 2.5) {
        // Host confirmation card mode
        float dCard = sdChamferBox3D((p - float3(0.0, 0.28, -0.050 * s)) / s, float3(PANEL_HALF_W, 0.580, 0.050), 0.075) * s;
        res = float2(dCard, 7.0);

        float dConfirm = sdChamferBox3D((p - float3(0.0, -0.52, -0.060 * s - u.pressScan * 0.20)) / s, float3(PANEL_HALF_W, 0.185, 0.060), 0.068) * s;
        if (dConfirm < res.x) res = float2(dConfirm, 1.0);

        float dCancel = sdChamferBox3D((p - float3(0.0, -0.92, -0.044 * s - u.pressCancel * 0.14)) / s, float3(0.62, 0.145, 0.044), 0.055) * s;
        if (dCancel < res.x) res = float2(dCancel, 6.0);
    } else {
        // LAN discovery results mode
        float dCard = sdChamferBox3D((p - float3(0.0, 0.18, -0.050 * s)) / s, float3(PANEL_HALF_W, 0.720, 0.050), 0.075) * s;
        res = float2(dCard, 8.0);

        float dScanAgain = sdChamferBox3D((p - float3(-0.50 * s, -0.78, -0.046 * s - u.pressLan * 0.14)) / s, float3(0.36, 0.148, 0.046), 0.055) * s;
        if (dScanAgain < res.x) res = float2(dScanAgain, 4.0);

        float dCancel = sdChamferBox3D((p - float3(0.50 * s, -0.78, -0.046 * s - u.pressCancel * 0.14)) / s, float3(0.36, 0.148, 0.046), 0.055) * s;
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
    float3 voidColor = float3(0.0, 0.0, 0.0); // OLED #000000 void matching ThemeGpuGlobals

    // Locked, rock-solid right-handed stationary camera matching Coax ui3d/camera.coax 1:1.
    float3 ro = float3(0.0, 0.0, 5.45);
    float3 ta = float3(0.0, 0.0, 0.0);
    float3 forward = normalize(ta - ro);
    float3 right = normalize(cross(forward, float3(0.0, 1.0, 0.0)));
    float3 up = cross(right, forward);
    float3 rd = normalize(p.x * right + p.y * up + 1.92 * forward);

    float3 col = voidColor;

    // 1. Calm obsidian darklit atmosphere + subtle neutral micro-dot lattice
    float skyGlow = exp(-pow(max(rd.y + 0.02, 0.0) * 2.5, 2.0));
    float centerGlow = exp(-length(p * float2(0.72, 1.15)) * 1.48);
    col += mix(deepBlue, accent, 0.18) * (skyGlow * 0.05 + centerGlow * (0.06 + 0.10 * u.pressScan));

    float2 dotCell = fract(frag / (res.y * 0.032)) - 0.5;
    float dotDist = length(dotCell * (res.y * 0.032));
    float dotA = smoothstep(max(res.y * 0.0018, 1.6), max(res.y * 0.0006, 0.5), dotDist);
    col += mix(float3(0.18, 0.19, 0.22), accent, 0.22) * dotA * 0.036;

    if (u.reducedMotion < 0.5) {
        float scanY = fract(t * 0.07);
        float scanBand = exp(-abs(in.uv.y - scanY) * 90.0);
        col += mix(float3(0.30, 0.34, 0.40), accent, 0.45) * scanBand * 0.016;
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
            float minorLine = (1.0 - min(min(subCell.x, subCell.y), 1.0)) * 0.24;

            float distFade = exp(-tp * 0.105);
            float radial = length(gp.xz - float2(0.0, -0.6));

            float wave = smoothstep(0.11, 0.0, abs(fract(radial * 0.095 - t * 0.16) - 0.5));
            float pulse = wave * exp(-radial * 0.068);

            float shock = 0.0;
            if (u.waveActive > 0.5) {
                float shockRadius = u.waveTime * 11.5;
                shock = exp(-abs(radial - shockRadius) * 1.45) * exp(-u.waveTime * 1.5);
            }

            float3 gridBase = mix(float3(0.09, 0.10, 0.12), accent, 0.20);
            float3 gridHi = mix(accent, float3(0.84, 0.90, 0.95), 0.30);

            col += gridBase * (majorLine * 0.18 + minorLine * 0.07) * distFade;
            col += gridHi * majorLine * (pulse * 0.24 + shock * 2.0) * distFade;
            col += accent * shock * 0.18 * distFade;

            float shadowDist = length(gp.xz * float2(0.70, 1.30));
            float pool = exp(-shadowDist * shadowDist * 0.90);
            col += accent * pool * (0.04 + 0.16 * u.pressScan) * distFade;
        }
    }

    float horizon = exp(-abs(rd.y + 0.05) * 14.0);
    col += mix(float3(0.05, 0.06, 0.08), accent, 0.22) * horizon * 0.08;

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

    col += accent * min(glowAccum * (0.09 + 0.28 * u.pressScan + 0.14 * u.copyMorph + 0.12 * u.inputFocused), 0.28);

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
            float3 lp = pos - float3(0.0, CMD_Y, -0.024 * s - u.pressCmd * 0.14);
            float3 sc = mix(float3(0.018, 0.025, 0.036), col * 0.52, 0.28) * (0.62 + 0.62 * ndl);
            sc += mix(accent, brightIce, 0.25) * fres * (0.58 + 0.95 * u.copyMorph + 0.70 * u.pressCmd);
            sc += float3(0.82, 0.92, 0.98) * spec * 0.36;

            float sweepX = (lp.x / s) - mix(-1.25, 1.25, u.copySweep);
            float sweep = exp(-sweepX * sweepX * 14.0) * smoothstep(0.0, 0.08, u.copySweep) * (1.0 - smoothstep(0.92, 1.0, u.copySweep));
            sc += mix(accent, brightIce, 0.4) * sweep * 0.42 * frontMask;

            float2 innerBox = abs(lp.xy / s) - float2(0.840, 0.102);
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.056;
            sc += mix(float3(0.42, 0.50, 0.60), accent, 0.45 + 0.55 * u.copyMorph) * smoothstep(0.010, 0.0, abs(innerEdge)) * frontMask * (0.42 + 0.60 * u.copyMorph);

            if (frontMask > 0.01) {
                float2 iconLocal = (lp.xy / s) - float2(0.75, 0.0);
                float iconAlpha = evaluateCopyCheckIcon(iconLocal, u.copyMorph);
                float3 iconCol = mix(float3(0.66, 0.72, 0.80), mix(accent, brightIce, 0.35), u.copyMorph);
                sc = mix(sc, iconCol, iconAlpha * frontMask);
            }
            sc += accent * u.pressCmd * 0.10;
            col = sc;
        } else if (matId < 1.5) {
            // Primary button (Scan QR / Confirm Pair)
            float baseY = (u.mode < 0.5) ? SCAN_Y : -0.52;
            float3 lp = pos - float3(0.0, baseY, -0.026 * s - u.pressScan * 0.20);
            float3 bc = mix(float3(0.032, 0.048, 0.068), col * 0.85, 0.42) * (0.58 + 0.72 * ndl);
            bc += mix(accent, brightIce, 0.35) * fres * (0.95 + 0.95 * u.pressScan);
            bc += float3(0.86, 0.94, 0.99) * spec * 0.65;

            float sheenCoord = (lp.x * 0.65 - lp.y * 0.45) - (fmod(t * 0.75, 4.2) - 2.1);
            float sheen = exp(-sheenCoord * sheenCoord * 16.0) * frontMask;
            bc += brightIce * sheen * (0.12 + 0.26 * u.pressScan);

            float2 halfB = (u.mode < 0.5) ? float2(0.825, 0.125) : float2(0.825, 0.112);
            float2 innerBox = abs(lp.xy / s) - halfB;
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.072;
            bc += mix(accent, brightIce, 0.45) * smoothstep(0.011, 0.0, abs(innerEdge)) * frontMask * (0.42 + 0.65 * u.pressScan);

            if (u.mode < 0.5) {
                float brackets = cornerBrackets(lp.xy / s, float2(0.850, 0.150), 0.14, 0.018) * frontMask;
                bc += mix(accent, brightIce, 0.35) * brackets * (0.85 + 0.65 * u.pressScan);
            }
            bc += accent * u.pressScan * 0.16;
            col = bc;
        } else if (matId < 2.5) {
            // Paste pair link input box
            float3 lp = pos - float3(INPUT_X * s, ROW_Y, -0.040 * s);
            float3 ic = mix(float3(0.012, 0.017, 0.025), col * 0.42, 0.22) * (0.65 + 0.55 * ndl);
            ic += mix(float3(0.45, 0.54, 0.64), accent, 0.25 + 0.75 * u.inputFocused) * fres * (0.48 + 0.75 * u.inputFocused);
            float2 innerBox = abs(lp.xy / s) - float2(0.500, 0.100);
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.052;
            ic += mix(float3(0.38, 0.46, 0.56), accent, u.inputFocused) * smoothstep(0.010, 0.0, abs(innerEdge)) * frontMask * (0.38 + 0.58 * u.inputFocused);
            col = ic;
        } else if (matId < 3.5) {
            // Connect button
            float3 lp = pos - float3(CONN_X * s, ROW_Y, -0.046 * s - u.pressConnect * 0.14);
            float3 cc = mix(float3(0.024, 0.036, 0.050), col * 0.58, 0.30) * (0.62 + 0.64 * ndl);
            cc += mix(accent, brightIce, 0.28) * fres * (0.62 + 0.85 * u.pressConnect);
            cc += float3(0.84, 0.92, 0.98) * spec * 0.42;
            float2 innerBox = abs(lp.xy / s) - float2(0.205, 0.100);
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.052;
            cc += mix(float3(0.46, 0.56, 0.66), accent, 0.48 + 0.52 * u.pressConnect) * smoothstep(0.010, 0.0, abs(innerEdge)) * frontMask * (0.40 + 0.55 * u.pressConnect);
            col = cc;
        } else if (matId < 4.5) {
            // Scan network / Scan again button
            float3 lc = (u.mode < 0.5)
                ? float3(0.0, LAN_Y, -0.044 * s - u.pressLan * 0.14)
                : float3(-0.50 * s, -0.78, -0.046 * s - u.pressLan * 0.14);
            float3 lp = pos - lc;
            float3 lcCol = mix(float3(0.016, 0.023, 0.034), col * 0.45, 0.24) * (0.64 + 0.56 * ndl);
            lcCol += mix(float3(0.50, 0.60, 0.70), accent, 0.35 + 0.55 * u.pressLan) * fres * (0.48 + 0.70 * u.pressLan);
            float2 hb = (u.mode < 0.5) ? float2(0.842, 0.094) : float2(0.302, 0.092);
            float2 innerBox = abs(lp.xy / s) - hb;
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.054;
            lcCol += float3(0.45, 0.54, 0.64) * smoothstep(0.010, 0.0, abs(innerEdge)) * frontMask * (0.35 + 0.45 * u.pressLan);
            col = lcCol;
        } else if (matId < 5.5) {
            // Live QR Camera viewport frame
            float3 lp = pos - float3(0.0, SCAN_FRAME_Y, -0.046 * s);
            float3 fc = float3(0.020, 0.028, 0.038);
            fc += mix(accent, brightIce, 0.3) * fres * 0.88;
            if (frontMask > 0.01) {
                float2 innerB = float2(0.75, 0.63);
                float innerR = 0.07;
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
                    float laser = exp(-abs(lp.y / s - scanY) * 28.0) * smoothstep(0.76, 0.60, abs(lp.x / s));
                    fc += mix(accent, brightIce, 0.4) * laser * (u.hasCameraFrame > 0.5 ? 0.68 : 0.32);
                    float reticle = cornerBrackets(lp.xy / s, float2(0.62, 0.52), 0.16, 0.014);
                    fc += mix(accent, brightIce, 0.38) * reticle * 0.92;
                }
            }
            col = fc;
        } else if (matId < 6.5) {
            // Cancel / Back pill
            float3 lc = (u.mode < 1.5)
                ? float3(0.0, CANCEL_Y, -0.046 * s - u.pressCancel * 0.14)
                : (u.mode < 2.5 ? float3(0.0, -0.92, -0.044 * s - u.pressCancel * 0.14) : float3(0.50 * s, -0.78, -0.046 * s - u.pressCancel * 0.14));
            float3 lp = pos - lc;
            float3 cCol = mix(float3(0.016, 0.022, 0.032), col * 0.42, 0.24) * (0.64 + 0.55 * ndl);
            cCol += mix(float3(0.55, 0.64, 0.74), accent, 0.35 + 0.55 * u.pressCancel) * fres * (0.52 + 0.65 * u.pressCancel);
            float2 hb = (u.mode < 2.5) ? float2(0.562, 0.088) : float2(0.302, 0.092);
            float2 innerBox = abs(lp.xy / s) - hb;
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.056;
            cCol += float3(0.52, 0.60, 0.68) * smoothstep(0.010, 0.0, abs(innerEdge)) * frontMask * 0.42;
            col = cCol;
        } else {
            // Confirm host card (7) or LAN results card (8)
            float baseY = (matId < 7.5) ? 0.28 : 0.18;
            float3 lp = pos - float3(0.0, baseY, -0.050 * s);
            float3 cardCol = mix(float3(0.020, 0.028, 0.040), col * 0.52, 0.28) * (0.62 + 0.58 * ndl);
            cardCol += mix(accent, brightIce, 0.30) * fres * 0.78;
            float2 hb = (matId < 7.5) ? float2(0.822, 0.502) : float2(0.822, 0.642);
            float2 innerBox = abs(lp.xy / s) - hb;
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.075;
            cardCol += mix(accent, brightIce, 0.35) * smoothstep(0.011, 0.0, abs(innerEdge)) * frontMask * (0.48);

            // Render sculpted GPU LAN host rows inside LAN card (u.lanCount in 1..4) in UIKit points (0.0 pt drift at 1x..4x DPR)
            if (matId > 7.5 && frontMask > 0.01 && u.lanCount > 0.5) {
                int rowCount = clamp(int(u.lanCount + 0.5), 0, 4);
                float dpr = (u.dpr > 0.25) ? clamp(u.dpr, 1.0, 4.0) : 1.0;
                float2 vpPt = res / dpr;
                float scalePt = (1.92 / 5.45) * (vpPt.y * 0.5);
                float cardTopPt = vpPt.y * 0.5 - (0.18 + 0.720 * s) * scalePt;
                float cardLeftPt = vpPt.x * 0.5 - (0.900 * s) * scalePt;
                float cardWidthPt = (1.800 * s) * scalePt;
                float2 fragTopPt = float2(frag.x, res.y - frag.y) / dpr;
                float pxPt = 1.0 / dpr;
                for (int r = 0; r < 4; r++) {
                    if (r >= rowCount) break;
                    float2 rPos = float2(cardLeftPt + 12.0, cardTopPt + 38.0 + float(r) * 35.0);
                    float2 rSize = float2(max(cardWidthPt - 24.0, 24.0), 31.0);
                    float2 rCenter = rPos + rSize * 0.5;
                    float dRow = sdRoundBox2D(fragTopPt - rCenter, rSize * 0.5 - 8.0, 8.0);
                    float rowCov = smoothstep(pxPt, -pxPt, dRow);
                    float rowRim = smoothstep(pxPt * 1.6, 0.0, abs(dRow));
                    cardCol = mix(cardCol, float3(0.036, 0.052, 0.074), rowCov * 0.85);
                    cardCol += mix(float3(0.38, 0.48, 0.58), accent, 0.40) * rowRim * 0.45;
                }
            }
            col = cardCol;
        }
    }

    float vig = smoothstep(1.78, 0.18, length(in.uv - 0.5) * 2.0);
    col = mix(voidColor, col, 0.40 + 0.60 * vig);

    // 4. Modal Cancel GPU pill (when presented from "Pair new Mac" via pair.openNative; 0.0 pt drift at 1x..4x DPR)
    if (u.mode < 0.5 && u.showModalCancel > 0.5) {
        float dpr = (u.dpr > 0.25) ? clamp(u.dpr, 1.0, 4.0) : 1.0;
        float2 vpPt = res / dpr;
        float topInPt = clamp(u.safeAreaTopPt, 0.0, vpPt.y * 0.25);
        float rightInPt = clamp(u.safeAreaRightPt, 0.0, vpPt.x * 0.25);
        float2 pt = float2(in.uv.x, 1.0 - in.uv.y) * vpPt;
        float2 mPos = float2(vpPt.x - rightInPt - 96.0, topInPt + 10.0);
        float2 mSize = float2(80.0, 40.0);
        float2 mCenter = mPos + mSize * 0.5;
        float dModal = sdRoundBox2D(pt - mCenter, mSize * 0.5 - 12.0, 12.0);
        float aa = max(fwidth(dModal), 1.0 / dpr);
        float mA = smoothstep(aa, -aa, dModal);
        float mRim = smoothstep(aa * 1.6, 0.0, abs(dModal + aa * 0.5));
        float3 mCol = float3(0.028, 0.042, 0.060) + accent * u.pressCancel * 0.14;
        mCol += mix(float3(0.52, 0.60, 0.68), accent, 0.40) * mRim * 0.68;
        col = mix(col, mCol, mA * 0.94);
    }

    // 5. Crisp full-screen dynamic CoreText HUD overlay (Psionic Sans + Psionic Mono)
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

// ---- Coax 4-Target Slab & Instanced Tiled Glyph Quad Entrypoints (#15079) ----

struct CoalesceThemeGpuGlobalsMsl {
    float4 viewport_and_dpr;
    float4 timing_and_theme;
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

struct CoalesceUi3dInstanceMsl {
    float4 rect;
    float4 clip_rect;
    float4 fill_color;
    float4 accent_color;
    float4 params;
    float4 extra;
};

struct CoalesceGlyphQuadInstanceMsl {
    float4 dst_rect;
    float4 uv_rect;
    float4 color;
    float4 clip_rect;
};

struct CoalesceSlabVaryingsMsl {
    float4 pos [[position]];
    float4 uv;
};

struct CoalesceGlyphVaryingsMsl {
    float4 pos [[position]];
    float4 uv;
    float4 color;
    float4 clip_rect;
};

vertex CoalesceSlabVaryingsMsl coalescePairSlabVertex(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant CoalesceThemeGpuGlobalsMsl& g [[buffer(0)]],
    device const CoalesceUi3dInstanceMsl* instances [[buffer(1)]]
) {
    CoalesceUi3dInstanceMsl inst = instances[iid];
    float dpr = clamp(g.viewport_and_dpr.z, 1.0, 4.0);
    float vw = max(g.viewport_and_dpr.x / dpr, 1.0);
    float vh = max(g.viewport_and_dpr.y / dpr, 1.0);
    float ux = (vid == 1u || vid == 4u || vid == 5u) ? 1.0 : 0.0;
    float uy = (vid == 2u || vid == 3u || vid == 5u) ? 1.0 : 0.0;
    float pad = 2.0;
    float px = (inst.rect.x - pad) + ux * (inst.rect.z + pad * 2.0);
    float py = (inst.rect.y - pad) + uy * (inst.rect.w + pad * 2.0);
    CoalesceSlabVaryingsMsl out;
    out.pos = float4((px / vw) * 2.0 - 1.0, 1.0 - (py / vh) * 2.0, 0.0, 1.0);
    out.uv = float4(px, py, float(iid), inst.params.w);
    return out;
}

fragment float4 coalescePairSlabFragment(
    CoalesceSlabVaryingsMsl in [[stage_in]],
    constant CoalesceThemeGpuGlobalsMsl& g [[buffer(0)]],
    device const CoalesceUi3dInstanceMsl* instances [[buffer(1)]]
) {
    uint idx = uint(max(in.uv.z, 0.0) + 0.5);
    CoalesceUi3dInstanceMsl inst = instances[idx];
    float2 pt = in.uv.xy;
    if (pt.x < inst.clip_rect.x || pt.x > inst.clip_rect.z || pt.y < inst.clip_rect.y || pt.y > inst.clip_rect.w) {
        return float4(0.0);
    }
    float dpr = clamp(g.viewport_and_dpr.z, 1.0, 4.0);
    float aa = clamp(0.85 / dpr, 0.25, 0.95);
    float2 he = max(inst.rect.zw, float2(2.0)) * 0.5;
    float2 center = inst.rect.xy + he;
    float r = clamp(inst.params.x, 0.0, min(he.x, he.y));
    float sdf = sdRoundBox2D(pt - center, he - r, r);
    float cov = 1.0 - smoothstep(-aa, aa, sdf);
    if (cov <= 0.0001) return float4(0.0);
    float rim = 1.0 - smoothstep(-aa, aa, abs(sdf + 0.75) - 0.65);
    float3 rgb = mix(inst.fill_color.rgb, inst.accent_color.rgb, clamp(rim * inst.extra.z * 0.35, 0.0, 1.0));
    float a = clamp(cov * inst.fill_color.a, 0.0, 1.0);
    return float4(rgb * a, a);
}

vertex CoalesceGlyphVaryingsMsl coalesceGlyphQuadVertex(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant CoalesceThemeGpuGlobalsMsl& g [[buffer(0)]],
    device const CoalesceGlyphQuadInstanceMsl* quads [[buffer(1)]]
) {
    CoalesceGlyphQuadInstanceMsl q = quads[iid];
    float dpr = clamp(g.viewport_and_dpr.z, 1.0, 4.0);
    float vw = max(g.viewport_and_dpr.x / dpr, 1.0);
    float vh = max(g.viewport_and_dpr.y / dpr, 1.0);
    float ux = (vid == 1u || vid == 4u || vid == 5u) ? 1.0 : 0.0;
    float uy = (vid == 2u || vid == 3u || vid == 5u) ? 1.0 : 0.0;
    float px = q.dst_rect.x + ux * q.dst_rect.z;
    float py = q.dst_rect.y + uy * q.dst_rect.w;
    float u = mix(q.uv_rect.x, q.uv_rect.z, ux);
    float v = mix(q.uv_rect.y, q.uv_rect.w, uy);
    CoalesceGlyphVaryingsMsl out;
    out.pos = float4((px / vw) * 2.0 - 1.0, 1.0 - (py / vh) * 2.0, 0.0, 1.0);
    out.uv = float4(u, v, px, py);
    out.color = q.color;
    out.clip_rect = q.clip_rect;
    return out;
}

fragment float4 coalesceGlyphQuadFragment(
    CoalesceGlyphVaryingsMsl in [[stage_in]],
    texture2d<float, access::sample> atlasTex [[texture(0)]]
) {
    constexpr sampler atlasSampler(filter::linear, address::clamp_to_edge);
    if (in.uv.z < in.clip_rect.x || in.uv.z > in.clip_rect.z || in.uv.w < in.clip_rect.y || in.uv.w > in.clip_rect.w) {
        return float4(0.0);
    }
    float4 texel = atlasTex.sample(atlasSampler, in.uv.xy);
    float a = clamp(texel.a * in.color.a, 0.0, 1.0);
    if (a <= 0.0001) return float4(0.0);
    float3 tint = in.color.rgb * select(float3(1.0), texel.rgb, texel.rgb > float3(0.0));
    return float4(clamp(tint * a, float3(0.0), float3(a)), a);
}
