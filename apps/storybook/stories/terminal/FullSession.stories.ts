import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface FullSessionStoryArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly thinkingExpanded: boolean
  readonly permissionMode: "default" | "plan" | "acceptEdits" | "bypassPermissions"
}

const meta: Meta<FullSessionStoryArgs> = {
  title: "Terminal/Shell/Full Session",
  tags: ["autodocs"],
  args: {
    theme: "darklit",
    cols: 110,
    rows: 30,
    thinkingExpanded: false,
    permissionMode: "acceptEdits"
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 72, max: 144, step: 4 }),
    rows: tuiRowsArgType(24, 52, 2),
    thinkingExpanded: {
      control: { type: "boolean" },
      description: "Expand the reasoning trace block inside the turn transcript"
    },
    permissionMode: {
      control: { type: "select" },
      options: ["default", "plan", "acceptEdits", "bypassPermissions"],
      description: "HUD permission mode pill"
    }
  },
  render: () =>
    makeTuiStoryTarget("tui-full-session", {
      title: "Psionic Code — Full Assembled Turn Viewport",
      showCursor: true
    })
}

export default meta
type Story = StoryObj<FullSessionStoryArgs>

export const DefaultTurnViewport: Story = {}

export const ExpandedThinkingTrace: Story = {
  args: {
    rows: 38,
    thinkingExpanded: true
  }
}

export const LightThemeSession: Story = {
  args: {
    theme: "light",
    permissionMode: "plan"
  }
}

export const Compact76ColumnSession: Story = {
  args: {
    cols: 76,
    rows: 34,
    permissionMode: "bypassPermissions"
  }
}
