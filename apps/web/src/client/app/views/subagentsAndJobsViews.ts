import { Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  ActivityGroup,
  formatElapsedSeconds
} from "@openagentsinc/ui/ai"
import { Button } from "@openagentsinc/ui/primitives"
import { Icon } from "@openagentsinc/ui/icons"
import { WorkingRow } from "@openagentsinc/ui/ai"
import { Textarea } from "@openagentsinc/ui/primitives"
import { MarkdownView } from "@openagentsinc/ui/primitives"
import {
  type AppBackgroundJobKind,
  type AppBackgroundJobState,
  type AppMessage,
  type AppModel,
  type AppSubagentState
} from "../schemas.ts"
import { AppMsg } from "../msg.ts"
import { formatLocalBytes } from "../helpers.ts"
import { clampRightPaneWidthPx, RIGHT_PANE_MIN_WIDTH_PX } from "../bridge.ts"
import { AttachRightPaneResize } from "../subscriptions.ts"
import { isAppQwen4InferenceVizEligible } from "../qwen4VizHelpers.ts"
import { renderQwen4VizPane } from "./qwen4VizPaneView.ts"

export const bareMessagesEquivalent = (
  a: ReadonlyArray<AppMessage>,
  b: ReadonlyArray<AppMessage>
): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!
    const right = b[i]!
    if (
      left.id !== right.id ||
      left.role !== right.role ||
      left.text !== right.text ||
      left.errorText !== right.errorText ||
      left.streaming !== right.streaming ||
      (left.stats !== undefined) !== (right.stats !== undefined) ||
      (left.stats?.tokPerSec ?? 0) !== (right.stats?.tokPerSec ?? 0) ||
      (left.stats?.ttftMs ?? 0) !== (right.stats?.ttftMs ?? 0) ||
      (left.attachments?.length ?? 0) !== (right.attachments?.length ?? 0) ||
      left.activity.length !== right.activity.length
    ) {
      return false
    }
    if (left.activity.length > 0) {
      const lTail = left.activity[left.activity.length - 1]!
      const rTail = right.activity[right.activity.length - 1]!
      if (
        lTail.kind !== rTail.kind ||
        lTail.running !== rTail.running ||
        (lTail.text ?? "") !== (rTail.text ?? "") ||
        (lTail.output ?? "") !== (rTail.output ?? "")
      ) {
        return false
      }
    }
  }
  return true
}

export const subagentWorktreeLeaf = (dir: string): string => {
  const clean = dir.trim().replace(/[\\/]+$/, "")
  if (clean.length === 0) return ""
  const parts = clean.split(/[\\/]/).filter((p) => p.length > 0)
  return parts[parts.length - 1] ?? ""
}

export const formatSubagentElapsed = (sub: AppSubagentState, nowMs: number): string => {
  if (sub.startedAtMs <= 0) return ""
  const end = sub.status === "running" ? Math.max(nowMs, sub.startedAtMs) : (sub.endedAtMs ?? sub.startedAtMs)
  const secs = Math.floor(Math.max(0, end - sub.startedAtMs) / 1000)
  if (secs < 1) return sub.status === "running" ? "0s" : ""
  return formatElapsedSeconds(secs)
}

export const formatSubagentStatusLabel = (sub: AppSubagentState): string => {
  if (sub.waitingPermission) return "Waiting for approval"
  switch (sub.status) {
    case "running":
      return "Running"
    case "completed":
      return "Done"
    case "failed":
      return "Failed"
    case "stopped":
      return "Stopped"
  }
}

export const renderSubagentGlyph = <Msg>(
  h: Html.H<Msg>,
  sub: AppSubagentState,
  size = 13
) => {
  if (sub.status === "running") {
    return Icon(h, { name: "loader", size, className: "oa-ai-spin" })
  }
  if (sub.status === "failed") {
    return Icon(h, { name: "alert-circle", size })
  }
  if (sub.status === "stopped") {
    return Icon(h, { name: "square", size: Math.max(10, size - 2) })
  }
  return Icon(h, { name: "check-circle", size })
}

