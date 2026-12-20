import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface MermanDiagramsStoryArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly diagramType:
    | "flowchart"
    | "sequence"
    | "state"
    | "gantt"
    | "gitgraph"
    | "pie"
    | "timeline"
    | "xychart"
  readonly compact: boolean
}

const meta: Meta<MermanDiagramsStoryArgs> = {
  title: "Terminal/Transcript/Merman Diagrams",
  tags: ["autodocs"],
  args: {
    theme: "darklit",
    cols: 112,
    rows: 28,
    diagramType: "flowchart",
    compact: true
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 68, max: 148, step: 4 }),
    rows: tuiRowsArgType(16, 46, 2),
    diagramType: {
      control: { type: "select" },
      options: ["flowchart", "sequence", "state", "gantt", "gitgraph", "pie", "timeline", "xychart"],
      description: "Mermaid diagram syntax variant rendered through Merman + Psionic Markdown"
    },
    compact: {
      control: { type: "boolean" },
      description: "Compact cell spacing in Merman 2D diagram layout"
    }
  },
  render: () =>
    makeTuiStoryTarget("tui-merman-diagrams", {
      title: "Merman Terminal Diagrams — 2D Unicode Box & Lifeline Routing"
    })
}

export default meta
type Story = StoryObj<MermanDiagramsStoryArgs>

export const FlowchartRouting: Story = {}

export const SequenceLifelines: Story = {
  args: {
    diagramType: "sequence",
    rows: 22
  }
}

export const StateMachineLifecycle: Story = {
  args: {
    diagramType: "state",
    rows: 28
  }
}

export const GanttAndGitGraph: Story = {
  args: {
    diagramType: "gitgraph",
    rows: 20
  }
}

export const TimelineMilestones: Story = {
  args: {
    diagramType: "timeline",
    rows: 24
  }
}
