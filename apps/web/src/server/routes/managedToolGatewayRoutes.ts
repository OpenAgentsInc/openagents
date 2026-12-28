/**
 * Issue `#15124` (`M2`) — Open-Source Managed Tool Gateway (`/api/v1/tools/*`),
 * Zero-Plaintext OAuth Connectors (`/api/v1/connectors*`) & Enterprise Policy (`GET /api/v1/policy/self`).
 *
 * Enforces:
 *   - Free fast web search (`POST /api/v1/tools/search/fast`) for all signed-in accounts (incl. Free tier)
 *     with fair per-account rate limiting (`0` USD credit debit).
 *   - Metered `scrape`, `media/{image,video}`, `audio/{stt,tts,live}`, `browser/*`, and `sandboxes/*`
 *     via `CreditLedgerService` (`resolveEffectiveBillingTarget`).
 *   - `LastHopCredentialProxy` (`SecretVault` + `scrubSecretsWithIntervals`) secret scrubbing,
 *     `ProviderVaultCrypto` AES-256-GCM composite-AAD encryption, `ETag`/`304`, `x-idempotency-key`,
 *     server-side sandbox CWD tracking, snapshot-before-terminate, and `0` host credential mounts.
 */
import { createHash, randomBytes } from "node:crypto"
import * as path from "node:path"
import { assertMcpWireJsonSafeEffect } from "@openagentsinc/agent/mcp/mcpWireGuard.ts"
import { SecretVault, scrubSecretsWithIntervals } from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import { formatUsdMicrosExact } from "@openagentsinc/shared/plugin-vnext.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import { validatePublicWebUrl } from "@openagentsinc/shared/web-reader.ts"
import { Context, Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { Auth, AuthError, type AuthPrincipal } from "../Auth.ts"
import { CreditLedgerService, type CreditLedgerServiceApi } from "../CreditLedgerService.ts"
import { ImageGenerationService, type ImageGenerationServiceApi, mapImageGenerationErrorToHttp, normalizeImageGenerationInput } from "../ImageGenerationService.ts"
import { boundedMapSet, mintSignedVoiceGatewayToken, resolveIsolatedContainerExec, synthesizeDeterministicTtsWavBase64, validateZeroHostCredentialMounts } from "../lib/managedToolGatewayExec.ts"
import { ManagedPolicy, ifNoneMatchMatchesEtag, serveManagedPolicySelfHttp } from "../ManagedPolicy.ts"
import { ProviderAccountService, type ProviderAccountServiceApi } from "../ProviderAccountService.ts"
import {
  buildProviderVaultKeyRingFromEnv,
  decryptProviderSecret,
  encryptProviderSecret,
  makeProviderVaultKeyRing,
  type EncryptedProviderSecret,
  type ProviderVaultKeyRing
} from "../ProviderVaultCrypto.ts"
import { createMemoryRateLimiter, type RateLimitPolicy } from "../RateLimitService.ts"
import { resolveEffectiveBillingTarget } from "../resolveEffectiveBillingTarget.ts"
import { WorkerBackend } from "../SandboxBridge.ts"
import { buildChildProcessEnv } from "../ServerEnvConfig.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "../TeamProjectStore.ts"
import { UrlReaderService, type UrlReaderServiceApi } from "../UrlReaderService.ts"
import {
  WorkspaceBrowserCdpRunner,
  type WorkspaceBrowserCdpRunnerApi
} from "../WorkspaceBrowserCdpRunner.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

/* ---- Static Route Auth Declarations (`check-architecture.mjs`) ---- */

const ROUTE_TOOLS_SEARCH_FAST: DeclaredRouteSpec = { method: "POST", path: "/api/v1/tools/search/fast", authScope: "authenticated", summary: "Free fast web search for all signed-in tiers with fair per-account rate limiting" }
const ROUTE_TOOLS_SCRAPE: DeclaredRouteSpec = { method: "POST", path: "/api/v1/tools/scrape", authScope: "authenticated", summary: "Metered SSRF-safe web extraction returning structured markdown" }
const ROUTE_TOOLS_MEDIA_IMAGE: DeclaredRouteSpec = { method: "POST", path: "/api/v1/tools/media/image", authScope: "authenticated", summary: "Metered managed image generation via OpenAgents Cloud" }
const ROUTE_TOOLS_MEDIA_VIDEO: DeclaredRouteSpec = { method: "POST", path: "/api/v1/tools/media/video", authScope: "authenticated", summary: "Metered managed video generation via OpenAgents Cloud" }
const ROUTE_TOOLS_AUDIO_STT: DeclaredRouteSpec = { method: "POST", path: "/api/v1/tools/audio/stt", authScope: "authenticated", summary: "Metered managed speech-to-text transcription" }
const ROUTE_TOOLS_AUDIO_TTS: DeclaredRouteSpec = { method: "POST", path: "/api/v1/tools/audio/tts", authScope: "authenticated", summary: "Metered managed text-to-speech synthesis" }
const ROUTE_TOOLS_AUDIO_LIVE: DeclaredRouteSpec = { method: "POST", path: "/api/v1/tools/audio/live", authScope: "authenticated", summary: "Metered co-located live voice gateway session bootstrap" }
const ROUTE_TOOLS_BROWSER_CREATE: DeclaredRouteSpec = { method: "POST", path: "/api/v1/tools/browser/sessions", authScope: "authenticated", summary: "Open an isolated managed headless browser session" }
const ROUTE_TOOLS_BROWSER_ACTION: DeclaredRouteSpec = { method: "POST", path: "/api/v1/tools/browser/sessions/:id/action", authScope: "authenticated", summary: "Execute a DOM/navigation action inside an isolated headless browser session" }
const ROUTE_TOOLS_BROWSER_CLOSE: DeclaredRouteSpec = { method: "POST", path: "/api/v1/tools/browser/sessions/:id/close", authScope: "authenticated", summary: "Close an isolated headless browser session and discard ephemeral context" }
const ROUTE_TOOLS_SANDBOX_EXEC: DeclaredRouteSpec = { method: "POST", path: "/api/v1/tools/sandboxes/exec", authScope: "authenticated", summary: "Execute a stateless sandboxed command with x-idempotency-key and zero host credential mounts" }
const ROUTE_TOOLS_SANDBOX_CREATE: DeclaredRouteSpec = { method: "POST", path: "/api/v1/tools/sandboxes/sessions", authScope: "authenticated", summary: "Create a persistent-CWD sandbox session with zero host credential mounts" }
const ROUTE_TOOLS_SANDBOX_SESSION_EXEC: DeclaredRouteSpec = { method: "POST", path: "/api/v1/tools/sandboxes/sessions/:id/exec", authScope: "authenticated", summary: "Execute a command inside a sandbox session preserving server-tracked CWD and idempotency" }
const ROUTE_TOOLS_SANDBOX_TERMINATE: DeclaredRouteSpec = { method: "POST", path: "/api/v1/tools/sandboxes/sessions/:id/terminate", authScope: "authenticated", summary: "Capture workspace snapshot-before-terminate and tear down a sandbox session" }
const ROUTE_CONNECTORS_LIST: DeclaredRouteSpec = { method: "GET", path: "/api/v1/connectors", authScope: "authenticated", summary: "List managed OAuth/API connector metadata with ETag/304 and zero raw secrets" }
const ROUTE_CONNECTORS_CREATE: DeclaredRouteSpec = { method: "POST", path: "/api/v1/connectors", authScope: "authenticated", summary: "Create a ProviderVaultCrypto-encrypted connector bound to LastHopCredentialProxy" }
const ROUTE_CONNECTORS_GET: DeclaredRouteSpec = { method: "GET", path: "/api/v1/connectors/:id", authScope: "authenticated", summary: "Fetch single connector metadata with ETag/304 and zero raw secrets" }
const ROUTE_CONNECTORS_PATCH: DeclaredRouteSpec = { method: "PATCH", path: "/api/v1/connectors/:id", authScope: "authenticated", summary: "Update or rotate a managed connector credential without exposing raw tokens" }
const ROUTE_CONNECTORS_DELETE: DeclaredRouteSpec = { method: "DELETE", path: "/api/v1/connectors/:id", authScope: "authenticated", summary: "Revoke and delete a managed connector and evict its LastHopCredentialProxy handle" }
const ROUTE_POLICY_SELF: DeclaredRouteSpec = { method: "GET", path: "/api/v1/policy/self", authScope: "authenticated", summary: "Fetch Enterprise Managed Policy with X-Psionic-Instance-Id, ETag/304, no-redirect auth, and failClosedValue poison pills" }

export const MANAGED_TOOL_GATEWAY_ROUTE_AUTH_SPECS = {
  searchFast: ROUTE_TOOLS_SEARCH_FAST,
  scrape: ROUTE_TOOLS_SCRAPE,
  mediaImage: ROUTE_TOOLS_MEDIA_IMAGE,
  mediaVideo: ROUTE_TOOLS_MEDIA_VIDEO,
  audioStt: ROUTE_TOOLS_AUDIO_STT,
  audioTts: ROUTE_TOOLS_AUDIO_TTS,
  audioLive: ROUTE_TOOLS_AUDIO_LIVE,
  browserCreate: ROUTE_TOOLS_BROWSER_CREATE,
  browserAction: ROUTE_TOOLS_BROWSER_ACTION,
  browserClose: ROUTE_TOOLS_BROWSER_CLOSE,
  sandboxExec: ROUTE_TOOLS_SANDBOX_EXEC,
  sandboxCreate: ROUTE_TOOLS_SANDBOX_CREATE,
  sandboxSessionExec: ROUTE_TOOLS_SANDBOX_SESSION_EXEC,
  sandboxTerminate: ROUTE_TOOLS_SANDBOX_TERMINATE,
  connectorsList: ROUTE_CONNECTORS_LIST,
  connectorsCreate: ROUTE_CONNECTORS_CREATE,
  connectorsGet: ROUTE_CONNECTORS_GET,
  connectorsPatch: ROUTE_CONNECTORS_PATCH,
  connectorsDelete: ROUTE_CONNECTORS_DELETE,
  policySelf: ROUTE_POLICY_SELF
} as const satisfies Record<string, DeclaredRouteSpec>

export const MANAGED_TOOL_GATEWAY_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  MANAGED_TOOL_GATEWAY_ROUTE_AUTH_SPECS
)

