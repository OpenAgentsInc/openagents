import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "../Icon.ts"
import type { UiSlot } from "../types.ts"
import { ArcadeActivityIndicator } from "./ArcadeActivityIndicator.ts"

// ---------------------------------------------------------------------------
// ArcadeButton
// ---------------------------------------------------------------------------

export type ArcadeButtonPreset = "default" | "filled" | "reversed" | "hud"
export type ArcadeButtonSize = "xs" | "sm" | "md"

export interface ArcadeButtonOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly preset?: ArcadeButtonPreset | undefined
  readonly size?: ArcadeButtonSize | undefined
  readonly block?: boolean | undefined
  readonly loading?: boolean | undefined
  readonly selected?: boolean | undefined
  readonly text?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly disabled?: boolean | undefined
  readonly leftAccessory?: UiSlot<Msg, R> | undefined
  readonly rightAccessory?: UiSlot<Msg, R> | undefined
  readonly children?: UiSlot<Msg, R> | undefined
  readonly onClick?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
  readonly attrs?: Readonly<Record<string, string | undefined>> | undefined
}

export const ArcadeButton = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeButtonOptions<Msg, R>
) => {
  const preset = options.preset ?? "default"
  const isDisabled = Boolean(options.disabled || options.loading)
  const cls = options.className ? `oa-arcade-btn ${options.className}` : "oa-arcade-btn"
  const leadingSlot = options.loading
    ? ArcadeActivityIndicator(h, { type: "small", size: 14, strokeWidth: 2 })
    : options.leftAccessory
  let btn = h.button
    .class(cls)
    .attrs({
      ...options.attrs,
      type: "button",
      "aria-label": options.ariaLabel ?? options.attrs?.["aria-label"],
      ...(options.selected !== undefined
        ? { "aria-pressed": options.selected ? ("true" as const) : ("false" as const) }
        : {}),
      "data-preset": preset,
      "data-size": options.size,
      "data-block": options.block ? "true" : undefined,
      "data-selected": options.selected ? "true" : undefined,
      "data-loading": options.loading ? "true" : undefined,
      "data-testid": options.testId ?? options.attrs?.["data-testid"]
    })
    .prop("disabled", isDisabled)
    .children(
      leadingSlot !== undefined
        ? h.span.class("oa-arcade-btn-accessory").children(leadingSlot)
        : null,
      h.span.class("oa-arcade-btn-text").children(options.children ?? options.text ?? "Action"),
      options.rightAccessory !== undefined
        ? h.span.class("oa-arcade-btn-accessory").children(options.rightAccessory)
        : null
    )

  if (options.onClick !== undefined && !isDisabled) {
    btn = btn.on("click", options.onClick)
  }
  return options.key !== undefined ? btn.key(options.key) : btn
}

// ---------------------------------------------------------------------------
// ArcadeCard
// ---------------------------------------------------------------------------

export type ArcadeCardPreset = "default" | "reversed"
export type ArcadeCardAlignment =
  | "top"
  | "center"
  | "space-between"
  | "force-footer-bottom"

export interface ArcadeCardOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly preset?: ArcadeCardPreset | undefined
  readonly verticalAlignment?: ArcadeCardAlignment | undefined
  readonly heading?: string | undefined
  readonly content?: string | undefined
  readonly footer?: string | undefined
  readonly headingSlot?: UiSlot<Msg, R> | undefined
  readonly contentSlot?: UiSlot<Msg, R> | undefined
  readonly footerSlot?: UiSlot<Msg, R> | undefined
  readonly leftSlot?: UiSlot<Msg, R> | undefined
  readonly rightSlot?: UiSlot<Msg, R> | undefined
  readonly onClick?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ArcadeCard = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeCardOptions<Msg, R>
) => {
  const preset = options.preset ?? "reversed"
  const alignment = options.verticalAlignment ?? "top"
  const cls = options.className ? `oa-arcade-card ${options.className}` : "oa-arcade-card"

  const headerNode =
    options.headingSlot ??
    (options.heading !== undefined
      ? h.h3.class("oa-arcade-card-heading").children(options.heading)
      : null)
  const contentNode =
    options.contentSlot ??
    (options.content !== undefined
      ? h.p.class("oa-arcade-card-content").children(options.content)
      : null)
  const footerNode =
    options.footerSlot ??
    (options.footer !== undefined
      ? h.p.class("oa-arcade-card-footer").children(options.footer)
      : null)

  const bodyStack =
    alignment === "force-footer-bottom"
      ? h.div
          .class("oa-arcade-card-body")
          .attrs({ "data-align": alignment })
          .children(
            h.div.class("oa-arcade-card-top-group").children(headerNode, contentNode),
            footerNode
          )
      : h.div
          .class("oa-arcade-card-body")
          .attrs({ "data-align": alignment })
          .children(headerNode, contentNode, footerNode)

  const children = [
    options.leftSlot !== undefined
      ? h.div.class("oa-arcade-card-side").children(options.leftSlot)
      : null,
    bodyStack,
    options.rightSlot !== undefined
      ? h.div.class("oa-arcade-card-side").children(options.rightSlot)
      : null
  ]

  if (options.onClick !== undefined) {
    const btn = h.button
      .class(cls)
      .attrs({
        type: "button",
        "data-preset": preset,
        "data-interactive": "true",
        "data-testid": options.testId
      })
      .on("click", options.onClick)
      .children(...children)
    return options.key !== undefined ? btn.key(options.key) : btn
  }

  const card = h.article
    .class(cls)
    .attrs({
      "data-preset": preset,
      "data-testid": options.testId
    })
    .children(...children)
  return options.key !== undefined ? card.key(options.key) : card
}

