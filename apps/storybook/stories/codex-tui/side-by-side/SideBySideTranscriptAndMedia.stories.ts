import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  comparisonArgTypes,
  defaultComparisonArgs,
  makeSideBySideComparisonTarget
} from "../../../src/tui/TuiComparisonStage.ts"

type CompareArgs = typeof defaultComparisonArgs & Record<string, unknown>

const meta: Meta<CompareArgs> = {
  title: "Codex TUI/Side-by-Side vs Psionic/02. Transcript, Diffs, Mermaid & Images",
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: { ...defaultComparisonArgs, cols: 80, rows: 25 },
  argTypes: comparisonArgTypes,
  render: () =>
    makeSideBySideComparisonTarget({
      id: "tx-diffs",
      title: "File Diffs — Psionic Split Side-by-Side + Myers Word-Diff vs Codex Unified Line-Diff",
      status: "psionic-ahead",
      psionicTitle: "Psionic Code — Split (>120c) + <0.4 Myers Word-Diff (diff.ts)",
      psionicModule: "apps/psionic-code/src/tui/diff.ts",
      psionicSceneId: "tui-diff-and-code",
      psionicFixedArgs: { viewMode: "split", showcaseSection: "patch-diff" },
      codexTitle: "Codex TUI — Unified-Only Hunk syntect Diff + CUA/Guardian Cells",
      codexModule: "codex-rs/tui/src/{diff_render.rs, history_cell/computer_activity.rs}",
      codexSceneId: "codex-history-cells-and-mermaid",
      codexFixedArgs: { variant: "diff-and-cua" },
      deltas: [
        "Psionic leads decisively on diffs: side-by-side split view, intra-line Myers word highlights, and 3,000+ line VirtualPatchDiff",
        "Codex adds dedicated ComputerActivityCell (├/└ GUI tree) and Guardian V3 origin-verified denial cells"
      ]
    })
}

export default meta
type Story = StoryObj<CompareArgs>

export const DiffsSplitWordVsUnified: Story = {}

export const ShellAndExplorationCoalescing: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "tx-shell-coalesce",
      title: "Shell & Exploration — 3-State VerbGroup + BashTailBuffer vs ExecCell 3-Projections",
      status: "parity",
      psionicTitle: "Psionic Code — CollapsedReadSearchGroup + BashTailBuffer",
      psionicModule: "apps/psionic-code/src/tui/renderers/{burstAndRenderables,shellRenderers}.ts",
      psionicSceneId: "tui-tool-and-subagent-renderers",
      psionicFixedArgs: { category: "burst-and-shell", expansionMode: "preview" },
      codexTitle: "Codex TUI — ExecCell (Preview / • Explored / $ Rich Transcript)",
      codexModule: "codex-rs/tui/src/exec_cell/{render,compact,transcript}.rs",
      codexSceneId: "codex-history-cells-and-mermaid",
      codexFixedArgs: { variant: "exec-three-modes" },
      deltas: [
        "Psionic groups Read/Search/List/LSP/Web into 700ms-debounced 3-state VerbGroups + \\r-aware ANSI BashTailBuffer",
        "Codex renders 3 distinct ExecCell modes (`• Running`, settled `• Explored`, and `$ cmd` + `✓ • 5ms` in pager) + PTY stdin rows"
      ]
    })
}

export const ThinkingAndProposedPlanCards: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "tx-thinking-plans",
      title: "Thinking Traces & Proposed Plans — Headline-Extracting ThinkingBlock vs Shaded Plan Card",
      status: "psionic-ahead",
      psionicTitle: "Psionic Code — Markdown ThinkingBlock + Headline Extractor",
      psionicModule: "apps/psionic-code/src/tui/thinkingBlock.ts",
      psionicSceneId: "tui-thinking-block",
      psionicFixedArgs: {},
      codexTitle: "Codex TUI — Shaded ProposedPlanCell + :codex-followup Chips",
      codexModule: "codex-rs/tui/src/{history_cell/plans.rs, markdown_render/inline_directives.rs}",
      codexSceneId: "codex-history-cells-and-mermaid",
      codexFixedArgs: { variant: "plan-and-directives" },
      deltas: [
        "Psionic extracts standalone #/** section headlines and renders full muted Markdown on explicit toggle",
        "Codex adds inline clickable `:codex-file-citation[...]` links and `:codex-followup[...]` prompt chips"
      ]
    })
}

