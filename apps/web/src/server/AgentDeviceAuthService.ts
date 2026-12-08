// Firm reason: 1 (Zero-install RFC 8628-compatible browser-approved agent device authorization and scoped oa_mcp1.* token management service #14514).
import { createHash, randomBytes } from "node:crypto"
import { Context, Data, Effect, Layer } from "effect"
import type { ConversationAccess } from "@openagentsinc/shared/conversation-access.ts"
import { Auth, type AuthPrincipal } from "./Auth.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import {
  EncryptionKeyService,
  type EncryptionKeyServiceApi
} from "./crypto/EncryptionKeyService.ts"
import { resolveMcpSigningSecret, signMcpAccessToken } from "./crypto/McpTokenCodec.ts"
import { isVaultCryptoV2Envelope } from "./crypto/VaultCryptoV2.ts"
import { SyncTokenService, type SyncTokenServiceApi } from "./SyncTokenService.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "./TeamProjectStore.ts"

const CROCKFORD_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
const DEFAULT_DEVICE_TTL_SEC = 900 // 15 minutes
const DEFAULT_POLL_INTERVAL_SEC = 3
const MIN_POLL_INTERVAL_MS = 1_500
const DEFAULT_TOKEN_TTL_SEC = 7 * 24 * 3600 // 7 days
const MAX_TOKEN_TTL_SEC = 90 * 24 * 3600 // 90 days
const ALLOWED_SCOPES = new Set(["mcp:read", "mcp:write", "mcp:desktop"])

export class AgentDeviceAuthError extends Data.TaggedError("AgentDeviceAuthError")<{
  readonly status: number
  readonly code: string
  readonly message: string
}> {
  constructor(message: string, status = 400, code = "device_auth_error") {
    super({ message, status, code })
  }
}

export const normalizeUserCode = (raw: string): string => {
  const alnum = raw.toUpperCase().replace(/[^A-Z0-9]/g, "")
  if (alnum.length === 8) return `${alnum.slice(0, 4)}-${alnum.slice(4)}`
  return raw.trim().toUpperCase()
}

const generateUserCode = (): string => {
  const bytes = randomBytes(8)
  let out = ""
  for (let i = 0; i < 8; i += 1) {
    out += CROCKFORD_ALPHABET[bytes[i]! % CROCKFORD_ALPHABET.length]
    if (i === 3) out += "-"
  }
  return out
}

const generateDeviceCode = (): string =>
  `oadc_${randomBytes(32).toString("base64url")}`

const hashDeviceCode = (deviceCode: string): string =>
  createHash("sha256").update(`oa.device_code.v1:${deviceCode.trim()}`).digest("hex")

const normalizeScopes = (
  requested?: ReadonlyArray<string> | undefined
): ReadonlyArray<string> => {
  const filtered = (requested ?? [])
    .map((s) => s.trim())
    .filter((s) => ALLOWED_SCOPES.has(s))
  if (filtered.length === 0) return ["mcp:read", "mcp:write"]
  return Array.from(new Set(filtered))
}

export interface StartDeviceAuthInput {
  readonly origin: string
  readonly clientName?: string | undefined
  readonly requestedScopes?: ReadonlyArray<string> | undefined
  readonly teamHint?: string | undefined
  readonly projectHint?: string | undefined
  readonly accessHint?: ConversationAccess | undefined
  readonly nowMs?: number | undefined
}

export interface StartDeviceAuthResult {
  readonly device_code: string
  readonly user_code: string
  readonly verification_uri: string
  readonly verification_uri_complete: string
  readonly expires_in: number
  readonly interval: number
}

export interface DeviceCodeLookupResult {
  readonly found: boolean
  readonly userCode: string
  readonly status?: string | undefined
  readonly clientName?: string | undefined
  readonly requestedScopes?: ReadonlyArray<string> | undefined
  readonly teamHint?: string | undefined
  readonly projectHint?: string | undefined
  readonly accessHint?: ConversationAccess | undefined
  readonly expiresAtMs?: number | undefined
  readonly expired?: boolean | undefined
}

export interface ApproveDeviceAuthInput {
  readonly origin: string
  readonly principal: AuthPrincipal
  readonly userCode: string
  readonly teamId?: string | undefined
  readonly projectId?: string | undefined
  readonly defaultAccess?: ConversationAccess | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly ttlSeconds?: number | undefined
  readonly nowMs?: number | undefined
}

