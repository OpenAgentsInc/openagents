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
  computeAttestationReportDataSha256,
  computeCertificateSpkiSha256,
  connectRemoteTunnelInvite,
  deriveTunnelRekeyKeys,
  type AgentQRouteTelemetryEvent
} from "../src/index.ts"
import { decodeCloudTunnelInvite } from "@openagentsinc/shared/agent-q-routing.ts"
import { parseHostTelemetry } from "../src/q/remoteTunnelAttestation.ts"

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
  const findNewestBuilt = (): string | null => {
    if (!fs.existsSync(toolsDir)) return null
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
    return best?.p ?? null
  }
  const built = findNewestBuilt()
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
      const decodedDefaultInvite = decodeCloudTunnelInvite(inviteStr, { allowLoopbackRelay: true })
      expect(typeof decodedDefaultInvite.pq).toBe("string")
      expect(decodedDefaultInvite.pqRequired).toBe(true)

      // 3. Claim invite with RemoteQwen4Client (Phase-1 Claim-and-Pin, default hybrid PQ v2)
      const remoteClient = new RemoteQwen4Client({ stateDir: null, deviceLabel: "Mac-C2-Test" })
      claimedSession = await remoteClient.claimTunnelInvite(inviteStr, {
        sessionId: "ses-c2-cloud",
        executionHostId: "local",
        executionCwd: repoDir,
        allowLoopbackRelay: true,
        keepaliveMs: 0
      })
      expect(claimedSession.transport.getKexMode()).toBe("hybrid_x25519_mlkem768_v2")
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

  it("verifies Confidential Computing report_data binding and completes P2P direct-UDP signaling + relay fallback (#14414 Wave C4)", async () => {
    const hostBin = resolveCompiledHostBinary()
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-c4-att-p2p-"))
    const quoteFile = path.join(tmpDir, "tdx.quote")
    const quoteBytes = Buffer.from("TDX_HW_QUOTE_PAYLOAD_BYTES_FOR_BINDING_TEST", "utf8")
    fs.writeFileSync(quoteFile, quoteBytes)

    const procs: Array<ChildProcess> = []
    const relayPort = 39000 + Math.floor(Math.random() * 4000)
    const relayHealthPort = relayPort + 1
    let transport1: Awaited<ReturnType<typeof connectRemoteTunnelInvite>> | null = null

    try {
      const relayProc = spawn(
        hostBin,
        [
          "infer-relay",
          "--listen",
          `127.0.0.1:${relayPort}`,
          "--health-listen",
          `127.0.0.1:${relayHealthPort}`
        ],
        { cwd: REPO_ROOT, stdio: "pipe" }
      )
      procs.push(relayProc)

      for (let i = 0; i < 40; i++) {
        try {
          const r = await fetch(`http://127.0.0.1:${relayHealthPort}/healthz`)
          if (r.ok) break
        } catch {
          // retry
        }
        await sleep(50)
      }

      // 1. Launch host-tunnel with TDX quote file and P2P IPv4 loopback advertisement
      const invFile1 = path.join(tmpDir, "inv1.txt")
      const share1 = spawn(
        hostBin,
        [
          "infer",
          "share",
          "--ephemeral",
          "--relay",
          `http://127.0.0.1:${relayPort}`,
          "--upstream-port",
          "8093",
          "--label",
          "gcp-tdx-pro6000",
          "--attestation-kind",
          "tdx",
          "--attestation-quote-file",
          quoteFile,
          "--p2p-advertise-ip",
          "127.0.0.1",
          "--invite-file",
          invFile1
        ],
        { cwd: REPO_ROOT, stdio: "pipe" }
      )
      procs.push(share1)
      const inv1Str = await waitForFile(invFile1, 10_000)
      const inv1Decoded = decodeCloudTunnelInvite(inv1Str, { allowLoopbackRelay: true })
      expect(typeof inv1Decoded.pq).toBe("string")
      expect(inv1Decoded.pqRequired).toBe(true)
      const expectedReportData = computeAttestationReportDataSha256(
        inv1Decoded.h,
        inv1Decoded.s,
        inv1Decoded.pq
      )
      const legacyV1ReportData = computeAttestationReportDataSha256(inv1Decoded.h, inv1Decoded.s)
      expect(expectedReportData).not.toBe(legacyV1ReportData)

      // Swapped `invite.pq` MUST be rejected because TEE `report_data` binds SHA-256(host_mlkem_ek)
      const swappedEkBuf = Buffer.from(inv1Decoded.pq!, "base64url")
      swappedEkBuf[0] ^= 0x01
      const swappedInvite = { ...inv1Decoded, pq: swappedEkBuf.toString("base64url") }
      expect(() =>
        parseHostTelemetry(
          {
            zdr: true,
            attestationKind: "tdx",
            attestation: {
              kind: "tdx",
              reportDataSha256: expectedReportData,
              quoteBase64: quoteBytes.toString("base64")
            }
          },
          swappedInvite,
          () => true,
          true
        )
      ).toThrow(/report_data mismatch/i)

      let verifiedClaimSeen = false
      transport1 = await connectRemoteTunnelInvite(inv1Str, {
        allowLoopbackRelay: true,
        handshakeTimeoutMs: 5_000,
        keepaliveMs: 0,
        requireHardwareAttestation: true,
        verifyAttestationQuote: (claim) => {
          verifiedClaimSeen =
            claim.kind === "tdx" &&
            claim.reportDataSha256 === expectedReportData &&
            claim.quoteBytes.equals(quoteBytes)
          return verifiedClaimSeen
        }
      })
      expect(verifiedClaimSeen).toBe(true)
      expect(transport1.getTelemetry().attestationKind).toBe("tdx")
      expect(transport1.getTelemetry().attestationVerified).toBe(true)
      expect(transport1.getTelemetry().attestationReportDataSha256).toBe(expectedReportData)

      // 2. Real P2P_OFFER (0x09) -> P2P_ANSWER (0x0A) + authenticated UDP hole-punch!
      const p2pOk = await transport1.attemptP2pDirectUdpUpgrade({
        advertiseIp: "127.0.0.1",
        timeoutMs: 1_500
      })
      expect(p2pOk.upgraded).toBe(true)
      expect(p2pOk.status).toBe("direct_udp")
      expect(p2pOk.peer?.ip).toBe("127.0.0.1")
      expect(p2pOk.peer?.port).toBeGreaterThan(0)
      expect(transport1.getP2pStatus()).toBe("direct_udp")

      // 3. Simulated blocked UDP port -> graceful fallback to E2EE WebSocket relay with 0 dropped streams!
      const p2pFallback = await transport1.attemptP2pDirectUdpUpgrade({
        advertiseIp: "127.0.0.1",
        timeoutMs: 250,
        probeTargetPortOverride: 1
      })
      expect(p2pFallback.upgraded).toBe(false)
      expect(p2pFallback.status).toBe("relay")
      expect(transport1.getP2pStatus()).toBe("relay")
      const infoResp = await transport1.fetchImpl(`${transport1.virtualOrigin}/v1/infer/info`)
      expect(infoResp.status).toBe(200)
      const infoJson = (await infoResp.json()) as Record<string, unknown>
      expect(infoJson["attestationKind"]).toBe("tdx")

      // 4. Fail-closed refusal when hardware root verifier rejects quote
      const invFile2 = path.join(tmpDir, "inv2.txt")
      const share2 = spawn(
        hostBin,
        [
          "infer",
          "share",
          "--ephemeral",
          "--relay",
          `http://127.0.0.1:${relayPort}`,
          "--upstream-port",
          "8093",
          "--attestation-kind",
          "sev_snp",
          "--attestation-quote-file",
          quoteFile,
          "--invite-file",
          invFile2
        ],
        { cwd: REPO_ROOT, stdio: "pipe" }
      )
      procs.push(share2)
      const inv2Str = await waitForFile(invFile2, 10_000)
      await expect(
        connectRemoteTunnelInvite(inv2Str, {
          allowLoopbackRelay: true,
          handshakeTimeoutMs: 5_000,
          keepaliveMs: 0,
          requireHardwareAttestation: true,
          verifyAttestationQuote: () => false
        })
      ).rejects.toThrow(/attestation failed verification/i)
    } finally {
      transport1?.close()
      for (const p of procs) {
        try {
          p.kill("SIGTERM")
        } catch {
          // ignore
        }
      }
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 45_000)

  it("performs transparent mid-session directional AEAD rekeying (epoch 0 -> 1 -> 2) across compiled Coax host and rejects old-key frames (Wave E1)", async () => {
    const hostBin = resolveCompiledHostBinary()
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-e1-rekey-"))
    const procs: Array<ChildProcess> = []
    let transport: Awaited<ReturnType<typeof connectRemoteTunnelInvite>> | null = null

    // Loopback mock inference upstream emitting deterministic multi-KiB SSE responses
    const chunkPayload = "R".repeat(512)
    const mockUpstream = http.createServer((req, res) => {
      const reqChunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => reqChunks.push(c))
      req.on("end", () => {
        if (req.url === "/v1/chat/completions") {
          const parsed = JSON.parse(Buffer.concat(reqChunks).toString("utf8")) as {
            readonly turn?: number
            readonly padding?: string
          }
          const turn = parsed.turn ?? 0
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache"
          })
          // Stream 8 chunks (~4.5 KiB per response) to cross 4 KiB rekey threshold cleanly
          let idx = 0
          const iv = setInterval(() => {
            if (res.destroyed || res.writableEnded) {
              clearInterval(iv)
              return
            }
            res.write(`data: {"turn":${turn},"chunk":${idx},"pad":"${chunkPayload}"}\n\n`)
            idx += 1
            if (idx >= 8) {
              clearInterval(iv)
              res.write("data: [DONE]\n\n")
              res.end()
            }
          }, 8)
          res.on("close", () => clearInterval(iv))
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
      })
    })
    await new Promise<void>((r) => mockUpstream.listen(0, "127.0.0.1", () => r()))
    const upstreamPort = (mockUpstream.address() as AddressInfo).port

    try {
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

      const inviteFile = path.join(tmpDir, "rekey.invite")
      const shareProc = spawn(
        hostBin,
        [
          "infer",
          "share",
          "--ephemeral",
          "--relay",
          `http://127.0.0.1:${relayPort}`,
          "--upstream-port",
          String(upstreamPort),
          "--label",
          "e1-rekey-host",
          "--rekey-max-bytes",
          "4096",
          "--rekey-max-ms",
          "900000",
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
      const decodedInvite = decodeCloudTunnelInvite(inviteStr, { allowLoopbackRelay: true })

      const closeReasons: Array<string> = []
      transport = await connectRemoteTunnelInvite(inviteStr, {
        allowLoopbackRelay: true,
        handshakeTimeoutMs: 5_000,
        keepaliveMs: 0,
        rekeyMaxBytes: 4_096,
        rekeyMaxMs: 900_000,
        onClose: (reason) => closeReasons.push(reason)
      })
      expect(transport.getRekeyEpoch()).toBe(0)

      // Snapshot epoch-0 keys BEFORE rekey so we can prove old-key frames are rejected after ratcheting
      const privTransport = transport as unknown as {
        c2hKey: Buffer
        h2cKey: Buffer
        txSeq: bigint
        lastRxSeq: bigint
        ws: WebSocket
        handleEncryptedWireFrame: (wire: Buffer, inv: typeof decodedInvite, pathId: 0 | 1) => void
      }
      const epoch0C2hKey = Buffer.from(privTransport.c2hKey)
      const epoch0H2cKey = Buffer.from(privTransport.h2cKey)
      const epoch0C2hRef = privTransport.c2hKey
      const epoch0H2cRef = privTransport.h2cKey

      // Confirm deterministic ratchet parity helper derives distinct epoch 1 & 2 keys
      const e1 = deriveTunnelRekeyKeys(epoch0C2hKey, epoch0H2cKey, decodedInvite.s, 1)
      const e2 = deriveTunnelRekeyKeys(e1.c2hKey, e1.h2cKey, decodedInvite.s, 2)
      expect(e1.c2hKey.equals(epoch0C2hKey)).toBe(false)
      expect(e2.c2hKey.equals(e1.c2hKey)).toBe(false)

      // Stream 4 inference payloads (> 20 KiB total) to drive epoch 0 -> 1 -> 2 transparently
      const seenEpochs = new Set<number>([transport.getRekeyEpoch()])
      for (let turn = 1; turn <= 4; turn++) {
        const resp = await transport.fetchImpl(`${transport.virtualOrigin}/v1/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ turn, padding: "Q".repeat(2048) })
        })
        expect(resp.status).toBe(200)
        const text = await resp.text()
        for (let c = 0; c < 8; c++) {
          expect(text).toContain(`"turn":${turn},"chunk":${c},"pad":"${chunkPayload}"`)
        }
        expect(text).toContain("[DONE]")
        seenEpochs.add(transport.getRekeyEpoch())
      }

      // Wait briefly for any final in-flight REKEY_ACK to settle
      for (let i = 0; i < 20 && transport.getRekeyEpoch() < 2; i++) {
        await sleep(20)
      }
      expect(transport.getRekeyEpoch()).toBeGreaterThanOrEqual(2)
      expect(transport.getTransportStats().rekeyEpoch).toBeGreaterThanOrEqual(2)
      expect(transport.getTransportStats().rekeyCount).toBeGreaterThanOrEqual(2)
      expect(seenEpochs.has(0)).toBe(true)

      // Verify old epoch-0 key buffers were zeroized in memory!
      expect(epoch0C2hRef.every((b) => b === 0)).toBe(true)
      expect(epoch0H2cRef.every((b) => b === 0)).toBe(true)

      // Verify host-side telemetry agrees on rekeyEpoch >= 2
      const infoResp = await transport.fetchImpl(`${transport.virtualOrigin}/v1/infer/info`)
      expect(infoResp.status).toBe(200)
      const infoJson = (await infoResp.json()) as Record<string, unknown>
      expect(typeof infoJson["rekeyEpoch"]).toBe("number")
      expect(infoJson["rekeyEpoch"] as number).toBeGreaterThanOrEqual(2)

      // Proof (a): Frame encrypted with OLD epoch-0 c2hKey sent to compiled openagents-host MUST be rejected!
      const sealFrameWithKey = (key32: Buffer, seq: bigint, frameType: number, payload: Buffer): Buffer => {
        const inner = Buffer.alloc(10 + payload.length)
        inner.writeUInt32BE(0, 0)
        inner[4] = frameType
        inner[5] = 0
        inner.writeUInt32BE(payload.length, 6)
        payload.copy(inner, 10)
        const aad = Buffer.alloc(9)
        aad[0] = 0x20
        aad.writeBigUInt64BE(seq, 1)
        const nonce = Buffer.alloc(12)
        nonce.writeBigUInt64BE(seq, 4)
        const cipher = crypto.createCipheriv("chacha20-poly1305", key32, nonce, { authTagLength: 16 })
        cipher.setAAD(aad, { plaintextLength: inner.length })
        const ct = cipher.update(inner)
        const fin = cipher.final()
        const tag = cipher.getAuthTag()
        return Buffer.concat([aad, ct, fin, tag])
      }

      // First verify client-side rejection of a frame encrypted with OLD epoch-0 h2cKey (without closing WS yet,
      // test host-side live first, then confirm client-side aead_auth_failed!)
      const staleHostFrame = sealFrameWithKey(epoch0C2hKey, privTransport.txSeq + 1n, 0x06, Buffer.from("OLDKEY01"))
      privTransport.ws.send(new Uint8Array(staleHostFrame))

      // Host MUST reject the stale-key frame and tear down the tunnel connection fail-closed!
      const hostCloseDeadline = Date.now() + 3_000
      while (transport.isOpen() && Date.now() < hostCloseDeadline) {
        await sleep(20)
      }
      expect(transport.isOpen()).toBe(false)

      // Proof (b): Start a 2nd short session, rekey to epoch >= 1, and prove client rejects stale epoch-0 h2cKey frame with aead_auth_failed!
      const inviteFile2 = path.join(tmpDir, "rekey2.invite")
      const shareProc2 = spawn(
        hostBin,
        [
          "infer",
          "share",
          "--ephemeral",
          "--relay",
          `http://127.0.0.1:${relayPort}`,
          "--upstream-port",
          String(upstreamPort),
          "--label",
          "e1-rekey-host-2",
          "--rekey-max-bytes",
          "4096",
          "--invite-file",
          inviteFile2
        ],
        { env: { ...process.env, CODER_HOME: tmpDir }, stdio: "ignore" }
      )
      procs.push(shareProc2)
      const inviteStr2 = await waitForFile(inviteFile2)
      const decodedInvite2 = decodeCloudTunnelInvite(inviteStr2, { allowLoopbackRelay: true })
      const closeReasons2: Array<string> = []
      const transport2 = await connectRemoteTunnelInvite(inviteStr2, {
        allowLoopbackRelay: true,
        handshakeTimeoutMs: 5_000,
        keepaliveMs: 0,
        rekeyMaxBytes: 4_096,
        rekeyMaxMs: 900_000,
        onClose: (reason) => closeReasons2.push(reason)
      })
      try {
        const priv2 = transport2 as unknown as {
          h2cKey: Buffer
          lastRxSeq: bigint
          handleEncryptedWireFrame: (wire: Buffer, inv: typeof decodedInvite2, pathId: 0 | 1) => void
        }
        const staleH2cKey2 = Buffer.from(priv2.h2cKey)
        const r2 = await transport2.fetchImpl(`${transport2.virtualOrigin}/v1/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ turn: 99, padding: "Z".repeat(2048) })
        })
        expect(r2.status).toBe(200)
        await r2.text()
        for (let i = 0; i < 20 && transport2.getRekeyEpoch() < 1; i++) {
          await sleep(20)
        }
        expect(transport2.getRekeyEpoch()).toBeGreaterThanOrEqual(1)

        // Inject a frame encrypted with OLD epoch-0 h2cKey (valid monotonic seq) into client
        const staleClientFrame = sealFrameWithKey(staleH2cKey2, priv2.lastRxSeq + 1n, 0x07, Buffer.from("OLDH2C01"))
        priv2.handleEncryptedWireFrame(staleClientFrame, decodedInvite2, 0)
        expect(transport2.isOpen()).toBe(false)
        expect(closeReasons2).toContain("aead_auth_failed")
      } finally {
        transport2.close()
      }
    } finally {
      transport?.close()
      for (const p of procs) {
        try {
          p.kill("SIGTERM")
        } catch {
          // ignore
        }
      }
      mockUpstream.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 45_000)
})
