/**
 * Gate 2 Challenger Shard C4 Regression Suite (`#15079` & `#15080`, `SPEC.md` §2.4):
 *   1. 3D camera projection & hit-box drift between `PureGpuPairShaders.metal` (`mapHud` Pass 1)
 *      and `ui3d/layout.coax` / `PureGpuSceneWebHost.ts` (`compute_pair_scene_layout` Pass 2):
 *      - `Scanner` (`mode == 1`) `cancel_btn` (`cy = -0.92` vs `-0.82` -> `24.9 pt` top-edge drift)
 *        and `qr_frame` (`cy = 0.24, hy = 0.74` vs `0.16, 0.86`).
 *      - Inward `sdChamferBox3D(p, b, ch)` outer bounds (`b`) vs `layout_make_box` `+ r` outward
 *        inflation (`13.2`–`20.9 pt` excess width/height across `Home` controls & `InputAirlock`).
 *   2. `slab.coax` (`slab_encode_header_bytes`) zeroing out `InputAirlockRect` geometry
 *      (`bytes 32..56`: `x_pt`, `y_pt`, `w_pt`, `h_pt`, `corner_radius_pt`, `font_size_pt`),
 *      breaking wire parity with C11 `GpuDrawSlabHeader` and TS `packGpuDrawSlabHeader`, while
 *      `slab_verify_header_bytes` / `verifyGpuDrawSlabHeader` accept `0x0` (`font_size_pt = 0`)
 *      visible airlock headers that violate `gpu_airlock_rect_valid`.
 *   3. Non-finite (`NaN` / `+-Infinity` / `1e20`) traps (`SIGABRT` `cast out of range`) and
 *      poisoned spring loops across `motion.coax` (`quantize_shift`, `spring_step`),
 *      `zeratul_scene.coax` (`zeratul_step_and_build_slab`), and `PureGpuSceneWebHost.ts`
 *      (`quantizeShift`, `stepSpring1D`).
 *   4. `coalesce-ui3d-demo.coax` / `coalesce-ui3d-bridge.{h,c}` (`cui3d_bridge_zeratul_scroll_target_top`)
 *      4th-parameter mix-up forwarding `prev_total_h_px` into `scroll_compute_target_top`'s
 *      `keyboard_inset_px`, overshooting bottom scroll by `viewport_h_px - 1` (`5059` vs `4460`).
 *   5. Dictation `-1` rejection draft wipe (`coalesce-ui3d-jni.c` `nativeZeratulApplyDictationRange`
 *      & `PureGpuZeratulViewController.swift` `applyDictationAtSelection`), Android Zeratul Vulkan
 *      24-instance truncation (`nativeVulkanSubmitZeratulFrame` dropping Composer & Send/Voice
 *      instances `24..33`), and `PureGpuZeratulHost.kt` approval broker slot aliasing on settle+remove.
 */
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  GPU_AIRLOCK_FOCUSED,
  GPU_AIRLOCK_VISIBLE,
  PureGpuPairSceneController,
  isSpringSettled,
  packGpuDrawSlabHeader,
  quantizeShift,
  stepSpring1D,
  verifyGpuDrawSlabHeader,
  type Spring1DState
} from "../../ui/src/gpu/PureGpuSceneWebHost.ts"
import { resolveThemeGpuGlobals } from "../../ui/src/gpu/ThemeUniforms.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../../..")
const COAX_BIN = path.join(REPO_ROOT, "vendor/coax/coax/bin/coax")
const IOS_DIR = path.join(REPO_ROOT, "apps/psionic-mobile/ios")
const BRIDGE_C = path.join(IOS_DIR, "coalesce-ui3d-bridge.c")
const GEN_DIR = path.join(IOS_DIR, "Generated")
const GEN_DEMO_C = path.join(GEN_DIR, "coalesce_ui3d_demo.c")
const PAIR_METAL_PATH = path.join(IOS_DIR, "Sources/PureGpuPairShaders.metal")
const PAIR_VC_SWIFT_PATH = path.join(IOS_DIR, "Sources/PureGpuPairViewController.swift")
const ZERATUL_VC_SWIFT_PATH = path.join(IOS_DIR, "Sources/PureGpuZeratulViewController.swift")
const JNI_C_PATH = path.join(
  REPO_ROOT,
  "apps/psionic-mobile/android/app/src/main/cpp/coalesce-ui3d-jni.c"
)
const ZERATUL_KT_PATH = path.join(
  REPO_ROOT,
  "apps/psionic-mobile/android/app/src/main/java/com/openagents/psioniccode/PureGpuZeratulHost.kt"
)
const DEMO_COAX_PATH = path.join(REPO_ROOT, "runtime/local/mobile/coalesce-ui3d-demo.coax")

function extractBetween(src: string, startMarker: string, endMarker: string): string {
  const s = src.indexOf(startMarker)
  if (s < 0) throw new Error(`Missing start marker: ${startMarker}`)
  const e = src.indexOf(endMarker, s)
  if (e < 0) throw new Error(`Missing end marker: ${endMarker}`)
  return src.slice(s, e)
}

