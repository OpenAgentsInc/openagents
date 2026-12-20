import { spawnSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { Effect } from "effect"
import {
  DEFAULT_WALLET_SPEND_POLICY,
  evaluateSpendPolicy,
  formatWalletRailBadge,
  writeCachedWalletStateSync,
  type OnchainConfirmationSpeed,
  type WalletPaymentItem,
  type WalletReceiveResult,
  type WalletSendQuote,
  type WalletSendResult,
  type WalletSpendPolicy,
  type WalletUnclaimedDeposit
} from "@openagentsinc/wallet"
import {
  ALL_WALLET_TOOL_NAMES,
  createWalletWorkspaceTools,
  type WalletSendApprovalRequest
} from "../src/wallet/walletTools.ts"
import {
  createDaemonProxiedWalletRuntime,
  createPsionicWalletRuntime,
  setPsionicWalletRuntimeForTesting,
  type ClaimAllDepositsSummary,
  type PsionicWalletRuntime,
  type WalletRuntimeSendOptions,
  type WalletRuntimeSnapshot
} from "../src/wallet/walletRuntime.ts"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"
import { PsionicDaemonClient } from "../src/server/client.ts"
import { PsionicDaemonServer } from "../src/server/server.ts"
import { handleClientSlashInput } from "../src/tui/clientSession.ts"
import { formatFooterRight } from "../src/tui/layout.ts"
import { createChatAppModalCoordinator } from "../src/tui/modalDispatcher.ts"
import { runWalletCli } from "../src/modes/walletCli.ts"
import { renderTerminalQrLines } from "../src/tui/modals/walletQr.ts"
import {
  createInitialWalletModalSnapshot,
  createWalletModalDescriptor,
  createWalletModalState,
  cycleHistoryFilter,
  filterWalletPayments,
  reduceWalletModalKey,
  reduceWalletModalPaste
} from "../src/tui/modals/walletModal.ts"

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(THIS_DIR, "..")

function createStubWalletRuntime(overrides?: {
  balanceSats?: number
  initialized?: boolean
  policy?: Partial<WalletSpendPolicy>
}): {
  runtime: PsionicWalletRuntime
  sentCalls: Array<WalletRuntimeSendOptions>
  preparedCalls: Array<{
    destination: string
    amountSats?: number | undefined
    confirmationSpeed?: OnchainConfirmationSpeed | undefined
  }>
} {
  let balanceSats = overrides?.balanceSats ?? 25_000
  let initialized = overrides?.initialized ?? true
  let policy: WalletSpendPolicy = {
    ...DEFAULT_WALLET_SPEND_POLICY,
    ...(overrides?.policy ?? {})
  }
  const sentCalls: Array<WalletRuntimeSendOptions> = []
  const preparedCalls: Array<{
    destination: string
    amountSats?: number | undefined
    confirmationSpeed?: OnchainConfirmationSpeed | undefined
  }> = []
  const listeners = new Set<(snap: WalletRuntimeSnapshot) => void>()

  const getSnapshot = (): WalletRuntimeSnapshot => ({
    initialized,
    connected: initialized,
    network: "mainnet",
    balanceSats,
    sparkAddress: initialized ? "spark1pgss9hf302s89vg4ntwrtestaddress" : null,
    npub: initialized ? "npub1fhccvl4axeuvxj7testnpub" : null,
    pubkeyHex: initialized ? "00".repeat(32) : null,
    storageBackend: initialized ? "file" : null,
    lastSyncedAtMs: initialized ? 1_700_000_000_000 : null,
    policy,
    spentLast24hSats: 0,
    remainingDailySats: policy.dailySpendLimitSats,
    loading: false,
    storageDir: "/tmp/psionic-wallet-test"
  })

  const emit = (): void => {
    const snap = getSnapshot()
    for (const listener of [...listeners]) {
      listener(snap)
    }
  }

  const runtime: PsionicWalletRuntime = {
    getSnapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getBadgeText: () => `₿ ${balanceSats.toLocaleString("en-US")} sats`,
    refresh: async () => getSnapshot(),
    createWallet: async () => {
      initialized = true
      emit()
      return {
        snapshot: getSnapshot(),
        mnemonic: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
        newlyCreated: true
      }
    },
    importWallet: async () => {
      initialized = true
      emit()
      return getSnapshot()
    },
    revealMnemonic: async () =>
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    receive: async (request): Promise<WalletReceiveResult> => ({
      method: request.method,
      paymentRequest:
        request.method === "lightning"
          ? "lnbc10u1p0testinvoice"
          : request.method === "spark"
            ? "spark1pgss9hf302s89vg4ntwrtestaddress"
            : "bc1ptestdepositaddress000000000000000",
      feeSats: 0,
      amountSats: request.amountSats
    }),
    prepareSend: async (options): Promise<WalletSendQuote> => {
      preparedCalls.push({
        destination: options.destination,
        amountSats: options.amountSats,
        confirmationSpeed: options.confirmationSpeed
      })
      const amount = options.amountSats ?? 1_500
      const isOnchain = options.destination.startsWith("bc1")
      const destinationKind = isOnchain ? "bitcoin_onchain" : "bolt11"
      const speed = options.confirmationSpeed ?? "medium"
      const onchainFeeQuote = isOnchain
        ? { fastSats: 900, mediumSats: 450, slowSats: 200 }
        : undefined
      const feeSats = onchainFeeQuote
        ? speed === "fast"
          ? onchainFeeQuote.fastSats
          : speed === "slow"
            ? onchainFeeQuote.slowSats
            : onchainFeeQuote.mediumSats
        : 5
      const policyEvaluation = await Effect.runPromise(
        evaluateSpendPolicy({
          policyFile: { schemaVersion: 1, policy, ledger: [] },
          amountSats: amount,
          isOnchain,
          source: options.source ?? "agent_tool"
        })
      )
      return {
        destination: options.destination,
        destinationKind,
        amountSats: amount,
        feeSats,
        totalSats: amount + feeSats,
        isOnchain,
        ...(isOnchain ? { confirmationSpeed: speed, onchainFeeQuote } : {}),
        policyEvaluation
      }
    },
    send: async (options): Promise<WalletSendResult> => {
      const amount = options.amountSats ?? 1_500
      if (amount > policy.maxSingleSendSats) {
        throw new Error(`Exceeds per-transaction limit (${policy.maxSingleSendSats} sats)`)
      }
      const feeSats = options.destination.startsWith("bc1")
        ? options.confirmationSpeed === "fast"
          ? 900
          : options.confirmationSpeed === "slow"
            ? 200
            : 450
        : 5
      if (
        options.maxApprovedFeeSats !== undefined &&
        feeSats > options.maxApprovedFeeSats
      ) {
        throw new Error(`Fee ${feeSats} exceeds maxApprovedFeeSats ${options.maxApprovedFeeSats}`)
      }
      if (
        options.maxApprovedTotalSats !== undefined &&
        amount + feeSats > options.maxApprovedTotalSats
      ) {
        throw new Error(
          `Total ${amount + feeSats} exceeds maxApprovedTotalSats ${options.maxApprovedTotalSats}`
        )
      }
      sentCalls.push({ ...options, amountSats: amount })
      balanceSats = Math.max(0, balanceSats - amount - feeSats)
      emit()
      return {
        paymentId: "pay_test_001",
        destinationKind: options.destination.startsWith("bc1") ? "bitcoin_onchain" : "bolt11",
        amountSats: amount,
        feeSats,
        status: "completed",
        idempotencyKey: options.idempotencyKey ?? "idem_test_001",
        balanceAfterSats: balanceSats
      }
    },
    listPayments: async (): Promise<ReadonlyArray<WalletPaymentItem>> => [
      {
        id: "pay_in_001",
        direction: "receive",
        status: "completed",
        method: "lightning",
        amountSats: 10_000,
        feeSats: 0,
        timestamp: 1_700_000_000
      }
    ],
    listUnclaimedDeposits: async (): Promise<ReadonlyArray<WalletUnclaimedDeposit>> => [],
    claimDeposits: async (): Promise<ClaimAllDepositsSummary> => ({
      claimed: [
        {
          txid: "aa".repeat(32),
          vout: 0,
          paymentId: "claim_001",
          amountSats: 5_000,
          feeSats: 100
        }
      ],
      failed: [],
      claimedSats: 5_000
    }),
    getPolicy: () => policy,
    updatePolicy: (patch) => {
      policy = { ...policy, ...patch }
      emit()
      return policy
    },
    disconnect: async () => {}
  }

  return { runtime, sentCalls, preparedCalls }
}

afterEach(() => {
  setPsionicWalletRuntimeForTesting(undefined)
})

describe("Psionic Code Bitcoin/Spark wallet integration", () => {
  it("registers /wallet slash command and routes /wallet input to the wallet modal", () => {
    const cmd = BUILTIN_COMMANDS.find((c) => c.name === "wallet")
    expect(cmd).toBeDefined()
    expect(cmd?.description.toLowerCase()).toContain("bitcoin")

    const result = handleClientSlashInput("/wallet receive", {
      commands: BUILTIN_COMMANDS
    } as unknown as Parameters<typeof handleClientSlashInput>[1])
    expect(result).toEqual({
      kind: "output",
      text: "",
      openModal: "wallet",
      modalArgs: "receive"
    })
  })

  it("removes duplicate steer/queue hints from the right footer to make room for the under-rail wallet balance badge", () => {
    const idleFooter = formatFooterRight(false)
    expect(idleFooter).toBe("ctrl+c ×2 exit")
    expect(idleFooter).not.toContain("enter steer")
    expect(idleFooter).not.toContain("option+enter queue")

    const streamingFooter = formatFooterRight(true)
    expect(streamingFooter).toBe("esc interrupt")
    expect(streamingFooter).not.toContain("enter steer")
    expect(streamingFooter).not.toContain("option+enter queue")

    expect(formatWalletRailBadge({ initialized: false, balanceSats: 0 })).toBe("₿ 0 sats")
    expect(formatWalletRailBadge({ initialized: true, balanceSats: 1_250 })).toBe("₿ 1,250 sats")
    expect(formatWalletRailBadge({ initialized: true, balanceSats: 2_500_000 })).toBe("₿ 2,500,000 sats")
  })

  it("executes all 5 agentic wallet tools with spend-policy enforcement, approval gating, and quote ceiling pinning", async () => {
    const { runtime, sentCalls } = createStubWalletRuntime({
      balanceSats: 25_000,
      policy: {
        autoApproveMaxSats: 1_000,
        maxSingleSendSats: 10_000,
        dailySpendLimitSats: 50_000
      }
    })
    const approvalRequests: WalletSendApprovalRequest[] = []
    let approveNext = true

    const tools = createWalletWorkspaceTools({
      getRuntime: () => runtime,
      requestSpendApproval: async (req) => {
        approvalRequests.push(req)
        return approveNext
      }
    })
    expect(tools.map((t) => t.name)).toEqual([...ALL_WALLET_TOOL_NAMES])

    const byName = new Map(tools.map((t) => [t.name, t]))
    const toolCtx = { cwd: "/tmp", sessionId: "wallet-test" } as Parameters<
      (typeof tools)[number]["executeRaw"]
    >[1]

    // 1. wallet_balance
    const balOut = await Effect.runPromise(byName.get("wallet_balance")!.executeRaw("{}", toolCtx))
    expect(balOut.ok).toBe(true)
    expect(balOut.content).toContain("25000")
    expect(balOut.content).toContain("spark1pgss")

    // 2. wallet_receive (lightning & onchain)
    const lnOut = await Effect.runPromise(
      byName.get("wallet_receive")!.executeRaw(
        JSON.stringify({ method: "lightning", amount_sats: 500, description: "coffee" }),
        toolCtx
      )
    )
    expect(lnOut.ok).toBe(true)
    expect(lnOut.content).toContain("lnbc10u1p0testinvoice")

    const btcOut = await Effect.runPromise(
      byName.get("wallet_receive")!.executeRaw(JSON.stringify({ method: "onchain" }), toolCtx)
    )
    expect(btcOut.ok).toBe(true)
    expect(btcOut.content).toContain("bc1ptestdepositaddress")

    // 3. wallet_send dry_run quotes without broadcasting
    const quoteOut = await Effect.runPromise(
      byName.get("wallet_send")!.executeRaw(
        JSON.stringify({ destination: "lnbc10u1p0testinvoice", amount_sats: 500, dry_run: true }),
        toolCtx
      )
    )
    expect(quoteOut.ok).toBe(true)
    expect(quoteOut.preview).toContain("505 total")
    expect(sentCalls).toHaveLength(0)

    // 4. wallet_send below autoApproveMaxSats sends without prompting and pins quote ceilings
    const autoOut = await Effect.runPromise(
      byName.get("wallet_send")!.executeRaw(
        JSON.stringify({ destination: "lnbc10u1p0testinvoice", amount_sats: 500 }),
        toolCtx
      )
    )
    expect(autoOut.ok).toBe(true)
    expect(sentCalls).toHaveLength(1)
    expect(sentCalls[0]?.maxApprovedTotalSats).toBe(505)
    expect(sentCalls[0]?.maxApprovedFeeSats).toBe(5)
    expect(approvalRequests).toHaveLength(0)

    // 5. wallet_send above autoApproveMaxSats invokes approval callback with totalSats (denied -> blocked)
    approveNext = false
    const deniedOut = await Effect.runPromise(
      byName.get("wallet_send")!.executeRaw(
        JSON.stringify({ destination: "lnbc50u1p0testinvoice", amount_sats: 5_000 }),
        toolCtx
      )
    )
    expect(deniedOut.ok).toBe(false)
    expect(approvalRequests).toHaveLength(1)
    expect(approvalRequests[0]?.totalSats).toBe(5_005)
    expect(approvalRequests[0]?.reason).toContain("5005")
    expect(sentCalls).toHaveLength(1)

    // 6. wallet_send above autoApproveMaxSats approved -> broadcasts with pinned quote ceilings
    approveNext = true
    const approvedOut = await Effect.runPromise(
      byName.get("wallet_send")!.executeRaw(
        JSON.stringify({ destination: "lnbc50u1p0testinvoice", amount_sats: 5_000 }),
        toolCtx
      )
    )
    expect(approvedOut.ok).toBe(true)
    expect(approvalRequests).toHaveLength(2)
    expect(sentCalls).toHaveLength(2)
    expect(sentCalls[1]?.maxApprovedTotalSats).toBe(5_005)
    expect(sentCalls[1]?.maxApprovedFeeSats).toBe(5)

    // 7. wallet_history
    const histOut = await Effect.runPromise(byName.get("wallet_history")!.executeRaw("{}", toolCtx))
    expect(histOut.ok).toBe(true)
    expect(histOut.content).toContain("pay_in_001")

    // 8. wallet_claim_deposits
    const claimOut = await Effect.runPromise(
      byName.get("wallet_claim_deposits")!.executeRaw("{}", toolCtx)
    )
    expect(claimOut.ok).toBe(true)
    expect(claimOut.content).toContain("claim_001")
  })

  it("uses DEFAULT_WALLET_SPEND_POLICY for initial modal snapshot and cycles tabs cleanly", () => {
    const initialSnap = createInitialWalletModalSnapshot()
    expect(initialSnap.policy).toEqual(DEFAULT_WALLET_SPEND_POLICY)
    expect(initialSnap.policy.maxSingleSendSats).toBe(100_000)
    expect(initialSnap.policy.dailySpendLimitSats).toBe(250_000)
    expect(initialSnap.remainingDailySats).toBe(250_000)
    expect(initialSnap.storageBackend).toBeNull()

    const { runtime } = createStubWalletRuntime({ balanceSats: 42_000 })
    const initial = createWalletModalState(runtime.getSnapshot(), "overview")
    expect(initial.activeTab).toBe("overview")
    expect(initial.confirmationSpeed).toBe("medium")

    const afterTab = reduceWalletModalKey(initial, {
      name: "tab",
      sequence: "\t",
      ctrl: false,
      meta: false,
      shift: false
    })
    expect(afterTab.state.activeTab).toBe("receive")

    const afterEsc = reduceWalletModalKey(afterTab.state, {
      name: "escape",
      sequence: "\u001b",
      ctrl: false,
      meta: false,
      shift: false
    })
    expect(afterEsc.result).toEqual({ handled: true, close: true })
  })

  it("supports pasting 300-char wrapped BOLT11 invoices, 12-word mnemonics, amounts, and memos via modal coordinator", () => {
    const { runtime } = createStubWalletRuntime({ initialized: false, balanceSats: 0 })
    const longBolt11 = `lnbc1500n1p${"q".repeat(295)}`
    const wrappedBolt11 = `${longBolt11.slice(0, 100)}\n  ${longBolt11.slice(100, 200)}\r\n${longBolt11.slice(200)}`
    const mnemonic12 =
      "abandon abandon abandon abandon\nabandon abandon abandon abandon\tabandon abandon abandon about"

    // Test paste into import_mnemonic
    let state = createWalletModalState(runtime.getSnapshot(), "overview")
    state = reduceWalletModalKey(state, {
      name: "i",
      sequence: "i",
      ctrl: false,
      meta: false,
      shift: false
    }).state
    expect(state.activeInput).toBe("import_mnemonic")
    const pastedMnemonic = reduceWalletModalPaste(state, mnemonic12)
    expect(pastedMnemonic.result.handled).toBe(true)
    expect(pastedMnemonic.state.importMnemonicDraft).toBe(
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
    )

    // Test paste into receive_amount (digits only) & receive_memo
    let recState = createWalletModalState(runtime.getSnapshot(), "receive")
    recState = { ...recState, activeInput: "receive_amount" }
    recState = reduceWalletModalPaste(recState, "12,500 sats\n").state
    expect(recState.receiveAmountDraft).toBe("12500")
    recState = { ...recState, activeInput: "receive_memo" }
    recState = reduceWalletModalPaste(recState, "coffee\norder").state
    expect(recState.receiveMemoDraft).toBe("coffee order")

    // Test paste via ChatAppModalCoordinator.dispatchPaste into send_destination (300-char BOLT11)
    const coord = createChatAppModalCoordinator()
    const { descriptor } = createWalletModalDescriptor({
      initialState: {
        ...createWalletModalState(runtime.getSnapshot(), "send"),
        activeInput: "send_destination"
      },
      onChange: () => {},
      onAction: () => {}
    })
    coord.pushDescriptor(descriptor)
    const pasteOutcome = coord.dispatchPaste(wrappedBolt11)
    expect(pasteOutcome.handled).toBe(true)
    expect(descriptor.getState().sendDestinationDraft).toBe(longBolt11)
    expect(descriptor.getState().sendDestinationDraft.length).toBe(longBolt11.length)
  })

  it("cycles [s] confirmationSpeed on Send tab, resets pendingQuote on change, and pins quote ceilings on execute_send", async () => {
    const { runtime } = createStubWalletRuntime({ balanceSats: 100_000 })
    let state = createWalletModalState(runtime.getSnapshot(), "send")
    state = {
      ...state,
      sendDestinationDraft: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
      sendAmountDraft: "10000"
    }

    // Default speed is medium -> [s] -> fast -> [s] -> slow -> [s] -> medium
    expect(state.confirmationSpeed).toBe("medium")
    const rFast = reduceWalletModalKey(state, {
      name: "s",
      sequence: "s",
      ctrl: false,
      meta: false,
      shift: false
    })
    expect(rFast.state.confirmationSpeed).toBe("fast")

    // Quote with fast speed
    const prep = reduceWalletModalKey(rFast.state, {
      name: "return",
      sequence: "\r",
      ctrl: false,
      meta: false,
      shift: false
    })
    expect(prep.action).toEqual({
      type: "prepare_send",
      destination: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
      amountSats: 10_000,
      confirmationSpeed: "fast"
    })

    const quote = await runtime.prepareSend({
      destination: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
      amountSats: 10_000,
      confirmationSpeed: "fast",
      source: "user_tui"
    })
    const quotedState = { ...prep.state, pendingQuote: quote, busyMessage: undefined }

    // Confirming execute_send pins confirmationSpeed + maxApprovedTotalSats + maxApprovedFeeSats
    const exec = reduceWalletModalKey(quotedState, {
      name: "return",
      sequence: "\r",
      ctrl: false,
      meta: false,
      shift: false
    })
    expect(exec.action).toEqual({
      type: "execute_send",
      destination: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
      amountSats: 10_000,
      memo: undefined,
      confirmationSpeed: "fast",
      maxApprovedTotalSats: 10_900,
      maxApprovedFeeSats: 900
    })

    // Pressing [s] while pendingQuote is present cycles to slow AND resets pendingQuote
    const rSlow = reduceWalletModalKey(quotedState, {
      name: "s",
      sequence: "s",
      ctrl: false,
      meta: false,
      shift: false
    })
    expect(rSlow.state.confirmationSpeed).toBe("slow")
    expect(rSlow.state.pendingQuote).toBeUndefined()

    const rMed = reduceWalletModalKey(rSlow.state, {
      name: "s",
      sequence: "s",
      ctrl: false,
      meta: false,
      shift: false
    })
    expect(rMed.state.confirmationSpeed).toBe("medium")
  })

  it("renders uninitialized wallet modal without 'null' and renders 3-tier on-chain fee quote in OpenTUI", () => {
    const script = `
      import { BoxRenderable } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import {
        createInitialWalletModalSnapshot,
        createWalletModalState,
        renderWalletModal
      } from "./src/tui/modals/walletModal.ts"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"

      const setup = await createTestRenderer({ width: 110, height: 26 })
      try {
        const container = new BoxRenderable(setup.renderer, { width: "100%", flexDirection: "column" })
        setup.renderer.root.add(container)

        // 1. Uninitialized overview: must show "not initialized" and NEVER "null"
        const uninitSnap = createInitialWalletModalSnapshot()
        const uninitState = createWalletModalState(uninitSnap, "overview")
        renderWalletModal(setup.renderer, container, PSIONIC_DARK_THEME, uninitState)
        await setup.renderOnce()
        const uninitFrame = setup.captureCharFrame()
        if (uninitFrame.includes("null")) {
          throw new Error("Uninitialized wallet modal leaked 'null':\\n" + uninitFrame)
        }
        if (!uninitFrame.includes("not initialized")) {
          throw new Error("Uninitialized wallet modal missing 'not initialized':\\n" + uninitFrame)
        }

        // 2. Send tab with 3-tier onchainFeeQuote
        for (const child of [...container.getChildren()]) {
          container.remove(child)
          child.destroyRecursively()
        }
        const sendState = {
          ...createWalletModalState({ ...uninitSnap, initialized: true, storageBackend: "file", balanceSats: 50_000 }, "send"),
          sendDestinationDraft: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
          sendAmountDraft: "10000",
          confirmationSpeed: "fast",
          pendingQuote: {
            destination: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
            destinationKind: "bitcoin_onchain",
            amountSats: 10_000,
            feeSats: 900,
            totalSats: 10_900,
            isOnchain: true,
            confirmationSpeed: "fast",
            onchainFeeQuote: { fastSats: 900, mediumSats: 450, slowSats: 200 },
            policyEvaluation: {
              allowed: true,
              requiresInteractiveApproval: false,
              policy: uninitSnap.policy,
              spentLast24hSats: 0,
              remainingDailySats: 250_000
            }
          }
        }
        renderWalletModal(setup.renderer, container, PSIONIC_DARK_THEME, sendState)
        await setup.renderOnce()
        const sendFrame = setup.captureCharFrame()
        for (const needle of ["Speed", "fast 900", "medium 450", "slow 200", "10,900"]) {
          if (!sendFrame.includes(needle)) {
            throw new Error("Send tab frame missing '" + needle + "':\\n" + sendFrame)
          }
        }
      } finally {
        setup.renderer.destroy()
      }
    `
    const res = spawnSync("bun", ["-e", script], {
      cwd: APP_DIR,
      encoding: "utf8",
      timeout: 20_000
    })
    expect(res.status, `stderr:\n${res.stderr}\nstdout:\n${res.stdout}`).toBe(0)
  })

  it("watches state.json on disk inside createPsionicWalletRuntime so external balance updates sync without SQLite", async () => {
    const tmpWalletDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-wallet-watch-"))
    try {
      const statePath = path.join(tmpWalletDir, "state.json")
      writeCachedWalletStateSync(statePath, {
        schemaVersion: 1,
        initialized: true,
        network: "mainnet",
        balanceSats: 12_000,
        sparkAddress: "spark1watchtest",
        npub: "npub1watchtest",
        pubkeyHex: "11".repeat(32),
        storageBackend: "file",
        lastSyncedAtMs: 1_700_000_000_000
      })

      const rt = createPsionicWalletRuntime({
        config: { walletDir: tmpWalletDir, network: "mainnet", allowKeychain: false },
        stateWatchPollMs: 40
      })
      expect(rt.getSnapshot().balanceSats).toBe(12_000)

      const seenBalances: number[] = []
      const unsub = rt.subscribe((snap) => {
        seenBalances.push(snap.balanceSats)
      })

      writeCachedWalletStateSync(statePath, {
        schemaVersion: 1,
        initialized: true,
        network: "mainnet",
        balanceSats: 9_500,
        sparkAddress: "spark1watchtest",
        npub: "npub1watchtest",
        pubkeyHex: "11".repeat(32),
        storageBackend: "file",
        lastSyncedAtMs: 1_700_000_005_000
      })

      const deadline = Date.now() + 2_000
      while (!seenBalances.includes(9_500) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(seenBalances).toContain(9_500)
      expect(rt.getSnapshot().balanceSats).toBe(9_500)

      unsub()
      await rt.disconnect()
    } finally {
      fs.rmSync(tmpWalletDir, { recursive: true, force: true })
    }
  })

  it("roundtrips wallet endpoints over PsionicDaemonServer and live-syncs TUI proxy badge on daemon agent sends", async () => {
    const tmpDaemonDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-wallet-daemon-"))
    const { runtime: daemonRuntime, sentCalls, preparedCalls } = createStubWalletRuntime({
      balanceSats: 30_000,
      policy: {
        autoApproveMaxSats: 5_000,
        maxSingleSendSats: 100_000,
        dailySpendLimitSats: 250_000
      }
    })
    setPsionicWalletRuntimeForTesting(daemonRuntime)

    const server = new PsionicDaemonServer({
      daemonDir: tmpDaemonDir,
      port: 0,
      watchSkillsFs: false
    })
    const started = await server.start()
    try {
      // Unauthenticated request must be rejected with 401
      const unauth = await fetch(`${started.url}/api/wallet/status`)
      expect(unauth.status).toBe(401)

      const client = new PsionicDaemonClient({ url: started.url, token: started.token })
      const initialStatus = await client.getWalletStatus()
      expect(initialStatus.balanceSats).toBe(30_000)

      const proxied = createDaemonProxiedWalletRuntime(client, {
        initialSnapshot: initialStatus,
        pollFallbackMs: 0
      })
      const observedBalances: number[] = []
      const unsub = proxied.subscribe((snap) => {
        observedBalances.push(snap.balanceSats)
      })

      // Give SSE subscription a moment to connect
      await new Promise((r) => setTimeout(r, 100))

      // 1. Proxy prepareSend + send with confirmationSpeed + quote ceilings
      const quote = await proxied.prepareSend({
        destination: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
        amountSats: 4_000,
        confirmationSpeed: "fast"
      })
      expect(quote.feeSats).toBe(900)
      expect(quote.totalSats).toBe(4_900)
      expect(preparedCalls[0]?.confirmationSpeed).toBe("fast")

      const receipt = await proxied.send({
        destination: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
        amountSats: 4_000,
        confirmationSpeed: "fast",
        maxApprovedTotalSats: quote.totalSats,
        maxApprovedFeeSats: quote.feeSats
      })
      expect(receipt.balanceAfterSats).toBe(25_100)
      expect(sentCalls[0]?.maxApprovedTotalSats).toBe(4_900)
      expect(sentCalls[0]?.maxApprovedFeeSats).toBe(900)

      // 2. Agent wallet_send executing directly inside daemon pushes live SSE update to TUI proxy!
      const tools = createWalletWorkspaceTools({ getRuntime: () => daemonRuntime })
      const sendTool = tools.find((t) => t.name === "wallet_send")!
      const agentOut = await Effect.runPromise(
        sendTool.executeRaw(
          JSON.stringify({ destination: "lnbc10u1p0testinvoice", amount_sats: 1_000 }),
          { cwd: "/tmp", sessionId: "daemon-agent-test" } as Parameters<typeof sendTool.executeRaw>[1]
        )
      )
      expect(agentOut.ok).toBe(true)

      const deadline = Date.now() + 2_000
      while (!observedBalances.includes(24_095) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(observedBalances).toContain(24_095)
      expect(proxied.getSnapshot().balanceSats).toBe(24_095)
      expect(proxied.getBadgeText()).toBe("₿ 24,095 sats")

      // 3. Receive, listPayments, claimDeposits, and updatePolicy roundtrip through daemon
      const recv = await proxied.receive({ method: "lightning", amountSats: 500 })
      expect(recv.paymentRequest).toBe("lnbc10u1p0testinvoice")

      const payments = await proxied.listPayments(10)
      expect(payments).toHaveLength(1)

      const claimed = await proxied.claimDeposits()
      expect(claimed.claimedSats).toBe(5_000)

      proxied.updatePolicy({ autoApproveMaxSats: 2_500 })
      const polDeadline = Date.now() + 2_000
      while (daemonRuntime.getPolicy().autoApproveMaxSats !== 2_500 && Date.now() < polDeadline) {
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(daemonRuntime.getPolicy().autoApproveMaxSats).toBe(2_500)

      unsub()
      await proxied.disconnect()
    } finally {
      await server.stop()
      fs.rmSync(tmpDaemonDir, { recursive: true, force: true })
    }
  })

  it("supports terminal QR toggle, npub copy, overwrite guard, history filter + id copy, and psi wallet CLI", async () => {
    const mkKey = (name: string) => ({
      name,
      sequence: name.length === 1 ? name : "",
      ctrl: false,
      meta: false,
      shift: false
    })
    const qrLines = renderTerminalQrLines("sp1pgss88y6r3h6p0n2h5j8w3f4x6m9c0q2k5t7v8y1z3a5d7f9h2j4k6")
    expect(qrLines.length).toBeGreaterThan(10)
    expect(qrLines.every((l) => /^[█▀▄ ]+$/.test(l))).toBe(true)

    const { runtime } = createStubWalletRuntime({ balanceSats: 42_500 })
    let state = createWalletModalState(runtime.getSnapshot(), "overview")
    // [n] copies npub
    const copyNpub = reduceWalletModalKey(state, mkKey("n"))
    expect(copyNpub.action).toEqual({
      type: "copy",
      text: "npub1fhccvl4axeuvxj7testnpub",
      label: "npub"
    })

    // Overwrite guard: [f] dispatches force=true, [Esc] cancels guard without closing modal
    const armedOverwrite = { ...state, pendingOverwrite: { kind: "create" as const } }
    const cancelOverwrite = reduceWalletModalKey(armedOverwrite, mkKey("escape"))
    expect(cancelOverwrite.result.handled && cancelOverwrite.result.close).toBeFalsy()
    expect(cancelOverwrite.state.pendingOverwrite).toBeUndefined()
    const confirmOverwrite = reduceWalletModalKey(armedOverwrite, mkKey("f"))
    expect(confirmOverwrite.action).toEqual({ type: "init_create", force: true })

    // Receive [q] toggles QR visibility
    state = createWalletModalState(runtime.getSnapshot(), "receive")
    expect(state.showReceiveQr).toBe(true)
    const toggledQr = reduceWalletModalKey(state, mkKey("q"))
    expect(toggledQr.state.showReceiveQr).toBe(false)

    // History [f] filters and [y] copies selected payment reference
    const samplePayments: ReadonlyArray<WalletPaymentItem> = [
      { id: "pay-in-1", direction: "receive", status: "completed", amountSats: 5_000, feeSats: 0, timestamp: 1_700_000_000, method: "spark" },
      { id: "pay-out-2", direction: "send", status: "pending", amountSats: 2_000, feeSats: 50, timestamp: 1_700_000_100, method: "onchain", txId: "abc123txid" }
    ]
    expect(cycleHistoryFilter("all")).toBe("receive")
    expect(filterWalletPayments(samplePayments, "send")).toHaveLength(1)
    expect(filterWalletPayments(samplePayments, "pending")).toHaveLength(1)
    let histState = { ...createWalletModalState(runtime.getSnapshot(), "history"), payments: samplePayments }
    histState = reduceWalletModalKey(histState, mkKey("f")).state // receive
    histState = reduceWalletModalKey(histState, mkKey("f")).state // send
    expect(histState.historyFilter).toBe("send")
    const copyRef = reduceWalletModalKey(histState, mkKey("y"))
    expect(copyRef.action).toEqual({ type: "copy", text: "abc123txid", label: "txId" })

    // psi wallet CLI subcommands: status, receive --qr, send --dry-run, policy, deposits, history
    const runCliCapture = async (argv: ReadonlyArray<string>) => {
      let stdout = ""
      let stderr = ""
      const code = await runWalletCli(argv, {
        getRuntime: () => runtime,
        stdout: (c) => { stdout += c },
        stderr: (c) => { stderr += c },
        isTty: false
      })
      return { code, stdout, stderr }
    }

    const helpRes = await runCliCapture(["--help"])
    expect(helpRes.code).toBe(0)
    expect(helpRes.stdout).toContain("psionic-code wallet <subcommand>")

    const statusRes = await runCliCapture(["status", "--json"])
    expect(statusRes.code).toBe(0)
    expect(JSON.parse(statusRes.stdout).balanceSats).toBe(42_500)

    const recvQrRes = await runCliCapture(["receive", "--method", "lightning", "--amount", "1000", "--qr"])
    expect(recvQrRes.code).toBe(0)
    expect(recvQrRes.stdout).toContain("lnbc10u1p0testinvoice")
    expect(recvQrRes.stdout).toMatch(/[█▀▄]/)

    const drySendRes = await runCliCapture(["send", "lnbc10u1p0testinvoice", "--amount", "1000", "--dry-run", "--json"])
    expect(drySendRes.code).toBe(0)
    expect(JSON.parse(drySendRes.stdout).status).toBe("dry_run_quote")

    const unconfirmedSendRes = await runCliCapture(["send", "lnbc10u1p0testinvoice", "--amount", "1000"])
    expect(unconfirmedSendRes.code).toBe(2)
    expect(unconfirmedSendRes.stdout).toContain("--yes")

    const confirmedSendRes = await runCliCapture(["send", "lnbc10u1p0testinvoice", "--amount", "1000", "--yes", "--json"])
    expect(confirmedSendRes.code).toBe(0)
    expect(JSON.parse(confirmedSendRes.stdout).status).toBe("completed")

    const polRes = await runCliCapture(["policy", "--auto-approve", "5000", "--allow-onchain", "false", "--json"])
    expect(polRes.code).toBe(0)
    const polJson = JSON.parse(polRes.stdout)
    expect(polJson.policy.autoApproveMaxSats).toBe(5_000)
    expect(polJson.policy.allowOnchainWithdraw).toBe(false)

    const depRes = await runCliCapture(["deposits", "--claim", "--json"])
    expect(depRes.code).toBe(0)
    expect(JSON.parse(depRes.stdout).claimedSats).toBe(5_000)
  })
})
