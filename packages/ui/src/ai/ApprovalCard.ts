import type { Html } from "effect/ui/html"
import type { PendingPermit } from "@openagentsinc/shared/wire.ts"
import { Icon } from "../Icon.ts"
import { Badge, Button } from "../primitives/index.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle
} from "./Confirmation.ts"
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails.ts"
import { TerminalBlock } from "./Tool.ts"

export type ApprovalCardStatus = "idle" | "submitting" | "resolved" | "failed"
export type ApprovalCardDecision = "allow" | "deny"

export interface ApprovalCardViewOptions<Msg> {
  readonly permit: PendingPermit
  readonly status: ApprovalCardStatus
  readonly decision?: ApprovalCardDecision | null | undefined
  readonly error?: string | null | undefined
  readonly className?: string | undefined
  readonly onAllow: Msg
  readonly onDeny: Msg
  readonly onSelectOption?: ((option: string) => Msg) | undefined
}

/**
 * Pure presentation for an agent permission / command approval card.
 * Host containers wire transport commands (`ApproveCommand` or native bridge RPCs).
 */
export const ApprovalCardView = <Msg>(
  h: Html.H<Msg>,
  options: ApprovalCardViewOptions<Msg>
) => {
  const { permit, status } = options
  const decision = options.decision ?? null
  const error = options.error ?? null
  const busy = status === "submitting" || status === "resolved"
  const permitOptions = permit.options

  return h.section
    .attrs({
      role: "region",
      "aria-label": "Approval required",
      "data-testid": "approval-card",
      "data-ticket": String(permit.ticket),
      "data-status": status
    })
    .class(options.className ?? "mx-auto w-full max-w-3xl px-3.5 pb-3 sm:px-6")
    .children(
      Item(h, { variant: "outline" }).children(
        ItemMedia(h, {
          icon: permit.question ? "shield" : "terminal",
          size: 15
        }),
        ItemContent(h, [
          ItemTitle(h, [
            h.span(`${permit.title} (#${permit.ticket})`),
            status !== "idle"
              ? Badge(h, {
                  color: status === "failed" ? "danger" : "secondary",
                  variant: "soft",
                  size: "sm",
                  pill: true,
                  children: status
                })
              : null
          ]),
          permit.pushHooks !== undefined
            ? ItemDescription(
                h,
                PushHooksApprovalDetails(h, {
                  pushHooks: permit.pushHooks
                })
              )
            : null,
          permit.command.length > 0
            ? ItemDescription(
                h,
                TerminalBlock(h, {
                  keyPrefix: `permit-${permit.ticket}`,
                  output: permit.command
                })
              )
            : null,
          error !== null ? h.p.class("text-xs text-danger").children(error) : null
        ]),
        ItemActions(
          h,
          permitOptions.length > 0 && permit.question && options.onSelectOption !== undefined
            ? permitOptions.map((opt) =>
                Button(h, {
                  key: opt,
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  disabled: busy,
                  onClick: options.onSelectOption!(opt),
                  children: opt
                })
              )
            : [
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  disabled: busy,
                  loading: status === "submitting" && decision === "deny",
                  attrs: { "data-testid": "approve-deny" },
                  onClick: options.onDeny,
                  children: status === "submitting" && decision === "deny" ? "Denying…" : "Deny"
                }),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  disabled: busy,
                  loading: status === "submitting" && decision === "allow",
                  attrs: { "data-testid": "approve-allow" },
                  onClick: options.onAllow,
                  children: [
                    Icon(h, { name: "check", size: 13 }),
                    h.span(status === "submitting" && decision === "allow" ? "Allowing…" : "Allow")
                  ]
                })
              ]
        )
      )
    )
}
