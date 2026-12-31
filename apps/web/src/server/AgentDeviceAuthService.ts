// Firm reason: 1 (Zero-install RFC 8628-compatible browser-approved agent device authorization and scoped oa_mcp1.* token management service #14514).
import { createHash, randomBytes } from "node:crypto"
import { type DbApi, type DbError } from "@openagentsinc/server-core/server"
import type { ConversationAccess } from "@openagentsinc/shared/conversation-access.ts"
import { Context, Data, Effect, Layer, Option } from "effect"
import { Auth, type AuthPrincipal } from "./Auth.ts"
import {
  EncryptionKeyService,
  type EncryptionKeyServiceApi
} from "./crypto/EncryptionKeyService.ts"
import { resolveMcpSigningSecret, signMcpAccessToken } from "./crypto/McpTokenCodec.ts"
import { isVaultCryptoV2Envelope } from "./crypto/VaultCryptoV2.ts"
import { makeAgentDeviceCodesRepo } from "./domains/d7-d8-agents-vaults-ops/d7AgentsRepo.ts"
import {
  createLazyMemoryEffuseDeps,
  type LegacyRpcClientLike,
  resolveEffuseDbFromEnvOrContext
} from "./domains/d7-d8-agents-vaults-ops/dbRuntime.ts"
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
  readonly status:
    | "approved"
    | "authorization_pending"
    | "slow_down"
    | "access_denied"
    | "expired_token"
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
  readonly mode: "effuse" | "convex" | "memory"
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
  readonly status: "pending" | "approved" | "denied" | "consumed" | "expired" | "revoked"
  readonly approvedByAccountId?: string | undefined
  readonly approvedTeamId?: string | undefined
  readonly approvedProjectId?: string | undefined
  readonly approvedDefaultAccess?: ConversationAccess | undefined
  readonly approvedScopes?: ReadonlyArray<string> | undefined
  readonly tokenSessionId?: string | undefined
  readonly encryptedToken?: string | undefined
  readonly tokenExpiresAtMs?: number | undefined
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

const mapDbErr = (err: DbError): AgentDeviceAuthError =>
  new AgentDeviceAuthError(err.message, 503, "db_error")

export interface AgentDeviceAuthEffuseDeps {
  readonly db: DbApi
  readonly modeOverride?: "effuse" | "memory" | undefined
  readonly sessionSecret: string
  readonly syncTokens: SyncTokenServiceApi
  readonly teamProjectStore: TeamProjectStoreApi
  readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
}

export class AgentDeviceAuthService extends Context.Service<
  AgentDeviceAuthService,
  AgentDeviceAuthServiceApi
