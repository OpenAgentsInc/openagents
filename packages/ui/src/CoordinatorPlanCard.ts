import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  ProposedPlanTask,
  ProposedProjectPlan
} from "@openagentsinc/shared/coordinator-planning.ts"
import {
  DEFAULT_PROVIDER_MODELS,
  defaultHarnessForProvider,
  formatShortModelName,
  MANAGED_PROVIDER_ACCOUNT_ID,
  ProviderAccountPublic,
  providerDisplayName
} from "@openagentsinc/shared/provider-accounts.ts"
import { Badge } from "./Badge.ts"
import { Button } from "./Button.ts"
import { Checkbox } from "./Checkbox.ts"
import { Select } from "./Select.ts"
import { buildComposerModelOptions, type OAModelOption } from "./ai/composer/types.ts"

export const PlanDesktopHostOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  platform: Schema.optional(Schema.String),
  online: Schema.Boolean
})
export type PlanDesktopHostOption = typeof PlanDesktopHostOption.Type

export const CoordinatorPlanCardProps = Schema.Struct({
  plan: ProposedProjectPlan,
  launching: Schema.optional(Schema.Boolean),
  providerAccounts: Schema.optional(Schema.Array(ProviderAccountPublic)),
  desktopHosts: Schema.optional(Schema.Array(PlanDesktopHostOption)),
  defaultProviderAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  defaultModel: Schema.optional(Schema.NullOr(Schema.String))
})
export type CoordinatorPlanCardProps = typeof CoordinatorPlanCardProps.Type

export const CoordinatorPlanCardModel = Schema.Struct({
  selectedIds: Schema.Record(Schema.String, Schema.Boolean),
  taskModelOverrides: Schema.Record(Schema.String, Schema.String),
  taskTargetOverrides: Schema.Record(Schema.String, Schema.String),
  compareOpen: Schema.Boolean,
  compareModelValues: Schema.Array(Schema.String)
})
export type CoordinatorPlanCardModel = typeof CoordinatorPlanCardModel.Type

export const CoordinatorPlanCardMessage = UiSchema.TaggedEnum({
  ToggledTaskCheckbox: { taskId: Schema.String, checked: Schema.Boolean },
  ChangedTaskModel: { taskId: Schema.String, value: Schema.String },
  ChangedTaskTarget: { taskId: Schema.String, value: Schema.String },
  ToggledCompareMode: {},
  ToggledCompareModel: { value: Schema.String },
  ClickedLaunchCompare: {},
  ClickedApprovePlan: {},
  ClickedClarifyingOption: { promptReply: Schema.String },
  ClickedDismissPlan: {}
})
export type CoordinatorPlanCardMessage = typeof CoordinatorPlanCardMessage.Type

export const CoordinatorPlanCardEvents = UiSchema.TaggedEnum({
  ApprovedPlan: { tasks: Schema.Array(ProposedPlanTask) },
  PickedClarifyingOption: { promptReply: Schema.String },
  DismissedPlan: {}
})
export type CoordinatorPlanCardEvents = typeof CoordinatorPlanCardEvents.Type

const buildInitialSelectedIds = (
  plan: ProposedProjectPlan
): Record<string, boolean> => {
  const selectedIds: Record<string, boolean> = {}
  for (const task of plan.tasks) {
    selectedIds[task.id] = !task.deferred && task.selected !== false
  }
  return selectedIds
}

const isTaskChecked = (
  selectedIds: Record<string, boolean>,
  task: ProposedPlanTask
): boolean =>
  Object.prototype.hasOwnProperty.call(selectedIds, task.id)
    ? Boolean(selectedIds[task.id])
    : !task.deferred && task.selected !== false

const encodeModelChoice = (providerAccountId: string, modelId: string): string =>
  `${providerAccountId}::${modelId}`

const decodeModelChoice = (
  raw: string
): { readonly providerAccountId: string; readonly modelId: string } | null => {
  const sep = raw.indexOf("::")
  if (sep <= 0) return null
  return {
    providerAccountId: raw.slice(0, sep),
    modelId: raw.slice(sep + 2)
  }
}

