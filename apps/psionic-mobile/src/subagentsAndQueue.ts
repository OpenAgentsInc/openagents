/**
 * Live Subagent inspector sheet & editable Queued Follow-ups strip (`GH-15067`)
 * for Psionic Code Mobile.
 *
 * - Structured child-task lifecycle state (`taskId`, `kind`, `role`, `status`,
 *   `startedAtMs`, `summary`, bounded `tailPreview`).
 * - Tappable status bar above composer (`RingGlyph` + `InlinePair`, e.g.
 *   `2 subagents · Running`) opening a bottom `Drawer` inspector.
 * - Collapsible `Queued (N)` follow-ups strip above composer with `Edit`,
 *   `Steer now` (`Deferred<SteeringOutcome>`, `interrupt: false`), `Reorder`,
 *   and `Remove`.
 */
import { Deferred, Effect } from "effect"
import type { Html } from "effect/ui/html"
import {
  Drawer,
  InlinePair,
  RingGlyph,
  type RingGlyphState,
  type RingGlyphTone
} from "@openagentsinc/ui"
import type { OutboxPromptItem } from "./outboxAndBatcher.ts"

export type SubagentTaskStatus = "queued" | "running" | "ok" | "failed" | "stopped"

export interface SubagentTaskSummary {
  readonly taskId: string
  readonly kind: string
  readonly role: string
  readonly status: SubagentTaskStatus
  readonly startedAtMs: number
  readonly endedAtMs?: number | undefined
  readonly summary?: string | undefined
  readonly tailPreview?: string | undefined
}

export type SteeringOutcome =
  | { readonly kind: "steered"; readonly clientMessageId: string; readonly interrupt: false }
  | { readonly kind: "queued"; readonly clientMessageId: string; readonly reason: string }
  | { readonly kind: "cancelled"; readonly clientMessageId: string }

export interface PendingSteerRequest {
  readonly clientMessageId: string
  readonly prompt: string
  readonly interrupt: false
  readonly outcome: Deferred.Deferred<SteeringOutcome>
}

export const SUBAGENT_TAIL_MAX_CHARS = 1_200

/**
 * Keeps the trailing `maxChars` of subagent output so the live inspector stays
 * bounded and anchored to the latest activity.
 */
export function clampSubagentTailPreview(
  raw: string | undefined,
  maxChars: number = SUBAGENT_TAIL_MAX_CHARS
): string {
  if (!raw) return ""
  if (raw.length <= maxChars) return raw
  const keep = Math.max(0, maxChars - 2)
  return `… ${raw.slice(raw.length - keep)}`
}

export function formatSubagentElapsed(
  startedAtMs: number,
  nowMs: number = Date.now(),
  endedAtMs?: number | undefined
): string {
  const end = endedAtMs !== undefined ? endedAtMs : nowMs
  const totalSec = Math.max(0, Math.floor((end - startedAtMs) / 1_000))
  if (totalSec < 60) return `${totalSec}s`
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
}

export function formatSubagentStatusLabel(status: SubagentTaskStatus): string {
  switch (status) {
    case "queued":
      return "Queued"
    case "running":
      return "Running"
    case "ok":
      return "Done"
    case "failed":
      return "Failed"
    case "stopped":
      return "Stopped"
  }
}

export function subagentRingProps(status: SubagentTaskStatus): {
  readonly state: RingGlyphState
  readonly tone?: RingGlyphTone | undefined
} {
  switch (status) {
    case "running":
      return { state: "working" }
    case "ok":
      return { state: "semantic", tone: "ok" }
    case "failed":
      return { state: "semantic", tone: "alert" }
    case "stopped":
      return { state: "semantic", tone: "warn" }
    case "queued":
      return { state: "semantic", tone: "info" }
  }
}

/**
 * Immutable upsert of a structured child-task update, clamping `tailPreview`.
 */
