import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface ThinkingBlockStoryArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly primaryExpanded: boolean
  readonly showStreaming: boolean
  readonly showRedacted: boolean
}

const meta: Meta<ThinkingBlockStoryArgs> = {
  title: "Terminal/Transcript/Thinking Block",
  tags: ["autodocs"],
  args: {
    theme: "darklit",
    cols: 96,
    rows: 26,
    primaryExpanded: true,
    showStreaming: true,
    showRedacted: true
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 56, max: 136, step: 4 }),
    rows: tuiRowsArgType(14, 42, 2),
    primaryExpanded: {
      control: { type: "boolean" },
      description: "Expand the primary finalized reasoning block"
    },
    showStreaming: {
      control: { type: "boolean" },
      description: "Include active streaming reasoning block"
    },
    showRedacted: {
      control: { type: "boolean" },
      description: "Include non-expandable safety-redacted thinking block"
    }
  },
  render: () =>
    makeTuiStoryTarget("tui-thinking-block", {
      title: "Psionic ThinkingBlock — Expanded, Collapsed Headlines & Redacted Reasoning",
      interactive: true
    })
}

export default meta
type Story = StoryObj<ThinkingBlockStoryArgs>

export const ExpandedAndCollapsedSuite: Story = {}

export const CollapsedInlineHeadlinesOnly: Story = {
  args: {
    rows: 16,
    primaryExpanded: false,
    showStreaming: false,
    showRedacted: true
  }
}

export const LiveStreamingReasoning: Story = {
  args: {
    rows: 20,
    primaryExpanded: false,
    showStreaming: true,
    showRedacted: false
  }
}
