/**
 * Plugin Account Broker, Stdin-Only OS Keychain Store & Bounded `x402` Spend Guard
 * (`PLG-02`, `#14929`, `SPEC.md` §2.3).
 *
 * Enforces:
 *   1. Stdin-only OS Keychain secret storage (`security -i` on macOS, `secret-tool` on Linux,
 *      `0o600` AES-256-GCM fallback) — `0` secret bytes ever appear in `argv` or `ps eww`.
 *   2. Registration into `SessionNonceSecretVault` (`⟦secret:<sessionNonce>:<slotId>⟧`) bound
 *      strictly to `PluginGrantRecord.allowedHosts`.
 *   3. Header-only multi-account profile switching (`personal`, `work`, etc.) at the last-hop
 *      proxy (`LastHopCredentialProxy` & `/mcp/up/<plugin>`) with `0` OAuth/API tokens in
 *      child/plugin memory and `0` mutation of Turn-0 tool schemas (preserving KV-cache).
 *   4. Bounded `PluginGrantRecord` `x402` spend interceptor (`maxCallMsat = 0` and
 *      `maxTurnUsdMicros = 0` by default) with atomic per-turn `usdMicros` reservation and
 *      pluggable `CapabilityClearingHandler` delegation (`PLG-06` seam).
 */
import crypto from "node:crypto"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  isValidPluginId,
  validatePluginGrantRecord,
  type CapabilityClearingHandler,
  type PluginGrantRecord,
  type X402ChallengeContext,
  type X402SettlementResult
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import type { HttpClient } from "effect/http"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import {
  buildDpopBoundAuthHeaders,
  type BrokerDpopProofResult,
  type CreateBrokerDpopProofInput,
  createDpopProof,
  type DpopKeyPair,
  type ExchangeBrokerIdJagInput,
  exchangeSubjectTokenForIdJag,
  generateDpopKeyPair,
  ID_JAG_TOKEN_TYPE,
  type OAuthEndpointSecurityError,
  type OAuthExtensionError,
  type OAuthExtensionTokenResult,
  PluginBrokerDpopRegistry,
  redeemIdJagForMcpToken,
  runEnterpriseManagedAuth,
  verifyDpopProof
} from "./oauthDpopIdJag.ts"
import {
  defaultSpawnStdinCommand,
  KEYCHAIN_SERVICE_PREFIX,
  PluginAccountBrokerError,
  readPluginSecretFromKeychainEffect,
  storePluginSecretInKeychainEffect,
  type KeychainSecretOperationOptions,
  type KeychainStorageBackend,
  type SpawnStdinCommandFn,
  type SpawnStdinCommandResult
} from "./pluginAccountKeychain.ts"
import {
  hostnameMatchesSecretAllowlist,
  SessionNonceSecretVault,
  type SecretVault
} from "./secretScrubber.ts"

export {
  defaultSpawnStdinCommand,
  KEYCHAIN_SERVICE_PREFIX,
  PluginAccountBrokerError,
  readPluginSecretFromKeychainEffect,
  storePluginSecretInKeychainEffect,
  type KeychainSecretOperationOptions,
  type KeychainStorageBackend,
  type SpawnStdinCommandFn,
  type SpawnStdinCommandResult
}

export {
  buildDpopBoundAuthHeaders,
  type BrokerDpopProofResult,
  type CreateBrokerDpopProofInput,
  createDpopProof,
  type DpopKeyPair,
  type ExchangeBrokerIdJagInput,
  exchangeSubjectTokenForIdJag,
  generateDpopKeyPair,
  ID_JAG_TOKEN_TYPE,
  redeemIdJagForMcpToken,
  runEnterpriseManagedAuth,
  verifyDpopProof
}

export const PLUGIN_ACCOUNT_SWITCH_HEADERS = [
  "x-openagents-plugin-account",
  "x-openagents-account-profile",
  "x-psionic-plugin-account",
  "x-psionic-account",
  "agy-account"
] as const

export class X402BudgetExceededError extends Schema.TaggedError<X402BudgetExceededError>()(
  "X402BudgetExceededError",
  {
    code: Schema.Literals([
      "zero_default_budget",
      "missing_grant",
      "call_msat_exceeded",
      "turn_usd_micros_exceeded",
      "invalid_challenge_quote",
      "clearing_handler_missing",
      "clearing_rejected"
    ]),
    pluginId: Schema.String,
    quotedMsat: Schema.Number,
    quotedUsdMicros: Schema.Number,
    maxCallMsat: Schema.Number,
    maxTurnUsdMicros: Schema.Number,
    spentTurnUsdMicros: Schema.Number,
    message: Schema.String
  }
) {}

// ============================================================================
// Bounded `Grant` `x402` Spend Tracker (`maxCallMsat = 0`, `maxTurnUsdMicros = 0` Default)
// ============================================================================

export interface ParsedX402ChallengeQuote {
  readonly challengeHeader: string
  readonly quotedMsat: number
  readonly quotedUsdMicros: number
}

/**
 * Extracts `quotedMsat` and `quotedUsdMicros` from HTTP `402 Payment Required` challenge headers
 * (`WWW-Authenticate`, `X-Payment-Required`, `Pay-Required`, or JSON body fallback).
 */
