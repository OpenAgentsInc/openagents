/**
 * Config toggle/persistence wiring, rewind modal launcher, `ApprovalQueueController`
 * factory, and `Wave3ModalDispatcher` construction for `launchChatTui.ts`.
 */
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import type { BoxRenderable, CliRenderer, TextareaRenderable } from "@opentui/core"
import {
  formatPermissionModeLabel,
  persistPermissionRuleToSettings,
  type AgentPermissionMode,
  type PermissionRule,
  type PermissionUpdateScope
} from "../../chat/permissions.ts"
import {
  legacyScreenModeToTuiScreenMode,
  saveStoredPreferences,
  type PreferenceTuiScreenMode,
  type ReasoningEffortProfile,
  type ScreenModePreference
} from "../../chat/preferences.ts"
import type { ChatImageAttachment, ExecutionMode } from "../../chat/provider.ts"
import type { TuiSessionController } from "../../contracts/sessionView.ts"
import type { McpElicitationRequest, McpManager } from "../../mcp/client.ts"
import {
  applyTerminalFullBleedBackground,
  drainTtyInputSync,
  restoreTerminalDefaultBackgroundSync,
  restoreTerminalSync
} from "../../runtime/shutdown.ts"
import { ApprovalQueueController } from "../approvalPanel.ts"
import type { createChromeController } from "../chromeHelpers.ts"
import type { ComposerController } from "../composerController.ts"
import { openInExternalEditor } from "../composerHelpers.ts"
import type {
  ConfigItemPayload,
  ConfigSettingKey,
  TranscriptSearchController
} from "../interactivePickers.ts"
import {
  createWave3ModalDispatcher,
  persistSettingsPatchToScope,
  promptTrustDialog,
  type ChatAppModalCoordinator,
  type createOverlayPickerController,
  type Wave3ModalDispatcher
} from "../modalDispatcher.ts"
import type { TurnLifecycleGuard } from "../promptQueue.ts"
import type { SplitFooterController } from "../splitFooter/index.ts"
import {
  preferenceToOpenTuiScreenMode,
  type ResolvedTuiScreenMode,
  type StderrInterceptor,
  type TabProgressController,
  type TerminalTitleController
} from "../terminalProtocol.ts"
import type { PsionicThemeTokens, ThemePreferenceName } from "../theme.ts"
import type { TodoOverlayController } from "../todoOverlay.ts"
import type { createTranscriptController } from "../transcriptController.ts"
import type { UiEffectRunner } from "../uiEffectRunner.ts"
import type { ChatAppActionHandlers } from "./slashAndBashActions.ts"
import { errorToString } from "./typesAndEnvSetup.ts"

