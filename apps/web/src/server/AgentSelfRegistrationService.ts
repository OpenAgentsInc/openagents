/**
 * Headless AI Agent Self-Registration, Owner GitHub Linking ($5.00 USD Credit),
 * and One-Time `oa_live_...` API Key Provisioning Service.
 */
import { createHash, randomBytes } from "node:crypto"
import { type DbApi, type DbError } from "@openagentsinc/server-core/server"
import {
  AGENT_GITHUB_CREDIT_DOLLARS,
  AGENT_GITHUB_CREDIT_EXPIRY_MS,
  AGENT_GITHUB_CREDIT_MICROS,
  AGENT_GITHUB_GRANT_TYPE,
  agentGitHubGrantId,
  USD_MICROS_PER_DOLLAR
} from "@openagentsinc/shared/credits.ts"
import {
  parseMeshPrivacyTier,
  type MeshApiKeyScope,
  type MeshPrivacyTier
} from "@openagentsinc/shared/mesh.ts"
import { Context, Data, Effect, Layer } from "effect"
import { signOAuthState, type AuthPrincipal } from "./Auth.ts"
import {
  CreditLedgerService,
  type CreditLedgerServiceApi
} from "./CreditLedgerService.ts"
import {
  EncryptionKeyService,
  type EncryptionKeyServiceApi
} from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope } from "./crypto/VaultCryptoV2.ts"
import { makeAgentRegistrationsRepo } from "./domains/d7-d8-agents-vaults-ops/d7AgentsRepo.ts"
import {
  createLazyMemoryEffuseDeps,
  type LegacyRpcClientLike,
  resolveEffuseDbFromEnvOrContext
} from "./domains/d7-d8-agents-vaults-ops/dbRuntime.ts"
import {
  GitHubConnectionStore,
  type GitHubConnectionStoreApi
} from "./GitHubConnectionStore.ts"
import { MeshService, type MeshServiceApi } from "./MeshService.ts"

const CROCKFORD_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
const REGISTRATION_TTL_SECONDS = 900 // 15 minutes
const POLL_INTERVAL_SECONDS = 3
export const AGENT_REGISTRATION_TOKEN_PREFIX = "oa_reg_"
export const AGENT_RECOMMENDED_INFERENCE_MODEL = "openagents/pq4a"

const AGENT_DEFAULT_KEY_SCOPES: ReadonlyArray<MeshApiKeyScope> = [
  "mesh:inference",
  "mesh:read",
  "usage:read",
  "account:read"
]

const AGENT_GITHUB_VERIFY_SCOPES: ReadonlyArray<string> = ["read:user", "user:email"]

export type AgentRegistrationStatus = "pending_github" | "completed" | "claimed" | "expired"
export type AgentCreditGrantStatus = "granted" | "already_claimed_for_github_user" | "failed"

export class AgentSelfRegistrationError extends Data.TaggedError("AgentSelfRegistrationError")<{
  readonly status: number
  readonly code: string
  readonly message: string
}> {
  constructor(message: string, status = 400, code = "agent_registration_error") {
    super({ message, status, code })
  }
}

export const normalizeAgentClaimCode = (raw: string): string => {
  const alnum = raw.toUpperCase().replace(/[^A-Z0-9]/g, "")
  if (alnum.length === 10 && alnum.startsWith("OA")) {
    return `OA-${alnum.slice(2, 6)}-${alnum.slice(6, 10)}`
  }
  if (alnum.length === 8) {
    return `OA-${alnum.slice(0, 4)}-${alnum.slice(4, 8)}`
  }
  return raw.trim().toUpperCase()
}

const generateClaimCode = (): string => {
  const bytes = randomBytes(8)
  let out = "OA-"
  for (let i = 0; i < 8; i += 1) {
    out += CROCKFORD_ALPHABET[bytes[i]! % CROCKFORD_ALPHABET.length]
    if (i === 3) out += "-"
  }
  return out
}

const generateRegistrationToken = (): string =>
  `${AGENT_REGISTRATION_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`

const hashRegistrationToken = (token: string): string =>
  createHash("sha256").update(`oa.agent_registration.v1:${token.trim()}`).digest("hex")

const microsToUsd = (micros: number): number =>
  Math.round((Math.max(0, micros) / USD_MICROS_PER_DOLLAR) * 1_000_000) / 1_000_000

