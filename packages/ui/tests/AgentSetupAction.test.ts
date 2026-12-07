import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import {
  AGENT_SETUP_PROMPTS,
  buildAgentSetupPrompt,
  buildAgentSetupUrl
} from "@openagentsinc/shared/agent-setup-prompts.ts"
import { AgentSetupAction } from "../src/AgentSetupAction.ts"

const TestMessage = UiSchema.TaggedEnum({
  Copy: {},
  Run: {}
})

const TestHarness = Html.component({
  name: "TestAgentSetupAction",
  props: Schema.Struct({
    copied: Schema.Boolean,
    iconOnly: Schema.Boolean,
    withRun: Schema.Boolean
  }),
  model: Schema.Struct({}),
  message: TestMessage,
  restore: false
}).make({
  init: () => ({}),
  update: {
    Copy: ($) => $.model,
    Run: ($) => $.model
  },
  view: (h) => {
    const spec = AGENT_SETUP_PROMPTS["cloud-gpu"]
    return AgentSetupAction(h, {
      intentId: spec.id,
      label: spec.shortLabel,
      prompt: buildAgentSetupPrompt(spec.id),
      docsUrl: buildAgentSetupUrl(spec.id),
      copied: h.props.copied,
      iconOnly: h.props.iconOnly,
      onCopy: TestMessage.Copy(),
      ...(h.props.withRun ? { onRunInAgentQ: TestMessage.Run() } : {})
    })
  }
})

describe("AgentSetupAction (@openagentsinc/ui, #14424)", () => {
  it("renders crisp <= 3 word copy + run buttons pointing at /AGENTS.md", async () => {
    const rendered = await Effect.runPromise(
      HtmlServer.renderToHtml(TestHarness, {
        copied: false,
        iconOnly: false,
        withRun: true
      })
    )
    expect(rendered.html).toContain('data-testid="agent-setup-copy-cloud-gpu"')
    expect(rendered.html).toContain('data-testid="agent-setup-run-cloud-gpu"')
    expect(rendered.html).toContain("https://openagents.com/AGENTS.md")
    expect(rendered.html).toContain("https://openagents.com/agents/gpu-tunnels.md")
    expect(rendered.html).toContain("Cloud GPU")
    expect(rendered.html).toContain("Run")
  })

  it("renders copied feedback and icon-only mode cleanly", async () => {
    const copied = await Effect.runPromise(
      HtmlServer.renderToHtml(TestHarness, {
        copied: true,
        iconOnly: false,
        withRun: false
      })
    )
    expect(copied.html).toContain('data-copied="true"')
    expect(copied.html).toContain("Copied")
    expect(copied.html).not.toContain('data-testid="agent-setup-run-cloud-gpu"')

    const iconOnly = await Effect.runPromise(
      HtmlServer.renderToHtml(TestHarness, {
        copied: false,
        iconOnly: true,
        withRun: false
      })
    )
    expect(iconOnly.html).toContain("data-uniform")
    expect(iconOnly.html).toContain('aria-label="Copy Cloud GPU"')
    expect(iconOnly.html).not.toContain("<span>Cloud GPU</span>")
  })
})
