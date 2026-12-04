import { Html } from "effect/ui/html"
import { Badge } from "../Badge.ts"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { LoadingIndicator } from "../Indicator.ts"
import { Select } from "../Select.ts"
import type { UiSlot } from "../types.ts"

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const OPAQUE_SESSION_ID_RE = /^(?:cnv|conv|ses|sess|trn|s)[_-][a-z0-9_-]{6,}$/i
const HEX_HASH_RE = /^[0-9a-f]{16,}$/i

export const getAccountInitials = (who: string): string => {
  const cleaned = who.trim()
  if (cleaned.length === 0) return "OA"
  const parts = cleaned.split(/[\s@._-]+/).filter((p) => p.length > 0)
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase()
  }
  return cleaned.slice(0, 2).toUpperCase()
}

export const isOpaqueWorkspaceSegment = (segment: string, convId: string): boolean => {
  const trimmed = segment.trim()
  if (trimmed.length === 0) return true
  if (trimmed === convId) return true
  const lower = trimmed.toLowerCase()
  if (lower === "workspace" || lower === "tmp" || lower === "cloud") return true
  if (UUID_RE.test(trimmed)) return true
  if (OPAQUE_SESSION_ID_RE.test(trimmed)) return true
  if (HEX_HASH_RE.test(trimmed)) return true
  return false
}

export const meaningfulWorkspaceName = (workspace: string, convId: string): string => {
  const cleaned = workspace.trim().replace(/\/+$/, "")
  if (cleaned.length === 0) return ""
  const parts = cleaned.split("/").filter((part) => part.length > 0)
  const leaf = parts[parts.length - 1] ?? ""
  return isOpaqueWorkspaceSegment(leaf, convId) ? "" : leaf
}

export const shortRepoLabel = (repo: string): string => {
  const cleaned = repo.trim()
  if (cleaned.length === 0) return ""
  const idx = cleaned.indexOf("/")
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned
}

export const formatSidebarRelativeAge = (
  updatedAtMs: number,
  nowMs: number = Date.now()
): string => {
  if (updatedAtMs < 1_700_000_000_000) return ""
  const minuteBucketNow = Math.floor(nowMs / 60_000) * 60_000
  const diffMs = Math.max(0, minuteBucketNow - updatedAtMs)
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return "now"
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  const months = Math.floor(days / 30)
  return `${months}mo`
}

export const formatSidebarConversationTitle = (
  conv: { readonly id: string; readonly title: string },
  emptyFallback = "New chat"
): string => {
  if (conv.title.trim().length > 0) return conv.title.trim()
  if (conv.id === "demo") return "Default Workspace"
  return emptyFallback
}

export interface SidebarTeamSwitcherItem {
  readonly value: string
  readonly label: string
}

export interface SidebarTeamContextHeaderOptions<Msg> {
  readonly mode: "local" | "switcher" | "title"
  readonly titleText?: string | undefined
  readonly titleHref?: string | undefined
  readonly titleTestId?: string | undefined
  readonly localBadgeTestId?: string | undefined
  readonly switcherKey?: string | undefined
  readonly switcherValue?: string | undefined
  readonly switcherItems?: ReadonlyArray<SidebarTeamSwitcherItem> | undefined
  readonly switcherTestId?: string | undefined
  readonly onPickTeam?: ((value: string) => Msg | undefined) | undefined
  readonly pendingInviteCount?: number | undefined
  readonly trailingActions?: ReadonlyArray<UiSlot<Msg>> | undefined
}

