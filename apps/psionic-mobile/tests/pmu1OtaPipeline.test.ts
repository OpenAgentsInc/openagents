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
  DEFAULT_OTA_GCS_BUCKET,
  publishPmu1Ota,
  resolveNextGcsGeneration
} from "../scripts/publish-ota.mjs"
import {
  DEFAULT_PRODUCTION_OTA_FEED_URL,
  makeOtaSupervisorEngine,
  resolvePmu1CasBlobUrl,
  resolvePmu1ManifestUrl,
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

describe("PMU1 Ed25519 content-addressed zstd OTA pipeline (#15041)", () => {
  it("bundles, publishes missing CAS delta (< 80 KiB when fonts are unchanged), stages gen N+1, and rolls back + quarantines broken gen N+2 after 2 strikes", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pmu1-ota-test-"))
    try {
      const keys = makeEd25519TestJwkPair()
      const fp = computeMobileRuntimeFingerprint(repoRoot)
      expect(fp).toMatch(/^[0-9a-f]{64}$/)

      const fontSans = crypto.randomBytes(96 * 1024)
      const fontMono = crypto.randomBytes(64 * 1024)

      // 1. Embedded gen 1 dist
      const distGen1 = path.join(tmpRoot, "dist-gen1")
      fs.mkdirSync(path.join(distGen1, "assets"), { recursive: true })
      fs.writeFileSync(path.join(distGen1, "index.html"), "<!doctype html><title>Gen 1</title>")
      fs.writeFileSync(path.join(distGen1, "assets/index.js"), "window.__GEN__ = 1;")
      fs.writeFileSync(path.join(distGen1, "assets/PsionicSans-Variable.woff2"), fontSans)
      fs.writeFileSync(path.join(distGen1, "assets/PsionicMono-Variable.woff2"), fontMono)

      const cdnDir = path.join(tmpRoot, "cdn")
      const bundle1Dir = path.join(tmpRoot, "bundle-1")
      bundlePmu1Ota({
        repoRoot,
        distDir: distGen1,
        outDir: bundle1Dir,
        generation: 1,
        privateJwkD: keys.privateJwkD,
        publicJwkX: keys.publicJwkX
      })
      const pub1 = await publishPmu1Ota({
        bundleDir: bundle1Dir,
        targetDir: cdnDir,
        publicJwkX: keys.publicJwkX
      })
      expect(pub1.uploadedBlobs).toBe(4)

      // 2. Gen 2 updates ONLY index.html + assets/index.js while preserving fonts -> delta < 80 KiB!
      const distGen2 = path.join(tmpRoot, "dist-gen2")
      fs.mkdirSync(path.join(distGen2, "assets"), { recursive: true })
      fs.writeFileSync(path.join(distGen2, "index.html"), "<!doctype html><title>Gen 2 Healthy</title>")
      fs.writeFileSync(
        path.join(distGen2, "assets/index.js"),
        "window.__GEN__ = 2; invoke('boot.markInteractive');"
      )
      fs.writeFileSync(path.join(distGen2, "assets/PsionicSans-Variable.woff2"), fontSans)
      fs.writeFileSync(path.join(distGen2, "assets/PsionicMono-Variable.woff2"), fontMono)

      const bundle2Dir = path.join(tmpRoot, "bundle-2")
      bundlePmu1Ota({
        repoRoot,
        distDir: distGen2,
        outDir: bundle2Dir,
        generation: 2,
        privateJwkD: keys.privateJwkD,
        publicJwkX: keys.publicJwkX
      })
      const pub2 = await publishPmu1Ota({
        bundleDir: bundle2Dir,
        targetDir: cdnDir,
        publicJwkX: keys.publicJwkX
      })
      expect(pub2.uploadedBlobs).toBe(2)
      expect(pub2.skippedExistingBlobs).toBe(2)
      expect(pub2.uploadedBytes).toBeLessThan(80 * 1024)

      // Forbidden .wasm / .dex files are rejected by bundlePmu1Ota
      const distWasm = path.join(tmpRoot, "dist-wasm")
      fs.mkdirSync(distWasm, { recursive: true })
      fs.writeFileSync(path.join(distWasm, "index.html"), "<!doctype html>")
      fs.writeFileSync(path.join(distWasm, "evil.wasm"), "0061736d")
      expect(() =>
        bundlePmu1Ota({
          repoRoot,
          distDir: distWasm,
          outDir: path.join(tmpRoot, "bundle-wasm"),
          generation: 9,
          privateJwkD: keys.privateJwkD,
          publicJwkX: keys.publicJwkX
        })
      ).toThrow(/Forbidden OTA asset path/)

      // 3. Drive real OtaSupervisorEngine against the published CDN directory
      const engine = await Effect.runPromise(
        makeOtaSupervisorEngine({
          embeddedGeneration: 1,
          runtimeFingerprint: fp,
          embeddedAssets: {
            "index.html": fs.readFileSync(path.join(distGen1, "index.html")),
            "assets/index.js": fs.readFileSync(path.join(distGen1, "assets/index.js")),
            "assets/PsionicSans-Variable.woff2": fontSans,
            "assets/PsionicMono-Variable.woff2": fontMono
          },
          transport: {
            fetchLatestManifest: () =>
              Effect.sync(
                () =>
                  JSON.parse(
                    fs.readFileSync(path.join(cdnDir, "latest.pmu1.json"), "utf8")
                  ) as Pmu1ManifestWire
              ),
            fetchCasZstdBlob: (sha256) =>
              Effect.sync(() => fs.readFileSync(path.join(cdnDir, "cas", `${sha256}.zst`))),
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

      // Stage Gen 2: downloads ONLY the 2 changed blobs (reuses 2 embedded fonts!)
      const stage2 = await Effect.runPromise(engine.checkAndStage)
      expect(stage2.updated).toBe(true)
      expect(stage2.stagedGeneration).toBe(2)
      expect(stage2.downloadedBlobs).toBe(2)
      expect(stage2.reusedCachedBlobs).toBe(2)

      // Busy session / unsent draft defers live reload
      const busyApply = await Effect.runPromise(
        engine.applyStaged({
          voiceActive: false,
          turnActive: false,
          approvalPending: false,
          hasUnsentDraft: true
        })
      )
      expect(busyApply.applied).toBe(false)
      expect(busyApply.deferredReason).toBe("session_busy_or_draft_unsent")

      // Boot Gen 2 & call markInteractive -> promotes Gen 2 to activeGeneration
      const boot2 = await Effect.runPromise(engine.bootNextLaunch)
      expect(boot2.slot).toBe("staged_ota")
      expect(boot2.servingGeneration).toBe(2)
      const prom2 = await Effect.runPromise(engine.markInteractive)
      expect(prom2.promotedGeneration).toBe(2)
      expect(prom2.status.activeGeneration).toBe(2)

      // Polling again while already on Gen 2 is cleanly up-to-date (no false lastError!)
      const upToDate = await Effect.runPromise(engine.checkAndStage)
      expect(upToDate.updated).toBe(false)
      expect(upToDate.downloadedBlobs).toBe(0)
      expect(upToDate.status.lastError).toBeUndefined()

      // 4. Publish broken Gen 3 (never calls boot.markInteractive) -> 2 strikes rollback to Gen 2 & quarantine Gen 3!
      const distGen3 = path.join(tmpRoot, "dist-gen3")
      fs.mkdirSync(path.join(distGen3, "assets"), { recursive: true })
      fs.writeFileSync(path.join(distGen3, "index.html"), "<!doctype html><title>Gen 3 Broken</title>")
      fs.writeFileSync(path.join(distGen3, "assets/index.js"), "throw new Error('boot hang before interactive');")
      fs.writeFileSync(path.join(distGen3, "assets/PsionicSans-Variable.woff2"), fontSans)
      fs.writeFileSync(path.join(distGen3, "assets/PsionicMono-Variable.woff2"), fontMono)

      const bundle3Dir = path.join(tmpRoot, "bundle-3")
      bundlePmu1Ota({
        repoRoot,
        distDir: distGen3,
        outDir: bundle3Dir,
        generation: 3,
        privateJwkD: keys.privateJwkD,
        publicJwkX: keys.publicJwkX
      })
      await publishPmu1Ota({
        bundleDir: bundle3Dir,
        targetDir: cdnDir,
        publicJwkX: keys.publicJwkX
      })

      const stage3 = await Effect.runPromise(engine.checkAndStage)
      expect(stage3.stagedGeneration).toBe(3)

      // Strike 1 -> rolls back immediately to healthy Gen 2
      const boot3Attempt1 = await Effect.runPromise(engine.bootNextLaunch)
      expect(boot3Attempt1.servingGeneration).toBe(3)
      const wd1 = await Effect.runPromise(engine.expireWatchdog)
      expect(wd1.rolledBackToGeneration).toBe(2)
      expect(wd1.quarantinedGeneration).toBeUndefined()
      expect(wd1.status.stagedStrikes).toBe(1)

      // Strike 2 -> permanently quarantines Gen 3 and rolls back to Gen 2!
      const boot3Attempt2 = await Effect.runPromise(engine.bootNextLaunch)
      expect(boot3Attempt2.servingGeneration).toBe(3)
      const wd2 = await Effect.runPromise(engine.expireWatchdog)
      expect(wd2.rolledBackToGeneration).toBe(2)
      expect(wd2.quarantinedGeneration).toBe(3)
      expect(wd2.status.quarantinedGenerations).toEqual([3])
      expect(wd2.status.stagedGeneration).toBe(0)

      // Subsequent boot goes straight to active_ota Gen 2 and checkAndStage rejects quarantined Gen 3!
      const bootAfterQuarantine = await Effect.runPromise(engine.bootNextLaunch)
      expect(bootAfterQuarantine.slot).toBe("active_ota")
      expect(bootAfterQuarantine.servingGeneration).toBe(2)
      await expect(Effect.runPromise(engine.checkAndStage)).rejects.toThrow(/Quarantined generation=3/)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("resolves channel+runtime-scoped manifest URLs, CAS blob URLs, GCS gcloud uploads, and HTTP PUT mode", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pmu1-ota-gcs-test-"))
    try {
      const keys = makeEd25519TestJwkPair()
      const fp = computeMobileRuntimeFingerprint(repoRoot)

      expect(
        resolvePmu1ManifestUrl({
          feedUrl: DEFAULT_PRODUCTION_OTA_FEED_URL,
          runtimeFingerprint: fp
        })
      ).toBe(`https://releases.openagents.com/psionic-mobile/ota/prod/${fp}/latest.pmu1.json`)
      expect(
        resolvePmu1CasBlobUrl(DEFAULT_PRODUCTION_OTA_FEED_URL, "a".repeat(64))
      ).toBe(`https://releases.openagents.com/psionic-mobile/ota/cas/${"a".repeat(64)}.zst`)
      expect(
        resolvePmu1CasBlobUrl(
          `https://releases.openagents.com/psionic-mobile/ota/prod/${fp}/latest.pmu1.json`,
          "b".repeat(64)
        )
      ).toBe(`https://releases.openagents.com/psionic-mobile/ota/cas/${"b".repeat(64)}.zst`)

      const distDir = path.join(tmpRoot, "dist")
      fs.mkdirSync(path.join(distDir, "assets"), { recursive: true })
      fs.writeFileSync(path.join(distDir, "index.html"), "<!doctype html><title>GCS Gen 2</title>")
      fs.writeFileSync(path.join(distDir, "assets/index.js"), "window.__GEN__ = 2;")
      const existingFont = crypto.randomBytes(8 * 1024)
      fs.writeFileSync(path.join(distDir, "assets/PsionicSans-Variable.woff2"), existingFont)
      const existingFontSha = crypto.createHash("sha256").update(existingFont).digest("hex")

      const bundleDir = path.join(tmpRoot, "bundle")
      bundlePmu1Ota({
        repoRoot,
        distDir,
        outDir: bundleDir,
        generation: 2,
        privateJwkD: keys.privateJwkD,
        publicJwkX: keys.publicJwkX
      })

      const gcloudCalls: Array<Array<string>> = []
      const execGcloudMock = (args: Array<string>) => {
        gcloudCalls.push(args)
        if (args[0] === "storage" && args[1] === "ls") {
          return `${DEFAULT_OTA_GCS_BUCKET}/cas/${existingFontSha}.zst\n`
        }
        if (args[0] === "storage" && args[1] === "cat") {
          return JSON.stringify({ generation: 2 })
        }
        return ""
      }

      const gcsRes = await publishPmu1Ota({
        bundleDir,
        gcsBucket: DEFAULT_OTA_GCS_BUCKET,
        channel: "prod",
        publicJwkX: keys.publicJwkX,
        execGcloudImpl: execGcloudMock
      })

      expect(gcsRes.generation).toBe(2)
      expect(gcsRes.channel).toBe("prod")
      expect(gcsRes.uploadedBlobs).toBe(2)
      expect(gcsRes.skippedExistingBlobs).toBe(1)
      expect(gcsRes.manifestUri).toBe(`${DEFAULT_OTA_GCS_BUCKET}/prod/${fp}/latest.pmu1.json`)

      // Verify CAS upload flags + manifest no-cache flags + order (CAS before latest.pmu1.json)
      const casCp = gcloudCalls.find(
        (c) => c[0] === "storage" && c[1] === "cp" && c.at(-1) === `${DEFAULT_OTA_GCS_BUCKET}/cas/`
      )
      expect(casCp).toBeDefined()
      expect(casCp).toContain("--cache-control=public, max-age=31536000, immutable")
      expect(casCp).toContain("--content-type=application/zstd")

      const latestCp = gcloudCalls.at(-1)
      expect(latestCp).toEqual([
        "storage",
        "cp",
        "--cache-control=no-cache, max-age=0",
        "--content-type=application/json",
        path.join(bundleDir, "manifest.pmu1.json"),
        `${DEFAULT_OTA_GCS_BUCKET}/prod/${fp}/latest.pmu1.json`
      ])

      expect(
        resolveNextGcsGeneration({
          gcsBucket: DEFAULT_OTA_GCS_BUCKET,
          channel: "prod",
          runtimeFingerprint: fp,
          execGcloudImpl: execGcloudMock
        })
      ).toBe(3)

      // Verify HTTP PUT mode still works cleanly
      const httpCalls: Array<{ method: string; url: string }> = []
      const mockFetch = async (url: string, init?: { method?: string }) => {
        const method = init?.method ?? "GET"
        httpCalls.push({ method, url })
        if (method === "HEAD") {
          return { ok: url.endsWith(`${existingFontSha}.zst`), status: url.endsWith(`${existingFontSha}.zst`) ? 200 : 404 }
        }
        return { ok: true, status: 200 }
      }
      const httpRes = await publishPmu1Ota({
        bundleDir,
        targetUrl: "https://ota.example.test/psionic-mobile/ota",
        authBearerToken: "test-token",
        publicJwkX: keys.publicJwkX,
        fetchImpl: mockFetch as unknown as typeof globalThis.fetch
      })
      expect(httpRes.uploadedBlobs).toBe(2)
      expect(httpRes.skippedExistingBlobs).toBe(1)
      expect(httpCalls.at(-1)).toEqual({
        method: "PUT",
        url: "https://ota.example.test/psionic-mobile/ota/latest.pmu1.json"
      })
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
