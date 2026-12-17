/**
 * Layer 7 — Interactive fullscreen `@opentui/core` chat application for Psionic Code.
 *
 * Mirrors Claude Code's exact fullscreen screen geometry and 5-tier intensity hierarchy
 * on the Psionic Dark (`#000000`) palette:
 * - No persistent top header bar — scrollable transcript opens with a 3-line Condensed
 *   Welcome Header (Psionic `Ψ` emblem + bold title/muted version, model/mode, cwd).
 * - Strict 2-column vertical alignment rail: every glyph (`❯`, `∴`, `⏺`, `✻`) sits on
 *   column 1 and every content block starts on column 3.
 * - Borderless `∴` thinking blocks, 2-row `⏺ tool(args)` + `  ⎿  result` trees, `⏺`
 *   assistant markdown responses with right-aligned `tok/s` footers, full-width subtle
 *   user message bands, animated spinner row, edge-to-edge top/bottom `───` composer
 *   rules, and a split two-column bottom footer.
 */
import { execFile, execFileSync, spawn } from "node:child_process"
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
  ensureLocalPsionicServer,
  localPsionicProviderName,
  probePsionicServerProps
} from "../chat/localPsionic.ts"
import { resolveModelContextWindowTokens } from "../chat/compaction.ts"
import {
  formatPermissionModeLabel,
  nextPermissionMode,
  persistPermissionRuleToSettings,
  type AgentPermissionMode,
  type PermissionRule,
  type PermissionUpdateScope,
  type StructuredToolApprovalDecision,
  type ToolApprovalRequest
} from "../chat/permissions.ts"
import {
  DEFAULT_DECODER_HARNESS_PROFILE,
  DEFAULT_REASONING_EFFORT,
  legacyScreenModeToTuiScreenMode,
  readStoredPreferences,
  resolvePreferenceTuiScreenMode,
  saveStoredPreferences,
  tuiScreenModeToLegacyScreenMode,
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
  type ChatMessage,
  type ChatTurnMetrics,
  type ExecutionMode
} from "../chat/provider.ts"
import type { SlashActionResult } from "../chat/commandRegistry.ts"
import { resolvePlanFilePath } from "../chat/planStore.ts"
import { ChatSession } from "../chat/session.ts"
import { ShutdownCoordinator, drainTtyInputSync, restoreTerminalSync } from "../runtime/shutdown.ts"
import type { TBenchProgressCallbacks } from "@openagentsinc/agent/q/tbench/tbenchTypes.ts"
import { BUILTIN_SUBAGENT_TYPES, runSubagentFollowUp } from "../chat/subagent.ts"
import {
  createSessionTranscript,
  extractPersistedToolDiffMetadata,
  listSavedSessions,
  loadSavedSession,
  openExistingSessionTranscript,
  parseSessionFile,
  type CompactionBoundaryMarker,
  type LoadedSession,
  type PersistedToolDiffMetadata,
  type RestoredSessionTurn,
  type RestoredToolCall,
  type SavedSessionSummary
} from "../chat/transcript.ts"
import { makeToolCallId } from "../contracts/ids.ts"
import type { CustomAgentProfile } from "../agents/customProfiles.ts"
import type { MailboxMessage } from "../agents/mailbox.ts"
import { HOOK_EVENT_NAMES, type HookConfigSource, type HookDefinition } from "../hooks/schema.ts"
import { resolveUserSettingsPath, updateSettingsFileSync } from "../runtime/settingsCascade.ts"
import { McpManager } from "../mcp/client.ts"
import { isWorkspaceTrustFeatureEnabled } from "../features.ts"
import { ensureLoopbackNoProxy } from "../runtime/network.ts"
import { resolveWorkspaceTrustGate, trustWorkspace } from "../runtime/trust.ts"
import type {
  AskUserQuestionRequest,
  AskUserQuestionResponse
} from "../tools/askUserQuestionTool.ts"
import type {
  PlanApprovalDecision,
  PlanApprovalRequest
} from "../tools/planTools.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"
import {
  ApprovalQueueController,
  renderApprovalPanel
} from "./approvalPanel.ts"
import {
  BUILTIN_SLASH_COMMANDS,
  WorkspaceFileIndex,
  applyAutocompleteItem,
  applyAutocompleteTabLcp,
  computeAutocompleteItems,
  computeProgressiveArgHint,
  preserveAutocompleteSelection,
  renderAutocompletePopup,
  type AgentAutocompleteOption,
  type AutocompleteItem,
  type McpResourceAutocompleteOption
} from "./autocomplete.ts"
import {
  buildInlineDiffFromPersistedDiff,
  buildStructuredInlineDiffFromToolArgs,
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
  buildContextWindowMeterStyledText,
  buildFooterLeftStyledText,
  buildPermissionModePillStyledText,
  computeResponsiveFooterLayout,
  detectComposerMode,
  formatCompactTokenCount,
  formatContextWindowMeter,
  formatDisplayPath,
  formatDurationHuman,
  formatEndpointBackend,
  formatFooterLeft,
  formatFooterRight,
  formatHarnessBadge,
  formatModelDisplayName,
  formatTurnMetrics,
  formatUserMessageForDisplay,
  getComposerChromeStyle,
  stripBashEscapePrefix,
  type ComposerMode,
  type ContextWindowMeter,
  type ResponsiveFooterLayout
} from "./layout.ts"
import { createPsionicMarkdownRenderable, prepareMarkdownForDisplay } from "./markdown.ts"
import {
  createModalStackController,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalStackController
} from "./modalPrimitives.ts"
import {
  createPlanApprovalModalDescriptor,
  renderPlanApprovalModal,
  type PlanApprovalModalState
} from "./planApprovalModal.ts"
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
  createQuestionModalDescriptor,
  renderQuestionModal,
  type QuestionModalState
} from "./questionModal.ts"
import {
  computeResumeVisibleCount,
  createResumePickerState,
  keyEventToResumeInput,
  reduceResumePickerKey,
  renderResumePicker,
  type ResumePickerState
} from "./resumePicker.ts"
import {
  DoubleEscDetector,
  createRewindModalDescriptor,
  renderRewindModal,
  type RewindModalResult,
  type RewindModalState
} from "./rewindModal.ts"
import {
  SUBAGENT_FADE_TICK_MS,
  SubagentFadeTracker,
  SubagentViewController,
  renderSubagentChat,
  renderSubagentPanel
} from "./subagentView.ts"
import {
  DEFAULT_SPLIT_FOOTER_HEIGHT,
  DesktopNotifier,
  MODIFY_OTHER_KEYS_ENABLE,
  StderrInterceptor,
  TabProgressController,
  TerminalTitleController,
  copyToClipboardUnified,
  isSshSession,
  preferenceToOpenTuiScreenMode,
  resolveKeyboardProtocolConfig,
  resolveTuiScreenMode,
  sanitizeOsc8Url,
  shouldEnableMouseCapture,
  writeOsc52Clipboard,
  type ResolvedTuiScreenMode,
  type UnifiedClipboardOptions,
  type UnifiedClipboardResult
} from "./terminalProtocol.ts"
import { createPsionicThinkingBlock, type ThinkingBlockHandle } from "./thinkingBlock.ts"
import {
  ComposerKillRing,
  ComposerUndoStack,
  DEFAULT_UNDO_DEBOUNCE_MS,
  ImageAttachmentRegistry,
  PasteRegistry,
  PromptStash,
  ReverseHistorySearch,
  deletePillBackward,
  deletePillForward,
  findPillAtOffset,
  handleComposerPaste,
  openInExternalEditor,
  snapCursorOutsidePill,
  type ComposerImageAttachment,
  type StoredPasteEntry
} from "./composerHelpers.ts"
import {
  TranscriptSearchController,
  computePickerVisibleCount,
  createConfigModalDescriptor,
  createConfigPickerState,
  createInteractivePickerState,
  createMcpPickerState,
  createModelPickerModalDescriptor,
  createModelPickerState,
  createThemePickerState,
  formatFooterUsageMetrics,
  keyEventToPickerInput,
  reduceInteractivePickerKey,
  renderConfigModal,
  renderInteractivePicker,
  renderTranscriptSearchOverlay,
  type ConfigItemPayload,
  type ConfigModalScope,
  type ConfigModalSettingId,
  type ConfigModalSettingValue,
  type ConfigModalTabId,
  type ConfigModalValues,
  type ConfigSettingKey,
  type InteractivePickerItem,
  type InteractivePickerState,
  type McpPickerPayload,
  type ThemePickerPayload
} from "./interactivePickers.ts"
import {
  createPermissionsModalDescriptor,
  renderPermissionsModal
} from "./permissionsModal.ts"
import {
  createTasksModalDescriptor,
  renderTasksModal,
  taskStateToModalEntry
} from "./tasksModal.ts"
import {
  createDiffModalDescriptor,
  parseGitDiffIntoFileEntries,
  renderDiffModal
} from "./diffModal.ts"
import {
  createCopyPickerModalDescriptor,
  extractCopyableEntries,
  renderCopyPickerModal
} from "./copyPicker.ts"
import {
  createContextModalDescriptor,
  renderContextModal,
  type ContextModalState
} from "./contextModal.ts"
import {
  createDoctorModalDescriptor,
  renderDoctorModal,
  type DoctorModalState
} from "./doctorModal.ts"
import {
  createHelpModalDescriptor,
  createShortcutOverlayDescriptor,
  renderHelpModal,
  renderShortcutOverlay,
  type HelpModalState,
  type ShortcutOverlayState
} from "./helpOverlay.ts"
import {
  createBtwModalDescriptor,
  createBtwStreamRunner,
  renderBtwModal,
  type BtwModalState
} from "./btwModal.ts"
import {
  StatusLineController,
  buildStatusLineSnapshot,
  parseStatusLineConfig,
  renderStatusLineSlot
} from "./statusLine.ts"
import {
  createMcpManagerModalDescriptor,
  renderMcpManagerModal,
  type McpManagerModalState
} from "./mcpManagerModal.ts"
import {
  createMcpElicitationHandler,
  renderElicitationModal,
  type ElicitationModalState
} from "./elicitationModal.ts"
import {
  createPluginsModalDescriptor,
  loadedBundleToInstalledItem,
  renderPluginsModal,
  type PluginsModalState
} from "./modals/pluginsModal.ts"
import {
  createHooksModalDescriptor,
  renderHooksModal,
  type HooksModalState
} from "./modals/hooksModal.ts"
import {
  BUILTIN_SUBAGENT_PROFILES,
  createAgentsModalDescriptor,
  renderAgentsModal,
  type AgentsModalState
} from "./modals/agentsModal.ts"
import {
  createSkillsModalDescriptor,
  discoveredSkillToModalItem,
  renderSkillsModal,
  type SkillsModalState
} from "./modals/skillsModal.ts"
import {
  createMemoryModalDescriptor,
  renderMemoryModal,
  type MemoryModalState
} from "./modals/memoryModal.ts"
import {
  createSandboxModalDescriptor,
  renderSandboxModal,
  type SandboxModalState
} from "./modals/sandboxModal.ts"
import {
  createTeamModalDescriptor,
  renderTeamModal,
  type TeamModalState
} from "./modals/teamModal.ts"
import {
  createExportModalDescriptor,
  renderExportModal,
  type ExportModalState
} from "./modals/exportModal.ts"
import {
  createBypassPermissionsDialogDescriptor,
  createInvalidSettingsDialogDescriptor,
  createMCPServerMultiselectDialogDescriptor,
  createWorktreeExitDialogDescriptor,
  renderBypassPermissionsDialog,
  renderInvalidSettingsDialog,
  renderMCPServerMultiselectDialog,
  renderWorktreeExitDialog,
  type BypassPermissionsDialogState,
  type InvalidSettingsDialogState,
  type MCPServerMultiselectState,
  type WorktreeExitDialogState
} from "./modals/safetyGuards.ts"
import {
  buildStartupStatusNotices,
  renderWelcomeCard
} from "./welcomeCard.ts"
import {
  PushToTalkController,
  applyVoiceDraftUpdate,
  parseVoiceSlashArgs,
  stripTrailingWarmupSpaces
} from "../voice/pushToTalk.ts"
import { LocalMetalSttClient, listSupportedVoiceLanguages } from "../voice/streamStt.ts"
import {
  VoiceWaveformHudController,
  resolvePrefersReducedMotion
} from "../voice/waveformHud.ts"
import {
  discoverIdeCompanions,
  type DiscoveredIdeCompanion
} from "../ide/lockfileDiscovery.ts"
import { IdeBridgeClient } from "../ide/ideBridgeClient.ts"
import {
  createIdePickerModalDescriptor,
  renderIdePickerModal,
  type IdePickerModalState
} from "./idePickerModal.ts"
import { GhostSuggestionController } from "./ghostSuggestions.ts"
import {
  createGlobalSearchModal,
  renderGlobalSearchModal,
  type GlobalSearchModalState
} from "./globalSearchModal.ts"
import {
  createHistorySearchModal,
  renderHistorySearchModal,
  type HistorySearchModalState
} from "./historySearchModal.ts"
import {
  StatsModalController,
  mountStatsModal
} from "./statsModal.ts"
import {
  TerminalSetupModalController,
  mountTerminalSetupModal
} from "./terminalSetupModal.ts"
import { resolveMcpManagerConfigOptions } from "../modes/mcpCli.ts"
import { ALLOWED_SESSION_COLORS, type SessionAccentColor } from "../tools/configTool.ts"
import type { PromptHistoryRecord } from "../chat/history.ts"
import {
  KeymapDispatcher,
  getDefaultKeybindingsTemplate,
  resolveKeybindingsFilePath
} from "./keymap.ts"
import {
  AdaptiveFlushScheduler,
  VirtualizedTranscriptWindow,
  formatEarlierItemsIndicator,
  formatLaterItemsIndicator
} from "./transcriptWindow.ts"
import {
  clampThemeToColorDepth,
  createPsionicSyntaxStyle,
  createPsionicThinkingSyntaxStyle,
  detectTerminalColorDepth,
  getThemeSelectionColors,
  resolveThemePreset,
  type PsionicThemeTokens,
  type ThemePreferenceName,
  type ThemePresetName
} from "./theme.ts"
import {
  ToastQueueController,
  createToastRenderable,
  type ToastInput,
  type ToastQueueSnapshot
} from "./toastQueue.ts"
import {
  BashTailBuffer,
  BlinkingIndicatorController,
  CollapsedReadSearchGroup,
  createCollapsedReadSearchGroupRenderable,
  createToolCallRenderable,
  defaultToolRendererRegistry,
  isReadSearchBurstTool,
  partitionToolCallsWithBursts,
  renderToolCall,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRendererRegistry
} from "./toolRenderers.ts"
import {
  createTrustDialogDescriptor,
  renderTrustDialog,
  type TrustDialogResult,
  type TrustDialogState
} from "./trustDialog.ts"
import {
  createVimState,
  formatVimModeBadge,
  getVimCursorStyle,
  getVimVisualRange,
  recordVimInsertKey,
  reduceVimKey,
  resetVimForNewTurn,
  shouldVimInterceptKey,
  syncVimBuffer,
  type VimKeyInput,
  type VimState
} from "./vim.ts"

export {
  buildContextWindowMeterStyledText,
  buildPermissionModePillStyledText,
  formatHarnessBadge,
  formatTurnMetrics
}

export interface LaunchChatTuiOptions {
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly fallbackModel?: string | undefined
  readonly subagentModel?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly appendSystemPrompt?: string | undefined
  readonly decoderHarness?: DecoderHarnessProfile | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentEffort?: ReasoningEffortProfile | "inherit" | undefined
  readonly resume?: string | undefined
  readonly continueSession?: boolean | undefined
  readonly forkSession?: boolean | undefined
  readonly sessionId?: string | undefined
  readonly sessionName?: string | undefined
  readonly noSessionPersistence?: boolean | undefined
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
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly dangerouslySkipPermissions?: boolean | undefined
  readonly allowDangerouslySkipPermissions?: boolean | undefined
  readonly tools?: ReadonlyArray<string> | undefined
  readonly additionalDirectories?: ReadonlyArray<string> | undefined
  readonly agent?: string | undefined
  readonly agents?: Readonly<Record<string, unknown>> | undefined
  readonly pluginDirs?: ReadonlyArray<string> | undefined
  readonly apiTimeoutMs?: number | undefined
  readonly mcpServers?: ReadonlyArray<string> | undefined
  readonly mcpConfigs?: ReadonlyArray<string> | undefined
  readonly strictMcpConfig?: boolean | undefined
  readonly bare?: boolean | undefined
  readonly ide?: boolean | undefined
  readonly preferredIdeCompanion?: DiscoveredIdeCompanion | undefined
  readonly verbose?: boolean | undefined
  readonly prefersReducedMotion?: boolean | undefined
  readonly promptForWorkspaceTrust?:
    | ((request: {
        readonly cwd: string
        readonly canonicalPath: string
      }) => Promise<boolean>)
    | undefined
}

/**
 * Defensive structural type for optional Wave 2B extensions on `ChatSession`
 * so Wave 2C compiles cleanly against HEAD (`f84bb5369c`) and seamlessly binds
 * Wave 2B handlers (`planApprovalHandler`, `askUserQuestionHandler`, structured
 * approvals, and `!bash` context injection) the instant 2B lands.
 */
interface ChatSessionWave2BSeam {
  setPlanApprovalHandler?:
    | ((handler: ((req: PlanApprovalRequest) => Promise<PlanApprovalDecision>) | undefined) => void)
    | undefined
  setAskUserQuestionHandler?:
    | ((
        handler: ((req: AskUserQuestionRequest) => Promise<AskUserQuestionResponse>) | undefined
      ) => void)
    | undefined
  setStructuredApprovalHandler?:
    | ((
        handler:
          | ((req: ToolApprovalRequest) => Promise<StructuredToolApprovalDecision>)
          | undefined
      ) => void)
    | undefined
  appendBashEscapeContext?:
    | ((entry: {
        readonly command: string
        readonly stdout: string
        readonly stderr: string
        readonly exitCode: number
      }) => void)
    | undefined
}

/**
 * Defensive structural type for concurrent RC-09 `ChatSession` methods so `chatApp.ts`
 * compiles cleanly independent of sibling write timing and calls the live methods once present.
 */
interface ChatSessionRc09Seam {
  removePermissionRule?:
    | ((rule: Pick<PermissionRule, "toolName" | "behavior" | "pattern">) => boolean)
    | undefined
  removeDirectory?: ((dirPath: string) => boolean) | undefined
  reloadCustomAgentProfiles?: (() => ReadonlyArray<CustomAgentProfile>) | undefined
}

interface ToolTreeRow {
  readonly box: BoxRenderable
  readonly dot: TextRenderable
  readonly result: TextRenderable
}

const CTRL_C_EXIT_WINDOW_MS = 1800
const PAGE_SCROLL_LINES = 10
const SPINNER_INTERVAL_MS = PSIONIC_LOADER_INTERVAL_MS
const STALLED_STREAM_WARNING_MS = 3_000
const STALLED_STREAM_ERROR_MS = 10_000

const VALID_THEME_PREFERENCES: ReadonlySet<string> = new Set([
  "dark",
  "light",
  "none",
  "auto",
  "dark-daltonized",
  "light-daltonized",
  "dark-ansi",
  "light-ansi"
])

export function isThemePreferenceName(value: string): value is ThemePreferenceName {
  return VALID_THEME_PREFERENCES.has(value)
}

/**
 * `\` + Enter continuation newline helper: when the character immediately before
 * `cursorOffset` is `\`, replaces that trailing backslash with `\n`.
 */
export function applyBackslashEnterContinuation(
  text: string,
  cursorOffset: number
): {
  readonly applied: boolean
  readonly text: string
  readonly cursor: number
} {
  const pos = Math.max(0, Math.min(text.length, cursorOffset))
  if (pos > 0 && text[pos - 1] === "\\") {
    const nextText = `${text.slice(0, pos - 1)}\n${text.slice(pos)}`
    return { applied: true, text: nextText, cursor: pos }
  }
  return { applied: false, text, cursor: pos }
}

/**
 * Direct readline kill-ring dispatcher for composer keys (`Ctrl+K`, `Ctrl+U`,
 * `Ctrl+W`, `Alt+Backspace`, `Alt+D`, `Ctrl+Y`, `Alt+Y`) ensuring every kill
 * populates `ComposerKillRing` for subsequent `Ctrl+Y`/`Alt+Y` yanking.
 */
export function dispatchComposerKillRingKey(
  killRing: ComposerKillRing,
  text: string,
  cursor: number,
  key: {
    readonly name?: string | undefined
    readonly ctrl?: boolean | undefined
    readonly meta?: boolean | undefined
    readonly shift?: boolean | undefined
  }
): {
  readonly handled: boolean
  readonly text: string
  readonly cursor: number
  readonly action?:
    | "killToEol"
    | "killToBol"
    | "killWordBackward"
    | "killWordForward"
    | "yank"
    | "yankPop"
    | undefined
} {
  const name = (key.name ?? "").toLowerCase()
  if (key.ctrl && !key.meta && !key.shift) {
    if (name === "k") {
      const res = killRing.killToEol(text, cursor)
      return { handled: true, text: res.text, cursor: res.cursor, action: "killToEol" }
    }
    if (name === "u") {
      const res = killRing.killToBol(text, cursor)
      return { handled: true, text: res.text, cursor: res.cursor, action: "killToBol" }
    }
    if (name === "w") {
      const res = killRing.killWordBackward(text, cursor)
      return { handled: true, text: res.text, cursor: res.cursor, action: "killWordBackward" }
    }
    if (name === "y") {
      const res = killRing.yank(text, cursor)
      return res
        ? { handled: true, text: res.text, cursor: res.cursor, action: "yank" }
        : { handled: true, text, cursor, action: "yank" }
    }
  }
  if (key.meta && !key.ctrl && !key.shift) {
    if (name === "backspace") {
      const res = killRing.killWordBackward(text, cursor)
      return { handled: true, text: res.text, cursor: res.cursor, action: "killWordBackward" }
    }
    if (name === "d") {
      const res = killRing.killWordForward(text, cursor)
      return { handled: true, text: res.text, cursor: res.cursor, action: "killWordForward" }
    }
    if (name === "y") {
      const res = killRing.yankPop(text, cursor)
      return res
        ? { handled: true, text: res.text, cursor: res.cursor, action: "yankPop" }
        : { handled: true, text, cursor, action: "yankPop" }
    }
  }
  return { handled: false, text, cursor }
}

/**
 * Wrapped-line visual cursor boundary checks so `Up`/`Down` navigate wrapped lines
 * before invoking prompt history or subagent panel selection.
 */
export function isComposerAtFirstVisualRow(inputLike: {
  readonly visualCursor?: { readonly visualRow?: number | undefined; readonly row?: number | undefined } | undefined
  readonly logicalCursor: { readonly row: number }
}): boolean {
  const row =
    inputLike.visualCursor?.visualRow ??
    inputLike.visualCursor?.row ??
    inputLike.logicalCursor.row
  return row <= 0
}

export function isComposerAtLastVisualRow(inputLike: {
  readonly visualCursor?: { readonly visualRow?: number | undefined; readonly row?: number | undefined } | undefined
  readonly logicalCursor: { readonly row: number }
  readonly virtualLineCount?: number | undefined
  readonly lineCount: number
}): boolean {
  const row =
    inputLike.visualCursor?.visualRow ??
    inputLike.visualCursor?.row ??
    inputLike.logicalCursor.row
  const total = Math.max(1, inputLike.virtualLineCount ?? inputLike.lineCount)
  return row >= total - 1
}

export interface SelectionAwareCtrlCOptions {
  readonly hasSelection: boolean
  readonly selectedText: string
  readonly clearSelection: () => void
  readonly copyText?: ((text: string) => UnifiedClipboardResult) | undefined
  readonly onCopied?: ((result: UnifiedClipboardResult, text: string) => void) | undefined
  readonly isTurnActive: boolean
  readonly onAbortTurn: () => void
  readonly composerText: string
  readonly onClearComposer: () => void
  readonly lastCtrlCAt: number
  readonly nowMs?: number | undefined
  readonly exitWindowMs?: number | undefined
  readonly onWarnExit: () => void
  readonly onExit: () => void
}

export type SelectionAwareCtrlCOutcome =
  | { readonly action: "copied-selection"; readonly lastCtrlCAt: number }
  | { readonly action: "aborted-turn"; readonly lastCtrlCAt: number }
  | { readonly action: "cleared-composer"; readonly lastCtrlCAt: number }
  | { readonly action: "warned-exit"; readonly lastCtrlCAt: number }
  | { readonly action: "exited"; readonly lastCtrlCAt: number }

/**
 * Selection-aware `Ctrl+C` state machine:
 * 1. If a terminal selection is active -> copy selection & clear it (NEVER aborts/exits!)
 * 2. Else if a turn is streaming -> abort turn
 * 3. Else if composer has text -> clear composer
 * 4. Else double-press within `exitWindowMs` -> exit cleanly
 */
export function handleSelectionAwareCtrlC(
  options: SelectionAwareCtrlCOptions
): SelectionAwareCtrlCOutcome {
  const now = options.nowMs ?? Date.now()
  if (options.hasSelection && options.selectedText.length > 0) {
    const copyFn = options.copyText ?? ((txt: string) => copyToClipboardUnified(txt))
    const res = copyFn(options.selectedText)
    options.clearSelection()
    options.onCopied?.(res, options.selectedText)
    return { action: "copied-selection", lastCtrlCAt: options.lastCtrlCAt }
  }
  if (options.isTurnActive) {
    options.onAbortTurn()
    return { action: "aborted-turn", lastCtrlCAt: now }
  }
  if (options.composerText.length > 0) {
    options.onClearComposer()
    return { action: "cleared-composer", lastCtrlCAt: now }
  }
  const windowMs = options.exitWindowMs ?? CTRL_C_EXIT_WINDOW_MS
  if (options.lastCtrlCAt > 0 && now - options.lastCtrlCAt <= windowMs) {
    options.onExit()
    return { action: "exited", lastCtrlCAt: now }
  }
  options.onWarnExit()
  return { action: "warned-exit", lastCtrlCAt: now }
}

export interface RetryCountdownSpec {
  readonly attempt: number
  readonly maxAttempts: number
  readonly delayMs: number
  readonly reason?: string | undefined
}

/**
 * Parse retry/rate-limit backoff notices (e.g. `"retrying 1/3 in 1500ms"` or
 * `"Retrying in 4s (2/5)"`) so the spinner can tick a live 1s countdown.
 */
export function parseRetryCountdownNotice(summary: string): RetryCountdownSpec | undefined {
  const m1 = /retry(?:ing)?\s+(\d+)\s*\/\s*(\d+)\s+in\s+(\d+(?:\.\d+)?)\s*(ms|s)/i.exec(summary)
  if (m1) {
    const attempt = Number.parseInt(m1[1]!, 10)
    const maxAttempts = Number.parseInt(m1[2]!, 10)
    const rawDelay = Number.parseFloat(m1[3]!)
    const unit = (m1[4] ?? "ms").toLowerCase()
    const delayMs = Math.max(0, Math.round(unit === "s" ? rawDelay * 1000 : rawDelay))
    if (Number.isFinite(attempt) && Number.isFinite(maxAttempts) && delayMs > 0) {
      return { attempt, maxAttempts, delayMs, reason: summary.trim() }
    }
  }
  const m2 = /retry(?:ing)?\s+in\s+(\d+(?:\.\d+)?)\s*(ms|s)(?:\s*\((\d+)\s*\/\s*(\d+)\))?/i.exec(
    summary
  )
  if (m2) {
    const rawDelay = Number.parseFloat(m2[1]!)
    const unit = (m2[2] ?? "s").toLowerCase()
    const delayMs = Math.max(0, Math.round(unit === "s" ? rawDelay * 1000 : rawDelay))
    const attempt = m2[3] ? Number.parseInt(m2[3], 10) : 1
    const maxAttempts = m2[4] ? Number.parseInt(m2[4], 10) : 3
    if (delayMs > 0) {
      return { attempt, maxAttempts, delayMs, reason: summary.trim() }
    }
  }
  return undefined
}

export interface StalledRetryState {
  readonly retryCountdownLabel?: string | undefined
  readonly stalledSeverity: "none" | "warning" | "error"
  readonly stalledLabel?: string | undefined
}

/**
 * Tracks 3s stalled-stream silence (suppressed while tools are executing) and
 * live 1s retry backoff countdowns for `spinnerRow`.
 */
export class StalledRetryTracker {
  private lastChunkAtMs: number | undefined
  private activeToolsCount = 0
  private retryEndsAtMs: number | undefined
  private retryAttempt = 0
  private retryMaxAttempts = 0

  startTurn(nowMs: number = Date.now()): void {
    this.lastChunkAtMs = nowMs
    this.activeToolsCount = 0
    this.retryEndsAtMs = undefined
  }

  recordStreamActivity(nowMs: number = Date.now()): void {
    this.lastChunkAtMs = nowMs
    this.retryEndsAtMs = undefined
  }

  setActiveToolsCount(count: number, nowMs: number = Date.now()): void {
    this.activeToolsCount = Math.max(0, count)
    if (this.activeToolsCount === 0 && this.lastChunkAtMs !== undefined) {
      this.lastChunkAtMs = nowMs
    }
  }

  scheduleRetry(spec: RetryCountdownSpec, nowMs: number = Date.now()): void {
    this.retryEndsAtMs = nowMs + spec.delayMs
    this.retryAttempt = spec.attempt
    this.retryMaxAttempts = spec.maxAttempts
  }

  reset(): void {
    this.lastChunkAtMs = undefined
    this.activeToolsCount = 0
    this.retryEndsAtMs = undefined
    this.retryAttempt = 0
    this.retryMaxAttempts = 0
  }

  evaluate(nowMs: number = Date.now()): StalledRetryState {
    if (this.retryEndsAtMs !== undefined) {
      const remainingMs = this.retryEndsAtMs - nowMs
      if (remainingMs > 0) {
        const secs = Math.max(1, Math.ceil(remainingMs / 1000))
        return {
          retryCountdownLabel: `Retrying in ${secs}s (${this.retryAttempt}/${this.retryMaxAttempts})…`,
          stalledSeverity: "warning"
        }
      }
      this.retryEndsAtMs = undefined
    }
    if (this.lastChunkAtMs === undefined || this.activeToolsCount > 0) {
      return { stalledSeverity: "none" }
    }
    const silentMs = Math.max(0, nowMs - this.lastChunkAtMs)
    if (silentMs >= STALLED_STREAM_ERROR_MS) {
      return {
        stalledSeverity: "error",
        stalledLabel: `Stalled (${Math.floor(silentMs / 1000)}s)`
      }
    }
    if (silentMs >= STALLED_STREAM_WARNING_MS) {
      return {
        stalledSeverity: "warning",
        stalledLabel: `Waiting (${Math.floor(silentMs / 1000)}s)`
      }
    }
    return { stalledSeverity: "none" }
  }
}

export interface BashEscapeExecutionResult {
  readonly command: string
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
  readonly durationMs: number
  readonly aborted: boolean
  readonly contextBlock: string
}

export function formatBashEscapeContextBlock(input: {
  readonly command: string
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}): string {
  return [
    `<bash-input>${input.command}</bash-input>`,
    `<bash-stdout>${input.stdout}</bash-stdout>`,
    `<bash-stderr>${input.stderr}</bash-stderr>`,
    `<bash-exit-code>${input.exitCode}</bash-exit-code>`
  ].join("\n")
}

/**
 * Execute an immediate `!bash` shell-escape command directly in `cwd` (unsandboxed,
 * streaming stdout/stderr into `BashTailBuffer`, interruptible via `AbortSignal`)
 * without triggering an LLM turn.
 */
