import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  ALL_19_CONTEXT_PILLS,
  RichAgenticComposer,
  type BusyTurnMode,
  type ReasoningEffort
} from "../../src/workbench/RichAgenticComposer.ts"
import { makeWorkbenchStoryTarget } from "../../src/workbench/workbenchStyles.ts"

interface RichComposerStoryArgs extends Record<string, unknown> {
  readonly busyTurnActive: boolean
  readonly turnMode: BusyTurnMode
  readonly effort: ReasoningEffort
  readonly paletteOpen: boolean
  readonly initialSelectedPillId: string
}

const meta: Meta<RichComposerStoryArgs> = {
  title: "Workbench/Rich Composer (19 Context Pills & Effort)",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  args: {
    busyTurnActive: false,
    turnMode: "steer",
    effort: "High",
    paletteOpen: false,
    initialSelectedPillId: "diff-review-comment"
  },
  argTypes: {
    busyTurnActive: {
      control: { type: "boolean" },
      description: "Simulate a running agent turn to activate Steer vs Queue Enter behavior"
    },
    turnMode: {
      control: { type: "inline-radio" },
      options: ["steer", "queue"],
      description: "Live-turn segmented mode toggle (Steer after next tool call vs Queue for end of turn)"
    },
    effort: {
      control: { type: "select" },
      options: ["Low", "Med", "High", "Max", "Ultra"],
      description: "5-Stop Reasoning Effort Slider (Ultra activates parallel verifier compute & accent ring)"
    },
    paletteOpen: {
      control: { type: "boolean" },
      description: "Open the + Add Pill palette listing all 19 atomic context pill types"
    },
    initialSelectedPillId: {
      control: { type: "select" },
      options: ALL_19_CONTEXT_PILLS.map((p) => p.id),
      description: "Context pill inspected in the structured payload preview card"
    }
  },
  render: () =>
    makeWorkbenchStoryTarget<RichComposerStoryArgs>(RichAgenticComposer, (args) => ({
      busyTurnActive: args.busyTurnActive ?? false,
      turnMode: args.turnMode ?? "steer",
      effort: args.effort ?? "High",
      paletteOpen: args.paletteOpen ?? false,
      initialSelectedPillId: args.initialSelectedPillId ?? "diff-review-comment"
    }))
}

export default meta
type Story = StoryObj<RichComposerStoryArgs>

export const All19ContextPillsShowcase: Story = {
  args: {
    busyTurnActive: false,
    turnMode: "steer",
    effort: "High",
    paletteOpen: true,
    initialSelectedPillId: "file-range"
  }
}

export const BusyTurnSteerVsQueueComposer: Story = {
  args: {
    busyTurnActive: true,
    turnMode: "steer",
    effort: "Max",
    paletteOpen: false,
    initialSelectedPillId: "diagnostic-error"
  }
}

export const UltraReasoningEffortComposer: Story = {
  args: {
    busyTurnActive: true,
    turnMode: "queue",
    effort: "Ultra",
    paletteOpen: false,
    initialSelectedPillId: "skill"
  }
}
