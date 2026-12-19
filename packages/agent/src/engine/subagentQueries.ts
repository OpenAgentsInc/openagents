import type { PsionicRuntimeBackend } from "../psionic-engine/layers/desktopPluginTypes.ts"
import { Session } from "./pluginContract.ts"
import { Effect } from "effect"
import {
  extractEpochMs,
  extractLocationDirectory,
  mapJobStatusToSubagentStatus
} from "./engineHelpers.ts"
import type { OpenAgentsEngineContext } from "./engineInternals.ts"
import type {
  EngineSubagentDetail,
  EngineSubagentStatus,
  ExternalSubagentAdapter
} from "./engineTypes.ts"
import {
  parseSessionContextToAutonomousWakeups,
  parseSessionContextToSubagentTranscript
} from "./sessionContextParsers.ts"
import {
  detailSubagent,
  emitSubagentActivityIfActive,
  emitSubagentUpdateIfActive,
  upsertSubagent
} from "./subagentTracker.ts"

export function registerExternalSubagentAdapter(
  ctx: OpenAgentsEngineContext,
  adapter: ExternalSubagentAdapter
): () => void {
  const cleanPrefix = adapter.idPrefix.trim()
  if (cleanPrefix.length === 0) throw new Error("ExternalSubagentAdapter.idPrefix must be non-empty.")
  const idx = ctx.externalSubagentAdapters.findIndex((a) => a.idPrefix === cleanPrefix)
  if (idx >= 0) ctx.externalSubagentAdapters[idx] = adapter
  else ctx.externalSubagentAdapters.push(adapter)
  return () => {
    const i = ctx.externalSubagentAdapters.indexOf(adapter)
    if (i >= 0) ctx.externalSubagentAdapters.splice(i, 1)
  }
}

export function findExternalSubagentAdapter(
  ctx: OpenAgentsEngineContext,
  subagentId: string
): ExternalSubagentAdapter | null {
  const clean = subagentId.trim()
  if (clean.length === 0) return null
  for (const adapter of ctx.externalSubagentAdapters) {
    if (clean.startsWith(adapter.idPrefix)) return adapter
  }
  return null
}

export function queueConversationContextNote(
  ctx: OpenAgentsEngineContext,
  conversationId: string,
  note: string
): void {
  const text = note.trim()
  if (text.length === 0) return
  const key = (conversationId.trim() || ctx.activeConversationId) || "__default__"
  const existing = ctx.pendingExternalContextNotesByConv.get(key)
  if (existing) existing.push(text)
  else ctx.pendingExternalContextNotesByConv.set(key, [text])
}