export function applySubagentUpdate(
  current: ReadonlyArray<SubagentTaskSummary>,
  update: SubagentTaskSummary
): ReadonlyArray<SubagentTaskSummary> {
  const bounded: SubagentTaskSummary = {
    ...update,
    ...(update.tailPreview !== undefined
      ? { tailPreview: clampSubagentTailPreview(update.tailPreview) }
      : {})
  }
  const idx = current.findIndex((item) => item.taskId === update.taskId)
  if (idx < 0) {
    return [...current, bounded]
  }
  const next = [...current]
  next[idx] = bounded
  return next
}

export interface SubagentBarSummary {
  readonly total: number
  readonly running: number
  readonly failed: number
  readonly hasActive: boolean
  readonly primary: string
  readonly muted: string
  readonly ringState: RingGlyphState
  readonly ringTone?: RingGlyphTone | undefined
}

export function summarizeSubagents(
  tasks: ReadonlyArray<SubagentTaskSummary>
): SubagentBarSummary {
  const total = tasks.length
  const running = tasks.filter((t) => t.status === "running" || t.status === "queued").length
  const failed = tasks.filter((t) => t.status === "failed").length
  const hasActive = running > 0
  const primary = total === 1 ? "1 subagent" : `${total} subagents`
  let muted = "Done"
  let ringState: RingGlyphState = "semantic"
  let ringTone: RingGlyphTone | undefined = "ok"
  if (hasActive) {
    muted = "Running"
    ringState = "working"
    ringTone = undefined
  } else if (failed > 0) {
    muted = `${failed} failed`
    ringState = "semantic"
    ringTone = "alert"
  }
  return { total, running, failed, hasActive, primary, muted, ringState, ringTone }
}

/**
 * Creates a non-interrupting live steering request backed by Effect `Deferred`.
 */
export const makePendingSteerRequest = (
  clientMessageId: string,
  prompt: string
): Effect.Effect<PendingSteerRequest> =>
  Effect.gen(function* () {
    const outcome = yield* Deferred.make<SteeringOutcome>()
    return {
      clientMessageId,
      prompt,
      interrupt: false as const,
      outcome
    }
  })

/**
 * Completes a pending steer request with its outcome (idempotent).
 */
export const resolvePendingSteerRequest = (
  request: PendingSteerRequest,
  outcome: SteeringOutcome
): Effect.Effect<boolean> => Deferred.succeed(request.outcome, outcome)

/**
 * Helper to move an item up or down inside a queued ID list.
 */
export function moveQueuedId(
  orderedIds: ReadonlyArray<string>,
  targetId: string,
  direction: "up" | "down"
): ReadonlyArray<string> {
  const idx = orderedIds.indexOf(targetId)
  if (idx < 0) return orderedIds
  const swapIdx = direction === "up" ? idx - 1 : idx + 1
  if (swapIdx < 0 || swapIdx >= orderedIds.length) return orderedIds
  const next = [...orderedIds]
  const tmp = next[idx]!
  next[idx] = next[swapIdx]!
  next[swapIdx] = tmp
  return next
}

const ACTION_BUTTON_STYLE = [
  "display:inline-flex",
  "align-items:center",
  "justify-content:center",
  "min-height:44px",
  "padding:0 10px",
  "border:1px solid var(--oa-hairline)",
  "border-radius:8px",
  "background:var(--oa-surface-1)",
  "color:var(--oa-ink-primary)",
  "font-family:var(--font-sans)",
  "font-size:var(--text-micro, 12px)",
  "font-weight:450",
  "white-space:nowrap",
  "cursor:pointer"
].join(";")

export interface RenderSubagentStatusBarOptions<Msg> {
  readonly tasks: ReadonlyArray<SubagentTaskSummary>
  readonly onOpen: Msg
  readonly testId?: string | undefined
}

/**
 * Tappable subagent status bar placed above the mobile composer.
 * Uses `RingGlyph` + `InlinePair`, e.g. `2 subagents · Running`.
 */
