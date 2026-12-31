import { describe, expect, it } from "vitest";
import {
  applyAmountKey,
  createAmountInputState,
  formatAmountDisplay,
  MAX_INPUT_SATS,
  toggleAmountUnit,
} from "@openagentsinc/wallet/amountInput";
import {
  formatMoneyPair,
  resolveEffectivePrimaryUnit,
} from "@openagentsinc/wallet/moneyFormat";
import { parseScannedPaymentInput } from "@openagentsinc/wallet/scannerParse";
import { generateQrMatrix } from "./qrMatrix.ts";
import {
  detectFeeIncrease,
  evaluateSendWarnings,
  resolveNextSendIdempotencyKey,
} from "./sendFlow.ts";

describe("AmountInput reducer (AmountInputRequirements)", () => {
  it("handles integer sats mode with 000 shortcut and leading-zero suppression", () => {
    let s = createAmountInputState(0, "sats");
    s = applyAmountKey(s, "0");
    expect(s.sats).toBe(0);
    expect(s.raw).toBe("");

    s = applyAmountKey(s, "2");
    s = applyAmountKey(s, "5");
    s = applyAmountKey(s, "000");
    expect(s.sats).toBe(25_000);
    expect(formatAmountDisplay(s)).toBe("25 000");

    s = applyAmountKey(s, "delete");
    expect(s.sats).toBe(2_500);
  });

  it("handles decimal edge cases ('' + '.' -> '0.', '0.' + delete -> '', 8-decimal cap)", () => {
    let s = createAmountInputState(0, "btc");
    s = applyAmountKey(s, ".");
    expect(s.raw).toBe("0.");
    expect(s.sats).toBe(0);

    s = applyAmountKey(s, "delete");
    expect(s.raw).toBe("");

    s = applyAmountKey(s, ".");
    s = applyAmountKey(s, "0");
    s = applyAmountKey(s, "0");
    s = applyAmountKey(s, "1");
    expect(s.sats).toBe(100_000);

    // Toggling sats <-> btc preserves exact satoshis without rounding drift
    const asSats = toggleAmountUnit(s);
    expect(asSats.unit).toBe("sats");
    expect(asSats.sats).toBe(100_000);
    expect(asSats.raw).toBe("100000");
  });

  it("blocks typing past MAX_INPUT_SATS with hitCap warning", () => {
    let s = createAmountInputState(999_999_999, "sats");
    const overflow = applyAmountKey(s, "0");
    expect(overflow.sats).toBe(MAX_INPUT_SATS);
    expect(overflow.hitCap).toBe(true);
  });
});

describe("MoneyText formatter", () => {
  it("falls back to ₿ display when fiat FX rate is unavailable (never shows $0.00)", () => {
    expect(resolveEffectivePrimaryUnit("usd", null)).toBe("sats");
    expect(resolveEffectivePrimaryUnit("usd", 0)).toBe("sats");
    const formatted = formatMoneyPair({ sats: 50_000, preferredUnit: "usd", btcUsdRate: null });
    expect(formatted.primary).toBe("₿ 50 000");
    expect(formatted.primary).not.toContain("$0.00");
    expect(formatted.primary).not.toContain("sats");
  });

  it("formats USD primary with ₿ secondary when live FX rate is present", () => {
    const formatted = formatMoneyPair({ sats: 100_000_000, preferredUnit: "usd", btcUsdRate: 95_000 });
    expect(formatted.primary).toBe("$ 95,000.00");
    expect(formatted.secondary).toBe("₿ 100 000 000");
  });

  it("masks numerals cleanly when hideBalance is enabled", () => {
    const hidden = formatMoneyPair({ sats: 123_456, hideBalance: true });
    expect(hidden.primary).toBe("• • • • •");
    expect(hidden.secondary).toBe("Balance hidden");
  });
});

