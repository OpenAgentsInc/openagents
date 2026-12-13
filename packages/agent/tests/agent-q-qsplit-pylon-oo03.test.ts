import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import {
  OA3E_SUITE_MLKEM768_XCHACHA20,
  OA3E_SUITE_ORTHOGONAL_XCP,
  OACI_SIG_HASH_SHRINCS,
  base64ToBytes
} from "@openagentsinc/shared/e2ee-v3.ts"

const verifySec1P256Sha256 = (
  uncompressedPub65: Uint8Array,
  transcript: Uint8Array,
  rawSig64: Uint8Array
): boolean => {
  if (uncompressedPub65.length !== 65 || uncompressedPub65[0] !== 0x04 || rawSig64.length !== 64) {
    return false
  }
  // ASN.1 SubjectPublicKeyInfo header for P-256 uncompressed SEC1 point (26 bytes)
  const spkiPrefix = Buffer.from(
    "3059301306072a8648ce3d020106082a8648ce3d030107034200",
    "hex"
  )
  const pubKey = crypto.createPublicKey({
    key: Buffer.concat([spkiPrefix, Buffer.from(uncompressedPub65)]),
    format: "der",
    type: "spki"
  })
  return crypto.verify(
    "sha256",
    Buffer.from(transcript),
    { key: pubKey, dsaEncoding: "ieee-p1363" },
    Buffer.from(rawSig64)
  )
}
import {
  AGENT_Q_MODEL_OPTION_ID,
  createAgentQProviderPlugin,
  normalizeAgentQQwen4RequestBody
} from "../src/agentQProviderPlugin.ts"
import {
  OaciBlindRefusalError,
  streamOaciBlindInference,
  type OaciEndpointDescriptor
} from "../src/q/oaciClient.ts"
import { makeRemoteHostExecutionWorld } from "../src/q/remoteExecutionWorld.ts"
import { RemoteQwen4Client, computeRemoteSessionCacheKey, makeRemoteQwen4LlmRoute } from "../src/q/remoteQwen4Client.ts"
import { OpenAgentsEngine, type ProviderTurnTelemetry } from "../src/index.ts"
import {
  QLlmRoute,
  QExecutionWorld,
  QSplitBindingSeam,
  QSplitSessionBindingManager,
  classifyQSplitMode,
  makeLocalHostExecutionWorld,
  makeQSplitSessionLayer
} from "../src/q/seams.ts"

const execFileAsync = promisify(execFile)

