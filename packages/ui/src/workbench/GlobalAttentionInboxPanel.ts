// Firm reason: 6 (Approved @openagentsinc/ui monochrome Effect v4 workbench component for cross-project Global Attention Inbox, session picker, and routing rules, #14384).
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  AttentionRoutingRule,
  InteractionRecord
} from "@openagentsinc/shared/interactions.ts"
import { Icon } from "../icons/index.ts"
import { PanelHeader } from "../PanelHeader.ts"
import { RingGlyph } from "../RingGlyph.ts"
import {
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
      { value: "", label: "Coordinator" },
      ...sessions.map((s) => ({ value: s.id, label: s.title || s.id.slice(0, 12) }))
    ]

    const tabs: ReadonlyArray<{ readonly id: AttentionInboxTab; readonly label: string }> = [
      { id: "all", label: "All" },
      { id: "outgoing", label: "Outgoing" },
      { id: "incoming", label: "Incoming" },
      { id: "rules", label: "Rules" }
    ]
    const openLabel =
      replyReadyCount > 0
        ? `${replyReadyCount} reply ready, ${activeItems.length} open`
        : `${activeItems.length} open`

    return h.div
      .attrs({ "data-testid": "global-attention-inbox-panel" })
      .class("mx-auto flex w-full max-w-2xl flex-col gap-3 px-4 py-6")
      .children(
        // Header: glyph, one word. The count is a quiet number beside it.
        h.div.class("flex items-center gap-3").children(
          h.div.class("min-w-0 flex-1").children(
            PanelHeader(h, { icon: "bell", title: "Attention", level: 2 })
          ),
          activeItems.length > 0
            ? h.span
                .class("inline-flex shrink-0 items-center gap-1.5 text-xs text-tertiary tabular-nums")
                .attrs({
                  "data-testid": "global-attention-count-badge",
                  "aria-label": openLabel,
                  title: openLabel
                })
                .children(
                  replyReadyCount > 0
                    ? RingGlyph(h, { state: "semantic", tone: "warn", decorative: true })
                    : null,
                  h.span.attr("aria-hidden", "true").children(String(activeItems.length))
                )
            : null,
          h.div.class("w-40 shrink-0").children(
            Input(h, {
              value: model.searchQuery,
              placeholder: "Filter",
              size: "xs",
              variant: "outline",
              ariaLabel: "Filter attention inbox",
              testId: "attention-search-input",
              onInput: (value) => GlobalAttentionInboxPanelMessage.UpdatedSearch({ value })
            })
          )
        ),

        // Tabs: words in a row, no counts.
        h.div
          .class("flex flex-wrap items-center gap-1")
          .attrs({ role: "group", "aria-label": "Show" })
          .children(
            ...tabs.map((t) =>
              Button(h, {
                key: `attn-tab-${t.id}`,
                color: "secondary",
                variant: "ghost",
                size: "xs",
                className: model.activeTab === t.id ? "text-primary" : "text-tertiary",
                attrs: {
                  "data-testid": `attention-tab-${t.id}`,
                  "aria-pressed": model.activeTab === t.id ? "true" : "false"
                },
                onClick: GlobalAttentionInboxPanelMessage.PickedTab({ tab: t.id }),
                children: t.label
              })
            )
          ),

        // Rules Tab vs Interaction List
        model.activeTab === "rules"
          ? h.div
              .attrs({ "data-testid": "attention-rules-view" })
              .class("flex flex-col gap-3")
              .children(
                rules.length === 0 && !model.newRuleOpen
                  ? EmptyMessage(h, { title: "No rules" })
                  : h.div.class("flex flex-col").children(
                      ...rules.map((r) =>
                        h.div
                          .key(r.ruleId)
                          .attrs({ "data-testid": `attention-rule-card-${r.ruleId}` })
                          .class(
                            "flex items-center justify-between gap-2 border-b border-subtle py-2.5"
                          )
                          .children(
                            h.div.class("flex min-w-0 items-center gap-2 text-[13px]").children(
                              h.span.class("truncate text-primary").children(
                                r.subjectContains
                                  ? `${r.senderPattern}, ${r.subjectContains}`
                                  : r.senderPattern
                              ),
                              Icon(h, { name: "arrow-right", size: 14, label: "routes to" }),
                              h.span
                                .class("truncate text-tertiary")
                                .children(projectNameById.get(r.targetProjectId) ?? r.targetProjectId)
                            ),
                            h.div.class("flex shrink-0 items-center gap-2").children(
                              h.span
                                .class("text-xs text-tertiary tabular-nums")
                                .attrs({ "aria-label": `Routed ${r.hitCount}`, title: `Routed ${r.hitCount}` })
                                .children(String(r.hitCount)),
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
                    ),
                h.div.class("flex").children(
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    attrs: {
                      "data-testid": "attention-new-rule-toggle-btn",
                      "aria-expanded": model.newRuleOpen ? "true" : "false"
                    },
                    onClick: GlobalAttentionInboxPanelMessage.ToggledNewRuleForm(),
                    children: model.newRuleOpen
                      ? "Cancel"
                      : [Icon(h, { name: "plus", size: 14 }), h.span("New rule")]
                  })
                ),
                model.newRuleOpen
                  ? h.div
                      .attrs({ "data-testid": "attention-new-rule-form" })
                      .class("flex flex-col gap-2.5")
                      .children(
                        h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-2").children(
                          Input(h, {
                            value: model.newRuleSenderPattern,
                            placeholder: "lead@example.com",
                            size: "xs",
                            variant: "outline",
                            ariaLabel: "Sender or recipient to match. Use * for anyone.",
                            testId: "attention-rule-sender-input",
                            onInput: (value) =>
                              GlobalAttentionInboxPanelMessage.UpdatedNewRuleSender({ value })
                          }),
                          Input(h, {
                            value: model.newRuleSubjectContains,
                            placeholder: "Topic",
                            size: "xs",
                            variant: "outline",
                            ariaLabel: "Optional topic keyword",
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
                              placeholder: "Project",
                              ariaLabel: "Target project",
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
                              placeholder: "Thread",
                              ariaLabel: "Target thread",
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
                            children: "Save rule"
                          })
                        )
                      )
                  : null
              )
          : filteredList.length === 0
            ? EmptyMessage(h, { title: "All clear" })
            : h.div.class("flex flex-col").children(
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
                  const kindLabel = `${ixn.kind.charAt(0).toUpperCase()}${ixn.kind.slice(1)}`

                  return h.div
                    .key(ixn.interactionId)
                    .attrs({
                      "data-testid": `attention-card-${ixn.interactionId}`,
                      "data-kind": ixn.kind,
                      "data-reply-ready": ixn.hasPendingExternalReply ? "true" : undefined
                    })
                    .class("flex flex-col gap-2.5 border-b border-subtle py-3.5")
                    .children(
                      // One line: an amber ring, the ask, where it came from.
                      h.div.class("flex items-center justify-between gap-2").children(
                        h.div.class("flex min-w-0 items-center gap-2.5").children(
                          RingGlyph(h, {
                            state: "semantic",
                            tone: "warn",
                            label: ixn.hasPendingExternalReply
                              ? `${kindLabel}, reply ready`
                              : `${kindLabel}, waiting`,
                            className: "shrink-0"
                          }),
                          h.span.class("min-w-0 truncate text-sm text-primary").children(ixn.title),
                          h.span
                            .class("min-w-0 shrink-[99] truncate text-[13px] text-tertiary")
                            .children(ixn.recipientRef ?? projLabel)
                        ),
                        h.div.class("flex shrink-0 items-center gap-1").children(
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
                                children: "Open"
                              })
                            : null,
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "2xs",
                            attrs: {
                              "data-testid": `attention-route-toggle-${ixn.interactionId}`,
                              "aria-expanded": pickerOpen ? "true" : "false"
                            },
                            onClick: GlobalAttentionInboxPanelMessage.ToggledRoutePicker({
                              interactionId: ixn.interactionId,
                              defaultProjectId: ixn.projectId ?? ""
                            }),
                            children: pickerOpen ? "Close" : "Route"
                          })
                        )
                      ),

                      h.div.class("text-[13px] text-secondary whitespace-pre-wrap").children(ixn.prompt),

                      // A reply that arrived, and one button to use it.
                      ixn.hasPendingExternalReply && ixn.pendingExternalReply
                        ? h.div
                            .attrs({
                              "data-testid": `attention-pending-reply-${ixn.interactionId}`
                            })
                            .class("flex flex-wrap items-center justify-between gap-2")
                            .children(
                              h.div.class("flex min-w-0 flex-col gap-0.5 text-[13px]").children(
                                h.span
                                  .class("text-primary")
                                  .children(ixn.pendingExternalReply.respondentLabel),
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
                                children: "Use reply"
                              })
                            )
                        : null,

                      // The choices
                      ixn.choices.length > 0
                        ? h.div.class("flex flex-wrap gap-1.5").children(
                            ...ixn.choices.map((c) =>
                              Button(h, {
                                key: `${ixn.interactionId}-${c.id}`,
                                color: "secondary",
                                variant: c.recommended ? "soft" : "outline",
                                size: "2xs",
                                disabled: isBusy,
                                attrs: {
                                  "data-testid": `attention-choice-${ixn.interactionId}-${c.id}`,
                                  "aria-label": c.recommended ? `${c.label}, recommended` : undefined
                                },
                                onClick: GlobalAttentionInboxPanelMessage.ClickedChoice({
                                  interactionId: ixn.interactionId,
                                  ...(ixn.projectId ? { projectId: ixn.projectId } : {}),
                                  choiceId: c.id
                                }),
                                children: c.label
                              })
                            )
                          )
                        : null,

                      // Inline Freeform Reply
                      ixn.allowFreeform
                        ? h.div.class("flex items-start gap-1.5 pt-1").children(
                            Textarea(h, {
                              value: model.noteDraftById[ixn.interactionId] ?? "",
                              placeholder: "Reply",
                              rows: 1,
                              size: "sm",
                              variant: "outline",
                              attrs: {
                                "aria-label": "Write an answer to send into the thread",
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
                              children: "Send"
                            })
                          )
                        : null,

                      // Route to another thread, and optionally always.
                      pickerOpen
                        ? h.div
                            .attrs({
                              "data-testid": `attention-route-picker-${ixn.interactionId}`
                            })
                            .class("flex flex-col gap-2.5 pt-1")
                            .children(
                              h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-2").children(
                                Select(h, {
                                  key: `route-proj-${ixn.interactionId}`,
                                  props: {
                                    value: selectedProj || null,
                                    items: projectSelectItems,
                                    placeholder: "Project",
                                    ariaLabel: "Target project",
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
                                    placeholder: "Thread",
                                    ariaLabel: "Target thread",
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
                                  label: "Always route here",
                                  ariaLabel: `Always route asks matching ${senderHint} here`,
                                  testId: `attention-picker-save-rule-${ixn.interactionId}`,
                                  onCheckedChange: (checked) =>
                                    GlobalAttentionInboxPanelMessage.ToggledSaveAsRule({
                                      interactionId: ixn.interactionId,
                                      checked
                                    })
                                }),
                                Button(h, {
                                  color: "secondary",
                                  variant: "outline",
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
                                  children: "Route"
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