describe("Challenger C4 Adversarial 3D Camera, Slab ABI, Fenwick & Zeratul Regression Suite (#15079 & #15080)", () => {
  it("1. [#15079] 3D camera projection & hit-boxes align within <= 2.5 pt of PureGpuPairShaders.metal SDF surfaces across Home and Scanner modes", () => {
    const vcSrc = fs.readFileSync(PAIR_VC_SWIFT_PATH, "utf8")
    const usesLegacyRaymarchPass1 = vcSrc.includes('"pureGpuPairFragment"')
    if (!usesLegacyRaymarchPass1) {
      expect(vcSrc).toContain("pair_slab_fs")
      return
    }

    const metalSrc = fs.readFileSync(PAIR_METAL_PATH, "utf8")
    const sdfFns = extractBetween(
      metalSrc,
      "static inline float sdRoundBox3D(",
      "static inline float sdRoundBox2D("
    )
    const mapHudSrc = extractBetween(
      metalSrc,
      "constant float PANEL_HALF_W",
      "static inline float3 calcHudNormal("
    )

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "c4-cam-diff-"))
    try {
      const probeCpp = path.join(tmpDir, "probe_cam_diff.cpp")
      fs.writeFileSync(
        probeCpp,
        [
          "#include <cmath>",
          "#include <cstdint>",
          "#include <cstdio>",
          'extern "C" {',
          '#include "coalesce-ui3d-bridge.h"',
          "}",
          "struct float2 {",
          "  float x, y;",
          "  float2() : x(0), y(0) {}",
          "  float2(float a, float b) : x(a), y(b) {}",
          "};",
          "struct float3 {",
          "  float x, y, z;",
          "  float3() : x(0), y(0), z(0) {}",
          "  float3(float a, float b, float c) : x(a), y(b), z(c) {}",
          "};",
          "static inline float3 operator-(float3 a, float3 b) { return float3(a.x - b.x, a.y - b.y, a.z - b.z); }",
          "static inline float3 operator+(float3 a, float3 b) { return float3(a.x + b.x, a.y + b.y, a.z + b.z); }",
          "static inline float3 operator*(float3 a, float s) { return float3(a.x * s, a.y * s, a.z * s); }",
          "static inline float3 operator/(float3 a, float s) { return float3(a.x / s, a.y / s, a.z / s); }",
          "static inline float3 abs(float3 v) { return float3(std::fabs(v.x), std::fabs(v.y), std::fabs(v.z)); }",
          "static inline float max(float a, float b) { return a > b ? a : b; }",
          "static inline float min(float a, float b) { return a < b ? a : b; }",
          "static inline float3 max(float3 v, float s) { return float3(max(v.x, s), max(v.y, s), max(v.z, s)); }",
          "static inline float length(float3 v) { return std::sqrt(v.x * v.x + v.y * v.y + v.z * v.z); }",
          "static inline float3 normalize(float3 v) { float l = length(v); return l > 0.0f ? (v / l) : float3(0, 0, 0); }",
          "struct PureGpuPairUniforms {",
          "  float mode;",
          "  float buttonScale;",
          "  float pressCmd;",
          "  float pressScan;",
          "  float pressConnect;",
          "  float pressLan;",
          "  float pressCancel;",
          "};",
          "#define constant const",
          sdfFns,
          mapHudSrc,
          "#undef constant",
          "static int raymarch_px(float x_pt, float y_pt, float vw, float vh, const PureGpuPairUniforms& u) {",
          "  float uv_x = x_pt / vw;",
          "  float uv_y = 1.0f - (y_pt / vh);",
          "  float px = (uv_x - 0.5f) * 2.0f * (vw / vh);",
          "  float py = (uv_y - 0.5f) * 2.0f;",
          "  float3 ro(0.0f, 0.0f, 5.45f);",
          "  float3 rd = normalize(float3(px, py, -1.92f));",
          "  float dist = 0.0f;",
          "  for (int i = 0; i < 64; i++) {",
          "    float2 d = mapHud(ro + rd * dist, u);",
          "    if (d.x < 0.0018f) return (int)(d.y + 0.5f);",
          "    dist += max(d.x, 0.0f);",
          "    if (dist > 9.5f) break;",
          "  }",
          "  return -1;",
          "}",
          "static void dump_mode(float vw, float vh, int mode) {",
          "  cui3d_pair_state_t pst = cui3d_bridge_pair_init(0, 0);",
          "  pst.mode = (uint32_t)mode;",
          "  cui3d_slab_header_t hdr;",
          "  cui3d_instance_t insts[24];",
          "  cui3d_glyph_quad_t glyphs[64];",
          "  cui3d_a11y_node_rect_t a11y[24];",
          "  uint8_t labels[1024];",
          "  uint32_t lu = 0;",
          "  cui3d_bridge_pair_step_slab(&pst, vw, vh, 3.0f, 0, 0, 0, 0, 2, 0.016f, &hdr, insts, 24, glyphs, 64, a11y, 24, labels, 1024, &lu);",
          "  float scaleBtn = vw > vh ? min(max((vw / max(vh, 1.0f)) * 0.48f, 0.62f), 0.88f) : (vw < 360.0f ? 0.72f : (vw < 430.0f ? 0.78f : 0.92f));",
          "  PureGpuPairUniforms u = { (float)mode, scaleBtn, 0, 0, 0, 0, 0 };",
          "  float minX[10], minY[10], maxX[10], maxY[10];",
          "  for (int k = 0; k < 10; k++) { minX[k] = 1e9f; minY[k] = 1e9f; maxX[k] = -1e9f; maxY[k] = -1e9f; }",
          "  for (int y = 0; y < (int)vh; y++) {",
          "    for (int x = 0; x < (int)vw; x++) {",
          "      int m = raymarch_px((float)x + 0.5f, (float)y + 0.5f, vw, vh, u);",
          "      if (m >= 0 && m < 10) {",
          "        if (x < minX[m]) minX[m] = (float)x;",
          "        if (y < minY[m]) minY[m] = (float)y;",
          "        if (x + 1 > maxX[m]) maxX[m] = (float)(x + 1);",
          "        if (y + 1 > maxY[m]) maxY[m] = (float)(y + 1);",
          "      }",
          "    }",
          "  }",
          "  if (mode == 0) {",
          '    const char* names[5] = {"cmd_strip", "scan_qr", "input_box", "connect", "lan_btn"};',
          "    for (int k = 0; k < 5; k++) {",
          "      cui3d_v4_t r = insts[k].rect;",
          '      std::printf("m0:%s:%.2f,%.2f,%.2f,%.2f:%.2f,%.2f,%.2f,%.2f\\n", names[k], minX[k], minY[k], maxX[k] - minX[k], maxY[k] - minY[k], r.x, r.y, r.z, r.w);',
          "    }",
          "  } else if (mode == 1) {",
          "    const int mats[2] = {5, 6};",
          '    const char* names[2] = {"qr_frame", "cancel_btn"};',
          "    for (int i = 0; i < 2; i++) {",
          "      int m = mats[i];",
          "      cui3d_v4_t r = insts[i].rect;",
          '      std::printf("m1:%s:%.2f,%.2f,%.2f,%.2f:%.2f,%.2f,%.2f,%.2f\\n", names[i], minX[m], minY[m], maxX[m] - minX[m], maxY[m] - minY[m], r.x, r.y, r.z, r.w);',
          "    }",
          "  }",
          "}",
          "int main() {",
          "  dump_mode(393.0f, 852.0f, 0);",
          "  dump_mode(393.0f, 852.0f, 1);",
          "  return 0;",
          "}"
        ].join("\n")
      )

      const objBridge = path.join(tmpDir, "bridge.o")
      const objDemo = path.join(tmpDir, "demo.o")
      const bin = path.join(tmpDir, "probe_cam_diff")
      execFileSync(
        "clang",
        ["-std=c11", "-O2", `-I${IOS_DIR}`, `-I${GEN_DIR}`, "-c", BRIDGE_C, "-o", objBridge],
        { timeout: 20_000 }
      )
      execFileSync("clang", ["-std=c11", "-O2", `-I${GEN_DIR}`, "-c", GEN_DEMO_C, "-o", objDemo], {
        timeout: 20_000
      })
      execFileSync(
        "clang++",
        ["-std=c++17", "-O2", `-I${IOS_DIR}`, `-I${GEN_DIR}`, probeCpp, objBridge, objDemo, "-o", bin],
        { timeout: 20_000 }
      )

      const lines = execFileSync(bin, [], { encoding: "utf8", timeout: 15_000 })
        .trim()
        .split("\n")
      expect(lines.length).toBe(7)

      const webCtrl = new PureGpuPairSceneController({ isModal: false, reducedMotion: true })
      const globals = resolveThemeGpuGlobals({
        themeId: "psionic",
        widthPhysical: 393 * 3,
        heightPhysical: 852 * 3,
        dpr: 3,
        timeSec: 0,
        deltaSec: 0.016,
        reducedMotion: true
      })
      const homeSnap = webCtrl.stepAndBuildSlab(393, 852, 3, 0.016, globals)

      const drifts: Array<string> = []
      for (const line of lines) {
        const [modeKey, name, gpuStr, coaxStr] = line.split(":")
        const [gx, gy, gw, gh] = gpuStr!.split(",").map(Number)
        const [cx, cy, cw, ch] = coaxStr!.split(",").map(Number)
        const maxEdgeDrift = Math.max(
          Math.abs(cx! - gx!),
          Math.abs(cy! - gy!),
          Math.abs(cx! + cw! - (gx! + gw!)),
          Math.abs(cy! + ch! - (gy! + gh!))
        )
        if (maxEdgeDrift > 2.5) {
          drifts.push(
            `${modeKey}:${name} maxEdgeDrift=${maxEdgeDrift.toFixed(1)}pt (GPU=[${gx},${gy},${gw},${gh}] vs Coax=[${cx},${cy},${cw},${ch}])`
          )
        }
        if (modeKey === "m0" && name === "input_box") {
          const webEdgeDrift = Math.max(
            Math.abs(homeSnap.inputAirlock.xPt - gx!),
            Math.abs(homeSnap.inputAirlock.yPt - gy!),
            Math.abs(homeSnap.inputAirlock.wPt - gw!),
            Math.abs(homeSnap.inputAirlock.hPt - gh!)
          )
          if (webEdgeDrift > 2.5) {
            drifts.push(`web:inputAirlock drift=${webEdgeDrift.toFixed(1)}pt`)
          }
        }
      }

      expect(drifts, `3D camera/hit-box drift exceeded 2.5 pt:\n${drifts.join("\n")}`).toEqual([])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("2. [#15079] slab_encode_header_bytes preserves InputAirlockRect geometry (bytes 32..56) and header verifiers reject 0x0 visible airlocks", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "c4-slab-hdr-"))
    try {
      const coaxProbe = path.join(tmpDir, "slab_probe.coax")
      fs.writeFileSync(
        coaxProbe,
        [
          '#load "@coax/ui3d/slab.coax";',
          "",
          "c4_encode_test_header :: (out64: [] u8) -> bool #export_c #effects(writes, traps) {",
          "  hdr := GpuDrawSlabHeader.{",
          "    magic = GPU_SLAB_MAGIC,",
          "    version = GPU_SLAB_VERSION,",
          "    instance_count = 7,",
          "    glyph_count = 12,",
          "    a11y_count = 5,",
          "    has_input_airlock = 1,",
          "    dirty_flags = 1,",
          "    frame_seq = 42,",
          "    input_airlock = InputAirlockRect.{",
          "      x_pt = 44.5,",
          "      y_pt = 492.25,",
          "      w_pt = 196.0,",
          "      h_pt = 52.0,",
          "      corner_radius_pt = 12.0,",
          "      font_size_pt = 15.0,",
          "      flags = GPU_AIRLOCK_VISIBLE | GPU_AIRLOCK_FOCUSED,",
          "      node_slot = 2",
          "    }",
          "  };",
          "  return slab_encode_header_bytes(hdr, out64);",
          "}",
          "",
          "c4_verify_header :: (raw: [] const u8) -> bool #export_c #effects(reads, traps) {",
          "  return slab_verify_header_bytes(raw, 24, 64, 24);",
          "}"
        ].join("\n")
      )

      const genH = path.join(tmpDir, "slab_probe.h")
      const genC = execFileSync(
        COAX_BIN,
        [
          "c",
          "--pkg",
          `coax=${path.join(REPO_ROOT, "vendor/coax/coax/lib")}`,
          coaxProbe,
          "--library",
          "--header",
          genH
        ],
        {
          cwd: REPO_ROOT,
          encoding: "utf8",
          timeout: 45_000,
          env: {
            ...process.env,
            COAX_SERVE: "0",
            COAX_STORE_DIR: process.env.COAX_STORE_DIR ?? path.join(tmpDir, "cxst")
          }
        }
      )
      fs.writeFileSync(path.join(tmpDir, "slab_probe.c"), genC)
      fs.writeFileSync(
        path.join(tmpDir, "main.c"),
        [
          "#include <stdint.h>",
          "#include <stdio.h>",
          "#include <string.h>",
          '#include "slab_probe.h"',
          "int main(void) {",
          "  uint8_t buf[64];",
          "  memset(buf, 0xAA, sizeof(buf));",
          "  int ok = c4_encode_test_header((coax_v_u8){buf, 64}) ? 1 : 0;",
          "  uint8_t zero_air[64];",
          "  memcpy(zero_air, buf, 64);",
          "  memset(zero_air + 32, 0, 24);",
          "  int zero_accepted = c4_verify_header((coax_rv_u8){zero_air, 64}) ? 1 : 0;",
          '  printf("%d:%d:", ok, zero_accepted);',
          "  for (int i = 0; i < 64; i++) printf(\"%02x\", buf[i]);",
          '  printf("\\n");',
          "  return 0;",
          "}"
        ].join("\n")
      )

      const bin = path.join(tmpDir, "probe_slab")
      execFileSync(
        "clang",
        ["-std=c11", "-O1", path.join(tmpDir, "main.c"), path.join(tmpDir, "slab_probe.c"), "-o", bin],
        { timeout: 20_000 }
      )
      const [okStr, zeroAcceptedStr, hexStr] = execFileSync(bin, [], {
        encoding: "utf8",
        timeout: 10_000
      })
        .trim()
        .split(":")

      expect(okStr).toBe("1")
      const tsBytes = packGpuDrawSlabHeader({
        instanceCount: 7,
        glyphCount: 12,
        a11yCount: 5,
        hasInputAirlock: true,
        dirtyFlags: 1,
        frameSeq: 42,
        inputAirlock: {
          xPt: 44.5,
          yPt: 492.25,
          wPt: 196.0,
          hPt: 52.0,
          cornerRadiusPt: 12.0,
          fontSizePt: 15.0,
          flags: GPU_AIRLOCK_VISIBLE | GPU_AIRLOCK_FOCUSED,
          nodeSlot: 2
        }
      })
      const expectedHex = Buffer.from(tsBytes).toString("hex")
      expect(hexStr).toBe(expectedHex)

      // Zeroed-geometry InputAirlockRect (w_pt=0, h_pt=0, font_size_pt=0) with has_input_airlock=1 must be rejected:
      expect(zeroAcceptedStr).toBe("0")
      const zeroAirTs = new Uint8Array(tsBytes)
      zeroAirTs.fill(0, 32, 56)
      expect(verifyGpuDrawSlabHeader(zeroAirTs)).toBe(false)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("3a. [#15079 & #15080] PureGpuSceneWebHost quantizeShift and stepSpring1D sanitize NaN and +-Infinity without stuck-dirty loops", () => {
    expect(quantizeShift(Number.NaN, 2)).toBe(0)
    expect(quantizeShift(Number.POSITIVE_INFINITY, 3)).toBe(0)
    expect(quantizeShift(Number.NEGATIVE_INFINITY, 3)).toBe(0)

    const poisonedSpring: Spring1DState = { pos: Number.NaN, vel: Number.NaN, target: 1 }
    for (let i = 0; i < 120; i += 1) {
      stepSpring1D(poisonedSpring, 1 / 60, false)
    }
    expect(Number.isFinite(poisonedSpring.pos)).toBe(true)
    expect(Number.isFinite(poisonedSpring.vel)).toBe(true)
    expect(isSpringSettled(poisonedSpring)).toBe(true)
  })

  it("3b. [#15079 & #15080] native Coax quantize_shift, spring_step, and zeratul_step_and_build_slab survive NaN and +-Infinity without SIGABRT", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "c4-nonfinite-"))
    try {
      const liveH = path.join(tmpDir, "live_demo.h")
      const liveC = execFileSync(
        COAX_BIN,
        ["c", DEMO_COAX_PATH, "--library", "--header", liveH],
        {
          cwd: REPO_ROOT,
          encoding: "utf8",
          timeout: 45_000,
          env: {
            ...process.env,
            COAX_SERVE: "0",
            COAX_STORE_DIR: process.env.COAX_STORE_DIR ?? path.join(tmpDir, "cxst")
          }
        }
      )
      fs.writeFileSync(path.join(tmpDir, "live_demo.c"), liveC)
      fs.writeFileSync(
        path.join(tmpDir, "main.c"),
        [
          "#include <math.h>",
          "#include <stdint.h>",
          "#include <stdio.h>",
          "#include <string.h>",
          '#include "coalesce-ui3d-bridge.h"',
          "int main(void) {",
          "  volatile float v_nan = NAN;",
          "  volatile float v_inf = INFINITY;",
          "  volatile float v_huge = -1.0e20f;",
          "  float q1 = cui3d_bridge_quantize_shift(v_nan, 2.0f);",
          "  float q2 = cui3d_bridge_quantize_shift(v_inf, 3.0f);",
          "  float q3 = cui3d_bridge_quantize_shift(v_huge, 3.0f);",
          "  cui3d_spring_result_t sp = cui3d_bridge_spring_step(v_nan, v_nan, 1.0f, 260.0f, 26.0f, 0.016f);",
          "  cui3d_zeratul_state_t zst = cui3d_bridge_zeratul_init(0);",
          "  cui3d_zeratul_turn_item_t turns[2];",
          "  memset(turns, 0, sizeof(turns));",
          "  int64_t ftree[3] = {0, 0, 0};",
          "  cui3d_slab_header_t hdr;",
          "  cui3d_instance_t insts[64];",
          "  cui3d_a11y_node_rect_t a11y[32];",
          "  uint8_t labels[1024];",
          "  uint32_t lu = 0;",
          "  int z_ok = cui3d_bridge_zeratul_step_slab(",
          "    &zst, turns, 2, ftree, 3, 0,",
          "    v_inf, v_inf, 3.0f, 0.0f, 0.0f, 0.016f,",
          "    &hdr, insts, 64, a11y, 32, labels, 1024, &lu",
          "  ) ? 1 : 0;",
          "  int all_finite = (isfinite(q1) && isfinite(q2) && isfinite(q3) && isfinite(sp.pos) && isfinite(sp.vel)) ? 1 : 0;",
          '  printf("%d:%d\\n", all_finite, z_ok);',
          "  return 0;",
          "}"
        ].join("\n")
      )

      for (const [label, demoSrc, incDir] of [
        ["live-coax", path.join(tmpDir, "live_demo.c"), tmpDir],
        ["checked-in-generated", GEN_DEMO_C, GEN_DIR]
      ] as const) {
        if (label === "live-coax") {
          fs.copyFileSync(liveH, path.join(tmpDir, "coalesce_ui3d_demo.h"))
        }
        const bin = path.join(tmpDir, `probe_${label}`)
        execFileSync(
          "clang",
          [
            "-std=c11",
            "-O1",
            `-I${incDir}`,
            `-I${IOS_DIR}`,
            path.join(tmpDir, "main.c"),
            BRIDGE_C,
            demoSrc,
            "-lm",
            "-o",
            bin
          ],
          { timeout: 25_000 }
        )
        const res = spawnSync(bin, [], { encoding: "utf8", timeout: 10_000 })
        expect(
          res.signal,
          `${label} aborted with signal ${String(res.signal)}: ${res.stderr}`
        ).toBeNull()
        expect(res.status, `${label} exited non-zero: ${res.stderr}`).toBe(0)
        expect(res.stdout.trim(), `${label} non-finite recovery output`).toBe("1:1")
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("4. [#15080] cui3d_bridge_zeratul_scroll_target_top computes bottom-anchored scroll target without mistaking prev_total_h_px for keyboard_inset_px", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "c4-scroll-top-"))
    try {
      const liveH = path.join(tmpDir, "coalesce_ui3d_demo.h")
      const liveC = execFileSync(
        COAX_BIN,
        ["c", DEMO_COAX_PATH, "--library", "--header", liveH],
        {
          cwd: REPO_ROOT,
          encoding: "utf8",
          timeout: 45_000,
          env: {
            ...process.env,
            COAX_SERVE: "0",
            COAX_STORE_DIR: process.env.COAX_STORE_DIR ?? path.join(tmpDir, "cxst")
          }
        }
      )
      fs.writeFileSync(path.join(tmpDir, "live_demo.c"), liveC)
      fs.writeFileSync(
        path.join(tmpDir, "main.c"),
        [
          "#include <stdbool.h>",
          "#include <stdint.h>",
          "#include <stdio.h>",
          '#include "coalesce-ui3d-bridge.h"',
          "int main(void) {",
          "  int64_t tail_follow = cui3d_bridge_zeratul_scroll_target_top(true, 4400, 600, 0, 5060);",
          "  int64_t tail_kb = cui3d_bridge_zeratul_scroll_target_top(true, 4400, 600, 300, 5060);",
          "  int64_t user_pinned = cui3d_bridge_zeratul_scroll_target_top(false, 1200, 600, 0, 5060);",
          '  printf("%lld:%lld:%lld\\n", (long long)tail_follow, (long long)tail_kb, (long long)user_pinned);',
          "  return 0;",
          "}"
        ].join("\n")
      )

      for (const [label, demoSrc, incDir] of [
        ["live-coax", path.join(tmpDir, "live_demo.c"), tmpDir],
        ["checked-in-generated", GEN_DEMO_C, GEN_DIR]
      ] as const) {
        const bin = path.join(tmpDir, `scroll_${label}`)
        execFileSync(
          "clang",
          [
            "-std=c11",
            "-O1",
            `-I${incDir}`,
            `-I${IOS_DIR}`,
            path.join(tmpDir, "main.c"),
            BRIDGE_C,
            demoSrc,
            "-lm",
            "-o",
            bin
          ],
          { timeout: 25_000 }
        )
        const out = execFileSync(bin, [], { encoding: "utf8", timeout: 10_000 }).trim()
        expect(out, `${label} scroll target top`).toBe("4460:4760:1200")
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("5a. [#15080] JNI nativeZeratulApplyDictationRange preserves draft on -1 rejection and nativeVulkanSubmitZeratulFrame uploads >= 34 instances", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "c4-jni-vk-"))
    try {
      fs.mkdirSync(path.join(tmpDir, "vulkan"), { recursive: true })
      fs.writeFileSync(
        path.join(tmpDir, "jni.h"),
        [
          "#ifndef C4_MOCK_JNI_H",
          "#define C4_MOCK_JNI_H",
          "#include <stdint.h>",
          "#include <stdlib.h>",
          "#include <string.h>",
          "#define JNIEXPORT",
          "#define JNICALL",
          "#define JNI_FALSE 0",
          "#define JNI_TRUE 1",
          "#define JNI_ABORT 2",
          "typedef uint8_t jboolean;",
          "typedef int8_t jbyte;",
          "typedef int32_t jint;",
          "typedef int64_t jlong;",
          "typedef float jfloat;",
          "typedef double jdouble;",
          "typedef int32_t jsize;",
          "typedef void* jobject;",
          "typedef struct { jsize len; jbyte *data; } c4_byte_arr_t;",
          "typedef c4_byte_arr_t* jbyteArray;",
          "typedef struct { jsize len; jint *data; }* jintArray;",
          "typedef struct { jsize len; jfloat *data; }* jfloatArray;",
          "struct JNINativeInterface_;",
          "typedef const struct JNINativeInterface_* JNIEnv;",
          "struct JNINativeInterface_ {",
          "  jsize (*GetArrayLength)(JNIEnv*, void*);",
          "  jbyteArray (*NewByteArray)(JNIEnv*, jsize);",
          "  void (*SetByteArrayRegion)(JNIEnv*, jbyteArray, jsize, jsize, const jbyte*);",
          "  void (*GetByteArrayRegion)(JNIEnv*, jbyteArray, jsize, jsize, jbyte*);",
          "  jbyte* (*GetByteArrayElements)(JNIEnv*, jbyteArray, jboolean*);",
          "  void (*ReleaseByteArrayElements)(JNIEnv*, jbyteArray, jbyte*, jint);",
          "  void (*SetIntArrayRegion)(JNIEnv*, jintArray, jsize, jsize, const jint*);",
          "  void (*SetFloatArrayRegion)(JNIEnv*, jfloatArray, jsize, jsize, const jfloat*);",
          "  jobject (*NewDirectByteBuffer)(JNIEnv*, void*, jlong);",
          "};",
          "#endif"
        ].join("\n")
      )

      fs.writeFileSync(
        path.join(tmpDir, "vulkan/vulkan.h"),
        [
          "#ifndef C4_MOCK_VULKAN_H",
          "#define C4_MOCK_VULKAN_H",
          "#include <stdint.h>",
          "#include <stddef.h>",
          "#define VK_NULL_HANDLE 0ULL",
          "#define VK_TRUE 1U",
          "#define VK_SUCCESS 0",
          "#define VK_MAKE_VERSION(a, b, c) (((a) << 22) | ((b) << 12) | (c))",
          "#define VK_API_VERSION_1_1 VK_MAKE_VERSION(1, 1, 0)",
          "#define VK_STRUCTURE_TYPE_APPLICATION_INFO 0",
          "#define VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO 1",
          "#define VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO 2",
          "#define VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO 3",
          "#define VK_STRUCTURE_TYPE_SUBMIT_INFO 4",
          "#define VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO 5",
          "#define VK_STRUCTURE_TYPE_FENCE_CREATE_INFO 8",
          "#define VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO 12",
          "#define VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO 16",
          "#define VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO 39",
          "#define VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO 40",
          "#define VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO 42",
          "#define VK_STRUCTURE_TYPE_MEMORY_BARRIER 46",
          "#define VK_QUEUE_GRAPHICS_BIT 0x01U",
          "#define VK_QUEUE_COMPUTE_BIT 0x02U",
          "#define VK_QUEUE_TRANSFER_BIT 0x04U",
          "#define VK_BUFFER_USAGE_TRANSFER_SRC_BIT 0x01U",
          "#define VK_BUFFER_USAGE_TRANSFER_DST_BIT 0x02U",
          "#define VK_BUFFER_USAGE_UNIFORM_BUFFER_BIT 0x10U",
          "#define VK_BUFFER_USAGE_STORAGE_BUFFER_BIT 0x20U",
          "#define VK_SHARING_MODE_EXCLUSIVE 0",
          "#define VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT 0x01U",
          "#define VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT 0x02U",
          "#define VK_MEMORY_PROPERTY_HOST_COHERENT_BIT 0x04U",
          "#define VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT 0x02U",
          "#define VK_COMMAND_BUFFER_LEVEL_PRIMARY 0",
          "#define VK_FENCE_CREATE_SIGNALED_BIT 0x01U",
          "#define VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT 0x01U",
          "#define VK_ACCESS_TRANSFER_WRITE_BIT 0x1000U",
          "#define VK_ACCESS_UNIFORM_READ_BIT 0x08U",
          "#define VK_ACCESS_SHADER_READ_BIT 0x20U",
          "#define VK_PIPELINE_STAGE_TRANSFER_BIT 0x1000U",
          "#define VK_PIPELINE_STAGE_VERTEX_SHADER_BIT 0x08U",
          "#define VK_PIPELINE_STAGE_FRAGMENT_SHADER_BIT 0x80U",
          "typedef uint32_t VkFlags;",
          "typedef uint32_t VkBool32;",
          "typedef uint64_t VkDeviceSize;",
          "typedef int32_t VkResult;",
          "typedef VkFlags VkMemoryPropertyFlags;",
          "typedef uint64_t VkInstance, VkPhysicalDevice, VkDevice, VkQueue, VkShaderModule;",
          "typedef uint64_t VkCommandPool, VkCommandBuffer, VkFence, VkBuffer, VkDeviceMemory;",
          "typedef void (*PFN_vkVoidFunction)(void);",
          "typedef struct { int sType; const char *pApplicationName; uint32_t applicationVersion; const char *pEngineName; uint32_t engineVersion; uint32_t apiVersion; } VkApplicationInfo;",
          "typedef struct { int sType; const VkApplicationInfo *pApplicationInfo; uint32_t enabledExtensionCount; const char *const *ppEnabledExtensionNames; } VkInstanceCreateInfo;",
          "typedef struct { VkFlags queueFlags; uint32_t queueCount; } VkQueueFamilyProperties;",
          "typedef struct { VkMemoryPropertyFlags propertyFlags; uint32_t heapIndex; } VkMemoryType;",
          "typedef struct { uint32_t memoryTypeCount; VkMemoryType memoryTypes[32]; } VkPhysicalDeviceMemoryProperties;",
          "typedef struct { VkBool32 shaderInt64; } VkPhysicalDeviceFeatures;",
          "typedef struct { int sType; uint32_t queueFamilyIndex; uint32_t queueCount; const float *pQueuePriorities; } VkDeviceQueueCreateInfo;",
          "typedef struct { int sType; uint32_t queueCreateInfoCount; const VkDeviceQueueCreateInfo *pQueueCreateInfos; const VkPhysicalDeviceFeatures *pEnabledFeatures; } VkDeviceCreateInfo;",
          "typedef struct { int sType; size_t codeSize; const uint32_t *pCode; } VkShaderModuleCreateInfo;",
          "typedef struct { int sType; VkDeviceSize size; VkFlags usage; int sharingMode; } VkBufferCreateInfo;",
          "typedef struct { VkDeviceSize size; VkDeviceSize alignment; uint32_t memoryTypeBits; } VkMemoryRequirements;",
          "typedef struct { int sType; VkDeviceSize allocationSize; uint32_t memoryTypeIndex; } VkMemoryAllocateInfo;",
          "typedef struct { int sType; VkFlags flags; uint32_t queueFamilyIndex; } VkCommandPoolCreateInfo;",
          "typedef struct { int sType; VkCommandPool commandPool; int level; uint32_t commandBufferCount; } VkCommandBufferAllocateInfo;",
          "typedef struct { int sType; VkFlags flags; } VkFenceCreateInfo;",
          "typedef struct { int sType; VkFlags flags; } VkCommandBufferBeginInfo;",
          "typedef struct { VkDeviceSize srcOffset; VkDeviceSize dstOffset; VkDeviceSize size; } VkBufferCopy;",
          "typedef struct { int sType; VkFlags srcAccessMask; VkFlags dstAccessMask; } VkMemoryBarrier;",
          "typedef struct { int sType; uint32_t commandBufferCount; const VkCommandBuffer *pCommandBuffers; } VkSubmitInfo;",
          "typedef PFN_vkVoidFunction (*PFN_vkGetInstanceProcAddr)(VkInstance, const char*);",
          "typedef PFN_vkVoidFunction (*PFN_vkGetDeviceProcAddr)(VkDevice, const char*);",
          "typedef VkResult (*PFN_vkCreateInstance)(const VkInstanceCreateInfo*, const void*, VkInstance*);",
          "typedef void (*PFN_vkDestroyInstance)(VkInstance, const void*);",
          "typedef VkResult (*PFN_vkEnumeratePhysicalDevices)(VkInstance, uint32_t*, VkPhysicalDevice*);",
          "typedef void (*PFN_vkGetPhysicalDeviceQueueFamilyProperties)(VkPhysicalDevice, uint32_t*, VkQueueFamilyProperties*);",
          "typedef void (*PFN_vkGetPhysicalDeviceMemoryProperties)(VkPhysicalDevice, VkPhysicalDeviceMemoryProperties*);",
          "typedef void (*PFN_vkGetPhysicalDeviceFeatures)(VkPhysicalDevice, VkPhysicalDeviceFeatures*);",
          "typedef VkResult (*PFN_vkCreateDevice)(VkPhysicalDevice, const VkDeviceCreateInfo*, const void*, VkDevice*);",
          "typedef void (*PFN_vkDestroyDevice)(VkDevice, const void*);",
          "typedef VkResult (*PFN_vkDeviceWaitIdle)(VkDevice);",
          "typedef void (*PFN_vkGetDeviceQueue)(VkDevice, uint32_t, uint32_t, VkQueue*);",
          "typedef VkResult (*PFN_vkCreateShaderModule)(VkDevice, const VkShaderModuleCreateInfo*, const void*, VkShaderModule*);",
          "typedef void (*PFN_vkDestroyShaderModule)(VkDevice, VkShaderModule, const void*);",
          "typedef VkResult (*PFN_vkCreateBuffer)(VkDevice, const VkBufferCreateInfo*, const void*, VkBuffer*);",
          "typedef void (*PFN_vkDestroyBuffer)(VkDevice, VkBuffer, const void*);",
          "typedef void (*PFN_vkGetBufferMemoryRequirements)(VkDevice, VkBuffer, VkMemoryRequirements*);",
          "typedef VkResult (*PFN_vkAllocateMemory)(VkDevice, const VkMemoryAllocateInfo*, const void*, VkDeviceMemory*);",
          "typedef void (*PFN_vkFreeMemory)(VkDevice, VkDeviceMemory, const void*);",
          "typedef VkResult (*PFN_vkBindBufferMemory)(VkDevice, VkBuffer, VkDeviceMemory, VkDeviceSize);",
          "typedef VkResult (*PFN_vkMapMemory)(VkDevice, VkDeviceMemory, VkDeviceSize, VkDeviceSize, VkFlags, void**);",
          "typedef void (*PFN_vkUnmapMemory)(VkDevice, VkDeviceMemory);",
          "typedef VkResult (*PFN_vkCreateCommandPool)(VkDevice, const VkCommandPoolCreateInfo*, const void*, VkCommandPool*);",
          "typedef void (*PFN_vkDestroyCommandPool)(VkDevice, VkCommandPool, const void*);",
          "typedef VkResult (*PFN_vkResetCommandPool)(VkDevice, VkCommandPool, VkFlags);",
          "typedef VkResult (*PFN_vkAllocateCommandBuffers)(VkDevice, const VkCommandBufferAllocateInfo*, VkCommandBuffer*);",
          "typedef VkResult (*PFN_vkBeginCommandBuffer)(VkCommandBuffer, const VkCommandBufferBeginInfo*);",
          "typedef VkResult (*PFN_vkEndCommandBuffer)(VkCommandBuffer);",
          "typedef void (*PFN_vkCmdCopyBuffer)(VkCommandBuffer, VkBuffer, VkBuffer, uint32_t, const VkBufferCopy*);",
          "typedef void (*PFN_vkCmdPipelineBarrier)(VkCommandBuffer, VkFlags, VkFlags, VkFlags, uint32_t, const VkMemoryBarrier*, uint32_t, const void*, uint32_t, const void*);",
          "typedef VkResult (*PFN_vkCreateFence)(VkDevice, const VkFenceCreateInfo*, const void*, VkFence*);",
          "typedef void (*PFN_vkDestroyFence)(VkDevice, VkFence, const void*);",
          "typedef VkResult (*PFN_vkWaitForFences)(VkDevice, uint32_t, const VkFence*, VkBool32, uint64_t);",
          "typedef VkResult (*PFN_vkResetFences)(VkDevice, uint32_t, const VkFence*);",
          "typedef VkResult (*PFN_vkQueueSubmit)(VkQueue, uint32_t, const VkSubmitInfo*, VkFence);",
          "#endif"
        ].join("\n")
      )

      fs.writeFileSync(
        path.join(tmpDir, "probe_jni_vk.c"),
        [
          "#define __ANDROID__ 1",
          "#include <stdio.h>",
          '#include "coalesce-ui3d-jni.c"',
          "",
          "static jsize mock_GetArrayLength(JNIEnv *e, void *a) { (void)e; return a ? ((c4_byte_arr_t *)a)->len : 0; }",
          "static jbyteArray mock_NewByteArray(JNIEnv *e, jsize len) {",
          "  (void)e;",
          "  c4_byte_arr_t *arr = (c4_byte_arr_t *)calloc(1, sizeof(c4_byte_arr_t));",
          "  arr->len = len;",
          "  arr->data = len > 0 ? (jbyte *)calloc((size_t)len, 1) : NULL;",
          "  return arr;",
          "}",
          "static void mock_SetByteArrayRegion(JNIEnv *e, jbyteArray a, jsize s, jsize l, const jbyte *b) {",
          "  (void)e; if (a && l > 0) memcpy(a->data + s, b, (size_t)l);",
          "}",
          "static void mock_GetByteArrayRegion(JNIEnv *e, jbyteArray a, jsize s, jsize l, jbyte *b) {",
          "  (void)e; if (a && l > 0) memcpy(b, a->data + s, (size_t)l);",
          "}",
          "",
          "static VkDeviceSize g_last_copy_size = 0;",
          "static VkResult mock_vk_ok_reset_fences(VkDevice d, uint32_t n, const VkFence *f) { (void)d; (void)n; (void)f; return VK_SUCCESS; }",
          "static VkResult mock_vk_ok_reset_pool(VkDevice d, VkCommandPool p, VkFlags f) { (void)d; (void)p; (void)f; return VK_SUCCESS; }",
          "static VkResult mock_vk_ok_begin_cmd(VkCommandBuffer c, const VkCommandBufferBeginInfo *i) { (void)c; (void)i; return VK_SUCCESS; }",
          "static VkResult mock_vk_ok_end_cmd(VkCommandBuffer c) { (void)c; return VK_SUCCESS; }",
          "static void mock_vk_copy_buf(VkCommandBuffer c, VkBuffer s, VkBuffer d, uint32_t n, const VkBufferCopy *r) {",
          "  (void)c; (void)s; (void)d; if (n > 0 && r) g_last_copy_size = r[0].size;",
          "}",
          "static void mock_vk_barrier(VkCommandBuffer c, VkFlags a, VkFlags b, VkFlags f, uint32_t m, const VkMemoryBarrier *mb, uint32_t x, const void *xp, uint32_t y, const void *yp) {",
          "  (void)c; (void)a; (void)b; (void)f; (void)m; (void)mb; (void)x; (void)xp; (void)y; (void)yp;",
          "}",
          "static VkResult mock_vk_submit(VkQueue q, uint32_t n, const VkSubmitInfo *s, VkFence f) { (void)q; (void)n; (void)s; (void)f; return VK_SUCCESS; }",
          "",
          "int main(void) {",
          "  struct JNINativeInterface_ tbl = {0};",
          "  tbl.GetArrayLength = mock_GetArrayLength;",
          "  tbl.NewByteArray = mock_NewByteArray;",
          "  tbl.SetByteArrayRegion = mock_SetByteArrayRegion;",
          "  tbl.GetByteArrayRegion = mock_GetByteArrayRegion;",
          "  JNIEnv env = &tbl;",
          "",
          "  jlong zh = Java_com_openagents_psioniccode_CoalesceUi3dNative_nativeZeratulCreate(&env, NULL, 0);",
          '  c4_byte_arr_t initDraft = { 11, (jbyte *)"hello world" };',
          "  Java_com_openagents_psioniccode_CoalesceUi3dNative_nativeZeratulSetDraft(&env, NULL, zh, &initDraft);",
          '  c4_byte_arr_t badIns = { 8, (jbyte *)"dictated" };',
          "  Java_com_openagents_psioniccode_CoalesceUi3dNative_nativeZeratulApplyDictationRange(&env, NULL, zh, 50, 50, &badIns, 1000);",
          "  jbyteArray afterDraft = Java_com_openagents_psioniccode_CoalesceUi3dNative_nativeZeratulGetDraft(&env, NULL, zh);",
          "  int draft_preserved = (afterDraft && afterDraft->len == 11 && memcmp(afterDraft->data, \"hello world\", 11) == 0) ? 1 : 0;",
          "",
          "  for (int i = 0; i < 24; i++) {",
          "    Java_com_openagents_psioniccode_CoalesceUi3dNative_nativeZeratulUpsertTurn(&env, NULL, zh, i, 1, 0, 1, 0, 0, 0, 64, 0, 24);",
          "  }",
          "  Java_com_openagents_psioniccode_CoalesceUi3dNative_nativeZeratulIngestVoicePcm(&env, NULL, zh, 4096, NULL, 1, 1);",
          "  Java_com_openagents_psioniccode_CoalesceUi3dNative_nativeZeratulSyncStateAndStep(",
          "    &env, NULL, zh, 1, 1, 0, 1, 2, 0, 0.0f, 0, 0, 0, 393.0f, 1120.0f, 3.0f, 59.0f, 34.0f, 0.016f",
          "  );",
          "  cui3d_jni_zeratul_session_t *zs = (cui3d_jni_zeratul_session_t *)(uintptr_t)zh;",
          "  uint32_t inst_count = zs->header.instance_count;",
          "",
          "  uint8_t staging[16384];",
          "  memset(staging, 0, sizeof(staging));",
          "  cui3d_jni_vk_ctx_t vk = {0};",
          "  vk.submission_open = true;",
          "  vk.vulkan_ready = true;",
          "  vk.mapped_staging = staging;",
          "  vk.slab_capacity_bytes = sizeof(staging);",
          "  vk.pfnResetFences = mock_vk_ok_reset_fences;",
          "  vk.pfnResetCommandPool = mock_vk_ok_reset_pool;",
          "  vk.pfnBeginCommandBuffer = mock_vk_ok_begin_cmd;",
          "  vk.pfnEndCommandBuffer = mock_vk_ok_end_cmd;",
          "  vk.pfnCmdCopyBuffer = mock_vk_copy_buf;",
          "  vk.pfnCmdPipelineBarrier = mock_vk_barrier;",
          "  vk.pfnQueueSubmit = mock_vk_submit;",
          "  Java_com_openagents_psioniccode_CoalesceUi3dNative_nativeVulkanSubmitZeratulFrame(&env, NULL, (jlong)(uintptr_t)&vk, zh);",
          "  size_t expected_min_bytes = 192u + 64u + (size_t)inst_count * 96u;",
          "  int composer_uploaded = (g_last_copy_size >= expected_min_bytes && memcmp(staging + 192u + 64u + (inst_count - 1u) * 96u, &zs->instances[inst_count - 1u], 96u) == 0) ? 1 : 0;",
          '  printf("%d:%u:%llu:%d\\n", draft_preserved, inst_count, (unsigned long long)g_last_copy_size, composer_uploaded);',
          "  Java_com_openagents_psioniccode_CoalesceUi3dNative_nativeZeratulDestroy(&env, NULL, zh);",
          "  return 0;",
          "}"
        ].join("\n")
      )

      const jniDir = path.dirname(JNI_C_PATH)
      const bin = path.join(tmpDir, "probe_jni_vk")
      execFileSync(
        "clang",
        [
          "-std=c11",
          "-O1",
          `-I${tmpDir}`,
          `-I${jniDir}`,
          `-I${GEN_DIR}`,
          path.join(tmpDir, "probe_jni_vk.c"),
          GEN_DEMO_C,
          "-lm",
          "-o",
          bin
        ],
        { timeout: 30_000 }
      )
      const [draftPreserved, instCountStr, copyBytesStr, composerUploaded] = execFileSync(bin, [], {
        encoding: "utf8",
        timeout: 10_000
      })
        .trim()
        .split(":")

      expect(
        draftPreserved,
        "JNI nativeZeratulApplyDictationRange wiped existing draft on -1 rejection"
      ).toBe("1")
      expect(Number(instCountStr)).toBeGreaterThanOrEqual(34)
      expect(
        composerUploaded,
        `nativeVulkanSubmitZeratulFrame truncated ${instCountStr} instances to ${copyBytesStr} bytes`
      ).toBe("1")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("5b. [#15080] iOS Swift applyDictationAtSelection guards -1 rejection and Android PureGpuZeratulHost allocates non-aliasing approval broker slots", () => {
    const swiftZeratul = fs.readFileSync(ZERATUL_VC_SWIFT_PATH, "utf8")
    const applyDictationBlock = extractBetween(
      swiftZeratul,
      "func applyDictationAtSelection(",
      "func undoLastDictation("
    )
    expect(
      applyDictationBlock.includes("nextLen >= 0") || applyDictationBlock.includes("nextLen < 0"),
      "PureGpuZeratulViewController.applyDictationAtSelection must guard nextLen < 0 before overwriting composerText"
    ).toBe(true)

    const ktZeratul = fs.readFileSync(ZERATUL_KT_PATH, "utf8")
    const enqueueBlock = extractBetween(
      ktZeratul,
      "fun enqueueApproval(",
      "fun trySettleApprovalSync("
    )
    expect(
      enqueueBlock.includes("approvals.size.coerceAtMost"),
      "PureGpuZeratulHost.enqueueApproval uses approvals.size as broker slot, aliasing active slot 1 after settling/removing slot 0"
    ).toBe(false)
  })

  it("6. [#15079] PairScene controls never overlap across portrait/landscape/tablet viewports and tapping inside Confirm Cancel never triggers redeemPair", async () => {
    // 1. TypeScript host (`PureGpuSceneWebHost.ts`) across phone, landscape, and tablet viewports
    let redeemedCount = 0
    const ctrl = new PureGpuPairSceneController({
      isModal: false,
      reducedMotion: true,
      onRedeemPair: () => {
        redeemedCount += 1
      }
    })

    for (const [vw, vh] of [
      [320, 568],
      [393, 852],
      [852, 393],
      [768, 1024]
    ] as const) {
      const l = ctrl.computeLayout(vw, vh)
      // Non-overlapping vertical stacks in Home, Scanner, Confirm, and LAN modes
      expect(l.scanQrBtn[1] - (l.cmdStrip[1] + l.cmdStrip[3]), `Home cmd->scan @ ${vw}x${vh}`).toBeGreaterThanOrEqual(4)
      expect(l.inputBox[1] - (l.scanQrBtn[1] + l.scanQrBtn[3]), `Home scan->input @ ${vw}x${vh}`).toBeGreaterThanOrEqual(4)
      expect(l.lanBtn[1] - (l.inputBox[1] + l.inputBox[3]), `Home input->lan @ ${vw}x${vh}`).toBeGreaterThanOrEqual(4)
      expect(l.cancelBtn[1] - (l.qrFrame[1] + l.qrFrame[3]), `Scanner qr->cancel @ ${vw}x${vh}`).toBeGreaterThanOrEqual(4)
      expect(
        l.confirmPairBtn[1] - (l.confirmCard[1] + l.confirmCard[3]),
        `Confirm card->pair @ ${vw}x${vh}`
      ).toBeGreaterThanOrEqual(4)
      expect(
        l.confirmCancelBtn[1] - (l.confirmPairBtn[1] + l.confirmPairBtn[3]),
        `Confirm pair->cancel @ ${vw}x${vh}`
      ).toBeGreaterThanOrEqual(4)

      // Tapping inside the visible Cancel button on Confirm Mac must NEVER redeem/pair the host
      ctrl.mode = "confirm"
      ctrl.pendingPreview = {
        hostName: "Untrusted Mac",
        confirmationCode: "BAD123",
        rawInput: "psioniccode://pair?c=bad"
      }
      redeemedCount = 0
      const tx = l.confirmCancelBtn[0] + l.confirmCancelBtn[2] * 0.5
      const ty = l.confirmCancelBtn[1] + 2
      ctrl.pointerDown([tx, ty], vw, vh)
      const act = await ctrl.pointerUp([tx, ty], vw, vh)
      expect(act, `Confirm Cancel top+2pt hijacked @ ${vw}x${vh}`).toBe("cancelSubmode")
      expect(redeemedCount).toBe(0)
    }

    // 2. Native Coax + C11 bridge parity (`layout.coax` + `pair_scene.coax`)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "c4-confirm-cancel-"))
    try {
      const liveH = path.join(tmpDir, "coalesce_ui3d_demo.h")
      const liveC = execFileSync(
        COAX_BIN,
        ["c", DEMO_COAX_PATH, "--library", "--header", liveH],
        {
          cwd: REPO_ROOT,
          encoding: "utf8",
          timeout: 45_000,
          env: {
            ...process.env,
            COAX_SERVE: "0",
            COAX_STORE_DIR: process.env.COAX_STORE_DIR ?? path.join(tmpDir, "cxst")
          }
        }
      )
      fs.writeFileSync(path.join(tmpDir, "live_demo.c"), liveC)
      fs.writeFileSync(
        path.join(tmpDir, "main.c"),
        [
          "#include <stdint.h>",
          "#include <stdio.h>",
          '#include "coalesce-ui3d-bridge.h"',
          "static int check_vp(float vw, float vh) {",
          "  cui3d_pair_state_t st = cui3d_bridge_pair_init(0, 0);",
          "  cui3d_slab_header_t hdr;",
          "  cui3d_instance_t insts[24];",
          "  cui3d_glyph_quad_t glyphs[64];",
          "  cui3d_a11y_node_rect_t a11y[24];",
          "  uint8_t labels[1024];",
          "  uint32_t lu = 0;",
          "  st.mode = CUI3D_PAIR_MODE_HOME;",
          "  cui3d_bridge_pair_step_slab(&st, vw, vh, 2.0f, 0, 0, 0, 0, 2, 0.016f, &hdr, insts, 24, glyphs, 64, a11y, 24, labels, 1024, &lu);",
          "  if (insts[1].rect.y - (insts[0].rect.y + insts[0].rect.w) < 4.0f) return 10;",
          "  if (insts[2].rect.y - (insts[1].rect.y + insts[1].rect.w) < 4.0f) return 11;",
          "  if (insts[4].rect.y - (insts[2].rect.y + insts[2].rect.w) < 4.0f) return 12;",
          "  st.mode = CUI3D_PAIR_MODE_SCANNER;",
          "  cui3d_bridge_pair_step_slab(&st, vw, vh, 2.0f, 0, 0, 0, 0, 2, 0.016f, &hdr, insts, 24, glyphs, 64, a11y, 24, labels, 1024, &lu);",
          "  if (insts[1].rect.y - (insts[0].rect.y + insts[0].rect.w) < 4.0f) return 20;",
          "  st.mode = CUI3D_PAIR_MODE_CONFIRM;",
          "  cui3d_bridge_pair_step_slab(&st, vw, vh, 2.0f, 0, 0, 0, 0, 2, 0.016f, &hdr, insts, 24, glyphs, 64, a11y, 24, labels, 1024, &lu);",
          "  if (insts[1].rect.y - (insts[0].rect.y + insts[0].rect.w) < 4.0f) return 30;",
          "  if (insts[2].rect.y - (insts[1].rect.y + insts[1].rect.w) < 4.0f) return 31;",
          "  float tx = insts[2].rect.x + insts[2].rect.z * 0.5f;",
          "  float ty = insts[2].rect.y + 2.0f;",
          "  cui3d_bridge_pair_pointer_down(&st, vw, vh, 2.0f, 0, 0, 0, 0, tx, ty);",
          "  uint32_t act = cui3d_bridge_pair_pointer_up(&st, vw, vh, 2.0f, 0, 0, 0, 0, tx, ty);",
          "  if (act != CUI3D_PAIR_ACT_CANCEL_SUBMODE) return 40 + (int)act;",
          "  return 0;",
          "}",
          "int main(void) {",
          "  int r0 = check_vp(320.0f, 568.0f);",
          "  int r1 = check_vp(393.0f, 852.0f);",
          "  int r2 = check_vp(852.0f, 393.0f);",
          "  int r3 = check_vp(768.0f, 1024.0f);",
          '  printf("%d:%d:%d:%d\\n", r0, r1, r2, r3);',
          "  return 0;",
          "}"
        ].join("\n")
      )

      for (const [label, demoSrc, incDir] of [
        ["live-coax", path.join(tmpDir, "live_demo.c"), tmpDir],
        ["checked-in-generated", GEN_DEMO_C, GEN_DIR]
      ] as const) {
        const bin = path.join(tmpDir, `pair_no_overlap_${label}`)
        execFileSync(
          "clang",
          [
            "-std=c11",
            "-O1",
            `-I${incDir}`,
            `-I${IOS_DIR}`,
            path.join(tmpDir, "main.c"),
            BRIDGE_C,
            demoSrc,
            "-lm",
            "-o",
            bin
          ],
          { timeout: 25_000 }
        )
        const out = execFileSync(bin, [], { encoding: "utf8", timeout: 10_000 }).trim()
        expect(out, `${label} PairScene non-overlap & Confirm Cancel hit`).toBe("0:0:0:0")
      }

      // 3. Ensure Confirm (mode 2) & LAN (mode 3) stay within <= 2.5 pt of PureGpuPairShaders.metal
      const vcSrc = fs.readFileSync(PAIR_VC_SWIFT_PATH, "utf8")
      if (vcSrc.includes('"pureGpuPairFragment"')) {
        const metalSrc = fs.readFileSync(PAIR_METAL_PATH, "utf8")
        const sdfFns = extractBetween(
          metalSrc,
          "static inline float sdRoundBox3D(",
          "static inline float sdRoundBox2D("
        )
        const mapHudSrc = extractBetween(
          metalSrc,
          "constant float PANEL_HALF_W",
          "static inline float3 calcHudNormal("
        )
        const probeCpp = path.join(tmpDir, "probe_m23.cpp")
        fs.writeFileSync(
          probeCpp,
          [
            "#include <cmath>",
            "#include <cstdint>",
            "#include <cstdio>",
            'extern "C" {',
            '#include "coalesce-ui3d-bridge.h"',
            "}",
            "struct float2 { float x, y; float2() : x(0), y(0) {} float2(float a, float b) : x(a), y(b) {} };",
            "struct float3 { float x, y, z; float3() : x(0), y(0), z(0) {} float3(float a, float b, float c) : x(a), y(b), z(c) {} };",
            "static inline float3 operator-(float3 a, float3 b) { return float3(a.x - b.x, a.y - b.y, a.z - b.z); }",
            "static inline float3 operator+(float3 a, float3 b) { return float3(a.x + b.x, a.y + b.y, a.z + b.z); }",
            "static inline float3 operator*(float3 a, float s) { return float3(a.x * s, a.y * s, a.z * s); }",
            "static inline float3 operator/(float3 a, float s) { return float3(a.x / s, a.y / s, a.z / s); }",
            "static inline float3 abs(float3 v) { return float3(std::fabs(v.x), std::fabs(v.y), std::fabs(v.z)); }",
            "static inline float max(float a, float b) { return a > b ? a : b; }",
            "static inline float min(float a, float b) { return a < b ? a : b; }",
            "static inline float3 max(float3 v, float s) { return float3(max(v.x, s), max(v.y, s), max(v.z, s)); }",
            "static inline float length(float3 v) { return std::sqrt(v.x * v.x + v.y * v.y + v.z * v.z); }",
            "static inline float3 normalize(float3 v) { float l = length(v); return l > 0.0f ? (v / l) : float3(0, 0, 0); }",
            "struct PureGpuPairUniforms { float mode, buttonScale, pressCmd, pressScan, pressConnect, pressLan, pressCancel; };",
            "#define constant const",
            sdfFns,
            mapHudSrc,
            "#undef constant",
            "static int raymarch_px(float x_pt, float y_pt, float vw, float vh, const PureGpuPairUniforms& u) {",
            "  float px = (x_pt / vw - 0.5f) * 2.0f * (vw / vh);",
            "  float py = ((1.0f - y_pt / vh) - 0.5f) * 2.0f;",
            "  float3 ro(0.0f, 0.0f, 5.45f), rd = normalize(float3(px, py, -1.92f));",
            "  float dist = 0.0f;",
            "  for (int i = 0; i < 64; i++) {",
            "    float2 d = mapHud(ro + rd * dist, u);",
            "    if (d.x < 0.0018f) return (int)(d.y + 0.5f);",
            "    dist += max(d.x, 0.0f); if (dist > 9.5f) break;",
            "  }",
            "  return -1;",
            "}",
            "static float max_drift_mode(float vw, float vh, int mode) {",
            "  cui3d_pair_state_t pst = cui3d_bridge_pair_init(0, 0); pst.mode = (uint32_t)mode;",
            "  cui3d_slab_header_t hdr; cui3d_instance_t insts[24]; cui3d_glyph_quad_t glyphs[64];",
            "  cui3d_a11y_node_rect_t a11y[24]; uint8_t labels[1024]; uint32_t lu = 0;",
            "  cui3d_bridge_pair_step_slab(&pst, vw, vh, 2.0f, 0, 0, 0, 0, 2, 0.016f, &hdr, insts, 24, glyphs, 64, a11y, 24, labels, 1024, &lu);",
            "  float sb = vw > vh ? min(max((vw / vh) * 0.48f, 0.62f), 0.88f) : (vw < 360.0f ? 0.72f : (vw < 430.0f ? 0.78f : 0.92f));",
            "  PureGpuPairUniforms u = { (float)mode, sb, 0, 0, 0, 0, 0 };",
            "  float minX[10], minY[10], maxX[10], maxY[10];",
            "  for (int k = 0; k < 10; k++) { minX[k] = 1e9f; minY[k] = 1e9f; maxX[k] = -1e9f; maxY[k] = -1e9f; }",
            "  for (int y = 0; y < (int)vh; y++) for (int x = 0; x < (int)vw; x++) {",
            "    int m = raymarch_px((float)x + 0.5f, (float)y + 0.5f, vw, vh, u);",
            "    if (m >= 0 && m < 10) { if (x < minX[m]) minX[m] = (float)x; if (y < minY[m]) minY[m] = (float)y; if (x + 1 > maxX[m]) maxX[m] = (float)(x + 1); if (y + 1 > maxY[m]) maxY[m] = (float)(y + 1); }",
            "  }",
            "  const int mats[3] = { mode == 2 ? 7 : 8, mode == 2 ? 1 : 4, 6 };",
            "  float worst = 0.0f;",
            "  for (int i = 0; i < 3; i++) {",
            "    int m = mats[i]; cui3d_v4_t r = insts[i].rect;",
            "    float d = max(max(std::fabs(r.x - minX[m]), std::fabs(r.y - minY[m])), max(std::fabs(r.x + r.z - maxX[m]), std::fabs(r.y + r.w - maxY[m])));",
            "    if (d > worst) worst = d;",
            "  }",
            "  return worst;",
            "}",
            "int main() {",
            "  float w2 = max_drift_mode(393.0f, 852.0f, 2);",
            "  float w3 = max_drift_mode(393.0f, 852.0f, 3);",
            '  std::printf("%.2f:%.2f\\n", w2, w3);',
            "  return 0;",
            "}"
          ].join("\n")
        )
        const objB = path.join(tmpDir, "b23.o")
        const objD = path.join(tmpDir, "d23.o")
        const bin23 = path.join(tmpDir, "probe_m23")
        execFileSync("clang", ["-std=c11", "-O2", `-I${IOS_DIR}`, `-I${GEN_DIR}`, "-c", BRIDGE_C, "-o", objB], { timeout: 20_000 })
        execFileSync("clang", ["-std=c11", "-O2", `-I${GEN_DIR}`, "-c", GEN_DEMO_C, "-o", objD], { timeout: 20_000 })
        execFileSync("clang++", ["-std=c++17", "-O2", `-I${IOS_DIR}`, `-I${GEN_DIR}`, probeCpp, objB, objD, "-o", bin23], { timeout: 20_000 })
        const [w2Str, w3Str] = execFileSync(bin23, [], { encoding: "utf8", timeout: 15_000 }).trim().split(":")
        expect(Number(w2Str)).toBeLessThanOrEqual(2.5)
        expect(Number(w3Str)).toBeLessThanOrEqual(2.5)
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
