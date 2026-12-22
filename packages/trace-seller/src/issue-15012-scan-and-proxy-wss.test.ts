import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { signNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { afterEach, describe, expect, it } from "vitest"
import { discoverDaveOnNostr, SOV_KIND_PROFILE } from "./daveNostrClient.ts"
import { importForeignConversationsToDir, scanLocalSessions } from "./scanner.ts"

const cleanupDirs: Array<string> = []

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

function encodeServerTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8")
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload])
  }
  const hdr = Buffer.allocUnsafe(4)
  hdr[0] = 0x81
  hdr[1] = 126
  hdr.writeUInt16BE(payload.length, 2)
  return Buffer.concat([hdr, payload])
}

function decodeMaskedClientFrames(buf: Buffer): Array<string> {
  const out: Array<string> = []
  let offset = 0
  while (offset + 2 <= buf.length) {
    const b1 = buf[offset + 1]!
    const masked = (b1 & 0x80) !== 0
    let len = b1 & 0x7f
    let pos = offset + 2
    if (len === 126) {
      if (pos + 2 > buf.length) break
      len = buf.readUInt16BE(pos)
      pos += 2
    } else if (len === 127) {
      if (pos + 8 > buf.length) break
      len = Number(buf.readBigUInt64BE(pos))
      pos += 8
    }
    const maskLen = masked ? 4 : 0
    if (pos + maskLen + len > buf.length) break
    const payload = Buffer.allocUnsafe(len)
    if (masked) {
      const mask = buf.subarray(pos, pos + 4)
      for (let i = 0; i < len; i += 1) {
        payload[i] = buf[pos + 4 + i]! ^ mask[i & 3]!
      }
    } else {
      buf.copy(payload, 0, pos, pos + len)
    }
    const opcode = buf[offset]! & 0x0f
    if (opcode === 0x1) out.push(payload.toString("utf8"))
    offset = pos + maskLen + len
  }
  return out
}

function startMockTlsNostrRelay(
  certPath: string,
  keyPath: string,
  eventsToServe: ReadonlyArray<ReturnType<typeof signNostrEvent>>
): Promise<{ readonly port: number; readonly close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = https.createServer({
      cert: fs.readFileSync(certPath),
      key: fs.readFileSync(keyPath)
    })
    const openSockets = new Set<net.Socket>()
    server.on("upgrade", (req, socket) => {
      openSockets.add(socket as net.Socket)
      socket.once("close", () => openSockets.delete(socket as net.Socket))
      const key = String(req.headers["sec-websocket-key"] ?? "")
      const accept = crypto.createHash("sha1").update(`${key}${WS_GUID}`).digest("base64")
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "\r\n"
        ].join("\r\n")
      )
      socket.on("data", (chunk: Buffer) => {
        for (const text of decodeMaskedClientFrames(chunk)) {
          try {
            const msg = JSON.parse(text) as unknown
            if (Array.isArray(msg) && msg[0] === "REQ" && typeof msg[1] === "string") {
              const subId = msg[1]
              for (const ev of eventsToServe) {
                socket.write(encodeServerTextFrame(JSON.stringify(["EVENT", subId, ev])))
              }
              socket.write(encodeServerTextFrame(JSON.stringify(["EOSE", subId])))
            }
          } catch {
            // ignore
          }
        }
      })
    })
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port
      resolve({
        port,
        close: async () => {
          for (const s of openSockets) s.destroy()
          await new Promise<void>((res) => server.close(() => res()))
        }
      })
    })
  })
}

