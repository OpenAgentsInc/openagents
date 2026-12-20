import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  comparisonArgTypes,
  defaultComparisonArgs,
  makeSideBySideComparisonTarget
} from "../../../src/tui/TuiComparisonStage.ts"

type CompareArgs = typeof defaultComparisonArgs & Record<string, unknown>

const meta: Meta<CompareArgs> = {
  title: "Codex TUI/Side-by-Side vs Psionic/01. Shell, Welcome & Workspace",
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: { ...defaultComparisonArgs, cols: 80, rows: 24 },
  argTypes: comparisonArgTypes,
  render: () =>
    makeSideBySideComparisonTarget({
      id: "shell-welcome",
      title: "Startup Welcome Header — 2-Col Ψ Card vs Borderless Header + 3D Braille Blossom",
      status: "psionic-ahead",
      psionicTitle: "Psionic Code — WelcomeCard (2-Col Ψ + Local StatusNotices)",
      psionicModule: "apps/psionic-code/src/tui/welcomeCard.ts",
      psionicSceneId: "tui-welcome-card",
      psionicFixedArgs: { noticeMode: "warnings" },
      codexTitle: "Codex TUI — SessionHeader + 3D Braille Blossom Stage",
      codexModule: "codex-rs/tui/src/{history_cell/session.rs, empty_state_animation/*}",
      codexSceneId: "codex-foundations-and-motion",
      codexFixedArgs: { variant: "blossom-header" },
      deltas: [
        "Psionic renders a structured 2-column Ψ card + 5 actionable local StatusNotices ($HOME, large AGENTS.md, untrusted MCP)",
        "Codex renders a borderless >_ OpenAI Codex header + optional 60x21 5-light 3D Braille SDF morph (skip 3D novelty)"
      ]
    })
}

export default meta
type Story = StoryObj<CompareArgs>

export const StartupWelcomeBanner: Story = {}

export const ComposerHudAndVoiceStrip: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "shell-composer-hud",
      title: "Bottom Composer, Queued Steers & HUD — StickyFooter vs Shaded BottomPane Stack",
      status: "visual-delta",
      psionicTitle: "Psionic Code — StickyFooter + GhostSuggestions + Throughput HUD",
      psionicModule: "apps/psionic-code/src/tui/{splitFooter/stickyFooter.ts, chromeHelpers.ts}",
      psionicSceneId: "tui-hud-chrome",
      psionicFixedArgs: {},
      codexTitle: "Codex TUI — Borderless 12%-Shaded BottomPane + 3-Tier Steers",
      codexModule: "codex-rs/tui/src/bottom_pane/{mod.rs, chat_composer.rs, pending_input_preview.rs}",
      codexSceneId: "codex-bottom-pane-and-composer",
      codexFixedArgs: { variant: "full-stack" },
      deltas: [
        "Psionic has inline Tab-completable GhostSuggestions + live tok/s & cache-hit HUD",
        "Codex separates next-tool steers vs end-of-turn steers vs follow-up queue + non-modal ActionableBanner"
      ]
    })
}

export const SplitWorkspaceAndRightSidebar: Story = {
  args: { cols: 86, rows: 26 },
  render: () =>
    makeSideBySideComparisonTarget({
      id: "shell-split-sidebar",
      title: "Multi-Pane Workspace & Resizable Split Sidebar (Files, Watched Reader, /diff, Subagents)",
      status: "missing-p0",
      psionicTitle: "Psionic Code — Gap Spec (P0: splitSidebar/*)",
      psionicModule: "apps/psionic-code/src/tui/diffModal.ts (modal today -> splitSidebar P0)",
      psionicSceneId: "psionic-gap-diagnostic-card",
      psionicFixedArgs: {
        priority: "P0",
        componentName: "3-Zone Split Workspace & Right Sidebar",
        codexSource: "codex-rs/tui/src/app/{conversation_workspace,side_pane,sidebar_*}.rs",
        psionicTarget: "apps/psionic-code/src/tui/splitSidebar/sidePane.ts",
        currentPsionic: "Floating ModalStack /diff viewer (diffModal.ts) & SubagentView",
        summary:
          "At >=100 cols, Codex slides open a 180ms smoothstep right pane (Files, parent-dir-watched syntax reader surviving rename(), 128-line chunked /diff, Subagents, Sixel Image) + optional 36-col left Command Center."
      },
      psionicClosestSceneId: "tui-diff-and-rewind-modals",
      psionicClosestTitle: "Psionic Closest Today — Floating /diff Modal (diffModal.ts)",
      psionicClosestFixedArgs: { modal: "diff", viewMode: "split" },
      codexTitle: "Codex TUI — 3-Zone Workspace (Command Center + Chat + Split Sidebar)",
      codexModule: "codex-rs/tui/src/app/{conversation_workspace.rs, side_pane.rs}",
      codexSceneId: "codex-workspace-and-sidebar",
      codexFixedArgs: { variant: "three-zone" },
      deltas: [
        "Top P0 visual gap: Codex keeps conversation + file/diff/subagent tabs visible simultaneously without modal occlusion",
        "Click 'Closest Psionic' above to compare against Psionic's current floating /diff modal"
      ]
    })
}

