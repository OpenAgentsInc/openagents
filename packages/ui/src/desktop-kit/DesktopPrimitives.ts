import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "../Icon.ts"
import type { UiSlot } from "../types.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"

export type DesktopButtonVariant = "primary" | "secondary" | "ghost" | "brand" | "danger"
export type DesktopButtonSize = "xxs" | "sm" | "base"

export interface DesktopButtonOptions<Msg> {
  readonly variant?: DesktopButtonVariant | undefined
  readonly size?: DesktopButtonSize | undefined
  readonly iconOnly?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly pressed?: boolean | undefined
  readonly shortcut?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly testId?: string | undefined
  readonly onClick?: (() => Msg) | undefined
  readonly children: UiSlot<Msg>
}

export const DesktopButton = <Msg>(
  h: Html.H<Msg>,
  options: DesktopButtonOptions<Msg>
) => {
  const variant = options.variant ?? "secondary"
  const size = options.size ?? "base"
  const classes = [
    "dk-btn dk-focus-ring",
    variant === "primary"
      ? "dk-btn--primary"
      : variant === "brand"
        ? "dk-btn--brand"
        : variant === "ghost"
          ? "dk-btn--ghost"
          : variant === "danger"
            ? "dk-btn--danger"
            : "",
    size === "sm" ? "dk-btn--sm" : size === "xxs" ? "dk-btn--xxs" : "",
    options.iconOnly ? (size === "sm" ? "dk-btn--icon-sm" : "dk-btn--icon") : ""
  ]
    .filter(Boolean)
    .join(" ")

  const el = primitiveButton(h).class(classes).attrs({
    type: "button",
    disabled: options.disabled ? "" : undefined,
    "aria-pressed": options.pressed !== undefined ? (options.pressed ? "true" : "false") : undefined,
    "aria-label": options.ariaLabel,
    "data-testid": options.testId
  })

  const wired = options.onClick !== undefined ? el.on("click", () => options.onClick!()) : el
  return wired.children(
    options.children,
    options.shortcut !== undefined ? h.span.key("btn-kbd").class("dk-kbd").children(options.shortcut) : null
  )
}

export interface DesktopSwitchOptions<Msg> {
  readonly checked: boolean
  readonly label?: string | undefined
  readonly testId?: string | undefined
  readonly onToggle: () => Msg
}

export const DesktopSwitch = <Msg>(
  h: Html.H<Msg>,
  options: DesktopSwitchOptions<Msg>
) =>
  h.label.class("inline-flex items-center gap-2 cursor-pointer select-none").children(
    primitiveButton(h)
      .class("dk-switch dk-focus-ring")
      .attrs({
        type: "button",
        role: "switch",
        "aria-checked": options.checked ? "true" : "false",
        "aria-label": options.label ?? "Toggle",
        "data-testid": options.testId
      })
      .on("click", () => options.onToggle())
      .children(h.span.class("dk-switch-knob")),
    options.label !== undefined
      ? h.span.key("sw-label").class("text-xs").children(options.label)
      : null
  )

export const DesktopDiffIndicator = <Msg>(
  h: Html.H<Msg>,
  added: number,
  removed: number,
  testId?: string
) =>
  h.span
    .class("dk-diff-indicator")
    .attrs({ "data-testid": testId })
    .children(
      h.span.class("dk-diff-indicator__add").children(`+${added}`),
      h.span.class("dk-diff-indicator__del").children(`-${removed}`)
    )

export const DesktopActivityDots = <Msg>(
  h: Html.H<Msg>,
  size: "sm" | "md" = "sm"
) =>
  h.span
    .class(size === "md" ? "dk-dframe-dots dk-dframe-dots--md" : "dk-dframe-dots")
    .attrs({ "aria-label": "Running" })
    .children(
      h.span.class("dk-dframe-dot"),
      h.span.class("dk-dframe-dot"),
      h.span.class("dk-dframe-dot")
    )

export interface DesktopBannerOptions<Msg> {
  readonly tone?: "neutral" | "accent" | "warning" | "danger" | undefined
  readonly icon?: IconName | undefined
  readonly title: string
  readonly description?: string | undefined
  readonly action?: UiSlot<Msg> | null | undefined
  readonly testId?: string | undefined
}

export const DesktopBanner = <Msg>(
  h: Html.H<Msg>,
  options: DesktopBannerOptions<Msg>
) => {
  const tone = options.tone ?? "neutral"
  const cls =
    tone === "accent"
      ? "dk-banner dk-banner--accent"
      : tone === "warning"
        ? "dk-banner dk-banner--warning"
        : tone === "danger"
          ? "dk-banner dk-banner--danger"
          : "dk-banner"

  return h.div.class(cls).attrs({ "data-testid": options.testId }).children(
    h.div.class("flex items-start gap-2 min-w-0").children(
      options.icon !== undefined
        ? h.span.key("bn-icon").class("mt-0.5 shrink-0").children(Icon(h, { name: options.icon, size: 14 }))
        : null,
      h.div.class("flex flex-col gap-0.5 min-w-0").children(
        h.span.class("font-medium").children(options.title),
        options.description !== undefined
          ? h.span.key("bn-desc").class("opacity-80").children(options.description)
          : null
      )
    ),
    options.action !== undefined && options.action !== null
      ? h.div.key("bn-act").class("shrink-0").children(options.action)
      : null
  )
}

export interface DesktopUsageMeterOptions {
  readonly label: string
  readonly valueLabel: string
  readonly percent: number
  readonly tone?: "accent" | "warn" | "clay" | undefined
  readonly testId?: string | undefined
}

