import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface MarkdownAndMathStoryArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly focusMode: "all" | "markdown-and-tables" | "latex-math"
}

const meta: Meta<MarkdownAndMathStoryArgs> = {
  title: "Terminal/Transcript/Markdown & Math",
  tags: ["autodocs"],
  args: {
    theme: "darklit",
    cols: 104,
    rows: 36,
    focusMode: "all"
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 52, max: 140, step: 4 }),
    rows: tuiRowsArgType(18, 52, 2),
    focusMode: {
      control: { type: "select" },
      options: ["all", "markdown-and-tables", "latex-math"],
      description: "Focus on full markdown + math, responsive tables, or 2D LaTeX layout"
    }
  },
  render: () =>
    makeTuiStoryTarget("tui-markdown-and-math", {
      title: "Psionic Markdown — [Copy] Code Cards, Responsive Tables & 2D Unicode LaTeX"
    })
}

export default meta
type Story = StoryObj<MarkdownAndMathStoryArgs>

export const WideTableAnd2DMath: Story = {}

export const NarrowVerticalTableFallback: Story = {
  args: {
    cols: 60,
    rows: 36,
    focusMode: "markdown-and-tables"
  }
}

export const DisplayLatexIntegralsAndMatrices: Story = {
  args: {
    cols: 100,
    rows: 22,
    focusMode: "latex-math"
  }
}

export const LightThemeMarkdownAndMath: Story = {
  args: {
    theme: "light",
    cols: 104,
    rows: 36,
    focusMode: "all"
  }
}