// ---------------------------------------------------------------------------
// ArcadeDrawerIconButton & ArcadeHeader
// ---------------------------------------------------------------------------

export interface ArcadeDrawerIconButtonOptions<Msg> {
  readonly key?: string | undefined
  readonly open: boolean
  readonly onClick: Msg
  readonly ariaLabel?: string | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ArcadeDrawerIconButton = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeDrawerIconButtonOptions<Msg>
) => {
  const cls = options.className
    ? `oa-arcade-drawer-btn ${options.className}`
    : "oa-arcade-drawer-btn"
  const node = h.button
    .class(cls)
    .attrs({
      type: "button",
      "aria-label": options.ariaLabel ?? (options.open ? "Close menu" : "Open menu"),
      "aria-expanded": options.open ? "true" : "false",
      "data-open": options.open ? "true" : "false",
      "data-testid": options.testId
    })
    .on("click", options.onClick)
    .children(
      h.span.class("oa-arcade-drawer-bar").attrs({ "aria-hidden": "true", "data-bar": "top" }),
      h.span.class("oa-arcade-drawer-bar").attrs({ "aria-hidden": "true", "data-bar": "mid" }),
      h.span.class("oa-arcade-drawer-bar").attrs({ "aria-hidden": "true", "data-bar": "bot" })
    )
  return options.key !== undefined ? node.key(options.key) : node
}

export interface ArcadeHeaderOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly title?: string | undefined
  readonly titleMode?: "center" | "flex" | undefined
  readonly accentTitle?: boolean | undefined
  readonly leftIcon?: IconName | undefined
  readonly leftText?: string | undefined
  readonly leftAriaLabel?: string | undefined
  readonly leftActionSlot?: UiSlot<Msg, R> | undefined
  readonly onLeftClick?: Msg | undefined
  readonly rightIcon?: IconName | undefined
  readonly rightText?: string | undefined
  readonly rightAriaLabel?: string | undefined
  readonly rightActionSlot?: UiSlot<Msg, R> | undefined
  readonly onRightClick?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

const renderHeaderSide = <Msg, R>(
  h: Html.H<Msg>,
  side: "left" | "right",
  slot: UiSlot<Msg, R> | undefined,
  text: string | undefined,
  icon: IconName | undefined,
  ariaLabel: string | undefined,
  onClick: Msg | undefined,
  testId: string | undefined
) => {
  if (slot !== undefined) {
    return h.div.class("oa-arcade-header-slot").children(slot)
  }
  if (text !== undefined || icon !== undefined) {
    let btn = h.button
      .class("oa-arcade-header-action")
      .attrs({
        type: "button",
        "aria-label": ariaLabel ?? text ?? (side === "left" ? "Back" : "More"),
        "data-testid": testId ? `${testId}-${side}` : undefined
      })
      .prop("disabled", onClick === undefined)
      .children(
        text !== undefined
          ? h.span.children(text)
          : Icon(h, { name: icon ?? "chevron-left", size: 20 })
      )
    if (onClick !== undefined) {
      btn = btn.on("click", onClick)
    }
    return btn
  }
  return h.span.class("oa-arcade-header-spacer").attr("aria-hidden", "true")
}