export function applyChatAppConfigSettingToggle(
  payload: ConfigItemPayload,
  deps: {
    readonly turnGuard: TurnLifecycleGuard
    readonly transcript: ReturnType<typeof createTranscriptController>
    readonly chrome: ReturnType<typeof createChromeController>
    readonly getTheme: () => PsionicThemeTokens
    readonly splitFooter: SplitFooterController
    readonly todoOverlay: TodoOverlayController
    readonly getOverlayPickers: () => ReturnType<typeof createOverlayPickerController>
    readonly getSession: () => TuiSessionController | undefined
    readonly setScreenModePref: (pref: ScreenModePreference) => void
    readonly setResolvedScreenMode: (res: ResolvedTuiScreenMode) => void
    readonly setActiveMode: (mode: ExecutionMode) => void
    readonly setActiveEffort: (eff: ReasoningEffortProfile) => void
    readonly syncActiveViewport: () => void
    readonly runPrompt: (raw: string) => Promise<void>
  }
): void {
  const { key, nextValue } = payload
  const theme = deps.getTheme()
  const session = deps.getSession()
  const report = (msg: string): void => {
    if (deps.turnGuard.isActive()) deps.transcript.appendNotice(msg, theme.feedback.info)
    else deps.chrome.stopSpinner(msg, theme.feedback.info)
  }
  if (key === "theme") {
    const nextTheme = nextValue as ThemePreferenceName
    saveStoredPreferences({ theme: nextTheme })
    deps.chrome.applyThemeTokensLive(nextTheme)
    report(`Theme: ${nextTheme}`)
  } else if (key === "screenMode") {
    const pref: ScreenModePreference = nextValue === "inline" ? "inline" : "alternate-screen"
    deps.setScreenModePref(pref)
    const canonical = legacyScreenModeToTuiScreenMode(pref)
    saveStoredPreferences({ tuiScreenMode: canonical, screenMode: pref })
    const nextOpenTuiMode = preferenceToOpenTuiScreenMode(canonical)
    deps.setResolvedScreenMode({
      preference: canonical,
      screenMode: nextOpenTuiMode,
      source: "preference"
    })
    const switchedLive = deps.splitFooter.switchScreenModeLive(nextOpenTuiMode)
    if (switchedLive) deps.todoOverlay.setScreenMode(nextOpenTuiMode)
    deps.syncActiveViewport()
    report(
      switchedLive
        ? `Screen mode: ${canonical} (${nextOpenTuiMode})`
        : `Screen mode: ${canonical} (applies on next launch)`
    )
  } else if (key === "executionMode") {
    const nextMode = nextValue as ExecutionMode
    deps.setActiveMode(nextMode)
    saveStoredPreferences({ mode: nextMode })
    void deps.runPrompt(`/mode ${nextMode}`)
  } else if (key === "permissionMode" && session) {
    session.setPermissionMode(nextValue as ReturnType<typeof session.getPermissionMode>)
    report(`Permission mode: ${nextValue}`)
  } else if (key === "reasoningEffort") {
    const eff = nextValue as ReasoningEffortProfile
    deps.setActiveEffort(eff)
    session?.setReasoningEffort(eff)
    saveStoredPreferences({ reasoningEffort: eff })
    report(`Reasoning effort: ${eff}`)
  } else if (key === "showThinking") {
    const nextShow = nextValue === "on"
    deps.transcript.setShowThinking(nextShow, false)
    report(`Thinking traces: ${nextShow ? "on" : "off"}`)
  }
  deps.chrome.updateChrome()
  deps.getOverlayPickers().refreshConfigPickerIfOpen(key as ConfigSettingKey)
}

export function openChatAppRewindModal(deps: {
  readonly renderer: CliRenderer
  readonly input: TextareaRenderable
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly chrome: ReturnType<typeof createChromeController>
  readonly transcript: ReturnType<typeof createTranscriptController>
  readonly getComposer: () => ComposerController
  readonly getSession: () => TuiSessionController | undefined
  readonly getTheme: () => PsionicThemeTokens
  readonly isClosing: () => boolean
  readonly runPrompt: (raw: string) => Promise<void>
}): void {
  const session = deps.getSession()
  if (!session) {
    deps.chrome.pushToast({
      key: "rewind-unavailable",
      tier: "warning",
      message: "No active session to rewind yet."
    })
    return
  }
  const store = session.getTurnSnapshots()
  if (store.listTurns().length === 0) {
    deps.chrome.pushToast({
      key: "rewind-empty",
      tier: "info",
      message: "No recorded turns yet — send a prompt first."
    })
    return
  }
  deps.getComposer().closeAutocomplete()
  const targetSession = session
  void import("../rewindModal.ts").then(({ createRewindModalDescriptor, renderRewindModal }) => {
    if (deps.isClosing() || deps.getSession() !== targetSession) return
    const { descriptor } = createRewindModalDescriptor({
      store,
      cwd: targetSession.getCwd(),
      onResolve: (result) => {
        const curSession = deps.getSession()
        if (!curSession || result.action === "cancel") {
          deps.input.focus()
          deps.renderer.requestRender()
          return
        }
        if (result.action === "summarize") {
          deps.input.focus()
          void deps.runPrompt(`/compact${result.summarizeNote ? ` ${result.summarizeNote}` : ""}`)
          return
        }
        const rewound = curSession.rewind({ selector: result.selector, mode: result.action })
        if (rewound.rewoundTurns > 0) {
          if (result.action !== "code-only") deps.transcript.rebuildTranscriptFromSession()
          const restoredCount = rewound.restoredFiles.length + rewound.removedFiles.length
          const summary = `Rewound ${rewound.rewoundTurns} turn${rewound.rewoundTurns === 1 ? "" : "s"} (${result.action})${restoredCount > 0 ? ` · ${restoredCount} file${restoredCount === 1 ? "" : "s"} updated` : ""}.`
          deps.transcript.appendNotice(summary, deps.getTheme().feedback.success)
          deps.chrome.pushToast({ key: "rewind-ok", tier: "success", message: summary })
        } else {
          deps.chrome.pushToast({
            key: "rewind-noop",
            tier: "warning",
            message: "Nothing to rewind for the selected turn."
          })
        }
        deps.chrome.updateChrome()
        deps.input.focus()
        deps.renderer.requestRender()
      }
    })
    deps.modalCoordinator.pushDescriptor(descriptor, (r, c, th) =>
      renderRewindModal(r, c, th, descriptor.getState())
    )
  })
}

