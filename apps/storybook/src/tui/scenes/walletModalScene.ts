import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import { PSIONIC_GLYPHS } from "../../../../psionic-code/src/tui/layout.ts"
import {
  createInitialWalletModalSnapshot,
  createWalletModalState,
  reduceWalletModalKey,
  renderWalletModal,
  type WalletModalAction,
  type WalletModalState,
  type WalletModalTabId
} from "../../../../psionic-code/src/tui/modals/walletModal.ts"
import {
  resolveThemePreset,
  type PsionicThemeTokens
} from "../../../../psionic-code/src/tui/theme.ts"
import type { WalletRuntimeSnapshot } from "../../../../psionic-code/src/wallet/walletRuntime.ts"
import type { TuiThemePresetName } from "../types.ts"
import {
  browserKeyToModalKey,
  type TuiMountedScene,
  type TuiSceneDefinition,
  type TuiSceneKeyInput
} from "../workerTypes.ts"

export interface WalletModalSceneArgs extends Record<string, unknown> {
  readonly theme: TuiThemePresetName
  readonly cols: number
  readonly rows: number
  readonly tab: WalletModalTabId
  readonly initialized: boolean
  readonly withQuote: boolean
  readonly withDeposit: boolean
}

type WalletPayment = WalletModalState["payments"][number]
type WalletQuote = NonNullable<WalletModalState["pendingQuote"]>
type WalletReceive = NonNullable<WalletModalState["lastReceive"]>

const FIXED_NOW_MS = Date.parse("2026-12-20T18:30:00.000Z")
const FIXED_NOW_SEC = Math.floor(FIXED_NOW_MS / 1000)

const MOCK_SPARK_ADDRESS =
  "sp1pgss88y9v5k7t6l2m4n8p9q0r2s4t6u8v0w2x4y6z8a0b2c4d6e8f0g2"
const MOCK_NPUB =
  "npub1openagents8q7w6e5r4t3y2u1i0o9p8a7s6d5f4g3h2j1k0l9m8n7p6q5r4s3"
const MOCK_PUBKEY_HEX =
  "7f4e9b2c1a0d8f6e5c4b3a291807f6e5d4c3b2a1908f7e6d5c4b3a291807f6e5"
const MOCK_BACKUP_MNEMONIC =
  "abandon ability able about above absent absorb abstract absurd abuse access accident"

const SAMPLE_LIGHTNING_INVOICE =
  "lnbc250u1pns8x2qpp5k8j9m4n2v7c6x5z4l3k2j1h0g9f8d7s6a5p4o3i2u1y0t9r8e7w6q5s4d3f2g1h"
const SAMPLE_ONCHAIN_ADDRESS = "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh"

const VALID_TABS: ReadonlySet<WalletModalTabId> = new Set([
  "overview",
  "receive",
  "send",
  "history",
  "policy"
])

const coerceCols = (raw: unknown, fallback: number): number =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : fallback

const coerceRows = (raw: unknown, fallback: number): number =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : fallback

const coerceTab = (raw: unknown): WalletModalTabId =>
  typeof raw === "string" && VALID_TABS.has(raw as WalletModalTabId)
    ? (raw as WalletModalTabId)
    : "overview"

const formatSatsBadge = (sats: number): string =>
  `₿ ${Math.max(0, Math.floor(sats)).toLocaleString("en-US")} sats`

const resolveTokens = (
  rawTheme: PsionicThemeTokens,
  themeName: TuiThemePresetName
): PsionicThemeTokens => {
  const candidate = rawTheme as unknown as {
    readonly surface?: PsionicThemeTokens["surface"]
    readonly tokens?: PsionicThemeTokens
  }
  if (candidate && candidate.surface !== undefined) {
    return rawTheme
  }
  if (candidate && candidate.tokens !== undefined) {
    return candidate.tokens
  }
  return resolveThemePreset(themeName === "darklit" ? "dark" : themeName, {
    COLORTERM: "truecolor"
  }).tokens
}

