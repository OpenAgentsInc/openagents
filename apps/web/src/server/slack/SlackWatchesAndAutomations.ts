import { createHash, randomUUID } from "node:crypto"
import {
  type AutomationCredentialMode,
  type AutomationLifecycleStatus,
  type AutomationRunOutcomeKind,
  type AutomationTriggerKind,
  DEFAULT_EVENT_AUTOMATION_MAX_RUNS,
  DEFAULT_EVENT_AUTOMATION_WINDOW_MS,
  DEFAULT_WATCH_TTL_MS,
  evaluateAutomationEventMatch,
  evaluateWatchPreWakeMatch,
  MAX_WATCH_TTL_MS,
  type NormalizedProviderEvent,
  resolveAutomationCredentialModeOnUpdate,
  type SlackAutomationRecord,
  type SlackResourceWatch,
  validateAutomationSpec,
  type WatchProvider
} from "@openagentsinc/shared/slack-watches-automations.ts"

export interface AutomationRunRecord {
  readonly runId: string
  readonly automationId: string
  readonly teamId: string
  readonly outcome: AutomationRunOutcomeKind
  readonly messageText?: string | undefined
  readonly misconfiguredReason?: string | undefined
  readonly credentialModeUsed: AutomationCredentialMode
  readonly createdAtMs: number
}

export interface ResilientPluginTaskRecord {
  readonly idempotencyHash: string
  readonly pluginName: string
  readonly taskName: string
  readonly payload: unknown
  readonly attempt: number
  readonly maxAttempts: number
  readonly nextRunAtMs: number
  readonly status: "queued" | "succeeded" | "failed_terminal"
  readonly lastError?: string | undefined
}

export const RETRY_BACKOFF_SECONDS = [30, 60, 120, 240] as const

