import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { Icon } from "@openagentsinc/ui/icons"
import { Alert, Badge, Button } from "@openagentsinc/ui/primitives"
import { fetchSchemaJsonEffect, type HttpJsonError } from "../services/fetchSchemaJson.ts"

export const GovernanceAccessRequestRow = Schema.Struct({
  request_id: Schema.String,
  evaluation_id: Schema.String,
  action: Schema.String,
  state: Schema.String,
  approvals_required: Schema.Number,
  approvals_received: Schema.Number,
  denials_received: Schema.Number,
  can_review: Schema.Boolean,
  can_resume: Schema.Boolean,
  expires_at_ms: Schema.Number
})
export type GovernanceAccessRequestRow = typeof GovernanceAccessRequestRow.Type

export const PausedBrowserApprovalRow = Schema.Struct({
  approval_id: Schema.String,
  session_id: Schema.String,
  paused_at_index: Schema.Number,
  remaining_step_count: Schema.Number,
  origin: Schema.String,
  action_kind: Schema.String,
  title: Schema.String,
  target_label: Schema.String
})
export type PausedBrowserApprovalRow = typeof PausedBrowserApprovalRow.Type

export const GovernanceApprovalsDrawerProps = Schema.Struct({
  scope: Schema.Literals(["account", "team", "project"]),
  scopeId: Schema.String
})
export type GovernanceApprovalsDrawerProps = typeof GovernanceApprovalsDrawerProps.Type

export const GovernanceApprovalsDrawerEvents = UiSchema.TaggedEnum({
  Closed: {}
})

const ApprovalsSnapshotSchema = Schema.Struct({
  accessRequests: Schema.Array(GovernanceAccessRequestRow),
  browserApprovals: Schema.Array(PausedBrowserApprovalRow)
})

const GovernanceApprovalsDrawerModel = Schema.Struct({
  loadedKey: Schema.String,
  loading: Schema.Boolean,
  busyId: Schema.NullOr(Schema.String),
  accessRequests: Schema.Array(GovernanceAccessRequestRow),
  browserApprovals: Schema.Array(PausedBrowserApprovalRow),
  notice: Schema.NullOr(Schema.String),
  noticeTone: Schema.Literals(["info", "success", "danger"])
})

const GovernanceApprovalsDrawerMessage = UiSchema.TaggedEnum({
  AutoLoad: { scope: Schema.Literals(["account", "team", "project"]), scopeId: Schema.String },
  ClickedRefresh: {},
  ClickedClose: {},
  ClickedDecideAccessRequest: { requestId: Schema.String, decision: Schema.Literals(["approve", "deny"]) },
  ClickedResumeAccessRequest: { requestId: Schema.String },
  ClickedResolveBrowserApproval: { approvalId: Schema.String, decision: Schema.Literals(["approve", "deny"]) },
  SettledLoad: {
    loadedKey: Schema.String,
    ok: Schema.Boolean,
    snapshot: Schema.NullOr(ApprovalsSnapshotSchema),
    notice: Schema.NullOr(Schema.String)
  },
  SettledAction: {
    ok: Schema.Boolean,
    notice: Schema.String
  }
})
type GovernanceApprovalsDrawerMessage = typeof GovernanceApprovalsDrawerMessage.Type

const RawInvokeEnvelope = Schema.Struct({
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Unknown)
})

const recOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

const invokeGovernanceAction = (args: {
  readonly action: string
  readonly scope: "account" | "team" | "project"
  readonly scopeId: string
  readonly input: Record<string, unknown>
}) =>
  fetchSchemaJsonEffect("/api/v1/invoke", RawInvokeEnvelope, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      action: args.action,
      scope: args.scope,
      scope_id: args.scopeId,
      input: args.input,
      options: { version: 1 }
    }),
    errorFallback: `Action ${args.action} failed`
  })

const parseAccessRequests = (raw: unknown): ReadonlyArray<GovernanceAccessRequestRow> => {
  const res = recOf(raw)
  const list = Array.isArray(res["requests"]) ? res["requests"] : []
  const out: Array<GovernanceAccessRequestRow> = []
  for (const item of list) {
    const r = recOf(item)
    const id = typeof r["request_id"] === "string" ? r["request_id"] : ""
    if (!id) continue
    out.push({
      request_id: id,
      evaluation_id: String(r["evaluation_id"] ?? ""),
      action: String(r["action"] ?? "action"),
      state: String(r["state"] ?? "pending"),
      approvals_required: typeof r["approvals_required"] === "number" ? r["approvals_required"] : 1,
      approvals_received: typeof r["approvals_received"] === "number" ? r["approvals_received"] : 0,
      denials_received: typeof r["denials_received"] === "number" ? r["denials_received"] : 0,
      can_review: r["can_review"] === true,
      can_resume: r["can_resume"] === true,
      expires_at_ms: typeof r["expires_at_ms"] === "number" ? r["expires_at_ms"] : 0
    })
  }
  return out
}

