// Firm reason: 6 (Electron main OpenAgentsEngine event-to-renderer projection, notifications, and badge synchronization #14325).
import type {
  OpenAgentsEngine,
  OpenAgentsEngineEvent,
  PsionicServerEvent
} from "@openagentsinc/agent"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { sanitizeCapabilityProvenanceList } from "@openagentsinc/shared/plugin-vnext.ts"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import type { getDesktopLogger } from "./logging.ts"
import { showBackgroundNotification } from "./native.ts"
import { requestWindowAttention, setDesktopBadgeCount } from "./windows/attention.ts"
import {
  DesktopStreamPortSession,
  FrameDeltaCoalescer,
  type DesktopWindowBus
} from "./windows/windowBus.ts"

export { DesktopStreamPortSession, FrameDeltaCoalescer }

const COALESCIBLE_ENGINE_EVENT_KINDS = new Set([
  "reply",
  "text_delta",
  "delta",
  "reasoning",
  "reasoning_delta",
  "thinking"
])

export interface DesktopEngineEventBridgeDeps {
  readonly logger: ReturnType<typeof getDesktopLogger>
  readonly windowBus: DesktopWindowBus
  readonly getRuntime: () => DesktopRuntime | null
  readonly getEngine: () => OpenAgentsEngine | null
}

export function createDesktopEngineEventHandler(
  deps: DesktopEngineEventBridgeDeps
): (event: OpenAgentsEngineEvent) => void {
  const { logger, windowBus } = deps

  return (event: OpenAgentsEngineEvent): void => {
    if (event.kind === "ready") {
      logger.info("engine", "PsionicEngine runtime ready")
      return
    }
    const curRt = deps.getRuntime()
    if (!curRt) return
    curRt.qwen4TelemetryHub?.recordEngineEvent(event)

    if (event.kind === "turn_started") {
      curRt.replyPreviewByConv.delete(event.conversationId || "__default__")
      windowBus.flushCoalescedEvents?.()
      windowBus.pushEventToWeb(event as unknown as Record<string, unknown>)
      return
    }
    if (event.kind === "session_wakeups_sync") {
      if (event.notify === true && event.wakeups.length > 0) {
        const latest = event.wakeups[event.wakeups.length - 1]
        const preview = (latest?.text || latest?.errorText || "Subagent update ready.").slice(
          0,
          240
        )
        showBackgroundNotification(
          windowBus.primaryWindow(),
          curRt.prefs.notificationsEnabled,
          "Finished",
          preview
        )
      }
      windowBus.flushCoalescedEvents?.()
      windowBus.pushEventToWeb(event as unknown as Record<string, unknown>)
      return
    }
    if (event.kind === "reply") {
      const previewKey = event.conversationId || "__default__"
      curRt.replyPreviewByConv.set(
        previewKey,
        ((curRt.replyPreviewByConv.get(previewKey) ?? "") + event.text).slice(0, 240)
      )
    }
    if (event.kind === "permission_asked") {
      curRt.pendingApprovalIds.add(event.id)
      setDesktopBadgeCount(curRt.pendingApprovalIds.size)
      requestWindowAttention(windowBus.primaryWindow())
      windowBus.flushCoalescedEvents?.()
      windowBus.pushIdeEventToWeb({ kind: "permission_asked", request: event })
      showBackgroundNotification(
        windowBus.primaryWindow(),
        curRt.prefs.notificationsEnabled,
        "Approval needed",
        event.message || `${event.action}: ${event.resources.join(", ")}`
      )
      logger.info("permission", `Asked ${event.action} (${event.id})`)
      return
    }
    if (event.kind === "permission_replied") {
      curRt.pendingApprovalIds.delete(event.id)
      setDesktopBadgeCount(curRt.pendingApprovalIds.size)
      windowBus.flushCoalescedEvents?.()
      windowBus.pushIdeEventToWeb({
        kind: "permission_replied",
        id: event.id,
        reply: event.reply
      })
      logger.info("permission", `Replied ${event.reply} (${event.id})`)
      return
    }
    if (event.kind === "question_asked") {
      curRt.pendingApprovalIds.add(event.id)
      curRt.pendingQuestions?.set(event.id, event)
      setDesktopBadgeCount(curRt.pendingApprovalIds.size)
      requestWindowAttention(windowBus.primaryWindow())
      windowBus.flushCoalescedEvents?.()
      windowBus.pushIdeEventToWeb({ kind: "question_asked", request: event })
      windowBus.pushEventToWeb(event as unknown as Record<string, unknown>)
      showBackgroundNotification(
        windowBus.primaryWindow(),
        curRt.prefs.notificationsEnabled,
        "Question waiting",
        event.title || "Waiting for your answer."
      )
      return
    }
    if (event.kind === "question_resolved") {
      curRt.pendingApprovalIds.delete(event.id)
      curRt.pendingQuestions?.delete(event.id)
      setDesktopBadgeCount(curRt.pendingApprovalIds.size)
      windowBus.flushCoalescedEvents?.()
      windowBus.pushIdeEventToWeb({
        kind: "question_resolved",
        id: event.id,
        status: event.status
      })
      return
    }
    if (event.kind === "usage") {
      windowBus.pushIdeEventToWeb({ kind: "usage", usage: event })
      return
    }
    if (event.kind === "auth_lost") {
      logger.warn(
        "auth",
        `Engine reported unrecoverable auth failure (${event.status}: ${event.reason})`
      )
      if (!curRt.localOnlyMode) {
        void curRt.authCoordinator.verifyAuthStateAsync().catch((err) => {
          recordNonFatalError("desktop/engine-event-bridge", err, "auth-required-verify")
        })
      }
      return
    }
    if (event.kind === "ended") {
      const sanitizedProvenance = sanitizeCapabilityProvenanceList(event.capabilityProvenance)
      const engine = deps.getEngine()
      const previewKey = event.conversationId || "__default__"
      const finishedPreview = curRt.replyPreviewByConv.get(previewKey) ?? ""
      curRt.replyPreviewByConv.delete(previewKey)
      if (!engine?.isTurnActive()) {
        curRt.pendingApprovalIds.clear()
        curRt.pendingQuestions?.clear()
        setDesktopBadgeCount(0)
      }
      if (event.ending === "finished") {
        showBackgroundNotification(
          windowBus.primaryWindow(),
          curRt.prefs.notificationsEnabled,
          "Finished",
          finishedPreview.trim() || "Turn finished."
        )
      }
      if (event.ending === "auth_required" && !curRt.localOnlyMode) {
        void curRt.authCoordinator.verifyAuthStateAsync().catch((err) => {
          recordNonFatalError("desktop/engine-event-bridge", err, "turn-ended-auth-verify")
        })
      }
      logger.info("engine", `Turn ended (${event.ending})`)
      void windowBus.refreshGitStatusAndPush().catch((err) => {
        recordNonFatalError("desktop/engine-event-bridge", err, "turn-ended-git-refresh")
      })
      if (engine) {
        windowBus.pushIdeEventToWeb({ kind: "diagnostics", diagnostics: engine.getDiagnostics() })
      }
      windowBus.flushCoalescedEvents?.()
      const { capabilityProvenance: _rawProv, ...baseEnded } = event as unknown as Record<
        string,
        unknown
      >
      windowBus.pushEventToWeb({
        ...baseEnded,
        ...(sanitizedProvenance !== undefined ? { capabilityProvenance: sanitizedProvenance } : {})
      })
      return
    }
    if (COALESCIBLE_ENGINE_EVENT_KINDS.has(event.kind) && windowBus.pushCoalescedEventToWeb) {
      windowBus.pushCoalescedEventToWeb(event as unknown as Record<string, unknown>)
      return
    }
    windowBus.flushCoalescedEvents?.()
    windowBus.pushEventToWeb(event as unknown as Record<string, unknown>)
  }
}

