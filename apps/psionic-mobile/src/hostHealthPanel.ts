/**
 * Mobile Host Inspector & Quiet Pressure Warning Pill (`GH-15068`).
 *
 * Renders unified-memory telemetry (`NORMAL` | `WARN` | `CRITICAL`), manual idle-cache
 * eviction, quota reset window timers, and scheduled tasks with `0 tok gated` status,
 * approval status, toggle, and run controls.
 *
 * Design contract (Darklit v2 / 3-theme tokens):
 *   - Uses `--oa-*` CSS custom properties exclusively (`psionic`, `arcade`, `darklit`).
 *   - Zero hex literals.
 *   - `Psionic Sans` (`var(--font-sans)`) for chrome; `Psionic Mono` (`var(--font-mono)`)
 *     strictly for numeric metrics and cron expressions.
 *   - Zero ALL-CAPS chrome labels, zero rest descriptions, `Button <= 3w`, `Heading <= 4w`.
 */
import type { Html } from "effect/ui/html"
import {
  Advanced,
  ArcadeButton,
  ArcadeFrame,
  InlinePair,
  RingGlyph,
  Row,
  RowList
} from "@openagentsinc/ui"

/** Canonical wire enum matching `hostMemoryGuard.ts:42`. */
export type HostMemoryPressureLevel = "NORMAL" | "WARN" | "CRITICAL"

export type ScheduledTaskApprovalStatus = "not_required" | "approved" | "pending_approval"

export interface HostHealthProcessItem {
  readonly pid: number
  readonly physFootprintBytes: number
  readonly startTimeToken?: string | undefined
}

export interface HostQuotaWindowItem {
  readonly id: string
  readonly label: string
  readonly usedPercent: number
  readonly resetAtMs?: number | undefined
}

export interface HostResourcesView {
  readonly level: HostMemoryPressureLevel
  readonly usageRatio: number
  readonly availableBytes: number
  readonly totalBytes: number
  readonly footprintBytes: number
  readonly processCount: number
  readonly parallelWorkerCap: number
  readonly backgroundSubagentAdmissionsPaused: boolean
  readonly warmIdleCount: number
  readonly psiSomeAvg10?: number | undefined
  readonly psiFullAvg10?: number | undefined
  readonly source?: string | undefined
  readonly sampledAtMs: number
  readonly processes: ReadonlyArray<HostHealthProcessItem>
  readonly quotaWindows: ReadonlyArray<HostQuotaWindowItem>
}

export interface ScheduledTaskItemView {
  readonly id: string
  readonly expression: string
  readonly label?: string | undefined
  readonly prompt: string
  readonly scope: "session" | "durable"
  readonly enabled: boolean
  readonly gated: boolean
  readonly zeroTokenGated: boolean
  readonly approvalStatus: ScheduledTaskApprovalStatus
  readonly nextFireAtMs: number
  readonly lastFiredAtMs?: number | undefined
  readonly lastGateOutcome?:
    | "passed"
    | "skipped_nonzero"
    | "skipped_timeout"
    | "pending_approval"
    | undefined
}

/** Display-only label formatter (wire enum stays `NORMAL | WARN | CRITICAL`). */
export function formatPressureLabel(level: HostMemoryPressureLevel): string {
  switch (level) {
    case "CRITICAL":
      return "Critical"
    case "WARN":
      return "Warn"
    case "NORMAL":
      return "Normal"
  }
}

export function formatHostBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  const gib = bytes / 1024 ** 3
  if (gib >= 1) return `${gib.toFixed(1)} GiB`
  const mib = bytes / 1024 ** 2
  if (mib >= 1) return `${mib.toFixed(0)} MiB`
  const kib = bytes / 1024
  return `${kib.toFixed(0)} KiB`
}

export function formatQuotaResetRemaining(resetAtMs: number | undefined, nowMs: number): string {
  if (resetAtMs === undefined || !Number.isFinite(resetAtMs)) return "Active"
  const deltaMs = Math.max(0, resetAtMs - nowMs)
  if (deltaMs <= 0) return "Ready"
  const totalMin = Math.ceil(deltaMs / 60_000)
  if (totalMin < 60) return `${totalMin}m`
  const hours = Math.floor(totalMin / 60)
  const mins = totalMin % 60
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
}

export function pressureRingTone(level: HostMemoryPressureLevel): "ok" | "warn" | "alert" {
  switch (level) {
    case "CRITICAL":
      return "alert"
    case "WARN":
      return "warn"
    case "NORMAL":
      return "ok"
  }
}

export interface HostPressureWarningPillProps<Msg> {
  readonly level: HostMemoryPressureLevel
  readonly footprintBytes?: number | undefined
  readonly onOpenHostInspector: Msg
}

