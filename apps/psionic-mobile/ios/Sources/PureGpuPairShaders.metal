#include <metal_stdlib>
using namespace metal;

struct PureGpuPairUniforms {
    float2 resolution;
    float time;
    float press;          // Scan QR button spring press
    float cmdPress;       // "$ psi pair" command strip spring press
    float manualPress;    // "More options" secondary button spring press
    float copyMorph;      // 0 = copy icon, 1 = checkmark
    float copySweep;      // 0..1 shimmer sweep across command strip
    float waveTime;       // expanding grid shockwave elapsed sec
    float waveActive;     // 0 or 1
    float accentR;
    float accentG;
    float accentB;
    float reducedMotion;
    float buttonScale;
    float exitFade;
    float scannerOpen;    // 0 = Pair HUD, 1 = live QR camera viewport
    float hasCameraFrame; // 1 when CVMetalTextureCache frame is bound
    float scanLinePos;    // 0..1 laser scanline progress
    float cameraAspect;   // video frame width / height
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

// All widgets are rock-solid & flat-facing (zero rotation, zero wobble, zero bob).
static inline float3 toStationaryLocal(float3 p, float baseY, float press, float pressTravel) {
    return p - float3(0.0, baseY, -press * pressTravel);
}

// Shared constants with Swift PureGpuPairViewController.projectedWidgetRect.
constant float CMD_Y    =  0.48;
constant float SCAN_Y   =  0.00;
constant float MANUAL_Y = -0.50;
constant float CANCEL_Y = -0.78;
constant float PANEL_HALF_W = 0.86;

// Returns (distance, materialId):
// 0 = "$ psi pair" command strip
// 1 = "Scan QR" primary 3D button
// 2 = "More options" secondary 3D button
// 3 = QR scanner 3D frame (when scannerOpen > 0.5)
// 4 = "Cancel" button (when scannerOpen > 0.5)
static inline float2 mapHud(float3 p, constant PureGpuPairUniforms& u) {
    float s = max(u.buttonScale, 0.5);

    if (u.scannerOpen > 0.5) {
        float3 lpFrame = toStationaryLocal(p, 0.16, 0.0, 0.0);
        float dFrame = sdRoundBox3D(lpFrame / s, float3(0.84, 0.84, 0.045), 0.11) * s;

        float3 lpCancel = toStationaryLocal(p, CANCEL_Y, u.manualPress, 0.16);
        float dCancel = sdRoundBox3D(lpCancel / s, float3(0.60, 0.155, 0.048), 0.085) * s;

        return (dFrame < dCancel) ? float2(dFrame, 3.0) : float2(dCancel, 4.0);
    }

    float3 lpCmd = toStationaryLocal(p, CMD_Y, u.cmdPress, 0.14);
    float dCmd = sdRoundBox3D(lpCmd / s, float3(PANEL_HALF_W, 0.165, 0.046), 0.070) * s;

    float3 lpScan = toStationaryLocal(p, SCAN_Y, u.press, 0.22);
    float dScan = sdRoundBox3D(lpScan / s, float3(PANEL_HALF_W, 0.210, 0.068), 0.095) * s;

    float3 lpMan = toStationaryLocal(p, MANUAL_Y, u.manualPress, 0.14);
    float dMan = sdRoundBox3D(lpMan / s, float3(PANEL_HALF_W, 0.155, 0.046), 0.070) * s;

    float2 res = float2(dCmd, 0.0);
    if (dScan < res.x) res = float2(dScan, 1.0);
    if (dMan < res.x) res = float2(dMan, 2.0);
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

// Crisp corner L-bracket mask inside a rounded rect box.
static inline float cornerBrackets(float2 lp, float2 halfBox, float armLen, float thick) {
    float2 q = abs(lp);
    float onVert = smoothstep(thick, 0.0, abs(q.x - halfBox.x)) * step(halfBox.y - armLen, q.y) * step(q.y, halfBox.y + thick);
    float onHorz = smoothstep(thick, 0.0, abs(q.y - halfBox.y)) * step(halfBox.x - armLen, q.x) * step(q.x, halfBox.x + thick);
    return max(onVert, onHorz);
}

fragment float4 pureGpuPairFragment(
    PairVertexOut in [[stage_in]],
    constant PureGpuPairUniforms& u [[buffer(0)]],
    texture2d<float, access::sample> cmdLabelTex [[texture(0)]],
    texture2d<float, access::sample> scanLabelTex [[texture(1)]],
    texture2d<float, access::sample> manualLabelTex [[texture(2)]],
    texture2d<float, access::sample> cancelLabelTex [[texture(3)]],
    texture2d<float, access::sample> camFallbackTex [[texture(4)]],
    texture2d<float, access::sample> cameraFeedTex [[texture(5)]]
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

    // Locked, rock-solid right-handed camera matching Swift hit-testing 1:1.
    float3 ro = float3(0.0, 0.28, 5.45);
    float3 ta = float3(0.0, 0.00, 0.0);
    float3 forward = normalize(ta - ro);
    float3 right = normalize(cross(forward, float3(0.0, 1.0, 0.0)));
    float3 up = cross(right, forward);
    float3 rd = normalize(p.x * right + p.y * up + 1.92 * forward);

    float3 col = voidColor;

    // 1. Calm Psionic ice-blue atmospheric sky
    float skyGlow = exp(-pow(max(rd.y + 0.02, 0.0) * 2.5, 2.0));
    float centerGlow = exp(-length(p * float2(0.72, 1.15)) * 1.40);
    col += mix(deepBlue, accent, 0.26) * (skyGlow * 0.16 + centerGlow * (0.20 + 0.24 * u.press));

    // 2. Crisp 3D perspective receding horizon grid (y = -1.24)
    const float planeY = -1.24;
    if (rd.y < -0.002) {
        float tp = (planeY - ro.y) / rd.y;
        if (tp > 0.0 && tp < 54.0) {
            float3 gp = ro + rd * tp;
            float2 gridUv = gp.xz * 0.72;
            gridUv.y += t * 0.24;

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
            col += accent * pool * (0.14 + 0.32 * u.press) * distFade;
        }
    }

    float horizon = exp(-abs(rd.y + 0.05) * 14.0);
    col += mix(deepBlue, accent, 0.42) * horizon * 0.24;

    float2 mUv = p * 5.2 + float2(0.0, t * 0.015);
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

    // 3. Raymarch stationary 3D HUD stack
    float dist = 0.0;
    float matId = -1.0;
    float glowAccum = 0.0;
    bool hit = false;

    for (int i = 0; i < 64; i++) {
        float3 pos = ro + rd * dist;
        float2 resD = mapHud(pos, u);
        float glowWt = (resD.y == 1.0 || resD.y == 3.0) ? 0.0026 : 0.0012;
        glowAccum += glowWt / (0.048 + abs(resD.x));
        if (resD.x < 0.0018) {
            hit = true;
            matId = resD.y;
            break;
        }
        dist += max(resD.x, 0.0);
        if (dist > 9.5) break;
    }

    col += accent * min(glowAccum * (0.26 + 0.42 * u.press + 0.24 * u.copyMorph), 0.58);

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
            // === Widget 0: "$ psi pair" recessed command strip ===
            float3 lp = toStationaryLocal(pos, CMD_Y, u.cmdPress, 0.14);
            float3 stripCol = mix(float3(0.018, 0.025, 0.036), col * 0.52, 0.28) * (0.62 + 0.62 * ndl);
            stripCol += mix(accent, brightIce, 0.25) * fres * (0.58 + 0.95 * u.copyMorph + 0.70 * u.cmdPress);
            stripCol += float3(0.82, 0.92, 0.98) * spec * 0.36;

            float sweepX = (lp.x / s) - mix(-1.25, 1.25, u.copySweep);
            float sweep = exp(-sweepX * sweepX * 14.0) * smoothstep(0.0, 0.08, u.copySweep) * (1.0 - smoothstep(0.92, 1.0, u.copySweep));
            stripCol += mix(accent, brightIce, 0.4) * sweep * 0.42 * frontMask;

            float2 innerBox = abs(lp.xy / s) - float2(0.825, 0.132);
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.056;
            float lineMask = smoothstep(0.010, 0.0, abs(innerEdge)) * frontMask;
            stripCol += mix(float3(0.42, 0.50, 0.60), accent, 0.45 + 0.55 * u.copyMorph) * lineMask * (0.42 + 0.60 * u.copyMorph);

            if (frontMask > 0.01) {
                float2 cmdHalf = float2(PANEL_HALF_W, 0.172) * s;
                float2 textUv = float2(lp.x / (2.0 * cmdHalf.x) + 0.5, 0.5 - lp.y / (2.0 * cmdHalf.y));
                if (textUv.x >= 0.0 && textUv.x <= 1.0 && textUv.y >= 0.0 && textUv.y <= 1.0) {
                    float4 texSample = cmdLabelTex.sample(texSampler, textUv);
                    float3 monoInk = mix(texSample.rgb, brightIce, sweep * 0.55);
                    stripCol = mix(stripCol, monoInk, texSample.a * frontMask);
                }

                float2 iconLocal = (lp.xy / s) - float2(0.70, 0.0);
                float iconAlpha = evaluateCopyCheckIcon(iconLocal, u.copyMorph);
                float3 iconCol = mix(float3(0.66, 0.72, 0.80), mix(accent, brightIce, 0.35), u.copyMorph);
                stripCol = mix(stripCol, iconCol, iconAlpha * frontMask);
            }
            stripCol += accent * u.cmdPress * 0.10;
            col = stripCol;
        } else if (matId < 1.5) {
            // === Widget 1: Primary 3D "Scan QR" Button with L-brackets ===
            float3 lp = toStationaryLocal(pos, SCAN_Y, u.press, 0.22);
            float3 btnCol = mix(float3(0.032, 0.048, 0.068), col * 0.85, 0.42) * (0.58 + 0.72 * ndl);
            btnCol += mix(accent, brightIce, 0.35) * fres * (0.95 + 0.95 * u.press);
            btnCol += float3(0.86, 0.94, 0.99) * spec * 0.65;

            float sheenCoord = (lp.x * 0.65 - lp.y * 0.45) - (fmod(t * 0.75, 4.2) - 2.1);
            float sheen = exp(-sheenCoord * sheenCoord * 16.0) * frontMask;
            btnCol += brightIce * sheen * (0.12 + 0.26 * u.press);

            float2 innerBox = abs(lp.xy / s) - float2(0.82, 0.178);
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.075;
            float lineMask = smoothstep(0.011, 0.0, abs(innerEdge)) * frontMask;
            btnCol += mix(accent, brightIce, 0.45) * lineMask * (0.42 + 0.65 * u.press);

            // Signature Psionic corner L-brackets
            float brackets = cornerBrackets(lp.xy / s, float2(0.825, 0.185), 0.14, 0.018) * frontMask;
            btnCol += mix(accent, brightIce, 0.35) * brackets * (0.85 + 0.65 * u.press);

            if (frontMask > 0.01) {
                float2 labelHalf = float2(PANEL_HALF_W, 0.22) * s;
                float2 textUv = float2(lp.x / (2.0 * labelHalf.x) + 0.5, 0.5 - lp.y / (2.0 * labelHalf.y));
                if (textUv.x >= 0.0 && textUv.x <= 1.0 && textUv.y >= 0.0 && textUv.y <= 1.0) {
                    float alpha = scanLabelTex.sample(texSampler, textUv).a;
                    float3 textCol = mix(float3(0.96, 0.97, 0.99), brightIce, 0.28 * u.press + sheen * 0.45);
                    btnCol = mix(btnCol, textCol, alpha * frontMask);
                }
            }
            btnCol += accent * u.press * 0.16;
            col = btnCol;
        } else if (matId < 2.5) {
            // === Widget 2: Secondary 3D "More options" Button ===
            float3 lp = toStationaryLocal(pos, MANUAL_Y, u.manualPress, 0.14);
            float3 manCol = mix(float3(0.016, 0.022, 0.032), col * 0.45, 0.25) * (0.65 + 0.55 * ndl);
            manCol += mix(float3(0.50, 0.60, 0.70), accent, 0.35) * fres * (0.48 + 0.65 * u.manualPress);
            manCol += float3(0.82, 0.90, 0.96) * spec * 0.28;

            float2 innerBox = abs(lp.xy / s) - float2(0.825, 0.125);
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.056;
            float lineMask = smoothstep(0.010, 0.0, abs(innerEdge)) * frontMask;
            manCol += float3(0.45, 0.54, 0.64) * lineMask * (0.35 + 0.45 * u.manualPress);

            if (frontMask > 0.01) {
                float2 labelHalf = float2(PANEL_HALF_W, 0.165) * s;
                float2 textUv = float2(lp.x / (2.0 * labelHalf.x) + 0.5, 0.5 - lp.y / (2.0 * labelHalf.y));
                if (textUv.x >= 0.0 && textUv.x <= 1.0 && textUv.y >= 0.0 && textUv.y <= 1.0) {
                    float alpha = manualLabelTex.sample(texSampler, textUv).a;
                    manCol = mix(manCol, float3(0.82, 0.87, 0.92), alpha * frontMask);
                }
            }
            manCol += accent * u.manualPress * 0.08;
            col = manCol;
        } else if (matId < 3.5) {
            // === Widget 3: Zero-Copy Live QR Camera Viewport ===
            float3 lp = toStationaryLocal(pos, 0.16, 0.0, 0.0);
            float3 frameCol = float3(0.020, 0.028, 0.038);
            frameCol += mix(accent, brightIce, 0.3) * fres * 0.88;

            if (frontMask > 0.01) {
                float2 viewHalf = float2(0.76, 0.76) * s;
                float2 fuv = float2(lp.x / (2.0 * viewHalf.x) + 0.5, 0.5 - lp.y / (2.0 * viewHalf.y));
                float dInner = sdRoundBox2D(lp.xy / s, float2(0.76, 0.76), 0.07);
                if (dInner < 0.0) {
                    if (u.hasCameraFrame > 0.5) {
                        // Aspect-fill sample from live CVMetalTextureCache BGRA feed
                        float2 camUv = fuv - 0.5;
                        float ca = max(u.cameraAspect, 0.25);
                        if (ca > 1.0) camUv.x /= ca;
                        else camUv.y *= ca;
                        camUv += 0.5;
                        float3 feed = cameraFeedTex.sample(texSampler, clamp(camUv, 0.0, 1.0)).rgb;
                        // Subtle cool darklit grade so reticle pops crisply
                        feed = mix(feed, feed * float3(0.88, 0.96, 1.04), 0.35);
                        frameCol = feed;
                    } else {
                        // Clean fallback texture (Simulator / camera unavailable)
                        float2 fallbackUv = float2(fuv.x, fuv.y);
                        float4 fb = camFallbackTex.sample(texSampler, clamp(fallbackUv, 0.0, 1.0));
                        frameCol = mix(float3(0.022, 0.032, 0.044), fb.rgb, fb.a);
                    }

                    // Animated #6bc3d8 scanning laser line
                    float scanY = mix(-0.62, 0.62, u.scanLinePos);
                    float laser = exp(-abs(lp.y / s - scanY) * 28.0) * smoothstep(0.68, 0.55, abs(lp.x / s));
                    frameCol += mix(accent, brightIce, 0.4) * laser * (u.hasCameraFrame > 0.5 ? 0.72 : 0.32);

                    // Crisp 3D corner reticle ticks inside viewport
                    float reticle = cornerBrackets(lp.xy / s, float2(0.64, 0.64), 0.16, 0.014);
                    frameCol += mix(accent, brightIce, 0.38) * reticle * 0.92;
                }
            }
            col = frameCol;
        } else {
            // === Widget 4: "Cancel" Button (scanner mode) ===
            float3 lp = toStationaryLocal(pos, CANCEL_Y, u.manualPress, 0.16);
            float3 cCol = mix(float3(0.018, 0.024, 0.034), col * 0.45, 0.25) * (0.65 + 0.55 * ndl);
            cCol += mix(float3(0.55, 0.64, 0.74), accent, 0.35) * fres * (0.55 + 0.65 * u.manualPress);

            float2 innerBox = abs(lp.xy / s) - float2(0.565, 0.125);
            float innerEdge = length(max(innerBox, 0.0)) + min(max(innerBox.x, innerBox.y), 0.0) - 0.065;
            float lineMask = smoothstep(0.010, 0.0, abs(innerEdge)) * frontMask;
            cCol += float3(0.52, 0.60, 0.68) * lineMask * 0.42;

            if (frontMask > 0.01) {
                float2 labelHalf = float2(0.60, 0.165) * s;
                float2 textUv = float2(lp.x / (2.0 * labelHalf.x) + 0.5, 0.5 - lp.y / (2.0 * labelHalf.y));
                if (textUv.x >= 0.0 && textUv.x <= 1.0 && textUv.y >= 0.0 && textUv.y <= 1.0) {
                    float alpha = cancelLabelTex.sample(texSampler, textUv).a;
                    cCol = mix(cCol, float3(0.92, 0.95, 0.98), alpha * frontMask);
                }
            }
            col = cCol;
        }
    }

    float vig = smoothstep(1.78, 0.18, length(in.uv - 0.5) * 2.0);
    col = mix(voidColor, col, 0.38 + 0.62 * vig);
    col *= clamp(1.0 - u.exitFade, 0.0, 1.0);

    float dither = (pHash21(frag + fract(u.time)) - 0.5) / 255.0;
    col = max(col + dither, float3(0.0));

    return float4(col, 1.0);
}
