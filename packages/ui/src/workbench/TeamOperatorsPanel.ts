// Monochrome @effect/ui workbench panel for Company-Aligned Operators (Phase O1 #14563):
// 3-step "Hire an Operator" onboarding wizard + Operator Roster & Promise Ledger Dashboard.
// Strictly USD credits only per AGENTS.md (zero sats, Bitcoin, Lightning, or Wallet UI).
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  formatOperatorUsdMicros,
  getOperatorRoleTemplate,
  OPERATOR_ROLE_TEMPLATES,
  OperatorInboxOutboundPolicy,
  OperatorRoleTemplateId,
  OperatorStatus,
  PromiseSourceSurface,
  TeamOperatorsOverviewResponse
} from "@openagentsinc/shared/operator-roles.ts"
import {
  parseUsdDollarsToMicros,
  SlackExecutionTarget
} from "@openagentsinc/shared/slack-agent.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import { ValueChip } from "../ValueChip.ts"
import {
  Button,
  Input,
  LoadingIndicator,
  SegmentedControl,
  Select,
  Textarea
} from "../primitives/index.ts"
import { SettingsNote, SettingsRow } from "./SettingsSection.ts"

export const TeamOperatorsPanelProps = Schema.Struct({
  teamId: Schema.String,
  teamName: Schema.String,
  canManage: Schema.Boolean,
  overview: Schema.NullOr(TeamOperatorsOverviewResponse),
  loading: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})
export type TeamOperatorsPanelProps = typeof TeamOperatorsPanelProps.Type

export const TeamOperatorsPanelModel = Schema.Struct({
  activeTab: Schema.Literals(["roster", "hire"]),
  wizardStep: Schema.Literals(["1", "2", "3"]),
  templateId: OperatorRoleTemplateId,
  displayName: Schema.String,
  roleTitle: Schema.String,
  mission: Schema.String,
  goalsText: Schema.String,
  slackChannelsText: Schema.String,
  inboxEnabled: Schema.Boolean,
  inboxEmail: Schema.String,
  outboundPolicy: OperatorInboxOutboundPolicy,
  executionTarget: SlackExecutionTarget,
  baseModel: Schema.String,
  stakeholderName: Schema.String,
  stakeholderRole: Schema.String,
  budgetDollars: Schema.String,
  ambientThreshold: Schema.String,
  dualIdentityConfirmed: Schema.Boolean,
  runDiscoveryOnHire: Schema.Boolean,
  newPromiseOperatorId: Schema.String,
  newPromiseTitle: Schema.String,
  newPromiseOutcome: Schema.String,
  newPromisePromisedTo: Schema.String,
  newPromiseSurface: PromiseSourceSurface
})
export type TeamOperatorsPanelModel = typeof TeamOperatorsPanelModel.Type

export const TeamOperatorsPanelMessage = UiSchema.TaggedEnum({
  SwitchedTab: { tab: Schema.Literals(["roster", "hire"]) },
  PickedWizardStep: { step: Schema.Literals(["1", "2", "3"]) },
  PickedTemplate: { value: Schema.String },
  UpdatedDisplayName: { value: Schema.String },
  UpdatedRoleTitle: { value: Schema.String },
  UpdatedMission: { value: Schema.String },
  UpdatedGoalsText: { value: Schema.String },
  UpdatedSlackChannels: { value: Schema.String },
  ToggledInboxEnabled: {},
  UpdatedInboxEmail: { value: Schema.String },
  PickedOutboundPolicy: { value: Schema.String },
  PickedExecutionTarget: { value: Schema.String },
  UpdatedBaseModel: { value: Schema.String },
  UpdatedStakeholderName: { value: Schema.String },
  UpdatedStakeholderRole: { value: Schema.String },
  UpdatedBudgetDollars: { value: Schema.String },
  UpdatedAmbientThreshold: { value: Schema.String },
  ToggledDualIdentityConfirmed: {},
  ToggledRunDiscoveryOnHire: {},
  ClickedHireOperator: {},
  ClickedRefresh: {},
  ClickedSetOperatorStatus: { operatorId: Schema.String, status: OperatorStatus },
  ClickedRunDiscovery: { operatorId: Schema.String },
  UpdatedNewPromiseOperator: { value: Schema.String },
  UpdatedNewPromiseTitle: { value: Schema.String },
  UpdatedNewPromiseOutcome: { value: Schema.String },
  UpdatedNewPromisePromisedTo: { value: Schema.String },
  PickedNewPromiseSurface: { value: Schema.String },
  ClickedCreatePromise: {},
  ClickedVerifyPromise: { promiseId: Schema.String },
  ClickedSnoozePromise: { promiseId: Schema.String },
  ClickedCancelPromise: { promiseId: Schema.String },
  ClickedSweepPromises: {},
  ClickedCompleteHandoff: { handoffId: Schema.String }
})
export type TeamOperatorsPanelMessage = typeof TeamOperatorsPanelMessage.Type

