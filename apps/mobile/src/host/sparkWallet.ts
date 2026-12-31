/**
 * OpenAgents Breez Spark Bitcoin / Lightning / Spark L2 Wallet host bridge.
 *
 * Wraps the native Nitrogen module `OASparkWallet` (`Modules/OASparkWallet`),
 * which performs read-only multi-slot recovery across all historical iOS Keychain
 * and Android KeyStore seed slots and links `breez-sdk-spark-swift` `0.32.0` on iOS.
 *
 * Safety invariants:
 * - Mnemonics and private keys are NEVER logged.
 * - Existing seeds are NEVER overwritten or deleted.
 * - Bitcoin-only: rejects non-Bitcoin EVM / Solana / Tron / stablecoin / Cashu inputs.
 */

import {
  parsePaymentDestination,
  type ParsedPaymentDestination,
} from "@openagentsinc/wallet/scannerParse";
import {
  buildSparkSendKey,
  SparkSendIdempotencyGuard,
} from "@openagentsinc/wallet/sparkSendKey";

/**
 * Owner-authorized Breez Spark X.509 client validation certificate
 * (`AGENTS.md` Secrets exception; identical across all historical OpenAgents builds).
 */
export const DEFAULT_BREEZ_SPARK_API_KEY =
  "MIIBfjCCATCgAwIBAgIHPYzgGw0A+zAFBgMrZXAwEDEOMAwGA1UEAxMFQnJlZXowHhcNMjQxMTI0MjIxOTMzWhcNMzQxMTIyMjIxOTMzWjA3MRkwFwYDVQQKExBPcGVuQWdlbnRzLCBJbmMuMRowGAYDVQQDExFDaHJpc3RvcGhlciBEYXZpZDAqMAUGAytlcAMhANCD9cvfIDwcoiDKKYdT9BunHLS2/OuKzV8NS0SzqV13o4GBMH8wDgYDVR0PAQH/BAQDAgWgMAwGA1UdEwEB/wQCMAAwHQYDVR0OBBYEFNo5o+5ea0sNMlW/75VgGJCv2AcJMB8GA1UdIwQYMBaAFN6q1pJW843ndJIW/Ey2ILJrKJhrMB8GA1UdEQQYMBaBFGNocmlzQG9wZW5hZ2VudHMuY29tMAUGAytlcANBABvQIfNsop0kGIk0bgO/2kPum5B5lv6pYaSBXz73G1RV+eZj/wuW88lNQoGwVER+rA9+kWWTaR/dpdi8AFwjxw0=";

export type SparkNetwork = "mainnet" | "regtest" | "signet";

export type PaymentDestinationKind =
  | "bolt11"
  | "spark"
  | "lnurl"
  | "lightning_address"
  | "bitcoin"
  | "unsupported"
  | "unknown";

export interface ClassifiedDestination {
  readonly kind: PaymentDestinationKind;
  readonly normalized: string;
  readonly requiresAmount: boolean;
  readonly label: string;
  readonly error?: string;
}

export interface MnemonicValidationResult {
  readonly valid: boolean;
  readonly normalized: string;
  readonly wordCount: number;
  readonly error?: string;
}

export interface SparkSeedStatus {
  readonly hasSeed: boolean;
  readonly sourceSlot?: string;
  readonly recoveredFromSlot?: string;
  readonly encoding?: string;
  readonly slotCountChecked: number;
  readonly slotsChecked: number;
  readonly locked?: boolean;
  readonly unreadable?: boolean;
  readonly osStatus?: number;
}

export interface SparkConnectResult {
  readonly ok: boolean;
  readonly balanceSats: number;
  readonly rawBalanceSats?: number;
  readonly isBalanceStale?: boolean;
  readonly sparkAddress: string;
  readonly btcAddress: string;
  readonly identityPubkey: string;
  readonly sourceSlot: string;
  readonly error?: string;
}

