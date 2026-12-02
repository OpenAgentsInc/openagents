// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import {
  CommandAck,
  SessionCommandsNoop,
  StartTurnCommand
} from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import {
  admitSandboxTurn,
  SB_MAX_GLOBAL,
  SB_MAX_PER_ACCT
} from "@openagentsinc/shared/cloud-wire.ts"
import { encodeCommandError, formatUiError } from "@openagentsinc/shared/error-format.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const baseSnapshot = (overrides: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  sessionId: "demo",
  seq: 1,
  status: "ready",
  activeTurn: 0,
  title: "Error UX Check",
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

describe("Error formatting and multi-chat concurrency", () => {
  it("formats raw 503 Service Unavailable JSON into readable title, summary, and full details", () => {
    const encoded = encodeCommandError({
      status: 503,
      statusText: "Service Unavailable",
      method: "POST",
      url: "/api/sessions/chat-123/turn",
      message: "Service Unavailable",
      rawBody: '{"error":"Service Unavailable"}',
      timestamp: "2026-11-28T21:41:22.000Z"
    })
    const formatted = formatUiError(encoded, { source: "composer", sessionId: "chat-123" })
    assert.strictEqual(formatted.code, "HTTP 503")
    assert.include(formatted.title, "temporarily unavailable")
    assert.notInclude(formatted.title, "{")
    assert.notInclude(formatted.summary, '{"error"')
    assert.include(formatted.details, "HTTP 503")
    assert.include(formatted.details, "/api/sessions/chat-123/turn")
    assert.include(formatted.details, '{"error":"Service Unavailable"}')
  })

  it("unwraps raw JSON strings even when they come straight from worker lastError", () => {
    const formatted = formatUiError('{"error":"Service Unavailable"}', {
      source: "worker",
      sessionId: "chat-456"
    })
    assert.strictEqual(formatted.code, "HTTP 503")
    assert.notInclude(formatted.title, "{")
    assert.notInclude(formatted.summary, "{")
    assert.include(formatted.details, "chat-456")
  })

  it("formats 429 concurrency limit errors clearly with guidance", () => {
    const formatted = formatUiError(
      "Account sandbox concurrency limit reached (max 8 running).",
      { source: "worker" }
    )
    assert.strictEqual(formatted.code, "HTTP 429")
    assert.include(formatted.title, "Too many active sandboxes")
    assert.include(formatted.summary, "max 8 running")
    assert.include(formatted.details, "max 8 running")
  })

  it("permits up to 8 concurrent chats per account and 64 globally", () => {
    assert.strictEqual(SB_MAX_PER_ACCT, 8)
    assert.strictEqual(SB_MAX_GLOBAL, 64)
    for (let acctUp = 0; acctUp < 8; acctUp += 1) {
      const admitted = admitSandboxTurn({
        kind: "person",
        acctUp,
        globalUp: acctUp,
        canStart: true,
        size: "default",
        ttlSeconds: 3600,
        spentMc: 0,
        committedMc: 0
      })
      assert.strictEqual(admitted.code, "ok")
    }
    const rejected = admitSandboxTurn({
      kind: "person",
      acctUp: 8,
      globalUp: 8,
      canStart: true,
      size: "default",
      ttlSeconds: 3600,
      spentMc: 0,
      committedMc: 0
    })
    assert.strictEqual(rejected.code, "account_limit")
  })

  it.effect("renders dismissable worker error banner with expandable technical details", () =>
    Effect.gen(function*() {
      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat/demo" }),
        TestHost.layer(),
        WorkspaceQueriesSsr,
        SessionCommandsNoop,
        SessionStream.toLayer(() =>
          Stream.succeed(
            baseSnapshot({
              lastError: '{"error":"Service Unavailable"}'
            })
          )
        )
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")

        yield* play.expect(Locator.testId("worker-error")).toExist()
        yield* play.expect(Locator.text("Cloud sandbox temporarily unavailable")).toExist()
        yield* play.expect(Locator.text("HTTP 503")).toExist()
        // Raw JSON is tucked inside Details, not dumped directly as the banner headline
        yield* play.expect(Locator.testId("error-banner-details")).toBeAbsent()

        // Expand technical details
        yield* play.click(Locator.testId("error-banner-toggle-details"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("error-banner-details")).toExist()
        yield* play.expect(Locator.text('{"error":"Service Unavailable"}')).toExist()

        // Dismiss the error banner
        yield* play.click(Locator.testId("error-banner-dismiss"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("worker-error")).toBeAbsent()
      }).pipe(Effect.provide(testLayer))
    }))

  it.effect("shows dismissable composer error banner with details when StartTurnCommand fails", () =>
    Effect.gen(function*() {
      const encoded503 = encodeCommandError({
        status: 503,
        statusText: "Service Unavailable",
        method: "POST",
        url: "/api/sessions/demo/turn",
        message: "Service Unavailable",
        rawBody: '{"error":"Service Unavailable"}',
        timestamp: "2026-11-28T21:41:22.000Z"
      })

      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat/demo" }),
        TestHost.layer(),
        WorkspaceQueriesSsr,
        SessionCommandsNoop,
        SessionStream.toLayer(() => Stream.succeed(baseSnapshot())),
        StartTurnCommand.toLayer(() =>
          Effect.succeed(CommandAck.Failed({ message: encoded503 }))
        )
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")

        const input = HtmlLocator.role("textbox", { name: "Message" })
        yield* play.type(input, "Run status check")
        yield* play.click(HtmlLocator.role("button", { name: "Send" }))
        yield* TestClock.adjust("50 millis")

        yield* play.expect(Locator.testId("composer-error")).toExist()
        yield* play.expect(Locator.text("Cloud sandbox temporarily unavailable")).toExist()
        yield* play.expect(Locator.testId("error-banner-details")).toBeAbsent()

        // Expand details and verify endpoint + raw payload are shown
        yield* play.click(Locator.testId("error-banner-toggle-details"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("error-banner-details")).toExist()
        yield* play.expect(Locator.text("/api/sessions/demo/turn")).toExist()

        // Dismiss composer error
        yield* play.click(Locator.testId("error-banner-dismiss"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("composer-error")).toBeAbsent()
      }).pipe(Effect.provide(testLayer))
    }))
})
