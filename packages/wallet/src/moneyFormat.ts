/**
 * Pure, platform-agnostic Bitcoin / satoshi / fiat display formatters.
 *
 * Runtime invariants:
 * - Zero DOM, zero Node-only APIs, zero locale/ICU drift across Hermes & Node.
 * - Exact integer / BigInt formatting for BTC and satoshis.
 * - Graceful rate-less fallback: never renders `$0.00` when no valid fiat rate
 *   is available.
 */

import { MAX_BITCOIN_SATS, SATS_PER_BTC_BIGINT } from "./amountInput.ts";

export type MoneyDisplayUnit = "sats" | "btc" | "usd" | "fiat";

export interface FormatSatsOptions {
  /** Grouping separator for thousands. Defaults to `","`. */
  readonly separator?: "," | " " | "";
  /** Whether to append the unit label (`" sats"`). Defaults to `true`. */
  readonly includeUnit?: boolean;
  /** Custom unit suffix when `includeUnit` is `true`. Defaults to `"sats"`. */
  readonly unitLabel?: string;
  /** Prefix with Bitcoin symbol `₿ ` instead of appending `sats`. */
  readonly symbolPrefix?: boolean;
}

export interface FormatBtcOptions {
  /** Remove trailing fractional zeros (`0.00125000` -> `0.00125`). Defaults to `false`. */
  readonly trimTrailingZeros?: boolean;
  /** Whether to append `" BTC"`. Defaults to `true`. */
  readonly includeUnit?: boolean;
}

export interface FormatMoneyDisplayOptions {
  readonly unit: MoneyDisplayUnit;
  readonly fiatRateUsd?: number | null;
  readonly fiatCurrencySymbol?: string;
  readonly hideBalance?: boolean;
  readonly satsSeparator?: "," | " " | "";
  readonly trimBtcTrailingZeros?: boolean;
}

export interface FormattedMoneyDisplay {
  readonly primary: string;
  readonly secondary: string;
  readonly effectiveUnit: "sats" | "btc" | "usd";
  readonly fiatAvailable: boolean;
  readonly sats: number;
}

function sanitizeSats(sats: number): number {
  if (!Number.isFinite(sats) || sats <= 0) return 0;
  return Math.min(MAX_BITCOIN_SATS, Math.round(sats));
}

function groupIntegerDigits(digits: string, separator: "," | " " | ""): string {
  if (!separator || digits.length <= 3) return digits;
  let out = "";
  const len = digits.length;
  for (let i = 0; i < len; i++) {
    if (i > 0 && (len - i) % 3 === 0) {
      out += separator;
    }
    out += digits[i]!;
  }
  return out;
}

/**
 * Formats integer satoshis cleanly without locale/ICU dependencies.
 *
 * Default output matches `formatSats(125_000)` -> `"125,000 sats"`.
 */
export function formatSats(sats: number, options?: FormatSatsOptions): string {
  const safe = sanitizeSats(sats);
  const separator = options?.separator ?? ",";
  const grouped = groupIntegerDigits(String(safe), separator);

  if (options?.symbolPrefix) {
    return `₿ ${grouped}`;
  }
  const includeUnit = options?.includeUnit ?? true;
  if (!includeUnit) {
    return grouped;
  }
  const label = options?.unitLabel ?? "sats";
  return `${grouped} ${label}`;
}

/**
 * Formats satoshis as an exact BTC decimal string using BigInt arithmetic.
 *
 * Default output matches `formatBtc(125_000)` -> `"0.00125000 BTC"`.
 * With `{ trimTrailingZeros: true }`: `"0.00125 BTC"` (and `100_000_000` -> `"1 BTC"`).
 */
export function formatBtc(sats: number, options?: FormatBtcOptions): string {
  const safe = sanitizeSats(sats);
  const big = BigInt(safe);
  const whole = groupIntegerDigits((big / SATS_PER_BTC_BIGINT).toString(), ",");
  const rawFrac = (big % SATS_PER_BTC_BIGINT).toString().padStart(8, "0");

  let numeric: string;
  if (options?.trimTrailingZeros) {
    const trimmed = rawFrac.replace(/0+$/, "");
    numeric = trimmed.length > 0 ? `${whole}.${trimmed}` : whole;
  } else {
    numeric = `${whole}.${rawFrac}`;
  }

  const includeUnit = options?.includeUnit ?? true;
  return includeUnit ? `${numeric} BTC` : numeric;
}

function isUsableFiatRate(rate?: number | null): rate is number {
  return typeof rate === "number" && Number.isFinite(rate) && rate > 0;
}

/**
 * Formats a satoshi amount as USD (or custom fiat symbol) when a valid positive
 * `fiatRateUsd` is supplied. Returns `null` when no valid rate is available.
 */
export function formatFiatFromSats(
  sats: number,
  fiatRateUsd?: number | null,
  currencySymbol = "$",
): string | null {
  if (!isUsableFiatRate(fiatRateUsd)) return null;
  const safe = sanitizeSats(sats);
  // Convert to integer cents via BigInt-scaled rate (micro-cents precision) to avoid float artifacts.
  const rateCentsScaled = BigInt(Math.round(fiatRateUsd * 100));
  const totalCents =
    (BigInt(safe) * rateCentsScaled + SATS_PER_BTC_BIGINT / 2n) /
    SATS_PER_BTC_BIGINT;
  const dollars = totalCents / 100n;
  const cents = (totalCents % 100n).toString().padStart(2, "0");
  return `${currencySymbol}${groupIntegerDigits(dollars.toString(), ",")}.${cents}`;
}