export function parseX402ChallengeQuote(
  headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>,
  bodyText?: string | undefined
): ParsedX402ChallengeQuote | undefined {
  const getHeader = (name: string): string | undefined => {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === name) {
        if (typeof v === "string" && v.trim().length > 0) return v.trim()
        if (Array.isArray(v) && typeof v[0] === "string" && v[0].trim().length > 0) {
          return v[0].trim()
        }
      }
    }
    return undefined
  }

  const rawHeader =
    getHeader("www-authenticate") ??
    getHeader("x-payment-required") ??
    getHeader("payment-required") ??
    getHeader("x-402-challenge") ??
    ""

  const parseKVNum = (src: string, keys: ReadonlyArray<string>): number | undefined => {
    for (const key of keys) {
      const re = new RegExp(`\\b${key}\\s*=\\s*"?(\\d+)"?`, "i")
      const m = re.exec(src)
      if (m && m[1]) {
        const n = Number.parseInt(m[1], 10)
        if (Number.isSafeInteger(n) && n >= 0) return n
      }
    }
    return undefined
  }

  let quotedMsat = parseKVNum(rawHeader, [
    "msat",
    "amount_msat",
    "amountMsat",
    "price_msat",
    "priceMsat",
    "quotedMsat"
  ])
  let quotedUsdMicros = parseKVNum(rawHeader, [
    "usd_micros",
    "price_usd_micros",
    "usdMicros",
    "quotedUsdMicros",
    "amount_usd_micros"
  ])

  if ((quotedMsat === undefined || quotedUsdMicros === undefined) && bodyText) {
    try {
      const parsed: unknown = JSON.parse(bodyText)
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>
        for (const k of [
          "msat",
          "amount_msat",
          "amountMsat",
          "price_msat",
          "priceMsat",
          "quotedMsat"
        ]) {
          const val = rec[k]
          if (
            quotedMsat === undefined &&
            typeof val === "number" &&
            Number.isSafeInteger(val) &&
            val >= 0
          ) {
            quotedMsat = val
          }
        }
        for (const k of [
          "usd_micros",
          "price_usd_micros",
          "usdMicros",
          "quotedUsdMicros",
          "amount_usd_micros"
        ]) {
          const val = rec[k]
          if (
            quotedUsdMicros === undefined &&
            typeof val === "number" &&
            Number.isSafeInteger(val) &&
            val >= 0
          ) {
            quotedUsdMicros = val
          }
        }
      }
    } catch (err) {
      recordNonFatalError("pluginAccountBroker.parseX402Body", err)
    }
  }

  if (quotedMsat === undefined && quotedUsdMicros === undefined) {
    if (rawHeader.length === 0) return undefined
    return { challengeHeader: rawHeader, quotedMsat: 0, quotedUsdMicros: 0 }
  }

  // Default 1 sat (1,000 msat) ~= 1,000 usdMicros ($0.001) conservative fallback only if omitted;
  // preserve explicit `usd_micros="0"` so `evaluateAndSettleChallenge` rejects zero-USD drain (`C3-15`)!
  const resolvedMsat = quotedMsat ?? Math.max(1, (quotedUsdMicros ?? 0) * 1_000)
  const resolvedUsdMicros =
    quotedUsdMicros !== undefined
      ? quotedUsdMicros
      : resolvedMsat > 0
        ? Math.max(1, Math.ceil(resolvedMsat / 1_000))
        : 0

  return {
    challengeHeader: rawHeader || "x402",
    quotedMsat: resolvedMsat,
    quotedUsdMicros: resolvedUsdMicros
  }
}

const MAX_TURN_SPEND_ENTRIES = 1_024

export class X402TurnSpendTracker {
  private readonly grantsByPluginId = new Map<string, PluginGrantRecord>()
  private readonly spentUsdMicrosByPluginTurn = new Map<string, number>()
  private activeTurnId = "default"

  private makeBucketKey(pluginId: string, turnKey: string): string {
    return `${pluginId.trim().toLowerCase()}\0${turnKey}`
  }

  private setBucketSpend(pluginId: string, turnKey: string, amount: number): void {
    const key = this.makeBucketKey(pluginId, turnKey)
    if (
      !this.spentUsdMicrosByPluginTurn.has(key) &&
      this.spentUsdMicrosByPluginTurn.size >= MAX_TURN_SPEND_ENTRIES
    ) {
      const oldest = this.spentUsdMicrosByPluginTurn.keys().next().value
      if (oldest !== undefined) this.spentUsdMicrosByPluginTurn.delete(oldest)
    }
    this.spentUsdMicrosByPluginTurn.set(key, amount)
  }

  setPluginGrant(grant: PluginGrantRecord): void {
    const validated = validatePluginGrantRecord(grant)
    this.grantsByPluginId.set(validated.pluginId, validated)
  }

  revokePluginGrant(pluginId: string): void {
    this.grantsByPluginId.delete(pluginId.trim().toLowerCase())
  }

  getPluginGrant(pluginId: string): PluginGrantRecord | undefined {
    return this.grantsByPluginId.get(pluginId.trim().toLowerCase())
  }

  setActiveTurn(turnId: string): void {
    this.activeTurnId = turnId.trim() || "default"
  }

  getActiveTurn(): string {
    return this.activeTurnId
  }

  resetTurnSpend(turnId?: string | undefined, pluginId?: string | undefined): void {
    const cleanTurn = (turnId ?? this.activeTurnId).trim() || "default"
    if (pluginId !== undefined) {
      this.spentUsdMicrosByPluginTurn.delete(this.makeBucketKey(pluginId, cleanTurn))
      return
    }
    const suffix = `\0${cleanTurn}`
    for (const k of [...this.spentUsdMicrosByPluginTurn.keys()]) {
      if (k.endsWith(suffix)) this.spentUsdMicrosByPluginTurn.delete(k)
    }
  }

  refundTurnSpend(
    deltaUsdMicros: number,
    turnId?: string | undefined,
    pluginId?: string | undefined
  ): void {
    const cleanDelta = Math.max(0, Math.round(deltaUsdMicros))
    if (cleanDelta <= 0) return
    const cleanTurn = (turnId ?? this.activeTurnId).trim() || "default"
    if (pluginId !== undefined) {
      const key = this.makeBucketKey(pluginId, cleanTurn)
      const next = Math.max(0, (this.spentUsdMicrosByPluginTurn.get(key) ?? 0) - cleanDelta)
      if (next === 0) this.spentUsdMicrosByPluginTurn.delete(key)
      else this.spentUsdMicrosByPluginTurn.set(key, next)
      return
    }
    const suffix = `\0${cleanTurn}`
    let remaining = cleanDelta
    for (const [k, v] of [...this.spentUsdMicrosByPluginTurn.entries()]) {
      if (!k.endsWith(suffix) || remaining <= 0) continue
      const deduct = Math.min(v, remaining)
      remaining -= deduct
      const next = v - deduct
      if (next === 0) this.spentUsdMicrosByPluginTurn.delete(k)
      else this.spentUsdMicrosByPluginTurn.set(k, next)
    }
  }

