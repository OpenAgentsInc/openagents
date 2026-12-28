import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { afterEach, describe, expect, it } from "vitest"
import type {
  LocalHardwareSnapshot, LocalModelActivateResponse, LocalModelCatalogResponse,
  LocalModelDeleteResponse, LocalModelEjectResponse, LocalModelJobSnapshot, LocalModelJobsResponse,
  LocalModelSearchFilesResponse, LocalModelSearchResponse, LocalModelSideloadResponse, LocalModelsStatusResponse
} from "../../protocol/localModelsSchemas.ts"
import type { SetupRuntimeCheckResponse, SetupStatusResponse } from "../../protocol/setupAuthSchemas.ts"
import { BYTES_PER_GIB } from "../../sidecars/memoryEstimator.ts"
import type { PlannedDownloadArtifact } from "../../sidecars/localModelQuickstartEngine.ts"
import type { PsionicHardwareReport } from "../../sidecars/hardware.ts"
import { ServerFetch, type ServerFetchHandle, type ServerFetchOptions } from "../fetch.ts"
import { HostPairingCoordinator } from "../pairingAuth.ts"
import type { PsionicSessionDriver } from "../sessionTypes.ts"

const tempDirs: Array<string> = []
const closers: Array<() => Promise<void>> = []

function makeTempDir(prefix = "oa-15121-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (closers.length > 0) await closers.pop()!()
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

const noopDriver: PsionicSessionDriver = {
  createSession: () =>
    Effect.succeed({
      getModel: () => "psionic/zeratul",
      getProvider: () => "local-zeratul",
      getBaseUrl: () => "http://127.0.0.1:8093/v1",
      getPermissionMode: () => "bypassPermissions",
      runTurn: () => Effect.succeed({})
    })
}

function makeHwReport(overrides: Partial<PsionicHardwareReport> = {}): PsionicHardwareReport {
  return {
    schemaVersion: 2, ok: true, platform: "darwin", arch: "arm64",
    binaryPath: "/usr/local/bin/psionic-qwen4-serve", backend: "metal", deviceName: "Apple M4 Max",
    unifiedMemory: true, systemRamMB: 65_536, systemRamGB: 64, workingSetMB: 52_000, appleFamily: 9,
    gpuVramTotalMB: 65_536, gpuVramTotalGB: 64, gpuVramFreeMB: 49_152, smMajor: 0, smMinor: 0,
    hasNvrtc: false, hasPtx: false, recommendedCtx: 32768, freeDiskBytes: 80 * BYTES_PER_GIB,
    osFreeHeadroomMB: 49_152, osFreeHeadroomGiB: 48, driverVersion: null, cudaDriverFloorOk: true,
    devices: [], probeError: null, ...overrides
  }
}

function buildMinimalChatGgufBytes(): Buffer {
  const chunks: Array<Buffer> = [Buffer.from("GGUF", "ascii")]
  const pushU32 = (v: number): void => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); chunks.push(b) }
  const pushU64 = (v: bigint): void => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v, 0); chunks.push(b) }
  const pushStr = (s: string): void => { const sb = Buffer.from(s, "utf8"); pushU64(BigInt(sb.byteLength)); chunks.push(sb) }
  const kvStr = (k: string, v: string): void => { pushStr(k); pushU32(8); pushStr(v) }
  pushU32(3); pushU64(0n); pushU64(3n)
  kvStr("general.architecture", "qwen3")
  kvStr("general.type", "model")
  pushStr("qwen3.block_count"); pushU32(4); pushU32(28)
  chunks.push(Buffer.alloc(256, 0xab))
  return Buffer.concat(chunks)
}

