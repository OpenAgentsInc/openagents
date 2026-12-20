import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  claudeComparisonArgTypes,
  defaultClaudeComparisonArgs,
  makeClaudeSideBySideComparisonTarget
} from "../../../src/tui/TuiComparisonStage.ts"

type ClaudeCompareArgs = typeof defaultClaudeComparisonArgs & Record<string, unknown>

const meta: Meta<ClaudeCompareArgs> = {
  title: "Claude Code TUI/Side-by-Side vs Psionic/01. Shell, Welcome & Composer",
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: { ...defaultClaudeComparisonArgs, cols: 80, rows: 24 },
  argTypes: claudeComparisonArgTypes,
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-shell-welcome-logov2",
      title: "Startup Welcome — Rounded 2-Col Clawd LogoV2 Card vs Psionic 2-Col Ψ WelcomeCard",
      status: "visual-delta",
      psionicTitle: "Psionic Code — WelcomeCard (2-Col Ψ + Actionable Local StatusNotices)",
      psionicModule: "apps/psionic-code/src/tui/welcomeCard.ts",
      psionicSceneId: "tui-welcome-card",
      psionicFixedArgs: { noticeMode: "warnings" },
      claudeTitle: "Claude Code — LogoV2 Split Card (Clawd 9×3 + Tips & Recent Activity)",
      claudeModule: "components/LogoV2/{LogoV2.tsx, Clawd.tsx, CondensedLogo.tsx}",
      claudeSceneId: "claude-welcome-and-themes",
      claudeFixedArgs: { variant: "logo-v2" },
      deltas: [
        "Both use a rounded 2-column startup card with right-hand Tips & Recent sessions plus startup warning notices below",
        "Claude pairs the 9×3 Clawd mascot (#d77757 on #000000 clawdBg) with /tui fullscreen CondensedLogo; Psionic surfaces 5 local diagnostic notices"
      ]
    })
}

export default meta
type Story = StoryObj<ClaudeCompareArgs>

export const StartupLogoV2VsWelcomeCard: Story = {}

export const Themes72TokensVsOklchDarklit: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-themes-72-vs-oklch",
      title: "Theme Architecture — 72-Token Semantic × 6-Theme Picker (`╌` Diff Preview) vs OKLCH Darklit",
      status: "visual-delta",
      psionicTitle: "Psionic Code — 7 Perceptual OKLCH Presets (#000000 Darklit + Okabe-Ito)",
      psionicModule: "apps/psionic-code/src/tui/theme.ts",
      psionicSceneId: "tui-foundations-themes",
      psionicFixedArgs: {},
      psionicClosestSceneId: "tui-interactive-pickers",
      psionicClosestTitle: "Psionic Interactive /theme Picker",
      psionicClosestFixedArgs: { pickerKind: "theme" },
      claudeTitle: "Claude Code — /theme Picker with Dashed (`╌`) Live Word-Diff Preview",
      claudeModule: "utils/theme.ts + components/ThemePicker.tsx",
      claudeSceneId: "claude-welcome-and-themes",
      claudeFixedArgs: { variant: "theme-picker" },
      deltas: [
        "Claude defines 72 semantic color tokens across 6 built-in themes (dark/light × normal/daltonized/ansi16) with live demo.js word-diff preview",
        "Psionic derives full surface hierarchies perceptually in OKLCH on true #000000 Darklit v2 ground"
      ]
    })
}

