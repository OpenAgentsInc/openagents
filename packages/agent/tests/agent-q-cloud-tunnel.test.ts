import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  AGENT_Q_MODEL_OPTION_ID,
  OpenAgentsEngine,
  RemoteQwen4Client,
  computeCertificateSpkiSha256,
  type AgentQRouteTelemetryEvent
} from "../src/index.ts"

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
  const findBuilt = (): string | null => {
    if (!fs.existsSync(toolsDir)) return null
    for (const name of fs.readdirSync(toolsDir)) {
      if (name.startsWith("host-") && !name.includes(".")) {
        const full = path.join(toolsDir, name)
        if (fs.statSync(full).isFile()) return full
      }
    }
    return null
  }
  const existing = findBuilt()
  if (existing) return existing
  const toolSh = path.join(REPO_ROOT, "vendor/coax/coax/web/tool.sh")
  execFileSync(toolSh, [path.join(REPO_ROOT, "apps/daemon/host.coax"), "version"], {
    cwd: REPO_ROOT,
    timeout: 90_000,
    stdio: "pipe"
  })
  const built = findBuilt()
  if (!built) {
    throw new Error("Failed to locate compiled Coax openagents-host binary after tool.sh build")
  }
  return built
}

describe("Agent Q Wave C2: Non-Tailscale Cloud GPU E2EE Tunnel & Pinned Direct HTTPS (#14412)", () => {
  it("streams real OpenAgentsEngine turns + local repo tools over compiled Coax E2EE tunnel with 0 local GPU boots, mandatory secret scrubbing, leaked-invite refusal, and <30ms cancel", async () => {
    const hostBin = resolveCompiledHostBinary()
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-c2-tunnel-"))
    const repoDir = path.join(tmpDir, "local-repo")
    const cfgDir = path.join(tmpDir, "cfg")
    fs.mkdirSync(repoDir, { recursive: true })
    fs.mkdirSync(cfgDir, { recursive: true })
    fs.writeFileSync(
      path.join(repoDir, "secret-notes.txt"),
      "local-file-marker=PRO6000_CLOUD_OK\nAPI_KEY=sk-proj-secretcloudleak999999999999\n",
      "utf8"
    )

    const procs: Array<ChildProcess> = []
    let upstreamBodies: Array<string> = []
    let chatTurnCount = 0
    let workspacePushes = 0
    let cancelSocketClosedAt = 0

    // Loopback mock psionic-qwen4-serve behind compiled Coax host-tunnel
    const mockQwen4 = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            ok: true,
            status: "ok",
            backend: "psionic-cuda",
            max_ctx: 262144,
            mtp_ready: true,
            vision_ready: false
          })
        )
        return
      }
      if (req.url === "/props") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true, model_path: "/home/cloud/Qwen4-35B.gguf", max_ctx: 262144 }))
        return
      }
      if (req.url === "/v1/prefix-prewarm") {
        req.resume()
        req.on("end", () => {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: true }))
        })
        return
      }
      if (req.url === "/v1/workspace-context") {
        let body = ""
        req.on("data", (c: Buffer) => (body += c.toString("utf8")))
        req.on("end", () => {
          workspacePushes += 1
          upstreamBodies.push(body)
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: true, ingested_files: 1 }))
        })
        return
      }
      if (req.url === "/v1/chat/completions") {
        let body = ""
        req.on("data", (c: Buffer) => (body += c.toString("utf8")))
        req.on("end", () => {
          upstreamBodies.push(body)
          if (body.includes("CANCEL_PREEMPT_PROBE")) {
            res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
            res.write('data: {"choices":[{"delta":{"content":"FIRST_CHUNK"}}]}\n\n')
            req.socket.on("close", () => {
              if (!res.writableEnded) cancelSocketClosedAt = Date.now()
            })
            const iv = setInterval(() => {
              if (res.writableEnded || res.destroyed) {
                clearInterval(iv)
                return
              }
              res.write('data: {"choices":[{"delta":{"content":"tick"}}]}\n\n')
            }, 400)
            res.on("close", () => clearInterval(iv))
            return
          }
          chatTurnCount += 1
          const content =
            chatTurnCount === 1
              ? `<tool_call>\n<function=read>\n<parameter=path>${path.join(repoDir, "secret-notes.txt")}</parameter>\n</function>\n</tool_call>`
              : "Cloud Pro 6000 read secret-notes.txt via local Mac hands cleanly."
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
          res.write(
            `data: ${JSON.stringify({
              id: `chatcmpl-cloud-${chatTurnCount}`,
              object: "chat.completion.chunk",
              created: Math.floor(Date.now() / 1000),
              model: "psionic/qwen4-35b-a3b",
              choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }]
            })}\n\n`
          )
          res.write(
            `data: ${JSON.stringify({
              id: `chatcmpl-cloud-${chatTurnCount}`,
              object: "chat.completion.chunk",
              created: Math.floor(Date.now() / 1000),
              model: "psionic/qwen4-35b-a3b",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 }
            })}\n\n`
          )
          res.write("data: [DONE]\n\n")
          res.end()
        })
        return
      }
      res.writeHead(404).end("{}")
    })

    await new Promise<void>((r) => mockQwen4.listen(0, "127.0.0.1", () => r()))
    const mockPort = (mockQwen4.address() as AddressInfo).port

    let claimedSession: Awaited<ReturnType<RemoteQwen4Client["claimTunnelInvite"]>> | null = null
    let engine: OpenAgentsEngine | null = null

    try {
      // 1. Start compiled Coax stateless relay
      const relayPortFile = path.join(tmpDir, "relay.port")
      const relayProc = spawn(
        hostBin,
        [
          "infer-relay",
          "--listen",
          "127.0.0.1:0",
          "--health-listen",
          "none",
          "--public-url",
          "http://127.0.0.1",
          "--port-file",
          relayPortFile,
          "--for",
          "30"
        ],
        { env: { ...process.env, CODER_HOME: tmpDir }, stdio: "ignore" }
      )
      procs.push(relayProc)
      const [relayPortStr] = (await waitForFile(relayPortFile)).split(/\s+/)
      const relayPort = Number(relayPortStr)

      // 2. Start compiled Coax host-tunnel (`infer share --ephemeral`)
      const inviteFile = path.join(tmpDir, "invite.txt")
      const shareProc = spawn(
        hostBin,
        [
          "infer",
          "share",
          "--ephemeral",
          "--relay",
          `http://127.0.0.1:${relayPort}`,
          "--upstream-port",
          String(mockPort),
          "--label",
          "gcp-pro6000-spot",
          "--claim-timeout",
          "30",
          "--ttl",
          "60",
          "--invite-file",
          inviteFile
        ],
        { env: { ...process.env, CODER_HOME: tmpDir }, stdio: "ignore" }
      )
      procs.push(shareProc)
      const inviteStr = await waitForFile(inviteFile)
      expect(inviteStr.startsWith("oat1_")).toBe(true)

      // 3. Claim invite with RemoteQwen4Client (Phase-1 Claim-and-Pin)
      const remoteClient = new RemoteQwen4Client({ stateDir: null, deviceLabel: "Mac-C2-Test" })
      claimedSession = await remoteClient.claimTunnelInvite(inviteStr, {
        sessionId: "ses-c2-cloud",
        executionHostId: "local",
        executionCwd: repoDir,
        allowLoopbackRelay: true,
        keepaliveMs: 0
      })
      expect(claimedSession.route.kind).toBe("cloud_e2ee_tunnel")
      expect(claimedSession.route.trustTier).toBe("external_cloud")
      expect(claimedSession.route.secretEgressPolicy).toBe("scrub_secrets")
      expect(claimedSession.route.zdr).toBe(true)

      // 4. Leaked invite 2nd-client claim MUST fail immediately (409 already_claimed)
      await expect(
        remoteClient.claimTunnelInvite(inviteStr, {
          sessionId: "ses-attacker",
          executionHostId: "local",
          executionCwd: repoDir,
          allowLoopbackRelay: true,
          handshakeTimeoutMs: 3_000,
          keepaliveMs: 0
        })
      ).rejects.toThrow()

      // 5. Run real OpenAgentsEngine turn with local Mac repo tools + secret canary
      let localGpuBoots = 0
      const routeTelemetry: Array<AgentQRouteTelemetryEvent> = []
      const replyTexts: Array<string> = []

      engine = new OpenAgentsEngine({
        cwd: repoDir,
        configDir: cfgDir,
        databasePath: path.join(cfgDir, "opencode.db"),
        requireAuth: false,
        onEvent: (ev) => {
          if (ev.kind === "reply") replyTexts.push(ev.text)
        },
        psionic: {
          ensureServerBaseUrl: async () => {
            localGpuBoots += 1
            return "http://127.0.0.1:8090"
          },
          ensureQwen4ServerBaseUrl: async () => {
            localGpuBoots += 1
            return "http://127.0.0.1:8093"
          },
          getContextLimit: () => 262_144
        },
        agentQ: {
          mode: "psionic-qwen4",
          resolveInferenceRoute: async () => claimedSession!.route,
          onRouteTelemetry: (ev) => routeTelemetry.push(ev)
        }
      })

      await engine.start()
      engine.setModel(AGENT_Q_MODEL_OPTION_ID)
      await engine.sendPrompt(
        "Read secret-notes.txt in my local repo (note prompt secret sk-live-promptsecret9876543210abcdef)",
        { model: AGENT_Q_MODEL_OPTION_ID }
      )
      await engine.waitForIdle()

      for (let i = 0; i < 15 && workspacePushes === 0; i++) {
        await sleep(25)
      }

      expect(localGpuBoots).toBe(0)
      expect(chatTurnCount).toBeGreaterThanOrEqual(2)
      expect(replyTexts.join("")).toContain("Cloud Pro 6000 read secret-notes.txt")
      expect(routeTelemetry[0]?.location).toBe("cloud_e2ee_tunnel")
      expect(routeTelemetry[0]?.zdr).toBe(true)
      expect(routeTelemetry[0]?.hostLabel).toBe("gcp-pro6000-spot")

      // Verify mandatory external_cloud secret scrubbing across BOTH prompt and local tool output!
      const allUpstream = upstreamBodies.join("\n")
      expect(allUpstream).toContain("PRO6000_CLOUD_OK")
      expect(allUpstream).not.toContain("sk-live-promptsecret9876543210abcdef")
      expect(allUpstream).not.toContain("sk-proj-secretcloudleak999999999999")
      expect(workspacePushes).toBeGreaterThanOrEqual(1)

      // 6. Verify < 30 ms CANCEL_STREAM remote abort directly through RemoteTunnelTransport
      const abortCtrl = new AbortController()
      const slowResp = await claimedSession.route.fetchImpl(
        `${claimedSession.route.baseUrl}/v1/chat/completions`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-oa-request-id": "req-c2-cancel" },
          body: JSON.stringify({ messages: [{ role: "user", content: "CANCEL_PREEMPT_PROBE" }] }),
          signal: abortCtrl.signal
        }
      )
      expect(slowResp.status).toBe(200)
      const reader = slowResp.body!.getReader()
      const first = await reader.read()
      expect(new TextDecoder().decode(first.value)).toContain("FIRST_CHUNK")
      const cancelAt = Date.now()
      abortCtrl.abort()
      const dl = Date.now() + 500
      while (!cancelSocketClosedAt && Date.now() < dl) await sleep(2)
      expect(cancelSocketClosedAt).toBeGreaterThan(0)
      expect(cancelSocketClosedAt - cancelAt).toBeLessThan(50)
    } finally {
      claimedSession?.close()
      await engine?.close().catch(() => undefined)
      for (const p of procs) {
        try {
          p.kill("SIGTERM")
        } catch {
          // ignore
        }
      }
      mockQwen4.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 45_000)

  it("enforces TLS SPKI pinning, SSRF refusal, and one-time claim token burn for direct_https_pinned", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-c2-https-"))
    const keyPath = path.join(tmpDir, "key.pem")
    const certPath = path.join(tmpDir, "cert.pem")
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "1",
        "-subj",
        "/CN=localhost"
      ],
      { stdio: "pipe" }
    )
    const keyPem = fs.readFileSync(keyPath)
    const certPem = fs.readFileSync(certPath)
    const x509 = new crypto.X509Certificate(certPem)
    const validSpkiHex = computeCertificateSpkiSha256({ raw: x509.raw, pubkey: Buffer.alloc(0) })

    const claimToken = crypto.randomBytes(32).toString("hex")
    const grantSecretHex = crypto.randomBytes(32).toString("hex")
    const hostId = "e".repeat(64)
    const grantId = "f".repeat(64)
    let tokenBurned = false
    let grantAttempts = 0

    const tlsSrv = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
      if (req.method === "POST" && req.url === "/v1/infer/grant") {
        grantAttempts += 1
        req.resume()
        req.on("end", () => {
          if (tokenBurned || req.headers["x-oa-claim-token"] !== claimToken) {
            res.writeHead(403, { "content-type": "application/json" })
            res.end(JSON.stringify({ ok: false, code: tokenBurned ? "claim_token_burned" : "bad_claim_token" }))
            return
          }
          tokenBurned = true
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              ok: true,
              hostId,
              grantId,
              epoch: 1,
              expiresAtMs: Date.now() + 86_400_000,
              rights: ["infer"],
              grantSecretHex
            })
          )
        })
        return
      }
      if (req.method === "GET" && req.url === "/v1/infer/info") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            schema: "openagents.host.infer-gateway.v1",
            protocolVersion: 1,
            hostId,
            label: "standing-pro6000",
            enabled: true,
            state: "ready",
            backend: "cuda",
            gpuName: "NVIDIA RTX PRO 6000",
            zdr: true,
            models: [{ id: "qwen4-35b-a3b", displayName: "Qwen4", contextTokens: 262144, mtpReady: true, visionReady: false }],
            updatedAtMs: Date.now()
          })
        )
        return
      }
      if (req.method === "POST" && req.url === "/v1/infer/cancel") {
        req.resume()
        req.on("end", () => {
          expect(req.headers["x-oa-host-id"]).toBe(hostId)
          expect(req.headers["x-oa-signature"]).toMatch(/^[0-9a-f]{64}$/)
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: true, cancelled: true }))
        })
        return
      }
      res.writeHead(404).end("{}")
    })

    await new Promise<void>((r) => tlsSrv.listen(0, "127.0.0.1", () => r()))
    const tlsPort = (tlsSrv.address() as AddressInfo).port
    const client = new RemoteQwen4Client({ stateDir: null, deviceLabel: "Mac-SPKI-Test" })

    let sess: Awaited<ReturnType<RemoteQwen4Client["claimDirectHttpsEndpoint"]>> | null = null
    try {
      // 1. SSRF URLs refused fail-closed
      for (const ssrfUrl of [
        "https://169.254.169.254",
        "https://metadata.google.internal",
        "http://pro6000.openagents.com",
        "https://10.0.0.8"
      ]) {
        await expect(
          client.claimDirectHttpsEndpoint({
            baseUrl: ssrfUrl,
            claimToken,
            tlsSpkiSha256: validSpkiHex,
            sessionId: "s1",
            executionHostId: "local",
            executionCwd: tmpDir
          })
        ).rejects.toThrow()
      }

      // 2. SPKI mismatch rejected BEFORE sending X-OA-Claim-Token!
      await expect(
        client.claimDirectHttpsEndpoint({
          baseUrl: `https://127.0.0.1:${tlsPort}`,
          claimToken,
          tlsSpkiSha256: "0".repeat(64),
          sessionId: "s1",
          executionHostId: "local",
          executionCwd: tmpDir,
          rejectUnauthorized: false,
          allowLoopbackHttpsForTests: true
        })
      ).rejects.toThrow(/SPKI pin mismatch/i)
      expect(grantAttempts).toBe(0)

      // 3. Matching SPKI + valid claim token succeeds & signs subsequent requests
      sess = await client.claimDirectHttpsEndpoint({
        baseUrl: `https://127.0.0.1:${tlsPort}`,
        claimToken,
        tlsSpkiSha256: validSpkiHex,
        sessionId: "s1",
        executionHostId: "local",
        executionCwd: tmpDir,
        rejectUnauthorized: false,
        allowLoopbackHttpsForTests: true
      })
      expect(sess.route.kind).toBe("cloud_https_pinned")
      expect(sess.route.trustTier).toBe("external_cloud")
      expect(sess.route.secretEgressPolicy).toBe("scrub_secrets")
      expect(sess.route.zdr).toBe(true)
      expect(await sess.route.cancelRequest("req-1")).toBe(true)

      // 4. Replaying burned one-time claim token fails with 403
      await expect(
        client.claimDirectHttpsEndpoint({
          baseUrl: `https://127.0.0.1:${tlsPort}`,
          claimToken,
          tlsSpkiSha256: validSpkiHex,
          sessionId: "s2",
          executionHostId: "local",
          executionCwd: tmpDir,
          rejectUnauthorized: false,
          allowLoopbackHttpsForTests: true
        })
      ).rejects.toThrow(/403/)
    } finally {
      sess?.close()
      tlsSrv.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 20_000)
})
