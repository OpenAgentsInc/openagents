import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface AutocompleteStoryArgs {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly trigger: "slash" | "file" | "skill"
  readonly query: string
}

const meta: Meta<AutocompleteStoryArgs> = {
  title: "Terminal/Pickers/Autocomplete",
  tags: ["autodocs"],
  render: () =>
    makeTuiStoryTarget("tui-autocomplete-popup", {
      title: "Composer Autocomplete Popup",
      interactive: true,
      showCursor: true
    }),
  args: {
    theme: "darklit",
    cols: 92,
    rows: 15,
    trigger: "slash",
    query: ""
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 56, max: 136, step: 4 }),
    rows: tuiRowsArgType(10, 28, 2),
    trigger: {
      control: { type: "select" },
      options: ["slash", "file", "skill"],
      description: "Composer autocomplete trigger mode (/slash, @file mention, or $skill invocation)"
    },
    query: {
      control: { type: "text" },
      description: "Initial filter query after the trigger sigil"
    }
  }
}

export default meta
type Story = StoryObj<AutocompleteStoryArgs>

export const SlashCommandPalette: Story = {
  args: {
    trigger: "slash",
    query: ""
  }
}

export const SlashModelArgumentPopover: Story = {
  args: {
    trigger: "slash",
    query: "model "
  }
}

export const WorkspaceFileMentions: Story = {
  args: {
    trigger: "file",
    query: "src/"
  }
}

export const SkillInvocations: Story = {
  args: {
    trigger: "skill",
    query: ""
  }
}

export const FilteredSkillVerify: Story = {
  args: {
    trigger: "skill",
    query: "ver"
  }
}