export const DesktopUsageMeter = <Msg>(
  h: Html.H<Msg>,
  options: DesktopUsageMeterOptions
) => {
  const clamped = Math.max(0, Math.min(100, options.percent))
  const fillClass =
    options.tone === "warn"
      ? "dk-meter-fill dk-meter-fill--warn"
      : options.tone === "clay"
        ? "dk-meter-fill dk-meter-fill--clay"
        : "dk-meter-fill"

  return h.div.class("flex flex-col gap-1.5").attrs({ "data-testid": options.testId }).children(
    h.div.class("flex items-center justify-between gap-2 text-xs").children(
      h.span.class("font-medium").children(options.label),
      h.span.class("font-mono opacity-75").children(options.valueLabel)
    ),
    h.div
      .class("dk-meter-track")
      .attrs({
        role: "meter",
        "aria-valuemin": "0",
        "aria-valuemax": "100",
        "aria-valuenow": String(clamped),
        "aria-label": options.label
      })
      .children(h.div.class(fillClass).attrs({ style: `width:${clamped}%` }))
  )
}

export interface DesktopComposerDockOptions<Msg> {
  readonly notice?: string | null | undefined
  readonly queuedTurn?: string | null | undefined
  readonly quoteText?: string | null | undefined
  readonly attachments: ReadonlyArray<{ readonly id: string; readonly label: string; readonly kind: "file" | "image" }>
  readonly workspaceLabel: string
  readonly branchLabel: string
  readonly diffAdded: number
  readonly diffRemoved: number
  readonly onDismissQueued?: (() => Msg) | undefined
  readonly onDismissQuote?: (() => Msg) | undefined
  readonly onRemoveAttachment?: ((id: string) => Msg) | undefined
  readonly composerCard: UiSlot<Msg>
}

export const DesktopComposerDock = <Msg>(
  h: Html.H<Msg>,
  options: DesktopComposerDockOptions<Msg>
) =>
  h.div.class("dk-composer-dock").attrs({ "data-testid": "dk-composer-dock" }).children(
    options.notice !== undefined && options.notice !== null
      ? h.div.key("dock-notice").class("dk-composer-notices").children(
          DesktopBanner(h, {
            tone: "accent",
            icon: "info",
            title: options.notice,
            testId: "dk-composer-notice"
          })
        )
      : null,
    options.queuedTurn !== undefined && options.queuedTurn !== null
      ? h.div.key("dock-queued").class("dk-composer-queued").attrs({ "data-testid": "dk-composer-queued" }).children(
          h.div.class("flex items-center gap-2 min-w-0").children(
            DesktopActivityDots(h, "sm"),
            h.span.class("dk-badge").children("Queued"),
            h.span.class("truncate opacity-85").children(options.queuedTurn)
          ),
          options.onDismissQueued !== undefined
            ? DesktopButton(h, {
                variant: "ghost",
                size: "xxs",
                iconOnly: true,
                ariaLabel: "Cancel queued turn",
                testId: "dk-composer-queued-dismiss",
                onClick: options.onDismissQueued,
                children: Icon(h, { name: "x", size: 12 })
              })
            : null
        )
      : null,
    options.quoteText !== undefined && options.quoteText !== null
      ? h.div.key("dock-quote").class("dk-composer-quote").attrs({ "data-testid": "dk-composer-quote" }).children(
          h.div.class("flex items-center gap-2 min-w-0").children(
            Icon(h, { name: "quote", size: 12 }),
            h.span.class("truncate").children(options.quoteText)
          ),
          options.onDismissQuote !== undefined
            ? DesktopButton(h, {
                variant: "ghost",
                size: "xxs",
                iconOnly: true,
                ariaLabel: "Remove quote",
                testId: "dk-composer-quote-dismiss",
                onClick: options.onDismissQuote,
                children: Icon(h, { name: "x", size: 12 })
              })
            : null
        )
      : null,
    options.attachments.length > 0
      ? h.div.key("dock-attachments").class("mb-2 flex flex-wrap items-center gap-1.5").children(
          options.attachments.map((att) =>
            h.span
              .key(`att-${att.id}`)
              .class("dk-attachment-chip")
              .attrs({ "data-testid": `dk-attachment-${att.id}` })
              .children(
                Icon(h, { name: att.kind === "image" ? "image" : "file-code", size: 12 }),
                h.span(att.label),
                options.onRemoveAttachment !== undefined
                  ? primitiveButton(h)
                      .class("dk-btn dk-btn--ghost dk-btn--xxs dk-focus-ring")
                      .attrs({
                        type: "button",
                        "aria-label": `Remove ${att.label}`,
                        "data-testid": `dk-attachment-remove-${att.id}`
                      })
                      .on("click", () => options.onRemoveAttachment!(att.id))
                      .children(Icon(h, { name: "x", size: 11 }))
                  : null
              )
          )
        )
      : null,
    h.div.key("dock-card").class("dk-composer-card").children(options.composerCard),
    h.div.key("dock-chin").class("dk-composer-chin").attrs({ "data-testid": "dk-composer-chin" }).children(
      h.div.class("flex flex-wrap items-center gap-2").children(
        h.span.class("inline-flex items-center gap-1.5").children(
          Icon(h, { name: "folder", size: 12 }),
          h.span.class("font-mono").children(options.workspaceLabel)
        ),
        h.span.class("inline-flex items-center gap-1").children(
          Icon(h, { name: "git-branch", size: 12 }),
          h.span.class("font-mono").children(options.branchLabel)
        ),
        DesktopDiffIndicator(h, options.diffAdded, options.diffRemoved, "dk-chin-diff")
      ),
      h.span.class("dk-badge").children("Local worktree · Clean")
    )
  )
