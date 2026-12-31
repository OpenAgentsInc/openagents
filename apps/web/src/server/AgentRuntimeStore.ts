import { randomBytes } from "node:crypto"
import { Data, Context, Effect, Layer, Option } from "effect"
import {
  capabilitiesFromProviderHarness,
  defaultCapabilitiesForRuntimeKind,
  isProjectedNativeRuntimeId,
  makeModelEndpointSecretRequestDescriptor,
  MODEL_ENDPOINT_PRESETS,
  nativeRuntimeIdForProviderAccount,
  redactLaunchEnvForPublic,
  resolveKnownAgentExtension,
  sanitizeTransportConfigForStorage,
  type AcpDistributionKind,
  type AcpRegistryPlatformTarget,
  type AcpReleaseChannel,
  type AgentRuntimeCapabilities,
  type AgentRuntimeHostScope,
  type AgentRuntimeKind,
  type AgentRuntimeRecord,
  type AgentRuntimeStatus,
  type AgentRuntimeTransportConfig,
  type AttachModelEndpointRequest,
  type AttachModelEndpointResponse,
  type CreateAgentRuntimeRequest,
  type ModelEndpointSecretRequestDescriptor,
  type ResolvedRuntimeLaunchSpec,
  type UpdateAgentRuntimeRequest
} from "@openagentsinc/shared/agent-runtimes.ts"
import { evaluateRuntimePolicy, UNMANAGED_POLICY_SUMMARY } from "@openagentsinc/shared/managed-policy.ts"
import {
  defaultHarnessForProvider,
  type ProviderAccountPublic,
  type ProviderAccountStatus
} from "@openagentsinc/shared/provider-accounts.ts"
import { sanitizeProviderShortText, validateProviderBaseUrl } from "@openagentsinc/shared/provider-security.ts"
import { isValidOnePasswordReference, ONE_PASSWORD_PLACEHOLDER } from "@openagentsinc/shared/secrets.ts"
import { Db, type DbError, LiveQueryInvalidator } from "@openagentsinc/server-core/server"
import {
  AcpRegistryError,
  AcpRegistryService,
  type AcpRegistryServiceApi
} from "./AcpRegistryService.ts"
import { makeAgentRuntimesRepo } from "./domains/d7-d8-agents-vaults-ops/d7RuntimesAndEnvsRepo.ts"
import {
  createLazyMemoryEffuseDeps,
  type EffuseDomainDeps,
  type LegacyRpcClientLike,
  type LegacyRpcConfigLike,
  type LegacyRpcErrorLike,
  makeStructuralHttpRpcClient,
  resolveEffuseDbFromEnvOrContext
} from "./domains/d7-d8-agents-vaults-ops/dbRuntime.ts"
import { ManagedPolicy, type ManagedPolicyApi } from "./ManagedPolicy.ts"
import {
  ProviderAccountService,
  type ProviderAccountServiceApi
} from "./ProviderAccountService.ts"
import {
  buildProviderVaultKeyRingFromEnv,
  encryptProviderSecret,
  type EncryptedProviderSecret,
  type ProviderVaultKeyRing
} from "./ProviderVaultCrypto.ts"
import {
  SecretProviderRegistry,
  type SecretProviderRegistryApi
} from "./secrets/SecretProvider.ts"

export type AgentRuntimeErrorCode =
  | "invalid_input"
  | "not_found"
  | "forbidden"
  | "policy_blocked"
  | "conflict"
  | "persistence_error"

export class AgentRuntimeError extends Data.TaggedError("AgentRuntimeError")<{
  readonly status: number
  readonly code: AgentRuntimeErrorCode
  readonly message: string
}> {
  constructor(message: string, status = 500, code: AgentRuntimeErrorCode = "persistence_error") {
    super({ message, status, code })
  }
}

export interface AgentRuntimeStoreDeps {
  readonly providerAccounts?: ProviderAccountServiceApi | undefined
  readonly policy?: ManagedPolicyApi | undefined
  readonly registry?: AcpRegistryServiceApi | undefined
  readonly secretRegistry?: SecretProviderRegistryApi | undefined
  readonly vaultKeyRing?: ProviderVaultKeyRing | undefined
}

export interface AttachModelEndpointOptions {
  readonly secretRegistry?: SecretProviderRegistryApi | undefined
  /**
   * When `false` (default for MCP tool calls), raw `apiKey` values are strictly rejected
   * so credentials never travel through LLM transcripts/tool logs.
   */
  readonly allowRawApiKey?: boolean | undefined
}

export interface ListRuntimesOptions {
  readonly teamId?: string | undefined
  readonly includeProjectedNative?: boolean | undefined
  readonly kind?: AgentRuntimeKind | undefined
}

export interface ResolveRuntimeLaunchOptions {
  readonly platform?: AcpRegistryPlatformTarget | undefined
  readonly preferDistribution?: AcpDistributionKind | undefined
  readonly channel?: AcpReleaseChannel | undefined
  readonly cwd?: string | undefined
  readonly profile?: string | undefined
}

export interface AgentRuntimeStoreApi {
  readonly mode: "effuse" | "convex" | "memory"
  readonly listRuntimes: (
    accountId: string,
    opts?: ListRuntimesOptions
  ) => Effect.Effect<ReadonlyArray<AgentRuntimeRecord>, AgentRuntimeError>
  readonly getRuntime: (
    accountId: string,
    runtimeId: string
  ) => Effect.Effect<AgentRuntimeRecord | null, AgentRuntimeError>
  readonly registerRuntime: (
    accountId: string,
    input: CreateAgentRuntimeRequest & {
      readonly managedPolicyLocked?: boolean | undefined
    }
  ) => Effect.Effect<AgentRuntimeRecord, AgentRuntimeError>
  readonly updateRuntime: (
    accountId: string,
    runtimeId: string,
    patch: UpdateAgentRuntimeRequest
  ) => Effect.Effect<AgentRuntimeRecord, AgentRuntimeError>
  readonly setRuntimeStatus: (
    accountId: string,
    runtimeId: string,
    patch: {
      readonly status: AgentRuntimeStatus
      readonly lastError?: string | undefined
      readonly clearLastError?: boolean | undefined
      readonly lastCheckedAtMs?: number | undefined
    }
  ) => Effect.Effect<AgentRuntimeRecord, AgentRuntimeError>
  readonly removeRuntime: (
    accountId: string,
    runtimeId: string
  ) => Effect.Effect<{ readonly removed: boolean }, AgentRuntimeError>
  readonly resolveLaunchSpec: (
    accountId: string,
    runtimeId: string,
    opts?: ResolveRuntimeLaunchOptions
  ) => Effect.Effect<ResolvedRuntimeLaunchSpec, AgentRuntimeError>
  readonly attachModelEndpoint: (
    accountId: string,
    input: AttachModelEndpointRequest,
    opts?: AttachModelEndpointOptions
  ) => Effect.Effect<AttachModelEndpointResponse, AgentRuntimeError>
}

