/**
 * Transcript stream management, `TurnPart[]` `SubscriptionRef` turn projection,
 * `Ctrl+O` verbose toggling, scrollback virtualization, and `Rewind` rebuild helpers
 * extracted from `chatApp.ts`.
 */
import * as fs from "node:fs"
import { pathToFileURL } from "node:url"
import {
  BoxRenderable, ScrollBoxRenderable, StyledText, TextRenderable, bg, bold, fg, link, t,
  type CliRenderer, type MarkdownRenderable, type Renderable, type SyntaxStyle
} from "@opentui/core"
import type { TextChunk } from "@opentui/core"
import type { TBenchProgressCallbacks } from "@openagentsinc/agent/tbench/tbenchTypes.ts"
import type { ChatMessage, ChatTurnMetrics } from "../chat/provider.ts"
import type { TuiSessionController } from "../contracts/sessionView.ts"
import {
  extractPersistedToolDiffMetadata, parseSessionFile,
  type CompactionBoundaryMarker, type LoadedSession, type PersistedToolDiffMetadata,
  type RestoredSessionTurn, type RestoredToolCall
} from "../chat/transcript.ts"
import { makeToolCallId } from "../contracts/ids.ts"
import { formatJumpToBottomLabel, formatStickyPromptText, openExternalLinkSafe } from "./chromeHelpers.ts"
import { findComposerPillSpans } from "./composerHelpers.ts"
import {
  buildInlineDiffFromPersistedDiff, buildStructuredInlineDiffFromToolArgs,
  createDiffBlockRenderable, type ClassifiedDiffLine
} from "./diff.ts"
import {
  LiveThroughputTracker, PSIONIC_GLYPHS, formatTurnMetrics, formatUserMessageForDisplay
} from "./layout.ts"
import { createPsionicMarkdownRenderable, prepareMarkdownForDisplay } from "./markdown.ts"
import { RenderSlot, evictChildFromContainer } from "./state/renderSlot.ts"
import {
  createTuiSessionStore, projectTurnPartsToSegments, restoredToolToRenderInput, snapshotToTurnParts,
  type LegacyStaticTurnPreToolStep, type PlannedTurnSegment, type TuiSessionStore,
  type TurnPart, type TurnRecord
} from "./state/sessionStore.ts"
import {
  createPsionicSyntaxStyle, createPsionicThinkingSyntaxStyle, type PsionicThemeTokens
} from "./theme.ts"
import { createPsionicThinkingBlock, type ThinkingBlockHandle } from "./thinkingBlock.ts"
import type { ToastInput } from "./toastQueue.ts"
import {
  BashTailBuffer, BlinkingIndicatorController, CollapsedReadSearchGroup,
  coalesceAdjacentFileEdits, createCollapsedReadSearchGroupRenderable,
  createSettledToolRunRenderable, createToolCallRenderable,
  defaultToolRendererRegistry, isReadSearchBurstTool, makeDeterministicGroupId,
  nextToolExpansionMode, partitionSettledToolRuns,
  renderCoalescedEditGroup, renderToolCall, resolveToolDotColor,
  type CoalescedEditGroup, type SettledToolSegment, type ToolExpansionMode,
  type ToolIndicatorHandle, type ToolRenderContext, type ToolRenderInput,
  type ToolRendererRegistry
} from "./toolRenderers.ts"
import {
  AdaptiveFlushScheduler, VirtualizedTranscriptWindow,
  formatEarlierItemsIndicator, formatLaterItemsIndicator
} from "./transcriptWindow.ts"

interface ToolTreeRow {
  readonly box: BoxRenderable
  readonly dot: TextRenderable
  readonly result: TextRenderable
}

/** Convert a persisted `RestoredToolCall` into a full `ToolRenderInput` preserving Myers diffs. */
export function restoredToolCallToRenderInput(tool: RestoredToolCall): ToolRenderInput {
  return restoredToolToRenderInput(tool)
}

interface LiveToolEntry {
  input: ToolRenderInput
  bashBuffer?: BashTailBuffer | undefined
  wrapper?: BoxRenderable | undefined
  burstGroup?: CollapsedReadSearchGroup | undefined
  indicatorHandle?: ToolIndicatorHandle | undefined
}

interface LiveBurstGroupEntry {
  readonly group: CollapsedReadSearchGroup
  readonly wrapper: BoxRenderable
  indicatorHandle?: ToolIndicatorHandle | undefined
}

export interface FocusableTranscriptBlockDescriptor {
  readonly blockId: string
  readonly kind: "tool" | "group"
  readonly wrapper?: BoxRenderable | undefined
  readonly toggle: () => ToolExpansionMode
  readonly repaint: () => void
}

export interface ChatAppToolStreamManagerOptions {
  readonly expandedGroupIds?: Set<string> | undefined
  readonly toolExpansionModes?: Map<string, ToolExpansionMode> | undefined
  readonly groupExpansionModes?: Map<string, ToolExpansionMode> | undefined
  readonly getFocusedBlockId?: (() => string | undefined) | undefined
  readonly onExpansionChange?: (() => void) | undefined
  readonly turnId?: string | undefined
  readonly getContext?: (() => ToolRenderContext) | undefined
  readonly getToolExpansionMode?: ((toolId: string) => ToolExpansionMode | undefined) | undefined
  readonly getGroupExpansionMode?: ((groupId: string) => ToolExpansionMode | undefined) | undefined
  readonly cycleToolExpansionMode?: ((toolId: string) => ToolExpansionMode) | undefined
  readonly cycleGroupExpansionMode?: ((groupId: string) => ToolExpansionMode) | undefined
  readonly onRegisterFocusableBlock?: ((block: FocusableTranscriptBlockDescriptor) => void) | undefined
}

/**
 * Manages per-turn tool rendering, streaming Bash 5-line rolling tails,
 * `CollapsedReadSearchGroup` bursts, O(1) blink dot mutation, per-item/per-group
 * 3-state expansion, and live `Ctrl+O` verbose expansion with `RenderSlot` cleanup
 * (`destroyRecursively()`) on wrapper updates.
 */
export class ChatAppToolStreamManager {
  private readonly entries = new Map<string, LiveToolEntry>()
  private readonly orderedInputs: Array<ToolRenderInput> = []
  private readonly registry: ToolRendererRegistry
  private activeBurstGroup: CollapsedReadSearchGroup | undefined
  private activeBurstWrapper: BoxRenderable | undefined
  private readonly groups: Array<LiveBurstGroupEntry> = []
  private readonly wrapperSlots = new WeakMap<BoxRenderable, RenderSlot<Renderable>>()
  private readonly onToolUpsert: ((call: ToolRenderInput) => void) | undefined
  private readonly expandedToolIds: Set<string>
  private readonly expandedGroupIds: Set<string>
  private readonly toolExpansionModes: Map<string, ToolExpansionMode>
  private readonly groupExpansionModes: Map<string, ToolExpansionMode>
  private readonly getFocusedBlockId: (() => string | undefined) | undefined
  private readonly onExpansionChange: (() => void) | undefined
  private readonly turnId: string | undefined
  private readonly options: ChatAppToolStreamManagerOptions

  constructor(
    registry: ToolRendererRegistry = defaultToolRendererRegistry,
    onToolUpsert?: (call: ToolRenderInput) => void,
    expandedToolIds: Set<string> = new Set<string>(),
    options: ChatAppToolStreamManagerOptions = {}
  ) {
    this.registry = registry
    this.onToolUpsert = onToolUpsert
    this.expandedToolIds = expandedToolIds
    this.options = options
    this.expandedGroupIds = options.expandedGroupIds ?? new Set<string>()
    this.toolExpansionModes = options.toolExpansionModes ?? new Map<string, ToolExpansionMode>()
    this.groupExpansionModes = options.groupExpansionModes ?? new Map<string, ToolExpansionMode>()
    this.getFocusedBlockId = options.getFocusedBlockId
    this.onExpansionChange = options.onExpansionChange
    this.turnId = options.turnId
  }

  private getWrapperSlot(wrapper: BoxRenderable): RenderSlot<Renderable> {
    let slot = this.wrapperSlots.get(wrapper)
    if (!slot) {
      slot = new RenderSlot<Renderable>(wrapper)
      this.wrapperSlots.set(wrapper, slot)
    }
    return slot
  }

  private resolveLatestContext(fallbackCtx: ToolRenderContext): ToolRenderContext {
    return this.options.getContext ? this.options.getContext() : fallbackCtx
  }