export const ArcadeHeader = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeHeaderOptions<Msg, R>
) => {
  const mode = options.titleMode ?? "center"
  const cls = options.className ? `oa-arcade-header ${options.className}` : "oa-arcade-header"
  const node = h.header
    .class(cls)
    .attrs({
      "data-title-mode": mode,
      "data-testid": options.testId
    })
    .children(
      renderHeaderSide(
        h,
        "left",
        options.leftActionSlot,
        options.leftText,
        options.leftIcon,
        options.leftAriaLabel,
        options.onLeftClick,
        options.testId
      ),
      options.title !== undefined
        ? h.div
            .class("oa-arcade-header-title-wrap")
            .attrs({ "data-title-mode": mode })
            .children(
              h.h2
                .class("oa-arcade-header-title")
                .attrs({ "data-accent-font": options.accentTitle ? "true" : undefined })
                .children(options.title)
            )
        : null,
      renderHeaderSide(
        h,
        "right",
        options.rightActionSlot,
        options.rightText,
        options.rightIcon,
        options.rightAriaLabel,
        options.onRightClick,
        options.testId
      )
    )
  return options.key !== undefined ? node.key(options.key) : node
}

// ---------------------------------------------------------------------------
// ArcadeToggle (checkbox | switch | radio)
// ---------------------------------------------------------------------------

export type ArcadeToggleVariant = "checkbox" | "switch" | "radio"

export interface ArcadeToggleOptions<Msg> {
  readonly key?: string | undefined
  readonly variant?: ArcadeToggleVariant | undefined
  readonly value: boolean
  readonly onChange: (next: boolean) => Msg
  readonly label?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly labelPosition?: "left" | "right" | undefined
  readonly helper?: string | undefined
  readonly status?: "error" | "disabled" | undefined
  readonly disabled?: boolean | undefined
  readonly switchAccessibilityMode?: "text" | "icon" | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ArcadeToggle = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeToggleOptions<Msg>
) => {
  const variant = options.variant ?? "checkbox"
  const isDisabled = Boolean(options.disabled || options.status === "disabled")
  const labelPos = options.labelPosition ?? "right"
  const cls = options.className ? `oa-arcade-toggle ${options.className}` : "oa-arcade-toggle"

  const indicator =
    variant === "switch"
      ? h.span
          .class("oa-arcade-toggle-track")
          .attrs({ "aria-hidden": "true", "data-on": options.value ? "true" : "false" })
          .children(
            options.switchAccessibilityMode === "icon"
              ? h.span.class("oa-arcade-toggle-a11y").children(
                  Icon(h, { name: options.value ? "eye" : "eye-off", size: 14 })
                )
              : options.switchAccessibilityMode === "text"
                ? h.span
                    .class("oa-arcade-toggle-a11y")
                    .children(options.value ? "|" : "o")
                : null,
            h.span.class("oa-arcade-toggle-knob")
          )
      : variant === "radio"
        ? h.span
            .class("oa-arcade-toggle-radio")
            .attrs({ "aria-hidden": "true", "data-on": options.value ? "true" : "false" })
            .children(h.span.class("oa-arcade-toggle-dot"))
        : h.span
            .class("oa-arcade-toggle-box")
            .attrs({ "aria-hidden": "true", "data-on": options.value ? "true" : "false" })
            .children(options.value ? Icon(h, { name: "check", size: 14 }) : null)

  const labelEl =
    options.label !== undefined
      ? h.span.class("oa-arcade-toggle-label").children(options.label)
      : null

  let controlBtn = h.button
    .class("oa-arcade-toggle-btn")
    .attrs({
      type: "button",
      role: variant,
      "aria-checked": options.value ? "true" : "false",
      "aria-label": options.ariaLabel ?? options.label ?? variant,
      "data-variant": variant,
      "data-on": options.value ? "true" : "false",
      "data-status": options.status,
      "data-testid": options.testId
    })
    .prop("disabled", isDisabled)
    .children(
      labelPos === "left" ? labelEl : null,
      indicator,
      labelPos === "right" ? labelEl : null
    )

  if (!isDisabled) {
    controlBtn = controlBtn.on("click", options.onChange(!options.value))
  }

  const wrapper = h.div
    .class(cls)
    .attrs({ "data-status": options.status })
    .children(
      controlBtn,
      options.helper !== undefined
        ? h.p.class("oa-arcade-toggle-helper").children(options.helper)
        : null
    )

  return options.key !== undefined ? wrapper.key(options.key) : wrapper
}

