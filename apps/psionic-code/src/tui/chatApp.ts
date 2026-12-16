/**
 * Layer 7 — Interactive fullscreen `@opentui/core` chat application for Psionic Code.
 *
 * Mirrors Claude Code's exact fullscreen screen geometry and 5-tier intensity hierarchy
 * on OpenAgents' Darklit v2 (`#000000`) palette:
 * - No persistent top header bar — scrollable transcript opens with a 3-line Condensed
 *   Welcome Header (Psionic `Ψ` emblem + bold title/muted version, model/mode, cwd).
 * - Strict 2-column vertical alignment rail: every glyph (`❯`, `∴`, `⏺`, `✻`) sits on
 *   column 1 and every content block starts on column 3.
 * - Borderless `∴` thinking blocks, 2-row `⏺ tool(args)` + `  ⎿  result` trees, `⏺`
 *   assistant markdown responses with right-aligned `tok/s` footers, full-width subtle
 *   user message bands, animated spinner row, edge-to-edge top/bottom `───` composer
 *   rules, and a split two-column bottom footer.
 */
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import {
  BoxRenderable,
  ScrollBoxRenderable,
  StyledText,
  TextRenderable,
  TextareaRenderable,
  bold,
  createCliRenderer,
  fg,
  setRenderLibPath,
  t,
  type CliRenderer,
  type KeyEvent,
  type MarkdownRenderable,
  type PasteEvent,
  type Renderable,
  type SyntaxStyle
} from "@opentui/core"
import {
  listGitCheckpoints,
  restoreGitCheckpoint,
  saveGitCheckpoint
} from "@openagentsinc/agent/checkpoints/gitCheckpointer.ts"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { cloudCapabilities } from "#capabilities/cloud"
import { tbenchCapabilities } from "#capabilities/tbench"
import type { ComposerTBenchTaskOption } from "@openagentsinc/shared/composer-tbench.ts"
import {
  copyPathToClipboard,
  exportSession,
  exportSubagentAtif,
  formatExportNotice,
  importAtifFile,
  resolveAtifFilePath
} from "../chat/atif.ts"
import { formatGoalFooterBadge } from "../chat/goalMode.ts"
import {
  formatRsiFooterBadge,
  invokeOpenAgentsRsiAction
} from "../chat/rsiMode.ts"
import { PromptHistoryController } from "../chat/history.ts"
import {
  discoverInstalledLocalDecisionServer,
  ensureLocalDecisionServer,
  ensureLocalPsionicServer,
  localPsionicProviderName,
  probePsionicServerProps
} from "../chat/localPsionic.ts"
import {
  formatPermissionModeLabel,
  nextPermissionMode,
  type ToolApprovalDecision,
  type ToolApprovalRequest
} from "../chat/permissions.ts"
import {
  DEFAULT_DECODER_HARNESS_PROFILE,
  DEFAULT_REASONING_EFFORT,
  readStoredPreferences,
  saveStoredPreferences,
  type DecoderHarnessProfile,
  type EditorMode,
  type PreferenceTuiScreenMode,
  type ReasoningEffortProfile,
  type ScreenModePreference
} from "../chat/preferences.ts"
import {
  ChatTurnEvent,
  discoverAvailableModelsDetailed,
  resolveChatSelection,
  type ChatEndpoint,
  type ChatImageAttachment,
  type ChatTurnMetrics,
  type ExecutionMode
} from "../chat/provider.ts"
import type { SlashActionResult } from "../chat/commandRegistry.ts"
import { ChatSession } from "../chat/session.ts"
import { ShutdownCoordinator, restoreTerminalSync } from "../runtime/shutdown.ts"
import type { TBenchProgressCallbacks } from "@openagentsinc/agent/q/tbench/tbenchTypes.ts"
import { runSubagentFollowUp } from "../chat/subagent.ts"
import {
  createSessionTranscript,
  listSavedSessions,
  loadSavedSession,
  openExistingSessionTranscript,
  type LoadedSession,
  type SavedSessionSummary
} from "../chat/transcript.ts"
import { McpManager } from "../mcp/client.ts"
import { ensureLoopbackNoProxy } from "../runtime/network.ts"
import { resolveWorkspaceTrustGate } from "../runtime/trust.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"
import {
  ApprovalQueueController,
  renderApprovalPanel
} from "./approvalPanel.ts"
import {
  BUILTIN_SLASH_COMMANDS,
  WorkspaceFileIndex,
  applyAutocompleteItem,
  computeAutocompleteItems,
  renderAutocompletePopup,
  type AutocompleteItem
} from "./autocomplete.ts"
import {
  buildInlineDiffFromToolArgs,
  createDiffBlockRenderable,
  readWorkspaceGitDiff
} from "./diff.ts"
import {
  COMPOSER_KEY_BINDINGS,
  LiveThroughputTracker,
  MAX_COMPOSER_LINES,
  MIN_COMPOSER_LINES,
  PSIONIC_EMBLEM_LINES,
  PSIONIC_GLYPHS,
  formatDisplayPath,
  formatElapsedSeconds,
  formatEndpointBackend,
  formatFooterLeft,
  formatFooterRight,
  formatHarnessBadge,
  formatModelDisplayName,
  formatTurnMetrics,
  formatUserMessageForDisplay
} from "./layout.ts"
import { createPsionicMarkdownRenderable } from "./markdown.ts"
import {
  PromptQueue,
  TurnLifecycleGuard,
  isSafeImmediateSlashCommand,
  renderPromptQueueBar,
  type PromptQueuePriority
} from "./promptQueue.ts"
import {
  PSIONIC_LOADER_INTERVAL_MS,
  renderPsionicInlineSegments
} from "./psionicLoader.ts"
import {
  computeResumeVisibleCount,
  createResumePickerState,
  keyEventToResumeInput,
  reduceResumePickerKey,
  renderResumePicker,
  type ResumePickerState
} from "./resumePicker.ts"
import {
  SUBAGENT_FADE_TICK_MS,
  SubagentFadeTracker,
  SubagentViewController,
  renderSubagentChat,
  renderSubagentPanel
} from "./subagentView.ts"
import {
  DEFAULT_SPLIT_FOOTER_HEIGHT,
  StderrInterceptor,
  preferenceToOpenTuiScreenMode,
  resolveTuiScreenMode,
  shouldEnableMouseCapture,
  writeOsc52Clipboard,
  type ResolvedTuiScreenMode
} from "./terminalProtocol.ts"
import { createPsionicThinkingBlock, type ThinkingBlockHandle } from "./thinkingBlock.ts"
import {
  ComposerUndoStack,
  ImageAttachmentRegistry,
  PasteRegistry,
  PromptStash,
  ReverseHistorySearch,
  openInExternalEditor
} from "./composerHelpers.ts"
import {
  TranscriptSearchController,
  computePickerVisibleCount,
  createConfigPickerState,
  createMcpPickerState,
  createModelPickerState,
  createThemePickerState,
  formatFooterUsageMetrics,
  keyEventToPickerInput,
  reduceInteractivePickerKey,
  renderInteractivePicker,
  renderTranscriptSearchOverlay,
  type ConfigItemPayload,
  type ConfigSettingKey,
  type InteractivePickerItem,
  type InteractivePickerState,
  type McpPickerPayload,
  type ThemePickerPayload
} from "./interactivePickers.ts"
import { KeymapDispatcher } from "./keymap.ts"
import {
  AdaptiveFlushScheduler,
  VirtualizedTranscriptWindow,
  formatEarlierItemsIndicator,
  formatLaterItemsIndicator
} from "./transcriptWindow.ts"
import {
  createPsionicSyntaxStyle,
  createPsionicThinkingSyntaxStyle,
  resolveThemePreset,
  type PsionicThemeTokens,
  type ThemePreferenceName,
  type ThemePresetName
} from "./theme.ts"
import {
  createVimState,
  formatVimModeBadge,
  getVimVisualRange,
  reduceVimKey,
  syncVimBuffer,
  type VimState
} from "./vim.ts"

export { formatHarnessBadge, formatTurnMetrics }

export interface LaunchChatTuiOptions {
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly subagentModel?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly decoderHarness?: DecoderHarnessProfile | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentEffort?: ReasoningEffortProfile | "inherit" | undefined
  readonly resume?: string | undefined
  readonly themeName?: ThemePreferenceName | undefined
  readonly theme?: PsionicThemeTokens | undefined
  readonly tuiScreenMode?: PreferenceTuiScreenMode | undefined
  readonly maxMountedTranscriptItems?: number | undefined
  readonly goal?: string | undefined
  readonly goalBudget?: number | undefined
  readonly rsi?: string | undefined
  readonly rsiBench?: string | undefined
  readonly rsiCapUsdMicros?: number | undefined
  readonly rsiCloud?: boolean | undefined
  readonly maxContinuations?: number | undefined
  readonly persistent?: boolean | undefined
  readonly coordinatorMode?: boolean | undefined
  readonly trustWorkspace?: boolean | undefined
  readonly promptForWorkspaceTrust?:
    | ((request: {
        readonly cwd: string
        readonly canonicalPath: string
      }) => Promise<boolean>)
    | undefined
}

interface ToolTreeRow {
  readonly box: BoxRenderable
  readonly dot: TextRenderable
  readonly result: TextRenderable
}

const CTRL_C_EXIT_WINDOW_MS = 1800
const PAGE_SCROLL_LINES = 10
const SPINNER_INTERVAL_MS = PSIONIC_LOADER_INTERVAL_MS

async function shutdownRenderer(renderer: CliRenderer): Promise<void> {
  if (renderer.isDestroyed) {
    await renderer.closed.catch(() => {})
    return
  }
  if (renderer.externalOutputMode === "capture-stdout") {
    renderer.externalOutputMode = "passthrough"
  }
  if (!renderer.isDestroyed) {
    renderer.destroy()
  }
  await renderer.closed.catch(() => {})
}

function configureBundledOpenTuiRenderLib(): void {
  const libFileName =
    process.platform === "darwin"
      ? "libopentui.dylib"
      : process.platform === "win32"
        ? "opentui.dll"
        : "libopentui.so"
  const candidates: Array<string> = []
  const bundledDir = process.env["OA_PSIONIC_BUNDLED_BIN_DIR"]?.trim()
  if (bundledDir) {
    candidates.push(path.join(bundledDir, libFileName))
  }
  if (process.execPath) {
    candidates.push(path.join(path.dirname(process.execPath), libFileName))
  }
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) {
        setRenderLibPath(candidate)
        return
      }
    } catch {
      // ignore missing candidate or already-resolved render lib
    }
  }
}