export const BashModeAndRetiredMemoryVsStickyFooter: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-composer-bash-memory",
      title: "Composer Modes — Side-Borderless `!` Bash & Retired `#` Memory vs StickyFooter + GhostSuggestions",
      status: "visual-delta",
      psionicTitle: "Psionic Code — StickyFooter + Tab GhostSuggestions + Throughput HUD",
      psionicModule: "apps/psionic-code/src/tui/{splitFooter/stickyFooter.ts, chromeHelpers.ts}",
      psionicSceneId: "tui-hud-chrome",
      psionicFixedArgs: {},
      claudeTitle: "Claude Code — `!` Pink bashBorder Rules + Retired `#` <user-memory-input>",
      claudeModule: "components/PromptInput/{PromptInput.tsx, PromptInputFooter.tsx}",
      claudeSceneId: "claude-composer-and-modes",
      claudeFixedArgs: { variant: "bash-mode" },
      deltas: [
        "Claude colors side-borderless `─` composer rules by mode (`bashBorder` #fd5db1, `planMode` #48968c, `effortUltra` #af87ff) and retired live `#` memory prefix in favor of /memory",
        "Psionic provides inline Tab-completable GhostSuggestions and real-time tok/s + cache-hit telemetry"
      ]
    })
}

export const AtPeerAndSlashAutocomplete: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-autocomplete-at-peer",
      title: "Unified `@` Mentions & `2.1.340+` `@peer` Cross-Session IPC vs Psionic AutocompletePopup",
      status: "missing-p1",
      psionicTitle: "Psionic Code — AutocompletePopup (`/`, `@file`, `$skill` Fuzzy Matcher)",
      psionicModule: "apps/psionic-code/src/tui/autocompletePopup.ts",
      psionicSceneId: "tui-autocomplete-popup",
      psionicFixedArgs: { trigger: "file", query: "" },
      claudeTitle: "Claude Code — Unified `@` Popup (`+` File · `◇` MCP · `*` Agent · `#` Chan · `⇄ @peer`)",
      claudeModule: "hooks/unifiedSuggestions.ts + services/peerSessions/",
      claudeSceneId: "claude-composer-and-modes",
      claudeFixedArgs: { variant: "autocomplete-at-peer" },
      deltas: [
        "Claude v2.1.340+ unifies files (`+`), MCP resources (`◇`), running subagents (`*`), channels (`#`), and sibling local sessions (`@peer [repo]`) in one `@` menu",
        "P1 adoption target: add `@agent`, `◇ mcp://`, and local `@peer` IPC routing into Psionic's AutocompletePopup"
      ]
    })
}

export const ModalVimAnd19ContextChords: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-vim-and-19-chords",
      title: "Modal `-- NORMAL --` Vim Motions & `ctrl+x …` 19-Context Chords vs Psionic Shortcuts",
      status: "missing-p2",
      psionicTitle: "Psionic Code — Gap Spec (P2: Scoped Chord Resolver & Optional Vim Mode)",
      psionicModule: "apps/psionic-code/src/tui/composerController.ts",
      psionicSceneId: "psionic-gap-diagnostic-card",
      psionicFixedArgs: {
        priority: "P2",
        componentName: "Scoped Multi-Key Chord Engine (`ctrl+x …`) & Modal Vim Composer",
        codexSource: "claude-code: services/keybindings/{resolver.ts, contexts.ts} + vim/",
        psionicTarget: "apps/psionic-code/src/tui/keybindingChords.ts",
        currentPsionic: "Single-stroke ModalKeyInput & /shortcuts reference modal",
        summary:
          "Claude resolves user keymaps (`~/.claude/keybindings.json`) across 19 UI contexts with pending `ctrl+x …` chord HUD and full Vim normal/operator motions."
      },
      psionicClosestSceneId: "tui-interactive-and-help-modals",
      psionicClosestTitle: "Psionic Closest Today — Keyboard Shortcuts Modal",
      psionicClosestFixedArgs: { modal: "shortcuts" },
      claudeTitle: "Claude Code — `-- NORMAL --` Vim Bar + `ctrl+x …` 19-Context Chord HUD",
      claudeModule: "services/keybindings/ + components/PromptInput/VimStatus.tsx",
      claudeSceneId: "claude-composer-and-modes",
      claudeFixedArgs: { variant: "vim-and-chords" },
      deltas: [
        "Claude supports multi-stroke chords (`ctrl+x e` open $EDITOR, `ctrl+x k` kill background agents) across 19 named focus contexts",
        "Press Esc or `i` inside the Claude pane to toggle `-- NORMAL --` / `-- INSERT --`"
      ]
    })
}
