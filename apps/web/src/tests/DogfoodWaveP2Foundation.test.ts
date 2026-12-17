import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  admitRefineryMergeHop,
  evaluateDocsMaintainerPreflight,
  evaluatePostDeployVerdict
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

describe("Dogfood Wave P2 (#14498): Two-Hop Release Refinery & Deploy-Triggered Books/Docs Maintainer", () => {
  it("mirrors #authority dogfood-refinery-policy.coax two-hop isolation, post-deploy telemetry verdicts, and zero-LLM docs preflight", () => {
    expect(
      admitRefineryMergeHop({
        cutoffTripped: false,
        specHashesMatch: true,
        hop1HadPushSecret: false,
        hop1VerifyPassed: true,
        independentReviewPassed: true,
        reviewerSameAsAuthor: false
      })
    ).toBe("admit")
    expect(
      admitRefineryMergeHop({
        cutoffTripped: false,
        specHashesMatch: false,
        hop1HadPushSecret: false,
        hop1VerifyPassed: true,
        independentReviewPassed: true,
        reviewerSameAsAuthor: false
      })
    ).toBe("refuse_spec_drift")
    expect(
      admitRefineryMergeHop({
        cutoffTripped: false,
        specHashesMatch: true,
        hop1HadPushSecret: false,
        hop1VerifyPassed: true,
        independentReviewPassed: true,
        reviewerSameAsAuthor: true
      })
    ).toBe("refuse_self_review")

    expect(
      evaluatePostDeployVerdict({ p95Ms: 80, baselineP95Ms: 100, rate5xxBps: 0 })
    ).toBe("healthy")
    expect(
      evaluatePostDeployVerdict({ p95Ms: 250, baselineP95Ms: 100, rate5xxBps: 0 })
    ).toBe("degraded_warn")
    expect(
      evaluatePostDeployVerdict({ p95Ms: 90, baselineP95Ms: 100, rate5xxBps: 600 })
    ).toBe("rollback_required")

    expect(
      evaluateDocsMaintainerPreflight({
        treeHashesEqual: true,
        touchedWatchedFiles: 4,
        bookCheckFailed: false,
        ambiguityBps: 0
      })
    ).toBe("noop_zero_tokens")
    expect(
      evaluateDocsMaintainerPreflight({
        treeHashesEqual: false,
        touchedWatchedFiles: 2,
        bookCheckFailed: false,
        ambiguityBps: 1_200
      })
    ).toBe("auto_propose_patch")
    expect(
      evaluateDocsMaintainerPreflight({
        treeHashesEqual: false,
        touchedWatchedFiles: 2,
        bookCheckFailed: true,
        ambiguityBps: 1_200
      })
    ).toBe("ask_maintainer_interaction")
  })

  it("bootstraps both dogfood systems, enforces Two-Hop Refinery isolation + spec-pinning, runs zero-LLM / lease-patched / Interaction-escalated Docs Maintainer, and serves live scorecard routes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-dogfood-p2-"))
    const sqlitePath = path.join(tmpDir, "substrate.sqlite")
    const secret = "dogfood-wave-p2-secret-0123456789!"

    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )
    const bobReviewerToken = signSessionToken(
      { accountId: "acct_bob", kind: "person", label: "Bob", email: "bob@openagents.com" },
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
    const interactionLayer = InteractionService.layerMemory().pipe(Layer.provideMerge(baseControl))
    const builtCtx = await Effect.runPromise(Effect.scoped(Layer.build(interactionLayer)))
    const interactionSvc = Context.get(builtCtx, InteractionService)
    const teamProjects = Context.get(builtCtx, TeamProjectStore)

    // Create a real project so InteractionService.createInteraction succeeds!
    const createdProj = await Effect.runPromise(
      teamProjects.upsertProject("acct_alice", {
        name: "OpenAgents Core Dogfood",
        githubRepo: "OpenAgentsInc/openagents"
      })
    )
    const projectId = createdProj.id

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
        new Request(`http://127.0.0.1:${addr.port}${req.url || "/"}`, init)
      )
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    const invokeAs = async (bearer: string, action: string, input: Record<string, unknown> = {}) => {
      const r = await fetch(`${origin}/api/v1/invoke`, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({
          action,
          scope: "project",
          scope_id: projectId,
          input,
          options: { version: 1 }
        }),
        signal: AbortSignal.timeout(15_000)
      })
      return { status: r.status, body: (await r.json()) as Record<string, any> }
    }

    try {
      // 1. Bootstrap both dogfood systems (`sys:release-refinery` + `sys:docs-maintainer`)
      const boot = await invokeAs(aliceToken, "openagents.dogfood.bootstrap_systems", {
        website_slug: "oa-dogfood"
      })
      expect(boot.status).toBe(200)
      expect(boot.body.result.serve_path).toBe("/sites/oa-dogfood")

      // 2. Submit spec-pinned candidate change (by Alice)
      const specV1 = "# Spec: Add 24-bin histograms\nAll checks must pass with 0 mutants."
      const submitted = await invokeAs(aliceToken, "openagents.dogfood.refinery_submit", {
        change_id: "chg_hist_01",
        title: "Add 24-bin histograms",
        spec_markdown: specV1,
        baseline_p95_ms: 100
      })
      expect(submitted.status).toBe(200)

      // 3. Run Hop 1 inside unprivileged verify machine (`0` push secrets)
      const hop1 = await invokeAs(aliceToken, "openagents.dogfood.refinery_verify_hop", {
        change_id: "chg_hist_01",
        verify_command: 'printf "all-checks-green"'
      })
      expect(hop1.status).toBe(200)
      expect(hop1.body.result.hop1_verify_passed).toBe(true)
      expect(hop1.body.result.hop1_had_push_secret).toBe(false)

      // 4. Self-review by Alice MUST be refused (`403 refuse_self_review`)!
      await invokeAs(aliceToken, "openagents.dogfood.refinery_review", {
        change_id: "chg_hist_01",
        approved: true
      })
      const selfMerge = await invokeAs(aliceToken, "openagents.dogfood.refinery_merge_hop", {
        change_id: "chg_hist_01",
        current_spec_markdown: specV1
      })
      expect(selfMerge.status).toBe(403)
      expect(selfMerge.body.error.code).toBe("refuse_self_review")

      // 5. Independent review by Bob + Spec drift check (`409 refuse_spec_drift`)!
      await invokeAs(bobReviewerToken, "openagents.dogfood.refinery_review", {
        change_id: "chg_hist_01",
        approved: true
      })
      const driftedMerge = await invokeAs(aliceToken, "openagents.dogfood.refinery_merge_hop", {
        change_id: "chg_hist_01",
        current_spec_markdown: "# TAMPERED SPEC AFTER REVIEW"
      })
      expect(driftedMerge.status).toBe(409)
      expect(driftedMerge.body.error.code).toBe("refuse_spec_drift")

      // 6. Record healthy HTTP span & execute Hop 2 merge with exact pinned spec!
      await invokeAs(aliceToken, "openagents.telemetry.record_span", {
        hop_kind: "http",
        duration_ms: 24,
        http_status: 200
      })
      const cleanMerge = await invokeAs(aliceToken, "openagents.dogfood.refinery_merge_hop", {
        change_id: "chg_hist_01",
        current_spec_markdown: specV1
      })
      expect(cleanMerge.status).toBe(200)
      expect(cleanMerge.body.result.merged).toBe(true)
      expect(cleanMerge.body.result.post_deploy_verdict).toBe("healthy")

      // 7. System B: Docs Maintainer — (a) Clean drift auto-patches `/workspace/docs/REPO_SYNC_NOTES.md` under version_lease!
      const sync1 = await invokeAs(aliceToken, "openagents.dogfood.docs_preflight_and_sync", {
        tree_sha256: "aaaa1111bbbb2222cccc3333dddd4444",
        touched_watched_files: ["runtime/cloud/dogfood-refinery-policy.coax", "docs/REPO-MAP.md"],
        ambiguity_bps: 1_200
      })
      expect(sync1.status).toBe(200)
      expect(sync1.body.result.decision).toBe("auto_propose_patch")
      expect(sync1.body.result.file_version).toBe(1)

      // (b) Same tree SHA -> zero-LLM short-circuit (`noop_zero_tokens`, `llm_calls: 0`)!
      const syncNoop = await invokeAs(aliceToken, "openagents.dogfood.docs_preflight_and_sync", {
        tree_sha256: "aaaa1111bbbb2222cccc3333dddd4444",
        touched_watched_files: ["docs/REPO-MAP.md"]
      })
      expect(syncNoop.body.result.decision).toBe("noop_zero_tokens")
      expect(syncNoop.body.result.llm_calls).toBe(0)

      // (c) High ambiguity / book check failure -> creates real InteractionService `[ASK]`!
      const syncAsk = await invokeAs(aliceToken, "openagents.dogfood.docs_preflight_and_sync", {
        tree_sha256: "ffff9999eeee8888dddd7777cccc6666",
        touched_watched_files: ["docs/books/claude-code/ch001-atoms-types-stores-and-primitives.md"],
        book_check_failed: true,
        ambiguity_bps: 8_500
      })
      expect(syncAsk.status).toBe(200)
      expect(syncAsk.body.result.decision).toBe("ask_maintainer_interaction")
      expect(syncAsk.body.result.interaction_id).toBeTruthy()

      const openAsks = await Effect.runPromise(
        interactionSvc.listProjectInteractions("acct_alice", projectId)
      )
      expect(openAsks.interactions.length).toBeGreaterThanOrEqual(1)
      expect(openAsks.interactions[0]!.title).toContain("Docs Maintainer")

      // 8. Verify SQL ledger rows & live `/sites/oa-dogfood/ext/health` public JSON!
      const dbRows = await invokeAs(aliceToken, "openagents.database.query", {
        database: "dogfood_ops",
        sql: "SELECT change_id, merged, post_deploy_verdict FROM refinery_runs"
      })
      expect(dbRows.body.result.rows).toEqual([
        { change_id: "chg_hist_01", merged: 1, post_deploy_verdict: "healthy" }
      ])

      const publicScorecard = await fetch(`${origin}/sites/oa-dogfood/ext/health`, {
        signal: AbortSignal.timeout(5_000)
      })
      expect(publicScorecard.status).toBe(200)
      expect(await publicScorecard.json()).toEqual({
        systems: ["release-refinery", "docs-maintainer"],
        merged_releases: 1,
        total_changes: 1,
        latest_verdict: "healthy",
        latest_docs_decision: "ask_maintainer_interaction"
      })
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
      await dispose()
      persistence.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