export const renderSubagentsLiveStrip = (h: Html.H<AppMsg>, model: AppModel) => {
  if (model.subagents.length === 0) return null
  const nowMs = model.subagentClockMs > 0 ? model.subagentClockMs : Date.now()
  const runningCount = model.subagents.filter((s) => s.status === "running").length
  const failedCount = model.subagents.filter((s) => s.status === "failed").length
  const expanded =
    model.subagentsStripExpanded !== null ? model.subagentsStripExpanded : runningCount > 0

  const summaryText =
    runningCount > 0
      ? `${runningCount} of ${model.subagents.length} ${model.subagents.length === 1 ? "subagent" : "subagents"} running`
      : failedCount > 0
        ? `${model.subagents.length} ${model.subagents.length === 1 ? "subagent" : "subagents"} · ${failedCount} failed`
        : `${model.subagents.length} ${model.subagents.length === 1 ? "subagent" : "subagents"} completed`

  return h.section
    .key("app-subagents-strip")
    .class("oa-subagents-strip")
    .attrs({
      "data-testid": "app-subagents-strip",
      "data-running": runningCount > 0 ? "true" : "false",
      "data-expanded": expanded ? "true" : "false",
      "aria-label": "Subagents"
    })
    .children(
      h.div.class("oa-subagents-strip-head").children(
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "sm",
          className: "oa-subagents-strip-toggle",
          attrs: {
            "aria-expanded": String(expanded),
            "data-testid": "app-subagents-strip-toggle"
          },
          onClick: AppMsg.ToggledSubagentsStrip(),
          children: [
            h.span
              .class("oa-subagents-strip-icon")
              .attrs({ "aria-hidden": "true" })
              .children(
                runningCount > 0
                  ? Icon(h, { name: "loader", size: 13, className: "oa-ai-spin" })
                  : Icon(h, { name: "bot", size: 13 })
              ),
            h.span.class("oa-subagents-strip-title").children(summaryText),
            h.span
              .class("oa-subagents-strip-chevron")
              .attrs({ "data-open": expanded ? "true" : undefined, "aria-hidden": "true" })
              .children(Icon(h, { name: "chevron-right", size: 12 }))
          ]
        }),
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "xs",
          className: "oa-subagents-strip-inspect",
          attrs: {
            "data-testid": "app-subagents-strip-open-pane"
          },
          onClick: AppMsg.ToggledSubagentPane(),
          children: h.span(
            model.rightPaneMode === "subagent" && model.activeSubagentId !== null
              ? "Hide pane"
              : "Inspect"
          )
        })
      ),
      expanded
        ? h.div.class("oa-subagents-strip-list").children(
            ...model.subagents.map((sub) => {
              const isSelected =
                model.rightPaneMode === "subagent" && model.activeSubagentId === sub.id
              const wt = subagentWorktreeLeaf(sub.directory)
              const showWt = wt.length > 0 && sub.directory !== model.cwd
              const elapsed = formatSubagentElapsed(sub, nowMs)
              const stopping = model.subagentStoppingId === sub.id
              const liveAction = sub.waitingPermission
                ? "Waiting for approval"
                : sub.status === "running"
                  ? sub.currentAction || "Working…"
                  : sub.status === "failed"
                    ? sub.errorText || "Failed"
                    : sub.status === "stopped"
                      ? "Stopped"
                      : "Completed"

              return h.div
                .key(sub.id)
                .class("oa-subagent-card")
                .attrs({
                  "data-testid": `app-subagent-card-${sub.id}`,
                  "data-status": sub.status,
                  "data-selected": isSelected ? "true" : undefined
                })
                .children(
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "sm",
                    className: "oa-subagent-card-main",
                    attrs: {
                      "data-testid": `app-subagent-open-${sub.id}`
                    },
                    onClick: AppMsg.OpenedSubagent({ id: sub.id }),
                    children: [
                      h.span
                        .class("oa-subagent-card-glyph")
                        .attrs({
                          "data-status": sub.status,
                          "aria-hidden": "true"
                        })
                        .children(renderSubagentGlyph(h, sub, 13)),
                      h.div.class("oa-subagent-card-body").children(
                        h.div.class("oa-subagent-card-top").children(
                          h.span
                            .class("oa-subagent-card-name")
                            .attrs({ title: sub.description || sub.title })
                            .children(sub.description || sub.title),
                          sub.runtime
                            ? h.span
                                .class("oa-subagent-card-wt")
                                .attrs({ "data-testid": `app-subagent-card-runtime-${sub.id}` })
                                .children(sub.runtime)
                            : null,
                          showWt
                            ? h.span
                                .class("oa-subagent-card-wt")
                                .attrs({ title: sub.directory })
                                .children(wt)
                            : null
                        ),
                        h.div.class("oa-subagent-card-meta").children(
                          h.span
                            .class("oa-subagent-card-action")
                            .attrs({ title: liveAction })
                            .children(liveAction),
                          sub.toolCount > 0
                            ? h.span.class("oa-subagent-card-stat").children(
                                `${sub.toolCount} ${sub.toolCount === 1 ? "tool" : "tools"}`
                              )
                            : null,
                          elapsed.length > 0
                            ? h.span.class("oa-subagent-card-stat").children(elapsed)
                            : null
                        )
                      )
                    ]
                  }),
                  sub.status === "running"
                    ? Button(h, {
                        color: "danger",
                        variant: "ghost",
                        size: "xs",
                        uniform: true,
                        disabled: stopping,
                        className: "oa-subagent-card-stop",
                        attrs: {
                          title: "Stop subagent",
                          "aria-label": `Stop ${sub.description || sub.title}`,
                          "data-testid": `app-subagent-stop-${sub.id}`
                        },
                        onClick: AppMsg.RequestedStopSubagent({ id: sub.id }),
                        children: Icon(h, { name: "square", size: 10 })
                      })
                    : null
                )
            })
          )
        : null
    )
}

