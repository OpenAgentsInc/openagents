// Firm reason: 1 (Encrypted Convex + in-memory persistence, OAuth HMAC state, and v0 webhook verification store for OpenAgents Pro Slack Agent).
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto"
import { Effect } from "effect"
import { verifySlackRequestSignature } from "@openagentsinc/shared/node/slack-signature.ts"
import {
  DEFAULT_AMBIENT_WINDOW_MESSAGES,
  type SlackActivityLogEntry,
  type SlackAmbientMode,
  type SlackChannelBinding,
  type SlackChannelVisibility,
  type SlackDmPolicy,
  type SlackExecutionTarget,
  type SlackInvocationPolicy,
  type SlackTransportMode
} from "@openagentsinc/shared/slack-agent.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import {
  decryptAndLazyRotateProviderSecret,
  encryptProviderSecret,
  type ProviderVaultKeyRing
} from "../ProviderVaultCrypto.ts"
import type { TeamProjectStoreApi } from "../TeamProjectStore.ts"
import type { SlackWebApiClient } from "./SlackWebApiClient.ts"

export class SlackAgentServiceError {
  readonly _tag = "SlackAgentServiceError"
  readonly status: number
  readonly message: string
  constructor(message: string, status = 500) {
    this.message = message
    this.status = status
  }
}

export interface StoredWorkspaceDoc {
  readonly connectionId: string
  readonly teamId: string
  readonly slackTeamId: string
  readonly slackTeamName: string
  readonly botUserId: string
  readonly botUserName: string
  readonly botAppId?: string | undefined
  readonly transportMode: SlackTransportMode
  readonly botTokenEnc?: string | undefined
  readonly appTokenEnc?: string | undefined
  readonly signingSecretEnc?: string | undefined
  readonly keyVersion: string
  readonly dmPolicy: SlackDmPolicy
  readonly defaultExecutionTarget: SlackExecutionTarget
  readonly defaultModel: string
  readonly defaultEnvironmentId?: string | undefined
  readonly teamMonthlyBudgetUsdMicros: number
  readonly teamSpentMonthUsdMicros: number
  readonly spentMonthKey: string
  readonly defaultChannelBudgetUsdMicros: number
  readonly updatedByAccountId: string
  readonly createdMs: number
  readonly updatedMs: number
}

export interface StoredChannelDoc {
  readonly bindingId: string
  readonly teamId: string
  readonly slackTeamId: string
  readonly slackChannelId: string
  readonly slackChannelName: string
  readonly channelVisibility: SlackChannelVisibility
  readonly botJoined: boolean
  readonly projectId: string
  readonly agentPersonaName: string
  readonly executionTarget: SlackExecutionTarget
  readonly model: string
  readonly environmentId?: string | undefined
  readonly ambientMode: SlackAmbientMode
  readonly ambientWindowMessages: number
  readonly unmentionedCount: number
  readonly allowSlackConnectReplies: boolean
  readonly allowGuestInvocations: boolean
  readonly allowPersonalConnectors: boolean
  readonly invocationPolicy: SlackInvocationPolicy
  readonly monthlyBudgetUsdMicros: number
  readonly spentMonthUsdMicros: number
  readonly spentMonthKey: string
  readonly alert75SentMonth?: string | undefined
  readonly alert95SentMonth?: string | undefined
  readonly revision: number
  readonly updatedByAccountId: string
  readonly createdMs: number
  readonly updatedMs: number
}

