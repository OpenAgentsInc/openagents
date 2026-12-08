// Firm reason: 6 (Approved @openagentsinc/ui Darklit Cross-Project Attention Inbox & Routing Rules page, #14490).
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { ProjectRecord } from "@openagentsinc/shared/teams-projects.ts"
import { RingGlyph } from "@openagentsinc/ui"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  EmptyMessage,
  Input,
  Select,
  Switch
} from "@openagentsinc/ui/primitives"
import {
  AttentionInboxQuery,
  AttentionRoutingRulesQuery,
  DeleteAttentionRoutingRuleCommand,
  InteractionMutationAck,
  ResolveProjectInteractionCommand,
  RouteAttentionInteractionCommand
} from "../queries/InteractionQueries.ts"

export const AttentionInboxPageProps = Schema.Struct({
  projects: Schema.Array(ProjectRecord)
})
export type AttentionInboxPageProps = typeof AttentionInboxPageProps.Type

const AttentionInboxPageModel = Schema.Struct({
  refresh: Schema.Number,
  routingInteractionId: Schema.NullOr(Schema.String),
  targetProjectId: Schema.String,
  targetConversationId: Schema.String,
  saveAsRule: Schema.Boolean,
  senderPattern: Schema.String,
  busyId: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})

const AttentionInboxPageMessage = UiSchema.TaggedEnum({
  ClickedRefresh: {},
  ClickedFeedReply: { projectId: Schema.String, interactionId: Schema.String },
  ClickedResolveChoice: {
    projectId: Schema.String,
    interactionId: Schema.String,
    choiceId: Schema.String
  },
  ToggledRouteForm: {
    interactionId: Schema.String,
    defaultProjectId: Schema.String,
    defaultSender: Schema.String
  },
  PickedTargetProject: { projectId: Schema.String },
  UpdatedTargetConversation: { value: Schema.String },
  ToggledSaveAsRule: { checked: Schema.Boolean },
  UpdatedSenderPattern: { value: Schema.String },
  SubmittedRoute: {
    interactionId: Schema.String,
    sourceProjectId: Schema.optional(Schema.String)
  },
  ClickedDeleteRule: { ruleId: Schema.String },
  ClickedOpenProject: { projectId: Schema.String },
  SettledMutation: { result: InteractionMutationAck }
})

export const AttentionInboxPageEvents = UiSchema.TaggedEnum({
  OpenedProject: { projectId: Schema.String }
})