export const MermaidSixVsFiveFamilies: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "tx-mermaid-families",
      title: "Native Terminal Mermaid — Psionic 6-Family Merman (+Gantt/GitGraph/Timeline) vs Codex 5-Family (+Class/ER)",
      status: "visual-delta",
      psionicTitle: "Psionic Code — Merman (Gantt + GitGraph — absent in Codex!)",
      psionicModule: "apps/psionic-code/src/tui/renderers/merman/{gantt,gitgraph,timeline}/*",
      psionicSceneId: "tui-merman-diagrams",
      psionicFixedArgs: { diagramType: "gantt", compact: true },
      codexTitle: "Codex TUI — codex-rs/mermaid (classDiagram & erDiagram — press Tab!)",
      codexModule: "codex-rs/mermaid/src/relations.rs",
      codexSceneId: "codex-history-cells-and-mermaid",
      codexFixedArgs: { variant: "mermaid-five", diagramFamily: "classDiagram" },
      deltas: [
        "Psionic has 6 families (Flow, Seq, State, Gantt, GitGraph, Timeline); Codex has 5 (Flow, Seq, State, Class, ER)",
        "Porting Codex's relations.rs (`classDiagram` + `erDiagram`) brings Psionic Merman to all 8 diagram families!"
      ]
    })
}

export const InlineSixelAndKittyRasterImages: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "tx-sixel-images",
      title: "Inline Sixel / Kitty Raster Graphics & Fullscreen Image Viewer",
      status: "missing-p1",
      psionicTitle: "Psionic Code — Gap Spec (P1: renderers/imageCells.ts)",
      psionicModule: "apps/psionic-code/src/tui/composerHelpers.ts ([Image #1] text pills today)",
      psionicSceneId: "psionic-gap-diagnostic-card",
      psionicFixedArgs: {
        priority: "P1",
        componentName: "Inline Sixel / Kitty (tmux U+10EEEE) Image Cells",
        codexSource: "codex-rs/tui/src/{transcript_image.rs, inline_visualization/viewer.rs, pets/sixel.rs}",
        psionicTarget: "apps/psionic-code/src/tui/renderers/imageCells.ts",
        currentPsionic: "Text-only [Image #1] badges & Unicode Merman/LaTeX art",
        summary:
          "Emit Kitty (>=0xC100 + tmux virtual placements), transparent RGB332 Sixel, and iTerm2 OSC 1337 graphics after text diffing inside synchronized frame updates, clamping TIOCGWINSZ <= 65,536 px/cell."
      },
      psionicClosestSceneId: "tui-markdown-and-math",
      psionicClosestTitle: "Psionic Closest Today — Unicode 2D LaTeX & Tables",
      psionicClosestFixedArgs: {},
      codexTitle: "Codex TUI — Inline Sixel/Kitty Chart Cell & Viewer",
      codexModule: "codex-rs/tui/src/{transcript_image.rs, inline_visualization.rs}",
      codexSceneId: "codex-history-cells-and-mermaid",
      codexFixedArgs: { variant: "sixel-viz" },
      deltas: [
        "Codex renders real raster images inline in transcripts, composer thumbnails, and the right sidebar",
        "Clamps malformed PTY TIOCGWINSZ reports to <= 65,536 px/cell to prevent OOM image decode explosions"
      ]
    })
}

export const VimTranscriptTableAndBlockYank: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "tx-vim-table-yank",
      title: "Transcript Copy & Selection — Modal CopyPicker vs Vim AST-Block (`Tab`) & 2D Table (`m`) Yank",
      status: "missing-p1",
      psionicTitle: "Psionic Code — Gap Spec (P1: Vim Select + 2D Table Yank + Sticky Prompt)",
      psionicModule: "apps/psionic-code/src/tui/{copyPicker.ts, transcriptWindow.ts}",
      psionicSceneId: "psionic-gap-diagnostic-card",
      psionicFixedArgs: {
        priority: "P1",
        componentName: "Vim Transcript Select, 2D Table Mark (`m`) & Sticky Prompt Header",
        codexSource: "codex-rs/tui/src/transcript_view/{prompt_header.rs, select_mode/{blocks,table,yank}.rs}",
        psionicTarget: "apps/psionic-code/src/tui/transcriptController.ts",
        currentPsionic: "CopyPicker modal (copyPicker.ts) + mouse selection + OSC-52 plain copy",
        summary:
          "Add a 1-row sticky scrolled-past prompt banner at row 0, keyboard AST block expansion (Tab/Shift+Tab), 2D rectangular Markdown table cell selection (m), and rich text/html desktop clipboard serialization."
      },
      psionicClosestSceneId: "tui-resume-and-copy-pickers",
      psionicClosestTitle: "Psionic Closest Today — CopyPicker Modal (copyPicker.ts)",
      psionicClosestFixedArgs: {},
      codexTitle: "Codex TUI — Sticky Prompt + 2D Table Cell Mark (press ↑/↓ or Tab!)",
      codexModule: "codex-rs/tui/src/transcript_view/select_mode/{blocks,table,yank}.rs",
      codexSceneId: "codex-workspace-and-sidebar",
      codexFixedArgs: { variant: "vim-transcript" },
      deltas: [
        "Codex pins scrolled-past prompts in a 1-row top bar and marks rectangular (row, col) slices inside pipe tables",
        "`yg` holds the caret anchor while paging unloaded older history from app-server before completing the yank"
      ]
    })
}