export async function resolveParentSessionId(
  ctx: OpenAgentsEngineContext,
  oc: PsionicRuntimeBackend,
  conversationId?: string,
  knownChildIds?: ReadonlyArray<string>
): Promise<Session.ID | null> {
  const convId = conversationId?.trim() || ctx.activeConversationId
  if (convId.length > 0) {
    const mapped = ctx.convToSession.get(convId)
    if (mapped) {
      if (convId === ctx.activeConversationId) ctx.activeSessionId = mapped
      return mapped
    }
    const listed = await ctx.runPromise(
      oc.sessions
        .list({ directory: ctx.cwd, limit: 50 })
        .pipe(Effect.catch(() => Effect.succeed(null)))
    )
    const sessions = listed && Array.isArray(listed.data) ? listed.data : []
    let matched = sessions.find((item) => {
      const meta = item.metadata as Record<string, unknown> | undefined
      return meta?.["openagentsConversationId"] === convId
    })
    if (!matched) {
      const allListed = await ctx.runPromise(
        oc.sessions
          .list({ limit: 100 })
          .pipe(Effect.catch(() => Effect.succeed(null)))
      )
      const allSessions = allListed && Array.isArray(allListed.data) ? allListed.data : []
      matched = allSessions.find((item) => {
        const meta = item.metadata as Record<string, unknown> | undefined
        return meta?.["openagentsConversationId"] === convId
      })
    }
    if (matched && typeof matched.id === "string") {
      const sid = Session.ID.make(matched.id)
      ctx.managedSessions.add(sid)
      ctx.convToSession.set(convId, sid)
      ctx.sessionToConv.set(sid, convId)
      if (convId === ctx.activeConversationId) ctx.activeSessionId = sid
      return sid
    }
  }

  if (
    ctx.activeSessionId &&
    (convId.length === 0 ||
      ctx.sessionToConv.get(ctx.activeSessionId) === convId ||
      !ctx.sessionToConv.has(ctx.activeSessionId))
  ) {
    return ctx.activeSessionId
  }

  // Fallback for sessions created before `openagentsConversationId` metadata was attached:
  // if the conversation references any known child subagent session ID, recover its parentID directly.
  if (knownChildIds && knownChildIds.length > 0) {
    for (const rawId of knownChildIds) {
      const cid = rawId.trim()
      if (!cid.startsWith("ses_")) continue
      const info = await ctx.runPromise(
        oc.sessions
          .get({ sessionID: Session.ID.make(cid) })
          .pipe(Effect.catch(() => Effect.succeed(null)))
      )
      if (info && typeof info.parentID === "string" && info.parentID.length > 0) {
        const parentSid = Session.ID.make(info.parentID)
        ctx.managedSessions.add(parentSid)
        if (convId.length > 0) {
          ctx.convToSession.set(convId, parentSid)
          ctx.sessionToConv.set(parentSid, convId)
        }
        if (!convId || convId === ctx.activeConversationId) {
          ctx.activeSessionId = parentSid
        }
        return parentSid
      }
    }
  }

  return null
}

export async function getSubagentDetail(
  ctx: OpenAgentsEngineContext,
  childSessionId: string
): Promise<EngineSubagentDetail | null> {
  const cleanId = childSessionId.trim()
  if (cleanId.length === 0) return null
  const extAdapter = findExternalSubagentAdapter(ctx, cleanId)
  if (extAdapter) {
    try {
      return await extAdapter.getDetail(cleanId)
    } catch {
      return null
    }
  }
  if (!cleanId.startsWith("ses_")) return null
  const oc = await ctx.start().catch(() => null)
  if (!oc) {
    const cached = ctx.subagents.get(cleanId)
    return cached ? detailSubagent(ctx, cached) : null
  }
  try {
    const sid = Session.ID.make(cleanId)
    const [info, sessionCtx, activeMap] = await Promise.all([
      ctx.runPromise(oc.sessions.get({ sessionID: sid }).pipe(Effect.catch(() => Effect.succeed(null)))),
      ctx.runPromise(oc.sessions.context({ sessionID: sid }).pipe(Effect.catch(() => Effect.succeed([])))),
      ctx.runPromise(oc.sessions.active().pipe(Effect.catch(() => Effect.succeed({} as Record<string, unknown>))))
    ])
    if (!info) {
      const cached = ctx.subagents.get(cleanId)
      return cached ? detailSubagent(ctx, cached) : null
    }

    const infoRec = info as unknown as Record<string, unknown>
    const parentId =
      typeof infoRec["parentID"] === "string"
        ? infoRec["parentID"]
        : (ctx.activeSessionId ?? "")
    const jobs = parentId.length > 0
      ? await ctx.runPromise(
          oc.experimental.job
            .list({ sessionID: Session.ID.make(parentId), kind: "subagent" })
            .pipe(Effect.catch(() => Effect.succeed([])))
        )
      : []
    const matchedJob = (Array.isArray(jobs) ? jobs : []).find((j) => {
      const rec = j as unknown as Record<string, unknown>
      return rec["childSessionID"] === cleanId || rec["id"] === cleanId
    }) as Record<string, unknown> | undefined

    const baseDir = extractLocationDirectory(infoRec) || ctx.cwd
    const parsed = parseSessionContextToSubagentTranscript(
      Array.isArray(sessionCtx) ? sessionCtx : [],
      baseDir
    )
    const isRunningActive = Boolean(
      activeMap && typeof activeMap === "object" && cleanId in activeMap
    )
    const jobStatus = matchedJob ? mapJobStatusToSubagentStatus(matchedJob["status"]) : null
    const status: EngineSubagentStatus =
      isRunningActive || jobStatus === "running"
        ? "running"
        : jobStatus === "stopped" || parsed.lastIdleOutcome === "interrupted"
          ? "stopped"
          : jobStatus === "failed" || parsed.lastIdleOutcome === "failed" || parsed.errorText.length > 0
            ? "failed"
            : "completed"

    const timeRec =
      typeof infoRec["time"] === "object" && infoRec["time"] !== null
        ? (infoRec["time"] as Record<string, unknown>)
        : null
    const startedAtMs =
      parsed.startedAtMs ??
      extractEpochMs(timeRec?.["created"]) ??
      Date.now()
    const endedAtMs =
      status === "running"
        ? null
        : parsed.endedAtMs ?? extractEpochMs(timeRec?.["updated"]) ?? null
    const title =
      (typeof infoRec["title"] === "string" && infoRec["title"].trim().length > 0
        ? infoRec["title"].trim()
        : "") ||
      (typeof matchedJob?.["description"] === "string" ? String(matchedJob["description"]).trim() : "") ||
      "Subagent"
    const agent =
      (typeof infoRec["agent"] === "string" && infoRec["agent"].trim().length > 0
        ? infoRec["agent"].trim()
        : "") ||
      (typeof matchedJob?.["agent"] === "string" ? String(matchedJob["agent"]).trim() : "") ||
      "general"

    const sub = upsertSubagent(ctx, cleanId, {
      parentSessionId: parentId,
      agent,
      title,
      description: title,
      prompt: parsed.prompt,
      directory: parsed.directory,
      status,
      startedAtMs,
      endedAtMs,
      toolCount: parsed.toolCount,
      currentAction: status === "running" ? parsed.currentAction || "Working…" : "",
      reply: parsed.reply,
      errorText: parsed.errorText
    })
    sub.activity = [...parsed.activity]
    sub.nextActSeq = Math.max(sub.nextActSeq, parsed.activity.length)
    return detailSubagent(ctx, sub)
  } catch {
    const cached = ctx.subagents.get(cleanId)
    return cached ? detailSubagent(ctx, cached) : null
  }
}

