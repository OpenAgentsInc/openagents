/**
 * Layer 7 — Interactive fullscreen `@opentui/core` chat application facade (`TC-02`).
 *
 * Decomposed into clean topical modules under `./chatApp/*`:
 * - `./chatApp/typesAndEnvSetup.ts`: shared options/handle types, OpenTUI render-lib discovery,
 *   lazy MCP proxy, TBench autocomplete hydration, and wallet footer badge coordinator
 * - `./chatApp/slashAndBashActions.ts`: slash command, cloud auth, `/tui`, `/export`, `/diff`,
 *   `/checkpoint`, `/theme`, `/config`, `!bash` escape, `/todos`, and `/plugin-studio` handlers
 * - `./chatApp/turnStreamRunner.ts`: session selection/boot, idle prewarm spinner, prompt
 *   queue/steer dispatch, and `session.streamTurn` (`ChatTurnEvent.match`) + continuations
 * - `./chatApp/launchChatTui.ts`: OpenTUI shell layout, `ARC-05` `PluginTuiSlotRegistry`,
 *   controllers wiring, and clean shutdown lifecycle
 */
export {
  StalledRetryTracker, applyLiveScreenModeToRenderer, buildAgentAutocompleteOptions, buildHudFooterSnapshot,
  formatJumpToBottomLabel, formatStickyPromptText, isThemePreferenceName, openExternalLinkSafe,
  parseRetryCountdownNotice, resolveEffectiveReducedMotion, resolveLiveThemePreset, resolveSessionColorBorderToken,
  type HudFooterSnapshot, type RetryCountdownSpec, type StalledRetryState
} from "./chromeHelpers.ts"
export {
  SkillSelectionHistory, extractSkillMentionAtCursor, formatSkillSourceBadge,
  type SkillAutocompleteOption, type SkillMentionMatch
} from "./autocomplete.ts"
export {
  applyBackslashEnterContinuation, computeImeCursorParkPosition, dispatchComposerKillRingKey,
  executeBashEscapeCommand, formatBashEscapeContextBlock, handleSelectionAwareCtrlC,
  isComposerAtFirstVisualRow, isComposerAtLastVisualRow,
  type BashEscapeExecutionResult, type ImeCursorParkPosition, type SelectionAwareCtrlCOptions, type SelectionAwareCtrlCOutcome
} from "./composerController.ts"
export { buildContextWindowMeterStyledText, buildPermissionModePillStyledText, formatTurnMetrics } from "./layout.ts"
export {
  WAVE3_MODAL_IDS, createChatAppModalCoordinator, createSearchablePickerModalDescriptor, createWave3ModalDispatcher,
  getLoadedModalModuleKeys, persistHooksToSettingsByScope, persistSettingsPatchToScope, preloadAllModalModules,
  resetModalModuleCacheForTests, resolveScopeSettingsFilePath,
  type ChatAppModalCoordinator, type ModalCustomRenderer, type Wave3ModalDispatcher, type Wave3ModalDispatcherDeps, type Wave3ModalId
} from "./modalDispatcher.ts"
export {
  KeyedListSlot, RenderSlot, createTuiSessionStore, evictChildFromContainer, makeTuiSessionStore,
  projectTurnPartsToSegments, reconstructTurnRecordsFromChatHistory, registerNodeCleanup, replayLoadedSessionToTurnRecords,
  type KeyedChildSpec, type PlannedTurnSegment, type SlotChildLike, type SlotContainerLike,
  type TuiSessionState, type TuiSessionStore, type TurnPart, type TurnRecord
} from "./state/index.ts"
export {
  ChatAppToolStreamManager, planStaticTurnSegments, reconstructTurnsFromChatHistory, restoredToolCallToRenderInput,
  type PlannedStaticTurnSegment, type ReconstructedHistoryTurn, type StaticTurnPreToolStep, type StaticTurnSnapshot
} from "./transcriptController.ts"
export { createUiEffectRunner, type UiEffectErrorRecord, type UiEffectRunner, type UiEffectRunnerOptions } from "./uiEffectRunner.ts"
export { MAX_TUI_SLOT_NODES, MAX_TUI_SLOT_SERIALIZED_BYTES, PluginTuiSlotRegistry } from "./pluginSlots.ts"