const clearBoxChildren = (box: BoxRenderable): void => {
  for (const child of [...box.getChildren()]) {
    box.remove(child)
  }
}

const buildInitializedSnapshot = (): WalletRuntimeSnapshot => {
  const policy = {
    autoApproveMaxSats: 5_000,
    maxSingleSendSats: 100_000,
    dailySpendLimitSats: 250_000,
    allowOnchainWithdraw: true
  }
  const spentLast24hSats = 14_200
  return {
    initialized: true,
    connected: true,
    network: "mainnet",
    balanceSats: 42_500,
    sparkAddress: MOCK_SPARK_ADDRESS,
    npub: MOCK_NPUB,
    pubkeyHex: MOCK_PUBKEY_HEX,
    storageBackend: "keychain",
    lastSyncedAtMs: FIXED_NOW_MS,
    storageDir: "/Users/dev/.openagents/wallet",
    loading: false,
    policy,
    spentLast24hSats,
    remainingDailySats: Math.max(0, policy.dailySpendLimitSats - spentLast24hSats)
  }
}

const buildUninitializedSnapshot = (): WalletRuntimeSnapshot => ({
  ...createInitialWalletModalSnapshot(),
  loading: false,
  storageDir: "/Users/dev/.openagents/wallet"
})

const MOCK_PAYMENTS: ReadonlyArray<WalletPayment> = [
  {
    id: "pay-01",
    direction: "receive",
    status: "completed",
    amountSats: 25_000,
    feeSats: 0,
    timestamp: FIXED_NOW_SEC - 12 * 60,
    method: "lightning",
    description: "x402 trace royalty"
  },
  {
    id: "pay-02",
    direction: "send",
    status: "completed",
    amountSats: 8_400,
    feeSats: 12,
    timestamp: FIXED_NOW_SEC - 75 * 60,
    method: "lightning",
    description: "Remote eval worker"
  },
  {
    id: "pay-03",
    direction: "receive",
    status: "completed",
    amountSats: 31_700,
    feeSats: 0,
    timestamp: FIXED_NOW_SEC - 4 * 3600,
    method: "spark",
    description: "NIP-MKT dataset payout"
  },
  {
    id: "pay-04",
    direction: "send",
    status: "completed",
    amountSats: 5_800,
    feeSats: 0,
    timestamp: FIXED_NOW_SEC - 9 * 3600,
    method: "spark",
    description: "Peer swarm compute"
  },
  {
    id: "pay-05",
    direction: "receive",
    status: "pending",
    amountSats: 15_000,
    feeSats: 210,
    timestamp: FIXED_NOW_SEC - 18 * 3600,
    method: "deposit",
    description: "On-chain BTC deposit",
    txId: "9f1a8c2d7b4e6f0132547698badcfe1023456789abcdef0123456789abcdef01"
  }
]

const buildMockQuote = (
  snapshot: WalletRuntimeSnapshot,
  destination: string,
  amountSats: number,
  confirmationSpeed: WalletModalState["confirmationSpeed"]
): WalletQuote => {
  const lower = destination.trim().toLowerCase()
  const isOnchain =
    lower.startsWith("bc1") || lower.startsWith("tb1") || lower.startsWith("bitcoin:")
  const isSpark = lower.startsWith("sp1") || lower.startsWith("spark:")
  const onchainFeeQuote = isOnchain
    ? { fastSats: 680, mediumSats: 420, slowSats: 210 }
    : undefined
  const feeSats = isOnchain
    ? confirmationSpeed === "fast"
      ? 680
      : confirmationSpeed === "slow"
        ? 210
        : 420
    : isSpark
      ? 0
      : 18
  const totalSats = amountSats + feeSats
  const destinationKind = isOnchain
    ? "bitcoin_onchain"
    : isSpark
      ? "spark_address"
      : lower.includes("@")
        ? "lightning_address"
        : "bolt11"
  return {
    destination,
    destinationKind,
    amountSats,
    feeSats,
    totalSats,
    isOnchain,
    confirmationSpeed: isOnchain ? confirmationSpeed : undefined,
    onchainFeeQuote,
    policyEvaluation: {
      allowed:
        totalSats <= snapshot.policy.maxSingleSendSats &&
        totalSats <= snapshot.remainingDailySats &&
        (!isOnchain || snapshot.policy.allowOnchainWithdraw),
      requiresInteractiveApproval: totalSats > snapshot.policy.autoApproveMaxSats,
      spentLast24hSats: snapshot.spentLast24hSats,
      remainingDailySats: snapshot.remainingDailySats,
      policy: snapshot.policy
    }
  }
}