  getTurnSpentUsdMicros(turnId?: string | undefined, pluginId?: string | undefined): number {
    const cleanTurn = (turnId ?? this.activeTurnId).trim() || "default"
    if (pluginId !== undefined) {
      return this.spentUsdMicrosByPluginTurn.get(this.makeBucketKey(pluginId, cleanTurn)) ?? 0
    }
    const suffix = `\0${cleanTurn}`
    let sum = 0
    for (const [k, v] of this.spentUsdMicrosByPluginTurn.entries()) {
      if (k.endsWith(suffix)) sum += v
    }
    return sum
  }

  /**
   * Enforces `maxCallMsat = 0` and `maxTurnUsdMicros = 0` by default unless an explicit
   * `PluginGrantRecord` budget exists, atomically holds `quotedUsdMicros` against the turn
   * ceiling prior to calling `clearingHandler.settleX402Challenge`, and refunds on rejection.
   */
  async evaluateAndSettleChallenge(input: {
    readonly pluginId: string
    readonly requestDigest: string
    readonly challengeHeader: string
    readonly quotedMsat: number
    readonly quotedUsdMicros: number
    readonly turnId?: string | undefined
    readonly grantOverride?: PluginGrantRecord | undefined
    readonly clearingHandler?: CapabilityClearingHandler | undefined
  }): Promise<X402SettlementResult> {
    const cleanPluginId = input.pluginId.trim().toLowerCase()
    const grant = input.grantOverride ?? this.grantsByPluginId.get(cleanPluginId)
    const turnKey = (input.turnId ?? this.activeTurnId).trim() || "default"
    const currentSpent = this.getTurnSpentUsdMicros(turnKey, cleanPluginId)

    const maxCallMsat = grant?.maxCallMsat ?? 0
    const maxTurnUsdMicros = grant?.maxTurnUsdMicros ?? 0
    const budgetErr = (
      code: X402BudgetExceededError["code"],
      message: string,
      spent = currentSpent,
      usd = input.quotedUsdMicros
    ): X402BudgetExceededError =>
      new X402BudgetExceededError({
        code,
        pluginId: cleanPluginId,
        quotedMsat: input.quotedMsat,
        quotedUsdMicros: usd,
        maxCallMsat,
        maxTurnUsdMicros,
        spentTurnUsdMicros: spent,
        message
      })

    if (!grant) {
      throw budgetErr(
        "missing_grant",
        `HTTP 402 refused for plugin '${cleanPluginId}': no PluginGrantRecord exists (default 0 spend).`
      )
    }
    if (maxCallMsat <= 0 || maxTurnUsdMicros <= 0) {
      throw budgetErr(
        "zero_default_budget",
        `HTTP 402 refused for plugin '${cleanPluginId}': grant enforces zero spend (maxCallMsat=${maxCallMsat}, maxTurnUsdMicros=${maxTurnUsdMicros}).`
      )
    }
    // Require `quotedUsdMicros >= 1` whenever `quotedMsat > 0` (`C3-15` zero-USD drain guard)
    if (
      !Number.isSafeInteger(input.quotedMsat) ||
      input.quotedMsat <= 0 ||
      !Number.isSafeInteger(input.quotedUsdMicros) ||
      input.quotedUsdMicros <= 0
    ) {
      throw budgetErr(
        "invalid_challenge_quote",
        `HTTP 402 refused for plugin '${cleanPluginId}': malformed or zero msat/usdMicros quote.`
      )
    }
    if (input.quotedMsat > maxCallMsat) {
      throw budgetErr(
        "call_msat_exceeded",
        `HTTP 402 quote (${input.quotedMsat} msat) exceeds plugin '${cleanPluginId}' maxCallMsat (${maxCallMsat} msat).`
      )
    }
    if (currentSpent + input.quotedUsdMicros > maxTurnUsdMicros) {
      throw budgetErr(
        "turn_usd_micros_exceeded",
        `HTTP 402 quote (${input.quotedUsdMicros} usdMicros) + turn spend (${currentSpent}) exceeds maxTurnUsdMicros (${maxTurnUsdMicros}).`
      )
    }
    if (!input.clearingHandler) {
      throw budgetErr(
        "clearing_handler_missing",
        `HTTP 402 settlement refused for plugin '${cleanPluginId}': no CapabilityClearingHandler configured.`
      )
    }

    // Atomic pre-settlement hold against `(pluginId, turnKey)` `maxTurnUsdMicros`
    const heldUsdMicros = input.quotedUsdMicros
    this.setBucketSpend(cleanPluginId, turnKey, currentSpent + heldUsdMicros)

    const ctx: X402ChallengeContext = {
      pluginId: cleanPluginId,
      releaseDigest: grant.releaseDigest,
      requestDigest: input.requestDigest,
      challengeHeader: input.challengeHeader,
      quotedMsat: input.quotedMsat,
      quotedUsdMicros: input.quotedUsdMicros,
      maxCallMsat,
      maxTurnUsdMicros
    }

    let settlement: X402SettlementResult
    try {
      settlement = await input.clearingHandler.settleX402Challenge(ctx)
    } catch (err) {
      const afterHold = this.getTurnSpentUsdMicros(turnKey, cleanPluginId) || heldUsdMicros
      this.setBucketSpend(cleanPluginId, turnKey, Math.max(0, afterHold - heldUsdMicros))
      throw err
    }

    if (!settlement.approved) {
      const afterHold = this.getTurnSpentUsdMicros(turnKey, cleanPluginId) || heldUsdMicros
      const refunded = Math.max(0, afterHold - heldUsdMicros)
      this.setBucketSpend(cleanPluginId, turnKey, refunded)
      throw budgetErr(
        "clearing_rejected",
        settlement.reason ??
          `CapabilityClearingHandler rejected HTTP 402 settlement for '${cleanPluginId}'.`,
        refunded
      )
    }

    const actualDebit = Math.max(0, Math.round(settlement.debitedUsdMicros))
    const currentWithHold = this.getTurnSpentUsdMicros(turnKey, cleanPluginId) || heldUsdMicros
    const reconciled = Math.max(0, currentWithHold - heldUsdMicros + actualDebit)
    if (reconciled > maxTurnUsdMicros) {
      const rolledBack = Math.max(0, currentWithHold - heldUsdMicros)
      this.setBucketSpend(cleanPluginId, turnKey, rolledBack)
      throw budgetErr(
        "turn_usd_micros_exceeded",
        `Settled debit (${actualDebit} usdMicros) exceeded maxTurnUsdMicros (${maxTurnUsdMicros}).`,
        rolledBack,
        actualDebit
      )
    }
    this.setBucketSpend(cleanPluginId, turnKey, reconciled)
    return settlement
  }
}

