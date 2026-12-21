/**
 * Fullscreen non-stack picker controller (model, theme, config, MCP, resume) and
 * transcript search overlay backed by `RenderSlot`.
 */
import type { BoxRenderable, CliRenderer, Renderable } from "@opentui/core"
import { ensureCloudPrimaryModelsInCatalog } from "../../chat/primaryModelCycle.ts"
import { withDownloadableLocalModelsForPicker } from "../../chat/provider.ts"
import {
  listSavedSessions,
  loadSavedSession,
  type LoadedSession,
  type SavedSessionSummary
} from "../../chat/transcript.ts"
import type { TuiSessionController } from "../../contracts/sessionView.ts"
import type { McpManager } from "../../mcp/client.ts"
import {
  TranscriptSearchController,
  computePickerVisibleCount,
  createConfigPickerState,
  createMcpPickerState,
  createModelPickerState,
  createThemePickerState,
  reduceInteractivePickerKey,
  renderInteractivePicker,
  renderTranscriptSearchOverlay,
  type ConfigItemPayload,
  type ConfigSettingKey,
  type InteractivePickerItem,
  type InteractivePickerState,
  type McpPickerPayload,
  type ThemePickerPayload
} from "../interactivePickers.ts"
import type { ResumePickerState } from "../resumePicker.ts"
import { RenderSlot } from "../state/renderSlot.ts"
import type { PsionicThemeTokens, ThemePreferenceName } from "../theme.ts"
import { loadModalModule, loadModalModuleSync } from "./lazyModalRegistryAndCoordinator.ts"

export interface OverlayPickerControllerDeps {
  readonly renderer: CliRenderer
  readonly resumePickerBox: BoxRenderable
  readonly overlayPickerBox: BoxRenderable
  readonly transcriptSearch: TranscriptSearchController
  readonly mcpManager: McpManager
  readonly getTheme: () => PsionicThemeTokens
  readonly getThemePreference: () => ThemePreferenceName
  readonly getThemeName: () => string
  readonly getSession: () => TuiSessionController | undefined
  readonly isTurnActive: () => boolean
  readonly buildConfigSnapshot: () => Parameters<typeof createConfigPickerState>[0]
  readonly onApplyThemeLive: (name: ThemePreferenceName) => void
  readonly onSaveThemePreference: (name: ThemePreferenceName) => void
  readonly onApplyConfigToggle: (payload: ConfigItemPayload) => void
  readonly onApplyLoadedSession: (loaded: LoadedSession, isAtif: boolean) => void
  readonly onAppendNotice: (text: string, color: string) => void
  readonly onStopSpinner: (notice?: string, color?: string) => void
  readonly onCloseAutocomplete: () => void
  readonly onClearPanelAndSubagent: (opts?: { readonly clearSubagent?: boolean }) => void
  readonly onSyncViewport: () => void
  readonly onFocusInput: () => void
  readonly onBlurInput: () => void
  readonly onRunPrompt: (raw: string) => Promise<void>
}

export interface OverlayPickerController {
  readonly getResumePickerState: () => ResumePickerState | undefined
  readonly getActivePickerState: () => InteractivePickerState<unknown> | undefined
  readonly clearResumePickerState: () => void
  readonly refreshInteractiveOverlay: () => void
  readonly refreshResumePicker: () => void
  readonly closeInteractiveOverlay: (opts?: { readonly cancelled?: boolean }) => void
  readonly closeResumePicker: (opts?: { readonly cancelled?: boolean }) => void
  readonly openModelPicker: () => void
  readonly openThemePicker: () => void
  readonly openConfigPicker: () => void
  readonly openMcpPicker: () => void
  readonly openTranscriptSearch: (initialQuery?: string) => void
  readonly openResumePicker: (showAllProjects?: boolean) => void
  readonly dispatchResumePickerKey: (keyInput: {
    readonly name?: string | undefined
    readonly sequence?: string | undefined
    readonly ctrl?: boolean | undefined
    readonly meta?: boolean | undefined
    readonly shift?: boolean | undefined
  }) => void
  readonly dispatchActivePickerKey: (keyInput: {
    readonly name?: string | undefined
    readonly sequence?: string | undefined
    readonly ctrl?: boolean | undefined
    readonly meta?: boolean | undefined
    readonly shift?: boolean | undefined
  }) => void
  readonly refreshConfigPickerIfOpen: (selectedKey: ConfigSettingKey) => void
}