const buildMockReceive = (
  method: WalletModalState["receiveMethod"],
  amountSats?: number,
  description?: string
): WalletReceive => {
  if (method === "onchain") {
    return {
      method: "onchain",
      paymentRequest: SAMPLE_ONCHAIN_ADDRESS,
      feeSats: 210,
      amountSats,
      description
    }
  }
  if (method === "spark") {
    return {
      method: "spark",
      paymentRequest: MOCK_SPARK_ADDRESS,
      feeSats: 0,
      amountSats,
      description
    }
  }
  return {
    method: "lightning",
    paymentRequest: SAMPLE_LIGHTNING_INVOICE,
    feeSats: 0,
    amountSats: amountSats ?? 25_000,
    description: description ?? "OpenAgents trace royalty"
  }
}

const buildInitialState = (args: WalletModalSceneArgs): WalletModalState => {
  const initialized = args.initialized !== false
  const tab = coerceTab(args.tab)
  const snapshot = initialized
    ? buildInitializedSnapshot()
    : buildUninitializedSnapshot()
  let state = createWalletModalState(snapshot, tab)

  if (initialized) {
    state = {
      ...state,
      payments: [...MOCK_PAYMENTS]
    }
  }

  if (initialized && tab === "receive") {
    state = {
      ...state,
      receiveMethod: "lightning",
      receiveAmountDraft: "25000",
      receiveMemoDraft: "OpenAgents trace royalty",
      lastReceive: buildMockReceive("lightning", 25_000, "OpenAgents trace royalty")
    }
  }

  if (initialized && args.withQuote) {
    const destination = SAMPLE_ONCHAIN_ADDRESS
    const amountSats = 18_000
    state = {
      ...state,
      sendDestinationDraft: destination,
      sendAmountDraft: String(amountSats),
      sendMemoDraft: "Cold storage sweep",
      confirmationSpeed: "medium",
      pendingQuote: buildMockQuote(snapshot, destination, amountSats, "medium")
    }
  } else if (initialized && tab === "send") {
    state = {
      ...state,
      sendDestinationDraft: SAMPLE_LIGHTNING_INVOICE,
      sendAmountDraft: "12500",
      sendMemoDraft: "API compute top-up"
    }
  }

  if (initialized && args.withDeposit && tab === "overview") {
    state = {
      ...state,
      unclaimedDeposits: [
        {
          txid: "9a7f3c1e8b2d4f6a0c2e4a6b8d0f2c4e6a8b0d2f4e6a8c0b2d4f6a8c0e2b4d6f",
          vout: 0,
          amountSats: 15_000
        }
      ]
    }
  }

  return state
}