// ============================================================================
// Multi-Account Plugin Profile Broker (`AGY_ACCOUNT` Pattern)
// ============================================================================

export interface RegisterPluginAccountProfileInput {
  readonly pluginId: string
  readonly profileId: string
  readonly secretValue: string
  readonly headerName?: string | undefined
  readonly headerPrefix?: string | undefined
  readonly targetHost?: string | undefined
  readonly persistToKeychain?: boolean | undefined
  readonly setActive?: boolean | undefined
  readonly dpopKeyPair?: DpopKeyPair | boolean | undefined
  readonly dpopNonce?: string | undefined
}

export interface PluginAccountProfileMetadata {
  readonly pluginId: string
  readonly profileId: string
  readonly vaultSlotName: string
  readonly placeholder: string
  readonly headerName: string
  readonly targetHost?: string | undefined
  readonly dpopJkt?: string | undefined
  readonly active: boolean
}

interface StoredAccountProfile {
  readonly pluginId: string
  readonly profileId: string
  readonly vaultSlotName: string
  readonly placeholder: string
  readonly headerName: string
  readonly headerPrefix: string
  readonly targetHost: string | undefined
  readonly secretBytes: Buffer
}

export interface PluginAccountBrokerOptions extends KeychainSecretOperationOptions {
  readonly vault?: SecretVault | undefined
  readonly clearingHandler?: CapabilityClearingHandler | undefined
}

export interface PluginAccountBrokerShape {
  readonly vault: SecretVault
  readonly spendTracker: X402TurnSpendTracker
  readonly clearingHandler?: CapabilityClearingHandler | undefined
  readonly setPluginGrant: (grant: PluginGrantRecord) => void
  readonly revokePluginGrant: (pluginId: string) => void
  readonly getPluginGrant: (pluginId: string) => PluginGrantRecord | undefined
  readonly isPluginRevoked?: ((pluginId: string) => boolean) | undefined
  readonly registerAccountProfileEffect: (
    input: RegisterPluginAccountProfileInput
  ) => Effect.Effect<PluginAccountProfileMetadata, PluginAccountBrokerError>
  readonly switchActiveProfile: (
    pluginId: string,
    profileId: string,
    targetHost?: string | undefined
  ) => PluginAccountProfileMetadata
  readonly getActiveProfileId: (
    pluginId: string,
    targetHost?: string | undefined
  ) => string | undefined
  readonly listProfiles: (
    pluginId?: string | undefined
  ) => ReadonlyArray<PluginAccountProfileMetadata>
  readonly resolveOutboundHeaders: (input: {
    readonly pluginId: string
    readonly targetHost: string
    readonly method?: string | undefined
    readonly targetUrl?: string | undefined
    readonly dpopNonce?: string | undefined
    readonly nowMs?: number | undefined
    readonly requestHeaders?:
      | Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
      | undefined
  }) => { readonly profileId: string; readonly injectedHeaders: Readonly<Record<string, string>> }
  readonly getOrCreateDpopKeyPair: (pluginId: string, profileId: string) => DpopKeyPair
  readonly createDpopProofForProfile: (input: CreateBrokerDpopProofInput) => BrokerDpopProofResult
  readonly exchangeIdJagAccountProfileEffect: (input: ExchangeBrokerIdJagInput) => Effect.Effect<
    {
      readonly profile: PluginAccountProfileMetadata
      readonly token: OAuthExtensionTokenResult
      readonly dpopJkt?: string | undefined
    },
    PluginAccountBrokerError | OAuthExtensionError | OAuthEndpointSecurityError,
    HttpClient.HttpClient
  >
  readonly buildChildPlaceholderEnv: (pluginId: string) => Readonly<Record<string, string>>
  readonly getAllScrubSecrets: () => ReadonlyArray<string>
  readonly interceptX402Challenge: (input: {
    readonly pluginId: string
    readonly requestDigest: string
    readonly challengeHeader: string
    readonly quotedMsat: number
    readonly quotedUsdMicros: number
    readonly turnId?: string | undefined
    readonly grantOverride?: PluginGrantRecord | undefined
    readonly clearingHandler?: CapabilityClearingHandler | undefined
  }) => Promise<X402SettlementResult>
  readonly dispose: () => void
}

export function extractRequestedAccountProfileHeader(
  headers?: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
): string | undefined {
  if (!headers) return undefined
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase()
    if ((PLUGIN_ACCOUNT_SWITCH_HEADERS as ReadonlyArray<string>).includes(lower)) {
      const str = typeof v === "string" ? v.trim() : Array.isArray(v) ? (v[0] ?? "").trim() : ""
      if (str.length > 0) return str.toLowerCase()
    }
  }
  return undefined
}

export function isPluginAccountSwitchHeader(headerName: string): boolean {
  return (PLUGIN_ACCOUNT_SWITCH_HEADERS as ReadonlyArray<string>).includes(
    headerName.trim().toLowerCase()
  )
}

export class PluginAccountBrokerService {
  readonly vault: SecretVault
  readonly spendTracker: X402TurnSpendTracker
  private readonly options: PluginAccountBrokerOptions
  private readonly profilesByPlugin = new Map<string, Map<string, StoredAccountProfile>>()
  private readonly activeProfileByPluginKey = new Map<string, string>()
  private readonly revokedPluginIds = new Set<string>()
  private readonly dpopRegistry = new PluginBrokerDpopRegistry()
  private disposed = false