export interface StoredThreadSessionDoc {
  readonly threadKey: string
  readonly teamId: string
  readonly slackTeamId: string
  readonly slackChannelId: string
  readonly threadTs: string
  readonly sessionId: string
  readonly projectId: string
  readonly personaName: string
  readonly executionTarget: SlackExecutionTarget
  readonly model: string
  readonly statusMessageTs?: string | undefined
  readonly tainted: boolean
  readonly archived: boolean
  readonly invokerAccountId?: string | undefined
  readonly invokerSlackUserId?: string | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

export const currentUtcMonthKey = (nowMs = Date.now()): string => {
  const d = new Date(nowMs)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`
}

export const toPublicChannel = (doc: StoredChannelDoc): SlackChannelBinding => {
  const month = currentUtcMonthKey()
  return {
    bindingId: doc.bindingId,
    teamId: doc.teamId,
    slackTeamId: doc.slackTeamId,
    slackChannelId: doc.slackChannelId,
    slackChannelName: doc.slackChannelName,
    channelVisibility: doc.channelVisibility,
    botJoined: doc.botJoined,
    projectId: doc.projectId,
    agentPersonaName: doc.agentPersonaName,
    executionTarget: doc.executionTarget,
    model: doc.model,
    ...(doc.environmentId !== undefined ? { environmentId: doc.environmentId } : {}),
    ambientMode: doc.ambientMode,
    ambientWindowMessages: doc.ambientWindowMessages,
    unmentionedCount: doc.unmentionedCount,
    allowSlackConnectReplies: doc.allowSlackConnectReplies,
    allowGuestInvocations: doc.allowGuestInvocations,
    allowPersonalConnectors: doc.allowPersonalConnectors,
    invocationPolicy: doc.invocationPolicy,
    monthlyBudgetUsdMicros: doc.monthlyBudgetUsdMicros,
    spentMonthUsdMicros: doc.spentMonthKey === month ? doc.spentMonthUsdMicros : 0,
    revision: doc.revision,
    updatedMs: doc.updatedMs
  }
}

export const makeSlackAgentStore = (deps: {
  readonly convex: ConvexAdminClientApi | null
  readonly keyRing: ProviderVaultKeyRing
  readonly teamStore: TeamProjectStoreApi
  readonly slackApi: SlackWebApiClient
}) => {
  const { convex, keyRing, teamStore, slackApi } = deps
  const memWorkspacesByTeam = new Map<string, StoredWorkspaceDoc>()
  const memTeamBySlackTeam = new Map<string, string>()
  const memChannels = new Map<string, StoredChannelDoc>()
  const memThreads = new Map<string, StoredThreadSessionDoc>()
  const memActivities = new Map<string, Array<SlackActivityLogEntry>>()
  const dedupEvents = new Map<string, number>()

  const encryptToken = (
    teamId: string,
    connectionId: string,
    raw: string | undefined
  ): string | undefined => {
    const trimmed = (raw ?? "").trim()
    if (trimmed.length === 0) return undefined
    return encryptProviderSecret(
      keyRing,
      { accountId: teamId, providerAccountId: connectionId },
      { secret: trimmed }
    ).secretEnc
  }

  const decryptToken = (ws: StoredWorkspaceDoc, enc: string | undefined): string | null => {
    if (!enc) return null
    try {
      const { value: out, rotated } = decryptAndLazyRotateProviderSecret<{ readonly secret?: string }>(
        keyRing,
        { accountId: ws.teamId, providerAccountId: ws.connectionId },
        enc
      )
      if (rotated) {
        const patch: Partial<StoredWorkspaceDoc> =
          enc === ws.botTokenEnc
            ? { botTokenEnc: rotated.secretEnc }
            : enc === ws.appTokenEnc
              ? { appTokenEnc: rotated.secretEnc }
              : enc === ws.signingSecretEnc
                ? { signingSecretEnc: rotated.secretEnc }
                : {}
        if (Object.keys(patch).length > 0) {
          void saveWorkspace({
            ...ws,
            ...patch,
            keyVersion: rotated.keyVersion,
            updatedMs: Date.now()
          }).catch(() => undefined)
        }
      }
      return typeof out?.secret === "string" && out.secret.trim().length > 0
        ? out.secret.trim()
        : null
    } catch {
      return null
    }
  }

  const cacheWorkspace = (doc: StoredWorkspaceDoc) => {
    memWorkspacesByTeam.set(doc.teamId, doc)
    memTeamBySlackTeam.set(doc.slackTeamId, doc.teamId)
  }

  const loadWorkspaceByTeam = async (teamId: string): Promise<StoredWorkspaceDoc | null> => {
    const cached = memWorkspacesByTeam.get(teamId)
    if (cached) return cached
    if (!convex) return null
    // eslint-disable-next-line no-restricted-syntax -- arch-allow-effect-run: internal async Convex bridge
    const doc = await Effect.runPromise(
      convex
        .query<StoredWorkspaceDoc | null>("slackAgent:getSlackWorkspaceByTeamInternal", { teamId })
        .pipe(Effect.orElseSucceed(() => null))
    )
    if (doc) cacheWorkspace(doc)
    return doc
  }

  const loadWorkspaceBySlackTeam = async (
    slackTeamId: string
  ): Promise<StoredWorkspaceDoc | null> => {
    const mappedTeam = memTeamBySlackTeam.get(slackTeamId)
    if (mappedTeam) {
      const cached = memWorkspacesByTeam.get(mappedTeam)
      if (cached) return cached
    }
    if (!convex) return null
    // eslint-disable-next-line no-restricted-syntax -- arch-allow-effect-run: internal async Convex bridge
    const doc = await Effect.runPromise(
      convex
        .query<StoredWorkspaceDoc | null>("slackAgent:getSlackWorkspaceBySlackTeamInternal", {
          slackTeamId
        })
        .pipe(Effect.orElseSucceed(() => null))
    )
    if (doc) cacheWorkspace(doc)
    return doc
  }

  const saveWorkspace = async (doc: StoredWorkspaceDoc): Promise<StoredWorkspaceDoc> => {
    cacheWorkspace(doc)
    if (convex) {
      // eslint-disable-next-line no-restricted-syntax -- arch-allow-effect-run: internal async Convex bridge
      const saved = await Effect.runPromise(
        convex
          .mutation<StoredWorkspaceDoc>("slackAgent:upsertSlackWorkspaceInternal", {
            connectionId: doc.connectionId,
            teamId: doc.teamId,
            slackTeamId: doc.slackTeamId,
            slackTeamName: doc.slackTeamName,
            botUserId: doc.botUserId,
            botUserName: doc.botUserName,
            ...(doc.botAppId !== undefined ? { botAppId: doc.botAppId } : {}),
            transportMode: doc.transportMode,
            ...(doc.botTokenEnc !== undefined ? { botTokenEnc: doc.botTokenEnc } : {}),
            ...(doc.appTokenEnc !== undefined ? { appTokenEnc: doc.appTokenEnc } : {}),
            ...(doc.signingSecretEnc !== undefined
              ? { signingSecretEnc: doc.signingSecretEnc }
              : {}),
            keyVersion: doc.keyVersion,
            dmPolicy: doc.dmPolicy,
            defaultExecutionTarget: doc.defaultExecutionTarget,
            defaultModel: doc.defaultModel,
            ...(doc.defaultEnvironmentId !== undefined
              ? { defaultEnvironmentId: doc.defaultEnvironmentId }
              : {}),
            teamMonthlyBudgetUsdMicros: doc.teamMonthlyBudgetUsdMicros,
            teamSpentMonthUsdMicros: doc.teamSpentMonthUsdMicros,
            spentMonthKey: doc.spentMonthKey,
            defaultChannelBudgetUsdMicros: doc.defaultChannelBudgetUsdMicros,
            updatedByAccountId: doc.updatedByAccountId,
            nowMs: doc.updatedMs
          })
          .pipe(Effect.orElseSucceed(() => doc))
      )
      cacheWorkspace(saved)
      return saved
    }
    return doc
  }

  const removeWorkspace = async (teamId: string): Promise<void> => {
    const existing = await loadWorkspaceByTeam(teamId)
    if (existing) {
      memWorkspacesByTeam.delete(teamId)
      memTeamBySlackTeam.delete(existing.slackTeamId)
    }
    if (convex) {
      // eslint-disable-next-line no-restricted-syntax -- arch-allow-effect-run: disconnect mutation
      await Effect.runPromise(
        convex
          .mutation("slackAgent:deleteSlackWorkspaceByTeamInternal", { teamId })
          .pipe(Effect.ignore)
      )
    }
  }

  const loadChannel = async (
    slackTeamId: string,
    slackChannelId: string
  ): Promise<StoredChannelDoc | null> => {
    const key = `${slackTeamId}:${slackChannelId}`
    const cached = memChannels.get(key)
    if (cached) return cached
    if (!convex) return null
    // eslint-disable-next-line no-restricted-syntax -- arch-allow-effect-run: internal async Convex bridge
    const doc = await Effect.runPromise(
      convex
        .query<StoredChannelDoc | null>("slackAgent:getSlackChannelBindingInternal", {
          slackTeamId,
          slackChannelId
        })
        .pipe(Effect.orElseSucceed(() => null))
    )
    if (doc) memChannels.set(key, doc)
    return doc
  }

  const saveChannel = async (doc: StoredChannelDoc): Promise<StoredChannelDoc> => {
    const key = `${doc.slackTeamId}:${doc.slackChannelId}`
    memChannels.set(key, doc)
    if (convex) {
      // eslint-disable-next-line no-restricted-syntax -- arch-allow-effect-run: internal async Convex bridge
      const saved = await Effect.runPromise(
        convex
          .mutation<StoredChannelDoc>("slackAgent:upsertSlackChannelBindingInternal", {
            bindingId: doc.bindingId,
            teamId: doc.teamId,
            slackTeamId: doc.slackTeamId,
            slackChannelId: doc.slackChannelId,
            slackChannelName: doc.slackChannelName,
            channelVisibility: doc.channelVisibility,
            botJoined: doc.botJoined,
            projectId: doc.projectId,
            agentPersonaName: doc.agentPersonaName,
            executionTarget: doc.executionTarget,
            model: doc.model,
            ...(doc.environmentId !== undefined ? { environmentId: doc.environmentId } : {}),
            ambientMode: doc.ambientMode,
            ambientWindowMessages: doc.ambientWindowMessages,
            unmentionedCount: doc.unmentionedCount,
            allowSlackConnectReplies: doc.allowSlackConnectReplies,
            allowGuestInvocations: doc.allowGuestInvocations,
            allowPersonalConnectors: doc.allowPersonalConnectors,
            invocationPolicy: doc.invocationPolicy,
            monthlyBudgetUsdMicros: doc.monthlyBudgetUsdMicros,
            spentMonthUsdMicros: doc.spentMonthUsdMicros,
            spentMonthKey: doc.spentMonthKey,
            ...(doc.alert75SentMonth !== undefined
              ? { alert75SentMonth: doc.alert75SentMonth }
              : {}),
            ...(doc.alert95SentMonth !== undefined
              ? { alert95SentMonth: doc.alert95SentMonth }
              : {}),
            updatedByAccountId: doc.updatedByAccountId,
            nowMs: doc.updatedMs
          })
          .pipe(Effect.orElseSucceed(() => doc))
      )
      memChannels.set(key, saved)
      return saved
    }
    return doc
  }

  const listTeamChannels = async (teamId: string): Promise<ReadonlyArray<StoredChannelDoc>> => {
    if (convex) {
      // eslint-disable-next-line no-restricted-syntax -- arch-allow-effect-run: internal async Convex bridge
      const list = await Effect.runPromise(
        convex
          .query<ReadonlyArray<StoredChannelDoc>>("slackAgent:listSlackChannelsByTeamInternal", {
            teamId
          })
          .pipe(Effect.orElseSucceed(() => []))
      )
      for (const c of list) {
        memChannels.set(`${c.slackTeamId}:${c.slackChannelId}`, c)
      }
      if (list.length > 0) return list
    }
    return [...memChannels.values()]
      .filter((c) => c.teamId === teamId)
      .sort((a, b) => b.updatedMs - a.updatedMs)
  }

  const ensureOrLoadChannelBinding = async (
    ws: StoredWorkspaceDoc,
    botToken: string,
    channelId: string,
    hintVisibility?: SlackChannelVisibility | undefined
  ): Promise<StoredChannelDoc> => {
    const existing = await loadChannel(ws.slackTeamId, channelId)
    if (existing) return existing

    const remote = await slackApi.getConversationInfo(botToken, channelId)
    const visibility: SlackChannelVisibility =
      hintVisibility ??
      remote?.visibility ??
      (channelId.startsWith("D") ? "dm" : channelId.startsWith("G") ? "private" : "public")
    const name = remote?.name ?? (visibility === "dm" ? "direct-message" : channelId)

    // eslint-disable-next-line no-restricted-syntax -- arch-allow-effect-run: async channel bootstrap
    const projects = await Effect.runPromise(
      teamStore
        .listProjects(ws.updatedByAccountId, { teamId: ws.teamId })
        .pipe(Effect.orElseSucceed(() => []))
    )
    const defaultProjectId = projects[0]?.id ?? ""
    const now = Date.now()
    return saveChannel({
      bindingId: `slkb_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
      teamId: ws.teamId,
      slackTeamId: ws.slackTeamId,
      slackChannelId: channelId,
      slackChannelName: name,
      channelVisibility: visibility,
      botJoined: remote?.isMember ?? true,
      projectId: defaultProjectId,
      agentPersonaName: ws.botUserName || "OpenAgents",
      executionTarget: ws.defaultExecutionTarget,
      model: ws.defaultModel,
      ...(ws.defaultEnvironmentId !== undefined ? { environmentId: ws.defaultEnvironmentId } : {}),
      ambientMode: "active",
      ambientWindowMessages: DEFAULT_AMBIENT_WINDOW_MESSAGES,
      unmentionedCount: 0,
      allowSlackConnectReplies: false,
      allowGuestInvocations: false,
      allowPersonalConnectors: true,
      invocationPolicy: "workspace_members",
      monthlyBudgetUsdMicros: ws.defaultChannelBudgetUsdMicros,
      spentMonthUsdMicros: 0,
      spentMonthKey: currentUtcMonthKey(now),
      revision: 1,
      updatedByAccountId: ws.updatedByAccountId,
      createdMs: now,
      updatedMs: now
    })
  }

  const loadThread = async (threadKey: string): Promise<StoredThreadSessionDoc | null> => {
    const cached = memThreads.get(threadKey)
    if (cached) return cached
    if (!convex) return null
    // eslint-disable-next-line no-restricted-syntax -- arch-allow-effect-run: internal async Convex bridge
    const doc = await Effect.runPromise(
      convex
        .query<StoredThreadSessionDoc | null>("slackAgent:getSlackThreadSessionInternal", {
          threadKey
        })
        .pipe(Effect.orElseSucceed(() => null))
    )
    if (doc) memThreads.set(threadKey, doc)
    return doc
  }

  const saveThread = async (doc: StoredThreadSessionDoc): Promise<StoredThreadSessionDoc> => {
    memThreads.set(doc.threadKey, doc)
    if (convex) {
      // eslint-disable-next-line no-restricted-syntax -- arch-allow-effect-run: internal async Convex bridge
      const saved = await Effect.runPromise(
        convex
          .mutation<StoredThreadSessionDoc>("slackAgent:upsertSlackThreadSessionInternal", {
            threadKey: doc.threadKey,
            teamId: doc.teamId,
            slackTeamId: doc.slackTeamId,
            slackChannelId: doc.slackChannelId,
            threadTs: doc.threadTs,
            sessionId: doc.sessionId,
            projectId: doc.projectId,
            personaName: doc.personaName,
            executionTarget: doc.executionTarget,
            model: doc.model,
            ...(doc.statusMessageTs !== undefined
              ? { statusMessageTs: doc.statusMessageTs }
              : {}),
            tainted: doc.tainted,
            archived: doc.archived,
            nowMs: doc.updatedMs
          })
          .pipe(Effect.orElseSucceed(() => doc))
      )
      memThreads.set(doc.threadKey, saved)
      return saved
    }
    return doc
  }

  const recordActivity = async (entry: SlackActivityLogEntry): Promise<void> => {
    const arr = memActivities.get(entry.teamId) ?? []
    const idx = arr.findIndex((a) => a.activityId === entry.activityId)
    if (idx >= 0) {
      arr[idx] = entry
    } else {
      arr.unshift(entry)
      if (arr.length > 150) arr.length = 150
    }
    memActivities.set(entry.teamId, arr)
    if (convex) {
      // eslint-disable-next-line no-restricted-syntax -- arch-allow-effect-run: internal async Convex bridge
      await Effect.runPromise(
        convex
          .mutation("slackAgent:upsertSlackActivityInternal", {
            activityId: entry.activityId,
            teamId: entry.teamId,
            slackChannelId: entry.slackChannelId,
            slackChannelName: entry.slackChannelName,
            threadTs: entry.threadTs,
            sessionId: entry.sessionId,
            surface: entry.surface,
            actorSlackUserId: entry.actorSlackUserId,
            actorLabel: entry.actorLabel,
            executionTarget: entry.executionTarget,
            model: entry.model,
            tainted: entry.tainted,
            status: entry.status,
            costUsdMicros: entry.costUsdMicros,
            summary: entry.summary,
            nowMs: entry.updatedMs
          })
          .pipe(Effect.ignore)
      )
    }
  }

  const listActivities = async (
    teamId: string,
    limit = 50
  ): Promise<ReadonlyArray<SlackActivityLogEntry>> => {
    if (convex) {
      // eslint-disable-next-line no-restricted-syntax -- arch-allow-effect-run: internal async Convex bridge
      const rows = await Effect.runPromise(
        convex
          .query<ReadonlyArray<SlackActivityLogEntry>>("slackAgent:listSlackActivityByTeamInternal", {
            teamId,
            limit
          })
          .pipe(Effect.orElseSucceed(() => []))
      )
      if (rows.length > 0) return rows
    }
    return (memActivities.get(teamId) ?? []).slice(0, limit)
  }

  const claimEventOnce = (dedupKey: string): boolean => {
    const now = Date.now()
    for (const [k, exp] of dedupEvents) {
      if (exp <= now) dedupEvents.delete(k)
    }
    if (dedupEvents.has(dedupKey)) return false
    dedupEvents.set(dedupKey, now + 15 * 60_000)
    return true
  }

  const signOAuthState = (accountId: string, teamId: string): string => {
    const exp = Date.now() + 10 * 60_000
    const payload = Buffer.from(JSON.stringify({ accountId, teamId, exp }), "utf8").toString(
      "base64url"
    )
    const macKey =
      keyRing.keys.get(keyRing.activeVersion) ?? Buffer.from("oa-slack-oauth-state", "utf8")
    const sig = createHmac("sha256", macKey).update(payload, "utf8").digest("base64url")
    return `${payload}.${sig}`
  }

  const verifyOAuthState = (
    state: string
  ): { readonly accountId: string; readonly teamId: string } | null => {
    const [payload, sig] = state.split(".")
    if (!payload || !sig) return null
    const macKey =
      keyRing.keys.get(keyRing.activeVersion) ?? Buffer.from("oa-slack-oauth-state", "utf8")
    const expected = createHmac("sha256", macKey).update(payload, "utf8").digest("base64url")
    const a = Buffer.from(sig, "utf8")
    const b = Buffer.from(expected, "utf8")
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null
    try {
      const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
        accountId?: string
        teamId?: string
        exp?: number
      }
      if (!parsed.accountId || !parsed.teamId || !parsed.exp || parsed.exp < Date.now()) {
        return null
      }
      return { accountId: parsed.accountId, teamId: parsed.teamId }
    } catch {
      return null
    }
  }

  const verifyWebhookForWorkspace = (
    ws: StoredWorkspaceDoc,
    opts: {
      readonly rawBody: string
      readonly timestampHeader?: string | undefined
      readonly signatureHeader?: string | undefined
      readonly nowSeconds?: number | undefined
    }
  ): void => {
    const envSecret = (
      process.env["OA_SLACK_SIGNING_SECRET"] ??
      process.env["SLACK_SIGNING_SECRET"] ??
      ""
    ).trim()
    const secret = decryptToken(ws, ws.signingSecretEnc) ?? envSecret
    if (!secret) {
      throw new SlackAgentServiceError(
        "Slack Signing Secret is not configured for HTTPS webhook verification",
        401
      )
    }
    const res = verifySlackRequestSignature({
      signingSecret: secret,
      timestampHeader: opts.timestampHeader,
      signatureHeader: opts.signatureHeader,
      rawBody: opts.rawBody,
      ...(opts.nowSeconds !== undefined ? { nowSeconds: opts.nowSeconds } : {})
    })
    if (!res.ok) {
      throw new SlackAgentServiceError(`Invalid Slack signature (${res.code})`, 401)
    }
  }

  return {
    keyRing,
    encryptToken,
    decryptToken,
    loadWorkspaceByTeam,
    loadWorkspaceBySlackTeam,
    saveWorkspace,
    removeWorkspace,
    loadChannel,
    saveChannel,
    listTeamChannels,
    ensureOrLoadChannelBinding,
    loadThread,
    saveThread,
    recordActivity,
    listActivities,
    claimEventOnce,
    signOAuthState,
    verifyOAuthState,
    verifyWebhookForWorkspace
  }
}

export type SlackAgentStore = ReturnType<typeof makeSlackAgentStore>