interface AgentRuntimeBackend {
  readonly mode: "effuse" | "convex" | "memory"
  readonly listByAccount: (
    accountId: string,
    teamId?: string
  ) => Effect.Effect<ReadonlyArray<AgentRuntimeRecord>, AgentRuntimeError>
  readonly getById: (
    accountId: string,
    runtimeId: string
  ) => Effect.Effect<AgentRuntimeRecord | null, AgentRuntimeError>
  readonly upsert: (
    record: AgentRuntimeRecord
  ) => Effect.Effect<AgentRuntimeRecord, AgentRuntimeError>
  readonly patchStatus: (input: {
    readonly accountId: string
    readonly runtimeId: string
    readonly status: AgentRuntimeStatus
    readonly lastError?: string | undefined
    readonly clearLastError?: boolean | undefined
    readonly lastCheckedAtMs?: number | undefined
    readonly nowMs: number
  }) => Effect.Effect<AgentRuntimeRecord | null, AgentRuntimeError>
  readonly remove: (
    accountId: string,
    runtimeId: string
  ) => Effect.Effect<{ readonly removed: boolean }, AgentRuntimeError>
  readonly saveEndpointSecret?: (
    accountId: string,
    runtimeId: string,
    encrypted: EncryptedProviderSecret
  ) => Effect.Effect<void, AgentRuntimeError>
}

const RUNTIME_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,159}$/
const MODEL_ID_CONTROL_OR_SPACE_RE = /[\x00-\x20\x7f]/
const ENV_VAR_NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/
const DAY0_RAW_SECRET_RE =
  /(?:^|\b)(?:sk-[a-zA-Z0-9_-]{12,}|sk-or-v1-[a-zA-Z0-9_-]{12,}|xai-[a-zA-Z0-9_-]{12,}|fw_[a-zA-Z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,}|github_pat_[0-9A-Za-z_]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})/

const isLoopbackHostname = (hostname: string): boolean => {
  const lower = hostname.trim().toLowerCase()
  return lower === "127.0.0.1" || lower === "localhost" || lower === "[::1]" || lower === "::1"
}

const validateOllamaLoopbackUrl = (
  raw: string
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly message: string } => {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 2048 || MODEL_ID_CONTROL_OR_SPACE_RE.test(trimmed)) {
    return { ok: false, message: "Ollama baseUrl must be a valid local loopback URL." }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, message: "Ollama baseUrl is not a valid URL." }
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, message: "Ollama baseUrl must use http:// or https://." }
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, message: "Ollama baseUrl must not contain embedded credentials." }
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    return { ok: false, message: "Ollama baseUrl must not contain query parameters or fragments." }
  }
  if (!isLoopbackHostname(parsed.hostname)) {
    return {
      ok: false,
      message: "Ollama preset only permits local loopback hosts (127.0.0.1, localhost, [::1]). Use preset 'custom' for remote HTTPS endpoints."
    }
  }
  return { ok: true, url: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "") }
}

const slugifyIdPart = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "runtime"

const mapProviderStatusToRuntimeStatus = (
  status: ProviderAccountStatus
): AgentRuntimeStatus => {
  switch (status) {
    case "connected":
      return "connected"
    case "needs_reauth":
      return "auth_required"
    case "rate_limited":
    case "error":
      return "degraded"
    case "disconnected":
      return "offline"
  }
}

export const projectProviderAccountToRuntime = (
  acc: ProviderAccountPublic
): AgentRuntimeRecord => {
  const harness = defaultHarnessForProvider(acc.provider)
  const localOnly = acc.executionScope === "local_only"
  const hostScope: AgentRuntimeHostScope = localOnly ? "desktop" : "cloud"
  const runtimeId = nativeRuntimeIdForProviderAccount(acc.providerAccountId)
  return {
    runtimeId,
    accountId: acc.accountId,
    ...(acc.teamId !== undefined ? { teamId: acc.teamId } : {}),
    displayName: acc.label,
    kind: "native",
    transportConfig: {
      kind: "native",
      provider: acc.provider,
      providerAccountId: acc.providerAccountId,
      harness
    },
    hostScope,
    ...(acc.desktopHostId !== undefined ? { desktopHostId: acc.desktopHostId } : {}),
    capabilities: capabilitiesFromProviderHarness(harness, { localOnly }),
    status: mapProviderStatusToRuntimeStatus(acc.status),
    managedPolicyLocked: false,
    providerAccountId: acc.providerAccountId,
    lastCheckedAtMs: acc.updatedMs,
    ...(acc.statusDetail !== undefined ? { lastError: acc.statusDetail } : {}),
    createdAtMs: acc.updatedMs,
    updatedAtMs: acc.updatedMs
  }
}

const defaultHostScopeForKind = (kind: AgentRuntimeKind): AgentRuntimeHostScope => {
  switch (kind) {
    case "acp_local":
      return "desktop"
    case "acp_remote":
    case "remote_api":
    case "remote_ws":
    case "openai_compat":
    case "a2a":
      return "remote"
    case "acp_registry":
    case "native":
      return "cloud"
  }
}

const validateRemoteEndpointUrl = (
  rawUrl: string,
  hostScope: AgentRuntimeHostScope,
  allowWebSocket: boolean
): string | null => {
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x20\x7f]/.test(trimmed)) {
    return "Endpoint URL must be a valid non-empty URL without whitespace or control characters."
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return "Endpoint URL is not a valid URL."
  }
  const proto = parsed.protocol.toLowerCase()
  const isWs = proto === "ws:" || proto === "wss:"
  const isHttp = proto === "http:" || proto === "https:"
  if (!isHttp && !(allowWebSocket && isWs)) {
    return allowWebSocket
      ? "Endpoint URL must use https:// or wss://."
      : "Endpoint URL must use https://."
  }
  // Desktop-scoped endpoints may target local loopback gateways (e.g. local Hermes / OpenClaw bridge).
  if (
    hostScope === "desktop" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]")
  ) {
    return null
  }
  const httpsCheckUrl = isWs
    ? `https://${parsed.host}${parsed.pathname}`
    : `${parsed.origin}${parsed.pathname}`
  if (proto === "http:" || proto === "ws:") {
    return "Remote endpoint URL must use TLS (https:// or wss://)."
  }
  const checked = validateProviderBaseUrl(httpsCheckUrl)
  return checked.ok ? null : checked.message
}

