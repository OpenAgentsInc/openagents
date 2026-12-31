import { describe, expect, it, vi } from "vitest";
import {
  applyAmountKey,
  btcStringToSats,
  clampSatsToMax,
  createAmountInputState,
  MAX_BITCOIN_SATS,
  parseSatsInput,
  satsToBtcString,
  toggleAmountInputUnit,
} from "./amountInput.ts";
import {
  formatBtc,
  formatFiatFromSats,
  formatMoneyDisplay,
  formatSats,
} from "./moneyFormat.ts";
import { parsePaymentDestination } from "./scannerParse.ts";
import {
  buildSparkSendKey,
  sha256Hex,
  SparkSendIdempotencyGuard,
} from "./sparkSendKey.ts";

// ---------------------------------------------------------------------------
// 1. amountInput.ts
// ---------------------------------------------------------------------------

describe("wallet/amountInput", () => {
  it("converts BTC strings to exact satoshis without IEEE-754 floating-point drift", () => {
    // Classic floating-point traps: 0.1 + 0.2, 0.29, 0.00000001, 21_000_000
    expect(btcStringToSats("0.1")).toBe(10_000_000);
    expect(btcStringToSats("0.2")).toBe(20_000_000);
    expect((btcStringToSats("0.1") ?? 0) + (btcStringToSats("0.2") ?? 0)).toBe(30_000_000);
    expect(btcStringToSats("0.29")).toBe(29_000_000);
    expect(btcStringToSats("0.00000001")).toBe(1);
    expect(btcStringToSats("1.23456789")).toBe(123_456_789);
    expect(btcStringToSats("21000000")).toBe(MAX_BITCOIN_SATS);
    expect(btcStringToSats(".5")).toBe(50_000_000);
    expect(btcStringToSats("0.")).toBe(0);
    expect(btcStringToSats("0")).toBe(0);
  });

  it("rejects malformed, negative, >8 decimal, and >21M BTC strings", () => {
    expect(btcStringToSats("")).toBeNull();
    expect(btcStringToSats("-0.01")).toBeNull();
    expect(btcStringToSats("0.000000001")).toBeNull(); // 9 decimals
    expect(btcStringToSats("21000000.00000001")).toBeNull();
    expect(btcStringToSats("1e-5")).toBeNull();
    expect(btcStringToSats("1.2.3")).toBeNull();
    expect(btcStringToSats("abc")).toBeNull();
  });

  it("converts satoshis to exact BTC strings with optional trailing-zero trimming", () => {
    expect(satsToBtcString(0)).toBe("0.00000000");
    expect(satsToBtcString(1)).toBe("0.00000001");
    expect(satsToBtcString(125_000)).toBe("0.00125000");
    expect(satsToBtcString(125_000, { trimTrailingZeros: true })).toBe("0.00125");
    expect(satsToBtcString(100_000_000, { trimTrailingZeros: true })).toBe("1");
    expect(satsToBtcString(MAX_BITCOIN_SATS)).toBe("21000000.00000000");
    expect(satsToBtcString(-50)).toBe("0.00000000");
  });

  it("parses satoshi and BTC inputs and clamps cleanly", () => {
    expect(parseSatsInput("125,000")).toBe(125_000);
    expect(parseSatsInput("125 000")).toBe(125_000);
    expect(parseSatsInput("1_000_000")).toBe(1_000_000);
    expect(parseSatsInput("")).toBe(0);
    expect(parseSatsInput("12.5", "sats")).toBeNull();
    expect(parseSatsInput("-100", "sats")).toBeNull();
    expect(parseSatsInput("0.00125", "btc")).toBe(125_000);

    expect(clampSatsToMax(50_000, 10_000)).toBe(10_000);
    expect(clampSatsToMax(-5, 10_000)).toBe(0);
    expect(clampSatsToMax(Number.NaN, 10_000)).toBe(0);
    expect(clampSatsToMax(123.9, 10_000)).toBe(123);
  });

  it("reduces keypad presses cleanly in sats mode (leading zeros, 000, maxSats, backspace, clear)", () => {
    let s = createAmountInputState(0, "sats");
    s = applyAmountKey(s, "0");
    expect(s.raw).toBe("");
    expect(s.sats).toBe(0);

    // '.' is ignored in sats mode
    s = applyAmountKey(s, ".");
    expect(s.raw).toBe("");

    // '000' on empty is ignored
    s = applyAmountKey(s, "000");
    expect(s.raw).toBe("");

    s = applyAmountKey(s, "2");
    s = applyAmountKey(s, "5");
    s = applyAmountKey(s, "000");
    expect(s.raw).toBe("25000");
    expect(s.sats).toBe(25_000);

    // Respect maxSats without mutating value
    const capped = applyAmountKey(s, "000", { maxSats: 100_000 });
    expect(capped.sats).toBe(25_000);
    expect(capped.hitMax).toBe(true);

    s = applyAmountKey(s, "backspace");
    expect(s.sats).toBe(2_500);
    expect(s.hitMax).toBe(false);

    s = applyAmountKey(s, "clear");
    expect(s.raw).toBe("");
    expect(s.sats).toBe(0);
  });

  it("reduces keypad presses cleanly in btc mode and preserves exact sats across unit toggles", () => {
    let s = createAmountInputState(0, "btc");
    s = applyAmountKey(s, ".");
    expect(s.raw).toBe("0.");
    expect(s.sats).toBe(0);

    s = applyAmountKey(s, "delete");
    expect(s.raw).toBe("");

    s = applyAmountKey(s, ".");
    for (const d of ["0", "0", "0", "0", "0", "0", "0", "1", "9"] as const) {
      s = applyAmountKey(s, d);
    }
    // 9th decimal digit is ignored
    expect(s.raw).toBe("0.00000001");
    expect(s.sats).toBe(1);

    const asSats = toggleAmountInputUnit(s);
    expect(asSats.unit).toBe("sats");
    expect(asSats.sats).toBe(1);
    expect(asSats.raw).toBe("1");

    const backToBtc = toggleAmountInputUnit(asSats);
    expect(backToBtc.unit).toBe("btc");
    expect(backToBtc.sats).toBe(1);
    expect(backToBtc.raw).toBe("0.00000001");
  });
});

