import {
  sanitizeCapabilityProvenanceList,
  type CapabilityProvenanceItem
} from "@openagentsinc/shared/plugin-vnext.ts"
import { Session } from "./pluginContract.ts"
import { CALL_DYNAMIC_TOOL_NAME } from "../dynamicTools.ts"
import { OPENAGENTS_PROVIDER_ID, SESSION_EXPIRED_ERROR_MESSAGE } from "../neonProviderPlugin.ts"
import { removeTerminalMirror } from "../sessionArtifacts.ts"
import { unwrapContainerDisplayToolName } from "../sandbox/containerToolRouter.ts"
import {
  emitBackgroundJobUpdate,
  findBackgroundJobByShellId,
  recordShellInfo,
  refreshShellJobMetadataAndTail,
  upsertBackgroundJob,
  upsertBackgroundJobFromInfo
} from "./backgroundJobTracker.ts"
import {
  extractBackgroundOutputPathFromText,
  extractEpochMs,
  extractLocationDirectory,
  extractSessionIdFromText,
  mapBackgroundJobKind,
  mapJobStatusToSubagentStatus,
  mapShellStatusToBackgroundJobStatus
} from "./engineHelpers.ts"
import type { OpenAgentsEngineContext } from "./engineInternals.ts"
import { parseModelRef, resolveProviderDisplayLabel } from "./openCodeLayer.ts"
import { extractToolContentText, formatToolCommandLabel } from "./sessionContextParsers.ts"
import { persistSessionTranscriptMirrorEffect } from "./sessionOperations.ts"
import { syncBackgroundParentWakeups } from "./subagentQueries.ts"
import {
  belongsToActiveSession,
  emitSubagentUpdateIfActive,
  handleSubagentEvent,
  upsertSubagent
} from "./subagentTracker.ts"

function extractEventCapabilityProvenance(
  raw: unknown
): ReadonlyArray<CapabilityProvenanceItem> | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  return sanitizeCapabilityProvenanceList(raw as ReadonlyArray<CapabilityProvenanceItem>)
}

