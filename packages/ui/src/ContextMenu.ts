import { ContextMenu as KitContextMenu } from "effect/ui/kit"
import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"
import { shouldSuppressOutsidePressOnWindowRefocus } from "./dom/outsidePressGuard.ts"
import type { UiSlot } from "./types.ts"

export interface ContextMenuItem {
  readonly value: string
  readonly label: string
  readonly icon?: IconName | undefined
  readonly disabled?: boolean | undefined
  readonly danger?: boolean | undefined
  readonly separatorBefore?: boolean | undefined
}

export interface ContextMenuOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly open: boolean
  readonly items: readonly ContextMenuItem[]
  readonly onOpen: Msg
  readonly onClose: Msg
  readonly onPick: (value: string) => Msg
  readonly triggerClassName?: string | undefined
  readonly testId?: string | undefined
  readonly children: UiSlot<Msg, R>
}

/**
 * Right-click and touch long-press context menu backed by `@effect/ui-kit`'s `ContextMenu`.
 *
 * Suppresses the native browser menu, handles Shift+F10 / Menu key keyboard opening,
 * renders in the top layer positioned at the pointer, and restores focus on close.
 */
export const ContextMenu = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ContextMenuOptions<Msg, R>
) =>
  KitContextMenu(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      open: options.open,
      items: options.items.map((item) => ({
        value: item.value,
        label: item.label,
        ...(item.disabled !== undefined ? { disabled: item.disabled } : {})
      }))
    },
    onEmit: {
      RequestedOpen: () => options.onOpen,
      RequestedClose: () =>
        shouldSuppressOutsidePressOnWindowRefocus() ? undefined : options.onClose,
      Picked: ({ value }) => options.onPick(value),
      Highlighted: () => undefined,
      Settled: () => undefined
    },
    view: (contextMenu) =>
      h.span.class("contents").children(
        contextMenu
          .trigger(
            h.div
              .class(options.triggerClassName ?? "")
              .attrs({
                "data-testid": options.testId
                  ? `${options.testId}-trigger`
                  : "oa-context-menu-trigger"
              })
          )
          .children(options.children),
        contextMenu.positioner(h.div.class("oa-positioner")).children(
          contextMenu
            .popup(
              h.div.class("oa-menu-popup").attrs({
                "data-testid": options.testId ?? "oa-context-menu-popup"
              })
            )
            .children(
              options.items.flatMap((item) => [
                item.separatorBefore
                  ? contextMenu.separator(
                    h.div.class("oa-menu-separator").key(`sep-${item.value}`)
                  )
                  : null,
                contextMenu
                  .item({
                    element: h.div
                      .class(item.danger ? "oa-menu-item oa-menu-item-danger" : "oa-menu-item")
                      .attrs({
                        "data-testid": options.testId
                          ? `${options.testId}-item-${item.value}`
                          : `oa-context-menu-item-${item.value}`
                      }),
                    value: item.value
                  })
                  .children(
                    item.icon ? Icon(h, { name: item.icon, size: 13 }) : null,
                    h.span(item.label)
                  )
              ])
            )
        )
      )
  })
