import { AbsolutePath, OpenCode } from "@opencode/sdk/effect"
import { Session } from "@opencode/schema"
import { Effect } from "effect"
import {
  extractEpochMs,
  extractLocationDirectory,
  mapJobStatusToSubagentStatus
} from "./engineHelpers.ts"
import type { OpenAgentsEngineInternals } from "./engineInternals.ts"
import type { EngineSubagentDetail, EngineSubagentStatus, ExternalSubagentAdapter } from "./engineTypes.ts"
import {
  parseSessionContextToAutonomousWakeups,
  parseSessionContextToSubagentTranscript
} from "./sessionContextParsers.ts"

export function registerExternalSubagentAdapter(
  this: OpenAgentsEngineInternals,
  adapter: ExternalSubagentAdapter
): () => void {
  const cleanPrefix = adapter.idPrefix.trim()
  if (cleanPrefix.length === 0) throw new Error("ExternalSubagentAdapter.idPrefix must be non-empty.")
  const idx = this.externalSubagentAdapters.findIndex((a) => a.idPrefix === cleanPrefix)
  if (idx >= 0) this.externalSubagentAdapters[idx] = adapter
  else this.externalSubagentAdapters.push(adapter)
  return () => {
    const i = this.externalSubagentAdapters.indexOf(adapter)
    if (i >= 0) this.externalSubagentAdapters.splice(i, 1)
  }
}

export function findExternalSubagentAdapter(
  this: OpenAgentsEngineInternals,
  subagentId: string
): ExternalSubagentAdapter | null {
  const clean = subagentId.trim()
  if (clean.length === 0) return null
  for (const adapter of this.externalSubagentAdapters) {
    if (clean.startsWith(adapter.idPrefix)) return adapter
  }
  return null
}

export function queueConversationContextNote(
  this: OpenAgentsEngineInternals,
  conversationId: string,
  note: string
): void {
  const text = note.trim()
  if (text.length === 0) return
  const key = (conversationId.trim() || this.activeConversationId) || "__default__"
  const existing = this.pendingExternalContextNotesByConv.get(key)
  if (existing) existing.push(text)
  else this.pendingExternalContextNotesByConv.set(key, [text])
}