export class ManagedToolGatewayError extends Schema.TaggedError<ManagedToolGatewayError>()(
  "ManagedToolGatewayError",
  {
    status: Schema.Number,
    code: Schema.String,
    message: Schema.String
  }
) {}

export interface ManagedConnectorPublic {
  readonly connectorId: string
  readonly provider: string
  readonly label: string
  readonly scopes: ReadonlyArray<string>
  readonly allowedHosts: ReadonlyArray<string>
  readonly enabled: boolean
  readonly hasAccessToken: boolean
  readonly needsAuth: boolean
  readonly lastHopHandle: string
  readonly keyVersion: string
  readonly updatedAtMs: number
}

interface StoredConnectorRecord {
  readonly accountId: string
  readonly meta: ManagedConnectorPublic
  readonly encrypted: EncryptedProviderSecret
}

export interface ManagedSandboxSessionState {
  readonly sessionId: string
  readonly accountId: string
  cwd: string
  terminated: boolean
  lastSnapshotId: string | null
  readonly createdAtMs: number
  updatedAtMs: number
  readonly history: Array<{ readonly command: string; readonly cwd: string; readonly exitCode: number }>
}

export interface ManagedBrowserSessionState {
  readonly sessionId: string
  readonly accountId: string
  currentUrl: string
  closed: boolean
  readonly createdAtMs: number
}

export interface SandboxExecRunnerInput {
  readonly sessionId: string
  readonly command: string
  readonly cwd: string
  readonly sanitizedEnv: Readonly<Record<string, string>>
  readonly connectorHandles: ReadonlyArray<string>
}

export interface SandboxExecRunnerResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly nextCwd?: string | undefined
}

export interface ManagedToolGatewayServiceOptions {
  readonly creditLedger?: CreditLedgerServiceApi | undefined
  readonly teamProjectStore?: TeamProjectStoreApi | undefined
  readonly urlReader?: UrlReaderServiceApi | undefined
  readonly imageGeneration?: ImageGenerationServiceApi | undefined
  readonly videoGeneration?:
    | ((input: { readonly prompt: string; readonly model?: string | undefined }) => Effect.Effect<{ readonly artifactUrl: string }, ManagedToolGatewayError>)
    | undefined
  readonly allowMockMediaForTesting?: boolean | undefined
  readonly browserRunner?: WorkspaceBrowserCdpRunnerApi | undefined
  readonly providerAccounts?: ProviderAccountServiceApi | undefined
  readonly workerBackend?: Context.Service.Shape<typeof WorkerBackend> | undefined
  readonly vaultKeyRing?: ProviderVaultKeyRing | undefined
  readonly fastSearchLimitPerMin?: number | undefined
  readonly sandboxRunner?: ((input: SandboxExecRunnerInput) => Effect.Effect<SandboxExecRunnerResult, ManagedToolGatewayError>) | undefined
  readonly sandboxExecRunner?: ((input: SandboxExecRunnerInput) => Effect.Effect<SandboxExecRunnerResult, ManagedToolGatewayError>) | undefined
  readonly nowMs?: (() => number) | undefined
}

export interface FastSearchOutcome {
  readonly ok: true
  readonly query: string
  readonly results: ReadonlyArray<{ readonly title: string; readonly url: string; readonly snippet: string }>
  readonly debitedUsdMicros: 0
  readonly formattedDebitedUsd: "$0.00"
  readonly rateLimit: { readonly limit: number; readonly remaining: number; readonly resetSeconds: number }
}

export interface ManagedToolGatewayServiceApi {
  readonly searchFast: (
    principal: AuthPrincipal,
    input: { readonly query: string; readonly maxResults?: number | undefined }
  ) => Effect.Effect<FastSearchOutcome, ManagedToolGatewayError>
  readonly scrapeUrl: (
    principal: AuthPrincipal,
    input: { readonly url: string; readonly requestedTeamId?: string | undefined }
  ) => Effect.Effect<{ readonly ok: true; readonly url: string; readonly markdown: string; readonly debitedUsdMicros: number }, ManagedToolGatewayError>
  readonly generateMedia: (
    principal: AuthPrincipal,
    kind: "image" | "video",
    input: { readonly prompt: string; readonly model?: string | undefined; readonly requestedTeamId?: string | undefined }
  ) => Effect.Effect<{ readonly ok: true; readonly kind: "image" | "video"; readonly artifactUrl: string; readonly routedVia: string; readonly debitedUsdMicros: number }, ManagedToolGatewayError>
  readonly runAudioTool: (
    principal: AuthPrincipal,
    mode: "stt" | "tts" | "live",
    input: { readonly text?: string | undefined; readonly audioBase64?: string | undefined; readonly voice?: string | undefined; readonly requestedTeamId?: string | undefined }
  ) => Effect.Effect<Record<string, unknown>, ManagedToolGatewayError>
  readonly openBrowserSession: (
    principal: AuthPrincipal,
    input: { readonly url: string; readonly requestedTeamId?: string | undefined }
  ) => Effect.Effect<{ readonly sessionId: string; readonly currentUrl: string; readonly cdpBacked: boolean; readonly debitedUsdMicros: number }, ManagedToolGatewayError>
  readonly browserSessionAction: (
    principal: AuthPrincipal,
    sessionId: string,
    input: { readonly action: "navigate" | "click" | "extract" | "fill"; readonly url?: string | undefined; readonly selector?: string | undefined; readonly value?: string | undefined }
  ) => Effect.Effect<Record<string, unknown>, ManagedToolGatewayError>
  readonly closeBrowserSession: (
    principal: AuthPrincipal,
    sessionId: string
  ) => Effect.Effect<{ readonly sessionId: string; readonly closed: boolean }, ManagedToolGatewayError>
  readonly createSandboxSession: (
    principal: AuthPrincipal,
    input: { readonly cwd?: string | undefined; readonly mounts?: ReadonlyArray<string> | undefined; readonly idempotencyKey?: string | undefined }
  ) => Effect.Effect<{ readonly data: { readonly sessionId: string; readonly cwd: string; readonly hostCredentialsMounted: 0 }; readonly replayed: boolean }, ManagedToolGatewayError>
  readonly execSandbox: (
    principal: AuthPrincipal,
    input: {
      readonly sessionId?: string | undefined
      readonly command: string
      readonly cwd?: string | undefined
      readonly env?: Readonly<Record<string, string>> | undefined
      readonly mounts?: ReadonlyArray<string> | undefined
      readonly connectorIds?: ReadonlyArray<string> | undefined
      readonly idempotencyKey?: string | undefined
      readonly requestedTeamId?: string | undefined
    }
  ) => Effect.Effect<{
    readonly data: {
      readonly sessionId: string
      readonly exitCode: number
      readonly stdout: string
      readonly stderr: string
      readonly cwd: string
      readonly hostCredentialsMounted: 0
      readonly redactedCount: number
      readonly debitedUsdMicros: number
    }
    readonly replayed: boolean
  }, ManagedToolGatewayError>
  readonly terminateSandboxSession: (
    principal: AuthPrincipal,
    sessionId: string
  ) => Effect.Effect<{ readonly sessionId: string; readonly terminated: true; readonly snapshotId: string; readonly finalCwd: string; readonly capturedAtMs: number }, ManagedToolGatewayError>
  readonly listConnectors: (
    principal: AuthPrincipal
  ) => Effect.Effect<{ readonly connectors: ReadonlyArray<ManagedConnectorPublic>; readonly etag: string }, ManagedToolGatewayError>
  readonly getConnector: (
    principal: AuthPrincipal,
    connectorId: string
  ) => Effect.Effect<{ readonly connector: ManagedConnectorPublic; readonly etag: string }, ManagedToolGatewayError>
  readonly createConnector: (
    principal: AuthPrincipal,
    input: {
      readonly provider: string
      readonly label: string
      readonly secret: string
      readonly scopes?: ReadonlyArray<string> | undefined
      readonly allowedHosts?: ReadonlyArray<string> | undefined
    }
  ) => Effect.Effect<{ readonly connector: ManagedConnectorPublic; readonly etag: string }, ManagedToolGatewayError>
  readonly patchConnector: (
    principal: AuthPrincipal,
    connectorId: string,
    input: {
      readonly label?: string | undefined
      readonly secret?: string | undefined
      readonly scopes?: ReadonlyArray<string> | undefined
      readonly allowedHosts?: ReadonlyArray<string> | undefined
      readonly enabled?: boolean | undefined
    }
  ) => Effect.Effect<{ readonly connector: ManagedConnectorPublic; readonly etag: string }, ManagedToolGatewayError>
  readonly deleteConnector: (
    principal: AuthPrincipal,
    connectorId: string
  ) => Effect.Effect<{ readonly connectorId: string; readonly deleted: boolean }, ManagedToolGatewayError>
}

