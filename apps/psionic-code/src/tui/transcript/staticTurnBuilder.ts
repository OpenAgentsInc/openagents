/**
 * Static turn box builder, compaction divider, and turn line estimator for virtualized transcripts.
 */
import {
  BoxRenderable,
  TextRenderable,
  type CliRenderer,
  type Renderable,
  type SyntaxStyle
} from "@opentui/core"
import type { CompactionBoundaryMarker } from "../../chat/transcript.ts"
import { formatTurnMetrics } from "../layout.ts"
import { RenderSlot } from "../state/renderSlot.ts"
import type { TuiSessionStore, TurnRecord } from "../state/sessionStore.ts"
import type { PsionicThemeTokens } from "../theme.ts"
import { createPsionicThinkingBlock, type ThinkingBlockHandle } from "../thinkingBlock.ts"
import {
  CollapsedReadSearchGroup,
  coalesceAdjacentFileEdits,
  createCollapsedReadSearchGroupRenderable,
  createSettledToolRunRenderable,
  createToolCallRenderable,
  partitionSettledToolRuns,
  renderCoalescedEditGroup,
  renderToolCall,
  type CoalescedEditGroup,
  type SettledToolSegment,
  type ToolExpansionMode,
  type ToolRenderContext,
  type ToolRenderInput
} from "../toolRenderers.ts"
import {
  planStaticTurnSegments,
  type FocusableTranscriptBlockDescriptor,
  type StaticTurnSnapshot
} from "./toolStreamAndSegments.ts"

export interface StaticTurnBuilderDeps {
  readonly renderer: CliRenderer
  readonly sessionStore: TuiSessionStore
  readonly getTheme: () => PsionicThemeTokens
  readonly getThinkingSyntaxStyle: () => SyntaxStyle
  readonly isVerbose: () => boolean
  readonly getShowThinking: () => boolean
  readonly getCollapsedReadGroups: () => boolean
  readonly getShowTokenSpeed: () => boolean
  readonly buildToolRenderContext: () => ToolRenderContext
  readonly resolveToolEffectiveMode: (toolId: string) => ToolExpansionMode
  readonly resolveGroupEffectiveMode: (groupId: string) => ToolExpansionMode
  readonly cycleToolOverride: (toolId: string) => ToolExpansionMode
  readonly cycleGroupOverride: (groupId: string) => ToolExpansionMode
  readonly registerFocusableBlock: (
    ownerNode: Renderable,
    descriptor: FocusableTranscriptBlockDescriptor
  ) => void
  readonly registerThinkingBlock: (ownerNode: Renderable, block: ThinkingBlockHandle) => void
  readonly createMarkdownBlockNode: (markdown: string) => BoxRenderable
  readonly createNoticeNode: (text: string, color: string) => BoxRenderable
}

