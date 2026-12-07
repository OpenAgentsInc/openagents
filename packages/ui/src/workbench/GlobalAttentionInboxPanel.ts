// Firm reason: 6 (Approved @openagentsinc/ui monochrome Effect v4 workbench component for cross-project Global Attention Inbox, session picker, and routing rules, #14384).
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  AttentionRoutingRule,
  InteractionRecord
} from "@openagentsinc/shared/interactions.ts"
import { Icon } from "../icons/index.ts"
import {
  Badge,
  Button,
  EmptyMessage,
  Input,
  Select,
  Switch,
  Textarea
} from "../primitives/index.ts"

export const AttentionTargetProjectItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String
})
export type AttentionTargetProjectItem = typeof AttentionTargetProjectItem.Type

export const AttentionTargetSessionItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  projectId: Schema.optional(Schema.String)
})
export type AttentionTargetSessionItem = typeof AttentionTargetSessionItem.Type

export const AttentionInboxTab = Schema.Literals([
  "all",
  "outgoing",
  "incoming",
  "rules"
])
export type AttentionInboxTab = typeof AttentionInboxTab.Type

export const GlobalAttentionInboxPanelProps = Schema.Struct({
  interactions: Schema.Array(InteractionRecord),
  rules: Schema.Array(AttentionRoutingRule),
  projects: Schema.Array(AttentionTargetProjectItem),
  sessions: Schema.Array(AttentionTargetSessionItem),
  currentAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  currentUserEmail: Schema.optional(Schema.NullOr(Schema.String)),
  busyInteractionId: Schema.optional(Schema.NullOr(Schema.String)),
  creatingRule: Schema.optional(Schema.Boolean)
})
export type GlobalAttentionInboxPanelProps = typeof GlobalAttentionInboxPanelProps.Type

export const GlobalAttentionInboxPanelModel = Schema.Struct({
  activeTab: AttentionInboxTab,
  searchQuery: Schema.String,
  noteDraftById: Schema.Record(Schema.String, Schema.String),
  routePickerOpenById: Schema.Record(Schema.String, Schema.Boolean),
  routeProjectById: Schema.Record(Schema.String, Schema.String),
  routeSessionById: Schema.Record(Schema.String, Schema.String),
  saveRuleById: Schema.Record(Schema.String, Schema.Boolean),
  newRuleOpen: Schema.Boolean,
  newRuleSenderPattern: Schema.String,
  newRuleSubjectContains: Schema.String,
  newRuleProjectId: Schema.String,
  newRuleSessionId: Schema.String
})
export type GlobalAttentionInboxPanelModel = typeof GlobalAttentionInboxPanelModel.Type

export const GlobalAttentionInboxPanelMessage = UiSchema.TaggedEnum({
  PickedTab: { tab: AttentionInboxTab },
  UpdatedSearch: { value: Schema.String },
  UpdatedNoteDraft: { interactionId: Schema.String, value: Schema.String },
  ClickedChoice: {
    interactionId: Schema.String,
    projectId: Schema.optional(Schema.String),
    choiceId: Schema.String
  },
  ClickedFeedIntoSession: {
    interactionId: Schema.String,
    projectId: Schema.optional(Schema.String)
  },
  SubmittedFreeformReply: {
    interactionId: Schema.String,
    projectId: Schema.optional(Schema.String)
  },
  ToggledRoutePicker: { interactionId: Schema.String, defaultProjectId: Schema.String },
  PickedRouteProject: { interactionId: Schema.String, projectId: Schema.String },
  PickedRouteSession: { interactionId: Schema.String, sessionId: Schema.String },
  ToggledSaveAsRule: { interactionId: Schema.String, checked: Schema.Boolean },
  SubmittedRouteToSession: {
    interactionId: Schema.String,
    sourceProjectId: Schema.optional(Schema.String),
    senderHint: Schema.String
  },
  ToggledNewRuleForm: {},
  UpdatedNewRuleSender: { value: Schema.String },
  UpdatedNewRuleSubject: { value: Schema.String },
  PickedNewRuleProject: { projectId: Schema.String },
  PickedNewRuleSession: { sessionId: Schema.String },
  SubmittedNewRule: {},
  ClickedDeleteRule: { ruleId: Schema.String },
  ClickedOpenSession: { conversationId: Schema.String }
})
export type GlobalAttentionInboxPanelMessage = typeof GlobalAttentionInboxPanelMessage.Type

