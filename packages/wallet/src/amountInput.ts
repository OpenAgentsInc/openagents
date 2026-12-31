/**
 * Pure, platform-agnostic Bitcoin satoshi & BTC amount input engine.
 *
 * Runtime invariants:
 * - Zero DOM, zero Node-only APIs (Hermes + Electron + Node compatible).
 * - Uses exact integer / BigInt string arithmetic — zero IEEE-754 floating-point
 *   rounding drift (e.g. `0.1 + 0.2 === 0.3` in exact satoshis).
 */

export const SATS_PER_BTC = 100_000_000;
export const SATS_PER_BTC_BIGINT = 100_000_000n;

/** Maximum Bitcoin supply in satoshis (21,000,000 BTC). */
export const MAX_BITCOIN_SATS = 2_100_000_000_000_000;
export const MAX_BITCOIN_SATS_BIGINT = 2_100_000_000_000_000n;

/** Default interactive keypad cap (9.99999999 BTC). */
export const MAX_INPUT_SATS = 999_999_999;

export type AmountPadMode = "integer" | "decimal" | "simple";
export type AmountUnit = "sats" | "btc";
export type AmountDisplayUnit = AmountUnit;

export type AmountKey =
  | "0"
  | "1"
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  | "."
  | "000"
  | "backspace"
  | "delete"
  | "clear";

export type AmountPadKey = AmountKey;

export interface AmountInputState {
  readonly raw: string;
  readonly unit: AmountUnit;
  readonly sats: number;
  readonly hitMax: boolean;
  readonly hitCap: boolean;
}

export interface AmountInputOptions {
  readonly maxSats?: number;
}

function normalizePositiveInt(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const floored = Math.floor(value);
  return Math.min(MAX_BITCOIN_SATS, floored);
}

/**
 * Clamps a satoshi value to `[0, safeMax]`, returning an exact non-negative safe integer.
 */
export function clampSatsToMax(
  sats: number,
  maxSats: number = MAX_BITCOIN_SATS,
): number {
  const safeMax = normalizePositiveInt(maxSats);
  if (!Number.isFinite(sats) || sats <= 0) return 0;
  const floored = Math.floor(sats);
  return floored > safeMax ? safeMax : floored;
}

/**
 * Converts an integer satoshi amount to an exact BTC decimal string using BigInt
 * arithmetic (zero floating-point math).
 *
 * Examples:
 * - `satsToBtcString(0)` -> `"0.00000000"`
 * - `satsToBtcString(125_000)` -> `"0.00125000"`
 * - `satsToBtcString(125_000, { trimTrailingZeros: true })` -> `"0.00125"`
 * - `satsToBtcString(100_000_000, { trimTrailingZeros: true })` -> `"1"`
 */
export function satsToBtcString(
  sats: number,
  options?: { readonly trimTrailingZeros?: boolean },
): string {
  const safe = normalizePositiveInt(sats);
  const big = BigInt(safe);
  const whole = big / SATS_PER_BTC_BIGINT;
  const frac = (big % SATS_PER_BTC_BIGINT).toString().padStart(8, "0");

  if (options?.trimTrailingZeros) {
    const trimmed = frac.replace(/0+$/, "");
    return trimmed.length > 0 ? `${whole.toString()}.${trimmed}` : whole.toString();
  }
  return `${whole.toString()}.${frac}`;
}

/**
 * Parses an exact BTC decimal string (up to 8 fractional digits) into an integer
 * satoshi count using pure BigInt string arithmetic.
 *
 * Returns `null` for malformed, negative, >8-decimal, or out-of-range inputs
 * (exceeding `MAX_BITCOIN_SATS`).
 */
