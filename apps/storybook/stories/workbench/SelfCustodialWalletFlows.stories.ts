import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import { makeWorkbenchStoryTarget } from "../../src/workbench/workbenchStyles.ts"
import {
  ComposerWalletRailFlow,
  MeshWorkspaceOptInWalletFlow,
  SelfCustodialWalletFlow
} from "../../src/workbench/WalletWorkbenchFlow.ts"

interface WalletFlowStoryArgs {
  readonly startInitialized: boolean
  readonly initialTab: "overview" | "receive" | "send" | "history" | "policy"
  readonly withAgentApproval: boolean
  readonly simulateFeeSpike: boolean
}

const meta: Meta<WalletFlowStoryArgs> = {
  title: "Workbench/SelfCustodialWalletFlows",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Interactive self-custodial Bitcoin, Lightning, and Spark wallet flows built from `@openagentsinc/ui/wallet`. Covers 12/24-word custody setup, deposit claims, QR receive, fee-spike-guarded sends, rolling 24h agent spend policy, `wallet_send` approval gates, composer rail badge, and opt-in `MeshWorkspaceView` `walletSlot`."
      }
    }
  },
  argTypes: {
    startInitialized: { control: "boolean" },
    initialTab: {
      control: "select",
      options: ["overview", "receive", "send", "history", "policy"]
    },
    withAgentApproval: { control: "boolean" },
    simulateFeeSpike: { control: "boolean" }
  },
  args: {
    startInitialized: true,
    initialTab: "overview",
    withAgentApproval: false,
    simulateFeeSpike: false
  },
  render: () =>
    makeWorkbenchStoryTarget(SelfCustodialWalletFlow, (args) => ({
      startInitialized: Boolean(args.startInitialized ?? true),
      initialTab: (args.initialTab as WalletFlowStoryArgs["initialTab"]) ?? "overview",
      withAgentApproval: Boolean(args.withAgentApproval ?? false),
      simulateFeeSpike: Boolean(args.simulateFeeSpike ?? false)
    }))
}

export default meta
type Story = StoryObj<WalletFlowStoryArgs>

export const InteractiveWalletLifecycle: Story = {}

export const OnboardingSeedCustody: Story = {
  args: {
    startInitialized: false,
    initialTab: "overview"
  }
}

export const AgentSpendApprovalGate: Story = {
  args: {
    startInitialized: true,
    initialTab: "overview",
    withAgentApproval: true
  }
}

export const SendWithFeeSpikeGuard: Story = {
  args: {
    startInitialized: true,
    initialTab: "send",
    simulateFeeSpike: true
  }
}

export const MeshWorkspaceOptInWalletSlot: Story = {
  render: () =>
    makeWorkbenchStoryTarget(MeshWorkspaceOptInWalletFlow, () => ({
      initialTab: "wallet"
    }))
}

export const ComposerUnderRailBadgeAndDrawer: Story = {
  render: () =>
    makeWorkbenchStoryTarget(ComposerWalletRailFlow, () => ({
      initialOpen: true
    }))
}
