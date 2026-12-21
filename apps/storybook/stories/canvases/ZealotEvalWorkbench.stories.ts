import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  makeZealotEvalWorkbenchStoryTarget,
  type ZealotEvalWorkbenchStoryArgs
} from "../../src/canvases/ZealotEvalWorkbenchStory.ts"

const meta: Meta<ZealotEvalWorkbenchStoryArgs> = {
  title: "Canvases & Viewers/Zealot TB 4.1 Evaluation Workbench",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  render: () => makeZealotEvalWorkbenchStoryTarget(),
  args: {
    view: "trajectory",
    taskSlug: "session-window-debug",
    baselineArm: "pq4a_nemotron",
    selectedSplit: "confirm"
  },
  argTypes: {
    view: {
      control: { type: "select" },
      options: ["trajectory", "thresholds", "funnel"],
      description: "Active workbench tab: ATIF-v2.0 trajectory scrubber, Rung-0 counterfactual thresholds + BIO probe, or 5-rung TB 4.1 funnel"
    },
    taskSlug: {
      control: { type: "select" },
      options: ["session-window-debug", "html-js-filter", "production-planning"],
      description: "Inspectable tb41_dev baseline task trace"
    },
    baselineArm: {
      control: { type: "select" },
      options: ["pq4a_off", "pq4a_nemotron"],
      description: "Baseline comparison arm against PQ4A + Zealot"
    },
    selectedSplit: {
      control: { type: "select" },
      options: ["dev", "confirm", "vault"],
      description: "Ch 247 blind-split firewall selector (confirm/vault seal prompts & paths)"
    }
  }
}

export default meta
type Story = StoryObj<ZealotEvalWorkbenchStoryArgs>

export const TrajectoryAbScrubber: Story = {
  args: {
    view: "trajectory",
    taskSlug: "session-window-debug",
    baselineArm: "pq4a_nemotron",
    selectedSplit: "confirm"
  }
}

export const CounterfactualThresholdsAndBioRedaction: Story = {
  args: {
    view: "thresholds",
    taskSlug: "session-window-debug",
    baselineArm: "pq4a_nemotron",
    selectedSplit: "confirm"
  }
}

export const FiveRungFunnelAndCh247BlindSeal: Story = {
  args: {
    view: "funnel",
    taskSlug: "production-planning",
    baselineArm: "pq4a_nemotron",
    selectedSplit: "confirm"
  }
}