export const TeamOperatorsPanelEvents = UiSchema.TaggedEnum({
  RequestedRefresh: {},
  RequestedHireOperator: {
    templateId: OperatorRoleTemplateId,
    displayName: Schema.String,
    roleTitle: Schema.String,
    mission: Schema.String,
    goals: Schema.Array(Schema.Struct({ title: Schema.String, successCriteria: Schema.String })),
    ownedSlackChannelIds: Schema.Array(Schema.String),
    inboxEnabled: Schema.Boolean,
    inboxEmail: Schema.String,
    outboundPolicy: OperatorInboxOutboundPolicy,
    executionTarget: SlackExecutionTarget,
    baseModel: Schema.String,
    stakeholderName: Schema.String,
    stakeholderRole: Schema.String,
    monthlyBudgetUsdMicros: Schema.Number,
    ambientInterjectThreshold: Schema.Number,
    runOnboardingDiscovery: Schema.Boolean
  },
  RequestedSetOperatorStatus: { operatorId: Schema.String, status: OperatorStatus },
  RequestedRunDiscovery: { operatorId: Schema.String },
  RequestedCreatePromise: {
    operatorId: Schema.String,
    title: Schema.String,
    outcomeDefinition: Schema.String,
    promisedToLabel: Schema.String,
    sourceSurface: PromiseSourceSurface
  },
  RequestedVerifyPromise: { promiseId: Schema.String, closedEvidenceRef: Schema.String },
  RequestedSnoozePromise: { promiseId: Schema.String, snoozeMs: Schema.Number },
  RequestedCancelPromise: { promiseId: Schema.String },
  RequestedSweepPromises: {},
  RequestedCompleteHandoff: { handoffId: Schema.String, closedEvidenceRef: Schema.String }
})
export type TeamOperatorsPanelEvents = typeof TeamOperatorsPanelEvents.Type

const TEMPLATE_ITEMS = [
  ...OPERATOR_ROLE_TEMPLATES.map((t) => ({
    value: t.templateId,
    label: t.defaultRoleTitle
  })),
  { value: "custom", label: "Custom Operator Role" }
] as const

const EXECUTION_TARGET_ITEMS = [
  { value: "self_hosted_agent_q", label: "Self-Hosted Agent Q ($0.00 Local Psionic)" },
  { value: "cloud", label: "OpenAgents Cloud Sandbox" }
] as const

const OUTBOUND_POLICY_ITEMS = [
  { value: "approval_for_external", label: "Require human approval for external recipients" },
  { value: "internal_only", label: "Internal team domain only" },
  { value: "allowlisted_external", label: "Allowlisted external domains + approval for others" }
] as const

const SURFACE_ITEMS = [
  { value: "slack", label: "Slack" },
  { value: "email", label: "Email" },
  { value: "web", label: "Web" },
  { value: "github", label: "GitHub" },
  { value: "linear", label: "Linear" }
] as const

const DEFAULT_TEMPLATE = OPERATOR_ROLE_TEMPLATES[1] ?? OPERATOR_ROLE_TEMPLATES[0]!

const formatGoalsLines = (
  goals: ReadonlyArray<{ readonly title: string; readonly successCriteria: string }>
): string => goals.map((g) => `${g.title} — ${g.successCriteria}`).join("\n")

const parseGoalsLines = (
  raw: string
): ReadonlyArray<{ readonly title: string; readonly successCriteria: string }> =>
  raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const sep = line.indexOf("—")
      if (sep > 0) {
        return {
          title: line.slice(0, sep).trim(),
          successCriteria: line.slice(sep + 1).trim() || line.slice(0, sep).trim()
        }
      }
      return { title: line, successCriteria: line }
    })

const statusRing = (status: string): RingGlyphOptions =>
  status === "active" || status === "verified_done" || status === "completed"
    ? { state: "semantic", tone: "ok", size: 10, label: status }
    : status === "missed" || status === "offboarded" || status === "rejected"
      ? { state: "semantic", tone: "alert", size: 10, label: status }
      : { state: "semantic", tone: "warn", size: 10, label: status }

const buildTemplateDefaults = (templateId: OperatorRoleTemplateId) => {
  const tpl = templateId === "custom" ? undefined : getOperatorRoleTemplate(templateId)
  if (!tpl) {
    return {
      templateId,
      displayName: "Custom Operator",
      roleTitle: "Custom Company Operator",
      mission: "Own a clearly scoped operational outcome for the team.",
      goalsText:
        "Define week-1 baseline metrics — Publish initial baseline summary for manager sign-off",
      inboxEmail: "operator@team.openagents.email",
      executionTarget: "self_hosted_agent_q" as const,
      baseModel: "psionic/inkling-2-small",
      budgetDollars: "50.00",
      ambientThreshold: "0.78"
    }
  }
  return {
    templateId: tpl.templateId,
    displayName: tpl.defaultDisplayName,
    roleTitle: tpl.defaultRoleTitle,
    mission: tpl.defaultMission,
    goalsText: formatGoalsLines(tpl.starterGoals),
    inboxEmail: `${tpl.defaultSlug}@team.openagents.email`,
    executionTarget: tpl.defaultExecutionTarget,
    baseModel: tpl.defaultBaseModel,
    budgetDollars: (tpl.defaultMonthlyBudgetUsdMicros / 1_000_000).toFixed(2),
    ambientThreshold: String(tpl.defaultAmbientThreshold)
  }
}

