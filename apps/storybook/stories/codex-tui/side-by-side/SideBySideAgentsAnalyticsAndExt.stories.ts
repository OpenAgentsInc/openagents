import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  comparisonArgTypes,
  defaultComparisonArgs,
  makeSideBySideComparisonTarget
} from "../../../src/tui/TuiComparisonStage.ts"

type CompareArgs = typeof defaultComparisonArgs & Record<string, unknown>

const meta: Meta<CompareArgs> = {
  title: "Codex TUI/Side-by-Side vs Psionic/04. Agents, Analytics, UiTree & Flows",
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: { ...defaultComparisonArgs, cols: 82, rows: 25 },
  argTypes: comparisonArgTypes,
  render: () =>
    makeSideBySideComparisonTarget({
      id: "ext-command-center",
      title: "Multi-Agent Supervision — Psionic Create-Agent Wizard + Team Modal vs Codex Cross-Project Command Center",
      status: "missing-p0",
      psionicTitle: "Psionic Code — /agents Browser & 6-Step YAML Create Wizard",
      psionicModule: "apps/psionic-code/src/tui/{modals/agentsModal.ts, modals/teamModal.ts, resumePicker.ts}",
      psionicSceneId: "tui-workspace-modals",
      psionicFixedArgs: { modal: "agents" },
      psionicClosestSceneId: "tui-diagnostics-and-team-modals",
      psionicClosestTitle: "Psionic Team Roster, Tasks & Mailbox Modal",
      psionicClosestFixedArgs: { modal: "team" },
      codexTitle: "Codex TUI — 2-Pane Cross-Project Agent Command Center (press Tab/↑/↓!)",
      codexModule: "codex-rs/tui/src/app/{agent_center/*, agents_overview*.rs}",
      codexSceneId: "codex-agents-and-dots",
      codexFixedArgs: { variant: "command-center" },
      deltas: [
        "Psionic leads on agent authoring (6-step YAML wizard) and 10s truecolor completion fade-out",
        "Codex leads on cross-project triage (`All | Needs you | Working | Ready | Inactive`, `⌃g` Project/Dir/Status/Model groups, `⌥←`/`⌥→`)"
      ]
    })
}

export default meta
type Story = StoryObj<CompareArgs>

export const MultiAgentCommandCenter: Story = {}

export const AnalyticsAndSignedPlots: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "ext-analytics-plots",
      title: "Usage & Wallet Telemetry — Psionic `/stats` + 10x10 `/context` vs Codex Uniform-`■` Heatmap & Signed `1/8`-Blocks",
      status: "visual-delta",
      psionicTitle: "Psionic Code — /stats Modal (Heatmap, Sparklines & Local tok/s)",
      psionicModule: "apps/psionic-code/src/tui/{statsModal.ts, contextModal.ts, modals/walletModal.ts}",
      psionicSceneId: "tui-diagnostics-and-team-modals",
      psionicFixedArgs: { modal: "stats" },
      psionicClosestSceneId: "tui-diagnostics-and-team-modals",
      psionicClosestTitle: "Psionic /context — 10x10 Proportional Context Grid",
      psionicClosestFixedArgs: { modal: "context" },
      codexTitle: "Codex TUI — Signed Bidirectional 1/8-Block Plot & `┊` Callouts",
      codexModule: "codex-rs/tui/src/analytics/{dashboard.rs, activity_chart/palette.rs, plot/painting.rs}",
      codexSceneId: "codex-analytics-uitree-and-setup",
      codexFixedArgs: { variant: "analytics-signed-plot" },
      deltas: [
        "Psionic's 10x10 `/context` category grid & Lightning/Spark `walletModal` have no Codex equivalent",
        "Port Codex's uniform-`■` 5-stop alpha heatmap (replaces `░▒▓█` noise) + signed `.reversed()` negative `1/8`-blocks for sats flow!"
      ]
    })
}

