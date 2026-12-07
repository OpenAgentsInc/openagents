import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { decodeCloudTunnelInvite } from "@openagentsinc/shared/agent-q-routing.ts"
import { connectRemoteTunnelInvite } from "../src/q/remoteTunnelTransport.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../../..")

const allocPort = async (): Promise<number> =>
  await new Promise<number>((resolve, reject) => {
    const srv = net.createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })

const resolveCompiledHostBinary = (): string => {
  const toolsDir = path.join(REPO_ROOT, "vendor/coax/coax/web/build/tools")
  const toolSh = path.join(REPO_ROOT, "vendor/coax/coax/web/tool.sh")
  execFileSync(toolSh, [path.join(REPO_ROOT, "apps/daemon/host.coax"), "version"], {
    cwd: REPO_ROOT,
    timeout: 90_000,
    stdio: "pipe"
  })
  let best: { readonly p: string; readonly mtimeMs: number } | null = null
  for (const name of fs.readdirSync(toolsDir)) {
    if (name.startsWith("host-") && !name.includes(".")) {
      const full = path.join(toolsDir, name)
      const st = fs.statSync(full)
      if (st.isFile() && (!best || st.mtimeMs > best.mtimeMs)) {
        best = { p: full, mtimeMs: st.mtimeMs }
      }
    }
  }
  if (!best) throw new Error("Failed to locate compiled Coax openagents-host binary")
  return best.p
}

const waitForHttpOk = async (url: string, timeoutMs = 8_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url)
      if (r.ok) return
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 60))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

const waitForFile = async (filePath: string, timeoutMs = 8_000): Promise<string> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const s = fs.readFileSync(filePath, "utf8").trim()
      if (s.startsWith("oat1_")) return s
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 60))
  }
  throw new Error(`Timed out waiting for invite file ${filePath}`)
}

