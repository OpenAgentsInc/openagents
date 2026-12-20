/**
 * Adapted from anomalyco/opencode (packages/latex, MIT License).
 * Copyright (c) Anomaly
 * SPDX-License-Identifier: MIT
 */
import {
  CodeRenderable,
  RenderableEvents,
  ScrollBoxRenderable,
  StyledText,
  TextRenderable,
  createTextAttributes,
  parseColor,
  type ColorInput,
  type MarkdownCodeBlockRenderer,
  type RenderContext,
  type TextChunk
} from "@opentui/core"
import { measureCellWidth } from "./cellWidth.ts"
import { renderLatex } from "./render.ts"
import { LatexParseError, type MathLayout } from "./types.ts"

export interface LatexOptions {
  readonly text: ColorInput
  readonly subdued: ColorInput
}

interface LatexFrame {
  readonly source: string
  readonly layout: MathLayout
}

export function createLatexCodeBlockRenderer(
  context: RenderContext,
  options: () => LatexOptions
): MarkdownCodeBlockRenderer {
  const lastGood = new Map<string, LatexFrame>()
  return (block, render) => {
    const fallback = render.defaultRender()
    const key = fallback?.id
    const previous = key ? lastGood.get(key) : undefined
    const retained = previous && block.text.startsWith(previous.source) ? previous : undefined
    // A fence still streaming in keeps the last formula that parsed.
    const streaming = fallback instanceof CodeRenderable && fallback.streaming && !block.closed
    const layout = layoutLatex(block.text)
    const frame: LatexFrame | undefined = layout
      ? { source: block.text, layout }
      : streaming && retained
        ? { ...retained }
        : undefined
    // Return undefined when unrendered so callers (both bare MarkdownRenderable and
    // createPsionicMarkdownRenderable's rounded code card) show their native code fallback.
    if (!frame) return undefined
    const palette = options()
    const text = parseColor(palette.text)
    const subdued = parseColor(palette.subdued)
    const chunks: Array<TextChunk> = frame.layout.cells.flatMap((row, index) => [
      ...Array.from(row).flatMap((cell, column): Array<TextChunk> => {
        // Wide glyphs already occupy the following cell; do not emit another space for it.
        if (column > 0 && measureCellWidth(row[column - 1]?.char ?? "") > 1) return []
        const glyph = cell?.char ?? " "
        return [
          {
            __isChunk: true as const,
            text: glyph,
            fg: /^[()[\]{}|\u221a\u239b-\u23ad\u2500-\u257f]$/u.test(glyph) ? subdued : text,
            attributes: createTextAttributes({
              bold: Boolean(cell?.style?.bold) || /^[=<>\u2260\u2261\u2264\u2265\u2248]$/u.test(glyph),
              ...(cell?.style?.italic !== undefined ? { italic: cell.style.italic } : {}),
              ...(cell?.style?.dim !== undefined ? { dim: cell.style.dim } : {})
            })
          }
        ]
      }),
      ...(index < frame.layout.height - 1 ? [{ __isChunk: true as const, text: "\n", fg: text }] : [])
    ])
    const formula = new TextRenderable(context, {
      content: new StyledText(chunks),
      width: "100%",
      minWidth: frame.layout.width,
      height: frame.layout.height,
      wrapMode: "none",
      selectable: false,
      flexShrink: 0
    })
    const viewport = new ScrollBoxRenderable(context, {
      width: "100%",
      height: frame.layout.height,
      flexShrink: 0,
      marginTop: 1,
      focusable: false,
      scrollX: true,
      scrollY: false,
      onMouseScroll(event) {
        if (event.modifiers.shift || event.scroll?.direction === "left" || event.scroll?.direction === "right") {
          event.stopPropagation()
        }
      }
    })
    // The setters opt out of automatic scrollbar visibility; constructor options do not.
    viewport.horizontalScrollBar.visible = false
    viewport.verticalScrollBar.visible = false
    ;(viewport.horizontalScrollBar as unknown as { focusable: boolean }).focusable = false
    ;(viewport.verticalScrollBar as unknown as { focusable: boolean }).focusable = false
    viewport.add(formula)
    if (key) {
      lastGood.set(key, frame)
      viewport.once(RenderableEvents.DESTROYED, () => {
        // Markdown destroys the old block before constructing its replacement in the same stack.
        queueMicrotask(() => {
          if (lastGood.get(key) === frame) lastGood.delete(key)
        })
      })
    }
    return viewport
  }
}

function layoutLatex(source: string): MathLayout | undefined {
  try {
    return renderLatex(source, { strict: true, displayMode: true })
  } catch (error) {
    // Preserve the exact source for incomplete math, unsupported commands, and oversized input.
    if (error instanceof LatexParseError || error instanceof RangeError) return undefined
    throw error
  }
}
