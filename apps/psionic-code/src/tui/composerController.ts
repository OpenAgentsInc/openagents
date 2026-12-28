/**
 * Single-mode readline composer controller, `@`/pill cursor snapping,
 * autocomplete popup, kill-ring / undo / stash / paste-cache, `Ctrl+R` history
 * search, ghost prompt, double-Esc Rewind guard, `!bash` escape helpers, and
 * keymap routing extracted from `chatApp.ts`.
 */
import {
  BoxRenderable,
  TextRenderable,
  fg,
  t,
  type CliRenderer,
  type PasteEvent
} from "@opentui/core"
import { cloudCapabilities } from "#capabilities/cloud"
import { PromptHistoryController, type PromptHistoryPasteRef } from "../chat/history.ts"
import { formatPermissionModeLabel, nextPermissionMode } from "../chat/permissions.ts"
import { saveStoredPreferences } from "../chat/preferences.ts"
import {
  SkillSelectionHistory,
  WorkspaceFileIndex,
  applyAutocompleteItem,
  computeAutocompleteItems,
  computeProgressiveArgHint,
  preserveAutocompleteSelection,
  renderAutocompletePopup,
  type AgentAutocompleteOption,
  type AutocompleteItem,
  type McpResourceAutocompleteOption
} from "./autocomplete.ts"
import { getHostActiveSlashCommandDescriptors } from "../plugins/coreCommandContributors.ts"
import { buildAgentAutocompleteOptions, resolveSessionColorBorderToken } from "./chromeHelpers.ts"
import {
  ComposerKillRing,
  ComposerUndoStack,
  DEFAULT_UNDO_DEBOUNCE_MS,
  ImageAttachmentRegistry,
  PasteRegistry,
  PromptStash,
  ReverseHistorySearch,
  TRUNCATED_INPUT_CHAR_THRESHOLD,
  cleanupOldImageCaches,
  computeNextAttachmentIdFromTexts,
  handleComposerPaste,
  snapOffsetOutOfPill,
  type ComposerImageAttachment,
  type StoredPasteEntry
} from "./composerHelpers.ts"
import {
  applyBackslashEnterContinuation,
  attachComposerKeyInterceptors,
  BUSY_COMPOSER_PLACEHOLDER,
  computeImeCursorParkPosition,
  createPillHighlightSynchronizer,
  DEFAULT_COMPOSER_PLACEHOLDER,
  dispatchComposerKillRingKey,
  executeBashEscapeCommand,
  findRenderableById,
  formatBashEscapeContextBlock,
  handleSelectionAwareCtrlC,
  isComposerAtFirstVisualRow,
  isComposerAtLastVisualRow,
  PAGE_SCROLL_LINES,
  type BashEscapeExecutionResult,
  type ComposerController,
  type ComposerControllerDeps,
  type ImeCursorParkPosition,
  type SelectionAwareCtrlCOptions,
  type SelectionAwareCtrlCOutcome,
  type SubmittedPromptSnapshot
} from "./composerControllerHelpers.ts"
import { GhostSuggestionController } from "./ghostSuggestions.ts"
import { KeymapDispatcher } from "./keymap.ts"
import {
  PSIONIC_GLYPHS,
  detectComposerMode,
  formatModelDisplayName,
  getComposerChromeStyle,
  type ComposerMode
} from "./layout.ts"
import { configureModalOverlayContainer } from "./modalPrimitives.ts"
import type { PromptDeliveryMode } from "./promptQueue.ts"
import { DoubleEscDetector } from "./rewindModal.ts"
import { configureToastOverlayContainer } from "./toastQueue.ts"

export {
  applyBackslashEnterContinuation,
  BUSY_COMPOSER_PLACEHOLDER,
  computeImeCursorParkPosition,
  DEFAULT_COMPOSER_PLACEHOLDER,
  dispatchComposerKillRingKey,
  executeBashEscapeCommand,
  formatBashEscapeContextBlock,
  handleSelectionAwareCtrlC,
  isComposerAtFirstVisualRow,
  isComposerAtLastVisualRow,
  type BashEscapeExecutionResult,
  type ComposerController,
  type ComposerControllerDeps,
  type ImeCursorParkPosition,
  type SelectionAwareCtrlCOptions,
  type SelectionAwareCtrlCOutcome,
  type SubmittedPromptSnapshot
}

