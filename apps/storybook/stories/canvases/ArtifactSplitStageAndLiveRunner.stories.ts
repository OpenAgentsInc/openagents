import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  makeArtifactSplitStageStoryTarget,
  type ArtifactSplitStageStoryArgs
} from "../../src/canvases/ArtifactSplitStageRunner.ts"

const meta: Meta<ArtifactSplitStageStoryArgs> = {
  title: "Canvases & Viewers/Artifacts Split Stage & Live Runner",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  render: () => makeArtifactSplitStageStoryTarget(),
  args: {
    artifactKind: "svg-dashboard",
    stageTab: "preview",
    splitPreset: "balanced",
    activeVersionIndex: 3,
    showSelectionPopover: true,
    runtimeErrorActive: false,
    secretFieldMounted: false,
    packagerDrawerOpen: false
  },
  argTypes: {
    artifactKind: {
      control: { type: "select" },
      options: ["svg-dashboard", "mermaid-arch", "slide-deck", "ts-widget"],
      description: "Active oa-artifact:// live stage payload type"
    },
    stageTab: {
      control: { type: "select" },
      options: ["preview", "code", "diff"],
      description: "Stage header view mode (Preview, Code, or Version Line Diff)"
    },
    splitPreset: {
      control: { type: "select" },
      options: ["balanced", "wide", "stage-only"],
      description: "Conversation stream + split stage resize/collapse preset"
    },
    activeVersionIndex: {
      control: { type: "number", min: 0, max: 3, step: 1 },
      description: "Selected revision index in v1..v4 history scrubber"
    },
    showSelectionPopover: {
      control: { type: "boolean" },
      description: "Show inline Improve / Ask floating selection popover"
    },
    runtimeErrorActive: {
      control: { type: "boolean" },
      description: "Simulate uncaught runtime TypeError with 1-click Send error to agent loop"
    },
    secretFieldMounted: {
      control: { type: "boolean" },
      description: "Mount password/API-key <input> to trigger whole-widget [data-share-edit] guard"
    },
    packagerDrawerOpen: {
      control: { type: "boolean" },
      description: "Open Publish / Remix / Standalone .app packager drawer"
    }
  }
}

export default meta
type Story = StoryObj<ArtifactSplitStageStoryArgs>

export const LiveSplitStageWithPreviewAndSelectionPopover: Story = {
  args: {
    artifactKind: "svg-dashboard",
    stageTab: "preview",
    splitPreset: "balanced",
    activeVersionIndex: 3,
    showSelectionPopover: true,
    runtimeErrorActive: false,
    secretFieldMounted: false,
    packagerDrawerOpen: false
  }
}

export const ArtifactVersionScrubberAndLineDiff: Story = {
  args: {
    artifactKind: "mermaid-arch",
    stageTab: "diff",
    splitPreset: "balanced",
    activeVersionIndex: 3,
    showSelectionPopover: false,
    runtimeErrorActive: false,
    secretFieldMounted: false,
    packagerDrawerOpen: false
  }
}

export const RuntimeErrorAutoFixAndSecretShareGuard: Story = {
  args: {
    artifactKind: "ts-widget",
    stageTab: "preview",
    splitPreset: "balanced",
    activeVersionIndex: 3,
    showSelectionPopover: false,
    runtimeErrorActive: true,
    secretFieldMounted: true,
    packagerDrawerOpen: false
  }
}

export const PublishRemixAndStandaloneAppDrawer: Story = {
  args: {
    artifactKind: "slide-deck",
    stageTab: "preview",
    splitPreset: "wide",
    activeVersionIndex: 3,
    showSelectionPopover: false,
    runtimeErrorActive: false,
    secretFieldMounted: false,
    packagerDrawerOpen: true
  }
}
