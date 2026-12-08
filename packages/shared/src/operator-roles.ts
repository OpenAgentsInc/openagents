import { Schema } from "effect"
import { SlackExecutionTarget } from "./slack-agent.ts"

export const MAX_OPERATOR_HANDOFF_DEPTH = 3

export const OperatorRoleTemplateId = Schema.Literals([
  "compute_infra",
  "product_engineering",
  "customer_success",
  "devrel_docs",
  "ai_spend",
  "procurement",
  "market_research",
  "recruiting",
  "aeo_growth",
  "finance_ar",
  "custom"
])
export type OperatorRoleTemplateId = typeof OperatorRoleTemplateId.Type

export const BUILTIN_OPERATOR_TEMPLATE_IDS = [
  "compute_infra",
  "product_engineering",
  "customer_success",
  "devrel_docs",
  "ai_spend",
  "procurement",
  "market_research",
  "recruiting",
  "aeo_growth",
  "finance_ar"
] as const satisfies ReadonlyArray<Exclude<OperatorRoleTemplateId, "custom">>

export const OperatorStatus = Schema.Literals([
  "onboarding",
  "active",
  "paused",
  "offboarded"
])
export type OperatorStatus = typeof OperatorStatus.Type

export const OperatorGoalStatus = Schema.Literals([
  "not_started",
  "in_progress",
  "blocked",
  "achieved",
  "superseded"
])
export type OperatorGoalStatus = typeof OperatorGoalStatus.Type

export const OperatorGoalPriority = Schema.Literals(["p0", "p1", "p2"])
export type OperatorGoalPriority = typeof OperatorGoalPriority.Type

export const OperatorFirstMonthGoal = Schema.Struct({
  goalId: Schema.String,
  title: Schema.String,
  successCriteria: Schema.String,
  priority: OperatorGoalPriority,
  status: OperatorGoalStatus,
  ownerHumanSlackUserId: Schema.optional(Schema.String),
  targetByMs: Schema.optional(Schema.Number),
  lastProgressSummary: Schema.optional(Schema.String),
  updatedMs: Schema.Number
})
export type OperatorFirstMonthGoal = typeof OperatorFirstMonthGoal.Type

export const StakeholderPreferenceNode = Schema.Struct({
  stakeholderId: Schema.String,
  accountId: Schema.optional(Schema.String),
  slackUserId: Schema.optional(Schema.String),
  email: Schema.optional(Schema.String),
  displayName: Schema.String,
  orgRole: Schema.String,
  ownedDomains: Schema.Array(Schema.String),
  communicationStyleNotes: Schema.Array(Schema.String),
  reviewAuthorityDomains: Schema.Array(Schema.String),
  updatedMs: Schema.Number
})
export type StakeholderPreferenceNode = typeof StakeholderPreferenceNode.Type

export const OperatorInboxInboundPolicy = Schema.Literals([
  "team_domain_only",
  "allowlisted_domains",
  "any_verified_spf_dkim"
])
export type OperatorInboxInboundPolicy = typeof OperatorInboxInboundPolicy.Type

export const OperatorInboxOutboundPolicy = Schema.Literals([
  "internal_only",
  "approval_for_external",
  "allowlisted_external"
])
export type OperatorInboxOutboundPolicy = typeof OperatorInboxOutboundPolicy.Type

export const OperatorInboxConfig = Schema.Struct({
  enabled: Schema.Boolean,
  emailAddress: Schema.String,
  displayName: Schema.String,
  allowedInboundPolicy: OperatorInboxInboundPolicy,
  allowedOutboundPolicy: OperatorInboxOutboundPolicy,
  allowlistedDomains: Schema.Array(Schema.String),
  autoThreadToSlackChannelId: Schema.optional(Schema.String)
})
export type OperatorInboxConfig = typeof OperatorInboxConfig.Type

export const OperatorDelegationRoute = Schema.Struct({
  routeId: Schema.String,
  targetOperatorId: Schema.String,
  triggerSummary: Schema.String,
  allowedTaskKinds: Schema.Array(Schema.String),
  requireHumanReviewBeforeDispatch: Schema.Boolean
})
export type OperatorDelegationRoute = typeof OperatorDelegationRoute.Type