export const AttentionInboxPage = Html.component({
  name: "AttentionInboxPage",
  props: AttentionInboxPageProps,
  model: AttentionInboxPageModel,
  message: AttentionInboxPageMessage,
  events: AttentionInboxPageEvents,
  queries: {
    inbox: {
      query: AttentionInboxQuery,
      args: ($) => ({ refresh: $.model.refresh })
    },
    rules: {
      query: AttentionRoutingRulesQuery,
      args: ($) => ({ refresh: $.model.refresh })
    }
  },
  restore: false
}).make({
  init: ($) => ({
    refresh: 0,
    routingInteractionId: null,
    targetProjectId: $.props.projects[0]?.id ?? "",
    targetConversationId: "",
    saveAsRule: false,
    senderPattern: "",
    busyId: null,
    notice: null,
    error: null
  }),

  update: {
    ClickedRefresh: ($) => $.evolve({ refresh: $.model.refresh + 1, error: null, notice: null }),

    ClickedFeedReply: ($, { interactionId, projectId }) =>
      $.evolve({ busyId: interactionId, error: null, notice: null }).run(
        Command.map(
          ResolveProjectInteractionCommand.make({
            projectId,
            interactionId,
            injectIntoSession: true
          }),
          (result) => AttentionInboxPageMessage.SettledMutation({ result })
        )
      ),

    ClickedResolveChoice: ($, { choiceId, interactionId, projectId }) =>
      $.evolve({ busyId: interactionId, error: null, notice: null }).run(
        Command.map(
          ResolveProjectInteractionCommand.make({
            projectId,
            interactionId,
            choiceId,
            injectIntoSession: true
          }),
          (result) => AttentionInboxPageMessage.SettledMutation({ result })
        )
      ),

    ToggledRouteForm: ($, { defaultProjectId, defaultSender, interactionId }) =>
      $.model.routingInteractionId === interactionId
        ? $.evolve({ routingInteractionId: null })
        : $.evolve({
            routingInteractionId: interactionId,
            targetProjectId: defaultProjectId || $.props.projects[0]?.id || "",
            targetConversationId: "",
            saveAsRule: false,
            senderPattern: defaultSender
          }),

    PickedTargetProject: ($, { projectId }) => $.evolve({ targetProjectId: projectId }),

    UpdatedTargetConversation: ($, { value }) => $.evolve({ targetConversationId: value }),

    ToggledSaveAsRule: ($, { checked }) => $.evolve({ saveAsRule: checked }),

    UpdatedSenderPattern: ($, { value }) => $.evolve({ senderPattern: value }),

    SubmittedRoute: ($, { interactionId, sourceProjectId }) => {
      const targetProjectId = $.model.targetProjectId.trim()
      if (targetProjectId.length === 0) {
        return $.evolve({ error: "Select a destination project." })
      }
      const targetConversationId = $.model.targetConversationId.trim()
      const senderPattern = $.model.senderPattern.trim()
      return $.evolve({
        busyId: interactionId,
        routingInteractionId: null,
        error: null,
        notice: null
      }).run(
        Command.map(
          RouteAttentionInteractionCommand.make({
            interactionId,
            ...(sourceProjectId ? { sourceProjectId } : {}),
            targetProjectId,
            ...(targetConversationId ? { targetConversationId } : {}),
            saveAsRule: $.model.saveAsRule,
            ...(senderPattern ? { senderPattern } : {})
          }),
          (result) => AttentionInboxPageMessage.SettledMutation({ result })
        )
      )
    },

    ClickedDeleteRule: ($, { ruleId }) =>
      $.evolve({ busyId: ruleId, error: null, notice: null }).run(
        Command.map(DeleteAttentionRoutingRuleCommand.make({ ruleId }), (result) =>
          AttentionInboxPageMessage.SettledMutation({ result })
        )
      ),

    ClickedOpenProject: ($, { projectId }) =>
      $.emit(AttentionInboxPageEvents.OpenedProject({ projectId })),

    SettledMutation: ($, { result }) =>
      result._tag === "Ok"
        ? $.evolve({
            busyId: null,
            notice: result.message,
            error: null,
            refresh: $.model.refresh + 1
          })
        : $.evolve({
            busyId: null,
            error: result.message
          })
  },

  view: (h, model) => {
    const inboxData = AsyncResult.isSuccess(h.queries.inbox) ? h.queries.inbox.value : null
    const rulesData = AsyncResult.isSuccess(h.queries.rules) ? h.queries.rules.value : null
    const items = inboxData?.interactions ?? []
    const rules = rulesData?.rules ?? []
    const projectById = new Map(h.props.projects.map((p) => [p.id, p]))

    return h.div
      .attrs({ "data-testid": "attention-inbox-page" })
      .class("flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6 sm:px-8")
      .children(
        h.div.class("mx-auto flex w-full max-w-3xl flex-col gap-6").children(
          // Header
          h.div.class("flex items-center justify-between gap-3").children(
            h.div.class("flex flex-col gap-1").children(
              h.div.class("flex items-center gap-2").children(
                h.h1.class("text-lg font-semibold text-primary").children("Inbox"),
                inboxData && inboxData.openCount > 0
                  ? Badge(h, {
                      color: "secondary",
                      variant: "soft",
                      size: "sm",
                      pill: true,
                      attrs: { "data-testid": "inbox-open-count" },
                      children: `${inboxData.openCount} open`
                    })
                  : null,
                inboxData && inboxData.replyReadyCount > 0
                  ? Badge(h, {
                      color: "info",
                      variant: "soft",
                      size: "sm",
                      pill: true,
                      attrs: { "data-testid": "inbox-reply-ready-count" },
                      children: `${inboxData.replyReadyCount} reply ready`
                    })
                  : null
              ),
              h.p
                .class("text-xs text-secondary")
                .children(
                  "Open asks, incoming teammate replies, and consult approvals across projects."
                )
            ),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              attrs: { "data-testid": "inbox-refresh-btn" },
              onClick: AttentionInboxPageMessage.ClickedRefresh(),
              children: [Icon(h, { name: "refresh", size: 14 }), h.span("Refresh")]
            })
          ),

          model.error
            ? Alert(h, { color: "danger", variant: "soft", description: model.error })
            : null,
          model.notice
            ? Alert(h, { color: "info", variant: "soft", description: model.notice })
            : null,

          // Active asks list
          items.length === 0
            ? EmptyMessage(h, {
                title: "Inbox is clear",
                description:
                  "Outgoing /email or /slack asks, incoming replies, and teammate consult approvals appear here."
              })
            : h.div.class("flex flex-col gap-3").children(
                ...items.map((ixn) => {
                  const projId = ixn.projectId ?? ""
                  const projName = projId ? (projectById.get(projId)?.name ?? projId) : "Direct"
                  const isRouting = model.routingInteractionId === ixn.interactionId
                  const sender = ixn.pendingExternalReply?.respondentLabel ?? ixn.recipientRef ?? ""

                  return h.div
                    .key(ixn.interactionId)
                    .attrs({ "data-testid": `inbox-item-${ixn.interactionId}` })
                    .class("flex flex-col gap-2.5 rounded-xl border border-subtle bg-surface-secondary p-4")
                    .children(
                      h.div.class("flex items-start justify-between gap-2").children(
                        h.div.class("flex min-w-0 items-start gap-2.5").children(
                          h.span.class("mt-0.5 shrink-0").children(
                            RingGlyph(h, {
                              state: "semantic",
                              tone: ixn.hasPendingExternalReply ? "info" : "warn",
                              size: 14,
                              label: ixn.hasPendingExternalReply ? "Reply ready" : "Waiting"
                            })
                          ),
                          h.div.class("min-w-0 flex-1").children(
                            h.div.class("flex flex-wrap items-center gap-2").children(
                              h.span
                                .class("text-sm font-medium text-primary")
                                .children(ixn.title),
                              Badge(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "sm",
                                children: projName
                              }),
                              ixn.kind === "disclosure_signoff"
                                ? Badge(h, {
                                    color: "warning",
                                    variant: "soft",
                                    size: "sm",
                                    children: "Consult approval"
                                  })
                                : null
                            ),
                            h.p.class("mt-1 text-xs text-secondary").children(ixn.prompt),
                            ixn.pendingExternalReply
                              ? h.div
                                  .attrs({
                                    "data-testid": `inbox-reply-preview-${ixn.interactionId}`
                                  })
                                  .class(
                                    "mt-2 rounded-lg border border-subtle bg-surface-tertiary px-3 py-2 text-xs text-primary"
                                  )
                                  .children(
                                    `${ixn.pendingExternalReply.respondentLabel}: ${ixn.pendingExternalReply.rawText}`
                                  )
                              : null
                          )
                        )
                      ),

                      h.div.class("flex flex-wrap items-center gap-2 pt-1").children(
                        ixn.hasPendingExternalReply && projId.length > 0
                          ? Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "xs",
                              loading: model.busyId === ixn.interactionId,
                              attrs: { "data-testid": `inbox-feed-btn-${ixn.interactionId}` },
                              onClick: AttentionInboxPageMessage.ClickedFeedReply({
                                projectId: projId,
                                interactionId: ixn.interactionId
                              }),
                              children: "Feed into session"
                            })
                          : null,
                        !ixn.hasPendingExternalReply && projId.length > 0
                          ? ixn.choices.map((c) =>
                              Button(h, {
                                key: c.id,
                                color: c.recommended ? "primary" : "secondary",
                                variant: c.recommended ? "solid" : "outline",
                                size: "xs",
                                loading: model.busyId === ixn.interactionId,
                                attrs: {
                                  "data-testid": `inbox-choice-btn-${ixn.interactionId}-${c.id}`
                                },
                                onClick: AttentionInboxPageMessage.ClickedResolveChoice({
                                  projectId: projId,
                                  interactionId: ixn.interactionId,
                                  choiceId: c.id
                                }),
                                children: c.label
                              })
                            )
                          : null,
                        Button(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "xs",
                          attrs: { "data-testid": `inbox-route-toggle-${ixn.interactionId}` },
                          onClick: AttentionInboxPageMessage.ToggledRouteForm({
                            interactionId: ixn.interactionId,
                            defaultProjectId: projId || h.props.projects[0]?.id || "",
                            defaultSender: sender
                          }),
                          children: isRouting ? "Cancel route" : "Route to session"
                        }),
                        projId.length > 0
                          ? Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "xs",
                              onClick: AttentionInboxPageMessage.ClickedOpenProject({
                                projectId: projId
                              }),
                              children: "Open project"
                            })
                          : null
                      ),

                      // Route to session picker + standing rule toggle
                      isRouting
                        ? h.div
                            .attrs({ "data-testid": `inbox-route-form-${ixn.interactionId}` })
                            .class(
                              "mt-2 flex flex-col gap-2.5 rounded-lg border border-default bg-surface p-3"
                            )
                            .children(
                              h.props.projects.length > 0
                                ? Select(h, {
                                    key: `route-proj-${ixn.interactionId}`,
                                    props: {
                                      value: model.targetProjectId,
                                      items: h.props.projects.map((p) => ({
                                        value: p.id,
                                        label: p.name
                                      })),
                                      size: "sm",
                                      ariaLabel: "Target project",
                                      testId: `inbox-route-project-${ixn.interactionId}`
                                    },
                                    onEmit: {
                                      Picked: ({ value }) =>
                                        AttentionInboxPageMessage.PickedTargetProject({
                                          projectId: value
                                        })
                                    }
                                  })
                                : Input(h, {
                                    value: model.targetProjectId,
                                    placeholder: "Target project ID",
                                    size: "sm",
                                    ariaLabel: "Target project ID",
                                    testId: `inbox-route-project-input-${ixn.interactionId}`,
                                    onInput: (value) =>
                                      AttentionInboxPageMessage.PickedTargetProject({
                                        projectId: value
                                      })
                                  }),
                              Input(h, {
                                value: model.targetConversationId,
                                placeholder: "Target session ID (optional — defaults to project chat)",
                                size: "sm",
                                ariaLabel: "Target session ID",
                                testId: `inbox-route-session-${ixn.interactionId}`,
                                onInput: (value) =>
                                  AttentionInboxPageMessage.UpdatedTargetConversation({ value })
                              }),
                              h.div.class("flex items-center justify-between gap-2").children(
                                Switch(h, {
                                  checked: model.saveAsRule,
                                  label: "Always route matching asks here",
                                  testId: `inbox-route-save-rule-${ixn.interactionId}`,
                                  onCheckedChange: (checked) =>
                                    AttentionInboxPageMessage.ToggledSaveAsRule({ checked })
                                })
                              ),
                              model.saveAsRule
                                ? Input(h, {
                                    value: model.senderPattern,
                                    placeholder: "Sender pattern (e.g. evan@arenahall.com)",
                                    size: "sm",
                                    ariaLabel: "Sender pattern",
                                    testId: `inbox-route-sender-${ixn.interactionId}`,
                                    onInput: (value) =>
                                      AttentionInboxPageMessage.UpdatedSenderPattern({ value })
                                  })
                                : null,
                              h.div.class("flex justify-end").children(
                                Button(h, {
                                  color: "primary",
                                  variant: "solid",
                                  size: "xs",
                                  attrs: {
                                    "data-testid": `inbox-route-submit-${ixn.interactionId}`
                                  },
                                  onClick: AttentionInboxPageMessage.SubmittedRoute({
                                    interactionId: ixn.interactionId,
                                    ...(projId ? { sourceProjectId: projId } : {})
                                  }),
                                  children: model.saveAsRule ? "Route & save rule" : "Route"
                                })
                              )
                            )
                        : null
                    )
                })
              ),

          // Saved standing routing rules
          rules.length > 0
            ? h.section
                .attrs({ "data-testid": "inbox-routing-rules" })
                .class("flex flex-col gap-2.5 border-t border-subtle pt-5")
                .children(
                  h.h2
                    .class("text-xs font-semibold text-secondary")
                    .children(`Routing rules (${rules.length})`),
                  ...rules.map((rule) => {
                    const targetProj =
                      projectById.get(rule.targetProjectId)?.name ?? rule.targetProjectId
                    return h.div
                      .key(rule.ruleId)
                      .attrs({ "data-testid": `inbox-rule-row-${rule.ruleId}` })
                      .class(
                        "flex items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-secondary px-3 py-2 text-xs"
                      )
                      .children(
                        h.div.class("min-w-0 flex-1").children(
                          h.span
                            .class("font-medium text-primary")
                            .children(rule.senderPattern || rule.subjectContains || "All asks"),
                          h.span
                            .class("text-tertiary")
                            .children(
                              ` → ${targetProj}${rule.targetConversationId ? ` (${rule.targetConversationId})` : ""}`
                            )
                        ),
                        Button(h, {
                          color: "danger",
                          variant: "ghost",
                          size: "2xs",
                          attrs: { "data-testid": `inbox-rule-delete-${rule.ruleId}` },
                          onClick: AttentionInboxPageMessage.ClickedDeleteRule({
                            ruleId: rule.ruleId
                          }),
                          children: "Delete"
                        })
                      )
                  })
                )
            : null
        )
      )
  }
})
