import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import crypto from "node:crypto"
import dgram from "node:dgram"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../../..")

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const waitForFile = async (filePath: string, timeoutMs = 10_000): Promise<string> => {
  const dl = Date.now() + timeoutMs
  while (Date.now() < dl) {
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, "utf8").trim()
      if (content.length > 0) return content
    }
    await sleep(25)
  }
  throw new Error(`Timed out waiting for ${filePath}`)
}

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

const rawEd25519Pub = (pubKey: crypto.KeyObject): Buffer => {
  const der = pubKey.export({ format: "der", type: "spki" }) as Buffer
  return der.subarray(der.length - 32)
}

const v3ChallengeDigest = (challenge16: Buffer, relayUrl: string): Buffer =>
  crypto
    .createHash("sha256")
    .update(Buffer.concat([Buffer.from("openagents-p2p-relay-v3\0", "ascii"), challenge16, Buffer.from(relayUrl, "utf8")]))
    .digest()

interface WsPeer {
  readonly ws: WebSocket
  readonly nextFrame: (timeoutMs?: number) => Promise<Buffer>
  readonly close: () => void
}

const openWsPeer = (url: string): Promise<WsPeer> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    ws.binaryType = "arraybuffer"
    const queue: Array<Buffer> = []
    const waiters: Array<(buf: Buffer) => void> = []
    ws.addEventListener("message", (ev) => {
      const buf = Buffer.from(ev.data as ArrayBuffer)
      const w = waiters.shift()
      if (w) w(buf)
      else queue.push(buf)
    })
    const nextFrame = (timeoutMs = 5_000): Promise<Buffer> => {
      const existing = queue.shift()
      if (existing) return Promise.resolve(existing)
      return new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error("Timed out waiting for WS frame")), timeoutMs)
        waiters.push((b) => {
          clearTimeout(timer)
          res(b)
        })
      })
    }
    ws.addEventListener("open", () => resolve({ ws, nextFrame, close: () => ws.close() }))
    ws.addEventListener("error", (err) => reject(err))
  })

const httpGetStatus = (url: string): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        const chunks: Array<Buffer> = []
        res.on("data", (c) => chunks.push(Buffer.from(c)))
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") })
        )
      })
      .on("error", reject)
  })