export const OperatorRoleSpec = Schema.Struct({
  operatorId: Schema.String, // prefix: "opr_"
  teamId: Schema.String,
  managedAgentId: Schema.String, // prefix: "agent_"
  templateId: OperatorRoleTemplateId,
  displayName: Schema.String,
  roleTitle: Schema.String,
  mission: Schema.String,
  jobDescriptionMarkdown: Schema.String,
  firstMonthGoals: Schema.Array(OperatorFirstMonthGoal),
  stakeholderMap: Schema.Array(StakeholderPreferenceNode),
  boundProjectIds: Schema.Array(Schema.String),
  ownedSlackChannelIds: Schema.Array(Schema.String),
  inbox: Schema.NullOr(OperatorInboxConfig),
  delegationRoutes: Schema.Array(OperatorDelegationRoute),
  executionTarget: SlackExecutionTarget,
  baseModel: Schema.String,
  companyLoraAdapterId: Schema.NullOr(Schema.String),
  companyLoraSha256: Schema.NullOr(Schema.String),
  ambientInterjectThreshold: Schema.Number,
  monthlyBudgetUsdMicros: Schema.Number,
  spentMonthUsdMicros: Schema.Number,
  status: OperatorStatus,
  hiredByAccountId: Schema.String,
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})
export type OperatorRoleSpec = typeof OperatorRoleSpec.Type

export const PromiseStatus = Schema.Literals([
  "open",
  "waiting_on_human",
  "waiting_on_operator",
  "waiting_on_external",
  "verified_done",
  "cancelled",
  "missed"
])
export type PromiseStatus = typeof PromiseStatus.Type

export const PromiseSourceSurface = Schema.Literals([
  "slack",
  "email",
  "web",
  "github",
  "linear",
  "ambient_triage"
])
export type PromiseSourceSurface = typeof PromiseSourceSurface.Type

export const OperatorPromiseRecord = Schema.Struct({
  promiseId: Schema.String, // prefix: "prm_"
  operatorId: Schema.String,
  teamId: Schema.String,
  title: Schema.String,
  outcomeDefinition: Schema.String,
  verificationSpec: Schema.optional(Schema.String),
  sourceSurface: PromiseSourceSurface,
  sourceThreadRef: Schema.String,
  promisedToLabel: Schema.String,
  blockingHumanSlackUserId: Schema.optional(Schema.String),
  linkedWorkItemId: Schema.optional(Schema.String),
  linkedSessionId: Schema.optional(Schema.String),
  status: PromiseStatus,
  dueAtMs: Schema.Number,
  nextFollowUpAtMs: Schema.Number,
  followUpCount: Schema.Number,
  maxFollowUps: Schema.Number,
  closedEvidenceRef: Schema.optional(Schema.String),
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})
export type OperatorPromiseRecord = typeof OperatorPromiseRecord.Type

export const OperatorHandoffStatus = Schema.Literals([
  "dispatched",
  "awaiting_human_approval",
  "accepted",
  "completed",
  "rejected"
])
export type OperatorHandoffStatus = typeof OperatorHandoffStatus.Type

export const OperatorHandoffEnvelope = Schema.Struct({
  handoffId: Schema.String, // prefix: "hnd_"
  fromOperatorId: Schema.String,
  toOperatorId: Schema.String,
  teamId: Schema.String,
  depth: Schema.Number,
  ancestryIds: Schema.Array(Schema.String),
  correlationPromiseId: Schema.String,
  title: Schema.String,
  evidenceLinks: Schema.Array(Schema.String),
  scopedProblemStatement: Schema.String,
  acceptanceCriteria: Schema.Array(Schema.String),
  tainted: Schema.Boolean,
  status: OperatorHandoffStatus,
  closedEvidenceRef: Schema.optional(Schema.String),
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})
export type OperatorHandoffEnvelope = typeof OperatorHandoffEnvelope.Type

export const EmailAuthCheckStatus = Schema.Literals(["pass", "fail", "none", "temperror"])
export type EmailAuthCheckStatus = typeof EmailAuthCheckStatus.Type

export const OperatorInboxMessageRecord = Schema.Struct({
  messageId: Schema.String, // prefix: "oim_"
  rfcMessageId: Schema.String,
  operatorId: Schema.String,
  teamId: Schema.String,
  direction: Schema.Literals(["inbound", "outbound"]),
  fromAddress: Schema.String,
  toAddresses: Schema.Array(Schema.String),
  ccAddresses: Schema.Array(Schema.String),
  subject: Schema.String,
  textBody: Schema.String,
  inReplyTo: Schema.optional(Schema.String),
  references: Schema.Array(Schema.String),
  linkedSessionId: Schema.String, // prefix: "sesn_"
  spfResult: EmailAuthCheckStatus,
  dkimResult: EmailAuthCheckStatus,
  tainted: Schema.Boolean,
  deliveryMode: Schema.optional(Schema.Literals(["live", "dry_run", "pending_approval"])),
  providerMessageId: Schema.optional(Schema.NullOr(Schema.String)),
  createdMs: Schema.Number
})
export type OperatorInboxMessageRecord = typeof OperatorInboxMessageRecord.Type