export interface SlackWatchesAndAutomationsService {
  readonly createWatch: (opts: {
    readonly teamId: string
    readonly conversationKey: string
    readonly channelId: string
    readonly threadTs: string
    readonly provider: WatchProvider
    readonly resourceId: string
    readonly events: ReadonlyArray<string>
    readonly quietEvents?: ReadonlyArray<string> | undefined
    readonly intent: string
    readonly match?: Readonly<Record<string, unknown>> | undefined
    readonly requesterAccountId: string
    readonly requesterSlackUserId: string
    readonly ttlMs?: number | undefined
    readonly isChildAgentWatch?: boolean | undefined
    readonly autoCreatedFromAction?: boolean | undefined
    readonly nowMs?: number | undefined
  }) => SlackResourceWatch
  readonly cancelWatch: (watchId: string) => boolean
  readonly listWatches: (teamId: string, conversationKey?: string | undefined) => ReadonlyArray<SlackResourceWatch>
  readonly createAutomation: (opts: {
    readonly teamId: string
    readonly title: string
    readonly triggerKind: AutomationTriggerKind
    readonly cronOrOnceSpec?: string | undefined
    readonly eventProvider?: WatchProvider | undefined
    readonly eventName?: string | undefined
    readonly includeFilters?: Readonly<Record<string, unknown>> | undefined
    readonly excludeFilters?: Readonly<Record<string, unknown>> | undefined
    readonly skillName?: string | undefined
    readonly instruction: string
    readonly destinationChannelId: string
    readonly destinationVisibility: "public" | "private" | "slack_connect" | "dm"
    readonly creatorAccountId: string
    readonly creatorSlackUserId: string
    readonly credentialMode?: AutomationCredentialMode | undefined
    readonly maxRunsPerWindow?: number | undefined
    readonly windowMs?: number | undefined
    readonly idempotencyKey?: string | undefined
  }) => { readonly ok: boolean; readonly automation?: SlackAutomationRecord | undefined; readonly error?: string | undefined }
  readonly updateAutomation: (opts: {
    readonly automationId: string
    readonly actorAccountId: string
    readonly expectedRevision: number
    readonly instruction?: string | undefined
    readonly cronOrOnceSpec?: string | undefined
    readonly includeFilters?: Readonly<Record<string, unknown>> | undefined
    readonly excludeFilters?: Readonly<Record<string, unknown>> | undefined
    readonly credentialMode?: AutomationCredentialMode | undefined
    readonly lifecycleStatus?: AutomationLifecycleStatus | undefined
  }) => { readonly ok: boolean; readonly automation?: SlackAutomationRecord | undefined; readonly error?: string | undefined; readonly conflict?: boolean | undefined }
  readonly rehomeAutomation: (opts: {
    readonly automationId: string
    readonly actorAccountId: string
    readonly newDestinationChannelId: string
    readonly newDestinationVisibility: "public" | "private" | "slack_connect" | "dm"
  }) => { readonly ok: boolean; readonly automation?: SlackAutomationRecord | undefined; readonly error?: string | undefined }
  readonly deleteAutomation: (automationId: string, actorAccountId: string) => boolean
  readonly listAutomations: (teamId: string) => ReadonlyArray<SlackAutomationRecord>
  readonly routeProviderEvent: (
    teamId: string,
    event: NormalizedProviderEvent,
    nowMs?: number,
    onCreatorDmAlert?: ((creatorSlackUserId: string, reason: string) => void) | undefined
  ) => {
    readonly wokenWatches: ReadonlyArray<SlackResourceWatch>
    readonly quietWatches: ReadonlyArray<SlackResourceWatch>
    readonly triggeredAutomations: ReadonlyArray<SlackAutomationRecord>
    readonly rateBlockedAutomations: ReadonlyArray<SlackAutomationRecord>
  }
  readonly recordAutomationRunOutcome: (opts: {
    readonly automationId: string
    readonly outcome: AutomationRunOutcomeKind
    readonly messageText?: string | undefined
    readonly misconfiguredReason?: string | undefined
    readonly onCreatorDmAlert?: ((creatorSlackUserId: string, reason: string) => void) | undefined
  }) => AutomationRunRecord | undefined
  readonly listAutomationRuns: (automationId: string) => ReadonlyArray<AutomationRunRecord>
  readonly enqueuePluginTask: (opts: {
    readonly pluginName: string
    readonly taskName: string
    readonly key: string
    readonly payload: unknown
    readonly delaySeconds?: number | undefined
    readonly nowMs?: number | undefined
  }) => ResilientPluginTaskRecord
  readonly runDuePluginTasks: (
    runner: (ctx: {
      readonly pluginName: string
      readonly taskName: string
      readonly payload: unknown
      readonly attempt: number
      readonly lastDelivery: boolean
    }) => Promise<void>,
    nowMs?: number
  ) => Promise<ReadonlyArray<ResilientPluginTaskRecord>>
}

