/**
 * Live per-turn tool stream manager, chronological `TurnPart[]` segment planner,
 * and transcript controller interfaces.
 */
import {
  BoxRenderable,
  TextRenderable,
  type CliRenderer,
  type MarkdownRenderable,
  type Renderable,
  type ScrollBoxRenderable,
  type SyntaxStyle
} from "@opentui/core"
import type { TBenchProgressCallbacks } from "@openagentsinc/agent/tbench/tbenchTypes.ts"
import type { ChatMessage, ChatTurnMetrics } from "../../chat/provider.ts"
import {
  extractPersistedToolDiffMetadata,
  type CompactionBoundaryMarker,
  type LoadedSession,
  type PersistedToolDiffMetadata,
  type RestoredSessionTurn,
  type RestoredToolCall
} from "../../chat/transcript.ts"
import { makeToolCallId } from "../../contracts/ids.ts"
import type { TuiSessionController } from "../../contracts/sessionView.ts"
import {
  buildStructuredInlineDiffFromToolArgs,
  type ClassifiedDiffLine
} from "../diff.ts"
import type { LiveThroughputTracker } from "../layout.ts"
import { RenderSlot } from "../state/renderSlot.ts"
import {
  projectTurnPartsToSegments,
  restoredToolToRenderInput,
  snapshotToTurnParts,
  type LegacyStaticTurnPreToolStep,
  type PlannedTurnSegment,
  type TuiSessionStore,
  type TurnPart
} from "../state/sessionStore.ts"
import type { PsionicThemeTokens } from "../theme.ts"
import type { ThinkingBlockHandle } from "../thinkingBlock.ts"
import type { ToastInput } from "../toastQueue.ts"
import {
  BashTailBuffer,
  BlinkingIndicatorController,
  CollapsedReadSearchGroup,
  createCollapsedReadSearchGroupRenderable,
  createToolCallRenderable,
  defaultToolRendererRegistry,
  isReadSearchBurstTool,
  makeDeterministicGroupId,
  nextToolExpansionMode,
  renderToolCall,
  resolveToolDotColor,
  type ToolExpansionMode,
  type ToolIndicatorHandle,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRendererRegistry
} from "../toolRenderers.ts"
import type {
  AdaptiveFlushScheduler,
  VirtualizedTranscriptWindow
} from "../transcriptWindow.ts"

export interface ToolTreeRow {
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
  readonly attachPromptDetail?: (text: string) => void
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

export interface UserMessageDetailState {
  readonly details: Array<string>
  expanded: boolean
  sync?: (() => void) | undefined
}

export function attachExpandableUserMessageDetails(
  renderer: CliRenderer,
  promptRow: BoxRenderable,
  state: UserMessageDetailState,
  getTheme: () => PsionicThemeTokens
): BoxRenderable {
  const wrapper = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
  wrapper.add(promptRow)
  const detailBox = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    paddingLeft: 3,
    paddingRight: 1,
    visible: false
  })
  wrapper.add(detailBox)
  const sync = (): void => {
    if (wrapper.isDestroyed || detailBox.isDestroyed) return
    for (const child of [...detailBox.getChildren()]) {
      detailBox.remove(child)
      if (!child.isDestroyed) child.destroyRecursively()
    }
    const shouldShow = state.expanded && state.details.length > 0
    detailBox.visible = shouldShow
    if (shouldShow) {
      const theme = getTheme()
      for (const line of state.details) {
        detailBox.add(
          new TextRenderable(renderer, {
            content: `↳ ${line}`,
            fg: theme.text.muted,
            width: "100%",
            wrapMode: "word"
          })
        )
      }
    }
    renderer.requestRender()
  }
  state.sync = sync
  let downPos: { readonly x: number; readonly y: number } | undefined
  promptRow.onMouseDown = (mouseEvent) => {
    if (typeof mouseEvent.button === "number" && mouseEvent.button !== 0) return
    downPos = { x: mouseEvent.x, y: mouseEvent.y }
  }
  promptRow.onMouseUp = (mouseEvent) => {
    const start = downPos
    downPos = undefined
    if (typeof mouseEvent.button === "number" && mouseEvent.button !== 0) return
    if (start && (start.x !== mouseEvent.x || start.y !== mouseEvent.y)) return
    if (renderer.getLinkAt(mouseEvent.x, mouseEvent.y)) return
    if (state.details.length === 0) return
    state.expanded = !state.expanded
    sync()
  }
  if (state.expanded && state.details.length > 0) sync()
  return wrapper
}
