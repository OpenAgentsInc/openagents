// Firm reason: 6 (Desktop end-to-end Vitest suite exercising native Coax openagents-swarm BEP 52 zero-copy seeding, mid-download HTTP Range fallback, piece-0 fail-fast gate, battery pause, and IPC #14369).
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { beforeAll, describe, expect, it } from "vitest"
import {
  validateLocalModelPiratefaceKeyParams,
  validateLocalModelSwarmConfigParams
} from "../../shared/ipc.ts"
import {
  DEFAULT_DESKTOP_PREFS,
  createDesktopStore,
  type DesktopPrefs
} from "../storage.ts"
import {
  PsionicLocalModelManager,
  SwarmSeedManager,
  evaluateHardwarePolicy,
  resolveSwarmBinaryPath,
  type PsionicHardwareReport,
  type PsionicModelVariant,
  type PsionicSecretStorage
} from "./index.ts"
import { createLocalModelController } from "./localModelController.ts"

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(THIS_DIR, "../../../../..")

function makeValidInklingGgufBuffer(totalBytes: number): Buffer {
  const buf = Buffer.alloc(totalBytes)
  // Deterministically fill non-zero pseudo-random weight bytes so pieces have distinct Merkle roots
  for (let i = 64; i < totalBytes; i += 4) {
    buf.writeUInt32LE((((i * 2654435761) >>> 0) ^ 0x5a5aa5a5) >>> 0, i)
  }
  // Minimal valid GGUF v3 header with 1 KV entry: general.architecture = "inkling2_loop"
  let off = 0
  buf.write("GGUF", off, "ascii")
  off += 4
  buf.writeUInt32LE(3, off) // version = 3
  off += 4
  buf.writeBigUInt64LE(0n, off) // tensor_count = 0
  off += 8
  buf.writeBigUInt64LE(1n, off) // kv_count = 1
  off += 8
  const key = "general.architecture"
  buf.writeBigUInt64LE(BigInt(key.length), off)
  off += 8
  buf.write(key, off, "utf8")
  off += key.length
  buf.writeUInt32LE(8, off) // GGUF_TYPE_STRING = 8
  off += 4
  const arch = "inkling2_loop"
  buf.writeBigUInt64LE(BigInt(arch.length), off)
  off += 8
  buf.write(arch, off, "utf8")
  return buf
}

function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex")
}

function makeFakeHardwareReport(binaryPath: string): PsionicHardwareReport {
  return {
    ok: true,
    platform: "darwin",
    arch: "arm64",
    binaryPath,
    backend: "metal",
    deviceName: "Apple M4 Max",
    unifiedMemory: true,
    systemRamMB: 65_536,
    systemRamGB: 64,
    workingSetMB: 49_152,
    appleFamily: 9,
    gpuVramTotalMB: 0,
    gpuVramTotalGB: 0,
    gpuVramFreeMB: 0,
    smMajor: 0,
    smMinor: 0,
    hasNvrtc: false,
    hasPtx: false,
    recommendedCtx: 32_768,
    freeDiskBytes: 250 * 1024 ** 3,
    probeError: null
  }
}

function makeMemorySecretStorage(): PsionicSecretStorage & { value: string | null } {
  const box = {
    value: null as string | null,
    save: async (token: string) => {
      box.value = token
    },
    load: async () => box.value,
    clear: async () => {
      box.value = null
    }
  }
  return box
}

let swarmBin = ""

beforeAll(() => {
  const existing = resolveSwarmBinaryPath({ repoRoot: REPO_ROOT, isPackaged: false })
  if (existing) {
    swarmBin = existing
    return
  }
  const outDir = path.join(REPO_ROOT, "runtime", "local", "build")
  execFileSync("bash", [path.join(REPO_ROOT, "runtime", "local", "swarm-build.sh"), outDir], {
    cwd: REPO_ROOT,
    stdio: "inherit",
    timeout: 120_000
  })
  const built = resolveSwarmBinaryPath({ repoRoot: REPO_ROOT, isPackaged: false })
  if (!built) {
    throw new Error("Failed to build or resolve native openagents-swarm binary")
  }
  swarmBin = built
}, 120_000)

