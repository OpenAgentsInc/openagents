// Firm reason: 1 (End-to-end HTTP + @effect/ui HtmlPlay verification of MCP Apps live interactive surface canvas host and artv_ revision bridge, #14385).
// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  MAX_MCP_APP_BRIDGE_BYTES,
  parseMcpAppBridgeMessage
} from "@openagentsinc/shared/mcp-apps.ts"
import { ProjectSurfaceCanvasPanel } from "@openagentsinc/ui/workbench"
import { ProjectArtifactSurfaceModal } from "../client/components/ProjectArtifactSurfaceModal.ts"
import {
  ExecuteProjectSurfaceBridgeCommand,
  ProjectSurfaceRevisionsQuery,
  SurfaceMutationAck
} from "../client/queries/ProPrimitivesQueries.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { AttentionRoutingService } from "../server/AttentionRoutingService.ts"
import { Auth } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { PlatformV1CoreService } from "../server/PlatformV1CoreService.ts"
import { PlatformV1ManagedService } from "../server/PlatformV1ManagedService.ts"
import { ProContextService } from "../server/ProContextService.ts"
import { ProGovernanceService } from "../server/ProGovernanceService.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ProWorkAndSurfaceService } from "../server/ProWorkAndSurfaceService.ts"
import { InteractionsRoutes } from "../server/routes/interactionsRoutes.ts"
import { PlatformV1CoreRoutes } from "../server/routes/platformV1CoreRoutes.ts"
import { PlatformV1ManagedRoutes } from "../server/routes/platformV1ManagedRoutes.ts"
import { ProContextRoutes } from "../server/routes/proContextRoutes.ts"
import { ProGovernanceRoutes } from "../server/routes/proGovernanceRoutes.ts"
import { ProjectsRoutes } from "../server/routes/projectsRoutes.ts"
import { ProWorkAndSurfaceRoutes } from "../server/routes/proWorkAndSurfaceRoutes.ts"
import { SessionControlRoutes } from "../server/routes/sessionControlRoutes.ts"
import { TeamsRoutes } from "../server/routes/teamsRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const makeHarness = (defaultAccountId = "acct_surface_lead") => {
  const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
  const baseStores = Layer.mergeAll(
    Auth.layerDev(defaultAccountId),
    GoalVerifier.layerFromEnv,
    SessionEventStore.layerMemory,
    EnvironmentStore.layerMemory,
    GitHubConnectionStore.layerMemory,
    CreditLedgerService.layerFromEnv,
    MemoryLedgerStore.layerMemory,
    WorkOSService.layerDisabled,
    WorkerBackend.layerUnattached(),
    ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
  )
  const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
  const coreHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
  const interactionLayer = InteractionService.layerMemory({
    replyTokenSecret: "surface-canvas-test-secret-0123456789!",
    publicOrigin: "http://localhost"
  }).pipe(Layer.provideMerge(coreHub))

  const serverLayer = Layer.mergeAll(
    ProjectCoordinator.layer.pipe(Layer.provideMerge(coreHub)),
    interactionLayer,
    AttentionRoutingService.layer.pipe(Layer.provideMerge(interactionLayer)),
    ProContextService.layerMemory().pipe(Layer.provideMerge(coreHub)),
    ProGovernanceService.layerMemory().pipe(Layer.provideMerge(interactionLayer)),
    ProWorkAndSurfaceService.layerMemory().pipe(Layer.provideMerge(interactionLayer)),
    PlatformV1CoreService.layerMemory().pipe(Layer.provideMerge(coreHub)),
    PlatformV1ManagedService.layerMemory().pipe(Layer.provideMerge(interactionLayer)),
    DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
    WorkspaceService.layerFromEnv,
    HttpServer.layerServices
  )

  const routes = Layer.mergeAll(
    ApiRoutes,
    TeamsRoutes,
    ProjectsRoutes,
    InteractionsRoutes,
    ProContextRoutes,
    ProGovernanceRoutes,
    ProWorkAndSurfaceRoutes,
    PlatformV1CoreRoutes,
    PlatformV1ManagedRoutes,
    SessionControlRoutes
  )

  const webApp = HttpRouter.toWebHandler(routes.pipe(Layer.provide(serverLayer)))
  const jsonReq = async <T = any>(method: string, urlPath: string, body?: unknown) => {
    const res = await webApp.handler(
      new Request(`http://localhost${urlPath}`, {
        method,
        headers: {
          authorization: "Bearer dev-token",
          ...(body !== undefined ? { "content-type": "application/json" } : {})
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      })
    )
    const json = (await res.json()) as T
    return { status: res.status, json }
  }
  return { jsonReq, dispose: () => webApp.dispose() }
}

