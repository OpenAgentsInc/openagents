// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { BrowserSessionVault } from "../server/BrowserSessionVault.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceBrowserService } from "../server/WorkspaceBrowserService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { WorkspaceSessionService } from "../server/WorkspaceSessionService.ts"
import { ChatWaitingQueueBar } from "../client/components/ChatWaitingQueueBar.ts"
import { GovernanceApprovalsDrawer } from "../client/components/GovernanceApprovalsDrawer.ts"

const makeHarness = () =>
  Effect.gen(function*() {
    const storeCtx = yield* Effect.scoped(Layer.build(SessionEventStore.layerMemory))
    const sessionEventStore = Context.get(storeCtx, SessionEventStore)
    const actionInvoke = ActionInvokeService.makeMemory()
    const governance = WorkloadGovernanceService.makeMemory({ actionInvoke })
    const browserVault = BrowserSessionVault.makeMemory({
      keyRing: BrowserSessionVault.makeKeyRingForTests()
    })
    const browserSvc = WorkspaceBrowserService.makeMemory({
      actionInvoke,
      browserVault
    })
    WorkspaceSessionService.makeMemory({
      actionInvoke,
      sessionEventStore
    })

    const secret = "wave5-issue14560-play-test-secret-0123456789abcdef"
    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )
    const auth = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_alice"
    })

    const baseStores = Layer.mergeAll(
      Layer.succeed(Auth, auth),
      Layer.succeed(ActionInvokeService, actionInvoke),
      Layer.succeed(SessionEventStore, sessionEventStore),
      Layer.succeed(WorkloadGovernanceService, governance),
      Layer.succeed(BrowserSessionVault, browserVault),
      Layer.succeed(WorkspaceBrowserService, browserSvc),
      WorkerBackend.layerUnattached(),
      DesktopHostHub.layerMemory,
      WorkspaceService.layerFromEnv
    )
    const controlPlane = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
    const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(controlPlane))
    const serverLayer = Layer.mergeAll(ActionInvokeRoutes, HttpServer.layerServices).pipe(
      Layer.provide(Layer.mergeAll(controlPlane, bridgeLayer)),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(serverLayer)
    const authedFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = String(input)
      const fullUrl = rawUrl.startsWith("http") ? rawUrl : `http://127.0.0.1${rawUrl}`
      const headers = new Headers(init?.headers)
      if (!headers.has("authorization")) {
        headers.set("authorization", `Bearer ${aliceToken}`)
      }
      return handler(new Request(fullUrl, { ...init, headers }))
    }

    const invoke = (
      action: string,
      input: Record<string, unknown>,
      scope: "account" | "team" | "project" = "project",
      scopeId = "proj_chat_wave5"
    ) =>
      Effect.promise(async () => {
        const res = await authedFetch("/api/v1/invoke", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action,
            scope,
            scope_id: scopeId,
            input,
            options: { version: 1 }
          })
        })
        return { status: res.status, body: (await res.json()) as Record<string, any> }
      })

    return {
      sessionEventStore,
      browserVault,
      browserSvc,
      authedFetch,
      invoke,
      dispose
    }
  })

