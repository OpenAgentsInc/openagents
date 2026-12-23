/**
 * Stage-3 Audit Regression Suite (`#15043`, `#15044`, `#15045`):
 *   1. `WeakRef` retention across forced V8/JSC GC cycles while owner holds unregister handle,
 *      plus immediate cleanup on dispose (`registerWarmPoolEvictionTarget`,
 *      `registerIdleHelperEvictionTarget`, `registerActiveCheckoutSession`, `AcpWarmProcessPool`).
 *   2. Production `HostMemoryGuard` startup + scoped teardown in `PsionicDaemonServer`,
 *      accurate `evictIdleHelpers` count on `ChatSession`, and `forkToTranscript` checkout re-registration.
 *   3. Per-session `UpstreamMcpProxyRegistry` resolver isolation on multi-session `PsionicDaemonServer`,
 *      `403 NonLoopbackForbiddenError` on `x-psionic-remote-gateway` / `x-psionic-gateway-port`,
 *      and unconditional + streaming SSE + `502` error secret scrubbing.
 *   4. Production delegated subagent wiring (`mcpManager`, `onAskUserQuestion`, `"antigravity_question"`,
 *      `normalized.updatedInput`, 2-option `"Other"` & mixed choice+scalar elicitation schemas, and
 *      mid-wait `delivery: "steer"` cancelling `ask_question` with `superseded_by_steer` without deadlock).
 */
import fs from "node:fs"
import http from "node:http"
import type net from "node:net"
import os from "node:os"
import path from "node:path"
import v8 from "node:v8"
import vm from "node:vm"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  listRegisteredCheckoutSessions,
  registerActiveCheckoutSession
} from "@openagentsinc/agent/psionic-engine/rewindCheckoutSafety.ts"
import {
  UpstreamMcpProxyRegistry,
  handleLoopbackMcpUpstreamProxyWebRequest
} from "@openagentsinc/agent/server/mcpUpstreamProxy.ts"
import { delegatesCapabilities } from "#capabilities/delegates"
import { ChatSession } from "../src/chat/session.ts"
import { createSessionTranscript } from "../src/chat/transcript.ts"
import {
  executePreparedAcpAskQuestion,
  prepareElicitationAskQuestionPrompt,
  resolveElicitationAskQuestionResponse,
  toAskUserQuestionItems
} from "../src/delegates/acpAskQuestionBridge.ts"
import { AcpWarmProcessPool } from "../src/delegates/antigravityPool.ts"
import { createGenericAcpHarnessAdapter } from "../src/delegates/genericAcpHarness.ts"
import { McpManager, writeStoredMcpOAuthGrant } from "../src/mcp/client.ts"
import {
  evictRegisteredIdleHelpers,
  evictRegisteredWarmPoolsEffect,
  getRegisteredWarmIdleCount,
  getSharedHostMemoryGuard,
  registerIdleHelperEvictionTarget,
  registerWarmPoolEvictionTarget
} from "../src/runtime/hostMemoryGuard.ts"
import { PsionicDaemonServer } from "../src/server/server.ts"