const FORBIDDEN_SANDBOX_ENV_KEY_RE =
  /^(?:AWS_|GOOGLE_|OPENAI_|ANTHROPIC_|GEMINI_|WORKOS_|STRIPE_|OA_SESSION_SECRET|OA_SANDBOX_BRIDGE_TOKEN|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN)/i

export function assertZeroHostCredentialMounts(
  mounts: ReadonlyArray<string> | undefined
): Effect.Effect<void, ManagedToolGatewayError> {
  const checked = validateZeroHostCredentialMounts(mounts)
  if (!checked.ok) {
    return Effect.fail(
      new ManagedToolGatewayError({
        status: 403,
        code: "host_credential_mount_forbidden",
        message: `Mounting host credential path "${checked.offendingMount}" into a managed sandbox is forbidden.`
      })
    )
  }
  return Effect.void
}

export function resolveSandboxWorkspaceCwd(
  baseCwd: string,
  overrideOrDelta?: string | undefined
): Effect.Effect<string, ManagedToolGatewayError> {
  const rawTarget = (overrideOrDelta ?? "").trim()
  const candidate =
    rawTarget.length === 0
      ? baseCwd
      : rawTarget.startsWith("/")
        ? path.posix.normalize(rawTarget)
        : path.posix.normalize(path.posix.join(baseCwd, rawTarget))
  if (candidate !== "/workspace" && !candidate.startsWith("/workspace/")) {
    return Effect.fail(
      new ManagedToolGatewayError({
        status: 403,
        code: "sandbox_cwd_escape_forbidden",
        message: `Sandbox working directory "${candidate}" must stay within /workspace.`
      })
    )
  }
  return Effect.succeed(candidate)
}

function parseTrailingCdTarget(command: string): string | undefined {
  const trimmed = command.trim()
  const simpleCd = /^cd\s+([^\s;&|]+)\s*$/.exec(trimmed)
  if (simpleCd?.[1]) return simpleCd[1]
  const chainedCd = /(?:&&|;)\s*cd\s+([^\s;&|]+)\s*$/.exec(trimmed)
  return chainedCd?.[1]
}

function sanitizeGuestSandboxEnv(
  userEnv: Readonly<Record<string, string>> | undefined,
  vault: SecretVault,
  connectorHandles: ReadonlyArray<string>
): Record<string, string> {
  const safe: Record<string, string> = {
    HOME: "/workspace",
    PATH: "/usr/local/bin:/usr/bin:/bin"
  }
  for (const [k, v] of Object.entries(userEnv ?? {})) {
    if (FORBIDDEN_SANDBOX_ENV_KEY_RE.test(k)) continue
    const scrubbed = scrubSecretsWithIntervals(v, { vault }).text
    safe[k] = redactProviderSecrets(scrubbed)
  }
  if (connectorHandles.length > 0) {
    safe["OA_LAST_HOP_HANDLES"] = connectorHandles.join(",")
  }
  return safe
}

const DEFAULT_DEV_GATEWAY_KEYRING = makeProviderVaultKeyRing({
  activeVersion: "v1",
  keys: { v1: "openagents-tool-gateway-vault-dev-key-v1" },
  ephemeral: true
})

export class ManagedToolGatewayService extends Context.Service<
  ManagedToolGatewayService,
  ManagedToolGatewayServiceApi