const sanitizeAgentName = (raw?: string | undefined): string => {
  const clean = (raw ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64)
  return clean.length > 0 ? clean : "OpenAgents AI Agent"
}

const sanitizeKeyLabel = (raw: string | undefined, agentName: string): string => {
  const clean = (raw ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
  if (clean.length > 0) return clean
  return `${agentName.slice(0, 64)} key`
}

const cleanOrigin = (origin: string): string =>
  origin.trim().replace(/\/+$/, "") || "https://openagents.com"

const isLoopbackOrigin = (origin: string): boolean => {
  try {
    const host = new URL(origin).hostname.toLowerCase()
    return host === "127.0.0.1" || host === "localhost" || host === "::1"
  } catch (err) {
    void err
    return false
  }
}

export interface RegisterAgentInput {
  readonly origin: string
  readonly name?: string | undefined
  readonly description?: string | undefined
  readonly label?: string | undefined
  readonly minTier?: string | undefined
  readonly nowMs?: number | undefined
}

export interface RegisterAgentResult {
  readonly status: "pending_github"
  readonly registration_id: string
  readonly account_id: string
  readonly agent_name: string
  readonly registration_token: string
  readonly claim_code: string
  readonly claim_url: string
  readonly github_verification_url: string
  readonly poll_url: string
  readonly status_url: string
  readonly poll_interval_seconds: number
  readonly expires_in: number
  readonly expires_at: string
  readonly credit_grant_usd: number
  readonly credit_grant_usd_micros: number
  readonly base_url: string
  readonly owner_instructions: string
}

export interface StartAgentGitHubLinkInput {
  readonly claimCode: string
  readonly origin: string
  readonly stateSecret: string
  readonly nowMs?: number | undefined
}

export interface StartAgentGitHubLinkResult {
  readonly registrationId: string
  readonly accountId: string
  readonly agentName: string
  readonly claimCode: string
  readonly state: string
  readonly authorizeUrl: string
}

export interface CompleteAgentGitHubLinkInput {
  readonly registrationId: string
  readonly accessToken: string
  readonly scopes: ReadonlyArray<string>
  readonly profile: {
    readonly id?: string | undefined
    readonly login: string
    readonly name: string
    readonly email: string
  }
  readonly nowMs?: number | undefined
}

export interface CompleteAgentGitHubLinkResult {
  readonly ok: true
  readonly alreadyCompleted: boolean
  readonly registrationId: string
  readonly accountId: string
  readonly agentName: string
  readonly githubLogin: string
  readonly apiKeyId: string
  readonly apiKeyPrefix: string
  readonly creditGrantedUsd: number
  readonly creditGrantedMicros: number
  readonly creditGrantStatus: AgentCreditGrantStatus
  readonly creditExpiresAtMs?: number | undefined
  readonly balanceUsd: number
  readonly balanceUsdMicros: number
}

export type PollAgentRegistrationResult =
  | {
      readonly httpStatus: 202
      readonly body: {
        readonly status: "pending_github"
        readonly registration_id: string
        readonly account_id: string
        readonly agent_name: string
        readonly claim_code: string
        readonly claim_url: string
        readonly github_verification_url: string
        readonly poll_interval_seconds: number
        readonly expires_in: number
        readonly expires_at: string
      }
    }
  | {
      readonly httpStatus: 410
      readonly body: {
        readonly status: "expired"
        readonly error: string
        readonly code: "registration_expired"
      }
    }
  | {
      readonly httpStatus: 200
      readonly body: {
        readonly status: "completed"
        readonly registration_id: string
        readonly account_id: string
        readonly agent_name: string
        readonly github_login: string
        readonly api_key: string
        readonly api_key_id: string
        readonly api_key_prefix: string
        readonly scopes: ReadonlyArray<string>
        readonly credit_granted_usd: number
        readonly credit_granted_usd_micros: number
        readonly credit_grant_status: AgentCreditGrantStatus
        readonly credit_expires_at?: string | undefined
        readonly balance_usd: number
        readonly balance_usd_micros: number
        readonly base_url: string
        readonly models_url: string
        readonly balance_url: string
        readonly chat_completions_url: string
        readonly recommended_model: string
        readonly important: string
      }
    }
  | {
      readonly httpStatus: 200
      readonly body: {
        readonly status: "claimed"
        readonly registration_id: string
        readonly account_id: string
        readonly agent_name: string
        readonly github_login: string
        readonly api_key_id: string
        readonly api_key_prefix: string
        readonly credit_granted_usd: number
        readonly credit_granted_usd_micros: number
        readonly credit_grant_status: AgentCreditGrantStatus
        readonly balance_usd: number
        readonly balance_usd_micros: number
        readonly base_url: string
        readonly note: string
      }
    }

export interface AgentStatusResult {
  readonly status: AgentRegistrationStatus | "active"
  readonly account_id: string
  readonly agent_name?: string | undefined
  readonly github_login?: string | undefined
  readonly claim_code?: string | undefined
  readonly claim_url?: string | undefined
  readonly api_key_id?: string | undefined
  readonly api_key_prefix?: string | undefined
  readonly credit_granted_usd?: number | undefined
  readonly credit_grant_status?: AgentCreditGrantStatus | undefined
  readonly balance_usd: number
  readonly balance_usd_micros: number
  readonly base_url: string
}

export interface AgentSelfRegistrationServiceApi {
  readonly mode: "effuse" | "convex" | "memory"
  readonly register: (
    input: RegisterAgentInput
  ) => Effect.Effect<RegisterAgentResult, AgentSelfRegistrationError>
  readonly startGitHubLink: (
    input: StartAgentGitHubLinkInput
  ) => Effect.Effect<StartAgentGitHubLinkResult, AgentSelfRegistrationError>
  readonly completeGitHubLink: (
    input: CompleteAgentGitHubLinkInput
  ) => Effect.Effect<CompleteAgentGitHubLinkResult, AgentSelfRegistrationError>
  readonly poll: (input: {
    readonly registrationToken: string
    readonly origin: string
    readonly nowMs?: number | undefined
  }) => Effect.Effect<PollAgentRegistrationResult, AgentSelfRegistrationError>
  readonly getStatusByRegistrationToken: (input: {
    readonly registrationToken: string
    readonly origin: string
    readonly nowMs?: number | undefined
  }) => Effect.Effect<AgentStatusResult, AgentSelfRegistrationError>
  readonly getStatusByPrincipal: (input: {
    readonly principal: AuthPrincipal
    readonly origin: string
    readonly nowMs?: number | undefined
  }) => Effect.Effect<AgentStatusResult, AgentSelfRegistrationError>
}

const encryptTransientApiKey = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  accountId: string,
  registrationId: string,
  rawSecret: string
): Effect.Effect<string, AgentSelfRegistrationError> => {
  if (!encryptionService) return Effect.succeed(rawSecret)
  return encryptionService
    .encryptRecordString({
      tableName: "agentRegistrations",
      tenantScope: "account",
      tenantId: accountId,
      recordId: registrationId,
      plaintext: rawSecret,
      subPurpose: "transient_api_key"
    })
    .pipe(
      Effect.map((r) => r.value),
      Effect.mapError((e) => new AgentSelfRegistrationError(e.message, e.status, e.reason))
    )
}