export const makeSlackWatchesAndAutomationsService = (): SlackWatchesAndAutomationsService => {
  const watches = new Map<string, SlackResourceWatch>()
  const automations = new Map<string, SlackAutomationRecord>()
  const automationByIdempotency = new Map<string, string>()
  const deletedIdempotencyKeys = new Set<string>()
  const runTimestampsByAutomation = new Map<string, Array<number>>()
  const runsByAutomation = new Map<string, Array<AutomationRunRecord>>()
  const pluginTasks = new Map<string, ResilientPluginTaskRecord>()

  const createWatch: SlackWatchesAndAutomationsService["createWatch"] = (opts) => {
    const now = opts.nowMs ?? Date.now()
    const clampedTtl = Math.min(
      Math.max(opts.ttlMs ?? DEFAULT_WATCH_TTL_MS, 60_000),
      MAX_WATCH_TTL_MS
    )
    // Replace existing auto-created watch on the same resource in the same conversation
    if (opts.autoCreatedFromAction) {
      for (const [id, existing] of watches.entries()) {
        if (
          existing.conversationKey === opts.conversationKey &&
          existing.provider === opts.provider &&
          existing.resourceId.toLowerCase() === opts.resourceId.toLowerCase() &&
          existing.autoCreatedFromAction
        ) {
          watches.delete(id)
        }
      }
    }
    const watch: SlackResourceWatch = {
      watchId: `wtch_${randomUUID().slice(0, 12)}`,
      teamId: opts.teamId,
      conversationKey: opts.conversationKey,
      channelId: opts.channelId,
      threadTs: opts.threadTs,
      provider: opts.provider,
      resourceId: opts.resourceId,
      events: [...opts.events],
      quietEvents: [...(opts.quietEvents ?? [])],
      intent: opts.intent,
      match: { ...(opts.match ?? {}) },
      requesterAccountId: opts.requesterAccountId,
      requesterSlackUserId: opts.requesterSlackUserId,
      isChildAgentWatch: Boolean(opts.isChildAgentWatch),
      autoCreatedFromAction: Boolean(opts.autoCreatedFromAction),
      active: true,
      createdAtMs: now,
      expiresAtMs: now + clampedTtl
    }
    watches.set(watch.watchId, watch)
    return watch
  }

  const cancelWatch: SlackWatchesAndAutomationsService["cancelWatch"] = (watchId) => {
    const existing = watches.get(watchId)
    if (!existing) return false
    watches.set(watchId, { ...existing, active: false })
    return true
  }

  const listWatches: SlackWatchesAndAutomationsService["listWatches"] = (
    teamId,
    conversationKey
  ) =>
    [...watches.values()].filter(
      (w) =>
        w.teamId === teamId &&
        w.active &&
        (conversationKey === undefined || w.conversationKey === conversationKey)
    )

  const createAutomation: SlackWatchesAndAutomationsService["createAutomation"] = (opts) => {
    if (opts.idempotencyKey) {
      const idemHash = `${opts.teamId}:${opts.idempotencyKey}`
      if (deletedIdempotencyKeys.has(idemHash)) {
        return {
          ok: false,
          error: "Idempotency key belongs to a deleted automation; supply a fresh key."
        }
      }
      const existingId = automationByIdempotency.get(idemHash)
      if (existingId && automations.has(existingId)) {
        return { ok: true, automation: automations.get(existingId)! }
      }
    }

    const includeFilters = opts.includeFilters ?? {}
    const excludeFilters = opts.excludeFilters ?? {}
    const check = validateAutomationSpec({
      triggerKind: opts.triggerKind,
      eventProvider: opts.eventProvider,
      eventName: opts.eventName,
      includeFilters,
      instruction: opts.instruction,
      destinationVisibility: opts.destinationVisibility
    })
    if (!check.valid) {
      return { ok: false, error: check.error }
    }

    const now = Date.now()
    const rec: SlackAutomationRecord = {
      automationId: `auto_${randomUUID().slice(0, 12)}`,
      teamId: opts.teamId,
      title: opts.title.trim(),
      triggerKind: opts.triggerKind,
      cronOrOnceSpec: opts.cronOrOnceSpec,
      eventProvider: opts.eventProvider,
      eventName: opts.eventName,
      includeFilters,
      excludeFilters,
      skillName: opts.skillName,
      instruction: opts.instruction,
      destinationChannelId: opts.destinationChannelId,
      destinationVisibility: opts.destinationVisibility,
      creatorAccountId: opts.creatorAccountId,
      creatorSlackUserId: opts.creatorSlackUserId,
      credentialMode: opts.credentialMode ?? "bot_service_account",
      status: "active",
      revision: 1,
      maxRunsPerWindow: opts.maxRunsPerWindow ?? DEFAULT_EVENT_AUTOMATION_MAX_RUNS,
      windowMs: opts.windowMs ?? DEFAULT_EVENT_AUTOMATION_WINDOW_MS,
      createdAtMs: now,
      updatedAtMs: now
    }
    automations.set(rec.automationId, rec)
    if (opts.idempotencyKey) {
      automationByIdempotency.set(`${opts.teamId}:${opts.idempotencyKey}`, rec.automationId)
    }
    return { ok: true, automation: rec }
  }

  const updateAutomation: SlackWatchesAndAutomationsService["updateAutomation"] = (opts) => {
    const existing = automations.get(opts.automationId)
    if (!existing) {
      return { ok: false, error: "Automation not found." }
    }
    const isCreator = existing.creatorAccountId === opts.actorAccountId
    if (existing.destinationVisibility !== "public" && !isCreator) {
      return {
        ok: false,
        error: "Private-channel and DM automations can only be edited by their creator."
      }
    }
    if (opts.expectedRevision !== existing.revision) {
      return {
        ok: false,
        conflict: true,
        error: `Revision conflict: expected ${opts.expectedRevision}, current is ${existing.revision}.`
      }
    }
    if (
      !isCreator &&
      opts.lifecycleStatus === "active" &&
      existing.credentialMode === "creator_delegated" &&
      opts.credentialMode !== "bot_service_account"
    ) {
      return {
        ok: false,
        error:
          "Non-creators cannot resume an automation using the creator's personal credentials; switch it to bot_service_account first."
      }
    }

    const instructionChanged =
      opts.instruction !== undefined && opts.instruction !== existing.instruction
    const scheduleChanged =
      opts.cronOrOnceSpec !== undefined && opts.cronOrOnceSpec !== existing.cronOrOnceSpec
    const filtersChanged =
      opts.includeFilters !== undefined || opts.excludeFilters !== undefined

    const credCheck = resolveAutomationCredentialModeOnUpdate({
      currentMode: existing.credentialMode,
      creatorAccountId: existing.creatorAccountId,
      actorAccountId: opts.actorAccountId,
      requestedMode: opts.credentialMode,
      instructionOrScheduleOrTriggerChanged:
        instructionChanged || scheduleChanged || filtersChanged
    })
    if (!credCheck.valid) {
      return { ok: false, error: credCheck.error }
    }

    const nextInstruction = opts.instruction ?? existing.instruction
    const nextInclude = opts.includeFilters ?? existing.includeFilters
    const specCheck = validateAutomationSpec({
      triggerKind: existing.triggerKind,
      eventProvider: existing.eventProvider,
      eventName: existing.eventName,
      includeFilters: nextInclude,
      instruction: nextInstruction,
      destinationVisibility: existing.destinationVisibility
    })
    if (!specCheck.valid) {
      return { ok: false, error: specCheck.error }
    }

    const updated: SlackAutomationRecord = {
      ...existing,
      instruction: nextInstruction,
      cronOrOnceSpec: opts.cronOrOnceSpec ?? existing.cronOrOnceSpec,
      includeFilters: nextInclude,
      excludeFilters: opts.excludeFilters ?? existing.excludeFilters,
      credentialMode: credCheck.nextMode,
      status: opts.lifecycleStatus ?? existing.status,
      revision: existing.revision + 1,
      updatedAtMs: Date.now()
    }
    automations.set(updated.automationId, updated)
    return { ok: true, automation: updated }
  }

  const rehomeAutomation: SlackWatchesAndAutomationsService["rehomeAutomation"] = (opts) => {
    const existing = automations.get(opts.automationId)
    if (!existing) return { ok: false, error: "Automation not found." }
    if (existing.creatorAccountId !== opts.actorAccountId) {
      return { ok: false, error: "Only the creator can move an automation to another channel." }
    }
    if (opts.newDestinationVisibility === "slack_connect") {
      return { ok: false, error: "Automations cannot deliver to Slack Connect channels." }
    }
    const updated: SlackAutomationRecord = {
      ...existing,
      destinationChannelId: opts.newDestinationChannelId,
      destinationVisibility: opts.newDestinationVisibility,
      revision: existing.revision + 1,
      updatedAtMs: Date.now()
    }
    automations.set(updated.automationId, updated)
    return { ok: true, automation: updated }
  }

  const deleteAutomation: SlackWatchesAndAutomationsService["deleteAutomation"] = (
    automationId,
    actorAccountId
  ) => {
    const existing = automations.get(automationId)
    if (!existing) return false
    if (existing.destinationVisibility !== "public" && existing.creatorAccountId !== actorAccountId) {
      return false
    }
    automations.delete(automationId)
    for (const [idemKey, id] of automationByIdempotency.entries()) {
      if (id === automationId) {
        automationByIdempotency.delete(idemKey)
        deletedIdempotencyKeys.add(idemKey)
      }
    }
    return true
  }

  const listAutomations: SlackWatchesAndAutomationsService["listAutomations"] = (teamId) =>
    [...automations.values()]
      .filter((a) => a.teamId === teamId)
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs)

  const routeProviderEvent: SlackWatchesAndAutomationsService["routeProviderEvent"] = (
    teamId,
    event,
    nowMs = Date.now(),
    onCreatorDmAlert
  ) => {
    const wokenWatches: Array<SlackResourceWatch> = []
    const quietWatches: Array<SlackResourceWatch> = []

    for (const [id, w] of watches.entries()) {
      if (w.teamId !== teamId) continue
      const res = evaluateWatchPreWakeMatch(w, event, nowMs)
      if (!res.matched) continue
      if (res.isQuiet) {
        quietWatches.push(w)
      } else {
        wokenWatches.push(w)
      }
      // Commit-scoped deployment watches close automatically on terminal outcome
      const isTerminalDeploy =
        w.provider === "vercel" &&
        w.resourceId.split(":").length === 3 &&
        (event.eventName === "deployment.succeeded" ||
          event.eventName === "deployment.error" ||
          event.eventName === "deployment.canceled")
      if (isTerminalDeploy) {
        watches.set(id, { ...w, active: false })
      }
    }

    const triggeredAutomations: Array<SlackAutomationRecord> = []
    const rateBlockedAutomations: Array<SlackAutomationRecord> = []

    for (const [id, auto] of automations.entries()) {
      if (auto.teamId !== teamId) continue
      if (!evaluateAutomationEventMatch(auto, event)) continue

      const prevStamps = (runTimestampsByAutomation.get(id) ?? []).filter(
        (ts) => nowMs - ts < auto.windowMs
      )
      if (prevStamps.length >= auto.maxRunsPerWindow) {
        const reason = `Automation "${auto.title}" exceeded ${auto.maxRunsPerWindow} runs in ${Math.round(auto.windowMs / 1000)}s and was paused. Narrow its filters before resuming.`
        const blocked: SlackAutomationRecord = {
          ...auto,
          status: "blocked_rate_limit",
          statusReason: reason,
          revision: auto.revision + 1,
          updatedAtMs: nowMs
        }
        automations.set(id, blocked)
        rateBlockedAutomations.push(blocked)
        onCreatorDmAlert?.(auto.creatorSlackUserId, reason)
        continue
      }

      prevStamps.push(nowMs)
      runTimestampsByAutomation.set(id, prevStamps)
      triggeredAutomations.push(auto)
    }

    return {
      wokenWatches,
      quietWatches,
      triggeredAutomations,
      rateBlockedAutomations
    }
  }

  const recordAutomationRunOutcome: SlackWatchesAndAutomationsService["recordAutomationRunOutcome"] =
    (opts) => {
      const auto = automations.get(opts.automationId)
      if (!auto) return undefined
      const now = Date.now()
      // Channel-message automations ALWAYS run with bot credentials regardless of delegation
      const effectiveCredMode: AutomationCredentialMode =
        auto.eventProvider === "slack" ? "bot_service_account" : auto.credentialMode
      const run: AutomationRunRecord = {
        runId: `arun_${randomUUID().slice(0, 12)}`,
        automationId: auto.automationId,
        teamId: auto.teamId,
        outcome: opts.outcome,
        messageText: opts.outcome === "message" ? opts.messageText : undefined,
        misconfiguredReason:
          opts.outcome === "misconfigured" ? opts.misconfiguredReason : undefined,
        credentialModeUsed: effectiveCredMode,
        createdAtMs: now
      }
      const list = runsByAutomation.get(auto.automationId) ?? []
      runsByAutomation.set(auto.automationId, [run, ...list])

      if (opts.outcome === "misconfigured") {
        const reason = opts.misconfiguredReason ?? "Automation reported misconfigured outcome."
        automations.set(auto.automationId, {
          ...auto,
          status: "blocked_misconfigured",
          statusReason: reason,
          revision: auto.revision + 1,
          updatedAtMs: now
        })
        opts.onCreatorDmAlert?.(auto.creatorSlackUserId, reason)
      }
      return run
    }

  const listAutomationRuns: SlackWatchesAndAutomationsService["listAutomationRuns"] = (
    automationId
  ) => runsByAutomation.get(automationId) ?? []

  const enqueuePluginTask: SlackWatchesAndAutomationsService["enqueuePluginTask"] = (opts) => {
    const now = opts.nowMs ?? Date.now()
    const hash = createHash("sha256")
      .update(`${opts.pluginName}\0${opts.taskName}\0${opts.key}`, "utf8")
      .digest("hex")
    const existing = pluginTasks.get(hash)
    if (existing && existing.status === "queued") {
      return existing
    }
    const rec: ResilientPluginTaskRecord = {
      idempotencyHash: hash,
      pluginName: opts.pluginName,
      taskName: opts.taskName,
      payload: opts.payload,
      attempt: 0,
      maxAttempts: 5,
      nextRunAtMs: now + Math.max(0, opts.delaySeconds ?? 0) * 1000,
      status: "queued"
    }
    pluginTasks.set(hash, rec)
    return rec
  }

  const runDuePluginTasks: SlackWatchesAndAutomationsService["runDuePluginTasks"] = async (
    runner,
    nowMs = Date.now()
  ) => {
    const processed: Array<ResilientPluginTaskRecord> = []
    for (const [hash, task] of pluginTasks.entries()) {
      if (task.status !== "queued" || task.nextRunAtMs > nowMs) continue
      const attemptNum = task.attempt + 1
      const lastDelivery = attemptNum >= task.maxAttempts
      try {
        await runner({
          pluginName: task.pluginName,
          taskName: task.taskName,
          payload: task.payload,
          attempt: attemptNum,
          lastDelivery
        })
        const done: ResilientPluginTaskRecord = {
          ...task,
          attempt: attemptNum,
          status: "succeeded"
        }
        pluginTasks.set(hash, done)
        processed.push(done)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (lastDelivery) {
          const failed: ResilientPluginTaskRecord = {
            ...task,
            attempt: attemptNum,
            status: "failed_terminal",
            lastError: msg
          }
          pluginTasks.set(hash, failed)
          processed.push(failed)
        } else {
          const backoffSec = RETRY_BACKOFF_SECONDS[Math.min(attemptNum - 1, RETRY_BACKOFF_SECONDS.length - 1)]!
          const retried: ResilientPluginTaskRecord = {
            ...task,
            attempt: attemptNum,
            nextRunAtMs: nowMs + backoffSec * 1000,
            lastError: msg
          }
          pluginTasks.set(hash, retried)
          processed.push(retried)
        }
      }
    }
    return processed
  }

  return {
    createWatch,
    cancelWatch,
    listWatches,
    createAutomation,
    updateAutomation,
    rehomeAutomation,
    deleteAutomation,
    listAutomations,
    routeProviderEvent,
    recordAutomationRunOutcome,
    listAutomationRuns,
    enqueuePluginTask,
    runDuePluginTasks
  }
}