export const renderSubagentStatusBar = <Msg>(
  h: Html.H<Msg>,
  opts: RenderSubagentStatusBarOptions<Msg>
) => {
  if (opts.tasks.length === 0) return null
  const summary = summarizeSubagents(opts.tasks)
  const testId = opts.testId ?? "subagent-status-bar"
  return h.button
    .class("pm-subagent-bar")
    .attrs({
      type: "button",
      "aria-label": `${summary.primary} ${summary.muted}`,
      "data-testid": testId,
      style: [
        "display:flex",
        "align-items:center",
        "justify-content:space-between",
        "gap:8px",
        "width:100%",
        "min-height:44px",
        "padding:8px 12px",
        "border:1px solid var(--oa-hairline)",
        "border-radius:12px",
        "background:var(--oa-surface-0)",
        "color:var(--oa-ink-primary)",
        "font-family:var(--font-sans)",
        "font-size:var(--text-ui, 13px)",
        "cursor:pointer"
      ].join(";")
    })
    .on("click", () => opts.onOpen)
    .children(
      h.span
        .attrs({
          style: "display:inline-flex;align-items:center;gap:8px;min-width:0;font-variant-numeric:tabular-nums"
        })
        .children(
          RingGlyph(h, {
            state: summary.ringState,
            tone: summary.ringTone,
            size: 10,
            decorative: true
          }),
          InlinePair(h, {
            primary: summary.primary,
            muted: summary.muted,
            separator: "·",
            size: "ui"
          })
        ),
      h.span
        .attrs({
          "aria-hidden": "true",
          style: "color:var(--oa-ink-muted);font-size:var(--text-micro, 12px)"
        })
        .children("Inspect")
    )
}

export interface RenderSubagentInspectorDrawerOptions<Msg> {
  readonly open: boolean
  readonly tasks: ReadonlyArray<SubagentTaskSummary>
  readonly nowMs?: number | undefined
  readonly onClose: Msg
  readonly onStopTask: (taskId: string) => Msg
  readonly testId?: string | undefined
}

/**
 * Bottom `Drawer` inspecting live subagents: role, status, elapsed time,
 * bounded `Psionic Mono` tail preview, and `Stop`.
 */
