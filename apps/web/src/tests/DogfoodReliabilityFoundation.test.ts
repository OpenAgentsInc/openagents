import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  ATIF_BREACH_COST,
  ATIF_BREACH_EMPTY_REPLY,
  ATIF_BREACH_POLLING,
  ATIF_BREACH_REWORK,
  classifyFleetNodeHealth,
  computeAtifBreachMask,
  evaluateAtifFrictionVerdict,
  shouldPageReliabilityIncident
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

describe("Autonomous Fleet, Pylon & Daily ATIF-v1.8 Reliability Triage (#14531)", () => {
  it("mirrors #authority dogfood-reliability-policy.coax heartbeat health, incident cooldown dedupe, and ATIF-v1.8 regression bitflags", () => {
    expect(
      classifyFleetNodeHealth({
        heartbeatAgeSeconds: 60,
        consecutiveProbeFailures: 0,
        diskFreeMib: 8_192,
        errorRateBps: 50
      })
    ).toBe("healthy")
    expect(
      classifyFleetNodeHealth({
        heartbeatAgeSeconds: 320,
        consecutiveProbeFailures: 0,
        diskFreeMib: 8_192,
        errorRateBps: 50
      })
    ).toBe("degraded")
    expect(
      classifyFleetNodeHealth({
        heartbeatAgeSeconds: 920,
        consecutiveProbeFailures: 3,
        diskFreeMib: 8_192,
        errorRateBps: 50
      })
    ).toBe("quarantine_node")
    expect(
      classifyFleetNodeHealth({
        heartbeatAgeSeconds: 100,
        consecutiveProbeFailures: 5,
        diskFreeMib: 256,
        errorRateBps: 50
      })
    ).toBe("escalate_incident")

    expect(
      shouldPageReliabilityIncident({
        hasPriorIncident: true,
        lastIncidentEpochSeconds: 1_000,
        nowEpochSeconds: 1_500,
        cooldownSeconds: 900,
        severityUpgraded: false
      })
    ).toBe("suppress")
    expect(
      shouldPageReliabilityIncident({
        hasPriorIncident: true,
        lastIncidentEpochSeconds: 1_000,
        nowEpochSeconds: 1_500,
        cooldownSeconds: 900,
        severityUpgraded: true
      })
    ).toBe("escalate")

    const mask = computeAtifBreachMask({
      reworkRateBps: 1_600,
      baselineReworkBps: 900,
      toolFailureRateBps: 200,
      baselineToolFailureBps: 200,
      emptyReplyCount: 1,
      pollingLoopCount: 2,
      medianUsdMicros: 250_000,
      baselineUsdMicros: 100_000
    })
    expect(mask).toBe(
      ATIF_BREACH_REWORK | ATIF_BREACH_EMPTY_REPLY | ATIF_BREACH_POLLING | ATIF_BREACH_COST
    )
    expect(evaluateAtifFrictionVerdict(mask)).toBe("regression_alert")
    expect(evaluateAtifFrictionVerdict(ATIF_BREACH_REWORK)).toBe("warn")
    expect(evaluateAtifFrictionVerdict(0)).toBe("pass")
  })

  it("provisions tagged reliability substrate, quarantines & deduplicates Pylon escalations across cold SQLite WAL restarts, and publishes USD-only ATIF-v1.8 scorecards", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w4-reliability-"))
    const sqlitePath = path.join(tmpDir, "substrate.sqlite")
    const dbDir = path.join(tmpDir, "dbs")
    const machineDir = path.join(tmpDir, "machines")
    const secret = "wave4-reliability-secret-0123456789!"

    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )

    const bootServer = async () => {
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
        storageRoot: dbDir,
        persistence
      })
      WorkspaceFunctionService.makeMemory({
        actionInvoke,
        workloadGovernance: governance,
        autonomousSubstrate: substrate
      })
      const machineSvc = WorkspaceMachineService.makeMemory({
        actionInvoke,
        storageRoot: machineDir,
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

      const close = async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()))
        await dispose()
        persistence.close()
      }

      return { origin, teamProjects, interactionSvc, close }
    }

    let inst = await bootServer()
    try {
      const createdProj = await Effect.runPromise(
        inst.teamProjects.upsertProject("acct_alice", {
          name: "Reliability Fleet Core",
          githubRepo: "OpenAgentsInc/openagents"
        })
      )
      const projectId = createdProj.id

      const invokeProject = async (action: string, input: Record<string, unknown> = {}) => {
        const res = await fetch(`${inst.origin}/api/v1/invoke`, {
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

      // 1. Bootstrap reliability system
      const boot = await invokeProject("openagents.dogfood.reliability_bootstrap", {
        website_slug: "reliability-core"
      })
      expect(boot.status).toBe(200)
      expect(boot.body.result.serve_path).toBe("/sites/reliability-core")

      // 2. Probe fleet: 1 healthy build host + 1 unhealthy Pylon executor
      const probe1 = await invokeProject("openagents.dogfood.reliability_probe_fleet", {
        now_epoch_s: 10_000,
        cooldown_seconds: 900,
        nodes: [
          {
            node_id: "build-mac-01",
            node_kind: "build_host",
            heartbeat_age_seconds: 45,
            consecutive_probe_failures: 0,
            disk_free_mib: 64_000,
            error_rate_bps: 10
          },
          {
            node_id: "pylon-exec-07",
            node_kind: "pylon_executor",
            heartbeat_age_seconds: 950,
            consecutive_probe_failures: 3,
            disk_free_mib: 8_192,
            error_rate_bps: 120
          }
        ]
      })
      expect(probe1.status).toBe(200)
      expect(probe1.body.result.quarantined_count).toBe(1)
      expect(probe1.body.result.escalated_count).toBe(1)
      expect(probe1.body.result.suppressed_count).toBe(0)

      // 3. Cold SQLite WAL restart — cooldown state and SQL tables must survive!
      await inst.close()
      inst = await bootServer()
      await Effect.runPromise(
        inst.teamProjects.upsertProject("acct_alice", {
          id: projectId,
          name: "Reliability Fleet Core",
          githubRepo: "OpenAgentsInc/openagents"
        })
      )

      // Duplicate fault within 900s cooldown window is suppressed
      const probe2 = await invokeProject("openagents.dogfood.reliability_probe_fleet", {
        now_epoch_s: 10_120,
        cooldown_seconds: 900,
        nodes: [
          {
            node_id: "pylon-exec-07",
            node_kind: "pylon_executor",
            heartbeat_age_seconds: 980,
            consecutive_probe_failures: 3,
            disk_free_mib: 8_192,
            error_rate_bps: 120
          }
        ]
      })
      expect(probe2.status).toBe(200)
      expect(probe2.body.result.escalated_count).toBe(0)
      expect(probe2.body.result.suppressed_count).toBe(1)

      // Severity upgrade (`quarantine_node` -> `escalate_incident`) bypasses cooldown
      const probe3 = await invokeProject("openagents.dogfood.reliability_probe_fleet", {
        now_epoch_s: 10_180,
        cooldown_seconds: 900,
        nodes: [
          {
            node_id: "pylon-exec-07",
            node_kind: "pylon_executor",
            heartbeat_age_seconds: 1_900,
            consecutive_probe_failures: 5,
            disk_free_mib: 256,
            error_rate_bps: 3_000
          }
        ]
      })
      expect(probe3.status).toBe(200)
      expect(probe3.body.result.escalated_count).toBe(1)

      // 4. Reject non-USD cost fields on ATIF-v1.8 scorecard ingestion
      const badAtif = await invokeProject("openagents.dogfood.reliability_record_atif", {
        report_date: "2026-12-05",
        median_sats: 500
      })
      expect(badAtif.status).toBe(422)
      expect(badAtif.body.error.code).toBe("usd_only_violation")

      // 5. Seed 3 clean ATIF-v1.8 baseline days, then record a regression day
      for (const date of ["2026-12-05", "2026-12-06", "2026-12-07"]) {
        const clean = await invokeProject("openagents.dogfood.reliability_record_atif", {
          report_date: date,
          rework_rate_bps: 800,
          tool_failure_rate_bps: 200,
          empty_reply_count: 0,
          polling_loop_count: 0,
          median_usd_micros: 120_000
        })
        expect(clean.status).toBe(200)
        expect(clean.body.result.verdict).toBe("pass")
      }

      const regressed = await invokeProject("openagents.dogfood.reliability_record_atif", {
        report_date: "2026-12-08",
        rework_rate_bps: 1_500,
        tool_failure_rate_bps: 300,
        empty_reply_count: 2,
        polling_loop_count: 1,
        median_usd_micros: 300_000
      })
      expect(regressed.status).toBe(200)
      expect(regressed.body.result.verdict).toBe("regression_alert")
      expect(regressed.body.result.breach_reasons).toEqual(
        expect.arrayContaining([
          "rework_rate_exceeded",
          "empty_reply_detected",
          "polling_loop_detected",
          "median_usd_cost_doubled"
        ])
      )
      expect(regressed.body.result.interaction_id).toBeTruthy()

      // 6. Verify published leak-gated `/sites/reliability-core/scorecard`
      const siteGet = await fetch(`${inst.origin}/sites/reliability-core/scorecard`)
      expect(siteGet.status).toBe(200)
      expect(siteGet.headers.get("x-robots-tag")).toBe("noindex, nofollow")
      const siteHtml = await siteGet.text()
      expect(siteHtml).toContain("ATIF-v1.8 Daily Scorecard (2026-12-08)")
      expect(siteHtml).toContain("regression_alert")
      expect(siteHtml).toContain("$0.30 USD")
      expect(siteHtml).not.toContain("acct_alice")
      expect(siteHtml.toLowerCase()).not.toContain("sats")
    } finally {
      await inst.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
