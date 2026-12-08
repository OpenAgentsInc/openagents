/**
 * Monochrome `@effect/ui` Memory & Implicit Learnings Panel (Phase O3, #14565).
 *
 * Displays predicate-scoped Operator memory rules with Scope Badges
 * (audience, surface, task kind), `inferredWhy` rationale, source evidence
 * links, and 1-click Narrow / Broaden / Forget controls.
 */
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  formatPredicateScopeBadges,
  MemoryApplicabilityPredicate,
  MemoryFactStateSchema,
  MemoryScopeSchema,
  type MemoryGeneralizationScope
} from "@openagentsinc/shared/memory-ledger.ts"
import { Button } from "./Button.ts"
import { EmptyMessage } from "./EmptyMessage.ts"
import { Input } from "./Input.ts"
import { SegmentedControl } from "./SegmentedControl.ts"
import { TextLink } from "./TextLink.ts"
import type { BadgeColor } from "./types.ts"

export const MemoryLearningsFilterTab = Schema.Literals([
  "all",
  "scoped",
  "conflicts"
])
export type MemoryLearningsFilterTab = typeof MemoryLearningsFilterTab.Type

export const MemoryEvidenceLinkItem = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  href: Schema.optional(Schema.String)
})
export type MemoryEvidenceLinkItem = typeof MemoryEvidenceLinkItem.Type

export const MemoryLearningRuleItem = Schema.Struct({
  factId: Schema.String,
  scope: MemoryScopeSchema,
  ownerKey: Schema.String,
  key: Schema.String,
  text: Schema.String,
  state: MemoryFactStateSchema,
  predicate: Schema.optional(MemoryApplicabilityPredicate),
  evidenceLinks: Schema.optional(Schema.Array(MemoryEvidenceLinkItem)),
  supersededByMemoryId: Schema.optional(Schema.String),
  updatedMs: Schema.Number
})
export type MemoryLearningRuleItem = typeof MemoryLearningRuleItem.Type

export const MemoryLearningsPanelProps = Schema.Struct({
  rules: Schema.Array(MemoryLearningRuleItem),
  operatorName: Schema.optional(Schema.String),
  busyFactId: Schema.optional(Schema.NullOr(Schema.String)),
  nowMs: Schema.optional(Schema.Number)
})
export type MemoryLearningsPanelProps = typeof MemoryLearningsPanelProps.Type

export const MemoryLearningsPanelModel = Schema.Struct({
  filterTab: MemoryLearningsFilterTab,
  searchQuery: Schema.String
})
export type MemoryLearningsPanelModel = typeof MemoryLearningsPanelModel.Type

export const MemoryLearningsPanelMessage = UiSchema.TaggedEnum({
  PickedFilterTab: { tab: MemoryLearningsFilterTab },
  UpdatedSearchQuery: { value: Schema.String },
  ClickedNarrowScope: {
    factId: Schema.String,
    key: Schema.String,
    scope: MemoryScopeSchema,
    ownerKey: Schema.String
  },
  ClickedBroadenScope: {
    factId: Schema.String,
    key: Schema.String,
    scope: MemoryScopeSchema,
    ownerKey: Schema.String
  },
  ClickedForgetRule: {
    factId: Schema.String,
    key: Schema.String,
    scope: MemoryScopeSchema,
    ownerKey: Schema.String
  },
  ClickedEvidenceLink: {
    factId: Schema.String,
    evidenceId: Schema.String,
    href: Schema.optional(Schema.String)
  }
})
export type MemoryLearningsPanelMessage = typeof MemoryLearningsPanelMessage.Type

export const MemoryLearningsPanelEvents = UiSchema.TaggedEnum({
  RequestedNarrowScope: {
    factId: Schema.String,
    key: Schema.String,
    scope: MemoryScopeSchema,
    ownerKey: Schema.String
  },
  RequestedBroadenScope: {
    factId: Schema.String,
    key: Schema.String,
    scope: MemoryScopeSchema,
    ownerKey: Schema.String
  },
  RequestedForgetRule: {
    factId: Schema.String,
    key: Schema.String,
    scope: MemoryScopeSchema,
    ownerKey: Schema.String
  },
  RequestedOpenEvidence: {
    factId: Schema.String,
    evidenceId: Schema.String,
    href: Schema.optional(Schema.String)
  }
})
export type MemoryLearningsPanelEvents = typeof MemoryLearningsPanelEvents.Type

const renderScopeChip = <Msg>(
  h: Html.H<Msg>,
  color: BadgeColor,
  label: string
) =>
  h.span
    .class("oa-badge")
    .attrs({
      "data-color": color,
      "data-variant": "outline",
      "data-size": "sm"
    })
    .children(label)