export function createChatAppApprovalQueue(deps: {
  readonly refreshApprovalPanel: () => void
  readonly getSession: () => TuiSessionController | undefined
  readonly chrome: ReturnType<typeof createChromeController>
  readonly terminalTitle: TerminalTitleController
  readonly tabProgress: TabProgressController
  readonly turnGuard: TurnLifecycleGuard
  readonly getTheme: () => PsionicThemeTokens
  readonly isClosing: () => boolean
}): ApprovalQueueController {
  let queue!: ApprovalQueueController
  queue = new ApprovalQueueController({
    cwd: process.cwd(),
    passthroughComposerOnTypingGuard: true,
    persistRulesInternally: false,
    activeRules: () => deps.getSession()?.getPermissionRules() ?? [],
    onChange: deps.refreshApprovalPanel,
    onAllowPatternRule: (rule, spec) => {
      deps.getSession()?.addSessionAllowRule(rule.toolName, rule.pattern)
      deps.chrome.pushToast({
        key: "perm-rule",
        tier: "info",
        message: `Added session allow rule: ${spec}`
      })
    },
    onPersistRule: (rule: PermissionRule, scope: PermissionUpdateScope, spec: string) => {
      if (scope === "session") {
        deps.getSession()?.addPermissionRule(rule)
        deps.chrome.pushToast({
          key: "perm-rule",
          tier: "info",
          message: `Added session rule: ${spec}`
        })
        return
      }
      try {
        persistPermissionRuleToSettings({ cwd: process.cwd(), scope, rule })
        deps.getSession()?.addPermissionRule(rule)
        deps.chrome.pushToast({
          key: "perm-rule-persisted",
          tier: "success",
          message: `Saved ${spec} (${scope})`
        })
      } catch (err) {
        deps.chrome.pushToast({
          key: "perm-rule-error",
          tier: "error",
          message: `Failed to save rule ${spec}: ${errorToString(err)}`
        })
      }
    },
    onSwitchPermissionMode: (nextMode: AgentPermissionMode) => {
      const session = deps.getSession()
      if (!session) return
      session.setPermissionMode(nextMode)
      deps.chrome.updateChrome()
      deps.chrome.pushToast({
        key: "perm-mode",
        tier: "info",
        message: `Permission mode: ${formatPermissionModeLabel(nextMode)}`
      })
    },
    onDecision: (resolution) => {
      if (resolution.feedback) {
        deps.chrome.pushToast({
          key: "approval-feedback",
          tier: resolution.decision === "deny" ? "warning" : "info",
          message: `${resolution.decision === "deny" ? "Denied" : "Allowed"} ${resolution.request.toolName} with feedback`
        })
      }
      if (queue.hasPending()) {
        const next = queue.getCurrent()
        if (next) {
          deps.terminalTitle.setState("waiting-approval", { toolName: next.request.toolName })
          deps.tabProgress.setPaused()
          deps.chrome.stopSpinner(
            `Awaiting approval (${queue.size} pending) · ${next.request.toolName}`,
            deps.getTheme().feedback.warning
          )
        }
      } else if (deps.turnGuard.isActive() && !deps.isClosing()) {
        deps.terminalTitle.setState("busy")
        deps.tabProgress.setIndeterminate()
        deps.chrome.startSpinner(
          resolution.decision === "deny" ? "Working…" : `Running ${resolution.request.toolName}…`,
          true
        )
      }
    }
  })
  return queue
}