import * as path from "node:path"
import type { SlashActionResult } from "../chat/commandRegistry.ts"
import type { SubagentRecordView } from "../contracts/sessionView.ts"
import { writeOsc52Clipboard } from "./terminalProtocol.ts"
import { launchChatTui as launchChatTuiImpl } from "./chatApp/launchChatTui.ts"
import {
  errorToString,
  type ChatAppContext,
  type ChatTuiRuntimeHandle,
  type LaunchChatTuiOptions
} from "./chatApp/typesAndEnvSetup.ts"

export type { ChatTuiRuntimeHandle, LaunchChatTuiOptions }

export async function executeChatTuiExportAction(
  ctx: ChatAppContext,
  action: Extract<SlashActionResult, { readonly kind: "export" }>,
  opts: { readonly isMidTurn?: boolean } = {}
): Promise<void> {
  const { chrome, transcript } = ctx
  const session = ctx.getSession()
  const theme = ctx.getTheme()
  const isMidTurn = opts.isMidTurn ?? (session?.hasActiveTurn() ?? false)
  if (!session) {
    transcript.appendNotice("No active session to export yet.", theme.feedback.warning)
    if (!isMidTurn) chrome.stopSpinner("No active session to export yet.", theme.feedback.warning)
    return
  }
  try {
    const { copyPathToClipboard, exportSession, exportSubagentAtif, formatExportNotice } = await import("../chat/atif.ts")
    const viewingSubagentId = ctx.getViewingSubagentId()
    const viewedSubagent = viewingSubagentId !== undefined && !action.allSubagents && action.format !== "markdown"
      ? session.getSubagentRegistry().get(viewingSubagentId)
      : undefined
    const exported = viewedSubagent
      ? exportSubagentAtif({
          record: viewedSubagent as any, cwd: process.cwd(), provider: session.getEndpoint().provider,
          format: action.format && action.format !== "markdown" ? action.format : undefined,
          outputPath: action.outputPath, redact: action.redact, force: action.force
        })
      : (() => {
          const stats = session.getExportStats()
          return exportSession({
            sessionId: session.getSessionId(), cwd: process.cwd(), model: session.getEndpoint().model,
            provider: session.getEndpoint().provider, history: session.getExportHistory(),
            startedAt: session.getStartedAt(), executionMode: session.getMode(), reasoningEffort: session.getReasoningEffort(),
            totalInputTokens: stats.totalInputTokens, totalOutputTokens: stats.totalOutputTokens,
            state: isMidTurn ? "interrupted" : "ended", subagents: session.getSubagentRegistry().listAll() as ReadonlyArray<SubagentRecordView> as any,
            goal: session.getGoalStore().getGoal(), persistentMode: session.isPersistentMode(),
            decisionReceipts: session.getDecisionReceipts(), policyManifest: session.getPolicyManifest(),
            componentSpans: session.getComponentSpans(), format: action.format,
            outputPath: action.outputPath, redact: action.redact, force: action.force
          })
        })()
    const copied = copyPathToClipboard(exported.filePath) || writeOsc52Clipboard(exported.filePath)
    transcript.appendNotice(
      formatExportNotice(exported, viewedSubagent ? { copied, subagentLabel: `${viewedSubagent.subagentType} (${viewedSubagent.id})` } : { copied }),
      theme.feedback.success
    )
    if (!isMidTurn) chrome.stopSpinner(`Exported ${path.basename(exported.filePath)}${copied ? " (path copied)" : ""}`, theme.feedback.success)
  } catch (error) {
    const msg = errorToString(error)
    transcript.appendNotice(`Export failed: ${msg}`, theme.feedback.error)
    if (!isMidTurn) chrome.stopSpinner(`Export failed: ${msg}`, theme.feedback.error)
  }
}

export async function launchChatTui(options: LaunchChatTuiOptions = {}): Promise<void> {
  await launchChatTuiImpl(options, executeChatTuiExportAction)
}
