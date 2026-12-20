import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  comparisonArgTypes,
  defaultComparisonArgs,
  makeSideBySideComparisonTarget
} from "../../../src/tui/TuiComparisonStage.ts"

type CompareArgs = typeof defaultComparisonArgs & Record<string, unknown>

const meta: Meta<CompareArgs> = {
  title: "Codex TUI/Side-by-Side vs Psionic/03. Approvals, Questions, Pickers & Vim",
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: { ...defaultComparisonArgs, cols: 80, rows: 25 },
  argTypes: comparisonArgTypes,
  render: () =>
    makeSideBySideComparisonTarget({
      id: "input-async-questions",
      title: "Subagent Questions — Blocking QuestionModal vs Non-Blocking 15%-Accent Collapsed AsyncQuestions",
      status: "missing-p0",
      psionicTitle: "Psionic Code — Gap Spec (P0: Collapsed AsyncQuestions Strip)",
      psionicModule: "apps/psionic-code/src/tui/questionModal.ts",
      psionicSceneId: "psionic-gap-diagnostic-card",
      psionicFixedArgs: {
        priority: "P0",
        componentName: "Non-Blocking Collapsed AsyncQuestions Preview (`⇧← to answer`)",
        codexSource: "codex-rs/tui/src/bottom_pane/{questions.rs, async_questions/*}",
        psionicTarget: "apps/psionic-code/src/tui/questionModal.ts + stickyFooter.ts",
        currentPsionic: "Modal-only QuestionModal (blocks transcript/composer when opened)",
        summary:
          "Render background subagent questions as a compact subtle-accent strip above the composer (`Questions · 1 of N · Shift+Left to answer`), and require `option_fully_seen(index)` before Enter accepts scrolled options."
      },
      psionicClosestSceneId: "tui-interactive-and-help-modals",
      psionicClosestTitle: "Psionic Closest Today — Tabbed QuestionModal",
      psionicClosestFixedArgs: { modal: "question" },
      codexTitle: "Codex TUI — Collapsed 15%-Accent QuestionSummary & Expanded Guard",
      codexModule: "codex-rs/tui/src/bottom_pane/{questions.rs, async_questions/options.rs}",
      codexSceneId: "codex-popups-and-approvals",
      codexFixedArgs: { variant: "questions-sync-async" },
      deltas: [
        "High-impact P0 UX win: background agent questions never hijack focus while you are drafting",
        "`option_fully_seen` prevents accidentally confirming a clipped off-screen choice"
      ]
    })
}

export default meta
type Story = StoryObj<CompareArgs>

export const CollapsedAsyncSubagentQuestions: Story = {}

export const ApprovalsAstBreakdownVsIdleHold: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "input-approvals",
      title: "Permission Approvals — Psionic Shell-AST Breakdown + Ctrl+E/D vs Codex 1s Typing-Idle Hold",
      status: "psionic-ahead",
      psionicTitle: "Psionic Code — AST Destructive Warnings + Ctrl+E/Ctrl+D",
      psionicModule: "apps/psionic-code/src/tui/approvalPanel.ts",
      psionicSceneId: "tui-approval-panel",
      psionicFixedArgs: { scenario: "destructive_bash" },
      codexTitle: "Codex TUI — Network/Exec ApprovalOverlay + `*`-Masked Elicitation",
      codexModule: "codex-rs/tui/src/bottom_pane/{approval_overlay,mcp_server_elicitation}.rs",
      codexSceneId: "codex-popups-and-approvals",
      codexFixedArgs: { variant: "approval-and-verification" },
      deltas: [
        "Psionic leads on AST subcommand decomposition, destructive Git warnings, Ctrl+E risk explainer & Ctrl+D rule debugger",
        "Port Codex's `PROMPT_TYPING_IDLE_DELAY = 1s` hold (Psionic defaults to 0ms) + `open_fullscreen` for clipped commands"
      ]
    })
}

export const UnifiedMentionsAndShlexSlashFlags: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "input-mentions-flags",
      title: "Autocomplete & Mentions — Psionic `@`/`/`/`$` Popup vs Codex Tabbed `mentions_v2` & `shlex` `--flag`s",
      status: "visual-delta",
      psionicTitle: "Psionic Code — Autocomplete (@file / /slash / $skill)",
      psionicModule: "apps/psionic-code/src/tui/autocomplete.ts",
      psionicSceneId: "tui-autocomplete-popup",
      psionicFixedArgs: { trigger: "file", query: "" },
      codexTitle: "Codex TUI — Tabbed Mentions v2 (`All | Filesystem | Plugins` — press Tab/↑/↓!)",
      codexModule: "codex-rs/tui/src/bottom_pane/{mentions_v2/*, chat_composer/slash_argument/*}",
      codexSceneId: "codex-popups-and-approvals",
      codexFixedArgs: { variant: "mentions-v2" },
      deltas: [
        "Codex adds `←/→` category tabs (`All Results | Filesystem Only | Plugins`) + 50% name cap so parent paths never clip",
        "Codex's `slash_argument/named.rs` injects a `shlex::split` probe to complete `--flag`/`--no-flag` outside quotes"
      ]
    })
}

