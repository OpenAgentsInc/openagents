import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { PendingPermit } from "@openagentsinc/shared/wire.ts"
import { ApprovalCardView } from "@openagentsinc/ui/ai"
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
  error: Schema.NullOr(Schema.String),
  detailsOpen: Schema.Boolean
})
export type ApprovalCardModel = typeof ApprovalCardModel.Type

export const ApprovalCardMessage = UiSchema.TaggedEnum({
  ClickedAllow: {},
  ClickedDeny: {},
  ClickedOption: { option: Schema.String },
  ToggledDetails: { open: Schema.Boolean },
  SettledApprove: { result: CommandAck }
})
export type ApprovalCardMessage = typeof ApprovalCardMessage.Type

export const ApprovalCardProps = Schema.Struct({
  sessionId: Schema.String,
  permit: PendingPermit
})
export type ApprovalCardProps = typeof ApprovalCardProps.Type

/**
 * Stateful approval card container wiring `@openagentsinc/ui/ai`'s pure `ApprovalCardView`
 * to `ApproveCommand`.
 */
export const ApprovalCard = Html.component({
  name: "ApprovalCard",
  props: ApprovalCardProps,
  model: ApprovalCardModel,
  message: ApprovalCardMessage
}).make({
  init: ($) => ({
    status: "idle",
    decision: null,
    selectedOption: null,
    error: null,
    // A push with hooks opens with its hook files in view.
    detailsOpen: $.props.permit.pushHooks !== undefined
  }),
  update: {
    ToggledDetails: ($, { open }) => $.evolve({ detailsOpen: open }),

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
  view: (h, model) =>
    ApprovalCardView(h, {
      permit: h.props.permit,
      status: model.status,
      decision: model.decision,
      error: model.error,
      detailsOpen: model.detailsOpen,
      onToggleDetails: (open) => ApprovalCardMessage.ToggledDetails({ open }),
      onAllow: ApprovalCardMessage.ClickedAllow(),
      onDeny: ApprovalCardMessage.ClickedDeny(),
      onSelectOption: (option) => ApprovalCardMessage.ClickedOption({ option })
    })
})
