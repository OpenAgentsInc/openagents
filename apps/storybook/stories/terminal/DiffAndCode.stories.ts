import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

interface DiffAndCodeStoryArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly viewMode: "unified" | "split"
  readonly showcaseSection: "all" | "patch-diff" | "code-preview" | "file-tools"
}

const meta: Meta<DiffAndCodeStoryArgs> = {
  title: "Terminal/Transcript/Diff & Code",
  tags: ["autodocs"],
  args: {
    theme: "darklit",
    cols: 112,
    rows: 36,
    viewMode: "unified",
    showcaseSection: "all"
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 64, max: 148, step: 4 }),
    rows: tuiRowsArgType(18, 52, 2),
    viewMode: {
      control: { type: "select" },
      options: ["unified", "split"],
      description: "DiffRenderable layout mode (unified gutter vs side-by-side split)"
    },
    showcaseSection: {
      control: { type: "select" },
      options: ["all", "patch-diff", "code-preview", "file-tools"],
      description: "Focused diff or file-renderer subsection"
    }
  },
  render: () =>
    makeTuiStoryTarget("tui-diff-and-code", {
      title: "Myers Word-Level Diff, Read Code Preview & Coalesced File Edits"
    })
}

export default meta
type Story = StoryObj<DiffAndCodeStoryArgs>

export const UnifiedDiffAndFileTools: Story = {}

export const SideBySideSplitDiff: Story = {
  args: {
    cols: 128,
    rows: 26,
    viewMode: "split",
    showcaseSection: "patch-diff"
  }
}

export const CoalescedEditAndWriteCards: Story = {
  args: {
    cols: 108,
    rows: 28,
    showcaseSection: "file-tools"
  }
}

export const DaltonizedDiffPalette: Story = {
  args: {
    theme: "dark-daltonized",
    viewMode: "unified",
    showcaseSection: "all"
  }
}
