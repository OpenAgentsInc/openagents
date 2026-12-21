/**
 * Session selection/boot, idle prewarm spinner, prompt queue/steer dispatch, and
 * `session.streamTurn` (`ChatTurnEvent.match`) + post-turn continuation loop for `chatApp`.
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { cloudCapabilities } from "#capabilities/cloud"
import type { StructuredToolApprovalDecision, ToolApprovalRequest } from "../../chat/permissions.ts"
import { saveStoredPreferences } from "../../chat/preferences.ts"
import type { ChatImageAttachment, ExecutionMode } from "../../chat/provider.ts"
import {
  createSessionTranscript,
  loadSavedSession,
  openExistingSessionTranscript,
  type LoadedSession,
  type PersistedToolDiffMetadata
} from "../../chat/transcript.ts"
import { parseRetryCountdownNotice } from "../chromeHelpers.ts"
import { isHostSlashCommandEnabled } from "../../plugins/coreCommandContributors.ts"
import { connectTuiClientSession } from "../clientSession.ts"
import { formatTurnMetrics } from "../layout.ts"
import { prepareMarkdownForDisplay } from "../markdown.ts"
import { isSafeImmediateSlashCommand, type PromptDeliveryMode } from "../promptQueue.ts"
import { evictChildFromContainer } from "../state/renderSlot.ts"
import { renderSubagentChat } from "../subagentView.ts"
import type { ChatAppActionHandlers } from "./slashAndBashActions.ts"
import {
  errorToString,
  type ChatAppContext,
  type RunPromptOptions
} from "./typesAndEnvSetup.ts"

export interface ChatAppTurnAndSelectionController {
  readonly refreshSelection: (nextMode: ExecutionMode) => Promise<void>
  readonly runPrompt: (raw: string, opts?: RunPromptOptions) => Promise<void>
  readonly schedulePromptQueueDrain: (opts?: { readonly steerOnly?: boolean | undefined }) => void
  readonly releaseTurnGeneration: (gen: number, opts?: { readonly skipDrain?: boolean | undefined }) => void
  readonly clearIdlePrewarmTimers: (stopIfOwned?: boolean) => void
  readonly disposePrewarmAndSubagents: () => void
}

export function createChatAppTurnAndSelectionController(
  ctx: ChatAppContext,
  getActions: () => ChatAppActionHandlers
): ChatAppTurnAndSelectionController {
  const {
    options,
    isInjectedRenderer,
    renderer,
    input,
    subagentScrollBox,
    uiEffectRunner,
    modalCoordinator,
    subagentViewController,
    chrome,
    splitFooter,
    transcript,
    todoOverlay,
    overlayPickers,
    approvalQueue,
    composer,
    wave3Modals,
    mcpManager,
    ensureMcpManager,
    ensureTBenchController,
    terminalTitle,
    desktopNotifier,
    tabProgress,
    turnGuard,
    promptQueue,
    steerController
  } = ctx

  let unsubscribeSubagents: (() => void) | undefined
  let unsubscribePrewarm: (() => void) | undefined
  let idlePrewarmDelayTimer: ReturnType<typeof setTimeout> | undefined
  let idlePrewarmTickTimer: ReturnType<typeof setInterval> | undefined
  let showingIdlePrewarmSpinner = false
  let appliedInitialResume = false
  let appliedInitialGoal = false

  const clearIdlePrewarmTimers = (stopIfOwned = false): void => {
    if (idlePrewarmDelayTimer !== undefined) {
      clearTimeout(idlePrewarmDelayTimer)
      idlePrewarmDelayTimer = undefined
    }
    if (idlePrewarmTickTimer !== undefined) {
      clearInterval(idlePrewarmTickTimer)
      idlePrewarmTickTimer = undefined
    }
    if (stopIfOwned && showingIdlePrewarmSpinner) {
      showingIdlePrewarmSpinner = false
      if (
        !ctx.isClosing() &&
        ctx.getActiveTurnGeneration() === undefined &&
        getActions().getActiveBusyTaskLabel() === undefined
      ) {
        chrome.stopSpinner()
      }
    } else if (!stopIfOwned) {
      showingIdlePrewarmSpinner = false
    }
  }

  const schedulePromptQueueDrain = (opts?: { readonly steerOnly?: boolean | undefined }): void => {
    const hasSteer = steerController.hasPending()
    if (ctx.isClosing() || turnGuard.isActive() || (!hasSteer && (opts?.steerOnly || promptQueue.isEmpty()))) return
    setTimeout(() => {
      if (ctx.isClosing() || turnGuard.isActive()) return
      const nextSteer = steerController.takeNext()
      if (nextSteer) {
        void runPrompt(nextSteer.text, { displayUserText: nextSteer.displayUserText, images: nextSteer.images })
        return
      }
      if (opts?.steerOnly || promptQueue.isEmpty()) return
      const next = promptQueue.dequeue()
      ctx.refreshPromptQueueBar()
      if (next) void runPrompt(next.text, { displayUserText: next.displayUserText, images: next.images })
    }, 0)
  }

  const releaseTurnGeneration = (gen: number, opts?: { readonly skipDrain?: boolean | undefined }): void => {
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

  const refreshSelection = async (nextMode: ExecutionMode): Promise<void> => {
    if (ctx.isClosing()) return
    ctx.setActiveMode(nextMode)
    const [
      {
        resolveChatSelection,
        formatActivePrewarmStatusSummary,
        getActivePsionicPrewarm,
        subscribePsionicPrewarmState
      }
    ] = await Promise.all([
      import("../../chat/provider.ts"),
      ensureMcpManager()
    ])
    if (!isInjectedRenderer && unsubscribePrewarm === undefined && !ctx.isClosing()) {
      const syncIdlePrewarmSpinner = (): void => {
        if (
          ctx.isClosing() ||
          ctx.getActiveTurnGeneration() !== undefined ||
          getActions().getActiveBusyTaskLabel() !== undefined
        ) {
          clearIdlePrewarmTimers(false)
          return
        }
        const activeEp = ctx.getSession()?.getEndpoint()
        const active = activeEp ? getActivePsionicPrewarm(activeEp.baseUrl) : undefined
        if (!active) {
          clearIdlePrewarmTimers(true)
          return
        }
        if (showingIdlePrewarmSpinner) {
          chrome.startSpinner(formatActivePrewarmStatusSummary(active), false)
          return
        }
        if (idlePrewarmDelayTimer !== undefined) return
        idlePrewarmDelayTimer = setTimeout(() => {
          idlePrewarmDelayTimer = undefined
          if (
            ctx.isClosing() ||
            ctx.getActiveTurnGeneration() !== undefined ||
            getActions().getActiveBusyTaskLabel() !== undefined
          ) {
            return
          }
          const latestEp = ctx.getSession()?.getEndpoint()
          const latest = latestEp ? getActivePsionicPrewarm(latestEp.baseUrl) : undefined
          if (!latest) return
          showingIdlePrewarmSpinner = true
          chrome.startSpinner(formatActivePrewarmStatusSummary(latest), false)
          if (idlePrewarmTickTimer !== undefined) clearInterval(idlePrewarmTickTimer)
          idlePrewarmTickTimer = setInterval(() => {
            if (
              ctx.isClosing() ||
              ctx.getActiveTurnGeneration() !== undefined ||
              getActions().getActiveBusyTaskLabel() !== undefined
            ) {
              clearIdlePrewarmTimers(false)
              return
            }
            const curEp = ctx.getSession()?.getEndpoint()
            const cur = curEp ? getActivePsionicPrewarm(curEp.baseUrl) : undefined
            if (!cur) {
              clearIdlePrewarmTimers(true)
              return
            }
            chrome.startSpinner(formatActivePrewarmStatusSummary(cur), false)
          }, 900)
          idlePrewarmTickTimer.unref?.()
        }, 180)
        idlePrewarmDelayTimer.unref?.()
      }
      unsubscribePrewarm = subscribePsionicPrewarmState(() => {
        syncIdlePrewarmSpinner()
      })
    }
    if (ctx.isClosing() || uiEffectRunner.isDisposed()) return
    let resolved:
      | { readonly ok: true; readonly selection: Awaited<ReturnType<typeof resolveChatSelection>> extends Effect.Effect<infer A, unknown, unknown> ? A : never }
      | { readonly ok: false; readonly error: { readonly message: string } }
    try {
      resolved = await uiEffectRunner.run(
        "resolveChatSelection",
        resolveChatSelection({
          mode: nextMode, baseUrl: options.baseUrl, model: options.model, apiKey: options.apiKey,
          onProgress: (msg) => { if (!ctx.isClosing()) chrome.updateSpinnerVerb(msg) }
        }).pipe(Effect.match({
          onSuccess: (selection) => ({ ok: true as const, selection }),
          onFailure: (error) => ({ ok: false as const, error })
        }))
      )
    } catch (err) {
      if (ctx.isClosing() || uiEffectRunner.isDisposed()) return
      resolved = { ok: false, error: { message: errorToString(err) } }
    }
    if (ctx.isClosing()) return
    const theme = ctx.getTheme()
    if (resolved.ok) {
      const { endpoint, catalog, cloudAuth } = resolved.selection
      let session = ctx.getSession()
      if (session) {
        session.updateSelection({ endpoint, catalog, mode: nextMode, cloudAuth })
      } else {
        if (!ctx.getActiveServerBridge() && options.resolveServerBridge) {
          ctx.setActiveServerBridge(await options.resolveServerBridge())
        }
        const persistEnabled = options.noSessionPersistence !== true && process.env["PSIONIC_NO_SESSION_PERSISTENCE"] !== "1"
        const transcriptWriter = createSessionTranscript({ cwd: process.cwd(), endpoint, sessionId: options.sessionId, enabled: persistEnabled })
        session = await connectTuiClientSession({
          uiEffectRunner,
          cwd: process.cwd(),
          endpoint,
          catalog,
          mode: nextMode,
          cloudAuth,
          systemPrompt: options.systemPrompt,
          appendSystemPrompt: options.appendSystemPrompt,
          reasoningEffort: ctx.getActiveEffort(),
          subagentModel: ctx.getActiveSubagentModel(),
          permissionMode: options.permissionMode,
          persistentMode: options.persistent === true || options.goal !== undefined || options.rsi !== undefined,
          coordinatorMode: options.coordinatorMode === true,
          maxGoalContinuations: options.maxContinuations,
          sessionId: options.sessionId,
          sessionName: options.sessionName,
          prefersReducedMotion: ctx.getEffectiveReducedMotion(),
          trustedWorkspace: ctx.isWorkspaceTrusted(),
          additionalDirectories: options.additionalDirectories,
          transcriptWriter,
          serverBridge: ctx.getActiveServerBridge(),
          bootLocalPsionicModel: options.bootLocalPsionicModel,
          ensureLocalPsionicPort: options.ensureLocalPsionicPort
        })
        ctx.setSession(session)
        void ctx.hydrateWalletFooterBadgeAsync({ allowLiveSync: true })
        transcript.sessionStore.setSessionId(session.getSessionId())
        todoOverlay.bindStore(session.getTodoStore())
        ctx.bindWave2BSessionHandlers(session)
        chrome.configureStatusLine(session.getSettingsCascade().settings.statusLine, process.cwd(), ctx.isWorkspaceTrusted())
        const malformedWarnings = session.getSettingsWarnings().filter((w) => w.code === "malformed_json")
        if (malformedWarnings.length > 0 && !options.bare) void wave3Modals.openSafetyGuardAsync("invalid-settings", malformedWarnings)
        session.prewarmPrefix()
        unsubscribeSubagents?.()
        unsubscribeSubagents = session.getSubagentRegistry().subscribe(() => {
          if (ctx.isClosing()) return
          chrome.refreshAgentPanel()
          const viewingId = ctx.getViewingSubagentId()
          if (viewingId !== undefined) {
            const record = ctx.getSession()?.getSubagentRegistry().get(viewingId)
            if (record) {
              renderSubagentChat(renderer, subagentScrollBox, transcript.getSyntaxStyle(), ctx.getTheme(), record, transcript.getThinkingSyntaxStyle(), subagentViewController)
              renderer.requestRender()
            }
          }
        })
      }

      const initialResumeTarget = options.resume ?? (options.continueSession ? "latest" : undefined)
      if (initialResumeTarget && !appliedInitialResume && session) {
        appliedInitialResume = true
        const { importAtifFile, resolveAtifFilePath } = await import("../../chat/atif.ts")
        const atifFile = resolveAtifFilePath(initialResumeTarget, process.cwd())
        let loaded: LoadedSession | undefined
        if (atifFile) {
          try { loaded = importAtifFile(atifFile) } catch (error) {
            transcript.appendNotice(`Could not import ATIF trajectory ${atifFile}: ${errorToString(error)}`, ctx.getTheme().feedback.error)
          }
        } else {
          loaded = loadSavedSession(initialResumeTarget, { cwd: process.cwd() })
        }
        if (loaded) {
          const persistEnabled = options.noSessionPersistence !== true && process.env["PSIONIC_NO_SESSION_PERSISTENCE"] !== "1"
          const writer = !persistEnabled
            ? undefined
            : atifFile || options.forkSession === true
              ? createSessionTranscript({ cwd: process.cwd(), endpoint: session.getEndpoint(), sessionId: options.sessionId })
              : openExistingSessionTranscript(loaded.summary.filePath, loaded.summary.sessionId)
          session.restoreLoadedSession(loaded, writer)
          todoOverlay.bindStore(session.getTodoStore())
          transcript.replayRestoredSession(loaded)
          composer.bindSession(
            session.getSessionId(),
            [
              ...loaded.history.filter((m) => m.role === "user").map((m) => m.content),
              ...loaded.restoredTurns.map((t) => t.prompt)
            ]
          )
        } else if (!atifFile && options.resume) {
          transcript.appendNotice(`No saved session matched '${options.resume}' for ${process.cwd()}. Started a fresh session.`, ctx.getTheme().feedback.warning)
        }
      }
      composer.bindSession(session.getSessionId())

      chrome.updateChrome(endpoint)
      const activeBootPrewarm = !isInjectedRenderer ? getActivePsionicPrewarm(endpoint.baseUrl) : undefined
      if (activeBootPrewarm) {
        showingIdlePrewarmSpinner = true
        chrome.startSpinner(formatActivePrewarmStatusSummary(activeBootPrewarm), false)
      } else {
        chrome.stopSpinner()
      }
      composer.refreshAutocomplete()
      if (
        !options.bare &&
        !options.goal &&
        !options.rsi &&
        ctx.getTurnCounter() === 0 &&
        !isInjectedRenderer &&
        (endpoint.model === "local/pq4a" || endpoint.provider === "psionic-pq4a")
      ) {
        void import("../../chat/modelManager.ts")
          .then((mgr) =>
            mgr.inspectLocalModelsCatalog({
              activeModelId: endpoint.model
            })
          )
          .then((snap) => {
            if (ctx.isClosing() || ctx.getTurnCounter() > 0 || modalCoordinator.isOpen()) return
            const pq4a = snap.models.find((m) => m.id === "local/pq4a")
            if (pq4a?.checkpoint?.upgradeAvailable && !pq4a.checkpoint.ignored) {
              void wave3Modals.openModalAsync("model-upgrade", { payload: snap })
            }
          })
          .catch(() => {})
      }
      if (options.goal && !appliedInitialGoal && session) {
        appliedInitialGoal = true
        void runPrompt(`/goal ${options.goalBudget !== undefined ? `--budget ${options.goalBudget} ` : ""}${options.goal}`)
      } else if (options.rsi && !appliedInitialGoal && session) {
        appliedInitialGoal = true
        const parts: Array<string> = []
        if (options.rsiBench) parts.push(`--bench ${JSON.stringify(options.rsiBench)}`)
        if (options.rsiCapUsdMicros !== undefined) parts.push(`--cap $${(options.rsiCapUsdMicros / 1_000_000).toFixed(2)}`)
        if (options.rsiCloud) parts.push("--cloud")
        parts.push(options.rsi)
        void runPrompt(`/rsi ${parts.join(" ")}`)
      }
    } else {
      chrome.updateChrome(undefined)
      chrome.stopSpinner(
        cloudCapabilities.cloudEnabled
          ? "Run /login for OpenAgents Cloud or /mode local for local Psionic"
          : "No local Psionic server found. Run 'psionic-code setup' or 'psionic-code models install pq4a'.",
        theme.feedback.error
      )
      transcript.appendNotice(resolved.error.message, theme.feedback.error)
    }
    renderer.requestRender()
  }

  const executePromptBody = async (
    trimmed: string,
    turnGen: number,
    opts?: { readonly displayUserText?: string | false | undefined; readonly images?: ReadonlyArray<ChatImageAttachment> | undefined }
  ): Promise<{ readonly wasInterrupted?: boolean | undefined } | void> => {
    const actions = getActions()
    if (!ctx.getSession()) await ctx.getEndpointPromise()
    if (steerController.isGenerationSteered(turnGen)) return { wasInterrupted: true }
    if (isHostSlashCommandEnabled("rewind", ctx.getSession()) && /^\/(?:rewind|undo)\s*$/i.test(trimmed)) { ctx.openRewindModal(); return }
    if (ctx.getSession() && isHostSlashCommandEnabled("status", ctx.getSession()) && /^\/status\s*$/i.test(trimmed) && (await wave3Modals.openModalAsync("config", { initialTab: "status" }))) return
    if (ctx.getSession() && isHostSlashCommandEnabled("usage", ctx.getSession()) && /^\/usage\s*$/i.test(trimmed) && (await wave3Modals.openModalAsync("config", { initialTab: "usage" }))) return

    const activeOrFallback = ctx.getSession() ?? (await actions.createUnconnectedFallbackSession())
    const action = activeOrFallback.handleInput(trimmed)
    if (action.kind === "exit" || action.kind === "tui-mode") { await actions.handleSharedSlashAction(action, false); return }
    if (await actions.handleAuthAndModeAction(action)) return

    const session = ctx.getSession()
    const theme = ctx.getTheme()
    if (!session) {
      if (action.kind === "output") {
        if (action.switchedEffort) { ctx.setActiveEffort(action.switchedEffort); saveStoredPreferences({ reasoningEffort: action.switchedEffort }) }
        transcript.appendNotice(action.text, theme.text.secondary)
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
      if (await actions.handleOutputActionOverlays(action)) return
      if (action.switchedEndpoint) {
        const sw = action.switchedEndpoint
        if (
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
                  : "PQ4A"
            await actions.runBusyTask(
              `Starting ${portModelLabel}…`,
              async () => {
                const booted = await session.ensureLocalPsionicPort!(targetPort, { onProgress: chrome.updateSpinnerVerb })
                if (!booted) return
                const bootedEndpoint = {
                  provider: sw.provider,
                  protocol: "openai" as const,
                  baseUrl: booted.baseUrl,
                  model: booted.id,
                  ...(booted.contextWindowTokens !== undefined
                    ? { contextLimit: booted.contextWindowTokens }
                    : {})
                }
                session.setEndpoint(bootedEndpoint)
                saveStoredPreferences({ model: booted.id, provider: sw.provider, baseUrl: booted.baseUrl })
                await refreshSelection(ctx.getActiveMode())
                if (
                  session.getEndpoint().baseUrl !== bootedEndpoint.baseUrl ||
                  session.getEndpoint().model !== bootedEndpoint.model
                ) {
                  session.setEndpoint(bootedEndpoint)
                }
                const cleanLabel = booted.label.split(" · ")[0]?.trim() || booted.label
                transcript.appendNotice(`Switched to ${cleanLabel}.`, ctx.getTheme().feedback.success)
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
        ctx.setActiveSubagentModel(action.switchedSubagentModel.length > 0 ? action.switchedSubagentModel : undefined)
        saveStoredPreferences({ subagentModel: action.switchedSubagentModel })
      }
      if (action.switchedSubagentEffort !== undefined) {
        saveStoredPreferences({ subagentEffort: action.switchedSubagentEffort })
      }
      if (action.switchedEffort) { ctx.setActiveEffort(action.switchedEffort); saveStoredPreferences({ reasoningEffort: action.switchedEffort }) }
      transcript.appendNotice(action.text, theme.text.secondary)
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
          conversationId: session.getTranscriptSessionId(), progress: transcript.createTBenchProgressCallbacks()
        })
        chrome.updateChrome()
        if (result.kind === "error") { chrome.stopSpinner("Terminal-Bench command failed.", ctx.getTheme().feedback.error); transcript.appendNotice(result.error, ctx.getTheme().feedback.error); return }
        if (result.kind === "markdown") { chrome.stopSpinner(); transcript.appendMarkdownBlock(result.markdown); return }
        chrome.stopSpinner()
        transcript.appendMarkdownBlock(result.headerMarkdown)
        releaseTurnGeneration(turnGen, { skipDrain: true })
        await runPrompt(result.agentPrompt, { displayUserText: false })
        if (!ctx.isClosing() && result.shouldAutoVerify && ctrl.getActiveSession() !== null) {
          const verifyGen = turnGuard.beginDispatch()
          if (verifyGen !== undefined) { ctx.setActiveTurnGeneration(verifyGen); turnGuard.markRunning(verifyGen); composer.syncComposerVisualState() }
          chrome.startSpinner(`Verifying ${result.task.slug}…`, false)
          try {
            const verified = await ctrl.verifyActiveSession(transcript.createTBenchProgressCallbacks())
            chrome.stopSpinner()
            if (verified) transcript.appendMarkdownBlock(verified.markdown)
          } finally {
            if (verifyGen !== undefined) releaseTurnGeneration(verifyGen)
            chrome.updateChrome(); input.focus(); renderer.requestRender()
          }
        }
        return
      } finally {
        ctx.setComposerBusy(false); chrome.updateChrome(); input.focus(); renderer.requestRender()
      }
    }
    if (action.kind === "resume") {
      if (!action.selector) { overlayPickers.openResumePicker(false); return }
      const { importAtifFile, resolveAtifFilePath } = await import("../../chat/atif.ts")
      const atifFile = resolveAtifFilePath(action.selector, process.cwd())
      let loaded: LoadedSession | undefined
      if (atifFile) {
        try { loaded = importAtifFile(atifFile) } catch (error) {
          transcript.appendNotice(`Could not import ATIF trajectory ${atifFile}: ${errorToString(error)}`, theme.feedback.error)
          return
        }
      } else {
        loaded = loadSavedSession(action.selector, { cwd: process.cwd() })
      }
      if (!loaded) {
        transcript.appendNotice(`No saved session matched '${action.selector}'. Run /resume to open the interactive session picker.`, theme.feedback.warning)
        return
      }
      ctx.applyLoadedSession(loaded, Boolean(atifFile))
      return
    }
    if (action.kind === "fork") {
      const forkedWriter = createSessionTranscript({ cwd: process.cwd(), endpoint: session.getEndpoint() })
      session.forkToTranscript(forkedWriter)
      todoOverlay.sync()
      transcript.sessionStore.setSessionId(session.getSessionId())
      transcript.appendNotice(forkedWriter ? `Forked session into ${forkedWriter.sessionId} (${forkedWriter.filePath}).` : "Forked session in memory.", theme.feedback.success)
      chrome.updateChrome()
      return
    }
    if (action.kind === "compact") {
      ctx.setComposerBusy(true)
      const compactAbort = new AbortController()
      ctx.setActiveAbort(compactAbort)
      chrome.startSpinner("Compacting conversation context…", true)
      try {
        const result = await uiEffectRunner.run("session.compactHistory", session.compactHistoryWithDecision(action.focus, { driver: action.driver, signal: compactAbort.signal }))
        const th = ctx.getTheme()
        transcript.appendNotice(
          result.beforeMessages === 0
            ? result.summary
            : `Compacted ${result.beforeMessages} messages → ${result.afterMessages} (~${result.beforeTokens.toLocaleString("en-US")} → ~${result.afterTokens.toLocaleString("en-US")} est. tok)${result.usedModel ? "" : " [local summary]"}.\n\n${result.summary}`,
          result.beforeMessages === 0 ? th.text.secondary : th.feedback.success
        )
        chrome.stopSpinner(); chrome.updateChrome()
      } finally {
        ctx.setActiveAbort(undefined)
        if (chrome.isSpinnerRunning()) chrome.stopSpinner()
        ctx.setComposerBusy(false); input.focus(); renderer.requestRender()
      }
      return
    }
    if (action.kind === "checkpoint-save") {
      const { saveGitCheckpoint } = await import("@openagentsinc/agent/checkpoints/gitCheckpointer.ts")
      const saved = await saveGitCheckpoint({ cwd: process.cwd(), checkpointId: action.label ?? `manual-${Date.now()}` })
      const th = ctx.getTheme()
      transcript.appendNotice(saved.ok ? `Saved git checkpoint '${saved.checkpointId}' (${saved.refName})` : `Checkpoint failed: ${saved.error ?? "unknown error"}`, saved.ok ? th.feedback.success : th.feedback.error)
      return
    }
    if (action.kind === "rewind") {
      if (action.ok && (action.rewoundTurns ?? 0) > 0 && action.mode !== "code-only") transcript.rebuildTranscriptFromSession()
      transcript.appendNotice(action.text, action.ok ? theme.feedback.success : theme.feedback.warning)
      chrome.updateChrome()
      return
    }
    if (action.kind === "checkpoint-undo") {
      const { listGitCheckpoints, restoreGitCheckpoint } = await import("@openagentsinc/agent/checkpoints/gitCheckpointer.ts")
      const targetCwd = session.getCwd()
      const targetId = action.checkpointId ?? (await listGitCheckpoints(targetCwd))[0]?.checkpointId
      if (!targetId) { transcript.appendNotice("No turn snapshots or git checkpoints available to rewind.", ctx.getTheme().feedback.warning); return }
      const restored = await restoreGitCheckpoint({ cwd: targetCwd, checkpointId: targetId })
      const th = ctx.getTheme()
      if (restored.ok) {
        session.getFileStateCache().clear()
        transcript.appendNotice(`Restored workspace to git checkpoint '${restored.checkpointId}'.`, th.feedback.success)
        chrome.updateChrome()
      } else {
        transcript.appendNotice(`Rewind failed: ${restored.error ?? "unknown error"}`, th.feedback.error)
      }
      return
    }
    if (action.kind === "trust-changed") {
      mcpManager.setWorkspaceTrusted(action.trusted)
      session.setDynamicTools(mcpManager.getWorkspaceTools())
      transcript.appendNotice(action.text, action.trusted ? theme.feedback.success : theme.feedback.warning)
      return
    }
    if (action.kind === "mcp") {
      if (action.action === "status" && action.interactive) { await wave3Modals.openModalAsync("mcp"); return }
      if (action.action === "refresh") { mcpManager.refreshDiscovery(); transcript.appendNotice(mcpManager.formatStatus(), theme.text.secondary); return }
      if (action.action === "status") { transcript.appendNotice(mcpManager.formatStatus(), theme.text.secondary); return }
      if (action.action === "disconnect") {
        const target = action.target ?? "all"
        if (target === "all") {
          mcpManager.disconnectAll(); session.setDynamicTools([])
          transcript.appendNotice("Disconnected all MCP servers.", theme.feedback.info)
        } else {
          const ok = mcpManager.disconnectServer(target)
          session.setDynamicTools(mcpManager.getWorkspaceTools())
          transcript.appendNotice(ok ? `Disconnected MCP server '${target}'.` : `Unknown MCP server '${target}'.`, ok ? theme.feedback.info : theme.feedback.warning)
        }
        return
      }
      if (action.action === "connect") {
        const target = action.target ?? "all"
        await actions.runBusyTask(`Connecting MCP (${target})…`, async () => {
          const targets = target === "all" ? mcpManager.listServers().filter((s) => !s.spec.disabled).map((s) => s.spec.name) : [target]
          if (targets.length === 0) {
            transcript.appendNotice("No enabled MCP servers discovered. Add `.mcp.json` or `~/.openagents/psionic-code/mcp.json`.", ctx.getTheme().feedback.warning)
          } else {
            const results: Array<string> = []
            for (const serverName of targets) {
              chrome.updateSpinnerVerb(`Connecting MCP '${serverName}'…`)
              results.push((await mcpManager.connectServer(serverName)).message)
            }
            session.setDynamicTools(mcpManager.getWorkspaceTools())
            transcript.appendNotice(results.join("\n"), ctx.getTheme().feedback.success)
          }
        }, { stopOnFinish: true })
        return
      }
    }
    if (action.kind === "boot-local-psionic") {
      await actions.runBusyTask(`Booting ${action.spec.label}…`, async () => {
        if (!session.bootLocalPsionicModel) {
          throw new Error("Local Psionic sidecar launcher is unavailable in this session.")
        }
        const booted = await session.bootLocalPsionicModel(action.spec, { onProgress: chrome.updateSpinnerVerb })
        const bootedEndpoint = {
          provider: booted.provider,
          protocol: "openai" as const,
          baseUrl: booted.baseUrl,
          model: booted.model,
          ...(booted.contextWindowTokens !== undefined ? { contextLimit: booted.contextWindowTokens } : {})
        }
        session.setEndpoint(bootedEndpoint)
        saveStoredPreferences({ model: booted.model, provider: booted.provider, baseUrl: booted.baseUrl })
        await refreshSelection(ctx.getActiveMode())
        if (
          session.getEndpoint().baseUrl !== bootedEndpoint.baseUrl ||
          session.getEndpoint().model !== bootedEndpoint.model
        ) {
          session.setEndpoint(bootedEndpoint)
        }
        transcript.appendNotice(`Started & switched to ${action.spec.label} (${booted.baseUrl}).`, ctx.getTheme().feedback.success)
        session.prewarmPrefix()
        chrome.updateChrome()
      }, { errorPrefix: `Failed to boot ${action.spec.label}`, stopOnFinish: true })
      return
    }
    if (action.kind === "rsi-cloud-action") {
      await actions.runBusyTask(`Calling OpenAgents Cloud RSI (${action.verb})…`, async () => {
        const { invokeOpenAgentsRsiAction } = await import("../../chat/rsiMode.ts")
        const rsiInput: Record<string, unknown> = { workspaceDir: process.cwd() }
        if (action.loopRef) rsiInput["loopId"] = action.loopRef
        if (action.capUsdMicros !== undefined) rsiInput["monthlyCapUsdMicros"] = action.capUsdMicros
        const res = await invokeOpenAgentsRsiAction({ verb: action.verb, input: rsiInput, auth: session.getCloudAuth() })
        const th = ctx.getTheme()
        transcript.appendNotice(
          res.ok ? `Cloud RSI (${res.action}):\n${JSON.stringify(res.result, null, 2)}` : `Cloud RSI (${res.action}) failed: ${res.error}`,
          res.ok ? th.feedback.success : th.feedback.error
        )
        chrome.updateChrome()
      }, { stopOnFinish: true })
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
            signal: skillAbort.signal, onProgress: (detail) => chrome.updateSpinnerVerb(`/${action.skillName} · ${detail}`)
          })
        )
        const th = ctx.getTheme()
        transcript.appendNotice(res.content, res.ok ? th.text.primary : th.feedback.error)
        chrome.stopSpinner()
      } finally {
        ctx.setActiveAbort(undefined)
        if (chrome.isSpinnerRunning()) chrome.stopSpinner()
        ctx.setComposerBusy(false); chrome.updateChrome(); input.focus(); renderer.requestRender()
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
        const { isInferenceOptimizationLoop, materializeRsiInferenceTheoryGate } = await import(
          "../../chat/rsiMode.ts"
        )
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

    const viewingSubagentId = ctx.getViewingSubagentId()
    if (viewingSubagentId !== undefined) {
      const registry = session.getSubagentRegistry()
      const targetRecord = registry.get(viewingSubagentId)
      if (targetRecord) {
        if (targetRecord.status === "running") {
          chrome.stopSpinner("Subagent is still running. Press x in the panel to stop it.", ctx.getTheme().feedback.warning)
          return
        }
        if (!session.sendSubagentFollowUp) {
          chrome.stopSpinner("Subagent follow-up is unavailable on remote sessions.", ctx.getTheme().feedback.warning)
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
              signal: followUpAbort.signal, onProgress: (detail) => chrome.updateSpinnerVerb(`Subagent · ${detail}`)
            })
          )
          chrome.stopSpinner()
        } finally {
          ctx.setActiveAbort(undefined)
          if (chrome.isSpinnerRunning()) chrome.stopSpinner()
          ctx.setComposerBusy(false); input.focus(); renderer.requestRender()
        }
        return
      }
    }

    if (action.kind !== "goal-run" && action.kind !== "rsi-run" && opts?.displayUserText !== false) {
      transcript.appendUserMessage(typeof opts?.displayUserText === "string" ? opts.displayUserText : effectiveActionPrompt)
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
        if (now - lastLiveChromeRefreshAt >= 1_000) { lastLiveChromeRefreshAt = now; chrome.updateChrome() }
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

      const requestToolApprovalStructured = (request: ToolApprovalRequest): Promise<StructuredToolApprovalDecision> => {
        approvalQueue.setComposerText(input.plainText)
        const promise = approvalQueue.enqueueStructured(request)
        const current = approvalQueue.getCurrent()
        if (current) {
          terminalTitle.setState("waiting-approval", { toolName: current.request.toolName })
          tabProgress.setPaused()
          desktopNotifier.notifyApprovalNeeded(current.request.toolName)
          chrome.stopSpinner(`Awaiting approval (${approvalQueue.size} pending) · ${current.request.toolName}`, ctx.getTheme().feedback.warning)
        }
        return promise
      }

      const finalizeReasoningSnapshot = (trimmedText: string, writeToBlock: boolean): void => {
        liveTurn.setLiveState({ finalizedReasoningSnapshot: trimmedText })
        if (writeToBlock) liveTurn.ensureThinkingBlock().setContent(trimmedText)
        liveTurn.finalizeThinkingHeader()
        liveTurn.setLiveState({ finalizedReasoningElapsedMs: liveTurn.getLiveState().currentRoundReasoningElapsedMs })
      }

      try {
        await uiEffectRunner.run(
          `session.streamTurn:${turnIndex}`,
          session.streamTurn(promptToSend, {
            signal, onApprovalRequest: requestToolApprovalStructured,
            images: promptToSend === action.prompt && opts?.images && opts.images.length > 0 ? opts.images : undefined
          }).pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                ChatTurnEvent.match(event, {
                  ReasoningDelta: ({ text }) => {
                    const now = Date.now(), st = liveTurn.getLiveState()
                    ctx.setActiveTurnReceivedFirstToken(true)
                    ctx.setActiveTurnStreamTokens(ctx.getActiveTurnStreamTokens() + Math.max(1, Math.round(text.length / 4)))
                    chrome.stalledRetryTracker.recordStreamActivity(now)
                    const firstChunk = st.reasoningStartedAt === undefined
                    if (firstChunk) { liveTurn.setLiveState({ reasoningStartedAt: now }); chrome.updateSpinnerVerb("Thinking…") }
                    if (transcript.getShowThinking()) liveTurn.ensureThinkingBlock()
                    liveTurn.recordThinkingDelta(text)
                    liveTurn.setLiveState({ accumulatedReasoning: st.accumulatedReasoning + text, reasoningDirty: true })
                    liveTurn.throughputTracker.recordChunk(text.length, now)
                    maybeRefreshLiveChrome(now); liveTurn.scheduleStreamFlush(text.length, firstChunk)
                  },
                  Delta: ({ text }) => {
                    const now = Date.now(), st = liveTurn.getLiveState()
                    ctx.setActiveTurnReceivedFirstToken(true)
                    ctx.setActiveTurnStreamTokens(ctx.getActiveTurnStreamTokens() + Math.max(1, Math.round(text.length / 4)))
                    chrome.stalledRetryTracker.recordStreamActivity(now)
                    const firstReplyChunk = !enteredResponse
                    if (firstReplyChunk) { enteredResponse = true; liveTurn.flushStreamBuffers(); liveTurn.finalizeThinkingHeader(); chrome.updateSpinnerVerb("Streaming…") }
                    liveTurn.ensureReplyBlock()
                    liveTurn.recordProseDelta(text)
                    liveTurn.setLiveState({ accumulated: st.accumulated + text, replyDirty: true })
                    liveTurn.throughputTracker.recordChunk(text.length, now)
                    maybeRefreshLiveChrome(now); liveTurn.scheduleStreamFlush(text.length, firstReplyChunk)
                  },
                  ToolCallDraft: ({ index, name, deltaChars }) => {
                    const now = Date.now()
                    ctx.setActiveTurnReceivedFirstToken(true)
                    ctx.setActiveTurnStreamTokens(ctx.getActiveTurnStreamTokens() + Math.max(1, Math.round(deltaChars / 4)))
                    chrome.stalledRetryTracker.recordStreamActivity(now)
                    liveTurn.flushStreamBuffers(); liveTurn.finalizeThinkingHeader()
                    const md = liveTurn.getLiveMarkdown()
                    if (md && md.streaming) md.streaming = false
                    const isNewCall = !draftToolCalls.has(index)
                    draftToolCalls.set(index, name)
                    liveTurn.throughputTracker.recordChunk(deltaChars, now)
                    if (isNewCall) {
                      const count = draftToolCalls.size
                      const allSame = count > 1 && new Set(draftToolCalls.values()).size === 1
                      chrome.updateSpinnerVerb(
                        count === 1 ? (name === "agent" ? "Preparing subagent delegation…" : `Preparing ${name}…`)
                          : allSame && name === "agent" ? `Preparing ${count} subagent delegations…` : `Preparing ${count} tool calls…`
                      )
                    }
                    liveTurn.updateLiveMetrics(now); renderer.requestRender()
                  },
                  ToolCallReady: () => {
                    chrome.stalledRetryTracker.recordStreamActivity(Date.now())
                  },
                  ToolCallStart: ({ id, name, summary, rawArgs }) => {
                    chrome.stalledRetryTracker.recordStreamActivity(Date.now())
                    ctx.setActiveTurnReceivedFirstToken(true); enteredResponse = false; draftToolCalls.clear()
                    liveTurn.resetRoundBlocksForNextStep()
                    if (rawArgs !== undefined) toolRawArgsMap.set(id, rawArgs)
                    const startedInput = liveTurn.liveToolManager.startTool(
                      { id, name, summary, rawArgs },
                      { renderer, turnContent: liveTurn.turnContent, getContext: transcript.buildToolRenderContext, onGroupChange: () => { if (!ctx.isClosing()) renderer.requestRender() } }
                    )
                    liveTurn.recordToolPart(startedInput)
                    const running = liveTurn.liveToolManager.getRunningCount()
                    chrome.stalledRetryTracker.setActiveToolsCount(running)
                    if (running > 0) transcript.blinkController.start()
                    chrome.updateSpinnerVerb(name === "agent" ? "Delegating to subagent…" : `Running ${name}…`)
                    chrome.updateChrome(); renderer.requestRender()
                  },
                  ToolCallProgress: (ev) => {
                    chrome.stalledRetryTracker.recordStreamActivity(Date.now())
                    const ext = ev as unknown as {
                      readonly id: string; readonly name: string; readonly detail: string
                      readonly chunk?: string | undefined; readonly stream?: "stdout" | "stderr" | undefined
                      readonly stdout?: string | undefined; readonly stderr?: string | undefined
                      readonly progressPercent?: number | undefined; readonly elapsedMs?: number | undefined
                      readonly timeoutMs?: number | undefined; readonly totalBytes?: number | undefined
                      readonly totalLines?: number | undefined
                    }
                    const updatedInput = liveTurn.liveToolManager.updateProgress(ext, { renderer, getContext: transcript.buildToolRenderContext })
                    if (updatedInput) liveTurn.recordToolPart(updatedInput)
                    if (ext.name === "agent") chrome.updateSpinnerVerb(`Subagent · ${ext.detail}`)
                    renderer.requestRender()
                  },
                  SystemOneNotice: ({ component, summary, fallback }) => {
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
                    if (retrySpec) { chrome.stalledRetryTracker.scheduleRetry(retrySpec); chrome.renderSpinnerFrame(); return }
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
                    if (summary.trim().length > 0) { liveTurn.appendTurnNotice(summary, ctx.getTheme().text.muted); renderer.requestRender() }
                  },
                  ToolCallResult: (ev) => {
                    chrome.stalledRetryTracker.recordStreamActivity(Date.now())
                    const ext = ev as unknown as {
                      readonly id: string; readonly name: string; readonly summary: string; readonly preview: string
                      readonly ok: boolean; readonly durationMs: number; readonly fullOutput?: string | undefined
                      readonly stdout?: string | undefined; readonly stderr?: string | undefined; readonly exitCode?: number | undefined
                      readonly totalBytes?: number | undefined; readonly totalLines?: number | undefined
                      readonly persistedDiff?: PersistedToolDiffMetadata | undefined
                    }
                    const finishedInput = liveTurn.liveToolManager.finishTool(
                      { ...ext, rawArgs: toolRawArgsMap.get(ext.id) },
                      { renderer, turnContent: liveTurn.turnContent, getContext: transcript.buildToolRenderContext }
                    )
                    liveTurn.recordToolPart(finishedInput)
                    turnToolNames.push(ext.name)
                    if (!ext.ok) hadToolError = true
                    if (ext.persistedDiff?.filePath) turnEditedFiles.push(ext.persistedDiff.filePath)
                    const stillRunning = liveTurn.liveToolManager.getRunningCount()
                    chrome.stalledRetryTracker.setActiveToolsCount(stillRunning)
                    if (stillRunning === 0) transcript.blinkController.stop()
                    chrome.updateSpinnerVerb("Working…"); chrome.updateChrome(); renderer.requestRender()
                  },
                  Done: ({ text, reasoning, metrics }) => {
                    liveTurn.clearStreamFlushTimer(); draftToolCalls.clear(); transcript.blinkController.stop(); chrome.stalledRetryTracker.reset()
                    const st = liveTurn.getLiveState()
                    if (
                      transcript.getShowThinking() && reasoning.length > 0 &&
                      (st.accumulatedReasoning.length > 0 || (!liveTurn.getThinkingBlock() && liveTurn.preToolSteps.length === 0 && liveTurn.liveToolManager.getCompletedInputs().length === 0))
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
                    md.content = displayFinal.length > 0 ? displayFinal : "(empty response)"; md.streaming = false
                    if (metrics) {
                      liveTurn.setLiveState({ finalizedMetricsSnapshot: metrics })
                      liveTurn.metricsText.content = ctx.getShowTokenSpeed() ? formatTurnMetrics(metrics) : ""
                    }
                    const doneState = liveTurn.getLiveState()
                    liveTurn.finalizeTurnItem({
                      reasoning: doneState.finalizedReasoningSnapshot, reasoningElapsedMs: doneState.finalizedReasoningElapsedMs,
                      preToolSteps: liveTurn.preToolSteps.length > 0 ? [...liveTurn.preToolSteps] : undefined,
                      tools: liveTurn.liveToolManager.getCompletedInputs(), reply: turnFinalText, metrics
                    })
                    terminalTitle.setState("idle"); tabProgress.clear()
                    desktopNotifier.notifyTurnComplete(Date.now() - turnStartedAt)
                    const turnProvenance = session.getLastTurnCapabilityProvenance?.() ?? []
                    if (turnProvenance.length > 0) {
                      splitFooter.emitProvenancePills(turnProvenance)
                    }
                    chrome.stopSpinner(); chrome.updateChrome()
                    void composer.ghostController.requestNextPrompt(
                      { lastUserPrompt: promptToSend, lastAssistantResponse: turnFinalText, editedFiles: turnEditedFiles, toolNames: turnToolNames, hadToolError },
                      { currentInput: input.plainText, isStreaming: false }
                    ).catch(() => {})
                  }
                })
              })
            )
          )
        )
      } catch (error) {
        liveTurn.clearStreamFlushTimer(); draftToolCalls.clear(); transcript.blinkController.stop(); chrome.stalledRetryTracker.reset()
        if (ctx.isClosing()) { wasInterrupted = true; break }
        const st = liveTurn.getLiveState()
        const th = ctx.getTheme()
        const isEmptyTurn =
          transcript.sessionStore.isTurnEmpty(liveTurn.turnItemId) &&
          st.accumulated.length === 0 &&
          st.accumulatedReasoning.length === 0 &&
          liveTurn.preToolSteps.length === 0 &&
          liveTurn.liveToolManager.getCompletedInputs().length === 0
        if (signal.aborted) {
          wasInterrupted = true; terminalTitle.setState("idle"); tabProgress.clear()
          const wasSteered = steerController.isGenerationSteered(turnGen)
          if (wasSteered) {
            if (!ctx.getActiveTurnReceivedFirstToken() && isEmptyTurn) {
              liveTurn.removeTurnItem()
            } else {
              if (liveTurn.getThinkingBlock() && st.accumulatedReasoning.length > 0) finalizeReasoningSnapshot(st.accumulatedReasoning.trim(), true)
              const md = liveTurn.ensureReplyBlock()
              turnFinalText = st.accumulated.length > 0 ? `${st.accumulated}\n\n_[steered]_` : "_[steered]_"
              liveTurn.setLiveState({ turnFinalText }); md.content = prepareMarkdownForDisplay(turnFinalText); md.streaming = false
              liveTurn.interruptTurnItem(turnFinalText)
            }
            chrome.stopSpinner("Steering…", th.text.accent)
          } else if (!ctx.getActiveTurnReceivedFirstToken() && isEmptyTurn && composer.restorePreTtftSnapshot()) {
            liveTurn.removeTurnItem()
            chrome.stopSpinner("Cancelled before first token — prompt restored.", th.feedback.info)
            chrome.pushToast({ key: "pre-ttft-restore", tier: "info", message: "Cancelled before first token — prompt restored to composer." })
          } else {
            if (liveTurn.getThinkingBlock() && st.accumulatedReasoning.length > 0) finalizeReasoningSnapshot(st.accumulatedReasoning.trim(), true)
            const md = liveTurn.ensureReplyBlock()
            turnFinalText = st.accumulated.length > 0 ? `${st.accumulated}\n\n_[cancelled]_` : "_[cancelled]_"
            liveTurn.setLiveState({ turnFinalText }); md.content = prepareMarkdownForDisplay(turnFinalText); md.streaming = false
            liveTurn.interruptTurnItem(turnFinalText); chrome.stopSpinner("Interrupted.", th.feedback.warning)
          }
          chrome.updateChrome()
        } else {
          hadError = true; terminalTitle.setState("error"); tabProgress.setError()
          if (isEmptyTurn) { liveTurn.removeTurnItem() } else {
            if (liveTurn.getThinkingBlock() && st.accumulatedReasoning.length > 0) finalizeReasoningSnapshot(st.accumulatedReasoning.trim(), false)
            const rb = liveTurn.getReplyBox()
            if (rb && st.accumulated.length === 0) evictChildFromContainer(liveTurn.turnContent, rb)
            turnFinalText = st.accumulated; liveTurn.setLiveState({ turnFinalText }); liveTurn.failTurnItem()
          }
          transcript.appendNotice(`Error: ${errorToString(error)}`, th.feedback.error)
          chrome.stopSpinner("Turn failed.", th.feedback.error); chrome.updateChrome()
        }
      } finally {
        liveTurn.dispose(); chrome.stalledRetryTracker.reset(); ctx.setActiveAbort(undefined); ctx.setActiveTurnStreamTokens(0)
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
        if (session.getGoalStore().getGoal()?.status === "active") { session.getGoalStore().setStatus("blocked"); chrome.updateChrome() }
        break
      }

      const statsAfter = session.getStats()
      const tokensDelta = statsAfter.totalInputTokens + statsAfter.totalOutputTokens - (statsBefore.totalInputTokens + statsBefore.totalOutputTokens)
      if (wasInterrupted) anyTurnInterrupted = true
      const continuation = session.evaluatePostTurnContinuation({
        tokensDelta, elapsedSeconds: Math.max(0, Math.round((Date.now() - turnStartedAt) / 1000)),
        emptyResponse: turnFinalText.trim().length === 0, wasInterrupted
      })
      chrome.updateChrome()
      const th = ctx.getTheme()

      if (continuation.kind === "goal-continuation") {
        transcript.appendNotice(`Goal continuation #${continuation.goal.continuationTurns} · ${continuation.goal.tokensUsed.toLocaleString("en-US")} tok (esc to pause)`, th.text.muted)
        nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "goal-budget-wrapup") {
        transcript.appendNotice("Goal reached token budget — wrapping up…", th.feedback.warning); nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "rsi-continuation") {
        transcript.appendNotice(`RSI Shift #${continuation.loop.shiftCount + 1} (${continuation.loop.loopId} · ${continuation.loop.tokensUsed.toLocaleString("en-US")} tok · esc to pause)`, th.text.muted)
        nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "rsi-budget-wrapup") {
        transcript.appendNotice("RSI reached shift/token budget — wrapping up…", th.feedback.warning); nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "persistent-followup") {
        transcript.appendNotice("Persistent mode follow-up — closing remaining open todos…", th.text.muted); nextLoopPrompt = continuation.prompt
      } else if ((session.getGoalStore().getGoal() || session.getRsiStore().getLoop()) && continuation.reason !== "Turn finished.") {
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
      if (isSafeImmediateSlashCommand(trimmed, ctx.getSession()?.getSlashCommandDescriptors())) { await actions.executeSafeImmediateSlashCommand(trimmed); return }
      const delivery: PromptDeliveryMode =
        actions.getActiveBusyTaskLabel() !== undefined ? "queue" : (opts?.delivery ?? "steer")
      if (delivery === "queue") {
        promptQueue.enqueue(trimmed, opts?.priority ?? "next", {
          displayUserText: typeof opts?.displayUserText === "string" ? opts.displayUserText : undefined,
          images: opts?.images,
          pastes: opts?.pastes
        })
        ctx.refreshPromptQueueBar()
        return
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
    if (turnGuard.isActive()) { await handleBusySubmission(); return }
    const turnGen = turnGuard.beginDispatch()
    if (turnGen === undefined) { await handleBusySubmission(); return }
    ctx.setActiveTurnGeneration(turnGen)
    composer.syncComposerVisualState()
    let skipDrain = false
    try {
      skipDrain = (await executePromptBody(trimmed, turnGen, opts))?.wasInterrupted === true
    } finally {
      releaseTurnGeneration(turnGen, { skipDrain })
      if (!ctx.isClosing()) { input.focus(); renderer.requestRender() }
    }
  }

  return {
    refreshSelection,
    runPrompt,
    schedulePromptQueueDrain,
    releaseTurnGeneration,
    clearIdlePrewarmTimers,
    disposePrewarmAndSubagents: () => {
      clearIdlePrewarmTimers(false)
      unsubscribePrewarm?.()
      unsubscribePrewarm = undefined
      unsubscribeSubagents?.()
      unsubscribeSubagents = undefined
    }
  }
}