const encodeTargetChoice = (
  target: "cloud" | "desktop",
  desktopHostId?: string | null | undefined
): string => (target === "desktop" && desktopHostId ? `desktop::${desktopHostId}` : target)

const decodeTargetChoice = (
  raw: string
): { readonly executionTarget: "cloud" | "desktop"; readonly desktopHostId: string | null } => {
  if (raw === "cloud") return { executionTarget: "cloud", desktopHostId: null }
  if (raw.startsWith("desktop::")) {
    const id = raw.slice("desktop::".length).trim()
    return { executionTarget: "desktop", desktopHostId: id.length > 0 ? id : null }
  }
  return { executionTarget: "desktop", desktopHostId: null }
}

const resolveTaskEffectiveConfig = (
  task: ProposedPlanTask,
  model: CoordinatorPlanCardModel,
  props: CoordinatorPlanCardProps,
  catalog: ReadonlyArray<OAModelOption>
): ProposedPlanTask => {
  const accounts = props.providerAccounts ?? []
  const hosts = props.desktopHosts ?? []

  const overrideModelRaw = model.taskModelOverrides[task.id]
  const parsedModel = overrideModelRaw ? decodeModelChoice(overrideModelRaw) : null

  const providerAccountId =
    parsedModel?.providerAccountId ??
    task.providerAccountId ??
    props.defaultProviderAccountId ??
    MANAGED_PROVIDER_ACCOUNT_ID

  const matchedAccount = accounts.find((a) => a.providerAccountId === providerAccountId)
  const matchedOption = catalog.find(
    (o) =>
      o.providerAccountId === providerAccountId &&
      o.id === (parsedModel?.modelId ?? task.model ?? props.defaultModel ?? o.id)
  )

  const resolvedModel =
    parsedModel?.modelId ??
    task.model ??
    matchedOption?.id ??
    matchedAccount?.availableModels[0]?.id ??
    props.defaultModel ??
    DEFAULT_PROVIDER_MODELS.openagents[0]!.id

  const resolvedHarness =
    parsedModel !== null
      ? matchedAccount !== undefined
        ? defaultHarnessForProvider(matchedAccount.provider)
        : matchedOption?.harness ?? "oa-worker"
      : task.harness ??
        (matchedAccount !== undefined
          ? defaultHarnessForProvider(matchedAccount.provider)
          : matchedOption?.harness)

  const overrideTargetRaw = model.taskTargetOverrides[task.id]
  const parsedTarget = overrideTargetRaw ? decodeTargetChoice(overrideTargetRaw) : null

  let executionTarget: "cloud" | "desktop" = parsedTarget?.executionTarget ?? task.executionTarget
  let desktopHostId: string | null =
    parsedTarget !== null
      ? parsedTarget.desktopHostId
      : (task.desktopHostId ?? null)

  let executionWarning: string | null = task.executionWarning ?? null

  if (matchedAccount?.executionScope === "local_only") {
    executionTarget = "desktop"
    const onlineHost =
      (desktopHostId ? hosts.find((h) => h.id === desktopHostId && h.online) : undefined) ??
      (matchedAccount.desktopHostId
        ? hosts.find((h) => h.id === matchedAccount.desktopHostId && h.online)
        : undefined) ??
      hosts.find((h) => h.online)
    if (onlineHost) {
      desktopHostId = onlineHost.id
      executionWarning = null
    } else if (hosts.length > 0) {
      desktopHostId = matchedAccount.desktopHostId ?? null
      executionWarning = `"${matchedAccount.label}" is local-only and requires an online workstation.`
    }
  } else if (parsedModel !== null || parsedTarget !== null) {
    // Clear stale local-only warning if user switched to a cloud-capable account or cloud target
    if (executionTarget === "cloud") {
      desktopHostId = null
      executionWarning = null
    } else if (desktopHostId && hosts.some((h) => h.id === desktopHostId && h.online)) {
      executionWarning = null
    }
  }

  const {
    desktopHostId: _prevDesktopHostId,
    executionWarning: _prevExecutionWarning,
    ...baseTask
  } = task

  return {
    ...baseTask,
    executionTarget,
    ...(executionTarget === "desktop" && desktopHostId !== null ? { desktopHostId } : {}),
    ...(providerAccountId ? { providerAccountId } : {}),
    ...(resolvedModel ? { model: resolvedModel } : {}),
    ...(resolvedHarness !== undefined ? { harness: resolvedHarness } : {}),
    ...(executionWarning ? { executionWarning } : {})
  }
}