export const GlobalAttentionInboxPanelEvents = UiSchema.TaggedEnum({
  RequestedResolveInteraction: {
    interactionId: Schema.String,
    projectId: Schema.optional(Schema.String),
    choiceId: Schema.optional(Schema.String),
    freeformText: Schema.optional(Schema.String),
    injectIntoSession: Schema.Boolean
  },
  RequestedRouteInteraction: {
    interactionId: Schema.String,
    sourceProjectId: Schema.optional(Schema.String),
    targetProjectId: Schema.String,
    targetConversationId: Schema.optional(Schema.String),
    saveAsRule: Schema.Boolean,
    senderPattern: Schema.optional(Schema.String)
  },
  RequestedCreateRule: {
    senderPattern: Schema.String,
    subjectContains: Schema.optional(Schema.String),
    targetProjectId: Schema.String,
    targetConversationId: Schema.optional(Schema.String)
  },
  RequestedDeleteRule: { ruleId: Schema.String },
  RequestedOpenSession: { conversationId: Schema.String }
})
export type GlobalAttentionInboxPanelEvents = typeof GlobalAttentionInboxPanelEvents.Type

const isIncomingForPrincipal = (
  ixn: InteractionRecord,
  accountId: string | null | undefined,
  email: string | null | undefined
): boolean => {
  if (accountId && ixn.recipientAccountId === accountId) return true
  const normEmail = (email ?? "").trim().toLowerCase()
  if (normEmail && ixn.recipientRef?.trim().toLowerCase() === normEmail) return true
  if (accountId && ixn.accountId !== accountId) return true
  return ixn.kind === "approval" || ixn.kind === "review"
}

