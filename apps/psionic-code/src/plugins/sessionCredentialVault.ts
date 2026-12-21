/**
 * Layer 2 — Live Session `SessionNonceSecretVault` + `LastHopCredentialProxy` Coordinator
 * (`ARC-05` `#14948`).
 *
 * Bridges `SessionNonceSecretVault` (`⟦secret:<nonce>:<name>⟧` placeholder minting) and
 * `LastHopCredentialProxy` (DNS-pinned last-hop credential substitution + response scrubbing)
 * into live `ChatSession` tool execution (`turnToolExecutor.ts` + `execute_batch` inner tools):
 * - Fast-path zero-overhead no-op when 0 secrets and 0 plugin upstreams are configured.
 * - Mints `⟦secret:<nonce>:<name>⟧` placeholders on user input/context so raw secrets never
 *   enter prompt history or child `process.env` / `argv`.
 * - Enforces host/command boundary authorization before outbound substitution and delegates
 *   last-hop HTTP(S) injection to `LastHopCredentialProxy`.
 * - Scrubs plaintext, URL-encoded, Base64, Base64url, and Hex secret variants from all tool
 *   outputs (`content`, `preview`, `rawOutput`) before LLM ingestion.
 */
import { AuthorRoyaltySweeper } from "@openagentsinc/agent/clearing/authorRoyaltySweeper.ts"
import {
  X402ClearingBroker,
  type X402PaymentRailDriver
} from "@openagentsinc/agent/clearing/x402Broker.ts"
import {
  startLastHopCredentialProxy,
  type LastHopCredentialProxyHandle,
  type LastHopCredentialProxyOptions,
  type LastHopReceiptSettledCallback,
  type PluginMcpUpstreamConfig
} from "@openagentsinc/agent/sandbox/lastHopCredentialProxy.ts"
import { X402TurnSpendTracker } from "@openagentsinc/agent/sandbox/pluginAccountBroker.ts"
import { isSensitiveEnvKey } from "@openagentsinc/agent/sandbox/secretScrub.ts"
import {
  scrubSecretsWithIntervals,
  SecretVault,
  SecretVaultBoundaryError,
  SessionNonceSecretVault,
  type SecretBoundaryContext,
  type SecretRegistrationPolicy
} from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import type {
  WorkspaceToolOutput,
  WorkspaceToolSandboxOptions
} from "@openagentsinc/agent/tools/workspace/types.ts"
import type { PluginGrantRecord } from "@openagentsinc/shared/plugin-vnext.ts"
import { getLiveWalletClearingBridge, type WalletSpendPolicyCaps } from "./clearingRuntimeHooks.ts"

export interface SessionSecretSpec {
  readonly value: string
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  readonly allowedCommands?: ReadonlyArray<string> | undefined
}

export interface SessionCredentialVaultOptions {
  readonly sessionId?: string | undefined
  readonly sessionsRoot?: string | undefined
  readonly sessionNonce?: string | undefined
  readonly vault?: SessionNonceSecretVault | undefined
  readonly secrets?: Readonly<Record<string, string | SessionSecretSpec>> | undefined
  readonly ingestEnv?: Readonly<Record<string, string | undefined>> | undefined
  readonly ingestEnvAllowHosts?: ReadonlyArray<string> | undefined
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  readonly allowPlainHttpTargets?: boolean | undefined
  readonly pluginUpstreams?: ReadonlyArray<PluginMcpUpstreamConfig> | undefined
  readonly clearingBroker?: X402ClearingBroker | undefined
  readonly spendTracker?: X402TurnSpendTracker | undefined
  readonly walletSpendPolicy?: WalletSpendPolicyCaps | undefined
  readonly railDriver?: X402PaymentRailDriver | undefined
  readonly royaltySweeper?: AuthorRoyaltySweeper | undefined
  readonly initialBalanceUsdMicros?: number | undefined
  readonly monthlyCapUsdMicros?: number | undefined
  readonly onReceiptSettled?: LastHopReceiptSettledCallback | undefined
  readonly proxyOptions?: Omit<LastHopCredentialProxyOptions, "vault"> | undefined
}

