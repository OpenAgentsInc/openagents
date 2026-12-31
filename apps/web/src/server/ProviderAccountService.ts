import {
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  verify as cryptoVerify,
  type JsonWebKey
} from "node:crypto"
import { Db, LiveQueryInvalidator } from "@openagentsinc/server-core/server"
import { Data, Clock, Context, Effect, Layer, Option, Redacted } from "effect"
import {
  defaultModelsForProvider,
  deriveExecutionScope,
  makeManagedProviderAccount,
  MANAGED_PROVIDER_ACCOUNT_ID,
  sanitizeProviderModels,
  sanitizeProviderShortText,
  validateAwsRegion,
  validateGcpLocation,
  validateGcpProject,
  validateOAuthCallbackUrl,
  validateProviderBaseUrl,
  type LocalDiscoveredAccountInput,
  type ProviderAccountPublic,
  type ProviderAccountStatus,
  type ProviderAuthKind,
  type ProviderBackend,
  type ProviderKind,
  type ProviderModelInfo,
  type ProviderOAuthCallbackMode,
  type ProviderOAuthKind,
  type StartProviderOAuthResponse
} from "@openagentsinc/shared/provider-accounts.ts"
import {
  createLazyMemoryEffuseDeps,
  type EffuseDomainDeps,
  type LegacyRpcClientLike,
  type LegacyRpcConfigLike,
  type LegacyRpcErrorLike,
  makeProviderAccountsRepo,
  makeStructuralHttpRpcClient,
  type ProviderAccountsRepoError,
  resolveEffuseDbFromEnvOrContext
} from "./domains/d7-d8-agents-vaults-ops/index.ts"
import {
  buildProviderVaultKeyRingFromEnv,
  decryptAndLazyRotateProviderSecret,
  decryptProviderSecret,
  encryptProviderSecret,
  ProviderVaultCryptoError,
  type ProviderVaultKeyRing
} from "./ProviderVaultCrypto.ts"

export type ProviderAccountErrorCode =
  | "invalid_input"
  | "unsupported_auth_kind"
  | "not_found"
  | "forbidden"
  | "local_only_account"
  | "oauth_not_configured"
  | "oauth_invalid_state"
  | "oauth_exchange_failed"
  | "needs_reauth"
  | "rate_limited"
  | "upstream_error"
  | "crypto_error"
  | "persistence_error"

export class ProviderAccountError extends Data.TaggedError("ProviderAccountError")<{
  readonly status: number
  readonly code: ProviderAccountErrorCode
  readonly message: string
  readonly resetAtMs?: number | undefined
}> {
  constructor(message: string, status = 500, code: ProviderAccountErrorCode = "upstream_error", resetAtMs?: number | undefined) {
    super({ message, status, code, ...(resetAtMs !== undefined ? { resetAtMs } : {}) })
  }
}

export type StoredProviderSecret =
  | {
      readonly kind: "oauth_subscription"
      readonly provider: ProviderOAuthKind
      readonly accessToken: string
      readonly refreshToken?: string | undefined
      readonly idToken?: string | undefined
      readonly tokenType: string
      readonly clientId: string
      readonly clientSecret?: string | undefined
      readonly issuer: string
      readonly tokenEndpoint: string
      readonly revocationEndpoint?: string | undefined
      readonly resource?: string | undefined
      readonly scopes: ReadonlyArray<string>
      readonly earliestRefreshAtMs?: number | undefined
    }
  | {
      readonly kind: "api_key"
      readonly provider: "anthropic" | "openai" | "google"
      readonly apiKey: string
      readonly baseUrl?: string | undefined
      readonly organizationId?: string | undefined
    }
  | {
      readonly kind: "setup_token"
      readonly provider: "anthropic"
      readonly accessToken: string
      readonly refreshToken?: string | undefined
      readonly baseUrl?: string | undefined
    }
  | {
      readonly kind: "bedrock"
      readonly provider: "anthropic"
      readonly awsRegion: string
      readonly bedrockApiKey?: string | undefined
      readonly awsAccessKeyId?: string | undefined
      readonly awsSecretAccessKey?: string | undefined
      readonly awsSessionToken?: string | undefined
      readonly baseUrl?: string | undefined
    }
  | {
      readonly kind: "vertex_adc"
      readonly provider: "anthropic" | "google"
      readonly gcpProject: string
      readonly gcpLocation: string
      readonly serviceAccountJson?: string | undefined
      readonly accessToken?: string | undefined
    }

interface PendingOAuthTransaction {
  readonly flowId: string
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly provider: ProviderOAuthKind
  readonly label: string
  readonly state: string
  readonly nonce: string
  readonly codeVerifier: string
  readonly redirectUri: string
  readonly callbackMode: ProviderOAuthCallbackMode
  readonly clientId: string
  readonly clientSecret?: string | undefined
  readonly dynamicClient: boolean
  readonly issuer: string
  readonly tokenEndpoint: string
  readonly revocationEndpoint?: string | undefined
  readonly jwksUri?: string | undefined
  readonly userinfoEndpoint?: string | undefined
  readonly resource?: string | undefined
  readonly scopes: ReadonlyArray<string>
  readonly returnTo: string
  readonly createdAtMs: number
  readonly expiresAtMs: number
}

export type ResolvedExecutionCredentials =
  | {
      readonly kind: "managed_credits"
      readonly provider: "openagents"
      readonly account: ProviderAccountPublic
    }
  | {
      readonly kind: "oauth_subscription"
      readonly provider: ProviderOAuthKind
      readonly account: ProviderAccountPublic
      readonly accessToken: Redacted.Redacted<string>
      readonly tokenType: string
      readonly expiresAtMs?: number | undefined
      readonly issuer: string
      readonly resource?: string | undefined
    }
  | {
      readonly kind: "api_key"
      readonly provider: "anthropic" | "openai" | "google"
      readonly account: ProviderAccountPublic
      readonly apiKey: Redacted.Redacted<string>
      readonly baseUrl?: string | undefined
      readonly organizationId?: string | undefined
    }
  | {
      readonly kind: "setup_token"
      readonly provider: "anthropic"
      readonly account: ProviderAccountPublic
      readonly accessToken: Redacted.Redacted<string>
      readonly baseUrl?: string | undefined
    }
  | {
      readonly kind: "bedrock"
      readonly provider: "anthropic"
      readonly account: ProviderAccountPublic
      readonly awsRegion: string
      readonly bedrockApiKey?: Redacted.Redacted<string> | undefined
      readonly awsAccessKeyId?: Redacted.Redacted<string> | undefined
      readonly awsSecretAccessKey?: Redacted.Redacted<string> | undefined
      readonly awsSessionToken?: Redacted.Redacted<string> | undefined
      readonly baseUrl?: string | undefined
    }
  | {
      readonly kind: "vertex_adc"
      readonly provider: "anthropic" | "google"
      readonly account: ProviderAccountPublic
      readonly gcpProject: string
      readonly gcpLocation: string
      readonly serviceAccountJson?: Redacted.Redacted<string> | undefined
      readonly accessToken?: Redacted.Redacted<string> | undefined
    }

export interface SaveProviderCredentialInput {
  readonly providerAccountId?: string | undefined
  readonly teamId?: string | undefined
  readonly provider: "anthropic" | "openai" | "google"
  readonly authKind: "api_key" | "setup_token" | "vertex_adc"
  readonly backend?: ProviderBackend | undefined
  readonly label?: string | undefined
  readonly apiKey?: string | undefined
  readonly setupToken?: string | undefined
  readonly baseUrl?: string | undefined
  readonly organizationId?: string | undefined
  readonly awsRegion?: string | undefined
  readonly bedrockApiKey?: string | undefined
  readonly awsAccessKeyId?: string | undefined
  readonly awsSecretAccessKey?: string | undefined
  readonly awsSessionToken?: string | undefined
  readonly gcpProject?: string | undefined
  readonly gcpLocation?: string | undefined
  readonly serviceAccountJson?: string | undefined
  readonly vertexAccessToken?: string | undefined
}

export interface StartProviderOAuthInput {
  readonly provider: ProviderOAuthKind
  readonly origin: string
  readonly label?: string | undefined
  readonly teamId?: string | undefined
  readonly returnTo?: string | undefined
  readonly callbackMode?: ProviderOAuthCallbackMode | undefined
}

export interface CompleteProviderOAuthCallbackInput {
  readonly provider: ProviderOAuthKind
  readonly flowId?: string | undefined
  readonly code?: string | undefined
  readonly state?: string | undefined
  readonly error?: string | undefined
  readonly errorDescription?: string | undefined
  readonly clientId?: string | undefined
  readonly callbackUrl?: string | undefined
}

export interface CompleteProviderOAuthResult {
  readonly account: ProviderAccountPublic
  readonly returnTo: string
}

export interface ProviderOAuthEnvConfig {
  readonly openAiDiscoveryUrl: string
  readonly openAiResource: string
  readonly openAiClientId: string
  readonly openAiClientSecret: string
  readonly openAiScopes: ReadonlyArray<string>
  readonly openAiModelsUrl: string
  readonly openAiDynamicLoopbackRedirectUri: string
  readonly googleClientId: string
  readonly googleClientSecret: string
  readonly googleRedirectUri: string
  readonly googleScopes: ReadonlyArray<string>
  readonly googleAuthUrl: string
  readonly googleTokenUrl: string
  readonly googleRevokeUrl: string
  readonly googleUserinfoUrl: string
  readonly googleModelsUrl: string
}

export interface ProviderAccountServiceConfig {
  readonly keyRing?: ProviderVaultKeyRing | undefined
  readonly oauth?: Partial<ProviderOAuthEnvConfig> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly refreshLockTtlMs?: number | undefined
  readonly refreshWaitStepMs?: number | undefined
  readonly refreshWaitMaxAttempts?: number | undefined
  readonly verifyLiveCredentialsOnSave?: boolean | undefined
}

export interface ProviderAccountServiceApi {
  readonly mode: "effuse" | "convex" | "memory"
  readonly listAccounts: (
    accountId: string,
    opts?: {
      readonly teamId?: string | undefined
      readonly includeManagedDefault?: boolean | undefined
    }
  ) => Effect.Effect<ReadonlyArray<ProviderAccountPublic>, ProviderAccountError>
  readonly getAccount: (
    accountId: string,
    providerAccountId: string
  ) => Effect.Effect<ProviderAccountPublic | null, ProviderAccountError>
  readonly startOAuth: (
    accountId: string,
    input: StartProviderOAuthInput
  ) => Effect.Effect<StartProviderOAuthResponse, ProviderAccountError>
  readonly completeOAuthCallback: (
    accountId: string | undefined,
    input: CompleteProviderOAuthCallbackInput
  ) => Effect.Effect<CompleteProviderOAuthResult, ProviderAccountError>
  readonly saveCredential: (
    accountId: string,
    input: SaveProviderCredentialInput
  ) => Effect.Effect<ProviderAccountPublic, ProviderAccountError>
  readonly disconnectAccount: (
    accountId: string,
    providerAccountId: string
  ) => Effect.Effect<{ readonly disconnected: boolean }, ProviderAccountError>
  readonly refreshAccount: (
    accountId: string,
    providerAccountId: string,
    opts?: { readonly force?: boolean | undefined }
  ) => Effect.Effect<ProviderAccountPublic, ProviderAccountError>
  readonly upsertLocalDiscoveredAccounts: (
    accountId: string,
    input: {
      readonly desktopHostId: string
      readonly hostLabel?: string | undefined
      readonly accounts: ReadonlyArray<LocalDiscoveredAccountInput>
    }
  ) => Effect.Effect<ReadonlyArray<ProviderAccountPublic>, ProviderAccountError>
  readonly markAccountStatus: (
    accountId: string,
    providerAccountId: string,
    patch: {
      readonly status: ProviderAccountStatus
      readonly statusDetail?: string | undefined
      readonly clearStatusDetail?: boolean | undefined
      readonly resetAtMs?: number | undefined
      readonly clearResetAt?: boolean | undefined
    }
  ) => Effect.Effect<ProviderAccountPublic | null, ProviderAccountError>
  readonly resolveCredentialsForExecution: (
    accountId: string,
    providerAccountId: string,
    opts?: {
      readonly target?: "cloud" | "local" | undefined
      readonly forceRefresh?: boolean | undefined
    }
  ) => Effect.Effect<ResolvedExecutionCredentials, ProviderAccountError>
}

// ---- Constants & OAuth Helpers ----

const DEFAULT_OPENAI_DISCOVERY_URL = "https://auth.openai.com/.well-known/openid-configuration"
const DEFAULT_OPENAI_ISSUER = "https://auth.openai.com"
const DEFAULT_OPENAI_RESOURCE = "https://api.openai.com/v1"
const DEFAULT_OPENAI_MODELS_URL = "https://api.openai.com/v1/models"
const DEFAULT_OPENAI_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "resource.invoke",
  "chatgpt.tokens.use.direct"
]
const DEFAULT_OPENAI_DYNAMIC_LOOPBACK_URI = "http://127.0.0.1:1455/auth/callback"

const DEFAULT_GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
const DEFAULT_GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
const DEFAULT_GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke"
const DEFAULT_GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo"
const DEFAULT_GOOGLE_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models"
const DEFAULT_GOOGLE_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/generative-language.retriever",
  "https://www.googleapis.com/auth/cloud-platform"
]

const PENDING_OAUTH_TTL_MS = 10 * 60_000
const TOKEN_REFRESH_LEAD_MS = 60_000
const DEFAULT_REFRESH_LOCK_TTL_MS = 25_000
const DEFAULT_REFRESH_WAIT_STEP_MS = 50
const DEFAULT_REFRESH_WAIT_MAX_ATTEMPTS = 100
const DISCOVERY_CACHE_TTL_MS = 10 * 60_000
const JWKS_CACHE_TTL_MS = 10 * 60_000
const FETCH_TIMEOUT_MS = 20_000

const PERMANENT_OAUTH_ERROR_CODES = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused"
])

const PLAN_LABELS: Readonly<Record<string, string>> = {
  free: "Free",
  go: "Go",
  plus: "Plus",
  pro: "Pro",
  prolite: "Pro Lite",
  promax: "Pro Max",
  team: "Team",
  business: "Business",
  enterprise: "Enterprise",
  edu: "Edu"
}

const splitScopes = (raw: string | undefined, fallback: ReadonlyArray<string>): ReadonlyArray<string> => {
  const trimmed = (raw ?? "").trim()
  if (trimmed.length === 0) return fallback
  const parts = trimmed.split(/\s+/).filter((s) => s.length > 0)
  return parts.length > 0 ? parts : fallback
}