// ---------------------------------------------------------------------------
// 2. moneyFormat.ts
// ---------------------------------------------------------------------------

describe("wallet/moneyFormat", () => {
  it("formats sats with default and custom options", () => {
    expect(formatSats(0)).toBe("0 sats");
    expect(formatSats(125_000)).toBe("125,000 sats");
    expect(formatSats(100_000_000)).toBe("100,000,000 sats");
    expect(formatSats(-10)).toBe("0 sats");
    expect(formatSats(125_000, { separator: " " })).toBe("125 000 sats");
    expect(formatSats(125_000, { includeUnit: false })).toBe("125,000");
    expect(formatSats(125_000, { symbolPrefix: true, separator: " " })).toBe("₿ 125 000");
  });

  it("formats BTC with exact 8-decimal default and trimmed option", () => {
    expect(formatBtc(0)).toBe("0.00000000 BTC");
    expect(formatBtc(125_000)).toBe("0.00125000 BTC");
    expect(formatBtc(125_000, { trimTrailingZeros: true })).toBe("0.00125 BTC");
    expect(formatBtc(100_000_000, { trimTrailingZeros: true })).toBe("1 BTC");
    expect(formatBtc(123_456_789, { includeUnit: false })).toBe("1.23456789");
  });

  it("formats fiat accurately and falls back gracefully when no fiat rate is available", () => {
    expect(formatFiatFromSats(100_000_000, 100_000)).toBe("$100,000.00");
    expect(formatFiatFromSats(50_000, 100_000)).toBe("$50.00");
    expect(formatFiatFromSats(50_000, null)).toBeNull();
    expect(formatFiatFromSats(50_000, 0)).toBeNull();
    expect(formatFiatFromSats(50_000, -10)).toBeNull();
    expect(formatFiatFromSats(50_000, Number.NaN)).toBeNull();

    // Rate-less fallback when requesting fiat/usd: never shows $0.00
    const noRate = formatMoneyDisplay(125_000, { unit: "fiat", fiatRateUsd: null });
    expect(noRate.effectiveUnit).toBe("sats");
    expect(noRate.fiatAvailable).toBe(false);
    expect(noRate.primary).toBe("125,000 sats");
    expect(noRate.secondary).toBe("0.00125000 BTC");
    expect(noRate.primary).not.toContain("$");

    // With valid rate in usd mode
    const withRate = formatMoneyDisplay(100_000, { unit: "usd", fiatRateUsd: 90_000 });
    expect(withRate.effectiveUnit).toBe("usd");
    expect(withRate.fiatAvailable).toBe(true);
    expect(withRate.primary).toBe("$90.00");
    expect(withRate.secondary).toBe("100,000 sats");

    // BTC mode with valid rate shows BTC primary and USD secondary
    const btcWithRate = formatMoneyDisplay(100_000, {
      unit: "btc",
      fiatRateUsd: 90_000,
      trimBtcTrailingZeros: true,
    });
    expect(btcWithRate.primary).toBe("0.001 BTC");
    expect(btcWithRate.secondary).toBe("$90.00");

    // Privacy mask
    const hidden = formatMoneyDisplay(125_000, { unit: "sats", hideBalance: true });
    expect(hidden.primary).toBe("•••••");
    expect(hidden.secondary).toBe("Balance hidden");
  });
});