export const OperatorOutboundApprovalStatus = Schema.Literals([
  "pending",
  "approved_sent",
  "rejected"
])
export type OperatorOutboundApprovalStatus = typeof OperatorOutboundApprovalStatus.Type

export const OperatorOutboundApprovalRecord = Schema.Struct({
  approvalId: Schema.String, // prefix: "oap_"
  operatorId: Schema.String,
  teamId: Schema.String,
  toAddresses: Schema.Array(Schema.String),
  ccAddresses: Schema.Array(Schema.String),
  subject: Schema.String,
  textBody: Schema.String,
  inReplyTo: Schema.optional(Schema.String),
  references: Schema.Array(Schema.String),
  attachmentNames: Schema.Array(Schema.String),
  reason: Schema.String,
  status: OperatorOutboundApprovalStatus,
  editedByHuman: Schema.Boolean,
  sentMessageId: Schema.optional(Schema.String),
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})
export type OperatorOutboundApprovalRecord = typeof OperatorOutboundApprovalRecord.Type

export const OperatorTemplateStarterGoal = Schema.Struct({
  title: Schema.String,
  successCriteria: Schema.String,
  priority: OperatorGoalPriority
})
export type OperatorTemplateStarterGoal = typeof OperatorTemplateStarterGoal.Type

export const OperatorRoleTemplate = Schema.Struct({
  templateId: OperatorRoleTemplateId,
  defaultDisplayName: Schema.String,
  defaultRoleTitle: Schema.String,
  defaultSlug: Schema.String,
  defaultMission: Schema.String,
  defaultJobDescriptionMarkdown: Schema.String,
  starterGoals: Schema.Array(OperatorTemplateStarterGoal),
  defaultExecutionTarget: SlackExecutionTarget,
  defaultBaseModel: Schema.String,
  defaultToolingSummary: Schema.String,
  mandatoryHumanApprovalGates: Schema.Array(Schema.String),
  defaultMonthlyBudgetUsdMicros: Schema.Number,
  defaultAmbientThreshold: Schema.Number
})
export type OperatorRoleTemplate = typeof OperatorRoleTemplate.Type

export const DEFAULT_OPERATOR_AMBIENT_THRESHOLD = 0.78
export const DEFAULT_PROMISE_MAX_FOLLOW_UPS = 3
export const PROMISE_BACKOFF_DELAYS_MS = [
  4 * 60 * 60 * 1_000,
  24 * 60 * 60 * 1_000,
  72 * 60 * 60 * 1_000
] as const