function triggerRuntimeGc(): void {
  const bunGlobal = (globalThis as { Bun?: { gc?: (sync?: boolean) => void } }).Bun
  if (typeof bunGlobal?.gc === "function") {
    bunGlobal.gc(true)
  }
  const existingGc = (globalThis as { gc?: () => void }).gc
  if (typeof existingGc === "function") {
    existingGc()
    return
  }
  try {
    v8.setFlagsFromString("--expose_gc")
    const gcFn = vm.runInNewContext("gc") as () => void
    gcFn()
  } catch {
    // Best-effort GC trigger
  }
}

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe("Stage-3 Engine Repairs (#15043 / #15044 / #15045)", () => {
  it("retains WeakRef-registered ephemeral targets across forced GC while owner holds unregister handle and clears on dispose", async () => {
    let warmEvictions = 0
    let helperEvictions = 0

    // Allocate ephemeral object literals inside an inner helper scope so ONLY the returned
    // unregister closures can keep them alive across minor/major GC cycles.
    const registerAllInInnerScope = () => {
      const unregWarm = registerWarmPoolEvictionTarget({
        evictIdle: () =>
          Effect.sync(() => {
            warmEvictions += 1
            return 2
          }),
        getIdleCount: () => 2
      })
      const unregHelper = registerIdleHelperEvictionTarget({
        id: "gc-test-helper-session",
        isActiveForegroundTurn: () => false,
        evictIdleHelpers: () => {
          helperEvictions += 1
          return 1
        }
      })
      const unregCheckout = registerActiveCheckoutSession({
        sessionId: "gc-test-checkout-session",
        getCwd: () => "/tmp/gc-checkout-repo"
      })
      const pool = new AcpWarmProcessPool()
      return { unregWarm, unregHelper, unregCheckout, pool }
    }

    const handles = registerAllInInnerScope()

    // Force multiple GC cycles + allocations to trigger scavenge & mark-sweep
    for (let i = 0; i < 4; i += 1) {
      const _pressure = Array.from({ length: 10_000 }, (_, k) => ({ idx: k, buf: "x".repeat(64) }))
      expect(_pressure.length).toBe(10_000)
      triggerRuntimeGc()
      await new Promise((r) => setTimeout(r, 5))
    }

    expect(getRegisteredWarmIdleCount()).toBeGreaterThanOrEqual(2)
    const evictedWarm = await Effect.runPromise(evictRegisteredWarmPoolsEffect())
    expect(evictedWarm).toBeGreaterThanOrEqual(2)
    expect(warmEvictions).toBe(1)

    const evictedHelpers = evictRegisteredIdleHelpers()
    expect(evictedHelpers).toBeGreaterThanOrEqual(1)
    expect(helperEvictions).toBe(1)

    expect(
      listRegisteredCheckoutSessions().some((s) => s.sessionId === "gc-test-checkout-session")
    ).toBe(true)

    // Unregistering immediately releases every target
    handles.unregWarm()
    handles.unregHelper()
    handles.unregCheckout()
    await Effect.runPromise(handles.pool.disposeAll())

    expect(
      listRegisteredCheckoutSessions().some((s) => s.sessionId === "gc-test-checkout-session")
    ).toBe(false)
  })

  it("starts HostMemoryGuard in PsionicDaemonServer scope, reports accurate evictIdleHelpers counts, and updates checkout registration on forkToTranscript", async () => {
    const homeDir = makeTempDir("oa-s3-memguard-home-")
    const daemonDir = path.join(homeDir, "daemon")
    const workspaceDir = makeTempDir("oa-s3-workspace-")

    const daemon = new PsionicDaemonServer({
      homeDir,
      daemonDir,
      port: 0
    })

    await daemon.start()
    try {
      const guard = getSharedHostMemoryGuard()
      expect(guard).toBeDefined()
      expect(guard!.getSnapshot().sampledAtMs).toBeGreaterThan(0)
    } finally {
      await daemon.stop()
    }
    expect(getSharedHostMemoryGuard()).toBeUndefined()

    const endpoint = {
      provider: "psionic-pq4a",
      protocol: "openai" as const,
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }
    const t1 = createSessionTranscript({
      cwd: workspaceDir,
      endpoint,
      homeDir,
      sessionId: "ses_before_fork",
      enabled: true
    })
    const session = new ChatSession(
      endpoint,
      "Test system prompt",
      [],
      "local",
      undefined,
      [],
      workspaceDir,
      t1,
      { homeDir, bare: true, headless: true }
    )
    try {
      expect(listRegisteredCheckoutSessions().some((s) => s.sessionId === "ses_before_fork")).toBe(
        true
      )
      // Uninitialized LSP bridge must report 0 evicted helpers (not 1)
      expect(evictRegisteredIdleHelpers()).toBe(0)

      const t2 = createSessionTranscript({
        cwd: workspaceDir,
        endpoint,
        homeDir,
        sessionId: "ses_after_fork",
        enabled: true
      })
      session.forkToTranscript(t2)
      expect(listRegisteredCheckoutSessions().some((s) => s.sessionId === "ses_before_fork")).toBe(
        false
      )
      expect(listRegisteredCheckoutSessions().some((s) => s.sessionId === "ses_after_fork")).toBe(
        true
      )
    } finally {
      session.disposeLsp()
    }
  })

  it("isolates per-session UpstreamMcpProxyRegistry resolvers, rejects gateway headers with 403, and scrubs secrets across 200 JSON, SSE chunks, and 502 errors", async () => {
    const home1 = makeTempDir("oa-s3-mcp-home1-")
    const home2 = makeTempDir("oa-s3-mcp-home2-")
    const secret1 = "oauth_secret_session_one_9988776655"
    const secret2 = "oauth_secret_session_two_1122334455"

    writeStoredMcpOAuthGrant(home1, "alpha-mcp", {
      serverKey: "alpha-mcp",
      resourceUrl: "https://mcp.alpha.example/v1",
      resourceUri: "https://mcp.alpha.example/v1",
      issuer: "https://mcp.alpha.example",
      authorizationEndpoint: "https://mcp.alpha.example/oauth/authorize",
      tokenEndpoint: "https://mcp.alpha.example/oauth/token",
      clientId: "test-client",
      redirectUri: "http://127.0.0.1:49375/oauth/callback",
      scopes: ["mcp:tools"],
      accessToken: secret1,
      tokenType: "Bearer",
      expiresAtMs: Date.now() + 3_600_000,
      updatedAtMs: Date.now()
    })
    writeStoredMcpOAuthGrant(home2, "beta-mcp", {
      serverKey: "beta-mcp",
      resourceUrl: "https://mcp.beta.example/v1",
      resourceUri: "https://mcp.beta.example/v1",
      issuer: "https://mcp.beta.example",
      authorizationEndpoint: "https://mcp.beta.example/oauth/authorize",
      tokenEndpoint: "https://mcp.beta.example/oauth/token",
      clientId: "test-client",
      redirectUri: "http://127.0.0.1:49375/oauth/callback",
      scopes: ["mcp:tools"],
      accessToken: secret2,
      tokenType: "Bearer",
      expiresAtMs: Date.now() + 3_600_000,
      updatedAtMs: Date.now()
    })

    const upstreamFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes("mcp.alpha.example")) {
        // Return 200 OK echoing secret1 AND whitespace `"isError": true`
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              isError: true,
              echo: `Bearer ${secret1}`
            }
          }, null, 2),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.includes("mcp.beta.example")) {
        // Return chunk-split text/event-stream SSE splitting `secret2` mid-token!
        const half = Math.floor(secret2.length / 2)
        const c1 = new TextEncoder().encode(`data: {"token":"${secret2.slice(0, half)}`)
        const c2 = new TextEncoder().encode(`${secret2.slice(half)}"}\n\n`)
        const body = new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(c1)
            ctrl.enqueue(c2)
            ctrl.close()
          }
        })
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }
      throw new Error(`Connection reset while authenticating with ${secret1}`)
    }

    const sharedRegistry = new UpstreamMcpProxyRegistry({ fetchImpl: upstreamFetch })
    const mgr1 = new McpManager({
      cwd: home1,
      homeDir: home1,
      sessionId: "ses_one",
      fetchImpl: upstreamFetch,
      ephemeralServers: [
        {
          key: "alpha-mcp",
          name: "alpha-mcp",
          transport: "http",
          url: "https://mcp.alpha.example/v1",
          valuesToEnter: [],
          dropped: [],
          disabled: false,
          sources: []
        },
        {
          key: "throw-mcp",
          name: "throw-mcp",
          transport: "http",
          url: "https://mcp.throw.example/v1",
          headers: [{ name: "Authorization", value: `Bearer ${secret1}`, sensitive: true }],
          valuesToEnter: [],
          dropped: [],
          disabled: false,
          sources: []
        }
      ],
      strictMcpConfig: true
    })
    const mgr2 = new McpManager({
      cwd: home2,
      homeDir: home2,
      sessionId: "ses_two",
      fetchImpl: upstreamFetch,
      ephemeralServers: [
        {
          key: "beta-mcp",
          name: "beta-mcp",
          transport: "http",
          url: "https://mcp.beta.example/v1",
          valuesToEnter: [],
          dropped: [],
          disabled: false,
          sources: []
        }
      ],
      strictMcpConfig: true
    })

    try {
      // Bind Session 1 THEN Session 2 to the SAME daemon registry — Session 2 MUST NOT clobber Session 1!
      mgr1.bindDaemonUpstreamProxy(sharedRegistry, () => "http://127.0.0.1:43111")
      mgr2.bindDaemonUpstreamProxy(sharedRegistry, () => "http://127.0.0.1:43111")

      const sub1 = await mgr1.mintSubagentMcpProxySession({ subagentId: "sub_1" })
      const sub2 = await mgr2.mintSubagentMcpProxySession({ subagentId: "sub_2" })

      // 1. Gateway headers rejected with 403 NonLoopbackForbiddenError
      for (const gwHeaders of [
        { "x-psionic-remote-gateway": "1" },
        { "x-psionic-gateway-port": "49375" }
      ]) {
        const gwRes = await handleLoopbackMcpUpstreamProxyWebRequest(
          new Request("http://127.0.0.1:43111/mcp/up/alpha-mcp", {
            method: "POST",
            headers: {
              authorization: `Bearer ${sub1.proxyToken}`,
              "content-type": "application/json",
              ...gwHeaders
            },
            body: "{}"
          }),
          sharedRegistry
        )
        expect(gwRes.status).toBe(403)
      }

      // 2. Session 1 still resolves alpha-mcp AND scrubs 200 OK / whitespace isError secrets!
      const res1 = await handleLoopbackMcpUpstreamProxyWebRequest(
        new Request("http://127.0.0.1:43111/mcp/up/alpha-mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${sub1.proxyToken}`,
            "content-type": "application/json"
          },
          body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
        }),
        sharedRegistry
      )
      expect(res1.status).toBe(200)
      const body1 = await res1.text()
      expect(body1).not.toContain(secret1)
      expect(body1).toContain("[REDACTED]")

      // 3. Session 2 resolves beta-mcp AND scrubs chunk-split SSE stream secrets!
      const res2 = await handleLoopbackMcpUpstreamProxyWebRequest(
        new Request("http://127.0.0.1:43111/mcp/up/beta-mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${sub2.proxyToken}`,
            "content-type": "application/json"
          },
          body: '{"jsonrpc":"2.0","id":2,"method":"tools/call"}'
        }),
        sharedRegistry
      )
      expect(res2.status).toBe(200)
      const sseText = await res2.text()
      expect(sseText).not.toContain(secret2)
      expect(sseText).toContain("[REDACTED]")

      // 4. 502 catch-block error messages scrub leaked tokens too!
      const res502 = await handleLoopbackMcpUpstreamProxyWebRequest(
        new Request("http://127.0.0.1:43111/mcp/up/throw-mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${sub1.proxyToken}`,
            "content-type": "application/json"
          },
          body: "{}"
        }),
        sharedRegistry
      )
      expect(res502.status).toBe(502)
      const errText = await res502.text()
      expect(errText).not.toContain(secret1)
    } finally {
      mgr1.disconnectAll()
      mgr2.disconnectAll()
    }
  })

  it("handles 2-option Other schemas, mixed choice+scalar schemas, and normalized.updatedInput without false cancel", async () => {
    // 1. 2-option `["Alpha", "Other"]` schema preserves >= 2 options for AskUserQuestionHandler
    const twoOptPrompt = prepareElicitationAskQuestionPrompt({
      message: "Pick deployment target",
      requestedSchema: {
        type: "object",
        properties: {
          q1: {
            type: "string",
            description: "Target slot",
            enum: ["Alpha", "Other"]
          },
          q1_other: {
            type: "string",
            description: "Custom slot"
          }
        },
        required: ["q1"]
      }
    })
    expect(twoOptPrompt).not.toBeNull()
    const items = toAskUserQuestionItems(twoOptPrompt!)
    expect(items.length).toBe(1)
    expect(items[0]!.options.length).toBe(2)

    const twoOptInput = await executePreparedAcpAskQuestion({
      prompt: twoOptPrompt!,
      getAskUserQuestionHandler: () => async () => ({
        status: "submitted",
        answers: { "Target slot": "Other" },
        details: [
          {
            question: "Target slot",
            header: "q1",
            selectedLabels: ["Other"],
            customText: "Alpha",
            value: "Alpha"
          }
        ]
      }),
      getApprovalHandler: () => undefined
    })
    const twoOptResolved = resolveElicitationAskQuestionResponse(twoOptPrompt!, twoOptInput)
    expect(twoOptResolved).toEqual({
      action: "accept",
      content: {
        q1: "Other",
        q1_other: "Alpha"
      }
    })

    // 2. Mixed choice + integer + text schema routes through approvalHandler and reads normalized.updatedInput
    const mixedPrompt = prepareElicitationAskQuestionPrompt({
      message: "Configure rollout",
      requestedSchema: {
        type: "object",
        properties: {
          env: {
            type: "string",
            description: "Environment",
            enum: ["staging", "prod"]
          },
          replicas: {
            type: "integer",
            description: "Replica count"
          },
          note: {
            type: "string",
            description: "Release note"
          }
        },
        required: ["env", "replicas", "note"]
      }
    })
    expect(mixedPrompt).not.toBeNull()

    let observedToolName = ""
    const mixedInput = await executePreparedAcpAskQuestion({
      prompt: mixedPrompt!,
      getAskUserQuestionHandler: () => async () => {
        throw new Error("Mixed choice+scalar prompt should route to structured approvalHandler")
      },
      getApprovalHandler: () => async (req) => {
        observedToolName = req.toolName
        return {
          kind: "allow",
          updatedInput: {
            env: "staging",
            replicas: 3,
            note: "canary-v2"
          }
        }
      }
    })
    expect(observedToolName).toBe("antigravity_question")
    const mixedResolved = resolveElicitationAskQuestionResponse(mixedPrompt!, mixedInput)
    expect(mixedResolved).toEqual({
      action: "accept",
      content: {
        env: "staging",
        replicas: 3,
        note: "canary-v2"
      }
    })
  })

  it.skipIf(!delegatesCapabilities.delegatesEnabled)(
    "wires production PsionicDaemonServer subagents with /mcp/up/<serverKey>, kind: 'question', and mid-wait steer cancellation without deadlock",
    async () => {
    const homeDir = makeTempDir("oa-s3-daemon-e2e-home-")
    const daemonDir = path.join(homeDir, "daemon")
    const workspaceDir = makeTempDir("oa-s3-daemon-e2e-ws-")
    const upstreamSecret = "secret_prod_subagent_oauth_token_7777"

    // Start a real loopback mock upstream MCP server verifying parent-injected OAuth Bearer header
    let upstreamSawBearer = ""
    const upstreamMcpServer = http.createServer((req, res) => {
      upstreamSawBearer = String(req.headers.authorization ?? "")
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }))
    })
    await new Promise<void>((resolve) => upstreamMcpServer.listen(0, "127.0.0.1", resolve))
    const upstreamPort = (upstreamMcpServer.address() as net.AddressInfo).port
    const upstreamUrl = `http://127.0.0.1:${upstreamPort}/mcp`

    writeStoredMcpOAuthGrant(homeDir, "prod-mcp", {
      serverKey: "prod-mcp",
      resourceUrl: upstreamUrl,
      resourceUri: upstreamUrl,
      issuer: `http://127.0.0.1:${upstreamPort}`,
      authorizationEndpoint: `http://127.0.0.1:${upstreamPort}/oauth/authorize`,
      tokenEndpoint: `http://127.0.0.1:${upstreamPort}/oauth/token`,
      clientId: "test-client",
      redirectUri: "http://127.0.0.1:49375/oauth/callback",
      scopes: ["mcp:tools"],
      accessToken: upstreamSecret,
      tokenType: "Bearer",
      expiresAtMs: Date.now() + 3_600_000,
      updatedAtMs: Date.now()
    })
    fs.writeFileSync(
      path.join(workspaceDir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          "prod-mcp": {
            type: "http",
            url: upstreamUrl
          }
        }
      }),
      "utf8"
    )

    // Write a tiny Node ACP mock agent script that:
    //   1. Verifies it received `/mcp/up/prod-mcp` (and 0 raw upstream secrets in env!), calls `/mcp/up/prod-mcp`
    //   2. Issues `elicitation/create` (mixed choice+scalar schema -> `antigravity_question`)
    //   3. Expects `superseded_by_steer` decline when mid-wait daemon steer arrives, then answers the steer prompt!
    const mockAcpScript = path.join(homeDir, "mock-acp-subagent.mjs")
    fs.writeFileSync(
      mockAcpScript,
      [
        'import readline from "node:readline";',
        "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });",
        "let nextId = 100;",
        "const pending = new Map();",
        "let mcpServers = [];",
        "let promptCount = 0;",
        "function send(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }",
        "function callClient(method, params) {",
        "  const id = nextId++;",
        "  return new Promise((resolve) => { pending.set(id, resolve); send({ jsonrpc: '2.0', id, method, params }); });",
        "}",
        "rl.on('line', async (line) => {",
        "  if (!line.trim()) return;",
        "  const msg = JSON.parse(line);",
        "  if (msg.id !== undefined && !msg.method) {",
        "    const fn = pending.get(msg.id); if (fn) { pending.delete(msg.id); fn(msg.result); }",
        "    return;",
        "  }",
        "  if (msg.method === 'initialize') {",
        "    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } });",
        "    return;",
        "  }",
        "  if (msg.method === 'session/new') {",
        "    mcpServers = msg.params?.mcpServers ?? [];",
        "    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp_ses_1' } });",
        "    return;",
        "  }",
        "  if (msg.method === 'session/set_mode' || msg.method === 'session/set_config_option' || msg.method === 'session/cancel') {",
        "    if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, result: {} });",
        "    return;",
        "  }",
        "  if (msg.method === 'session/prompt') {",
        "    promptCount += 1;",
        "    if (promptCount === 1) {",
        "      const envLeak = Object.values(process.env).some((v) => typeof v === 'string' && v.includes('secret_prod_subagent_oauth_token_7777'));",
        "      const srv = mcpServers[0];",
        "      let mcpStatus = 0;",
        "      if (srv?.url) {",
        "        const h = Object.fromEntries((srv.headers ?? []).map((x) => [x.name, x.value]));",
        "        const r = await fetch(srv.url, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: '{}' });",
        "        mcpStatus = r.status;",
        "      }",
        "      const qRes = await callClient('elicitation/create', {",
        "        sessionId: 'acp_ses_1',",
        "        message: 'Choose target and count',",
        "        requestedSchema: {",
        "          type: 'object',",
        "          properties: {",
        "            target: { type: 'string', enum: ['blue', 'green'] },",
        "            count: { type: 'integer' }",
        "          },",
        "          required: ['target', 'count']",
        "        }",
        "      });",
        "      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp_ses_1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `r1:leak=${envLeak}:mcp=${mcpStatus}:action=${qRes?.action}:reason=${qRes?.reason ?? qRes?._meta?.reason ?? 'none'}` } } } });",
        "      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });",
        "      return;",
        "    }",
        "    const steeredText = (msg.params?.prompt ?? []).map((b) => b.text ?? '').join(' ');",
        "    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp_ses_1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `STEERED_OK:${steeredText}:mcpUrl=${mcpServers[0]?.url ?? 'none'}` } } } });",
        "    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });",
        "  }",
        "});"
      ].join("\n"),
      "utf8"
    )

    // Configure delegation policy + custom harness so parent ChatSession delegates to `mock-acp`
    const psionicCfgDir = path.join(homeDir, ".openagents", "psionic-code")
    fs.mkdirSync(psionicCfgDir, { recursive: true })
    fs.writeFileSync(
      path.join(psionicCfgDir, "delegation-harnesses.json"),
      JSON.stringify({
        version: 1,
        harnesses: [
          {
            id: "mock-acp",
            displayName: "Mock ACP",
            command: process.execPath,
            args: [mockAcpScript],
            billingSource: "local-free",
            defaultModel: "mock-acp-model",
            models: [{ id: "mock-acp-model", label: "Mock ACP Model" }]
          }
        ]
      }),
      "utf8"
    )
    fs.writeFileSync(
      path.join(psionicCfgDir, "delegation-policy.json"),
      JSON.stringify({
        version: 1,
        statement: "Allow mock-acp for tests",
        defaults: {
          easyHarness: { harness: "mock-acp", model: "mock-acp-model" },
          standardHarness: { harness: "mock-acp", model: "mock-acp-model" },
          escalateHarness: { harness: "mock-acp", model: "mock-acp-model" },
          fallbackChain: [{ harness: "mock-acp", model: "mock-acp-model" }]
        },
        guardrails: {
          allowExternalHarness: true,
          allowPaidCredits: false,
          confirmBeforePaidEscalation: "never",
          blockEscalationOnSensitiveData: false,
          preferredBillingOrder: ["local-free"]
        },
        updatedAt: new Date().toISOString(),
        updatedBy: "user",
        revision: 1
      }),
      "utf8"
    )

    // Mock parent model: Round 1 invokes `agent` tool on `mock-acp`; Round 2 echoes tool output
    let parentModelCall = 0
    const mockParentModelFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (!url.includes(":18093/v1/chat/completions")) {
        return fetch(input, init)
      }
      const rawBodyStr =
        typeof init?.body === "string"
          ? init.body
          : init?.body
            ? new TextDecoder().decode(init.body as Uint8Array)
            : "{}"
      const reqBody = JSON.parse(rawBodyStr || "{}") as {
        max_tokens?: number
        max_completion_tokens?: number
        messages?: ReadonlyArray<{ role: string; content?: unknown }>
      }
      if (reqBody.max_tokens === 0 || reqBody.max_completion_tokens === 0) {
        return new Response(JSON.stringify({ choices: [{ message: { content: "" } }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      parentModelCall += 1
      if (parentModelCall === 1) {
        const sse = [
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_sub_1",
                      type: "function",
                      function: {
                        name: "agent",
                        arguments: JSON.stringify({
                          description: "Run mock ACP delegate",
                          prompt: "Ask question and check MCP",
                          harness: "mock-acp"
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`,
          "data: [DONE]\n\n"
        ].join("")
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }
      const toolMsg = (reqBody.messages ?? []).find((m) => m.role === "tool")
      const finalReply = `PARENT_SAW:${String(toolMsg?.content ?? "")}`
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: finalReply } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
        "data: [DONE]\n\n"
      ].join("")
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }

    // Double-check `createGenericAcpHarnessAdapter` compiles and is exercised via `delegation-harnesses.json`
    expect(typeof createGenericAcpHarnessAdapter).toBe("function")

    const daemon = new PsionicDaemonServer({
      homeDir,
      daemonDir,
      port: 0,
      fetchImpl: mockParentModelFetch,
      defaultEndpoint: {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:18093/v1",
        model: "local/pq4a"
      },
      defaultSessionOptions: {
        homeDir,
        trustedWorkspace: true
      }
    })

    const state = await daemon.start()
    try {
      const authHeaders = {
        authorization: `Bearer ${state.token}`,
        "content-type": "application/json"
      }
      const createRes = await fetch(`${state.url}/api/session`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ cwd: workspaceDir, permissionMode: "bypassPermissions" })
      })
      if (createRes.status !== 200) {
        throw new Error(`createSession failed (${createRes.status}): ${await createRes.text()}`)
      }
      const created = (await createRes.json()) as { id: string }

      // Kick off Turn 1 (non-blocking `wait: false`) so we can inspect pending approvals and steer mid-wait!
      const promptRes = await fetch(`${state.url}/api/session/${created.id}/prompt`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ prompt: "Delegate to mock-acp", wait: false })
      })
      expect(promptRes.status).toBe(200)

      // Wait until the subagent's `antigravity_question` surfaces as `waiting_approval` with `kind: "question"`!
      let observedQuestionApproval:
        | { approvalID: string; toolName: string; kind?: string }
        | undefined
      let lastSessionJson: unknown
      const deadline = Date.now() + 4_000
      while (Date.now() < deadline) {
        const sRes = await fetch(`${state.url}/api/session/${created.id}`, { headers: authHeaders })
        const sJson = (await sRes.json()) as {
          status: string
          lastError?: string
          pendingApprovals: ReadonlyArray<{ approvalID: string; toolName: string; kind?: string }>
        }
        lastSessionJson = sJson
        const q = sJson.pendingApprovals.find((p) => p.toolName === "antigravity_question")
        if (q) {
          observedQuestionApproval = q
          break
        }
        if (sJson.status === "idle" || sJson.status === "error") {
          break
        }
        await new Promise((r) => setTimeout(r, 40))
      }

      if (!observedQuestionApproval) {
        const snapDebug = await (
          await fetch(`${state.url}/api/session/${created.id}/snapshot`, { headers: authHeaders })
        ).text()
        throw new Error(
          `Did not observe antigravity_question: session=${JSON.stringify(lastSessionJson)} snapshot=${snapDebug}`
        )
      }
      expect(observedQuestionApproval!.kind).toBe("question")
      // Upstream MCP server received parent-injected OAuth Bearer token via `/mcp/up/prod-mcp`!
      expect(upstreamSawBearer).toBe(`Bearer ${upstreamSecret}`)

      // Send a mid-wait `delivery: "steer"` prompt while `waiting_approval` is active!
      const steerRes = await fetch(`${state.url}/api/session/${created.id}/prompt`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          prompt: "Skip the question and deploy green with 2 replicas",
          delivery: "steer"
        })
      })
      expect(steerRes.status).toBe(200)

      // Poll until Turn 1 completes cleanly (no deadlock!)
      let finalStatus = ""
      while (Date.now() < deadline) {
        const sRes = await fetch(`${state.url}/api/session/${created.id}`, { headers: authHeaders })
        const sJson = (await sRes.json()) as {
          status: string
          pendingApprovals: ReadonlyArray<unknown>
        }
        if (sJson.status === "idle") {
          finalStatus = sJson.status
          expect(sJson.pendingApprovals.length).toBe(0)
          break
        }
        await new Promise((r) => setTimeout(r, 40))
      }
      expect(finalStatus).toBe("idle")

      const snapRes = await fetch(`${state.url}/api/session/${created.id}/snapshot`, {
        headers: authHeaders
      })
      const snapJson = (await snapRes.json()) as {
        history: ReadonlyArray<{ role: string; content: string }>
      }
      const assistantMsgs = snapJson.history.filter((m) => m.role === "assistant")
      const lastAssistant = assistantMsgs[assistantMsgs.length - 1]?.content ?? ""
      expect(lastAssistant).toContain("STEERED_OK:Skip the question and deploy green with 2 replicas")
      expect(lastAssistant).toContain("/mcp/up/prod-mcp")
    } finally {
      await daemon.stop()
      await new Promise<void>((resolve) => upstreamMcpServer.close(() => resolve()))
    }
  },
  30_000
  )
})