export async function launchChatTui(options: LaunchChatTuiOptions = {}): Promise<void> {
  ensureLoopbackNoProxy()
  configureBundledOpenTuiRenderLib()
  const systemPrompt = options.systemPrompt
  const initialSavedPrefs = readStoredPreferences()
  let activeThemePreference: ThemePreferenceName =
    options.themeName ?? initialSavedPrefs?.theme ?? "dark"
  const resolvedTheme = resolveThemePreset(activeThemePreference)
  let theme = options.theme ?? resolvedTheme.tokens
  let activeThemeName: ThemePresetName = resolvedTheme.name
  let activeMode: ExecutionMode = cloudCapabilities.cloudEnabled
    ? (options.mode ?? initialSavedPrefs?.mode ?? "auto")
    : "local"
  let editorMode: EditorMode = initialSavedPrefs?.editorMode ?? "normal"
  let screenModePref: ScreenModePreference = initialSavedPrefs?.screenMode ?? "alternate-screen"
  let vimState: VimState = createVimState({ mode: "insert" })
  const pasteRegistry = new PasteRegistry()
  const imageRegistry = new ImageAttachmentRegistry()
  const promptStash = new PromptStash()
  const undoStack = new ComposerUndoStack()
  const reverseSearch = new ReverseHistorySearch()
  const transcriptSearch = new TranscriptSearchController()
  const keymapDispatcher = new KeymapDispatcher()
  const displayCwd = formatDisplayPath(process.cwd(), os.homedir())
  const trustGate = await resolveWorkspaceTrustGate(process.cwd(), {
    trustWorkspaceFlag: options.trustWorkspace,
    headless: false,
    promptForTrust: options.promptForWorkspaceTrust
      ? (req) => options.promptForWorkspaceTrust!({ cwd: req.cwd, canonicalPath: req.canonicalPath })
      : undefined
  })
  const workspaceFileIndex = new WorkspaceFileIndex(process.cwd())
  void workspaceFileIndex.warmAsync()
  const mcpManager = new McpManager({
    cwd: process.cwd(),
    trustedWorkspace: trustGate.trusted
  })
  let showThinking = true
  let autocompleteItems: ReadonlyArray<AutocompleteItem> = []
  let autocompleteIndex = 0
  let pendingHistoryText: string | undefined
  let activeHarness: DecoderHarnessProfile =
    options.decoderHarness ?? initialSavedPrefs?.decoderHarness ?? DEFAULT_DECODER_HARNESS_PROFILE
  if (options.decoderHarness !== undefined) {
    saveStoredPreferences({ decoderHarness: options.decoderHarness })
  }
  let activeEffort: ReasoningEffortProfile =
    options.reasoningEffort ?? initialSavedPrefs?.reasoningEffort ?? DEFAULT_REASONING_EFFORT
  if (options.reasoningEffort !== undefined) {
    saveStoredPreferences({ reasoningEffort: options.reasoningEffort })
  }
  let activeSubagentModel: string | undefined =
    options.subagentModel ?? initialSavedPrefs?.subagentModel
  if (options.subagentModel !== undefined) {
    const normalized =
      options.subagentModel.trim().toLowerCase() === "inherit" ? "" : options.subagentModel.trim()
    activeSubagentModel = normalized.length > 0 ? normalized : undefined
    saveStoredPreferences({ subagentModel: normalized })
  }
  const parseOptionalEffort = (raw: string | undefined): ReasoningEffortProfile | undefined => {
    if (!raw || raw.trim().length === 0 || raw.trim().toLowerCase() === "inherit") return undefined
    const v = raw.trim().toLowerCase()
    if (
      v === "off" ||
      v === "low" ||
      v === "medium" ||
      v === "high" ||
      v === "xhigh" ||
      v === "auto"
    ) {
      return v
    }
    return undefined
  }
  let activeSubagentEffort: ReasoningEffortProfile | undefined =
    options.subagentEffort === "inherit"
      ? undefined
      : (options.subagentEffort ?? parseOptionalEffort(initialSavedPrefs?.subagentEffort))
  if (options.subagentEffort !== undefined) {
    const persisted = options.subagentEffort === "inherit" ? "" : options.subagentEffort
    saveStoredPreferences({ subagentEffort: persisted })
  }
  if (options.tuiScreenMode !== undefined) {
    saveStoredPreferences({ tuiScreenMode: options.tuiScreenMode })
  }
  let resolvedScreenMode: ResolvedTuiScreenMode = resolveTuiScreenMode({
    cliMode: options.tuiScreenMode,
    preferenceMode: initialSavedPrefs?.tuiScreenMode,
    env: process.env,
    columns: process.stdout.isTTY ? process.stdout.columns : undefined
  })

  const stderrInterceptor = new StderrInterceptor()
  stderrInterceptor.install()
  let renderer: CliRenderer
  try {
    renderer = await createCliRenderer({
      screenMode: resolvedScreenMode.screenMode,
      ...(resolvedScreenMode.screenMode === "split-footer"
        ? { footerHeight: DEFAULT_SPLIT_FOOTER_HEIGHT }
        : {}),
      backgroundColor: theme.surface.ground,
      exitOnCtrlC: false,
      useKittyKeyboard: { disambiguate: true, alternateKeys: true },
      useMouse: shouldEnableMouseCapture()
    })
  } catch (err) {
    stderrInterceptor.dispose()
    throw err
  }

  let terminalFocused = true
  let activeFlushScheduler: AdaptiveFlushScheduler | undefined
  renderer.on("focus", () => {
    terminalFocused = true
    activeFlushScheduler?.setTerminalFocused(true)
  })
  renderer.on("blur", () => {
    terminalFocused = false
    activeFlushScheduler?.setTerminalFocused(false)
  })

  let syntaxStyle: SyntaxStyle = createPsionicSyntaxStyle(renderer.nativeScene, theme)
  let thinkingSyntaxStyle: SyntaxStyle = createPsionicThinkingSyntaxStyle(
    renderer.nativeScene,
    theme
  )
  const thinkingBlocks: Array<ThinkingBlockHandle> = []
  const disposeThinkingBlocks = (): void => {
    for (const block of thinkingBlocks) {
      block.dispose()
    }
    thinkingBlocks.length = 0
  }

  let session: ChatSession | undefined
  let activeAbort: AbortController | undefined
  const turnGuard = new TurnLifecycleGuard()
  let activeTurnGeneration: number | undefined
  const promptQueue = new PromptQueue()
  let typingGuardRefreshTimer: ReturnType<typeof setTimeout> | undefined
  let lastCtrlCAt = 0
  let closing = false
  let turnCounter = 0

  // Animated Claude Code-style spinner state for the row directly above the composer rule.
  let spinnerTimer: ReturnType<typeof setInterval> | undefined
  let spinnerFrameIndex = 0
  let spinnerVerb = ""
  let spinnerStartedAt: number | undefined
  let spinnerShowInterrupt = false

  // Claude Code CoordinatorTaskPanel state (lines below input bar + active chat view)
  let viewingSubagentId: string | undefined
  let panelSelectedIndex: number | undefined
  let panelTickTimer: ReturnType<typeof setInterval> | undefined
  let panelTickIntervalMs = 0
  const subagentFadeTracker = new SubagentFadeTracker()
  let unsubscribeSubagents: (() => void) | undefined
  let appliedInitialResume = false
  let appliedInitialGoal = false
  const promptHistory = new PromptHistoryController()

  const DEFAULT_PLACEHOLDER = 'Try "explain this codebase" or /help'

  let resolveExit!: () => void
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve
  })

  // --- Fullscreen Shell (no persistent top header bar, exact FullscreenLayout.tsx structure) ---
  const shell = new BoxRenderable(renderer, {
    id: "psionic-shell",
    width: "100%",
    height: "100%",
    flexDirection: "column",
    backgroundColor: theme.surface.ground
  })

  const viewportBox = new BoxRenderable(renderer, {
    id: "psionic-viewport",
    flexGrow: 1,
    width: "100%",
    flexDirection: "column"
  })

  const scrollBox = new ScrollBoxRenderable(renderer, {
    id: "psionic-transcript",
    flexGrow: 1,
    width: "100%",
    stickyScroll: true,
    stickyStart: "bottom",
    scrollY: true,
    flexDirection: "column",
    gap: 1,
    paddingTop: 1,
    paddingBottom: 1
  })

  const subagentScrollBox = new ScrollBoxRenderable(renderer, {
    id: "psionic-subagent-transcript",
    flexGrow: 1,
    width: "100%",
    stickyScroll: true,
    stickyStart: "bottom",
    scrollY: true,
    flexDirection: "column",
    paddingTop: 1,
    paddingBottom: 1
  })

  const resumePickerBox = new BoxRenderable(renderer, {
    id: "psionic-resume-picker",
    flexGrow: 1,
    width: "100%",
    flexDirection: "column",
    paddingLeft: 1,
    paddingRight: 1
  })

  const overlayPickerBox = new BoxRenderable(renderer, {
    id: "psionic-overlay-picker",
    flexGrow: 1,
    width: "100%",
    flexDirection: "column",
    paddingLeft: 1,
    paddingRight: 1
  })

  viewportBox.add(scrollBox)

  let transcriptItemSeq = 0
  const nextTranscriptItemId = (prefix: string): string => {
    transcriptItemSeq += 1
    return `${prefix}-${transcriptItemSeq}`
  }

  const transcriptWindow = new VirtualizedTranscriptWindow<Renderable>({
    maxMountedItems: options.maxMountedTranscriptItems,
    container: {
      add: (node, index) => {
        scrollBox.add(node, index)
      },
      remove: (node) => {
        scrollBox.remove(node)
      },
      insertBefore: (node, anchor) => {
        scrollBox.insertBefore(node, anchor)
      },
      destroyNode: (node) => {
        node.destroyRecursively()
      }
    },
    spacer: {
      createSpacer: (hiddenCount, direction) => {
        const spacerBox = new BoxRenderable(renderer, {
          width: "100%",
          height: 1,
          paddingLeft: 2,
          paddingRight: 1
        })
        spacerBox.add(
          new TextRenderable(renderer, {
            content:
              direction === "top"
                ? formatEarlierItemsIndicator(hiddenCount)
                : formatLaterItemsIndicator(hiddenCount),
            fg: theme.text.muted,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
        return spacerBox
      },
      updateSpacer: (node, hiddenCount, direction) => {
        if (node instanceof BoxRenderable) {
          const child = node.getChildren()[0]
          if (child instanceof TextRenderable) {
            child.content =
              direction === "top"
                ? formatEarlierItemsIndicator(hiddenCount)
                : formatLaterItemsIndicator(hiddenCount)
          }
        }
      }
    }
  })

  const checkTranscriptScrollVirtualization = (): void => {
    if (closing) return
    const viewportHeight =
      typeof scrollBox.viewport.height === "number" && scrollBox.viewport.height > 0
        ? scrollBox.viewport.height
        : Math.max(10, (renderer.height || 30) - 8)
    const res = transcriptWindow.onScrollPosition({
      scrollTop: scrollBox.scrollTop,
      scrollHeight: scrollBox.scrollHeight,
      viewportHeight
    })
    if (res.loadedEarlier > 0 || res.loadedLater > 0) {
      renderer.requestRender()
    }
  }
  scrollBox.verticalScrollBar.onChange = () => {
    checkTranscriptScrollVirtualization()
  }

  const subagentViewController = new SubagentViewController<Renderable>({
    add: (node) => {
      subagentScrollBox.add(node)
    },
    remove: (node) => {
      subagentScrollBox.remove(node)
    },
    getChildren: () => subagentScrollBox.getChildren()
  })

  // --- Condensed Welcome Header at Top of Transcript ---
  let welcomeSubtitleText: TextRenderable | undefined

  const buildWelcomeHeaderNode = (): BoxRenderable => {
    const welcomeRow = new BoxRenderable(renderer, {
      id: `psionic-welcome-${turnCounter}`,
      width: "100%",
      flexDirection: "row",
      alignItems: "center",
      gap: 2,
      paddingLeft: 1,
      paddingRight: 1,
      marginBottom: 1
    })

    const emblemBox = new BoxRenderable(renderer, {
      width: 7,
      flexShrink: 0,
      flexDirection: "column"
    })
    for (const line of PSIONIC_EMBLEM_LINES) {
      emblemBox.add(
        new TextRenderable(renderer, {
          content: line,
          fg: theme.text.accent,
          width: 7,
          height: 1
        })
      )
    }

    const metaBox = new BoxRenderable(renderer, {
      flexGrow: 1,
      flexDirection: "column"
    })
    const titleLine = new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)(PSIONIC_CODE_NAME))} ${fg(theme.text.muted)(`v${PSIONIC_CODE_VERSION}`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
    const renderWelcomeSubtitleContent = (endpoint?: ChatEndpoint) =>
      endpoint
        ? t`${bold(fg(theme.text.secondary)(formatModelDisplayName(endpoint)))} ${fg(theme.text.muted)(`· ${formatEndpointBackend(endpoint)}`)}`
        : t`${fg(theme.text.muted)("Connecting…")}`

    const subtitle = new TextRenderable(renderer, {
      content: renderWelcomeSubtitleContent(session?.getEndpoint()),
      width: "100%",
      height: 1,
      truncate: true
    })
    welcomeSubtitleText = subtitle

    const cwdLine = new TextRenderable(renderer, {
      content: displayCwd,
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })

    metaBox.add(titleLine)
    metaBox.add(subtitle)
    metaBox.add(cwdLine)
    welcomeRow.add(emblemBox)
    welcomeRow.add(metaBox)
    return welcomeRow
  }

  const appendWelcomeHeader = (): void => {
    transcriptWindow.push({
      id: nextTranscriptItemId("welcome"),
      kind: "welcome",
      estimatedLines: 4,
      createNode: buildWelcomeHeaderNode,
      onUnmount: () => {
        welcomeSubtitleText = undefined
      }
    })
  }

  // --- Bottom Pinned Dock: Spinner Row + Horizontal-Rule Composer + Split Two-Side Footer ---
  const spinnerRow = new BoxRenderable(renderer, {
    id: "psionic-spinner-row",
    width: "100%",
    height: 1,
    flexDirection: "row",
    paddingLeft: 1,
    paddingRight: 1
  })
  const activityText = new TextRenderable(renderer, {
    id: "psionic-activity",
    content: "",
    fg: theme.text.muted,
    truncate: true,
    width: "100%",
    height: 1
  })
  spinnerRow.add(activityText)

  // PromptInput.tsx: edge-to-edge top & bottom single horizontal rules, transparent ground.
  // Grows from 1..MAX_COMPOSER_LINES on Shift+Enter / wrapped lines and scrolls internally beyond that.
  const inputBox = new BoxRenderable(renderer, {
    id: "psionic-input-box",
    width: "100%",
    border: ["top", "bottom"],
    borderStyle: "single",
    borderColor: theme.border.prompt,
    backgroundColor: theme.surface.input,
    flexDirection: "row",
    alignItems: "flex-start",
    paddingLeft: 1,
    paddingRight: 1
  })

  const promptGlyph = new TextRenderable(renderer, {
    id: "psionic-prompt-glyph",
    content: PSIONIC_GLYPHS.pointer,
    fg: theme.text.primary,
    width: 2,
    flexShrink: 0,
    height: 1
  })

  const input = new TextareaRenderable(renderer, {
    id: "psionic-input",
    flexGrow: 1,
    minHeight: MIN_COMPOSER_LINES,
    maxHeight: MAX_COMPOSER_LINES,
    wrapMode: "word",
    scrollMargin: 1,
    placeholder: 'Try "explain this codebase" or /help',
    placeholderColor: theme.text.muted,
    textColor: theme.text.primary,
    focusedTextColor: theme.text.primary,
    backgroundColor: theme.surface.input,
    focusedBackgroundColor: theme.surface.input,
    keyBindings: [...COMPOSER_KEY_BINDINGS]
  })

  inputBox.add(promptGlyph)
  inputBox.add(input)
  inputBox.onMouseDown = () => {
    if (resumePickerState || activePickerState || transcriptSearch.isActive()) {
      input.blur()
      return
    }
    if (panelSelectedIndex !== undefined) {
      panelSelectedIndex = undefined
      refreshAgentPanel()
      input.focus()
    }
  }

  // PromptInputFooter.tsx: two-column split footer (left = model/mode/tokens, right = shortcuts).
  const footerBar = new BoxRenderable(renderer, {
    id: "psionic-footer",
    width: "100%",
    height: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingLeft: 2,
    paddingRight: 2
  })

  const footerLeftText = new TextRenderable(renderer, {
    id: "psionic-footer-left",
    content: formatFooterLeft({ mode: activeMode }),
    fg: theme.text.muted,
    truncate: true,
    flexShrink: 1,
    height: 1
  })

  const footerRightText = new TextRenderable(renderer, {
    id: "psionic-footer-right",
    content: formatFooterRight(false),
    fg: theme.text.muted,
    flexShrink: 0,
    height: 1
  })

  footerBar.add(footerLeftText)
  footerBar.add(footerRightText)

  const agentPanelBox = new BoxRenderable(renderer, {
    id: "psionic-agent-panel",
    width: "100%",
    flexDirection: "column",
    paddingLeft: 1,
    paddingRight: 1
  })

  const autocompleteBox = new BoxRenderable(renderer, {
    id: "psionic-autocomplete",
    width: "100%",
    flexDirection: "column",
    paddingLeft: 1,
    paddingRight: 1
  })

  const queueBarBox = new BoxRenderable(renderer, {
    id: "psionic-prompt-queue",
    width: "100%",
    flexDirection: "column"
  })

  const approvalPanelBox = new BoxRenderable(renderer, {
    id: "psionic-approval-panel",
    width: "100%",
    flexDirection: "column"
  })

  const bottomDock = new BoxRenderable(renderer, {
    id: "psionic-dock",
    width: "100%",
    flexShrink: 0,
    flexDirection: "column"
  })
  bottomDock.add(spinnerRow)
  bottomDock.add(approvalPanelBox)
  bottomDock.add(queueBarBox)
  bottomDock.add(autocompleteBox)
  bottomDock.add(inputBox)
  bottomDock.add(footerBar)
  bottomDock.add(agentPanelBox)

  shell.add(viewportBox)
  shell.add(bottomDock)
  renderer.root.add(shell)

  const closeAutocomplete = (): void => {
    if (autocompleteItems.length === 0) return
    autocompleteItems = []
    autocompleteIndex = 0
    renderAutocompletePopup(renderer, autocompleteBox, theme, autocompleteItems, autocompleteIndex)
    renderer.requestRender()
  }

  let tbenchAutocompleteTasks: ReadonlyArray<ComposerTBenchTaskOption> = []
  const tbenchController = tbenchCapabilities.createTBenchController({
    onBindContainer: (binding) => {
      session?.bindContainer(binding)
    },
    onUnbindContainer: () => {
      session?.unbindContainer()
    },
    onCatalogUpdated: (tasks) => {
      tbenchAutocompleteTasks = tasks
    }
  })
  try {
    tbenchAutocompleteTasks = tbenchController.listAutocompleteTasks()
  } catch {
    tbenchAutocompleteTasks = []
  }

  const refreshPromptQueueBar = (): void => {
    const terminalCols =
      typeof renderer.width === "number" && renderer.width > 20 ? renderer.width : 100
    renderPromptQueueBar(renderer, queueBarBox, theme, promptQueue, {
      maxWidth: terminalCols - 2
    })
    renderer.requestRender()
  }

  let approvalQueue!: ApprovalQueueController

  const refreshApprovalPanel = (): void => {
    if (typingGuardRefreshTimer) {
      clearTimeout(typingGuardRefreshTimer)
      typingGuardRefreshTimer = undefined
    }
    renderApprovalPanel(renderer, approvalPanelBox, theme, approvalQueue, {
      composerText: input.plainText
    })
    if (approvalQueue.hasPending()) {
      closeAutocomplete()
      const remaining = approvalQueue.getTypingGuardRemainingMs()
      if (remaining > 0 && !closing) {
        typingGuardRefreshTimer = setTimeout(() => {
          typingGuardRefreshTimer = undefined
          if (!closing && approvalQueue.hasPending()) {
            refreshApprovalPanel()
          }
        }, remaining + 10)
      }
    }
    renderer.requestRender()
  }

  const refreshAutocomplete = (): void => {
    if (panelSelectedIndex !== undefined || approvalQueue?.hasPending()) {
      closeAutocomplete()
      return
    }
    const text = input.plainText
    const commands = session ? session.getSlashCommandDescriptors() : BUILTIN_SLASH_COMMANDS
    const currentEndpoint = session?.getEndpoint()
    const next = computeAutocompleteItems(text, {
      commands,
      workspaceFiles: text.includes("@")
        ? workspaceFileIndex.querySync(undefined, {
            onUpdated: () => {
              if (!closing && input.plainText.includes("@")) {
                refreshAutocomplete()
              }
            }
          })
        : undefined,
      tbenchTasks: tbenchAutocompleteTasks,
      models: session?.getCatalog(),
      activeModel: currentEndpoint
        ? { id: currentEndpoint.model, baseUrl: currentEndpoint.baseUrl }
        : undefined
    })
    autocompleteItems = next
    autocompleteIndex = next.length > 0 ? Math.min(autocompleteIndex, next.length - 1) : 0
    renderAutocompletePopup(renderer, autocompleteBox, theme, autocompleteItems, autocompleteIndex)
    renderer.requestRender()
  }

  const applyThemeTokensLive = (nextName: ThemePreferenceName): void => {
    activeThemePreference = nextName
    const nextResolved = resolveThemePreset(nextName)
    activeThemeName = nextResolved.name
    theme = nextResolved.tokens
    syntaxStyle = createPsionicSyntaxStyle(renderer.nativeScene, theme)
    thinkingSyntaxStyle = createPsionicThinkingSyntaxStyle(renderer.nativeScene, theme)
    shell.backgroundColor = theme.surface.ground
    inputBox.backgroundColor = theme.surface.input
    inputBox.borderColor = turnGuard.isActive() ? theme.border.subtle : theme.border.prompt
    promptGlyph.fg = turnGuard.isActive() ? theme.text.subtle : theme.text.primary
    input.textColor = theme.text.primary
    input.focusedTextColor = theme.text.primary
    input.placeholderColor = theme.text.muted
    input.backgroundColor = theme.surface.input
    input.focusedBackgroundColor = theme.surface.input
    footerLeftText.fg = theme.text.muted
    footerRightText.fg = theme.text.muted
    refreshAgentPanel()
    refreshPromptQueueBar()
    refreshApprovalPanel()
    refreshAutocomplete()
    renderer.requestRender()
  }

  // --- Chrome & Spinner Helpers ---
  const renderSpinnerFrame = (): void => {
    if (closing || approvalQueue.hasPending() || spinnerStartedAt === undefined) return
    const elapsed = formatElapsedSeconds(Date.now() - spinnerStartedAt)
    const hint = spinnerShowInterrupt ? ` (${elapsed} · esc to interrupt)` : ` (${elapsed})`
    const segments = renderPsionicInlineSegments(spinnerFrameIndex, spinnerVerb, hint, {
      monochrome: activeThemeName === "none",
      accentColor: theme.text.accent,
      mutedColor: theme.text.muted
    })
    activityText.content = new StyledText(
      segments.map((seg) => (seg.bold ? bold(fg(seg.color)(seg.text)) : fg(seg.color)(seg.text)))
    )
    renderer.requestRender()
  }

  const startSpinner = (verb: string, showInterrupt = true): void => {
    if (approvalQueue.hasPending()) return
    spinnerVerb = verb
    spinnerShowInterrupt = showInterrupt
    if (spinnerStartedAt === undefined) {
      spinnerStartedAt = Date.now()
      spinnerFrameIndex = 0
    }
    if (!spinnerTimer) {
      spinnerTimer = setInterval(() => {
        spinnerFrameIndex += 1
        renderSpinnerFrame()
      }, SPINNER_INTERVAL_MS)
    }
    renderSpinnerFrame()
  }

  const updateSpinnerVerb = (verb: string): void => {
    if (approvalQueue.hasPending()) return
    spinnerVerb = verb
    if (spinnerStartedAt === undefined) {
      startSpinner(verb, true)
      return
    }
    renderSpinnerFrame()
  }

  const stopSpinner = (notice?: string, color: string = theme.text.muted): void => {
    if (spinnerTimer) {
      clearInterval(spinnerTimer)
      spinnerTimer = undefined
    }
    spinnerStartedAt = undefined
    spinnerVerb = ""
    spinnerShowInterrupt = false
    if (notice && notice.length > 0) {
      activityText.content = t`${fg(color)(notice)}`
    } else {
      activityText.content = ""
    }
    renderer.requestRender()
  }

  const getVisibleSubagents = () => session?.getSubagentRegistry().listVisible() ?? []

  const getFooterRightText = (): string =>
    formatFooterRight(turnGuard.isActive(), {
      hasSubagents: getVisibleSubagents().length > 0,
      panelSelected: panelSelectedIndex !== undefined,
      viewingSubagent: viewingSubagentId !== undefined
    })

  const syncPanelTickTimer = (hasFading: boolean = false): void => {
    const running = session?.getSubagentRegistry().hasRunning() ?? false
    const desiredIntervalMs = hasFading ? SUBAGENT_FADE_TICK_MS : running ? 1000 : 0
    if (desiredIntervalMs > 0 && !closing) {
      if (panelTickTimer && panelTickIntervalMs === desiredIntervalMs) return
      if (panelTickTimer) {
        clearInterval(panelTickTimer)
        panelTickTimer = undefined
      }
      panelTickIntervalMs = desiredIntervalMs
      panelTickTimer = setInterval(() => {
        if (closing) return
        refreshAgentPanel()
      }, desiredIntervalMs)
    } else if (panelTickTimer) {
      clearInterval(panelTickTimer)
      panelTickTimer = undefined
      panelTickIntervalMs = 0
    }
  }

  let resumePickerState: ResumePickerState | undefined
  let activePickerState: InteractivePickerState<unknown> | undefined
  let themeBeforePicker: ThemePreferenceName | undefined
  let suppressUndoRecord = false

  const closeInteractiveOverlay = (options: { readonly cancelled?: boolean } = {}): void => {
    const hadPicker = activePickerState !== undefined
    const hadSearch = transcriptSearch.isActive()
    if (!hadPicker && !hadSearch) return
    if (options.cancelled && hadPicker && activePickerState?.kind === "theme" && themeBeforePicker) {
      applyThemeTokensLive(themeBeforePicker)
    }
    themeBeforePicker = undefined
    activePickerState = undefined
    if (hadSearch) {
      transcriptSearch.close()
    }
    syncActiveViewport()
    input.focus()
    if (options.cancelled && !turnGuard.isActive()) {
      stopSpinner("Cancelled", theme.text.muted)
    }
    renderer.requestRender()
  }

  const buildCurrentConfigSnapshot = () => ({
    editorMode,
    theme: activeThemePreference,
    screenMode: screenModePref,
    executionMode: session?.getMode() ?? activeMode,
    permissionMode: session?.getPermissionMode() ?? "auto",
    reasoningEffort: session?.getReasoningEffort() ?? activeEffort,
    decoderHarness: session?.getDecoderHarness() ?? activeHarness,
    showThinking
  })

  const applyConfigSettingToggle = (payload: ConfigItemPayload): void => {
    const { key, nextValue } = payload
    const reportSettingChange = (message: string): void => {
      if (turnGuard.isActive()) {
        appendNotice(message, theme.feedback.info)
      } else {
        stopSpinner(message, theme.feedback.info)
      }
    }
    if (key === "editorMode") {
      editorMode = nextValue === "vim" ? "vim" : "normal"
      vimState = createVimState({
        text: input.plainText,
        cursor: input.cursorOffset,
        mode: editorMode === "vim" ? "normal" : "insert"
      })
      saveStoredPreferences({ editorMode })
      reportSettingChange(`Editor mode: ${editorMode}`)
    } else if (key === "theme") {
      const nextTheme = nextValue as ThemePreferenceName
      saveStoredPreferences({ theme: nextTheme })
      applyThemeTokensLive(nextTheme)
      reportSettingChange(`Theme: ${nextTheme}`)
    } else if (key === "screenMode") {
      screenModePref = nextValue === "inline" ? "inline" : "alternate-screen"
      saveStoredPreferences({ screenMode: screenModePref })
      reportSettingChange(`Screen mode: ${screenModePref} (applies on next launch)`)
    } else if (key === "executionMode") {
      const nextMode = nextValue as ExecutionMode
      activeMode = nextMode
      saveStoredPreferences({ mode: nextMode })
      void runPrompt(`/mode ${nextMode}`)
    } else if (key === "permissionMode" && session) {
      session.setPermissionMode(nextValue as ReturnType<typeof session.getPermissionMode>)
      reportSettingChange(`Permission mode: ${nextValue}`)
    } else if (key === "reasoningEffort") {
      const eff = nextValue as ReasoningEffortProfile
      activeEffort = eff
      session?.setReasoningEffort(eff)
      saveStoredPreferences({ reasoningEffort: eff })
      reportSettingChange(`Reasoning effort: ${eff}`)
    } else if (key === "decoderHarness") {
      const harness = nextValue as DecoderHarnessProfile
      activeHarness = harness
      session?.setDecoderHarness(harness)
      saveStoredPreferences({ decoderHarness: harness })
      reportSettingChange(`Decoder harness: ${harness}`)
    } else if (key === "showThinking") {
      showThinking = nextValue === "on"
      for (const block of thinkingBlocks) {
        block.setOpen(showThinking, true)
      }
      reportSettingChange(`Thinking traces: ${showThinking ? "on" : "off"}`)
    }
    updateChrome()
    if (activePickerState?.kind === "config") {
      activePickerState = createConfigPickerState(buildCurrentConfigSnapshot(), key as ConfigSettingKey)
      refreshInteractiveOverlay()
    }
  }

  const handleInteractivePickerSelect = (item: InteractivePickerItem<unknown>): void => {
    const kind = activePickerState?.kind
    if (!kind) return
    if (kind === "model") {
      const opt = item.payload as { readonly id: string }
      closeInteractiveOverlay()
      void runPrompt(`/model ${opt.id}`)
      return
    }
    if (kind === "theme") {
      const payload = item.payload as ThemePickerPayload
      themeBeforePicker = undefined
      closeInteractiveOverlay()
      saveStoredPreferences({ theme: payload.name })
      applyThemeTokensLive(payload.name)
      appendNotice(`Switched theme to '${payload.name}' (${activeThemeName}).`, theme.feedback.success)
      return
    }
    if (kind === "config") {
      applyConfigSettingToggle(item.payload as ConfigItemPayload)
      return
    }
    if (kind === "mcp") {
      const payload = item.payload as McpPickerPayload
      const verb = payload.status === "connected" ? "disconnect" : "connect"
      closeInteractiveOverlay()
      void runPrompt(`/mcp ${verb} ${payload.serverName}`)
    }
  }

  const refreshInteractiveOverlay = (): void => {
    const size = getResumeViewportSize()
    if (transcriptSearch.isActive()) {
      renderTranscriptSearchOverlay(renderer, overlayPickerBox, theme, transcriptSearch, size.width)
      renderer.requestRender()
      return
    }
    if (!activePickerState) return
    renderInteractivePicker(renderer, overlayPickerBox, theme, {
      state: activePickerState,
      viewportWidth: size.width,
      viewportHeight: size.height,
      onFocusIndex: (idx) => {
        if (!activePickerState) return
        activePickerState = { ...activePickerState, selectedIndex: idx }
      },
      onSelectItem: (chosen) => {
        handleInteractivePickerSelect(chosen)
      }
    })
    renderer.requestRender()
  }

  const openInteractivePicker = (state: InteractivePickerState<unknown>): void => {
    closeAutocomplete()
    resumePickerState = undefined
    transcriptSearch.close()
    panelSelectedIndex = undefined
    activePickerState = state
    if (state.kind === "theme") {
      themeBeforePicker = activeThemePreference
    }
    input.blur()
    syncActiveViewport()
    renderer.requestRender()
  }

  const openModelPicker = (): void => {
    const models = session?.getCatalog() ?? []
    if (models.length === 0) {
      appendNotice("No models available in catalog yet.", theme.feedback.warning)
      return
    }
    const ep = session?.getEndpoint()
    openInteractivePicker(
      createModelPickerState({
        models,
        activeModel: ep ? { id: ep.model, baseUrl: ep.baseUrl } : undefined
      })
    )
  }

  const openThemePicker = (): void => {
    openInteractivePicker(createThemePickerState({ activeTheme: activeThemePreference }))
  }

  const openConfigPicker = (): void => {
    openInteractivePicker(createConfigPickerState(buildCurrentConfigSnapshot()))
  }

  const openMcpPicker = (): void => {
    openInteractivePicker(createMcpPickerState(mcpManager.listServers()))
  }

  const openTranscriptSearch = (initialQuery: string = ""): void => {
    closeAutocomplete()
    resumePickerState = undefined
    activePickerState = undefined
    panelSelectedIndex = undefined
    transcriptSearch.open(session?.getExportHistory() ?? [], initialQuery)
    input.blur()
    syncActiveViewport()
    renderer.requestRender()
  }

  const getResumeViewportSize = (): { readonly width: number; readonly height: number } => {
    const width = typeof renderer.width === "number" && renderer.width > 20 ? renderer.width : 100
    const totalRows =
      typeof renderer.height === "number" && renderer.height > 12 ? renderer.height : 30
    // Reserve ~7 rows for the bottom dock (spinner, input box, footer, agent panel).
    return { width, height: Math.max(12, totalRows - 7) }
  }

  const applyLoadedSession = (loaded: LoadedSession, isAtif: boolean): void => {
    if (!session) return
    session.getSubagentRegistry().clearAll()
    const writer = isAtif
      ? createSessionTranscript({
          cwd: process.cwd(),
          endpoint: session.getEndpoint(),
          decoderHarness: session.getDecoderHarness()
        })
      : openExistingSessionTranscript(loaded.summary.filePath, loaded.summary.sessionId)
    session.restoreLoadedSession(loaded, writer)
    replayRestoredSession(loaded)
    refreshAgentPanel()
  }

  const closeResumePicker = (options: { readonly cancelled?: boolean } = {}): void => {
    if (!resumePickerState) return
    resumePickerState = undefined
    syncActiveViewport()
    input.focus()
    if (options.cancelled) {
      stopSpinner("Resume cancelled", theme.text.muted)
    }
    renderer.requestRender()
  }

  const selectResumeSession = (chosen: SavedSessionSummary): void => {
    const showAll = resumePickerState?.showAllProjects ?? false
    resumePickerState = undefined
    viewingSubagentId = undefined
    panelSelectedIndex = undefined
    syncActiveViewport()
    const loaded = loadSavedSession(chosen.sessionId, {
      cwd: showAll ? undefined : process.cwd()
    })
    if (!loaded) {
      appendNotice(
        `Could not load session '${chosen.sessionId.slice(-8)}'.`,
        theme.feedback.warning
      )
      input.focus()
      renderer.requestRender()
      return
    }
    applyLoadedSession(loaded, false)
    input.focus()
    renderer.requestRender()
  }

  const refreshResumePicker = (): void => {
    if (!resumePickerState) return
    const size = getResumeViewportSize()
    renderResumePicker(renderer, resumePickerBox, theme, {
      state: resumePickerState,
      cwd: process.cwd(),
      viewportWidth: size.width,
      viewportHeight: size.height,
      onFocusIndex: (index) => {
        if (!resumePickerState) return
        resumePickerState = { ...resumePickerState, selectedIndex: index }
      },
      onSelectSession: (chosen) => {
        selectResumeSession(chosen)
      }
    })
    renderer.requestRender()
  }

  const openResumePicker = (showAllProjects = false): void => {
    closeAutocomplete()
    panelSelectedIndex = undefined
    const cwdSessions = listSavedSessions({
      cwd: showAllProjects ? undefined : process.cwd(),
      limit: 100
    })
    let effectiveShowAll = showAllProjects
    let sessions = cwdSessions
    if (!showAllProjects && sessions.length === 0) {
      const allSessions = listSavedSessions({ limit: 100 })
      if (allSessions.length > 0) {
        effectiveShowAll = true
        sessions = allSessions
      }
    }
    if (sessions.length === 0) {
      appendNotice(
        `No saved sessions found to resume for ${process.cwd()}.`,
        theme.feedback.warning
      )
      return
    }
    resumePickerState = createResumePickerState({
      sessions,
      currentSessionId: session?.getTranscriptSessionId(),
      showAllProjects: effectiveShowAll
    })
    input.blur()
    syncActiveViewport()
    renderer.requestRender()
  }

  const syncActiveViewport = (): void => {
    const hasOverlay = activePickerState !== undefined || transcriptSearch.isActive()
    const targetBox =
      resumePickerState !== undefined
        ? resumePickerBox
        : hasOverlay
          ? overlayPickerBox
          : viewingSubagentId !== undefined
            ? subagentScrollBox
            : scrollBox
    const children = viewportBox.getChildren()
    if (children.length !== 1 || children[0] !== targetBox) {
      for (const child of [...children]) {
        viewportBox.remove(child)
      }
      viewportBox.add(targetBox)
    }
    if (resumePickerState !== undefined) {
      refreshResumePicker()
      input.placeholder = "Resume Session open — ↑/↓ navigate · Enter resume · Esc cancel"
    } else if (hasOverlay) {
      refreshInteractiveOverlay()
      input.placeholder = transcriptSearch.isActive()
        ? "Transcript search open — type to search · Enter/Shift+Enter next/prev · Esc close"
        : `${activePickerState?.title ?? "Picker"} open — ↑/↓ move · Enter select · Esc cancel`
    } else if (viewingSubagentId !== undefined) {
      const record = session?.getSubagentRegistry().get(viewingSubagentId)
      if (record) {
        renderSubagentChat(
          renderer,
          subagentScrollBox,
          syntaxStyle,
          theme,
          record,
          thinkingSyntaxStyle,
          subagentViewController
        )
        input.placeholder = `Message ${record.subagentType} subagent… (Esc to return to main)`
      } else {
        viewingSubagentId = undefined
        syncActiveViewport()
        return
      }
    } else {
      input.placeholder = DEFAULT_PLACEHOLDER
    }
  }

  const setViewedSubagent = (
    id: string | undefined,
    options: {
      readonly keepPanelSelection?: boolean | undefined
      readonly selectedIndex?: number | undefined
    } = {}
  ): void => {
    viewingSubagentId = id
    if (options.selectedIndex !== undefined) {
      panelSelectedIndex = options.selectedIndex
      input.blur()
    } else if (!options.keepPanelSelection) {
      panelSelectedIndex = undefined
    }
    syncActiveViewport()
    refreshAgentPanel()
    if (panelSelectedIndex === undefined) {
      input.focus()
    }
    renderer.requestRender()
  }

  const refreshAgentPanel = (): void => {
    if (closing) return
    let records = getVisibleSubagents()
    let fadeState = subagentFadeTracker.evaluate(records, {
      viewingSubagentId,
      selectedIndex: panelSelectedIndex
    })

    if (fadeState.expiredIds.length > 0) {
      const selectedRecordId =
        panelSelectedIndex !== undefined && panelSelectedIndex >= 1
          ? records[panelSelectedIndex - 1]?.id
          : undefined
      const wasInPanel = panelSelectedIndex !== undefined
      const registry = session?.getSubagentRegistry()
      if (registry) {
        for (const expiredId of fadeState.expiredIds) {
          const rec = registry.get(expiredId)
          if (rec && rec.status !== "running") {
            rec.dismissed = true
          }
        }
      }
      records = getVisibleSubagents()
      if (records.length === 0) {
        panelSelectedIndex = undefined
        if (wasInPanel) input.focus()
      } else if (selectedRecordId !== undefined) {
        const nextIdx = records.findIndex((r) => r.id === selectedRecordId)
        panelSelectedIndex =
          nextIdx >= 0
            ? nextIdx + 1
            : Math.min(panelSelectedIndex ?? 0, records.length)
      }
      fadeState = subagentFadeTracker.evaluate(records, {
        viewingSubagentId,
        selectedIndex: panelSelectedIndex
      })
    }

    if (records.length === 0) {
      panelSelectedIndex = undefined
      if (viewingSubagentId !== undefined) {
        viewingSubagentId = undefined
        syncActiveViewport()
      }
    } else if (panelSelectedIndex !== undefined && panelSelectedIndex > records.length) {
      panelSelectedIndex = records.length
    }

    const terminalCols =
      typeof renderer.width === "number" && renderer.width > 20 ? renderer.width : 100
    renderSubagentPanel(renderer, agentPanelBox, theme, {
      records,
      selectedIndex: panelSelectedIndex,
      viewingSubagentId,
      opacities: fadeState.opacities,
      maxWidth: terminalCols - 2,
      onSelectMain: () => {
        setViewedSubagent(undefined, { selectedIndex: 0 })
      },
      onSelectSubagent: (id) => {
        const idx = records.findIndex((r) => r.id === id)
        setViewedSubagent(id, { selectedIndex: idx >= 0 ? idx + 1 : undefined })
      }
    })
    footerRightText.content = getFooterRightText()
    syncPanelTickTimer(fadeState.hasFading)
    renderer.requestRender()
  }

  const syncComposerVisualState = (): void => {
    const busy = turnGuard.isActive()
    promptGlyph.fg = busy ? theme.text.subtle : theme.text.primary
    inputBox.borderColor = busy ? theme.border.subtle : theme.border.prompt
    footerRightText.content = getFooterRightText()
    renderer.requestRender()
  }

  const setComposerBusy = (busy: boolean): void => {
    if (busy && activeTurnGeneration !== undefined && turnGuard.isDispatching()) {
      turnGuard.markRunning(activeTurnGeneration)
    }
    syncComposerVisualState()
  }

  const updateChrome = (endpoint?: ChatEndpoint): void => {
    const active = endpoint ?? session?.getEndpoint()
    const modeLabel = session?.getMode() ?? activeMode
    const cloudSignedIn = Boolean(session?.getCloudAuth())
    const todoCounts = session?.getTodoStore().getSummaryCounts()
    const todoSummary =
      todoCounts && todoCounts.total > 0
        ? `${todoCounts.completed}/${todoCounts.total} todos`
        : undefined

    const stats = session?.getStats()
    const usageBadge =
      stats && active
        ? formatFooterUsageMetrics({
            inputTokens: stats.totalInputTokens,
            outputTokens: stats.totalOutputTokens,
            cachedInputTokens: session?.getCachedInputTokens(),
            model: active.model,
            provider: active.provider
          })
        : undefined
    const vimBadge = editorMode === "vim" ? formatVimModeBadge(vimState.mode) : undefined

    footerLeftText.content = formatFooterLeft({
      endpoint: active,
      mode: modeLabel,
      cloudSignedIn,
      permissionMode: session?.getPermissionMode(),
      todoSummary,
      persistentMode: session?.isPersistentMode(),
      goalBadge: formatGoalFooterBadge(session?.getGoalStore().getGoal()),
      rsiBadge: formatRsiFooterBadge(session?.getRsiStore().getLoop()),
      tbenchBadge: tbenchController.getFooterBadge(),
      vimBadge,
      usageBadge
    })
    footerRightText.content = getFooterRightText()

    if (welcomeSubtitleText) {
      welcomeSubtitleText.content = active
        ? t`${bold(fg(theme.text.secondary)(formatModelDisplayName(active)))} ${fg(theme.text.muted)(`· ${formatEndpointBackend(active)}`)}`
        : t`${fg(theme.text.muted)("Connecting…")}`
    }
    renderer.requestRender()
  }

  const createNoticeNode = (text: string, color: string): BoxRenderable => {
    const lines = text.split("\n")
    const box = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      paddingLeft: 3,
      paddingRight: 1
    })
    for (const line of lines) {
      box.add(
        new TextRenderable(renderer, {
          content: line.length > 0 ? line : " ",
          fg: color,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
    return box
  }

  const appendNotice = (text: string, color: string = theme.text.secondary): void => {
    transcriptWindow.push({
      id: nextTranscriptItemId("notice"),
      kind: "notice",
      estimatedLines: Math.max(1, text.split("\n").length),
      createNode: () => createNoticeNode(text, color)
    })
    renderer.requestRender()
  }

  const createMarkdownBlockNode = (markdown: string): BoxRenderable => {
    const row = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "row",
      alignItems: "flex-start",
      paddingLeft: 1,
      paddingRight: 1
    })
    row.add(
      new TextRenderable(renderer, {
        content: PSIONIC_GLYPHS.bullet,
        fg: theme.text.primary,
        width: 2,
        flexShrink: 0,
        height: 1
      })
    )
    const bodyCol = new BoxRenderable(renderer, { flexGrow: 1, flexDirection: "column" })
    bodyCol.add(
      createPsionicMarkdownRenderable(renderer, syntaxStyle, theme, {
        content: markdown,
        streaming: false
      })
    )
    row.add(bodyCol)
    return row
  }

  const appendMarkdownBlock = (markdown: string): void => {
    transcriptWindow.push({
      id: nextTranscriptItemId("md"),
      kind: "markdown",
      estimatedLines: Math.max(2, markdown.split("\n").length),
      createNode: () => createMarkdownBlockNode(markdown)
    })
    renderer.requestRender()
  }

  const createTBenchProgressCallbacks = (): TBenchProgressCallbacks => {
    const stepRows = new Map<string, ToolTreeRow>()
    const stepStreamed = new Set<string>()
    let activeStepId: string | undefined
    let pendingDetail: string | undefined

    const formatLiveStepLine = (raw: string): string => {
      const clean = raw
        .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
        .replace(/[\r\n]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
      if (clean.length === 0) return ""
      return clean.length > 110 ? `${clean.slice(0, 109)}…` : clean
    }

    return {
      onStatus: (phase, detail) => {
        if (closing) return
        // Keep the bottom spinner concise with the high-level phase only; route live
        // command/build progress lines directly under the active `[tbench N/5]` step row.
        updateSpinnerVerb(phase)
        const formattedDetail = detail ? formatLiveStepLine(detail) : ""
        if (formattedDetail.length > 0) {
          const activeRow = activeStepId ? stepRows.get(activeStepId) : undefined
          if (activeRow && activeStepId && !stepStreamed.has(activeStepId)) {
            activeRow.result.content = formattedDetail
            renderer.requestRender()
          } else if (!activeRow) {
            pendingDetail = formattedDetail
          }
        }
      },
      onStepStart: (stepId, commandLabel) => {
        if (closing) return
        activeStepId = stepId
        stepStreamed.delete(stepId)
        const initialDetail = pendingDetail ?? "Running…"
        pendingDetail = undefined
        const box = new BoxRenderable(renderer, {
          width: "100%",
          flexDirection: "column",
          paddingLeft: 1,
          paddingRight: 1
        })
        const headerRow = new BoxRenderable(renderer, {
          width: "100%",
          flexDirection: "row",
          alignItems: "flex-start"
        })
        const dot = new TextRenderable(renderer, {
          content: PSIONIC_GLYPHS.bullet,
          fg: theme.text.accent,
          width: 2,
          flexShrink: 0,
          height: 1
        })
        headerRow.add(dot)
        headerRow.add(
          new TextRenderable(renderer, {
            content: t`${bold(fg(theme.text.primary)(commandLabel))}`,
            flexGrow: 1,
            wrapMode: "word"
          })
        )
        const resultRow = new BoxRenderable(renderer, {
          width: "100%",
          flexDirection: "row",
          alignItems: "flex-start"
        })
        resultRow.add(
          new TextRenderable(renderer, {
            content: PSIONIC_GLYPHS.resultConnector,
            fg: theme.text.subtle,
            width: 5,
            flexShrink: 0,
            height: 1
          })
        )
        const result = new TextRenderable(renderer, {
          content: initialDetail,
          fg: theme.text.muted,
          flexGrow: 1,
          wrapMode: "word"
        })
        resultRow.add(result)
        box.add(headerRow)
        box.add(resultRow)
        const row: ToolTreeRow = { box, dot, result }
        stepRows.set(stepId, row)
        transcriptWindow.push({
          id: nextTranscriptItemId("tbench-step"),
          kind: "tool",
          estimatedLines: 2,
          initialNode: row.box,
          createNode: () => createNoticeNode(`${commandLabel}: ${String(row.result.content)}`, theme.text.secondary)
        })
        renderer.requestRender()
      },
      onStepOutput: (stepId, line) => {
        if (closing) return
        const formatted = formatLiveStepLine(line)
        if (formatted.length === 0) return
        const targetId = stepRows.has(stepId) ? stepId : activeStepId
        const row = targetId ? stepRows.get(targetId) : undefined
        if (!row || !targetId) return
        stepStreamed.add(targetId)
        row.result.content = formatted
        row.result.fg = theme.text.muted
        renderer.requestRender()
      },
      onStepFinish: (stepId, result) => {
        if (closing) return
        const row = stepRows.get(stepId)
        stepRows.delete(stepId)
        stepStreamed.delete(stepId)
        if (activeStepId === stepId) {
          activeStepId = undefined
        }
        pendingDetail = undefined
        const ok = result.exitCode === 0 && !result.timedOut
        const firstLine =
          result.output
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l.length > 0) ?? (ok ? "ok" : `exit ${result.exitCode}`)
        const preview = formatLiveStepLine(firstLine)
        if (row) {
          row.dot.fg = ok ? theme.feedback.success : theme.feedback.error
          row.result.content = result.timedOut ? `timed out · ${preview}` : preview
          row.result.fg = ok ? theme.text.secondary : theme.feedback.error
        } else {
          appendNotice(`${result.commandLabel}: ${preview}`, ok ? theme.text.secondary : theme.feedback.error)
        }
        renderer.requestRender()
      },
      onMarkdownNotice: (md) => {
        if (closing) return
        appendMarkdownBlock(md)
      }
    }
  }

  const createUserMessageNode = (displayText: string): BoxRenderable => {
    const row = new BoxRenderable(renderer, {
      width: "100%",
      marginTop: 1,
      backgroundColor: theme.surface.userMessage,
      paddingLeft: 1,
      paddingRight: 1,
      flexDirection: "row",
      alignItems: "flex-start"
    })
    const gutter = new TextRenderable(renderer, {
      content: PSIONIC_GLYPHS.pointer,
      fg: theme.text.subtle,
      width: 2,
      flexShrink: 0,
      height: 1
    })
    const body = new TextRenderable(renderer, {
      content: displayText,
      fg: theme.text.userPrompt,
      flexGrow: 1,
      wrapMode: "word"
    })
    row.add(gutter)
    row.add(body)
    return row
  }

  const appendUserMessage = (text: string): void => {
    const displayText = formatUserMessageForDisplay(text)
    if (!transcriptWindow.isFollowingTail()) {
      transcriptWindow.jumpToBottom()
    }
    transcriptWindow.push({
      id: nextTranscriptItemId("prompt"),
      kind: "prompt",
      estimatedLines: Math.max(2, displayText.split("\n").length + 1),
      createNode: () => createUserMessageNode(displayText)
    })
    renderer.requestRender()
  }

  approvalQueue = new ApprovalQueueController({
    onChange: () => {
      refreshApprovalPanel()
    },
    onAllowPatternRule: (rule, spec) => {
      session?.addSessionAllowRule(rule.toolName, rule.pattern)
      appendNotice(`Added session allow rule: ${spec}`, theme.feedback.info)
    },
    onDecision: (resolution) => {
      if (resolution.decision === "deny" && resolution.feedback) {
        appendNotice(
          `Denied ${resolution.request.toolName} — feedback: ${resolution.feedback}`,
          theme.feedback.warning
        )
      }
      if (approvalQueue.hasPending()) {
        const next = approvalQueue.getCurrent()
        if (next) {
          stopSpinner(
            `Awaiting approval (${approvalQueue.size} pending) · ${next.request.toolName}`,
            theme.feedback.warning
          )
        }
      } else if (turnGuard.isActive() && !closing) {
        startSpinner(
          resolution.decision === "deny" ? "Working…" : `Running ${resolution.request.toolName}…`,
          true
        )
      }
    }
  })

  const shutdownCoordinator = new ShutdownCoordinator({
    timeoutMs: 3_000,
    onTimeout: () => restoreTerminalSync()
  })
  let removeSignalHandlers: (() => void) | undefined

  const finishAndExit = async (): Promise<void> => {
    if (closing) return
    closing = true
    removeSignalHandlers?.()
    removeSignalHandlers = undefined
    if (typingGuardRefreshTimer) {
      clearTimeout(typingGuardRefreshTimer)
      typingGuardRefreshTimer = undefined
    }
    approvalQueue.denyAllPending("Session exited")
    promptQueue.clear()
    turnGuard.forceReset()
    activeTurnGeneration = undefined
    stopSpinner()
    activeFlushScheduler?.dispose()
    activeFlushScheduler = undefined
    disposeThinkingBlocks()
    subagentViewController.dispose()
    transcriptWindow.clear()
    if (panelTickTimer) {
      clearInterval(panelTickTimer)
      panelTickTimer = undefined
    }
    unsubscribeSubagents?.()
    unsubscribeSubagents = undefined
    keymapDispatcher.dispose()
    mcpManager.disconnectAll()
    session?.disposeLsp()
    if (session) {
      await session.disposeTasks().catch(() => {})
    }
    activeAbort?.abort()
    await tbenchController.stopActiveSession().catch(() => {})
    await shutdownRenderer(renderer)
    stderrInterceptor.dispose()
    resolveExit()
  }

  shutdownCoordinator.register("tui-session", () => finishAndExit())
  removeSignalHandlers = shutdownCoordinator.installSignalHandlers(
    ["SIGTERM", "SIGHUP"],
    (exitCode) => {
      restoreTerminalSync()
      process.exit(exitCode)
    }
  )

  interface StaticTurnSnapshot {
    readonly reasoning: string
    readonly tools: ReadonlyArray<{
      readonly name: string
      readonly summary: string
      readonly preview: string
      readonly ok: boolean
      readonly durationMs: number
    }>
    readonly reply: string
    readonly metrics?: ChatTurnMetrics | undefined
  }

  const buildStaticTurnBox = (turn: StaticTurnSnapshot): BoxRenderable => {
    const turnBox = new BoxRenderable(renderer, {
      width: "100%",
      marginTop: 1,
      flexDirection: "column",
      gap: 1
    })
    if (turn.reasoning.trim().length > 0) {
      const block = createPsionicThinkingBlock(renderer, thinkingSyntaxStyle, theme, {
        content: turn.reasoning.trim(),
        streaming: false,
        finalized: true,
        initialOpen: false
      })
      thinkingBlocks.push(block)
      turnBox.add(block.box)
    }
    for (const tool of turn.tools) {
      const toolBox = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "column",
        paddingLeft: 1,
        paddingRight: 1
      })
      const hRow = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "row",
        alignItems: "flex-start"
      })
      hRow.add(
        new TextRenderable(renderer, {
          content: PSIONIC_GLYPHS.bullet,
          fg: tool.ok ? theme.feedback.success : theme.feedback.error,
          width: 2,
          flexShrink: 0,
          height: 1
        })
      )
      const argsPart = tool.summary.length > 0 ? `(${tool.summary})` : "()"
      hRow.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(theme.text.primary)(tool.name))}${fg(theme.text.secondary)(argsPart)}`,
          flexGrow: 1,
          wrapMode: "word"
        })
      )
      const rRow = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "row",
        alignItems: "flex-start"
      })
      rRow.add(
        new TextRenderable(renderer, {
          content: PSIONIC_GLYPHS.resultConnector,
          fg: theme.text.subtle,
          width: 5,
          flexShrink: 0,
          height: 1
        })
      )
      const timing =
        tool.durationMs >= 1000 ? formatElapsedSeconds(tool.durationMs) : `${tool.durationMs}ms`
      rRow.add(
        new TextRenderable(renderer, {
          content: `${tool.preview} · ${timing}`,
          fg: tool.ok ? theme.text.secondary : theme.feedback.error,
          flexGrow: 1,
          wrapMode: "word"
        })
      )
      toolBox.add(hRow)
      toolBox.add(rRow)
      turnBox.add(toolBox)
    }
    if (turn.reply.trim().length > 0) {
      const replyRow = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "row",
        alignItems: "flex-start",
        paddingLeft: 1,
        paddingRight: 1
      })
      replyRow.add(
        new TextRenderable(renderer, {
          content: PSIONIC_GLYPHS.bullet,
          fg: theme.text.primary,
          width: 2,
          flexShrink: 0,
          height: 1
        })
      )
      const bodyCol = new BoxRenderable(renderer, { flexGrow: 1, flexDirection: "column" })
      bodyCol.add(
        createPsionicMarkdownRenderable(renderer, syntaxStyle, theme, {
          content: turn.reply,
          streaming: false
        })
      )
      replyRow.add(bodyCol)
      turnBox.add(replyRow)
    }
    if (turn.metrics) {
      const fRow = new BoxRenderable(renderer, {
        width: "100%",
        height: 1,
        flexDirection: "row",
        justifyContent: "flex-end",
        paddingLeft: 1,
        paddingRight: 2
      })
      fRow.add(
        new TextRenderable(renderer, {
          content: formatTurnMetrics(turn.metrics),
          fg: theme.text.muted,
          height: 1
        })
      )
      turnBox.add(fRow)
    }
    return turnBox
  }

  const replayRestoredSession = (loaded: LoadedSession): void => {
    viewingSubagentId = undefined
    panelSelectedIndex = undefined
    subagentViewController.dispose()
    syncActiveViewport()
    disposeThinkingBlocks()
    transcriptWindow.clear()
    appendWelcomeHeader()
    appendNotice(
      `Resumed session ${loaded.summary.sessionId} (${loaded.summary.turns} turn${loaded.summary.turns === 1 ? "" : "s"} · ${loaded.summary.model}).`,
      theme.feedback.info
    )
    for (const turn of loaded.restoredTurns) {
      appendUserMessage(turn.prompt)
      const snapshot: StaticTurnSnapshot = {
        reasoning: turn.reasoning,
        tools: turn.tools,
        reply: turn.reply,
        metrics: turn.metrics
      }
      transcriptWindow.push({
        id: nextTranscriptItemId("turn"),
        kind: "turn",
        estimatedLines: Math.max(3, turn.tools.length * 2 + turn.reply.split("\n").length),
        createNode: () => buildStaticTurnBox(snapshot)
      })
    }
    updateChrome()
    renderer.requestRender()
  }

  // Paint immediately before resolving the endpoint (deferred paint-before-connect boot).
  appendWelcomeHeader()
  startSpinner("Connecting…", false)
  input.focus()
  renderer.requestRender()

  const refreshSelection = async (nextMode: ExecutionMode): Promise<void> => {
    activeMode = nextMode
    const resolved = await Effect.runPromise(
      resolveChatSelection({
        mode: nextMode,
        baseUrl: options.baseUrl,
        model: options.model,
        apiKey: options.apiKey,
        onProgress: (msg) => {
          if (closing) return
          updateSpinnerVerb(msg)
        }
      }).pipe(
        Effect.match({
          onSuccess: (selection) => ({ ok: true as const, selection }),
          onFailure: (error) => ({ ok: false as const, error })
        })
      )
    )
    if (closing) return
    if (resolved.ok) {
      const { endpoint, catalog, cloudAuth } = resolved.selection
      if (session) {
        session.updateSelection({ endpoint, catalog, mode: nextMode, cloudAuth })
      } else {
        const transcript = createSessionTranscript({
          cwd: process.cwd(),
          endpoint,
          decoderHarness: activeHarness
        })
        session = new ChatSession(
          endpoint,
          systemPrompt,
          catalog,
          nextMode,
          cloudAuth,
          undefined,
          process.cwd(),
          transcript,
          {
            decoderHarness: activeHarness,
            reasoningEffort: activeEffort,
            subagentModel: activeSubagentModel,
            subagentEffort: activeSubagentEffort,
            persistentMode:
              options.persistent === true ||
              options.goal !== undefined ||
              options.rsi !== undefined,
            coordinatorMode: options.coordinatorMode === true,
            maxGoalContinuations: options.maxContinuations,
            trustedWorkspace: trustGate.trusted,
            registerInTeamDirectory: true,
            watchSettings: true
          }
        )
        session.prewarmPrefix()
        mcpManager.setTaskRuntime(session.getTaskRuntime())
        if (
          !process.env["OA_PSIONIC_DECISION_URL"]?.trim() &&
          !process.env["PSIONIC_DECISION_URL"]?.trim()
        ) {
          const decisionSpec = discoverInstalledLocalDecisionServer()
          if (decisionSpec) {
            void ensureLocalDecisionServer(decisionSpec).catch(() => {
              // Non-fatal: decisionGate falls back deterministically if local decision server fails to boot.
            })
          }
        }
        unsubscribeSubagents?.()
        unsubscribeSubagents = session.getSubagentRegistry().subscribe(() => {
          if (closing) return
          refreshAgentPanel()
          if (viewingSubagentId !== undefined) {
            const record = session?.getSubagentRegistry().get(viewingSubagentId)
            if (record) {
              renderSubagentChat(
          renderer,
          subagentScrollBox,
          syntaxStyle,
          theme,
          record,
          thinkingSyntaxStyle,
          subagentViewController
        )
              renderer.requestRender()
            }
          }
        })
      }
      if (options.resume && !appliedInitialResume && session) {
        appliedInitialResume = true
        const atifFile = resolveAtifFilePath(options.resume, process.cwd())
        let loaded: LoadedSession | undefined
        if (atifFile) {
          try {
            loaded = importAtifFile(atifFile)
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error)
            appendNotice(`Could not import ATIF trajectory ${atifFile}: ${msg}`, theme.feedback.error)
          }
        } else {
          loaded = loadSavedSession(options.resume, { cwd: process.cwd() })
        }
        if (loaded) {
          const writer = atifFile
            ? createSessionTranscript({
                cwd: process.cwd(),
                endpoint: session.getEndpoint(),
                decoderHarness: session.getDecoderHarness()
              })
            : openExistingSessionTranscript(loaded.summary.filePath, loaded.summary.sessionId)
          session.restoreLoadedSession(loaded, writer)
          replayRestoredSession(loaded)
        } else if (!atifFile) {
          appendNotice(
            `No saved session matched '${options.resume}' for ${process.cwd()}. Started a fresh session.`,
            theme.feedback.warning
          )
        }
      }
      updateChrome(endpoint)
      stopSpinner()
      if (options.goal && !appliedInitialGoal && session) {
        appliedInitialGoal = true
        const budgetPart = options.goalBudget !== undefined ? `--budget ${options.goalBudget} ` : ""
        void runPrompt(`/goal ${budgetPart}${options.goal}`)
      } else if (options.rsi && !appliedInitialGoal && session) {
        appliedInitialGoal = true
        const parts: Array<string> = []
        if (options.rsiBench) parts.push(`--bench ${JSON.stringify(options.rsiBench)}`)
        if (options.rsiCapUsdMicros !== undefined) {
          parts.push(`--cap $${(options.rsiCapUsdMicros / 1_000_000).toFixed(2)}`)
        }
        if (options.rsiCloud) parts.push("--cloud")
        parts.push(options.rsi)
        void runPrompt(`/rsi ${parts.join(" ")}`)
      }
    } else {
      updateChrome(undefined)
      stopSpinner(
        cloudCapabilities.cloudEnabled
          ? "Run /login for OpenAgents Cloud or /mode local for local Psionic"
          : "No local Psionic server found. Run 'psionic-code setup' or 'psionic-code models install pq4a'.",
        theme.feedback.error
      )
      appendNotice(resolved.error.message, theme.feedback.error)
    }
    renderer.requestRender()
  }

  const endpointPromise = refreshSelection(activeMode)

  const handleAuthAndModeAction = async (
    action: ReturnType<ChatSession["handleInput"]>
  ): Promise<boolean> => {
    if (action.kind === "login-browser") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        setComposerBusy(true)
        startSpinner("Starting OpenAgents browser login…", false)
        try {
          const { loginWithBrowserOAuth } = await import("../auth/openagentsAuth.ts")
          const auth = await Effect.runPromise(
            loginWithBrowserOAuth({
              provider: action.provider,
              onUrlReady: (url, opened) => {
                appendNotice(
                  opened
                    ? `Opened OpenAgents login in your browser.\nURL: ${url}\nWaiting for browser approval…`
                    : `Open this URL in your browser to log in:\n${url}\nWaiting for browser approval…`,
                  theme.feedback.info
                )
                updateSpinnerVerb("Waiting for browser approval…")
              }
            })
          )
          appendNotice(
            `Logged in to ${auth.origin} as ${auth.email || auth.label}. Refreshing cloud models…`,
            theme.feedback.success
          )
          await refreshSelection(activeMode === "local" ? "auto" : activeMode)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          appendNotice(`Login failed: ${message}`, theme.feedback.error)
          stopSpinner("Login failed.", theme.feedback.error)
        } finally {
          setComposerBusy(false)
          input.focus()
          renderer.requestRender()
        }
      } else {
        appendNotice(
          "Cloud login is not included in Psionic Code v0.2 (local Psionic build).",
          theme.text.secondary
        )
      }
      return true
    }

    if (action.kind === "login-email-start") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        setComposerBusy(true)
        startSpinner(`Sending 6-digit login code to ${action.email}…`, false)
        try {
          const { startMagicEmailLogin } = await import("../auth/openagentsAuth.ts")
          await Effect.runPromise(startMagicEmailLogin(action.email))
          appendNotice(
            `Sent 6-digit login code to ${action.email}.\nFinish with: /login code ${action.email} <6-digits>`,
            theme.feedback.success
          )
          stopSpinner(
            `Check ${action.email}, then run /login code ${action.email} <6-digits>`,
            theme.feedback.success
          )
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          appendNotice(`Email login failed: ${message}`, theme.feedback.error)
          stopSpinner("Email login failed.", theme.feedback.error)
        } finally {
          setComposerBusy(false)
          input.focus()
          renderer.requestRender()
        }
      } else {
        appendNotice(
          "Cloud login is not included in Psionic Code v0.2 (local Psionic build).",
          theme.text.secondary
        )
      }
      return true
    }

    if (action.kind === "login-email-verify") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        setComposerBusy(true)
        startSpinner("Verifying 6-digit login code…", false)
        try {
          const { verifyMagicEmailLogin } = await import("../auth/openagentsAuth.ts")
          const auth = await Effect.runPromise(verifyMagicEmailLogin(action.email, action.code))
          appendNotice(
            `Logged in to ${auth.origin} as ${auth.email || auth.label}. Refreshing cloud models…`,
            theme.feedback.success
          )
          await refreshSelection(activeMode === "local" ? "auto" : activeMode)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          appendNotice(`Code verification failed: ${message}`, theme.feedback.error)
          stopSpinner("Code verification failed.", theme.feedback.error)
        } finally {
          setComposerBusy(false)
          input.focus()
          renderer.requestRender()
        }
      } else {
        appendNotice(
          "Cloud login is not included in Psionic Code v0.2 (local Psionic build).",
          theme.text.secondary
        )
      }
      return true
    }

    if (action.kind === "login-api-key") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        setComposerBusy(true)
        startSpinner("Validating OpenAgents API key…", false)
        try {
          const { loginWithApiKey } = await import("../auth/openagentsAuth.ts")
          const auth = await Effect.runPromise(loginWithApiKey(action.apiKey))
          appendNotice(
            `Saved API key for ${auth.origin} (${auth.email || auth.label}). Refreshing cloud models…`,
            theme.feedback.success
          )
          await refreshSelection(activeMode === "local" ? "auto" : activeMode)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          appendNotice(`API key login failed: ${message}`, theme.feedback.error)
          stopSpinner("API key login failed.", theme.feedback.error)
        } finally {
          setComposerBusy(false)
          input.focus()
          renderer.requestRender()
        }
      } else {
        appendNotice(
          "Cloud login is not included in Psionic Code v0.2 (local Psionic build).",
          theme.text.secondary
        )
      }
      return true
    }

    if (action.kind === "logout") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        setComposerBusy(true)
        startSpinner("Logging out…", false)
        try {
          const { logoutOpenAgents } = await import("../auth/openagentsAuth.ts")
          const removed = await logoutOpenAgents()
          appendNotice(
            removed ? "Logged out of OpenAgents Cloud." : "Not currently logged in.",
            theme.feedback.info
          )
          await refreshSelection(activeMode === "cloud" ? "auto" : activeMode)
        } finally {
          setComposerBusy(false)
          input.focus()
          renderer.requestRender()
        }
      } else {
        appendNotice(
          "Cloud logout is not included in Psionic Code v0.2 (local Psionic build).",
          theme.text.secondary
        )
      }
      return true
    }

    if (action.kind === "whoami") {
      await executeWhoamiAction()
      return true
    }

    if (action.kind === "provider-updated") {
      setComposerBusy(true)
      startSpinner("Refreshing model catalog…", false)
      try {
        const discovered = await discoverAvailableModelsDetailed({ mode: activeMode })
        if (session) {
          session.updateSelection({
            endpoint: session.getEndpoint(),
            catalog: discovered.models,
            mode: activeMode,
            cloudAuth: discovered.cloudAuth
          })
        }
        stopSpinner()
        appendNotice(action.text, theme.feedback.success)
        updateChrome()
      } finally {
        setComposerBusy(false)
        input.focus()
        renderer.requestRender()
      }
      return true
    }

    if (action.kind === "switch-mode") {
      setComposerBusy(true)
      saveStoredPreferences({ mode: action.mode })
      startSpinner(`Switching to ${action.mode} mode…`, false)
      try {
        await refreshSelection(action.mode)
      } finally {
        setComposerBusy(false)
        input.focus()
        renderer.requestRender()
      }
      return true
    }

    return false
  }

  const schedulePromptQueueDrain = (): void => {
    if (closing || turnGuard.isActive() || promptQueue.isEmpty()) return
    setTimeout(() => {
      if (closing || turnGuard.isActive() || promptQueue.isEmpty()) return
      const next = promptQueue.dequeue()
      refreshPromptQueueBar()
      if (next) {
        void runPrompt(next.text)
      }
    }, 0)
  }

  const releaseTurnGeneration = (
    gen: number,
    opts?: { readonly skipDrain?: boolean | undefined }
  ): void => {
    if (!turnGuard.finish(gen)) return
    if (activeTurnGeneration === gen) {
      activeTurnGeneration = undefined
    }
    syncComposerVisualState()
    if (!opts?.skipDrain && !closing) {
      schedulePromptQueueDrain()
    }
  }

  const executeWhoamiAction = async (): Promise<void> => {
    if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
      const { fetchOpenAgentsWhoami } = await import("../auth/openagentsAuth.ts")
      const whoami = await fetchOpenAgentsWhoami()
      if (!whoami.loggedIn) {
        appendNotice(
          `Not logged in to ${whoami.origin}. Run /login (or /login email <you@domain.com>).`,
          theme.text.secondary
        )
      } else {
        const credits =
          whoami.usdCredits !== undefined ? `\nCredits: $${whoami.usdCredits.toFixed(2)}` : ""
        appendNotice(
          `Account: ${whoami.email || whoami.label || whoami.accountId}\nOrigin:  ${whoami.origin}\nMode:    ${activeMode}${credits}`,
          theme.feedback.success
        )
      }
      return
    }
    appendNotice(
      "Account status (/whoami) is not included in Psionic Code v0.2 (local Psionic build).",
      theme.text.secondary
    )
  }

  const executeTuiModeAction = (
    action: Extract<SlashActionResult, { readonly kind: "tui-mode" }>
  ): void => {
    if (!action.mode) {
      const fallbackNote = resolvedScreenMode.fallbackReason
        ? ` (auto-fallback: ${resolvedScreenMode.fallbackReason})`
        : ""
      appendNotice(
        `TUI screen mode: ${resolvedScreenMode.preference} (${resolvedScreenMode.screenMode})${fallbackNote}\nUsage: /tui fullscreen | classic | split-footer`,
        theme.text.secondary
      )
      return
    }
    const nextScreenMode = preferenceToOpenTuiScreenMode(action.mode)
    saveStoredPreferences({ tuiScreenMode: action.mode })
    resolvedScreenMode = {
      preference: action.mode,
      screenMode: nextScreenMode,
      source: "preference"
    }
    let switchedLive = false
    try {
      if (nextScreenMode === "split-footer") {
        renderer.footerHeight = DEFAULT_SPLIT_FOOTER_HEIGHT
      }
      renderer.screenMode = nextScreenMode
      switchedLive = true
    } catch {
      switchedLive = false
    }
    appendNotice(
      switchedLive
        ? `Switched TUI screen mode to ${action.mode} (${nextScreenMode}) and saved preference.`
        : `Saved TUI screen mode preference '${action.mode}' (${nextScreenMode}) for next launch.`,
      theme.feedback.success
    )
    renderer.requestRender()
  }

  const executeExportAction = (
    action: Extract<SlashActionResult, { readonly kind: "export" }>,
    options: { readonly isMidTurn?: boolean | undefined } = {}
  ): void => {
    const isMidTurn = options.isMidTurn ?? (session?.hasActiveTurn() ?? false)
    if (!session) {
      appendNotice("No active session to export yet.", theme.feedback.warning)
      if (!isMidTurn) {
        stopSpinner("No active session to export yet.", theme.feedback.warning)
      }
      return
    }
    try {
      const viewedSubagent =
        viewingSubagentId !== undefined && !action.allSubagents && action.format !== "markdown"
          ? session.getSubagentRegistry().get(viewingSubagentId)
          : undefined
      if (viewedSubagent) {
        const exported = exportSubagentAtif({
          record: viewedSubagent,
          cwd: process.cwd(),
          provider: session.getEndpoint().provider,
          format:
            action.format === "jsonl" ? "jsonl" : action.format === "atif" ? "atif" : undefined,
          outputPath: action.outputPath,
          redact: action.redact,
          force: action.force
        })
        const copied =
          copyPathToClipboard(exported.filePath) || writeOsc52Clipboard(exported.filePath)
        appendNotice(
          formatExportNotice(exported, {
            copied,
            subagentLabel: `${viewedSubagent.subagentType} (${viewedSubagent.id})`
          }),
          theme.feedback.success
        )
        if (!isMidTurn) {
          stopSpinner(
            `Exported ${path.basename(exported.filePath)}${copied ? " (path copied)" : ""}`,
            theme.feedback.success
          )
        }
      } else {
        const stats = session.getExportStats()
        const exported = exportSession({
          sessionId: session.getSessionId(),
          cwd: process.cwd(),
          model: session.getEndpoint().model,
          provider: session.getEndpoint().provider,
          history: session.getExportHistory(),
          startedAt: session.getStartedAt(),
          executionMode: session.getMode(),
          reasoningEffort: session.getReasoningEffort(),
          totalInputTokens: stats.totalInputTokens,
          totalOutputTokens: stats.totalOutputTokens,
          state: isMidTurn ? "interrupted" : "ended",
          subagents: session.getSubagentRegistry().listAll(),
          goal: session.getGoalStore().getGoal(),
          persistentMode: session.isPersistentMode(),
          decisionReceipts: session.getDecisionReceipts(),
          policyManifest: session.getPolicyManifest(),
          componentSpans: session.getComponentSpans(),
          format: action.format,
          outputPath: action.outputPath,
          redact: action.redact,
          force: action.force
        })
        const copied =
          copyPathToClipboard(exported.filePath) || writeOsc52Clipboard(exported.filePath)
        appendNotice(formatExportNotice(exported, { copied }), theme.feedback.success)
        if (!isMidTurn) {
          stopSpinner(
            `Exported ${path.basename(exported.filePath)}${copied ? " (path copied)" : ""}`,
            theme.feedback.success
          )
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      appendNotice(`Export failed: ${message}`, theme.feedback.error)
      if (!isMidTurn) {
        stopSpinner(`Export failed: ${message}`, theme.feedback.error)
      }
    }
  }

  const executeDiffAction = async (
    action: Extract<SlashActionResult, { readonly kind: "diff" }>
  ): Promise<void> => {
    const diffResult = await readWorkspaceGitDiff(process.cwd(), { staged: action.staged })
    appendNotice(diffResult.summary, diffResult.ok ? theme.text.secondary : theme.feedback.error)
    if (diffResult.lines.length > 0) {
      transcriptWindow.push({
        id: nextTranscriptItemId("diff"),
        kind: "diff",
        estimatedLines: Math.max(2, diffResult.lines.length),
        createNode: () => createDiffBlockRenderable(renderer, theme, diffResult.lines)
      })
      renderer.requestRender()
    }
  }

  const executeCheckpointListAction = async (): Promise<void> => {
    const list = await listGitCheckpoints(process.cwd())
    if (list.length === 0) {
      appendNotice(
        "No git checkpoints saved for this repository. Create one with `/checkpoint [label]`.",
        theme.text.secondary
      )
    } else {
      const lines = [
        `Saved git checkpoints (${list.length}):`,
        ...list
          .slice(0, 15)
          .map(
            (c, idx) =>
              `  ${String(idx + 1).padStart(2, " ")}. ${c.checkpointId} (${c.commitSha.slice(0, 8)})`
          ),
        "",
        "Restore with: /undo [checkpoint-id]"
      ]
      appendNotice(lines.join("\n"), theme.text.secondary)
    }
  }

  const executeThemeAction = (
    action: Extract<SlashActionResult, { readonly kind: "theme" }>
  ): void => {
    saveStoredPreferences({ theme: action.name })
    applyThemeTokensLive(action.name)
    appendNotice(
      `Switched theme to '${action.name}' (${activeThemeName}).`,
      theme.feedback.success
    )
  }

  const executeConfigAction = (
    action: Extract<SlashActionResult, { readonly kind: "config" }>
  ): void => {
    if (action.action === "open") {
      openConfigPicker()
      return
    }
    const key = (action.key ?? "").trim().toLowerCase()
    const val = (action.value ?? "").trim().toLowerCase()
    if (key === "editormode" || key === "editor") {
      if (val === "vim" || val === "normal") {
        editorMode = val
        vimState = createVimState({
          text: input.plainText,
          cursor: input.cursorOffset,
          mode: editorMode === "vim" ? "normal" : "insert"
        })
        saveStoredPreferences({ editorMode })
        appendNotice(`Editor mode set to '${editorMode}'.`, theme.feedback.success)
        updateChrome()
        return
      }
    } else if (key === "theme") {
      if (val === "dark" || val === "light" || val === "none" || val === "auto") {
        saveStoredPreferences({ theme: val })
        applyThemeTokensLive(val)
        appendNotice(`Switched theme to '${val}' (${activeThemeName}).`, theme.feedback.success)
        return
      }
    } else if (key === "screenmode" || key === "screen") {
      if (val === "alternate-screen" || val === "inline") {
        screenModePref = val
        saveStoredPreferences({ screenMode: val })
        appendNotice(
          `Screen mode set to '${val}' (applies on next launch).`,
          theme.feedback.success
        )
        return
      }
    }
    openConfigPicker()
  }

  const executeVimAction = (
    action: Extract<SlashActionResult, { readonly kind: "vim" }>
  ): void => {
    if (action.action === "status") {
      appendNotice(
        `Vim editor mode is ${editorMode === "vim" ? `ON (${formatVimModeBadge(vimState.mode)})` : "OFF (normal)"}. Toggle with /vim [on|off].`,
        theme.text.secondary
      )
      return
    }
    editorMode =
      action.action === "on"
        ? "vim"
        : action.action === "off"
          ? "normal"
          : editorMode === "vim"
            ? "normal"
            : "vim"
    vimState = createVimState({
      text: input.plainText,
      cursor: input.cursorOffset,
      mode: editorMode === "vim" ? "normal" : "insert"
    })
    saveStoredPreferences({ editorMode })
    appendNotice(
      editorMode === "vim"
        ? "Vim editor mode enabled (Esc for NORMAL, i/a/o for INSERT, v for VISUAL)."
        : "Vim editor mode disabled (standard composer mode).",
      theme.feedback.success
    )
    updateChrome()
  }

  const executeSafeImmediateSlashCommand = async (trimmed: string): Promise<void> => {
    const activeSession =
      session ??
      new ChatSession(
        {
          provider: "unconnected",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "none"
        },
        systemPrompt,
        [],
        activeMode,
        undefined,
        undefined,
        process.cwd(),
        undefined,
        activeHarness
      )
    const action = activeSession.handleInput(trimmed)
    if (action.kind === "exit") {
      await finishAndExit()
      return
    }
    if (action.kind === "export") {
      executeExportAction(action, { isMidTurn: true })
      return
    }
    if (action.kind === "output") {
      if (action.openPicker === "model") {
        openModelPicker()
        return
      }
      if (action.openPicker === "theme") {
        openThemePicker()
        return
      }
      if (action.openPicker === "config") {
        openConfigPicker()
        return
      }
      if (action.openPicker === "mcp") {
        openMcpPicker()
        return
      }
      if (action.openPicker === "find") {
        openTranscriptSearch(action.searchQuery ?? "")
        return
      }
      appendNotice(action.text, theme.text.secondary)
      updateChrome()
      return
    }
    if (action.kind === "diff") {
      await executeDiffAction(action)
      return
    }
    if (action.kind === "checkpoint-list") {
      await executeCheckpointListAction()
      return
    }
    if (action.kind === "whoami") {
      await executeWhoamiAction()
      return
    }
    if (action.kind === "tui-mode") {
      executeTuiModeAction(action)
      return
    }
    if (action.kind === "theme") {
      executeThemeAction(action)
      return
    }
    if (action.kind === "config") {
      executeConfigAction(action)
      return
    }
    if (action.kind === "vim") {
      executeVimAction(action)
      return
    }
    if (action.kind === "mcp" && action.action === "status") {
      if (action.interactive) {
        openMcpPicker()
      } else {
        appendNotice(mcpManager.formatStatus(), theme.text.secondary)
      }
      return
    }
    if (action.kind === "permission-changed") {
      appendNotice(action.text, theme.feedback.info)
      updateChrome()
      return
    }
    if (action.kind === "persistent-changed") {
      appendNotice(action.text, action.enabled ? theme.feedback.success : theme.text.secondary)
      updateChrome()
      return
    }
    if (action.kind === "rsi-cloud-action") {
      if (!session) {
        appendNotice("No active session for Cloud RSI action yet.", theme.feedback.warning)
        return
      }
      const rsiInput: Record<string, unknown> = { workspaceDir: process.cwd() }
      if (action.loopRef) rsiInput["loopId"] = action.loopRef
      if (action.capUsdMicros !== undefined) rsiInput["monthlyCapUsdMicros"] = action.capUsdMicros
      const res = await invokeOpenAgentsRsiAction({
        verb: action.verb,
        input: rsiInput,
        auth: session.getCloudAuth()
      })
      if (!res.ok) {
        appendNotice(`Cloud RSI (${res.action}) failed: ${res.error}`, theme.feedback.error)
      } else {
        const pretty = JSON.stringify(res.result, null, 2)
        appendNotice(`Cloud RSI (${res.action}):\n${pretty}`, theme.feedback.success)
      }
      updateChrome()
      return
    }
  }

  const runPrompt = async (
    raw: string,
    options?: {
      readonly displayUserText?: string | false | undefined
      readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
      readonly priority?: PromptQueuePriority | undefined
    }
  ): Promise<void> => {
    const trimmed = raw.trim()
    if (trimmed.length === 0) return

    if (turnGuard.isActive()) {
      if (isSafeImmediateSlashCommand(trimmed)) {
        await executeSafeImmediateSlashCommand(trimmed)
        return
      }
      promptQueue.enqueue(trimmed, options?.priority ?? "next")
      refreshPromptQueueBar()
      return
    }

    const turnGen = turnGuard.beginDispatch()
    if (turnGen === undefined) {
      if (isSafeImmediateSlashCommand(trimmed)) {
        await executeSafeImmediateSlashCommand(trimmed)
        return
      }
      promptQueue.enqueue(trimmed, options?.priority ?? "next")
      refreshPromptQueueBar()
      return
    }
    activeTurnGeneration = turnGen
    syncComposerVisualState()

    let skipDrain = false
    try {
      const outcome = await executePromptBody(trimmed, turnGen, options)
      skipDrain = outcome?.wasInterrupted === true
    } finally {
      releaseTurnGeneration(turnGen, { skipDrain })
      if (!closing) {
        input.focus()
        renderer.requestRender()
      }
    }
  }

  const executePromptBody = async (
    trimmed: string,
    turnGen: number,
    options?: {
      readonly displayUserText?: string | false | undefined
      readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
    }
  ): Promise<{ readonly wasInterrupted?: boolean | undefined } | void> => {

    if (!session) {
      await endpointPromise
    }

    const activeSession =
      session ??
      new ChatSession(
        {
          provider: "unconnected",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "none"
        },
        systemPrompt,
        [],
        activeMode,
        undefined,
        undefined,
        process.cwd(),
        undefined,
        activeHarness
      )

    const action = activeSession.handleInput(trimmed)
    if (action.kind === "exit") {
      await finishAndExit()
      return
    }
    if (action.kind === "tui-mode") {
      executeTuiModeAction(action)
      return
    }
    if (await handleAuthAndModeAction(action)) {
      return
    }
    if (!session) {
      if (action.kind === "output") {
        if (action.switchedHarness) {
          activeHarness = action.switchedHarness
          saveStoredPreferences({ decoderHarness: action.switchedHarness })
        }
        if (action.switchedEffort) {
          activeEffort = action.switchedEffort
          saveStoredPreferences({ reasoningEffort: action.switchedEffort })
        }
        appendNotice(action.text, theme.text.secondary)
        return
      }
      appendNotice(
        cloudCapabilities.cloudEnabled
          ? "No inference endpoint connected yet. Run /login for OpenAgents Cloud or /mode local for local Psionic."
          : "No local Psionic server found. Run 'psionic-code setup' or 'psionic-code models install pq4a'.",
        theme.feedback.error
      )
      return
    }
    if (action.kind === "clear") {
      session.getSubagentRegistry().clearAll()
      viewingSubagentId = undefined
      panelSelectedIndex = undefined
      subagentViewController.dispose()
      syncActiveViewport()
      disposeThinkingBlocks()
      transcriptWindow.clear()
      appendWelcomeHeader()
      refreshAgentPanel()
      stopSpinner()
      updateChrome()
      return
    }
    if (action.kind === "output") {
      if (action.openPicker === "model") {
        openModelPicker()
        return
      }
      if (action.openPicker === "theme") {
        openThemePicker()
        return
      }
      if (action.openPicker === "config") {
        openConfigPicker()
        return
      }
      if (action.openPicker === "mcp") {
        openMcpPicker()
        return
      }
      if (action.openPicker === "find") {
        openTranscriptSearch(action.searchQuery ?? "")
        return
      }
      if (action.switchedEndpoint) {
        saveStoredPreferences({
          model: action.switchedEndpoint.model,
          provider: action.switchedEndpoint.provider,
          baseUrl: action.switchedEndpoint.baseUrl
        })
        session.prewarmPrefix()
        mcpManager.setTaskRuntime(session.getTaskRuntime())
      }
      if (action.switchedSubagentModel !== undefined) {
        activeSubagentModel =
          action.switchedSubagentModel.length > 0 ? action.switchedSubagentModel : undefined
        saveStoredPreferences({ subagentModel: action.switchedSubagentModel })
      }
      if (action.switchedSubagentEffort !== undefined) {
        activeSubagentEffort = parseOptionalEffort(action.switchedSubagentEffort)
        saveStoredPreferences({ subagentEffort: action.switchedSubagentEffort })
      }
      if (action.switchedHarness) {
        activeHarness = action.switchedHarness
        saveStoredPreferences({ decoderHarness: action.switchedHarness })
      }
      if (action.switchedEffort) {
        activeEffort = action.switchedEffort
        saveStoredPreferences({ reasoningEffort: action.switchedEffort })
      }
      appendNotice(action.text, theme.text.secondary)
      updateChrome()
      return
    }
    if (action.kind === "tbench") {
      appendUserMessage(action.rawCommand)
      setComposerBusy(true)
      startSpinner("Running Terminal-Bench…", false)
      const progress = createTBenchProgressCallbacks()
      try {
        const result = await tbenchController.executeSlashCommand(action.rawCommand, {
          conversationId: session.getTranscriptSessionId(),
          progress
        })
        updateChrome()
        if (result.kind === "error") {
          stopSpinner("Terminal-Bench command failed.", theme.feedback.error)
          appendNotice(result.error, theme.feedback.error)
          return
        }
        if (result.kind === "markdown") {
          stopSpinner()
          appendMarkdownBlock(result.markdown)
          return
        }
        // `run-turn`: show compact header, release turn guard so `runPrompt` streams the live
        // agent turn without dumping the raw Step-0 snapshot prompt into the user band, then auto-verify.
        stopSpinner()
        appendMarkdownBlock(result.headerMarkdown)
        releaseTurnGeneration(turnGen, { skipDrain: true })
        await runPrompt(result.agentPrompt, { displayUserText: false })
        if (!closing && result.shouldAutoVerify && tbenchController.getActiveSession() !== null) {
          const verifyGen = turnGuard.beginDispatch()
          if (verifyGen !== undefined) {
            activeTurnGeneration = verifyGen
            turnGuard.markRunning(verifyGen)
            syncComposerVisualState()
          }
          startSpinner(`Verifying ${result.task.slug}…`, false)
          try {
            const verified = await tbenchController.verifyActiveSession(
              createTBenchProgressCallbacks()
            )
            stopSpinner()
            if (verified) {
              appendMarkdownBlock(verified.markdown)
            }
          } finally {
            if (verifyGen !== undefined) {
              releaseTurnGeneration(verifyGen)
            }
            updateChrome()
            input.focus()
            renderer.requestRender()
          }
        }
        return
      } finally {
        setComposerBusy(false)
        updateChrome()
        input.focus()
        renderer.requestRender()
      }
    }
    if (action.kind === "resume") {
      if (!action.selector) {
        openResumePicker(false)
        return
      }
      const atifFile = resolveAtifFilePath(action.selector, process.cwd())
      let loaded: LoadedSession | undefined
      if (atifFile) {
        try {
          loaded = importAtifFile(atifFile)
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          appendNotice(`Could not import ATIF trajectory ${atifFile}: ${msg}`, theme.feedback.error)
          return
        }
      } else {
        loaded = loadSavedSession(action.selector, { cwd: process.cwd() })
      }
      if (!loaded) {
        appendNotice(
          `No saved session matched '${action.selector}'. Run /resume to open the interactive session picker.`,
          theme.feedback.warning
        )
        return
      }
      applyLoadedSession(loaded, Boolean(atifFile))
      return
    }
    if (action.kind === "fork") {
      const forkedWriter = createSessionTranscript({
        cwd: process.cwd(),
        endpoint: session.getEndpoint(),
        decoderHarness: session.getDecoderHarness()
      })
      session.forkToTranscript(forkedWriter)
      appendNotice(
        forkedWriter
          ? `Forked session into ${forkedWriter.sessionId} (${forkedWriter.filePath}).`
          : "Forked session in memory.",
        theme.feedback.success
      )
      updateChrome()
      return
    }
    if (action.kind === "export") {
      executeExportAction(action, { isMidTurn: false })
      return
    }
    if (action.kind === "compact") {
      setComposerBusy(true)
      activeAbort = new AbortController()
      startSpinner("Compacting conversation context…", true)
      try {
        const result = await Effect.runPromise(
          session.compactHistoryWithDecision(action.focus, {
            signal: activeAbort.signal
          })
        )
        if (result.beforeMessages === 0) {
          appendNotice(result.summary, theme.text.secondary)
        } else {
          appendNotice(
            `Compacted ${result.beforeMessages} messages → ${result.afterMessages} (~${result.beforeTokens.toLocaleString("en-US")} → ~${result.afterTokens.toLocaleString("en-US")} est. tok)${result.usedModel ? "" : " [local summary]"}.\n\n${result.summary}`,
            theme.feedback.success
          )
        }
        stopSpinner()
        updateChrome()
      } finally {
        activeAbort = undefined
        if (spinnerTimer) stopSpinner()
        setComposerBusy(false)
        input.focus()
        renderer.requestRender()
      }
      return
    }
    if (action.kind === "permission-changed") {
      appendNotice(action.text, theme.feedback.info)
      updateChrome()
      return
    }
    if (action.kind === "checkpoint-save") {
      const label = action.label ?? `manual-${Date.now()}`
      const saved = await saveGitCheckpoint({ cwd: process.cwd(), checkpointId: label })
      if (saved.ok) {
        appendNotice(
          `Saved git checkpoint '${saved.checkpointId}' (${saved.refName})`,
          theme.feedback.success
        )
      } else {
        appendNotice(`Checkpoint failed: ${saved.error ?? "unknown error"}`, theme.feedback.error)
      }
      return
    }
    if (action.kind === "checkpoint-list") {
      await executeCheckpointListAction()
      return
    }
    if (action.kind === "rewind") {
      appendNotice(action.text, action.ok ? theme.feedback.success : theme.feedback.warning)
      updateChrome()
      return
    }
    if (action.kind === "checkpoint-undo") {
      const targetCwd = session.getCwd()
      const list = await listGitCheckpoints(targetCwd)
      const targetId = action.checkpointId ?? list[0]?.checkpointId
      if (!targetId) {
        appendNotice(
          "No turn snapshots or git checkpoints available to rewind.",
          theme.feedback.warning
        )
        return
      }
      const restored = await restoreGitCheckpoint({ cwd: targetCwd, checkpointId: targetId })
      if (restored.ok) {
        session.getFileStateCache().clear()
        appendNotice(
          `Restored workspace to git checkpoint '${restored.checkpointId}'.`,
          theme.feedback.success
        )
        updateChrome()
      } else {
        appendNotice(`Rewind failed: ${restored.error ?? "unknown error"}`, theme.feedback.error)
      }
      return
    }
    if (action.kind === "trust-changed") {
      mcpManager.setWorkspaceTrusted(action.trusted)
      session.setDynamicTools(mcpManager.getWorkspaceTools())
      appendNotice(
        action.text,
        action.trusted ? theme.feedback.success : theme.feedback.warning
      )
      return
    }
    if (action.kind === "mcp") {
      if (action.action === "status" && action.interactive) {
        openMcpPicker()
        return
      }
      if (action.action === "refresh") {
        mcpManager.refreshDiscovery()
        appendNotice(mcpManager.formatStatus(), theme.text.secondary)
        return
      }
      if (action.action === "status") {
        appendNotice(mcpManager.formatStatus(), theme.text.secondary)
        return
      }
      if (action.action === "disconnect") {
        const target = action.target ?? "all"
        if (target === "all") {
          mcpManager.disconnectAll()
          session.setDynamicTools([])
          appendNotice("Disconnected all MCP servers.", theme.feedback.info)
        } else {
          const ok = mcpManager.disconnectServer(target)
          session.setDynamicTools(mcpManager.getWorkspaceTools())
          appendNotice(
            ok ? `Disconnected MCP server '${target}'.` : `Unknown MCP server '${target}'.`,
            ok ? theme.feedback.info : theme.feedback.warning
          )
        }
        return
      }
      if (action.action === "connect") {
        const target = action.target ?? "all"
        setComposerBusy(true)
        startSpinner(`Connecting MCP (${target})…`, false)
        try {
          const targets =
            target === "all"
              ? mcpManager
                  .listServers()
                  .filter((s) => !s.spec.disabled)
                  .map((s) => s.spec.name)
              : [target]
          if (targets.length === 0) {
            appendNotice(
              "No enabled MCP servers discovered. Add `.mcp.json` or `~/.openagents/psionic-code/mcp.json`.",
              theme.feedback.warning
            )
          } else {
            const results: Array<string> = []
            for (const serverName of targets) {
              updateSpinnerVerb(`Connecting MCP '${serverName}'…`)
              const res = await mcpManager.connectServer(serverName)
              results.push(res.message)
            }
            session.setDynamicTools(mcpManager.getWorkspaceTools())
            appendNotice(results.join("\n"), theme.feedback.success)
          }
          stopSpinner()
        } finally {
          setComposerBusy(false)
          input.focus()
          renderer.requestRender()
        }
        return
      }
    }
    if (action.kind === "theme") {
      executeThemeAction(action)
      return
    }
    if (action.kind === "config") {
      executeConfigAction(action)
      return
    }
    if (action.kind === "vim") {
      executeVimAction(action)
      return
    }
    if (action.kind === "diff") {
      await executeDiffAction(action)
      return
    }
    if (action.kind === "boot-local-psionic") {
      setComposerBusy(true)
      startSpinner(`Booting ${action.spec.label}…`, false)
      try {
        const baseUrl = await ensureLocalPsionicServer(action.spec, {
          onProgress: (msg) => {
            updateSpinnerVerb(msg)
          }
        })
        const bootedProps = await probePsionicServerProps(action.spec.port)
        const nextProvider = localPsionicProviderName(action.spec.kind)
        session.setEndpoint({
          provider: nextProvider,
          protocol: "openai",
          baseUrl,
          model: action.spec.id,
          ...(bootedProps?.contextWindowTokens !== undefined
            ? { contextLimit: bootedProps.contextWindowTokens }
            : {})
        })
        saveStoredPreferences({
          model: action.spec.id,
          provider: nextProvider,
          baseUrl
        })
        await refreshSelection(activeMode)
        appendNotice(
          `Started & switched to ${action.spec.label} (${baseUrl}).`,
          theme.feedback.success
        )
        stopSpinner()
        updateChrome()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        appendNotice(`Failed to boot ${action.spec.label}: ${message}`, theme.feedback.error)
        stopSpinner(`Failed to boot ${action.spec.label}.`, theme.feedback.error)
      } finally {
        setComposerBusy(false)
        input.focus()
        renderer.requestRender()
      }
      return
    }
    if (action.kind === "persistent-changed") {
      appendNotice(action.text, action.enabled ? theme.feedback.success : theme.text.secondary)
      updateChrome()
      return
    }
    if (action.kind === "coordinator-changed") {
      appendNotice(action.text, action.enabled ? theme.feedback.success : theme.text.secondary)
      updateChrome()
      return
    }
    if (action.kind === "rsi-cloud-action") {
      setComposerBusy(true)
      startSpinner(`Calling OpenAgents Cloud RSI (${action.verb})…`, true)
      try {
        const input: Record<string, unknown> = { workspaceDir: process.cwd() }
        if (action.loopRef) input["loopId"] = action.loopRef
        if (action.capUsdMicros !== undefined) input["monthlyCapUsdMicros"] = action.capUsdMicros
        const res = await invokeOpenAgentsRsiAction({
          verb: action.verb,
          input,
          auth: session.getCloudAuth()
        })
        if (!res.ok) {
          appendNotice(`Cloud RSI (${res.action}) failed: ${res.error}`, theme.feedback.error)
        } else {
          const pretty = JSON.stringify(res.result, null, 2)
          appendNotice(`Cloud RSI (${res.action}):\n${pretty}`, theme.feedback.success)
        }
      } finally {
        stopSpinner()
        setComposerBusy(false)
        updateChrome()
        input.focus()
        renderer.requestRender()
      }
      return
    }
    if (action.kind === "skill-fork") {
      setComposerBusy(true)
      activeAbort = new AbortController()
      startSpinner(`Running forked skill /${action.skillName}…`, true)
      try {
        const res = await Effect.runPromise(
          session.runForkedSkill(action.skillName, action.args, {
            signal: activeAbort.signal,
            onProgress: (detail) => {
              updateSpinnerVerb(`/${action.skillName} · ${detail}`)
            }
          })
        )
        appendNotice(res.content, res.ok ? theme.text.primary : theme.feedback.error)
        stopSpinner()
      } finally {
        activeAbort = undefined
        if (spinnerTimer) {
          stopSpinner()
        }
        setComposerBusy(false)
        updateChrome()
        input.focus()
        renderer.requestRender()
      }
      return
    }
    if (action.kind === "goal-run" || action.kind === "rsi-run") {
      appendNotice(action.notice, theme.feedback.info)
      updateChrome()
    }
    if (action.kind !== "prompt" && action.kind !== "goal-run" && action.kind !== "rsi-run") {
      return
    }

    // If the user is currently viewing a subagent's chat, send the follow-up directly to that subagent.
    if (viewingSubagentId !== undefined) {
      const registry = session.getSubagentRegistry()
      const targetRecord = registry.get(viewingSubagentId)
      if (targetRecord) {
        if (targetRecord.status === "running") {
          stopSpinner(
            "Subagent is still running. Press x in the panel to stop it.",
            theme.feedback.warning
          )
          return
        }
        setComposerBusy(true)
        activeAbort = new AbortController()
        startSpinner(`Messaging ${targetRecord.subagentType} subagent…`, true)
        try {
          await Effect.runPromise(
            runSubagentFollowUp(targetRecord, action.prompt, registry, {
              signal: activeAbort.signal,
              onProgress: (detail) => {
                updateSpinnerVerb(`Subagent · ${detail}`)
              }
            })
          )
          stopSpinner()
        } finally {
          activeAbort = undefined
          if (spinnerTimer) {
            stopSpinner()
          }
          setComposerBusy(false)
          input.focus()
          renderer.requestRender()
        }
        return
      }
    }

    if (
      action.kind !== "goal-run" &&
      action.kind !== "rsi-run" &&
      options?.displayUserText !== false
    ) {
      appendUserMessage(
        typeof options?.displayUserText === "string" ? options.displayUserText : action.prompt
      )
    }

    let nextLoopPrompt: string | undefined = action.prompt
    let anyTurnInterrupted = false
    while (nextLoopPrompt !== undefined && !closing) {
      const promptToSend = nextLoopPrompt
      nextLoopPrompt = undefined
      const turnStartedAt = Date.now()
      const statsBefore = session.getStats()
      let wasInterrupted = false
      let hadError = false
      let turnFinalText = ""

      setComposerBusy(true)
      turnCounter += 1
      const turnId = turnCounter
      activeAbort = new AbortController()
      const signal = activeAbort.signal

      startSpinner(
        session.getGoalStore().getGoal()?.status === "active" ? "Pursuing goal…" : "Working…",
        true
      )

      const turnBox = new BoxRenderable(renderer, {
        id: `psionic-turn-${turnId}`,
        width: "100%",
        marginTop: 1,
        flexDirection: "column"
      })
      const turnContent = new BoxRenderable(renderer, {
        id: `psionic-turn-content-${turnId}`,
        width: "100%",
        flexDirection: "column",
        gap: 1
      })
      const turnFooter = new BoxRenderable(renderer, {
        id: `psionic-turn-footer-${turnId}`,
        width: "100%",
        height: 1,
        flexDirection: "row",
        justifyContent: "flex-end",
        paddingLeft: 1,
        paddingRight: 2
      })
      const metricsText = new TextRenderable(renderer, {
        id: `psionic-turn-metrics-${turnId}`,
        content: "",
        fg: theme.text.muted,
        height: 1
      })
      turnFooter.add(metricsText)
      turnBox.add(turnContent)
      turnBox.add(turnFooter)
      if (!transcriptWindow.isFollowingTail()) {
        transcriptWindow.jumpToBottom()
      }
      const turnItemId = nextTranscriptItemId(`turn-${turnId}`)
      const completedToolSnapshots: Array<{
        readonly name: string
        readonly summary: string
        readonly preview: string
        readonly ok: boolean
        readonly durationMs: number
      }> = []
      let finalizedReasoningSnapshot = ""
      let finalizedMetricsSnapshot: ChatTurnMetrics | undefined
      transcriptWindow.push({
        id: turnItemId,
        kind: "turn",
        estimatedLines: 4,
        initialNode: turnBox,
        pinned: true,
        createNode: () =>
          buildStaticTurnBox({
            reasoning: finalizedReasoningSnapshot,
            tools: completedToolSnapshots,
            reply: turnFinalText,
            metrics: finalizedMetricsSnapshot
          })
      })
      renderer.requestRender()

      let thinkingBlock: ThinkingBlockHandle | undefined
      let replyBox: BoxRenderable | undefined
      let liveMarkdown: MarkdownRenderable | undefined
      let stepIndex = 0
      const toolRowMap = new Map<string, ToolTreeRow>()
      const toolRawArgsMap = new Map<string, string>()

      // Render turn-scoped System One notices inline inside `turnContent` at their
      // exact chronological position instead of appending to `scrollBox` after `turnBox`
      // (which previously caused notices to get pushed to the bottom as the turn streamed).
      const appendTurnNotice = (text: string, color: string = theme.text.muted): void => {
        const trimmed = text.trim()
        if (trimmed.length === 0) return
        const box = new BoxRenderable(renderer, {
          width: "100%",
          flexDirection: "column",
          paddingLeft: 3,
          paddingRight: 1
        })
        for (const line of trimmed.split("\n")) {
          box.add(
            new TextRenderable(renderer, {
              content: line.length > 0 ? line : " ",
              fg: color,
              width: "100%",
              wrapMode: "word"
            })
          )
        }
        turnContent.add(box)
      }

      // Collapsible Markdown-highlighted `∴ Thinking… ▾` block matching OpenAgents Web (`Reasoning.ts`):
      // streams expanded with syntax-highlighted Markdown, holds 2s after finishing, then animates closed.
      const ensureThinkingBlock = (): ThinkingBlockHandle => {
        if (thinkingBlock) return thinkingBlock
        stepIndex += 1
        const block = createPsionicThinkingBlock(renderer, thinkingSyntaxStyle, theme, {
          idPrefix: `psionic-thinking-${turnId}-${stepIndex}`,
          content: "",
          streaming: true,
          initialOpen: true
        })
        thinkingBlocks.push(block)
        thinkingBlock = block
        turnContent.add(block.box)
        return block
      }

      // AssistantTextMessage.tsx: `⏺` in bright primary text at col 1 + markdown prose at col 3.
      const ensureReplyBlock = (): MarkdownRenderable => {
        if (liveMarkdown) return liveMarkdown
        stepIndex += 1
        replyBox = new BoxRenderable(renderer, {
          id: `psionic-reply-${turnId}-${stepIndex}`,
          width: "100%",
          flexDirection: "row",
          alignItems: "flex-start",
          paddingLeft: 1,
          paddingRight: 1
        })
        const bullet = new TextRenderable(renderer, {
          content: PSIONIC_GLYPHS.bullet,
          fg: theme.text.primary,
          width: 2,
          flexShrink: 0,
          height: 1
        })
        const bodyCol = new BoxRenderable(renderer, {
          flexGrow: 1,
          flexDirection: "column"
        })
        liveMarkdown = createPsionicMarkdownRenderable(renderer, syntaxStyle, theme, {
          id: `psionic-reply-md-${turnId}-${stepIndex}`,
          content: "",
          streaming: true
        })
        bodyCol.add(liveMarkdown)
        replyBox.add(bullet)
        replyBox.add(bodyCol)
        turnContent.add(replyBox)
        return liveMarkdown
      }

      // AssistantToolUseMessage.tsx + MessageResponse.tsx:
      // Row 1: `⏺ ` (accent/success/error) + bold tool name + secondary `(args)`
      // Row 2: `  ⎿  ` (subtle) + secondary result preview · timing
      const appendToolTree = (
        id: string,
        name: string,
        summary: string,
        dotColor: string,
        resultLabel: string,
        resultColor: string
      ): ToolTreeRow => {
        const toolBox = new BoxRenderable(renderer, {
          id: `psionic-tool-${turnId}-${toolRowMap.size + 1}`,
          width: "100%",
          flexDirection: "column",
          paddingLeft: 1,
          paddingRight: 1
        })
        const headerRow = new BoxRenderable(renderer, {
          width: "100%",
          flexDirection: "row",
          alignItems: "flex-start"
        })
        const dot = new TextRenderable(renderer, {
          content: PSIONIC_GLYPHS.bullet,
          fg: dotColor,
          width: 2,
          flexShrink: 0,
          height: 1
        })
        const argsPart = summary.length > 0 ? `(${summary})` : "()"
        const callText = new TextRenderable(renderer, {
          content: t`${bold(fg(theme.text.primary)(name))}${fg(theme.text.secondary)(argsPart)}`,
          flexGrow: 1,
          wrapMode: "word"
        })
        headerRow.add(dot)
        headerRow.add(callText)

        const resultRow = new BoxRenderable(renderer, {
          width: "100%",
          flexDirection: "row",
          alignItems: "flex-start"
        })
        const connector = new TextRenderable(renderer, {
          content: PSIONIC_GLYPHS.resultConnector,
          fg: theme.text.subtle,
          width: 5,
          flexShrink: 0,
          height: 1
        })
        const result = new TextRenderable(renderer, {
          content: resultLabel,
          fg: resultColor,
          flexGrow: 1,
          wrapMode: "word"
        })
        resultRow.add(connector)
        resultRow.add(result)

        toolBox.add(headerRow)
        toolBox.add(resultRow)
        turnContent.add(toolBox)

        const entry: ToolTreeRow = { box: toolBox, dot, result }
        toolRowMap.set(id, entry)
        return entry
      }

      let accumulated = ""
      let accumulatedReasoning = ""
      const throughputTracker = new LiveThroughputTracker()
      let reasoningStartedAt: number | undefined
      let reasoningFinalized = false
      let enteredResponse = false
      let lastMetricsAt = 0
      let reasoningDirty = false
      let replyDirty = false
      const draftToolCalls = new Map<number, string>()

      const updateLiveMetrics = (now: number): void => {
        if (now - lastMetricsAt < 120) return
        const liveText = throughputTracker.formatLive()
        if (!liveText) return
        lastMetricsAt = now
        metricsText.content = liveText
      }

      const paintStreamBuffers = (): void => {
        if (closing) return
        const now = Date.now()
        let didUpdate = false
        if (reasoningDirty && showThinking && thinkingBlock) {
          thinkingBlock.setContent(accumulatedReasoning)
          reasoningDirty = false
          didUpdate = true
        }
        if (replyDirty && liveMarkdown) {
          liveMarkdown.content = accumulated
          replyDirty = false
          didUpdate = true
        }
        if (didUpdate) {
          updateLiveMetrics(now)
          renderer.requestRender()
        }
      }

      const streamFlushScheduler = new AdaptiveFlushScheduler({
        onFlush: paintStreamBuffers,
        baseIntervalMs: 32,
        burstIntervalMs: 80,
        heavyBurstIntervalMs: 120,
        blurredIntervalMs: 120
      })
      streamFlushScheduler.setTerminalFocused(terminalFocused)
      activeFlushScheduler = streamFlushScheduler

      const clearStreamFlushTimer = (): void => {
        streamFlushScheduler.cancel()
      }

      const flushStreamBuffers = (): void => {
        streamFlushScheduler.flushNow()
        paintStreamBuffers()
      }

      const scheduleStreamFlush = (deltaChars: number, immediate: boolean = false): void => {
        streamFlushScheduler.notifyChunk(deltaChars, immediate)
      }

      const finalizeThinkingHeader = (): void => {
        if (!thinkingBlock || reasoningFinalized) return
        reasoningFinalized = true
        const elapsedMs = reasoningStartedAt ? Date.now() - reasoningStartedAt : 0
        thinkingBlock.finalize(elapsedMs, accumulatedReasoning)
      }

      const resetRoundBlocksForNextStep = (): void => {
        flushStreamBuffers()
        finalizeThinkingHeader()
        if (liveMarkdown) {
          if (accumulated.length > 0) {
            liveMarkdown.content = accumulated
          }
          liveMarkdown.streaming = false
        }
        draftToolCalls.clear()
        thinkingBlock = undefined
        replyBox = undefined
        liveMarkdown = undefined
        accumulated = ""
        accumulatedReasoning = ""
        reasoningDirty = false
        replyDirty = false
        reasoningStartedAt = undefined
        reasoningFinalized = false
        enteredResponse = false
        throughputTracker.pauseForTools()
        lastMetricsAt = 0
        metricsText.content = ""
      }

      const requestToolApproval = (
        request: ToolApprovalRequest
      ): Promise<ToolApprovalDecision> => {
        approvalQueue.setComposerText(input.plainText)
        const promise = approvalQueue.enqueue(request)
        const current = approvalQueue.getCurrent()
        if (current) {
          stopSpinner(
            `Awaiting approval (${approvalQueue.size} pending) · ${current.request.toolName}`,
            theme.feedback.warning
          )
        }
        return promise
      }

      try {
        await Effect.runPromise(
          session
            .streamTurn(promptToSend, {
              signal,
              onApprovalRequest: requestToolApproval,
              images:
                promptToSend === action.prompt && options?.images && options.images.length > 0
                  ? options.images
                  : undefined
            })
            .pipe(
              Stream.runForEach((event) =>
                Effect.sync(() => {
                  ChatTurnEvent.match(event, {
                    ReasoningDelta: ({ text }) => {
                      const now = Date.now()
                      const firstChunk = reasoningStartedAt === undefined
                      if (firstChunk) {
                        reasoningStartedAt = now
                        updateSpinnerVerb("Thinking…")
                      }
                      if (showThinking) {
                        ensureThinkingBlock()
                      }
                      accumulatedReasoning += text
                      throughputTracker.recordChunk(text.length, now)
                      reasoningDirty = true
                      scheduleStreamFlush(text.length, firstChunk)
                    },
                    Delta: ({ text }) => {
                      const now = Date.now()
                      const firstReplyChunk = !enteredResponse
                      if (firstReplyChunk) {
                        enteredResponse = true
                        flushStreamBuffers()
                        finalizeThinkingHeader()
                        updateSpinnerVerb("Streaming…")
                      }
                      ensureReplyBlock()
                      accumulated += text
                      throughputTracker.recordChunk(text.length, now)
                      replyDirty = true
                      scheduleStreamFlush(text.length, firstReplyChunk)
                    },
                    ToolCallDraft: ({ index, name, deltaChars }) => {
                      const now = Date.now()
                      // Flush any remaining prose tokens immediately so the last words
                      // never sit invisible while multi-tool JSON arguments stream in.
                      flushStreamBuffers()
                      finalizeThinkingHeader()
                      if (liveMarkdown && liveMarkdown.streaming) {
                        liveMarkdown.streaming = false
                      }
                      const isNewCall = !draftToolCalls.has(index)
                      draftToolCalls.set(index, name)
                      throughputTracker.recordChunk(deltaChars, now)
                      if (isNewCall) {
                        const count = draftToolCalls.size
                        const allSameName =
                          count > 1 && new Set(draftToolCalls.values()).size === 1
                        const verb =
                          count === 1
                            ? name === "agent"
                              ? "Preparing subagent delegation…"
                              : `Preparing ${name}…`
                            : allSameName && name === "agent"
                              ? `Preparing ${count} subagent delegations…`
                              : `Preparing ${count} tool calls…`
                        updateSpinnerVerb(verb)
                      }
                      updateLiveMetrics(now)
                      renderer.requestRender()
                    },
                    ToolCallReady: () => {},
                    ToolCallStart: ({ id, name, summary, rawArgs }) => {
                      resetRoundBlocksForNextStep()
                      if (rawArgs !== undefined) {
                        toolRawArgsMap.set(id, rawArgs)
                      }
                      appendToolTree(
                        id,
                        name,
                        summary,
                        theme.text.accent,
                        "Running…",
                        theme.text.muted
                      )
                      updateSpinnerVerb(
                        name === "agent" ? "Delegating to subagent…" : `Running ${name}…`
                      )
                      renderer.requestRender()
                    },
                    ToolCallProgress: ({ id, name, detail }) => {
                      const existing = toolRowMap.get(id)
                      if (existing) {
                        existing.result.content = detail
                        existing.result.fg = theme.text.muted
                      }
                      if (name === "agent") {
                        updateSpinnerVerb(`Subagent · ${detail}`)
                      }
                      renderer.requestRender()
                    },
                    SystemOneNotice: ({ summary }) => {
                      if (summary.trim().length > 0) {
                        appendTurnNotice(summary, theme.text.muted)
                        renderer.requestRender()
                      }
                    },
                    ToolCallResult: ({ id, name, summary, preview, ok, durationMs }) => {
                      const dotColor = ok ? theme.feedback.success : theme.feedback.error
                      const resultColor = ok ? theme.text.secondary : theme.feedback.error
                      const timing =
                        durationMs >= 1000 ? formatElapsedSeconds(durationMs) : `${durationMs}ms`
                      const resultLabel = `${preview} · ${timing}`
                      const existing = toolRowMap.get(id)
                      completedToolSnapshots.push({ name, summary, preview, ok, durationMs })
                      const targetRow = existing
                        ? existing
                        : appendToolTree(id, name, summary, dotColor, resultLabel, resultColor)
                      if (existing) {
                        existing.dot.fg = dotColor
                        existing.result.content = resultLabel
                        existing.result.fg = resultColor
                      }
                      if (ok && (name === "edit" || name === "write")) {
                        const rawArgs = toolRawArgsMap.get(id)
                        if (rawArgs) {
                          const diffLines = buildInlineDiffFromToolArgs(name, rawArgs)
                          if (diffLines.length > 0) {
                            targetRow.box.add(
                              createDiffBlockRenderable(renderer, theme, diffLines, {
                                indentLeft: 5
                              })
                            )
                          }
                        }
                      }
                      updateSpinnerVerb("Working…")
                      renderer.requestRender()
                    },
                    Done: ({ text, reasoning, metrics }) => {
                      clearStreamFlushTimer()
                      draftToolCalls.clear()
                      if (
                        showThinking &&
                        reasoning.length > 0 &&
                        (accumulatedReasoning.length > 0 ||
                          (!thinkingBlock && toolRowMap.size === 0))
                      ) {
                        accumulatedReasoning = reasoning
                        finalizedReasoningSnapshot = reasoning.trim()
                        const block = ensureThinkingBlock()
                        block.setContent(accumulatedReasoning.trim())
                        finalizeThinkingHeader()
                      }
                      accumulated = text
                      turnFinalText = text
                      const md = ensureReplyBlock()
                      md.content = accumulated.length > 0 ? accumulated : "(empty response)"
                      md.streaming = false
                      if (metrics) {
                        finalizedMetricsSnapshot = metrics
                        metricsText.content = formatTurnMetrics(metrics)
                      }
                      transcriptWindow.updateItem(turnItemId, {
                        pinned: false,
                        estimatedLines: Math.max(
                          3,
                          completedToolSnapshots.length * 2 + turnFinalText.split("\n").length
                        )
                      })
                      stopSpinner()
                      updateChrome()
                    }
                  })
                })
              )
            )
        )
      } catch (error) {
        clearStreamFlushTimer()
        draftToolCalls.clear()
        if (signal.aborted) {
          wasInterrupted = true
          if (thinkingBlock && accumulatedReasoning.length > 0) {
            finalizedReasoningSnapshot = accumulatedReasoning.trim()
            thinkingBlock.setContent(accumulatedReasoning.trim())
            finalizeThinkingHeader()
          }
          const md = ensureReplyBlock()
          turnFinalText = accumulated.length > 0 ? `${accumulated}\n\n_[cancelled]_` : "_[cancelled]_"
          md.content = turnFinalText
          md.streaming = false
          transcriptWindow.updateItem(turnItemId, { pinned: false })
          stopSpinner("Interrupted.", theme.feedback.warning)
          updateChrome()
        } else {
          hadError = true
          if (
            accumulated.length === 0 &&
            accumulatedReasoning.length === 0 &&
            toolRowMap.size === 0
          ) {
            transcriptWindow.removeById(turnItemId)
          } else {
            if (replyBox && accumulated.length === 0) {
              turnContent.remove(replyBox)
            }
            turnFinalText = accumulated
            transcriptWindow.updateItem(turnItemId, { pinned: false })
          }
          const message = error instanceof Error ? error.message : String(error)
          appendNotice(`Error: ${message}`, theme.feedback.error)
          stopSpinner("Turn failed.", theme.feedback.error)
          updateChrome()
        }
      } finally {
        streamFlushScheduler.dispose()
        if (activeFlushScheduler === streamFlushScheduler) {
          activeFlushScheduler = undefined
        }
        activeAbort = undefined
        if (spinnerTimer) {
          stopSpinner()
        }
      }

      if (closing) break
      if (hadError) {
        if (session.getGoalStore().getGoal()?.status === "active") {
          session.getGoalStore().setStatus("blocked")
          updateChrome()
        }
        break
      }

      const statsAfter = session.getStats()
      const tokensDelta =
        statsAfter.totalInputTokens +
        statsAfter.totalOutputTokens -
        (statsBefore.totalInputTokens + statsBefore.totalOutputTokens)
      const elapsedSeconds = Math.max(0, Math.round((Date.now() - turnStartedAt) / 1000))

      if (wasInterrupted) {
        anyTurnInterrupted = true
      }
      const continuation = session.evaluatePostTurnContinuation({
        tokensDelta,
        elapsedSeconds,
        emptyResponse: turnFinalText.trim().length === 0,
        wasInterrupted
      })
      updateChrome()

      if (continuation.kind === "goal-continuation") {
        appendNotice(
          `Goal continuation #${continuation.goal.continuationTurns} · ${continuation.goal.tokensUsed.toLocaleString("en-US")} tok (esc to pause)`,
          theme.text.muted
        )
        nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "goal-budget-wrapup") {
        appendNotice("Goal reached token budget — wrapping up…", theme.feedback.warning)
        nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "rsi-continuation") {
        appendNotice(
          `RSI Shift #${continuation.loop.shiftCount + 1} (${continuation.loop.loopId} · ${continuation.loop.tokensUsed.toLocaleString("en-US")} tok · esc to pause)`,
          theme.text.muted
        )
        nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "rsi-budget-wrapup") {
        appendNotice("RSI loop reached token budget — wrapping up scorecard…", theme.feedback.warning)
        nextLoopPrompt = continuation.prompt
      } else if (continuation.kind === "persistent-followup") {
        appendNotice("Persistent mode follow-up — closing remaining open todos…", theme.text.muted)
        nextLoopPrompt = continuation.prompt
      } else if (
        (session.getGoalStore().getGoal() || session.getRsiStore().getLoop()) &&
        continuation.reason !== "Turn finished."
      ) {
        appendNotice(continuation.reason, theme.feedback.info)
      }
    }

    return { wasInterrupted: anyTurnInterrupted }
  }

  const setComposerText = (nextText: string, cursorOffset?: number): void => {
    suppressUndoRecord = true
    input.setText(nextText)
    if (cursorOffset !== undefined) {
      input.cursorOffset = Math.max(0, Math.min(nextText.length, cursorOffset))
    } else {
      input.gotoBufferEnd()
    }
    suppressUndoRecord = false
    if (editorMode === "vim") {
      vimState = syncVimBuffer(vimState, input.plainText, input.cursorOffset)
    }
  }

  input.onPaste = (event: PasteEvent) => {
    const decoded = new TextDecoder().decode(event.bytes)
    if (decoded.length === 0) return
    const registered = pasteRegistry.registerPaste(decoded)
    if (registered.collapsed) {
      event.preventDefault()
      undoStack.record(input.plainText, input.cursorOffset)
      input.insertText(registered.textToInsert)
      stopSpinner(
        `Collapsed paste into ${registered.textToInsert} (expands on submit)`,
        theme.text.muted
      )
      renderer.requestRender()
    }
  }

  input.onContentChange = () => {
    if (!suppressUndoRecord) {
      undoStack.record(input.plainText, input.cursorOffset)
    }
    if (editorMode === "vim") {
      vimState = syncVimBuffer(vimState, input.plainText, input.cursorOffset)
    }
    approvalQueue.setComposerText(input.plainText)
    if (pendingHistoryText !== undefined && input.plainText === pendingHistoryText) {
      pendingHistoryText = undefined
      closeAutocomplete()
      renderer.requestRender()
      return
    }
    approvalQueue.recordComposerKeystroke()
    pendingHistoryText = undefined
    promptHistory.resetCursor()
    refreshAutocomplete()
    renderer.requestRender()
  }

  const submitCurrentComposer = (): void => {
    if (resumePickerState || activePickerState || transcriptSearch.isActive()) return
    if (panelSelectedIndex !== undefined) return
    if (approvalQueue.hasPending()) return
    if (autocompleteItems.length > 0) {
      const selected = autocompleteItems[autocompleteIndex]
      if (selected) {
        const nextText = applyAutocompleteItem(input.plainText, selected)
        const alreadyExact = nextText.trim() === input.plainText.trim()
        closeAutocomplete()
        if (selected.submitImmediately || alreadyExact) {
          const toRun = alreadyExact ? input.plainText : nextText
          promptHistory.push(toRun)
          input.clear()
          undoStack.clear()
          approvalQueue.setComposerText("")
          renderer.requestRender()
          void runPrompt(toRun)
        } else {
          setComposerText(nextText)
          approvalQueue.setComposerText(nextText)
          renderer.requestRender()
        }
        return
      }
    }
    const rawValue = input.plainText
    if (rawValue.trim().length === 0) return
    closeAutocomplete()
    const expandedPrompt = pasteRegistry.expandText(rawValue)
    const attachedImages = imageRegistry.extractReferencedAttachments(rawValue)
    promptHistory.push(expandedPrompt)
    pasteRegistry.clear()
    imageRegistry.clear()
    undoStack.clear()
    input.clear()
    if (editorMode === "vim") {
      vimState = createVimState({ mode: "insert" })
      updateChrome()
    }
    approvalQueue.setComposerText("")
    renderer.requestRender()
    void runPrompt(expandedPrompt, {
      displayUserText: rawValue,
      images: attachedImages.length > 0 ? attachedImages : undefined
    })
  }

  input.onSubmit = () => {
    submitCurrentComposer()
  }

  // --- Declarative @opentui/keymap command handlers across all 5 contexts ---
  const dispatchResumePickerKey = (keyInput: {
    readonly name?: string | undefined
    readonly sequence?: string | undefined
    readonly ctrl?: boolean | undefined
    readonly meta?: boolean | undefined
    readonly shift?: boolean | undefined
  }): void => {
    if (!resumePickerState) return
    const size = getResumeViewportSize()
    const visibleCount = computeResumeVisibleCount(size.height)
    const reduced = reduceResumePickerKey(resumePickerState, keyInput, visibleCount)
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
      const reloaded = listSavedSessions({
        cwd: nextShowAll ? undefined : process.cwd(),
        limit: 100
      })
      resumePickerState = createResumePickerState({
        sessions: reloaded,
        currentSessionId: session?.getTranscriptSessionId(),
        showAllProjects: nextShowAll,
        searchQuery: resumePickerState.searchQuery
      })
      refreshResumePicker()
      return
    }
    if (reduced.action.type === "open-preview") {
      const previewLoaded = loadSavedSession(reduced.action.session.sessionId, {
        cwd: resumePickerState.showAllProjects ? undefined : process.cwd()
      })
      resumePickerState = {
        ...resumePickerState,
        mode: "preview",
        previewSession: previewLoaded
      }
      refreshResumePicker()
      return
    }
    refreshResumePicker()
  }

  const dispatchActivePickerKey = (keyInput: {
    readonly name?: string | undefined
    readonly sequence?: string | undefined
    readonly ctrl?: boolean | undefined
    readonly meta?: boolean | undefined
    readonly shift?: boolean | undefined
  }): void => {
    if (!activePickerState) return
    const size = getResumeViewportSize()
    const visibleCount = computePickerVisibleCount(size.height, activePickerState.showPreview)
    const reduced = reduceInteractivePickerKey(activePickerState, keyInput, visibleCount)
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
      const payload = reduced.action.item.payload as ThemePickerPayload
      applyThemeTokensLive(payload.name)
    }
    if (reduced.action.type === "custom" && activePickerState.kind === "mcp") {
      const { verb, item } = reduced.action
      if (verb === "refresh") {
        mcpManager.refreshDiscovery()
        activePickerState = createMcpPickerState(mcpManager.listServers())
        refreshInteractiveOverlay()
        stopSpinner("Refreshed MCP server discovery.", theme.text.muted)
        return
      }
      if (item) {
        const payload = item.payload as McpPickerPayload
        closeInteractiveOverlay()
        void runPrompt(`/mcp ${verb} ${payload.serverName}`)
        return
      }
    }
    refreshInteractiveOverlay()
  }

  const routePickerActionKey = (keyName: string): boolean => {
    if (resumePickerState) {
      dispatchResumePickerKey({ name: keyName })
      return true
    }
    if (activePickerState) {
      dispatchActivePickerKey({ name: keyName })
      return true
    }
    return false
  }

  keymapDispatcher.setFallbackHandler((command) => {
    const activeScroll = viewingSubagentId !== undefined ? subagentScrollBox : scrollBox

    // Approval layer is handled directly by ApprovalQueueController (with typing guard)
    if (
      command === "approval.allow" ||
      command === "approval.allowSession" ||
      command === "approval.deny"
    ) {
      return false
    }

    // Picker layer
    if (command === "picker.prev") return routePickerActionKey("up")
    if (command === "picker.next") return routePickerActionKey("down")
    if (command === "picker.pageUp") return routePickerActionKey("pageup")
    if (command === "picker.pageDown") return routePickerActionKey("pagedown")
    if (command === "picker.first") return routePickerActionKey("home")
    if (command === "picker.last") return routePickerActionKey("end")
    if (command === "picker.confirm") return routePickerActionKey("return")
    if (command === "picker.cancel") return routePickerActionKey("escape")

    // Subagent panel layer
    const visibleSubagents = getVisibleSubagents()
    if (command === "subagent.next" && panelSelectedIndex !== undefined) {
      if (panelSelectedIndex < visibleSubagents.length) {
        panelSelectedIndex += 1
        refreshAgentPanel()
      }
      return true
    }
    if (command === "subagent.prev" && panelSelectedIndex !== undefined) {
      if (panelSelectedIndex > 0) {
        panelSelectedIndex -= 1
        refreshAgentPanel()
      } else {
        panelSelectedIndex = undefined
        refreshAgentPanel()
        input.focus()
      }
      return true
    }
    if (command === "subagent.view" && panelSelectedIndex !== undefined) {
      if (panelSelectedIndex === 0) {
        setViewedSubagent(undefined, { keepPanelSelection: true })
      } else {
        const target = visibleSubagents[panelSelectedIndex - 1]
        if (target) setViewedSubagent(target.id, { keepPanelSelection: true })
      }
      return true
    }
    if (command === "subagent.exitPanel" && panelSelectedIndex !== undefined) {
      panelSelectedIndex = undefined
      refreshAgentPanel()
      input.focus()
      return true
    }
    if (command === "subagent.stopOrDismiss" && panelSelectedIndex !== undefined && panelSelectedIndex >= 1) {
      const target = visibleSubagents[panelSelectedIndex - 1]
      if (target && target.id !== viewingSubagentId) {
        const outcome = session?.getSubagentRegistry().stopOrDismiss(target.id)
        if (outcome === "dismissed") {
          const remaining = getVisibleSubagents().length
          panelSelectedIndex =
            remaining === 0 ? undefined : Math.min(panelSelectedIndex, remaining)
          if (panelSelectedIndex === undefined) input.focus()
        }
        refreshAgentPanel()
        return true
      }
      return false
    }

    // Composer layer
    if (command === "composer.openExternalEditor") {
      if (turnGuard.isActive()) return false
      const res = openInExternalEditor(input.plainText)
      if (res.ok) {
        undoStack.record(input.plainText, input.cursorOffset)
        setComposerText(res.text)
        stopSpinner(
          res.changed ? `Updated draft from ${res.editor}` : `Closed ${res.editor} (no changes)`,
          theme.text.muted
        )
      } else {
        stopSpinner(res.error ?? `Failed to open ${res.editor}`, theme.feedback.error)
      }
      renderer.requestRender()
      return true
    }
    if (command === "composer.stashToggle") {
      if (turnGuard.isActive()) return false
      const toggled = promptStash.toggle(input.plainText)
      if (toggled.action === "empty") {
        stopSpinner("Nothing to stash or restore (Ctrl+S).", theme.text.muted)
        return true
      }
      undoStack.record(input.plainText, input.cursorOffset)
      setComposerText(toggled.text)
      stopSpinner(
        toggled.action === "stashed"
          ? "Stashed composer draft (Ctrl+S to restore)."
          : toggled.action === "restored"
            ? "Restored stashed draft."
            : "Swapped composer draft with stash.",
        theme.feedback.info
      )
      renderer.requestRender()
      return true
    }
    if (command === "composer.reverseHistorySearch") {
      if (turnGuard.isActive()) return false
      if (reverseSearch.isActive()) {
        reverseSearch.nextMatch()
      } else {
        reverseSearch.start(promptHistory.getAll(), input.plainText)
      }
      stopSpinner(reverseSearch.formatPromptBar(), theme.text.accent)
      renderer.requestRender()
      return true
    }
    if (command === "composer.undo") {
      if (turnGuard.isActive()) return false
      const prev = undoStack.undo(input.plainText, input.cursorOffset)
      if (!prev) return false
      setComposerText(prev.text, prev.cursor)
      renderer.requestRender()
      return true
    }
    if (command === "composer.redo") {
      if (turnGuard.isActive()) return false
      const next = undoStack.redo(input.plainText, input.cursorOffset)
      if (!next) return false
      setComposerText(next.text, next.cursor)
      renderer.requestRender()
      return true
    }
    if (command === "composer.pasteImage") {
      if (turnGuard.isActive()) return false
      void imageRegistry.pasteFromClipboard().then((res) => {
        if (res.ok) {
          undoStack.record(input.plainText, input.cursorOffset)
          const prefix = input.plainText.length > 0 && !input.plainText.endsWith(" ") ? " " : ""
          input.insertText(`${prefix}${res.attachment.token} `)
          stopSpinner(
            `Attached ${res.attachment.token} (${Math.max(1, Math.round(res.attachment.byteLength / 1024))} KB PNG)`,
            theme.feedback.success
          )
        } else {
          stopSpinner(res.reason, theme.text.muted)
        }
        renderer.requestRender()
      })
      return true
    }

    // Global layer
    if (command === "global.cyclePermissionMode") {
      if (!session) return false
      const next = nextPermissionMode(session.getPermissionMode())
      session.setPermissionMode(next)
      if (turnGuard.isActive()) {
        appendNotice(`Permission mode: ${formatPermissionModeLabel(next)}`, theme.feedback.info)
      } else {
        stopSpinner(`Permission mode: ${formatPermissionModeLabel(next)}`, theme.feedback.info)
      }
      updateChrome()
      return true
    }
    if (command === "global.toggleThinking") {
      showThinking = !showThinking
      for (const block of thinkingBlocks) {
        block.setOpen(showThinking, true)
      }
      stopSpinner(
        showThinking
          ? "Thinking traces expanded (Ctrl+O to collapse)"
          : "Thinking traces collapsed (Ctrl+O to expand)",
        theme.text.muted
      )
      return true
    }
    if (command === "global.backgroundTask") {
      if (!session || !turnGuard.isActive()) return false
      void session.promoteForegroundTask().then((promoted) => {
        if (promoted) {
          stopSpinner(
            `Backgrounded ${promoted.kind} (${promoted.taskId}) — run /tasks to inspect or task_stop to stop.`,
            theme.feedback.info
          )
        } else {
          stopSpinner("No foreground bash or subagent task to background.", theme.text.muted)
        }
        updateChrome()
      })
      return true
    }
    if (command === "global.clear") {
      if (turnGuard.isActive()) return false
      closeAutocomplete()
      void runPrompt("/clear")
      return true
    }
    if (command === "global.scrollUp") {
      activeScroll.scrollBy(-PAGE_SCROLL_LINES)
      if (activeScroll === scrollBox) {
        checkTranscriptScrollVirtualization()
      }
      renderer.requestRender()
      return true
    }
    if (command === "global.scrollDown") {
      activeScroll.scrollBy(PAGE_SCROLL_LINES)
      if (activeScroll === scrollBox) {
        checkTranscriptScrollVirtualization()
      }
      renderer.requestRender()
      return true
    }
    if (command === "global.transcriptSearch") {
      openTranscriptSearch("")
      return true
    }
    if (command === "global.openModelPicker") {
      if (turnGuard.isActive()) return false
      openModelPicker()
      return true
    }
    if (command === "global.openThemePicker") {
      if (turnGuard.isActive()) return false
      openThemePicker()
      return true
    }
    if (command === "global.openConfigPicker") {
      if (turnGuard.isActive()) return false
      openConfigPicker()
      return true
    }
    if (command === "global.openMcpPicker") {
      if (turnGuard.isActive()) return false
      openMcpPicker()
      return true
    }
    if (command === "global.cancelOrBack") {
      if (autocompleteItems.length > 0 && panelSelectedIndex === undefined) {
        closeAutocomplete()
        return true
      }
      if (turnGuard.isActive() && activeAbort) {
        approvalQueue.denyAllPending("Interrupted by user")
        activeAbort.abort()
        return true
      }
      if (viewingSubagentId !== undefined) {
        setViewedSubagent(undefined)
        return true
      }
      return false
    }
    if (command === "global.interruptOrExit") {
      if (turnGuard.isActive() && activeAbort) {
        approvalQueue.denyAllPending("Interrupted by user")
        activeAbort.abort()
        stopSpinner("Interrupted. Press Ctrl+C again to exit.", theme.feedback.warning)
        lastCtrlCAt = Date.now()
        return true
      }
      if (input.plainText.length > 0) {
        input.clear()
        approvalQueue.setComposerText("")
        stopSpinner("Cleared input. Press Ctrl+C again to exit.", theme.feedback.warning)
        lastCtrlCAt = Date.now()
        return true
      }
      const now = Date.now()
      if (now - lastCtrlCAt <= CTRL_C_EXIT_WINDOW_MS) {
        void finishAndExit()
        return true
      }
      lastCtrlCAt = now
      stopSpinner("Press Ctrl+C again to exit Psionic Code.", theme.feedback.warning)
      return true
    }

    return false
  })

  keymapDispatcher.startWatching((reloadResult) => {
    if (closing) return
    if (reloadResult.warnings.length > 0) {
      stopSpinner(
        `Reloaded keybindings with ${reloadResult.warnings.length} warning(s): ${reloadResult.warnings[0]?.message ?? ""}`,
        theme.feedback.warning
      )
    } else {
      stopSpinner(`Reloaded keybindings (${reloadResult.bindingCount} bindings).`, theme.text.muted)
    }
  })

  renderer.keyInput.on("keypress", (key: KeyEvent) => {
    // 1. Active `Ctrl+R` reverse history search bar
    if (reverseSearch.isActive()) {
      key.preventDefault()
      if (key.name === "escape" || (key.ctrl && key.name === "c")) {
        const restored = reverseSearch.cancel()
        setComposerText(restored)
        stopSpinner("Reverse search cancelled.", theme.text.muted)
        return
      }
      if (key.ctrl && key.name === "r") {
        reverseSearch.nextMatch()
        stopSpinner(reverseSearch.formatPromptBar(), theme.text.accent)
        return
      }
      if (key.ctrl && key.name === "s") {
        reverseSearch.prevMatch()
        stopSpinner(reverseSearch.formatPromptBar(), theme.text.accent)
        return
      }
      if (key.name === "return" || key.name === "kpenter") {
        const chosen = reverseSearch.accept()
        setComposerText(chosen)
        stopSpinner()
        renderer.requestRender()
        return
      }
      if (key.name === "backspace" || key.name === "delete") {
        reverseSearch.backspace()
        stopSpinner(reverseSearch.formatPromptBar(), theme.text.accent)
        return
      }
      if (!key.ctrl && !key.meta && key.sequence && key.sequence.length === 1 && key.sequence >= " ") {
        reverseSearch.appendChar(key.sequence)
        stopSpinner(reverseSearch.formatPromptBar(), theme.text.accent)
        return
      }
      return
    }

    // 2. Active interactive transcript search overlay (`Ctrl+Shift+F` / `/find`)
    if (transcriptSearch.isActive()) {
      key.preventDefault()
      const res = transcriptSearch.handleKey(keyEventToPickerInput(key))
      if (res.action === "close") {
        closeInteractiveOverlay()
        return
      }
      refreshInteractiveOverlay()
      return
    }

    // 2.5. Queued non-blocking permission approval modal with typing guard
    if (approvalQueue.hasPending()) {
      const handled = approvalQueue.handleKey(key, { composerText: input.plainText })
      if (handled.handled) {
        key.preventDefault()
        return
      }
    }

    // 3. Determine active keymap layer context
    const currentContext = approvalQueue.hasPending()
      ? "approval"
      : resumePickerState || activePickerState
        ? "picker"
        : panelSelectedIndex !== undefined
          ? "subagent"
          : "composer"
    keymapDispatcher.setActiveContext(currentContext)

    // 4. Autocomplete popup takes priority over composer keys when open
    if (
      currentContext === "composer" &&
      autocompleteItems.length > 0 &&
      panelSelectedIndex === undefined
    ) {
      if (key.name === "down") {
        key.preventDefault()
        autocompleteIndex = (autocompleteIndex + 1) % autocompleteItems.length
        renderAutocompletePopup(
          renderer,
          autocompleteBox,
          theme,
          autocompleteItems,
          autocompleteIndex
        )
        renderer.requestRender()
        return
      }
      if (key.name === "up") {
        key.preventDefault()
        autocompleteIndex =
          (autocompleteIndex - 1 + autocompleteItems.length) % autocompleteItems.length
        renderAutocompletePopup(
          renderer,
          autocompleteBox,
          theme,
          autocompleteItems,
          autocompleteIndex
        )
        renderer.requestRender()
        return
      }
      if (key.name === "tab") {
        key.preventDefault()
        const selected = autocompleteItems[autocompleteIndex]
        if (selected) {
          const nextText = applyAutocompleteItem(input.plainText, selected)
          closeAutocomplete()
          setComposerText(nextText)
          renderer.requestRender()
        }
        return
      }
      if (key.name === "escape") {
        key.preventDefault()
        closeAutocomplete()
        return
      }
    }

    // 5. Vim editor mode in composer (when `editorMode === "vim"` and not streaming)
    if (currentContext === "composer" && editorMode === "vim" && !turnGuard.isActive()) {
      const shouldInterceptForVim =
        vimState.mode !== "insert" ||
        key.name === "escape" ||
        (key.ctrl && key.name === "[")
      if (shouldInterceptForVim && !key.ctrl && !key.meta) {
        const synced = syncVimBuffer(vimState, input.plainText, input.cursorOffset)
        const reduced = reduceVimKey(synced, {
          name: key.name,
          sequence: key.sequence,
          ctrl: key.ctrl,
          meta: key.meta,
          shift: key.shift
        })
        if (reduced.consumed) {
          key.preventDefault()
          vimState = reduced.state
          if (reduced.action === "submit") {
            submitCurrentComposer()
            return
          }
          if (input.plainText !== vimState.text || input.cursorOffset !== vimState.cursor) {
            setComposerText(vimState.text, vimState.cursor)
          }
          const visualRange = getVimVisualRange(vimState)
          if (visualRange && visualRange.end > visualRange.start) {
            input.setSelection(visualRange.start, visualRange.end)
          } else {
            input.clearSelection()
          }
          updateChrome()
          renderer.requestRender()
          return
        }
      }
    }

    // 6. Dispatch through @opentui/keymap layered contexts (single keys & multi-key chords)
    const outcome = keymapDispatcher.dispatch(key)
    if (outcome.handled) {
      if (outcome.pending && outcome.pendingSequence.length > 0) {
        stopSpinner(`Chord: ${outcome.pendingSequence.join(" ")} …`, theme.text.accent)
      }
      return
    }

    // 7. Fallback non-shortcut input for active overlays / approval / subagent panel / history
    if (approvalQueue.hasPending()) {
      key.preventDefault()
      return
    }
    if (resumePickerState) {
      key.preventDefault()
      dispatchResumePickerKey(keyEventToResumeInput(key))
      return
    }
    if (activePickerState) {
      key.preventDefault()
      dispatchActivePickerKey(keyEventToPickerInput(key))
      return
    }
    if (panelSelectedIndex !== undefined) {
      // Any regular character exits panel selection back into the composer
      if (
        !key.ctrl &&
        !key.meta &&
        key.sequence &&
        key.sequence.length === 1 &&
        key.sequence >= " "
      ) {
        panelSelectedIndex = undefined
        refreshAgentPanel()
        input.focus()
      }
      return
    }

    const visibleSubagents = getVisibleSubagents()
    if (
      key.name === "up" &&
      !key.shift &&
      !key.ctrl &&
      !key.meta &&
      input.logicalCursor.row === 0
    ) {
      if (input.plainText.trim().length === 0 && promptQueue.size > 0) {
        const popped = promptQueue.popLatestForEdit()
        if (popped) {
          key.preventDefault()
          pendingHistoryText = popped.text
          input.setText(popped.text)
          input.gotoBufferEnd()
          approvalQueue.setComposerText(popped.text)
          closeAutocomplete()
          refreshPromptQueueBar()
          renderer.requestRender()
          return
        }
      }
      const previous = promptHistory.previous(input.plainText)
      if (previous !== undefined) {
        key.preventDefault()
        pendingHistoryText = previous
        setComposerText(previous)
        closeAutocomplete()
        renderer.requestRender()
        return
      }
    } else if (
      key.name === "down" &&
      !key.shift &&
      !key.ctrl &&
      !key.meta &&
      input.logicalCursor.row >= Math.max(0, input.lineCount - 1)
    ) {
      if (promptHistory.isBrowsing()) {
        const nextEntry = promptHistory.next()
        if (nextEntry !== undefined) {
          key.preventDefault()
          pendingHistoryText = nextEntry
          setComposerText(nextEntry)
          closeAutocomplete()
          renderer.requestRender()
          return
        }
      }
      if (visibleSubagents.length > 0) {
        key.preventDefault()
        input.blur()
        panelSelectedIndex = viewingSubagentId === undefined ? 1 : 0
        refreshAgentPanel()
        return
      }
    }
    // Track composer typing activity for the permission approval typing guard
    if (
      !resumePickerState &&
      !activePickerState &&
      panelSelectedIndex === undefined &&
      !key.ctrl &&
      !key.meta &&
      ((key.sequence && key.sequence.length === 1 && key.sequence >= " ") ||
        key.name === "backspace" ||
        key.name === "delete")
    ) {
      approvalQueue.recordComposerKeystroke()
    }
  })

  await exitPromise
}
