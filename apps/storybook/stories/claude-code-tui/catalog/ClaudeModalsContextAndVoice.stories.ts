import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { claudeCatalogArgTypes } from "../../../src/tui/TuiComparisonStage.ts"
import { makeTuiStoryTarget } from "../../../src/tui/TuiSceneStage.ts"

interface ClaudeModalsVoiceArgs extends Record<string, unknown> {
  readonly claudeTheme: string
  readonly cols: number
  readonly rows: number
  readonly variant: string
}

const meta: Meta<ClaudeModalsVoiceArgs> = {
  title: "Claude Code TUI/Component Catalog/05. Modals, Context & Voice",
  tags: ["autodocs"],
  args: {
    claudeTheme: "claude-dark",
    cols: 108,
    rows: 25,
    variant: "context-grid"
  },
  argTypes: {
    ...claudeCatalogArgTypes(60, 152, 16, 44),
    variant: {
      control: { type: "select" },
      options: [
        "context-grid",
        "doctor",
        "mcp-and-events",
        "config-and-rewind",
        "plugins-and-eval",
        "webrtc-voice-call",
        "ptt-voice-hold",
        "claude-mod-client",
        "osc-7501-status"
      ],
      description: "/context 10x10 grid, /doctor BUNAOT01, /mcp McpEvents, /rewind, /plugin eval, voice-call.node, or Mods"
    }
  },
  render: () =>
    makeTuiStoryTarget("claude-context-and-modals", {
      title: "Claude Code TUI — /context 10x10 Grid (⛁/⛝/⛶) & Deferred ToolSearch MCP Table",
      interactive: true
    })
}

export default meta
type Story = StoryObj<ClaudeModalsVoiceArgs>

export const Context10x10GridAndDeferredToolSearch: Story = {
  args: { variant: "context-grid", cols: 108, rows: 24 }
}

export const DoctorBunAotWxAndShellGuardWrappers: Story = {
  args: { variant: "doctor", cols: 108, rows: 22 },
  render: () =>
    makeTuiStoryTarget("claude-context-and-modals", {
      title: "Claude Code TUI — /doctor (BUNAOT01 W^X, accept-program TOFU, rm-stand-in & git-wrapper)",
      interactive: true
    })
}

export const ScopedMcpServersOAuthAndPushEvents: Story = {
  args: { variant: "mcp-and-events", cols: 106, rows: 23 },
  render: () =>
    makeTuiStoryTarget("claude-context-and-modals", {
      title: "Claude Code TUI — /mcp Server Scopes, SEP-990 OAuth & 2.1.349+ McpEvents Push Subs",
      interactive: true
    })
}

export const TransactionalConfigAndRewindSummarize: Story = {
  args: { variant: "config-and-rewind", cols: 108, rows: 24 },
  render: () =>
    makeTuiStoryTarget("claude-context-and-modals", {
      title: "Claude Code TUI — Transactional /config (Esc Rollback) & /rewind Summarize From Here",
      interactive: true
    })
}

export const PluginManagerAndHillclimbWaldEval: Story = {
  args: { variant: "plugins-and-eval", cols: 108, rows: 24 },
  render: () =>
    makeTuiStoryTarget("claude-context-and-modals", {
      title: "Claude Code TUI — /plugin 4-Tab Manager & claude plugin eval (hillclimb/v2 Wald 95% CI)",
      interactive: true
    })
}

export const WebRtcVoiceCallModsClientAndOsc7501: Story = {
  args: { variant: "webrtc-voice-call", cols: 106, rows: 25 },
  render: () =>
    makeTuiStoryTarget("claude-voice-and-mods", {
      title: "Claude Code TUI — voice-call.node (AEC3 WebRTC), PTT Waveform, Mods <Client> & OSC 7501",
      interactive: true
    })
}
