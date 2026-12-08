import type { Html } from "effect/ui/html"
import type { PendingPermit } from "@openagentsinc/shared/wire.ts"
import { Advanced } from "../Advanced.ts"
import { Icon } from "../Icon.ts"
import { Button } from "../primitives/index.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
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
  /** Whether `Details` is open. The host holds the state. */
  readonly detailsOpen?: boolean | undefined
  /** Shows `Details` (hook files, request number) when set. */
  readonly onToggleDetails?: ((open: boolean) => Msg) | undefined
  readonly onAllow: Msg
  readonly onDeny: Msg
  readonly onSelectOption?: ((option: string) => Msg) | undefined
}

/** The card's ring: amber while it waits on you, green once answered, coral on failure. */
export const approvalCardRing = (status: ApprovalCardStatus): RingGlyphOptions =>
  status === "resolved"
    ? { state: "semantic", tone: "ok", label: "Answered" }
    : status === "failed"
    ? { state: "semantic", tone: "alert", label: "Failed" }
    : { state: "semantic", tone: "warn", label: "Waiting on you" }

/**
 * An approval card: an amber ring, one line, the choices. The command being
 * approved stays in view. Hook files and the request number sit in `Details`.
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
        h.span
          .class("inline-flex h-5 shrink-0 items-center self-start")
          .children(RingGlyph(h, { size: 12, testId: "approval-ring", ...approvalCardRing(status) })),
        ItemContent(h, [
          ItemTitle(h, h.span.attrs({ "data-testid": "approval-title" }).children(permit.title)),
          permit.command.length > 0
            ? ItemDescription(
                h,
                TerminalBlock(h, {
                  keyPrefix: `permit-${permit.ticket}`,
                  output: permit.command
                })
              )
            : null,
          error !== null
            ? h.p
                .class("text-xs text-secondary")
                .attrs({ role: "alert", "data-testid": "approval-error" })
                .children(error)
            : null,
          options.onToggleDetails !== undefined
            ? Advanced(h, {
                open: options.detailsOpen === true,
                onOpenChange: options.onToggleDetails,
                label: "Details",
                testId: "approval-details",
                children: h.div.class("flex min-w-0 flex-col gap-2 pt-2").children(
                  permit.pushHooks !== undefined
                    ? PushHooksApprovalDetails(h, { pushHooks: permit.pushHooks })
                    : null,
                  h.p
                    .class("text-xs text-tertiary tabular-nums")
                    .attrs({ "data-testid": "approval-ticket" })
                    .children(`Request ${permit.ticket}`)
                )
              })
            : null
        ]),
        ItemActions(
          h,
          permitOptions.length > 0 && permit.question && options.onSelectOption !== undefined
            ? permitOptions.map((opt, idx) =>
                Button(h, {
                  key: opt,
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  disabled: busy,
                  loading: status === "submitting",
                  attrs: { "data-testid": `approve-option-${idx}` },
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
                    Icon(h, { name: "check", size: 14 }),
                    h.span(status === "submitting" && decision === "allow" ? "Allowing…" : "Allow")
                  ]
                })
              ]
        )
      )
    )
}