const formatGeneralizationLabel = (scope: MemoryGeneralizationScope): string => {
  switch (scope) {
    case "narrow_instance":
      return "Instance"
    case "predicate_scoped":
      return "Scoped"
    case "role_wide":
      return "Role"
    case "team_wide":
      return "Team"
  }
}

const toFilterTab = (raw: string): MemoryLearningsFilterTab =>
  raw === "scoped" || raw === "conflicts" ? raw : "all"

export const formatLearningScopeSummary = (
  rule: MemoryLearningRuleItem
): string => {
  if (!rule.predicate) return "Unscoped"
  const badges = formatPredicateScopeBadges(rule.predicate)
  if (badges.length === 0) return formatGeneralizationLabel(rule.predicate.generalizationScope)
  return badges.join(" · ")
}

const resolveEvidenceItems = (
  rule: MemoryLearningRuleItem
): ReadonlyArray<MemoryEvidenceLinkItem> => {
  if (rule.evidenceLinks && rule.evidenceLinks.length > 0) {
    return rule.evidenceLinks
  }
  if (rule.predicate && rule.predicate.evidenceEventIds.length > 0) {
    return rule.predicate.evidenceEventIds.map((id) => ({ id, label: id }))
  }
  return []
}

export const MemoryLearningsPanel = Html.component({
  name: "MemoryLearningsPanel",
  props: MemoryLearningsPanelProps,
  model: MemoryLearningsPanelModel,
  message: MemoryLearningsPanelMessage,
  events: MemoryLearningsPanelEvents,
  restore: false
}).make({
  init: () => ({
    filterTab: "all" as const,
    searchQuery: ""
  }),
  update: {
    PickedFilterTab: ($, { tab }) => $.evolve({ filterTab: tab }),
    UpdatedSearchQuery: ($, { value }) => $.evolve({ searchQuery: value }),
    ClickedNarrowScope: ($, payload) =>
      $.emit(MemoryLearningsPanelEvents.RequestedNarrowScope(payload)),
    ClickedBroadenScope: ($, payload) =>
      $.emit(MemoryLearningsPanelEvents.RequestedBroadenScope(payload)),
    ClickedForgetRule: ($, payload) =>
      $.emit(MemoryLearningsPanelEvents.RequestedForgetRule(payload)),
    ClickedEvidenceLink: ($, payload) =>
      $.emit(MemoryLearningsPanelEvents.RequestedOpenEvidence(payload))
  },
  view: (h, model) => {
    const { rules, operatorName, busyFactId } = h.props
    const query = model.searchQuery.trim().toLowerCase()

    const scopedRules = rules.filter((r) => r.predicate !== undefined)
    const conflictRules = rules.filter((r) => r.state === "conflict")
    const tabRules =
      model.filterTab === "scoped"
        ? scopedRules
        : model.filterTab === "conflicts"
          ? conflictRules
          : rules

    const visibleRules =
      query.length === 0
        ? tabRules
        : tabRules.filter((r) => {
            const hay = [
              r.key,
              r.text,
              r.predicate?.inferredWhy ?? "",
              formatLearningScopeSummary(r)
            ]
              .join(" ")
              .toLowerCase()
            return hay.includes(query)
          })

    return h.section
      .class("oa-memory-learnings flex flex-col gap-3")
      .attrs({ "data-testid": "memory-learnings-panel" })
      .children(
        h.header.class("flex flex-wrap items-center justify-between gap-2").children(
          h.div.class("flex items-center gap-2").children(
            h.h2.class("text-sm font-medium text-primary").children("Memory & Learnings"),
            operatorName
              ? renderScopeChip(h, "secondary", operatorName)
              : null
          ),
          SegmentedControl(h, {
            ariaLabel: "Filter learnings",
            value: model.filterTab,
            size: "sm",
            options: [
              { value: "all", label: `All (${rules.length})` },
              { value: "scoped", label: `Scoped (${scopedRules.length})` },
              { value: "conflicts", label: `Conflicts (${conflictRules.length})` }
            ],
            onChange: (next) =>
              MemoryLearningsPanelMessage.PickedFilterTab({
                tab: toFilterTab(next)
              })
          })
        ),
        Input(h, {
          value: model.searchQuery,
          placeholder: "Filter learnings",
          size: "sm",
          onInput: (value) =>
            MemoryLearningsPanelMessage.UpdatedSearchQuery({ value }),
          attrs: { "data-testid": "memory-learnings-search" }
        }),
        visibleRules.length === 0
          ? EmptyMessage(h, {
              title: "No learned rules",
              description: "Rules distilled from edits and feedback appear here."
            })
          : h.div
              .class("flex flex-col gap-2")
              .attrs({ role: "list", "aria-label": "Learned rules" })
              .children(
                ...visibleRules.map((rule) => {
                  const pred = rule.predicate
                  const scopeBadges = pred ? formatPredicateScopeBadges(pred) : []
                  const scopeSummary = formatLearningScopeSummary(rule)
                  const evidence = resolveEvidenceItems(rule)
                  const isBusy = busyFactId === rule.factId
                  const canNarrow =
                    pred !== undefined && pred.generalizationScope !== "narrow_instance"
                  const canBroaden =
                    pred !== undefined && pred.generalizationScope !== "team_wide"

                  return h.article
                    .key(rule.factId)
                    .class("flex flex-col gap-2 rounded-lg border border-subtle bg-surface p-3")
                    .attrs({
                      role: "listitem",
                      "data-testid": `memory-learning-card-${rule.factId}`
                    })
                    .children(
                      h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                        h.div
                          .class("flex flex-wrap items-center gap-1.5")
                          .attrs({
                            "data-testid": `memory-scope-badges-${rule.factId}`,
                            "data-scope-summary": scopeSummary
                          })
                          .children(
                            ...(scopeBadges.length > 0
                              ? scopeBadges.map((label) =>
                                  renderScopeChip(h, "info", label)
                                )
                              : [renderScopeChip(h, "secondary", scopeSummary)]),
                            pred
                              ? renderScopeChip(
                                  h,
                                  "secondary",
                                  formatGeneralizationLabel(pred.generalizationScope)
                                )
                              : null,
                            pred
                              ? renderScopeChip(
                                  h,
                                  "secondary",
                                  `${Math.round(pred.confidence * 100)}%`
                                )
                              : null,
                            rule.state === "conflict"
                              ? renderScopeChip(h, "danger", "Conflict")
                              : null
                          ),
                        h.span
                          .class("text-xs text-secondary")
                          .attrs({ "data-testid": `memory-scope-summary-${rule.factId}` })
                          .children(scopeSummary)
                      ),
                      h.p
                        .class("text-sm text-primary")
                        .attrs({ "data-testid": `memory-learning-text-${rule.factId}` })
                        .children(rule.text),
                      pred && pred.inferredWhy.length > 0
                        ? h.p
                            .class("text-xs text-secondary")
                            .attrs({ "data-testid": `memory-inferred-why-${rule.factId}` })
                            .children(`Why: ${pred.inferredWhy}`)
                        : null,
                      h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                        h.div
                          .class("flex flex-wrap items-center gap-2")
                          .attrs({ "data-testid": `memory-evidence-links-${rule.factId}` })
                          .children(
                            ...evidence.map((ev) =>
                              ev.href
                                ? TextLink(h, {
                                    href: ev.href,
                                    color: "secondary",
                                    onClick: MemoryLearningsPanelMessage.ClickedEvidenceLink({
                                      factId: rule.factId,
                                      evidenceId: ev.id,
                                      href: ev.href
                                    }),
                                    children: ev.label
                                  })
                                : Button(h, {
                                    variant: "ghost",
                                    size: "xs",
                                    color: "secondary",
                                    onClick: MemoryLearningsPanelMessage.ClickedEvidenceLink({
                                      factId: rule.factId,
                                      evidenceId: ev.id
                                    }),
                                    children: ev.label
                                  })
                            )
                          ),
                        h.div.class("flex items-center gap-1.5").children(
                          Button(h, {
                            variant: "outline",
                            size: "xs",
                            color: "secondary",
                            disabled: isBusy || !canNarrow,
                            attrs: { "data-testid": `memory-narrow-${rule.factId}` },
                            onClick: MemoryLearningsPanelMessage.ClickedNarrowScope({
                              factId: rule.factId,
                              key: rule.key,
                              scope: rule.scope,
                              ownerKey: rule.ownerKey
                            }),
                            children: "Narrow"
                          }),
                          Button(h, {
                            variant: "outline",
                            size: "xs",
                            color: "secondary",
                            disabled: isBusy || !canBroaden,
                            attrs: { "data-testid": `memory-broaden-${rule.factId}` },
                            onClick: MemoryLearningsPanelMessage.ClickedBroadenScope({
                              factId: rule.factId,
                              key: rule.key,
                              scope: rule.scope,
                              ownerKey: rule.ownerKey
                            }),
                            children: "Broaden"
                          }),
                          Button(h, {
                            variant: "outline",
                            size: "xs",
                            color: "danger",
                            disabled: isBusy,
                            loading: isBusy,
                            attrs: { "data-testid": `memory-forget-${rule.factId}` },
                            onClick: MemoryLearningsPanelMessage.ClickedForgetRule({
                              factId: rule.factId,
                              key: rule.key,
                              scope: rule.scope,
                              ownerKey: rule.ownerKey
                            }),
                            children: "Forget"
                          })
                        )
                      )
                    )
                })
              )
      )
  }
})