export function createComposerController(
  rawDeps: Omit<ComposerControllerDeps, "isTurnActive"> & {
    readonly isTurnActive: () => boolean
    readonly onComposerContentChanged?: ((text: string) => void) | undefined
  }
): ComposerController {
  const deps = rawDeps
  const { renderer, input, inputBox, promptGlyph, autocompleteBox } = deps
  const effectiveCwd = deps.cwd ?? process.cwd()
  const nowFn = deps.now ?? Date.now
  const persistAttachments = deps.persistPromptHistory !== false
  const pasteRegistry = new PasteRegistry({
    persistToDisk: persistAttachments,
    ...(deps.homeDir ? { homeDir: deps.homeDir } : {})
  })
  const imageRegistry = new ImageAttachmentRegistry({
    persistToDisk: persistAttachments,
    ...(deps.homeDir ? { homeDir: deps.homeDir } : {}),
    sessionId: deps.getSession()?.getSessionId()
  })
  const promptStash = new PromptStash()
  const killRing = new ComposerKillRing()
  const undoStack = new ComposerUndoStack({ debounceMs: DEFAULT_UNDO_DEBOUNCE_MS })
  const reverseSearch = new ReverseHistorySearch()
  const doubleEscDetector = new DoubleEscDetector({ now: nowFn })
  const promptHistory = new PromptHistoryController({
    project: effectiveCwd,
    ...(deps.persistPromptHistory !== undefined ? { persist: deps.persistPromptHistory } : {}),
    ...(deps.homeDir ? { homeDir: deps.homeDir } : {})
  })
  const workspaceFileIndex = new WorkspaceFileIndex(effectiveCwd)
  const skillSelectionHistory = new SkillSelectionHistory()
  if (deps.warmWorkspaceIndex !== false) {
    void workspaceFileIndex.warmAsync()
  }

  deps.modalCoordinator.stack.attachRenderer(renderer)
  deps.getApprovalQueue().setComposerFocusProbe(() => renderer.currentFocusedEditor === input)

  const toastSlotNode = findRenderableById(renderer.root, "psionic-toast-slot")
  if (toastSlotNode instanceof BoxRenderable) {
    configureToastOverlayContainer(renderer, toastSlotNode, deps.getTheme())
  }
  const modalSlotNode = findRenderableById(renderer.root, "psionic-modal-overlay")
  if (modalSlotNode instanceof BoxRenderable) {
    configureModalOverlayContainer(renderer, modalSlotNode, deps.getTheme(), { absolute: false })
  }

  let keymapDispatcherInstance: KeymapDispatcher | undefined
  let modeCleanups: Array<() => void> = []
  let offKeyBefore: (() => void) | undefined
  let offKeyAfter: (() => void) | undefined
  let earlyRawInputHandler: ((sequence: string) => boolean) | undefined

  let activeComposerMode: ComposerMode = "prompt"
  let autocompleteItems: ReadonlyArray<AutocompleteItem> = []
  let autocompleteIndex = 0
  let autocompleteUserNavigated = false
  let pendingHistoryText: string | undefined
  let savedHistoryDraftAttachments:
    | {
        readonly pastes: ReadonlyArray<StoredPasteEntry>
        readonly images: ReadonlyArray<ComposerImageAttachment>
      }
    | undefined
  let suppressUndoRecord = false
  let suppressAutocompleteOnSet = false
  let suppressPruneOnSet = false
  let lastCtrlCAt = 0
  let lastSubmittedPromptSnapshot: SubmittedPromptSnapshot | undefined
  const pillHighlights = createPillHighlightSynchronizer({
    renderer,
    input,
    inputBox,
    getTheme: deps.getTheme,
    isClosing: deps.isClosing
  })
  const syncComposerPillDecorations = pillHighlights.sync

  const recordUndoForce = (): void => {
    undoStack.recordDebounced(input.plainText, input.cursorOffset, {
      pasteRegistry,
      imageRegistry,
      force: true
    })
  }

  const ghostController = new GhostSuggestionController({
    commands: () => {
      const session = deps.getSession()
      return session
        ? session
            .getCommandRegistry()
            .listDescriptors()
            .map((d) => ({ name: d.name, description: d.description, argsHint: d.argumentHint }))
        : []
    },
    getHistoryRecords: () => promptHistory.getRecords(),
    theme: deps.getTheme(),
    onChange: (ghostState) => {
      if (deps.isClosing()) return
      if (ghostState.active?.suffix && input.plainText.length === 0)
        input.placeholder = ghostState.active.fullText
      else if (input.plainText.length === 0) input.placeholder = DEFAULT_COMPOSER_PLACEHOLDER
      renderer.requestRender()
    }
  })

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
      /* Best-effort CJK IME physical cursor parking */
    }
  }

  const closeAutocomplete = (): void => {
    autocompleteUserNavigated = false
    if (autocompleteItems.length === 0) return
    autocompleteItems = []
    autocompleteIndex = 0
    renderAutocompletePopup(
      renderer,
      autocompleteBox,
      deps.getTheme(),
      autocompleteItems,
      autocompleteIndex
    )
    renderer.requestRender()
  }

  const collectAgentAutocompleteOptions = (): ReadonlyArray<AgentAutocompleteOption> =>
    buildAgentAutocompleteOptions(deps.getSession()?.getCustomAgentProfiles() ?? [])

  const collectMcpResourceAutocompleteOptions =
    (): ReadonlyArray<McpResourceAutocompleteOption> => {
      const out: Array<McpResourceAutocompleteOption> = []
      for (const server of deps.mcpManager.listServers()) {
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
    if (deps.isClosing()) return
    if (
      deps.modalCoordinator.isOpen() ||
      deps.getPanelSelectedIndex() !== undefined ||
      deps.getApprovalQueue().hasPending()
    ) {
      closeAutocomplete()
      return
    }
    const text = input.plainText
    const session = deps.getSession()
    const commands = session
      ? session.getSlashCommandDescriptors()
      : getHostActiveSlashCommandDescriptors()
    const ep = session?.getEndpoint()
    const hasAt = text.includes("@")
    const hasDollar = text.includes("$")
    const skills = hasDollar
      ? deps.getSkills
        ? deps.getSkills()
        : session?.getSkills()
      : undefined
    const next = computeAutocompleteItems(text, {
      cursorOffset: input.cursorOffset,
      commands,
      workspaceFiles: hasAt
        ? workspaceFileIndex.querySync(undefined, {
            onUpdated: () => {
              if (!deps.isClosing() && input.plainText.includes("@")) refreshAutocomplete()
            }
          })
        : undefined,
      includeDirectories: true,
      agents: hasAt ? collectAgentAutocompleteOptions() : undefined,
      mcpResources: hasAt ? collectMcpResourceAutocompleteOptions() : undefined,
      skills,
      recentSkillSelections: hasDollar ? skillSelectionHistory.getRecentSelections() : undefined,
      tbenchTasks: deps.getTBenchAutocompleteTasks(),
      models: session?.getCatalog(),
      activeModel: ep ? { id: ep.model, baseUrl: ep.baseUrl } : undefined
    })
    if (next.length === 0) {
      autocompleteUserNavigated = false
    }
    autocompleteIndex = autocompleteUserNavigated
      ? preserveAutocompleteSelection(autocompleteItems, autocompleteIndex, next)
      : 0
    autocompleteItems = next
    const theme = deps.getTheme()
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

  const syncComposerVisualState = (): void => {
    if (deps.isClosing() || renderer.isDestroyed || input.isDestroyed) return
    const theme = deps.getTheme()
    const busy = deps.isTurnActive()
    activeComposerMode = detectComposerMode(input.plainText)
    const chromeStyle = getComposerChromeStyle(activeComposerMode, theme, { focused: !busy })
    const noOverlay =
      !deps.modalCoordinator.isOpen() &&
      !deps.getResumePickerState() &&
      !deps.getActivePickerState() &&
      !deps.transcriptSearch.isActive()
    if (activeComposerMode === "bash") {
      promptGlyph.content = chromeStyle.promptGlyph
      promptGlyph.fg = chromeStyle.glyphColor
      inputBox.borderColor = chromeStyle.borderColor
      if (noOverlay) input.placeholder = chromeStyle.placeholder
    } else {
      const sessionBorder = resolveSessionColorBorderToken(
        deps.getSession()?.getSessionColor(),
        theme
      )
      promptGlyph.content = PSIONIC_GLYPHS.pointer
      promptGlyph.fg = busy ? theme.text.subtle : (sessionBorder ?? theme.text.primary)
      inputBox.borderColor = sessionBorder ?? (busy ? theme.border.subtle : theme.border.prompt)
      if (noOverlay && deps.getViewingSubagentId() === undefined) {
        if (deps.isViewingEarnMode?.() && deps.getEarnPlaceholder) {
          input.placeholder = deps.getEarnPlaceholder()
        } else {
          input.placeholder = busy ? BUSY_COMPOSER_PLACEHOLDER : DEFAULT_COMPOSER_PLACEHOLDER
        }
      }
    }
    deps.footerRightText.content = deps.getFooterRightText()
    syncComposerPillDecorations()
    renderer.requestRender()
  }

  const setComposerText = (nextText: string, cursorOffset?: number): void => {
    if (deps.isClosing()) return
    const needsPostCursorRefresh = cursorOffset !== undefined
    suppressUndoRecord = true
    suppressAutocompleteOnSet = needsPostCursorRefresh
    suppressPruneOnSet = true
    try {
      input.setText(nextText)
      if (cursorOffset !== undefined)
        input.cursorOffset = Math.max(0, Math.min(nextText.length, cursorOffset))
      else input.gotoBufferEnd()
    } finally {
      suppressPruneOnSet = false
      suppressAutocompleteOnSet = false
      suppressUndoRecord = false
    }
    pasteRegistry.pruneUnreferenced(input.plainText)
    imageRegistry.pruneUnreferenced(input.plainText)
    if (needsPostCursorRefresh && pendingHistoryText === undefined) {
      ghostController.updateInput(input.plainText, input.cursorOffset)
      refreshAutocomplete()
    }
    deps.getApprovalQueue().setComposerText(input.plainText)
    syncComposerVisualState()
  }

  const restoreHistoryRecord = (
    text: string,
    pastedContents?: ReadonlyArray<PromptHistoryPasteRef>
  ): void => {
    pasteRegistry.clear()
    imageRegistry.clear()
    if (pastedContents && pastedContents.length > 0) {
      pasteRegistry.restoreFromCacheRefs(pastedContents)
    }
    setComposerText(text)
  }

  const bindSession = (sessionId: string, resumedTexts?: ReadonlyArray<string>): void => {
    imageRegistry.setSessionId(sessionId)
    if (persistAttachments) {
      void cleanupOldImageCaches(sessionId, deps.homeDir)
    }
    if (resumedTexts && resumedTexts.length > 0) {
      const nextMinId = computeNextAttachmentIdFromTexts(resumedTexts)
      pasteRegistry.seedNextId(nextMinId)
      imageRegistry.seedNextId(nextMinId)
    }
  }

  const restoreAutoStashedDraft = (): void => {
    const autoRestored = promptStash.consumeAutoRestore()
    if (!autoRestored) return
    if (autoRestored.pastes) pasteRegistry.restoreSnapshot(autoRestored.pastes)
    if (autoRestored.images) imageRegistry.restoreSnapshot(autoRestored.images)
    setComposerText(autoRestored.text, autoRestored.cursorOffset)
    deps.pushToast({
      key: "stash-auto-restore",
      tier: "info",
      message: "Restored stashed draft.",
      durationMs: 2_500
    })
  }

  const submitCurrentComposer = (delivery: PromptDeliveryMode = "steer"): void => {
    if (deps.isClosing()) return
    if (
      deps.modalCoordinator.isOpen() ||
      deps.getResumePickerState() ||
      deps.getActivePickerState() ||
      deps.transcriptSearch.isActive()
    )
      return
    if (deps.getPanelSelectedIndex() !== undefined) return
    const approvalQueue = deps.getApprovalQueue()
    if (
      approvalQueue.hasPending() &&
      !approvalQueue.isComposerFocusActive({
        composerFocused: renderer.currentFocusedEditor === input,
        composerText: input.plainText
      })
    ) {
      return
    }

    if (autocompleteItems.length > 0) {
      const selected = autocompleteItems[autocompleteIndex]
      if (selected && !selected.isHint) {
        const nextText = applyAutocompleteItem(input.plainText, selected)
        const nextCursor = selected.replaceStart + selected.replacement.length
        const alreadyExact = selected.kind !== "skill" && nextText.trim() === input.plainText.trim()
        if (selected.kind === "skill") {
          skillSelectionHistory.recordSkillSelection(
            selected.skillKey ?? selected.id ?? selected.label
          )
        }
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
          void deps.runPrompt(toRun, { delivery })
        } else {
          recordUndoForce()
          setComposerText(nextText, nextCursor)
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
    const displayPrompt = pasteRegistry.expandTextForDisplay(rawValue)
    const attachedImages = imageRegistry.extractReferencedAttachments(rawValue)
    const pasteRefs = pasteRegistry.extractCacheRefs(rawValue)
    const historyDisplay = pasteRefs.length > 0 ? rawValue : expandedPrompt
    promptHistory.push(historyDisplay, {
      mode: isBashEscape ? "bash" : undefined,
      ...(pasteRefs.length > 0 ? { pastedContents: pasteRefs } : {})
    })
    savedHistoryDraftAttachments = undefined
    if (!isBashEscape && (delivery === "steer" || !deps.isTurnActive())) {
      lastSubmittedPromptSnapshot = {
        expanded: expandedPrompt,
        raw: rawValue,
        historyDisplay,
        pastes: pastesSnap,
        images: imagesSnap
      }
    } else if (isBashEscape) {
      lastSubmittedPromptSnapshot = undefined
    }
    pasteRegistry.clear()
    imageRegistry.clear()
    undoStack.clear()
    killRing.breakAccumulation()
    input.clear()
    approvalQueue.setComposerText("")
    syncComposerVisualState()
    restoreAutoStashedDraft()
    renderer.requestRender()
    if (isBashEscape) {
      void deps.executeBashEscapePrompt(expandedPrompt)
      return
    }
    const queueOrDisplayText =
      deps.isTurnActive() && delivery === "queue" && pastesSnap.length > 0
        ? rawValue
        : displayPrompt
    void deps.runPrompt(expandedPrompt, {
      displayUserText: queueOrDisplayText,
      images: attachedImages.length > 0 ? attachedImages : undefined,
      pastes: pastesSnap.length > 0 ? pastesSnap : undefined,
      delivery
    })
  }

  const canComposerHoldFocus = (): boolean => {
    if (deps.isClosing()) return false
    if (
      deps.modalCoordinator.isOpen() ||
      deps.getResumePickerState() !== undefined ||
      deps.getActivePickerState() !== undefined ||
      deps.transcriptSearch.isActive()
    ) {
      return false
    }
    if (deps.getPanelSelectedIndex() !== undefined) return false
    if (deps.getFocusedTranscriptBlockId?.() !== undefined) return false
    const approvalQueue = deps.getApprovalQueue()
    if (approvalQueue.hasPending() && approvalQueue.isPanelFocused()) return false
    return true
  }

  const applyComposerPasteEvent = (event: PasteEvent): void => {
    const decoded = new TextDecoder().decode(event.bytes)
    event.preventDefault()
    void handleComposerPaste(decoded, { pasteRegistry, imageRegistry, cwd: process.cwd() }).then(
      (result) => {
        if (deps.isClosing()) return
        if (result.kind === "noop") {
          if (result.reason)
            deps.pushToast({
              key: "paste-noop",
              tier: "info",
              message: result.reason,
              durationMs: 2_500
            })
          return
        }
        recordUndoForce()
        input.insertText(result.textToInsert)
        syncComposerPillDecorations()
        if (result.kind === "image") {
          const first = result.attachments[0]
          deps.pushToast({
            key: "paste-image",
            tier: "success",
            message: first
              ? `Attached ${first.token} (${Math.max(1, Math.round(first.byteLength / 1024))} KB)`
              : "Attached image from clipboard"
          })
        } else if (result.kind === "files") {
          deps.pushToast({
            key: "paste-files",
            tier: "info",
            message: `Attached ${result.files.length} dragged ${result.files.length === 1 ? "path" : "paths"}`
          })
        } else if (result.collapsed) {
          deps.pushToast({
            key: "paste-collapsed",
            tier: "info",
            message: `Collapsed paste into ${result.textToInsert} (expands on submit)`
          })
        }
        renderer.requestRender()
      }
    )
  }

  input.onPaste = (event: PasteEvent) => {
    applyComposerPasteEvent(event)
  }

  const onFallbackRendererPaste = (event: PasteEvent): void => {
    if (event.defaultPrevented || !canComposerHoldFocus()) return
    if (!input.focused) input.focus()
    applyComposerPasteEvent(event)
  }
  renderer.keyInput.on("paste", onFallbackRendererPaste)

  input.onContentChange = () => {
    if (deps.isClosing()) return
    if (!suppressPruneOnSet) {
      const currentText = input.plainText
      if (
        currentText.length > TRUNCATED_INPUT_CHAR_THRESHOLD &&
        !pasteRegistry.hasTokens(currentText)
      ) {
        const truncated = pasteRegistry.maybeTruncateLargeInput(currentText)
        if (truncated.truncated) {
          setComposerText(truncated.text, truncated.text.length)
          return
        }
      }
      pasteRegistry.pruneUnreferenced(currentText)
      imageRegistry.pruneUnreferenced(currentText)
    }
    const approvalQueue = deps.getApprovalQueue()
    if (!suppressUndoRecord)
      undoStack.recordDebounced(input.plainText, input.cursorOffset, {
        pasteRegistry,
        imageRegistry
      })
    if (activeComposerMode !== detectComposerMode(input.plainText)) {
      syncComposerVisualState()
      deps.updateChrome()
    } else {
      syncComposerPillDecorations()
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
    savedHistoryDraftAttachments = undefined
    promptHistory.resetCursor()
    if (!suppressAutocompleteOnSet) {
      ghostController.updateInput(input.plainText, input.cursorOffset)
      refreshAutocomplete()
    }
    deps.onComposerContentChanged?.(input.plainText)
    parkImeCursor()
    renderer.requestRender()
  }

  input.onSubmit = () => submitCurrentComposer("steer")
  inputBox.onMouseDown = (event) => {
    if (
      deps.modalCoordinator.isOpen() ||
      deps.getResumePickerState() ||
      deps.getActivePickerState() ||
      deps.transcriptSearch.isActive()
    ) {
      input.blur()
      return
    }
    const approvalQueue = deps.getApprovalQueue()
    if (approvalQueue.hasPending() && approvalQueue.isPanelFocused()) {
      approvalQueue.blurApprovalPanel()
      input.focus()
      renderer.requestRender()
      return
    }
    if (deps.getFocusedTranscriptBlockId?.() !== undefined) {
      deps.clearFocusedTranscriptBlock?.()
      input.focus()
    }
    if (deps.getPanelSelectedIndex() !== undefined) {
      deps.setPanelSelectedIndex(undefined)
      deps.refreshAgentPanel()
      input.focus()
    }
    if (event && typeof event.button === "number" && event.button !== 0) return
    queueMicrotask(() => {
      if (deps.isClosing()) return
      if (pasteRegistry.list().length > 0) {
        const res = pasteRegistry.toggleInlinePasteAtOffset(input.plainText, input.cursorOffset)
        if (res.toggled) {
          recordUndoForce()
          setComposerText(res.nextText, res.nextCursor)
          renderer.requestRender()
          return
        }
      }
      const snapped = snapOffsetOutOfPill(input.plainText, input.cursorOffset, "nearest")
      if (snapped !== input.cursorOffset) {
        input.cursorOffset = snapped
      }
      syncComposerPillDecorations()
      renderer.requestRender()
    })
  }

  const routePickerActionKey = (keyName: string): boolean => {
    if (deps.getResumePickerState()) {
      deps.dispatchResumePickerKey({ name: keyName })
      return true
    }
    if (deps.getActivePickerState()) {
      deps.dispatchActivePickerKey({ name: keyName })
      return true
    }
    return false
  }

  const ensureKeymapReady = (): KeymapDispatcher => {
    if (keymapDispatcherInstance) return keymapDispatcherInstance
    if (earlyRawInputHandler) {
      try {
        renderer.removeInputHandler(earlyRawInputHandler)
      } catch {
        /* ignore */
      }
      earlyRawInputHandler = undefined
    }
    const keymapDispatcher = new KeymapDispatcher({
      renderer,
      homeDir: deps.homeDir,
      onLeaderArm: () => {
        if (!deps.isClosing()) deps.stopSpinner("Chord: ctrl+x …", deps.getTheme().text.accent)
      },
      onLeaderDisarm: () => {
        if (!deps.isClosing() && !deps.isTurnActive()) deps.stopSpinner()
      }
    })
    keymapDispatcherInstance = keymapDispatcher
    modeCleanups = [
      keymapDispatcher.mode.push(
        "transcript",
        () => deps.getFocusedTranscriptBlockId?.() !== undefined
      ),
      keymapDispatcher.mode.push("subagent", () => deps.getPanelSelectedIndex() !== undefined),
      keymapDispatcher.mode.push("approval", () => {
        const aq = deps.getApprovalQueue()
        return (
          aq.hasPending() &&
          !aq.isComposerFocusActive({
            composerFocused: renderer.currentFocusedEditor === input,
            composerText: input.plainText
          })
        )
      }),
      keymapDispatcher.mode.push("picker", () =>
        Boolean(deps.getResumePickerState() || deps.getActivePickerState())
      ),
      keymapDispatcher.mode.push("search", () => deps.transcriptSearch.isActive()),
      keymapDispatcher.mode.push("historySearch", () => reverseSearch.isActive()),
      keymapDispatcher.mode.push("modal", () => deps.modalCoordinator.isOpen())
    ]

    keymapDispatcher.setSlashCommandHandler((slashName) => {
      if (deps.modalCoordinator.hasBlocking()) return false
      void deps.runPrompt(`/${slashName}`)
      return true
    })

    keymapDispatcher.setFallbackHandler((command) => {
      const theme = deps.getTheme()
      const session = deps.getSession()
      const approvalQueue = deps.getApprovalQueue()
      const activeScroll =
        deps.isViewingEarnMode?.() && deps.earnScrollBox
          ? deps.earnScrollBox
          : deps.getViewingSubagentId() !== undefined
            ? deps.subagentScrollBox
            : deps.scrollBox

      if (command.startsWith("approval.")) return false
      const pickerKeyMap: Record<string, string> = {
        "picker.prev": "up",
        "picker.next": "down",
        "picker.pageUp": "pageup",
        "picker.pageDown": "pagedown",
        "picker.first": "home",
        "picker.last": "end",
        "picker.confirm": "return",
        "picker.cancel": "escape"
      }
      if (pickerKeyMap[command]) return routePickerActionKey(pickerKeyMap[command]!)

      const visibleSubagents = deps.getVisibleSubagents()
      const panelSelectedIndex = deps.getPanelSelectedIndex()
      if (command === "subagent.next" && panelSelectedIndex !== undefined) {
        if (panelSelectedIndex < visibleSubagents.length) {
          deps.setPanelSelectedIndex(panelSelectedIndex + 1)
          deps.refreshAgentPanel()
        }
        return true
      }
      if (command === "subagent.prev" && panelSelectedIndex !== undefined) {
        if (panelSelectedIndex > 0) {
          deps.setPanelSelectedIndex(panelSelectedIndex - 1)
          deps.refreshAgentPanel()
        } else {
          deps.setPanelSelectedIndex(undefined)
          deps.refreshAgentPanel()
          input.focus()
        }
        return true
      }
      if (command === "subagent.view" && panelSelectedIndex !== undefined) {
        if (panelSelectedIndex === 0)
          deps.setViewedSubagent(undefined, { keepPanelSelection: true })
        else {
          const target = visibleSubagents[panelSelectedIndex - 1]
          if (target) deps.setViewedSubagent(target.id, { keepPanelSelection: true })
        }
        return true
      }
      if (command === "subagent.exitPanel" && panelSelectedIndex !== undefined) {
        deps.setPanelSelectedIndex(undefined)
        deps.refreshAgentPanel()
        input.focus()
        return true
      }
      if (
        command === "subagent.stopOrDismiss" &&
        panelSelectedIndex !== undefined &&
        panelSelectedIndex >= 1
      ) {
        const target = visibleSubagents[panelSelectedIndex - 1]
        if (target) {
          const isViewingTarget = target.id === deps.getViewingSubagentId()
          const outcome = session?.getSubagentRegistry().stopOrDismiss(target.id)
          if (outcome === "stopped") {
            deps.pushToast({
              key: `subagent-stop-${target.id}`,
              tier: "info",
              message: `Stopped ${target.subagentType}: ${target.purposeSummary ?? target.description}`
            })
          } else if (outcome === "dismissed") {
            if (isViewingTarget) {
              deps.setViewedSubagent(undefined, { keepPanelSelection: true })
            }
            const remaining = deps.getVisibleSubagents().length
            const nextIdx = remaining === 0 ? undefined : Math.min(panelSelectedIndex, remaining)
            deps.setPanelSelectedIndex(nextIdx)
            if (nextIdx === undefined) input.focus()
          }
          deps.refreshAgentPanel()
          return true
        }
        return false
      }

      if (command === "composer.queuePrompt") {
        submitCurrentComposer("queue")
        return true
      }
      if (command === "composer.openExternalEditor") {
        void deps
          .runSuspendedExternalEditor(input.plainText, { expandPasteRegistry: true })
          .then((res) => {
            if (deps.isClosing()) return
            if (res.ok) {
              recordUndoForce()
              setComposerText(res.text)
              deps.pushToast({
                key: "external-editor",
                tier: "info",
                message: res.changed
                  ? `Updated draft from ${res.editor}`
                  : `Closed ${res.editor} (no changes)`
              })
            } else {
              deps.pushToast({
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
          deps.pushToast({
            key: "stash-empty",
            tier: "info",
            message: "Nothing to stash or restore (Ctrl+S)."
          })
          return true
        }
        recordUndoForce()
        if (toggled.action === "restored" || toggled.action === "swapped") {
          if (toggled.snapshot?.pastes) pasteRegistry.restoreSnapshot(toggled.snapshot.pastes)
          if (toggled.snapshot?.images) imageRegistry.restoreSnapshot(toggled.snapshot.images)
          setComposerText(toggled.text, toggled.snapshot?.cursorOffset)
        } else {
          pasteRegistry.clear()
          imageRegistry.clear()
          setComposerText(toggled.text, 0)
        }
        deps.pushToast({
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
        if (deps.getWave3Modals().openModal("history-search", { args: input.plainText }))
          return true
        if (reverseSearch.isActive()) reverseSearch.nextMatch()
        else reverseSearch.start(promptHistory.getAll(), input.plainText)
        deps.stopSpinner(reverseSearch.formatPromptBar(), theme.text.accent)
        renderer.requestRender()
        return true
      }
      if (command === "composer.undo" || command === "composer.redo") {
        const snap = { pastes: pasteRegistry.snapshot(), images: imageRegistry.snapshot() }
        const entry =
          command === "composer.undo"
            ? undoStack.undo(input.plainText, input.cursorOffset, snap)
            : undoStack.redo(input.plainText, input.cursorOffset, snap)
        if (!entry) return false
        if (entry.pastes) pasteRegistry.restoreSnapshot(entry.pastes)
        if (entry.images) imageRegistry.restoreSnapshot(entry.images)
        setComposerText(entry.text, entry.cursor)
        renderer.requestRender()
        return true
      }
      if (
        command === "composer.killToEol" ||
        command === "composer.killToBol" ||
        command === "composer.killWordBackward" ||
        command === "composer.killWordForward"
      ) {
        recordUndoForce()
        const edited =
          command === "composer.killToEol"
            ? killRing.killToEol(input.plainText, input.cursorOffset)
            : command === "composer.killToBol"
              ? killRing.killToBol(input.plainText, input.cursorOffset)
              : command === "composer.killWordBackward"
                ? killRing.killWordBackward(input.plainText, input.cursorOffset)
                : killRing.killWordForward(input.plainText, input.cursorOffset)
        if (edited.killedOrYanked.length > 0) {
          setComposerText(edited.text, edited.cursor)
          renderer.requestRender()
        }
        return true
      }
      if (command === "composer.yank" || command === "composer.yankPop") {
        const res =
          command === "composer.yank"
            ? killRing.yank(input.plainText, input.cursorOffset)
            : killRing.yankPop(input.plainText, input.cursorOffset)
        if (!res) return false
        recordUndoForce()
        setComposerText(res.text, res.cursor)
        renderer.requestRender()
        return true
      }
      if (command === "composer.pasteImage") {
        void imageRegistry.pasteFromClipboard().then((res) => {
          if (deps.isClosing()) return
          if (res.ok) {
            recordUndoForce()
            const prefix = input.plainText.length > 0 && !input.plainText.endsWith(" ") ? " " : ""
            input.insertText(`${prefix}${res.attachment.token} `)
            syncComposerPillDecorations()
            deps.pushToast({
              key: "paste-image",
              tier: "success",
              message: `Attached ${res.attachment.token} (${Math.max(1, Math.round(res.attachment.byteLength / 1024))} KB)`
            })
          } else {
            deps.pushToast({ key: "paste-image-err", tier: "info", message: res.reason })
          }
          renderer.requestRender()
        })
        return true
      }

      if (command === "global.cyclePrimaryModel") {
        if (!session) return false
        const cycled = session.cyclePrimaryModel()
        const displayName = formatModelDisplayName({
          model: cycled.next.id,
          provider: cycled.next.provider
        })
        if (cycled.changed) {
          saveStoredPreferences({
            model: cycled.next.endpoint.model,
            provider: cycled.next.endpoint.provider,
            baseUrl: cycled.next.endpoint.baseUrl
          })
          session.prewarmPrefix()
          deps.pushToast({
            key: "primary-model-cycle",
            tier: "info",
            dedupeMode: "replace",
            message: `Primary model: ${displayName} (${cycled.index + 1}/${cycled.total})`
          })
        } else {
          deps.pushToast({
            key: "primary-model-cycle",
            tier: "info",
            dedupeMode: "replace",
            message: cloudCapabilities.cloudEnabled
              ? `Primary model: ${displayName} (run /login to cycle Neon & Carbon)`
              : `Primary model: ${displayName} (only 1 local model running)`
          })
        }
        deps.updateChrome()
        return true
      }
      if (command === "global.cyclePermissionMode") {
        if (!session) return false
        const next = nextPermissionMode(session.getPermissionMode())
        session.setPermissionMode(next)
        deps.pushToast({
          key: "perm-mode",
          tier: next === "bypassPermissions" ? "warning" : "info",
          message: `Permission mode: ${formatPermissionModeLabel(next)}`
        })
        deps.updateChrome()
        return true
      }
      if (command === "global.toggleThinking") {
        const hadTranscriptFocus = deps.getFocusedTranscriptBlockId?.() !== undefined
        const verbose = deps.toggleVerboseTranscript()
        if (hadTranscriptFocus && deps.getFocusedTranscriptBlockId?.() === undefined) {
          input.focus()
        }
        deps.pushToast({
          key: "verbose-toggle",
          tier: "info",
          dedupeMode: "replace",
          message: verbose
            ? "Verbose transcript ON (Ctrl+O to collapse)"
            : "Compact transcript mode (Ctrl+O to expand)"
        })
        return true
      }
      if (command === "global.backgroundTask") {
        if (!session || !session.hasForegroundTask()) return false
        void session.promoteForegroundTask().then((promoted) => {
          if (deps.isClosing()) return
          deps.pushToast({
            key: promoted ? "bg-task" : "bg-task-none",
            tier: "info",
            message: promoted
              ? `Backgrounded ${promoted.kind} (${promoted.taskId}) — run /tasks to inspect.`
              : "No foreground bash or subagent task to background."
          })
          deps.updateChrome()
        })
        return true
      }
      if (command === "global.clear") {
        if (deps.isTurnActive()) return false
        closeAutocomplete()
        void deps.runPrompt("/clear")
        return true
      }
      if (command === "global.scrollUp" || command === "transcript.pageUp") {
        activeScroll.scrollBy(-PAGE_SCROLL_LINES)
        if (activeScroll === deps.scrollBox) deps.checkTranscriptScrollVirtualization()
        renderer.requestRender()
        return true
      }
      if (command === "global.scrollDown" || command === "transcript.pageDown") {
        activeScroll.scrollBy(PAGE_SCROLL_LINES)
        if (activeScroll === deps.scrollBox) deps.checkTranscriptScrollVirtualization()
        renderer.requestRender()
        return true
      }
      if (command === "transcript.jumpBottom") {
        deps.jumpTranscriptToBottom()
        return true
      }
      if (command === "transcript.focusNextBlock") {
        const blockId = deps.focusNextTranscriptBlock?.()
        if (blockId !== undefined) {
          closeAutocomplete()
          input.blur()
          renderer.requestRender()
          return true
        }
        return false
      }
      if (command === "transcript.focusPrevBlock") {
        const blockId = deps.focusPrevTranscriptBlock?.()
        if (blockId !== undefined) {
          closeAutocomplete()
          input.blur()
          renderer.requestRender()
          return true
        }
        return false
      }
      if (command === "transcript.toggleFocusedBlock") {
        const nextMode = deps.toggleFocusedTranscriptBlock?.()
        if (nextMode !== undefined) {
          renderer.requestRender()
          return true
        }
        return false
      }
      if (command === "transcript.exitFocus") {
        deps.clearFocusedTranscriptBlock?.()
        input.focus()
        renderer.requestRender()
        return true
      }
      if (command === "global.transcriptSearch") {
        deps.openTranscriptSearch("")
        return true
      }
      if (command === "global.openModelPicker") {
        if (!deps.getWave3Modals().openModal("model")) deps.openModelPicker()
        return true
      }
      if (command === "global.openThemePicker") {
        deps.openThemePicker()
        return true
      }
      if (command === "global.openConfigPicker") {
        if (!deps.getWave3Modals().openModal("config")) deps.openConfigPicker()
        return true
      }
      if (command === "global.openMcpPicker") {
        if (!deps.getWave3Modals().openModal("mcp")) deps.openMcpPicker()
        return true
      }
      if (command === "global.openPluginsControlCenter") {
        deps.getWave3Modals().openModal("plugins")
        return true
      }
      if (command === "global.openGlobalSearch") {
        deps.getWave3Modals().openModal("search", { args: input.plainText })
        return true
      }
      if (command === "global.openRewind") {
        deps.openRewindModal()
        return true
      }
      if (command === "global.toggleTodoOverlay") {
        deps.toggleTodoOverlay?.()
        return true
      }
      if (command === "global.suspend") {
        void deps.suspendToShell()
        return true
      }
      if (command === "global.cancelOrBack") {
        if (autocompleteItems.length > 0 && deps.getPanelSelectedIndex() === undefined) {
          closeAutocomplete()
          return true
        }
        const abort = deps.getActiveAbort()
        if (deps.isTurnActive() && abort) {
          deps.onCancelPendingSteers?.()
          approvalQueue.denyAllPending("Interrupted by user")
          abort.abort()
          return true
        }
        if (deps.isViewingEarnMode?.()) {
          deps.exitEarnMode?.()
          return true
        }
        if (deps.getViewingSubagentId() !== undefined) {
          deps.setViewedSubagent(undefined)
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
            deps.clearLastAutoCopiedSelection()
            renderer.clearSelection()
          },
          onCopied: (res, text) =>
            deps.pushToast({
              key: "clipboard-copy",
              tier: "info",
              dedupeMode: "replace",
              message: res.ok
                ? `Copied selection (${text.length} ${text.length === 1 ? "char" : "chars"})`
                : "Selection cleared"
            }),
          isTurnActive: deps.isTurnActive() && deps.getActiveAbort() !== undefined,
          onAbortTurn: () => {
            deps.onCancelPendingSteers?.()
            approvalQueue.denyAllPending("Interrupted by user")
            deps.getActiveAbort()?.abort()
            deps.stopSpinner("Interrupted. Press Ctrl+C again to exit.", theme.feedback.warning)
          },
          composerText: input.plainText,
          onClearComposer: () => {
            input.clear()
            pasteRegistry.clear()
            imageRegistry.clear()
            approvalQueue.setComposerText("")
            syncComposerVisualState()
            deps.stopSpinner("Cleared input. Press Ctrl+C again to exit.", theme.feedback.warning)
          },
          lastCtrlCAt,
          onWarnExit: () =>
            deps.stopSpinner("Press Ctrl+C again to exit Psionic Code.", theme.feedback.warning),
          onExit: () => {
            void deps.finishAndExit()
          }
        })
        lastCtrlCAt = outcome.lastCtrlCAt
        return true
      }
      return false
    })

    if (deps.watchKeybindings !== false) {
      keymapDispatcher.startWatching((r) => {
        if (deps.isClosing()) return
        deps.pushToast(
          r.warnings.length > 0
            ? {
                key: "keymap-reload",
                tier: "warning",
                message: `Reloaded keybindings with ${r.warnings.length} warning(s): ${r.warnings[0]?.message ?? ""}`
              }
            : {
                key: "keymap-reload",
                tier: "info",
                message: `Reloaded keybindings (${r.bindingCount} bindings).`
              }
        )
      })
    }

    const interceptors = attachComposerKeyInterceptors({
      deps,
      keymapDispatcher,
      reverseSearch,
      ghostController,
      doubleEscDetector,
      killRing,
      promptHistory,
      pasteRegistry,
      imageRegistry,
      skillSelectionHistory,
      nowFn,
      getAutocompleteItems: () => autocompleteItems,
      getAutocompleteIndex: () => autocompleteIndex,
      setAutocompleteIndex: (idx) => {
        autocompleteIndex = idx
      },
      markAutocompleteUserNavigated: () => {
        autocompleteUserNavigated = true
      },
      setPendingHistoryText: (txt) => {
        pendingHistoryText = txt
      },
      getSavedHistoryDraftAttachments: () => savedHistoryDraftAttachments,
      setSavedHistoryDraftAttachments: (val) => {
        savedHistoryDraftAttachments = val
      },
      setComposerText,
      parkImeCursor,
      canComposerHoldFocus,
      recordUndoForce,
      refreshAutocomplete,
      closeAutocomplete,
      syncComposerPillDecorations
    })
    offKeyBefore = interceptors.offKeyBefore
    offKeyAfter = interceptors.offKeyAfter

    return keymapDispatcher
  }

  if (deps.deferKeymapInit) {
    earlyRawInputHandler = () => {
      ensureKeymapReady()
      return false
    }
    try {
      renderer.prependInputHandler(earlyRawInputHandler)
    } catch {
      /* ignore */
    }
  } else {
    ensureKeymapReady()
  }

  return {
    pasteRegistry,
    imageRegistry,
    promptHistory,
    workspaceFileIndex,
    skillSelectionHistory,
    get keymapDispatcher(): KeymapDispatcher {
      return ensureKeymapReady()
    },
    ensureKeymapReady,
    ghostController,
    getActiveComposerMode: () => activeComposerMode,
    getLastSubmittedPromptSnapshot: () => lastSubmittedPromptSnapshot,
    clearLastSubmittedPromptSnapshot: () => {
      lastSubmittedPromptSnapshot = undefined
    },
    restorePreTtftSnapshot: () => {
      if (!lastSubmittedPromptSnapshot || input.plainText.trim().length > 0) return false
      promptHistory.removeLastIfMatches(lastSubmittedPromptSnapshot.historyDisplay)
      pasteRegistry.restoreSnapshot(lastSubmittedPromptSnapshot.pastes)
      imageRegistry.restoreSnapshot(lastSubmittedPromptSnapshot.images)
      setComposerText(lastSubmittedPromptSnapshot.raw)
      lastSubmittedPromptSnapshot = undefined
      return true
    },
    setComposerText,
    restoreHistoryRecord,
    bindSession,
    syncComposerVisualState,
    closeAutocomplete,
    refreshAutocomplete,
    parkImeCursor,
    dispose: () => {
      pillHighlights.dispose()
      renderer.keyInput.off("paste", onFallbackRendererPaste)
      if (earlyRawInputHandler) {
        try {
          renderer.removeInputHandler(earlyRawInputHandler)
        } catch {
          /* ignore */
        }
        earlyRawInputHandler = undefined
      }
      offKeyAfter?.()
      offKeyBefore?.()
      for (const cleanup of modeCleanups.reverse()) cleanup()
      keymapDispatcherInstance?.dispose()
    }
  }
}
