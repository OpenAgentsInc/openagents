import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  WebPtyAndSubagentGrid,
  type GridDensity,
  type PtyGridViewMode,
  type PtyTabId
} from "../../src/workbench/WebPtyAndSubagentGrid.ts"
import { makeWorkbenchStoryTarget } from "../../src/workbench/workbenchStyles.ts"

interface WebPtyAndGridStoryArgs extends Record<string, unknown> {
  readonly viewMode: PtyGridViewMode
  readonly splitPtyPane: boolean
  readonly activePtyTab: PtyTabId
  readonly gridDensity: GridDensity
  readonly selectionActive: boolean
}

const meta: Meta<WebPtyAndGridStoryArgs> = {
  title: "Workbench/Web PTY Drawer & 2D Subagent Grid",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  args: {
    viewMode: "combined",
    splitPtyPane: true,
    activePtyTab: "zsh",
    gridDensity: "3x2",
    selectionActive: true
  },
  argTypes: {
    viewMode: {
      control: { type: "inline-radio" },
      options: ["pty-only", "grid-only", "combined"],
      description: "Display Web PTY Drawer alone, 2D Subagent Grid alone, or docked together"
    },
    splitPtyPane: {
      control: { type: "boolean" },
      description: "Toggle side-by-side 2-pane Web PTY split view"
    },
    activePtyTab: {
      control: { type: "select" },
      options: ["zsh", "vitest", "qwen-serve"],
      description: "Active primary Web PTY session tab"
    },
    gridDensity: {
      control: { type: "inline-radio" },
      options: ["3x2", "2x2"],
      description: "2D SubagentWorkbenchGrid tile layout (3×2 all 6 vs 2×2 top 4)"
    },
    selectionActive: {
      control: { type: "boolean" },
      description: "Highlight terminal lines L14–L19 and show 'Add selection to chat' action"
    }
  },
  render: () =>
    makeWorkbenchStoryTarget<WebPtyAndGridStoryArgs>(WebPtyAndSubagentGrid, (args) => ({
      viewMode: args.viewMode ?? "combined",
      splitPtyPane: args.splitPtyPane ?? true,
      activePtyTab: args.activePtyTab ?? "zsh",
      gridDensity: args.gridDensity ?? "3x2",
      selectionActive: args.selectionActive ?? true
    }))
}

export default meta
type Story = StoryObj<WebPtyAndGridStoryArgs>

export const MultiTabSplitWebPtyWithAddToChat: Story = {
  args: {
    viewMode: "pty-only",
    splitPtyPane: true,
    activePtyTab: "zsh",
    selectionActive: true
  }
}

export const TwoDimensionalSubagentWorkbenchGrid: Story = {
  args: {
    viewMode: "grid-only",
    gridDensity: "3x2"
  }
}

export const CombinedWorkbenchGridAndPtyDock: Story = {
  args: {
    viewMode: "combined",
    splitPtyPane: true,
    activePtyTab: "zsh",
    gridDensity: "3x2",
    selectionActive: true
  }
}