export const OPERATOR_ROLE_TEMPLATES: ReadonlyArray<OperatorRoleTemplate> = [
  {
    templateId: "compute_infra",
    defaultDisplayName: "Atlas (Compute & Infra Operator)",
    defaultRoleTitle: "Compute & Infrastructure Operator",
    defaultSlug: "compute-infra",
    defaultMission:
      "Eliminate idle GPU and cloud spend and keep infrastructure healthy without slowing engineering.",
    defaultJobDescriptionMarkdown:
      "Continuously monitors cloud/GPU cluster utilization, billing alerts, and infrastructure repos. Surfaces idle capacity and waste with actionable verification receipts; always requires human sign-off before destructive teardown.",
    starterGoals: [
      {
        title: "Map all active cloud and GPU clusters",
        successCriteria: "Complete inventory of active clusters, owners, and hourly USD burn.",
        priority: "p0"
      },
      {
        title: "Identify idle nodes running >24h",
        successCriteria: "Flag every GPU/compute node under 5% utilization for >24h with owner attribution.",
        priority: "p0"
      },
      {
        title: "Cut monthly compute waste by >=15%",
        successCriteria: "Verified billing delta >=15% lower with zero unplanned engineering downtime.",
        priority: "p1"
      }
    ],
    defaultExecutionTarget: "self_hosted_agent_q",
    defaultBaseModel: "psionic/qwen4-35b-a3b",
    defaultToolingSummary: "Cloud billing APIs, Pylon telemetry, GitHub infra repos",
    mandatoryHumanApprovalGates: [
      "Destructive termination or instance shutdown (GPU teardown requires human sign-off)"
    ],
    defaultMonthlyBudgetUsdMicros: 50_000_000,
    defaultAmbientThreshold: DEFAULT_OPERATOR_AMBIENT_THRESHOLD
  },
  {
    templateId: "product_engineering",
    defaultDisplayName: "Forge (Product Engineering Operator)",
    defaultRoleTitle: "Product Engineering Operator",
    defaultSlug: "product-eng",
    defaultMission:
      "Turn triaged bugs and user friction into verified pull requests and shipped releases.",
    defaultJobDescriptionMarkdown:
      "Owns bug triage, worktree fixes, CI health, and code-upkeep PRs via OpenAgentsEngine and AutonomousOrchestrator. Hands off verified diffs for review and never deploys breaking migrations without explicit sign-off.",
    starterGoals: [
      {
        title: "Learn repository architecture and CI gates",
        successCriteria: "Indexed repo layout, verification scripts, and domain owners in stakeholder map.",
        priority: "p0"
      },
      {
        title: "Auto-fix low-risk triaged bugs in isolated worktrees",
        successCriteria: "Deliver >=5 verified PRs with passing typecheck and tests in first month.",
        priority: "p0"
      },
      {
        title: "Maintain green main branch CI",
        successCriteria: "Triage broken checks within 15 minutes with root-cause receipt.",
        priority: "p1"
      }
    ],
    defaultExecutionTarget: "self_hosted_agent_q",
    defaultBaseModel: "psionic/qwen4-35b-a3b",
    defaultToolingSummary: "OpenAgentsEngine, AutonomousOrchestrator, GitHub, Linear, CI",
    mandatoryHumanApprovalGates: [
      "Production deploy or breaking database schema migrations"
    ],
    defaultMonthlyBudgetUsdMicros: 75_000_000,
    defaultAmbientThreshold: DEFAULT_OPERATOR_AMBIENT_THRESHOLD
  },
  {
    templateId: "customer_success",
    defaultDisplayName: "Nova (Customer Success Operator)",
    defaultRoleTitle: "Customer Success Operator",
    defaultSlug: "customer-success",
    defaultMission:
      "Grow net retention by unblocking onboarding and flagging at-risk accounts early.",
    defaultJobDescriptionMarkdown:
      "Monitors shared customer channels, role email inbox, and usage telemetry. Unblocks setup questions quickly, scopes verified product friction into handoffs for Product Engineering, and escalates churn signals early.",
    starterGoals: [
      {
        title: "Learn product flows and top 25 accounts",
        successCriteria: "Document key contacts, onboarding status, and risks for top 25 customers.",
        priority: "p0"
      },
      {
        title: "Answer setup questions in shared channels",
        successCriteria: "Resolve or route onboarding blockers within 30 minutes with grounded references.",
        priority: "p0"
      },
      {
        title: "Scope product fixes for Engineering and flag churn risk",
        successCriteria: "Submit structured handoff envelopes with evidence links for recurring friction.",
        priority: "p1"
      }
    ],
    defaultExecutionTarget: "cloud",
    defaultBaseModel: "gemini-4-neon",
    defaultToolingSummary: "Shared Slack Connect channels, role email, billing/usage analytics, support tickets",
    mandatoryHumanApprovalGates: [
      "Any external refund/credit above threshold or contractual promise"
    ],
    defaultMonthlyBudgetUsdMicros: 50_000_000,
    defaultAmbientThreshold: DEFAULT_OPERATOR_AMBIENT_THRESHOLD
  },
  {
    templateId: "devrel_docs",
    defaultDisplayName: "Quill (DevRel & Docs Operator)",
    defaultRoleTitle: "DevRel & Documentation Operator",
    defaultSlug: "devrel-docs",
    defaultMission:
      "Keep documentation, examples, and changelogs 100% synced with shipped code.",
    defaultJobDescriptionMarkdown:
      "Tracks merged pull requests and API surface changes, opens verified documentation PRs within 24 hours, and repairs broken quickstarts before developers hit stale instructions.",
    starterGoals: [
      {
        title: "Track merged PRs weekly for doc impact",
        successCriteria: "Audit every user-facing PR merged to main and log required doc updates.",
        priority: "p0"
      },
      {
        title: "Open verified doc PRs within 24h",
        successCriteria: "All doc PRs pass check-books and workspace verification cleanly.",
        priority: "p0"
      },
      {
        title: "Fix broken quickstarts and examples",
        successCriteria: "Zero broken links or outdated CLI commands in top 10 quickstart docs.",
        priority: "p1"
      }
    ],
    defaultExecutionTarget: "self_hosted_agent_q",
    defaultBaseModel: "psionic/inkling-2-small",
    defaultToolingSummary: "GitHub webhooks, scripts/check-books.sh, web docs",
    mandatoryHumanApprovalGates: [
      "Public changelog publication"
    ],
    defaultMonthlyBudgetUsdMicros: 35_000_000,
    defaultAmbientThreshold: DEFAULT_OPERATOR_AMBIENT_THRESHOLD
  },
  {
    templateId: "ai_spend",
    defaultDisplayName: "Prism (AI Spend & Routing Operator)",
    defaultRoleTitle: "AI Spend & Model Routing Operator",
    defaultSlug: "ai-spend",
    defaultMission:
      "Maximize quality-per-dollar across models by benchmarking cheaper and local alternatives.",
    defaultJobDescriptionMarkdown:
      "Audits token spend by route, runs shadow evaluations comparing local Psionic models (Inkling 2 / Qwen4) against frontier cloud APIs, and recommends safe routing shifts backed by empirical eval scorecards.",
    starterGoals: [
      {
        title: "Audit token spend by route and workflow",
        successCriteria: "Break down 100% of monthly LLM USD spend by endpoint and task class.",
        priority: "p0"
      },
      {
        title: "Run shadow evals of local Psionic models vs frontier APIs",
        successCriteria: "Produce quality/cost Pareto report across top 5 high-spend prompts.",
        priority: "p0"
      },
      {
        title: "Cut monthly AI inference bill by >=20%",
        successCriteria: "Verified >=20% spend reduction with zero regression on task eval gates.",
        priority: "p1"
      }
    ],
    defaultExecutionTarget: "self_hosted_agent_q",
    defaultBaseModel: "psionic/inkling-2-small",
    defaultToolingSummary: "Inference telemetry, evals/, Psionic local benchmarks",
    mandatoryHumanApprovalGates: [
      "Switching default production model routing"
    ],
    defaultMonthlyBudgetUsdMicros: 40_000_000,
    defaultAmbientThreshold: DEFAULT_OPERATOR_AMBIENT_THRESHOLD
  },
  {
    templateId: "procurement",
    defaultDisplayName: "Ledger (Procurement & SaaS Operator)",
    defaultRoleTitle: "Procurement & SaaS Renewal Operator",
    defaultSlug: "procurement",
    defaultMission:
      "Catch upcoming SaaS renewals early and eliminate unused seats.",
    defaultJobDescriptionMarkdown:
      "Maintains the team's SaaS contract calendar, audits seat utilization 45 days ahead of renewal windows, and drafts data-backed negotiation briefs for human decision makers.",
    starterGoals: [
      {
        title: "Inventory SaaS contracts and renewal dates",
        successCriteria: "Single source of truth covering vendor, annual USD cost, owner, and notice window.",
        priority: "p0"
      },
      {
        title: "Audit seat utilization 45d before renewal",
        successCriteria: "Deliver unused-seat reclamation list 45 days prior to every auto-renewal.",
        priority: "p0"
      },
      {
        title: "Draft vendor negotiation briefs",
        successCriteria: "Provide benchmarked renewal options and savings targets before owner sign-off.",
        priority: "p1"
      }
    ],
    defaultExecutionTarget: "cloud",
    defaultBaseModel: "gemini-4-neon",
    defaultToolingSummary: "Role email, accounting/spend connectors, Slack #ops",
    mandatoryHumanApprovalGates: [
      "Executing vendor cancellation or signing any renewal contract"
    ],
    defaultMonthlyBudgetUsdMicros: 30_000_000,
    defaultAmbientThreshold: DEFAULT_OPERATOR_AMBIENT_THRESHOLD
  },
  {
    templateId: "market_research",
    defaultDisplayName: "Beacon (Market Research Operator)",
    defaultRoleTitle: "Market & Competitive Research Operator",
    defaultSlug: "market-research",
    defaultMission:
      "Surface competitor pricing, launch, and positioning changes before deals are lost.",
    defaultJobDescriptionMarkdown:
      "Tracks key competitors weekly, keeps grounded battlecards current in TeamDocStore, and alerts sales and product channels when material pricing or capability shifts occur.",
    starterGoals: [
      {
        title: "Track top 10 competitors weekly",
        successCriteria: "Weekly structured diff of pricing pages, docs, changelogs, and announcements.",
        priority: "p0"
      },
      {
        title: "Maintain grounded battlecards in TeamDocStore",
        successCriteria: "Cited, up-to-date comparison notes for every primary competitor.",
        priority: "p1"
      },
      {
        title: "Alert #sales on material pricing shifts",
        successCriteria: "Post concise, source-linked impact brief within 24 hours of a pricing shift.",
        priority: "p1"
      }
    ],
    defaultExecutionTarget: "cloud",
    defaultBaseModel: "gemini-4-neon",
    defaultToolingSummary: "UrlReaderService, TeamDocStore, CRM/Slack",
    mandatoryHumanApprovalGates: [
      "Publishing public competitive claims"
    ],
    defaultMonthlyBudgetUsdMicros: 35_000_000,
    defaultAmbientThreshold: DEFAULT_OPERATOR_AMBIENT_THRESHOLD
  },
  {
    templateId: "recruiting",
    defaultDisplayName: "Relay (Recruiting Coordinator Operator)",
    defaultRoleTitle: "Recruiting Operations Operator",
    defaultSlug: "recruiting",
    defaultMission:
      "Keep top candidates moving fast with zero dropped scheduling or feedback loops.",
    defaultJobDescriptionMarkdown:
      "Tracks open requisitions and stage SLAs, nudges interviewers with missing scorecards, and drafts candidate coordination emails. Strictly respects human-in-the-loop authority on all hiring, rejection, and offer decisions.",
    starterGoals: [
      {
        title: "Track open reqs and SLA bottlenecks",
        successCriteria: "Surface any active candidate stalled >48h without a next step.",
        priority: "p0"
      },
      {
        title: "Nudge interviewers with missing scorecards",
        successCriteria: "Collect >=95% of interview scorecards within 24h of interview completion.",
        priority: "p0"
      },
      {
        title: "Draft timely candidate coordination comms",
        successCriteria: "Prepare accurate scheduling and follow-up drafts for recruiter sign-off.",
        priority: "p1"
      }
    ],
    defaultExecutionTarget: "cloud",
    defaultBaseModel: "gemini-4-neon",
    defaultToolingSummary: "ATS connector, calendar, role email",
    mandatoryHumanApprovalGates: [
      "Strict AUP: Human review required before any hiring, rejection, compensation, or offer decision"
    ],
    defaultMonthlyBudgetUsdMicros: 35_000_000,
    defaultAmbientThreshold: DEFAULT_OPERATOR_AMBIENT_THRESHOLD
  },
  {
    templateId: "aeo_growth",
    defaultDisplayName: "Signal (AEO & Growth Operator)",
    defaultRoleTitle: "AEO & Technical Growth Operator",
    defaultSlug: "aeo-growth",
    defaultMission:
      "Ship accurate, verified comparison and technical pages before AI search recommends competitors.",
    defaultJobDescriptionMarkdown:
      "Audits buyer queries across AI search engines, drafts grounded technical comparison docs backed by repo evidence, and tracks citation share without unverified marketing fluff.",
    starterGoals: [
      {
        title: "Audit top 25 buyer queries across AI engines",
        successCriteria: "Baseline citation share and factual gaps across 25 core buyer prompts.",
        priority: "p0"
      },
      {
        title: "Draft grounded technical comparison docs",
        successCriteria: "Ship >=4 verified, source-cited technical guides in TeamDocStore / web PRs.",
        priority: "p0"
      },
      {
        title: "Track weekly citation share movement",
        successCriteria: "Publish concise weekly trend report tied to shipped pages.",
        priority: "p1"
      }
    ],
    defaultExecutionTarget: "self_hosted_agent_q",
    defaultBaseModel: "psionic/inkling-2-small",
    defaultToolingSummary: "Web search, TeamDocStore, GitHub web PRs",
    mandatoryHumanApprovalGates: [
      "Publishing public marketing pages"
    ],
    defaultMonthlyBudgetUsdMicros: 40_000_000,
    defaultAmbientThreshold: DEFAULT_OPERATOR_AMBIENT_THRESHOLD
  },
  {
    templateId: "finance_ar",
    defaultDisplayName: "Vault (Finance & AR Operator)",
    defaultRoleTitle: "Finance & Accounts Receivable Operator",
    defaultSlug: "finance-ar",
    defaultMission:
      "Protect cash flow by tracking overdue invoices and reconciliation anomalies.",
    defaultJobDescriptionMarkdown:
      "Monitors AR aging daily, flags billing discrepancies early, and drafts polite overdue invoice reminders for finance owner review. Never sends external dunning notices or issues refunds without human approval.",
    starterGoals: [
      {
        title: "Monitor AR aging daily",
        successCriteria: "Daily reconciliation of overdue invoices (>7d, >30d, >60d) in USD.",
        priority: "p0"
      },
      {
        title: "Draft polite overdue invoice reminders",
        successCriteria: "Queue accurate, account-context-aware reminder drafts for owner approval.",
        priority: "p0"
      },
      {
        title: "Flag billing and usage discrepancies early",
        successCriteria: "Catch credit or invoice mismatches before monthly close.",
        priority: "p1"
      }
    ],
    defaultExecutionTarget: "cloud",
    defaultBaseModel: "gemini-4-neon",
    defaultToolingSummary: "Stripe/billing read-only + draft tools, role email",
    mandatoryHumanApprovalGates: [
      "Sending external dunning notices or issuing any refund or credit"
    ],
    defaultMonthlyBudgetUsdMicros: 35_000_000,
    defaultAmbientThreshold: DEFAULT_OPERATOR_AMBIENT_THRESHOLD
  }
]