describe("Iroh P2P Port Wave P2: Direct-UDP uTP Migration, Zero-Loss Failover & Hybrid X25519+ML-KEM-768 (#14442)", () => {
  const procs: Array<ChildProcess> = []
  const servers: Array<http.Server> = []
  const tmpDirs: Array<string> = []

  afterEach(async () => {
    for (const p of procs.splice(0)) {
      try {
        p.kill("SIGKILL")
      } catch {
        // ignore
      }
    }
    for (const s of servers.splice(0)) {
      await new Promise<void>((resolve) => s.close(() => resolve()))
    }
    for (const d of tmpDirs.splice(0)) {
      try {
        fs.rmSync(d, { recursive: true, force: true })
      } catch {
        // ignore
      }
    }
  })

  it(
    "verifies hybrid X25519+ML-KEM-768 KDF & downgrade refusal, direct-UDP uTP SSE streaming (0 relay data frames), mid-stream UDP blackhole failover (0 lost tokens), and dual-path CANCEL_STREAM",
    async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-p2p-wave-p2-"))
      tmpDirs.push(tmp)
      const hostBin = resolveCompiledHostBinary()

      // 1. Start stateless Relay v2 with companion QAD UDP reflexive echo port
      const relayPort = await allocPort()
      const healthPort = await allocPort()
      const qadPort = await allocPort()
      const relayProc = spawn(
        hostBin,
        [
          "p2p-relay",
          "--listen",
          `127.0.0.1:${relayPort}`,
          "--health-listen",
          `127.0.0.1:${healthPort}`,
          "--udp-probe-port",
          String(qadPort)
        ],
        { cwd: tmp, stdio: ["ignore", "pipe", "pipe"] }
      )
      procs.push(relayProc)
      await waitForHttpOk(`http://127.0.0.1:${healthPort}/healthz`)

      // 2. Start loopback mock inference upstream streaming numbered SSE tokens
      let upstreamClosedOnCancelMs = -1
      const upstreamServer = http.createServer((req, res) => {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          const bodyStr = Buffer.concat(chunks).toString("utf8")
          if (req.url === "/v1/chat/completions") {
            const slowMode = bodyStr.includes("SLOW_CANCEL")
            const count = slowMode ? 200 : 20
            const intervalMs = slowMode ? 40 : 20
            res.writeHead(200, {
              "content-type": "text/event-stream",
              "cache-control": "no-cache"
            })
            let idx = 0
            const startedAt = Date.now()
            const timer = setInterval(() => {
              if (res.destroyed || res.writableEnded) {
                clearInterval(timer)
                return
              }
              res.write(`data: {"tok":"tok-${idx}"}\n\n`)
              idx += 1
              if (idx >= count) {
                clearInterval(timer)
                res.write("data: [DONE]\n\n")
                res.end()
              }
            }, intervalMs)
            res.on("close", () => {
              clearInterval(timer)
              if (slowMode && idx < count && upstreamClosedOnCancelMs < 0) {
                upstreamClosedOnCancelMs = Date.now() - startedAt
              }
            })
            return
          }
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: true }))
        })
      })
      servers.push(upstreamServer)
      const upstreamPort = await new Promise<number>((resolve, reject) => {
        upstreamServer.once("error", reject)
        upstreamServer.listen(0, "127.0.0.1", () => {
          const addr = upstreamServer.address()
          resolve(typeof addr === "object" && addr ? addr.port : 0)
        })
      })

      const startShareHost = async (name: string): Promise<string> => {
        const inviteFile = path.join(tmp, `${name}.invite`)
        const p = spawn(
          hostBin,
          [
            "infer",
            "share",
            "--ephemeral",
            "--pqc",
            "--require-pqc",
            "--relay",
            `http://127.0.0.1:${relayPort}`,
            "--udp-probe-addr",
            `127.0.0.1:${qadPort}`,
            "--upstream-port",
            String(upstreamPort),
            "--label",
            name,
            "--invite-file",
            inviteFile
          ],
          { cwd: tmp, stdio: ["ignore", "pipe", "pipe"] }
        )
        procs.push(p)
        return await waitForFile(inviteFile)
      }

      // 3. Proof (d.1): Downgrade refusal on BOTH client (default requirePqc=true) AND host!
      const downgradeInviteRaw = await startShareHost("pqc-downgrade-check")
      const decodedForDowngrade = decodeCloudTunnelInvite(downgradeInviteRaw, { allowLoopbackRelay: true })
      expect(typeof decodedForDowngrade.pq).toBe("string")
      expect(decodedForDowngrade.pqRequired).toBe(true)
      const strippedObj: Record<string, unknown> = { ...decodedForDowngrade }
      delete strippedObj["pq"]
      delete strippedObj["pqRequired"]
      const downgradedInvite = `oat1_${Buffer.from(JSON.stringify(strippedObj), "utf8").toString("base64url")}`
      // Client refuses classical v1 downgrade fail-closed by default
      await expect(
        connectRemoteTunnelInvite(downgradedInvite, { allowLoopbackRelay: true, handshakeTimeoutMs: 4_000 })
      ).rejects.toThrow(/PQC_REQUIRED_DOWNGRADE_REFUSED/)
      // Even if a client explicitly sets requirePqc: false, the host still refuses classical v1 claim
      await expect(
        connectRemoteTunnelInvite(downgradedInvite, {
          allowLoopbackRelay: true,
          requirePqc: false,
          handshakeTimeoutMs: 4_000
        })
      ).rejects.toThrow(/rejected|closed/i)

      // 4. Proof (d.2): Real cross-process hybrid X25519 + ML-KEM-768 handshake (Coax <-> Node 24)
      const inviteStr = await startShareHost("pqc-direct-udp-host")
      const transport = await connectRemoteTunnelInvite(inviteStr, {
        allowLoopbackRelay: true,
        handshakeTimeoutMs: 6_000,
        keepaliveMs: 0
      })
      try {
        expect(transport.getKexMode()).toBe("hybrid_x25519_mlkem768_v2")
        expect(transport.getTelemetry().raw["kexMode"]).toBe("hybrid_x25519_mlkem768_v2")

        // 5. Proof (a): Reflexive QAD discovery + Direct-UDP uTP upgrade + SSE inference with 0 relay data frames!
        const p2pRes = await transport.attemptP2pDirectUdpUpgrade({
          udpProbeAddr: { ip: "127.0.0.1", port: qadPort },
          timeoutMs: 2_500
        })
        expect(p2pRes.upgraded).toBe(true)
        expect(p2pRes.status).toBe("direct_udp")
        expect(p2pRes.peer?.ip).toBe("127.0.0.1")
        expect((p2pRes.peer?.port ?? 0) > 0).toBe(true)

        const resp1 = await transport.fetchImpl(`${transport.virtualOrigin}/v1/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "qwen4", stream: true, prompt: "DIRECT_UDP_TEST" })
        })
        expect(resp1.status).toBe(200)
        const text1 = await resp1.text()
        const toks1 = [...text1.matchAll(/"tok":"(tok-\d+)"/g)].map((m) => m[1])
        expect(toks1).toEqual(Array.from({ length: 20 }, (_, i) => `tok-${i}`))
        expect(text1).toContain("[DONE]")

        const statsAfterDirect = transport.getTransportStats()
        expect(statsAfterDirect.p2pStatus).toBe("direct_udp")
        expect(statsAfterDirect.directUdpTxFrames).toBeGreaterThan(0)
        expect(statsAfterDirect.directUdpRxFrames).toBeGreaterThan(0)
        expect(statsAfterDirect.relayDataFramesAfterUpgrade).toBe(0)

        // 5b. Proof (a.2): Spoofed high-seq invalid-tag UDP frame MUST NOT advance udpLastRxSeq!
        const decodedLiveInvite = decodeCloudTunnelInvite(inviteStr, { allowLoopbackRelay: true })
        const spoofedFrame = Buffer.alloc(64, 0xaa)
        spoofedFrame[0] = 0x21 // HTUN_MSG_DATA_UDP
        spoofedFrame.writeBigUInt64BE(999_999_999n, 1) // forged huge seq with invalid Poly1305 tag
        ;(
          transport as unknown as {
            handleEncryptedWireFrame: (
              wire: Buffer,
              invite: typeof decodedLiveInvite,
              pathId: 0 | 1
            ) => void
          }
        ).handleEncryptedWireFrame(spoofedFrame, decodedLiveInvite, 1)
        const statsAfterSpoof = transport.getTransportStats()
        expect(statsAfterSpoof.directUdpRxFrames).toBe(statsAfterDirect.directUdpRxFrames)
        // Subsequent genuine direct-UDP stream MUST still decrypt cleanly!
        const respAfterSpoof = await transport.fetchImpl(
          `${transport.virtualOrigin}/v1/chat/completions`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ model: "qwen4", stream: true, prompt: "AFTER_SPOOF_PROBE" })
          }
        )
        expect(respAfterSpoof.status).toBe(200)
        const textAfterSpoof = await respAfterSpoof.text()
        const toksAfterSpoof = [...textAfterSpoof.matchAll(/"tok":"(tok-\d+)"/g)].map((m) => m[1])
        expect(toksAfterSpoof).toEqual(Array.from({ length: 20 }, (_, i) => `tok-${i}`))
        expect(transport.getTransportStats().directUdpRxFrames).toBeGreaterThan(
          statsAfterDirect.directUdpRxFrames
        )
        expect(transport.getTransportStats().relayDataFramesAfterUpgrade).toBe(0)

        // 6. Proof (b): Mid-stream UDP blackhole -> seamless WS relay failover with 0 lost / 0 duplicate tokens!
        const relayRxBeforeFailover = statsAfterDirect.relayRxFrames
        const resp2 = await transport.fetchImpl(`${transport.virtualOrigin}/v1/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "qwen4", stream: true, prompt: "MIDSTREAM_FAILOVER_TEST" })
        })
        expect(resp2.status).toBe(200)
        const reader = resp2.body!.getReader()
        const decoder = new TextDecoder()
        let acc = ""
        let triggeredFailover = false
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          acc += decoder.decode(value, { stream: true })
          if (!triggeredFailover && acc.includes('"tok":"tok-5"')) {
            triggeredFailover = true
            transport.fallbackToRelay("simulated_udp_blackhole")
          }
        }
        expect(triggeredFailover).toBe(true)
        const toks2 = [...acc.matchAll(/"tok":"(tok-\d+)"/g)].map((m) => m[1])
        expect(toks2).toEqual(Array.from({ length: 20 }, (_, i) => `tok-${i}`))
        expect(acc).toContain("[DONE]")
        const statsAfterFailover = transport.getTransportStats()
        expect(statsAfterFailover.p2pStatus).toBe("relay")
        expect(statsAfterFailover.relayRxFrames).toBeGreaterThan(relayRxBeforeFailover)

        // 7. Proof (c): Re-upgrade to Direct-UDP and verify immediate dual-path CANCEL_STREAM preemption!
        const p2pRes2 = await transport.attemptP2pDirectUdpUpgrade({
          udpProbeAddr: { ip: "127.0.0.1", port: qadPort },
          timeoutMs: 2_500
        })
        expect(p2pRes2.upgraded).toBe(true)

        const abortCtrl = new AbortController()
        const resp3 = await transport.fetchImpl(`${transport.virtualOrigin}/v1/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-oa-request-id": "req-cancel-dual" },
          body: JSON.stringify({ model: "qwen4", stream: true, prompt: "SLOW_CANCEL" }),
          signal: abortCtrl.signal
        })
        const reader3 = resp3.body!.getReader()
        const firstChunk = await reader3.read()
        expect(firstChunk.done).toBe(false)
        const cancelAt = Date.now()
        abortCtrl.abort()
        await expect(reader3.read()).rejects.toThrow()
        // Wait briefly for upstream server close event
        const closeWaitDeadline = Date.now() + 1_000
        while (upstreamClosedOnCancelMs < 0 && Date.now() < closeWaitDeadline) {
          await new Promise((r) => setTimeout(r, 15))
        }
        expect(upstreamClosedOnCancelMs).toBeGreaterThanOrEqual(0)
        expect(Date.now() - cancelAt).toBeLessThan(1_000)
      } finally {
        transport.close()
      }
    },
    90_000
  )
})