export function executeBashEscapeCommand(
  command: string,
  options: {
    readonly cwd?: string | undefined
    readonly signal?: AbortSignal | undefined
    readonly timeoutMs?: number | undefined
    readonly onOutput?: ((stream: "stdout" | "stderr", chunk: string) => void) | undefined
  } = {}
): Promise<BashEscapeExecutionResult> {
  const startedAt = Date.now()
  const cwd = options.cwd ?? process.cwd()
  const timeoutMs = Math.max(1_000, options.timeoutMs ?? 120_000)
  const tailBuffer = new BashTailBuffer()

  return new Promise<BashEscapeExecutionResult>((resolve) => {
    const shell =
      process.platform === "win32"
        ? { cmd: "cmd.exe", args: ["/c", command] }
        : { cmd: "/bin/bash", args: ["-lc", command] }

    const child = spawn(shell.cmd, shell.args, {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"]
    })

    let settled = false
    let aborted = false

    const finish = (exitCode: number): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener("abort", onAbort)
      const stdout = tailBuffer.getFullStdout()
      const stderr = tailBuffer.getFullStderr()
      resolve({
        command,
        stdout,
        stderr,
        exitCode,
        durationMs: Math.max(1, Date.now() - startedAt),
        aborted,
        contextBlock: formatBashEscapeContextBlock({ command, stdout, stderr, exitCode })
      })
    }

    const onAbort = (): void => {
      aborted = true
      try {
        child.kill("SIGTERM")
      } catch {
        // ignore kill errors
      }
      setTimeout(() => {
        if (!settled) {
          try {
            child.kill("SIGKILL")
          } catch {
            // ignore
          }
          finish(130)
        }
      }, 200)
    }

    if (options.signal?.aborted) {
      onAbort()
    } else {
      options.signal?.addEventListener("abort", onAbort, { once: true })
    }

    const timer = setTimeout(() => {
      aborted = true
      tailBuffer.appendStderr(`\nCommand timed out after ${Math.round(timeoutMs / 1000)}s`)
      try {
        child.kill("SIGKILL")
      } catch {
        // ignore
      }
      finish(124)
    }, timeoutMs)

    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      tailBuffer.appendStdout(chunk)
      options.onOutput?.("stdout", chunk)
    })

    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => {
      tailBuffer.appendStderr(chunk)
      options.onOutput?.("stderr", chunk)
    })

    child.on("error", (err) => {
      tailBuffer.appendStderr(err instanceof Error ? err.message : String(err))
      finish(1)
    })

    child.on("close", (code) => {
      finish(code ?? (aborted ? 130 : 0))
    })
  })
}

/**
 * Safely open an OSC 8 clicked link (`http://`, `https://`, `file://`).
 * Never invokes macOS `open` over SSH (`isSshSession`) — copies to clipboard instead.
 */
export function openExternalLinkSafe(
  rawUrl: string,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly platform?: NodeJS.Platform | undefined
    readonly copyOptions?: UnifiedClipboardOptions | undefined
    readonly spawnOpen?: ((cmd: string, args: ReadonlyArray<string>) => void) | undefined
  } = {}
): { readonly ok: boolean; readonly action: "opened" | "copied" | "rejected"; readonly url?: string } {
  const safeUrl = sanitizeOsc8Url(rawUrl)
  if (!safeUrl) {
    return { ok: false, action: "rejected" }
  }
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  if (isSshSession(env)) {
    const res = copyToClipboardUnified(safeUrl, { ...options.copyOptions, env, platform })
    return { ok: res.ok, action: "copied", url: safeUrl }
  }
  const opener =
    platform === "darwin"
      ? { cmd: "open", args: [safeUrl] }
      : platform === "win32"
        ? { cmd: "cmd", args: ["/c", "start", "", safeUrl] }
        : { cmd: "xdg-open", args: [safeUrl] }
  try {
    if (options.spawnOpen) {
      options.spawnOpen(opener.cmd, opener.args)
    } else {
      const child = spawn(opener.cmd, [...opener.args], {
        detached: true,
        stdio: "ignore"
      })
      child.unref()
    }
    return { ok: true, action: "opened", url: safeUrl }
  } catch {
    const res = copyToClipboardUnified(safeUrl, { ...options.copyOptions, env, platform })
    return { ok: res.ok, action: "copied", url: safeUrl }
  }
}

export function formatStickyPromptText(promptText: string, maxWidth: number = 90): string {
  const collapsed = promptText.replace(/\s+/g, " ").trim()
  if (collapsed.length === 0) return ""
  const limit = Math.max(12, Math.floor(maxWidth) - 4)
  const truncated =
    collapsed.length <= limit ? collapsed : `${collapsed.slice(0, Math.max(1, limit - 1))}…`
  return `${PSIONIC_GLYPHS.pointer} ${truncated}`
}

export function formatJumpToBottomLabel(unseenCount: number): string {
  const safe = Math.max(0, Math.floor(unseenCount))
  if (safe > 0) {
    return `${PSIONIC_GLYPHS.arrowDown} ${safe} new ${safe === 1 ? "message" : "messages"}`
  }
  return `${PSIONIC_GLYPHS.arrowDown} Jump to bottom`
}

export interface HudFooterSnapshot {
  readonly contextMeter?: ContextWindowMeter | undefined
  readonly responsive: ResponsiveFooterLayout
  readonly leftStyled: StyledText
  readonly leftPlain: string
  readonly rightText: string
}

export function buildHudFooterSnapshot(options: {
  readonly endpoint?: ChatEndpoint | undefined
  readonly mode: ExecutionMode
  readonly cloudSignedIn?: boolean | undefined
  readonly permissionMode?: string | undefined
  readonly bashMode?: boolean | undefined
  readonly coordinatorMode?: boolean | undefined
  readonly untrustedWorkspace?: boolean | undefined
  readonly gitBranch?: string | undefined
  readonly worktreeName?: string | undefined
  readonly backgroundBashCount?: number | undefined
  readonly mcpConnectedCount?: number | undefined
  readonly mcpFailedCount?: number | undefined
  readonly estimatedContextTokens?: number | undefined
  readonly contextWindowTokens?: number | undefined
  readonly reasoningEffort?: string | undefined
  readonly persistentMode?: boolean | undefined
  readonly goalBadge?: string | undefined
  readonly rsiBadge?: string | undefined
  readonly tbenchBadge?: string | undefined
  readonly todoSummary?: string | undefined
  readonly vimBadge?: string | undefined
  readonly usageBadge?: string | undefined
  readonly rightText: string
  readonly columns: number
  readonly rows?: number | undefined
  readonly theme: PsionicThemeTokens
}): HudFooterSnapshot {
  const contextWindow =
    options.contextWindowTokens !== undefined &&
    Number.isFinite(options.contextWindowTokens) &&
    options.contextWindowTokens > 0
      ? options.contextWindowTokens
      : options.endpoint !== undefined
        ? resolveModelContextWindowTokens(options.endpoint)
        : undefined
  const contextMeter =
    contextWindow !== undefined && options.estimatedContextTokens !== undefined
      ? formatContextWindowMeter({
          usedTokens: options.estimatedContextTokens,
          contextWindow
        })
      : undefined

  const leftPlain = formatFooterLeft({
    endpoint: options.endpoint,
    mode: options.mode,
    cloudSignedIn: options.cloudSignedIn,
    permissionMode: options.permissionMode,
    todoSummary: options.todoSummary,
    persistentMode: options.persistentMode,
    goalBadge: options.goalBadge,
    rsiBadge: options.rsiBadge,
    tbenchBadge: options.tbenchBadge,
    vimBadge: options.vimBadge,
    usageBadge: options.usageBadge
  })

  const leftStyled = buildFooterLeftStyledText(
    {
      endpoint: options.endpoint,
      mode: options.mode,
      permissionMode: options.permissionMode,
      bashMode: options.bashMode,
      coordinatorMode: options.coordinatorMode,
      gitBranch: options.gitBranch,
      worktreeName: options.worktreeName,
      backgroundBashCount: options.backgroundBashCount,
      mcpConnectedCount: options.mcpConnectedCount,
      mcpFailedCount: options.mcpFailedCount,
      untrustedWorkspace: options.untrustedWorkspace,
      contextMeter,
      reasoningEffort: options.reasoningEffort,
      persistentMode: options.persistentMode,
      goalBadge: options.goalBadge,
      rsiBadge: options.rsiBadge,
      todoSummary: options.todoSummary,
      vimBadge: options.vimBadge,
      usageBadge: options.usageBadge
    },
    options.theme
  )

  const responsive = computeResponsiveFooterLayout({
    columns: options.columns,
    rows: options.rows,
    leftText: leftPlain,
    rightText: options.rightText
  })

  return {
    ...(contextMeter ? { contextMeter } : {}),
    responsive,
    leftStyled,
    leftPlain,
    rightText: responsive.showRightHint ? responsive.rightText : ""
  }
}

/**
 * Convert a persisted `RestoredToolCall` (from JSONL `/resume`) into a full
 * `ToolRenderInput` preserving Myers replay diffs via `persistedDiff`.
 */
export function restoredToolCallToRenderInput(tool: RestoredToolCall): ToolRenderInput {
  return {
    id: tool.id,
    name: tool.name,
    summary: tool.summary,
    ...(tool.arguments !== undefined ? { rawArgs: tool.arguments } : {}),
    state: tool.ok ? "success" : "error",
    outcome: tool.ok ? "ok" : "error",
    preview: tool.preview,
    durationMs: tool.durationMs,
    ...(tool.diff !== undefined ? { persistedDiff: tool.diff } : {})
  }
}

interface LiveToolEntry {
  input: ToolRenderInput
  bashBuffer?: BashTailBuffer | undefined
  wrapper?: BoxRenderable | undefined
  burstGroup?: CollapsedReadSearchGroup | undefined
}

/**
 * Manages per-turn tool rendering, streaming Bash 5-line rolling tails,
 * `CollapsedReadSearchGroup` bursts (700ms debounced target), and live `Ctrl+O`
 * verbose expansion across active turns and static snapshots.
 */
export class ChatAppToolStreamManager {
  private readonly entries = new Map<string, LiveToolEntry>()
  private readonly orderedInputs: Array<ToolRenderInput> = []
  private readonly registry: ToolRendererRegistry
  private activeBurstGroup: CollapsedReadSearchGroup | undefined
  private activeBurstWrapper: BoxRenderable | undefined
  private burstSeq = 0
  private readonly groups: Array<{
    readonly group: CollapsedReadSearchGroup
    readonly wrapper: BoxRenderable
  }> = []

  constructor(registry: ToolRendererRegistry = defaultToolRendererRegistry) {
    this.registry = registry
  }

  getRunningCount(): number {
    let count = 0
    for (const entry of this.entries.values()) {
      if (entry.input.state === "running") count += 1
    }
    return count
  }

  getCompletedInputs(): ReadonlyArray<ToolRenderInput> {
    return this.orderedInputs.map((item) => this.entries.get(item.id)?.input ?? item)
  }

  /**
   * Close any active read/search burst group when a new LLM reasoning/prose round
   * begins so subsequent tool calls mount below the new round's blocks in chronological order.
   */
  breakBurstGroup(): void {
    this.activeBurstGroup = undefined
    this.activeBurstWrapper = undefined
  }

  startTool(
    params: {
      readonly id: string
      readonly name: string
      readonly summary: string
      readonly rawArgs?: string | undefined
    },
    renderHooks?: {
      readonly renderer: CliRenderer
      readonly turnContent: BoxRenderable
      readonly getContext: () => ToolRenderContext
      readonly onGroupChange: () => void
    }
  ): ToolRenderInput {
    const isBash = params.name.toLowerCase() === "bash"
    const bashBuffer = isBash ? new BashTailBuffer() : undefined
    const input: ToolRenderInput = {
      id: params.id,
      name: params.name,
      summary: params.summary,
      ...(params.rawArgs !== undefined ? { rawArgs: params.rawArgs } : {}),
      state: "running",
      preview: "Running…"
    }
    this.orderedInputs.push(input)

    const ctx = renderHooks?.getContext()
    if (isReadSearchBurstTool(params.name) && ctx && !ctx.verbose && renderHooks) {
      if (!this.activeBurstGroup || !this.activeBurstWrapper) {
        this.burstSeq += 1
        const wrapper = new BoxRenderable(renderHooks.renderer, {
          width: "100%",
          flexDirection: "column"
        })
        const group = new CollapsedReadSearchGroup({
          id: `burst-${this.burstSeq}`,
          registry: this.registry,
          onChange: () => {
            this.paintBurstWrapper(renderHooks.renderer, wrapper, group, renderHooks.getContext())
            renderHooks.onGroupChange()
          }
        })
        this.activeBurstGroup = group
        this.activeBurstWrapper = wrapper
        this.groups.push({ group, wrapper })
        renderHooks.turnContent.add(wrapper)
      }
      this.activeBurstGroup.addCall(input)
      this.entries.set(params.id, {
        input,
        burstGroup: this.activeBurstGroup,
        wrapper: this.activeBurstWrapper
      })
      this.paintBurstWrapper(
        renderHooks.renderer,
        this.activeBurstWrapper,
        this.activeBurstGroup,
        ctx
      )
      return input
    }

    // Non-read/search tool closes any consecutive read/search burst
    this.activeBurstGroup = undefined
    this.activeBurstWrapper = undefined

    let wrapper: BoxRenderable | undefined
    if (renderHooks && ctx) {
      wrapper = new BoxRenderable(renderHooks.renderer, {
        width: "100%",
        flexDirection: "column"
      })
      this.paintSingleWrapper(renderHooks.renderer, wrapper, input, ctx)
      renderHooks.turnContent.add(wrapper)
    }

    this.entries.set(params.id, { input, bashBuffer, wrapper })
    return input
  }

  updateProgress(
    params: {
      readonly id: string
      readonly name: string
      readonly detail: string
      readonly chunk?: string | undefined
      readonly stream?: "stdout" | "stderr" | undefined
      readonly stdout?: string | undefined
      readonly stderr?: string | undefined
      readonly progressPercent?: number | undefined
      readonly elapsedMs?: number | undefined
    },
    renderHooks?: {
      readonly renderer: CliRenderer
      readonly getContext: () => ToolRenderContext
    }
  ): ToolRenderInput | undefined {
    const entry = this.entries.get(params.id)
    if (!entry) return undefined

    if (entry.bashBuffer) {
      if (params.stdout && params.stdout.length > 0) {
        entry.bashBuffer.appendStdout(params.stdout)
      }
      if (params.stderr && params.stderr.length > 0) {
        entry.bashBuffer.appendStderr(params.stderr)
      }
      if (params.chunk && params.chunk.length > 0) {
        entry.bashBuffer.append(params.stream ?? "stdout", params.chunk)
      } else if (
        !params.stdout &&
        !params.stderr &&
        params.detail.trim().length > 0 &&
        params.detail !== "Running…"
      ) {
        entry.bashBuffer.appendStdout(
          params.detail.endsWith("\n") ? params.detail : `${params.detail}\n`
        )
      }
    }

    const tail = entry.bashBuffer?.getLiveTail()
    const stats = entry.bashBuffer?.getStats()
    entry.input = {
      ...entry.input,
      progressDetail: params.detail,
      ...(params.progressPercent !== undefined ? { progressPercent: params.progressPercent } : {}),
      ...(params.elapsedMs !== undefined ? { elapsedMs: params.elapsedMs } : {}),
      ...(tail && tail.visible.length > 0 ? { liveTail: tail.visible } : {}),
      ...(stats ? { totalLines: stats.totalLines, totalBytes: stats.totalBytes } : {})
    }

    if (entry.burstGroup) {
      entry.burstGroup.updateCall(params.id, entry.input)
    } else if (entry.wrapper && renderHooks) {
      this.paintSingleWrapper(renderHooks.renderer, entry.wrapper, entry.input, renderHooks.getContext())
    }
    return entry.input
  }

  finishTool(
    params: {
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
      readonly rawArgs?: string | undefined
    },
    renderHooks?: {
      readonly renderer: CliRenderer
      readonly turnContent: BoxRenderable
      readonly getContext: () => ToolRenderContext
    }
  ): ToolRenderInput {
    const existing = this.entries.get(params.id)
    const rawArgs = params.rawArgs ?? existing?.input.rawArgs
    const bufferedStdout = existing?.bashBuffer?.getFullStdout()
    const bufferedStderr = existing?.bashBuffer?.getFullStderr()
    const stdout = params.stdout ?? (bufferedStdout && bufferedStdout.length > 0 ? bufferedStdout : undefined)
    const stderr = params.stderr ?? (bufferedStderr && bufferedStderr.length > 0 ? bufferedStderr : undefined)
    const stats = existing?.bashBuffer?.getStats()

    let persistedDiff = params.persistedDiff
    if (!persistedDiff && params.ok && rawArgs && (params.name === "edit" || params.name === "write")) {
      const structured = buildStructuredInlineDiffFromToolArgs(params.name, rawArgs)
      if (structured && structured.hunks.length > 0) {
        persistedDiff = {
          filePath: structured.filePath,
          toolName: structured.toolName,
          addedLines: structured.addedLines,
          removedLines: structured.removedLines,
          summary: structured.summary,
          hunks: structured.hunks.map((h) => ({
            oldStart: h.oldStart,
            oldCount: h.oldCount,
            newStart: h.newStart,
            newCount: h.newCount,
            header: h.header,
            lines: h.lines.map((l) => ({
              kind: l.kind,
              content: l.content,
              ...(l.oldLineNumber !== undefined ? { oldLineNumber: l.oldLineNumber } : {}),
              ...(l.newLineNumber !== undefined ? { newLineNumber: l.newLineNumber } : {})
            }))
          })),
          ...(structured.truncated ? { truncated: true } : {})
        }
      }
    }

    const updated: ToolRenderInput = {
      ...(existing?.input ?? { id: params.id, name: params.name }),
      summary: params.summary,
      ...(rawArgs !== undefined ? { rawArgs } : {}),
      state: params.ok ? "success" : "error",
      outcome: params.ok ? "ok" : "error",
      preview: params.preview,
      durationMs: params.durationMs,
      ...(params.fullOutput !== undefined ? { fullOutput: params.fullOutput } : {}),
      ...(stdout !== undefined ? { stdout } : {}),
      ...(stderr !== undefined ? { stderr } : {}),
      ...(params.exitCode !== undefined ? { exitCode: params.exitCode } : {}),
      ...(params.totalBytes !== undefined
        ? { totalBytes: params.totalBytes }
        : stats
          ? { totalBytes: stats.totalBytes }
          : {}),
      ...(params.totalLines !== undefined
        ? { totalLines: params.totalLines }
        : stats
          ? { totalLines: stats.totalLines }
          : {}),
      ...(persistedDiff !== undefined ? { persistedDiff } : {})
    }

    if (existing) {
      existing.input = updated
      if (existing.burstGroup) {
        existing.burstGroup.completeCall(params.id, updated)
        if (existing.wrapper && renderHooks) {
          this.paintBurstWrapper(
            renderHooks.renderer,
            existing.wrapper,
            existing.burstGroup,
            renderHooks.getContext()
          )
        }
      } else if (existing.wrapper && renderHooks) {
        this.paintSingleWrapper(
          renderHooks.renderer,
          existing.wrapper,
          updated,
          renderHooks.getContext()
        )
      }
    } else {
      this.orderedInputs.push(updated)
      let wrapper: BoxRenderable | undefined
      if (renderHooks) {
        wrapper = new BoxRenderable(renderHooks.renderer, {
          width: "100%",
          flexDirection: "column"
        })
        this.paintSingleWrapper(renderHooks.renderer, wrapper, updated, renderHooks.getContext())
        renderHooks.turnContent.add(wrapper)
      }
      this.entries.set(params.id, { input: updated, wrapper })
    }
    return updated
  }

  rerenderAll(renderer: CliRenderer, ctx: ToolRenderContext): void {
    const renderedWrappers = new Set<BoxRenderable>()
    for (const { group, wrapper } of this.groups) {
      this.paintBurstWrapper(renderer, wrapper, group, ctx)
      renderedWrappers.add(wrapper)
    }
    for (const entry of this.entries.values()) {
      if (entry.wrapper && !entry.burstGroup && !renderedWrappers.has(entry.wrapper)) {
        this.paintSingleWrapper(renderer, entry.wrapper, entry.input, ctx)
        renderedWrappers.add(entry.wrapper)
      }
    }
  }

  private paintSingleWrapper(
    renderer: CliRenderer,
    wrapper: BoxRenderable,
    input: ToolRenderInput,
    ctx: ToolRenderContext
  ): void {
    for (const child of [...wrapper.getChildren()]) {
      wrapper.remove(child)
    }
    const plan = renderToolCall(input, ctx, this.registry)
    const node = createToolCallRenderable(renderer, plan, ctx.theme)
    if (node) {
      wrapper.add(node)
    }
  }

  private paintBurstWrapper(
    renderer: CliRenderer,
    wrapper: BoxRenderable,
    group: CollapsedReadSearchGroup,
    ctx: ToolRenderContext
  ): void {
    for (const child of [...wrapper.getChildren()]) {
      wrapper.remove(child)
    }
    wrapper.add(createCollapsedReadSearchGroupRenderable(renderer, group, ctx))
  }

  dispose(): void {
    for (const { group } of this.groups) {
      group.dispose()
    }
    this.groups.length = 0
    this.activeBurstGroup = undefined
    this.activeBurstWrapper = undefined
  }
}

/**
 * Canonical Wave 3 + P3 modal IDs supported by `chatApp.ts` modal dispatch.
 */
export const WAVE3_MODAL_IDS = [
  "config",
  "status",
  "usage",
  "model",
  "permissions",
  "tasks",
  "diff",
  "copy",
  "resume",
  "context",
  "doctor",
  "help",
  "shortcuts",
  "keybindings",
  "plan",
  "btw",
  "mcp",
  "plugin",
  "plugins",
  "hooks",
  "agents",
  "skills",
  "memory",
  "sandbox",
  "team",
  "export",
  "voice",
  "ide",
  "stats",
  "terminal-setup",
  "search",
  "history-search",
  "theme",
  "output-style",
  "color",
  "rewind",
  "bypass-permissions",
  "invalid-settings",
  "mcp-multiselect",
  "worktree-exit"
] as const

export type Wave3ModalId = (typeof WAVE3_MODAL_IDS)[number]

/**
 * Resolve effective reduced-motion preference (`R2-32`) from explicit option or
 * `PSIONIC_REDUCED_MOTION` / `REDUCED_MOTION` / `REDUCE_MOTION` / `PREFERS_REDUCED_MOTION`.
 */
export function resolveEffectiveReducedMotion(
  explicit?: boolean | undefined,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (explicit !== undefined) return explicit
  if (resolvePrefersReducedMotion(undefined, env)) return true
  const alt = (env["REDUCE_MOTION"] ?? "").trim().toLowerCase()
  return alt === "1" || alt === "true" || alt === "yes"
}