export function createChatAppWave3ModalDispatcher(deps: {
  readonly renderer: CliRenderer
  readonly input: TextareaRenderable
  readonly modalOverlayBox: BoxRenderable
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly uiEffectRunner: UiEffectRunner<never>
  readonly mcpManager: McpManager
  readonly composer: ComposerController
  readonly chrome: ReturnType<typeof createChromeController>
  readonly transcript: ReturnType<typeof createTranscriptController>
  readonly todoOverlay: TodoOverlayController
  readonly overlayPickers: ReturnType<typeof createOverlayPickerController>
  readonly turnGuard: TurnLifecycleGuard
  readonly getActionHandlers: () => ChatAppActionHandlers
  readonly getSession: () => TuiSessionController | undefined
  readonly getTheme: () => PsionicThemeTokens
  readonly getThemePreference: () => ThemePreferenceName
  readonly getScreenModePref: () => ScreenModePreference
  readonly getActiveMode: () => ExecutionMode
  readonly getActiveEffort: () => ReasoningEffortProfile
  readonly setActiveEffort: (eff: ReasoningEffortProfile) => void
  readonly setActiveSubagentModel: (model: string | undefined) => void
  readonly getEffectiveReducedMotion: () => boolean
  readonly setEffectiveReducedMotion: (val: boolean) => void
  readonly getCopyOnSelectEnabled: () => boolean
  readonly setCopyOnSelectEnabled: (val: boolean) => void
  readonly getCollapsedReadGroupsEnabled: () => boolean
  readonly setCollapsedReadGroupsEnabled: (val: boolean) => void
  readonly getDiffContextLinesSetting: () => number
  readonly setDiffContextLinesSetting: (val: number) => void
  readonly getShowTokenSpeedSetting: () => boolean
  readonly setShowTokenSpeedSetting: (val: boolean) => void
  readonly setOsc8HyperlinksEnabled: (val: boolean) => void
  readonly isWorkspaceTrusted: () => boolean
  readonly getTurnCounter: () => number
  readonly isClosing: () => boolean
  readonly openRewindModal: () => void
  readonly onEnterEarnMode?: ((initialPrompt?: string) => void) | undefined
  readonly openFileInSuspendedEditor: (filePath: string) => Promise<boolean>
  readonly syncActiveViewport: () => void
  readonly runPrompt: (
    raw: string,
    opts?: {
      readonly displayUserText?: string | false | undefined
      readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
    }
  ) => Promise<void>
}): Wave3ModalDispatcher {
  return createWave3ModalDispatcher({
    modalCoordinator: deps.modalCoordinator,
    effectRunner: deps.uiEffectRunner,
    getSession: deps.getSession,
    getMcpManager: () => deps.mcpManager,
    getKeymapDispatcher: () => deps.composer.keymapDispatcher,
    getCwd: () => process.cwd(),
    getHomeDir: () => os.homedir(),
    getThemeName: deps.getThemePreference,
    getScreenMode: () => (deps.getScreenModePref() === "inline" ? "classic" : "fullscreen"),
    getEffort: deps.getActiveEffort,
    getReducedMotion: deps.getEffectiveReducedMotion,
    getVerboseTranscript: deps.transcript.isVerbose,
    getShowThinking: deps.transcript.getShowThinking,
    getCopyOnSelect: deps.getCopyOnSelectEnabled,
    getCollapsedReadGroups: deps.getCollapsedReadGroupsEnabled,
    getDiffContextLines: deps.getDiffContextLinesSetting,
    getShowTokenSpeed: deps.getShowTokenSpeedSetting,
    getPromptHistoryRecords: () => deps.composer.promptHistory.getRecords(),
    getWorkspaceFiles: () => deps.composer.workspaceFileIndex.getFiles().slice(0, 500),
    onOpenResumePicker: () => deps.overlayPickers.openResumePicker(),
    onOpenThemePicker: () => deps.overlayPickers.openThemePicker(),
    onOpenRewindModal: () => deps.openRewindModal(),
    onEnterEarnMode: deps.onEnterEarnMode,
    onOpenFileInEditor: (filePath) => deps.openFileInSuspendedEditor(filePath),
    onUpdateChrome: () => {
      deps.composer.syncComposerVisualState()
      deps.chrome.updateChrome()
    },
    onApplyModelSelection: (modelId, effort) => {
      if (effort) {
        deps.setActiveEffort(effort)
        deps.getSession()?.setReasoningEffort(effort)
        saveStoredPreferences({ reasoningEffort: effort })
      }
      void deps.runPrompt(`/model ${modelId}`)
    },
    onApplyLoadedEndpoint: (nextEndpoint) => {
      deps.getSession()?.setEndpoint(nextEndpoint)
      deps.chrome.updateChrome(nextEndpoint)
      if (deps.getTurnCounter() === 0) {
        deps.transcript.transcriptWindow.remountVisible({
          filter: (entry) => entry.kind === "welcome"
        })
      }
      deps.renderer.requestRender()
      void (async () => {
        try {
          const { discoverAvailableModelsDetailed } = await import("../../chat/provider.ts")
          const mode = deps.getActiveMode()
          const discovered = await discoverAvailableModelsDetailed({ mode })
          const session = deps.getSession()
          if (!deps.isClosing() && session) {
            session.updateSelection({
              endpoint: session.getEndpoint(),
              catalog: discovered.models,
              mode,
              cloudAuth: discovered.cloudAuth
            })
            deps.chrome.updateChrome()
            deps.renderer.requestRender()
          }
        } catch {
          // Best-effort catalog label refresh after hot-reload/checkpoint upgrade.
        }
      })()
    },
    isTurnActive: () => deps.turnGuard.isActive(),
    onApplyConfigChanges: (changes, scope = "userSettings") => {
      const settingsPatch: Record<string, unknown> = {}
      const prefsPatch: Record<string, unknown> = {}
      let needsTranscriptRemount = false
      const session = deps.getSession()

      if (typeof changes["theme"] === "string") {
        const nextTheme = changes["theme"] as ThemePreferenceName
        deps.chrome.applyThemeTokensLive(nextTheme)
        prefsPatch["theme"] = nextTheme
        settingsPatch["theme"] = nextTheme
      }
      if (typeof changes["tuiScreenMode"] === "string") {
        const nextMode = changes["tuiScreenMode"] as PreferenceTuiScreenMode
        deps.getActionHandlers().executeTuiModeAction({ kind: "tui-mode", mode: nextMode })
        settingsPatch["tuiScreenMode"] = nextMode
      }
      if (typeof changes["permissionMode"] === "string") {
        session?.setPermissionMode(changes["permissionMode"] as AgentPermissionMode)
        settingsPatch["permissionMode"] = changes["permissionMode"]
      }
      if (typeof changes["reasoningEffort"] === "string") {
        const eff = changes["reasoningEffort"] as ReasoningEffortProfile
        deps.setActiveEffort(eff)
        session?.setReasoningEffort(eff)
        prefsPatch["reasoningEffort"] = eff
        settingsPatch["reasoningEffort"] = eff
      }
      if (typeof changes["verboseTranscript"] === "boolean") {
        deps.transcript.setVerbose(changes["verboseTranscript"])
        settingsPatch["verboseTranscript"] = changes["verboseTranscript"]
      }
      if (typeof changes["showThinking"] === "boolean") {
        deps.transcript.setShowThinking(changes["showThinking"], true)
        settingsPatch["showThinking"] = changes["showThinking"]
      }
      if (typeof changes["reduceMotion"] === "boolean") {
        const nextMotion = changes["reduceMotion"]
        deps.setEffectiveReducedMotion(nextMotion)
        session?.setPrefersReducedMotion(nextMotion)
        settingsPatch["reduceMotion"] = nextMotion
        deps.todoOverlay.sync()
      }
      if (typeof changes["outputStyle"] === "string") {
        session?.setOutputStyle(changes["outputStyle"])
        settingsPatch["outputStyle"] = changes["outputStyle"]
      }
      if (typeof changes["defaultSubagentModel"] === "string") {
        const rawSubModel = changes["defaultSubagentModel"].trim()
        const normalized =
          rawSubModel.length === 0 || rawSubModel.toLowerCase() === "inherit"
            ? undefined
            : rawSubModel
        deps.setActiveSubagentModel(normalized)
        session?.setSubagentModel(normalized)
        prefsPatch["subagentModel"] = normalized ?? ""
        settingsPatch["subagentModel"] = normalized ?? "inherit"
      }
      if (typeof changes["copyOnSelect"] === "boolean") {
        const v = changes["copyOnSelect"]
        deps.setCopyOnSelectEnabled(v)
        settingsPatch["copyOnSelect"] = v
      }
      if (typeof changes["collapsedReadGroups"] === "boolean") {
        const v = changes["collapsedReadGroups"]
        deps.setCollapsedReadGroupsEnabled(v)
        needsTranscriptRemount = true
        settingsPatch["collapsedReadGroups"] = v
      }
      if (typeof changes["diffContextLines"] === "number") {
        const v = changes["diffContextLines"]
        deps.setDiffContextLinesSetting(v)
        settingsPatch["diffContextLines"] = v
      }
      if (typeof changes["showTokenSpeed"] === "boolean") {
        const v = changes["showTokenSpeed"]
        deps.setShowTokenSpeedSetting(v)
        needsTranscriptRemount = true
        settingsPatch["showTokenSpeed"] = v
      }
      if (typeof changes["osc8Hyperlinks"] === "boolean") {
        deps.setOsc8HyperlinksEnabled(changes["osc8Hyperlinks"])
        needsTranscriptRemount = true
      }
      if (typeof changes["swarmSeeding"] === "boolean") {
        prefsPatch["swarmSeeding"] = changes["swarmSeeding"]
        settingsPatch["swarmSeeding"] = changes["swarmSeeding"]
      }
      for (const k of [
        "autoCompact",
        "autoCompactThresholdPct",
        "mouseCapture",
        "osc8Hyperlinks",
        "desktopNotifications",
        "notificationChannel",
        "tabProgressBar",
        "dynamicWindowTitle"
      ] as const) {
        if (changes[k] !== undefined) settingsPatch[k] = changes[k]
      }
      if (typeof changes["statusLineCommand"] === "string") {
        const nextCmd = changes["statusLineCommand"].trim()
        const slConfig = nextCmd.length > 0 ? { type: "command", command: nextCmd } : undefined
        settingsPatch["statusLine"] = slConfig
        deps.chrome.configureStatusLine(slConfig, process.cwd(), deps.isWorkspaceTrusted())
      }
      if (scope !== "session") {
        if (Object.keys(prefsPatch).length > 0)
          saveStoredPreferences(prefsPatch as Parameters<typeof saveStoredPreferences>[0])
        try {
          persistSettingsPatchToScope(settingsPatch, scope, {
            cwd: process.cwd(),
            homeDir: os.homedir()
          })
          session?.reloadSettingsCascade()
        } catch (err) {
          deps.chrome.pushToast({
            key: "config-save-err",
            tier: "warning",
            message: `Could not persist settings (${scope}): ${errorToString(err)}`
          })
        }
      }
      if (needsTranscriptRemount) deps.transcript.remountVisible()
      deps.chrome.updateChrome()
    },
    onNotice: (text) => deps.transcript.appendNotice(text, deps.getTheme().feedback.info),
    onInsertPrompt: (text, submit, pastedContents) => {
      if (pastedContents && pastedContents.length > 0) {
        deps.composer.restoreHistoryRecord(text, pastedContents)
      } else {
        deps.composer.setComposerText(text)
      }
      if (submit) {
        const expanded = deps.composer.pasteRegistry.expandText(text)
        const display = deps.composer.pasteRegistry.expandTextForDisplay(text)
        const images = deps.composer.imageRegistry.extractReferencedAttachments(text)
        deps.composer.pasteRegistry.clear()
        deps.composer.imageRegistry.clear()
        deps.composer.setComposerText("")
        void deps.runPrompt(expanded, {
          displayUserText: display,
          images: images.length > 0 ? images : undefined
        })
      } else {
        deps.input.focus()
        deps.renderer.requestRender()
      }
    },
    onRedraw: () => {
      if (deps.isClosing()) return
      deps.syncActiveViewport()
      if (deps.modalCoordinator.isOpen())
        deps.modalCoordinator.renderTop(deps.renderer, deps.modalOverlayBox, deps.getTheme())
      else {
        deps.input.focus()
        deps.composer.refreshAutocomplete()
      }
      deps.renderer.requestRender()
    }
  })
}

