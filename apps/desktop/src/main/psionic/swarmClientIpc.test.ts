// Firm reason: 6 (Desktop Vitest E2E suite verifying rich BEP 52 Swarm telemetry, :6970 tracker passkey redaction, per-torrent IPC actions, PirateFace search/submit, and custom magnet/.torrent downloads #14371).
import { execFile, execFileSync } from "node:child_process"
import { promisify } from "node:util"
import { createHash } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { beforeAll, describe, expect, it, vi } from "vitest"

vi.mock("../updater.ts", () => ({
  applyDownloadedUpdateNow: vi.fn(),
  checkForUpdatesNow: vi.fn(),
  getUpdateSnapshot: vi.fn(() => ({ status: "idle" }))
}))

import { handleDesktopMessageWithContext } from "../ipc/desktopMessageRouter.ts"
import type { DesktopMessageContext } from "../ipc/ipcTypes.ts"
import { DEFAULT_DESKTOP_PREFS, type DesktopPrefs } from "../storage.ts"
import {
  PsionicLocalModelManager,
  SwarmSeedManager,
  normalizeSwarmFallbackUrl,
  redactTrackerUrlTs,
  resolveSwarmBinaryPath,
  sanitizeSwarmSecretText
} from "./index.ts"
import { createLocalModelController } from "./localModelController.ts"

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(THIS_DIR, "../../../../..")

