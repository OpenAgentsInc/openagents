import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import type { WalletModalTabId } from "../../../psionic-code/src/tui/modals/walletModal.ts"
import { makeTuiStoryTarget } from "../../src/tui/TuiSceneStage.ts"
import { baseTuiArgTypes, tuiRowsArgType } from "../../src/tui/storyHelpers.ts"

type WalletModalStoryArgs = {
  theme: string
  cols: number
  rows: number
  tab: WalletModalTabId
  initialized: boolean
  withQuote: boolean
  withDeposit: boolean
}

const WALLET_TAB_OPTIONS: ReadonlyArray<WalletModalTabId> = [
  "overview",
  "receive",
  "send",
  "history",
  "policy"
]

const meta: Meta<WalletModalStoryArgs> = {
  title: "Terminal/Modals/WalletModal",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  argTypes: {
    ...baseTuiArgTypes({ min: 76, max: 140, step: 4 }),
    rows: tuiRowsArgType(20, 44, 2),
    tab: {
      control: { type: "select" },
      options: [...WALLET_TAB_OPTIONS],
      description: "Active /wallet tab (Overview, Receive, Send / Withdraw, History, Agent Policy)"
    },
    initialized: {
      control: { type: "boolean" },
      description: "Whether a local Spark seed is initialized in Keychain"
    },
    withQuote: {
      control: { type: "boolean" },
      description: "Pre-populate an active on-chain send quote with fast/medium/slow fee tiers"
    },
    withDeposit: {
      control: { type: "boolean" },
      description: "Show an unclaimed on-chain BTC deposit notice ready for [d] claim"
    }
  },
  args: {
    theme: "darklit",
    cols: 108,
    rows: 28,
    tab: "overview",
    initialized: true,
    withQuote: false,
    withDeposit: true
  },
  render: () =>
    makeTuiStoryTarget("tui-wallet-modal", {
      title: "Psionic Code — /wallet Bitcoin / Lightning / Spark Modal",
      interactive: true
    })
}

export default meta
type Story = StoryObj<WalletModalStoryArgs>

export const Overview: Story = {
  args: {
    tab: "overview",
    initialized: true,
    withQuote: false,
    withDeposit: true
  },
  render: () =>
    makeTuiStoryTarget("tui-wallet-modal", {
      title: "/wallet — Overview, Balance, Custody & Deposit Claim",
      interactive: true
    })
}

export const UninitializedSetup: Story = {
  args: {
    tab: "overview",
    initialized: false,
    withQuote: false,
    withDeposit: false
  },
  render: () =>
    makeTuiStoryTarget("tui-wallet-modal", {
      title: "/wallet — Uninitialized Setup ([c] Create / [i] Import Seed)",
      interactive: true
    })
}

export const ReceiveInvoice: Story = {
  args: {
    tab: "receive",
    initialized: true,
    withQuote: false,
    withDeposit: false,
    rows: 44
  },
  render: () =>
    makeTuiStoryTarget("tui-wallet-modal", {
      title: "/wallet — Receive BOLT11, On-Chain BTC & Spark Address + QR",
      interactive: true
    })
}

export const SendQuoteReview: Story = {
  args: {
    tab: "send",
    initialized: true,
    withQuote: true,
    withDeposit: false
  },
  render: () =>
    makeTuiStoryTarget("tui-wallet-modal", {
      title: "/wallet — Send & Withdraw Fee Quote Review",
      interactive: true
    })
}

export const PaymentHistory: Story = {
  args: {
    tab: "history",
    initialized: true,
    withQuote: false,
    withDeposit: false
  },
  render: () =>
    makeTuiStoryTarget("tui-wallet-modal", {
      title: "/wallet — Recent Lightning, Spark & On-Chain History",
      interactive: true
    })
}

export const AgentSpendPolicy: Story = {
  args: {
    tab: "policy",
    initialized: true,
    withQuote: false,
    withDeposit: false
  },
  render: () =>
    makeTuiStoryTarget("tui-wallet-modal", {
      title: "/wallet — Agent Spend Policy & Interactive Caps",
      interactive: true
    })
}
