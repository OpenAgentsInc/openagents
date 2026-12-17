/**
 * Adapted from anomalyco/opencode (packages/merman, MIT License).
 * Copyright (c) Anomaly
 * SPDX-License-Identifier: MIT
 */
import type { BorderStyle } from "@opentui/core"
import type { StateDiagramArrowHeadStyle } from "./types.ts"

export const DEFAULT_STATE_DIAGRAM_MIN_STATE_GAP = 5
export const DEFAULT_STATE_BORDER_STYLE = "rounded" satisfies BorderStyle
export const DEFAULT_STATE_ARROW_HEAD_STYLE = "filled" satisfies StateDiagramArrowHeadStyle

export function normalizeStateMinStateGap(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_STATE_DIAGRAM_MIN_STATE_GAP
  return Math.max(1, Math.trunc(value))
}