export interface PollDeviceAuthResult {
  readonly status: "approved" | "authorization_pending" | "slow_down" | "access_denied" | "expired_token"
  readonly tokenResponse?: {
    readonly access_token: string
    readonly token_type: "Bearer"
    readonly expires_in: number
    readonly scope: string
    readonly account_id: string
    readonly default_team_id?: string | undefined
    readonly default_project_id?: string | undefined
    readonly default_access?: ConversationAccess | undefined
    readonly mcp_url: string
    readonly mcp_gateway_url: string
    readonly api_base_url: string
  } | undefined
}

export interface AgentTokenSummary {
  readonly tokenSessionId: string
  readonly clientName: string
  readonly scopes: ReadonlyArray<string>
  readonly approvedTeamId?: string | undefined
  readonly approvedProjectId?: string | undefined
  readonly approvedDefaultAccess?: ConversationAccess | undefined
  readonly status: string
  readonly createdMs: number
  readonly approvedAtMs?: number | undefined
  readonly tokenExpiresAtMs?: number | undefined
  readonly revokedAtMs?: number | undefined
}

export interface IssueDirectAgentTokenInput {
  readonly origin: string
  readonly principal: AuthPrincipal
  readonly clientName?: string | undefined
  readonly teamId?: string | undefined
  readonly projectId?: string | undefined
  readonly defaultAccess?: ConversationAccess | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly ttlSeconds?: number | undefined
  readonly nowMs?: number | undefined
}

export interface AgentDeviceAuthServiceApi {
  readonly mode: "convex" | "memory"
  readonly startDeviceAuth: (
    input: StartDeviceAuthInput
  ) => Effect.Effect<StartDeviceAuthResult, AgentDeviceAuthError>
  readonly lookupUserCode: (
    userCode: string,
    nowMs?: number
  ) => Effect.Effect<DeviceCodeLookupResult, AgentDeviceAuthError>
  readonly approveDeviceAuth: (
    input: ApproveDeviceAuthInput
  ) => Effect.Effect<
    {
      readonly ok: true
      readonly userCode: string
      readonly tokenSessionId: string
      readonly approvedTeamId?: string | undefined
      readonly approvedDefaultAccess?: ConversationAccess | undefined
      readonly scopes: ReadonlyArray<string>
      readonly expiresAtMs: number
    },
    AgentDeviceAuthError
  >
  readonly denyDeviceAuth: (
    accountId: string,
    userCode: string,
    nowMs?: number
  ) => Effect.Effect<{ readonly ok: boolean }, AgentDeviceAuthError>
  readonly pollDeviceAuth: (
    origin: string,
    deviceCode: string,
    nowMs?: number
  ) => Effect.Effect<PollDeviceAuthResult, AgentDeviceAuthError>
  readonly issueDirectToken: (
    input: IssueDirectAgentTokenInput
  ) => Effect.Effect<
    {
      readonly access_token: string
      readonly token_type: "Bearer"
      readonly token_session_id: string
      readonly expires_in: number
      readonly expires_at_ms: number
      readonly scope: string
      readonly default_team_id?: string | undefined
      readonly default_project_id?: string | undefined
      readonly default_access?: ConversationAccess | undefined
      readonly mcp_url: string
      readonly api_base_url: string
    },
    AgentDeviceAuthError
  >
  readonly listTokens: (
    accountId: string,
    teamId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<AgentTokenSummary>, AgentDeviceAuthError>
  readonly revokeToken: (
    accountId: string,
    tokenSessionId: string,
    nowMs?: number
  ) => Effect.Effect<{ readonly ok: boolean }, AgentDeviceAuthError>
}

interface StoredDeviceRecord {
  readonly deviceCodeHash: string
  readonly userCode: string
  readonly clientName: string
  readonly requestedScopes: ReadonlyArray<string>
  readonly teamHint?: string | undefined
  readonly projectHint?: string | undefined
  readonly accessHint?: ConversationAccess | undefined
  status: "pending" | "approved" | "denied" | "consumed" | "expired" | "revoked"
  approvedByAccountId?: string | undefined
  approvedTeamId?: string | undefined
  approvedProjectId?: string | undefined
  approvedDefaultAccess?: ConversationAccess | undefined
  approvedScopes?: ReadonlyArray<string> | undefined
  tokenSessionId?: string | undefined
  encryptedToken?: string | undefined
  tokenExpiresAtMs?: number | undefined
  approvedAtMs?: number | undefined
  consumedAtMs?: number | undefined
  revokedAtMs?: number | undefined
  lastPolledAtMs?: number | undefined
  readonly createdMs: number
  readonly expiresAtMs: number
}

const resolveSigningSecret = resolveMcpSigningSecret

const clampTokenTtl = (ttlSeconds?: number | undefined): number => {
  if (ttlSeconds === undefined || !Number.isFinite(ttlSeconds)) return DEFAULT_TOKEN_TTL_SEC
  return Math.max(300, Math.min(MAX_TOKEN_TTL_SEC, Math.floor(ttlSeconds)))
}

const encryptTransientToken = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  accountId: string,
  tokenSessionId: string,
  rawToken: string
): Effect.Effect<string, AgentDeviceAuthError> => {
  if (!encryptionService) return Effect.succeed(rawToken)
  return encryptionService
    .encryptRecordString({
      tableName: "agentDeviceCodes",
      tenantScope: "account",
      tenantId: accountId,
      recordId: tokenSessionId,
      plaintext: rawToken,
      subPurpose: "transient_token"
    })
    .pipe(
      Effect.map((r) => r.value),
      Effect.mapError((e) => new AgentDeviceAuthError(e.message, e.status, e.reason))
    )
}

