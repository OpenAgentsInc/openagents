/**
 * Adapted from anomalyco/opencode (packages/merman, MIT License).
 * Copyright (c) Anomaly
 * SPDX-License-Identifier: MIT
 */
import { drawGanttDiagramGrid } from "./drawing.ts"
import { parseMermaidGanttDiagram } from "./parser.ts"
import { renderGanttGridText } from "./render-grid.ts"
import type { GanttDiagramRenderOptions } from "./types.ts"

export function renderGanttDiagram(content: string, options: GanttDiagramRenderOptions = {}): string {
  return renderGanttGridText(drawGanttDiagramGrid(parseMermaidGanttDiagram(content), options))
}