export const resolveProviderOAuthEnvConfig = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  overrides?: Partial<ProviderOAuthEnvConfig>
): ProviderOAuthEnvConfig => ({
  openAiDiscoveryUrl:
    overrides?.openAiDiscoveryUrl ??
    ((env["OPENAI_OAUTH_DISCOVERY_URL"] ?? "").trim() || DEFAULT_OPENAI_DISCOVERY_URL),
  openAiResource:
    overrides?.openAiResource ??
    ((env["OPENAI_OAUTH_RESOURCE"] ?? "").trim() || DEFAULT_OPENAI_RESOURCE),
  openAiClientId:
    overrides?.openAiClientId ??
    ((env["OPENAI_OAUTH_CLIENT_ID"] ?? env["OA_OPENAI_OAUTH_CLIENT_ID"] ?? "").trim()),
  openAiClientSecret:
    overrides?.openAiClientSecret ??
    ((env["OPENAI_OAUTH_CLIENT_SECRET"] ?? env["OA_OPENAI_OAUTH_CLIENT_SECRET"] ?? "").trim()),
  openAiScopes:
    overrides?.openAiScopes ??
    splitScopes(env["OPENAI_OAUTH_SCOPES"], DEFAULT_OPENAI_SCOPES),
  openAiModelsUrl:
    overrides?.openAiModelsUrl ??
    ((env["OPENAI_MODELS_URL"] ?? "").trim() || DEFAULT_OPENAI_MODELS_URL),
  openAiDynamicLoopbackRedirectUri:
    overrides?.openAiDynamicLoopbackRedirectUri ??
    ((env["OPENAI_OAUTH_LOOPBACK_REDIRECT_URI"] ?? "").trim() || DEFAULT_OPENAI_DYNAMIC_LOOPBACK_URI),
  googleClientId:
    overrides?.googleClientId ??
    ((env["GOOGLE_PROVIDER_OAUTH_CLIENT_ID"] ?? env["OA_GOOGLE_OAUTH_CLIENT_ID"] ?? "").trim()),
  googleClientSecret:
    overrides?.googleClientSecret ??
    ((env["GOOGLE_PROVIDER_OAUTH_CLIENT_SECRET"] ?? env["OA_GOOGLE_OAUTH_CLIENT_SECRET"] ?? "").trim()),
  googleRedirectUri:
    overrides?.googleRedirectUri ??
    ((env["GOOGLE_PROVIDER_OAUTH_REDIRECT_URI"] ?? "").trim()),
  googleScopes:
    overrides?.googleScopes ??
    splitScopes(env["GOOGLE_PROVIDER_OAUTH_SCOPES"], DEFAULT_GOOGLE_SCOPES),
  googleAuthUrl:
    overrides?.googleAuthUrl ??
    ((env["GOOGLE_PROVIDER_OAUTH_AUTH_URL"] ?? "").trim() || DEFAULT_GOOGLE_AUTH_URL),
  googleTokenUrl:
    overrides?.googleTokenUrl ??
    ((env["GOOGLE_PROVIDER_OAUTH_TOKEN_URL"] ?? "").trim() || DEFAULT_GOOGLE_TOKEN_URL),
  googleRevokeUrl:
    overrides?.googleRevokeUrl ??
    ((env["GOOGLE_PROVIDER_OAUTH_REVOKE_URL"] ?? "").trim() || DEFAULT_GOOGLE_REVOKE_URL),
  googleUserinfoUrl:
    overrides?.googleUserinfoUrl ??
    ((env["GOOGLE_PROVIDER_OAUTH_USERINFO_URL"] ?? "").trim() || DEFAULT_GOOGLE_USERINFO_URL),
  googleModelsUrl:
    overrides?.googleModelsUrl ??
    ((env["GOOGLE_MODELS_URL"] ?? "").trim() || DEFAULT_GOOGLE_MODELS_URL)
})

const sha256Base64Url = (input: string): string =>
  createHash("sha256").update(input, "utf8").digest("base64url")

const maskCredentialHint = (secret: string): string => {
  const clean = secret.trim()
  if (clean.length < 16) return "••••"
  return `${clean.slice(0, 4)}…${clean.slice(-4)}`
}

const normalizeProviderAccountLabel = (raw: string): string =>
  sanitizeProviderShortText(raw, 96).replace(/\s+/g, " ").trim().toLowerCase()

const parseRetryAfterMs = (
  res: Response,
  body: Record<string, unknown> | null,
  nowMs: number
): number | undefined => {
  const retryAfter = res.headers.get("retry-after")?.trim()
  if (retryAfter) {
    const secs = Number(retryAfter)
    if (Number.isFinite(secs) && secs >= 0) {
      return nowMs + Math.ceil(secs * 1000)
    }
    const parsedDate = Date.parse(retryAfter)
    if (Number.isFinite(parsedDate) && parsedDate > nowMs) {
      return parsedDate
    }
  }
  const resetAtMs = body?.["resetAtMs"] ?? body?.["reset_at_ms"]
  if (typeof resetAtMs === "number" && Number.isFinite(resetAtMs) && resetAtMs > nowMs) {
    return Math.floor(resetAtMs)
  }
  const resetAtSec = body?.["reset_at"] ?? body?.["resetAt"]
  if (typeof resetAtSec === "number" && Number.isFinite(resetAtSec) && resetAtSec > 0) {
    return resetAtSec > 10_000_000_000 ? Math.floor(resetAtSec) : Math.floor(resetAtSec * 1000)
  }
  return undefined
}