export const ThemesAndPaletteEngine: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "shell-themes-palettes",
      title: "Theme & Contrast Math — Darklit v2 OKLCH/Daltonized vs OSC-11 + DECSET ?2031 + .tmTheme",
      status: "visual-delta",
      psionicTitle: "Psionic Code — 7 OKLCH Presets (incl. Okabe-Ito Daltonized)",
      psionicModule: "apps/psionic-code/src/tui/theme.ts",
      psionicSceneId: "tui-foundations-themes",
      psionicFixedArgs: {},
      codexTitle: "Codex TUI — OSC 10/11 + ?2031 + 32 syntect / 6 Model .tmThemes",
      codexModule: "codex-rs/tui/src/{style/contrast.rs, tui/palette_source.rs, theme_picker.rs}",
      codexSceneId: "codex-foundations-and-motion",
      codexFixedArgs: { variant: "palettes" },
      deltas: [
        "Psionic leads on perceptual OKLCH math, #000000 Darklit v2 ground & Okabe-Ito colorblind-safe themes",
        "Codex leads on live DECSET ?2031 OS theme-shift subscription & side-by-side Rust diff preview inside /theme"
      ]
    })
}

export const RealtimeVoiceAndAmbientMotion: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "shell-voice-and-motion",
      title: "Inline Voice Strip (`mic ▆▅▄▃▂▁`) & Solari Split-Flap vs Psionic Minimalist Chrome",
      status: "missing-p2",
      psionicTitle: "Psionic Code — Gap Spec (P2: Inline Composer VoiceStrip)",
      psionicModule: "apps/psionic-code/src/tui/composerController.ts",
      psionicSceneId: "psionic-gap-diagnostic-card",
      psionicFixedArgs: {
        priority: "P2",
        componentName: "Inline 2-Row Composer VoiceStrip (Skip Split-Flap/Pets)",
        codexSource: "codex-rs/tui/src/bottom_pane/voice_strip.rs",
        psionicTarget: "apps/psionic-code/src/tui/voiceStrip.ts",
        currentPsionic: "packages/voice + Web/Desktop voice (no TUI meter strip yet)",
        summary:
          "Adopt Codex's compact 2-row Unicode 1/8-block mic/assistant meter strip inside the composer when TUI voice lands; skip the Solari split-flap board, /pets, and ocean film."
      },
      psionicClosestSceneId: "tui-split-footer-overlays",
      psionicClosestTitle: "Psionic Closest Today — Split-Footer Sticky Dock",
      psionicClosestFixedArgs: {},
      codexTitle: "Codex TUI — VoiceStrip Meters + Solari Split-Flap Board",
      codexModule: "codex-rs/tui/src/{bottom_pane/voice_strip.rs, chatwidget/realtime_split_flap.rs}",
      codexSceneId: "codex-foundations-and-motion",
      codexFixedArgs: { variant: "voice-splitflap" },
      deltas: [
        "VoiceStrip embeds 2 rows (`voice ● listening` + `mic ▆▅▄▃▂▁ codex ▁▃▄▅▆█`) cleanly inside composer_rect",
        "Press Tab inside the Codex pane to toggle live mute/unmute state"
      ]
    })
}
