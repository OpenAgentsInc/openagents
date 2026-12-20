import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface ToolAndSubagentStoryArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly category:
    | "all"
    | "burst-and-shell"
    | "agent-and-tasks"
    | "web-mcp-lsp"
    | "question-and-subagent"
  readonly expansionMode: "collapsed" | "preview" | "expanded"
}

const meta: Meta<ToolAndSubagentStoryArgs> = {
  title: "Terminal/Transcript/Tool & Subagent Renderers",
  tags: ["autodocs"],
  args: {
    theme: "darklit",
    cols: 112,
    rows: 42,
    category: "all",
    expansionMode: "preview"
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 64, max: 148, step: 4 }),
    rows: tuiRowsArgType(22, 60, 2),
    category: {
      control: { type: "select" },
      options: [
        "all",
        "burst-and-shell",
        "agent-and-tasks",
        "web-mcp-lsp",
        "question-and-subagent"
      ],
      description: "Filter tool renderer family or view full multi-tool + subagent suite"
    },
    expansionMode: {
      control: { type: "select" },
      options: ["collapsed", "preview", "expanded"],
      description: "3-state tool card prominence & detail expansion mode"
    }
  },
  render: () =>
    makeTuiStoryTarget("tui-tool-and-subagent-renderers", {
      title: "Psionic Tool Cards, Collapsed Read/Search Bursts & Subagent Transcript"
    })
}

export default meta
type Story = StoryObj<ToolAndSubagentStoryArgs>

export const FullRendererSuitePreview: Story = {}

export const ReadSearchBurstAndBashExpanded: Story = {
  args: {
    rows: 26,
    category: "burst-and-shell",
    expansionMode: "expanded"
  }
}

export const AgentTreeSkillCronAndWorktree: Story = {
  args: {
    rows: 26,
    category: "agent-and-tasks",
    expansionMode: "expanded"
  }
}

export const WebSearchMcpAndLspReferences: Story = {
  args: {
    rows: 26,
    category: "web-mcp-lsp",
    expansionMode: "expanded"
  }
}

export const QuestionSummaryAndSubagentChat: Story = {
  args: {
    rows: 32,
    category: "question-and-subagent",
    expansionMode: "preview"
  }
}
