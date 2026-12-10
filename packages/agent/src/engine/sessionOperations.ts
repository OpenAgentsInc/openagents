import fs from "node:fs"
import path from "node:path"
import { AbsolutePath, Location, type OpenCode } from "@opencode/sdk/effect"
import {
  Form,
  Mcp,
  Permission,
  PermissionSaved,
  Session,
  SessionMessage
} from "@opencode/schema"
import type { AcpMcpServer } from "@openagentsinc/effect-acp"
import { Duration, Effect } from "effect"
import { AgentTurnError } from "./agentRuntimeErrors.ts"
import {
  ConversationSearchIndex,
  parseOpenCodeContextToMirrorEntries,
  resolveOpenAgentsSearchDbPath,
  writeSanitizedTranscriptMirror
} from "../conversationSearch.ts"
import { FIREWORKS_PROVIDER_ID } from "../fireworksProviderPlugin.ts"
import { PSIONIC_PROVIDER_ID } from "../psionicProviderPlugin.ts"
import { SUBQ_PROVIDER_ID } from "../subqProviderPlugin.ts"
import type { OpenAgentsEngineContext } from "./engineInternals.ts"
import type { QuestionAnswerValue } from "./engineTypes.ts"
import { parseModelRef } from "./openCodeLayer.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

export async function replyPermission(
  ctx: OpenAgentsEngineContext,
  requestId: string,
  decision: "once" | "always" | "reject",
  sessionId?: string,
  message?: string
): Promise<boolean> {
  const cleanRequestId = requestId.trim()
  if (!cleanRequestId) return false
  for (const adapter of ctx.externalSubagentAdapters) {
    if (!adapter.replyPermission) continue
    try {
      const handled = await adapter.replyPermission(cleanRequestId, decision, sessionId, message)
      if (handled) {
        ctx.emit({
          kind: "permission_replied",
          id: cleanRequestId,
          sessionId: sessionId?.trim() || (ctx.activeSessionId ?? ""),
          reply: decision,
          ...(ctx.activeConversationId.length > 0
            ? { conversationId: ctx.activeConversationId }
            : {})
        })
        return true
      }
    } catch (err) { recordNonFatalError("sessionOperations", err) }
  }
  if (!ctx.opencode) return false
  const targetSession = sessionId?.trim()
    ? Session.ID.make(sessionId.trim())
    : ctx.activeSessionId
  if (!targetSession) return false
  const oc = ctx.opencode
  try {
    await ctx.runPromise(
      oc.permission.reply({
        sessionID: targetSession,
        requestID: Permission.ID.make(cleanRequestId),
        decision,
        ...(message ? { message } : {})
      })
    )
    return true
  } catch {
    return false
  }
}

const toExternalQuestionAnswer = (
  answer: Record<string, QuestionAnswerValue>
): Record<string, string | ReadonlyArray<string>> => {
  const out: Record<string, string | ReadonlyArray<string>> = {}
  for (const [key, value] of Object.entries(answer)) {
    if (typeof value === "string") {
      out[key] = value
    } else if (Array.isArray(value)) {
      out[key] = value
    } else if (typeof value === "number" || typeof value === "boolean") {
      out[key] = String(value)
    }
  }
  return out
}

export async function replyQuestion(
  ctx: OpenAgentsEngineContext,
  formId: string,
  answer: Record<string, QuestionAnswerValue>,
  sessionId?: string
): Promise<boolean> {
  const cleanFormId = formId.trim()
  if (!cleanFormId) return false
  const externalAnswer = toExternalQuestionAnswer(answer)
  for (const adapter of ctx.externalSubagentAdapters) {
    if (!adapter.replyQuestion) continue
    try {
      const handled = await adapter.replyQuestion(cleanFormId, externalAnswer, sessionId)
      if (handled) {
        return true
      }
    } catch (err) { recordNonFatalError("sessionOperations", err) }
  }
  if (!ctx.opencode) return false
  const cleanSessionId = sessionId?.trim()
  const targetSession = cleanSessionId
    ? cleanSessionId === "global"
      ? "global"
      : Session.ID.make(cleanSessionId)
    : ctx.activeSessionId
  if (!targetSession) return false
  const oc = ctx.opencode
  try {
    await ctx.runPromise(
      oc.sessions.form.reply({
        sessionID: targetSession,
        formID: Form.ID.make(cleanFormId),
        answer: answer as Form.Answer
      })
    )
    ctx.pendingApprovalSessions.delete(String(targetSession))
    return true
  } catch {
    return false
  }
}