async function waitUntil(
  pred: () => Promise<boolean> | boolean,
  label = "condition",
  timeoutMs = 4_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await pred())) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`)
    await new Promise((r) => setTimeout(r, 15))
  }
}

async function openServer(
  homeDir: string,
  options: ServerFetchOptions
): Promise<{ readonly srv: ServerFetchHandle; readonly close: () => Promise<void> }> {
  const scope = Effect.runSync(Scope.make())
  const srv = await Effect.runPromise(
    ServerFetch.makeWithContext({
      driver: noopDriver,
      defaultDirectory: homeDir,
      externalCatalogHomeDir: homeDir,
      externalCatalogRoots: [],
      externalCatalogWatch: false,
      pairingStateDir: path.join(homeDir, "pairing"),
      ...options
    }).pipe(Effect.provideService(Scope.Scope, scope))
  )
  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    await Effect.runPromise(Scope.close(scope, Exit.void))
  }
  closers.push(close)
  return { srv, close }
}

function makePlannedSingleArtifact(
  modelsRootDir: string,
  packId: string,
  payload: Buffer
): PlannedDownloadArtifact {
  const sha256 = crypto.createHash("sha256").update(payload).digest("hex")
  const fileName = `${packId}-test.gguf`
  return {
    artifactId: `${packId}:main`,
    packId,
    fileName,
    destPath: path.join(modelsRootDir, packId, fileName),
    downloadUrl: `https://models.example.invalid/${packId}/${fileName}`,
    expectedBytes: payload.byteLength,
    sha256
  }
}

const jsonReq = (url: string, method: string, body?: unknown, headers?: Record<string, string>) =>
  new Request(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  })