const validateTransportForKind = (
  kind: AgentRuntimeKind,
  transport: AgentRuntimeTransportConfig,
  hostScope: AgentRuntimeHostScope
): string | null => {
  if (kind === "acp_local") {
    if (transport.kind !== "acp_stdio") {
      return 'kind "acp_local" requires transportConfig.kind === "acp_stdio".'
    }
    const cmd = transport.command.trim()
    if (!cmd || cmd.includes("\0") || /[\r\n]/.test(cmd)) {
      return "Local ACP runtime requires a non-empty command without control characters."
    }
    return null
  }
  if (kind === "acp_registry") {
    if (transport.kind !== "acp_registry") {
      return 'kind "acp_registry" requires transportConfig.kind === "acp_registry".'
    }
    if (!transport.registryAgentId.trim()) {
      return "ACP Registry runtime requires a non-empty registryAgentId."
    }
    return null
  }
  if (kind === "acp_remote") {
    if (transport.kind !== "acp_http" && transport.kind !== "acp_ws") {
      return 'kind "acp_remote" requires transportConfig.kind "acp_http" or "acp_ws".'
    }
    return validateRemoteEndpointUrl(transport.endpointUrl, hostScope, transport.kind === "acp_ws")
  }
  if (
    kind === "remote_api" ||
    kind === "remote_ws" ||
    kind === "openai_compat" ||
    kind === "a2a"
  ) {
    if (transport.kind !== kind) {
      return `kind "${kind}" requires transportConfig.kind === "${kind}".`
    }
    return validateRemoteEndpointUrl(transport.baseUrl, hostScope, kind === "remote_ws")
  }
  if (kind === "native") {
    if (transport.kind !== "native") {
      return 'kind "native" requires transportConfig.kind === "native".'
    }
    return null
  }
  return null
}

const mapConvexError = (err: LegacyRpcErrorLike): AgentRuntimeError => {
  const msg = err.message || "Agent runtime persistence error."
  const lower = msg.toLowerCase()
  if (
    err.status === 403 ||
    lower.includes("forbidden") ||
    lower.includes("permission") ||
    lower.includes("locked by enterprise policy") ||
    lower.includes("only team owners")
  ) {
    return new AgentRuntimeError(msg, 403, "forbidden")
  }
  if (lower.includes("invalid")) {
    return new AgentRuntimeError(msg, 400, "invalid_input")
  }
  return new AgentRuntimeError(msg, err.status >= 400 ? err.status : 502, "persistence_error")
}

const normalizeConvexRuntimeDoc = (doc: Record<string, unknown>): AgentRuntimeRecord => ({
  runtimeId: String(doc["runtimeId"] ?? ""),
  accountId: String(doc["accountId"] ?? ""),
  ...(typeof doc["teamId"] === "string" && doc["teamId"].length > 0 ? { teamId: doc["teamId"] } : {}),
  displayName: String(doc["displayName"] ?? ""),
  kind: doc["kind"] as AgentRuntimeKind,
  ...(typeof doc["registryAgentId"] === "string" && doc["registryAgentId"].length > 0
    ? { registryAgentId: doc["registryAgentId"] }
    : {}),
  transportConfig: doc["transportConfig"] as AgentRuntimeTransportConfig,
  hostScope: doc["hostScope"] as AgentRuntimeHostScope,
  ...(typeof doc["desktopHostId"] === "string" && doc["desktopHostId"].length > 0
    ? { desktopHostId: doc["desktopHostId"] }
    : {}),
  capabilities: doc["capabilities"] as AgentRuntimeCapabilities,
  status: doc["status"] as AgentRuntimeStatus,
  ...(typeof doc["version"] === "string" && doc["version"].length > 0
    ? { version: doc["version"] }
    : {}),
  managedPolicyLocked: doc["managedPolicyLocked"] === true,
  ...(typeof doc["providerAccountId"] === "string" && doc["providerAccountId"].length > 0
    ? { providerAccountId: doc["providerAccountId"] }
    : {}),
  ...(typeof doc["lastCheckedAtMs"] === "number" ? { lastCheckedAtMs: doc["lastCheckedAtMs"] } : {}),
  ...(typeof doc["lastError"] === "string" && doc["lastError"].length > 0
    ? { lastError: doc["lastError"] }
    : {}),
  createdAtMs: Number(doc["createdAtMs"] ?? 0),
  updatedAtMs: Number(doc["updatedAtMs"] ?? 0)
})

const mapDbRuntimeError = (err: DbError): AgentRuntimeError =>
  new AgentRuntimeError(err.message, 503, "persistence_error")

const makeEffuseBackend = (
  effuseDeps: EffuseDomainDeps & { readonly modeOverride?: "effuse" | "memory" | undefined }
): AgentRuntimeBackend => {
  const repo = makeAgentRuntimesRepo(effuseDeps)
  return {
    mode: effuseDeps.modeOverride ?? "effuse",
    listByAccount: (accountId, teamId) =>
      repo.list(accountId, { teamId }).pipe(Effect.mapError(mapDbRuntimeError)),
    getById: (accountId, runtimeId) =>
      repo.get(accountId, runtimeId).pipe(Effect.mapError(mapDbRuntimeError)),
    upsert: (record) =>
      repo.upsert(record.accountId, record).pipe(
        Effect.mapError(mapDbRuntimeError),
        Effect.flatMap((res) =>
          res.ok
            ? Effect.succeed(res.record)
            : Effect.fail(new AgentRuntimeError(res.reason, res.status, "forbidden"))
        )
      ),
    patchStatus: (input) => {
      const nextError =
        input.clearLastError === true
          ? undefined
          : input.lastError !== undefined
            ? sanitizeProviderShortText(input.lastError, 400) || undefined
            : undefined
      return repo
        .updateStatus(input.accountId, {
          runtimeId: input.runtimeId,
          status: input.status,
          lastCheckedAtMs: input.lastCheckedAtMs ?? input.nowMs,
          ...(nextError !== undefined ? { lastError: nextError } : {}),
          ...(input.clearLastError === true ? { clearLastError: true } : {}),
          nowMs: input.nowMs
        })
        .pipe(
          Effect.mapError(mapDbRuntimeError),
          Effect.flatMap((res) => {
            if (res.status === "not_found") return Effect.succeed(null)
            if (res.status === "forbidden") {
              return Effect.fail(new AgentRuntimeError(res.reason, 403, "forbidden"))
            }
            return Effect.succeed(res.record)
          })
        )
    },
    remove: (accountId, runtimeId) =>
      repo.remove(accountId, runtimeId).pipe(
        Effect.mapError(mapDbRuntimeError),
        Effect.flatMap((res) =>
          res.ok
            ? Effect.succeed({ removed: res.deleted })
            : Effect.fail(new AgentRuntimeError(res.reason, res.status, res.code))
        )
      ),
    saveEndpointSecret: (accountId, runtimeId, encrypted) =>
      repo
        .saveEndpointSecret({
          accountId,
          runtimeId,
          secretEnc: encrypted.secretEnc,
          keyVersion: encrypted.keyVersion,
          nowMs: Date.now()
        })
        .pipe(Effect.mapError(mapDbRuntimeError))
  }
}

