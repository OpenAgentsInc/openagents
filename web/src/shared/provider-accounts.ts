import { UiSchema } from "@effect/ui"
import { Schema } from "effect"
import {
  buildSanitizedChildEnv,
  redactProviderSecrets,
  sanitizeProviderModels as sanitizeProviderModelsCore,
  sanitizeProviderShortText,
  SENSITIVE_PROVIDER_ENV_KEYS,
  stripSensitiveProviderEnv,
  validateAwsRegion,
  validateGcpLocation,
  validateGcpProject,
  validateProviderBaseUrl,
  validateUpstreamModelId,
  type ValidateProviderBaseUrlResult,
  type ValidateProviderFieldResult
} from "./provider-security.ts"

/**
 * Canonical multi-provider account wire contracts shared across server,
 * client queries/commands, local workstation discovery, and tests (#27).
 *
 * Strictly non-secret metadata only — raw API keys, OAuth access/refresh tokens,
 * setup tokens, and service account JSONs MUST NEVER appear in these DTOs.
 */

export const ProviderKind = Schema.Literals([
  "anthropic",
  "openai",
  "google",
  "openagents"
])
export type ProviderKind = typeof ProviderKind.Type

export const ProviderAuthKind = Schema.Literals([
  "oauth_subscription",
  "api_key",
  "setup_token",
  "vertex_adc",
  "local_cli_discovered",
  "managed_credits"
])
export type ProviderAuthKind = typeof ProviderAuthKind.Type

export const ProviderBackend = Schema.Literals([
  "first_party",
  "bedrock",
  "vertex"
])
export type ProviderBackend = typeof ProviderBackend.Type

export const ProviderExecutionScope = Schema.Literals([
  "cloud_and_local",
  "local_only",
  "cloud_only"
])
export type ProviderExecutionScope = typeof ProviderExecutionScope.Type

export const ProviderAccountStatus = Schema.Literals([
  "connected",
  "needs_reauth",
  "rate_limited",
  "error",
  "disconnected"
])
export type ProviderAccountStatus = typeof ProviderAccountStatus.Type

export const ProviderOAuthKind = Schema.Literals(["openai", "google"])
export type ProviderOAuthKind = typeof ProviderOAuthKind.Type

export const ProviderOAuthCallbackMode = Schema.Literals(["redirect", "paste"])
export type ProviderOAuthCallbackMode = typeof ProviderOAuthCallbackMode.Type

export const ProviderModelInfo = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  supportsEffort: Schema.Boolean,
  supportsPlan: Schema.Boolean,
  supportsVision: Schema.Boolean,
  contextWindow: Schema.Number
})
export type ProviderModelInfo = typeof ProviderModelInfo.Type

export const ProviderAccountPublic = Schema.Struct({
  providerAccountId: Schema.String,
  accountId: Schema.String,
  teamId: Schema.optional(Schema.String),
  provider: ProviderKind,
  label: Schema.String,
  authKind: ProviderAuthKind,
  backend: Schema.optional(ProviderBackend),
  executionScope: ProviderExecutionScope,
  desktopHostId: Schema.optional(Schema.String),
  desktopHostLabel: Schema.optional(Schema.String),
  hostOnline: Schema.optional(Schema.Boolean),
  identitySummary: Schema.String,
  availableModels: Schema.Array(ProviderModelInfo),
  status: ProviderAccountStatus,
  statusDetail: Schema.optional(Schema.String),
  resetAtMs: Schema.optional(Schema.Number),
  updatedMs: Schema.Number
})
export type ProviderAccountPublic = typeof ProviderAccountPublic.Type

export const ProviderAccountsListResult = Schema.Struct({
  accounts: Schema.Array(ProviderAccountPublic),
  checkedAtMs: Schema.Number
})
export type ProviderAccountsListResult = typeof ProviderAccountsListResult.Type

export const StartProviderOAuthResponse = Schema.Struct({
  flowId: Schema.String,
  provider: ProviderOAuthKind,
  authorizeUrl: Schema.String,
  redirectUri: Schema.String,
  callbackMode: ProviderOAuthCallbackMode,
  state: Schema.String,
  expiresAtMs: Schema.Number
})
export type StartProviderOAuthResponse = typeof StartProviderOAuthResponse.Type

export const LocalDiscoveredAccountInput = Schema.Struct({
  providerAccountId: Schema.String,
  provider: Schema.Literals(["anthropic", "openai", "google"]),
  label: Schema.String,
  identitySummary: Schema.String,
  availableModels: Schema.optional(Schema.Array(ProviderModelInfo)),
  status: Schema.optional(ProviderAccountStatus),
  statusDetail: Schema.optional(Schema.String),
  cliName: Schema.optional(Schema.String),
  profileHint: Schema.optional(Schema.String)
})
export type LocalDiscoveredAccountInput = typeof LocalDiscoveredAccountInput.Type