export const GlobalAttentionInboxPanel = Html.component({
  name: "GlobalAttentionInboxPanel",
  props: GlobalAttentionInboxPanelProps,
  model: GlobalAttentionInboxPanelModel,
  message: GlobalAttentionInboxPanelMessage,
  events: GlobalAttentionInboxPanelEvents,
  restore: false
}).make({
  init: ({ props }) => ({
    activeTab: "all" as const,
    searchQuery: "",
    noteDraftById: {},
    routePickerOpenById: {},
    routeProjectById: {},
    routeSessionById: {},
    saveRuleById: {},
    newRuleOpen: false,
    newRuleSenderPattern: "",
    newRuleSubjectContains: "",
    newRuleProjectId: props.projects[0]?.id ?? "",
    newRuleSessionId: ""
  }),

  update: {
    PickedTab: ($, { tab }) => $.evolve({ activeTab: tab }),
    UpdatedSearch: ($, { value }) => $.evolve({ searchQuery: value }),
    UpdatedNoteDraft: ($, { interactionId, value }) =>
      $.evolve({
        noteDraftById: { ...$.model.noteDraftById, [interactionId]: value }
      }),

    ClickedChoice: ($, { interactionId, projectId, choiceId }) =>
      $.emit(
        GlobalAttentionInboxPanelEvents.RequestedResolveInteraction({
          interactionId,
          ...(projectId ? { projectId } : {}),
          choiceId,
          injectIntoSession: true
        })
      ),

    ClickedFeedIntoSession: ($, { interactionId, projectId }) =>
      $.emit(
        GlobalAttentionInboxPanelEvents.RequestedResolveInteraction({
          interactionId,
          ...(projectId ? { projectId } : {}),
          injectIntoSession: true
        })
      ),

    SubmittedFreeformReply: ($, { interactionId, projectId }) => {
      const text = ($.model.noteDraftById[interactionId] ?? "").trim()
      if (!text) return $.model
      return $.evolve({
        noteDraftById: { ...$.model.noteDraftById, [interactionId]: "" }
      }).emit(
        GlobalAttentionInboxPanelEvents.RequestedResolveInteraction({
          interactionId,
          ...(projectId ? { projectId } : {}),
          freeformText: text,
          injectIntoSession: true
        })
      )
    },

    ToggledRoutePicker: ($, { interactionId, defaultProjectId }) => {
      const nextOpen = !$.model.routePickerOpenById[interactionId]
      const fallbackProj =
        $.model.routeProjectById[interactionId] ||
        defaultProjectId ||
        $.props.projects[0]?.id ||
        ""
      return $.evolve({
        routePickerOpenById: { ...$.model.routePickerOpenById, [interactionId]: nextOpen },
        routeProjectById: { ...$.model.routeProjectById, [interactionId]: fallbackProj }
      })
    },

    PickedRouteProject: ($, { interactionId, projectId }) =>
      $.evolve({
        routeProjectById: { ...$.model.routeProjectById, [interactionId]: projectId }
      }),

    PickedRouteSession: ($, { interactionId, sessionId }) =>
      $.evolve({
        routeSessionById: { ...$.model.routeSessionById, [interactionId]: sessionId }
      }),

    ToggledSaveAsRule: ($, { interactionId, checked }) =>
      $.evolve({
        saveRuleById: { ...$.model.saveRuleById, [interactionId]: checked }
      }),

    SubmittedRouteToSession: ($, { interactionId, sourceProjectId, senderHint }) => {
      const targetProjectId =
        ($.model.routeProjectById[interactionId] ?? "").trim() ||
        $.props.projects[0]?.id ||
        ""
      if (!targetProjectId) return $.model
      const targetConversationId = ($.model.routeSessionById[interactionId] ?? "").trim()
      const saveAsRule = Boolean($.model.saveRuleById[interactionId])
      return $.evolve({
        routePickerOpenById: { ...$.model.routePickerOpenById, [interactionId]: false }
      }).emit(
        GlobalAttentionInboxPanelEvents.RequestedRouteInteraction({
          interactionId,
          ...(sourceProjectId ? { sourceProjectId } : {}),
          targetProjectId,
          ...(targetConversationId ? { targetConversationId } : {}),
          saveAsRule,
          ...(saveAsRule && senderHint ? { senderPattern: senderHint } : {})
        })
      )
    },

    ToggledNewRuleForm: ($) =>
      $.evolve({
        newRuleOpen: !$.model.newRuleOpen,
        newRuleProjectId: $.model.newRuleProjectId || $.props.projects[0]?.id || ""
      }),

    UpdatedNewRuleSender: ($, { value }) => $.evolve({ newRuleSenderPattern: value }),
    UpdatedNewRuleSubject: ($, { value }) => $.evolve({ newRuleSubjectContains: value }),
    PickedNewRuleProject: ($, { projectId }) => $.evolve({ newRuleProjectId: projectId }),
    PickedNewRuleSession: ($, { sessionId }) => $.evolve({ newRuleSessionId: sessionId }),

    SubmittedNewRule: ($) => {
      const senderPattern = $.model.newRuleSenderPattern.trim()
      const targetProjectId =
        $.model.newRuleProjectId.trim() || $.props.projects[0]?.id || ""
      if (!senderPattern || !targetProjectId) return $.model
      const sub = $.model.newRuleSubjectContains.trim()
      const sess = $.model.newRuleSessionId.trim()
      return $.evolve({
        newRuleOpen: false,
        newRuleSenderPattern: "",
        newRuleSubjectContains: ""
      }).emit(
        GlobalAttentionInboxPanelEvents.RequestedCreateRule({
          senderPattern,
          ...(sub ? { subjectContains: sub } : {}),
          targetProjectId,
          ...(sess ? { targetConversationId: sess } : {})
        })
      )
    },

    ClickedDeleteRule: ($, { ruleId }) =>
      $.emit(GlobalAttentionInboxPanelEvents.RequestedDeleteRule({ ruleId })),

    ClickedOpenSession: ($, { conversationId }) =>
      $.emit(GlobalAttentionInboxPanelEvents.RequestedOpenSession({ conversationId }))
  },

  view: (h, model) => {
    const {
      interactions,
      rules,
      projects,
      sessions,
      currentAccountId,
      currentUserEmail,
      busyInteractionId,
      creatingRule
    } = h.props

    const projectNameById = new Map(projects.map((p) => [p.id, p.name]))
    const activeItems = interactions.filter(
      (i) => i.state === "open" || i.state === "viewed" || i.state === "draft"
    )
    const replyReadyCount = activeItems.filter((i) => i.hasPendingExternalReply).length
    const outgoingItems = activeItems.filter(
      (i) => !currentAccountId || i.accountId === currentAccountId
    )
    const incomingItems = activeItems.filter((i) =>
      isIncomingForPrincipal(i, currentAccountId, currentUserEmail)
    )

    const q = model.searchQuery.trim().toLowerCase()
    const baseList =
      model.activeTab === "outgoing"
        ? outgoingItems
        : model.activeTab === "incoming"
          ? incomingItems
          : activeItems
    const filteredList = q
      ? baseList.filter((i) =>
          `${i.title} ${i.prompt} ${i.recipientRef ?? ""} ${i.interactionId}`
            .toLowerCase()
            .includes(q)
        )
      : baseList

    const projectSelectItems = projects.map((p) => ({ value: p.id, label: p.name }))
    const sessionSelectItems = [
      { value: "", label: "Project Coordinator (default)" },
      ...sessions.map((s) => ({ value: s.id, label: s.title || s.id.slice(0, 12) }))
    ]

    const tabs: ReadonlyArray<{
      readonly id: AttentionInboxTab
      readonly label: string
      readonly count: number
    }> = [
      { id: "all", label: "All Attention", count: activeItems.length },
      { id: "outgoing", label: "Outgoing Sessions", count: outgoingItems.length },
      { id: "incoming", label: "Incoming & Approvals", count: incomingItems.length },
      { id: "rules", label: "Routing Rules", count: rules.length }
    ]

    return h.div
      .attrs({ "data-testid": "global-attention-inbox-panel" })
      .class("mx-auto flex w-full max-w-4xl flex-col gap-4 px-4 py-6")
      .children(
        // Header
        h.div.class("flex flex-wrap items-center justify-between gap-3 border-b border-subtle pb-4").children(
          h.div.class("flex flex-col gap-1").children(
            h.div.class("flex items-center gap-2").children(
              Icon(h, { name: "bell", size: 18 }),
              h.h1
                .class("text-base font-semibold text-primary")
                .children("Global Attention Inbox"),
              activeItems.length > 0
                ? Badge(h, {
                    color: "secondary",
                    variant: "solid",
                    size: "sm",
                    pill: true,
                    attrs: { "data-testid": "global-attention-count-badge" },
                    children:
                      replyReadyCount > 0
                        ? `${replyReadyCount} reply ready · ${activeItems.length} open`
                        : `${activeItems.length} open`
                  })
                : null
            ),
            h.p
              .class("text-xs text-secondary")
              .children(
                "Track dangling sessions waiting on external asks, feed incoming replies back into threads, or route incoming asks with persistent rules."
              )
          ),
          h.div.class("w-60").children(
            Input(h, {
              value: model.searchQuery,
              placeholder: "Filter asks, people, IDs…",
              size: "xs",
              variant: "outline",
              ariaLabel: "Filter attention inbox",
              testId: "attention-search-input",
              onInput: (value) => GlobalAttentionInboxPanelMessage.UpdatedSearch({ value })
            })
          )
        ),

        // Tabs
        h.div.class("flex flex-wrap items-center gap-1.5").children(
          ...tabs.map((t) =>
            Button(h, {
              key: `attn-tab-${t.id}`,
              color: "secondary",
              variant: model.activeTab === t.id ? "soft" : "ghost",
              size: "xs",
              attrs: { "data-testid": `attention-tab-${t.id}` },
              onClick: GlobalAttentionInboxPanelMessage.PickedTab({ tab: t.id }),
              children: [
                h.span(t.label),
                Badge(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "sm",
                  pill: true,
                  children: String(t.count)
                })
              ]
            })
          )
        ),

        // Rules Tab vs Interaction List
        model.activeTab === "rules"
          ? h.div
              .attrs({ "data-testid": "attention-rules-view" })
              .class("flex flex-col gap-3")
              .children(
                h.div.class("flex items-center justify-between gap-2").children(
                  h.span
                    .class("text-xs font-medium text-secondary")
                    .children("Persistent Incoming Ask Routing Rules"),
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "attention-new-rule-toggle-btn" },
                    onClick: GlobalAttentionInboxPanelMessage.ToggledNewRuleForm(),
                    children: [
                      Icon(h, { name: "plus", size: 12 }),
                      h.span(model.newRuleOpen ? "Cancel" : "New Routing Rule")
                    ]
                  })
                ),
                model.newRuleOpen
                  ? h.div
                      .attrs({ "data-testid": "attention-new-rule-form" })
                      .class("rounded-lg border border-default bg-surface-elevated p-3 flex flex-col gap-2.5")
                      .children(
                        h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-2").children(
                          Input(h, {
                            value: model.newRuleSenderPattern,
                            placeholder: "Sender or recipient match (e.g. lead@example.com or *)",
                            size: "xs",
                            variant: "outline",
                            ariaLabel: "Sender pattern",
                            testId: "attention-rule-sender-input",
                            onInput: (value) =>
                              GlobalAttentionInboxPanelMessage.UpdatedNewRuleSender({ value })
                          }),
                          Input(h, {
                            value: model.newRuleSubjectContains,
                            placeholder: "Optional topic keyword",
                            size: "xs",
                            variant: "outline",
                            ariaLabel: "Subject keyword",
                            testId: "attention-rule-subject-input",
                            onInput: (value) =>
                              GlobalAttentionInboxPanelMessage.UpdatedNewRuleSubject({ value })
                          })
                        ),
                        h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-2").children(
                          Select(h, {
                            key: "new-rule-project-select",
                            props: {
                              value: model.newRuleProjectId || projects[0]?.id || null,
                              items: projectSelectItems,
                              placeholder: "Select target project",
                              size: "xs",
                              variant: "outline",
                              testId: "attention-rule-project-select"
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                GlobalAttentionInboxPanelMessage.PickedNewRuleProject({
                                  projectId: value
                                })
                            }
                          }),
                          Select(h, {
                            key: "new-rule-session-select",
                            props: {
                              value: model.newRuleSessionId,
                              items: sessionSelectItems,
                              placeholder: "Target session",
                              size: "xs",
                              variant: "outline",
                              testId: "attention-rule-session-select"
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                GlobalAttentionInboxPanelMessage.PickedNewRuleSession({
                                  sessionId: value
                                })
                            }
                          })
                        ),
                        h.div.class("flex justify-end").children(
                          Button(h, {
                            color: "primary",
                            variant: "solid",
                            size: "xs",
                            disabled:
                              creatingRule === true || model.newRuleSenderPattern.trim().length === 0,
                            attrs: { "data-testid": "attention-rule-save-btn" },
                            onClick: GlobalAttentionInboxPanelMessage.SubmittedNewRule(),
                            children: "Save Routing Rule"
                          })
                        )
                      )
                  : null,
                rules.length === 0
                  ? EmptyMessage(h, {
                      icon: "git-branch",
                      title: "No persistent routing rules yet",
                      description:
                        "Route any ask using the Session Picker and enable 'Always route asks from this sender here' to automate triage."
                    })
                  : h.div.class("flex flex-col gap-2").children(
                      ...rules.map((r) =>
                        h.div
                          .key(r.ruleId)
                          .attrs({ "data-testid": `attention-rule-card-${r.ruleId}` })
                          .class(
                            "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-default bg-surface p-3"
                          )
                          .children(
                            h.div.class("flex flex-col gap-0.5").children(
                              h.div.class("flex items-center gap-2 text-xs font-medium text-primary").children(
                                h.span(`Match: ${r.senderPattern}`),
                                r.subjectContains ? Badge(h, { color: "secondary", variant: "soft", size: "sm", children: `topic:${r.subjectContains}` }) : null,
                                Icon(h, { name: "arrow-right", size: 14, label: "routes to" }),
                                h.span(projectNameById.get(r.targetProjectId) ?? r.targetProjectId),
                                r.targetConversationId
                                  ? h.span
                                      .class("font-mono text-[11px] text-tertiary")
                                      .children(`(${r.targetConversationId.slice(0, 12)})`)
                                  : null
                              ),
                              h.span
                                .class("text-[11px] text-tertiary")
                                .children(`Auto-routed ${r.hitCount} ask(s)`)
                            ),
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "2xs",
                              attrs: { "data-testid": `attention-rule-delete-${r.ruleId}` },
                              onClick: GlobalAttentionInboxPanelMessage.ClickedDeleteRule({
                                ruleId: r.ruleId
                              }),
                              children: "Remove"
                            })
                          )
                      )
                    )
              )
          : filteredList.length === 0
            ? EmptyMessage(h, {
                icon: "check",
                title: "All clear",
                description: "No open asks, approvals, or reply-ready sessions require your attention."
              })
            : h.div.class("flex flex-col gap-3").children(
                ...filteredList.map((ixn) => {
                  const isBusy = busyInteractionId === ixn.interactionId
                  const projLabel = ixn.projectId
                    ? (projectNameById.get(ixn.projectId) ?? ixn.projectId)
                    : "Unassigned"
                  const pickerOpen = Boolean(model.routePickerOpenById[ixn.interactionId])
                  const selectedProj =
                    model.routeProjectById[ixn.interactionId] ||
                    ixn.projectId ||
                    projects[0]?.id ||
                    ""
                  const selectedSess = model.routeSessionById[ixn.interactionId] ?? ""
                  const saveAsRule = Boolean(model.saveRuleById[ixn.interactionId])
                  const senderHint =
                    ixn.recipientRef || ixn.externalBindings[0]?.recipient || ixn.accountId

                  return h.div
                    .key(ixn.interactionId)
                    .attrs({ "data-testid": `attention-card-${ixn.interactionId}` })
                    .class("rounded-lg border border-default bg-surface p-3.5 flex flex-col gap-2.5")
                    .children(
                      h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                        h.div.class("flex flex-wrap items-center gap-1.5").children(
                          Badge(h, {
                            color: "secondary",
                            variant: ixn.hasPendingExternalReply ? "solid" : "soft",
                            size: "sm",
                            pill: true,
                            children: ixn.hasPendingExternalReply
                              ? "Reply Ready"
                              : ixn.kind.toUpperCase()
                          }),
                          h.span.class("text-xs font-medium text-secondary").children(projLabel),
                          ixn.recipientRef
                            ? h.span
                                .class("text-[11px] text-tertiary")
                                .children(`· ${ixn.recipientRef}`)
                            : null,
                          h.span
                            .class("font-mono text-[11px] text-tertiary")
                            .children(`· resume:${ixn.resumeMode}`)
                        ),
                        h.div.class("flex items-center gap-1.5").children(
                          ixn.targetKind === "conversation"
                            ? Button(h, {
                                color: "secondary",
                                variant: "ghost",
                                size: "2xs",
                                attrs: {
                                  "data-testid": `attention-open-session-${ixn.interactionId}`
                                },
                                onClick: GlobalAttentionInboxPanelMessage.ClickedOpenSession({
                                  conversationId: ixn.targetId
                                }),
                                children: "Open Session"
                              })
                            : null,
                          Button(h, {
                            color: "secondary",
                            variant: "outline",
                            size: "2xs",
                            attrs: {
                              "data-testid": `attention-route-toggle-${ixn.interactionId}`
                            },
                            onClick: GlobalAttentionInboxPanelMessage.ToggledRoutePicker({
                              interactionId: ixn.interactionId,
                              defaultProjectId: ixn.projectId ?? ""
                            }),
                            children: pickerOpen ? "Close Picker" : "Route to Session"
                          })
                        )
                      ),

                      h.div.class("text-sm font-medium text-primary").children(ixn.title),
                      h.div.class("text-xs text-secondary whitespace-pre-wrap").children(ixn.prompt),

                      // Pending External Reply Highlight + One-Click Feed Into Session
                      ixn.hasPendingExternalReply && ixn.pendingExternalReply
                        ? h.div
                            .attrs({
                              "data-testid": `attention-pending-reply-${ixn.interactionId}`
                            })
                            .class(
                              "rounded-md border border-default bg-surface-elevated p-2.5 flex flex-wrap items-center justify-between gap-2"
                            )
                            .children(
                              h.div.class("flex flex-col gap-0.5 text-xs").children(
                                h.span
                                  .class("font-semibold text-primary")
                                  .children(
                                    `Reply from ${ixn.pendingExternalReply.respondentLabel} (${ixn.pendingExternalReply.channel})`
                                  ),
                                h.span
                                  .class("text-secondary")
                                  .children(
                                    ixn.pendingExternalReply.choiceLabel ??
                                      ixn.pendingExternalReply.freeformText ??
                                      ixn.pendingExternalReply.rawText
                                  )
                              ),
                              Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                disabled: isBusy,
                                attrs: {
                                  "data-testid": `attention-feed-session-${ixn.interactionId}`
                                },
                                onClick: GlobalAttentionInboxPanelMessage.ClickedFeedIntoSession({
                                  interactionId: ixn.interactionId,
                                  ...(ixn.projectId ? { projectId: ixn.projectId } : {})
                                }),
                                children: "Feed Answer Into Session"
                              })
                            )
                        : null,

                      // Inline Choice Buttons
                      ixn.choices.length > 0
                        ? h.div.class("flex flex-wrap gap-1.5").children(
                            ...ixn.choices.map((c) =>
                              Button(h, {
                                key: `${ixn.interactionId}-${c.id}`,
                                color: c.recommended ? "primary" : "secondary",
                                variant: c.recommended ? "soft" : "outline",
                                size: "2xs",
                                disabled: isBusy,
                                attrs: {
                                  "data-testid": `attention-choice-${ixn.interactionId}-${c.id}`
                                },
                                onClick: GlobalAttentionInboxPanelMessage.ClickedChoice({
                                  interactionId: ixn.interactionId,
                                  ...(ixn.projectId ? { projectId: ixn.projectId } : {}),
                                  choiceId: c.id
                                }),
                                children: c.recommended ? `${c.label} · Recommended` : c.label
                              })
                            )
                          )
                        : null,

                      // Inline Freeform Reply
                      ixn.allowFreeform
                        ? h.div.class("flex items-start gap-1.5 pt-1").children(
                            Textarea(h, {
                              value: model.noteDraftById[ixn.interactionId] ?? "",
                              placeholder: "Write an answer to feed directly into the session…",
                              rows: 1,
                              size: "sm",
                              variant: "outline",
                              attrs: {
                                "aria-label": "Freeform decision reply",
                                "data-testid": `attention-note-input-${ixn.interactionId}`
                              },
                              onInput: (value) =>
                                GlobalAttentionInboxPanelMessage.UpdatedNoteDraft({
                                  interactionId: ixn.interactionId,
                                  value
                                })
                            }),
                            Button(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "xs",
                              disabled:
                                isBusy ||
                                (model.noteDraftById[ixn.interactionId] ?? "").trim().length === 0,
                              attrs: {
                                "data-testid": `attention-note-submit-${ixn.interactionId}`
                              },
                              onClick: GlobalAttentionInboxPanelMessage.SubmittedFreeformReply({
                                interactionId: ixn.interactionId,
                                ...(ixn.projectId ? { projectId: ixn.projectId } : {})
                              }),
                              children: "Send & Resume"
                            })
                          )
                        : null,

                      // Session Picker + Always Route Rule Drawer
                      pickerOpen
                        ? h.div
                            .attrs({
                              "data-testid": `attention-route-picker-${ixn.interactionId}`
                            })
                            .class(
                              "rounded-md border border-default bg-surface-elevated p-3 flex flex-col gap-2.5 mt-1"
                            )
                            .children(
                              h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-2").children(
                                Select(h, {
                                  key: `route-proj-${ixn.interactionId}`,
                                  props: {
                                    value: selectedProj || null,
                                    items: projectSelectItems,
                                    placeholder: "Select target project",
                                    size: "xs",
                                    variant: "outline",
                                    testId: `attention-picker-project-${ixn.interactionId}`
                                  },
                                  onEmit: {
                                    Picked: ({ value }) =>
                                      GlobalAttentionInboxPanelMessage.PickedRouteProject({
                                        interactionId: ixn.interactionId,
                                        projectId: value
                                      })
                                  }
                                }),
                                Select(h, {
                                  key: `route-sess-${ixn.interactionId}`,
                                  props: {
                                    value: selectedSess,
                                    items: sessionSelectItems,
                                    placeholder: "Select target session",
                                    size: "xs",
                                    variant: "outline",
                                    testId: `attention-picker-session-${ixn.interactionId}`
                                  },
                                  onEmit: {
                                    Picked: ({ value }) =>
                                      GlobalAttentionInboxPanelMessage.PickedRouteSession({
                                        interactionId: ixn.interactionId,
                                        sessionId: value
                                      })
                                  }
                                })
                              ),
                              h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                                Switch(h, {
                                  checked: saveAsRule,
                                  label: `Always route asks matching "${senderHint}" here`,
                                  testId: `attention-picker-save-rule-${ixn.interactionId}`,
                                  onCheckedChange: (checked) =>
                                    GlobalAttentionInboxPanelMessage.ToggledSaveAsRule({
                                      interactionId: ixn.interactionId,
                                      checked
                                    })
                                }),
                                Button(h, {
                                  color: "primary",
                                  variant: "solid",
                                  size: "xs",
                                  disabled: isBusy || !selectedProj,
                                  attrs: {
                                    "data-testid": `attention-picker-submit-${ixn.interactionId}`
                                  },
                                  onClick: GlobalAttentionInboxPanelMessage.SubmittedRouteToSession({
                                    interactionId: ixn.interactionId,
                                    ...(ixn.projectId ? { sourceProjectId: ixn.projectId } : {}),
                                    senderHint
                                  }),
                                  children: "Route Now"
                                })
                              )
                            )
                        : null
                    )
                })
              )
      )
  }
})
