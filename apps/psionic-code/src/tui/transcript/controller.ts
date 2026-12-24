/**
 * `createTranscriptController` — virtualized scrollback, live streaming turn blocks,
 * `Ctrl+O` verbose toggle, and focusable tool-block navigation.
 */
import * as fs from "node:fs"
import { pathToFileURL } from "node:url"
import {
  BoxRenderable,
  StyledText,
  TextRenderable,
  bg,
  bold,
  fg,
  link,
  t,
  type MarkdownRenderable,
  type Renderable,
  type SyntaxStyle,
  type TextChunk
} from "@opentui/core"
import type { TBenchProgressCallbacks } from "@openagentsinc/agent/tbench/tbenchTypes.ts"
import type { ChatTurnMetrics } from "../../chat/provider.ts"
import {
  parseSessionFile,
  type LoadedSession,
  type RestoredSessionTurn
} from "../../chat/transcript.ts"
import {
  formatJumpToBottomLabel,
  formatStickyPromptText,
  openExternalLinkSafe
} from "../chromeHelpers.ts"
import { findComposerPillSpans } from "../composerHelpers.ts"
import {
  buildInlineDiffFromPersistedDiff,
  createDiffBlockRenderable,
  type ClassifiedDiffLine
} from "../diff.ts"
import { LiveThroughputTracker, PSIONIC_GLYPHS, formatUserMessageForDisplay } from "../layout.ts"
import { createPsionicMarkdownRenderable, prepareMarkdownForDisplay } from "../markdown.ts"
import { evictChildFromContainer } from "../state/renderSlot.ts"
import { createTuiSessionStore, type TurnRecord } from "../state/sessionStore.ts"
import { createPsionicSyntaxStyle, createPsionicThinkingSyntaxStyle } from "../theme.ts"
import { createPsionicThinkingBlock, type ThinkingBlockHandle } from "../thinkingBlock.ts"
import {
  BlinkingIndicatorController,
  defaultToolRendererRegistry,
  type ToolExpansionMode,
  type ToolRenderContext
} from "../toolRenderers.ts"
import {
  AdaptiveFlushScheduler,
  VirtualizedTranscriptWindow,
  formatEarlierItemsIndicator,
  formatLaterItemsIndicator
} from "../transcriptWindow.ts"
import { buildStaticTurnBoxImpl, estimateRecordLines } from "./staticTurnBuilder.ts"
import {
  ChatAppToolStreamManager,
  attachExpandableUserMessageDetails,
  type FocusableTranscriptBlockDescriptor,
  type LiveTurnBlockHandle,
  type StaticTurnPreToolStep,
  type StaticTurnSnapshot,
  type ToolTreeRow,
  type TranscriptController,
  type TranscriptControllerDeps,
  type UserMessageDetailState
} from "./toolStreamAndSegments.ts"

