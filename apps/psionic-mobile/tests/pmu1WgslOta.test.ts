import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { bundlePmu1Ota } from "../scripts/bundle-ota.mjs"
import {
  computeMobileRuntimeFingerprint,
  verifyPmu1CanonicalPayload
} from "../scripts/pmu1-format.mjs"
import {
  buildEdgeDecoderInspectorRows,
  EDGE_DECODER_MIN_RESERVE_BYTES,
  previewEdgeDecoderAdmission
} from "../src/edgeDecoderUi.ts"
import { probeStagedOtaShaderAndSceneAssets } from "../src/App.ts"
import {
  decodePsb1Continuation,
  encodePsb1Continuation,
  hasExecutableBinaryMagic,
  makeOtaSupervisorEngine,
  OTA_HEALTH_WINDOW_MS,
  OTA_MAX_QUARANTINE_STRIKES,
  type Pmu1ManifestWire
} from "../src/otaSupervisorEngine.ts"

const testDir = path.dirname(fileURLToPath(import.meta.url))
const appRoot = path.resolve(testDir, "..")
const repoRoot = path.resolve(appRoot, "../..")

function makeEd25519TestJwkPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519")
  const pubJwk = publicKey.export({ format: "jwk" }) as { x: string }
  const privJwk = privateKey.export({ format: "jwk" }) as { d: string; x: string }
  return { publicJwkX: pubJwk.x, privateJwkD: privJwk.d }
}