function isWideCjkOrEmojiCodePoint(codePoint: number): boolean {
  return (
    codePoint >= 0x1100 &&
    (codePoint <= 0x115f ||
      codePoint === 0x2329 ||
      codePoint === 0x232a ||
      (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
      (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
      (codePoint >= 0xff00 && codePoint <= 0xff60) ||
      (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
      (codePoint >= 0x1f300 && codePoint <= 0x1f9ff) ||
      (codePoint >= 0x20000 && codePoint <= 0x3fffd))
  )
}

export interface ImeCursorParkPosition {
  readonly col: number
  readonly row: number
  readonly displayWidthOffset: number
}

/**
 * Compute CJK/wide-glyph-aware physical cursor parking coordinates (`R2-31` / `S1-10`)
 * so OS IME candidate popups (Japanese/Chinese/Korean) and screen magnifiers align
 * accurately at the active composition point inside the composer or modal search box.
 */
export function computeImeCursorParkPosition(input: {
  readonly text: string
  readonly cursorOffset: number
  readonly originCol: number
  readonly originRow: number
  readonly maxWidth: number
}): ImeCursorParkPosition {
  const safeMaxWidth = Math.max(1, Math.floor(input.maxWidth))
  const clampedOffset = Math.max(0, Math.min(input.text.length, Math.floor(input.cursorOffset)))
  const prefix = input.text.slice(0, clampedOffset)
  let relRow = 0
  let relCol = 0
  let totalWidth = 0
  for (const ch of prefix) {
    if (ch === "\n") {
      relRow += 1
      relCol = 0
      continue
    }
    const cp = ch.codePointAt(0) ?? 0
    const w = isWideCjkOrEmojiCodePoint(cp) ? 2 : 1
    if (relCol + w > safeMaxWidth) {
      relRow += 1
      relCol = w
    } else {
      relCol += w
    }
    totalWidth += w
  }
  return {
    col: Math.max(1, Math.floor(input.originCol) + relCol),
    row: Math.max(1, Math.floor(input.originRow) + relRow),
    displayWidthOffset: totalWidth
  }
}

export type ModalCustomRenderer = (
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens
) => void

/**
 * Unified modal stack coordinator wrapping `createModalStackController()` for
 * all Wave 1 (`TrustDialog`, `RewindModal`, `PlanApprovalModal`, `QuestionModal`)
 * and Wave 3 interactive modals & safety guards.
 */
export interface ChatAppModalCoordinator {
  readonly stack: ModalStackController
  readonly isOpen: () => boolean
  readonly hasBlocking: () => boolean
  readonly pushDescriptor: <TState, TResult>(
    descriptor: ModalOverlayDescriptor<TState, TResult>,
    customRender?: ModalCustomRenderer | undefined
  ) => void
  readonly dispatchKey: (key: ModalKeyInput) => ModalKeyResult
  readonly notifyResize: (cols: number, rows: number) => void
  readonly renderTop: (
    renderer: CliRenderer,
    container: BoxRenderable,
    theme: PsionicThemeTokens
  ) => boolean
  readonly clear: () => void
}

export function createChatAppModalCoordinator(options?: {
  readonly onChange?: (() => void) | undefined
}): ChatAppModalCoordinator {
  const stack = createModalStackController()
  const customRenderers = new Map<string, ModalCustomRenderer>()

  const pruneStaleRenderers = (): void => {
    const activeIds = new Set(stack.list().map((entry) => entry.descriptor.id))
    for (const id of [...customRenderers.keys()]) {
      if (!activeIds.has(id)) {
        customRenderers.delete(id)
      }
    }
  }

  return {
    stack,
    isOpen: () => stack.isOpen(),
    hasBlocking: () => stack.hasBlocking(),
    pushDescriptor<TState, TResult>(
      descriptor: ModalOverlayDescriptor<TState, TResult>,
      customRender?: ModalCustomRenderer | undefined
    ): void {
      if (customRender) {
        customRenderers.set(descriptor.id, customRender)
      } else {
        customRenderers.delete(descriptor.id)
      }
      stack.push(descriptor)
      options?.onChange?.()
    },
    dispatchKey(key: ModalKeyInput): ModalKeyResult {
      const outcome = stack.dispatchKey(key)
      pruneStaleRenderers()
      if (outcome.handled) {
        options?.onChange?.()
      }
      return outcome
    },
    notifyResize(cols: number, rows: number): void {
      stack.notifyResize(cols, rows)
      if (stack.isOpen()) {
        options?.onChange?.()
      }
    },
    renderTop(
      renderer: CliRenderer,
      container: BoxRenderable,
      theme: PsionicThemeTokens
    ): boolean {
      const top = stack.top()
      if (!top) {
        for (const child of [...container.getChildren()]) {
          container.remove(child)
        }
        return false
      }
      const custom = customRenderers.get(top.descriptor.id)
      if (custom) {
        custom(renderer, container, theme)
        return true
      }
      const state = top.descriptor.getState()
      switch (top.descriptor.kind) {
        case "trust-dialog":
          renderTrustDialog(renderer, container, theme, state as TrustDialogState)
          return true
        case "rewind-modal":
          renderRewindModal(renderer, container, theme, state as RewindModalState)
          return true
        case "plan-approval-modal":
          renderPlanApprovalModal(renderer, container, theme, state as PlanApprovalModalState)
          return true
        case "question-modal":
          renderQuestionModal(renderer, container, theme, state as QuestionModalState)
          return true
        case "context":
          renderContextModal(renderer, container, theme, state as ContextModalState)
          return true
        case "doctor":
          renderDoctorModal(renderer, container, theme, state as DoctorModalState)
          return true
        case "shortcuts":
          renderShortcutOverlay(renderer, container, theme, state as ShortcutOverlayState)
          return true
        case "help":
          renderHelpModal(renderer, container, theme, state as HelpModalState)
          return true
        case "btw":
          renderBtwModal(renderer, container, theme, state as BtwModalState)
          return true
        case "mcp":
          renderMcpManagerModal(renderer, container, theme, state as McpManagerModalState)
          return true
        case "mcp-elicitation":
          renderElicitationModal(renderer, container, theme, state as ElicitationModalState)
          return true
        case "ide":
          renderIdePickerModal(renderer, container, theme, state as IdePickerModalState)
          return true
        case "plugins-modal":
          renderPluginsModal(renderer, container, theme, state as PluginsModalState)
          return true
        case "hooks-modal":
          renderHooksModal(renderer, container, theme, state as HooksModalState)
          return true
        case "agents-modal":
          renderAgentsModal(renderer, container, theme, state as AgentsModalState)
          return true
        case "skills-modal":
          renderSkillsModal(renderer, container, theme, state as SkillsModalState)
          return true
        case "memory-modal":
          renderMemoryModal(renderer, container, theme, state as MemoryModalState)
          return true
        case "sandbox-modal":
          renderSandboxModal(renderer, container, theme, state as SandboxModalState)
          return true
        case "team-modal":
          renderTeamModal(renderer, container, theme, state as TeamModalState)
          return true
        case "export-modal":
          renderExportModal(renderer, container, theme, state as ExportModalState)
          return true
        case "bypass-permissions-dialog":
          renderBypassPermissionsDialog(renderer, container, theme, state as BypassPermissionsDialogState)
          return true
        case "invalid-settings-dialog":
          renderInvalidSettingsDialog(renderer, container, theme, state as InvalidSettingsDialogState)
          return true
        case "mcp-server-multiselect-dialog":
          renderMCPServerMultiselectDialog(renderer, container, theme, state as MCPServerMultiselectState)
          return true
        case "worktree-exit-dialog":
          renderWorktreeExitDialog(renderer, container, theme, state as WorktreeExitDialogState)
          return true
        case "global-search": {
          for (const child of [...container.getChildren()]) {
            container.remove(child)
          }
          container.add(renderGlobalSearchModal(renderer, state as GlobalSearchModalState, theme))
          return true
        }
        case "history-search": {
          for (const child of [...container.getChildren()]) {
            container.remove(child)
          }
          container.add(renderHistorySearchModal(renderer, state as HistorySearchModalState, theme))
          return true
        }
        default:
          return false
      }
    },
    clear(): void {
      customRenderers.clear()
      stack.clear()
      options?.onChange?.()
    }
  }
}

export interface StaticTurnPreToolStep {
  readonly reasoning?: string | undefined
  readonly reasoningElapsedMs?: number | undefined
  readonly prose?: string | undefined
  readonly toolCountBeforeNext?: number | undefined
}

export interface StaticTurnSnapshot {
  readonly reasoning: string
  readonly reasoningElapsedMs?: number | undefined
  readonly preToolSteps?: ReadonlyArray<StaticTurnPreToolStep> | undefined
  readonly tools: ReadonlyArray<ToolRenderInput>
  readonly reply: string
  readonly metrics?: ChatTurnMetrics | undefined
  readonly compactionBefore?: ReadonlyArray<CompactionBoundaryMarker> | undefined
  readonly compactionAfter?: ReadonlyArray<CompactionBoundaryMarker> | undefined
}

export type PlannedStaticTurnSegment =
  | { readonly kind: "compaction-before"; readonly marker: CompactionBoundaryMarker }
  | {
      readonly kind: "thinking"
      readonly content: string
      readonly elapsedMs?: number | undefined
    }
  | { readonly kind: "prose"; readonly content: string }
  | { readonly kind: "tools"; readonly calls: ReadonlyArray<ToolRenderInput> }
  | { readonly kind: "metrics"; readonly metrics: ChatTurnMetrics }
  | { readonly kind: "compaction-after"; readonly marker: CompactionBoundaryMarker }

/**
 * Compute exact chronological segments for `buildStaticTurnBox`, preserving every
 * pre-tool `ThinkingBlock` (with `elapsedMs`), intermediate Markdown prose block,
 * interleaved tool slice, and final post-tool thinking + reply across `Ctrl+O` and
 * scroll-eviction remounts (`RC-B07`).
 */
export function planStaticTurnSegments(
  turn: StaticTurnSnapshot,
  options: { readonly showThinking?: boolean | undefined } = {}
): ReadonlyArray<PlannedStaticTurnSegment> {
  const showThinking = options.showThinking !== false
  const out: Array<PlannedStaticTurnSegment> = []

  if (turn.compactionBefore) {
    for (const marker of turn.compactionBefore) {
      out.push({ kind: "compaction-before", marker })
    }
  }

  const preSteps = turn.preToolSteps ?? []
  if (preSteps.length > 0) {
    let toolCursor = 0
    for (const step of preSteps) {
      const targetIdx = Math.max(
        toolCursor,
        Math.min(turn.tools.length, step.toolCountBeforeNext ?? toolCursor)
      )
      if (targetIdx > toolCursor) {
        out.push({ kind: "tools", calls: turn.tools.slice(toolCursor, targetIdx) })
        toolCursor = targetIdx
      }
      const stepReasoning = (step.reasoning ?? "").trim()
      if (showThinking && stepReasoning.length > 0) {
        out.push({
          kind: "thinking",
          content: stepReasoning,
          ...(step.reasoningElapsedMs !== undefined ? { elapsedMs: step.reasoningElapsedMs } : {})
        })
      }
      const stepProse = prepareMarkdownForDisplay(step.prose ?? "").trim()
      if (stepProse.length > 0) {
        out.push({ kind: "prose", content: stepProse })
      }
    }
    if (toolCursor < turn.tools.length) {
      out.push({ kind: "tools", calls: turn.tools.slice(toolCursor) })
    }
  } else {
    const singleReasoning = turn.reasoning.trim()
    if (showThinking && singleReasoning.length > 0) {
      out.push({
        kind: "thinking",
        content: singleReasoning,
        ...(turn.reasoningElapsedMs !== undefined ? { elapsedMs: turn.reasoningElapsedMs } : {})
      })
    }
    if (turn.tools.length > 0) {
      out.push({ kind: "tools", calls: turn.tools })
    }
  }

  if (preSteps.length > 0) {
    const finalReasoning = turn.reasoning.trim()
    if (showThinking && finalReasoning.length > 0) {
      out.push({
        kind: "thinking",
        content: finalReasoning,
        ...(turn.reasoningElapsedMs !== undefined ? { elapsedMs: turn.reasoningElapsedMs } : {})
      })
    }
  }

  const finalReply = prepareMarkdownForDisplay(turn.reply).trim()
  if (finalReply.length > 0) {
    out.push({ kind: "prose", content: finalReply })
  }

  if (turn.metrics) {
    out.push({ kind: "metrics", metrics: turn.metrics })
  }

  if (turn.compactionAfter) {
    for (const marker of turn.compactionAfter) {
      out.push({ kind: "compaction-after", marker })
    }
  }

  return out
}

export function resolveSessionColorBorderToken(
  color: SessionAccentColor | undefined,
  theme: PsionicThemeTokens
): string | undefined {
  switch (color) {
    case "cyan":
      return theme.syntax.type
    case "violet":
      return theme.syntax.fn
    case "emerald":
      return theme.feedback.success
    case "amber":
      return theme.feedback.warning
    case "rose":
      return theme.feedback.error
    case "blue":
      return theme.text.accent
    case "default":
    case undefined:
      return undefined
  }
}

export function applyLiveScreenModeToRenderer(
  renderer: {
    screenMode?: "main-screen" | "alternate-screen" | "split-footer"
    footerHeight?: number
    externalOutputMode?: string
  },
  nextScreenMode: "alternate-screen" | "split-footer"
): boolean {
  try {
    if (nextScreenMode === "split-footer") {
      renderer.footerHeight = DEFAULT_SPLIT_FOOTER_HEIGHT
      renderer.externalOutputMode = "capture-stdout"
    } else if (renderer.externalOutputMode === "capture-stdout") {
      renderer.externalOutputMode = "passthrough"
    }
    renderer.screenMode = nextScreenMode
    return true
  } catch {
    return false
  }
}

export function resolveLiveThemePreset(
  nextName: ThemePreferenceName,
  env: Readonly<Record<string, string | undefined>> = process.env,
  resolveOpts?: { readonly osColorScheme?: "dark" | "light" | undefined }
): ReturnType<typeof resolveThemePreset> {
  const detectOpts =
    resolveOpts?.osColorScheme !== undefined
      ? { osc11Response: resolveOpts.osColorScheme === "light" ? "#ffffff" : "#000000" }
      : undefined
  return resolveThemePreset(nextName, env, detectOpts)
}

export function buildAgentAutocompleteOptions(
  customProfiles: ReadonlyArray<Pick<CustomAgentProfile, "name" | "description">> = []
): ReadonlyArray<AgentAutocompleteOption> {
  const byName = new Map<string, AgentAutocompleteOption>()
  for (const builtin of BUILTIN_SUBAGENT_PROFILES) {
    byName.set(builtin.name.toLowerCase(), {
      name: builtin.name,
      description: builtin.description
    })
  }
  for (const typeName of BUILTIN_SUBAGENT_TYPES) {
    if (!byName.has(typeName.toLowerCase())) {
      byName.set(typeName.toLowerCase(), {
        name: typeName,
        description: `Built-in '${typeName}' specialist subagent`
      })
    }
  }
  for (const profile of customProfiles) {
    byName.set(profile.name.toLowerCase(), {
      name: profile.name,
      description: profile.description
    })
  }
  return [...byName.values()]
}

export function resolveScopeSettingsFilePath(
  scope: Exclude<ConfigModalScope, "session">,
  options: { readonly cwd: string; readonly homeDir?: string | undefined }
): { readonly filePath: string; readonly layer: "user" | "project" | "local" } {
  if (scope === "userSettings") {
    return { filePath: resolveUserSettingsPath(options.homeDir), layer: "user" }
  }
  if (scope === "projectSettings") {
    const openAgentsCandidate = path.join(options.cwd, ".openagents", "settings.json")
    const psionicCandidate = path.join(options.cwd, ".psionic", "settings.json")
    const filePath =
      !fs.existsSync(psionicCandidate) && fs.existsSync(openAgentsCandidate)
        ? openAgentsCandidate
        : psionicCandidate
    return { filePath, layer: "project" }
  }
  const openAgentsLocal = path.join(options.cwd, ".openagents", "settings.local.json")
  const psionicLocal = path.join(options.cwd, ".psionic", "settings.local.json")
  const filePath =
    !fs.existsSync(psionicLocal) && fs.existsSync(openAgentsLocal)
      ? openAgentsLocal
      : psionicLocal
  return { filePath, layer: "local" }
}

export function persistSettingsPatchToScope(
  patch: Readonly<Record<string, unknown>>,
  scope: ConfigModalScope,
  options: { readonly cwd: string; readonly homeDir?: string | undefined }
): string | undefined {
  if (scope === "session" || Object.keys(patch).length === 0) {
    return undefined
  }
  const { filePath, layer } = resolveScopeSettingsFilePath(scope, options)
  updateSettingsFileSync(
    filePath,
    (current) => {
      const next: Record<string, unknown> = { ...current }
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) {
          delete next[k]
        } else {
          next[k] = v
        }
      }
      return next
    },
    { layer }
  )
  return filePath
}

function serializeHooksForScopeMap(
  hooks: ReadonlyArray<HookDefinition>
): Record<string, ReadonlyArray<Record<string, unknown>>> {
  const byEvent: Record<string, Array<Record<string, unknown>>> = {}
  for (const hook of hooks) {
    if (!HOOK_EVENT_NAMES.includes(hook.event)) continue
    const entry: Record<string, unknown> = { type: hook.type }
    if (hook.name !== undefined) entry["name"] = hook.name
    if (hook.matcher !== undefined) entry["matcher"] = hook.matcher
    if (hook.if !== undefined) entry["if"] = hook.if
    if (hook.command !== undefined) entry["command"] = hook.command
    if (hook.url !== undefined) entry["url"] = hook.url
    if (hook.headers !== undefined) entry["headers"] = hook.headers
    if (hook.envAllowlist !== undefined) entry["envAllowlist"] = hook.envAllowlist
    if (hook.prompt !== undefined) entry["prompt"] = hook.prompt
    if (hook.model !== undefined) entry["model"] = hook.model
    if (hook.timeoutMs !== undefined) entry["timeoutMs"] = hook.timeoutMs
    if (hook.onFailure !== undefined) entry["onFailure"] = hook.onFailure
    if (hook.async !== undefined) entry["async"] = hook.async
    if (hook.maxTurns !== undefined) entry["maxTurns"] = hook.maxTurns
    if (hook.tools !== undefined) entry["tools"] = hook.tools
    let list = byEvent[hook.event]
    if (!list) {
      list = []
      byEvent[hook.event] = list
    }
    list.push(entry)
  }
  return byEvent
}

export function persistHooksToSettingsByScope(
  allHooks: ReadonlyArray<HookDefinition>,
  options: {
    readonly cwd: string
    readonly homeDir?: string | undefined
    readonly touchedSource?: HookConfigSource | undefined
  }
): ReadonlyArray<string> {
  const normalizeEditableScope = (
    src: HookConfigSource | undefined
  ): Exclude<ConfigModalScope, "session"> | undefined => {
    if (src === "policy" || src === "plugin") return undefined
    if (src === "userSettings" || src === "projectSettings" || src === "localSettings") {
      return src
    }
    return "localSettings"
  }

  const targetScopes = new Set<Exclude<ConfigModalScope, "session">>()
  if (options.touchedSource) {
    const mapped = normalizeEditableScope(options.touchedSource)
    if (mapped) targetScopes.add(mapped)
  } else {
    targetScopes.add("localSettings")
    targetScopes.add("projectSettings")
    targetScopes.add("userSettings")
  }

  const written: Array<string> = []
  for (const scope of targetScopes) {
    const matching = allHooks.filter((h) => normalizeEditableScope(h.source) === scope)
    const serializedMap = serializeHooksForScopeMap(matching)
    const filePath =
      scope === "localSettings"
        ? path.join(options.cwd, ".psionic", "settings.local.json")
        : resolveScopeSettingsFilePath(scope, options).filePath
    const layer =
      scope === "userSettings" ? "user" : scope === "projectSettings" ? "project" : "local"
    if (matching.length === 0 && !fs.existsSync(filePath)) {
      continue
    }
    updateSettingsFileSync(
      filePath,
      (current) => {
        const next: Record<string, unknown> = { ...current }
        if (Object.keys(serializedMap).length === 0) {
          delete next["hooks"]
        } else {
          next["hooks"] = serializedMap
        }
        return next
      },
      { layer }
    )
    written.push(filePath)
  }
  return written
}

function isSafeCustomAgentMarkdownPath(
  filePath: string,
  cwd: string,
  homeDir?: string
): boolean {
  const resolved = path.resolve(filePath)
  if (!resolved.endsWith(".md")) return false
  const allowedRoots = [
    path.resolve(cwd, ".agents", "agents"),
    path.resolve(cwd, ".openagents", "agents"),
    path.resolve(cwd, ".psionic", "agents"),
    ...(homeDir
      ? [
          path.resolve(homeDir, ".openagents", "psionic-code", "agents"),
          path.resolve(homeDir, ".openagents", "agents"),
          path.resolve(homeDir, ".agents", "agents")
        ]
      : [])
  ]
  return allowedRoots.some((root) => {
    const rel = path.relative(root, resolved)
    return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)
  })
}

export interface ReconstructedHistoryTurn extends RestoredSessionTurn {
  readonly preToolSteps?: ReadonlyArray<StaticTurnPreToolStep> | undefined
}

export function reconstructTurnsFromChatHistory(
  history: ReadonlyArray<ChatMessage>
): ReadonlyArray<ReconstructedHistoryTurn> {
  const turns: Array<{
    turn: number
    prompt: string
    reasoning: string
    preToolSteps: Array<StaticTurnPreToolStep>
    tools: Array<RestoredToolCall>
    reply: string
  }> = []
  const toolResultById = new Map<string, string>()
  for (const msg of history) {
    if (msg.role === "tool" && msg.toolCallId) {
      toolResultById.set(msg.toolCallId, msg.content)
    }
  }
  for (const msg of history) {
    if (msg.role === "user") {
      if (msg.content.startsWith("<bash-input>")) continue
      turns.push({
        turn: turns.length + 1,
        prompt: msg.content,
        reasoning: "",
        preToolSteps: [],
        tools: [],
        reply: ""
      })
      continue
    }
    if (msg.role === "assistant") {
      let current = turns[turns.length - 1]
      if (!current) {
        current = {
          turn: 1,
          prompt: "",
          reasoning: "",
          preToolSteps: [],
          tools: [],
          reply: ""
        }
        turns.push(current)
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        const preReasoning = msg.reasoningContent?.trim() ?? ""
        const preProse = msg.content.trim()
        if (preReasoning.length > 0 || preProse.length > 0) {
          current.preToolSteps.push({
            ...(preReasoning.length > 0 ? { reasoning: preReasoning } : {}),
            ...(preProse.length > 0 ? { prose: msg.content } : {}),
            toolCountBeforeNext: current.tools.length
          })
        }
        for (const call of msg.toolCalls) {
          const rawOut = toolResultById.get(call.id) ?? ""
          const firstLine =
            rawOut
              .split(/\r?\n/)
              .map((l) => l.trim())
              .find((l) => l.length > 0) ?? "ok"
          const diff =
            call.name === "edit" || call.name === "write"
              ? extractPersistedToolDiffMetadata(call.name, call.arguments)
              : undefined
          current.tools.push({
            id: makeToolCallId(call.id),
            name: call.name,
            summary: call.name,
            ok: true,
            preview: firstLine.slice(0, 120),
            durationMs: 0,
            arguments: call.arguments,
            ...(diff ? { diff } : {})
          })
        }
      } else {
        if (msg.reasoningContent && msg.reasoningContent.trim().length > 0) {
          current.reasoning = msg.reasoningContent.trim()
        }
        if (msg.content.trim().length > 0) {
          current.reply = msg.content
        }
      }
    }
  }
  return turns.map((t) => ({
    turn: t.turn,
    prompt: t.prompt,
    reasoning: t.reasoning,
    ...(t.preToolSteps.length > 0 ? { preToolSteps: t.preToolSteps } : {}),
    tools: t.tools,
    reply: t.reply
  }))
}

export function createSearchablePickerModalDescriptor<T>(options: {
  readonly id: string
  readonly title: string
  readonly items: ReadonlyArray<InteractivePickerItem<T>>
  readonly initialSelectedId?: string | undefined
  readonly showPreview?: boolean | undefined
  readonly onSelect: (payload: T, item: InteractivePickerItem<T>) => void
  readonly onCancel?: (() => void) | undefined
  readonly onChange?: (() => void) | undefined
}): {
  readonly getState: () => InteractivePickerState<T>
  readonly descriptor: ModalOverlayDescriptor<InteractivePickerState<T>, T | undefined>
  readonly customRender: ModalCustomRenderer
} {
  let state = createInteractivePickerState<T>({
    kind: "config",
    title: options.title,
    items: options.items,
    initialSelectedId: options.initialSelectedId,
    showPreview: options.showPreview ?? true,
    allowMidStream: true
  })
  let visibleRows = 8

  const descriptor: ModalOverlayDescriptor<InteractivePickerState<T>, T | undefined> = {
    id: options.id,
    kind: options.id,
    title: options.title,
    priority: "modal",
    dismissible: true,
    getState: () => state,
    onResize: (_cols, rows) => {
      visibleRows = computePickerVisibleCount(Math.max(12, rows - 7), state.showPreview)
    },
    handleKey: (key) => {
      const reduced = reduceInteractivePickerKey(state, key, visibleRows)
      state = reduced.state
      if (reduced.action.type === "cancel") {
        options.onCancel?.()
        return { handled: true, close: true, result: undefined }
      }
      if (reduced.action.type === "select") {
        options.onSelect(reduced.action.item.payload, reduced.action.item)
        return { handled: true, close: true, result: reduced.action.item.payload }
      }
      options.onChange?.()
      return { handled: true, redraw: true }
    }
  }

  const customRender: ModalCustomRenderer = (renderer, container, theme) => {
    renderInteractivePicker(renderer, container, theme, {
      state: state as InteractivePickerState<unknown>,
      viewportWidth: Math.max(40, renderer.width - 6),
      viewportHeight: Math.max(10, renderer.height - 8),
      onFocusIndex: (idx) => {
        state = { ...state, selectedIndex: idx }
        options.onChange?.()
      },
      onSelectItem: (chosen) => {
        options.onSelect(chosen.payload as T, chosen as InteractivePickerItem<T>)
      }
    })
  }

  return {
    getState: () => state,
    descriptor,
    customRender
  }
}

function extractStatusLineCommandFromSetting(raw: unknown): string {
  if (typeof raw === "string") return raw
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const cmd = (raw as Record<string, unknown>)["command"]
    if (typeof cmd === "string") return cmd
  }
  return ""
}

export interface Wave3ModalDispatcherDeps {
  readonly modalCoordinator: ChatAppModalCoordinator
  readonly getSession: () => ChatSession | undefined
  readonly getMcpManager: () => McpManager
  readonly getKeymapDispatcher: () => KeymapDispatcher
  readonly getCwd: () => string
  readonly getHomeDir?: (() => string | undefined) | undefined
  readonly getThemeName: () => ThemePreferenceName
  readonly getEditorMode: () => EditorMode
  readonly getScreenMode: () => PreferenceTuiScreenMode
  readonly getEffort: () => ReasoningEffortProfile
  readonly getHarness: () => DecoderHarnessProfile
  readonly getReducedMotion: () => boolean
  readonly getVerboseTranscript?: (() => boolean) | undefined
  readonly getShowThinking?: (() => boolean) | undefined
  readonly getCopyOnSelect?: (() => boolean) | undefined
  readonly getCollapsedReadGroups?: (() => boolean) | undefined
  readonly getDiffContextLines?: (() => number) | undefined
  readonly getShowTokenSpeed?: (() => boolean) | undefined
  readonly getConnectedIdeId?: (() => string | undefined) | undefined
  readonly getPromptHistoryRecords?: (() => ReadonlyArray<PromptHistoryRecord>) | undefined
  readonly getWorkspaceFiles?: (() => ReadonlyArray<string>) | undefined
  readonly onConnectIde?: ((companion: DiscoveredIdeCompanion) => Promise<void> | void) | undefined
  readonly onDisconnectIde?: ((companionId: string) => Promise<void> | void) | undefined
  readonly onVoiceCommand?: ((rawArgs?: string) => void) | undefined
  readonly onOpenResumePicker?: (() => void) | undefined
  readonly onOpenThemePicker?: (() => void) | undefined
  readonly onOpenOutputStylePicker?: (() => void) | undefined
  readonly onOpenColorPicker?: (() => void) | undefined
  readonly onOpenRewindModal?: (() => void) | undefined
  readonly onOpenFileInEditor?: ((filePath: string) => Promise<boolean | void> | void) | undefined
  readonly onApplyModelSelection?: ((modelId: string, effort?: ReasoningEffortProfile) => void) | undefined
  readonly onApplyConfigChanges?:
    | ((
        changes: Partial<Record<ConfigModalSettingId | string, ConfigModalSettingValue | unknown>>,
        scope?: ConfigModalScope
      ) => void)
    | undefined
  readonly onUpdateChrome?: (() => void) | undefined
  readonly onNotice?: ((text: string) => void) | undefined
  readonly onInsertPrompt?: ((text: string, submit?: boolean) => void) | undefined
  readonly onRedraw?: (() => void) | undefined
}

export interface Wave3ModalDispatcher {
  readonly openModal: (
    modalId: string,
    options?: {
      readonly args?: string | undefined
      readonly payload?: unknown | undefined
      readonly initialTab?: ConfigModalTabId | undefined
      readonly scope?: ConfigModalScope | undefined
    }
  ) => boolean
  readonly openSafetyGuard: (
    guard:
      | "bypass-permissions"
      | "invalid-settings"
      | "mcp-multiselect"
      | "worktree-exit",
    payload?: unknown
  ) => boolean
}

/**
 * Pure, testable Wave 3 modal dispatcher mapping every `action.openModal` ID and
 * blocking safety guard onto `ChatAppModalCoordinator`.
 */
