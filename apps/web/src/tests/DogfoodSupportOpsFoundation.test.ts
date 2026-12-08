import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  admitSupportInboundDelivery,
  admitSupportPlaybookDistill,
  routeSupportResponseDecision
} from "@openagentsinc/shared/dogfood-systems.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { DogfoodSystemsService } from "../server/DogfoodSystemsService.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { AutonomousSubstrateRoutes } from "../server/routes/autonomousSubstrateRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceDatabaseService } from "../server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../server/WorkspaceFunctionService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "../server/WorkspaceKnowledgeAndTelemetryService.ts"
import { WorkspaceMachineService } from "../server/WorkspaceMachineService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { WorkspaceWebsiteService } from "../server/WorkspaceWebsiteService.ts"

describe("Autonomous Multi-Agent Support Ops & Weekly Playbook Distillation (#14532)", () => {
  it("mirrors #authority dogfood-support-policy.coax dedupe, bot-self & <= 6 loop guard, confidence/sensitivity routing, and CAS distillation", () => {
    expect(
      admitSupportInboundDelivery({
        isDuplicateReceipt: true,
        isBotSelf: true,
        bodyBytes: 0,
        consecutiveAutoReplies: 99
      })
    ).toBe("dedupe_cached")
    expect(
      admitSupportInboundDelivery({
        isDuplicateReceipt: false,
        isBotSelf: true,
        bodyBytes: 120,
        consecutiveAutoReplies: 0
      })
    ).toBe("reject_bot_self")
    expect(
      admitSupportInboundDelivery({
        isDuplicateReceipt: false,
        isBotSelf: false,
        bodyBytes: 120,
        consecutiveAutoReplies: 6
      })
    ).toBe("loop_cap_escalate")

    expect(
      routeSupportResponseDecision({
        confidenceBps: 8_500,
        billingOrAccountMutation: false,
        securitySensitive: false,
        cutoffAllow: true
      })
    ).toBe("auto_reply")
    expect(
      routeSupportResponseDecision({
        confidenceBps: 9_900,
        billingOrAccountMutation: true,
        securitySensitive: false,
        cutoffAllow: true
      })
    ).toBe("escalate_human")
    expect(
      routeSupportResponseDecision({
        confidenceBps: 7_999,
        billingOrAccountMutation: false,
        securitySensitive: false,
        cutoffAllow: true
      })
    ).toBe("escalate_human")

    expect(
      admitSupportPlaybookDistill({
        resolvedVerifiedSinceLast: 2,
        expectedRevision: 1,
        currentRevision: 2
      })
    ).toBe("conflict_revision")
    expect(
      admitSupportPlaybookDistill({
        resolvedVerifiedSinceLast: 0,
        expectedRevision: 2,
        currentRevision: 2
      })
    ).toBe("noop_none_resolved")
    expect(
      admitSupportPlaybookDistill({
        resolvedVerifiedSinceLast: 1,
        expectedRevision: 2,
        currentRevision: 2
      })
    ).toBe("admit")
  })

  it("deduplicates inbound receipts, blocks bot/runaway loops, escalates billing/low-confidence tickets, and compounds resolved threads into /workspace/docs/SUPPORT_PLAYBOOK.md", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w4-support-"))
    const sqlitePath = path.join(tmpDir, "substrate.sqlite")
    const secret = "wave4-support-ops-secret-0123456789!"

    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )

    const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })
    const storeLayer = Layer.mergeAll(
      SessionEventStore.layerMemory,
      TeamProjectStore.layerMemory
    )
    const wsStoreLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(storeLayer))
    const auth = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const actionInvoke = ActionInvokeService.makeMemory({ persistence })
    const governance = WorkloadGovernanceService.makeMemory({ actionInvoke })
    const substrate = AutonomousSubstrateService.makeMemory({ actionInvoke })
    WorkspaceDatabaseService.makeMemory({
      actionInvoke,
      storageRoot: path.join(tmpDir, "dbs"),
      persistence
    })
    WorkspaceFunctionService.makeMemory({
      actionInvoke,
      workloadGovernance: governance,
      autonomousSubstrate: substrate
    })
    const machineSvc = WorkspaceMachineService.makeMemory({
      actionInvoke,
      storageRoot: path.join(tmpDir, "machines"),
      persistence
    })
    const websiteSvc = WorkspaceWebsiteService.makeMemory({
      actionInvoke,
      machineService: machineSvc,
      persistence
    })
    WorkspaceKnowledgeAndTelemetryService.makeMemory({ actionInvoke, persistence })

    const baseControl = SessionHub.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          wsStoreLayer,
          Layer.succeed(Auth, auth),
          Layer.succeed(ActionInvokeService, actionInvoke),
          Layer.succeed(AutonomousSubstrateService, substrate),
          Layer.succeed(WorkspaceMachineService, machineSvc),
          Layer.succeed(WorkspaceWebsiteService, websiteSvc),
          WorkerBackend.layerUnattached(),
          DesktopHostHub.layerMemory,
          WorkspaceService.layerFromEnv
        )
      )
    )
    const interactionLayer = InteractionService.layerMemory().pipe(
      Layer.provideMerge(baseControl)
    )
    const builtCtx = await Effect.runPromise(Effect.scoped(Layer.build(interactionLayer)))
    const interactionSvc = Context.get(builtCtx, InteractionService)
    const teamProjects = Context.get(builtCtx, TeamProjectStore)

    DogfoodSystemsService.makeMemory({
      actionInvoke,
      autonomousSubstrate: substrate,
      interactionService: interactionSvc,
      persistence
    })

    const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(interactionLayer))
    const serverLayer = Layer.mergeAll(
      ActionInvokeRoutes,
      AutonomousSubstrateRoutes,
      HttpServer.layerServices
    ).pipe(
      Layer.provide(Layer.mergeAll(interactionLayer, bridgeLayer)),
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
      const webRes = await handler(
        new Request(`http://127.0.0.1:${addr.port}${req.url ?? "/"}`, init)
      )
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    try {
      const createdProj = await Effect.runPromise(
        teamProjects.upsertProject("acct_alice", {
          name: "Support Ops Dogfood",
          githubRepo: "OpenAgentsInc/openagents"
        })
      )
      const projectId = createdProj.id

      const invokeProject = async (action: string, input: Record<string, unknown> = {}) => {
        const res = await fetch(`${origin}/api/v1/invoke`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${aliceToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            action,
            scope: "project",
            scope_id: projectId,
            input,
            options: { version: 1 }
          })
        })
        return { status: res.status, body: (await res.json()) as Record<string, any> }
      }

      // 1. Bootstrap Support Ops
      const boot = await invokeProject("openagents.dogfood.support_bootstrap")
      expect(boot.status).toBe(200)
      expect(boot.body.result.playbook_path).toBe("/workspace/docs/SUPPORT_PLAYBOOK.md")
      expect(boot.body.result.playbook_revision).toBe(1)
      const dbSlug = boot.body.result.database_slug as string

      // 2. Known playbook question auto-replies (`sdk-codegen-drift`) & deduplicates exact webhook retries
      const knownReq = {
        source: "slack",
        external_event_id: "ev_slack_001",
        thread_id: "thr_sdk_1",
        message: "Why does openagents sdk generate --check exit with code 1 on catalog drift?"
      }
      const ing1 = await invokeProject("openagents.dogfood.support_ingest_thread", knownReq)
      expect(ing1.status).toBe(200)
      expect(ing1.body.result.deduplicated).toBe(false)
      expect(ing1.body.result.route_decision).toBe("auto_reply")
      expect(ing1.body.result.matched_playbook).toBe(true)

      const ing1Dup = await invokeProject("openagents.dogfood.support_ingest_thread", knownReq)
      expect(ing1Dup.status).toBe(200)
      expect(ing1Dup.body.result.deduplicated).toBe(true)
      expect(ing1Dup.body.result.receipt_id).toBe(ing1.body.result.receipt_id)

      const receiptRows = await invokeProject("openagents.database.query", {
        database: dbSlug,
        sql: "SELECT COUNT(*) AS cnt FROM inbound_receipts WHERE source = ? AND external_event_id = ?",
        params: ["slack", "ev_slack_001"]
      })
      expect(receiptRows.body.result.rows[0].cnt).toBe(1)

      // 3. Reject bot-self messages (422) and block > 6 consecutive auto-replies
      const botSelf = await invokeProject("openagents.dogfood.support_ingest_thread", {
        source: "slack",
        external_event_id: "ev_bot_self_99",
        thread_id: "thr_sdk_1",
        is_bot_self: true,
        message: "Based on /workspace/docs/SUPPORT_PLAYBOOK.md..."
      })
      expect(botSelf.status).toBe(422)
      expect(botSelf.body.error.code).toBe("bot_self_rejected")

      for (let i = 2; i <= 6; i += 1) {
        const autoTurn = await invokeProject("openagents.dogfood.support_ingest_thread", {
          source: "slack",
          external_event_id: `ev_loop_${i}`,
          thread_id: "thr_sdk_1",
          message: "Still seeing openagents sdk generate --check exit code 1"
        })
        expect(autoTurn.status).toBe(200)
        expect(autoTurn.body.result.route_decision).toBe("auto_reply")
      }
      const turn7 = await invokeProject("openagents.dogfood.support_ingest_thread", {
        source: "slack",
        external_event_id: "ev_loop_7",
        thread_id: "thr_sdk_1",
        message: "Still seeing openagents sdk generate --check exit code 1"
      })
      expect(turn7.status).toBe(200)
      expect(turn7.body.result.loop_cap_tripped).toBe(true)
      expect(turn7.body.result.route_decision).toBe("escalate_human")
      expect(turn7.body.result.interaction_id).toBeTruthy()

      // 4. Billing-sensitive ticket NEVER auto-replies even with high confidence
      const billingTicket = await invokeProject("openagents.dogfood.support_ingest_thread", {
        source: "email",
        external_event_id: "ev_email_bill_1",
        thread_id: "thr_billing_1",
        confidence_bps: 9_800,
        message: "Please refund my $10.00 credit invoice from yesterday."
      })
      expect(billingTicket.status).toBe(200)
      expect(billingTicket.body.result.route_decision).toBe("escalate_human")
      expect(billingTicket.body.result.interaction_id).toBeTruthy()

      // 5. Novel MCP troubleshooting ticket escalates first, gets human-verified, distills under CAS + lease, and auto-answers next caller!
      const novelTicket = await invokeProject("openagents.dogfood.support_ingest_thread", {
        source: "slack",
        external_event_id: "ev_mcp_novel_1",
        thread_id: "thr_mcp_422",
        cluster_slug: "mcp-connections",
        message: "Remote proxy returns 422 invalid_tool_arguments on preflight schema validation"
      })
      expect(novelTicket.status).toBe(200)
      expect(novelTicket.body.result.matched_playbook).toBe(false)
      expect(novelTicket.body.result.route_decision).toBe("escalate_human")

      const resolved = await invokeProject("openagents.dogfood.support_resolve_thread", {
        thread_id: "thr_mcp_422",
        human_verified: true,
        resolution_summary:
          "Ensure tool arguments satisfy inputSchema required properties before invoking connection.mcp.call_tool."
      })
      expect(resolved.status).toBe(200)

      // Stale expected_revision fails closed (409)
      const staleDistill = await invokeProject("openagents.dogfood.support_distill_playbook", {
        expected_revision: 99
      })
      expect(staleDistill.status).toBe(409)
      expect(staleDistill.body.error.code).toBe("revision_conflict")

      // Valid CAS distillation increments playbook to revision 2
      const distilled = await invokeProject("openagents.dogfood.support_distill_playbook", {
        expected_revision: 1
      })
      expect(distilled.status).toBe(200)
      expect(distilled.body.result).toMatchObject({
        decision: "distilled",
        previous_revision: 1,
        playbook_revision: 2,
        distilled_count: 1
      })

      // Follow-up ticket on the exact same MCP issue now matches `/workspace/docs/SUPPORT_PLAYBOOK.md` via `openagents.kb.search`!
      const followUp = await invokeProject("openagents.dogfood.support_ingest_thread", {
        source: "slack",
        external_event_id: "ev_mcp_followup_2",
        thread_id: "thr_mcp_422_next",
        cluster_slug: "mcp-connections",
        message: "Getting 422 invalid_tool_arguments from preflight inputSchema on connection.mcp.call_tool"
      })
      expect(followUp.status).toBe(200)
      expect(followUp.body.result.matched_playbook).toBe(true)
      expect(followUp.body.result.route_decision).toBe("auto_reply")
      expect(followUp.body.result.drafted_reply).toContain(
        "Ensure tool arguments satisfy inputSchema required properties"
      )
      expect(followUp.body.result.cluster_mention_count).toBe(2)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await dispose()
      persistence.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
