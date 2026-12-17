/**
 * Adapted from anomalyco/opencode (packages/merman, MIT License).
 * Copyright (c) Anomaly
 * SPDX-License-Identifier: MIT
 */
import type { StyledText } from "@opentui/core"
import type { DiagramCanvas } from "../core/canvas.ts"
import { renderDiagramGridStyledText } from "../core/render-grid.ts"
import { sequenceStyleBackgroundColor, sequenceStyleColor } from "./style.ts"
import type { SequenceCellStyle } from "./types.ts"

export type SequenceGrid = DiagramCanvas<SequenceCellStyle>

export function renderSequenceGridText(grid: SequenceGrid): string {
  return grid.toString()
}

export function renderSequenceGridStyledText(
  grid: SequenceGrid,
  colors: Parameters<typeof sequenceStyleColor>[1],
): StyledText {
  return renderDiagramGridStyledText(
    grid,
    (run) => sequenceStyleColor(run.style, colors),
    (run) => sequenceStyleBackgroundColor(run.style, colors),
  )
}