export function createChatAppSuspendAndEditorHandlers(deps: {
  readonly renderer: CliRenderer
  readonly input: TextareaRenderable
  readonly isInjectedRenderer: boolean
  readonly stderrInterceptor: StderrInterceptor
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly overlayPickers: ReturnType<typeof createOverlayPickerController>
  readonly transcriptSearch: TranscriptSearchController
  readonly chrome: ReturnType<typeof createChromeController>
  readonly terminalTitle: TerminalTitleController
  readonly tabProgress: TabProgressController
  readonly turnGuard: TurnLifecycleGuard
  readonly getApprovalQueue: () => ApprovalQueueController | undefined
  readonly getComposer: () => ComposerController
  readonly getPanelSelectedIndex: () => number | undefined
  readonly getTheme: () => PsionicThemeTokens
  readonly isClosing: () => boolean
}): {
  readonly runSuspendedExternalEditor: (
    initialText: string,
    opts?: { readonly expandPasteRegistry?: boolean | undefined }
  ) => Promise<ReturnType<typeof openInExternalEditor>>
  readonly openFileInSuspendedEditor: (filePath: string) => Promise<boolean>
  readonly onSigContResume: () => void
  readonly suspendToShell: () => Promise<void>
} {
  const runSuspendedExternalEditor = async (
    initialText: string,
    opts?: { readonly expandPasteRegistry?: boolean | undefined }
  ): Promise<ReturnType<typeof openInExternalEditor>> => {
    deps.stderrInterceptor.dispose()
    try {
      await deps.renderer.suspend()
    } catch {
      /* ignore */
    }
    if (!deps.isInjectedRenderer) restoreTerminalDefaultBackgroundSync()
    try {
      return openInExternalEditor(initialText, {
        pasteRegistry: opts?.expandPasteRegistry ? deps.getComposer().pasteRegistry : undefined
      })
    } finally {
      if (!deps.isInjectedRenderer) drainTtyInputSync()
      try {
        await deps.renderer.resume()
      } catch {
        /* ignore */
      }
      if (!deps.isInjectedRenderer) {
        applyTerminalFullBleedBackground(deps.getTheme().surface.ground)
        deps.stderrInterceptor.install()
      }
      const approvalQueue = deps.getApprovalQueue()
      if (
        !deps.modalCoordinator.isOpen() &&
        !deps.overlayPickers.getResumePickerState() &&
        !deps.overlayPickers.getActivePickerState() &&
        !deps.transcriptSearch.isActive() &&
        deps.getPanelSelectedIndex() === undefined &&
        !(approvalQueue?.hasPending() && approvalQueue.isPanelFocused())
      ) {
        deps.input.focus()
      }
      deps.renderer.requestRender()
    }
  }

  const openFileInSuspendedEditor = async (filePath: string): Promise<boolean> => {
    let initialContent = ""
    try {
      if (fs.existsSync(filePath)) initialContent = fs.readFileSync(filePath, "utf8")
    } catch {
      initialContent = ""
    }
    const edited = await runSuspendedExternalEditor(initialContent)
    if (!edited.ok) return false
    if (edited.changed || !fs.existsSync(filePath)) {
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true })
        fs.writeFileSync(filePath, edited.text, "utf8")
      } catch {
        return false
      }
    }
    return true
  }

  const onSigContResume = (): void => {
    if (deps.isClosing()) return
    if (!deps.isInjectedRenderer) drainTtyInputSync()
    void deps.renderer.resume().then(() => {
      if (deps.isClosing()) return
      if (!deps.isInjectedRenderer) {
        applyTerminalFullBleedBackground(deps.getTheme().surface.ground)
        deps.stderrInterceptor.install()
      }
      deps.terminalTitle.setState(deps.turnGuard.isActive() ? "busy" : "idle")
      deps.chrome.updateChrome()
      deps.renderer.requestRender()
    })
  }

  const suspendToShell = async (): Promise<void> => {
    if (process.platform === "win32") {
      deps.chrome.pushToast({
        key: "suspend-win32",
        tier: "info",
        message: "Ctrl+Z job suspend is not supported on Windows."
      })
      return
    }
    deps.tabProgress.clear()
    deps.terminalTitle.reset()
    deps.stderrInterceptor.dispose()
    try {
      await deps.renderer.suspend()
    } catch {
      /* ignore */
    }
    if (!deps.isInjectedRenderer) restoreTerminalSync()
    try {
      process.kill(process.pid, "SIGTSTP")
    } catch {
      onSigContResume()
    }
  }

  return {
    runSuspendedExternalEditor,
    openFileInSuspendedEditor,
    onSigContResume,
    suspendToShell
  }
}

