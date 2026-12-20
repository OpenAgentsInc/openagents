import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { codexCatalogArgTypes } from "../../../src/tui/TuiComparisonStage.ts"
import { makeTuiStoryTarget } from "../../../src/tui/TuiSceneStage.ts"

interface CodexFoundationsArgs extends Record<string, unknown> {
  readonly codexTheme: string
  readonly cols: number
  readonly rows: number
  readonly variant:
    | "palettes"
    | "blossom-header"
    | "ignition-starfield"
    | "voice-splitflap"
    | "ocean-and-pets"
}

const meta: Meta<CodexFoundationsArgs> = {
  title: "Codex TUI/Component Catalog/01. Themes, Session & Motion",
  tags: ["autodocs"],
  args: {
    codexTheme: "codex-dark",
    cols: 104,
    rows: 26,
    variant: "palettes"
  },
  argTypes: {
    ...codexCatalogArgTypes(56, 148, 18, 42),
    variant: {
      control: { type: "select" },
      options: ["palettes", "blossom-header", "ignition-starfield", "voice-splitflap", "ocean-and-pets"],
      description: "Codex TUI foundation, motion, or novelty subsystem"
    }
  },
  render: () =>
    makeTuiStoryTarget("codex-foundations-and-motion", {
      title: "Codex TUI — Palettes, 3D Blossom, Effort Ignition, Voice & Pets",
      interactive: true
    })
}

export default meta
type Story = StoryObj<CodexFoundationsArgs>

export const PalettesContrastAndThemePicker: Story = {
  args: { variant: "palettes" }
}

export const SessionHeaderAnd3dBrailleBlossom: Story = {
  args: { variant: "blossom-header", rows: 27 }
}

export const AstraStarfieldAndEffortIgnition: Story = {
  args: { variant: "ignition-starfield", rows: 24 }
}

export const RealtimeVoiceStripAndSplitFlap: Story = {
  args: { variant: "voice-splitflap", rows: 22 }
}

export const SeasonalOceanFilmAndSixelPetsSkip: Story = {
  args: { variant: "ocean-and-pets", rows: 24 }
}