>()("openagents/AgentDeviceAuthService") {
  static readonly makeEffuseDb = (deps: AgentDeviceAuthEffuseDeps): AgentDeviceAuthServiceApi => {
    const secret = resolveSigningSecret(deps.sessionSecret)
    const repo = makeAgentDeviceCodesRepo({ db: deps.db })

    const verifyTeamMembership = (
      accountId: string,
      teamId?: string | undefined
    ): Effect.Effect<string | undefined, AgentDeviceAuthError> =>
      Effect.gen(function* () {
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
      mode: deps.modeOverride ?? "effuse",

      startDeviceAuth: (input) =>
        Effect.gen(function* () {
          const now = input.nowMs ?? Date.now()
          const deviceCode = generateDeviceCode()
          const deviceCodeHash = hashDeviceCode(deviceCode)
          const clientName = (input.clientName ?? "").trim().slice(0, 80) || "Local Coding Agent"
          const requestedScopes = normalizeScopes(input.requestedScopes)
          const teamHint = input.teamHint?.trim().slice(0, 120) || undefined
          const projectHint = input.projectHint?.trim().slice(0, 120) || undefined
          const expiresAtMs = now + DEFAULT_DEVICE_TTL_SEC * 1000
          const cleanOrigin = input.origin.replace(/\/+$/, "")

          let userCode = generateUserCode()
          for (let attempt = 0; attempt < 5; attempt += 1) {
            const created = yield* repo
              .createCode({
                deviceCodeHash,
                userCode,
                clientName,
                requestedScopes,
                teamHint,
                projectHint,
                accessHint: input.accessHint,
                createdMs: now,
                expiresAtMs
              })
              .pipe(Effect.mapError(mapDbErr))
            if (!created.collision) break
            userCode = generateUserCode()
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
        Effect.gen(function* () {
          const userCode = normalizeUserCode(rawUserCode)
          if (userCode.length < 4) {
            return { found: false, userCode }
          }
          const doc = yield* repo.getByUserCode(userCode, nowMs).pipe(Effect.mapError(mapDbErr))
          if (!doc) return { found: false, userCode }
          return {
            found: true,
            userCode: doc.userCode,
            status: doc.status,
            clientName: doc.clientName,
            requestedScopes: doc.requestedScopes,
            ...(doc.teamHint ? { teamHint: doc.teamHint } : {}),
            ...(doc.projectHint ? { projectHint: doc.projectHint } : {}),
            ...(doc.accessHint ? { accessHint: doc.accessHint } : {}),
            expiresAtMs: doc.expiresAtMs,
            expired: nowMs >= doc.expiresAtMs || doc.status === "expired"
          }
        }),

      approveDeviceAuth: (input) =>
        Effect.gen(function* () {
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
          const defaultAccess: ConversationAccess =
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

          const res = yield* repo
            .approveByUserCode({
              accountId: input.principal.accountId,
              userCode,
              approvedTeamId: verifiedTeamId,
              approvedProjectId: cleanProjectId,
              approvedDefaultAccess: defaultAccess,
              approvedScopes: scopes,
              tokenSessionId,
              encryptedToken,
              tokenExpiresAtMs,
              nowMs: now
            })
            .pipe(Effect.mapError(mapDbErr))

          if (res.status === "not_found") {
            return yield* Effect.fail(
              new AgentDeviceAuthError("Verification code not found.", 404, "not_found")
            )
          }
          if (res.status === "expired") {
            return yield* Effect.fail(
              new AgentDeviceAuthError("Verification code has expired.", 409, "expired")
            )
          }
          if (res.status === "already_processed") {
            const st = res.currentStatus ?? "processed"
            return yield* Effect.fail(
              new AgentDeviceAuthError(
                `Verification code was already ${st}.`,
                409,
                `already_${st}`
              )
            )
          }

          return {
            ok: true as const,
            userCode,
            tokenSessionId,
            ...(verifiedTeamId ? { approvedTeamId: verifiedTeamId } : {}),
            approvedDefaultAccess: defaultAccess,
            scopes,
            expiresAtMs: tokenExpiresAtMs
          }
        }),

      denyDeviceAuth: (accountId, rawUserCode, nowMs = Date.now()) =>
        Effect.gen(function* () {
          const userCode = normalizeUserCode(rawUserCode)
          const res = yield* repo
            .denyByUserCode({ accountId, userCode, nowMs })
            .pipe(Effect.mapError(mapDbErr))
          return { ok: res.status === "denied" }
        }),

      pollDeviceAuth: (origin, rawDeviceCode, nowMs = Date.now()) =>
        Effect.gen(function* () {
          const cleanCode = rawDeviceCode.trim()
          if (cleanCode.length === 0) {
            return yield* Effect.fail(
              new AgentDeviceAuthError("device_code is required.", 400, "invalid_request")
            )
          }
          const deviceCodeHash = hashDeviceCode(cleanCode)
          const cleanOrigin = origin.replace(/\/+$/, "")

          const polled = yield* repo
            .pollByDeviceCodeHash(deviceCodeHash, nowMs, MIN_POLL_INTERVAL_MS)
            .pipe(Effect.mapError(mapDbErr))

          if (
            polled.status === "not_found" ||
            polled.status === "expired" ||
            polled.status === "consumed" ||
            polled.status === "revoked"
          ) {
            return { status: "expired_token" as const }
          }
          if (polled.status === "denied") {
            return { status: "access_denied" as const }
          }
          if (polled.status === "pending") {
            return { status: "authorization_pending" as const }
          }
          if (polled.status === "slow_down") {
            return { status: "slow_down" as const }
          }
          if (polled.status !== "approved") {
            return { status: "expired_token" as const }
          }

          const accessToken = yield* decryptTransientToken(
            deps.encryptionService,
            polled.accountId,
            polled.tokenSessionId,
            polled.encryptedToken
          )
          const expiresInSec = Math.max(
            1,
            Math.floor((polled.tokenExpiresAtMs - nowMs) / 1000)
          )
          return {
            status: "approved" as const,
            tokenResponse: {
              access_token: accessToken,
              token_type: "Bearer" as const,
              expires_in: expiresInSec,
              scope: polled.scopes.join(" "),
              account_id: polled.accountId,
              ...(polled.approvedTeamId ? { default_team_id: polled.approvedTeamId } : {}),
              ...(polled.approvedProjectId ? { default_project_id: polled.approvedProjectId } : {}),
              ...(polled.approvedDefaultAccess
                ? { default_access: polled.approvedDefaultAccess }
                : {}),
              mcp_url: `${cleanOrigin}/mcp`,
              mcp_gateway_url: `${cleanOrigin}/mcp/gateway`,
              api_base_url: `${cleanOrigin}/api/v1`
            }
          }
        }),

      issueDirectToken: (input) =>
        Effect.gen(function* () {
          const now = input.nowMs ?? Date.now()
          const verifiedTeamId = yield* verifyTeamMembership(
            input.principal.accountId,
            input.teamId
          )
          const cleanProjectId = input.projectId?.trim() || undefined
          const scopes = normalizeScopes(input.scopes)
          const ttlSec = clampTokenTtl(input.ttlSeconds)
          const tokenExpiresAtMs = now + ttlSec * 1000
          const defaultAccess: ConversationAccess =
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
          yield* repo
            .recordDirectToken({
              deviceCodeHash: syntheticHash,
              userCode: syntheticCode,
              clientName,
              approvedByAccountId: input.principal.accountId,
              approvedTeamId: verifiedTeamId,
              approvedProjectId: cleanProjectId,
              approvedDefaultAccess: defaultAccess,
              approvedScopes: scopes,
              tokenSessionId,
              tokenExpiresAtMs,
              nowMs: now
            })
            .pipe(Effect.ignore)
          return {
            access_token: accessToken,
            token_type: "Bearer" as const,
            token_session_id: tokenSessionId,
            expires_in: ttlSec,
            expires_at_ms: tokenExpiresAtMs,
            scope: scopes.join(" "),
            ...(verifiedTeamId ? { default_team_id: verifiedTeamId } : {}),
            ...(cleanProjectId ? { default_project_id: cleanProjectId } : {}),
            default_access: defaultAccess,
            mcp_url: `${cleanOrigin}/mcp`,
            api_base_url: `${cleanOrigin}/api/v1`
          }
        }),

      listTokens: (accountId, teamId) =>
        repo.listTokensForAccount(accountId, teamId, 50).pipe(Effect.mapError(mapDbErr)),

      revokeToken: (accountId, tokenSessionId, nowMs = Date.now()) =>
        Effect.gen(function* () {
          const cleanSid = tokenSessionId.trim()
          if (cleanSid.length === 0) return { ok: false }
          yield* deps.syncTokens.revokeSession(accountId, cleanSid).pipe(Effect.ignore)
          yield* repo.revokeToken(accountId, cleanSid, nowMs).pipe(Effect.ignore)
          return { ok: true }
        })
    })
  }

  static readonly make = (deps: {
    readonly sessionSecret: string
    readonly syncTokens: SyncTokenServiceApi
    readonly teamProjectStore: TeamProjectStoreApi
    readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
    readonly db?: DbApi | undefined
    /** @deprecated Legacy RPC client shim; production uses `db` (`makeEffuseDb`). */
    readonly convexClient?: LegacyRpcClientLike | null | undefined
  }): AgentDeviceAuthServiceApi => {
    if (deps.db) {
      return AgentDeviceAuthService.makeEffuseDb({
        db: deps.db,
        modeOverride: "effuse",
        sessionSecret: deps.sessionSecret,
        syncTokens: deps.syncTokens,
        teamProjectStore: deps.teamProjectStore,
        encryptionService: deps.encryptionService
      })
    }

    if (!deps.convexClient) {
      const lazy = createLazyMemoryEffuseDeps()
      return AgentDeviceAuthService.makeEffuseDb({
        db: lazy.db,
        modeOverride: "memory",
        sessionSecret: deps.sessionSecret,
        syncTokens: deps.syncTokens,
        teamProjectStore: deps.teamProjectStore,
        encryptionService: deps.encryptionService
      })
    }

    const client = deps.convexClient
    const secret = resolveSigningSecret(deps.sessionSecret)

    const verifyTeamMembership = (
      accountId: string,
      teamId?: string | undefined
    ): Effect.Effect<string | undefined, AgentDeviceAuthError> =>
      Effect.gen(function* () {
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
      mode: "convex",
      startDeviceAuth: (input) =>
        Effect.gen(function* () {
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
          yield* client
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
        Effect.gen(function* () {
          const userCode = normalizeUserCode(rawUserCode)
          if (userCode.length < 4) return { found: false, userCode }
          const doc = yield* client
            .query<(StoredDeviceRecord & { readonly expiresAtMs: number }) | null>(
              "agentDeviceAuth:getDeviceCodeByUserCodeInternal",
              { userCode }
            )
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
        }),
      approveDeviceAuth: (input) =>
        Effect.gen(function* () {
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
          const res = yield* client
            .mutation<{ readonly ok: boolean; readonly reason?: string | undefined }>(
              "agentDeviceAuth:approveDeviceCodeInternal",
              {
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
              }
            )
            .pipe(
              Effect.mapError(
                (e) => new AgentDeviceAuthError(e.message, e.status, "convex_error")
              )
            )
          if (!res.ok) {
            const status =
              res.reason === "not_found" ? 404 : res.reason === "not_team_member" ? 403 : 409
            return yield* Effect.fail(
              new AgentDeviceAuthError(
                `Device code cannot be approved (${res.reason ?? "invalid_state"}).`,
                status,
                res.reason ?? "invalid_state"
              )
            )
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
        client
          .mutation<{ readonly ok: boolean }>("agentDeviceAuth:denyDeviceCodeInternal", {
            userCode: normalizeUserCode(rawUserCode),
            actorAccountId: accountId,
            nowMs
          })
          .pipe(
            Effect.mapError((e) => new AgentDeviceAuthError(e.message, e.status, "convex_error"))
          ),
      pollDeviceAuth: (origin, rawDeviceCode, nowMs = Date.now()) =>
        Effect.gen(function* () {
          const cleanCode = rawDeviceCode.trim()
          if (cleanCode.length === 0) {
            return yield* Effect.fail(
              new AgentDeviceAuthError("device_code is required.", 400, "invalid_request")
            )
          }
          const deviceCodeHash = hashDeviceCode(cleanCode)
          const cleanOrigin = origin.replace(/\/+$/, "")
          const polled = yield* client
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
          if (
            !polled.doc ||
            !polled.encryptedToken ||
            !polled.doc.approvedByAccountId ||
            !polled.doc.tokenSessionId
          ) {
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
              ...(polled.doc.approvedTeamId ? { default_team_id: polled.doc.approvedTeamId } : {}),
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
        }),
      issueDirectToken: (input) =>
        Effect.gen(function* () {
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
          yield* client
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
            .pipe(Effect.ignore)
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
        client
          .query<ReadonlyArray<AgentTokenSummary>>(
            "agentDeviceAuth:listAgentTokensByAccountInternal",
            {
              accountId,
              ...(teamId && teamId.trim().length > 0 ? { teamId: teamId.trim() } : {}),
              limit: 50
            }
          )
          .pipe(
            Effect.mapError((e) => new AgentDeviceAuthError(e.message, e.status, "convex_error"))
          ),
      revokeToken: (accountId, tokenSessionId, nowMs = Date.now()) =>
        Effect.gen(function* () {
          const cleanSid = tokenSessionId.trim()
          if (cleanSid.length === 0) return { ok: false }
          yield* deps.syncTokens.revokeSession(accountId, cleanSid).pipe(Effect.ignore)
          return yield* client
            .mutation<{ readonly ok: boolean }>("agentDeviceAuth:revokeAgentTokenInternal", {
              accountId,
              tokenSessionId: cleanSid,
              nowMs
            })
            .pipe(
              Effect.mapError((e) => new AgentDeviceAuthError(e.message, e.status, "convex_error"))
            )
        })
    })
  }

  static readonly layerFromEnv: Layer.Layer<
    AgentDeviceAuthService,
    never,
    Auth | SyncTokenService | TeamProjectStore
  > = Layer.effect(
    AgentDeviceAuthService,
    Effect.gen(function* () {
      const auth = yield* Auth
      const syncTokens = yield* SyncTokenService
      const teamProjectStore = yield* TeamProjectStore
      const encOpt = yield* Effect.serviceOption(EncryptionKeyService)
      const resolved = yield* resolveEffuseDbFromEnvOrContext()
      return AgentDeviceAuthService.makeEffuseDb({
        db: resolved.db,
        modeOverride: resolved.mode,
        sessionSecret: auth.sessionSecret,
        syncTokens,
        teamProjectStore,
        encryptionService: Option.getOrNull(encOpt)
      })
    })
  )
}