const safeJsonParse = (raw: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

const fetchWithTimeout = async (
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<Response> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchFn(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

const mapCryptoError = (err: unknown): ProviderAccountError => {
  if (err instanceof ProviderVaultCryptoError) {
    return new ProviderAccountError(err.message, 500, "crypto_error")
  }
  return new ProviderAccountError(
    "Provider credential cryptographic operation failed.",
    500,
    "crypto_error"
  )
}

const mapConvexError = (err: LegacyRpcErrorLike): ProviderAccountError => {
  const msg = err.message || "Provider account persistence error."
  const lower = msg.toLowerCase()
  const status = err.status ?? 502
  if (
    status === 403 ||
    lower.includes("forbidden") ||
    lower.includes("permission") ||
    lower.includes("only team owners")
  ) {
    return new ProviderAccountError(msg, 403, "forbidden")
  }
  if (lower.includes("invalid")) {
    return new ProviderAccountError(msg, 400, "invalid_input")
  }
  return new ProviderAccountError(msg, status >= 400 ? status : 502, "persistence_error")
}

const mapRepoError = (err: ProviderAccountsRepoError): ProviderAccountError => {
  if (err.code === "forbidden") {
    return new ProviderAccountError(err.message, 403, "forbidden")
  }
  if (err.code === "invalid_input") {
    return new ProviderAccountError(err.message, 400, "invalid_input")
  }
  if (err.code === "not_found") {
    return new ProviderAccountError(err.message, 404, "not_found")
  }
  return new ProviderAccountError(err.message, err.status >= 400 ? err.status : 500, "persistence_error")
}

// ---- OIDC Discovery & JWKS ID Token Verification ----

interface OidcDiscoveryDoc {
  readonly issuer: string
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly revocationEndpoint?: string | undefined
  readonly jwksUri: string
}

interface DecodedJwt {
  readonly header: Record<string, unknown>
  readonly payload: Record<string, unknown>
  readonly signingInput: string
  readonly signature: Buffer
}

const decodeJwtParts = (token: string): DecodedJwt | null => {
  const parts = token.split(".")
  if (parts.length !== 3) return null
  try {
    const header = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8")) as unknown
    const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as unknown
    if (
      !header ||
      typeof header !== "object" ||
      Array.isArray(header) ||
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload)
    ) {
      return null
    }
    return {
      header: header as Record<string, unknown>,
      payload: payload as Record<string, unknown>,
      signingInput: `${parts[0]!}.${parts[1]!}`,
      signature: Buffer.from(parts[2]!, "base64url")
    }
  } catch {
    return null
  }
}

const verifyJwtSignatureWithJwk = (
  jwt: DecodedJwt,
  jwk: JsonWebKey
): boolean => {
  const alg = typeof jwt.header["alg"] === "string" ? jwt.header["alg"] : ""
  try {
    const publicKey = createPublicKey({ key: jwk, format: "jwk" })
    const data = Buffer.from(jwt.signingInput, "utf8")
    if (alg === "RS256") {
      return cryptoVerify("sha256", data, publicKey, jwt.signature)
    }
    if (alg === "ES256") {
      return cryptoVerify(
        "sha256",
        data,
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        jwt.signature
      )
    }
    return false
  } catch {
    return false
  }
}

// ---- Persistence Backend Abstraction (Convex + Memory Parity) ----

interface StoredSecretRow {
  readonly providerAccountId: string
  readonly accountId: string
  readonly secretEnc: string
  readonly keyVersion: string
  readonly expiresAtMs?: number | undefined
  readonly refreshLockUntilMs?: number | undefined
  readonly updatedMs: number
}

type AcquireLockOutcome =
  | { readonly status: "not_found" }
  | { readonly status: "locked"; readonly lockUntilMs: number }
  | {
      readonly status: "acquired"
      readonly lockUntilMs: number
      readonly secret: StoredSecretRow
      readonly account: ProviderAccountPublic
    }

interface DeletedProviderSecretSummary {
  readonly accountId: string
  readonly providerAccountId: string
  readonly secretEnc: string
  readonly keyVersion: string
}

interface DeleteAccountOutcome {
  readonly deleted: boolean
  readonly deletedSecret?: DeletedProviderSecretSummary | undefined
}

interface RefreshMutationOutcome {
  readonly applied: boolean
  readonly account: ProviderAccountPublic | null
}

interface ProviderVaultBackend {
  readonly mode: "effuse" | "convex" | "memory"
  readonly listAccounts: (
    accountId: string,
    teamId?: string
  ) => Effect.Effect<ReadonlyArray<ProviderAccountPublic>, ProviderAccountError>
  readonly getAccount: (
    accountId: string,
    providerAccountId: string
  ) => Effect.Effect<ProviderAccountPublic | null, ProviderAccountError>
  readonly upsertAccountWithSecret: (input: {
    readonly accountId: string
    readonly providerAccountId: string
    readonly teamId?: string | undefined
    readonly provider: ProviderKind
    readonly label: string
    readonly authKind: ProviderAuthKind
    readonly backend?: ProviderBackend | undefined
    readonly executionScope: ProviderAccountPublic["executionScope"]
    readonly desktopHostId?: string | undefined
    readonly identitySummary: string
    readonly availableModels: ReadonlyArray<ProviderModelInfo>
    readonly status: ProviderAccountStatus
    readonly statusDetail?: string | undefined
    readonly resetAtMs?: number | undefined
    readonly secretEnc: string
    readonly keyVersion: string
    readonly expiresAtMs?: number | undefined
    readonly nowMs: number
  }) => Effect.Effect<ProviderAccountPublic, ProviderAccountError>
  readonly upsertLocalDiscovered: (input: {
    readonly accountId: string
    readonly desktopHostId: string
    readonly hostLabel?: string | undefined
    readonly accounts: ReadonlyArray<LocalDiscoveredAccountInput>
    readonly nowMs: number
  }) => Effect.Effect<ReadonlyArray<ProviderAccountPublic>, ProviderAccountError>
  readonly getSecret: (
    accountId: string,
    providerAccountId: string
  ) => Effect.Effect<{ readonly account: ProviderAccountPublic; readonly secret: StoredSecretRow } | null, ProviderAccountError>
  readonly acquireRefreshLock: (input: {
    readonly accountId: string
    readonly providerAccountId: string
    readonly lockTtlMs: number
    readonly nowMs: number
  }) => Effect.Effect<AcquireLockOutcome, ProviderAccountError>
  readonly completeRefresh: (input: {
    readonly accountId: string
    readonly providerAccountId: string
    readonly expectedLockUntilMs?: number | undefined
    readonly secretEnc: string
    readonly keyVersion: string
    readonly expiresAtMs?: number | undefined
    readonly status: ProviderAccountStatus
    readonly statusDetail?: string | undefined
    readonly clearStatusDetail?: boolean | undefined
    readonly resetAtMs?: number | undefined
    readonly clearResetAt?: boolean | undefined
    readonly availableModels?: ReadonlyArray<ProviderModelInfo> | undefined
    readonly identitySummary?: string | undefined
    readonly nowMs: number
  }) => Effect.Effect<RefreshMutationOutcome, ProviderAccountError>
  readonly releaseRefreshLock: (input: {
    readonly accountId: string
    readonly providerAccountId: string
    readonly expectedLockUntilMs?: number | undefined
    readonly status?: ProviderAccountStatus | undefined
    readonly statusDetail?: string | undefined
    readonly clearStatusDetail?: boolean | undefined
    readonly resetAtMs?: number | undefined
    readonly clearResetAt?: boolean | undefined
    readonly nowMs: number
  }) => Effect.Effect<RefreshMutationOutcome, ProviderAccountError>
  readonly updateAccountMetadata: (input: {
    readonly accountId: string
    readonly providerAccountId: string
    readonly status?: ProviderAccountStatus | undefined
    readonly statusDetail?: string | undefined
    readonly clearStatusDetail?: boolean | undefined
    readonly resetAtMs?: number | undefined
    readonly clearResetAt?: boolean | undefined
    readonly availableModels?: ReadonlyArray<ProviderModelInfo> | undefined
    readonly label?: string | undefined
    readonly identitySummary?: string | undefined
    readonly nowMs: number
  }) => Effect.Effect<ProviderAccountPublic | null, ProviderAccountError>
  readonly deleteAccount: (
    accountId: string,
    providerAccountId: string
  ) => Effect.Effect<DeleteAccountOutcome, ProviderAccountError>
  readonly savePendingOAuth: (input: {
    readonly accountId: string
    readonly flowId: string
    readonly secretEnc: string
    readonly keyVersion: string
    readonly expiresAtMs: number
    readonly nowMs: number
  }) => Effect.Effect<void, ProviderAccountError>
  readonly getPendingOAuth: (input: {
    readonly accountId?: string | undefined
    readonly flowId: string
    readonly nowMs: number
  }) => Effect.Effect<StoredSecretRow | null, ProviderAccountError>
  readonly consumePendingOAuth: (input: {
    readonly accountId?: string | undefined
    readonly flowId: string
    readonly nowMs: number
  }) => Effect.Effect<StoredSecretRow | null, ProviderAccountError>
}

const normalizeConvexAccountDoc = (doc: Record<string, unknown>): ProviderAccountPublic => ({
  providerAccountId: String(doc["providerAccountId"] ?? ""),
  accountId: String(doc["accountId"] ?? ""),
  ...(typeof doc["teamId"] === "string" && doc["teamId"].length > 0
    ? { teamId: doc["teamId"] }
    : {}),
  provider: doc["provider"] as ProviderKind,
  label: String(doc["label"] ?? ""),
  authKind: doc["authKind"] as ProviderAuthKind,
  ...(typeof doc["backend"] === "string" ? { backend: doc["backend"] as ProviderBackend } : {}),
  executionScope: doc["executionScope"] as ProviderAccountPublic["executionScope"],
  ...(typeof doc["desktopHostId"] === "string" && doc["desktopHostId"].length > 0
    ? { desktopHostId: doc["desktopHostId"] }
    : {}),
  identitySummary: String(doc["identitySummary"] ?? ""),
  availableModels: Array.isArray(doc["availableModels"])
    ? (doc["availableModels"] as Array<ProviderModelInfo>)
    : [],
  status: doc["status"] as ProviderAccountStatus,
  ...(typeof doc["statusDetail"] === "string" && doc["statusDetail"].length > 0
    ? { statusDetail: doc["statusDetail"] }
    : {}),
  ...(typeof doc["resetAtMs"] === "number" ? { resetAtMs: doc["resetAtMs"] } : {}),
  updatedMs: typeof doc["updatedMs"] === "number" ? doc["updatedMs"] : 0
})

const normalizeConvexSecretDoc = (doc: Record<string, unknown>): StoredSecretRow => ({
  providerAccountId: String(doc["providerAccountId"] ?? ""),
  accountId: String(doc["accountId"] ?? ""),
  secretEnc: String(doc["secretEnc"] ?? ""),
  keyVersion: String(doc["keyVersion"] ?? ""),
  ...(typeof doc["expiresAtMs"] === "number" ? { expiresAtMs: doc["expiresAtMs"] } : {}),
  ...(typeof doc["refreshLockUntilMs"] === "number"
    ? { refreshLockUntilMs: doc["refreshLockUntilMs"] }
    : {}),
  updatedMs: typeof doc["updatedMs"] === "number" ? doc["updatedMs"] : 0
})

const makeConvexBackend = (client: LegacyRpcClientLike): ProviderVaultBackend => ({
  mode: "convex",

  listAccounts: (accountId, teamId) =>
    client
      .query<Array<Record<string, unknown>>>("providerAccounts:listInternal", {
        accountId,
        ...(teamId ? { teamId } : {})
      })
      .pipe(
        Effect.map((rows) => rows.map(normalizeConvexAccountDoc)),
        Effect.mapError(mapConvexError)
      ),

  getAccount: (accountId, providerAccountId) =>
    client
      .query<Record<string, unknown> | null>("providerAccounts:getAccountInternal", {
        accountId,
        providerAccountId
      })
      .pipe(
        Effect.map((row) => (row ? normalizeConvexAccountDoc(row) : null)),
        Effect.mapError(mapConvexError)
      ),

  upsertAccountWithSecret: (input) =>
    client
      .mutation<Record<string, unknown>>(
        "providerAccounts:upsertAccountWithSecretInternal",
        {
          accountId: input.accountId,
          providerAccountId: input.providerAccountId,
          ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
          provider: input.provider,
          label: input.label,
          authKind: input.authKind,
          ...(input.backend !== undefined ? { backend: input.backend } : {}),
          executionScope: input.executionScope,
          ...(input.desktopHostId !== undefined ? { desktopHostId: input.desktopHostId } : {}),
          identitySummary: input.identitySummary,
          availableModels: [...input.availableModels],
          status: input.status,
          ...(input.statusDetail !== undefined ? { statusDetail: input.statusDetail } : {}),
          ...(input.resetAtMs !== undefined ? { resetAtMs: input.resetAtMs } : {}),
          secretEnc: input.secretEnc,
          keyVersion: input.keyVersion,
          ...(input.expiresAtMs !== undefined ? { expiresAtMs: input.expiresAtMs } : {}),
          nowMs: input.nowMs
        }
      )
      .pipe(Effect.map(normalizeConvexAccountDoc), Effect.mapError(mapConvexError)),

  upsertLocalDiscovered: (input) =>
    client
      .mutation<Array<Record<string, unknown>>>(
        "providerAccounts:upsertLocalDiscoveredInternal",
        {
          accountId: input.accountId,
          desktopHostId: input.desktopHostId,
          ...(input.hostLabel !== undefined ? { hostLabel: input.hostLabel } : {}),
          accounts: input.accounts.map((a) => ({
            providerAccountId: a.providerAccountId,
            provider: a.provider,
            label: a.label,
            identitySummary: a.identitySummary,
            availableModels: a.availableModels
              ? [...a.availableModels]
              : [...defaultModelsForProvider(a.provider)],
            ...(a.status !== undefined ? { status: a.status } : {}),
            ...(a.statusDetail !== undefined ? { statusDetail: a.statusDetail } : {})
          })),
          nowMs: input.nowMs
        }
      )
      .pipe(
        Effect.map((rows) => rows.map(normalizeConvexAccountDoc)),
        Effect.mapError(mapConvexError)
      ),

  getSecret: (accountId, providerAccountId) =>
    client
      .query<{
        readonly account: Record<string, unknown>
        readonly secret: Record<string, unknown>
      } | null>("providerAccounts:getSecretInternal", {
        accountId,
        providerAccountId
      })
      .pipe(
        Effect.map((res) =>
          res
            ? {
                account: normalizeConvexAccountDoc(res.account),
                secret: normalizeConvexSecretDoc(res.secret)
              }
            : null
        ),
        Effect.mapError(mapConvexError)
      ),

  acquireRefreshLock: (input) =>
    client
      .mutation<{
        readonly status: "acquired" | "locked" | "not_found"
        readonly lockUntilMs?: number
        readonly secret?: Record<string, unknown>
        readonly account?: Record<string, unknown>
      }>("providerAccounts:acquireRefreshLockInternal", {
        accountId: input.accountId,
        providerAccountId: input.providerAccountId,
        lockTtlMs: input.lockTtlMs,
        nowMs: input.nowMs
      })
      .pipe(
        Effect.map((res): AcquireLockOutcome => {
          if (res.status === "acquired" && res.secret && res.account) {
            return {
              status: "acquired",
              lockUntilMs: res.lockUntilMs ?? input.nowMs + input.lockTtlMs,
              secret: normalizeConvexSecretDoc(res.secret),
              account: normalizeConvexAccountDoc(res.account)
            }
          }
          if (res.status === "locked") {
            return {
              status: "locked",
              lockUntilMs: res.lockUntilMs ?? input.nowMs + input.lockTtlMs
            }
          }
          return { status: "not_found" }
        }),
        Effect.mapError(mapConvexError)
      ),

  completeRefresh: (input) =>
    client
      .mutation<{
        readonly applied: boolean
        readonly account?: Record<string, unknown> | null
      }>("providerAccounts:completeRefreshInternal", {
        accountId: input.accountId,
        providerAccountId: input.providerAccountId,
        ...(input.expectedLockUntilMs !== undefined
          ? { expectedLockUntilMs: input.expectedLockUntilMs }
          : {}),
        secretEnc: input.secretEnc,
        keyVersion: input.keyVersion,
        ...(input.expiresAtMs !== undefined ? { expiresAtMs: input.expiresAtMs } : {}),
        status: input.status,
        ...(input.statusDetail !== undefined ? { statusDetail: input.statusDetail } : {}),
        ...(input.clearStatusDetail !== undefined ? { clearStatusDetail: input.clearStatusDetail } : {}),
        ...(input.resetAtMs !== undefined ? { resetAtMs: input.resetAtMs } : {}),
        ...(input.clearResetAt !== undefined ? { clearResetAt: input.clearResetAt } : {}),
        ...(input.availableModels !== undefined ? { availableModels: [...input.availableModels] } : {}),
        ...(input.identitySummary !== undefined ? { identitySummary: input.identitySummary } : {}),
        nowMs: input.nowMs
      })
      .pipe(
        Effect.map((res): RefreshMutationOutcome => ({
          applied: Boolean(res?.applied),
          account: res?.account ? normalizeConvexAccountDoc(res.account) : null
        })),
        Effect.mapError(mapConvexError)
      ),

  releaseRefreshLock: (input) =>
    client
      .mutation<{
        readonly applied: boolean
        readonly account?: Record<string, unknown> | null
      }>("providerAccounts:releaseRefreshLockInternal", {
        accountId: input.accountId,
        providerAccountId: input.providerAccountId,
        ...(input.expectedLockUntilMs !== undefined
          ? { expectedLockUntilMs: input.expectedLockUntilMs }
          : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.statusDetail !== undefined ? { statusDetail: input.statusDetail } : {}),
        ...(input.clearStatusDetail !== undefined ? { clearStatusDetail: input.clearStatusDetail } : {}),
        ...(input.resetAtMs !== undefined ? { resetAtMs: input.resetAtMs } : {}),
        ...(input.clearResetAt !== undefined ? { clearResetAt: input.clearResetAt } : {}),
        nowMs: input.nowMs
      })
      .pipe(
        Effect.map((res): RefreshMutationOutcome => ({
          applied: Boolean(res?.applied),
          account: res?.account ? normalizeConvexAccountDoc(res.account) : null
        })),
        Effect.mapError(mapConvexError)
      ),

  updateAccountMetadata: (input) =>
    client
      .mutation<Record<string, unknown> | null>("providerAccounts:updateAccountMetadataInternal", {
        accountId: input.accountId,
        providerAccountId: input.providerAccountId,
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.statusDetail !== undefined ? { statusDetail: input.statusDetail } : {}),
        ...(input.clearStatusDetail !== undefined ? { clearStatusDetail: input.clearStatusDetail } : {}),
        ...(input.resetAtMs !== undefined ? { resetAtMs: input.resetAtMs } : {}),
        ...(input.clearResetAt !== undefined ? { clearResetAt: input.clearResetAt } : {}),
        ...(input.availableModels !== undefined ? { availableModels: [...input.availableModels] } : {}),
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(input.identitySummary !== undefined ? { identitySummary: input.identitySummary } : {}),
        nowMs: input.nowMs
      })
      .pipe(
        Effect.map((row) => (row ? normalizeConvexAccountDoc(row) : null)),
        Effect.mapError(mapConvexError)
      ),

  deleteAccount: (accountId, providerAccountId) =>
    client
      .mutation<{
        readonly deleted: boolean
        readonly deletedSecret?: DeletedProviderSecretSummary
      }>("providerAccounts:deleteAccountInternal", {
        accountId,
        providerAccountId
      })
      .pipe(
        Effect.map((res): DeleteAccountOutcome => ({
          deleted: Boolean(res.deleted),
          ...(res.deletedSecret ? { deletedSecret: res.deletedSecret } : {})
        })),
        Effect.mapError(mapConvexError)
      ),

  savePendingOAuth: (input) =>
    client
      .mutation("providerAccounts:savePendingOAuthInternal", {
        accountId: input.accountId,
        flowId: input.flowId,
        secretEnc: input.secretEnc,
        keyVersion: input.keyVersion,
        expiresAtMs: input.expiresAtMs,
        nowMs: input.nowMs
      })
      .pipe(Effect.asVoid, Effect.mapError(mapConvexError)),

  getPendingOAuth: (input) =>
    client
      .query<Record<string, unknown> | null>("providerAccounts:getPendingOAuthInternal", {
        ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
        flowId: input.flowId,
        nowMs: input.nowMs
      })
      .pipe(
        Effect.map((row) => (row ? normalizeConvexSecretDoc(row) : null)),
        Effect.mapError(mapConvexError)
      ),

  consumePendingOAuth: (input) =>
    client
      .mutation<Record<string, unknown> | null>("providerAccounts:consumePendingOAuthInternal", {
        ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
        flowId: input.flowId,
        nowMs: input.nowMs
      })
      .pipe(
        Effect.map((row) => (row ? normalizeConvexSecretDoc(row) : null)),
        Effect.mapError(mapConvexError)
      )
})

const makeEffuseBackend = (
  effuseDeps: EffuseDomainDeps & { readonly modeOverride?: "effuse" | "memory" | undefined }
): ProviderVaultBackend => {
  const repo = makeProviderAccountsRepo(effuseDeps)

  const toPublic = (
    rec: ProviderAccountPublic & { readonly createdMs?: number | undefined }
  ): ProviderAccountPublic => {
    const { createdMs: _createdMs, ...pub } = rec
    return pub
  }

  return {
    mode: effuseDeps.modeOverride ?? "effuse",

    listAccounts: (accountId, teamId) =>
      repo.listAccounts(accountId, teamId).pipe(
        Effect.map((rows) => rows.map(toPublic)),
        Effect.mapError(mapRepoError)
      ),

    getAccount: (accountId, providerAccountId) =>
      repo.getAccount(accountId, providerAccountId).pipe(
        Effect.map((row) => (row ? toPublic(row) : null)),
        Effect.mapError(mapRepoError)
      ),

    upsertAccountWithSecret: (input) =>
      repo.upsertAccountWithSecret(input).pipe(
        Effect.map(toPublic),
        Effect.mapError(mapRepoError)
      ),

    upsertLocalDiscovered: (input) =>
      repo.upsertLocalDiscovered(input).pipe(
        Effect.map((rows) => rows.map(toPublic)),
        Effect.mapError(mapRepoError)
      ),

    getSecret: (accountId, providerAccountId) =>
      repo.getSecret(accountId, providerAccountId).pipe(
        Effect.map((res) =>
          res
            ? {
                account: toPublic(res.account),
                secret: {
                  providerAccountId,
                  accountId: res.secret.accountId,
                  secretEnc: res.secret.secretEnc,
                  keyVersion: res.secret.keyVersion,
                  ...(res.secret.expiresAtMs !== undefined
                    ? { expiresAtMs: res.secret.expiresAtMs }
                    : {}),
                  ...(res.secret.refreshLockUntilMs !== undefined
                    ? { refreshLockUntilMs: res.secret.refreshLockUntilMs }
                    : {}),
                  updatedMs: res.secret.updatedMs
                }
              }
            : null
        ),
        Effect.mapError(mapRepoError)
      ),

    acquireRefreshLock: (input) =>
      repo.acquireRefreshLock(input).pipe(
        Effect.map((res): AcquireLockOutcome => {
          if (res.status === "acquired") {
            return {
              status: "acquired",
              lockUntilMs: res.lockUntilMs,
              account: toPublic(res.account),
              secret: {
                providerAccountId: input.providerAccountId,
                accountId: res.secret.accountId,
                secretEnc: res.secret.secretEnc,
                keyVersion: res.secret.keyVersion,
                ...(res.secret.expiresAtMs !== undefined
                  ? { expiresAtMs: res.secret.expiresAtMs }
                  : {}),
                ...(res.secret.refreshLockUntilMs !== undefined
                  ? { refreshLockUntilMs: res.secret.refreshLockUntilMs }
                  : {}),
                updatedMs: res.secret.updatedMs
              }
            }
          }
          if (res.status === "locked") {
            return { status: "locked", lockUntilMs: res.lockUntilMs }
          }
          return { status: "not_found" }
        }),
        Effect.mapError(mapRepoError)
      ),

    completeRefresh: (input) =>
      repo.completeRefresh(input).pipe(
        Effect.map((res): RefreshMutationOutcome => ({
          applied: res.applied,
          account: res.account ? toPublic(res.account) : null
        })),
        Effect.mapError(mapRepoError)
      ),

    releaseRefreshLock: (input) =>
      repo.releaseRefreshLock(input).pipe(
        Effect.map((res): RefreshMutationOutcome => ({
          applied: res.applied,
          account: res.account ? toPublic(res.account) : null
        })),
        Effect.mapError(mapRepoError)
      ),

    updateAccountMetadata: (input) =>
      repo.updateAccountMetadata(input).pipe(
        Effect.map((row) => (row ? toPublic(row) : null)),
        Effect.mapError(mapRepoError)
      ),

    deleteAccount: (accountId, providerAccountId) =>
      repo.deleteAccount(accountId, providerAccountId).pipe(
        Effect.map((res): DeleteAccountOutcome => ({
          deleted: res.deleted,
          ...(res.secret
            ? {
                deletedSecret: {
                  accountId: res.secret.accountId,
                  providerAccountId,
                  secretEnc: res.secret.secretEnc,
                  keyVersion: res.secret.keyVersion
                }
              }
            : {})
        })),
        Effect.mapError(mapRepoError)
      ),

    savePendingOAuth: (input) =>
      repo.savePendingOAuth(input).pipe(Effect.mapError(mapRepoError)),

    getPendingOAuth: (input) =>
      repo.getPendingOAuth(input).pipe(Effect.mapError(mapRepoError)),

    consumePendingOAuth: (input) =>
      repo.consumePendingOAuth(input).pipe(Effect.mapError(mapRepoError))
  }
}

// ---- Core Service Factory ----

const buildService = (
  backend: ProviderVaultBackend,
  config: ProviderAccountServiceConfig = {}
): ProviderAccountServiceApi => {
  const keyRing = config.keyRing ?? buildProviderVaultKeyRingFromEnv()
  const oauthCfg = resolveProviderOAuthEnvConfig(process.env, config.oauth)
  const fetchFn = config.fetchImpl ?? globalThis.fetch
  const lockTtlMs = config.refreshLockTtlMs ?? DEFAULT_REFRESH_LOCK_TTL_MS
  const waitStepMs = config.refreshWaitStepMs ?? DEFAULT_REFRESH_WAIT_STEP_MS
  const waitMaxAttempts = config.refreshWaitMaxAttempts ?? DEFAULT_REFRESH_WAIT_MAX_ATTEMPTS

  let cachedOpenAiDiscovery: { readonly doc: OidcDiscoveryDoc; readonly fetchedAtMs: number } | null =
    null
  const jwksCache = new Map<
    string,
    { readonly keys: ReadonlyArray<JsonWebKey>; readonly fetchedAtMs: number }
  >()

  const getOpenAiDiscovery = (nowMs: number): Effect.Effect<OidcDiscoveryDoc, ProviderAccountError> =>
    Effect.gen(function*() {
      if (
        cachedOpenAiDiscovery !== null &&
        nowMs - cachedOpenAiDiscovery.fetchedAtMs < DISCOVERY_CACHE_TTL_MS
      ) {
        return cachedOpenAiDiscovery.doc
      }

      const raw = yield* Effect.tryPromise({
        try: async () => {
          const res = await fetchWithTimeout(fetchFn, oauthCfg.openAiDiscoveryUrl, {
            method: "GET",
            headers: { accept: "application/json" }
          })
          if (!res.ok) {
            throw new ProviderAccountError(
              `OpenAI OIDC discovery failed (HTTP ${res.status}).`,
              502,
              "upstream_error"
            )
          }
          return (await res.json()) as Record<string, unknown>
        },
        catch: (err) =>
          err instanceof ProviderAccountError
            ? err
            : new ProviderAccountError(
                `Failed to fetch OpenAI OIDC discovery: ${err instanceof Error ? err.message : String(err)}`,
                502,
                "upstream_error"
              )
      })

      const issuer = typeof raw["issuer"] === "string" ? raw["issuer"].trim() : ""
      const authorizationEndpoint =
        typeof raw["authorization_endpoint"] === "string" ? raw["authorization_endpoint"].trim() : ""
      const tokenEndpoint =
        typeof raw["token_endpoint"] === "string" ? raw["token_endpoint"].trim() : ""
      const revocationEndpoint =
        typeof raw["revocation_endpoint"] === "string" && raw["revocation_endpoint"].trim().length > 0
          ? raw["revocation_endpoint"].trim()
          : undefined
      const jwksUri =
        typeof raw["jwks_uri"] === "string" && raw["jwks_uri"].trim().length > 0
          ? raw["jwks_uri"].trim()
          : undefined

      if (!issuer || !authorizationEndpoint || !tokenEndpoint || !jwksUri) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "OpenAI OIDC discovery document is missing required endpoints (including jwks_uri).",
            502,
            "upstream_error"
          )
        )
      }

      // Enforce strict issuer and endpoint origin binding when using default OpenAI discovery URL.
      if (oauthCfg.openAiDiscoveryUrl === DEFAULT_OPENAI_DISCOVERY_URL) {
        if (issuer !== DEFAULT_OPENAI_ISSUER) {
          return yield* Effect.fail(
            new ProviderAccountError(
              "OpenAI OIDC discovery returned an unexpected issuer.",
              502,
              "upstream_error"
            )
          )
        }
        const expectedOrigin = new URL(issuer).origin
        for (const ep of [authorizationEndpoint, tokenEndpoint, revocationEndpoint, jwksUri]) {
          if (ep && new URL(ep).origin !== expectedOrigin) {
            return yield* Effect.fail(
              new ProviderAccountError(
                "OpenAI OIDC discovery returned an endpoint outside the issuer origin.",
                502,
                "upstream_error"
              )
            )
          }
        }
      }

      const doc: OidcDiscoveryDoc = {
        issuer,
        authorizationEndpoint,
        tokenEndpoint,
        ...(revocationEndpoint !== undefined ? { revocationEndpoint } : {}),
        jwksUri
      }
      cachedOpenAiDiscovery = { doc, fetchedAtMs: nowMs }
      return doc
    })

  const fetchJwksKeys = (
    jwksUri: string,
    nowMs: number,
    forceRefetch = false
  ): Effect.Effect<ReadonlyArray<JsonWebKey>, ProviderAccountError> =>
    Effect.gen(function*() {
      const cached = jwksCache.get(jwksUri)
      if (!forceRefetch && cached && nowMs - cached.fetchedAtMs < JWKS_CACHE_TTL_MS) {
        return cached.keys
      }
      const keys = yield* Effect.tryPromise({
        try: async () => {
          const res = await fetchWithTimeout(fetchFn, jwksUri, {
            method: "GET",
            headers: { accept: "application/json" }
          })
          if (!res.ok) {
            throw new ProviderAccountError(
              `Failed to fetch OIDC JWKS (HTTP ${res.status}).`,
              502,
              "upstream_error"
            )
          }
          const payload = (await res.json()) as { readonly keys?: unknown }
          if (!Array.isArray(payload.keys)) {
            throw new ProviderAccountError("OIDC JWKS response is malformed.", 502, "upstream_error")
          }
          return payload.keys.filter(
            (k): k is JsonWebKey => typeof k === "object" && k !== null
          )
        },
        catch: (err) =>
          err instanceof ProviderAccountError
            ? err
            : new ProviderAccountError("Failed to fetch OIDC JWKS.", 502, "upstream_error")
      })
      jwksCache.set(jwksUri, { keys, fetchedAtMs: nowMs })
      return keys
    })

  const verifyOpenAiIdToken = (opts: {
    readonly idToken: string
    readonly expectedIssuer: string
    readonly expectedClientId: string
    readonly expectedNonce: string
    readonly jwksUri?: string | undefined
    readonly nowMs: number
  }): Effect.Effect<Record<string, unknown>, ProviderAccountError> =>
    Effect.gen(function*() {
      const decoded = decodeJwtParts(opts.idToken)
      if (!decoded) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "OpenAI login returned a malformed id_token.",
            502,
            "oauth_exchange_failed"
          )
        )
      }

      const jwksUri = opts.jwksUri?.trim() ?? ""
      if (jwksUri.length === 0) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "OpenAI OIDC jwks_uri is required to verify id_token signatures.",
            400,
            "oauth_exchange_failed"
          )
        )
      }

      const alg = typeof decoded.header["alg"] === "string" ? decoded.header["alg"] : ""
      if (alg !== "RS256" && alg !== "ES256") {
        return yield* Effect.fail(
          new ProviderAccountError(
            "OpenAI id_token uses an unsupported signing algorithm.",
            400,
            "oauth_exchange_failed"
          )
        )
      }

      const kid = typeof decoded.header["kid"] === "string" ? decoded.header["kid"] : undefined
      let keys = yield* fetchJwksKeys(jwksUri, opts.nowMs, false)
      let candidates = kid ? keys.filter((k) => k["kid"] === kid) : keys
      if (candidates.length === 0) {
        keys = yield* fetchJwksKeys(jwksUri, opts.nowMs, true)
        candidates = kid ? keys.filter((k) => k["kid"] === kid) : keys
      }
      const verified = candidates.some((jwk) => verifyJwtSignatureWithJwk(decoded, jwk))
      if (!verified) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "OpenAI id_token signature verification failed.",
            400,
            "oauth_exchange_failed"
          )
        )
      }

      const payload = decoded.payload
      const iss = typeof payload["iss"] === "string" ? payload["iss"] : ""
      if (iss !== opts.expectedIssuer) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "OpenAI id_token issuer mismatch.",
            400,
            "oauth_exchange_failed"
          )
        )
      }

      const aud = payload["aud"]
      const audValid =
        aud === opts.expectedClientId ||
        (Array.isArray(aud) && aud.includes(opts.expectedClientId))
      if (!audValid) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "OpenAI id_token audience mismatch.",
            400,
            "oauth_exchange_failed"
          )
        )
      }

      const exp = typeof payload["exp"] === "number" ? payload["exp"] : 0
      const nowSec = Math.floor(opts.nowMs / 1000)
      if (exp <= nowSec - 60) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "OpenAI id_token is expired.",
            400,
            "oauth_exchange_failed"
          )
        )
      }

      const nonce = typeof payload["nonce"] === "string" ? payload["nonce"] : ""
      if (nonce !== opts.expectedNonce) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "OpenAI id_token nonce mismatch.",
            400,
            "oauth_exchange_failed"
          )
        )
      }

      return payload
    })

  const extractOpenAiIdentity = (claims: Record<string, unknown>): string => {
    const email = typeof claims["email"] === "string" ? claims["email"].trim() : ""
    const sub = typeof claims["sub"] === "string" ? claims["sub"].trim() : ""
    const authClaim =
      claims["https://api.openai.com/auth"] &&
      typeof claims["https://api.openai.com/auth"] === "object" &&
      !Array.isArray(claims["https://api.openai.com/auth"])
        ? (claims["https://api.openai.com/auth"] as Record<string, unknown>)
        : null
    const rawPlan =
      typeof authClaim?.["chatgpt_plan_type"] === "string"
        ? authClaim["chatgpt_plan_type"].trim().toLowerCase()
        : typeof claims["chatgpt_plan_type"] === "string"
          ? claims["chatgpt_plan_type"].trim().toLowerCase()
          : ""
    const planLabel = rawPlan ? (PLAN_LABELS[rawPlan] ?? rawPlan) : ""
    const base = email || sub || "ChatGPT / OpenAI Account"
    return planLabel ? `${base} (${planLabel})` : base
  }

  const fetchOpenAiModelsBestEffort = (
    accessToken: string,
    baseUrl?: string | undefined
  ): Effect.Effect<ReadonlyArray<ProviderModelInfo>> =>
    Effect.tryPromise({
      try: async () => {
        let modelsUrl = oauthCfg.openAiModelsUrl
        if (baseUrl !== undefined && baseUrl.trim().length > 0) {
          const checked = validateProviderBaseUrl(baseUrl)
          if (!checked.ok) {
            return [...defaultModelsForProvider("openai")]
          }
          modelsUrl = `${checked.url}/models`
        }
        const res = await fetchWithTimeout(
          fetchFn,
          modelsUrl,
          {
            method: "GET",
            redirect: "error",
            headers: {
              authorization: `Bearer ${accessToken}`,
              accept: "application/json"
            }
          },
          8_000
        )
        if (!res.ok) return [...defaultModelsForProvider("openai")]
        const json = (await res.json()) as {
          readonly data?: ReadonlyArray<Record<string, unknown>>
          readonly models?: ReadonlyArray<Record<string, unknown>>
        }
        const rawList = Array.isArray(json.models)
          ? json.models.filter((m) => m["visibility"] === undefined || m["visibility"] === "list")
          : Array.isArray(json.data)
            ? json.data
            : []
        const mapped: Array<ProviderModelInfo> = []
        const seen = new Set<string>()
        for (const item of rawList) {
          const id =
            typeof item["slug"] === "string"
              ? item["slug"].trim()
              : typeof item["id"] === "string"
                ? item["id"].trim()
                : ""
          if (!id || seen.has(id)) continue
          seen.add(id)
          const label =
            typeof item["display_name"] === "string" && item["display_name"].trim().length > 0
              ? item["display_name"].trim()
              : id
          const ctx =
            typeof item["context_window"] === "number" && item["context_window"] > 0
              ? item["context_window"]
              : 272_000
          mapped.push({
            id,
            label,
            supportsEffort: true,
            supportsPlan: true,
            supportsVision: true,
            contextWindow: ctx
          })
          if (mapped.length >= 24) break
        }
        const clean = sanitizeProviderModels(mapped, 24)
        return clean.length > 0 ? clean : [...defaultModelsForProvider("openai")]
      },
      catch: () => [...defaultModelsForProvider("openai")]
    }).pipe(Effect.catch(() => Effect.succeed([...defaultModelsForProvider("openai")])))

  const fetchGoogleUserinfoBestEffort = (
    accessToken: string,
    idToken?: string | undefined
  ): Effect.Effect<string> =>
    Effect.tryPromise({
      try: async () => {
        if (idToken) {
          const decoded = decodeJwtParts(idToken)
          const email = typeof decoded?.payload["email"] === "string" ? decoded.payload["email"].trim() : ""
          if (email) return email
        }
        const res = await fetchWithTimeout(
          fetchFn,
          oauthCfg.googleUserinfoUrl,
          {
            method: "GET",
            headers: {
              authorization: `Bearer ${accessToken}`,
              accept: "application/json"
            }
          },
          8_000
        )
        if (!res.ok) return "Google Account"
        const json = (await res.json()) as Record<string, unknown>
        const email = typeof json["email"] === "string" ? json["email"].trim() : ""
        const name = typeof json["name"] === "string" ? json["name"].trim() : ""
        return email || name || "Google Account"
      },
      catch: () => "Google Account"
    }).pipe(Effect.catch(() => Effect.succeed("Google Account")))

  const revokeRefreshTokenBestEffort = (secret: StoredProviderSecret): Effect.Effect<void> => {
    if (secret.kind !== "oauth_subscription" || !secret.refreshToken || !secret.revocationEndpoint) {
      return Effect.void
    }
    const endpoint = secret.revocationEndpoint
    const refreshToken = secret.refreshToken
    const clientId = secret.clientId
    return Effect.tryPromise({
      try: async () => {
        const body = new URLSearchParams({
          token: refreshToken,
          token_type_hint: "refresh_token",
          ...(clientId ? { client_id: clientId } : {})
        })
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const res = await fetchWithTimeout(
            fetchFn,
            endpoint,
            {
              method: "POST",
              headers: { "content-type": "application/x-www-form-urlencoded" },
              body: body.toString()
            },
            10_000
          )
          if (res.status < 500) break
        }
      },
      catch: () => undefined
    }).pipe(Effect.asVoid, Effect.catch(() => Effect.void))
  }

  // ---- Single-flight OAuth Token Refresh with Convex CAS Lock ----

  const performOAuthRefreshWithLock = (opts: {
    readonly accountId: string
    readonly providerAccountId: string
    readonly force?: boolean | undefined
    readonly retryDepth?: number | undefined
  }): Effect.Effect<
    {
      readonly account: ProviderAccountPublic
      readonly secret: Extract<StoredProviderSecret, { readonly kind: "oauth_subscription" }>
      readonly expiresAtMs?: number | undefined
    },
    ProviderAccountError
  > =>
    Effect.gen(function*() {
      const nowMs = yield* Clock.currentTimeMillis
      const waitStartMs = nowMs
      const acquired = yield* backend.acquireRefreshLock({
        accountId: opts.accountId,
        providerAccountId: opts.providerAccountId,
        lockTtlMs,
        nowMs
      })

      if (acquired.status === "not_found") {
        return yield* Effect.fail(
          new ProviderAccountError("Provider account not found.", 404, "not_found")
        )
      }

      if (acquired.status === "locked") {
        // Capture pre-wait state so we can distinguish a peer's fresh rotation from a transient failure.
        const beforeWait = yield* backend
          .getSecret(opts.accountId, opts.providerAccountId)
          .pipe(Effect.catch(() => Effect.succeed(null)))

        // Peer instance holds refreshLockUntilMs: wait using TestClock-compatible Effect.sleep
        // and adopt the freshly rotated token once the peer finishes!
        for (let attempt = 0; attempt < waitMaxAttempts; attempt += 1) {
          yield* Effect.sleep(`${waitStepMs} millis`)
          const currentNow = yield* Clock.currentTimeMillis
          const latest = yield* backend.getSecret(opts.accountId, opts.providerAccountId)
          if (!latest) {
            return yield* Effect.fail(
              new ProviderAccountError("Provider account not found.", 404, "not_found")
            )
          }
          const lockCleared =
            latest.secret.refreshLockUntilMs === undefined ||
            latest.secret.refreshLockUntilMs <= currentNow
          const isFresh =
            latest.secret.expiresAtMs === undefined ||
            latest.secret.expiresAtMs > currentNow + TOKEN_REFRESH_LEAD_MS

          if (lockCleared) {
            if (latest.account.status === "needs_reauth") {
              return yield* Effect.fail(
                new ProviderAccountError(
                  latest.account.statusDetail || "Provider account needs reconnection.",
                  401,
                  "needs_reauth"
                )
              )
            }
            if (latest.account.status === "rate_limited") {
              return yield* Effect.fail(
                new ProviderAccountError(
                  latest.account.statusDetail || "Provider token endpoint is rate limited.",
                  429,
                  "rate_limited",
                  latest.account.resetAtMs
                )
              )
            }
            const peerRotatedDuringWait =
              latest.secret.updatedMs >= waitStartMs &&
              (beforeWait === null ||
                beforeWait.secret.refreshLockUntilMs === undefined ||
                latest.secret.secretEnc !== beforeWait.secret.secretEnc ||
                latest.secret.updatedMs > beforeWait.secret.updatedMs)

            if (isFresh && (!opts.force || peerRotatedDuringWait)) {
              const decrypted = yield* Effect.try({
                try: () =>
                  decryptProviderSecret<StoredProviderSecret>(
                    keyRing,
                    {
                      accountId: latest.secret.accountId,
                      providerAccountId: opts.providerAccountId
                    },
                    latest.secret.secretEnc
                  ),
                catch: mapCryptoError
              })
              if (decrypted.kind === "oauth_subscription") {
                return {
                  account: latest.account,
                  secret: decrypted,
                  ...(latest.secret.expiresAtMs !== undefined
                    ? { expiresAtMs: latest.secret.expiresAtMs }
                    : {})
                }
              }
            }
            // Lock cleared without fresh token (peer transient error) -> retry acquiring strictly once
            const retryDepth = opts.retryDepth ?? 0
            if (retryDepth < 1) {
              return yield* performOAuthRefreshWithLock({
                ...opts,
                retryDepth: retryDepth + 1
              })
            }
            return yield* Effect.fail(
              new ProviderAccountError(
                "Concurrent OAuth token refresh failed; please try again.",
                503,
                "upstream_error"
              )
            )
          }
        }
        return yield* Effect.fail(
          new ProviderAccountError(
            "Timed out waiting for concurrent token refresh to complete.",
            503,
            "upstream_error"
          )
        )
      }

      // Lock acquired: fence all writes/releases with exact lockUntilMs and guarantee at-most-once release.
      const expectedLockUntilMs = acquired.lockUntilMs
      let lockFinalized = false

      const releaseOnFailure = (
        statusPatch?: {
          readonly status?: ProviderAccountStatus | undefined
          readonly statusDetail?: string | undefined
          readonly resetAtMs?: number | undefined
        }
      ) => {
        if (lockFinalized) return Effect.void
        lockFinalized = true
        return Clock.currentTimeMillis.pipe(
          Effect.flatMap((t) =>
            backend.releaseRefreshLock({
              accountId: opts.accountId,
              providerAccountId: opts.providerAccountId,
              expectedLockUntilMs,
              ...(statusPatch?.status !== undefined ? { status: statusPatch.status } : {}),
              ...(statusPatch?.statusDetail !== undefined
                ? { statusDetail: statusPatch.statusDetail }
                : {}),
              ...(statusPatch?.resetAtMs !== undefined ? { resetAtMs: statusPatch.resetAtMs } : {}),
              nowMs: t
            })
          ),
          Effect.ignore
        )
      }

      return yield* Effect.gen(function*() {
        const decrypted = yield* Effect.try({
          try: () =>
            decryptProviderSecret<StoredProviderSecret>(
              keyRing,
              {
                accountId: acquired.secret.accountId,
                providerAccountId: opts.providerAccountId
              },
              acquired.secret.secretEnc
            ),
          catch: mapCryptoError
        })

        if (decrypted.kind !== "oauth_subscription") {
          yield* releaseOnFailure()
          return yield* Effect.fail(
            new ProviderAccountError(
              "Account does not use OAuth token refresh.",
              400,
              "invalid_input"
            )
          )
        }

        const checkNow = yield* Clock.currentTimeMillis
        const stillFresh =
          !opts.force &&
          acquired.secret.expiresAtMs !== undefined &&
          acquired.secret.expiresAtMs > checkNow + TOKEN_REFRESH_LEAD_MS
        const beforeEarliestRefresh =
          !opts.force &&
          decrypted.earliestRefreshAtMs !== undefined &&
          decrypted.earliestRefreshAtMs > checkNow &&
          (acquired.secret.expiresAtMs === undefined || acquired.secret.expiresAtMs > checkNow)

        if (stillFresh || beforeEarliestRefresh) {
          yield* releaseOnFailure()
          return {
            account: acquired.account,
            secret: decrypted,
            ...(acquired.secret.expiresAtMs !== undefined
              ? { expiresAtMs: acquired.secret.expiresAtMs }
              : {})
          }
        }

        if (!decrypted.refreshToken) {
          const msg = "No refresh token stored; please reconnect this account."
          yield* releaseOnFailure({ status: "needs_reauth", statusDetail: msg })
          return yield* Effect.fail(new ProviderAccountError(msg, 401, "needs_reauth"))
        }

        const form = new URLSearchParams({
          grant_type: "refresh_token",
          client_id: decrypted.clientId,
          refresh_token: decrypted.refreshToken
        })
        if (decrypted.clientSecret) {
          form.set("client_secret", decrypted.clientSecret)
        }
        if (decrypted.resource) {
          form.set("resource", decrypted.resource)
        }

        const tokenRes = yield* Effect.tryPromise({
          try: async () => {
            const res = await fetchWithTimeout(fetchFn, decrypted.tokenEndpoint, {
              method: "POST",
              headers: {
                "content-type": "application/x-www-form-urlencoded",
                accept: "application/json"
              },
              body: form.toString()
            })
            const text = await res.text()
            return { res, body: safeJsonParse(text) }
          },
          catch: (err) =>
            new ProviderAccountError(
              `OAuth token refresh transport error: ${err instanceof Error ? err.message : String(err)}`,
              502,
              "upstream_error"
            )
        })

        const finishNow = yield* Clock.currentTimeMillis
        if (!tokenRes.res.ok) {
          const errCode =
            typeof tokenRes.body?.["error"] === "string"
              ? tokenRes.body["error"].trim().toLowerCase()
              : ""
          const errDesc =
            typeof tokenRes.body?.["error_description"] === "string"
              ? tokenRes.body["error_description"].trim()
              : ""

          if (tokenRes.res.status === 429) {
            const resetAtMs = parseRetryAfterMs(tokenRes.res, tokenRes.body, finishNow)
            const msg = errDesc || "Provider token refresh is temporarily rate limited."
            yield* releaseOnFailure({
              status: "rate_limited",
              statusDetail: msg,
              ...(resetAtMs !== undefined ? { resetAtMs } : {})
            })
            return yield* Effect.fail(
              new ProviderAccountError(msg, 429, "rate_limited", resetAtMs)
            )
          }

          if (
            PERMANENT_OAUTH_ERROR_CODES.has(errCode) ||
            tokenRes.res.status === 400 ||
            tokenRes.res.status === 401
          ) {
            const msg =
              errDesc ||
              (errCode
                ? `OAuth session expired (${errCode}). Reconnect your account.`
                : "OAuth session expired. Reconnect your account.")
            yield* releaseOnFailure({
              status: "needs_reauth",
              statusDetail: msg
            })
            return yield* Effect.fail(new ProviderAccountError(msg, 401, "needs_reauth"))
          }

          const msg = `OAuth token refresh failed (HTTP ${tokenRes.res.status}).`
          yield* releaseOnFailure()
          return yield* Effect.fail(new ProviderAccountError(msg, 502, "upstream_error"))
        }

        const payload = tokenRes.body ?? {}
        const newAccessToken =
          typeof payload["access_token"] === "string" ? payload["access_token"].trim() : ""
        const rawTokenType =
          typeof payload["token_type"] === "string" ? payload["token_type"].trim() : "Bearer"
        if (!newAccessToken || rawTokenType.toLowerCase() !== "bearer") {
          const msg = "OAuth refresh response did not return a valid Bearer access token."
          yield* releaseOnFailure()
          return yield* Effect.fail(new ProviderAccountError(msg, 502, "upstream_error"))
        }

        const rotatedRefresh =
          typeof payload["refresh_token"] === "string" && payload["refresh_token"].trim().length > 0
            ? payload["refresh_token"].trim()
            : decrypted.refreshToken
        const expiresInSec =
          typeof payload["expires_in"] === "number" && Number.isFinite(payload["expires_in"])
            ? Math.max(30, payload["expires_in"])
            : 3600
        const newExpiresAtMs = finishNow + Math.floor(expiresInSec * 1000)
        const earliestRefreshRaw = payload["earliest_refresh_at"]
        const earliestRefreshAtMs =
          typeof earliestRefreshRaw === "number" && Number.isFinite(earliestRefreshRaw)
            ? earliestRefreshRaw > 10_000_000_000
              ? Math.floor(earliestRefreshRaw)
              : Math.floor(earliestRefreshRaw * 1000)
            : undefined

        const nextSecret: Extract<StoredProviderSecret, { readonly kind: "oauth_subscription" }> = {
          ...decrypted,
          accessToken: newAccessToken,
          refreshToken: rotatedRefresh,
          tokenType: "Bearer",
          ...(typeof payload["id_token"] === "string" && payload["id_token"].length > 0
            ? { idToken: payload["id_token"] }
            : {}),
          ...(earliestRefreshAtMs !== undefined ? { earliestRefreshAtMs } : {})
        }

        const encrypted = yield* Effect.try({
          try: () =>
            encryptProviderSecret(
              keyRing,
              {
                accountId: acquired.secret.accountId,
                providerAccountId: opts.providerAccountId
              },
              nextSecret
            ),
          catch: mapCryptoError
        })

        // Persist rotated refresh token atomically, fenced by expectedLockUntilMs, & uninterruptibly!
        const completion = yield* Effect.uninterruptible(
          backend.completeRefresh({
            accountId: opts.accountId,
            providerAccountId: opts.providerAccountId,
            expectedLockUntilMs,
            secretEnc: encrypted.secretEnc,
            keyVersion: encrypted.keyVersion,
            expiresAtMs: newExpiresAtMs,
            status: "connected",
            clearStatusDetail: true,
            clearResetAt: true,
            nowMs: finishNow
          })
        )
        lockFinalized = true

        if (!completion.applied) {
          // Lock was superseded while our request hung — adopt the canonical persisted token if available.
          const latest = yield* backend
            .getSecret(opts.accountId, opts.providerAccountId)
            .pipe(Effect.catch(() => Effect.succeed(null)))
          if (latest) {
            const latestDecrypted = yield* Effect.try({
              try: () =>
                decryptProviderSecret<StoredProviderSecret>(
                  keyRing,
                  {
                    accountId: latest.secret.accountId,
                    providerAccountId: opts.providerAccountId
                  },
                  latest.secret.secretEnc
                ),
              catch: mapCryptoError
            }).pipe(Effect.catch(() => Effect.succeed(null)))
            if (latestDecrypted && latestDecrypted.kind === "oauth_subscription") {
              return {
                account: latest.account,
                secret: latestDecrypted,
                ...(latest.secret.expiresAtMs !== undefined
                  ? { expiresAtMs: latest.secret.expiresAtMs }
                  : {})
              }
            }
          }
        }

        return {
          account: completion.account ?? acquired.account,
          secret: nextSecret,
          expiresAtMs: newExpiresAtMs
        }
      }).pipe(
        Effect.onInterrupt(() => releaseOnFailure()),
        Effect.tapError((err) =>
          err.code !== "needs_reauth" && err.code !== "rate_limited"
            ? releaseOnFailure()
            : Effect.void
        )
      )
    })

  // ---- Service Methods ----

  const listAccounts: ProviderAccountServiceApi["listAccounts"] = (accountId, opts) =>
    Effect.gen(function*() {
      const nowMs = yield* Clock.currentTimeMillis
      const stored = yield* backend.listAccounts(accountId, opts?.teamId)
      if (opts?.includeManagedDefault === false) {
        return stored
      }
      const hasManaged = stored.some(
        (a) =>
          a.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID ||
          a.authKind === "managed_credits"
      )
      return hasManaged ? stored : [makeManagedProviderAccount(accountId, nowMs), ...stored]
    })

  const getAccount: ProviderAccountServiceApi["getAccount"] = (accountId, providerAccountId) =>
    Effect.gen(function*() {
      if (providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID) {
        const nowMs = yield* Clock.currentTimeMillis
        return makeManagedProviderAccount(accountId, nowMs)
      }
      return yield* backend.getAccount(accountId, providerAccountId)
    })

  const startOAuth: ProviderAccountServiceApi["startOAuth"] = (accountId, input) =>
    Effect.gen(function*() {
      const nowMs = yield* Clock.currentTimeMillis
      const flowId = `poa_${randomBytes(16).toString("hex")}`
      const state = `${flowId}.${randomBytes(24).toString("base64url")}`
      const nonce = randomBytes(32).toString("base64url")
      const codeVerifier = randomBytes(64).toString("base64url")
      const codeChallenge = sha256Base64Url(codeVerifier)
      const expiresAtMs = nowMs + PENDING_OAUTH_TTL_MS
      const cleanOrigin = input.origin.trim().replace(/\/+$/, "")
      const returnTo = input.returnTo?.trim() || "/settings/accounts"

      if (input.provider === "openai") {
        const discovery = yield* getOpenAiDiscovery(nowMs)
        const hasStaticClient = oauthCfg.openAiClientId.length > 0
        const useDynamic = !hasStaticClient || input.callbackMode === "paste"
        const callbackMode: ProviderOAuthCallbackMode = useDynamic ? "paste" : "redirect"
        const clientId = useDynamic ? "dynamic_agent_client" : oauthCfg.openAiClientId
        const redirectUri = useDynamic
          ? oauthCfg.openAiDynamicLoopbackRedirectUri
          : `${cleanOrigin}/api/provider-accounts/openai/oauth/callback`

        const authUrl = new URL(discovery.authorizationEndpoint)
        authUrl.searchParams.set("client_id", clientId)
        authUrl.searchParams.set("response_type", "code")
        authUrl.searchParams.set("redirect_uri", redirectUri)
        authUrl.searchParams.set("scope", oauthCfg.openAiScopes.join(" "))
        authUrl.searchParams.set("resource", oauthCfg.openAiResource)
        authUrl.searchParams.set("state", state)
        authUrl.searchParams.set("nonce", nonce)
        authUrl.searchParams.set("code_challenge", codeChallenge)
        authUrl.searchParams.set("code_challenge_method", "S256")
        if (useDynamic) {
          authUrl.searchParams.set("agent_name_hint", "OpenAgents")
          authUrl.searchParams.set("ext_agent_host_id", `urn:uuid:${randomUUID()}`)
        }

        const pending: PendingOAuthTransaction = {
          flowId,
          accountId,
          ...(input.teamId ? { teamId: input.teamId.trim() } : {}),
          provider: "openai",
          label: input.label?.trim() || "OpenAI / Codex",
          state,
          nonce,
          codeVerifier,
          redirectUri,
          callbackMode,
          clientId,
          ...(!useDynamic && oauthCfg.openAiClientSecret
            ? { clientSecret: oauthCfg.openAiClientSecret }
            : {}),
          dynamicClient: useDynamic,
          issuer: discovery.issuer,
          tokenEndpoint: discovery.tokenEndpoint,
          ...(discovery.revocationEndpoint
            ? { revocationEndpoint: discovery.revocationEndpoint }
            : {}),
          ...(discovery.jwksUri ? { jwksUri: discovery.jwksUri } : {}),
          resource: oauthCfg.openAiResource,
          scopes: oauthCfg.openAiScopes,
          returnTo,
          createdAtMs: nowMs,
          expiresAtMs
        }

        const encrypted = yield* Effect.try({
          try: () =>
            encryptProviderSecret(
              keyRing,
              { accountId, providerAccountId: `oauth_pending:${flowId}` },
              pending
            ),
          catch: mapCryptoError
        })

        yield* backend.savePendingOAuth({
          accountId,
          flowId,
          secretEnc: encrypted.secretEnc,
          keyVersion: encrypted.keyVersion,
          expiresAtMs,
          nowMs
        })

        return {
          flowId,
          provider: "openai",
          authorizeUrl: authUrl.toString(),
          redirectUri,
          callbackMode,
          state,
          expiresAtMs
        }
      }

      // Google / Gemini OAuth PKCE S256
      if (!oauthCfg.googleClientId) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "Google OAuth is not configured on this server (set GOOGLE_PROVIDER_OAUTH_CLIENT_ID) — use a Gemini API key or Vertex AI instead.",
            503,
            "oauth_not_configured"
          )
        )
      }

      const callbackMode: ProviderOAuthCallbackMode =
        input.callbackMode === "paste" ? "paste" : "redirect"
      const redirectUri =
        oauthCfg.googleRedirectUri ||
        `${cleanOrigin}/api/provider-accounts/google/oauth/callback`

      const authUrl = new URL(oauthCfg.googleAuthUrl)
      authUrl.searchParams.set("client_id", oauthCfg.googleClientId)
      authUrl.searchParams.set("response_type", "code")
      authUrl.searchParams.set("redirect_uri", redirectUri)
      authUrl.searchParams.set("scope", oauthCfg.googleScopes.join(" "))
      authUrl.searchParams.set("state", state)
      authUrl.searchParams.set("nonce", nonce)
      authUrl.searchParams.set("code_challenge", codeChallenge)
      authUrl.searchParams.set("code_challenge_method", "S256")
      authUrl.searchParams.set("access_type", "offline")
      authUrl.searchParams.set("prompt", "consent")

      const pending: PendingOAuthTransaction = {
        flowId,
        accountId,
        ...(input.teamId ? { teamId: input.teamId.trim() } : {}),
        provider: "google",
        label: input.label?.trim() || "Google / Gemini",
        state,
        nonce,
        codeVerifier,
        redirectUri,
        callbackMode,
        clientId: oauthCfg.googleClientId,
        ...(oauthCfg.googleClientSecret ? { clientSecret: oauthCfg.googleClientSecret } : {}),
        dynamicClient: false,
        issuer: "https://accounts.google.com",
        tokenEndpoint: oauthCfg.googleTokenUrl,
        revocationEndpoint: oauthCfg.googleRevokeUrl,
        userinfoEndpoint: oauthCfg.googleUserinfoUrl,
        scopes: oauthCfg.googleScopes,
        returnTo,
        createdAtMs: nowMs,
        expiresAtMs
      }

      const encrypted = yield* Effect.try({
        try: () =>
          encryptProviderSecret(
            keyRing,
            { accountId, providerAccountId: `oauth_pending:${flowId}` },
            pending
          ),
        catch: mapCryptoError
      })

      yield* backend.savePendingOAuth({
        accountId,
        flowId,
        secretEnc: encrypted.secretEnc,
        keyVersion: encrypted.keyVersion,
        expiresAtMs,
        nowMs
      })

      return {
        flowId,
        provider: "google",
        authorizeUrl: authUrl.toString(),
        redirectUri,
        callbackMode,
        state,
        expiresAtMs
      }
    })

  const completeOAuthCallback: ProviderAccountServiceApi["completeOAuthCallback"] = (
    accountId,
    input
  ) =>
    Effect.gen(function*() {
      const nowMs = yield* Clock.currentTimeMillis

      // Resolve flowId from explicit flowId, state prefix (`poa_...`), or pasted callback URL.
      let resolvedFlowId = input.flowId?.trim() || ""
      if (!resolvedFlowId && input.state) {
        const dot = input.state.indexOf(".")
        if (dot > 0) resolvedFlowId = input.state.slice(0, dot)
      }
      if (!resolvedFlowId && input.callbackUrl) {
        try {
          const parsed = new URL(
            /^[a-z][a-z\d+.-]*:\/\//iu.test(input.callbackUrl.trim())
              ? input.callbackUrl.trim()
              : `http://${input.callbackUrl.trim()}`
          )
          const st = parsed.searchParams.get("state") ?? ""
          const dot = st.indexOf(".")
          if (dot > 0) resolvedFlowId = st.slice(0, dot)
        } catch {
          // handled below
        }
      }

      if (!resolvedFlowId) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "Missing or invalid OAuth login flow identifier.",
            400,
            "oauth_invalid_state"
          )
        )
      }

      // Read-only validation FIRST so paste typos return 400 without destroying the active OAuth flow!
      const previewRow = yield* backend.getPendingOAuth({
        ...(accountId !== undefined ? { accountId } : {}),
        flowId: resolvedFlowId,
        nowMs
      })
      if (!previewRow) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "This login flow has expired, was already used, or belongs to a different account.",
            400,
            "oauth_invalid_state"
          )
        )
      }

      const pending = yield* Effect.try({
        try: () =>
          decryptProviderSecret<PendingOAuthTransaction>(
            keyRing,
            {
              accountId: previewRow.accountId,
              providerAccountId: `oauth_pending:${resolvedFlowId}`
            },
            previewRow.secretEnc
          ),
        catch: mapCryptoError
      })

      if (pending.provider !== input.provider) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "OAuth callback provider does not match the pending login flow.",
            400,
            "oauth_invalid_state"
          )
        )
      }

      let code = ""
      let resolvedClientId = pending.clientId

      if (input.callbackUrl !== undefined && input.callbackUrl.trim().length > 0) {
        const validated = validateOAuthCallbackUrl(
          input.callbackUrl,
          pending.redirectUri,
          pending.state,
          {
            requireDynamicOpenAiClientId: pending.provider === "openai" && pending.dynamicClient,
            allowRawCode: pending.provider === "google",
            ...(pending.provider === "google"
              ? { allowedIssuer: "https://accounts.google.com" }
              : {})
          }
        )
        if (!validated.ok) {
          return yield* Effect.fail(
            new ProviderAccountError(validated.message, 400, "oauth_invalid_state")
          )
        }
        if (validated.callback.kind === "error") {
          return yield* Effect.fail(
            new ProviderAccountError(
              validated.callback.errorDescription ||
                `Login was declined (${validated.callback.error}).`,
              400,
              "oauth_exchange_failed"
            )
          )
        }
        code = validated.callback.code ?? ""
        if (pending.dynamicClient && validated.callback.clientId) {
          resolvedClientId = validated.callback.clientId
        }
      } else {
        // Direct redirect query parameters
        const incomingState = (input.state ?? "").trim()
        if (incomingState !== pending.state) {
          return yield* Effect.fail(
            new ProviderAccountError(
              "OAuth state mismatch. Please start login again.",
              400,
              "oauth_invalid_state"
            )
          )
        }
        if (input.error && input.error.trim().length > 0) {
          return yield* Effect.fail(
            new ProviderAccountError(
              input.errorDescription?.trim() || `Login failed (${input.error.trim()}).`,
              400,
              "oauth_exchange_failed"
            )
          )
        }
        code = (input.code ?? "").trim()
        if (!code) {
          return yield* Effect.fail(
            new ProviderAccountError("Missing authorization code.", 400, "oauth_invalid_state")
          )
        }
        if (pending.provider === "openai" && pending.dynamicClient) {
          const cid = (input.clientId ?? "").trim()
          if (!/^oaiapp_[\w-]+$/u.test(cid)) {
            return yield* Effect.fail(
              new ProviderAccountError(
                "Missing valid dynamic OpenAI client_id in callback.",
                400,
                "oauth_invalid_state"
              )
            )
          }
          resolvedClientId = cid
        }
      }

      // Single-use atomic consumption strictly right before upstream token exchange (anti-replay!)
      const consumed = yield* backend.consumePendingOAuth({
        ...(accountId !== undefined ? { accountId } : {}),
        flowId: resolvedFlowId,
        nowMs
      })
      if (!consumed) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "This login flow has expired, was already used, or belongs to a different account.",
            400,
            "oauth_invalid_state"
          )
        )
      }

      // Exchange authorization code with PKCE verifier
      const tokenForm = new URLSearchParams({
        grant_type: "authorization_code",
        client_id: resolvedClientId,
        code,
        code_verifier: pending.codeVerifier,
        redirect_uri: pending.redirectUri
      })
      if (pending.clientSecret) {
        tokenForm.set("client_secret", pending.clientSecret)
      }
      if (pending.resource) {
        tokenForm.set("resource", pending.resource)
      }

      const tokenRes = yield* Effect.tryPromise({
        try: async () => {
          const res = await fetchWithTimeout(fetchFn, pending.tokenEndpoint, {
            method: "POST",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              accept: "application/json"
            },
            body: tokenForm.toString()
          })
          const text = await res.text()
          return { res, body: safeJsonParse(text) }
        },
        catch: (err) =>
          new ProviderAccountError(
            `OAuth token exchange failed: ${err instanceof Error ? err.message : String(err)}`,
            502,
            "oauth_exchange_failed"
          )
      })

      if (!tokenRes.res.ok) {
        const errCode =
          typeof tokenRes.body?.["error"] === "string" ? tokenRes.body["error"].trim() : ""
        const errDesc =
          typeof tokenRes.body?.["error_description"] === "string"
            ? tokenRes.body["error_description"].trim()
            : ""
        return yield* Effect.fail(
          new ProviderAccountError(
            errDesc ||
              (errCode
                ? `OAuth token exchange failed (${errCode}).`
                : `OAuth token exchange failed (HTTP ${tokenRes.res.status}).`),
            400,
            "oauth_exchange_failed"
          )
        )
      }

      const payload = tokenRes.body ?? {}
      const accessToken =
        typeof payload["access_token"] === "string" ? payload["access_token"].trim() : ""
      const tokenType =
        typeof payload["token_type"] === "string" ? payload["token_type"].trim() : "Bearer"
      if (!accessToken || tokenType.toLowerCase() !== "bearer") {
        return yield* Effect.fail(
          new ProviderAccountError(
            "Provider token exchange did not return a valid Bearer access token.",
            502,
            "oauth_exchange_failed"
          )
        )
      }

      const refreshToken =
        typeof payload["refresh_token"] === "string" && payload["refresh_token"].trim().length > 0
          ? payload["refresh_token"].trim()
          : undefined
      const idToken =
        typeof payload["id_token"] === "string" && payload["id_token"].trim().length > 0
          ? payload["id_token"].trim()
          : undefined
      const expiresInSec =
        typeof payload["expires_in"] === "number" && Number.isFinite(payload["expires_in"])
          ? Math.max(30, payload["expires_in"])
          : 3600
      const expiresAtMs = nowMs + Math.floor(expiresInSec * 1000)
      const earliestRefreshRaw = payload["earliest_refresh_at"]
      const earliestRefreshAtMs =
        typeof earliestRefreshRaw === "number" && Number.isFinite(earliestRefreshRaw)
          ? earliestRefreshRaw > 10_000_000_000
            ? Math.floor(earliestRefreshRaw)
            : Math.floor(earliestRefreshRaw * 1000)
          : undefined

      let identitySummary = pending.provider === "openai" ? "OpenAI / ChatGPT Account" : "Google Account"
      let availableModels: ReadonlyArray<ProviderModelInfo> = defaultModelsForProvider(pending.provider)

      if (pending.provider === "openai") {
        if (idToken) {
          const claims = yield* verifyOpenAiIdToken({
            idToken,
            expectedIssuer: pending.issuer,
            expectedClientId: resolvedClientId,
            expectedNonce: pending.nonce,
            jwksUri: pending.jwksUri,
            nowMs
          })
          identitySummary = extractOpenAiIdentity(claims)
        }
        availableModels = yield* fetchOpenAiModelsBestEffort(accessToken)
      } else {
        identitySummary = yield* fetchGoogleUserinfoBestEffort(accessToken, idToken)
      }

      const providerAccountId = `pa_${pending.provider}_${randomBytes(8).toString("hex")}`
      const storedSecret: StoredProviderSecret = {
        kind: "oauth_subscription",
        provider: pending.provider,
        accessToken,
        ...(refreshToken !== undefined ? { refreshToken } : {}),
        ...(idToken !== undefined ? { idToken } : {}),
        tokenType: "Bearer",
        clientId: resolvedClientId,
        ...(pending.clientSecret !== undefined ? { clientSecret: pending.clientSecret } : {}),
        issuer: pending.issuer,
        tokenEndpoint: pending.tokenEndpoint,
        ...(pending.revocationEndpoint !== undefined
          ? { revocationEndpoint: pending.revocationEndpoint }
          : {}),
        ...(pending.resource !== undefined ? { resource: pending.resource } : {}),
        scopes: pending.scopes,
        ...(earliestRefreshAtMs !== undefined ? { earliestRefreshAtMs } : {})
      }

      const encrypted = yield* Effect.try({
        try: () =>
          encryptProviderSecret(
            keyRing,
            { accountId: pending.accountId, providerAccountId },
            storedSecret
          ),
        catch: mapCryptoError
      })

      const saved = yield* backend.upsertAccountWithSecret({
        accountId: pending.accountId,
        providerAccountId,
        ...(pending.teamId !== undefined ? { teamId: pending.teamId } : {}),
        provider: pending.provider,
        label: pending.label,
        authKind: "oauth_subscription",
        backend: "first_party",
        executionScope: deriveExecutionScope(pending.provider, "oauth_subscription"),
        identitySummary,
        availableModels,
        status: "connected",
        secretEnc: encrypted.secretEnc,
        keyVersion: encrypted.keyVersion,
        expiresAtMs,
        nowMs
      })

      return { account: saved, returnTo: pending.returnTo }
    })

  const saveCredential: ProviderAccountServiceApi["saveCredential"] = (accountId, input) =>
    Effect.gen(function*() {
      const nowMs = yield* Clock.currentTimeMillis
      const explicitAccountId = input.providerAccountId?.trim() || undefined
      if (
        explicitAccountId !== undefined &&
        (explicitAccountId.startsWith("oauth_pending:") ||
          explicitAccountId === MANAGED_PROVIDER_ACCOUNT_ID ||
          explicitAccountId.length > 160)
      ) {
        return yield* Effect.fail(
          new ProviderAccountError("Invalid providerAccountId.", 400, "invalid_input")
        )
      }

      // Strict SSRF validation at ingress for any user-supplied baseUrl
      let safeBaseUrl: string | undefined
      if (input.baseUrl !== undefined && input.baseUrl.trim().length > 0) {
        const checked = validateProviderBaseUrl(input.baseUrl)
        if (!checked.ok) {
          return yield* Effect.fail(
            new ProviderAccountError(checked.message, 400, "invalid_input")
          )
        }
        safeBaseUrl = checked.url
      }

      const backendKind: ProviderBackend =
        input.backend ??
        (input.authKind === "vertex_adc" ? "vertex" : "first_party")

      let storedSecret: StoredProviderSecret
      let identitySummary = ""
      let defaultLabel = ""

      if (input.authKind === "setup_token") {
        if (input.provider !== "anthropic") {
          return yield* Effect.fail(
            new ProviderAccountError(
              "Setup tokens are supported for Anthropic Claude accounts.",
              400,
              "invalid_input"
            )
          )
        }
        const token = (input.setupToken ?? input.apiKey ?? "").trim()
        if (token.length < 8) {
          return yield* Effect.fail(
            new ProviderAccountError("A valid Claude setup-token is required.", 400, "invalid_input")
          )
        }
        storedSecret = {
          kind: "setup_token",
          provider: "anthropic",
          accessToken: token,
          ...(safeBaseUrl !== undefined ? { baseUrl: safeBaseUrl } : {})
        }
        identitySummary = `Claude Setup Token (${maskCredentialHint(token)})`
        defaultLabel = "Claude (Setup Token)"
      } else if (backendKind === "bedrock") {
        if (input.provider !== "anthropic") {
          return yield* Effect.fail(
            new ProviderAccountError(
              "Amazon Bedrock backend is supported for Anthropic Claude accounts.",
              400,
              "invalid_input"
            )
          )
        }
        const regionCheck = validateAwsRegion(input.awsRegion ?? "")
        if (!regionCheck.ok) {
          return yield* Effect.fail(
            new ProviderAccountError(regionCheck.message, 400, "invalid_input")
          )
        }
        const awsRegion = regionCheck.value
        const bedrockApiKey = (input.bedrockApiKey ?? input.apiKey ?? "").trim()
        const awsAccessKeyId = (input.awsAccessKeyId ?? "").trim()
        const awsSecretAccessKey = (input.awsSecretAccessKey ?? "").trim()
        const awsSessionToken = (input.awsSessionToken ?? "").trim()
        if (!bedrockApiKey && (!awsAccessKeyId || !awsSecretAccessKey)) {
          return yield* Effect.fail(
            new ProviderAccountError(
              "Provide either a Bedrock API key or AWS Access Key ID + Secret Access Key.",
              400,
              "invalid_input"
            )
          )
        }
        storedSecret = {
          kind: "bedrock",
          provider: "anthropic",
          awsRegion,
          ...(bedrockApiKey ? { bedrockApiKey } : {}),
          ...(awsAccessKeyId ? { awsAccessKeyId } : {}),
          ...(awsSecretAccessKey ? { awsSecretAccessKey } : {}),
          ...(awsSessionToken ? { awsSessionToken } : {}),
          ...(safeBaseUrl !== undefined ? { baseUrl: safeBaseUrl } : {})
        }
        identitySummary = `Amazon Bedrock · ${awsRegion} (${maskCredentialHint(bedrockApiKey || awsAccessKeyId)})`
        defaultLabel = `Claude Bedrock (${awsRegion})`
      } else if (input.authKind === "vertex_adc" || backendKind === "vertex") {
        if (input.provider !== "anthropic" && input.provider !== "google") {
          return yield* Effect.fail(
            new ProviderAccountError(
              "Vertex AI is supported for Claude and Google / Gemini accounts.",
              400,
              "invalid_input"
            )
          )
        }
        const projectCheck = validateGcpProject(input.gcpProject ?? "")
        if (!projectCheck.ok) {
          return yield* Effect.fail(
            new ProviderAccountError(projectCheck.message, 400, "invalid_input")
          )
        }
        const gcpProject = projectCheck.value
        const rawLocation = (input.gcpLocation ?? "").trim() || "us-central1"
        const locationCheck = validateGcpLocation(rawLocation)
        if (!locationCheck.ok) {
          return yield* Effect.fail(
            new ProviderAccountError(locationCheck.message, 400, "invalid_input")
          )
        }
        const gcpLocation = locationCheck.value
        const serviceAccountJson = (input.serviceAccountJson ?? "").trim()
        const vertexAccessToken = (input.vertexAccessToken ?? input.apiKey ?? "").trim()
        let serviceAccountEmail = ""
        if (serviceAccountJson) {
          const parsed = safeJsonParse(serviceAccountJson)
          if (!parsed || typeof parsed["client_email"] !== "string" || typeof parsed["private_key"] !== "string") {
            return yield* Effect.fail(
              new ProviderAccountError(
                "Vertex AI service account JSON must contain valid client_email and private_key fields.",
                400,
                "invalid_input"
              )
            )
          }
          serviceAccountEmail = parsed["client_email"].trim()
        } else if (!vertexAccessToken) {
          return yield* Effect.fail(
            new ProviderAccountError(
              "Provide either a GCP service account JSON or a Vertex access token.",
              400,
              "invalid_input"
            )
          )
        }
        storedSecret = {
          kind: "vertex_adc",
          provider: input.provider,
          gcpProject,
          gcpLocation,
          ...(serviceAccountJson ? { serviceAccountJson } : {}),
          ...(vertexAccessToken ? { accessToken: vertexAccessToken } : {})
        }
        identitySummary = serviceAccountEmail
          ? `${serviceAccountEmail} · ${gcpProject}/${gcpLocation}`
          : `Vertex AI · ${gcpProject}/${gcpLocation}`
        defaultLabel =
          input.provider === "anthropic"
            ? `Claude Vertex (${gcpProject})`
            : `Gemini Vertex (${gcpProject})`
      } else {
        // First-party API key (anthropic | openai | google)
        const apiKey = (input.apiKey ?? "").trim()
        if (apiKey.length < 8) {
          return yield* Effect.fail(
            new ProviderAccountError("A valid provider API key is required.", 400, "invalid_input")
          )
        }
        storedSecret = {
          kind: "api_key",
          provider: input.provider,
          apiKey,
          ...(safeBaseUrl !== undefined ? { baseUrl: safeBaseUrl } : {}),
          ...(input.organizationId?.trim() ? { organizationId: input.organizationId.trim() } : {})
        }
        const providerTitle =
          input.provider === "anthropic"
            ? "Anthropic"
            : input.provider === "openai"
              ? "OpenAI"
              : "Gemini"
        identitySummary = `${providerTitle} API Key (${maskCredentialHint(apiKey)})`
        defaultLabel = `${providerTitle} API Key`
      }

      const trimmedTeam = input.teamId?.trim() || undefined
      const resolvedLabel =
        sanitizeProviderShortText(input.label?.trim() || defaultLabel, 96) || input.provider
      const targetNormLabel = normalizeProviderAccountLabel(resolvedLabel)

      // Deduplicate credential upserts across memory & Confect backends by normalized
      // (accountId/teamId, provider, authKind, label) before encrypting so AES-256-GCM AAD
      // stays bound to the canonical providerAccountId and owner accountId.
      let existingAccount: ProviderAccountPublic | null = null
      let providerAccountId: string
      if (explicitAccountId !== undefined) {
        providerAccountId = explicitAccountId
        existingAccount = yield* backend.getAccount(accountId, providerAccountId)
      } else {
        const scopedAccounts = yield* backend
          .listAccounts(accountId, trimmedTeam)
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ProviderAccountPublic>))
        const matchedExisting =
          scopedAccounts.find((acc) => {
            if (acc.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID) return false
            if (acc.provider !== input.provider) return false
            if (acc.authKind !== input.authKind) return false
            if ((acc.teamId ?? undefined) !== trimmedTeam) return false
            if (trimmedTeam === undefined && acc.accountId !== accountId) return false
            return normalizeProviderAccountLabel(acc.label) === targetNormLabel
          }) ?? null
        existingAccount = matchedExisting
        providerAccountId =
          matchedExisting?.providerAccountId ?? `pa_${input.provider}_${randomBytes(8).toString("hex")}`
      }

      // Bind AES-256-GCM AAD to the canonical owner accountId when updating an existing (e.g. team) account
      const aadAccountId = existingAccount?.accountId ?? accountId

      const encrypted = yield* Effect.try({
        try: () =>
          encryptProviderSecret(
            keyRing,
            { accountId: aadAccountId, providerAccountId },
            storedSecret
          ),
        catch: mapCryptoError
      })

      let availableModels = defaultModelsForProvider(input.provider)
      if (
        config.verifyLiveCredentialsOnSave === true &&
        storedSecret.kind === "api_key" &&
        storedSecret.provider === "openai"
      ) {
        availableModels = yield* fetchOpenAiModelsBestEffort(
          storedSecret.apiKey,
          storedSecret.baseUrl
        )
      }

      return yield* backend.upsertAccountWithSecret({
        accountId,
        providerAccountId,
        ...(trimmedTeam !== undefined ? { teamId: trimmedTeam } : {}),
        provider: input.provider,
        label: resolvedLabel,
        authKind: input.authKind,
        backend: backendKind,
        executionScope: deriveExecutionScope(input.provider, input.authKind),
        identitySummary,
        availableModels,
        status: "connected",
        secretEnc: encrypted.secretEnc,
        keyVersion: encrypted.keyVersion,
        nowMs
      })
    })

  const disconnectAccount: ProviderAccountServiceApi["disconnectAccount"] = (
    accountId,
    providerAccountId
  ) =>
    Effect.gen(function*() {
      if (providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "OpenAgents Managed default credits cannot be disconnected.",
            400,
            "invalid_input"
          )
        )
      }
      // Enforce authorization & atomic deletion FIRST; never decrypt or revoke upstream before RBAC passes!
      const outcome = yield* backend.deleteAccount(accountId, providerAccountId)
      if (outcome.deleted && outcome.deletedSecret) {
        const deletedSecret = outcome.deletedSecret
        const decrypted = yield* Effect.try({
          try: () =>
            decryptProviderSecret<StoredProviderSecret>(
              keyRing,
              {
                accountId: deletedSecret.accountId,
                providerAccountId: deletedSecret.providerAccountId
              },
              deletedSecret.secretEnc
            ),
          catch: () => null
        }).pipe(Effect.catch(() => Effect.succeed(null)))
        if (decrypted) {
          yield* revokeRefreshTokenBestEffort(decrypted)
        }
      }
      return { disconnected: outcome.deleted }
    })

  const refreshAccount: ProviderAccountServiceApi["refreshAccount"] = (
    accountId,
    providerAccountId,
    opts
  ) =>
    Effect.gen(function*() {
      const nowMs = yield* Clock.currentTimeMillis
      if (providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID) {
        return makeManagedProviderAccount(accountId, nowMs)
      }
      const existing = yield* backend.getAccount(accountId, providerAccountId)
      if (!existing) {
        return yield* Effect.fail(
          new ProviderAccountError("Provider account not found.", 404, "not_found")
        )
      }

      if (existing.authKind === "local_cli_discovered") {
        // Passive refresh only updates timestamp — never spawns local CLIs from control plane.
        const updated = yield* backend.updateAccountMetadata({
          accountId,
          providerAccountId,
          nowMs
        })
        return updated ?? existing
      }

      if (existing.authKind === "oauth_subscription") {
        const refreshed = yield* performOAuthRefreshWithLock({
          accountId,
          providerAccountId,
          force: opts?.force ?? true
        })
        if (refreshed.secret.provider === "openai") {
          const models = yield* fetchOpenAiModelsBestEffort(refreshed.secret.accessToken)
          const updated = yield* backend.updateAccountMetadata({
            accountId,
            providerAccountId,
            availableModels: models,
            nowMs: yield* Clock.currentTimeMillis
          })
          return updated ?? refreshed.account
        }
        return refreshed.account
      }

      // API key / setup_token / bedrock / vertex: passive metadata & optional model list check
      const secretRow = yield* backend.getSecret(accountId, providerAccountId)
      let availableModels = existing.availableModels
      if (secretRow) {
        const decRes = yield* Effect.try({
          try: () => decryptAndLazyRotateProviderSecret<StoredProviderSecret>(keyRing, { accountId: secretRow.secret.accountId, providerAccountId }, secretRow.secret.secretEnc),
          catch: mapCryptoError
        })
        if (decRes.rotated) {
          yield* backend.completeRefresh({ accountId, providerAccountId, secretEnc: decRes.rotated.secretEnc, keyVersion: decRes.rotated.keyVersion, ...(secretRow.secret.expiresAtMs !== undefined ? { expiresAtMs: secretRow.secret.expiresAtMs } : {}), status: secretRow.account.status, nowMs }).pipe(Effect.ignore)
        }
        const decrypted = decRes.value
        if (decrypted.kind === "api_key" && decrypted.provider === "openai") {
          availableModels = yield* fetchOpenAiModelsBestEffort(
            decrypted.apiKey,
            decrypted.baseUrl
          )
        }
      }

      const updated = yield* backend.updateAccountMetadata({
        accountId,
        providerAccountId,
        status: "connected",
        clearStatusDetail: true,
        clearResetAt: true,
        availableModels,
        nowMs
      })
      return updated ?? existing
    })

  const upsertLocalDiscoveredAccounts: ProviderAccountServiceApi["upsertLocalDiscoveredAccounts"] = (
    accountId,
    input
  ) =>
    Effect.gen(function*() {
      for (const item of input.accounts) {
        const id = item.providerAccountId.trim()
        if (
          id.startsWith("oauth_pending:") ||
          id === MANAGED_PROVIDER_ACCOUNT_ID ||
          id.length > 160
        ) {
          return yield* Effect.fail(
            new ProviderAccountError(
              "Invalid providerAccountId for local CLI discovery.",
              400,
              "invalid_input"
            )
          )
        }
      }
      const nowMs = yield* Clock.currentTimeMillis
      return yield* backend.upsertLocalDiscovered({
        accountId,
        desktopHostId: input.desktopHostId,
        ...(input.hostLabel !== undefined ? { hostLabel: input.hostLabel } : {}),
        accounts: input.accounts,
        nowMs
      })
    })

  const markAccountStatus: ProviderAccountServiceApi["markAccountStatus"] = (
    accountId,
    providerAccountId,
    patch
  ) =>
    Effect.gen(function*() {
      const nowMs = yield* Clock.currentTimeMillis
      return yield* backend.updateAccountMetadata({
        accountId,
        providerAccountId,
        status: patch.status,
        ...(patch.statusDetail !== undefined ? { statusDetail: patch.statusDetail } : {}),
        ...(patch.clearStatusDetail !== undefined
          ? { clearStatusDetail: patch.clearStatusDetail }
          : {}),
        ...(patch.resetAtMs !== undefined ? { resetAtMs: patch.resetAtMs } : {}),
        ...(patch.clearResetAt !== undefined ? { clearResetAt: patch.clearResetAt } : {}),
        nowMs
      })
    })

  const resolveCredentialsForExecution: ProviderAccountServiceApi["resolveCredentialsForExecution"] = (
    accountId,
    providerAccountId,
    opts
  ) =>
    Effect.gen(function*() {
      const nowMs = yield* Clock.currentTimeMillis
      if (providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID) {
        return {
          kind: "managed_credits",
          provider: "openagents",
          account: makeManagedProviderAccount(accountId, nowMs)
        }
      }

      const row = yield* backend.getAccount(accountId, providerAccountId)
      if (!row) {
        return yield* Effect.fail(
          new ProviderAccountError("Provider account not found.", 404, "not_found")
        )
      }

      // Truthful executionScope enforcement: local_only accounts MUST NEVER run in cloud sandboxes!
      if (opts?.target === "cloud" && row.executionScope === "local_only") {
        return yield* Effect.fail(
          new ProviderAccountError(
            "This provider account is scoped to local workstation execution only and cannot be used in cloud sandboxes.",
            400,
            "local_only_account"
          )
        )
      }

      if (row.authKind === "managed_credits") {
        return {
          kind: "managed_credits",
          provider: "openagents",
          account: row
        }
      }

      if (row.authKind === "local_cli_discovered") {
        return yield* Effect.fail(
          new ProviderAccountError(
            "Locally discovered CLI credentials remain on your workstation and are not stored in the cloud vault.",
            400,
            "local_only_account"
          )
        )
      }

      const secretRow = yield* backend.getSecret(accountId, providerAccountId)
      if (!secretRow) {
        return yield* Effect.fail(
          new ProviderAccountError(
            "Encrypted credentials for this provider account were not found.",
            404,
            "not_found"
          )
        )
      }

      const decRes = yield* Effect.try({
        try: () => decryptAndLazyRotateProviderSecret<StoredProviderSecret>(keyRing, { accountId: secretRow.secret.accountId, providerAccountId }, secretRow.secret.secretEnc),
        catch: mapCryptoError
      })
      if (decRes.rotated) {
        yield* backend.completeRefresh({ accountId, providerAccountId, secretEnc: decRes.rotated.secretEnc, keyVersion: decRes.rotated.keyVersion, ...(secretRow.secret.expiresAtMs !== undefined ? { expiresAtMs: secretRow.secret.expiresAtMs } : {}), status: secretRow.account.status, nowMs }).pipe(Effect.ignore)
      }
      let decrypted = decRes.value
      let account = secretRow.account
      let expiresAtMs = secretRow.secret.expiresAtMs

      if (decrypted.kind === "oauth_subscription") {
        const needsRefresh =
          opts?.forceRefresh === true ||
          (expiresAtMs !== undefined && expiresAtMs <= nowMs + TOKEN_REFRESH_LEAD_MS)
        if (needsRefresh) {
          const refreshed = yield* performOAuthRefreshWithLock({
            accountId,
            providerAccountId,
            force: opts?.forceRefresh
          })
          decrypted = refreshed.secret
          account = refreshed.account
          expiresAtMs = refreshed.expiresAtMs
        }
        return {
          kind: "oauth_subscription",
          provider: decrypted.provider,
          account,
          accessToken: Redacted.make(decrypted.accessToken),
          tokenType: decrypted.tokenType,
          ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
          issuer: decrypted.issuer,
          ...(decrypted.resource !== undefined ? { resource: decrypted.resource } : {})
        }
      }

      if (decrypted.kind === "api_key") {
        return {
          kind: "api_key",
          provider: decrypted.provider,
          account,
          apiKey: Redacted.make(decrypted.apiKey),
          ...(decrypted.baseUrl !== undefined ? { baseUrl: decrypted.baseUrl } : {}),
          ...(decrypted.organizationId !== undefined
            ? { organizationId: decrypted.organizationId }
            : {})
        }
      }

      if (decrypted.kind === "setup_token") {
        return {
          kind: "setup_token",
          provider: decrypted.provider,
          account,
          accessToken: Redacted.make(decrypted.accessToken),
          ...(decrypted.baseUrl !== undefined ? { baseUrl: decrypted.baseUrl } : {})
        }
      }

      if (decrypted.kind === "bedrock") {
        return {
          kind: "bedrock",
          provider: decrypted.provider,
          account,
          awsRegion: decrypted.awsRegion,
          ...(decrypted.bedrockApiKey !== undefined
            ? { bedrockApiKey: Redacted.make(decrypted.bedrockApiKey) }
            : {}),
          ...(decrypted.awsAccessKeyId !== undefined
            ? { awsAccessKeyId: Redacted.make(decrypted.awsAccessKeyId) }
            : {}),
          ...(decrypted.awsSecretAccessKey !== undefined
            ? { awsSecretAccessKey: Redacted.make(decrypted.awsSecretAccessKey) }
            : {}),
          ...(decrypted.awsSessionToken !== undefined
            ? { awsSessionToken: Redacted.make(decrypted.awsSessionToken) }
            : {}),
          ...(decrypted.baseUrl !== undefined ? { baseUrl: decrypted.baseUrl } : {})
        }
      }

      return {
        kind: "vertex_adc",
        provider: decrypted.provider,
        account,
        gcpProject: decrypted.gcpProject,
        gcpLocation: decrypted.gcpLocation,
        ...(decrypted.serviceAccountJson !== undefined
          ? { serviceAccountJson: Redacted.make(decrypted.serviceAccountJson) }
          : {}),
        ...(decrypted.accessToken !== undefined
          ? { accessToken: Redacted.make(decrypted.accessToken) }
          : {})
      }
    })

  return {
    mode: backend.mode,
    listAccounts,
    getAccount,
    startOAuth,
    completeOAuthCallback,
    saveCredential,
    disconnectAccount,
    refreshAccount,
    upsertLocalDiscoveredAccounts,
    markAccountStatus,
    resolveCredentialsForExecution
  }
}