export function createTranscriptController(deps: TranscriptControllerDeps): TranscriptController {
  const { renderer, scrollBox } = deps
  let verboseTranscript = Boolean(deps.initialVerbose)
  let showThinking = deps.initialShowThinking !== false
  const sessionStore =
    deps.sessionStore ??
    createTuiSessionStore({
      verbose: verboseTranscript,
      showThinking
    })
  let terminalFocused = true
  let syntaxStyle: SyntaxStyle | undefined
  let thinkingSyntaxStyle: SyntaxStyle | undefined
  const ensureSyntaxStyle = (): SyntaxStyle =>
    (syntaxStyle ??= createPsionicSyntaxStyle(renderer.nativeScene, deps.getTheme()))
  const ensureThinkingSyntaxStyle = (): SyntaxStyle =>
    (thinkingSyntaxStyle ??= createPsionicThinkingSyntaxStyle(
      renderer.nativeScene,
      deps.getTheme()
    ))
  const thinkingBlocks: Array<ThinkingBlockHandle> = []
  const nodeThinkingBlocks = new WeakMap<Renderable, Array<ThinkingBlockHandle>>()

  interface RegisteredFocusableBlock extends FocusableTranscriptBlockDescriptor {
    readonly ownerNode: Renderable
    readonly seq: number
  }
  const focusableBlocks: Array<RegisteredFocusableBlock> = []
  const nodeFocusableBlocks = new WeakMap<Renderable, Array<RegisteredFocusableBlock>>()
  let focusBlockSeq = 0
  let isRemountingVisible = false

  let currentStickyPrompt = ""
  let unseenTranscriptCount = 0
  let isFollowingTranscriptBottom = true
  let activeTurnLiveTools: ChatAppToolStreamManager | undefined
  let activeFlushScheduler: AdaptiveFlushScheduler | undefined
  let transcriptItemSeq = 0

  const blinkController = new BlinkingIndicatorController({
    prefersReducedMotion: deps.getReducedMotion()
  })
  const nextTranscriptItemId = (prefix: string): string => `${prefix}-${++transcriptItemSeq}`

  const registerFocusableBlock = (
    ownerNode: Renderable,
    descriptor: FocusableTranscriptBlockDescriptor
  ): void => {
    const entry: RegisteredFocusableBlock = {
      ...descriptor,
      ownerNode,
      seq: ++focusBlockSeq
    }
    const existingIdx = focusableBlocks.findIndex((b) => b.blockId === descriptor.blockId)
    if (existingIdx !== -1) {
      const prev = focusableBlocks[existingIdx]!
      const prevOwned = nodeFocusableBlocks.get(prev.ownerNode)
      if (prevOwned) {
        const idx = prevOwned.indexOf(prev)
        if (idx !== -1) prevOwned.splice(idx, 1)
      }
      focusableBlocks[existingIdx] = entry
    } else {
      focusableBlocks.push(entry)
    }
    const owned = nodeFocusableBlocks.get(ownerNode) ?? []
    owned.push(entry)
    nodeFocusableBlocks.set(ownerNode, owned)
  }

  const isFocusableBlockVisible = (b: RegisteredFocusableBlock): boolean =>
    !b.ownerNode.isDestroyed &&
    (!b.wrapper || (!b.wrapper.isDestroyed && b.wrapper.getChildren().length > 0))

  const pruneDestroyedFocusableBlocks = (): void => {
    for (let i = focusableBlocks.length - 1; i >= 0; i -= 1) {
      const b = focusableBlocks[i]
      if (!b || b.ownerNode.isDestroyed || b.wrapper?.isDestroyed) {
        focusableBlocks.splice(i, 1)
      }
    }
  }

  const reconcileFocusedBlockId = (): void => {
    pruneDestroyedFocusableBlocks()
    const focusedId = sessionStore.getFocusedBlockId()
    if (focusedId === undefined) return
    const stillVisible = focusableBlocks.some(
      (b) => b.blockId === focusedId && isFocusableBlockVisible(b)
    )
    if (!stillVisible) {
      sessionStore.setFocusedBlockId(undefined)
    }
  }

  const disposeNodeFocusableBlocks = (ownerNode: Renderable): void => {
    const owned = nodeFocusableBlocks.get(ownerNode)
    if (!owned || owned.length === 0) return
    nodeFocusableBlocks.delete(ownerNode)
    const ownedSet = new Set(owned)
    for (let i = focusableBlocks.length - 1; i >= 0; i -= 1) {
      const b = focusableBlocks[i]
      if (!b || ownedSet.has(b) || b.ownerNode.isDestroyed) focusableBlocks.splice(i, 1)
    }
    if (!isRemountingVisible) {
      reconcileFocusedBlockId()
    }
  }

  const clearFocusableBlocks = (): void => {
    focusableBlocks.length = 0
    if (sessionStore.getFocusedBlockId() !== undefined) {
      sessionStore.setFocusedBlockId(undefined)
    }
  }

  const getOrderedVisibleFocusableBlocks = (): ReadonlyArray<RegisteredFocusableBlock> => {
    pruneDestroyedFocusableBlocks()
    const visible = focusableBlocks.filter(isFocusableBlockVisible)
    if (visible.length <= 1) return visible
    const scrollChildren = scrollBox.getChildren()
    const ownerOrder = new Map<Renderable, number>()
    for (let i = 0; i < scrollChildren.length; i += 1) {
      ownerOrder.set(scrollChildren[i]!, i)
    }
    return visible.slice().sort((a, b) => {
      const oa = ownerOrder.get(a.ownerNode) ?? Number.MAX_SAFE_INTEGER
      const ob = ownerOrder.get(b.ownerNode) ?? Number.MAX_SAFE_INTEGER
      if (oa !== ob) return oa - ob
      return a.seq - b.seq
    })
  }

  const registerThinkingBlock = (ownerNode: Renderable, block: ThinkingBlockHandle): void => {
    thinkingBlocks.push(block)
    const owned = nodeThinkingBlocks.get(ownerNode) ?? []
    owned.push(block)
    nodeThinkingBlocks.set(ownerNode, owned)
  }

  const unregisterThinkingBlock = (ownerNode: Renderable, block: ThinkingBlockHandle): void => {
    block.dispose()
    const owned = nodeThinkingBlocks.get(ownerNode)
    if (owned) {
      const idx = owned.indexOf(block)
      if (idx !== -1) owned.splice(idx, 1)
    }
    const gIdx = thinkingBlocks.indexOf(block)
    if (gIdx !== -1) thinkingBlocks.splice(gIdx, 1)
  }

  const disposeNodeThinkingBlocks = (ownerNode: Renderable): void => {
    const owned = nodeThinkingBlocks.get(ownerNode)
    if (!owned || owned.length === 0) return
    nodeThinkingBlocks.delete(ownerNode)
    const ownedSet = new Set(owned)
    for (const block of owned) block.dispose()
    for (let i = thinkingBlocks.length - 1; i >= 0; i -= 1) {
      const c = thinkingBlocks[i]
      if (!c || ownedSet.has(c) || c.box.isDestroyed) thinkingBlocks.splice(i, 1)
    }
  }

  const pruneDestroyedThinkingBlocks = (): void => {
    for (let i = thinkingBlocks.length - 1; i >= 0; i -= 1) {
      const c = thinkingBlocks[i]
      if (!c || c.box.isDestroyed) {
        c?.dispose()
        thinkingBlocks.splice(i, 1)
      }
    }
  }

  const disposeThinkingBlocks = (): void => {
    for (const block of thinkingBlocks) block.dispose()
    thinkingBlocks.length = 0
  }

  const transcriptWindow = new VirtualizedTranscriptWindow<Renderable>({
    maxMountedItems: deps.maxMountedTranscriptItems,
    scrollViewport: {
      getScrollTop: () => scrollBox.scrollTop,
      setScrollTop: (nextTop) => {
        scrollBox.scrollTop = Math.max(0, nextTop)
      }
    },
    container: {
      add: (node, index) => scrollBox.add(node, index),
      remove: (node) => scrollBox.remove(node),
      insertBefore: (node, anchor) => scrollBox.insertBefore(node, anchor),
      destroyNode: (node) => {
        disposeNodeThinkingBlocks(node)
        disposeNodeFocusableBlocks(node)
        if (!node.isDestroyed) node.destroyRecursively()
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
            fg: deps.getTheme().text.muted,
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

  const expandedToolIds = new Set<string>()
  const expandedGroupIds = new Set<string>()
  const toolExpansionModes = new Map<string, ToolExpansionMode>()
  const groupExpansionModes = new Map<string, ToolExpansionMode>()

  const syncToolCacheFromMode = (toolId: string, mode: ToolExpansionMode): void => {
    if (mode === "collapsed") {
      toolExpansionModes.delete(toolId)
      expandedToolIds.delete(toolId)
    } else if (mode === "preview") {
      toolExpansionModes.set(toolId, "preview")
      expandedToolIds.delete(toolId)
    } else {
      toolExpansionModes.set(toolId, "expanded")
      expandedToolIds.add(toolId)
    }
  }

  const syncGroupCacheFromMode = (groupId: string, mode: ToolExpansionMode): void => {
    if (mode === "collapsed") {
      groupExpansionModes.delete(groupId)
      expandedGroupIds.delete(groupId)
    } else if (mode === "preview") {
      groupExpansionModes.set(groupId, "preview")
      expandedGroupIds.delete(groupId)
    } else {
      groupExpansionModes.set(groupId, "expanded")
      expandedGroupIds.add(groupId)
    }
  }

  const resolveToolEffectiveMode = (toolId: string): ToolExpansionMode =>
    verboseTranscript ? "expanded" : (sessionStore.getToolExpansionMode(toolId) ?? "collapsed")

  const resolveGroupEffectiveMode = (groupId: string): ToolExpansionMode =>
    verboseTranscript ? "expanded" : (sessionStore.getGroupExpansionMode(groupId) ?? "collapsed")

  const cycleToolOverride = (toolId: string): ToolExpansionMode => {
    const nextMode = sessionStore.cycleToolExpansionMode(toolId)
    syncToolCacheFromMode(toolId, nextMode)
    return nextMode
  }

  const cycleGroupOverride = (groupId: string): ToolExpansionMode => {
    const nextMode = sessionStore.cycleGroupExpansionMode(groupId)
    syncGroupCacheFromMode(groupId, nextMode)
    return nextMode
  }

  const getFocusedBlockId = (): string | undefined => {
    if (!isRemountingVisible) {
      reconcileFocusedBlockId()
    }
    return sessionStore.getFocusedBlockId()
  }

  const runRemountVisible = (): void => {
    isRemountingVisible = true
    try {
      transcriptWindow.remountVisible({ preserveScroll: true, includePinned: false })
    } finally {
      isRemountingVisible = false
      pruneDestroyedThinkingBlocks()
      reconcileFocusedBlockId()
    }
  }

  const focusBlockAt = (direction: 1 | -1): string | undefined => {
    const blocks = getOrderedVisibleFocusableBlocks()
    const prevId = sessionStore.getFocusedBlockId()
    const prevBlock = prevId !== undefined ? blocks.find((b) => b.blockId === prevId) : undefined
    if (blocks.length === 0) {
      if (prevId !== undefined) {
        sessionStore.setFocusedBlockId(undefined)
      }
      return undefined
    }
    const prevIdx = prevBlock ? blocks.indexOf(prevBlock) : -1
    const nextIdx =
      prevIdx === -1
        ? direction > 0
          ? 0
          : blocks.length - 1
        : (prevIdx + direction + blocks.length) % blocks.length
    const nextBlock = blocks[nextIdx]!
    sessionStore.setFocusedBlockId(nextBlock.blockId)
    if (prevBlock && prevBlock !== nextBlock) prevBlock.repaint()
    nextBlock.repaint()
    renderer.requestRender()
    return nextBlock.blockId
  }

  const focusNextToolBlock = (): string | undefined => focusBlockAt(1)
  const focusPrevToolBlock = (): string | undefined => focusBlockAt(-1)

  const toggleFocusedToolBlock = (): ToolExpansionMode | undefined => {
    const focusedId = getFocusedBlockId()
    if (focusedId === undefined) return undefined
    const blocks = getOrderedVisibleFocusableBlocks()
    const block = blocks.find((b) => b.blockId === focusedId)
    if (!block) return undefined
    return block.toggle()
  }

  const clearFocusedToolBlock = (): void => {
    const prevId = sessionStore.getFocusedBlockId()
    if (prevId === undefined) return
    const blocks = getOrderedVisibleFocusableBlocks()
    const prevBlock = blocks.find((b) => b.blockId === prevId)
    sessionStore.setFocusedBlockId(undefined)
    prevBlock?.repaint()
    renderer.requestRender()
  }

  const buildToolRenderContext = (): ToolRenderContext => ({
    theme: deps.getTheme(),
    verbose: verboseTranscript,
    blinkOn: blinkController.isBlinkOn(),
    prefersReducedMotion: deps.getReducedMotion(),
    maxWidth: Math.max(40, (renderer.width || 100) - 4),
    cwd: deps.getSession()?.getCwd() ?? process.cwd(),
    enableLinks: true,
    backgroundShortcutLabel: deps.getBackgroundShortcutLabel?.()
  })

  const unsubscribeBlink = blinkController.subscribe((blinkOn) => {
    if (deps.isClosing() || !activeTurnLiveTools) return
    const updated = activeTurnLiveTools.updateBlinkingIndicators(
      deps.getTheme(),
      blinkOn,
      deps.getReducedMotion()
    )
    if (updated > 0) {
      renderer.requestRender()
    }
  })

  const syncScrollOverlays = (): void => {
    if (deps.isClosing()) return
    const theme = deps.getTheme()
    const cols = typeof renderer.width === "number" && renderer.width > 20 ? renderer.width : 100
    const showSticky = !isFollowingTranscriptBottom && currentStickyPrompt.length > 0
    if (showSticky) {
      deps.stickyPromptText.content = formatStickyPromptText(currentStickyPrompt, cols)
      deps.stickyPromptText.fg = theme.text.secondary
      deps.stickyPromptBar.backgroundColor = theme.surface.userMessage
      deps.stickyPromptBar.visible = true
      deps.stickyPromptBar.height = 1
    } else {
      deps.stickyPromptBar.visible = false
      deps.stickyPromptBar.height = 0
    }
    const showJump = !isFollowingTranscriptBottom || !transcriptWindow.isFollowingTail()
    if (showJump) {
      deps.jumpToBottomText.content = t`${bold(fg(theme.text.accent)(`[ ${formatJumpToBottomLabel(unseenTranscriptCount)} ]`))}`
      deps.jumpToBottomBar.visible = true
      deps.jumpToBottomBar.height = 1
    } else {
      unseenTranscriptCount = 0
      deps.jumpToBottomBar.visible = false
      deps.jumpToBottomBar.height = 0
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

  const checkTranscriptScrollVirtualization = (): void => {
    if (deps.isClosing()) return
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
    if (isFollowingTranscriptBottom) unseenTranscriptCount = 0
    syncScrollOverlays()
    if (res.loadedEarlier > 0 || res.loadedLater > 0) renderer.requestRender()
  }

  deps.stickyPromptBar.onMouseDown = () => jumpTranscriptToBottom()
  deps.jumpToBottomBar.onMouseDown = () => jumpTranscriptToBottom()
  scrollBox.verticalScrollBar.onChange = () => checkTranscriptScrollVirtualization()
  scrollBox.onMouseUp = (mouseEvent) => {
    if (renderer.hasSelection && (renderer.getSelection()?.getSelectedText() ?? "").length > 0)
      return
    const hitUrl = renderer.getLinkAt(mouseEvent.x, mouseEvent.y)
    if (!hitUrl) return
    const opened = openExternalLinkSafe(hitUrl)
    if (opened.ok && opened.url) {
      deps.pushToast({
        key: "osc8-link",
        tier: "info",
        durationMs: 3_000,
        message: opened.action === "opened" ? `Opened ${opened.url}` : `Copied link ${opened.url}`
      })
    }
  }

  const appendWelcomeHeader = (): void => {
    transcriptWindow.push({
      id: nextTranscriptItemId("welcome"),
      kind: "welcome",
      estimatedLines: 4,
      createNode: deps.buildWelcomeNode,
      onUnmount: deps.onWelcomeUnmounted
    })
  }

  const createNoticeNode = (text: string, color: string): BoxRenderable => {
    const box = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      paddingLeft: 3,
      paddingRight: 1
    })
    for (const line of text.split("\n")) {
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

  const appendNotice = (text: string, color?: string): void => {
    const effectiveColor = color ?? deps.getTheme().text.secondary
    transcriptWindow.push({
      id: nextTranscriptItemId("notice"),
      kind: "notice",
      estimatedLines: Math.max(1, text.split("\n").length),
      createNode: () => createNoticeNode(text, effectiveColor)
    })
    deps.emitToScrollbackIfSplitFooter(() => createNoticeNode(text, effectiveColor))
    if (!isFollowingTranscriptBottom) {
      unseenTranscriptCount += 1
      syncScrollOverlays()
    }
    renderer.requestRender()
  }

  const notifyCodeBlockCopied = (event: { readonly ok: boolean; readonly code: string }): void => {
    const lineCount = event.code.length === 0 ? 0 : event.code.split("\n").length
    deps.pushToast({
      key: "code-copy",
      tier: event.ok ? "info" : "error",
      durationMs: 2_000,
      message: event.ok
        ? `Copied ${lineCount} ${lineCount === 1 ? "line" : "lines"} to clipboard`
        : "Clipboard copy unavailable"
    })
  }

  const createMarkdownBlockNode = (markdown: string): BoxRenderable => {
    const theme = deps.getTheme()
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
      createPsionicMarkdownRenderable(renderer, ensureSyntaxStyle(), theme, {
        content: prepareMarkdownForDisplay(markdown),
        streaming: false,
        cwd: deps.getSession()?.getCwd() ?? process.cwd(),
        onCodeCopied: notifyCodeBlockCopied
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
    deps.emitToScrollbackIfSplitFooter(() => createMarkdownBlockNode(markdown))
    if (!isFollowingTranscriptBottom) {
      unseenTranscriptCount += 1
      syncScrollOverlays()
    }
    renderer.requestRender()
  }

  const createUserMessageNode = (displayText: string): BoxRenderable => {
    const theme = deps.getTheme()
    const row = new BoxRenderable(renderer, {
      width: "100%",
      marginTop: 1,
      backgroundColor: theme.surface.userMessage,
      paddingLeft: 1,
      paddingRight: 1,
      flexDirection: "row",
      alignItems: "flex-start"
    })
    row.add(
      new TextRenderable(renderer, {
        content: PSIONIC_GLYPHS.pointer,
        fg: theme.text.subtle,
        width: 2,
        flexShrink: 0,
        height: 1,
        selectable: false
      })
    )
    const spans = findComposerPillSpans(displayText)
    if (spans.length === 0) {
      row.add(
        new TextRenderable(renderer, {
          content: displayText,
          fg: theme.text.userPrompt,
          flexGrow: 1,
          wrapMode: "word"
        })
      )
      return row
    }
    const osc8Enabled = deps.getOsc8HyperlinksEnabled?.() ?? true
    const chunks: Array<TextChunk> = []
    let cursor = 0
    for (const span of spans) {
      if (span.start > cursor) {
        chunks.push(fg(theme.text.userPrompt)(displayText.slice(cursor, span.start)))
      }
      if (span.kind === "image") {
        const pillChunk = bold(fg(theme.text.accent)(bg(theme.surface.inlineCode)(span.token)))
        const imagePath = deps.getStoredImagePath?.(span.id)
        if (osc8Enabled && imagePath) {
          chunks.push(link(pathToFileURL(imagePath).href)(pillChunk))
        } else {
          chunks.push(pillChunk)
        }
      } else {
        chunks.push(bold(fg(theme.feedback.warning)(bg(theme.surface.inlineCode)(span.token))))
      }
      cursor = span.end
    }
    if (cursor < displayText.length) {
      chunks.push(fg(theme.text.userPrompt)(displayText.slice(cursor)))
    }
    row.add(
      new TextRenderable(renderer, {
        content: new StyledText(chunks),
        fg: theme.text.userPrompt,
        flexGrow: 1,
        wrapMode: "word"
      })
    )
    return row
  }

  let lastPromptDetailState: UserMessageDetailState | undefined
  const appendUserMessage = (text: string): void => {
    const displayText = formatUserMessageForDisplay(text)
    currentStickyPrompt = displayText
    const detailState: UserMessageDetailState = { details: [], expanded: false }
    lastPromptDetailState = detailState
    if (!transcriptWindow.isFollowingTail()) transcriptWindow.jumpToBottom()
    transcriptWindow.push({
      id: nextTranscriptItemId("prompt"),
      kind: "prompt",
      estimatedLines: Math.max(2, displayText.split("\n").length + 1),
      createNode: () =>
        attachExpandableUserMessageDetails(
          renderer,
          createUserMessageNode(displayText),
          detailState,
          deps.getTheme
        )
    })
    deps.emitToScrollbackIfSplitFooter(() => createUserMessageNode(displayText))
    isFollowingTranscriptBottom = true
    unseenTranscriptCount = 0
    syncScrollOverlays()
    renderer.requestRender()
  }

  const appendDiffBlock = (lines: ReadonlyArray<ClassifiedDiffLine>): void => {
    if (lines.length === 0) return
    transcriptWindow.push({
      id: nextTranscriptItemId("diff"),
      kind: "diff",
      estimatedLines: Math.max(2, lines.length),
      createNode: () => createDiffBlockRenderable(renderer, deps.getTheme(), lines)
    })
    renderer.requestRender()
  }

  const createTBenchProgressCallbacks = (): TBenchProgressCallbacks => {
    const stepRows = new Map<string, ToolTreeRow>()
    const stepStreamed = new Set<string>()
    let activeStepId: string | undefined
    let pendingDetail: string | undefined
    const fmt = (raw: string): string => {
      const clean = raw
        .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
        .replace(/[\r\n]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
      return clean.length > 110 ? `${clean.slice(0, 109)}…` : clean
    }
    return {
      onStatus: (phase, detail) => {
        if (deps.isClosing()) return
        deps.updateSpinnerVerb(phase)
        const formattedDetail = detail ? fmt(detail) : ""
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
        if (deps.isClosing()) return
        const theme = deps.getTheme()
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
          createNode: () =>
            createNoticeNode(
              `${commandLabel}: ${String(row.result.content)}`,
              deps.getTheme().text.secondary
            )
        })
        renderer.requestRender()
      },
      onStepOutput: (stepId, line) => {
        if (deps.isClosing()) return
        const formatted = fmt(line)
        if (formatted.length === 0) return
        const targetId = stepRows.has(stepId) ? stepId : activeStepId
        const row = targetId ? stepRows.get(targetId) : undefined
        if (!row || !targetId) return
        stepStreamed.add(targetId)
        row.result.content = formatted
        row.result.fg = deps.getTheme().text.muted
        renderer.requestRender()
      },
      onStepFinish: (stepId, result) => {
        if (deps.isClosing()) return
        const theme = deps.getTheme()
        const row = stepRows.get(stepId)
        stepRows.delete(stepId)
        stepStreamed.delete(stepId)
        if (activeStepId === stepId) activeStepId = undefined
        pendingDetail = undefined
        const ok = result.exitCode === 0 && !result.timedOut
        const firstLine =
          result.output
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l.length > 0) ?? (ok ? "ok" : `exit ${result.exitCode}`)
        const preview = fmt(firstLine)
        if (row) {
          row.dot.fg = ok ? theme.feedback.success : theme.feedback.error
          row.result.content = result.timedOut ? `timed out · ${preview}` : preview
          row.result.fg = ok ? theme.text.secondary : theme.feedback.error
        } else {
          appendNotice(
            `${result.commandLabel}: ${preview}`,
            ok ? theme.text.secondary : theme.feedback.error
          )
        }
        renderer.requestRender()
      },
      onMarkdownNotice: (md) => {
        if (!deps.isClosing()) appendMarkdownBlock(md)
      }
    }
  }

  const buildStaticTurnBox = (turn: StaticTurnSnapshot): BoxRenderable =>
    buildStaticTurnBoxImpl(turn, {
      renderer,
      sessionStore,
      getTheme: deps.getTheme,
      getThinkingSyntaxStyle: ensureThinkingSyntaxStyle,
      isVerbose: () => verboseTranscript,
      getShowThinking: () => showThinking,
      getCollapsedReadGroups: deps.getCollapsedReadGroups,
      getShowTokenSpeed: deps.getShowTokenSpeed,
      buildToolRenderContext,
      resolveToolEffectiveMode,
      resolveGroupEffectiveMode,
      cycleToolOverride,
      cycleGroupOverride,
      registerFocusableBlock,
      registerThinkingBlock,
      createMarkdownBlockNode,
      createNoticeNode
    })

  const buildTurnBoxFromRecord = (record: TurnRecord): BoxRenderable =>
    buildStaticTurnBox({
      turnId: record.turnId,
      parts: record.parts,
      reasoning: "",
      tools: [],
      reply: "",
      ...(record.compactionBefore ? { compactionBefore: record.compactionBefore } : {}),
      ...(record.compactionAfter ? { compactionAfter: record.compactionAfter } : {})
    })

  const pushTurnRecordToWindow = (record: TurnRecord): void => {
    if (record.prompt && record.prompt.length > 0) appendUserMessage(record.prompt)
    for (const part of record.parts) {
      if (part.kind === "tool" && part.call.persistedDiff) {
        void buildInlineDiffFromPersistedDiff(part.call.persistedDiff)
      }
    }
    transcriptWindow.push({
      id: nextTranscriptItemId("turn"),
      kind: "turn",
      estimatedLines: estimateRecordLines(record),
      createNode: () => buildTurnBoxFromRecord(sessionStore.getTurn(record.turnId) ?? record)
    })
  }

  const clearForNewSession = (): void => {
    deps.onResetSubagentView()
    disposeThinkingBlocks()
    clearFocusableBlocks()
    expandedToolIds.clear()
    expandedGroupIds.clear()
    toolExpansionModes.clear()
    groupExpansionModes.clear()
    sessionStore.clearTurns()
    transcriptWindow.clear()
    currentStickyPrompt = ""
    appendWelcomeHeader()
  }

  const replayRestoredSession = (loaded: LoadedSession): void => {
    clearForNewSession()
    appendNotice(
      `Resumed session ${loaded.summary.sessionId} (${loaded.summary.turns} turn${loaded.summary.turns === 1 ? "" : "s"} · ${loaded.summary.model}).`,
      deps.getTheme().feedback.info
    )
    const records = sessionStore.replaceFromLoadedSession(loaded)
    for (const record of records) pushTurnRecordToWindow(record)
    deps.onChromeUpdated()
    renderer.requestRender()
  }

  const rebuildTranscriptFromSession = (): void => {
    const session = deps.getSession()
    if (!session) return
    clearForNewSession()
    const history = session.getExportHistory()
    const tPath = session.getTranscriptPath()
    let parsedTurns: ReadonlyArray<RestoredSessionTurn> | undefined
    if (tPath && fs.existsSync(tPath)) {
      const parsed = parseSessionFile(tPath)
      if (parsed) parsedTurns = parsed.restoredTurns
    }
    const records = sessionStore.replaceFromChatHistory(history, parsedTurns)
    for (const record of records) pushTurnRecordToWindow(record)
    syncScrollOverlays()
  }

  const beginLiveTurn = (turnId: number, prompt?: string): LiveTurnBlockHandle => {
    const theme = deps.getTheme()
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
    if (!transcriptWindow.isFollowingTail()) transcriptWindow.jumpToBottom()

    const turnItemId = nextTranscriptItemId(`turn-${turnId}`)
    sessionStore.beginTurn({ turnId: turnItemId, turnNumber: turnId, prompt })
    const liveToolManager = new ChatAppToolStreamManager(
      defaultToolRendererRegistry,
      (call) => {
        sessionStore.upsertToolPart(turnItemId, call)
      },
      expandedToolIds,
      {
        expandedGroupIds,
        toolExpansionModes,
        groupExpansionModes,
        getFocusedBlockId,
        turnId: turnItemId,
        getContext: buildToolRenderContext,
        getToolExpansionMode: (toolId) => sessionStore.getToolExpansionMode(toolId),
        getGroupExpansionMode: (groupId) => sessionStore.getGroupExpansionMode(groupId),
        cycleToolExpansionMode: cycleToolOverride,
        cycleGroupExpansionMode: cycleGroupOverride,
        onRegisterFocusableBlock: (block) => registerFocusableBlock(turnBox, block)
      }
    )
    activeTurnLiveTools = liveToolManager
    const preToolSteps: Array<StaticTurnPreToolStep> = []
    let currentRoundReasoningElapsedMs: number | undefined
    let finalizedReasoningSnapshot = ""
    let finalizedReasoningElapsedMs: number | undefined
    let finalizedMetricsSnapshot: ChatTurnMetrics | undefined
    let turnFinalText = ""

    transcriptWindow.push({
      id: turnItemId,
      kind: "turn",
      estimatedLines: 4,
      initialNode: turnBox,
      pinned: true,
      createNode: () => {
        const stored = sessionStore.getTurn(turnItemId)
        if (stored && stored.parts.length > 0) return buildTurnBoxFromRecord(stored)
        return buildStaticTurnBox({
          turnId: turnItemId,
          reasoning: finalizedReasoningSnapshot,
          reasoningElapsedMs: finalizedReasoningElapsedMs,
          preToolSteps: preToolSteps.length > 0 ? [...preToolSteps] : undefined,
          tools: liveToolManager.getCompletedInputs(),
          reply: turnFinalText,
          metrics: finalizedMetricsSnapshot
        })
      }
    })
    renderer.requestRender()

    let thinkingBlock: ThinkingBlockHandle | undefined
    let replyBox: BoxRenderable | undefined
    let liveMarkdown: MarkdownRenderable | undefined
    let stepIndex = 0
    let accumulated = ""
    let accumulatedReasoning = ""
    const throughputTracker = new LiveThroughputTracker()
    let reasoningStartedAt: number | undefined
    let reasoningFinalized = false
    let lastMetricsAt = 0
    let reasoningDirty = false
    let replyDirty = false

    const ensureThinkingBlock = (): ThinkingBlockHandle => {
      if (thinkingBlock) return thinkingBlock
      stepIndex += 1
      const block = createPsionicThinkingBlock(
        renderer,
        ensureThinkingSyntaxStyle(),
        deps.getTheme(),
        {
          idPrefix: `psionic-thinking-${turnId}-${stepIndex}`,
          content: "",
          streaming: true,
          initialOpen: false
        }
      )
      registerThinkingBlock(turnBox, block)
      thinkingBlock = block
      turnContent.add(block.box)
      return block
    }

    const ensureReplyBlock = (): MarkdownRenderable => {
      if (liveMarkdown) return liveMarkdown
      const currentTheme = deps.getTheme()
      stepIndex += 1
      replyBox = new BoxRenderable(renderer, {
        id: `psionic-reply-${turnId}-${stepIndex}`,
        width: "100%",
        flexDirection: "row",
        alignItems: "flex-start",
        paddingLeft: 1,
        paddingRight: 1
      })
      replyBox.add(
        new TextRenderable(renderer, {
          content: PSIONIC_GLYPHS.bullet,
          fg: currentTheme.text.primary,
          width: 2,
          flexShrink: 0,
          height: 1,
          selectable: false
        })
      )
      const bodyCol = new BoxRenderable(renderer, { flexGrow: 1, flexDirection: "column" })
      liveMarkdown = createPsionicMarkdownRenderable(renderer, ensureSyntaxStyle(), currentTheme, {
        id: `psionic-reply-md-${turnId}-${stepIndex}`,
        content: "",
        streaming: true,
        cwd: deps.getSession()?.getCwd() ?? process.cwd(),
        onCodeCopied: notifyCodeBlockCopied
      })
      bodyCol.add(liveMarkdown)
      replyBox.add(bodyCol)
      turnContent.add(replyBox)
      return liveMarkdown
    }

    const updateLiveMetrics = (now: number): void => {
      if (now - lastMetricsAt < 120) return
      const liveText = throughputTracker.formatLive()
      if (!liveText) return
      lastMetricsAt = now
      metricsText.content = liveText
    }

    const paintStreamBuffers = (): void => {
      if (deps.isClosing()) return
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

    const finalizeThinkingHeader = (): void => {
      if (reasoningFinalized) return
      const elapsedMs = reasoningStartedAt
        ? Date.now() - reasoningStartedAt
        : currentRoundReasoningElapsedMs
      if (accumulatedReasoning.trim().length > 0) {
        sessionStore.finalizeThinking(turnItemId, elapsedMs, accumulatedReasoning.trim())
      }
      if (!thinkingBlock) return
      reasoningFinalized = true
      const resolvedElapsed = elapsedMs ?? 0
      currentRoundReasoningElapsedMs = resolvedElapsed
      thinkingBlock.finalize(resolvedElapsed, accumulatedReasoning)
    }

    const flushStreamBuffers = (): void => {
      streamFlushScheduler.flushNow()
      paintStreamBuffers()
    }

    const resetRoundBlocksForNextStep = (): void => {
      flushStreamBuffers()
      finalizeThinkingHeader()
      const roundReasoning = accumulatedReasoning.trim()
      const roundProse = accumulated.trim()
      if (roundProse.length > 0) {
        sessionStore.finalizeProse(turnItemId, accumulated)
      }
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
        if (accumulated.length > 0) liveMarkdown.content = prepareMarkdownForDisplay(accumulated)
        liveMarkdown.streaming = false
      }
      thinkingBlock = undefined
      replyBox = undefined
      liveMarkdown = undefined
      activeStepNoticeBox = undefined
      activeStepNoticeText = undefined
      accumulated = ""
      accumulatedReasoning = ""
      currentRoundReasoningElapsedMs = undefined
      reasoningDirty = false
      replyDirty = false
      reasoningStartedAt = undefined
      reasoningFinalized = false
      throughputTracker.pauseForTools()
      lastMetricsAt = 0
      metricsText.content = ""
    }

    const discardCurrentRoundBlocks = (): void => {
      streamFlushScheduler.cancel()
      if (thinkingBlock) {
        const prevBlock = thinkingBlock
        thinkingBlock = undefined
        unregisterThinkingBlock(turnBox, prevBlock)
        evictChildFromContainer(turnContent, prevBlock.box)
      }
      if (replyBox) {
        const prevReply = replyBox
        replyBox = undefined
        liveMarkdown = undefined
        evictChildFromContainer(turnContent, prevReply)
      } else {
        liveMarkdown = undefined
      }
      if (activeStepNoticeBox) {
        const prevNotice = activeStepNoticeBox
        activeStepNoticeBox = undefined
        activeStepNoticeText = undefined
        evictChildFromContainer(turnContent, prevNotice)
      } else {
        activeStepNoticeText = undefined
      }
      sessionStore.discardPendingRoundParts(turnItemId)
      accumulated = ""
      accumulatedReasoning = ""
      currentRoundReasoningElapsedMs = undefined
      reasoningDirty = false
      replyDirty = false
      reasoningStartedAt = undefined
      reasoningFinalized = false
      lastMetricsAt = 0
      metricsText.content = ""
    }

    let activeStepNoticeBox: BoxRenderable | undefined
    let activeStepNoticeText: TextRenderable | undefined

    return {
      turnItemId,
      turnBox,
      turnContent,
      metricsText,
      liveToolManager,
      preToolSteps,
      throughputTracker,
      streamFlushScheduler,
      recordThinkingDelta: (delta) => {
        activeStepNoticeBox = undefined
        activeStepNoticeText = undefined
        sessionStore.appendThinkingDelta(turnItemId, delta)
      },
      recordProseDelta: (delta) => {
        activeStepNoticeBox = undefined
        activeStepNoticeText = undefined
        sessionStore.appendProseDelta(turnItemId, delta)
      },
      recordToolPart: (call) => {
        activeStepNoticeBox = undefined
        activeStepNoticeText = undefined
        sessionStore.upsertToolPart(turnItemId, call)
      },
      attachPromptDetail: (text) => {
        const singleLine = text.trim().replace(/\s*\n+\s*/g, " · ")
        if (!singleLine || !lastPromptDetailState) return
        if (!lastPromptDetailState.details.includes(singleLine)) {
          lastPromptDetailState.details.push(singleLine)
          if (lastPromptDetailState.expanded) lastPromptDetailState.sync?.()
        }
      },
      appendTurnNotice: (text, color) => {
        const trimmed = text.trim()
        if (trimmed.length > 0) {
          const singleLine = trimmed.replace(/\s*\n+\s*/g, " · ")
          const resolvedColor = color ?? deps.getTheme().text.muted
          sessionStore.appendNoticePart(turnItemId, singleLine, resolvedColor)
          if (activeStepNoticeText && activeStepNoticeBox && !activeStepNoticeBox.isDestroyed) {
            activeStepNoticeText.content = singleLine
            activeStepNoticeText.fg = resolvedColor
          } else {
            const box = new BoxRenderable(renderer, {
              width: "100%",
              flexDirection: "column",
              paddingLeft: 3,
              paddingRight: 1
            })
            const txt = new TextRenderable(renderer, {
              content: singleLine,
              fg: resolvedColor,
              width: "100%",
              wrapMode: "word"
            })
            box.add(txt)
            activeStepNoticeBox = box
            activeStepNoticeText = txt
            turnContent.add(box)
          }
        }
      },
      getTurnParts: () => sessionStore.getTurn(turnItemId)?.parts ?? [],
      ensureThinkingBlock,
      ensureReplyBlock,
      getThinkingBlock: () => thinkingBlock,
      getReplyBox: () => replyBox,
      getLiveMarkdown: () => liveMarkdown,
      setLiveState: (patch) => {
        if (patch.accumulated !== undefined) accumulated = patch.accumulated
        if (patch.accumulatedReasoning !== undefined)
          accumulatedReasoning = patch.accumulatedReasoning
        if (patch.reasoningDirty !== undefined) reasoningDirty = patch.reasoningDirty
        if (patch.replyDirty !== undefined) replyDirty = patch.replyDirty
        if (patch.reasoningStartedAt !== undefined) reasoningStartedAt = patch.reasoningStartedAt
        if (patch.reasoningFinalized !== undefined) reasoningFinalized = patch.reasoningFinalized
        if (patch.finalizedReasoningSnapshot !== undefined)
          finalizedReasoningSnapshot = patch.finalizedReasoningSnapshot
        if (patch.finalizedReasoningElapsedMs !== undefined)
          finalizedReasoningElapsedMs = patch.finalizedReasoningElapsedMs
        if (patch.finalizedMetricsSnapshot !== undefined)
          finalizedMetricsSnapshot = patch.finalizedMetricsSnapshot
        if (patch.turnFinalText !== undefined) turnFinalText = patch.turnFinalText
      },
      getLiveState: () => ({
        accumulated,
        accumulatedReasoning,
        reasoningStartedAt,
        reasoningFinalized,
        currentRoundReasoningElapsedMs,
        finalizedReasoningSnapshot,
        finalizedReasoningElapsedMs,
        turnFinalText
      }),
      updateLiveMetrics,
      scheduleStreamFlush: (deltaChars, immediate = false) =>
        streamFlushScheduler.notifyChunk(deltaChars, immediate),
      clearStreamFlushTimer: () => streamFlushScheduler.cancel(),
      flushStreamBuffers,
      finalizeThinkingHeader,
      resetRoundBlocksForNextStep,
      discardCurrentRoundBlocks,
      finalizeTurnItem: (snapshot) => {
        const completed = sessionStore.completeTurn(turnItemId, {
          finalText: snapshot.reply,
          finalReasoning: snapshot.reasoning,
          reasoningElapsedMs: snapshot.reasoningElapsedMs,
          metrics: snapshot.metrics
        })
        transcriptWindow.updateItem(turnItemId, {
          pinned: false,
          estimatedLines: completed
            ? estimateRecordLines(completed)
            : Math.max(
                3,
                (snapshot.preToolSteps?.length ?? 0) * 3 +
                  snapshot.tools.length * 2 +
                  snapshot.reply.split("\n").length
              )
        })
        deps.emitToScrollbackIfSplitFooter(() =>
          completed
            ? buildTurnBoxFromRecord(completed)
            : buildStaticTurnBox({ ...snapshot, turnId: turnItemId })
        )
      },
      interruptTurnItem: (cancelledText) => {
        sessionStore.interruptTurn(turnItemId, cancelledText)
        transcriptWindow.updateItem(turnItemId, { pinned: false })
      },
      failTurnItem: () => {
        sessionStore.failTurn(turnItemId)
        transcriptWindow.updateItem(turnItemId, { pinned: false })
      },
      unpinTurnItem: () => transcriptWindow.updateItem(turnItemId, { pinned: false }),
      removeTurnItem: () => {
        sessionStore.removeTurn(turnItemId)
        transcriptWindow.removeById(turnItemId)
      },
      dispose: () => {
        streamFlushScheduler.dispose()
        if (activeFlushScheduler === streamFlushScheduler) activeFlushScheduler = undefined
        if (activeTurnLiveTools === liveToolManager) activeTurnLiveTools = undefined
        liveToolManager.dispose()
        blinkController.stop()
      }
    }
  }

  return {
    sessionStore,
    transcriptWindow,
    blinkController,
    nextTranscriptItemId,
    getSyntaxStyle: ensureSyntaxStyle,
    getThinkingSyntaxStyle: ensureThinkingSyntaxStyle,
    isVerbose: () => verboseTranscript,
    setVerbose: (next) => {
      verboseTranscript = next
      sessionStore.setVerbose(next)
      if (activeTurnLiveTools) activeTurnLiveTools.rerenderAll(renderer, buildToolRenderContext())
      runRemountVisible()
    },
    toggleVerboseTranscript: () => {
      verboseTranscript = !verboseTranscript
      sessionStore.setVerbose(verboseTranscript)
      if (activeTurnLiveTools) activeTurnLiveTools.rerenderAll(renderer, buildToolRenderContext())
      runRemountVisible()
      for (const block of thinkingBlocks) {
        if (block.isOpen() !== verboseTranscript) block.setOpen(verboseTranscript, true)
      }
      renderer.requestRender()
      return verboseTranscript
    },
    getShowThinking: () => showThinking,
    setShowThinking: (next, remount = false) => {
      showThinking = next
      sessionStore.setShowThinking(next)
      pruneDestroyedThinkingBlocks()
      if (remount) {
        runRemountVisible()
      } else {
        for (const block of thinkingBlocks) block.setOpen(showThinking, true)
      }
    },
    setTerminalFocused: (focused) => {
      terminalFocused = focused
      activeFlushScheduler?.setTerminalFocused(focused)
    },
    buildToolRenderContext,
    syncScrollOverlays,
    refreshThinkingHeaders: (width?: number) => {
      pruneDestroyedThinkingBlocks()
      const maxWidth =
        width !== undefined && Number.isFinite(width) && width > 0
          ? Math.max(20, Math.floor(width) - 4)
          : undefined
      for (const block of thinkingBlocks) block.refreshHeader(maxWidth)
    },
    jumpTranscriptToBottom,
    checkTranscriptScrollVirtualization,
    appendWelcomeHeader,
    createNoticeNode,
    appendNotice,
    createMarkdownBlockNode,
    appendMarkdownBlock,
    appendUserMessage,
    appendDiffBlock,
    createTBenchProgressCallbacks,
    buildStaticTurnBox,
    replayRestoredSession,
    rebuildTranscriptFromSession,
    clearForNewSession,
    beginLiveTurn,
    setActiveTurnLiveTools: (mgr) => {
      activeTurnLiveTools = mgr
    },
    getFocusedBlockId,
    focusNextToolBlock,
    focusPrevToolBlock,
    toggleFocusedToolBlock,
    clearFocusedToolBlock,
    onThemeChanged: () => {
      const theme = deps.getTheme()
      syntaxStyle = createPsionicSyntaxStyle(renderer.nativeScene, theme)
      thinkingSyntaxStyle = createPsionicThinkingSyntaxStyle(renderer.nativeScene, theme)
      syncScrollOverlays()
      runRemountVisible()
      if (activeTurnLiveTools) activeTurnLiveTools.rerenderAll(renderer, buildToolRenderContext())
    },
    remountVisible: () => {
      runRemountVisible()
    },
    dispose: () => {
      unsubscribeBlink()
      blinkController.dispose()
      activeTurnLiveTools?.dispose()
      activeTurnLiveTools = undefined
      activeFlushScheduler?.dispose()
      activeFlushScheduler = undefined
      disposeThinkingBlocks()
      clearFocusableBlocks()
      transcriptWindow.clear()
    }
  }
}