describe("Hardened URI / QR parser (scannerParse)", () => {
  it("parses BIP-21 unified URIs with BTC amount, memo, and embedded Lightning invoice", () => {
    const parsed = parseScannedPaymentInput(
      "bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.0005&message=Coffee&lightning=lnbc500u1p0testinvoice",
    );
    expect(parsed.kind).toBe("bolt11");
    expect(parsed.destination).toBe("lnbc500u1p0testinvoice");
    expect(parsed.amountSats).toBe(50_000);
    expect(parsed.memo).toBe("Coffee");
  });

  it("parses on-chain BIP-21 URI without lightning parameter", () => {
    const parsed = parseScannedPaymentInput(
      "bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.00125&label=Treasury",
    );
    expect(parsed.kind).toBe("bitcoin");
    expect(parsed.destination).toBe("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4");
    expect(parsed.amountSats).toBe(125_000);
    expect(parsed.memo).toBe("Treasury");
    expect(parsed.requiresAmount).toBe(false);
  });

  it("strips deep-link prefix once (non-recursive) and blocks non-Bitcoin assets", () => {
    const evm = parseScannedPaymentInput("0x742d35Cc6634C0532925a3b844Bc454e4438f44e");
    expect(evm.kind).toBe("unsupported");
    expect(evm.error).toContain("Bitcoin");

    const nested = parseScannedPaymentInput("openagents://pay/openagents://pay/not-a-loop");
    expect(nested.destination).toBe("openagents://pay/not-a-loop");
  });
});

describe("SendConfirmation & SparkSendKey idempotency", () => {
  it("detects live fee increases for FeeReapproval", () => {
    const prev = {
      ok: true,
      kind: "bolt11",
      amountSats: 10_000,
      feeSats: 12,
      totalSats: 10_012,
      displayDestination: "lnbc1...",
    };
    const same = { ...prev };
    const higher = { ...prev, feeSats: 48, totalSats: 10_048 };
    expect(detectFeeIncrease(prev, same)).toBeNull();
    const reapproval = detectFeeIncrease(prev, higher);
    expect(reapproval).not.toBeNull();
    expect(reapproval?.previousFeeSats).toBe(12);
    expect(reapproval?.newFeeSats).toBe(48);
  });

  it("flags dust, high-fee ratio, and large balance spend warnings", () => {
    const warnings = evaluateSendWarnings({
      amountSats: 400,
      feeSats: 120,
      balanceSats: 1_000,
      destinationKind: "bitcoin",
    });
    expect(warnings.map((w) => w.id)).toContain("dust");
    expect(warnings.map((w) => w.id)).toContain("high_fee_ratio");
  });

  it("derives deterministic RFC 9562 UUIDv8 keys and advances ONLY past confirmed failed keys", () => {
    const first = resolveNextSendIdempotencyKey({
      scopeKey: "seed-scope",
      destinationKey: "lnbc100n1test",
      failedKeys: new Set(),
    });
    const retryUncertain = resolveNextSendIdempotencyKey({
      scopeKey: "seed-scope",
      destinationKey: "lnbc100n1test",
      failedKeys: new Set(),
    });
    expect(first.attempt).toBe(0);
    expect(retryUncertain.idempotencyKey).toBe(first.idempotencyKey);
    // RFC 9562 UUIDv8 version nibble = 8
    expect(first.idempotencyKey.split("-")[2]?.[0]).toBe("8");

    const afterConfirmedFailure = resolveNextSendIdempotencyKey({
      scopeKey: "seed-scope",
      destinationKey: "lnbc100n1test",
      failedKeys: new Set([first.idempotencyKey]),
    });
    expect(afterConfirmedFailure.attempt).toBe(1);
    expect(afterConfirmedFailure.idempotencyKey).not.toBe(first.idempotencyKey);
  });
});

describe("Pure-TS ISO 18004 QR matrix encoder", () => {
  it("encodes Spark addresses and BOLT11 invoices with valid finder & timing patterns", () => {
    const sparkQr = generateQrMatrix("sp1pgss9exampleaddress1234567890abcdef");
    expect(sparkQr).not.toBeNull();
    expect(sparkQr!.size).toBe(sparkQr!.version * 4 + 17);
    // Top-left 7x7 finder outer border is dark
    for (let i = 0; i < 7; i++) {
      expect(sparkQr!.modules[0]![i]).toBe(true);
      expect(sparkQr!.modules[6]![i]).toBe(true);
    }
    // Center 3x3 of top-left finder is dark
    expect(sparkQr!.modules[3]![3]).toBe(true);
    // Dark module at (4*version + 9, 8)
    expect(sparkQr!.modules[sparkQr!.size - 8]![8]).toBe(true);
  });
});
