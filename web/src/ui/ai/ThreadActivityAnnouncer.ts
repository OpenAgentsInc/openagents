import { Html } from "@effect/ui/html"
import { Schema } from "effect"

export const ThreadActivityAnnouncerProps = Schema.Struct({
  politeText: Schema.String,
  assertiveText: Schema.String,
  testId: Schema.optional(Schema.String)
})
export type ThreadActivityAnnouncerProps = typeof ThreadActivityAnnouncerProps.Type

/**
 * Accessible dual screen-reader live region announcing thread lifecycle updates,
 * turn status transitions, approval prompts, errors, and in-thread find matches.
 */
export const ThreadActivityAnnouncer = Html.component({
  name: "ThreadActivityAnnouncer",
  props: ThreadActivityAnnouncerProps,
  model: Schema.Struct({}),
  message: Schema.Never,
  restore: false
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    h.div
      .class("sr-only")
      .attrs({
        "data-slot": "thread-activity-announcer",
        "data-testid": h.props.testId ?? "thread-activity-announcer"
      })
      .children(
        h.div
          .attrs({
            role: "status",
            "aria-live": "polite",
            "aria-atomic": "true",
            "data-testid": "thread-announcer-polite"
          })
          .children(h.props.politeText),
        h.div
          .attrs({
            role: "alert",
            "aria-live": "assertive",
            "aria-atomic": "true",
            "data-testid": "thread-announcer-assertive"
          })
          .children(h.props.assertiveText)
      )
})
