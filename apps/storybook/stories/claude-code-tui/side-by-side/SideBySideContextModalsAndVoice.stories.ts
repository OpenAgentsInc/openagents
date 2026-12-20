import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  claudeComparisonArgTypes,
  defaultClaudeComparisonArgs,
  makeClaudeSideBySideComparisonTarget
} from "../../../src/tui/TuiComparisonStage.ts"

type ClaudeCompareArgs = typeof defaultClaudeComparisonArgs & Record<string, unknown>

const meta: Meta<ClaudeCompareArgs> = {
  title: "Claude Code TUI/Side-by-Side vs Psionic/04. Context Grid, Modals & WebRTC Voice",
  tags: ["autodocs"],
  parameters: { layout: "fullscreen" },
  args: { ...defaultClaudeComparisonArgs, cols: 80, rows: 24 },
  argTypes: claudeComparisonArgTypes,
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-context-10x10-grid",
      title: "Token Budget Visualization — `/context` `10×10` `⛁`/`⛝`/`⛶` Cell Grid vs Psionic `ContextModal`",
      status: "visual-delta",
      psionicTitle: "Psionic Code — ContextModal (Stacked Category Bars + Compaction Controls)",
      psionicModule: "apps/psionic-code/src/tui/diagnosticsAndTeamModals.ts",
      psionicSceneId: "tui-diagnostics-and-team-modals",
      psionicFixedArgs: { modal: "context" },
      claudeTitle: "Claude Code — `/context` `10×10` 100-Cell `⛁` Used / `⛝` Autocompact / `⛶` Free Grid",
      claudeModule: "commands/context/ContextVisualization.tsx",
      claudeSceneId: "claude-context-and-modals",
      claudeFixedArgs: { variant: "context-grid" },
      deltas: [
        "Claude's iconic 10×10 glyph matrix (`⛁` system/tools/MCP/memory/messages, `⛝` reserved autocompact buffer, `⛶` free capacity) communicates 1%-per-cell budget proportions at a glance",
        "Psionic pairs stacked category bars with interactive per-source token pruning and compaction triggers"
      ]
    })
}

export default meta
type Story = StoryObj<ClaudeCompareArgs>

export const Context10x10GridVsContextModal: Story = {}

export const DoctorAndSafetyShimsVsDoctorModal: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-doctor-and-shims",
      title: "Environment Health & Shell Wrappers — `/doctor` + `rm-stand-in.sh` / `git-wrapper.sh` vs `DoctorModal`",
      status: "visual-delta",
      psionicTitle: "Psionic Code — DoctorModal (Runtime, Auth, Sandbox & Tooling Checks)",
      psionicModule: "apps/psionic-code/src/tui/diagnosticsAndTeamModals.ts",
      psionicSceneId: "tui-diagnostics-and-team-modals",
      psionicFixedArgs: { modal: "doctor" },
      claudeTitle: "Claude Code — `/doctor` + PATH Guard Shims (`rm-stand-in.sh`, `git-wrapper.sh`)",
      claudeModule: "commands/doctor/Doctor.tsx + services/shell/{rm-stand-in.sh, git-wrapper.sh}",
      claudeSceneId: "claude-context-and-modals",
      claudeFixedArgs: { variant: "doctor" },
      deltas: [
        "Claude injects PATH wrapper shims (`rm-stand-in.sh` & `git-wrapper.sh`) inside agent subshells to intercept destructive `rm -rf` / `git push --force` calls even inside nested scripts",
        "Both `/doctor` surfaces audit ripgrep, sandbox posture, MCP health, and oversized instruction files"
      ]
    })
}

export const McpAndLiveEventsVsMcpManagerModal: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-mcp-events-vs-manager",
      title: "MCP Management & Push Notifications — `/mcp` + `McpEvents` (`↻`) vs Psionic `McpManagerModal`",
      status: "visual-delta",
      psionicTitle: "Psionic Code — McpManagerModal (OAuth, Tool Counts & Reconnect)",
      psionicModule: "apps/psionic-code/src/tui/workspaceModals.ts",
      psionicSceneId: "tui-workspace-modals",
      psionicFixedArgs: { modal: "mcp" },
      claudeTitle: "Claude Code — `/mcp` Server Inspector + Live `↻ McpEvents` Push Stream",
      claudeModule: "components/mcp/{McpServerDialog.tsx, McpEventsRow.tsx}",
      claudeSceneId: "claude-context-and-modals",
      claudeFixedArgs: { variant: "mcp-and-events" },
      deltas: [
        "Claude surfaces server-pushed `notifications/resources/updated` & webhook events inline (`↻ McpEvents`) alongside OAuth scopes and per-server token footprints",
        "Psionic provides unified MCP server toggle, transport diagnostics, and per-tool schema browsing"
      ]
    })
}

