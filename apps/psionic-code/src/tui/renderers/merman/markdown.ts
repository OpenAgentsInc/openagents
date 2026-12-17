/**
 * Adapted from anomalyco/opencode (packages/merman, MIT License).
 * Copyright (c) Anomaly
 * SPDX-License-Identifier: MIT
 */
import {
  TextRenderable,
  RenderableEvents,
  createMarkdownCodeBlockRenderer,
  parseColor,
  type ColorInput,
  type MarkdownOptions,
  type MarkdownCodeBlockRenderer,
  type MouseEvent,
  type RenderContext,
  type RGBA,
  type StyledText,
} from "@opentui/core"
import { DiagramLayoutError, MermaidSyntaxError } from "./diagnostics.ts"
import type { DiagramPalette } from "./palette.ts"
import { detectMermaidDiagram } from "./detect.ts"
import { drawFlowchartDiagramGrid } from "./flowchart/drawing.ts"
import { parseMermaidFlowchartDiagram } from "./flowchart/parser.ts"
import { renderGridStyledText, resolveFlowchartStyleColors } from "./flowchart/style.ts"
import { drawGanttDiagramGrid } from "./gantt/drawing.ts"
import { parseMermaidGanttDiagram } from "./gantt/parser.ts"
import { renderGanttGridStyledText } from "./gantt/render-grid.ts"
import { resolveGanttStyleColors } from "./gantt/style.ts"
import type { GanttDiagramRenderOptions } from "./gantt/types.ts"
import { drawGitGraphDiagramGrid } from "./gitgraph/drawing.ts"
import { parseMermaidGitGraphDiagram } from "./gitgraph/parser.ts"
import { renderGitGraphGridStyledText } from "./gitgraph/render-grid.ts"
import { resolveGitGraphStyleColors } from "./gitgraph/style.ts"
import { drawSequenceDiagramGrid } from "./sequence/drawing.ts"
import { parseMermaidSequenceDiagram } from "./sequence/parser.ts"
import { renderSequenceGridStyledText } from "./sequence/render-grid.ts"
import { resolveSequenceStyleColors } from "./sequence/style.ts"
import { drawStateDiagramGrid } from "./state/drawing.ts"
import { parseMermaidStateDiagram } from "./state/parser.ts"
import { renderStateGridStyledText } from "./state/render-grid.ts"
import { resolveStateStyleColors } from "./state/style.ts"
import { drawTimelineDiagramGrid } from "./timeline/drawing.ts"
import { parseMermaidTimelineDiagram } from "./timeline/parser.ts"
import { renderTimelineGridStyledText } from "./timeline/render-grid.ts"
import { resolveTimelineStyleColors } from "./timeline/style.ts"

type DiagramKind = NonNullable<ReturnType<typeof detectMermaidDiagram>>

interface PreparedDiagram {
  readonly kind: DiagramKind
  readonly source: string
  readonly text: StyledText
  readonly width: number
  readonly height: number
  readonly layoutMaxWidth: number
}

export interface MermaidMarkdownRendererOptions {
  /** Use terminal-optimized diagram spacing. Defaults to true. */
  compact?: boolean | undefined
  /** Fold responsive horizontal diagrams that exceed this width. Defaults to 120 columns. */
  layoutMaxWidth?: number | undefined
  /** Gantt-specific terminal rendering options. */
  gantt?: Omit<GanttDiagramRenderOptions, "layoutMaxWidth"> | undefined
  colors?: Partial<Record<keyof DiagramPalette, ColorInput>> | undefined
}

function color(value: ColorInput | undefined): RGBA | undefined {
  return value === undefined ? undefined : parseColor(value)
}

class StaticDiagramRenderable extends TextRenderable {
  prepared: PreparedDiagram
  viewportWidth: number | undefined
  private readonly options: MermaidMarkdownRendererOptions
  private readonly configuredMaxWidth: number