/**
 * Quiet `Inbox` warning pill rendered **ONLY** when `level` is `"WARN"` or `"CRITICAL"`.
 * Returns `null` when `"NORMAL"` to keep the Inbox completely clean at rest.
 */
export function renderHostPressureWarningPill<Msg>(
  h: Html.H<Msg>,
  props: HostPressureWarningPillProps<Msg>
) {
  if (props.level === "NORMAL") return null
  const isCritical = props.level === "CRITICAL"
  const label = isCritical ? "Memory critical" : "Memory warn"
  const metric =
    props.footprintBytes !== undefined && props.footprintBytes > 0
      ? formatHostBytes(props.footprintBytes)
      : formatPressureLabel(props.level)

  return h.button
    .attrs({
      type: "button",
      "data-testid": "pm-host-pressure-pill",
      "data-pressure-level": props.level,
      "aria-label": `${label} ${metric}`
    })
    .style({
      display: "inline-flex",
      alignItems: "center",
      gap: "8px",
      minHeight: "36px",
      padding: "4px 10px",
      borderRadius: "9999px",
      border: `1px solid ${isCritical ? "var(--oa-sem-alert)" : "var(--oa-hairline)"}`,
      background: "var(--oa-surface-1)",
      color: "var(--oa-ink-primary)",
      fontFamily: "var(--font-sans)",
      fontSize: "var(--text-micro, 12px)",
      cursor: "pointer"
    })
    .on("click", props.onOpenHostInspector)
    .children(
      RingGlyph(h, {
        state: "semantic",
        tone: isCritical ? "alert" : "warn",
        size: 10,
        decorative: true
      }),
      h.span.children(label),
      h.span
        .style({
          fontFamily: "var(--font-mono)",
          color: "var(--oa-ink-muted)",
          fontVariantNumeric: "tabular-nums"
        })
        .children(metric)
    )
}

export interface HostHealthPanelProps<Msg> {
  readonly resources: HostResourcesView | undefined
  readonly scheduledTasks: ReadonlyArray<ScheduledTaskItemView>
  readonly nowMs: number
  readonly evictingCaches: boolean
  readonly advancedOpen: boolean
  readonly busyTaskId?: string | undefined
  readonly onEvictIdleCaches: Msg
  readonly onToggleAdvanced: (open: boolean) => Msg
  readonly onToggleTask: (taskId: string) => Msg
  readonly onRunTask: (taskId: string) => Msg
  readonly onApproveTask?: ((taskId: string) => Msg) | undefined
}

function renderMemoryCard<Msg>(h: Html.H<Msg>, props: HostHealthPanelProps<Msg>) {
  const res = props.resources
  const level: HostMemoryPressureLevel = res?.level ?? "NORMAL"
  const footprintText = res ? formatHostBytes(res.footprintBytes) : "—"
  const totalText = res ? formatHostBytes(res.totalBytes) : "—"
  const availableText = res ? formatHostBytes(res.availableBytes) : "—"
  const statusText = formatPressureLabel(level)

  return ArcadeFrame(h, {
    key: "host-health-memory",
    alwaysShowBackground: true,
    internalSquareSize: 12,
    className: "pm-arcade-panel",
    testId: "pm-host-memory-card",
    children: [
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              gap: "8px",
              minWidth: "0"
            })
            .children(
              RingGlyph(h, {
                state: "semantic",
                tone: pressureRingTone(level),
                size: 10,
                decorative: true
              }),
              InlinePair(h, {
                primary: "Host memory",
                muted: statusText
              })
            ),
          ArcadeButton(h, {
            preset: "hud",
            size: "sm",
            loading: props.evictingCaches,
            disabled: props.evictingCaches || !res,
            onClick: props.onEvictIdleCaches,
            testId: "pm-host-evict-caches-button",
            attrs: { "data-variant": "ghost" },
            text: props.evictingCaches ? "Evicting" : "Evict idle caches"
          })
        ),
      res
        ? h.div
            .style({
              display: "grid",
              gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
              gap: "8px",
              paddingTop: "10px"
            })
            .children(
              h.div
                .style({
                  display: "flex",
                  flexDirection: "column",
                  gap: "2px"
                })
                .children(
                  h.span
                    .style({
                      fontFamily: "var(--font-sans)",
                      fontSize: "var(--text-micro, 12px)",
                      color: "var(--oa-ink-muted)"
                    })
                    .children("Footprint"),
                  h.span
                    .attrs({ "data-testid": "pm-host-memory-footprint" })
                    .style({
                      fontFamily: "var(--font-mono)",
                      fontSize: "var(--text-ui, 13px)",
                      color: "var(--oa-ink-primary)",
                      fontVariantNumeric: "tabular-nums"
                    })
                    .children(`${footprintText} / ${totalText}`)
                ),
              h.div
                .style({
                  display: "flex",
                  flexDirection: "column",
                  gap: "2px"
                })
                .children(
                  h.span
                    .style({
                      fontFamily: "var(--font-sans)",
                      fontSize: "var(--text-micro, 12px)",
                      color: "var(--oa-ink-muted)"
                    })
                    .children("Available"),
                  h.span
                    .style({
                      fontFamily: "var(--font-mono)",
                      fontSize: "var(--text-ui, 13px)",
                      color: "var(--oa-ink-primary)",
                      fontVariantNumeric: "tabular-nums"
                    })
                    .children(availableText)
                )
            )
        : null,
      res
        ? Advanced(h, {
            key: "host-memory-advanced",
            label: "Advanced",
            open: props.advancedOpen,
            onOpenChange: props.onToggleAdvanced,
            testId: "pm-host-memory-advanced",
            children: h.div
              .style({
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                paddingTop: "8px"
              })
              .children(
                h.div
                  .style({
                    display: "grid",
                    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                    gap: "8px"
                  })
                  .children(
                    InlinePair(h, {
                      primary: "Workers",
                      muted: `${res.parallelWorkerCap ?? 0}`
                    }),
                    InlinePair(h, {
                      primary: "Warm idle",
                      muted: `${res.warmIdleCount ?? 0}`
                    }),
                    ...(typeof res.psiSomeAvg10 === "number"
                      ? [
                          InlinePair(h, {
                            primary: "PSI avg10",
                            muted: `${res.psiSomeAvg10.toFixed(1)}%`
                          })
                        ]
                      : []),
                    InlinePair(h, {
                      primary: "Processes",
                      muted: `${res.processCount ?? (Array.isArray(res.processes) ? res.processes.length : 0)}`
                    })
                  ),
                Array.isArray(res.processes) && res.processes.length > 0
                  ? RowList(h, {
                      label: "Top processes",
                      children: res.processes.slice(0, 6).map((proc) =>
                        Row(h, {
                          key: `host-proc-${proc.pid}`,
                          pair: {
                            primary: `pid ${proc.pid}`,
                            muted: formatHostBytes(proc.physFootprintBytes)
                          },
                          size: "nav"
                        })
                      )
                    })
                  : null
              )
          })
        : null
    ]
  })
}