export async function hydrateSubagentsForConversation(
  ctx: OpenAgentsEngineContext,
  conversationId?: string,
  knownChildIds?: ReadonlyArray<string>
): Promise<ReadonlyArray<EngineSubagentDetail>> {
  const targetConvId = conversationId?.trim() || ctx.activeConversationId
  const externalDetails: Array<EngineSubagentDetail> = []
  const seenExternalIds = new Set<string>()
  for (const adapter of ctx.externalSubagentAdapters) {
    try {
      const listedExt = await adapter.listForConversation(targetConvId)
      for (const item of listedExt) {
        if (item && typeof item.id === "string" && item.id.length > 0 && !seenExternalIds.has(item.id)) {
          seenExternalIds.add(item.id)
          externalDetails.push(item)
        }
      }
    } catch {
      // Ignore individual adapter failures during hydration so native & sibling adapters still render.
    }
  }
  if (knownChildIds && knownChildIds.length > 0) {
    for (const rawId of knownChildIds) {
      const cid = rawId.trim()
      if (cid.length === 0 || seenExternalIds.has(cid)) continue
      const extAdapter = findExternalSubagentAdapter(ctx, cid)
      if (!extAdapter) continue
      try {
        const detail = await extAdapter.getDetail(cid)
        if (detail && !seenExternalIds.has(detail.id)) {
          seenExternalIds.add(detail.id)
          externalDetails.push(detail)
        }
      } catch {
        // Best-effort lookup
      }
    }
  }

  const oc = await ctx.start().catch(() => null)
  if (!oc) {
    if (externalDetails.length > 0) {
      externalDetails.sort((a, b) => a.startedAtMs - b.startedAtMs)
      ctx.emit({
        kind: "subagents_sync",
        parentSessionId: ctx.activeSessionId ?? targetConvId,
        subagents: externalDetails
      })
    }
    return externalDetails
  }
  const parentSid = await resolveParentSessionId(ctx, oc, conversationId, knownChildIds)
  if (!parentSid) {
    const directDetails: Array<EngineSubagentDetail> = [...externalDetails]
    if (knownChildIds && knownChildIds.length > 0) {
      for (const id of knownChildIds) {
        if (seenExternalIds.has(id.trim())) continue
        const detail = await getSubagentDetail(ctx, id)
        if (detail && !seenExternalIds.has(detail.id)) {
          seenExternalIds.add(detail.id)
          directDetails.push(detail)
        }
      }
    }
    directDetails.sort((a, b) => a.startedAtMs - b.startedAtMs)
    if (directDetails.length > 0) {
      ctx.emit({
        kind: "subagents_sync",
        parentSessionId: directDetails[0]!.parentSessionId || targetConvId,
        subagents: directDetails
      })
      return directDetails
    }
    ctx.emit({ kind: "subagents_sync", parentSessionId: "", subagents: [] })
    return []
  }

  const [listed, jobs, parentCtx] = await Promise.all([
    ctx.runPromise(
      oc.sessions
        .list({ parentID: parentSid, limit: 50 })
        .pipe(Effect.catch(() => Effect.succeed(null)))
    ),
    ctx.runPromise(
      oc.experimental.job
        .list({ sessionID: parentSid, kind: "subagent" })
        .pipe(Effect.catch(() => Effect.succeed([])))
    ),
    ctx.runPromise(
      oc.sessions
        .context({ sessionID: parentSid })
        .pipe(Effect.catch(() => Effect.succeed([])))
    )
  ])

  const childIds = new Set<string>()
  const listedSessions = listed && Array.isArray(listed.data) ? listed.data : []
  for (const s of listedSessions) {
    if (typeof s.id === "string" && s.id.length > 0) childIds.add(s.id)
  }
  for (const j of Array.isArray(jobs) ? jobs : []) {
    const rec = j as unknown as Record<string, unknown>
    const cid =
      typeof rec["childSessionID"] === "string" && rec["childSessionID"].length > 0
        ? rec["childSessionID"]
        : typeof rec["id"] === "string"
          ? rec["id"]
          : ""
    if (cid.length > 0) childIds.add(cid)
  }
  if (knownChildIds) {
    for (const cid of knownChildIds) {
      if (cid.trim().startsWith("ses_")) childIds.add(cid.trim())
    }
  }

  const details: Array<EngineSubagentDetail> = [...externalDetails]
  for (const cid of childIds) {
    if (seenExternalIds.has(cid)) continue
    const detail = await getSubagentDetail(ctx, cid)
    if (detail) details.push(detail)
  }
  details.sort((a, b) => a.startedAtMs - b.startedAtMs)

  ctx.emit({
    kind: "subagents_sync",
    parentSessionId: parentSid,
    subagents: details
  })

  const wakeups = parseSessionContextToAutonomousWakeups(
    Array.isArray(parentCtx) ? parentCtx : [],
    ctx.activeSessions.has(parentSid)
  )
  if (wakeups.length > 0) {
    const resolvedConvId =
      conversationId?.trim() ||
      ctx.sessionToConv.get(parentSid) ||
      ctx.activeConversationId
    ctx.emit({
      kind: "session_wakeups_sync",
      conversationId: resolvedConvId,
      sessionId: parentSid,
      wakeups,
      notify: false
    })
  }

  return details
}