export async function cancelQuestion(
  ctx: OpenAgentsEngineContext,
  formId: string,
  sessionId?: string,
  message?: string
): Promise<boolean> {
  const cleanFormId = formId.trim()
  if (!cleanFormId) return false
  for (const adapter of ctx.externalSubagentAdapters) {
    if (!adapter.cancelQuestion) continue
    try {
      const handled = await adapter.cancelQuestion(cleanFormId, sessionId, message)
      if (handled) {
        return true
      }
    } catch (err) { recordNonFatalError("sessionOperations", err) }
  }
  if (!ctx.opencode) return false
  const cleanSessionId = sessionId?.trim()
  const targetSession = cleanSessionId
    ? cleanSessionId === "global"
      ? "global"
      : Session.ID.make(cleanSessionId)
    : ctx.activeSessionId
  if (!targetSession) return false
  const oc = ctx.opencode
  try {
    await ctx.runPromise(
      oc.sessions.form.cancel({
        sessionID: targetSession,
        formID: Form.ID.make(cleanFormId),
        ...(message && message.trim().length > 0 ? { message: message.trim() } : {})
      })
    )
    ctx.pendingApprovalSessions.delete(String(targetSession))
    return true
  } catch {
    return false
  }
}

export function getConfigFilePath(ctx: OpenAgentsEngineContext): string {
  const file = path.join(ctx.configDir, "opencode.json")
  try {
    fs.mkdirSync(ctx.configDir, { recursive: true })
    if (!fs.existsSync(file)) {
      const ref = parseModelRef(ctx.selectedModel)
      fs.writeFileSync(
        file,
        `${JSON.stringify(
          {
            model: `${ref.providerID}/${ref.id}`,
            mcp: {}
          },
          null,
          2
        )}\n`,
        "utf8"
      )
    }
  } catch (err) { recordNonFatalError("sessionOperations", err) }
  return file
}

export async function compactSession(
  ctx: OpenAgentsEngineContext
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const oc = await ctx.start().catch((err) => { recordNonFatalError("sessionOperations", err); return null })
  if (!oc || !ctx.activeSessionId) {
    return { ok: false, error: "No active session to compact." }
  }
  const sid = ctx.activeSessionId
  ctx.manualCompactionSessions.add(sid)
  const hookDone = new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      ctx.manualCompactionWaiters.delete(sid)
      resolve()
    }, 2_500)
    ctx.manualCompactionWaiters.set(sid, () => {
      clearTimeout(timer)
      resolve()
    })
  })
  try {
    await ctx.runPromise(oc.sessions.compact({ sessionID: sid }))
    await hookDone
    await ctx.runPromise(oc.sessions.wait({ sessionID: sid }).pipe(Effect.ignore))
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    ctx.manualCompactionWaiters.delete(sid)
    ctx.manualCompactionSessions.delete(sid)
  }
}