const parseBrowserApprovals = (raw: unknown): ReadonlyArray<PausedBrowserApprovalRow> => {
  const res = recOf(raw)
  const list = Array.isArray(res["approvals"]) ? res["approvals"] : []
  const out: Array<PausedBrowserApprovalRow> = []
  for (const item of list) {
    const r = recOf(item)
    const id = typeof r["approval_id"] === "string" ? r["approval_id"] : ""
    if (!id) continue
    const card = recOf(r["approval_card"])
    out.push({
      approval_id: id,
      session_id: String(r["session_id"] ?? ""),
      paused_at_index: typeof r["paused_at_index"] === "number" ? r["paused_at_index"] : 0,
      remaining_step_count:
        typeof r["remaining_step_count"] === "number" ? r["remaining_step_count"] : 1,
      origin: String(card["origin"] ?? ""),
      action_kind: String(card["actionKind"] ?? card["action_kind"] ?? "write"),
      title: String(card["title"] ?? "Browser action approval"),
      target_label: String(card["targetLabel"] ?? card["targetSelector"] ?? card["targetUrl"] ?? "")
    })
  }
  return out
}

const LoadApprovalsCommand = Command.make(
  "openagents/LoadGovernanceApprovals",
  {
    args: {
      scope: Schema.Literals(["account", "team", "project"]),
      scopeId: Schema.String
    },
    mode: "switch"
  },
  ({ scope, scopeId }) =>
    Effect.gen(function*() {
      const [arRes, brRes] = yield* Effect.all([
        invokeGovernanceAction({
          action: "openagents.access_request.list",
          scope,
          scopeId,
          input: {}
        }).pipe(
          Effect.map((e) => parseAccessRequests(e.result)),
          Effect.catch(() => Effect.succeed([] as ReadonlyArray<GovernanceAccessRequestRow>))
        ),
        invokeGovernanceAction({
          action: "openagents.browser.pending_approvals",
          scope,
          scopeId,
          input: {}
        }).pipe(
          Effect.map((e) => parseBrowserApprovals(e.result)),
          Effect.catch(() => Effect.succeed([] as ReadonlyArray<PausedBrowserApprovalRow>))
        )
      ])
      return GovernanceApprovalsDrawerMessage.SettledLoad({
        loadedKey: `${scope}:${scopeId}`,
        ok: true,
        snapshot: { accessRequests: arRes, browserApprovals: brRes },
        notice: null
      })
    })
)

const DecideAccessRequestCommand = Command.make(
  "openagents/DecideAccessRequest",
  {
    args: {
      scope: Schema.Literals(["account", "team", "project"]),
      scopeId: Schema.String,
      requestId: Schema.String,
      decision: Schema.Literals(["approve", "deny"])
    },
    mode: "queue"
  },
  ({ scope, scopeId, requestId, decision }) =>
    Effect.gen(function*() {
      const decided = yield* invokeGovernanceAction({
        action: "openagents.access_request.decide",
        scope,
        scopeId,
        input: { request_id: requestId, decision }
      })
      const decidedResult = recOf(decided.result)
      const nextState = String(decidedResult["state"] ?? decision)
      if (decision === "approve" && nextState === "approved") {
        // Attempt automatic resume; if caller is a peer reviewer (not original credential), keep approved cleanly.
        const resumed = yield* invokeGovernanceAction({
          action: "openagents.access_request.resume",
          scope,
          scopeId,
          input: { request_ids: [requestId] }
        }).pipe(
          Effect.map(() => true),
          Effect.catch(() => Effect.succeed(false))
        )
        return GovernanceApprovalsDrawerMessage.SettledAction({
          ok: true,
          notice: resumed
            ? `Access request ${requestId} approved and resumed.`
            : `Access request ${requestId} reached quorum (approved — ready for requester resume).`
        })
      }
      return GovernanceApprovalsDrawerMessage.SettledAction({
        ok: true,
        notice: `Recorded '${decision}' vote on ${requestId} (state: ${nextState}).`
      })
    }).pipe(
      Effect.catch((err: HttpJsonError) =>
        Effect.succeed(
          GovernanceApprovalsDrawerMessage.SettledAction({
            ok: false,
            notice: err.message
          })
        )
      )
    )
)