  constructor(
    ctx: RenderContext,
    prepared: PreparedDiagram,
    options: MermaidMarkdownRendererOptions,
    configuredMaxWidth: number
  ) {
    super(ctx, {
      content: prepared.text,
      width: "100%",
      height: prepared.height,
      wrapMode: "none",
      selectable: false,
      marginTop: 1
    })
    this.options = options
    this.configuredMaxWidth = configuredMaxWidth
    let dragX: number | undefined
    this.onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return
      ctx.clearSelection()
      dragX = event.x
      event.preventDefault()
      event.stopPropagation()
    }
    this.onMouseDrag = (event: MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      if (dragX === undefined) return
      const dx = event.x - dragX
      dragX = event.x
      if (dx) this.scrollX -= dx
    }
    this.onMouseDragEnd = (event: MouseEvent) => {
      dragX = undefined
      event.preventDefault()
      event.stopPropagation()
    }
    this.onMouseUp = (event: MouseEvent) => {
      if (event.button !== 0) return
      dragX = undefined
      event.preventDefault()
      event.stopPropagation()
    }
    this.onMouseScroll = (event: MouseEvent) => {
      const scroll = event.scroll
      if (!scroll || (scroll.direction !== "left" && scroll.direction !== "right")) return
      event.preventDefault()
      event.stopPropagation()
    }
    this.prepared = prepared
  }

  // The renderer width is only a first guess: Markdown usually sits beside a sidebar or inside padding, so the
  // diagram is laid out again once its own width is known.
  protected override onResize(width: number, height: number): void {
    super.onResize(width, height)
    if (width <= 0) return
    this.viewportWidth = width
    const layoutMaxWidth = Math.min(this.configuredMaxWidth, Math.trunc(width))
    const current = this.prepared
    if (layoutMaxWidth === current.layoutMaxWidth) return
    if (layoutMaxWidth < current.layoutMaxWidth && current.width <= layoutMaxWidth) return
    const next = relayoutDiagram(current, this.options, layoutMaxWidth)
    if (!next) return
    this.prepared = next
    this.content = next.text
    this.height = next.height
  }
}

function relayoutDiagram(
  current: PreparedDiagram,
  options: MermaidMarkdownRendererOptions,
  layoutMaxWidth: number,
): PreparedDiagram | undefined {
  try {
    return prepareDiagram(current.kind, current.source, options, layoutMaxWidth)
  } catch (error) {
    if (error instanceof DiagramLayoutError) return undefined
    throw error
  }
}

function prepareDiagram(
  kind: DiagramKind,
  source: string,
  options: MermaidMarkdownRendererOptions,
  layoutMaxWidth: number,
): PreparedDiagram {
  const colors = options.colors ?? {}
  const compact = options.compact ?? true
  switch (kind) {
    case "flowchart": {
      const grid = drawFlowchartDiagramGrid(parseMermaidFlowchartDiagram(source), {
        compact,
        layoutMaxWidth,
      })
      const size = grid.getTextSize({ trimTop: true, trimBottom: true })
      return {
        kind,
        source,
        text: renderGridStyledText(
          grid,
          resolveFlowchartStyleColors({
            node: color(colors.boxText ?? colors.primary),
            nodeBorder: color(colors.boxBorder ?? colors.muted),
            database: color(colors.boxText ?? colors.primary),
            databaseBorder: color(colors.boxBorder ?? colors.muted),
            edge: color(colors.line ?? colors.secondary),
            label: color(colors.text),
            group: color(colors.group ?? colors.muted),
            groupLabel: color(colors.groupText ?? colors.group ?? colors.muted),
          }),
          { ...(colors.labelBackground !== undefined ? { label: color(colors.labelBackground)! } : {}) },
        ),
        width: size.width,
        height: size.height,
        layoutMaxWidth,
      }
    }
    case "gitGraph": {
      const grid = drawGitGraphDiagramGrid(parseMermaidGitGraphDiagram(source))
      const size = grid.getTextSize({ trimBottom: true })
      return {
        kind,
        source,
        text: renderGitGraphGridStyledText(
          grid,
          resolveGitGraphStyleColors({
            primary: color(colors.primary),
            secondary: color(colors.secondary),
            muted: color(colors.muted),
            warning: color(colors.warning),
            text: color(colors.text),
          }),
        ),
        width: size.width,
        height: size.height,
        layoutMaxWidth,
      }
    }
    case "gantt": {
      const grid = drawGanttDiagramGrid(parseMermaidGanttDiagram(source), { ...options.gantt, layoutMaxWidth })
      const size = grid.getTextSize({ trimBottom: true })
      return {
        kind,
        source,
        text: renderGanttGridStyledText(
          grid,
          resolveGanttStyleColors({
            title: color(colors.text),
            axis: color(colors.muted),
            background: color(colors.background),
            section: color(colors.secondary),
            task: color(colors.primary),
            active: color(colors.primary),
            critical: color(colors.warning),
            done: color(colors.muted),
          }),
        ),
        width: size.width,
        height: size.height,
        layoutMaxWidth,
      }
    }
    case "sequence": {
      const grid = drawSequenceDiagramGrid(parseMermaidSequenceDiagram(source), { compact })
      const size = grid.getTextSize()
      return {
        kind,
        source,
        text: renderSequenceGridStyledText(
          grid,
          resolveSequenceStyleColors({
            participant: color(colors.primary),
            lifeline: color(colors.muted),
            group: color(colors.secondary),
            request: color(colors.request ?? colors.primary),
            response: color(colors.response ?? colors.primary),
            fragment: color(colors.secondary),
            fragmentLabelBg: color(colors.background),
            note: color(colors.note ?? colors.warning),
            noteBg: color(colors.noteBackground ?? colors.background),
          }),
        ),
        width: size.width,
        height: size.height,
        layoutMaxWidth,
      }
    }
    case "state": {
      const grid = drawStateDiagramGrid(parseMermaidStateDiagram(source), { layoutMaxWidth })
      const size = grid.getTextSize({ trimTop: true, trimBottom: true })
      return {
        kind,
        source,
        text: renderStateGridStyledText(
          grid,
          resolveStateStyleColors({
            state: color(colors.boxText ?? colors.primary),
            stateBorder: color(colors.boxBorder ?? colors.primary),
            composite: color(colors.group ?? colors.muted),
            compositeLabel: color(colors.groupText ?? colors.group ?? colors.muted),
            transition: color(colors.line ?? colors.secondary),
            label: color(colors.text),
            noteBorder: color(colors.noteBorder ?? colors.warning),
            noteText: color(colors.noteText ?? colors.warning),
            noteConnector: color(colors.noteConnector ?? colors.muted),
            start: color(colors.marker ?? colors.muted),
            end: color(colors.marker ?? colors.muted),
            choice: color(colors.marker ?? colors.secondary),
          }),
          { ...(colors.labelBackground !== undefined ? { label: color(colors.labelBackground)! } : {}) },
        ),
        width: size.width,
        height: size.height,
        layoutMaxWidth,
      }
    }
    case "timeline": {
      const grid = drawTimelineDiagramGrid(parseMermaidTimelineDiagram(source))
      const size = grid.getTextSize({ trimBottom: true })
      return {
        kind,
        source,
        text: renderTimelineGridStyledText(
          grid,
          resolveTimelineStyleColors({
            title: color(colors.text),
            section: color(colors.secondary),
            period: color(colors.warning),
            spine: color(colors.muted),
            event: color(colors.primary),
          }),
        ),
        width: size.width,
        height: size.height,
        layoutMaxWidth,
      }
    }
  }
}

