/**
 * Issue `#15124` (`M2`) — Persistent Scale-to-Zero Cloud Agents, Durable Cron `gateCommand`
 * Trigger Queue, RFC 8693 Host-Scoped Audience Tokens & `OA3E v3` `CloudMirror` Handoff.
 *
 * Extracted from `SandboxBridge.ts` to keep every module cleanly below `check-architecture.mjs`
 * and `check-thin-core.mjs` line ceilings.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import {
  resolveSubscriptionPlanSpec,
  teamCreditAccountId,
  type SubscriptionPlanId
} from "@openagentsinc/shared/credits.ts"
import type { CloudMirrorHandoffCheckpoint } from "@openagentsinc/shared/cloud-mirror.ts"
import { Context, Effect, Layer, Schema } from "effect"
import type { AuthPrincipal } from "./Auth.ts"
import { CloudMirrorStore, type CloudMirrorStoreApi } from "./CloudMirrorStore.ts"
import { CreditLedgerService, type CreditLedgerServiceApi } from "./CreditLedgerService.ts"
import {
  EnvironmentStore,
  PSIONIC_CLOUD_AGENT_DAEMON_IMAGE,
  type EnvironmentStoreApi
} from "./EnvironmentStore.ts"
import { boundedMapSet, resolveIsolatedContainerExec } from "./lib/managedToolGatewayExec.ts"
import { resolveEffectiveBillingTarget } from "./resolveEffectiveBillingTarget.ts"
import { WorkerBackend, isPsionicBackgroundNoWakeHeader } from "./SandboxBridge.ts"
import { buildChildProcessEnv } from "./ServerEnvConfig.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "./TeamProjectStore.ts"

export { isPsionicBackgroundNoWakeHeader }

export const RFC8693_TOKEN_EXCHANGE_GRANT_TYPE =
  "urn:ietf:params:oauth:grant-type:token-exchange" as const
export const RFC8693_ACCESS_TOKEN_TYPE =
  "urn:ietf:params:oauth:token-type:access_token" as const
export const HOST_AUDIENCE_TOKEN_PREFIX = "oahost1." as const
export const DEFAULT_HOST_TOKEN_TTL_SECONDS = 300 as const
export const DEFAULT_HOST_TOKEN_REFRESH_SKEW_SECONDS = 60 as const

export type CloudAgentLifecycleState = "sleeping" | "waking" | "running"

export class CloudAgentError extends Schema.TaggedError<CloudAgentError>()("CloudAgentError", {
  status: Schema.Number,
  code: Schema.String,
  message: Schema.String
}) {}

export interface CloudAgentPlanLimits {
  readonly planId: SubscriptionPlanId
  readonly planLabel: string
  readonly maxAgents: number
  readonly activeAgents: number
  readonly ramGb: number
  readonly diskGb: number
}

export interface CloudAgentEligibility {
  readonly canCreate: boolean
  readonly blockedReason:
    | "upgrade_required"
    | "payment_required"
    | "subscription_cancelled"
    | "plan_limit_reached"
    | null
  readonly planLimits: CloudAgentPlanLimits
}

export interface CloudAgentCronRoutine {
  readonly routineId: string
  readonly name: string
  readonly cron: string
  readonly gateCommand: string
  readonly prompt: string
  readonly enabled: boolean
  readonly createdAtMs: number
}

export interface CloudAgentSnapshot {
  readonly id: string
  readonly accountId: string
  readonly teamId: string | null
  readonly name: string
  readonly repo: string | null
  readonly image: string
  readonly persistentVolumeId: string
  readonly ramGb: number
  readonly diskGb: number
  readonly state: CloudAgentLifecycleState
  readonly isSleeping: boolean
  readonly health: "sleeping" | "waking" | "healthy"
  readonly idleComputeUsdMicrosPerHour: 0
  readonly wakeCount: number
  readonly llmWakeCount: number
  readonly triggersPaused: boolean
  readonly pausedByHandoffId: string | null
  readonly activeSurface: "cloud" | "local"
  readonly lastCheckpointBranch: string | null
  readonly lastCheckpointHeadSha: string | null
  readonly routines: ReadonlyArray<CloudAgentCronRoutine>
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export interface CronTriggerDispatchOutcome {
  readonly triggerEventId: string
  readonly agentId: string
  readonly routineId: string
  readonly tickId: string
  readonly deduplicated: boolean
  readonly outcome: "executed_llm" | "gate_skipped" | "skipped_paused"
  readonly gateExitCode: number | null
  readonly gateStdout: string
  readonly llmWoken: boolean
  readonly llmTokensUsed: number
  readonly billedUsdMicros: number
}

export interface Rfc8693HostTokenClaims {
  readonly iss: string
  readonly sub: string
  readonly aud: `host:${string}`
  readonly iat: number
  readonly exp: number
  readonly refresh_at: number
  readonly org?: string | undefined
  readonly act?: { readonly sub: string } | undefined
}

export interface Rfc8693TokenExchangeResponse {
  readonly access_token: string
  readonly issued_token_type: typeof RFC8693_ACCESS_TOKEN_TYPE
  readonly token_type: "Bearer"
  readonly expires_in: number
  readonly refresh_skew_seconds: number
  readonly refresh_in: number
  readonly audience: `host:${string}`
  readonly expires_at_ms: number
  readonly refresh_at_ms: number
}

export interface CloudAgentHandoffResult {
  readonly handoffId: string
  readonly agentId: string
  readonly direction: "local_to_cloud" | "cloud_to_local"
  readonly sourceTriggersPaused: true
  readonly targetTriggersActive: boolean
  readonly activeSurface: "cloud" | "local"
  readonly oa3eVersion: 3
  readonly branchName: string
  readonly headCommitSha: string
  readonly patchBytes: number
  readonly agent: CloudAgentSnapshot
}

export type CronGateCheckRunner = (ctx: {
  readonly agent: CloudAgentSnapshot
  readonly gateCommand: string
}) => Effect.Effect<{ readonly exitCode: number; readonly stdout: string }, CloudAgentError>

export interface CloudAgentServiceOptions {
  readonly creditLedger?: CreditLedgerServiceApi | undefined
  readonly teamProjectStore?: TeamProjectStoreApi | undefined
  readonly envStore?: EnvironmentStoreApi | undefined
  readonly cloudMirror?: CloudMirrorStoreApi | undefined
  readonly workerBackend?: Context.Service.Shape<typeof WorkerBackend> | undefined
  readonly signingSecret?: string | undefined
  readonly defaultPlanOverride?: SubscriptionPlanId | undefined
  readonly gateCheckRunner?: CronGateCheckRunner | undefined
  readonly gateCheck?: CronGateCheckRunner | undefined
  readonly nowMs?: (() => number) | undefined
}

export function isHostScopedAudienceToken(rawBearer: string | undefined): boolean {
  return typeof rawBearer === "string" && rawBearer.trim().startsWith(HOST_AUDIENCE_TOKEN_PREFIX)
}

export function mintHostScopedAudienceToken(input: {
  readonly accountId: string
  readonly agentId: string
  readonly signingSecret: string
  readonly organizationId?: string | undefined
  readonly actorSubject?: string | undefined
  readonly ttlSeconds?: number | undefined
  readonly refreshSkewSeconds?: number | undefined
  readonly nowMs?: number | undefined
}): { readonly token: string; readonly claims: Rfc8693HostTokenClaims; readonly response: Rfc8693TokenExchangeResponse } {
  const nowMs = input.nowMs ?? Date.now()
  const nowSec = Math.floor(nowMs / 1_000)
  const ttl = Math.max(30, Math.min(3_600, Math.trunc(input.ttlSeconds ?? DEFAULT_HOST_TOKEN_TTL_SECONDS)))
  const skew = Math.max(5, Math.min(ttl - 5, Math.trunc(input.refreshSkewSeconds ?? DEFAULT_HOST_TOKEN_REFRESH_SKEW_SECONDS)))
  const exp = nowSec + ttl
  const refreshAt = exp - skew
  const audience = `host:${input.agentId.trim()}` as const
  const claims: Rfc8693HostTokenClaims = {
    iss: "https://openagents.com",
    sub: input.accountId.trim(),
    aud: audience,
    iat: nowSec,
    exp,
    refresh_at: refreshAt,
    ...(input.organizationId ? { org: input.organizationId.trim() } : {}),
    ...(input.actorSubject ? { act: { sub: input.actorSubject.trim() } } : {})
  }
  const payloadB64 = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url")
  const sigB64 = createHmac("sha256", input.signingSecret)
    .update(`oahost.v1:${payloadB64}`, "utf8")
    .digest("base64url")
  const token = `${HOST_AUDIENCE_TOKEN_PREFIX}${payloadB64}.${sigB64}`
  return {
    token,
    claims,
    response: {
      access_token: token,
      issued_token_type: RFC8693_ACCESS_TOKEN_TYPE,
      token_type: "Bearer",
      expires_in: ttl,
      refresh_skew_seconds: skew,
      refresh_in: Math.max(0, ttl - skew),
      audience,
      expires_at_ms: exp * 1_000,
      refresh_at_ms: refreshAt * 1_000
    }
  }
}

export function verifyHostScopedAudienceToken(input: {
  readonly token: string
  readonly expectedAgentId: string
  readonly signingSecret: string
  readonly nowMs?: number | undefined
}): Effect.Effect<Rfc8693HostTokenClaims, CloudAgentError> {
  const clean = input.token.trim()
  if (!clean.startsWith(HOST_AUDIENCE_TOKEN_PREFIX)) {
    return Effect.fail(
      new CloudAgentError({ status: 401, code: "invalid_host_token", message: "Malformed host audience token." })
    )
  }
  const rest = clean.slice(HOST_AUDIENCE_TOKEN_PREFIX.length)
  const dot = rest.indexOf(".")
  if (dot <= 0) {
    return Effect.fail(
      new CloudAgentError({ status: 401, code: "invalid_host_token", message: "Malformed host token segments." })
    )
  }
  const payloadB64 = rest.slice(0, dot)
  const sigB64 = rest.slice(dot + 1)
  if (
    payloadB64.length === 0 ||
    sigB64.length === 0 ||
    payloadB64.includes(".") ||
    sigB64.includes(".") ||
    !/^[A-Za-z0-9_-]+$/.test(payloadB64) ||
    !/^[A-Za-z0-9_-]+$/.test(sigB64)
  ) {
    return Effect.fail(
      new CloudAgentError({ status: 401, code: "invalid_host_token", message: "Invalid host token base64url encoding." })
    )
  }
  const expectedSig = createHmac("sha256", input.signingSecret)
    .update(`oahost.v1:${payloadB64}`, "utf8")
    .digest()
  let actualSig: Buffer
  try {
    actualSig = Buffer.from(sigB64, "base64url")
  } catch {
    return Effect.fail(
      new CloudAgentError({ status: 401, code: "invalid_host_token", message: "Invalid host token signature encoding." })
    )
  }
  if (
    actualSig.length !== expectedSig.length ||
    actualSig.toString("base64url") !== sigB64 ||
    !timingSafeEqual(actualSig, expectedSig)
  ) {
    return Effect.fail(
      new CloudAgentError({ status: 401, code: "invalid_host_token_signature", message: "Host token signature mismatch." })
    )
  }

  let claims: Rfc8693HostTokenClaims
  try {
    claims = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as Rfc8693HostTokenClaims
  } catch {
    return Effect.fail(
      new CloudAgentError({ status: 401, code: "invalid_host_token", message: "Invalid host token payload." })
    )
  }

  const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1_000)
  if (!claims.exp || nowSec >= claims.exp) {
    return Effect.fail(
      new CloudAgentError({ status: 401, code: "host_token_expired", message: "Host-scoped audience token has expired." })
    )
  }

  const expectedAud = `host:${input.expectedAgentId.trim()}`
  if (claims.aud !== expectedAud) {
    return Effect.fail(
      new CloudAgentError({
        status: 403,
        code: "audience_mismatch",
        message: `RFC 8693 token audience "${claims.aud}" is forbidden on "${expectedAud}".`
      })
    )
  }

  return Effect.succeed(claims)
}

interface MutableCloudAgentRecord {
  readonly id: string
  readonly accountId: string
  readonly teamId: string | null
  readonly name: string
  readonly repo: string | null
  readonly image: string
  readonly persistentVolumeId: string
  readonly ramGb: number
  readonly diskGb: number
  state: CloudAgentLifecycleState
  wakeCount: number
  llmWakeCount: number
  triggersPaused: boolean
  pausedByHandoffId: string | null
  activeSurface: "cloud" | "local"
  lastCheckpointBranch: string | null
  lastCheckpointHeadSha: string | null
  readonly routines: Array<CloudAgentCronRoutine>
  readonly createdAtMs: number
  updatedAtMs: number
}

const toAgentSnapshot = (rec: MutableCloudAgentRecord): CloudAgentSnapshot => ({
  id: rec.id,
  accountId: rec.accountId,
  teamId: rec.teamId,
  name: rec.name,
  repo: rec.repo,
  image: rec.image,
  persistentVolumeId: rec.persistentVolumeId,
  ramGb: rec.ramGb,
  diskGb: rec.diskGb,
  state: rec.state,
  isSleeping: rec.state === "sleeping",
  health: rec.state === "sleeping" ? "sleeping" : rec.state === "waking" ? "waking" : "healthy",
  idleComputeUsdMicrosPerHour: 0,
  wakeCount: rec.wakeCount,
  llmWakeCount: rec.llmWakeCount,
  triggersPaused: rec.triggersPaused,
  pausedByHandoffId: rec.pausedByHandoffId,
  activeSurface: rec.activeSurface,
  lastCheckpointBranch: rec.lastCheckpointBranch,
  lastCheckpointHeadSha: rec.lastCheckpointHeadSha,
  routines: [...rec.routines],
  createdAtMs: rec.createdAtMs,
  updatedAtMs: rec.updatedAtMs
})

export interface CloudAgentServiceApi {
  readonly listAgents: (
    principal: AuthPrincipal,
    opts?: { readonly teamId?: string | undefined; readonly isBackground?: boolean | undefined }
  ) => Effect.Effect<ReadonlyArray<CloudAgentSnapshot>, CloudAgentError>
  readonly getAgent: (
    principal: AuthPrincipal,
    agentId: string,
    opts?: { readonly isBackground?: boolean | undefined }
  ) => Effect.Effect<CloudAgentSnapshot, CloudAgentError>
  readonly getEligibility: (
    principal: AuthPrincipal,
    opts?: { readonly teamId?: string | undefined; readonly planOverride?: SubscriptionPlanId | undefined }
  ) => Effect.Effect<CloudAgentEligibility, CloudAgentError>
  readonly createAgent: (
    principal: AuthPrincipal,
    input: {
      readonly name: string
      readonly repo?: string | undefined
      readonly image?: string | undefined
      readonly teamId?: string | undefined
      readonly idempotencyKey?: string | undefined
      readonly planOverride?: SubscriptionPlanId | undefined
    }
  ) => Effect.Effect<{ readonly agent: CloudAgentSnapshot; readonly replayed: boolean }, CloudAgentError>
  readonly startAgent: (
    principal: AuthPrincipal,
    agentId: string,
    opts?: { readonly isBackground?: boolean | undefined }
  ) => Effect.Effect<{
    readonly httpStatus: 200 | 202
    readonly status: CloudAgentLifecycleState
    readonly wokeContainer: boolean
    readonly agent: CloudAgentSnapshot
  }, CloudAgentError>
  readonly sleepAgent: (
    principal: AuthPrincipal,
    agentId: string
  ) => Effect.Effect<CloudAgentSnapshot, CloudAgentError>
  readonly registerCronRoutine: (
    principal: AuthPrincipal,
    agentId: string,
    input: {
      readonly routineId?: string | undefined
      readonly name: string
      readonly cron: string
      readonly gateCommand: string
      readonly prompt: string
    }
  ) => Effect.Effect<CloudAgentCronRoutine, CloudAgentError>
  readonly dispatchCronTrigger: (
    principal: AuthPrincipal,
    agentId: string,
    input: {
      readonly routineId: string
      readonly tickId: string
    }
  ) => Effect.Effect<CronTriggerDispatchOutcome, CloudAgentError>
  readonly exchangeHostAudienceToken: (
    principal: AuthPrincipal,
    input: {
      readonly grantType: string
      readonly audience: string
      readonly actorToken?: string | undefined
      readonly actorAccountId?: string | undefined
      readonly ttlSeconds?: number | undefined
      readonly refreshSkewSeconds?: number | undefined
    }
  ) => Effect.Effect<Rfc8693TokenExchangeResponse, CloudAgentError>
  readonly verifyHostAudienceTokenForAgent: (
    token: string,
    targetAgentId: string
  ) => Effect.Effect<Rfc8693HostTokenClaims, CloudAgentError>
  readonly handoffAgent: (
    principal: AuthPrincipal,
    agentId: string,
    input: {
      readonly direction: "local_to_cloud" | "cloud_to_local"
      readonly originHostId: string
      readonly originSessionId: string
      readonly oa3eSummaryWire: string
      readonly oa3eTranscriptWire: string
      readonly keyEpoch?: number | undefined
      readonly branchName: string
      readonly headCommitSha: string
      readonly gitDiffPatch?: string | undefined
    }
  ) => Effect.Effect<CloudAgentHandoffResult, CloudAgentError>
  readonly pauseTriggersForSessionHandoff: (input: {
    readonly accountId: string
    readonly sessionId: string
    readonly targetSurface: "cloud" | "desktop"
  }) => Effect.Effect<{ readonly pausedAgentIds: ReadonlyArray<string> }>
}

export class CloudAgentService extends Context.Service<CloudAgentService, CloudAgentServiceApi>()(
  "openagents/CloudAgentService"
) {
  static readonly makeMemory = (options: CloudAgentServiceOptions = {}): CloudAgentServiceApi => {
    const nowFn = options.nowMs ?? (() => Date.now())
    const signingSecret =
      options.signingSecret?.trim() ||
      buildChildProcessEnv()["OA_SESSION_SECRET"]?.trim() ||
      randomBytes(32).toString("hex")
    const agentsById = new Map<string, MutableCloudAgentRecord>()
    const createIdempotency = new Map<string, CloudAgentSnapshot>()
    const triggerDedupe = new Map<string, CronTriggerDispatchOutcome>()

    const runGatePrecheck: CronGateCheckRunner = ({ agent, gateCommand }) => {
      const explicitGate = options.gateCheck ?? options.gateCheckRunner
      if (explicitGate) {
        return explicitGate({ agent, gateCommand })
      }
      const isolatedExec = resolveIsolatedContainerExec(options.workerBackend)
      if (!isolatedExec) {
        return Effect.fail(
          new CloudAgentError({
            status: 503,
            code: "sandbox_backend_unavailable",
            message: "Isolated SandboxBridge container backend is unavailable for cron gate execution."
          })
        )
      }
      return isolatedExec({
        sessionId: agent.id,
        accountId: agent.accountId,
        command: gateCommand,
        cwd: "/workspace",
        timeoutMs: 5_000
      }).pipe(
        Effect.map((r) => ({ exitCode: r.exitCode, stdout: r.stdout })),
        Effect.mapError(
          (err) =>
            new CloudAgentError({
              status: err.status ?? 503,
              code: "sandbox_backend_unavailable",
              message: err.message
            })
        )
      )
    }

    const hydrateFromEnvStore = (
      accountId: string,
      teamId?: string | null | undefined
    ): Effect.Effect<void> =>
      options.envStore
        ? options.envStore
            .list(accountId, { teamId })
            .pipe(
              Effect.tap((envs) =>
                Effect.sync(() => {
                  for (const env of envs) {
                    if (!env.id.startsWith("env_ca_")) continue
                    const agentId = env.id.slice("env_".length)
                    if (agentsById.has(agentId)) continue
                    const sizeMatch = /\((\d+)G\/(\d+)G\)/.exec(env.description)
                    boundedMapSet(
                      agentsById,
                      agentId,
                      {
                        id: agentId,
                        accountId,
                        teamId: env.teamId ?? null,
                        name: env.name,
                        repo: env.repos[0]?.slug ?? null,
                        image: env.image || PSIONIC_CLOUD_AGENT_DAEMON_IMAGE,
                        persistentVolumeId: `vol_${agentId.slice(3)}`,
                        ramGb: sizeMatch?.[1] ? Number.parseInt(sizeMatch[1], 10) : 4,
                        diskGb: sizeMatch?.[2] ? Number.parseInt(sizeMatch[2], 10) : 25,
                        state: "sleeping",
                        wakeCount: 0,
                        llmWakeCount: 0,
                        triggersPaused: false,
                        pausedByHandoffId: null,
                        activeSurface: "cloud",
                        lastCheckpointBranch: null,
                        lastCheckpointHeadSha: null,
                        routines: [],
                        createdAtMs: env.updatedAtMs,
                        updatedAtMs: env.updatedAtMs
                      },
                      1_024
                    )
                  }
                })
              ),
              Effect.ignore
            )
        : Effect.void

    const canAccessAgent = (principal: AuthPrincipal, rec: MutableCloudAgentRecord): boolean => {
      if (rec.accountId === principal.accountId) return true
      if (rec.teamId && principal.organizationId && rec.teamId === principal.organizationId) return true
      return false
    }

    const resolveEligibilityInternal = (
      principal: AuthPrincipal,
      teamId?: string | undefined,
      planOverride?: SubscriptionPlanId | undefined
    ): Effect.Effect<CloudAgentEligibility, CloudAgentError> =>
      Effect.gen(function* () {
        let resolvedPlanId: SubscriptionPlanId = planOverride ?? options.defaultPlanOverride ?? "free"
        let pausedReason: string | null = null
        let subscriptionCancelled = false

        if (options.creditLedger) {
          const target = yield* resolveEffectiveBillingTarget({
            accountId: principal.accountId,
            email: principal.email,
            organizationId: principal.organizationId,
            requestedTeamId: teamId,
            teamProjectStore: options.teamProjectStore ?? null,
            creditLedger: options.creditLedger
          })
          if (!target.ok) {
            return yield* new CloudAgentError({
              status: target.status,
              code: "team_access_denied",
              message: target.error
            })
          }
          const subStatus = target.summary?.subscription?.status
          if (!planOverride) {
            if (subStatus === "cancelled") {
              subscriptionCancelled = true
            }
            const subPlan =
              target.summary?.subscription?.planId ??
              target.summary?.subscriptionPlanId ??
              options.defaultPlanOverride ??
              "free"
            resolvedPlanId = subPlan
          }
          pausedReason =
            target.summary?.pausedReason ??
            target.summary?.subscription?.pausedReason ??
            null
        }

        yield* hydrateFromEnvStore(principal.accountId, teamId)
        const spec = resolveSubscriptionPlanSpec(resolvedPlanId)
        const scopeTeam = teamId?.trim() || null
        let activeCount = 0
        for (const rec of agentsById.values()) {
          if (scopeTeam ? rec.teamId === scopeTeam : rec.accountId === principal.accountId && rec.teamId === null) {
            activeCount += 1
          }
        }

        const planLimits: CloudAgentPlanLimits = {
          planId: spec.id,
          planLabel: spec.label,
          maxAgents: subscriptionCancelled ? 0 : spec.includedCloudAgents,
          activeAgents: activeCount,
          ramGb: spec.cloudAgentRamGb,
          diskGb: spec.cloudAgentDiskGb
        }

        if (subscriptionCancelled) {
          return { canCreate: false, blockedReason: "subscription_cancelled", planLimits }
        }
        if (pausedReason !== null) {
          return { canCreate: false, blockedReason: "payment_required", planLimits }
        }
        if (spec.includedCloudAgents <= 0) {
          return { canCreate: false, blockedReason: "upgrade_required", planLimits }
        }
        if (activeCount >= spec.includedCloudAgents) {
          return { canCreate: false, blockedReason: "plan_limit_reached", planLimits }
        }
        return { canCreate: true, blockedReason: null, planLimits }
      })

    const requireOwnedAgent = (
      principal: AuthPrincipal,
      agentId: string
    ): Effect.Effect<MutableCloudAgentRecord, CloudAgentError> =>
      Effect.gen(function* () {
        const cleanId = agentId.trim()
        if (!agentsById.has(cleanId)) {
          yield* hydrateFromEnvStore(principal.accountId, principal.organizationId)
        }
        const rec = agentsById.get(cleanId)
        if (!rec) {
          return yield* new CloudAgentError({
            status: 404,
            code: "cloud_agent_not_found",
            message: `Cloud Agent "${agentId}" not found.`
          })
        }
        if (!canAccessAgent(principal, rec)) {
          return yield* new CloudAgentError({
            status: 403,
            code: "cloud_agent_forbidden",
            message: `Access denied to Cloud Agent "${agentId}".`
          })
        }
        return rec
      })

    return {
      listAgents: Effect.fn("CloudAgentService.listAgents")(function* (principal, opts) {
        // Explicit `x-psionic-background: 1` invariant: listing NEVER wakes sleeping containers!
        const teamFilter = opts?.teamId?.trim() || undefined
        if (opts?.isBackground !== true) {
          yield* hydrateFromEnvStore(principal.accountId, teamFilter)
        }
        const out: Array<CloudAgentSnapshot> = []
        for (const rec of agentsById.values()) {
          if (!canAccessAgent(principal, rec)) continue
          if (teamFilter && rec.teamId !== teamFilter) continue
          out.push(toAgentSnapshot(rec))
        }
        out.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
        return out
      }),

      getAgent: Effect.fn("CloudAgentService.getAgent")(function* (principal, agentId, opts) {
        void opts?.isBackground
        const rec = yield* requireOwnedAgent(principal, agentId)
        return toAgentSnapshot(rec)
      }),

      getEligibility: Effect.fn("CloudAgentService.getEligibility")(function* (principal, opts) {
        return yield* resolveEligibilityInternal(principal, opts?.teamId, opts?.planOverride)
      }),

      createAgent: Effect.fn("CloudAgentService.createAgent")(function* (principal, input) {
        const cleanName = input.name.trim()
        if (cleanName.length === 0 || cleanName.length > 64) {
          return yield* new CloudAgentError({
            status: 400,
            code: "invalid_agent_name",
            message: "Cloud Agent name must be 1..64 characters."
          })
        }
        const idemKey = input.idempotencyKey?.trim()
        if (idemKey) {
          const cached = createIdempotency.get(`${principal.accountId}:${idemKey}`)
          if (cached) {
            const live = agentsById.get(cached.id)
            return { agent: live ? toAgentSnapshot(live) : cached, replayed: true }
          }
        }

        const eligibility = yield* resolveEligibilityInternal(
          principal,
          input.teamId,
          input.planOverride
        )
        if (!eligibility.canCreate) {
          const status = eligibility.blockedReason === "payment_required" ? 402 : 403
          return yield* new CloudAgentError({
            status,
            code: eligibility.blockedReason ?? "plan_limit_reached",
            message: `Cannot create Cloud Agent (${eligibility.blockedReason ?? "limit"}): plan ${eligibility.planLimits.planLabel} allows ${eligibility.planLimits.maxAgents} persistent agents.`
          })
        }

        const agentId = `ca_${randomBytes(10).toString("hex")}`
        const volumeId = `vol_${randomBytes(10).toString("hex")}`
        const image = input.image?.trim() || PSIONIC_CLOUD_AGENT_DAEMON_IMAGE
        const ts = nowFn()

        if (options.envStore) {
          yield* options.envStore
            .upsert(principal.accountId, {
              id: `env_${agentId}`,
              teamId: input.teamId ?? null,
              name: cleanName,
              description: `Persistent scale-to-zero volume (${eligibility.planLimits.ramGb}G/${eligibility.planLimits.diskGb}G)`,
              image,
              repos: input.repo ? [{ slug: input.repo.trim() }] : [],
              setupCommand: "",
              isDefault: false
            })
            .pipe(Effect.ignore)
        }

        const created: MutableCloudAgentRecord = {
          id: agentId,
          accountId: principal.accountId,
          teamId: input.teamId?.trim() || null,
          name: cleanName,
          repo: input.repo?.trim() || null,
          image,
          persistentVolumeId: volumeId,
          ramGb: eligibility.planLimits.ramGb,
          diskGb: eligibility.planLimits.diskGb,
          state: "sleeping",
          wakeCount: 0,
          llmWakeCount: 0,
          triggersPaused: false,
          pausedByHandoffId: null,
          activeSurface: "cloud",
          lastCheckpointBranch: null,
          lastCheckpointHeadSha: null,
          routines: [],
          createdAtMs: ts,
          updatedAtMs: ts
        }
        boundedMapSet(agentsById, agentId, created, 1_024)
        const snap = toAgentSnapshot(created)
        if (idemKey) {
          boundedMapSet(createIdempotency, `${principal.accountId}:${idemKey}`, snap, 1_024)
        }
        return { agent: snap, replayed: false }
      }),

      startAgent: Effect.fn("CloudAgentService.startAgent")(function* (principal, agentId, opts) {
        const rec = yield* requireOwnedAgent(principal, agentId)
        if (opts?.isBackground === true) {
          // Hard invariant: `x-psionic-background: 1` NEVER wakes sleeping Cloud Agents ($0 idle compute)
          return {
            httpStatus: 200 as const,
            status: rec.state,
            wokeContainer: false,
            agent: toAgentSnapshot(rec)
          }
        }
        if (options.workerBackend) {
          if (options.workerBackend.mode === "unattached") {
            return yield* new CloudAgentError({
              status: 503,
              code: "sandbox_backend_unavailable",
              message: "SandboxBridge backend is unattached."
            })
          }
          yield* options.workerBackend.health().pipe(Effect.ignore)
        }
        if (rec.state === "sleeping") {
          rec.state = "waking"
          rec.wakeCount += 1
          rec.updatedAtMs = nowFn()
          return {
            httpStatus: 202 as const,
            status: "waking" as const,
            wokeContainer: true,
            agent: toAgentSnapshot(rec)
          }
        }
        if (rec.state === "waking") {
          rec.state = "running"
          rec.updatedAtMs = nowFn()
        }
        return {
          httpStatus: 200 as const,
          status: "running" as const,
          wokeContainer: false,
          agent: toAgentSnapshot(rec)
        }
      }),

      sleepAgent: Effect.fn("CloudAgentService.sleepAgent")(function* (principal, agentId) {
        const rec = yield* requireOwnedAgent(principal, agentId)
        rec.state = "sleeping"
        rec.updatedAtMs = nowFn()
        return toAgentSnapshot(rec)
      }),

      registerCronRoutine: Effect.fn("CloudAgentService.registerCronRoutine")(function* (
        principal,
        agentId,
        input
      ) {
        const rec = yield* requireOwnedAgent(principal, agentId)
        const name = input.name.trim()
        const cron = input.cron.trim()
        const gateCommand = input.gateCommand.trim()
        const prompt = input.prompt.trim()
        if (!name || !cron || !gateCommand || !prompt) {
          return yield* new CloudAgentError({
            status: 400,
            code: "invalid_cron_routine",
            message: "Cron routine requires non-empty name, cron, gateCommand, and prompt."
          })
        }
        const routine: CloudAgentCronRoutine = {
          routineId: input.routineId?.trim() || `rtn_${randomBytes(8).toString("hex")}`,
          name,
          cron,
          gateCommand,
          prompt,
          enabled: true,
          createdAtMs: nowFn()
        }
        const existingIdx = rec.routines.findIndex((r) => r.routineId === routine.routineId)
        if (existingIdx >= 0) rec.routines[existingIdx] = routine
        else rec.routines.push(routine)
        rec.updatedAtMs = nowFn()
        return routine
      }),

      dispatchCronTrigger: Effect.fn("CloudAgentService.dispatchCronTrigger")(function* (
        principal,
        agentId,
        input
      ) {
        const rec = yield* requireOwnedAgent(principal, agentId)
        const dedupeKey = `${rec.id}:${input.routineId.trim()}:${input.tickId.trim()}`
        const prior = triggerDedupe.get(dedupeKey)
        if (prior) {
          return { ...prior, deduplicated: true }
        }
        const routine = rec.routines.find((r) => r.routineId === input.routineId.trim())
        if (!routine || !routine.enabled) {
          return yield* new CloudAgentError({
            status: 404,
            code: "cron_routine_not_found",
            message: `Active cron routine "${input.routineId}" not found on Cloud Agent "${rec.id}".`
          })
        }

        const triggerEventId = `trg_${randomBytes(8).toString("hex")}`
        // 1. Handoff pause guard: never double-fire while session is handed off to Local!
        if (rec.triggersPaused || rec.activeSurface === "local") {
          const skippedPaused: CronTriggerDispatchOutcome = {
            triggerEventId,
            agentId: rec.id,
            routineId: routine.routineId,
            tickId: input.tickId.trim(),
            deduplicated: false,
            outcome: "skipped_paused",
            gateExitCode: null,
            gateStdout: "",
            llmWoken: false,
            llmTokensUsed: 0,
            billedUsdMicros: 0
          }
          boundedMapSet(triggerDedupe, dedupeKey, skippedPaused, 1_024)
          return skippedPaused
        }

        // 2. Zero-token `gateCommand` pre-check BEFORE waking or billing the LLM!
        const gateRes = yield* runGatePrecheck({
          agent: toAgentSnapshot(rec),
          gateCommand: routine.gateCommand
        })
        if (gateRes.exitCode !== 0) {
          const skippedGate: CronTriggerDispatchOutcome = {
            triggerEventId,
            agentId: rec.id,
            routineId: routine.routineId,
            tickId: input.tickId.trim(),
            deduplicated: false,
            outcome: "gate_skipped",
            gateExitCode: gateRes.exitCode,
            gateStdout: gateRes.stdout,
            llmWoken: false,
            llmTokensUsed: 0,
            billedUsdMicros: 0
          }
          boundedMapSet(triggerDedupe, dedupeKey, skippedGate, 1_024)
          return skippedGate
        }

        // 3. `gateCommand` exited 0 -> meter real USD credits, wake container & dispatch LLM turn
        const llmTokensUsed = Math.max(32, Math.ceil((routine.prompt.length + gateRes.stdout.length) / 4))
        const costMicros = Math.max(1_000, llmTokensUsed * 8)
        let billedUsdMicros = costMicros
        if (options.creditLedger) {
          const billingAcct = rec.teamId ? teamCreditAccountId(rec.teamId) : rec.accountId
          const deducted = yield* options.creditLedger.deduct({
            accountId: billingAcct,
            amountMicros: costMicros,
            reason: `cloud_agent.cron_wake:${rec.id}:${routine.routineId}`,
            idempotencyKey: `cron_wake:${dedupeKey}`,
            upstreamCogsMicros: Math.floor(costMicros * 0.5),
            revenueKind: "cloud_inference",
            nowMs: nowFn()
          })
          if (
            !deducted.ok ||
            (options.creditLedger.enforceBalance &&
              !deducted.alreadyDeducted &&
              deducted.deductedMicros < costMicros)
          ) {
            return yield* new CloudAgentError({
              status: deducted.status ?? 402,
              code: deducted.code ?? "insufficient_credits",
              message: deducted.message ?? "Insufficient USD credits to wake Cloud Agent cron turn."
            })
          }
          billedUsdMicros = deducted.deductedMicros
        }
        if (options.workerBackend) {
          if (options.workerBackend.mode === "unattached") {
            return yield* new CloudAgentError({
              status: 503,
              code: "sandbox_backend_unavailable",
              message: "SandboxBridge backend is unattached."
            })
          }
          yield* options.workerBackend.health().pipe(Effect.ignore)
        }
        if (rec.state === "sleeping") {
          rec.wakeCount += 1
        }
        rec.state = "running"
        rec.llmWakeCount += 1
        rec.updatedAtMs = nowFn()

        const executed: CronTriggerDispatchOutcome = {
          triggerEventId,
          agentId: rec.id,
          routineId: routine.routineId,
          tickId: input.tickId.trim(),
          deduplicated: false,
          outcome: "executed_llm",
          gateExitCode: 0,
          gateStdout: gateRes.stdout,
          llmWoken: true,
          llmTokensUsed,
          billedUsdMicros
        }
        boundedMapSet(triggerDedupe, dedupeKey, executed, 1_024)
        return executed
      }),

      exchangeHostAudienceToken: Effect.fn("CloudAgentService.exchangeHostAudienceToken")(function* (
        principal,
        input
      ) {
        if (input.grantType.trim() !== RFC8693_TOKEN_EXCHANGE_GRANT_TYPE) {
          return yield* new CloudAgentError({
            status: 400,
            code: "unsupported_grant_type",
            message: `grant_type must equal "${RFC8693_TOKEN_EXCHANGE_GRANT_TYPE}".`
          })
        }
        const aud = input.audience.trim()
        if (!aud.startsWith("host:") || aud.length <= 5) {
          return yield* new CloudAgentError({
            status: 400,
            code: "invalid_target",
            message: 'RFC 8693 audience must match "host:<agentId>".'
          })
        }
        const targetAgentId = aud.slice("host:".length).trim()
        yield* requireOwnedAgent(principal, targetAgentId)

        let actorSub: string | undefined
        if (input.actorAccountId?.trim()) {
          actorSub = `actor:${input.actorAccountId.trim()}`
        } else if (input.actorToken?.trim()) {
          const cleanActor = input.actorToken.trim()
          if (isHostScopedAudienceToken(cleanActor)) {
            return yield* new CloudAgentError({
              status: 401,
              code: "invalid_actor_token",
              message: "Host-scoped audience tokens cannot be embedded as actor_token."
            })
          }
          actorSub = `sha256:${createHash("sha256").update(cleanActor, "utf8").digest("hex")}`
        }
        const minted = mintHostScopedAudienceToken({
          accountId: principal.accountId,
          agentId: targetAgentId,
          signingSecret,
          organizationId: principal.organizationId,
          actorSubject: actorSub,
          ttlSeconds: input.ttlSeconds,
          refreshSkewSeconds: input.refreshSkewSeconds,
          nowMs: nowFn()
        })
        return minted.response
      }),

      verifyHostAudienceTokenForAgent: (token, targetAgentId) =>
        verifyHostScopedAudienceToken({
          token,
          expectedAgentId: targetAgentId,
          signingSecret,
          nowMs: nowFn()
        }),

      handoffAgent: Effect.fn("CloudAgentService.handoffAgent")(function* (
        principal,
        agentId,
        input
      ) {
        const rec = yield* requireOwnedAgent(principal, agentId)
        const handoffId = `hof_${randomBytes(10).toString("hex")}`
        const ts = nowFn()
        const patch = input.gitDiffPatch ?? ""
        const checkpoint: CloudMirrorHandoffCheckpoint = {
          cwd: "/workspace",
          gitBranch: input.branchName.trim() || "main",
          headCommitSha: input.headCommitSha.trim() || "0".repeat(40),
          uncommittedPatch: patch
        }

        if (options.cloudMirror) {
          yield* options.cloudMirror
            .upsertMirroredSession({
              ownerAccountId: principal.accountId,
              originHostId: input.originHostId.trim(),
              originSessionId: input.originSessionId.trim(),
              hostName: rec.name,
              platform: "linux",
              harness: "psionic-code",
              keyEpoch: input.keyEpoch ?? 1,
              latestSeq: 1,
              updatedAtMs: ts,
              oa3eSummaryWire: input.oa3eSummaryWire,
              oa3eTranscriptWire: input.oa3eTranscriptWire,
              handoffCheckpoint: checkpoint
            })
            .pipe(Effect.ignore)

          yield* options.cloudMirror.setHandoffTriggerPauseState({
            ownerAccountId: principal.accountId,
            originHostId: input.originHostId.trim(),
            originSessionId: input.originSessionId.trim(),
            paused: true,
            handoffId,
            activeSurface: input.direction === "local_to_cloud" ? "cloud" : "local",
            updatedAtMs: ts
          })
        }

        rec.lastCheckpointBranch = input.branchName.trim() || "main"
        rec.lastCheckpointHeadSha = input.headCommitSha.trim()
        rec.updatedAtMs = ts

        if (input.direction === "cloud_to_local") {
          // Pause Cloud cron/bot triggers and scale to zero so Cloud never double-fires!
          rec.triggersPaused = true
          rec.pausedByHandoffId = handoffId
          rec.activeSurface = "local"
          rec.state = "sleeping"
        } else {
          // Local triggers paused via CloudMirror lease; Cloud resumes active ownership
          rec.triggersPaused = false
          rec.pausedByHandoffId = null
          rec.activeSurface = "cloud"
        }

        return {
          handoffId,
          agentId: rec.id,
          direction: input.direction,
          sourceTriggersPaused: true as const,
          targetTriggersActive: input.direction === "local_to_cloud",
          activeSurface: rec.activeSurface,
          oa3eVersion: 3 as const,
          branchName: rec.lastCheckpointBranch,
          headCommitSha: rec.lastCheckpointHeadSha,
          patchBytes: Buffer.byteLength(patch, "utf8"),
          agent: toAgentSnapshot(rec)
        }
      }),

      pauseTriggersForSessionHandoff: ({ accountId, targetSurface }) =>
        Effect.sync(() => {
          const pausedIds: Array<string> = []
          const ts = nowFn()
          for (const rec of agentsById.values()) {
            if (rec.accountId !== accountId) continue
            if (targetSurface === "desktop") {
              rec.triggersPaused = true
              rec.pausedByHandoffId = `session_hof_${ts}`
              rec.activeSurface = "local"
              pausedIds.push(rec.id)
            } else {
              rec.triggersPaused = false
              rec.pausedByHandoffId = null
              rec.activeSurface = "cloud"
            }
            rec.updatedAtMs = ts
          }
          return { pausedAgentIds: pausedIds }
        })
    }
  }

  static readonly layerMemory = (
    options?: CloudAgentServiceOptions
  ): Layer.Layer<CloudAgentService> =>
    Layer.sync(CloudAgentService, () => CloudAgentService.makeMemory(options))

  static readonly layerFromEnv: Layer.Layer<CloudAgentService> = Layer.effect(
    CloudAgentService,
    Effect.gen(function* () {
      const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
      const teamStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
      const envStoreOpt = yield* Effect.serviceOption(EnvironmentStore)
      const cloudMirrorOpt = yield* Effect.serviceOption(CloudMirrorStore)
      const workerBackendOpt = yield* Effect.serviceOption(WorkerBackend)
      const runtimeEnv = buildChildProcessEnv()
      const envSecret = runtimeEnv["OA_SESSION_SECRET"]?.trim()
      if (runtimeEnv["NODE_ENV"] === "production" && !envSecret) {
        return yield* Effect.die(
          new Error("OA_SESSION_SECRET is required in production for CloudAgentService RFC 8693 signing.")
        )
      }
      return CloudAgentService.makeMemory({
        ...(creditLedgerOpt._tag === "Some" ? { creditLedger: creditLedgerOpt.value } : {}),
        ...(teamStoreOpt._tag === "Some" ? { teamProjectStore: teamStoreOpt.value } : {}),
        ...(envStoreOpt._tag === "Some" ? { envStore: envStoreOpt.value } : {}),
        ...(cloudMirrorOpt._tag === "Some" ? { cloudMirror: cloudMirrorOpt.value } : {}),
        ...(workerBackendOpt._tag === "Some" ? { workerBackend: workerBackendOpt.value } : {}),
        ...(envSecret ? { signingSecret: envSecret } : {})
      })
    })
  )
}
