import { Session } from "@opencode/schema"
import { Effect } from "effect"
import { CALL_DYNAMIC_TOOL_NAME } from "../dynamicTools.ts"
import { removeTerminalMirror } from "../sessionArtifacts.ts"
import { isOpaqueSubqReasoningToken } from "../subqProviderPlugin.ts"
import {
  extractBackgroundOutputPathFromText,
  extractEpochMs,
  extractLocationDirectory,
  extractSessionIdFromText,
  mapBackgroundJobKind,
  mapJobStatusToSubagentStatus,
  mapShellStatusToBackgroundJobStatus
} from "./engineHelpers.ts"
import type { OpenAgentsEngineInternals } from "./engineInternals.ts"
import { parseModelRef, resolveProviderDisplayLabel } from "./openCodeLayer.ts"
import {
  extractToolContentText,
  formatToolCommandLabel
} from "./sessionContextParsers.ts"

export function handleOpenCodeEvent(this: OpenAgentsEngineInternals, event: { readonly type: string; readonly data: unknown }): void {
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
        (this.managedSessions.has(parentSessionId) || this.belongsToActiveSession(parentSessionId))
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
        const sub = this.upsertSubagent(childSessionId, {
          parentSessionId,
          ...(agent.length > 0 ? { agent } : {}),
          ...(description.length > 0 ? { title: description, description } : {}),
          status,
          startedAtMs,
          endedAtMs,
          ...(status !== "running" ? { currentAction: "", waitingPermission: false } : {})
        })
        this.emitSubagentUpdateIfActive(sub)
      }
    } else if (info) {
      const jobKind = mapBackgroundJobKind(info["kind"])
      if (jobKind !== null) {
        const job = this.upsertBackgroundJobFromInfo(info, jobKind)
        if (job !== null) {
          this.emitBackgroundJobUpdate(job)
          if (job.kind === "shell" && job.shellId.length > 0) {
            void this.refreshShellJobMetadataAndTail(job.id).catch(() => undefined)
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
      this.recordShellInfo(info)
    }
    return
  }
  if (event.type === "shell.exited") {
    const shellId = typeof data["id"] === "string" ? data["id"].trim() : ""
    if (shellId.length > 0) {
      const exitCode = typeof data["exit"] === "number" && Number.isFinite(data["exit"]) ? data["exit"] : null
      const rawStatus = typeof data["status"] === "string" ? data["status"] : "exited"
      const now = Date.now()
      const meta = this.shellInfoById.get(shellId)
      if (meta) {
        meta.status = rawStatus
        meta.exitCode = exitCode
        meta.endedAtMs = now
      }
      const matched = this.findBackgroundJobByShellId(shellId)
      if (matched) {
        matched.exitCode = exitCode
        if (matched.status === "running") {
          matched.status = mapShellStatusToBackgroundJobStatus(rawStatus, exitCode)
        }
        if (matched.endedAtMs === null) matched.endedAtMs = now
        this.emitBackgroundJobUpdate(matched)
        void this.refreshShellJobMetadataAndTail(matched.id).catch(() => undefined)
      }
    }
    return
  }
  if (event.type === "shell.deleted") {
    const shellId = typeof data["id"] === "string" ? data["id"].trim() : ""
    if (shellId.length > 0) {
      const matched = this.findBackgroundJobByShellId(shellId)
      const sid = matched?.sessionId || (this.activeSessionId ?? "")
      if (sid.length > 0) {
        removeTerminalMirror(sid, shellId, this.options.sessionsDir)
      }
      this.shellInfoById.delete(shellId)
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
      if (formId.length > 0 && (this.managedSessions.has(formSid) || formSid === this.activeSessionId)) {
        const convIdForForm = this.resolveConversationForSession(formSid)
        this.emit({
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

  const sessionID = typeof data["sessionID"] === "string" ? data["sessionID"] : ""

  // 2. Register child sessions as soon as OpenCode creates them.
  if (event.type === "session.created") {
    const parentID = typeof data["parentID"] === "string" ? data["parentID"] : ""
    const knownParent =
      parentID.length > 0 &&
      (this.managedSessions.has(parentID) || this.belongsToActiveSession(parentID))
    if (sessionID.length > 0 && knownParent) {
      const title = typeof data["title"] === "string" ? data["title"].trim() : ""
      const agent = typeof data["agent"] === "string" ? data["agent"].trim() : ""
      const directory = extractLocationDirectory(data)
      // Match any pending parent `subagent` tool call so the child immediately gets its full prompt.
      let matchedPrompt = ""
      const parentTools = this.getTrackedTools(parentID)
      for (const tracked of parentTools.values()) {
        if (
          tracked.name === "subagent" &&
          tracked.subagentInput &&
          !tracked.subagentChildId &&
          (tracked.subagentInput.description === title || tracked.subagentInput.sessionId === sessionID)
        ) {
          tracked.subagentChildId = sessionID
          matchedPrompt = tracked.subagentInput.prompt
          break
        }
      }
      const sub = this.upsertSubagent(sessionID, {
        parentSessionId: parentID,
        ...(agent.length > 0 ? { agent } : {}),
        ...(title.length > 0 ? { title, description: title } : {}),
        ...(matchedPrompt.length > 0 ? { prompt: matchedPrompt } : {}),
        ...(directory.length > 0 ? { directory } : {}),
        status: "running",
        startedAtMs: Date.now()
      })
      this.emitSubagentUpdateIfActive(sub)
    }
    return
  }

  // 3. Route child subagent events to the child tracker before parent-session filtering.
  if (sessionID.length > 0) {
    const childSub = this.subagents.get(sessionID)
    if (childSub) {
      this.handleSubagentEvent(childSub, event.type, data)
      return
    }
  }

  // 4. Filter unrelated sessions, but still capture terminal wakeups for known background parent sessions.
  if (sessionID.length > 0 && !this.managedSessions.has(sessionID) && sessionID !== this.activeSessionId) {
    if (
      event.type === "session.execution.succeeded" ||
      event.type === "session.execution.failed" ||
      event.type === "session.execution.interrupted"
    ) {
      const bgConvId = this.sessionToConv.get(sessionID) ?? ""
      void this.syncBackgroundParentWakeups(sessionID, bgConvId, true).catch(() => undefined)
    }
    return
  }

  const convId = this.resolveConversationForSession(sessionID)
  const convField = convId.length > 0 ? { conversationId: convId } : {}
  const trackedTools = this.getTrackedTools(sessionID)

  const ensureActiveTurnStarted = () => {
    const targetSid = sessionID || (this.activeSessionId ?? "")
    if (targetSid.length > 0 && !this.activeSessions.has(targetSid)) {
      this.beginActiveTurn(targetSid, true)
      this.emit({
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
      if (delta.length > 0 && !isOpaqueSubqReasoningToken(delta)) {
        ensureActiveTurnStarted()
        this.recordTurnDeltaTiming(sessionID)
        this.emit({ kind: "thought", text: delta, ...convField })
      }
      break
    }

    case "session.text.delta": {
      const delta = typeof data["delta"] === "string" ? data["delta"] : ""
      if (delta.length > 0) {
        ensureActiveTurnStarted()
        if (delta.trim().length > 0) {
          this.acknowledgedSessions.delete(sessionID)
        }
        this.recordTurnDeltaTiming(sessionID)
        this.emit({ kind: "reply", text: delta, ...convField })
      }
      break
    }

    case "session.tool.input.started": {
      const id = typeof data["id"] === "string" ? data["id"] : ""
      const name = typeof data["name"] === "string" ? data["name"] : "tool"
      if (id.length > 0) {
        trackedTools.set(id, {
          id,
          name,
          ticket: this.nextTicket++,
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
      let tracked = trackedTools.get(id) ?? {
        id,
        name: "tool",
        ticket: this.nextTicket++,
        startedAtMs: Date.now(),
        command: "tool",
        filePath: ""
      }
      let input = rawInput
      if (tracked.name === CALL_DYNAMIC_TOOL_NAME) {
        const dynToolName =
          typeof rawInput["toolName"] === "string" ? rawInput["toolName"].trim() : ""
        const dynNs =
          typeof rawInput["namespace"] === "string" ? rawInput["namespace"].trim() : ""
        const dynArgs =
          typeof rawInput["arguments"] === "object" && rawInput["arguments"] !== null
            ? (rawInput["arguments"] as Record<string, unknown>)
            : rawInput
        if (dynToolName === "subagent") {
          tracked = { ...tracked, name: "subagent" }
          input = dynArgs
        } else if (dynToolName.length > 0) {
          const innerFormatted = formatToolCommandLabel(dynToolName, dynArgs)
          tracked.command = dynNs ? `${dynNs}.${innerFormatted.command}` : innerFormatted.command
          tracked.filePath = innerFormatted.filePath
          const argJson = Object.keys(dynArgs).length > 0 ? JSON.stringify(dynArgs).slice(0, 200) : ""
          tracked.fireLoopArgs = argJson ? `${tracked.command} ${argJson}` : tracked.command
        }
      }
      if (tracked.name !== CALL_DYNAMIC_TOOL_NAME) {
        const formatted = formatToolCommandLabel(tracked.name, input)
        tracked.command = formatted.command
        tracked.filePath = formatted.filePath
        if (tracked.name !== "shell" && tracked.name !== "bash") {
          const argJson = Object.keys(input).length > 0 ? JSON.stringify(input).slice(0, 200) : ""
          tracked.fireLoopArgs = argJson ? `${tracked.command} ${argJson}` : tracked.command
        }
      }
      if (tracked.name === "subagent") {
        const agent = typeof input["agent"] === "string" ? input["agent"].trim() : "general"
        const description =
          typeof input["description"] === "string" && input["description"].trim().length > 0
            ? input["description"].trim()
            : "Subagent"
        const prompt = typeof input["prompt"] === "string" ? input["prompt"] : ""
        const existingChildId = typeof input["sessionID"] === "string" ? input["sessionID"].trim() : ""
        const parentSid = sessionID || (this.activeSessionId ?? "")
        tracked.subagentInput = { agent, description, prompt, sessionId: existingChildId }
        if (existingChildId.length > 0) tracked.subagentChildId = existingChildId
        if (id.length > 0) trackedTools.set(id, tracked)
        const subId = existingChildId || `pending:${id || tracked.ticket}`
        if (existingChildId.length > 0) {
          const existingSub = this.upsertSubagent(existingChildId, {
            parentSessionId: parentSid,
            agent,
            description,
            title: description,
            ...(prompt.length > 0 ? { prompt } : {}),
            status: "running"
          })
          this.emitSubagentUpdateIfActive(existingSub)
        }
        this.emit({
          kind: "subagent_spawned",
          ticket: tracked.ticket,
          id: subId,
          parentSessionId: parentSid,
          agent,
          description,
          prompt,
          directory: this.sessionCwd.get(parentSid) ?? this.cwd,
          status: "running",
          ...convField
        })
        break
      }
      if (id.length > 0) trackedTools.set(id, tracked)
      if (
        tracked.name !== "read" &&
        !(tracked.name === "ack_notification" && this.autonomousSessions.has(sessionID))
      ) {
        this.emit({ kind: "ask", command: tracked.command, ticket: tracked.ticket, ...convField })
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
          const parentSid = sessionID || (this.activeSessionId ?? "")
          tracked.subagentChildId = childId
          const sub = this.upsertSubagent(childId, {
            parentSessionId: parentSid,
            agent: tracked.subagentInput?.agent || "general",
            description: tracked.subagentInput?.description || "Subagent",
            title: tracked.subagentInput?.description || "Subagent",
            prompt: tracked.subagentInput?.prompt || "",
            status: "running"
          })
          this.emit({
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
          this.emitSubagentUpdateIfActive(sub)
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
      this.recentTools.unshift({
        name,
        command: tracked?.command || tracked?.filePath || name,
        ok: true,
        atMs: now
      })
      if (this.recentTools.length > 24) this.recentTools.length = 24
      if (name === "ack_notification" && output.trim() === "Acknowledged.") {
        this.acknowledgedSessions.add(sessionID)
        break
      }
      if (name === "read") {
        this.emit({ kind: "view", path: tracked?.filePath || "file", found: true, ...convField })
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
        const parentSid = sessionID || (this.activeSessionId ?? "")
        if (childId.length > 0) {
          const sub = this.upsertSubagent(childId, {
            parentSessionId: parentSid,
            agent,
            description,
            title: description,
            prompt,
            status: "running"
          })
          this.emit({
            kind: "subagent_spawned",
            ticket: tracked?.ticket ?? this.nextTicket++,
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
          this.emitSubagentUpdateIfActive(sub)
        } else {
          this.emit({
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
          const pid = typeof meta["pid"] === "number" && Number.isFinite(meta["pid"]) ? meta["pid"] : null
          const outputPath = extractBackgroundOutputPathFromText(output)
          const bgJob = this.upsertBackgroundJob(shellId, {
            sessionId: sessionID || (this.activeSessionId ?? ""),
            conversationId: convId || this.activeConversationId,
            kind: "shell",
            status: "running",
            title: tracked?.command || "Background shell",
            command: tracked?.command || "",
            shellId,
            cwd: this.sessionCwd.get(sessionID) ?? this.cwd,
            ...(outputPath.length > 0 ? { outputPath } : {}),
            ...(pid !== null ? { pid } : {}),
            startedAtMs: tracked?.startedAtMs ?? now,
            endedAtMs: null
          })
          this.emitBackgroundJobUpdate(bgJob)
          void this.refreshShellJobMetadataAndTail(bgJob.id).catch(() => undefined)
        }
        this.emit({
          kind: "command",
          command: tracked?.command || name,
          exit: exitCode,
          timed_out: timedOut,
          output,
          ...convField
        })
      }
      {
        const meta =
          typeof data["metadata"] === "object" && data["metadata"] !== null
            ? (data["metadata"] as Record<string, unknown>)
            : null
        const exitCode = typeof meta?.["exit"] === "number" ? meta["exit"] : 0
        const timedOut = meta?.["timeout"] === true
        this.evaluateEngineFireLoopToolOutcome(
          sessionID,
          name,
          tracked?.fireLoopArgs || tracked?.command || tracked?.filePath || "",
          output,
          exitCode !== 0 || timedOut,
          timedOut ? -1 : exitCode,
          now
        )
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
      const rawErrMsg = typeof errObj?.["message"] === "string" ? errObj["message"] : "Tool failed."
      const isGenericInterrupt =
        errObj?.["type"] === "aborted" || /tool execution interrupted/i.test(rawErrMsg)
      const fireLoopErr =
        this.fireLoopHaltedSessions.has(sessionID) && isGenericInterrupt
          ? this.fireLoopHaltSummaryBySession.get(sessionID) ||
            this.fireLoopHaltReasonBySession.get(sessionID) ||
            ""
          : ""
      const errMsg = fireLoopErr.length > 0 ? fireLoopErr : rawErrMsg
      const contentOut = extractToolContentText(data["content"])
      const now = Date.now()
      this.recentTools.unshift({
        name,
        command: tracked?.command || tracked?.filePath || name,
        ok: false,
        atMs: now
      })
      if (this.recentTools.length > 24) this.recentTools.length = 24
      if (name === "read") {
        this.emit({ kind: "view", path: tracked?.filePath || "file", found: false, ...convField })
      } else if (name === "subagent") {
        const parentSid = sessionID || (this.activeSessionId ?? "")
        const childId = tracked?.subagentChildId || `pending:${id || tracked?.ticket || 0}`
        this.emit({
          kind: "subagent_spawned",
          ticket: tracked?.ticket ?? this.nextTicket++,
          id: childId,
          parentSessionId: parentSid,
          agent: tracked?.subagentInput?.agent || "general",
          description: tracked?.subagentInput?.description || "Subagent",
          prompt: tracked?.subagentInput?.prompt || "",
          directory: this.sessionCwd.get(parentSid) ?? this.cwd,
          status: "failed",
          output: contentOut || errMsg,
          ...convField
        })
      } else {
        this.emit({
          kind: "command",
          command: tracked?.command || name,
          exit: 1,
          timed_out: false,
          output: contentOut || errMsg,
          ...convField
        })
      }
      this.evaluateEngineFireLoopToolOutcome(
        sessionID,
        name,
        tracked?.fireLoopArgs || tracked?.command || tracked?.filePath || "",
        contentOut || errMsg,
        true,
        1,
        now
      )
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
        this.emit({
          kind: "permission_asked",
          id,
          sessionId: sessionID || (this.activeSessionId ?? ""),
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
        this.emit({
          kind: "permission_replied",
          id: requestID,
          sessionId: sessionID || (this.activeSessionId ?? ""),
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
      const usageModel = (sessionID ? this.sessionModel.get(sessionID) : undefined) ?? this.selectedModel
      const nextSessionId = sessionID || (this.activeSessionId ?? "")
      const sameSession =
        this.usage.sessionId === "" ||
        nextSessionId === "" ||
        this.usage.sessionId === nextSessionId
      const baseInput = sameSession ? this.usage.inputTokens : 0
      const baseOutput = sameSession ? this.usage.outputTokens : 0
      const baseReasoning = sameSession ? this.usage.reasoningTokens : 0
      const baseCacheRead = sameSession ? this.usage.cacheReadTokens : 0
      const baseCacheWrite = sameSession ? this.usage.cacheWriteTokens : 0
      const baseCost = sameSession ? this.usage.costUsd : 0
      if (event.type === "session.usage.recorded") {
        if (reasoning > 0 && nextSessionId) {
          this.latestStepReasoningTokensBySession.set(nextSessionId, reasoning)
        }
        const turnAcc = this.turnPerfBySession.get(nextSessionId)
        if (turnAcc) {
          turnAcc.usageOutputTokens += output
          turnAcc.usageReasoningTokens += reasoning
          if (input > 0) turnAcc.usagePromptTokens = input
          if (cacheRead > 0) turnAcc.usageCachedTokens = cacheRead
        }
        this.usage = {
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
        this.usage = {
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
      this.emit({ kind: "usage", ...this.usage, ...convField })
      break
    }

    case "session.execution.succeeded": {
      this.emitFireLoopSummaryReplyOnce(sessionID, convField)
      const wasQuietAck = this.acknowledgedSessions.has(sessionID)
      const stats = this.finalizeTurnStats(sessionID)
      this.markTurnInactive(sessionID)
      if (!wasQuietAck && this.opencode && sessionID) {
        void Effect.runPromise(
          this.persistSessionTranscriptMirrorEffect(this.opencode, Session.ID.make(sessionID))
        ).catch(() => undefined)
      }
      this.emit({
        kind: "ended",
        ending: wasQuietAck ? "acknowledged" : "finished",
        text: "",
        ...(stats !== undefined ? { stats } : {}),
        ...convField
      })
      this.resolveTurnDone(sessionID)
      break
    }

    case "session.execution.interrupted": {
      if (this.preemptedSteerSessions.delete(sessionID)) {
        break
      }
      const haltSummary = this.fireLoopHaltSummaryBySession.get(sessionID) ?? ""
      this.emitFireLoopSummaryReplyOnce(sessionID, convField)
      const stats = this.finalizeTurnStats(sessionID)
      this.markTurnInactive(sessionID)
      this.emit({
        kind: "ended",
        ending: "interrupted",
        text: haltSummary,
        ...(stats !== undefined ? { stats } : {}),
        ...convField
      })
      this.resolveTurnDone(sessionID)
      break
    }

    case "session.execution.failed": {
      const errObj =
        typeof data["error"] === "object" && data["error"] !== null
          ? (data["error"] as Record<string, unknown>)
          : null
      const rawErrMsg =
        typeof errObj?.["message"] === "string" ? errObj["message"] : ""
      if (
        rawErrMsg.includes("steer_preempted_idle_sample") ||
        this.preemptedSteerSessions.delete(sessionID)
      ) {
        break
      }
      const activeRef = parseModelRef(
        (sessionID ? this.sessionModel.get(sessionID) : undefined) ??
          (this.lastRequestedModel || this.selectedModel)
      )
      const providerLabel = resolveProviderDisplayLabel(activeRef)
      const message =
        typeof errObj?.["message"] === "string" && errObj["message"].trim().length > 0
          ? errObj["message"].trim()
          : `${providerLabel} request failed.`
      this.emitFireLoopSummaryReplyOnce(sessionID, convField)
      const stats = this.finalizeTurnStats(sessionID)
      this.markTurnInactive(sessionID)
      this.emit({
        kind: "ended",
        ending: "error",
        text: message,
        ...(stats !== undefined ? { stats } : {}),
        ...convField
      })
      this.resolveTurnDone(sessionID)
      break
    }

    default:
      break
  }
}
