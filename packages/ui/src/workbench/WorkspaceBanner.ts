import type { Html } from "effect/ui/html"
import type { UiSlot } from "../types.ts"

export interface ComposerStatusBannerOptions<Msg, R = never> {
  readonly key: string
  readonly testId: string
  readonly title: string
  readonly subtitle?: UiSlot<Msg, R> | undefined
  readonly actions: UiSlot<Msg, R>
  readonly role?: "status" | "alert" | undefined
}

/**
 * Compact status/setup banner docked directly above the workspace composer.
 */
export const ComposerStatusBanner = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ComposerStatusBannerOptions<Msg, R>
) =>
  h.div
    .key(options.key)
    .class("oa-bare-local-composer-banner")
    .attrs({
      role: options.role ?? "status",
      "data-testid": options.testId
    })
    .children(
      h.div.class("oa-bare-local-composer-banner-copy").children(
        h.div.class("oa-bare-local-composer-banner-title").children(options.title),
        options.subtitle !== undefined
          ? h.div.class("oa-bare-local-composer-banner-sub").children(options.subtitle)
          : null
      ),
      h.div.class("oa-bare-local-composer-banner-actions").children(options.actions)
    )