export class ProviderAccountService extends Context.Service<
  ProviderAccountService,
  ProviderAccountServiceApi
>()("openagents/ProviderAccountService") {
  static readonly makeEffuseDb = (
    effuseDeps: EffuseDomainDeps & { readonly modeOverride?: "effuse" | "memory" | undefined },
    config: ProviderAccountServiceConfig = {}
  ): ProviderAccountServiceApi => buildService(makeEffuseBackend(effuseDeps), config)

  static readonly layerEffuseDb = (
    config: ProviderAccountServiceConfig = {}
  ): Layer.Layer<ProviderAccountService, never, Db> =>
    Layer.effect(
      ProviderAccountService,
      Effect.gen(function* () {
        const db = yield* Db
        const liveQueryInvalidator = Option.getOrUndefined(
          yield* Effect.serviceOption(LiveQueryInvalidator)
        )
        return ProviderAccountService.makeEffuseDb({ db, liveQueryInvalidator }, config)
      })
    )

  static readonly makeMemory = (
    config: ProviderAccountServiceConfig = {}
  ): ProviderAccountServiceApi =>
    ProviderAccountService.makeEffuseDb(
      { ...createLazyMemoryEffuseDeps(), modeOverride: "memory" },
      config
    )

  /** @deprecated Transitional RPC shim — use `ProviderAccountService.makeEffuseDb` */
  static readonly makeConvex = (
    client: LegacyRpcClientLike,
    config: ProviderAccountServiceConfig = {}
  ): ProviderAccountServiceApi => buildService(makeConvexBackend(client), config)

  static readonly layerMemory = (
    config: ProviderAccountServiceConfig = {}
  ): Layer.Layer<ProviderAccountService> =>
    Layer.sync(ProviderAccountService, () => ProviderAccountService.makeMemory(config))

  /** @deprecated Transitional RPC shim — use `ProviderAccountService.layerEffuseDb` */
  static readonly layerConvex = (
    convexConfig: LegacyRpcConfigLike,
    serviceConfig: ProviderAccountServiceConfig = {}
  ): Layer.Layer<ProviderAccountService> =>
    Layer.sync(ProviderAccountService, () =>
      ProviderAccountService.makeConvex(makeStructuralHttpRpcClient(convexConfig), serviceConfig)
    )

  static readonly layerFromEnv: Layer.Layer<ProviderAccountService> = Layer.effect(
    ProviderAccountService,
    Effect.gen(function* () {
      const resolved = yield* resolveEffuseDbFromEnvOrContext()
      const liveQueryInvalidator = Option.getOrUndefined(
        yield* Effect.serviceOption(LiveQueryInvalidator)
      )
      return ProviderAccountService.makeEffuseDb({
        db: resolved.db,
        liveQueryInvalidator,
        modeOverride: resolved.mode
      })
    })
  )
}
