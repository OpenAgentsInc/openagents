/**
 * Concise Darklit open-hours schedule section mounted inside `HudApp`.
 * Uses only `--oa-*` Darklit tokens (via existing `.gb-*` classes) and `RingGlyph`.
 */

import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { RingGlyph, type RingGlyphOptions } from "@openagentsinc/ui"
import {
  DAY_LABELS,
  evaluateWorldSchedule,
  type AccessState,
  type WorldSchedule
} from "@openagentsinc/worlds"

export interface ScheduleSectionProps<Msg> {
  readonly accessState: AccessState
  readonly schedule: WorldSchedule | undefined
  readonly amAdmin: boolean
  readonly days: ReadonlyArray<number>
  readonly startTime: string
  readonly endTime: string
  readonly timezone: string
  readonly leadMinutes: string
  readonly onToggleDay: (day: number) => Msg
  readonly onStartTime: (value: string) => Msg
  readonly onEndTime: (value: string) => Msg
  readonly onTimezone: (value: string) => Msg
  readonly onLeadMinutes: (value: string) => Msg
  readonly onSave: Msg
  readonly onAlwaysOpen: Msg
}

export const renderScheduleSection = <Msg>(
  h: Html.H<Msg>,
  props: ScheduleSectionProps<Msg>
): View.Input<Msg, never> | null => {
  const isScheduled = props.accessState === "scheduled"
  const evaluation = props.schedule ? evaluateWorldSchedule(props.schedule, Date.now()) : null

  if (!props.amAdmin && !isScheduled) {
    return null
  }

  const ring: RingGlyphOptions = isScheduled
    ? evaluation?.isOpen
      ? evaluation.inClosingWarning
        ? { state: "semantic", tone: "warn", label: "Closing" }
        : { state: "semantic", tone: "ok", label: "Open" }
      : { state: "semantic", tone: "warn", label: "Closed" }
    : props.accessState === "locked"
      ? { state: "semantic", tone: "warn", label: "Locked" }
      : { state: "semantic", tone: "ok", label: "Open" }

  const statusText = isScheduled
    ? (evaluation?.summary ?? "Closed")
    : props.accessState === "locked"
      ? "Locked"
      : "Always open"

  return h.section.class("gb-section").children(
    h.h3.class("gb-section-title").children("Hours"),
    h.div.class("gb-row").children(
      RingGlyph(h, ring),
      h.span.class("gb-row-label").children(statusText),
      props.schedule ? h.span.class("gb-muted").children(props.schedule.timezone) : null
    ),
    props.amAdmin
      ? h.div.class("gb-fields").children(
          DAY_LABELS.map((dayLabel, dayIdx) => {
            const active = props.days.includes(dayIdx)
            return h.button
              .key(String(dayIdx))
              .class("gb-btn")
              .attrs({
                type: "button",
                "aria-pressed": active ? "true" : "false"
              })
              .on("click", props.onToggleDay(dayIdx))
              .children(dayLabel)
          })
        )
      : null,
    props.amAdmin
      ? h.div.class("gb-fields").children(
          h.input
            .class("gb-input")
            .attrs({ type: "time", "aria-label": "Open time" })
            .value(props.startTime)
            .on("input", ({ value }) => props.onStartTime(value)),
          h.input
            .class("gb-input")
            .attrs({ type: "time", "aria-label": "Close time" })
            .value(props.endTime)
            .on("input", ({ value }) => props.onEndTime(value))
        )
      : null,
    props.amAdmin
      ? h.div.class("gb-fields").children(
          h.input
            .class("gb-input")
            .attrs({ placeholder: "UTC", "aria-label": "Timezone" })
            .value(props.timezone)
            .on("input", ({ value }) => props.onTimezone(value)),
          h.input
            .class("gb-input")
            .attrs({ type: "number", min: "0", max: "60", placeholder: "5", "aria-label": "Warning minutes" })
            .value(props.leadMinutes)
            .on("input", ({ value }) => props.onLeadMinutes(value))
        )
      : null,
    props.amAdmin
      ? h.div.class("gb-fields").children(
          h.button.class("gb-btn").attrs({ type: "button" }).on("click", props.onSave).children("Save hours"),
          isScheduled
            ? h.button
                .class("gb-btn")
                .attrs({ type: "button" })
                .on("click", props.onAlwaysOpen)
                .children("Always open")
            : null
        )
      : null
  )
}
