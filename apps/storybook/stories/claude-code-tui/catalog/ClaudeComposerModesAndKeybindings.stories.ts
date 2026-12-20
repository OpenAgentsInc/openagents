import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { claudeCatalogArgTypes } from "../../../src/tui/TuiComparisonStage.ts"
import { makeTuiStoryTarget } from "../../../src/tui/TuiSceneStage.ts"

interface ClaudeComposerModesArgs extends Record<string, unknown> {
  readonly claudeTheme: string
  readonly cols: number
  readonly rows: number
  readonly variant:
    | "normal-and-hud"
    | "bash-mode"
    | "autocomplete-at-peer"
    | "slash-and-effort"
    | "vim-and-chords"
}

const meta: Meta<ClaudeComposerModesArgs> = {
  title: "Claude Code TUI/Component Catalog/02. Composer, Modes & Keybindings",
  tags: ["autodocs"],
  args: {
    claudeTheme: "claude-dark",
    cols: 104,
    rows: 25,
    variant: "normal-and-hud"
  },
  argTypes: {
    ...claudeCatalogArgTypes(60, 148, 16, 42),
    variant: {
      control: { type: "select" },
      options: [
        "normal-and-hud",
        "bash-mode",
        "autocomplete-at-peer",
        "slash-and-effort",
        "vim-and-chords"
      ],
      description: "PromptInput mode, `@peer` autocomplete, `/effort` 42-col slider, or Modal Vim & chords"
    }
  },
  render: () =>
    makeTuiStoryTarget("claude-composer-and-modes", {
      title: "Claude Code TUI — Side-Borderless PromptInput, ! Bash, @peer, /effort & Modal Vim",
      interactive: true,
      showCursor: true
    })
}

export default meta
type Story = StoryObj<ClaudeComposerModesArgs>

export const NormalComposerAtomicPillsAndSteers: Story = {
  args: { variant: "normal-and-hud", cols: 104, rows: 24 }
}

export const BashPinkBorderAndRetiredMemoryCell: Story = {
  args: { variant: "bash-mode", cols: 104, rows: 24 }
}

export const UnifiedAtMentionAndCrossSessionPeerPopup: Story = {
  args: { variant: "autocomplete-at-peer", cols: 104, rows: 25 }
}

export const FuzzySlashPopupAnd42ColEffortSlider: Story = {
  args: { variant: "slash-and-effort", cols: 104, rows: 26 }
}

export const ModalVimAnd19ContextChordHud: Story = {
  args: { variant: "vim-and-chords", cols: 104, rows: 25 }
}