export const SidebarTeamContextHeader = <Msg>(
  h: Html.H<Msg>,
  options: SidebarTeamContextHeaderOptions<Msg>
) =>
  h.div.attrs({ "data-slot": "sidebar-title-bar" }).children(
    options.mode === "local"
      ? h.div
          .class("min-w-0 flex-1 pr-1 flex items-center gap-1.5 text-xs font-medium text-primary")
          .attrs({ "data-testid": options.localBadgeTestId ?? "app-sidebar-local-mode-badge" })
          .children(
            Icon(h, { name: "laptop", size: 13 }),
            h.span.class("truncate").children(options.titleText ?? "Local Mode")
          )
      : options.mode === "switcher"
        ? h.div.class("min-w-0 flex-1 pr-1 flex items-center").children(
            Select(h, {
              key: options.switcherKey ?? "sidebar-team-switcher",
              props: {
                value: options.switcherValue ?? "__personal__",
                items: [...(options.switcherItems ?? [])],
                variant: "ghost",
                size: "xs",
                caret: "chevron-down",
                className: "max-w-full !gap-1 !px-1.5 font-medium",
                ariaLabel: "Workspace context",
                ...(options.switcherTestId !== undefined
                  ? { testId: options.switcherTestId }
                  : {})
              },
              onEmit: {
                Picked: ({ value }) => options.onPickTeam?.(value)
              }
            })
          )
        : options.titleHref !== undefined
          ? h.a
              .class("oa-text-13 cursor-pointer hover:opacity-80 transition-opacity")
              .attrs({
                "data-slot": "sidebar-title",
                href: options.titleHref,
                target: "_top",
                "data-native-nav": "true",
                ...(options.titleTestId !== undefined
                  ? { "data-testid": options.titleTestId }
                  : {})
              })
              .children(options.titleText ?? "OpenAgents")
          : h.span
              .class("oa-text-13")
              .attrs({ "data-slot": "sidebar-title" })
              .children(options.titleText ?? "OpenAgents"),
    (options.pendingInviteCount !== undefined && options.pendingInviteCount > 0) ||
    (options.trailingActions !== undefined && options.trailingActions.length > 0)
      ? h.div.class("flex items-center gap-0.5 shrink-0").children(
          options.pendingInviteCount !== undefined && options.pendingInviteCount > 0
            ? Badge(h, {
                color: "info",
                variant: "soft",
                size: "sm",
                pill: true,
                children: String(options.pendingInviteCount)
              })
            : null,
          ...(options.trailingActions ?? [])
        )
      : null
  )

export const SidebarLoadingRow = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly spinnerLabel: string
    readonly text: string
    readonly testId?: string | undefined
  }
) =>
  h.div
    .attrs({
      ...(options.testId !== undefined ? { "data-testid": options.testId } : {})
    })
    .class("flex items-center justify-center gap-2 py-6 text-xs text-tertiary")
    .children(
      LoadingIndicator(h, { size: 14, label: options.spinnerLabel }),
      h.span(options.text)
    )

export const SidebarRecentEmptyNotice = <Msg>(
  h: Html.H<Msg>,
  options?: {
    readonly key?: string | undefined
    readonly label?: string | undefined
  }
) =>
  h.div
    .key(options?.key ?? "recent-empty-12h")
    .class("px-2.5 py-2 text-xs text-tertiary")
    .children(options?.label ?? "No chats in the last 12 hours")

export const SidebarLoadMoreButton = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly key?: string | undefined
    readonly remainingOlder: number
    readonly nextLoadCount: number
    readonly testId: string
    readonly onClick: Msg
  }
) =>
  h.div
    .key(options.key ?? "sidebar-load-more-older")
    .class("px-1 pt-1.5 pb-1")
    .children(
      Button(h, {
        color: "secondary",
        variant: "ghost",
        size: "xs",
        block: true,
        className: "!justify-start text-tertiary hover:text-primary",
        attrs: { "data-testid": options.testId },
        onClick: options.onClick,
        children:
          options.remainingOlder > options.nextLoadCount
            ? `Load ${options.nextLoadCount} more (${options.remainingOlder} older)`
            : `Load ${options.remainingOlder} older`
      })
    )

export interface SidebarUpdateBannerOptions<Msg> {
  readonly status: "idle" | "checking" | "up_to_date" | "available" | "updating" | "ready" | "error"
  readonly channel: string
  readonly latestVersion: string
  readonly latestCommit: string
  readonly detail?: string | undefined
  readonly summary?: string | undefined
  readonly canAutoApply?: boolean | undefined
  readonly autoApplyMode?: string | undefined
  readonly variant?: "sidebar" | "floating" | undefined
  readonly testId?: string | undefined
  readonly actionTestId?: string | undefined
  readonly retryTestId?: string | undefined
  readonly onApply?: Msg | undefined
  readonly onRetry?: Msg | undefined
}