export const StartProviderOAuthAck = UiSchema.TaggedEnum({
  Started: {
    flowId: Schema.String,
    provider: ProviderOAuthKind,
    authorizeUrl: Schema.String,
    redirectUri: Schema.String,
    callbackMode: ProviderOAuthCallbackMode,
    expiresAtMs: Schema.Number
  },
  Failed: { message: Schema.String }
})
export type StartProviderOAuthAck = typeof StartProviderOAuthAck.Type

export const ProviderAccountMutationAck = UiSchema.TaggedEnum({
  Saved: { account: ProviderAccountPublic },
  Failed: { message: Schema.String }
})
export type ProviderAccountMutationAck = typeof ProviderAccountMutationAck.Type

export const DisconnectProviderAccountAck = UiSchema.TaggedEnum({
  Disconnected: { providerAccountId: Schema.String },
  Failed: { message: Schema.String }
})
export type DisconnectProviderAccountAck = typeof DisconnectProviderAccountAck.Type

export const MANAGED_PROVIDER_ACCOUNT_ID = "managed_openagents_default"

export const DEFAULT_PROVIDER_MODELS: Readonly<
  Record<ProviderKind, ReadonlyArray<ProviderModelInfo>>
> = {
  openagents: [
    {
      id: "google/gemini-4-neon",
      label: "Gemini 4 Neon",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 1_000_000
    },
    {
      id: "google/gemini-4-carbon",
      label: "Gemini 4 Carbon",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 1_000_000
    },
    {
      id: "google/gemini-4-hydrogen",
      label: "Gemini 4 Hydrogen",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 1_000_000
    },
    {
      id: "google/gemini-4-argon",
      label: "Gemini 4 Argon",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 1_000_000
    },
    {
      id: "google/gemini-3.8-flash",
      label: "Gemini 3.8 Flash",
      supportsEffort: false,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 1_000_000
    },
    {
      id: "anthropic/claude-opus-5-5",
      label: "Claude Opus 5.5",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 200_000
    },
    {
      id: "anthropic/claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 200_000
    },
    {
      id: "openai/gpt-6.1-sol",
      label: "GPT-6.1 Sol",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 272_000
    }
  ],
  anthropic: [
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 200_000
    },
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 200_000
    },
    {
      id: "claude-haiku-5-5",
      label: "Claude Haiku 5.5",
      supportsEffort: false,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 200_000
    },
    {
      id: "claude-fable-5-2",
      label: "Claude Fable 5.2",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 200_000
    }
  ],
  openai: [
    {
      id: "gpt-6.1-sol",
      label: "GPT-6.1 Sol",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 272_000
    },
    {
      id: "gpt-6-astra",
      label: "GPT-6 Astra",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 272_000
    },
    {
      id: "gpt-6-luna",
      label: "GPT-6 Luna",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 272_000
    }
  ],
  google: [
    {
      id: "gemini-4-neon",
      label: "Gemini 4 Neon",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 1_000_000
    },
    {
      id: "gemini-4-carbon",
      label: "Gemini 4 Carbon",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 1_000_000
    },
    {
      id: "gemini-4-hydrogen",
      label: "Gemini 4 Hydrogen",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 1_000_000
    },
    {
      id: "gemini-4-argon",
      label: "Gemini 4 Argon",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 1_000_000
    },
    {
      id: "gemini-3.8-flash",
      label: "Gemini 3.8 Flash",
      supportsEffort: false,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 1_000_000
    }
  ]
}

export const defaultModelsForProvider = (
  provider: ProviderKind
): ReadonlyArray<ProviderModelInfo> => DEFAULT_PROVIDER_MODELS[provider]

/**
 * Truthful execution scope derivation:
 * - Locally discovered CLI sessions (including consumer `claude auth login`) are STRICTLY `local_only`.
 * - OpenAgents Managed credits run across both Cloud & Local (`cloud_and_local`).
 * - Cloud-capable BYO credentials (API key, `setup-token`, Bedrock, Vertex, OpenAI/Google OAuth)
 *   run across both Cloud & Local (`cloud_and_local`).
 */
export const deriveExecutionScope = (
  provider: ProviderKind,
  authKind: ProviderAuthKind
): ProviderExecutionScope => {
  if (authKind === "local_cli_discovered") return "local_only"
  if (provider === "openagents" || authKind === "managed_credits") return "cloud_and_local"
  return "cloud_and_local"
}

export const isProviderAccountUsableInCloud = (
  account: Pick<ProviderAccountPublic, "executionScope" | "status">
): boolean =>
  account.executionScope !== "local_only" &&
  account.status !== "disconnected"

