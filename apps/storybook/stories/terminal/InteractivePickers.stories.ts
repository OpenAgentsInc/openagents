import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface InteractivePickersStoryArgs {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly pickerKind: "model" | "theme" | "config" | "transcript_search"
  readonly query: string
  readonly effortLevel: "low" | "medium" | "high" | "max"
  readonly configTab: "status" | "config" | "usage"
}

const meta: Meta<InteractivePickersStoryArgs> = {
  title: "Terminal/Pickers/InteractivePickers",
  tags: ["autodocs"],
  render: () =>
    makeTuiStoryTarget("tui-interactive-pickers", {
      title: "Interactive Pickers & Settings",
      interactive: true
    }),
  args: {
    theme: "darklit",
    cols: 96,
    rows: 24,
    pickerKind: "model",
    query: "",
    effortLevel: "high",
    configTab: "config"
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 60, max: 140, step: 4 }),
    rows: tuiRowsArgType(14, 42, 2),
    pickerKind: {
      control: { type: "select" },
      options: ["model", "theme", "config", "transcript_search"],
      description: "Active interactive overlay (/model, /theme, /config, or /find transcript search)"
    },
    query: {
      control: { type: "text" },
      description: "Initial search query for filtering items or transcript matches"
    },
    effortLevel: {
      control: { type: "select" },
      options: ["low", "medium", "high", "max"],
      description: "Reasoning effort slider bar level in the /model picker (←/→)"
    },
    configTab: {
      control: { type: "select" },
      options: ["status", "config", "usage"],
      description: "Initial tab when pickerKind is config"
    }
  }
}

export default meta
type Story = StoryObj<InteractivePickersStoryArgs>

export const ModelPickerWithEffortSlider: Story = {
  args: {
    pickerKind: "model",
    effortLevel: "high"
  }
}

export const ThemePresetPicker: Story = {
  args: {
    pickerKind: "theme"
  }
}

export const ConfigSettingsModal: Story = {
  args: {
    pickerKind: "config",
    configTab: "config",
    rows: 26
  }
}

export const ConfigUsageTelemetryTab: Story = {
  args: {
    pickerKind: "config",
    configTab: "usage",
    rows: 26
  }
}

export const TranscriptSearchOverlay: Story = {
  args: {
    pickerKind: "transcript_search",
    query: "checkpoint",
    rows: 20
  }
}