const makeConvexBackend = (client: LegacyRpcClientLike): AgentRuntimeBackend => ({
  mode: "convex",
  listByAccount: (accountId, teamId) =>
    client
      .query<Array<Record<string, unknown>>>("agentRuntimes:listByAccountInternal", {
        accountId,
        ...(teamId !== undefined ? { teamId } : {})
      })
      .pipe(
        Effect.map((list) => list.map(normalizeConvexRuntimeDoc)),
        Effect.mapError(mapConvexError)
      ),
  getById: (accountId, runtimeId) =>
    client
      .query<Record<string, unknown> | null>("agentRuntimes:getByIdInternal", {
        accountId,
        runtimeId
      })
      .pipe(
        Effect.map((doc) => (doc ? normalizeConvexRuntimeDoc(doc) : null)),
        Effect.mapError(mapConvexError)
      ),
  upsert: (record) =>
    client
      .mutation<Record<string, unknown>>("agentRuntimes:upsertInternal", {
        accountId: record.accountId,
        runtimeId: record.runtimeId,
        ...(record.teamId !== undefined ? { teamId: record.teamId } : {}),
        displayName: record.displayName,
        kind: record.kind,
        ...(record.registryAgentId !== undefined
          ? { registryAgentId: record.registryAgentId }
          : {}),
        transportConfig: record.transportConfig,
        hostScope: record.hostScope,
        ...(record.desktopHostId !== undefined ? { desktopHostId: record.desktopHostId } : {}),
        capabilities: record.capabilities,
        status: record.status,
        ...(record.version !== undefined ? { version: record.version } : {}),
        managedPolicyLocked: record.managedPolicyLocked,
        ...(record.providerAccountId !== undefined
          ? { providerAccountId: record.providerAccountId }
          : {}),
        ...(record.lastCheckedAtMs !== undefined
          ? { lastCheckedAtMs: record.lastCheckedAtMs }
          : {}),
        ...(record.lastError !== undefined ? { lastError: record.lastError } : {}),
        nowMs: record.updatedAtMs
      })
      .pipe(
        Effect.map(normalizeConvexRuntimeDoc),
        Effect.mapError(mapConvexError)
      ),
  patchStatus: (input) =>
    client
      .mutation<Record<string, unknown> | null>("agentRuntimes:patchStatusInternal", {
        accountId: input.accountId,
        runtimeId: input.runtimeId,
        status: input.status,
        ...(input.lastError !== undefined ? { lastError: input.lastError } : {}),
        ...(input.clearLastError !== undefined ? { clearLastError: input.clearLastError } : {}),
        ...(input.lastCheckedAtMs !== undefined ? { lastCheckedAtMs: input.lastCheckedAtMs } : {}),
        nowMs: input.nowMs
      })
      .pipe(
        Effect.map((doc) => (doc ? normalizeConvexRuntimeDoc(doc) : null)),
        Effect.mapError(mapConvexError)
      ),
  remove: (accountId, runtimeId) =>
    client
      .mutation<{ readonly removed: boolean }>("agentRuntimes:removeInternal", {
        accountId,
        runtimeId
      })
      .pipe(Effect.mapError(mapConvexError))
})