// ---------------------------------------------------------------------------
// ArcadeTextField
// ---------------------------------------------------------------------------

export interface ArcadeTextFieldOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly value: string
  readonly onInput?: ((value: string) => Msg | undefined) | undefined
  readonly label?: string | undefined
  readonly placeholder?: string | undefined
  readonly helper?: string | undefined
  readonly status?: "error" | "disabled" | undefined
  readonly disabled?: boolean | undefined
  readonly multiline?: boolean | undefined
  readonly leftAccessory?: UiSlot<Msg, R> | undefined
  readonly rightAccessory?: UiSlot<Msg, R> | undefined
  readonly ariaLabel?: string | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ArcadeTextField = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeTextFieldOptions<Msg, R>
) => {
  const isDisabled = Boolean(options.disabled || options.status === "disabled")
  const isError = options.status === "error"
  const cls = options.className ? `oa-arcade-field ${options.className}` : "oa-arcade-field"
  const ariaName = options.ariaLabel ?? options.label ?? options.placeholder ?? "Text input"

  const onInput = options.onInput
  const inputNode = options.multiline
    ? (() => {
        const el = h.textarea
          .class("oa-arcade-field-input")
          .attrs({
            rows: "3",
            placeholder: options.placeholder,
            "aria-label": ariaName,
            "aria-invalid": isError ? "true" : undefined,
            "data-testid": options.testId
          })
          .prop("disabled", isDisabled)
          .value(options.value)
        return onInput !== undefined ? el.on("input", ({ value }) => onInput(value)) : el
      })()
    : (() => {
        const el = h.input
          .class("oa-arcade-field-input")
          .attrs({
            type: "text",
            placeholder: options.placeholder,
            "aria-label": ariaName,
            "aria-invalid": isError ? "true" : undefined,
            "data-testid": options.testId
          })
          .prop("disabled", isDisabled)
          .value(options.value)
        return onInput !== undefined ? el.on("input", ({ value }) => onInput(value)) : el
      })()

  const node = h.div
    .class(cls)
    .attrs({
      "data-status": options.status,
      "data-disabled": isDisabled ? "true" : undefined
    })
    .children(
      options.label !== undefined
        ? h.label.class("oa-arcade-field-label").children(options.label)
        : null,
      h.div
        .class("oa-arcade-field-box")
        .attrs({ "data-status": options.status })
        .children(
          options.leftAccessory !== undefined
            ? h.span.class("oa-arcade-field-accessory").children(options.leftAccessory)
            : null,
          inputNode,
          options.rightAccessory !== undefined
            ? h.span.class("oa-arcade-field-accessory").children(options.rightAccessory)
            : null
        ),
      options.helper !== undefined
        ? h.p.class("oa-arcade-field-helper").children(options.helper)
        : null
    )

  return options.key !== undefined ? node.key(options.key) : node
}

// ---------------------------------------------------------------------------
// ArcadeListItem
// ---------------------------------------------------------------------------

export interface ArcadeListItemOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly text?: string | undefined
  readonly topSeparator?: boolean | undefined
  readonly bottomSeparator?: boolean | undefined
  readonly leftIcon?: IconName | undefined
  readonly rightIcon?: IconName | undefined
  readonly leftSlot?: UiSlot<Msg, R> | undefined
  readonly rightSlot?: UiSlot<Msg, R> | undefined
  readonly children?: UiSlot<Msg, R> | undefined
  readonly onClick?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ArcadeListItem = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeListItemOptions<Msg, R>
) => {
  const cls = options.className ? `oa-arcade-list-item ${options.className}` : "oa-arcade-list-item"
  const inner = [
    options.leftSlot !== undefined
      ? h.span.class("oa-arcade-list-side").children(options.leftSlot)
      : options.leftIcon !== undefined
        ? h.span.class("oa-arcade-list-side").children(Icon(h, { name: options.leftIcon, size: 16 }))
        : null,
    h.span.class("oa-arcade-list-text").children(options.children ?? options.text ?? ""),
    options.rightSlot !== undefined
      ? h.span.class("oa-arcade-list-side").children(options.rightSlot)
      : options.rightIcon !== undefined
        ? h.span.class("oa-arcade-list-side").children(Icon(h, { name: options.rightIcon, size: 16 }))
        : null
  ]

  const content =
    options.onClick !== undefined
      ? h.button
          .class("oa-arcade-list-row")
          .attrs({ type: "button", "data-testid": options.testId })
          .on("click", options.onClick)
          .children(...inner)
      : h.div
          .class("oa-arcade-list-row")
          .attrs({ "data-testid": options.testId })
          .children(...inner)

  const wrapper = h.div
    .class(cls)
    .attrs({
      "data-sep-top": options.topSeparator ? "true" : undefined,
      "data-sep-bottom": options.bottomSeparator ? "true" : undefined
    })
    .children(content)

  return options.key !== undefined ? wrapper.key(options.key) : wrapper
}