export const getOperatorRoleTemplate = (
  templateId: OperatorRoleTemplateId
): OperatorRoleTemplate | undefined =>
  OPERATOR_ROLE_TEMPLATES.find((t) => t.templateId === templateId)

export const instantiateStarterGoalsFromTemplate = (
  template: OperatorRoleTemplate,
  nowMs: number,
  idPrefix = "goal"
): ReadonlyArray<OperatorFirstMonthGoal> =>
  template.starterGoals.map((goal, idx) => ({
    goalId: `${idPrefix}_${idx + 1}`,
    title: goal.title,
    successCriteria: goal.successCriteria,
    priority: goal.priority,
    status: "not_started",
    updatedMs: nowMs
  }))

export const formatOperatorUsdMicros = (micros: number): string => {
  const safe = Number.isFinite(micros) ? Math.max(0, micros) : 0
  return `$${(safe / 1_000_000).toFixed(2)}`
}

// ---------------------------------------------------------------------------
// HTTP Request / Response Schemas for Operator Phase O1 Routes
// ---------------------------------------------------------------------------

export const HireOperatorRequest = Schema.Struct({
  templateId: OperatorRoleTemplateId,
  displayName: Schema.optional(Schema.String),
  roleTitle: Schema.optional(Schema.String),
  mission: Schema.optional(Schema.String),
  jobDescriptionMarkdown: Schema.optional(Schema.String),
  firstMonthGoals: Schema.optional(
    Schema.Array(
      Schema.Struct({
        title: Schema.String,
        successCriteria: Schema.String,
        priority: Schema.optional(OperatorGoalPriority),
        ownerHumanSlackUserId: Schema.optional(Schema.String),
        targetByMs: Schema.optional(Schema.Number)
      })
    )
  ),
  stakeholderMap: Schema.optional(Schema.Array(StakeholderPreferenceNode)),
  boundProjectIds: Schema.optional(Schema.Array(Schema.String)),
  ownedSlackChannelIds: Schema.optional(Schema.Array(Schema.String)),
  inbox: Schema.optional(Schema.NullOr(OperatorInboxConfig)),
  delegationRoutes: Schema.optional(Schema.Array(OperatorDelegationRoute)),
  executionTarget: Schema.optional(SlackExecutionTarget),
  baseModel: Schema.optional(Schema.String),
  ambientInterjectThreshold: Schema.optional(Schema.Number),
  monthlyBudgetUsdMicros: Schema.optional(Schema.Number),
  runOnboardingDiscovery: Schema.optional(Schema.Boolean)
})
export type HireOperatorRequest = typeof HireOperatorRequest.Type