const applySimulatedAction = (
  state: WalletModalState,
  action: WalletModalAction,
  depositState: { unclaimed: boolean }
): WalletModalState => {
  switch (action.type) {
    case "close":
      return {
        ...state,
        busyMessage: undefined,
        statusMessage: "Esc pressed — modal stays open in Storybook preview."
      }

    case "refresh":
      return {
        ...state,
        busyMessage: undefined,
        snapshot: {
          ...state.snapshot,
          lastSyncedAtMs: FIXED_NOW_MS
        },
        statusMessage: "Synced with Spark mainnet."
      }

    case "init_create": {
      const nextSnap: WalletRuntimeSnapshot = {
        ...buildInitializedSnapshot(),
        balanceSats: 0,
        spentLast24hSats: 0,
        remainingDailySats: 250_000
      }
      return {
        ...state,
        snapshot: nextSnap,
        payments: [],
        revealedMnemonic: MOCK_BACKUP_MNEMONIC,
        busyMessage: undefined,
        statusMessage: "Created new 12-word Spark wallet in Keychain."
      }
    }

    case "init_import": {
      const nextSnap = buildInitializedSnapshot()
      return {
        ...state,
        snapshot: nextSnap,
        payments: [...MOCK_PAYMENTS],
        importMnemonicDraft: "",
        busyMessage: undefined,
        statusMessage: "Imported wallet recovery phrase into Keychain."
      }
    }

    case "reveal_mnemonic":
      return {
        ...state,
        revealedMnemonic: MOCK_BACKUP_MNEMONIC,
        statusMessage: "Backup seed revealed — press [b] to hide."
      }

    case "claim_deposits": {
      if (!depositState.unclaimed) {
        return {
          ...state,
          busyMessage: undefined,
          statusMessage: "No unclaimed on-chain deposits."
        }
      }
      depositState.unclaimed = false
      const claimedNet = 15_000 - 210
      const claimedPayment: WalletPayment = {
        id: `pay-claim-${state.payments.length + 1}`,
        direction: "receive",
        status: "completed",
        amountSats: 15_000,
        feeSats: 210,
        timestamp: FIXED_NOW_SEC,
        method: "deposit",
        description: "Claimed on-chain deposit"
      }
      return {
        ...state,
        unclaimedDeposits: [],
        snapshot: {
          ...state.snapshot,
          balanceSats: state.snapshot.balanceSats + claimedNet
        },
        payments: [claimedPayment, ...state.payments],
        busyMessage: undefined,
        statusMessage: "Claimed 1 deposit (+15,000 sats, fee 210 sats)."
      }
    }

    case "receive":
      return {
        ...state,
        lastReceive: buildMockReceive(
          action.method,
          action.amountSats,
          action.description
        ),
        busyMessage: undefined,
        statusMessage: `Generated ${action.method} payment request.`
      }

    case "copy":
      return {
        ...state,
        busyMessage: undefined
      }

    case "prepare_send": {
      const amountSats = action.amountSats ?? 12_500
      const speed = action.confirmationSpeed ?? state.confirmationSpeed
      const quote = buildMockQuote(state.snapshot, action.destination, amountSats, speed)
      return {
        ...state,
        pendingQuote: quote,
        lastSend: undefined,
        busyMessage: undefined,
        statusMessage: undefined
      }
    }

    case "execute_send": {
      const quote =
        state.pendingQuote ??
        buildMockQuote(
          state.snapshot,
          action.destination,
          action.amountSats ?? 12_500,
          action.confirmationSpeed ?? state.confirmationSpeed
        )
      const nextBalance = Math.max(0, state.snapshot.balanceSats - quote.totalSats)
      const nextSpent = state.snapshot.spentLast24hSats + quote.totalSats
      const nextRemaining = Math.max(
        0,
        state.snapshot.policy.dailySpendLimitSats - nextSpent
      )
      const sentPayment: WalletPayment = {
        id: `pay-send-${state.payments.length + 1}`,
        direction: "send",
        status: quote.isOnchain ? "pending" : "completed",
        amountSats: quote.amountSats,
        feeSats: quote.feeSats,
        timestamp: FIXED_NOW_SEC,
        method: quote.isOnchain
          ? "withdraw"
          : quote.destinationKind === "spark_address"
            ? "spark"
            : "lightning",
        description: action.memo ?? "Sent from /wallet"
      }
      return {
        ...state,
        snapshot: {
          ...state.snapshot,
          balanceSats: nextBalance,
          spentLast24hSats: nextSpent,
          remainingDailySats: nextRemaining
        },
        payments: [sentPayment, ...state.payments],
        pendingQuote: undefined,
        lastSend: {
          paymentId: sentPayment.id,
          idempotencyKey: `idem-${sentPayment.id}`,
          status: sentPayment.status,
          destinationKind: quote.destinationKind,
          amountSats: quote.amountSats,
          feeSats: quote.feeSats,
          balanceAfterSats: nextBalance
        },
        busyMessage: undefined,
        statusMessage: `Broadcasted ${formatSatsBadge(quote.amountSats)} (fee ${quote.feeSats} sats).`
      }
    }

    case "load_history":
      return {
        ...state,
        payments: state.snapshot.initialized
          ? state.payments.length > 0
            ? state.payments
            : [...MOCK_PAYMENTS]
          : []
      }

    case "update_policy": {
      const nextPolicy = {
        ...state.snapshot.policy,
        ...action.patch
      }
      return {
        ...state,
        snapshot: {
          ...state.snapshot,
          policy: nextPolicy,
          remainingDailySats: Math.max(
            0,
            nextPolicy.dailySpendLimitSats - state.snapshot.spentLast24hSats
          )
        }
      }
    }
  }
}