export const renderSubagentTranscriptPane = (
  h: Html.H<AppMsg>,
  model: AppModel,
  sub: AppSubagentState,
  showExpandAction: boolean
) => {
  const nowMs = model.subagentClockMs > 0 ? model.subagentClockMs : Date.now()
  const elapsed = formatSubagentElapsed(sub, nowMs)
  const wt = subagentWorktreeLeaf(sub.directory)
  const agentBadge =
    sub.agent.length > 0 ? sub.agent[0]!.toUpperCase() + sub.agent.slice(1) : "Subagent"
  const statusLabel = formatSubagentStatusLabel(sub)
  const stopping = model.subagentStoppingId === sub.id
  const canSendFollowUp = !model.subagentSubmitting && model.subagentDraft.trim().length > 0
  const durationMs =
    sub.startedAtMs > 0 && sub.endedAtMs !== null && sub.endedAtMs >= sub.startedAtMs
      ? sub.endedAtMs - sub.startedAtMs
      : undefined

  return h.div
    .key("app-subagent-pane")
    .class("oa-subagent-pane")
    .attrs({
      "data-testid": "app-subagent-pane",
      "data-status": sub.status,
      "aria-label": `Subagent ${sub.description || sub.title}`
    })
    .children(
      model.subagents.length > 1
        ? h.div
            .class("oa-subagent-tabs")
            .attrs({ "data-testid": "app-subagent-tabs", role: "tablist" })
            .children(
              ...model.subagents.map((item) => {
                const active = item.id === sub.id
                return Button(h, {
                  key: `tab-${item.id}`,
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  selected: active,
                  className: "oa-subagent-tab",
                  attrs: {
                    role: "tab",
                    "aria-selected": String(active),
                    "data-active": active ? "true" : undefined,
                    "data-status": item.status,
                    "data-testid": `app-subagent-tab-${item.id}`,
                    title: item.description || item.title
                  },
                  onClick: AppMsg.OpenedSubagent({ id: item.id }),
                  children: [
                    h.span
                      .class("oa-subagent-tab-glyph")
                      .attrs({ "data-status": item.status, "aria-hidden": "true" })
                      .children(renderSubagentGlyph(h, item, 11)),
                    h.span.class("oa-subagent-tab-label").children(item.description || item.title)
                  ]
                })
              })
            )
        : null,
      h.header.class("oa-subagent-pane-head").children(
        h.div.class("oa-subagent-pane-title-row").children(
          h.span
            .class("oa-subagent-pane-glyph")
            .attrs({ "data-status": sub.status, "aria-hidden": "true" })
            .children(renderSubagentGlyph(h, sub, 14)),
          h.div
            .class("oa-subagent-pane-title")
            .attrs({ title: sub.description || sub.title })
            .children(sub.description || sub.title),
          h.div.class("oa-subagent-pane-actions").children(
            sub.status === "running"
              ? Button(h, {
                  size: "xs",
                  variant: "outline",
                  color: "secondary",
                  disabled: stopping,
                  attrs: { "data-testid": "app-subagent-pane-stop" },
                  onClick: AppMsg.RequestedStopSubagent({ id: sub.id }),
                  children: [
                    Icon(h, { name: "square", size: 10 }),
                    h.span(stopping ? "Stopping…" : "Stop")
                  ]
                })
              : null,
            showExpandAction
              ? Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  uniform: true,
                  attrs: {
                    "aria-label": model.rightPaneExpanded
                      ? "Restore right pane width"
                      : "Expand right pane",
                    title: model.rightPaneExpanded ? "Restore width" : "Expand to 75%",
                    "data-expanded": model.rightPaneExpanded ? "true" : "false",
                    "data-testid": "app-right-pane-expand"
                  },
                  onClick: AppMsg.ToggledRightPaneExpanded(),
                  children: Icon(h, {
                    name: model.rightPaneExpanded ? "minimize-2" : "maximize-2",
                    size: 13
                  })
                })
              : null,
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              uniform: true,
              attrs: {
                "aria-label": "Close subagent pane",
                "data-testid": "app-subagent-pane-close"
              },
              onClick: AppMsg.ClosedSubagentPane(),
              children: Icon(h, { name: "x", size: 14 })
            })
          )
        ),
        h.div.class("oa-subagent-pane-meta").children(
          h.span
            .class("oa-subagent-badge")
            .attrs({ "data-status": sub.status })
            .children(statusLabel),
          h.span.class("oa-subagent-meta-chip").children(
            Icon(h, { name: "bot", size: 11 }),
            h.span(agentBadge)
          ),
          sub.runtime
            ? h.span
                .class("oa-subagent-meta-chip")
                .attrs({ "data-testid": "app-subagent-runtime-chip" })
                .children(h.span(sub.runtime))
            : null,
          wt.length > 0
            ? h.span
                .class("oa-subagent-meta-chip")
                .attrs({ title: sub.worktreePath || sub.directory })
                .children(Icon(h, { name: "git-branch", size: 11 }), h.span(wt))
            : null,
          sub.toolCount > 0
            ? h.span.class("oa-subagent-meta-text").children(
                `${sub.toolCount} ${sub.toolCount === 1 ? "tool" : "tools"}`
              )
            : null,
          sub.turns !== undefined && sub.turns > 0
            ? h.span.class("oa-subagent-meta-text").children(
                `${sub.turns} ${sub.turns === 1 ? "turn" : "turns"}`
              )
            : null,
          sub.costUsd !== undefined && sub.costUsd > 0
            ? h.span
                .class("oa-subagent-meta-text")
                .attrs({ "data-testid": "app-subagent-cost" })
                .children(`$${sub.costUsd.toFixed(4)}`)
            : null,
          elapsed.length > 0
            ? h.span.class("oa-subagent-meta-text").children(elapsed)
            : null
        )
      ),
      h.div
        .key(`sub-scroll-${sub.id}`)
        .class("oa-subagent-pane-scroll")
        .attrs({ "data-testid": "app-subagent-scroll" })
        .children(
          sub.prompt.trim().length > 0
            ? h.div
                .class("oa-subagent-prompt-bubble")
                .attrs({ "data-testid": "app-subagent-prompt" })
                .children(sub.prompt)
            : null,
          sub.activity.length > 0
            ? ActivityGroup(h, {
                key: `sub-act-${sub.id}`,
                props: {
                  items: [...sub.activity],
                  streaming: sub.status === "running",
                  defaultOpen: true,
                  openableSubagents: true,
                  ...(durationMs !== undefined ? { durationMs } : {})
                },
                onEmit: {
                  SelectedSubagent: ({ id }) => AppMsg.OpenedSubagent({ id }),
                  StopSubagent: ({ id }) => AppMsg.RequestedStopSubagent({ id })
                }
              })
            : null,
          sub.reply.trim().length > 0
            ? h.div
                .key(`sub-reply-${sub.id}`)
                .attrs({ "data-testid": "app-subagent-reply" })
                .children(
                  MarkdownView(h, {
                    content: sub.reply,
                    className: "oa-app-reply",
                    streaming: sub.status === "running"
                  })
                )
            : null,
          sub.errorText.trim().length > 0
            ? h.div
                .class("oa-app-error")
                .attrs({ "data-testid": "app-subagent-error" })
                .children(sub.errorText)
            : null,
          sub.status === "running"
            ? WorkingRow(h, { label: sub.currentAction || "Working…" })
            : sub.status === "stopped"
              ? h.div.class("oa-subagent-stopped-note").children("Subagent stopped.")
              : sub.activity.length === 0 && sub.reply.trim().length === 0 && sub.errorText.trim().length === 0
                ? h.div.class("oa-subagent-stopped-note").children("No activity recorded yet.")
                : null
        ),
      h.form
        .class("oa-subagent-composer")
        .attrs({ "data-testid": "app-subagent-composer" })
        .on("submit", () => AppMsg.SubmittedSubagentMessage(), { preventDefault: true })
        .children(
          Textarea(h, {
            value: model.subagentDraft,
            placeholder:
              sub.status === "running"
                ? "Steer this subagent…"
                : "Send a follow-up to this subagent…",
            rows: 1,
            maxRows: 4,
            autoResize: true,
            variant: "outline",
            attrs: {
              "aria-label": "Message subagent",
              "data-testid": "app-subagent-input"
            },
            onInput: (value): AppMsg => AppMsg.SubagentDraftChanged({ value }),
            onKeyDown: (evt): AppMsg | undefined => {
              if (evt.key === "Enter" && !evt.shift && !evt.composing) {
                return AppMsg.SubmittedSubagentMessage()
              }
              return undefined
            }
          }),
          Button(h, {
            type: "submit",
            color: "primary",
            variant: "solid",
            size: "xs",
            pill: true,
            uniform: true,
            disabled: !canSendFollowUp,
            attrs: {
              "aria-label": "Send message to subagent",
              "data-testid": "app-subagent-send"
            },
            children: Icon(h, { name: "arrow-up", size: 13 })
          })
        )
    )
}

