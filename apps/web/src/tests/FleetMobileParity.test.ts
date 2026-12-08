// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import {
  DesktopHostStateQuery
} from "../client/queries/DesktopQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  IntrospectQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
import type { IntrospectListResponse } from "@openagentsinc/shared/introspect.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const sampleSnapshot: SessionSnapshot = {
  sessionId: "parity-test",
  seq: 1,
  status: "ready",
  activeTurn: 0,
  title: "Mobile Parity Test",
  cwd: "/workspace",
  model: "google/gemini-4-neon",
  messages: [],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null
}

const fleetIntrospect: IntrospectListResponse = {
  busMode: "unbounded",
  updatedAtMs: 1_795_900_000_000,
  sessions: [],
  machines: [
    {
      id: "host_4080",
      label: "coderos-4080",
      host: "coderos-4080",
      platform: "linux",
      online: true,
      activeRuns: 0,
      cpuCount: 24,
      ramGb: 126,
      gpuSummary: "NVIDIA GeForce RTX 4080 (16GB)"
    }
  ]
}

describe("Web & Mobile v1 Fleet Surface (no Local Models inference in v1)", () => {
  it.effect(
    "keeps Machines out of the sidebar (consolidated into Environments) and keeps Local Models and Local Coding Agents absent on Web",
    () =>
      Effect.gen(function* () {
        const layer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat/parity-test" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() => Stream.succeed(sampleSnapshot)),
          DesktopHostStateQuery.toLayer(() => Effect.succeed(null)),
          IntrospectQuery.toLayer(({ refresh }) =>
            Effect.succeed(
              refresh === 0
                ? { busMode: "unbounded" as const, updatedAtMs: 0, sessions: [], machines: [] }
                : fleetIntrospect
            )
          )
        )

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("100 millis")

          // Machines are consolidated into /environments, never listed in the sidebar
          yield* play.expect(Locator.testId("sidebar-machine-host_4080")).toBeAbsent()
          yield* play.expect(Locator.text("Machines")).toBeAbsent()
          // Local Models and Local Coding Agents are never shown on Web in v1
          yield* play.expect(Locator.testId("sidebar-local-models-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("rail-local-models-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-local-agents-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("rail-local-agents-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("oa-model-picker-trigger")).toBeAbsent()
          yield* play.expect(Locator.testId("composer-input")).toExist()
        }).pipe(Effect.provide(layer))

      })
  )
})