export interface SparkBalanceSnapshot {
  readonly ok: boolean;
  readonly balanceSats: number;
  readonly rawBalanceSats?: number;
  readonly isBalanceStale?: boolean;
  readonly pendingReceiveSats: number;
  readonly pendingSendSats: number;
  readonly sparkAddress: string;
  readonly btcAddress: string;
  readonly syncedAtMs: number;
  readonly error?: string;
}

export interface SparkInvoiceResult {
  readonly ok: boolean;
  readonly invoice: string;
  readonly feeSats: number;
  readonly error?: string;
}

export interface SparkSendQuote {
  readonly ok: boolean;
  readonly kind: string;
  readonly amountSats: number;
  readonly feeSats: number;
  readonly totalSats: number;
  readonly displayDestination: string;
  readonly error?: string;
}

export interface SparkSendResult {
  readonly ok: boolean;
  readonly paymentId: string;
  readonly status: "completed" | "pending" | "failed";
  readonly amountSats: number;
  readonly feeSats: number;
  readonly idempotencyKey?: string;
  readonly duplicateBlocked?: boolean;
  readonly error?: string;
}

export interface SparkSendPaymentOptions {
  /** Optional caller-supplied idempotency nonce. Defaults to a stable tap-dedupe nonce. */
  readonly clientNonce?: string;
  /** Optional wallet/account scope prefix for idempotency key isolation. */
  readonly scope?: string;
  /** Set true when sending the entire wallet balance so a subsequent 0-sat sync is accepted. */
  readonly withdrawAll?: boolean;
}

export interface BalanceGlitchGuardOptions {
  /** Grace window after `markWithdrewAll()` during which a 0-sat balance is accepted. Defaults to 120,000 ms. */
  readonly withdrawAllGraceMs?: number;
  /** Injectable clock for deterministic testing. Defaults to `Date.now`. */
  readonly now?: () => number;
}

export interface BalanceGlitchGuardResolution {
  /** Display balance (may preserve `keptBalanceSats` during a transient 0-sat glitch). Never trust for spend validation. */
  readonly balanceSats: number;
  /** Raw unguarded balance reported by the Spark SDK. */
  readonly rawBalanceSats: number;
  /** True when a transient 0-sat glitch was suppressed and `keptBalanceSats` is being shown. */
  readonly isBalanceStale: boolean;
}

export interface BalanceGlitchGuardSnapshot {
  readonly keptBalanceSats: number;
  readonly withdrewAllAt: number | null;
}

/**
 * Pure zero-balance glitch guard (`keptBalanceSats` / `withdrewAllAt`).
 *
 * When Spark temporarily reports `0` sats during a transient sync/reconnect glitch
 * while the wallet previously had `> 0` sats AND no `withdrawAll` / full-balance send
 * just completed within the grace window, preserves `keptBalanceSats` for display and
 * flags `isBalanceStale: true`.
 *
 * Safety invariant: display balance must NEVER be trusted for spend validation.
 */
export class BalanceGlitchGuard {
  private keptBalanceSats = 0;
  private withdrewAllAt: number | null = null;
  private readonly withdrawAllGraceMs: number;
  private readonly now: () => number;

  constructor(options?: BalanceGlitchGuardOptions) {
    this.withdrawAllGraceMs = Math.max(0, options?.withdrawAllGraceMs ?? 120_000);
    this.now = options?.now ?? (() => Date.now());
  }

  observe(reportedBalanceSats: number): BalanceGlitchGuardResolution {
    const rawBalanceSats =
      Number.isFinite(reportedBalanceSats) && reportedBalanceSats > 0
        ? Math.floor(reportedBalanceSats)
        : 0;

    if (rawBalanceSats > 0) {
      this.keptBalanceSats = rawBalanceSats;
      this.withdrewAllAt = null;
      return {
        balanceSats: rawBalanceSats,
        rawBalanceSats,
        isBalanceStale: false,
      };
    }

    const currentMs = this.now();
    const withinWithdrawAllGrace =
      this.withdrewAllAt !== null && currentMs - this.withdrewAllAt <= this.withdrawAllGraceMs;

    if (this.keptBalanceSats > 0 && !withinWithdrawAllGrace) {
      return {
        balanceSats: this.keptBalanceSats,
        rawBalanceSats: 0,
        isBalanceStale: true,
      };
    }

    return {
      balanceSats: 0,
      rawBalanceSats: 0,
      isBalanceStale: false,
    };
  }

