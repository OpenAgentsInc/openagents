/**
 * Automated wire-budget definitions, payload size measurement, forbidden-key
 * auditing, violation evaluation, and Markdown/JSON report formatters for
 * OpenAgents Cloud control-plane surfaces (#39).
 *
 * Covers the 4 high-leverage wire boundaries:
 *  1. Convex & HTTP sidebar shell snapshots (`conversations.list` / `/api/v2/conversations`)
 *  2. Projects v2 overview queries (`projectWorkspace.getWorkspace` / `/api/projects/:id/workspace`)
 *  3. Conversation initial hydration (`events.listEvents` / `snapshots.getSessionSnapshot` / `/api/v2/conversations/:id/events`)
 *  4. Live SSE & stream delta payloads (`SessionStream.ts` / `apiRoutes.ts` / `streamDeltas`)
 */
import { Schema } from "effect"

// ---- Canonical Wire-Budget Ceilings ----

export const TRANSFER_BUDGETS = {
  sidebarShell: {
    defaultPageMaxRows: 200,
    hardPageMaxRows: 500,
    maxDecodedBytes: 128 * 1024, // 128 KiB decoded JSON for active sidebar snapshot
    maxAvgBytesPerRow: 1_024, // <= 1 KiB/row prevents transcript/diff bloat leaking into sidebar rows
    forbiddenKeys: [
      "messages",
      "events",
      "turnEvents",
      "streamDeltas",
      "diff",
      "toolOutput",
      "output",
      "patch"
    ] as const
  },
  projectWorkspaceOverview: {
    maxThreads: 120,
    maxPullRequests: 100,
    maxLibraryItems: 100,
    maxRoutines: 60,
    maxConnectors: 60,
    maxActivity: 60,
    maxDecodedBytes: 256 * 1024, // 256 KiB decoded JSON for populated overview snapshot
    maxArchivedThreads: 0,
    maxBinaryInlineContentBytes: 0,
    forbiddenThreadKeys: [
      "messages",
      "events",
      "turnEvents",
      "streamDeltas",
      "diff",
      "toolOutput",
      "patch"
    ] as const
  },
  conversationHydration: {
    defaultPageMaxRows: 500,
    hardPageMaxRows: 1_000,
    httpEventsPageMaxRows: 512,
    maxInlinePayloadBytes: 128 * 1024, // Mirrors INLINE_PAYLOAD_CAP_BYTES in confect/shared/schemas.ts
    maxInitialHydrationBytes: 256 * 1024, // Bounded multi-turn hydration when large tool/diff bodies are offloaded
    maxActiveStreamDeltas: 1_000,
    maxStreamDeltasAfterCompaction: 0
  },
  liveStreamDelta: {
    maxSingleDeltaEventBytes: 16 * 1024, // 16 KiB max for a standard incremental chat_event SSE frame
    maxTurnSseTotalWireBytes: 64 * 1024, // 64 KiB total SSE wire bytes for a typical multi-step turn stream
    maxAccountFeedFrameBytes: 2 * 1024, // 2 KiB max for /api/v2/account/stream metadata event frame
    maxSessionSnapshotFrameBytes: 128 * 1024, // 128 KiB ceiling for SessionStream snapshot frame
    maxDeltaChunkBytes: 128 * 1024 // Hard cap enforced by events.appendStreamDelta
  }
} as const

// ---- Schemas ----

export const TransferBudgetSurfaceSchema = Schema.Literals([
  "sidebar_shell",
  "project_workspace_overview",
  "conversation_hydration",
  "live_stream_delta"
])
export type TransferBudgetSurface = typeof TransferBudgetSurfaceSchema.Type

export const TransferBudgetUnitSchema = Schema.Literals(["bytes", "count"])
export type TransferBudgetUnit = typeof TransferBudgetUnitSchema.Type

export const TransferBudgetStatusSchema = Schema.Literals(["PASS", "FAIL", "INFO"])
export type TransferBudgetStatus = typeof TransferBudgetStatusSchema.Type

