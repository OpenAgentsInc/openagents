// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest"
import { Router } from "effect/ui"
import { HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { ProjectWorkspacePage } from "../client/pages/ProjectWorkspacePage.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  ProjectWorkspaceQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"

describe("ProjectWorkspacePage loading state (no 'Project not found' flash while loading)", () => {
  it.effect("renders loading spinner (never 'Project not found') during SSR of /projects/:id", () =>
    Effect.gen(function*() {
      const rendered = yield* ssr(App, Router.props(AppRoute)).pipe(
        Effect.provide(
          Layer.mergeAll(
            Router.memory({
              routes: AppRoute,
              url: "/projects/7435540b-021d-4fd3-a4ee-073907892ad4"
            }),
            TestHost.layer(),
            SessionCommandsNoop,
            SessionStream.layerSsr,
            WorkspaceQueriesSsr
          )
        )
      )
      expect(rendered.html).toContain("project-workspace-loading")
      expect(rendered.html).not.toContain("Project not found")
      expect(rendered.html).not.toContain("project-workspace-error")
    })
  )

  it.effect("shows loading spinner for unconfirmed or auth-pending null workspace, and only shows 'Project not found' once confirmed", () =>
    Effect.gen(function*() {
      const baseProps = {
        projectId: "7435540b-021d-4fd3-a4ee-073907892ad4",
        environments: [],
        cachedRepos: [],
        defaultModel: "agent-q/agent-q",
        defaultEffort: "medium",
        overviewOpen: true,
        settingsOpen: false,
        signedIn: true,
        authChecked: true
      }

      // 1. Unconfirmed placeholder ({ workspace: null, confirmed: false }) -> spinner
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(ProjectWorkspacePage, baseProps)
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("project-workspace-loading")).toExist()
        yield* play.expect(Locator.testId("project-workspace-error")).toBeAbsent()
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestHost.layer(),
            SessionCommandsNoop,
            SessionStream.layerSsr,
            WorkspaceQueriesSsr,
            ProjectWorkspaceQuery.toLayer(() =>
              Stream.succeed({ workspace: null, confirmed: false })
            )
          )
        )
      )

      // 2. Auth check still pending (authChecked: false) -> spinner even if query returned null
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(ProjectWorkspacePage, {
          ...baseProps,
          authChecked: false
        })
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("project-workspace-loading")).toExist()
        yield* play.expect(Locator.testId("project-workspace-error")).toBeAbsent()
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestHost.layer(),
            SessionCommandsNoop,
            SessionStream.layerSsr,
            WorkspaceQueriesSsr,
            ProjectWorkspaceQuery.toLayer(() =>
              Stream.succeed({ workspace: null, confirmed: true })
            )
          )
        )
      )

      // 3. Confirmed 404 ({ workspace: null, confirmed: true } + authChecked: true) -> Project not found
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(ProjectWorkspacePage, baseProps)
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("project-workspace-error")).toExist()
        yield* play.expect(Locator.text("Project not found")).toExist()
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestHost.layer(),
            SessionCommandsNoop,
            SessionStream.layerSsr,
            WorkspaceQueriesSsr,
            ProjectWorkspaceQuery.toLayer(() =>
              Stream.succeed({ workspace: null, confirmed: true })
            )
          )
        )
      )
    })
  )
})
