import { describe, expect, it } from "vitest"
import {
  MeshWorkspaceView,
  WalletWorkspacePanel,
  classifyWalletDestination,
  cycleWalletPolicyTier,
  DEFAULT_WALLET_SPEND_POLICY_VIEW,
  encodeQrMatrix,
  evaluateSpendPolicyView,
  formatBtcEquivalent,
  formatCustodyBackendLabel,
  formatDestinationKindLabel,
  formatSats,
  formatSatsNumber,
  qrMatrixToSvgPath,
  validateImportPhrasePreview,
  WALLET_AUTO_APPROVE_TIERS
} from "../src/index.ts"
import { renderView } from "./darklit-helpers.ts"

describe("@openagentsinc/ui/wallet contracts and QR encoder", () => {
  it("classifies all 8 Bitcoin / Lightning / Spark destination kinds", () => {
    expect(classifyWalletDestination("lnbc10u1p0exampleinvoice")).toBe("bolt11")
    expect(classifyWalletDestination("lightning:LNBC2500N1P3EXAMPLE")).toBe("bolt11")
    expect(classifyWalletDestination("satoshi@openagents.com")).toBe("lightning_address")
    expect(classifyWalletDestination("lnurl1dp68gurn8ghj7mrww4exctn")).toBe("lnurl")
    expect(classifyWalletDestination("sp1pgss88y6r3h6p0n2h5j8w3f4x6m9")).toBe("spark_address")
    expect(classifyWalletDestination("spark:sp1pgss88y6r3h6p0n2h5j8w3f4x6m9")).toBe("spark_invoice")
    expect(classifyWalletDestination("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4")).toBe("bitcoin_onchain")
    expect(classifyWalletDestination("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa")).toBe("bitcoin_onchain")
    expect(classifyWalletDestination("bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.001")).toBe("bip21")
    expect(classifyWalletDestination("not-a-destination")).toBe("unknown")
    expect(classifyWalletDestination("   ")).toBe("unknown")
    expect(formatDestinationKindLabel("bolt11")).toBe("Lightning invoice")
    expect(formatDestinationKindLabel("spark_address")).toBe("Spark")
  })

  it("formats sats, BTC equivalents, and custody backend labels cleanly", () => {
    expect(formatSatsNumber(42_500)).toBe("42,500")
    expect(formatSats(42_500)).toBe("42,500 sats")
    expect(formatSats(-10)).toBe("0 sats")
    expect(formatBtcEquivalent(42_500)).toBe("0.00042500 BTC")
    expect(formatCustodyBackendLabel("keychain")).toBe("Keychain")
    expect(formatCustodyBackendLabel("file")).toBe("Encrypted file")
    expect(formatCustodyBackendLabel("env")).toBe("Env")
    expect(formatCustodyBackendLabel(null)).toBe("Not set")
    expect(cycleWalletPolicyTier(0, WALLET_AUTO_APPROVE_TIERS)).toBe(500)
    expect(cycleWalletPolicyTier(50_000, WALLET_AUTO_APPROVE_TIERS)).toBe(0)
  })

  it("evaluates agent spend policies and error codes identically to @openagentsinc/wallet", () => {
    const policy = {
      ...DEFAULT_WALLET_SPEND_POLICY_VIEW,
      autoApproveMaxSats: 1_000,
      maxSingleSendSats: 50_000,
      dailySpendLimitSats: 100_000,
      allowOnchainWithdraw: false
    }

    const autoApproved = evaluateSpendPolicyView({
      policy,
      spentLast24hSats: 0,
      amountSats: 500,
      feeSats: 10
    })
    expect(autoApproved.allowed).toBe(true)
    expect(autoApproved.requiresInteractiveApproval).toBe(false)

    const needsApproval = evaluateSpendPolicyView({
      policy,
      spentLast24hSats: 0,
      amountSats: 2_500,
      feeSats: 10
    })
    expect(needsApproval.allowed).toBe(true)
    expect(needsApproval.requiresInteractiveApproval).toBe(true)

    const onchainDenied = evaluateSpendPolicyView({
      policy,
      spentLast24hSats: 0,
      amountSats: 2_000,
      feeSats: 500,
      isOnchain: true
    })
    expect(onchainDenied.allowed).toBe(false)
    expect(onchainDenied.code).toBe("onchain_withdraw_disabled")

    const singleDenied = evaluateSpendPolicyView({
      policy,
      spentLast24hSats: 0,
      amountSats: 60_000,
      feeSats: 100
    })
    expect(singleDenied.allowed).toBe(false)
    expect(singleDenied.code).toBe("exceeds_single_send_limit")

    const dailyDenied = evaluateSpendPolicyView({
      policy,
      spentLast24hSats: 90_000,
      amountSats: 15_000,
      feeSats: 50
    })
    expect(dailyDenied.allowed).toBe(false)
    expect(dailyDenied.code).toBe("exceeds_daily_spend_limit")
    expect(dailyDenied.remainingDailySats).toBe(10_000)
  })

  it("validates 12/24-word recovery phrases and produces deterministic npub previews", () => {
    const valid12 =
      "abandon ability able about above absent absorb abstract absurd abuse access accident"
    const res = validateImportPhrasePreview(valid12)
    expect(res.count).toBe(12)
    expect(res.validCount).toBe(true)
    expect(res.invalidWords).toEqual([])
    expect(res.derivedNpubPreview).toMatch(/^npub1[a-z0-9]{58}$/)
    expect(validateImportPhrasePreview(valid12).derivedNpubPreview).toBe(res.derivedNpubPreview)

    const bad = validateImportPhrasePreview("abandon 12345 bad!word")
    expect(bad.validCount).toBe(false)
    expect(bad.invalidWords).toEqual(["12345", "bad!word"])
    expect(bad.derivedNpubPreview).toBeNull()
  })

  it("encodes deterministic ISO/IEC 18004 QR matrices and crisp SVG paths", () => {
    const sparkAddr = "sp1pgss88y6r3h6p0n2h5j8w3f4x6m9c0q2k5t7v8y1z3a5d7f9h2j4k6"
    const m1 = encodeQrMatrix(sparkAddr)
    const m2 = encodeQrMatrix(sparkAddr)
    expect(m1).toEqual(m2)
    expect(m1.size).toBe(m1.version * 4 + 17)
    expect(m1.modules.length).toBe(m1.size)
    // Top-left 7x7 finder outer ring corners are dark, inner ring at (1,1) is light, core (3,3) is dark
    expect(m1.modules[0]![0]).toBe(true)
    expect(m1.modules[0]![6]).toBe(true)
    expect(m1.modules[1]![1]).toBe(false)
    expect(m1.modules[3]![3]).toBe(true)
    // Dark module at (size - 8, 8)
    expect(m1.modules[m1.size - 8]![8]).toBe(true)

    const { viewBoxSize, pathD } = qrMatrixToSvgPath(m1)
    expect(viewBoxSize).toBe(m1.size + 8)
    expect(pathD.startsWith("M")).toBe(true)

    // Longer BOLT11 invoice scales up cleanly to a higher QR version
    const bolt11 = `lnbc2500n1p3${"q".repeat(180)}`
    const boltMatrix = encodeQrMatrix(bolt11)
    expect(boltMatrix.version).toBeGreaterThan(m1.version)
  })

  it("mounts WalletWorkspacePanel cleanly inside MeshWorkspaceView opt-in walletSlot", async () => {
    const html = await renderView((h) =>
      MeshWorkspaceView(h, {
        authenticated: true,
        tab: "wallet",
        onlineNodes: 148,
        balanceCents: 2450,
        earning: true,
        overview: {
          onlineNodes: 148,
          seededModels: 23,
          supportedModels: []
        },
        walletSlot: WalletWorkspacePanel(h, {
          key: "opt-in-wallet",
          props: {
            status: {
              initialized: true,
              connected: true,
              network: "mainnet",
              balanceSats: 42_500,
              sparkAddress: "sp1pgss88y6r3h6p0n2h5j8w3f4x6m9c0q2k5t7v8y1z3a5d7f9h2j4k6",
              npub: "npub1openagentswallet9z4q6w8e2r5t7y1u3i9o0p2a4s6d8f0g2h4j6k8",
              pubkeyHex: "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0",
              storageBackend: "keychain",
              lastSyncedAtMs: 1_797_792_000_000,
              policy: DEFAULT_WALLET_SPEND_POLICY_VIEW,
              spentLast24hSats: 12_500,
              remainingDailySats: 237_500
            },
            testId: "opt-in-wallet-panel"
          }
        })
      })
    )

    expect(html).toContain('data-testid="mesh-workspace-nav-wallet"')
    expect(html).toContain('data-testid="opt-in-wallet-panel"')
    expect(html).toContain("42,500 sats")
  })
})
