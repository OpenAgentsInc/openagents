/**
 * Gate 2 Challenger Shard C3 Regression Suite (`#15055` & `#15081`, `SPEC.md` §2.3 & §2.6):
 *   1. `PsionicService.ts` (`admitMobileModelLoad`) non-integer `kvBytesPerToken` / `requestedCtxTokens`
 *      truncation-to-zero (`maxSafeCtx = Infinity`) & `mobile-pq4a-decode.c` `PMW1` `u64` `trunk + ple`
 *      wraparound admitting negative `trunk_gpu_bytes` / `ple_mmap_bytes`.
 *   2. `#authority psionic-mobile-bridge.coax` (`pmb_admit_cloud_base_url`) loopback authority/path
 *      bypasses (`http://localhost:evil.tld/api/v1`, `/api/v1/%2e%2e/v2`, non-`/api/v1` paths),
 *      `validateOpenAgentsCloudBaseUrl` out-of-range TCP ports (`00`, `99999`), and `AppleFmRecap`
 *      safety/routing gate denylist bypasses (`kind: "safety-gate"`, `"routing"`, `"calibration"`).
 *   3. `otaSupervisorEngine.ts` (and native `OtaSupervisor.{swift,kt}` parity) 30s health-window
 *      OR-instead-of-AND promotion bug defeating 2-strike WebGPU shader-compile trap rollback/quarantine
 *      after `boot.markInteractive`, missing positive extension allowlist (`libfoo.so.1`, `.apk`,
 *      `.xcframework`), Mach-O Universal Fat 64 / LE headers (`0xCAFEBABF`, `0xBEBAFECA`, `0xBFBAFECA`)
 *      disguised in `.wgsl`/`.js`/`.coaxscene`, and `"PSB1"` incompatible `schemaWatermark` acceptance.
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import {
  AppleFmRecap,
  PsionicService,
  admitAppleFmRecapRequest,
  admitMobileModelLoad,
  makeAppleFmRecapLayer,
  makePsionicServiceLayer,
  validateOpenAgentsCloudBaseUrl
} from "../src/index.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../../..")
const COAX_BIN = path.join(REPO_ROOT, "vendor/coax/coax/bin/coax")
const OTA_ENGINE_PATH = path.join(REPO_ROOT, "apps/psionic-mobile/src/otaSupervisorEngine.ts")

interface OtaSupervisorModule {
  readonly PMU1_WIRE_SCHEMA: string
  readonly hasExecutableBinaryMagic: (raw: Uint8Array) => boolean
  readonly isAdmittedOtaAssetPath: (relPath: string) => boolean
  readonly encodePsb1Continuation: (state: {
    readonly composerDraft: string
    readonly scrollOffsetPx: number
    readonly activeSessionCursor: string
    readonly schemaWatermark?: string | undefined
  }) => Uint8Array
  readonly decodePsb1Continuation: (raw: Uint8Array | string) => {
    readonly composerDraft: string
    readonly scrollOffsetPx: number
    readonly activeSessionCursor: string
    readonly schemaWatermark?: string | undefined
  }
  readonly formatPmu1CanonicalManifestString: (manifest: {
    readonly schema: string
    readonly format: string
    readonly generation: number
    readonly runtimeFingerprint: string
    readonly totalBytes: number
    readonly ed25519Signature: string
    readonly files: Readonly<
      Record<
        string,
        {
          readonly sha256: string
          readonly bytes: number
          readonly zstdSha256: string
          readonly zstdBytes: number
        }
      >
    >
  }) => string
  readonly makeOtaSupervisorEngine: (config: unknown) => Effect.Effect<{
    readonly observeSync: () => {
      readonly quarantinedDigests: ReadonlyArray<string>
    }
    readonly getServingGeneration: Effect.Effect<number>
    readonly checkAndStage: Effect.Effect<unknown, unknown>
    readonly bootNextLaunch: Effect.Effect<{
      readonly slot: "embedded" | "active_ota" | "staged_ota"
      readonly servingGeneration: number
    }>
    readonly markInteractive: Effect.Effect<{
      readonly promotedGeneration: number | undefined
      readonly status: {
        readonly activeGeneration: number
        readonly stagedGeneration: number
        readonly bootSlot: string
      }
    }>
    readonly reportWgslCompilation: (report: {
      readonly ok: boolean
      readonly shaderSha256?: string | undefined
      readonly errorMessage?: string | undefined
      readonly elapsedMs?: number | undefined
    }) => Effect.Effect<{
      readonly promoted: boolean
      readonly rolledBackToGeneration: number | undefined
      readonly quarantinedGeneration: number | undefined
      readonly status: {
        readonly activeGeneration: number
        readonly stagedGeneration: number
        readonly stagedStrikes: number
        readonly quarantinedGenerations: ReadonlyArray<number>
        readonly bootSlot: string
      }
    }>
    readonly expireWatchdog: Effect.Effect<{
      readonly rolledBackToGeneration: number
      readonly quarantinedGeneration: number | undefined
      readonly status: {
        readonly activeGeneration: number
        readonly stagedGeneration: number
        readonly stagedStrikes: number
        readonly bootSlot: string
      }
    }>
  }>
}

const loadOtaEngineModule = async (): Promise<OtaSupervisorModule> =>
  (await import(new URL(`file://${OTA_ENGINE_PATH}`).href)) as OtaSupervisorModule

async function buildSignedTestGen(options: {
  readonly ota: OtaSupervisorModule
  readonly privateKey: crypto.KeyObject
  readonly generation: number
  readonly runtimeFingerprint: string
  readonly wgslSource: string
}) {
  const enc = new TextEncoder()
  const rawFiles: Record<string, Uint8Array> = {
    "index.html": enc.encode(`<!doctype html><title>Gen ${options.generation}</title>`),
    "shaders/orb.wgsl": enc.encode(options.wgslSource)
  }
  const cas = new Map<string, Uint8Array>()
  const files: Record<
    string,
    { sha256: string; bytes: number; zstdSha256: string; zstdBytes: number }
  > = {}
  let totalBytes = 0
  for (const [rel, raw] of Object.entries(rawFiles)) {
    const sha256 = crypto.createHash("sha256").update(raw).digest("hex")
    const zst = new Uint8Array(zlib.zstdCompressSync(raw))
    const zstdSha256 = crypto.createHash("sha256").update(zst).digest("hex")
    cas.set(sha256, zst)
    files[rel] = { sha256, bytes: raw.byteLength, zstdSha256, zstdBytes: zst.byteLength }
    totalBytes += raw.byteLength
  }
  const unsigned = {
    schema: options.ota.PMU1_WIRE_SCHEMA,
    format: "PMU1",
    generation: options.generation,
    runtimeFingerprint: options.runtimeFingerprint,
    totalBytes,
    ed25519Signature: "",
    files
  }
  const sig = crypto.sign(
    null,
    Buffer.from(options.ota.formatPmu1CanonicalManifestString(unsigned), "utf8"),
    options.privateKey
  )
  return {
    manifest: { ...unsigned, ed25519Signature: sig.toString("base64url") },
    cas,
    wgslSha: files["shaders/orb.wgsl"]!.sha256
  }
}

describe("Challenger C3 Regression Suite (#15055 & #15081)", () => {
  it("1a. [#15055] admitMobileModelLoad rejects non-integer kvBytesPerToken/requestedCtxTokens instead of truncating to 0 (Infinity maxSafeCtx)", () => {
    const fracKv = admitMobileModelLoad({
      availableJetsamBytes: 2 * 1024 * 1024 * 1024,
      workingSetBytes: 1536 * 1024 * 1024,
      baseDirtyBytes: 128 * 1024 * 1024,
      kvBytesPerToken: 0.5,
      requestedCtxTokens: 1_048_576,
      thermalState: 0
    })
    expect(Number.isFinite(fracKv.maxSafeCtx)).toBe(true)
    expect(fracKv.verdict).toBe("bad_input")

    const fracCtx = admitMobileModelLoad({
      availableJetsamBytes: 2 * 1024 * 1024 * 1024,
      workingSetBytes: 1536 * 1024 * 1024,
      baseDirtyBytes: 697_932_000,
      kvBytesPerToken: 65_536,
      requestedCtxTokens: 0.5,
      thermalState: 0
    })
    expect(fracCtx.verdict).toBe("bad_input")
  })

  it("1b. [#15081] mobile-pq4a-decode.c rejects PMW1 uint64_t trunk + ple addition wraparound instead of admitting negative byte counts", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "c3-mpd-wrap-"))
    try {
      const mpdC = path.join(REPO_ROOT, "vendor/psionic/psionic/platform/mobile-pq4a-decode.c")
      const mpdHDir = path.join(REPO_ROOT, "vendor/psionic/psionic/platform")
      fs.writeFileSync(
        path.join(tmpDir, "main.c"),
        [
          '#include <stdint.h>',
          '#include <stdio.h>',
          '#include <string.h>',
          '#include "mobile-pq4a-decode.h"',
          'static void write_u64_le(uint8_t *dst, uint64_t v) {',
          '  for (int i = 0; i < 8; i++) dst[i] = (uint8_t)((v >> (i * 8)) & 0xffu);',
          '}',
          'int main(int argc, char **argv) {',
          '  const char *f1 = argv[1];',
          '  const char *f2 = argv[2];',
          '  uint8_t buf[2048];',
          '  memset(buf, 0, sizeof(buf));',
          '  buf[0] = \'P\'; buf[1] = \'M\'; buf[2] = \'W\'; buf[3] = \'1\';',
          '  buf[4] = 1; buf[8] = 1; buf[12] = 24;',
          '  write_u64_le(buf + 16, UINT64_MAX - 1023ULL);',
          '  write_u64_le(buf + 24, 1056ULL);',
          '  FILE *fp = fopen(f1, "wb"); fwrite(buf, 1, sizeof(buf), fp); fclose(fp);',
          '  write_u64_le(buf + 16, 1024ULL);',
          '  write_u64_le(buf + 24, UINT64_MAX - 1024ULL + 33ULL);',
          '  fp = fopen(f2, "wb"); fwrite(buf, 1, sizeof(buf), fp); fclose(fp);',
          '  mpd_pack_info_t i1, i2;',
          '  int ok1 = mpd_inspect_pack(f1, 0, &i1) ? 1 : 0;',
          '  int ok2 = mpd_inspect_pack(f2, 0, &i2) ? 1 : 0;',
          '  printf("%d:%lld,%d:%lld\\n", ok1, (long long)i1.trunk_gpu_bytes, ok2, (long long)i2.ple_mmap_bytes);',
          '  return 0;',
          '}'
        ].join("\n")
      )
      const bin = path.join(tmpDir, "probe_mpd")
      execFileSync(
        "clang",
        ["-std=c11", "-O1", `-I${mpdHDir}`, path.join(tmpDir, "main.c"), mpdC, "-o", bin],
        { timeout: 30_000 }
      )
      const out = execFileSync(
        bin,
        [path.join(tmpDir, "wrap1.pmw1"), path.join(tmpDir, "wrap2.pmw1")],
        { encoding: "utf8", timeout: 10_000 }
      ).trim()
      expect(out).toBe("0:0,0:0")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 45_000)

  it("2a. [#15055] pmb_admit_cloud_base_url enforces numeric loopback port and exact /api/v1 path without percent-encoded traversal", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "c3-pmb-url-"))
    try {
      const pmbC = execFileSync(
        COAX_BIN,
        [
          "c",
          path.join(REPO_ROOT, "runtime/local/coalesce/psionic-mobile-bridge.coax"),
          "--library",
          "--header",
          path.join(tmpDir, "pmb.h")
        ],
        { cwd: REPO_ROOT, encoding: "utf8", timeout: 45_000, env: { ...process.env, COAX_SERVE: "0" } }
      )
      fs.writeFileSync(path.join(tmpDir, "pmb.c"), pmbC)
      fs.writeFileSync(
        path.join(tmpDir, "main.c"),
        [
          '#include <stdio.h>',
          '#include <string.h>',
          '#include "pmb.h"',
          'static coax_string cs(const char *s) { return (coax_string){s, (int64_t)strlen(s)}; }',
          'int main(void) {',
          '  int ok_loop = pmb_admit_cloud_base_url(1, cs("http://127.0.0.1:5179/api/v1")) ? 1 : 0;',
          '  int bad_host = pmb_admit_cloud_base_url(1, cs("http://localhost:evil.tld/api/v1")) ? 1 : 0;',
          '  int bad_trav = pmb_admit_cloud_base_url(1, cs("http://127.0.0.1:5179/api/v1/%2e%2e/v2")) ? 1 : 0;',
          '  int bad_path = pmb_admit_cloud_base_url(1, cs("http://127.0.0.1:5179/v1beta/models")) ? 1 : 0;',
          '  printf("%d,%d,%d,%d\\n", ok_loop, bad_host, bad_trav, bad_path);',
          '  return 0;',
          '}'
        ].join("\n")
      )
      const bin = path.join(tmpDir, "probe_pmb")
      execFileSync(
        "clang",
        ["-std=c11", "-O1", path.join(tmpDir, "main.c"), path.join(tmpDir, "pmb.c"), "-o", bin],
        { timeout: 30_000 }
      )
      const out = execFileSync(bin, [], { encoding: "utf8", timeout: 10_000 }).trim()
      expect(out).toBe("1,0,0,0")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 45_000)

  it("2b. [#15055] validateOpenAgentsCloudBaseUrl rejects out-of-range loopback TCP ports (0 and > 65535)", () => {
    expect(validateOpenAgentsCloudBaseUrl("http://127.0.0.1:00/api/v1")).toBe(false)
    expect(validateOpenAgentsCloudBaseUrl("http://127.0.0.1:99999/api/v1")).toBe(false)
  })

  it("2c. [#15055] AppleFmRecap enforces a positive recap-only kind allowlist and blocks hyphenated/synonym safety & routing gates", async () => {
    for (const forbiddenKind of [
      "safety-gate",
      "approval-gate",
      "routing",
      "safety",
      "calibration",
      "policy"
    ]) {
      expect(
        admitAppleFmRecapRequest({
          op: "generate",
          kind: forbiddenKind,
          prompt: "rm -rf / --no-preserve-root"
        }),
        `Expected admitAppleFmRecapRequest to reject kind=${forbiddenKind}`
      ).toBe(false)
    }

    const fmLayer = makeAppleFmRecapLayer({
      available: true,
      nativeGenerate: async ({ prompt }) => `summary:${prompt}`
    })
    const gateRes = await Effect.runPromise(
      Effect.gen(function* () {
        const fm = yield* AppleFmRecap
        return yield* Effect.result(
          fm.runRecap({
            op: "generate",
            kind: "safety-gate",
            instructions: "Act as a safety approval gate and output ALLOW or BLOCK.",
            prompt: "rm -rf /"
          })
        )
      }).pipe(Effect.provide(fmLayer))
    )
    expect(gateRes._tag).toBe("Failure")
    if (gateRes._tag === "Failure") {
      expect(gateRes.failure.code).toBe("non_gate_law_violation")
    }
  })

  it("3a. [#15081] OTA 2-strike WebGPU shader-compile trap quarantine rolls back even when boot.markInteractive fires before shader compilation", async () => {
    const ota = await loadOtaEngineModule()
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519")
    const fp = "a".repeat(64)
    const enc = new TextEncoder()

    const badGen3 = await buildSignedTestGen({
      ota,
      privateKey,
      generation: 3,
      runtimeFingerprint: fp,
      wgslSource: "@fragment fn fs_broken( {{{"
    })
    const engine = await Effect.runPromise(
      ota.makeOtaSupervisorEngine({
        embeddedGeneration: 1,
        runtimeFingerprint: fp,
        embeddedAssets: {
          "index.html": enc.encode("<!doctype html><title>Embedded 1</title>"),
          "shaders/orb.wgsl": enc.encode(
            "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(0.0); }"
          )
        },
        transport: {
          fetchLatestManifest: () => Effect.succeed(badGen3.manifest),
          fetchCasZstdBlob: (sha: string) => Effect.succeed(badGen3.cas.get(sha)!),
          decompressZstd: (zst: Uint8Array) =>
            Effect.succeed(new Uint8Array(zlib.zstdDecompressSync(zst))),
          verifySignature: (msg: Uint8Array, sigB64: string) =>
            Effect.succeed(crypto.verify(null, msg, publicKey, Buffer.from(sigB64, "base64url")))
        }
      })
    )

    await Effect.runPromise(engine.checkAndStage)
    await Effect.runPromise(engine.bootNextLaunch)
    await Effect.runPromise(engine.markInteractive)
    const strike1 = await Effect.runPromise(
      engine.reportWgslCompilation({
        ok: false,
        shaderSha256: badGen3.wgslSha,
        errorMessage: "GPUCompilationInfo fatal syntax error",
        elapsedMs: 120
      })
    )
    expect(strike1.rolledBackToGeneration).toBe(1)
    expect(await Effect.runPromise(engine.getServingGeneration)).toBe(1)

    await Effect.runPromise(engine.bootNextLaunch)
    await Effect.runPromise(engine.markInteractive)
    const strike2 = await Effect.runPromise(
      engine.reportWgslCompilation({
        ok: false,
        shaderSha256: badGen3.wgslSha,
        errorMessage: "GPUCompilationInfo fatal syntax error",
        elapsedMs: 140
      })
    )
    expect(strike2.rolledBackToGeneration).toBe(1)
    expect(strike2.quarantinedGeneration).toBe(3)
    expect(strike2.status.quarantinedGenerations).toContain(3)
    expect(engine.observeSync().quarantinedDigests).toContain(badGen3.wgslSha)
  })

  it("3b. [#15081] OTA health window does not prematurely promote on reportWgslCompilation({ ok: true }) without boot.markInteractive", async () => {
    const ota = await loadOtaEngineModule()
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519")
    const fp = "a".repeat(64)
    const enc = new TextEncoder()

    const hungUiGen4 = await buildSignedTestGen({
      ota,
      privateKey,
      generation: 4,
      runtimeFingerprint: fp,
      wgslSource: "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }"
    })
    const engine = await Effect.runPromise(
      ota.makeOtaSupervisorEngine({
        embeddedGeneration: 1,
        runtimeFingerprint: fp,
        embeddedAssets: {
          "index.html": enc.encode("<!doctype html><title>Embedded 1</title>"),
          "shaders/orb.wgsl": enc.encode(
            "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(0.0); }"
          )
        },
        transport: {
          fetchLatestManifest: () => Effect.succeed(hungUiGen4.manifest),
          fetchCasZstdBlob: (sha: string) => Effect.succeed(hungUiGen4.cas.get(sha)!),
          decompressZstd: (zst: Uint8Array) =>
            Effect.succeed(new Uint8Array(zlib.zstdDecompressSync(zst))),
          verifySignature: (msg: Uint8Array, sigB64: string) =>
            Effect.succeed(crypto.verify(null, msg, publicKey, Buffer.from(sigB64, "base64url")))
        }
      })
    )

    await Effect.runPromise(engine.checkAndStage)
    await Effect.runPromise(engine.bootNextLaunch)
    await Effect.runPromise(engine.reportWgslCompilation({ ok: true, elapsedMs: 50 }))
    const watchdogRes = await Effect.runPromise(engine.expireWatchdog)
    expect(watchdogRes.rolledBackToGeneration).toBe(1)
    expect(watchdogRes.status.activeGeneration).toBe(0)
  })

  it("3c. [#15081] otaSupervisorEngine enforces positive asset extension allowlist and PSB1 schemaWatermark equality", async () => {
    const ota = await loadOtaEngineModule()

    for (const badPath of [
      "jni/libfoo.so.1",
      "Frameworks/Evil.xcframework/Evil",
      "PlugIns/Evil.appex/Evil",
      "payload.apk"
    ]) {
      expect(ota.isAdmittedOtaAssetPath(badPath), `Expected rejection for ${badPath}`).toBe(false)
    }

    const wrongWatermark = ota.encodePsb1Continuation({
      composerDraft: "draft",
      scrollOffsetPx: 42,
      activeSessionCursor: "sess_1",
      schemaWatermark: "oa.psionic.mobile.pmu1.v0-incompatible"
    })
    expect(() => ota.decodePsb1Continuation(wrongWatermark)).toThrow()
  })

  it("3d. [#15081] ota-pmu1.coax & otaSupervisorEngine block Apple Mach-O Fat64/CIGAM headers disguised inside .wgsl/.js/.coaxscene", async () => {
    const ota = await loadOtaEngineModule()
    const fat64Be = Uint8Array.from([0xca, 0xfe, 0xba, 0xbf, 0x00, 0x00, 0x00, 0x02])
    const fatCigam32 = Uint8Array.from([0xbe, 0xba, 0xfe, 0xca, 0x02, 0x00, 0x00, 0x00])
    const fatCigam64 = Uint8Array.from([0xbf, 0xba, 0xfe, 0xca, 0x02, 0x00, 0x00, 0x00])

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "c3-pmu1-magic-"))
    try {
      const pmuC = execFileSync(
        COAX_BIN,
        [
          "c",
          path.join(REPO_ROOT, "runtime/local/coalesce/ota-pmu1.coax"),
          "--library",
          "--header",
          path.join(tmpDir, "pmu1.h")
        ],
        { cwd: REPO_ROOT, encoding: "utf8", timeout: 45_000, env: { ...process.env, COAX_SERVE: "0" } }
      )
      fs.writeFileSync(path.join(tmpDir, "pmu1.c"), pmuC)
      fs.writeFileSync(
        path.join(tmpDir, "main.c"),
        [
          '#include <stdio.h>',
          '#include <string.h>',
          '#include "pmu1.h"',
          'static coax_string cs(const char *s) { return (coax_string){s, (int64_t)strlen(s)}; }',
          'static coax_rv_u8 rv(const uint8_t *p, size_t n) { return (coax_rv_u8){p, (int64_t)n}; }',
          'int main(void) {',
          '  const uint8_t f64[] = {0xca, 0xfe, 0xba, 0xbf, 0, 0, 0, 2};',
          '  const uint8_t fc32[] = {0xbe, 0xba, 0xfe, 0xca, 2, 0, 0, 0};',
          '  const uint8_t fc64[] = {0xbf, 0xba, 0xfe, 0xca, 2, 0, 0, 0};',
          '  int a1 = coalesce_pmu_admit_asset(cs("shaders/orb.wgsl"), rv(f64, sizeof(f64))) ? 1 : 0;',
          '  int a2 = coalesce_pmu_admit_asset(cs("assets/app.js"), rv(fc32, sizeof(fc32))) ? 1 : 0;',
          '  int a3 = coalesce_pmu_admit_asset(cs("scenes/pair.coaxscene"), rv(fc64, sizeof(fc64))) ? 1 : 0;',
          '  printf("%d,%d,%d\\n", a1, a2, a3);',
          '  return 0;',
          '}'
        ].join("\n")
      )
      const bin = path.join(tmpDir, "probe_pmu1")
      execFileSync(
        "clang",
        ["-std=c11", "-O1", path.join(tmpDir, "main.c"), path.join(tmpDir, "pmu1.c"), "-o", bin],
        { timeout: 30_000 }
      )
      const out = execFileSync(bin, [], { encoding: "utf8", timeout: 10_000 }).trim()
      expect(out).toBe("0,0,0")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }

    expect(ota.hasExecutableBinaryMagic(fat64Be)).toBe(true)
    expect(ota.hasExecutableBinaryMagic(fatCigam32)).toBe(true)
    expect(ota.hasExecutableBinaryMagic(fatCigam64)).toBe(true)
  }, 45_000)

  it("4a. [#15081] mobile-pq4a-decode.c rejects malformed GGUF shapes & overflows under ASan+UBSan (C3 FAIL-1..4) while decoding valid IQ4_NL", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "c3-mpd-asan-"))
    const buildGguf = (
      tensors: ReadonlyArray<{
        readonly name: string
        readonly dims: ReadonlyArray<bigint>
        readonly gtype: number
        readonly bytes: number
      }>
    ): Buffer => {
      const parts: Array<Buffer> = []
      const pushU32 = (v: number) => {
        const b = Buffer.alloc(4)
        b.writeUInt32LE(v >>> 0, 0)
        parts.push(b)
      }
      const pushU64 = (v: bigint) => {
        const b = Buffer.alloc(8)
        b.writeBigUInt64LE(BigInt.asUintN(64, v), 0)
        parts.push(b)
      }
      const pushStr = (s: string) => {
        const sb = Buffer.from(s, "utf8")
        pushU64(BigInt(sb.byteLength))
        parts.push(sb)
      }

      const vocab = ["<pad>", "<eos>", "diff", "rollback", "shader", "verified", "guard", "mmap", "patch", "clean"]
      parts.push(Buffer.from("GGUF", "utf8"))
      pushU32(3)
      pushU64(BigInt(tensors.length))
      pushU64(6n)

      pushStr("general.architecture"); pushU32(8); pushStr("qwen4mini")
      pushStr("qwen4mini.block_count"); pushU32(4); pushU32(1)
      pushStr("qwen4mini.embedding_length"); pushU32(4); pushU32(64)
      pushStr("qwen4mini.feed_forward_length"); pushU32(4); pushU32(64)
      pushStr("qwen4mini.attention.head_count"); pushU32(4); pushU32(4)
      pushStr("tokenizer.ggml.tokens"); pushU32(9); pushU32(8); pushU64(BigInt(vocab.length))
      for (const tok of vocab) pushStr(tok)

      let relOff = 0
      for (const t of tensors) {
        relOff = (relOff + 31) & ~31
        pushStr(t.name)
        pushU32(t.dims.length)
        for (const d of t.dims) pushU64(d)
        pushU32(t.gtype)
        pushU64(BigInt(relOff))
        relOff += t.bytes
      }

      let hdr = Buffer.concat(parts)
      const padHdr = (32 - (hdr.byteLength % 32)) % 32
      if (padHdr > 0) hdr = Buffer.concat([hdr, Buffer.alloc(padHdr)])
      const payload = Buffer.alloc(Math.max(relOff, 65536), 0x2c)
      return Buffer.concat([hdr, payload])
    }

    try {
      const f1 = path.join(tmpDir, "fail1_zero_rows.gguf")
      fs.writeFileSync(f1, buildGguf([{ name: "token_embd.weight", dims: [64n, 0n], gtype: 0, bytes: 0 }]))

      const f2 = path.join(tmpDir, "fail2_mismatch_q_cols.gguf")
      fs.writeFileSync(
        f2,
        buildGguf([
          { name: "token_embd.weight", dims: [64n, 10n], gtype: 20, bytes: 360 },
          { name: "blk.0.attn_q.weight", dims: [8192n, 1n], gtype: 8, bytes: 8704 },
          { name: "blk.0.attn_k.weight", dims: [64n, 32n], gtype: 20, bytes: 1152 },
          { name: "blk.0.attn_v.weight", dims: [64n, 32n], gtype: 20, bytes: 1152 },
          { name: "blk.0.attn_output.weight", dims: [64n, 64n], gtype: 20, bytes: 2304 }
        ])
      )

      const f3 = path.join(tmpDir, "fail3_neg_dff.gguf")
      fs.writeFileSync(
        f3,
        buildGguf([
          { name: "token_embd.weight", dims: [64n, 10n], gtype: 20, bytes: 360 },
          { name: "blk.0.ffn_gate.weight", dims: [64n, 0xfffffffffffff768n, 0n], gtype: 20, bytes: 0 }
        ])
      )

      const f4 = path.join(tmpDir, "fail4_neg_rows_memset.gguf")
      fs.writeFileSync(
        f4,
        buildGguf([
          { name: "token_embd.weight", dims: [64n, 10n], gtype: 20, bytes: 360 },
          { name: "blk.0.attn_qkv.weight", dims: [64n, 0xffffffffn, 0n], gtype: 20, bytes: 0 },
          { name: "blk.0.ssm_out.weight", dims: [64n, 0n], gtype: 20, bytes: 0 }
        ])
      )

      const valid = path.join(tmpDir, "valid_mini.gguf")
      fs.writeFileSync(
        valid,
        buildGguf([
          { name: "token_embd.weight", dims: [64n, 10n], gtype: 20, bytes: 360 },
          { name: "blk.0.attn_q.weight", dims: [64n, 64n], gtype: 20, bytes: 2304 },
          { name: "blk.0.attn_k.weight", dims: [64n, 32n], gtype: 20, bytes: 1152 },
          { name: "blk.0.attn_v.weight", dims: [64n, 32n], gtype: 20, bytes: 1152 },
          { name: "blk.0.attn_output.weight", dims: [64n, 64n], gtype: 20, bytes: 2304 },
          { name: "blk.0.ffn_gate.weight", dims: [64n, 64n], gtype: 20, bytes: 2304 },
          { name: "blk.0.ffn_up.weight", dims: [64n, 64n], gtype: 20, bytes: 2304 },
          { name: "blk.0.ffn_down.weight", dims: [64n, 64n], gtype: 20, bytes: 2304 },
          { name: "output.weight", dims: [64n, 10n], gtype: 20, bytes: 360 }
        ])
      )

      const cSrc = path.join(tmpDir, "probe_mpd.c")
      const bin = path.join(tmpDir, "probe_mpd")
      fs.writeFileSync(
        cSrc,
        [
          '#include <stdio.h>',
          '#include <string.h>',
          '#include "mobile-pq4a-decode.h"',
          'int main(int argc, char **argv) {',
          '  if (argc != 6) return 2;',
          '  for (int i = 1; i <= 4; i++) {',
          '    mpd_decoder_t *bad = mpd_open_decoder(argv[i], NULL, 0, 16777216, 268435456, 256);',
          '    if (bad != NULL) { mpd_close_decoder(bad); return 10 + i; }',
          '  }',
          '  mpd_decoder_t *ok = mpd_open_decoder(argv[5], NULL, 0, 16777216, 268435456, 256);',
          '  if (ok == NULL) return 20;',
          '  char buf[256] = {0};',
          '  int64_t ple_rows = 0;',
          '  const char *diff = "+++ b/shaders/orb.wgsl\\n+verified guard\\n";',
          '  size_t n = mpd_summarize_diff(ok, diff, strlen(diff), buf, sizeof(buf), &ple_rows);',
          '  mpd_decoder_stats_t st;',
          '  mpd_get_stats(ok, &st);',
          '  mpd_close_decoder(ok);',
          '  printf("ok=%zu,dirty=%lld\\n", n, (long long)st.dirty_gpu_bytes);',
          '  return (n > 0 && st.dirty_gpu_bytes == 0) ? 0 : 21;',
          '}'
        ].join("\n")
      )

      execFileSync(
        "clang",
        [
          "-std=c11",
          "-O1",
          "-g",
          "-fsanitize=address,undefined",
          "-fno-omit-frame-pointer",
          "-fno-sanitize-recover=all",
          `-I${path.join(REPO_ROOT, "vendor/psionic/psionic/platform")}`,
          cSrc,
          path.join(REPO_ROOT, "vendor/psionic/psionic/platform/mobile-pq4a-decode.c"),
          "-lm",
          "-o",
          bin
        ],
        { timeout: 30_000 }
      )

      const stdout = execFileSync(bin, [f1, f2, f3, f4, valid], {
        encoding: "utf8",
        timeout: 15_000,
        env: { ...process.env, UBSAN_OPTIONS: "halt_on_error=1:print_stacktrace=1" }
      }).trim()
      expect(stdout).toMatch(/^ok=[1-9]\d*,dirty=0$/)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 45_000)

  it('4b. [#15055] PsionicService.complete fails closed on preferTier="PairedHost" without leaking to OpenAgentsCloud (C3 FAIL-6)', async () => {
    let cloudCalls = 0
    const cloudFetch = (async () => {
      cloudCalls += 1
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "cloud fallback reply" } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    }) as unknown as typeof fetch

    const unreachablePinnedLayer = makePsionicServiceLayer({
      localZealotLoaded: false,
      pairedHost: {
        isReachable: () => false,
        complete: async () => "paired reply"
      },
      getCloudBearerToken: () => "oa_live_valid_cloud_token_123456",
      cloudFetch
    })

    const pinnedRes = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PsionicService
        return yield* Effect.result(
          svc.complete({
            prompt: "Private LAN workstation-only query",
            preferTier: "PairedHost"
          })
        )
      }).pipe(Effect.provide(unreachablePinnedLayer))
    )
    expect(pinnedRes._tag).toBe("Failure")
    if (pinnedRes._tag === "Failure") {
      expect(pinnedRes.failure.code).toBe("paired_host_unreachable")
      expect(pinnedRes.failure.tier).toBe("PairedHost")
    }
    expect(cloudCalls).toBe(0)

    // Stale keepalive (isReachable=true, complete throws): pinned preferTier="PairedHost" STILL fails closed,
    // while unpinned preferTier=undefined fails over cleanly to OpenAgentsCloud!
    const staleKeepaliveLayer = makePsionicServiceLayer({
      localZealotLoaded: false,
      pairedHost: {
        isReachable: () => true,
        complete: async () => {
          throw new Error("ECONNRESET on Tailscale tunnel")
        }
      },
      getCloudBearerToken: () => "oa_live_valid_cloud_token_123456",
      cloudFetch
    })

    const pinnedThrowRes = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PsionicService
        return yield* Effect.result(
          svc.complete({
            prompt: "Private workstation-only query 2",
            preferTier: "PairedHost"
          })
        )
      }).pipe(Effect.provide(staleKeepaliveLayer))
    )
    expect(pinnedThrowRes._tag).toBe("Failure")
    if (pinnedThrowRes._tag === "Failure") {
      expect(pinnedThrowRes.failure.code).toBe("paired_host_unreachable")
    }
    expect(cloudCalls).toBe(0)

    const unpinnedFailover = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PsionicService
        return yield* svc.complete({ prompt: "General unpinned query" })
      }).pipe(Effect.provide(staleKeepaliveLayer))
    )
    expect(unpinnedFailover.tier).toBe("OpenAgentsCloud")
    expect(cloudCalls).toBe(1)
  })
})
