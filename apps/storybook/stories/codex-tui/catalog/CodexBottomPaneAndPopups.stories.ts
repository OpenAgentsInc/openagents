import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { codexCatalogArgTypes } from "../../../src/tui/TuiComparisonStage.ts"
import { makeTuiStoryTarget } from "../../../src/tui/TuiSceneStage.ts"

interface CodexBottomPaneArgs extends Record<string, unknown> {
  readonly codexTheme: string
  readonly cols: number
  readonly rows: number
  readonly variant: string
}

const meta: Meta<CodexBottomPaneArgs> = {
  title: "Codex TUI/Component Catalog/04. Bottom Pane, Composer & Popups",
  tags: ["autodocs"],
  args: {
    codexTheme: "codex-dark",
    cols: 104,
    rows: 26,
    variant: "full-stack"
  },
  argTypes: {
    ...codexCatalogArgTypes(56, 148, 16, 42)
  },
  render: () =>
    makeTuiStoryTarget("codex-bottom-pane-and-composer", {
      title: "Codex TUI — BottomPane Flex Stack, ActionableBanner & Steers",
      interactive: true
    })
}

export default meta
type Story = StoryObj<CodexBottomPaneArgs>

export const BottomPaneStackAndActionableBanner: Story = {
  args: { variant: "full-stack", rows: 26 }
}

export const ComposerVimRemoteImagesAndPasteAnchor: Story = {
  args: { variant: "vim-and-attachments", rows: 22 },
  render: () =>
    makeTuiStoryTarget("codex-bottom-pane-and-composer", {
      title: "Codex TUI — Composer Vim (NORMAL/INSERT/REPLACE), Remote Images & PasteAnchor",
      interactive: true,
      showCursor: true,
      fixedArgs: { variant: "vim-and-attachments" }
    })
}

export const ShellModeAndGraphemeVimSearch: Story = {
  args: { variant: "shell-and-search", rows: 20 },
  render: () =>
    makeTuiStoryTarget("codex-bottom-pane-and-composer", {
      title: "Codex TUI — `!` Shell Mode, `Ctrl+R` & Grapheme-Safe `?` Vim Search",
      interactive: true,
      fixedArgs: { variant: "shell-and-search" }
    })
}

export const MentionsV2UnifiedTabbedPopup: Story = {
  args: { variant: "mentions-v2", rows: 25 },
  render: () =>
    makeTuiStoryTarget("codex-popups-and-approvals", {
      title: "Codex TUI — Mentions v2 (`All Results | Filesystem Only | Plugins`)",
      interactive: true,
      fixedArgs: { variant: "mentions-v2" }
    })
}

export const ShlexNamedSlashFlagsAndMcpPicker: Story = {
  args: { variant: "slash-flags-mcp", rows: 25 },
  render: () =>
    makeTuiStoryTarget("codex-popups-and-approvals", {
      title: "Codex TUI — `shlex` Named `--flag` Completion & `/mcp login` Picker",
      interactive: true,
      fixedArgs: { variant: "slash-flags-mcp" }
    })
}

export const CollapsedAndExpandedAsyncQuestions: Story = {
  args: { variant: "questions-sync-async", rows: 26 },
  render: () =>
    makeTuiStoryTarget("codex-popups-and-approvals", {
      title: "Codex TUI — 15%-Accent Collapsed `QuestionSummary` & `option_fully_seen` Guard",
      interactive: true,
      fixedArgs: { variant: "questions-sync-async" }
    })
}

export const NetworkApprovalAndSecretElicitation: Story = {
  args: { variant: "approval-and-verification", rows: 25 },
  render: () =>
    makeTuiStoryTarget("codex-popups-and-approvals", {
      title: "Codex TUI — Network/Exec ApprovalOverlay & `*`-Masked MCP Elicitation",
      interactive: true,
      fixedArgs: { variant: "approval-and-verification" }
    })
}

export const ReorderableStatuslineAndKeyboardVisualizer: Story = {
  args: { variant: "statusline-hooks-warnings", rows: 23 },
  render: () =>
    makeTuiStoryTarget("codex-popups-and-approvals", {
      title: "Codex TUI — `/statusline` MultiSelectPicker & ANSI Keyboard Layout Visualizer",
      interactive: true,
      fixedArgs: { variant: "statusline-hooks-warnings" }
    })
}