  markWithdrewAll(): void {
    this.keptBalanceSats = 0;
    this.withdrewAllAt = this.now();
  }

  reset(): void {
    this.keptBalanceSats = 0;
    this.withdrewAllAt = null;
  }

  getSnapshot(): BalanceGlitchGuardSnapshot {
    return {
      keptBalanceSats: this.keptBalanceSats,
      withdrewAllAt: this.withdrewAllAt,
    };
  }
}

export interface SparkPaymentItem {
  readonly id: string;
  readonly direction: "receive" | "send";
  readonly status: "completed" | "pending" | "failed";
  readonly amountSats: number;
  readonly feesSats: number;
  readonly timestampSec: number;
  readonly description: string;
  readonly paymentType: string;
}

/**
 * Native Nitrogen HybridObject contract (`Modules/OASparkWallet/src/specs/OASparkWallet.nitro.ts`).
 */
export interface OASparkWalletNativeBridge {
  probeSeedStatus(): string;
  connectWallet(apiKey: string, network: string): Promise<string>;
  createNewWallet(apiKey: string, network: string): Promise<string>;
  importMnemonicAndConnect(mnemonic: string, apiKey: string, network: string): Promise<string>;
  syncAndGetBalance(): Promise<string>;
  createLightningInvoice(amountSats: number, description: string): Promise<string>;
  prepareSendPayment(destination: string, amountSats: number): Promise<string>;
  sendPayment(destination: string, amountSats: number): Promise<string>;
  listPayments(limit: number): Promise<string>;
  revealMnemonicForBackup(): string;
}

let registeredBridge: OASparkWalletNativeBridge | null = null;
const balanceGlitchGuard = new BalanceGlitchGuard();
const sendIdempotencyGuard = new SparkSendIdempotencyGuard();

export function getSparkBalanceGlitchGuard(): BalanceGlitchGuard {
  return balanceGlitchGuard;
}

export function markSparkWalletWithdrewAll(): void {
  balanceGlitchGuard.markWithdrewAll();
}

export function getSparkSendIdempotencyGuard(): SparkSendIdempotencyGuard {
  return sendIdempotencyGuard;
}

export function resetSparkWalletGuards(): void {
  balanceGlitchGuard.reset();
  sendIdempotencyGuard.clear();
}

export function setNativeSparkWalletBridge(bridge: OASparkWalletNativeBridge | null): void {
  registeredBridge = bridge;
  resetSparkWalletGuards();
}

export function getNativeSparkWalletBridge(): OASparkWalletNativeBridge | null {
  if (registeredBridge) return registeredBridge;
  const globalCandidate = (globalThis as { __OASparkWallet?: unknown }).__OASparkWallet;
  if (
    globalCandidate &&
    typeof globalCandidate === "object" &&
    typeof (globalCandidate as OASparkWalletNativeBridge).probeSeedStatus === "function"
  ) {
    return globalCandidate as OASparkWalletNativeBridge;
  }
  return null;
}

// ---------------------------------------------------------------------------
// BIP-39 & Formatting Helpers
// ---------------------------------------------------------------------------

export function normalizeMnemonicPhrase(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0)
    .join(" ");
}

/**
 * Lightweight client-side BIP-39 format validation (12 or 24 lowercase English words).
 * Full 2048-word wordlist membership + SHA-256 checksum verification is enforced
 * natively in `OASparkBip39` before storing or connecting any seed.
 */