export const UpdateOperatorRequest = Schema.Struct({
  displayName: Schema.optional(Schema.String),
  roleTitle: Schema.optional(Schema.String),
  mission: Schema.optional(Schema.String),
  jobDescriptionMarkdown: Schema.optional(Schema.String),
  firstMonthGoals: Schema.optional(Schema.Array(OperatorFirstMonthGoal)),
  stakeholderMap: Schema.optional(Schema.Array(StakeholderPreferenceNode)),
  boundProjectIds: Schema.optional(Schema.Array(Schema.String)),
  ownedSlackChannelIds: Schema.optional(Schema.Array(Schema.String)),
  inbox: Schema.optional(Schema.NullOr(OperatorInboxConfig)),
  delegationRoutes: Schema.optional(Schema.Array(OperatorDelegationRoute)),
  executionTarget: Schema.optional(SlackExecutionTarget),
  baseModel: Schema.optional(Schema.String),
  ambientInterjectThreshold: Schema.optional(Schema.Number),
  monthlyBudgetUsdMicros: Schema.optional(Schema.Number),
  status: Schema.optional(OperatorStatus)
})
export type UpdateOperatorRequest = typeof UpdateOperatorRequest.Type

export const CreateOperatorPromiseRequest = Schema.Struct({
  operatorId: Schema.String,
  title: Schema.String,
  outcomeDefinition: Schema.String,
  verificationSpec: Schema.optional(Schema.String),
  sourceSurface: PromiseSourceSurface,
  sourceThreadRef: Schema.String,
  promisedToLabel: Schema.String,
  blockingHumanSlackUserId: Schema.optional(Schema.String),
  linkedWorkItemId: Schema.optional(Schema.String),
  linkedSessionId: Schema.optional(Schema.String),
  status: Schema.optional(PromiseStatus),
  dueAtMs: Schema.Number,
  nextFollowUpAtMs: Schema.optional(Schema.Number),
  maxFollowUps: Schema.optional(Schema.Number)
})
export type CreateOperatorPromiseRequest = typeof CreateOperatorPromiseRequest.Type

