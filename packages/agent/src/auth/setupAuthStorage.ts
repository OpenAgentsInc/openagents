/**
 * Hardened BYOK vault, preferences I/O, secret scrubbing, and runtime health probes
 * for `SetupAuthControlAdapter` (`#15120`, Epic `#15128`).
 *
 * Pure Effect v4 (`0` interior `Effect.run*`, `0` raw timers, `0` `new Promise`).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  type AuthCustomProbeRequest,
  type AuthCustomProbeResponse,
  type AuthProviderDescriptor,
  SetupAuthControlError,
  type SetupActiveMode,
  type SetupPreferencesPatch,
  type SetupPreferencesSnapshot,
  type SetupRuntimeCheckResponse
} from "../protocol/setupAuthSchemas.ts"
import {
  CustomProviderConfig,
  CustomProvidersFile,
  normalizeProviderId,
  readCustomProviders
} from "../psionic-engine/providers/customProviderRegistry.ts"
import { scrubWireSecretsAndMnemonics } from "./bip39Scrub.ts"
import {
  AuthMeJson,
  REFRESH_LEAD_MS,
  atomicWriteSecretFileSync,
  clearStoredOpenAgentsAuth,
  decodeAndValidateAuthTokenPayload,
  extractAuthApiError,
  fetchAuthText,
  httpAuthFailureMessage,
  mirrorSecretToMacOsKeychain,
  readStoredOpenAgentsAuth,
  resolveOpenAgentsGrantHorizon,
  resolveOpenAgentsOrigin,
  saveStoredOpenAgentsAuth,
  validateOpenAgentsInferenceOrigin,
  type KeychainStdinRunner,
  type OpenAgentsStoredAuth
} from "./openagentsAuthCore.ts"

export const PSIONIC_BYOK_KEYCHAIN_SERVICE = "com.openagents.psionic-code.byok" as const
export const CUSTOM_PROBE_TIMEOUT_MS = 3_500

export const OPENAGENTS_DEFAULT_CLOUD_MODELS: ReadonlyArray<string> = [
  "google/gemini-4-neon",
  "google/gemini-4-carbon",
  "google/gemini-helium"
]

export interface BuiltinByokProviderSpec {
  readonly id: string
  readonly label: string
  readonly envVarName: string
  readonly baseUrl: string
  readonly protocol: "openai" | "anthropic"
  readonly defaultModel: string
  readonly models: ReadonlyArray<string>
}

export const BUILTIN_BYOK_SPECS: ReadonlyArray<BuiltinByokProviderSpec> = [
  {
    id: "anthropic",
    label: "Anthropic",
    envVarName: "ANTHROPIC_API_KEY",
    baseUrl: "https://api.anthropic.com/v1",
    protocol: "anthropic",
    defaultModel: "claude-sonnet-4-5",
    models: ["claude-sonnet-4-5", "claude-opus-4-1"]
  },
  {
    id: "openai",
    label: "OpenAI",
    envVarName: "OPENAI_API_KEY",
    baseUrl: "https://api.openai.com/v1",
    protocol: "openai",
    defaultModel: "gpt-4o",
    models: ["gpt-4o", "gpt-4o-mini", "o3-mini"]
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    envVarName: "OPENROUTER_API_KEY",
    baseUrl: "https://openrouter.ai/api/v1",
    protocol: "openai",
    defaultModel: "anthropic/claude-sonnet-4",
    models: ["anthropic/claude-sonnet-4", "deepseek/deepseek-chat"]
  },
  {
    id: "fireworks",
    label: "Fireworks",
    envVarName: "FIREWORKS_API_KEY",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    protocol: "openai",
    defaultModel: "accounts/fireworks/models/deepseek-v3p1",
    models: ["accounts/fireworks/models/deepseek-v3p1"]
  }
]

export const ByokVaultEntry = Schema.Struct({
  apiKey: Schema.String,
  baseUrl: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  updatedAtMs: Schema.Number
})
export type ByokVaultEntry = typeof ByokVaultEntry.Type

const ByokVaultFile = Schema.Struct({
  version: Schema.Literal(1),
  credentials: Schema.Record(Schema.String, ByokVaultEntry)
})
const ByokVaultFileJson = Schema.fromJsonString(ByokVaultFile)

export function scrubAuthSecrets(
  input: string,
  explicitSecrets: ReadonlyArray<string | undefined> = []
): string {
  return scrubWireSecretsAndMnemonics(input, explicitSecrets)
}

export function resolvePreferencesPath(homeDir: string): string {
  return path.join(homeDir, ".openagents", "psionic-code", "preferences.json")
}

export function resolveByokVaultPath(homeDir: string): string {
  return path.join(homeDir, ".openagents", "psionic-code", "byok-vault.json")
}

export function resolveProvidersFilePath(homeDir: string): string {
  return path.join(homeDir, ".openagents", "psionic-code", "providers.json")
}

export function statFileToken(filePath: string): string {
  try {
    const st = fs.statSync(filePath)
    return `${st.mtimeMs}:${st.size}`
  } catch (err) {
    void err
    return "0:0"
  }
}

export function readByokVaultMap(homeDir: string): Record<string, ByokVaultEntry> {
  const vaultPath = resolveByokVaultPath(homeDir)
  try {
    const raw = fs.readFileSync(vaultPath, "utf8")
    const decoded = Schema.decodeOption(ByokVaultFileJson)(raw)
    if (Option.isSome(decoded)) {
      return { ...decoded.value.credentials }
    }
  } catch (err) {
    void err
  }
  return {}
}

export function writeByokVaultMap(
  homeDir: string,
  credentials: Readonly<Record<string, ByokVaultEntry>>,
  options?: {
    readonly keychainMirror?: boolean | KeychainStdinRunner | undefined
    readonly platform?: NodeJS.Platform | undefined
    readonly changedAccount?: string | undefined
    readonly changedSecret?: string | undefined
  }
): void {
  const vaultPath = resolveByokVaultPath(homeDir)
  const payload = `${JSON.stringify({ version: 1, credentials }, null, 2)}\n`
  atomicWriteSecretFileSync(vaultPath, payload)

  if (options?.changedAccount && options.changedSecret !== undefined) {
    const env = typeof process === "object" ? process.env : {}
    const shouldMirror =
      typeof options.keychainMirror === "function" ||
      options.keychainMirror === true ||
      (options.keychainMirror !== false &&
        !env["VITEST"] &&
        env["PSIONIC_DISABLE_KEYCHAIN"] !== "1" &&
        (options.platform ?? process.platform) === "darwin" &&
        path.resolve(homeDir) === path.resolve(os.homedir()))
    if (shouldMirror) {
      const customRunner =
        typeof options.keychainMirror === "function" ? options.keychainMirror : undefined
      mirrorSecretToMacOsKeychain(
        {
          service: PSIONIC_BYOK_KEYCHAIN_SERVICE,
          account: options.changedAccount,
          secret: options.changedSecret
        },
        {
          ...(customRunner ? { runner: customRunner } : {}),
          ...(options.platform ? { platform: options.platform } : {})
        }
      )
    }
  }
}

export function upsertCustomProviderSecureSync(
  input: CustomProviderConfig,
  homeDir: string = os.homedir()
): void {
  const normalizedId = normalizeProviderId(input.id)
  if (normalizedId.length === 0) {
    throw new Error("Provider id must contain at least one alphanumeric character.")
  }
  const normalizedBaseUrl = input.baseUrl.trim().replace(/\/+$/, "")
  if (!/^https?:\/\//i.test(normalizedBaseUrl)) {
    throw new Error(
      `Provider baseUrl must start with http:// or https:// (got '${input.baseUrl}').`
    )
  }
  const normalized = Schema.decodeSync(CustomProviderConfig)({
    ...input,
    id: normalizedId,
    baseUrl: normalizedBaseUrl,
    ...(input.apiKey !== undefined ? { apiKey: input.apiKey.trim() } : {})
  })
  const existing = readCustomProviders(homeDir)
  const next: Array<CustomProviderConfig> = []
  let replaced = false
  for (const item of existing) {
    if (normalizeProviderId(item.id) === normalizedId) {
      next.push(normalized)
      replaced = true
    } else {
      next.push(item)
    }
  }
  if (!replaced) {
    next.push(normalized)
  }
  const payload = Schema.decodeSync(CustomProvidersFile)({
    version: 1,
    providers: next
  })
  atomicWriteSecretFileSync(
    resolveProvidersFilePath(homeDir),
    `${JSON.stringify(payload, null, 2)}\n`
  )
}

export function removeCustomProviderSecureSync(
  providerId: string,
  homeDir: string = os.homedir()
): boolean {
  const normalizedId = normalizeProviderId(providerId)
  const existing = readCustomProviders(homeDir)
  const filtered = existing.filter((p) => normalizeProviderId(p.id) !== normalizedId)
  if (filtered.length === existing.length) return false
  const payload = Schema.decodeSync(CustomProvidersFile)({
    version: 1,
    providers: filtered
  })
  atomicWriteSecretFileSync(
    resolveProvidersFilePath(homeDir),
    `${JSON.stringify(payload, null, 2)}\n`
  )
  return true
}

export function isCloudProviderAlias(provider: string | null | undefined): boolean {
  if (!provider) return false
  const clean = provider.trim().toLowerCase()
  return clean === "openagents" || clean === "openagents-cloud" || clean === "cloud"
}

export function isLocalProviderAlias(provider: string | null | undefined): boolean {
  if (!provider) return false
  const clean = provider.trim().toLowerCase()
  return (
    clean === "local" ||
    clean === "local-zeratul" ||
    clean === "psionic" ||
    clean === "psionic-local"
  )
}

export function normalizeOpenAiModelsUrl(rawBaseUrl: string): string {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, "")
  if (trimmed.endsWith("/models")) return trimmed
  if (trimmed.endsWith("/v1")) return `${trimmed}/models`
  return `${trimmed}/v1/models`
}

export function extractModelIdsFromJson(text: string): ReadonlyArray<string> {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== "object") return []
    const rec = parsed as Record<string, unknown>
    const list = Array.isArray(rec["data"])
      ? rec["data"]
      : Array.isArray(rec["models"])
        ? rec["models"]
        : []
    const ids: Array<string> = []
    for (const item of list) {
      if (typeof item === "string" && item.trim().length > 0) {
        ids.push(item.trim())
      } else if (item && typeof item === "object" && !Array.isArray(item)) {
        const obj = item as Record<string, unknown>
        const rawId = obj["id"] ?? obj["name"]
        if (typeof rawId === "string" && rawId.trim().length > 0) {
          ids.push(rawId.trim())
        }
      }
    }
    return [...new Set(ids)]
  } catch (err) {
    void err
    return []
  }
}

export function readRawPreferencesRecord(homeDir: string): {
  readonly record: Record<string, unknown>
  readonly mtimeMs: number | null
} {
  const filePath = resolvePreferencesPath(homeDir)
  let mtimeMs: number | null = null
  try {
    mtimeMs = fs.statSync(filePath).mtimeMs
  } catch (err) {
    void err
    return { record: {}, mtimeMs: null }
  }
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { record: { ...(parsed as Record<string, unknown>) }, mtimeMs }
    }
  } catch (err) {
    void err
  }
  return { record: {}, mtimeMs }
}

export function derivePreferencesSnapshot(
  rec: Readonly<Record<string, unknown>>,
  mtimeMs: number | null
): SetupPreferencesSnapshot {
  const rawMode = typeof rec["mode"] === "string" ? rec["mode"].trim().toLowerCase() : undefined
  const provider =
    typeof rec["provider"] === "string" && rec["provider"].trim().length > 0
      ? rec["provider"].trim()
      : null
  const model =
    typeof rec["model"] === "string" && rec["model"].trim().length > 0
      ? rec["model"].trim()
      : null
  const hybridOffload = rec["hybridOffload"] === true
  const onboardingCompleted =
    typeof rec["onboardingCompleted"] === "boolean" ? rec["onboardingCompleted"] : undefined
  const firstRunSkipped =
    typeof rec["firstRunSkipped"] === "boolean" ? rec["firstRunSkipped"] : undefined
  const permissionMode =
    typeof rec["permissionMode"] === "string" && rec["permissionMode"].trim().length > 0
      ? rec["permissionMode"].trim()
      : "bypassPermissions"

  let mode: SetupActiveMode | undefined
  if (rawMode === "hybrid" || (hybridOffload && rawMode === "auto")) {
    mode = "hybrid"
  } else if (rawMode === "byok") {
    mode = "byok"
  } else if (rawMode === "local") {
    mode = "local"
  } else if (rawMode === "cloud") {
    if (provider && !isCloudProviderAlias(provider) && !isLocalProviderAlias(provider)) {
      mode = "byok"
    } else {
      mode = "cloud"
    }
  }

  return {
    ...(mode !== undefined ? { mode } : {}),
    provider,
    model,
    ...(onboardingCompleted !== undefined ? { onboardingCompleted } : {}),
    ...(firstRunSkipped !== undefined ? { firstRunSkipped } : {}),
    hybridOffload,
    permissionMode,
    mtimeMs
  }
}

export function writePreferencesPatchSync(
  homeDir: string,
  patch: SetupPreferencesPatch
): SetupPreferencesSnapshot {
  const filePath = resolvePreferencesPath(homeDir)
  const { record } = readRawPreferencesRecord(homeDir)
  const next: Record<string, unknown> = { ...record }

  if (patch.mode !== undefined) {
    if (patch.mode === "none") {
      delete next["mode"]
      delete next["hybridOffload"]
    } else if (patch.mode === "hybrid") {
      next["mode"] = "auto"
      next["hybridOffload"] = true
    } else if (patch.mode === "byok") {
      next["mode"] = "cloud"
      next["hybridOffload"] = false
    } else {
      next["mode"] = patch.mode
      if (patch.hybridOffload === undefined) {
        next["hybridOffload"] = false
      }
    }
  }
  if (patch.hybridOffload !== undefined) {
    next["hybridOffload"] = patch.hybridOffload
  }
  if (patch.provider !== undefined) {
    if (patch.provider === null || patch.provider.trim().length === 0) {
      delete next["provider"]
    } else {
      next["provider"] = patch.provider.trim()
    }
  }
  if (patch.model !== undefined) {
    if (patch.model === null || patch.model.trim().length === 0) {
      delete next["model"]
    } else {
      next["model"] = patch.model.trim()
      next["modelDefaultEpoch"] = 3
    }
  }
  if (patch.onboardingCompleted !== undefined) {
    next["onboardingCompleted"] = patch.onboardingCompleted
  }
  if (patch.firstRunSkipped !== undefined) {
    next["firstRunSkipped"] = patch.firstRunSkipped
  }
  if (next["permissionMode"] !== undefined && typeof next["permissionMode"] !== "string") {
    delete next["permissionMode"]
  }

  atomicWriteSecretFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`)
  const mtimeMs = fs.statSync(filePath).mtimeMs
  return derivePreferencesSnapshot(next, mtimeMs)
}

export interface CachedCloudAccountSummary {
  readonly accountKey: string
  readonly email: string | null
  readonly balanceUsdMicros: number | null
  readonly starterCreditEligible: boolean
}

export function resolveActiveCloudAuthRaw(
  homeDir: string,
  env: Readonly<Record<string, string | undefined>>
): OpenAgentsStoredAuth | undefined {
  const envTok = env["OPENAGENTS_TOKEN"]?.trim() || env["OPENAGENTS_API_KEY"]?.trim()
  if (envTok) {
    return {
      origin: resolveOpenAgentsOrigin(env),
      accountId: "env",
      email: "",
      label: "Environment Token",
      accessToken: envTok,
      authKind: "api-key"
    }
  }
  return readStoredOpenAgentsAuth(homeDir)
}

export async function executeCloudRuntimeCheck(input: {
  readonly homeDir: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly fetchImpl: typeof fetch
  readonly nowMs: number
  readonly requestedModel?: string | undefined
  readonly keychainMirror?: boolean | KeychainStdinRunner | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly onSummaryUpdated: (summary: CachedCloudAccountSummary) => void
}): Promise<SetupRuntimeCheckResponse> {
  const { homeDir, env, fetchImpl, nowMs } = input
  const modelId = input.requestedModel?.trim() || "google/gemini-4-neon"
  let active = resolveActiveCloudAuthRaw(homeDir, env)

  if (!active) {
    return {
      ok: false,
      provider: "openagents-cloud",
      model: input.requestedModel ?? null,
      source: "cloud",
      code: "not_configured",
      message: "OpenAgents Cloud is not signed in.",
      detail: null,
      suggestedActions: ["reauth_cloud", "quickstart_local", "use_api_key"]
    }
  }

  const originCheck = validateOpenAgentsInferenceOrigin(active.origin, env)
  if (!originCheck.ok) {
    return {
      ok: false,
      provider: "openagents-cloud",
      model: modelId,
      source: "cloud",
      code: "cloud_refresh_failed",
      message: "Rejected untrusted OpenAgents Cloud inference origin.",
      detail: scrubAuthSecrets(originCheck.message, [active.accessToken, active.refreshToken]),
      suggestedActions: ["reauth_cloud", "switch_local"]
    }
  }

  const horizon = resolveOpenAgentsGrantHorizon(active, nowMs)
  if (horizon.grantExpiresAtMs !== null && horizon.grantExpiresAtMs <= nowMs) {
    return {
      ok: false,
      provider: "openagents-cloud",
      model: modelId,
      source: "cloud",
      code: "cloud_token_expired",
      message: "Your OpenAgents Cloud login grant has expired.",
      detail: "Refresh horizon elapsed; log in again to continue.",
      suggestedActions: ["reauth_cloud", "use_api_key", "switch_local"]
    }
  }

  let refreshedAlready = false
  const attemptRefresh = async (
    current: OpenAgentsStoredAuth
  ): Promise<
    | { readonly ok: true; readonly auth: OpenAgentsStoredAuth }
    | { readonly ok: false; readonly response: SetupRuntimeCheckResponse }
  > => {
    if (!current.refreshToken) {
      return {
        ok: false,
        response: {
          ok: false,
          provider: "openagents-cloud",
          model: modelId,
          source: "cloud",
          code: "cloud_token_expired",
          message: "OpenAgents Cloud access token expired.",
          detail: "No refresh token is available; log in again.",
          suggestedActions: ["reauth_cloud", "use_api_key", "switch_local"]
        }
      }
    }

    const refRes = await fetchAuthText(
      `${originCheck.origin}/api/auth/refresh`,
      {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ refresh_token: current.refreshToken })
      },
      fetchImpl,
      8_000
    )

    if (refRes.status < 200 || refRes.status >= 300) {
      if (refRes.status === 401 || refRes.status === 403) {
        clearStoredOpenAgentsAuth(homeDir)
      }
      const errDetail = extractAuthApiError(
        refRes.text,
        httpAuthFailureMessage("Token refresh failed", refRes)
      )
      return {
        ok: false,
        response: {
          ok: false,
          provider: "openagents-cloud",
          model: modelId,
          source: "cloud",
          code: "cloud_refresh_failed",
          message: "OpenAgents Cloud session expired and could not be refreshed.",
          detail: scrubAuthSecrets(errDetail, [current.accessToken, current.refreshToken]),
          suggestedActions: ["reauth_cloud", "switch_local", "use_api_key"]
        }
      }
    }

    const decoded = decodeAndValidateAuthTokenPayload(
      refRes.text,
      originCheck.origin,
      current.email,
      { env, nowMs }
    )
    if (!decoded.ok) {
      return {
        ok: false,
        response: {
          ok: false,
          provider: "openagents-cloud",
          model: modelId,
          source: "cloud",
          code: "cloud_refresh_failed",
          message:
            decoded.code === "untrusted_inference_host"
              ? "Rejected untrusted inference host in OpenAgents refresh response."
              : "OpenAgents Cloud returned an invalid refresh payload.",
          detail: scrubAuthSecrets(decoded.message, [current.accessToken, current.refreshToken]),
          suggestedActions: ["reauth_cloud", "switch_local"]
        }
      }
    }

    const merged: OpenAgentsStoredAuth = {
      ...decoded.auth,
      accountId: decoded.auth.accountId || current.accountId,
      email: decoded.auth.email || current.email,
      label: decoded.auth.label || current.label,
      refreshToken: decoded.auth.refreshToken ?? current.refreshToken
    }
    saveStoredOpenAgentsAuth(merged, homeDir, {
      nowMs,
      ...(input.keychainMirror !== undefined ? { keychainMirror: input.keychainMirror } : {}),
      ...(input.platform !== undefined ? { platform: input.platform } : {})
    })
    return { ok: true, auth: merged }
  }

  if (
    active.authKind === "workos" &&
    active.expiresAtMs !== undefined &&
    active.expiresAtMs <= nowMs + REFRESH_LEAD_MS
  ) {
    refreshedAlready = true
    const refOutcome = await attemptRefresh(active)
    if (!refOutcome.ok) return refOutcome.response
    active = refOutcome.auth
  }

  const probeMe = (tok: string, targetOrigin: string) =>
    fetchAuthText(
      `${targetOrigin}/api/auth/me`,
      {
        method: "GET",
        headers: { accept: "application/json", authorization: `Bearer ${tok}` }
      },
      fetchImpl,
      6_000
    )

  let meRes = await probeMe(active.accessToken, active.origin)
  if (
    (meRes.status === 401 || meRes.status === 403) &&
    active.authKind === "workos" &&
    !refreshedAlready &&
    active.refreshToken
  ) {
    const refOutcome = await attemptRefresh(active)
    if (!refOutcome.ok) return refOutcome.response
    active = refOutcome.auth
    meRes = await probeMe(active.accessToken, active.origin)
  }

  if (meRes.status === 401 || meRes.status === 403) {
    return {
      ok: false,
      provider: "openagents-cloud",
      model: modelId,
      source: "cloud",
      code: "cloud_token_expired",
      message: "OpenAgents Cloud credentials were rejected.",
      detail: "HTTP 401 from /api/auth/me",
      suggestedActions: ["reauth_cloud", "use_api_key", "switch_local"]
    }
  }

  if (meRes.status < 200 || meRes.status >= 300) {
    return {
      ok: false,
      provider: "openagents-cloud",
      model: modelId,
      source: "cloud",
      code: "cloud_refresh_failed",
      message: "Could not verify OpenAgents Cloud session.",
      detail: scrubAuthSecrets(httpAuthFailureMessage("Account verification failed", meRes), [
        active.accessToken,
        active.refreshToken
      ]),
      suggestedActions: ["reauth_cloud", "switch_local"]
    }
  }

  const decodedMe = Schema.decodeOption(AuthMeJson)(meRes.text)
  if (Option.isSome(decodedMe)) {
    const me = decodedMe.value
    if (me.authenticated === false || me.signedIn === false) {
      return {
        ok: false,
        provider: "openagents-cloud",
        model: modelId,
        source: "cloud",
        code: "cloud_token_expired",
        message: "OpenAgents Cloud session is no longer signed in.",
        detail: null,
        suggestedActions: ["reauth_cloud", "use_api_key", "switch_local"]
      }
    }
    const rawMicros = me.credits?.balanceUsdMicros ?? me.usd_credits_micros
    const balanceUsdMicros =
      typeof rawMicros === "number" && Number.isFinite(rawMicros) ? rawMicros : null
    const email = me.principal?.email ?? me.user?.email ?? me.email ?? (active.email || null)
    input.onSummaryUpdated({
      accountKey: `${active.origin}::${active.accountId}`,
      email: email && email.trim().length > 0 ? email.trim() : null,
      balanceUsdMicros,
      starterCreditEligible: balanceUsdMicros === 0
    })
    if (balanceUsdMicros !== null && balanceUsdMicros <= 0) {
      return {
        ok: false,
        provider: "openagents-cloud",
        model: modelId,
        source: "cloud",
        code: "cloud_credits_exhausted",
        message: "OpenAgents Cloud credits are exhausted ($0.00).",
        detail: "Add USD credits or switch to local Zeratul.",
        suggestedActions: ["switch_local", "use_api_key", "pick_provider"]
      }
    }
  }

  return {
    ok: true,
    provider: "openagents-cloud",
    model: modelId,
    source: "cloud",
    code: "ok",
    message: "OpenAgents Cloud is ready.",
    detail: null,
    suggestedActions: []
  }
}

export async function executeProviderRuntimeCheck(input: {
  readonly cleanId: string
  readonly requestedModel?: string | undefined
  readonly homeDir: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly fetchImpl: typeof fetch
}): Promise<SetupRuntimeCheckResponse> {
  const { cleanId, homeDir, env, fetchImpl } = input
  const vault = readByokVaultMap(homeDir)
  const vaultEntry = vault[cleanId]
  const builtin = BUILTIN_BYOK_SPECS.find((s) => s.id === cleanId)
  const customEntry = readCustomProviders(homeDir).find(
    (cp) => normalizeProviderId(cp.id) === cleanId && cp.enabled !== false
  )

  if (cleanId === "google") {
    const oaOrigin = resolveOpenAgentsOrigin(env)
    const originCheck = validateOpenAgentsInferenceOrigin(oaOrigin, env)
    if (!originCheck.ok) {
      return {
        ok: false,
        provider: "google",
        model: input.requestedModel ?? "google/gemini-4-neon",
        source: "byok",
        code: "byok_key_invalid",
        message: "Rejected untrusted OpenAgents gateway origin for Google Gemini.",
        detail: scrubAuthSecrets(originCheck.message),
        suggestedActions: ["reauth_cloud", "use_api_key"]
      }
    }
    const cloudAuth = resolveActiveCloudAuthRaw(homeDir, env)
    const googleGatewayKey = vaultEntry?.apiKey?.trim() || cloudAuth?.accessToken?.trim()
    if (!googleGatewayKey) {
      return {
        ok: false,
        provider: "google",
        model: input.requestedModel ?? "google/gemini-4-neon",
        source: "byok",
        code: "not_configured",
        message: "Sign in to OpenAgents Cloud or add an OpenAgents API key for Gemini.",
        detail: null,
        suggestedActions: ["reauth_cloud", "use_api_key", "pick_provider"]
      }
    }
    const res = await fetchAuthText(
      `${originCheck.origin}/api/v1/models`,
      {
        method: "GET",
        headers: { accept: "application/json", authorization: `Bearer ${googleGatewayKey}` }
      },
      fetchImpl,
      CUSTOM_PROBE_TIMEOUT_MS
    )
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        provider: "google",
        model: input.requestedModel ?? "google/gemini-4-neon",
        source: "byok",
        code: "byok_key_invalid",
        message: "OpenAgents gateway rejected the credential for Google Gemini.",
        detail: `HTTP ${res.status}`,
        suggestedActions: ["reauth_cloud", "use_api_key", "pick_provider"]
      }
    }
    if (res.status < 200 || res.status >= 300) {
      return {
        ok: false,
        provider: "google",
        model: input.requestedModel ?? "google/gemini-4-neon",
        source: "byok",
        code: "custom_endpoint_unreachable",
        message: "Could not reach OpenAgents Gemini gateway.",
        detail: scrubAuthSecrets(httpAuthFailureMessage("Gateway probe failed", res), [
          googleGatewayKey
        ]),
        suggestedActions: ["reauth_cloud", "switch_local"]
      }
    }
    return {
      ok: true,
      provider: "google",
      model: input.requestedModel ?? vaultEntry?.model ?? "google/gemini-4-neon",
      source: "byok",
      code: "ok",
      message: "Google Gemini via OpenAgents gateway is ready.",
      detail: null,
      suggestedActions: []
    }
  }

  const isCustom = !builtin
  const source = isCustom ? ("custom" as const) : ("byok" as const)
  const baseUrl =
    vaultEntry?.baseUrl?.trim() || customEntry?.baseUrl?.trim() || builtin?.baseUrl || ""
  const apiKey =
    vaultEntry?.apiKey?.trim() ||
    customEntry?.apiKey?.trim() ||
    (customEntry?.apiKeyEnv ? env[customEntry.apiKeyEnv]?.trim() : undefined) ||
    (builtin ? env[builtin.envVarName]?.trim() : undefined)
  const resolvedModel =
    input.requestedModel?.trim() ||
    vaultEntry?.model?.trim() ||
    customEntry?.models?.[0]?.id?.trim() ||
    builtin?.defaultModel ||
    null

  if (!baseUrl) {
    return {
      ok: false,
      provider: cleanId,
      model: resolvedModel,
      source,
      code: "not_configured",
      message: `Provider "${cleanId}" is not configured.`,
      detail: null,
      suggestedActions: ["use_api_key", "pick_provider"]
    }
  }

  const isLoopbackCustom =
    baseUrl.startsWith("http://127.0.0.1:") ||
    baseUrl.startsWith("http://localhost:") ||
    baseUrl.startsWith("http://[::1]:")

  if (!apiKey && !isLoopbackCustom) {
    return {
      ok: false,
      provider: cleanId,
      model: resolvedModel,
      source,
      code: "not_configured",
      message: `No API key configured for "${cleanId}".`,
      detail: null,
      suggestedActions: ["use_api_key", "pick_provider"]
    }
  }

  const protocol =
    customEntry?.protocol === "anthropic" || builtin?.protocol === "anthropic"
      ? "anthropic"
      : "openai"
  const probeUrl = normalizeOpenAiModelsUrl(baseUrl)
  const headers: Record<string, string> = { accept: "application/json" }
  if (protocol === "anthropic") {
    if (apiKey) headers["x-api-key"] = apiKey
    headers["anthropic-version"] = "2023-06-01"
  } else if (apiKey) {
    headers["authorization"] = `Bearer ${apiKey}`
  }

  const res = await fetchAuthText(
    probeUrl,
    { method: "GET", headers },
    fetchImpl,
    CUSTOM_PROBE_TIMEOUT_MS
  )

  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      provider: cleanId,
      model: resolvedModel,
      source,
      code: "byok_key_invalid",
      message: `Provider "${cleanId}" rejected the API key.`,
      detail: `HTTP ${res.status}`,
      suggestedActions: ["use_api_key", "pick_provider", "reauth_cloud"]
    }
  }

  if (res.status < 200 || res.status >= 300) {
    return {
      ok: false,
      provider: cleanId,
      model: resolvedModel,
      source,
      code: isCustom || res.status === 0 ? "custom_endpoint_unreachable" : "byok_key_invalid",
      message:
        res.status === 0
          ? `Could not reach endpoint for "${cleanId}".`
          : `Provider "${cleanId}" returned HTTP ${res.status}.`,
      detail: scrubAuthSecrets(httpAuthFailureMessage("Provider check failed", res), [apiKey]),
      suggestedActions: isCustom
        ? ["pick_provider", "quickstart_local"]
        : ["use_api_key", "pick_provider"]
    }
  }

  const models = extractModelIdsFromJson(res.text)
  return {
    ok: true,
    provider: cleanId,
    model: resolvedModel ?? models[0] ?? null,
    source,
    code: "ok",
    message: `Provider "${cleanId}" is ready.`,
    detail: null,
    suggestedActions: []
  }
}

export const probeOpenAiCustomEndpointEffect = (
  input: AuthCustomProbeRequest,
  fetchImpl: typeof fetch
): Effect.Effect<AuthCustomProbeResponse, SetupAuthControlError> =>
  Effect.gen(function* () {
    const cleanBase = input.baseUrl.trim().replace(/\/+$/, "")
    if (!cleanBase) {
      return {
        reachable: false,
        models: [],
        selectedModel: null,
        needsModelInput: false,
        error: "Endpoint URL cannot be empty."
      }
    }
    let parsed: URL
    try {
      parsed = new URL(cleanBase)
    } catch (err) {
      void err
      return {
        reachable: false,
        models: [],
        selectedModel: null,
        needsModelInput: false,
        error: "Malformed endpoint URL."
      }
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        reachable: false,
        models: [],
        selectedModel: null,
        needsModelInput: false,
        error: "Endpoint URL must use http:// or https://."
      }
    }

    const apiKey = input.apiKey?.trim()
    const probeUrl = normalizeOpenAiModelsUrl(cleanBase)
    const headers: Record<string, string> = { accept: "application/json" }
    if (apiKey) {
      headers["authorization"] = `Bearer ${apiKey}`
    }

    const res = yield* Effect.tryPromise({
      try: () =>
        fetchAuthText(probeUrl, { method: "GET", headers }, fetchImpl, CUSTOM_PROBE_TIMEOUT_MS),
      catch: (err) =>
        new SetupAuthControlError({
          code: "custom_probe_failed",
          message: scrubAuthSecrets(err instanceof Error ? err.message : String(err), [apiKey]),
          status: 502
        })
    })

    if (res.status === 0 || res.status >= 500) {
      return {
        reachable: false,
        models: [],
        selectedModel: null,
        needsModelInput: false,
        error: scrubAuthSecrets(httpAuthFailureMessage("Could not reach endpoint", res), [apiKey])
      }
    }
    if (res.status === 401 || res.status === 403) {
      return {
        reachable: false,
        models: [],
        selectedModel: null,
        needsModelInput: false,
        error: `Endpoint rejected credentials (HTTP ${res.status}).`
      }
    }
    if (res.status >= 200 && res.status < 300) {
      const models = extractModelIdsFromJson(res.text)
      if (models.length > 0) {
        return {
          reachable: true,
          models,
          selectedModel: models[0]!,
          needsModelInput: false,
          error: null
        }
      }
      return {
        reachable: true,
        models: [],
        selectedModel: null,
        needsModelInput: true,
        error: null
      }
    }
    if (res.status === 404 || res.status === 405) {
      return {
        reachable: true,
        models: [],
        selectedModel: null,
        needsModelInput: true,
        error: null
      }
    }
    return {
      reachable: false,
      models: [],
      selectedModel: null,
      needsModelInput: false,
      error: `Endpoint returned HTTP ${res.status}.`
    }
  })

export interface DetectedAcpDelegateDescriptor {
  readonly id: string
  readonly label: string
  readonly configured: boolean
  readonly defaultModel?: string | undefined
  readonly models?: ReadonlyArray<string> | undefined
}

export function listConfiguredByokProvidersSync(
  homeDir: string,
  env: Readonly<Record<string, string | undefined>>
): ReadonlyArray<string> {
  const vault = readByokVaultMap(homeDir)
  const configured = new Set<string>()

  for (const [id, entry] of Object.entries(vault)) {
    if (entry.apiKey.trim().length > 0 || Boolean(entry.baseUrl?.trim())) {
      configured.add(normalizeProviderId(id))
    }
  }
  for (const spec of BUILTIN_BYOK_SPECS) {
    if (env[spec.envVarName]?.trim()) {
      configured.add(spec.id)
    }
  }
  for (const cp of readCustomProviders(homeDir)) {
    if (cp.enabled === false) continue
    const hasKey =
      Boolean(cp.apiKey?.trim()) ||
      Boolean(cp.apiKeyEnv && env[cp.apiKeyEnv]?.trim()) ||
      cp.baseUrl.startsWith("http://127.0.0.1:") ||
      cp.baseUrl.startsWith("http://localhost:")
    if (hasKey) {
      configured.add(normalizeProviderId(cp.id))
    }
  }
  return [...configured].sort()
}

export function buildAuthProviderDescriptors(input: {
  readonly cloudSignedIn: boolean
  readonly configuredByok: ReadonlyArray<string>
  readonly localConfigured: boolean
  readonly delegates: ReadonlyArray<DetectedAcpDelegateDescriptor>
}): ReadonlyArray<AuthProviderDescriptor> {
  const byokSet = new Set(input.configuredByok)
  return [
    {
      id: "openagents-cloud",
      label: "OpenAgents Cloud",
      kind: "cloud",
      recommended: true,
      configured: input.cloudSignedIn,
      authMethods: ["browser_pkce", "google", "apple", "device_code", "magic_code", "api_key"],
      defaultModel: "google/gemini-4-neon",
      models: OPENAGENTS_DEFAULT_CLOUD_MODELS,
      envVarName: "OPENAGENTS_API_KEY",
      baseUrlConfigurable: false
    },
    {
      id: "local-zeratul",
      label: "Local 3-Tier Zeratul",
      kind: "local",
      recommended: false,
      configured: input.localConfigured,
      authMethods: ["local_quickstart"],
      defaultModel: "psionic/zeratul",
      models: ["psionic/zeratul"],
      envVarName: null,
      baseUrlConfigurable: false
    },
    ...BUILTIN_BYOK_SPECS.map(
      (spec): AuthProviderDescriptor => ({
        id: spec.id,
        label: spec.label,
        kind: "byok",
        recommended: false,
        configured: byokSet.has(spec.id),
        authMethods: ["api_key"],
        defaultModel: spec.defaultModel,
        models: spec.models,
        envVarName: spec.envVarName,
        baseUrlConfigurable: true
      })
    ),
    {
      id: "google",
      label: "Google Gemini (OpenAgents Gateway)",
      kind: "byok",
      recommended: false,
      configured: input.cloudSignedIn || byokSet.has("google"),
      authMethods: ["browser_pkce", "google", "api_key"],
      defaultModel: "google/gemini-4-neon",
      models: OPENAGENTS_DEFAULT_CLOUD_MODELS,
      envVarName: "OPENAGENTS_API_KEY",
      baseUrlConfigurable: false
    },
    {
      id: "custom-openai",
      label: "Custom OpenAI Endpoint",
      kind: "custom",
      recommended: false,
      configured:
        byokSet.has("custom-openai") ||
        input.configuredByok.some(
          (id) => id !== "google" && !BUILTIN_BYOK_SPECS.some((spec) => spec.id === id)
        ),
      authMethods: ["custom_endpoint", "api_key"],
      defaultModel: null,
      models: [],
      envVarName: null,
      baseUrlConfigurable: true
    },
    ...input.delegates.map(
      (del): AuthProviderDescriptor => ({
        id: del.id,
        label: del.label,
        kind: "acp",
        recommended: false,
        configured: del.configured,
        authMethods: ["acp_delegate"],
        defaultModel: del.defaultModel ?? null,
        models: del.models ?? [],
        envVarName: null,
        baseUrlConfigurable: false
      })
    )
  ]
}
