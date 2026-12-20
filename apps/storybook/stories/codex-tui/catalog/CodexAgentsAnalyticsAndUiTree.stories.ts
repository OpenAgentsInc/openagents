import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { codexCatalogArgTypes } from "../../../src/tui/TuiComparisonStage.ts"
import { makeTuiStoryTarget } from "../../../src/tui/TuiSceneStage.ts"

interface CodexAgentsAnalyticsArgs extends Record<string, unknown> {
  readonly codexTheme: string
  readonly cols: number
  readonly rows: number
  readonly variant: string
  readonly subview: "keymap" | "worktrees" | "quick-dials" | "migration" | "status-card"
}

const meta: Meta<CodexAgentsAnalyticsArgs> = {
  title: "Codex TUI/Component Catalog/05. Command Center, Dots, Analytics & UiTree",
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: {
    codexTheme: "codex-dark",
    cols: 116,
    rows: 25,
    variant: "command-center",
    subview: "keymap"
  },
  argTypes: {
    ...codexCatalogArgTypes(64, 152, 16, 42),
    subview: {
      control: { type: "select" },
      options: ["keymap", "worktrees", "quick-dials", "migration", "status-card"],
      description: "Active setup view in `SetupKeymapWorktreesAndMigration`"
    }
  },
  render: () =>
    makeTuiStoryTarget("codex-agents-and-dots", {
      title: "Codex TUI — 2-Pane Agent Command Center (press Tab / ↑ / ↓)",
      interactive: true,
      fixedArgs: { variant: "command-center" }
    })
}

export default meta
type Story = StoryObj<CodexAgentsAnalyticsArgs>

export const AgentCommandCenterTwoPane: Story = {}

export const SubagentTranscriptAndPathPicker: Story = {
  args: { cols: 104, rows: 21 },
  render: () =>
    makeTuiStoryTarget("codex-agents-and-dots", {
      title: "Codex TUI — Multi-Agent v2 Transcript Cells & `/root/*` Picker",
      interactive: true,
      fixedArgs: { variant: "subagent-cells" }
    })
}

export const DotsIrcReactionsAndSessionChips: Story = {
  args: { cols: 108, rows: 23 },
  render: () =>
    makeTuiStoryTarget("codex-agents-and-dots", {
      title: "Codex TUI — Dots Live Room, Emoji Reaction Picker & `›_`/`◷` Chips",
      interactive: true,
      fixedArgs: { variant: "dots-irc-and-reactions" }
    })
}

export const DotsSplitScreenReplyReader: Story = {
  args: { cols: 104, rows: 24 },
  render: () =>
    makeTuiStoryTarget("codex-agents-and-dots", {
      title: "Codex TUI — Dots Split-Screen Reply Thread Reader (`panel.rs`)",
      interactive: true,
      fixedArgs: { variant: "dots-split-replies" }
    })
}

export const AnalyticsDashboardTwoColumnCards: Story = {
  args: { cols: 116, rows: 23 },
  render: () =>
    makeTuiStoryTarget("codex-analytics-uitree-and-setup", {
      title: "Codex TUI — 2-Column Rounded Analytics Dashboard Cards",
      interactive: true,
      fixedArgs: { variant: "analytics-cards" }
    })
}

export const AnalyticsUniformAlphaHeatmap: Story = {
  args: { cols: 116, rows: 19 },
  render: () =>
    makeTuiStoryTarget("codex-analytics-uitree-and-setup", {
      title: "Codex TUI — 52x7 Uniform-`■` 5-Stop RGB Alpha Contribution Heatmap",
      interactive: true,
      fixedArgs: { variant: "analytics-heatmap" }
    })
}

export const AnalyticsSignedBidirectionalPlot: Story = {
  args: { cols: 104, rows: 19 },
  render: () =>
    makeTuiStoryTarget("codex-analytics-uitree-and-setup", {
      title: "Codex TUI — Signed Bidirectional `1/8`-Block Plot & `┊` Callouts",
      interactive: true,
      fixedArgs: { variant: "analytics-signed-plot" }
    })
}

export const DeclarativeUiTreeBadgeClamp: Story = {
  args: { cols: 104, rows: 22 },
  render: () =>
    makeTuiStoryTarget("codex-analytics-uitree-and-setup", {
      title: "Codex TUI — Declarative `UiTree` `clamp-keeps-badge` & MCP StatusLine",
      interactive: true,
      fixedArgs: { variant: "uitree-clamp" }
    })
}

export const SetupKeymapWorktreesAndMigration: Story = {
  args: { cols: 108, rows: 25, subview: "keymap" },
  render: () =>
    makeTuiStoryTarget("codex-analytics-uitree-and-setup", {
      title: "Codex TUI — `/keymap` Inspector, `/worktrees`, Quick Dials, `.claude` Migration & `/status`",
      interactive: true,
      fixedArgs: { variant: "keymap-worktrees-migration" }
    })
}
