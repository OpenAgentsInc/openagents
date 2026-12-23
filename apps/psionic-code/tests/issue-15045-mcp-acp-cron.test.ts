import fs from "node:fs"
import http from "node:http"
import type net from "node:net"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  UpstreamMcpProxyRegistry,
  handleLoopbackMcpUpstreamProxyWebRequest
} from "@openagentsinc/agent/server/loopbackMcpHttp.ts"
import { startPairedNetworkGateway } from "@openagentsinc/agent/server/pairedGateway.ts"
import {
  McpManager,
  writeStoredMcpOAuthGrant
} from "../src/mcp/client.ts"
import { PsionicDaemonServer } from "../src/server/server.ts"
import {
  SUPERSEDED_BY_STEER_REASON,
  createAcpSubagentSession,
  disambiguateAcpQuestionOptions,
  prepareElicitationAskQuestionPrompt,
  resolveElicitationAskQuestionResponse
} from "../src/delegates/antigravityHarnessAdapter.ts"
import { AcpWarmProcessPool } from "../src/delegates/antigravityPool.ts"
import { CronScheduler } from "../src/runtime/scheduler.ts"

const tempDirs: Array<string> = []
const serversToClose: Array<http.Server> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (serversToClose.length > 0) {
    const srv = serversToClose.pop()
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("#15045 Pillar 1 — Last-Hop Loopback MCP OAuth Proxy (/mcp/up/<serverKey>) & 0-Token Subagent Isolation", () => {
  it("strips raw OAuth access/refresh tokens from child subagent env/args/config, injects Bearer only at parent outbound hop, enforces serverKey scope, and refreshes on 401", async () => {
    const homeDir = makeTempDir("oa-15045-home-")
    const cwd = makeTempDir("oa-15045-ws-")

    const INITIAL_ACCESS_TOKEN = "oa_secret_upstream_access_token_initial_991122"
    const REFRESH_TOKEN = "oa_secret_upstream_refresh_token_vault_883344"
    const ROTATED_ACCESS_TOKEN = "oa_secret_upstream_access_token_rotated_775566"

    const receivedUpstreamAuthHeaders: Array<string | undefined> = []
    let failFirstWith401 = false
    let refreshCallCount = 0

    const upstreamServer = http.createServer((req, res) => {
      if (req.url === "/oauth/token" && req.method === "POST") {
        refreshCallCount += 1
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            access_token: ROTATED_ACCESS_TOKEN,
            refresh_token: REFRESH_TOKEN,
            token_type: "Bearer",
            expires_in: 3600
          })
        )
        return
      }

      if (req.url === "/mcp" && req.method === "POST") {
        const auth = req.headers.authorization
        receivedUpstreamAuthHeaders.push(auth)
        if (failFirstWith401 && auth === `Bearer ${INITIAL_ACCESS_TOKEN}`) {
          failFirstWith401 = false
          res.writeHead(401, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: "expired_token" }))
          return
        }
        const chunks: Array<Buffer> = []
        req.on("data", (c) => chunks.push(Buffer.from(c)))
        req.on("end", () => {
          const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            readonly id: unknown
            readonly method: string
          }
          res.writeHead(200, {
            "content-type": "application/json",
            "mcp-session-id": "up-ses-42"
          })
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpc.id,
              result: {
                ok: true,
                method: rpc.method,
                authenticatedAs: auth === `Bearer ${ROTATED_ACCESS_TOKEN}` ? "rotated" : "initial"
              }
            })
          )
        })
        return
      }

      res.writeHead(404)
      res.end()
    })
    serversToClose.push(upstreamServer)
    await new Promise<void>((resolve) => upstreamServer.listen(0, "127.0.0.1", () => resolve()))
    const upstreamPort = (upstreamServer.address() as net.AddressInfo).port
    const upstreamMcpUrl = `http://127.0.0.1:${upstreamPort}/mcp`
    const tokenEndpoint = `http://127.0.0.1:${upstreamPort}/oauth/token`

    writeStoredMcpOAuthGrant(homeDir, "docs-api", {
      serverKey: "docs-api",
      resourceUrl: upstreamMcpUrl,
      resourceUri: upstreamMcpUrl,
      issuer: `http://127.0.0.1:${upstreamPort}`,
      authorizationEndpoint: `http://127.0.0.1:${upstreamPort}/oauth/authorize`,
      tokenEndpoint,
      clientId: "psionic-test-client",
      redirectUri: "http://127.0.0.1:49375/oauth/callback",
      scopes: ["mcp:tools"],
      accessToken: INITIAL_ACCESS_TOKEN,
      refreshToken: REFRESH_TOKEN,
      tokenType: "Bearer",
      expiresAtMs: Date.now() + 3_600_000,
      updatedAtMs: Date.now()
    })

    const mcpManager = new McpManager({
      cwd,
      homeDir,
      ephemeralServers: [
        {
          key: "docs-api",
          name: "docs-api",
          transport: "http",
          url: upstreamMcpUrl,
          valuesToEnter: [],
          dropped: [],
          disabled: false,
          sources: []
        },
        {
          key: "private-admin",
          name: "private-admin",
          transport: "http",
          url: upstreamMcpUrl,
          valuesToEnter: [],
          dropped: [],
          disabled: false,
          sources: []
        }
      ],
      strictMcpConfig: true
    })

    try {
      const proxySession = await mcpManager.mintSubagentMcpProxySession({
        sessionId: "ses_parent_1",
        subagentId: "sub_worker_1",
        allowedServerNames: ["docs-api"]
      })

      // 1. Explicit child subagent env / args / descriptor inspection: ZERO raw OAuth secrets!
      const dirtyParentEnv: Record<string, string | undefined> = {
        PATH: process.env["PATH"],
        DOCS_MCP_OAUTH_TOKEN: INITIAL_ACCESS_TOKEN,
        MCP_REFRESH_SECRET: REFRESH_TOKEN,
        LEAKED_INLINE_VAR: `prefix-${INITIAL_ACCESS_TOKEN}-suffix`,
        SAFE_USER_VAR: "keep-me"
      }
      const childEnv = proxySession.sanitizeChildEnv(dirtyParentEnv)
      const serializedChildSurface = JSON.stringify({
        childEnv,
        acpMcpServers: proxySession.acpMcpServers,
        childEphemeralServers: proxySession.childEphemeralServers
      })

      expect(serializedChildSurface).not.toContain(INITIAL_ACCESS_TOKEN)
      expect(serializedChildSurface).not.toContain(REFRESH_TOKEN)
      expect(serializedChildSurface).not.toContain(upstreamMcpUrl)
      expect(childEnv["SAFE_USER_VAR"]).toBe("keep-me")
      expect(proxySession.acpMcpServers).toHaveLength(1)
      expect(proxySession.acpMcpServers[0]!.url).toMatch(
        /^http:\/\/127\.0\.0\.1:\d+\/mcp\/up\/docs-api$/
      )
      expect(proxySession.proxyToken.startsWith("mcpu1.")).toBe(true)

      const proxyUrl = proxySession.acpMcpServers[0]!.url

      // 2. Valid subagent proxy request injects parent OAuth Bearer ONLY on final outbound hop
      const okRes = await fetch(proxyUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${proxySession.proxyToken}`
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      })
      expect(okRes.status).toBe(200)
      expect(okRes.headers.get("mcp-session-id")).toBe("up-ses-42")
      const okBody = (await okRes.json()) as {
        readonly result: { readonly authenticatedAs: string }
      }
      expect(okBody.result.authenticatedAs).toBe("initial")
      expect(receivedUpstreamAuthHeaders).toEqual([`Bearer ${INITIAL_ACCESS_TOKEN}`])

      // 3. Disallowed serverKey ("private-admin") with the same subagent token returns 403
      const forbiddenServerUrl = proxyUrl.replace(/\/docs-api$/, "/private-admin")
      const forbiddenRes = await fetch(forbiddenServerUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${proxySession.proxyToken}`
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })
      })
      expect(forbiddenRes.status).toBe(403)

      // 4. Upstream 401 triggers transparent parent-side OAuth refresh & retry
      failFirstWith401 = true
      const refreshedRes = await fetch(proxyUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${proxySession.proxyToken}`
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call" })
      })
      expect(refreshedRes.status).toBe(200)
      const refreshedBody = (await refreshedRes.json()) as {
        readonly result: { readonly authenticatedAs: string }
      }
      expect(refreshedBody.result.authenticatedAs).toBe("rotated")
      expect(refreshCallCount).toBe(1)

      // 5. Revoking subagent proxy token immediately rejects subsequent requests with 401
      proxySession.revoke()
      const afterRevokeRes = await fetch(proxyUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${proxySession.proxyToken}`
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "ping" })
      })
      expect(afterRevokeRes.status).toBe(401)

      // 6. Non-loopback Host or remoteAddress is hard-rejected with 403 NonLoopbackForbiddenError
      const reg = new UpstreamMcpProxyRegistry()
      const nonLoopbackRes = await handleLoopbackMcpUpstreamProxyWebRequest(
        new Request("http://192.168.1.50:49375/mcp/up/docs-api", {
          method: "POST",
          headers: { host: "192.168.1.50:49375" }
        }),
        reg,
        { remoteAddress: "192.168.1.99" }
      )
      expect(nonLoopbackRes.status).toBe(403)

      // 7. Live TCP PsionicDaemonServer (pre-masterSecret /mcp/up/*) + PairedNetworkGateway 403 block
      const daemonDir = makeTempDir("oa-15045-daemon-")
      const MASTER_SECRET = "daemon-master-secret-live-e2e"
      const daemon = new PsionicDaemonServer({
        daemonDir,
        homeDir,
        defaultCwd: cwd,
        port: 0,
        token: MASTER_SECRET,
        persistSession: false
      })
      await daemon.start()
      const gateway = await startPairedNetworkGateway({
        handler: daemon.requestHandler!,
        masterSecret: MASTER_SECRET,
        bindHost: "127.0.0.1",
        port: 0
      })

      try {
        mcpManager.bindDaemonUpstreamProxy(daemon.getMcpUpstreamProxy(), () => daemon.url)
        const daemonProxySession = await mcpManager.mintSubagentMcpProxySession({
          sessionId: "ses_daemon_1",
          subagentId: "sub_daemon_1",
          allowedServerNames: ["docs-api"]
        })
        expect(daemonProxySession.acpMcpServers[0]!.url).toBe(
          `${daemon.url}/mcp/up/docs-api`
        )

        // (a) Loopback /mcp/up/docs-api succeeds with subagent mcpu1.* token BEFORE masterSecret check
        const daemonMcpRes = await fetch(`${daemon.url}/mcp/up/docs-api`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${daemonProxySession.proxyToken}`
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/list" })
        })
        expect(daemonMcpRes.status).toBe(200)
        const daemonMcpJson = (await daemonMcpRes.json()) as {
          readonly result: { readonly authenticatedAs: string }
        }
        expect(daemonMcpJson.result.authenticatedAs).toBe("rotated")

        // (b) Presenting masterSecret on /mcp/up/docs-api is rejected with 401 (strictly subagent proxy token)
        const masterOnUpRes = await fetch(`${daemon.url}/mcp/up/docs-api`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${MASTER_SECRET}`
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/list" })
        })
        expect(masterOnUpRes.status).toBe(401)

        // (c) PairedNetworkGateway (0.0.0.0 edge) hard-blocks BOTH /mcp and /mcp/up/* with 403!
        const gwMcpRes = await fetch(`http://127.0.0.1:${gateway.port}/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${MASTER_SECRET}`
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 12, method: "ping" })
        })
        expect(gwMcpRes.status).toBe(403)
        const gwMcpBody = (await gwMcpRes.json()) as { readonly _tag: string }
        expect(gwMcpBody._tag).toBe("NonLoopbackForbiddenError")

        const gwMcpUpRes = await fetch(`http://127.0.0.1:${gateway.port}/mcp/up/docs-api`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${daemonProxySession.proxyToken}`
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 13, method: "tools/list" })
        })
        expect(gwMcpUpRes.status).toBe(403)
        const gwMcpUpBody = (await gwMcpUpRes.json()) as { readonly _tag: string }
        expect(gwMcpUpBody._tag).toBe("NonLoopbackForbiddenError")

        daemonProxySession.revoke()
      } finally {
        await gateway.close()
        await daemon.stop()
      }
    } finally {
      await mcpManager.closeLoopbackBroker()
    }
  })
})

describe("#15045 Pillar 2 — ACP ask_question Disambiguation, Other/qN_other Split & Mid-Wait Steer", () => {
  it("disambiguates duplicate option titles as Option (1) / Option (2), separates Other from qN_other, and cancels pending ask_question on mid-wait steer in createAcpSubagentSession", async () => {
    const disambiguated = disambiguateAcpQuestionOptions([
      { value: "v0", title: "Option" },
      { value: "v1", title: "Option" },
      { value: "v2", title: "Option (1)" }
    ])
    expect(disambiguated.map((d) => d.displayLabel)).toEqual([
      "Option (2)",
      "Option (3)",
      "Option (1)"
    ])

    const prompt = prepareElicitationAskQuestionPrompt({
      message: "Select target",
      requestedSchema: {
        type: "object",
        required: ["q1"],
        properties: {
          q1: {
            type: "string",
            title: "Target",
            oneOf: [
              { const: "first_val", title: "Option" },
              { const: "second_val", title: "Option" },
              { const: "Other", title: "Other" }
            ]
          },
          q1_other: { type: "string", title: "Custom" }
        }
      }
    })
    expect(prompt.fields[0]!.options.map((o) => o.displayLabel)).toEqual([
      "Option (1)",
      "Option (2)",
      "Other"
    ])
    expect(
      resolveElicitationAskQuestionResponse(prompt, {
        approved: true,
        answersByField: { q1: "Option (2)" }
      })
    ).toEqual({
      action: "accept",
      content: { q1: "second_val" }
    })
    expect(
      resolveElicitationAskQuestionResponse(prompt, {
        approved: true,
        answersByField: {
          q1: { isOtherSelected: true, otherText: "Option" }
        }
      })
    ).toEqual({
      action: "accept",
      content: { q1: "Other", q1_other: "Option" }
    })

    // End-to-end ACP stdio subprocess test: blocks on `elicitation/create`, then receives mid-wait `session.steer(...)`!
    const tmpDir = makeTempDir("oa-15045-acp-")
    const mockAgentScript = path.join(tmpDir, "mock-acp-agent.mjs")
    fs.writeFileSync(
      mockAgentScript,
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const pending = new Map();
let nextId = 500;
let promptCall = 0;
let lastDeclineMeta = null;

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\\n");
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {
    const resolver = pending.get(msg.id);
    if (resolver) {
      pending.delete(msg.id);
      resolver(msg.result);
    }
    return;
  }
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true }
      }
    });
    return;
  }
  if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp_ses_steer_1" } });
    return;
  }
  if (msg.method === "session/set_mode" || msg.method === "session/set_config_option") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/prompt") {
    promptCall += 1;
    if (promptCall === 1) {
      const reqId = nextId++;
      pending.set(reqId, (elicitationRes) => {
        lastDeclineMeta = elicitationRes;
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: { stopReason: "end_turn" }
        });
      });
      send({
        jsonrpc: "2.0",
        id: reqId,
        method: "elicitation/create",
        params: {
          sessionId: "acp_ses_steer_1",
          mode: "form",
          message: "Which database should I use?",
          requestedSchema: {
            type: "object",
            required: ["q1"],
            properties: {
              q1: { type: "string", enum: ["sqlite", "postgres"] }
            }
          }
        }
      });
      return;
    }
    const steeredText = msg.params?.prompt?.[0]?.text ?? "";
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "acp_ses_steer_1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: "Steered cleanly (" + JSON.stringify(lastDeclineMeta) + ") -> " + steeredText
          }
        }
      }
    });
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { stopReason: "end_turn" }
    });
  }
});
`,
      { mode: 0o700 }
    )

    const pool = new AcpWarmProcessPool()
    const supersedeEvents: Array<{ readonly message: string; readonly steerPrompt: string }> = []
    try {
      const session = createAcpSubagentSession({
        pool,
        launchSpec: {
          command: process.execPath,
          args: [mockAgentScript],
          cwd: tmpDir,
          env: { PATH: process.env["PATH"] }
        },
        harnessId: "test-acp",
        cwd: tmpDir,
        permissionMode: "ask",
        readOnly: false,
        onQuestionSupersededBySteer: (info) => {
          supersedeEvents.push(info)
        }
      })

      const collected = await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn("Set up persistence", {
            onApprovalRequest: async () => {
              // While blocked awaiting user answer, emit a mid-wait steer!
              setTimeout(() => {
                session.steer?.("Use PostgreSQL 17 with strict pooling")
              }, 20)
              await new Promise((resolve) => setTimeout(resolve, 5_000))
              return { kind: "allow", feedback: "sqlite" }
            }
          })
        )
      )
      const events = [...collected]
      const doneEvent = events.find((e) => e._tag === "Done") as
        | { readonly _tag: "Done"; readonly text: string }
        | undefined
      expect(supersedeEvents).toHaveLength(1)
      expect(supersedeEvents[0]!.steerPrompt).toBe("Use PostgreSQL 17 with strict pooling")
      expect(doneEvent).toBeDefined()
      expect(doneEvent!.text).toContain(SUPERSEDED_BY_STEER_REASON)
      expect(doneEvent!.text).toContain("Use PostgreSQL 17 with strict pooling")
    } finally {
      await Effect.runPromise(pool.disposeAll())
    }
  })
})

