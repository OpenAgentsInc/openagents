// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { UiSchema } from "effect/ui"
import { Effect, Schema } from "effect"
import { ChatInfoSidebar } from "../src/workbench/ChatInfoSidebar.ts"

const HarnessMsg = UiSchema.TaggedEnum({
  ClickedFile: { path: Schema.String },
  ClosedPreview: {},
  ToggledWork: { id: Schema.String },
  ToggledConnectors: {}
})

const HarnessModel = Schema.Struct({
  previewPath: Schema.NullOr(Schema.String),
  expandedWorkId: Schema.NullOr(Schema.String),
  connectorsOpen: Schema.Boolean
})

const CodingHarness = Html.component({
  name: "ChatInfoSidebarCodingHarness",
  props: Schema.Struct({}),
  model: HarnessModel,
  message: HarnessMsg
}).make({
  init: () => ({ previewPath: null, expandedWorkId: null, connectorsOpen: true }),
  update: {
    ClickedFile: ($, { path }) => $.evolve({ previewPath: path }),
    ClosedPreview: ($) => $.evolve({ previewPath: null }),
    ToggledWork: ($, { id }) =>
      $.evolve({ expandedWorkId: $.model.expandedWorkId === id ? null : id }),
    ToggledConnectors: ($) => $.evolve({ connectorsOpen: !$.model.connectorsOpen })
  },
  view: (h, model) =>
    ChatInfoSidebar(h, {
      scope: {
        projectName: "OpenAgents",
        repoSlug: "OpenAgentsInc/openagents",
        branchName: "feat/s1a",
        environmentName: "Local",
        executionTarget: "desktop",
        statusLabel: "Ready"
      },
      context: {
        contextPct: 42,
        outputTokens: 3200,
        modelLabel: "Agent Q",
        modeLabel: "Auto"
      },
      activeWork: [
        {
          id: "job_1",
          kind: "job",
          title: "pnpm test",
          status: "running",
          elapsed: "8s",
          expanded: model.expandedWorkId === "job_1",
          outputPreview: "PASS packages/ui/tests/ChatInfoSidebar.play.test.ts",
          onSelect: HarnessMsg.ToggledWork({ id: "job_1" })
        }
      ],
      files: [
        {
          id: "diff-a",
          name: "ChatInfoSidebar.ts",
          path: "packages/ui/src/workbench/ChatInfoSidebar.ts",
          kind: "code",
          source: "diff",
          additions: 120,
          deletions: 4,
          onSelect: HarnessMsg.ClickedFile({ path: "packages/ui/src/workbench/ChatInfoSidebar.ts" })
        }
      ],
      changes: {
        additions: 120,
        deletions: 4,
        changedFileCount: 1
      },
      ...(model.previewPath !== null
        ? {
            preview: {
              path: model.previewPath,
              name: "ChatInfoSidebar.ts",
              mode: "diff" as const,
              additions: 120,
              deletions: 4,
              patch: "@@ -1,2 +1,3 @@\n-old\n+new\n+line",
              onClose: HarnessMsg.ClosedPreview()
            }
          }
        : {}),
      connectors: [
        {
          id: "conn_gh",
          name: "GitHub",
          provider: "github",
          connected: true
        }
      ],
      connectorsOpen: model.connectorsOpen,
      onToggleConnectors: HarnessMsg.ToggledConnectors(),
      extraSections: [
        h.section
          .attrs({ "data-testid": "rsi-extra-section" })
          .children(h.span("RSI Telemetry"))
      ]
    })
})

const NonCodingHarness = Html.component({
  name: "ChatInfoSidebarNonCodingHarness",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    ChatInfoSidebar(h, {
      context: {
        isEmptyChat: false,
        contextPct: 12,
        outputTokens: 420,
        modelLabel: "Agent Q"
      }
    })
})

describe("ChatInfoSidebar", () => {
  it("hides irrelevant coding sections on non-coding chats (progressive disclosure)", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(NonCodingHarness, {})
          yield* play.expect(Locator.testId("chat-info-sidebar")).toExist()
          yield* play.expect(Locator.testId("right-sidebar-environment")).toBeAbsent()
          yield* play.expect(Locator.testId("chat-info-active-work")).toBeAbsent()
          yield* play.expect(Locator.testId("right-sidebar-outputs")).toBeAbsent()
          yield* play.expect(Locator.testId("right-sidebar-connectors")).toBeAbsent()
          yield* play.expect(Locator.text("No repository")).toBeAbsent()
          yield* play.expect(Locator.text("No changes")).toBeAbsent()
          yield* play.expect(Locator.text("12% context used")).toExist()
        })
      ).pipe(Effect.provide(TestHost.layer()))
    )
  )

  it("expands inline diff preview, expands job output inline, collapses connectors, and renders extraSections", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(CodingHarness, {})
          yield* play.expect(Locator.testId("chat-info-sidebar")).toExist()
          yield* play.expect(Locator.text("OpenAgentsInc/openagents")).toExist()
          yield* play.expect(Locator.text("feat/s1a")).toExist()
          yield* play.expect(Locator.testId("rsi-extra-section")).toExist()

          // Expand job output inline
          yield* play.expect(Locator.testId("chat-info-work-output-job_1")).toBeAbsent()
          yield* play.click(Locator.testId("chat-info-work-open-job_1"))
          yield* play.expect(Locator.testId("chat-info-work-output-job_1")).toExist()

          // Click changed file -> expands inline diff drawer inside right sidebar
          yield* play.expect(Locator.testId("chat-info-inline-preview")).toBeAbsent()
          yield* play.click(Locator.testId("right-sidebar-output-ChatInfoSidebar.ts"))
          yield* play.expect(Locator.testId("chat-info-inline-preview")).toExist()
          yield* play.expect(Locator.testId("chat-info-diff-lines")).toExist()
          yield* play.expect(Locator.testId("chat-info-sidebar")).toHaveAttribute("data-preview-open", "true")

          // Close inline preview
          yield* play.click(Locator.testId("chat-info-preview-close"))
          yield* play.expect(Locator.testId("chat-info-inline-preview")).toBeAbsent()

          // Collapse connectors
          yield* play.expect(Locator.testId("right-sidebar-connector-conn_gh")).toExist()
          yield* play.click(Locator.testId("right-sidebar-connectors-toggle"))
          yield* play.expect(Locator.testId("right-sidebar-connector-conn_gh")).toBeAbsent()
          expect(true).toBe(true)
        })
      ).pipe(Effect.provide(TestHost.layer()))
    )
  )
})
