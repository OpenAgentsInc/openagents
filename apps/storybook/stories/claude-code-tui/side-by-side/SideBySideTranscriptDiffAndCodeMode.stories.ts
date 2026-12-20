import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  claudeComparisonArgTypes,
  defaultClaudeComparisonArgs,
  makeClaudeSideBySideComparisonTarget
} from "../../../src/tui/TuiComparisonStage.ts"

type ClaudeCompareArgs = typeof defaultClaudeComparisonArgs & Record<string, unknown>

const meta: Meta<ClaudeCompareArgs> = {
  title: "Claude Code TUI/Side-by-Side vs Psionic/02. Transcript, Diffs & Code Mode",
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: { ...defaultClaudeComparisonArgs, cols: 80, rows: 24 },
  argTypes: claudeComparisonArgTypes,
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-exploration-rollup-700ms",
      title: "Exploration Coalescing — `700ms` Monotonic `CollapsedReadSearchContent` vs Psionic Burst Grouping",
      status: "parity",
      psionicTitle: "Psionic Code — CollapsedReadSearchGroup + Dedicated Tool Renderers",
      psionicModule: "apps/psionic-code/src/tui/toolRenderers/collapsedReadSearchGroup.ts",
      psionicSceneId: "tui-tool-and-subagent-renderers",
      psionicFixedArgs: { category: "burst-and-shell", expansionMode: "preview" },
      claudeTitle: "Claude Code — `⏺ Searched for 3 patterns, read 5 files` (`700ms` Hold)",
      claudeModule: "components/messages/CollapsedReadSearchContent.tsx",
      claudeSceneId: "claude-transcript-diff-and-codemode",
      claudeFixedArgs: { variant: "exploration-rollup" },
      deltas: [
        "Both coalesce consecutive Read/Grep/Glob exploration calls into a single monotonic summary row with expandable child lines",
        "Claude holds active spinner state for 700ms (`2`-col `<NoSelect>` `⏺ ` gutter + `5`-col `'  ⎿  '`) to prevent 1-frame layout jitter"
      ]
    })
}

export default meta
type Story = StoryObj<ClaudeCompareArgs>

export const ExplorationRollup700msVsToolRenderers: Story = {}

export const UnifiedStructuredDiffVsSplitMyersVirtualPatchDiff: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-diff-unified-vs-psionic-split",
      title: "Code Diffs — Unified Word-Level `StructuredDiff` vs Psionic Split Myers `VirtualPatchDiff`",
      status: "psionic-ahead",
      psionicTitle: "Psionic Code — Split/Unified Myers VirtualPatchDiff + Tree-Sitter Syntax",
      psionicModule: "apps/psionic-code/src/tui/virtualPatchDiff.ts",
      psionicSceneId: "tui-diff-and-code",
      psionicFixedArgs: { viewMode: "split", showcaseSection: "patch-diff" },
      claudeTitle: "Claude Code — Unified Single-Column `StructuredDiff` (`diffAddedWordBg`)",
      claudeModule: "components/StructuredDiff.tsx",
      claudeSceneId: "claude-transcript-diff-and-codemode",
      claudeFixedArgs: { variant: "structured-diff" },
      deltas: [
        "Psionic leads with native side-by-side + unified Myers VirtualPatchDiff, full Tree-sitter token coloring inside changed lines, and 10k-line virtualization",
        "Claude renders clean inline word-level background spans (`diffAddedWordBg` / `diffRemovedWordBg`) with daltonized blue/orange safe pairs"
      ]
    })
}

export const CodeModeReplVsExecuteBatch: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-code-mode-repl-vs-batch",
      title: "Programmatic Tool Composition — `2.1.323+` `Code Mode` `REPL` vs Psionic Tool Cards",
      status: "visual-delta",
      psionicTitle: "Psionic Code — Parallel MCP & Batch Tool Call Renderers",
      psionicModule: "apps/psionic-code/src/tui/toolRenderers/mcpToolRenderer.ts",
      psionicSceneId: "tui-tool-and-subagent-renderers",
      psionicFixedArgs: { category: "web-mcp-lsp", expansionMode: "preview" },
      claudeTitle: "Claude Code — `⏺ Code(...)` + `REPL'ing 6 times` Virtual Inner Tool Tree",
      claudeModule: "tools/ReplTool/{ReplTool.tsx, VirtualToolRow.tsx}",
      claudeSceneId: "claude-transcript-diff-and-codemode",
      claudeFixedArgs: { variant: "code-mode-repl" },
      deltas: [
        "Claude v2.1.323+ executes multi-step JS orchestration over MCP/local tools in one model turn while projecting transparent virtual inner tool rows (`REPL'ing 6 times`)",
        "Psionic pairs typed `execute_batch` tool composition with structured per-server MCP & LSP cards"
      ]
    })
}

export const ThinkingShimmerAndStalledRedShiftVsThinkingBlock: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-thinking-stalled-vs-psionic",
      title: "Reasoning & Stall Telemetry — `✻` R→L Shimmer & `>3s→5s` `stalledRed` vs Psionic `ThinkingBlock`",
      status: "visual-delta",
      psionicTitle: "Psionic Code — Collapsible ThinkingBlock with Duration & Token Budget",
      psionicModule: "apps/psionic-code/src/tui/thinkingBlock.ts",
      psionicSceneId: "tui-thinking-block",
      psionicFixedArgs: {},
      claudeTitle: "Claude Code — 12-Frame `✻` Shimmer + `>3s→5s` Lerp to `stalledRed` (`#ab2b3f`)",
      claudeModule: "components/Spinner/{ShimmeredText.tsx, stallColor.ts}",
      claudeSceneId: "claude-transcript-diff-and-codemode",
      claudeFixedArgs: { variant: "thinking-and-stalled" },
      deltas: [
        "Claude smoothly interpolates spinner/verb RGB from `claude` (#d97757) to `stalledRed` (#ab2b3f) between 3s and 5s of SSE silence — ambient stall feedback with zero modal noise",
        "Psionic renders structured collapsible reasoning blocks with dedicated thinking syntax styling"
      ]
    })
}

export const MarkdownTablesAndLiveBashBackgrounding: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-markdown-bash-bg-vs-psionic",
      title: "Rich Markdown & Live `Bash` (`ctrl+b`) — GFM Tables + Monokai Regex vs Tree-Sitter + 2D KaTeX",
      status: "psionic-ahead",
      psionicTitle: "Psionic Code — Streaming Markdown, 2D Unicode Math & Merman Diagrams",
      psionicModule: "apps/psionic-code/src/tui/{markdownRenderer.ts, latexMath.ts}",
      psionicSceneId: "tui-markdown-and-math",
      psionicFixedArgs: {},
      psionicClosestSceneId: "tui-tool-and-subagent-renderers",
      psionicClosestTitle: "Psionic Live Bash Tailing & Burst Cards",
      psionicClosestFixedArgs: { category: "burst-and-shell", expansionMode: "preview" },
      claudeTitle: "Claude Code — Live `Bash` (`ctrl+b` Background) + Box Tables + `STORAGE_KEYWORDS`",
      claudeModule: "tools/BashTool/BashToolResultMessage.tsx + utils/markdown.ts",
      claudeSceneId: "claude-transcript-diff-and-codemode",
      claudeFixedArgs: { variant: "markdown-and-bash-bg" },
      deltas: [
        "Psionic leads on rich assistant output with native Tree-sitter code blocks, 2D Unicode KaTeX equations, and inline Merman diagrams",
        "Claude's `ctrl+b` instant foreground-to-background Bash promotion without killing the child PTY is a crisp ergonomic benchmark"
      ]
    })
}