export const walletModalScene: TuiSceneDefinition<WalletModalSceneArgs> = {
  id: "tui-wallet-modal",
  title: "Psionic Code — /wallet Bitcoin / Lightning / Spark Modal",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: {
    theme: "darklit",
    cols: 108,
    rows: 28,
    tab: "overview",
    initialized: true,
    withQuote: false,
    withDeposit: true
  },
  resolveSize: (args) => ({
    cols: coerceCols(args.cols, 108),
    rows: coerceRows(args.rows, 28)
  }),
  mount: (ctx): TuiMountedScene => {
    const theme = resolveTokens(ctx.theme, ctx.themeName)
    let state = buildInitialState(ctx.args)
    const depositState = { unclaimed: Boolean(ctx.args.withDeposit && state.snapshot.initialized) }

    const host = new BoxRenderable(ctx.renderer, {
      id: "storybook-wallet-stage",
      width: "100%",
      height: "100%",
      flexDirection: "column",
      justifyContent: "space-between",
      backgroundColor: theme.surface.ground
    })

    const modalSlot = new BoxRenderable(ctx.renderer, {
      id: "storybook-wallet-modal-slot",
      width: "100%",
      flexDirection: "column",
      flexGrow: 1
    })

    const footerBar = new BoxRenderable(ctx.renderer, {
      id: "storybook-wallet-composer-footer",
      width: "100%",
      height: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      paddingLeft: 2,
      paddingRight: 2,
      flexShrink: 0,
      backgroundColor: theme.surface.ground
    })

    const footerLeft = new TextRenderable(ctx.renderer, {
      id: "storybook-wallet-footer-left",
      content: t`${fg(theme.text.muted)(`${PSIONIC_GLYPHS.pointer} /wallet  ·  Shift+Tab mode  ·  Ctrl+C exit`)}`,
      truncate: true,
      flexShrink: 1,
      height: 1
    })

    const footerWalletBadge = new TextRenderable(ctx.renderer, {
      id: "storybook-wallet-footer-badge",
      content: t`${bold(fg(theme.text.accent)(formatSatsBadge(state.snapshot.balanceSats)))}`,
      flexShrink: 0,
      height: 1
    })

    footerBar.add(footerLeft)
    footerBar.add(footerWalletBadge)
    host.add(modalSlot)
    host.add(footerBar)
    ctx.renderer.root.add(host)

    const redraw = (): void => {
      clearBoxChildren(modalSlot)
      renderWalletModal(ctx.renderer, modalSlot, theme, state)
      footerWalletBadge.content = t`${bold(fg(theme.text.accent)(formatSatsBadge(state.snapshot.balanceSats)))}`
      ctx.renderer.requestRender()
    }

    redraw()

    return {
      onKey: (input: TuiSceneKeyInput) => {
        const reduced = reduceWalletModalKey(state, browserKeyToModalKey(input))
        state = reduced.action
          ? applySimulatedAction(reduced.state, reduced.action, depositState)
          : reduced.state
        redraw()
      }
    }
  }
}

export const walletModalScenes: ReadonlyArray<TuiSceneDefinition<any>> = [walletModalScene]