/** Create an OpenTUI Markdown node renderer for fenced Mermaid diagrams. */
export function createMermaidMarkdownRenderer(
  ctx: RenderContext,
  input: MermaidMarkdownRendererOptions | (() => MermaidMarkdownRendererOptions) = {},
): NonNullable<MarkdownOptions["renderBlock"]> {
  return createMarkdownCodeBlockRenderer({ mermaid: createMermaidCodeBlockRenderer(ctx, input) })!
}

export function createMermaidCodeBlockRenderer(
  ctx: RenderContext,
  input: MermaidMarkdownRendererOptions | (() => MermaidMarkdownRendererOptions) = {},
): MarkdownCodeBlockRenderer {
  const lastGood = new Map<string, StaticDiagramRenderable>()
  return (token, context) => {
    const kind = detectMermaidDiagram(token.text)
    if (!kind) return undefined
    // OpenTUI's default block ID is the stable identity available for this fence across streaming updates.
    const key = context.defaultRender()?.id
    const options = typeof input === "function" ? input() : input
    const configuredMaxWidth =
      options.layoutMaxWidth === undefined ? 120 : Math.max(1, Math.trunc(options.layoutMaxWidth))
    const previous = key ? lastGood.get(key) : undefined
    // Streaming replaces the block on every update; reuse the width the previous block measured.
    const rawViewportWidth =
      previous?.viewportWidth ??
      (typeof ctx.width === "number" && Number.isFinite(ctx.width) && ctx.width > 0 ? ctx.width : configuredMaxWidth)
    const layoutMaxWidth = Math.min(configuredMaxWidth, Math.max(1, Math.trunc(rawViewportWidth)))
    const create = (prepared: PreparedDiagram) => {
      const diagram = new StaticDiagramRenderable(ctx, prepared, options, configuredMaxWidth)
      if (key) claimLastGood(key, diagram, lastGood)
      return diagram
    }

    try {
      return create(prepareDiagram(kind, token.text, options, layoutMaxWidth))
    } catch (error) {
      if (error instanceof MermaidSyntaxError) {
        if (previous?.prepared.kind === kind) return create(previous.prepared)

        const lines = token.text.split("\n")
        if (error.lineNumber <= 2 || lines.slice(error.lineNumber).some((line) => line.trim())) return undefined

        try {
          const prepared = prepareDiagram(
            kind,
            lines.slice(0, error.lineNumber - 1).join("\n"),
            options,
            layoutMaxWidth,
          )
          if (!prepared.height) return undefined
          return create(prepared)
        } catch (error) {
          if (error instanceof MermaidSyntaxError || error instanceof DiagramLayoutError) return undefined
          throw error
        }
      }
      if (error instanceof DiagramLayoutError) return undefined
      throw error
    }
  }
}

function claimLastGood(key: string, owner: StaticDiagramRenderable, cache: Map<string, StaticDiagramRenderable>): void {
  cache.set(key, owner)
  owner.once(RenderableEvents.DESTROYED, () => {
    // Reconciliation destroys the old block before synchronously creating its replacement.
    queueMicrotask(() => {
      if (cache.get(key) === owner) cache.delete(key)
    })
  })
}
