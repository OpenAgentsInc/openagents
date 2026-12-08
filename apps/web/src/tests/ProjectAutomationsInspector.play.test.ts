// @vitest-environment happy-dom
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import { ProjectAutomationsInspector } from "../client/components/ProjectAutomationsInspector.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { BrowserSessionVault } from "../server/BrowserSessionVault.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { AutonomousSubstrateRoutes } from "../server/routes/autonomousSubstrateRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceArchAndSkillsService } from "../server/WorkspaceArchAndSkillsService.ts"
import { WorkspaceBrowserService } from "../server/WorkspaceBrowserService.ts"
import { WorkspaceDatabaseService } from "../server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../server/WorkspaceFunctionService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "../server/WorkspaceKnowledgeAndTelemetryService.ts"
import { WorkspaceMachineService } from "../server/WorkspaceMachineService.ts"
import { WorkspaceMcpConnectionService } from "../server/WorkspaceMcpConnectionService.ts"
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
        const knowledgeSvc = WorkspaceKnowledgeAndTelemetryService.makeMemory({ actionInvoke })
        WorkspaceArchAndSkillsService.makeMemory({
          actionInvoke,
          knowledgeService: knowledgeSvc,
          websiteService: websiteSvc
        })
        const mcpVault = McpCredentialVault.make({
          secret: "mcp-vault-play-test-secret-0123456789abcdef",
          persistPath: path.join(tmpDir, "mcp-vault.json")
        })
        const mcpGatewayCtx = yield* Effect.promise(() =>
          Effect.runPromise(
            Effect.scoped(
              Layer.build(
                McpGateway.layer.pipe(
                  Layer.provideMerge(McpOAuthClient.layer),
                  Layer.provideMerge(
                    Layer.mergeAll(
                      Layer.succeed(McpCredentialVault, mcpVault),
                      McpCacheStore.layerMemory(),
                      FetchHttpClient.layer
                    )
                  )
                )
              )
            )
          )
        )
        const mcpGateway = Context.get(mcpGatewayCtx, McpGateway)
        WorkspaceMcpConnectionService.makeMemory({
          actionInvoke,
          vault: mcpVault,
          gateway: mcpGateway,
          allowLoopbackDev: true
        })
        const browserVault = BrowserSessionVault.makeMemory({
          keyRing: BrowserSessionVault.makeKeyRingForTests()
        })
        const browserSvc = WorkspaceBrowserService.makeMemory({
          actionInvoke,
          browserVault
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
          // Seed Skills, Remote MCP proxy, Tag assignment, and Browser Recipe + active lease (#14559)
          yield* seedAction("openagents.skill.put_bundle", {
            slug: "release-refinery",
            title: "Release Refinery Skill",
            files: [
              {
                path: "SKILL.md",
                content: "# Release Refinery\nVerify builds before shipping."
              }
            ]
          })
          yield* seedAction("openagents.connection.mcp.register", {
            name: "Linear Ops Proxy",
            url: "https://mcp.linear.example.com/v1",
            auth_mode: "bearer",
            bearer_token: "lin_secret_demo_token_0123456789"
          })
          const startedBrowser = yield* browserVault.startSignIn("acct_alice", {
            url: "https://console.example.com/kpi",
            label: "KPI Console"
          })
          const bSessId = startedBrowser.session.sessionId
          yield* browserVault.completeSignIn("acct_alice", bSessId, {
            cookies: [
              {
                name: "sid",
                value: "ok",
                domain: "console.example.com",
                path: "/",
                secure: true
              }
            ]
          })
          browserSvc.seedSessionDomSnapshotForTest({
            sessionId: bSessId,
            currentOrigin: "https://console.example.com",
            elements: [
              { ref: "e1", role: "heading", label: "KPI Console", text: "KPI Console" },
              { ref: "e2", role: "row", label: "MRR Row", text: "Monthly Revenue $12,500" }
            ]
          })
          yield* seedAction("openagents.browser.record_recipe", {
            recipe_slug: "daily-kpi-scrape",
            origin: "https://console.example.com",
            session_id: bSessId,
            steps: [
              { op: "navigate", url: "https://console.example.com/kpi" },
              { op: "snapshot" },
              { op: "extract_text", ref: "e2" }
            ],
            expected_landmarks: [{ role: "heading", label: "KPI Console", ref: "e1" }],
            min_extracted_rows: 1
          })
          yield* seedAction("openagents.browser.acquire_lease", {
            session_id: bSessId,
            holder_id: "acct_alice_tab",
            ttl_ms: 60_000
          })
          yield* seedAction("openagents.tag.assign", {
            tag: "sys:refinery",
            targets: [{ resource_type: "schedule", resource_id: schedId }]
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

            // Verify Skills, Remote MCP & Browser Recipes panels (#14559)
            yield* play.expect(Locator.testId("substrate-skills-panel")).toExist()
            yield* play.expect(Locator.text("release-refinery")).toExist()
            yield* play.expect(Locator.testId("substrate-mcp-panel")).toExist()
            yield* play.expect(Locator.text("Linear Ops Proxy")).toExist()
            yield* play.expect(Locator.testId("substrate-browser-recipes-panel")).toExist()
            yield* play.expect(Locator.text("daily-kpi-scrape")).toExist()
            yield* play.expect(Locator.testId("browser-recipe-lease-daily-kpi-scrape")).toExist()
            yield* play.expect(Locator.text("Lease Active")).toExist()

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

            // Click 1-click "$0.00" Browser Recipe Replay (fails if leased by another holder or succeeds when released — verify release + replay!)
            const activeLease = browserSvc.getActiveLeaseSync("project", projectId, bSessId)
            if (activeLease) {
              yield* seedAction("openagents.browser.release_lease", {
                session_id: bSessId,
                lease_id: activeLease.leaseId
              })
            }
            yield* play.click(Locator.testId("browser-recipe-replay-daily-kpi-scrape"))
            yield* TestClock.adjust("50 millis")
            yield* play.expect(Locator.text("$0.00 Replay OK")).toExist()

            // Switch to Architecture Atlas tab -> live openagents.arch.render_svg, tag filter, Copy prompt & Publish Blueprint!
            yield* play.click(Locator.testId("substrate-tab-atlas"))
            yield* TestClock.adjust("50 millis")
            yield* play.expect(Locator.testId("project-architecture-atlas-panel")).toExist()
            yield* play.expect(Locator.testId("arch-atlas-svg-img")).toExist()

            // Filter Architecture Atlas by tag `sys:refinery`
            yield* play.click(Locator.testId("arch-tag-filter-sys:refinery"))
            yield* TestClock.adjust("50 millis")
            yield* play.expect(Locator.testId("arch-atlas-svg-img")).toExist()

            // Reset to All tags, Copy prompt for OpenAgents, and Publish Blueprint
            yield* play.click(Locator.testId("arch-tag-filter-all"))
            yield* TestClock.adjust("50 millis")
            yield* play.click(Locator.testId("arch-copy-prompt-btn"))
            yield* TestClock.adjust("50 millis")
            yield* play.expect(Locator.text("Copied prompt")).toExist()

            yield* play.click(Locator.testId("arch-publish-blueprint-btn"))
            yield* TestClock.adjust("50 millis")
            yield* play.expect(Locator.testId("arch-published-link")).toExist()
            yield* play.expect(Locator.text("Blueprint published")).toExist()
          }).pipe(Effect.provide(TestHost.layer()))
        } finally {
          globalThis.fetch = prevFetch
          yield* Effect.promise(() => dispose())
        }
      })
  )
})
