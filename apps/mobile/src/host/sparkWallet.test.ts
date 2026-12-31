import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BalanceGlitchGuard,
  classifyPaymentDestination,
  connectWallet,
  createLightningInvoice,
  createNewWallet,
  DEFAULT_BREEZ_SPARK_API_KEY,
  describeSeedSourceSlot,
  formatBtc,
  formatRelativeTimestamp,
  formatSats,
  getSparkBalanceGlitchGuard,
  importMnemonicAndConnect,
  listPayments,
  markSparkWalletWithdrewAll,
  normalizeMnemonicPhrase,
  prepareSendPayment,
  probeSeedStatus,
  resetSparkWalletGuards,
  revealMnemonicForBackup,
  sendPayment,
  setNativeSparkWalletBridge,
  syncAndGetBalance,
  truncateAddress,
  validateMnemonicFormat,
  type OASparkWalletNativeBridge,
} from "./sparkWallet.ts";

const VALID_MOCK_BOLT11 = "lnbc5000n1p3q2w4e5r6t7y8u9p0";

function createMockBridge(
  overrides: Partial<OASparkWalletNativeBridge> = {},
): OASparkWalletNativeBridge {
  return {
    probeSeedStatus: vi.fn(() =>
      JSON.stringify({
        hasSeed: true,
        sourceSlot: "com.openagents.app.spark/seed-v1",
        recoveredFromSlot: "com.openagents.app.spark/seed-v1",
        encoding: "raw-entropy-16b",
        slotCountChecked: 11,
        slotsChecked: 11,
      }),
    ),
    connectWallet: vi.fn(async () =>
      JSON.stringify({
        ok: true,
        balanceSats: 42_500,
        sparkAddress: "sp1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
        btcAddress: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
        identityPubkey: "02abcdef0123456789",
        sourceSlot: "com.openagents.app.spark/seed-v1",
      }),
    ),
    createNewWallet: vi.fn(async () =>
      JSON.stringify({
        ok: false,
        error: "Refusing to create a new wallet: existing seed found in com.openagents.app.spark/seed-v1.",
      }),
    ),
    importMnemonicAndConnect: vi.fn(async () =>
      JSON.stringify({
        ok: true,
        balanceSats: 0,
        sparkAddress: "sp1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
        btcAddress: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
        identityPubkey: "02deadbeef",
        sourceSlot: "com.openagents.app.spark/seed-v1",
      }),
    ),
    syncAndGetBalance: vi.fn(async () =>
      JSON.stringify({
        ok: true,
        balanceSats: 42_500,
        pendingReceiveSats: 1_000,
        pendingSendSats: 0,
        sparkAddress: "sp1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
        btcAddress: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
        syncedAtMs: 1_767_100_000_000,
      }),
    ),
    createLightningInvoice: vi.fn(async () =>
      JSON.stringify({
        ok: true,
        invoice: VALID_MOCK_BOLT11,
        feeSats: 0,
      }),
    ),
    prepareSendPayment: vi.fn(async () =>
      JSON.stringify({
        ok: true,
        kind: "bolt11",
        amountSats: 500,
        feeSats: 2,
        displayDestination: VALID_MOCK_BOLT11,
      }),
    ),
    sendPayment: vi.fn(async () =>
      JSON.stringify({
        ok: true,
        paymentId: "550e8400-e29b-41d4-a716-446655440000",
        status: "completed",
        amountSats: 500,
        feeSats: 2,
      }),
    ),
    listPayments: vi.fn(async () =>
      JSON.stringify([
        {
          id: "pay-1",
          direction: "receive",
          status: "completed",
          amountSats: 42_500,
          feesSats: 0,
          timestampSec: 1_767_099_000,
          description: "Initial Spark deposit",
          paymentType: "spark",
        },
        {
          id: "pay-2",
          direction: "send",
          status: "pending",
          amountSats: 500,
          feesSats: 2,
          timestampSec: 1_767_099_900,
          description: "Coffee",
          paymentType: "lightning",
        },
      ]),
    ),
    revealMnemonicForBackup: vi.fn(
      () => "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    ),
    ...overrides,
  };
}

afterEach(() => {
  setNativeSparkWalletBridge(null);
});

describe("sparkWallet constants & formatters", () => {
  it("exports the canonical OpenAgents Breez Spark X.509 API key", () => {
    expect(DEFAULT_BREEZ_SPARK_API_KEY.startsWith("MIIBfjCCATCgAwIBAgIHPYzgGw0A")).toBe(true);
    expect(DEFAULT_BREEZ_SPARK_API_KEY.length).toBeGreaterThan(400);
  });

  it("formats sats and BTC accurately", () => {
    expect(formatSats(0)).toBe("0 sats");
    expect(formatSats(42_500)).toBe("42,500 sats");
    expect(formatSats(100_000_000)).toBe("100,000,000 sats");
    expect(formatSats(-10)).toBe("0 sats");

    expect(formatBtc(0)).toBe("0.00000000 BTC");
    expect(formatBtc(42_500)).toBe("0.00042500 BTC");
    expect(formatBtc(100_000_000)).toBe("1.00000000 BTC");
    expect(formatBtc(123_456_789)).toBe("1.23456789 BTC");
  });

  it("truncates long addresses and formats relative timestamps", () => {
    expect(truncateAddress("short")).toBe("short");
    expect(
      truncateAddress("sp1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk", 10, 8),
    ).toBe("sp1pgssy68…6wetzhxk");

    const now = 1_767_100_000;
    expect(formatRelativeTimestamp(now - 20, now)).toBe("Just now");
    expect(formatRelativeTimestamp(now - 180, now)).toBe("3m ago");
    expect(formatRelativeTimestamp(now - 7_200, now)).toBe("2h ago");
    expect(formatRelativeTimestamp(now - 172_800, now)).toBe("2d ago");
  });

  it("describes historical Keychain and Android KeyStore recovery slots", () => {
    expect(describeSeedSourceSlot("com.openagents.app.spark/seed-v1")).toContain(
      "com.openagents.app.spark",
    );
    expect(describeSeedSourceSlot("com.openagents.app.spark-v1/spark-v1-key.bin")).toContain(
      "legacy spark-v1",
    );
  });
});

describe("BIP-39 mnemonic format helpers", () => {
  it("normalizes whitespace and casing", () => {
    expect(normalizeMnemonicPhrase("  ABANDON   Ability \n  ABLE  ")).toBe("abandon ability able");
  });

  it("accepts 12-word and 24-word lowercase phrases and rejects invalid counts/tokens", () => {
    const valid12 =
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    expect(validateMnemonicFormat(valid12)).toEqual({
      valid: true,
      normalized: valid12,
      wordCount: 12,
    });

    const valid24 = new Array(24).fill("abandon").join(" ");
    expect(validateMnemonicFormat(valid24).valid).toBe(true);

    expect(validateMnemonicFormat("abandon ability").valid).toBe(false);
    expect(validateMnemonicFormat("abandon 12345 " + new Array(10).fill("able").join(" ")).valid).toBe(
      false,
    );
    expect(validateMnemonicFormat("").valid).toBe(false);
  });
});

describe("classifyPaymentDestination", () => {
  it("classifies BOLT11, Spark, LNURL, Lightning Address, and Bitcoin L1 destinations", () => {
    const bolt11WithAmount = classifyPaymentDestination("lightning:lnbc500n1p3xyz123456");
    expect(bolt11WithAmount.kind).toBe("bolt11");
    expect(bolt11WithAmount.requiresAmount).toBe(false);
    expect(bolt11WithAmount.normalized).toBe("lnbc500n1p3xyz123456");

    const bolt11Amountless = classifyPaymentDestination("lnbc1p3xyz123456");
    expect(bolt11Amountless.kind).toBe("bolt11");
    expect(bolt11Amountless.requiresAmount).toBe(true);

    const spark = classifyPaymentDestination(
      "sp1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
    );
    expect(spark.kind).toBe("spark");
    expect(spark.requiresAmount).toBe(true);

    const lnAddr = classifyPaymentDestination("Chris@OpenAgents.com");
    expect(lnAddr.kind).toBe("lightning_address");
    expect(lnAddr.normalized).toBe("chris@openagents.com");
    expect(lnAddr.requiresAmount).toBe(true);

    const lnurl = classifyPaymentDestination("lnurl1dp68gurn8ghj7mrww4exctnxd9h8vmmv");
    expect(lnurl.kind).toBe("lnurl");

    const btc = classifyPaymentDestination("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4");
    expect(btc.kind).toBe("bitcoin");
    expect(btc.requiresAmount).toBe(true);

    const bip21 = classifyPaymentDestination(
      "bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.001",
    );
    expect(bip21.kind).toBe("bitcoin");
    expect(bip21.requiresAmount).toBe(false);
  });

  it("blocks non-Bitcoin destinations (EVM, Solana, stablecoins, Cashu)", () => {
    expect(
      classifyPaymentDestination("0x742d35Cc6634C0532925a3b844Bc454e4438f44e").kind,
    ).toBe("unsupported");
    expect(classifyPaymentDestination("ethereum:0x1234").kind).toBe("unsupported");
    expect(classifyPaymentDestination("cashuAeyJ0b2tlbiI6W119").kind).toBe("unsupported");
    expect(classifyPaymentDestination("send usdc on solana").kind).toBe("unsupported");
  });
});

describe("OASparkWallet native bridge wrappers", () => {
  it("probes recovered Keychain seed status without exposing any mnemonic", () => {
    const bridge = createMockBridge();
    setNativeSparkWalletBridge(bridge);

    const status = probeSeedStatus();
    expect(status.hasSeed).toBe(true);
    expect(status.sourceSlot).toBe("com.openagents.app.spark/seed-v1");
    expect(status.recoveredFromSlot).toBe("com.openagents.app.spark/seed-v1");
    expect(status.slotCountChecked).toBe(11);
  });

  it("connects with DEFAULT_BREEZ_SPARK_API_KEY and mainnet by default", async () => {
    const bridge = createMockBridge();
    setNativeSparkWalletBridge(bridge);

    const res = await connectWallet();
    expect(bridge.connectWallet).toHaveBeenCalledWith(DEFAULT_BREEZ_SPARK_API_KEY, "mainnet");
    expect(res.ok).toBe(true);
    expect(res.balanceSats).toBe(42_500);
    expect(res.sparkAddress.startsWith("sp1")).toBe(true);
    expect(res.btcAddress.startsWith("bc1")).toBe(true);
  });

  it("propagates non-destructive refusal when createNewWallet sees an existing seed", async () => {
    const bridge = createMockBridge();
    setNativeSparkWalletBridge(bridge);

    const res = await createNewWallet();
    expect(res.ok).toBe(false);
    expect(res.error).toContain("Refusing to create a new wallet");
  });

  it("validates mnemonic before calling native importMnemonicAndConnect", async () => {
    const bridge = createMockBridge();
    setNativeSparkWalletBridge(bridge);

    const bad = await importMnemonicAndConnect("not enough words");
    expect(bad.ok).toBe(false);
    expect(bridge.importMnemonicAndConnect).not.toHaveBeenCalled();

    const goodPhrase =
      "Abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    const good = await importMnemonicAndConnect(goodPhrase);
    expect(good.ok).toBe(true);
    expect(bridge.importMnemonicAndConnect).toHaveBeenCalledWith(
      goodPhrase.toLowerCase(),
      DEFAULT_BREEZ_SPARK_API_KEY,
      "mainnet",
    );
  });

  it("syncs balance, creates Lightning invoices, prepares & sends payments, lists history, and reveals backup", async () => {
    const bridge = createMockBridge();
    setNativeSparkWalletBridge(bridge);

    const bal = await syncAndGetBalance();
    expect(bal.ok).toBe(true);
    expect(bal.balanceSats).toBe(42_500);
    expect(bal.pendingReceiveSats).toBe(1_000);

    const inv = await createLightningInvoice(500, "Test invoice");
    expect(inv.ok).toBe(true);
    expect(inv.invoice).toBe(VALID_MOCK_BOLT11);
    expect(bridge.createLightningInvoice).toHaveBeenCalledWith(500, "Test invoice");

    const quote = await prepareSendPayment(`lightning:${VALID_MOCK_BOLT11}`, 0);
    expect(quote.ok).toBe(true);
    expect(quote.amountSats).toBe(500);
    expect(quote.feeSats).toBe(2);
    expect(quote.totalSats).toBe(502);

    const blockedQuote = await prepareSendPayment("0x742d35Cc6634C0532925a3b844Bc454e4438f44e", 100);
    expect(blockedQuote.ok).toBe(false);
    expect(blockedQuote.kind).toBe("unsupported");

    const sent = await sendPayment(VALID_MOCK_BOLT11, 500);
    expect(sent.ok).toBe(true);
    expect(sent.status).toBe("completed");
    expect(sent.paymentId).toBe("550e8400-e29b-41d4-a716-446655440000");

    const payments = await listPayments(25);
    expect(payments).toHaveLength(2);
    expect(payments[0]?.direction).toBe("receive");
    expect(payments[1]?.status).toBe("pending");

    expect(revealMnemonicForBackup().split(" ")).toHaveLength(12);
  });

  it("fails closed when native bridge is not registered", async () => {
    expect(probeSeedStatus()).toEqual({ hasSeed: false, slotCountChecked: 0, slotsChecked: 0 });
    expect((await connectWallet()).ok).toBe(false);
    expect((await syncAndGetBalance()).ok).toBe(false);
    expect((await createLightningInvoice(100)).ok).toBe(false);
    expect(await listPayments()).toEqual([]);
    expect(revealMnemonicForBackup()).toBe("");
  });
});

describe("BalanceGlitchGuard (keptBalanceSats / withdrewAllAt)", () => {
  it("preserves keptBalanceSats on transient 0 and updates cleanly on non-zero balances", () => {
    let clock = 1_000_000;
    const guard = new BalanceGlitchGuard({ withdrawAllGraceMs: 60_000, now: () => clock });

    // Initial 0 before any balance was seen is accepted cleanly
    expect(guard.observe(0)).toEqual({
      balanceSats: 0,
      rawBalanceSats: 0,
      isBalanceStale: false,
    });

    // Non-zero balance updates keptBalanceSats
    expect(guard.observe(42_500)).toEqual({
      balanceSats: 42_500,
      rawBalanceSats: 42_500,
      isBalanceStale: false,
    });
    expect(guard.getSnapshot()).toEqual({ keptBalanceSats: 42_500, withdrewAllAt: null });

    // Transient 0 glitch preserves keptBalanceSats for display and marks stale
    clock += 5_000;
    expect(guard.observe(0)).toEqual({
      balanceSats: 42_500,
      rawBalanceSats: 0,
      isBalanceStale: true,
    });

    // Recovery to a new non-zero balance clears stale flag and updates keptBalanceSats
    clock += 5_000;
    expect(guard.observe(38_000)).toEqual({
      balanceSats: 38_000,
      rawBalanceSats: 38_000,
      isBalanceStale: false,
    });
    expect(guard.getSnapshot()).toEqual({ keptBalanceSats: 38_000, withdrewAllAt: null });
  });

  it("clears keptBalanceSats on markWithdrewAll() and reset()", () => {
    let clock = 2_000_000;
    const guard = new BalanceGlitchGuard({ withdrawAllGraceMs: 60_000, now: () => clock });

    guard.observe(50_000);
    guard.markWithdrewAll();
    expect(guard.getSnapshot()).toEqual({ keptBalanceSats: 0, withdrewAllAt: 2_000_000 });

    // Zero balance right after withdrawAll is accepted cleanly (not stale)
    clock += 10_000;
    expect(guard.observe(0)).toEqual({
      balanceSats: 0,
      rawBalanceSats: 0,
      isBalanceStale: false,
    });

    // New deposit restores tracking, and reset() wipes state cleanly
    guard.observe(12_000);
    expect(guard.getSnapshot().keptBalanceSats).toBe(12_000);
    guard.reset();
    expect(guard.getSnapshot()).toEqual({ keptBalanceSats: 0, withdrewAllAt: null });
    expect(guard.observe(0)).toEqual({
      balanceSats: 0,
      rawBalanceSats: 0,
      isBalanceStale: false,
    });
  });

  it("wires BalanceGlitchGuard into connectWallet, syncAndGetBalance, and full-balance sends", async () => {
    let reportedBalance = 42_500;
    const bridge = createMockBridge({
      syncAndGetBalance: vi.fn(async () =>
        JSON.stringify({
          ok: true,
          balanceSats: reportedBalance,
          pendingReceiveSats: 0,
          pendingSendSats: 0,
          sparkAddress: "sp1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
          btcAddress: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
          syncedAtMs: 1_767_100_000_000,
        }),
      ),
    });
    setNativeSparkWalletBridge(bridge);

    const conn = await connectWallet();
    expect(conn.balanceSats).toBe(42_500);
    expect(conn.isBalanceStale).toBe(false);

    // Simulate transient 0-sat sync glitch
    reportedBalance = 0;
    const glitched = await syncAndGetBalance();
    expect(glitched.ok).toBe(true);
    expect(glitched.balanceSats).toBe(42_500);
    expect(glitched.rawBalanceSats).toBe(0);
    expect(glitched.isBalanceStale).toBe(true);

    // Explicit withdrawAll allows 0-sat sync cleanly
    markSparkWalletWithdrewAll();
    const afterWithdraw = await syncAndGetBalance();
    expect(afterWithdraw.balanceSats).toBe(0);
    expect(afterWithdraw.isBalanceStale).toBe(false);

    // Restore balance then reset guards
    reportedBalance = 20_000;
    await syncAndGetBalance();
    expect(getSparkBalanceGlitchGuard().getSnapshot().keptBalanceSats).toBe(20_000);
    resetSparkWalletGuards();
    expect(getSparkBalanceGlitchGuard().getSnapshot().keptBalanceSats).toBe(0);
  });
});

describe("SparkSendIdempotencyGuard double-tap protection in sendPayment", () => {
  it("deduplicates concurrent in-flight double-taps and rapid sequential double-taps", async () => {
    let releaseFirstSend: (() => void) | undefined;
    const sendSpy = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          releaseFirstSend = () =>
            resolve(
              JSON.stringify({
                ok: true,
                paymentId: "pay-dedupe-1",
                status: "completed",
                amountSats: 1_000,
                feeSats: 2,
              }),
            );
        }),
    );
    const bridge = createMockBridge({ sendPayment: sendSpy });
    setNativeSparkWalletBridge(bridge);

    // Fire two concurrent taps for the exact same (destination, amountSats)
    const firstPromise = sendPayment(VALID_MOCK_BOLT11, 1_000);
    const secondResult = await sendPayment(VALID_MOCK_BOLT11, 1_000);

    expect(secondResult.ok).toBe(false);
    expect(secondResult.duplicateBlocked).toBe(true);
    expect(secondResult.error).toContain("already in progress");
    expect(sendSpy).toHaveBeenCalledTimes(1);

    // Resolve the first send
    releaseFirstSend!();
    const firstResult = await firstPromise;
    expect(firstResult.ok).toBe(true);
    expect(firstResult.paymentId).toBe("pay-dedupe-1");
    expect(firstResult.idempotencyKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );

    // Immediate post-completion double-tap is also blocked
    const thirdResult = await sendPayment(VALID_MOCK_BOLT11, 1_000);
    expect(thirdResult.ok).toBe(false);
    expect(thirdResult.duplicateBlocked).toBe(true);
    expect(thirdResult.error).toContain("Duplicate payment blocked");
    expect(sendSpy).toHaveBeenCalledTimes(1);

    // A different amount or explicit clientNonce is allowed
    const differentAmountSpy = vi.fn(async () =>
      JSON.stringify({
        ok: true,
        paymentId: "pay-dedupe-2",
        status: "completed",
        amountSats: 2_000,
        feeSats: 2,
      }),
    );
    bridge.sendPayment = differentAmountSpy;
    const fourthResult = await sendPayment(VALID_MOCK_BOLT11, 2_000);
    expect(fourthResult.ok).toBe(true);
    expect(differentAmountSpy).toHaveBeenCalledTimes(1);
  });

  it("releases the idempotency lock when a send fails so the user can retry", async () => {
    const sendSpy = vi
      .fn()
      .mockResolvedValueOnce(
        JSON.stringify({
          ok: false,
          error: "Temporary routing failure",
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          ok: true,
          paymentId: "pay-retry-ok",
          status: "completed",
          amountSats: 750,
          feeSats: 1,
        }),
      );
    setNativeSparkWalletBridge(createMockBridge({ sendPayment: sendSpy }));

    const failed = await sendPayment(VALID_MOCK_BOLT11, 750);
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain("Temporary routing failure");

    const retried = await sendPayment(VALID_MOCK_BOLT11, 750);
    expect(retried.ok).toBe(true);
    expect(retried.paymentId).toBe("pay-retry-ok");
    expect(sendSpy).toHaveBeenCalledTimes(2);
  });
});

describe("Strict destination validation via parsePaymentDestination", () => {
  it("fails closed on unsafe URI schemes and malformed destinations before invoking native bridge", async () => {
    const bridge = createMockBridge();
    setNativeSparkWalletBridge(bridge);

    const unsafeDestinations = [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<script>alert(1)</script>",
      "https://evil.example/pay",
      "lightning:lightning:lnbc5000n1p3q2w4e5r6t7y8u9p0",
      "bc1not-a-valid-bech32-address!",
      "sp1short",
      "   ",
      "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4\nmalicious",
    ];

    for (const dest of unsafeDestinations) {
      const quote = await prepareSendPayment(dest, 500);
      expect(quote.ok).toBe(false);
      expect(quote.error).toBeTruthy();

      const sent = await sendPayment(dest, 500);
      expect(sent.ok).toBe(false);
      expect(sent.status).toBe("failed");
      expect(sent.error).toBeTruthy();
    }

    expect(bridge.prepareSendPayment).not.toHaveBeenCalled();
    expect(bridge.sendPayment).not.toHaveBeenCalled();
  });
});