/** Manages fullscreen non-stack pickers (model, theme, config, MCP, resume) and transcript search overlay via `RenderSlot`. */
export function createOverlayPickerController(
  deps: OverlayPickerControllerDeps
): OverlayPickerController {
  const { renderer, resumePickerBox, overlayPickerBox, transcriptSearch, mcpManager } = deps
  const resumeSlot = new RenderSlot<Renderable, BoxRenderable>(resumePickerBox)
  const overlaySlot = new RenderSlot<Renderable, BoxRenderable>(overlayPickerBox)
  let resumePickerState: ResumePickerState | undefined
  let activePickerState: InteractivePickerState<unknown> | undefined
  let themeBeforePicker: ThemePreferenceName | undefined

  const getViewportSize = (): { readonly width: number; readonly height: number } => ({
    width: typeof renderer.width === "number" && renderer.width > 20 ? renderer.width : 100,
    height: Math.max(
      12,
      (typeof renderer.height === "number" && renderer.height > 12 ? renderer.height : 30) - 7
    )
  })

  const closeInteractiveOverlay = (opts: { readonly cancelled?: boolean } = {}): void => {
    const hadPicker = activePickerState !== undefined
    const hadSearch = transcriptSearch.isActive()
    if (!hadPicker && !hadSearch) return
    if (opts.cancelled && hadPicker && activePickerState?.kind === "theme" && themeBeforePicker) {
      deps.onApplyThemeLive(themeBeforePicker)
    }
    themeBeforePicker = undefined
    activePickerState = undefined
    if (hadSearch) transcriptSearch.close()
    overlaySlot.clear()
    deps.onSyncViewport()
    deps.onFocusInput()
    if (opts.cancelled && !deps.isTurnActive())
      deps.onStopSpinner("Cancelled", deps.getTheme().text.muted)
    renderer.requestRender()
  }

  const handleInteractivePickerSelect = (item: InteractivePickerItem<unknown>): void => {
    const kind = activePickerState?.kind
    if (!kind) return
    if (kind === "model") {
      closeInteractiveOverlay()
      void deps.onRunPrompt(`/model ${(item.payload as { readonly id: string }).id}`)
    } else if (kind === "theme") {
      const payload = item.payload as ThemePickerPayload
      themeBeforePicker = undefined
      closeInteractiveOverlay()
      deps.onSaveThemePreference(payload.name)
      deps.onApplyThemeLive(payload.name)
      deps.onAppendNotice(
        `Switched theme to '${payload.name}' (${deps.getThemeName()}).`,
        deps.getTheme().feedback.success
      )
    } else if (kind === "config") {
      deps.onApplyConfigToggle(item.payload as ConfigItemPayload)
    } else if (kind === "mcp") {
      const payload = item.payload as McpPickerPayload
      closeInteractiveOverlay()
      void deps.onRunPrompt(
        `/mcp ${payload.status === "connected" ? "disconnect" : "connect"} ${payload.serverName}`
      )
    }
  }

  const refreshInteractiveOverlay = (): void => {
    const size = getViewportSize()
    if (transcriptSearch.isActive()) {
      overlaySlot.renderInto((box) => {
        renderTranscriptSearchOverlay(renderer, box, deps.getTheme(), transcriptSearch, size.width)
      })
      renderer.requestRender()
      return
    }
    const pickerState = activePickerState
    if (!pickerState) {
      overlaySlot.clear()
      return
    }
    overlaySlot.renderInto((box) => {
      renderInteractivePicker(renderer, box, deps.getTheme(), {
        state: pickerState,
        viewportWidth: size.width,
        viewportHeight: size.height,
        onFocusIndex: (idx) => {
          if (activePickerState) activePickerState = { ...activePickerState, selectedIndex: idx }
        },
        onSelectItem: handleInteractivePickerSelect
      })
    })
    renderer.requestRender()
  }

  const openInteractivePicker = (state: InteractivePickerState<unknown>): void => {
    deps.onCloseAutocomplete()
    resumePickerState = undefined
    resumeSlot.clear()
    transcriptSearch.close()
    deps.onClearPanelAndSubagent()
    activePickerState = state
    if (state.kind === "theme") themeBeforePicker = deps.getThemePreference()
    deps.onBlurInput()
    deps.onSyncViewport()
    renderer.requestRender()
  }

  const closeResumePicker = (opts: { readonly cancelled?: boolean } = {}): void => {
    if (!resumePickerState) return
    resumePickerState = undefined
    resumeSlot.clear()
    deps.onSyncViewport()
    deps.onFocusInput()
    if (opts.cancelled) deps.onStopSpinner("Resume cancelled", deps.getTheme().text.muted)
    renderer.requestRender()
  }

  const selectResumeSession = (chosen: SavedSessionSummary): void => {
    const showAll = resumePickerState?.showAllProjects ?? false
    resumePickerState = undefined
    resumeSlot.clear()
    deps.onClearPanelAndSubagent({ clearSubagent: true })
    deps.onSyncViewport()
    const loaded = loadSavedSession(chosen.sessionId, { cwd: showAll ? undefined : process.cwd() })
    if (!loaded) {
      deps.onAppendNotice(
        `Could not load session '${chosen.sessionId.slice(-8)}'.`,
        deps.getTheme().feedback.warning
      )
      deps.onFocusInput()
      renderer.requestRender()
      return
    }
    deps.onApplyLoadedSession(loaded, false)
    deps.onFocusInput()
    renderer.requestRender()
  }

  const refreshResumePicker = (): void => {
    const current = resumePickerState
    if (!current) {
      resumeSlot.clear()
      return
    }
    const mod = loadModalModuleSync("resumePicker")
    if (!mod) {
      void loadModalModule("resumePicker").then(() => {
        if (resumePickerState) refreshResumePicker()
      })
      return
    }
    const size = getViewportSize()
    resumeSlot.renderInto((box) => {
      mod.renderResumePicker(renderer, box, deps.getTheme(), {
        state: current,
        cwd: process.cwd(),
        viewportWidth: size.width,
        viewportHeight: size.height,
        onFocusIndex: (index) => {
          if (resumePickerState) resumePickerState = { ...resumePickerState, selectedIndex: index }
        },
        onSelectSession: selectResumeSession
      })
    })
    renderer.requestRender()
  }

  return {
    getResumePickerState: () => resumePickerState,
    getActivePickerState: () => activePickerState,
    clearResumePickerState: () => {
      resumePickerState = undefined
      resumeSlot.clear()
    },
    refreshInteractiveOverlay,
    refreshResumePicker,
    closeInteractiveOverlay,
    closeResumePicker,
    openModelPicker: () => {
      const s = deps.getSession()
      const models = withDownloadableLocalModelsForPicker(
        ensureCloudPrimaryModelsInCatalog(s?.getCatalog() ?? [], s?.getCloudAuth()),
        { cloudAuth: s?.getCloudAuth() }
      )
      if (models.length === 0) {
        deps.onAppendNotice("No models available in catalog yet.", deps.getTheme().feedback.warning)
        return
      }
      const ep = s?.getEndpoint()
      openInteractivePicker(
        createModelPickerState({
          models,
          activeModel: ep ? { id: ep.model, baseUrl: ep.baseUrl } : undefined
        })
      )
    },
    openThemePicker: () =>
      openInteractivePicker(createThemePickerState({ activeTheme: deps.getThemePreference() })),
    openConfigPicker: () =>
      openInteractivePicker(createConfigPickerState(deps.buildConfigSnapshot())),
    openMcpPicker: () => openInteractivePicker(createMcpPickerState(mcpManager.listServers())),
    openTranscriptSearch: (initialQuery = "") => {
      deps.onCloseAutocomplete()
      resumePickerState = undefined
      resumeSlot.clear()
      activePickerState = undefined
      deps.onClearPanelAndSubagent()
      transcriptSearch.open(deps.getSession()?.getExportHistory() ?? [], initialQuery)
      deps.onBlurInput()
      deps.onSyncViewport()
      renderer.requestRender()
    },
    openResumePicker: (showAllProjects = false) => {
      deps.onCloseAutocomplete()
      deps.onClearPanelAndSubagent()
      let effectiveShowAll = showAllProjects
      let sessions = listSavedSessions({
        cwd: showAllProjects ? undefined : process.cwd(),
        limit: 100
      })
      if (!showAllProjects && sessions.length === 0) {
        const all = listSavedSessions({ limit: 100 })
        if (all.length > 0) {
          effectiveShowAll = true
          sessions = all
        }
      }
      if (sessions.length === 0) {
        deps.onAppendNotice(
          `No saved sessions found to resume for ${process.cwd()}.`,
          deps.getTheme().feedback.warning
        )
        return
      }
      void loadModalModule("resumePicker").then((mod) => {
        resumePickerState = mod.createResumePickerState({
          sessions,
          currentSessionId: deps.getSession()?.getTranscriptSessionId(),
          showAllProjects: effectiveShowAll
        })
        deps.onBlurInput()
        deps.onSyncViewport()
        renderer.requestRender()
      })
    },
    dispatchResumePickerKey: (keyInput) => {
      if (!resumePickerState) return
      const mod = loadModalModuleSync("resumePicker")
      if (!mod) return
      const reduced = mod.reduceResumePickerKey(
        resumePickerState,
        keyInput,
        mod.computeResumeVisibleCount(getViewportSize().height)
      )
      resumePickerState = reduced.state
      if (reduced.action.type === "cancel") {
        closeResumePicker({ cancelled: true })
        return
      }
      if (reduced.action.type === "select") {
        selectResumeSession(reduced.action.session)
        return
      }
      if (reduced.action.type === "toggle-all-projects") {
        const nextShowAll = !resumePickerState.showAllProjects
        resumePickerState = mod.createResumePickerState({
          sessions: listSavedSessions({ cwd: nextShowAll ? undefined : process.cwd(), limit: 100 }),
          currentSessionId: deps.getSession()?.getTranscriptSessionId(),
          showAllProjects: nextShowAll,
          searchQuery: resumePickerState.searchQuery
        })
      } else if (reduced.action.type === "open-preview") {
        resumePickerState = {
          ...resumePickerState,
          mode: "preview",
          previewSession: loadSavedSession(reduced.action.session.sessionId, {
            cwd: resumePickerState.showAllProjects ? undefined : process.cwd()
          })
        }
      }
      refreshResumePicker()
    },
    dispatchActivePickerKey: (keyInput) => {
      if (!activePickerState) return
      const reduced = reduceInteractivePickerKey(
        activePickerState,
        keyInput,
        computePickerVisibleCount(getViewportSize().height, activePickerState.showPreview)
      )
      activePickerState = reduced.state
      if (reduced.action.type === "cancel") {
        closeInteractiveOverlay({ cancelled: true })
        return
      }
      if (reduced.action.type === "select") {
        handleInteractivePickerSelect(reduced.action.item)
        return
      }
      if (reduced.action.type === "focus-changed" && activePickerState.kind === "theme") {
        deps.onApplyThemeLive((reduced.action.item.payload as ThemePickerPayload).name)
      }
      if (reduced.action.type === "custom" && activePickerState.kind === "mcp") {
        const { verb, item } = reduced.action
        if (verb === "refresh") {
          mcpManager.refreshDiscovery()
          activePickerState = createMcpPickerState(mcpManager.listServers())
          refreshInteractiveOverlay()
          deps.onStopSpinner("Refreshed MCP server discovery.", deps.getTheme().text.muted)
          return
        }
        if (item) {
          closeInteractiveOverlay()
          void deps.onRunPrompt(`/mcp ${verb} ${(item.payload as McpPickerPayload).serverName}`)
          return
        }
      }
      refreshInteractiveOverlay()
    },
    refreshConfigPickerIfOpen: (selectedKey) => {
      if (activePickerState?.kind === "config") {
        activePickerState = createConfigPickerState(deps.buildConfigSnapshot(), selectedKey)
        refreshInteractiveOverlay()
      }
    }
  }
}
