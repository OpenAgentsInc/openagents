import { Subscription } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Queue, Stream } from "effect"
import { ActivityGroup, WorkingRow } from "@openagentsinc/ui/ai"
import { Icon } from "@openagentsinc/ui/icons"
import { Button, MarkdownView, Textarea } from "@openagentsinc/ui/primitives"
import {
  ActiveSurgicalLoraSection,
  RsiChatInfoSection,
  sanitizeRsiActionHref
} from "@openagentsinc/ui/rsi"
import {
  ChatInfoSidebar,
  type ChatInfoConnectorItem,
  type ChatInfoFileItem,
  type ChatInfoInlinePreview,
  type ChatInfoWorkItem
} from "@openagentsinc/ui/workbench"
import {
  deriveConversationRsiLoopSnapshot,
  getRsiClientLoopOverride
} from "../../components/rsiSidebarBridge.ts"
import { inferOutputFileKind } from "../../components/ThreadRightSidebar.ts"
import { fetchIdeWorkspaceDiff } from "../../services/IdeWorkspace.ts"
import { isElectronLocalModelHost } from "../bridge.ts"
import { formatLocalBytes, isNarrowViewport } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import {
  isAppInteractiveAuth,
  type AppBackgroundJobState,
  type AppMessage,
  type AppModel,
  type AppSubagentState
} from "../schemas.ts"
import {
  formatBackgroundJobElapsed,
  formatBackgroundJobStatusLabel,
  formatSubagentElapsed,
  formatSubagentStatusLabel
} from "./subagentsAndJobsViews.ts"

const baseNameOf = (rawPath: string): string => {
  const cleaned = rawPath.trim().replace(/[\\/]+$/, "")
  const parts = cleaned.split(/[\\/]/).filter((p) => p.length > 0)
  return parts.length > 0 ? parts[parts.length - 1]! : cleaned
}

const extractAppMessageOutputs = (
  messages: ReadonlyArray<AppMessage>
): ReadonlyArray<{
  readonly id: string
  readonly name: string
  readonly path: string
  readonly kind: "image" | "video" | "code" | "doc" | "file"
}> => {
  const seen = new Set<string>()
  const out: Array<{
    readonly id: string
    readonly name: string
    readonly path: string
    readonly kind: "image" | "video" | "code" | "doc" | "file"
  }> = []
  const push = (
    rawPath: string,
    explicitKind?: "image" | "video" | "code" | "doc" | "file"
  ) => {
    const trimmed = rawPath.trim()
    if (trimmed.length === 0 || trimmed.length > 260) return
    const name = baseNameOf(trimmed)
    if (name.length === 0 || name.startsWith(".")) return
    const key = name.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push({
      id: `app-msg-out-${key}`,
      name,
      path: trimmed,
      kind: explicitKind ?? inferOutputFileKind(trimmed)
    })
  }

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!
    if (msg.attachments) {
      for (const att of msg.attachments) {
        if (att.name) push(att.name, "image")
      }
    }
    for (const act of msg.activity) {
      if (act.path && act.path.includes(".") && (act.kind === "command" || act.kind === "view")) {
        push(act.path)
      }
    }
    if (out.length >= 20) break
  }
  return out
}

export const appChatInfoDiffKey = (model: AppModel): string | null =>
  isAppInteractiveAuth(model.authState) &&
  model.activeView === "chat" &&
  model.chatInfoOpen &&
  !model.focusMode &&
  model.cwd.trim().length > 0
    ? `${model.cwd}:${model.messages.length}:${model.streaming ? 1 : 0}`
    : null