export type OutboundToolArgsPreparation =
  | { readonly ok: true; readonly rawArgs: string; readonly mintedCount: number }
  | { readonly ok: false; readonly error: string }

const EMBEDDED_HTTP_URL_RE = /https?:\/\/[^\s"'`<>)\]]+/gi

function extractEmbeddedUrls(text: string): ReadonlyArray<string> {
  EMBEDDED_HTTP_URL_RE.lastIndex = 0
  const urls: Array<string> = []
  let m = EMBEDDED_HTTP_URL_RE.exec(text)
  while (m !== null) {
    const candidate = m[0]!
    if (!urls.includes(candidate)) {
      urls.push(candidate)
    }
    m = EMBEDDED_HTTP_URL_RE.exec(text)
  }
  return urls
}

const VAULT_MANAGER_BY_VAULT = new WeakMap<SecretVault, SessionCredentialVaultManager>()

export function resolveSessionCredentialVaultManager(
  vault: SecretVault | undefined
): SessionCredentialVaultManager | undefined {
  return vault ? VAULT_MANAGER_BY_VAULT.get(vault) : undefined
}

export class SessionCredentialVaultManager {
  readonly vault: SessionNonceSecretVault
  private readonly ownsVault: boolean
  private readonly options: SessionCredentialVaultOptions
  private proxyHandle: LastHopCredentialProxyHandle | undefined
  private proxyInitPromise: Promise<LastHopCredentialProxyHandle | undefined> | null = null
  private pendingUpstreams: Array<PluginMcpUpstreamConfig>
  private readonly upstreamsByKey = new Map<string, PluginMcpUpstreamConfig>()
  private readonly baseGrantByKey = new Map<string, PluginGrantRecord | undefined>()
  private readonly revokedPluginIds = new Set<string>()
  private clearingBrokerInstance: X402ClearingBroker | undefined
  private spendTrackerInstance: X402TurnSpendTracker | undefined
  private explicitWalletPolicy: WalletSpendPolicyCaps | undefined
  private readonly receiptListeners = new Set<LastHopReceiptSettledCallback>()
  private disposed = false

  constructor(options: SessionCredentialVaultOptions = {}) {
    this.options = options
    this.ownsVault = options.vault === undefined
    this.vault =
      options.vault ??
      new SessionNonceSecretVault(
        options.sessionNonce !== undefined ? { sessionNonce: options.sessionNonce } : {}
      )
    VAULT_MANAGER_BY_VAULT.set(this.vault, this)
    this.clearingBrokerInstance = options.clearingBroker
    this.spendTrackerInstance =
      options.spendTracker ?? options.proxyOptions?.accountBroker?.spendTracker
    this.explicitWalletPolicy = options.walletSpendPolicy
    this.pendingUpstreams = []
    for (const item of options.pluginUpstreams ?? []) {
      const cleanKey = item.pluginId.trim().toLowerCase()
      const normalized = { ...item, pluginId: cleanKey }
      this.pendingUpstreams.push(normalized)
      this.upstreamsByKey.set(cleanKey, normalized)
      this.baseGrantByKey.set(cleanKey, normalized.grant)
      if (normalized.grant) {
        this.getSpendTracker().setPluginGrant(normalized.grant)
      }
    }

    if (options.secrets) {
      for (const [name, rawSpec] of Object.entries(options.secrets)) {
        if (typeof rawSpec === "string") {
          if (rawSpec.length > 0) {
            this.vault.register(name, rawSpec)
          }
        } else if (rawSpec.value.length > 0) {
          this.vault.register(name, rawSpec.value, {
            allowedHosts: rawSpec.allowedHosts,
            allowedCommands: rawSpec.allowedCommands
          })
        }
      }
    }

    if (options.ingestEnv) {
      this.ingestEnvironmentSecrets(options.ingestEnv, {
        allowedHosts: options.ingestEnvAllowHosts
      })
    }
  }

  hasActiveSecrets(): boolean {
    return !this.disposed && !this.vault.isDisposed() && this.vault.size() > 0
  }

  hasPendingProxyWork(): boolean {
    return (
      this.hasActiveSecrets() || this.pendingUpstreams.length > 0 || this.revokedPluginIds.size > 0
    )
  }

  hasConfiguredUpstreams(): boolean {
    return this.upstreamsByKey.size > 0 || this.pendingUpstreams.length > 0
  }

  registerSecret(name: string, secretValue: string, policy?: SecretRegistrationPolicy): string {
    return this.vault.register(name, secretValue, policy)
  }

  ingestEnvironmentSecrets(
    env: Readonly<Record<string, string | undefined>>,
    policy?: SecretRegistrationPolicy
  ): Readonly<Record<string, string>> {
    const minted: Record<string, string> = {}
    for (const [key, val] of Object.entries(env)) {
      if (typeof val !== "string" || val.trim().length < 6) continue
      if (!isSensitiveEnvKey(key)) continue
      minted[key] = this.vault.register(key, val, policy)
    }
    return minted
  }

  registerPluginUpstream(upstream: PluginMcpUpstreamConfig): string | undefined {
    const cleanKey = upstream.pluginId.trim().toLowerCase()
    this.revokedPluginIds.delete(cleanKey)
    const normalized: PluginMcpUpstreamConfig = { ...upstream, pluginId: cleanKey }
    this.upstreamsByKey.set(cleanKey, normalized)
    this.baseGrantByKey.set(cleanKey, normalized.grant)
    if (normalized.grant) {
      this.getSpendTracker().setPluginGrant(normalized.grant)
    }
    if (this.proxyHandle) {
      return this.proxyHandle.registerPluginUpstream(normalized)
    }
    const existingIdx = this.pendingUpstreams.findIndex(
      (u) => u.pluginId.toLowerCase() === cleanKey
    )
    if (existingIdx >= 0) {
      this.pendingUpstreams[existingIdx] = normalized
    } else {
      this.pendingUpstreams.push(normalized)
    }
    return undefined
  }

  applyWalletDerivedGrant(pluginId: string, derivedGrant: PluginGrantRecord): void {
    const cleanKey = pluginId.trim().toLowerCase()
    if (this.revokedPluginIds.has(cleanKey)) {
      return
    }
    this.getSpendTracker().setPluginGrant(derivedGrant)
    const existingUpstream = this.upstreamsByKey.get(cleanKey)
    if (!existingUpstream) {
      return
    }
    const updated: PluginMcpUpstreamConfig = { ...existingUpstream, grant: derivedGrant }
    this.upstreamsByKey.set(cleanKey, updated)
    if (this.proxyHandle) {
      this.proxyHandle.registerPluginUpstream(updated)
      return
    }
    const existingIdx = this.pendingUpstreams.findIndex(
      (u) => u.pluginId.toLowerCase() === cleanKey
    )
    if (existingIdx >= 0) {
      this.pendingUpstreams[existingIdx] = updated
    } else {
      this.pendingUpstreams.push(updated)
    }
  }

  getBasePluginGrant(pluginId: string): PluginGrantRecord | undefined {
    return this.baseGrantByKey.get(pluginId.trim().toLowerCase())
  }

  revokePluginUpstream(pluginId: string): boolean {
    const cleanKey = pluginId.trim().toLowerCase()
    if (cleanKey.length === 0) return false
    this.revokedPluginIds.add(cleanKey)
    const hadConfigured = this.upstreamsByKey.delete(cleanKey)
    this.baseGrantByKey.delete(cleanKey)
    this.pendingUpstreams = this.pendingUpstreams.filter(
      (u) => u.pluginId.toLowerCase() !== cleanKey
    )
    this.spendTrackerInstance?.revokePluginGrant(cleanKey)
    const proxyRevoked = this.proxyHandle?.revokePluginUpstream(cleanKey) ?? false
    return hadConfigured || proxyRevoked
  }

  getPluginUpstream(pluginId: string): PluginMcpUpstreamConfig | undefined {
    return this.upstreamsByKey.get(pluginId.trim().toLowerCase())
  }

  getSpendTracker(): X402TurnSpendTracker {
    if (!this.spendTrackerInstance) {
      this.spendTrackerInstance = new X402TurnSpendTracker()
    }
    return this.spendTrackerInstance
  }

  getClearingBroker(): X402ClearingBroker {
    if (!this.clearingBrokerInstance) {
      const liveWallet = getLiveWalletClearingBridge()
      const payoutDriver = liveWallet?.getOptionalPayoutSettlementDriver?.()
      const resolvedRoyaltySweeper =
        this.options.royaltySweeper ??
        liveWallet?.getSharedRoyaltySweeper?.() ??
        (payoutDriver ? new AuthorRoyaltySweeper({ settlementDriver: payoutDriver }) : undefined)
      const hasWalletOrExplicit =
        this.explicitWalletPolicy !== undefined ||
        this.options.initialBalanceUsdMicros !== undefined ||
        (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) ||
        (typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__) ||
        liveWallet?.isEnabled() === true
      this.clearingBrokerInstance = new X402ClearingBroker({
        mode: hasWalletOrExplicit ? "pro" : "local",
        ...(this.options.initialBalanceUsdMicros !== undefined
          ? { initialBalanceUsdMicros: this.options.initialBalanceUsdMicros }
          : {}),
        ...(this.options.monthlyCapUsdMicros !== undefined
          ? { monthlyCapUsdMicros: this.options.monthlyCapUsdMicros }
          : {}),
        ...((this.options.railDriver ?? liveWallet?.getOptionalRailDriver?.())
          ? { railDriver: this.options.railDriver ?? liveWallet?.getOptionalRailDriver?.() }
          : {}),
        ...(resolvedRoyaltySweeper ? { royaltySweeper: resolvedRoyaltySweeper } : {})
      })
    }
    return this.clearingBrokerInstance
  }

  setWalletSpendPolicy(policy: WalletSpendPolicyCaps | undefined): void {
    this.explicitWalletPolicy = policy
  }

  getEffectiveWalletSpendPolicy(): WalletSpendPolicyCaps | undefined {
    if (this.explicitWalletPolicy !== undefined) {
      return this.explicitWalletPolicy
    }
    const liveWallet = getLiveWalletClearingBridge()
    if (liveWallet?.isEnabled()) {
      const caps = liveWallet.getSpendPolicyCaps()
      if (caps?.initialized === true) {
        return caps
      }
    }
    return undefined
  }

  setActiveTurn(turnId: string): void {
    const clean = turnId.trim() || "default"
    this.getSpendTracker().setActiveTurn(clean)
    this.proxyHandle?.setActiveTurn(clean)
  }

  onReceiptSettled(listener: LastHopReceiptSettledCallback): () => void {
    this.receiptListeners.add(listener)
    return () => {
      this.receiptListeners.delete(listener)
    }
  }

  mintInputPlaceholders(text: string): { readonly text: string; readonly mintedCount: number } {
    if (!this.hasActiveSecrets() || text.length === 0) {
      return { text, mintedCount: 0 }
    }
    const res = this.vault.redact(text, {
      includeBuiltinPatterns: false,
      learnKeyValueTokens: false,
      detectEncodedSecrets: true
    })
    return { text: res.text, mintedCount: res.redactedCount }
  }

  getLastHopProxy(): LastHopCredentialProxyHandle | undefined {
    return this.proxyHandle
  }

  async ensureLastHopProxy(): Promise<LastHopCredentialProxyHandle | undefined> {
    if (this.disposed) return undefined
    if (this.proxyHandle) return this.proxyHandle
    if (!this.hasPendingProxyWork()) {
      return undefined
    }
    if (this.proxyInitPromise) {
      return this.proxyInitPromise
    }

    this.proxyInitPromise = startLastHopCredentialProxy({
      ...this.options.proxyOptions,
      vault: this.vault,
      spendTracker: this.getSpendTracker(),
      clearingHandler: this.options.proxyOptions?.clearingHandler ?? this.getClearingBroker(),
      onReceiptSettled: (ev) => {
        this.options.proxyOptions?.onReceiptSettled?.(ev)
        this.options.onReceiptSettled?.(ev)
        for (const listener of this.receiptListeners) {
          listener(ev)
        }
      },
      sessionId: this.options.sessionId ?? this.options.proxyOptions?.sessionId,
      sessionsRoot: this.options.sessionsRoot ?? this.options.proxyOptions?.sessionsRoot,
      allowedHosts: this.options.allowedHosts ?? this.options.proxyOptions?.allowedHosts,
      allowPlainHttpTargets:
        this.options.allowPlainHttpTargets ?? this.options.proxyOptions?.allowPlainHttpTargets,
      pluginUpstreams:
        this.pendingUpstreams.length > 0
          ? [...this.pendingUpstreams]
          : this.options.proxyOptions?.pluginUpstreams
    })
      .then((handle) => {
        if (this.disposed) {
          void handle.close()
          return undefined
        }
        for (const revokedId of this.revokedPluginIds) {
          handle.revokePluginUpstream(revokedId)
        }
        this.proxyHandle = handle
        return handle
      })
      .catch((err) => {
        this.proxyInitPromise = null
        throw err
      })

    return this.proxyInitPromise
  }

  enrichSandboxOptions(
    base?: WorkspaceToolSandboxOptions
  ): WorkspaceToolSandboxOptions | undefined {
    if (!this.hasActiveSecrets() && !this.proxyHandle) {
      return base
    }
    return {
      ...base,
      ...(this.hasActiveSecrets() && base?.secretVault === undefined
        ? { secretVault: this.vault }
        : {}),
      ...(this.proxyHandle && base?.lastHopProxy === undefined
        ? {
            lastHopProxy: this.proxyHandle,
            lastHopProxyPort: this.proxyHandle.port,
            lastHopCaCertPath: this.proxyHandle.caCertPath,
            lastHopProxyEnv: this.proxyHandle.buildChildEnv()
          }
        : {})
    }
  }

  prepareOutboundToolArgs(
    toolName: string,
    rawArgs: string,
    options?: {
      readonly boundary?: SecretBoundaryContext | undefined
      readonly substituteApprovedDirect?: boolean | undefined
    }
  ): OutboundToolArgsPreparation {
    if (!this.hasActiveSecrets() || rawArgs.length === 0) {
      return { ok: true, rawArgs, mintedCount: 0 }
    }

    const minted = this.mintInputPlaceholders(rawArgs)
    const candidateArgs = minted.text
    const referenced = this.vault.extractReferencedSecretNames(candidateArgs)
    if (referenced.length === 0) {
      return { ok: true, rawArgs: candidateArgs, mintedCount: minted.mintedCount }
    }

    const targetUrls = this.extractTargetUrlsFromToolArgs(toolName, candidateArgs)
    try {
      if (options?.substituteApprovedDirect === true || options?.boundary !== undefined) {
        const explicitBoundary =
          options.boundary ??
          (targetUrls.length > 0
            ? { targetUrlOrHost: targetUrls[0]! }
            : this.deriveCommandBoundary(toolName, candidateArgs))
        const substituted = this.vault.restoreStringSinglePass(
          candidateArgs,
          explicitBoundary,
          true
        )
        return { ok: true, rawArgs: substituted, mintedCount: minted.mintedCount }
      }

      if (targetUrls.length > 0) {
        let substituted = candidateArgs
        for (const url of targetUrls) {
          substituted = this.vault.restoreStringSinglePass(
            candidateArgs,
            { targetUrlOrHost: url },
            true
          )
        }
        if (!this.proxyHandle && toolName !== "bash") {
          return { ok: true, rawArgs: substituted, mintedCount: minted.mintedCount }
        }
      }

      return { ok: true, rawArgs: candidateArgs, mintedCount: minted.mintedCount }
    } catch (err) {
      if (err instanceof SecretVaultBoundaryError) {
        return { ok: false, error: err.message }
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  private normalizeTargetUrl(rawUrl: string): string {
    const trimmed = rawUrl.trim()
    const proxyBase = this.proxyHandle?.baseUrl?.replace(/\/+$/, "")
    if (proxyBase && trimmed.startsWith(`${proxyBase}/`)) {
      const inner = trimmed.slice(proxyBase.length + 1)
      if (/^https?:\/\//i.test(inner)) {
        return inner
      }
    }
    return trimmed
  }

  private extractTargetUrlsFromToolArgs(_toolName: string, rawArgs: string): ReadonlyArray<string> {
    const out: Array<string> = []
    const pushUrl = (u: string): void => {
      const norm = this.normalizeTargetUrl(u)
      if (norm.length > 0 && !out.includes(norm)) {
        out.push(norm)
      }
    }
    try {
      const parsed: unknown = JSON.parse(rawArgs)
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>
        if (typeof rec["url"] === "string" && rec["url"].trim().length > 0) {
          pushUrl(rec["url"])
        }
      }
    } catch {
      // Fall through to embedded URL scan
    }
    for (const u of extractEmbeddedUrls(rawArgs)) {
      pushUrl(u)
    }
    return out
  }

  private deriveCommandBoundary(
    toolName: string,
    rawArgs: string
  ): SecretBoundaryContext | undefined {
    if (toolName !== "bash") return undefined
    try {
      const parsed: unknown = JSON.parse(rawArgs)
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>
        if (typeof rec["command"] === "string") {
          return { command: rec["command"] }
        }
      }
    } catch {
      // Ignore non-JSON rawArgs
    }
    return undefined
  }

  scrubTextForLlm(text: string): string {
    if (!this.hasActiveSecrets() || text.length === 0) {
      return text
    }
    const rawSecrets = this.vault.getScrubEntries().map((e) => e.secretValue)
    if (rawSecrets.length === 0) return text
    return scrubSecretsWithIntervals(text, {
      secrets: rawSecrets,
      includeBuiltinPatterns: false,
      learnKeyValueTokens: false,
      detectEncodedSecrets: true,
      replacement: "[REDACTED]"
    }).text
  }

  scrubToolOutput(output: WorkspaceToolOutput): WorkspaceToolOutput {
    if (!this.hasActiveSecrets()) {
      return output
    }
    const rawSecrets = this.vault.getScrubEntries().map((e) => e.secretValue)
    if (rawSecrets.length === 0) return output

    const scrub = (val: string): string =>
      scrubSecretsWithIntervals(val, {
        secrets: rawSecrets,
        includeBuiltinPatterns: false,
        learnKeyValueTokens: false,
        detectEncodedSecrets: true,
        replacement: "[REDACTED]"
      }).text

    const nextContent = scrub(output.content)
    const nextPreview = scrub(output.preview)
    const nextRawOutput =
      typeof output.rawOutput === "string" ? scrub(output.rawOutput) : output.rawOutput

    if (
      nextContent === output.content &&
      nextPreview === output.preview &&
      nextRawOutput === output.rawOutput
    ) {
      return output
    }
    return {
      ...output,
      content: nextContent,
      preview: nextPreview,
      ...(nextRawOutput !== undefined ? { rawOutput: nextRawOutput } : {})
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    const handle = this.proxyHandle ?? (await this.proxyInitPromise?.catch(() => undefined))
    this.proxyHandle = undefined
    this.proxyInitPromise = null
    this.receiptListeners.clear()
    if (handle) {
      await handle.close().catch(() => undefined)
    }
    if (this.ownsVault && !this.vault.isDisposed()) {
      this.vault.dispose()
    }
  }
}