describe("Darklit Chat Waiting Queue, Reply-Point Forking & Governance Approvals Drawer (#14560)", () => {
  it.effect(
    "drives two-lane up_now/up_next enqueue, CAS move, 409 revision_conflict refresh, and remove in ChatWaitingQueueBar",
    () =>
      Effect.gen(function*() {
        const h = yield* makeHarness()
        const prevFetch = globalThis.fetch
        globalThis.fetch = h.authedFetch as typeof fetch
        const scopeId = "proj_queue_play"

        try {
          const created = yield* h.invoke(
            "openagents.agent_session.create",
            { title: "Queue Test Session" },
            "project",
            scopeId
          )
          expect(created.status).toBe(200)
          const sessionId = String(created.body.result.session.session_id)

          // Empty queue bar hides itself cleanly (#14560 / e6ff815639)
          yield* Effect.gen(function*() {
            const emptyPlay = yield* HtmlPlay.make(ChatWaitingQueueBar, {
              sessionId,
              scope: "project",
              scopeId,
              streaming: false
            })
            yield* TestClock.adjust("50 millis")
            yield* emptyPlay.expect(Locator.testId("chat-waiting-queue-bar")).toBeAbsent()
          }).pipe(Effect.provide(TestHost.layer()))

          // Seed initial up_next item so the waiting queue bar mounts expanded at rev 1
          yield* h.invoke(
            "openagents.agent_session.waiting_enqueue",
            {
              session_id: sessionId,
              lane: "up_next",
              text: "Summarize diff after run",
              expected_waiting_revision: 0
            },
            "project",
            scopeId
          )

          yield* Effect.gen(function*() {
            const play = yield* HtmlPlay.make(ChatWaitingQueueBar, {
              sessionId,
              scope: "project",
              scopeId,
              streaming: false
            })
            yield* TestClock.adjust("50 millis")

            yield* play.expect(Locator.testId("chat-waiting-queue-bar")).toExist()
            yield* play.expect(Locator.testId("waiting-queue-revision")).toHaveText("rev 1")
            yield* play.expect(Locator.text("Summarize diff after run")).toExist()

            // Switch draft lane to up_now and enqueue a live steer
            yield* play.click(Locator.testId("waiting-draft-lane-up-now"))
            yield* play.type(Locator.testId("waiting-enqueue-input"), "Prioritize failing test")
            yield* play.click(Locator.testId("waiting-enqueue-submit"))
            yield* TestClock.adjust("50 millis")
            yield* play.expect(Locator.testId("waiting-queue-revision")).toHaveText("rev 2")
            yield* play.expect(Locator.text("Prioritize failing test")).toExist()

            // Find the up_next item id and promote it to up_now
            const listed = yield* h.invoke(
              "openagents.agent_session.waiting_list",
              { session_id: sessionId },
              "project",
              scopeId
            )
            const upNextItemId = String(listed.body.result.up_next[0].item_id)
            yield* play.click(Locator.testId(`waiting-move-now-${upNextItemId}`))
            yield* TestClock.adjust("50 millis")
            yield* play.expect(Locator.testId("waiting-queue-revision")).toHaveText("rev 3")

            // Simulate concurrent external queue edit so UI holds stale rev 3 while server advances to rev 4
            yield* h.invoke(
              "openagents.agent_session.waiting_enqueue",
              {
                session_id: sessionId,
                lane: "up_next",
                text: "External agent follow-up",
                expected_waiting_revision: 3
              },
              "project",
              scopeId
            )

            // Clicking remove with stale rev 3 must surface 409 revision_conflict and auto-refresh to rev 4!
            yield* play.click(Locator.testId(`waiting-remove-${upNextItemId}`))
            yield* TestClock.adjust("50 millis")
            yield* play.expect(Locator.testId("waiting-queue-notice")).toExist()
            yield* play.expect(Locator.text("409")).toExist()
            yield* play.expect(Locator.testId("waiting-queue-revision")).toHaveText("rev 4")
            yield* play.expect(Locator.text("External agent follow-up")).toExist()

            // Retry remove now that client synced to rev 4 -> succeeds at rev 5
            yield* play.click(Locator.testId(`waiting-remove-${upNextItemId}`))
            yield* TestClock.adjust("50 millis")
            yield* play.expect(Locator.testId("waiting-queue-revision")).toHaveText("rev 5")
          }).pipe(Effect.provide(TestHost.layer()))
        } finally {
          globalThis.fetch = prevFetch
          yield* Effect.promise(() => h.dispose())
        }
      })
  )

  it.effect(
    "auto-hydrates an existing SessionEventStore conversation and forks cleanly at reply_seq without mutating parent",
    () =>
      Effect.gen(function*() {
        const h = yield* makeHarness()
        const scopeId = "proj_fork_play"

        try {
          const convId = "conv_live_chat_fork_1"
          yield* h.sessionEventStore.appendEvent("acct_alice", {
            conversation: convId,
            turn: "turn_1",
            compute: "cloud",
            model: "agent-q",
            sourceDevice: "web",
            workspace: scopeId,
            event: { kind: "user_message", text: "First prompt" }
          })
          yield* h.sessionEventStore.appendEvent("acct_alice", {
            conversation: convId,
            turn: "turn_1",
            compute: "cloud",
            model: "agent-q",
            sourceDevice: "web",
            workspace: scopeId,
            event: { kind: "completed", text: "First reply", stopReason: "finished" }
          })
          yield* h.sessionEventStore.appendEvent("acct_alice", {
            conversation: convId,
            turn: "turn_2",
            compute: "cloud",
            model: "agent-q",
            sourceDevice: "web",
            workspace: scopeId,
            event: { kind: "user_message", text: "Second prompt" }
          })
          yield* h.sessionEventStore.appendEvent("acct_alice", {
            conversation: convId,
            turn: "turn_2",
            compute: "cloud",
            model: "agent-q",
            sourceDevice: "web",
            workspace: scopeId,
            event: { kind: "completed", text: "Second reply", stopReason: "finished" }
          })

          const forked = yield* h.invoke(
            "openagents.agent_session.fork",
            { session_id: convId, reply_seq: 2 },
            "project",
            scopeId
          )
          expect(forked.status).toBe(200)
          expect(forked.body.result.copied_events).toBe(2)
          expect(forked.body.result.fork_depth).toBe(1)
          const childId = String(forked.body.result.session.session_id)
          expect(childId).not.toBe(convId)

          // Parent remains untouched with all 4 events
          const parentHistory = yield* h.invoke(
            "openagents.agent_session.history",
            { session_id: convId },
            "project",
            scopeId
          )
          expect(parentHistory.status).toBe(200)
          expect(parentHistory.body.result.events.length).toBe(4)

          // Child has only the first 2 events (reply_seq 2)
          const childHistory = yield* h.invoke(
            "openagents.agent_session.history",
            { session_id: childId },
            "project",
            scopeId
          )
          expect(childHistory.status).toBe(200)
          expect(childHistory.body.result.events.length).toBe(2)
        } finally {
          yield* Effect.promise(() => h.dispose())
        }
      })
  )

  it.effect(
    "renders k-of-n access requests and paused browser ApprovalCards in GovernanceApprovalsDrawer with 1-click Approve + automatic resume",
    () =>
      Effect.gen(function*() {
        const h = yield* makeHarness()
        const prevFetch = globalThis.fetch
        globalThis.fetch = h.authedFetch as typeof fetch
        const scopeId = "proj_approvals_play"

        try {
          // 1) Create a 1-of-1 governance approval profile gating openagents.agent_session.create
          const profRes = yield* h.invoke(
            "openagents.approval_profile.create",
            {
              name: "Session Gate",
              reviewers: ["acct_alice"],
              approvals_required: 1,
              allow_self_review: true,
              gated_actions: ["openagents.agent_session.create"]
            },
            "project",
            scopeId
          )
          expect(profRes.status).toBe(200)

          // Trigger 403 approval_required and open an access request
          const gated = yield* h.invoke(
            "openagents.agent_session.create",
            { title: "Approved Gated Session" },
            "project",
            scopeId
          )
          expect(gated.status).toBe(403)
          const evaluationId = String(gated.body.error.details.reference)

          const arCreate = yield* h.invoke(
            "openagents.access_request.create",
            { evaluation_id: evaluationId },
            "project",
            scopeId
          )
          expect(arCreate.status).toBe(200)
          const requestId = String(arCreate.body.result.request_ids[0])

          // 2) Seed a ready browser session and trigger a paused browser ApprovalCard on a write click
          const startedBrowser = yield* h.browserVault.startSignIn("acct_alice", {
            url: "https://portal.example.com/dashboard",
            label: "Ops Portal"
          })
          const browserSessionId = startedBrowser.session.sessionId
          yield* h.browserVault.completeSignIn("acct_alice", browserSessionId, {
            cookies: [
              {
                name: "sid",
                value: "ok",
                domain: "portal.example.com",
                path: "/",
                secure: true
              }
            ]
          })

          const pausedBatch = yield* h.invoke(
            "openagents.browser.batch",
            {
              session_id: browserSessionId,
              steps: [
                { op: "snapshot" },
                { op: "click", ref: "e3", label: "Save Changes" }
              ]
            },
            "project",
            scopeId
          )
          expect(pausedBatch.status).toBe(200)
          expect(pausedBatch.body.result.status).toBe("approval_required")
          expect(pausedBatch.body.result.paused_at_index).toBe(1)
          const browserApprovalId = String(pausedBatch.body.result.approval_id)

          // 3) Mount GovernanceApprovalsDrawer and drive 1-click Approve + auto-resume for BOTH!
          yield* Effect.gen(function*() {
            const play = yield* HtmlPlay.make(GovernanceApprovalsDrawer, {
              scope: "project",
              scopeId
            })
            yield* TestClock.adjust("50 millis")

            yield* play.expect(Locator.testId("governance-approvals-drawer")).toExist()
            yield* play.expect(Locator.testId(`access-request-card-${requestId}`)).toExist()
            yield* play.expect(Locator.text("openagents.agent_session.create")).toExist()
            yield* play.expect(Locator.text("0/1 approved")).toExist()
            yield* play.expect(Locator.testId(`browser-approval-card-${browserApprovalId}`)).toExist()
            yield* play.expect(Locator.text("step #1")).toExist()

            // 1-click Approve access request -> auto-resumes gated agent_session.create!
            yield* play.click(Locator.testId(`access-request-approve-${requestId}`))
            yield* TestClock.adjust("50 millis")
            yield* play.expect(Locator.testId("approvals-notice")).toExist()
            yield* play.expect(Locator.text("approved and resumed")).toExist()

            // 1-click Approve & Resume paused browser batch!
            yield* play.click(Locator.testId(`browser-approval-approve-${browserApprovalId}`))
            yield* TestClock.adjust("50 millis")
            yield* play.expect(Locator.text("approved and batch resumed")).toExist()
          }).pipe(Effect.provide(TestHost.layer()))

          // Confirm gated session was truly created by automatic resume!
          const sessionsAfter = yield* h.invoke(
            "openagents.agent_session.list",
            {},
            "project",
            scopeId
          )
          expect(sessionsAfter.status).toBe(200)
          expect(JSON.stringify(sessionsAfter.body.result)).toContain("Approved Gated Session")
        } finally {
          globalThis.fetch = prevFetch
          yield* Effect.promise(() => h.dispose())
        }
      })
  )
})