export async function resolveParentSessionId(
  this: OpenAgentsEngineInternals,
  oc: OpenCode.Interface,
  conversationId?: string,
  knownChildIds?: ReadonlyArray<string>
): Promise<Session.ID | null> {
  const convId = conversationId?.trim() || this.activeConversationId
  if (convId.length > 0) {
    const mapped = this.convToSession.get(convId)
    if (mapped) {
      if (convId === this.activeConversationId) this.activeSessionId = mapped
      return mapped
    }
    const listed = await Effect.runPromise(
      oc.sessions
        .list({ directory: AbsolutePath.make(this.cwd), limit: 50 })
        .pipe(Effect.catch(() => Effect.succeed(null)))
    )
    const sessions = listed && Array.isArray(listed.data) ? listed.data : []
    let matched = sessions.find((item) => {
      const meta = item.metadata as Record<string, unknown> | undefined
      return meta?.["openagentsConversationId"] === convId
    })
    if (!matched) {
      const allListed = await Effect.runPromise(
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
      this.managedSessions.add(sid)
      this.convToSession.set(convId, sid)
      this.sessionToConv.set(sid, convId)
      if (convId === this.activeConversationId) this.activeSessionId = sid
      return sid
    }
  }

  if (
    this.activeSessionId &&
    (convId.length === 0 ||
      this.sessionToConv.get(this.activeSessionId) === convId ||
      !this.sessionToConv.has(this.activeSessionId))
  ) {
    return this.activeSessionId
  }

  // Fallback for sessions created before `openagentsConversationId` metadata was attached:
  // if the conversation references any known child subagent session ID, recover its parentID directly.
  if (knownChildIds && knownChildIds.length > 0) {
    for (const rawId of knownChildIds) {
      const cid = rawId.trim()
      if (!cid.startsWith("ses_")) continue
      const info = await Effect.runPromise(
        oc.sessions
          .get({ sessionID: Session.ID.make(cid) })
          .pipe(Effect.catch(() => Effect.succeed(null)))
      )
      if (info && typeof info.parentID === "string" && info.parentID.length > 0) {
        const parentSid = Session.ID.make(info.parentID)
        this.managedSessions.add(parentSid)
        if (convId.length > 0) {
          this.convToSession.set(convId, parentSid)
          this.sessionToConv.set(parentSid, convId)
        }
        if (!convId || convId === this.activeConversationId) {
          this.activeSessionId = parentSid
        }
        return parentSid
      }
    }
  }

  return null
}

export async function getSubagentDetail(this: OpenAgentsEngineInternals, childSessionId: string): Promise<EngineSubagentDetail | null> {
  const cleanId = childSessionId.trim()
  if (cleanId.length === 0) return null
  const extAdapter = this.findExternalSubagentAdapter(cleanId)
  if (extAdapter) {
    try {
      return await extAdapter.getDetail(cleanId)
    } catch {
      return null
    }
  }
  if (!cleanId.startsWith("ses_")) return null
  const oc = await this.start().catch(() => null)
  if (!oc) {
    const cached = this.subagents.get(cleanId)
    return cached ? this.detailSubagent(cached) : null
  }
  try {
    const sid = Session.ID.make(cleanId)
    const [info, ctx, activeMap] = await Promise.all([
      Effect.runPromise(oc.sessions.get({ sessionID: sid }).pipe(Effect.catch(() => Effect.succeed(null)))),
      Effect.runPromise(oc.sessions.context({ sessionID: sid }).pipe(Effect.catch(() => Effect.succeed([])))),
      Effect.runPromise(oc.sessions.active().pipe(Effect.catch(() => Effect.succeed({} as Record<string, unknown>))))
    ])
    if (!info) {
      const cached = this.subagents.get(cleanId)
      return cached ? this.detailSubagent(cached) : null
    }

    const infoRec = info as unknown as Record<string, unknown>
    const parentId =
      typeof infoRec["parentID"] === "string"
        ? infoRec["parentID"]
        : (this.activeSessionId ?? "")
    const jobs = parentId.length > 0
      ? await Effect.runPromise(
          oc.experimental.job
            .list({ sessionID: Session.ID.make(parentId), kind: "subagent" })
            .pipe(Effect.catch(() => Effect.succeed([])))
        )
      : []
    const matchedJob = (Array.isArray(jobs) ? jobs : []).find((j) => {
      const rec = j as unknown as Record<string, unknown>
      return rec["childSessionID"] === cleanId || rec["id"] === cleanId
    }) as Record<string, unknown> | undefined

    const baseDir = extractLocationDirectory(infoRec) || this.cwd
    const parsed = parseSessionContextToSubagentTranscript(Array.isArray(ctx) ? ctx : [], baseDir)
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

    const sub = this.upsertSubagent(cleanId, {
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
    return this.detailSubagent(sub)
  } catch {
    const cached = this.subagents.get(cleanId)
    return cached ? this.detailSubagent(cached) : null
  }
}

export async function hydrateSubagentsForConversation(
  this: OpenAgentsEngineInternals,
  conversationId?: string,
  knownChildIds?: ReadonlyArray<string>
): Promise<ReadonlyArray<EngineSubagentDetail>> {
  const targetConvId = conversationId?.trim() || this.activeConversationId
  const externalDetails: Array<EngineSubagentDetail> = []
  const seenExternalIds = new Set<string>()
  for (const adapter of this.externalSubagentAdapters) {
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
      const extAdapter = this.findExternalSubagentAdapter(cid)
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

  const oc = await this.start().catch(() => null)
  if (!oc) {
    if (externalDetails.length > 0) {
      externalDetails.sort((a, b) => a.startedAtMs - b.startedAtMs)
      this.emit({
        kind: "subagents_sync",
        parentSessionId: this.activeSessionId ?? targetConvId,
        subagents: externalDetails
      })
    }
    return externalDetails
  }
  const parentSid = await this.resolveParentSessionId(oc, conversationId, knownChildIds)
  if (!parentSid) {
    const directDetails: Array<EngineSubagentDetail> = [...externalDetails]
    if (knownChildIds && knownChildIds.length > 0) {
      for (const id of knownChildIds) {
        if (seenExternalIds.has(id.trim())) continue
        const detail = await this.getSubagentDetail(id)
        if (detail && !seenExternalIds.has(detail.id)) {
          seenExternalIds.add(detail.id)
          directDetails.push(detail)
        }
      }
    }
    directDetails.sort((a, b) => a.startedAtMs - b.startedAtMs)
    if (directDetails.length > 0) {
      this.emit({
        kind: "subagents_sync",
        parentSessionId: directDetails[0]!.parentSessionId || targetConvId,
        subagents: directDetails
      })
      return directDetails
    }
    this.emit({ kind: "subagents_sync", parentSessionId: "", subagents: [] })
    return []
  }

  const [listed, jobs, parentCtx] = await Promise.all([
    Effect.runPromise(
      oc.sessions
        .list({ parentID: parentSid, limit: 50 })
        .pipe(Effect.catch(() => Effect.succeed(null)))
    ),
    Effect.runPromise(
      oc.experimental.job
        .list({ sessionID: parentSid, kind: "subagent" })
        .pipe(Effect.catch(() => Effect.succeed([])))
    ),
    Effect.runPromise(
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
    const detail = await this.getSubagentDetail(cid)
    if (detail) details.push(detail)
  }
  details.sort((a, b) => a.startedAtMs - b.startedAtMs)

  this.emit({
    kind: "subagents_sync",
    parentSessionId: parentSid,
    subagents: details
  })

  const wakeups = parseSessionContextToAutonomousWakeups(
    Array.isArray(parentCtx) ? parentCtx : [],
    this.activeSessions.has(parentSid)
  )
  if (wakeups.length > 0) {
    const resolvedConvId =
      conversationId?.trim() ||
      this.sessionToConv.get(parentSid) ||
      this.activeConversationId
    this.emit({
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
  this: OpenAgentsEngineInternals,
  parentSessionId: string,
  knownConversationId: string,
  notify: boolean
): Promise<void> {
  const oc = this.opencode
  if (!oc || !parentSessionId.startsWith("ses_")) return
  const sid = Session.ID.make(parentSessionId)
  const info = await Effect.runPromise(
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
    this.sessionToConv.get(parentSessionId) ||
    ""
  if (resolvedConvId.length === 0) return
  this.sessionToConv.set(parentSessionId, resolvedConvId)
  if (!this.convToSession.has(resolvedConvId)) {
    this.convToSession.set(resolvedConvId, sid)
  }

  const parentCtx = await Effect.runPromise(
    oc.sessions.context({ sessionID: sid }).pipe(Effect.catch(() => Effect.succeed([])))
  )
  const wakeups = parseSessionContextToAutonomousWakeups(
    Array.isArray(parentCtx) ? parentCtx : [],
    false
  )
  if (wakeups.length === 0) return
  this.emit({
    kind: "session_wakeups_sync",
    conversationId: resolvedConvId,
    sessionId: parentSessionId,
    wakeups,
    notify
  })
}

export async function listSubagents(this: OpenAgentsEngineInternals): Promise<ReadonlyArray<EngineSubagentDetail>> {
  return this.hydrateSubagentsForConversation(this.activeConversationId)
}

export async function stopSubagent(
  this: OpenAgentsEngineInternals,
  childSessionId: string
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const cleanId = childSessionId.trim()
  const extAdapter = this.findExternalSubagentAdapter(cleanId)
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
  const oc = await this.start().catch(() => null)
  if (!oc) return { ok: false, error: "Engine not started." }
  try {
    await Effect.runPromise(
      oc.experimental.job.cancel({ id: cleanId }).pipe(Effect.ignore)
    )
    await Effect.runPromise(
      oc.sessions
        .interrupt({ sessionID: Session.ID.make(cleanId), resume: false })
        .pipe(Effect.ignore)
    )
    const existing = this.subagents.get(cleanId)
    if (existing) {
      existing.status = "stopped"
      existing.endedAtMs = Date.now()
      existing.currentAction = ""
      existing.waitingPermission = false
      this.emitSubagentActivityIfActive(existing, { kind: "status", status: "stopped" })
      this.emitSubagentUpdateIfActive(existing)
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function sendSubagentMessage(
  this: OpenAgentsEngineInternals,
  childSessionId: string,
  text: string
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const cleanId = childSessionId.trim()
  const cleanText = text.trim()
  if (cleanId.length === 0 || cleanText.length === 0) {
    return { ok: false, error: "Subagent session ID and message are required." }
  }
  const extAdapter = this.findExternalSubagentAdapter(cleanId)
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
  const oc = await this.start().catch(() => null)
  if (!oc) return { ok: false, error: "Engine not started." }
  try {
    await Effect.runPromise(
      oc.sessions.prompt({
        sessionID: Session.ID.make(cleanId),
        text: cleanText,
        delivery: "steer"
      })
    )
    const existing = this.subagents.get(cleanId)
    if (existing) {
      existing.status = "running"
      existing.endedAtMs = null
      existing.currentAction = "Working…"
      this.emitSubagentActivityIfActive(existing, { kind: "status", status: "running" })
      this.emitSubagentUpdateIfActive(existing)
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