export function validateMnemonicFormat(raw: string): MnemonicValidationResult {
  const normalized = normalizeMnemonicPhrase(raw);
  if (!normalized) {
    return {
      valid: false,
      normalized: "",
      wordCount: 0,
      error: "Enter a 12-word or 24-word recovery phrase.",
    };
  }
  const words = normalized.split(" ");
  if (words.length !== 12 && words.length !== 24) {
    return {
      valid: false,
      normalized,
      wordCount: words.length,
      error: `Expected 12 or 24 words (got ${words.length}).`,
    };
  }
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (!/^[a-z]{3,8}$/.test(word)) {
      return {
        valid: false,
        normalized,
        wordCount: words.length,
        error: `Word #${i + 1} is not a valid BIP-39 English word.`,
      };
    }
  }
  return { valid: true, normalized, wordCount: words.length };
}

export function formatSats(sats: number): string {
  const safe = Number.isFinite(sats) ? Math.max(0, Math.round(sats)) : 0;
  return `${safe.toLocaleString("en-US")} sats`;
}

export function formatBtc(sats: number): string {
  const safe = Number.isFinite(sats) ? Math.max(0, Math.round(sats)) : 0;
  const whole = Math.floor(safe / 100_000_000);
  const frac = String(safe % 100_000_000).padStart(8, "0");
  return `${whole}.${frac} BTC`;
}

export function truncateAddress(address: string, head = 14, tail = 10): string {
  const clean = address.trim();
  if (clean.length <= head + tail + 3) return clean;
  return `${clean.slice(0, head)}…${clean.slice(-tail)}`;
}