export async function syncBackgroundParentWakeups(
  ctx: OpenAgentsEngineContext,
  parentSessionId: string,
  knownConversationId: string,
  notify: boolean
): Promise<void> {
  const oc = ctx.opencode
  if (!oc || !parentSessionId.startsWith("ses_")) return
  const sid = Session.ID.make(parentSessionId)
  const info = await ctx.runPromise(
    oc.sessions.get({ sessionID: sid }).pipe(Effect.catch(() => Effect.succeed(null)))
  )
  if (!info) return
  const infoRec = info as unknown as Record<string, unknown>
  // Skip child subagent sessions; only parent sessions produce chat wakeup messages.
  if (typeof infoRec["parentID"] === "string" && infoRec["parentID"].length > 0) return

  const meta =
    typeof infoRec["metadata"] === "object" && infoRec["metadata"] !== null
      ? (infoRec["metadata"] as Record<string, unknown>)
      : null
  const resolvedConvId =
    knownConversationId.trim() ||
    (typeof meta?.["openagentsConversationId"] === "string"
      ? meta["openagentsConversationId"].trim()
      : "") ||
    ctx.sessionToConv.get(parentSessionId) ||
    ""
  if (resolvedConvId.length === 0) return
  ctx.sessionToConv.set(parentSessionId, resolvedConvId)
  if (!ctx.convToSession.has(resolvedConvId)) {
    ctx.convToSession.set(resolvedConvId, sid)
  }

  const parentCtx = await ctx.runPromise(
    oc.sessions.context({ sessionID: sid }).pipe(Effect.catch(() => Effect.succeed([])))
  )
  const wakeups = parseSessionContextToAutonomousWakeups(
    Array.isArray(parentCtx) ? parentCtx : [],
    false
  )
  if (wakeups.length === 0) return
  ctx.emit({
    kind: "session_wakeups_sync",
    conversationId: resolvedConvId,
    sessionId: parentSessionId,
    wakeups,
    notify
  })
}