export const TeamOperatorsPanel = Html.component({
  name: "TeamOperatorsPanel",
  props: TeamOperatorsPanelProps,
  model: TeamOperatorsPanelModel,
  message: TeamOperatorsPanelMessage,
  events: TeamOperatorsPanelEvents
}).make({
  init: () => ({
    activeTab: "roster" as const,
    wizardStep: "1" as const,
    ...buildTemplateDefaults(DEFAULT_TEMPLATE.templateId),
    slackChannelsText: "#engineering, #ops",
    inboxEnabled: true,
    outboundPolicy: "approval_for_external" as const,
    stakeholderName: "Team Lead",
    stakeholderRole: "Hiring Manager",
    dualIdentityConfirmed: true,
    runDiscoveryOnHire: true,
    newPromiseOperatorId: "",
    newPromiseTitle: "",
    newPromiseOutcome: "",
    newPromisePromisedTo: "Team Lead",
    newPromiseSurface: "slack" as const
  }),

  update: {
    SwitchedTab: ($, { tab }) => $.evolve({ activeTab: tab }),
    PickedWizardStep: ($, { step }) => $.evolve({ wizardStep: step }),
    PickedTemplate: ($, { value }) => {
      const nextId = (
        TEMPLATE_ITEMS.some((i) => i.value === value) ? value : "custom"
      ) as OperatorRoleTemplateId
      return $.evolve(buildTemplateDefaults(nextId))
    },
    UpdatedDisplayName: ($, { value }) => $.evolve({ displayName: value }),
    UpdatedRoleTitle: ($, { value }) => $.evolve({ roleTitle: value }),
    UpdatedMission: ($, { value }) => $.evolve({ mission: value }),
    UpdatedGoalsText: ($, { value }) => $.evolve({ goalsText: value }),
    UpdatedSlackChannels: ($, { value }) => $.evolve({ slackChannelsText: value }),
    ToggledInboxEnabled: ($) => $.evolve({ inboxEnabled: !$.model.inboxEnabled }),
    UpdatedInboxEmail: ($, { value }) => $.evolve({ inboxEmail: value }),
    PickedOutboundPolicy: ($, { value }) =>
      $.evolve({
        outboundPolicy:
          value === "internal_only" || value === "allowlisted_external"
            ? value
            : "approval_for_external"
      }),
    PickedExecutionTarget: ($, { value }) =>
      $.evolve({
        executionTarget: value === "cloud" ? "cloud" : "self_hosted_agent_q",
        baseModel: value === "cloud" ? "gemini-4-neon" : "psionic/qwen4-35b-a3b"
      }),
    UpdatedBaseModel: ($, { value }) => $.evolve({ baseModel: value }),
    UpdatedStakeholderName: ($, { value }) => $.evolve({ stakeholderName: value }),
    UpdatedStakeholderRole: ($, { value }) => $.evolve({ stakeholderRole: value }),
    UpdatedBudgetDollars: ($, { value }) => $.evolve({ budgetDollars: value }),
    UpdatedAmbientThreshold: ($, { value }) => $.evolve({ ambientThreshold: value }),
    ToggledDualIdentityConfirmed: ($) =>
      $.evolve({ dualIdentityConfirmed: !$.model.dualIdentityConfirmed }),
    ToggledRunDiscoveryOnHire: ($) =>
      $.evolve({ runDiscoveryOnHire: !$.model.runDiscoveryOnHire }),
    ClickedHireOperator: ($) => {
      const channels = $.model.slackChannelsText
        .split(",")
        .map((c) => c.trim())
        .filter((c) => c.length > 0)
      const parsedBudget = parseUsdDollarsToMicros($.model.budgetDollars) ?? 50_000_000
      const rawThresh = Number($.model.ambientThreshold)
      const ambientInterjectThreshold = Number.isFinite(rawThresh)
        ? Math.min(0.95, Math.max(0.6, rawThresh))
        : 0.78
      return $.evolve({ activeTab: "roster", wizardStep: "1" }).emit(
        TeamOperatorsPanelEvents.RequestedHireOperator({
          templateId: $.model.templateId,
          displayName: $.model.displayName.trim(),
          roleTitle: $.model.roleTitle.trim(),
          mission: $.model.mission.trim(),
          goals: parseGoalsLines($.model.goalsText),
          ownedSlackChannelIds: channels,
          inboxEnabled: $.model.inboxEnabled,
          inboxEmail: $.model.inboxEmail.trim(),
          outboundPolicy: $.model.outboundPolicy,
          executionTarget: $.model.executionTarget,
          baseModel: $.model.baseModel.trim(),
          stakeholderName: $.model.stakeholderName.trim(),
          stakeholderRole: $.model.stakeholderRole.trim(),
          monthlyBudgetUsdMicros: parsedBudget,
          ambientInterjectThreshold,
          runOnboardingDiscovery: $.model.runDiscoveryOnHire
        })
      )
    },
    ClickedRefresh: ($) => $.emit(TeamOperatorsPanelEvents.RequestedRefresh()),
    ClickedSetOperatorStatus: ($, { operatorId, status }) =>
      $.emit(TeamOperatorsPanelEvents.RequestedSetOperatorStatus({ operatorId, status })),
    ClickedRunDiscovery: ($, { operatorId }) =>
      $.emit(TeamOperatorsPanelEvents.RequestedRunDiscovery({ operatorId })),
    UpdatedNewPromiseOperator: ($, { value }) => $.evolve({ newPromiseOperatorId: value }),
    UpdatedNewPromiseTitle: ($, { value }) => $.evolve({ newPromiseTitle: value }),
    UpdatedNewPromiseOutcome: ($, { value }) => $.evolve({ newPromiseOutcome: value }),
    UpdatedNewPromisePromisedTo: ($, { value }) => $.evolve({ newPromisePromisedTo: value }),
    PickedNewPromiseSurface: ($, { value }) =>
      $.evolve({
        newPromiseSurface:
          value === "email" || value === "web" || value === "github" || value === "linear"
            ? value
            : "slack"
      }),
    ClickedCreatePromise: ($) => {
      const operators = $.props.overview?.operators ?? []
      const opId = $.model.newPromiseOperatorId || operators[0]?.operatorId || ""
      if (!opId || $.model.newPromiseTitle.trim().length === 0) {
        return $
      }
      return $.evolve({ newPromiseTitle: "", newPromiseOutcome: "" }).emit(
        TeamOperatorsPanelEvents.RequestedCreatePromise({
          operatorId: opId,
          title: $.model.newPromiseTitle.trim(),
          outcomeDefinition: $.model.newPromiseOutcome.trim() || $.model.newPromiseTitle.trim(),
          promisedToLabel: $.model.newPromisePromisedTo.trim() || "Team Lead",
          sourceSurface: $.model.newPromiseSurface
        })
      )
    },
    ClickedVerifyPromise: ($, { promiseId }) =>
      $.emit(
        TeamOperatorsPanelEvents.RequestedVerifyPromise({
          promiseId,
          closedEvidenceRef: "manual_ui_verification"
        })
      ),
    ClickedSnoozePromise: ($, { promiseId }) =>
      $.emit(
        TeamOperatorsPanelEvents.RequestedSnoozePromise({
          promiseId,
          snoozeMs: 4 * 60 * 60 * 1_000
        })
      ),
    ClickedCancelPromise: ($, { promiseId }) =>
      $.emit(TeamOperatorsPanelEvents.RequestedCancelPromise({ promiseId })),
    ClickedSweepPromises: ($) => $.emit(TeamOperatorsPanelEvents.RequestedSweepPromises()),
    ClickedCompleteHandoff: ($, { handoffId }) =>
      $.emit(
        TeamOperatorsPanelEvents.RequestedCompleteHandoff({
          handoffId,
          closedEvidenceRef: "handoff_verified_complete"
        })
      )
  },

  view: (h, model) => {
    const props = h.props
    const operators = props.overview?.operators ?? []
    const promises = props.overview?.promises ?? []
    const handoffs = props.overview?.handoffs ?? []
    const selectedTemplate =
      model.templateId === "custom" ? undefined : getOperatorRoleTemplate(model.templateId)

    const openPromisesCount = promises.filter(
      (p) =>
        p.status === "open" ||
        p.status === "waiting_on_human" ||
        p.status === "waiting_on_operator" ||
        p.status === "waiting_on_external"
    ).length

    const renderWizard = () => {
      const step = model.wizardStep
      return h.div
        .class("flex flex-col gap-4")
        .attrs({ "data-testid": "hire-operator-wizard" })
        .children(
          SegmentedControl(h, {
            key: "wizard-steps",
            ariaLabel: "Hire Operator wizard steps",
            value: step,
            onChange: (value) =>
              TeamOperatorsPanelMessage.PickedWizardStep({
                step: value === "2" || value === "3" ? value : "1"
              }),
            options: [
              { value: "1", label: "1. Role & Mission" },
              { value: "2", label: "2. Identity & Surfaces" },
              { value: "3", label: "3. Guardrails & Budget" }
            ]
          }),

          step === "1"
            ? h.div.class("flex flex-col gap-3").children(
                SettingsRow(h, {
                  key: "tpl-row",
                  label: "Role Template",
                  control: Select(h, {
                    key: "operator-template-select",
                    props: {
                      value: model.templateId,
                      items: TEMPLATE_ITEMS.map((item) => ({
                        value: item.value,
                        label: item.label
                      })),
                      testId: "operator-template-select"
                    },
                    onEmit: {
                      Picked: ({ value }) => TeamOperatorsPanelMessage.PickedTemplate({ value })
                    }
                  })
                }),
                selectedTemplate
                  ? SettingsNote(h, {
                      text: `Tooling: ${selectedTemplate.defaultToolingSummary}. Human gate: ${selectedTemplate.mandatoryHumanApprovalGates[0] ?? "Standard"}.`
                    })
                  : null,
                SettingsRow(h, {
                  key: "name-row",
                  label: "Display Name",
                  control: Input(h, {
                    value: model.displayName,
                    placeholder: "Nova (Customer Success Operator)",
                    onInput: (value) => TeamOperatorsPanelMessage.UpdatedDisplayName({ value }),
                    testId: "operator-name-input"
                  })
                }),
                SettingsRow(h, {
                  key: "title-row",
                  label: "Role Title",
                  control: Input(h, {
                    value: model.roleTitle,
                    placeholder: "Customer Success Operator",
                    onInput: (value) => TeamOperatorsPanelMessage.UpdatedRoleTitle({ value })
                  })
                }),
                SettingsRow(h, {
                  key: "mission-row",
                  label: "Mission",
                  control: Input(h, {
                    value: model.mission,
                    placeholder: "Grow net retention by unblocking onboarding...",
                    onInput: (value) => TeamOperatorsPanelMessage.UpdatedMission({ value })
                  })
                }),
                h.div.class("flex flex-col gap-1").children(
                  h.label.class("text-xs font-medium text-neutral-300").children(
                    "First-Month Goals (one per line: Title — Success Criteria)"
                  ),
                  Textarea(h, {
                    value: model.goalsText,
                    rows: 4,
                    onInput: (value) => TeamOperatorsPanelMessage.UpdatedGoalsText({ value })
                  })
                ),
                h.div.class("flex justify-end").children(
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "sm",
                    onClick: TeamOperatorsPanelMessage.PickedWizardStep({ step: "2" }),
                    children: "Next: Identity & Surfaces"
                  })
                )
              )
            : step === "2"
              ? h.div.class("flex flex-col gap-3").children(
                  SettingsRow(h, {
                    key: "target-row",
                    label: "Execution Plane",
                    control: Select(h, {
                      key: "operator-target-select",
                      props: {
                        value: model.executionTarget,
                        items: EXECUTION_TARGET_ITEMS.map((item) => ({
                          value: item.value,
                          label: item.label
                        }))
                      },
                      onEmit: {
                        Picked: ({ value }) =>
                          TeamOperatorsPanelMessage.PickedExecutionTarget({ value })
                      }
                    })
                  }),
                  SettingsRow(h, {
                    key: "model-row",
                    label: "Base Model",
                    control: Input(h, {
                      value: model.baseModel,
                      placeholder: "psionic/qwen4-35b-a3b",
                      onInput: (value) => TeamOperatorsPanelMessage.UpdatedBaseModel({ value })
                    })
                  }),
                  SettingsRow(h, {
                    key: "channels-row",
                    label: "Slack Channels",
                    control: Input(h, {
                      value: model.slackChannelsText,
                      placeholder: "#engineering, #ops",
                      onInput: (value) => TeamOperatorsPanelMessage.UpdatedSlackChannels({ value })
                    })
                  }),
                  SettingsRow(h, {
                    key: "inbox-toggle-row",
                    label: "Role Email Inbox",
                    control: Button(h, {
                      color: model.inboxEnabled ? "primary" : "secondary",
                      variant: model.inboxEnabled ? "solid" : "outline",
                      size: "sm",
                      onClick: TeamOperatorsPanelMessage.ToggledInboxEnabled(),
                      children: model.inboxEnabled ? "Inbox Enabled" : "Enable Inbox"
                    })
                  }),
                  model.inboxEnabled
                    ? h.div.class("flex flex-col gap-2 pl-2 border-l border-neutral-800").children(
                        SettingsRow(h, {
                          key: "inbox-email-row",
                          label: "Role Email",
                          control: Input(h, {
                            value: model.inboxEmail,
                            placeholder: "cs-operator@acme.openagents.email",
                            onInput: (value) =>
                              TeamOperatorsPanelMessage.UpdatedInboxEmail({ value })
                          })
                        }),
                        SettingsRow(h, {
                          key: "outbound-policy-row",
                          label: "Outbound Policy",
                          control: Select(h, {
                            key: "operator-outbound-policy-select",
                            props: {
                              value: model.outboundPolicy,
                              items: OUTBOUND_POLICY_ITEMS.map((item) => ({
                                value: item.value,
                                label: item.label
                              }))
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                TeamOperatorsPanelMessage.PickedOutboundPolicy({ value })
                            }
                          })
                        })
                      )
                    : null,
                  SettingsRow(h, {
                    key: "stakeholder-row",
                    label: "Primary Reviewer",
                    control: h.div.class("flex gap-2").children(
                      Input(h, {
                        value: model.stakeholderName,
                        placeholder: "Hiring Manager",
                        onInput: (value) =>
                          TeamOperatorsPanelMessage.UpdatedStakeholderName({ value })
                      }),
                      Input(h, {
                        value: model.stakeholderRole,
                        placeholder: "VP Engineering",
                        onInput: (value) =>
                          TeamOperatorsPanelMessage.UpdatedStakeholderRole({ value })
                      })
                    )
                  }),
                  h.div.class("flex justify-between").children(
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "sm",
                      onClick: TeamOperatorsPanelMessage.PickedWizardStep({ step: "1" }),
                      children: "Back"
                    }),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      onClick: TeamOperatorsPanelMessage.PickedWizardStep({ step: "3" }),
                      children: "Next: Guardrails & Budget"
                    })
                  )
                )
              : h.div.class("flex flex-col gap-3").children(
                  SettingsRow(h, {
                    key: "budget-row",
                    label: "Monthly USD Cap",
                    control: Input(h, {
                      value: model.budgetDollars,
                      placeholder: "50.00",
                      onInput: (value) => TeamOperatorsPanelMessage.UpdatedBudgetDollars({ value }),
                      testId: "operator-budget-input"
                    })
                  }),
                  SettingsRow(h, {
                    key: "threshold-row",
                    label: "Silence Threshold",
                    control: Input(h, {
                      value: model.ambientThreshold,
                      placeholder: "0.78",
                      onInput: (value) =>
                        TeamOperatorsPanelMessage.UpdatedAmbientThreshold({ value })
                    })
                  }),
                  SettingsNote(h, {
                    text: "Dual-Identity #authority (I1-I5): Uses own identity; asks before new write tools; personal OAuth restricted to untainted requester turns; high-stakes actions require human sign-off."
                  }),
                  SettingsRow(h, {
                    key: "confirm-identity-row",
                    label: "Dual-Identity Policy",
                    control: Button(h, {
                      color: model.dualIdentityConfirmed ? "primary" : "secondary",
                      variant: model.dualIdentityConfirmed ? "solid" : "outline",
                      size: "sm",
                      onClick: TeamOperatorsPanelMessage.ToggledDualIdentityConfirmed(),
                      children: model.dualIdentityConfirmed ? "Confirmed" : "Confirm Guardrails"
                    })
                  }),
                  SettingsRow(h, {
                    key: "discovery-row",
                    label: "Onboarding Discovery",
                    control: Button(h, {
                      color: model.runDiscoveryOnHire ? "primary" : "secondary",
                      variant: model.runDiscoveryOnHire ? "solid" : "outline",
                      size: "sm",
                      onClick: TeamOperatorsPanelMessage.ToggledRunDiscoveryOnHire(),
                      children: model.runDiscoveryOnHire ? "Enabled" : "Skip Discovery"
                    })
                  }),
                  h.div.class("flex justify-between pt-2").children(
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "sm",
                      onClick: TeamOperatorsPanelMessage.PickedWizardStep({ step: "2" }),
                      children: "Back"
                    }),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      disabled:
                        props.busy ||
                        !props.canManage ||
                        !model.dualIdentityConfirmed ||
                        model.displayName.trim().length === 0 ||
                        model.mission.trim().length === 0,
                      loading: props.busy,
                      onClick: TeamOperatorsPanelMessage.ClickedHireOperator(),
                      attrs: { "data-testid": "hire-operator-submit" },
                      children: props.busy ? "Hiring..." : "Hire Operator"
                    })
                  )
                )
        )
    }

    const renderRosterAndPromises = () =>
      h.div
        .class("flex flex-col gap-5")
        .attrs({ "data-testid": "operators-roster-dashboard" })
        .children(
          // Roster Section
          h.div.class("flex flex-col gap-2").children(
            h.div.class("flex items-center justify-between").children(
              h.div.class("text-sm font-medium text-neutral-100").children(
                `Operator Roster (${operators.length})`
              ),
              h.div.class("flex gap-2").children(
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "sm",
                  disabled: props.busy || props.loading,
                  onClick: TeamOperatorsPanelMessage.ClickedRefresh(),
                  children: "Refresh"
                }),
                props.canManage
                  ? Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      onClick: TeamOperatorsPanelMessage.SwitchedTab({ tab: "hire" }),
                      attrs: { "data-testid": "hire-operator-open-btn" },
                      children: "Hire Operator"
                    })
                  : null
              )
            ),
            operators.length === 0
              ? SettingsNote(h, {
                  text: `No Operators hired for ${props.teamName} yet. Hire from 10 built-in role templates to track goals, promises, and handoffs.`
                })
              : h.div.class("flex flex-col gap-2").children(
                  ...operators.map((op) => {
                    const opOpenPromises = promises.filter(
                      (p) =>
                        p.operatorId === op.operatorId &&
                        (p.status === "open" ||
                          p.status === "waiting_on_human" ||
                          p.status === "waiting_on_operator" ||
                          p.status === "waiting_on_external")
                    ).length
                    const spendLabel = `${formatOperatorUsdMicros(op.spentMonthUsdMicros)} / ${formatOperatorUsdMicros(op.monthlyBudgetUsdMicros)}`
                    return h.div
                      .key(op.operatorId)
                      .class(
                        "flex flex-col gap-2 rounded-md border border-neutral-800 bg-neutral-950/60 p-3"
                      )
                      .attrs({ "data-testid": `operator-row-${op.operatorId}` })
                      .children(
                        h.div.class("flex items-center justify-between gap-2").children(
                          h.div.class("flex items-center gap-2 min-w-0").children(
                            RingGlyph(h, statusRing(op.status)),
                            h.span
                              .class("text-sm font-medium text-neutral-100 truncate")
                              .children(op.displayName),
                            ValueChip(h, {
                              value:
                                op.executionTarget === "self_hosted_agent_q"
                                  ? "Local Psionic"
                                  : "Cloud",
                              named: true
                            }),
                            ValueChip(h, { value: spendLabel, named: true }),
                            ValueChip(h, { value: `${opOpenPromises} promises`, named: true })
                          ),
                          props.canManage
                            ? h.div.class("flex gap-1 shrink-0").children(
                                Button(h, {
                                  color: "secondary",
                                  variant: "outline",
                                  size: "xs",
                                  disabled: props.busy,
                                  onClick: TeamOperatorsPanelMessage.ClickedRunDiscovery({
                                    operatorId: op.operatorId
                                  }),
                                  children: "Discovery"
                                }),
                                Button(h, {
                                  color: "secondary",
                                  variant: "outline",
                                  size: "xs",
                                  disabled: props.busy,
                                  onClick: TeamOperatorsPanelMessage.ClickedSetOperatorStatus({
                                    operatorId: op.operatorId,
                                    status: op.status === "paused" ? "active" : "paused"
                                  }),
                                  children: op.status === "paused" ? "Resume" : "Pause"
                                })
                              )
                            : null
                        ),
                        h.div.class("text-xs text-neutral-400").children(op.mission),
                        h.div.class("flex flex-wrap gap-2 text-[11px] text-neutral-500").children(
                          h.span.children(`Model: ${op.baseModel}`),
                          h.span.children(
                            `Silence threshold: ${op.ambientInterjectThreshold.toFixed(2)}`
                          ),
                          h.span.children(
                            op.inbox && op.inbox.enabled
                              ? `Inbox: ${op.inbox.emailAddress}`
                              : "Inbox: disabled"
                          )
                        )
                      )
                  })
                )
          ),

          // Promise Ledger Section
          h.div.class("flex flex-col gap-2 border-t border-neutral-800 pt-4").children(
            h.div.class("flex items-center justify-between").children(
              h.div.class("text-sm font-medium text-neutral-100").children(
                `Promise Ledger (${openPromisesCount} active / ${promises.length} total)`
              ),
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "sm",
                disabled: props.busy,
                onClick: TeamOperatorsPanelMessage.ClickedSweepPromises(),
                attrs: { "data-testid": "sweep-promises-btn" },
                children: "Sweep Due"
              })
            ),
            operators.length > 0 && props.canManage
              ? h.div
                  .class(
                    "grid grid-cols-1 gap-2 rounded-md border border-neutral-800/80 p-3 md:grid-cols-4"
                  )
                  .children(
                    Select(h, {
                      key: "new-promise-op",
                      props: {
                        value: model.newPromiseOperatorId || operators[0]?.operatorId || "",
                        items: operators.map((op) => ({
                          value: op.operatorId,
                          label: op.displayName
                        }))
                      },
                      onEmit: {
                        Picked: ({ value }) =>
                          TeamOperatorsPanelMessage.UpdatedNewPromiseOperator({ value })
                      }
                    }),
                    Input(h, {
                      value: model.newPromiseTitle,
                      placeholder: "Promise title (e.g., Ship docs PR)",
                      onInput: (value) =>
                        TeamOperatorsPanelMessage.UpdatedNewPromiseTitle({ value }),
                      testId: "new-promise-title-input"
                    }),
                    Select(h, {
                      key: "new-promise-surface",
                      props: {
                        value: model.newPromiseSurface,
                        items: SURFACE_ITEMS.map((i) => ({ value: i.value, label: i.label }))
                      },
                      onEmit: {
                        Picked: ({ value }) =>
                          TeamOperatorsPanelMessage.PickedNewPromiseSurface({ value })
                      }
                    }),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      disabled: props.busy || model.newPromiseTitle.trim().length === 0,
                      loading: props.busy,
                      onClick: TeamOperatorsPanelMessage.ClickedCreatePromise(),
                      attrs: { "data-testid": "add-promise-btn" },
                      children: "Add Promise"
                    })
                  )
              : null,
            promises.length === 0
              ? SettingsNote(h, {
                  text: "No promises yet. Promises auto-verify via GoalVerifier or emit calibrated 4h -> 24h -> 72h follow-ups."
                })
              : h.div.class("flex flex-col gap-2").children(
                  ...promises.map((prm) => {
                    const isActive =
                      prm.status === "open" ||
                      prm.status === "waiting_on_human" ||
                      prm.status === "waiting_on_operator" ||
                      prm.status === "waiting_on_external"
                    return h.div
                      .key(prm.promiseId)
                      .class(
                        "flex items-center justify-between gap-2 rounded-md border border-neutral-800/80 px-3 py-2"
                      )
                      .attrs({ "data-testid": `promise-row-${prm.promiseId}` })
                      .children(
                        h.div.class("flex flex-col gap-0.5 min-w-0").children(
                          h.div.class("flex items-center gap-2").children(
                            RingGlyph(h, statusRing(prm.status)),
                            h.span
                              .class("text-xs font-medium text-neutral-100 truncate")
                              .children(prm.title),
                            ValueChip(h, { value: prm.status, named: true }),
                            ValueChip(h, {
                              value: `${prm.followUpCount}/${prm.maxFollowUps} nudges`,
                              named: true
                            })
                          ),
                          h.div.class("text-[11px] text-neutral-400 truncate").children(
                            `Surface: ${prm.sourceSurface} · Promised to: ${prm.promisedToLabel}${prm.closedEvidenceRef ? ` · Evidence: ${prm.closedEvidenceRef}` : ""}`
                          )
                        ),
                        isActive && props.canManage
                          ? h.div.class("flex gap-1 shrink-0").children(
                              Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                disabled: props.busy,
                                loading: props.busy,
                                onClick: TeamOperatorsPanelMessage.ClickedVerifyPromise({
                                  promiseId: prm.promiseId
                                }),
                                children: "Verify"
                              }),
                              Button(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "xs",
                                disabled: props.busy,
                                onClick: TeamOperatorsPanelMessage.ClickedSnoozePromise({
                                  promiseId: prm.promiseId
                                }),
                                children: "Snooze"
                              }),
                              Button(h, {
                                color: "secondary",
                                variant: "ghost",
                                size: "xs",
                                disabled: props.busy,
                                onClick: TeamOperatorsPanelMessage.ClickedCancelPromise({
                                  promiseId: prm.promiseId
                                }),
                                children: "Cancel"
                              })
                            )
                          : null
                      )
                  })
                )
          ),

          // Multi-Operator Handoffs Section
          handoffs.length > 0
            ? h.div.class("flex flex-col gap-2 border-t border-neutral-800 pt-4").children(
                h.div.class("text-sm font-medium text-neutral-100").children(
                  `Multi-Operator Handoffs (${handoffs.length})`
                ),
                ...handoffs.map((hnd) =>
                  h.div
                    .key(hnd.handoffId)
                    .class(
                      "flex items-center justify-between gap-2 rounded-md border border-neutral-800/80 px-3 py-2"
                    )
                    .children(
                      h.div.class("flex flex-col gap-0.5 min-w-0").children(
                        h.div.class("flex items-center gap-2").children(
                          RingGlyph(h, statusRing(hnd.status)),
                          h.span
                            .class("text-xs font-medium text-neutral-100 truncate")
                            .children(hnd.title),
                          ValueChip(h, { value: `depth ${hnd.depth}/3`, named: true }),
                          ValueChip(h, {
                            value: hnd.tainted ? "tainted" : "clean",
                            named: true
                          })
                        ),
                        h.div.class("text-[11px] text-neutral-400 truncate").children(
                          `${hnd.fromOperatorId} -> ${hnd.toOperatorId} · Promise ${hnd.correlationPromiseId}`
                        )
                      ),
                      hnd.status !== "completed" && props.canManage
                        ? Button(h, {
                            color: "secondary",
                            variant: "outline",
                            size: "xs",
                            disabled: props.busy,
                            onClick: TeamOperatorsPanelMessage.ClickedCompleteHandoff({
                              handoffId: hnd.handoffId
                            }),
                            children: "Complete"
                          })
                        : null
                    )
                )
              )
            : null
        )

    return h.div
      .class("flex flex-col gap-4")
      .attrs({ "data-testid": "team-operators-panel" })
      .children(
        h.div.class("flex items-center justify-between gap-2").children(
          SegmentedControl(h, {
            key: "operators-main-tab",
            ariaLabel: "Operators view",
            value: model.activeTab,
            onChange: (value) =>
              TeamOperatorsPanelMessage.SwitchedTab({
                tab: value === "hire" ? "hire" : "roster"
              }),
            options: [
              { value: "roster", label: "Roster & Promises" },
              { value: "hire", label: "Hire an Operator" }
            ]
          }),
          props.loading ? LoadingIndicator(h, { size: 16, label: "Loading operators" }) : null
        ),
        props.error
          ? SettingsNote(h, { text: props.error, tone: "alert", testId: "operators-error" })
          : null,
        props.notice
          ? SettingsNote(h, { text: props.notice, tone: "muted", testId: "operators-notice" })
          : null,
        model.activeTab === "hire" ? renderWizard() : renderRosterAndPromises()
      )
  }
})