export async function forkSession(
  ctx: OpenAgentsEngineContext
): Promise<{ readonly ok: boolean; readonly sessionId?: string; readonly error?: string }> {
  const oc = await ctx.start().catch((err) => { recordNonFatalError("sessionOperations", err); return null })
  if (!oc || !ctx.activeSessionId) {
    return { ok: false, error: "No active session to fork." }
  }
  try {
    const activeSid = ctx.activeSessionId
    const parentModel = ctx.sessionModel.get(activeSid)
    const forked = await ctx.runPromise(oc.sessions.fork({ sessionID: activeSid }))
    ctx.activeSessionId = forked.id
    ctx.managedSessions.add(forked.id)
    ctx.sessionCwd.set(forked.id, ctx.cwd)
    if (parentModel) {
      ctx.sessionModel.set(forked.id, parentModel)
    }
    if (ctx.activeConversationId) {
      ctx.convToSession.set(ctx.activeConversationId, forked.id)
      ctx.sessionToConv.set(forked.id, ctx.activeConversationId)
    }
    return { ok: true, sessionId: forked.id }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function revertLastTurn(
  ctx: OpenAgentsEngineContext,
  includeFiles = true
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const oc = await ctx.start().catch((err) => { recordNonFatalError("sessionOperations", err); return null })
  if (!oc || !ctx.activeSessionId) {
    return { ok: false, error: "No active session to revert." }
  }
  const activeSid = ctx.activeSessionId
  if (ctx.activeSessions.has(activeSid)) {
    return { ok: false, error: "Cannot revert while a turn is running." }
  }
  try {
    const contextItems = await ctx.runPromise(oc.sessions.context({ sessionID: activeSid }))
    const items = Array.isArray(contextItems) ? contextItems : []
    let lastUserId = ""
    for (let i = items.length - 1; i >= 0; i--) {
      const entry = items[i] as Record<string, unknown> | undefined
      if (entry?.["type"] === "user" && typeof entry["id"] === "string") {
        lastUserId = entry["id"]
        break
      }
    }
    if (!lastUserId) {
      return { ok: false, error: "No user turn found to revert." }
    }
    await ctx.runPromise(
      oc.sessions.revert.stage({
        sessionID: activeSid,
        messageID: SessionMessage.ID.make(lastUserId),
        files: includeFiles
      })
    )
    await ctx.runPromise(oc.sessions.revert.commit({ sessionID: activeSid }))
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function exportSessionMarkdown(
  ctx: OpenAgentsEngineContext
): Promise<{ readonly ok: boolean; readonly markdown: string; readonly error?: string }> {
  const oc = await ctx.start().catch((err) => { recordNonFatalError("sessionOperations", err); return null })
  if (!oc || !ctx.activeSessionId) {
    return { ok: false, markdown: "", error: "No active session to export." }
  }
  const activeSid = ctx.activeSessionId
  try {
    const contextItems = await ctx.runPromise(oc.sessions.context({ sessionID: activeSid }))
    const items = Array.isArray(contextItems) ? contextItems : []
    const lines: Array<string> = [
      `# OpenAgents Session Transcript`,
      ``,
      `- **Session ID:** \`${activeSid}\``,
      `- **Model:** \`${ctx.selectedModel}\``,
      `- **Workspace:** \`${ctx.cwd}\``,
      `- **Exported:** ${new Date().toISOString()}`,
      ``
    ]
    for (const raw of items) {
      if (typeof raw !== "object" || raw === null) continue
      const msg = raw as Record<string, unknown>
      const role = msg["type"] === "user" ? "User" : msg["type"] === "assistant" ? "Assistant" : ""
      if (!role) continue
      const parts = Array.isArray(msg["parts"]) ? msg["parts"] : []
      const texts: Array<string> = []
      for (const p of parts) {
        if (typeof p !== "object" || p === null) continue
        const rec = p as Record<string, unknown>
        if (typeof rec["text"] === "string" && rec["text"].trim()) {
          texts.push(rec["text"].trim())
        }
      }
      if (texts.length === 0 && typeof msg["text"] === "string" && msg["text"].trim()) {
        texts.push(msg["text"].trim())
      }
      if (texts.length > 0) {
        lines.push(`## ${role}`, ``, texts.join("\n\n"), ``)
      }
    }
    return { ok: true, markdown: lines.join("\n") }
  } catch (err) {
    return { ok: false, markdown: "", error: err instanceof Error ? err.message : String(err) }
  }
}

export async function listSavedPermissions(
  ctx: OpenAgentsEngineContext
): Promise<ReadonlyArray<{ readonly id: string; readonly action: string; readonly resource: string }>> {
  const oc = await ctx.start().catch((err) => { recordNonFatalError("sessionOperations", err); return null })
  if (!oc) return []
  try {
    const list = await ctx.runPromise(oc.permission.saved.list())
    return (Array.isArray(list) ? list : []).map((item) => {
      const rec = item as unknown as Record<string, unknown>
      return {
        id: String(rec["id"] ?? ""),
        action: String(rec["action"] ?? ""),
        resource: String(rec["resource"] ?? "")
      }
    })
  } catch {
    return []
  }
}

export async function removeSavedPermission(
  ctx: OpenAgentsEngineContext,
  id: string
): Promise<boolean> {
  const oc = await ctx.start().catch((err) => { recordNonFatalError("sessionOperations", err); return null })
  if (!oc || !id.trim()) return false
  try {
    await ctx.runPromise(
      oc.permission.saved.remove({ id: PermissionSaved.ID.make(id.trim()) })
    )
    return true
  } catch {
    return false
  }
}

export async function listMcpServers(
  ctx: OpenAgentsEngineContext
): Promise<ReadonlyArray<{ readonly name: string; readonly status: string; readonly error: string }>> {
  const oc = await ctx.start().catch((err) => { recordNonFatalError("sessionOperations", err); return null })
  if (!oc) return []
  try {
    const res = await ctx.runPromise(
      oc.mcp.list({ location: { directory: ctx.cwd } })
    )
    const data = Array.isArray(res?.data) ? res.data : []
    return data.map((entry) => {
      const rec = entry as unknown as Record<string, unknown>
      const st = rec["status"]
      const statusStr =
        typeof st === "string"
          ? st
          : typeof st === "object" && st !== null && "type" in st
            ? String((st as Record<string, unknown>)["type"] ?? "unknown")
            : "unknown"
      const errStr =
        typeof st === "object" && st !== null && "error" in st
          ? String((st as Record<string, unknown>)["error"] ?? "")
          : ""
      return {
        name: String(rec["name"] ?? ""),
        status: statusStr,
        error: errStr
      }
    })
  } catch {
    return []
  }
}

export async function toggleMcpServer(
  ctx: OpenAgentsEngineContext,
  name: string,
  connect: boolean
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const oc = await ctx.start().catch((err) => { recordNonFatalError("sessionOperations", err); return null })
  if (!oc || !name.trim()) return { ok: false, error: "MCP server name required." }
  try {
    const input = { server: name.trim(), location: { directory: ctx.cwd } }
    await ctx.runPromise(connect ? oc.mcp.connect(input) : oc.mcp.disconnect(input))
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export interface SyncManagedMcpResult {
  readonly added: ReadonlyArray<string>
  readonly removed: ReadonlyArray<string>
  readonly errors: ReadonlyArray<string>
}

export function toOpenCodeMcpServerConfig(
  decl: AcpMcpServer
): Mcp.LocalConfig | Mcp.RemoteConfig | null {
  if ("command" in decl && typeof decl.command === "string") {
    const cmd = decl.command.trim()
    if (!cmd) return null
    const envObj: Record<string, string> = {}
    if (Array.isArray(decl.env)) {
      for (const item of decl.env) {
        if (item.name.trim().length > 0) envObj[item.name.trim()] = item.value
      }
    } else if (decl.env && typeof decl.env === "object") {
      for (const [k, v] of Object.entries(decl.env)) {
        if (k.trim().length > 0 && typeof v === "string") envObj[k.trim()] = v
      }
    }
    return Mcp.LocalConfig.make({
      type: "local",
      command: [cmd, ...(decl.args ?? [])],
      ...(Object.keys(envObj).length > 0 ? { environment: envObj } : {}),
      disabled: false
    })
  }
  if (!("url" in decl) || typeof decl.url !== "string") return null
  const url = decl.url.trim()
  if (!url) return null
  const headersObj: Record<string, string> = {}
  for (const h of decl.headers ?? []) {
    if (h.name.trim().length > 0) {
      headersObj[h.name.trim()] = h.value
    }
  }
  return Mcp.RemoteConfig.make({
    type: "remote",
    url,
    ...(Object.keys(headersObj).length > 0 ? { headers: headersObj } : {}),
    oauth: false,
    disabled: false
  })
}

export async function syncManagedMcpServers(
  ctx: OpenAgentsEngineContext,
  servers: ReadonlyArray<AcpMcpServer>,
  opts?: { readonly ocOverride?: OpenCode.Interface | null | undefined }
): Promise<SyncManagedMcpResult> {
  ctx.managedMcpDeclarations = [...servers]
  const oc = opts?.ocOverride ?? ctx.opencode
  if (!oc || ctx.closed) {
    return { added: [], removed: [], errors: [] }
  }
  const desiredByName = new Map<string, AcpMcpServer>()
  for (const decl of servers) {
    const cleanName = decl.name.trim()
    if (!cleanName) continue
    desiredByName.set(cleanName, decl)
  }

  const removed: Array<string> = []
  const added: Array<string> = []
  const errors: Array<string> = []
  const location = { directory: ctx.cwd }

  for (const prevName of [...ctx.syncedManagedMcpNames]) {
    if (desiredByName.has(prevName)) continue
    try {
      await ctx.runPromise(
        oc.experimental.mcp.remove({ server: prevName, location }).pipe(
          Effect.timeoutOption(Duration.seconds(5)),
          Effect.ignore
        )
      )
      ctx.syncedManagedMcpNames.delete(prevName)
      removed.push(prevName)
    } catch (err) {
      errors.push(`remove ${prevName}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  for (const [name, decl] of desiredByName.entries()) {
    const config = toOpenCodeMcpServerConfig(decl)
    if (!config) continue
    try {
      await ctx.runPromise(
        oc.experimental.mcp.add({ server: name, location, config }).pipe(
          Effect.timeoutOption(Duration.seconds(8))
        )
      )
      ctx.syncedManagedMcpNames.add(name)
      added.push(name)
    } catch (err) {
      errors.push(`add ${name}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return { added, removed, errors }
}

/**
 * Ephemeral `/btw` side-question in an isolated session (never pollutes the active coding thread).
 */
export async function askSideQuestion(
  ctx: OpenAgentsEngineContext,
  question: string
): Promise<{ readonly ok: boolean; readonly answer: string; readonly error?: string }> {
  const clean = question.trim()
  if (!clean) return { ok: false, answer: "", error: "Question is empty." }
  const targetRef = parseModelRef(ctx.selectedModel)
  if (
    ctx.requireAuth &&
    !ctx.authHeader &&
    targetRef.providerID !== PSIONIC_PROVIDER_ID &&
    targetRef.providerID !== SUBQ_PROVIDER_ID &&
    targetRef.providerID !== FIREWORKS_PROVIDER_ID
  ) {
    return { ok: false, answer: "", error: "Log in to OpenAgents to ask side questions." }
  }
  const oc = await ctx.start().catch((err) => {
    throw err
  })
  try {
    const created = await ctx.runPromise(
      oc.sessions.create({
        location: Location.Ref.make({ directory: AbsolutePath.make(ctx.cwd) }),
        title: `BTW: ${clean.slice(0, 40)}`,
        model: targetRef
      })
    )
    ctx.sessionCwd.set(created.id, ctx.cwd)
    ctx.sessionModel.set(created.id, ctx.selectedModel)
    await ctx.runPromise(
      oc.sessions.prompt({
        sessionID: created.id,
        text: `Answer concisely as a quick side-note without modifying files unless explicitly asked:\n\n${clean}`,
        delivery: "steer"
      })
    )
    await ctx.runPromise(oc.sessions.wait({ sessionID: created.id }))
    const contextItems = await ctx.runPromise(oc.sessions.context({ sessionID: created.id }))
    const items = Array.isArray(contextItems) ? contextItems : []
    let answer = ""
    for (let i = items.length - 1; i >= 0; i--) {
      const entry = items[i] as Record<string, unknown> | undefined
      if (entry?.["type"] === "assistant") {
        const parts = Array.isArray(entry["content"])
          ? entry["content"]
          : Array.isArray(entry["parts"])
            ? entry["parts"]
            : []
        const chunks: Array<string> = []
        for (const p of parts) {
          if (
            typeof p === "object" &&
            p !== null &&
            typeof (p as Record<string, unknown>)["text"] === "string" &&
            ((p as Record<string, unknown>)["type"] === undefined ||
              (p as Record<string, unknown>)["type"] === "text")
          ) {
            chunks.push(String((p as Record<string, unknown>)["text"]))
          }
        }
        answer = chunks.join("").trim()
        if (answer) break
      }
    }
    return { ok: true, answer: answer || "(No response returned.)" }
  } catch (err) {
    return {
      ok: false,
      answer: "",
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export function persistSessionTranscriptMirrorEffect(
  ctx: OpenAgentsEngineContext,
  oc: OpenCode.Interface,
  sid: Session.ID,
  knownParentSessionId?: string
): Effect.Effect<void, never> {
  return Effect.gen(function* () {
    const items = yield* oc.sessions
      .context({ sessionID: sid })
      .pipe(Effect.catch(() => Effect.succeed([])))
    const contextList = Array.isArray(items) ? items : []
    if (contextList.length === 0) return
    const entries = parseOpenCodeContextToMirrorEntries(contextList)
    if (entries.length === 0) return

    const sidStr = String(sid)
    const parentSid = knownParentSessionId?.trim() || ""
    const convId =
      ctx.sessionToConv.get(sidStr) ||
      (parentSid ? ctx.sessionToConv.get(parentSid) : undefined) ||
      sidStr
    const wsRoot = ctx.sessionCwd.get(sidStr) ?? ctx.cwd

    const mirror = writeSanitizedTranscriptMirror({
      workspaceRoot: wsRoot,
      conversationId: convId,
      ...(parentSid ? { subagentId: sidStr } : {}),
      entries,
      projectsRoot: ctx.effectiveProjectsDir,
      ...(ctx.options.localTranscriptEncryptionKey !== undefined
        ? { localEncryptionKey: ctx.options.localTranscriptEncryptionKey }
        : {})
    })

    if (!parentSid) {
      const firstUserText = entries.find((e) => e.role === "user")?.text?.slice(0, 96) ?? ""
      const title = firstUserText || convId
      const dbPath = resolveOpenAgentsSearchDbPath(ctx.effectiveSearchDbPath)
      const searchIdx = new ConversationSearchIndex(dbPath)
      try {
        searchIdx.upsertConversation({
          id: convId,
          source: "local",
          workspaceRoot: wsRoot,
          title,
          body: mirror.bodyText,
          transcriptPath: mirror.transcriptPath,
          updatedAt: Date.now()
        })
      } finally {
        searchIdx.close()
      }
    }
  }).pipe(Effect.catch(() => Effect.void))
}

export function waitForIdleEffect(
  ctx: OpenAgentsEngineContext,
  conversationId?: string
): Effect.Effect<void, AgentTurnError> {
  return Effect.gen(function* () {
    if (!ctx.opencode) return
    const oc = ctx.opencode
    const clean = conversationId?.trim() ?? ""
    const targets: Array<Session.ID> = []
    if (clean.length > 0) {
      const sid = ctx.convToSession.get(clean)
      if (sid) targets.push(sid)
    } else if (ctx.activeSessionId) {
      targets.push(ctx.activeSessionId)
    } else {
      for (const sid of ctx.activeSessions) {
        targets.push(Session.ID.make(sid))
      }
    }
    for (const sid of targets) {
      yield* oc.sessions.wait({ sessionID: sid }).pipe(
        Effect.mapError(
          (err) =>
            new AgentTurnError({
              sessionId: String(sid),
              message: err instanceof Error ? err.message : String(err),
              cause: err
            })
        )
      )
      const pending = ctx.activeTurnDoneBySession.get(sid)?.promise
      if (pending) {
        yield* Effect.promise(() => pending).pipe(
          Effect.timeoutOption(Duration.seconds(10))
        )
      }
      yield* persistSessionTranscriptMirrorEffect(ctx, oc, sid)
    }
  })
}

export async function waitForIdle(
  ctx: OpenAgentsEngineContext,
  conversationId?: string
): Promise<void> {
  await ctx.runPromise(waitForIdleEffect(ctx, conversationId))
}

/**
 * Event-driven settle barrier across a parent session AND all spawned child subagent sessions
 * (plus subsequent `<background-result kind="subagent">` parent wakeup turns), using reactive
 * `oc.sessions.wait` with zero polling loops (#14263, #14266).
 */
export async function waitForIdleTree(
  ctx: OpenAgentsEngineContext,
  conversationId?: string
): Promise<void> {
  const oc = await ctx.start()
  for (let round = 0; round < 16; round += 1) {
    await waitForIdle(ctx, conversationId)
    const parentSid =
      (conversationId?.trim() ? ctx.convToSession.get(conversationId.trim()) : undefined) ??
      ctx.activeSessionId
    if (!parentSid) break
    const targetConvId =
      conversationId?.trim() ||
      ctx.sessionToConv.get(String(parentSid)) ||
      ctx.activeConversationId ||
      String(parentSid)
    const runningOpenCodeChildren: Array<Session.ID> = []
    const runningExternalChildren: Array<{
      readonly id: string
      readonly awaitIdle: () => Promise<void>
    }> = []
    const seenExternalIds = new Set<string>()

    for (const sub of ctx.subagents.values()) {
      if (sub.parentSessionId !== parentSid || sub.status !== "running") continue
      const extAdapter =
        ctx.externalSubagentAdapters.find((a) => sub.id.startsWith(a.idPrefix)) ?? null
      if (extAdapter) {
        seenExternalIds.add(sub.id)
        if (extAdapter.awaitIdle) {
          runningExternalChildren.push({
            id: sub.id,
            awaitIdle: () => extAdapter.awaitIdle!(sub.id)
          })
        }
      } else {
        runningOpenCodeChildren.push(Session.ID.make(sub.id))
      }
    }

    if (targetConvId.length > 0) {
      for (const adapter of ctx.externalSubagentAdapters) {
        if (!adapter.awaitIdle) continue
        try {
          const extList = await adapter.listForConversation(targetConvId)
          for (const item of extList) {
            if (item.status === "running" && !seenExternalIds.has(item.id)) {
              seenExternalIds.add(item.id)
              runningExternalChildren.push({
                id: item.id,
                awaitIdle: () => adapter.awaitIdle!(item.id)
              })
            }
          }
        } catch (err) { recordNonFatalError("sessionOperations", err) }
      }
    }

    const totalRunningChildren = runningOpenCodeChildren.length + runningExternalChildren.length
    if (totalRunningChildren === 0 && !ctx.activeSessions.has(parentSid)) {
      // Yield one microtask turn so any just-completed child's synthetic `<background-result>`
      // wakeup can enqueue on `parentSid` before we inspect `activeSessions` a final time.
      await ctx.runPromise(oc.sessions.wait({ sessionID: parentSid }))
      if (!ctx.activeSessions.has(parentSid)) {
        const newlyRunning = [...ctx.subagents.values()].some(
          (sub) => sub.parentSessionId === parentSid && sub.status === "running"
        )
        if (!newlyRunning) break
      }
    }
    for (const extChild of runningExternalChildren) {
      await extChild.awaitIdle().catch((err) => { recordNonFatalError("sessionOperations", err); })
    }
    for (const childId of runningOpenCodeChildren) {
      await ctx.runPromise(oc.sessions.wait({ sessionID: childId }).pipe(Effect.ignore))
    }
  }
}

export async function getSessionContext(
  ctx: OpenAgentsEngineContext,
  sessionId?: Session.ID
): Promise<ReadonlyArray<unknown>> {
  const oc = await ctx.start()
  const target = sessionId ?? ctx.activeSessionId
  if (!target) return []
  const res = await ctx.runPromise(oc.sessions.context({ sessionID: target }))
  return Array.isArray(res) ? res : []
}