export const ComposerVimAndAsyncPasteAnchor: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "input-composer-vim",
      title: "Composer Editing — Readline + KillRing + Stash vs Full Composer Vim + Async PasteAnchor",
      status: "missing-p1",
      psionicTitle: "Psionic Code — Gap Spec (P1: Opt-In `/vim` Composer Mode)",
      psionicModule: "apps/psionic-code/src/tui/{composerController,composerHelpers}.ts",
      psionicSceneId: "psionic-gap-diagnostic-card",
      psionicFixedArgs: {
        priority: "P1",
        componentName: "Opt-In Composer Vim (`NORMAL`/`INSERT`/`REPLACE`) & Async PasteAnchor",
        codexSource: "codex-rs/tui/src/bottom_pane/textarea/{vim,vim_commands,vim_counts,paste_anchor}.rs",
        psionicTarget: "apps/psionic-code/src/tui/composerController.ts",
        currentPsionic: "Readline KillRing + UndoStack + PromptStash + atomic @/[Image]/[Paste] pills",
        summary:
          "Add opt-in `/vim` mode supporting counts <=999 (10s expiry), d/y/c operators over text objects skipping pill interiors, semantic `.` replay, rich element registers, and byte-shifting async image PasteAnchors."
      },
      psionicClosestSceneId: "tui-global-and-history-search-modals",
      psionicClosestTitle: "Psionic Closest Today — Ctrl+R History Search & Composer",
      psionicClosestFixedArgs: { modal: "history", historyTab: "all" },
      codexTitle: "Codex TUI — Vim NORMAL/INSERT/REPLACE + Remote Image Rows + PasteAnchor",
      codexModule: "codex-rs/tui/src/bottom_pane/textarea/{vim.rs, paste_anchor.rs}",
      codexSceneId: "codex-bottom-pane-and-composer",
      codexFixedArgs: { variant: "vim-and-attachments" },
      deltas: [
        "Press Tab inside the Codex pane to cycle `NORMAL` (magenta) -> `INSERT` (green) -> `REPLACE` (cyan)",
        "Negative bound verified in RE: Codex itself has NO keyboard Vim Visual (`v`/`V`) mode in TextArea"
      ]
    })
}

export const KeymapRecorderAndKeypressInspector: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "input-keymap-inspector",
      title: "Keyboard Setup — 8-Terminal Config Auto-Patcher vs 163-Action `/keymap` Recorder & Keypress Inspector",
      status: "missing-p0",
      psionicTitle: "Psionic Code — Gap Spec (P0: Interactive `/keymap` + Keypress Inspector)",
      psionicModule: "apps/psionic-code/src/tui/{keymap.ts, terminalSetupModal.ts}",
      psionicSceneId: "psionic-gap-diagnostic-card",
      psionicFixedArgs: {
        priority: "P0",
        componentName: "Interactive `/keymap` Browser, Chord Recorder & Keypress Inspector",
        codexSource: "codex-rs/tui/src/keymap_setup/{picker,capture,debug}.rs",
        psionicTarget: "apps/psionic-code/src/tui/modals/keymapModal.ts",
        currentPsionic: "Hot-reloaded keybindings.json (@opentui/keymap) + 8-terminal /terminal-setup patcher",
        summary:
          "Combine Codex's searchable `/keymap` chord recorder + 3s swallowed-key Keypress Inspector directly with Psionic's 8-terminal `/terminal-setup` config auto-patcher!"
      },
      psionicClosestSceneId: "tui-interactive-and-help-modals",
      psionicClosestTitle: "Psionic Closest Today — 8-Terminal `/terminal-setup` Auto-Patcher",
      psionicClosestFixedArgs: { modal: "terminal_setup" },
      codexTitle: "Codex TUI — `/keymap` 163-Action Browser & Keypress Inspector",
      codexModule: "codex-rs/tui/src/keymap_setup/{picker,capture,debug}.rs",
      codexSceneId: "codex-analytics-uitree-and-setup",
      codexFixedArgs: { variant: "keymap-worktrees-migration", subview: "keymap" },
      deltas: [
        "Psionic already auto-patches Ghostty/Kitty/WezTerm/iTerm2/Alacritty/VSCode/Cursor/Warp configs (Codex only prints text hints)",
        "Adding Codex's live chord recorder + 3s swallowed-key inspector makes terminal keybinding setup effortless"
      ]
    })
}
