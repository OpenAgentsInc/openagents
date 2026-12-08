/**
 * Darklit parent approval modal & family permissions section (`effect/ui/html`).
 * Uses only `--oa-*` Darklit `.gb-*` classes and `@openagentsinc/ui` primitives.
 */

import type { Html } from "effect/ui/html"
import { RingGlyph, type RingGlyphOptions } from "@openagentsinc/ui"
import type {
  ParentApprovalRequest,
  ParentAuditEvent,
  ParentPermissionGrant,
  ParentPermissionScope
} from "@openagentsinc/worlds"
import { defaultGameBuilderHttpBoundary } from "../http-client.ts"

const SCOPE_OPTIONS: ReadonlyArray<{
  readonly scope: ParentPermissionScope
  readonly label: string
  readonly hint: string
}> = [
  { scope: "one_time_world", label: "Once", hint: "Allow this world once" },
  { scope: "standing_world", label: "This world", hint: "Always allow this world" },
  { scope: "standing_host", label: "This host", hint: "Always allow this host" }
]

const scopeLabel = (scope: ParentPermissionScope): string =>
  scope === "standing_host" ? "Host" : scope === "standing_world" ? "World" : "Once"

export interface ParentApprovalModalProps<Msg> {
  readonly request: ParentApprovalRequest
  readonly selectedScope: ParentPermissionScope
  readonly doneMessage: string | null
  readonly activeGrant: ParentPermissionGrant | null
  readonly onSelectScope: (scope: ParentPermissionScope) => Msg
  readonly onDecision: (decision: "approved" | "denied") => Msg
  readonly onRevoke: (grantId: string) => Msg
}

export const ParentApprovalModal = <Msg>(
  h: Html.H<Msg>,
  props: ParentApprovalModalProps<Msg>
) => {
  const { request, selectedScope, doneMessage, activeGrant } = props
  const canRevoke = activeGrant !== null && activeGrant.revokedAtMs === undefined

  return h.div.class("gb-modal-backdrop gb-auto").children(
    h.div.class("gb-modal").attrs({ role: "dialog", "aria-modal": "true" }).children(
      h.h2.class("gb-modal-title").children(`Allow ${request.childName}?`),
      h.p.class("gb-text").children(`${request.childName} wants to join ${request.worldName}.`),
      request.hostName
        ? h.span.class("gb-muted").children(`Hosted by ${request.hostName}`)
        : null,
      doneMessage
        ? h.div.class("gb-fields").children(
            h.div.class("gb-empty").children(
              RingGlyph(h, {
                decorative: true,
                state: "semantic",
                tone: canRevoke ? "ok" : "warn"
              }),
              h.span(doneMessage)
            ),
            canRevoke
              ? h.button
                  .class("gb-btn")
                  .attrs({ type: "button", title: "Remove access immediately" })
                  .on("click", props.onRevoke(activeGrant.grantId))
                  .children("Revoke")
              : null
          )
        : h.div.class("gb-fields").children(
            h.div.class("gb-fields").attrs({ role: "group", "aria-label": "Approval scope" }).children(
              SCOPE_OPTIONS.map((opt) =>
                h.button
                  .key(opt.scope)
                  .class("gb-btn")
                  .attrs({
                    type: "button",
                    "aria-pressed": selectedScope === opt.scope ? "true" : "false",
                    title: opt.hint
                  })
                  .on("click", props.onSelectScope(opt.scope))
                  .children(opt.label)
              )
            ),
            h.div.class("gb-fields").children(
              h.button
                .class("gb-btn")
                .attrs({ type: "button", "data-variant": "primary" })
                .on("click", props.onDecision("approved"))
                .children("Allow"),
              h.button
                .class("gb-btn")
                .attrs({ type: "button" })
                .on("click", props.onDecision("denied"))
                .children("Decline")
            )
          )
    )
  )
}

export interface ChildParentContactFieldProps<Msg> {
  readonly value: string
  readonly onInput: (value: string) => Msg
}

export const ChildParentContactField = <Msg>(
  h: Html.H<Msg>,
  props: ChildParentContactFieldProps<Msg>
) =>
  h.input
    .class("gb-input")
    .attrs({
      placeholder: "Parent email or phone",
      "aria-label": "Parent contact"
    })
    .value(props.value)
    .on("input", ({ value }) => props.onInput(value))