export function handleOpenCodeEvent(
  ctx: OpenAgentsEngineContext,
  event: { readonly type: string; readonly data: unknown }
): void {
  const data =
    typeof event.data === "object" && event.data !== null
      ? (event.data as Record<string, unknown>)
      : null
  if (!data) return

  // 1. Track background jobs (subagents + background shells/media/codemode) globally before parent-session filtering.
  if (event.type === "experimental.job.updated") {
    const info =
      typeof data["info"] === "object" && data["info"] !== null
        ? (data["info"] as Record<string, unknown>)
        : null
    if (info && info["kind"] === "subagent") {
      const parentSessionId = typeof info["sessionID"] === "string" ? info["sessionID"] : ""
      const childSessionId =
        typeof info["childSessionID"] === "string" && info["childSessionID"].length > 0
          ? info["childSessionID"]
          : typeof info["id"] === "string"
            ? info["id"]
            : ""
      const knownParent =
        parentSessionId.length > 0 &&
        (ctx.managedSessions.has(parentSessionId) || belongsToActiveSession(ctx, parentSessionId))
      if (childSessionId.length > 0 && knownParent) {
        const timeRec =
          typeof info["time"] === "object" && info["time"] !== null
            ? (info["time"] as Record<string, unknown>)
            : null
        const startedAtMs = extractEpochMs(timeRec?.["started"]) ?? Date.now()
        const endedAtMs = extractEpochMs(timeRec?.["completed"])
        const status = mapJobStatusToSubagentStatus(info["status"])
        const description =
          typeof info["description"] === "string" && info["description"].trim().length > 0
            ? info["description"].trim()
            : typeof info["title"] === "string"
              ? info["title"].trim()
              : ""
        const agent = typeof info["agent"] === "string" ? info["agent"].trim() : ""
        const sub = upsertSubagent(ctx, childSessionId, {
          parentSessionId,
          ...(agent.length > 0 ? { agent } : {}),
          ...(description.length > 0 ? { title: description, description } : {}),
          status,
          startedAtMs,
          endedAtMs,
          ...(status !== "running" ? { currentAction: "", waitingPermission: false } : {})
        })
        emitSubagentUpdateIfActive(ctx, sub)
      }
    } else if (info) {
      const jobKind = mapBackgroundJobKind(info["kind"])
      if (jobKind !== null) {
        const job = upsertBackgroundJobFromInfo(ctx, info, jobKind)
        if (job !== null) {
          emitBackgroundJobUpdate(ctx, job)
          if (job.kind === "shell" && job.shellId.length > 0) {
            void refreshShellJobMetadataAndTail(ctx, job.id).catch(() => undefined)
          }
        }
      }
    }
    return
  }

  // 1b. Track OpenCode shell lifecycle events so background shell jobs get live PID, cwd, log path, and exit codes.
  if (event.type === "shell.created") {
    const info =
      typeof data["info"] === "object" && data["info"] !== null
        ? (data["info"] as Record<string, unknown>)
        : null
    if (info) {
      recordShellInfo(ctx, info)
    }
    return
  }
  if (event.type === "shell.exited") {
    const shellId = typeof data["id"] === "string" ? data["id"].trim() : ""
    if (shellId.length > 0) {
      const exitCode =
        typeof data["exit"] === "number" && Number.isFinite(data["exit"]) ? data["exit"] : null
      const rawStatus = typeof data["status"] === "string" ? data["status"] : "exited"
      const now = Date.now()
      const meta = ctx.shellInfoById.get(shellId)
      if (meta) {
        meta.status = rawStatus
        meta.exitCode = exitCode
        meta.endedAtMs = now
      }
      const matched = findBackgroundJobByShellId(ctx, shellId)
      if (matched) {
        matched.exitCode = exitCode
        if (matched.status === "running") {
          matched.status = mapShellStatusToBackgroundJobStatus(rawStatus, exitCode)
        }
        if (matched.endedAtMs === null) matched.endedAtMs = now
        emitBackgroundJobUpdate(ctx, matched)
        void refreshShellJobMetadataAndTail(ctx, matched.id).catch(() => undefined)
      }
    }
    return
  }
  if (event.type === "shell.deleted") {
    const shellId = typeof data["id"] === "string" ? data["id"].trim() : ""
    if (shellId.length > 0) {
      const matched = findBackgroundJobByShellId(ctx, shellId)
      const sid = matched?.sessionId || (ctx.activeSessionId ?? "")
      if (sid.length > 0) {
        removeTerminalMirror(sid, shellId, ctx.options.sessionsDir)
      }
      ctx.shellInfoById.delete(shellId)
    }
    return
  }

  if (event.type === "form.created") {
    const formRec =
      typeof data["form"] === "object" && data["form"] !== null
        ? (data["form"] as Record<string, unknown>)
        : null
    if (formRec) {
      const formId = typeof formRec["id"] === "string" ? formRec["id"].trim() : ""
      const formSid = typeof formRec["sessionID"] === "string" ? formRec["sessionID"].trim() : ""
      const title = typeof formRec["title"] === "string" ? formRec["title"] : "Questions"
      const fields = Array.isArray(formRec["fields"])
        ? formRec["fields"].filter(
            (f): f is Record<string, unknown> => typeof f === "object" && f !== null
          )
        : []
      const matchesSession =
        formSid === "global" || ctx.managedSessions.has(formSid) || formSid === ctx.activeSessionId
      if (formId.length > 0 && matchesSession) {
        const convIdForForm =
          formSid === "global"
            ? ctx.activeConversationId || null
            : ctx.resolveConversationForSession(formSid)
        ctx.emit({
          kind: "question_asked",
          id: formId,
          sessionId: formSid,
          title,
          fields,
          ...(convIdForForm ? { conversationId: convIdForForm } : {})
        })
      }
    }
    return
  }

  if (event.type === "form.replied" || event.type === "form.cancelled") {
    const formId = typeof data["id"] === "string" ? data["id"].trim() : ""
    const formSid = typeof data["sessionID"] === "string" ? data["sessionID"].trim() : ""
    const matchesSession =
      formSid === "global" || ctx.managedSessions.has(formSid) || formSid === ctx.activeSessionId
    if (formId.length > 0 && matchesSession) {
      const convIdForForm =
        formSid === "global"
          ? ctx.activeConversationId || null
          : ctx.resolveConversationForSession(formSid)
      ctx.emit({
        kind: "question_resolved",
        id: formId,
        sessionId: formSid,
        status: event.type === "form.replied" ? "replied" : "cancelled",
        ...(convIdForForm ? { conversationId: convIdForForm } : {})
      })
    }
    return
  }

  const sessionID = typeof data["sessionID"] === "string" ? data["sessionID"] : ""

  // 2. Register child sessions as soon as OpenCode creates them.
  if (event.type === "session.created") {
    const parentID = typeof data["parentID"] === "string" ? data["parentID"] : ""
    const knownParent =
      parentID.length > 0 &&
      (ctx.managedSessions.has(parentID) || belongsToActiveSession(ctx, parentID))
    if (sessionID.length > 0 && knownParent) {
      const title = typeof data["title"] === "string" ? data["title"].trim() : ""
      const agent = typeof data["agent"] === "string" ? data["agent"].trim() : ""
      const directory = extractLocationDirectory(data)
      // Match any pending parent `subagent` tool call so the child immediately gets its full prompt.
      let matchedPrompt = ""
      const parentTools = ctx.getTrackedTools(parentID)
      for (const tracked of parentTools.values()) {
        if (
          tracked.name === "subagent" &&
          tracked.subagentInput &&
          !tracked.subagentChildId &&
          (tracked.subagentInput.description === title ||
            tracked.subagentInput.sessionId === sessionID)
        ) {
          tracked.subagentChildId = sessionID
          matchedPrompt = tracked.subagentInput.prompt
          break
        }
      }
      const sub = upsertSubagent(ctx, sessionID, {
        parentSessionId: parentID,
        ...(agent.length > 0 ? { agent } : {}),
        ...(title.length > 0 ? { title, description: title } : {}),
        ...(matchedPrompt.length > 0 ? { prompt: matchedPrompt } : {}),
        ...(directory.length > 0 ? { directory } : {}),
        status: "running",
        startedAtMs: Date.now()
      })
      emitSubagentUpdateIfActive(ctx, sub)
    }
    return
  }

  // 3. Route child subagent events to the child tracker before parent-session filtering.
  if (sessionID.length > 0) {
    const childSub = ctx.subagents.get(sessionID)
    if (childSub) {
      handleSubagentEvent(ctx, childSub, event.type, data)
      return
    }
  }

  // 4. Filter unrelated sessions, but still capture terminal wakeups for known background parent sessions.
  if (
    sessionID.length > 0 &&
    !ctx.managedSessions.has(sessionID) &&
    sessionID !== ctx.activeSessionId
  ) {
    if (
      event.type === "session.execution.succeeded" ||
      event.type === "session.execution.failed" ||
      event.type === "session.execution.interrupted"
    ) {
      const bgConvId = ctx.sessionToConv.get(sessionID) ?? ""
      void syncBackgroundParentWakeups(ctx, sessionID, bgConvId, true).catch(() => undefined)
    }
    return
  }

  const convId = ctx.resolveConversationForSession(sessionID)
  const convField = convId.length > 0 ? { conversationId: convId } : {}
  const trackedTools = ctx.getTrackedTools(sessionID)

  const ensureActiveTurnStarted = () => {
    const targetSid = sessionID || (ctx.activeSessionId ?? "")
    if (targetSid.length > 0 && !ctx.activeSessions.has(targetSid)) {
      ctx.beginActiveTurn(targetSid, true)
      ctx.emit({
        kind: "turn_started",
        sessionId: targetSid,
        autonomous: true,
        ...convField
      })
    }
  }

  switch (event.type) {
    case "session.execution.started": {
      ensureActiveTurnStarted()
      break
    }

    case "session.reasoning.delta": {
      const delta = typeof data["delta"] === "string" ? data["delta"] : ""
      if (delta.length > 0) {
        ensureActiveTurnStarted()
        ctx.recordTurnDeltaTiming(sessionID)
        ctx.emit({ kind: "thought", text: delta, ...convField })
      }
      break
    }

    case "session.text.delta": {
      const delta = typeof data["delta"] === "string" ? data["delta"] : ""
      if (delta.length > 0) {
        ensureActiveTurnStarted()
        if (delta.trim().length > 0) {
          ctx.acknowledgedSessions.delete(sessionID)
        }
        ctx.recordTurnDeltaTiming(sessionID)
        ctx.emit({ kind: "reply", text: delta, ...convField })
      }
      break
    }

    case "session.tool.input.started": {
      const id = typeof data["id"] === "string" ? data["id"] : ""
      const rawName = typeof data["name"] === "string" ? data["name"] : "tool"
      const name = unwrapContainerDisplayToolName(rawName)
      if (id.length > 0) {
        trackedTools.set(id, {
          id,
          name,
          ticket: ctx.nextTicket++,
          startedAtMs: Date.now(),
          command: name,
          filePath: ""
        })
      }
      break
    }

    case "session.tool.called": {
      const id = typeof data["id"] === "string" ? data["id"] : ""
      const rawInput =
        typeof data["input"] === "object" && data["input"] !== null
          ? (data["input"] as Record<string, unknown>)
          : {}
      const calledRawName =
        typeof data["name"] === "string" && data["name"].length > 0
          ? unwrapContainerDisplayToolName(data["name"])
          : ""
      let tracked = trackedTools.get(id) ?? {
        id,
        name: calledRawName || "tool",
        ticket: ctx.nextTicket++,
        startedAtMs: Date.now(),
        command: calledRawName || "tool",
        filePath: ""
      }
      if (calledRawName.length > 0 && tracked.name !== calledRawName) {
        tracked = { ...tracked, name: calledRawName }
      }
      let input = rawInput
      if (tracked.name === CALL_DYNAMIC_TOOL_NAME) {
        const dynToolName =
          typeof rawInput["toolName"] === "string" ? rawInput["toolName"].trim() : ""
        const dynNs = typeof rawInput["namespace"] === "string" ? rawInput["namespace"].trim() : ""
        const dynArgs =
          typeof rawInput["arguments"] === "object" && rawInput["arguments"] !== null
            ? (rawInput["arguments"] as Record<string, unknown>)
            : rawInput
        if (dynToolName === "subagent" || dynToolName === "generate_image") {
          tracked = { ...tracked, name: dynToolName }
          input = dynArgs
        } else if (dynToolName.length > 0) {
          const innerFormatted = formatToolCommandLabel(dynToolName, dynArgs)
          tracked.command = dynNs ? `${dynNs}.${innerFormatted.command}` : innerFormatted.command
          tracked.filePath = innerFormatted.filePath
        }
      }
      if (tracked.name !== CALL_DYNAMIC_TOOL_NAME) {
        const formatted = formatToolCommandLabel(tracked.name, input)
        tracked.command = formatted.command
        tracked.filePath = formatted.filePath
      }
      if (tracked.name === "subagent") {
        const agent = typeof input["agent"] === "string" ? input["agent"].trim() : "general"
        const description =
          typeof input["description"] === "string" && input["description"].trim().length > 0
            ? input["description"].trim()
            : "Subagent"
        const prompt = typeof input["prompt"] === "string" ? input["prompt"] : ""
        const existingChildId =
          typeof input["sessionID"] === "string" ? input["sessionID"].trim() : ""
        const parentSid = sessionID || (ctx.activeSessionId ?? "")
        tracked.subagentInput = { agent, description, prompt, sessionId: existingChildId }
        if (existingChildId.length > 0) tracked.subagentChildId = existingChildId
        if (id.length > 0) trackedTools.set(id, tracked)
        const subId = existingChildId || `pending:${id || tracked.ticket}`
        if (existingChildId.length > 0) {
          const existingSub = upsertSubagent(ctx, existingChildId, {
            parentSessionId: parentSid,
            agent,
            description,
            title: description,
            ...(prompt.length > 0 ? { prompt } : {}),
            status: "running"
          })
          emitSubagentUpdateIfActive(ctx, existingSub)
        }
        ctx.emit({
          kind: "subagent_spawned",
          ticket: tracked.ticket,
          id: subId,
          parentSessionId: parentSid,
          agent,
          description,
          prompt,
          directory: ctx.sessionCwd.get(parentSid) ?? ctx.cwd,
          status: "running",
          ...convField
        })
        break
      }
      if (id.length > 0) trackedTools.set(id, tracked)
      if (tracked.name === "generate_image") {
        const jobId = `img_${id || tracked.ticket}`
        const prompt = typeof input["prompt"] === "string" ? input["prompt"].trim() : ""
        const model = typeof input["model"] === "string" ? input["model"].trim() : ""
        const outPath =
          (typeof input["output_path"] === "string" && input["output_path"].trim()) ||
          tracked.filePath ||
          ""
        const bgJob = upsertBackgroundJob(ctx, jobId, {
          sessionId: sessionID || (ctx.activeSessionId ?? ""),
          conversationId: convId || ctx.activeConversationId,
          kind: "image",
          status: "running",
          title: prompt.length > 0 ? prompt.slice(0, 80) : "Image generation",
          cwd: ctx.sessionCwd.get(sessionID) ?? ctx.cwd,
          ...(outPath.length > 0 ? { path: outPath } : {}),
          ...(model.length > 0 ? { model } : {}),
          startedAtMs: tracked.startedAtMs,
          endedAtMs: null
        })
        emitBackgroundJobUpdate(ctx, bgJob)
      }
      if (
        tracked.name !== "read" &&
        !(tracked.name === "ack_notification" && ctx.autonomousSessions.has(sessionID))
      ) {
        ctx.emit({ kind: "ask", command: tracked.command, ticket: tracked.ticket, ...convField })
      }
      break
    }

    case "session.tool.progress": {
      const id = typeof data["id"] === "string" ? data["id"] : ""
      const tracked = trackedTools.get(id)
      if (tracked && tracked.name === "subagent") {
        const prog =
          typeof data["progress"] === "object" && data["progress"] !== null
            ? (data["progress"] as Record<string, unknown>)
            : typeof data["metadata"] === "object" && data["metadata"] !== null
              ? (data["metadata"] as Record<string, unknown>)
              : data
        const childId = typeof prog["sessionID"] === "string" ? prog["sessionID"].trim() : ""
        if (childId.length > 0) {
          const parentSid = sessionID || (ctx.activeSessionId ?? "")
          tracked.subagentChildId = childId
          const sub = upsertSubagent(ctx, childId, {
            parentSessionId: parentSid,
            agent: tracked.subagentInput?.agent || "general",
            description: tracked.subagentInput?.description || "Subagent",
            title: tracked.subagentInput?.description || "Subagent",
            prompt: tracked.subagentInput?.prompt || "",
            status: "running"
          })
          ctx.emit({
            kind: "subagent_spawned",
            ticket: tracked.ticket,
            id: childId,
            parentSessionId: sub.parentSessionId,
            agent: sub.agent,
            description: sub.description,
            prompt: sub.prompt,
            directory: sub.directory,
            status: sub.status,
            ...convField
          })
          emitSubagentUpdateIfActive(ctx, sub)
        }
      }
      break
    }

    case "session.tool.success": {
      const id = typeof data["id"] === "string" ? data["id"] : ""
      const tracked = trackedTools.get(id)
      trackedTools.delete(id)
      const name = tracked?.name ?? "tool"
      const output = extractToolContentText(data["content"])
      const now = Date.now()
      ctx.recentTools.unshift({
        name,
        command: tracked?.command || tracked?.filePath || name,
        ok: true,
        atMs: now
      })
      if (ctx.recentTools.length > 24) ctx.recentTools.length = 24
      if (name === "ack_notification" && output.trim() === "Acknowledged.") {
        ctx.acknowledgedSessions.add(sessionID)
        break
      }
      if (name === "read") {
        ctx.emit({ kind: "view", path: tracked?.filePath || "file", found: true, ...convField })
      } else if (name === "subagent") {
        const meta =
          typeof data["metadata"] === "object" && data["metadata"] !== null
            ? (data["metadata"] as Record<string, unknown>)
            : null
        const childId =
          (typeof meta?.["sessionID"] === "string" ? meta["sessionID"].trim() : "") ||
          tracked?.subagentChildId ||
          extractSessionIdFromText(output)
        const agent = tracked?.subagentInput?.agent || "general"
        const description = tracked?.subagentInput?.description || "Subagent"
        const prompt = tracked?.subagentInput?.prompt || ""
        const parentSid = sessionID || (ctx.activeSessionId ?? "")
        if (childId.length > 0) {
          const sub = upsertSubagent(ctx, childId, {
            parentSessionId: parentSid,
            agent,
            description,
            title: description,
            prompt,
            status: "running"
          })
          ctx.emit({
            kind: "subagent_spawned",
            ticket: tracked?.ticket ?? ctx.nextTicket++,
            id: childId,
            parentSessionId: sub.parentSessionId,
            agent: sub.agent,
            description: sub.description,
            prompt: sub.prompt,
            directory: sub.directory,
            status: sub.status,
            output,
            ...convField
          })
          emitSubagentUpdateIfActive(ctx, sub)
        } else {
          ctx.emit({
            kind: "command",
            command: tracked?.command || name,
            exit: 0,
            timed_out: false,
            output,
            ...convField
          })
        }
      } else {
        const meta =
          typeof data["metadata"] === "object" && data["metadata"] !== null
            ? (data["metadata"] as Record<string, unknown>)
            : null
        const exitCode = typeof meta?.["exit"] === "number" ? meta["exit"] : 0
        const timedOut = meta?.["timeout"] === true
        if (
          (name === "shell" || name === "bash") &&
          meta?.["status"] === "running" &&
          typeof meta?.["shellID"] === "string" &&
          meta["shellID"].trim().length > 0
        ) {
          const shellId = meta["shellID"].trim()
          const pid =
            typeof meta["pid"] === "number" && Number.isFinite(meta["pid"]) ? meta["pid"] : null
          const outputPath = extractBackgroundOutputPathFromText(output)
          const bgJob = upsertBackgroundJob(ctx, shellId, {
            sessionId: sessionID || (ctx.activeSessionId ?? ""),
            conversationId: convId || ctx.activeConversationId,
            kind: "shell",
            status: "running",
            title: tracked?.command || "Background shell",
            command: tracked?.command || "",
            shellId,
            cwd: ctx.sessionCwd.get(sessionID) ?? ctx.cwd,
            ...(outputPath.length > 0 ? { outputPath } : {}),
            ...(pid !== null ? { pid } : {}),
            startedAtMs: tracked?.startedAtMs ?? now,
            endedAtMs: null
          })
          emitBackgroundJobUpdate(ctx, bgJob)
          void refreshShellJobMetadataAndTail(ctx, bgJob.id).catch(() => undefined)
        } else if (name === "generate_image") {
          const jobId = `img_${id || tracked?.ticket || 0}`
          const metaPath =
            (typeof meta?.["path"] === "string" && meta["path"].trim()) ||
            (typeof meta?.["outputPath"] === "string" && meta["outputPath"].trim()) ||
            ""
          const parsedLinePath = (() => {
            const m = /^- ([^\s(]+)\s+\(image\//m.exec(output)
            return m ? m[1]!.trim() : ""
          })()
          const parsedModel = (() => {
            const m = /^Generated \d+ images? with (\S+)/m.exec(output)
            return m ? m[1]!.trim() : ""
          })()
          const resolvedPath = metaPath || parsedLinePath || tracked?.filePath || ""
          const resolvedModel =
            (typeof meta?.["model"] === "string" && meta["model"].trim()) || parsedModel
          const firstLine = output.split("\n")[0]?.trim() ?? ""
          const bgJob = upsertBackgroundJob(ctx, jobId, {
            sessionId: sessionID || (ctx.activeSessionId ?? ""),
            conversationId: convId || ctx.activeConversationId,
            kind: "image",
            status: "completed",
            cwd: ctx.sessionCwd.get(sessionID) ?? ctx.cwd,
            ...(resolvedPath.length > 0 ? { path: resolvedPath } : {}),
            ...(resolvedModel.length > 0 ? { model: resolvedModel } : {}),
            output,
            outputPreview: firstLine.slice(0, 160),
            outputBytes: Buffer.byteLength(output, "utf8"),
            startedAtMs: tracked?.startedAtMs ?? now,
            endedAtMs: now
          })
          emitBackgroundJobUpdate(ctx, bgJob)
        }
        ctx.emit({
          kind: "command",
          command: tracked?.command || name,
          exit: exitCode,
          timed_out: timedOut,
          output,
          ...convField
        })
      }
      break
    }

    case "session.tool.failed": {
      const id = typeof data["id"] === "string" ? data["id"] : ""
      const tracked = trackedTools.get(id)
      trackedTools.delete(id)
      const name = tracked?.name ?? "tool"
      const errObj =
        typeof data["error"] === "object" && data["error"] !== null
          ? (data["error"] as Record<string, unknown>)
          : null
      const errMsg = typeof errObj?.["message"] === "string" ? errObj["message"] : "Tool failed."
      const contentOut = extractToolContentText(data["content"])
      const now = Date.now()
      ctx.recentTools.unshift({
        name,
        command: tracked?.command || tracked?.filePath || name,
        ok: false,
        atMs: now
      })
      if (ctx.recentTools.length > 24) ctx.recentTools.length = 24
      if (name === "read") {
        ctx.emit({ kind: "view", path: tracked?.filePath || "file", found: false, ...convField })
      } else if (name === "subagent") {
        const parentSid = sessionID || (ctx.activeSessionId ?? "")
        const childId = tracked?.subagentChildId || `pending:${id || tracked?.ticket || 0}`
        ctx.emit({
          kind: "subagent_spawned",
          ticket: tracked?.ticket ?? ctx.nextTicket++,
          id: childId,
          parentSessionId: parentSid,
          agent: tracked?.subagentInput?.agent || "general",
          description: tracked?.subagentInput?.description || "Subagent",
          prompt: tracked?.subagentInput?.prompt || "",
          directory: ctx.sessionCwd.get(parentSid) ?? ctx.cwd,
          status: "failed",
          output: contentOut || errMsg,
          ...convField
        })
      } else {
        if (name === "generate_image") {
          const jobId = `img_${id || tracked?.ticket || 0}`
          const failText = contentOut || errMsg
          const bgJob = upsertBackgroundJob(ctx, jobId, {
            sessionId: sessionID || (ctx.activeSessionId ?? ""),
            conversationId: convId || ctx.activeConversationId,
            kind: "image",
            status: "failed",
            cwd: ctx.sessionCwd.get(sessionID) ?? ctx.cwd,
            ...(tracked?.filePath ? { path: tracked.filePath } : {}),
            output: failText,
            outputPreview: failText.slice(0, 160),
            outputBytes: Buffer.byteLength(failText, "utf8"),
            startedAtMs: tracked?.startedAtMs ?? now,
            endedAtMs: now
          })
          emitBackgroundJobUpdate(ctx, bgJob)
        }
        ctx.emit({
          kind: "command",
          command: tracked?.command || name,
          exit: 1,
          timed_out: false,
          output: contentOut || errMsg,
          ...convField
        })
      }
      break
    }

    case "permission.asked": {
      const id = typeof data["id"] === "string" ? data["id"] : ""
      const action = typeof data["action"] === "string" ? data["action"] : "tool"
      const resources = Array.isArray(data["resources"])
        ? data["resources"].filter((r): r is string => typeof r === "string")
        : []
      const message = typeof data["message"] === "string" ? data["message"] : ""
      if (id.length > 0) {
        ctx.emit({
          kind: "permission_asked",
          id,
          sessionId: sessionID || (ctx.activeSessionId ?? ""),
          action,
          resources,
          message,
          ...convField
        })
      }
      break
    }

    case "permission.replied": {
      const requestID = typeof data["requestID"] === "string" ? data["requestID"] : ""
      const rawReply = data["reply"]
      const reply = rawReply === "always" || rawReply === "reject" ? rawReply : "once"
      if (requestID.length > 0) {
        ctx.emit({
          kind: "permission_replied",
          id: requestID,
          sessionId: sessionID || (ctx.activeSessionId ?? ""),
          reply,
          ...convField
        })
      }
      break
    }

    case "session.usage.updated":
    case "session.usage.recorded": {
      const tokens =
        typeof data["tokens"] === "object" && data["tokens"] !== null
          ? (data["tokens"] as Record<string, unknown>)
          : null
      const cache =
        tokens && typeof tokens["cache"] === "object" && tokens["cache"] !== null
          ? (tokens["cache"] as Record<string, unknown>)
          : null
      const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0)
      const input = num(tokens?.["input"])
      const output = num(tokens?.["output"])
      const reasoning = num(tokens?.["reasoning"])
      const cacheRead = num(cache?.["read"])
      const cacheWrite = num(cache?.["write"])
      const cost = num(data["cost"])
      const usageModel =
        (sessionID ? ctx.sessionModel.get(sessionID) : undefined) ?? ctx.selectedModel
      const nextSessionId = sessionID || (ctx.activeSessionId ?? "")
      const sameSession =
        ctx.usage.sessionId === "" || nextSessionId === "" || ctx.usage.sessionId === nextSessionId
      const baseInput = sameSession ? ctx.usage.inputTokens : 0
      const baseOutput = sameSession ? ctx.usage.outputTokens : 0
      const baseReasoning = sameSession ? ctx.usage.reasoningTokens : 0
      const baseCacheRead = sameSession ? ctx.usage.cacheReadTokens : 0
      const baseCacheWrite = sameSession ? ctx.usage.cacheWriteTokens : 0
      const baseCost = sameSession ? ctx.usage.costUsd : 0
      if (event.type === "session.usage.recorded") {
        if (reasoning > 0 && nextSessionId) {
          ctx.latestStepReasoningTokensBySession.set(nextSessionId, reasoning)
        }
        const turnAcc = ctx.turnPerfBySession.get(nextSessionId)
        if (turnAcc) {
          turnAcc.usageOutputTokens += output
          turnAcc.usageReasoningTokens += reasoning
          if (input > 0) turnAcc.usagePromptTokens = input
          if (cacheRead > 0) turnAcc.usageCachedTokens = cacheRead
        }
        ctx.usage = {
          sessionId: nextSessionId,
          model: usageModel,
          inputTokens: baseInput + input,
          outputTokens: baseOutput + output,
          reasoningTokens: baseReasoning + reasoning,
          cacheReadTokens: baseCacheRead + cacheRead,
          cacheWriteTokens: baseCacheWrite + cacheWrite,
          costUsd: baseCost + cost
        }
      } else {
        ctx.usage = {
          sessionId: nextSessionId,
          model: usageModel,
          inputTokens: Math.max(baseInput, input),
          outputTokens: Math.max(baseOutput, output),
          reasoningTokens: Math.max(baseReasoning, reasoning),
          cacheReadTokens: Math.max(baseCacheRead, cacheRead),
          cacheWriteTokens: Math.max(baseCacheWrite, cacheWrite),
          costUsd: Math.max(baseCost, cost)
        }
      }
      ctx.emit({ kind: "usage", ...ctx.usage, ...convField })
      break
    }

    case "session.execution.succeeded": {
      ctx.authLostSessions.delete(sessionID)
      const wasQuietAck = ctx.acknowledgedSessions.has(sessionID)
      const stats = ctx.finalizeTurnStats(sessionID)
      ctx.markTurnInactive(sessionID)
      if (!wasQuietAck && ctx.opencode && sessionID) {
        ctx.runFork(
          persistSessionTranscriptMirrorEffect(ctx, ctx.opencode, Session.ID.make(sessionID))
        )
      }
      const capabilityProvenance = wasQuietAck
        ? undefined
        : extractEventCapabilityProvenance(data["capabilityProvenance"])
      const endedEvent = {
        kind: "ended" as const,
        ending: wasQuietAck ? ("acknowledged" as const) : ("finished" as const),
        text: "",
        ...(stats !== undefined ? { stats } : {}),
        ...(capabilityProvenance !== undefined ? { capabilityProvenance } : {}),
        ...convField
      }
      if (ctx.suppressEndedSessions.delete(sessionID)) {
        ctx.heldEndedBySession.set(sessionID, endedEvent)
      } else {
        ctx.emit(endedEvent)
      }
      ctx.resolveTurnDone(sessionID)
      break
    }

    case "session.execution.interrupted": {
      if (ctx.preemptedSteerSessions.delete(sessionID)) {
        break
      }
      const wasAuthLost = ctx.authLostSessions.delete(sessionID)
      const stats = ctx.finalizeTurnStats(sessionID)
      ctx.markTurnInactive(sessionID)
      const endedEvent = {
        kind: "ended" as const,
        ending: wasAuthLost ? ("auth_required" as const) : ("interrupted" as const),
        text: wasAuthLost ? SESSION_EXPIRED_ERROR_MESSAGE : "",
        ...(stats !== undefined ? { stats } : {}),
        ...convField
      }
      if (ctx.suppressEndedSessions.delete(sessionID)) {
        ctx.heldEndedBySession.set(sessionID, endedEvent)
      } else {
        ctx.emit(endedEvent)
      }
      ctx.resolveTurnDone(sessionID)
      break
    }

    case "session.execution.failed": {
      const errObj =
        typeof data["error"] === "object" && data["error"] !== null
          ? (data["error"] as Record<string, unknown>)
          : null
      const rawErrMsg = typeof errObj?.["message"] === "string" ? errObj["message"] : ""
      if (
        rawErrMsg.includes("steer_preempted_idle_sample") ||
        ctx.preemptedSteerSessions.delete(sessionID)
      ) {
        break
      }
      const activeRef = parseModelRef(
        (sessionID ? ctx.sessionModel.get(sessionID) : undefined) ??
          (ctx.lastRequestedModel || ctx.selectedModel)
      )
      const wasAuthLost = ctx.authLostSessions.delete(sessionID)
      const errStatus =
        typeof errObj?.["status"] === "number"
          ? errObj["status"]
          : typeof errObj?.["statusCode"] === "number"
            ? errObj["statusCode"]
            : null
      const isCloudAuthFailure =
        wasAuthLost || (activeRef.providerID === OPENAGENTS_PROVIDER_ID && errStatus === 401)
      if (isCloudAuthFailure && !wasAuthLost) {
        ctx.emit({
          kind: "auth_lost",
          status: 401,
          reason: "session_failed_401",
          ...(sessionID ? { sessionId: sessionID } : {}),
          ...convField
        })
      }
      const providerLabel = resolveProviderDisplayLabel(activeRef)
      const message = isCloudAuthFailure
        ? SESSION_EXPIRED_ERROR_MESSAGE
        : typeof errObj?.["message"] === "string" && errObj["message"].trim().length > 0
          ? errObj["message"].trim()
          : `${providerLabel} request failed.`
      const stats = ctx.finalizeTurnStats(sessionID)
      ctx.markTurnInactive(sessionID)
      const endedEvent = {
        kind: "ended" as const,
        ending: isCloudAuthFailure ? ("auth_required" as const) : ("error" as const),
        text: message,
        ...(stats !== undefined ? { stats } : {}),
        ...convField
      }
      if (ctx.suppressEndedSessions.delete(sessionID)) {
        ctx.heldEndedBySession.set(sessionID, endedEvent)
      } else {
        ctx.emit(endedEvent)
      }
      ctx.resolveTurnDone(sessionID)
      break
    }

    default:
      break
  }
}