describe("#15045 Pillar 3 — CronScheduler gateCommand Zero-Token Pre-Check", () => {
  it("executes gateCommand in cwd before waking the model: makes 0 LLM calls on non-zero exit or timeout, and triggers normally on exit 0", async () => {
    const cwd = makeTempDir("oa-15045-cron-")
    const markerPath = path.join(cwd, "trigger-ready.flag")
    let llmWakeCalls = 0
    const skippedEntries: Array<string> = []

    let fakeNowMs = Date.parse("2026-12-23T00:00:10.000Z")
    const scheduler = new CronScheduler({
      cwd,
      sessionId: "ses_cron_gate",
      now: () => fakeNowMs,
      onFire: () => {
        llmWakeCalls += 1
      },
      onGateSkipped: (entry) => {
        skippedEntries.push(entry.outcome)
      }
    })

    try {
      const task = scheduler.createTask({
        expression: "* * * * *",
        prompt: "Summarize new failures",
        scope: "durable",
        gateCommand: "test -f trigger-ready.flag",
        gateTimeoutMs: 2_000,
        nowMs: fakeNowMs
      })
      expect(task.gateCommand).toBe("test -f trigger-ready.flag")
      expect(task.gateTimeoutMs).toBe(2_000)

      // Tick 1 (00:01:05): flag file absent -> gateCommand exits 1 -> 0 LLM calls!
      fakeNowMs = Date.parse("2026-12-23T00:01:05.000Z")
      const firedTick1 = await scheduler.tick(fakeNowMs)
      expect(firedTick1).toHaveLength(0)
      expect(llmWakeCalls).toBe(0)
      expect(skippedEntries).toEqual(["skipped_nonzero"])

      // Tick 2 (00:02:05): create flag file -> gateCommand exits 0 -> 1 LLM call!
      fs.writeFileSync(markerPath, "ready\n")
      fakeNowMs = Date.parse("2026-12-23T00:02:05.000Z")
      const firedTick2 = await scheduler.tick(fakeNowMs)
      expect(firedTick2).toHaveLength(1)
      expect(llmWakeCalls).toBe(1)

      // Timeout case: slow gateCommand exceeding gateTimeoutMs -> skipped_timeout & 0 extra LLM calls
      scheduler.createTask({
        expression: "* * * * *",
        prompt: "Never wake on timeout",
        scope: "session",
        gateCommand: "sleep 5",
        gateTimeoutMs: 100,
        nowMs: fakeNowMs
      })
      fakeNowMs = Date.parse("2026-12-23T00:03:05.000Z")
      await scheduler.tick(fakeNowMs)
      // trigger-ready.flag task fired (+1 => 2), while sleep 5 task timed out (+0)!
      expect(llmWakeCalls).toBe(2)
      const audit = scheduler.getGateAuditLog()
      expect(audit.map((a) => a.outcome)).toEqual([
        "skipped_nonzero",
        "passed",
        "skipped_timeout",
        "passed"
      ])
    } finally {
      scheduler.dispose()
    }
  })
})