  private getToolOverride(toolId: string): ToolExpansionMode | undefined {
    if (this.options.getToolExpansionMode) {
      return this.options.getToolExpansionMode(toolId)
    }
    return this.toolExpansionModes.get(toolId) ?? (this.expandedToolIds.has(toolId) ? "expanded" : undefined)
  }

  private getGroupOverride(groupId: string): ToolExpansionMode | undefined {
    if (this.options.getGroupExpansionMode) {
      return this.options.getGroupExpansionMode(groupId)
    }
    return this.groupExpansionModes.get(groupId) ?? (this.expandedGroupIds.has(groupId) ? "expanded" : undefined)
  }

  private syncToolModeCache(toolId: string, mode: ToolExpansionMode): void {
    if (mode === "collapsed") {
      this.toolExpansionModes.delete(toolId)
      this.expandedToolIds.delete(toolId)
    } else if (mode === "preview") {
      this.toolExpansionModes.set(toolId, "preview")
      this.expandedToolIds.delete(toolId)
    } else {
      this.toolExpansionModes.set(toolId, "expanded")
      this.expandedToolIds.add(toolId)
    }
  }

  private syncGroupModeCache(groupId: string, mode: ToolExpansionMode): void {
    if (mode === "collapsed") {
      this.groupExpansionModes.delete(groupId)
      this.expandedGroupIds.delete(groupId)
    } else if (mode === "preview") {
      this.groupExpansionModes.set(groupId, "preview")
      this.expandedGroupIds.delete(groupId)
    } else {
      this.groupExpansionModes.set(groupId, "expanded")
      this.expandedGroupIds.add(groupId)
    }
  }

  private cycleToolMode(toolId: string): ToolExpansionMode {
    const nextMode = this.options.cycleToolExpansionMode
      ? this.options.cycleToolExpansionMode(toolId)
      : nextToolExpansionMode(this.getToolOverride(toolId) ?? "collapsed")
    this.syncToolModeCache(toolId, nextMode)
    this.onExpansionChange?.()
    return nextMode
  }

