// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const makeSnapshot = (opts: { readonly multiplayer: boolean }): SessionSnapshot => ({
  sessionId: opts.multiplayer ? "conv_mp_ui" : "conv_solo_ui",
  seq: 1,
  status: "ready",
  activeTurn: 0,
  title: opts.multiplayer ? "SPLICEBOTS Multiplayer" : "Solo Chat",
  ...(opts.multiplayer ? { teamId: "team_graphene_grotto", isShared: true } : {}),
  cwd: "/work/openagents",
  model: "google/gemini-4-neon",
  messages: opts.multiplayer
    ? [
        {
          id: "msg-1",
          role: "user",
          turn: 1,
          thinking: "",
          text: "Let's review the world spec together.",
          author: { accountId: "wos_chris", name: "Christopher David", email: "chris@openagents.com" },
          tools: [],
          ending: null,
          streaming: false
        },
        {
          id: "msg-2",
          role: "assistant",
          turn: 1,
          thinking: "",
          text: "Ready when you and Kiki are.",
          tools: [],
          ending: "end_turn",
          streaming: false
        },
        {
          id: "msg-3",
          role: "user",
          turn: 2,
          thinking: "",
          text: "Offline world export is my top priority.",
          author: { accountId: "wos_kiki", name: "Kiki", email: "kiki@splicebots.dev" },
          tools: [],
          ending: null,
          streaming: false
        }
      ]
    : [
        {
          id: "msg-1",
          role: "user",
          turn: 1,
          thinking: "",
          text: "Just a solo personal question.",
          author: { accountId: "wos_chris", name: "Christopher David" },
          tools: [],
          ending: null,
          streaming: false
        }
      ],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null
})

describe("Multiplayer Chat UI Avatars & Names (#14335)", () => {
  it.effect("renders speaker names inline on user messages in multiplayer team chats", () =>
    Effect.gen(function*() {
      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/c/conv_mp_ui" }),
        TestHost.layer(),
        WorkspaceQueriesSsr,
        SessionCommandsNoop,
        SessionStream.toLayer(() => Stream.succeed(makeSnapshot({ multiplayer: true })))
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")

        // The author's name sits inline before the text. There is no avatar.
        yield* play.expect(Locator.text("Christopher David")).toExist()
        yield* play.expect(Locator.text("Kiki")).toExist()
        yield* play.expect(Locator.text("CD")).toBeAbsent()
        yield* play.expect(Locator.testId("user-message-avatar")).toBeAbsent()
        yield* play.expect(Locator.testId("user-message-author")).toExist()
      }).pipe(Effect.provide(testLayer))
    })
  )

  it.effect("keeps solo personal chats uncluttered without user author headers", () =>
    Effect.gen(function*() {
      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/c/conv_solo_ui" }),
        TestHost.layer(),
        WorkspaceQueriesSsr,
        SessionCommandsNoop,
        SessionStream.toLayer(() => Stream.succeed(makeSnapshot({ multiplayer: false })))
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("50 millis")

        yield* play.expect(Locator.text("Just a solo personal question.")).toExist()
        yield* play.expect(Locator.testId("user-message-author")).toBeAbsent()
      }).pipe(Effect.provide(testLayer))
    })
  )
})
