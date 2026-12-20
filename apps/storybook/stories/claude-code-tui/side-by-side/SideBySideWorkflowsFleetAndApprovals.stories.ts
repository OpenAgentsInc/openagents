import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  claudeComparisonArgTypes,
  defaultClaudeComparisonArgs,
  makeClaudeSideBySideComparisonTarget
} from "../../../src/tui/TuiComparisonStage.ts"

type ClaudeCompareArgs = typeof defaultClaudeComparisonArgs & Record<string, unknown>

const meta: Meta<ClaudeCompareArgs> = {
  title: "Claude Code TUI/Side-by-Side vs Psionic/03. Workflows, 5-Density Fleet & Approvals",
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: { ...defaultClaudeComparisonArgs, cols: 80, rows: 24 },
  argTypes: claudeComparisonArgTypes,
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-workflow-split-dialog-p0",
      title: "Multi-Phase Workflow Orchestration — `WorkflowDetailDialog` (`╭─┬─╮`) & `[p]` Checkpoint Resume vs Psionic",
      status: "missing-p0",
      psionicTitle: "Psionic Code — Gap Spec (P0: WorkflowDetailDialog & Checkpoint Resume)",
      psionicModule: "apps/psionic-code/src/tui/diagnosticsAndTeamModals.ts (tasks modal today)",
      psionicSceneId: "psionic-gap-diagnostic-card",
      psionicFixedArgs: {
        priority: "P0",
        componentName: "Split Master-Detail Workflow Dialog (`╭─┬─╮`) & `[p]` Checkpoint Resume",
        codexSource: "claude-code: components/tasks/WorkflowDetailDialog.tsx + WorkflowProgress.tsx",
        psionicTarget: "apps/psionic-code/src/tui/workflowDetailModal.ts",
        currentPsionic: "Background Tasks & Team Topology Modal (diagnosticsAndTeamModals.ts)",
        summary:
          "Claude v2.1.337+ renders phased multi-step workflows with `╭─┬─╮` master-detail step inspection, `[s]` workflow script export, and `[p]` resume from the last completed checkpoint."
      },
      psionicClosestSceneId: "tui-diagnostics-and-team-modals",
      psionicClosestTitle: "Psionic Closest Today — Background Tasks & Team Modal",
      psionicClosestFixedArgs: { modal: "tasks" },
      claudeTitle: "Claude Code — `WorkflowDetailDialog` (`╭─┬─╮` Split, `[p]` Resume, `[s]` Save)",
      claudeModule: "components/tasks/{WorkflowDetailDialog.tsx, WorkflowProgress.tsx}",
      claudeSceneId: "claude-fleet-and-workflows",
      claudeFixedArgs: { variant: "workflow-split-dialog" },
      deltas: [
        "Top P0 Claude workflow feature: master-detail step inspection (`╭─┬─╮` / `╰─┴─╯`) with `[p]` checkpoint resume and `[s]` reusable workflow export",
        "Press `p` or `s` inside the Claude pane, or switch left pane to 'Closest Psionic' to compare against Psionic's Tasks modal"
      ]
    })
}

export default meta
type Story = StoryObj<ClaudeCompareArgs>

export const WorkflowDetailSplitDialogAndCheckpointResume: Story = {}

export const FiveDensityTeammateSpinnerTreeVsSubagentFade: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-fleet-5-density-tree",
      title: "Multi-Agent Fleet — 5-Density `TeammateSpinnerTree` (`╒═`/`╞═`/`╘═`) vs Psionic `SubagentView` 10s Fade",
      status: "visual-delta",
      psionicTitle: "Psionic Code — SubagentView Cards + 10s Completion Auto-Fade",
      psionicModule: "apps/psionic-code/src/tui/subagentView.ts",
      psionicSceneId: "tui-tool-and-subagent-renderers",
      psionicFixedArgs: { category: "agent-and-tasks", expansionMode: "preview" },
      psionicClosestSceneId: "tui-diagnostics-and-team-modals",
      psionicClosestTitle: "Psionic Team Topology Modal",
      psionicClosestFixedArgs: { modal: "team" },
      claudeTitle: "Claude Code — 5-Density Adaptive `TeammateSpinnerTree` (`<=3 / <=8 / <=15 / <=30 / 31+`)",
      claudeModule: "components/spinner/TeammateSpinnerTree.tsx",
      claudeSceneId: "claude-fleet-and-workflows",
      claudeFixedArgs: { variant: "teammate-spinner-tree" },
      deltas: [
        "Claude scales fleet trees across 5 density tiers (`<=3` verbose tool args -> `31+` single-line aggregate counter) with double-bar `╒═`/`╞═`/`╘═` connectors and 8-color subagent cycle",
        "Press Tab inside the Claude pane to cycle live fleet scale (`3 -> 8 -> 15 -> 35` teammates)"
      ]
    })
}