export function createWave3ModalDispatcher(deps: Wave3ModalDispatcherDeps): Wave3ModalDispatcher {
  const pushWithRedraw = <TState, TResult>(
    descriptor: ModalOverlayDescriptor<TState, TResult>,
    customRender?: ModalCustomRenderer | undefined
  ): void => {
    deps.modalCoordinator.pushDescriptor(descriptor, customRender)
    deps.onRedraw?.()
  }

  const openSafetyGuard: Wave3ModalDispatcher["openSafetyGuard"] = (guard, payload) => {
    const session = deps.getSession()
    if (guard === "bypass-permissions") {
      const { descriptor } = createBypassPermissionsDialogDescriptor({
        currentMode: session?.getPermissionMode() ?? "ask",
        cwd: deps.getCwd(),
        onResolve: (res) => {
          if (res.confirmed) {
            session?.setPermissionMode("bypassPermissions")
            deps.onUpdateChrome?.()
            deps.onNotice?.("Permission mode set to bypassPermissions.")
          }
          deps.onRedraw?.()
        }
      })
      pushWithRedraw(descriptor)
      return true
    }
    if (guard === "invalid-settings") {
      const warnings =
        (Array.isArray(payload) ? payload : session?.getSettingsWarnings()) ?? []
      const { descriptor } = createInvalidSettingsDialogDescriptor({
        warnings: warnings as ReadonlyArray<import("../runtime/settingsCascade.ts").SettingsWarning>,
        onResolve: () => {
          deps.onRedraw?.()
        }
      })
      pushWithRedraw(descriptor)
      return true
    }
    if (guard === "mcp-multiselect") {
      const servers = deps.getMcpManager().listServers().map((s) => ({
        name: s.spec.name,
        transport: (s.spec.transport === "http" ? "http" : "stdio") as "stdio" | "http" | "sse",
        target: s.spec.command ?? s.spec.url ?? s.spec.name,
        sourcePath: s.spec.sources[0]?.filePath ?? deps.getCwd(),
        preselected: s.status === "connected"
      }))
      const { descriptor } = createMCPServerMultiselectDialogDescriptor({
        servers,
        configPath: path.join(deps.getCwd(), ".mcp.json"),
        onResolve: () => {
          deps.onRedraw?.()
        }
      })
      pushWithRedraw(descriptor)
      return true
    }
    if (guard === "worktree-exit") {
      const meta = (typeof payload === "object" && payload !== null
        ? (payload as {
            readonly branchName?: string | undefined
            readonly worktreePath?: string | undefined
            readonly statusLines?: ReadonlyArray<string> | undefined
          })
        : {})
      const { descriptor } = createWorktreeExitDialogDescriptor({
        branchLabel: meta.branchName ?? "worktree",
        worktreePath: meta.worktreePath ?? deps.getCwd(),
        statusLines: meta.statusLines ?? [],
        onResolve: () => {
          deps.onRedraw?.()
        }
      })
      pushWithRedraw(descriptor)
      return true
    }
    return false
  }

  const openModal: Wave3ModalDispatcher["openModal"] = (rawModalId, modalOpts = {}) => {
    const id = rawModalId.trim().toLowerCase()
    const session = deps.getSession()
    const mcpManager = deps.getMcpManager()
    const cwd = deps.getCwd()
    const homeDir = deps.getHomeDir?.()

    switch (id) {
      case "status":
      case "usage":
      case "config": {
        const ep = session?.getEndpoint()
        const stats = session?.getStats()
        const cachedInput = session?.getCachedInputTokens() ?? 0
        const cascadeSettings = session?.getSettingsCascade().settings
        const storedPrefs = readStoredPreferences(homeDir)
        const argLower = modalOpts.args?.trim().toLowerCase()
        const initialTab: ConfigModalTabId =
          modalOpts.initialTab ??
          (id === "status" || argLower === "status"
            ? "status"
            : id === "usage" || argLower === "usage"
              ? "usage"
              : "config")
        const rawNotifChannel = cascadeSettings?.["notificationChannel"]
        const notificationChannel: ConfigModalValues["notificationChannel"] =
          rawNotifChannel === "iterm2" ||
          rawNotifChannel === "kitty" ||
          rawNotifChannel === "ghostty" ||
          rawNotifChannel === "terminal_bell" ||
          rawNotifChannel === "disabled"
            ? rawNotifChannel
            : "auto"

        const { controller, descriptor } = createConfigModalDescriptor({
          initialTab,
          ...(modalOpts.scope ? { scope: modalOpts.scope } : {}),
          values: {
            theme: deps.getThemeName(),
            editorMode: deps.getEditorMode(),
            tuiScreenMode: deps.getScreenMode(),
            permissionMode:
              session?.getPermissionMode() ?? cascadeSettings?.permissionMode ?? "auto",
            reasoningEffort: session?.getReasoningEffort() ?? deps.getEffort(),
            decoderHarness: session?.getDecoderHarness() ?? deps.getHarness(),
            verboseTranscript:
              deps.getVerboseTranscript?.() ??
              Boolean(cascadeSettings?.verboseTranscript ?? cascadeSettings?.verbose ?? false),
            showThinking:
              deps.getShowThinking?.() ??
              (typeof cascadeSettings?.["showThinking"] === "boolean"
                ? cascadeSettings["showThinking"]
                : true),
            autoCompact:
              typeof cascadeSettings?.autoCompact === "boolean"
                ? cascadeSettings.autoCompact
                : true,
            autoCompactThresholdPct:
              typeof cascadeSettings?.autoCompactThresholdPct === "number"
                ? cascadeSettings.autoCompactThresholdPct
                : 80,
            copyOnSelect:
              deps.getCopyOnSelect?.() ??
              (typeof cascadeSettings?.["copyOnSelect"] === "boolean"
                ? cascadeSettings["copyOnSelect"]
                : true),
            mouseCapture:
              typeof cascadeSettings?.["mouseCapture"] === "boolean"
                ? cascadeSettings["mouseCapture"]
                : true,
            osc8Hyperlinks:
              typeof cascadeSettings?.["osc8Hyperlinks"] === "boolean"
                ? cascadeSettings["osc8Hyperlinks"]
                : true,
            desktopNotifications:
              typeof cascadeSettings?.["desktopNotifications"] === "boolean"
                ? cascadeSettings["desktopNotifications"]
                : true,
            notificationChannel,
            tabProgressBar:
              typeof cascadeSettings?.["tabProgressBar"] === "boolean"
                ? cascadeSettings["tabProgressBar"]
                : true,
            dynamicWindowTitle:
              typeof cascadeSettings?.["dynamicWindowTitle"] === "boolean"
                ? cascadeSettings["dynamicWindowTitle"]
                : true,
            reduceMotion: session?.getPrefersReducedMotion() ?? deps.getReducedMotion(),
            showTokenSpeed:
              deps.getShowTokenSpeed?.() ??
              (typeof cascadeSettings?.["showTokenSpeed"] === "boolean"
                ? cascadeSettings["showTokenSpeed"]
                : true),
            collapsedReadGroups:
              deps.getCollapsedReadGroups?.() ??
              (typeof cascadeSettings?.["collapsedReadGroups"] === "boolean"
                ? cascadeSettings["collapsedReadGroups"]
                : true),
            swarmSeeding:
              typeof storedPrefs?.swarmSeeding === "boolean"
                ? storedPrefs.swarmSeeding
                : typeof cascadeSettings?.["swarmSeeding"] === "boolean"
                  ? cascadeSettings["swarmSeeding"]
                  : false,
            diffContextLines:
              deps.getDiffContextLines?.() ??
              (typeof cascadeSettings?.["diffContextLines"] === "number"
                ? cascadeSettings["diffContextLines"]
                : 3),
            defaultSubagentModel:
              session?.getSubagentModel() ||
              cascadeSettings?.subagentModel ||
              storedPrefs?.subagentModel ||
              "inherit",
            statusLineCommand: extractStatusLineCommandFromSetting(cascadeSettings?.statusLine)
          },
          statusInfo: {
            version: PSIONIC_CODE_VERSION,
            sessionId: session?.getSessionId() ?? "session",
            model: ep?.model ?? "local/pq4a",
            provider: ep?.provider ?? "psionic-pq4a",
            endpoint: ep?.baseUrl ?? "http://127.0.0.1:8093/v1",
            cwd,
            permissionMode: session?.getPermissionMode() ?? "ask",
            mcpConnectedCount: mcpManager.listServers().filter((s) => s.status === "connected").length,
            mcpTotalCount: mcpManager.listServers().length,
            activeSkillsCount: session?.getSkills().length ?? 0,
            activePluginsCount: session?.getPluginLoadResult?.().plugins.length ?? 0,
            workspaceTrusted: session?.isWorkspaceTrusted()
          },
          usageInfo: {
            turns: stats?.turns ?? 0,
            toolCalls: 0,
            inputTokens: stats?.totalInputTokens ?? 0,
            outputTokens: stats?.totalOutputTokens ?? 0,
            cachedInputTokens: cachedInput,
            contextUsedTokens: session?.getEstimatedContextTokens(),
            contextWindowTokens: session?.getEffectiveContextWindowTokens(),
            sessionDurationMs: session?.getSessionDurationMs() ?? 0,
            models: ep
              ? [
                  {
                    model: ep.model,
                    provider: ep.provider,
                    inputTokens: stats?.totalInputTokens ?? 0,
                    outputTokens: stats?.totalOutputTokens ?? 0,
                    cachedInputTokens: cachedInput,
                    turns: stats?.turns ?? 0
                  }
                ]
              : []
          },
          onChange: () => {
            deps.onRedraw?.()
          },
          onResolve: (result) => {
            if (result.applied && Object.keys(result.changes).length > 0) {
              deps.onApplyConfigChanges?.(result.changes, result.scope)
            }
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) =>
          renderConfigModal(r, c, th, {
            controller,
            viewportWidth: Math.max(40, r.width - 6),
            viewportHeight: Math.max(10, r.height - 8)
          })
        )
        return true
      }

      case "model": {
        const models = session?.getCatalog() ?? []
        const ep = session?.getEndpoint()
        const { controller, descriptor } = createModelPickerModalDescriptor({
          models,
          activeModel: ep ? { id: ep.model, baseUrl: ep.baseUrl } : undefined,
          reasoningEffort: deps.getEffort(),
          onChange: () => {
            deps.onRedraw?.()
          },
          onResolve: (result) => {
            if (!result.cancelled && result.selectedModel) {
              deps.onApplyModelSelection?.(result.selectedModel.id, result.reasoningEffort)
            }
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) =>
          renderInteractivePicker(r, c, th, {
            state: controller.getState(),
            viewportWidth: Math.max(40, r.width - 6),
            viewportHeight: Math.max(10, r.height - 8),
            onSelectItem: (item) => {
              const opt = item.payload as { readonly id?: string } | undefined
              if (opt?.id) {
                deps.onApplyModelSelection?.(opt.id)
              }
            }
          })
        )
        return true
      }

      case "permissions": {
        const { controller, descriptor } = createPermissionsModalDescriptor({
          cwd,
          homeDir,
          currentMode: session?.getPermissionMode() ?? "ask",
          rules: session?.getPermissionRules() ?? [],
          additionalDirectories: session?.getAdditionalDirs() ?? [],
          onMutation: (mutation) => {
            const seam = session as unknown as ChatSessionRc09Seam | undefined
            if (mutation.kind === "set-mode" && mutation.mode) {
              session?.setPermissionMode(mutation.mode)
            } else if (mutation.kind === "add-rule" && mutation.rule) {
              session?.addPermissionRule(mutation.rule)
            } else if (mutation.kind === "edit-rule") {
              if (mutation.previousRule) {
                seam?.removePermissionRule?.(mutation.previousRule)
              }
              if (mutation.rule) {
                session?.addPermissionRule(mutation.rule)
              }
              if (!seam?.removePermissionRule && mutation.scope && mutation.scope !== "session") {
                session?.reloadSettingsCascade()
              }
            } else if (mutation.kind === "delete-rule" && mutation.rule) {
              if (seam?.removePermissionRule) {
                seam.removePermissionRule(mutation.rule)
              } else if (mutation.scope && mutation.scope !== "session") {
                session?.reloadSettingsCascade()
              }
            } else if (mutation.kind === "add-dir" && mutation.directory) {
              session?.addDirectory(mutation.directory)
            } else if (mutation.kind === "remove-dir" && mutation.directory) {
              seam?.removeDirectory?.(mutation.directory)
            }
            deps.onUpdateChrome?.()
            deps.onRedraw?.()
          },
          onChange: () => {
            deps.onRedraw?.()
          },
          onResolve: () => {
            deps.onUpdateChrome?.()
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) =>
          renderPermissionsModal(r, c, th, {
            controller,
            viewportWidth: Math.max(40, r.width - 6),
            viewportHeight: Math.max(10, r.height - 8)
          })
        )
        return true
      }

      case "tasks": {
        const runtime = session?.getTaskRuntime()
        const entries = (runtime?.listTasks() ?? []).map((task) => taskStateToModalEntry(task))
        const { controller, descriptor } = createTasksModalDescriptor({
          entries,
          onKillTask: (entry) => {
            if (runtime) {
              void Effect.runPromise(runtime.stopTask(entry.id))
                .then(() => {
                  controller.refresh()
                  deps.onUpdateChrome?.()
                  deps.onRedraw?.()
                })
                .catch(() => {})
            }
          },
          onRefreshEntries: () =>
            (runtime?.listTasks() ?? []).map((task) => taskStateToModalEntry(task)),
          onChange: () => {
            deps.onRedraw?.()
          },
          onResolve: () => {
            deps.onUpdateChrome?.()
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) =>
          renderTasksModal(r, c, th, {
            controller,
            viewportWidth: Math.max(40, r.width - 6),
            viewportHeight: Math.max(10, r.height - 8)
          })
        )
        return true
      }

      case "diff": {
        const runGitDiff = (gitArgs: ReadonlyArray<string>): string => {
          try {
            return execFileSync("git", gitArgs, {
              cwd,
              encoding: "utf8",
              timeout: 3_000,
              stdio: ["ignore", "pipe", "pipe"]
            })
          } catch {
            return ""
          }
        }
        const uncommittedFiles = parseGitDiffIntoFileEntries(runGitDiff(["diff"]))
        const stagedFiles = parseGitDiffIntoFileEntries(runGitDiff(["diff", "--cached"]))
        const preferStaged = Boolean(modalOpts.args?.toLowerCase().includes("staged"))
        const { controller, descriptor } = createDiffModalDescriptor({
          sources: [
            {
              id: "uncommitted",
              label: "Uncommitted",
              kind: "uncommitted",
              files: uncommittedFiles
            },
            {
              id: "staged",
              label: "Staged",
              kind: "staged",
              files: stagedFiles
            }
          ],
          initialSourceId: preferStaged ? "staged" : "uncommitted",
          onChange: () => {
            deps.onRedraw?.()
          },
          onResolve: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) =>
          renderDiffModal(r, c, th, {
            controller,
            viewportWidth: Math.max(40, r.width - 6),
            viewportHeight: Math.max(10, r.height - 8)
          })
        )
        return true
      }

      case "copy": {
        const history = session?.getExportHistory() ?? []
        const entries = extractCopyableEntries(history)
        const { controller, descriptor } = createCopyPickerModalDescriptor({
          entries,
          onChange: () => {
            deps.onRedraw?.()
          },
          onResolve: (result) => {
            if (result.copied && result.entry) {
              deps.onNotice?.(`Copied ${result.entry.content.length} chars to clipboard.`)
            }
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor, (r, c, th) =>
          renderCopyPickerModal(r, c, th, {
            controller,
            viewportWidth: Math.max(40, r.width - 6),
            viewportHeight: Math.max(10, r.height - 8)
          })
        )
        return true
      }

      case "resume": {
        if (deps.onOpenResumePicker) {
          deps.onOpenResumePicker()
          return true
        }
        return false
      }

      case "context": {
        const report = session?.getContextBreakdown()
        const { descriptor } = createContextModalDescriptor({
          report,
          onRefresh: () =>
            session?.getContextBreakdown() ??
            report ?? {
              contextWindowTokens: 128_000,
              usedTokens: 0,
              usedPercent: 0,
              freeTokens: 128_000,
              autocompactThresholdTokens: 102_400,
              untilAutocompactTokens: 102_400,
              gridCols: 10,
              gridRows: 10,
              grid: [],
              categories: [],
              advisories: []
            },
          onChange: () => {
            deps.onRedraw?.()
          },
          onClose: (res) => {
            if (res.action === "compact") {
              deps.onInsertPrompt?.("/compact", true)
            } else if (res.action === "open-mcp") {
              openModal("mcp")
              return
            }
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "doctor": {
        const cached = session?.getLastDoctorReport() ?? {
          ok: true,
          version: PSIONIC_CODE_VERSION,
          cwd,
          generatedAt: new Date().toISOString(),
          durationMs: 0,
          counts: { pass: 0, warn: 0, fail: 0, total: 0 },
          checks: []
        }
        const { controller, descriptor } = createDoctorModalDescriptor({
          initialReport: cached,
          runChecks: async () => {
            if (session) {
              const res = await session.runDoctorDiagnostics()
              return res.report
            }
            const { runDoctorChecks } = await import("../modes/doctorCli.ts")
            return runDoctorChecks({ cwd })
          },
          onChange: () => {
            deps.onRedraw?.()
          },
          onClose: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        if (cached.checks.length === 0) {
          void controller.rerun().catch(() => {})
        }
        return true
      }

      case "shortcuts": {
        const { descriptor } = createShortcutOverlayDescriptor({
          dispatcher: deps.getKeymapDispatcher(),
          onChange: () => {
            deps.onRedraw?.()
          },
          onClose: (res) => {
            if (res.action === "open-help") {
              openModal("help")
              return
            }
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "keybindings": {
        const kbPath = resolveKeybindingsFilePath(homeDir)
        const argLower = modalOpts.args?.trim().toLowerCase()
        if (argLower === "edit" && deps.onOpenFileInEditor) {
          try {
            if (!fs.existsSync(kbPath)) {
              fs.mkdirSync(path.dirname(kbPath), { recursive: true, mode: 0o700 })
              fs.writeFileSync(kbPath, getDefaultKeybindingsTemplate(), {
                encoding: "utf8",
                mode: 0o600
              })
            }
          } catch {
            // Best-effort template creation before launching $EDITOR
          }
          void Promise.resolve(deps.onOpenFileInEditor(kbPath))
            .then(() => {
              deps.getKeymapDispatcher().reloadKeybindings()
              deps.onRedraw?.()
            })
            .catch(() => {})
          return true
        }
        const { descriptor } = createHelpModalDescriptor({
          initialTab: "general",
          dispatcher: deps.getKeymapDispatcher(),
          keybindingsPath: kbPath,
          commands: session ? session.getCommandRegistry().listDescriptors() : [],
          skills: session?.getSkills() ?? [],
          onChange: () => {
            deps.onRedraw?.()
          },
          onClose: (res) => {
            if (res.action === "run-command" && res.commandName) {
              deps.onInsertPrompt?.(`/${res.commandName.replace(/^\/+/, "")}`, false)
            }
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "plan": {
        const planStore = session?.getPlanStore()
        const planState = planStore?.reloadFromDisk()
        const planPath =
          planState?.planPath ??
          resolvePlanFilePath({
            sessionId: session?.getSessionId() ?? "session",
            homeDir
          })
        const argLower = modalOpts.args?.trim().toLowerCase()
        if (argLower === "open" && deps.onOpenFileInEditor) {
          try {
            fs.mkdirSync(path.dirname(planPath), { recursive: true })
            if (!fs.existsSync(planPath)) {
              fs.writeFileSync(planPath, planState?.content ?? "# Plan\n\n", "utf8")
            }
          } catch {
            // Best-effort plan file initialization
          }
          void Promise.resolve(deps.onOpenFileInEditor(planPath))
            .then(() => {
              planStore?.reloadFromDisk()
              deps.onUpdateChrome?.()
              deps.onRedraw?.()
            })
            .catch(() => {})
          return true
        }
        const planContent =
          planState && planState.content.trim().length > 0
            ? planState.content
            : "# Plan\n\n(No active plan drafted yet. Run `/plan <task>` to draft a plan.)"
        const { descriptor } = createPlanApprovalModalDescriptor({
          request: {
            sessionId: session?.getSessionId() ?? "session",
            planPath,
            planContent,
            allowedPrompts: planState?.allowedPrompts ?? [],
            revisionCount: planState?.revisionCount ?? 0
          },
          onOpenInEditor: deps.onOpenFileInEditor
            ? async (targetPath, currentContent) => {
                try {
                  fs.mkdirSync(path.dirname(targetPath), { recursive: true })
                  if (!fs.existsSync(targetPath)) {
                    fs.writeFileSync(targetPath, currentContent, "utf8")
                  }
                } catch {
                  // ignore
                }
                await deps.onOpenFileInEditor?.(targetPath)
                try {
                  return planStore?.reloadFromDisk().content ?? fs.readFileSync(targetPath, "utf8")
                } catch {
                  return undefined
                }
              }
            : undefined,
          onChange: () => {
            deps.onRedraw?.()
          },
          onResolve: (decision) => {
            if (decision.approved && session) {
              if (decision.nextPermissionMode) {
                session.setPermissionMode(decision.nextPermissionMode)
              }
              deps.onUpdateChrome?.()
            }
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "help": {
        const { descriptor } = createHelpModalDescriptor({
          dispatcher: deps.getKeymapDispatcher(),
          commands: session ? session.getCommandRegistry().listDescriptors() : [],
          skills: session?.getSkills() ?? [],
          onChange: () => {
            deps.onRedraw?.()
          },
          onClose: (res) => {
            if (res.action === "run-command" && res.commandName) {
              deps.onInsertPrompt?.(`/${res.commandName.replace(/^\/+/, "")}`, false)
            }
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "btw": {
        const runner = session
          ? createBtwStreamRunner((q, opts) =>
              session.runEphemeralSideQuery(q, { signal: opts?.signal })
            )
          : async () => "No active session connected for /btw side query."
        const { descriptor } = createBtwModalDescriptor({
          initialQuestion: modalOpts.args?.trim() || undefined,
          runQuery: runner,
          onChange: () => {
            deps.onRedraw?.()
          },
          onClose: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "mcp": {
        const { descriptor } = createMcpManagerModalDescriptor({
          manager: mcpManager,
          cwd,
          homeDir,
          onChange: () => {
            deps.onRedraw?.()
          },
          onClose: () => {
            deps.onUpdateChrome?.()
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "plugin":
      case "plugins": {
        const loaded = session?.getPluginLoadResult?.()
        const emptyDisabled = new Set<string>()
        const installed = (loaded?.plugins ?? []).map((b) =>
          loadedBundleToInstalledItem(b, emptyDisabled)
        )
        const { descriptor } = createPluginsModalDescriptor({
          installed,
          errors: loaded?.rejected ?? [],
          onReloadPlugins: () => {
            session?.reloadPlugins()
            deps.onUpdateChrome?.()
            deps.onRedraw?.()
          },
          onClose: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "hooks": {
        const { controller, descriptor } = createHooksModalDescriptor({
          hooks: session?.getHookRunner?.().getSnapshot() ?? [],
          cwd,
          sessionId: session?.getSessionId(),
          onAddHook: (added) => {
            persistHooksToSettingsByScope(controller.getState().hooks, {
              cwd,
              homeDir,
              touchedSource: added.source
            })
            session?.reloadHooks()
            session?.reloadSettingsCascade()
            deps.onRedraw?.()
          },
          onUpdateHook: (_idx, updated) => {
            persistHooksToSettingsByScope(controller.getState().hooks, {
              cwd,
              homeDir,
              touchedSource: updated.source
            })
            session?.reloadHooks()
            session?.reloadSettingsCascade()
            deps.onRedraw?.()
          },
          onDeleteHook: (_idx, removed) => {
            persistHooksToSettingsByScope(controller.getState().hooks, {
              cwd,
              homeDir,
              touchedSource: removed.source
            })
            session?.reloadHooks()
            session?.reloadSettingsCascade()
            deps.onRedraw?.()
          },
          onClose: (result) => {
            if (result?.changed) {
              persistHooksToSettingsByScope(result.hooks, { cwd, homeDir })
              session?.reloadHooks()
              session?.reloadSettingsCascade()
            }
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "agents": {
        const seam = session as unknown as ChatSessionRc09Seam | undefined
        const { descriptor } = createAgentsModalDescriptor({
          customProfiles: session?.getCustomAgentProfiles?.() ?? [],
          cwd,
          homeDir,
          onCreateAgent: (payload) => {
            const targetPath = isSafeCustomAgentMarkdownPath(payload.filePath, cwd, homeDir)
              ? path.resolve(payload.filePath)
              : payload.scope === "user" && homeDir
                ? path.join(homeDir, ".openagents", "psionic-code", "agents", `${payload.name}.md`)
                : path.join(cwd, ".psionic", "agents", `${payload.name}.md`)
            try {
              fs.mkdirSync(path.dirname(targetPath), { recursive: true })
              fs.writeFileSync(targetPath, payload.markdown, { encoding: "utf8", mode: 0o600 })
              seam?.reloadCustomAgentProfiles?.()
              deps.onNotice?.(`Created custom agent '${payload.name}' (${targetPath}).`)
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              deps.onNotice?.(`Failed to write agent '${payload.name}': ${msg}`)
            }
            deps.onRedraw?.()
          },
          onDeleteAgent: (profile) => {
            if (
              profile.tier !== "managed" &&
              profile.tier !== "plugin" &&
              isSafeCustomAgentMarkdownPath(profile.filePath, cwd, homeDir)
            ) {
              try {
                if (fs.existsSync(profile.filePath)) {
                  fs.unlinkSync(profile.filePath)
                }
              } catch {
                // ignore unlink failure
              }
            }
            seam?.reloadCustomAgentProfiles?.()
            deps.onRedraw?.()
          },
          onClose: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "skills": {
        const items = (session?.getSkills() ?? []).map((entry) => discoveredSkillToModalItem(entry))
        const { descriptor } = createSkillsModalDescriptor({
          skills: items,
          onInvoke: (skill, args) => {
            const suffix = args.trim().length > 0 ? ` ${args.trim()}` : " "
            deps.onInsertPrompt?.(`/${skill.name.replace(/^\/+/, "")}${suffix}`, false)
          },
          onClose: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "memory": {
        const { descriptor } = createMemoryModalDescriptor({
          cwd,
          homeDir,
          instructionFiles: session?.getWorkspaceInstructionFiles(),
          autoMemoryEnabled: session?.getSettingsCascade().settings.autoMemory !== false,
          onOpenInEditor: (entry) => {
            if (deps.onOpenFileInEditor) {
              void deps.onOpenFileInEditor(entry.filePath)
            }
          },
          onToggleAutoMemory: (enabled) => {
            persistSettingsPatchToScope({ autoMemory: enabled }, "userSettings", { cwd, homeDir })
            session?.reloadSettingsCascade()
            deps.onRedraw?.()
          },
          onReload: () => {
            session?.reloadSettingsCascade()
            deps.onRedraw?.()
          },
          onClose: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "sandbox": {
        const { descriptor } = createSandboxModalDescriptor({
          hostShellSandboxEnabled: session?.isHostShellSandboxEnabled() ?? false,
          cwd,
          onToggleSandbox: (enabled) => {
            session?.setHostShellSandboxEnabled(enabled)
            deps.onUpdateChrome?.()
          },
          onClose: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "team": {
        const teamMgr = session?.getTeamManager?.()
        const dagTasks = session?.getTaskDagStore().list() ?? []
        const ep = session?.getEndpoint()
        const stats = session?.getStats()
        const countUnreadSafe = (agentId: string): number => {
          if (!teamMgr) return 0
          try {
            return teamMgr.mailbox.readInboxSync(agentId, {
              teamId: teamMgr.teamId,
              unreadOnly: true
            }).length
          } catch {
            return 0
          }
        }
        const members: Array<import("./modals/teamModal.ts").TeamMemberView> = []
        const seenMemberIds = new Set<string>()
        if (session) {
          const leaderId = teamMgr?.leaderId ?? session.getAgentId()
          seenMemberIds.add(leaderId)
          members.push({
            id: leaderId,
            name: "leader",
            role: session.isCoordinatorMode() ? "coordinator" : "leader",
            kind: "leader",
            status: session.hasActiveTurn() ? "running" : "idle",
            model: ep?.model ?? "local/pq4a",
            turnCount: stats?.turns ?? 0,
            toolCount: 0,
            tokenCount: (stats?.totalInputTokens ?? 0) + (stats?.totalOutputTokens ?? 0),
            unreadMessages: countUnreadSafe(leaderId)
          })
        }
        for (const tm of teamMgr?.listTeammates() ?? []) {
          seenMemberIds.add(tm.id)
          members.push({
            id: tm.id,
            name: tm.name,
            role: tm.role,
            kind: "teammate",
            status: tm.status,
            model: tm.model,
            turnCount: tm.turnCount,
            toolCount: 0,
            tokenCount: 0,
            unreadMessages: countUnreadSafe(tm.id),
            worktreePath: tm.worktreePath
          })
        }
        for (const sub of session?.getSubagentRegistry().listAll() ?? []) {
          if (seenMemberIds.has(sub.id)) continue
          seenMemberIds.add(sub.id)
          members.push({
            id: sub.id,
            name: sub.description || sub.id,
            role: sub.subagentType,
            kind: "subagent",
            status:
              sub.status === "running"
                ? "running"
                : sub.status === "failed"
                  ? "failed"
                  : sub.status === "stopped"
                    ? "stopped"
                    : "completed",
            model: sub.model,
            turnCount: 1,
            toolCount: sub.toolCount,
            tokenCount: sub.tokenCount,
            unreadMessages: countUnreadSafe(sub.id),
            worktreePath: sub.worktreePath
          })
        }
        const mailboxMessages: Array<MailboxMessage> = []
        const seenMsgIds = new Set<string>()
        if (teamMgr) {
          for (const member of members) {
            try {
              const msgs = teamMgr.mailbox.readInboxSync(member.id, { teamId: teamMgr.teamId })
              for (const m of msgs) {
                if (!seenMsgIds.has(m.id)) {
                  seenMsgIds.add(m.id)
                  mailboxMessages.push(m)
                }
              }
            } catch {
              // ignore unreadable inbox
            }
          }
        }
        const { descriptor } = createTeamModalDescriptor({
          teamName: teamMgr?.teamId ?? session?.getSessionId() ?? "default",
          members,
          mailboxMessages,
          tasks: dagTasks.map((t) => ({
            id: t.id,
            title: t.subject,
            status:
              t.status === "completed"
                ? "completed"
                : t.status === "in_progress"
                  ? "in_progress"
                  : "pending",
            owner: t.owner
          })),
          onStopMember: (memberId) => {
            session?.getSubagentRegistry().stopOrDismiss(memberId)
            deps.onUpdateChrome?.()
            deps.onRedraw?.()
          },
          onStopTask: (taskId) => {
            if (session) {
              void session
                .getTaskDagStore()
                .update({ taskId, status: "deleted" })
                .then(() => {
                  deps.onRedraw?.()
                })
                .catch(() => {})
            }
            deps.onRedraw?.()
          },
          onClose: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "export": {
        const ep = session?.getEndpoint()
        const stats = session?.getExportStats()
        const { descriptor } = createExportModalDescriptor({
          sessionId: session?.getSessionId() ?? "session",
          cwd,
          homeDir,
          model: ep?.model ?? "local/pq4a",
          provider: ep?.provider,
          history: session?.getExportHistory() ?? [],
          startedAt: session?.getStartedAt(),
          totalInputTokens: stats?.totalInputTokens,
          totalOutputTokens: stats?.totalOutputTokens,
          subagents: session?.getSubagentRegistry().listAll(),
          onExport: (res) => {
            if (res.destination === "clipboard" && res.content) {
              copyToClipboardUnified(res.content)
              deps.onNotice?.("Copied exported session to clipboard.")
            } else if (res.destination === "file" && res.content && res.filePath) {
              try {
                const resolvedPath = path.resolve(cwd, res.filePath)
                fs.mkdirSync(path.dirname(resolvedPath), { recursive: true })
                fs.writeFileSync(resolvedPath, res.content, "utf8")
                deps.onNotice?.(`Exported session to ${resolvedPath}.`)
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(errorToString(err))
                deps.onNotice?.(`Export failed: ${msg}`)
              }
            }
          },
          onClose: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "voice": {
        deps.onVoiceCommand?.(modalOpts.args)
        return true
      }

      case "ide": {
        const discovery = discoverIdeCompanions({ cwd, homeDir })
        const { descriptor } = createIdePickerModalDescriptor({
          initialDiscovery: discovery,
          discoveryOptions: { cwd, homeDir },
          connectedIdeId: deps.getConnectedIdeId?.(),
          onConnect: deps.onConnectIde,
          onDisconnect: deps.onDisconnectIde,
          onChange: () => {
            deps.onRedraw?.()
          },
          onClose: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor)
        return true
      }

      case "stats": {
        const controller = new StatsModalController({
          aggregateOptions: { homeDir },
          onChange: () => {
            deps.onRedraw?.()
          },
          onClose: () => {
            deps.onRedraw?.()
          }
        })
        const descriptor = controller.toOverlayDescriptor()
        pushWithRedraw(descriptor, (r, c, th) => {
          for (const child of [...c.getChildren()]) {
            c.remove(child)
          }
          const mounted = mountStatsModal(r, controller, th)
          c.add(mounted.root)
        })
        return true
      }

      case "terminal-setup": {
        const controller = new TerminalSetupModalController({
          onChange: () => {
            deps.onRedraw?.()
          },
          onClose: () => {
            deps.onRedraw?.()
          }
        })
        const descriptor = controller.toOverlayDescriptor()
        pushWithRedraw(descriptor, (r, c, th) => {
          for (const child of [...c.getChildren()]) {
            c.remove(child)
          }
          const mounted = mountTerminalSetupModal(r, controller, th)
          c.add(mounted.root)
        })
        return true
      }

      case "search": {
        const savedSessions = listSavedSessions({ cwd, homeDir, limit: 50 }).map((s) => ({
          id: s.sessionId,
          title: s.firstPrompt || s.sessionId,
          summary: `${s.turns} turn${s.turns === 1 ? "" : "s"} · ${s.model}`,
          updatedAt: s.updatedAt,
          turnCount: s.turns
        }))
        const mcpPrompts = mcpManager
          .listServers()
          .filter((s) => s.status === "connected" && s.prompts && s.prompts.length > 0)
          .flatMap((s) =>
            (s.prompts ?? []).map((p) => ({
              server: s.spec.name,
              name: p.name,
              description: p.description,
              arguments: p.arguments
            }))
          )
        const controller = createGlobalSearchModal({
          commands: session
            ? session.getCommandRegistry().listDescriptors().map((desc) => ({
                name: desc.name,
                description: desc.description,
                argsHint: desc.argumentHint
              }))
            : [],
          files: deps.getWorkspaceFiles?.() ?? [],
          sessions: savedSessions,
          skills: session?.getSkills() ?? [],
          mcpPrompts,
          initialQuery: modalOpts.args ?? "",
          onSelect: (item) => {
            if (item.category === "commands") {
              deps.onInsertPrompt?.(`/${item.title.replace(/^\/+/, "")}`, false)
            } else if (item.category === "files") {
              deps.onInsertPrompt?.(`@${item.title.replace(/^@+/, "")} `, false)
            } else if (item.category === "skills") {
              deps.onInsertPrompt?.(`/${item.title.replace(/^\/+/, "")} `, false)
            } else if (item.category === "sessions") {
              deps.onInsertPrompt?.(`/resume ${item.id}`, true)
            } else if (item.category === "mcp") {
              deps.onInsertPrompt?.(`/${item.title.replace(/^\/+/, "")} `, false)
            }
          },
          onChange: () => {
            deps.onRedraw?.()
          },
          onClose: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(controller.toOverlayDescriptor())
        return true
      }

      case "history-search": {
        const records = deps.getPromptHistoryRecords?.() ?? []
        const controller = createHistorySearchModal({
          records,
          initialQuery: modalOpts.args ?? "",
          onAccept: (res) => {
            deps.onInsertPrompt?.(res.text, res.acceptMode === "submit")
          },
          onChange: () => {
            deps.onRedraw?.()
          },
          onClose: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(controller.toOverlayDescriptor())
        return true
      }

      case "theme": {
        deps.onOpenThemePicker?.()
        return Boolean(deps.onOpenThemePicker)
      }

      case "output-style": {
        if (deps.onOpenOutputStylePicker) {
          deps.onOpenOutputStylePicker()
          return true
        }
        const styles = session?.getOutputStyles() ?? []
        const activeStyle = session?.getActiveOutputStyle() ?? "default"
        const pickerItems: ReadonlyArray<InteractivePickerItem<string>> = styles.map((s) => ({
          id: s.name,
          title: s.name,
          subtitle: s.description || "Output style",
          badge: s.source,
          active: s.name.toLowerCase() === activeStyle.toLowerCase(),
          previewLines: [
            s.description || `Output style '${s.name}'`,
            ...(s.instructions ? s.instructions.split(/\r?\n/).slice(0, 5) : [])
          ],
          searchText: `${s.name} ${s.description} ${s.source}`,
          payload: s.name
        }))
        const { descriptor, customRender } = createSearchablePickerModalDescriptor({
          id: "output-style-picker",
          title: "Output Style",
          items: pickerItems,
          initialSelectedId: activeStyle,
          onSelect: (chosenName) => {
            if (session) {
              const res = session.setOutputStyle(chosenName)
              deps.onNotice?.(res.message)
              deps.onUpdateChrome?.()
            }
            deps.onRedraw?.()
          },
          onCancel: () => {
            deps.onRedraw?.()
          },
          onChange: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor, customRender)
        return true
      }

      case "color": {
        if (deps.onOpenColorPicker) {
          deps.onOpenColorPicker()
          return true
        }
        const currentColor = session?.getSessionColor() ?? "default"
        const pickerItems: ReadonlyArray<InteractivePickerItem<SessionAccentColor>> =
          ALLOWED_SESSION_COLORS.map((colorName) => ({
            id: colorName,
            title: colorName,
            subtitle:
              colorName === "default"
                ? "Default Psionic composer border"
                : `Tint composer border with ${colorName} accent`,
            active: colorName === currentColor,
            previewLines: [
              `Session accent color: ${colorName}`,
              colorName === "default"
                ? "Uses standard Psionic theme prompt border."
                : "Highlights the composer border to distinguish parallel terminal sessions."
            ],
            searchText: `color ${colorName} accent border`,
            payload: colorName
          }))
        const { descriptor, customRender } = createSearchablePickerModalDescriptor({
          id: "session-color-picker",
          title: "Session Accent Color",
          items: pickerItems,
          initialSelectedId: currentColor,
          onSelect: (chosenColor) => {
            session?.setSessionColor(chosenColor)
            deps.onNotice?.(`Session accent color switched to '${chosenColor}'.`)
            deps.onUpdateChrome?.()
            deps.onRedraw?.()
          },
          onCancel: () => {
            deps.onRedraw?.()
          },
          onChange: () => {
            deps.onRedraw?.()
          }
        })
        pushWithRedraw(descriptor, customRender)
        return true
      }

      case "rewind": {
        deps.onOpenRewindModal?.()
        return Boolean(deps.onOpenRewindModal)
      }

      case "bypass-permissions":
      case "invalid-settings":
      case "mcp-multiselect":
      case "worktree-exit":
        return openSafetyGuard(id, modalOpts.payload)

      default:
        return false
    }
  }

  return { openModal, openSafetyGuard }
}

function errorToString(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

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
  const terminalColorDepth = detectTerminalColorDepth(process.env)
  const resolvedTheme = resolveThemePreset(activeThemePreference)
  let theme =
    options.theme ?? clampThemeToColorDepth(resolvedTheme.tokens, terminalColorDepth)
  let activeThemeName: ThemePresetName = resolvedTheme.name
  let activeMode: ExecutionMode = cloudCapabilities.cloudEnabled
    ? (options.mode ?? initialSavedPrefs?.mode ?? "auto")
    : "local"
  let editorMode: EditorMode = initialSavedPrefs?.editorMode ?? "normal"
  const canonicalInitialTuiScreenMode =
    options.tuiScreenMode ?? resolvePreferenceTuiScreenMode(initialSavedPrefs) ?? "fullscreen"
  let screenModePref: ScreenModePreference = tuiScreenModeToLegacyScreenMode(
    canonicalInitialTuiScreenMode
  )
  let vimState: VimState = createVimState({ mode: "insert" })
  const pasteRegistry = new PasteRegistry()
  const imageRegistry = new ImageAttachmentRegistry()
  const promptStash = new PromptStash()
  const killRing = new ComposerKillRing()
  const undoStack = new ComposerUndoStack({ debounceMs: DEFAULT_UNDO_DEBOUNCE_MS })
  const reverseSearch = new ReverseHistorySearch()
  const transcriptSearch = new TranscriptSearchController()
  const keymapDispatcher = new KeymapDispatcher()
  const doubleEscDetector = new DoubleEscDetector()
  const toastQueue = new ToastQueueController()
  const stalledRetryTracker = new StalledRetryTracker()
  let effectiveReducedMotion = resolveEffectiveReducedMotion(
    options.prefersReducedMotion,
    process.env
  )
  const blinkController = new BlinkingIndicatorController({
    prefersReducedMotion: effectiveReducedMotion
  })
  const voiceHud = new VoiceWaveformHudController({
    prefersReducedMotion: effectiveReducedMotion
  })
  const localSttClient = new LocalMetalSttClient()
  let activeIdeClient: IdeBridgeClient | undefined
  let activeIdeCompanionId: string | undefined
  let statusLineController: StatusLineController | undefined
  let voiceController: PushToTalkController | undefined
  let ghostController: GhostSuggestionController | undefined
  let verboseTranscript = Boolean(options.verbose)
  let copyOnSelectEnabled = true
  let collapsedReadGroupsEnabled = true
  let diffContextLinesSetting = 3
  let showTokenSpeedSetting = true
  let activeComposerMode: ComposerMode = "prompt"
  let cachedGitBranch: string | undefined
  let currentStickyPrompt = ""
  let unseenTranscriptCount = 0
  let isFollowingTranscriptBottom = true
  let activeTurnLiveTools: ChatAppToolStreamManager | undefined
  let activeTurnReceivedFirstToken = false
  let activeTurnStreamTokens = 0
  let lastSubmittedPromptSnapshot:
    | {
        readonly expanded: string
        readonly raw: string
        readonly pastes: ReadonlyArray<StoredPasteEntry>
        readonly images: ReadonlyArray<ComposerImageAttachment>
      }
    | undefined
  const displayCwd = formatDisplayPath(process.cwd(), os.homedir())
  const workspaceTrustEnabled = isWorkspaceTrustFeatureEnabled()
  let trustGate = await resolveWorkspaceTrustGate(process.cwd(), {
    trustWorkspaceFlag: options.trustWorkspace,
    headless: false,
    workspaceTrustEnabled,
    promptForTrust:
      workspaceTrustEnabled && options.promptForWorkspaceTrust
        ? (req) => options.promptForWorkspaceTrust!({ cwd: req.cwd, canonicalPath: req.canonicalPath })
        : undefined
  })
  const workspaceFileIndex = new WorkspaceFileIndex(process.cwd())
  void workspaceFileIndex.warmAsync()
  const resolvedMcpOpts =
    (options.mcpConfigs && options.mcpConfigs.length > 0) || options.strictMcpConfig
      ? resolveMcpManagerConfigOptions({
          cwd: process.cwd(),
          mcpConfigs: options.mcpConfigs,
          strictMcpConfig: options.strictMcpConfig
        })
      : undefined
  const mcpManager = new McpManager({
    cwd: process.cwd(),
    trustedWorkspace: trustGate.trusted,
    ...(resolvedMcpOpts
      ? {
          ephemeralServers: resolvedMcpOpts.ephemeralServers,
          strictMcpConfig: resolvedMcpOpts.strictMcpConfig
        }
      : {})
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
    saveStoredPreferences({
      tuiScreenMode: options.tuiScreenMode,
      screenMode: tuiScreenModeToLegacyScreenMode(options.tuiScreenMode)
    })
  }
  let resolvedScreenMode: ResolvedTuiScreenMode = resolveTuiScreenMode({
    cliMode: options.tuiScreenMode,
    preferenceMode: resolvePreferenceTuiScreenMode(initialSavedPrefs),
    env: process.env,
    columns: process.stdout.isTTY ? process.stdout.columns : undefined
  })
  const keyboardProtocol = resolveKeyboardProtocolConfig(process.env)

  const stderrInterceptor = new StderrInterceptor()
  stderrInterceptor.install()
  let renderer: CliRenderer
  try {
    renderer = await createCliRenderer({
      screenMode: resolvedScreenMode.screenMode,
      ...(resolvedScreenMode.screenMode === "split-footer"
        ? {
            footerHeight: DEFAULT_SPLIT_FOOTER_HEIGHT,
            externalOutputMode: "capture-stdout" as const
          }
        : {}),
      backgroundColor: theme.surface.ground,
      exitOnCtrlC: false,
      useKittyKeyboard: keyboardProtocol.useKittyKeyboard
        ? { disambiguate: true, alternateKeys: true }
        : null,
      useMouse: shouldEnableMouseCapture()
    })
  } catch (err) {
    stderrInterceptor.dispose()
    throw err
  }

  if (keyboardProtocol.useModifyOtherKeys && process.stdout.isTTY) {
    try {
      process.stdout.write(MODIFY_OTHER_KEYS_ENABLE)
    } catch {
      // ignore non-writable stdout
    }
  }

  const terminalTitle = new TerminalTitleController({
    baseTitle: PSIONIC_CODE_NAME,
    setTitle: (title) => {
      try {
        renderer.setTerminalTitle(title)
      } catch {
        // ignore renderer title errors
      }
    }
  })
  const desktopNotifier = new DesktopNotifier({ onlyWhenBlurred: true })
  const tabProgress = new TabProgressController()
  terminalTitle.setState("idle")

  const emitToScrollbackIfSplitFooter = (createSnapshot: () => BoxRenderable): void => {
    if (
      resolvedScreenMode.screenMode !== "split-footer" ||
      renderer.screenMode !== "split-footer" ||
      renderer.externalOutputMode !== "capture-stdout"
    ) {
      return
    }
    try {
      renderer.writeToScrollback(() => ({
        root: createSnapshot(),
        startOnNewLine: true,
        trailingNewline: true
      }))
    } catch {
      // Ignore if terminal is transitioning or split-footer capture is inactive
    }
  }

  let terminalFocused = true
  let activeFlushScheduler: AdaptiveFlushScheduler | undefined
  renderer.on("focus", () => {
    terminalFocused = true
    activeFlushScheduler?.setTerminalFocused(true)
    terminalTitle.setFocused(true)
    desktopNotifier.setFocused(true)
  })
  renderer.on("blur", () => {
    terminalFocused = false
    activeFlushScheduler?.setTerminalFocused(false)
    terminalTitle.setFocused(false)
    desktopNotifier.setFocused(false)
    voiceController?.onBlur()
  })

  let syntaxStyle: SyntaxStyle = createPsionicSyntaxStyle(renderer.nativeScene, theme)
  let thinkingSyntaxStyle: SyntaxStyle = createPsionicThinkingSyntaxStyle(
    renderer.nativeScene,
    theme
  )
  const thinkingBlocks: Array<ThinkingBlockHandle> = []
  const nodeThinkingBlocks = new WeakMap<Renderable, Array<ThinkingBlockHandle>>()
  const registerThinkingBlock = (ownerNode: Renderable, block: ThinkingBlockHandle): void => {
    thinkingBlocks.push(block)
    let owned = nodeThinkingBlocks.get(ownerNode)
    if (!owned) {
      owned = []
      nodeThinkingBlocks.set(ownerNode, owned)
    }
    owned.push(block)
  }
  const disposeNodeThinkingBlocks = (ownerNode: Renderable): void => {
    const owned = nodeThinkingBlocks.get(ownerNode)
    if (!owned || owned.length === 0) return
    nodeThinkingBlocks.delete(ownerNode)
    const ownedSet = new Set(owned)
    for (const block of owned) {
      block.dispose()
    }
    for (let i = thinkingBlocks.length - 1; i >= 0; i -= 1) {
      const candidate = thinkingBlocks[i]
      if (!candidate || ownedSet.has(candidate) || candidate.box.isDestroyed) {
        thinkingBlocks.splice(i, 1)
      }
    }
  }
  const pruneDestroyedThinkingBlocks = (): void => {
    for (let i = thinkingBlocks.length - 1; i >= 0; i -= 1) {
      const candidate = thinkingBlocks[i]
      if (!candidate || candidate.box.isDestroyed) {
        candidate?.dispose()
        thinkingBlocks.splice(i, 1)
      }
    }
  }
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
  const promptHistory = new PromptHistoryController({ project: process.cwd() })

  const refreshGitBranchAsync = (): void => {
    try {
      execFile(
        "git",
        ["rev-parse", "--abbrev-ref", "HEAD"],
        { cwd: process.cwd(), timeout: 1_500 },
        (err, stdout) => {
          if (closing) return
          const next = !err ? stdout.trim() : ""
          const resolved = next.length > 0 && next !== "HEAD" ? next : undefined
          if (resolved !== cachedGitBranch) {
            cachedGitBranch = resolved
            updateChrome()
          }
        }
      )
    } catch {
      // Ignore missing git binary
    }
  }
  refreshGitBranchAsync()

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

  const modalOverlayBox = new BoxRenderable(renderer, {
    id: "psionic-modal-overlay",
    flexGrow: 1,
    width: "100%",
    flexDirection: "column",
    paddingLeft: 1,
    paddingRight: 1
  })

  const stickyPromptBar = new BoxRenderable(renderer, {
    id: "psionic-sticky-prompt",
    width: "100%",
    height: 0,
    visible: false,
    paddingLeft: 1,
    paddingRight: 1,
    backgroundColor: theme.surface.userMessage,
    flexDirection: "row",
    alignItems: "center"
  })
  const stickyPromptText = new TextRenderable(renderer, {
    id: "psionic-sticky-prompt-text",
    content: "",
    fg: theme.text.secondary,
    width: "100%",
    height: 1,
    truncate: true,
    selectable: false
  })
  stickyPromptBar.add(stickyPromptText)

  const jumpToBottomBar = new BoxRenderable(renderer, {
    id: "psionic-jump-bottom",
    width: "100%",
    height: 0,
    visible: false,
    paddingLeft: 1,
    paddingRight: 1,
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center"
  })
  const jumpToBottomText = new TextRenderable(renderer, {
    id: "psionic-jump-bottom-text",
    content: "",
    fg: theme.text.accent,
    height: 1,
    selectable: false
  })
  jumpToBottomBar.add(jumpToBottomText)

  const toastSlotBox = new BoxRenderable(renderer, {
    id: "psionic-toast-slot",
    width: "100%",
    height: 0,
    visible: false,
    flexDirection: "column"
  })

  const transcriptViewportBox = new BoxRenderable(renderer, {
    id: "psionic-transcript-viewport",
    flexGrow: 1,
    width: "100%",
    flexDirection: "column"
  })
  transcriptViewportBox.add(stickyPromptBar)
  transcriptViewportBox.add(scrollBox)
  transcriptViewportBox.add(jumpToBottomBar)

  viewportBox.add(transcriptViewportBox)

  const pushToast = (toast: ToastInput): string => toastQueue.push(toast).id

  const renderToastSlot = (snapshot: ToastQueueSnapshot): void => {
    if (closing) return
    for (const child of [...toastSlotBox.getChildren()]) {
      toastSlotBox.remove(child)
    }
    if (!snapshot.active) {
      toastSlotBox.visible = false
      toastSlotBox.height = 0
    } else {
      toastSlotBox.visible = true
      toastSlotBox.height = 1
      toastSlotBox.add(
        createToastRenderable(renderer, theme, snapshot.active, snapshot.queued.length)
      )
    }
    renderer.requestRender()
  }
  const unsubscribeToasts = toastQueue.subscribe(renderToastSlot)

  const syncScrollOverlays = (): void => {
    if (closing) return
    const cols = typeof renderer.width === "number" && renderer.width > 20 ? renderer.width : 100
    const showSticky = !isFollowingTranscriptBottom && currentStickyPrompt.length > 0
    if (showSticky) {
      stickyPromptText.content = formatStickyPromptText(currentStickyPrompt, cols)
      stickyPromptText.fg = theme.text.secondary
      stickyPromptBar.backgroundColor = theme.surface.userMessage
      stickyPromptBar.visible = true
      stickyPromptBar.height = 1
    } else {
      stickyPromptBar.visible = false
      stickyPromptBar.height = 0
    }

    const showJump = !isFollowingTranscriptBottom || !transcriptWindow.isFollowingTail()
    if (showJump) {
      jumpToBottomText.content = t`${bold(fg(theme.text.accent)(`[ ${formatJumpToBottomLabel(unseenTranscriptCount)} ]`))}`
      jumpToBottomBar.visible = true
      jumpToBottomBar.height = 1
    } else {
      unseenTranscriptCount = 0
      jumpToBottomBar.visible = false
      jumpToBottomBar.height = 0
    }
  }

  const jumpTranscriptToBottom = (): void => {
    transcriptWindow.jumpToBottom()
    scrollBox.scrollTop = Math.max(0, scrollBox.scrollHeight)
    isFollowingTranscriptBottom = true
    unseenTranscriptCount = 0
    syncScrollOverlays()
    renderer.requestRender()
  }

  stickyPromptBar.onMouseDown = () => {
    jumpTranscriptToBottom()
  }
  jumpToBottomBar.onMouseDown = () => {
    jumpTranscriptToBottom()
  }

  scrollBox.onMouseUp = (mouseEvent) => {
    if (renderer.hasSelection) {
      const selected = renderer.getSelection()?.getSelectedText() ?? ""
      if (selected.length > 0) return
    }
    const hitUrl = renderer.getLinkAt(mouseEvent.x, mouseEvent.y)
    if (!hitUrl) return
    const opened = openExternalLinkSafe(hitUrl)
    if (opened.ok && opened.url) {
      pushToast({
        key: "osc8-link",
        tier: "info",
        message:
          opened.action === "opened"
            ? `Opened ${opened.url}`
            : `Copied link ${opened.url}`,
        durationMs: 3_000
      })
    }
  }

  let transcriptItemSeq = 0
  const nextTranscriptItemId = (prefix: string): string => {
    transcriptItemSeq += 1
    return `${prefix}-${transcriptItemSeq}`
  }

  const transcriptWindow = new VirtualizedTranscriptWindow<Renderable>({
    maxMountedItems: options.maxMountedTranscriptItems,
    scrollViewport: {
      getScrollTop: () => scrollBox.scrollTop,
      setScrollTop: (nextTop) => {
        scrollBox.scrollTop = Math.max(0, nextTop)
      }
    },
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
        disposeNodeThinkingBlocks(node)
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
            truncate: true,
            selectable: false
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
    const distanceFromBottom = Math.max(
      0,
      scrollBox.scrollHeight - (scrollBox.scrollTop + viewportHeight)
    )
    const res = transcriptWindow.onScrollPosition({
      scrollTop: scrollBox.scrollTop,
      scrollHeight: scrollBox.scrollHeight,
      viewportHeight
    })
    isFollowingTranscriptBottom = distanceFromBottom <= 2 && transcriptWindow.isFollowingTail()
    if (isFollowingTranscriptBottom) {
      unseenTranscriptCount = 0
    }
    syncScrollOverlays()
    if (res.loadedEarlier > 0 || res.loadedLater > 0) {
      renderer.requestRender()
    }
  }
  scrollBox.verticalScrollBar.onChange = () => {
    checkTranscriptScrollVirtualization()
  }

  let lastAutoCopiedSelection = ""
  renderer.on("selection", (selection) => {
    if (closing || !copyOnSelectEnabled || !selection || selection.isDragging) return
    const text = selection.getSelectedText()
    if (text.length === 0 || text === lastAutoCopiedSelection) return
    lastAutoCopiedSelection = text
    const res = copyToClipboardUnified(text)
    if (res.ok) {
      pushToast({
        key: "clipboard-copy",
        tier: "info",
        dedupeMode: "replace",
        message: `Copied ${text.length} ${text.length === 1 ? "char" : "chars"} (${res.method})`,
        durationMs: 2_500
      })
    }
  })

  const modalCoordinator = createChatAppModalCoordinator({
    onChange: () => {
      if (closing) return
      syncActiveViewport()
      renderer.requestRender()
    }
  })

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
  let welcomeCardModelText: TextRenderable | undefined
  let welcomeCardEndpointText: TextRenderable | undefined

  const buildWelcomeHeaderNode = (): BoxRenderable => {
    const cols = typeof renderer.width === "number" && renderer.width > 0 ? renderer.width : 100
    const ep = session?.getEndpoint()
    if (!options.bare && cols >= 60) {
      const recent = listSavedSessions({ cwd: process.cwd(), limit: 3 })
      const notices = buildStartupStatusNotices({
        cwd: process.cwd(),
        homeDir: os.homedir(),
        invalidSettingsCount: session?.getSettingsWarnings().length ?? 0,
        untrustedWorkspaceWarning: trustGate.trusted ? undefined : trustGate.warning,
        failedMcpServers: mcpManager.listServers().filter((s) => s.status === "error").length,
        hostShellSandboxEnabled: session?.isHostShellSandboxEnabled() ?? false
      })
      const cardBox = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "column"
      })
      const renderedCard = renderWelcomeCard(
        renderer,
        cardBox,
        theme,
        {
          version: PSIONIC_CODE_VERSION,
          modelName: ep ? formatModelDisplayName(ep) : "Connecting…",
          endpointUrl: ep ? formatEndpointBackend(ep) : "local Psionic",
          reasoningEffort: activeEffort,
          cwd: process.cwd(),
          homeDir: os.homedir(),
          gitBranch: cachedGitBranch,
          recentSessions: recent,
          statusNotices: notices
        },
        cols
      )
      welcomeSubtitleText = undefined
      welcomeCardModelText = renderedCard.modelText
      welcomeCardEndpointText = renderedCard.endpointText
      return cardBox
    }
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
    welcomeCardModelText = undefined
    welcomeCardEndpointText = undefined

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
    height: 1,
    selectable: false
  })

  const initialSelectionColors = getThemeSelectionColors(theme)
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
    selectionBg: initialSelectionColors.selectionBg,
    selectionFg: initialSelectionColors.selectionFg,
    keyBindings: [...COMPOSER_KEY_BINDINGS]
  })

  const applyVimCursorStyle = (): void => {
    try {
      const style = editorMode === "vim" ? getVimCursorStyle(vimState.mode) : "line"
      renderer.setCursorStyle({ style, blinking: !effectiveReducedMotion })
    } catch {
      // ignore if renderer doesn't support DECSCUSR
    }
  }
  applyVimCursorStyle()

  const parkImeCursor = (): void => {
    try {
      const cols = typeof renderer.width === "number" && renderer.width > 4 ? renderer.width : 80
      const rows = typeof renderer.height === "number" && renderer.height > 4 ? renderer.height : 24
      const pos = computeImeCursorParkPosition({
        text: input.plainText,
        cursorOffset: input.cursorOffset,
        originCol: 4,
        originRow: Math.max(1, rows - 3),
        maxWidth: Math.max(10, cols - 6)
      })
      const cursorCapable = renderer as CliRenderer & {
        setCursorPosition?: ((col: number, row: number) => void) | undefined
      }
      cursorCapable.setCursorPosition?.(pos.col, pos.row)
    } catch {
      // Best-effort CJK IME physical cursor parking
    }
  }

  inputBox.add(promptGlyph)
  inputBox.add(input)
  inputBox.onMouseDown = () => {
    if (
      modalCoordinator.isOpen() ||
      resumePickerState ||
      activePickerState ||
      transcriptSearch.isActive()
    ) {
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

  const statusLineBox = new BoxRenderable(renderer, {
    id: "psionic-status-line",
    width: "100%",
    flexDirection: "row",
    paddingLeft: 2,
    paddingRight: 2
  })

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
  bottomDock.add(toastSlotBox)
  bottomDock.add(spinnerRow)
  bottomDock.add(approvalPanelBox)
  bottomDock.add(queueBarBox)
  bottomDock.add(autocompleteBox)
  bottomDock.add(inputBox)
  bottomDock.add(footerBar)
  bottomDock.add(statusLineBox)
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
    if (closing) return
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

  const collectAgentAutocompleteOptions = (): ReadonlyArray<AgentAutocompleteOption> =>
    buildAgentAutocompleteOptions(session?.getCustomAgentProfiles() ?? [])

  const collectMcpResourceAutocompleteOptions = (): ReadonlyArray<McpResourceAutocompleteOption> => {
    const out: Array<McpResourceAutocompleteOption> = []
    for (const server of mcpManager.listServers()) {
      if (server.status !== "connected" || !server.resources) continue
      for (const res of server.resources) {
        out.push({
          server: server.spec.name,
          uri: res.uri,
          name: res.name,
          description: res.description
        })
      }
    }
    return out
  }

  const refreshAutocomplete = (): void => {
    if (closing) return
    if (
      modalCoordinator.isOpen() ||
      panelSelectedIndex !== undefined ||
      approvalQueue?.hasPending()
    ) {
      closeAutocomplete()
      return
    }
    const text = input.plainText
    const commands = session ? session.getSlashCommandDescriptors() : BUILTIN_SLASH_COMMANDS
    const currentEndpoint = session?.getEndpoint()
    const prevItems = autocompleteItems
    const prevIndex = autocompleteIndex
    const hasAt = text.includes("@")
    const next = computeAutocompleteItems(text, {
      cursorOffset: input.cursorOffset,
      commands,
      workspaceFiles: hasAt
        ? workspaceFileIndex.querySync(undefined, {
            onUpdated: () => {
              if (!closing && input.plainText.includes("@")) {
                refreshAutocomplete()
              }
            }
          })
        : undefined,
      includeDirectories: true,
      agents: hasAt ? collectAgentAutocompleteOptions() : undefined,
      mcpResources: hasAt ? collectMcpResourceAutocompleteOptions() : undefined,
      tbenchTasks: tbenchAutocompleteTasks,
      models: session?.getCatalog(),
      activeModel: currentEndpoint
        ? { id: currentEndpoint.model, baseUrl: currentEndpoint.baseUrl }
        : undefined
    })
    autocompleteItems = next
    autocompleteIndex = preserveAutocompleteSelection(prevItems, prevIndex, next)
    const argHint = computeProgressiveArgHint(text, commands)
    renderAutocompletePopup(renderer, autocompleteBox, theme, autocompleteItems, autocompleteIndex)
    if (argHint && autocompleteItems.length === 0) {
      autocompleteBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.accent)(argHint.formattedHint)} ${fg(theme.text.muted)(`— ${argHint.description}`)}`,
          width: "100%",
          height: 1,
          truncate: true,
          selectable: false
        })
      )
    }
    renderer.requestRender()
  }

  const buildToolRenderContext = (): ToolRenderContext => ({
    theme,
    verbose: verboseTranscript,
    blinkOn: blinkController.isBlinkOn(),
    prefersReducedMotion: effectiveReducedMotion,
    maxWidth: Math.max(40, (renderer.width || 100) - 4),
    cwd: session?.getCwd() ?? process.cwd(),
    enableLinks: true
  })

  const unsubscribeBlink = blinkController.subscribe(() => {
    if (closing || !activeTurnLiveTools) return
    activeTurnLiveTools.rerenderAll(renderer, buildToolRenderContext())
    renderer.requestRender()
  })

  const applyThemeTokensLive = (
    nextName: ThemePreferenceName,
    resolveOpts?: { readonly osColorScheme?: "dark" | "light" | undefined }
  ): void => {
    activeThemePreference = nextName
    const nextResolved = resolveLiveThemePreset(nextName, process.env, resolveOpts)
    activeThemeName = nextResolved.name
    theme = clampThemeToColorDepth(nextResolved.tokens, terminalColorDepth)
    syntaxStyle = createPsionicSyntaxStyle(renderer.nativeScene, theme)
    thinkingSyntaxStyle = createPsionicThinkingSyntaxStyle(renderer.nativeScene, theme)
    const selColors = getThemeSelectionColors(theme)
    shell.backgroundColor = theme.surface.ground
    inputBox.backgroundColor = theme.surface.input
    input.textColor = theme.text.primary
    input.focusedTextColor = theme.text.primary
    input.placeholderColor = theme.text.muted
    input.backgroundColor = theme.surface.input
    input.focusedBackgroundColor = theme.surface.input
    input.selectionBg = selColors.selectionBg
    input.selectionFg = selColors.selectionFg
    footerLeftText.fg = theme.text.muted
    footerRightText.fg = theme.text.muted
    syncComposerVisualState()
    syncScrollOverlays()
    transcriptWindow.remountVisible({ preserveScroll: true, includePinned: false })
    if (activeTurnLiveTools) {
      activeTurnLiveTools.rerenderAll(renderer, buildToolRenderContext())
    }
    if (modalCoordinator.isOpen()) {
      modalCoordinator.renderTop(renderer, modalOverlayBox, theme)
    }
    renderToastSlot(toastQueue.getSnapshot())
    refreshAgentPanel()
    refreshPromptQueueBar()
    refreshApprovalPanel()
    refreshAutocomplete()
    updateChrome()
    renderer.requestRender()
  }

  renderer.on("theme_mode", (mode) => {
    if (closing || activeThemePreference !== "auto") return
    const nextScheme = mode === "light" ? "light" : "dark"
    applyThemeTokensLive("auto", { osColorScheme: nextScheme })
  })

  renderer.on("resize", (width, height) => {
    if (closing) return
    modalCoordinator.notifyResize(width, height)
    if (modalCoordinator.isOpen()) {
      modalCoordinator.renderTop(renderer, modalOverlayBox, theme)
    } else if (resumePickerState) {
      refreshResumePicker()
    } else if (activePickerState || transcriptSearch.isActive()) {
      refreshInteractiveOverlay()
    }
    syncScrollOverlays()
    refreshAgentPanel()
    refreshPromptQueueBar()
    updateChrome()
    renderer.requestRender()
  })

  // --- Chrome & Spinner Helpers ---
  const renderSpinnerFrame = (): void => {
    if (closing || approvalQueue.hasPending() || spinnerStartedAt === undefined) return
    const now = Date.now()
    const elapsed = formatDurationHuman(now - spinnerStartedAt)
    const stallState = stalledRetryTracker.evaluate(now)
    const displayVerb = stallState.retryCountdownLabel ?? spinnerVerb
    const tokenPart =
      activeTurnStreamTokens > 0 ? ` · ↓ ${formatCompactTokenCount(activeTurnStreamTokens)} tok` : ""
    const stallPart = stallState.stalledLabel ? ` · ${stallState.stalledLabel}` : ""
    const interruptPart = spinnerShowInterrupt ? " · esc to interrupt" : ""
    const hint = ` (${elapsed}${tokenPart}${stallPart}${interruptPart})`
    const accentColor =
      stallState.stalledSeverity === "error"
        ? theme.feedback.error
        : stallState.stalledSeverity === "warning"
          ? theme.feedback.warning
          : theme.text.accent
    const segments = renderPsionicInlineSegments(spinnerFrameIndex, displayVerb, hint, {
      monochrome: activeThemeName === "none",
      accentColor,
      mutedColor:
        stallState.stalledSeverity === "error"
          ? theme.feedback.error
          : stallState.stalledSeverity === "warning"
            ? theme.feedback.warning
            : theme.text.muted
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
      const tickMs = effectiveReducedMotion ? 1_000 : SPINNER_INTERVAL_MS
      spinnerTimer = setInterval(() => {
        if (!effectiveReducedMotion) {
          spinnerFrameIndex += 1
        }
        renderSpinnerFrame()
      }, tickMs)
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
      applyVimCursorStyle()
      saveStoredPreferences({ editorMode })
      reportSettingChange(`Editor mode: ${editorMode}`)
    } else if (key === "theme") {
      const nextTheme = nextValue as ThemePreferenceName
      saveStoredPreferences({ theme: nextTheme })
      applyThemeTokensLive(nextTheme)
      reportSettingChange(`Theme: ${nextTheme}`)
    } else if (key === "screenMode") {
      screenModePref = nextValue === "inline" ? "inline" : "alternate-screen"
      const canonicalTuiMode = legacyScreenModeToTuiScreenMode(screenModePref)
      saveStoredPreferences({
        tuiScreenMode: canonicalTuiMode,
        screenMode: screenModePref
      })
      const nextOpenTuiMode = preferenceToOpenTuiScreenMode(canonicalTuiMode)
      resolvedScreenMode = {
        preference: canonicalTuiMode,
        screenMode: nextOpenTuiMode,
        source: "preference"
      }
      const switchedLive = applyLiveScreenModeToRenderer(renderer, nextOpenTuiMode)
      reportSettingChange(
        switchedLive
          ? `Screen mode: ${canonicalTuiMode} (${nextOpenTuiMode})`
          : `Screen mode: ${canonicalTuiMode} (applies on next launch)`
      )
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
      pruneDestroyedThinkingBlocks()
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
    const hasModal = modalCoordinator.isOpen()
    const hasOverlay = activePickerState !== undefined || transcriptSearch.isActive()
    const targetBox = hasModal
      ? modalOverlayBox
      : resumePickerState !== undefined
        ? resumePickerBox
        : hasOverlay
          ? overlayPickerBox
          : viewingSubagentId !== undefined
            ? subagentScrollBox
            : transcriptViewportBox
    const children = viewportBox.getChildren()
    if (children.length !== 1 || children[0] !== targetBox) {
      for (const child of [...children]) {
        viewportBox.remove(child)
      }
      viewportBox.add(targetBox)
    }
    if (hasModal) {
      modalCoordinator.renderTop(renderer, modalOverlayBox, theme)
      const top = modalCoordinator.stack.top()
      input.placeholder = `${top?.descriptor.title ?? "Dialog"} open — follow modal hints`
      input.blur()
    } else if (resumePickerState !== undefined) {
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
      const chromeStyle = getComposerChromeStyle(activeComposerMode, theme, {
        focused: !turnGuard.isActive()
      })
      input.placeholder =
        activeComposerMode === "bash" ? chromeStyle.placeholder : DEFAULT_PLACEHOLDER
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
    if (closing) return
    const busy = turnGuard.isActive()
    activeComposerMode = detectComposerMode(input.plainText)
    const chromeStyle = getComposerChromeStyle(activeComposerMode, theme, { focused: !busy })
    if (activeComposerMode === "bash") {
      promptGlyph.content = chromeStyle.promptGlyph
      promptGlyph.fg = chromeStyle.glyphColor
      inputBox.borderColor = chromeStyle.borderColor
      if (!modalCoordinator.isOpen() && !resumePickerState && !activePickerState && !transcriptSearch.isActive()) {
        input.placeholder = chromeStyle.placeholder
      }
    } else {
      const sessionBorder = resolveSessionColorBorderToken(session?.getSessionColor(), theme)
      promptGlyph.content = PSIONIC_GLYPHS.pointer
      promptGlyph.fg = busy ? theme.text.subtle : (sessionBorder ?? theme.text.primary)
      inputBox.borderColor = sessionBorder ?? (busy ? theme.border.subtle : theme.border.prompt)
      if (
        !modalCoordinator.isOpen() &&
        !resumePickerState &&
        !activePickerState &&
        !transcriptSearch.isActive() &&
        viewingSubagentId === undefined
      ) {
        input.placeholder = DEFAULT_PLACEHOLDER
      }
    }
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
    if (closing) return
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

    const mcpServers = mcpManager.listServers()
    const mcpConnectedCount = mcpServers.filter((s) => s.status === "connected").length
    const mcpFailedCount = mcpServers.filter((s) => s.status === "error").length
    const backgroundBashCount =
      session?.getTaskRuntime().listTasks({ status: "running", kind: "local_bash" }).length ?? 0
    const worktreeRoot = session?.getWorktreeRoot()
    const worktreeName =
      worktreeRoot && path.resolve(worktreeRoot) !== path.resolve(process.cwd())
        ? path.basename(worktreeRoot)
        : undefined

    const cols = typeof renderer.width === "number" && renderer.width > 16 ? renderer.width : 100
    const rows = typeof renderer.height === "number" && renderer.height > 8 ? renderer.height : 30

    const hud = buildHudFooterSnapshot({
      endpoint: active,
      mode: modeLabel,
      cloudSignedIn,
      permissionMode: session?.getPermissionMode(),
      bashMode: activeComposerMode === "bash",
      coordinatorMode: session?.isCoordinatorMode(),
      untrustedWorkspace: workspaceTrustEnabled && !trustGate.trusted,
      gitBranch: cachedGitBranch,
      worktreeName,
      backgroundBashCount,
      mcpConnectedCount,
      mcpFailedCount,
      estimatedContextTokens: session?.getEstimatedContextTokens(),
      contextWindowTokens: session?.getEffectiveContextWindowTokens(),
      reasoningEffort: session?.getReasoningEffort() ?? activeEffort,
      persistentMode: session?.isPersistentMode(),
      goalBadge: formatGoalFooterBadge(session?.getGoalStore().getGoal()),
      rsiBadge: formatRsiFooterBadge(session?.getRsiStore().getLoop()),
      tbenchBadge: tbenchController.getFooterBadge(),
      todoSummary,
      vimBadge,
      usageBadge,
      rightText: getFooterRightText(),
      columns: cols,
      rows,
      theme
    })

    footerBar.flexDirection = hud.responsive.flexDirection
    footerBar.height = hud.responsive.height
    footerLeftText.content = hud.leftStyled
    footerRightText.content = hud.rightText

    if (activeComposerMode !== "bash") {
      const busy = turnGuard.isActive()
      const sessionBorder = resolveSessionColorBorderToken(session?.getSessionColor(), theme)
      promptGlyph.fg = busy ? theme.text.subtle : (sessionBorder ?? theme.text.primary)
      inputBox.borderColor = sessionBorder ?? (busy ? theme.border.subtle : theme.border.prompt)
    }

    if (statusLineController && session && active) {
      const statsNow = session.getStats()
      statusLineController.updateSnapshot(
        buildStatusLineSnapshot({
          sessionId: session.getSessionId(),
          sessionName: session.getSessionName(),
          modelId: active.model,
          provider: active.provider,
          cwd: session.getCwd(),
          permissionMode: session.getPermissionMode(),
          usedTokens: session.getEstimatedContextTokens(),
          totalTokens: session.getEffectiveContextWindowTokens(),
          totalInputTokens: statsNow.totalInputTokens,
          totalOutputTokens: statsNow.totalOutputTokens,
          cacheReadTokens: session.getCachedInputTokens(),
          gitBranch: cachedGitBranch
        })
      )
    }

    if (welcomeSubtitleText) {
      welcomeSubtitleText.content = active
        ? t`${bold(fg(theme.text.secondary)(formatModelDisplayName(active)))} ${fg(theme.text.muted)(`· ${formatEndpointBackend(active)}`)}`
        : t`${fg(theme.text.muted)("Connecting…")}`
    }
    if (welcomeCardModelText) {
      const effortNow = session?.getReasoningEffort() ?? activeEffort
      const effortSuffix = effortNow ? ` · effort:${effortNow}` : ""
      const nextModelLine = active
        ? `${formatModelDisplayName(active)} · local Psionic${effortSuffix}`
        : `Connecting… · local Psionic${effortSuffix}`
      welcomeCardModelText.content = t`${bold(fg(theme.text.accent)(nextModelLine))}`
    }
    if (welcomeCardEndpointText) {
      welcomeCardEndpointText.content = active ? formatEndpointBackend(active) : "local Psionic"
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
    emitToScrollbackIfSplitFooter(() => createNoticeNode(text, color))
    if (!isFollowingTranscriptBottom) {
      unseenTranscriptCount += 1
      syncScrollOverlays()
    }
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
        height: 1,
        selectable: false
      })
    )
    const bodyCol = new BoxRenderable(renderer, { flexGrow: 1, flexDirection: "column" })
    bodyCol.add(
      createPsionicMarkdownRenderable(renderer, syntaxStyle, theme, {
        content: prepareMarkdownForDisplay(markdown),
        streaming: false,
        cwd: session?.getCwd() ?? process.cwd()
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
    emitToScrollbackIfSplitFooter(() => createMarkdownBlockNode(markdown))
    if (!isFollowingTranscriptBottom) {
      unseenTranscriptCount += 1
      syncScrollOverlays()
    }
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
      height: 1,
      selectable: false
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
    currentStickyPrompt = displayText
    if (!transcriptWindow.isFollowingTail()) {
      transcriptWindow.jumpToBottom()
    }
    transcriptWindow.push({
      id: nextTranscriptItemId("prompt"),
      kind: "prompt",
      estimatedLines: Math.max(2, displayText.split("\n").length + 1),
      createNode: () => createUserMessageNode(displayText)
    })
    emitToScrollbackIfSplitFooter(() => createUserMessageNode(displayText))
    isFollowingTranscriptBottom = true
    unseenTranscriptCount = 0
    syncScrollOverlays()
    renderer.requestRender()
  }

  const runSuspendedExternalEditor = async (
    initialText: string,
    opts?: { readonly expandPasteRegistry?: boolean | undefined }
  ): Promise<ReturnType<typeof openInExternalEditor>> => {
    stderrInterceptor.dispose()
    try {
      await renderer.suspend()
    } catch {
      // ignore if renderer already suspended
    }
    try {
      return openInExternalEditor(initialText, {
        pasteRegistry: opts?.expandPasteRegistry ? pasteRegistry : undefined
      })
    } finally {
      drainTtyInputSync()
      try {
        await renderer.resume()
      } catch {
        // ignore resume failures
      }
      stderrInterceptor.install()
      applyVimCursorStyle()
      renderer.requestRender()
    }
  }

  const openFileInSuspendedEditor = async (filePath: string): Promise<boolean> => {
    let initialContent = ""
    try {
      if (fs.existsSync(filePath)) {
        initialContent = fs.readFileSync(filePath, "utf8")
      }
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

  const openTrustDialogModal = (): Promise<TrustDialogResult | undefined> =>
    new Promise<TrustDialogResult | undefined>((resolve) => {
      let settled = false
      const { descriptor } = createTrustDialogDescriptor({
        cwd: process.cwd(),
        canonicalPath: trustGate.canonicalPath,
        artifacts: trustGate.artifacts,
        allowSafeMode: true,
        onResolve: (result) => {
          if (settled) return
          settled = true
          resolve(result)
        }
      })
      modalCoordinator.pushDescriptor(descriptor)
    })

  const openRewindModal = (): void => {
    if (!session) {
      pushToast({
        key: "rewind-unavailable",
        tier: "warning",
        message: "No active session to rewind yet."
      })
      return
    }
    const store = session.getTurnSnapshots()
    if (store.listTurns().length === 0) {
      pushToast({
        key: "rewind-empty",
        tier: "info",
        message: "No recorded turns yet — send a prompt first."
      })
      return
    }
    closeAutocomplete()
    const { descriptor } = createRewindModalDescriptor({
      store,
      cwd: session.getCwd(),
      onResolve: (result: RewindModalResult) => {
        if (!session || result.action === "cancel") {
          input.focus()
          renderer.requestRender()
          return
        }
        if (result.action === "summarize") {
          input.focus()
          const focusArg = result.summarizeNote ? ` ${result.summarizeNote}` : ""
          void runPrompt(`/compact${focusArg}`)
          return
        }
        const rewound = session.rewind({
          selector: result.selector,
          mode: result.action
        })
        if (rewound.rewoundTurns > 0) {
          if (result.action !== "code-only") {
            rebuildTranscriptFromSession()
          }
          const restoredCount = rewound.restoredFiles.length + rewound.removedFiles.length
          const summary = `Rewound ${rewound.rewoundTurns} turn${rewound.rewoundTurns === 1 ? "" : "s"} (${result.action})${restoredCount > 0 ? ` · ${restoredCount} file${restoredCount === 1 ? "" : "s"} updated` : ""}.`
          appendNotice(summary, theme.feedback.success)
          pushToast({ key: "rewind-ok", tier: "success", message: summary })
        } else {
          pushToast({
            key: "rewind-noop",
            tier: "warning",
            message: "Nothing to rewind for the selected turn."
          })
        }
        updateChrome()
        input.focus()
        renderer.requestRender()
      }
    })
    modalCoordinator.pushDescriptor(descriptor)
  }

  const connectIdeCompanion = async (companion: DiscoveredIdeCompanion): Promise<void> => {
    try {
      if (activeIdeClient) {
        activeIdeClient.disconnect()
        session?.detachIdeBridge()
        activeIdeClient = undefined
        activeIdeCompanionId = undefined
      }
      const client = new IdeBridgeClient({ target: companion })
      await client.connect()
      activeIdeClient = client
      activeIdeCompanionId = companion.id
      session?.attachIdeBridge(client)
      pushToast({
        key: "ide-connected",
        tier: "success",
        message: `Connected to ${companion.displayName} (${companion.host}:${companion.port}).`
      })
      updateChrome()
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      pushToast({
        key: "ide-connect-err",
        tier: "warning",
        message: `Could not connect to ${companion.displayName}: ${msg}`
      })
    }
  }

  const disconnectIdeCompanion = async (): Promise<void> => {
    if (!activeIdeClient) return
    activeIdeClient.disconnect()
    session?.detachIdeBridge()
    activeIdeClient = undefined
    activeIdeCompanionId = undefined
    pushToast({
      key: "ide-disconnected",
      tier: "info",
      message: "Disconnected from IDE companion."
    })
    updateChrome()
  }

  mcpManager.setElicitationHandler(
    createMcpElicitationHandler({
      pushModal: (descriptor) => {
        modalCoordinator.pushDescriptor(descriptor)
        syncActiveViewport()
        renderer.requestRender()
      },
      onChange: () => {
        if (!closing && modalCoordinator.isOpen()) {
          modalCoordinator.renderTop(renderer, modalOverlayBox, theme)
          renderer.requestRender()
        }
      }
    })
  )

  let voiceWarmupStrippedInCallback = false
  voiceController = new PushToTalkController({
    enabled: false,
    supportsKittyRelease: keyboardProtocol.useKittyKeyboard,
    sttClient: localSttClient,
    hudController: voiceHud,
    prefersReducedMotion: effectiveReducedMotion,
    onStripWarmupSpaces: (count) => {
      if (closing) return
      const s = stripTrailingWarmupSpaces(input.plainText, count, input.cursorOffset)
      if (s.stripped > 0) {
        voiceWarmupStrippedInCallback = true
        setComposerText(s.text, s.cursorOffset)
        parkImeCursor()
        renderer.requestRender()
      }
    },
    onStateChange: (snapshot) => {
      if (closing) return
      if (snapshot.hud.visible) {
        stopSpinner(snapshot.hud.text, theme.text.accent)
      } else if (snapshot.state === "idle") {
        stopSpinner()
      }
      renderer.requestRender()
    },
    onTranscript: (ev) => {
      if (closing || !ev.text.trim()) return
      const offset = input.cursorOffset
      const next = applyVoiceDraftUpdate(
        {
          baseBefore: input.plainText.slice(0, offset),
          baseAfter: input.plainText.slice(offset),
          active: true
        },
        ev.text
      )
      setComposerText(next.text, next.cursorOffset)
      parkImeCursor()
      renderer.requestRender()
    },
    onError: (msg) => {
      pushToast({ key: "voice-err", tier: "warning", message: msg })
    }
  })

  ghostController = new GhostSuggestionController({
    commands: () =>
      session
        ? session.getCommandRegistry().listDescriptors().map((desc) => ({
            name: desc.name,
            description: desc.description,
            argsHint: desc.argumentHint
          }))
        : [],
    getHistoryRecords: () => promptHistory.getRecords(),
    theme,
    onChange: (ghostState) => {
      if (closing) return
      if (ghostState.active?.suffix && input.plainText.length === 0) {
        input.placeholder = ghostState.active.fullText
      } else if (input.plainText.length === 0) {
        input.placeholder = 'Try "explain this codebase" or /help'
      }
      renderer.requestRender()
    }
  })

  const openOutputStylePicker = (): void => {
    const styles = session?.getOutputStyles() ?? []
    const active = session?.getActiveOutputStyle() ?? "default"
    if (styles.length === 0) {
      appendNotice("No output styles available.", theme.text.muted)
      return
    }
    closeAutocomplete()
    const pickerItems: ReadonlyArray<InteractivePickerItem<string>> = styles.map((s) => ({
      id: s.name,
      title: s.name,
      subtitle: s.description || "Output style",
      badge: s.source,
      active: s.name.toLowerCase() === active.toLowerCase(),
      previewLines: [
        s.description || `Output style '${s.name}'`,
        ...(s.instructions ? s.instructions.split(/\r?\n/).slice(0, 5) : [])
      ],
      searchText: `${s.name} ${s.description} ${s.source}`,
      payload: s.name
    }))
    const { descriptor, customRender } = createSearchablePickerModalDescriptor({
      id: "output-style-picker",
      title: "Output Style",
      items: pickerItems,
      initialSelectedId: active,
      onSelect: (chosenName) => {
        if (session) {
          const res = session.setOutputStyle(chosenName)
          appendNotice(res.message, theme.feedback.info)
          updateChrome()
        }
        syncActiveViewport()
        input.focus()
        renderer.requestRender()
      },
      onCancel: () => {
        syncActiveViewport()
        input.focus()
        renderer.requestRender()
      },
      onChange: () => {
        if (!closing && modalCoordinator.isOpen()) {
          modalCoordinator.renderTop(renderer, modalOverlayBox, theme)
          renderer.requestRender()
        }
      }
    })
    modalCoordinator.pushDescriptor(descriptor, customRender)
    syncActiveViewport()
    renderer.requestRender()
  }

  const openColorPicker = (): void => {
    if (!session) return
    closeAutocomplete()
    const current = session.getSessionColor()
    const pickerItems: ReadonlyArray<InteractivePickerItem<SessionAccentColor>> =
      ALLOWED_SESSION_COLORS.map((colorName) => ({
        id: colorName,
        title: colorName,
        subtitle:
          colorName === "default"
            ? "Default Psionic composer border"
            : `Tint composer border with ${colorName} accent`,
        active: colorName === current,
        previewLines: [
          `Session accent color: ${colorName}`,
          colorName === "default"
            ? "Uses standard Psionic theme prompt border."
            : "Highlights the composer border to distinguish parallel terminal sessions."
        ],
        searchText: `color ${colorName} accent border`,
        payload: colorName
      }))
    const { descriptor, customRender } = createSearchablePickerModalDescriptor({
      id: "session-color-picker",
      title: "Session Accent Color",
      items: pickerItems,
      initialSelectedId: current,
      onSelect: (chosenColor) => {
        if (session) {
          session.setSessionColor(chosenColor)
          appendNotice(`Session accent color switched to '${chosenColor}'.`, theme.text.accent)
          syncComposerVisualState()
          updateChrome()
        }
        syncActiveViewport()
        input.focus()
        renderer.requestRender()
      },
      onCancel: () => {
        syncActiveViewport()
        input.focus()
        renderer.requestRender()
      },
      onChange: () => {
        if (!closing && modalCoordinator.isOpen()) {
          modalCoordinator.renderTop(renderer, modalOverlayBox, theme)
          renderer.requestRender()
        }
      }
    })
    modalCoordinator.pushDescriptor(descriptor, customRender)
    syncActiveViewport()
    renderer.requestRender()
  }

  const handleVoiceSlash = (rawArgs?: string): void => {
    const parsed = parseVoiceSlashArgs(rawArgs)
    if (!voiceController) return
    if (parsed.action === "enable") {
      voiceController.setEnabled(true)
      pushToast({
        key: "voice-on",
        tier: "success",
        message: "Voice push-to-talk armed (hold Space in empty composer)."
      })
    } else if (parsed.action === "disable") {
      voiceController.setEnabled(false)
      pushToast({ key: "voice-off", tier: "info", message: "Voice push-to-talk disabled." })
    } else if (parsed.action === "toggle") {
      const snap = voiceController.getSnapshot()
      if (snap.state === "recording" || snap.state === "warmup") {
        void voiceController.stop()
        return
      }
      const next = !voiceController.isEnabled()
      voiceController.setEnabled(next)
      pushToast({
        key: "voice-toggle",
        tier: next ? "success" : "info",
        message: next
          ? "Voice push-to-talk armed (hold Space in empty composer)."
          : "Voice push-to-talk disabled."
      })
    } else if (parsed.action === "set-language") {
      voiceController.setLanguage(parsed.language.code)
      pushToast({
        key: "voice-lang",
        tier: "info",
        message: `Voice language: ${parsed.language.name} (${parsed.language.code}).`
      })
    } else if (parsed.action === "status") {
      const snap = voiceController.getSnapshot()
      const lang = `${snap.language.name} (${snap.language.code})`
      appendNotice(
        `Voice push-to-talk: ${snap.enabled ? "armed" : "disabled"} · state=${snap.state} · language=${lang}`,
        theme.feedback.info
      )
    } else if (parsed.action === "languages") {
      const langs = listSupportedVoiceLanguages()
        .map((l) => `  ${l.code.padEnd(5)} ${l.name} (${l.nativeName})`)
        .join("\n")
      appendNotice(`Supported voice dictation languages:\n${langs}`, theme.text.secondary)
    } else if (parsed.action === "stop") {
      void voiceController.stop().then((finalEv) => {
        if (!closing && !finalEv) {
          pushToast({ key: "voice-stop", tier: "info", message: "Stopped voice recording." })
        }
      })
    } else if (parsed.action === "cancel") {
      voiceController.cancel("slash-cancel")
      pushToast({ key: "voice-cancel", tier: "info", message: "Cancelled voice recording." })
    } else if (parsed.action === "invalid") {
      pushToast({ key: "voice-invalid", tier: "warning", message: parsed.message })
    }
  }

  const wave3Modals = createWave3ModalDispatcher({
    modalCoordinator,
    getSession: () => session,
    getMcpManager: () => mcpManager,
    getKeymapDispatcher: () => keymapDispatcher,
    getCwd: () => process.cwd(),
    getHomeDir: () => os.homedir(),
    getThemeName: () => activeThemePreference,
    getEditorMode: () => editorMode,
    getScreenMode: () =>
      screenModePref === "inline" ? "classic" : "fullscreen",
    getEffort: () => activeEffort,
    getHarness: () => activeHarness,
    getReducedMotion: () => effectiveReducedMotion,
    getVerboseTranscript: () => verboseTranscript,
    getShowThinking: () => showThinking,
    getCopyOnSelect: () => copyOnSelectEnabled,
    getCollapsedReadGroups: () => collapsedReadGroupsEnabled,
    getDiffContextLines: () => diffContextLinesSetting,
    getShowTokenSpeed: () => showTokenSpeedSetting,
    getConnectedIdeId: () => activeIdeCompanionId,
    getPromptHistoryRecords: () => promptHistory.getRecords(),
    getWorkspaceFiles: () => workspaceFileIndex.getFiles().slice(0, 500),
    onConnectIde: (companion) => connectIdeCompanion(companion),
    onDisconnectIde: () => disconnectIdeCompanion(),
    onVoiceCommand: (rawArgs) => handleVoiceSlash(rawArgs),
    onOpenResumePicker: () => openResumePicker(),
    onOpenThemePicker: () => openThemePicker(),
    onOpenOutputStylePicker: () => openOutputStylePicker(),
    onOpenColorPicker: () => openColorPicker(),
    onOpenRewindModal: () => openRewindModal(),
    onOpenFileInEditor: (filePath) => openFileInSuspendedEditor(filePath),
    onUpdateChrome: () => updateChrome(),
    onApplyModelSelection: (modelId, effort) => {
      if (effort) {
        activeEffort = effort
        session?.setReasoningEffort(effort)
        saveStoredPreferences({ reasoningEffort: effort })
      }
      void runPrompt(`/model ${modelId}`)
    },
    onApplyConfigChanges: (changes, scope = "userSettings") => {
      const settingsPatch: Record<string, unknown> = {}
      const prefsPatch: Record<string, unknown> = {}
      let needsTranscriptRemount = false

      if (typeof changes["theme"] === "string") {
        const nextTheme = changes["theme"] as ThemePreferenceName
        applyThemeTokensLive(nextTheme)
        prefsPatch["theme"] = nextTheme
        settingsPatch["theme"] = nextTheme
      }
      if (typeof changes["editorMode"] === "string") {
        editorMode = changes["editorMode"] as EditorMode
        vimState = createVimState({
          text: input.plainText,
          cursor: input.cursorOffset,
          mode: editorMode === "vim" ? "normal" : "insert"
        })
        applyVimCursorStyle()
        prefsPatch["editorMode"] = editorMode
        settingsPatch["editorMode"] = editorMode
      }
      if (typeof changes["tuiScreenMode"] === "string") {
        const nextMode = changes["tuiScreenMode"] as PreferenceTuiScreenMode
        executeTuiModeAction({ kind: "tui-mode", mode: nextMode })
        settingsPatch["tuiScreenMode"] = nextMode
      }
      if (typeof changes["permissionMode"] === "string") {
        const nextPerm = changes["permissionMode"] as AgentPermissionMode
        session?.setPermissionMode(nextPerm)
        settingsPatch["permissionMode"] = nextPerm
      }
      if (typeof changes["reasoningEffort"] === "string") {
        activeEffort = changes["reasoningEffort"] as ReasoningEffortProfile
        session?.setReasoningEffort(activeEffort)
        prefsPatch["reasoningEffort"] = activeEffort
        settingsPatch["reasoningEffort"] = activeEffort
      }
      if (typeof changes["decoderHarness"] === "string") {
        activeHarness = changes["decoderHarness"] as DecoderHarnessProfile
        session?.setDecoderHarness(activeHarness)
        prefsPatch["decoderHarness"] = activeHarness
        settingsPatch["decoderHarness"] = activeHarness
      }
      if (typeof changes["verboseTranscript"] === "boolean") {
        verboseTranscript = changes["verboseTranscript"]
        if (activeTurnLiveTools) {
          activeTurnLiveTools.rerenderAll(renderer, buildToolRenderContext())
        }
        needsTranscriptRemount = true
        settingsPatch["verboseTranscript"] = verboseTranscript
      }
      if (typeof changes["showThinking"] === "boolean") {
        showThinking = changes["showThinking"]
        needsTranscriptRemount = true
        settingsPatch["showThinking"] = showThinking
      }
      if (typeof changes["reduceMotion"] === "boolean") {
        effectiveReducedMotion = changes["reduceMotion"]
        session?.setPrefersReducedMotion(effectiveReducedMotion)
        settingsPatch["reduceMotion"] = effectiveReducedMotion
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
        activeSubagentModel = normalized
        session?.setSubagentModel(normalized)
        prefsPatch["subagentModel"] = normalized ?? ""
        settingsPatch["subagentModel"] = normalized ?? "inherit"
      }
      if (typeof changes["copyOnSelect"] === "boolean") {
        copyOnSelectEnabled = changes["copyOnSelect"]
        settingsPatch["copyOnSelect"] = copyOnSelectEnabled
      }
      if (typeof changes["collapsedReadGroups"] === "boolean") {
        collapsedReadGroupsEnabled = changes["collapsedReadGroups"]
        needsTranscriptRemount = true
        settingsPatch["collapsedReadGroups"] = collapsedReadGroupsEnabled
      }
      if (typeof changes["diffContextLines"] === "number") {
        diffContextLinesSetting = changes["diffContextLines"]
        settingsPatch["diffContextLines"] = diffContextLinesSetting
      }
      if (typeof changes["showTokenSpeed"] === "boolean") {
        showTokenSpeedSetting = changes["showTokenSpeed"]
        needsTranscriptRemount = true
        settingsPatch["showTokenSpeed"] = showTokenSpeedSetting
      }
      if (typeof changes["swarmSeeding"] === "boolean") {
        prefsPatch["swarmSeeding"] = changes["swarmSeeding"]
        settingsPatch["swarmSeeding"] = changes["swarmSeeding"]
      }
      if (typeof changes["autoCompact"] === "boolean") {
        settingsPatch["autoCompact"] = changes["autoCompact"]
      }
      if (typeof changes["autoCompactThresholdPct"] === "number") {
        settingsPatch["autoCompactThresholdPct"] = changes["autoCompactThresholdPct"]
      }
      for (const passthroughKey of [
        "mouseCapture",
        "osc8Hyperlinks",
        "desktopNotifications",
        "notificationChannel",
        "tabProgressBar",
        "dynamicWindowTitle"
      ] as const) {
        if (changes[passthroughKey] !== undefined) {
          settingsPatch[passthroughKey] = changes[passthroughKey]
        }
      }
      if (typeof changes["statusLineCommand"] === "string") {
        const nextCmd = changes["statusLineCommand"].trim()
        settingsPatch["statusLine"] =
          nextCmd.length > 0 ? { type: "command", command: nextCmd } : undefined
        statusLineController?.dispose()
        statusLineController = undefined
        for (const child of [...statusLineBox.getChildren()]) {
          statusLineBox.remove(child)
        }
        statusLineBox.visible = false
        statusLineBox.height = 0
        if (nextCmd.length > 0 && trustGate.trusted) {
          const parsedSl = parseStatusLineConfig({ type: "command", command: nextCmd })
          if (parsedSl) {
            statusLineController = new StatusLineController({
              config: parsedSl,
              cwd: process.cwd(),
              trustedWorkspace: trustGate.trusted,
              onUpdate: (slState) => {
                if (closing) return
                renderStatusLineSlot(renderer, statusLineBox, theme, slState)
                renderer.requestRender()
              }
            })
          }
        }
      }

      if (scope !== "session") {
        if (Object.keys(prefsPatch).length > 0) {
          saveStoredPreferences(prefsPatch as Parameters<typeof saveStoredPreferences>[0])
        }
        try {
          persistSettingsPatchToScope(settingsPatch, scope, {
            cwd: process.cwd(),
            homeDir: os.homedir()
          })
          session?.reloadSettingsCascade()
        } catch (err) {
          pushToast({
            key: "config-save-err",
            tier: "warning",
            message: `Could not persist settings (${scope}): ${errorToString(err)}`
          })
        }
      }

      if (needsTranscriptRemount) {
        transcriptWindow.remountVisible({ preserveScroll: true, includePinned: false })
        pruneDestroyedThinkingBlocks()
      }
      updateChrome()
    },
    onNotice: (text) => {
      appendNotice(text, theme.feedback.info)
    },
    onInsertPrompt: (text, submit) => {
      setComposerText(text)
      if (submit) {
        void runPrompt(text)
      } else {
        input.focus()
        renderer.requestRender()
      }
    },
    onRedraw: () => {
      if (closing) return
      syncActiveViewport()
      if (modalCoordinator.isOpen()) {
        modalCoordinator.renderTop(renderer, modalOverlayBox, theme)
      } else {
        input.focus()
      }
      renderer.requestRender()
    }
  })

  const openPlanApprovalModal = (
    request: PlanApprovalRequest
  ): Promise<PlanApprovalDecision> =>
    new Promise<PlanApprovalDecision>((resolve) => {
      let settled = false
      const { descriptor } = createPlanApprovalModalDescriptor({
        request,
        viewportLines: Math.max(6, (renderer.height || 30) - 14),
        onOpenInEditor: async (_planPath, currentContent) => {
          const edited = await runSuspendedExternalEditor(currentContent)
          if (edited.ok) {
            try {
              fs.writeFileSync(request.planPath, edited.text, "utf8")
            } catch {
              // ignore disk write errors; modal still reloads in-memory content
            }
            return edited.text
          }
          return undefined
        },
        onChange: () => {
          if (!closing && modalCoordinator.isOpen()) {
            modalCoordinator.renderTop(renderer, modalOverlayBox, theme)
            renderer.requestRender()
          }
        },
        onResolve: (decision) => {
          if (settled) return
          settled = true
          if (decision.approved) {
            if (decision.clearContext && session) {
              session.clear()
              disposeThinkingBlocks()
              transcriptWindow.clear()
              appendWelcomeHeader()
            }
            if (decision.nextPermissionMode && session) {
              session.setPermissionMode(decision.nextPermissionMode)
            }
            pushToast({
              key: "plan-approved",
              tier: "success",
              message: decision.clearContext
                ? "Plan approved — context cleared & auto-accept edits enabled."
                : "Plan approved."
            })
            updateChrome()
          }
          input.focus()
          resolve(decision)
        }
      })
      modalCoordinator.pushDescriptor(descriptor)
    })

  const openQuestionModal = (
    request: AskUserQuestionRequest
  ): Promise<AskUserQuestionResponse> =>
    new Promise<AskUserQuestionResponse>((resolve) => {
      let settled = false
      const { descriptor } = createQuestionModalDescriptor({
        request,
        previewViewportLines: Math.max(6, (renderer.height || 30) - 12),
        onOpenInEditor: async (currentText) => {
          const edited = await runSuspendedExternalEditor(currentText)
          return edited.ok ? edited.text : undefined
        },
        onChange: () => {
          if (!closing && modalCoordinator.isOpen()) {
            modalCoordinator.renderTop(renderer, modalOverlayBox, theme)
            renderer.requestRender()
          }
        },
        onResolve: (response) => {
          if (settled) return
          settled = true
          input.focus()
          resolve(response)
        }
      })
      modalCoordinator.pushDescriptor(descriptor)
    })

  const bindWave2BSessionHandlers = (target: ChatSession): void => {
    const seam = target as unknown as ChatSessionWave2BSeam
    seam.setPlanApprovalHandler?.(openPlanApprovalModal)
    seam.setAskUserQuestionHandler?.(openQuestionModal)
  }

  approvalQueue = new ApprovalQueueController({
    cwd: process.cwd(),
    passthroughComposerOnTypingGuard: true,
    persistRulesInternally: false,
    activeRules: () => session?.getPermissionRules() ?? [],
    onChange: () => {
      refreshApprovalPanel()
    },
    onAllowPatternRule: (rule, spec) => {
      session?.addSessionAllowRule(rule.toolName, rule.pattern)
      pushToast({
        key: "perm-rule",
        tier: "info",
        message: `Added session allow rule: ${spec}`
      })
    },
    onPersistRule: (rule: PermissionRule, scope: PermissionUpdateScope, spec: string) => {
      if (scope === "session") {
        session?.addPermissionRule(rule)
        pushToast({
          key: "perm-rule",
          tier: "info",
          message: `Added session rule: ${spec}`
        })
        return
      }
      try {
        persistPermissionRuleToSettings({
          cwd: process.cwd(),
          scope,
          rule
        })
        session?.addPermissionRule(rule)
        pushToast({
          key: "perm-rule-persisted",
          tier: "success",
          message: `Saved ${spec} (${scope})`
        })
      } catch (err) {
        pushToast({
          key: "perm-rule-error",
          tier: "error",
          message: `Failed to save rule ${spec}: ${err instanceof Error ? err.message : String(err)}`
        })
      }
    },
    onSwitchPermissionMode: (nextMode: AgentPermissionMode) => {
      if (!session) return
      session.setPermissionMode(nextMode)
      updateChrome()
      pushToast({
        key: "perm-mode",
        tier: "info",
        message: `Permission mode: ${formatPermissionModeLabel(nextMode)}`
      })
    },
    onDecision: (resolution) => {
      if (resolution.feedback) {
        pushToast({
          key: "approval-feedback",
          tier: resolution.decision === "deny" ? "warning" : "info",
          message:
            resolution.decision === "deny"
              ? `Denied ${resolution.request.toolName} with feedback`
              : `Allowed ${resolution.request.toolName} with feedback`
        })
      }
      if (approvalQueue.hasPending()) {
        const next = approvalQueue.getCurrent()
        if (next) {
          terminalTitle.setState("waiting-approval", { toolName: next.request.toolName })
          tabProgress.setPaused()
          stopSpinner(
            `Awaiting approval (${approvalQueue.size} pending) · ${next.request.toolName}`,
            theme.feedback.warning
          )
        }
      } else if (turnGuard.isActive() && !closing) {
        terminalTitle.setState("busy")
        tabProgress.setIndeterminate()
        startSpinner(
          resolution.decision === "deny" ? "Working…" : `Running ${resolution.request.toolName}…`,
          true
        )
      }
    }
  })

  const onSigContResume = (): void => {
    if (closing) return
    drainTtyInputSync()
    void renderer.resume().then(() => {
      if (closing) return
      stderrInterceptor.install()
      applyVimCursorStyle()
      terminalTitle.setState(turnGuard.isActive() ? "busy" : "idle")
      updateChrome()
      renderer.requestRender()
    })
  }
  process.on("SIGCONT", onSigContResume)

  const suspendToShell = async (): Promise<void> => {
    if (process.platform === "win32") {
      pushToast({
        key: "suspend-win32",
        tier: "info",
        message: "Ctrl+Z job suspend is not supported on Windows."
      })
      return
    }
    tabProgress.clear()
    terminalTitle.reset()
    stderrInterceptor.dispose()
    try {
      await renderer.suspend()
    } catch {
      // ignore if already suspended
    }
    restoreTerminalSync()
    try {
      process.kill(process.pid, "SIGTSTP")
    } catch {
      // fallback: resume immediately if SIGTSTP cannot be delivered
      onSigContResume()
    }
  }

  const shutdownCoordinator = new ShutdownCoordinator({
    timeoutMs: 3_000,
    onTimeout: () => restoreTerminalSync()
  })
  let removeSignalHandlers: (() => void) | undefined

  const finishAndExit = async (): Promise<void> => {
    if (closing) return
    closing = true
    process.off("SIGCONT", onSigContResume)
    removeSignalHandlers?.()
    removeSignalHandlers = undefined
    if (typingGuardRefreshTimer) {
      clearTimeout(typingGuardRefreshTimer)
      typingGuardRefreshTimer = undefined
    }
    approvalQueue.denyAllPending("Session exited")
    modalCoordinator.clear()
    promptQueue.clear()
    turnGuard.forceReset()
    activeTurnGeneration = undefined
    stalledRetryTracker.reset()
    unsubscribeBlink()
    blinkController.dispose()
    activeTurnLiveTools?.dispose()
    activeTurnLiveTools = undefined
    unsubscribeToasts()
    toastQueue.dispose()
    stopSpinner()
    tabProgress.dispose()
    terminalTitle.dispose()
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
    statusLineController?.dispose()
    statusLineController = undefined
    voiceController?.dispose()
    voiceController = undefined
    if (activeIdeClient) {
      activeIdeClient.disconnect()
      activeIdeClient = undefined
      activeIdeCompanionId = undefined
    }
    mcpManager.disconnectAll()
    session?.disposeLsp()
    if (session) {
      await session.disposeTasks().catch(() => {})
    }
    activeAbort?.abort()
    await tbenchController.stopActiveSession().catch(() => {})
    await shutdownRenderer(renderer)
    stderrInterceptor.dispose()
    restoreTerminalSync()
    if (process.stdin.isTTY && typeof process.stdin.setRawMode === "function") {
      try {
        process.stdin.setRawMode(false)
      } catch {
        // Ignore terminal mode reset errors on shutdown
      }
    }
    try {
      process.stdin.pause()
      process.stdin.unref?.()
    } catch {
      // Ignore stdin cleanup errors on shutdown
    }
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

  const createCompactionDividerNode = (marker: CompactionBoundaryMarker): BoxRenderable => {
    const row = new BoxRenderable(renderer, {
      width: "100%",
      height: 1,
      paddingLeft: 1,
      paddingRight: 1,
      flexDirection: "row"
    })
    const label = `─── Context compacted (${marker.trigger}: ${marker.beforeMessages}→${marker.afterMessages} msgs, ~${marker.beforeTokens.toLocaleString("en-US")}→${marker.afterTokens.toLocaleString("en-US")} tok) ───`
    row.add(
      new TextRenderable(renderer, {
        content: label,
        fg: theme.text.muted,
        width: "100%",
        height: 1,
        truncate: true,
        selectable: false
      })
    )
    return row
  }

  const buildStaticTurnBox = (turn: StaticTurnSnapshot): BoxRenderable => {
    const turnBox = new BoxRenderable(renderer, {
      width: "100%",
      marginTop: 1,
      flexDirection: "column",
      gap: 1
    })
    const toolCtx = buildToolRenderContext()
    const plannedSegments = planStaticTurnSegments(turn, { showThinking })
    let burstSliceCounter = 0

    for (const seg of plannedSegments) {
      if (seg.kind === "compaction-before" || seg.kind === "compaction-after") {
        turnBox.add(createCompactionDividerNode(seg.marker))
        continue
      }
      if (seg.kind === "thinking") {
        const block = createPsionicThinkingBlock(renderer, thinkingSyntaxStyle, theme, {
          content: seg.content,
          ...(seg.elapsedMs !== undefined ? { elapsedMs: seg.elapsedMs } : {}),
          streaming: false,
          finalized: true,
          initialOpen: verboseTranscript
        })
        registerThinkingBlock(turnBox, block)
        turnBox.add(block.box)
        continue
      }
      if (seg.kind === "tools") {
        burstSliceCounter += 1
        const toolSegments =
          verboseTranscript || !collapsedReadGroupsEnabled
            ? seg.calls.map((call) => ({ kind: "single" as const, call }))
            : partitionToolCallsWithBursts(seg.calls)
        for (const tSeg of toolSegments) {
          if (tSeg.kind === "read-search-burst") {
            const group = new CollapsedReadSearchGroup({
              id: `static-burst-${burstSliceCounter}-${tSeg.calls[0]?.id ?? "0"}`
            })
            for (const call of tSeg.calls) {
              group.addCall(call)
            }
            turnBox.add(createCollapsedReadSearchGroupRenderable(renderer, group, toolCtx))
            group.dispose()
          } else {
            const plan = renderToolCall(tSeg.call, toolCtx)
            const node = createToolCallRenderable(renderer, plan, theme)
            if (node) {
              turnBox.add(node)
            }
          }
        }
        continue
      }
      if (seg.kind === "prose") {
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
            height: 1,
            selectable: false
          })
        )
        const bodyCol = new BoxRenderable(renderer, { flexGrow: 1, flexDirection: "column" })
        bodyCol.add(
          createPsionicMarkdownRenderable(renderer, syntaxStyle, theme, {
            content: seg.content,
            streaming: false,
            cwd: session?.getCwd() ?? process.cwd()
          })
        )
        replyRow.add(bodyCol)
        turnBox.add(replyRow)
        continue
      }
      if (seg.kind === "metrics" && showTokenSpeedSetting) {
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
            content: formatTurnMetrics(seg.metrics),
            fg: theme.text.muted,
            height: 1,
            selectable: false
          })
        )
        turnBox.add(fRow)
      }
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
      const toolInputs: ReadonlyArray<ToolRenderInput> = turn.tools.map((tc) => {
        const base = restoredToolCallToRenderInput(tc)
        if (base.persistedDiff) {
          // Ensure replay diff hydrates cleanly via buildInlineDiffFromPersistedDiff
          void buildInlineDiffFromPersistedDiff(base.persistedDiff)
        }
        return base
      })
      const snapshot: StaticTurnSnapshot = {
        reasoning: turn.reasoning,
        tools: toolInputs,
        reply: turn.reply,
        metrics: turn.metrics,
        compactionBefore: turn.compactionBefore,
        compactionAfter: turn.compactionAfter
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

  function rebuildTranscriptFromSession(): void {
    if (!session) return
    viewingSubagentId = undefined
    panelSelectedIndex = undefined
    subagentViewController.dispose()
    syncActiveViewport()
    disposeThinkingBlocks()
    transcriptWindow.clear()
    currentStickyPrompt = ""
    appendWelcomeHeader()

    const reconstructed = reconstructTurnsFromChatHistory(session.getExportHistory())
    const tPath = session.getTranscriptPath()
    let parsedTurns: ReadonlyArray<RestoredSessionTurn> | undefined
    if (tPath && fs.existsSync(tPath)) {
      const parsed = parseSessionFile(tPath)
      if (parsed && parsed.restoredTurns.length === reconstructed.length) {
        parsedTurns = parsed.restoredTurns
      }
    }

    for (let i = 0; i < reconstructed.length; i += 1) {
      const histTurn = reconstructed[i]!
      const persistedTurn = parsedTurns?.[i]
      const turn = persistedTurn ?? histTurn
      if (turn.prompt.length > 0) {
        appendUserMessage(turn.prompt)
      }
      const toolInputs: ReadonlyArray<ToolRenderInput> = turn.tools.map((tc) => {
        const base = restoredToolCallToRenderInput(tc)
        if (base.persistedDiff) {
          void buildInlineDiffFromPersistedDiff(base.persistedDiff)
        }
        return base
      })
      const snapshot: StaticTurnSnapshot = {
        reasoning: turn.reasoning,
        ...(histTurn.preToolSteps ? { preToolSteps: histTurn.preToolSteps } : {}),
        tools: toolInputs,
        reply: turn.reply,
        metrics: turn.metrics,
        compactionBefore: turn.compactionBefore,
        compactionAfter: turn.compactionAfter
      }
      transcriptWindow.push({
        id: nextTranscriptItemId("turn"),
        kind: "turn",
        estimatedLines: Math.max(3, turn.tools.length * 2 + turn.reply.split("\n").length),
        createNode: () => buildStaticTurnBox(snapshot)
      })
    }
    syncScrollOverlays()
  }

  // Paint immediately before resolving the endpoint (deferred paint-before-connect boot).
  appendWelcomeHeader()
  startSpinner("Connecting…", false)
  input.focus()
  renderer.requestRender()

  // Present blocking OpenTUI TrustDialog when untrusted repo artifacts are present
  // and no external trust prompter was already executed by the CLI caller.
  if (
    workspaceTrustEnabled &&
    !options.promptForWorkspaceTrust &&
    !trustGate.trusted &&
    (trustGate.artifacts.hasRepoMcpConfig ||
      trustGate.artifacts.hasRepoSettings ||
      trustGate.artifacts.hasRepoHooks)
  ) {
    const trustResult = await openTrustDialogModal()
    if (trustResult?.action === "exit") {
      await finishAndExit()
      await exitPromise
      return
    }
    if (trustResult?.trusted) {
      if (trustResult.persist) {
        trustWorkspace(trustGate.canonicalPath, { source: "interactive" })
      }
      trustGate = {
        ...trustGate,
        trusted: true,
        source: "interactive",
        phase: 2
      }
      mcpManager.setWorkspaceTrusted(true)
      pushToast({
        key: "workspace-trusted",
        tier: "success",
        message: "Workspace trusted — repo MCP, settings, and hooks enabled."
      })
    } else {
      pushToast({
        key: "workspace-safe-mode",
        tier: "warning",
        message: "Running in safe mode (untrusted workspace). Use /trust to trust later."
      })
    }
    syncActiveViewport()
    input.focus()
    updateChrome()
  }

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
        const persistEnabled =
          options.noSessionPersistence !== true &&
          process.env["PSIONIC_NO_SESSION_PERSISTENCE"] !== "1"
        const transcript = createSessionTranscript({
          cwd: process.cwd(),
          endpoint,
          decoderHarness: activeHarness,
          sessionId: options.sessionId,
          enabled: persistEnabled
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
            ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
            ...(options.fallbackModel ? { fallbackModel: options.fallbackModel } : {}),
            ...(options.appendSystemPrompt ? { appendSystemPrompt: options.appendSystemPrompt } : {}),
            ...(options.tools ? { toolsFilter: options.tools } : {}),
            ...(options.additionalDirectories ? { additionalDirs: options.additionalDirectories } : {}),
            ...(options.agent ? { activeAgent: options.agent } : {}),
            ...(options.agents ? { inlineAgents: options.agents } : {}),
            ...(options.pluginDirs ? { pluginDirs: options.pluginDirs } : {}),
            ...(options.apiTimeoutMs !== undefined ? { apiTimeoutMs: options.apiTimeoutMs } : {}),
            ...(options.bare !== undefined ? { bare: options.bare } : {}),
            ...(options.sessionName ? { sessionName: options.sessionName } : {}),
            prefersReducedMotion: effectiveReducedMotion,
            mcpManager,
            trustedWorkspace: trustGate.trusted,
            registerInTeamDirectory: true,
            watchSettings: true
          }
        )
        bindWave2BSessionHandlers(session)
        const parsedStatusLine = parseStatusLineConfig(
          session.getSettingsCascade().settings.statusLine
        )
        if (parsedStatusLine && trustGate.trusted) {
          statusLineController?.dispose()
          statusLineController = new StatusLineController({
            config: parsedStatusLine,
            cwd: process.cwd(),
            trustedWorkspace: trustGate.trusted,
            onUpdate: (slState) => {
              if (closing) return
              renderStatusLineSlot(renderer, statusLineBox, theme, slState)
              renderer.requestRender()
            }
          })
          const epNow = session.getEndpoint()
          const statsNow = session.getStats()
          statusLineController.updateSnapshot(
            buildStatusLineSnapshot({
              sessionId: session.getSessionId(),
              sessionName: session.getSessionName(),
              modelId: epNow.model,
              provider: epNow.provider,
              cwd: process.cwd(),
              permissionMode: session.getPermissionMode(),
              usedTokens: session.getEstimatedContextTokens(),
              totalTokens: session.getEffectiveContextWindowTokens(),
              totalInputTokens: statsNow.totalInputTokens,
              totalOutputTokens: statsNow.totalOutputTokens,
              cacheReadTokens: session.getCachedInputTokens(),
              gitBranch: cachedGitBranch
            })
          )
        }
        const malformedWarnings = session
          .getSettingsWarnings()
          .filter((w) => w.code === "malformed_json")
        if (malformedWarnings.length > 0 && !options.bare) {
          wave3Modals.openSafetyGuard("invalid-settings", malformedWarnings)
        }
        if (options.ide && options.preferredIdeCompanion) {
          void connectIdeCompanion(options.preferredIdeCompanion)
        }
        session.prewarmPrefix()
        mcpManager.setTaskRuntime(session.getTaskRuntime())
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
      const initialResumeTarget = options.resume ?? (options.continueSession ? "latest" : undefined)
      if (initialResumeTarget && !appliedInitialResume && session) {
        appliedInitialResume = true
        const atifFile = resolveAtifFilePath(initialResumeTarget, process.cwd())
        let loaded: LoadedSession | undefined
        if (atifFile) {
          try {
            loaded = importAtifFile(atifFile)
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error)
            appendNotice(`Could not import ATIF trajectory ${atifFile}: ${msg}`, theme.feedback.error)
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
                  decoderHarness: session.getDecoderHarness(),
                  sessionId: options.sessionId
                })
              : openExistingSessionTranscript(loaded.summary.filePath, loaded.summary.sessionId)
          session.restoreLoadedSession(loaded, writer)
          replayRestoredSession(loaded)
        } else if (!atifFile && options.resume) {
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
        void runPrompt(next.text, {
          displayUserText: next.displayUserText,
          images: next.images
        })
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
    if (!closing) {
      syncComposerVisualState()
      if (!opts?.skipDrain) {
        schedulePromptQueueDrain()
      }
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
    screenModePref = tuiScreenModeToLegacyScreenMode(action.mode)
    saveStoredPreferences({
      tuiScreenMode: action.mode,
      screenMode: screenModePref
    })
    resolvedScreenMode = {
      preference: action.mode,
      screenMode: nextScreenMode,
      source: "preference"
    }
    const switchedLive = applyLiveScreenModeToRenderer(renderer, nextScreenMode)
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
      wave3Modals.openModal("config")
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
        applyVimCursorStyle()
        saveStoredPreferences({ editorMode })
        appendNotice(`Editor mode set to '${editorMode}'.`, theme.feedback.success)
        updateChrome()
        return
      }
    } else if (key === "theme") {
      if (isThemePreferenceName(val)) {
        saveStoredPreferences({ theme: val })
        applyThemeTokensLive(val)
        appendNotice(`Switched theme to '${val}' (${activeThemeName}).`, theme.feedback.success)
        return
      }
    } else if (key === "screenmode" || key === "screen" || key === "tuiscreenmode") {
      if (val === "alternate-screen" || val === "inline" || val === "fullscreen" || val === "classic") {
        const canonical =
          val === "fullscreen" || val === "classic"
            ? val
            : legacyScreenModeToTuiScreenMode(val)
        executeTuiModeAction({ kind: "tui-mode", mode: canonical })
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
    applyVimCursorStyle()
    saveStoredPreferences({ editorMode })
    appendNotice(
      editorMode === "vim"
        ? "Vim editor mode enabled (Esc for NORMAL, i/a/o for INSERT, v for VISUAL)."
        : "Vim editor mode disabled (standard composer mode).",
      theme.feedback.success
    )
    updateChrome()
  }

  const executeBashEscapePrompt = async (rawCommand: string): Promise<void> => {
    const cmd = stripBashEscapePrefix(rawCommand).trim()
    if (cmd.length === 0) return
    appendUserMessage(`! ${cmd}`)
    const bashTurnGen = turnGuard.beginDispatch()
    if (bashTurnGen === undefined) {
      pushToast({
        key: "bash-busy",
        tier: "warning",
        message: "Wait for the current action before running !bash."
      })
      return
    }
    activeTurnGeneration = bashTurnGen
    turnGuard.markRunning(bashTurnGen)
    syncComposerVisualState()

    const bashAbort = new AbortController()
    activeAbort = bashAbort
    const bashCallId = `bash-escape-${Date.now()}`
    const liveTools = new ChatAppToolStreamManager()
    activeTurnLiveTools = liveTools

    const cardBox = new BoxRenderable(renderer, {
      id: `psionic-bash-escape-${bashCallId}`,
      width: "100%",
      marginTop: 1,
      flexDirection: "column"
    })
    const cardItemId = nextTranscriptItemId("bash-escape")
    let finalToolInput: ToolRenderInput | undefined
    transcriptWindow.push({
      id: cardItemId,
      kind: "tool",
      estimatedLines: 4,
      initialNode: cardBox,
      pinned: true,
      createNode: () => {
        if (!finalToolInput) return createNoticeNode(`! ${cmd}`, theme.text.secondary)
        const plan = renderToolCall(finalToolInput, buildToolRenderContext())
        return createToolCallRenderable(renderer, plan, theme) ?? createNoticeNode(`! ${cmd}`, theme.text.secondary)
      }
    })

    liveTools.startTool(
      {
        id: bashCallId,
        name: "bash",
        summary: cmd,
        rawArgs: JSON.stringify({ command: cmd })
      },
      {
        renderer,
        turnContent: cardBox,
        getContext: buildToolRenderContext,
        onGroupChange: () => renderer.requestRender()
      }
    )

    terminalTitle.setState("busy")
    tabProgress.setIndeterminate()
    startSpinner(`Running !${cmd.slice(0, 48)}…`, true)

    try {
      const res = await executeBashEscapeCommand(cmd, {
        cwd: session?.getCwd() ?? process.cwd(),
        signal: bashAbort.signal,
        onOutput: (stream, chunk) => {
          if (closing) return
          liveTools.updateProgress(
            { id: bashCallId, name: "bash", detail: chunk.trim(), chunk, stream },
            { renderer, getContext: buildToolRenderContext }
          )
          renderer.requestRender()
        }
      })

      const previewFirstLine =
        res.stdout
          .split("\n")
          .map((l) => l.trim())
          .find((l) => l.length > 0) ??
        res.stderr
          .split("\n")
          .map((l) => l.trim())
          .find((l) => l.length > 0) ??
        (res.aborted ? "Interrupted" : res.exitCode === 0 ? "(no output)" : `exit ${res.exitCode}`)

      finalToolInput = liveTools.finishTool(
        {
          id: bashCallId,
          name: "bash",
          summary: cmd,
          preview: previewFirstLine,
          ok: !res.aborted && res.exitCode === 0,
          durationMs: res.durationMs,
          stdout: res.stdout,
          stderr: res.stderr,
          fullOutput: [res.stdout, res.stderr].filter((s) => s.length > 0).join("\n"),
          exitCode: res.exitCode
        },
        {
          renderer,
          turnContent: cardBox,
          getContext: buildToolRenderContext
        }
      )

      transcriptWindow.updateItem(cardItemId, {
        pinned: false,
        estimatedLines: Math.max(
          2,
          (res.stdout.split("\n").length + res.stderr.split("\n").length)
        )
      })
      emitToScrollbackIfSplitFooter(() => {
        const plan = renderToolCall(finalToolInput!, buildToolRenderContext())
        return createToolCallRenderable(renderer, plan, theme) ?? createNoticeNode(`! ${cmd}`, theme.text.secondary)
      })

      // Inject into Wave 2B session context hook if available
      if (session) {
        const seam = session as unknown as ChatSessionWave2BSeam
        seam.appendBashEscapeContext?.({
          command: cmd,
          stdout: res.stdout,
          stderr: res.stderr,
          exitCode: res.exitCode
        })
      }

      stopSpinner(
        res.aborted
          ? `Interrupted !${cmd.slice(0, 40)}`
          : `!${cmd.slice(0, 40)} exited ${res.exitCode} (${formatDurationHuman(res.durationMs)})`,
        res.aborted
          ? theme.feedback.warning
          : res.exitCode === 0
            ? theme.feedback.success
            : theme.feedback.error
      )
      terminalTitle.setState("idle")
      tabProgress.clear()
      refreshGitBranchAsync()
    } finally {
      activeAbort = undefined
      if (activeTurnLiveTools === liveTools) {
        activeTurnLiveTools = undefined
      }
      liveTools.dispose()
      releaseTurnGeneration(bashTurnGen)
      if (!closing) {
        input.focus()
        updateChrome()
        renderer.requestRender()
      }
    }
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
    if (/^\/(?:rewind|undo)\s*$/i.test(trimmed)) {
      openRewindModal()
      return
    }
    if (/^\/status\s*$/i.test(trimmed) && wave3Modals.openModal("config", { initialTab: "status" })) {
      return
    }
    if (/^\/usage\s*$/i.test(trimmed) && wave3Modals.openModal("config", { initialTab: "usage" })) {
      return
    }

    const action = activeSession.handleInput(trimmed)
    if (action.kind === "exit") {
      await finishAndExit()
      return
    }
    if (action.kind === "export") {
      if (action.openModal === "export" && wave3Modals.openModal("export")) {
        return
      }
      executeExportAction(action, { isMidTurn: true })
      return
    }
    if (action.kind === "output") {
      if (
        action.openModal &&
        wave3Modals.openModal(action.openModal, {
          args: action.modalArgs,
          payload: action.modalPayload
        })
      ) {
        return
      }
      if (action.openPicker === "model") {
        wave3Modals.openModal("model")
        return
      }
      if (action.openPicker === "theme") {
        openThemePicker()
        return
      }
      if (action.openPicker === "config") {
        wave3Modals.openModal("config")
        return
      }
      if (action.openPicker === "mcp") {
        wave3Modals.openModal("mcp")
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
      if (wave3Modals.openModal("diff", { args: action.staged ? "staged" : "" })) {
        return
      }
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
        wave3Modals.openModal("mcp")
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
      promptQueue.enqueue(trimmed, options?.priority ?? "next", {
        displayUserText:
          typeof options?.displayUserText === "string" ? options.displayUserText : undefined,
        images: options?.images
      })
      refreshPromptQueueBar()
      return
    }

    const turnGen = turnGuard.beginDispatch()
    if (turnGen === undefined) {
      if (isSafeImmediateSlashCommand(trimmed)) {
        await executeSafeImmediateSlashCommand(trimmed)
        return
      }
      promptQueue.enqueue(trimmed, options?.priority ?? "next", {
        displayUserText:
          typeof options?.displayUserText === "string" ? options.displayUserText : undefined,
        images: options?.images
      })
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

    if (/^\/(?:rewind|undo)\s*$/i.test(trimmed)) {
      openRewindModal()
      return
    }
    if (
      session &&
      /^\/status\s*$/i.test(trimmed) &&
      wave3Modals.openModal("config", { initialTab: "status" })
    ) {
      return
    }
    if (
      session &&
      /^\/usage\s*$/i.test(trimmed) &&
      wave3Modals.openModal("config", { initialTab: "usage" })
    ) {
      return
    }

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
      if (
        action.openModal &&
        wave3Modals.openModal(action.openModal, {
          args: action.modalArgs,
          payload: action.modalPayload
        })
      ) {
        return
      }
      if (action.openPicker === "model") {
        wave3Modals.openModal("model")
        return
      }
      if (action.openPicker === "theme") {
        openThemePicker()
        return
      }
      if (action.openPicker === "config") {
        wave3Modals.openModal("config")
        return
      }
      if (action.openPicker === "mcp") {
        wave3Modals.openModal("mcp")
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
      if (action.openModal === "export" && wave3Modals.openModal("export")) {
        return
      }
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
      if (action.ok && (action.rewoundTurns ?? 0) > 0 && action.mode !== "code-only") {
        rebuildTranscriptFromSession()
      }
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
        wave3Modals.openModal("mcp")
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
      if (wave3Modals.openModal("diff", { args: action.staged ? "staged" : "" })) {
        return
      }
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
      activeTurnReceivedFirstToken = false
      activeTurnStreamTokens = 0
      let lastLiveChromeRefreshAt = 0
      const maybeRefreshLiveChrome = (now: number): void => {
        if (now - lastLiveChromeRefreshAt >= 1_000) {
          lastLiveChromeRefreshAt = now
          updateChrome()
        }
      }
      stalledRetryTracker.startTurn(turnStartedAt)
      terminalTitle.setState("busy")
      tabProgress.setIndeterminate()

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
        height: 1,
        selectable: false
      })
      turnFooter.add(metricsText)
      turnBox.add(turnContent)
      turnBox.add(turnFooter)
      if (!transcriptWindow.isFollowingTail()) {
        transcriptWindow.jumpToBottom()
      }
      const turnItemId = nextTranscriptItemId(`turn-${turnId}`)
      const liveToolManager = new ChatAppToolStreamManager()
      activeTurnLiveTools = liveToolManager
      const preToolSteps: Array<StaticTurnPreToolStep> = []
      let currentRoundReasoningElapsedMs: number | undefined
      let finalizedReasoningSnapshot = ""
      let finalizedReasoningElapsedMs: number | undefined
      let finalizedMetricsSnapshot: ChatTurnMetrics | undefined
      let hadToolError = false
      const turnEditedFiles: Array<string> = []
      const turnToolNames: Array<string> = []
      transcriptWindow.push({
        id: turnItemId,
        kind: "turn",
        estimatedLines: 4,
        initialNode: turnBox,
        pinned: true,
        createNode: () =>
          buildStaticTurnBox({
            reasoning: finalizedReasoningSnapshot,
            reasoningElapsedMs: finalizedReasoningElapsedMs,
            preToolSteps: preToolSteps.length > 0 ? [...preToolSteps] : undefined,
            tools: liveToolManager.getCompletedInputs(),
            reply: turnFinalText,
            metrics: finalizedMetricsSnapshot
          })
      })
      renderer.requestRender()

      let thinkingBlock: ThinkingBlockHandle | undefined
      let replyBox: BoxRenderable | undefined
      let liveMarkdown: MarkdownRenderable | undefined
      let stepIndex = 0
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
        registerThinkingBlock(turnBox, block)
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
          height: 1,
          selectable: false
        })
        const bodyCol = new BoxRenderable(renderer, {
          flexGrow: 1,
          flexDirection: "column"
        })
        liveMarkdown = createPsionicMarkdownRenderable(renderer, syntaxStyle, theme, {
          id: `psionic-reply-md-${turnId}-${stepIndex}`,
          content: "",
          streaming: true,
          cwd: session?.getCwd() ?? process.cwd()
        })
        bodyCol.add(liveMarkdown)
        replyBox.add(bullet)
        replyBox.add(bodyCol)
        turnContent.add(replyBox)
        return liveMarkdown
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
          liveMarkdown.content = prepareMarkdownForDisplay(accumulated)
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
        currentRoundReasoningElapsedMs = elapsedMs
        thinkingBlock.finalize(elapsedMs, accumulatedReasoning)
      }

      const resetRoundBlocksForNextStep = (): void => {
        flushStreamBuffers()
        finalizeThinkingHeader()
        const roundReasoning = accumulatedReasoning.trim()
        const roundProse = accumulated.trim()
        if (roundReasoning.length > 0 || roundProse.length > 0) {
          preToolSteps.push({
            ...(roundReasoning.length > 0 ? { reasoning: roundReasoning } : {}),
            ...(roundReasoning.length > 0 && currentRoundReasoningElapsedMs !== undefined
              ? { reasoningElapsedMs: currentRoundReasoningElapsedMs }
              : {}),
            ...(roundProse.length > 0 ? { prose: accumulated } : {}),
            toolCountBeforeNext: liveToolManager.getCompletedInputs().length
          })
          liveToolManager.breakBurstGroup()
        }
        if (liveMarkdown) {
          if (accumulated.length > 0) {
            liveMarkdown.content = prepareMarkdownForDisplay(accumulated)
          }
          liveMarkdown.streaming = false
        }
        draftToolCalls.clear()
        thinkingBlock = undefined
        replyBox = undefined
        liveMarkdown = undefined
        accumulated = ""
        accumulatedReasoning = ""
        currentRoundReasoningElapsedMs = undefined
        reasoningDirty = false
        replyDirty = false
        reasoningStartedAt = undefined
        reasoningFinalized = false
        enteredResponse = false
        throughputTracker.pauseForTools()
        lastMetricsAt = 0
        metricsText.content = ""
      }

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
          stopSpinner(
            `Awaiting approval (${approvalQueue.size} pending) · ${current.request.toolName}`,
            theme.feedback.warning
          )
        }
        return promise
      }

      // Pass full `StructuredToolApprovalDecision` directly to `ChatSession.streamTurn`
      // so Tab feedback (on both Yes and No), permission updates, and Shift+Tab mode
      // transitions flow directly into `tool_result` for the model.
      try {
        await Effect.runPromise(
          session
            .streamTurn(promptToSend, {
              signal,
              onApprovalRequest: requestToolApprovalStructured,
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
                      activeTurnReceivedFirstToken = true
                      activeTurnStreamTokens += Math.max(1, Math.round(text.length / 4))
                      stalledRetryTracker.recordStreamActivity(now)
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
                      maybeRefreshLiveChrome(now)
                      scheduleStreamFlush(text.length, firstChunk)
                    },
                    Delta: ({ text }) => {
                      const now = Date.now()
                      activeTurnReceivedFirstToken = true
                      activeTurnStreamTokens += Math.max(1, Math.round(text.length / 4))
                      stalledRetryTracker.recordStreamActivity(now)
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
                      maybeRefreshLiveChrome(now)
                      scheduleStreamFlush(text.length, firstReplyChunk)
                    },
                    ToolCallDraft: ({ index, name, deltaChars }) => {
                      const now = Date.now()
                      activeTurnReceivedFirstToken = true
                      activeTurnStreamTokens += Math.max(1, Math.round(deltaChars / 4))
                      stalledRetryTracker.recordStreamActivity(now)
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
                      activeTurnReceivedFirstToken = true
                      resetRoundBlocksForNextStep()
                      if (rawArgs !== undefined) {
                        toolRawArgsMap.set(id, rawArgs)
                      }
                      liveToolManager.startTool(
                        { id, name, summary, rawArgs },
                        {
                          renderer,
                          turnContent,
                          getContext: buildToolRenderContext,
                          onGroupChange: () => {
                            if (!closing) renderer.requestRender()
                          }
                        }
                      )
                      stalledRetryTracker.setActiveToolsCount(liveToolManager.getRunningCount())
                      if (liveToolManager.getRunningCount() > 0) {
                        blinkController.start()
                      }
                      updateSpinnerVerb(
                        name === "agent" ? "Delegating to subagent…" : `Running ${name}…`
                      )
                      updateChrome()
                      renderer.requestRender()
                    },
                    ToolCallProgress: (ev) => {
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
                      }
                      liveToolManager.updateProgress(ext, {
                        renderer,
                        getContext: buildToolRenderContext
                      })
                      if (ext.name === "agent") {
                        updateSpinnerVerb(`Subagent · ${ext.detail}`)
                      }
                      renderer.requestRender()
                    },
                    SystemOneNotice: ({ summary }) => {
                      const retrySpec = parseRetryCountdownNotice(summary)
                      if (retrySpec) {
                        stalledRetryTracker.scheduleRetry(retrySpec)
                        renderSpinnerFrame()
                        return
                      }
                      if (summary.trim().length > 0) {
                        appendTurnNotice(summary, theme.text.muted)
                        renderer.requestRender()
                      }
                    },
                    ToolCallResult: (ev) => {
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
                      liveToolManager.finishTool(
                        {
                          ...ext,
                          rawArgs: toolRawArgsMap.get(ext.id)
                        },
                        {
                          renderer,
                          turnContent,
                          getContext: buildToolRenderContext
                        }
                      )
                      turnToolNames.push(ext.name)
                      if (!ext.ok) {
                        hadToolError = true
                      }
                      if (ext.persistedDiff?.filePath) {
                        turnEditedFiles.push(ext.persistedDiff.filePath)
                      }
                      const stillRunning = liveToolManager.getRunningCount()
                      stalledRetryTracker.setActiveToolsCount(stillRunning)
                      if (stillRunning === 0) {
                        blinkController.stop()
                      }
                      updateSpinnerVerb("Working…")
                      updateChrome()
                      renderer.requestRender()
                    },
                    Done: ({ text, reasoning, metrics }) => {
                      clearStreamFlushTimer()
                      draftToolCalls.clear()
                      blinkController.stop()
                      stalledRetryTracker.reset()
                      if (
                        showThinking &&
                        reasoning.length > 0 &&
                        (accumulatedReasoning.length > 0 ||
                          (!thinkingBlock &&
                            preToolSteps.length === 0 &&
                            liveToolManager.getCompletedInputs().length === 0))
                      ) {
                        accumulatedReasoning = reasoning
                        finalizedReasoningSnapshot = reasoning.trim()
                        const block = ensureThinkingBlock()
                        block.setContent(accumulatedReasoning.trim())
                        finalizeThinkingHeader()
                        finalizedReasoningElapsedMs = currentRoundReasoningElapsedMs
                      } else if (accumulatedReasoning.trim().length > 0) {
                        finalizedReasoningSnapshot = accumulatedReasoning.trim()
                        finalizeThinkingHeader()
                        finalizedReasoningElapsedMs = currentRoundReasoningElapsedMs
                      }
                      accumulated = text
                      turnFinalText = text
                      const md = ensureReplyBlock()
                      const displayFinal = prepareMarkdownForDisplay(accumulated)
                      md.content = displayFinal.length > 0 ? displayFinal : "(empty response)"
                      md.streaming = false
                      if (metrics && showTokenSpeedSetting) {
                        finalizedMetricsSnapshot = metrics
                        metricsText.content = formatTurnMetrics(metrics)
                      } else if (metrics) {
                        finalizedMetricsSnapshot = metrics
                        metricsText.content = ""
                      }
                      const finalSnapshot: StaticTurnSnapshot = {
                        reasoning: finalizedReasoningSnapshot,
                        reasoningElapsedMs: finalizedReasoningElapsedMs,
                        preToolSteps: preToolSteps.length > 0 ? [...preToolSteps] : undefined,
                        tools: liveToolManager.getCompletedInputs(),
                        reply: turnFinalText,
                        metrics: finalizedMetricsSnapshot
                      }
                      transcriptWindow.updateItem(turnItemId, {
                        pinned: false,
                        estimatedLines: Math.max(
                          3,
                          preToolSteps.length * 3 +
                            finalSnapshot.tools.length * 2 +
                            turnFinalText.split("\n").length
                        )
                      })
                      emitToScrollbackIfSplitFooter(() => buildStaticTurnBox(finalSnapshot))
                      terminalTitle.setState("idle")
                      tabProgress.clear()
                      desktopNotifier.notifyTurnComplete(Date.now() - turnStartedAt)
                      stopSpinner()
                      updateChrome()
                      void ghostController
                        ?.requestNextPrompt(
                          {
                            lastUserPrompt: promptToSend,
                            lastAssistantResponse: turnFinalText,
                            editedFiles: turnEditedFiles,
                            toolNames: turnToolNames,
                            hadToolError,
                            planActive: Boolean(session?.getPlanStore().getState().active)
                          },
                          {
                            currentInput: input.plainText,
                            isStreaming: false
                          }
                        )
                        .catch(() => {})
                    }
                  })
                })
              )
            )
        )
      } catch (error) {
        clearStreamFlushTimer()
        draftToolCalls.clear()
        blinkController.stop()
        stalledRetryTracker.reset()
        if (closing) {
          wasInterrupted = true
          break
        }
        if (signal.aborted) {
          wasInterrupted = true
          terminalTitle.setState("idle")
          tabProgress.clear()
          const preTtft =
            !activeTurnReceivedFirstToken &&
            accumulated.length === 0 &&
            accumulatedReasoning.length === 0 &&
            preToolSteps.length === 0 &&
            liveToolManager.getCompletedInputs().length === 0
          if (preTtft && lastSubmittedPromptSnapshot && input.plainText.trim().length === 0) {
            transcriptWindow.removeById(turnItemId)
            promptHistory.removeLastIfMatches(lastSubmittedPromptSnapshot.expanded)
            pasteRegistry.restoreSnapshot(lastSubmittedPromptSnapshot.pastes)
            imageRegistry.restoreSnapshot(lastSubmittedPromptSnapshot.images)
            setComposerText(lastSubmittedPromptSnapshot.raw)
            lastSubmittedPromptSnapshot = undefined
            stopSpinner("Cancelled before first token — prompt restored.", theme.feedback.info)
            pushToast({
              key: "pre-ttft-restore",
              tier: "info",
              message: "Cancelled before first token — prompt restored to composer."
            })
            updateChrome()
          } else {
            if (thinkingBlock && accumulatedReasoning.length > 0) {
              finalizedReasoningSnapshot = accumulatedReasoning.trim()
              thinkingBlock.setContent(accumulatedReasoning.trim())
              finalizeThinkingHeader()
              finalizedReasoningElapsedMs = currentRoundReasoningElapsedMs
            }
            const md = ensureReplyBlock()
            turnFinalText = accumulated.length > 0 ? `${accumulated}\n\n_[cancelled]_` : "_[cancelled]_"
            md.content = prepareMarkdownForDisplay(turnFinalText)
            md.streaming = false
            transcriptWindow.updateItem(turnItemId, { pinned: false })
            stopSpinner("Interrupted.", theme.feedback.warning)
            updateChrome()
          }
        } else {
          hadError = true
          terminalTitle.setState("error")
          tabProgress.setError()
          if (
            accumulated.length === 0 &&
            accumulatedReasoning.length === 0 &&
            preToolSteps.length === 0 &&
            liveToolManager.getCompletedInputs().length === 0
          ) {
            transcriptWindow.removeById(turnItemId)
          } else {
            if (thinkingBlock && accumulatedReasoning.length > 0) {
              finalizedReasoningSnapshot = accumulatedReasoning.trim()
              finalizeThinkingHeader()
              finalizedReasoningElapsedMs = currentRoundReasoningElapsedMs
            }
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
        if (activeTurnLiveTools === liveToolManager) {
          activeTurnLiveTools = undefined
        }
        liveToolManager.dispose()
        blinkController.stop()
        stalledRetryTracker.reset()
        activeAbort = undefined
        activeTurnStreamTokens = 0
        if (spinnerTimer) {
          stopSpinner()
        }
        if (!closing) {
          refreshGitBranchAsync()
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
    if (closing) return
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
    approvalQueue.setComposerText(input.plainText)
    syncComposerVisualState()
  }

  input.onPaste = (event: PasteEvent) => {
    const decoded = new TextDecoder().decode(event.bytes)
    event.preventDefault()
    void handleComposerPaste(decoded, {
      pasteRegistry,
      imageRegistry,
      cwd: process.cwd()
    }).then((result) => {
      if (closing) return
      if (result.kind === "noop") {
        if (result.reason) {
          pushToast({ key: "paste-noop", tier: "info", message: result.reason, durationMs: 2_500 })
        }
        return
      }
      undoStack.recordDebounced(input.plainText, input.cursorOffset, {
        pasteRegistry,
        imageRegistry,
        force: true
      })
      input.insertText(result.textToInsert)
      if (result.kind === "image") {
        const first = result.attachments[0]
        pushToast({
          key: "paste-image",
          tier: "success",
          message: first
            ? `Attached ${first.token} (${Math.max(1, Math.round(first.byteLength / 1024))} KB)`
            : "Attached image from clipboard"
        })
      } else if (result.kind === "files") {
        pushToast({
          key: "paste-files",
          tier: "info",
          message: `Attached ${result.files.length} dragged ${result.files.length === 1 ? "path" : "paths"}`
        })
      } else if (result.collapsed) {
        pushToast({
          key: "paste-collapsed",
          tier: "info",
          message: `Collapsed paste into ${result.textToInsert} (expands on submit)`
        })
      }
      renderer.requestRender()
    })
  }

  input.onContentChange = () => {
    if (closing) return
    if (!suppressUndoRecord) {
      undoStack.recordDebounced(input.plainText, input.cursorOffset, {
        pasteRegistry,
        imageRegistry
      })
    }
    if (editorMode === "vim") {
      vimState = syncVimBuffer(vimState, input.plainText, input.cursorOffset)
    }
    const prevMode = activeComposerMode
    const nextMode = detectComposerMode(input.plainText)
    if (prevMode !== nextMode) {
      syncComposerVisualState()
      updateChrome()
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
    ghostController?.updateInput(input.plainText, input.cursorOffset)
    refreshAutocomplete()
    parkImeCursor()
    renderer.requestRender()
  }

  const restoreAutoStashedDraft = (): void => {
    const autoRestored = promptStash.consumeAutoRestore()
    if (!autoRestored) return
    if (autoRestored.pastes) {
      pasteRegistry.restoreSnapshot(autoRestored.pastes)
    }
    if (autoRestored.images) {
      imageRegistry.restoreSnapshot(autoRestored.images)
    }
    setComposerText(autoRestored.text, autoRestored.cursorOffset)
    pushToast({
      key: "stash-auto-restore",
      tier: "info",
      message: "Restored stashed draft.",
      durationMs: 2_500
    })
  }

  const submitCurrentComposer = (): void => {
    if (closing) return
    if (
      modalCoordinator.isOpen() ||
      resumePickerState ||
      activePickerState ||
      transcriptSearch.isActive()
    ) {
      return
    }
    if (panelSelectedIndex !== undefined) return
    if (
      approvalQueue.hasPending() &&
      !approvalQueue.isTypingGuardActive(undefined, input.plainText)
    ) {
      return
    }
    if (autocompleteItems.length > 0) {
      const selected = autocompleteItems[autocompleteIndex]
      if (selected && !selected.isHint) {
        const nextText = applyAutocompleteItem(input.plainText, selected)
        const alreadyExact = nextText.trim() === input.plainText.trim()
        closeAutocomplete()
        if (selected.submitImmediately || alreadyExact) {
          const toRun = alreadyExact ? input.plainText : nextText
          promptHistory.push(toRun)
          input.clear()
          undoStack.clear()
          approvalQueue.setComposerText("")
          syncComposerVisualState()
          restoreAutoStashedDraft()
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
    const isBashEscape = detectComposerMode(rawValue) === "bash"
    const pastesSnap = pasteRegistry.snapshot()
    const imagesSnap = imageRegistry.snapshot()
    const expandedPrompt = pasteRegistry.expandText(rawValue)
    const attachedImages = imageRegistry.extractReferencedAttachments(rawValue)
    promptHistory.push(expandedPrompt, { mode: isBashEscape ? "bash" : undefined })
    lastSubmittedPromptSnapshot = isBashEscape
      ? undefined
      : {
          expanded: expandedPrompt,
          raw: rawValue,
          pastes: pastesSnap,
          images: imagesSnap
        }
    pasteRegistry.clear()
    imageRegistry.clear()
    undoStack.clear()
    killRing.breakAccumulation()
    input.clear()
    if (editorMode === "vim") {
      vimState = resetVimForNewTurn(vimState, { mode: "insert" })
      applyVimCursorStyle()
      updateChrome()
    }
    approvalQueue.setComposerText("")
    syncComposerVisualState()
    restoreAutoStashedDraft()
    renderer.requestRender()
    if (isBashEscape) {
      void executeBashEscapePrompt(expandedPrompt)
      return
    }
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

  keymapDispatcher.setSlashCommandHandler((slashName) => {
    if (modalCoordinator.hasBlocking()) return false
    void runPrompt(`/${slashName}`)
    return true
  })

  keymapDispatcher.setFallbackHandler((command) => {
    const activeScroll = viewingSubagentId !== undefined ? subagentScrollBox : scrollBox

    // Approval layer is handled directly by ApprovalQueueController (with typing guard)
    if (
      command === "approval.allow" ||
      command === "approval.allowSession" ||
      command === "approval.deny" ||
      command === "approval.feedback" ||
      command === "approval.explain" ||
      command === "approval.debug"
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

    // Composer layer (all unblocked during streaming so user can edit/queue mid-turn!)
    if (command === "composer.openExternalEditor") {
      void runSuspendedExternalEditor(input.plainText, { expandPasteRegistry: true }).then((res) => {
        if (closing) return
        if (res.ok) {
          undoStack.recordDebounced(input.plainText, input.cursorOffset, {
            pasteRegistry,
            imageRegistry,
            force: true
          })
          setComposerText(res.text)
          pushToast({
            key: "external-editor",
            tier: "info",
            message: res.changed
              ? `Updated draft from ${res.editor}`
              : `Closed ${res.editor} (no changes)`
          })
        } else {
          pushToast({
            key: "external-editor-err",
            tier: "error",
            message: res.error ?? `Failed to open ${res.editor}`
          })
        }
        input.focus()
        renderer.requestRender()
      })
      return true
    }
    if (command === "composer.stashToggle") {
      const toggled = promptStash.toggle(input.plainText, {
        cursorOffset: input.cursorOffset,
        pastes: pasteRegistry.snapshot(),
        images: imageRegistry.snapshot(),
        autoRestoreAfterSubmit: true
      })
      if (toggled.action === "empty") {
        pushToast({
          key: "stash-empty",
          tier: "info",
          message: "Nothing to stash or restore (Ctrl+S)."
        })
        return true
      }
      undoStack.recordDebounced(input.plainText, input.cursorOffset, {
        pasteRegistry,
        imageRegistry,
        force: true
      })
      if (toggled.action === "restored" || toggled.action === "swapped") {
        if (toggled.snapshot?.pastes) {
          pasteRegistry.restoreSnapshot(toggled.snapshot.pastes)
        }
        if (toggled.snapshot?.images) {
          imageRegistry.restoreSnapshot(toggled.snapshot.images)
        }
        setComposerText(toggled.text, toggled.snapshot?.cursorOffset)
      } else {
        pasteRegistry.clear()
        imageRegistry.clear()
        setComposerText(toggled.text, 0)
      }
      pushToast({
        key: "stash-toggle",
        tier: "info",
        message:
          toggled.action === "stashed"
            ? promptStash.formatStashNotice()
            : toggled.action === "restored"
              ? "Restored stashed draft."
              : "Swapped composer draft with stash."
      })
      renderer.requestRender()
      return true
    }
    if (command === "composer.reverseHistorySearch") {
      if (wave3Modals.openModal("history-search", { args: input.plainText })) {
        return true
      }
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
      const prev = undoStack.undo(input.plainText, input.cursorOffset, {
        pastes: pasteRegistry.snapshot(),
        images: imageRegistry.snapshot()
      })
      if (!prev) return false
      if (prev.pastes) pasteRegistry.restoreSnapshot(prev.pastes)
      if (prev.images) imageRegistry.restoreSnapshot(prev.images)
      setComposerText(prev.text, prev.cursor)
      renderer.requestRender()
      return true
    }
    if (command === "composer.redo") {
      const next = undoStack.redo(input.plainText, input.cursorOffset, {
        pastes: pasteRegistry.snapshot(),
        images: imageRegistry.snapshot()
      })
      if (!next) return false
      if (next.pastes) pasteRegistry.restoreSnapshot(next.pastes)
      if (next.images) imageRegistry.restoreSnapshot(next.images)
      setComposerText(next.text, next.cursor)
      renderer.requestRender()
      return true
    }
    if (command === "composer.killToEol") {
      undoStack.recordDebounced(input.plainText, input.cursorOffset, {
        pasteRegistry,
        imageRegistry,
        force: true
      })
      const edited = killRing.killToEol(input.plainText, input.cursorOffset)
      if (edited.killedOrYanked.length > 0) {
        setComposerText(edited.text, edited.cursor)
        renderer.requestRender()
      }
      return true
    }
    if (command === "composer.killToBol") {
      undoStack.recordDebounced(input.plainText, input.cursorOffset, {
        pasteRegistry,
        imageRegistry,
        force: true
      })
      const edited = killRing.killToBol(input.plainText, input.cursorOffset)
      if (edited.killedOrYanked.length > 0) {
        setComposerText(edited.text, edited.cursor)
        renderer.requestRender()
      }
      return true
    }
    if (command === "composer.killWordBackward") {
      undoStack.recordDebounced(input.plainText, input.cursorOffset, {
        pasteRegistry,
        imageRegistry,
        force: true
      })
      const edited = killRing.killWordBackward(input.plainText, input.cursorOffset)
      if (edited.killedOrYanked.length > 0) {
        setComposerText(edited.text, edited.cursor)
        renderer.requestRender()
      }
      return true
    }
    if (command === "composer.killWordForward") {
      undoStack.recordDebounced(input.plainText, input.cursorOffset, {
        pasteRegistry,
        imageRegistry,
        force: true
      })
      const edited = killRing.killWordForward(input.plainText, input.cursorOffset)
      if (edited.killedOrYanked.length > 0) {
        setComposerText(edited.text, edited.cursor)
        renderer.requestRender()
      }
      return true
    }
    if (command === "composer.yank") {
      const yanked = killRing.yank(input.plainText, input.cursorOffset)
      if (!yanked) return false
      undoStack.recordDebounced(input.plainText, input.cursorOffset, {
        pasteRegistry,
        imageRegistry,
        force: true
      })
      setComposerText(yanked.text, yanked.cursor)
      renderer.requestRender()
      return true
    }
    if (command === "composer.yankPop") {
      const popped = killRing.yankPop(input.plainText, input.cursorOffset)
      if (!popped) return false
      undoStack.recordDebounced(input.plainText, input.cursorOffset, {
        pasteRegistry,
        imageRegistry,
        force: true
      })
      setComposerText(popped.text, popped.cursor)
      renderer.requestRender()
      return true
    }
    if (command === "composer.pasteImage") {
      void imageRegistry.pasteFromClipboard().then((res) => {
        if (closing) return
        if (res.ok) {
          undoStack.recordDebounced(input.plainText, input.cursorOffset, {
            pasteRegistry,
            imageRegistry,
            force: true
          })
          const prefix = input.plainText.length > 0 && !input.plainText.endsWith(" ") ? " " : ""
          input.insertText(`${prefix}${res.attachment.token} `)
          pushToast({
            key: "paste-image",
            tier: "success",
            message: `Attached ${res.attachment.token} (${Math.max(1, Math.round(res.attachment.byteLength / 1024))} KB)`
          })
        } else {
          pushToast({ key: "paste-image-err", tier: "info", message: res.reason })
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
      pushToast({
        key: "perm-mode",
        tier: next === "bypassPermissions" ? "warning" : "info",
        message: `Permission mode: ${formatPermissionModeLabel(next)}`
      })
      updateChrome()
      return true
    }
    if (command === "global.toggleThinking") {
      verboseTranscript = !verboseTranscript
      if (activeTurnLiveTools) {
        activeTurnLiveTools.rerenderAll(renderer, buildToolRenderContext())
      }
      // Remount static turns FIRST so old turnBox ThinkingBlocks are cleanly disposed
      // before destroyed Yoga nodes can be animated, then toggle only surviving live blocks.
      transcriptWindow.remountVisible({ preserveScroll: true, includePinned: false })
      pruneDestroyedThinkingBlocks()
      for (const block of thinkingBlocks) {
        if (block.isOpen() !== verboseTranscript) {
          block.setOpen(verboseTranscript, true)
        }
      }
      pushToast({
        key: "verbose-toggle",
        tier: "info",
        dedupeMode: "replace",
        message: verboseTranscript
          ? "Verbose transcript ON (Ctrl+O to collapse)"
          : "Compact transcript mode (Ctrl+O to expand)"
      })
      renderer.requestRender()
      return true
    }
    if (command === "global.backgroundTask") {
      if (!session || !turnGuard.isActive()) return false
      void session.promoteForegroundTask().then((promoted) => {
        if (closing) return
        if (promoted) {
          pushToast({
            key: "bg-task",
            tier: "info",
            message: `Backgrounded ${promoted.kind} (${promoted.taskId}) — run /tasks to inspect.`
          })
        } else {
          pushToast({
            key: "bg-task-none",
            tier: "info",
            message: "No foreground bash or subagent task to background."
          })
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
    if (command === "global.scrollUp" || command === "transcript.pageUp") {
      activeScroll.scrollBy(-PAGE_SCROLL_LINES)
      if (activeScroll === scrollBox) {
        checkTranscriptScrollVirtualization()
      }
      renderer.requestRender()
      return true
    }
    if (command === "global.scrollDown" || command === "transcript.pageDown") {
      activeScroll.scrollBy(PAGE_SCROLL_LINES)
      if (activeScroll === scrollBox) {
        checkTranscriptScrollVirtualization()
      }
      renderer.requestRender()
      return true
    }
    if (command === "transcript.jumpBottom") {
      jumpTranscriptToBottom()
      return true
    }
    if (command === "global.transcriptSearch") {
      openTranscriptSearch("")
      return true
    }
    if (command === "global.openModelPicker") {
      if (!wave3Modals.openModal("model")) {
        openModelPicker()
      }
      return true
    }
    if (command === "global.openThemePicker") {
      openThemePicker()
      return true
    }
    if (command === "global.openConfigPicker") {
      if (!wave3Modals.openModal("config")) {
        openConfigPicker()
      }
      return true
    }
    if (command === "global.openMcpPicker") {
      if (!wave3Modals.openModal("mcp")) {
        openMcpPicker()
      }
      return true
    }
    if (command === "global.openGlobalSearch") {
      wave3Modals.openModal("search", { args: input.plainText })
      return true
    }
    if (command === "global.openRewind") {
      openRewindModal()
      return true
    }
    if (command === "global.suspend") {
      void suspendToShell()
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
      const selectedText = renderer.hasSelection
        ? (renderer.getSelection()?.getSelectedText() ?? "")
        : ""
      const outcome = handleSelectionAwareCtrlC({
        hasSelection: renderer.hasSelection,
        selectedText,
        clearSelection: () => {
          lastAutoCopiedSelection = ""
          renderer.clearSelection()
        },
        onCopied: (res, text) => {
          pushToast({
            key: "clipboard-copy",
            tier: "info",
            dedupeMode: "replace",
            message: res.ok
              ? `Copied selection (${text.length} ${text.length === 1 ? "char" : "chars"})`
              : "Selection cleared"
          })
        },
        isTurnActive: turnGuard.isActive() && activeAbort !== undefined,
        onAbortTurn: () => {
          approvalQueue.denyAllPending("Interrupted by user")
          activeAbort?.abort()
          stopSpinner("Interrupted. Press Ctrl+C again to exit.", theme.feedback.warning)
        },
        composerText: input.plainText,
        onClearComposer: () => {
          input.clear()
          pasteRegistry.clear()
          imageRegistry.clear()
          approvalQueue.setComposerText("")
          syncComposerVisualState()
          stopSpinner("Cleared input. Press Ctrl+C again to exit.", theme.feedback.warning)
        },
        lastCtrlCAt,
        onWarnExit: () => {
          stopSpinner("Press Ctrl+C again to exit Psionic Code.", theme.feedback.warning)
        },
        onExit: () => {
          void finishAndExit()
        }
      })
      lastCtrlCAt = outcome.lastCtrlCAt
      return true
    }

    return false
  })

  keymapDispatcher.startWatching((reloadResult) => {
    if (closing) return
    if (reloadResult.warnings.length > 0) {
      pushToast({
        key: "keymap-reload",
        tier: "warning",
        message: `Reloaded keybindings with ${reloadResult.warnings.length} warning(s): ${reloadResult.warnings[0]?.message ?? ""}`
      })
    } else {
      pushToast({
        key: "keymap-reload",
        tier: "info",
        message: `Reloaded keybindings (${reloadResult.bindingCount} bindings).`
      })
    }
  })

  renderer.keyInput.on("keypress", (key: KeyEvent) => {
    // 0. Unified Modal Stack (blocking TrustDialog > RewindModal / PlanApprovalModal / QuestionModal)
    if (modalCoordinator.isOpen()) {
      key.preventDefault()
      modalCoordinator.dispatchKey({
        name: key.name,
        sequence: key.sequence,
        ctrl: key.ctrl,
        meta: key.meta,
        shift: key.shift,
        raw: key.raw
      })
      if (!modalCoordinator.isOpen()) {
        syncActiveViewport()
        input.focus()
      }
      renderer.requestRender()
      return
    }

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
      const handled = approvalQueue.handleKey(key, {
        composerText: input.plainText,
        passthroughComposerOnTypingGuard: true
      })
      if (handled.handled) {
        key.preventDefault()
        return
      }
    }

    // 2.6. Wave 3 global shortcuts: `?` quick shortcuts on empty input, `Ctrl+Shift+P` global search,
    // hold-Spacebar `/voice` push-to-talk, and GhostSuggestion Tab/Right accept.
    if (!resumePickerState && !activePickerState && !modalCoordinator.isOpen()) {
      if (
        key.ctrl &&
        !key.meta &&
        !key.shift &&
        key.name === "d" &&
        input.plainText.length === 0 &&
        !turnGuard.isActive() &&
        !approvalQueue.hasPending()
      ) {
        key.preventDefault()
        void finishAndExit()
        return
      }
      if (key.ctrl && key.shift && !key.meta && key.name === "p") {
        key.preventDefault()
        wave3Modals.openModal("search", { args: input.plainText })
        return
      }
      if (
        !key.ctrl &&
        !key.meta &&
        key.sequence === "?" &&
        input.plainText.length === 0 &&
        autocompleteItems.length === 0
      ) {
        key.preventDefault()
        wave3Modals.openModal("shortcuts")
        return
      }
      if (
        voiceController?.isEnabled() &&
        key.name === "escape" &&
        voiceController.getSnapshot().state !== "idle"
      ) {
        const escRes = voiceController.handleKey({
          eventType: "press",
          name: "escape",
          sequence: key.sequence
        })
        if (escRes.consumed) {
          key.preventDefault()
          return
        }
      }
      if (
        voiceController?.isEnabled() &&
        !key.ctrl &&
        !key.meta &&
        voiceController.shouldRouteComposerKey(key.name || key.sequence || "", input.plainText)
      ) {
        voiceWarmupStrippedInCallback = false
        const res = voiceController.handleKey({
          eventType:
            (key as { readonly eventType?: string }).eventType === "release"
              ? "release"
              : key.repeated
                ? "repeat"
                : "press",
          name: "space",
          sequence: " "
        })
        if (
          res.stripWarmupSpaces &&
          res.stripWarmupSpaces > 0 &&
          !voiceWarmupStrippedInCallback
        ) {
          const s = stripTrailingWarmupSpaces(
            input.plainText,
            res.stripWarmupSpaces,
            input.cursorOffset
          )
          if (s.stripped > 0) {
            setComposerText(s.text, s.cursorOffset)
            parkImeCursor()
            renderer.requestRender()
          }
        }
        if (res.consumed) {
          key.preventDefault()
          return
        }
      }
      if (
        autocompleteItems.length === 0 &&
        !key.ctrl &&
        !key.meta &&
        (key.name === "tab" || key.name === "right") &&
        input.cursorOffset === input.plainText.length
      ) {
        const trigger = key.name === "tab" ? "tab" : "right"
        const accepted = ghostController?.accept(trigger, input.plainText, input.cursorOffset)
        if (accepted && accepted.accepted) {
          key.preventDefault()
          setComposerText(accepted.nextText, accepted.cursorOffset)
          parkImeCursor()
          renderer.requestRender()
          return
        }
      }
    }

    // 3. Determine active keymap layer context
    const approvalCapturesFocus =
      approvalQueue.hasPending() && !approvalQueue.isTypingGuardActive(undefined, input.plainText)
    const currentContext = approvalCapturesFocus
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
        const lcp = applyAutocompleteTabLcp(input.plainText, autocompleteItems, autocompleteIndex)
        if (lcp.applied) {
          undoStack.recordDebounced(input.plainText, input.cursorOffset, {
            pasteRegistry,
            imageRegistry,
            force: true
          })
          if (lcp.lcpExpanded || lcp.exactItem?.kind === "directory") {
            setComposerText(lcp.text, lcp.cursor)
            refreshAutocomplete()
          } else {
            closeAutocomplete()
            setComposerText(lcp.text, lcp.cursor)
          }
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

    // 4.5. `\` + Enter continuation newline in composer
    if (
      currentContext === "composer" &&
      (key.name === "return" || key.name === "kpenter") &&
      !key.shift &&
      !key.ctrl &&
      !key.meta
    ) {
      const cont = applyBackslashEnterContinuation(input.plainText, input.cursorOffset)
      if (cont.applied) {
        key.preventDefault()
        undoStack.recordDebounced(input.plainText, input.cursorOffset, {
          pasteRegistry,
          imageRegistry,
          force: true
        })
        setComposerText(cont.text, cont.cursor)
        renderer.requestRender()
        return
      }
    }

    // 4.6. Atomic `[Pasted text #N]` / `[Image #N]` pill editing & cursor snap
    if (
      currentContext === "composer" &&
      (editorMode !== "vim" || vimState.mode === "insert") &&
      !key.ctrl &&
      !key.meta
    ) {
      if (key.name === "backspace") {
        const res = deletePillBackward(input.plainText, input.cursorOffset)
        if (res.deletedPill) {
          key.preventDefault()
          undoStack.recordDebounced(input.plainText, input.cursorOffset, {
            pasteRegistry,
            imageRegistry,
            force: true
          })
          setComposerText(res.text, res.cursor)
          renderer.requestRender()
          return
        }
      } else if (key.name === "delete") {
        const res = deletePillForward(input.plainText, input.cursorOffset)
        if (res.deletedPill) {
          key.preventDefault()
          undoStack.recordDebounced(input.plainText, input.cursorOffset, {
            pasteRegistry,
            imageRegistry,
            force: true
          })
          setComposerText(res.text, res.cursor)
          renderer.requestRender()
          return
        }
      } else if (key.name === "left" || key.name === "right") {
        const dir = key.name === "left" ? "left" : "right"
        const targetOffset = dir === "left" ? input.cursorOffset - 1 : input.cursorOffset + 1
        if (findPillAtOffset(input.plainText, targetOffset)) {
          key.preventDefault()
          const snapped = snapCursorOutsidePill(input.plainText, targetOffset, dir)
          input.cursorOffset = snapped
          renderer.requestRender()
          return
        }
      }
    }

    // 5. Vim editor mode in composer (unblocked during streaming, supports Ctrl+[ & Insert dot-repeat)
    if (currentContext === "composer" && editorMode === "vim") {
      const vimKey: VimKeyInput = {
        name: key.name,
        sequence: key.sequence,
        ctrl: key.ctrl,
        meta: key.meta,
        shift: key.shift
      }
      if (shouldVimInterceptKey(vimState, vimKey)) {
        const synced = syncVimBuffer(vimState, input.plainText, input.cursorOffset)
        const reduced = reduceVimKey(synced, vimKey, {
          wrapWidth: Math.max(20, (input.width || renderer.width || 80) - 6)
        })
        if (reduced.consumed) {
          key.preventDefault()
          vimState = reduced.state
          applyVimCursorStyle()
          if (reduced.action === "submit") {
            submitCurrentComposer()
            return
          }
          if (reduced.action === "help") {
            wave3Modals.openModal("shortcuts")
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
      } else if (vimState.mode === "insert" && !key.ctrl && !key.meta) {
        vimState = recordVimInsertKey(vimState, vimKey)
      }
    }

    // 5.5. Double-Esc (`Esc+Esc`) on empty idle composer opens 2-step RewindModal
    if (
      currentContext === "composer" &&
      key.name === "escape" &&
      !key.ctrl &&
      !key.meta &&
      !turnGuard.isActive() &&
      input.plainText.trim().length === 0 &&
      autocompleteItems.length === 0 &&
      viewingSubagentId === undefined
    ) {
      if (doubleEscDetector.recordEscape()) {
        key.preventDefault()
        openRewindModal()
        return
      }
    } else if (key.name !== "escape") {
      doubleEscDetector.reset()
    }

    // 5.75. Direct readline kill-ring shortcuts in composer (`Ctrl+K`, `Ctrl+U`, `Ctrl+W`, `Alt+Backspace`, `Alt+D`)
    if (currentContext === "composer" && !keymapDispatcher.hasPendingSequence()) {
      const kr = dispatchComposerKillRingKey(killRing, input.plainText, input.cursorOffset, {
        name: key.name,
        ctrl: key.ctrl,
        meta: key.meta,
        shift: key.shift
      })
      if (kr.handled && kr.action !== "yank" && kr.action !== "yankPop") {
        key.preventDefault()
        if (kr.text !== input.plainText || kr.cursor !== input.cursorOffset) {
          undoStack.recordDebounced(input.plainText, input.cursorOffset, {
            pasteRegistry,
            imageRegistry,
            force: true
          })
          setComposerText(kr.text, kr.cursor)
          renderer.requestRender()
        }
        return
      }
    }

    // Break kill-ring accumulation before dispatching non-kill/non-yank keys
    const isKillOrYankKey =
      (key.ctrl &&
        (key.name === "k" || key.name === "u" || key.name === "w" || key.name === "y")) ||
      (key.meta && (key.name === "y" || key.name === "d" || key.name === "backspace"))
    if (!isKillOrYankKey) {
      killRing.breakAccumulation()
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
    if (
      approvalQueue.hasPending() &&
      !approvalQueue.isTypingGuardActive(undefined, input.plainText)
    ) {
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
      isComposerAtFirstVisualRow(input)
    ) {
      if (input.plainText.trim().length === 0 && promptQueue.size > 0) {
        const popped = promptQueue.popLatestForEdit()
        if (popped) {
          key.preventDefault()
          const restoredText = popped.displayUserText ?? popped.text
          if (popped.images && popped.images.length > 0) {
            const restoredEntries: Array<ComposerImageAttachment> = popped.images.map((img, i) => {
              const idMatch = /\[Image #(\d+)\]/.exec(img.label ?? "")
              const id = idMatch && idMatch[1] ? Number.parseInt(idMatch[1], 10) : i + 1
              return {
                id,
                token: img.label ?? `[Image #${id}]`,
                mediaType: img.mediaType,
                dataBase64: img.dataBase64,
                byteLength: Math.floor((img.dataBase64.length * 3) / 4),
                source: "queue"
              }
            })
            imageRegistry.restoreSnapshot(restoredEntries)
          }
          pendingHistoryText = restoredText
          setComposerText(restoredText)
          approvalQueue.setComposerText(restoredText)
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
      isComposerAtLastVisualRow(input)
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
      approvalQueue.setComposerText(input.plainText)
      approvalQueue.recordComposerKeystroke()
    }
  })

  await exitPromise
}
