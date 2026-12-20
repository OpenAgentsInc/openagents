import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface SplitFooterStoryArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly activeToastTier: "info" | "success" | "warning" | "error"
  readonly todoDisplayMode: "auto" | "compact" | "completed"
  readonly queuedCount: number
}

const meta: Meta<SplitFooterStoryArgs> = {
  title: "Terminal/Shell/Split Footer & Overlays",
  tags: ["autodocs"],
  args: {
    theme: "darklit",
    cols: 106,
    rows: 28,
    activeToastTier: "warning",
    todoDisplayMode: "auto",
    queuedCount: 2
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 60, max: 140, step: 4 }),
    rows: tuiRowsArgType(22, 40, 2),
    activeToastTier: {
      control: { type: "select" },
      options: ["info", "success", "warning", "error"],
      description: "Active dock toast notification tier"
    },
    todoDisplayMode: {
      control: { type: "select" },
      options: ["auto", "compact", "completed"],
      description: "Split-footer todo strip layout mode"
    },
    queuedCount: {
      control: { type: "range", min: 0, max: 4, step: 1 },
      description: "Number of priority prompts staged in PromptQueue"
    }
  },
  render: () =>
    makeTuiStoryTarget("tui-split-footer-overlays", {
      title: "Sticky Split-Footer — Prompt Queue, Pills, Ghost Suggestions, Toasts & Todo Strip"
    })
}

export default meta
type Story = StoryObj<SplitFooterStoryArgs>

export const StickyDockWithQueueAndTodos: Story = {}

export const CompactTodoStripErrorToast: Story = {
  args: {
    activeToastTier: "error",
    todoDisplayMode: "compact",
    queuedCount: 3
  }
}

export const AllTodosCompletedSuccessToast: Story = {
  args: {
    activeToastTier: "success",
    todoDisplayMode: "completed",
    queuedCount: 0
  }
}

export const NarrowSplitFooter: Story = {
  args: {
    cols: 72,
    rows: 30,
    activeToastTier: "info",
    todoDisplayMode: "compact",
    queuedCount: 1
  }
}
