import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { claudeCatalogArgTypes } from "../../../src/tui/TuiComparisonStage.ts"
import { makeTuiStoryTarget } from "../../../src/tui/TuiSceneStage.ts"

interface ClaudeThemesWelcomeArgs extends Record<string, unknown> {
  readonly claudeTheme: string
  readonly cols: number
  readonly rows: number
  readonly variant:
    | "logo-v2"
    | "welcome-v2-starry"
    | "theme-picker"
    | "condensed-logo"
    | "palette-swatches"
}

const meta: Meta<ClaudeThemesWelcomeArgs> = {
  title: "Claude Code TUI/Component Catalog/01. Themes, Welcome & Mascot",
  tags: ["autodocs"],
  args: {
    claudeTheme: "claude-dark",
    cols: 104,
    rows: 26,
    variant: "logo-v2"
  },
  argTypes: {
    ...claudeCatalogArgTypes(60, 148, 16, 42),
    variant: {
      control: { type: "select" },
      options: [
        "logo-v2",
        "welcome-v2-starry",
        "theme-picker",
        "condensed-logo",
        "palette-swatches"
      ],
      description: "Claude Code welcome screen, Clawd mascot, `/theme` picker, or 72-token palette matrix"
    }
  },
  render: () =>
    makeTuiStoryTarget("claude-welcome-and-themes", {
      title: "Claude Code TUI — LogoV2, Starry WelcomeV2, /theme Picker & 72-Token Palette",
      interactive: true
    })
}

export default meta
type Story = StoryObj<ClaudeThemesWelcomeArgs>

export const LogoV2TwoColumnWelcomeCard: Story = {
  args: { variant: "logo-v2", cols: 104, rows: 24 }
}

export const WelcomeV2StarryNightOnboarding: Story = {
  args: { variant: "welcome-v2-starry", cols: 100, rows: 25 }
}

export const InteractiveThemePickerWithDashedDiff: Story = {
  args: { variant: "theme-picker", cols: 100, rows: 26 }
}

export const CondensedLogoAndFullscreenChrome: Story = {
  args: { variant: "condensed-logo", cols: 104, rows: 24 }
}

export const Semantic72TokenPaletteMatrix: Story = {
  args: { variant: "palette-swatches", cols: 112, rows: 28 }
}
