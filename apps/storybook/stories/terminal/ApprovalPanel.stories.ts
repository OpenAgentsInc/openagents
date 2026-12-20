import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface ApprovalPanelStoryArgs {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly scenario: "edit" | "destructive_bash" | "mcp_tool" | "typing_guard"
}

const meta: Meta<ApprovalPanelStoryArgs> = {
  title: "Terminal/Pickers/ApprovalPanel",
  tags: ["autodocs"],
  render: () =>
    makeTuiStoryTarget("tui-approval-panel", {
      title: "Permission Approval Panel",
      interactive: true
    }),
  args: {
    theme: "darklit",
    cols: 96,
    rows: 24,
    scenario: "edit"
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 64, max: 140, step: 4 }),
    rows: tuiRowsArgType(14, 42, 2),
    scenario: {
      control: { type: "select" },
      options: ["edit", "destructive_bash", "mcp_tool", "typing_guard"],
      description:
        "Queued permission approval scenario (Myers file diff, AST destructive shell warning, MCP mutation, or composer typing guard)"
    }
  }
}

export default meta
type Story = StoryObj<ApprovalPanelStoryArgs>

export const FileEditDiffApproval: Story = {
  args: {
    scenario: "edit"
  }
}

export const DestructiveBashWarning: Story = {
  args: {
    scenario: "destructive_bash",
    rows: 26
  }
}

export const McpServerToolApproval: Story = {
  args: {
    scenario: "mcp_tool"
  }
}

export const ComposerTypingGuardActive: Story = {
  args: {
    scenario: "typing_guard"
  }
}

export const LightThemeEditApproval: Story = {
  args: {
    theme: "light",
    scenario: "edit"
  }
}