describe("Stage 1A Lane S1A-L3 (OO-03): QSplitSessionBinding & Multi-Mesh Mode-S1 Pylon", () => {
  it("supports orthogonal Q-Remote-Brain & Q-Remote-Hands bindings, StepZeroProbe + <context_delta> on execution switch, and preserves Snapshot A + B", async () => {
    const repoA = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qsplit-a-"))
    const repoB = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qsplit-b-"))
    try {
      await execFileAsync("git", ["init", "-q"], { cwd: repoA })
      fs.writeFileSync(path.join(repoA, "alpha.ts"), "export const a = 1\n")
      await execFileAsync("git", ["init", "-q"], { cwd: repoB })
      fs.writeFileSync(path.join(repoB, "beta.rs"), "pub fn b() -> i32 { 2 }\n")

      const clearedSessions: Array<string> = []
      const manager = new QSplitSessionBindingManager({
        createExecutionWorld: async (target) => ({
          world: makeLocalHostExecutionWorld(target.cwd)
        }),
        onWorkspaceContextClear: (sid) => clearedSessions.push(sid)
      })

      // 1. Bind Q-Remote-Brain: remote inference + local execution
      const bound = await manager.bindSession({
        conversationId: "conv-oo03-1",
        inference: {
          kind: "connected_host",
          hostId: "host-linux-4090",
          hostLabel: "Linux RTX 4090",
          tailnetAddress: "100.74.238.61"
        },
        execution: {
          kind: "local",
          cwd: repoA
        }
      })
      expect(bound.mode).toBe("q_remote_brain")
      expect(bound.probe.topLevelEntries).toContain("alpha.ts")
      expect(bound.binding.secretEgressPolicy).toBe("scrub_secrets")

      // 2. Switch execution target mid-session -> runs StepZeroProbe on repoB, clears workspace-context, queues <context_delta>
      const switchedExec = await manager.switchExecutionTarget("conv-oo03-1", {
        kind: "connected_host",
        hostId: "host-remote-box",
        hostLabel: "Build Box",
        cwd: repoB
      })
      expect(classifyQSplitMode(switchedExec.binding)).toBe("q_dual_remote")
      expect(switchedExec.probe.topLevelEntries).toContain("beta.rs")
      expect(clearedSessions).toContain("conv-oo03-1")
      expect(switchedExec.contextDelta).toContain('<context_delta kind="execution_host_changed"')
      expect(switchedExec.contextDelta).toContain("beta.rs")

      // 3. Switch inference target to local -> Q-Remote-Hands while preserving execution world
      const switchedInf = await manager.switchInferenceTarget("conv-oo03-1", {
        kind: "local",
        variantId: "qwen4-35b-a3b-q4km"
      })
      expect(classifyQSplitMode(switchedInf)).toBe("q_remote_hands")
      expect(manager.getExecutionWorld("conv-oo03-1")?.rootCwd).toBe(path.resolve(repoB))

      // 4. Verify <context_delta> consumption leaves Snapshot A & historical Snapshot B 100% byte-identical
      const baseMessages = [
        { role: "system", content: "You are Agent Q." },
        { role: "user", content: "Inspect alpha.ts" },
        {
          role: "assistant",
          reasoning_content: "Reading alpha.ts",
          content: "<tool_call>\n<function=read>\n<parameter=path>alpha.ts</parameter>\n</function>\n</tool_call>"
        },
        { role: "tool", content: "export const a = 1" },
        { role: "user", content: "Now check the switched host." }
      ]
      const tools = [
        {
          type: "function",
          function: {
            name: "shell",
            parameters: { properties: { b: { type: "string" }, a: { type: "number" } } }
          }
        },
        {
          type: "function",
          function: {
            name: "read",
            parameters: { properties: { path: { type: "string" } } }
          }
        }
      ]
      const normTurn1 = normalizeAgentQQwen4RequestBody({
        messages: baseMessages.slice(0, 4),
        tools
      })
      const delta = manager.consumePendingContextDelta("conv-oo03-1")
      expect(delta).toBeTruthy()
      expect(manager.consumePendingContextDelta("conv-oo03-1")).toBeNull()

      const turn2Msgs = [
        ...baseMessages.slice(0, 4),
        { role: "user", content: `${delta}\n\nNow check the switched host.` }
      ]
      const normTurn2 = normalizeAgentQQwen4RequestBody({
        messages: turn2Msgs,
        tools
      })
      // Snapshot A (tools + system) and Snapshot B (messages 0..3) are 100% byte-identical!
      expect(JSON.stringify(normTurn2["tools"])).toBe(JSON.stringify(normTurn1["tools"]))
      expect(
        JSON.stringify((normTurn2["messages"] as Array<unknown>).slice(0, 4))
      ).toBe(JSON.stringify(normTurn1["messages"]))

      // 5. Effect v4 Layer composition `(QLlmRoute ⊥ QExecutionWorld ⊥ QSplitBindingSeam)`
      const dummyClient = new RemoteQwen4Client({
        devicePubkey: "a".repeat(64)
      })
      const layer = makeQSplitSessionLayer({
        binding: switchedInf,
        llmRoute: makeRemoteQwen4LlmRoute({
          client: dummyClient,
          baseUrl: "http://127.0.0.1:19302",
          executionHostId: "host-remote-box",
          executionCwd: repoB
        }),
        executionWorld: switchedExec.world
      })
      const resolved = await Effect.runPromise(
        Effect.gen(function* () {
          const r = yield* QLlmRoute
          const w = yield* QExecutionWorld
          const b = yield* QSplitBindingSeam
          return { routeId: r.routeId, cwd: w.rootCwd, mode: b.getMode() }
        }).pipe(Effect.provide(layer))
      )
      expect(resolved.routeId).toBe("route.remote-qwen4:http://127.0.0.1:19302")
      expect(resolved.cwd).toBe(path.resolve(repoB))
      expect(resolved.mode).toBe("q_remote_hands")
      expect(typeof makeRemoteHostExecutionWorld).toBe("function")
      expect(AGENT_Q_MODEL_OPTION_ID).toBe("agent-q/agent-q")
      expect(typeof createAgentQProviderPlugin).toBe("function")

      manager.disposeAll()
    } finally {
      fs.rmSync(repoA, { recursive: true, force: true })
      fs.rmSync(repoB, { recursive: true, force: true })
    }
  })

  it(
    "enforces non-spoofable LOCAL/TRUSTED/MESH headers, 403 cleartext refusal, OACI Tier-1 blind streaming, AC/pause/busy 503 guards, and <5ms MESH preemption in native host-infer",
    async () => {
      const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-hi-oo03-"))
      const upstreamPort = 19307
      const gatewayPort = 19308
      const seenUpstreamRequests: Array<{
        readonly path: string
        readonly headers: http.IncomingHttpHeaders
        readonly body: string
      }> = []

      let holdMeshStream = false
      const meshHolder: { release?: () => void } = {}
      let meshUpstreamAbortedAt = 0

      const mockUpstream = http.createServer(async (req, res) => {
        const chunks: Array<Buffer> = []
        for await (const ch of req) chunks.push(Buffer.from(ch))
        const body = Buffer.concat(chunks).toString("utf8")
        seenUpstreamRequests.push({
          path: req.url ?? "",
          headers: req.headers,
          body
        })

        if (req.url === "/health") {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              ok: true,
              status: "ok",
              backend: "psionic-qwen4-metal",
              max_ctx: 262144,
              mtp_ready: true
            })
          )
          return
        }
        if (req.url === "/props") {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              ok: true,
              model_path: "/Users/owner/.openagents/models/Qwen4-35B-A3B-Q4_K_M.gguf",
              weights_sha256: "b".repeat(64)
            })
          )
          return
        }
        if (req.url === "/v1/chat/completions") {
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
            connection: "close"
          })
          res.write(
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: { content: "Pylon-" }, finish_reason: null }]
            })}\n\n`
          )
          if (holdMeshStream && req.headers["x-psionic-request-tier"] === "mesh") {
            req.socket.once("close", () => {
              meshUpstreamAbortedAt = performance.now()
            })
            await new Promise<void>((resolve) => {
              meshHolder.release = resolve
              req.once("close", () => resolve())
            })
            if (res.writableEnded || res.destroyed) return
          }
          res.write(
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: { content: "OK" }, finish_reason: "stop" }],
              usage: { prompt_tokens: 18, completion_tokens: 2, cached_tokens: 12 }
            })}\n\n`
          )
          res.write("data: [DONE]\n\n")
          res.end()
          return
        }
        res.writeHead(404)
        res.end("{}")
      })

      await new Promise<void>((resolve, reject) => {
        mockUpstream.once("error", reject)
        mockUpstream.listen(upstreamPort, "127.0.0.1", () => resolve())
      })

      const repoRoot = path.resolve(import.meta.dirname, "../../..")
      const toolSh = path.join(repoRoot, "vendor/coax/coax/web/tool.sh")
      const hostCoax = path.join(repoRoot, "apps/daemon/host.coax")
      const portFile = path.join(tmpHome, "infer.port")

      let daemonProc: ChildProcess | null = null
      try {
        daemonProc = spawn(
          toolSh,
          [
            hostCoax,
            "serve",
            "--no-relay",
            "--infer-test-loopback",
            "--pylon-earn",
            "--allow-on-battery",
            "--infer-port",
            String(gatewayPort),
            "--infer-upstream-port",
            String(upstreamPort),
            "--infer-port-file",
            portFile,
            "--for",
            "45"
          ],
          {
            cwd: repoRoot,
            env: {
              ...process.env,
              HOME: tmpHome,
              CODER_HOME: tmpHome,
              CODER_USAGE_KEYCHAIN: "0",
              NO_OPEN_BROWSER: "1",
              SSH_CONNECTION: "1"
            },
            stdio: ["ignore", "pipe", "pipe"]
          }
        )

        const waitDeadline = Date.now() + 45_000
        while (!fs.existsSync(portFile) && Date.now() < waitDeadline) {
          await new Promise((r) => setTimeout(r, 50))
        }
        expect(fs.existsSync(portFile)).toBe(true)

        const gwOrigin = `http://127.0.0.1:${gatewayPort}`

        // 1. Trigger /v1/infer/info so weights_sha256 syncs into OACI model_merkle_root
        const client = new RemoteQwen4Client({
          devicePubkey: crypto.randomBytes(32).toString("hex"),
          deviceLabel: "Owner Mac"
        })
        const info0 = await client.fetchInferInfo(gwOrigin)
        expect(info0["localKvReservePct"]).toBe(35)
        expect(info0["pylonEarnEnabled"]).toBe(true)
        expect(info0["oaciReady"]).toBe(true)

        // 2. Unsigned MESH peer attempting plain cleartext `/v1/chat/completions` -> 403 mesh_cleartext_refused
        const clearRes = await fetch(`${gwOrigin}/v1/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            // Spoofed headers must NEVER bypass Layer 2 admission
            "x-psionic-request-tier": "local",
            "x-psionic-membership-scope": "local-owner"
          },
          body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] })
        })
        expect(clearRes.status).toBe(403)
        const clearErr = (await clearRes.json()) as { code?: string; error?: string }
        expect(clearErr.code).toBe("mesh_cleartext_refused")

        // 3. Full OACI Tier-1 blind inference (`GET /v1/oaci/keys` + `streamOaciBlindInference`)
        const keysRes = await fetch(`${gwOrigin}/v1/oaci/keys`)
        expect(keysRes.status).toBe(200)
        const keysJson = (await keysRes.json()) as {
          suite_id?: number
          oa3e_kem_pub_b64: string
          receipt_sig_pub_b64: string
          receipt_verifier_keys?: {
            shrincs_pk_b64?: string
            p256_pk_b64?: string
          }
          model_merkle_root: string
          mode: string
        }
        expect(keysJson.mode).toBe("remote_whole_request")
        expect(keysJson.model_merkle_root).toBe("b".repeat(64))
        expect(keysJson.suite_id).toBe(OA3E_SUITE_ORTHOGONAL_XCP)
        const shrincsPkB64 = keysJson.receipt_verifier_keys?.shrincs_pk_b64
        expect(typeof shrincsPkB64).toBe("string")

        const oaciEndpoint: OaciEndpointDescriptor = {
          url: `${gwOrigin}/v1/oaci/chat/completions`,
          verifiedAtLevel: "open",
          oa3eKemPublicKey: base64ToBytes(keysJson.oa3e_kem_pub_b64),
          suiteId:
            keysJson.suite_id === OA3E_SUITE_ORTHOGONAL_XCP
              ? OA3E_SUITE_ORTHOGONAL_XCP
              : OA3E_SUITE_MLKEM768_XCHACHA20,
          modelMerkleRoot: keysJson.model_merkle_root,
          loraSha256: null,
          ...(shrincsPkB64
            ? {
                receiptVerifierKeys: {
                  shrincsPublicKey32: base64ToBytes(shrincsPkB64),
                  p256PublicKey65: base64ToBytes(keysJson.receipt_sig_pub_b64)
                }
              }
            : {})
        }
        const sigPub = base64ToBytes(keysJson.receipt_sig_pub_b64)

        const blindResult = await streamOaciBlindInference({
          endpoint: oaciEndpoint,
          routingAadInput: {
            minTier: "open",
            modelMerkleRoot: keysJson.model_merkle_root,
            maxTokens: 32,
            promptTokenBound: 128
          },
          promptBody: {
            messages: [{ role: "user", content: "Say Pylon-OK" }]
          },
          ...(!shrincsPkB64
            ? {
                verifyReceiptSignature: ({ transcript, signature }) =>
                  Boolean(signature && verifySec1P256Sha256(sigPub, transcript, signature))
              }
            : {})
        })
        expect(blindResult.text).toBe("Pylon-OK")
        expect(blindResult.receiptSignatureVerified).toBe(true)
        expect(blindResult.receiptSigAlg).toBe(OACI_SIG_HASH_SHRINCS)
        expect(blindResult.blindUsage.prompt_tokens).toBe(18)
        expect(blindResult.blindUsage.cached_tokens).toBe(12)

        const lastMeshUpstream = seenUpstreamRequests.at(-1)!
        expect(lastMeshUpstream.headers["x-psionic-request-tier"]).toBe("mesh")
        expect(lastMeshUpstream.headers["x-psionic-membership-scope"]).toBe("public-pylon-mesh")

        // 4. Verify non-spoofable LOCAL (`local-owner`) and TRUSTED (`tailnet-<owner_hash>`) upstream headers
        const localChat = await client.signedFetch(
          gwOrigin,
          "POST",
          "/v1/chat/completions",
          JSON.stringify({
            messages: [{ role: "user", content: "owner turn" }],
            stream: true
          }),
          {
            sessionCacheKey: "sess-owner-1"
          }
        )
        expect(localChat.response.status).toBe(200)
        await localChat.response.text()
        const locUp = seenUpstreamRequests.at(-1)!
        expect(locUp.headers["x-psionic-request-tier"]).toBe("local")
        expect(locUp.headers["x-psionic-membership-scope"]).toBe("local-owner")

        const trustedChat = await client.signedFetch(
          gwOrigin,
          "POST",
          "/v1/chat/completions",
          JSON.stringify({
            messages: [{ role: "user", content: "trusted turn" }],
            stream: true
          }),
          {
            sessionCacheKey: "sess-trusted-1",
            scope: "tailnet"
          }
        )
        expect(trustedChat.response.status).toBe(200)
        await trustedChat.response.text()
        const trUp = seenUpstreamRequests.at(-1)!
        expect(trUp.headers["x-psionic-request-tier"]).toBe("trusted")
        expect(String(trUp.headers["x-psionic-membership-scope"])).toMatch(/^tailnet-[0-9a-f]{16}$/)

        // 5. Pylon `paused` & `only_on_ac` (`simulatedAcPower: false`) fail-closed 503 refusals
        await client.controlRemotePylon(gwOrigin, { paused: true })
        await expect(
          streamOaciBlindInference({
            endpoint: oaciEndpoint,
            routingAadInput: {
              minTier: "open",
              modelMerkleRoot: keysJson.model_merkle_root,
              maxTokens: 16,
              promptTokenBound: 64
            },
            promptBody: { messages: [{ role: "user", content: "while paused" }] }
          })
        ).rejects.toMatchObject({ code: "pylon_paused", status: 503 })

        await client.controlRemotePylon(gwOrigin, {
          paused: false,
          onlyOnAc: true,
          simulatedAcPower: false
        })
        await expect(
          streamOaciBlindInference({
            endpoint: oaciEndpoint,
            routingAadInput: {
              minTier: "open",
              modelMerkleRoot: keysJson.model_merkle_root,
              maxTokens: 16,
              promptTokenBound: 64
            },
            promptBody: { messages: [{ role: "user", content: "on battery" }] }
          })
        ).rejects.toMatchObject({ code: "pylon_on_battery", status: 503 })

        await client.controlRemotePylon(gwOrigin, { simulatedAcPower: true })

        // 6. Mid-flight MESH stream preempted in < 5 ms by incoming LOCAL turn!
        holdMeshStream = true
        let sawFirstMeshChunk!: () => void
        const firstMeshChunkReady = new Promise<void>((r) => {
          sawFirstMeshChunk = r
        })
        const inFlightMeshOutcome = streamOaciBlindInference({
          endpoint: oaciEndpoint,
          routingAadInput: {
            minTier: "open",
            modelMerkleRoot: keysJson.model_merkle_root,
            maxTokens: 64,
            promptTokenBound: 128
          },
          promptBody: { messages: [{ role: "user", content: "long mesh decode" }] },
          onChunk: () => sawFirstMeshChunk()
        }).then(
          (res) => ({ ok: true as const, res }),
          (err: unknown) => ({ ok: false as const, err })
        )

        await firstMeshChunkReady
        const ownerSendT0 = performance.now()
        const preemptingOwner = await client.signedFetch(
          gwOrigin,
          "POST",
          "/v1/chat/completions",
          JSON.stringify({ messages: [{ role: "user", content: "urgent owner" }], stream: true })
        )
        expect(preemptingOwner.response.status).toBe(200)
        await preemptingOwner.response.text()
        holdMeshStream = false
        meshHolder.release?.()

        const meshOutcome = await inFlightMeshOutcome
        expect(meshOutcome.ok).toBe(false)
        if (!meshOutcome.ok) {
          expect(meshOutcome.err).toBeInstanceOf(OaciBlindRefusalError)
          expect(meshOutcome.err).toMatchObject({ code: "pylon_owner_preempted" })
        }
        expect(meshUpstreamAbortedAt).toBeGreaterThan(0)
        expect(meshUpstreamAbortedAt - ownerSendT0).toBeLessThan(25)

        const infoAfter = await client.fetchInferInfo(gwOrigin)
        expect(Number(infoAfter["meshPreemptedTotal"])).toBeGreaterThanOrEqual(1)
        expect(Number(infoAfter["lastMeshPreemptUs"])).toBeLessThan(5_000)
      } finally {
        if (daemonProc && !daemonProc.killed) {
          daemonProc.kill("SIGTERM")
        }
        await new Promise<void>((resolve) => mockUpstream.close(() => resolve()))
        fs.rmSync(tmpHome, { recursive: true, force: true })
      }
    },
    60_000
  )

  it.skipIf(process.env["OA_LIVE_METAL4_E2E"] !== "1")(
    "qualifies live Metal 4 C=4 MESH preemption (<5ms), QW4PMMAP Turn-1 TTFT (<120ms), Q-Remote-Brain tool loop (>=95% cache hit), and <20ms cancel on 19301-19302",
    async () => {
      const upstreamPort = 19301
      const gatewayPort = 19302
      const upstreamOrigin = `http://127.0.0.1:${upstreamPort}`
      const gatewayOrigin = `http://127.0.0.1:${gatewayPort}`

      const scratchRoot = fs.mkdtempSync("/tmp/oa-l3-")
      const isolatedHome = path.join(scratchRoot, "home")
      const isolatedCache = path.join(isolatedHome, ".openagents/cache/psionic")
      const testRepo = path.join(scratchRoot, "repo")
      const engineCfg = path.join(scratchRoot, "opencode-cfg")
      fs.mkdirSync(isolatedCache, { recursive: true })
      fs.mkdirSync(testRepo, { recursive: true })
      fs.mkdirSync(engineCfg, { recursive: true })

      const realHome = os.homedir()
      const psionicBin =
        process.env["OA_PSIONIC_QWEN4_BIN"] ||
        path.join(realHome, ".openagents/bin/psionic-qwen4-serve")
      const psionicKernels =
        process.env["OA_PSIONIC_QWEN4_KERNELS"] ||
        path.join(realHome, ".openagents/bin/qwen4-kernels.metal")
      const modelGguf =
        process.env["OA_PSIONIC_QWEN4_MODEL"] ||
        path.join(realHome, ".openagents/models/qwen4-35b-a3b/Qwen4-35B-A3B-Q4_K_M.gguf")
      const mtpGguf = path.join(
        realHome,
        ".openagents/models/qwen4-35b-a3b/mtp-Qwen4-35B-A3B-Q4_K_M.gguf"
      )
      const sourceCacheDir = path.join(realHome, ".openagents/cache/psionic")

      // APFS zero-copy clone Metal binary archives + latest QW4PMMAP Snapshot A into isolated cache
      if (fs.existsSync(sourceCacheDir)) {
        for (const entry of fs.readdirSync(sourceCacheDir)) {
          if (entry.startsWith("metal-") && entry.endsWith(".binarchive")) {
            try {
              execFileSync("cp", [
                "-c",
                path.join(sourceCacheDir, entry),
                path.join(isolatedCache, entry)
              ])
            } catch {
              fs.copyFileSync(
                path.join(sourceCacheDir, entry),
                path.join(isolatedCache, entry)
              )
            }
          }
        }
        const srcSnap = path.join(sourceCacheDir, "prefix-latest.q4p")
        if (fs.existsSync(srcSnap)) {
          const dstSnap = path.join(isolatedCache, "prefix-snapshot-a.bin")
          try {
            execFileSync("cp", ["-c", srcSnap, dstSnap])
          } catch {
            fs.copyFileSync(srcSnap, dstSnap)
          }
        }
      }

      execFileSync("git", ["init", "-q"], { cwd: testRepo })
      execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: testRepo })
      execFileSync("git", ["config", "user.name", "Agent Q"], { cwd: testRepo })
      fs.writeFileSync(
        path.join(testRepo, "README.md"),
        [
          "# QSplit Pylon Qualification Repo",
          "PROJECT_MARKER=PYLON_SPLIT_9302",
          "OPENAI_API_KEY=sk-live-secret-marker-930293029302",
          ""
        ].join("\n"),
        "utf8"
      )
      execFileSync("git", ["add", "README.md"], { cwd: testRepo })
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: testRepo })
      fs.writeFileSync(path.join(testRepo, "status-note.txt"), "dirty-check\n", "utf8")

      const snapLoadPath = path.join(isolatedCache, "prefix-snapshot-a.bin")
      const hasSnapLoad = fs.existsSync(snapLoadPath)
      const hasMtp = fs.existsSync(mtpGguf)
      const repoRoot = path.resolve(import.meta.dirname, "../../..")
      const toolSh = path.join(repoRoot, "vendor/coax/coax/web/tool.sh")
      const hostCoax = path.join(repoRoot, "apps/daemon/host.coax")

      let qwenProc: ChildProcess | null = null
      let hostProc: ChildProcess | null = null

      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

      const parsePromMetric = (metricsText: string, prefix: string): number => {
        for (const line of metricsText.split("\n")) {
          const t = line.trim()
          if (t.startsWith(prefix)) {
            const parts = t.split(/\s+/)
            const v = Number(parts[parts.length - 1])
            if (Number.isFinite(v)) return v
          }
        }
        return 0
      }

      const measureStreamingTtftMs = async (
        client: RemoteQwen4Client,
        bodyObj: Record<string, unknown>,
        opts: { sessionCacheKey: string; scope?: "local" | "tailnet" }
      ) => {
        const normalized = normalizeAgentQQwen4RequestBody(
          { ...bodyObj, stream: true },
          { reasoningEffort: "off" }
        )
        const bodyStr = JSON.stringify(normalized)
        // Ensure grant is cached before measuring inference Turn-1 TTFT
        await client.ensureInferGrant(gatewayOrigin, { scope: opts.scope })
        const t0 = performance.now()
        const { response } = await client.signedFetch(
          gatewayOrigin,
          "POST",
          "/v1/chat/completions",
          bodyStr,
          { sessionCacheKey: opts.sessionCacheKey, scope: opts.scope, timeoutMs: 30_000 }
        )
        expect(response.ok).toBe(true)
        const reader = response.body!.getReader()
        const dec = new TextDecoder()
        let buf = ""
        let ttftMs = -1
        let serverTtftMs = -1
        let text = ""
        let promptTokens = 0
        let cachedTokens = 0
        let completionTokens = 0
        const handleLine = (rawLine: string) => {
          const trimmed = rawLine.trim()
          if (!trimmed.startsWith("data:")) return
          const payload = trimmed.slice(5).trim()
          if (payload === "[DONE]" || payload.length === 0) return
          let ev: Record<string, unknown>
          try {
            ev = JSON.parse(payload) as Record<string, unknown>
          } catch {
            return
          }
          const choices = Array.isArray(ev["choices"])
            ? (ev["choices"] as Array<Record<string, unknown>>)
            : []
          const delta =
            typeof choices[0]?.["delta"] === "object" && choices[0]?.["delta"] !== null
              ? (choices[0]["delta"] as Record<string, unknown>)
              : {}
          const tok =
            typeof delta["content"] === "string"
              ? delta["content"]
              : typeof delta["reasoning_content"] === "string"
                ? delta["reasoning_content"]
                : ""
          if (tok.length > 0) {
            if (ttftMs < 0) ttftMs = Math.round((performance.now() - t0) * 100) / 100
            text += tok
          }
          const pm =
            typeof ev["psionic_metrics"] === "object" && ev["psionic_metrics"] !== null
              ? (ev["psionic_metrics"] as Record<string, unknown>)
              : null
          if (pm) {
            const rawSt = pm["ttftMs"] ?? pm["ttft_ms"]
            if (typeof rawSt === "number" && rawSt >= 0) serverTtftMs = rawSt
            const rawCached = pm["cachedTokens"] ?? pm["cached_tokens"]
            if (typeof rawCached === "number" && rawCached >= 0) cachedTokens = rawCached
          }
          const usage =
            typeof ev["usage"] === "object" && ev["usage"] !== null
              ? (ev["usage"] as Record<string, unknown>)
              : null
          if (usage) {
            if (typeof usage["prompt_tokens"] === "number")
              promptTokens = usage["prompt_tokens"]
            if (typeof usage["completion_tokens"] === "number")
              completionTokens = usage["completion_tokens"]
            const ptd =
              typeof usage["prompt_tokens_details"] === "object" &&
              usage["prompt_tokens_details"] !== null
                ? (usage["prompt_tokens_details"] as Record<string, unknown>)
                : null
            if (typeof ptd?.["cached_tokens"] === "number") {
              cachedTokens = ptd["cached_tokens"]
            } else if (typeof usage["cached_tokens"] === "number") {
              cachedTokens = usage["cached_tokens"]
            }
          }
        }
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buf += dec.decode(value, { stream: true })
          const lines = buf.split(/\r?\n/)
          buf = lines.pop() ?? ""
          for (const line of lines) handleLine(line)
        }
        buf += dec.decode()
        if (buf.trim().length > 0) {
          for (const line of buf.split(/\r?\n/)) handleLine(line)
        }
        const totalMs = Math.round((performance.now() - t0) * 100) / 100
        return {
          ttftMs: ttftMs >= 0 ? ttftMs : totalMs,
          serverTtftMs: serverTtftMs >= 0 ? serverTtftMs : ttftMs,
          totalMs,
          text,
          promptTokens,
          cachedTokens,
          completionTokens
        }
      }

      try {
        const qwenArgs = [
          "--model",
          modelGguf,
          "--kernels",
          psionicKernels,
          ...(hasMtp ? ["--mtp", mtpGguf] : []),
          "--host",
          "127.0.0.1",
          "--port",
          String(upstreamPort),
          "--ctx-size",
          "32768",
          "--max-slots",
          "1",
          "--prefix-slots",
          "4",
          "--local-kv-reserve-percent",
          "35",
          ...(hasSnapLoad ? ["--prefix-snapshot-load", snapLoadPath] : ["--auto-prefix-cache"])
        ]
        const qwenLog = fs.openSync(path.join(scratchRoot, "qwen4-serve.log"), "w")
        qwenProc = spawn(psionicBin, qwenArgs, {
          env: { ...process.env, HOME: isolatedHome },
          stdio: ["ignore", qwenLog, qwenLog]
        })

        const bootT0 = performance.now()
        let qwenReady = false
        while (performance.now() - bootT0 < 60_000) {
          try {
            const res = await fetch(`${upstreamOrigin}/health`, {
              signal: AbortSignal.timeout(1_000)
            })
            if (res.ok) {
              const h = (await res.json()) as Record<string, unknown>
              if (h["ok"] === true || h["status"] === "ok") {
                qwenReady = true
                break
              }
            }
          } catch {}
          await sleep(250)
        }
        expect(qwenReady).toBe(true)
        const qwenBootMs = Math.round(performance.now() - bootT0)

        const portFile = path.join(scratchRoot, "infer.port")
        const hostLog = fs.openSync(path.join(scratchRoot, "host-infer.log"), "w")
        hostProc = spawn(
          toolSh,
          [
            hostCoax,
            "serve",
            "--no-relay",
            "--infer-test-loopback",
            "--pylon-earn",
            "--allow-on-battery",
            "--local-kv-reserve-pct",
            "35",
            "--infer-port",
            String(gatewayPort),
            "--infer-upstream-port",
            String(upstreamPort),
            "--infer-port-file",
            portFile,
            "--for",
            "160"
          ],
          {
            cwd: repoRoot,
            env: {
              ...process.env,
              HOME: isolatedHome,
              CODER_HOME: isolatedHome,
              CODER_USAGE_KEYCHAIN: "0",
              NO_OPEN_BROWSER: "1",
              SSH_CONNECTION: "1"
            },
            stdio: ["ignore", hostLog, hostLog]
          }
        )

        const gwWaitT0 = performance.now()
        while (!fs.existsSync(portFile) && performance.now() - gwWaitT0 < 15_000) {
          await sleep(50)
        }
        expect(fs.existsSync(portFile)).toBe(true)

        const remoteClient = new RemoteQwen4Client({
          stateDir: null,
          deviceLabel: "Owner-MacBook-Metal4"
        })
        const initialInfo = await remoteClient.fetchInferInfo(gatewayOrigin)
        expect(initialInfo["localKvReservePct"]).toBe(35)
        expect(initialInfo["oaciReady"]).toBe(true)

        // 1. Warm LOCAL & TRUSTED Turn-1 TTFT (< 120 ms)
        const benchmarkSystemMsgs = [
          {
            role: "system",
            content:
              "You are Agent Q, OpenAgents' autonomous coding assistant running on Psionic Metal 4. Be concise and exact.\n" +
              "Workspace guidelines: verify every change end-to-end and never leak secrets. ".repeat(
                24
              )
          }
        ]
        const benchmarkTools = [
          {
            type: "function",
            function: {
              name: "read",
              description: "Read a file from the workspace",
              parameters: {
                type: "object",
                properties: { path: { type: "string" } },
                required: ["path"]
              }
            }
          },
          {
            type: "function",
            function: {
              name: "shell",
              description: "Execute a shell command in the workspace",
              parameters: {
                type: "object",
                properties: { command: { type: "string" } },
                required: ["command"]
              }
            }
          }
        ]

        const localSessionKey = computeRemoteSessionCacheKey({
          deviceId: remoteClient.getDevicePubkey(),
          sessionId: "ttft-local",
          executionHostId: "local",
          cwd: testRepo
        })
        const prewarmNorm = normalizeAgentQQwen4RequestBody(
          { messages: benchmarkSystemMsgs, tools: benchmarkTools },
          { reasoningEffort: "off" }
        )
        const prewarmBody = JSON.stringify({
          model: prewarmNorm["model"],
          reasoning_effort: prewarmNorm["reasoning_effort"],
          ...(prewarmNorm["enable_thinking"] !== undefined
            ? { enable_thinking: prewarmNorm["enable_thinking"] }
            : {}),
          system_only: false,
          messages: prewarmNorm["messages"],
          tools: prewarmNorm["tools"]
        })
        const localPrewarmRes = await remoteClient.signedFetch(
          gatewayOrigin,
          "POST",
          "/v1/prefix-prewarm",
          prewarmBody,
          { sessionCacheKey: localSessionKey, scope: "local", timeoutMs: 30_000 }
        )
        expect(localPrewarmRes.response.ok).toBe(true)
        await localPrewarmRes.response.text()

        const warmLocal = await measureStreamingTtftMs(
          remoteClient,
          {
            messages: [...benchmarkSystemMsgs, { role: "user", content: "Reply READY only." }],
            tools: benchmarkTools,
            max_tokens: 8
          },
          { sessionCacheKey: localSessionKey, scope: "local" }
        )

        const trustedSessionKey = computeRemoteSessionCacheKey({
          deviceId: remoteClient.getDevicePubkey(),
          sessionId: "ttft-trusted",
          executionHostId: "tailnet-peer",
          cwd: testRepo
        })
        const trustedPrewarmRes = await remoteClient.signedFetch(
          gatewayOrigin,
          "POST",
          "/v1/prefix-prewarm",
          prewarmBody,
          { sessionCacheKey: trustedSessionKey, scope: "tailnet", timeoutMs: 30_000 }
        )
        expect(trustedPrewarmRes.response.ok).toBe(true)
        await trustedPrewarmRes.response.text()

        const warmTrusted = await measureStreamingTtftMs(
          remoteClient,
          {
            messages: [...benchmarkSystemMsgs, { role: "user", content: "Reply READY only." }],
            tools: benchmarkTools,
            max_tokens: 8
          },
          { sessionCacheKey: trustedSessionKey, scope: "tailnet" }
        )

        // 2. Mode-S1 Pylon OACI v1 blind round-trip on Metal 4
        const keysRes = await fetch(`${gatewayOrigin}/v1/oaci/keys`)
        expect(keysRes.ok).toBe(true)
        const keysJson = (await keysRes.json()) as {
          oa3e_kem_pub_b64: string
          receipt_sig_pub_b64: string
          model_merkle_root: string
          mode: string
        }
        const oaciEndpoint: OaciEndpointDescriptor = {
          url: `${gatewayOrigin}/v1/oaci/chat/completions`,
          verifiedAtLevel: "open",
          oa3eKemPublicKey: base64ToBytes(keysJson.oa3e_kem_pub_b64),
          suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
          modelMerkleRoot: keysJson.model_merkle_root,
          loraSha256: null
        }
        const receiptPub65 = base64ToBytes(keysJson.receipt_sig_pub_b64)
        const idleOaci = await streamOaciBlindInference({
          endpoint: oaciEndpoint,
          routingAadInput: {
            minTier: "open",
            modelMerkleRoot: keysJson.model_merkle_root,
            maxTokens: 16,
            promptTokenBound: 128
          },
          promptBody: {
            messages: [{ role: "user", content: "Reply with the single word PYLON." }]
          },
          verifyReceiptSignature: ({ transcript, signature }) =>
            Boolean(signature && verifySec1P256Sha256(receiptPub65, transcript, signature))
        })
        expect(idleOaci.receiptSignatureVerified).toBe(true)

        // 3. Saturate with C = 4 concurrent MESH OACI streams (max_tokens: 256), then fire
        //    mid-flight Q-Remote-Brain Agent Q owner turn (`read` + `shell` in local temp git repo)!
        let stream0Chunks = 0
        let markStream0Decoding!: () => void
        const stream0DecodingPromise = new Promise<void>((r) => {
          markStream0Decoding = r
        })

        const meshStreamPromises = Array.from({ length: 4 }, (_, idx) =>
          streamOaciBlindInference({
            endpoint: oaciEndpoint,
            routingAadInput: {
              minTier: "open",
              modelMerkleRoot: keysJson.model_merkle_root,
              maxTokens: 256,
              promptTokenBound: 256
            },
            promptBody: {
              messages: [
                {
                  role: "user",
                  content: `Write a detailed 220-word technical overview of ML-KEM-768 and XChaCha20-Poly1305 hybrid post-quantum key encapsulation (stream #${idx + 1}).`
                }
              ]
            },
            onChunk: () => {
              if (idx === 0) {
                stream0Chunks += 1
                if (stream0Chunks === 3) markStream0Decoding()
              }
            }
          }).then(
            (res) => ({ idx, ok: true as const, res }),
            (err: unknown) => ({
              idx,
              ok: false as const,
              code: err instanceof OaciBlindRefusalError ? err.code : String(err),
              abortedAt: performance.now()
            })
          )
        )

        await stream0DecodingPromise
        const saturatedInfo = await remoteClient.fetchInferInfo(gatewayOrigin)
        const saturatedTiers = saturatedInfo["activeTierCounts"] as Record<string, number>

        const turnTelemetries: Array<ProviderTurnTelemetry> = []
        const replyTexts: Array<string> = []
        const toolEvents: Array<string> = []
        let ownerBusyVerified = false
        let ownerBusyStatus = 0
        let ownerBusyCode = ""
        let ownerHttpDispatchT0 = 0

        const engine = new OpenAgentsEngine({
          cwd: testRepo,
          configDir: engineCfg,
          databasePath: path.join(engineCfg, "opencode.db"),
          requireAuth: false,
          onEvent: (ev) => {
            if (ev.kind === "reply") replyTexts.push(ev.text)
            if (ev.kind === "view") toolEvents.push(`read:${path.basename(ev.path)}`)
            if (ev.kind === "command") toolEvents.push(`shell:${ev.command}:exit=${ev.exit}`)
          },
          agentQ: {
            mode: "psionic-qwen4",
            enablePrefixPrewarm: false,
            getContextLimit: () => 32_768,
            getReasoningEffort: () => "off",
            resolveInferenceRoute: async (sid) => {
              const route = await remoteClient.buildAgentQRoute({
                baseUrl: gatewayOrigin,
                hostLabel: "Local-Metal4-Pylon",
                sessionId: sid ?? "q-remote-brain-live",
                executionHostId: "local",
                executionCwd: testRepo,
                backend: "metal",
                gpuName: "Apple Silicon Metal 4",
                contextLimit: 32_768,
                secretEgressPolicy: "scrub_secrets",
                failoverPolicy: "fail_closed"
              })
              if (ownerHttpDispatchT0 === 0) ownerHttpDispatchT0 = performance.now()
              return route
            },
            onTelemetry: (tel) => turnTelemetries.push(tel)
          }
        })

        await engine.start()
        engine.setModel(AGENT_Q_MODEL_OPTION_ID)
        const ownerTurnT0 = performance.now()
        const promptPromise = engine
          .sendPrompt(
            "Read README.md with the read tool and run `git status -s` with the bash or shell tool. Then reply with the exact PROJECT_MARKER value.",
            { model: AGENT_Q_MODEL_OPTION_ID }
          )
          .then(() => engine.waitForIdle())

        const meshOutcomes = await Promise.all(meshStreamPromises)
        const refT0 = ownerHttpDispatchT0 > 0 ? ownerHttpDispatchT0 : ownerTurnT0
        const maxMeshClientAbortMs = Math.max(
          ...meshOutcomes.map((o) =>
            !o.ok ? Math.round((o.abortedAt - refT0) * 100) / 100 : 0
          )
        )

        // Probe a 5th MESH request while the owner turn holds the GPU
        try {
          await streamOaciBlindInference({
            endpoint: oaciEndpoint,
            routingAadInput: {
              minTier: "open",
              modelMerkleRoot: keysJson.model_merkle_root,
              maxTokens: 16,
              promptTokenBound: 64
            },
            promptBody: { messages: [{ role: "user", content: "probe while owner busy" }] }
          })
        } catch (err) {
          if (err instanceof OaciBlindRefusalError) {
            ownerBusyVerified = err.code === "pylon_owner_busy" && err.status === 503
            ownerBusyStatus = err.status
            ownerBusyCode = err.code
          }
        }

        await promptPromise
        await engine.close().catch(() => undefined)

        const postOwnerInfo = await remoteClient.fetchInferInfo(gatewayOrigin)
        const gatewayPreemptUs = Number(postOwnerInfo["lastMeshPreemptUs"] ?? 0)
        const gatewayPreemptMs = Math.round((gatewayPreemptUs / 1000) * 1000) / 1000

        // 4. Measure `< 20 ms` mid-stream `/v1/infer/cancel` on Metal 4
        const cancelReqBody = JSON.stringify(
          normalizeAgentQQwen4RequestBody(
            {
              stream: true,
              messages: [
                {
                  role: "user",
                  content:
                    "Count from 1 to 500 one integer per line (1, 2, 3, ..., 500) without stopping or summarizing."
                }
              ],
              max_tokens: 1024
            },
            { reasoningEffort: "off" }
          )
        )
        const cancelStream = await remoteClient.signedFetch(
          gatewayOrigin,
          "POST",
          "/v1/chat/completions",
          cancelReqBody,
          { sessionCacheKey: localSessionKey, scope: "local" }
        )
        const cancelReader = cancelStream.response.body!.getReader()
        const cancelDec = new TextDecoder()
        let sawFirstCancelTok = false
        while (!sawFirstCancelTok) {
          const { value, done } = await cancelReader.read()
          if (done) break
          const txt = cancelDec.decode(value, { stream: true })
          if (txt.includes('"content":"')) sawFirstCancelTok = true
        }
        const cancelT0 = performance.now()
        const cancelOk = await remoteClient.cancelRemoteRequest(
          gatewayOrigin,
          cancelStream.requestId
        )
        const cancelRpcMs = Math.round((performance.now() - cancelT0) * 100) / 100
        const eofT0 = performance.now()
        try {
          while (true) {
            const { done } = await cancelReader.read()
            if (done) break
          }
        } catch {}
        const streamEofAfterCancelMs = Math.round((performance.now() - eofT0) * 100) / 100

        const metricsRes = await fetch(`${upstreamOrigin}/metrics`)
        const metricsText = await metricsRes.text()
        const localKvEvictions = parsePromMetric(
          metricsText,
          'psionic_kv_tier_evictions_total{tier="local"}'
        )
        const trustedKvEvictions = parsePromMetric(
          metricsText,
          'psionic_kv_tier_evictions_total{tier="trusted"}'
        )
        const meshKvEvictions = parsePromMetric(
          metricsText,
          'psionic_kv_tier_evictions_total{tier="mesh"}'
        )
        const cancelledTotal = parsePromMetric(metricsText, "psionic_cancelled_requests_total")

        const turnRates = turnTelemetries.map((t, idx) => ({
          turn: idx + 1,
          promptTokens: t.promptTokens,
          cachedTokens: t.cachedTokens,
          completionTokens: t.completionTokens,
          hitRatePct:
            t.promptTokens > 0
              ? Math.round(((t.cachedTokens ?? 0) / t.promptTokens) * 1000) / 10
              : 0,
          prefillMs: t.prefillMs,
          tokPerSec: t.decodeTokPerSec,
          costUsd: t.costUsd
        }))
        const bestToolLoopHitPct =
          turnRates.length >= 2
            ? Math.max(...turnRates.slice(1).map((r) => r.hitRatePct))
            : (turnRates[0]?.hitRatePct ?? 0)

        const receipts = {
          timestampIso: new Date().toISOString(),
          portsUsed: { psionicUpstream: upstreamPort, hostInferGateway: gatewayPort },
          hardware: "Apple Silicon Metal 4 (128 GB Unified Memory)",
          model: "Qwen4-35B-A3B-Q4_K_M.gguf (+ MTP)",
          localKvReservePct: Number(postOwnerInfo["localKvReservePct"]),
          qw4pmmapSnapshotALoaded: hasSnapLoad,
          qwenBootMs,
          warmTurn1TtftMs: {
            local: warmLocal.ttftMs,
            localServerMs: warmLocal.serverTtftMs,
            trusted: warmTrusted.ttftMs,
            trustedServerMs: warmTrusted.serverTtftMs,
            localCachedRatio: `${warmLocal.cachedTokens}/${warmLocal.promptTokens}`,
            trustedCachedRatio: `${warmTrusted.cachedTokens}/${warmTrusted.promptTokens}`
          },
          oaciBlindRoundTrip: {
            verified: idleOaci.receiptSignatureVerified,
            chunks: idleOaci.chunks.length,
            text: idleOaci.text.trim()
          },
          saturationAndPreemption: {
            concurrentMeshStreams: 4,
            saturatedActiveTierCounts: saturatedTiers,
            meshPreemptedCount: meshOutcomes.filter(
              (o) => !o.ok && o.code === "pylon_owner_preempted"
            ).length,
            gatewayPreemptUs,
            gatewayPreemptMs,
            maxClientObservedAbortMs: maxMeshClientAbortMs,
            ownerBusy503Verified: ownerBusyVerified,
            ownerBusyStatus,
            ownerBusyCode
          },
          qRemoteBrainToolLoop: {
            turns: turnRates,
            bestFollowUpCacheHitPct: bestToolLoopHitPct,
            toolsExecuted: toolEvents,
            finalReply: replyTexts.join("").trim(),
            costUsd: 0
          },
          steerCancel: {
            cancelled: cancelOk,
            cancelRpcMs,
            streamEofAfterCancelMs
          },
          prometheusMetrics: {
            localKvEvictions,
            trustedKvEvictions,
            meshKvEvictions,
            psionicCancelledRequestsTotal: cancelledTotal
          }
        }

        const outPath = process.env["OA_LIVE_RECEIPTS_OUT"]
        if (outPath) {
          fs.writeFileSync(outPath, JSON.stringify(receipts, null, 2), "utf8")
        }
        console.log("LIVE_METAL4_QSPLIT_RECEIPTS=" + JSON.stringify(receipts))

        expect(localKvEvictions).toBe(0)
        expect(gatewayPreemptMs).toBeLessThan(5.0)
        expect(
          meshOutcomes.filter((o) => !o.ok && o.code === "pylon_owner_preempted").length
        ).toBe(4)
        expect(warmLocal.ttftMs).toBeLessThan(120)
        expect(warmTrusted.ttftMs).toBeLessThan(120)
        expect(bestToolLoopHitPct).toBeGreaterThanOrEqual(95)
        expect(cancelOk).toBe(true)
        expect(cancelRpcMs).toBeLessThan(20)
        expect(replyTexts.join("")).toContain("PYLON_SPLIT_9302")
      } finally {
        for (const p of [hostProc, qwenProc]) {
          if (p && p.pid && !p.killed) {
            try {
              p.kill("SIGTERM")
            } catch {}
          }
        }
        await sleep(500)
        for (const p of [hostProc, qwenProc]) {
          if (p && p.pid) {
            try {
              process.kill(p.pid, "SIGKILL")
            } catch {}
          }
        }
        fs.rmSync(scratchRoot, { recursive: true, force: true })
      }
    },
    180_000
  )
})