export const makeManagedProviderAccount = (
  accountId: string,
  updatedMs = Date.now()
): ProviderAccountPublic => ({
  providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
  accountId,
  provider: "openagents",
  label: "OpenAgents Managed",
  authKind: "managed_credits",
  backend: "first_party",
  executionScope: "cloud_and_local",
  identitySummary: "OpenAgents USD Credits (zero-setup default)",
  availableModels: [...DEFAULT_PROVIDER_MODELS.openagents],
  status: "connected",
  updatedMs
})

export const providerDisplayName = (provider: ProviderKind): string => {
  switch (provider) {
    case "anthropic":
      return "Claude"
    case "openai":
      return "OpenAI / Codex"
    case "google":
      return "Google / Gemini"
    case "openagents":
      return "OpenAgents Managed"
  }
}

export const scopeDisplayLabel = (scope: ProviderExecutionScope): string => {
  switch (scope) {
    case "cloud_and_local":
      return "Cloud + Local"
    case "local_only":
      return "Local only"
    case "cloud_only":
      return "Cloud only"
  }
}

export const authKindDisplayLabel = (
  authKind: ProviderAuthKind,
  backend?: ProviderBackend | undefined
): string => {
  if (backend === "bedrock") return "Amazon Bedrock"
  if (backend === "vertex" || authKind === "vertex_adc") return "Vertex AI"
  switch (authKind) {
    case "oauth_subscription":
      return "OAuth Sign-In"
    case "api_key":
      return "API Key"
    case "setup_token":
      return "Setup Token"
    case "local_cli_discovered":
      return "Local CLI"
    case "managed_credits":
      return "Managed Credits"
  }
}

export const statusDisplayLabel = (status: ProviderAccountStatus): string => {
  switch (status) {
    case "connected":
      return "Connected"
    case "needs_reauth":
      return "Needs reconnect"
    case "rate_limited":
      return "Rate limited"
    case "error":
      return "Attention needed"
    case "disconnected":
      return "Disconnected"
  }
}

export interface ValidatedOAuthCallback {
  readonly kind: "code" | "error"
  readonly code?: string | undefined
  readonly error?: string | undefined
  readonly errorDescription?: string | undefined
  readonly clientId?: string | undefined
  readonly issuer?: string | undefined
  readonly rawUrl?: string | undefined
}

export type ValidateOAuthCallbackResult =
  | { readonly ok: true; readonly callback: ValidatedOAuthCallback }
  | { readonly ok: false; readonly message: string }

const DYNAMIC_OPENAI_CLIENT_ID_RE = /^oaiapp_[\w-]+$/u
const RAW_OAUTH_CODE_RE = /^[\w./~-]{1,2048}$/u

const parsePastedUrl = (value: string, fallbackProtocol: string): URL | null => {
  const pasted = value.trim()
  if (pasted.length === 0) return null
  try {
    return new URL(
      /^[a-z][a-z\d+.-]*:\/\//iu.test(pasted) ? pasted : `${fallbackProtocol}//${pasted}`
    )
  } catch {
    return null
  }
}

/**
 * Pure validator for pasted OAuth redirect URLs (or raw authorization codes for Google fallback).
 * Enforces exact origin/pathname, no credentials/hash, single matching state, XOR code/error,
 * optional OpenAI dynamic `oaiapp_*` client_id, and optional Google issuer checks.
 */