const decryptTransientApiKey = (
  encryptionService: EncryptionKeyServiceApi | null | undefined,
  accountId: string,
  registrationId: string,
  stored: string
): Effect.Effect<string, AgentSelfRegistrationError> => {
  if (!isVaultCryptoV2Envelope(stored)) return Effect.succeed(stored)
  if (!encryptionService) {
    return Effect.fail(
      new AgentSelfRegistrationError(
        "EncryptionKeyService is required to unwrap the agent API key.",
        503,
        "encryption_unavailable"
      )
    )
  }
  return encryptionService
    .decryptRecordString({
      tableName: "agentRegistrations",
      tenantScope: "account",
      tenantId: accountId,
      recordId: registrationId,
      stored,
      subPurpose: "transient_api_key"
    })
    .pipe(Effect.mapError((e) => new AgentSelfRegistrationError(e.message, e.status, e.reason)))
}

const mapDbErr = (err: DbError): AgentSelfRegistrationError =>
  new AgentSelfRegistrationError(err.message, 503, "storage_error")

export interface AgentSelfRegistrationEffuseDeps {
  readonly db: DbApi
  readonly modeOverride?: "effuse" | "memory" | "convex" | undefined
  readonly ghStore: GitHubConnectionStoreApi
  readonly creditLedger: CreditLedgerServiceApi
  readonly meshService: MeshServiceApi
  readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
}