export const VerifyOperatorPromiseRequest = Schema.Struct({
  closedEvidenceRef: Schema.String
})
export type VerifyOperatorPromiseRequest = typeof VerifyOperatorPromiseRequest.Type

export const SnoozeOperatorPromiseRequest = Schema.Struct({
  snoozeMs: Schema.Number
})
export type SnoozeOperatorPromiseRequest = typeof SnoozeOperatorPromiseRequest.Type

export const DispatchOperatorHandoffRequest = Schema.Struct({
  fromOperatorId: Schema.String,
  toOperatorId: Schema.String,
  title: Schema.String,
  evidenceLinks: Schema.Array(Schema.String),
  scopedProblemStatement: Schema.String,
  acceptanceCriteria: Schema.Array(Schema.String),
  tainted: Schema.Boolean,
  parentHandoffId: Schema.optional(Schema.String),
  ancestryIds: Schema.optional(Schema.Array(Schema.String)),
  depth: Schema.optional(Schema.Number),
  correlationPromiseId: Schema.optional(Schema.String)
})
export type DispatchOperatorHandoffRequest = typeof DispatchOperatorHandoffRequest.Type

export const CompleteOperatorHandoffRequest = Schema.Struct({
  closedEvidenceRef: Schema.String
})
export type CompleteOperatorHandoffRequest = typeof CompleteOperatorHandoffRequest.Type

