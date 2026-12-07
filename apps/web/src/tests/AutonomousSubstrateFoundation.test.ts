import http from "node:http"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { McpClient, McpProtocol } from "effect/ai"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import {
  admitEventDispatch,
  areWorkflowBoundsValid,
  evaluateFourTripwireCutoff,
  evaluateOutboundNetworkPolicy,
  evaluateSubscriptionFilter,
  formatUsdMicrosDecimal,
  OA_PROXY_INJECTED_PLACEHOLDER,
  shouldRetryWorkflowStep,
  validateFilterPredicateDepth
} from "@openagentsinc/shared/autonomous-substrate.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { McpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { AutonomousSubstrateRoutes } from "../server/routes/autonomousSubstrateRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

describe("Foundation 3 (#14469): Pub/Sub Event Bus, Zero-Compute Wait Workflows, Sandbox Outbound Credential Proxy & 4-Tripwire USD Cutoff Guard", () => {
  it("mirrors #authority workflow-cutoff-policy.coax & agent-proxy-policy.coax bounds, filters, egress guards, and USD tripwires", () => {
    expect(shouldRetryWorkflowStep("transient", 1, 3)).toBe(true)
    expect(shouldRetryWorkflowStep("transient", 3, 3)).toBe(false)
    expect(shouldRetryWorkflowStep("permission_denied", 1, 5)).toBe(false)
    expect(shouldRetryWorkflowStep("approval_required", 1, 5)).toBe(false)
    expect(shouldRetryWorkflowStep("insufficient_credit", 1, 5)).toBe(false)

    expect(areWorkflowBoundsValid({ stepCount: 100, forEachItems: 1700, maxParallel: 20 })).toBe(true)
    expect(areWorkflowBoundsValid({ stepCount: 101, forEachItems: 0, maxParallel: 1 })).toBe(false)
    expect(areWorkflowBoundsValid({ stepCount: 1, forEachItems: 1701, maxParallel: 1 })).toBe(false)
    expect(areWorkflowBoundsValid({ stepCount: 1, forEachItems: 0, maxParallel: 21 })).toBe(false)

    expect(admitEventDispatch({ payloadBytes: 65_536, deliveryDepth: 7, cutoffTripped: false })).toBe(true)
    expect(admitEventDispatch({ payloadBytes: 65_537, deliveryDepth: 0, cutoffTripped: false })).toBe(false)
    expect(admitEventDispatch({ payloadBytes: 128, deliveryDepth: 8, cutoffTripped: false })).toBe(false)
    expect(admitEventDispatch({ payloadBytes: 128, deliveryDepth: 0, cutoffTripped: true })).toBe(false)

    expect(formatUsdMicrosDecimal(0)).toBe("0.00")
    expect(formatUsdMicrosDecimal(7_000_000)).toBe("7.00")
    expect(formatUsdMicrosDecimal(8_500_000)).toBe("8.50")
    expect(formatUsdMicrosDecimal(10_000_000)).toBe("10.00")

    expect(
      evaluateFourTripwireCutoff({
        creditEventTripped: false,
        balanceUsdMicros: 20_000_000,
        minBalanceFloorMicros: 2_000_000,
        tagPeriodSpendMicros: 7_000_000,
        tagMonthlyCapMicros: 10_000_000,
        consecutiveLaneFailures: 0,
        maxConsecutiveFailures: 3
      })
    ).toBe("soft_tier_70_warn")

    expect(
      evaluateFourTripwireCutoff({
        creditEventTripped: false,
        balanceUsdMicros: 20_000_000,
        minBalanceFloorMicros: 2_000_000,
        tagPeriodSpendMicros: 8_500_000,
        tagMonthlyCapMicros: 10_000_000,
        consecutiveLaneFailures: 0,
        maxConsecutiveFailures: 3
      })
    ).toBe("soft_tier_85_conserve")

    expect(
      evaluateFourTripwireCutoff({
        creditEventTripped: false,
        balanceUsdMicros: 1_999_999,
        minBalanceFloorMicros: 2_000_000,
        tagPeriodSpendMicros: 0,
        tagMonthlyCapMicros: 10_000_000,
        consecutiveLaneFailures: 0,
        maxConsecutiveFailures: 3
      })
    ).toBe("cutoff_balance_floor")

    const depth4Pred = {
      op: "all" as const,
      predicates: [
        {
          op: "any" as const,
          predicates: [
            {
              op: "all" as const,
              predicates: [{ op: "eq" as const, pointer: "/pr/number", value: 42 }]
            }
          ]
        }
      ]
    }
    expect(validateFilterPredicateDepth(depth4Pred)).toBe(true)
    expect(
      validateFilterPredicateDepth({
        op: "all",
        predicates: [depth4Pred]
      })
    ).toBe(false)
    expect(evaluateSubscriptionFilter(depth4Pred, { pr: { number: 42 } })).toBe(true)
    expect(evaluateSubscriptionFilter(depth4Pred, { pr: { number: 99 } })).toBe(false)

    const ruleA = {
      policy_id: "ep_1",
      vault_id: "v_1",
      credential_name: "gh",
      hosts: ["api.github.com"],
      format: "bearer" as const,
      allow_mutating_methods: false
    }
    expect(
      evaluateOutboundNetworkPolicy({
        targetUrl: "https://api.github.com/repos/OpenAgentsInc/openagents",
        method: "GET",
        headers: {
          Authorization: `Bearer ${OA_PROXY_INJECTED_PLACEHOLDER}`,
          "Sec-Fetch-Site": "cross-site"
        },
        rules: [ruleA]
      })
    ).toEqual({
      decision: "deny",
      code: "browser_credential_blocked",
      message: expect.any(String)
    })

    expect(
      evaluateOutboundNetworkPolicy({
        targetUrl: "https://api.github.com/repos/OpenAgentsInc/openagents",
        method: "GET",
        headers: { Authorization: `Bearer ${OA_PROXY_INJECTED_PLACEHOLDER}` },
        rules: [ruleA, { ...ruleA, policy_id: "ep_2" }]
      })
    ).toEqual({
      decision: "deny",
      code: "domain_collision",
      message: expect.any(String)
    })
  })

  it("executes pub/sub events, 30d idempotency, zero-compute wait workflows, sealed outbound credential proxy, and 4-tripwire USD cutoffs end-to-end", async () => {
    const prevBridgeToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = "sandbox-bridge-secret-token-14469"

    // 1. Start real local upstream target server verifying injected credentials
    const capturedUpstreamRequests: Array<{
      readonly method: string
      readonly url: string
      readonly authorization: string | undefined
      readonly sandboxHeader: string | undefined
    }> = []
    const upstreamServer = http.createServer((req, res) => {
      capturedUpstreamRequests.push({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        authorization: req.headers["authorization"],
        sandboxHeader: req.headers["x-oa-sandbox-token"] as string | undefined
      })
      res.statusCode = 200
      res.setHeader("content-type", "application/json")
      res.setHeader("authorization", "should-be-stripped-on-return")
      res.end(
        JSON.stringify({
          upstream_ok: true,
          path: req.url,
          method: req.method
        })
      )
    })
    await new Promise<void>((resolve) => upstreamServer.listen(0, "127.0.0.1", () => resolve()))
    const upstreamPort = (upstreamServer.address() as { port: number }).port

    // 2. Boot live OpenAgents HTTP + MCP server with ActionInvoke + AutonomousSubstrate
    const secret = "foundation-3-autonomous-substrate-secret-0123!"
    const storeCtx = await Effect.runPromise(Effect.scoped(Layer.build(SessionEventStore.layerMemory)))
    const storeInstance = Context.get(storeCtx, SessionEventStore)
    const actionInvokeInstance = ActionInvokeService.makeMemory()
    const substrateInstance = AutonomousSubstrateService.makeMemory({
      actionInvoke: actionInvokeInstance,
      allowLoopbackEgressForTest: true
    })

    const authInstance = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })

    const baseStores = Layer.mergeAll(
      Layer.succeed(Auth, authInstance),
      Layer.succeed(SessionEventStore, storeInstance),
      Layer.succeed(ActionInvokeService, actionInvokeInstance),
      Layer.succeed(AutonomousSubstrateService, substrateInstance),
      WorkerBackend.layerUnattached(),
      DesktopHostHub.layerMemory,
      WorkspaceService.layerFromEnv
    )
    const controlPlane = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
    const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(controlPlane))
    const serverLayer = Layer.mergeAll(
      ActionInvokeRoutes,
      AutonomousSubstrateRoutes,
      McpHttpRoutes,
      HttpServer.layerServices
    ).pipe(
      Layer.provide(Layer.mergeAll(controlPlane, bridgeLayer)),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(serverLayer)
    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.from(c))
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
      const addr = server.address() as { port: number }
      const init: RequestInit = {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(req.method !== "GET" && req.method !== "HEAD" && body !== undefined
          ? { body: new Uint8Array(body) }
          : {})
      }
      const webReq = new Request(`http://127.0.0.1:${addr.port}${req.url || "/"}`, init)
      const webRes = await handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as { port: number }).port
    const baseUrl = `http://127.0.0.1:${port}`
    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )

    const invokeHttp = async (
      action: string,
      input: Record<string, unknown>,
      extra?: { readonly idempotencyKey?: string }
    ) => {
      const resp = await fetch(`${baseUrl}/api/v1/invoke`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${aliceToken}`
        },
        body: JSON.stringify({
          action,
          scope: "project",
          scope_id: "proj_factory",
          input,
          options: {
            version: 1,
            ...(extra?.idempotencyKey ? { idempotency_key: extra.idempotencyKey } : {})
          }
        }),
        signal: AbortSignal.timeout(10_000)
      })
      return { status: resp.status, body: (await resp.json()) as Record<string, any> }
    }

    try {
      // A. Define custom workspace event + per_conversation subscription + tag it
      const evCreated = await invokeHttp("openagents.event.create", {
        event_type: "acme.ci.finished",
        version: 1,
        conversation_path: "/pr_number",
        description: "CI check suite completed for a PR"
      })
      expect(evCreated.status).toBe(200)
      expect(evCreated.body.result.event.conversation_path).toBe("/pr_number")

      const subCreated = await invokeHttp("openagents.subscription.create", {
        event_type: "acme.ci.finished",
        target_kind: "conversation",
        target_id: "conv_ci_triage",
        session_policy: "per_conversation",
        filter: {
          op: "all",
          predicates: [
            { op: "eq", pointer: "/repo", value: "openagents" },
            { op: "in", pointer: "/status", values: ["passed", "flaky"] }
          ]
        }
      })
      expect(subCreated.status).toBe(200)
      const subId = subCreated.body.result.subscription.subscription_id as string

      const tagSub = await invokeHttp("openagents.tag.assign", {
        tag: "system:ci-autopilot",
        targets: [{ resource_type: "subscription", resource_id: subId }]
      })
      expect(tagSub.status).toBe(200)

      // Dispatch PR 10 event twice with same idempotency_key -> deduplicated!
      const disp1 = await invokeHttp("openagents.event.dispatch", {
        event_type: "acme.ci.finished",
        idempotency_key: "ci-occ-10-a",
        data: { repo: "openagents", pr_number: 10, status: "passed" }
      })
      expect(disp1.status).toBe(200)
      expect(disp1.body.result.deduplicated).toBe(false)
      expect(disp1.body.result.triggered_subscriptions).toHaveLength(1)
      const pr10SessionId = disp1.body.result.triggered_subscriptions[0].session_id as string
      expect(pr10SessionId).toMatch(/^asess_/)

      const disp1Replay = await invokeHttp("openagents.event.dispatch", {
        event_type: "acme.ci.finished",
        idempotency_key: "ci-occ-10-a",
        data: { repo: "openagents", pr_number: 10, status: "passed" }
      })
      expect(disp1Replay.status).toBe(200)
      expect(disp1Replay.body.result.deduplicated).toBe(true)
      expect(disp1Replay.body.result.occurrence_id).toBe(disp1.body.result.occurrence_id)

      // Mutated payload with same idempotency_key -> 409 conflict
      const disp1Conflict = await invokeHttp("openagents.event.dispatch", {
        event_type: "acme.ci.finished",
        idempotency_key: "ci-occ-10-a",
        data: { repo: "openagents", pr_number: 10, status: "flaky" }
      })
      expect(disp1Conflict.status).toBe(409)
      expect(disp1Conflict.body.error.code).toBe("conflict")

      // Second event on PR 10 reuses per_conversation session_id; PR 11 gets a fresh session_id
      const dispPr10Followup = await invokeHttp("openagents.event.dispatch", {
        event_type: "acme.ci.finished",
        idempotency_key: "ci-occ-10-b",
        data: { repo: "openagents", pr_number: 10, status: "flaky" }
      })
      expect(dispPr10Followup.body.result.triggered_subscriptions[0].session_id).toBe(pr10SessionId)

      const dispPr11 = await invokeHttp("openagents.event.dispatch", {
        event_type: "acme.ci.finished",
        idempotency_key: "ci-occ-11-a",
        data: { repo: "openagents", pr_number: 11, status: "passed" }
      })
      expect(dispPr11.body.result.triggered_subscriptions[0].session_id).not.toBe(pr10SessionId)

      // B. Declarative Workflow with parallel + for_each + zero-compute wait + post-wait $event interpolation
      const wfCreated = await invokeHttp("openagents.workflow.create", {
        name: "ci-gate-release",
        description: "Precheck targets, park at zero compute for PR 42 CI, then stamp release tag"
      })
      expect(wfCreated.status).toBe(200)
      const workflowId = wfCreated.body.result.workflow.workflow_id as string

      const wfPublished = await invokeHttp("openagents.workflow.publish", {
        workflow_id: workflowId,
        activate: true,
        steps: [
          {
            id: "step_parallel_inspect",
            kind: "parallel",
            branches: [
              { id: "events_snapshot", action: "openagents.event.list", input: {} },
              { id: "subs_snapshot", action: "openagents.subscription.list", input: {} }
            ]
          },
          {
            id: "step_foreach_precheck",
            kind: "for_each",
            items_pointer: "/targets",
            max_parallel: 2,
            action: "openagents.tag.assign",
            input_template: {
              tag: "stage:prechecked",
              targets: [{ resource_type: "artifact", resource_id: "$item/id" }]
            }
          },
          {
            id: "wait_pr_42_ci",
            kind: "wait",
            event_type: "acme.ci.finished",
            filter: {
              op: "all",
              predicates: [
                { op: "eq", pointer: "/pr_number", value: 42 },
                { op: "eq", pointer: "/status", value: "passed" }
              ]
            }
          },
          {
            id: "step_stamp_release",
            kind: "call.action",
            action: "openagents.tag.assign",
            input: {
              tag: "$event/release_tag",
              targets: [{ resource_type: "workflow", resource_id: workflowId }]
            }
          }
        ]
      })
      expect(wfPublished.status).toBe(200)
      expect(wfPublished.body.result.active_revision).toBe(1)

      const wfInvoked = await invokeHttp("openagents.workflow.invoke", {
        workflow_id: workflowId,
        input: {
          targets: [{ id: "art_alpha" }, { id: "art_beta" }]
        }
      })
      expect(wfInvoked.status).toBe(200)
      const runId = wfInvoked.body.result.run.run_id as string
      expect(wfInvoked.body.result.run.status).toBe("waiting")
      expect(wfInvoked.body.result.run.waiting_on_event_type).toBe("acme.ci.finished")
      expect(wfInvoked.body.result.run.waiting_on_step_id).toBe("wait_pr_42_ci")

      // Non-matching PR 99 event does NOT wake the parked run
      const nonMatchingDisp = await invokeHttp("openagents.event.dispatch", {
        event_type: "acme.ci.finished",
        data: { repo: "openagents", pr_number: 99, status: "passed", release_tag: "rel:wrong" }
      })
      expect(nonMatchingDisp.body.result.resumed_workflow_runs).toEqual([])

      const stillWaiting = await invokeHttp("openagents.workflow.get_run", { run_id: runId })
      expect(stillWaiting.body.result.run.status).toBe("waiting")

      // Matching PR 42 event dispatched over live MCP `invoke_workspace_action` wakes & finishes the run!
      const mcpLayer = McpClient.layerHttp({
        name: "foundation-3-mcp-client",
        version: "1.0.0",
        url: `${baseUrl}/mcp`,
        protocol: McpProtocol.v2026_07_28,
        headers: { Authorization: `Bearer ${aliceToken}` }
      }).pipe(Layer.provide(FetchHttpClient.layer))

      const mcpWakeResult = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function*() {
            const client = yield* McpClient.McpClient
            const tools = yield* client.listTools()
            const invokeTool = tools.find((t) => t.name === "invoke_workspace_action")!
            return yield* client.callTool({
              tool: invokeTool,
              arguments: {
                action: "openagents.event.dispatch",
                scope: "project",
                scope_id: "proj_factory",
                input: {
                  event_type: "acme.ci.finished",
                  data: {
                    repo: "openagents",
                    pr_number: 42,
                    status: "passed",
                    release_tag: "release:v2026.12.07"
                  }
                }
              }
            })
          }).pipe(Effect.provide(mcpLayer))
        )
      )
      expect(mcpWakeResult.isError).not.toBe(true)
      const mcpText =
        mcpWakeResult.content.find((c): c is { type: "text"; text: string } => c.type === "text")
          ?.text ?? "{}"
      const mcpParsed =
        (mcpWakeResult.structuredContent as Record<string, any> | undefined) ??
        (JSON.parse(mcpText) as Record<string, any>)
      expect(mcpParsed.action).toBe("openagents.event.dispatch")
      expect(mcpParsed.result.resumed_workflow_runs).toContain(runId)

      const finishedRun = await invokeHttp("openagents.workflow.get_run", { run_id: runId })
      expect(finishedRun.body.result.run.status).toBe("succeeded")
      expect(finishedRun.body.result.run.waiting_on_event_type).toBeNull()

      const wfTags = await invokeHttp("openagents.tag.of", {
        resource_type: "workflow",
        resource_id: workflowId
      })
      expect(wfTags.body.result.tags.map((t: { name: string }) => t.name)).toContain(
        "release:v2026.12.07"
      )

      // C. Zero-secret sandbox outbound credential proxy (AES-256-GCM sealed at rest)
      const REAL_SECRET = "ghs_top_secret_token_never_in_guest_9911"
      const policyUpsert = await invokeHttp("openagents.egress_policy.upsert", {
        policy_id: "epol_local_ci",
        vault_id: "vault_ci_prod",
        credential_name: "github_bot_pat",
        secret_value: REAL_SECRET,
        hosts: ["127.0.0.1"],
        format: "bearer",
        allow_mutating_methods: false
      })
      expect(policyUpsert.status).toBe(200)
      expect(JSON.stringify(policyUpsert.body)).not.toContain(REAL_SECRET)

      const policyList = await invokeHttp("openagents.egress_policy.list", {})
      expect(policyList.status).toBe(200)
      expect(policyList.body.result.count).toBe(1)
      expect(JSON.stringify(policyList.body)).not.toContain(REAL_SECRET)

      // Sandbox bridge internal route without token -> 401
      const unauthProxyResp = await fetch(`${baseUrl}/api/internal/sandbox/egress-proxy`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accountId: "acct_alice",
          scope: "project",
          scope_id: "proj_factory",
          url: `http://127.0.0.1:${upstreamPort}/v1/checks`
        }),
        signal: AbortSignal.timeout(10_000)
      })
      expect(unauthProxyResp.status).toBe(401)

      // Valid sandbox bridge egress proxy call -> injects decrypted secret outside guest, strips x-oa-* & upstream auth
      const goodProxyResp = await fetch(`${baseUrl}/api/internal/sandbox/egress-proxy`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": "sandbox-bridge-secret-token-14469"
        },
        body: JSON.stringify({
          accountId: "acct_alice",
          scope: "project",
          scope_id: "proj_factory",
          url: `http://127.0.0.1:${upstreamPort}/v1/checks?pr=42`,
          method: "GET",
          headers: {
            Authorization: `Bearer ${OA_PROXY_INJECTED_PLACEHOLDER}`,
            "x-oa-sandbox-token": "should-never-forward"
          }
        }),
        signal: AbortSignal.timeout(10_000)
      })
      expect(goodProxyResp.status).toBe(200)
      const goodProxyJson = (await goodProxyResp.json()) as Record<string, any>
      expect(goodProxyJson.status).toBe(200)
      expect(goodProxyJson.injected_policy_id).toBe("epol_local_ci")
      expect(JSON.stringify(goodProxyJson)).not.toContain(REAL_SECRET)
      expect(goodProxyJson.headers["authorization"]).toBeUndefined()
      expect(capturedUpstreamRequests).toHaveLength(1)
      expect(capturedUpstreamRequests[0]!.authorization).toBe(`Bearer ${REAL_SECRET}`)
      expect(capturedUpstreamRequests[0]!.sandboxHeader).toBeUndefined()

      // Browser Sec-Fetch-Site blocked -> 403
      const browserBlocked = await fetch(`${baseUrl}/api/v1/egress-proxy`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${aliceToken}`
        },
        body: JSON.stringify({
          scope: "project",
          scope_id: "proj_factory",
          url: `http://127.0.0.1:${upstreamPort}/v1/checks`,
          method: "GET",
          headers: {
            Authorization: `Bearer ${OA_PROXY_INJECTED_PLACEHOLDER}`,
            "Sec-Fetch-Site": "cross-site"
          }
        }),
        signal: AbortSignal.timeout(10_000)
      })
      expect(browserBlocked.status).toBe(403)
      expect(((await browserBlocked.json()) as any).error.code).toBe("browser_credential_blocked")

      // Mutating POST on read-only rule -> 403 method_not_allowed
      const methodBlocked = await fetch(`${baseUrl}/api/v1/egress-proxy`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${aliceToken}`
        },
        body: JSON.stringify({
          scope: "project",
          scope_id: "proj_factory",
          url: `http://127.0.0.1:${upstreamPort}/v1/merge`,
          method: "POST",
          headers: { Authorization: `Bearer ${OA_PROXY_INJECTED_PLACEHOLDER}` },
          body: "{}"
        }),
        signal: AbortSignal.timeout(10_000)
      })
      expect(methodBlocked.status).toBe(403)
      expect(((await methodBlocked.json()) as any).error.code).toBe("method_not_allowed")

      // Unregistered host -> 400 unregistered_domain
      const hostBlocked = await fetch(`${baseUrl}/api/v1/egress-proxy`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${aliceToken}`
        },
        body: JSON.stringify({
          scope: "project",
          scope_id: "proj_factory",
          url: "https://unregistered.example.com/exfil",
          method: "GET"
        }),
        signal: AbortSignal.timeout(10_000)
      })
      expect(hostBlocked.status).toBe(400)
      expect(((await hostBlocked.json()) as any).error.code).toBe("unregistered_domain")

      // D. 4-Tripwire USD Cutoff Guard (70% warn -> 85% conserve -> 100% hard cutoff + pause subscriptions)
      const cfgCutoff = await invokeHttp("openagents.guard.configure_cutoff", {
        tag: "system:ci-autopilot",
        min_balance_floor_usd_micros: 2_000_000,
        tag_monthly_cap_usd_micros: 10_000_000,
        max_consecutive_failures: 3
      })
      expect(cfgCutoff.status).toBe(200)
      expect(cfgCutoff.body.result.tag_monthly_cap_usd).toBe("10.00")

      await invokeHttp("openagents.billing.record_tag_usage", {
        tag: "system:ci-autopilot",
        amount_usd_micros: 7_000_000
      })
      const eval70 = await invokeHttp("openagents.guard.evaluate_cutoff", {
        tag: "system:ci-autopilot",
        balance_usd_micros: 20_000_000
      })
      expect(eval70.body.result.decision).toBe("soft_tier_70_warn")
      expect(eval70.body.result.hard_cutoff).toBe(false)
      expect(eval70.body.result.period_spend_usd).toBe("7.00")

      await invokeHttp("openagents.billing.record_tag_usage", {
        tag: "system:ci-autopilot",
        amount_usd_micros: 1_500_000
      })
      const eval85 = await invokeHttp("openagents.guard.evaluate_cutoff", {
        tag: "system:ci-autopilot",
        balance_usd_micros: 20_000_000
      })
      expect(eval85.body.result.decision).toBe("soft_tier_85_conserve")
      expect(eval85.body.result.hard_cutoff).toBe(false)
      expect(eval85.body.result.period_spend_usd).toBe("8.50")

      await invokeHttp("openagents.billing.record_tag_usage", {
        tag: "system:ci-autopilot",
        amount_usd_micros: 1_500_000
      })
      const eval100 = await invokeHttp("openagents.guard.evaluate_cutoff", {
        tag: "system:ci-autopilot",
        balance_usd_micros: 20_000_000
      })
      expect(eval100.body.result.decision).toBe("cutoff_tag_spend_cap")
      expect(eval100.body.result.hard_cutoff).toBe(true)
      expect(eval100.body.result.paused_subscriptions).toContain(subId)

      const subsAfterTrip = await invokeHttp("openagents.subscription.list", {})
      expect(subsAfterTrip.body.result.subscriptions[0].active).toBe(false)

      // Workflow invocation & event dispatch now fail closed with HTTP 429 cutoff_active!
      const wfBlocked = await invokeHttp("openagents.workflow.invoke", {
        workflow_id: workflowId,
        input: { targets: [] }
      })
      expect(wfBlocked.status).toBe(429)
      expect(wfBlocked.body.error.code).toBe("cutoff_active")

      const dispBlocked = await invokeHttp("openagents.event.dispatch", {
        event_type: "acme.ci.finished",
        data: { repo: "openagents", pr_number: 100, status: "passed" }
      })
      expect(dispBlocked.status).toBe(429)
      expect(dispBlocked.body.error.code).toBe("cutoff_active")

      // Reset CI guard and verify 3-strike failure-streak tripwire on a lane
      await invokeHttp("openagents.guard.configure_cutoff", {
        tag: "system:ci-autopilot",
        tag_monthly_cap_usd_micros: 50_000_000,
        max_consecutive_failures: 3,
        reset: true
      })
      await invokeHttp("openagents.guard.record_outcome", {
        tag: "system:ci-autopilot",
        lane: "deploy-prod",
        succeeded: false
      })
      await invokeHttp("openagents.guard.record_outcome", {
        tag: "system:ci-autopilot",
        lane: "deploy-prod",
        succeeded: false
      })
      await invokeHttp("openagents.guard.record_outcome", {
        tag: "system:ci-autopilot",
        lane: "deploy-prod",
        succeeded: false
      })
      const evalStreak = await invokeHttp("openagents.guard.evaluate_cutoff", {
        tag: "system:ci-autopilot",
        lane: "deploy-prod",
        balance_usd_micros: 20_000_000
      })
      expect(evalStreak.body.result.decision).toBe("cutoff_failure_streak")
      expect(evalStreak.body.result.hard_cutoff).toBe(true)
    } finally {
      if (prevBridgeToken === undefined) {
        delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      } else {
        process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeToken
      }
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await new Promise<void>((resolve) => upstreamServer.close(() => resolve()))
      await dispose()
    }
  })
})
