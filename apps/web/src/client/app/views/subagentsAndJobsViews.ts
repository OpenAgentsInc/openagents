import { Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import { formatElapsedSeconds } from "@openagentsinc/ui/ai"
import {
  type AppBackgroundJobState,
  type AppMessage,
  type AppModel,
  type AppSubagentState
} from "../schemas.ts"
import { AppMsg } from "../msg.ts"
import { clampRightPaneWidthPx, RIGHT_PANE_MIN_WIDTH_PX } from "../bridge.ts"
import { AttachRightPaneResize } from "../subscriptions.ts"
import { renderQwen4VizPane } from "./qwen4VizPaneView.ts"
import { renderSurgeryStudioPane } from "./surgeryStudioPaneView.ts"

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

export const formatSubagentElapsed = (sub: AppSubagentState, nowMs: number): string => {
  if (sub.startedAtMs <= 0) return ""
  const end =
    sub.status === "running" ? Math.max(nowMs, sub.startedAtMs) : (sub.endedAtMs ?? sub.startedAtMs)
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

/** Explicit `/viz` debug pane host for the Qwen4 3D inference visualizer. */
export const renderQwen4DebugRightPane = (h: Html.H<AppMsg>, model: AppModel) => {
  const viewportW = typeof window !== "undefined" ? window.innerWidth : 0
  const clampedWidthPx = clampRightPaneWidthPx(model.rightPaneWidthPx, viewportW)
  const paneStyle = model.rightPaneExpanded
    ? { flexBasis: "75%", width: "75%", maxWidth: "75%" }
    : { flexBasis: `${clampedWidthPx}px`, width: `${clampedWidthPx}px` }

  return h.aside
    .key("app-right-pane")
    .class("oa-right-pane")
    .style(paneStyle)
    .attrs({
      "data-testid": "app-right-pane",
      "data-pane-mode": "qwen4_inference",
      "data-expanded": model.rightPaneExpanded ? "true" : "false",
      "data-width-px": String(clampedWidthPx),
      "aria-label": "Qwen4 3D Inference Visualizer"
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
      renderQwen4VizPane(h, model, true)
    )
}

/** Right-pane split host for the 5-mode Behavioral Surgery 3D Studio. */
export const renderSurgeryStudioRightPane = (h: Html.H<AppMsg>, model: AppModel) => {
  const viewportW = typeof window !== "undefined" ? window.innerWidth : 0
  const clampedWidthPx = clampRightPaneWidthPx(model.rightPaneWidthPx, viewportW)
  const paneStyle = model.rightPaneExpanded
    ? { flexBasis: "75%", width: "75%", maxWidth: "75%" }
    : { flexBasis: `${clampedWidthPx}px`, width: `${clampedWidthPx}px` }

  return h.aside
    .key("app-right-pane")
    .class("oa-right-pane")
    .style(paneStyle)
    .attrs({
      "data-testid": "app-right-pane",
      "data-pane-mode": "surgery_studio",
      "data-expanded": model.rightPaneExpanded ? "true" : "false",
      "data-width-px": String(clampedWidthPx),
      "aria-label": "Behavioral Surgery 3D Studio"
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
      renderSurgeryStudioPane(h, model, true)
    )
}
