import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { codexCatalogArgTypes } from "../../../src/tui/TuiComparisonStage.ts"
import { makeTuiStoryTarget } from "../../../src/tui/TuiSceneStage.ts"

interface CodexWorkspaceArgs extends Record<string, unknown> {
  readonly codexTheme: string
  readonly cols: number
  readonly rows: number
  readonly variant: "three-zone" | "diff-and-watch" | "subagents-and-image" | "vim-transcript"
}

const meta: Meta<CodexWorkspaceArgs> = {
  title: "Codex TUI/Component Catalog/02. Workspace, Sidebar & Vim Transcript",
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: {
    codexTheme: "codex-dark",
    cols: 120,
    rows: 26,
    variant: "three-zone"
  },
  argTypes: {
    ...codexCatalogArgTypes(68, 160, 18, 44),
    variant: {
      control: { type: "select" },
      options: ["three-zone", "diff-and-watch", "subagents-and-image", "vim-transcript"],
      description: "TranscriptMode::Owned workspace, split sidebar tab, or Vim select mode"
    }
  },
  render: () =>
    makeTuiStoryTarget("codex-workspace-and-sidebar", {
      title: "Codex TUI — 3-Zone Workspace, Split Sidebar & Vim Select Mode",
      interactive: true
    })
}

export default meta
type Story = StoryObj<CodexWorkspaceArgs>

export const ThreeZoneWorkspaceSplit: Story = {
  args: { variant: "three-zone", cols: 124, rows: 26 }
}

export const SidebarWatchedFileAndChunkedDiff: Story = {
  args: { variant: "diff-and-watch", cols: 112, rows: 24 }
}

export const SidebarSubagentsAndKittyImagePreview: Story = {
  args: { variant: "subagents-and-image", cols: 112, rows: 24 }
}

export const VimTranscriptTableAndAstBlockYank: Story = {
  args: { variant: "vim-transcript", cols: 108, rows: 24 }
}