export const StickyAtNameFleetPillsAndUltraplan: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-sticky-fleet-pills-ultraplan",
      title: "Interactive Fleet Pills & `ultraplan` — Sticky `@name` Bar (`Shift+↑/↓`) vs Psionic Team Modal",
      status: "visual-delta",
      psionicTitle: "Psionic Code — Team & Swarms Coordinator Modal (`/team`)",
      psionicModule: "apps/psionic-code/src/tui/diagnosticsAndTeamModals.ts",
      psionicSceneId: "tui-diagnostics-and-team-modals",
      psionicFixedArgs: { modal: "team" },
      claudeTitle: "Claude Code — Sticky `@main @researcher @verifier` Pills + `◇ ultraplan`",
      claudeModule: "components/fleet/TeammateFooterPills.tsx + commands/ultraplan/",
      claudeSceneId: "claude-fleet-and-workflows",
      claudeFixedArgs: { variant: "sticky-fleet-pills" },
      deltas: [
        "Claude pins colored `@teammate` pills directly below the composer (`Shift+Up/Down` focuses any live teammate transcript in-place without modal switching)",
        "Remote `◇ ultraplan` offloads multi-agent architectural planning to cloud sandboxes and streams approved phases back locally"
      ]
    })
}

export const AutoModeClassifierAndOtherAgentsVsLocalAstApproval: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-auto-classifier-vs-psionic-ast",
      title: "Permission Safety — Cloud Auto-Mode Classifier & `OtherAgentsCheck` vs Psionic Local AST `ApprovalPanel`",
      status: "psionic-ahead",
      psionicTitle: "Psionic Code — Local Shell AST Risk Analyzer (`Ctrl+E` Explain / `Ctrl+D` Diff)",
      psionicModule: "apps/psionic-code/src/tui/approvalPanel.ts",
      psionicSceneId: "tui-approval-panel",
      psionicFixedArgs: { scenario: "destructive_bash" },
      claudeTitle: "Claude Code — `auto` Classifier Shimmer + `OtherAgentsCheck` Worktree Warning",
      claudeModule: "components/permissions/{BashPermissionRequest.tsx, OtherAgentsCheck.tsx}",
      claudeSceneId: "claude-permissions-and-questions",
      claudeFixedArgs: { variant: "auto-mode-other-agents" },
      deltas: [
        "Psionic leads on deterministic zero-latency local shell AST parsing, inline `Ctrl+E` risk explanation, `Ctrl+D` diff toggle, and typing-guard anti-fat-finger protection",
        "Adopt Claude's `OtherAgentsCheck` banner warning when sibling agents or git worktrees have uncommitted edits in the same directory"
      ]
    })
}

export const AskUserQuestionSplitPreviewVsQuestionModal: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-ask-user-split-preview",
      title: "Structured Elicitation — `AskUserQuestion` Split Markdown/ASCII Preview vs Psionic `QuestionModal`",
      status: "visual-delta",
      psionicTitle: "Psionic Code — Multi-Tab QuestionModal (Single/Multi-Select + Freeform)",
      psionicModule: "apps/psionic-code/src/tui/interactiveAndHelpModals.ts",
      psionicSceneId: "tui-interactive-and-help-modals",
      psionicFixedArgs: { modal: "question" },
      claudeTitle: "Claude Code — `AskUserQuestion` Tab Header + Right-Hand Markdown/ASCII Preview",
      claudeModule: "tools/AskUserQuestionTool/AskUserQuestionDialog.tsx",
      claudeSceneId: "claude-permissions-and-questions",
      claudeFixedArgs: { variant: "ask-user-question" },
      deltas: [
        "Claude attaches per-option `markdown` preview payloads so highlighting each choice renders live ASCII architecture diagrams or code snippets in a split preview box",
        "Press Up/Down inside either pane to compare option navigation and custom answer entry"
      ]
    })
}