const buildStore = (
  backend: AgentRuntimeBackend,
  deps: AgentRuntimeStoreDeps = {}
): AgentRuntimeStoreApi => {
  const registry = deps.registry ?? AcpRegistryService.make({ offlineOnly: true })

  const activePolicySummary = () => deps.policy?.summary ?? UNMANAGED_POLICY_SUMMARY

  const assertPolicyAllows = (spec: {
    readonly runtimeId?: string | undefined
    readonly registryAgentId?: string | undefined
    readonly kind: AgentRuntimeKind
    readonly provider?: string | undefined
  }): Effect.Effect<void, AgentRuntimeError> => {
    const verdict = evaluateRuntimePolicy(activePolicySummary(), spec)
    if (!verdict.allowed) {
      return Effect.fail(new AgentRuntimeError(verdict.reason, 403, "policy_blocked"))
    }
    return Effect.void
  }

  const listProjectedNativeRuntimes = (
    accountId: string,
    teamId?: string
  ): Effect.Effect<ReadonlyArray<AgentRuntimeRecord>> => {
    if (!deps.providerAccounts) return Effect.succeed([])
    return deps.providerAccounts
      .listAccounts(accountId, {
        ...(teamId !== undefined ? { teamId } : {}),
        includeManagedDefault: true
      })
      .pipe(
        Effect.map((accounts) => accounts.map(projectProviderAccountToRuntime)),
        Effect.catch(() => Effect.succeed([]))
      )
  }

  const listRuntimes: AgentRuntimeStoreApi["listRuntimes"] = (accountId, opts) =>
    Effect.gen(function*() {
      const persisted = yield* backend.listByAccount(accountId, opts?.teamId)
      const projected =
        opts?.includeProjectedNative === false
          ? []
          : yield* listProjectedNativeRuntimes(accountId, opts?.teamId)

      const seen = new Set<string>(persisted.map((r) => r.runtimeId))
      const merged: Array<AgentRuntimeRecord> = [...persisted]
      for (const p of projected) {
        if (!seen.has(p.runtimeId)) {
          seen.add(p.runtimeId)
          merged.push(p)
        }
      }
      if (opts?.kind !== undefined) {
        return merged.filter((r) => r.kind === opts.kind)
      }
      return merged
    })

  const getRuntime: AgentRuntimeStoreApi["getRuntime"] = (accountId, runtimeId) =>
    Effect.gen(function*() {
      const cleanId = runtimeId.trim()
      if (!cleanId) return null
      if (isProjectedNativeRuntimeId(cleanId)) {
        const projected = yield* listProjectedNativeRuntimes(accountId)
        return projected.find((r) => r.runtimeId === cleanId) ?? null
      }
      return yield* backend.getById(accountId, cleanId)
    })

  const registerRuntime: AgentRuntimeStoreApi["registerRuntime"] = (accountId, input) =>
    Effect.gen(function*() {
      const displayName = sanitizeProviderShortText(input.displayName, 120)
      if (displayName.length === 0) {
        return yield* Effect.fail(
          new AgentRuntimeError("displayName is required.", 400, "invalid_input")
        )
      }

      const hostScope = input.hostScope ?? defaultHostScopeForKind(input.kind)
      const transportErr = validateTransportForKind(input.kind, input.transportConfig, hostScope)
      if (transportErr !== null) {
        return yield* Effect.fail(new AgentRuntimeError(transportErr, 400, "invalid_input"))
      }

      const sanitizedTransport = sanitizeTransportConfigForStorage(input.transportConfig)
      const registryAgentId =
        sanitizedTransport.kind === "acp_registry"
          ? sanitizedTransport.registryAgentId
          : input.registryAgentId?.trim().toLowerCase() || undefined
      const nativeProvider =
        sanitizedTransport.kind === "native" ? sanitizedTransport.provider : undefined

      let runtimeId = input.runtimeId?.trim() ?? ""
      if (runtimeId.length > 0) {
        if (!RUNTIME_ID_RE.test(runtimeId) || isProjectedNativeRuntimeId(runtimeId)) {
          return yield* Effect.fail(
            new AgentRuntimeError(
              "Invalid runtimeId (must be 2-160 safe characters and not use reserved native: prefix).",
              400,
              "invalid_input"
            )
          )
        }
      } else {
        const baseSlug = slugifyIdPart(registryAgentId ?? displayName)
        runtimeId = `rt_${baseSlug}_${randomBytes(4).toString("hex")}`
      }

      // Enforce enterprise ManagedPolicy guardrails (allowedRuntimes & allowCustomLocalAcp)
      yield* assertPolicyAllows({
        runtimeId,
        registryAgentId,
        kind: input.kind,
        provider: nativeProvider
      })

      let resolvedVersion = input.version?.trim() || undefined
      if (input.kind === "acp_registry" && registryAgentId) {
        const manifest = yield* registry.getAgent(registryAgentId)
        if (manifest === null) {
          return yield* Effect.fail(
            new AgentRuntimeError(
              `ACP Registry agent "${registryAgentId}" was not found in the registry catalog.`,
              400,
              "invalid_input"
            )
          )
        }
        resolvedVersion = resolvedVersion ?? manifest.version
      }

      const now = Date.now()
      const capabilities =
        input.capabilities ?? defaultCapabilitiesForRuntimeKind(input.kind, hostScope)
      const teamId = input.teamId?.trim() || undefined
      const desktopHostId = input.desktopHostId?.trim() || undefined
      const providerAccountId = input.providerAccountId?.trim() || undefined

      const record: AgentRuntimeRecord = {
        runtimeId,
        accountId,
        ...(teamId !== undefined ? { teamId } : {}),
        displayName,
        kind: input.kind,
        ...(registryAgentId !== undefined ? { registryAgentId } : {}),
        transportConfig: sanitizedTransport,
        hostScope,
        ...(desktopHostId !== undefined ? { desktopHostId } : {}),
        capabilities,
        status: input.status ?? "connected",
        ...(resolvedVersion !== undefined ? { version: resolvedVersion } : {}),
        managedPolicyLocked: input.managedPolicyLocked === true,
        ...(providerAccountId !== undefined ? { providerAccountId } : {}),
        lastCheckedAtMs: now,
        createdAtMs: now,
        updatedAtMs: now
      }

      return yield* backend.upsert(record)
    })

  const updateRuntime: AgentRuntimeStoreApi["updateRuntime"] = (accountId, runtimeId, patch) =>
    Effect.gen(function*() {
      const cleanId = runtimeId.trim()
      if (!cleanId) {
        return yield* Effect.fail(new AgentRuntimeError("Invalid runtimeId.", 400, "invalid_input"))
      }
      if (isProjectedNativeRuntimeId(cleanId)) {
        return yield* Effect.fail(
          new AgentRuntimeError(
            "Native provider runtimes are managed via /api/provider-accounts.",
            403,
            "forbidden"
          )
        )
      }

      const existing = yield* backend.getById(accountId, cleanId)
      if (!existing) {
        return yield* Effect.fail(
          new AgentRuntimeError(`Agent runtime "${cleanId}" not found.`, 404, "not_found")
        )
      }
      if (existing.managedPolicyLocked) {
        return yield* Effect.fail(
          new AgentRuntimeError(
            "This agent runtime is locked by enterprise policy and cannot be modified.",
            403,
            "policy_blocked"
          )
        )
      }

      const nextHostScope = patch.hostScope ?? existing.hostScope
      const nextTransport = patch.transportConfig
        ? sanitizeTransportConfigForStorage(patch.transportConfig)
        : existing.transportConfig
      const transportErr = validateTransportForKind(existing.kind, nextTransport, nextHostScope)
      if (transportErr !== null) {
        return yield* Effect.fail(new AgentRuntimeError(transportErr, 400, "invalid_input"))
      }

      const nextRegistryAgentId =
        nextTransport.kind === "acp_registry"
          ? nextTransport.registryAgentId
          : existing.registryAgentId

      yield* assertPolicyAllows({
        runtimeId: existing.runtimeId,
        registryAgentId: nextRegistryAgentId,
        kind: existing.kind,
        provider: nextTransport.kind === "native" ? nextTransport.provider : undefined
      })

      const nextDisplayName =
        patch.displayName !== undefined
          ? sanitizeProviderShortText(patch.displayName, 120)
          : existing.displayName
      if (nextDisplayName.length === 0) {
        return yield* Effect.fail(
          new AgentRuntimeError("displayName cannot be empty.", 400, "invalid_input")
        )
      }

      const now = Date.now()
      const nextLastError =
        patch.lastError === null
          ? undefined
          : patch.lastError !== undefined
            ? sanitizeProviderShortText(patch.lastError, 400) || undefined
            : existing.lastError

      const {
        desktopHostId: _oldHost,
        version: _oldVer,
        lastError: _oldErr,
        registryAgentId: _oldReg,
        ...baseExisting
      } = existing

      const nextDesktopHostId =
        patch.desktopHostId !== undefined
          ? patch.desktopHostId.trim() || undefined
          : existing.desktopHostId
      const nextVersion =
        patch.version !== undefined ? patch.version.trim() || undefined : existing.version

      const updated: AgentRuntimeRecord = {
        ...baseExisting,
        displayName: nextDisplayName,
        ...(nextRegistryAgentId !== undefined ? { registryAgentId: nextRegistryAgentId } : {}),
        transportConfig: nextTransport,
        hostScope: nextHostScope,
        ...(nextDesktopHostId !== undefined ? { desktopHostId: nextDesktopHostId } : {}),
        capabilities: patch.capabilities ?? existing.capabilities,
        status: patch.status ?? existing.status,
        ...(nextVersion !== undefined ? { version: nextVersion } : {}),
        ...(nextLastError !== undefined ? { lastError: nextLastError } : {}),
        updatedAtMs: now
      }

      return yield* backend.upsert(updated)
    })

  const setRuntimeStatus: AgentRuntimeStoreApi["setRuntimeStatus"] = (
    accountId,
    runtimeId,
    patch
  ) =>
    Effect.gen(function*() {
      const cleanId = runtimeId.trim()
      if (isProjectedNativeRuntimeId(cleanId)) {
        return yield* Effect.fail(
          new AgentRuntimeError(
            "Native provider runtime status is managed via /api/provider-accounts.",
            403,
            "forbidden"
          )
        )
      }
      const updated = yield* backend.patchStatus({
        accountId,
        runtimeId: cleanId,
        status: patch.status,
        ...(patch.lastError !== undefined ? { lastError: patch.lastError } : {}),
        ...(patch.clearLastError !== undefined ? { clearLastError: patch.clearLastError } : {}),
        ...(patch.lastCheckedAtMs !== undefined ? { lastCheckedAtMs: patch.lastCheckedAtMs } : {}),
        nowMs: Date.now()
      })
      if (!updated) {
        return yield* Effect.fail(
          new AgentRuntimeError(`Agent runtime "${cleanId}" not found.`, 404, "not_found")
        )
      }
      return updated
    })

  const removeRuntime: AgentRuntimeStoreApi["removeRuntime"] = (accountId, runtimeId) =>
    Effect.gen(function*() {
      const cleanId = runtimeId.trim()
      if (!cleanId) {
        return yield* Effect.fail(new AgentRuntimeError("Invalid runtimeId.", 400, "invalid_input"))
      }
      if (isProjectedNativeRuntimeId(cleanId)) {
        return yield* Effect.fail(
          new AgentRuntimeError(
            "Projected native provider accounts cannot be removed here; disconnect them via /api/provider-accounts.",
            403,
            "forbidden"
          )
        )
      }
      return yield* backend.remove(accountId, cleanId)
    })

  const resolveLaunchSpec: AgentRuntimeStoreApi["resolveLaunchSpec"] = (
    accountId,
    runtimeId,
    opts
  ) =>
    Effect.gen(function*() {
      const runtime = yield* getRuntime(accountId, runtimeId)
      if (!runtime) {
        return yield* Effect.fail(
          new AgentRuntimeError(`Agent runtime "${runtimeId}" not found.`, 404, "not_found")
        )
      }

      const tc = runtime.transportConfig
      if (tc.kind === "acp_registry") {
        const manifest = yield* registry.getAgent(tc.registryAgentId)
        if (!manifest) {
          return yield* Effect.fail(
            new AgentRuntimeError(
              `ACP Registry agent "${tc.registryAgentId}" not found in catalog.`,
              404,
              "not_found"
            )
          )
        }
        const plan = yield* registry
          .resolveDistributionForPlatform(manifest, {
            platformKey: opts?.platform,
            preferDistribution: opts?.preferDistribution ?? tc.distributionKind,
            channel: opts?.channel ?? tc.channel,
            extraArgs: tc.args,
            extraEnv: tc.env,
            profile: opts?.profile ?? tc.profile
          })
          .pipe(
            Effect.mapError((err: AcpRegistryError) =>
              new AgentRuntimeError(err.message, err.status, "invalid_input")
            )
          )

        const { env, redactedSecretKeys } = redactLaunchEnvForPublic(plan.env, tc.envSecretKeys)
        const cwd = opts?.cwd?.trim() || tc.cwd?.trim() || undefined
        return {
          runtimeId: runtime.runtimeId,
          kind: runtime.kind,
          hostScope: runtime.hostScope,
          registryAgentId: plan.agentId,
          distributionKind: plan.kind,
          ...(plan.platformKey !== undefined ? { platform: plan.platformKey } : {}),
          command: plan.command,
          args: [...plan.args],
          ...(cwd !== undefined ? { cwd } : {}),
          env,
          redactedSecretKeys,
          ...(plan.archiveUrl !== undefined ? { archiveUrl: plan.archiveUrl } : {}),
          ...(plan.sha256 !== undefined ? { sha256: plan.sha256 } : {}),
          ...(plan.packageSpec !== undefined ? { packageSpec: plan.packageSpec } : {}),
          requiresInstall: plan.requiresInstall
        }
      }

      if (tc.kind === "acp_stdio") {
        const localPlan = yield* registry
          .resolveLocalAcpLaunch(tc, {
            profile: opts?.profile,
            presetId: runtime.registryAgentId
          })
          .pipe(
            Effect.mapError((err: AcpRegistryError) =>
              new AgentRuntimeError(err.message, err.status, "invalid_input")
            )
          )
        const { env, redactedSecretKeys } = redactLaunchEnvForPublic(
          localPlan.env,
          tc.envSecretKeys
        )
        const cwd = opts?.cwd?.trim() || localPlan.cwd
        return {
          runtimeId: runtime.runtimeId,
          kind: runtime.kind,
          hostScope: runtime.hostScope,
          ...(runtime.registryAgentId !== undefined
            ? { registryAgentId: runtime.registryAgentId }
            : {}),
          distributionKind: "local",
          command: localPlan.command,
          args: [...localPlan.args],
          ...(cwd !== undefined ? { cwd } : {}),
          env,
          redactedSecretKeys,
          requiresInstall: false
        }
      }

      if (tc.kind === "acp_http" || tc.kind === "acp_ws") {
        return {
          runtimeId: runtime.runtimeId,
          kind: runtime.kind,
          hostScope: runtime.hostScope,
          ...(runtime.registryAgentId !== undefined
            ? { registryAgentId: runtime.registryAgentId }
            : {}),
          distributionKind: "remote",
          args: [],
          env: {},
          redactedSecretKeys: tc.authSecretRef ? [tc.authSecretRef] : [],
          endpointUrl: tc.endpointUrl,
          requiresInstall: false
        }
      }

      if (
        tc.kind === "remote_api" ||
        tc.kind === "remote_ws" ||
        tc.kind === "openai_compat" ||
        tc.kind === "a2a"
      ) {
        return {
          runtimeId: runtime.runtimeId,
          kind: runtime.kind,
          hostScope: runtime.hostScope,
          ...(runtime.registryAgentId !== undefined
            ? { registryAgentId: runtime.registryAgentId }
            : {}),
          distributionKind: "remote",
          args: [],
          env: {},
          redactedSecretKeys: [],
          endpointUrl: tc.baseUrl,
          requiresInstall: false
        }
      }

      // Native provider runtime
      const ext = tc.harness ? resolveKnownAgentExtension(tc.harness) : null
      return {
        runtimeId: runtime.runtimeId,
        kind: runtime.kind,
        hostScope: runtime.hostScope,
        distributionKind: "native",
        command: tc.harness ?? defaultHarnessForProvider(tc.provider),
        args: ext ? [...ext.args] : [],
        env: {},
        redactedSecretKeys: [],
        requiresInstall: false
      }
    })

  const attachModelEndpoint: AgentRuntimeStoreApi["attachModelEndpoint"] = (
    accountId,
    input,
    opts
  ) =>
    Effect.gen(function*() {
      const presetDef = MODEL_ENDPOINT_PRESETS[input.preset]
      if (!presetDef) {
        return yield* Effect.fail(
          new AgentRuntimeError(`Unsupported model endpoint preset "${String(input.preset)}".`, 400, "invalid_input")
        )
      }

      const cleanModelId = input.modelId.trim()
      if (
        cleanModelId.length === 0 ||
        cleanModelId.length > 160 ||
        MODEL_ID_CONTROL_OR_SPACE_RE.test(cleanModelId)
      ) {
        return yield* Effect.fail(
          new AgentRuntimeError(
            "modelId must be a non-empty model identifier (1-160 chars) without whitespace or control characters.",
            400,
            "invalid_input"
          )
        )
      }
      if (
        DAY0_RAW_SECRET_RE.test(cleanModelId) ||
        (input.displayName !== undefined && DAY0_RAW_SECRET_RE.test(input.displayName)) ||
        (input.baseUrl !== undefined && DAY0_RAW_SECRET_RE.test(input.baseUrl))
      ) {
        return yield* Effect.fail(
          new AgentRuntimeError(
            "Raw secrets must never be placed in modelId, displayName, or baseUrl.",
            400,
            "invalid_input"
          )
        )
      }

      const requestedEnvVar = (input.secretEnvVar ?? presetDef.secretEnvVar).trim().toUpperCase()
      if (!ENV_VAR_NAME_RE.test(requestedEnvVar) || DAY0_RAW_SECRET_RE.test(requestedEnvVar)) {
        return yield* Effect.fail(
          new AgentRuntimeError(
            "secretEnvVar must be an all-caps environment variable name (e.g. OPENROUTER_API_KEY).",
            400,
            "invalid_input"
          )
        )
      }

      const rawBaseUrl = (input.baseUrl ?? "").trim() || presetDef.baseUrl
      if (rawBaseUrl.length === 0) {
        return yield* Effect.fail(
          new AgentRuntimeError(
            'Custom model endpoint requires a public HTTPS "baseUrl" (e.g. https://api.example.com/v1).',
            400,
            "invalid_input"
          )
        )
      }

      let resolvedBaseUrl: string
      if (presetDef.id === "ollama") {
        const localCheck = validateOllamaLoopbackUrl(rawBaseUrl)
        if (!localCheck.ok) {
          return yield* Effect.fail(new AgentRuntimeError(localCheck.message, 400, "invalid_input"))
        }
        resolvedBaseUrl = localCheck.url
      } else {
        const remoteCheck = validateProviderBaseUrl(rawBaseUrl)
        if (!remoteCheck.ok) {
          return yield* Effect.fail(new AgentRuntimeError(remoteCheck.message, 400, "invalid_input"))
        }
        resolvedBaseUrl = remoteCheck.url
      }

      const rawApiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : ""
      if (rawApiKey.length > 0 && opts?.allowRawApiKey !== true) {
        return yield* Effect.fail(
          new AgentRuntimeError(
            "Raw API keys are rejected on this channel. Omit apiKey to receive an ephemeral SecretRequestCard or pass a 1Password op://vault/item/field reference.",
            400,
            "invalid_input"
          )
        )
      }

      const rawSecretRef = typeof input.secretReference === "string" ? input.secretReference.trim() : ""
      if (rawSecretRef.length > 0 && !isValidOnePasswordReference(rawSecretRef)) {
        return yield* Effect.fail(
          new AgentRuntimeError(
            `Invalid secretReference. Only 1Password references (${ONE_PASSWORD_PLACEHOLDER}) are accepted.`,
            400,
            "invalid_input"
          )
        )
      }

      const hasAuthBound =
        !presetDef.requiresApiKey || rawApiKey.length > 0 || rawSecretRef.length > 0
      const runtimeId = `rt_${presetDef.id}_${slugifyIdPart(cleanModelId)}_${randomBytes(3).toString("hex")}`
      const defaultDisplay = `${presetDef.label} · ${cleanModelId}`
      const displayName = sanitizeProviderShortText(
        input.displayName?.trim() || defaultDisplay,
        80
      ) || defaultDisplay

      const baseCaps = defaultCapabilitiesForRuntimeKind("openai_compat", presetDef.hostScope)
      const capabilities: AgentRuntimeCapabilities =
        presetDef.id === "ollama"
          ? { ...baseCaps, supportsLocal: true, supportsRemote: false }
          : baseCaps

      const created = yield* registerRuntime(accountId, {
        runtimeId,
        ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
        displayName,
        kind: "openai_compat",
        transportConfig: {
          kind: "openai_compat",
          baseUrl: resolvedBaseUrl,
          model: cleanModelId
        },
        hostScope: presetDef.hostScope,
        ...(input.desktopHostId !== undefined ? { desktopHostId: input.desktopHostId } : {}),
        capabilities,
        status: hasAuthBound ? "connected" : "auth_required"
      })

      if (rawApiKey.length > 0) {
        const ring = deps.vaultKeyRing ?? buildProviderVaultKeyRingFromEnv()
        const encrypted = encryptProviderSecret(
          ring,
          { accountId, providerAccountId: created.runtimeId },
          { apiKey: rawApiKey, secretEnvVar: requestedEnvVar }
        )
        if (backend.saveEndpointSecret) {
          yield* backend.saveEndpointSecret(accountId, created.runtimeId, encrypted)
        }
      }

      const effectiveSecretRegistry = opts?.secretRegistry ?? deps.secretRegistry
      let secretRequest: ModelEndpointSecretRequestDescriptor | null = null
      if (!hasAuthBound) {
        let mintedRequestId: string | undefined
        const cleanSessionId = input.sessionId?.trim() || undefined
        if (effectiveSecretRegistry && cleanSessionId) {
          const item = yield* effectiveSecretRegistry.createRequest({
            accountId,
            sessionId: cleanSessionId,
            label: `${presetDef.label} API Key`,
            reason: `Provide ${requestedEnvVar} to authenticate ${presetDef.label} (${cleanModelId}).`,
            ...(presetDef.docsUrl ? { url: presetDef.docsUrl } : {}),
            placeholder: ONE_PASSWORD_PLACEHOLDER,
            delivery: "memory",
            fields: [
              {
                name: requestedEnvVar,
                label: `${presetDef.label} API Key`,
                placeholder: ONE_PASSWORD_PLACEHOLDER,
                secret: true
              }
            ]
          })
          mintedRequestId = item.id
        }
        secretRequest = makeModelEndpointSecretRequestDescriptor({
          runtimeId: created.runtimeId,
          providerLabel: presetDef.label,
          secretEnvVar: requestedEnvVar,
          modelId: cleanModelId,
          ...(mintedRequestId ? { requestId: mintedRequestId } : {}),
          ...(cleanSessionId ? { sessionId: cleanSessionId } : {}),
          ...(presetDef.docsUrl ? { docsUrl: presetDef.docsUrl } : {})
        })
      }

      const summary = hasAuthBound
        ? `Attached ${presetDef.label} model "${cleanModelId}" (${created.runtimeId}) as a ready-to-use OpenAI-compatible runtime.`
        : `Attached ${presetDef.label} model "${cleanModelId}" (${created.runtimeId}). Complete the ephemeral SecretRequestCard for ${requestedEnvVar} to finish authentication.`

      return {
        ok: true,
        preset: presetDef.id,
        providerLabel: presetDef.label,
        baseUrl: resolvedBaseUrl,
        modelId: cleanModelId,
        runtime: created,
        requiresAuth: !hasAuthBound,
        secretRequest,
        summary
      }
    })

  return {
    mode: backend.mode,
    listRuntimes,
    getRuntime,
    registerRuntime,
    updateRuntime,
    setRuntimeStatus,
    removeRuntime,
    resolveLaunchSpec,
    attachModelEndpoint
  }
}