export const renderSubagentInspectorDrawer = <Msg>(
  h: Html.H<Msg>,
  opts: RenderSubagentInspectorDrawerOptions<Msg>
) => {
  const nowMs = opts.nowMs ?? Date.now()
  const testId = opts.testId ?? "subagent-inspector-drawer"
  return Drawer(h, {
    open: opts.open,
    onClose: opts.onClose,
    title: "Subagents",
    swipeDirection: "down",
    testId,
    children: h.div
      .attrs({
        style: "display:flex;flex-direction:column;gap:12px;padding:8px 0 20px;font-family:var(--font-sans)"
      })
      .children(
        opts.tasks.length === 0
          ? h.div
            .attrs({
              style: "color:var(--oa-ink-muted);font-size:var(--text-ui, 13px);padding:16px 0"
            })
            .children("No subagents")
          : h.div
            .attrs({ style: "display:flex;flex-direction:column;gap:10px" })
            .children(
              ...opts.tasks.map((task) => {
                const ring = subagentRingProps(task.status)
                const elapsed = formatSubagentElapsed(task.startedAtMs, nowMs, task.endedAtMs)
                const statusLabel = formatSubagentStatusLabel(task.status)
                const tail = clampSubagentTailPreview(task.tailPreview)
                const canStop = task.status === "running" || task.status === "queued"
                return h.div
                  .key(task.taskId)
                  .attrs({
                    "data-testid": `${testId}-task-${task.taskId}`,
                    style: [
                      "display:flex",
                      "flex-direction:column",
                      "gap:8px",
                      "padding:12px",
                      "border:1px solid var(--oa-hairline)",
                      "border-radius:12px",
                      "background:var(--oa-surface-1)"
                    ].join(";")
                  })
                  .children(
                    h.div
                      .attrs({
                        style: "display:flex;align-items:center;justify-content:space-between;gap:8px"
                      })
                      .children(
                        h.span
                          .attrs({
                            style: "display:inline-flex;align-items:center;gap:8px;min-width:0;font-variant-numeric:tabular-nums"
                          })
                          .children(
                            RingGlyph(h, {
                              state: ring.state,
                              tone: ring.tone,
                              size: 10,
                              decorative: true
                            }),
                            InlinePair(h, {
                              primary: task.role,
                              muted: `${statusLabel} ${elapsed}`,
                              separator: "·",
                              size: "ui"
                            })
                          ),
                        canStop
                          ? h.button
                            .attrs({
                              type: "button",
                              "aria-label": `Stop ${task.role}`,
                              "data-testid": `${testId}-stop-${task.taskId}`,
                              style: ACTION_BUTTON_STYLE
                            })
                            .on("click", () => opts.onStopTask(task.taskId))
                            .children("Stop")
                          : null
                      ),
                    tail
                      ? h.pre
                        .attrs({
                          "data-testid": `${testId}-tail-${task.taskId}`,
                          style: [
                            "margin:0",
                            "padding:8px 10px",
                            "border-radius:8px",
                            "background:var(--oa-surface-0)",
                            "border:1px solid var(--oa-hairline-subtle)",
                            "color:var(--oa-ink-body)",
                            "font-family:var(--font-mono)",
                            "font-size:12px",
                            "line-height:18px",
                            "max-height:160px",
                            "overflow-y:auto",
                            "white-space:pre-wrap",
                            "word-break:break-word"
                          ].join(";")
                        })
                        .children(tail)
                      : null
                  )
              })
            )
      )
  })
}

export interface RenderQueuedFollowUpsStripOptions<Msg> {
  readonly items: ReadonlyArray<OutboxPromptItem>
  readonly expanded: boolean
  readonly onToggleExpand: Msg
  readonly onEdit: (clientMessageId: string) => Msg
  readonly onSteerNow: (clientMessageId: string) => Msg
  readonly onReorder: (orderedIds: ReadonlyArray<string>) => Msg
  readonly onRemove: (clientMessageId: string) => Msg
  readonly testId?: string | undefined
}

/**
 * Collapsible `Queued (N)` follow-ups strip above the composer with `Edit`,
 * `Steer now`, `Reorder` (up/down), and `Remove`.
 */