export const formatBackgroundJobElapsed = (job: AppBackgroundJobState, nowMs: number): string => {
  if (job.startedAtMs <= 0) return ""
  const end =
    job.status === "running"
      ? Math.max(nowMs, job.startedAtMs)
      : (job.endedAtMs ?? job.startedAtMs)
  const secs = Math.floor(Math.max(0, end - job.startedAtMs) / 1000)
  if (secs < 1) return job.status === "running" ? "0s" : ""
  return formatElapsedSeconds(secs)
}

export const formatBackgroundJobKindLabel = (kind: AppBackgroundJobKind): string => {
  switch (kind) {
    case "shell":
      return "Shell"
    case "image":
      return "Image"
    case "video":
      return "Video"
    case "codemode":
      return "Code"
  }
}

export const formatBackgroundJobStatusLabel = (job: AppBackgroundJobState): string => {
  switch (job.status) {
    case "running":
      return "Running"
    case "completed":
      return job.exitCode !== null && job.exitCode !== 0 ? `Exit ${job.exitCode}` : "Done"
    case "failed":
      return job.exitCode !== null ? `Failed (exit ${job.exitCode})` : "Failed"
    case "stopped":
      return job.signal.length > 0 ? `Stopped (${job.signal})` : "Stopped"
  }
}

export const renderBackgroundJobKindIcon = <Msg>(
  h: Html.H<Msg>,
  kind: AppBackgroundJobKind,
  size = 11
) => {
  switch (kind) {
    case "shell":
      return Icon(h, { name: "terminal", size })
    case "image":
      return Icon(h, { name: "image", size })
    case "video":
      return Icon(h, { name: "camera", size })
    case "codemode":
      return Icon(h, { name: "code", size })
  }
}