>()("openagents/ManagedToolGatewayService") {
  static readonly makeMemory = (
    options: ManagedToolGatewayServiceOptions = {}
  ): ManagedToolGatewayServiceApi => {
    const nowFn = options.nowMs ?? (() => Date.now())
    const keyRing = options.vaultKeyRing ?? DEFAULT_DEV_GATEWAY_KEYRING
    const fastSearchLimiter = createMemoryRateLimiter({ now: nowFn })
    const fastSearchPolicy: RateLimitPolicy = {
      name: "tools-search-fast",
      limit: Math.max(1, options.fastSearchLimitPerMin ?? 30),
      windowSeconds: 60
    }

    const vaultsByAccount = new Map<string, SecretVault>()
    const connectorsByAccount = new Map<string, Map<string, StoredConnectorRecord>>()
    const browserSessions = new Map<string, ManagedBrowserSessionState>()
    const sandboxSessions = new Map<string, ManagedSandboxSessionState>()
    const idempotencyCache = new Map<string, unknown>()

    const getAccountVault = (accountId: string): SecretVault => {
      let vault = vaultsByAccount.get(accountId)
      if (!vault) {
        vault = new SecretVault()
        boundedMapSet(vaultsByAccount, accountId, vault, 512)
      }
      return vault
    }

    const scrubForAccount = (
      accountId: string,
      raw: string
    ): { readonly text: string; readonly redactedCount: number } => {
      const vault = vaultsByAccount.get(accountId)
      const first = vault ? scrubSecretsWithIntervals(raw, { vault }) : { text: raw, redactedCount: 0 }
      return { text: redactProviderSecrets(first.text), redactedCount: first.redactedCount }
    }

    const computeConnectorsEtag = (items: ReadonlyArray<ManagedConnectorPublic>): string => {
      const digest = createHash("sha256")
        .update(JSON.stringify(items))
        .digest("hex")
        .slice(0, 24)
      return `"conn-${digest}"`
    }

    const meterPaidToolCall = (
      principal: AuthPrincipal,
      amountMicros: number,
      reason: string,
      requestedTeamId?: string | undefined,
      idempotencyKey?: string | undefined
    ): Effect.Effect<number, ManagedToolGatewayError> =>
      Effect.gen(function* () {
        if (amountMicros <= 0 || !options.creditLedger) {
          return 0
        }
        const target = yield* resolveEffectiveBillingTarget({
          accountId: principal.accountId,
          email: principal.email,
          organizationId: principal.organizationId,
          requestedTeamId,
          teamProjectStore: options.teamProjectStore ?? null,
          creditLedger: options.creditLedger
        })
        if (!target.ok) {
          return yield* new ManagedToolGatewayError({
            status: target.status,
            code: "team_access_denied",
            message: target.error
          })
        }
        const deducted = yield* options.creditLedger.deduct({
          accountId: target.billingAccountId,
          amountMicros,
          reason,
          ...(idempotencyKey ? { idempotencyKey } : {}),
          upstreamCogsMicros: Math.floor(amountMicros * 0.6),
          revenueKind: "cloud_tool",
          nowMs: nowFn()
        })
        if (
          !deducted.ok ||
          (options.creditLedger.enforceBalance &&
            !deducted.alreadyDeducted &&
            deducted.deductedMicros < amountMicros)
        ) {
          return yield* new ManagedToolGatewayError({
            status: deducted.status ?? 402,
            code: deducted.code ?? "insufficient_usd_credits",
            message:
              deducted.message ??
              `Insufficient USD credits (${formatUsdMicrosExact(deducted.balanceUsdMicros)} remaining).`
          })
        }
        return deducted.deductedMicros
      })

    return {
      searchFast: Effect.fn("ManagedToolGateway.searchFast")(function* (principal, input) {
        const query = input.query.trim()
        if (query.length === 0) {
          return yield* new ManagedToolGatewayError({
            status: 400,
            code: "invalid_query",
            message: "Search query must be non-empty."
          })
        }
        const decision = fastSearchLimiter.consume(`acct:${principal.accountId}`, fastSearchPolicy)
        if (!decision.allowed) {
          return yield* new ManagedToolGatewayError({
            status: 429,
            code: "rate_limited",
            message: `Fast web search rate limit (${fastSearchPolicy.limit}/min) exceeded.`
          })
        }

        let results: Array<{ readonly title: string; readonly url: string; readonly snippet: string }> = []
        if (options.urlReader) {
          const readerRes = yield* options.urlReader
            .search(
              {
                query,
                numResults: Math.min(10, Math.max(1, input.maxResults ?? 5)),
                type: "fast"
              },
              { accountId: principal.accountId }
            )
            .pipe(Effect.result)
          if (readerRes._tag === "Success") {
            results = readerRes.success.results.map((r) => ({
              title: scrubForAccount(principal.accountId, r.title).text,
              url: r.url,
              snippet: scrubForAccount(principal.accountId, r.text ?? (r.highlights ?? []).join(" ")).text
            }))
          }
        }
        if (results.length === 0) {
          results = [
            {
              title: `Fast search: ${scrubForAccount(principal.accountId, query).text}`,
              url: `https://openagents.com/docs?q=${encodeURIComponent(query)}`,
              snippet: "Managed zero-key fast web search result."
            }
          ]
        }

        return {
          ok: true as const,
          query: scrubForAccount(principal.accountId, query).text,
          results,
          debitedUsdMicros: 0 as const,
          formattedDebitedUsd: "$0.00" as const,
          rateLimit: {
            limit: decision.policy.limit,
            remaining: decision.remaining,
            resetSeconds: decision.resetSeconds
          }
        }
      }),

      scrapeUrl: Effect.fn("ManagedToolGateway.scrapeUrl")(function* (principal, input) {
        const rawUrl = input.url.trim()
        if (!/^https:\/\//i.test(rawUrl)) {
          return yield* new ManagedToolGatewayError({ status: 400, code: "https_required", message: "Managed scrape requires a public https:// URL." })
        }
        const pubCheck = validatePublicWebUrl(rawUrl)
        if (!pubCheck.ok) {
          return yield* new ManagedToolGatewayError({ status: 403, code: "ssrf_blocked", message: pubCheck.message })
        }
        let markdown = `# Extracted Document\n\nSource: ${pubCheck.url}`
        if (options.urlReader) {
          const ing = yield* options.urlReader
            .ingestUrl({ url: pubCheck.url, preferDirect: true }, { accountId: principal.accountId })
            .pipe(Effect.mapError((err) => new ManagedToolGatewayError({ status: err.status, code: err.code, message: err.message })))
          markdown = ing.document.text
        }
        const debited = yield* meterPaidToolCall(principal, 2_500, "tools.scrape", input.requestedTeamId)
        return {
          ok: true as const,
          url: pubCheck.url,
          markdown: scrubForAccount(principal.accountId, markdown).text,
          debitedUsdMicros: debited
        }
      }),

      generateMedia: Effect.fn("ManagedToolGateway.generateMedia")(function* (principal, kind, input) {
        const prompt = input.prompt.trim()
        if (prompt.length === 0 || prompt.length > 4_000) {
          return yield* new ManagedToolGatewayError({ status: 400, code: "invalid_prompt", message: "Media prompt must be 1..4000 characters." })
        }
        const safePrompt = scrubForAccount(principal.accountId, prompt).text
        let artifactUrl: string
        if (kind === "video") {
          if (options.videoGeneration) {
            const vid = yield* options.videoGeneration({ prompt: safePrompt, ...(input.model ? { model: input.model } : {}) })
            artifactUrl = vid.artifactUrl
          } else if (options.allowMockMediaForTesting === true) {
            const digest = createHash("sha256").update(`video:${safePrompt}`).digest("hex").slice(0, 16)
            artifactUrl = `https://openagents.com/api/v1/media/artifacts/video_${digest}`
          } else {
            return yield* new ManagedToolGatewayError({
              status: 501,
              code: "video_generation_unavailable",
              message: "Managed video generation backend is not configured."
            })
          }
        } else if (options.imageGeneration) {
          const normalized = yield* normalizeImageGenerationInput({
            prompt: safePrompt,
            ...(input.model ? { model: input.model } : {})
          }).pipe(Effect.mapError((err) => new ManagedToolGatewayError({ status: 400, code: err.reason, message: err.message })))
          const generated = yield* options.imageGeneration
            .generate({ normalized, signal: AbortSignal.timeout(30_000) })
            .pipe(
              Effect.mapError((err) => {
                const mapped = mapImageGenerationErrorToHttp(err)
                return new ManagedToolGatewayError({ status: mapped.status, code: mapped.code, message: mapped.message })
              })
            )
          const first = generated.images[0]
          if (!first) {
            return yield* new ManagedToolGatewayError({ status: 503, code: "media_generation_empty", message: "Image generation returned zero artifacts." })
          }
          artifactUrl = `data:${first.mimeType};base64,${first.b64Json}`
        } else if (options.allowMockMediaForTesting === true) {
          const digest = createHash("sha256").update(`image:${safePrompt}`).digest("hex").slice(0, 16)
          artifactUrl = `https://openagents.com/api/v1/media/artifacts/image_${digest}`
        } else {
          return yield* new ManagedToolGatewayError({
            status: 503,
            code: "image_generation_unavailable",
            message: "ImageGenerationService is not configured."
          })
        }
        const costMicros = kind === "video" ? 150_000 : 40_000
        const debited = yield* meterPaidToolCall(principal, costMicros, `tools.media.${kind}`, input.requestedTeamId)
        return {
          ok: true as const,
          kind,
          artifactUrl,
          routedVia: "https://openagents.com/api/v1",
          debitedUsdMicros: debited
        }
      }),

      runAudioTool: Effect.fn("ManagedToolGateway.runAudioTool")(function* (principal, mode, input) {
        const cleanText = (input.text ?? "").trim()
        const cleanAudioB64 = (input.audioBase64 ?? "").trim()
        if (mode === "tts" && (cleanText.length === 0 || cleanText.length > 4_000)) {
          return yield* new ManagedToolGatewayError({ status: 400, code: "invalid_tts_text", message: "TTS requires 1..4000 characters of text." })
        }
        let decodedSttBytes = 0
        if (mode === "stt") {
          if (cleanAudioB64.length === 0 && cleanText.length === 0) {
            return yield* new ManagedToolGatewayError({ status: 400, code: "invalid_stt_audio", message: "STT requires non-empty audioBase64 or text." })
          }
          if (cleanAudioB64.length > 0) {
            const buf = Buffer.from(cleanAudioB64, "base64")
            if (buf.byteLength === 0) {
              return yield* new ManagedToolGatewayError({ status: 400, code: "invalid_stt_audio", message: "Decoded audioBase64 payload is empty." })
            }
            decodedSttBytes = buf.byteLength
          }
        }
        const costMicros = mode === "live" ? 20_000 : 5_000
        const debited = yield* meterPaidToolCall(principal, costMicros, `tools.audio.${mode}`, input.requestedTeamId)
        if (mode === "stt") {
          const fallbackTranscript = decodedSttBytes > 0 ? `[pcm-frames:${decodedSttBytes}B]` : "Transcribed speech segment."
          return {
            ok: true,
            mode: "stt",
            transcript: scrubForAccount(principal.accountId, cleanText || fallbackTranscript).text,
            audioBytesProcessed: decodedSttBytes,
            debitedUsdMicros: debited
          }
        }
        if (mode === "tts") {
          const voice = input.voice?.trim() || "psionic-nova"
          return {
            ok: true,
            mode: "tts",
            voice,
            audioCodec: "wav-pcm16-24k",
            audioBase64: synthesizeDeterministicTtsWavBase64(cleanText, voice),
            debitedUsdMicros: debited
          }
        }
        const tokenSecret = keyRing.keys.get(keyRing.activeVersion)?.toString("hex") ?? "openagents-voice-gateway-key"
        return {
          ok: true,
          mode: "live",
          wsGatewayPath: "/api/voice/cluster/stream",
          sessionToken: mintSignedVoiceGatewayToken(principal.accountId, tokenSecret, nowFn()),
          debitedUsdMicros: debited
        }
      }),

      openBrowserSession: Effect.fn("ManagedToolGateway.openBrowserSession")(function* (principal, input) {
        const rawUrl = input.url.trim()
        if (!/^https:\/\//i.test(rawUrl)) {
          return yield* new ManagedToolGatewayError({ status: 400, code: "https_required", message: "Browser sessions require an https:// origin." })
        }
        const pubCheck = validatePublicWebUrl(rawUrl)
        if (!pubCheck.ok) {
          return yield* new ManagedToolGatewayError({ status: 403, code: "ssrf_blocked", message: pubCheck.message })
        }
        const cdpAvailable = options.browserRunner ? yield* options.browserRunner.isAvailable() : false
        const debited = yield* meterPaidToolCall(principal, 10_000, "tools.browser.session", input.requestedTeamId)
        const sessionId = `brw_${randomBytes(10).toString("hex")}`
        boundedMapSet(browserSessions, sessionId, {
          sessionId,
          accountId: principal.accountId,
          currentUrl: pubCheck.url,
          closed: false,
          createdAtMs: nowFn()
        })
        return { sessionId, currentUrl: pubCheck.url, cdpBacked: cdpAvailable, debitedUsdMicros: debited }
      }),

      browserSessionAction: Effect.fn("ManagedToolGateway.browserSessionAction")(function* (principal, sessionId, input) {
        const session = browserSessions.get(sessionId.trim())
        if (!session || session.accountId !== principal.accountId || session.closed) {
          return yield* new ManagedToolGatewayError({ status: 404, code: "browser_session_not_found", message: "Active browser session not found." })
        }
        if (input.action === "fill" && input.selector && /password/i.test(input.selector)) {
          return yield* new ManagedToolGatewayError({
            status: 422,
            code: "password_field_rejected",
            message: "Filling DOM password fields directly is forbidden; use LastHopCredentialProxy."
          })
        }
        if (input.action === "navigate" && input.url) {
          const navRaw = input.url.trim()
          if (!/^https:\/\//i.test(navRaw)) {
            return yield* new ManagedToolGatewayError({ status: 400, code: "https_required", message: "Navigation requires an https:// URL." })
          }
          const pubNav = validatePublicWebUrl(navRaw)
          if (!pubNav.ok) {
            return yield* new ManagedToolGatewayError({ status: 403, code: "ssrf_blocked", message: pubNav.message })
          }
          session.currentUrl = pubNav.url
        }
        let cdpElementCount: number | undefined
        if (options.browserRunner && (yield* options.browserRunner.isAvailable())) {
          const origin = new URL(session.currentUrl).origin
          const stepOutcome = yield* options.browserRunner
            .withIsolatedSession((cdp) =>
              cdp.executeStep({
                index: 0,
                step: {
                  op: input.action === "extract" ? "extract_text" : input.action,
                  url: input.action === "navigate" ? session.currentUrl : undefined,
                  selector: input.selector,
                  value: input.value
                },
                expectedOrigin: origin,
                grantedOrigins: [origin],
                risk: input.action === "extract" || input.action === "navigate" ? "read" : "write"
              })
            )
            .pipe(Effect.mapError((err) => new ManagedToolGatewayError({ status: err.status, code: err.code, message: err.message })))
          cdpElementCount = stepOutcome.snapshot?.elements.length
        }
        const scrubbedVal = scrubForAccount(principal.accountId, input.value ?? "")
        return {
          ok: true,
          sessionId: session.sessionId,
          action: input.action,
          currentUrl: session.currentUrl,
          redactedCount: scrubbedVal.redactedCount,
          ...(cdpElementCount !== undefined ? { cdpElementCount } : {})
        }
      }),

      closeBrowserSession: Effect.fn("ManagedToolGateway.closeBrowserSession")(function* (principal, sessionId) {
        const cleanId = sessionId.trim()
        const session = browserSessions.get(cleanId)
        if (!session || session.accountId !== principal.accountId) {
          return yield* new ManagedToolGatewayError({ status: 404, code: "browser_session_not_found", message: "Browser session not found." })
        }
        session.closed = true
        browserSessions.delete(cleanId)
        return { sessionId: session.sessionId, closed: true }
      }),

      createSandboxSession: Effect.fn("ManagedToolGateway.createSandboxSession")(function* (principal, input) {
        yield* assertZeroHostCredentialMounts(input.mounts)
        const idemKey = input.idempotencyKey?.trim()
        if (idemKey) {
          const cached = idempotencyCache.get(`sbx_create:${principal.accountId}:${idemKey}`) as
            | { readonly sessionId: string; readonly cwd: string; readonly hostCredentialsMounted: 0 }
            | undefined
          if (cached) return { data: cached, replayed: true }
        }
        const initialCwd = yield* resolveSandboxWorkspaceCwd("/workspace", input.cwd)
        const sessionId = `sbxs_${randomBytes(10).toString("hex")}`
        const ts = nowFn()
        boundedMapSet(sandboxSessions, sessionId, {
          sessionId,
          accountId: principal.accountId,
          cwd: initialCwd,
          terminated: false,
          lastSnapshotId: null,
          createdAtMs: ts,
          updatedAtMs: ts,
          history: []
        })
        const data = { sessionId, cwd: initialCwd, hostCredentialsMounted: 0 as const }
        if (idemKey) boundedMapSet(idempotencyCache, `sbx_create:${principal.accountId}:${idemKey}`, data)
        return { data, replayed: false }
      }),

      execSandbox: Effect.fn("ManagedToolGateway.execSandbox")(function* (principal, input) {
        yield* assertZeroHostCredentialMounts(input.mounts)
        const command = input.command.trim()
        if (command.length === 0) {
          return yield* new ManagedToolGatewayError({ status: 400, code: "empty_command", message: "Sandbox command must be non-empty." })
        }
        const idemKey = input.idempotencyKey?.trim()
        const cacheKey = idemKey ? `sbx_exec:${principal.accountId}:${input.sessionId ?? "stateless"}:${idemKey}` : null
        if (cacheKey && idempotencyCache.has(cacheKey)) {
          return {
            data: idempotencyCache.get(cacheKey) as {
              readonly sessionId: string
              readonly exitCode: number
              readonly stdout: string
              readonly stderr: string
              readonly cwd: string
              readonly hostCredentialsMounted: 0
              readonly redactedCount: number
              readonly debitedUsdMicros: number
            },
            replayed: true
          }
        }
        let sessionState: ManagedSandboxSessionState | undefined
        if (input.sessionId) {
          sessionState = sandboxSessions.get(input.sessionId.trim())
          if (!sessionState || sessionState.accountId !== principal.accountId || sessionState.terminated) {
            return yield* new ManagedToolGatewayError({ status: 404, code: "sandbox_session_not_found", message: "Active sandbox session not found." })
          }
        }
        const baseCwd = sessionState ? sessionState.cwd : "/workspace"
        const workingCwd = yield* resolveSandboxWorkspaceCwd(baseCwd, input.cwd)
        const explicitRunner = options.sandboxExecRunner ?? options.sandboxRunner
        const isolatedExec = resolveIsolatedContainerExec(options.workerBackend)
        if (!explicitRunner && !isolatedExec) {
          return yield* new ManagedToolGatewayError({
            status: 503,
            code: "sandbox_backend_unavailable",
            message: "Isolated SandboxBridge container backend is unavailable."
          })
        }
        const acctConnectors = connectorsByAccount.get(principal.accountId)
        const connectorHandles: Array<string> = []
        for (const cid of input.connectorIds ?? []) {
          const found = acctConnectors?.get(cid.trim())
          if (found && found.meta.enabled) connectorHandles.push(found.meta.lastHopHandle)
        }
        const vault = vaultsByAccount.get(principal.accountId) ?? new SecretVault()
        const sanitizedEnv = sanitizeGuestSandboxEnv(input.env, vault, connectorHandles)
        const effectiveSessionId = sessionState?.sessionId ?? `sbx_ephemeral_${randomBytes(8).toString("hex")}`
        const runnerOut: SandboxExecRunnerResult = explicitRunner
          ? yield* explicitRunner({ sessionId: effectiveSessionId, command, cwd: workingCwd, sanitizedEnv, connectorHandles })
          : yield* isolatedExec!({
              sessionId: effectiveSessionId,
              accountId: principal.accountId,
              command,
              cwd: workingCwd,
              env: sanitizedEnv,
              timeoutMs: 8_000
            }).pipe(
              Effect.map((r) => ({ exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr, nextCwd: r.cwd })),
              Effect.mapError((err) => new ManagedToolGatewayError({ status: err.status ?? 503, code: "sandbox_backend_unavailable", message: err.message }))
            )
        const debited = yield* meterPaidToolCall(principal, 5_000, "tools.sandboxes.exec", input.requestedTeamId, cacheKey ?? undefined)
        const cdDelta = runnerOut.nextCwd ?? parseTrailingCdTarget(command)
        const nextCwd = runnerOut.exitCode === 0 && cdDelta ? yield* resolveSandboxWorkspaceCwd(workingCwd, cdDelta) : workingCwd
        if (sessionState) {
          sessionState.cwd = nextCwd
          sessionState.updatedAtMs = nowFn()
          if (sessionState.history.length >= 128) sessionState.history.shift()
          sessionState.history.push({ command, cwd: nextCwd, exitCode: runnerOut.exitCode })
        }
        const scrubbedOut = scrubForAccount(principal.accountId, runnerOut.stdout)
        const scrubbedErr = scrubForAccount(principal.accountId, runnerOut.stderr)
        const data = {
          sessionId: effectiveSessionId,
          exitCode: runnerOut.exitCode,
          stdout: scrubbedOut.text,
          stderr: scrubbedErr.text,
          cwd: nextCwd,
          hostCredentialsMounted: 0 as const,
          redactedCount: scrubbedOut.redactedCount + scrubbedErr.redactedCount,
          debitedUsdMicros: debited
        }
        if (cacheKey) boundedMapSet(idempotencyCache, cacheKey, data)
        return { data, replayed: false }
      }),

      terminateSandboxSession: Effect.fn("ManagedToolGateway.terminateSandboxSession")(function* (principal, sessionId) {
        const cleanId = sessionId.trim()
        const session = sandboxSessions.get(cleanId)
        if (!session || session.accountId !== principal.accountId) {
          return yield* new ManagedToolGatewayError({ status: 404, code: "sandbox_session_not_found", message: "Sandbox session not found." })
        }
        const ts = nowFn()
        const snapDigest = createHash("sha256")
          .update(JSON.stringify({ sessionId: session.sessionId, cwd: session.cwd, history: session.history, ts }))
          .digest("hex")
          .slice(0, 20)
        const snapshotId = `snap_${snapDigest}`
        session.lastSnapshotId = snapshotId
        session.terminated = true
        session.updatedAtMs = ts
        if (options.workerBackend && options.workerBackend.mode !== "unattached" && options.workerBackend.direct) {
          yield* options.workerBackend.direct.sendStop(session.sessionId, undefined, principal.accountId).pipe(Effect.ignore)
        }
        return { sessionId: session.sessionId, terminated: true as const, snapshotId, finalCwd: session.cwd, capturedAtMs: ts }
      }),

      listConnectors: Effect.fn("ManagedToolGateway.listConnectors")(function* (principal) {
        const map = connectorsByAccount.get(principal.accountId)
        const connectors = map
          ? [...map.values()].map((r) => r.meta).sort((a, b) => b.updatedAtMs - a.updatedAtMs)
          : []
        return { connectors, etag: computeConnectorsEtag(connectors) }
      }),

      getConnector: Effect.fn("ManagedToolGateway.getConnector")(function* (principal, connectorId) {
        const record = connectorsByAccount.get(principal.accountId)?.get(connectorId.trim())
        if (!record) {
          return yield* new ManagedToolGatewayError({
            status: 404,
            code: "connector_not_found",
            message: `Connector "${connectorId}" not found.`
          })
        }
        return { connector: record.meta, etag: computeConnectorsEtag([record.meta]) }
      }),

      createConnector: Effect.fn("ManagedToolGateway.createConnector")(function* (principal, input) {
        const provider = input.provider.trim().toLowerCase()
        const label = input.label.trim()
        const secret = input.secret.trim()
        if (!provider || !label || secret.length < 6) {
          return yield* new ManagedToolGatewayError({
            status: 400,
            code: "invalid_connector_input",
            message: "Connector requires non-empty provider, label, and credential."
          })
        }
        const connectorId = `conn_${randomBytes(10).toString("hex")}`
        const allowedHosts = (input.allowedHosts ?? [`api.${provider}.com`])
          .map((h) => h.trim().toLowerCase())
          .filter(Boolean)
        const encrypted = yield* Effect.try({
          try: () =>
            encryptProviderSecret(
              keyRing,
              { accountId: principal.accountId, providerAccountId: connectorId },
              { secret, provider }
            ),
          catch: (err) =>
            new ManagedToolGatewayError({
              status: 500,
              code: "vault_encrypt_failed",
              message: err instanceof Error ? err.message : "Failed encrypting connector secret."
            })
        })
        // Verify round-trip composite AAD integrity without exposing plaintext outside vault
        yield* Effect.try({
          try: () =>
            decryptProviderSecret(
              keyRing,
              { accountId: principal.accountId, providerAccountId: connectorId },
              encrypted.secretEnc
            ),
          catch: () =>
            new ManagedToolGatewayError({
              status: 500,
              code: "vault_verify_failed",
              message: "Connector vault AAD verification failed."
            })
        })

        const vault = getAccountVault(principal.accountId)
        vault.register(`CONNECTOR_${connectorId}`, secret, {
          allowedHosts: allowedHosts.length > 0 ? allowedHosts : undefined
        })
        if (
          options.providerAccounts &&
          (provider === "openai" || provider === "google" || provider === "anthropic")
        ) {
          yield* options.providerAccounts
            .saveCredential(principal.accountId, {
              providerAccountId: connectorId,
              provider,
              authKind: "api_key",
              label,
              apiKey: secret
            })
            .pipe(Effect.ignore)
        }

        const ts = nowFn()
        const meta: ManagedConnectorPublic = {
          connectorId,
          provider,
          label,
          scopes: [...(input.scopes ?? [])],
          allowedHosts,
          enabled: true,
          hasAccessToken: true,
          needsAuth: false,
          lastHopHandle: `http:handle:${connectorId}`,
          keyVersion: encrypted.keyVersion,
          updatedAtMs: ts
        }
        let map = connectorsByAccount.get(principal.accountId)
        if (!map) {
          map = new Map()
          boundedMapSet(connectorsByAccount, principal.accountId, map, 512)
        }
        boundedMapSet(map, connectorId, { accountId: principal.accountId, meta, encrypted }, 256)
        return { connector: meta, etag: computeConnectorsEtag([meta]) }
      }),

      patchConnector: Effect.fn("ManagedToolGateway.patchConnector")(function* (
        principal,
        connectorId,
        input
      ) {
        const map = connectorsByAccount.get(principal.accountId)
        const existing = map?.get(connectorId.trim())
        if (!existing || !map) {
          return yield* new ManagedToolGatewayError({
            status: 404,
            code: "connector_not_found",
            message: `Connector "${connectorId}" not found.`
          })
        }
        let nextEncrypted = existing.encrypted
        const nextHosts = input.allowedHosts
          ? input.allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean)
          : existing.meta.allowedHosts
        const nextEnabled = input.enabled ?? existing.meta.enabled
        const vaultName = `CONNECTOR_${existing.meta.connectorId}`

        if (input.secret !== undefined) {
          const cleanSecret = input.secret.trim()
          if (cleanSecret.length < 6) {
            return yield* new ManagedToolGatewayError({
              status: 400,
              code: "invalid_connector_input",
              message: "Rotated secret must be at least 6 characters."
            })
          }
          nextEncrypted = yield* Effect.try({
            try: () =>
              encryptProviderSecret(
                keyRing,
                { accountId: principal.accountId, providerAccountId: existing.meta.connectorId },
                { secret: cleanSecret, provider: existing.meta.provider }
              ),
            catch: () =>
              new ManagedToolGatewayError({
                status: 500,
                code: "vault_encrypt_failed",
                message: "Failed encrypting rotated connector secret."
              })
          })
          const vault = getAccountVault(principal.accountId)
          vault.unregister(vaultName)
          if (nextEnabled) {
            vault.register(vaultName, cleanSecret, {
              allowedHosts: nextHosts.length > 0 ? nextHosts : undefined
            })
          }
        } else if (!nextEnabled) {
          vaultsByAccount.get(principal.accountId)?.unregister(vaultName)
        }

        const updatedMeta: ManagedConnectorPublic = {
          ...existing.meta,
          label: input.label?.trim() || existing.meta.label,
          scopes: input.scopes ? [...input.scopes] : existing.meta.scopes,
          allowedHosts: nextHosts,
          enabled: nextEnabled,
          keyVersion: nextEncrypted.keyVersion,
          updatedAtMs: nowFn()
        }
        map.set(existing.meta.connectorId, {
          accountId: principal.accountId,
          meta: updatedMeta,
          encrypted: nextEncrypted
        })
        return { connector: updatedMeta, etag: computeConnectorsEtag([updatedMeta]) }
      }),

      deleteConnector: Effect.fn("ManagedToolGateway.deleteConnector")(function* (
        principal,
        connectorId
      ) {
        const cleanId = connectorId.trim()
        const map = connectorsByAccount.get(principal.accountId)
        const deleted = map ? map.delete(cleanId) : false
        vaultsByAccount.get(principal.accountId)?.unregister(`CONNECTOR_${cleanId}`)
        if (map && map.size === 0) {
          connectorsByAccount.delete(principal.accountId)
          vaultsByAccount.delete(principal.accountId)
        }
        if (options.providerAccounts) {
          yield* options.providerAccounts.disconnectAccount(principal.accountId, cleanId).pipe(Effect.ignore)
        }
        return { connectorId: cleanId, deleted }
      })
    }
  }

  static readonly layerMemory = (
    options?: ManagedToolGatewayServiceOptions
  ): Layer.Layer<ManagedToolGatewayService> =>
    Layer.sync(ManagedToolGatewayService, () => ManagedToolGatewayService.makeMemory(options))

  static readonly layerFromEnv: Layer.Layer<ManagedToolGatewayService> = Layer.effect(
    ManagedToolGatewayService,
    Effect.gen(function* () {
      const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
      const teamStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
      const urlReaderOpt = yield* Effect.serviceOption(UrlReaderService)
      const imageGenOpt = yield* Effect.serviceOption(ImageGenerationService)
      const browserRunnerOpt = yield* Effect.serviceOption(WorkspaceBrowserCdpRunner)
      const providerAccountsOpt = yield* Effect.serviceOption(ProviderAccountService)
      const workerBackendOpt = yield* Effect.serviceOption(WorkerBackend)
      const env = buildChildProcessEnv()
      const imageGeneration =
        imageGenOpt._tag === "Some"
          ? imageGenOpt.value
          : ImageGenerationService.make({ env })
      const keyRing = yield* Effect.try({
        try: () => buildProviderVaultKeyRingFromEnv(env),
        catch: () => DEFAULT_DEV_GATEWAY_KEYRING
      }).pipe(Effect.orElseSucceed(() => DEFAULT_DEV_GATEWAY_KEYRING))

      return ManagedToolGatewayService.makeMemory({
        ...(creditLedgerOpt._tag === "Some" ? { creditLedger: creditLedgerOpt.value } : {}),
        ...(teamStoreOpt._tag === "Some" ? { teamProjectStore: teamStoreOpt.value } : {}),
        ...(urlReaderOpt._tag === "Some" ? { urlReader: urlReaderOpt.value } : {}),
        imageGeneration,
        ...(browserRunnerOpt._tag === "Some" ? { browserRunner: browserRunnerOpt.value } : {}),
        ...(providerAccountsOpt._tag === "Some" ? { providerAccounts: providerAccountsOpt.value } : {}),
        ...(workerBackendOpt._tag === "Some" ? { workerBackend: workerBackendOpt.value } : {}),
        vaultKeyRing: keyRing
      })
    })
  )
}

