/**
 * Interactive `/wallet` Bitcoin / Lightning / Spark TUI modal for Psionic Code.
 *
 * Opened either by clicking the `₿ <amount> sats` balance badge under the
 * composer rail or by running `/wallet`.
 *
 * Tabs:
 * - Overview: balance, addresses, custody backend, create/import wallet, backup seed, claim deposits
 * - Receive: generate BOLT11 Lightning invoice, On-chain BTC deposit address, or Spark address + copy
 * - Send: pay BOLT11, Lightning address, LNURL, Spark address, or withdraw on-chain with fee quote
 * - History: recent sends & receives
 * - Policy: agent programmatic spend caps (`enabled`, `autoApproveMaxSats`, `perTxMaxSats`, `dailyMaxSats`)
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import {
  classifyWalletDestination,
  DEFAULT_WALLET_SPEND_POLICY,
  formatDestinationKindLabel,
  formatSatsAsBtc,
  formatSatsNumber,
  truncateMiddle,
  type OnchainConfirmationSpeed,
  type WalletPaymentItem,
  type WalletSendQuote,
  type WalletReceiveMethod,
  type WalletReceiveResult,
  type WalletSendResult,
  type WalletSpendPolicy,
  type WalletUnclaimedDeposit
} from "@openagentsinc/wallet"
import { renderTerminalQrLines } from "./walletQr.ts"

function formatWalletRailBadge(sats: number): string {
  return `₿ ${formatSatsNumber(sats)} sats`
}
import type {
  PsionicWalletRuntime,
  WalletRuntimeServiceShape,
  WalletRuntimeSnapshot
} from "../../wallet/walletRuntime.ts"

export type { PsionicWalletRuntime, WalletRuntimeServiceShape, WalletRuntimeSnapshot }
import { PSIONIC_GLYPHS } from "../layout.ts"
import {
  cycleModalTab,
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalTabSpec
} from "../modalPrimitives.ts"
import type { PsionicThemeTokens } from "../theme.ts"

export type WalletModalTabId = "overview" | "receive" | "send" | "history" | "policy"

export type WalletActiveInputField =
  | "none"
  | "import_mnemonic"
  | "receive_amount"
  | "receive_memo"
  | "send_destination"
  | "send_amount"
  | "send_memo"

export type WalletHistoryFilter = "all" | "receive" | "send" | "pending"

export type WalletPendingOverwrite =
  | { readonly kind: "create" }
  | { readonly kind: "import"; readonly mnemonic: string }

export interface WalletModalState {
  readonly activeTab: WalletModalTabId
  readonly snapshot: WalletRuntimeSnapshot
  readonly payments: ReadonlyArray<WalletPaymentItem>
  readonly unclaimedDeposits: ReadonlyArray<WalletUnclaimedDeposit>
  readonly historyIndex: number
  readonly historyFilter: WalletHistoryFilter
  readonly activeInput: WalletActiveInputField
  // Overview
  readonly importMnemonicDraft: string
  readonly revealedMnemonic?: string | undefined
  readonly pendingOverwrite?: WalletPendingOverwrite | undefined
  // Receive
  readonly receiveMethod: WalletReceiveMethod
  readonly receiveAmountDraft: string
  readonly receiveMemoDraft: string
  readonly showReceiveQr: boolean
  readonly lastReceive?: WalletReceiveResult | undefined
  // Send / Withdraw
  readonly sendDestinationDraft: string
  readonly sendAmountDraft: string
  readonly sendMemoDraft: string
  readonly confirmationSpeed: OnchainConfirmationSpeed
  readonly pendingQuote?: WalletSendQuote | undefined
  readonly lastSend?: WalletSendResult | undefined
  // Feedback
  readonly busyMessage?: string | undefined
  readonly statusMessage?: string | undefined
  readonly errorMessage?: string | undefined
}

export type WalletModalAction =
  | { readonly type: "close" }
  | { readonly type: "refresh" }
  | { readonly type: "init_create"; readonly force?: boolean | undefined }
  | { readonly type: "init_import"; readonly mnemonic: string; readonly force?: boolean | undefined }
  | { readonly type: "reveal_mnemonic" }
  | { readonly type: "claim_deposits" }
  | {
      readonly type: "receive"
      readonly method: WalletReceiveMethod
      readonly amountSats?: number | undefined
      readonly description?: string | undefined
    }
  | { readonly type: "copy"; readonly text: string; readonly label: string }
  | {
      readonly type: "prepare_send"
      readonly destination: string
      readonly amountSats?: number | undefined
      readonly confirmationSpeed?: OnchainConfirmationSpeed | undefined
    }
  | {
      readonly type: "execute_send"
      readonly destination: string
      readonly amountSats?: number | undefined
      readonly memo?: string | undefined
      readonly confirmationSpeed?: OnchainConfirmationSpeed | undefined
      readonly maxApprovedTotalSats?: number | undefined
      readonly maxApprovedFeeSats?: number | undefined
    }
  | { readonly type: "load_history" }
  | { readonly type: "update_policy"; readonly patch: Partial<WalletSpendPolicy> }

export interface WalletModalKeyReduction {
  readonly state: WalletModalState
  readonly result: ModalKeyResult<void>
  readonly action?: WalletModalAction | undefined
}

const WALLET_TABS: ReadonlyArray<ModalTabSpec<WalletModalTabId>> = [
  { id: "overview", label: "Overview" },
  { id: "receive", label: "Receive" },
  { id: "send", label: "Send / Withdraw" },
  { id: "history", label: "History" },
  { id: "policy", label: "Agent Policy" }
]

const AUTO_APPROVE_TIERS = [0, 500, 1_000, 5_000, 10_000, 25_000, 50_000] as const
const PER_TX_TIERS = [5_000, 10_000, 25_000, 50_000, 100_000, 250_000, 1_000_000] as const
const DAILY_TIERS = [25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000, 5_000_000] as const

function cycleTier(current: number, tiers: ReadonlyArray<number>): number {
  const next = tiers.find((t) => t > current)
  return next !== undefined ? next : tiers[0]!
}

function parseOptionalPositiveSats(raw: string): number | undefined {
  const cleaned = raw.replace(/[,\s_]/g, "")
  if (!cleaned) return undefined
  const parsed = Number(cleaned)
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined
  return Math.floor(parsed)
}

const CONFIRMATION_SPEED_ORDER: readonly OnchainConfirmationSpeed[] = ["medium", "fast", "slow"]

export function cycleConfirmationSpeed(
  current: OnchainConfirmationSpeed
): OnchainConfirmationSpeed {
  const idx = CONFIRMATION_SPEED_ORDER.indexOf(current)
  return CONFIRMATION_SPEED_ORDER[(idx + 1) % CONFIRMATION_SPEED_ORDER.length]!
}

export function createInitialWalletModalSnapshot(): WalletRuntimeSnapshot {
  const policy: WalletSpendPolicy = { ...DEFAULT_WALLET_SPEND_POLICY }
  return {
    initialized: false,
    connected: false,
    network: "mainnet",
    balanceSats: 0,
    sparkAddress: null,
    npub: null,
    pubkeyHex: null,
    storageBackend: null,
    lastSyncedAtMs: null,
    storageDir: "",
    loading: true,
    policy,
    spentLast24hSats: 0,
    remainingDailySats: policy.dailySpendLimitSats
  }
}

const HISTORY_FILTER_ORDER: readonly WalletHistoryFilter[] = ["all", "receive", "send", "pending"]

export function cycleHistoryFilter(current: WalletHistoryFilter): WalletHistoryFilter {
  const idx = HISTORY_FILTER_ORDER.indexOf(current)
  return HISTORY_FILTER_ORDER[(idx + 1) % HISTORY_FILTER_ORDER.length]!
}

export function filterWalletPayments(
  payments: ReadonlyArray<WalletPaymentItem>,
  filter: WalletHistoryFilter
): ReadonlyArray<WalletPaymentItem> {
  if (filter === "all") return payments
  if (filter === "receive") return payments.filter((p) => p.direction === "receive")
  if (filter === "send") return payments.filter((p) => p.direction === "send")
  return payments.filter((p) => p.status === "pending")
}

export function createWalletModalState(
  snapshot: WalletRuntimeSnapshot,
  initialTab: WalletModalTabId = "overview"
): WalletModalState {
  return {
    activeTab: initialTab,
    snapshot,
    payments: [],
    unclaimedDeposits: [],
    historyIndex: 0,
    historyFilter: "all",
    activeInput: "none",
    importMnemonicDraft: "",
    receiveMethod: "lightning",
    receiveAmountDraft: "",
    receiveMemoDraft: "",
    showReceiveQr: true,
    sendDestinationDraft: "",
    sendAmountDraft: "",
    sendMemoDraft: "",
    confirmationSpeed: "medium"
  }
}

export interface WalletModalDescriptorOptions {
  readonly initialState: WalletModalState
  readonly onChange: () => void
  readonly onAction: (
    action: WalletModalAction,
    updateState: (updater: (prev: WalletModalState) => WalletModalState) => void
  ) => void
  readonly onClose?: (() => void) | undefined
}

export type WalletModalDescriptor = ModalOverlayDescriptor<WalletModalState, void> & {
  readonly handlePaste: (text: string) => ModalKeyResult<void>
}

export function createWalletModalDescriptor(options: WalletModalDescriptorOptions): {
  readonly descriptor: WalletModalDescriptor
  readonly updateState: (updater: (prev: WalletModalState) => WalletModalState) => void
} {
  let current = options.initialState
  const updateState = (updater: (prev: WalletModalState) => WalletModalState): void => {
    current = updater(current)
    options.onChange()
  }

  const descriptor: WalletModalDescriptor = {
    id: "wallet-modal",
    kind: "wallet-modal",
    title: "Bitcoin Wallet (Spark)",
    priority: "modal",
    dismissible: true,
    getState: () => current,
    handleKey: (key: ModalKeyInput): ModalKeyResult<void> => {
      const reduced = reduceWalletModalKey(current, key)
      current = reduced.state
      if (reduced.action && reduced.action.type !== "close") {
        options.onAction(reduced.action, updateState)
      }
      return reduced.result
    },
    handlePaste: (text: string): ModalKeyResult<void> => {
      const reduced = reduceWalletModalPaste(current, text)
      current = reduced.state
      if (reduced.action && reduced.action.type !== "close") {
        options.onAction(reduced.action, updateState)
      }
      return reduced.result
    },
    onClose: () => {
      options.onClose?.()
    }
  }

  return { descriptor, updateState }
}

const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g

export function sanitizePastedWalletInput(
  rawText: string,
  field: Exclude<WalletActiveInputField, "none">
): string {
  const withoutAnsi = rawText.replace(ANSI_ESCAPE_RE, "")
  if (field === "receive_amount" || field === "send_amount") {
    return withoutAnsi.replace(/[^0-9]/g, "")
  }
  if (field === "send_destination") {
    return withoutAnsi.replace(/[\s\r\n\t]+/g, "").replace(/[\x00-\x1f\x7f]/g, "")
  }
  const normalized = withoutAnsi
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\x00-\x1f\x7f]/g, "")
  if (field === "import_mnemonic") {
    return normalized.replace(/\s+/g, " ")
  }
  return normalized
}

export function reduceWalletModalPaste(
  state: WalletModalState,
  rawText: string
): WalletModalKeyReduction {
  if (state.activeInput === "none") {
    return { state, result: { handled: false } }
  }
  const field = state.activeInput
  const sanitized = sanitizePastedWalletInput(rawText, field)
  if (!sanitized) {
    return { state, result: { handled: true, redraw: false } }
  }
  if (field === "import_mnemonic") {
    const joined =
      state.importMnemonicDraft.length > 0 &&
      !state.importMnemonicDraft.endsWith(" ") &&
      !sanitized.startsWith(" ")
        ? `${state.importMnemonicDraft}${sanitized}`
        : `${state.importMnemonicDraft}${state.importMnemonicDraft.length === 0 ? sanitized.trimStart() : sanitized}`
    return {
      state: { ...state, importMnemonicDraft: joined, errorMessage: undefined },
      result: { handled: true, redraw: true }
    }
  }
  if (field === "receive_amount") {
    return {
      state: { ...state, receiveAmountDraft: `${state.receiveAmountDraft}${sanitized}`, errorMessage: undefined },
      result: { handled: true, redraw: true }
    }
  }
  if (field === "receive_memo") {
    return {
      state: { ...state, receiveMemoDraft: `${state.receiveMemoDraft}${sanitized}`, errorMessage: undefined },
      result: { handled: true, redraw: true }
    }
  }
  if (field === "send_destination") {
    return {
      state: {
        ...state,
        sendDestinationDraft: `${state.sendDestinationDraft}${sanitized}`,
        pendingQuote: undefined,
        errorMessage: undefined
      },
      result: { handled: true, redraw: true }
    }
  }
  if (field === "send_amount") {
    return {
      state: {
        ...state,
        sendAmountDraft: `${state.sendAmountDraft}${sanitized}`,
        pendingQuote: undefined,
        errorMessage: undefined
      },
      result: { handled: true, redraw: true }
    }
  }
  return {
    state: { ...state, sendMemoDraft: `${state.sendMemoDraft}${sanitized}`, errorMessage: undefined },
    result: { handled: true, redraw: true }
  }
}

function appendInputChar(
  current: string,
  key: ModalKeyInput,
  field: Exclude<WalletActiveInputField, "none">
): string {
  const numericOnly = field === "receive_amount" || field === "send_amount"
  const name = key.name ?? ""
  if (name === "backspace") {
    return current.slice(0, -1)
  }
  if (name === "space") {
    return numericOnly ? current : `${current} `
  }
  const ch = key.sequence ?? (name.length === 1 ? name : "")
  if (!ch || key.ctrl || key.meta) return current
  if (ch.length === 1 && (ch === "\r" || ch === "\n" || ch === "\t")) return current
  const sanitized = sanitizePastedWalletInput(ch, field)
  return sanitized ? `${current}${sanitized}` : current
}

export function reduceWalletModalKey(
  state: WalletModalState,
  key: ModalKeyInput
): WalletModalKeyReduction {
  const name = (key.name ?? "").toLowerCase()

  // Active text input capture mode
  if (state.activeInput !== "none") {
    if (name === "escape") {
      return {
        state: { ...state, activeInput: "none", errorMessage: undefined },
        result: { handled: true, redraw: true }
      }
    }
    if (name === "return" || name === "enter") {
      if (state.activeInput === "import_mnemonic") {
        const mnemonic = state.importMnemonicDraft.trim()
        if (!mnemonic) {
          return {
            state: { ...state, activeInput: "none", errorMessage: "Mnemonic cannot be empty." },
            result: { handled: true, redraw: true }
          }
        }
        return {
          state: { ...state, activeInput: "none", busyMessage: "Importing wallet...", errorMessage: undefined },
          result: { handled: true, redraw: true },
          action: { type: "init_import", mnemonic }
        }
      }
      return {
        state: { ...state, activeInput: "none" },
        result: { handled: true, redraw: true }
      }
    }

    const field = state.activeInput
    if (field === "import_mnemonic") {
      return {
        state: { ...state, importMnemonicDraft: appendInputChar(state.importMnemonicDraft, key, field) },
        result: { handled: true, redraw: true }
      }
    }
    if (field === "receive_amount") {
      return {
        state: { ...state, receiveAmountDraft: appendInputChar(state.receiveAmountDraft, key, field) },
        result: { handled: true, redraw: true }
      }
    }
    if (field === "receive_memo") {
      return {
        state: { ...state, receiveMemoDraft: appendInputChar(state.receiveMemoDraft, key, field) },
        result: { handled: true, redraw: true }
      }
    }
    if (field === "send_destination") {
      return {
        state: {
          ...state,
          sendDestinationDraft: appendInputChar(state.sendDestinationDraft, key, field),
          pendingQuote: undefined
        },
        result: { handled: true, redraw: true }
      }
    }
    if (field === "send_amount") {
      return {
        state: {
          ...state,
          sendAmountDraft: appendInputChar(state.sendAmountDraft, key, field),
          pendingQuote: undefined
        },
        result: { handled: true, redraw: true }
      }
    }
    if (field === "send_memo") {
      return {
        state: { ...state, sendMemoDraft: appendInputChar(state.sendMemoDraft, key, field) },
        result: { handled: true, redraw: true }
      }
    }
  }

  // Escape closes pending overwrite or quote first, otherwise closes modal
  if (name === "escape" || (key.ctrl && name === "c")) {
    if (state.pendingOverwrite) {
      return {
        state: { ...state, pendingOverwrite: undefined, statusMessage: "Overwrite cancelled." },
        result: { handled: true, redraw: true }
      }
    }
    if (state.pendingQuote) {
      return {
        state: { ...state, pendingQuote: undefined, statusMessage: "Payment cancelled." },
        result: { handled: true, redraw: true }
      }
    }
    return { state, result: { handled: true, close: true }, action: { type: "close" } }
  }

  // Tab switching
  if (name === "tab" || name === "right" || name === "left") {
    const dir = name === "left" || (name === "tab" && key.shift) ? -1 : 1
    const nextTab = cycleModalTab(WALLET_TABS, state.activeTab, dir)
    return {
      state: {
        ...state,
        activeTab: nextTab,
        pendingQuote: undefined,
        errorMessage: undefined
      },
      result: { handled: true, redraw: true },
      action: nextTab === "history" ? { type: "load_history" } : undefined
    }
  }

  // Refresh balance from any tab
  if (name === "r") {
    return {
      state: { ...state, busyMessage: "Refreshing balance...", errorMessage: undefined },
      result: { handled: true, redraw: true },
      action: { type: "refresh" }
    }
  }

  // Overview tab actions
  if (state.activeTab === "overview") {
    if (state.pendingOverwrite && name === "f") {
      const pending = state.pendingOverwrite
      if (pending.kind === "create") {
        return {
          state: {
            ...state,
            pendingOverwrite: undefined,
            busyMessage: "Replacing Spark wallet...",
            errorMessage: undefined
          },
          result: { handled: true, redraw: true },
          action: { type: "init_create", force: true }
        }
      }
      return {
        state: {
          ...state,
          pendingOverwrite: undefined,
          busyMessage: "Replacing wallet with imported mnemonic...",
          errorMessage: undefined
        },
        result: { handled: true, redraw: true },
        action: { type: "init_import", mnemonic: pending.mnemonic, force: true }
      }
    }
    if (!state.snapshot.initialized) {
      if (name === "c") {
        return {
          state: { ...state, busyMessage: "Creating Spark wallet...", errorMessage: undefined },
          result: { handled: true, redraw: true },
          action: { type: "init_create" }
        }
      }
      if (name === "i") {
        return {
          state: { ...state, activeInput: "import_mnemonic", importMnemonicDraft: "", errorMessage: undefined },
          result: { handled: true, redraw: true }
        }
      }
    } else {
      if (name === "d") {
        return {
          state: { ...state, busyMessage: "Checking unclaimed on-chain deposits...", errorMessage: undefined },
          result: { handled: true, redraw: true },
          action: { type: "claim_deposits" }
        }
      }
      if (name === "b") {
        if (state.revealedMnemonic) {
          return {
            state: { ...state, revealedMnemonic: undefined, statusMessage: "Seed phrase hidden." },
            result: { handled: true, redraw: true }
          }
        }
        return {
          state: { ...state, errorMessage: undefined },
          result: { handled: true, redraw: true },
          action: { type: "reveal_mnemonic" }
        }
      }
      if (name === "y" && state.snapshot.sparkAddress) {
        return {
          state: { ...state, statusMessage: "Copied Spark address." },
          result: { handled: true, redraw: true },
          action: { type: "copy", text: state.snapshot.sparkAddress, label: "Spark address" }
        }
      }
      if (name === "n" && state.snapshot.npub) {
        return {
          state: { ...state, statusMessage: "Copied identity npub." },
          result: { handled: true, redraw: true },
          action: { type: "copy", text: state.snapshot.npub, label: "npub" }
        }
      }
    }
    return { state, result: { handled: true, redraw: true } }
  }

  // Receive tab actions
  if (state.activeTab === "receive") {
    if (name === "1") {
      return { state: { ...state, receiveMethod: "lightning", lastReceive: undefined }, result: { handled: true, redraw: true } }
    }
    if (name === "2") {
      return { state: { ...state, receiveMethod: "onchain", lastReceive: undefined }, result: { handled: true, redraw: true } }
    }
    if (name === "3") {
      return { state: { ...state, receiveMethod: "spark", lastReceive: undefined }, result: { handled: true, redraw: true } }
    }
    if (name === "a") {
      return { state: { ...state, activeInput: "receive_amount" }, result: { handled: true, redraw: true } }
    }
    if (name === "m") {
      return { state: { ...state, activeInput: "receive_memo" }, result: { handled: true, redraw: true } }
    }
    if (name === "q") {
      return {
        state: {
          ...state,
          showReceiveQr: !state.showReceiveQr,
          statusMessage: !state.showReceiveQr ? "QR code shown." : "QR code hidden."
        },
        result: { handled: true, redraw: true }
      }
    }
    if (name === "y" && state.lastReceive) {
      return {
        state: { ...state, statusMessage: "Copied payment request to clipboard." },
        result: { handled: true, redraw: true },
        action: { type: "copy", text: state.lastReceive.paymentRequest, label: state.lastReceive.method }
      }
    }
    if (name === "return" || name === "enter" || name === "g") {
      const amountSats = parseOptionalPositiveSats(state.receiveAmountDraft)
      const description = state.receiveMemoDraft.trim() || undefined
      return {
        state: { ...state, busyMessage: `Generating ${state.receiveMethod} request...`, errorMessage: undefined },
        result: { handled: true, redraw: true },
        action: {
          type: "receive",
          method: state.receiveMethod,
          amountSats,
          description
        }
      }
    }
    return { state, result: { handled: true, redraw: true } }
  }

  // Send / Withdraw tab actions
  if (state.activeTab === "send") {
    if (name === "t") {
      return { state: { ...state, activeInput: "send_destination", pendingQuote: undefined }, result: { handled: true, redraw: true } }
    }
    if (name === "a") {
      return { state: { ...state, activeInput: "send_amount", pendingQuote: undefined }, result: { handled: true, redraw: true } }
    }
    if (name === "m") {
      return { state: { ...state, activeInput: "send_memo" }, result: { handled: true, redraw: true } }
    }
    if (name === "s") {
      const nextSpeed = cycleConfirmationSpeed(state.confirmationSpeed)
      return {
        state: {
          ...state,
          confirmationSpeed: nextSpeed,
          pendingQuote: undefined,
          statusMessage: `On-chain confirmation speed: ${nextSpeed}.`
        },
        result: { handled: true, redraw: true }
      }
    }
    if (name === "x") {
      return {
        state: {
          ...state,
          sendDestinationDraft: "",
          sendAmountDraft: "",
          sendMemoDraft: "",
          pendingQuote: undefined,
          errorMessage: undefined
        },
        result: { handled: true, redraw: true }
      }
    }
    if (name === "return" || name === "enter") {
      const destination = state.sendDestinationDraft.trim()
      if (!destination) {
        return {
          state: { ...state, errorMessage: "Press [t] to enter a BOLT11 invoice, Lightning address, Spark address, or BTC address." },
          result: { handled: true, redraw: true }
        }
      }
      const amountSats = parseOptionalPositiveSats(state.sendAmountDraft)
      if (!state.pendingQuote) {
        return {
          state: { ...state, busyMessage: "Quoting payment fees...", errorMessage: undefined },
          result: { handled: true, redraw: true },
          action: {
            type: "prepare_send",
            destination,
            amountSats,
            confirmationSpeed: state.confirmationSpeed
          }
        }
      }
      return {
        state: { ...state, busyMessage: "Broadcasting payment...", errorMessage: undefined },
        result: { handled: true, redraw: true },
        action: {
          type: "execute_send",
          destination,
          amountSats: amountSats ?? state.pendingQuote.amountSats,
          memo: state.sendMemoDraft.trim() || undefined,
          confirmationSpeed: state.confirmationSpeed,
          maxApprovedTotalSats: state.pendingQuote.totalSats,
          maxApprovedFeeSats: state.pendingQuote.feeSats
        }
      }
    }
    return { state, result: { handled: true, redraw: true } }
  }

  // History tab navigation
  if (state.activeTab === "history") {
    const filtered = filterWalletPayments(state.payments, state.historyFilter)
    if (name === "f") {
      const nextFilter = cycleHistoryFilter(state.historyFilter)
      return {
        state: { ...state, historyFilter: nextFilter, historyIndex: 0 },
        result: { handled: true, redraw: true }
      }
    }
    if (name === "down" || name === "j") {
      const maxIdx = Math.max(0, filtered.length - 1)
      return { state: { ...state, historyIndex: Math.min(maxIdx, state.historyIndex + 1) }, result: { handled: true, redraw: true } }
    }
    if (name === "up" || name === "k") {
      return { state: { ...state, historyIndex: Math.max(0, state.historyIndex - 1) }, result: { handled: true, redraw: true } }
    }
    if (name === "y") {
      const selected = filtered[state.historyIndex]
      if (selected) {
        const ref = selected.txId ?? selected.id
        return {
          state: { ...state, statusMessage: `Copied ${selected.txId ? "txId" : "paymentId"}.` },
          result: { handled: true, redraw: true },
          action: { type: "copy", text: ref, label: selected.txId ? "txId" : "paymentId" }
        }
      }
    }
    return { state, result: { handled: true, redraw: true } }
  }

  // Agent spend policy tab
  if (state.activeTab === "policy") {
    const policy = state.snapshot.policy
    if (name === "e" || name === "space") {
      const next = !policy.allowOnchainWithdraw
      return {
        state: { ...state, statusMessage: next ? "Agent on-chain withdrawals enabled." : "Agent on-chain withdrawals disabled." },
        result: { handled: true, redraw: true },
        action: { type: "update_policy", patch: { allowOnchainWithdraw: next } }
      }
    }
    if (name === "1") {
      const next = cycleTier(policy.autoApproveMaxSats, AUTO_APPROVE_TIERS)
      return {
        state: { ...state, statusMessage: `Auto-approve cap set to ${formatWalletRailBadge(next)}.` },
        result: { handled: true, redraw: true },
        action: { type: "update_policy", patch: { autoApproveMaxSats: next } }
      }
    }
    if (name === "2") {
      const next = cycleTier(policy.maxSingleSendSats, PER_TX_TIERS)
      return {
        state: { ...state, statusMessage: `Per-transaction cap set to ${formatWalletRailBadge(next)}.` },
        result: { handled: true, redraw: true },
        action: { type: "update_policy", patch: { maxSingleSendSats: next } }
      }
    }
    if (name === "3") {
      const next = cycleTier(policy.dailySpendLimitSats, DAILY_TIERS)
      return {
        state: { ...state, statusMessage: `Daily spend cap set to ${formatWalletRailBadge(next)}.` },
        result: { handled: true, redraw: true },
        action: { type: "update_policy", patch: { dailySpendLimitSats: next } }
      }
    }
    return { state, result: { handled: true, redraw: true } }
  }

  return { state, result: { handled: true, redraw: true } }
}

function getFooterHints(state: WalletModalState): ReadonlyArray<ModalActionHint> {
  if (state.activeInput !== "none") {
    return [
      { key: "Enter", label: "save input" },
      { key: "Esc", label: "cancel" }
    ]
  }
  const base: Array<ModalActionHint> = [{ key: "Tab", label: "switch tab" }]
  if (state.activeTab === "overview") {
    if (state.pendingOverwrite) {
      base.push({ key: "f", label: "confirm overwrite" }, { key: "Esc", label: "cancel" })
    } else if (!state.snapshot.initialized) {
      base.push({ key: "c", label: "create wallet" }, { key: "i", label: "import seed" })
    } else {
      base.push(
        { key: "r", label: "refresh" },
        { key: "d", label: "claim deposits" },
        { key: "y/n", label: "copy addr/npub" },
        { key: "b", label: state.revealedMnemonic ? "hide seed" : "backup seed" }
      )
    }
  } else if (state.activeTab === "receive") {
    base.push(
      { key: "1/2/3", label: "rail" },
      { key: "a", label: "amount" },
      { key: "m", label: "memo" },
      { key: "q", label: state.showReceiveQr ? "hide qr" : "show qr" },
      { key: "Enter", label: "generate" },
      { key: "y", label: "copy" }
    )
  } else if (state.activeTab === "send") {
    base.push(
      { key: "t", label: "destination" },
      { key: "a", label: "amount" },
      { key: "m", label: "memo" },
      { key: "s", label: `speed (${state.confirmationSpeed})` },
      { key: "Enter", label: state.pendingQuote ? "confirm & send" : "quote fee" }
    )
  } else if (state.activeTab === "history") {
    base.push(
      { key: "f", label: `filter (${state.historyFilter})` },
      { key: "↑/↓", label: "scroll" },
      { key: "y", label: "copy id" },
      { key: "r", label: "refresh" }
    )
  } else if (state.activeTab === "policy") {
    base.push(
      { key: "e", label: "toggle" },
      { key: "1", label: "auto-approve" },
      { key: "2", label: "per-tx" },
      { key: "3", label: "daily" }
    )
  }
  base.push({ key: "Esc", label: "close" })
  return base
}

export function renderWalletModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: WalletModalState
): BoxRenderable {
  const root = new BoxRenderable(renderer, {
    id: "psionic-wallet-modal",
    width: "100%",
    flexDirection: "column",
    border: true,
    borderStyle: "rounded",
    borderColor: theme.border.promptActive,
    backgroundColor: theme.dialog.surface,
    paddingLeft: 2,
    paddingRight: 2,
    paddingTop: 1,
    paddingBottom: 1,
    gap: 1
  })

  // Header row
  const custodyLabel = state.snapshot.storageBackend ?? "not initialized"
  const headerText = new TextRenderable(renderer, {
    id: "psionic-wallet-header",
    content: t`${bold(fg(theme.text.primary)("Bitcoin Wallet (Spark)"))}  ${bold(fg(theme.text.accent)(formatWalletRailBadge(state.snapshot.balanceSats)))}  ${fg(theme.text.muted)(`${state.snapshot.network} · ${custodyLabel}`)}`,
    width: "100%"
  })
  root.add(headerText)

  // Tab strip
  const tabParts = WALLET_TABS.map((tab) =>
    tab.id === state.activeTab ? `[${tab.label}]` : ` ${tab.label} `
  ).join("  ")
  root.add(
    new TextRenderable(renderer, {
      id: "psionic-wallet-tabs",
      content: t`${fg(theme.text.accent)(tabParts)}`,
      width: "100%"
    })
  )

  // Body lines
  const body = new BoxRenderable(renderer, {
    id: "psionic-wallet-body",
    width: "100%",
    flexDirection: "column",
    gap: 0
  })

  const addLine = (id: string, text: string, color: string = theme.text.primary) => {
    body.add(
      new TextRenderable(renderer, {
        id,
        content: t`${fg(color)(text)}`,
        width: "100%"
      })
    )
  }

  if (state.activeTab === "overview") {
    if (state.pendingOverwrite) {
      addLine(
        "wallet-overwrite-warn",
        "An existing wallet seed is already stored. Replacing it permanently overwrites custody.",
        theme.feedback.warning
      )
      addLine(
        "wallet-overwrite-confirm",
        "  Press [f] to confirm overwrite, or [Esc] to keep existing wallet.",
        theme.text.accent
      )
    } else if (!state.snapshot.initialized) {
      addLine("wallet-uninit-1", "No local Bitcoin Spark wallet configured yet.", theme.text.secondary)
      addLine("wallet-uninit-2", "Self-custodial BIP39 seed stored in macOS Keychain (or encrypted file fallback).", theme.text.muted)
      addLine("wallet-uninit-3", "")
      addLine("wallet-uninit-4", "  [c] Create new 12-word Spark wallet", theme.text.accent)
      addLine("wallet-uninit-5", "  [i] Import existing 12/24-word BIP39 mnemonic", theme.text.primary)
      if (state.activeInput === "import_mnemonic") {
        addLine("wallet-import-in", `  Mnemonic > ${state.importMnemonicDraft}▌`, theme.text.accent)
      }
    } else {
      addLine(
        "wallet-ov-bal",
        `Balance:           ${formatWalletRailBadge(state.snapshot.balanceSats)}  (${formatSatsAsBtc(state.snapshot.balanceSats)})`,
        theme.text.primary
      )
      addLine("wallet-ov-net", `Network / Custody: ${state.snapshot.network} · ${custodyLabel}`, theme.text.muted)
      if (state.snapshot.sparkAddress) {
        addLine("wallet-ov-spark", `Spark Address [y]: ${state.snapshot.sparkAddress}`, theme.text.secondary)
      }
      if (state.snapshot.npub) {
        addLine("wallet-ov-npub", `Identity npub [n]: ${state.snapshot.npub}`, theme.text.secondary)
      }
      const p = state.snapshot.policy
      addLine(
        "wallet-ov-pol",
        `Agent Policy:      auto ≤ ${formatSatsNumber(p.autoApproveMaxSats)} · tx ≤ ${formatSatsNumber(p.maxSingleSendSats)} · daily ${formatSatsNumber(state.snapshot.spentLast24hSats)}/${formatSatsNumber(p.dailySpendLimitSats)} sats`,
        theme.text.muted
      )
      if (state.unclaimedDeposits.length > 0) {
        const totalUnclaimed = state.unclaimedDeposits.reduce((sum, d) => sum + d.amountSats, 0)
        addLine(
          "wallet-ov-dep-h",
          `Unclaimed Deposits (${state.unclaimedDeposits.length}): +${formatSatsNumber(totalUnclaimed)} sats ready — press [d] to claim`,
          theme.feedback.warning
        )
        state.unclaimedDeposits.slice(0, 3).forEach((dep, idx) => {
          const errNote = dep.claimError ? ` · ${dep.claimError}` : ""
          addLine(
            `wallet-ov-dep-${idx}`,
            `  ${truncateMiddle(`${dep.txid}:${dep.vout}`, 12, 8)}  +${formatSatsNumber(dep.amountSats)} sats${errNote}`,
            dep.claimError ? theme.feedback.error : theme.text.secondary
          )
        })
      }
      if (state.revealedMnemonic) {
        addLine("wallet-ov-seed-warn", "Backup Seed (keep offline & private — press [b] to hide):", theme.feedback.warning)
        const words = state.revealedMnemonic.trim().split(/\s+/)
        for (let row = 0; row < words.length; row += 4) {
          const cols = words
            .slice(row, row + 4)
            .map((w, i) => `${String(row + i + 1).padStart(2, " ")}. ${w.padEnd(11, " ")}`)
            .join(" ")
          addLine(`wallet-ov-seed-${row}`, `  ${cols.trimEnd()}`, theme.text.primary)
        }
      }
    }
  } else if (state.activeTab === "receive") {
    const railLine = [
      state.receiveMethod === "lightning" ? "[1] Lightning (BOLT11) *" : "[1] Lightning (BOLT11)",
      state.receiveMethod === "onchain" ? "[2] On-chain BTC *" : "[2] On-chain BTC",
      state.receiveMethod === "spark" ? "[3] Spark Address *" : "[3] Spark Address"
    ].join("   ")
    addLine("wallet-rec-rail", `Rail:        ${railLine}`, theme.text.primary)
    const amtCursor = state.activeInput === "receive_amount" ? "▌" : ""
    const memoCursor = state.activeInput === "receive_memo" ? "▌" : ""
    addLine(
      "wallet-rec-amt",
      `Amount [a]:  ${state.receiveAmountDraft || "(optional sats)"}${amtCursor}`,
      state.activeInput === "receive_amount" ? theme.text.accent : theme.text.secondary
    )
    addLine(
      "wallet-rec-memo",
      `Memo   [m]:  ${state.receiveMemoDraft || "(optional)"}${memoCursor}`,
      state.activeInput === "receive_memo" ? theme.text.accent : theme.text.secondary
    )
    if (state.lastReceive) {
      addLine("wallet-rec-sp", "")
      addLine(
        "wallet-rec-res-h",
        `Generated ${state.lastReceive.method.toUpperCase()} request · Fee: ${formatSatsNumber(state.lastReceive.feeSats)} sats  ([y] copy · [q] ${state.showReceiveQr ? "hide" : "show"} QR)`,
        theme.feedback.success
      )
      addLine("wallet-rec-res", state.lastReceive.paymentRequest, theme.text.primary)
      if (state.showReceiveQr) {
        const qrLines = renderTerminalQrLines(state.lastReceive.paymentRequest, { quietZone: 1 })
        qrLines.forEach((line, idx) => {
          addLine(`wallet-rec-qr-${idx}`, `  ${line}`, theme.text.primary)
        })
      }
    } else {
      addLine("wallet-rec-hint", "Press [Enter] to generate a real receive invoice or deposit address with QR.", theme.text.muted)
    }
  } else if (state.activeTab === "send") {
    const destCursor = state.activeInput === "send_destination" ? "▌" : ""
    const amtCursor = state.activeInput === "send_amount" ? "▌" : ""
    const memoCursor = state.activeInput === "send_memo" ? "▌" : ""
    const detectedKind = state.sendDestinationDraft.trim()
      ? classifyWalletDestination(state.sendDestinationDraft)
      : undefined
    const kindBadge =
      detectedKind !== undefined ? `  [${formatDestinationKindLabel(detectedKind)}]` : ""
    addLine(
      "wallet-send-dest",
      `Destination [t]: ${state.sendDestinationDraft || "(BOLT11 invoice, user@domain, Spark addr, or bc1... BTC addr)"}${destCursor}${kindBadge}`,
      state.activeInput === "send_destination" ? theme.text.accent : theme.text.primary
    )
    addLine(
      "wallet-send-amt",
      `Amount      [a]: ${state.sendAmountDraft || "(sats — required for on-chain/Spark/zero-amt)"}${amtCursor}`,
      state.activeInput === "send_amount" ? theme.text.accent : theme.text.secondary
    )
    addLine(
      "wallet-send-memo",
      `Memo        [m]: ${state.sendMemoDraft || "(optional)"}${memoCursor}`,
      state.activeInput === "send_memo" ? theme.text.accent : theme.text.secondary
    )
    addLine(
      "wallet-send-speed",
      `Speed       [s]: ${state.confirmationSpeed} (on-chain: medium → fast → slow)`,
      theme.text.secondary
    )
    if (state.pendingQuote) {
      addLine("wallet-send-q-sp", "")
      addLine(
        "wallet-send-q",
        `Quote Ready (${formatDestinationKindLabel(state.pendingQuote.destinationKind)}): Send ${formatWalletRailBadge(state.pendingQuote.amountSats)} + fee ${formatWalletRailBadge(state.pendingQuote.feeSats)} = total ${formatWalletRailBadge(state.pendingQuote.totalSats)}`,
        theme.feedback.warning
      )
      if (state.pendingQuote.onchainFeeQuote) {
        const fq = state.pendingQuote.onchainFeeQuote
        addLine(
          "wallet-send-q-tiers",
          `On-chain fee tiers (${state.confirmationSpeed}): fast ${formatSatsNumber(fq.fastSats)} · medium ${formatSatsNumber(fq.mediumSats)} · slow ${formatSatsNumber(fq.slowSats)} sats`,
          theme.text.secondary
        )
      }
      addLine("wallet-send-q2", "Press [Enter] to confirm & broadcast (quote-pinned), or [Esc] to cancel.", theme.text.accent)
    } else if (state.lastSend) {
      addLine("wallet-send-ok-sp", "")
      addLine(
        "wallet-send-ok",
        `Sent ${formatWalletRailBadge(state.lastSend.amountSats)} (fee ${state.lastSend.feeSats} sats · ${state.lastSend.status})`,
        theme.feedback.success
      )
    } else {
      addLine("wallet-send-hint", "Supports Lightning invoices, Lightning addresses, Spark, & on-chain BTC withdrawals.", theme.text.muted)
    }
  } else if (state.activeTab === "history") {
    const filtered = filterWalletPayments(state.payments, state.historyFilter)
    const filterTabs = HISTORY_FILTER_ORDER.map((f) =>
      f === state.historyFilter ? `[${f}]` : f
    ).join("  ")
    addLine(
      "wallet-hist-filter",
      `Filter [f]: ${filterTabs}   (${filtered.length}/${state.payments.length})`,
      theme.text.muted
    )
    if (filtered.length === 0) {
      addLine("wallet-hist-empty", "No matching wallet transactions.", theme.text.muted)
    } else {
      const safeIdx = Math.min(state.historyIndex, Math.max(0, filtered.length - 1))
      const start = Math.max(0, safeIdx - 3)
      const visible = filtered.slice(start, start + 7)
      visible.forEach((p, idx) => {
        const absIdx = start + idx
        const pointer = absIdx === safeIdx ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const dir = p.direction === "receive" ? "↓ IN " : "↑ OUT"
        const ts = p.timestamp > 0 ? new Date(p.timestamp * 1000).toISOString().slice(0, 16).replace("T", " ") : ""
        const line = `${pointer}${dir}  ${formatWalletRailBadge(p.amountSats)}  (fee ${p.feeSats})  [${p.method}]  ${p.status}  ${ts}`
        addLine(`wallet-hist-${absIdx}`, line, absIdx === safeIdx ? theme.text.primary : theme.text.secondary)
      })
      const selected = filtered[safeIdx]
      if (selected) {
        addLine("wallet-hist-det-sp", "")
        const refLine = selected.txId
          ? `Selected [y]: id ${truncateMiddle(selected.id, 10, 8)} · tx ${truncateMiddle(selected.txId, 12, 8)}`
          : `Selected [y]: id ${selected.id}`
        addLine("wallet-hist-det-1", refLine, theme.text.muted)
        if (selected.description) {
          addLine("wallet-hist-det-2", `  Note: ${selected.description}`, theme.text.secondary)
        }
      }
    }
  } else if (state.activeTab === "policy") {
    const p = state.snapshot.policy
    const ratio =
      p.dailySpendLimitSats > 0
        ? Math.min(1, Math.max(0, state.snapshot.spentLast24hSats / p.dailySpendLimitSats))
        : 0
    const filled = Math.round(ratio * 16)
    const meter = `[${"█".repeat(filled)}${"░".repeat(16 - filled)}] ${Math.round(ratio * 100)}%`
    addLine(
      "wallet-pol-meter",
      `24h Spend:                        ${meter}  (${formatSatsNumber(state.snapshot.remainingDailySats)} sats left)`,
      theme.text.secondary
    )
    addLine("wallet-pol-en", `[e] Agent on-chain withdrawals:   ${p.allowOnchainWithdraw ? "ALLOWED" : "DISABLED"}`, p.allowOnchainWithdraw ? theme.feedback.success : theme.feedback.warning)
    addLine("wallet-pol-1", `[1] Auto-approve threshold:       ≤ ${formatWalletRailBadge(p.autoApproveMaxSats)}`, theme.text.primary)
    addLine("wallet-pol-2", `[2] Max per-transaction cap:      ≤ ${formatWalletRailBadge(p.maxSingleSendSats)}`, theme.text.primary)
    addLine("wallet-pol-3", `[3] Daily spend cap:              ≤ ${formatWalletRailBadge(p.dailySpendLimitSats)} (spent 24h: ${formatSatsNumber(state.snapshot.spentLast24hSats)} sats)`, theme.text.primary)
    addLine("wallet-pol-note", "Payments above Auto-approve require explicit user approval; payments above Per-tx or Daily are refused.", theme.text.muted)
  }

  root.add(body)

  // Feedback banner
  if (state.busyMessage) {
    root.add(
      new TextRenderable(renderer, {
        id: "psionic-wallet-busy",
        content: t`${fg(theme.text.accent)(`${PSIONIC_GLYPHS.play} ${state.busyMessage}`)}`,
        width: "100%"
      })
    )
  } else if (state.errorMessage) {
    root.add(
      new TextRenderable(renderer, {
        id: "psionic-wallet-err",
        content: t`${fg(theme.feedback.error)(state.errorMessage)}`,
        width: "100%"
      })
    )
  } else if (state.statusMessage) {
    root.add(
      new TextRenderable(renderer, {
        id: "psionic-wallet-status",
        content: t`${fg(theme.feedback.success)(state.statusMessage)}`,
        width: "100%"
      })
    )
  }

  // Footer action hints
  root.add(
    new TextRenderable(renderer, {
      id: "psionic-wallet-footer",
      content: t`${fg(theme.text.muted)(formatModalActionHints(getFooterHints(state)))}`,
      width: "100%"
    })
  )

  container.add(root)
  return root
}