export function btcStringToSats(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Reject signs, whitespace inside number, multiple dots, or scientific notation
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) {
    return null;
  }

  const dotIdx = trimmed.indexOf(".");
  const wholePart = dotIdx >= 0 ? trimmed.slice(0, dotIdx) : trimmed;
  const fracPart = dotIdx >= 0 ? trimmed.slice(dotIdx + 1) : "";

  if (fracPart.length > 8) {
    return null;
  }

  const normalizedWhole = wholePart.length > 0 ? wholePart : "0";
  const paddedFrac = fracPart.padEnd(8, "0");

  let total: bigint;
  try {
    total = BigInt(normalizedWhole) * SATS_PER_BTC_BIGINT + BigInt(paddedFrac);
  } catch {
    return null;
  }

  if (total < 0n || total > MAX_BITCOIN_SATS_BIGINT) {
    return null;
  }
  return Number(total);
}

/**
 * Parses a user-entered satoshi or BTC string into an exact non-negative integer
 * satoshi count. Accepts grouping separators (commas, spaces, underscores) for
 * satoshi strings and exact up-to-8-decimal strings for BTC.
 *
 * Returns `null` if the string cannot be parsed cleanly or exceeds `MAX_BITCOIN_SATS`.
 */
export function parseSatsInput(
  raw: string,
  unit: AmountUnit = "sats",
): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return 0;

  if (unit === "btc") {
    const cleanedBtc = trimmed.replace(/[,\s_]/g, "");
    if (cleanedBtc === ".") return 0;
    return btcStringToSats(cleanedBtc);
  }

  // Integer sats mode: reject decimals, negative numbers, letters
  const cleaned = trimmed.replace(/[,\s_]/g, "");
  if (!/^\d+$/.test(cleaned)) {
    return null;
  }

  let total: bigint;
  try {
    total = BigInt(cleaned);
  } catch {
    return null;
  }

  if (total < 0n || total > MAX_BITCOIN_SATS_BIGINT) {
    return null;
  }
  return Number(total);
}

/**
 * Formats an integer satoshi value into an ungrouped raw input string for `"sats"` or `"btc"`.
 */
export function formatRawForUnit(sats: number, unit: AmountUnit): string {
  const safe = normalizePositiveInt(sats);
  if (safe === 0) return "";
  if (unit === "sats") return String(safe);
  return satsToBtcString(safe, { trimTrailingZeros: true });
}

/**
 * Parses a raw keypad buffer into a non-negative integer satoshi amount (returns `0` if empty/invalid).
 */
export function parseRawToSats(raw: string, unit: AmountUnit): number {
  return parseSatsInput(raw, unit) ?? 0;
}

/**
 * Creates a clean initial keypad state for a given satoshi balance and display unit.
 */
export function createAmountInputState(
  initialSats = 0,
  unit: AmountUnit = "sats",
  options?: AmountInputOptions,
): AmountInputState {
  const maxSats = options?.maxSats ?? MAX_INPUT_SATS;
  const clamped = clampSatsToMax(initialSats, maxSats);
  if (clamped === 0) {
    return { raw: "", unit, sats: 0, hitMax: false, hitCap: false };
  }
  const raw = formatRawForUnit(clamped, unit);
  return { raw, unit, sats: clamped, hitMax: false, hitCap: false };
}

/**
 * Switches between `"sats"` and `"btc"` input units without losing exact satoshi precision.
 */
export function toggleAmountInputUnit(state: AmountInputState): AmountInputState {
  const nextUnit: AmountUnit = state.unit === "sats" ? "btc" : "sats";
  if (state.sats <= 0) {
    return { raw: "", unit: nextUnit, sats: 0, hitMax: false, hitCap: false };
  }
  const nextRaw = formatRawForUnit(state.sats, nextUnit);
  return { raw: nextRaw, unit: nextUnit, sats: state.sats, hitMax: false, hitCap: false };
}

export const toggleAmountUnit = toggleAmountInputUnit;

/**
 * Pure keypad reducer for satoshi and BTC amount entry.
 *
 * Guarantees:
 * - No leading zeros in integer parts (`"0"` + `"5"` -> `"5"`).
 * - In BTC mode: `""` + `"."` -> `"0."`, `"0."` + `"backspace"`/`"delete"` -> `""`, max 8 decimal places.
 * - In sats mode: `"."` is ignored; `"000"` appends three zeros when non-empty/non-zero.
 * - Enforces `maxSats` (defaulting to `MAX_INPUT_SATS`) without mutating the current amount when exceeded
 *   (`hitMax: true`, `hitCap: true`).
 */
