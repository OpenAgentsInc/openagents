// Firm reason: 6 (Electron main auth & local_only mode coordinator unifying cloud verification, offline fallback, session-lost recovery, and logout #14325 #14332).
import type { DesktopAuthManager, DesktopAuthSession } from "./auth.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import {
  ERGO_LOCAL_MODEL_OPTION_ID,
  LOCAL_MODEL_OPTION_ID,
  QWEN4_LOCAL_MODEL_OPTION_ID,
  isErgoLocalModelSelection,
  isLocalModelSelection,
  isQwen4LocalModelSelection,
  shouldEnterOfflineLocalOnlyMode
} from "@openagentsinc/agent/providers/byokDesktopHelpers.ts"
import { isSmokeExitEnabled } from "./smoke/smokeEnv.ts"
import type { DesktopPrefs } from "./storage.ts"
import type { DesktopWindowBus } from "./windows/windowBus.ts"

export const DEFAULT_FOCUS_REVERIFY_INTERVAL_MS = 5 * 60 * 1000

export type AuthRecoveryTrigger = "resume" | "online" | "focus"

export interface AuthModeCoordinatorDeps {
  readonly ensureRuntime: () => DesktopRuntime
  readonly getRuntime?: (() => DesktopRuntime | null) | undefined
  readonly windowBus: DesktopWindowBus
  readonly authManager?: Pick<DesktopAuthManager, "onSessionChange"> | undefined
  readonly nowMs?: (() => number) | undefined
  readonly focusReverifyIntervalMs?: number | undefined
}

export interface AuthModeCoordinator {
  readonly pushAuthLocalOnlyToWeb: () => void
  readonly pushAuthStateToWeb: (session: DesktopAuthSession | null) => void
  readonly ensureLocalFallbackModelSelected: (opts?: {
    readonly persistLocalOnlyFlag?: boolean
    readonly ergoLocalInstalled?: boolean
    readonly qwen4LocalInstalled?: boolean
  }) => DesktopPrefs
  readonly activateVerifiedSession: (
    session: DesktopAuthSession,
    opts?: { readonly hydrateJobs?: boolean }
  ) => void
  readonly enterLocalOnlyMode: () => DesktopPrefs
  readonly exitLocalOnlyMode: () => void
  readonly verifyAuthStateAsync: (opts?: {
    readonly background?: boolean | undefined
  }) => Promise<void>
  readonly verifyAuthStateOnRecovery: (trigger: AuthRecoveryTrigger) => Promise<void>
  readonly performLogout: () => Promise<void>
  readonly syncWindowAuthState: () => void
}

