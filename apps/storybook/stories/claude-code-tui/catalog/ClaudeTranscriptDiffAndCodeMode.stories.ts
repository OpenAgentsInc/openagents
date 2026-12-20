import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { claudeCatalogArgTypes } from "../../../src/tui/TuiComparisonStage.ts"
import { makeTuiStoryTarget } from "../../../src/tui/TuiSceneStage.ts"

interface ClaudeTranscriptDiffArgs extends Record<string, unknown> {
  readonly claudeTheme: string
  readonly cols: number
  readonly rows: number
  readonly variant:
    | "exploration-rollup"
    | "structured-diff"
    | "code-mode-repl"
    | "thinking-and-stalled"
    | "markdown-and-bash-bg"
}

const meta: Meta<ClaudeTranscriptDiffArgs> = {
  title: "Claude Code TUI/Component Catalog/03. Transcript, Diff & Code Mode",
  tags: ["autodocs"],
  args: {
    claudeTheme: "claude-dark",
    cols: 106,
    rows: 25,
    variant: "exploration-rollup"
  },
  argTypes: {
    ...claudeCatalogArgTypes(60, 148, 16, 42),
    variant: {
      control: { type: "select" },
      options: [
        "exploration-rollup",
        "structured-diff",
        "code-mode-repl",
        "thinking-and-stalled",
        "markdown-and-bash-bg"
      ],
      description: "700ms exploration rollup, unified word-highlighted StructuredDiff, Code Mode REPL, or stalled stream"
    }
  },
  render: () =>
    makeTuiStoryTarget("claude-transcript-diff-and-codemode", {
      title: "Claude Code TUI — ⏺ Gutter, 700ms Rollup, Unified Word Diff & Code Mode REPL",
      interactive: true
    })
}

export default meta
type Story = StoryObj<ClaudeTranscriptDiffArgs>

export const ExplorationRollup700msHeldHint: Story = {
  args: { variant: "exploration-rollup", cols: 104, rows: 24 }
}

export const UnifiedWordHighlightedStructuredDiff: Story = {
  args: { variant: "structured-diff", cols: 108, rows: 25 }
}

export const TransparentCodeModeReplAndVirtualTools: Story = {
  args: { variant: "code-mode-repl", cols: 106, rows: 25 }
}

export const ThinkingShimmerAndStalledStreamRedShift: Story = {
  args: { variant: "thinking-and-stalled", cols: 104, rows: 24 }
}

export const LiveBashTailMarkdownTablesAndMonokai: Story = {
  args: { variant: "markdown-and-bash-bg", cols: 108, rows: 26 }
}