export function createCompactionDividerNode(
  renderer: CliRenderer,
  theme: PsionicThemeTokens,
  marker: CompactionBoundaryMarker
): BoxRenderable {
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

export function estimateRecordLines(record: TurnRecord): number {
  let lines = 2
  for (const part of record.parts) {
    if (part.kind === "tool") lines += 2
    else if (part.kind === "prose" || part.kind === "thinking" || part.kind === "notice") {
      lines += Math.max(1, part.content.split("\n").length)
    } else if (part.kind === "metrics") lines += 1
  }
  return Math.max(3, lines)
}

export function buildStaticTurnBoxImpl(
  turn: StaticTurnSnapshot,
  deps: StaticTurnBuilderDeps
): BoxRenderable {
  const { renderer, sessionStore } = deps
  const theme = deps.getTheme()
  const verboseTranscript = deps.isVerbose()
  const showThinking = deps.getShowThinking()
  const turnBox = new BoxRenderable(renderer, {
    width: "100%",
    marginTop: 1,
    flexDirection: "column",
    gap: 1
  })
  const toolCtx = deps.buildToolRenderContext()

  const mountStaticSingleTool = (call: ToolRenderInput): void => {
    const wrapper = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
    const slot = new RenderSlot<Renderable>(wrapper)
    let hasVisibleNode = false
    const paintStaticTool = (): void => {
      if (wrapper.isDestroyed) return
      const currentCtx = deps.buildToolRenderContext()
      const effectiveMode = deps.resolveToolEffectiveMode(call.id)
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
              deps.cycleToolOverride(call.id)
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
      deps.registerFocusableBlock(turnBox, {
        blockId: call.id,
        kind: "tool",
        wrapper,
        toggle: () => {
          const nextMode = deps.cycleToolOverride(call.id)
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
      const currentCtx = deps.buildToolRenderContext()
      const effectiveMode = deps.resolveGroupEffectiveMode(group.groupId)
      const effectiveCtx: ToolRenderContext = {
        ...currentCtx,
        expansionMode: effectiveMode,
        verbose: effectiveMode === "expanded"
      }
      const isFocused = sessionStore.getFocusedBlockId() === group.groupId
      slot.renderInto((c) => {
        const plan = renderCoalescedEditGroup(group, effectiveCtx)
        const node = createToolCallRenderable(renderer, plan, effectiveCtx.theme, {
          isExpanded: effectiveMode === "expanded",
          expansionMode: effectiveMode,
          isFocused,
          suppressDecorativeBg: effectiveCtx.suppressDecorativeBg,
          onToggleExpand: () => {
            deps.cycleGroupOverride(group.groupId)
            paintCoalesced()
            renderer.requestRender()
          }
        })
        if (node) c.add(node)
      })
    }
    paintCoalesced()
    turnBox.add(wrapper)
    deps.registerFocusableBlock(turnBox, {
      blockId: group.groupId,
      kind: "group",
      wrapper,
      toggle: () => {
        const nextMode = deps.cycleGroupOverride(group.groupId)
        paintCoalesced()
        renderer.requestRender()
        return nextMode
      },
      repaint: paintCoalesced
    })
  }

  const mountStaticReadSearchBurst = (
    groupId: string,
    calls: ReadonlyArray<ToolRenderInput>
  ): void => {
    const wrapper = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
    const slot = new RenderSlot<Renderable>(wrapper)
    const paintBurst = (): void => {
      if (wrapper.isDestroyed) return
      const currentCtx = deps.buildToolRenderContext()
      const effectiveMode = deps.resolveGroupEffectiveMode(groupId)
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
                deps.cycleGroupOverride(groupId)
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
    deps.registerFocusableBlock(turnBox, {
      blockId: groupId,
      kind: "group",
      wrapper,
      toggle: () => {
        const nextMode = deps.cycleGroupOverride(groupId)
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
      const currentCtx = deps.buildToolRenderContext()
      const effectiveMode = deps.resolveGroupEffectiveMode(segment.groupId)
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
              deps.cycleGroupOverride(segment.groupId)
              paintSettledRun()
              renderer.requestRender()
            }
          })
        )
      })
    }
    paintSettledRun()
    turnBox.add(wrapper)
    deps.registerFocusableBlock(turnBox, {
      blockId: segment.groupId,
      kind: "group",
      wrapper,
      toggle: () => {
        const nextMode = deps.cycleGroupOverride(segment.groupId)
        paintSettledRun()
        renderer.requestRender()
        return nextMode
      },
      repaint: paintSettledRun
    })
  }

  for (const seg of planStaticTurnSegments(turn, { showThinking })) {
    if (seg.kind === "compaction-before" || seg.kind === "compaction-after") {
      turnBox.add(createCompactionDividerNode(renderer, theme, seg.marker))
    } else if (seg.kind === "thinking") {
      const block = createPsionicThinkingBlock(renderer, deps.getThinkingSyntaxStyle(), theme, {
        content: seg.content,
        ...(seg.elapsedMs !== undefined ? { elapsedMs: seg.elapsedMs } : {}),
        streaming: false,
        finalized: true,
        initialOpen: verboseTranscript
      })
      deps.registerThinkingBlock(turnBox, block)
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
      turnBox.add(deps.createMarkdownBlockNode(seg.content))
    } else if (seg.kind === "notice") {
      turnBox.add(deps.createNoticeNode(seg.content, seg.color ?? theme.text.muted))
    } else if (seg.kind === "metrics" && deps.getShowTokenSpeed()) {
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