/**
 * Formats a primary/secondary money display pair with graceful rate-less fallback.
 *
 * - If `unit` is `"fiat"` or `"usd"` and no valid `fiatRateUsd` is available,
 *   falls back to `"sats"` primary + `"btc"` secondary (`fiatAvailable: false`),
 *   never displaying `$0.00`.
 * - If `hideBalance` is `true`, masks amounts with uniform privacy bullets.
 */
export function formatMoneyDisplay(
  sats: number,
  options: FormatMoneyDisplayOptions,
): FormattedMoneyDisplay {
  const safe = sanitizeSats(sats);
  const fiatStr = formatFiatFromSats(
    safe,
    options.fiatRateUsd,
    options.fiatCurrencySymbol ?? "$",
  );
  const fiatAvailable = fiatStr !== null;

  const requestedUsd = options.unit === "usd" || options.unit === "fiat";
  const effectiveUnit: "sats" | "btc" | "usd" = requestedUsd
    ? fiatAvailable
      ? "usd"
      : "sats"
    : options.unit;

  if (options.hideBalance) {
    return {
      primary: "•••••",
      secondary: "Balance hidden",
      effectiveUnit,
      fiatAvailable,
      sats: safe,
    };
  }

  const satsText = formatSats(safe, { separator: options.satsSeparator ?? "," });
  const btcText = formatBtc(safe, {
    trimTrailingZeros: options.trimBtcTrailingZeros ?? false,
  });

  if (effectiveUnit === "usd" && fiatStr !== null) {
    return {
      primary: fiatStr,
      secondary: satsText,
      effectiveUnit: "usd",
      fiatAvailable: true,
      sats: safe,
    };
  }

  if (effectiveUnit === "btc") {
    return {
      primary: btcText,
      secondary: fiatStr ?? satsText,
      effectiveUnit: "btc",
      fiatAvailable,
      sats: safe,
    };
  }

  return {
    primary: satsText,
    secondary: fiatStr ?? btcText,
    effectiveUnit: "sats",
    fiatAvailable,
    sats: safe,
  };
}

// ---------------------------------------------------------------------------
// `₿` space-grouped monetary display helpers (`MoneyText`)
// ---------------------------------------------------------------------------

export type MoneyPrimaryUnit = "sats" | "btc" | "usd";

export interface FormattedMoneyPair {
  readonly symbol: string;
  readonly digits: string;
  readonly primary: string;
  readonly secondary: string;
  readonly effectivePrimaryUnit: MoneyPrimaryUnit;
}

/** Formats integer satoshis with space grouping: `25 000`, `11 429 327`. */
export function formatGroupedSats(sats: number): string {
  return formatSats(sats, { separator: " ", includeUnit: false });
}

/** Canonical `₿` display: `₿ 0`, `₿ 25 000`, `₿ 1 234 567` (never the word "sats"). */
export function formatBitcoinSats(sats: number): string {
  return `₿ ${formatGroupedSats(sats)}`;
}

/** Exact 8-decimal BTC display (`0.00025000 BTC`, `1.00000000 BTC`) via BigInt arithmetic. */
export function formatBtcExact(sats: number): string {
  const safe = sanitizeSats(sats);
  const big = BigInt(safe);
  const whole = (big / SATS_PER_BTC_BIGINT).toString();
  const frac = (big % SATS_PER_BTC_BIGINT).toString().padStart(8, "0");
  return `${whole}.${frac} BTC`;
}

/** Formats satoshis as `"$ 95,000.00"` when a valid positive FX rate is present, else `null`. */
export function formatUsdFromSats(sats: number, btcUsdRate?: number | null): string | null {
  return formatFiatFromSats(sats, btcUsdRate, "$ ");
}

/** Resolves effective primary display unit, falling back from `"usd"` to `"sats"` when no FX rate exists. */
export function resolveEffectivePrimaryUnit(
  preferred: MoneyPrimaryUnit,
  btcUsdRate?: number | null,
): MoneyPrimaryUnit {
  if (preferred === "usd" && !isUsableFiatRate(btcUsdRate)) {
    return "sats";
  }
  return preferred;
}

/**
 * Formats a primary/secondary money pair (`₿ 25 000` / `$ 95,000.00` / privacy dots).
 * Never displays `$0.00` when a fiat FX rate is unavailable.
 */
export function formatMoneyPair(options: {
  readonly sats: number;
  readonly preferredUnit?: MoneyPrimaryUnit;
  readonly btcUsdRate?: number | null;
  readonly hideBalance?: boolean;
}): FormattedMoneyPair {
  const effectivePrimaryUnit = resolveEffectivePrimaryUnit(
    options.preferredUnit ?? "sats",
    options.btcUsdRate,
  );

  if (options.hideBalance) {
    return {
      symbol: "₿",
      digits: "• • • • •",
      primary: "• • • • •",
      secondary: "Balance hidden",
      effectivePrimaryUnit,
    };
  }

  const usd = formatUsdFromSats(options.sats, options.btcUsdRate);

  if (effectivePrimaryUnit === "usd" && usd) {
    const digits = usd.replace(/^\$\s*/, "");
    return {
      symbol: "$",
      digits,
      primary: usd,
      secondary: formatBitcoinSats(options.sats),
      effectivePrimaryUnit: "usd",
    };
  }

  if (effectivePrimaryUnit === "btc") {
    const btcDigits = formatBtcExact(options.sats).replace(/\s*BTC$/, "");
    return {
      symbol: "₿",
      digits: btcDigits,
      primary: `₿ ${btcDigits}`,
      secondary: usd ?? formatBitcoinSats(options.sats),
      effectivePrimaryUnit: "btc",
    };
  }

  const digits = formatGroupedSats(options.sats);
  return {
    symbol: "₿",
    digits,
    primary: `₿ ${digits}`,
    secondary: usd ?? formatBtcExact(options.sats),
    effectivePrimaryUnit: "sats",
  };
}
