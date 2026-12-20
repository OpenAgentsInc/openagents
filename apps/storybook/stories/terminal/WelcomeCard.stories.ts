import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface WelcomeCardStoryArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly noticeMode: "none" | "warnings" | "all"
  readonly gitBranch: string
  readonly worktreeName: string
}

const meta: Meta<WelcomeCardStoryArgs> = {
  title: "Terminal/Shell/Welcome Card",
  tags: ["autodocs"],
  args: {
    theme: "darklit",
    cols: 100,
    rows: 22,
    noticeMode: "warnings",
    gitBranch: "feat/tui-workbench",
    worktreeName: ""
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 52, max: 136, step: 4 }),
    rows: tuiRowsArgType(14, 34, 2),
    noticeMode: {
      control: { type: "select" },
      options: ["none", "warnings", "all"],
      description: "Startup local diagnostic notice preset"
    },
    gitBranch: {
      control: { type: "text" },
      description: "Active Git branch badge"
    },
    worktreeName: {
      control: { type: "text" },
      description: "Optional linked Git worktree name"
    }
  },
  render: () =>
    makeTuiStoryTarget("tui-welcome-card", {
      title: "Psionic WelcomeCard — Responsive Startup Header & Status Notices"
    })
}

export default meta
type Story = StoryObj<WelcomeCardStoryArgs>

export const WideTwoColumnWithWarnings: Story = {}

export const CleanWorkspaceNoNotices: Story = {
  args: {
    cols: 104,
    rows: 16,
    noticeMode: "none",
    worktreeName: "wt-fast-verify"
  }
}

export const NarrowStackedUnder80Cols: Story = {
  args: {
    cols: 68,
    rows: 24,
    noticeMode: "warnings"
  }
}

export const AllDiagnosticsWithSettingsErrors: Story = {
  args: {
    cols: 104,
    rows: 26,
    noticeMode: "all"
  }
}