export const renderBackgroundJobGlyph = <Msg>(
  h: Html.H<Msg>,
  job: AppBackgroundJobState,
  size = 13
) => {
  if (job.status === "running") {
    return Icon(h, { name: "loader", size, className: "oa-ai-spin" })
  }
  if (job.status === "failed") {
    return Icon(h, { name: "alert-circle", size })
  }
  if (job.status === "stopped") {
    return Icon(h, { name: "square", size: Math.max(10, size - 2) })
  }
  return Icon(h, { name: "check-circle", size })
}

export const renderBackgroundJobsLiveStrip = (h: Html.H<AppMsg>, model: AppModel) => {
  if (model.jobs.length === 0) return null
  const nowMs = model.subagentClockMs > 0 ? model.subagentClockMs : Date.now()
  const runningCount = model.jobs.filter((j) => j.status === "running").length
  if (runningCount === 0 && model.jobsStripExpanded !== true) return null
  const failedCount = model.jobs.filter((j) => j.status === "failed").length
  const expanded =
    model.jobsStripExpanded !== null ? model.jobsStripExpanded : runningCount > 0

  const summaryText =
    runningCount > 0
      ? runningCount === model.jobs.length
        ? `${runningCount} background ${runningCount === 1 ? "job" : "jobs"} running`
        : `${runningCount} of ${model.jobs.length} background jobs running`
      : failedCount > 0
        ? `${model.jobs.length} background ${model.jobs.length === 1 ? "job" : "jobs"} · ${failedCount} failed`
        : `${model.jobs.length} background ${model.jobs.length === 1 ? "job" : "jobs"} completed`

  return h.section
    .key("app-jobs-strip")
    .class("oa-subagents-strip oa-jobs-strip")
    .attrs({
      "data-testid": "app-jobs-strip",
      "data-running": runningCount > 0 ? "true" : "false",
      "data-expanded": expanded ? "true" : "false",
      "aria-label": "Background jobs"
    })
    .children(
      h.div.class("oa-subagents-strip-head").children(
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "sm",
          className: "oa-subagents-strip-toggle",
          attrs: {
            "aria-expanded": String(expanded),
            "data-testid": "app-jobs-strip-toggle"
          },
          onClick: AppMsg.ToggledJobsStrip(),
          children: [
            h.span
              .class("oa-subagents-strip-icon")
              .attrs({ "aria-hidden": "true" })
              .children(
                runningCount > 0
                  ? Icon(h, { name: "loader", size: 13, className: "oa-ai-spin" })
                  : Icon(h, { name: "terminal", size: 13 })
              ),
            h.span.class("oa-subagents-strip-title").children(summaryText),
            h.span
              .class("oa-subagents-strip-chevron")
              .attrs({ "data-open": expanded ? "true" : undefined, "aria-hidden": "true" })
              .children(Icon(h, { name: "chevron-right", size: 12 }))
          ]
        }),
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "xs",
          className: "oa-subagents-strip-inspect",
          attrs: {
            "data-testid": "app-jobs-strip-open-pane"
          },
          onClick: AppMsg.ToggledJobPane(),
          children: h.span(
            model.rightPaneMode === "jobs" && model.activeJobId !== null
              ? "Hide output"
              : "Live output"
          )
        })
      ),
      expanded
        ? h.div.class("oa-subagents-strip-list").children(
            ...model.jobs.map((job) => {
              const isSelected =
                model.rightPaneMode === "jobs" && model.activeJobId === job.id
              const cwdLeaf = subagentWorktreeLeaf(job.cwd)
              const showCwd =
                model.cwd.trim().length > 0 && cwdLeaf.length > 0 && job.cwd !== model.cwd
              const elapsed = formatBackgroundJobElapsed(job, nowMs)
              const stopping = model.jobStoppingId === job.id
              const previewText =
                job.outputPreview.trim().length > 0
                  ? job.outputPreview.trim()
                  : job.status === "running"
                    ? "Running in background…"
                    : formatBackgroundJobStatusLabel(job)
              const displayTitle = job.title || job.command || "Background job"

              return h.div
                .key(job.id)
                .class("oa-subagent-card oa-job-card")
                .attrs({
                  "data-testid": `app-job-card-${job.id}`,
                  "data-status": job.status,
                  "data-job-kind": job.kind,
                  "data-selected": isSelected ? "true" : undefined
                })
                .children(
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "sm",
                    className: "oa-subagent-card-main",
                    attrs: {
                      "data-testid": `app-job-open-${job.id}`
                    },
                    onClick: AppMsg.OpenedJob({ id: job.id }),
                    children: [
                      h.span
                        .class("oa-subagent-card-glyph")
                        .attrs({
                          "data-status": job.status,
                          "aria-hidden": "true"
                        })
                        .children(renderBackgroundJobGlyph(h, job, 13)),
                      h.div.class("oa-subagent-card-body").children(
                        h.div.class("oa-subagent-card-top").children(
                          h.span
                            .class("oa-subagent-card-name oa-job-card-name")
                            .attrs({ title: job.command || displayTitle })
                            .children(displayTitle),
                          h.span
                            .class("oa-subagent-card-wt oa-job-card-chip oa-job-card-kind")
                            .children(formatBackgroundJobKindLabel(job.kind)),
                          job.pid !== null && job.status === "running"
                            ? h.span
                                .class("oa-subagent-card-wt oa-job-card-chip")
                                .attrs({ title: `Process ID ${job.pid}` })
                                .children(`PID ${job.pid}`)
                            : null,
                          showCwd
                            ? h.span
                                .class("oa-subagent-card-wt")
                                .attrs({ title: job.cwd })
                                .children(cwdLeaf)
                            : null
                        ),
                        h.div.class("oa-subagent-card-meta").children(
                          h.span
                            .class("oa-subagent-card-action")
                            .attrs({ title: previewText })
                            .children(previewText),
                          job.status !== "running" && job.exitCode !== null
                            ? h.span
                                .class("oa-subagent-card-stat")
                                .attrs({ "data-exit": String(job.exitCode) })
                                .children(`exit ${job.exitCode}`)
                            : null,
                          elapsed.length > 0
                            ? h.span.class("oa-subagent-card-stat").children(elapsed)
                            : null
                        )
                      )
                    ]
                  }),
                  job.status === "running"
                    ? Button(h, {
                        color: "danger",
                        variant: "ghost",
                        size: "xs",
                        uniform: true,
                        disabled: stopping,
                        className: "oa-subagent-card-stop",
                        attrs: {
                          title: "Stop background job",
                          "aria-label": `Stop ${displayTitle}`,
                          "data-testid": `app-job-stop-${job.id}`
                        },
                        onClick: AppMsg.RequestedStopJob({ id: job.id }),
                        children: Icon(h, { name: "square", size: 10 })
                      })
                    : null
                )
            })
          )
        : null
    )
}