  constructor(options: PluginAccountBrokerOptions = {}) {
    this.options = options
    this.vault = options.vault ?? new SessionNonceSecretVault()
    this.spendTracker = new X402TurnSpendTracker()
  }

  get clearingHandler(): CapabilityClearingHandler | undefined {
    return this.options.clearingHandler
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new PluginAccountBrokerError({
        code: "broker_disposed",
        message: "PluginAccountBroker has been disposed and zeroed."
      })
    }
  }

  private makeActiveScopeKey(pluginId: string, targetHost?: string | undefined): string {
    const p = pluginId.trim().toLowerCase()
    const h = targetHost?.trim().toLowerCase()
    return h ? `${p}@${h}` : p
  }

  setPluginGrant(grant: PluginGrantRecord): void {
    this.assertNotDisposed()
    const validated = validatePluginGrantRecord(grant)
    this.revokedPluginIds.delete(validated.pluginId)
    this.spendTracker.setPluginGrant(validated)
    const pluginMap = this.profilesByPlugin.get(validated.pluginId)
    if (pluginMap && !this.vault.isDisposed()) {
      for (const entry of pluginMap.values()) {
        this.vault.register(entry.vaultSlotName, entry.secretBytes.toString("utf8"), {
          allowedHosts: validated.allowedHosts
        })
      }
    }
  }

  revokePluginGrant(pluginId: string): void {
    const cleanPlugin = pluginId.trim().toLowerCase()
    this.revokedPluginIds.add(cleanPlugin)
    this.spendTracker.revokePluginGrant(cleanPlugin)
    this.dpopRegistry.clearPlugin(cleanPlugin)
    const pluginMap = this.profilesByPlugin.get(cleanPlugin)
    if (pluginMap && !this.vault.isDisposed()) {
      for (const entry of pluginMap.values()) this.vault.unregister(entry.vaultSlotName)
    }
  }

  isPluginRevoked(pluginId: string): boolean {
    return this.revokedPluginIds.has(pluginId.trim().toLowerCase())
  }

  getPluginGrant(pluginId: string): PluginGrantRecord | undefined {
    return this.spendTracker.getPluginGrant(pluginId)
  }

  readonly registerAccountProfileEffect = (
    input: RegisterPluginAccountProfileInput
  ): Effect.Effect<PluginAccountProfileMetadata, PluginAccountBrokerError> => {
    const self = this
    return Effect.gen(function* () {
      self.assertNotDisposed()
      const cleanPlugin = input.pluginId.trim().toLowerCase()
      if (!isValidPluginId(cleanPlugin)) {
        return yield* new PluginAccountBrokerError({
          code: "invalid_plugin_id",
          pluginId: input.pluginId,
          message: `Invalid pluginId '${input.pluginId}'.`
        })
      }
      const cleanProfile = input.profileId.trim().toLowerCase()
      if (!/^[a-z0-9._-]+$/.test(cleanProfile)) {
        return yield* new PluginAccountBrokerError({
          code: "invalid_profile_id",
          pluginId: cleanPlugin,
          profileId: input.profileId,
          message: `Invalid profileId '${input.profileId}'.`
        })
      }

      const boundDpop =
        input.dpopKeyPair === true
          ? self.dpopRegistry.bind(cleanPlugin, cleanProfile, undefined, input.dpopNonce)
          : input.dpopKeyPair && typeof input.dpopKeyPair === "object"
            ? self.dpopRegistry.bind(cleanPlugin, cleanProfile, input.dpopKeyPair, input.dpopNonce)
            : undefined
      const headerName = (input.headerName ?? "Authorization").trim() || "Authorization"
      const headerPrefix =
        input.headerPrefix ??
        (headerName.toLowerCase() === "authorization" ? (boundDpop ? "DPoP " : "Bearer ") : "")
      const cleanHost = input.targetHost?.trim().toLowerCase()
      const grant = self.spendTracker.getPluginGrant(cleanPlugin)
      const allowedHosts =
        grant && grant.allowedHosts.length > 0 ? grant.allowedHosts : cleanHost ? [cleanHost] : []

      if (input.persistToKeychain !== false) {
        yield* storePluginSecretInKeychainEffect(
          {
            pluginId: cleanPlugin,
            profileId: cleanProfile,
            slotName: headerName.toLowerCase(),
            secretValue: input.secretValue
          },
          self.options
        )
      }

      const safeSlotName = `plg_${cleanPlugin.replace(/\//g, "_")}_${cleanProfile}_${headerName.toLowerCase().replace(/[^a-z0-9_]/g, "_")}`
      const placeholder = self.vault.register(safeSlotName, input.secretValue, { allowedHosts })

      let pluginMap = self.profilesByPlugin.get(cleanPlugin)
      if (!pluginMap) {
        pluginMap = new Map()
        self.profilesByPlugin.set(cleanPlugin, pluginMap)
      }
      pluginMap.get(cleanProfile)?.secretBytes.fill(0)

      const stored: StoredAccountProfile = {
        pluginId: cleanPlugin,
        profileId: cleanProfile,
        vaultSlotName: safeSlotName,
        placeholder,
        headerName,
        headerPrefix,
        targetHost: cleanHost,
        secretBytes: Buffer.from(input.secretValue, "utf8")
      }
      pluginMap.set(cleanProfile, stored)

      const scopeKey = self.makeActiveScopeKey(cleanPlugin, cleanHost)
      const shouldActivate =
        input.setActive === true ||
        (!self.activeProfileByPluginKey.has(scopeKey) &&
          !self.activeProfileByPluginKey.has(cleanPlugin))
      if (shouldActivate) {
        self.activeProfileByPluginKey.set(scopeKey, cleanProfile)
        if (!cleanHost || !self.activeProfileByPluginKey.has(cleanPlugin)) {
          self.activeProfileByPluginKey.set(cleanPlugin, cleanProfile)
        }
      }
      return self.toMetadata(stored)
    })
  }

  private toMetadata(stored: StoredAccountProfile): PluginAccountProfileMetadata {
    const active = this.getActiveProfileId(stored.pluginId, stored.targetHost) === stored.profileId
    const dpopEntry = this.dpopRegistry.get(stored.pluginId, stored.profileId)
    return {
      pluginId: stored.pluginId,
      profileId: stored.profileId,
      vaultSlotName: stored.vaultSlotName,
      placeholder: stored.placeholder,
      headerName: stored.headerName,
      ...(stored.targetHost !== undefined ? { targetHost: stored.targetHost } : {}),
      ...(dpopEntry ? { dpopJkt: dpopEntry.keyPair.jkt } : {}),
      active
    }
  }

  switchActiveProfile(
    pluginId: string,
    profileId: string,
    targetHost?: string | undefined
  ): PluginAccountProfileMetadata {
    this.assertNotDisposed()
    const cleanPlugin = pluginId.trim().toLowerCase()
    const cleanProfile = profileId.trim().toLowerCase()
    const found = this.profilesByPlugin.get(cleanPlugin)?.get(cleanProfile)
    if (!found) {
      throw new PluginAccountBrokerError({
        code: "unknown_account_profile",
        pluginId: cleanPlugin,
        profileId: cleanProfile,
        message: `Account profile '${cleanProfile}' is not registered for plugin '${cleanPlugin}'.`
      })
    }
    this.activeProfileByPluginKey.set(
      this.makeActiveScopeKey(cleanPlugin, targetHost ?? found.targetHost),
      cleanProfile
    )
    if (!targetHost) this.activeProfileByPluginKey.set(cleanPlugin, cleanProfile)
    return this.toMetadata(found)
  }

  getActiveProfileId(pluginId: string, targetHost?: string | undefined): string | undefined {
    const cleanPlugin = pluginId.trim().toLowerCase()
    if (targetHost) {
      const hostScoped = this.activeProfileByPluginKey.get(
        this.makeActiveScopeKey(cleanPlugin, targetHost)
      )
      if (hostScoped) return hostScoped
    }
    return this.activeProfileByPluginKey.get(cleanPlugin)
  }

  listProfiles(pluginId?: string | undefined): ReadonlyArray<PluginAccountProfileMetadata> {
    if (this.disposed) return []
    const out: Array<PluginAccountProfileMetadata> = []
    if (pluginId) {
      const map = this.profilesByPlugin.get(pluginId.trim().toLowerCase())
      if (!map) return []
      for (const entry of map.values()) out.push(this.toMetadata(entry))
      return out
    }
    for (const map of this.profilesByPlugin.values()) {
      for (const entry of map.values()) out.push(this.toMetadata(entry))
    }
    return out
  }

  resolveOutboundHeaders(input: {
    readonly pluginId: string
    readonly targetHost: string
    readonly method?: string | undefined
    readonly targetUrl?: string | undefined
    readonly dpopNonce?: string | undefined
    readonly nowMs?: number | undefined
    readonly requestHeaders?:
      | Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
      | undefined
  }): { readonly profileId: string; readonly injectedHeaders: Readonly<Record<string, string>> } {
    this.assertNotDisposed()
    const cleanPlugin = input.pluginId.trim().toLowerCase()
    const cleanHost = input.targetHost
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "")

    const grant = this.spendTracker.getPluginGrant(cleanPlugin)
    if (!grant || !hostnameMatchesSecretAllowlist(cleanHost, grant.allowedHosts)) {
      throw new PluginAccountBrokerError({
        code: "host_not_granted",
        pluginId: cleanPlugin,
        message: `Target host '${cleanHost}' is not in PluginGrantRecord.allowedHosts for plugin '${cleanPlugin}'.`
      })
    }

    const pluginMap = this.profilesByPlugin.get(cleanPlugin)
    if (!pluginMap || pluginMap.size === 0) return { profileId: "none", injectedHeaders: {} }

    const selectedProfileId =
      extractRequestedAccountProfileHeader(input.requestHeaders) ??
      this.getActiveProfileId(cleanPlugin, cleanHost)
    if (!selectedProfileId) return { profileId: "none", injectedHeaders: {} }

    const entry = pluginMap.get(selectedProfileId)
    if (!entry) {
      throw new PluginAccountBrokerError({
        code: "unknown_account_profile",
        pluginId: cleanPlugin,
        profileId: selectedProfileId,
        message: `Requested account profile '${selectedProfileId}' is not registered for plugin '${cleanPlugin}'.`
      })
    }
    if (entry.targetHost && !hostnameMatchesSecretAllowlist(cleanHost, [entry.targetHost])) {
      throw new PluginAccountBrokerError({
        code: "host_not_granted",
        pluginId: cleanPlugin,
        profileId: selectedProfileId,
        message: `Account profile '${selectedProfileId}' is restricted to host '${entry.targetHost}' (got '${cleanHost}').`
      })
    }

    const rawSecret = entry.secretBytes.toString("utf8")
    const dpopEntry = this.dpopRegistry.get(cleanPlugin, entry.profileId)
    if (dpopEntry) {
      const bound = buildDpopBoundAuthHeaders({
        accessToken: rawSecret,
        keyPair: dpopEntry.keyPair,
        method: input.method ?? "POST",
        url: input.targetUrl ?? `https://${cleanHost}/`,
        nonce: input.dpopNonce ?? dpopEntry.nonce,
        nowMs: input.nowMs
      })
      return {
        profileId: entry.profileId,
        injectedHeaders: {
          [entry.headerName]:
            entry.headerName.toLowerCase() === "authorization"
              ? bound.Authorization
              : `${entry.headerPrefix}${rawSecret}`,
          DPoP: bound.DPoP
        }
      }
    }
    return {
      profileId: entry.profileId,
      injectedHeaders: { [entry.headerName]: `${entry.headerPrefix}${rawSecret}` }
    }
  }

  getOrCreateDpopKeyPair(pluginId: string, profileId: string): DpopKeyPair {
    this.assertNotDisposed()
    return this.dpopRegistry.bind(pluginId, profileId)
  }

  createDpopProofForProfile(input: CreateBrokerDpopProofInput): BrokerDpopProofResult {
    this.assertNotDisposed()
    const cleanPlugin = input.pluginId.trim().toLowerCase()
    const selectedProfile =
      (input.profileId?.trim().toLowerCase() || this.getActiveProfileId(cleanPlugin)) ?? ""
    const entry = this.profilesByPlugin.get(cleanPlugin)?.get(selectedProfile)
    if (!entry) {
      throw new PluginAccountBrokerError({
        code: "unknown_account_profile",
        pluginId: cleanPlugin,
        ...(selectedProfile ? { profileId: selectedProfile } : {}),
        message: `No active account profile for plugin '${cleanPlugin}'.`
      })
    }
    const keyPair = this.dpopRegistry.bind(cleanPlugin, entry.profileId, undefined, input.nonce)
    const dpopState = this.dpopRegistry.get(cleanPlugin, entry.profileId)
    const rawSecret = entry.secretBytes.toString("utf8")
    const headers = buildDpopBoundAuthHeaders({
      accessToken: rawSecret,
      keyPair,
      method: input.method,
      url: input.targetUrl,
      nonce: input.nonce ?? dpopState?.nonce,
      nowMs: input.nowMs
    })
    return {
      profileId: entry.profileId,
      jkt: keyPair.jkt,
      authorization: headers.Authorization,
      dpopProof: headers.DPoP
    }
  }

  readonly exchangeIdJagAccountProfileEffect = (
    input: ExchangeBrokerIdJagInput
  ): Effect.Effect<
    {
      readonly profile: PluginAccountProfileMetadata
      readonly token: OAuthExtensionTokenResult
      readonly dpopJkt?: string | undefined
    },
    PluginAccountBrokerError | OAuthExtensionError | OAuthEndpointSecurityError,
    HttpClient.HttpClient
  > => {
    const self = this
    return Effect.gen(function* () {
      self.assertNotDisposed()
      const dpopKeyPair =
        input.bindDpop === true
          ? self.dpopRegistry.bind(input.pluginId, input.profileId)
          : input.bindDpop && typeof input.bindDpop === "object"
            ? self.dpopRegistry.bind(input.pluginId, input.profileId, input.bindDpop)
            : input.dpopKeyPair
              ? self.dpopRegistry.bind(input.pluginId, input.profileId, input.dpopKeyPair)
              : undefined
      const token = yield* runEnterpriseManagedAuth({ ...input, dpopKeyPair })
      const profile = yield* self.registerAccountProfileEffect({
        pluginId: input.pluginId,
        profileId: input.profileId,
        secretValue: token.accessToken,
        targetHost: input.targetHost ?? new URL(input.resourceUrl).hostname,
        ...(dpopKeyPair ? { dpopKeyPair, headerPrefix: "DPoP " } : {}),
        ...(token.dpopNonce ? { dpopNonce: token.dpopNonce } : {}),
        persistToKeychain: input.persistToKeychain ?? false,
        setActive: input.setActive ?? true
      })
      return { profile, token, ...(dpopKeyPair ? { dpopJkt: dpopKeyPair.jkt } : {}) }
    })
  }

  buildChildPlaceholderEnv(pluginId: string): Readonly<Record<string, string>> {
    this.assertNotDisposed()
    const cleanPlugin = pluginId.trim().toLowerCase()
    const activeId = this.getActiveProfileId(cleanPlugin)
    const envPrefix = `OA_PLUGIN_${cleanPlugin.replace(/[^a-z0-9]/gi, "_").toUpperCase()}`
    const out: Record<string, string> = {}
    if (activeId) {
      out[`${envPrefix}_ACCOUNT`] = activeId
      const activeEntry = this.profilesByPlugin.get(cleanPlugin)?.get(activeId)
      if (activeEntry) out[`${envPrefix}_TOKEN`] = activeEntry.placeholder
    }
    return out
  }

  getAllScrubSecrets(): ReadonlyArray<string> {
    if (this.disposed) return []
    const secrets = new Set<string>()
    for (const item of this.vault.getScrubEntries()) {
      if (item.secretValue.length > 0) secrets.add(item.secretValue)
    }
    for (const map of this.profilesByPlugin.values()) {
      for (const entry of map.values()) {
        const val = entry.secretBytes.toString("utf8")
        if (val.length > 0) secrets.add(val)
      }
    }
    return [...secrets]
  }

  async interceptX402Challenge(input: {
    readonly pluginId: string
    readonly requestDigest: string
    readonly challengeHeader: string
    readonly quotedMsat: number
    readonly quotedUsdMicros: number
    readonly turnId?: string | undefined
    readonly grantOverride?: PluginGrantRecord | undefined
    readonly clearingHandler?: CapabilityClearingHandler | undefined
  }): Promise<X402SettlementResult> {
    this.assertNotDisposed()
    return this.spendTracker.evaluateAndSettleChallenge({
      ...input,
      clearingHandler: input.clearingHandler ?? this.options.clearingHandler
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.dpopRegistry.clearAll()
    for (const map of this.profilesByPlugin.values()) {
      for (const entry of map.values()) entry.secretBytes.fill(0)
      map.clear()
    }
    this.profilesByPlugin.clear()
    this.activeProfileByPluginKey.clear()
  }
}

export class PluginAccountBroker extends Context.Service<
  PluginAccountBroker,
  PluginAccountBrokerShape
>()("@openagentsinc/agent/sandbox/PluginAccountBroker") {}

export const makePluginAccountBroker = (
  options?: PluginAccountBrokerOptions
): PluginAccountBrokerShape => new PluginAccountBrokerService(options)

export const makePluginAccountBrokerLayer = (
  options?: PluginAccountBrokerOptions
): Layer.Layer<PluginAccountBroker> =>
  Layer.effect(
    PluginAccountBroker,
    Effect.acquireRelease(
      Effect.sync(() => makePluginAccountBroker(options)),
      (broker) => Effect.sync(() => broker.dispose())
    )
  )

/**
 * Multi-tenant `(accountId, projectId, connectorId)` profile & `x402` spend coordinator
 * shared by `apps/web/src/mcp/Gateway.ts` for header-only account swaps and `402` budget enforcement.
 */
export class ConnectorMultiAccountState {
  readonly spendTracker: X402TurnSpendTracker
  private readonly accountBroker: PluginAccountBrokerShape | undefined
  private readonly clearingHandler: CapabilityClearingHandler | undefined
  private readonly profiles = new Map<
    string,
    Map<string, { readonly headerName: string; readonly secretBytes: Buffer }>
  >()
  private readonly activeProfile = new Map<string, string>()

  constructor(opts?: {
    readonly spendTracker?: X402TurnSpendTracker | undefined
    readonly accountBroker?: PluginAccountBrokerShape | undefined
    readonly clearingHandler?: CapabilityClearingHandler | undefined
  }) {
    this.spendTracker =
      opts?.spendTracker ?? opts?.accountBroker?.spendTracker ?? new X402TurnSpendTracker()
    this.accountBroker = opts?.accountBroker
    this.clearingHandler = opts?.clearingHandler
  }

  setPluginGrant(grant: PluginGrantRecord): void {
    this.spendTracker.setPluginGrant(grant)
    this.accountBroker?.setPluginGrant(grant)
  }

  switchProfile(input: {
    readonly scopeKey: string
    readonly connectorId: string
    readonly profileId: string
    readonly secretValue?: string | undefined
    readonly headerName?: string | undefined
  }): { readonly connectorId: string; readonly activeProfileId: string } {
    const cleanProfile = input.profileId.trim().toLowerCase()
    if (!/^[a-z0-9._-]+$/i.test(cleanProfile)) {
      throw new PluginAccountBrokerError({
        code: "invalid_profile_id",
        pluginId: input.connectorId,
        profileId: input.profileId,
        message: `Invalid account profile '${input.profileId}'`
      })
    }
    if (input.secretValue !== undefined && input.secretValue.length > 0) {
      let pMap = this.profiles.get(input.scopeKey)
      if (!pMap) {
        pMap = new Map()
        this.profiles.set(input.scopeKey, pMap)
      }
      pMap.get(cleanProfile)?.secretBytes.fill(0)
      pMap.set(cleanProfile, {
        headerName: (input.headerName ?? "Authorization").trim() || "Authorization",
        secretBytes: Buffer.from(input.secretValue, "utf8")
      })
    } else if (!this.profiles.get(input.scopeKey)?.has(cleanProfile)) {
      if (!this.accountBroker) {
        throw new PluginAccountBrokerError({
          code: "unknown_account_profile",
          pluginId: input.connectorId,
          profileId: cleanProfile,
          message: `Account profile '${cleanProfile}' is not registered on connector '${input.connectorId}'`
        })
      }
      this.accountBroker.switchActiveProfile(input.connectorId, cleanProfile)
    }
    this.activeProfile.set(input.scopeKey, cleanProfile)
    return { connectorId: input.connectorId, activeProfileId: cleanProfile }
  }

  applyProfileHeaders(input: {
    readonly scopeKey: string
    readonly connectorId: string
    readonly connectorUrl: string
    readonly baseHeaders: Record<string, string>
    readonly requestedProfileId?: string | undefined
  }): { readonly applied: boolean; readonly headers: Record<string, string> } {
    const selected =
      input.requestedProfileId?.trim().toLowerCase() || this.activeProfile.get(input.scopeKey)
    if (!selected) return { applied: false, headers: input.baseHeaders }

    const pEntry = this.profiles.get(input.scopeKey)?.get(selected)
    if (pEntry) {
      const rawSecret = pEntry.secretBytes.toString("utf8")
      input.baseHeaders[pEntry.headerName.toLowerCase()] =
        pEntry.headerName.toLowerCase() === "authorization" ? `Bearer ${rawSecret}` : rawSecret
      return { applied: true, headers: input.baseHeaders }
    }
    if (this.accountBroker) {
      const targetHost = new URL(input.connectorUrl).hostname
      const resolved = this.accountBroker.resolveOutboundHeaders({
        pluginId: input.connectorId,
        targetHost,
        targetUrl: input.connectorUrl,
        requestHeaders: { "x-openagents-plugin-account": selected }
      })
      for (const [k, v] of Object.entries(resolved.injectedHeaders))
        input.baseHeaders[k.toLowerCase()] = v
      return { applied: true, headers: input.baseHeaders }
    }
    if (input.requestedProfileId) {
      throw new PluginAccountBrokerError({
        code: "unknown_account_profile",
        pluginId: input.connectorId,
        profileId: selected,
        message: `Account profile '${selected}' is not configured for connector '${input.connectorId}'`
      })
    }
    return { applied: false, headers: input.baseHeaders }
  }

  collectSecrets(
    scopeKey: string,
    extras: ReadonlyArray<string | undefined>
  ): ReadonlyArray<string> {
    const out = new Set<string>()
    for (const ex of extras) if (ex && ex.length >= 6) out.add(ex)
    const pMap = this.profiles.get(scopeKey)
    if (pMap) {
      for (const entry of pMap.values()) {
        const v = entry.secretBytes.toString("utf8")
        if (v.length >= 6) out.add(v)
      }
    }
    if (this.accountBroker) {
      for (const s of this.accountBroker.getAllScrubSecrets()) if (s.length >= 6) out.add(s)
    }
    return [...out]
  }

  settleX402(input: {
    readonly pluginId: string
    readonly method: string
    readonly targetUrl: string
    readonly bodyText: string
    readonly responseHeaders: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
    readonly responseBody: string
    readonly turnId?: string | undefined
  }): Promise<X402SettlementResult> {
    const quote = parseX402ChallengeQuote(input.responseHeaders, input.responseBody)
    const requestDigest = crypto
      .createHash("sha256")
      .update(`${input.method}\0${input.targetUrl}\0${input.bodyText}`)
      .digest("hex")
    return this.spendTracker.evaluateAndSettleChallenge({
      pluginId: input.pluginId.toLowerCase(),
      requestDigest,
      challengeHeader: quote?.challengeHeader ?? "x402",
      quotedMsat: quote?.quotedMsat ?? 0,
      quotedUsdMicros: quote?.quotedUsdMicros ?? 0,
      turnId: input.turnId,
      clearingHandler: this.clearingHandler
    })
  }
}