const slugifyCompareSegment = (raw: string, fallback: string): string => {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 22)
  return cleaned.length > 0 ? cleaned : fallback
}

const buildCompareFanoutTasks = (
  tasks: ReadonlyArray<ProposedPlanTask>,
  compareModelValues: ReadonlyArray<string>,
  model: CoordinatorPlanCardModel,
  props: CoordinatorPlanCardProps,
  catalog: ReadonlyArray<OAModelOption>
): ReadonlyArray<ProposedPlanTask> => {
  const out: Array<ProposedPlanTask> = []
  const usedBranches = new Set<string>()
  for (const task of tasks) {
    for (let idx = 0; idx < compareModelValues.length; idx += 1) {
      const encoded = compareModelValues[idx]!
      const parsed = decodeModelChoice(encoded)
      if (!parsed) continue
      const tempModel: CoordinatorPlanCardModel = {
        ...model,
        taskModelOverrides: {
          ...model.taskModelOverrides,
          [task.id]: encoded
        }
      }
      const effective = resolveTaskEffectiveConfig(task, tempModel, props, catalog)
      const shortName = formatShortModelName(parsed.modelId)
      const modelSlug = slugifyCompareSegment(shortName, `m${idx + 1}`)
      let branch = `${effective.branchName}-${modelSlug}`
      if (usedBranches.has(branch)) {
        branch = `${effective.branchName}-${modelSlug}-${idx + 1}`
      }
      usedBranches.add(branch)
      out.push({
        ...effective,
        id: `${task.id}__cmp_${idx + 1}`,
        title: `${effective.title} (${shortName})`,
        branchName: branch
      })
    }
  }
  return out
}