export const SidebarUpdateBanner = <Msg>(
  h: Html.H<Msg>,
  options: SidebarUpdateBannerOptions<Msg>
) => {
  if (
    options.status === "idle" ||
    options.status === "checking" ||
    options.status === "up_to_date"
  ) {
    return null
  }
  const targetLabel =
    options.channel === "dev" && options.latestCommit.length > 0
      ? options.latestCommit.slice(0, 7)
      : options.latestVersion
  const heading =
    options.status === "updating"
      ? options.detail || "Updating…"
      : options.status === "ready"
        ? options.detail || "Update ready"
        : options.status === "error"
          ? "Update failed"
          : targetLabel.length > 0
            ? `Update available (${targetLabel})`
            : "Update available"

  if (options.variant === "floating") {
    if (options.status !== "available") return null
    return h.div
      .key("web-update-banner")
      .attrs({
        "data-testid": options.testId ?? "web-update-banner",
        role: "status",
        "aria-live": "polite"
      })
      .class(
        "fixed bottom-14 right-4 z-50 flex items-center gap-2.5 rounded-lg border border-subtle bg-surface-elevated px-3 py-2 text-xs text-primary shadow-md"
      )
      .children(
        Icon(h, { name: "download", size: 14 }),
        h.span(heading),
        options.onApply !== undefined
          ? Button(h, {
              size: "xs",
              variant: "soft",
              color: "primary",
              attrs: { "data-testid": options.actionTestId ?? "web-update-reload" },
              onClick: options.onApply,
              children: "Reload"
            })
          : null
      )
  }

  const subtext =
    options.status === "error"
      ? options.detail ?? ""
      : options.status === "available"
        ? options.summary ?? ""
        : ""
  const actionLabel =
    options.status === "error"
      ? "Retry"
      : options.autoApplyMode === "external_store"
        ? "Open TestFlight"
        : options.autoApplyMode === "reload"
          ? "Reload"
          : "Update & Restart"

  return h.div
    .attrs({
      "data-slot": "sidebar-footer",
      "data-testid": options.testId ?? "app-update-banner",
      "data-update-status": options.status
    })
    .children(
      h.div
        .class(
          "flex flex-col gap-1.5 rounded-lg border border-subtle bg-surface-elevated px-2.5 py-2 text-xs"
        )
        .children(
          h.div.class("flex items-center gap-1.5 text-primary font-medium").children(
            options.status === "updating"
              ? LoadingIndicator(h, { size: 12, label: "Updating" })
              : Icon(h, {
                  name: options.status === "error" ? "alert-circle" : "download",
                  size: 13
                }),
            h.span.class("truncate").children(heading)
          ),
          subtext.length > 0
            ? h.div
                .class("truncate text-tertiary")
                .attrs({ title: subtext })
                .children(subtext)
            : null,
          options.status === "available" && options.canAutoApply && options.onApply !== undefined
            ? Button(h, {
                size: "xs",
                variant: "soft",
                color: "primary",
                block: true,
                attrs: { "data-testid": options.actionTestId ?? "app-update-apply" },
                onClick: options.onApply,
                children: actionLabel
              })
            : options.status === "error" && options.onRetry !== undefined
              ? Button(h, {
                  size: "xs",
                  variant: "soft",
                  color: "primary",
                  block: true,
                  attrs: { "data-testid": options.retryTestId ?? "app-update-retry" },
                  onClick: options.onRetry,
                  children: actionLabel
                })
              : null
        )
    )
}

export interface SidebarShellOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly ariaLabel: string
  readonly testId: string
  readonly landmark?: boolean | undefined
  readonly header: ReadonlyArray<UiSlot<Msg, R>>
  readonly content: ReadonlyArray<UiSlot<Msg, R>>
  readonly shelf?: UiSlot<Msg, R> | undefined
  readonly preFooter?: UiSlot<Msg, R> | undefined
  readonly footer: ReadonlyArray<UiSlot<Msg, R>>
  readonly footerTestId?: string | undefined
}

export const SidebarShell = <Msg, R = never>(
  h: Html.H<Msg>,
  options: SidebarShellOptions<Msg, R>
) => {
  const aside = h.aside
    .class("overflow-x-hidden")
    .attrs({
      "data-slot": "sidebar",
      ...(options.landmark
        ? {
            "data-workspace-landmark": "sidebar",
            tabindex: "-1"
          }
        : {}),
      "aria-label": options.ariaLabel,
      "data-testid": options.testId
    })
  const keyed = options.key !== undefined ? aside.key(options.key) : aside
  return keyed.children(
    h.div.attrs({ "data-slot": "sidebar-header" }).children(...options.header),
    h.div.attrs({ "data-slot": "sidebar-content-wrapper" }).children(
      h.div.attrs({ "data-slot": "sidebar-fade-top", "aria-hidden": "true" }),
      h.div.attrs({ "data-slot": "sidebar-content" }).children(...options.content),
      h.div.attrs({ "data-slot": "sidebar-fade-bottom", "aria-hidden": "true" })
    ),
    options.shelf ?? null,
    options.preFooter ?? null,
    h.div
      .attrs({
        "data-slot": "sidebar-footer",
        ...(options.footerTestId !== undefined ? { "data-testid": options.footerTestId } : {})
      })
      .children(...options.footer)
  )
}