export function formatRelativeTimestamp(timestampSec: number, nowSec?: number): string {
  if (!Number.isFinite(timestampSec) || timestampSec <= 0) return "Just now";
  const now = nowSec ?? Math.floor(Date.now() / 1000);
  const delta = Math.max(0, Math.floor(now - timestampSec));
  if (delta < 60) return "Just now";
  if (delta < 3_600) return `${Math.floor(delta / 60)}m ago`;
  if (delta < 86_400) return `${Math.floor(delta / 3_600)}h ago`;
  if (delta < 86_400 * 30) return `${Math.floor(delta / 86_400)}d ago`;
  const d = new Date(timestampSec * 1000);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function describeSeedSourceSlot(slot?: string | null): string {
  if (!slot) return "Device Keychain";
  if (slot.startsWith("com.openagents.app.spark/seed-v1")) {
    return "Keychain · com.openagents.app.spark";
  }
  if (slot.startsWith("openagents.wallet/")) {
    return "Keychain · openagents.wallet";
  }
  if (slot.startsWith("openagents.trace-seller.wallet/")) {
    return "Keychain · trace-seller";
  }
  if (slot.startsWith("com.openagents.app.spark-v1")) {
    return "Android KeyStore · legacy spark-v1";
  }
  if (slot.startsWith("com.openagents.app.spark.seed-v1")) {
    return "Android KeyStore · spark.seed-v1";
  }
  return slot;
}

const BLOCKED_ASSET_RE =
  /\b(?:usdc|usdt|pyusd|cashu|erc20|spl|solana|ethereum|polygon|arbitrum|tron)\b/i;

/**
 * Classifies Bitcoin, Lightning (BOLT11 / LNURL / Lightning Address), and Spark L2 destinations.
 * Explicitly blocks non-Bitcoin assets (EVM, Solana, Tron, stablecoins, Cashu).
 */
export function classifyPaymentDestination(raw: string): ClassifiedDestination {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { kind: "unknown", normalized: "", requiresAmount: true, label: "Destination" };
  }

  const lower = trimmed.toLowerCase();
  if (
    /^0x[0-9a-f]{40}$/i.test(trimmed) ||
    /^(?:ethereum|solana|tron|cashua|cashub):/i.test(trimmed) ||
    /cashu[ab][a-z0-9_=-]{8,}/i.test(trimmed) ||
    BLOCKED_ASSET_RE.test(trimmed)
  ) {
    return {
      kind: "unsupported",
      normalized: trimmed,
      requiresAmount: false,
      label: "Unsupported",
      error: "Only Bitcoin, Lightning, and Spark L2 destinations are supported.",
    };
  }

  // Strip optional URI scheme prefix for classification
  const withoutLightningScheme = lower.startsWith("lightning:")
    ? trimmed.slice("lightning:".length).trim()
    : trimmed;
  const lowerNoLn = withoutLightningScheme.toLowerCase();

  // BOLT11 Lightning invoice (lnbc..., lntb..., lnbcrt...)
  if (/^ln(?:bc|tb|bcrt)[0-9a-z]+$/i.test(lowerNoLn)) {
    const hasEmbeddedAmount = /^ln(?:bc|tb|bcrt)\d+[munp]?1/i.test(lowerNoLn);
    return {
      kind: "bolt11",
      normalized: withoutLightningScheme,
      requiresAmount: !hasEmbeddedAmount,
      label: "Lightning Invoice",
    };
  }

  // LNURL-Pay
  if (/^lnurl1[0-9a-z]+$/i.test(lowerNoLn)) {
    return {
      kind: "lnurl",
      normalized: withoutLightningScheme,
      requiresAmount: true,
      label: "LNURL-Pay",
    };
  }

  // Spark L2 address or invoice (`sp1...`, `spark1...`, `sprt1...`, `sparkrt1...`, `spark:...`)
  const withoutSparkScheme = lower.startsWith("spark:")
    ? trimmed.slice("spark:".length).trim()
    : trimmed;
  const lowerNoSpark = withoutSparkScheme.toLowerCase();
  if (/^(?:sp1|spark1|sprt1|sparkrt1|spt1|sparkt1)[0-9a-z]{16,}$/i.test(lowerNoSpark)) {
    return {
      kind: "spark",
      normalized: withoutSparkScheme,
      requiresAmount: true,
      label: "Spark L2",
    };
  }

  // Lightning Address (`name@domain.tld`)
  if (/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(withoutLightningScheme)) {
    return {
      kind: "lightning_address",
      normalized: withoutLightningScheme.toLowerCase(),
      requiresAmount: true,
      label: "Lightning Address",
    };
  }

  // Bitcoin on-chain address or BIP-21 URI (`bitcoin:...`, `bc1...`, `tb1...`, `1...`, `3...`)
  if (lower.startsWith("bitcoin:")) {
    const hasQueryAmount = /[?&]amount=\d/i.test(trimmed);
    return {
      kind: "bitcoin",
      normalized: trimmed,
      requiresAmount: !hasQueryAmount,
      label: "Bitcoin L1",
    };
  }
  if (
    /^(?:bc1|tb1|bcrt1)[0-9a-z]{14,90}$/i.test(trimmed) ||
    /^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(trimmed)
  ) {
    return {
      kind: "bitcoin",
      normalized: trimmed,
      requiresAmount: true,
      label: "Bitcoin L1",
    };
  }

  return {
    kind: "unknown",
    normalized: trimmed,
    requiresAmount: true,
    label: "Unknown Format",
  };
}

// ---------------------------------------------------------------------------
// JSON Parsing & Native Bridge Wrappers
// ---------------------------------------------------------------------------

function safeParseRecord(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed bridge payloads
  }
  return {};
}

