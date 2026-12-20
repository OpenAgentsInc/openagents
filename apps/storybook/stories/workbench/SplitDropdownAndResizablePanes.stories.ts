import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  ChromeAndSplitLayout,
  OPEN_IN_29_TARGETS,
  type SplitOrientation,
  type ViewportSim
} from "../../src/workbench/ChromeAndSplitLayout.ts"
import { makeWorkbenchStoryTarget } from "../../src/workbench/workbenchStyles.ts"

interface ChromeAndSplitStoryArgs extends Record<string, unknown> {
  readonly defaultTargetId: string
  readonly initialOpenInMenuOpen: boolean
  readonly initialGitMenuOpen: boolean
  readonly orientation: SplitOrientation
  readonly initialSplitRatio: number
  readonly viewportSim: ViewportSim
}

const meta: Meta<ChromeAndSplitStoryArgs> = {
  title: "Workbench/Chrome & Split Layout",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  args: {
    defaultTargetId: "zed",
    initialOpenInMenuOpen: false,
    initialGitMenuOpen: false,
    orientation: "horizontal",
    initialSplitRatio: 52,
    viewportSim: "1440"
  },
  argTypes: {
    defaultTargetId: {
      control: { type: "select" },
      options: OPEN_IN_29_TARGETS.map((t) => t.id),
      description: "Remembered primary 1-click target across all 29 IDE / Terminal / OS launchers"
    },
    initialOpenInMenuOpen: {
      control: { type: "boolean" },
      description: "Start with the 29-target categorized Open-In menu expanded"
    },
    initialGitMenuOpen: {
      control: { type: "boolean" },
      description: "Start with the companion Git Split Action menu expanded"
    },
    orientation: {
      control: { type: "inline-radio" },
      options: ["horizontal", "vertical"],
      description: "ResizableSplitPane orientation (16px straddled sash)"
    },
    initialSplitRatio: {
      control: { type: "range", min: 20, max: 80, step: 2 },
      description: "Initial split percentage (double-click sash to reset to 50/50)"
    },
    viewportSim: {
      control: { type: "inline-radio" },
      options: ["1440", "960", "720"],
      description: "Responsive auto-collapse simulation (960px collapses rail, 720px collapses split)"
    }
  },
  render: () =>
    makeWorkbenchStoryTarget<ChromeAndSplitStoryArgs>(ChromeAndSplitLayout, (args) => ({
      defaultTargetId: args.defaultTargetId ?? "zed",
      initialOpenInMenuOpen: args.initialOpenInMenuOpen ?? false,
      initialGitMenuOpen: args.initialGitMenuOpen ?? false,
      orientation: args.orientation ?? "horizontal",
      initialSplitRatio: args.initialSplitRatio ?? 52,
      viewportSim: args.viewportSim ?? "1440"
    }))
}

export default meta
type Story = StoryObj<ChromeAndSplitStoryArgs>

export const OpenIn29TargetsAndGitSplitButton: Story = {
  args: {
    defaultTargetId: "zed",
    initialOpenInMenuOpen: true,
    initialGitMenuOpen: false,
    orientation: "horizontal",
    initialSplitRatio: 54,
    viewportSim: "1440"
  }
}

export const InteractiveResizableSplitWorkspace: Story = {
  args: {
    defaultTargetId: "ghostty",
    initialOpenInMenuOpen: false,
    initialGitMenuOpen: false,
    orientation: "horizontal",
    initialSplitRatio: 50,
    viewportSim: "1440"
  }
}

export const NarrowAutoCollapseBreakpoints: Story = {
  args: {
    defaultTargetId: "cursor",
    initialOpenInMenuOpen: false,
    initialGitMenuOpen: false,
    orientation: "horizontal",
    initialSplitRatio: 50,
    viewportSim: "720"
  }
}