describe("Shared Daemon Local Models Plane (/api/local-models/*) & ServerFetch (#15121)", () => {
  it("reuses verified SHA-256 Ollama cache blobs via hardlink (0 network bytes) and updates /api/setup/status", async () => {
    const homeDir = makeTempDir("oa-lm-reuse-")
    const modelsRootDir = path.join(homeDir, ".openagents", "models")
    const stateDir = path.join(homeDir, ".openagents", "psionic-code")
    const payload = Buffer.alloc(4096, 0x5a)
    const sha256 = crypto.createHash("sha256").update(payload).digest("hex")
    const ollamaBlobsDir = path.join(homeDir, ".ollama", "models", "blobs")
    fs.mkdirSync(ollamaBlobsDir, { recursive: true })
    const ollamaBlobPath = path.join(ollamaBlobsDir, `sha256-${sha256}`)
    fs.writeFileSync(ollamaBlobPath, payload)

    let modelFetchHits = 0
    const { srv } = await openServer(homeDir, {
      localModelsOptions: {
        homeDir,
        modelsRootDir,
        stateDir,
        probeHardwareFn: async () => makeHwReport(),
        ensureBinariesFn: async () => {},
        bootStackFn: async () => {},
        stopStackFn: async () => {},
        planArtifactsFn: ({ packId, modelsRootDir: root }) =>
          packId === "pq4a" ? [makePlannedSingleArtifact(root, "pq4a", payload)] : [],
        fetchImpl: async () => {
          modelFetchHits += 1
          return new Response("unexpected network call", { status: 500 })
        }
      }
    })

    const hw = (await (
      await srv.handler(new Request("http://127.0.0.1/api/local-models/hardware?refresh=1"))
    ).json()) as LocalHardwareSnapshot
    expect(hw.hardwareTier).toBe("pq4a-ready")

    const catBefore = (await (
      await srv.handler(new Request("http://127.0.0.1/api/local-models/catalog"))
    ).json()) as LocalModelCatalogResponse
    const pq4aBefore = catBefore.packs.find((p) => p.id === "pq4a")!
    expect(pq4aBefore.reusableBlobSavedBytes).toBe(payload.byteLength)
    expect(pq4aBefore.netDownloadBytes).toBe(0)
    expect(pq4aBefore.installed).toBe(false)

    const setupBefore = (await (
      await srv.handler(new Request("http://127.0.0.1/api/setup/status"))
    ).json()) as SetupStatusResponse
    expect(setupBefore.local.recommendedPackId).toBe("pq4a")
    expect(setupBefore.local.reusableBlobSavedBytes).toBe(payload.byteLength)
    expect(setupBefore.local.installedPackIds).toEqual([])

    const qsRes = await srv.handler(jsonReq("http://127.0.0.1/api/local-models/quickstart", "POST", {}))
    expect(qsRes.status).toBe(200)
    let lastJobsJson = ""
    await waitUntil(async () => {
      const jobs = (await (
        await srv.handler(new Request("http://127.0.0.1/api/local-models/jobs"))
      ).json()) as LocalModelJobsResponse
      lastJobsJson = JSON.stringify(jobs)
      if (jobs.recentJobs[0]?.stage === "failed") {
        throw new Error(`Quickstart job failed on resume: ${lastJobsJson}`)
      }
      return jobs.activeJob === null && jobs.recentJobs[0]?.stage === "completed"
    }, `resume completion`)

    expect(modelFetchHits).toBe(0)
    const destPath = path.join(modelsRootDir, "pq4a", "pq4a-test.gguf")
    expect(fs.statSync(destPath).ino).toBe(fs.statSync(ollamaBlobPath).ino)

    const setupAfter = (await (
      await srv.handler(new Request("http://127.0.0.1/api/setup/status"))
    ).json()) as SetupStatusResponse
    expect(setupAfter.configured).toBe(true)
    expect(setupAfter.activeMode).toBe("local")
    expect(setupAfter.local.installedPackIds).toContain("pq4a")
    const savedPrefs = JSON.parse(fs.readFileSync(path.join(stateDir, "preferences.json"), "utf8"))
    expect(savedPrefs.permissionMode).toBe("bypassPermissions")

    const delRes = await srv.handler(
      new Request("http://127.0.0.1/api/local-models/pq4a", { method: "DELETE" })
    )
    expect(delRes.status).toBe(200)
    expect(fs.existsSync(destPath)).toBe(false)
    expect(fs.existsSync(ollamaBlobPath)).toBe(true)
  })

  it("enforces 400 insufficient_disk, 409 quickstart_in_progress, post-binary hardware re-pricing, pause/resume/cancel aliases & SSE stream", async () => {
    const homeDir = makeTempDir("oa-lm-jobs-")
    const modelsRootDir = path.join(homeDir, ".openagents", "models")
    const stateDir = path.join(homeDir, ".openagents", "psionic-code")
    const payloads: Record<string, Buffer> = {
      "inkling-2-mini": Buffer.alloc(8192, 0x33),
      pq4a: Buffer.alloc(8192, 0x44)
    }

    let currentDiskBytes = 512 * 1024 * 1024
    let currentRamGiB = 64
    let holdChunks = true
    const rangeHeadersSeen: Array<string | null> = []

    const { srv } = await openServer(homeDir, {
      localModelsOptions: {
        homeDir,
        modelsRootDir,
        stateDir,
        probeHardwareFn: async () =>
          makeHwReport({
            freeDiskBytes: currentDiskBytes,
            systemRamGB: currentRamGiB,
            systemRamMB: currentRamGiB * 1024,
            gpuVramTotalMB: currentRamGiB * 1024,
            gpuVramFreeMB: Math.round(currentRamGiB * 0.75 * 1024),
            osFreeHeadroomGiB: Math.round(currentRamGiB * 0.75),
            osFreeHeadroomMB: Math.round(currentRamGiB * 0.75 * 1024)
          }),
        ensureBinariesFn: async () => {
          currentRamGiB = 16 // UMA headroom drop reprices unpinned quickstart to inkling-2-mini
        },
        bootStackFn: async () => {},
        planArtifactsFn: ({ packId, modelsRootDir: root }) => [
          makePlannedSingleArtifact(root, packId, payloads[packId] ?? Buffer.alloc(8192, 0x55))
        ],
        fetchImpl: async (input, init) => {
          const url = String(input)
          const bodyBuf = url.includes("/pq4a/") ? payloads.pq4a! : payloads["inkling-2-mini"]!
          const range = new Headers(init?.headers).get("range")
          rangeHeadersSeen.push(range)
          const offset = range?.startsWith("bytes=")
            ? Number(range.slice("bytes=".length).replace("-", "")) || 0
            : 0
          const slice = bodyBuf.subarray(offset)
          const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
              if (holdChunks) {
                const firstLen = Math.min(2048, slice.byteLength)
                controller.enqueue(slice.subarray(0, firstLen))
                await new Promise<void>((resolve) => {
                  const t = setTimeout(resolve, 3_000)
                  init?.signal?.addEventListener("abort", () => {
                    clearTimeout(t)
                    resolve()
                  })
                })
                if (init?.signal?.aborted) {
                  controller.error(new Error("aborted"))
                  return
                }
                controller.enqueue(slice.subarray(firstLen))
                controller.close()
                return
              }
              controller.enqueue(slice)
              controller.close()
            }
          })
          return new Response(stream, { status: offset > 0 ? 206 : 200 })
        }
      }
    })

    const lowDiskRes = await srv.handler(jsonReq("http://127.0.0.1/api/local-models/quickstart", "POST", {}))
    expect(lowDiskRes.status).toBe(400)
    expect(((await lowDiskRes.json()) as { code: string }).code).toBe("insufficient_disk")

    currentDiskBytes = 40 * BYTES_PER_GIB
    const qsRes = await srv.handler(jsonReq("http://127.0.0.1/api/local-models/quickstart", "POST", {}))
    expect(qsRes.status).toBe(200)
    const started = (await qsRes.json()) as LocalModelJobSnapshot

    const conflictRes = await srv.handler(jsonReq("http://127.0.0.1/api/local-models/quickstart", "POST", {}))
    expect(conflictRes.status).toBe(409)
    expect(((await conflictRes.json()) as { code: string }).code).toBe("quickstart_in_progress")

    const partPath = path.join(modelsRootDir, "inkling-2-mini", "inkling-2-mini-test.gguf.part")
    await waitUntil(() => fs.existsSync(partPath) && fs.statSync(partPath).size >= 2048)

    const sseAbort = new AbortController()
    const sseRes = await srv.handler(
      new Request("http://127.0.0.1/api/local-models/jobs/stream", { signal: sseAbort.signal })
    )
    expect(sseRes.status).toBe(200)
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream")
    const reader = sseRes.body!.getReader()
    const firstChunk = new TextDecoder().decode((await reader.read()).value)
    expect(firstChunk).toContain("local_models.job")
    expect(firstChunk).toContain("inkling-2-mini")
    sseAbort.abort()
    await reader.cancel().catch(() => undefined)

    const pauseRes = await srv.handler(
      new Request(`http://127.0.0.1/api/local-models/jobs/${started.jobId}/pause`, { method: "POST" })
    )
    expect(pauseRes.status).toBe(200)
    const paused = (await pauseRes.json()) as LocalModelJobSnapshot
    expect(paused.stage).toBe("paused")
    expect(paused.packId).toBe("inkling-2-mini")
    expect(paused.bytesPerSec).toBeNull()
    expect(paused.etaSec).toBeNull()
    expect(fs.statSync(partPath).size).toBe(2048)

    holdChunks = false
    const resumeRes = await srv.handler(
      new Request(`http://127.0.0.1/api/local-models/jobs/${started.jobId}/resume`, { method: "POST" })
    )
    expect(resumeRes.status).toBe(200)
    let lastJobsJson = ""
    await waitUntil(async () => {
      const jobs = (await (
        await srv.handler(new Request("http://127.0.0.1/api/local-models/jobs"))
      ).json()) as LocalModelJobsResponse
      lastJobsJson = JSON.stringify(jobs)
      if (jobs.recentJobs[0]?.stage === "failed") {
        throw new Error(`Quickstart job failed on resume: ${lastJobsJson}`)
      }
      return jobs.activeJob === null && jobs.recentJobs[0]?.stage === "completed"
    }, `resume completion`)
    expect(rangeHeadersSeen).toContain("bytes=2048-")

    holdChunks = true
    fs.rmSync(path.join(modelsRootDir, "pq4a"), { recursive: true, force: true })
    const dlSnap = (await (
      await srv.handler(jsonReq("http://127.0.0.1/api/local-models/download", "POST", { packId: "pq4a" }))
    ).json()) as LocalModelJobSnapshot
    const pq4aPart = path.join(modelsRootDir, "pq4a", "pq4a-test.gguf.part")
    await waitUntil(() => fs.existsSync(pq4aPart) && fs.statSync(pq4aPart).size >= 2048)

    expect(
      (
        await srv.handler(
          jsonReq("http://127.0.0.1/api/local-models/download/pause", "POST", { jobId: dlSnap.jobId })
        )
      ).status
    ).toBe(200)
    expect(
      (
        await srv.handler(
          jsonReq("http://127.0.0.1/api/local-models/download/resume", "POST", { jobId: dlSnap.jobId })
        )
      ).status
    ).toBe(200)
    const cancelRes = await srv.handler(
      jsonReq("http://127.0.0.1/api/local-models/download/cancel", "POST", { jobId: dlSnap.jobId })
    )
    expect(cancelRes.status).toBe(200)
    expect(((await cancelRes.json()) as LocalModelJobSnapshot).stage).toBe("cancelled")
    expect(fs.existsSync(pq4aPart)).toBe(false)
  })

  it("covers Residency v2 (/activate + /eject), durable .stop fence across restart, sideload + DELETE source safety, search/browsed, and paired_remote ACLs", async () => {
    const homeDir = makeTempDir("oa-lm-ops-")
    const modelsRootDir = path.join(homeDir, ".openagents", "models")
    const stateDir = path.join(homeDir, ".openagents", "psionic-code")
    const externalDir = makeTempDir("oa-user-models-")
    const srcGguf = path.join(externalDir, "CustomCoder-Q4_K_M.gguf")
    const srcMmproj = path.join(externalDir, "CustomCoder-mmproj-f16.gguf")
    const ggufBytes = buildMinimalChatGgufBytes()
    fs.writeFileSync(srcGguf, ggufBytes)
    fs.writeFileSync(srcMmproj, ggufBytes)

    const masterSecret = "oa_master_daemon_token_15121_secret"
    const coordinator = new HostPairingCoordinator({ stateDir: path.join(homeDir, "pairing") })
    const offer = coordinator.mintOffer({
      hostId: "srv_lm",
      hostName: "MacStudio",
      candidateUrls: [{ kind: "lan", url: "http://127.0.0.1:4100" }],
      nowMs: Date.now()
    })
    const redeemed = coordinator.redeemOffer({
      code: offer.code,
      masterSecret,
      serverId: "srv_lm",
      version: "0.7.0",
      deviceName: "iPhone",
      nowMs: Date.now()
    })
    if (!redeemed.ok) throw new Error("Failed to redeem pairing offer")

    const browsedBytes = Buffer.alloc(1024, 0x77)
    const makeOpts = (): ServerFetchOptions => ({
      token: masterSecret,
      pairingCoordinator: coordinator,
      localModelsOptions: {
        homeDir,
        modelsRootDir,
        stateDir,
        probeHardwareFn: async () => makeHwReport(),
        bootStackFn: async () => {},
        stopStackFn: async () => {},
        ejectS2Fn: async () => {},
        resolveContentionFn: async () => {},
        fetchImpl: async (input) => {
          const url = String(input)
          if (url.includes("/api/models?search=")) {
            return Response.json([
              { id: "OpenAgents/Test-GGUF", downloads: 420, likes: 12, usedStorage: 1024, tags: ["gguf"] }
            ])
          }
          if (url.includes("/api/models/OpenAgents/Test-GGUF")) {
            return Response.json({
              siblings: [{ rfilename: "Test-Q4_K_M.gguf", size: browsedBytes.byteLength }]
            })
          }
          return new Response(browsedBytes, { status: 200 })
        }
      }
    })

    const ownerAuth = { authorization: `Bearer ${masterSecret}` }
    const pairedAuth = { authorization: `Bearer ${redeemed.sessionToken}` }
    const { srv, close } = await openServer(homeDir, makeOpts())

    const sideRes = await srv.handler(jsonReq("http://127.0.0.1/api/local-models/sideload", "POST", { filePath: srcGguf, displayName: "Custom Coder" }, ownerAuth))
    expect(sideRes.status).toBe(200)
    const sideloaded = (await sideRes.json()) as LocalModelSideloadResponse
    expect(sideloaded.linkMode).toBe("hardlink")
    expect(sideloaded.companionPaths.length).toBe(1)
    expect(fs.statSync(sideloaded.destPath).ino).toBe(fs.statSync(srcGguf).ino)

    const actRes = await srv.handler(jsonReq("http://127.0.0.1/api/local-models/activate", "POST", { modelId: sideloaded.id }, ownerAuth))
    expect(actRes.status).toBe(200)
    expect(((await actRes.json()) as LocalModelActivateResponse).loaded).toBe(false)

    await Effect.runPromise(srv.localModelsEngine.setS2RuntimeStateForTest({
      running: true, loadedModelId: sideloaded.id, vramGiB: 18.5, kvSlotsBusy: 2,
      contested: true, holderPid: 4242, holderCmd: "rogue-worker"
    }))
    const ejectRes = await srv.handler(jsonReq("http://127.0.0.1/api/local-models/eject", "POST", undefined, pairedAuth))
    expect(ejectRes.status).toBe(200)
    const ejected = (await ejectRes.json()) as LocalModelEjectResponse
    expect(ejected.ejectedModelId).toBe(sideloaded.id)
    expect(ejected.status.s2Server.loadedModelId).toBeNull()
    expect(ejected.status.s2Server.vramGiB).toBe(0)

    const resolveRes = await srv.handler(jsonReq("http://127.0.0.1/api/local-models/server", "POST", { action: "resolve-contention" }, ownerAuth))
    expect(((await resolveRes.json()) as LocalModelsStatusResponse).s2Server.contested).toBe(false)

    const searchRes = await srv.handler(new Request("http://127.0.0.1/api/local-models/search?q=Test", { headers: ownerAuth }))
    expect(((await searchRes.json()) as LocalModelSearchResponse).results[0]?.repoId).toBe("OpenAgents/Test-GGUF")
    const filesRes = await srv.handler(new Request("http://127.0.0.1/api/local-models/search/files?repo=OpenAgents/Test-GGUF", { headers: ownerAuth }))
    expect(((await filesRes.json()) as LocalModelSearchFilesResponse).files[0]?.fileName).toBe("Test-Q4_K_M.gguf")
    expect((await srv.handler(jsonReq("http://127.0.0.1/api/local-models/download-browsed", "POST", { repoId: "OpenAgents/Test-GGUF", fileName: "Test-Q4_K_M.gguf" }, ownerAuth))).status).toBe(200)
    await waitUntil(async () => {
      const jobs = (await (await srv.handler(new Request("http://127.0.0.1/api/local-models/jobs", { headers: pairedAuth }))).json()) as LocalModelJobsResponse
      return jobs.activeJob === null && jobs.recentJobs[0]?.stage === "completed"
    })

    for (const url of [
      "http://127.0.0.1/api/local-models/hardware",
      "http://127.0.0.1/api/local-models/catalog",
      "http://127.0.0.1/api/local-models/status"
    ]) {
      expect((await srv.handler(new Request(url, { headers: pairedAuth }))).status).toBe(200)
    }
    for (const [method, url, body] of [
      ["POST", "http://127.0.0.1/api/local-models/sideload", { filePath: srcGguf }],
      ["DELETE", `http://127.0.0.1/api/local-models/${sideloaded.id}`, undefined],
      ["POST", "http://127.0.0.1/api/local-models/server", { action: "resolve-contention" }],
      ["POST", "http://127.0.0.1/api/local-models/download", { packId: "pq4a" }],
      ["POST", "http://127.0.0.1/api/local-models/jobs/fake_job/cancel", undefined],
      ["GET", "http://127.0.0.1/api/local-models/search?q=x", undefined],
      ["GET", "http://127.0.0.1/api/local-models/search/files?repo=a/b", undefined],
      ["POST", "http://127.0.0.1/api/local-models/download-browsed", { repoId: "a/b", fileName: "x.gguf" }]
    ] as const) {
      expect((await srv.handler(jsonReq(url, method, body, pairedAuth))).status).toBe(403)
    }

    const delSide = await srv.handler(
      jsonReq(`http://127.0.0.1/api/local-models/${sideloaded.id}`, "DELETE", undefined, ownerAuth)
    )
    expect(delSide.status).toBe(200)
    expect(((await delSide.json()) as LocalModelDeleteResponse).removedPaths.length).toBe(2)
    expect(fs.existsSync(sideloaded.destPath)).toBe(false)
    expect(fs.readFileSync(srcGguf).equals(ggufBytes)).toBe(true)
    expect(fs.readFileSync(srcMmproj).equals(ggufBytes)).toBe(true)

    const stopRes = await srv.handler(
      jsonReq("http://127.0.0.1/api/local-models/server", "POST", { action: "stop" }, ownerAuth)
    )
    expect(((await stopRes.json()) as LocalModelsStatusResponse).stoppedByUser).toBe(true)
    expect(fs.existsSync(path.join(stateDir, "local-runtime.stop"))).toBe(true)
    await close()

    const { srv: restarted } = await openServer(homeDir, makeOpts())
    const afterRestart = (await (
      await restarted.handler(new Request("http://127.0.0.1/api/local-models/status", { headers: ownerAuth }))
    ).json()) as LocalModelsStatusResponse
    expect(afterRestart.stoppedByUser).toBe(true)

    const rtCheckStopped = (await (
      await restarted.handler(
        jsonReq("http://127.0.0.1/api/setup/runtime-check", "POST", { provider: "local-zeratul" }, ownerAuth)
      )
    ).json()) as SetupRuntimeCheckResponse
    expect(rtCheckStopped.ok).toBe(false)

    const startRes = await restarted.handler(
      jsonReq("http://127.0.0.1/api/local-models/server", "POST", { action: "start" }, ownerAuth)
    )
    expect(((await startRes.json()) as LocalModelsStatusResponse).stoppedByUser).toBe(false)
    expect(fs.existsSync(path.join(stateDir, "local-runtime.stop"))).toBe(false)
  })

  it("serializes concurrent resume calls (BUG-1), retries Stage-1 engine on resume (BUG-2), preserves user .stop fence (BUG-3), validates browsed repo/files (Rev1 #3), and scrubs secrets + BIP-39 in job errors (P1-F5)", async () => {
    const homeDir = makeTempDir("oa-lm-races-")
    const stateDir = path.join(homeDir, ".openagents", "psionic-code")
    const modelsRootDir = path.join(homeDir, ".openagents", "models")
    const payload = Buffer.alloc(16_384, 0x5a)
    const sha = crypto.createHash("sha256").update(payload).digest("hex")
    let engineCalls = 0
    let failEngineOnce = true
    let bootStackCalls = 0
    let dropFirstStream = true
    let activeStreamCount = 0
    let maxConcurrentStreams = 0

    const { srv } = await openServer(homeDir, {
      localModelsOptions: {
        homeDir,
        stateDir,
        modelsRootDir,
        probeHardwareFn: async () => makeHwReport(),
        ensureBinariesFn: async () => {
          engineCalls += 1
          if (failEngineOnce) {
            failEngineOnce = false
            throw new Error(
              "Engine binary fetch failed: Bearer oa_live_998877665544 key=sk-ant-api03-secret998877665544 mnemonic=abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
            )
          }
        },
        bootStackFn: async () => {
          bootStackCalls += 1
        },
        planArtifactsFn: ({ modelsRootDir: root }) => [
          {
            artifactId: "pq4a-main",
            packId: "pq4a",
            fileName: "pq4a.bin",
            destPath: path.join(root, "pq4a", "pq4a.bin"),
            downloadUrl: "https://models.example/pq4a.bin",
            expectedBytes: payload.byteLength,
            sha256: sha
          }
        ],
        fetchImpl: async (input, init) => {
          const url = String(input)
          if (url.includes("/api/models/OpenAgents/Test-GGUF")) {
            return new Response(
              JSON.stringify({ siblings: [{ rfilename: "Valid.gguf", size: 1024 }] }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          const range = new Headers(init?.headers).get("range")
          const m = range ? /^bytes=(\d+)-/.exec(range) : null
          const offset = m ? Number.parseInt(m[1]!, 10) : 0
          activeStreamCount += 1
          maxConcurrentStreams = Math.max(maxConcurrentStreams, activeStreamCount)
          if (dropFirstStream) {
            dropFirstStream = false
            const partial = payload.subarray(0, 4096)
            return new Response(
              new ReadableStream<Uint8Array>({
                async start(ctrl) {
                  ctrl.enqueue(partial)
                  await new Promise((r) => setTimeout(r, 10))
                  activeStreamCount -= 1
                  ctrl.error(new Error("socket dropped"))
                }
              }),
              { status: 200, headers: { "content-length": String(payload.byteLength) } }
            )
          }
          const rest = payload.subarray(offset)
          return new Response(
            new ReadableStream<Uint8Array>({
              async start(ctrl) {
                await new Promise((r) => setTimeout(r, 40))
                ctrl.enqueue(rest)
                activeStreamCount -= 1
                ctrl.close()
              }
            }),
            {
              status: offset > 0 ? 206 : 200,
              headers: { "content-length": String(rest.byteLength) }
            }
          )
        }
      }
    })

    // 1. Stage-1 engine fails transiently with secrets + BIP-39 -> scrubbed in /jobs!
    const qsRes = await srv.handler(jsonReq("http://127.0.0.1/api/local-models/quickstart", "POST", {}))
    expect(qsRes.status).toBe(200)
    const startedJob = (await qsRes.json()) as LocalModelJobSnapshot
    await waitUntil(async () => {
      const jobs = (await (await srv.handler(new Request("http://127.0.0.1/api/local-models/jobs"))).json()) as LocalModelJobsResponse
      return jobs.recentJobs[0]?.stage === "failed"
    }, "stage1 failure")
    const afterStage1Fail = (await (
      await srv.handler(new Request("http://127.0.0.1/api/local-models/jobs"))
    ).json()) as LocalModelJobsResponse
    const errText = afterStage1Fail.recentJobs[0]?.error ?? ""
    expect(errText).not.toContain("oa_live_998877665544")
    expect(errText).not.toContain("sk-ant-api03")
    expect(errText).not.toContain("abandon abandon abandon")
    expect(engineCalls).toBe(1)

    // 2. Resume after Stage-1 failure MUST re-run Stage-1 engine (engineCalls === 2), then drop socket mid-models
    const res1 = await srv.handler(
      jsonReq(`http://127.0.0.1/api/local-models/jobs/${startedJob.jobId}/resume`, "POST", {})
    )
    expect(res1.status).toBe(200)
    await waitUntil(async () => {
      const jobs = (await (await srv.handler(new Request("http://127.0.0.1/api/local-models/jobs"))).json()) as LocalModelJobsResponse
      return jobs.activeJob === null && jobs.recentJobs[0]?.stage === "failed"
    }, "mid-stream drop")
    expect(engineCalls).toBe(2)

    // 3. Issue concurrent resume calls (BUG-1) AND issue explicit user stop mid-flight (BUG-3)
    const [concA, concB] = await Promise.all([
      srv.handler(jsonReq(`http://127.0.0.1/api/local-models/jobs/${startedJob.jobId}/resume`, "POST", {})),
      srv.handler(jsonReq(`http://127.0.0.1/api/local-models/jobs/${startedJob.jobId}/resume`, "POST", {}))
    ])
    expect(concA.status).toBe(200)
    expect(concB.status).toBe(200)
    await new Promise((r) => setTimeout(r, 10))
    const stopMidFlight = await srv.handler(
      jsonReq("http://127.0.0.1/api/local-models/server", "POST", { action: "stop" })
    )
    expect(stopMidFlight.status).toBe(200)

    await waitUntil(async () => {
      const jobs = (await (await srv.handler(new Request("http://127.0.0.1/api/local-models/jobs"))).json()) as LocalModelJobsResponse
      return jobs.activeJob === null && jobs.recentJobs[0]?.stage === "completed"
    }, "concurrent resume completion")
    expect(maxConcurrentStreams).toBe(1)
    expect(engineCalls).toBe(2) // engineCompleted stayed true after Stage-1 succeeded!
    expect(bootStackCalls).toBe(0) // user .stop fence honored!
    expect(fs.existsSync(path.join(stateDir, "local-runtime.stop"))).toBe(true)
    const stAfter = (await (
      await srv.handler(new Request("http://127.0.0.1/api/local-models/status"))
    ).json()) as LocalModelsStatusResponse
    expect(stAfter.stoppedByUser).toBe(true)

    // 4. Browsed repoId & fileName validation (Rev1 #3)
    const badRepo = await srv.handler(
      new Request("http://127.0.0.1/api/local-models/search/files?repo=owner/../evil")
    )
    expect(badRepo.status).toBe(400)
    const badFile = await srv.handler(
      jsonReq("http://127.0.0.1/api/local-models/download-browsed", "POST", {
        repoId: "OpenAgents/Test-GGUF",
        fileName: ".."
      })
    )
    expect(badFile.status).toBe(400)
    const missingFile = await srv.handler(
      jsonReq("http://127.0.0.1/api/local-models/download-browsed", "POST", {
        repoId: "OpenAgents/Test-GGUF",
        fileName: "NonExistent.gguf"
      })
    )
    expect(missingFile.status).toBe(404)
  })
})