export const TransferBudgetCheckSchema = Schema.Struct({
  surface: TransferBudgetSurfaceSchema,
  scenario: Schema.String,
  metric: Schema.String,
  unit: TransferBudgetUnitSchema,
  observed: Schema.Number,
  ceiling: Schema.NullOr(Schema.Number),
  status: TransferBudgetStatusSchema,
  detail: Schema.optional(Schema.String)
})
export type TransferBudgetCheck = typeof TransferBudgetCheckSchema.Type

export const TransferBudgetReportSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  ok: Schema.Boolean,
  totalChecks: Schema.Number,
  passedChecks: Schema.Number,
  failedChecks: Schema.Number,
  violations: Schema.Array(Schema.String),
  checks: Schema.Array(TransferBudgetCheckSchema)
})
export type TransferBudgetReport = typeof TransferBudgetReportSchema.Type

// ---- Measurement & Inspection Helpers ----

const textEncoder = new TextEncoder()

export const utf8StringByteLength = (value: string): number =>
  textEncoder.encode(value).byteLength

export const utf8JsonByteLength = (value: unknown): number =>
  utf8StringByteLength(JSON.stringify(value))

export interface JsonPayloadMeasurement {
  readonly decodedBytes: number
  readonly gzipBytes?: number | undefined
  readonly rows?: number | undefined
  readonly avgBytesPerRow?: number | undefined
}

export const measureJsonPayload = (
  value: unknown,
  opts?: {
    readonly rows?: number | undefined
    readonly gzipBytes?: number | undefined
  }
): JsonPayloadMeasurement => {
  const decodedBytes = utf8JsonByteLength(value)
  const rows = opts?.rows ?? (Array.isArray(value) ? value.length : undefined)
  const avgBytesPerRow =
    rows !== undefined && rows > 0 ? Math.ceil(decodedBytes / rows) : undefined
  return {
    decodedBytes,
    ...(opts?.gzipBytes !== undefined ? { gzipBytes: opts.gzipBytes } : {}),
    ...(rows !== undefined ? { rows } : {}),
    ...(avgBytesPerRow !== undefined ? { avgBytesPerRow } : {})
  }
}

/**
 * Recursively walks a JSON-serializable payload and returns dotted paths for
 * any forbidden keys (e.g. accidental raw `diff`, `messages`, or `toolOutput`
 * leaking onto sidebar or overview shell rows).
 */
export const findForbiddenPayloadKeys = (
  value: unknown,
  forbiddenKeys: ReadonlyArray<string>,
  maxDepth = 8
): ReadonlyArray<string> => {
  const forbidden = new Set(forbiddenKeys)
  const hits: Array<string> = []
  const seen = new Set<unknown>()

  const visit = (node: unknown, path: string, depth: number) => {
    if (depth > maxDepth || node === null || typeof node !== "object") return
    if (seen.has(node)) return
    seen.add(node)

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        visit(node[i], `${path}[${i}]`, depth + 1)
      }
      return
    }

    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      const nextPath = path.length > 0 ? `${path}.${key}` : key
      if (forbidden.has(key)) {
        hits.push(nextPath)
      }
      visit(child, nextPath, depth + 1)
    }
  }

  visit(value, "", 0)
  return hits
}

export const assertNoForbiddenPayloadKeys = (
  label: string,
  value: unknown,
  forbiddenKeys: ReadonlyArray<string>
): void => {
  const hits = findForbiddenPayloadKeys(value, forbiddenKeys)
  if (hits.length > 0) {
    throw new Error(
      `TransferBudget forbidden payload keys in ${label}: ${hits.slice(0, 12).join(", ")}${hits.length > 12 ? ` (+${hits.length - 12} more)` : ""}`
    )
  }
}

// ---- Evaluation & Assertion ----