function makeValidGgufPayload(totalBytes: number): Buffer {
  const buf = Buffer.alloc(totalBytes)
  for (let i = 64; i < totalBytes; i += 4) {
    buf.writeUInt32LE((((i * 2246822519) >>> 0) ^ 0x3c3cc3c3) >>> 0, i)
  }
  let off = 0
  buf.write("GGUF", off, "ascii")
  off += 4
  buf.writeUInt32LE(3, off)
  off += 4
  buf.writeBigUInt64LE(0n, off)
  off += 8
  buf.writeBigUInt64LE(1n, off)
  off += 8
  const key = "general.architecture"
  buf.writeBigUInt64LE(BigInt(key.length), off)
  off += 8
  buf.write(key, off, "utf8")
  off += key.length
  buf.writeUInt32LE(8, off)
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

let swarmBin = ""

beforeAll(() => {
  const outDir = path.join(REPO_ROOT, "runtime", "local", "build")
  execFileSync("bash", [path.join(REPO_ROOT, "runtime", "local", "swarm-build.sh"), outDir], {
    cwd: REPO_ROOT,
    stdio: "inherit",
    timeout: 120_000
  })
  const resolved = resolveSwarmBinaryPath({ repoRoot: REPO_ROOT, isPackaged: false })
  if (!resolved) {
    throw new Error("Failed to resolve compiled openagents-swarm binary")
  }
  swarmBin = resolved
}, 120_000)

describe("Desktop BEP 52 Swarm Client Rich Telemetry, Redaction & Control IPC (#14371)", () => {
  it("redacts :6970/<passkey>/announce URLs and pfct_* tokens strictly before leaving main process", () => {
    expect(
      redactTrackerUrlTs("http://tracker.pirateface.co:6970/pf_passkey_secret_99/announce?auth=1")
    ).toBe("http://tracker.pirateface.co:6970/<redacted>/announce")
    expect(redactTrackerUrlTs("udp://tracker.pirateface.co:6969/announce")).toBe(
      "udp://tracker.pirateface.co:6969/announce"
    )
    expect(redactTrackerUrlTs("https://user:secret@tracker.example.com:6970/tok/scrape")).toBe(
      "https://tracker.example.com:6970/<redacted>/scrape"
    )
    const scrubbed = sanitizeSwarmSecretText(
      "Error contacting http://tracker.pirateface.co:6970/my_passkey/announce with Bearer pfct_live_secret_token"
    )
    expect(scrubbed).not.toContain("my_passkey")
    expect(scrubbed).not.toContain("pfct_live_secret_token")
    expect(scrubbed).toContain("http://tracker.pirateface.co:6970/<redacted>/announce")
    expect(scrubbed).toContain("pfct_<redacted>")
  })

  it("normalizes Hugging Face /blob/ URLs to /resolve/ download URLs", () => {
    expect(
      normalizeSwarmFallbackUrl(
        "https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-tiny.en.bin"
      )
    ).toBe("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin")
    expect(
      normalizeSwarmFallbackUrl(
        "https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-tiny.en.bin?download=true"
      )
    ).toBe(
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin?download=true"
    )
    expect(
      normalizeSwarmFallbackUrl(
        "https://huggingface.co/datasets/org/repo/blob/v2/dir/weights.gguf"
      )
    ).toBe("https://huggingface.co/datasets/org/repo/resolve/v2/dir/weights.gguf")
    expect(
      normalizeSwarmFallbackUrl(
        "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin"
      )
    ).toBe("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin")
    expect(
      normalizeSwarmFallbackUrl("https://example.com/org/repo/blob/main/file.bin")
    ).toBe("https://example.com/org/repo/blob/main/file.bin")
  })

  it(
    "probes byte length and fetches small tail pieces across >1 KiB 302 redirect bodies",
    async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-swarm-302-probe-"))
      // 16 KiB + 317 B tail piece (smaller than the 1500 B 302 redirect body, mirroring HF Xet redirects)
      const payload = Buffer.alloc(16 * 1024 + 317)
      for (let i = 0; i < payload.length; i += 1) {
        payload[i] = (i * 31 + 17) & 0xff
      }
      const expectedSha = sha256Hex(payload)
      const redirectBody = `Found. Redirecting to ${"x".repeat(1480)}`

      const srv = http.createServer((req, res) => {
        const url = req.url ?? "/"
        if (url === "/resolve/main/ggml-tiny.en.bin") {
          const addr = srv.address() as { port: number }
          res.writeHead(302, {
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Length": String(Buffer.byteLength(redirectBody)),
            "X-Linked-Size": String(payload.length),
            Location: `http://127.0.0.1:${addr.port}/cdn/ggml-tiny.en.bin`
          })
          res.end(redirectBody)
          return
        }
        if (url === "/cdn/ggml-tiny.en.bin") {
          const rangeHdr = String(req.headers["range"] ?? "")
          const m = /^bytes=(\d+)-(\d+)$/.exec(rangeHdr)
          if (m) {
            const start = Number(m[1])
            const end = Math.min(Number(m[2]), payload.length - 1)
            const chunk = payload.subarray(start, end + 1)
            res.writeHead(206, {
              "Content-Type": "application/octet-stream",
              "Accept-Ranges": "bytes",
              "Content-Length": String(chunk.length),
              "Content-Range": `bytes ${start}-${end}/${payload.length}`
            })
            res.end(chunk)
            return
          }
          res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(payload.length)
          })
          res.end(payload)
          return
        }
        res.writeHead(404)
        res.end("not found")
      })
      await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
      const port = (srv.address() as { port: number }).port

      try {
        const outPath = path.join(tmp, "ggml-tiny.en.bin")
        await promisify(execFile)(
          swarmBin,
          [
            "fetch",
            "--url",
            `http://127.0.0.1:${port}/resolve/main/ggml-tiny.en.bin`,
            "--out",
            outPath,
            "--final",
            "--sha256",
            expectedSha,
            "--hf-first"
          ],
          { cwd: REPO_ROOT, encoding: "utf8", timeout: 20_000 }
        )
        expect(fs.existsSync(outPath)).toBe(true)
        const got = fs.readFileSync(outPath)
        expect(got.length).toBe(payload.length)
        expect(sha256Hex(got)).toBe(expectedSha)
      } finally {
        await new Promise<void>((resolve) => srv.close(() => resolve()))
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    },
    30_000
  )

  it(
    "emits rich torrent/tracker/discovery telemetry, executes pause/resume/verify/reannounce/detach/reveal IPCs, searches PirateFace, previews submit, and routes desktopMessageRouter RPCs",
    async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-swarm-client-ipc-"))
      const weightsBuf = makeValidGgufPayload(1_572_864) // 1.5 MiB (2 BEP 52 pieces)
      const weightsSha = sha256Hex(weightsBuf)

      // Local mock PirateFace server serving /api/trackers (loopback passkey tracker to prove Coax redaction + cleartext :6970 tracker to prove #14535 rejection), /s/qwen, and /api/torrents:
      let pfPort = 0
      const mockPfServer = http.createServer((req, res) => {
        const u = req.url ?? "/"
        if (u === "/api/trackers") {
          res.writeHead(200, { "Content-Type": "text/plain" })
          res.end(
            `udp://127.0.0.1:65530/announce\nhttp://127.0.0.1:${pfPort}/super_secret_passkey_token/announce\nhttp://tracker.pirateface.co:6970/cleartext_passkey_must_drop/announce\n`
          )
          return
        }
        if (u.startsWith("/super_secret_passkey_token/announce")) {
          res.writeHead(200, { "Content-Type": "text/plain" })
          res.end("d8:completei1e10:incompletei0e8:intervali900e5:peers0:e")
          return
        }
        if (u.startsWith("/s/")) {
          res.writeHead(200, { "Content-Type": "text/plain" })
          res.end(
            `Qwen/Qwen3-8B-GGUF  4.9 GB  12 seeds  magnet:?xt=urn:btih:${"a".repeat(40)}&xt=urn:btmh:1220${"b".repeat(64)}&dn=Qwen3-8B-GGUF&ws=https%3A%2F%2Fpirateface.co%2Fapi%2Fws%2FQwen%2FQwen3-8B-GGUF%2Fmain%2F\n`
          )
          return
        }
        if (u.startsWith("/api/torrents?repo=")) {
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(
            JSON.stringify({
              repoId: "Qwen/Qwen3-8B-GGUF",
              revision: "main",
              infohash: "a".repeat(40),
              magnet: `magnet:?xt=urn:btih:${"a".repeat(40)}&dn=Qwen3-8B-GGUF`,
              seeders: 12,
              leechers: 2,
              files: [{ path: "Qwen3-8B-Q4_K_M.gguf", sha256: weightsSha }]
            })
          )
          return
        }
        res.writeHead(404)
        res.end("not found")
      })
      await new Promise<void>((resolve) => mockPfServer.listen(0, "127.0.0.1", () => resolve()))
      pfPort = (mockPfServer.address() as { port: number }).port

      let seeder: SwarmSeedManager | null = null
      let manager: PsionicLocalModelManager | null = null

      try {
        const modelsRoot = path.join(tmp, "models")
        const customDir = path.join(modelsRoot, "custom-parakeet")
        const torrentsDir = path.join(tmp, "torrents")
        fs.mkdirSync(customDir, { recursive: true })
        const customModelFile = path.join(customDir, "parakeet-tdt-0.6b.gguf")
        fs.writeFileSync(customModelFile, weightsBuf)
        fs.writeFileSync(
          path.join(customDir, "manifest.json"),
          JSON.stringify({ sha256: weightsSha }),
          "utf8"
        )

        const childEnv: NodeJS.ProcessEnv = {
          ...process.env,
          OPENAGENTS_TORRENTS_DIR: torrentsDir,
          PIRATEFACE_API_URL: `http://127.0.0.1:${pfPort}`,
          PIRATEFACE_KEY: "pfct_unit_test_secret_never_leak"
        }

        let prefs: DesktopPrefs = { ...DEFAULT_DESKTOP_PREFS }
        seeder = new SwarmSeedManager({
          binaryPath: swarmBin,
          getEnabled: () => prefs.localModelSeedSwarm !== false,
          getMaxUploadMbps: () => prefs.localModelMaxUploadMbps ?? 10,
          getMaxDownloadMbps: () => prefs.localModelMaxDownloadMbps ?? 0,
          getHfFirst: () => prefs.localModelHfFirst === true,
          hasPiratefaceKey: () => true,
          disableLsd: true,
          env: childEnv
        })

        const fakeSidecarBin = path.join(tmp, "psionic-inkling-serve")
        fs.writeFileSync(fakeSidecarBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
        manager = new PsionicLocalModelManager({
          store: {
            homeDir: tmp,
            rootDir: modelsRoot,
            catalog: [],
            env: childEnv,
            swarmBinaryPath: swarmBin
          },
          supervisor: { binaryPath: fakeSidecarBin }
        })

        const revealedPaths: string[] = []
        const controller = createLocalModelController({
          psionic: manager,
          swarmSeedManager: seeder,
          swarmBinaryPath: swarmBin,
          swarmEnv: childEnv,
          hasPiratefaceKey: () => true,
          isTurnActive: () => false,
          getPrefs: () => prefs,
          savePrefs: (patch) => {
            prefs = { ...prefs, ...patch }
            return prefs
          },
          broadcastLocalModel: () => undefined,
          pickGgufFile: async () => null,
          revealFile: (fp) => {
            revealedPaths.push(fp)
            return true
          },
          revealDir: (fp) => {
            revealedPaths.push(fp)
            return true
          },
          openLog: async () => true
        })

        // Wait for non-catalog weight file discovery + rich telemetry from Coax seed daemon:
        const deadline = Date.now() + 8_000
        while (Date.now() < deadline) {
          const snap = controller.buildSnapshot()
          if (
            (snap.swarmSeeding?.torrents?.length ?? 0) >= 1 &&
            (snap.swarmSeeding?.trackers?.length ?? 0) >= 1
          ) {
            break
          }
          await new Promise((r) => setTimeout(r, 40))
        }

        const initialSnap = controller.buildSnapshot()
        const sw = initialSnap.swarmSeeding!
        expect(sw.activeTorrents).toBe(1)
        expect(sw.listenPort).toBeGreaterThan(0)
        expect(sw.torrents?.length).toBe(1)

        // Prove Coax redacted `/<passkey>/announce` BEFORE emitting over stdout and rejected cleartext `:6970` (#14535):
        const rawJsonSnap = JSON.stringify(initialSnap)
        expect(rawJsonSnap).not.toContain("super_secret_passkey_token")
        expect(rawJsonSnap).not.toContain("cleartext_passkey_must_drop")
        expect(rawJsonSnap).not.toContain("pfct_unit_test_secret_never_leak")
        expect(
          sw.trackers?.some(
            (t) => t.url === `http://127.0.0.1:${pfPort}/<redacted>/announce`
          )
        ).toBe(true)
        expect(sw.trackers?.some((t) => t.url.includes("tracker.pirateface.co:6970"))).toBe(false)

        const torrentRow = sw.torrents![0]!
        expect(torrentRow.displayName).toBe("parakeet-tdt-0.6b.gguf")
        expect(torrentRow.totalBytes).toBe(weightsBuf.length)
        expect(torrentRow.verifiedBytes).toBe(weightsBuf.length)
        expect(torrentRow.pieceCount).toBeGreaterThanOrEqual(2)
        expect(torrentRow.bitfieldHex.length).toBeGreaterThanOrEqual(2)
        expect(torrentRow.headerGate).toBe("admitted")
        expect(torrentRow.sha256).toBe(weightsSha)
        expect(torrentRow.piecesRoot).toMatch(/^[0-9a-f]{64}$/)
        expect(torrentRow.btmh).toMatch(/^[0-9a-f]{64}$/)
        expect(torrentRow.magnet).toContain("magnet:?xt=urn:btmh:1220")

        // Per-torrent pause -> state transitions to "paused":
        const pauseRes = await controller.handleInvoke("localModelSwarmAction", {
          action: "pause",
          torrentId: torrentRow.id
        })
        expect(pauseRes).toMatchObject({ ok: true })
        const pauseDeadline = Date.now() + 3_000
        while (Date.now() < pauseDeadline) {
          const cur = controller.buildSnapshot().swarmSeeding?.torrents?.[0]
          if (cur?.state === "paused") break
          await new Promise((r) => setTimeout(r, 30))
        }
        expect(controller.buildSnapshot().swarmSeeding?.torrents?.[0]?.state).toBe("paused")

        // Per-torrent resume + verify + revealInFinder:
        await controller.handleInvoke("localModelSwarmAction", {
          action: "resume",
          torrentId: torrentRow.id
        })
        const resumeDeadline = Date.now() + 3_000
        while (Date.now() < resumeDeadline) {
          const cur = controller.buildSnapshot().swarmSeeding?.torrents?.[0]
          if (cur?.state === "seeding") break
          await new Promise((r) => setTimeout(r, 30))
        }
        expect(controller.buildSnapshot().swarmSeeding?.torrents?.[0]?.state).toBe("seeding")

        const verifyRes = await controller.handleInvoke("localModelSwarmAction", {
          action: "verify",
          torrentId: torrentRow.id
        })
        expect(verifyRes).toMatchObject({ ok: true })

        const revealRes = await controller.handleInvoke("localModelSwarmAction", {
          action: "revealInFinder",
          torrentId: torrentRow.id
        })
        expect(revealRes).toMatchObject({ ok: true, revealed: true })
        expect(revealedPaths).toContain(customModelFile)

        // PirateFace Search + Repo Info + Publish Dry-Run + Inspect .torrent:
        const searchRes = await controller.handleInvoke("localModelSwarmSearch", {
          query: "qwen"
        })
        expect(searchRes).toMatchObject({
          ok: true,
          onlineOutcome: "ok",
          results: [
            expect.objectContaining({
              repoId: "Qwen/Qwen3-8B-GGUF",
              seeders: 12
            })
          ]
        })

        const repoRes = await controller.handleInvoke("localModelSwarmRepoInfo", {
          repoId: "Qwen/Qwen3-8B-GGUF"
        })
        expect(repoRes).toMatchObject({
          ok: true,
          repoId: "Qwen/Qwen3-8B-GGUF",
          files: [{ path: "Qwen3-8B-Q4_K_M.gguf", sha256: weightsSha }]
        })

        const dryRunRes = (await controller.handleInvoke("localModelSwarmSubmit", {
          repoId: "openagents/parakeet-tdt-0.6b",
          filePaths: [customModelFile],
          quant: "FP16",
          license: "apache-2.0",
          dryRun: true
        })) as Record<string, unknown>
        expect(dryRunRes["ok"]).toBe(true)
        expect(dryRunRes["dryRun"]).toBe(true)
        const generatedTorrentPath = String(dryRunRes["torrentPath"] ?? "")
        expect(fs.existsSync(generatedTorrentPath)).toBe(true)

        const inspectRes = await controller.handleInvoke("localModelSwarmPickTorrent", {
          torrentPath: generatedTorrentPath
        })
        expect(inspectRes).toMatchObject({
          ok: true,
          edition: "hybrid",
          totalBytes: weightsBuf.length
        })

        // Also prove desktopMessageRouter.ts routes `localModelSwarmAction` RPCs via replyRpc:
        const rpcReplies: Array<{ id: string; result: Record<string, unknown> }> = []
        const fakeCtx = {
          ensureRuntime: () => ({
            authVerified: true,
            localOnlyMode: true,
            prefs,
            localModels: controller
          }),
          pushRpcReplyToWeb: (id: string, result: Record<string, unknown>) => {
            rpcReplies.push({ id, result })
          },
          pushSubmitAckToWeb: () => undefined,
          pushEventToWeb: () => undefined,
          pushIdeEventToWeb: () => undefined,
          pushAuthStateToWeb: () => undefined,
          pushCwdStateToWeb: () => undefined,
          pickWorkingDirectory: async () => undefined
        } as unknown as DesktopMessageContext

        handleDesktopMessageWithContext(fakeCtx, {
          id: "rpc-detach-1",
          method: "localModelSwarmAction",
          action: "detach",
          torrentId: torrentRow.id
        })

        const rpcDeadline = Date.now() + 3_000
        while (rpcReplies.length === 0 && Date.now() < rpcDeadline) {
          await new Promise((r) => setTimeout(r, 25))
        }
        expect(rpcReplies[0]).toMatchObject({
          id: "rpc-detach-1",
          result: { ok: true, action: "detach" }
        })
        // Detaching from seeding MUST keep weights intact on disk!
        expect(fs.existsSync(customModelFile)).toBe(true)
        expect(controller.buildSnapshot().swarmSeeding?.activeTorrents).toBe(0)

        await controller.dispose()
      } finally {
        await seeder?.stop()
        await manager?.dispose()
        await new Promise<void>((resolve) => mockPfServer.close(() => resolve()))
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    },
    35_000
  )
})
