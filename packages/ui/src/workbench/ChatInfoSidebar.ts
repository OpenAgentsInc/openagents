import type { Html } from "effect/ui/html"
import { Button } from "../Button.ts"
import { Icon, type IconName } from "../Icon.ts"
import { LoadingIndicator } from "../Indicator.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import type { UiSlot } from "../types.ts"

export type ChatInfoOutputKind = "image" | "video" | "code" | "doc" | "file"

export interface ChatInfoScope<Msg> {
  readonly projectId?: string | null | undefined
  readonly projectName?: string | null | undefined
  readonly onOpenProject?: Msg | undefined
  readonly folderPath?: string | null | undefined
  readonly repoSlug?: string | null | undefined
  readonly branchName?: string | null | undefined
  readonly hostLabel?: string | null | undefined
  readonly environmentName?: string | null | undefined
  readonly executionTarget?: "cloud" | "desktop" | undefined
  readonly statusLabel?: string | null | undefined
  readonly onOpenEnvironmentSettings?: Msg | undefined
}

export interface ChatInfoContext {
  readonly isEmptyChat?: boolean | undefined
  readonly contextPct?: number | null | undefined
  readonly outputTokens?: number | null | undefined
  readonly modelLabel?: string | null | undefined
  readonly modeLabel?: string | null | undefined
}

export interface ChatInfoWorkItem<Msg> {
  readonly id: string
  readonly kind: "subchat" | "job"
  readonly title: string
  readonly status: "running" | "completed" | "failed" | "stopped" | "waiting"
  readonly detail?: string | null | undefined
  readonly elapsed?: string | null | undefined
  readonly expanded?: boolean | undefined
  readonly outputPreview?: string | null | undefined
  readonly detailSlot?: UiSlot<Msg> | undefined
  readonly onSelect?: Msg | undefined
  readonly onStop?: Msg | undefined
  readonly stopping?: boolean | undefined
}

export interface ChatInfoFileItem<Msg> {
  readonly id: string
  readonly name: string
  readonly path: string
  readonly kind: ChatInfoOutputKind
  readonly source: "diff" | "message"
  readonly additions?: number | undefined
  readonly deletions?: number | undefined
  readonly active?: boolean | undefined
  readonly onSelect?: Msg | undefined
}

export interface ChatInfoChangesSummary<Msg> {
  readonly additions: number
  readonly deletions: number
  readonly changedFileCount: number
  readonly prUrl?: string | null | undefined
  readonly prNumber?: number | null | undefined
  readonly onOpenPrUrl?: Msg | undefined
  readonly onInspectChanges?: Msg | undefined
}

export interface ChatInfoInlinePreview<Msg> {
  readonly path: string
  readonly name: string
  readonly mode: "diff" | "file"
  readonly loading?: boolean | undefined
  readonly error?: string | null | undefined
  readonly additions?: number | undefined
  readonly deletions?: number | undefined
  readonly patch?: string | null | undefined
  readonly content?: string | null | undefined
  readonly truncated?: boolean | undefined
  readonly onClose: Msg
  readonly onSwitchMode?: Msg | undefined
  readonly switchModeLabel?: string | undefined
}

export interface ChatInfoConnectorItem<Msg> {
  readonly id: string
  readonly name: string
  readonly provider: string
  readonly connected: boolean
  readonly onSelect?: Msg | undefined
}

export interface ChatInfoSidebarOptions<Msg> {
  readonly key?: string | undefined
  readonly testId?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly className?: string | undefined
  readonly onClose?: Msg | undefined
  readonly scope?: ChatInfoScope<Msg> | undefined
  readonly context?: ChatInfoContext | undefined
  readonly activeWork?: ReadonlyArray<ChatInfoWorkItem<Msg>> | undefined
  readonly files?: ReadonlyArray<ChatInfoFileItem<Msg>> | undefined
  readonly filesExpanded?: boolean | undefined
  readonly onToggleFilesExpanded?: Msg | undefined
  readonly changes?: ChatInfoChangesSummary<Msg> | undefined
  readonly preview?: ChatInfoInlinePreview<Msg> | undefined
  readonly connectors?: ReadonlyArray<ChatInfoConnectorItem<Msg>> | undefined
  readonly connectorsOpen?: boolean | undefined
  readonly onToggleConnectors?: Msg | undefined
  readonly onConnectTools?: Msg | undefined
  /** Optional progressive-disclosure slot for peer sections (e.g. RsiChatInfoSection). */
  readonly extraSections?: ReadonlyArray<UiSlot<Msg>> | undefined
}