export async function listSubagents(
  ctx: OpenAgentsEngineContext
): Promise<ReadonlyArray<EngineSubagentDetail>> {
  return hydrateSubagentsForConversation(ctx, ctx.activeConversationId)
}

export async function stopSubagent(
  ctx: OpenAgentsEngineContext,
  childSessionId: string
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const cleanId = childSessionId.trim()
  const extAdapter = findExternalSubagentAdapter(ctx, cleanId)
  if (extAdapter) {
    try {
      return await extAdapter.stop(cleanId)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
  if (!cleanId.startsWith("ses_")) {
    return { ok: false, error: "Invalid subagent session ID." }
  }
  const oc = await ctx.start().catch(() => null)
  if (!oc) return { ok: false, error: "Engine not started." }
  try {
    await ctx.runPromise(
      oc.experimental.job.cancel({ id: cleanId }).pipe(Effect.ignore)
    )
    await ctx.runPromise(
      oc.sessions
        .interrupt({ sessionID: Session.ID.make(cleanId), resume: false })
        .pipe(Effect.ignore)
    )
    const existing = ctx.subagents.get(cleanId)
    if (existing) {
      existing.status = "stopped"
      existing.endedAtMs = Date.now()
      existing.currentAction = ""
      existing.waitingPermission = false
      emitSubagentActivityIfActive(ctx, existing, { kind: "status", status: "stopped" })
      emitSubagentUpdateIfActive(ctx, existing)
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function sendSubagentMessage(
  ctx: OpenAgentsEngineContext,
  childSessionId: string,
  text: string
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const cleanId = childSessionId.trim()
  const cleanText = text.trim()
  if (cleanId.length === 0 || cleanText.length === 0) {
    return { ok: false, error: "Subagent session ID and message are required." }
  }
  const extAdapter = findExternalSubagentAdapter(ctx, cleanId)
  if (extAdapter) {
    try {
      return await extAdapter.sendMessage(cleanId, cleanText)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
  if (!cleanId.startsWith("ses_")) {
    return { ok: false, error: "Subagent session ID and message are required." }
  }
  const oc = await ctx.start().catch(() => null)
  if (!oc) return { ok: false, error: "Engine not started." }
  try {
    await ctx.runPromise(
      oc.sessions.prompt({
        sessionID: Session.ID.make(cleanId),
        text: cleanText,
        delivery: "steer"
      })
    )
    const existing = ctx.subagents.get(cleanId)
    if (existing) {
      existing.status = "running"
      existing.endedAtMs = null
      existing.currentAction = "Working…"
      emitSubagentActivityIfActive(ctx, existing, { kind: "status", status: "running" })
      emitSubagentUpdateIfActive(ctx, existing)
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