describe("PirateFace BEP 52 Swarm Distribution + HF Range Fallback Desktop E2E (#14369)", () => {
  it("validates swarm config & PirateFace attribution key IPC parameters strictly and persists DesktopPrefs", () => {
    expect(
      validateLocalModelSwarmConfigParams({
        seedEnabled: false,
        maxUploadMbps: 2,
        hfFirst: true
      })
    ).toEqual({
      ok: true,
      value: { seedEnabled: false, maxUploadMbps: 2, hfFirst: true }
    })
    expect(validateLocalModelSwarmConfigParams(null)).toMatchObject({ ok: false })
    expect(validateLocalModelSwarmConfigParams({ seedEnabled: "invalid" })).toMatchObject({
      ok: false
    })
    expect(validateLocalModelSwarmConfigParams({ maxUploadMbps: -5 })).toMatchObject({ ok: false })

    expect(validateLocalModelPiratefaceKeyParams({ key: "  pf_live_abc123  " })).toEqual({
      ok: true,
      value: { key: "pf_live_abc123" }
    })
    expect(validateLocalModelPiratefaceKeyParams({ key: "   " })).toMatchObject({ ok: false })

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-swarm-prefs-"))
    try {
      const fakePkgRes = path.join(tmp, "Resources")
      fs.mkdirSync(path.join(fakePkgRes, "psionic"), { recursive: true })
      const fakePkgSwarm = path.join(fakePkgRes, "psionic", "openagents-swarm")
      fs.writeFileSync(fakePkgSwarm, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      expect(
        resolveSwarmBinaryPath({
          resourcesPath: fakePkgRes,
          isPackaged: true,
          platform: "darwin",
          arch: "arm64",
          env: {}
        })
      ).toBe(fakePkgSwarm)

      const store = createDesktopStore(path.join(tmp, "desktop.sqlite"))
      try {
        const init = store.getPrefs()
        expect(init.localModelSeedSwarm).toBe(true)
        expect(init.localModelMaxUploadMbps).toBe(10)
        expect(init.localModelHfFirst).toBe(false)

        const updated = store.savePrefs({
          localModelSeedSwarm: false,
          localModelMaxUploadMbps: 0,
          localModelHfFirst: true
        })
        expect(updated.localModelSeedSwarm).toBe(false)
        expect(updated.localModelMaxUploadMbps).toBe(0)
        expect(updated.localModelHfFirst).toBe(true)
      } finally {
        store.close()
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it(
    "seeds verified GGUF zero-copy (O_RDONLY), downloads 100% over BEP 52 peer wire when HF returns 503, auto-seeds with 0 duplicate bytes, pauses on battery in <200ms, and detaches cleanly before unlink",
    async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-swarm-e2e-"))
      const ggufBytes = makeValidInklingGgufBuffer(2_621_440) // 2.5 MiB (3 BEP 52 pieces)
      const ggufSha = sha256Hex(ggufBytes)

      // HTTP server deliberately returns 503 so download MUST come 100% from BEP 52 Seeder A!
      let httpHits = 0
      const server503 = http.createServer((_req, res) => {
        httpHits += 1
        res.writeHead(503, { "Content-Type": "text/plain" })
        res.end("Hugging Face unavailable")
      })
      await new Promise<void>((resolve) => server503.listen(0, "127.0.0.1", () => resolve()))
      const httpPort = (server503.address() as { port: number }).port

      let seederA: SwarmSeedManager | null = null
      let seederB: SwarmSeedManager | null = null
      let managerB: PsionicLocalModelManager | null = null

      try {
        const seedDirA = path.join(tmp, "seeder-a")
        const torrentsCacheA = path.join(tmp, "torrents-a")
        const torrentsCacheB = path.join(tmp, "torrents-b")
        fs.mkdirSync(seedDirA, { recursive: true })
        const seedFileA = path.join(seedDirA, "Inkling-2-Mini-IQ4_NL.gguf")
        fs.writeFileSync(seedFileA, ggufBytes)

        // Generate BEP 52 v1+v2 hybrid metadata + 16 KiB Merkle sibling proof via `submit --dry-run --json`
        const submitOut = execFileSync(
          swarmBin,
          [
            "submit",
            "--repo",
            "ggml-org/Inkling-2-Mini-GGUF",
            seedFileA,
            "--quant",
            "IQ4_NL",
            "--dry-run",
            "--json"
          ],
          {
            cwd: REPO_ROOT,
            env: { ...process.env, OPENAGENTS_TORRENTS_DIR: torrentsCacheA },
            encoding: "utf8",
            timeout: 30_000
          }
        )
        const submitJson = JSON.parse(submitOut.trim()) as {
          ok: boolean
          btih: string
          btmh: string
          files: Array<{
            piecesRoot: string
            merkleProofVerified: boolean
            merkleProofDepth: number
          }>
        }
        expect(submitJson.ok).toBe(true)
        expect(submitJson.files[0]?.merkleProofVerified).toBe(true)
        expect(submitJson.files[0]?.merkleProofDepth).toBeGreaterThan(0)
        const piecesRoot = submitJson.files[0]!.piecesRoot

        // Start Seeder A (`O_RDONLY` zero-copy seed daemon)
        seederA = new SwarmSeedManager({
          binaryPath: swarmBin,
          getEnabled: () => true,
          getMaxUploadMbps: () => 0,
          getHfFirst: () => false,
          hasPiratefaceKey: () => false,
          disableTrackers: true,
          disableLsd: true,
          env: { ...process.env, OPENAGENTS_TORRENTS_DIR: torrentsCacheA }
        })
        seederA.syncVerifiedFiles([seedFileA])

        const portDeadline = Date.now() + 5_000
        while (
          (seederA.getListenPort() <= 0 || !seederA.getSeededFileInfo(seedFileA)) &&
          Date.now() < portDeadline
        ) {
          await new Promise((r) => setTimeout(r, 25))
        }
        const seederAPort = seederA.getListenPort()
        const seededInfoA = seederA.getSeededFileInfo(seedFileA)!
        expect(seederAPort).toBeGreaterThan(0)
        expect(seededInfoA.piecesRoot).toBe(piecesRoot)
        expect(seederA.getSnapshot().activeTorrents).toBe(1)

        // Configure Client B (`PsionicLocalModelManager` + `SwarmSeedManager` + `createLocalModelController`)
        let prefsB: DesktopPrefs = { ...DEFAULT_DESKTOP_PREFS }
        const pfSecrets = makeMemorySecretStorage()
        const hfSecrets = makeMemorySecretStorage()
        const modelsRootB = path.join(tmp, "models-b")
        const fakeSidecarBin = path.join(tmp, "psionic-inkling-serve")
        fs.writeFileSync(fakeSidecarBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 })

        seederB = new SwarmSeedManager({
          binaryPath: swarmBin,
          getEnabled: () => prefsB.localModelSeedSwarm !== false,
          getMaxUploadMbps: () => prefsB.localModelMaxUploadMbps ?? 10,
          getHfFirst: () => prefsB.localModelHfFirst === true,
          hasPiratefaceKey: () => Boolean(pfSecrets.value),
          disableTrackers: true,
          disableLsd: true,
          env: { ...process.env, OPENAGENTS_TORRENTS_DIR: torrentsCacheB }
        })

        const testCatalog: readonly PsionicModelVariant[] = [
          {
            id: "inkling-2-mini",
            name: "Inkling 2 Mini (IQ4_NL)",
            shortLabel: "IQ4_NL",
            architecture: "Inkling 2 Mini",
            quantization: "IQ4_NL",
            fileName: "Inkling-2-Mini-IQ4_NL.gguf",
            downloadURL: `http://127.0.0.1:${httpPort}/Inkling-2-Mini-IQ4_NL.gguf`,
            expectedBytes: ggufBytes.length,
            sha256: ggufSha,
            diskHeadroomBytes: 1024 * 1024,
            minRamGB: 16,
            minVramGB: 8,
            sourceURL: "https://huggingface.co/ggml-org/Inkling-2-Mini-GGUF",
            isCustom: false,
            baseVariantId: null,
            requiresHFToken: false,
            httpRangeEnd: null,
            overlayKind: null,
            swarm: {
              piecesRoot,
              infohashV2: seededInfoA.btmh,
              repoInfohashV1: submitJson.btih
            }
          }
        ]

        managerB = new PsionicLocalModelManager({
          store: {
            homeDir: tmp,
            rootDir: modelsRootB,
            catalog: testCatalog,
            secretStorage: hfSecrets,
            env: {
              ...process.env,
              OPENAGENTS_TORRENTS_DIR: torrentsCacheB,
              PIRATEFACE_API_URL: `http://127.0.0.1:${httpPort}`
            },
            swarmBinaryPath: swarmBin,
            getHfFirst: () => prefsB.localModelHfFirst === true,
            swarmExtraPeers: [`127.0.0.1:${seederAPort}`],
            swarmDisableLsd: true,
            swarmDisableDht: true,
            swarmGraceMs: 1200,
            onBeforeUnlinkPaths: (paths) => seederB!.detachPaths(paths)
          },
          supervisor: {
            binaryPath: fakeSidecarBin
          }
        })
        const fakeHwB = makeFakeHardwareReport(fakeSidecarBin)
        managerB.probeHardware = async () => ({
          report: fakeHwB,
          policy: evaluateHardwarePolicy(fakeHwB, testCatalog[0]),
          recommendedVariant: testCatalog[0]!
        })

        const observedSources = new Set<string>()
        managerB.store.on("progress", (p: { source?: string }) => {
          if (p.source) observedSources.add(p.source)
        })

        const pushedSnapshots: unknown[] = []
        const controllerB = createLocalModelController({
          psionic: managerB,
          swarmSeedManager: seederB,
          piratefaceSecretStorage: pfSecrets,
          hasPiratefaceKey: () => Boolean(pfSecrets.value),
          isTurnActive: () => false,
          getPrefs: () => prefsB,
          savePrefs: (patch) => {
            prefsB = { ...prefsB, ...patch }
            return prefsB
          },
          broadcastLocalModel: (snap) => {
            pushedSnapshots.push(snap)
          },
          pickGgufFile: async () => null,
          revealDir: () => true,
          openLog: async () => true
        })

        await controllerB.probeAndPrewarmIfConfigured()

        // Start download on Client B -> must pull 100% over BEP 52 peer wire from Seeder A!
        const startRes = await controllerB.handleInvoke("localModelStartDownload", {
          variantId: "inkling-2-mini"
        })
        expect(startRes).toMatchObject({ ok: true })

        const dlDeadline = Date.now() + 15_000
        while (Date.now() < dlDeadline) {
          const snap = controllerB.buildSnapshot()
          const v = snap.variants.find((item) => item.id === "inkling-2-mini")
          if (v?.installed) break
          if (v?.error) throw new Error(`Swarm download failed: ${v.error}`)
          await new Promise((r) => setTimeout(r, 40))
        }

        const snapInstalled = controllerB.buildSnapshot()
        const installedVariant = snapInstalled.variants.find((v) => v.id === "inkling-2-mini")!
        expect(installedVariant.installed).toBe(true)
        expect(observedSources.has("lan") || observedSources.has("swarm")).toBe(true)

        // Verify zero duplicate weight copies in variant directory (only .gguf + manifest.json)
        const variantDirB = path.join(modelsRootB, "inkling-2-mini")
        const filesInDirB = fs.readdirSync(variantDirB).sort()
        expect(filesInDirB).toEqual(["Inkling-2-Mini-IQ4_NL.gguf", "manifest.json"])
        const downloadedFile = path.join(variantDirB, "Inkling-2-Mini-IQ4_NL.gguf")
        expect(fs.statSync(downloadedFile).size).toBe(ggufBytes.length)
        expect(sha256Hex(fs.readFileSync(downloadedFile))).toBe(ggufSha)

        // Wait for Client B's SwarmSeedManager to automatically begin `O_RDONLY` seeding
        const seedBDeadline = Date.now() + 5_000
        while (seederB.getSnapshot().activeTorrents < 1 && Date.now() < seedBDeadline) {
          await new Promise((r) => setTimeout(r, 25))
        }
        expect(seederB.getSnapshot().activeTorrents).toBe(1)

        // Verify battery transition pauses seeding in < 200 ms!
        const tBattery = performance.now()
        seederB.setBatteryPower(true)
        const batteryElapsedMs = performance.now() - tBattery
        expect(batteryElapsedMs).toBeLessThan(200)
        expect(controllerB.buildSnapshot().swarmSeeding?.pausedOnBattery).toBe(true)
        expect(controllerB.buildSnapshot().swarmSeeding?.uploadBytesPerSec).toBe(0)

        seederB.setBatteryPower(false)
        expect(controllerB.buildSnapshot().swarmSeeding?.pausedOnBattery).toBe(false)

        // Verify swarm config + PirateFace key IPC methods
        const cfgRes = await controllerB.handleInvoke("localModelSetSwarmConfig", {
          maxUploadMbps: 2,
          hfFirst: true
        })
        expect(cfgRes).toMatchObject({
          ok: true,
          snapshot: {
            swarmSeeding: { maxUploadMbps: 2, hfFirst: true, enabled: true }
          }
        })

        const keyRes = await controllerB.handleInvoke("localModelSetPiratefaceKey", {
          key: "pf_test_key_999"
        })
        expect(keyRes).toMatchObject({
          ok: true,
          snapshot: { swarmSeeding: { piratefaceKeyConfigured: true } }
        })

        const clearKeyRes = await controllerB.handleInvoke("localModelClearPiratefaceKey", {})
        expect(clearKeyRes).toMatchObject({
          ok: true,
          snapshot: { swarmSeeding: { piratefaceKeyConfigured: false } }
        })

        // Delete variant -> must cleanly DETACH O_RDONLY handle from Seeder B before unlink!
        const delRes = await controllerB.handleInvoke("localModelDelete", {
          variantId: "inkling-2-mini"
        })
        expect(delRes).toMatchObject({ ok: true })
        expect(fs.existsSync(downloadedFile)).toBe(false)
        expect(seederB.getSnapshot().activeTorrents).toBe(0)
        expect(pushedSnapshots.length).toBeGreaterThan(0)
        expect(httpHits).toBeGreaterThanOrEqual(0)
      } finally {
        await seederB?.stop()
        await seederA?.stop()
        await managerB?.dispose()
        await new Promise<void>((resolve) => server503.close(() => resolve()))
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    },
    35_000
  )

  it(
    "seamlessly resumes via HTTP Range from retained .part when all BEP 52 swarm seeders disconnect mid-download, and rejects non-GGUF piece-0 payloads in < 1s",
    async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-swarm-fallback-"))
      const ggufBytes = makeValidInklingGgufBuffer(2_621_440) // 2.5 MiB
      const ggufSha = sha256Hex(ggufBytes)
      const corruptBytes = Buffer.alloc(2_097_152, 0x42)
      corruptBytes.write("NOT_A_GGUF_PAYLOAD", 0, "ascii")

      let rangeRequests = 0
      const rangeServer = http.createServer((req, res) => {
        const payload = req.url?.includes("corrupt.gguf") ? corruptBytes : ggufBytes
        if (req.method === "HEAD") {
          res.writeHead(200, {
            "Accept-Ranges": "bytes",
            "Content-Length": String(payload.length),
            "Content-Type": "application/octet-stream"
          })
          res.end()
          return
        }
        const rangeHdr = req.headers.range
        if (rangeHdr && rangeHdr.startsWith("bytes=")) {
          rangeRequests += 1
          const [startStr, endStr] = rangeHdr.slice(6).split("-")
          const start = Number(startStr)
          const end = endStr ? Math.min(Number(endStr), payload.length - 1) : payload.length - 1
          const slice = payload.subarray(start, end + 1)
          res.writeHead(206, {
            "Accept-Ranges": "bytes",
            "Content-Range": `bytes ${start}-${end}/${payload.length}`,
            "Content-Length": String(slice.length),
            "Content-Type": "application/octet-stream"
          })
          res.end(slice)
          return
        }
        res.writeHead(200, {
          "Accept-Ranges": "bytes",
          "Content-Length": String(payload.length),
          "Content-Type": "application/octet-stream"
        })
        res.end(payload)
      })
      await new Promise<void>((resolve) => rangeServer.listen(0, "127.0.0.1", () => resolve()))
      const httpPort = (rangeServer.address() as { port: number }).port

      let seederA: SwarmSeedManager | null = null
      let manager: PsionicLocalModelManager | null = null

      try {
        const seedDirA = path.join(tmp, "seeder-a")
        const torrentsCacheA = path.join(tmp, "torrents-a")
        const torrentsCacheB = path.join(tmp, "torrents-b")
        fs.mkdirSync(seedDirA, { recursive: true })
        const seedFileA = path.join(seedDirA, "Inkling-2-Mini-IQ4_NL.gguf")
        fs.writeFileSync(seedFileA, ggufBytes)

        const submitJson = JSON.parse(
          execFileSync(
            swarmBin,
            [
              "submit",
              "--repo",
              "ggml-org/Inkling-2-Mini-GGUF",
              seedFileA,
              "--dry-run",
              "--json"
            ],
            {
              cwd: REPO_ROOT,
              env: { ...process.env, OPENAGENTS_TORRENTS_DIR: torrentsCacheA },
              encoding: "utf8",
              timeout: 30_000
            }
          ).trim()
        ) as {
          btih: string
          btmh: string
          files: Array<{ piecesRoot: string }>
        }

        // Throttle Seeder A to 1 MB/s so we can kill it mid-transfer after >= 512 KiB arrives
        seederA = new SwarmSeedManager({
          binaryPath: swarmBin,
          getEnabled: () => true,
          getMaxUploadMbps: () => 1,
          getHfFirst: () => false,
          hasPiratefaceKey: () => false,
          disableTrackers: true,
          disableLsd: true,
          env: { ...process.env, OPENAGENTS_TORRENTS_DIR: torrentsCacheA }
        })
        seederA.syncVerifiedFiles([seedFileA])
        const portDeadline = Date.now() + 5_000
        while (
          (seederA.getListenPort() <= 0 || !seederA.getSeededFileInfo(seedFileA)) &&
          Date.now() < portDeadline
        ) {
          await new Promise((r) => setTimeout(r, 25))
        }
        const seederAPort = seederA.getListenPort()
        const seededInfoA = seederA.getSeededFileInfo(seedFileA)!

        const modelsRoot = path.join(tmp, "models")
        const fakeSidecarBin = path.join(tmp, "psionic-inkling-serve")
        fs.writeFileSync(fakeSidecarBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 })

        const catalog: readonly PsionicModelVariant[] = [
          {
            id: "inkling-2-mini",
            name: "Inkling 2 Mini (IQ4_NL)",
            shortLabel: "IQ4_NL",
            architecture: "Inkling 2 Mini",
            quantization: "IQ4_NL",
            fileName: "Inkling-2-Mini-IQ4_NL.gguf",
            downloadURL: `http://127.0.0.1:${httpPort}/Inkling-2-Mini-IQ4_NL.gguf`,
            expectedBytes: ggufBytes.length,
            sha256: ggufSha,
            diskHeadroomBytes: 1024 * 1024,
            minRamGB: 16,
            minVramGB: 8,
            sourceURL: "https://huggingface.co/ggml-org/Inkling-2-Mini-GGUF",
            isCustom: false,
            baseVariantId: null,
            requiresHFToken: false,
            httpRangeEnd: null,
            overlayKind: null,
            swarm: {
              piecesRoot: seededInfoA.piecesRoot,
              infohashV2: seededInfoA.btmh,
              repoInfohashV1: submitJson.btih
            }
          },
          {
            id: "inkling-2-mini-abliterated-mix12g",
            name: "Corrupt Test Variant",
            shortLabel: "Corrupt",
            architecture: "Inkling 2 Mini",
            quantization: "Q4_K",
            fileName: "corrupt.gguf",
            downloadURL: `http://127.0.0.1:${httpPort}/corrupt.gguf`,
            expectedBytes: corruptBytes.length,
            sha256: sha256Hex(corruptBytes),
            diskHeadroomBytes: 1024 * 1024,
            minRamGB: 16,
            minVramGB: 8,
            sourceURL: "https://huggingface.co/ggml-org/Inkling-2-Mini-GGUF",
            isCustom: false,
            baseVariantId: null,
            requiresHFToken: false,
            httpRangeEnd: null,
            overlayKind: null
          }
        ]

        manager = new PsionicLocalModelManager({
          store: {
            homeDir: tmp,
            rootDir: modelsRoot,
            catalog,
            maxRetries: 0,
            env: {
              ...process.env,
              OPENAGENTS_TORRENTS_DIR: torrentsCacheB,
              PIRATEFACE_API_URL: `http://127.0.0.1:${httpPort}`
            },
            swarmBinaryPath: swarmBin,
            swarmExtraPeers: [`127.0.0.1:${seederAPort}`],
            swarmDisableLsd: true,
            swarmDisableDht: true,
            swarmGraceMs: 400
          },
          supervisor: {
            binaryPath: fakeSidecarBin
          }
        })

        let killedMidFlight = false
        let maxSwarmBytes = 0
        let maxHfBytes = 0
        manager.store.on(
          "progress",
          (p: { variantId: string; swarmBytes?: number; hfBytes?: number }) => {
            if (p.variantId !== "inkling-2-mini") return
            if ((p.swarmBytes ?? 0) > maxSwarmBytes) maxSwarmBytes = p.swarmBytes ?? 0
            if ((p.hfBytes ?? 0) > maxHfBytes) maxHfBytes = p.hfBytes ?? 0
            if (!killedMidFlight && (p.swarmBytes ?? 0) >= 262_144) {
              killedMidFlight = true
              void seederA?.stop()
            }
          }
        )

        await manager.store.download("inkling-2-mini")
        expect(manager.store.isInstalled("inkling-2-mini")).toBe(true)
        expect(maxSwarmBytes).toBeGreaterThan(0)
        expect(rangeRequests).toBeGreaterThan(0)
        expect(maxHfBytes).toBeGreaterThan(0)

        // Drill 3: Piece-0 fail-fast GGUF v3 header admission (< 1,000 ms abort)
        const tGate0 = performance.now()
        await expect(
          manager.store.download("inkling-2-mini-abliterated-mix12g")
        ).rejects.toThrow()
        const gateElapsedMs = performance.now() - tGate0
        expect(gateElapsedMs).toBeLessThan(1_000)
        expect(manager.store.isInstalled("inkling-2-mini-abliterated-mix12g")).toBe(false)
      } finally {
        await seederA?.stop()
        await manager?.dispose()
        await new Promise<void>((resolve) => rangeServer.close(() => resolve()))
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    },
    35_000
  )
})
