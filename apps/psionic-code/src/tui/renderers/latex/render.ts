/**
 * Adapted from anomalyco/opencode (packages/latex, MIT License).
 * Copyright (c) Anomaly
 * SPDX-License-Identifier: MIT
 */
import { layoutMath } from "./layout.ts"
import { parseLatex } from "./parser.ts"
import type { MathLayout, RenderLatexOptions } from "./types.ts"

export function renderLatex(source: string, options: RenderLatexOptions = {}): MathLayout {
  return layoutMath(parseLatex(source, options), options)
}

export function renderLatexToString(source: string, options: RenderLatexOptions = {}): string {
  return renderLatex(source, options).toString()
}