const decryptTransientToken = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  accountId: string,
  tokenSessionId: string,
  stored: string
): Effect.Effect<string, AgentDeviceAuthError> => {
  if (!isVaultCryptoV2Envelope(stored)) return Effect.succeed(stored)
  if (!encryptionService) {
    return Effect.fail(
      new AgentDeviceAuthError("EncryptionKeyService required to unwrap device token.", 503)
    )
  }
  return encryptionService
    .decryptRecordString({
      tableName: "agentDeviceCodes",
      tenantScope: "account",
      tenantId: accountId,
      recordId: tokenSessionId,
      stored,
      subPurpose: "transient_token"
    })
    .pipe(Effect.mapError((e) => new AgentDeviceAuthError(e.message, e.status, e.reason)))
}

export class AgentDeviceAuthService extends Context.Service<
  AgentDeviceAuthService,
  AgentDeviceAuthServiceApi
>()("openagents/AgentDeviceAuthService") {
  static readonly make = (deps: {
    readonly sessionSecret: string
    readonly syncTokens: SyncTokenServiceApi
    readonly teamProjectStore: TeamProjectStoreApi
    readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
    readonly convexClient?: ConvexAdminClientApi | null | undefined
  }): AgentDeviceAuthServiceApi => {
    const secret = resolveSigningSecret(deps.sessionSecret)
    const byHash = new Map<string, StoredDeviceRecord>()
    const byUserCode = new Map<string, StoredDeviceRecord>()

    const verifyTeamMembership = (
      accountId: string,
      teamId?: string | undefined
    ): Effect.Effect<string | undefined, AgentDeviceAuthError> =>
      Effect.gen(function*() {
        const cleanTeam = teamId?.trim() ?? ""
        if (cleanTeam.length === 0) return undefined
        const team = yield* deps.teamProjectStore
          .getTeam(accountId, cleanTeam)
          .pipe(
            Effect.mapError((e) => new AgentDeviceAuthError(e.message, e.status, "team_error"))
          )
        if (!team) {
          return yield* Effect.fail(
            new AgentDeviceAuthError("You are not a member of the selected team.", 403, "forbidden")
          )
        }
        return team.team.id
      })

    const mintScopedToken = (params: {
      readonly origin: string
      readonly principal: AuthPrincipal
      readonly scopes: ReadonlyArray<string>
      readonly ttlSeconds: number
      readonly teamId?: string | undefined
      readonly projectId?: string | undefined
      readonly defaultAccess?: ConversationAccess | undefined
      readonly nowMs: number
    }) => {
      const cleanOrigin = params.origin.replace(/\/+$/, "")
      const tokenSessionId = `ses_mcp_${randomBytes(16).toString("hex")}`
      const accessToken = signMcpAccessToken(
        {
          accountId: params.principal.accountId,
          kind: params.principal.kind,
          label: params.principal.label,
          ...(params.principal.email ? { email: params.principal.email } : {}),
          sessionId: tokenSessionId,
          aud: `${cleanOrigin}/mcp`,
          audiences: [
            `${cleanOrigin}/mcp`,
            `${cleanOrigin}/mcp/gateway`,
            `${cleanOrigin}/api/v1`
          ],
          ...(params.teamId ? { defaultTeamId: params.teamId } : {}),
          ...(params.projectId ? { defaultProjectId: params.projectId } : {}),
          ...(params.defaultAccess ? { defaultAccess: params.defaultAccess } : {}),
          scopes: params.scopes,
          ttlSeconds: params.ttlSeconds
        },
        secret,
        params.nowMs
      )
      return { tokenSessionId, accessToken, cleanOrigin }
    }

    return AgentDeviceAuthService.of({
      mode: deps.convexClient ? "convex" : "memory",

      startDeviceAuth: (input) =>
        Effect.gen(function*() {
          const now = input.nowMs ?? Date.now()
          const deviceCode = generateDeviceCode()
          const deviceCodeHash = hashDeviceCode(deviceCode)
          const userCode = generateUserCode()
          const clientName = (input.clientName ?? "").trim().slice(0, 80) || "Local Coding Agent"
          const requestedScopes = normalizeScopes(input.requestedScopes)
          const teamHint = input.teamHint?.trim().slice(0, 120) || undefined
          const projectHint = input.projectHint?.trim().slice(0, 120) || undefined
          const expiresAtMs = now + DEFAULT_DEVICE_TTL_SEC * 1000
          const cleanOrigin = input.origin.replace(/\/+$/, "")

          if (deps.convexClient) {
            yield* deps.convexClient
              .mutation("agentDeviceAuth:createDeviceCodeInternal", {
                deviceCodeHash,
                userCode,
                clientName,
                requestedScopes: [...requestedScopes],
                ...(teamHint ? { teamHint } : {}),
                ...(projectHint ? { projectHint } : {}),
                ...(input.accessHint ? { accessHint: input.accessHint } : {}),
                createdMs: now,
                expiresAtMs
              })
              .pipe(
                Effect.mapError(
                  (e) => new AgentDeviceAuthError(e.message, e.status, "convex_error")
                )
              )
          } else {
            const rec: StoredDeviceRecord = {
              deviceCodeHash,
              userCode,
              clientName,
              requestedScopes,
              ...(teamHint ? { teamHint } : {}),
              ...(projectHint ? { projectHint } : {}),
              ...(input.accessHint ? { accessHint: input.accessHint } : {}),
              status: "pending",
              createdMs: now,
              expiresAtMs
            }
            byHash.set(deviceCodeHash, rec)
            byUserCode.set(userCode, rec)
          }

          const teamQuery = teamHint ? `&team=${encodeURIComponent(teamHint)}` : ""
          return {
            device_code: deviceCode,
            user_code: userCode,
            verification_uri: `${cleanOrigin}/activate`,
            verification_uri_complete: `${cleanOrigin}/activate?code=${encodeURIComponent(userCode)}${teamQuery}`,
            expires_in: DEFAULT_DEVICE_TTL_SEC,
            interval: DEFAULT_POLL_INTERVAL_SEC
          }
        }),

      lookupUserCode: (rawUserCode, nowMs = Date.now()) =>
        Effect.gen(function*() {
          const userCode = normalizeUserCode(rawUserCode)
          if (userCode.length < 4) {
            return { found: false, userCode }
          }
          if (deps.convexClient) {
            const doc = yield* deps.convexClient
              .query<StoredDeviceRecord | null>("agentDeviceAuth:getDeviceCodeByUserCodeInternal", {
                userCode
              })
              .pipe(
                Effect.mapError(
                  (e) => new AgentDeviceAuthError(e.message, e.status, "convex_error")
                )
              )
            if (!doc) return { found: false, userCode }
            return {
              found: true,
              userCode: doc.userCode,
              status: nowMs >= doc.expiresAtMs && doc.status === "pending" ? "expired" : doc.status,
              clientName: doc.clientName,
              requestedScopes: doc.requestedScopes,
              ...(doc.teamHint ? { teamHint: doc.teamHint } : {}),
              ...(doc.projectHint ? { projectHint: doc.projectHint } : {}),
              ...(doc.accessHint ? { accessHint: doc.accessHint } : {}),
              expiresAtMs: doc.expiresAtMs,
              expired: nowMs >= doc.expiresAtMs
            }
          }
          const rec = byUserCode.get(userCode)
          if (!rec) return { found: false, userCode }
          return {
            found: true,
            userCode: rec.userCode,
            status: nowMs >= rec.expiresAtMs && rec.status === "pending" ? "expired" : rec.status,
            clientName: rec.clientName,
            requestedScopes: rec.requestedScopes,
            ...(rec.teamHint ? { teamHint: rec.teamHint } : {}),
            ...(rec.projectHint ? { projectHint: rec.projectHint } : {}),
            ...(rec.accessHint ? { accessHint: rec.accessHint } : {}),
            expiresAtMs: rec.expiresAtMs,
            expired: nowMs >= rec.expiresAtMs
          }
        }),

      approveDeviceAuth: (input) =>
        Effect.gen(function*() {
          const now = input.nowMs ?? Date.now()
          const userCode = normalizeUserCode(input.userCode)
          const verifiedTeamId = yield* verifyTeamMembership(
            input.principal.accountId,
            input.teamId
          )
          const cleanProjectId = input.projectId?.trim() || undefined
          const scopes = normalizeScopes(input.scopes)
          const ttlSec = clampTokenTtl(input.ttlSeconds)
          const tokenExpiresAtMs = now + ttlSec * 1000
          const defaultAccess: ConversationAccess | undefined =
            input.defaultAccess ?? (verifiedTeamId ? "team" : "private")
          const { tokenSessionId, accessToken } = mintScopedToken({
            origin: input.origin,
            principal: input.principal,
            scopes,
            ttlSeconds: ttlSec,
            teamId: verifiedTeamId,
            projectId: cleanProjectId,
            defaultAccess,
            nowMs: now
          })
          const encryptedToken = yield* encryptTransientToken(
            deps.encryptionService,
            input.principal.accountId,
            tokenSessionId,
            accessToken
          )

          if (deps.convexClient) {
            const res = yield* deps.convexClient
              .mutation<{
                readonly ok: boolean
                readonly reason?: string | undefined
              }>("agentDeviceAuth:approveDeviceCodeInternal", {
                userCode,
                approvedByAccountId: input.principal.accountId,
                ...(verifiedTeamId ? { approvedTeamId: verifiedTeamId } : {}),
                ...(cleanProjectId ? { approvedProjectId: cleanProjectId } : {}),
                ...(defaultAccess ? { approvedDefaultAccess: defaultAccess } : {}),
                approvedScopes: [...scopes],
                tokenSessionId,
                encryptedToken,
                tokenExpiresAtMs,
                nowMs: now
              })
              .pipe(
                Effect.mapError(
                  (e) => new AgentDeviceAuthError(e.message, e.status, "convex_error")
                )
              )
            if (!res.ok) {
              const status =
                res.reason === "not_found"
                  ? 404
                  : res.reason === "not_team_member"
                    ? 403
                    : 409
              return yield* Effect.fail(
                new AgentDeviceAuthError(
                  `Device code cannot be approved (${res.reason ?? "invalid_state"}).`,
                  status,
                  res.reason ?? "invalid_state"
                )
              )
            }
          } else {
            const rec = byUserCode.get(userCode)
            if (!rec) {
              return yield* Effect.fail(
                new AgentDeviceAuthError("Verification code not found.", 404, "not_found")
              )
            }
            if (now >= rec.expiresAtMs || rec.status === "expired") {
              rec.status = "expired"
              return yield* Effect.fail(
                new AgentDeviceAuthError("Verification code has expired.", 409, "expired")
              )
            }
            if (rec.status !== "pending") {
              return yield* Effect.fail(
                new AgentDeviceAuthError(
                  `Verification code was already ${rec.status}.`,
                  409,
                  `already_${rec.status}`
                )
              )
            }
            rec.status = "approved"
            rec.approvedByAccountId = input.principal.accountId
            rec.approvedTeamId = verifiedTeamId
            rec.approvedProjectId = cleanProjectId
            rec.approvedDefaultAccess = defaultAccess
            rec.approvedScopes = [...scopes]
            rec.tokenSessionId = tokenSessionId
            rec.encryptedToken = encryptedToken
            rec.tokenExpiresAtMs = tokenExpiresAtMs
            rec.approvedAtMs = now
          }

          return {
            ok: true as const,
            userCode,
            tokenSessionId,
            ...(verifiedTeamId ? { approvedTeamId: verifiedTeamId } : {}),
            ...(defaultAccess ? { approvedDefaultAccess: defaultAccess } : {}),
            scopes,
            expiresAtMs: tokenExpiresAtMs
          }
        }),

      denyDeviceAuth: (accountId, rawUserCode, nowMs = Date.now()) =>
        Effect.gen(function*() {
          const userCode = normalizeUserCode(rawUserCode)
          if (deps.convexClient) {
            return yield* deps.convexClient
              .mutation<{ readonly ok: boolean }>("agentDeviceAuth:denyDeviceCodeInternal", {
                userCode,
                actorAccountId: accountId,
                nowMs
              })
              .pipe(
                Effect.mapError(
                  (e) => new AgentDeviceAuthError(e.message, e.status, "convex_error")
                )
              )
          }
          const rec = byUserCode.get(userCode)
          if (!rec || rec.status !== "pending") return { ok: false }
          rec.status = "denied"
          rec.approvedAtMs = nowMs
          return { ok: true }
        }),

      pollDeviceAuth: (origin, rawDeviceCode, nowMs = Date.now()) =>
        Effect.gen(function*() {
          const cleanCode = rawDeviceCode.trim()
          if (cleanCode.length === 0) {
            return yield* Effect.fail(
              new AgentDeviceAuthError("device_code is required.", 400, "invalid_request")
            )
          }
          const deviceCodeHash = hashDeviceCode(cleanCode)
          const cleanOrigin = origin.replace(/\/+$/, "")

          if (deps.convexClient) {
            const polled = yield* deps.convexClient
              .mutation<{
                readonly outcome:
                  | "authorization_pending"
                  | "approved"
                  | "access_denied"
                  | "expired_token"
                  | "not_found"
                  | "slow_down"
                readonly doc: StoredDeviceRecord | null
                readonly encryptedToken?: string | undefined
              }>("agentDeviceAuth:pollDeviceCodeInternal", {
                deviceCodeHash,
                minIntervalMs: MIN_POLL_INTERVAL_MS,
                nowMs
              })
              .pipe(
                Effect.mapError(
                  (e) => new AgentDeviceAuthError(e.message, e.status, "convex_error")
                )
              )
            if (polled.outcome === "not_found" || polled.outcome === "expired_token") {
              return { status: "expired_token" as const }
            }
            if (
              polled.outcome === "authorization_pending" ||
              polled.outcome === "slow_down" ||
              polled.outcome === "access_denied"
            ) {
              return { status: polled.outcome }
            }
            if (!polled.doc || !polled.encryptedToken || !polled.doc.approvedByAccountId || !polled.doc.tokenSessionId) {
              return { status: "expired_token" as const }
            }
            const accessToken = yield* decryptTransientToken(
              deps.encryptionService,
              polled.doc.approvedByAccountId,
              polled.doc.tokenSessionId,
              polled.encryptedToken
            )
            const scopes = polled.doc.approvedScopes ?? polled.doc.requestedScopes
            const expiresInSec = Math.max(
              1,
              Math.floor(((polled.doc.tokenExpiresAtMs ?? nowMs + 3600_000) - nowMs) / 1000)
            )
            return {
              status: "approved" as const,
              tokenResponse: {
                access_token: accessToken,
                token_type: "Bearer" as const,
                expires_in: expiresInSec,
                scope: scopes.join(" "),
                account_id: polled.doc.approvedByAccountId,
                ...(polled.doc.approvedTeamId
                  ? { default_team_id: polled.doc.approvedTeamId }
                  : {}),
                ...(polled.doc.approvedProjectId
                  ? { default_project_id: polled.doc.approvedProjectId }
                  : {}),
                ...(polled.doc.approvedDefaultAccess
                  ? { default_access: polled.doc.approvedDefaultAccess }
                  : {}),
                mcp_url: `${cleanOrigin}/mcp`,
                mcp_gateway_url: `${cleanOrigin}/mcp/gateway`,
                api_base_url: `${cleanOrigin}/api/v1`
              }
            }
          }

          const rec = byHash.get(deviceCodeHash)
          if (!rec) return { status: "expired_token" as const }
          if ((rec.status === "pending" || rec.status === "approved") && nowMs >= rec.expiresAtMs) {
            rec.status = "expired"
            rec.encryptedToken = undefined
            return { status: "expired_token" as const }
          }
          if (rec.status === "expired" || rec.status === "consumed" || rec.status === "revoked") {
            return { status: "expired_token" as const }
          }
          if (rec.status === "denied") {
            return { status: "access_denied" as const }
          }
          if (rec.status === "pending") {
            const tooFast =
              rec.lastPolledAtMs !== undefined &&
              nowMs - rec.lastPolledAtMs < MIN_POLL_INTERVAL_MS
            rec.lastPolledAtMs = nowMs
            return { status: tooFast ? ("slow_down" as const) : ("authorization_pending" as const) }
          }
          const cipher = rec.encryptedToken
          rec.status = "consumed"
          rec.encryptedToken = undefined
          rec.consumedAtMs = nowMs
          rec.lastPolledAtMs = nowMs
          if (!cipher || !rec.approvedByAccountId || !rec.tokenSessionId) {
            return { status: "expired_token" as const }
          }
          const accessToken = yield* decryptTransientToken(
            deps.encryptionService,
            rec.approvedByAccountId,
            rec.tokenSessionId,
            cipher
          )
          const scopes = rec.approvedScopes ?? rec.requestedScopes
          const expiresInSec = Math.max(
            1,
            Math.floor(((rec.tokenExpiresAtMs ?? nowMs + 3600_000) - nowMs) / 1000)
          )
          return {
            status: "approved" as const,
            tokenResponse: {
              access_token: accessToken,
              token_type: "Bearer" as const,
              expires_in: expiresInSec,
              scope: scopes.join(" "),
              account_id: rec.approvedByAccountId,
              ...(rec.approvedTeamId ? { default_team_id: rec.approvedTeamId } : {}),
              ...(rec.approvedProjectId ? { default_project_id: rec.approvedProjectId } : {}),
              ...(rec.approvedDefaultAccess
                ? { default_access: rec.approvedDefaultAccess }
                : {}),
              mcp_url: `${cleanOrigin}/mcp`,
              mcp_gateway_url: `${cleanOrigin}/mcp/gateway`,
              api_base_url: `${cleanOrigin}/api/v1`
            }
          }
        }),

      issueDirectToken: (input) =>
        Effect.gen(function*() {
          const now = input.nowMs ?? Date.now()
          const verifiedTeamId = yield* verifyTeamMembership(
            input.principal.accountId,
            input.teamId
          )
          const cleanProjectId = input.projectId?.trim() || undefined
          const scopes = normalizeScopes(input.scopes)
          const ttlSec = clampTokenTtl(input.ttlSeconds)
          const tokenExpiresAtMs = now + ttlSec * 1000
          const defaultAccess: ConversationAccess | undefined =
            input.defaultAccess ?? (verifiedTeamId ? "team" : "private")
          const clientName = (input.clientName ?? "").trim().slice(0, 80) || "Scoped Agent Token"
          const { tokenSessionId, accessToken, cleanOrigin } = mintScopedToken({
            origin: input.origin,
            principal: input.principal,
            scopes,
            ttlSeconds: ttlSec,
            teamId: verifiedTeamId,
            projectId: cleanProjectId,
            defaultAccess,
            nowMs: now
          })
          const syntheticHash = hashDeviceCode(`direct:${tokenSessionId}`)
          const syntheticCode = `TOK-${tokenSessionId.slice(-4).toUpperCase()}`
          if (deps.convexClient) {
            yield* deps.convexClient
              .mutation("agentDeviceAuth:recordIssuedAgentTokenInternal", {
                deviceCodeHash: syntheticHash,
                userCode: syntheticCode,
                clientName,
                approvedByAccountId: input.principal.accountId,
                ...(verifiedTeamId ? { approvedTeamId: verifiedTeamId } : {}),
                ...(cleanProjectId ? { approvedProjectId: cleanProjectId } : {}),
                ...(defaultAccess ? { approvedDefaultAccess: defaultAccess } : {}),
                approvedScopes: [...scopes],
                tokenSessionId,
                tokenExpiresAtMs,
                nowMs: now
              })
              .pipe(Effect.catch(() => Effect.void))
          } else {
            byHash.set(syntheticHash, {
              deviceCodeHash: syntheticHash,
              userCode: syntheticCode,
              clientName,
              requestedScopes: scopes,
              status: "consumed",
              approvedByAccountId: input.principal.accountId,
              approvedTeamId: verifiedTeamId,
              approvedProjectId: cleanProjectId,
              approvedDefaultAccess: defaultAccess,
              approvedScopes: scopes,
              tokenSessionId,
              tokenExpiresAtMs,
              approvedAtMs: now,
              consumedAtMs: now,
              createdMs: now,
              expiresAtMs: tokenExpiresAtMs
            })
          }
          return {
            access_token: accessToken,
            token_type: "Bearer" as const,
            token_session_id: tokenSessionId,
            expires_in: ttlSec,
            expires_at_ms: tokenExpiresAtMs,
            scope: scopes.join(" "),
            ...(verifiedTeamId ? { default_team_id: verifiedTeamId } : {}),
            ...(cleanProjectId ? { default_project_id: cleanProjectId } : {}),
            ...(defaultAccess ? { default_access: defaultAccess } : {}),
            mcp_url: `${cleanOrigin}/mcp`,
            api_base_url: `${cleanOrigin}/api/v1`
          }
        }),

      listTokens: (accountId, teamId) =>
        Effect.gen(function*() {
          if (deps.convexClient) {
            return yield* deps.convexClient
              .query<ReadonlyArray<AgentTokenSummary>>(
                "agentDeviceAuth:listAgentTokensByAccountInternal",
                {
                  accountId,
                  ...(teamId && teamId.trim().length > 0 ? { teamId: teamId.trim() } : {}),
                  limit: 50
                }
              )
              .pipe(
                Effect.mapError(
                  (e) => new AgentDeviceAuthError(e.message, e.status, "convex_error")
                )
              )
          }
          const cleanTeam = teamId?.trim() ?? ""
          return Array.from(byHash.values())
            .filter(
              (r) =>
                r.approvedByAccountId === accountId &&
                Boolean(r.tokenSessionId) &&
                (cleanTeam.length === 0 || r.approvedTeamId === cleanTeam)
            )
            .sort((a, b) => b.createdMs - a.createdMs)
            .map((r) => ({
              tokenSessionId: r.tokenSessionId!,
              clientName: r.clientName,
              scopes: r.approvedScopes ?? r.requestedScopes,
              ...(r.approvedTeamId ? { approvedTeamId: r.approvedTeamId } : {}),
              ...(r.approvedProjectId ? { approvedProjectId: r.approvedProjectId } : {}),
              ...(r.approvedDefaultAccess
                ? { approvedDefaultAccess: r.approvedDefaultAccess }
                : {}),
              status: r.status,
              createdMs: r.createdMs,
              ...(r.approvedAtMs !== undefined ? { approvedAtMs: r.approvedAtMs } : {}),
              ...(r.tokenExpiresAtMs !== undefined
                ? { tokenExpiresAtMs: r.tokenExpiresAtMs }
                : {}),
              ...(r.revokedAtMs !== undefined ? { revokedAtMs: r.revokedAtMs } : {})
            }))
        }),

      revokeToken: (accountId, tokenSessionId, nowMs = Date.now()) =>
        Effect.gen(function*() {
          const cleanSid = tokenSessionId.trim()
          if (cleanSid.length === 0) return { ok: false }
          yield* deps.syncTokens
            .revokeSession(accountId, cleanSid)
            .pipe(Effect.catch(() => Effect.void))
          if (deps.convexClient) {
            return yield* deps.convexClient
              .mutation<{ readonly ok: boolean }>("agentDeviceAuth:revokeAgentTokenInternal", {
                accountId,
                tokenSessionId: cleanSid,
                nowMs
              })
              .pipe(
                Effect.mapError(
                  (e) => new AgentDeviceAuthError(e.message, e.status, "convex_error")
                )
              )
          }
          for (const rec of byHash.values()) {
            if (rec.tokenSessionId === cleanSid && rec.approvedByAccountId === accountId) {
              rec.status = "revoked"
              rec.encryptedToken = undefined
              rec.revokedAtMs = nowMs
              return { ok: true }
            }
          }
          return { ok: true }
        })
    })
  }

  static readonly layerFromEnv: Layer.Layer<
    AgentDeviceAuthService,
    never,
    Auth | SyncTokenService | TeamProjectStore
  > = Layer.effect(
    AgentDeviceAuthService,
    Effect.gen(function*() {
      const auth = yield* Auth
      const syncTokens = yield* SyncTokenService
      const teamProjectStore = yield* TeamProjectStore
      const encOpt = yield* Effect.serviceOption(EncryptionKeyService)
      const convexEnv = resolveConvexAdminEnv()
      return AgentDeviceAuthService.make({
        sessionSecret: auth.sessionSecret,
        syncTokens,
        teamProjectStore,
        encryptionService: encOpt._tag === "Some" ? encOpt.value : null,
        convexClient: convexEnv ? ConvexAdminClient.make(convexEnv) : null
      })
    })
  )
}