export const SendOperatorEmailRequest = Schema.Struct({
  toAddresses: Schema.Array(Schema.String),
  ccAddresses: Schema.optional(Schema.Array(Schema.String)),
  subject: Schema.String,
  textBody: Schema.String,
  inReplyTo: Schema.optional(Schema.String),
  references: Schema.optional(Schema.Array(Schema.String)),
  attachmentNames: Schema.optional(Schema.Array(Schema.String))
})
export type SendOperatorEmailRequest = typeof SendOperatorEmailRequest.Type

export const ApproveOperatorEmailRequest = Schema.Struct({
  subject: Schema.optional(Schema.String),
  textBody: Schema.optional(Schema.String),
  toAddresses: Schema.optional(Schema.Array(Schema.String))
})
export type ApproveOperatorEmailRequest = typeof ApproveOperatorEmailRequest.Type

export const InboundOperatorEmailWebhookPayload = Schema.Struct({
  messageId: Schema.String,
  from: Schema.String,
  to: Schema.Array(Schema.String),
  cc: Schema.optional(Schema.Array(Schema.String)),
  subject: Schema.String,
  text: Schema.String,
  inReplyTo: Schema.optional(Schema.String),
  references: Schema.optional(Schema.Array(Schema.String)),
  spf: Schema.optional(EmailAuthCheckStatus),
  dkim: Schema.optional(EmailAuthCheckStatus)
})
export type InboundOperatorEmailWebhookPayload = typeof InboundOperatorEmailWebhookPayload.Type

export const OperatorDiscoveryResult = Schema.Struct({
  operatorId: Schema.String,
  teamId: Schema.String,
  introPlanMarkdown: Schema.String,
  discoveredStakeholders: Schema.Array(StakeholderPreferenceNode),
  createdPromiseIds: Schema.Array(Schema.String),
  completedAtMs: Schema.Number
})
export type OperatorDiscoveryResult = typeof OperatorDiscoveryResult.Type

export const TeamOperatorsOverviewResponse = Schema.Struct({
  teamId: Schema.String,
  operators: Schema.Array(OperatorRoleSpec),
  promises: Schema.Array(OperatorPromiseRecord),
  handoffs: Schema.Array(OperatorHandoffEnvelope),
  templates: Schema.Array(OperatorRoleTemplate)
})
export type TeamOperatorsOverviewResponse = typeof TeamOperatorsOverviewResponse.Type

export class OperatorRoleError extends Schema.TaggedError<OperatorRoleError>()(
  "OperatorRoleError",
  {
    code: Schema.Literals([
      "not_found",
      "budget_exceeded",
      "handoff_depth_exceeded",
      "handoff_cycle_detected",
      "personal_oauth_forbidden",
      "tainted_write_requires_approval",
      "invalid_payload",
      "forbidden"
    ]),
    status: Schema.Number,
    message: Schema.String
  }
) {}

export class OperatorInboxError extends Schema.TaggedError<OperatorInboxError>()(
  "OperatorInboxError",
  {
    code: Schema.Literals([
      "not_found",
      "invalid_webhook_signature",
      "spf_dkim_failed",
      "inbound_policy_denied",
      "duplicate_message_id",
      "outbound_approval_required",
      "outbound_external_forbidden",
      "resend_delivery_failed",
      "invalid_payload"
    ]),
    status: Schema.Number,
    message: Schema.String
  }
) {}