export const makeAppChatInfoDiffSubscription = (key: string) =>
  Subscription.make(
    `openagents/AppChatInfoDiff:${key}`,
    Stream.callback<AppMsg>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let live = true
          void fetchIdeWorkspaceDiff()
            .then((diff) => {
              if (!live) return
              Queue.offerUnsafe(
                queue,
                AppMsg.ChatInfoDiffLoaded({
                  branch: diff.isGitRepo && diff.branch.trim().length > 0 ? diff.branch.trim() : null,
                  files: diff.files.map((f) => ({
                    path: f.path,
                    additions: f.additions,
                    deletions: f.deletions,
                    patch: f.patch ?? null
                  }))
                })
              )
            })
            .catch(() => {
              if (!live) return
              Queue.offerUnsafe(queue, AppMsg.ChatInfoDiffLoaded({ branch: null, files: [] }))
            })
          return () => {
            live = false
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

const renderInlineSubagentDetail = (
  h: Html.H<AppMsg>,
  model: AppModel,
  sub: AppSubagentState
) => {
  const canSendFollowUp = !model.subagentSubmitting && model.subagentDraft.trim().length > 0
  const durationMs =
    sub.startedAtMs > 0 && sub.endedAtMs !== null && sub.endedAtMs >= sub.startedAtMs
      ? sub.endedAtMs - sub.startedAtMs
      : undefined

  return h.div
    .class("oa-chat-info-inline-subagent")
    .attrs({ "data-testid": "app-subagent-pane", "data-status": sub.status })
    .children(
      h.div
        .class("oa-chat-info-inline-scroll")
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
            ? WorkingRow(h, { label: sub.currentAction || "Working" })
            : sub.status === "stopped"
              ? h.div.class("oa-chat-info-muted").children("Stopped.")
              : sub.activity.length === 0 &&
                  sub.reply.trim().length === 0 &&
                  sub.errorText.trim().length === 0
                ? h.div.class("oa-chat-info-muted").children("No activity.")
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
              sub.status === "running" ? "Steer subagent…" : "Follow up with subagent…",
            rows: 1,
            maxRows: 3,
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
            loading: model.subagentSubmitting,
            attrs: {
              "aria-label": "Send message to subagent",
              "data-testid": "app-subagent-send"
            },
            children: Icon(h, { name: "arrow-up", size: 14 })
          })
        )
    )
}

const renderInlineJobDetail = (
  h: Html.H<AppMsg>,
  model: AppModel,
  job: AppBackgroundJobState
) => {
  const refreshing = model.jobLoadingId === job.id
  const outputBody =
    job.output.length > 0
      ? job.output
      : job.outputPreview.length > 0
        ? job.outputPreview
        : ""

  return h.div
    .class("oa-chat-info-inline-job")
    .attrs({ "data-testid": "app-job-pane", "data-status": job.status })
    .children(
      h.div.class("oa-chat-info-row").children(
        h.span.class("oa-chat-info-muted").children(formatBackgroundJobStatusLabel(job)),
        Button(h, {
          size: "2xs",
          variant: "ghost",
          color: "secondary",
          uniform: true,
          disabled: refreshing,
          loading: refreshing,
          attrs: {
            "aria-label": "Refresh job output",
            title: "Refresh live output",
            "data-testid": "app-job-pane-refresh"
          },
          onClick: AppMsg.RefreshedJobDetail({ id: job.id }),
          children: Icon(h, { name: "refresh", size: 14 })
        })
      ),
      job.command.trim().length > 0
        ? h.div
            .class("oa-job-command-block")
            .attrs({ "data-testid": "app-job-command" })
            .children(
              h.span.class("oa-job-command-prompt").children("$"),
              h.code.class("oa-job-command-code").children(job.command)
            )
        : null,
      job.outputTruncated
        ? h.div
            .class("oa-chat-info-muted")
            .attrs({ "data-testid": "app-job-truncated" })
            .children(`Showing latest tail (${formatLocalBytes(job.outputBytes)} total)`)
        : null,
      h.div
        .key(`job-scroll-${job.id}`)
        .class("oa-chat-info-inline-scroll")
        .attrs({ "data-testid": "app-job-scroll" })
        .children(
          outputBody.length > 0
            ? h.pre
                .class("oa-chat-info-work-output")
                .attrs({ "data-testid": "app-job-output" })
                .children(outputBody)
            : h.div
                .class("oa-chat-info-muted")
                .attrs({ "data-testid": "app-job-output-empty" })
                .children(
                  refreshing && !job.detailLoaded
                    ? "Loading output"
                    : job.status === "running"
                      ? "Waiting for output"
                      : "No output captured."
                )
        )
    )
}

