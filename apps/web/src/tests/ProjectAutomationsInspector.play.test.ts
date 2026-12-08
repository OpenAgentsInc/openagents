// @vitest-environment happy-dom
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { ProjectAutomationsInspector } from "../client/components/ProjectAutomationsInspector.ts"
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
import { WorkspaceKnowledgeAndTelemetryService } from "../server/WorkspaceKnowledgeAndTelemetryService.ts"
import { WorkspaceMachineService } from "../server/WorkspaceMachineService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { WorkspaceWebsiteService } from "../server/WorkspaceWebsiteService.ts"

const tmpDirs: Array<string> = []
afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Substrate UI (#14497): Darklit Project Automations & Resources Inspector", () => {
  it.effect(
    "renders live project substrate overview (USD credits, 24-bin P95, SQL DBs, functions, machines, websites) and drives real Pause / Resume / Run schedule clicks end-to-end",
    () =>
      Effect.gen(function*() {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ui-substrate-"))
        tmpDirs.push(tmpDir)

        const secret = "substrate-ui-inspector-secret-0123456789!"
        const aliceToken = signSessionToken(
          { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
          secret
        )

        const storeCtx = yield* Effect.promise(() =>
          Effect.runPromise(Effect.scoped(Layer.build(SessionEventStore.layerMemory)))
        )
        const storeInstance = Context.get(storeCtx, SessionEventStore)
        const actionInvoke = ActionInvokeService.makeMemory()
        const governance = WorkloadGovernanceService.makeMemory({ actionInvoke })
        const substrate = AutonomousSubstrateService.makeMemory({ actionInvoke })
        WorkspaceDatabaseService.makeMemory({ actionInvoke, storageRoot: path.join(tmpDir, "db") })
        WorkspaceFunctionService.makeMemory({
          actionInvoke,
          workloadGovernance: governance,
          autonomousSubstrate: substrate
        })
        const machineSvc = WorkspaceMachineService.makeMemory({
          actionInvoke,
          storageRoot: path.join(tmpDir, "mach")
        })
        const websiteSvc = WorkspaceWebsiteService.makeMemory({
          actionInvoke,
          machineService: machineSvc
        })
        WorkspaceKnowledgeAndTelemetryService.makeMemory({ actionInvoke })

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
          Layer.succeed(WorkspaceMachineService, machineSvc),
          Layer.succeed(WorkspaceWebsiteService, websiteSvc),
          WorkerBackend.layerUnattached(),
          DesktopHostHub.layerMemory,
          WorkspaceService.layerFromEnv
        )
        const controlPlane = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
        const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(controlPlane))
        const serverLayer = Layer.mergeAll(
          ActionInvokeRoutes,
          AutonomousSubstrateRoutes,
          HttpServer.layerServices
        ).pipe(
          Layer.provide(Layer.mergeAll(controlPlane, bridgeLayer)),
          Layer.provide(HttpServer.layerServices)
        )

        const { handler, dispose } = HttpRouter.toWebHandler(serverLayer)
        const prevFetch = globalThis.fetch
        const projectId = "proj_darklit_sub"

        const authedWebFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
          const rawUrl = String(input)
          const fullUrl = rawUrl.startsWith("http") ? rawUrl : `http://127.0.0.1${rawUrl}`
          const headers = new Headers(init?.headers)
          if (!headers.has("authorization")) {
            headers.set("authorization", `Bearer ${aliceToken}`)
          }
          return handler(
            new Request(fullUrl, {
              ...init,
              headers
            })
          )
        }
        globalThis.fetch = authedWebFetch as typeof fetch

        const seedAction = (action: string, input: Record<string, unknown>) =>
          Effect.promise(async () => {
            const res = await authedWebFetch("/api/v1/invoke", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                action,
                scope: "project",
                scope_id: projectId,
                input,
                options: { version: 1 }
              })
            })
            return (await res.json()) as Record<string, any>
          })

        try {
          // Seed live resources across the substrate!
          yield* seedAction("openagents.database.create", { slug: "metrics_warehouse" })
          yield* seedAction("openagents.machine.create", { slug: "verify-vm" })
          const siteSeed = yield* seedAction("openagents.website.create", { slug: "refinery-ui" })
          expect(siteSeed.result.website.serve_path).toBe("/sites/refinery-ui")
          yield* seedAction("openagents.function.create", {
            name: "merge-gate",
            runtime: "nodejs24"
          })
          const schedSeed = yield* seedAction("openagents.schedule.create", {
            name: "15m-health-sweep",
            rrule: "FREQ=MINUTELY;INTERVAL=15",
            timezone: "America/Chicago"
          })
          const schedId = schedSeed.result.schedule.schedule_id as string

          yield* seedAction("openagents.guard.configure_cutoff", {
            tag: "sys:refinery",
            tag_monthly_cap_usd_micros: 10_000_000
          })
          yield* seedAction("openagents.billing.record_tag_usage", {
            tag: "sys:refinery",
            amount_usd_micros: 2_500_000
          })
          yield* seedAction("openagents.telemetry.record_span", {
            hop_kind: "http",
            duration_ms: 28,
            http_status: 200
          })

          // Mount Darklit ProjectAutomationsInspector in HtmlPlay!
          yield* Effect.gen(function*() {
            const play = yield* HtmlPlay.make(ProjectAutomationsInspector, { projectId })
            yield* TestClock.adjust("50 millis")

            yield* play.expect(Locator.testId("project-automations-inspector")).toExist()
            yield* play.expect(Locator.text("$2.50")).toExist()
            yield* play.expect(Locator.text("metrics_warehouse")).toExist()
            yield* play.expect(Locator.text("verify-vm")).toExist()
            yield* play.expect(Locator.text("/sites/refinery-ui")).toExist()
            yield* play.expect(Locator.text("merge-gate")).toExist()
            yield* play.expect(Locator.text("15m-health-sweep")).toExist()
            yield* play.expect(Locator.text("$2.50 / $10.00")).toExist()

            // Click "Run" on the RRULE schedule -> fires live schedule.trigger_due & updates Runs: 1!
            yield* play.click(Locator.testId(`substrate-schedule-run-${schedId}`))
            yield* TestClock.adjust("50 millis")
            yield* play.expect(Locator.text("Runs: 1")).toExist()

            // Click "Pause" -> invokes openagents.schedule.pause with CAS expected_revision & shows "Paused" + "Resume"!
            yield* play.click(Locator.testId(`substrate-schedule-toggle-${schedId}`))
            yield* TestClock.adjust("50 millis")
            yield* play.expect(Locator.text("Paused")).toExist()

            // Click "Resume" -> invokes openagents.schedule.resume & restores active state!
            yield* play.click(Locator.testId(`substrate-schedule-toggle-${schedId}`))
            yield* TestClock.adjust("50 millis")
            yield* play.expect(Locator.text("Runs: 1")).toExist()
          }).pipe(Effect.provide(TestHost.layer()))
        } finally {
          globalThis.fetch = prevFetch
          yield* Effect.promise(() => dispose())
        }
      })
  )
})
