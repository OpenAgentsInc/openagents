import { effectComponent, type Meta, type StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  RichFormControlsShowcase,
  type RichFormControlsProps
} from "../../src/platform-ui/RichFormControls.ts"

const meta: Meta<RichFormControlsProps> = {
  title: "Platform UI/Rich Form Controls",
  tags: ["autodocs"],
  render: () => effectComponent(RichFormControlsShowcase),
  args: {
    section: "all",
    initialDatePreset: "last-30",
    sliderMinMs: 120,
    sliderMaxMs: 850
  },
  argTypes: {
    section: {
      control: { type: "select" },
      options: ["all", "date-range", "combobox", "slider", "tag-input", "adorned-input"]
    },
    initialDatePreset: {
      control: { type: "select" },
      options: ["today", "last-7", "last-14", "last-30", "mtd", "qtd", "ytd"]
    },
    sliderMinMs: {
      control: { type: "range", min: 0, max: 1100, step: 10 }
    },
    sliderMaxMs: {
      control: { type: "range", min: 100, max: 1250, step: 10 }
    }
  }
}

export default meta
type Story = StoryObj<RichFormControlsProps>

export const PresetRailTwoMonthDateRange: Story = {
  args: {
    section: "date-range",
    initialDatePreset: "last-30"
  }
}

export const GroupedMultiSelectCombobox: Story = {
  args: {
    section: "combobox"
  }
}

export const TickedAndDualThumbRangeSlider: Story = {
  args: {
    section: "slider",
    sliderMinMs: 120,
    sliderMaxMs: 850
  }
}

export const ValidatedPasteSplittingTagInput: Story = {
  args: {
    section: "tag-input"
  }
}

export const AdornedClearableInputs: Story = {
  args: {
    section: "adorned-input"
  }
}
