import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { PendingPermit } from "@openagentsinc/shared/wire.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
  PushHooksApprovalDetails,
  TerminalBlock
} from "@openagentsinc/ui/ai"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Badge,
  Button
} from "@openagentsinc/ui/primitives"
import { ApproveCommand, CommandAck } from "../commands/SessionCommands.ts"

export const ApprovalStatus = Schema.Literals([
  "idle",
  "submitting",
  "resolved",
  "failed"
])

export const ApprovalDecision = Schema.Literals(["allow", "deny"])

export const ApprovalCardModel = Schema.Struct({
  status: ApprovalStatus,
  decision: Schema.NullOr(ApprovalDecision),
  selectedOption: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})
export type ApprovalCardModel = typeof ApprovalCardModel.Type

export const ApprovalCardMessage = UiSchema.TaggedEnum({
  ClickedAllow: {},
  ClickedDeny: {},
  ClickedOption: { option: Schema.String },
  SettledApprove: { result: CommandAck }
})
export type ApprovalCardMessage = typeof ApprovalCardMessage.Type

export const ApprovalCardProps = Schema.Struct({
  sessionId: Schema.String,
  permit: PendingPermit
})
export type ApprovalCardProps = typeof ApprovalCardProps.Type

/**
 * shadcn AI Elements `Confirmation` built on Base `Item` + `TerminalBlock`:
 * Clean single-border confirmation prompt sitting outside Trace with inline
 * command preview and crisp Deny / Allow actions.
 */
export const ApprovalCard = Html.component({
  name: "ApprovalCard",
  props: ApprovalCardProps,
  model: ApprovalCardModel,
  message: ApprovalCardMessage
}).make({
  init: () => ({
    status: "idle",
    decision: null,
    selectedOption: null,
    error: null
  }),
  update: {
    ClickedAllow: ($) => {
      if ($.model.status === "submitting" || $.model.status === "resolved") {
        return $.model
      }
      return $.evolve({
        status: "submitting",
        decision: "allow",
        selectedOption: null,
        error: null
      }).run(
        Command.map(
          ApproveCommand.make({
            sessionId: $.props.sessionId,
            ticket: $.props.permit.ticket,
            answer: true
          }),
          (result) => ApprovalCardMessage.SettledApprove({ result })
        )
      )
    },

    ClickedDeny: ($) => {
      if ($.model.status === "submitting" || $.model.status === "resolved") {
        return $.model
      }
      return $.evolve({
        status: "submitting",
        decision: "deny",
        selectedOption: null,
        error: null
      }).run(
        Command.map(
          ApproveCommand.make({
            sessionId: $.props.sessionId,
            ticket: $.props.permit.ticket,
            answer: false,
            why: "Denied by user"
          }),
          (result) => ApprovalCardMessage.SettledApprove({ result })
        )
      )
    },

    ClickedOption: ($, { option }) => {
      if ($.model.status === "submitting" || $.model.status === "resolved") {
        return $.model
      }
      return $.evolve({
        status: "submitting",
        decision: "allow",
        selectedOption: option,
        error: null
      }).run(
        Command.map(
          ApproveCommand.make({
            sessionId: $.props.sessionId,
            ticket: $.props.permit.ticket,
            answer: true,
            option
          }),
          (result) => ApprovalCardMessage.SettledApprove({ result })
        )
      )
    },

    SettledApprove: ($, { result }) => {
      if ($.model.status !== "submitting") return $.model
      if (result._tag === "Ok") {
        return $.evolve({ status: "resolved", error: null })
      }
      return $.evolve({ status: "failed", error: result.message })
    }
  },
  view: (h, model) => {
    const props = h.props
    const busy = model.status === "submitting" || model.status === "resolved"
    const options = props.permit.options

    return h.section
      .attrs({
        role: "region",
        "aria-label": "Approval required",
        "data-testid": "approval-card",
        "data-ticket": String(props.permit.ticket),
        "data-status": model.status
      })
      .class("mx-auto w-full max-w-3xl px-3.5 pb-3 sm:px-6")
      .children(
        Item(h, { variant: "outline" }).children(
          ItemMedia(h, {
            icon: props.permit.question ? "shield" : "terminal",
            size: 15
          }),
          ItemContent(h, [
            ItemTitle(h, [
              h.span(`${props.permit.title} (#${props.permit.ticket})`),
              model.status !== "idle"
                ? Badge(h, {
                  color: model.status === "failed" ? "danger" : "secondary",
                  variant: "soft",
                  size: "sm",
                  pill: true,
                  children: model.status
                })
                : null
            ]),
            props.permit.pushHooks !== undefined
              ? ItemDescription(
                h,
                PushHooksApprovalDetails(h, {
                  pushHooks: props.permit.pushHooks
                })
              )
              : null,
            props.permit.command.length > 0
              ? ItemDescription(
                h,
                TerminalBlock(h, {
                  keyPrefix: `permit-${props.permit.ticket}`,
                  output: props.permit.command
                })
              )
              : null,
            model.error !== null
              ? h.p.class("text-xs text-danger").children(model.error)
              : null
          ]),
          ItemActions(
            h,
            options.length > 0 && props.permit.question
              ? options.map((opt) =>
                Button(h, {
                  key: opt,
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  disabled: busy,
                  onClick: ApprovalCardMessage.ClickedOption({ option: opt }),
                  children: opt
                })
              )
              : [
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  disabled: busy,
                  loading: model.status === "submitting" && model.decision === "deny",
                  attrs: { "data-testid": "approve-deny" },
                  onClick: ApprovalCardMessage.ClickedDeny(),
                  children:
                    model.status === "submitting" && model.decision === "deny"
                      ? "Denying…"
                      : "Deny"
                }),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  disabled: busy,
                  loading: model.status === "submitting" && model.decision === "allow",
                  attrs: { "data-testid": "approve-allow" },
                  onClick: ApprovalCardMessage.ClickedAllow(),
                  children: [
                    Icon(h, { name: "check", size: 13 }),
                    h.span(
                      model.status === "submitting" && model.decision === "allow"
                        ? "Allowing…"
                        : "Allow"
                    )
                  ]
                })
              ]
          )
        )
      )
  }
})