  private cycleGroupMode(groupId: string): ToolExpansionMode {
    const nextMode = this.options.cycleGroupExpansionMode
      ? this.options.cycleGroupExpansionMode(groupId)
      : nextToolExpansionMode(this.getGroupOverride(groupId) ?? "collapsed")
    this.syncGroupModeCache(groupId, nextMode)
    this.onExpansionChange?.()
    return nextMode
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

  breakBurstGroup(): void {
    this.activeBurstGroup = undefined
    this.activeBurstWrapper = undefined
  }

  /**
   * GB-08 O(1) in-place blink dot update: mutates only the active indicator handle
   * foreground color on running tools and active burst groups — zero `RenderSlot`
   * clears, zero `destroyRecursively()` calls, and zero subtree allocations.
   */
  updateBlinkingIndicators(
    theme: PsionicThemeTokens,
    blinkOn: boolean,
    prefersReducedMotion: boolean
  ): number {
    const nextColor = resolveToolDotColor("running", theme, {
      blinkOn,
      prefersReducedMotion
    })
    let updated = 0
    for (const groupEntry of this.groups) {
      if (!groupEntry.group.isActive()) continue
      if (groupEntry.indicatorHandle) {
        groupEntry.indicatorHandle.setIndicatorColor(nextColor)
        updated += 1
      }
    }
    for (const entry of this.entries.values()) {
      if (entry.burstGroup) continue
      if (entry.input.state !== "running") continue
      if (entry.indicatorHandle) {
        entry.indicatorHandle.setIndicatorColor(nextColor)
        updated += 1
      }
    }
    return updated
  }

  startTool(
    params: { readonly id: string; readonly name: string; readonly summary: string; readonly rawArgs?: string | undefined },
    renderHooks?: {
      readonly renderer: CliRenderer; readonly turnContent: BoxRenderable
      readonly getContext: () => ToolRenderContext; readonly onGroupChange: () => void
    }
  ): ToolRenderInput {
    const bashBuffer = params.name.toLowerCase() === "bash" ? new BashTailBuffer() : undefined
    const input: ToolRenderInput = {
      id: params.id, name: params.name, summary: params.summary,
      ...(params.rawArgs !== undefined ? { rawArgs: params.rawArgs } : {}),
      state: "running", preview: "Running…"
    }
    this.orderedInputs.push(input)

    const ctx = renderHooks?.getContext()
    if (isReadSearchBurstTool(params.name) && ctx && !ctx.verbose && renderHooks) {
      if (!this.activeBurstGroup || !this.activeBurstWrapper) {
        const groupId = makeDeterministicGroupId("burst", params.id, this.turnId)
        const wrapper = new BoxRenderable(renderHooks.renderer, { width: "100%", flexDirection: "column" })
        const group = new CollapsedReadSearchGroup({
          id: groupId,
          registry: this.registry,
          onChange: () => {
            if (!wrapper.isDestroyed) {
              this.paintBurstWrapper(renderHooks.renderer, wrapper, group, renderHooks.getContext())
              renderHooks.onGroupChange()
            }
          }
        })
        this.activeBurstGroup = group
        this.activeBurstWrapper = wrapper
        this.groups.push({ group, wrapper })
        renderHooks.turnContent.add(wrapper)
        this.options.onRegisterFocusableBlock?.({
          blockId: groupId,
          kind: "group",
          wrapper,
          toggle: () => {
            const nextMode = this.cycleGroupMode(groupId)
            if (!wrapper.isDestroyed) {
              this.paintBurstWrapper(renderHooks.renderer, wrapper, group, this.resolveLatestContext(renderHooks.getContext()))
              renderHooks.renderer.requestRender()
            }
            return nextMode
          },
          repaint: () => {
            if (!wrapper.isDestroyed) {
              this.paintBurstWrapper(renderHooks.renderer, wrapper, group, this.resolveLatestContext(renderHooks.getContext()))
            }
          }
        })
      }
      this.activeBurstGroup.addCall(input)
      this.entries.set(params.id, { input, burstGroup: this.activeBurstGroup, wrapper: this.activeBurstWrapper })
      this.paintBurstWrapper(renderHooks.renderer, this.activeBurstWrapper, this.activeBurstGroup, ctx)
      this.onToolUpsert?.(input)
      return input
    }

    this.activeBurstGroup = undefined
    this.activeBurstWrapper = undefined
    let wrapper: BoxRenderable | undefined
    let indicatorHandle: ToolIndicatorHandle | undefined
    if (renderHooks && ctx) {
      wrapper = new BoxRenderable(renderHooks.renderer, { width: "100%", flexDirection: "column" })
      indicatorHandle = this.paintSingleWrapper(renderHooks.renderer, wrapper, input, ctx)
      renderHooks.turnContent.add(wrapper)
      const mountedWrapper = wrapper
      this.options.onRegisterFocusableBlock?.({
        blockId: params.id,
        kind: "tool",
        wrapper: mountedWrapper,
        toggle: () => {
          const nextMode = this.cycleToolMode(params.id)
          if (!mountedWrapper.isDestroyed) {
            const latest = this.entries.get(params.id)?.input ?? input
            this.paintSingleWrapper(renderHooks.renderer, mountedWrapper, latest, this.resolveLatestContext(renderHooks.getContext()))
            renderHooks.renderer.requestRender()
          }
          return nextMode
        },
        repaint: () => {
          if (!mountedWrapper.isDestroyed) {
            const latest = this.entries.get(params.id)?.input ?? input
            this.paintSingleWrapper(renderHooks.renderer, mountedWrapper, latest, this.resolveLatestContext(renderHooks.getContext()))
          }
        }
      })
    }
    this.entries.set(params.id, { input, bashBuffer, wrapper, indicatorHandle })
    this.onToolUpsert?.(input)
    return input
  }

  updateProgress(
    params: {
      readonly id: string; readonly name: string; readonly detail: string
      readonly chunk?: string | undefined; readonly stream?: "stdout" | "stderr" | undefined
      readonly stdout?: string | undefined; readonly stderr?: string | undefined
      readonly progressPercent?: number | undefined; readonly elapsedMs?: number | undefined
      readonly timeoutMs?: number | undefined; readonly totalBytes?: number | undefined
      readonly totalLines?: number | undefined
    },
    renderHooks?: { readonly renderer: CliRenderer; readonly getContext: () => ToolRenderContext }
  ): ToolRenderInput | undefined {
    const entry = this.entries.get(params.id)
    if (!entry) return undefined

    if (entry.bashBuffer) {
      if (params.stdout && params.stdout.length > 0) entry.bashBuffer.appendStdout(params.stdout)
      if (params.stderr && params.stderr.length > 0) entry.bashBuffer.appendStderr(params.stderr)
      if (params.chunk && params.chunk.length > 0) {
        entry.bashBuffer.append(params.stream ?? "stdout", params.chunk)
      } else if (
        params.elapsedMs === undefined &&
        !params.stdout &&
        !params.stderr &&
        params.detail.trim().length > 0 &&
        params.detail !== "Running…"
      ) {
        entry.bashBuffer.appendStdout(params.detail.endsWith("\n") ? params.detail : `${params.detail}\n`)
      }
    }

    const tail = entry.bashBuffer?.getLiveTail()
    const stats = entry.bashBuffer?.getStats()
    entry.input = {
      ...entry.input,
      progressDetail: params.detail,
      ...(params.progressPercent !== undefined ? { progressPercent: params.progressPercent } : {}),
      ...(params.elapsedMs !== undefined ? { elapsedMs: params.elapsedMs } : {}),
      ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
      ...(tail && tail.visible.length > 0 ? { liveTail: tail.visible } : {}),
      ...(params.totalLines !== undefined
        ? { totalLines: params.totalLines }
        : stats
          ? { totalLines: stats.totalLines }
          : {}),
      ...(params.totalBytes !== undefined
        ? { totalBytes: params.totalBytes }
        : stats
          ? { totalBytes: stats.totalBytes }
          : {})
    }

    if (entry.burstGroup) {
      entry.burstGroup.updateCall(params.id, entry.input)
    } else if (entry.wrapper && renderHooks) {
      entry.indicatorHandle = this.paintSingleWrapper(renderHooks.renderer, entry.wrapper, entry.input, renderHooks.getContext())
    }
    this.onToolUpsert?.(entry.input)
    return entry.input
  }

  finishTool(
    params: {
      readonly id: string; readonly name: string; readonly summary: string; readonly preview: string
      readonly ok: boolean; readonly durationMs: number; readonly fullOutput?: string | undefined
      readonly stdout?: string | undefined; readonly stderr?: string | undefined
      readonly exitCode?: number | undefined; readonly totalBytes?: number | undefined
      readonly totalLines?: number | undefined; readonly persistedDiff?: PersistedToolDiffMetadata | undefined
      readonly rawArgs?: string | undefined
    },
    renderHooks?: { readonly renderer: CliRenderer; readonly turnContent: BoxRenderable; readonly getContext: () => ToolRenderContext }
  ): ToolRenderInput {
    const existing = this.entries.get(params.id)
    const rawArgs = params.rawArgs ?? existing?.input.rawArgs
    const bufferedStdout = existing?.bashBuffer?.getFullStdout()
    const bufferedStderr = existing?.bashBuffer?.getFullStderr()
    const bgMatch = /^Backgrounded \(([^·)\s]+)/i.exec(params.preview)
    const stdout =
      params.stdout ??
      (bgMatch && bufferedStdout && bufferedStdout.trim().length > 0
        ? `${bufferedStdout.trimEnd()}\n\n${params.preview}`
        : bufferedStdout && bufferedStdout.length > 0
          ? bufferedStdout
          : undefined)
    const stderr = params.stderr ?? (bufferedStderr && bufferedStderr.length > 0 ? bufferedStderr : undefined)
    const stats = existing?.bashBuffer?.getStats()

    let persistedDiff = params.persistedDiff
    if (!persistedDiff && params.ok && rawArgs && (params.name === "edit" || params.name === "write")) {
      const structured = buildStructuredInlineDiffFromToolArgs(params.name, rawArgs)
      if (structured && structured.hunks.length > 0) {
        persistedDiff = {
          filePath: structured.filePath, toolName: structured.toolName,
          addedLines: structured.addedLines, removedLines: structured.removedLines, summary: structured.summary,
          hunks: structured.hunks.map((h) => ({
            oldStart: h.oldStart, oldCount: h.oldCount, newStart: h.newStart, newCount: h.newCount, header: h.header,
            lines: h.lines.map((l) => ({
              kind: l.kind, content: l.content,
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
      outcome: bgMatch ? "backgrounded" : params.ok ? "ok" : "error",
      ...(bgMatch?.[1] ? { backgroundTaskId: bgMatch[1] } : {}),
      preview: params.preview,
      durationMs: params.durationMs,
      ...(params.fullOutput !== undefined ? { fullOutput: params.fullOutput } : {}),
      ...(stdout !== undefined ? { stdout } : {}),
      ...(stderr !== undefined ? { stderr } : {}),
      ...(params.exitCode !== undefined ? { exitCode: params.exitCode } : {}),
      ...(params.totalBytes !== undefined ? { totalBytes: params.totalBytes } : stats ? { totalBytes: stats.totalBytes } : {}),
      ...(params.totalLines !== undefined ? { totalLines: params.totalLines } : stats ? { totalLines: stats.totalLines } : {}),
      ...(persistedDiff !== undefined ? { persistedDiff } : {})
    }

    if (existing) {
      existing.input = updated
      if (existing.burstGroup) {
        existing.burstGroup.completeCall(params.id, updated)
        if (existing.wrapper && renderHooks) {
          this.paintBurstWrapper(renderHooks.renderer, existing.wrapper, existing.burstGroup, renderHooks.getContext())
        }
      } else if (existing.wrapper && renderHooks) {
        existing.indicatorHandle = this.paintSingleWrapper(renderHooks.renderer, existing.wrapper, updated, renderHooks.getContext())
      }
    } else {
      this.orderedInputs.push(updated)
      let wrapper: BoxRenderable | undefined
      let indicatorHandle: ToolIndicatorHandle | undefined
      if (renderHooks) {
        wrapper = new BoxRenderable(renderHooks.renderer, { width: "100%", flexDirection: "column" })
        indicatorHandle = this.paintSingleWrapper(renderHooks.renderer, wrapper, updated, renderHooks.getContext())
        renderHooks.turnContent.add(wrapper)
        const mountedWrapper = wrapper
        this.options.onRegisterFocusableBlock?.({
          blockId: params.id,
          kind: "tool",
          wrapper: mountedWrapper,
          toggle: () => {
            const nextMode = this.cycleToolMode(params.id)
            if (!mountedWrapper.isDestroyed) {
              const latest = this.entries.get(params.id)?.input ?? updated
              this.paintSingleWrapper(renderHooks.renderer, mountedWrapper, latest, this.resolveLatestContext(renderHooks.getContext()))
              renderHooks.renderer.requestRender()
            }
            return nextMode
          },
          repaint: () => {
            if (!mountedWrapper.isDestroyed) {
              const latest = this.entries.get(params.id)?.input ?? updated
              this.paintSingleWrapper(renderHooks.renderer, mountedWrapper, latest, this.resolveLatestContext(renderHooks.getContext()))
            }
          }
        })
      }
      this.entries.set(params.id, { input: updated, wrapper, indicatorHandle })
    }
    this.onToolUpsert?.(updated)
    return updated
  }

  rerenderAll(renderer: CliRenderer, ctx: ToolRenderContext): void {
    const renderedWrappers = new Set<BoxRenderable>()
    for (const { group, wrapper } of this.groups) {
      if (!wrapper.isDestroyed) {
        this.paintBurstWrapper(renderer, wrapper, group, ctx)
      }
      renderedWrappers.add(wrapper)
    }
    for (const entry of this.entries.values()) {
      if (entry.wrapper && !entry.burstGroup && !renderedWrappers.has(entry.wrapper)) {
        if (!entry.wrapper.isDestroyed) {
          entry.indicatorHandle = this.paintSingleWrapper(renderer, entry.wrapper, entry.input, ctx)
        }
        renderedWrappers.add(entry.wrapper)
      }
    }
  }

  private paintSingleWrapper(
    renderer: CliRenderer,
    wrapper: BoxRenderable,
    input: ToolRenderInput,
    ctx: ToolRenderContext
  ): ToolIndicatorHandle | undefined {
    const override = this.getToolOverride(input.id)
    const effectiveMode: ToolExpansionMode = ctx.verbose ? "expanded" : (override ?? "collapsed")
    const effectiveCtx: ToolRenderContext = {
      ...ctx,
      expansionMode: effectiveMode,
      verbose: effectiveMode === "expanded"
    }
    const isFocused = this.getFocusedBlockId?.() === input.id
    let indicatorHandle: ToolIndicatorHandle | undefined
    this.getWrapperSlot(wrapper).renderInto((c) => {
      const node = createToolCallRenderable(
        renderer,
        renderToolCall(input, effectiveCtx, this.registry),
        effectiveCtx.theme,
        {
          isExpanded: effectiveMode === "expanded",
          expansionMode: effectiveMode,
          isFocused,
          suppressDecorativeBg: effectiveCtx.suppressDecorativeBg,
          onToggleExpand: () => {
            this.cycleToolMode(input.id)
            const latest = this.entries.get(input.id)?.input ?? input
            this.paintSingleWrapper(renderer, wrapper, latest, this.resolveLatestContext(ctx))
            renderer.requestRender()
          }
        }
      )
      if (node) {
        indicatorHandle = node.indicatorHandle
        c.add(node)
      }
    })
    const existing = this.entries.get(input.id)
    if (existing) existing.indicatorHandle = indicatorHandle
    return indicatorHandle
  }

  private paintBurstWrapper(
    renderer: CliRenderer,
    wrapper: BoxRenderable,
    group: CollapsedReadSearchGroup,
    ctx: ToolRenderContext
  ): ToolIndicatorHandle | undefined {
    const override = this.getGroupOverride(group.id)
    const effectiveMode: ToolExpansionMode = ctx.verbose ? "expanded" : (override ?? "collapsed")
    const effectiveCtx: ToolRenderContext = {
      ...ctx,
      expansionMode: effectiveMode,
      verbose: effectiveMode === "expanded"
    }
    const isFocused = this.getFocusedBlockId?.() === group.id
    let indicatorHandle: ToolIndicatorHandle | undefined
    this.getWrapperSlot(wrapper).renderInto((c) => {
      const node = createCollapsedReadSearchGroupRenderable(
        renderer,
        group,
        effectiveCtx,
        {
          expansionMode: effectiveMode,
          isFocused,
          suppressDecorativeBg: effectiveCtx.suppressDecorativeBg,
          registry: this.registry,
          onToggleExpand: () => {
            this.cycleGroupMode(group.id)
            this.paintBurstWrapper(renderer, wrapper, group, this.resolveLatestContext(ctx))
            renderer.requestRender()
          }
        }
      )
      indicatorHandle = node.indicatorHandle
      c.add(node)
    })
    const groupEntry = this.groups.find((g) => g.group === group)
    if (groupEntry) groupEntry.indicatorHandle = indicatorHandle
    return indicatorHandle
  }

  dispose(): void {
    for (const { group } of this.groups) group.dispose()
    this.groups.length = 0
    this.activeBurstGroup = undefined
    this.activeBurstWrapper = undefined
  }
}

export type StaticTurnPreToolStep = LegacyStaticTurnPreToolStep

export interface StaticTurnSnapshot {
  readonly turnId?: string | undefined
  readonly reasoning: string
  readonly reasoningElapsedMs?: number | undefined
  readonly preToolSteps?: ReadonlyArray<StaticTurnPreToolStep> | undefined
  readonly parts?: ReadonlyArray<TurnPart> | undefined
  readonly tools: ReadonlyArray<ToolRenderInput>
  readonly reply: string
  readonly metrics?: ChatTurnMetrics | undefined
  readonly compactionBefore?: ReadonlyArray<CompactionBoundaryMarker> | undefined
  readonly compactionAfter?: ReadonlyArray<CompactionBoundaryMarker> | undefined
}

export type PlannedStaticTurnSegment = PlannedTurnSegment

/** Compute exact chronological segments for `buildStaticTurnBox` via ordered `TurnPart[]`. */
export function planStaticTurnSegments(
  turn: StaticTurnSnapshot,
  options: { readonly showThinking?: boolean | undefined } = {}
): ReadonlyArray<PlannedStaticTurnSegment> {
  const parts = snapshotToTurnParts(turn)
  return projectTurnPartsToSegments(parts, {
    showThinking: options.showThinking,
    compactionBefore: turn.compactionBefore,
    compactionAfter: turn.compactionAfter
  })
}

export interface ReconstructedHistoryTurn extends RestoredSessionTurn {
  readonly preToolSteps?: ReadonlyArray<StaticTurnPreToolStep> | undefined
}

export function reconstructTurnsFromChatHistory(
  history: ReadonlyArray<ChatMessage>
): ReadonlyArray<ReconstructedHistoryTurn> {
  const turns: Array<{
    turn: number; prompt: string; reasoning: string
    preToolSteps: Array<StaticTurnPreToolStep>; tools: Array<RestoredToolCall>; reply: string
  }> = []
  const toolResultById = new Map<string, string>()
  for (const msg of history) {
    if (msg.role === "tool" && msg.toolCallId) toolResultById.set(msg.toolCallId, msg.content)
  }
  for (const msg of history) {
    if (msg.role === "user") {
      if (msg.content.startsWith("<bash-input>")) continue
      turns.push({ turn: turns.length + 1, prompt: msg.content, reasoning: "", preToolSteps: [], tools: [], reply: "" })
      continue
    }
    if (msg.role === "assistant") {
      let current = turns[turns.length - 1]
      if (!current) {
        current = { turn: 1, prompt: "", reasoning: "", preToolSteps: [], tools: [], reply: "" }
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
          const firstLine = rawOut.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? "ok"
          const diff =
            call.name === "edit" || call.name === "write"
              ? extractPersistedToolDiffMetadata(call.name, call.arguments)
              : undefined
          current.tools.push({
            id: makeToolCallId(call.id), name: call.name, summary: call.name, ok: true,
            preview: firstLine.slice(0, 120), durationMs: 0, arguments: call.arguments,
            ...(diff ? { diff } : {})
          })
        }
      } else {
        if (msg.reasoningContent && msg.reasoningContent.trim().length > 0) current.reasoning = msg.reasoningContent.trim()
        if (msg.content.trim().length > 0) current.reply = msg.content
      }
    }
  }
  return turns.map((t) => ({
    turn: t.turn, prompt: t.prompt, reasoning: t.reasoning,
    ...(t.preToolSteps.length > 0 ? { preToolSteps: t.preToolSteps } : {}),
    tools: t.tools, reply: t.reply
  }))
}

export interface TranscriptControllerDeps {
  readonly renderer: CliRenderer
  readonly scrollBox: ScrollBoxRenderable
  readonly stickyPromptBar: BoxRenderable
  readonly stickyPromptText: TextRenderable
  readonly jumpToBottomBar: BoxRenderable
  readonly jumpToBottomText: TextRenderable
  readonly sessionStore?: TuiSessionStore | undefined
  readonly maxMountedTranscriptItems?: number | undefined
  readonly initialVerbose?: boolean | undefined
  readonly initialShowThinking?: boolean | undefined
  readonly isClosing: () => boolean
  readonly getTheme: () => PsionicThemeTokens
  readonly getSession: () => TuiSessionController | undefined
  readonly getBackgroundShortcutLabel?: (() => string | undefined) | undefined
  readonly getReducedMotion: () => boolean
  readonly getCollapsedReadGroups: () => boolean
  readonly getShowTokenSpeed: () => boolean
  readonly getStoredImagePath?: ((id: number) => string | undefined) | undefined
  readonly getOsc8HyperlinksEnabled?: (() => boolean) | undefined
  readonly emitToScrollbackIfSplitFooter: (createSnapshot: () => BoxRenderable) => void
  readonly buildWelcomeNode: () => BoxRenderable
  readonly onWelcomeUnmounted: () => void
  readonly pushToast: (toast: ToastInput) => string
  readonly updateSpinnerVerb: (verb: string) => void
  readonly onResetSubagentView: () => void
  readonly onChromeUpdated: () => void
}

export interface LiveTurnBlockHandle {
  readonly turnItemId: string
  readonly turnBox: BoxRenderable
  readonly turnContent: BoxRenderable
  readonly metricsText: TextRenderable
  readonly liveToolManager: ChatAppToolStreamManager
  readonly preToolSteps: Array<StaticTurnPreToolStep>
  readonly throughputTracker: LiveThroughputTracker
  readonly streamFlushScheduler: AdaptiveFlushScheduler
  readonly recordThinkingDelta: (delta: string) => void
  readonly recordProseDelta: (delta: string) => void
  readonly recordToolPart: (call: ToolRenderInput) => void
  readonly appendTurnNotice: (text: string, color?: string) => void
  readonly getTurnParts: () => ReadonlyArray<TurnPart>
  readonly ensureThinkingBlock: () => ThinkingBlockHandle
  readonly ensureReplyBlock: () => MarkdownRenderable
  readonly getThinkingBlock: () => ThinkingBlockHandle | undefined
  readonly getReplyBox: () => BoxRenderable | undefined
  readonly getLiveMarkdown: () => MarkdownRenderable | undefined
  readonly setLiveState: (patch: {
    readonly accumulated?: string | undefined; readonly accumulatedReasoning?: string | undefined
    readonly reasoningDirty?: boolean | undefined; readonly replyDirty?: boolean | undefined
    readonly reasoningStartedAt?: number | undefined; readonly reasoningFinalized?: boolean | undefined
    readonly finalizedReasoningSnapshot?: string | undefined; readonly finalizedReasoningElapsedMs?: number | undefined
    readonly finalizedMetricsSnapshot?: ChatTurnMetrics | undefined; readonly turnFinalText?: string | undefined
  }) => void
  readonly getLiveState: () => {
    readonly accumulated: string; readonly accumulatedReasoning: string
    readonly reasoningStartedAt: number | undefined; readonly reasoningFinalized: boolean
    readonly currentRoundReasoningElapsedMs: number | undefined
    readonly finalizedReasoningSnapshot: string; readonly finalizedReasoningElapsedMs: number | undefined
    readonly turnFinalText: string
  }
  readonly updateLiveMetrics: (now: number) => void
  readonly scheduleStreamFlush: (deltaChars: number, immediate?: boolean) => void
  readonly clearStreamFlushTimer: () => void
  readonly flushStreamBuffers: () => void
  readonly finalizeThinkingHeader: () => void
  readonly resetRoundBlocksForNextStep: () => void
  readonly discardCurrentRoundBlocks: () => void
  readonly finalizeTurnItem: (snapshot: StaticTurnSnapshot) => void
  readonly interruptTurnItem: (cancelledText?: string) => void
  readonly failTurnItem: () => void
  readonly unpinTurnItem: () => void
  readonly removeTurnItem: () => void
  readonly dispose: () => void
}

export interface TranscriptController {
  readonly sessionStore: TuiSessionStore
  readonly transcriptWindow: VirtualizedTranscriptWindow<Renderable>
  readonly blinkController: BlinkingIndicatorController
  readonly nextTranscriptItemId: (prefix: string) => string
  readonly getSyntaxStyle: () => SyntaxStyle
  readonly getThinkingSyntaxStyle: () => SyntaxStyle
  readonly isVerbose: () => boolean
  readonly setVerbose: (next: boolean) => void
  readonly toggleVerboseTranscript: () => boolean
  readonly getShowThinking: () => boolean
  readonly setShowThinking: (next: boolean, remount?: boolean) => void
  readonly setTerminalFocused: (focused: boolean) => void
  readonly buildToolRenderContext: () => ToolRenderContext
  readonly syncScrollOverlays: () => void
  readonly refreshThinkingHeaders: (width?: number) => void
  readonly jumpTranscriptToBottom: () => void
  readonly checkTranscriptScrollVirtualization: () => void
  readonly appendWelcomeHeader: () => void
  readonly createNoticeNode: (text: string, color: string) => BoxRenderable
  readonly appendNotice: (text: string, color?: string) => void
  readonly createMarkdownBlockNode: (markdown: string) => BoxRenderable
  readonly appendMarkdownBlock: (markdown: string) => void
  readonly appendUserMessage: (text: string) => void
  readonly appendDiffBlock: (lines: ReadonlyArray<ClassifiedDiffLine>) => void
  readonly createTBenchProgressCallbacks: () => TBenchProgressCallbacks
  readonly buildStaticTurnBox: (turn: StaticTurnSnapshot) => BoxRenderable
  readonly replayRestoredSession: (loaded: LoadedSession) => void
  readonly rebuildTranscriptFromSession: () => void
  readonly clearForNewSession: () => void
  readonly beginLiveTurn: (turnId: number, prompt?: string) => LiveTurnBlockHandle
  readonly setActiveTurnLiveTools: (mgr: ChatAppToolStreamManager | undefined) => void
  readonly getFocusedBlockId: () => string | undefined
  readonly focusNextToolBlock: () => string | undefined
  readonly focusPrevToolBlock: () => string | undefined
  readonly toggleFocusedToolBlock: () => ToolExpansionMode | undefined
  readonly clearFocusedToolBlock: () => void
  readonly onThemeChanged: () => void
  readonly remountVisible: () => void
  readonly dispose: () => void
}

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
    (thinkingSyntaxStyle ??= createPsionicThinkingSyntaxStyle(renderer.nativeScene, deps.getTheme()))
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

  const blinkController = new BlinkingIndicatorController({ prefersReducedMotion: deps.getReducedMotion() })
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
    !b.ownerNode.isDestroyed && (!b.wrapper || (!b.wrapper.isDestroyed && b.wrapper.getChildren().length > 0))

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
      setScrollTop: (nextTop) => { scrollBox.scrollTop = Math.max(0, nextTop) }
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
        const spacerBox = new BoxRenderable(renderer, { width: "100%", height: 1, paddingLeft: 2, paddingRight: 1 })
        spacerBox.add(new TextRenderable(renderer, {
          content: direction === "top" ? formatEarlierItemsIndicator(hiddenCount) : formatLaterItemsIndicator(hiddenCount),
          fg: deps.getTheme().text.muted, width: "100%", height: 1, truncate: true, selectable: false
        }))
        return spacerBox
      },
      updateSpacer: (node, hiddenCount, direction) => {
        if (node instanceof BoxRenderable) {
          const child = node.getChildren()[0]
          if (child instanceof TextRenderable) {
            child.content = direction === "top" ? formatEarlierItemsIndicator(hiddenCount) : formatLaterItemsIndicator(hiddenCount)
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
        ? direction > 0 ? 0 : blocks.length - 1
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
    theme: deps.getTheme(), verbose: verboseTranscript, blinkOn: blinkController.isBlinkOn(),
    prefersReducedMotion: deps.getReducedMotion(), maxWidth: Math.max(40, (renderer.width || 100) - 4),
    cwd: deps.getSession()?.getCwd() ?? process.cwd(), enableLinks: true,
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
    const distanceFromBottom = Math.max(0, scrollBox.scrollHeight - (scrollBox.scrollTop + viewportHeight))
    const res = transcriptWindow.onScrollPosition({ scrollTop: scrollBox.scrollTop, scrollHeight: scrollBox.scrollHeight, viewportHeight })
    isFollowingTranscriptBottom = distanceFromBottom <= 2 && transcriptWindow.isFollowingTail()
    if (isFollowingTranscriptBottom) unseenTranscriptCount = 0
    syncScrollOverlays()
    if (res.loadedEarlier > 0 || res.loadedLater > 0) renderer.requestRender()
  }

  deps.stickyPromptBar.onMouseDown = () => jumpTranscriptToBottom()
  deps.jumpToBottomBar.onMouseDown = () => jumpTranscriptToBottom()
  scrollBox.verticalScrollBar.onChange = () => checkTranscriptScrollVirtualization()
  scrollBox.onMouseUp = (mouseEvent) => {
    if (renderer.hasSelection && (renderer.getSelection()?.getSelectedText() ?? "").length > 0) return
    const hitUrl = renderer.getLinkAt(mouseEvent.x, mouseEvent.y)
    if (!hitUrl) return
    const opened = openExternalLinkSafe(hitUrl)
    if (opened.ok && opened.url) {
      deps.pushToast({
        key: "osc8-link", tier: "info", durationMs: 3_000,
        message: opened.action === "opened" ? `Opened ${opened.url}` : `Copied link ${opened.url}`
      })
    }
  }

  const appendWelcomeHeader = (): void => {
    transcriptWindow.push({
      id: nextTranscriptItemId("welcome"), kind: "welcome", estimatedLines: 4,
      createNode: deps.buildWelcomeNode, onUnmount: deps.onWelcomeUnmounted
    })
  }

  const createNoticeNode = (text: string, color: string): BoxRenderable => {
    const box = new BoxRenderable(renderer, { width: "100%", flexDirection: "column", paddingLeft: 3, paddingRight: 1 })
    for (const line of text.split("\n")) {
      box.add(new TextRenderable(renderer, { content: line.length > 0 ? line : " ", fg: color, width: "100%", wrapMode: "word" }))
    }
    return box
  }

  const appendNotice = (text: string, color?: string): void => {
    const effectiveColor = color ?? deps.getTheme().text.secondary
    transcriptWindow.push({
      id: nextTranscriptItemId("notice"), kind: "notice",
      estimatedLines: Math.max(1, text.split("\n").length),
      createNode: () => createNoticeNode(text, effectiveColor)
    })
    deps.emitToScrollbackIfSplitFooter(() => createNoticeNode(text, effectiveColor))
    if (!isFollowingTranscriptBottom) { unseenTranscriptCount += 1; syncScrollOverlays() }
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
    const row = new BoxRenderable(renderer, { width: "100%", flexDirection: "row", alignItems: "flex-start", paddingLeft: 1, paddingRight: 1 })
    row.add(new TextRenderable(renderer, { content: PSIONIC_GLYPHS.bullet, fg: theme.text.primary, width: 2, flexShrink: 0, height: 1, selectable: false }))
    const bodyCol = new BoxRenderable(renderer, { flexGrow: 1, flexDirection: "column" })
    bodyCol.add(createPsionicMarkdownRenderable(renderer, ensureSyntaxStyle(), theme, {
      content: prepareMarkdownForDisplay(markdown),
      streaming: false,
      cwd: deps.getSession()?.getCwd() ?? process.cwd(),
      onCodeCopied: notifyCodeBlockCopied
    }))
    row.add(bodyCol)
    return row
  }

  const appendMarkdownBlock = (markdown: string): void => {
    transcriptWindow.push({
      id: nextTranscriptItemId("md"), kind: "markdown",
      estimatedLines: Math.max(2, markdown.split("\n").length),
      createNode: () => createMarkdownBlockNode(markdown)
    })
    deps.emitToScrollbackIfSplitFooter(() => createMarkdownBlockNode(markdown))
    if (!isFollowingTranscriptBottom) { unseenTranscriptCount += 1; syncScrollOverlays() }
    renderer.requestRender()
  }

  const createUserMessageNode = (displayText: string): BoxRenderable => {
    const theme = deps.getTheme()
    const row = new BoxRenderable(renderer, {
      width: "100%", marginTop: 1, backgroundColor: theme.surface.userMessage,
      paddingLeft: 1, paddingRight: 1, flexDirection: "row", alignItems: "flex-start"
    })
    row.add(new TextRenderable(renderer, { content: PSIONIC_GLYPHS.pointer, fg: theme.text.subtle, width: 2, flexShrink: 0, height: 1, selectable: false }))
    const spans = findComposerPillSpans(displayText)
    if (spans.length === 0) {
      row.add(new TextRenderable(renderer, { content: displayText, fg: theme.text.userPrompt, flexGrow: 1, wrapMode: "word" }))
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
    row.add(new TextRenderable(renderer, { content: new StyledText(chunks), fg: theme.text.userPrompt, flexGrow: 1, wrapMode: "word" }))
    return row
  }

  const appendUserMessage = (text: string): void => {
    const displayText = formatUserMessageForDisplay(text)
    currentStickyPrompt = displayText
    if (!transcriptWindow.isFollowingTail()) transcriptWindow.jumpToBottom()
    transcriptWindow.push({
      id: nextTranscriptItemId("prompt"), kind: "prompt",
      estimatedLines: Math.max(2, displayText.split("\n").length + 1),
      createNode: () => createUserMessageNode(displayText)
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
      id: nextTranscriptItemId("diff"), kind: "diff", estimatedLines: Math.max(2, lines.length),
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
      const clean = raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim()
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
        const box = new BoxRenderable(renderer, { width: "100%", flexDirection: "column", paddingLeft: 1, paddingRight: 1 })
        const headerRow = new BoxRenderable(renderer, { width: "100%", flexDirection: "row", alignItems: "flex-start" })
        const dot = new TextRenderable(renderer, { content: PSIONIC_GLYPHS.bullet, fg: theme.text.accent, width: 2, flexShrink: 0, height: 1 })
        headerRow.add(dot)
        headerRow.add(new TextRenderable(renderer, { content: t`${bold(fg(theme.text.primary)(commandLabel))}`, flexGrow: 1, wrapMode: "word" }))
        const resultRow = new BoxRenderable(renderer, { width: "100%", flexDirection: "row", alignItems: "flex-start" })
        resultRow.add(new TextRenderable(renderer, { content: PSIONIC_GLYPHS.resultConnector, fg: theme.text.subtle, width: 5, flexShrink: 0, height: 1 }))
        const result = new TextRenderable(renderer, { content: initialDetail, fg: theme.text.muted, flexGrow: 1, wrapMode: "word" })
        resultRow.add(result)
        box.add(headerRow)
        box.add(resultRow)
        const row: ToolTreeRow = { box, dot, result }
        stepRows.set(stepId, row)
        transcriptWindow.push({
          id: nextTranscriptItemId("tbench-step"), kind: "tool", estimatedLines: 2, initialNode: row.box,
          createNode: () => createNoticeNode(`${commandLabel}: ${String(row.result.content)}`, deps.getTheme().text.secondary)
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
        const firstLine = result.output.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? (ok ? "ok" : `exit ${result.exitCode}`)
        const preview = fmt(firstLine)
        if (row) {
          row.dot.fg = ok ? theme.feedback.success : theme.feedback.error
          row.result.content = result.timedOut ? `timed out · ${preview}` : preview
          row.result.fg = ok ? theme.text.secondary : theme.feedback.error
        } else {
          appendNotice(`${result.commandLabel}: ${preview}`, ok ? theme.text.secondary : theme.feedback.error)
        }
        renderer.requestRender()
      },
      onMarkdownNotice: (md) => { if (!deps.isClosing()) appendMarkdownBlock(md) }
    }
  }

  const createCompactionDividerNode = (marker: CompactionBoundaryMarker): BoxRenderable => {
    const row = new BoxRenderable(renderer, { width: "100%", height: 1, paddingLeft: 1, paddingRight: 1, flexDirection: "row" })
    const label = `─── Context compacted (${marker.trigger}: ${marker.beforeMessages}→${marker.afterMessages} msgs, ~${marker.beforeTokens.toLocaleString("en-US")}→${marker.afterTokens.toLocaleString("en-US")} tok) ───`
    row.add(new TextRenderable(renderer, { content: label, fg: deps.getTheme().text.muted, width: "100%", height: 1, truncate: true, selectable: false }))
    return row
  }

  const buildStaticTurnBox = (turn: StaticTurnSnapshot): BoxRenderable => {
    const theme = deps.getTheme()
    const turnBox = new BoxRenderable(renderer, { width: "100%", marginTop: 1, flexDirection: "column", gap: 1 })
    const toolCtx = buildToolRenderContext()

    const mountStaticSingleTool = (call: ToolRenderInput): void => {
      const wrapper = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
      const slot = new RenderSlot<Renderable>(wrapper)
      let hasVisibleNode = false
      const paintStaticTool = (): void => {
        if (wrapper.isDestroyed) return
        const currentCtx = buildToolRenderContext()
        const effectiveMode = resolveToolEffectiveMode(call.id)
        const effectiveCtx: ToolRenderContext = {
          ...currentCtx,
          expansionMode: effectiveMode,
          verbose: effectiveMode === "expanded"
        }
        const isFocused = sessionStore.getFocusedBlockId() === call.id
        slot.renderInto((c) => {
          const node = createToolCallRenderable(
            renderer,
            renderToolCall(call, effectiveCtx),
            effectiveCtx.theme,
            {
              isExpanded: effectiveMode === "expanded",
              expansionMode: effectiveMode,
              isFocused,
              suppressDecorativeBg: effectiveCtx.suppressDecorativeBg,
              onToggleExpand: () => {
                cycleToolOverride(call.id)
                paintStaticTool()
                renderer.requestRender()
              }
            }
          )
          if (node) {
            hasVisibleNode = true
            c.add(node)
          }
        })
      }
      paintStaticTool()
      if (hasVisibleNode) {
        turnBox.add(wrapper)
        registerFocusableBlock(turnBox, {
          blockId: call.id,
          kind: "tool",
          wrapper,
          toggle: () => {
            const nextMode = cycleToolOverride(call.id)
            paintStaticTool()
            renderer.requestRender()
            return nextMode
          },
          repaint: paintStaticTool
        })
      } else {
        wrapper.destroyRecursively()
      }
    }

    const mountStaticCoalescedEdit = (group: CoalescedEditGroup): void => {
      const wrapper = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
      const slot = new RenderSlot<Renderable>(wrapper)
      const paintCoalesced = (): void => {
        if (wrapper.isDestroyed) return
        const currentCtx = buildToolRenderContext()
        const effectiveMode = resolveGroupEffectiveMode(group.groupId)
        const effectiveCtx: ToolRenderContext = {
          ...currentCtx,
          expansionMode: effectiveMode,
          verbose: effectiveMode === "expanded"
        }
        const isFocused = sessionStore.getFocusedBlockId() === group.groupId
        slot.renderInto((c) => {
          const plan = renderCoalescedEditGroup(group, effectiveCtx)
          const node = createToolCallRenderable(
            renderer,
            plan,
            effectiveCtx.theme,
            {
              isExpanded: effectiveMode === "expanded",
              expansionMode: effectiveMode,
              isFocused,
              suppressDecorativeBg: effectiveCtx.suppressDecorativeBg,
              onToggleExpand: () => {
                cycleGroupOverride(group.groupId)
                paintCoalesced()
                renderer.requestRender()
              }
            }
          )
          if (node) c.add(node)
        })
      }
      paintCoalesced()
      turnBox.add(wrapper)
      registerFocusableBlock(turnBox, {
        blockId: group.groupId,
        kind: "group",
        wrapper,
        toggle: () => {
          const nextMode = cycleGroupOverride(group.groupId)
          paintCoalesced()
          renderer.requestRender()
          return nextMode
        },
        repaint: paintCoalesced
      })
    }

    const mountStaticReadSearchBurst = (groupId: string, calls: ReadonlyArray<ToolRenderInput>): void => {
      const wrapper = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
      const slot = new RenderSlot<Renderable>(wrapper)
      const paintBurst = (): void => {
        if (wrapper.isDestroyed) return
        const currentCtx = buildToolRenderContext()
        const effectiveMode = resolveGroupEffectiveMode(groupId)
        const effectiveCtx: ToolRenderContext = {
          ...currentCtx,
          expansionMode: effectiveMode,
          verbose: effectiveMode === "expanded"
        }
        const isFocused = sessionStore.getFocusedBlockId() === groupId
        const group = new CollapsedReadSearchGroup({ id: groupId })
        for (const call of calls) group.addCall(call)
        try {
          slot.renderInto((c) => {
            c.add(
              createCollapsedReadSearchGroupRenderable(renderer, group, effectiveCtx, {
                expansionMode: effectiveMode,
                isFocused,
                suppressDecorativeBg: effectiveCtx.suppressDecorativeBg,
                onToggleExpand: () => {
                  cycleGroupOverride(groupId)
                  paintBurst()
                  renderer.requestRender()
                }
              })
            )
          })
        } finally {
          group.dispose()
        }
      }
      paintBurst()
      turnBox.add(wrapper)
      registerFocusableBlock(turnBox, {
        blockId: groupId,
        kind: "group",
        wrapper,
        toggle: () => {
          const nextMode = cycleGroupOverride(groupId)
          paintBurst()
          renderer.requestRender()
          return nextMode
        },
        repaint: paintBurst
      })
    }

    const mountStaticSettledRun = (
      segment: Extract<SettledToolSegment, { readonly kind: "settled-run" }>
    ): void => {
      const wrapper = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
      const slot = new RenderSlot<Renderable>(wrapper)
      const paintSettledRun = (): void => {
        if (wrapper.isDestroyed) return
        const currentCtx = buildToolRenderContext()
        const effectiveMode = resolveGroupEffectiveMode(segment.groupId)
        const effectiveCtx: ToolRenderContext = {
          ...currentCtx,
          expansionMode: effectiveMode,
          verbose: effectiveMode === "expanded"
        }
        const isFocused = sessionStore.getFocusedBlockId() === segment.groupId
        slot.renderInto((c) => {
          c.add(
            createSettledToolRunRenderable(renderer, segment, effectiveCtx, {
              expansionMode: effectiveMode,
              isFocused,
              suppressDecorativeBg: effectiveCtx.suppressDecorativeBg,
              onToggleExpand: () => {
                cycleGroupOverride(segment.groupId)
                paintSettledRun()
                renderer.requestRender()
              }
            })
          )
        })
      }
      paintSettledRun()
      turnBox.add(wrapper)
      registerFocusableBlock(turnBox, {
        blockId: segment.groupId,
        kind: "group",
        wrapper,
        toggle: () => {
          const nextMode = cycleGroupOverride(segment.groupId)
          paintSettledRun()
          renderer.requestRender()
          return nextMode
        },
        repaint: paintSettledRun
      })
    }

    for (const seg of planStaticTurnSegments(turn, { showThinking })) {
      if (seg.kind === "compaction-before" || seg.kind === "compaction-after") {
        turnBox.add(createCompactionDividerNode(seg.marker))
      } else if (seg.kind === "thinking") {
        const block = createPsionicThinkingBlock(renderer, ensureThinkingSyntaxStyle(), theme, {
          content: seg.content, ...(seg.elapsedMs !== undefined ? { elapsedMs: seg.elapsedMs } : {}),
          streaming: false, finalized: true, initialOpen: verboseTranscript
        })
        registerThinkingBlock(turnBox, block)
        turnBox.add(block.box)
      } else if (seg.kind === "tools") {
        if (verboseTranscript) {
          for (const call of seg.calls) {
            mountStaticSingleTool(call)
          }
        } else {
          const coalescedItems = coalesceAdjacentFileEdits(seg.calls, toolCtx.cwd, turn.turnId)
          let pendingSlice: Array<ToolRenderInput> = []
          const flushSlice = (): void => {
            if (pendingSlice.length === 0) return
            const slice = pendingSlice
            pendingSlice = []
            if (deps.getCollapsedReadGroups()) {
              for (const tSeg of partitionSettledToolRuns(slice, { turnId: turn.turnId })) {
                if (tSeg.kind === "read-search-burst") {
                  mountStaticReadSearchBurst(tSeg.groupId, tSeg.calls)
                } else if (tSeg.kind === "settled-run") {
                  mountStaticSettledRun(tSeg)
                } else {
                  mountStaticSingleTool(tSeg.call)
                }
              }
            } else {
              for (const call of slice) {
                mountStaticSingleTool(call)
              }
            }
          }
          for (const item of coalescedItems) {
            if (item.kind === "coalesced-edit") {
              flushSlice()
              mountStaticCoalescedEdit(item.group)
            } else {
              pendingSlice.push(item.call)
            }
          }
          flushSlice()
        }
      } else if (seg.kind === "prose") {
        turnBox.add(createMarkdownBlockNode(seg.content))
      } else if (seg.kind === "notice") {
        turnBox.add(createNoticeNode(seg.content, seg.color ?? theme.text.muted))
      } else if (seg.kind === "metrics" && deps.getShowTokenSpeed()) {
        const fRow = new BoxRenderable(renderer, { width: "100%", height: 1, flexDirection: "row", justifyContent: "flex-end", paddingLeft: 1, paddingRight: 2 })
        fRow.add(new TextRenderable(renderer, { content: formatTurnMetrics(seg.metrics), fg: theme.text.muted, height: 1, selectable: false }))
        turnBox.add(fRow)
      }
    }
    return turnBox
  }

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

  const estimateRecordLines = (record: TurnRecord): number => {
    let lines = 2
    for (const part of record.parts) {
      if (part.kind === "tool") lines += 2
      else if (part.kind === "prose" || part.kind === "thinking" || part.kind === "notice") {
        lines += Math.max(1, part.content.split("\n").length)
      } else if (part.kind === "metrics") lines += 1
    }
    return Math.max(3, lines)
  }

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
    const turnBox = new BoxRenderable(renderer, { id: `psionic-turn-${turnId}`, width: "100%", marginTop: 1, flexDirection: "column" })
    const turnContent = new BoxRenderable(renderer, { id: `psionic-turn-content-${turnId}`, width: "100%", flexDirection: "column", gap: 1 })
    const turnFooter = new BoxRenderable(renderer, { id: `psionic-turn-footer-${turnId}`, width: "100%", height: 1, flexDirection: "row", justifyContent: "flex-end", paddingLeft: 1, paddingRight: 2 })
    const metricsText = new TextRenderable(renderer, { id: `psionic-turn-metrics-${turnId}`, content: "", fg: theme.text.muted, height: 1, selectable: false })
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
      id: turnItemId, kind: "turn", estimatedLines: 4, initialNode: turnBox, pinned: true,
      createNode: () => {
        const stored = sessionStore.getTurn(turnItemId)
        if (stored && stored.parts.length > 0) return buildTurnBoxFromRecord(stored)
        return buildStaticTurnBox({
          turnId: turnItemId,
          reasoning: finalizedReasoningSnapshot, reasoningElapsedMs: finalizedReasoningElapsedMs,
          preToolSteps: preToolSteps.length > 0 ? [...preToolSteps] : undefined,
          tools: liveToolManager.getCompletedInputs(), reply: turnFinalText, metrics: finalizedMetricsSnapshot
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
      const block = createPsionicThinkingBlock(renderer, ensureThinkingSyntaxStyle(), deps.getTheme(), {
        idPrefix: `psionic-thinking-${turnId}-${stepIndex}`, content: "", streaming: true, initialOpen: false
      })
      registerThinkingBlock(turnBox, block)
      thinkingBlock = block
      turnContent.add(block.box)
      return block
    }

    const ensureReplyBlock = (): MarkdownRenderable => {
      if (liveMarkdown) return liveMarkdown
      const currentTheme = deps.getTheme()
      stepIndex += 1
      replyBox = new BoxRenderable(renderer, { id: `psionic-reply-${turnId}-${stepIndex}`, width: "100%", flexDirection: "row", alignItems: "flex-start", paddingLeft: 1, paddingRight: 1 })
      replyBox.add(new TextRenderable(renderer, { content: PSIONIC_GLYPHS.bullet, fg: currentTheme.text.primary, width: 2, flexShrink: 0, height: 1, selectable: false }))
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
      if (didUpdate) { updateLiveMetrics(now); renderer.requestRender() }
    }

    const streamFlushScheduler = new AdaptiveFlushScheduler({
      onFlush: paintStreamBuffers, baseIntervalMs: 32, burstIntervalMs: 80, heavyBurstIntervalMs: 120, blurredIntervalMs: 120
    })
    streamFlushScheduler.setTerminalFocused(terminalFocused)
    activeFlushScheduler = streamFlushScheduler

    const finalizeThinkingHeader = (): void => {
      if (reasoningFinalized) return
      const elapsedMs = reasoningStartedAt ? Date.now() - reasoningStartedAt : currentRoundReasoningElapsedMs
      if (accumulatedReasoning.trim().length > 0) {
        sessionStore.finalizeThinking(turnItemId, elapsedMs, accumulatedReasoning.trim())
      }
      if (!thinkingBlock) return
      reasoningFinalized = true
      const resolvedElapsed = elapsedMs ?? 0
      currentRoundReasoningElapsedMs = resolvedElapsed
      thinkingBlock.finalize(resolvedElapsed, accumulatedReasoning)
    }

    const flushStreamBuffers = (): void => { streamFlushScheduler.flushNow(); paintStreamBuffers() }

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
          ...(roundReasoning.length > 0 && currentRoundReasoningElapsedMs !== undefined ? { reasoningElapsedMs: currentRoundReasoningElapsedMs } : {}),
          ...(roundProse.length > 0 ? { prose: accumulated } : {}),
          toolCountBeforeNext: liveToolManager.getCompletedInputs().length
        })
        liveToolManager.breakBurstGroup()
      }
      if (liveMarkdown) {
        if (accumulated.length > 0) liveMarkdown.content = prepareMarkdownForDisplay(accumulated)
        liveMarkdown.streaming = false
      }
      thinkingBlock = undefined; replyBox = undefined; liveMarkdown = undefined
      activeStepNoticeBox = undefined; activeStepNoticeText = undefined
      accumulated = ""; accumulatedReasoning = ""; currentRoundReasoningElapsedMs = undefined
      reasoningDirty = false; replyDirty = false; reasoningStartedAt = undefined; reasoningFinalized = false
      throughputTracker.pauseForTools(); lastMetricsAt = 0; metricsText.content = ""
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
      turnItemId, turnBox, turnContent, metricsText, liveToolManager, preToolSteps, throughputTracker, streamFlushScheduler,
      recordThinkingDelta: (delta) => { activeStepNoticeBox = undefined; activeStepNoticeText = undefined; sessionStore.appendThinkingDelta(turnItemId, delta) },
      recordProseDelta: (delta) => { activeStepNoticeBox = undefined; activeStepNoticeText = undefined; sessionStore.appendProseDelta(turnItemId, delta) },
      recordToolPart: (call) => { activeStepNoticeBox = undefined; activeStepNoticeText = undefined; sessionStore.upsertToolPart(turnItemId, call) },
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
            const box = new BoxRenderable(renderer, { width: "100%", flexDirection: "column", paddingLeft: 3, paddingRight: 1 })
            const txt = new TextRenderable(renderer, { content: singleLine, fg: resolvedColor, width: "100%", wrapMode: "word" })
            box.add(txt)
            activeStepNoticeBox = box
            activeStepNoticeText = txt
            turnContent.add(box)
          }
        }
      },
      getTurnParts: () => sessionStore.getTurn(turnItemId)?.parts ?? [],
      ensureThinkingBlock, ensureReplyBlock,
      getThinkingBlock: () => thinkingBlock, getReplyBox: () => replyBox, getLiveMarkdown: () => liveMarkdown,
      setLiveState: (patch) => {
        if (patch.accumulated !== undefined) accumulated = patch.accumulated
        if (patch.accumulatedReasoning !== undefined) accumulatedReasoning = patch.accumulatedReasoning
        if (patch.reasoningDirty !== undefined) reasoningDirty = patch.reasoningDirty
        if (patch.replyDirty !== undefined) replyDirty = patch.replyDirty
        if (patch.reasoningStartedAt !== undefined) reasoningStartedAt = patch.reasoningStartedAt
        if (patch.reasoningFinalized !== undefined) reasoningFinalized = patch.reasoningFinalized
        if (patch.finalizedReasoningSnapshot !== undefined) finalizedReasoningSnapshot = patch.finalizedReasoningSnapshot
        if (patch.finalizedReasoningElapsedMs !== undefined) finalizedReasoningElapsedMs = patch.finalizedReasoningElapsedMs
        if (patch.finalizedMetricsSnapshot !== undefined) finalizedMetricsSnapshot = patch.finalizedMetricsSnapshot
        if (patch.turnFinalText !== undefined) turnFinalText = patch.turnFinalText
      },
      getLiveState: () => ({
        accumulated, accumulatedReasoning, reasoningStartedAt, reasoningFinalized,
        currentRoundReasoningElapsedMs, finalizedReasoningSnapshot, finalizedReasoningElapsedMs, turnFinalText
      }),
      updateLiveMetrics,
      scheduleStreamFlush: (deltaChars, immediate = false) => streamFlushScheduler.notifyChunk(deltaChars, immediate),
      clearStreamFlushTimer: () => streamFlushScheduler.cancel(),
      flushStreamBuffers, finalizeThinkingHeader, resetRoundBlocksForNextStep, discardCurrentRoundBlocks,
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
            : Math.max(3, (snapshot.preToolSteps?.length ?? 0) * 3 + snapshot.tools.length * 2 + snapshot.reply.split("\n").length)
        })
        deps.emitToScrollbackIfSplitFooter(() =>
          completed ? buildTurnBoxFromRecord(completed) : buildStaticTurnBox({ ...snapshot, turnId: turnItemId })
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
    sessionStore, transcriptWindow, blinkController, nextTranscriptItemId,
    getSyntaxStyle: ensureSyntaxStyle, getThinkingSyntaxStyle: ensureThinkingSyntaxStyle,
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
    setTerminalFocused: (focused) => { terminalFocused = focused; activeFlushScheduler?.setTerminalFocused(focused) },
    buildToolRenderContext, syncScrollOverlays,
    refreshThinkingHeaders: (width?: number) => {
      pruneDestroyedThinkingBlocks()
      const maxWidth =
        width !== undefined && Number.isFinite(width) && width > 0
          ? Math.max(20, Math.floor(width) - 4)
          : undefined
      for (const block of thinkingBlocks) block.refreshHeader(maxWidth)
    },
    jumpTranscriptToBottom, checkTranscriptScrollVirtualization,
    appendWelcomeHeader, createNoticeNode, appendNotice, createMarkdownBlockNode, appendMarkdownBlock,
    appendUserMessage, appendDiffBlock, createTBenchProgressCallbacks, buildStaticTurnBox,
    replayRestoredSession, rebuildTranscriptFromSession, clearForNewSession, beginLiveTurn,
    setActiveTurnLiveTools: (mgr) => { activeTurnLiveTools = mgr },
    getFocusedBlockId, focusNextToolBlock, focusPrevToolBlock, toggleFocusedToolBlock, clearFocusedToolBlock,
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