export class AgentRuntimeStore extends Context.Service<
  AgentRuntimeStore,
  AgentRuntimeStoreApi
>()("openagents/AgentRuntimeStore") {
  static readonly makeEffuseDb = (
    effuseDeps: EffuseDomainDeps & { readonly modeOverride?: "effuse" | "memory" | undefined },
    deps: AgentRuntimeStoreDeps = {}
  ): AgentRuntimeStoreApi => buildStore(makeEffuseBackend(effuseDeps), deps)

  static readonly layerEffuseDb = (
    deps: AgentRuntimeStoreDeps = {}
  ): Layer.Layer<AgentRuntimeStore, never, Db> =>
    Layer.effect(
      AgentRuntimeStore,
      Effect.gen(function*() {
        const db = yield* Db
        const invOpt = yield* Effect.serviceOption(LiveQueryInvalidator)
        const paOpt = yield* Effect.serviceOption(ProviderAccountService)
        const polOpt = yield* Effect.serviceOption(ManagedPolicy)
        const regOpt = yield* Effect.serviceOption(AcpRegistryService)
        const secOpt = yield* Effect.serviceOption(SecretProviderRegistry)
        return AgentRuntimeStore.makeEffuseDb(
          {
            db,
            liveQueryInvalidator: Option.getOrUndefined(invOpt)
          },
          {
            providerAccounts: deps.providerAccounts ?? Option.getOrUndefined(paOpt),
            policy: deps.policy ?? Option.getOrUndefined(polOpt),
            registry: deps.registry ?? Option.getOrUndefined(regOpt),
            secretRegistry: deps.secretRegistry ?? Option.getOrUndefined(secOpt),
            ...(deps.vaultKeyRing !== undefined ? { vaultKeyRing: deps.vaultKeyRing } : {})
          }
        )
      })
    )

  static readonly makeMemory = (deps: AgentRuntimeStoreDeps = {}): AgentRuntimeStoreApi => {
    const lazy = createLazyMemoryEffuseDeps()
    return AgentRuntimeStore.makeEffuseDb(
      {
        db: lazy.db,
        blobRegistry: lazy.blobRegistry,
        modeOverride: "memory"
      },
      deps
    )
  }

  /** @deprecated Legacy RPC shim; production uses `makeEffuseDb`. */
  static readonly makeConvex = (
    client: LegacyRpcClientLike,
    deps: AgentRuntimeStoreDeps = {}
  ): AgentRuntimeStoreApi => buildStore(makeConvexBackend(client), deps)

  static readonly layerMemory = (
    deps: AgentRuntimeStoreDeps = {}
  ): Layer.Layer<AgentRuntimeStore> =>
    Layer.effect(
      AgentRuntimeStore,
      Effect.gen(function*() {
        const paOpt = yield* Effect.serviceOption(ProviderAccountService)
        const polOpt = yield* Effect.serviceOption(ManagedPolicy)
        const regOpt = yield* Effect.serviceOption(AcpRegistryService)
        const secOpt = yield* Effect.serviceOption(SecretProviderRegistry)
        return AgentRuntimeStore.makeMemory({
          providerAccounts: deps.providerAccounts ?? Option.getOrUndefined(paOpt),
          policy: deps.policy ?? Option.getOrUndefined(polOpt),
          registry: deps.registry ?? Option.getOrUndefined(regOpt),
          secretRegistry: deps.secretRegistry ?? Option.getOrUndefined(secOpt),
          ...(deps.vaultKeyRing !== undefined ? { vaultKeyRing: deps.vaultKeyRing } : {})
        })
      })
    )

  /** @deprecated Legacy RPC layer shim; production uses `layerEffuseDb` / `layerFromEnv`. */
  static readonly layerConvex = (
    convexConfig: LegacyRpcConfigLike,
    deps: AgentRuntimeStoreDeps = {}
  ): Layer.Layer<AgentRuntimeStore> =>
    Layer.effect(
      AgentRuntimeStore,
      Effect.gen(function*() {
        const paOpt = yield* Effect.serviceOption(ProviderAccountService)
        const polOpt = yield* Effect.serviceOption(ManagedPolicy)
        const regOpt = yield* Effect.serviceOption(AcpRegistryService)
        const secOpt = yield* Effect.serviceOption(SecretProviderRegistry)
        return AgentRuntimeStore.makeConvex(makeStructuralHttpRpcClient(convexConfig), {
          providerAccounts: deps.providerAccounts ?? Option.getOrUndefined(paOpt),
          policy: deps.policy ?? Option.getOrUndefined(polOpt),
          registry: deps.registry ?? Option.getOrUndefined(regOpt),
          secretRegistry: deps.secretRegistry ?? Option.getOrUndefined(secOpt),
          ...(deps.vaultKeyRing !== undefined ? { vaultKeyRing: deps.vaultKeyRing } : {})
        })
      })
    )

  static readonly layerFromEnv: Layer.Layer<AgentRuntimeStore> = Layer.effect(
    AgentRuntimeStore,
    Effect.gen(function*() {
      const resolved = yield* resolveEffuseDbFromEnvOrContext()
      const paOpt = yield* Effect.serviceOption(ProviderAccountService)
      const polOpt = yield* Effect.serviceOption(ManagedPolicy)
      const regOpt = yield* Effect.serviceOption(AcpRegistryService)
      const secOpt = yield* Effect.serviceOption(SecretProviderRegistry)
      const deps: AgentRuntimeStoreDeps = {
        providerAccounts: Option.getOrUndefined(paOpt),
        policy: Option.getOrUndefined(polOpt),
        registry: Option.getOrUndefined(regOpt),
        secretRegistry: Option.getOrUndefined(secOpt)
      }
      return AgentRuntimeStore.makeEffuseDb(
        {
          db: resolved.db,
          blobRegistry: resolved.blobRegistry,
          liveQueryInvalidator: resolved.liveQueryInvalidator,
          modeOverride: resolved.mode
        },
        deps
      )
    })
  )
}
