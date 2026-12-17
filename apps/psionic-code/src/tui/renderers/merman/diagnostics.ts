/**
 * Adapted from anomalyco/opencode (packages/merman, MIT License).
 * Copyright (c) Anomaly
 * SPDX-License-Identifier: MIT
 */
export type MermaidDiagramKind = "flowchart" | "sequence" | "state" | "timeline" | "gitGraph" | "gantt"

/** A parsed diagram cannot be placed within the renderer's layout limits. */
export class DiagramLayoutError extends Error {
  override name = "DiagramLayoutError"
}

/** An otherwise valid diagram contains syntax that this renderer does not support. */
export class MermaidSyntaxError extends Error {
  readonly _tag = "MermaidSyntaxError"
  readonly kind: MermaidDiagramKind
  readonly lineNumber: number
  readonly sourceLine: string

  constructor(
    kind: MermaidDiagramKind,
    lineNumber: number,
    sourceLine: string,
    reason = "Unsupported syntax",
  ) {
    super(`${reason} in ${kind} diagram at line ${lineNumber}: "${sourceLine}"`)
    this.name = "MermaidSyntaxError"
    this.kind = kind
    this.lineNumber = lineNumber
    this.sourceLine = sourceLine
  }
}