function renderQuotaCard<Msg>(h: Html.H<Msg>, props: HostHealthPanelProps<Msg>) {
  const quotas = props.resources?.quotaWindows ?? []
  if (quotas.length === 0) return null

  return ArcadeFrame(h, {
    key: "host-health-quotas",
    alwaysShowBackground: true,
    internalSquareSize: 12,
    className: "pm-arcade-panel",
    testId: "pm-host-quotas-card",
    children: [
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          gap: "8px",
          paddingBottom: "8px"
        })
        .children(
          RingGlyph(h, { state: "idle", size: 10, decorative: true }),
          h.span
            .style({
              fontFamily: "var(--font-sans)",
              fontSize: "var(--text-heading, 15px)",
              fontWeight: "500",
              color: "var(--oa-ink-primary)"
            })
            .children("Quota windows")
        ),
      RowList(h, {
        label: "Quota windows",
        children: quotas.map((q) => {
          const pct = Math.max(0, Math.min(100, Math.round(q.usedPercent)))
          const resetLabel = formatQuotaResetRemaining(q.resetAtMs, props.nowMs)
          return Row(h, {
            key: `quota-${q.id}`,
            testId: `pm-host-quota-row-${q.id}`,
            pair: {
              primary: q.label,
              muted: `${pct}%`
            },
            control: h.span
              .style({
                fontFamily: "var(--font-mono)",
                fontSize: "var(--text-micro, 12px)",
                color: "var(--oa-ink-muted)",
                fontVariantNumeric: "tabular-nums"
              })
              .children(resetLabel),
            size: "nav"
          })
        })
      })
    ]
  })
}

