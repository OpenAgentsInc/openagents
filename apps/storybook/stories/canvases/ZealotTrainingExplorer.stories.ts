import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  makeZealotTrainingExplorerStoryTarget,
  type ZealotTrainingExplorerStoryArgs
} from "../../src/canvases/ZealotTrainingExplorerStory.ts"

const meta: Meta<ZealotTrainingExplorerStoryArgs> = {
  title: "Canvases & Viewers/Zealot Mid-Training & Tassadar Explorer",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  render: () => makeZealotTrainingExplorerStoryTarget(),
  args: {
    view: "dataflow",
    curveScope: "stage2"
  },
  argTypes: {
    view: {
      control: { type: "select" },
      options: ["dataflow", "curves", "receipts"],
      description: "Active explorer view: Unit MIMO DataflowGraph, WSD 4K mid-training curves, or cryptographic receipts"
    },
    curveScope: {
      control: { type: "select" },
      options: ["stage2", "stage1", "combined"],
      description: "Active trajectory horizon: Stage-2 4K mid-training, Stage-1 1K pretraining, or full 115B lineage"
    }
  }
}

export default meta
type Story = StoryObj<ZealotTrainingExplorerStoryArgs>

export const PipelineDataflowGraph: Story = {
  args: {
    view: "dataflow",
    curveScope: "stage2"
  }
}

export const MidTraining4kLossCurves: Story = {
  args: {
    view: "curves",
    curveScope: "stage2"
  }
}

export const CheckpointsAndUncensoredPretraining: Story = {
  args: {
    view: "receipts",
    curveScope: "stage2"
  }
}