export function createPsionicDaemonServerEventHandler(deps: {
  readonly logger: ReturnType<typeof getDesktopLogger>
  readonly windowBus: DesktopWindowBus
  readonly getRuntime: () => DesktopRuntime | null
}): (event: PsionicServerEvent) => void {
  return (event: PsionicServerEvent): void => {
    const curRt = deps.getRuntime()
    if (!curRt) return
    if (event.type === "session.log") {
      const logRec = event.data as Record<string, unknown>
      const logType = typeof logRec["type"] === "string" ? logRec["type"] : ""
      if (logType === "approval_required" || logType === "approval_requested") {
        const approval = logRec["approval"] as Record<string, unknown> | undefined
        const approvalId =
          typeof logRec["approvalID"] === "string"
            ? logRec["approvalID"]
            : typeof approval?.["approvalID"] === "string"
              ? approval["approvalID"]
              : ""
        if (approvalId) {
          curRt.pendingApprovalIds.add(approvalId)
          setDesktopBadgeCount(curRt.pendingApprovalIds.size)
          requestWindowAttention(deps.windowBus.primaryWindow())
        }
      } else if (logType === "approval_resolved" || logType === "approval_settled") {
        const approvalId = typeof logRec["approvalID"] === "string" ? logRec["approvalID"] : ""
        if (approvalId) {
          curRt.pendingApprovalIds.delete(approvalId)
          setDesktopBadgeCount(curRt.pendingApprovalIds.size)
        }
      }
    }
    const isDaemonPartDelta =
      (event as { readonly type: string }).type === "message.part.delta" ||
      (event.type === "session.log" &&
        typeof (event.data as Record<string, unknown>)?.["type"] === "string" &&
        (event.data as Record<string, unknown>)["type"] === "message.part.delta")
    if (isDaemonPartDelta && deps.windowBus.pushCoalescedIdeEventToWeb) {
      deps.windowBus.pushCoalescedIdeEventToWeb({
        kind: "psionic_daemon_event",
        event
      })
      return
    }
    deps.windowBus.flushCoalescedEvents?.()
    deps.windowBus.pushIdeEventToWeb({
      kind: "psionic_daemon_event",
      event
    })
    if (
      curRt.psionicServerAttachment &&
      (event.type === "session.created" ||
        event.type === "session.updated" ||
        event.type === "session.stopped" ||
        event.type === "session.removed" ||
        (event.type === "session.log" &&
          (((event.data as Record<string, unknown>)?.["type"] === "turn_start") ||
            ((event.data as Record<string, unknown>)?.["type"] === "turn_complete") ||
            ((event.data as Record<string, unknown>)?.["type"] === "turn_aborted"))))
    ) {
      void curRt.psionicServerAttachment
        .listSessions({ includeCatalog: false })
        .then((sessions) => {
          deps.windowBus.pushIdeEventToWeb({ kind: "psionic_daemon_sessions", sessions })
        })
        .catch(() => undefined)
    }
  }
}