export function createAuthModeCoordinator(
  deps: AuthModeCoordinatorDeps
): AuthModeCoordinator {
  const { windowBus } = deps
  const nowMs = deps.nowMs ?? (() => Date.now())
  const focusReverifyIntervalMs = Math.max(
    0,
    Math.floor(deps.focusReverifyIntervalMs ?? DEFAULT_FOCUS_REVERIFY_INTERVAL_MS)
  )
  let logoutInFlight = false
  let lastVerifyAtMs = 0
  let authEpoch = 0

  const resolveRuntimeIfReady = (): DesktopRuntime | null =>
    deps.getRuntime ? deps.getRuntime() : deps.ensureRuntime()

  const pushAuthLocalOnlyToWeb = (): void => {
    windowBus.pushEventToWeb({
      kind: "auth",
      state: "local_only",
      accountId: "",
      email: "",
      label: "Local Mode"
    })
  }

  const pushAuthStateToWeb = (session: DesktopAuthSession | null): void => {
    if (session) {
      windowBus.pushEventToWeb({
        kind: "auth",
        state: "signed_in",
        accountId: session.accountId,
        email: session.email,
        label: session.label
      })
    } else {
      windowBus.pushEventToWeb({
        kind: "auth",
        state: "signed_out",
        accountId: "",
        email: "",
        label: ""
      })
    }
  }

  deps.authManager?.onSessionChange((session) => {
    const rt = resolveRuntimeIfReady()
    if (!rt) return
    if (session !== null) {
      rt.engine.setAccessToken(session.accessToken)
      return
    }
    if (logoutInFlight) return
    if (rt.localOnlyMode) {
      rt.engine.setAccessToken(null)
      rt.engine.setBillingTeamId?.(null)
      return
    }
    rt.authVerified = false
    rt.engine.setAccessToken(null)
    void Promise.resolve(rt.engine.interruptAll()).catch((err) => {
      recordNonFatalError("desktop/auth-coordinator", err, "logout-interrupt-all")
    })
    rt.replyPreviewByConv.clear()
    pushAuthStateToWeb(null)
    rt.logger.warn("auth", "Session lost (refresh rejected)")
  })

  /**
   * Single canonical `local_only` model fallback coordinator shared by:
   *  1. `verifyAuthStateAsync` (`rt.localOnlyMode === true`)
   *  2. `verifyAuthStateAsync` (`offline === true` WorkOS unreachable fallback)
   *  3. `enterLocalOnly` IPC command (`desktopMessageRouter`)
   */
  const ensureLocalFallbackModelSelected = (opts?: {
    readonly persistLocalOnlyFlag?: boolean
    readonly ergoLocalInstalled?: boolean
    readonly qwen4LocalInstalled?: boolean
  }): DesktopPrefs => {
    const rt = deps.ensureRuntime()
    const prevPrefs = rt.prefs
    const isStrictLocal =
      isLocalModelSelection(rt.prefs.selectedModel) ||
      isQwen4LocalModelSelection(rt.prefs.selectedModel) ||
      isErgoLocalModelSelection(rt.prefs.selectedModel)
    const needsModel = !isStrictLocal
    const persistFlag = opts?.persistLocalOnlyFlag === true
    if (needsModel || (persistFlag && !rt.prefs.localOnlyMode)) {
      const hasInklingInstalled =
        typeof rt.localModels?.hasAnyInstalledVariant === "function" &&
        rt.localModels.hasAnyInstalledVariant()
      const defaultLocalModel =
        opts?.ergoLocalInstalled && !opts?.qwen4LocalInstalled && !hasInklingInstalled
          ? ERGO_LOCAL_MODEL_OPTION_ID
          : hasInklingInstalled && !opts?.qwen4LocalInstalled
            ? LOCAL_MODEL_OPTION_ID
            : QWEN4_LOCAL_MODEL_OPTION_ID
      rt.prefs = rt.store.savePrefs({
        ...(persistFlag
          ? { localOnlyMode: true, openagentsMode: "local", runtimeTrack: "local" }
          : {}),
        ...(needsModel ? { selectedModel: defaultLocalModel } : {})
      })
      if (needsModel) {
        rt.engine.setModel(rt.prefs.selectedModel)
        rt.localModels.handlePrefsChanged(prevPrefs, rt.prefs)
      }
      windowBus.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
    }
    return rt.prefs
  }

  const activateVerifiedSession = (
    session: DesktopAuthSession,
    opts?: { readonly hydrateJobs?: boolean }
  ): void => {
    const rt = deps.ensureRuntime()
    authEpoch += 1
    lastVerifyAtMs = nowMs()
    rt.authVerified = true
    rt.localOnlyMode = false
    const qwen4Ready = rt.qwen4Local?.getServerSnapshot().state === "ready"
    const switchUninstalledQwen4ToCloud =
      isQwen4LocalModelSelection(rt.prefs.selectedModel) && !qwen4Ready
    if (
      rt.prefs.localOnlyMode ||
      rt.prefs.openagentsMode !== "cloud" ||
      rt.prefs.runtimeTrack !== "pro" ||
      switchUninstalledQwen4ToCloud
    ) {
      rt.prefs = rt.store.savePrefs({
        localOnlyMode: false,
        openagentsMode: "cloud",
        runtimeTrack: "pro",
        egressPolicy: "pro_cloud",
        ...(switchUninstalledQwen4ToCloud ? { selectedModel: "google/gemini-4-neon" } : {})
      })
      if (switchUninstalledQwen4ToCloud) {
        rt.engine.setModel?.(rt.prefs.selectedModel)
      }
      windowBus.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
    }
    rt.engine.setAccessToken(session.accessToken)
    pushAuthStateToWeb(session)
    if (opts?.hydrateJobs) {
      void rt.engine
        .start()
        .then(() => rt.engine.hydrateJobsForConversation())
        .catch((err: unknown) => {
          rt.logger.warn(
            "engine",
            `Warm start failed: ${err instanceof Error ? err.message : String(err)}`
          )
        })
    } else {
      void rt.engine.start().catch((err) => {
        recordNonFatalError("desktop/auth-coordinator", err, "activate-session-engine-start")
      })
    }
    if (
      !isSmokeExitEnabled() &&
      (isLocalModelSelection(rt.prefs.selectedModel) ||
        rt.prefs.selectedModel === QWEN4_LOCAL_MODEL_OPTION_ID)
    ) {
      void rt.localModels?.probeAndPrewarmIfConfigured?.().catch((err) => {
        recordNonFatalError("desktop/auth-coordinator", err, "local-model-prewarm")
      })
    }
  }

  const enterLocalOnlyMode = (): DesktopPrefs => {
    const rt = deps.ensureRuntime()
    rt.localOnlyMode = true
    ensureLocalFallbackModelSelected({ persistLocalOnlyFlag: true })
    void rt.engine.start().catch((err: unknown) => {
      rt.logger.warn(
        "engine",
        `Local-only warm start failed: ${err instanceof Error ? err.message : String(err)}`
      )
    })
    if (
      !isSmokeExitEnabled() &&
      (isLocalModelSelection(rt.prefs.selectedModel) ||
        isQwen4LocalModelSelection(rt.prefs.selectedModel) ||
        isErgoLocalModelSelection(rt.prefs.selectedModel))
    ) {
      void rt.localModels?.probeAndPrewarmIfConfigured?.().catch((err) => {
        recordNonFatalError("desktop/auth-coordinator", err, "local-model-prewarm")
      })
    }
    pushAuthLocalOnlyToWeb()
    return rt.prefs
  }

  const exitLocalOnlyMode = (): void => {
    if (logoutInFlight) return
    const rt = deps.ensureRuntime()
    rt.localOnlyMode = false
    if (rt.authVerified && rt.authManager.currentSession) {
      activateVerifiedSession(rt.authManager.currentSession)
      return
    }
    if (
      rt.prefs.localOnlyMode ||
      rt.prefs.openagentsMode !== "cloud" ||
      rt.prefs.runtimeTrack !== "pro"
    ) {
      rt.prefs = rt.store.savePrefs({
        localOnlyMode: false,
        openagentsMode: "cloud",
        runtimeTrack: "pro",
        egressPolicy: "pro_cloud"
      })
      windowBus.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
    }
    if (rt.authManager.currentSession) {
      void verifyAuthStateAsync()
      return
    }
    pushAuthStateToWeb(null)
  }

  const verifyAuthStateAsync = async (opts?: {
    readonly background?: boolean | undefined
  }): Promise<void> => {
    if (logoutInFlight) return
    const rt = deps.ensureRuntime()
    if (rt.authCheckInFlight) return
    rt.authCheckInFlight = true
    const background = opts?.background === true
    const wasAlreadyVerified = rt.authVerified
    const prevAccountId = rt.authManager.currentSession?.accountId ?? ""
    const verifyEpoch = authEpoch
    lastVerifyAtMs = nowMs()
    try {
      const { session: verified, offline } =
        await rt.authManager.verifyOrRefreshSessionWithStatus()
      // Bail out if an authoritative sign-in (`activateVerifiedSession`) or logout (`performLogout`)
      // superseded this in-flight verification while we awaited WorkOS/keychain.
      if (logoutInFlight || authEpoch !== verifyEpoch) {
        return
      }
      if (verified) {
        if (background && wasAlreadyVerified && prevAccountId === verified.accountId) {
          rt.engine.setAccessToken(verified.accessToken)
          return
        }
        rt.logger.info("auth", `Session verified (${verified.email || verified.accountId})`)
        activateVerifiedSession(verified, { hydrateJobs: true })
      } else if (rt.localOnlyMode) {
        rt.authVerified = false
        rt.engine.setAccessToken(null)
      rt.engine.setBillingTeamId?.(null)
        ensureLocalFallbackModelSelected()
        pushAuthLocalOnlyToWeb()
        void rt.engine
          .start()
          .then(() => rt.engine.hydrateJobsForConversation())
          .catch((err: unknown) => {
            rt.logger.warn(
              "engine",
              `Local-only warm start failed: ${err instanceof Error ? err.message : String(err)}`
            )
          })
        void rt.localModels.probeAndPrewarmIfConfigured().catch((err) => {
          recordNonFatalError("desktop/auth-coordinator", err, "verify-local-model-prewarm")
        })
      } else if (offline) {
        if (background && wasAlreadyVerified) {
          rt.logger.info("auth", "Background auth check skipped while offline — keeping session")
          return
        }
        await rt.localModels.ensureProbed().catch((err) => {
          recordNonFatalError("desktop/auth-coordinator", err, "offline-local-model-probe")
          return null
        })
        if (authEpoch !== verifyEpoch) {
          return
        }
        const ergoLocalInstalled = rt.ergoLocal.resolvePaths().installed
        const qwen4LocalInstalled = rt.qwen4Local?.resolvePaths().installed ?? false
        const useLocalOffline = shouldEnterOfflineLocalOnlyMode({
          offline: true,
          selectedModel: rt.prefs.selectedModel,
          hasInstalledLocalWeights:
            rt.localModels.hasAnyInstalledVariant() || ergoLocalInstalled || qwen4LocalInstalled
        })
        rt.authVerified = false
        rt.engine.setAccessToken(null)
      rt.engine.setBillingTeamId?.(null)
        if (useLocalOffline) {
          rt.localOnlyMode = true
          ensureLocalFallbackModelSelected({ ergoLocalInstalled, qwen4LocalInstalled })
          pushAuthLocalOnlyToWeb()
          rt.logger.info(
            "auth",
            "Offline (WorkOS unreachable) — keeping local Inkling 2 Mini usable in local_only mode"
          )
          void rt.engine.start().catch((err: unknown) => {
            rt.logger.warn(
              "engine",
              `Offline local warm start failed: ${err instanceof Error ? err.message : String(err)}`
            )
          })
          rt.localModels.prewarmIfConfigured()
        } else {
          pushAuthStateToWeb(null)
        }
      } else {
        rt.authVerified = false
        rt.engine.setAccessToken(null)
      rt.engine.setBillingTeamId?.(null)
        if (wasAlreadyVerified) {
          void Promise.resolve(rt.engine.interruptAll()).catch((err) => {
            recordNonFatalError("desktop/auth-coordinator", err, "session-lost-interrupt-all")
          })
          rt.replyPreviewByConv.clear()
          pushAuthStateToWeb(null)
        } else {
          // Zero-gate Desktop boot (#14459 Wave T1): unauthenticated Desktop boots directly into Local ($0)
          rt.localOnlyMode = true
          ensureLocalFallbackModelSelected({ persistLocalOnlyFlag: true })
          pushAuthLocalOnlyToWeb()
          void rt.engine.start().catch((err) => {
            recordNonFatalError("desktop/auth-coordinator", err, "local-only-engine-start")
          })
        }
      }
      if (!background) {
        windowBus.focusWebInput()
      }
    } finally {
      rt.authCheckInFlight = false
    }
  }

  const verifyAuthStateOnRecovery = async (trigger: AuthRecoveryTrigger): Promise<void> => {
    const rt = resolveRuntimeIfReady()
    if (!rt) return
    if (rt.localOnlyMode && rt.prefs.localOnlyMode) return
    if (!rt.authVerified && !rt.authManager.currentSession) return
    if (rt.localOnlyMode && rt.engine.isTurnActive()) return
    if (trigger === "focus" && nowMs() - lastVerifyAtMs < focusReverifyIntervalMs) {
      return
    }
    await verifyAuthStateAsync({ background: true })
  }

  const performLogout = async (): Promise<void> => {
    const rt = deps.ensureRuntime()
    authEpoch += 1
    logoutInFlight = true
    try {
      rt.authVerified = false
      // Logging out of Pro falls back cleanly into Local mode ($0) instead of a login wall (#14459 Wave T1)
      rt.localOnlyMode = true
      rt.prefs = rt.store.savePrefs({
        localOnlyMode: true,
        openagentsMode: "local",
        runtimeTrack: "local",
        egressPolicy: rt.prefs.offlineForced ? "strict_local" : "local_with_byo"
      })
      windowBus.pushIdeEventToWeb({ kind: "prefs", prefs: rt.prefs })
      rt.engine.setAccessToken(null)
      rt.engine.setBillingTeamId?.(null)
      await rt.engine.interruptAll()
      rt.replyPreviewByConv.clear()
      ensureLocalFallbackModelSelected({ persistLocalOnlyFlag: true })
      await rt.authManager.logout()
      pushAuthLocalOnlyToWeb()
      rt.logger.info("auth", "Logged out")
      windowBus.focusWebInput()
    } finally {
      authEpoch += 1
      logoutInFlight = false
    }
  }

  const syncWindowAuthState = (): void => {
    const rt = deps.ensureRuntime()
    if (rt.authVerified && rt.authManager.currentSession) {
      pushAuthStateToWeb(rt.authManager.currentSession)
    } else if (rt.localOnlyMode) {
      pushAuthLocalOnlyToWeb()
    } else {
      void verifyAuthStateAsync()
    }
  }

  return {
    pushAuthLocalOnlyToWeb,
    pushAuthStateToWeb,
    ensureLocalFallbackModelSelected,
    activateVerifiedSession,
    enterLocalOnlyMode,
    exitLocalOnlyMode,
    verifyAuthStateAsync,
    verifyAuthStateOnRecovery,
    performLogout,
    syncWindowAuthState
  }
}