describe("#15012 — Native Psionic session scanning, custom --out import dir, and proxy-aware WSS Dave discovery", () => {
  it("discovers native Psionic Code JSONL sessions (session_start/user_prompt/tool_call/assistant_turn) without export/import, newest-first", async () => {
    const homeDir = makeTmpDir("oa-15012-native-home-")
    const sessionsDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
    const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
    fs.mkdirSync(sessionsDir, { recursive: true })

    // Write 40 older trivial 1-step sessions to ensure newest-first sorting finds the brand-new coding session
    const oldTime = new Date(Date.now() - 86_400_000)
    for (let i = 0; i < 40; i += 1) {
      const p = path.join(sessionsDir, `old_${String(i).padStart(3, "0")}.jsonl`)
      fs.writeFileSync(
        p,
        [
          JSON.stringify({ type: "session_start", ts: oldTime.toISOString(), sessionId: `old_${i}`, model: "openagents/pq4a" }),
          JSON.stringify({ type: "user_prompt", ts: oldTime.toISOString(), turn: 1, prompt: "hi" }),
          JSON.stringify({ type: "assistant_turn", ts: oldTime.toISOString(), turn: 1, text: "hello" })
        ].join("\n") + "\n",
        "utf8"
      )
      fs.utimesSync(p, oldTime, oldTime)
    }

    // Write a brand-new native headless Cloud coding session (1 prompt, 3 tool calls across 2 rounds, 1 final turn => 4 steps, 3 tools)
    const nowIso = new Date().toISOString()
    const freshPath = path.join(sessionsDir, "ses_fresh_calc.jsonl")
    fs.writeFileSync(
      freshPath,
      [
        JSON.stringify({
          type: "session_start",
          ts: nowIso,
          sessionId: "ses_fresh_calc",
          cwd: "/tmp/scratch",
          provider: "openagents",
          model: "openagents/pq4a"
        }),
        JSON.stringify({
          type: "user_prompt",
          ts: nowIso,
          turn: 1,
          turnId: "t1",
          prompt: "Create calc.js with add/mul/pow and verify with node"
        }),
        JSON.stringify({
          type: "tool_call",
          ts: nowIso,
          turn: 1,
          round: 1,
          id: "call_1",
          name: "write_file",
          arguments: JSON.stringify({ path: "calc.js", content: "exports.add=(a,b)=>a+b;exports.pow=(a,b)=>a**b;" }),
          ok: true,
          content: "Wrote calc.js"
        }),
        JSON.stringify({
          type: "tool_call",
          ts: nowIso,
          turn: 1,
          round: 1,
          id: "call_2",
          name: "read_file",
          arguments: JSON.stringify({ path: "calc.js" }),
          ok: true,
          content: "exports.add=(a,b)=>a+b;exports.pow=(a,b)=>a**b;"
        }),
        JSON.stringify({
          type: "tool_call",
          ts: nowIso,
          turn: 1,
          round: 2,
          id: "call_3",
          name: "bash",
          arguments: JSON.stringify({ command: "node -e 'console.log(require(\"./calc\").pow(2,8))'" }),
          ok: true,
          content: "256"
        }),
        JSON.stringify({
          type: "assistant_turn",
          ts: nowIso,
          turn: 1,
          turnId: "t1",
          text: "Created calc.js and verified pow(2, 8) === 256.",
          reasoning: "Checked both exports cleanly.",
          rounds: 2
        })
      ].join("\n") + "\n",
      "utf8"
    )

    const scanned = await scanLocalSessions({
      homeDir,
      traceSellerDir,
      includeForeign: false,
      onlyEligibleUnsold: true,
      limit: 10
    })

    expect(scanned.length).toBe(1)
    expect(scanned[0]?.sessionId).toBe("ses_fresh_calc")
    expect(scanned[0]?.sourceHarness).toBe("psionic-code")
    expect(scanned[0]?.stepCount).toBe(4)
    expect(scanned[0]?.toolCallCount).toBe(3)
    expect(scanned[0]?.eligible).toBe(true)
  })

  it("registers custom --out directory on importForeignConversationsToDir so scanLocalSessions finds it immediately", async () => {
    const homeDir = makeTmpDir("oa-15012-import-home-")
    const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
    const srcDir = makeTmpDir("oa-15012-src-")
    const customOutDir = makeTmpDir("oa-15012-custom-out-")

    const nowIso = new Date().toISOString()
    const srcFile = path.join(srcDir, "native-export.jsonl")
    fs.writeFileSync(
      srcFile,
      [
        JSON.stringify({ type: "session_start", ts: nowIso, sessionId: "imported_calc", model: "openagents/pq4a" }),
        JSON.stringify({ type: "user_prompt", ts: nowIso, turn: 1, prompt: "Add pow() to calc.js" }),
        JSON.stringify({ type: "tool_call", ts: nowIso, turn: 1, round: 1, id: "c1", name: "edit_file", arguments: "{\"path\":\"calc.js\"}", ok: true, content: "edited" }),
        JSON.stringify({ type: "tool_call", ts: nowIso, turn: 1, round: 2, id: "c2", name: "bash", arguments: "{\"command\":\"node test.js\"}", ok: true, content: "ok" }),
        JSON.stringify({ type: "assistant_turn", ts: nowIso, turn: 1, text: "Added pow() and tests pass." })
      ].join("\n") + "\n",
      "utf8"
    )

    const imported = await importForeignConversationsToDir({
      inputPath: srcFile,
      outputDir: customOutDir,
      homeDir,
      traceSellerDir
    })
    expect(imported.imported.length).toBe(1)
    expect(imported.registeredForScan).toBe(true)

    const scanned = await scanLocalSessions({
      homeDir,
      traceSellerDir,
      includeForeign: false,
      onlyEligibleUnsold: true,
      limit: 10
    })
    expect(scanned.length).toBe(1)
    expect(scanned[0]?.eligible).toBe(true)
    expect(scanned[0]?.filePath.startsWith(path.resolve(customOutDir))).toBe(true)
  })

  it("tunnels WSS Dave discovery through an authenticated HTTPS_PROXY and distinguishes proxy-blocked vs Dave-not-announcing errors", async () => {
    const tmpDir = makeTmpDir("oa-15012-wss-proxy-")
    const keyPath = path.join(tmpDir, "relay.key")
    const certPath = path.join(tmpDir, "relay.crt")
    const ssl = spawnSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "1",
        "-subj",
        "/CN=relay.test.invalid",
        "-addext",
        "subjectAltName=DNS:relay.test.invalid"
      ],
      { encoding: "utf8" }
    )
    expect(ssl.status).toBe(0)

    // Create a valid signed Dave kind:38000 profile event
    const davePriv = crypto.randomBytes(32).toString("hex")
    const davePub = signNostrEvent({ kind: 1, created_at: 1, tags: [], content: "" }, davePriv).pubkey
    const profileEvent = signNostrEvent(
      {
        pubkey: davePub,
        kind: SOV_KIND_PROFILE,
        created_at: Math.floor(Date.now() / 1000),
        tags: [["d", "dave"]],
        content: JSON.stringify({
          schema: "openagents.sovereign-profile.v2",
          name: "Dave",
          role: "trace_data_broker",
          about: "Autonomous Bitcoin Trace Data Broker",
          taprootAddress: "bc1ptestdave"
        })
      },
      davePriv
    )

    const relayWithDave = await startMockTlsNostrRelay(certPath, keyPath, [profileEvent])
    const relayEmpty = await startMockTlsNostrRelay(certPath, keyPath, [])

    const expectedAuth = `Basic ${Buffer.from("relayuser:relaypass").toString("base64")}`
    const connectLog: Array<{ readonly target: string; readonly authOk: boolean }> = []
    let activeTargetPort = relayWithDave.port
    const openTunnelSockets = new Set<net.Socket>()
    const proxy = http.createServer((_req, res) => {
      res.writeHead(405)
      res.end()
    })
    proxy.on("connect", (req, clientSocket, head) => {
      openTunnelSockets.add(clientSocket as net.Socket)
      clientSocket.once("close", () => openTunnelSockets.delete(clientSocket as net.Socket))
      const auth = String(req.headers["proxy-authorization"] ?? "")
      const authOk = auth === expectedAuth
      connectLog.push({ target: String(req.url ?? ""), authOk })
      if (!authOk) {
        clientSocket.write(
          'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="relay"\r\n\r\n'
        )
        clientSocket.destroy()
        return
      }
      const upstream = net.connect(activeTargetPort, "127.0.0.1", () => {
        openTunnelSockets.add(upstream)
        upstream.once("close", () => openTunnelSockets.delete(upstream))
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
        if (head.length > 0) upstream.write(head)
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
      })
      upstream.on("error", () => clientSocket.destroy())
      clientSocket.on("error", () => upstream.destroy())
    })
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", () => resolve()))
    const proxyPort = (proxy.address() as net.AddressInfo).port

    try {
      // 1. Authenticated HTTPS_PROXY + PSIONIC_CA_CERT discovers Dave over tunneled WSS
      const discovered = await discoverDaveOnNostr({
        relayUrls: ["wss://relay.test.invalid"],
        timeoutMs: 5_000,
        env: {
          HTTPS_PROXY: `http://relayuser:relaypass@127.0.0.1:${proxyPort}`,
          PSIONIC_CA_CERT: certPath
        }
      })
      expect(discovered.davePubkeyHex).toBe(davePub)
      expect(discovered.name).toBe("Dave")
      expect(connectLog.some((c) => c.target === "relay.test.invalid:443" && c.authOk)).toBe(true)

      // 2. Wrong proxy credentials -> explicitly surfaces proxy 407 failure (NOT generic Dave-not-announcing)
      await expect(
        discoverDaveOnNostr({
          relayUrls: ["wss://relay.test.invalid"],
          timeoutMs: 5_000,
          env: {
            HTTPS_PROXY: `http://relayuser:wrongsecret@127.0.0.1:${proxyPort}`,
            PSIONIC_CA_CERT: certPath
          }
        })
      ).rejects.toThrow(/through proxy.*0\/1 relays connected.*407/i)

      // 3. Connected relay with 0 Dave events -> explicitly reports connected relay count & Dave not announcing
      activeTargetPort = relayEmpty.port
      await expect(
        discoverDaveOnNostr({
          relayUrls: ["wss://relay.test.invalid"],
          timeoutMs: 5_000,
          env: {
            HTTPS_PROXY: `http://relayuser:relaypass@127.0.0.1:${proxyPort}`,
            PSIONIC_CA_CERT: certPath
          }
        })
      ).rejects.toThrow(/Connected to 1\/1 Nostr relays.*not announcing/i)
    } finally {
      for (const s of openTunnelSockets) s.destroy()
      await new Promise<void>((res) => proxy.close(() => res()))
      await relayWithDave.close()
      await relayEmpty.close()
    }
  })
})
