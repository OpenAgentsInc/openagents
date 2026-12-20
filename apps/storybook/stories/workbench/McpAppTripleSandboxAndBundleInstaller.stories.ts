import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  McpAppTripleSandboxAndInstaller,
  type McpRuntimeKind,
  type McpSandboxViewMode,
  type McpSignatureStatus,
  type SandboxIncidentState
} from "../../src/workbench/McpAppTripleSandboxAndInstaller.ts"
import { makeWorkbenchStoryTarget } from "../../src/workbench/workbenchStyles.ts"

interface McpTripleSandboxStoryArgs extends Record<string, unknown> {
  readonly viewMode: McpSandboxViewMode
  readonly autoStreamJson: boolean
  readonly initialIncident: SandboxIncidentState
  readonly signatureStatus: McpSignatureStatus
  readonly runtimeKind: McpRuntimeKind
  readonly decoyAlertActive: boolean
  readonly droppedHostLinkWarning: boolean
}

const meta: Meta<McpTripleSandboxStoryArgs> = {
  title: "Workbench/3-Layer MCP Sandbox & Bundle Installer",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  args: {
    viewMode: "sandbox-inspector",
    autoStreamJson: true,
    initialIncident: "healthy",
    signatureStatus: "valid",
    runtimeKind: "uv",
    decoyAlertActive: false,
    droppedHostLinkWarning: false
  },
  argTypes: {
    viewMode: {
      control: { type: "select" },
      options: ["sandbox-inspector", "mcpb-installer", "split-both"],
      description: "Inspect 3-layer sandbox rings, .mcpb v0.4 installer & gate, or both side-by-side"
    },
    autoStreamJson: {
      control: { type: "boolean" },
      description: "Stream tool-input-delta chunks through IncrementalJsonParser into live guest rows"
    },
    initialIncident: {
      control: { type: "select" },
      options: [
        "healthy",
        "sigkill_focus_theft",
        "sigkill_second_navigation",
        "payload_rejected_over_256kib",
        "child_loss_watchdog_wiped"
      ],
      description: "Initial sandbox security state or OS SIGKILL / bridge ceiling incident"
    },
    signatureStatus: {
      control: { type: "inline-radio" },
      options: ["valid", "unsigned_blocked"],
      description: "MCPB_SIG_V1 PKCS#7 X.509 signature status vs Enterprise signature policy"
    },
    runtimeKind: {
      control: { type: "inline-radio" },
      options: ["uv", "node", "binary"],
      description: "Desktop extension server.type isolation runtime"
    },
    decoyAlertActive: {
      control: { type: "boolean" },
      description: "Activate mcpToolCallGate duplicate case-variant key decoy alert ('to' vs 'To')"
    },
    droppedHostLinkWarning: {
      control: { type: "boolean" },
      description: "Show mid-flight dropped-host-link 'may already have run' non-idempotent warning"
    }
  },
  render: () =>
    makeWorkbenchStoryTarget<McpTripleSandboxStoryArgs>(
      McpAppTripleSandboxAndInstaller,
      (args) => ({
        viewMode: args.viewMode ?? "sandbox-inspector",
        autoStreamJson: args.autoStreamJson ?? true,
        initialIncident: args.initialIncident ?? "healthy",
        signatureStatus: args.signatureStatus ?? "valid",
        runtimeKind: args.runtimeKind ?? "uv",
        decoyAlertActive: args.decoyAlertActive ?? false,
        droppedHostLinkWarning: args.droppedHostLinkWarning ?? false
      })
    )
}

export default meta
type Story = StoryObj<McpTripleSandboxStoryArgs>

export const ThreeLayerSandboxAndStreamingJsonHealer: Story = {
  args: {
    viewMode: "sandbox-inspector",
    autoStreamJson: true,
    initialIncident: "healthy",
    signatureStatus: "valid",
    runtimeKind: "uv",
    decoyAlertActive: false,
    droppedHostLinkWarning: false
  }
}

export const FocusTheftAndNavigationSigkillWatchdog: Story = {
  args: {
    viewMode: "sandbox-inspector",
    autoStreamJson: false,
    initialIncident: "sigkill_focus_theft",
    signatureStatus: "valid",
    runtimeKind: "uv",
    decoyAlertActive: false,
    droppedHostLinkWarning: false
  }
}

export const McpbV04SignedBundleAndUvInstaller: Story = {
  args: {
    viewMode: "mcpb-installer",
    autoStreamJson: false,
    initialIncident: "healthy",
    signatureStatus: "valid",
    runtimeKind: "uv",
    decoyAlertActive: false,
    droppedHostLinkWarning: false
  }
}

export const McpToolCallGateDuplicateKeyDecoyAlert: Story = {
  args: {
    viewMode: "mcpb-installer",
    autoStreamJson: false,
    initialIncident: "healthy",
    signatureStatus: "unsigned_blocked",
    runtimeKind: "node",
    decoyAlertActive: true,
    droppedHostLinkWarning: true
  }
}