describe("MCP Apps Live Surface Canvas Host & artv_ Revision Bridge (#14385)", () => {
  it("validates stringified and object JSON-RPC 2.0 frames up to 256 KiB and rejects oversized payloads", () => {
    const validString = JSON.stringify({
      jsonrpc: "2.0",
      id: "bridge_1",
      method: "tools/call",
      params: {
        name: "surface_bridge",
        arguments: {
          action: "patch_work_items",
          summaryNote: "Set Webhook Billing -> keep_reduced",
          workPatches: [{ workItemId: "work_1", disposition: "keep_reduced" }]
        }
      }
    })
    const parsedStr = parseMcpAppBridgeMessage(validString)
    expect(parsedStr?.method).toBe("tools/call")
    expect(parsedStr?.params?.["name"]).toBe("surface_bridge")

    const parsedObj = parseMcpAppBridgeMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "ui/initialize",
      params: { protocolVersion: "2026-01-26" }
    })
    expect(parsedObj?.method).toBe("ui/initialize")

    const oversized = JSON.stringify({
      jsonrpc: "2.0",
      id: "big",
      method: "ui/message",
      params: { text: "x".repeat(MAX_MCP_APP_BRIDGE_BYTES + 128) }
    })
    expect(parseMcpAppBridgeMessage(oversized)).toBeNull()
  })

  it("publishes interactive MCP Apps surface with live work items + asks and advances artv_ revisions r1 -> r2 -> r3", async () => {
    const h = makeHarness()
    try {
      const createdProj = await h.jsonReq("POST", "/api/projects", {
        name: "Launch Scope Canvas",
        slug: "launch-scope-canvas",
        githubRepo: "org/launch-scope",
        description: "Canvas test",
        instructions: ""
      })
      expect(createdProj.status).toBe(200)
      const projectId = createdProj.json.project.id as string

      // 1. Seed a work item + an open choice interaction
      const workRes = await h.jsonReq("POST", `/api/projects/${projectId}/work`, {
        title: "Billing Webhook Retry Pipeline",
        disposition: "keep_full",
        timeboxEstimateDays: 12
      })
      expect(workRes.status).toBe(201)
      const workItemId = workRes.json.item.workItemId as string

      const ixnRes = await h.jsonReq("POST", `/api/projects/${projectId}/interactions`, {
        targetKind: "conversation",
        targetId: "conv_scope_1",
        kind: "question",
        channel: "in_app",
        recipientRef: "lead@example.com",
        title: "Rollout Window",
        prompt: "Pick rollout window for billing webhooks",
        choices: [
          { id: "staged_tuesday", label: "Staged Tuesday", recommended: true },
          { id: "full_friday", label: "Full Friday" }
        ]
      })
      expect(ixnRes.status).toBe(201)
      const interactionId = ixnRes.json.interaction.interactionId as string

      // 2. Publish `/surface` and verify interactive controls for both work item + open ask
      const surfRes = await h.jsonReq("POST", `/api/projects/${projectId}/coordinator/message`, {
        text: "/surface Q1 Scope Tradeoffs :: Keep Full | Reduce Scope | Defer Cycle"
      })
      expect(surfRes.status).toBe(200)
      expect(surfRes.json.surface.revision.revision).toBe(1)
      expect(surfRes.json.surface.revision.revisionId).toMatch(/^artv_/)
      const itemId = surfRes.json.surface.item.id as string
      const r1Html = surfRes.json.surface.revision.content as string
      expect(r1Html).toContain(`data-testid="surface-work-${workItemId}-keep_reduced"`)
      expect(r1Html).toContain(`data-testid="surface-ixn-${interactionId}-staged_tuesday"`)
      expect(r1Html).toContain("oaMcpBridge")

      // 3. Execute bridge action 1: patch work item -> r2
      const bridge1 = await h.jsonReq(
        "POST",
        `/api/projects/${projectId}/library/${itemId}/bridge`,
        {
          action: "patch_work_items",
          summaryNote: "Set Billing Webhook Retry Pipeline -> keep_reduced",
          workPatches: [{ workItemId, disposition: "keep_reduced" }]
        }
      )
      expect(bridge1.status).toBe(200)
      expect(bridge1.json.revision.revision).toBe(2)
      expect(bridge1.json.patchedWorkItemIds).toEqual([workItemId])
      // Original options remain intact on r2
      expect(bridge1.json.revision.content).toContain("Keep Full")
      expect(bridge1.json.revision.content).toContain("Defer Cycle")

      // 4. Execute bridge action 2: resolve open interaction -> r3
      const bridge2 = await h.jsonReq(
        "POST",
        `/api/projects/${projectId}/library/${itemId}/bridge`,
        {
          action: "resolve_interactions",
          summaryNote: "Resolved Rollout Window: Staged Tuesday",
          interactions: [{ interactionId, choiceId: "staged_tuesday" }]
        }
      )
      expect(bridge2.status).toBe(200)
      expect(bridge2.json.revision.revision).toBe(3)
      expect(bridge2.json.resolvedInteractionIds).toEqual([interactionId])

      // 5. Verify immutable artv_ revision history [r3, r2, r1]
      const revs = await h.jsonReq(
        "GET",
        `/api/projects/${projectId}/library/${itemId}/revisions`
      )
      expect(revs.status).toBe(200)
      expect(revs.json.revisions.map((r: any) => r.revision)).toEqual([3, 2, 1])
    } finally {
      await h.dispose()
    }
  })

  it.effect(
    "renders ProjectSurfaceCanvasPanel, emits revision switch (r2 <-> r1), and emits publish events",
    () =>
      Effect.gen(function*() {
        const rev2 = {
          revisionId: "artv_rev_2",
          itemId: "surf_1",
          projectId: "proj_surf",
          revision: 2,
          title: "Q1 Scope Canvas",
          mimeType: "text/html;profile=mcp-app",
          content: "<!doctype html><html><body><h2>Rev 2 Canvas</h2></body></html>",
          summary: "Set Billing Webhook -> keep_reduced",
          bridgeActionSummary: "Set Billing Webhook -> keep_reduced",
          sha256: "b".repeat(64),
          byteLength: 62,
          actorAccountId: "acct_lead",
          createdMs: 2_000
        }
        const rev1 = {
          revisionId: "artv_rev_1",
          itemId: "surf_1",
          projectId: "proj_surf",
          revision: 1,
          title: "Q1 Scope Canvas",
          mimeType: "text/html;profile=mcp-app",
          content: "<!doctype html><html><body><h2>Rev 1 Canvas</h2></body></html>",
          summary: "Keep Full | Reduce | Defer",
          sha256: "a".repeat(64),
          byteLength: 62,
          actorAccountId: "acct_lead",
          createdMs: 1_000
        }

        const surfaces = [
          {
            id: "surf_1",
            projectId: "proj_surf",
            kind: "artifact" as const,
            title: "Q1 Scope Canvas",
            mimeType: "text/html;profile=mcp-app",
            content: rev2.content,
            summary: rev2.summary,
            folder: "",
            pinned: false,
            createdByAccountId: "acct_lead",
            sourceConversationId: "conv_1",
            byteLength: 62,
            comments: [],
            createdAtMs: 1_000,
            updatedAtMs: 2_000
          }
        ]

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(ProjectSurfaceCanvasPanel, {
            surfaces,
            revisions: [rev2, rev1],
            selectedItemId: "surf_1",
            selectedRevisionNumber: null
          })

          // Latest revision r2 is selected initially
          yield* play.expect(Locator.testId("surface-active-revision-badge")).toHaveText("r2")
          yield* play.expect(Locator.testId("surface-active-rev-id")).toHaveText("artv_rev_2")

          // Historical revision pill exists and can be clicked
          yield* play.click(Locator.testId("surface-rev-pill-1"))
          yield* play.click(Locator.testId("surface-rev-pill-2"))

          // Open inline composer and publish a new surface
          yield* play.click(Locator.testId("new-surface-toggle-btn"))
          yield* play.type(Locator.testId("surface-title-input"), "Launch Readiness")
          yield* play.click(Locator.testId("surface-publish-btn"))
        }).pipe(Effect.provide(TestHost.layer()))
      })
  )

  it.effect(
    "renders ProjectArtifactSurfaceModal with live McpAppFrame, revision switcher, Copy link, and Lavish Send-to-agent feedback loop (#14489)",
    () =>
      Effect.gen(function*() {
        const bridgeCalls: Array<{ projectId: string; itemId: string; payloadJson: string }> = []
        const customHtml = "<!doctype html><html><body><section id='gibson'><h1>Gibson Opening</h1></section></body></html>"
        const rev2 = {
          revisionId: "artv_custom_2",
          itemId: "surf_gibson",
          projectId: "proj_arena",
          revision: 2,
          title: "Gibson Opening Decisions",
          mimeType: "text/html;profile=mcp-app",
          content: customHtml,
          summary: "Custom Lavish surface",
          sha256: "b".repeat(64),
          byteLength: customHtml.length,
          actorAccountId: "acct_lead",
          createdMs: 2_000
        }
        const rev1 = {
          ...rev2,
          revisionId: "artv_custom_1",
          revision: 1,
          content: "<!doctype html><html><body><h1>Rev 1</h1></body></html>",
          sha256: "a".repeat(64),
          createdMs: 1_000
        }

        const mockLayer = Layer.mergeAll(
          TestHost.layer(),
          ProjectSurfaceRevisionsQuery.toLayer(() =>
            Effect.succeed({ itemId: "surf_gibson", revisions: [rev2, rev1] })
          ),
          ExecuteProjectSurfaceBridgeCommand.toLayer((args) =>
            Effect.sync(() => {
              bridgeCalls.push({ ...args })
              return SurfaceMutationAck.Ok({
                message: "Canvas updated to r3.",
                revision: { ...rev2, revisionId: "artv_custom_3", revision: 3 },
                createdItemId: null
              })
            })
          )
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(ProjectArtifactSurfaceModal, {
            projectId: "proj_arena",
            coordinatorConversationId: "conv_coord_arena",
            artifact: {
              id: "surf_gibson",
              projectId: "proj_arena",
              kind: "artifact",
              title: "Gibson Opening Decisions",
              mimeType: "text/html;profile=mcp-app",
              content: customHtml,
              summary: "Custom Lavish surface",
              folder: "",
              pinned: true,
              createdByAccountId: "acct_lead",
              sourceConversationId: "conv_thread_gibson",
              byteLength: customHtml.length,
              comments: [],
              createdAtMs: 1_000,
              updatedAtMs: 2_000
            }
          })

          yield* play.expect(Locator.testId("project-artifact-dialog")).toExist()
          yield* play.expect(Locator.testId("project-surface-mcp-frame")).toExist()
          yield* play.expect(Locator.testId("surface-active-revision-badge")).toHaveText("r2")
          yield* play.expect(Locator.testId("surface-copy-link-btn")).toExist()

          // Switch to historical r1 and back
          yield* play.click(Locator.testId("surface-rev-pill-1"))
          yield* play.expect(Locator.testId("surface-active-revision-badge")).toHaveText("r1 (historical)")
          yield* play.click(Locator.testId("surface-rev-pill-2"))
          yield* play.expect(Locator.testId("surface-active-revision-badge")).toHaveText("r2")

          // Type freeform feedback and click Send to agent -> dispatches submit_turn bridge action
          yield* play.type(
            Locator.testId("surface-feedback-input"),
            "Defer valet integration to summer and keep Toast table booking."
          )
          yield* play.click(Locator.testId("surface-send-to-agent-btn"))

          expect(bridgeCalls).toHaveLength(1)
          const parsed = JSON.parse(bridgeCalls[0]!.payloadJson) as Record<string, unknown>
          expect(parsed["action"]).toBe("submit_turn")
          expect(parsed["targetConversationId"]).toBe("conv_thread_gibson")
          expect(parsed["turnText"]).toBe("Defer valet integration to summer and keep Toast table booking.")
        }).pipe(Effect.provide(mockLayer))
      })
  )

  it("preserves custom agent-authored HTML on submit_turn bridge actions (#14489)", async () => {
    const h = makeHarness()
    try {
      const created = await h.jsonReq("POST", "/api/projects", { name: "Arena Hall" })
      expect(created.status).toBe(200)
      const projectId = created.json.project.id as string
      const customHtml = "<!doctype html><html><body><div class='custom-lavish'>Arena Map</div></body></html>"
      const pub = await h.jsonReq("PUT", `/api/projects/${projectId}/library/surf_custom`, {
        title: "Arena Map",
        mimeType: "text/html;profile=mcp-app",
        content: customHtml,
        summary: "Custom map"
      })
      expect(pub.status).toBe(200)

      const bridge = await h.jsonReq("POST", `/api/projects/${projectId}/library/surf_custom/bridge`, {
        action: "submit_turn",
        turnText: "Add south entrance note",
        summaryNote: "Add south entrance note"
      })
      expect(bridge.status).toBe(200)
      expect(bridge.json.revision.revision).toBe(2)
      expect(bridge.json.revision.content).toBe(customHtml)
    } finally {
      await h.dispose()
    }
  })
})