export const DeclarativeUiTreeExtensionCards: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "ext-uitree",
      title: "Sandboxed Extension UI — Bounded `64 KiB` `UiTree` JSON Cards & Atomic Badge Clamp",
      status: "missing-p1",
      psionicTitle: "Psionic Code — Gap Spec (P1: renderers/uiTree.ts)",
      psionicModule: "apps/psionic-code/src/tui/{statusLine.ts, renderers/webAndMcpRenderers.ts}",
      psionicSceneId: "psionic-gap-diagnostic-card",
      psionicFixedArgs: {
        priority: "P1",
        componentName: "Declarative Bounded `UiTree` JSON Card Engine (`<=64 KiB` / `<=256` nodes)",
        codexSource: "codex-rs/tui/src/ui_tree/{mod,decode,prepare,render/flex,render/allocate}.rs",
        psionicTarget: "apps/psionic-code/src/tui/renderers/uiTree.ts",
        currentPsionic: "Shell-script ANSI statusLine.ts + text MCP tool cards + live browser TuiFrame",
        summary:
          "Decode Effect-Schema-validated UiTree JSON (`row`, `col`, `text`, `badge`, `icon`, `spacer`, `link`, `list`, `code`) into @opentui/core nodes with atomic badge `breakable_minimum` clamping — zero shell execution needed."
      },
      psionicClosestSceneId: "tui-tool-and-subagent-renderers",
      psionicClosestTitle: "Psionic Closest Today — Web, MCP & LSP Renderers",
      psionicClosestFixedArgs: { category: "web-mcp-lsp", expansionMode: "preview" },
      codexTitle: "Codex TUI — UiTree `clamp-keeps-badge` & MCP StatusLine",
      codexModule: "codex-rs/tui/src/ui_tree/* + tests/fixtures/ui_tree/web-parity.json",
      codexSceneId: "codex-analytics-uitree-and-setup",
      codexFixedArgs: { variant: "uitree-clamp" },
      deltas: [
        "Even shrunk down to 8 columns (`…  ✓ ok `), Codex's `breakable_minimum` allocator never drops the status badge",
        "Verified offline against headless Chromium 156 on a GNU Unifont 8x20px grid (`web-parity.json`)"
      ]
    })
}

export const DotsMultiplayerIrcAndSplitReplies: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "ext-dots-irc",
      title: "Collaborative Rooms — Psionic Team Mailbox & `/btw` vs Codex `Dots` IRC Gutter, Reactions & Split Reply Reader",
      status: "missing-p2",
      psionicTitle: "Psionic Code — Team Roster, Shared Tasks & Mailbox Modal",
      psionicModule: "apps/psionic-code/src/tui/{modals/teamModal.ts, btwModal.ts}",
      psionicSceneId: "tui-diagnostics-and-team-modals",
      psionicFixedArgs: { modal: "team" },
      psionicClosestSceneId: "tui-interactive-and-help-modals",
      psionicClosestTitle: "Psionic /btw Ephemeral Side-Question Modal",
      psionicClosestFixedArgs: { modal: "btw" },
      codexTitle: "Codex TUI — Dots IRC Gutter, Emoji Reactions & Session Chips",
      codexModule: "codex-rs/tui/src/{dot/irc.rs, dot/reactions.rs, app/dots/panel.rs}",
      codexSceneId: "codex-agents-and-dots",
      codexFixedArgs: { variant: "dots-irc-and-reactions" },
      deltas: [
        "Skip OpenAI's proprietary `calpico-chatgpt-messaging` cloud service",
        "Reuse the responsive `clock | nick | │` IRC gutter, `›_`/`◷` live chips & split reply reader for OpenAgents Nostr/team rooms"
      ]
    })
}

export const WorktreesQuickDialsAndMigration: Story = {
  render: () =>
    makeSideBySideComparisonTarget({
      id: "ext-worktrees-migration",
      title: "Session Lifecycle — Psionic Double-Esc `/rewind` & `/export` vs Codex `/worktrees`, Quick Dials & `.claude` Importer",
      status: "visual-delta",
      psionicTitle: "Psionic Code — Double-Esc Code+Chat Checkpoint Rewind (rewindModal.ts)",
      psionicModule: "apps/psionic-code/src/tui/{rewindModal.ts, modals/exportModal.ts, modals/safetyGuards.ts}",
      psionicSceneId: "tui-diff-and-rewind-modals",
      psionicFixedArgs: { modal: "rewind", rewindStep: "select-turn" },
      psionicClosestSceneId: "tui-diff-and-rewind-modals",
      psionicClosestTitle: "Psionic /export Markdown/JSON/ATIF Modal",
      psionicClosestFixedArgs: { modal: "export", exportTab: "preview" },
      codexTitle: "Codex TUI — `.claude`/`.cursor` Config Migration (press Tab for /worktrees & Quick Dials!)",
      codexModule: "codex-rs/tui/src/{external_agent_config_migration/*, worktree_browser.rs, app/quick_dials.rs}",
      codexSceneId: "codex-analytics-uitree-and-setup",
      codexFixedArgs: { variant: "keymap-worktrees-migration", subview: "migration" },
      deltas: [
        "Psionic leads on double-Esc code+chat checkpoint `/rewind` and `/export` (ATIF-v2.0 / Markdown)",
        "Press Tab inside the Codex pane to cycle `/keymap`, `/worktrees`, `Quick Dials (1..0)`, `Config Migration`, and `/status`"
      ]
    })
}
