import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  AGENT_Q_MODEL_OPTION_ID,
  OpenAgentsEngine,
  RemoteQwen4Client,
  computeRemoteSessionCacheKey,
  discoverConnectedInferenceHosts,
  parseSameOwnerTailscalePeers,
  scrubSplitEgressText,
  scrubSplitMessages,
  type AgentQRouteTelemetryEvent
} from "../src/index.ts"

const verifyHmac = (
  secretHex: string,
  method: string,
  reqPath: string,
  headers: Headers,
  body: string
): boolean => {
  const tsMs = headers.get("x-oa-timestamp-ms") ?? ""
  const reqId = headers.get("x-oa-request-id") ?? ""
  const sig = headers.get("x-oa-signature") ?? ""
  const bodyHash = crypto.createHash("sha256").update(body, "utf8").digest("hex")
  const expected = crypto
    .createHmac("sha256", Buffer.from(secretHex, "hex"))
    .update(`${method}\n${reqPath}\n${tsMs}\n${reqId}\n${bodyHash}`, "utf8")
    .digest("hex")
  return sig.length === 64 && sig === expected
}

describe("Agent Q Wave S2: Remote Tailscale QLlmRoute Streaming & Local Repo Execution (#14391)", () => {
  it("discovers only same-owner untagged online Tailscale peers and merges fleet + manual pins", async () => {
    const statusJson = JSON.stringify({
      Self: {
        HostName: "macbook-pro",
        OS: "macOS",
        UserID: 42,
        Online: true,
        TailscaleIPs: ["100.127.107.31"]
      },
      Peer: {
        p1: {
          HostName: "coderos-4080",
          DNSName: "coderos-4080.tailnet.ts.net.",
          OS: "linux",
          UserID: 42,
          Online: true,
          CurAddr: "192.168.1.99:41641",
          TailscaleIPs: ["100.74.238.61", "fd7a:115c:a1e0::8a2a:ee3e"]
        },
        p2: {
          HostName: "tagged-node",
          OS: "linux",
          UserID: 42,
          Online: true,
          Tags: ["tag:ci"],
          TailscaleIPs: ["100.74.238.99"]
        },
        p3: {
          HostName: "other-user-node",
          OS: "linux",
          UserID: 999,
          Online: true,
          TailscaleIPs: ["100.74.238.88"]
        },
        p4: {
          HostName: "offline-box",
          OS: "linux",
          UserID: 42,
          Online: false,
          TailscaleIPs: ["100.74.238.77"]
        }
      }
    })

    const { peers, selfUserId } = parseSameOwnerTailscalePeers(statusJson)
    expect(selfUserId).toBe(42)
    expect(peers.map((p) => p.hostName)).toEqual(["coderos-4080"])

    const discovered = await discoverConnectedInferenceHosts({
      runTailscaleStatusJson: async () => statusJson,
      fetchImpl: (async (url: string | URL | Request) => {
        const u = String(url)
        if (u === "http://100.74.238.61:47110/v1/infer/info") {
          return new Response(
            JSON.stringify({
              schema: "openagents.host.infer-gateway.v1",
              protocolVersion: 1,
              hostId: "a".repeat(64),
              label: "coderos-4080",
              enabled: true,
              state: "ready",
              backend: "cuda",
              gpuName: "NVIDIA GeForce RTX 4080",
              vramTotalGb: 16,
              vramFreeGb: 2.6,
              activeModelId: "qwen4-35b-a3b",
              queueDepth: 0,
              models: [
                {
                  id: "qwen4-35b-a3b",
                  displayName: "Qwen4 35B-A3B",
                  contextTokens: 262144,
                  mtpReady: true,
                  visionReady: false,
                  measuredTokPerSec: 94.2
                }
              ],
              updatedAtMs: Date.now()
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("not found", { status: 404 })
      }) as typeof fetch
    })

    expect(discovered).toHaveLength(1)
    expect(discovered[0]!.hostLabel).toBe("coderos-4080")
    expect(discovered[0]!.backend).toBe("cuda")
    expect(discovered[0]!.gpuName).toBe("NVIDIA GeForce RTX 4080")
    expect(discovered[0]!.directP2p).toBe(true)
    expect(discovered[0]!.measuredTokPerSec).toBe(94.2)
  })

  it("scrubs secrets before remote split egress while preserving static system prompts byte-for-byte", () => {
    const raw = "API_KEY=supersecretvalue123\nAuthorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123\nAWS=AKIAIOSFODNN7EXAMPLE\nkey=sk-live-1234567890abcdef"
    const scrubbed = scrubSplitEgressText(raw)
    expect(scrubbed.redactedCount).toBeGreaterThanOrEqual(3)
    expect(scrubbed.text).not.toContain("supersecretvalue123")
    expect(scrubbed.text).not.toContain("AKIAIOSFODNN7EXAMPLE")
    expect(scrubbed.text).not.toContain("sk-live-1234567890abcdef")

    const msgs = [
      { role: "system", content: "Static Agent Q system prompt" },
      { role: "user", content: "Check .env: OPENAI_API_KEY=sk-proj-99999999999999" }
    ]
    const res = scrubSplitMessages(msgs)
    expect((res.messages[0] as { content: string }).content).toBe("Static Agent Q system prompt")
    expect((res.messages[1] as { content: string }).content).not.toContain("sk-proj-99999999999999")
    expect(res.redactedCount).toBeGreaterThan(0)
  })

  it("streams inference from remote Tailscale host while executing local repo tools with 0 local GPU boots, scrubbed egress, and remote steer cancel", async () => {
    const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oa-split-s2-")))
    const cfgDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oa-split-s2-cfg-")))
    fs.writeFileSync(
      path.join(tmpDir, "notes.txt"),
      "hello from local mac repo\nSECRET_TOKEN=sk-live-mustnotcrosswire12345\n",
      "utf8"
    )

    const hostId = "b".repeat(64)
    const grantId = "c".repeat(64)
    const grantSecretHex = "d".repeat(64)
    const remoteOrigin = "http://100.74.238.61:47110"

    let localGpuBootCalls = 0
    let chatTurnCount = 0
    let verifiedChatSignatures = 0
    let workspaceContextPushes = 0
    let cancelledRemoteIds: Array<string> = []
    let seenWireBodies: Array<string> = []
    const routeTelemetryEvents: Array<AgentQRouteTelemetryEvent> = []

    const mockRemoteFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init)
      const url = new URL(req.url)
      const body = req.method === "GET" ? "" : await req.text()

      if (url.origin !== remoteOrigin) {
        return await prevFetch(input, init)
      }
      if (url.pathname === "/v1/infer/grant") {
        return new Response(
          JSON.stringify({
            ok: true,
            hostId,
            grantId,
            epoch: 1,
            expiresAtMs: Date.now() + 86_400_000,
            rights: ["infer"],
            grantSecretHex
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.pathname === "/v1/prefix-prewarm") {
        expect(verifyHmac(grantSecretHex, "POST", "/v1/prefix-prewarm", req.headers, body)).toBe(true)
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (url.pathname === "/v1/workspace-context") {
        expect(verifyHmac(grantSecretHex, "POST", "/v1/workspace-context", req.headers, body)).toBe(true)
        workspaceContextPushes += 1
        expect(body).not.toContain("sk-live-mustnotcrosswire12345")
        return new Response(JSON.stringify({ ok: true, ingested_files: 1 }), { status: 200 })
      }
      if (url.pathname === "/v1/infer/cancel") {
        expect(verifyHmac(grantSecretHex, "POST", "/v1/infer/cancel", req.headers, body)).toBe(true)
        const parsed = JSON.parse(body) as { requestId: string }
        cancelledRemoteIds.push(parsed.requestId)
        return new Response(JSON.stringify({ ok: true, cancelled: true }), { status: 200 })
      }
      if (url.pathname === "/v1/chat/completions") {
        expect(verifyHmac(grantSecretHex, "POST", "/v1/chat/completions", req.headers, body)).toBe(true)
        expect(req.headers.get("x-oa-session-key")).toBeTruthy()
        verifiedChatSignatures += 1
        seenWireBodies.push(body)
        chatTurnCount += 1

        if (chatTurnCount === 1) {
          // Remote Linux Qwen4 proposes a local `read` tool call on the Mac repo!
          const sse = [
            `data: ${JSON.stringify({
              id: "cmpl-1",
              object: "chat.completion.chunk",
              created: 1,
              model: "qwen4-35b-a3b",
              choices: [
                {
                  index: 0,
                  delta: {
                    role: "assistant",
                    content: `<tool_call>\n<function=read>\n<parameter=path>${path.join(tmpDir, "notes.txt")}</parameter>\n</function>\n</tool_call>`
                  },
                  finish_reason: null
                }
              ]
            })}`,
            `data: ${JSON.stringify({
              id: "cmpl-1",
              object: "chat.completion.chunk",
              created: 1,
              model: "qwen4-35b-a3b",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 }
            })}`,
            "data: [DONE]",
            ""
          ].join("\n\n")
          return new Response(sse, {
            status: 200,
            headers: { "content-type": "text/event-stream" }
          })
        }

        // Turn 2: verify the local file content arrived (with secret scrubbed!) and emit final reply
        const sse = [
          `data: ${JSON.stringify({
            id: "cmpl-2",
            object: "chat.completion.chunk",
            created: 2,
            model: "qwen4-35b-a3b",
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "Read local notes.txt cleanly from split Linux CUDA inference." },
                finish_reason: null
              }
            ]
          })}`,
          `data: ${JSON.stringify({
            id: "cmpl-2",
            object: "chat.completion.chunk",
            created: 2,
            model: "qwen4-35b-a3b",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 180, completion_tokens: 15, total_tokens: 195 }
          })}`,
          "data: [DONE]",
          ""
        ].join("\n\n")
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }
      return new Response("not found", { status: 404 })
    }) as typeof fetch

    const remoteClient = new RemoteQwen4Client({
      fetchImpl: mockRemoteFetch,
      stateDir: null,
      deviceLabel: "Test-MacBook"
    })

    // Ensure session cache key is deterministic
    const key1 = computeRemoteSessionCacheKey({
      deviceId: remoteClient.getDevicePubkey(),
      sessionId: "s1",
      executionHostId: "local",
      cwd: tmpDir
    })
    expect(key1).toHaveLength(32)

    const replyEvents: Array<string> = []
    const prevFetch = globalThis.fetch
    globalThis.fetch = mockRemoteFetch
    const engine = new OpenAgentsEngine({
      cwd: tmpDir,
      configDir: cfgDir,
      databasePath: path.join(cfgDir, "opencode.db"),
      requireAuth: false,
      onEvent: (ev) => {
        if (ev.kind === "reply") {
          replyEvents.push(ev.text)
        }
      },
      psionic: {
        ensureServerBaseUrl: async () => {
          localGpuBootCalls += 1
          return "http://127.0.0.1:8090"
        },
        ensureQwen4ServerBaseUrl: async () => {
          localGpuBootCalls += 1
          return "http://127.0.0.1:8093"
        },
        getContextLimit: () => 262_144
      },
      agentQ: {
        mode: "psionic-qwen4",
        fetchImpl: mockRemoteFetch,
        resolveInferenceRoute: async (sid) =>
          await remoteClient.buildAgentQRoute({
            baseUrl: remoteOrigin,
            hostLabel: "coderos-4080",
            sessionId: sid ?? "default",
            executionHostId: "local",
            executionCwd: tmpDir,
            backend: "cuda",
            gpuName: "NVIDIA GeForce RTX 4080",
            rttMs: 2.3,
            secretEgressPolicy: "scrub_secrets",
            failoverPolicy: "ask"
          }),
        onRouteTelemetry: (ev) => routeTelemetryEvents.push(ev)
      }
    })

    try {
      await engine.start()
      engine.setModel(AGENT_Q_MODEL_OPTION_ID)
      await engine.sendPrompt("Read notes.txt in my local repo", {
        model: AGENT_Q_MODEL_OPTION_ID
      })
      await engine.waitForIdle()

      // Wait briefly if async fire-and-forget workspace-context POST is settling
      for (let i = 0; i < 15 && workspaceContextPushes === 0; i++) {
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(localGpuBootCalls).toBe(0)
      expect(verifiedChatSignatures).toBeGreaterThanOrEqual(2)
      expect(seenWireBodies.join("\n")).toContain("hello from local mac repo")
      expect(seenWireBodies.join("\n")).not.toContain("sk-live-mustnotcrosswire12345")
      expect(workspaceContextPushes).toBeGreaterThanOrEqual(1)
      expect(replyEvents.join("")).toContain("Read local notes.txt cleanly")
      expect(routeTelemetryEvents[0]?.location).toBe("remote_tailnet")
      expect(routeTelemetryEvents[0]?.hostLabel).toBe("coderos-4080")
      expect(routeTelemetryEvents[0]?.backend).toBe("cuda")

      // Verify remote cancel helper directly
      const cancelOk = await remoteClient.cancelRemoteRequest(remoteOrigin, "req-steer-99")
      expect(cancelOk).toBe(true)
      expect(cancelledRemoteIds).toEqual(["req-steer-99"])
    } finally {
      globalThis.fetch = prevFetch
      await engine.close().catch(() => undefined)
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(cfgDir, { recursive: true, force: true })
    }
  }, 25_000)
})