export const renderBackgroundJobPane = (
  h: Html.H<AppMsg>,
  model: AppModel,
  job: AppBackgroundJobState,
  showExpandAction: boolean
) => {
  const nowMs = model.subagentClockMs > 0 ? model.subagentClockMs : Date.now()
  const elapsed = formatBackgroundJobElapsed(job, nowMs)
  const cwdLeaf = subagentWorktreeLeaf(job.cwd)
  const statusLabel = formatBackgroundJobStatusLabel(job)
  const stopping = model.jobStoppingId === job.id
  const refreshing = model.jobLoadingId === job.id
  const displayTitle = job.title || job.command || "Background job"
  const outputBody =
    job.output.length > 0
      ? job.output
      : job.outputPreview.length > 0
        ? job.outputPreview
        : ""

  return h.div
    .key("app-job-pane")
    .class("oa-subagent-pane oa-job-pane")
    .attrs({
      "data-testid": "app-job-pane",
      "data-status": job.status,
      "data-job-kind": job.kind,
      "aria-label": `Background job ${displayTitle}`
    })
    .children(
      model.jobs.length > 1
        ? h.div
            .class("oa-subagent-tabs")
            .attrs({ "data-testid": "app-job-tabs", role: "tablist" })
            .children(
              ...model.jobs.map((item) => {
                const active = item.id === job.id
                const tabLabel = item.title || item.command || "Job"
                return Button(h, {
                  key: `job-tab-${item.id}`,
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  selected: active,
                  className: "oa-subagent-tab",
                  attrs: {
                    role: "tab",
                    "aria-selected": String(active),
                    "data-active": active ? "true" : undefined,
                    "data-status": item.status,
                    "data-testid": `app-job-tab-${item.id}`,
                    title: item.command || tabLabel
                  },
                  onClick: AppMsg.OpenedJob({ id: item.id }),
                  children: [
                    h.span
                      .class("oa-subagent-tab-glyph")
                      .attrs({ "data-status": item.status, "aria-hidden": "true" })
                      .children(renderBackgroundJobGlyph(h, item, 11)),
                    h.span.class("oa-subagent-tab-label").children(tabLabel)
                  ]
                })
              })
            )
        : null,
      h.header.class("oa-subagent-pane-head").children(
        h.div.class("oa-subagent-pane-title-row").children(
          h.span
            .class("oa-subagent-pane-glyph")
            .attrs({ "data-status": job.status, "aria-hidden": "true" })
            .children(renderBackgroundJobGlyph(h, job, 14)),
          h.div
            .class("oa-subagent-pane-title")
            .attrs({ title: job.command || displayTitle })
            .children(displayTitle),
          h.div.class("oa-subagent-pane-actions").children(
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              uniform: true,
              disabled: refreshing,
              attrs: {
                "aria-label": "Refresh job output",
                title: "Refresh live output",
                "data-testid": "app-job-pane-refresh"
              },
              onClick: AppMsg.RefreshedJobDetail({ id: job.id }),
              children: Icon(h, {
                name: "refresh",
                size: 12,
                ...(refreshing ? { className: "oa-ai-spin" } : {})
              })
            }),
            job.status === "running"
              ? Button(h, {
                  size: "xs",
                  variant: "outline",
                  color: "secondary",
                  disabled: stopping,
                  attrs: { "data-testid": "app-job-pane-stop" },
                  onClick: AppMsg.RequestedStopJob({ id: job.id }),
                  children: [
                    Icon(h, { name: "square", size: 10 }),
                    h.span(stopping ? "Stopping…" : "Stop")
                  ]
                })
              : null,
            showExpandAction
              ? Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  uniform: true,
                  attrs: {
                    "aria-label": model.rightPaneExpanded
                      ? "Restore right pane width"
                      : "Expand right pane",
                    title: model.rightPaneExpanded ? "Restore width" : "Expand to 75%",
                    "data-expanded": model.rightPaneExpanded ? "true" : "false",
                    "data-testid": "app-right-pane-expand"
                  },
                  onClick: AppMsg.ToggledRightPaneExpanded(),
                  children: Icon(h, {
                    name: model.rightPaneExpanded ? "minimize-2" : "maximize-2",
                    size: 13
                  })
                })
              : null,
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              uniform: true,
              attrs: {
                "aria-label": "Close background jobs pane",
                "data-testid": "app-job-pane-close"
              },
              onClick: AppMsg.ClosedJobPane(),
              children: Icon(h, { name: "x", size: 14 })
            })
          )
        ),
        h.div.class("oa-subagent-pane-meta").children(
          h.span
            .class("oa-subagent-badge")
            .attrs({ "data-status": job.status })
            .children(statusLabel),
          h.span.class("oa-subagent-meta-chip").children(
            renderBackgroundJobKindIcon(h, job.kind, 11),
            h.span(formatBackgroundJobKindLabel(job.kind))
          ),
          job.pid !== null
            ? h.span
                .class("oa-subagent-meta-chip")
                .attrs({ title: `Process ID ${job.pid}` })
                .children(`PID ${job.pid}`)
            : null,
          cwdLeaf.length > 0
            ? h.span
                .class("oa-subagent-meta-chip")
                .attrs({ title: job.cwd })
                .children(Icon(h, { name: "folder", size: 11 }), h.span(cwdLeaf))
            : null,
          elapsed.length > 0
            ? h.span.class("oa-subagent-meta-text").children(elapsed)
            : null
        )
      ),
      h.div.class("oa-job-pane-body").children(
        job.command.trim().length > 0
          ? h.div
              .class("oa-job-command-block")
              .attrs({ "data-testid": "app-job-command" })
              .children(
                h.span.class("oa-job-command-prompt").children("$"),
                h.code.class("oa-job-command-code").children(job.command)
              )
          : null,
        job.path.trim().length > 0
          ? h.div.class("oa-job-asset-row").children(
              h.span.class("oa-job-asset-label").children("Output"),
              h.code.class("oa-job-asset-path").children(job.path),
              job.model.trim().length > 0
                ? h.span.class("oa-subagent-meta-chip").children(job.model)
                : null
            )
          : null,
        job.outputTruncated
          ? h.div
              .class("oa-job-truncated-note")
              .attrs({ "data-testid": "app-job-truncated" })
              .children(
                `Showing latest tail (${formatLocalBytes(job.outputBytes)} total)`
              )
          : null,
        h.div
          .key(`job-scroll-${job.id}`)
          .class("oa-job-output-scroll")
          .attrs({ "data-testid": "app-job-scroll" })
          .children(
            outputBody.length > 0
              ? h.pre
                  .class("oa-job-output-pre")
                  .attrs({ "data-testid": "app-job-output" })
                  .children(outputBody)
              : h.div
                  .class("oa-job-output-empty")
                  .attrs({ "data-testid": "app-job-output-empty" })
                  .children(
                    refreshing && !job.detailLoaded
                      ? "Loading output…"
                      : job.status === "running"
                        ? "Waiting for output…"
                        : "No output captured."
                  )
          )
      ),
      h.footer.class("oa-job-pane-foot").children(
        h.span.class("oa-job-pane-foot-live").children(
          job.status === "running"
            ? "Live · auto-refreshing every 2s"
            : job.exitCode !== null
              ? `Exited with code ${job.exitCode}`
              : statusLabel
        ),
        h.div.class("oa-job-pane-foot-right").children(
          job.outputBytes > 0
            ? h.span.class("oa-job-pane-foot-bytes").children(formatLocalBytes(job.outputBytes))
            : null,
          job.outputPath.length > 0
            ? h.span
                .class("oa-job-pane-foot-path")
                .attrs({ title: job.outputPath })
                .children(subagentWorktreeLeaf(job.outputPath))
            : null
        )
      )
    )
}