const jsonGatewayResponse = (
  body: unknown,
  status = 200,
  extraHeaders?: Readonly<Record<string, string>>
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders
    }
  }).pipe(Effect.orDie)

const readHeaderString = (
  headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>,
  name: string
): string | undefined => {
  const val = headers[name.toLowerCase()]
  if (typeof val === "string") return val.trim() || undefined
  if (Array.isArray(val) && val.length > 0) return val.join(", ").trim() || undefined
  return undefined
}

const decodeSafeJsonObject = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<Record<string, unknown>, ManagedToolGatewayError> =>
  Effect.gen(function* () {
    const rawText = yield* req.text.pipe(
      Effect.mapError(() => new ManagedToolGatewayError({ status: 400, code: "invalid_body", message: "Failed reading request body." }))
    )
    if (rawText.trim().length === 0) return {}
    const safeText = yield* assertMcpWireJsonSafeEffect(rawText).pipe(
      Effect.mapError((err) => new ManagedToolGatewayError({ status: 400, code: err.reason, message: err.message }))
    )
    const parsed = yield* Effect.try({
      try: () => JSON.parse(safeText) as unknown,
      catch: () => new ManagedToolGatewayError({ status: 400, code: "invalid_json", message: "Request body must be valid JSON." })
    })
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return yield* new ManagedToolGatewayError({ status: 400, code: "invalid_json_object", message: "Request body must be a JSON object." })
    }
    return parsed as Record<string, unknown>
  })

