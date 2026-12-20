import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface HudAndChromeStoryArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly permissionMode: "default" | "plan" | "acceptEdits" | "bypassPermissions"
  readonly contextPercent: number
  readonly streaming: boolean
  readonly showRetryNotice: boolean
  readonly bashMode: boolean
  readonly coordinatorMode: boolean
}

const meta: Meta<HudAndChromeStoryArgs> = {
  title: "Terminal/Shell/HUD & Chrome",
  tags: ["autodocs"],
  args: {
    theme: "darklit",
    cols: 108,
    rows: 25,
    permissionMode: "acceptEdits",
    contextPercent: 68,
    streaming: true,
    showRetryNotice: false,
    bashMode: false,
    coordinatorMode: true
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 56, max: 140, step: 4 }),
    rows: tuiRowsArgType(18, 36, 2),
    permissionMode: {
      control: { type: "select" },
      options: ["default", "plan", "acceptEdits", "bypassPermissions"],
      description: "Active HUD permission mode pill"
    },
    contextPercent: {
      control: { type: "range", min: 5, max: 96, step: 3 },
      description: "Context window utilization % (<60% normal, 60-79% warning, >=80% critical)"
    },
    streaming: {
      control: { type: "boolean" },
      description: "Whether an active streaming decode burst is running"
    },
    showRetryNotice: {
      control: { type: "boolean" },
      description: "Show exponential backoff retry countdown in spinner row"
    },
    bashMode: {
      control: { type: "boolean" },
      description: "Toggle !bash immediate shell escape composer chrome"
    },
    coordinatorMode: {
      control: { type: "boolean" },
      description: "Display multi-agent coordinator glyph in HUD"
    }
  },
  render: () =>
    makeTuiStoryTarget("tui-hud-chrome", {
      title: "Psionic HUD Chrome — Permission Pills, Context Meter, Throughput & StatusLine",
      showCursor: true
    })
}

export default meta
type Story = StoryObj<HudAndChromeStoryArgs>

export const AcceptingEditsStreamingThroughput: Story = {}

export const PlanModeNormalContext: Story = {
  args: {
    permissionMode: "plan",
    contextPercent: 32,
    streaming: false
  }
}

export const BypassPermissionsCriticalContext: Story = {
  args: {
    permissionMode: "bypassPermissions",
    contextPercent: 89,
    showRetryNotice: true
  }
}

export const BashEscapeNarrowViewport: Story = {
  args: {
    cols: 72,
    rows: 26,
    bashMode: true,
    permissionMode: "default",
    contextPercent: 54
  }
}