export const CoordinatorPlanCard = Html.component({
  name: "CoordinatorPlanCard",
  props: CoordinatorPlanCardProps,
  model: CoordinatorPlanCardModel,
  message: CoordinatorPlanCardMessage,
  events: CoordinatorPlanCardEvents,
  restore: false
}).make({
  init: ($) => ({
    selectedIds: buildInitialSelectedIds($.props.plan),
    taskModelOverrides: {},
    taskTargetOverrides: {},
    compareOpen: false,
    compareModelValues: []
  }),
  update: {
    ToggledTaskCheckbox: ($, { taskId, checked }) => {
      if ($.props.launching) return $.model
      return $.evolve({
        selectedIds: (prev) => ({ ...prev, [taskId]: checked })
      })
    },
    ChangedTaskModel: ($, { taskId, value }) => {
      if ($.props.launching) return $.model
      const parsed = decodeModelChoice(value)
      const acct = parsed
        ? ($.props.providerAccounts ?? []).find(
            (a) => a.providerAccountId === parsed.providerAccountId
          )
        : undefined
      const hosts = $.props.desktopHosts ?? []
      let nextTargetOverrides = $.model.taskTargetOverrides
      if (acct?.executionScope === "local_only") {
        const onlineHost =
          (acct.desktopHostId
            ? hosts.find((h) => h.id === acct.desktopHostId && h.online)
            : undefined) ?? hosts.find((h) => h.online)
        nextTargetOverrides = {
          ...nextTargetOverrides,
          [taskId]: encodeTargetChoice("desktop", onlineHost?.id ?? acct.desktopHostId)
        }
      }
      return $.evolve({
        taskModelOverrides: (prev) => ({ ...prev, [taskId]: value }),
        taskTargetOverrides: nextTargetOverrides
      })
    },
    ChangedTaskTarget: ($, { taskId, value }) => {
      if ($.props.launching) return $.model
      return $.evolve({
        taskTargetOverrides: (prev) => ({ ...prev, [taskId]: value })
      })
    },
    ToggledCompareMode: ($) => {
      if ($.props.launching) return $.model
      const opening = !$.model.compareOpen
      if (opening && $.model.compareModelValues.length === 0) {
        const catalog = buildComposerModelOptions($.props.providerAccounts).filter(
          (o) => o.status !== "disconnected" && o.status !== "needs_reauth" && o.status !== "error"
        )
        // Pre-seed up to 2 distinct providers/models so Compare models is 1 click to launch
        const picked: Array<string> = []
        const seenProviders = new Set<string>()
        for (const opt of catalog) {
          const provKey = opt.providerKind ?? opt.provider
          if (!seenProviders.has(provKey)) {
            seenProviders.add(provKey)
            picked.push(encodeModelChoice(opt.providerAccountId ?? MANAGED_PROVIDER_ACCOUNT_ID, opt.id))
            if (picked.length >= 2) break
          }
        }
        if (picked.length < 2) {
          for (const opt of catalog) {
            const val = encodeModelChoice(opt.providerAccountId ?? MANAGED_PROVIDER_ACCOUNT_ID, opt.id)
            if (!picked.includes(val)) {
              picked.push(val)
              if (picked.length >= 2) break
            }
          }
        }
        return $.evolve({ compareOpen: true, compareModelValues: picked })
      }
      return $.evolve({ compareOpen: opening })
    },
    ToggledCompareModel: ($, { value }) => {
      if ($.props.launching) return $.model
      const exists = $.model.compareModelValues.includes(value)
      const next = exists
        ? $.model.compareModelValues.filter((v) => v !== value)
        : $.model.compareModelValues.length < 6
          ? [...$.model.compareModelValues, value]
          : $.model.compareModelValues
      return $.evolve({ compareModelValues: next })
    },
    ClickedLaunchCompare: ($) => {
      if ($.props.launching) return $.model
      if ($.model.compareModelValues.length < 2) return $.model
      const catalog = buildComposerModelOptions($.props.providerAccounts)
      const checkedTasks = $.props.plan.tasks.filter((task) =>
        isTaskChecked($.model.selectedIds, task)
      )
      if (checkedTasks.length === 0) return $.model
      const fannedOut = buildCompareFanoutTasks(
        checkedTasks,
        $.model.compareModelValues,
        $.model,
        $.props,
        catalog
      )
      if (fannedOut.length === 0) return $.model
      return $.evolve({ compareOpen: false }).emit(
        CoordinatorPlanCardEvents.ApprovedPlan({ tasks: [...fannedOut] })
      )
    },
    ClickedApprovePlan: ($) => {
      if ($.props.launching) return $.model
      const catalog = buildComposerModelOptions($.props.providerAccounts)
      const checkedTasks = $.props.plan.tasks
        .filter((task) => isTaskChecked($.model.selectedIds, task))
        .map((task) => resolveTaskEffectiveConfig(task, $.model, $.props, catalog))
      if (checkedTasks.length === 0) return $.model
      return $.emit(CoordinatorPlanCardEvents.ApprovedPlan({ tasks: checkedTasks }))
    },
    ClickedClarifyingOption: ($, { promptReply }) => {
      if ($.props.launching) return $.model
      return $.emit(
        CoordinatorPlanCardEvents.PickedClarifyingOption({ promptReply })
      )
    },
    ClickedDismissPlan: ($) => {
      if ($.props.launching) return $.model
      return $.emit(CoordinatorPlanCardEvents.DismissedPlan())
    }
  },
  view: (h, model) => {
    const props = h.props
    const plan = props.plan
    const launching = Boolean(props.launching)
    const accounts = props.providerAccounts ?? []
    const hosts = props.desktopHosts ?? []
    const catalog = buildComposerModelOptions(props.providerAccounts)

    const modelSelectItems = catalog
      .filter((o) => o.status !== "disconnected" && o.status !== "needs_reauth" && o.status !== "error")
      .map((o) => {
        const acctId = o.providerAccountId ?? MANAGED_PROVIDER_ACCOUNT_ID
        const prefix =
          o.providerKind === "openagents"
            ? "Managed"
            : o.provider.length > 22
              ? providerDisplayName(o.providerKind ?? "openagents")
              : o.provider
        const scopeHint = o.executionScope === "local_only" ? " · Local" : ""
        return {
          value: encodeModelChoice(acctId, o.id),
          label: `${prefix} · ${o.label}${scopeHint}`
        }
      })

    const selectedTasks = plan.tasks.filter((task) =>
      isTaskChecked(model.selectedIds, task)
    )
    const selectedCount = selectedTasks.length
    const activeCount = plan.tasks.filter((task) => !task.deferred).length
    const threadCountForHeader = plan.tasks.length > 0 ? activeCount : plan.coalescedTaskCount
    const showCoalescedSummary =
      plan.rawIntentCount > plan.coalescedTaskCount && plan.coalescedTaskCount > 0

    const approveLabel = launching
      ? "Launching…"
      : selectedCount === 1
        ? "Approve & launch 1 thread"
        : `Approve & launch ${selectedCount} threads`

    return h.section
      .class("flex flex-col gap-3 rounded-xl border border-default bg-surface p-3.5")
      .attrs({
        "data-testid": "coordinator-plan-card",
        "aria-label": "Proposed plan"
      })
      .children(
        h.div.class("flex flex-col gap-1").children(
          h.div.class("flex flex-wrap items-baseline justify-between gap-2").children(
            h.h3
              .class("text-xs font-medium text-primary")
              .attrs({ "data-testid": "coordinator-plan-header" })
              .children(
                `Proposed plan · ${threadCountForHeader} ${threadCountForHeader === 1 ? "thread" : "threads"}`
              ),
            showCoalescedSummary
              ? h.span
                  .class("text-[11px] text-tertiary")
                  .attrs({ "data-testid": "coordinator-plan-coalesce-summary" })
                  .children(
                    `Coalesced ${plan.rawIntentCount} items into ${plan.coalescedTaskCount} ${plan.coalescedTaskCount === 1 ? "thread" : "threads"}`
                  )
              : null
          ),
          plan.summary.trim().length > 0
            ? h.p.class("text-xs text-secondary").children(plan.summary)
            : null
        ),

        plan.tasks.length > 0
          ? h.div
              .class("flex flex-col gap-1.5")
              .attrs({ "data-testid": "coordinator-plan-task-list" })
              .children(
                ...plan.tasks.map((task) => {
                  const checked = isTaskChecked(model.selectedIds, task)
                  const isDeferred = Boolean(task.deferred)
                  const coalescedCount = task.coalescedFromCount ?? 1
                  const effective = resolveTaskEffectiveConfig(task, model, props, catalog)
                  const effectiveAccountId =
                    effective.providerAccountId ?? MANAGED_PROVIDER_ACCOUNT_ID
                  const effectiveModelId =
                    effective.model ?? DEFAULT_PROVIDER_MODELS.openagents[0]!.id
                  const effectiveAccount = accounts.find(
                    (a) => a.providerAccountId === effectiveAccountId
                  )
                  const isLocalOnly = effectiveAccount?.executionScope === "local_only"

                  const currentModelValue = encodeModelChoice(
                    effectiveAccountId,
                    effectiveModelId
                  )
                  const taskModelItems = modelSelectItems.some((i) => i.value === currentModelValue)
                    ? modelSelectItems
                    : [
                        {
                          value: currentModelValue,
                          label: formatShortModelName(effectiveModelId)
                        },
                        ...modelSelectItems
                      ]

                  const targetItems = [
                    {
                      value: "cloud",
                      label: "Cloud",
                      ...(isLocalOnly ? { disabled: true } : {})
                    },
                    ...(hosts.length > 0
                      ? hosts.map((host) => ({
                          value: encodeTargetChoice("desktop", host.id),
                          label: host.online
                            ? `${host.label} (Local)`
                            : `${host.label} (offline)`
                        }))
                      : [{ value: "desktop", label: "Desktop" }])
                  ]
                  const currentTargetValue = encodeTargetChoice(
                    effective.executionTarget,
                    effective.desktopHostId
                  )
                  const resolvedTargetItems = targetItems.some((i) => i.value === currentTargetValue)
                    ? targetItems
                    : [
                        ...targetItems,
                        {
                          value: currentTargetValue,
                          label:
                            effective.executionTarget === "desktop" ? "Desktop" : "Cloud"
                        }
                      ]

                  return h.div
                    .key(task.id)
                    .attrs({
                      "data-testid": `coordinator-plan-task-${task.id}`,
                      "data-deferred": isDeferred ? "true" : undefined
                    })
                    .class(
                      isDeferred && !checked
                        ? "flex items-start gap-2.5 rounded-lg border border-subtle bg-surface-secondary px-2.5 py-2 opacity-75"
                        : "flex items-start gap-2.5 rounded-lg border border-subtle bg-surface-secondary px-2.5 py-2"
                    )
                    .children(
                      h.div.class("pt-0.5").children(
                        Checkbox(h, {
                          key: `cb-${task.id}`,
                          checked,
                          disabled: launching,
                          ariaLabel: task.title,
                          testId: `coordinator-plan-checkbox-${task.id}`,
                          onCheckedChange: (nextChecked) =>
                            CoordinatorPlanCardMessage.ToggledTaskCheckbox({
                              taskId: task.id,
                              checked: nextChecked
                            })
                        })
                      ),
                      h.div.class("flex min-w-0 flex-1 flex-col gap-1.5").children(
                        h.div.class("flex flex-wrap items-center gap-1.5").children(
                          h.span
                            .class(
                              isDeferred && !checked
                                ? "text-xs font-medium text-secondary"
                                : "text-xs font-medium text-primary"
                            )
                            .children(task.title),
                          coalescedCount > 1
                            ? h.span
                                .class("text-[11px] text-tertiary")
                                .children(`(coalesced ×${coalescedCount})`)
                            : null,
                          isDeferred
                            ? h.span
                                .class("text-[11px] text-tertiary")
                                .children("Deferred")
                            : null
                        ),
                        h.div.class("flex flex-wrap items-center gap-1.5").children(
                          Badge(h, {
                            color: "secondary",
                            variant: "outline",
                            size: "sm",
                            className: "font-mono",
                            children: task.branchName
                          }),
                          effective.runtimeLabel
                            ? Badge(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "sm",
                                attrs: {
                                  "data-testid": `coordinator-plan-runtime-${task.id}`,
                                  ...(effective.runtimeId
                                    ? { "data-runtime-id": effective.runtimeId }
                                    : {})
                                },
                                children: effective.runtimeLabel
                              })
                            : null,
                          Select(h, {
                            key: `plan-model-${task.id}`,
                            props: {
                              value: currentModelValue,
                              items: taskModelItems,
                              size: "2xs",
                              variant: "outline",
                              disabled: launching,
                              ariaLabel: `Model and account for ${task.title}`,
                              testId: `coordinator-plan-model-${task.id}`
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                CoordinatorPlanCardMessage.ChangedTaskModel({
                                  taskId: task.id,
                                  value
                                })
                            }
                          }),
                          Select(h, {
                            key: `plan-target-${task.id}`,
                            props: {
                              value: currentTargetValue,
                              items: resolvedTargetItems,
                              size: "2xs",
                              variant: "outline",
                              disabled: launching,
                              ariaLabel: `Execution target for ${task.title}`,
                              testId: `coordinator-plan-target-${task.id}`
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                CoordinatorPlanCardMessage.ChangedTaskTarget({
                                  taskId: task.id,
                                  value
                                })
                            }
                          })
                        ),
                        effective.executionWarning
                          ? h.p
                              .class("text-[11px] text-secondary")
                              .attrs({ "data-testid": `coordinator-plan-warning-${task.id}` })
                              .children(effective.executionWarning)
                          : null
                      )
                    )
                })
              )
          : null,

        plan.clarifyingQuestions.length > 0
          ? h.div
              .class("flex flex-col gap-2.5 border-t border-subtle pt-2.5")
              .attrs({ "data-testid": "coordinator-plan-clarifying-questions" })
              .children(
                ...plan.clarifyingQuestions.map((q) =>
                  h.div
                    .key(q.id)
                    .class("flex flex-col gap-1.5")
                    .attrs({ "data-testid": `coordinator-plan-question-${q.id}` })
                    .children(
                      h.p.class("text-xs font-medium text-primary").children(q.question),
                      h.div.class("flex flex-wrap gap-1.5").children(
                        ...q.options.map((opt) =>
                          Button(h, {
                            key: opt.id,
                            color: "secondary",
                            variant: "outline",
                            size: "xs",
                            disabled: launching,
                            attrs: {
                              "data-testid": `coordinator-plan-option-${q.id}-${opt.id}`,
                              title: opt.description
                            },
                            onClick: CoordinatorPlanCardMessage.ClickedClarifyingOption({
                              promptReply: opt.promptReply
                            }),
                            children: opt.label
                          })
                        )
                      )
                    )
                )
              )
          : null,

        model.compareOpen && modelSelectItems.length >= 2
          ? h.div
              .class("flex flex-col gap-2 rounded-lg border border-default bg-surface-secondary p-2.5")
              .attrs({ "data-testid": "coordinator-plan-compare-panel" })
              .children(
                h.div.class("flex items-center justify-between gap-2").children(
                  h.span.class("text-xs font-medium text-primary").children(
                    "Compare models in parallel"
                  ),
                  h.span.class("text-[11px] text-tertiary").children(
                    `${selectedCount * model.compareModelValues.length} isolated branches`
                  )
                ),
                h.div.class("flex flex-wrap gap-1.5").children(
                  ...modelSelectItems.map((item, idx) => {
                    const active = model.compareModelValues.includes(item.value)
                    return Button(h, {
                      key: item.value,
                      color: active ? "primary" : "secondary",
                      variant: active ? "solid" : "outline",
                      size: "2xs",
                      disabled: launching,
                      attrs: {
                        "aria-pressed": active ? "true" : "false",
                        "data-selected": active ? "true" : "false",
                        "data-compare-value": item.value,
                        "data-testid": `coordinator-compare-model-${idx + 1}`
                      },
                      onClick: CoordinatorPlanCardMessage.ToggledCompareModel({
                        value: item.value
                      }),
                      children: item.label
                    })
                  })
                ),
                h.div.class("flex items-center justify-end gap-2 pt-1").children(
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    loading: launching,
                    disabled:
                      launching || selectedCount === 0 || model.compareModelValues.length < 2,
                    attrs: { "data-testid": "coordinator-plan-launch-compare-btn" },
                    onClick: CoordinatorPlanCardMessage.ClickedLaunchCompare(),
                    children: `Launch ${selectedCount * model.compareModelValues.length} parallel threads`
                  })
                )
              )
          : null,

        h.div
          .class("flex flex-wrap items-center justify-between gap-2 border-t border-subtle pt-2.5")
          .children(
            modelSelectItems.length >= 2
              ? Button(h, {
                  color: "secondary",
                  variant: model.compareOpen ? "soft" : "outline",
                  size: "xs",
                  disabled: launching || selectedCount === 0,
                  attrs: {
                    "aria-expanded": model.compareOpen ? "true" : "false",
                    "data-testid": "coordinator-plan-compare-btn"
                  },
                  onClick: CoordinatorPlanCardMessage.ToggledCompareMode(),
                  children: model.compareOpen ? "Hide compare" : "Compare models"
                })
              : h.span(),
            h.div.class("flex items-center gap-2").children(
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                disabled: launching,
                attrs: { "data-testid": "coordinator-plan-dismiss-btn" },
                onClick: CoordinatorPlanCardMessage.ClickedDismissPlan(),
                children: "Dismiss"
              }),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "xs",
                loading: launching,
                disabled: launching || selectedCount === 0,
                attrs: { "data-testid": "coordinator-plan-approve-btn" },
                onClick: CoordinatorPlanCardMessage.ClickedApprovePlan(),
                children: approveLabel
              })
            )
          )
      )
  }
})
