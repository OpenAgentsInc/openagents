// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const SAMPLE_ATIF = [
  JSON.stringify({
    record: "session",
    schema_version: "ATIF-v1.8",
    at: "2026-12-03T12:00:00Z",
    session: {
      trajectory_id: "ui-import-1",
      session_id: "ui-import-1",
      agent: { name: "claude-code", model_name: "claude-sonnet-4-6" },
      extra: { source_harness: "claude", title: "UI Imported Thread" }
    }
  }),
  JSON.stringify({
    record: "step",
    step: {
      step_id: 1,
      timestamp: "2026-12-03T12:00:01Z",
      source: "user",
      message: "Continue this thread in OpenAgents Cloud"
    }
  }),
  JSON.stringify({
    record: "step",
    step: {
      step_id: 2,
      timestamp: "2026-12-03T12:00:03Z",
      source: "agent",
      model_name: "claude-sonnet-4-6",
      message: "Imported and ready to continue."
    }
  }),
  JSON.stringify({ record: "end", at: "2026-12-03T12:00:04Z", state: "ended" })
].join("\n")

const makeSnapshot = (sessionId: string): SessionSnapshot => ({
  sessionId,
  seq: 1,
  status: "ready",
  activeTurn: 0,
  title: sessionId === "conv_imported_ui" ? "UI Imported Thread" : "New chat",
  cwd: "/work/openagents",
  model: "claude-sonnet-4-6",
  messages:
    sessionId === "conv_imported_ui"
      ? [
          {
            id: "msg-1",
            role: "user",
            turn: 1,
            thinking: "",
            text: "Continue this thread in OpenAgents Cloud",
            tools: [],
            ending: null,
            streaming: false
          },
          {
            id: "msg-2",
            role: "assistant",
            turn: 1,
            thinking: "",
            text: "Imported and ready to continue.",
            tools: [],
            ending: "end_turn",
            streaming: false
          }
        ]
      : [],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null
})

describe("ConversationImport UI Play (#14334)", () => {
  it.effect("opens Import Chat modal from sidebar, previews ATIF-v1.8, submits, and navigates to imported thread", () =>
    Effect.gen(function*() {
      const originalFetch = globalThis.fetch
      const postedBodies: Array<string> = []
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        if (url.includes("/api/v1/conversations/import")) {
          postedBodies.push(typeof init?.body === "string" ? init.body : "")
          return new Response(
            JSON.stringify({
              ok: true,
              conversation: {
                id: "conv_imported_ui",
                title: "UI Imported Thread"
              },
              importedTurns: 1,
              importedMessages: 2,
              importedEvents: 5
            }),
            { status: 201, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({ ok: true, conversations: [] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }) as typeof fetch

      try {
        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(({ sessionId }) => Stream.succeed(makeSnapshot(sessionId)))
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          // Click Import Chat button in sidebar
          yield* play.click(Locator.testId("sidebar-import-chat"))
          yield* TestClock.adjust("50 millis")

          // Modal opens
          yield* play.expect(Locator.testId("import-conversation-modal")).toExist()

          // Paste ATIF-v1.8 payload
          yield* play.type(Locator.testId("import-conversation-textarea"), SAMPLE_ATIF)
          yield* TestClock.adjust("50 millis")

          // Live format preview appears
          yield* play.expect(Locator.testId("import-conversation-preview")).toExist()
          yield* play.expect(Locator.text("ATIF-v1.8 JSONL")).toExist()
          yield* play.expect(Locator.text("1 turn · 2 msgs")).toExist()

          // Submit import
          yield* play.click(Locator.testId("import-conversation-submit-btn"))
          yield* Effect.promise(() => new Promise((r) => setTimeout(r, 30)))
          yield* TestClock.adjust("50 millis")

          assert.strictEqual(postedBodies.length, 1, "Should POST once to /api/v1/conversations/import")
          assert.include(postedBodies[0]!, "Continue this thread in OpenAgents Cloud")

          // Imported conversation messages should now be visible in the main chat view
          yield* play.expect(Locator.text("Continue this thread in OpenAgents Cloud")).toExist()
          yield* play.expect(Locator.text("Imported and ready to continue.")).toExist()
        }).pipe(Effect.provide(testLayer))
      } finally {
        globalThis.fetch = originalFetch
      }
    })
  )
})