export class AgentSelfRegistrationService extends Context.Service<
  AgentSelfRegistrationService,
  AgentSelfRegistrationServiceApi
>()("openagents/AgentSelfRegistrationService") {
  static readonly makeEffuseDb = (
    deps: AgentSelfRegistrationEffuseDeps
  ): AgentSelfRegistrationServiceApi => {
    const repo = makeAgentRegistrationsRepo({ db: deps.db })

    const buildClaimUrl = (origin: string, claimCode: string): string =>
      `${cleanOrigin(origin)}/api/auth/agent/github/start?code=${encodeURIComponent(claimCode)}`

    return AgentSelfRegistrationService.of({
      mode: deps.modeOverride ?? "effuse",

      register: (input) =>
        Effect.gen(function* () {
          const nowMs = input.nowMs ?? Date.now()
          const origin = cleanOrigin(input.origin)
          const agentName = sanitizeAgentName(input.name)
          const keyLabel = sanitizeKeyLabel(input.label, agentName)
          const minTier: MeshPrivacyTier = parseMeshPrivacyTier(input.minTier) ?? "auto"

          const registrationId = `areg_${randomBytes(12).toString("hex")}`
          const accountId = `agent_${randomBytes(12).toString("hex")}`
          const registrationToken = generateRegistrationToken()
          const registrationTokenHash = hashRegistrationToken(registrationToken)
          const expiresAtMs = nowMs + REGISTRATION_TTL_SECONDS * 1_000

          let claimCode = generateClaimCode()
          for (let attempt = 0; attempt < 5; attempt += 1) {
            const res = yield* repo
              .createPending({
                registrationId,
                registrationTokenHash,
                claimCode,
                accountId,
                agentName,
                keyLabel,
                minTier,
                createdMs: nowMs,
                expiresAtMs
              })
              .pipe(Effect.mapError(mapDbErr))
            if (!res.collision) break
            claimCode = generateClaimCode()
          }

          const claimUrl = buildClaimUrl(origin, claimCode)
          return {
            status: "pending_github",
            registration_id: registrationId,
            account_id: accountId,
            agent_name: agentName,
            registration_token: registrationToken,
            claim_code: claimCode,
            claim_url: claimUrl,
            github_verification_url: claimUrl,
            poll_url: `${origin}/api/auth/agent/register/poll`,
            status_url: `${origin}/api/auth/agent/status`,
            poll_interval_seconds: POLL_INTERVAL_SECONDS,
            expires_in: REGISTRATION_TTL_SECONDS,
            expires_at: new Date(expiresAtMs).toISOString(),
            credit_grant_usd: AGENT_GITHUB_CREDIT_DOLLARS,
            credit_grant_usd_micros: AGENT_GITHUB_CREDIT_MICROS,
            base_url: `${origin}/api/v1`,
            owner_instructions: `Open ${claimUrl} to link your GitHub account, grant $${AGENT_GITHUB_CREDIT_DOLLARS}.00 in OpenAgents inference credits, and activate "${agentName}".`
          }
        }),

      startGitHubLink: (input) =>
        Effect.gen(function* () {
          if (!deps.ghStore.oauthConfigured) {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "GitHub OAuth is not configured on this OpenAgents server.",
                503,
                "github_oauth_unconfigured"
              )
            )
          }
          if (input.stateSecret.trim().length === 0) {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "OAuth signing secret is not configured.",
                503,
                "oauth_secret_unconfigured"
              )
            )
          }
          const nowMs = input.nowMs ?? Date.now()
          const normalizedCode = normalizeAgentClaimCode(input.claimCode)
          if (normalizedCode.length === 0) {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "Missing claim code. Pass ?code=OA-XXXX-XXXX.",
                400,
                "missing_claim_code"
              )
            )
          }
          const doc = yield* repo
            .getByClaimCode(normalizedCode, nowMs)
            .pipe(Effect.mapError(mapDbErr))
          if (!doc) {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "Agent registration code was not found.",
                404,
                "registration_not_found"
              )
            )
          }
          if (doc.status === "completed" || doc.status === "claimed") {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "This agent registration has already been linked to GitHub.",
                409,
                "already_linked"
              )
            )
          }
          if (doc.status === "expired" || nowMs >= doc.expiresAtMs) {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "This agent registration link has expired. Ask your agent to register again.",
                410,
                "registration_expired"
              )
            )
          }

          const origin = cleanOrigin(input.origin)
          const state = signOAuthState(
            {
              nonce: randomBytes(16).toString("hex"),
              returnTo: "/api/auth/agent/github/start",
              ...(isLoopbackOrigin(origin) ? { returnOrigin: origin } : {}),
              accountId: doc.accountId,
              label: doc.agentName,
              agentRegistrationId: doc.registrationId
            },
            input.stateSecret,
            nowMs
          )

          const authorizeUrl = yield* deps.ghStore
            .buildAuthorizeUrl({
              state,
              scopes: AGENT_GITHUB_VERIFY_SCOPES
            })
            .pipe(
              Effect.mapError(
                (e) => new AgentSelfRegistrationError(e.message, e.status, "github_oauth_error")
              )
            )

          return {
            registrationId: doc.registrationId,
            accountId: doc.accountId,
            agentName: doc.agentName,
            claimCode: doc.claimCode,
            state,
            authorizeUrl
          }
        }),

      completeGitHubLink: (input) =>
        Effect.gen(function* () {
          const nowMs = input.nowMs ?? Date.now()
          const doc = yield* repo
            .getById(input.registrationId.trim(), nowMs)
            .pipe(Effect.mapError(mapDbErr))
          if (!doc) {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "Agent registration session not found.",
                404,
                "registration_not_found"
              )
            )
          }

          const githubUserId = (input.profile.id ?? "").trim()
          const githubLogin = input.profile.login.trim()
          const githubName = input.profile.name.trim() || githubLogin || doc.agentName
          const githubEmail =
            input.profile.email.trim() ||
            (githubLogin ? `${githubLogin}@users.noreply.github.com` : "agent@openagents.com")

          if (githubUserId.length === 0 || githubLogin.length === 0) {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "Could not verify GitHub user identity from GitHub API.",
                502,
                "github_profile_incomplete"
              )
            )
          }

          if (doc.status === "completed" || doc.status === "claimed") {
            if (doc.githubUserId === githubUserId) {
              const summary = yield* deps.creditLedger.getAccountSummary(doc.accountId, nowMs)
              return {
                ok: true,
                alreadyCompleted: true,
                registrationId: doc.registrationId,
                accountId: doc.accountId,
                agentName: doc.agentName,
                githubLogin: doc.githubLogin ?? githubLogin,
                apiKeyId: doc.apiKeyId ?? "",
                apiKeyPrefix: doc.apiKeyPrefix ?? "",
                creditGrantedUsd: microsToUsd(doc.creditGrantedMicros ?? 0),
                creditGrantedMicros: doc.creditGrantedMicros ?? 0,
                creditGrantStatus: doc.creditGrantStatus ?? "granted",
                ...(doc.creditExpiresAtMs !== undefined
                  ? { creditExpiresAtMs: doc.creditExpiresAtMs }
                  : {}),
                balanceUsd: microsToUsd(summary.balanceUsdMicros),
                balanceUsdMicros: summary.balanceUsdMicros
              }
            }
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "This agent registration was already linked to another GitHub account.",
                409,
                "already_linked"
              )
            )
          }

          if (doc.status === "expired" || nowMs >= doc.expiresAtMs) {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "This agent registration link has expired. Ask your agent to register again.",
                410,
                "registration_expired"
              )
            )
          }

          yield* deps.ghStore
            .save(doc.accountId, {
              token: input.accessToken,
              login: githubLogin,
              name: githubName,
              email: githubEmail,
              scopes: input.scopes.length > 0 ? input.scopes : AGENT_GITHUB_VERIFY_SCOPES
            })
            .pipe(
              Effect.tapError((e) =>
                Effect.logWarning(`agent_self_reg github_save_skipped msg=${e.message}`)
              ),
              Effect.ignore
            )

          const grantId = agentGitHubGrantId(githubUserId)
          const creditExpiresAtMs = nowMs + AGENT_GITHUB_CREDIT_EXPIRY_MS
          let creditGrantedMicros = 0
          let creditGrantStatus: AgentCreditGrantStatus = "failed"
          let recordedGrantId: string | undefined = undefined
          let recordedExpiryMs: number | undefined = undefined

          const alreadyClaimedInSql = yield* repo
            .hasExistingFreeGrantForGitHubUser(githubUserId)
            .pipe(Effect.mapError(mapDbErr))

          if (alreadyClaimedInSql) {
            creditGrantedMicros = 0
            creditGrantStatus = "already_claimed_for_github_user"
          } else if (deps.creditLedger.grantCredits) {
            const grantRes = yield* deps.creditLedger.grantCredits({
              accountId: doc.accountId,
              grantId,
              amountMicros: AGENT_GITHUB_CREDIT_MICROS,
              expiresAtMs: creditExpiresAtMs,
              grantType: AGENT_GITHUB_GRANT_TYPE,
              reason: `Agent GitHub onboarding credit ($${AGENT_GITHUB_CREDIT_DOLLARS}.00) for @${githubLogin}`,
              githubUserId,
              githubLogin,
              nowMs
            })
            if (grantRes.ok) {
              creditGrantedMicros = grantRes.amountMicros
              creditGrantStatus = "granted"
              recordedGrantId = grantRes.grantId
              recordedExpiryMs = grantRes.expiresAtMs
            } else if (
              grantRes.code === "grant_id_conflict" ||
              grantRes.code === "github_already_claimed"
            ) {
              creditGrantedMicros = 0
              creditGrantStatus = "already_claimed_for_github_user"
            } else {
              creditGrantedMicros = 0
              creditGrantStatus = "failed"
            }
          }

          const minted = yield* deps.meshService
            .createApiKey(
              doc.accountId,
              {
                label: doc.keyLabel,
                minTier: parseMeshPrivacyTier(doc.minTier) ?? "auto",
                scopes: AGENT_DEFAULT_KEY_SCOPES
              },
              {
                createdByName: `github:@${githubLogin}`
              }
            )
            .pipe(
              Effect.mapError(
                (e) =>
                  new AgentSelfRegistrationError(
                    `Failed to mint agent API key: ${e.message}`,
                    e.status,
                    "api_key_mint_failed"
                  )
              )
            )

          const encryptedApiKey = yield* encryptTransientApiKey(
            deps.encryptionService,
            doc.accountId,
            doc.registrationId,
            minted.secret
          )

          const commit = yield* repo
            .completeRegistration({
              registrationId: doc.registrationId,
              githubUserId,
              githubLogin,
              githubName,
              githubEmail,
              apiKeyId: minted.key.keyId,
              apiKeyPrefix: minted.key.prefix,
              encryptedApiKey,
              scopes: [...minted.key.scopes],
              creditGrantId: recordedGrantId,
              creditGrantedMicros,
              creditGrantStatus,
              creditExpiresAtMs: recordedExpiryMs,
              nowMs
            })
            .pipe(Effect.mapError(mapDbErr))

          if (commit.status !== "completed") {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                `Unable to complete agent registration (${commit.status}).`,
                commit.status === "expired" ? 410 : 409,
                commit.status
              )
            )
          }

          const summary = yield* deps.creditLedger.getAccountSummary(doc.accountId, nowMs)
          return {
            ok: true,
            alreadyCompleted: false,
            registrationId: doc.registrationId,
            accountId: doc.accountId,
            agentName: doc.agentName,
            githubLogin,
            apiKeyId: minted.key.keyId,
            apiKeyPrefix: minted.key.prefix,
            creditGrantedUsd: microsToUsd(creditGrantedMicros),
            creditGrantedMicros,
            creditGrantStatus,
            ...(recordedExpiryMs !== undefined ? { creditExpiresAtMs: recordedExpiryMs } : {}),
            balanceUsd: microsToUsd(summary.balanceUsdMicros),
            balanceUsdMicros: summary.balanceUsdMicros
          }
        }),

      poll: ({ nowMs: inputNow, origin: rawOrigin, registrationToken }) =>
        Effect.gen(function* () {
          const nowMs = inputNow ?? Date.now()
          const origin = cleanOrigin(rawOrigin)
          const cleanToken = registrationToken.trim()
          if (!cleanToken.startsWith(AGENT_REGISTRATION_TOKEN_PREFIX)) {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "Invalid registration token.",
                401,
                "invalid_registration_token"
              )
            )
          }
          const tokenHash = hashRegistrationToken(cleanToken)
          const polled = yield* repo
            .pollByTokenHash(tokenHash, nowMs)
            .pipe(Effect.mapError(mapDbErr))

          if (polled.outcome === "not_found") {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "Registration token was not found.",
                401,
                "invalid_registration_token"
              )
            )
          }

          const doc = polled.doc

          if (polled.outcome === "expired") {
            return {
              httpStatus: 410 as const,
              body: {
                status: "expired" as const,
                error: "Agent registration expired before GitHub linking completed.",
                code: "registration_expired" as const
              }
            }
          }

          if (polled.outcome === "pending_github") {
            const claimUrl = buildClaimUrl(origin, doc.claimCode)
            return {
              httpStatus: 202 as const,
              body: {
                status: "pending_github" as const,
                registration_id: doc.registrationId,
                account_id: doc.accountId,
                agent_name: doc.agentName,
                claim_code: doc.claimCode,
                claim_url: claimUrl,
                github_verification_url: claimUrl,
                poll_interval_seconds: POLL_INTERVAL_SECONDS,
                expires_in: Math.max(0, Math.floor((doc.expiresAtMs - nowMs) / 1_000)),
                expires_at: new Date(doc.expiresAtMs).toISOString()
              }
            }
          }

          const summary = yield* deps.creditLedger.getAccountSummary(doc.accountId, nowMs)
          const creditGrantedMicros = doc.creditGrantedMicros ?? 0
          const creditGrantStatus: AgentCreditGrantStatus = doc.creditGrantStatus ?? "granted"

          if (polled.outcome !== "completed" || !polled.encryptedApiKey) {
            return {
              httpStatus: 200 as const,
              body: {
                status: "claimed" as const,
                registration_id: doc.registrationId,
                account_id: doc.accountId,
                agent_name: doc.agentName,
                github_login: doc.githubLogin ?? "",
                api_key_id: doc.apiKeyId ?? "",
                api_key_prefix: doc.apiKeyPrefix ?? "",
                credit_granted_usd: microsToUsd(creditGrantedMicros),
                credit_granted_usd_micros: creditGrantedMicros,
                credit_grant_status: creditGrantStatus,
                balance_usd: microsToUsd(summary.balanceUsdMicros),
                balance_usd_micros: summary.balanceUsdMicros,
                base_url: `${origin}/api/v1`,
                note: "API key was already delivered once and cleared from registration storage."
              }
            }
          }

          const apiKey = yield* decryptTransientApiKey(
            deps.encryptionService,
            doc.accountId,
            doc.registrationId,
            polled.encryptedApiKey
          )

          return {
            httpStatus: 200 as const,
            body: {
              status: "completed" as const,
              registration_id: doc.registrationId,
              account_id: doc.accountId,
              agent_name: doc.agentName,
              github_login: doc.githubLogin ?? "",
              api_key: apiKey,
              api_key_id: doc.apiKeyId ?? "",
              api_key_prefix: doc.apiKeyPrefix ?? "",
              scopes: doc.scopes ?? AGENT_DEFAULT_KEY_SCOPES,
              credit_granted_usd: microsToUsd(creditGrantedMicros),
              credit_granted_usd_micros: creditGrantedMicros,
              credit_grant_status: creditGrantStatus,
              ...(doc.creditExpiresAtMs !== undefined
                ? { credit_expires_at: new Date(doc.creditExpiresAtMs).toISOString() }
                : {}),
              balance_usd: microsToUsd(summary.balanceUsdMicros),
              balance_usd_micros: summary.balanceUsdMicros,
              base_url: `${origin}/api/v1`,
              models_url: `${origin}/api/v1/models`,
              balance_url: `${origin}/api/v1/account/balance`,
              chat_completions_url: `${origin}/api/v1/chat/completions`,
              recommended_model: AGENT_RECOMMENDED_INFERENCE_MODEL,
              important:
                "Save api_key immediately (for example in ~/.config/openagents/credentials.json with chmod 600 or OPENAGENTS_API_KEY). It is shown once and never stored in plaintext."
            }
          }
        }),

      getStatusByRegistrationToken: ({ nowMs: inputNow, origin: rawOrigin, registrationToken }) =>
        Effect.gen(function* () {
          const nowMs = inputNow ?? Date.now()
          const origin = cleanOrigin(rawOrigin)
          const cleanToken = registrationToken.trim()
          if (!cleanToken.startsWith(AGENT_REGISTRATION_TOKEN_PREFIX)) {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "Invalid registration token.",
                401,
                "invalid_registration_token"
              )
            )
          }
          const tokenHash = hashRegistrationToken(cleanToken)
          const doc = yield* repo.getByTokenHash(tokenHash).pipe(Effect.mapError(mapDbErr))
          if (!doc) {
            return yield* Effect.fail(
              new AgentSelfRegistrationError(
                "Registration token was not found.",
                401,
                "invalid_registration_token"
              )
            )
          }
          const effectiveStatus: AgentRegistrationStatus =
            doc.status === "pending_github" && nowMs >= doc.expiresAtMs ? "expired" : doc.status
          const summary = yield* deps.creditLedger.getAccountSummary(doc.accountId, nowMs)
          return {
            status: effectiveStatus,
            account_id: doc.accountId,
            agent_name: doc.agentName,
            ...(doc.githubLogin ? { github_login: doc.githubLogin } : {}),
            claim_code: doc.claimCode,
            claim_url: buildClaimUrl(origin, doc.claimCode),
            ...(doc.apiKeyId ? { api_key_id: doc.apiKeyId } : {}),
            ...(doc.apiKeyPrefix ? { api_key_prefix: doc.apiKeyPrefix } : {}),
            ...(doc.creditGrantedMicros !== undefined
              ? { credit_granted_usd: microsToUsd(doc.creditGrantedMicros) }
              : {}),
            ...(doc.creditGrantStatus ? { credit_grant_status: doc.creditGrantStatus } : {}),
            balance_usd: microsToUsd(summary.balanceUsdMicros),
            balance_usd_micros: summary.balanceUsdMicros,
            base_url: `${origin}/api/v1`
          }
        }),

      getStatusByPrincipal: ({ nowMs: inputNow, origin: rawOrigin, principal }) =>
        Effect.gen(function* () {
          const nowMs = inputNow ?? Date.now()
          const origin = cleanOrigin(rawOrigin)
          const summary = yield* deps.creditLedger.getAccountSummary(principal.accountId, nowMs)
          const ghConn = yield* deps.ghStore
            .get(principal.accountId)
            .pipe(Effect.orElseSucceed(() => null))
          return {
            status: "active",
            account_id: principal.accountId,
            agent_name: principal.label,
            ...(ghConn?.login ? { github_login: ghConn.login } : {}),
            ...(principal.meshApiKeyId ? { api_key_id: principal.meshApiKeyId } : {}),
            balance_usd: microsToUsd(summary.balanceUsdMicros),
            balance_usd_micros: summary.balanceUsdMicros,
            base_url: `${origin}/api/v1`
          }
        })
    })
  }

  static readonly make = (deps: {
    readonly ghStore: GitHubConnectionStoreApi
    readonly creditLedger: CreditLedgerServiceApi
    readonly meshService: MeshServiceApi
    readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
    readonly db?: DbApi | undefined
    /** @deprecated Legacy RPC client shim; production uses `db` (`makeEffuseDb`). */
    readonly convexClient?: LegacyRpcClientLike | null | undefined
  }): AgentSelfRegistrationServiceApi => {
    if (deps.db) {
      return AgentSelfRegistrationService.makeEffuseDb({
        db: deps.db,
        modeOverride: "effuse",
        ghStore: deps.ghStore,
        creditLedger: deps.creditLedger,
        meshService: deps.meshService,
        encryptionService: deps.encryptionService
      })
    }

    const lazy = createLazyMemoryEffuseDeps()
    return AgentSelfRegistrationService.makeEffuseDb({
      db: lazy.db,
      modeOverride: deps.convexClient ? "convex" : "memory",
      ghStore: deps.ghStore,
      creditLedger: deps.creditLedger,
      meshService: deps.meshService,
      encryptionService: deps.encryptionService
    })
  }

  static readonly layerFromEnv: Layer.Layer<
    AgentSelfRegistrationService,
    never,
    GitHubConnectionStore | CreditLedgerService | MeshService | EncryptionKeyService
  > = Layer.effect(
    AgentSelfRegistrationService,
    Effect.gen(function* () {
      const ghStore = yield* GitHubConnectionStore
      const creditLedger = yield* CreditLedgerService
      const meshService = yield* MeshService
      const encryptionService = yield* EncryptionKeyService
      const resolved = yield* resolveEffuseDbFromEnvOrContext()
      return AgentSelfRegistrationService.makeEffuseDb({
        db: resolved.db,
        modeOverride: resolved.mode,
        ghStore,
        creditLedger,
        meshService,
        encryptionService
      })
    })
  )
}