export const RewindSummarizeFromHereAndPluginEvalVsRewindModal: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-rewind-summarize-and-eval",
      title: "Time Travel & Skill Evals — `/rewind` `'Summarize from here'` & `/plugin eval` vs Psionic `RewindModal`",
      status: "visual-delta",
      psionicTitle: "Psionic Code — RewindModal (4-Mode Code/Conversation Checkpoint Restore)",
      psionicModule: "apps/psionic-code/src/tui/rewindModal.ts",
      psionicSceneId: "tui-diff-and-rewind-modals",
      psionicFixedArgs: { modal: "rewind", rewindStep: "select-turn" },
      psionicClosestSceneId: "tui-workspace-modals",
      psionicClosestTitle: "Psionic Skills & Workspace Plugins Modal",
      psionicClosestFixedArgs: { modal: "skills" },
      claudeTitle: "Claude Code — `Esc Esc` `/rewind` (`Summarize from here`) & `/plugin eval`",
      claudeModule: "components/MessageSelector.tsx + commands/plugin/PluginEval.tsx",
      claudeSceneId: "claude-context-and-modals",
      claudeFixedArgs: { variant: "config-and-rewind" },
      deltas: [
        "Claude adds non-destructive `'Summarize from here'` inside `/rewind` (compressing later turns while keeping files intact) plus `/plugin eval` assertion pass/fail matrices",
        "Psionic's RewindModal already supports granular per-turn file diff preview and decoupled code-vs-transcript restore"
      ]
    })
}

export const FullDuplexWebRtcVoiceCallAndClientModVm: Story = {
  render: () =>
    makeClaudeSideBySideComparisonTarget({
      id: "claude-webrtc-voice-and-mod-vm",
      title: "Full-Duplex Native `voice-call.node` (`[TALK FROM A VOICE CALL]`) & `<Client>` Mod VM vs Psionic",
      status: "missing-p1",
      psionicTitle: "Psionic Code — Gap Spec (P1: Full-Duplex AEC3 TUI Voice Call & Sandboxed UI Mods)",
      psionicModule: "apps/psionic-code/src/tui/splitFooter/stickyFooter.ts",
      psionicSceneId: "psionic-gap-diagnostic-card",
      psionicFixedArgs: {
        priority: "P1",
        componentName: "Full-Duplex WebRTC TUI Voice Call (AEC3) & Sandboxed `<Client>` Mod VM",
        codexSource: "claude-code: native/voice-call.node + services/mods/ClientVm.tsx",
        psionicTarget: "apps/psionic-code/src/tui/voiceCallHud.ts",
        currentPsionic: "packages/voice + Split-Footer Sticky Dock (no full-duplex TUI call banner yet)",
        summary:
          "Claude v2.1.337+ ships a native Rust/WebRTC `voice-call.node` addon with hardware AEC3 barge-in (`[TALK FROM A VOICE CALL]` transcript tag), Spacebar PTT `/voice`, OSC 7501 terminal title progress, and a QuickJS/VM `<Client>` Ink component sandbox."
      },
      psionicClosestSceneId: "tui-split-footer-overlays",
      psionicClosestTitle: "Psionic Closest Today — Split-Footer Sticky Dock & Toasts",
      psionicClosestFixedArgs: {},
      claudeTitle: "Claude Code — `◉ ON CALL` WebRTC AEC3 Waveform + `[TALK FROM A VOICE CALL]`",
      claudeModule: "services/voice/voiceCall.ts + components/mods/ClientHost.tsx",
      claudeSceneId: "claude-voice-and-mods",
      claudeFixedArgs: { variant: "webrtc-voice-call" },
      deltas: [
        "Claude's native `voice-call.node` enables hands-free full-duplex voice coding alongside live terminal edits and tool calls",
        "Switch `claudeFixedArgs` in Catalog 05 to also inspect Spacebar PTT, `<Client>` Mod VM, and OSC 7501 terminal progress"
      ]
    })
}
