/**
 * Session endpoint resolution, `PsionicClient` connection bootstrap, initial resume/goal
 * replay, and idle Psionic prewarm spinner lifecycle for `chatApp`.
 */
import * as Effect from "effect/Effect"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
  isSupportedLocalPq4aModel,
  isSupportedLocalZeratulModel,
  type ChatImageAttachment,
  type ExecutionMode
} from "../../chat/provider.ts"
import {
  createSessionTranscript,
  loadSavedSession,
  openExistingSessionTranscript,
  type LoadedSession
} from "../../chat/transcript.ts"
import {
  getSharedHostMemoryGuard,
  makeHostMemoryGuardScoped
} from "../../runtime/hostMemoryGuard.ts"
import { connectTuiClientSession } from "../clientSession.ts"
import { renderSubagentChat } from "../subagentView.ts"
import type { ChatAppActionHandlers } from "./slashAndBashActions.ts"
import { errorToString, type ChatAppContext } from "./typesAndEnvSetup.ts"

export interface ChatAppSelectionBootstrapper {
  readonly refreshSelection: (nextMode: ExecutionMode) => Promise<void>
  readonly clearIdlePrewarmTimers: (stopIfOwned?: boolean) => void
  readonly disposePrewarmAndSubagents: () => void
}

export function createChatAppSelectionBootstrapper(
  ctx: ChatAppContext,
  getActions: () => ChatAppActionHandlers,
  runPrompt: (
    raw: string,
    opts?: {
      readonly displayUserText?: string | false | undefined
      readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
    }
  ) => Promise<void>
): ChatAppSelectionBootstrapper {
  const {
    options,
    isInjectedRenderer,
    renderer,
    subagentScrollBox,
    uiEffectRunner,
    modalCoordinator,
    subagentViewController,
    chrome,
    transcript,
    todoOverlay,
    composer,
    wave3Modals,
    ensureMcpManager
  } = ctx

  let unsubscribeSubagents: (() => void) | undefined
  let unsubscribePrewarm: (() => void) | undefined
  let idlePrewarmDelayTimer: ReturnType<typeof setTimeout> | undefined
  let idlePrewarmTickTimer: ReturnType<typeof setInterval> | undefined
  let showingIdlePrewarmSpinner = false
  let appliedInitialResume = false
  let appliedInitialGoal = false
  let runtimeGateFailed = false

  const onRuntimeGateKeypress = (key: {
    readonly name?: string
    readonly sequence?: string
    readonly ctrl?: boolean
    readonly meta?: boolean
    readonly preventDefault?: () => void
  }): void => {
    if (!runtimeGateFailed || ctx.isClosing() || modalCoordinator.isOpen()) return
    if (key.ctrl || key.meta) return
    if (ctx.input.plainText.trim().length > 0) return
    const ch = (key.name ?? key.sequence ?? "").toLowerCase()
    if (ch === "r") {
      key.preventDefault?.()
      runtimeGateFailed = false
      void refreshSelection(ctx.getActiveMode())
    } else if (ch === "k") {
      key.preventDefault?.()
      runtimeGateFailed = false
      const prefix = cloudCapabilities.cloudEnabled ? "/login key " : "/model "
      composer.setComposerText(prefix)
      renderer.requestRender()
    } else if (ch === "l") {
      key.preventDefault?.()
      runtimeGateFailed = false
      void wave3Modals.openModalAsync("models")
    }
  }
  if (!isInjectedRenderer) {
    renderer.keyInput.on("keypress", onRuntimeGateKeypress)
  }

  if (!ctx.getActiveServerBridge() && !options.resolveServerBridge && !getSharedHostMemoryGuard()) {
    uiEffectRunner.runFireAndForget(
      "tui.hostMemoryGuard",
      Effect.scoped(
        makeHostMemoryGuardScoped({ bindGlobalPolicies: true }).pipe(Effect.andThen(Effect.never))
      )
    )
  }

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
    ] = await Promise.all([import("../../chat/provider.ts"), ensureMcpManager()])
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
      | {
          readonly ok: true
          readonly selection: Awaited<
            ReturnType<typeof resolveChatSelection>
          > extends Effect.Effect<infer A, unknown, unknown>
            ? A
            : never
        }
      | { readonly ok: false; readonly error: { readonly message: string } }
    try {
      const isInitialTuiBoot = ctx.getSession() === undefined
      const preferDefaultZeratul =
        isInitialTuiBoot &&
        options.model === undefined &&
        options.baseUrl === undefined &&
        nextMode !== "cloud" &&
        !process.env["PSIONIC_MODEL"]?.trim()
      resolved = await uiEffectRunner.run(
        "resolveChatSelection",
        resolveChatSelection({
          mode: nextMode,
          baseUrl: options.baseUrl,
          model: options.model,
          executionStrategy: options.executionStrategy,
          apiKey: options.apiKey,
          ...(preferDefaultZeratul ? { preferDefaultZeratul: true } : {}),
          onProgress: (msg) => {
            if (!ctx.isClosing()) chrome.updateSpinnerVerb(msg)
          }
        }).pipe(
          Effect.match({
            onSuccess: (selection) => ({ ok: true as const, selection }),
            onFailure: (error) => ({ ok: false as const, error })
          })
        )
      )
    } catch (err) {
      if (ctx.isClosing() || uiEffectRunner.isDisposed()) return
      resolved = { ok: false, error: { message: errorToString(err) } }
    }
    if (ctx.isClosing()) return
    const theme = ctx.getTheme()
    let fallbackNotice: string | undefined
    if (
      !resolved.ok &&
      cloudCapabilities.cloudEnabled &&
      nextMode !== "local" &&
      options.baseUrl === undefined &&
      (options.model === undefined ||
        isSupportedLocalZeratulModel(options.model) ||
        isSupportedLocalPq4aModel(options.model))
    ) {
      const localErrSummary =
        resolved.error.message.split("\n")[0]?.trim() || "Local GPU unavailable"
      const fallbackStrategy =
        options.executionStrategy ??
        (options.model !== undefined && isSupportedLocalPq4aModel(options.model)
          ? ("kv-append" as const)
          : ("zeratul-crafted" as const))
      try {
        const { resolveChatSelection } = await import("../../chat/provider.ts")
        const cloudFallback = await uiEffectRunner.run(
          "resolveChatSelection:cloudPq4aFallback",
          resolveChatSelection({
            mode: "cloud",
            model: OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
            executionStrategy: fallbackStrategy,
            apiKey: options.apiKey,
            onProgress: (msg) => {
              if (!ctx.isClosing()) chrome.updateSpinnerVerb(msg)
            }
          }).pipe(
            Effect.match({
              onSuccess: (selection) => ({ ok: true as const, selection }),
              onFailure: (error) => ({ ok: false as const, error })
            })
          )
        )
        if (cloudFallback.ok) {
          resolved = cloudFallback
          fallbackNotice = `${localErrSummary} — switched to Cloud PQ4A (${OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID}).`
        }
      } catch {
        // Keep original local failure when cloud fallback is unavailable
      }
    }
    if (ctx.isClosing()) return
    if (resolved.ok) {
      const { endpoint, catalog, cloudAuth } = resolved.selection
      let session = ctx.getSession()
      if (session) {
        session.updateSelection({ endpoint, catalog, mode: nextMode, cloudAuth })
      } else {
        if (!ctx.getActiveServerBridge() && options.resolveServerBridge) {
          ctx.setActiveServerBridge(await options.resolveServerBridge())
        }
        const persistEnabled =
          options.noSessionPersistence !== true &&
          process.env["PSIONIC_NO_SESSION_PERSISTENCE"] !== "1"
        const transcriptWriter = createSessionTranscript({
          cwd: process.cwd(),
          endpoint,
          sessionId: options.sessionId,
          enabled: persistEnabled
        })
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
          persistentMode:
            options.persistent === true || options.goal !== undefined || options.rsi !== undefined,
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
        chrome.configureStatusLine(
          session.getSettingsCascade().settings.statusLine,
          process.cwd(),
          ctx.isWorkspaceTrusted()
        )
        const malformedWarnings = session
          .getSettingsWarnings()
          .filter((w) => w.code === "malformed_json")
        if (malformedWarnings.length > 0 && !options.bare)
          void wave3Modals.openSafetyGuardAsync("invalid-settings", malformedWarnings)
        session.prewarmPrefix()
        unsubscribeSubagents?.()
        unsubscribeSubagents = session.getSubagentRegistry().subscribe(() => {
          if (ctx.isClosing()) return
          chrome.refreshAgentPanel()
          const viewingId = ctx.getViewingSubagentId()
          if (viewingId !== undefined) {
            const record = ctx.getSession()?.getSubagentRegistry().get(viewingId)
            if (record) {
              renderSubagentChat(
                renderer,
                subagentScrollBox,
                transcript.getSyntaxStyle(),
                ctx.getTheme(),
                record,
                transcript.getThinkingSyntaxStyle(),
                subagentViewController
              )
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
          try {
            loaded = importAtifFile(atifFile)
          } catch (error) {
            transcript.appendNotice(
              `Could not import ATIF trajectory ${atifFile}: ${errorToString(error)}`,
              ctx.getTheme().feedback.error
            )
          }
        } else {
          loaded = loadSavedSession(initialResumeTarget, { cwd: process.cwd() })
        }
        if (loaded) {
          const persistEnabled =
            options.noSessionPersistence !== true &&
            process.env["PSIONIC_NO_SESSION_PERSISTENCE"] !== "1"
          const writer = !persistEnabled
            ? undefined
            : atifFile || options.forkSession === true
              ? createSessionTranscript({
                  cwd: process.cwd(),
                  endpoint: session.getEndpoint(),
                  sessionId: options.sessionId
                })
              : openExistingSessionTranscript(loaded.summary.filePath, loaded.summary.sessionId)
          session.restoreLoadedSession(loaded, writer)
          todoOverlay.bindStore(session.getTodoStore())
          transcript.replayRestoredSession(loaded)
          composer.bindSession(session.getSessionId(), [
            ...loaded.history.filter((m) => m.role === "user").map((m) => m.content),
            ...loaded.restoredTurns.map((t) => t.prompt)
          ])
        } else if (!atifFile && options.resume) {
          transcript.appendNotice(
            `No saved session matched '${options.resume}' for ${process.cwd()}. Started a fresh session.`,
            ctx.getTheme().feedback.warning
          )
        }
      }
      composer.bindSession(session.getSessionId())

      chrome.updateChrome(endpoint)
      const activeBootPrewarm = !isInjectedRenderer
        ? getActivePsionicPrewarm(endpoint.baseUrl)
        : undefined
      if (activeBootPrewarm) {
        showingIdlePrewarmSpinner = true
        chrome.startSpinner(formatActivePrewarmStatusSummary(activeBootPrewarm), false)
      } else {
        chrome.stopSpinner()
      }
      if (fallbackNotice) {
        transcript.appendNotice(fallbackNotice, theme.feedback.warning)
      }
      runtimeGateFailed = false
      if (!options.bare && !isInjectedRenderer && ctx.getTurnCounter() === 0) {
        void import("../daemonSetupClient.ts")
          .then(async (daemonMod) => {
            const bridge = ctx.getActiveServerBridge()
            const daemonEp = await daemonMod.resolveActiveDaemonEndpoint({
              noDaemon: Boolean(bridge?.inProcess)
            })
            if (!daemonEp || ctx.isClosing()) return
            const rc = await daemonMod.postDaemonRuntimeCheck(daemonEp)
            if (rc && !rc.ok && rc.code !== "not_configured" && !ctx.isClosing()) {
              runtimeGateFailed = true
              transcript.appendNotice(
                `${rc.message || "Selected model runtime is unavailable."}  [r] Retry · [k] API key · [l] Run locally`,
                ctx.getTheme().feedback.warning
              )
              renderer.requestRender()
            }
          })
          .catch(() => {})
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
        void runPrompt(
          `/goal ${options.goalBudget !== undefined ? `--budget ${options.goalBudget} ` : ""}${options.goal}`
        )
      } else if (options.rsi && !appliedInitialGoal && session) {
        appliedInitialGoal = true
        const parts: Array<string> = []
        if (options.rsiBench) parts.push(`--bench ${JSON.stringify(options.rsiBench)}`)
        if (options.rsiCapUsdMicros !== undefined)
          parts.push(`--cap $${(options.rsiCapUsdMicros / 1_000_000).toFixed(2)}`)
        if (options.rsiCloud) parts.push("--cloud")
        parts.push(options.rsi)
        void runPrompt(`/rsi ${parts.join(" ")}`)
      }
    } else {
      const isMetalBusy = resolved.error.message.startsWith("Local Metal GPU busy:")
      runtimeGateFailed = true
      chrome.updateChrome(undefined, isMetalBusy ? "Local Metal busy" : "Not connected")
      chrome.stopSpinner(
        isMetalBusy
          ? cloudCapabilities.cloudEnabled
            ? "Local Metal slot busy — [r] Retry · [k] API key · [l] Run locally"
            : "Local Metal slot busy — [r] Retry · [l] Run locally"
          : cloudCapabilities.cloudEnabled
            ? "Runtime unavailable — [r] Retry · [k] API key · [l] Run locally (or /login)"
            : "No local Psionic server found — [r] Retry · [l] Run locally (or 'psionic-code models quickstart')",
        isMetalBusy ? theme.feedback.warning : theme.feedback.error
      )
      transcript.appendNotice(
        `${resolved.error.message}\nRecovery: [r] Retry · [k] API key · [l] Run locally`,
        isMetalBusy ? theme.feedback.warning : theme.feedback.error
      )
    }
    renderer.requestRender()
  }

  return {
    refreshSelection,
    clearIdlePrewarmTimers,
    disposePrewarmAndSubagents: () => {
      runtimeGateFailed = false
      if (!isInjectedRenderer) {
        renderer.keyInput.off("keypress", onRuntimeGateKeypress)
      }
      clearIdlePrewarmTimers(false)
      unsubscribePrewarm?.()
      unsubscribePrewarm = undefined
      unsubscribeSubagents?.()
      unsubscribeSubagents = undefined
    }
  }
}
