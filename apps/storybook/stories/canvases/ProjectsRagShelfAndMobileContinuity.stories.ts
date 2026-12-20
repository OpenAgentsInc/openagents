import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  makeProjectsShelfAndMobileContinuityStoryTarget,
  type ProjectsShelfAndMobileContinuityStoryArgs
} from "../../src/canvases/ProjectsShelfAndMobileContinuity.ts"

const meta: Meta<ProjectsShelfAndMobileContinuityStoryArgs> = {
  title: "Product Screens/Projects RAG Shelf & Mobile Continuity",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  render: () => makeProjectsShelfAndMobileContinuityStoryTarget(),
  args: {
    surface: "desktop_projects",
    ragOverflowDefault: false,
    triageFilter: "all",
    mobileSheet: "devices",
    networkTier: "limited",
    effortLevel: "ultracode"
  },
  argTypes: {
    surface: {
      control: { type: "select" },
      options: ["desktop_projects", "mobile_continuity"],
      description: "Active surface (1440px Desktop Projects Shelf vs 390px Mobile Remote Code)"
    },
    ragOverflowDefault: {
      control: { type: "boolean" },
      description:
        "Pre-include large repository packs (>100% context window) to open directly in Automatic RAG Hybrid Search Mode"
    },
    triageFilter: {
      control: { type: "select" },
      options: ["all", "needs_input", "ready_for_review", "working", "completed", "archived"],
      description: "6-state mobile session triage filter"
    },
    mobileSheet: {
      control: { type: "select" },
      options: ["none", "devices", "cloud_network", "effort_usage"],
      description: "Active 390px mobile bottom sheet"
    },
    networkTier: {
      control: { type: "select" },
      options: ["none", "limited", "full"],
      description: "Cloud environment outbound network policy tier"
    },
    effortLevel: {
      control: { type: "select" },
      options: ["low", "medium", "high", "max", "ultracode"],
      description: "Mobile execution effort tier up to Ultracode"
    }
  }
}

export default meta
type Story = StoryObj<ProjectsShelfAndMobileContinuityStoryArgs>

export const DesktopProjectKnowledgeShelfAndRagCutover: Story = {
  args: {
    surface: "desktop_projects",
    ragOverflowDefault: false,
    triageFilter: "all",
    mobileSheet: "none",
    networkTier: "limited",
    effortLevel: "high"
  }
}

export const Mobile390RemoteCodeTriageAndPairedDevices: Story = {
  args: {
    surface: "mobile_continuity",
    ragOverflowDefault: false,
    triageFilter: "all",
    mobileSheet: "devices",
    networkTier: "limited",
    effortLevel: "high"
  }
}

export const MobileCloudEnvironmentNetworkAllowlistSheet: Story = {
  args: {
    surface: "mobile_continuity",
    ragOverflowDefault: false,
    triageFilter: "needs_input",
    mobileSheet: "cloud_network",
    networkTier: "limited",
    effortLevel: "high"
  }
}

export const MobileUltracodeEffortAndUsageMeters: Story = {
  args: {
    surface: "mobile_continuity",
    ragOverflowDefault: true,
    triageFilter: "working",
    mobileSheet: "effort_usage",
    networkTier: "limited",
    effortLevel: "ultracode"
  }
}