const MAX_COLLAPSED_FILES = 5

const formatCompactCount = (n: number): string => {
  if (!Number.isFinite(n) || n <= 0) return "0"
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`
  return String(Math.round(n))
}

const folderLeafOf = (rawPath: string): string => {
  const cleaned = rawPath.trim().replace(/[\\/]+$/, "")
  if (cleaned.length === 0) return ""
  const parts = cleaned.split(/[\\/]/).filter((p) => p.length > 0)
  return parts[parts.length - 1] ?? cleaned
}

const iconForOutputKind = (kind: ChatInfoOutputKind): IconName => {
  switch (kind) {
    case "image":
      return "image"
    case "video":
      return "play"
    case "code":
      return "file-code"
    case "doc":
    case "file":
    default:
      return "file-text"
  }
}

const iconForProvider = (provider: string): IconName => {
  const p = provider.toLowerCase()
  if (p.includes("drive") || p.includes("dropbox")) return "folder"
  if (p.includes("github") || p.includes("git")) return "git-branch"
  if (p.includes("slack")) return "message-square"
  return "plug"
}

const ringForWorkItem = (item: ChatInfoWorkItem<unknown>): RingGlyphOptions => {
  switch (item.status) {
    case "running":
      return { state: "working", size: 10, decorative: true }
    case "waiting":
      return { state: "semantic", tone: "warn", size: 10, decorative: true }
    case "failed":
      return { state: "semantic", tone: "alert", size: 10, decorative: true }
    case "completed":
      return {
        state: "semantic",
        tone: item.kind === "subchat" ? "info" : "ok",
        size: 10,
        decorative: true
      }
    case "stopped":
    default:
      return { state: "idle", size: 10, decorative: true }
  }
}

const classifyDiffLine = (line: string): "add" | "del" | "hunk" | "ctx" => {
  if (line.startsWith("@@")) return "hunk"
  if (line.startsWith("+") && !line.startsWith("+++")) return "add"
  if (line.startsWith("-") && !line.startsWith("---")) return "del"
  return "ctx"
}

const renderInlinePreview = <Msg>(
  h: Html.H<Msg>,
  preview: ChatInfoInlinePreview<Msg>
) => {
  const diffLines =
    preview.mode === "diff" && typeof preview.patch === "string" && preview.patch.length > 0
      ? preview.patch.split("\n")
      : null
  const hasStats =
    typeof preview.additions === "number" || typeof preview.deletions === "number"

  return h.section
    .class("oa-chat-info-preview")
    .attrs({
      "data-testid": "chat-info-inline-preview",
      "data-preview-mode": preview.mode,
      "aria-label": `Preview ${preview.name}`
    })
    .children(
      h.div.class("oa-chat-info-preview-head").children(
        h.div.class("oa-chat-info-preview-title-wrap").children(
          Icon(h, {
            name: preview.mode === "diff" ? "diff" : "file-code",
            size: 14,
            className: "oa-chat-info-icon"
          }),
          h.span
            .class("oa-chat-info-preview-title")
            .attrs({ title: preview.path, "data-testid": "chat-info-preview-title" })
            .children(preview.name),
          hasStats
            ? h.span.class("oa-chat-info-diff-counts").children(
                typeof preview.additions === "number" && preview.additions > 0
                  ? h.span.class("oa-chat-info-diff-add").children(`+${preview.additions}`)
                  : null,
                typeof preview.deletions === "number" && preview.deletions > 0
                  ? h.span.class("oa-chat-info-diff-del").children(`-${preview.deletions}`)
                  : null
              )
            : null
        ),
        h.div.class("oa-chat-info-row-end").children(
          preview.onSwitchMode !== undefined
            ? Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                attrs: { "data-testid": "chat-info-preview-switch-mode" },
                onClick: preview.onSwitchMode,
                children: preview.switchModeLabel ?? (preview.mode === "diff" ? "File" : "Diff")
              })
            : null,
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "2xs",
            uniform: true,
            attrs: {
              "aria-label": "Close preview",
              "data-testid": "chat-info-preview-close"
            },
            onClick: preview.onClose,
            children: Icon(h, { name: "x", size: 14 })
          })
        )
      ),
      h.div
        .class("oa-chat-info-preview-body")
        .attrs({ "data-testid": "chat-info-preview-body" })
        .children(
          preview.loading
            ? h.div.class("oa-chat-info-preview-state").children(
                LoadingIndicator(h, { size: 14, label: "Loading preview" })
              )
            : preview.error
              ? h.div
                  .class("oa-chat-info-preview-state")
                  .attrs({ role: "alert", "data-testid": "chat-info-preview-error" })
                  .children(
                    RingGlyph(h, { state: "semantic", tone: "alert", size: 10, decorative: true }),
                    h.span(preview.error)
                  )
              : diffLines !== null
                ? h.div
                    .class("oa-chat-info-diff-code")
                    .attrs({ "data-testid": "chat-info-diff-lines" })
                    .children(
                      ...diffLines.map((line, idx) =>
                        h.div
                          .key(`dl-${idx}`)
                          .class("oa-chat-info-diff-line")
                          .attrs({ "data-line-kind": classifyDiffLine(line) })
                          .children(line.length > 0 ? line : " ")
                      )
                    )
                : typeof preview.content === "string" && preview.content.length > 0
                  ? h.pre
                      .class("oa-chat-info-file-code")
                      .attrs({ "data-testid": "chat-info-file-content" })
                      .children(preview.content)
                  : h.div
                      .class("oa-chat-info-preview-state")
                      .children(
                        preview.mode === "diff"
                          ? "No diff patch available for this file."
                          : "Preview unavailable."
                      ),
          preview.truncated
            ? h.div.class("oa-chat-info-preview-note").children("Showing truncated preview.")
            : null
        )
    )
}

/**
 * Unified, progressive-disclosure right sidebar showing info strictly about the
 * current chat (Scope, Context, Active Work, Files & Outputs + inline diff/file
 * drawer, Connectors, and optional peer `extraSections`).
 */
export const ChatInfoSidebar = <Msg>(
  h: Html.H<Msg>,
  options: ChatInfoSidebarOptions<Msg>
) => {
  const scope = options.scope
  const context = options.context
  const activeWork = options.activeWork ?? []
  const files = options.files ?? []
  const changes = options.changes
  const preview = options.preview
  const connectors = options.connectors ?? []
  const connectorsOpen = options.connectorsOpen ?? true
  const filesExpanded = options.filesExpanded ?? false

  const projectName = scope?.projectName?.trim() || null
  const folderPath = scope?.folderPath?.trim() || null
  const repoSlug = scope?.repoSlug?.trim() || null
  const branchName = scope?.branchName?.trim() || null
  const hostOrEnv = scope?.hostLabel?.trim() || scope?.environmentName?.trim() || null
  const statusLabel = scope?.statusLabel?.trim() || null

  const hasScope =
    projectName !== null ||
    folderPath !== null ||
    repoSlug !== null ||
    branchName !== null ||
    hostOrEnv !== null

  const hasChanges =
    changes !== undefined &&
    (changes.additions > 0 || changes.deletions > 0 || changes.changedFileCount > 0)
  const hasFilesOrChanges = files.length > 0 || hasChanges || preview !== undefined
  const visibleFiles = filesExpanded ? files : files.slice(0, MAX_COLLAPSED_FILES)
  const hasMoreFiles = files.length > MAX_COLLAPSED_FILES

  const hasConnectorsSection =
    connectors.length > 0 || options.onConnectTools !== undefined

  const extraNodes = (options.extraSections ?? []).filter(
    (slot): slot is NonNullable<UiSlot<Msg>> =>
      slot !== null && slot !== undefined && slot !== false
  )

  const clampedContextPct =
    typeof context?.contextPct === "number" && Number.isFinite(context.contextPct)
      ? Math.max(0, Math.min(100, Math.round(context.contextPct)))
      : null
  const modelLabel = context?.modelLabel?.trim() || null
  const modeLabel = context?.modeLabel?.trim() || null
  const hasContextSection =
    context !== undefined &&
    (context.isEmptyChat === true ||
      clampedContextPct !== null ||
      modelLabel !== null ||
      modeLabel !== null ||
      (typeof context.outputTokens === "number" && context.outputTokens > 0))

  const rootClass = options.className
    ? `oa-chat-info-sidebar ${options.className}`
    : "oa-chat-info-sidebar"

  const aside = h.aside
    .class(rootClass)
    .attrs({
      "aria-label": options.ariaLabel ?? "Chat info",
      "data-testid": options.testId ?? "chat-info-sidebar",
      "data-slot": "chat-info-sidebar",
      "data-preview-open": preview !== undefined ? "true" : undefined
    })
    .children(
      options.onClose !== undefined
        ? h.div.class("oa-chat-info-mobile-head").children(
            h.span.class("oa-chat-info-mobile-title").children("Chat info"),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              uniform: true,
              attrs: {
                "aria-label": "Close chat info",
                "data-testid": "chat-info-close-btn"
              },
              onClick: options.onClose,
              children: Icon(h, { name: "x", size: 14 })
            })
          )
        : null,

      // 1. Scope (strictly progressive disclosure — never "No repository")
      hasScope
        ? h.section
            .class("oa-chat-info-section")
            .attrs({ "data-testid": "right-sidebar-environment" })
            .children(
              h.div.class("oa-chat-info-heading").children(h.span("Scope")),
              projectName !== null
                ? scope?.onOpenProject !== undefined
                  ? Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      className: "oa-chat-info-row-btn",
                      attrs: {
                        title: projectName,
                        "data-testid": "right-sidebar-project-btn"
                      },
                      onClick: scope.onOpenProject,
                      children: [
                        Icon(h, { name: "layers", size: 14, className: "oa-chat-info-icon" }),
                        h.span.class("oa-chat-info-label").children(projectName)
                      ]
                    })
                  : h.div
                      .class("oa-chat-info-row")
                      .attrs({ "data-testid": "right-sidebar-project-row" })
                      .children(
                        h.div.class("oa-chat-info-row-main").children(
                          Icon(h, { name: "layers", size: 14, className: "oa-chat-info-icon" }),
                          h.span
                            .class("oa-chat-info-label")
                            .attrs({ title: projectName })
                            .children(projectName)
                        )
                      )
                : null,
              hostOrEnv !== null
                ? h.div.class("oa-chat-info-row").children(
                    h.div.class("oa-chat-info-row-main").children(
                      Icon(h, {
                        name: scope?.executionTarget === "desktop" ? "terminal" : "cloud",
                        size: 14,
                        className: "oa-chat-info-icon"
                      }),
                      h.span
                        .class("oa-chat-info-label")
                        .attrs({ title: hostOrEnv })
                        .children(hostOrEnv)
                    ),
                    statusLabel !== null || scope?.onOpenEnvironmentSettings !== undefined
                      ? h.div.class("oa-chat-info-row-end").children(
                          statusLabel !== null
                            ? h.span
                                .class("oa-chat-info-status")
                                .attrs({ "data-testid": "right-sidebar-env-status" })
                                .children(statusLabel)
                            : null,
                          scope?.onOpenEnvironmentSettings !== undefined
                            ? Button(h, {
                                color: "secondary",
                                variant: "ghost",
                                size: "2xs",
                                uniform: true,
                                attrs: {
                                  "aria-label": "Environment settings",
                                  title: "Environment settings",
                                  "data-testid": "right-sidebar-env-settings-btn"
                                },
                                onClick: scope.onOpenEnvironmentSettings,
                                children: Icon(h, { name: "settings", size: 14 })
                              })
                            : null
                        )
                      : null
                  )
                : null,
              folderPath !== null
                ? h.div
                    .class("oa-chat-info-row")
                    .attrs({ "data-testid": "right-sidebar-folder-row" })
                    .children(
                      h.div.class("oa-chat-info-row-main").children(
                        Icon(h, { name: "folder", size: 14, className: "oa-chat-info-icon" }),
                        h.span
                          .class("oa-chat-info-label")
                          .attrs({ title: folderPath })
                          .children(folderLeafOf(folderPath))
                      )
                    )
                : null,
              repoSlug !== null
                ? h.div
                    .class("oa-chat-info-row")
                    .attrs({ "data-testid": "right-sidebar-repo-row" })
                    .children(
                      h.div.class("oa-chat-info-row-main").children(
                        Icon(h, { name: "folder", size: 14, className: "oa-chat-info-icon" }),
                        h.span
                          .class("oa-chat-info-label")
                          .attrs({ title: repoSlug })
                          .children(repoSlug)
                      )
                    )
                : null,
              branchName !== null
                ? h.div
                    .class("oa-chat-info-row")
                    .attrs({ "data-testid": "right-sidebar-branch-row" })
                    .children(
                      h.div.class("oa-chat-info-row-main").children(
                        Icon(h, { name: "git-branch", size: 14, className: "oa-chat-info-icon" }),
                        h.span
                          .class("oa-chat-info-label oa-chat-info-mono")
                          .attrs({ title: branchName })
                          .children(branchName)
                      )
                    )
                : null
            )
        : null,

      // 2. Context
      hasContextSection
        ? h.section
            .class("oa-chat-info-section")
            .attrs({ "data-testid": "right-sidebar-context" })
            .children(
              h.div.class("oa-chat-info-heading").children(
                h.span("Context"),
                modeLabel !== null
                  ? h.span.class("oa-chat-info-status").children(modeLabel)
                  : null
              ),
              modelLabel !== null
                ? h.div
                    .class("oa-chat-info-row")
                    .attrs({ "data-testid": "right-sidebar-model-row" })
                    .children(
                      h.div.class("oa-chat-info-row-main").children(
                        Icon(h, { name: "cpu", size: 14, className: "oa-chat-info-icon" }),
                        h.span
                          .class("oa-chat-info-label")
                          .attrs({ title: modelLabel })
                          .children(modelLabel)
                      )
                    )
                : null,
              context?.isEmptyChat === true
                ? h.p
                    .class("oa-chat-info-muted")
                    .attrs({ "data-testid": "right-sidebar-context-empty" })
                    .children("Send a message to see context usage.")
                : clampedContextPct !== null ||
                    (typeof context?.outputTokens === "number" && context.outputTokens > 0)
                  ? h.div.class("oa-chat-info-context-box").children(
                      h.div.class("oa-chat-info-context-meta").children(
                        clampedContextPct !== null
                          ? h.span
                              .class("oa-chat-info-muted oa-chat-info-tabular")
                              .attrs({ "data-testid": "right-sidebar-context-pct" })
                              .children(`${clampedContextPct}% context used`)
                          : null,
                        typeof context?.outputTokens === "number" && context.outputTokens > 0
                          ? h.span
                              .class("oa-chat-info-muted oa-chat-info-tabular")
                              .children(`${formatCompactCount(context.outputTokens)} tokens`)
                          : null
                      ),
                      clampedContextPct !== null
                        ? h.div.class("oa-chat-info-context-track").children(
                            h.div
                              .class("oa-chat-info-context-fill")
                              .attrs({ "data-warn": clampedContextPct >= 80 ? "true" : undefined })
                              .style({ width: `${Math.max(4, clampedContextPct)}%` })
                          )
                        : null
                    )
                  : null
            )
        : null,

      // 3. Active Work (hidden when empty)
      activeWork.length > 0
        ? h.section
            .class("oa-chat-info-section")
            .attrs({ "data-testid": "chat-info-active-work" })
            .children(
              h.div.class("oa-chat-info-heading").children(
                h.span("Active Work"),
                h.span
                  .class("oa-chat-info-status oa-chat-info-tabular")
                  .children(String(activeWork.length))
              ),
              h.div.class("oa-chat-info-list").children(
                ...activeWork.map((item) =>
                  h.div
                    .key(`work-${item.kind}-${item.id}`)
                    .class("oa-chat-info-work-item")
                    .attrs({
                      "data-testid": `chat-info-work-${item.kind}-${item.id}`,
                      "data-status": item.status,
                      "data-expanded": item.expanded ? "true" : undefined
                    })
                    .children(
                      h.div.class("oa-chat-info-work-row").children(
                        item.onSelect !== undefined
                          ? Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "xs",
                              selected: item.expanded === true,
                              className: "oa-chat-info-work-btn",
                              attrs: {
                                title: item.title,
                                "data-testid": `chat-info-work-open-${item.id}`
                              },
                              onClick: item.onSelect,
                              children: [
                                RingGlyph(h, ringForWorkItem(item)),
                                h.span.class("oa-chat-info-work-text").children(
                                  h.span.class("oa-chat-info-label").children(item.title),
                                  item.detail
                                    ? h.span
                                        .class("oa-chat-info-work-detail")
                                        .children(item.detail)
                                    : null
                                ),
                                item.elapsed
                                  ? h.span
                                      .class("oa-chat-info-status oa-chat-info-tabular")
                                      .children(item.elapsed)
                                  : null
                              ]
                            })
                          : h.div.class("oa-chat-info-row-main").children(
                              RingGlyph(h, ringForWorkItem(item)),
                              h.span.class("oa-chat-info-label").children(item.title),
                              item.elapsed
                                ? h.span
                                    .class("oa-chat-info-status oa-chat-info-tabular")
                                    .children(item.elapsed)
                                : null
                            ),
                        item.status === "running" && item.onStop !== undefined
                          ? Button(h, {
                              color: "danger",
                              variant: "ghost",
                              size: "2xs",
                              uniform: true,
                              disabled: item.stopping === true,
                              loading: item.stopping === true,
                              attrs: {
                                "aria-label": `Stop ${item.title}`,
                                title: "Stop",
                                "data-testid": `chat-info-work-stop-${item.id}`
                              },
                              onClick: item.onStop,
                              children: Icon(h, { name: "square", size: 12 })
                            })
                          : null
                      ),
                      item.expanded
                        ? item.detailSlot !== undefined && item.detailSlot !== null && item.detailSlot !== false
                          ? h.div
                              .class("oa-chat-info-work-drawer")
                              .attrs({ "data-testid": `chat-info-work-drawer-${item.id}` })
                              .children(item.detailSlot)
                          : item.outputPreview
                            ? h.pre
                                .class("oa-chat-info-work-output")
                                .attrs({ "data-testid": `chat-info-work-output-${item.id}` })
                                .children(item.outputPreview)
                            : null
                        : null
                    )
                )
              )
            )
        : null,

      // 4. Files & Outputs + inline diff/file preview (hidden when empty — never "No changes")
      hasFilesOrChanges
        ? h.section
            .class("oa-chat-info-section")
            .attrs({ "data-testid": "right-sidebar-outputs" })
            .children(
              h.div.class("oa-chat-info-heading").children(
                h.span("Files & Outputs"),
                hasChanges && changes !== undefined
                  ? h.span
                      .class("oa-chat-info-diff-counts")
                      .attrs({ "data-testid": "right-sidebar-changes-summary" })
                      .children(
                        changes.changedFileCount > 0
                          ? h.span
                              .class("oa-chat-info-muted oa-chat-info-tabular")
                              .children(`± ${changes.changedFileCount}`)
                          : null,
                        h.span
                          .class("oa-chat-info-diff-add")
                          .children(`+${changes.additions.toLocaleString()}`),
                        h.span
                          .class("oa-chat-info-diff-del")
                          .children(`-${changes.deletions.toLocaleString()}`)
                      )
                  : null
              ),
              changes?.prUrl && changes.onOpenPrUrl !== undefined
                ? h.div.class("oa-chat-info-row").children(
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "2xs",
                      attrs: { "data-testid": "right-sidebar-view-pr-btn" },
                      onClick: changes.onOpenPrUrl,
                      children:
                        changes.prNumber !== null && changes.prNumber !== undefined
                          ? `PR #${changes.prNumber}`
                          : "View PR"
                    })
                  )
                : hasChanges && changes?.onInspectChanges !== undefined && files.length === 0
                  ? h.div.class("oa-chat-info-row").children(
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "2xs",
                        attrs: { "data-testid": "right-sidebar-inspect-changes-btn" },
                        onClick: changes.onInspectChanges,
                        children: "View diff"
                      })
                    )
                  : null,
              visibleFiles.length > 0
                ? h.div.class("oa-chat-info-list").children(
                    ...visibleFiles.map((item) =>
                      Button(h, {
                        key: item.id,
                        color: "secondary",
                        variant: "ghost",
                        size: "xs",
                        selected: item.active === true || preview?.path === item.path,
                        className: "oa-chat-info-row-btn",
                        attrs: {
                          title: item.path,
                          "data-testid": `right-sidebar-output-${item.name}`
                        },
                        ...(item.onSelect !== undefined ? { onClick: item.onSelect } : {}),
                        children: [
                          h.span.class("oa-chat-info-row-main").children(
                            Icon(h, {
                              name: iconForOutputKind(item.kind),
                              size: 14,
                              className: "oa-chat-info-icon"
                            }),
                            h.span.class("oa-chat-info-label").children(item.name)
                          ),
                          item.source === "diff" &&
                          ((item.additions ?? 0) > 0 || (item.deletions ?? 0) > 0)
                            ? h.span.class("oa-chat-info-diff-counts").children(
                                (item.additions ?? 0) > 0
                                  ? h.span
                                      .class("oa-chat-info-diff-add")
                                      .children(`+${item.additions}`)
                                  : null,
                                (item.deletions ?? 0) > 0
                                  ? h.span
                                      .class("oa-chat-info-diff-del")
                                      .children(`-${item.deletions}`)
                                  : null
                              )
                            : null
                        ]
                      })
                    ),
                    hasMoreFiles && options.onToggleFilesExpanded !== undefined
                      ? Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "2xs",
                          className: "oa-chat-info-toggle-more",
                          attrs: { "data-testid": "right-sidebar-outputs-toggle" },
                          onClick: options.onToggleFilesExpanded,
                          children: filesExpanded ? "Show less" : "Show more"
                        })
                      : null
                  )
                : null,
              preview !== undefined ? renderInlinePreview(h, preview) : null
            )
        : null,

      // 5. Tools / Connectors (collapsible)
      hasConnectorsSection
        ? h.section
            .class("oa-chat-info-section")
            .attrs({ "data-testid": "right-sidebar-connectors" })
            .children(
              options.onToggleConnectors !== undefined
                ? Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    className: "oa-chat-info-collapse-btn",
                    attrs: {
                      "aria-expanded": connectorsOpen ? "true" : "false",
                      "data-testid": "right-sidebar-connectors-toggle"
                    },
                    onClick: options.onToggleConnectors,
                    children: [
                      h.span.class("oa-chat-info-heading-text").children("Connectors"),
                      Icon(h, {
                        name: connectorsOpen ? "chevron-down" : "chevron-right",
                        size: 14
                      })
                    ]
                  })
                : h.div.class("oa-chat-info-heading").children(h.span("Connectors")),
              connectorsOpen
                ? connectors.length > 0
                  ? h.div.class("oa-chat-info-list").children(
                      ...connectors.map((c) =>
                        Button(h, {
                          key: `info-conn-${c.id}`,
                          color: "secondary",
                          variant: "ghost",
                          size: "xs",
                          className: "oa-chat-info-row-btn",
                          attrs: { "data-testid": `right-sidebar-connector-${c.id}` },
                          ...(c.onSelect !== undefined ? { onClick: c.onSelect } : {}),
                          children: [
                            h.span.class("oa-chat-info-row-main").children(
                              Icon(h, {
                                name: iconForProvider(c.provider),
                                size: 14,
                                className: "oa-chat-info-icon"
                              }),
                              h.span.class("oa-chat-info-label").children(c.name)
                            ),
                            c.connected ? h.span.class("oa-chat-info-dot") : null
                          ]
                        })
                      )
                    )
                  : options.onConnectTools !== undefined
                    ? Button(h, {
                        color: "secondary",
                        variant: "ghost",
                        size: "xs",
                        className: "oa-chat-info-row-btn oa-chat-info-muted-btn",
                        attrs: { "data-testid": "right-sidebar-connect-tools-btn" },
                        onClick: options.onConnectTools,
                        children: [
                          Icon(h, { name: "plus", size: 14, className: "oa-chat-info-icon" }),
                          h.span.class("oa-chat-info-label").children("Connect tools")
                        ]
                      })
                    : null
                : null
            )
        : null,

      // 6. Optional peer progressive-disclosure slot (renders nothing when empty)
      ...extraNodes
    )

  return options.key !== undefined ? aside.key(options.key) : aside
}
