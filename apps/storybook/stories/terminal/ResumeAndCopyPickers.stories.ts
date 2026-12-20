import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface ResumeAndCopyPickersStoryArgs {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly picker: "resume" | "copy"
  readonly query: string
  readonly copyTab: "all" | "code" | "responses"
}

const meta: Meta<ResumeAndCopyPickersStoryArgs> = {
  title: "Terminal/Pickers/ResumeAndCopyPickers",
  tags: ["autodocs"],
  render: () =>
    makeTuiStoryTarget("tui-resume-and-copy-pickers", {
      title: "Session Resume & Code Copy Pickers",
      interactive: true
    }),
  args: {
    theme: "darklit",
    cols: 98,
    rows: 26,
    picker: "resume",
    query: "",
    copyTab: "all"
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 64, max: 144, step: 4 }),
    rows: tuiRowsArgType(16, 44, 2),
    picker: {
      control: { type: "select" },
      options: ["resume", "copy"],
      description: "Select /resume session browser or /copy fenced code block picker"
    },
    query: {
      control: { type: "text" },
      description: "Live search query across session prompts/branches or code blocks"
    },
    copyTab: {
      control: { type: "select" },
      options: ["all", "code", "responses"],
      description: "Active filter tab when picker is copy"
    }
  }
}

export default meta
type Story = StoryObj<ResumeAndCopyPickersStoryArgs>

export const SessionResumeBrowser: Story = {
  args: {
    picker: "resume",
    query: ""
  }
}

export const SessionResumeFilteredByQuery: Story = {
  args: {
    picker: "resume",
    query: "permission"
  }
}

export const CopyPickerAllEntries: Story = {
  args: {
    picker: "copy",
    copyTab: "all"
  }
}

export const CopyPickerFencedCodeBlocksOnly: Story = {
  args: {
    picker: "copy",
    copyTab: "code"
  }
}

export const CopyPickerFullResponses: Story = {
  args: {
    picker: "copy",
    copyTab: "responses"
  }
}
