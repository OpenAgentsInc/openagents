import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { describe, expect, it } from "vitest"
import { makeMcpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { signMcpAccessToken } from "../mcp/OAuthServer.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TraceArchiveStore } from "../server/TraceArchiveStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import {
  canonicalizeAtifJson,
  computeAtifStepsDigest,
  computeSha256Hex,
  parseAndValidateAtif,
  scanAtifForSecrets
} from "@openagentsinc/shared/atif-traces.ts"

const SECRET = "test-session-secret-0123456789abcdef0123456789abcdef"

const sampleAtifLog = (opts?: {
  readonly sessionId?: string
  readonly sourceHarness?: string
  readonly agentName?: string
  readonly model?: string
  readonly cwd?: string
  readonly userMsg?: string
  readonly agentMsg?: string
  readonly toolName?: string
  readonly toolError?: boolean
  readonly obsContent?: string
}) => {
  const sid = opts?.sessionId ?? "agy-session-001"
  const src = opts?.sourceHarness ?? "antigravity"
  const agent = opts?.agentName ?? "antigravity"
  const model = opts?.model ?? "gemini-4-neon"
  const cwd = opts?.cwd ?? "~/work/openagents"
  const userMsg = opts?.userMsg ?? "Audit the ATIF uploader in openagents CLI"
  const agentMsg = opts?.agentMsg ?? "Found three historical uploaders and two partial Coax successors."
  const toolName = opts?.toolName ?? "run_command"
  const obsContent = opts?.obsContent ?? (opts?.toolError ? "Command exited with code 1." : "Command exited with code 0.")
  const lines = [
    JSON.stringify({
      type: "meta",
      meta: {
        schema_version: "ATIF-v2.0",
        document_type: "trajectories",
        create_time: "2026-11-28T20:00:00Z"
      }
    }),
    JSON.stringify({
      type: "session",
      session_id: sid,
      session: {
        start_time: "2026-11-28T20:00:00Z",
        end_time: "2026-11-28T20:00:06Z"
      }
    }),
    JSON.stringify({
      type: "trajectory",
      session_id: sid,
      trajectory_id: sid,
      trajectory: {
        status: "completed",
        start_time: "2026-11-28T20:00:00Z",
        end_time: "2026-11-28T20:00:06Z",
        agent: { name: agent, model: { name: model } },
        environments: [
          {
            name: "host",
            cwd,
            vcs: { system: "git", branch: "main" }
          }
        ],
        extensions: {
          "com.openagents.trace": { source_harness: src, cwd, git_branch: "main" }
        }
      }
    }),
    JSON.stringify({
      type: "step",
      session_id: sid,
      trajectory_id: sid,
      step: {
        step_id: 1,
        start_time: "2026-11-28T20:00:01Z",
        source: "user",
        content: [{ type: "text", text: userMsg }]
      }
    }),
    JSON.stringify({
      type: "step",
      session_id: sid,
      trajectory_id: sid,
      step: {
        step_id: 2,
        start_time: "2026-11-28T20:00:02Z",
        source: "agent",
        model: { name: model },
        content: [{ type: "action", action_id: "call_1" }],
        actions: [
          {
            action_id: "call_1",
            type: "tool",
            name: toolName,
            arguments: { CommandLine: "git log --grep=atif" },
            ...(opts?.toolError ? { errored: true } : {}),
            output: [{ type: "text", text: obsContent }]
          }
        ],
        metrics: {
          input_tokens: 1200,
          output_tokens: 180,
          cache_read_tokens: 800,
          cost_usd: 0.015
        }
      }
    }),
    JSON.stringify({
      type: "step",
      session_id: sid,
      trajectory_id: sid,
      step: {
        step_id: 3,
        start_time: "2026-11-28T20:00:05Z",
        source: "agent",
        model: { name: model },
        content: [{ type: "text", text: agentMsg }],
        metrics: { input_tokens: 1400, output_tokens: 220, cost_usd: 0.02 }
      }
    })
  ]
  return `${lines.join("\n")}\n`
}

const buildTestHandler = () => {
  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "required",
      sessionSecret: SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
  )
  const traceStore = TraceArchiveStore.makeMemory()
  const baseLayer = Layer.mergeAll(
    authLayer,
    GoalVerifier.layerFromEnv,
    SessionEventStore.layerMemory,
    WorkerBackend.layerFromEnv,
    WorkspaceService.layerFromEnv,
    Layer.succeed(TraceArchiveStore, traceStore),
    DesktopHostHub.layerMemory.pipe(
      Layer.provideMerge(Layer.succeed(SyncTokenService, SyncTokenService.makeEphemeral()))
    )
  )
  const fullLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
  const router = Layer.mergeAll(ApiRoutes, makeMcpHttpRoutes(), HttpServer.layerServices).pipe(
    Layer.provide(fullLayer)
  )
  const { handler, dispose } = HttpRouter.toWebHandler(router)
  return { handler, dispose, traceStore }
}

