/**
 * Session selection/boot, idle prewarm spinner, prompt queue/steer dispatch, and
 * `session.streamTurn` (`ChatTurnEvent.match`) + post-turn continuation loop for `chatApp`.
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { sanitizeCapabilityProvenanceList } from "@openagentsinc/shared/plugin-vnext.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import type { StructuredToolApprovalDecision, ToolApprovalRequest } from "../../chat/permissions.ts"
import { ensureZeratulStackReady } from "@openagentsinc/agent/sidecars/zeratulZealotStack.ts"
import { saveStoredPreferences } from "../../chat/preferences.ts"
import type { ChatImageAttachment, ExecutionMode } from "../../chat/provider.ts"
import {
  createSessionTranscript,
  loadSavedSession,
  type LoadedSession,
  type PersistedToolDiffMetadata
} from "../../chat/transcript.ts"
import { parseRetryCountdownNotice } from "../chromeHelpers.ts"
import { isHostSlashCommandEnabled } from "../../plugins/coreCommandContributors.ts"
import { formatTurnMetrics } from "../layout.ts"
import { prepareMarkdownForDisplay } from "../markdown.ts"
import { isSafeImmediateSlashCommand, type PromptDeliveryMode } from "../promptQueue.ts"
import { evictChildFromContainer } from "../state/renderSlot.ts"
import { createChatAppSelectionBootstrapper } from "./sessionSelectionBoot.ts"
import type { ChatAppActionHandlers } from "./slashAndBashActions.ts"
import { errorToString, type ChatAppContext, type RunPromptOptions } from "./typesAndEnvSetup.ts"
import { getOrCreateTuiJarvisExecutor } from "../uiJarvisTuiExecutor.ts"
import {
  createSessionAnalysisFix,
  fetchDaemonDayToDayConfig,
  fetchSessionAnalysis,
  fileSessionAnalysisIssue,
  formatAnalysisSummaryText,
  formatDayToDayProfileStatusText,
  markSessionFuckedRun,
  pinSessionGoldenTrace,
  runSessionAnalysisCritique,
  updateDaemonDayToDayConfig,
  updateSessionAnalysisConfig
} from "../daemonZeratulClient.ts"
import {
  formatZeratulAgentStatusReport,
  probeZeratulThreeTierStack
} from "../zeratulDiagnostics.ts"
import {
  formatDayToDayProfileLabel,
  isValidDayToDayProfileInput,
  normalizeDayToDayProfileName,
  parseZeratulSystemOneNotice
} from "../zeratulHud.ts"

export interface ChatAppTurnAndSelectionController {
  readonly refreshSelection: (nextMode: ExecutionMode) => Promise<void>
  readonly runPrompt: (raw: string, opts?: RunPromptOptions) => Promise<void>
  readonly schedulePromptQueueDrain: (opts?: { readonly steerOnly?: boolean | undefined }) => void
  readonly releaseTurnGeneration: (
    gen: number,
    opts?: { readonly skipDrain?: boolean | undefined }
  ) => void
  readonly clearIdlePrewarmTimers: (stopIfOwned?: boolean) => void
  readonly disposePrewarmAndSubagents: () => void
}

export function createChatAppTurnAndSelectionController(
  ctx: ChatAppContext,
  getActions: () => ChatAppActionHandlers
): ChatAppTurnAndSelectionController {
  const {
    renderer,
    input,
    uiEffectRunner,
    chrome,
    splitFooter,
    transcript,
    todoOverlay,
    overlayPickers,
    approvalQueue,
    composer,
    wave3Modals,
    mcpManager,
    ensureTBenchController,
    terminalTitle,
    desktopNotifier,
    tabProgress,
    turnGuard,
    promptQueue,
    steerController
  } = ctx

  const selectionBoot = createChatAppSelectionBootstrapper(ctx, getActions, (raw, opts) =>
    runPrompt(raw, opts)
  )
  const { clearIdlePrewarmTimers, refreshSelection, disposePrewarmAndSubagents } = selectionBoot

  const schedulePromptQueueDrain = (opts?: { readonly steerOnly?: boolean | undefined }): void => {
    const hasSteer = steerController.hasPending()
    if (
      ctx.isClosing() ||
      turnGuard.isActive() ||
      (!hasSteer && (opts?.steerOnly || promptQueue.isEmpty()))
    )
      return
    setTimeout(() => {
      if (ctx.isClosing() || turnGuard.isActive()) return
      const nextSteer = steerController.takeNext()
      if (nextSteer) {
        void runPrompt(nextSteer.text, {
          displayUserText: nextSteer.displayUserText,
          images: nextSteer.images
        })
        return
      }
      if (opts?.steerOnly || promptQueue.isEmpty()) return
      const next = promptQueue.dequeue()
      ctx.refreshPromptQueueBar()
      if (next)
        void runPrompt(next.text, { displayUserText: next.displayUserText, images: next.images })
    }, 0)
  }

  const releaseTurnGeneration = (
    gen: number,
    opts?: { readonly skipDrain?: boolean | undefined }
  ): void => {
    if (!turnGuard.finish(gen)) return
    steerController.clearGeneration(gen)
    if (ctx.getActiveTurnGeneration() === gen) ctx.setActiveTurnGeneration(undefined)
    if (!ctx.isClosing()) {
      composer.syncComposerVisualState()
      if (steerController.hasPending()) {
        schedulePromptQueueDrain({ steerOnly: opts?.skipDrain })
      } else if (!opts?.skipDrain) {
        schedulePromptQueueDrain()
      }
    }
  }

  const executePromptBody = async (
    trimmed: string,
    turnGen: number,
    opts?: {
      readonly displayUserText?: string | false | undefined
      readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
    }
  ): Promise<{ readonly wasInterrupted?: boolean | undefined } | void> => {
    const actions = getActions()
    if (!ctx.getSession()) await ctx.getEndpointPromise()
    if (steerController.isGenerationSteered(turnGen)) return { wasInterrupted: true }
    if (
      isHostSlashCommandEnabled("rewind", ctx.getSession()) &&
      /^\/(?:rewind|undo)\s*$/i.test(trimmed)
    ) {
      ctx.openRewindModal()
      return
    }
    if (
      ctx.getSession() &&
      isHostSlashCommandEnabled("status", ctx.getSession()) &&
      /^\/status\s*$/i.test(trimmed) &&
      (await wave3Modals.openModalAsync("config", { initialTab: "status" }))
    )
      return
    if (
      ctx.getSession() &&
      isHostSlashCommandEnabled("usage", ctx.getSession()) &&
      /^\/usage\s*$/i.test(trimmed) &&
      (await wave3Modals.openModalAsync("config", { initialTab: "usage" }))
    )
      return

    const jarvisSlashMatch = /^\/agent\s+jarvis(?:\s+([\s\S]*))?$/i.exec(trimmed)
    if (jarvisSlashMatch) {
      const jarvisExec = getOrCreateTuiJarvisExecutor(process.cwd(), { persistDocsToDisk: true })
      const text = await jarvisExec.handleSlashSubcommandAsync(jarvisSlashMatch[1] ?? "")
      const themeNow = ctx.getTheme()
      transcript.appendNotice(text, themeNow.text.secondary)
      return
    }
    if (
      isHostSlashCommandEnabled("agent", ctx.getSession()) &&
      /^\/agent(?:\s+status)?\s*$/i.test(trimmed)
    ) {
      const activeSession = ctx.getSession()
      const snap = await probeZeratulThreeTierStack({
        sessionGaCostUsd: activeSession?.getSessionGaCostUsd?.() ?? chrome.getZeratulHudState().sessionGaCostUsd
      })
      chrome.updateZeratulHud({
        profile: snap.dayToDay.profile,
        budgetCapUsd: snap.dayToDay.budgetUsd
      })
      chrome.updateChrome()
      transcript.appendNotice(
        formatZeratulAgentStatusReport(snap, activeSession?.getEndpoint()),
        ctx.getTheme().text.secondary
      )
      return
    }
    const profileSlashMatch = /^\/profile(?:\s+([\s\S]*))?$/i.exec(trimmed)
    if (profileSlashMatch && isHostSlashCommandEnabled("profile", ctx.getSession())) {
      const rawProfileArg = (profileSlashMatch[1] ?? "").trim().toLowerCase()
      const themeNow = ctx.getTheme()
      const sessionGaUsd =
        ctx.getSession()?.getSessionGaCostUsd?.() ?? chrome.getZeratulHudState().sessionGaCostUsd
      if (rawProfileArg.length === 0 || rawProfileArg === "status") {
        const cur = await fetchDaemonDayToDayConfig()
        chrome.updateZeratulHud({ profile: cur.profile, budgetCapUsd: cur.budgetUsd })
        chrome.updateChrome()
        transcript.appendNotice(
          formatDayToDayProfileStatusText(cur, sessionGaUsd),
          themeNow.text.secondary
        )
        return
      }
      if (!isValidDayToDayProfileInput(rawProfileArg)) {
        transcript.appendNotice(
          "Usage: /profile <frugal|balanced|max-speed|status>",
          themeNow.feedback.warning
        )
        return
      }
      const nextProfile = normalizeDayToDayProfileName(rawProfileArg)
      const updated = await updateDaemonDayToDayConfig({ profile: nextProfile })
      chrome.updateZeratulHud({
        profile: updated.state.profile,
        budgetCapUsd: updated.state.budgetUsd
      })
      chrome.updateChrome()
      const label = formatDayToDayProfileLabel(updated.state.profile)
      transcript.appendNotice(
        updated.ok
          ? `Day-to-Day profile switched to ${label} (cap $${updated.state.budgetUsd.toFixed(2)} GA · ${updated.state.source}).`
          : `Day-to-Day profile updated locally to ${label} (${updated.error ?? "daemon unreachable"}).`,
        updated.ok ? themeNow.feedback.success : themeNow.feedback.warning
      )
      return
    }
    const analysisSlashMatch = /^\/analysis(?:\s+([\s\S]*))?$/i.exec(trimmed)
    if (analysisSlashMatch && isHostSlashCommandEnabled("analysis", ctx.getSession())) {
      const rawArgs = (analysisSlashMatch[1] ?? "").trim()
      const themeNow = ctx.getTheme()
      const activeSession = ctx.getSession()
      const daemonSid =
        activeSession?.getDaemonSessionId?.() ?? String(activeSession?.getSessionId() ?? "active")
      if (rawArgs.length === 0) {
        await wave3Modals.openModalAsync("analysis")
        return
      }
      const [sub = "", ...rest] = rawArgs.split(/\s+/)
      const subLower = sub.toLowerCase()
      if (subLower === "on" || subLower === "off") {
        const enabled = subLower === "on"
        const res = await updateSessionAnalysisConfig(daemonSid, { enabled })
        chrome.updateZeratulHud({
          analysisEnabled: res.report?.config.enabled ?? enabled,
          ...(res.report
            ? {
                analysisScore: res.report.contract?.scoreJ ?? res.report.score,
                ...(res.report.contract
                  ? {
                      analysisGatesPassed: res.report.contract.gatesPassed,
                      analysisGatesTotal: res.report.contract.gatesTotal
                    }
                  : {})
              }
            : {})
        })
        chrome.updateChrome()
        transcript.appendNotice(
          res.ok
            ? `Analysis Mode ${enabled ? "enabled" : "disabled"} (${res.report?.critiqueModel.includes("carbon") ? "Carbon" : "Neon"}).`
            : `Analysis config update failed: ${res.error ?? "unknown error"}`,
          res.ok ? themeNow.feedback.success : themeNow.feedback.error
        )
        return
      }
      if (subLower === "neon" || subLower === "carbon") {
        const model = subLower === "carbon" ? "google/gemini-4-carbon" : "google/gemini-4-neon"
        const res = await updateSessionAnalysisConfig(daemonSid, { enabled: true, model })
        chrome.updateZeratulHud({ analysisEnabled: true })
        chrome.updateChrome()
        transcript.appendNotice(
          res.ok
            ? `Analysis Mode enabled with Gemini 4 ${subLower === "carbon" ? "Carbon" : "Neon"}.`
            : `Failed to switch Analysis model: ${res.error ?? "unknown error"}`,
          res.ok ? themeNow.feedback.success : themeNow.feedback.error
        )
        return
      }
      if (subLower === "run") {
        const optModel = rest[0]?.toLowerCase()
        const targetModel =
          optModel === "carbon"
            ? "google/gemini-4-carbon"
            : optModel === "neon"
              ? "google/gemini-4-neon"
              : undefined
        await actions.runBusyTask(
          "Running Zeratul deep analysis…",
          async () => {
            const res = await runSessionAnalysisCritique(daemonSid, targetModel)
            if (res.ok && res.report) {
              chrome.updateZeratulHud({
                analysisEnabled: res.report.config.enabled,
                analysisScore: res.report.contract?.scoreJ ?? res.report.score,
                ...(res.report.contract
                  ? {
                      analysisGatesPassed: res.report.contract.gatesPassed,
                      analysisGatesTotal: res.report.contract.gatesTotal
                    }
                  : {})
              })
              chrome.updateChrome()
              transcript.appendNotice(formatAnalysisSummaryText(res.report), themeNow.text.secondary)
            } else {
              transcript.appendNotice(
                `Analysis run failed: ${res.error ?? "unknown error"}`,
                themeNow.feedback.error
              )
            }
          },
          { errorPrefix: "Analysis run failed", stopOnFinish: true }
        )
        return
      }
      if (subLower === "pin" || subLower === "pin-golden") {
        const note = rest.join(" ").trim() || undefined
        const res = await pinSessionGoldenTrace(daemonSid, note)
        transcript.appendNotice(
          res.ok
            ? `★ Pinned Golden Trace${res.id ? ` (${res.id})` : ""}${res.corpusPath ? ` → ${res.corpusPath}` : ""}`
            : `Pin Golden failed: ${res.error ?? "unknown error"}`,
          res.ok ? themeNow.feedback.success : themeNow.feedback.error
        )
        return
      }
      if (subLower === "fucked" || subLower === "bad" || subLower === "mark-fucked") {
        const reason = rest.join(" ").trim() || undefined
        const res = await markSessionFuckedRun(daemonSid, reason)
        transcript.appendNotice(
          res.ok
            ? `👎 Marked Fucked Run${res.id ? ` (${res.id})` : ""}${res.bucket ? ` · bucket=${res.bucket}` : ""}`
            : `Mark Fucked failed: ${res.error ?? "unknown error"}`,
          res.ok ? themeNow.feedback.warning : themeNow.feedback.error
        )
        return
      }
      if (subLower === "fix" || subLower === "fix-session") {
        const res = await createSessionAnalysisFix(daemonSid)
        transcript.appendNotice(
          res.ok
            ? `Created isolated Analysis fix session: ${res.newSessionId ?? "ready"}`
            : `Fix session failed: ${res.error ?? "unknown error"}`,
          res.ok ? themeNow.feedback.success : themeNow.feedback.error
        )
        return
      }
      if (subLower === "issue" || subLower === "file-issue") {
        const res = await fileSessionAnalysisIssue(daemonSid)
        transcript.appendNotice(
          res.ok
            ? `Filed GitHub issue ${res.issueNumber ? `#${res.issueNumber}` : ""}${res.issueUrl ? ` · ${res.issueUrl}` : ""}`.trim()
            : `File issue failed: ${res.error ?? "unknown error"}`,
          res.ok ? themeNow.feedback.success : themeNow.feedback.error
        )
        return
      }
      if (subLower === "status") {
        const res = await fetchSessionAnalysis(daemonSid)
        transcript.appendNotice(
          res.ok && res.report
            ? formatAnalysisSummaryText(res.report)
            : `Analysis status unavailable: ${res.error ?? "no report yet"}`,
          res.ok ? themeNow.text.secondary : themeNow.feedback.warning
        )
        return
      }
      transcript.appendNotice(
        "Usage: /analysis [on|off|run|neon|carbon|pin|fucked|fix|issue|status]",
        themeNow.feedback.warning
      )
      return
    }
    if (!trimmed.startsWith("/")) {
      const jarvisExec = getOrCreateTuiJarvisExecutor(process.cwd(), { persistDocsToDisk: true })
      if (jarvisExec.isEnabled()) {
        const jRes = await jarvisExec.handleUtterance(trimmed)
        if (jRes.intercepted) {
          const themeNow = ctx.getTheme()
          transcript.appendNotice(
            jRes.message,
            jRes.ok ? themeNow.text.secondary : themeNow.feedback.error
          )
          return
        }
      }
    }

    const activeOrFallback = ctx.getSession() ?? (await actions.createUnconnectedFallbackSession())
    const action = activeOrFallback.handleInput(trimmed)
    if (action.kind === "exit" || action.kind === "tui-mode") {
      await actions.handleSharedSlashAction(action, false)
      return
    }
    if (await actions.handleAuthAndModeAction(action)) return

    const session = ctx.getSession()
    const theme = ctx.getTheme()
    if (!session) {
      if (action.kind === "output") {
        if (action.backgroundEffect) {
          ctx.uiEffectRunner.runFireAndForget("slash-background", action.backgroundEffect)
        }
        if (await actions.handleOutputActionOverlays(action)) return
        if (action.switchedEffort) {
          ctx.setActiveEffort(action.switchedEffort)
          saveStoredPreferences({ reasoningEffort: action.switchedEffort })
        }
        if (ctx.isViewingEarnMode() && action.text.trim().length > 0) {
          ctx.appendEarnLocalNotice(action.text)
        } else {
          transcript.appendNotice(action.text, theme.text.secondary)
        }
        return
      }
      if (ctx.isViewingEarnMode() && action.kind === "prompt") {
        await ctx.submitEarnPrompt(action.prompt)
        return
      }
      transcript.appendNotice(
        cloudCapabilities.cloudEnabled
          ? "No inference endpoint connected yet. Run /login for OpenAgents Cloud or /mode local for local Psionic."
          : "No local Psionic server found. Run 'psionic-code setup' or 'psionic-code models install pq4a'.",
        theme.feedback.error
      )
      return
    }

    if (await actions.handleSharedSlashAction(action, false)) return
    if (action.kind === "clear") {
      session.getSubagentRegistry().clearAll()
      todoOverlay.sync()
      transcript.clearForNewSession()
      chrome.refreshAgentPanel()
      chrome.stopSpinner()
      chrome.updateChrome()
      return
    }
    if (action.kind === "output") {
      if (action.backgroundEffect) {
        ctx.uiEffectRunner.runFireAndForget("slash-background", action.backgroundEffect)
      }
      if (await actions.handleOutputActionOverlays(action)) return
      if (action.switchedEndpoint) {
        const sw = action.switchedEndpoint
        const isZeratulSwitch =
          sw.model.trim().toLowerCase() === "psionic/zeratul" ||
          sw.executionStrategy === "zeratul-crafted"
        if (
          isZeratulSwitch ||
          sw.provider === "psionic-local" ||
          sw.provider === "psionic-pq4a" ||
          sw.provider === "psionic-nemochonk" ||
          sw.provider === "psionic-glimmer"
        ) {
          const targetPort =
            sw.provider === "psionic-nemochonk"
              ? 8095
              : sw.provider === "psionic-glimmer"
                ? 8096
                : 8093
          let healthy = false
          try {
            const hRes = await fetch(`http://127.0.0.1:${targetPort}/health`, {
              signal: AbortSignal.timeout(500)
            })
            healthy = hRes.ok
          } catch {
            healthy = false
          }
          if (!healthy && session.ensureLocalPsionicPort) {
            const portModelLabel =
              targetPort === 8096
                ? "Muse Glimmer 1.5"
                : targetPort === 8095
                  ? "Mistral 5 Nano"
                  : isZeratulSwitch
                    ? "Zeratul (PQ4A + Zealot)"
                    : "PQ4A"
            await actions.runBusyTask(
              `Starting ${portModelLabel}…`,
              async () => {
                const [booted] = await Promise.all([
                  session.ensureLocalPsionicPort!(targetPort, {
                    onProgress: chrome.updateSpinnerVerb
                  }),
                  isZeratulSwitch
                    ? ensureZeratulStackReady({
                        autoDownload: true,
                        onProgress: chrome.updateSpinnerVerb
                      }).catch(() => undefined)
                    : Promise.resolve(undefined)
                ])
                if (!booted) return
                const bootedEndpoint = {
                  provider: isZeratulSwitch ? "psionic-local" : sw.provider,
                  protocol: "openai" as const,
                  baseUrl: booted.baseUrl,
                  model: isZeratulSwitch ? "psionic/zeratul" : booted.id,
                  ...(isZeratulSwitch
                    ? { executionStrategy: "zeratul-crafted" as const }
                    : {}),
                  ...(booted.contextWindowTokens !== undefined
                    ? { contextLimit: booted.contextWindowTokens }
                    : {})
                }
                session.setEndpoint(bootedEndpoint)
                saveStoredPreferences({
                  model: bootedEndpoint.model,
                  provider: bootedEndpoint.provider,
                  baseUrl: booted.baseUrl
                })
                await refreshSelection(ctx.getActiveMode())
                if (
                  session.getEndpoint().baseUrl !== bootedEndpoint.baseUrl ||
                  session.getEndpoint().model !== bootedEndpoint.model
                ) {
                  session.setEndpoint(bootedEndpoint)
                }
                const cleanLabel = booted.label.split(" · ")[0]?.trim() || booted.label
                transcript.appendNotice(
                  `Switched to ${cleanLabel}.`,
                  ctx.getTheme().feedback.success
                )
                session.prewarmPrefix()
                chrome.updateChrome()
              },
              { errorPrefix: `Failed to start ${portModelLabel}`, stopOnFinish: true }
            )
            return
          }
        }
        saveStoredPreferences({ model: sw.model, provider: sw.provider, baseUrl: sw.baseUrl })
        session.prewarmPrefix()
      }
      if (action.switchedSubagentModel !== undefined) {
        ctx.setActiveSubagentModel(
          action.switchedSubagentModel.length > 0 ? action.switchedSubagentModel : undefined
        )
        saveStoredPreferences({ subagentModel: action.switchedSubagentModel })
      }
      if (action.switchedSubagentEffort !== undefined) {
        saveStoredPreferences({ subagentEffort: action.switchedSubagentEffort })
      }
      if (action.switchedEffort) {
        ctx.setActiveEffort(action.switchedEffort)
        saveStoredPreferences({ reasoningEffort: action.switchedEffort })
      }
      if (ctx.isViewingEarnMode() && action.text.trim().length > 0) {
        ctx.appendEarnLocalNotice(action.text)
      } else {
        transcript.appendNotice(action.text, theme.text.secondary)
      }
      chrome.updateChrome()
      return
    }
    if (action.kind === "tbench") {
      transcript.appendUserMessage(action.rawCommand)
      ctx.setComposerBusy(true)
      chrome.startSpinner("Running Terminal-Bench…", false)
      try {
        const ctrl = await ensureTBenchController()
        const result = await ctrl.executeSlashCommand(action.rawCommand, {
          conversationId: session.getTranscriptSessionId(),
          progress: transcript.createTBenchProgressCallbacks()
        })
        chrome.updateChrome()
        if (result.kind === "error") {
          chrome.stopSpinner("Terminal-Bench command failed.", ctx.getTheme().feedback.error)
          transcript.appendNotice(result.error, ctx.getTheme().feedback.error)
          return
        }
        if (result.kind === "markdown") {
          chrome.stopSpinner()
          transcript.appendMarkdownBlock(result.markdown)
          return
        }
        chrome.stopSpinner()
        transcript.appendMarkdownBlock(result.headerMarkdown)
        releaseTurnGeneration(turnGen, { skipDrain: true })
        await runPrompt(result.agentPrompt, { displayUserText: false })
        if (!ctx.isClosing() && result.shouldAutoVerify && ctrl.getActiveSession() !== null) {
          const verifyGen = turnGuard.beginDispatch()
          if (verifyGen !== undefined) {
            ctx.setActiveTurnGeneration(verifyGen)
            turnGuard.markRunning(verifyGen)
            composer.syncComposerVisualState()
          }
          chrome.startSpinner(`Verifying ${result.task.slug}…`, false)
          try {
            const verified = await ctrl.verifyActiveSession(
              transcript.createTBenchProgressCallbacks()
            )
            chrome.stopSpinner()
            if (verified) transcript.appendMarkdownBlock(verified.markdown)
          } finally {
            if (verifyGen !== undefined) releaseTurnGeneration(verifyGen)
            chrome.updateChrome()
            input.focus()
            renderer.requestRender()
          }
        }
        return
      } finally {
        ctx.setComposerBusy(false)
        chrome.updateChrome()
        input.focus()
        renderer.requestRender()
      }
    }
    if (action.kind === "resume") {
      if (!action.selector) {
        overlayPickers.openResumePicker(false)
        return
      }
      const { importAtifFile, resolveAtifFilePath } = await import("../../chat/atif.ts")
      const atifFile = resolveAtifFilePath(action.selector, process.cwd())
      let loaded: LoadedSession | undefined
      if (atifFile) {
        try {
          loaded = importAtifFile(atifFile)
        } catch (error) {
          transcript.appendNotice(
            `Could not import ATIF trajectory ${atifFile}: ${errorToString(error)}`,
            theme.feedback.error
          )
          return
        }
      } else {
        loaded = loadSavedSession(action.selector, { cwd: process.cwd() })
      }
      if (!loaded) {
        transcript.appendNotice(
          `No saved session matched '${action.selector}'. Run /resume to open the interactive session picker.`,
          theme.feedback.warning
        )
        return
      }
      ctx.applyLoadedSession(loaded, Boolean(atifFile))
      return
    }
    if (action.kind === "fork") {
      const forkedWriter = createSessionTranscript({
        cwd: process.cwd(),
        endpoint: session.getEndpoint()
      })
      session.forkToTranscript(forkedWriter)
      todoOverlay.sync()
      transcript.sessionStore.setSessionId(session.getSessionId())
      transcript.appendNotice(
        forkedWriter
          ? `Forked session into ${forkedWriter.sessionId} (${forkedWriter.filePath}).`
          : "Forked session in memory.",
        theme.feedback.success
      )
      chrome.updateChrome()
      return
    }
    if (action.kind === "compact") {
      ctx.setComposerBusy(true)
      const compactAbort = new AbortController()
      ctx.setActiveAbort(compactAbort)
      chrome.startSpinner("Compacting conversation context…", true)
      try {
        const result = await uiEffectRunner.run(
          "session.compactHistory",
          session.compactHistoryWithDecision(action.focus, {
            driver: action.driver,
            signal: compactAbort.signal
          })
        )
        const th = ctx.getTheme()
        transcript.appendNotice(
          result.beforeMessages === 0
            ? result.summary
            : `Compacted ${result.beforeMessages} messages → ${result.afterMessages} (~${result.beforeTokens.toLocaleString("en-US")} → ~${result.afterTokens.toLocaleString("en-US")} est. tok)${result.usedModel ? "" : " [local summary]"}.\n\n${result.summary}`,
          result.beforeMessages === 0 ? th.text.secondary : th.feedback.success
        )
        chrome.stopSpinner()
        chrome.updateChrome()
      } finally {
        ctx.setActiveAbort(undefined)
        if (chrome.isSpinnerRunning()) chrome.stopSpinner()
        ctx.setComposerBusy(false)
        input.focus()
        renderer.requestRender()
      }
      return
    }
    if (action.kind === "checkpoint-save") {
      const { saveGitCheckpoint } =
        await import("@openagentsinc/agent/checkpoints/gitCheckpointer.ts")
      const saved = await saveGitCheckpoint({
        cwd: process.cwd(),
        checkpointId: action.label ?? `manual-${Date.now()}`
      })
      const th = ctx.getTheme()
      transcript.appendNotice(
        saved.ok
          ? `Saved git checkpoint '${saved.checkpointId}' (${saved.refName})`
          : `Checkpoint failed: ${saved.error ?? "unknown error"}`,
        saved.ok ? th.feedback.success : th.feedback.error
      )
      return
    }
    if (action.kind === "rewind") {
      if (action.ok && (action.rewoundTurns ?? 0) > 0 && action.mode !== "code-only")
        transcript.rebuildTranscriptFromSession()
      transcript.appendNotice(
        action.text,
        action.ok ? theme.feedback.success : theme.feedback.warning
      )
      chrome.updateChrome()
      return
    }
    if (action.kind === "checkpoint-undo") {
      const { listGitCheckpoints, restoreGitCheckpoint } =
        await import("@openagentsinc/agent/checkpoints/gitCheckpointer.ts")
      const targetCwd = session.getCwd()
      const targetId = action.checkpointId ?? (await listGitCheckpoints(targetCwd))[0]?.checkpointId
      if (!targetId) {
        transcript.appendNotice(
          "No turn snapshots or git checkpoints available to rewind.",
          ctx.getTheme().feedback.warning
        )
        return
      }
      const restored = await restoreGitCheckpoint({ cwd: targetCwd, checkpointId: targetId })
      const th = ctx.getTheme()
      if (restored.ok) {
        session.getFileStateCache().clear()
        transcript.appendNotice(
          `Restored workspace to git checkpoint '${restored.checkpointId}'.`,
          th.feedback.success
        )
        chrome.updateChrome()
      } else {
        transcript.appendNotice(
          `Rewind failed: ${restored.error ?? "unknown error"}`,
          th.feedback.error
        )
      }
      return
    }
    if (action.kind === "trust-changed") {
      mcpManager.setWorkspaceTrusted(action.trusted)
      session.setDynamicTools(mcpManager.getWorkspaceTools())
      transcript.appendNotice(
        action.text,
        action.trusted ? theme.feedback.success : theme.feedback.warning
      )
      return
    }
    if (action.kind === "mcp") {
      if (action.action === "status" && action.interactive) {
        await wave3Modals.openModalAsync("mcp")
        return
      }
      if (action.action === "refresh") {
        mcpManager.refreshDiscovery()
        transcript.appendNotice(mcpManager.formatStatus(), theme.text.secondary)
        return
      }
      if (action.action === "status") {
        transcript.appendNotice(mcpManager.formatStatus(), theme.text.secondary)
        return
      }
      if (action.action === "disconnect") {
        const target = action.target ?? "all"
        if (target === "all") {
          mcpManager.disconnectAll()
          session.setDynamicTools([])
          transcript.appendNotice("Disconnected all MCP servers.", theme.feedback.info)
        } else {
          const ok = mcpManager.disconnectServer(target)
          session.setDynamicTools(mcpManager.getWorkspaceTools())
          transcript.appendNotice(
            ok ? `Disconnected MCP server '${target}'.` : `Unknown MCP server '${target}'.`,
            ok ? theme.feedback.info : theme.feedback.warning
          )
        }
        return
      }
      if (action.action === "connect") {
        const target = action.target ?? "all"
        await actions.runBusyTask(
          `Connecting MCP (${target})…`,
          async () => {
            const targets =
              target === "all"
                ? mcpManager
                    .listServers()
                    .filter((s) => !s.spec.disabled)
                    .map((s) => s.spec.name)
                : [target]
            if (targets.length === 0) {
              transcript.appendNotice(
                "No enabled MCP servers discovered. Add `.mcp.json` or `~/.openagents/psionic-code/mcp.json`.",
                ctx.getTheme().feedback.warning
              )
            } else {
              const results: Array<string> = []
              for (const serverName of targets) {
                chrome.updateSpinnerVerb(`Connecting MCP '${serverName}'…`)
                results.push((await mcpManager.connectServer(serverName)).message)
              }
              session.setDynamicTools(mcpManager.getWorkspaceTools())
              transcript.appendNotice(results.join("\n"), ctx.getTheme().feedback.success)
            }
          },
          { stopOnFinish: true }
        )
        return
      }
    }
    if (action.kind === "boot-local-psionic") {
      const isZeratulBoot =
        action.option.id.trim().toLowerCase() === "psionic/zeratul" ||
        action.option.executionStrategy === "zeratul-crafted"
      const bootLabel = isZeratulBoot ? "Zeratul (PQ4A + Zealot)" : action.spec.label
      await actions.runBusyTask(
        `Booting ${bootLabel}…`,
        async () => {
          if (!session.bootLocalPsionicModel) {
            throw new Error("Local Psionic sidecar launcher is unavailable in this session.")
          }
          const [booted] = await Promise.all([
            session.bootLocalPsionicModel(action.spec, {
              onProgress: chrome.updateSpinnerVerb
            }),
            isZeratulBoot
              ? ensureZeratulStackReady({
                  autoDownload: true,
                  onProgress: chrome.updateSpinnerVerb
                }).catch(() => undefined)
              : Promise.resolve(undefined)
          ])
          const bootedEndpoint = {
            provider: isZeratulBoot ? "psionic-local" : booted.provider,
            protocol: "openai" as const,
            baseUrl: booted.baseUrl,
            model: isZeratulBoot ? "psionic/zeratul" : booted.model,
            ...(isZeratulBoot ? { executionStrategy: "zeratul-crafted" as const } : {}),
            ...(booted.contextWindowTokens !== undefined
              ? { contextLimit: booted.contextWindowTokens }
              : {})
          }
          session.setEndpoint(bootedEndpoint)
          saveStoredPreferences({
            model: bootedEndpoint.model,
            provider: bootedEndpoint.provider,
            baseUrl: bootedEndpoint.baseUrl
          })
          await refreshSelection(ctx.getActiveMode())
          if (
            session.getEndpoint().baseUrl !== bootedEndpoint.baseUrl ||
            session.getEndpoint().model !== bootedEndpoint.model
          ) {
            session.setEndpoint(bootedEndpoint)
          }
          transcript.appendNotice(
            `Started & switched to ${bootLabel} (${booted.baseUrl}).`,
            ctx.getTheme().feedback.success
          )
          session.prewarmPrefix()
          chrome.updateChrome()
        },
        { errorPrefix: `Failed to boot ${bootLabel}`, stopOnFinish: true }
      )
      return
    }
    if (action.kind === "rsi-cloud-action") {
      await actions.runBusyTask(
        `Calling OpenAgents Cloud RSI (${action.verb})…`,
        async () => {
          const { invokeOpenAgentsRsiAction } = await import("../../chat/rsiMode.ts")
          const rsiInput: Record<string, unknown> = { workspaceDir: process.cwd() }
          if (action.loopRef) rsiInput["loopId"] = action.loopRef
          if (action.capUsdMicros !== undefined)
            rsiInput["monthlyCapUsdMicros"] = action.capUsdMicros
          const res = await invokeOpenAgentsRsiAction({
            verb: action.verb,
            input: rsiInput,
            auth: session.getCloudAuth()
          })
          const th = ctx.getTheme()
          transcript.appendNotice(
            res.ok
              ? `Cloud RSI (${res.action}):\n${JSON.stringify(res.result, null, 2)}`
              : `Cloud RSI (${res.action}) failed: ${res.error}`,
            res.ok ? th.feedback.success : th.feedback.error
          )
          chrome.updateChrome()
        },
        { stopOnFinish: true }
      )
      return
    }
    if (action.kind === "skill-fork") {
      ctx.setComposerBusy(true)
      const skillAbort = new AbortController()
      ctx.setActiveAbort(skillAbort)
      chrome.startSpinner(`Running forked skill /${action.skillName}…`, true)
      try {
        const res = await uiEffectRunner.run(
          `skill.fork:${action.skillName}`,
          session.runForkedSkill(action.skillName, action.args, {
            signal: skillAbort.signal,
            onProgress: (detail) => chrome.updateSpinnerVerb(`/${action.skillName} · ${detail}`)
          })
        )
        const th = ctx.getTheme()
        transcript.appendNotice(res.content, res.ok ? th.text.primary : th.feedback.error)
        chrome.stopSpinner()
      } finally {
        ctx.setActiveAbort(undefined)
        if (chrome.isSpinnerRunning()) chrome.stopSpinner()
        ctx.setComposerBusy(false)
        chrome.updateChrome()
        input.focus()
        renderer.requestRender()
      }
      return
    }
    let effectiveActionPrompt =
      action.kind === "prompt" || action.kind === "goal-run" || action.kind === "rsi-run"
        ? action.prompt
        : ""
    if (action.kind === "goal-run" || action.kind === "rsi-run") {
      transcript.appendNotice(action.notice, theme.feedback.info)
      if (
        action.kind === "rsi-run" &&
        action.loop &&
        action.loop.mode === "local" &&
        action.loop.shiftCount === 0
      ) {
        const { isInferenceOptimizationLoop, materializeRsiInferenceTheoryGate } =
          await import("../../chat/rsiMode.ts")
        if (isInferenceOptimizationLoop(action.loop)) {
          const ep = session.getEndpoint()
          const gated = await materializeRsiInferenceTheoryGate({
            loop: action.loop,
            cwd: session.getCwd(),
            baseUrl: ep.provider.startsWith("psionic") ? ep.baseUrl : undefined
          })
          effectiveActionPrompt = gated.prompt
          const th = ctx.getTheme()
          if (gated.report.warning) {
            transcript.appendNotice(gated.report.warning, th.feedback.warning)
          } else if (gated.loop.ceilingTokPerSec !== undefined) {
            transcript.appendNotice(
              `Wrote THEORY.md (${gated.loop.pctOfCeiling?.toFixed(1) ?? "0.0"}% of ${gated.loop.ceilingTokPerSec.toFixed(1)} tok/s ceiling).`,
              th.feedback.info
            )
          }
        }
      }
      chrome.updateChrome()
    }
    if (action.kind !== "prompt" && action.kind !== "goal-run" && action.kind !== "rsi-run") return

    if (ctx.isViewingEarnMode() && action.kind === "prompt") {
      await ctx.submitEarnPrompt(effectiveActionPrompt)
      return
    }

    const viewingSubagentId = ctx.getViewingSubagentId()
    if (viewingSubagentId !== undefined) {
      const registry = session.getSubagentRegistry()
      const targetRecord = registry.get(viewingSubagentId)
      if (targetRecord) {
        if (targetRecord.status === "running") {
          chrome.stopSpinner(
            "Subagent is still running. Press x in the panel to stop it.",
            ctx.getTheme().feedback.warning
          )
          return
        }
        if (!session.sendSubagentFollowUp) {
          chrome.stopSpinner(
            "Subagent follow-up is unavailable on remote sessions.",
            ctx.getTheme().feedback.warning
          )
          return
        }
        ctx.setComposerBusy(true)
        const followUpAbort = new AbortController()
        ctx.setActiveAbort(followUpAbort)
        chrome.startSpinner(`Messaging ${targetRecord.subagentType} subagent…`, true)
        try {
          await uiEffectRunner.run(
            `subagent.followUp:${targetRecord.id}`,
            session.sendSubagentFollowUp(targetRecord.id, effectiveActionPrompt, {
              signal: followUpAbort.signal,
              onProgress: (detail) => chrome.updateSpinnerVerb(`Subagent · ${detail}`)
            })
          )
          chrome.stopSpinner()
        } finally {
          ctx.setActiveAbort(undefined)
          if (chrome.isSpinnerRunning()) chrome.stopSpinner()
          ctx.setComposerBusy(false)
          input.focus()
          renderer.requestRender()
        }
        return
      }
    }

    if (
      action.kind !== "goal-run" &&
      action.kind !== "rsi-run" &&
      opts?.displayUserText !== false
    ) {
      transcript.appendUserMessage(
        typeof opts?.displayUserText === "string" ? opts.displayUserText : effectiveActionPrompt
      )
    }

    todoOverlay.onTurnStarted()
    const { ChatTurnEvent } = await import("../../chat/provider.ts")
    let nextLoopPrompt: string | undefined = effectiveActionPrompt
    let anyTurnInterrupted = false
    while (nextLoopPrompt !== undefined && !ctx.isClosing()) {
      if (steerController.isGenerationSteered(turnGen)) {
        anyTurnInterrupted = true
        break
      }
      const promptToSend = nextLoopPrompt
      nextLoopPrompt = undefined
      const turnStartedAt = Date.now()
      const statsBefore = session.getStats()
      let wasInterrupted = false
      let hadError = false
      let turnFinalText = ""

      ctx.setComposerBusy(true)
      const turnIndex = ctx.incrementTurnCounter()
      const turnAbort = new AbortController()
      ctx.setActiveAbort(turnAbort)
      const signal = turnAbort.signal
      ctx.setActiveTurnReceivedFirstToken(false)
      ctx.setActiveTurnStreamTokens(0)
      let lastLiveChromeRefreshAt = 0
      const maybeRefreshLiveChrome = (now: number): void => {
        if (now - lastLiveChromeRefreshAt >= 1_000) {
          lastLiveChromeRefreshAt = now
          chrome.updateChrome()
        }
      }
      chrome.stalledRetryTracker.startTurn(turnStartedAt)
      terminalTitle.setState("busy")
      tabProgress.setIndeterminate()
      const activeEp = session.getEndpoint()
      const isLocalTurnModel =
        activeEp.provider === "psionic-qwen4" ||
        activeEp.provider === "psionic-nemochonk" ||
        activeEp.provider === "psionic-glimmer" ||
        activeEp.model.startsWith("local/")
      const localModelDisplay =
        activeEp.model === "local/muse-glimmer-1.5"
          ? "Muse Glimmer 1.5"
          : activeEp.model === "local/mistral-5-nano"
            ? "Mistral 5 Nano"
            : activeEp.model === "local/pq4a"
              ? "PQ4A"
              : activeEp.model
      const initialVerb =
        session.getGoalStore().getGoal()?.status === "active"
          ? "Pursuing goal…"
          : isLocalTurnModel
            ? `Preparing ${localModelDisplay}…`
            : "Working…"
      clearIdlePrewarmTimers(false)
      chrome.startSpinner(initialVerb, true)

      if (isLocalTurnModel && session.ensureLocalPsionicPort) {
        const localPort =
          activeEp.provider === "psionic-nemochonk" || activeEp.model === "local/mistral-5-nano"
            ? 8095
            : activeEp.provider === "psionic-glimmer" || activeEp.model === "local/muse-glimmer-1.5"
              ? 8096
              : 8093
        let localHealthy = false
        try {
          const hRes = await fetch(`http://127.0.0.1:${localPort}/health`, {
            signal: AbortSignal.timeout(400)
          })
          localHealthy = hRes.ok
        } catch {
          localHealthy = false
        }
        if (!localHealthy && !signal.aborted) {
          chrome.updateSpinnerVerb(`Starting ${localModelDisplay}…`)
          chrome.renderSpinnerFrame()
          renderer.requestRender()
          try {
            await session.ensureLocalPsionicPort(localPort, {
              onProgress: (msg) => {
                chrome.updateSpinnerVerb(msg)
                chrome.renderSpinnerFrame()
                renderer.requestRender()
              }
            })
          } catch {
            // Fall through so streamTurn surfaces the structured provider error
          }
        }
      }

      const liveTurn = transcript.beginLiveTurn(turnIndex, promptToSend)
      const toolRawArgsMap = new Map<string, string>()
      const draftToolCalls = new Map<number, string>()
      let enteredResponse = false
      let hadToolError = false
      const turnEditedFiles: Array<string> = []
      const turnToolNames: Array<string> = []

      const requestToolApprovalStructured = (
        request: ToolApprovalRequest
      ): Promise<StructuredToolApprovalDecision> => {
        approvalQueue.setComposerText(input.plainText)
        const promise = approvalQueue.enqueueStructured(request)
        const current = approvalQueue.getCurrent()
        if (current) {
          terminalTitle.setState("waiting-approval", { toolName: current.request.toolName })
          tabProgress.setPaused()
          desktopNotifier.notifyApprovalNeeded(current.request.toolName)
          chrome.stopSpinner(
            `Awaiting approval (${approvalQueue.size} pending) · ${current.request.toolName}`,
            ctx.getTheme().feedback.warning
          )
        }
        return promise
      }

      const finalizeReasoningSnapshot = (trimmedText: string, writeToBlock: boolean): void => {
        liveTurn.setLiveState({ finalizedReasoningSnapshot: trimmedText })
        if (writeToBlock) liveTurn.ensureThinkingBlock().setContent(trimmedText)
        liveTurn.finalizeThinkingHeader()
        liveTurn.setLiveState({
          finalizedReasoningElapsedMs: liveTurn.getLiveState().currentRoundReasoningElapsedMs
        })
      }

      try {
        await uiEffectRunner.run(
          `session.streamTurn:${turnIndex}`,
          session
            .streamTurn(promptToSend, {
              signal,
              onApprovalRequest: requestToolApprovalStructured,
              images:
                promptToSend === action.prompt && opts?.images && opts.images.length > 0
                  ? opts.images
                  : undefined
            })
            .pipe(
              Stream.runForEach((event) =>
                Effect.sync(() => {
                  ChatTurnEvent.match(event, {
                    ReasoningDelta: ({ text }) => {
                      const now = Date.now(),
                        st = liveTurn.getLiveState()
                      ctx.setActiveTurnReceivedFirstToken(true)
                      ctx.setActiveTurnStreamTokens(
                        ctx.getActiveTurnStreamTokens() + Math.max(1, Math.round(text.length / 4))
                      )
                      chrome.stalledRetryTracker.recordStreamActivity(now)
                      const firstChunk = st.reasoningStartedAt === undefined
                      if (firstChunk) {
                        liveTurn.setLiveState({ reasoningStartedAt: now })
                        chrome.updateSpinnerVerb("Thinking…")
                      }
                      if (transcript.getShowThinking()) liveTurn.ensureThinkingBlock()
                      liveTurn.recordThinkingDelta(text)
                      liveTurn.setLiveState({
                        accumulatedReasoning: st.accumulatedReasoning + text,
                        reasoningDirty: true
                      })
                      liveTurn.throughputTracker.recordChunk(text.length, now)
                      maybeRefreshLiveChrome(now)
                      liveTurn.scheduleStreamFlush(text.length, firstChunk)
                    },
                    Delta: ({ text }) => {
                      const now = Date.now(),
                        st = liveTurn.getLiveState()
                      ctx.setActiveTurnReceivedFirstToken(true)
                      ctx.setActiveTurnStreamTokens(
                        ctx.getActiveTurnStreamTokens() + Math.max(1, Math.round(text.length / 4))
                      )
                      chrome.stalledRetryTracker.recordStreamActivity(now)
                      const firstReplyChunk = !enteredResponse
                      if (firstReplyChunk) {
                        enteredResponse = true
                        liveTurn.flushStreamBuffers()
                        liveTurn.finalizeThinkingHeader()
                        chrome.updateSpinnerVerb("Streaming…")
                      }
                      liveTurn.ensureReplyBlock()
                      liveTurn.recordProseDelta(text)
                      liveTurn.setLiveState({
                        accumulated: st.accumulated + text,
                        replyDirty: true
                      })
                      liveTurn.throughputTracker.recordChunk(text.length, now)
                      maybeRefreshLiveChrome(now)
                      liveTurn.scheduleStreamFlush(text.length, firstReplyChunk)
                    },
                    ToolCallDraft: ({ index, name, deltaChars }) => {
                      const now = Date.now()
                      ctx.setActiveTurnReceivedFirstToken(true)
                      ctx.setActiveTurnStreamTokens(
                        ctx.getActiveTurnStreamTokens() + Math.max(1, Math.round(deltaChars / 4))
                      )
                      chrome.stalledRetryTracker.recordStreamActivity(now)
                      liveTurn.flushStreamBuffers()
                      liveTurn.finalizeThinkingHeader()
                      const md = liveTurn.getLiveMarkdown()
                      if (md && md.streaming) md.streaming = false
                      const isNewCall = !draftToolCalls.has(index)
                      draftToolCalls.set(index, name)
                      liveTurn.throughputTracker.recordChunk(deltaChars, now)
                      if (isNewCall) {
                        const count = draftToolCalls.size
                        const allSame = count > 1 && new Set(draftToolCalls.values()).size === 1
                        chrome.updateSpinnerVerb(
                          count === 1
                            ? name === "agent"
                              ? "Preparing subagent delegation…"
                              : `Preparing ${name}…`
                            : allSame && name === "agent"
                              ? `Preparing ${count} subagent delegations…`
                              : `Preparing ${count} tool calls…`
                        )
                      }
                      liveTurn.updateLiveMetrics(now)
                      renderer.requestRender()
                    },
                    ToolCallReady: () => {
                      chrome.stalledRetryTracker.recordStreamActivity(Date.now())
                    },
                    ToolCallStart: ({ id, name, summary, rawArgs }) => {
                      chrome.stalledRetryTracker.recordStreamActivity(Date.now())
                      ctx.setActiveTurnReceivedFirstToken(true)
                      enteredResponse = false
                      draftToolCalls.clear()
                      liveTurn.resetRoundBlocksForNextStep()
                      if (rawArgs !== undefined) toolRawArgsMap.set(id, rawArgs)
                      const startedInput = liveTurn.liveToolManager.startTool(
                        { id, name, summary, rawArgs },
                        {
                          renderer,
                          turnContent: liveTurn.turnContent,
                          getContext: transcript.buildToolRenderContext,
                          onGroupChange: () => {
                            if (!ctx.isClosing()) renderer.requestRender()
                          }
                        }
                      )
                      liveTurn.recordToolPart(startedInput)
                      const running = liveTurn.liveToolManager.getRunningCount()
                      chrome.stalledRetryTracker.setActiveToolsCount(running)
                      if (running > 0) transcript.blinkController.start()
                      chrome.updateSpinnerVerb(
                        name === "agent" ? "Delegating to subagent…" : `Running ${name}…`
                      )
                      chrome.updateChrome()
                      renderer.requestRender()
                    },
                    ToolCallProgress: (ev) => {
                      chrome.stalledRetryTracker.recordStreamActivity(Date.now())
                      const ext = ev as unknown as {
                        readonly id: string
                        readonly name: string
                        readonly detail: string
                        readonly chunk?: string | undefined
                        readonly stream?: "stdout" | "stderr" | undefined
                        readonly stdout?: string | undefined
                        readonly stderr?: string | undefined
                        readonly progressPercent?: number | undefined
                        readonly elapsedMs?: number | undefined
                        readonly timeoutMs?: number | undefined
                        readonly totalBytes?: number | undefined
                        readonly totalLines?: number | undefined
                      }
                      const updatedInput = liveTurn.liveToolManager.updateProgress(ext, {
                        renderer,
                        getContext: transcript.buildToolRenderContext
                      })
                      if (updatedInput) liveTurn.recordToolPart(updatedInput)
                      if (ext.name === "agent") chrome.updateSpinnerVerb(`Subagent · ${ext.detail}`)
                      renderer.requestRender()
                    },
                    SystemOneNotice: ({ component, summary, latencyMs, fallback }) => {
                      chrome.stalledRetryTracker.recordStreamActivity(Date.now())
                      if (component === "round_discard") {
                        enteredResponse = false
                        draftToolCalls.clear()
                        liveTurn.discardCurrentRoundBlocks()
                        renderer.requestRender()
                        return
                      }
                      if (component === "round_advance") {
                        enteredResponse = false
                        draftToolCalls.clear()
                        liveTurn.resetRoundBlocksForNextStep()
                        renderer.requestRender()
                        return
                      }
                      const retrySpec = parseRetryCountdownNotice(summary)
                      if (retrySpec) {
                        chrome.stalledRetryTracker.scheduleRetry(retrySpec)
                        chrome.renderSpinnerFrame()
                        return
                      }
                      const parsedZeratul = parseZeratulSystemOneNotice(
                        component,
                        summary,
                        latencyMs,
                        fallback
                      )
                      if (parsedZeratul.handled) {
                        const th = ctx.getTheme()
                        if (parsedZeratul.hudPatch) {
                          chrome.updateZeratulHud(parsedZeratul.hudPatch)
                          if (parsedZeratul.hudPatch.sessionGaCostUsd !== undefined) {
                            session.recordSessionGaCostUsd?.(
                              parsedZeratul.hudPatch.sessionGaCostUsd
                            )
                          }
                          chrome.updateChrome()
                        }
                        if (parsedZeratul.promptDetail) {
                          liveTurn.attachPromptDetail?.(parsedZeratul.promptDetail)
                        }
                        if (parsedZeratul.streamLine) {
                          const lineColor =
                            parsedZeratul.tone === "accent"
                              ? th.text.accent
                              : parsedZeratul.tone === "success"
                                ? th.feedback.success
                                : parsedZeratul.tone === "warning"
                                  ? th.feedback.warning
                                  : parsedZeratul.tone === "error"
                                    ? th.feedback.error
                                    : parsedZeratul.tone === "subtle"
                                      ? th.text.subtle
                                      : th.text.muted
                          liveTurn.appendTurnNotice(parsedZeratul.streamLine, lineColor)
                        }
                        if (parsedZeratul.spinnerVerb) {
                          chrome.updateSpinnerVerb(parsedZeratul.spinnerVerb)
                          chrome.renderSpinnerFrame()
                        }
                        renderer.requestRender()
                        return
                      }
                      if (component === "turn_briefing") {
                        if (summary.trim().length > 0) {
                          liveTurn.attachPromptDetail?.(summary.trim())
                        }
                        return
                      }
                      if (
                        component === "engine_status" ||
                        (!fallback &&
                          (component === "health_generate" ||
                            component === "compaction" ||
                            component === "ttsr" ||
                            component === "monitor"))
                      ) {
                        if (summary.trim().length > 0) {
                          chrome.updateSpinnerVerb(summary.trim())
                          chrome.renderSpinnerFrame()
                          chrome.updateChrome()
                          renderer.requestRender()
                        }
                        return
                      }
                      if (summary.trim().length > 0) {
                        liveTurn.appendTurnNotice(summary, ctx.getTheme().text.muted)
                        renderer.requestRender()
                      }
                    },
                    ToolCallResult: (ev) => {
                      chrome.stalledRetryTracker.recordStreamActivity(Date.now())
                      const ext = ev as unknown as {
                        readonly id: string
                        readonly name: string
                        readonly summary: string
                        readonly preview: string
                        readonly ok: boolean
                        readonly durationMs: number
                        readonly fullOutput?: string | undefined
                        readonly stdout?: string | undefined
                        readonly stderr?: string | undefined
                        readonly exitCode?: number | undefined
                        readonly totalBytes?: number | undefined
                        readonly totalLines?: number | undefined
                        readonly persistedDiff?: PersistedToolDiffMetadata | undefined
                      }
                      const finishedInput = liveTurn.liveToolManager.finishTool(
                        { ...ext, rawArgs: toolRawArgsMap.get(ext.id) },
                        {
                          renderer,
                          turnContent: liveTurn.turnContent,
                          getContext: transcript.buildToolRenderContext
                        }
                      )
                      liveTurn.recordToolPart(finishedInput)
                      turnToolNames.push(ext.name)
                      if (!ext.ok) hadToolError = true
                      if (ext.persistedDiff?.filePath)
                        turnEditedFiles.push(ext.persistedDiff.filePath)
                      const stillRunning = liveTurn.liveToolManager.getRunningCount()
                      chrome.stalledRetryTracker.setActiveToolsCount(stillRunning)
                      if (stillRunning === 0) transcript.blinkController.stop()
                      chrome.updateSpinnerVerb("Working…")
                      chrome.updateChrome()
                      renderer.requestRender()
                    },
                    Done: ({ text, reasoning, metrics, capabilityProvenance }) => {
                      liveTurn.clearStreamFlushTimer()
                      draftToolCalls.clear()
                      transcript.blinkController.stop()
                      chrome.stalledRetryTracker.reset()
                      const st = liveTurn.getLiveState()
                      if (
                        transcript.getShowThinking() &&
                        reasoning.length > 0 &&
                        (st.accumulatedReasoning.length > 0 ||
                          (!liveTurn.getThinkingBlock() &&
                            liveTurn.preToolSteps.length === 0 &&
                            liveTurn.liveToolManager.getCompletedInputs().length === 0))
                      ) {
                        liveTurn.setLiveState({ accumulatedReasoning: reasoning })
                        finalizeReasoningSnapshot(reasoning.trim(), true)
                      } else if (st.accumulatedReasoning.trim().length > 0) {
                        finalizeReasoningSnapshot(st.accumulatedReasoning.trim(), false)
                      }
                      turnFinalText = text
                      liveTurn.setLiveState({ accumulated: text, turnFinalText: text })
                      const md = liveTurn.ensureReplyBlock()
                      const displayFinal = prepareMarkdownForDisplay(text)
                      md.content = displayFinal.length > 0 ? displayFinal : "(empty response)"
                      md.streaming = false
                      if (metrics) {
                        liveTurn.setLiveState({ finalizedMetricsSnapshot: metrics })
                        liveTurn.metricsText.content = ctx.getShowTokenSpeed()
                          ? formatTurnMetrics(metrics)
                          : ""
                      }
                      const doneState = liveTurn.getLiveState()
                      liveTurn.finalizeTurnItem({
                        reasoning: doneState.finalizedReasoningSnapshot,
                        reasoningElapsedMs: doneState.finalizedReasoningElapsedMs,
                        preToolSteps:
                          liveTurn.preToolSteps.length > 0 ? [...liveTurn.preToolSteps] : undefined,
                        tools: liveTurn.liveToolManager.getCompletedInputs(),
                        reply: turnFinalText,
                        metrics
                      })
                      terminalTitle.setState("idle")
                      tabProgress.clear()
                      desktopNotifier.notifyTurnComplete(Date.now() - turnStartedAt)
                      const rawTurnProvenance =
                        capabilityProvenance && capabilityProvenance.length > 0
                          ? capabilityProvenance
                          : (session.getLastTurnCapabilityProvenance?.() ?? [])
                      const turnProvenance =
                        sanitizeCapabilityProvenanceList(rawTurnProvenance) ?? []
                      chrome.setProvenancePills(turnProvenance)
                      if (turnProvenance.length > 0) {
                        splitFooter.emitProvenancePills(turnProvenance)
                      }
                      chrome.stopSpinner()
                      chrome.updateChrome()
                      void composer.ghostController
                        .requestNextPrompt(
                          {
                            lastUserPrompt: promptToSend,
                            lastAssistantResponse: turnFinalText,
                            editedFiles: turnEditedFiles,
                            toolNames: turnToolNames,
                            hadToolError
                          },
                          { currentInput: input.plainText, isStreaming: false }
                        )
                        .catch(() => {})
                    }
                  })
                })
              )
            )
        )
      } catch (error) {
        liveTurn.clearStreamFlushTimer()
        draftToolCalls.clear()
        transcript.blinkController.stop()
        chrome.stalledRetryTracker.reset()
        if (ctx.isClosing()) {
          wasInterrupted = true
          break
        }
        const st = liveTurn.getLiveState()
        const th = ctx.getTheme()
        const isEmptyTurn =
          transcript.sessionStore.isTurnEmpty(liveTurn.turnItemId) &&
          st.accumulated.length === 0 &&
          st.accumulatedReasoning.length === 0 &&
          liveTurn.preToolSteps.length === 0 &&
          liveTurn.liveToolManager.getCompletedInputs().length === 0
        if (signal.aborted) {
          wasInterrupted = true
          terminalTitle.setState("idle")
          tabProgress.clear()
          const wasSteered = steerController.isGenerationSteered(turnGen)
          if (wasSteered) {
            if (!ctx.getActiveTurnReceivedFirstToken() && isEmptyTurn) {
              liveTurn.removeTurnItem()
            } else {
              if (liveTurn.getThinkingBlock() && st.accumulatedReasoning.length > 0)
                finalizeReasoningSnapshot(st.accumulatedReasoning.trim(), true)
              const md = liveTurn.ensureReplyBlock()
              turnFinalText =
                st.accumulated.length > 0 ? `${st.accumulated}\n\n_[steered]_` : "_[steered]_"
              liveTurn.setLiveState({ turnFinalText })
              md.content = prepareMarkdownForDisplay(turnFinalText)
              md.streaming = false
              liveTurn.interruptTurnItem(turnFinalText)
            }
            chrome.stopSpinner("Steering…", th.text.accent)
          } else if (
            !ctx.getActiveTurnReceivedFirstToken() &&
            isEmptyTurn &&
            composer.restorePreTtftSnapshot()
          ) {
            liveTurn.removeTurnItem()
            chrome.stopSpinner("Cancelled before first token — prompt restored.", th.feedback.info)
            chrome.pushToast({
              key: "pre-ttft-restore",
              tier: "info",
              message: "Cancelled before first token — prompt restored to composer."
            })
          } else {
            if (liveTurn.getThinkingBlock() && st.accumulatedReasoning.length > 0)
              finalizeReasoningSnapshot(st.accumulatedReasoning.trim(), true)
            const md = liveTurn.ensureReplyBlock()
            turnFinalText =
              st.accumulated.length > 0 ? `${st.accumulated}\n\n_[cancelled]_` : "_[cancelled]_"
            liveTurn.setLiveState({ turnFinalText })
            md.content = prepareMarkdownForDisplay(turnFinalText)
            md.streaming = false
            liveTurn.interruptTurnItem(turnFinalText)
            chrome.stopSpinner("Interrupted.", th.feedback.warning)
          }
          chrome.updateChrome()
        } else {
          hadError = true
          terminalTitle.setState("error")
          tabProgress.setError()
          if (isEmptyTurn) {
            liveTurn.removeTurnItem()
          } else {
            if (liveTurn.getThinkingBlock() && st.accumulatedReasoning.length > 0)
              finalizeReasoningSnapshot(st.accumulatedReasoning.trim(), false)
            const rb = liveTurn.getReplyBox()
            if (rb && st.accumulated.length === 0) evictChildFromContainer(liveTurn.turnContent, rb)
            turnFinalText = st.accumulated
            liveTurn.setLiveState({ turnFinalText })
            liveTurn.failTurnItem()
          }
          transcript.appendNotice(`Error: ${errorToString(error)}`, th.feedback.error)
          chrome.stopSpinner("Turn failed.", th.feedback.error)
          chrome.updateChrome()
        }
      } finally {
        liveTurn.dispose()
        chrome.stalledRetryTracker.reset()
        ctx.setActiveAbort(undefined)
        ctx.setActiveTurnStreamTokens(0)
        todoOverlay.onTurnSettled()
        if (chrome.isSpinnerRunning()) chrome.stopSpinner()
        if (!ctx.isClosing()) ctx.refreshGitBranchAsync()
      }

      if (ctx.isClosing()) break
      if (steerController.isGenerationSteered(turnGen) || steerController.hasPending()) {
        anyTurnInterrupted = true
        break
      }
      if (hadError) {
        if (session.getGoalStore().getGoal()?.status === "active") {
          session.getGoalStore().setStatus("blocked")
          chrome.updateChrome()
        }
        break
      }

      const statsAfter = session.getStats()
      const tokensDelta =
        statsAfter.totalInputTokens +
        statsAfter.totalOutputTokens -
        (statsBefore.totalInputTokens + statsBefore.totalOutputTokens)
      if (wasInterrupted) anyTurnInterrupted = true
      const continuation = session.evaluatePostTurnContinuation({
        tokensDelta,
        elapsedSeconds: Math.max(0, Math.round((Date.now() - turnStartedAt) / 1000)),
        emptyResponse: turnFinalText.trim().length === 0,
        wasInterrupted
      })
      chrome.updateChrome()
      const th = ctx.getTheme()

      if (continuation.kind === "goal-continuation") {
        transcript.appendNotice(
          `Goal continuation #${continuation.goal.continuationTurns} · ${continuation.goal.tokensUsed.toLocaleString("en-US")} tok (esc to pause)`,
          th.text.muted
        )
        nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "goal-budget-wrapup") {
        transcript.appendNotice("Goal reached token budget — wrapping up…", th.feedback.warning)
        nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "rsi-continuation") {
        transcript.appendNotice(
          `RSI Shift #${continuation.loop.shiftCount + 1} (${continuation.loop.loopId} · ${continuation.loop.tokensUsed.toLocaleString("en-US")} tok · esc to pause)`,
          th.text.muted
        )
        nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "rsi-budget-wrapup") {
        transcript.appendNotice(
          "RSI reached shift/token budget — wrapping up…",
          th.feedback.warning
        )
        nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "persistent-followup") {
        transcript.appendNotice(
          "Persistent mode follow-up — closing remaining open todos…",
          th.text.muted
        )
        nextLoopPrompt = continuation.prompt
      } else if (
        (session.getGoalStore().getGoal() || session.getRsiStore().getLoop()) &&
        continuation.reason !== "Turn finished."
      ) {
        transcript.appendNotice(continuation.reason, th.feedback.info)
      }
    }

    return { wasInterrupted: anyTurnInterrupted }
  }

  const runPrompt = async (raw: string, opts?: RunPromptOptions): Promise<void> => {
    const trimmed = raw.trim()
    if (trimmed.length === 0) return
    const handleBusySubmission = async (): Promise<void> => {
      const actions = getActions()
      if (isSafeImmediateSlashCommand(trimmed, ctx.getSession()?.getSlashCommandDescriptors())) {
        await actions.executeSafeImmediateSlashCommand(trimmed)
        return
      }
      const delivery: PromptDeliveryMode =
        actions.getActiveBusyTaskLabel() !== undefined ? "queue" : (opts?.delivery ?? "steer")
      if (delivery === "queue") {
        promptQueue.enqueue(trimmed, opts?.priority ?? "next", {
          displayUserText:
            typeof opts?.displayUserText === "string" ? opts.displayUserText : undefined,
          images: opts?.images,
          pastes: opts?.pastes
        })
        ctx.refreshPromptQueueBar()
        return
      }
      const activeSession = ctx.getSession()
      if (activeSession?.steerActiveForegroundSubagents) {
        const steeredCount = await activeSession.steerActiveForegroundSubagents(trimmed)
        if (steeredCount > 0) {
          if (opts?.displayUserText !== false) {
            transcript.appendUserMessage(
              typeof opts?.displayUserText === "string" ? opts.displayUserText : trimmed
            )
          }
          chrome.startSpinner("Steering subagent…", true)
          renderer.requestRender()
          return
        }
      }
      steerController.stage({
        text: trimmed,
        displayUserText: opts?.displayUserText,
        images: opts?.images
      })
      const activeGen = ctx.getActiveTurnGeneration()
      if (activeGen !== undefined) {
        steerController.markActiveTurnSteered(activeGen)
      }
      approvalQueue.denyAllPending("Steered by user")
      chrome.startSpinner("Steering…", true)
      ctx.getActiveAbort()?.abort()
      renderer.requestRender()
    }
    if (turnGuard.isActive()) {
      await handleBusySubmission()
      return
    }
    const turnGen = turnGuard.beginDispatch()
    if (turnGen === undefined) {
      await handleBusySubmission()
      return
    }
    ctx.setActiveTurnGeneration(turnGen)
    composer.syncComposerVisualState()
    let skipDrain = false
    try {
      skipDrain = (await executePromptBody(trimmed, turnGen, opts))?.wasInterrupted === true
    } finally {
      releaseTurnGeneration(turnGen, { skipDrain })
      if (!ctx.isClosing()) {
        input.focus()
        renderer.requestRender()
      }
    }
  }

  return {
    refreshSelection,
    runPrompt,
    schedulePromptQueueDrain,
    releaseTurnGeneration,
    clearIdlePrewarmTimers,
    disposePrewarmAndSubagents
  }
}