export const renderRightSplitPane = (
  h: Html.H<AppMsg>,
  model: AppModel,
  opts: {
    readonly effectiveMode: "subagent" | "jobs" | "qwen4_inference"
    readonly activeSubagent: AppSubagentState | null
    readonly activeJob: AppBackgroundJobState | null
  }
) => {
  const { activeJob, activeSubagent, effectiveMode } = opts
  const viewportW = typeof window !== "undefined" ? window.innerWidth : 0
  const clampedWidthPx = clampRightPaneWidthPx(model.rightPaneWidthPx, viewportW)
  const paneStyle = model.rightPaneExpanded
    ? { flexBasis: "75%", width: "75%", maxWidth: "75%" }
    : { flexBasis: `${clampedWidthPx}px`, width: `${clampedWidthPx}px` }
  const hasJobs = model.jobs.length > 0
  const hasSubagents = model.subagents.length > 0
  const hasQwen4Viz = isAppQwen4InferenceVizEligible(model)
  const availableModesCount =
    (hasQwen4Viz ? 1 : 0) + (hasJobs ? 1 : 0) + (hasSubagents ? 1 : 0)
  const showModeStrip = availableModesCount >= 2

  const expandButton = Button(h, {
    key: "app-right-pane-expand",
    size: "xs",
    variant: "ghost",
    color: "secondary",
    uniform: true,
    className: "oa-right-pane-strip-btn",
    attrs: {
      "aria-label": model.rightPaneExpanded ? "Restore right pane width" : "Expand right pane",
      title: model.rightPaneExpanded ? "Restore width" : "Expand to 75%",
      "data-expanded": model.rightPaneExpanded ? "true" : "false",
      "data-testid": "app-right-pane-expand"
    },
    onClick: AppMsg.ToggledRightPaneExpanded(),
    children: Icon(h, {
      name: model.rightPaneExpanded ? "minimize-2" : "maximize-2",
      size: 12
    })
  })

  return h.aside
    .key("app-right-pane")
    .class("oa-right-pane")
    .style(paneStyle)
    .attrs({
      "data-testid": "app-right-pane",
      "data-pane-mode": effectiveMode,
      "data-expanded": model.rightPaneExpanded ? "true" : "false",
      "data-width-px": String(clampedWidthPx),
      "aria-label":
        effectiveMode === "qwen4_inference"
          ? "Qwen4 3D Inference Visualizer"
          : effectiveMode === "jobs"
            ? "Background jobs"
            : "Subagent transcript"
    })
    .children(
      h.div
        .key("app-right-pane-splitter")
        .class("oa-right-pane-splitter")
        .attrs({
          role: "separator",
          "aria-orientation": "vertical",
          "aria-label": "Resize right pane",
          "aria-valuemin": String(RIGHT_PANE_MIN_WIDTH_PX),
          "aria-valuenow": String(clampedWidthPx),
          tabindex: "0",
          "data-width-px": String(clampedWidthPx),
          "data-testid": "app-right-pane-splitter"
        })
        .onMount(
          AttachRightPaneResize({}).pipe(
            Mount.map(({ commit, widthPx }) => AppMsg.RightPaneResized({ widthPx, commit }))
          )
        ),
      showModeStrip
        ? h.div
            .key("app-right-pane-mode-strip")
            .class("oa-right-pane-mode-strip")
            .attrs({
              "data-testid": "app-right-pane-mode-strip",
              role: "tablist",
              "aria-label": "Right pane mode"
            })
            .children(
              h.div.class("oa-right-pane-mode-tabs").children(
                hasQwen4Viz
                  ? Button(h, {
                      key: "right-pane-tab-qwen4",
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      selected: effectiveMode === "qwen4_inference",
                      className: "oa-right-pane-mode-tab",
                      attrs: {
                        role: "tab",
                        "aria-selected": String(effectiveMode === "qwen4_inference"),
                        "data-active": effectiveMode === "qwen4_inference" ? "true" : undefined,
                        "data-testid": "app-right-pane-tab-qwen4"
                      },
                      onClick: AppMsg.SwitchedRightPaneMode({ mode: "qwen4_inference" }),
                      children: [Icon(h, { name: "box", size: 11 }), h.span("3D Qwen4")]
                    })
                  : null,
                hasJobs
                  ? Button(h, {
                      key: "right-pane-tab-jobs",
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      selected: effectiveMode === "jobs",
                      className: "oa-right-pane-mode-tab",
                      attrs: {
                        role: "tab",
                        "aria-selected": String(effectiveMode === "jobs"),
                        "data-active": effectiveMode === "jobs" ? "true" : undefined,
                        "data-testid": "app-right-pane-tab-jobs"
                      },
                      onClick: AppMsg.SwitchedRightPaneMode({ mode: "jobs" }),
                      children: [
                        Icon(h, { name: "terminal", size: 11 }),
                        h.span(`Jobs (${model.jobs.length})`)
                      ]
                    })
                  : null,
                hasSubagents
                  ? Button(h, {
                      key: "right-pane-tab-subagent",
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      selected: effectiveMode === "subagent",
                      className: "oa-right-pane-mode-tab",
                      attrs: {
                        role: "tab",
                        "aria-selected": String(effectiveMode === "subagent"),
                        "data-active": effectiveMode === "subagent" ? "true" : undefined,
                        "data-testid": "app-right-pane-tab-subagent"
                      },
                      onClick: AppMsg.SwitchedRightPaneMode({ mode: "subagent" }),
                      children: [
                        Icon(h, { name: "bot", size: 11 }),
                        h.span(`Subagents (${model.subagents.length})`)
                      ]
                    })
                  : null
              ),
              h.div.class("oa-right-pane-strip-actions").children(expandButton)
            )
        : null,
      effectiveMode === "qwen4_inference"
        ? renderQwen4VizPane(h, model, !showModeStrip)
        : effectiveMode === "jobs" && activeJob !== null
          ? renderBackgroundJobPane(h, model, activeJob, !showModeStrip)
          : activeSubagent !== null
            ? renderSubagentTranscriptPane(h, model, activeSubagent, !showModeStrip)
            : null
    )
}
