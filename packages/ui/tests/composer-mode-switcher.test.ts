import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import { OpenAgentsModeSchema, type OpenAgentsMode } from "@openagentsinc/shared/openagents-mode.ts"
import { OAComposer } from "../src/ai/OAComposer.ts"

const HarnessMsg = UiSchema.TaggedEnum({
  ModeChanged: { mode: OpenAgentsModeSchema }
})

const ComposerModeHarness = Html.component({
  name: "ComposerModeHarness",
  props: Schema.Struct({
    initialMode: OpenAgentsModeSchema,
    showModeSwitcher: Schema.Boolean
  }),
  model: Schema.Struct({
    mode: OpenAgentsModeSchema,
    changes: Schema.Array(OpenAgentsModeSchema)
  }),
  message: HarnessMsg,
  restore: false
}).make({
  init: ($) => ({ mode: $.props.initialMode, changes: [] }),
  update: {
    ModeChanged: ($, { mode }) =>
      $.evolve({ mode, changes: [...$.model.changes, mode] })
  },
  view: (h, model) =>
    h.div.children(
      h.span
        .attrs({ "data-testid": "active-mode-readout" })
        .children(model.mode),
      OAComposer(h, {
        key: "mode-test-composer",
        props: {
          editorEngine: "textarea",
          openagentsMode: model.mode,
          showModeSwitcher: h.props.showModeSwitcher,
          testId: "oa-composer"
        },
        onEmit: {
          Submitted: () => undefined,
          SubmittedMultiModel: () => undefined,
          RequestedTargetHandoff: () => undefined,
          ChangedDraft: () => undefined,
          Stopped: () => undefined,
          ChangedModel: () => undefined,
          ChangedEffort: () => undefined,
          ChangedRuntimeMode: () => undefined,
          ChangedOpenAgentsMode: ({ mode }) => HarnessMsg.ModeChanged({ mode }),
          ChangedDispatchMode: () => undefined,
          RequestedSendQueuedNow: () => undefined,
          RequestedRemoveQueued: () => undefined,
          SavedQueuedEdit: () => undefined,
          ExecutedSlashCommand: () => undefined,
          UpdatedStashEntries: () => undefined,
          RequestedOpenEnvironments: () => undefined,
          RequestedIngestUrl: () => undefined,
          ToggledDictation: () => undefined,
          ToggledLiveVoice: () => undefined,
          StoppedVoice: () => undefined
        }
      })
    )
})

describe("OAComposer inline Local | Cloud switcher (#14601 U1)", () => {
  it("renders a crisp 2-word Darklit WordSwitcher when showModeSwitcher is enabled", async () => {
    const { html } = await Effect.runPromise(
      HtmlServer.renderToHtml(ComposerModeHarness, {
        initialMode: "local" as OpenAgentsMode,
        showModeSwitcher: true
      })
    )
    expect(html).toContain('role="tablist"')
    expect(html).toContain('aria-label="OpenAgents mode"')
    expect(html).toContain('data-testid="oa-composer-mode-local"')
    expect(html).toContain('data-testid="oa-composer-mode-cloud"')
    expect(html).toContain(">Local<")
    expect(html).toContain(">Cloud<")
  })

  it("omits the mode switcher when showModeSwitcher is false", async () => {
    const { html } = await Effect.runPromise(
      HtmlServer.renderToHtml(ComposerModeHarness, {
        initialMode: "local" as OpenAgentsMode,
        showModeSwitcher: false
      })
    )
    expect(html).not.toContain('data-testid="oa-composer-mode-local"')
    expect(html).not.toContain('data-testid="oa-composer-mode-cloud"')
  })

  it("switches between Local and Cloud on click and emits ChangedOpenAgentsMode", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(ComposerModeHarness, {
          initialMode: "local" as OpenAgentsMode,
          showModeSwitcher: true
        })
        yield* play
          .expect(Locator.testId("oa-composer-mode-local"))
          .toHaveAttribute("aria-selected", "true")
        yield* play
          .expect(Locator.testId("oa-composer-mode-cloud"))
          .toHaveAttribute("aria-selected", "false")
        yield* play.expect(Locator.testId("active-mode-readout")).toHaveText("local")

        yield* play.click(Locator.testId("oa-composer-mode-cloud"))
        yield* play
          .expect(Locator.testId("oa-composer-mode-cloud"))
          .toHaveAttribute("aria-selected", "true")
        yield* play
          .expect(Locator.testId("oa-composer-mode-local"))
          .toHaveAttribute("aria-selected", "false")
        yield* play.expect(Locator.testId("active-mode-readout")).toHaveText("cloud")

        yield* play.click(Locator.testId("oa-composer-mode-local"))
        yield* play
          .expect(Locator.testId("oa-composer-mode-local"))
          .toHaveAttribute("aria-selected", "true")
        yield* play.expect(Locator.testId("active-mode-readout")).toHaveText("local")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })
})