export const renderAppChatInfoSidebar = (
  h: Html.H<AppMsg>,
  model: AppModel,
  isBusy: boolean
) => {
  const nowMs = model.subagentClockMs > 0 ? model.subagentClockMs : Date.now()
  const isLocalOnly = model.authState === "local_only"
  const activeModelOption = model.availableModels.find((m) => m.id === model.selectedModel)
  const modelLabel = activeModelOption?.name ?? model.selectedModel

  let lastOutputTokens: number | null = null
  let lastPromptTokens: number | null = null
  for (let i = model.messages.length - 1; i >= 0; i -= 1) {
    const st = model.messages[i]?.stats
    if (st !== undefined) {
      lastOutputTokens = st.outputTokens
      lastPromptTokens = st.promptTokens ?? null
      break
    }
  }
  const estimatedContextPct =
    lastPromptTokens !== null && lastPromptTokens > 0
      ? Math.min(100, Math.round((lastPromptTokens / 128_000) * 100))
      : null

  const activeWork: Array<ChatInfoWorkItem<AppMsg>> = [
    ...model.subagents.map((sub): ChatInfoWorkItem<AppMsg> => {
      const expanded = model.activeSubagentId === sub.id
      const elapsed = formatSubagentElapsed(sub, nowMs)
      const detail = sub.waitingPermission
        ? "Waiting for approval"
        : sub.status === "running"
          ? sub.currentAction || "Working"
          : formatSubagentStatusLabel(sub)
      return {
        id: sub.id,
        kind: "subchat",
        title: sub.description || sub.title,
        status: sub.waitingPermission ? "waiting" : sub.status,
        detail,
        elapsed: elapsed.length > 0 ? elapsed : null,
        expanded,
        detailSlot: expanded ? renderInlineSubagentDetail(h, model, sub) : undefined,
        onSelect: expanded ? AppMsg.ClosedSubagentPane() : AppMsg.OpenedSubagent({ id: sub.id }),
        ...(sub.status === "running"
          ? {
              onStop: AppMsg.RequestedStopSubagent({ id: sub.id }),
              stopping: model.subagentStoppingId === sub.id
            }
          : {})
      }
    }),
    ...model.jobs
      .filter((job) => job.status === "running" || job.id === model.activeJobId)
      .map((job): ChatInfoWorkItem<AppMsg> => {
      const expanded = model.activeJobId === job.id
      const elapsed = formatBackgroundJobElapsed(job, nowMs)
      const detail =
        job.outputPreview.trim().length > 0
          ? job.outputPreview.trim()
          : formatBackgroundJobStatusLabel(job)
      return {
        id: job.id,
        kind: "job",
        title: job.title || job.command || "Background job",
        status: job.status,
        detail,
        elapsed: elapsed.length > 0 ? elapsed : null,
        expanded,
        detailSlot: expanded ? renderInlineJobDetail(h, model, job) : undefined,
        onSelect: expanded ? AppMsg.ClosedJobPane() : AppMsg.OpenedJob({ id: job.id }),
        ...(job.status === "running"
          ? {
              onStop: AppMsg.RequestedStopJob({ id: job.id }),
              stopping: model.jobStoppingId === job.id
            }
          : {})
      }
    })
  ]

  // Combine changed files + message outputs without duplicates
  const files: Array<ChatInfoFileItem<AppMsg>> = []
  const seenFiles = new Set<string>()
  let totalAdditions = 0
  let totalDeletions = 0
  for (const df of model.chatInfoDiffFiles) {
    const cleanPath = df.path.trim()
    if (cleanPath.length === 0 || cleanPath.endsWith("/")) continue
    totalAdditions += df.additions
    totalDeletions += df.deletions
    const name = baseNameOf(cleanPath)
    const key = name.toLowerCase()
    if (seenFiles.has(key)) continue
    seenFiles.add(key)
    files.push({
      id: `app-diff-${cleanPath}`,
      name,
      path: cleanPath,
      kind: inferOutputFileKind(cleanPath),
      source: "diff",
      additions: df.additions,
      deletions: df.deletions,
      active: model.chatInfoPreview?.path === cleanPath,
      onSelect: AppMsg.ChatInfoSelectedFile({ path: cleanPath, name, source: "diff" })
    })
  }
  for (const mo of extractAppMessageOutputs(model.messages)) {
    const key = mo.name.toLowerCase()
    if (seenFiles.has(key)) continue
    seenFiles.add(key)
    files.push({
      id: mo.id,
      name: mo.name,
      path: mo.path,
      kind: mo.kind,
      source: "message",
      active: model.chatInfoPreview?.path === mo.path,
      onSelect: AppMsg.ChatInfoSelectedFile({ path: mo.path, name: mo.name, source: "message" })
    })
  }

  const connectors: ReadonlyArray<ChatInfoConnectorItem<AppMsg>> = model.mcpConnectors
    .filter((s) => s.enabled !== false)
    .map((s) => ({
      id: s.id,
      name: s.displayName || s.name,
      provider:
        s.catalogId === "linear" || s.name.trim().toLowerCase() === "linear"
          ? "linear"
          : "custom_mcp",
      connected: s.enabled && s.needsAuth !== true,
      onSelect: AppMsg.RequestedOpenSettings()
    }))

  const activeProject =
    model.tp.activeProjectId !== null
      ? (model.tp.projects.find((p) => p.id === model.tp.activeProjectId) ?? null)
      : null

  const preview: ChatInfoInlinePreview<AppMsg> | undefined =
    model.chatInfoPreview !== null
      ? {
          path: model.chatInfoPreview.path,
          name: model.chatInfoPreview.name,
          mode: model.chatInfoPreview.mode,
          loading: model.chatInfoPreview.loading,
          error: model.chatInfoPreview.error,
          ...(model.chatInfoPreview.additions !== undefined
            ? { additions: model.chatInfoPreview.additions }
            : {}),
          ...(model.chatInfoPreview.deletions !== undefined
            ? { deletions: model.chatInfoPreview.deletions }
            : {}),
          patch: model.chatInfoPreview.patch,
          content: model.chatInfoPreview.content,
          truncated: model.chatInfoPreview.truncated,
          onClose: AppMsg.ChatInfoClosedPreview(),
          ...(model.chatInfoPreview.patch !== null && model.chatInfoPreview.patch.length > 0
            ? {
                onSwitchMode: AppMsg.ChatInfoSwitchedPreviewMode({
                  mode: model.chatInfoPreview.mode === "diff" ? "file" : "diff"
                })
              }
            : {})
        }
      : undefined

  const hasChanges =
    model.chatInfoDiffFiles.length > 0 || totalAdditions > 0 || totalDeletions > 0

  void model.chatInfoRsiEpoch
  const rsiLoop = deriveConversationRsiLoopSnapshot({
    messages: model.messages,
    includeClientStore: true
  })
  const rsiOverride = rsiLoop ? getRsiClientLoopOverride(rsiLoop.loopId) : undefined
  const rsiSectionSlot = RsiChatInfoSection(h, {
    loop: rsiLoop,
    togglingPause: rsiOverride?.busyAction === "pause" || rsiOverride?.busyAction === "resume",
    raisingCap: rsiOverride?.busyAction === "raise_cap",
    onTogglePause: (action, loopId) => AppMsg.ChatInfoToggledRsiPause({ action, loopId }),
    onRaiseCap: (loopId) => AppMsg.ChatInfoRaisedRsiCap({ loopId }),
    onOpenArtifact: (item) => {
      const safeHref = sanitizeRsiActionHref(item.href)
      if (safeHref !== undefined) return undefined
      return AppMsg.ChatInfoSelectedFile({
        path: item.label,
        name: item.label,
        source: "message"
      })
    }
  })

  return ChatInfoSidebar(h, {
    key: "app-chat-info-sidebar",
    testId: "app-chat-info-sidebar",
    ariaLabel: "Chat info",
    ...(isNarrowViewport() ? { onClose: AppMsg.ClosedChatInfoSidebar() } : {}),
    scope: {
      projectId: activeProject?.id ?? null,
      projectName: activeProject?.name ?? null,
      ...(activeProject !== null
        ? { onOpenProject: AppMsg.TpOpenedProject({ projectId: activeProject.id }) }
        : {}),
      folderPath: model.cwd.trim().length > 0 ? model.cwd.trim() : null,
      branchName: model.chatInfoGitBranch,
      ...(isElectronLocalModelHost() || isLocalOnly
        ? {
            hostLabel: "Local",
            executionTarget: "desktop" as const,
            statusLabel: isBusy ? "Working" : "Ready",
            onOpenEnvironmentSettings: AppMsg.RequestedPickCwd()
          }
        : model.env.activeEnvId.trim().length > 0
          ? {
              environmentName:
                model.env.environments.find((e) => e.id === model.env.activeEnvId)?.name ??
                null,
              executionTarget: "cloud" as const,
              statusLabel: isBusy ? "Working" : "Ready",
              onOpenEnvironmentSettings: AppMsg.EnvOpenedEnvironments()
            }
          : {})
    },
    context: {
      isEmptyChat: model.messages.length === 0,
      contextPct: estimatedContextPct,
      outputTokens: lastOutputTokens,
      modelLabel
    },
    activeWork,
    files,
    filesExpanded: model.chatInfoFilesExpanded,
    onToggleFilesExpanded: AppMsg.ChatInfoToggledFilesExpanded(),
    ...(hasChanges
      ? {
          changes: {
            additions: totalAdditions,
            deletions: totalDeletions,
            changedFileCount: model.chatInfoDiffFiles.length
          }
        }
      : {}),
    ...(preview !== undefined ? { preview } : {}),
    ...(connectors.length > 0
      ? {
          connectors,
          connectorsOpen: model.chatInfoConnectorsOpen,
          onToggleConnectors: AppMsg.ChatInfoToggledConnectors(),
          onConnectTools: AppMsg.RequestedOpenSettings()
        }
      : {}),
    extraSections: [
      ActiveSurgicalLoraSection(h, {
        activeLoraPath: model.localModel?.qwen4?.server.activeLoraPath,
        scorecard: model.localModel?.qwen4?.server.activeSurgicalScorecard
      }),
      rsiSectionSlot
    ]
  })
}
