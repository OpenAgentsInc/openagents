import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface FoundationsStoryArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly colorDepth: "truecolor" | "ansi256" | "ansi16"
  readonly frameIndex: number
  readonly conduitPercent: number
}

const meta: Meta<FoundationsStoryArgs> = {
  title: "Terminal/Foundations/Palettes, Glyphs & SGR",
  tags: ["autodocs"],
  args: {
    theme: "darklit",
    cols: 104,
    rows: 29,
    colorDepth: "truecolor",
    frameIndex: 4,
    conduitPercent: 68
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 64, max: 140, step: 4 }),
    rows: tuiRowsArgType(20, 44, 2),
    colorDepth: {
      control: { type: "select" },
      options: ["truecolor", "ansi256", "ansi16"],
      description: "Simulated terminal color depth quantization"
    },
    frameIndex: {
      control: { type: "range", min: 0, max: 32, step: 1 },
      description: "Animated Psionic pylon & plasma conduit wave frame index"
    },
    conduitPercent: {
      control: { type: "range", min: 0, max: 100, step: 4 },
      description: "Psionic conduit progress bar fill percentage"
    }
  },
  render: () =>
    makeTuiStoryTarget("tui-foundations-themes", {
      title: "Psionic TUI Foundations — OKLCH Palettes, Pylon, ANSI SGR & OSC-8"
    })
}

export default meta
type Story = StoryObj<FoundationsStoryArgs>

export const DarklitTruecolor: Story = {}

export const LightHighContrast: Story = {
  args: {
    theme: "light",
    conduitPercent: 84,
    frameIndex: 9
  }
}

export const DaltonizedColorblindSafe: Story = {
  args: {
    theme: "dark-daltonized",
    conduitPercent: 52,
    frameIndex: 12
  }
}

export const MonochromeNoColor: Story = {
  args: {
    theme: "mono",
    conduitPercent: 75,
    frameIndex: 2
  }
}

export const Ansi16Quantized: Story = {
  args: {
    theme: "dark-ansi",
    colorDepth: "ansi16",
    conduitPercent: 44
  }
}