export const renderQueuedFollowUpsStrip = <Msg>(
  h: Html.H<Msg>,
  opts: RenderQueuedFollowUpsStripOptions<Msg>
) => {
  if (opts.items.length === 0) return null
  const testId = opts.testId ?? "queued-followups-strip"
  const orderedIds = opts.items.map((item) => item.clientMessageId)

  return h.div
    .class("pm-queued-strip")
    .attrs({
      "data-testid": testId,
      "data-expanded": opts.expanded ? "true" : "false",
      style: [
        "display:flex",
        "flex-direction:column",
        "border:1px solid var(--oa-hairline)",
        "border-radius:12px",
        "background:var(--oa-surface-0)",
        "font-family:var(--font-sans)",
        "overflow:hidden"
      ].join(";")
    })
    .children(
      h.button
        .attrs({
          type: "button",
          "aria-expanded": opts.expanded ? "true" : "false",
          "data-testid": `${testId}-toggle`,
          style: [
            "display:flex",
            "align-items:center",
            "justify-content:space-between",
            "width:100%",
            "min-height:44px",
            "padding:8px 12px",
            "border:0",
            "background:transparent",
            "color:var(--oa-ink-primary)",
            "font-family:var(--font-sans)",
            "font-size:var(--text-ui, 13px)",
            "cursor:pointer"
          ].join(";")
        })
        .on("click", () => opts.onToggleExpand)
        .children(
          h.span
            .attrs({ style: "display:inline-flex;align-items:center;gap:8px;font-variant-numeric:tabular-nums" })
            .children(
              RingGlyph(h, { state: "semantic", tone: "info", size: 10, decorative: true }),
              `Queued (${opts.items.length})`
            ),
          h.span
            .attrs({
              "aria-hidden": "true",
              style: "color:var(--oa-ink-muted);font-size:var(--text-micro, 12px)"
            })
            .children(opts.expanded ? "Hide" : "Show")
        ),
      opts.expanded
        ? h.div
          .attrs({
            style: "display:flex;flex-direction:column;gap:8px;padding:8px 12px 12px;border-top:1px solid var(--oa-hairline-subtle)"
          })
          .children(
            ...opts.items.map((item, idx) => {
              const attachCount = item.attachments.length
              const canMoveUp = idx > 0
              const canMoveDown = idx < opts.items.length - 1
              return h.div
                .key(item.clientMessageId)
                .attrs({
                  "data-testid": `${testId}-item-${item.clientMessageId}`,
                  style: [
                    "display:flex",
                    "flex-direction:column",
                    "gap:8px",
                    "padding:10px",
                    "border:1px solid var(--oa-hairline-subtle)",
                    "border-radius:10px",
                    "background:var(--oa-surface-1)"
                  ].join(";")
                })
                .children(
                  h.div
                    .attrs({
                      style: "color:var(--oa-ink-primary);font-size:var(--text-body, 14px);line-height:20px;word-break:break-word"
                    })
                    .children(item.prompt || "(Attachment)"),
                  attachCount > 0
                    ? h.span
                      .attrs({
                        style: "color:var(--oa-ink-muted);font-size:var(--text-micro, 12px);font-variant-numeric:tabular-nums"
                      })
                      .children(attachCount === 1 ? "1 attachment" : `${attachCount} attachments`)
                    : null,
                  h.div
                    .attrs({
                      style: "display:flex;flex-wrap:wrap;align-items:center;gap:6px"
                    })
                    .children(
                      h.button
                        .attrs({
                          type: "button",
                          "aria-label": "Edit queued message",
                          "data-testid": `${testId}-edit-${item.clientMessageId}`,
                          style: ACTION_BUTTON_STYLE
                        })
                        .on("click", () => opts.onEdit(item.clientMessageId))
                        .children("Edit"),
                      h.button
                        .attrs({
                          type: "button",
                          "aria-label": "Steer now",
                          "data-testid": `${testId}-steer-${item.clientMessageId}`,
                          style: ACTION_BUTTON_STYLE
                        })
                        .on("click", () => opts.onSteerNow(item.clientMessageId))
                        .children("Steer now"),
                      canMoveUp
                        ? h.button
                          .attrs({
                            type: "button",
                            "aria-label": "Move up",
                            "data-testid": `${testId}-up-${item.clientMessageId}`,
                            style: ACTION_BUTTON_STYLE
                          })
                          .on("click", () => opts.onReorder(moveQueuedId(orderedIds, item.clientMessageId, "up")))
                          .children("Up")
                        : null,
                      canMoveDown
                        ? h.button
                          .attrs({
                            type: "button",
                            "aria-label": "Move down",
                            "data-testid": `${testId}-down-${item.clientMessageId}`,
                            style: ACTION_BUTTON_STYLE
                          })
                          .on("click", () => opts.onReorder(moveQueuedId(orderedIds, item.clientMessageId, "down")))
                          .children("Down")
                        : null,
                      h.button
                        .attrs({
                          type: "button",
                          "aria-label": "Remove queued message",
                          "data-testid": `${testId}-remove-${item.clientMessageId}`,
                          style: ACTION_BUTTON_STYLE
                        })
                        .on("click", () => opts.onRemove(item.clientMessageId))
                        .children("Remove")
                    )
                )
            })
          )
        : null
    )
}
