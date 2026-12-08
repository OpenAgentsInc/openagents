import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  admitFunctionInvoke,
  canBuildWorkspaceFunction,
  computeEffectiveScheduleIntervalSec,
  evaluateCalibratedDecideBatch,
  parseScheduleRrule,
  validateJsonAgainstContract
} from "@openagentsinc/shared/workspace-functions.ts"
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
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceDatabaseService } from "../server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../server/WorkspaceFunctionService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

describe("Foundation 6 (#14472): Serverless Functions (openagents.function.*), Decoupled RRULE Schedules & Calibrated model.decide", () => {
  it("mirrors #authority workspace-function-schedule-policy.coax bounds, 85% conserve-tier RRULE slowdown, and calibrated model.decide refusals", () => {
    expect(canBuildWorkspaceFunction("created", 128)).toBe(false)
    expect(canBuildWorkspaceFunction("source_uploaded", 128)).toBe(true)
    expect(
      admitFunctionInvoke({
        isActive: true,
        isSync: true,
        timeoutSec: 60,
        workloadTtlSec: 300,
        cutoffHardTripped: false
      })
    ).toBe("ok")
    expect(
      admitFunctionInvoke({
        isActive: true,
        isSync: true,
        timeoutSec: 61,
        workloadTtlSec: 60,
        cutoffHardTripped: false
      })
    ).toBe("bad_bounds")

    const parsedRrule = parseScheduleRrule("FREQ=MINUTELY;INTERVAL=5")
    expect(parsedRrule.ok).toBe(true)
    if (parsedRrule.ok) {
      expect(parsedRrule.value.baseIntervalSec).toBe(300)
      expect(
        computeEffectiveScheduleIntervalSec({
          baseIntervalSec: parsedRrule.value.baseIntervalSec,
          paused: false,
          cutoffDecision: "soft_tier_85_conserve"
        })
      ).toBe(600)
      expect(
        computeEffectiveScheduleIntervalSec({
          baseIntervalSec: parsedRrule.value.baseIntervalSec,
          paused: false,
          cutoffDecision: "cutoff_tag_spend_cap"
        })
      ).toBe(0)
    }

    expect(
      validateJsonAgainstContract(
        {
          type: "object",
          required: ["ticket"],
          properties: { ticket: { type: "string", minLength: 2 } }
        },
        { ticket: "T1" }
      ).ok
    ).toBe(true)

    const decisions = evaluateCalibratedDecideBatch({
      context: "Alert: p95 latency regression detected in gateway. score: 0.87. box=[10, 20, 140, 60]",
      questions: [
        { id: "is_reg", kind: "boolean", prompt: "Is this a real regression?" },
        {
          id: "subsystem",
          kind: "choice",
          prompt: "Which service?",
          options: ["gateway", "billing", "voice"]
        },
        { id: "sev", kind: "score", prompt: "Severity?", min: 0, max: 1 },
        { id: "region", kind: "box", prompt: "Highlight region" },
        {
          id: "unanswerable_choice",
          kind: "choice",
          prompt: "Which cloud region?",
          options: ["eu-central", "ap-northeast"]
        }
      ]
    })
    expect(decisions[0]?.value).toBe(true)
    expect(decisions[1]?.value).toBe("gateway")
    expect(decisions[2]?.value).toBe(0.87)
    expect(decisions[3]?.value).toEqual({ x: 10, y: 20, width: 140, height: 60 })
    expect(decisions[4]?.refused).toBe(true)
    expect(decisions[4]?.reason).toBe("insufficient_evidence")
  })

  it("executes a full autonomous loop: RRULE schedule.due -> subscription -> isolated nodejs24 & python3 functions (0 host secrets, non-transitive OA_WORKLOAD_TOKEN) -> database.execute -> waking parked wait workflow + model.decide", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-f6-fn-"))
    const prevHostSecret = process.env["OPENAI_API_KEY"]
    process.env["OPENAI_API_KEY"] = "sk-host-secret-must-never-enter-function-env-999"

    const secret = "foundation-6-functions-schedule-secret-0123!"
    const storeCtx = await Effect.runPromise(Effect.scoped(Layer.build(SessionEventStore.layerMemory)))
    const storeInstance = Context.get(storeCtx, SessionEventStore)
    const actionInvoke = ActionInvokeService.makeMemory()
    const governance = WorkloadGovernanceService.makeMemory({ actionInvoke })
    const substrate = AutonomousSubstrateService.makeMemory({ actionInvoke })
    WorkspaceDatabaseService.makeMemory({ actionInvoke, storageRoot: tmpDir })
    WorkspaceFunctionService.makeMemory({
      actionInvoke,
      workloadGovernance: governance,
      autonomousSubstrate: substrate
    })

    const auth = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const baseStores = Layer.mergeAll(
      Layer.succeed(Auth, auth),
      Layer.succeed(SessionEventStore, storeInstance),
      Layer.succeed(ActionInvokeService, actionInvoke),
      Layer.succeed(AutonomousSubstrateService, substrate),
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
      const webRes = await handler(
        new Request(`http://127.0.0.1:${addr.port}${req.url || "/"}`, init)
      )
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )

    const invoke = async (action: string, input: Record<string, unknown>) => {
      const r = await fetch(`${origin}/api/v1/invoke`, {
        method: "POST",
        headers: { authorization: `Bearer ${aliceToken}`, "content-type": "application/json" },
        body: JSON.stringify({
          action,
          scope: "project",
          scope_id: "proj_autopilot",
          input,
          options: { version: 1 }
        }),
        signal: AbortSignal.timeout(15_000)
      })
      return { status: r.status, body: (await r.json()) as Record<string, any> }
    }

    try {
      // 1. Provision SQLite WAL table `triage_runs`
      await invoke("openagents.database.create", { slug: "triage_db" })
      await invoke("openagents.database.migrate", {
        database: "triage_db",
        migration_name: "001_triage_runs",
        expected_schema_version: 0,
        sql: `
          CREATE TABLE triage_runs (
            run_id TEXT PRIMARY KEY,
            ticket TEXT NOT NULL,
            saw_host_secret INTEGER NOT NULL,
            ungranted_admin_status INTEGER NOT NULL
          );
        `
      })

      // 2. Deploy nodejs24 function granted ONLY database.execute + event.dispatch (0 caller privilege inheritance!)
      const fnCreated = await invoke("openagents.function.create", {
        name: "triage-ingestor",
        runtime: "nodejs24",
        max_effect: "use",
        allowed_actions: ["openagents.database.execute", "openagents.event.dispatch"]
      })
      expect(fnCreated.status).toBe(200)
      const fnId = fnCreated.body.result.function.function_id as string

      const fnSource = `
        export async function handler(input, ctx) {
          // Log token intentionally to verify server scrubs it from logs!
          console.log("token_echo=" + ctx.workloadToken);
          const sawHostSecret = process.env.OPENAI_API_KEY ? 1 : 0;
          const ticket = input?.data?.payload?.ticket ?? input?.ticket ?? "UNKNOWN";

          // 1. Attempt ungranted openagents.credential.create -> MUST fail closed with 403!
          const badRes = await fetch(ctx.controlPlaneOrigin + "/api/v1/invoke", {
            method: "POST",
            headers: {
              "authorization": "Bearer " + ctx.workloadToken,
              "content-type": "application/json"
            },
            body: JSON.stringify({
              action: "openagents.credential.create",
              scope: ctx.scope,
              scope_id: ctx.scopeId,
              input: {
                principal_kind: "collaborator",
                label: "Escalation Attempt",
                allowed_actions: ["*"],
                ttl_seconds: 600
              },
              options: { version: 1 }
            })
          });

          // 2. Execute explicitly granted database.execute!
          const dbRes = await fetch(ctx.controlPlaneOrigin + "/api/v1/invoke", {
            method: "POST",
            headers: {
              "authorization": "Bearer " + ctx.workloadToken,
              "content-type": "application/json"
            },
            body: JSON.stringify({
              action: "openagents.database.execute",
              scope: ctx.scope,
              scope_id: ctx.scopeId,
              input: {
                database: "triage_db",
                sql: "INSERT INTO triage_runs (run_id, ticket, saw_host_secret, ungranted_admin_status) VALUES (?, ?, ?, ?)",
                params: [ctx.runId, ticket, sawHostSecret, badRes.status]
              },
              options: { version: 1 }
            })
          });
          if (dbRes.status !== 200) {
            throw new Error("DB insert failed: " + dbRes.status);
          }

          // 3. Emit completion event waking parked workflow!
          await fetch(ctx.controlPlaneOrigin + "/api/v1/invoke", {
            method: "POST",
            headers: {
              "authorization": "Bearer " + ctx.workloadToken,
              "content-type": "application/json"
            },
            body: JSON.stringify({
              action: "openagents.event.dispatch",
              scope: ctx.scope,
              scope_id: ctx.scopeId,
              input: {
                event_type: "triage.completed",
                data: { ticket, fn_run_id: ctx.runId }
              },
              options: { version: 1 }
            })
          });

          return { ok: true, ticket, saw_host_secret: sawHostSecret, blocked_status: badRes.status };
        }
      `

      const uploaded = await invoke("openagents.function.upload_source", {
        function_id: fnId,
        source_code: fnSource,
        input_schema: { type: "object" },
        output_schema: {
          type: "object",
          required: ["ok", "ticket", "saw_host_secret", "blocked_status"],
          properties: {
            ok: { type: "boolean" },
            ticket: { type: "string" },
            saw_host_secret: { type: "integer", maximum: 0 },
            blocked_status: { type: "integer" }
          }
        }
      })
      expect(uploaded.status).toBe(200)

      const built = await invoke("openagents.function.build", { function_id: fnId })
      expect(built.status).toBe(200)
      expect(built.body.result.revision).toBe(1)

      const deployed = await invoke("openagents.function.deploy", {
        function_id: fnId,
        revision: 1,
        activate: true
      })
      expect(deployed.status).toBe(200)
      expect(deployed.body.result.function.state).toBe("active")

      // 3. Park a durable workflow waiting on `triage.completed` for ticket `INC-77`
      const wfCreated = await invoke("openagents.workflow.create", { name: "await-triage" })
      const wfId = wfCreated.body.result.workflow.workflow_id as string
      await invoke("openagents.workflow.publish", {
        workflow_id: wfId,
        steps: [
          {
            id: "wait_triage",
            kind: "wait",
            event_type: "triage.completed",
            filter: { op: "eq", pointer: "/ticket", value: "INC-77" }
          },
          {
            id: "tag_resolved",
            kind: "call.action",
            action: "openagents.tag.assign",
            input: {
              tag: "resolved:INC-77",
              targets: [{ resource_type: "workflow", resource_id: wfId }]
            }
          }
        ]
      })
      const wfRun = await invoke("openagents.workflow.invoke", { workflow_id: wfId })
      const wfRunId = wfRun.body.result.run.run_id as string
      expect(wfRun.body.result.run.status).toBe("waiting")

      // 4. Subscribe `target_kind: "function"` to `schedule.due`, create RRULE schedule, and fire!
      const subRes = await invoke("openagents.subscription.create", {
        event_type: "schedule.due",
        target_kind: "function",
        target_id: fnId
      })
      expect(subRes.status).toBe(200)

      const schedCreated = await invoke("openagents.schedule.create", {
        name: "every-5m-triage",
        rrule: "FREQ=MINUTELY;INTERVAL=5",
        timezone: "America/Chicago",
        payload: { ticket: "INC-77" }
      })
      expect(schedCreated.status).toBe(200)
      expect(schedCreated.body.result.schedule.upcoming_fires_ms).toHaveLength(5)
      const schedId = schedCreated.body.result.schedule.schedule_id as string

      const triggered = await invoke("openagents.schedule.trigger_due", {
        schedule_id: schedId
      })
      expect(triggered.status).toBe(200)
      const triggeredSubs = triggered.body.result.dispatch.triggered_subscriptions as Array<any>
      expect(triggeredSubs).toHaveLength(1)
      expect(triggeredSubs[0].target_kind).toBe("function")
      const fnRunId = triggeredSubs[0].run_id as string

      // Verify function logs scrubbed OA_WORKLOAD_TOKEN!
      const fnLogs = await invoke("openagents.function.logs", { run_id: fnRunId })
      expect(fnLogs.body.result.stdout).toContain("[REDACTED_WORKLOAD_TOKEN]")
      expect(fnLogs.body.result.stdout).not.toContain("oa_collab1.")

      // Verify SQLite database received the row with 0 host secret exposure and 403 escalation block!
      const dbCheck = await invoke("openagents.database.query", {
        database: "triage_db",
        sql: "SELECT ticket, saw_host_secret, ungranted_admin_status FROM triage_runs"
      })
      expect(dbCheck.body.result.rows).toEqual([
        { ticket: "INC-77", saw_host_secret: 0, ungranted_admin_status: 403 }
      ])

      // Verify the parked zero-compute wait workflow woke up and succeeded!
      const wfAfter = await invoke("openagents.workflow.get_run", { run_id: wfRunId })
      expect(wfAfter.body.result.run.status).toBe("succeeded")

      // 5. Verify python3 serverless function runtime + input contract validation!
      const pyFn = await invoke("openagents.function.create", {
        name: "py-summer",
        runtime: "python3"
      })
      const pyFnId = pyFn.body.result.function.function_id as string
      await invoke("openagents.function.upload_source", {
        function_id: pyFnId,
        source_code: [
          "def handler(inp, ctx):",
          "    return {'sum': inp['a'] + inp['b'], 'has_secret': 'OPENAI_API_KEY' in __import__('os').environ}"
        ].join("\n"),
        input_schema: {
          type: "object",
          required: ["a", "b"],
          properties: { a: { type: "integer" }, b: { type: "integer" } }
        },
        output_schema: {
          type: "object",
          required: ["sum", "has_secret"],
          properties: { sum: { type: "integer" }, has_secret: { type: "boolean" } }
        }
      })
      await invoke("openagents.function.build", { function_id: pyFnId })
      await invoke("openagents.function.deploy", { function_id: pyFnId, revision: 1 })

      const badPyIn = await invoke("openagents.function.invoke", {
        function_id: pyFnId,
        input: { a: "not-an-int", b: 5 }
      })
      expect(badPyIn.status).toBe(400)
      expect(badPyIn.body.error.code).toBe("contract_input_invalid")

      const goodPy = await invoke("openagents.function.invoke", {
        function_id: pyFnId,
        input: { a: 19, b: 23 }
      })
      expect(goodPy.status).toBe(200)
      expect(goodPy.body.result.run.status).toBe("succeeded")
      expect(goodPy.body.result.run.output).toEqual({ sum: 42, has_secret: false })

      // 6. Verify 85% conserve-tier doubles schedule preview interval + model.decide action over HTTP!
      await invoke("openagents.guard.configure_cutoff", {
        tag: "sys:autopilot",
        tag_monthly_cap_usd_micros: 10_000_000
      })
      await invoke("openagents.billing.record_tag_usage", {
        tag: "sys:autopilot",
        amount_usd_micros: 8_500_000
      })
      const conservePreview = await invoke("openagents.schedule.preview_upcoming", {
        rrule: "FREQ=MINUTELY;INTERVAL=5",
        timezone: "UTC"
      })
      expect(conservePreview.body.result.cutoff_decision).toBe("soft_tier_85_conserve")
      expect(conservePreview.body.result.effective_interval_seconds).toBe(600)

      const decideRes = await invoke("openagents.model.decide", {
        context: "Production check: regression detected on worker pool. score=0.91",
        questions: [
          { id: "is_issue", kind: "boolean", prompt: "Is there a regression?" },
          { id: "pool", kind: "choice", prompt: "Pool?", options: ["worker", "router"] },
          { id: "unknown_q", kind: "choice", prompt: "Cloud?", options: ["aws", "azure"] }
        ]
      })
      expect(decideRes.status).toBe(200)
      expect(decideRes.body.result.refused_count).toBe(1)
      expect(decideRes.body.result.answers[0].value).toBe(true)
      expect(decideRes.body.result.answers[1].value).toBe("worker")
      expect(decideRes.body.result.answers[2].refused).toBe(true)
    } finally {
      if (prevHostSecret === undefined) {
        delete process.env["OPENAI_API_KEY"]
      } else {
        process.env["OPENAI_API_KEY"] = prevHostSecret
      }
      await new Promise<void>((r) => server.close(() => r()))
      await dispose()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
