// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlLocator, HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest"
import { Effect, Layer, PubSub, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { HOME_FEATURES } from "@openagentsinc/shared/home-copy.ts"
import {
  ApproveCommand,
  CommandAck,
  SessionCommandsNoop,
  StartTurnCommand,
  SteerCommand,
  StopCommand
} from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { ProjectsQuery, TeamsQuery, WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const baseSnapshot = (overrides: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  sessionId: "demo",
  seq: 1,
  status: "ready",
  activeTurn: 0,
  title: "OpenAgents Spike",
  cwd: "/tmp/demo",
  model: "google/gemini-4-neon",
  messages: [],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: 4242,
  ...overrides
})

describe("ChatFlow Play & SSR", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))

  it.effect("drives full prompt -> stream -> approval -> steer -> reply flow on TestHost", () =>
    Effect.gen(function*() {
      const pubsub = yield* PubSub.unbounded<SessionSnapshot>()
      const sentTasks: Array<{ task: string; model: string; gated: boolean }> = []
      const sentApprovals: Array<{ ticket: number; answer: boolean }> = []
      const sentSteers: Array<{ steer: string; turn: number }> = []
      let stopCount = 0

      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat" }),
        TestHost.layer(),
        WorkspaceQueriesSsr,
        TeamsQuery.toLayer(() => Effect.succeed({ teams: [], pendingInvitations: [], confirmed: true })),
        ProjectsQuery.toLayer(() => Stream.succeed({ projects: [], confirmed: true })),
        SessionCommandsNoop,
        SessionStream.toLayer(() =>
          Stream.concat(
            Stream.succeed(baseSnapshot({ seq: 1 })),
            Stream.fromPubSub(pubsub)
          )
        ),
        StartTurnCommand.toLayer(({ task, model, gated }) =>
          Effect.sync(() => {
            sentTasks.push({ task, model, gated })
            return CommandAck.Ok()
          })
        ),
        ApproveCommand.toLayer(({ ticket, answer }) =>
          Effect.sync(() => {
            sentApprovals.push({ ticket, answer })
            return CommandAck.Ok()
          })
        ),
        SteerCommand.toLayer(({ steer, turn }) =>
          Effect.sync(() => {
            sentSteers.push({ steer, turn })
            return CommandAck.Ok()
          })
        ),
        StopCommand.toLayer(() =>
          Effect.sync(() => {
            stopCount += 1
            return CommandAck.Ok()
          })
        )
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")

        // 1. Initial empty state: quiet header (no "ready", no pid, no top-bar stats) + OA Composer controls
        yield* play.expect(Locator.text("OpenAgents Spike")).toExist()
        yield* play.expect(Locator.testId("worker-status")).toBeAbsent()
        yield* play.expect(Locator.testId("inference-stats")).toBeAbsent()
        yield* play.expect(Locator.testId("sidebar-storage-badge")).toBeAbsent()
        yield* play.expect(Locator.text("ready")).toBeAbsent()
        yield* play.expect(Locator.testId("environment-picker-btn")).toExist()
        yield* play.expect(Locator.testId("oa-permissions-trigger")).toExist()
        yield* play.expect(Locator.testId("oa-model-picker-trigger")).toExist()
        yield* play
          .expect(Locator.testId("transcript-empty"))
          .toExist()

        // 2. Type prompt and submit via isolated Composer
        const input = HtmlLocator.role("textbox", { name: "Message" })
        yield* play.type(input, "Inspect README and run ls")
        yield* play.click(HtmlLocator.role("button", { name: "Send" }))
        yield* TestClock.adjust("50 millis")
        assert.deepStrictEqual(sentTasks, [
          {
            task: "Inspect README and run ls",
            model: "google/gemini-4-neon",
            gated: false
          }
        ])

        // 3. Server streams running turn + thinking + todos + pending approval card
        yield* PubSub.publish(
          pubsub,
          baseSnapshot({
            seq: 2,
            status: "waiting_approval",
            activeTurn: 1,
            todos: [{ id: "t1", content: "Inspect workspace", status: "in_progress" }],
            pendingPermit: {
              ticket: 7,
              kind: "permit",
              question: false,
              title: "Run shell command",
              command: "ls -la",
              options: []
            },
            messages: [
              {
                id: "msg-1",
                role: "user",
                turn: 1,
                thinking: "",
                text: "Inspect README and run ls",
                tools: [],
                ending: null,
                streaming: false
              },
              {
                id: "msg-2",
                role: "assistant",
                turn: 1,
                thinking: "Checking directory contents first",
                text: "",
                tools: [],
                ending: null,
                streaming: true
              }
            ]
          })
        )
        yield* TestClock.adjust("50 millis")

        // Verify ApprovalCard, TodosPanel (TaskList), and running Composer controls (Steer + Stop)
        yield* play.expect(Locator.testId("approval-title")).toHaveText("Run shell command")
        yield* play.expect(Locator.text("Inspect workspace")).toExist()
        yield* play.expect(HtmlLocator.role("button", { name: "Stop" })).toExist()

        // 4. Approve ticket #7
        yield* play.click(HtmlLocator.role("button", { name: "Allow" }))
        yield* TestClock.adjust("50 millis")
        assert.deepStrictEqual(sentApprovals, [{ ticket: 7, answer: true }])

        // 5. Send a mid-turn steer while running and verify it immediately appears in the transcript
        yield* play.type(input, "Keep it concise")
        // Steer lives in the composer's `···` tray.
        yield* play.click(Locator.testId("oa-composer-more-btn"))
        yield* play.expect(Locator.testId("oa-composer-more")).toHaveAttribute("data-open", "true")
        yield* play.click(HtmlLocator.role("button", { name: "Steer" }))
        yield* TestClock.adjust("50 millis")
        assert.deepStrictEqual(sentSteers, [{ steer: "Keep it concise", turn: 1 }])
        yield* play.expect(Locator.text("Keep it concise")).toExist()

        // 6. Stream completed markdown reply + tool result + stats
        yield* PubSub.publish(
          pubsub,
          baseSnapshot({
            seq: 3,
            status: "ready",
            activeTurn: 1,
            pendingPermit: null,
            todos: [{ id: "t1", content: "Inspect workspace", status: "completed" }],
            stats: { ttftMs: 420, decodeMs: 200, outputTokens: 40 },
            messages: [
              {
                id: "msg-1",
                role: "user",
                turn: 1,
                thinking: "",
                text: "Inspect README and run ls",
                tools: [],
                ending: null,
                streaming: false
              },
              {
                id: "msg-2",
                role: "assistant",
                turn: 1,
                thinking: "Checking directory contents first",
                text: "Found **3 files** in the workspace.",
                tools: [
                  {
                    id: "tool-1",
                    kind: "command",
                    command: "ls -la",
                    path: "",
                    found: true,
                    exit: 0,
                    timedOut: false,
                    output: "README.md\npackage.json\n"
                  }
                ],
                ending: "finished",
                streaming: false
              }
            ]
          })
        )
        yield* TestClock.adjust("50 millis")

        yield* play.expect(Locator.text("3 files")).toExist()
        // Stats live in under-message metadata (Desktop parity), never in the top header
        yield* play.expect(Locator.testId("inference-stats")).toBeAbsent()
        yield* play.expect(Locator.testId("worker-status")).toBeAbsent()
        yield* play
          .expect(Locator.testId("message-info-meta"))
          .toHaveText("gemini-4-neon · 200.0 tok/s · 420ms TTFT")
        const infoBtn = HtmlLocator.role("button", { name: "Model info" })
        yield* play.expect(infoBtn).toHaveAttribute("aria-expanded", "false")
        yield* play.click(infoBtn)
        yield* TestClock.adjust("20 millis")
        yield* play.expect(infoBtn).toHaveAttribute("aria-expanded", "true")
        yield* play.expect(HtmlLocator.role("button", { name: "Send" })).toExist()
        yield* play.expect(HtmlLocator.role("button", { name: "Copy chat" })).toExist()
        yield* play.expect(HtmlLocator.role("button", { name: "Retry" })).toExist()
        yield* play.expect(HtmlLocator.role("button", { name: "Edit & resend" })).toExist()
        assert.strictEqual(stopCount, 0)
      }).pipe(Effect.provide(testLayer))
    }))

  it.effect("renders /chat on server and hydrates cleanly with zero mismatch", () =>
    Effect.gen(function*() {
      const ssrLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        WorkspaceQueriesSsr,
        SessionCommandsNoop
      )
      const result = yield* ssr(App, Router.props(AppRoute)).pipe(
        Effect.provide(ssrLayer)
      )
      assert.isTrue(result.html.includes("OpenAgents"))
      assert.isFalse(result.html.includes("OpenAgents — Effect UI"))
      assert.isTrue(result.html.includes("workspace-sidebar"))
      assert.isFalse(result.html.includes("workspace-service-rail"))
      assert.isTrue(result.html.includes("autofocus"))
      assert.include(result.adopted, "/App")
      assert.include(result.adopted, "/App/Composer[composer-demo]")
    }))

  it.effect("renders the home page on / via SSR with one download row, two-tone features, and no forced login", () =>
    Effect.gen(function*() {
      const ssrLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        WorkspaceQueriesSsr,
        SessionCommandsNoop
      )
      const result = yield* ssr(App, Router.props(AppRoute)).pipe(
        Effect.provide(ssrLayer)
      )
      assert.isTrue(result.html.includes("One coding agent. Every device."))
      assert.isTrue(result.html.includes("/download/latest/openagents-desktop-mac-arm64.dmg"))
      assert.isTrue(result.html.includes("Download for macOS"))
      assert.isTrue(result.html.includes("Other platforms"))
      for (const feature of HOME_FEATURES) {
        assert.isTrue(result.html.includes(feature.thing), feature.thing)
      }
      // No links to routes this app does not serve, and no stale screenshots.
      assert.isFalse(result.html.includes('href="/download"'))
      assert.isFalse(result.html.includes('href="/changelog"'))
      assert.isFalse(result.html.includes("/landing/"))
      // The whole page stays inside its 180-word budget.
      const words = result.html
        .replace(/<(script|style)[\s\S]*?<\/\1>/g, " ")
        .replace(/<[^>]+>/g, " ")
        .split(/\s+/)
        .filter((word) => /[A-Za-z0-9]/.test(word))
      assert.isAtMost(words.length, 180)
      // No forced OAuth sign-in wall on /
      assert.isFalse(result.html.includes("Continue with Google"))
      assert.include(result.adopted, "/App")
      assert.include(result.adopted, "/App/HomePage[countdown-home]")
    }))

  it.effect("renders /login page on server and drives WorkOS email -> 6-digit code flow", () =>
    Effect.gen(function*() {
      const ssrLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/login" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        WorkspaceQueriesSsr,
        SessionCommandsNoop
      )
      const result = yield* ssr(App, Router.props(AppRoute)).pipe(
        Effect.provide(ssrLayer)
      )
      assert.isTrue(result.html.includes("Log in or create an account"))
      assert.isTrue(result.html.includes("Continue with Google"))
      assert.isTrue(result.html.includes("Continue with Apple"))
      assert.isTrue(result.html.includes("/api/auth/workos/oauth/start?provider=GoogleOAuth"))
      assert.isTrue(result.html.includes("/api/auth/workos/oauth/start?provider=AppleOAuth"))
      assert.isTrue(result.html.includes("target=\"_top\""))
      assert.isTrue(result.html.includes("data-native-nav=\"true\""))
      assert.isTrue(result.html.includes("Terms of Service"))
      assert.include(result.adopted, "/App/LoginPage[login-page]")

      const playLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/login" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        WorkspaceQueriesSsr,
        SessionCommandsNoop
      )
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.text("Log in or create an account")).toExist()
        const emailInput = HtmlLocator.role("textbox", { name: "Email address" })
        yield* play.type(emailInput, "chris@openagents.com")
        yield* play.click(HtmlLocator.role("button", { name: "Log in" }))
        yield* TestClock.adjust("50 millis")
        yield* play.expect(Locator.text("Enter the 6-digit code we sent to your email")).toExist()
        yield* play.expect(Locator.text("Sent to chris@openagents.com")).toExist()
        yield* play.expect(HtmlLocator.role("button", { name: "Verify code" })).toExist()
      }).pipe(Effect.provide(playLayer))
    }))

  it.effect("shows project name in empty chat hero on project chat pages", () =>
    Effect.gen(function*() {
      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat/demo" }),
        TestHost.layer(),
        WorkspaceQueriesSsr,
        ProjectsQuery.toLayer(() =>
          Stream.succeed({
            projects: [
              {
                id: "prj_splicebots",
                accountId: "acct_1",
                teamId: null,
                name: "SPLICEBOTS",
                slug: "splicebots",
                description: "",
                githubRepo: "",
                repos: [],
                instructions: "",
                coordinatorConversationId: "demo",
                defaultEnvironmentId: null,
                defaultModel: null,
                defaultTools: [],
                visibility: "private" as const,
                pinned: false,
                archived: false,
                createdByAccountId: "acct_1",
                createdAtMs: 1000,
                updatedAtMs: 1000
              }
            ]
          })
        ),
        SessionCommandsNoop,
        SessionStream.toLayer(() =>
          Stream.succeed(
            baseSnapshot({
              seq: 1,
              projectId: "prj_splicebots",
              messages: []
            })
          )
        )
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")
        yield* play
          .expect(Locator.testId("transcript-empty"))
          .toExist()
        yield* play
          .expect(Locator.text("What should we build?"))
          .toBeAbsent()
      }).pipe(Effect.provide(testLayer))
    }))
})