const ResumeAccessRequestCommand = Command.make(
  "openagents/ResumeAccessRequest",
  {
    args: {
      scope: Schema.Literals(["account", "team", "project"]),
      scopeId: Schema.String,
      requestId: Schema.String
    },
    mode: "queue"
  },
  ({ scope, scopeId, requestId }) =>
    invokeGovernanceAction({
      action: "openagents.access_request.resume",
      scope,
      scopeId,
      input: { request_ids: [requestId] }
    }).pipe(
      Effect.map(() =>
        GovernanceApprovalsDrawerMessage.SettledAction({
          ok: true,
          notice: `Resumed approved access request ${requestId}.`
        })
      ),
      Effect.catch((err: HttpJsonError) =>
        Effect.succeed(
          GovernanceApprovalsDrawerMessage.SettledAction({
            ok: false,
            notice: err.message
          })
        )
      )
    )
)

const ResolveBrowserApprovalCommand = Command.make(
  "openagents/ResolveBrowserApproval",
  {
    args: {
      scope: Schema.Literals(["account", "team", "project"]),
      scopeId: Schema.String,
      approvalId: Schema.String,
      decision: Schema.Literals(["approve", "deny"])
    },
    mode: "queue"
  },
  ({ scope, scopeId, approvalId, decision }) =>
    invokeGovernanceAction({
      action: "openagents.browser.resolve_approval",
      scope,
      scopeId,
      input: {
        approval_id: approvalId,
        decision,
        auto_resume: decision === "approve"
      }
    }).pipe(
      Effect.map((env) => {
        const res = recOf(env.result)
        const resumed = res["resumed"] === true
        return GovernanceApprovalsDrawerMessage.SettledAction({
          ok: true,
          notice:
            decision === "approve"
              ? resumed
                ? `Browser approval ${approvalId} approved and batch resumed.`
                : `Browser approval ${approvalId} approved.`
              : `Browser approval ${approvalId} denied.`
        })
      }),
      Effect.catch((err: HttpJsonError) =>
        Effect.succeed(
          GovernanceApprovalsDrawerMessage.SettledAction({
            ok: false,
            notice: err.message
          })
        )
      )
    )
)

/**
 * Darklit Pending Approvals & Access Requests drawer surfacing k-of-n
 * `openagents.access_request.list` items and paused browser `ApprovalCard`s
 * with 1-click Approve/Deny and automatic action/batch resume.
 */