// ---------------------------------------------------------------------------
// ArcadeScreenWithSidebar
// ---------------------------------------------------------------------------

export interface ArcadeRailPin<Msg> {
  readonly id: string
  readonly icon: IconName
  readonly label: string
  readonly active?: boolean | undefined
  readonly onClick: Msg
}

export interface ArcadeScreenWithSidebarOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly title: string
  readonly sidebarOpen: boolean
  readonly onToggleSidebar: Msg
  readonly pins: ReadonlyArray<ArcadeRailPin<Msg>>
  readonly onRightAction?: Msg | undefined
  readonly rightActionIcon?: IconName | undefined
  readonly rightActionLabel?: string | undefined
  readonly children: UiSlot<Msg, R>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ArcadeScreenWithSidebar = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeScreenWithSidebarOptions<Msg, R>
) => {
  const testId = options.testId ?? "arcade-screen-sidebar"
  const cls = options.className
    ? `oa-arcade-shell ${options.className}`
    : "oa-arcade-shell"

  const node = h.div
    .class(cls)
    .attrs({
      "data-sidebar-open": options.sidebarOpen ? "true" : "false",
      "data-testid": testId
    })
    .children(
      h.aside
        .class("oa-arcade-shell-rail")
        .attrs({
          "aria-label": "Channels rail",
          "data-open": options.sidebarOpen ? "true" : "false"
        })
        .children(
          options.pins.map((pin) =>
            h.button
              .key(pin.id)
              .class("oa-arcade-shell-pin")
              .attrs({
                type: "button",
                "aria-label": pin.label,
                "aria-pressed": pin.active ? "true" : "false",
                "data-active": pin.active ? "true" : "false",
                "data-testid": `${testId}-pin-${pin.id}`
              })
              .on("click", pin.onClick)
              .children(Icon(h, { name: pin.icon, size: 20 }))
          )
        ),
      h.div.class("oa-arcade-shell-stage").children(
        ArcadeHeader(h, {
          title: options.title,
          leftActionSlot: ArcadeDrawerIconButton(h, {
            open: options.sidebarOpen,
            onClick: options.onToggleSidebar,
            testId: `${testId}-drawer-toggle`
          }),
          rightIcon: options.rightActionIcon ?? "plus",
          rightAriaLabel: options.rightActionLabel ?? "New message",
          onRightClick: options.onRightAction,
          testId: `${testId}-header`
        }),
        h.div.class("oa-arcade-shell-body").children(options.children)
      )
    )

  return options.key !== undefined ? node.key(options.key) : node
}

// ---------------------------------------------------------------------------
// ArcadeEmptyState
// ---------------------------------------------------------------------------

export interface ArcadeEmptyStateOptions<Msg> {
  readonly key?: string | undefined
  readonly icon?: IconName | undefined
  readonly heading: string
  readonly content?: string | undefined
  readonly buttonLabel?: string | undefined
  readonly onButtonClick?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ArcadeEmptyState = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeEmptyStateOptions<Msg>
) => {
  const cls = options.className ? `oa-arcade-empty ${options.className}` : "oa-arcade-empty"
  const node = h.div
    .class(cls)
    .attrs({ "data-testid": options.testId })
    .children(
      h.span
        .class("oa-arcade-empty-glyph")
        .attr("aria-hidden", "true")
        .children(Icon(h, { name: options.icon ?? "inbox", size: 20 })),
      h.h3.class("oa-arcade-empty-heading").children(options.heading),
      options.content !== undefined
        ? h.p.class("oa-arcade-empty-content").children(options.content)
        : null,
      options.buttonLabel !== undefined
        ? ArcadeButton(h, {
            preset: "hud",
            text: options.buttonLabel,
            onClick: options.onButtonClick,
            testId: options.testId ? `${options.testId}-cta` : undefined
          })
        : null
    )
  return options.key !== undefined ? node.key(options.key) : node
}
