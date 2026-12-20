import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  FloatingShells,
  type FloatingShellFocus,
  type ScreenShareSource
} from "../../src/workbench/FloatingShells.ts"
import { makeWorkbenchStoryTarget } from "../../src/workbench/workbenchStyles.ts"

interface FloatingShellsStoryArgs extends Record<string, unknown> {
  readonly activeShell: FloatingShellFocus
  readonly companionExpanded: boolean
  readonly attachScreenshot: boolean
  readonly micMuted: boolean
  readonly screenShareSource: ScreenShareSource
  readonly regionHighlight: boolean
  readonly pipPaused: boolean
  readonly pipExpandedToPane: boolean
  readonly manualBrowserControl: boolean
}

const meta: Meta<FloatingShellsStoryArgs> = {
  title: "Workbench/Floating Companion, HUD, PiP & Browser Inspector",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  args: {
    activeShell: "companion",
    companionExpanded: true,
    attachScreenshot: true,
    micMuted: false,
    screenShareSource: "Zed — openagents",
    regionHighlight: true,
    pipPaused: false,
    pipExpandedToPane: false,
    manualBrowserControl: false
  },
  argTypes: {
    activeShell: {
      control: { type: "select" },
      options: ["companion", "voice-hud", "mcp-pip", "browser-inspector"],
      description: "Active floating shell organism"
    },
    companionExpanded: {
      control: { type: "boolean" },
      description: "Expand the Option+Space spotlight pill into mini-conversation"
    },
    attachScreenshot: {
      control: { type: "boolean" },
      description: "Toggle active macOS CGWindow screenshot capture"
    },
    micMuted: {
      control: { type: "boolean" },
      description: "Mute mic in macOS Notch Voice HUD"
    },
    screenShareSource: {
      control: { type: "select" },
      options: ["Entire Display", "Zed — openagents", "Simulator — iPhone 17"],
      description: "Active screen-share window/display target"
    },
    regionHighlight: {
      control: { type: "boolean" },
      description: "Toggle 640×420 agent vision bounding box highlight"
    },
    pipPaused: {
      control: { type: "boolean" },
      description: "Pause live MCP Picture-in-Picture telemetry feed"
    },
    pipExpandedToPane: {
      control: { type: "boolean" },
      description: "Expand floating MCP PiP card into a docked pane"
    },
    manualBrowserControl: {
      control: { type: "boolean" },
      description: "Handoff embedded browser from Computer-Use Agent to Manual Control"
    }
  },
  render: () =>
    makeWorkbenchStoryTarget<FloatingShellsStoryArgs>(FloatingShells, (args) => ({
      activeShell: args.activeShell ?? "companion",
      companionExpanded: args.companionExpanded ?? true,
      attachScreenshot: args.attachScreenshot ?? true,
      micMuted: args.micMuted ?? false,
      screenShareSource: args.screenShareSource ?? "Zed — openagents",
      regionHighlight: args.regionHighlight ?? true,
      pipPaused: args.pipPaused ?? false,
      pipExpandedToPane: args.pipExpandedToPane ?? false,
      manualBrowserControl: args.manualBrowserControl ?? false
    }))
}

export default meta
type Story = StoryObj<FloatingShellsStoryArgs>

export const OptionSpaceFloatingCompanion: Story = {
  args: {
    activeShell: "companion",
    companionExpanded: true,
    attachScreenshot: true
  }
}

export const FloatingVoiceAndScreenShareHud: Story = {
  args: {
    activeShell: "voice-hud",
    micMuted: false,
    screenShareSource: "Zed — openagents",
    regionHighlight: true
  }
}

export const McpPictureInPictureFloatingCard: Story = {
  args: {
    activeShell: "mcp-pip",
    pipPaused: false,
    pipExpandedToPane: false
  }
}

export const BrowserComputerUseTakeControlInspector: Story = {
  args: {
    activeShell: "browser-inspector",
    manualBrowserControl: false
  }
}