describe("M8 (#15081): PMU1 WGSL/Scene OTA, PSB1 draft continuation, 2-strike rollback & compact PLE mmap policy", () => {
  it("admits .wgsl and .coaxscene while rejecting .framework/.metallib and disguised Wasm/ELF/Mach-O/DEX magics", () => {
    expect(OTA_HEALTH_WINDOW_MS).toBe(30_000)
    expect(OTA_MAX_QUARANTINE_STRIKES).toBe(2)

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pmu1-wgsl-ota-"))
    try {
      const keys = makeEd25519TestJwkPair()
      const fp = computeMobileRuntimeFingerprint(repoRoot)

      // Valid bundle containing .wgsl and .coaxscene
      const distValid = path.join(tmpRoot, "dist-valid")
      fs.mkdirSync(path.join(distValid, "shaders"), { recursive: true })
      fs.mkdirSync(path.join(distValid, "scenes"), { recursive: true })
      fs.writeFileSync(path.join(distValid, "index.html"), "<!doctype html><title>WGSL v2</title>")
      fs.writeFileSync(
        path.join(distValid, "shaders/orb.wgsl"),
        "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(0.1, 0.9, 0.6, 1.0); }"
      )
      fs.writeFileSync(path.join(distValid, "scenes/pair.coaxscene"), '{"version":1,"nodes":["orb"]}')

      const validOut = path.join(tmpRoot, "out-valid")
      const bundled = bundlePmu1Ota({
        repoRoot,
        distDir: distValid,
        outDir: validOut,
        generation: 2,
        runtimeFingerprintOverride: fp,
        privateJwkD: keys.privateJwkD,
        publicJwkX: keys.publicJwkX
      })
      const parsedManifest = JSON.parse(
        fs.readFileSync(bundled.manifestPath, "utf8")
      ) as Pmu1ManifestWire
      expect(Object.keys(parsedManifest.files).sort()).toEqual([
        "index.html",
        "scenes/pair.coaxscene",
        "shaders/orb.wgsl"
      ])

      // Reject .metallib and .framework paths
      for (const badRel of ["shaders/evil.metallib", "Frameworks/Evil.framework/Info.json"]) {
        const badDist = path.join(tmpRoot, `dist-${path.basename(badRel)}`)
        const fullTarget = path.join(badDist, badRel)
        fs.mkdirSync(path.dirname(fullTarget), { recursive: true })
        fs.writeFileSync(path.join(badDist, "index.html"), "<!doctype html>")
        fs.writeFileSync(fullTarget, "plain text")
        expect(() =>
          bundlePmu1Ota({
            repoRoot,
            distDir: badDist,
            outDir: path.join(tmpRoot, `out-${path.basename(badRel)}`),
            generation: 3,
            runtimeFingerprintOverride: fp,
            privateJwkD: keys.privateJwkD,
            publicJwkX: keys.publicJwkX
          })
        ).toThrow(/Forbidden OTA asset path/)
      }

      // Reject disguised native binary magics inside shaders/orb.wgsl (including Fat64 & CIGAM)
      const magics = [
        Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), // \x00asm
        Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]), // \x7fELF
        Uint8Array.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]), // Mach-O 64 LE
        Uint8Array.from([0xfe, 0xed, 0xfa, 0xcf, 0x01, 0x00, 0x00, 0x0c]), // Mach-O 64 BE
        Uint8Array.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x02]), // Mach-O Fat32 BE
        Uint8Array.from([0xca, 0xfe, 0xba, 0xbf, 0x00, 0x00, 0x00, 0x02]), // Mach-O Fat64 BE
        Uint8Array.from([0xbe, 0xba, 0xfe, 0xca, 0x02, 0x00, 0x00, 0x00]), // Mach-O Fat32 LE
        Uint8Array.from([0xbf, 0xba, 0xfe, 0xca, 0x02, 0x00, 0x00, 0x00]), // Mach-O Fat64 LE
        Uint8Array.from([0x64, 0x65, 0x78, 0x0a, 0x30, 0x33, 0x35, 0x00]) // DEX
      ]
      for (const [idx, magic] of magics.entries()) {
        expect(hasExecutableBinaryMagic(magic)).toBe(true)
        const magicDist = path.join(tmpRoot, `dist-magic-${idx}`)
        fs.mkdirSync(path.join(magicDist, "shaders"), { recursive: true })
        fs.writeFileSync(path.join(magicDist, "index.html"), "<!doctype html>")
        fs.writeFileSync(path.join(magicDist, "shaders/orb.wgsl"), Buffer.from(magic))
        expect(() =>
          bundlePmu1Ota({
            repoRoot,
            distDir: magicDist,
            outDir: path.join(tmpRoot, `out-magic-${idx}`),
            generation: 4 + idx,
            runtimeFingerprintOverride: fp,
            privateJwkD: keys.privateJwkD,
            publicJwkX: keys.publicJwkX
          })
        ).toThrow(/Forbidden executable binary magic/)
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("resumes HTTP 206 Range CAS downloads, preserves PSB1 draft across WGSL hot swap, and quarantines bad WGSL after 2 strikes", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pmu1-range-wgsl-"))
    try {
      const keys = makeEd25519TestJwkPair()
      const fp = computeMobileRuntimeFingerprint(repoRoot)

      const dist1 = path.join(tmpRoot, "dist-1")
      fs.mkdirSync(path.join(dist1, "shaders"), { recursive: true })
      fs.writeFileSync(path.join(dist1, "index.html"), "<!doctype html><title>v1</title>")
      fs.writeFileSync(
        path.join(dist1, "shaders/orb.wgsl"),
        "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(0.2, 0.2, 0.2, 1.0); }"
      )

      const dist2 = path.join(tmpRoot, "dist-2")
      fs.mkdirSync(path.join(dist2, "shaders"), { recursive: true })
      fs.writeFileSync(path.join(dist2, "index.html"), "<!doctype html><title>v2-live</title>")
      fs.writeFileSync(
        path.join(dist2, "shaders/orb.wgsl"),
        "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(0.0, 1.0, 0.5, 1.0); }"
      )
      const out2 = path.join(tmpRoot, "out-2")
      const b2 = bundlePmu1Ota({
        repoRoot,
        distDir: dist2,
        outDir: out2,
        generation: 2,
        runtimeFingerprintOverride: fp,
        privateJwkD: keys.privateJwkD,
        publicJwkX: keys.publicJwkX
      })

      let activeManifestPath = b2.manifestPath
      let activeCasDir = b2.casDir
      let simulateInterruptedFirstAttempt = true
      const rangeOffsetsObserved: Array<number> = []

      const engine = await Effect.runPromise(
        makeOtaSupervisorEngine({
          embeddedGeneration: 1,
          runtimeFingerprint: fp,
          embeddedAssets: {
            "index.html": fs.readFileSync(path.join(dist1, "index.html")),
            "shaders/orb.wgsl": fs.readFileSync(path.join(dist1, "shaders/orb.wgsl"))
          },
          transport: {
            fetchLatestManifest: () =>
              Effect.sync(
                () => JSON.parse(fs.readFileSync(activeManifestPath, "utf8")) as Pmu1ManifestWire
              ),
            fetchCasZstdBlob: (sha) =>
              Effect.sync(() => fs.readFileSync(path.join(activeCasDir, `${sha}.zst`))),
            fetchCasZstdBlobRange: (sha, byteOffset) =>
              Effect.sync(() => {
                rangeOffsetsObserved.push(byteOffset)
                const full = fs.readFileSync(path.join(activeCasDir, `${sha}.zst`))
                if (simulateInterruptedFirstAttempt && byteOffset === 0 && full.byteLength > 8) {
                  simulateInterruptedFirstAttempt = false
                  const half = Math.floor(full.byteLength / 2)
                  return {
                    status: 200 as const,
                    chunk: full.subarray(0, half),
                    complete: false
                  }
                }
                if (byteOffset > 0) {
                  return {
                    status: 206 as const,
                    chunk: full.subarray(byteOffset),
                    complete: true
                  }
                }
                return {
                  status: 200 as const,
                  chunk: full,
                  complete: true
                }
              }),
            decompressZstd: (zst) => Effect.sync(() => zlib.zstdDecompressSync(zst)),
            verifySignature: (canonicalUtf8, sigB64Url) =>
              Effect.succeed(
                verifyPmu1CanonicalPayload({
                  canonicalPayload: Buffer.from(canonicalUtf8).toString("utf8"),
                  signatureBase64Url: sigB64Url,
                  publicJwkX: keys.publicJwkX
                })
              )
          }
        })
      )

      // Attempt 1 drops mid-stream, storing partial CAS prefix
      await expect(Effect.runPromise(engine.checkAndStage)).rejects.toThrow(
        /Incomplete Range transfer/
      )
      // Attempt 2 sends Range: bytes=<half>- and completes!
      const stage2 = await Effect.runPromise(engine.checkAndStage)
      expect(stage2.updated).toBe(true)
      expect(stage2.stagedGeneration).toBe(2)
      expect(rangeOffsetsObserved.some((o) => o > 0)).toBe(true)

      // Save PSB1 continuation draft -> safe-boundary live swap succeeds without losing draft!
      const draftInput = {
        composerDraft: "Verify CPU-lazy-mmap PLE keeps 0 wired GPU bytes",
        scrollOffsetPx: 920,
        activeSessionCursor: "sess_m8_live"
      }
      const rawPsb1 = await Effect.runPromise(engine.saveContinuationDraft(draftInput))
      expect(new TextDecoder().decode(rawPsb1.subarray(0, 4))).toBe("PSB1")
      expect(decodePsb1Continuation(encodePsb1Continuation(draftInput)).composerDraft).toBe(
        draftInput.composerDraft
      )

      const applied2 = await Effect.runPromise(
        engine.applyStaged({
          voiceActive: false,
          turnActive: false,
          approvalPending: false,
          hasUnsentDraft: true
        })
      )
      expect(applied2.applied).toBe(true)
      expect(applied2.activeGeneration).toBe(2)

      // Both conditions (boot.markInteractive AND WGSL compilation ok) required to finalize promotion
      const preInteractiveWgsl = await Effect.runPromise(
        engine.reportWgslCompilation({ ok: true, elapsedMs: 120 })
      )
      expect(preInteractiveWgsl.promoted).toBe(false)
      const markOk2 = await Effect.runPromise(engine.markInteractive)
      expect(markOk2.promotedGeneration).toBe(2)
      expect(markOk2.status.activeGeneration).toBe(2)

      const liveShader2 = await Effect.runPromise(engine.getServingAsset("shaders/orb.wgsl"))
      expect(new TextDecoder().decode(liveShader2)).toContain("vec4<f32>(0.0, 1.0, 0.5, 1.0)")
      const restoredDraft = await Effect.runPromise(engine.restoreContinuationDraft)
      expect(restoredDraft?.composerDraft).toBe(draftInput.composerDraft)
      expect(restoredDraft?.scrollOffsetPx).toBe(920)

      // Stage Gen 3 with broken WGSL shader -> 2 strikes roll back to Gen 2 and quarantine Gen 3 + shader digest!
      const dist3 = path.join(tmpRoot, "dist-3")
      fs.mkdirSync(path.join(dist3, "shaders"), { recursive: true })
      fs.writeFileSync(path.join(dist3, "index.html"), "<!doctype html><title>v3-bad-wgsl</title>")
      const badWgslText = "@fragment fn fs_main(BROKEN_SYNTAX {{{{"
      fs.writeFileSync(path.join(dist3, "shaders/orb.wgsl"), badWgslText)
      const badWgslSha = crypto.createHash("sha256").update(badWgslText).digest("hex")
      const out3 = path.join(tmpRoot, "out-3")
      const b3 = bundlePmu1Ota({
        repoRoot,
        distDir: dist3,
        outDir: out3,
        generation: 3,
        runtimeFingerprintOverride: fp,
        privateJwkD: keys.privateJwkD,
        publicJwkX: keys.publicJwkX
      })
      activeManifestPath = b3.manifestPath
      activeCasDir = b3.casDir

      await Effect.runPromise(engine.checkAndStage)
      await Effect.runPromise(engine.bootNextLaunch)
      const strike1 = await Effect.runPromise(
        engine.reportWgslCompilation({
          ok: false,
          shaderSha256: badWgslSha,
          errorMessage: "expected ')' in fragment parameters",
          elapsedMs: 45
        })
      )
      expect(strike1.rolledBackToGeneration).toBe(2)
      expect(strike1.quarantinedGeneration).toBeUndefined()
      expect(strike1.status.stagedStrikes).toBe(1)

      await Effect.runPromise(engine.bootNextLaunch)
      const strike2 = await Effect.runPromise(
        engine.reportWgslCompilation({
          ok: false,
          shaderSha256: badWgslSha,
          errorMessage: "expected ')' in fragment parameters",
          elapsedMs: 45
        })
      )
      expect(strike2.rolledBackToGeneration).toBe(2)
      expect(strike2.quarantinedGeneration).toBe(3)
      expect(strike2.status.quarantinedGenerations).toEqual([3])
      expect(engine.observeSync().quarantinedDigests).toEqual([badWgslSha])

      // Verify healthy Gen 2 shader & PSB1 draft remain 100% intact after rollback
      const shaderAfterRollback = await Effect.runPromise(engine.getServingAsset("shaders/orb.wgsl"))
      expect(new TextDecoder().decode(shaderAfterRollback)).toContain("vec4<f32>(0.0, 1.0, 0.5, 1.0)")
      const draftAfterRollback = await Effect.runPromise(engine.restoreContinuationDraft)
      expect(draftAfterRollback?.composerDraft).toBe(draftInput.composerDraft)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("keeps ple_mmap_bytes at 0 wired GPU bytes in EdgeDecoderUi and stays within Darklit v2 <= 35-word budget", () => {
    const preview = previewEdgeDecoderAdmission({
      spec: {
        modelId: "qwen4-edge-1.7b",
        quantFormat: "PQ4A",
        trunkGpuBytes: 600 * 1024 * 1024,
        pleMmapBytes: 1536 * 1024 * 1024,
        kvBytesPerToken: 32_768,
        requestedCtxTokens: 2048
      },
      availableJetsamBytes: 4 * 1024 * 1024 * 1024,
      workingSetBytes: 3 * 1024 * 1024 * 1024
    })
    expect(preview.admitted).toBe(true)
    expect(preview.wiredGpuPleBytes).toBe(0)
    expect(preview.cpuLazyPleMmapBytes).toBe(1536 * 1024 * 1024)
    expect(preview.safeBudgetBytes).toBe(
      Math.floor((4 * 1024 * 1024 * 1024 * 45) / 100) - EDGE_DECODER_MIN_RESERVE_BYTES
    )

    const rows = buildEdgeDecoderInspectorRows({
      modelId: "Qwen4 1.7B",
      quantFormat: "PQ4A",
      preview,
      offlineReady: true
    })
    const totalWords = rows
      .flatMap((r) => `${r.label} ${r.value}`.trim().split(/\s+/))
      .filter(Boolean).length
    expect(totalWords).toBeLessThanOrEqual(35)
  })

  it("actively probes staged .wgsl via WebGPU createShaderModule/getCompilationInfo and validates .coaxscene on boot", async () => {
    const goodWgsl = "@fragment fn fs_main() -> @location(0) vec4<f32> { return vec4<f32>(0.0, 1.0, 0.5, 1.0); }"
    const badWgsl = "@fragment fn fs_main(BROKEN_SYNTAX {{{"
    const goodScene = '{"version":1,"scene":"pair"}'
    const goodSha = crypto.createHash("sha256").update(goodWgsl).digest("hex")
    const badSha = crypto.createHash("sha256").update(badWgsl).digest("hex")
    const sceneSha = crypto.createHash("sha256").update(goodScene).digest("hex")

    const origFetch = globalThis.fetch
    const origGpu = (globalThis.navigator as { gpu?: unknown }).gpu
    let serveBroken = false
    const compiledModules: Array<string> = []

    try {
      Object.defineProperty(globalThis.navigator, "gpu", {
        configurable: true,
        value: {
          requestAdapter: async () => ({
            requestDevice: async () => ({
              createShaderModule: ({ label, code }: { label?: string; code: string }) => {
                compiledModules.push(label ?? "unnamed")
                const hasErr = code.includes("BROKEN_SYNTAX")
                return {
                  getCompilationInfo: async () => ({
                    messages: hasErr
                      ? [{ type: "error", message: "GPUCompilationInfo: expected ')' in fragment declaration" }]
                      : []
                  })
                }
              }
            })
          })
        }
      })

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input)
        if (u.endsWith("manifest.json")) {
          return new Response(
            JSON.stringify({
              files: {
                "scenes/pair.coaxscene": { sha256: sceneSha },
                "shaders/orb.wgsl": { sha256: serveBroken ? badSha : goodSha }
              }
            }),
            { status: 200 }
          )
        }
        if (u.endsWith("scenes/pair.coaxscene")) {
          return new Response(goodScene, { status: 200 })
        }
        if (u.endsWith("shaders/orb.wgsl")) {
          return new Response(serveBroken ? badWgsl : goodWgsl, { status: 200 })
        }
        return new Response("not found", { status: 404 })
      }) as typeof fetch

      const okRes = await probeStagedOtaShaderAndSceneAssets({ bootSlot: "staged_ota" })
      expect(okRes.checked).toBe(true)
      expect(okRes.ok).toBe(true)
      expect(okRes.shaderSha256).toBe(goodSha)
      expect(compiledModules).toContain("shaders/orb.wgsl")

      serveBroken = true
      const failRes = await probeStagedOtaShaderAndSceneAssets({ bootSlot: "staged_ota" })
      expect(failRes.checked).toBe(true)
      expect(failRes.ok).toBe(false)
      expect(failRes.shaderSha256).toBe(badSha)
      expect(failRes.errorMessage).toContain("GPUCompilationInfo")
    } finally {
      globalThis.fetch = origFetch
      Object.defineProperty(globalThis.navigator, "gpu", {
        configurable: true,
        value: origGpu
      })
    }
  })
})