export function applyAmountKey(
  state: AmountInputState,
  key: AmountKey,
  optionsOrMaxSats?: AmountInputOptions | number,
): AmountInputState {
  const requestedMax =
    typeof optionsOrMaxSats === "number"
      ? optionsOrMaxSats
      : (optionsOrMaxSats?.maxSats ?? MAX_INPUT_SATS);
  const maxSats = normalizePositiveInt(requestedMax);

  if (key === "clear") {
    return { raw: "", unit: state.unit, sats: 0, hitMax: false, hitCap: false };
  }

  if (key === "backspace" || key === "delete") {
    if (state.raw.length === 0) {
      return { ...state, hitMax: false, hitCap: false };
    }
    if (state.raw === "0.") {
      return { raw: "", unit: state.unit, sats: 0, hitMax: false, hitCap: false };
    }
    const nextRaw = state.raw.slice(0, -1);
    const parsed = parseSatsInput(nextRaw, state.unit);
    return {
      raw: nextRaw,
      unit: state.unit,
      sats: parsed ?? 0,
      hitMax: false,
      hitCap: false,
    };
  }

  if (key === ".") {
    if (state.unit !== "btc") {
      return { ...state, hitMax: false, hitCap: false };
    }
    if (state.raw.includes(".")) {
      return { ...state, hitMax: false, hitCap: false };
    }
    const nextRaw = state.raw.length === 0 ? "0." : `${state.raw}.`;
    const parsed = parseSatsInput(nextRaw, "btc");
    return {
      raw: nextRaw,
      unit: "btc",
      sats: parsed ?? 0,
      hitMax: false,
      hitCap: false,
    };
  }

  if (key === "000") {
    if (state.unit !== "sats") {
      return { ...state, hitMax: false, hitCap: false };
    }
    if (state.raw.length === 0 || state.raw === "0") {
      return { ...state, hitMax: false, hitCap: false };
    }
    const candidate = `${state.raw}000`;
    const candidateSats = parseSatsInput(candidate, "sats");
    if (candidateSats === null || candidateSats > maxSats) {
      return { ...state, hitMax: true, hitCap: true };
    }
    return { raw: candidate, unit: "sats", sats: candidateSats, hitMax: false, hitCap: false };
  }

  // Digit "0".."9"
  let nextRaw: string;
  if (state.unit === "btc") {
    const dotIdx = state.raw.indexOf(".");
    if (dotIdx >= 0) {
      const fracLen = state.raw.length - dotIdx - 1;
      if (fracLen >= 8) {
        return { ...state, hitMax: false, hitCap: false };
      }
      nextRaw = `${state.raw}${key}`;
    } else if (state.raw === "0") {
      nextRaw = key === "0" ? "0" : key;
    } else {
      nextRaw = `${state.raw}${key}`;
    }
  } else {
    if (state.raw === "" || state.raw === "0") {
      nextRaw = key === "0" ? "" : key;
    } else {
      nextRaw = `${state.raw}${key}`;
    }
  }

  const nextSats = parseSatsInput(nextRaw, state.unit);
  if (nextSats === null || nextSats > maxSats) {
    return { ...state, hitMax: true, hitCap: true };
  }

  return {
    raw: nextRaw,
    unit: state.unit,
    sats: nextSats,
    hitMax: false,
    hitCap: false,
  };
}

/**
 * Formats an `AmountInputState` for live keypad display:
 * - In `"sats"` mode: space-grouped digits (`"0"`, `"25 000"`).
 * - In `"btc"` mode: raw decimal string or `"0.00"` when empty.
 */
export function formatAmountDisplay(state: AmountInputState): string {
  if (!state.raw) {
    return state.unit === "sats" ? "0" : "0.00";
  }
  if (state.unit === "sats") {
    const n = parseRawToSats(state.raw, "sats");
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  }
  return state.raw;
}