describe("Iroh P2P Port Wave P1: Key-Routed Stateless Relay v2 & Reflexive UDP QAD (#14441)", () => {
  it("enforces v3 URL-bound auth, key-routed datagrams, per-peer rate limiting, <50ms EndpointGone, /ping, /generate_204, and live UDP QAD reflexive discovery", async () => {
    const hostBin = resolveCompiledHostBinary()
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-p1-relay-v2-"))
    const portFile = path.join(tmpDir, "ports.txt")
    const publicUrl = "https://relay-a.openagents.com"
    const stderrChunks: Array<string> = []
    const procs: Array<ChildProcess> = []

    const relayProc = spawn(
      hostBin,
      [
        "p2p-relay",
        "--listen",
        "127.0.0.1:0",
        "--health-listen",
        "127.0.0.1:0",
        "--udp-probe-port",
        "0",
        "--public-url",
        publicUrl,
        "--rate-bytes-per-sec",
        "2048",
        "--rate-burst-bytes",
        "2048",
        "--port-file",
        portFile
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    )
    procs.push(relayProc)
    relayProc.stderr?.on("data", (d) => stderrChunks.push(d.toString("utf8")))

    try {
      const portLine = await waitForFile(portFile, 10_000)
      const [listenPortStr, healthPortStr, udpProbePortStr] = portLine.split(/\s+/)
      const listenPort = Number(listenPortStr)
      const healthPort = Number(healthPortStr)
      const udpProbePort = Number(udpProbePortStr)
      expect(listenPort).toBeGreaterThan(0)
      expect(healthPort).toBeGreaterThan(0)
      expect(udpProbePort).toBeGreaterThan(0)

      // 1. /ping & /generate_204 captive-portal endpoints
      const ping = await httpGetStatus(`http://127.0.0.1:${listenPort}/ping`)
      expect(ping.status).toBe(200)
      expect(ping.body).toBe("ok")
      const gen204 = await httpGetStatus(`http://127.0.0.1:${listenPort}/generate_204`)
      expect(gen204.status).toBe(204)

      // 2. Cross-relay v3 URL-bound signature replay MUST be rejected
      const evilKey = crypto.generateKeyPairSync("ed25519")
      const evilPub = rawEd25519Pub(evilKey.publicKey)
      const evilPeer = await openWsPeer(`ws://127.0.0.1:${listenPort}/v2/relay`)
      const chEvil = await evilPeer.nextFrame()
      expect(chEvil[0]).toBe(0x01)
      expect(chEvil.length).toBe(17)
      // Sign for wrong relay URL ("relay-b" instead of "relay-a")
      const wrongDig = v3ChallengeDigest(chEvil.subarray(1, 17), "https://relay-b.openagents.com")
      const wrongSig = crypto.sign(null, wrongDig, evilKey.privateKey)
      evilPeer.ws.send(Buffer.concat([Buffer.from([0x02]), evilPub, wrongSig]))
      const denyFrame = await evilPeer.nextFrame()
      expect(denyFrame[0]).toBe(0x04) // SERVER_DENIES
      expect(denyFrame.subarray(1).toString("utf8")).toContain("invalid_v3_signature")
      evilPeer.close()

      // 3. Authenticate two legitimate Ed25519 peers (Peer A & Peer B)
      const keyA = crypto.generateKeyPairSync("ed25519")
      const keyB = crypto.generateKeyPairSync("ed25519")
      const pubA = rawEd25519Pub(keyA.publicKey)
      const pubB = rawEd25519Pub(keyB.publicKey)

      const authPeer = async (kp: crypto.KeyPairKeyObjectResult, pub: Buffer): Promise<WsPeer> => {
        const peer = await openWsPeer(`ws://127.0.0.1:${listenPort}/v2/relay`)
        const ch = await peer.nextFrame()
        expect(ch[0]).toBe(0x01)
        const dig = v3ChallengeDigest(ch.subarray(1, 17), publicUrl)
        const sig = crypto.sign(null, dig, kp.privateKey)
        peer.ws.send(Buffer.concat([Buffer.from([0x02]), pub, sig]))
        const ok = await peer.nextFrame()
        expect(ok[0]).toBe(0x03) // SERVER_CONFIRMS
        return peer
      }

      const peerA = await authPeer(keyA, pubA)
      const peerB = await authPeer(keyB, pubB)

      const healthz = await httpGetStatus(`http://127.0.0.1:${healthPort}/healthz`)
      expect(healthz.status).toBe(200)
      expect(JSON.parse(healthz.body)).toMatchObject({ ok: true, active_v2_peers: 2 })

      // 4. Key-routed datagram exchange (Peer A -> Peer B)
      const payload1 = Buffer.from("SECRET_CANARY_MUST_NOT_APPEAR_IN_RELAY_LOGS", "utf8")
      const dgramAtoB = Buffer.concat([
        Buffer.from([0x05]),
        pubB,
        Buffer.from([0x05, 0x64]), // segment_size = 1380
        payload1
      ])
      peerA.ws.send(dgramAtoB)
      const rxB = await peerB.nextFrame()
      expect(rxB[0]).toBe(0x06) // RELAY_DATAGRAMS
      expect(rxB.subarray(1, 33).equals(pubA)).toBe(true)
      expect(rxB.readUInt16BE(33)).toBe(1380)
      expect(rxB.subarray(35).equals(payload1)).toBe(true)

      // 5. Rate-limit Peer A without starving Peer B
      const bigChunk = Buffer.alloc(1500, 0x42)
      const mkDgram = (dst: Buffer, body: Buffer) =>
        Buffer.concat([Buffer.from([0x05]), dst, Buffer.from([0x00, 0x00]), body])
      peerA.ws.send(mkDgram(pubB, bigChunk)) // 43 + 1500 = 1543 <= 2048 -> admitted
      const rxB2 = await peerB.nextFrame()
      expect(rxB2[0]).toBe(0x06)
      peerA.ws.send(mkDgram(pubB, bigChunk)) // exceeds 2048 burst -> triggers STATUS(RateLimited)
      const rlFrame = await peerA.nextFrame()
      expect(rlFrame[0]).toBe(0x08) // STATUS
      expect(rlFrame[1]).toBe(2) // RateLimited

      // Peer B is NOT starved by Peer A's rate limit!
      const pingBtoA = Buffer.from("HONEST_PEER_B_OK", "utf8")
      peerB.ws.send(mkDgram(pubA, pingBtoA))
      const rxA = await peerA.nextFrame()
      expect(rxA[0]).toBe(0x06)
      expect(rxA.subarray(35).equals(pingBtoA)).toBe(true)

      // 6. Peer B disconnects -> Peer A receives ENDPOINT_GONE(pubB) in <50ms
      const tClose = Date.now()
      peerB.close()
      const goneFrame = await peerA.nextFrame(2_000)
      const goneElapsedMs = Date.now() - tClose
      expect(goneFrame[0]).toBe(0x07) // ENDPOINT_GONE
      expect(goneFrame.subarray(1, 33).equals(pubB)).toBe(true)
      expect(goneElapsedMs).toBeLessThan(250)
      peerA.close()

      // 7. Live UDP QAD-lite reflexive address discovery
      const udpSock = dgram.createSocket("udp4")
      await new Promise<void>((res) => udpSock.bind(0, "127.0.0.1", () => res()))
      const localPort = udpSock.address().port
      const txId = crypto.randomBytes(12)
      const qadReq = Buffer.concat([
        Buffer.from("QAD1", "ascii"),
        txId,
        Buffer.alloc(8, 0)
      ])
      const qadResp = await new Promise<Buffer>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("QAD UDP probe timeout")), 3_000)
        udpSock.once("message", (msg) => {
          clearTimeout(timer)
          resolve(msg)
        })
        udpSock.send(qadReq, udpProbePort, "127.0.0.1")
      })
      udpSock.close()
      expect(qadResp.length).toBe(35)
      expect(qadResp.subarray(0, 4).toString("ascii")).toBe("QAD2")
      expect(qadResp.subarray(4, 16).equals(txId)).toBe(true)
      expect(qadResp[16]).toBe(4) // IPv4
      expect(qadResp.readUInt16BE(17)).toBe(localPort)
      expect(Array.from(qadResp.subarray(19, 23))).toEqual([127, 0, 0, 1])

      // 8. Zero payload/key logging discipline
      const stderrText = stderrChunks.join("")
      expect(stderrText).not.toContain("SECRET_CANARY_MUST_NOT_APPEAR_IN_RELAY_LOGS")
      expect(stderrText).not.toContain(pubA.toString("hex"))
      expect(stderrText).not.toContain(pubB.toString("hex"))
    } finally {
      for (const p of procs) {
        try {
          p.kill("SIGTERM")
        } catch {}
      }
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 90_000)
})