export const makeBudgetCheck = (input: {
  readonly surface: TransferBudgetSurface
  readonly scenario: string
  readonly metric: string
  readonly unit: TransferBudgetUnit
  readonly observed: number
  readonly ceiling: number | null
  readonly detail?: string | undefined
}): TransferBudgetCheck => {
  const status: TransferBudgetStatus =
    input.ceiling === null ? "INFO" : input.observed <= input.ceiling ? "PASS" : "FAIL"
  return {
    surface: input.surface,
    scenario: input.scenario,
    metric: input.metric,
    unit: input.unit,
    observed: input.observed,
    ceiling: input.ceiling,
    status,
    ...(input.detail !== undefined ? { detail: input.detail } : {})
  }
}

export const evaluateTransferBudget = (
  checks: ReadonlyArray<TransferBudgetCheck>
): TransferBudgetReport => {
  const violations: Array<string> = []
  let passedChecks = 0
  let failedChecks = 0

  for (const check of checks) {
    if (check.status === "PASS") {
      passedChecks += 1
    } else if (check.status === "FAIL") {
      failedChecks += 1
      const observedStr =
        check.unit === "bytes" ? formatTransferBudgetBytes(check.observed) : String(check.observed)
      const ceilingStr =
        check.ceiling === null
          ? "none"
          : check.unit === "bytes"
            ? formatTransferBudgetBytes(check.ceiling)
            : String(check.ceiling)
      violations.push(
        `[${check.surface}] ${check.scenario} -> ${check.metric}: observed ${observedStr} exceeds budget ${ceilingStr}${check.detail ? ` (${check.detail})` : ""}`
      )
    }
  }

  return {
    schemaVersion: 1,
    ok: violations.length === 0,
    totalChecks: checks.length,
    passedChecks,
    failedChecks,
    violations,
    checks: [...checks]
  }
}

export const assertWithinTransferBudget = (
  checks: ReadonlyArray<TransferBudgetCheck>
): TransferBudgetReport => {
  const report = evaluateTransferBudget(checks)
  if (!report.ok) {
    throw new Error(
      `TransferBudget gate failed with ${report.violations.length} violation(s):\n${report.violations.map((v) => `  - ${v}`).join("\n")}`
    )
  }
  return report
}

// ---- Report Formatters ----

export const formatTransferBudgetBytes = (bytes: number): string => {
  if (bytes < 1_024) return `${bytes} B`
  if (bytes >= 1_024 * 1024) {
    return `${(bytes / 1_024 / 1_024).toFixed(2)} MiB (${bytes.toLocaleString("en-US")} B)`
  }
  return `${(bytes / 1_024).toFixed(1)} KiB (${bytes.toLocaleString("en-US")} B)`
}

const formatMetricValue = (value: number | null, unit: TransferBudgetUnit): string => {
  if (value === null) return "none"
  return unit === "bytes" ? formatTransferBudgetBytes(value) : String(value)
}

export const formatTransferBudgetMarkdown = (report: TransferBudgetReport): string => {
  const lines = [
    "# OpenAgents Wire Transfer Budget Report",
    "",
    `- **Status:** ${report.ok ? "PASS" : "FAIL"}`,
    `- **Checks:** ${report.passedChecks} passed, ${report.failedChecks} failed (${report.totalChecks} total)`,
    "",
    "| Surface | Scenario | Metric | Observed | Budget | Status |",
    "| --- | --- | --- | ---: | ---: | --- |"
  ]
  for (const check of report.checks) {
    lines.push(
      `| ${check.surface} | ${check.scenario} | ${check.metric} | ${formatMetricValue(check.observed, check.unit)} | ${formatMetricValue(check.ceiling, check.unit)} | ${check.status} |`
    )
  }
  if (report.violations.length > 0) {
    lines.push("", "## Violations", "")
    for (const v of report.violations) {
      lines.push(`- ${v}`)
    }
  }
  return `${lines.join("\n")}\n`
}

export const formatTransferBudgetJson = (report: TransferBudgetReport): string =>
  `${JSON.stringify(report, null, 2)}\n`