const bearerFor = (accountId: string) =>
  `Bearer ${signNativeAccessToken({ accountId, kind: "person", label: accountId }, SECRET)}`

describe("ATIF-v2.0 canonical digest, v1->v2 normalization & secret tripwire (#14184, #14837)", () => {
  it("matches Coax coax/lib/nostr/atif/digest.coax test vectors bit-for-bit", () => {
    const canon = canonicalizeAtifJson({
      z: 1,
      a: { d: true, b: [3, 2, { y: "x", a: null }] }
    })
    expect(canon).toBe('{"a":{"b":[3,2,{"a":null,"y":"x"}],"d":true},"z":1}')
    expect(computeSha256Hex(canon)).toBe(
      "af9c386eb4818fd755c4645aeb1194f7df1cbd58ed2bbf260b170a1a6db1c2ed"
    )

    // UTF-8 byte order puts U+E000 before U+10000 (matching Coax digest.coax)
    const utf8Order = canonicalizeAtifJson({ "\uD800\uDC00": 2, "\uE000": 1, "": 3 })
    expect(computeSha256Hex(utf8Order)).toBe(
      "de035ec2bed22b9cb0a7c8987e4ca475abcb04d8bc3a3dcd4f0303ab11c10861"
    )

    // Empty steps digest
    expect(computeAtifStepsDigest([])).toBe(
      "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945"
    )

    // One-step key-order invariance
    expect(computeAtifStepsDigest([{ message: "hello", step_id: 1, source: "user" }])).toBe(
      "d0c3a3f0b0b64584b46d900fae12964453b8ad085c15f18cf07303ca4db7dd73"
    )

    // Two-step vector from digest.coax
    expect(
      computeAtifStepsDigest([
        { source: "user", message: "hi", step_id: 1 },
        {
          metrics: { completion_tokens: 5, prompt_tokens: 10 },
          message: "ok",
          step_id: 2,
          source: "agent"
        }
      ])
    ).toBe("fa7a3207fb5b7f5af13282301653bea3a553cb0ec07f61e9542131273d5fb5e6")
  })

  it("blocks unredacted secrets while never false-flagging task-/disk-/ask-/mask-/desk- prose", () => {
    const clean =
      "Check task-1, disk-space, ask-user, mask-id, desk-top, and [REDACTED_SECRET] Bearer [REDACTED_BEARER]"
    expect(scanAtifForSecrets(clean)).toEqual({ ok: true })

    const planted: ReadonlyArray<[string, string]> = [
      ["private_key_pem", "-----BEGIN RSA PRIVATE KEY-----\nMIIE..."],
      ["openagents_token", "token oa_pat_REALTOKEN1234567890"],
      ["openagents_token", "oa_at_eyJzdWIiOiJhY3RfMSJ9.abcdef1234567890"],
      ["openagents_token", "smct_machine-secret-9999"],
      ["anthropic_key", "sk-ant-api03-abcdefghijklmnop1234"],
      ["provider_sk_key", "sk-proj-abcdefghijklmnopqrstuvwxyz1234"],
      ["aws_access_key", "AKIAIOSFODNN7EXAMPLE"],
      ["github_token", `ghp_${"A9".repeat(18)}`],
      ["gitlab_token", "glpat-abcdefghijklmnop1234"],
      ["google_api_key", `AIza${"B".repeat(35)}`],
      ["slack_token", "xoxb-1234567890-abcdefghijk"],
      ["nostr_nsec", `nsec1${"q".repeat(58)}`],
      ["jwt_token", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"],
      ["bearer_token", "Authorization: Bearer super_secret_token_value_1234567890"],
      ["env_secret_assignment", "DATABASE_PASSWORD=verysecretpassword123"]
    ]

    for (const [expectedRule, sample] of planted) {
      const res = scanAtifForSecrets(sample)
      expect(res.ok, `expected secret detection for ${expectedRule}`).toBe(false)
      if (!res.ok) {
        expect(res.rule).toBe(expectedRule)
      }
    }
  })

  it("normalizes single-object ATIF v1.8 JSON documents into canonical ATIF-v2.0 .atif.jsonl", () => {
    const doc = JSON.stringify({
      schema_version: "ATIF-v1.8",
      session_id: "codex-doc-1",
      agent: { name: "codex", model_name: "gpt-5.4" },
      extra: { source_harness: "codex", cwd: "~/work/openagents" },
      steps: [
        { step_id: 1, source: "user", message: "Inspect task-1 disk-space usage" },
        { step_id: 2, source: "agent", message: "All clean.", model_name: "gpt-5.4" }
      ]
    })
    const res = parseAndValidateAtif(doc)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.parsed.schemaVersion).toBe("ATIF-v2.0")
      expect(res.parsed.sourceHarness).toBe("codex")
      expect(res.parsed.stepCount).toBe(2)
      expect(res.parsed.project).toBe("openagents")
      expect(res.parsed.canonicalAtifJsonl.startsWith('{"type":"meta"')).toBe(true)
      expect(res.parsed.canonicalAtifJsonl).toContain('"schema_version":"ATIF-v2.0"')
    }
  })
})

