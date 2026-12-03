import { UiSchema } from "effect/ui"
import { Collapsible as KitCollapsible } from "effect/ui/kit"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Icon, type IconName } from "../Icon.ts"
import type { UiChild, UiSlot } from "../types.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"

export type TraceStatus = "running" | "warning" | "error" | "pending" | undefined

export const Trace = <Msg>(
  h: Html.H<Msg>,
  options?: { readonly className?: string | undefined; readonly testId?: string | undefined }
) =>
  h.div
    .attrs({ "data-slot": "trace", "data-testid": options?.testId })
    .class(options?.className ?? "")

export const TraceLine = <Msg, R = never>(
  h: Html.H<Msg>,
  options: {
    readonly status?: TraceStatus
    readonly className?: string | undefined
    readonly children: UiSlot<Msg, R>
  }
) =>
  h.span
    .attrs({
      "data-slot": "trace-line",
      "data-status": options.status
    })
    .class(options.className ?? "")
    .children(options.children)

export const TraceIcon = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly name: IconName
    readonly size?: number | undefined
    readonly spin?: boolean | undefined
    readonly className?: string | undefined
  }
) =>
  h.span
    .attrs({ "data-slot": "trace-icon", "aria-hidden": "true" })
    .class(options.className ?? "")
    .children(
      Icon(h, {
        name: options.name,
        size: options.size ?? 15,
        className: options.spin ? "oa-ai-spin" : undefined
      })
    )

export const TraceTitle = <Msg, C extends UiChild<Msg>>(
  h: Html.H<Msg>,
  children: C,
  className?: string
) =>
  h.span
    .attrs({ "data-slot": "trace-title" })
    .class(className ?? "")
    .children(children)

export const TraceDescription = <Msg, C extends UiChild<Msg>>(
  h: Html.H<Msg>,
  children: C,
  className?: string
) =>
  h.span
    .attrs({ "data-slot": "trace-description" })
    .class(className ?? "")
    .children(children)

export const TraceStatusIcon = <Msg>(
  h: Html.H<Msg>,
  status: TraceStatus,
  fallbackIcon: IconName = "check-circle"
) => {
  if (status === "running") {
    return TraceIcon(h, { name: "loader", spin: true })
  }
  if (status === "warning") {
    return TraceIcon(h, { name: "clock" })
  }
  if (status === "error") {
    return TraceIcon(h, { name: "alert-circle" })
  }
  if (status === "pending") {
    return TraceIcon(h, { name: "circle" })
  }
  return TraceIcon(h, { name: fallbackIcon })
}

export interface TraceCollapsibleViewOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => Msg | undefined
  readonly trigger: UiSlot<Msg, R>
  readonly children: UiSlot<Msg, R>
  readonly contentClassName?: string | undefined
  readonly testId?: string | undefined
}

export const TraceCollapsible = <Msg, R = never>(
  h: Html.H<Msg>,
  options: TraceCollapsibleViewOptions<Msg, R>
) =>
  KitCollapsible(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: { open: options.open },
    onEmit: {
      Toggled: ({ open }) => options.onOpenChange(open),
      Settled: () => undefined
    },
    view: (collapsible) =>
      collapsible
        .root(
          h.div.attrs({
            "data-slot": "trace-collapsible",
            "data-testid": options.testId
          })
        )
        .children(
          collapsible
            .trigger(
              primitiveButton(h).attrs({
                type: "button",
                "data-slot": "trace-collapsible-trigger"
              })
            )
            .children(
              options.trigger,
              h.span
                .attrs({ "data-slot": "trace-chevron", "aria-hidden": "true" })
                .children(Icon(h, { name: "chevron-right", size: 13 }))
            ),
          collapsible.panel(
            h.div.attrs({ "data-slot": "trace-collapsible-content" }).children(
              h.div
                .attrs({ "data-slot": "trace-collapsible-content-inner" })
                .class(options.contentClassName ?? "")
                .children(options.children)
            )
          )
        )
  })

/**
 * Stateful Trace section helper with shadcn auto-open-while-running semantics:
 * opens while running, closes when finished, unless the user explicitly toggled it.
 */
export const TraceDisclosureProps = Schema.Struct({
  title: Schema.String,
  description: Schema.optional(Schema.String),
  status: Schema.optional(Schema.Literals(["running", "error", "pending"])),
  icon: Schema.optional(Schema.String),
  defaultOpen: Schema.optional(Schema.Boolean),
  autoOpenWhileRunning: Schema.optional(Schema.Boolean),
  body: Schema.String,
  bodyKind: Schema.optional(Schema.Literals(["text", "code", "pre"])),
  testId: Schema.optional(Schema.String)
})

const TraceDisclosureModel = Schema.Struct({
  userOpen: Schema.NullOr(Schema.Boolean)
})

const TraceDisclosureMessage = UiSchema.TaggedEnum({
  Toggled: { open: Schema.Boolean }
})

export const TraceDisclosure = Html.component({
  name: "TraceDisclosure",
  props: TraceDisclosureProps,
  model: TraceDisclosureModel,
  message: TraceDisclosureMessage
}).make({
  init: ($) => ({
    userOpen: $.props.defaultOpen !== undefined ? $.props.defaultOpen : null
  }),
  update: {
    Toggled: ($, { open }) => $.evolve({ userOpen: open })
  },
  view: (h, model) => {
    const props = h.props
    const running = props.status === "running"
    const effectiveOpen =
      model.userOpen !== null
        ? model.userOpen
        : Boolean(props.autoOpenWhileRunning && running)

    return TraceCollapsible(h, {
      open: effectiveOpen,
      onOpenChange: (open) => TraceDisclosureMessage.Toggled({ open }),
      testId: props.testId,
      trigger: TraceLine(h, {
        status: props.status,
        children: [
          TraceStatusIcon(h, props.status, (props.icon as IconName | undefined) ?? "check-circle"),
          TraceTitle(h, props.title),
          props.description ? TraceDescription(h, props.description) : null
        ]
      }),
      children:
        props.bodyKind === "code" || props.bodyKind === "pre"
          ? h.pre.class("whitespace-pre-wrap font-mono text-xs text-secondary").children(props.body)
          : h.div.class("whitespace-pre-wrap").children(props.body)
    })
  }
})
