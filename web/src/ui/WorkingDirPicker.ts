import { UiSchema } from "@effect/ui"
import { Menu as KitMenu } from "@effect/ui-kit"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { Icon } from "./Icon.ts"

const BROWSE_VALUE = "__oa_pick_working_dir__"

export const formatWorkingDirPath = (rawPath: string): string => {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) return ""
  const posixHome = /^\/(?:Users|home)\/[^/]+(\/.*)?$/.exec(trimmed)
  if (posixHome) {
    const rest = posixHome[1] ?? ""
    return rest.length === 0 || rest === "/" ? "~" : `~${rest}`
  }
  const winHome = /^[A-Za-z]:[/\\]Users[/\\][^/\\]+([/\\].*)?$/.exec(trimmed)
  if (winHome) {
    const rest = (winHome[1] ?? "").replace(/\\/g, "/").replace(/\/+$/, "")
    return rest.length === 0 ? "~" : `~${rest}`
  }
  return trimmed
}

export const formatWorkingDirLabel = (rawPath: string): string => {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) return "Choose folder"
  if (/^[A-Za-z]:[/\\]?$/.test(trimmed)) {
    return `${trimmed[0]!.toUpperCase()}:\\`
  }
  const withoutTrailing = trimmed.replace(/[/\\]+$/, "")
  if (withoutTrailing.length === 0) return "/"
  if (/^\/(?:Users|home)\/[^/]+$/.test(withoutTrailing)) return "~"
  if (/^[A-Za-z]:[/\\]Users[/\\][^/\\]+$/.test(withoutTrailing)) return "~"
  const lastSlash = Math.max(withoutTrailing.lastIndexOf("/"), withoutTrailing.lastIndexOf("\\"))
  return lastSlash >= 0 && lastSlash + 1 < withoutTrailing.length
    ? withoutTrailing.slice(lastSlash + 1)
    : withoutTrailing
}

export const WorkingDirPickerProps = Schema.Struct({
  cwd: Schema.String,
  recentCwds: Schema.Array(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type WorkingDirPickerProps = typeof WorkingDirPickerProps.Type

export const WorkingDirPickerEvents = UiSchema.TaggedEnum({
  RequestedBrowse: {},
  SelectedDirectory: { path: Schema.String }
})
export type WorkingDirPickerEvents = typeof WorkingDirPickerEvents.Type

const WorkingDirPickerModel = Schema.Struct({
  open: Schema.Boolean
})

const WorkingDirPickerMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  PickedItem: { value: Schema.String }
})

/**
 * Quiet composer-strip working directory selector:
 * displays a compact folder trigger directly below the composer and opens an
 * upward popover listing recent directories plus a native folder picker action.
 */
export const WorkingDirPicker = Html.component({
  name: "WorkingDirPicker",
  props: WorkingDirPickerProps,
  model: WorkingDirPickerModel,
  message: WorkingDirPickerMessage,
  events: WorkingDirPickerEvents,
  restore: false
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpen: ($) => ($.props.disabled ? $.model : $.evolve({ open: true })),
    RequestedClose: ($) => $.evolve({ open: false }),
    PickedItem: ($, { value }) => {
      if (value === BROWSE_VALUE) {
        return $.evolve({ open: false }).emit(WorkingDirPickerEvents.RequestedBrowse())
      }
      return $.evolve({ open: false }).emit(WorkingDirPickerEvents.SelectedDirectory({ path: value }))
    }
  },
  view: (h, model) => {
    const props = h.props
    const activeCwd = props.cwd.trim()
    const directories: Array<string> = []
    if (activeCwd.length > 0) {
      directories.push(activeCwd)
    }
    for (const candidate of props.recentCwds) {
      const cleaned = candidate.trim()
      if (cleaned.length > 0 && !directories.includes(cleaned)) {
        directories.push(cleaned)
      }
    }

    const menuItems = [
      ...directories.map((dir) => ({
        value: dir,
        label: formatWorkingDirLabel(dir)
      })),
      {
        value: BROWSE_VALUE,
        label: "Choose folder…"
      }
    ]

    const triggerLabel = formatWorkingDirLabel(activeCwd)
    const triggerTitle = activeCwd.length > 0 ? formatWorkingDirPath(activeCwd) : "Choose working directory"
    const isDisabled = props.disabled === true

    return KitMenu(h, {
      props: {
        open: isDisabled ? false : model.open,
        items: menuItems,
        side: "top",
        align: "start",
        sideOffset: 6,
        disabled: isDisabled
      },
      onEmit: {
        RequestedOpen: () => WorkingDirPickerMessage.RequestedOpen(),
        RequestedClose: () => WorkingDirPickerMessage.RequestedClose(),
        Picked: ({ value }) => WorkingDirPickerMessage.PickedItem({ value }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined
      },
      view: (menu) =>
        h.div.class("oa-cwd-picker").children(
          menu
            .trigger({
              element: h.button.class("oa-cwd-trigger").attrs({
                type: "button",
                title: triggerTitle,
                "aria-label": `Working directory: ${triggerTitle}`,
                "data-testid": props.testId ?? "working-dir-trigger"
              })
            })
            .children(
              Icon(h, { name: "folder", size: 12, className: "oa-cwd-trigger-icon" }),
              h.span.class("oa-cwd-trigger-label").children(triggerLabel),
              Icon(h, { name: "chevron-down", size: 12, className: "oa-cwd-trigger-chevron" })
            ),
          menu.positioner(h.div.class("oa-positioner")).children(
            menu
              .popup(
                h.div
                  .class("oa-menu-popup oa-cwd-popup")
                  .attrs({ "data-testid": "working-dir-popup" })
              )
              .children(
                h.div.class("oa-cwd-group-label").children("Working directory"),
                ...directories.map((dir) => {
                  const isActive = dir === activeCwd
                  const label = formatWorkingDirLabel(dir)
                  const prettyPath = formatWorkingDirPath(dir)
                  return menu
                    .item({
                      element: h.div.class("oa-menu-item oa-cwd-item").attrs({
                        "data-active": isActive ? "true" : undefined,
                        title: prettyPath
                      }),
                      value: dir
                    })
                    .children(
                      Icon(h, { name: "folder", size: 13, className: "oa-cwd-item-icon" }),
                      h.span.class("oa-cwd-item-main").children(
                        h.span.class("oa-cwd-item-name").children(label),
                        prettyPath !== label
                          ? h.span.class("oa-cwd-item-path").children(prettyPath)
                          : null
                      ),
                      isActive
                        ? Icon(h, { name: "check", size: 13, className: "oa-cwd-item-check" })
                        : null
                    )
                }),
                directories.length > 0
                  ? menu.separator(h.div.class("oa-menu-separator").key("cwd-sep"))
                  : null,
                menu
                  .item({
                    element: h.div.class("oa-menu-item oa-cwd-item oa-cwd-browse").attrs({
                      "data-testid": "working-dir-browse"
                    }),
                    value: BROWSE_VALUE
                  })
                  .children(
                    Icon(h, { name: "folder-plus", size: 13, className: "oa-cwd-item-icon" }),
                    h.span.class("oa-cwd-item-name").children("Choose folder…")
                  )
              )
          )
        )
    })
  }
})