function asNonNegativeInt(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parsePaymentStatus(value: unknown): "completed" | "pending" | "failed" {
  if (value === "completed" || value === "pending" || value === "failed") {
    return value;
  }
  return "pending";
}

function parseConnectResponse(raw: string): SparkConnectResult {
  const d = safeParseRecord(raw);
  return {
    ok: d.ok === true,
    balanceSats: asNonNegativeInt(d.balanceSats),
    sparkAddress: asString(d.sparkAddress),
    btcAddress: asString(d.btcAddress),
    identityPubkey: asString(d.identityPubkey),
    sourceSlot: asString(d.sourceSlot),
    error: asOptionalString(d.error),
  };
}

const MISSING_BRIDGE_ERROR = "Native OASparkWallet module is unavailable in this runtime.";

export function probeSeedStatus(): SparkSeedStatus {
  const bridge = getNativeSparkWalletBridge();
  if (!bridge) {
    return { hasSeed: false, slotCountChecked: 0, slotsChecked: 0 };
  }
  const d = safeParseRecord(bridge.probeSeedStatus());
  const sourceSlot = asOptionalString(d.sourceSlot) ?? asOptionalString(d.recoveredFromSlot);
  const checked = asNonNegativeInt(d.slotCountChecked ?? d.slotsChecked);
  return {
    hasSeed: d.hasSeed === true,
    sourceSlot,
    recoveredFromSlot: asOptionalString(d.recoveredFromSlot) ?? sourceSlot,
    encoding: asOptionalString(d.encoding),
    slotCountChecked: checked,
    slotsChecked: checked,
    locked: d.locked === true ? true : undefined,
    unreadable: d.unreadable === true ? true : undefined,
    osStatus: typeof d.osStatus === "number" ? d.osStatus : undefined,
  };
}

function resolveNormalizedDestination(parsed: Exclude<ParsedPaymentDestination, { kind: "invalid" }>): string {
  switch (parsed.kind) {
    case "bolt11":
      return parsed.invoice;
    case "spark":
      return parsed.address;
    case "lnurl":
      return parsed.lnurl;
    case "lightning_address":
      return parsed.address;
    case "bitcoin":
      return parsed.raw.trim().toLowerCase().startsWith("bitcoin:")
        ? parsed.raw.trim()
        : parsed.address;
  }
}

function applyBalanceGlitchGuard(result: SparkConnectResult): SparkConnectResult {
  if (!result.ok) return result;
  const resolved = balanceGlitchGuard.observe(result.balanceSats);
  return {
    ...result,
    balanceSats: resolved.balanceSats,
    rawBalanceSats: resolved.rawBalanceSats,
    isBalanceStale: resolved.isBalanceStale,
  };
}

export async function connectWallet(options?: {
  readonly apiKey?: string;
  readonly network?: SparkNetwork;
}): Promise<SparkConnectResult> {
  const bridge = getNativeSparkWalletBridge();
  if (!bridge) {
    return {
      ok: false,
      balanceSats: 0,
      sparkAddress: "",
      btcAddress: "",
      identityPubkey: "",
      sourceSlot: "",
      error: MISSING_BRIDGE_ERROR,
    };
  }
  const apiKey = options?.apiKey?.trim() || DEFAULT_BREEZ_SPARK_API_KEY;
  const network = options?.network ?? "mainnet";
  const raw = await bridge.connectWallet(apiKey, network);
  return applyBalanceGlitchGuard(parseConnectResponse(raw));
}

export async function createNewWallet(options?: {
  readonly apiKey?: string;
  readonly network?: SparkNetwork;
}): Promise<SparkConnectResult> {
  const bridge = getNativeSparkWalletBridge();
  if (!bridge) {
    return {
      ok: false,
      balanceSats: 0,
      sparkAddress: "",
      btcAddress: "",
      identityPubkey: "",
      sourceSlot: "",
      error: MISSING_BRIDGE_ERROR,
    };
  }
  const apiKey = options?.apiKey?.trim() || DEFAULT_BREEZ_SPARK_API_KEY;
  const network = options?.network ?? "mainnet";
  const raw = await bridge.createNewWallet(apiKey, network);
  const parsed = parseConnectResponse(raw);
  if (parsed.ok) {
    balanceGlitchGuard.reset();
  }
  return applyBalanceGlitchGuard(parsed);
}

export async function importMnemonicAndConnect(
  mnemonic: string,
  options?: {
    readonly apiKey?: string;
    readonly network?: SparkNetwork;
  },
): Promise<SparkConnectResult> {
  const check = validateMnemonicFormat(mnemonic);
  if (!check.valid) {
    return {
      ok: false,
      balanceSats: 0,
      sparkAddress: "",
      btcAddress: "",
      identityPubkey: "",
      sourceSlot: "",
      error: check.error ?? "Invalid BIP-39 recovery phrase.",
    };
  }
  const bridge = getNativeSparkWalletBridge();
  if (!bridge) {
    return {
      ok: false,
      balanceSats: 0,
      sparkAddress: "",
      btcAddress: "",
      identityPubkey: "",
      sourceSlot: "",
      error: MISSING_BRIDGE_ERROR,
    };
  }
  const apiKey = options?.apiKey?.trim() || DEFAULT_BREEZ_SPARK_API_KEY;
  const network = options?.network ?? "mainnet";
  const raw = await bridge.importMnemonicAndConnect(check.normalized, apiKey, network);
  const parsed = parseConnectResponse(raw);
  if (parsed.ok) {
    balanceGlitchGuard.reset();
  }
  return applyBalanceGlitchGuard(parsed);
}

export async function syncAndGetBalance(): Promise<SparkBalanceSnapshot> {
  const bridge = getNativeSparkWalletBridge();
  if (!bridge) {
    return {
      ok: false,
      balanceSats: 0,
      pendingReceiveSats: 0,
      pendingSendSats: 0,
      sparkAddress: "",
      btcAddress: "",
      syncedAtMs: 0,
      error: MISSING_BRIDGE_ERROR,
    };
  }
  const d = safeParseRecord(await bridge.syncAndGetBalance());
  const ok = d.ok === true || (d.error === undefined && typeof d.balanceSats === "number");
  const reportedBalance = asNonNegativeInt(d.balanceSats);
  const resolved = ok
    ? balanceGlitchGuard.observe(reportedBalance)
    : { balanceSats: reportedBalance, rawBalanceSats: reportedBalance, isBalanceStale: false };

  return {
    ok,
    balanceSats: resolved.balanceSats,
    rawBalanceSats: resolved.rawBalanceSats,
    isBalanceStale: resolved.isBalanceStale,
    pendingReceiveSats: asNonNegativeInt(d.pendingReceiveSats),
    pendingSendSats: asNonNegativeInt(d.pendingSendSats),
    sparkAddress: asString(d.sparkAddress),
    btcAddress: asString(d.btcAddress),
    syncedAtMs: asNonNegativeInt(d.syncedAtMs),
    error: asOptionalString(d.error),
  };
}

export async function createLightningInvoice(
  amountSats: number,
  description = "OpenAgents",
): Promise<SparkInvoiceResult> {
  const bridge = getNativeSparkWalletBridge();
  if (!bridge) {
    return { ok: false, invoice: "", feeSats: 0, error: MISSING_BRIDGE_ERROR };
  }
  const safeAmount = Number.isFinite(amountSats) && amountSats > 0 ? Math.floor(amountSats) : 0;
  const d = safeParseRecord(await bridge.createLightningInvoice(safeAmount, description.trim()));
  return {
    ok: d.ok === true,
    invoice: asString(d.invoice),
    feeSats: asNonNegativeInt(d.feeSats),
    error: asOptionalString(d.error),
  };
}

export async function prepareSendPayment(
  destination: string,
  amountSats = 0,
): Promise<SparkSendQuote> {
  const parsed = parsePaymentDestination(destination);
  if (parsed.kind === "invalid") {
    const classified = classifyPaymentDestination(destination);
    return {
      ok: false,
      kind: classified.kind === "unsupported" ? "unsupported" : "unknown",
      amountSats: 0,
      feeSats: 0,
      totalSats: 0,
      displayDestination: destination.trim(),
      error: parsed.reason,
    };
  }
  const normalizedDestination = resolveNormalizedDestination(parsed);
  const bridge = getNativeSparkWalletBridge();
  if (!bridge) {
    return {
      ok: false,
      kind: parsed.kind,
      amountSats: 0,
      feeSats: 0,
      totalSats: 0,
      displayDestination: normalizedDestination,
      error: MISSING_BRIDGE_ERROR,
    };
  }
  const safeAmount = Number.isFinite(amountSats) && amountSats > 0 ? Math.floor(amountSats) : 0;
  const d = safeParseRecord(await bridge.prepareSendPayment(normalizedDestination, safeAmount));
  const amt = asNonNegativeInt(d.amountSats);
  const fee = asNonNegativeInt(d.feeSats);
  return {
    ok: d.ok === true,
    kind: asString(d.kind) || parsed.kind,
    amountSats: amt,
    feeSats: fee,
    totalSats: amt + fee,
    displayDestination: asString(d.displayDestination) || normalizedDestination,
    error: asOptionalString(d.error),
  };
}

export async function sendPayment(
  destination: string,
  amountSats = 0,
  options?: SparkSendPaymentOptions,
): Promise<SparkSendResult> {
  const parsed = parsePaymentDestination(destination);
  if (parsed.kind === "invalid") {
    return {
      ok: false,
      paymentId: "",
      status: "failed",
      amountSats: 0,
      feeSats: 0,
      error: parsed.reason,
    };
  }
  const normalizedDestination = resolveNormalizedDestination(parsed);
  const bridge = getNativeSparkWalletBridge();
  if (!bridge) {
    return {
      ok: false,
      paymentId: "",
      status: "failed",
      amountSats: 0,
      feeSats: 0,
      error: MISSING_BRIDGE_ERROR,
    };
  }
  const safeAmount = Number.isFinite(amountSats) && amountSats > 0 ? Math.floor(amountSats) : 0;
  const idempotencyKey = buildSparkSendKey({
    destination: normalizedDestination,
    amountSats: safeAmount,
    clientNonce: options?.clientNonce ?? "tap-dedupe",
    ...(options?.scope !== undefined ? { scope: options.scope } : {}),
  });

  const grant = sendIdempotencyGuard.acquire(idempotencyKey);
  if (!grant.allowed) {
    return {
      ok: false,
      paymentId: "",
      status: "failed",
      amountSats: 0,
      feeSats: 0,
      idempotencyKey,
      duplicateBlocked: true,
      error:
        grant.reason === "in_flight"
          ? "This payment is already in progress. Please wait for it to finish."
          : "Duplicate payment blocked. Wait a moment before retrying the same payment.",
    };
  }

  try {
    const d = safeParseRecord(await bridge.sendPayment(normalizedDestination, safeAmount));
    const ok = d.ok === true;
    const sentAmountSats = asNonNegativeInt(d.amountSats);
    const sentFeeSats = asNonNegativeInt(d.feeSats);

    sendIdempotencyGuard.complete(idempotencyKey, ok ? "succeeded" : "failed");

    if (ok) {
      const kept = balanceGlitchGuard.getSnapshot().keptBalanceSats;
      if (options?.withdrawAll === true || (kept > 0 && sentAmountSats + sentFeeSats >= kept)) {
        balanceGlitchGuard.markWithdrewAll();
      }
    }

    return {
      ok,
      paymentId: asString(d.paymentId),
      status: parsePaymentStatus(d.status),
      amountSats: sentAmountSats,
      feeSats: sentFeeSats,
      idempotencyKey,
      error: asOptionalString(d.error),
    };
  } catch (err) {
    sendIdempotencyGuard.complete(idempotencyKey, "failed");
    throw err;
  }
}

export async function listPayments(limit = 30): Promise<ReadonlyArray<SparkPaymentItem>> {
  const bridge = getNativeSparkWalletBridge();
  if (!bridge) return [];
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  try {
    const parsed = JSON.parse(await bridge.listPayments(safeLimit)) as unknown;
    if (!Array.isArray(parsed)) return [];
    const items: SparkPaymentItem[] = [];
    for (const row of parsed) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      items.push({
        id: asString(r.id),
        direction: r.direction === "receive" ? "receive" : "send",
        status: parsePaymentStatus(r.status),
        amountSats: asNonNegativeInt(r.amountSats),
        feesSats: asNonNegativeInt(r.feesSats),
        timestampSec: asNonNegativeInt(r.timestampSec),
        description: asString(r.description) || "Bitcoin payment",
        paymentType: asString(r.paymentType) || "spark",
      });
    }
    return items;
  } catch {
    return [];
  }
}

export function revealMnemonicForBackup(): string {
  const bridge = getNativeSparkWalletBridge();
  if (!bridge) return "";
  return bridge.revealMnemonicForBackup().trim();
}