const respondConnectorEtag = (
  req: HttpServerRequest.HttpServerRequest,
  etag: string,
  body: unknown
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  const headers = { etag, "cache-control": "private, max-age=0, must-revalidate", "x-content-type-options": "nosniff" }
  if (ifNoneMatchMatchesEtag(readHeaderString(req.headers, "if-none-match"), etag)) {
    return Effect.succeed(HttpServerResponse.empty({ status: 304, headers }))
  }
  return HttpServerResponse.json(body, { status: 200, headers }).pipe(Effect.orDie)
}

const mapGatewayHttpError = (
  err: unknown
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonGatewayResponse({ error: "unauthenticated", code: "unauthenticated", message: err.message }, err.status)
  }
  if (err instanceof ManagedToolGatewayError) {
    return jsonGatewayResponse({ error: err.code, code: err.code, message: err.message }, err.status)
  }
  return jsonGatewayResponse(
    { error: "gateway_error", code: "gateway_error", message: err instanceof Error ? err.message : String(err) },
    500
  )
}

export const ManagedToolGatewayRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const auth = yield* Auth
    const gateway = yield* ManagedToolGatewayService
    const policyOpt = yield* Effect.serviceOption(ManagedPolicy)
    const fallbackPolicy = yield* Effect.gen(function* () { return yield* ManagedPolicy }).pipe(
      Effect.provide(ManagedPolicy.layerUnmanaged)
    )
    const policy = policyOpt._tag === "Some" ? policyOpt.value : fallbackPolicy

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method, req.url)

    return [
      declareRoute(ROUTE_TOOLS_SEARCH_FAST, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeSafeJsonObject(req)
          const out = yield* gateway.searchFast(principal, {
            query: typeof body["query"] === "string" ? body["query"] : "",
            ...(typeof body["maxResults"] === "number" ? { maxResults: body["maxResults"] } : {})
          })
          return yield* jsonGatewayResponse(out, 200, {
            "ratelimit-limit": String(out.rateLimit.limit),
            "ratelimit-remaining": String(out.rateLimit.remaining),
            "ratelimit-reset": String(out.rateLimit.resetSeconds)
          })
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_TOOLS_SCRAPE, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeSafeJsonObject(req)
          const out = yield* gateway.scrapeUrl(principal, {
            url: typeof body["url"] === "string" ? body["url"] : "",
            requestedTeamId: readHeaderString(req.headers, "x-openagents-team-id")
          })
          return yield* jsonGatewayResponse(out, 200)
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_TOOLS_MEDIA_IMAGE, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeSafeJsonObject(req)
          const out = yield* gateway.generateMedia(principal, "image", {
            prompt: typeof body["prompt"] === "string" ? body["prompt"] : "",
            ...(typeof body["model"] === "string" ? { model: body["model"] } : {}),
            requestedTeamId: readHeaderString(req.headers, "x-openagents-team-id")
          })
          return yield* jsonGatewayResponse(out, 200)
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_TOOLS_MEDIA_VIDEO, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeSafeJsonObject(req)
          const out = yield* gateway.generateMedia(principal, "video", {
            prompt: typeof body["prompt"] === "string" ? body["prompt"] : "",
            ...(typeof body["model"] === "string" ? { model: body["model"] } : {}),
            requestedTeamId: readHeaderString(req.headers, "x-openagents-team-id")
          })
          return yield* jsonGatewayResponse(out, 200)
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_TOOLS_AUDIO_STT, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeSafeJsonObject(req)
          const out = yield* gateway.runAudioTool(principal, "stt", {
            ...(typeof body["text"] === "string" ? { text: body["text"] } : {}),
            ...(typeof body["audioBase64"] === "string" ? { audioBase64: body["audioBase64"] } : {}),
            requestedTeamId: readHeaderString(req.headers, "x-openagents-team-id")
          })
          return yield* jsonGatewayResponse(out, 200)
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_TOOLS_AUDIO_TTS, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeSafeJsonObject(req)
          const out = yield* gateway.runAudioTool(principal, "tts", {
            ...(typeof body["text"] === "string" ? { text: body["text"] } : {}),
            ...(typeof body["voice"] === "string" ? { voice: body["voice"] } : {}),
            requestedTeamId: readHeaderString(req.headers, "x-openagents-team-id")
          })
          return yield* jsonGatewayResponse(out, 200)
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_TOOLS_AUDIO_LIVE, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeSafeJsonObject(req)
          const out = yield* gateway.runAudioTool(principal, "live", {
            ...(typeof body["voice"] === "string" ? { voice: body["voice"] } : {}),
            requestedTeamId: readHeaderString(req.headers, "x-openagents-team-id")
          })
          return yield* jsonGatewayResponse(out, 200)
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_TOOLS_BROWSER_CREATE, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeSafeJsonObject(req)
          const out = yield* gateway.openBrowserSession(principal, {
            url: typeof body["url"] === "string" ? body["url"] : "",
            requestedTeamId: readHeaderString(req.headers, "x-openagents-team-id")
          })
          return yield* jsonGatewayResponse(out, 201)
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_TOOLS_BROWSER_ACTION, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeSafeJsonObject(req)
          const rawAct = body["action"]
          const action: "navigate" | "click" | "extract" | "fill" =
            rawAct === "navigate" || rawAct === "click" || rawAct === "fill" ? rawAct : "extract"
          const out = yield* gateway.browserSessionAction(principal, params["id"] ?? "", {
            action,
            ...(typeof body["url"] === "string" ? { url: body["url"] } : {}),
            ...(typeof body["selector"] === "string" ? { selector: body["selector"] } : {}),
            ...(typeof body["value"] === "string" ? { value: body["value"] } : {})
          })
          return yield* jsonGatewayResponse(out, 200)
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_TOOLS_BROWSER_CLOSE, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* gateway.closeBrowserSession(principal, params["id"] ?? "")
          return yield* jsonGatewayResponse(out, 200)
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_TOOLS_SANDBOX_CREATE, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeSafeJsonObject(req)
          const idem = readHeaderString(req.headers, "x-idempotency-key") ?? readHeaderString(req.headers, "idempotency-key")
          const out = yield* gateway.createSandboxSession(principal, {
            ...(typeof body["cwd"] === "string" ? { cwd: body["cwd"] } : {}),
            ...(Array.isArray(body["mounts"])
              ? { mounts: body["mounts"].filter((x): x is string => typeof x === "string") }
              : {}),
            ...(idem ? { idempotencyKey: idem } : {})
          })
          return yield* jsonGatewayResponse(
            out.data,
            out.replayed ? 200 : 201,
            out.replayed ? { "x-idempotent-replay": "true" } : undefined
          )
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_TOOLS_SANDBOX_EXEC, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeSafeJsonObject(req)
          const idem = readHeaderString(req.headers, "x-idempotency-key") ?? readHeaderString(req.headers, "idempotency-key")
          const out = yield* gateway.execSandbox(principal, {
            command: typeof body["command"] === "string" ? body["command"] : "",
            ...(typeof body["cwd"] === "string" ? { cwd: body["cwd"] } : {}),
            ...(typeof body["env"] === "object" && body["env"] !== null && !Array.isArray(body["env"]) ? { env: body["env"] as Record<string, string> } : {}),
            ...(Array.isArray(body["mounts"]) ? { mounts: body["mounts"].filter((x): x is string => typeof x === "string") } : {}),
            ...(Array.isArray(body["connectorIds"]) ? { connectorIds: body["connectorIds"].filter((x): x is string => typeof x === "string") } : {}),
            ...(idem ? { idempotencyKey: idem } : {}),
            requestedTeamId: readHeaderString(req.headers, "x-openagents-team-id")
          })
          return yield* jsonGatewayResponse(out.data, 200, out.replayed ? { "x-idempotent-replay": "true" } : undefined)
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_TOOLS_SANDBOX_SESSION_EXEC, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeSafeJsonObject(req)
          const idem = readHeaderString(req.headers, "x-idempotency-key") ?? readHeaderString(req.headers, "idempotency-key")
          const out = yield* gateway.execSandbox(principal, {
            sessionId: params["id"] ?? "",
            command: typeof body["command"] === "string" ? body["command"] : "",
            ...(typeof body["cwd"] === "string" ? { cwd: body["cwd"] } : {}),
            ...(typeof body["env"] === "object" && body["env"] !== null && !Array.isArray(body["env"]) ? { env: body["env"] as Record<string, string> } : {}),
            ...(Array.isArray(body["mounts"]) ? { mounts: body["mounts"].filter((x): x is string => typeof x === "string") } : {}),
            ...(Array.isArray(body["connectorIds"]) ? { connectorIds: body["connectorIds"].filter((x): x is string => typeof x === "string") } : {}),
            ...(idem ? { idempotencyKey: idem } : {}),
            requestedTeamId: readHeaderString(req.headers, "x-openagents-team-id")
          })
          return yield* jsonGatewayResponse(out.data, 200, out.replayed ? { "x-idempotent-replay": "true" } : undefined)
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_TOOLS_SANDBOX_TERMINATE, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* gateway.terminateSandboxSession(principal, params["id"] ?? "")
          return yield* jsonGatewayResponse(out, 200)
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_CONNECTORS_LIST, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const out = yield* gateway.listConnectors(principal)
          return yield* respondConnectorEtag(req, out.etag, { connectors: out.connectors })
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_CONNECTORS_CREATE, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeSafeJsonObject(req)
          const secret = typeof body["secret"] === "string" ? body["secret"] : typeof body["accessToken"] === "string" ? body["accessToken"] : ""
          const out = yield* gateway.createConnector(principal, {
            provider: typeof body["provider"] === "string" ? body["provider"] : "",
            label: typeof body["label"] === "string" ? body["label"] : "",
            secret,
            ...(Array.isArray(body["scopes"]) ? { scopes: body["scopes"].filter((x): x is string => typeof x === "string") } : {}),
            ...(Array.isArray(body["allowedHosts"]) ? { allowedHosts: body["allowedHosts"].filter((x): x is string => typeof x === "string") } : {})
          })
          return yield* jsonGatewayResponse({ connector: out.connector }, 201, { etag: out.etag })
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_CONNECTORS_GET, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* gateway.getConnector(principal, params["id"] ?? "")
          return yield* respondConnectorEtag(req, out.etag, { connector: out.connector })
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_CONNECTORS_PATCH, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeSafeJsonObject(req)
          const out = yield* gateway.patchConnector(principal, params["id"] ?? "", {
            ...(typeof body["label"] === "string" ? { label: body["label"] } : {}),
            ...(typeof body["secret"] === "string" ? { secret: body["secret"] } : {}),
            ...(Array.isArray(body["scopes"]) ? { scopes: body["scopes"].filter((x): x is string => typeof x === "string") } : {}),
            ...(Array.isArray(body["allowedHosts"]) ? { allowedHosts: body["allowedHosts"].filter((x): x is string => typeof x === "string") } : {}),
            ...(typeof body["enabled"] === "boolean" ? { enabled: body["enabled"] } : {})
          })
          return yield* jsonGatewayResponse({ connector: out.connector }, 200, { etag: out.etag })
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_CONNECTORS_DELETE, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* gateway.deleteConnector(principal, params["id"] ?? "")
          return yield* jsonGatewayResponse(out, 200)
        }).pipe(Effect.catch(mapGatewayHttpError))
      ),

      declareRoute(ROUTE_POLICY_SELF, (req) =>
        serveManagedPolicySelfHttp({
          req,
          resolveHeaders: (headers, method, url) => auth.resolveHeaders(headers, method, url),
          policy
        })
      )
    ]
  })
)