function renderScheduledTasksCard<Msg>(h: Html.H<Msg>, props: HostHealthPanelProps<Msg>) {
  const tasks = props.scheduledTasks

  return ArcadeFrame(h, {
    key: "host-health-cron",
    alwaysShowBackground: true,
    internalSquareSize: 12,
    className: "pm-arcade-panel",
    testId: "pm-host-scheduled-tasks-card",
    children: [
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          paddingBottom: "8px"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              gap: "8px"
            })
            .children(
              RingGlyph(h, {
                state: tasks.length > 0 ? "semantic" : "idle",
                tone: tasks.length > 0 ? "info" : undefined,
                size: 10,
                decorative: true
              }),
              h.span
                .style({
                  fontFamily: "var(--font-sans)",
                  fontSize: "var(--text-heading, 15px)",
                  fontWeight: "500",
                  color: "var(--oa-ink-primary)"
                })
                .children("Scheduled tasks")
            ),
          h.span
            .style({
              fontFamily: "var(--font-mono)",
              fontSize: "var(--text-micro, 12px)",
              color: "var(--oa-ink-muted)",
              fontVariantNumeric: "tabular-nums"
            })
            .children(`${tasks.length}`)
        ),
      tasks.length === 0
        ? h.div
            .style({
              fontFamily: "var(--font-sans)",
              fontSize: "var(--text-ui, 13px)",
              color: "var(--oa-ink-muted)",
              padding: "6px 0"
            })
            .children("No tasks")
        : h.div
            .style({
              display: "flex",
              flexDirection: "column",
              gap: "8px"
            })
            .children(
              ...tasks.map((task) => {
                const isPending = task.approvalStatus === "pending_approval"
                const isBusy = props.busyTaskId === task.id
                const displayName = task.label?.trim() || task.prompt.slice(0, 32)
                const badgeText = isPending
                  ? "Pending approval"
                  : task.zeroTokenGated
                    ? "0 tok gated"
                    : task.enabled
                      ? "Active"
                      : "Paused"

                return h.div
                  .attrs({ "data-testid": `pm-host-task-${task.id}` })
                  .style({
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                    padding: "8px 0",
                    borderTop: "1px solid var(--oa-hairline-subtle)"
                  })
                  .children(
                    h.div
                      .style({
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "8px"
                      })
                      .children(
                        h.div
                          .style({
                            display: "flex",
                            alignItems: "center",
                            gap: "8px",
                            minWidth: "0"
                          })
                          .children(
                            RingGlyph(h, {
                              state: isPending
                                ? "semantic"
                                : task.enabled
                                  ? "semantic"
                                  : "idle",
                              tone: isPending ? "warn" : task.enabled ? "ok" : undefined,
                              size: 10,
                              decorative: true
                            }),
                            h.span
                              .style({
                                fontFamily: "var(--font-sans)",
                                fontSize: "var(--text-ui, 13px)",
                                color: "var(--oa-ink-primary)",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap"
                              })
                              .children(displayName)
                          ),
                        h.span
                          .attrs({ "data-testid": `pm-host-task-badge-${task.id}` })
                          .style({
                            fontFamily: "var(--font-sans)",
                            fontSize: "var(--text-micro, 12px)",
                            color: isPending ? "var(--oa-sem-warn)" : "var(--oa-ink-muted)",
                            flexShrink: "0"
                          })
                          .children(badgeText)
                      ),
                    h.div
                      .style({
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "8px"
                      })
                      .children(
                        h.span
                          .style({
                            fontFamily: "var(--font-mono)",
                            fontSize: "var(--text-micro, 12px)",
                            color: "var(--oa-ink-muted)"
                          })
                          .children(task.expression),
                        h.div
                          .style({
                            display: "flex",
                            alignItems: "center",
                            gap: "6px",
                            flexShrink: "0"
                          })
                          .children(
                            ArcadeButton(h, {
                              preset: "hud",
                              size: "sm",
                              disabled: isBusy,
                              onClick: props.onToggleTask(task.id),
                              testId: `pm-host-task-toggle-${task.id}`,
                              attrs: { "data-variant": "ghost" },
                              text: task.enabled ? "Pause" : "Enable"
                            }),
                            isPending && props.onApproveTask
                              ? ArcadeButton(h, {
                                  preset: "hud",
                                  size: "sm",
                                  disabled: isBusy,
                                  onClick: props.onApproveTask(task.id),
                                  testId: `pm-host-task-approve-${task.id}`,
                                  attrs: { "data-variant": "ghost" },
                                  text: "Approve"
                                })
                              : ArcadeButton(h, {
                                  preset: "hud",
                                  size: "sm",
                                  loading: isBusy,
                                  disabled: isBusy || isPending,
                                  onClick: props.onRunTask(task.id),
                                  testId: `pm-host-task-run-${task.id}`,
                                  attrs: { "data-variant": "ghost" },
                                  text: "Run"
                                })
                          )
                      )
                  )
              })
            )
    ]
  })
}

/**
 * Renders the full mobile `Host Inspector` health panel (`Memory`, `Quota windows`, `Scheduled tasks`).
 */
export function renderHostHealthPanel<Msg>(
  h: Html.H<Msg>,
  props: HostHealthPanelProps<Msg>
) {
  const quotaCard = renderQuotaCard(h, props)
  return h.div
    .attrs({ "data-testid": "pm-host-health-panel" })
    .style({
      display: "flex",
      flexDirection: "column",
      gap: "12px",
      width: "100%"
    })
    .children(
      renderMemoryCard(h, props),
      ...(quotaCard ? [quotaCard] : []),
      renderScheduledTasksCard(h, props)
    )
}