export const validateOAuthCallbackUrl = (
  rawValue: string,
  expectedRedirectUri: string,
  expectedState: string,
  opts?: {
    readonly requireDynamicOpenAiClientId?: boolean | undefined
    readonly allowRawCode?: boolean | undefined
    readonly allowedIssuer?: string | undefined
  }
): ValidateOAuthCallbackResult => {
  const trimmed = rawValue.trim()
  if (trimmed.length === 0) {
    return { ok: false, message: "Paste the redirect URL from the sign-in page to continue." }
  }
  if (trimmed.length > 16_384) {
    return { ok: false, message: "The sign-in response URL is too long." }
  }

  // Optional raw authorization code support (for Google manual code paste fallback, e.g. `4/0AeaYSHA...`).
  if (
    opts?.allowRawCode === true &&
    !trimmed.includes("://") &&
    !trimmed.includes("?") &&
    !trimmed.includes(" ") &&
    !/^(?:localhost|\[::1\]|\d{1,3}(?:\.\d{1,3}){3}|(?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?(?:\/|$)/iu.test(
      trimmed
    ) &&
    RAW_OAUTH_CODE_RE.test(trimmed)
  ) {
    return {
      ok: true,
      callback: {
        kind: "code",
        code: trimmed
      }
    }
  }

  let expected: URL
  try {
    expected = new URL(expectedRedirectUri)
  } catch {
    return { ok: false, message: "Configured redirect URI is invalid." }
  }

  const callback = parsePastedUrl(trimmed, expected.protocol)
  if (!callback) {
    return { ok: false, message: "Paste the complete redirect URL from your browser address bar." }
  }

  if (
    callback.origin !== expected.origin ||
    callback.pathname !== expected.pathname ||
    callback.username !== "" ||
    callback.password !== "" ||
    callback.hash !== ""
  ) {
    return {
      ok: false,
      message: "This redirect URL does not belong to the current sign-in."
    }
  }

  const states = callback.searchParams.getAll("state")
  if (states.length !== 1 || states[0] !== expectedState) {
    return {
      ok: false,
      message: "This redirect URL does not belong to the current sign-in."
    }
  }

  const codes = callback.searchParams.getAll("code")
  const errors = callback.searchParams.getAll("error")
  const hasCode = codes.length === 1 && Boolean(codes[0]) && errors.length === 0
  const hasError = errors.length === 1 && Boolean(errors[0]) && codes.length === 0
  if (!hasCode && !hasError) {
    return {
      ok: false,
      message: "The redirect URL must contain a single sign-in code or error."
    }
  }

  if (opts?.allowedIssuer !== undefined) {
    const issuers = callback.searchParams.getAll("iss")
    if (
      issuers.length > 1 ||
      (issuers.length === 1 && issuers[0] !== opts.allowedIssuer)
    ) {
      return {
        ok: false,
        message: "The redirect URL issuer does not match the expected provider."
      }
    }
  }

  const clientIds = callback.searchParams.getAll("client_id")
  if (clientIds.length > 1) {
    return {
      ok: false,
      message: "The redirect URL contains multiple client identifiers."
    }
  }
  const clientId = clientIds[0]?.trim() || undefined
  if (opts?.requireDynamicOpenAiClientId === true && hasCode) {
    if (!clientId || !DYNAMIC_OPENAI_CLIENT_ID_RE.test(clientId)) {
      return {
        ok: false,
        message: "The redirect URL is missing a valid OpenAI dynamic client_id."
      }
    }
  }

  if (hasError) {
    const desc = callback.searchParams.get("error_description")?.trim() || undefined
    return {
      ok: true,
      callback: {
        kind: "error",
        error: errors[0]!,
        ...(desc ? { errorDescription: desc } : {}),
        rawUrl: callback.toString()
      }
    }
  }

  const iss = callback.searchParams.get("iss")?.trim() || undefined
  return {
    ok: true,
    callback: {
      kind: "code",
      code: codes[0]!,
      ...(clientId ? { clientId } : {}),
      ...(iss ? { issuer: iss } : {}),
      rawUrl: callback.toString()
    }
  }
}

// ---- Strict SSRF-Safe Provider Base URL Validation & Secret Redaction (#27, #28) ----
// Re-exported verbatim from zero-dependency `src/shared/provider-security.ts` so both
// control-plane code and standalone Node 24 sandbox modules share one implementation.

export {
  buildSanitizedChildEnv,
  redactProviderSecrets,
  sanitizeProviderShortText,
  SENSITIVE_PROVIDER_ENV_KEYS,
  stripSensitiveProviderEnv,
  validateAwsRegion,
  validateGcpLocation,
  validateGcpProject,
  validateProviderBaseUrl,
  validateUpstreamModelId,
  type ValidateProviderBaseUrlResult,
  type ValidateProviderFieldResult
}

export const sanitizeProviderModels = (
  models: ReadonlyArray<ProviderModelInfo>,
  maxCount = 32
): Array<ProviderModelInfo> => sanitizeProviderModelsCore(models, maxCount)

export const defaultHarnessForProvider = (
  provider: ProviderKind
): "oa-worker" | "claude-code" | "codex-app-server" | "gemini-acp" => {
  switch (provider) {
    case "anthropic":
      return "claude-code"
    case "openai":
      return "codex-app-server"
    case "google":
      return "gemini-acp"
    case "openagents":
      return "oa-worker"
  }
}

export const formatHarnessLabel = (harness: string): string => {
  switch (harness) {
    case "auto":
      return "Auto (recommended)"
    case "oa-worker":
      return "oa-worker"
    case "claude-code":
      return "Claude Code"
    case "codex-app-server":
      return "Codex App Server"
    case "gemini-acp":
      return "Gemini ACP"
    case "antigravity-acp":
      return "Antigravity ACP"
    case "acp":
      return "Generic ACP"
    default:
      return harness
  }
}

export const formatShortModelName = (modelId: string): string => {
  const trimmed = modelId.trim()
  if (trimmed.length === 0) return "gemini-4-neon"
  const slash = trimmed.indexOf("/")
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed
}
