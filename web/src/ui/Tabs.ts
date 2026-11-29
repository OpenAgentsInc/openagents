import { Tabs as KitTabs } from "@effect/ui-kit"
import type { Html } from "@effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"
import type { UiSlot } from "./types.ts"

export interface TabDefinition<Msg, R = never> {
  readonly value: string
  readonly label: string
  readonly icon?: IconName | undefined
  readonly badge?: string | number | undefined
  readonly disabled?: boolean | undefined
  readonly panel: () => UiSlot<Msg, R>
}

export interface TabsOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly value: string
  readonly tabs: ReadonlyArray<TabDefinition<Msg, R>>
  readonly onSelect: (value: string) => Msg
  readonly size?: "xs" | "sm" | "md" | undefined
  readonly className?: string | undefined
  readonly listClassName?: string | undefined
  readonly panelClassName?: string | undefined
  readonly testId?: string | undefined
}

export const Tabs = <Msg, R = never>(h: Html.H<Msg>, options: TabsOptions<Msg, R>) => {
  const size = options.size ?? "sm"
  return KitTabs(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      value: options.value,
      tabs: options.tabs.map((t) => ({
        value: t.value,
        ...(t.disabled !== undefined ? { disabled: t.disabled } : {})
      }))
    },
    onEmit: {
      Selected: ({ value }) => options.onSelect(value)
    },
    view: (tabs) =>
      tabs
        .root(
          h.div
            .class(options.className ? `oa-tabs ${options.className}` : "oa-tabs")
            .attrs({ "data-testid": options.testId, "data-size": size })
        )
        .children(
          tabs
            .list(
              h.div.class(
                options.listClassName ? `oa-tabs-list ${options.listClassName}` : "oa-tabs-list"
              )
            )
            .children(
              ...options.tabs.map((t) =>
                tabs
                  .tab({
                    element: h.button
                      .key(`tab-${t.value}`)
                      .class("oa-tabs-trigger")
                      .attrs({ "data-testid": `tab-${t.value}` }),
                    value: t.value
                  })
                  .children(
                    t.icon ? Icon(h, { name: t.icon, size: 13 }) : null,
                    h.span(t.label),
                    t.badge !== undefined
                      ? h.span.class("oa-tabs-badge").children(String(t.badge))
                      : null
                  )
              ),
              tabs.indicator(h.span.class("oa-tabs-indicator"))
            ),
          ...options.tabs.map((t) =>
            tabs
              .panel({
                element: h.div
                  .key(`panel-${t.value}`)
                  .class(
                    options.panelClassName
                      ? `oa-tabs-panel ${options.panelClassName}`
                      : "oa-tabs-panel"
                  )
                  .attrs({ "data-testid": `tabpanel-${t.value}` }),
                value: t.value
              })
              ?.children(t.panel())
          )
        )
  })
}