export interface FamilyPermissionsSectionProps<Msg> {
  readonly grants: ReadonlyArray<ParentPermissionGrant>
  readonly auditEvents: ReadonlyArray<ParentAuditEvent>
  readonly onRefresh: () => Msg
  readonly onRevoke: (grantId: string) => Msg
}

export const FamilyPermissionsSection = <Msg>(
  h: Html.H<Msg>,
  props: FamilyPermissionsSectionProps<Msg>
) => {
  const activeGrants = props.grants.filter((g) => g.revokedAtMs === undefined)

  return h.section.class("gb-section").children(
    h.div.class("gb-row").children(
      h.h3.class("gb-section-title").children("Family"),
      h.span.class("gb-row-label").children(""),
      h.button
        .class("gb-btn")
        .attrs({ type: "button", title: "Refresh family permissions" })
        .on("click", props.onRefresh())
        .children("Refresh")
    ),
    activeGrants.length === 0
      ? h.div.class("gb-empty").children(
          RingGlyph(h, { decorative: true }),
          h.span("No permissions")
        )
      : h.div.class("gb-list").children(
          activeGrants.slice(0, 8).map((grant) => {
            const ring: RingGlyphOptions = { state: "semantic", tone: "ok", label: "Active" }
            return h.div.key(grant.grantId).class("gb-row").children(
              RingGlyph(h, ring),
              h.span.class("gb-row-label").children(grant.childActorId),
              h.span.class("gb-muted").children(scopeLabel(grant.scope)),
              h.button
                .class("gb-btn")
                .attrs({ type: "button", title: "Revoke access immediately" })
                .on("click", props.onRevoke(grant.grantId))
                .children("Revoke")
            )
          })
        ),
    props.auditEvents.length > 0
      ? h.div.class("gb-list").children(
          props.auditEvents.slice(0, 6).map((ev) =>
            h.div.key(ev.eventId).class("gb-row").children(
              RingGlyph(h, {
                decorative: true,
                state: "semantic",
                tone:
                  ev.action === "revoked" || ev.action === "denied"
                    ? "warn"
                    : "ok"
              }),
              h.span.class("gb-row-label").children(`${ev.childName} · ${ev.action}`),
              h.span.class("gb-muted").children(ev.worldName)
            )
          )
        )
      : null
  )
}

export const postParentDecision = async (
  requestId: string,
  decision: "approved" | "denied",
  scope: ParentPermissionScope
): Promise<{
  readonly ok: boolean
  readonly request?: ParentApprovalRequest | undefined
  readonly grant?: ParentPermissionGrant | undefined
  readonly error?: string | undefined
}> => {
  const res = await defaultGameBuilderHttpBoundary.fetch("/api/parent/approve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestId, decision, scope }),
    timeoutMs: 8000
  })
  const data = (await res.json()) as {
    request?: ParentApprovalRequest
    grant?: ParentPermissionGrant
    error?: string
  }
  return { ok: res.ok, ...data }
}

export const postRevokeParentGrant = async (grantId: string): Promise<boolean> => {
  const res = await defaultGameBuilderHttpBoundary.fetch("/api/parent/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grantId }),
    timeoutMs: 8000
  })
  return res.ok
}

export const fetchParentAudit = async (
  childActorId?: string
): Promise<{
  readonly events: ReadonlyArray<ParentAuditEvent>
  readonly grants: ReadonlyArray<ParentPermissionGrant>
} | null> => {
  try {
    const qs = childActorId ? `?childActorId=${encodeURIComponent(childActorId)}` : ""
    const res = await defaultGameBuilderHttpBoundary.fetch(`/api/parent/audit${qs}`, {
      timeoutMs: 4000
    })
    if (!res.ok) return null
    const data = (await res.json()) as {
      events?: ReadonlyArray<ParentAuditEvent>
      grants?: ReadonlyArray<ParentPermissionGrant>
    }
    return { events: data.events ?? [], grants: data.grants ?? [] }
  } catch {
    return null
  }
}