describe("ATIF Trace Archive REST API & MCP 2026-07-28 data mining (#14184)", () => {
  it("supports single-shot upload, idempotent dedup, batch check, search, step slicing, stats, isolation, and delete", async () => {
    const { handler, dispose } = buildTestHandler()
    try {
      const authA = bearerFor("acct_alice")
      const authB = bearerFor("acct_bob")

      // 1. Unauthenticated upload rejected
      const unauth = await handler(
        new Request("http://localhost/api/v1/traces", { method: "POST", body: sampleAtifLog() })
      )
      expect(unauth.status).toBe(401)

      // 2. Unredacted secret rejected fail-closed with 422
      const leaky = sampleAtifLog({ userMsg: "My token is oa_pat_SUPERSECRET1234567890" })
      const leakRes = await handler(
        new Request("http://localhost/api/v1/traces", {
          method: "POST",
          headers: { authorization: authA, "content-type": "application/jsonl" },
          body: leaky
        })
      )
      expect(leakRes.status).toBe(422)
      const leakJson = (await leakRes.json()) as { code: string; rule: string }
      expect(leakJson.code).toBe("secret_detected")
      expect(leakJson.rule).toBe("openagents_token")

      // 3. Upload Antigravity, Claude, and Codex chats for Alice
      const agyRaw = sampleAtifLog({
        sessionId: "agy-1",
        sourceHarness: "antigravity",
        agentName: "antigravity",
        model: "gemini-4-neon",
        userMsg: "Migrate Convex storage for historical chats",
        toolName: "run_command",
        toolError: true,
        obsContent: "ImportFailedError: Id not exported from @openagentsinc/server-core"
      })
      const claudeRaw = sampleAtifLog({
        sessionId: "claude-1",
        sourceHarness: "claude",
        agentName: "claude-code",
        model: "claude-opus-5",
        cwd: "~/work/openagents.com",
        userMsg: "Fix WorkOS callback cookie headers",
        toolName: "Edit",
        toolError: false
      })

      const up1 = await handler(
        new Request("http://localhost/api/v1/traces?tags=migration,archive", {
          method: "POST",
          headers: { authorization: authA, "content-type": "application/jsonl" },
          body: agyRaw
        })
      )
      expect(up1.status).toBe(201)
      const up1Json = (await up1.json()) as { created: boolean; trace: { id: string; artifactSha256: string; sourceHarness: string; failedToolCallCount: number } }
      expect(up1Json.created).toBe(true)
      expect(up1Json.trace.sourceHarness).toBe("antigravity")
      expect(up1Json.trace.failedToolCallCount).toBe(1)

      // 4. Re-upload same Antigravity trace -> 200 idempotent dedup
      const up1Dup = await handler(
        new Request("http://localhost/api/v1/traces", {
          method: "POST",
          headers: { authorization: authA, "content-type": "application/jsonl" },
          body: agyRaw
        })
      )
      expect(up1Dup.status).toBe(200)
      const up1DupJson = (await up1Dup.json()) as { created: boolean; trace: { id: string } }
      expect(up1DupJson.created).toBe(false)
      expect(up1DupJson.trace.id).toBe(up1Json.trace.id)

      // 5. Batch digest check
      const checkRes = await handler(
        new Request("http://localhost/api/v1/traces/check", {
          method: "POST",
          headers: { authorization: authA, "content-type": "application/json" },
          body: JSON.stringify({
            digests: [up1Json.trace.artifactSha256, "0".repeat(64)]
          })
        })
      )
      expect(checkRes.status).toBe(200)
      const checkJson = (await checkRes.json()) as { existing: Record<string, string> }
      expect(checkJson.existing[up1Json.trace.artifactSha256]).toBe(up1Json.trace.id)
      expect(checkJson.existing["0".repeat(64)]).toBeUndefined()

      // 6. Upload Claude trace via JSON envelope
      const up2 = await handler(
        new Request("http://localhost/api/v1/traces", {
          method: "POST",
          headers: { authorization: authA, "content-type": "application/json" },
          body: JSON.stringify({ atif: claudeRaw, project: "openagents.com", tags: ["auth"] })
        })
      )
      expect(up2.status).toBe(201)

      // 7. Account isolation: Bob sees 0 traces and gets 404 on Alice's trace
      const bobList = await handler(
        new Request("http://localhost/api/v1/traces", { headers: { authorization: authB } })
      )
      expect(((await bobList.json()) as { traces: Array<unknown> }).traces).toHaveLength(0)

      const bobGet = await handler(
        new Request(`http://localhost/api/v1/traces/${up1Json.trace.id}`, {
          headers: { authorization: authB }
        })
      )
      expect(bobGet.status).toBe(404)

      // 8. Search across historical traces with step snippets
      const searchRes = await handler(
        new Request("http://localhost/api/v1/traces/search?q=ImportFailedError&errorsOnly=true", {
          headers: { authorization: authA }
        })
      )
      expect(searchRes.status).toBe(200)
      const searchJson = (await searchRes.json()) as {
        hits: Array<{ trace: { id: string }; matches: Array<{ stepId: number; hasError: boolean; snippet: string }> }>
      }
      expect(searchJson.hits).toHaveLength(1)
      expect(searchJson.hits[0]!.trace.id).toBe(up1Json.trace.id)
      expect(searchJson.hits[0]!.matches[0]!.stepId).toBe(2)
      expect(searchJson.hits[0]!.matches[0]!.hasError).toBe(true)

      // 9. Paginated step slicer & raw download
      const stepsRes = await handler(
        new Request(`http://localhost/api/v1/traces/${up1Json.trace.id}/steps?errorsOnly=true`, {
          headers: { authorization: authA }
        })
      )
      expect(stepsRes.status).toBe(200)
      const stepsJson = (await stepsRes.json()) as { totalSteps: number; matchedSteps: number; steps: Array<{ stepId: number }> }
      expect(stepsJson.totalSteps).toBe(3)
      expect(stepsJson.matchedSteps).toBe(1)
      expect(stepsJson.steps[0]!.stepId).toBe(2)

      const rawRes = await handler(
        new Request(`http://localhost/api/v1/traces/${up1Json.trace.id}/raw`, {
          headers: { authorization: authA }
        })
      )
      expect(rawRes.status).toBe(200)
      expect(await rawRes.text()).toBe(agyRaw)

      // 10. Aggregate stats & idempotent POST /api/v1/traces/upgrade-v2
      const upgradeRes = await handler(
        new Request("http://localhost/api/v1/traces/upgrade-v2", {
          method: "POST",
          headers: { authorization: authA, "content-type": "application/json" },
          body: "{}"
        })
      )
      expect(upgradeRes.status).toBe(200)
      const upgradeJson = (await upgradeRes.json()) as { scanned: number; upgraded: number; alreadyV2: number }
      expect(upgradeJson.scanned).toBe(2)
      expect(upgradeJson.alreadyV2).toBe(2)

      const statsRes = await handler(
        new Request("http://localhost/api/v1/traces/stats", { headers: { authorization: authA } })
      )
      expect(statsRes.status).toBe(200)
      const statsJson = (await statsRes.json()) as {
        stats: { totalTraces: number; totalFailedToolCalls: number; bySource: Array<{ name: string; count: number }> }
      }
      expect(statsJson.stats.totalTraces).toBe(2)
      expect(statsJson.stats.totalFailedToolCalls).toBe(1)
      expect(statsJson.stats.bySource.map((s) => s.name).sort()).toEqual(["antigravity", "claude"])

      // 11. Delete
      const delRes = await handler(
        new Request(`http://localhost/api/v1/traces/${up1Json.trace.id}`, {
          method: "DELETE",
          headers: { authorization: authA }
        })
      )
      expect(delRes.status).toBe(200)
      const afterDel = await handler(
        new Request(`http://localhost/api/v1/traces/${up1Json.trace.id}`, {
          headers: { authorization: authA }
        })
      )
      expect(afterDel.status).toBe(404)
    } finally {
      await dispose()
    }
  })

  it("supports stateless multi-chunk uploads for large traces (>512 KiB)", async () => {
    const { handler, dispose } = buildTestHandler()
    try {
      const auth = bearerFor("acct_chunker")
      // Build a ~700 KiB ATIF-v2.0 log split into 2 chunks
      const bigSteps = Array.from({ length: 140 }, (_, i) =>
        JSON.stringify({
          type: "step",
          session_id: "codex-big-1",
          trajectory_id: "codex-big-1",
          step: {
            step_id: i + 1,
            source: i % 2 === 0 ? "user" : "agent",
            content: [{ type: "text", text: `Step ${i + 1}: ${"x".repeat(4800)}` }]
          }
        })
      )
      const bigLog = [
        JSON.stringify({
          type: "meta",
          meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" }
        }),
        JSON.stringify({
          type: "trajectory",
          session_id: "codex-big-1",
          trajectory_id: "codex-big-1",
          trajectory: {
            status: "completed",
            agent: { name: "codex", model: { name: "gpt-5.4" } },
            extensions: { "com.openagents.trace": { source_harness: "codex" } }
          }
        }),
        ...bigSteps
      ].join("\n") + "\n"

      const fullBytes = Buffer.byteLength(bigLog, "utf8")
      expect(fullBytes).toBeGreaterThan(512 * 1024)
      const mid = Math.floor(bigLog.length / 2)
      const chunks = [bigLog.slice(0, mid), bigLog.slice(mid)]
      const fullSha = computeSha256Hex(bigLog)

      const startRes = await handler(
        new Request("http://localhost/api/v1/traces/uploads", {
          method: "POST",
          headers: { authorization: auth, "content-type": "application/json" },
          body: JSON.stringify({
            totalChunks: chunks.length,
            totalBytes: fullBytes,
            sha256: fullSha,
            source: "codex",
            project: "openagents"
          })
        })
      )
      expect(startRes.status).toBe(201)
      const { uploadId } = (await startRes.json()) as { uploadId: string }

      for (let i = 0; i < chunks.length; i++) {
        const putRes = await handler(
          new Request(`http://localhost/api/v1/traces/uploads/${uploadId}/chunks/${i}`, {
            method: "PUT",
            headers: {
              authorization: auth,
              "content-type": "application/octet-stream",
              "x-chunk-sha256": computeSha256Hex(chunks[i]!)
            },
            body: chunks[i]!
          })
        )
        expect(putRes.status).toBe(200)
      }

      const doneRes = await handler(
        new Request(`http://localhost/api/v1/traces/uploads/${uploadId}/complete`, {
          method: "POST",
          headers: { authorization: auth, "content-type": "application/json" },
          body: "{}"
        })
      )
      expect(doneRes.status).toBe(201)
      const doneJson = (await doneRes.json()) as { created: boolean; trace: { stepCount: number; artifactSha256: string } }
      expect(doneJson.created).toBe(true)
      expect(doneJson.trace.stepCount).toBe(140)
      expect(doneJson.trace.artifactSha256).toBe(fullSha)
    } finally {
      await dispose()
    }
  })

  it("exposes data-mining tools & resources over MCP 2026-07-28 with OAuth scope enforcement", async () => {
    const { handler, dispose, traceStore } = buildTestHandler()
    try {
      const ingestRes = await handler(
        new Request("http://localhost/api/v1/traces", {
          method: "POST",
          headers: {
            authorization: bearerFor("acct_miner"),
            "content-type": "application/jsonl"
          },
          body: sampleAtifLog({
            sessionId: "codex-mine-1",
            sourceHarness: "codex",
            agentName: "codex",
            model: "gpt-5.4",
            userMsg: "Benchmark Metal shader dispatch latency",
            toolName: "Bash",
            toolError: true,
            obsContent: "Metal pipeline timeout after 5000ms"
          })
        })
      )
      expect(ingestRes.status).toBe(201)
      const { trace } = (await ingestRes.json()) as { trace: { id: string } }
      expect(traceStore.mode).toBe("memory")

      const readToken = signMcpAccessToken(
        {
          accountId: "acct_miner",
          aud: "http://localhost/mcp",
          scopes: ["mcp:read"]
        },
        SECRET
      )
      const writeToken = signMcpAccessToken(
        {
          accountId: "acct_miner",
          aud: "http://localhost/mcp",
          scopes: ["mcp:read", "mcp:write"]
        },
        SECRET
      )

      const mcpCall = (
        token: string,
        body: {
          readonly jsonrpc: "2.0"
          readonly id: number
          readonly method: string
          readonly params?: { readonly name?: string; readonly uri?: string; readonly [k: string]: unknown }
        }
      ) => {
        const target = body.params?.name ?? body.params?.uri
        const payload = {
          ...body,
          params: {
            ...(body.params ?? {}),
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {}
            }
          }
        }
        return handler(
          new Request("http://localhost/mcp", {
            method: "POST",
            headers: {
              host: "localhost",
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              "mcp-protocol-version": "2026-07-28",
              "mcp-method": body.method,
              ...(target ? { "mcp-name": target } : {})
            },
            body: JSON.stringify(payload)
          })
        )
      }

      // 1. search_traces via MCP
      const searchResp = await mcpCall(readToken, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "search_traces",
          arguments: { query: "Metal pipeline timeout", source: "codex", errors_only: true }
        }
      })
      expect(searchResp.status).toBe(200)
      const searchRpc = (await searchResp.json()) as {
        result: { structuredContent: { hits: Array<{ trace: { id: string }; matches: Array<{ stepId: number }> }> } }
      }
      expect(searchRpc.result.structuredContent.hits).toHaveLength(1)
      expect(searchRpc.result.structuredContent.hits[0]!.trace.id).toBe(trace.id)

      // 2. trace_stats via MCP
      const statsResp = await mcpCall(readToken, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "trace_stats", arguments: {} }
      })
      expect(statsResp.status).toBe(200)
      const statsRpc = (await statsResp.json()) as {
        result: { structuredContent: { stats: { totalTraces: number; totalFailedToolCalls: number } } }
      }
      expect(statsRpc.result.structuredContent.stats.totalTraces).toBe(1)
      expect(statsRpc.result.structuredContent.stats.totalFailedToolCalls).toBe(1)

      // 3. Read resource openagents://traces/{traceId}
      const resResp = await mcpCall(readToken, {
        jsonrpc: "2.0",
        id: 3,
        method: "resources/read",
        params: { uri: `openagents://traces/${trace.id}` }
      })
      expect(resResp.status).toBe(200)
      const resRpc = (await resResp.json()) as { result: { contents: Array<{ text: string }> } }
      const resData = JSON.parse(resRpc.result.contents[0]!.text) as { trace: { id: string }; totalSteps: number }
      expect(resData.trace.id).toBe(trace.id)
      expect(resData.totalSteps).toBe(3)

      // 4. delete_trace requires mcp:write -> 403 on read-only token, 200 on write token
      const delDenied = await mcpCall(readToken, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "delete_trace", arguments: { trace_id: trace.id } }
      })
      expect(delDenied.status).toBe(403)

      const delOk = await mcpCall(writeToken, {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "delete_trace", arguments: { trace_id: trace.id } }
      })
      expect(delOk.status).toBe(200)
      const delRpc = (await delOk.json()) as { result: { structuredContent: { deleted: boolean } } }
      expect(delRpc.result.structuredContent.deleted).toBe(true)
    } finally {
      await dispose()
    }
  })
})
