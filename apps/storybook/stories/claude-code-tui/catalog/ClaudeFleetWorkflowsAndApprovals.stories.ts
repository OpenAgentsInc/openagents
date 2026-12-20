import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { claudeCatalogArgTypes } from "../../../src/tui/TuiComparisonStage.ts"
import { makeTuiStoryTarget } from "../../../src/tui/TuiSceneStage.ts"

interface ClaudeFleetApprovalsArgs extends Record<string, unknown> {
  readonly claudeTheme: string
  readonly cols: number
  readonly rows: number
  readonly variant: string
}

const meta: Meta<ClaudeFleetApprovalsArgs> = {
  title: "Claude Code TUI/Component Catalog/04. Fleet, Workflows & Approvals",
  tags: ["autodocs"],
  args: {
    claudeTheme: "claude-dark",
    cols: 108,
    rows: 26,
    variant: "teammate-spinner-tree"
  },
  argTypes: {
    ...claudeCatalogArgTypes(60, 152, 16, 44),
    variant: {
      control: { type: "select" },
      options: [
        "teammate-spinner-tree",
        "workflow-inline-phases",
        "workflow-split-dialog",
        "sticky-fleet-pills",
        "tasks-drawer",
        "bash-classifier",
        "auto-mode-other-agents",
        "edit-diff-approval",
        "ask-user-question",
        "sandbox-and-hook"
      ],
      description: "Active fleet density, workflow phase/split inspector, or permission/question variant"
    }
  },
  render: () =>
    makeTuiStoryTarget("claude-fleet-and-workflows", {
      title: "Claude Code TUI — Density 2 TeammateSpinnerTree (╒═/╞═/╘═) & CoordinatorTaskPanel",
      interactive: true
    })
}

export default meta
type Story = StoryObj<ClaudeFleetApprovalsArgs>

export const TeammateSpinnerTreeAndCoordinatorPanel: Story = {
  args: { variant: "teammate-spinner-tree", cols: 108, rows: 25 }
}

export const WorkflowInlinePhasesAndStageArrows: Story = {
  args: { variant: "workflow-inline-phases", cols: 106, rows: 25 },
  render: () =>
    makeTuiStoryTarget("claude-fleet-and-workflows", {
      title: "Claude Code TUI — Inline <workflow_log>, Phase Cards & ↓ Stage Arrows",
      interactive: true
    })
}

export const WorkflowSplitInspectorAndCheckpointResume: Story = {
  args: { variant: "workflow-split-dialog", cols: 112, rows: 24 },
  render: () =>
    makeTuiStoryTarget("claude-fleet-and-workflows", {
      title: "Claude Code TUI — /workflows Split Master-Detail (Tab level · [p] resume · [s] save)",
      interactive: true
    })
}

export const StickyFleetPillsAnd7CategoryTasksDrawer: Story = {
  args: { variant: "tasks-drawer", cols: 106, rows: 24 },
  render: () =>
    makeTuiStoryTarget("claude-fleet-and-workflows", {
      title: "Claude Code TUI — /tasks 7-Category Drawer & Sticky @name Fleet Pills",
      interactive: true
    })
}

export const BashClassifierShimmerAndOtherAgentsCheck: Story = {
  args: { variant: "auto-mode-other-agents", cols: 106, rows: 22 },
  render: () =>
    makeTuiStoryTarget("claude-permissions-and-questions", {
      title: "Claude Code TUI — Top-Rule PermissionDialog, 20fps Shimmer & 2.1.352 OtherAgentsCheck",
      interactive: true
    })
}

export const AskUserQuestionSplitPreviewAndHooks: Story = {
  args: { variant: "ask-user-question", cols: 110, rows: 22 },
  render: () =>
    makeTuiStoryTarget("claude-permissions-and-questions", {
      title: "Claude Code TUI — Multi-Tab AskUserQuestion (MIN_CONTENT_WIDTH=40 Preview · Tab / ↑ / ↓)",
      interactive: true
    })
}
