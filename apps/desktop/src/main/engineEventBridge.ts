// Firm reason: 6 (Electron main OpenAgentsEngine event-to-renderer projection, notifications, and badge synchronization #14325).
import type { OpenAgentsEngine, OpenAgentsEngineEvent } from "@openagentsinc/agent"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import type { getDesktopLogger } from "./logging.ts"
import { showBackgroundNotification } from "./native.ts"
import { requestWindowAttention, setDesktopBadgeCount } from "./windows/attention.ts"
import type { DesktopWindowBus } from "./windows/windowBus.ts"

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
      logger.info("engine", "OpenCode v2 Effect SDK engine ready")
      return
    }
    const curRt = deps.getRuntime()
    if (!curRt) return
    curRt.qwen4TelemetryHub?.recordEngineEvent(event)

    if (event.kind === "turn_started") {
      curRt.replyPreviewByConv.delete(event.conversationId || "__default__")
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
    }
    windowBus.pushEventToWeb(event as unknown as Record<string, unknown>)
  }
}