export function attachChatAppMcpElicitationHandler(deps: {
  readonly mcpManager: McpManager
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly renderer: CliRenderer
  readonly syncActiveViewport: () => void
  readonly rerenderTopModalIfOpen: () => void
}): void {
  deps.mcpManager.setElicitationHandler(async (request: McpElicitationRequest) => {
    const { createMcpElicitationHandler, renderElicitationModal } =
      await import("../elicitationModal.ts")
    const handler = createMcpElicitationHandler({
      pushModal: (descriptor) => {
        deps.modalCoordinator.pushDescriptor(descriptor, (r, c, th) =>
          renderElicitationModal(r, c, th, descriptor.getState())
        )
        deps.syncActiveViewport()
        deps.renderer.requestRender()
      },
      onChange: deps.rerenderTopModalIfOpen
    })
    return handler(request)
  })
}

export async function runInteractiveWorkspaceTrustGateIfNeeded<
  TGate extends {
    readonly trusted: boolean
    readonly canonicalPath: string
    readonly artifacts: {
      readonly hasRepoMcpConfig: boolean
      readonly hasRepoSettings: boolean
      readonly hasRepoHooks: boolean
      readonly detectedPaths: ReadonlyArray<string>
    }
  }
>(deps: {
  readonly workspaceTrustEnabled: boolean
  readonly hasCustomTrustPrompt: boolean
  readonly trustGate: TGate
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly mcpManager: McpManager
  readonly chrome: ReturnType<typeof createChromeController>
  readonly syncActiveViewport: () => void
  readonly input: TextareaRenderable
}): Promise<{ readonly shouldExit: boolean; readonly nextGate: TGate }> {
  const { trustGate } = deps
  if (
    !deps.workspaceTrustEnabled ||
    deps.hasCustomTrustPrompt ||
    trustGate.trusted ||
    (!trustGate.artifacts.hasRepoMcpConfig &&
      !trustGate.artifacts.hasRepoSettings &&
      !trustGate.artifacts.hasRepoHooks)
  ) {
    return { shouldExit: false, nextGate: trustGate }
  }
  const trustResult = await promptTrustDialog({
    modalCoordinator: deps.modalCoordinator,
    cwd: process.cwd(),
    canonicalPath: trustGate.canonicalPath,
    artifacts: trustGate.artifacts
  })
  if (trustResult?.action === "exit") {
    return { shouldExit: true, nextGate: trustGate }
  }
  let nextGate = trustGate
  if (trustResult?.trusted) {
    if (trustResult.persist) {
      const { trustWorkspace } = await import("../../runtime/trust.ts")
      trustWorkspace(trustGate.canonicalPath, { source: "interactive" })
    }
    nextGate = { ...trustGate, trusted: true, source: "interactive", phase: 2 } as TGate
    deps.mcpManager.setWorkspaceTrusted(true)
    deps.chrome.pushToast({
      key: "workspace-trusted",
      tier: "success",
      message: "Workspace trusted — repo MCP, settings, and hooks enabled."
    })
  } else {
    deps.chrome.pushToast({
      key: "workspace-safe-mode",
      tier: "warning",
      message: "Running in safe mode (untrusted workspace). Use /trust to trust later."
    })
  }
  deps.syncActiveViewport()
  deps.input.focus()
  deps.chrome.updateChrome()
  return { shouldExit: false, nextGate }
}