export const GovernanceApprovalsDrawer = Html.component({
  name: "GovernanceApprovalsDrawer",
  props: GovernanceApprovalsDrawerProps,
  model: GovernanceApprovalsDrawerModel,
  message: GovernanceApprovalsDrawerMessage,
  events: GovernanceApprovalsDrawerEvents,
  restore: false
}).make({
  init: () => ({
    loadedKey: "",
    loading: false,
    busyId: null,
    accessRequests: [],
    browserApprovals: [],
    notice: null,
    noticeTone: "info" as const
  }),

  subscriptions: ({ props, model }) => {
    const key = `${props.scope}:${props.scopeId}`
    if (!props.scopeId.trim() || model.loadedKey === key || model.loading) return []
    return [
      Subscription.make(
        `openagents/GovernanceApprovalsAutoLoad/${key}`,
        Stream.make(
          GovernanceApprovalsDrawerMessage.AutoLoad({
            scope: props.scope,
            scopeId: props.scopeId
          })
        )
      )
    ]
  },

  update: {
    AutoLoad: ($, message) =>
      $.evolve({
        loadedKey: `${message.scope}:${message.scopeId}`,
        loading: true
      }).run(LoadApprovalsCommand.make({ scope: message.scope, scopeId: message.scopeId })),

    ClickedRefresh: ($) =>
      $.evolve({ loading: true, notice: null }).run(
        LoadApprovalsCommand.make({ scope: $.props.scope, scopeId: $.props.scopeId })
      ),

    ClickedClose: ($) => $.emit(GovernanceApprovalsDrawerEvents.Closed()),

    ClickedDecideAccessRequest: ($, message) =>
      $.evolve({ busyId: message.requestId, notice: null }).run(
        DecideAccessRequestCommand.make({
          scope: $.props.scope,
          scopeId: $.props.scopeId,
          requestId: message.requestId,
          decision: message.decision
        })
      ),

    ClickedResumeAccessRequest: ($, message) =>
      $.evolve({ busyId: message.requestId, notice: null }).run(
        ResumeAccessRequestCommand.make({
          scope: $.props.scope,
          scopeId: $.props.scopeId,
          requestId: message.requestId
        })
      ),

    ClickedResolveBrowserApproval: ($, message) =>
      $.evolve({ busyId: message.approvalId, notice: null }).run(
        ResolveBrowserApprovalCommand.make({
          scope: $.props.scope,
          scopeId: $.props.scopeId,
          approvalId: message.approvalId,
          decision: message.decision
        })
      ),

    SettledLoad: ($, message) => {
      if (!message.ok || !message.snapshot) {
        return $.evolve({
          loading: false,
          notice: message.notice,
          noticeTone: "danger" as const
        })
      }
      return $.evolve({
        loading: false,
        accessRequests: message.snapshot.accessRequests,
        browserApprovals: message.snapshot.browserApprovals
      })
    },

    SettledAction: ($, message) =>
      $.evolve({
        busyId: null,
        loading: true,
        notice: message.notice,
        noticeTone: message.ok ? ("success" as const) : ("danger" as const)
      }).run(LoadApprovalsCommand.make({ scope: $.props.scope, scopeId: $.props.scopeId }))
  },

  view: (h, model) => {
    const pendingAr = model.accessRequests.filter(
      (r) => r.state === "pending" || r.state === "approved"
    )
    const totalPending = pendingAr.length + model.browserApprovals.length

    return h.aside
      .attrs({
        "data-testid": "governance-approvals-drawer",
        "data-pending-count": String(totalPending)
      })
      .class("flex h-full flex-col gap-3 overflow-y-auto border-l border-subtle bg-surface-secondary p-3")
      .children(
        h.div.class("flex items-center justify-between gap-2 border-b border-subtle pb-2").children(
          h.div.class("flex items-center gap-2").children(
            Icon(h, { name: "shield", size: 15 }),
            h.h2.class("text-sm font-medium text-primary").children("Pending Approvals"),
            Badge(h, {
              color: totalPending > 0 ? "warning" : "secondary",
              variant: "soft",
              size: "sm",
              children: String(totalPending)
            })
          ),
          h.div.class("flex items-center gap-1").children(
            Button(h, {
              variant: "ghost",
              color: "secondary",
              size: "xs",
              attrs: {
                "aria-label": "Refresh pending approvals",
                "data-testid": "approvals-refresh-btn"
              },
              disabled: model.loading,
              onClick: GovernanceApprovalsDrawerMessage.ClickedRefresh(),
              children: Icon(h, { name: "refresh", size: 13 })
            }),
            Button(h, {
              variant: "ghost",
              color: "secondary",
              size: "xs",
              attrs: {
                "aria-label": "Close approvals drawer",
                "data-testid": "approvals-close-btn"
              },
              onClick: GovernanceApprovalsDrawerMessage.ClickedClose(),
              children: Icon(h, { name: "x", size: 13 })
            })
          )
        ),

        model.notice
          ? h.div
              .attrs({ "data-testid": "approvals-notice" })
              .children(
                Alert(h, {
                  color: model.noticeTone,
                  variant: "soft",
                  description: model.notice
                })
              )
          : null,

        h.section
          .attrs({ "data-testid": "approvals-access-requests-section" })
          .class("flex flex-col gap-2")
          .children(
            h.div.class("flex items-center justify-between").children(
              h.span.class("text-xs font-medium text-secondary").children("Governance Access Requests (k-of-n)"),
              Badge(h, {
                color: "secondary",
                variant: "soft",
                size: "sm",
                children: String(model.accessRequests.length)
              })
            ),
            model.accessRequests.length === 0
              ? h.div
                  .class("rounded-md border border-subtle bg-surface-tertiary p-2.5 text-xs text-tertiary")
                  .children("No governance access requests in this scope.")
              : h.div.class("flex flex-col gap-2").children(
                  ...model.accessRequests.map((req) =>
                    h.div
                      .key(req.request_id)
                      .attrs({ "data-testid": `access-request-card-${req.request_id}` })
                      .class("flex flex-col gap-2 rounded-lg border border-subtle bg-surface-tertiary p-2.5")
                      .children(
                        h.div.class("flex items-center justify-between gap-2").children(
                          h.span.class("truncate text-xs font-medium text-primary").children(req.action),
                          Badge(h, {
                            color:
                              req.state === "approved" || req.state === "consumed"
                                ? "success"
                                : req.state === "denied" || req.state === "expired"
                                  ? "danger"
                                  : "warning",
                            variant: "soft",
                            size: "sm",
                            children: req.state
                          })
                        ),
                        h.div.class("flex flex-wrap items-center gap-1.5 text-[11px] text-secondary").children(
                          Badge(h, {
                            color: "secondary",
                            variant: "soft",
                            size: "sm",
                            children: `${req.approvals_received}/${req.approvals_required} approved`
                          }),
                          h.span.class("truncate text-tertiary").children(req.request_id)
                        ),
                        h.div.class("flex flex-wrap items-center gap-1.5").children(
                          req.state === "pending"
                            ? Button(h, {
                                variant: "solid",
                                color: "primary",
                                size: "xs",
                                attrs: { "data-testid": `access-request-approve-${req.request_id}` },
                                disabled: model.busyId === req.request_id || !req.can_review,
                                onClick: GovernanceApprovalsDrawerMessage.ClickedDecideAccessRequest({
                                  requestId: req.request_id,
                                  decision: "approve"
                                }),
                                children: [Icon(h, { name: "check", size: 12 }), h.span("Approve")]
                              })
                            : null,
                          req.state === "pending"
                            ? Button(h, {
                                variant: "soft",
                                color: "danger",
                                size: "xs",
                                attrs: { "data-testid": `access-request-deny-${req.request_id}` },
                                disabled: model.busyId === req.request_id || !req.can_review,
                                onClick: GovernanceApprovalsDrawerMessage.ClickedDecideAccessRequest({
                                  requestId: req.request_id,
                                  decision: "deny"
                                }),
                                children: [Icon(h, { name: "x", size: 12 }), h.span("Deny")]
                              })
                            : null,
                          req.state === "approved" && req.can_resume
                            ? Button(h, {
                                variant: "soft",
                                color: "success",
                                size: "xs",
                                attrs: { "data-testid": `access-request-resume-${req.request_id}` },
                                disabled: model.busyId === req.request_id,
                                onClick: GovernanceApprovalsDrawerMessage.ClickedResumeAccessRequest({
                                  requestId: req.request_id
                                }),
                                children: [Icon(h, { name: "play", size: 12 }), h.span("Resume action")]
                              })
                            : null
                        )
                      )
                  )
                )
          ),

        h.section
          .attrs({ "data-testid": "approvals-browser-section" })
          .class("flex flex-col gap-2")
          .children(
            h.div.class("flex items-center justify-between").children(
              h.span.class("text-xs font-medium text-secondary").children("Paused Browser Actions"),
              Badge(h, {
                color: "secondary",
                variant: "soft",
                size: "sm",
                children: String(model.browserApprovals.length)
              })
            ),
            model.browserApprovals.length === 0
              ? h.div
                  .class("rounded-md border border-subtle bg-surface-tertiary p-2.5 text-xs text-tertiary")
                  .children("No paused browser ApprovalCards.")
              : h.div.class("flex flex-col gap-2").children(
                  ...model.browserApprovals.map((item) =>
                    h.div
                      .key(item.approval_id)
                      .attrs({ "data-testid": `browser-approval-card-${item.approval_id}` })
                      .class("flex flex-col gap-2 rounded-lg border border-subtle bg-surface-tertiary p-2.5")
                      .children(
                        h.div.class("flex items-center justify-between gap-2").children(
                          h.span.class("truncate text-xs font-medium text-primary").children(item.title),
                          Badge(h, {
                            color: "warning",
                            variant: "soft",
                            size: "sm",
                            children: `step #${item.paused_at_index}`
                          })
                        ),
                        h.div.class("flex flex-col gap-0.5 text-[11px] text-secondary").children(
                          item.origin ? h.span.class("truncate").children(item.origin) : null,
                          item.target_label
                            ? h.span.class("truncate text-tertiary").children(`${item.action_kind}: ${item.target_label}`)
                            : h.span.class("text-tertiary").children(item.action_kind)
                        ),
                        h.div.class("flex items-center gap-1.5").children(
                          Button(h, {
                            variant: "solid",
                            color: "primary",
                            size: "xs",
                            attrs: { "data-testid": `browser-approval-approve-${item.approval_id}` },
                            disabled: model.busyId === item.approval_id,
                            onClick: GovernanceApprovalsDrawerMessage.ClickedResolveBrowserApproval({
                              approvalId: item.approval_id,
                              decision: "approve"
                            }),
                            children: [Icon(h, { name: "check", size: 12 }), h.span("Approve & Resume")]
                          }),
                          Button(h, {
                            variant: "soft",
                            color: "danger",
                            size: "xs",
                            attrs: { "data-testid": `browser-approval-deny-${item.approval_id}` },
                            disabled: model.busyId === item.approval_id,
                            onClick: GovernanceApprovalsDrawerMessage.ClickedResolveBrowserApproval({
                              approvalId: item.approval_id,
                              decision: "deny"
                            }),
                            children: [Icon(h, { name: "x", size: 12 }), h.span("Deny")]
                          })
                        )
                      )
                  )
                )
          )
      )
  }
})
