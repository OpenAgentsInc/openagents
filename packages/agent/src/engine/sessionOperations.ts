import fs from "node:fs"
import path from "node:path"
import { AbsolutePath, Location, OpenCode } from "@opencode/sdk/effect"
import {
  Form,
  Permission,
  PermissionSaved,
  Session,
  SessionMessage
} from "@opencode/schema"
import { Duration, Effect } from "effect"
import {
  ConversationSearchIndex,
  parseOpenCodeContextToMirrorEntries,
  resolveOpenAgentsSearchDbPath,
  writeSanitizedTranscriptMirror
} from "../conversationSearch.ts"
import { FIREWORKS_PROVIDER_ID } from "../fireworksProviderPlugin.ts"
import { PSIONIC_PROVIDER_ID } from "../psionicProviderPlugin.ts"
import { SUBQ_PROVIDER_ID } from "../subqProviderPlugin.ts"
import type { OpenAgentsEngineInternals } from "./engineInternals.ts"
import { parseModelRef } from "./openCodeLayer.ts"

export async function replyPermission(
  this: OpenAgentsEngineInternals,
  requestId: string,
  decision: "once" | "always" | "reject",
  sessionId?: string,
  message?: string
): Promise<boolean> {
  const cleanRequestId = requestId.trim()
  if (!cleanRequestId) return false
  for (const adapter of this.externalSubagentAdapters) {
    if (!adapter.replyPermission) continue
    try {
      const handled = await adapter.replyPermission(cleanRequestId, decision, sessionId, message)
      if (handled) {
        this.emit({
          kind: "permission_replied",
          id: cleanRequestId,
          sessionId: sessionId?.trim() || (this.activeSessionId ?? ""),
          reply: decision,
          ...(this.activeConversationId.length > 0
            ? { conversationId: this.activeConversationId }
            : {})
        })
        return true
      }
    } catch {
      // Continue checking other adapters / native OpenCode permission bridge.
    }
  }
  if (!this.opencode) return false
  const targetSession = sessionId?.trim()
    ? Session.ID.make(sessionId.trim())
    : this.activeSessionId
  if (!targetSession) return false
  try {
    await Effect.runPromise(
      this.opencode.permission.reply({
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

export async function replyQuestion(
  this: OpenAgentsEngineInternals,
  formId: string,
  answer: Record<string, string | ReadonlyArray<string>>,
  sessionId?: string
): Promise<boolean> {
  if (!this.opencode) return false
  const targetSession = sessionId?.trim()
    ? Session.ID.make(sessionId.trim())
    : this.activeSessionId
  if (!targetSession || !formId.trim()) return false
  try {
    await Effect.runPromise(
      this.opencode.sessions.form.reply({
        sessionID: targetSession,
        formID: Form.ID.make(formId.trim()),
        answer: answer as Form.Answer
      })
    )
    this.pendingApprovalSessions.delete(String(targetSession))
    return true
  } catch {
    return false
  }
}

export function getConfigFilePath(this: OpenAgentsEngineInternals): string {
  const file = path.join(this.configDir, "opencode.json")
  try {
    fs.mkdirSync(this.configDir, { recursive: true })
    if (!fs.existsSync(file)) {
      const ref = parseModelRef(this.selectedModel)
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
  } catch {
    // ignore create failure
  }
  return file
}

export async function compactSession(this: OpenAgentsEngineInternals): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const oc = await this.start().catch(() => null)
  if (!oc || !this.activeSessionId) {
    return { ok: false, error: "No active session to compact." }
  }
  const sid = this.activeSessionId
  this.manualCompactionSessions.add(sid)
  const hookDone = new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      this.manualCompactionWaiters.delete(sid)
      resolve()
    }, 2_500)
    this.manualCompactionWaiters.set(sid, () => {
      clearTimeout(timer)
      resolve()
    })
  })
  try {
    await Effect.runPromise(oc.sessions.compact({ sessionID: sid }))
    await hookDone
    await Effect.runPromise(oc.sessions.wait({ sessionID: sid }).pipe(Effect.ignore))
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    this.manualCompactionWaiters.delete(sid)
    this.manualCompactionSessions.delete(sid)
  }
}

export async function forkSession(this: OpenAgentsEngineInternals): Promise<{ readonly ok: boolean; readonly sessionId?: string; readonly error?: string }> {
  const oc = await this.start().catch(() => null)
  if (!oc || !this.activeSessionId) {
    return { ok: false, error: "No active session to fork." }
  }
  try {
    const parentModel = this.sessionModel.get(this.activeSessionId)
    const forked = await Effect.runPromise(oc.sessions.fork({ sessionID: this.activeSessionId }))
    this.activeSessionId = forked.id
    this.managedSessions.add(forked.id)
    this.sessionCwd.set(forked.id, this.cwd)
    if (parentModel) {
      this.sessionModel.set(forked.id, parentModel)
    }
    if (this.activeConversationId) {
      this.convToSession.set(this.activeConversationId, forked.id)
      this.sessionToConv.set(forked.id, this.activeConversationId)
    }
    return { ok: true, sessionId: forked.id }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function revertLastTurn(this: OpenAgentsEngineInternals, includeFiles = true): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const oc = await this.start().catch(() => null)
  if (!oc || !this.activeSessionId) {
    return { ok: false, error: "No active session to revert." }
  }
  if (this.activeSessions.has(this.activeSessionId)) {
    return { ok: false, error: "Cannot revert while a turn is running." }
  }
  try {
    const ctx = await Effect.runPromise(oc.sessions.context({ sessionID: this.activeSessionId }))
    const items = Array.isArray(ctx) ? ctx : []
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
    await Effect.runPromise(
      oc.sessions.revert.stage({
        sessionID: this.activeSessionId,
        messageID: SessionMessage.ID.make(lastUserId),
        files: includeFiles
      })
    )
    await Effect.runPromise(oc.sessions.revert.commit({ sessionID: this.activeSessionId }))
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function exportSessionMarkdown(this: OpenAgentsEngineInternals): Promise<{ readonly ok: boolean; readonly markdown: string; readonly error?: string }> {
  const oc = await this.start().catch(() => null)
  if (!oc || !this.activeSessionId) {
    return { ok: false, markdown: "", error: "No active session to export." }
  }
  try {
    const ctx = await Effect.runPromise(oc.sessions.context({ sessionID: this.activeSessionId }))
    const items = Array.isArray(ctx) ? ctx : []
    const lines: Array<string> = [
      `# OpenAgents Session Transcript`,
      ``,
      `- **Session ID:** \`${this.activeSessionId}\``,
      `- **Model:** \`${this.selectedModel}\``,
      `- **Workspace:** \`${this.cwd}\``,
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

export async function listSavedPermissions(this: OpenAgentsEngineInternals): Promise<
  ReadonlyArray<{ readonly id: string; readonly action: string; readonly resource: string }>
> {
  const oc = await this.start().catch(() => null)
  if (!oc) return []
  try {
    const list = await Effect.runPromise(oc.permission.saved.list())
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

export async function removeSavedPermission(this: OpenAgentsEngineInternals, id: string): Promise<boolean> {
  const oc = await this.start().catch(() => null)
  if (!oc || !id.trim()) return false
  try {
    await Effect.runPromise(
      oc.permission.saved.remove({ id: PermissionSaved.ID.make(id.trim()) })
    )
    return true
  } catch {
    return false
  }
}

export async function listMcpServers(this: OpenAgentsEngineInternals): Promise<
  ReadonlyArray<{ readonly name: string; readonly status: string; readonly error: string }>
> {
  const oc = await this.start().catch(() => null)
  if (!oc) return []
  try {
    const res = await Effect.runPromise(
      oc.mcp.list({ location: { directory: this.cwd } })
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

export async function toggleMcpServer(this: OpenAgentsEngineInternals, name: string, connect: boolean): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const oc = await this.start().catch(() => null)
  if (!oc || !name.trim()) return { ok: false, error: "MCP server name required." }
  try {
    const input = { server: name.trim(), location: { directory: this.cwd } }
    await Effect.runPromise(connect ? oc.mcp.connect(input) : oc.mcp.disconnect(input))
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Ephemeral `/btw` side-question in an isolated session (never pollutes the active coding thread).
 */
export async function askSideQuestion(
  this: OpenAgentsEngineInternals,
  question: string
): Promise<{ readonly ok: boolean; readonly answer: string; readonly error?: string }> {
  const clean = question.trim()
  if (!clean) return { ok: false, answer: "", error: "Question is empty." }
  const targetRef = parseModelRef(this.selectedModel)
  if (
    this.requireAuth &&
    !this.authHeader &&
    targetRef.providerID !== PSIONIC_PROVIDER_ID &&
    targetRef.providerID !== SUBQ_PROVIDER_ID &&
    targetRef.providerID !== FIREWORKS_PROVIDER_ID
  ) {
    return { ok: false, answer: "", error: "Sign in to OpenAgents to ask side questions." }
  }
  const oc = await this.start().catch((err) => {
    throw err
  })
  try {
    const created = await Effect.runPromise(
      oc.sessions.create({
        location: Location.Ref.make({ directory: AbsolutePath.make(this.cwd) }),
        title: `BTW: ${clean.slice(0, 40)}`,
        model: targetRef
      })
    )
    this.sessionCwd.set(created.id, this.cwd)
    this.sessionModel.set(created.id, this.selectedModel)
    await Effect.runPromise(
      oc.sessions.prompt({
        sessionID: created.id,
        text: `Answer concisely as a quick side-note without modifying files unless explicitly asked:\n\n${clean}`,
        delivery: "steer"
      })
    )
    await Effect.runPromise(oc.sessions.wait({ sessionID: created.id }))
    const ctx = await Effect.runPromise(oc.sessions.context({ sessionID: created.id }))
    const items = Array.isArray(ctx) ? ctx : []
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
  this: OpenAgentsEngineInternals,
  oc: OpenCode.Interface,
  sid: Session.ID,
  knownParentSessionId?: string
): Effect.Effect<void, never> {
  const self = this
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
      self.sessionToConv.get(sidStr) ||
      (parentSid ? self.sessionToConv.get(parentSid) : undefined) ||
      sidStr
    const wsRoot = self.sessionCwd.get(sidStr) ?? self.cwd

    const mirror = writeSanitizedTranscriptMirror({
      workspaceRoot: wsRoot,
      conversationId: convId,
      ...(parentSid ? { subagentId: sidStr } : {}),
      entries,
      projectsRoot: self.effectiveProjectsDir
    })

    if (!parentSid) {
      const firstUserText = entries.find((e) => e.role === "user")?.text?.slice(0, 96) ?? ""
      const title = firstUserText || convId
      const dbPath = resolveOpenAgentsSearchDbPath(self.effectiveSearchDbPath)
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

export function waitForIdleEffect(this: OpenAgentsEngineInternals, conversationId?: string): Effect.Effect<void, unknown> {
  const self = this
  return Effect.gen(function* () {
    if (!self.opencode) return
    const clean = conversationId?.trim() ?? ""
    const targets: Array<Session.ID> = []
    if (clean.length > 0) {
      const sid = self.convToSession.get(clean)
      if (sid) targets.push(sid)
    } else if (self.activeSessionId) {
      targets.push(self.activeSessionId)
    } else {
      for (const sid of self.activeSessions) {
        targets.push(Session.ID.make(sid))
      }
    }
    for (const sid of targets) {
      yield* self.opencode.sessions.wait({ sessionID: sid })
      const pending = self.activeTurnDoneBySession.get(sid)?.promise
      if (pending) {
        yield* Effect.promise(() => pending).pipe(
          Effect.timeoutOption(Duration.seconds(10))
        )
      }
      yield* self.persistSessionTranscriptMirrorEffect(self.opencode, sid)
    }
  })
}

export async function waitForIdle(this: OpenAgentsEngineInternals, conversationId?: string): Promise<void> {
  await Effect.runPromise(this.waitForIdleEffect(conversationId))
}

/**
 * Event-driven settle barrier across a parent session AND all spawned child subagent sessions
 * (plus subsequent `<background-result kind="subagent">` parent wakeup turns), using reactive
 * `oc.sessions.wait` with zero polling loops (#14263, #14266).
 */
export async function waitForIdleTree(this: OpenAgentsEngineInternals, conversationId?: string): Promise<void> {
  const oc = await this.start()
  for (let round = 0; round < 16; round += 1) {
    await this.waitForIdle(conversationId)
    const parentSid =
      (conversationId?.trim() ? this.convToSession.get(conversationId.trim()) : undefined) ??
      this.activeSessionId
    if (!parentSid) break
    const runningChildren: Array<Session.ID> = []
    for (const sub of this.subagents.values()) {
      if (sub.parentSessionId === parentSid && sub.status === "running") {
        runningChildren.push(Session.ID.make(sub.id))
      }
    }
    if (runningChildren.length === 0 && !this.activeSessions.has(parentSid)) {
      // Yield one microtask turn so any just-completed child's synthetic `<background-result>`
      // wakeup can enqueue on `parentSid` before we inspect `activeSessions` a final time.
      await Effect.runPromise(oc.sessions.wait({ sessionID: parentSid }))
      if (!this.activeSessions.has(parentSid)) {
        const newlyRunning = [...this.subagents.values()].some(
          (sub) => sub.parentSessionId === parentSid && sub.status === "running"
        )
        if (!newlyRunning) break
      }
    }
    for (const childId of runningChildren) {
      await Effect.runPromise(oc.sessions.wait({ sessionID: childId }).pipe(Effect.ignore))
    }
  }
}

export async function getSessionContext(this: OpenAgentsEngineInternals, sessionId?: Session.ID): Promise<ReadonlyArray<unknown>> {
  const oc = await this.start()
  const target = sessionId ?? this.activeSessionId
  if (!target) return []
  const res = await Effect.runPromise(oc.sessions.context({ sessionID: target }))
  return Array.isArray(res) ? res : []
}