// ---------------------------------------------------------------------------
// 3. sparkSendKey.ts
// ---------------------------------------------------------------------------

describe("wallet/sparkSendKey", () => {
  it("computes standard NIST FIPS 180-4 SHA-256 test vectors in pure TS", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(
      sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    ).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  });

  it("builds deterministic RFC-9562 UUIDv8 keys resistant to field-boundary collisions", () => {
    const k1 = buildSparkSendKey({
      destination: "sp1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
      amountSats: 25_000,
      clientNonce: "tap-001",
    });
    const k2 = buildSparkSendKey({
      destination: "  sp1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk ",
      amountSats: 25_000,
      clientNonce: "tap-001",
    });
    const kDifferentAmount = buildSparkSendKey({
      destination: "sp1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
      amountSats: 25_001,
      clientNonce: "tap-001",
    });
    const kDifferentNonce = buildSparkSendKey({
      destination: "sp1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
      amountSats: 25_000,
      clientNonce: "tap-002",
    });

    expect(k1).toBe(k2);
    expect(k1).not.toBe(kDifferentAmount);
    expect(k1).not.toBe(kDifferentNonce);
    // Lowercase RFC-9562 UUIDv8 regex
    expect(k1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    // Length-prefixed canonical framing prevents "a|b" + "c" == "a" + "b|c" collisions
    const c1 = buildSparkSendKey({ destination: "a|b", amountSats: 100, clientNonce: "c" });
    const c2 = buildSparkSendKey({ destination: "a", amountSats: 100, clientNonce: "b|c" });
    expect(c1).not.toBe(c2);
  });

  it("blocks in-flight and recent-duplicate sends while allowing retries after failures or expiry", async () => {
    let clock = 1_000_000;
    const guard = new SparkSendIdempotencyGuard({
      dedupeWindowMs: 10_000,
      now: () => clock,
    });
    const key = buildSparkSendKey({
      destination: "chris@openagents.com",
      amountSats: 1_000,
      clientNonce: "nonce-1",
    });

    // 1. Acquire succeeds; concurrent second tap is rejected as in_flight
    expect(guard.acquire(key)).toEqual({ allowed: true, key });
    expect(guard.isInFlight(key)).toBe(true);
    expect(guard.acquire(key)).toEqual({ allowed: false, reason: "in_flight", key });

    // 2. Confirmed failure releases lock without blocking retry
    guard.complete(key, "failed");
    expect(guard.isInFlight(key)).toBe(false);
    expect(guard.wasRecentlySent(key)).toBe(false);
    expect(guard.acquire(key)).toEqual({ allowed: true, key });

    // 3. Confirmed success blocks accidental double-tap inside dedupeWindowMs
    guard.complete(key, "succeeded");
    expect(guard.wasRecentlySent(key)).toBe(true);
    clock += 3_000;
    const dup = guard.acquire(key);
    expect(dup.allowed).toBe(false);
    if (!dup.allowed) {
      expect(dup.reason).toBe("recent_duplicate");
      expect(dup.retryAfterMs).toBe(7_000);
    }

    // 4. After dedupeWindowMs expires, key is allowed again
    clock += 7_000;
    expect(guard.wasRecentlySent(key)).toBe(false);
    expect(guard.acquire(key)).toEqual({ allowed: true, key });
    guard.complete(key, "succeeded");

    // 5. runExclusive deduplicates concurrent calls and releases on throw
    const sendKey2 = buildSparkSendKey({
      destination: "chris@openagents.com",
      amountSats: 2_000,
      clientNonce: "nonce-2",
    });
    let resolveSend!: (val: string) => void;
    const sendFn = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveSend = resolve;
        }),
    );

    const firstPromise = guard.runExclusive(sendKey2, sendFn);
    const secondResult = await guard.runExclusive(sendKey2, sendFn);
    expect(secondResult).toEqual({ ok: false, key: sendKey2, reason: "in_flight" });
    expect(sendFn).toHaveBeenCalledTimes(1);

    resolveSend("pay-ok");
    expect(await firstPromise).toEqual({ ok: true, key: sendKey2, value: "pay-ok" });

    // Throwing releases lock so retry works
    const sendKey3 = buildSparkSendKey({
      destination: "chris@openagents.com",
      amountSats: 3_000,
      clientNonce: "nonce-3",
    });
    await expect(
      guard.runExclusive(sendKey3, async () => {
        throw new Error("network timeout");
      }),
    ).rejects.toThrow("network timeout");
    expect(guard.isInFlight(sendKey3)).toBe(false);
    expect(guard.wasRecentlySent(sendKey3)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 4. scannerParse.ts
// ---------------------------------------------------------------------------

describe("wallet/scannerParse", () => {
  it("parses raw and lightning:-prefixed BOLT11 invoices with exact embedded amounts", () => {
    const withAmount = parsePaymentDestination("lightning:lnbc500u1p3xyzqpzry9x8");
    expect(withAmount).toEqual({
      kind: "bolt11",
      invoice: "lnbc500u1p3xyzqpzry9x8",
      network: "mainnet",
      amountSats: 50_000,
      requiresAmount: false,
      raw: "lightning:lnbc500u1p3xyzqpzry9x8",
    });

    const milli = parsePaymentDestination("lntb25m1p3xyzqpzry9x8");
    expect(milli.kind).toBe("bolt11");
    if (milli.kind === "bolt11") {
      expect(milli.network).toBe("testnet");
      expect(milli.amountSats).toBe(2_500_000);
      expect(milli.requiresAmount).toBe(false);
    }

    const regtest = parsePaymentDestination("lnbcrt1p3xyzqpzry9x8");
    expect(regtest.kind).toBe("bolt11");
    if (regtest.kind === "bolt11") {
      expect(regtest.network).toBe("regtest");
      expect(regtest.amountSats).toBeUndefined();
      expect(regtest.requiresAmount).toBe(true);
    }
  });

  it("parses BIP-21 bitcoin: URIs with exact BTC->sats, label, message, and lightning fallback", () => {
    const bip21 = parsePaymentDestination(
      "bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.00125&label=OpenAgents+Treasury&message=Invoice+%2342&lightning=lnbc1250u1p3xyzqpzry9x8",
    );
    expect(bip21).toEqual({
      kind: "bitcoin",
      address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
      network: "mainnet",
      amountSats: 125_000,
      label: "OpenAgents Treasury",
      message: "Invoice #42",
      lightning: "lnbc1250u1p3xyzqpzry9x8",
      requiresAmount: false,
      raw: "bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.00125&label=OpenAgents+Treasury&message=Invoice+%2342&lightning=lnbc1250u1p3xyzqpzry9x8",
    });

    // Rejects malformed BIP-21 amounts cleanly
    const badAmount = parsePaymentDestination(
      "bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=-0.5",
    );
    expect(badAmount.kind).toBe("invalid");

    // Raw Bitcoin L1 address
    const rawBtc = parsePaymentDestination("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4");
    expect(rawBtc.kind).toBe("bitcoin");
    if (rawBtc.kind === "bitcoin") {
      expect(rawBtc.requiresAmount).toBe(true);
      expect(rawBtc.network).toBe("mainnet");
    }
  });

  it("parses Spark addresses, Lightning Addresses, and LNURLs", () => {
    const spMain = parsePaymentDestination(
      "sp1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
    );
    expect(spMain.kind).toBe("spark");
    if (spMain.kind === "spark") {
      expect(spMain.network).toBe("mainnet");
    }

    const spRegtest = parsePaymentDestination("sprt1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9");
    expect(spRegtest.kind).toBe("spark");
    if (spRegtest.kind === "spark") {
      expect(spRegtest.network).toBe("regtest");
    }

    const spTestnet = parsePaymentDestination("spt1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9");
    expect(spTestnet.kind).toBe("spark");
    if (spTestnet.kind === "spark") {
      expect(spTestnet.network).toBe("testnet");
    }

    const lnAddr = parsePaymentDestination("Chris@OpenAgents.com");
    expect(lnAddr).toEqual({
      kind: "lightning_address",
      address: "chris@openagents.com",
      username: "chris",
      domain: "openagents.com",
      requiresAmount: true,
      raw: "Chris@OpenAgents.com",
    });

    const lnurl = parsePaymentDestination("lnurl1dp68gurn8ghj7mrww4exctnxd9h8vmmv");
    expect(lnurl.kind).toBe("lnurl");
  });

  it("rejects unsafe URI schemes, non-Bitcoin assets, and nested scheme attacks cleanly", () => {
    const unsafeInputs = [
      "",
      "   ",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<script>alert(1)</script>",
      "https://evil.example/pay",
      "lightning:javascript:alert(1)",
      "lightning:lightning:lnbc1p3xyzqpzry9x8",
      "bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?lightning=javascript:alert(1)",
      "ethereum:0x742d35Cc6634C0532925a3b844Bc454e4438f44e",
      "0x742d35Cc6634C0532925a3b844Bc454e4438f44e",
      "cashuAeyJ0b2tlbiI6W119",
      "send usdc on solana",
      "not-a-valid-destination",
    ];

    for (const input of unsafeInputs) {
      const result = parsePaymentDestination(input);
      expect(result.kind).toBe("invalid");
      if (result.kind === "invalid") {
        expect(result.reason.length).toBeGreaterThan(0);
      }
    }
  });
});
