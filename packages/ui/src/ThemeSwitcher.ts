import { Tabs as KitTabs } from "effect/ui/kit"
import type { Html } from "effect/ui/html"
import { applyColorTheme, normalizeColorThemeId, UI_COLOR_THEMES } from "./Theme.ts"
import type { UiColorThemeId } from "./types.ts"

export interface ThemeSwitcherOptions<Msg> {
  readonly key?: string | undefined
  readonly value: UiColorThemeId
  readonly onChange: (themeId: UiColorThemeId) => Msg
  readonly syncDocument?: boolean | undefined
  readonly persist?: boolean | undefined
  readonly size?: "sm" | "md" | undefined
  readonly label?: string | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * 1-click accessible `Darklit` <-> `Arcade` color theme switcher built on
 * Effect UI's roving `Tabs` primitive.
 */
export const ThemeSwitcher = <Msg>(
  h: Html.H<Msg>,
  options: ThemeSwitcherOptions<Msg>
) => {
  const testId = options.testId ?? "theme-switcher"
  const size = options.size ?? "md"
  const baseClass = options.className
    ? `oa-theme-switcher ${options.className}`
    : "oa-theme-switcher"

  return KitTabs(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      value: options.value,
      activateOnFocus: true,
      tabs: UI_COLOR_THEMES.map((spec) => ({ value: spec.id }))
    },
    onEmit: {
      Selected: ({ value }) => {
        const nextId: UiColorThemeId = normalizeColorThemeId(value)
        if (options.syncDocument) {
          applyColorTheme(nextId, { persist: options.persist ?? true })
        }
        return options.onChange(nextId)
      }
    },
    view: (tabs) =>
      tabs
        .list(
          h.div
            .class(baseClass)
            .attrs({
              "aria-label": options.label ?? "Color theme",
              "data-size": size,
              "data-active-theme": options.value,
              "data-testid": testId
            })
        )
        .children(
          ...UI_COLOR_THEMES.map((spec) =>
            tabs
              .tab({
                element: h.button
                  .key(`theme-${spec.id}`)
                  .class("oa-theme-switcher-option")
                  .attrs({
                    "data-theme-id": spec.id,
                    "data-testid": `${testId}-${spec.id}`
                  }),
                value: spec.id
              })
              .children(
                h.span
                  .class("oa-theme-switcher-dot")
                  .attrs({ "aria-hidden": "true", "data-theme-dot": spec.id }),
                h.span.class("oa-theme-switcher-label").children(spec.label)
              )
          )
        )
  })
}
