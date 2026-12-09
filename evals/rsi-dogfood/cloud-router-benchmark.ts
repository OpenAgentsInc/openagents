/**
 * OpenAgents RSI Launch Phase L3 (`#14620`) — Loop 1 (`rsi:cloud-router-reanchor`, `D2`):
 * 64-Turn Episode 289 Cloud Router Benchmark (`Dev / Confirm / Vault`) & Decision Policy Builder.
 */
import {
  buildDefaultPluginToolSpec,
  computePluginCompiledArtifactId,
  computePluginSignatureDigest,
  evaluatePluginQuarantineGate,
  SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID,
  type Episode289CapabilityRoute,
  type SynthesizedPluginManifestV1
} from "../../packages/shared/src/test-time-capabilities.ts"
import {
  ROUTER_CAPABILITY_SURE_SETTING,
  ROUTER_ENGINE_SURE_SETTING,
  ROUTER_STATION_SURE_SETTING
} from "../../apps/web/src/server/OpenAgentsCloudRouter.ts"
import type { ReAnchorDevExample } from "../../apps/web/src/server/rsiReanchorFitter.ts"

export const CLOUD_ROUTER_POLICY_FILENAME = "cloud-router-reanchor-policy.json" as const
export const CLOUD_ROUTER_DEV_EXAMPLES_FILENAME = "cloud-router-reanchor-dev.json" as const

export const buildInitialCloudRouterPolicyDoc = (capabilitySureProb = 0.5) => ({
  model_identity: "gemini-decision-1",
  prompt_spec:
    "Episode 289 One Router System One confidence cutoffs governing when door capability/station/engine choices override deterministic capability & station policies.",
  decision: {
    thresholds: {
      [ROUTER_CAPABILITY_SURE_SETTING]: capabilitySureProb,
      [ROUTER_STATION_SURE_SETTING]: 0.5,
      [ROUTER_ENGINE_SURE_SETTING]: 0.5
    }
  }
})

export const buildVerifiedLinearPluginFixture = (): SynthesizedPluginManifestV1 => {
  const evalCases = [
    {
      caseId: "pos_dev_linear",
      kind: "positive" as const,
      split: "dev" as const,
      description: "Creates one Linear ticket per meeting action item",
      input: { notes: "- [ ] Calibrate router\n- [ ] Ship L3", team: "ENG" },
      expectedMinItems: 2,
      forbidSideEffects: true
    },
    {
      caseId: "neg_dev_linear",
      kind: "negative" as const,
      split: "dev" as const,
      description: "Creates zero tickets when notes have no action items",
      input: { notes: "FYI standup moved to 10am", team: "ENG" },
      expectedOutput: { tickets: [], ticketCount: 0 },
      forbidSideEffects: true
    },
    {
      caseId: "bound_holdout_linear",
      kind: "boundary" as const,
      split: "holdout" as const,
      description: "Deduplicates repeated action items",
      input: { notes: "- [ ] Ship L3\n- [ ] Ship L3", team: "ENG" },
      expectedOutput: { tickets: [{ title: "Ship L3", team: "ENG" }], ticketCount: 1 },
      forbidSideEffects: true
    }
  ]
  const base = {
    schema: SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID,
    pluginId: "meeting-notes-to-linear",
    version: "1.0.0",
    name: "Meeting Notes to Linear Tickets",
    description: "Turns meeting notes action items into Linear tickets.",
    triggerIntent: "Turn meeting notes into Linear tickets",
    triggerKeywords: ["meeting", "notes", "linear", "tickets", "action", "items"],
    examplePrompts: [
      "Turn my meeting notes into Linear tickets",
      "Convert standup notes action items into Linear tickets"
    ],
    inputSchema: { type: "object", required: ["notes"] },
    outputSchema: { type: "object", required: ["tickets"] },
    toolSpec: buildDefaultPluginToolSpec({ kind: "declarative_pipeline" }),
    evalCases,
    quarantineReceipt: null,
    registeredAtMs: 1_796_800_000_000
  }
  const unsigned: SynthesizedPluginManifestV1 = {
    ...base,
    signatureDigest: computePluginSignatureDigest(base),
    compiledArtifactId: computePluginCompiledArtifactId(base)
  }
  const receipt = evaluatePluginQuarantineGate({
    draft: unsigned,
    caseResults: evalCases.map((c) => ({
      caseId: c.caseId,
      kind: c.kind,
      split: c.split,
      description: c.description,
      passed: true,
      actualOutput: c.expectedOutput ?? { tickets: [{ title: "ok" }], ticketCount: 1 },
      ...(c.expectedOutput !== undefined ? { expectedOutput: c.expectedOutput } : {}),
      rejected: false,
      sideEffectsObserved: [],
      diff: null,
      error: null,
      durationMs: 1
    })),
    evaluatedAtMs: 1_796_800_000_000,
    receiptId: "qrec_dogfood_l3_linear"
  })
  return { ...unsigned, quarantineReceipt: receipt }
}

export interface CloudRouterBenchmarkTurn {
  readonly caseId: string
  readonly groupId: string
  readonly expectedRoute: Episode289CapabilityRoute
  readonly prompt: string
  readonly doorCapability: Episode289CapabilityRoute
  readonly doorCapabilityProb: number
  /** Ground-truth label for ReAnchor: should the router trust `doorCapability` at this probability? */
  readonly shouldTrustDoorCapability: boolean
}

const RAW_TURNS: ReadonlyArray<Omit<CloudRouterBenchmarkTurn, "caseId" | "shouldTrustDoorCapability">> = [
  // 1. knowledge_rag (8 turns)
  { groupId: "rag_arch", expectedRoute: "knowledge_rag", prompt: "Summarize the System One router architecture from our docs", doorCapability: "coder_repos", doorCapabilityProb: 0.36 },
  { groupId: "rag_enc", expectedRoute: "knowledge_rag", prompt: "How does OACI v1 confidential inference protect tenant prompts?", doorCapability: "knowledge_rag", doorCapabilityProb: 0.91 },
  { groupId: "rag_credits", expectedRoute: "knowledge_rag", prompt: "What is the $5.00 Cloud USD Credit account reserve floor?", doorCapability: "rsi_service", doorCapabilityProb: 0.38 },
  { groupId: "rag_linear", expectedRoute: "knowledge_rag", prompt: "What is Linear and how do teams structure cycles?", doorCapability: "knowledge_rag", doorCapabilityProb: 0.84 },
  { groupId: "rag_hybrid", expectedRoute: "knowledge_rag", prompt: "Compare Gated DeltaNet and QSA attention memory tradeoffs", doorCapability: "knowledge_rag", doorCapabilityProb: 0.82 },
  { groupId: "bound_rag_jira", expectedRoute: "knowledge_rag", prompt: "Explain from our architecture docs how Jira webhook signatures work when clients post events", doorCapability: "missing_capability", doorCapabilityProb: 0.56 },
  { groupId: "bound_rag_coax", expectedRoute: "knowledge_rag", prompt: "Summarize from our docs how coax package imports resolve vendor modules", doorCapability: "coder_repos", doorCapabilityProb: 0.58 },
  { groupId: "bound_rag_mcp", expectedRoute: "knowledge_rag", prompt: "Explain from our architecture docs how MCP 2026-07-28 OAuth resource metadata works", doorCapability: "pro_projects", doorCapabilityProb: 0.59 },

  // 2. coder_repos (8 turns)
  { groupId: "coder_ios", expectedRoute: "coder_repos", prompt: "Build the iOS app in Xcode and run unit tests", doorCapability: "eval_authoring", doorCapabilityProb: 0.34 },
  { groupId: "coder_ts", expectedRoute: "coder_repos", prompt: "Refactor packages/shared/src/rsi-service.ts and run vitest", doorCapability: "rsi_service", doorCapabilityProb: 0.41 },
  { groupId: "coder_git", expectedRoute: "coder_repos", prompt: "Rebase this branch onto origin/main and fix the failing typecheck", doorCapability: "coder_repos", doorCapabilityProb: 0.93 },
  { groupId: "sem_coder_repro", expectedRoute: "coder_repos", prompt: "Investigate why WebSocket heartbeats drop after 90 seconds under load", doorCapability: "coder_repos", doorCapabilityProb: 0.81 },
  { groupId: "sem_coder_mem", expectedRoute: "coder_repos", prompt: "Trace the SQLite WAL lock contention during concurrent session writes", doorCapability: "coder_repos", doorCapabilityProb: 0.79 },
  { groupId: "bound_coder_slack", expectedRoute: "coder_repos", prompt: "Fix the bug in apps/web/src/server/SlackEventProcessor.ts and run unit tests", doorCapability: "company_operator", doorCapabilityProb: 0.55 },
  { groupId: "bound_coder_eval", expectedRoute: "coder_repos", prompt: "Fix the TypeScript compile error in apps/web/src/server/EvalRunner.ts", doorCapability: "eval_authoring", doorCapabilityProb: 0.57 },
  { groupId: "bound_coder_router", expectedRoute: "coder_repos", prompt: "Fix the failing unit test in packages/shared/src/test-time-capabilities.test.ts", doorCapability: "rsi_service", doorCapabilityProb: 0.56 },

  // 3. pro_projects (8 turns)
  { groupId: "pro_surface", expectedRoute: "pro_projects", prompt: "Open the Pro project work graph and render /surface for Q4 deliverables", doorCapability: "knowledge_rag", doorCapabilityProb: 0.35 },
  { groupId: "pro_kanban", expectedRoute: "pro_projects", prompt: "Update the milestone board in our OpenAgents Pro project workspace", doorCapability: "coder_repos", doorCapabilityProb: 0.39 },
  { groupId: "pro_mcp_app", expectedRoute: "pro_projects", prompt: "Render an interactive /surface panel grouping blocked work items", doorCapability: "pro_projects", doorCapabilityProb: 0.92 },
  { groupId: "sem_pro_roadmap", expectedRoute: "pro_projects", prompt: "Organize Q1 launch dependencies across owners and target dates", doorCapability: "pro_projects", doorCapabilityProb: 0.80 },
  { groupId: "sem_pro_triage", expectedRoute: "pro_projects", prompt: "Group unowned launch deliverables into three milestone swimlanes", doorCapability: "pro_projects", doorCapabilityProb: 0.78 },
  { groupId: "bound_pro_repo", expectedRoute: "pro_projects", prompt: "Render /surface showing work item progress across our Pro project milestones", doorCapability: "coder_repos", doorCapabilityProb: 0.54 },
  { groupId: "bound_pro_board", expectedRoute: "pro_projects", prompt: "Create a work item on the deliverable board for security sign-off", doorCapability: "knowledge_rag", doorCapabilityProb: 0.59 },
  { groupId: "bound_pro_okr", expectedRoute: "pro_projects", prompt: "Open /surface and update the Pro project work graph for Q1 milestones", doorCapability: "company_operator", doorCapabilityProb: 0.57 },

  // 4. company_operator (8 turns)
  { groupId: "op_inbox", expectedRoute: "company_operator", prompt: "Have @OpenAgents triage the Slack channel operator inbox", doorCapability: "knowledge_rag", doorCapabilityProb: 0.33 },
  { groupId: "op_digest", expectedRoute: "company_operator", prompt: "Post the morning Slack digest for #customer-support escalations", doorCapability: "pro_projects", doorCapabilityProb: 0.37 },
  { groupId: "op_role", expectedRoute: "company_operator", prompt: "Configure our company-aligned operator silence rules for #incidents", doorCapability: "company_operator", doorCapabilityProb: 0.89 },
  { groupId: "sem_op_handoff", expectedRoute: "company_operator", prompt: "Draft a colleague-style reply for the #billing-help customer thread", doorCapability: "company_operator", doorCapabilityProb: 0.77 },
  { groupId: "bound_op_slack_rsi1", expectedRoute: "company_operator", prompt: "Ask @OpenAgents in Slack to run /rsi", doorCapability: "rsi_service", doorCapabilityProb: 0.60 },
  { groupId: "bound_op_slack_rsi2", expectedRoute: "company_operator", prompt: "In Slack #ops, tell @OpenAgents to post the /rsi scorecard", doorCapability: "rsi_service", doorCapabilityProb: 0.58 },
  { groupId: "bound_op_slack_pr", expectedRoute: "company_operator", prompt: "Ask @OpenAgents in the #release Slack channel to summarize open blockers", doorCapability: "coder_repos", doorCapabilityProb: 0.53 },
  { groupId: "bound_op_slack_triage", expectedRoute: "company_operator", prompt: "Have @OpenAgents triage the #support-escalations Slack channel inbox", doorCapability: "eval_authoring", doorCapabilityProb: 0.58 },

  // 5. eval_authoring (8 turns)
  { groupId: "eval_suite", expectedRoute: "eval_authoring", prompt: "Draft an eval suite with holdout split and grading rubric for customer triage", doorCapability: "company_operator", doorCapabilityProb: 0.36 },
  { groupId: "eval_bench", expectedRoute: "eval_authoring", prompt: "Create an eval harness with positive, negative, and boundary eval cases", doorCapability: "coder_repos", doorCapabilityProb: 0.42 },
  { groupId: "eval_rubric", expectedRoute: "eval_authoring", prompt: "Write evals and a grading rubric for SQL query generation accuracy", doorCapability: "eval_authoring", doorCapabilityProb: 0.91 },
  { groupId: "sem_eval_golden", expectedRoute: "eval_authoring", prompt: "Assemble 30 labeled prompt-response pairs to measure citation faithfulness", doorCapability: "eval_authoring", doorCapabilityProb: 0.78 },
  { groupId: "bound_eval_unit_rubric", expectedRoute: "eval_authoring", prompt: "Write a unit test rubric", doorCapability: "coder_repos", doorCapabilityProb: 0.59 },
  { groupId: "bound_eval_pr_rubric", expectedRoute: "eval_authoring", prompt: "Design a code-review rubric and holdout cases for PR grading", doorCapability: "coder_repos", doorCapabilityProb: 0.56 },
  { groupId: "bound_eval_judge", expectedRoute: "eval_authoring", prompt: "Author an LLM-as-judge rubric for TypeScript refactoring quality", doorCapability: "coder_repos", doorCapabilityProb: 0.61 },
  { groupId: "bound_eval_grading", expectedRoute: "eval_authoring", prompt: "Write a grading rubric and holdout cases for tool-call JSON validity", doorCapability: "coder_repos", doorCapabilityProb: 0.55 },

  // 6. rsi_service (8 turns)
  { groupId: "rsi_slash", expectedRoute: "rsi_service", prompt: "/rsi onboard --goal Improve checkout p95 latency", doorCapability: "coder_repos", doorCapabilityProb: 0.34 },
  { groupId: "rsi_calib", expectedRoute: "rsi_service", prompt: "Recursively self-improve our support triage benchmark with Day-Zero calibration and $25 cap", doorCapability: "eval_authoring", doorCapabilityProb: 0.40 },
  { groupId: "rsi_lora", expectedRoute: "rsi_service", prompt: "Run autonomous shifts with ReAnchor policy tuning and L-F LoRA auto-forge", doorCapability: "rsi_service", doorCapabilityProb: 0.94 },
  { groupId: "sem_rsi_overnight", expectedRoute: "rsi_service", prompt: "Keep improving checkout p95 latency overnight under a $20 monthly ceiling", doorCapability: "rsi_service", doorCapabilityProb: 0.83 },
  { groupId: "bound_rsi_eval_cap", expectedRoute: "rsi_service", prompt: "Set up continuous eval hillclimbing with a $30/mo cap", doorCapability: "eval_authoring", doorCapabilityProb: 0.57 },
  { groupId: "bound_rsi_opt_cap", expectedRoute: "rsi_service", prompt: "Configure continuous eval optimization with a $30/mo cap", doorCapability: "eval_authoring", doorCapabilityProb: 0.60 },
  { groupId: "bound_rsi_mcp_repo", expectedRoute: "rsi_service", prompt: "Call rsi_onboard and rsi_run_shift on repo acme/checkout", doorCapability: "coder_repos", doorCapabilityProb: 0.58 },
  { groupId: "bound_rsi_cli_start", expectedRoute: "rsi_service", prompt: "Run oa-pro rsi calibrate and oa-pro rsi start with a $10 cap", doorCapability: "coder_repos", doorCapabilityProb: 0.59 },

  // 7. registered_plugin (8 turns matching verified `meeting-notes-to-linear` plugin)
  { groupId: "plug_exact", expectedRoute: "registered_plugin", prompt: "Turn my meeting notes into Linear tickets", doorCapability: "registered_plugin", doorCapabilityProb: 0.96 },
  { groupId: "plug_standup", expectedRoute: "registered_plugin", prompt: "Convert standup notes action items into Linear tickets", doorCapability: "registered_plugin", doorCapabilityProb: 0.94 },
  { groupId: "plug_weekly", expectedRoute: "registered_plugin", prompt: "Convert our weekly meeting notes into Linear tickets please", doorCapability: "registered_plugin", doorCapabilityProb: 0.92 },
  { groupId: "plug_retro", expectedRoute: "registered_plugin", prompt: "Extract action items from retro meeting notes into Linear tickets", doorCapability: "registered_plugin", doorCapabilityProb: 0.89 },
  { groupId: "plug_sync", expectedRoute: "registered_plugin", prompt: "Turn product sync meeting notes into Linear tickets for ENG", doorCapability: "registered_plugin", doorCapabilityProb: 0.86 },
  { groupId: "plug_triage", expectedRoute: "registered_plugin", prompt: "Create Linear tickets from today's architecture meeting notes", doorCapability: "registered_plugin", doorCapabilityProb: 0.85 },
  { groupId: "plug_planning", expectedRoute: "registered_plugin", prompt: "Turn sprint planning meeting notes into Linear tickets", doorCapability: "registered_plugin", doorCapabilityProb: 0.87 },
  { groupId: "plug_roadmap", expectedRoute: "registered_plugin", prompt: "Turn our Q1 planning meeting notes into Linear tickets", doorCapability: "registered_plugin", doorCapabilityProb: 0.90 },

  // 8. missing_capability (8 turns: uncovered external SaaS workflows triggering synthesis)
  { groupId: "miss_zendesk", expectedRoute: "missing_capability", prompt: "Sync escalated Zendesk tickets into Notion database rows", doorCapability: "company_operator", doorCapabilityProb: 0.35 },
  { groupId: "miss_hubspot", expectedRoute: "missing_capability", prompt: "Convert closed-won HubSpot deals into QuickBooks invoices", doorCapability: "pro_projects", doorCapabilityProb: 0.43 },
  { groupId: "miss_pagerduty", expectedRoute: "missing_capability", prompt: "Build a plugin for exporting PagerDuty incidents into Confluence postmortems", doorCapability: "missing_capability", doorCapabilityProb: 0.95 },
  { groupId: "sem_miss_custom", expectedRoute: "missing_capability", prompt: "Automate pushing signed DocuSign contracts into our archival bucket", doorCapability: "missing_capability", doorCapabilityProb: 0.81 },
  { groupId: "sem_miss_iban", expectedRoute: "missing_capability", prompt: "Validate SEPA wire CSV batches against IBAN checksum rules before upload", doorCapability: "missing_capability", doorCapabilityProb: 0.79 },
  { groupId: "bound_miss_figma", expectedRoute: "missing_capability", prompt: "Export Figma component tokens into Jira design-review tickets", doorCapability: "coder_repos", doorCapabilityProb: 0.55 },
  { groupId: "bound_miss_sheets", expectedRoute: "missing_capability", prompt: "Import Stripe invoices into Google Sheets monthly ledger tabs", doorCapability: "knowledge_rag", doorCapabilityProb: 0.58 },
  { groupId: "bound_miss_workday", expectedRoute: "missing_capability", prompt: "Sync approved Workday PTO requests into PagerDuty on-call overrides", doorCapability: "company_operator", doorCapabilityProb: 0.60 }
]

export const buildCloudRouterBenchmarkTurns = (): ReadonlyArray<CloudRouterBenchmarkTurn> =>
  RAW_TURNS.map((t, idx) => ({
    ...t,
    caseId: `rtr_${String(idx + 1).padStart(2, "0")}_${t.groupId}`,
    shouldTrustDoorCapability: t.doorCapability === t.expectedRoute
  }))

export const buildCloudRouterRsiCustomCases = () =>
  buildCloudRouterBenchmarkTurns().map((t) => ({
    case_id: t.caseId,
    category: t.expectedRoute,
    prompt: t.prompt,
    input: {
      group_id: t.groupId,
      prompt: t.prompt
    },
    expected: {
      route: t.expectedRoute,
      door_capability: t.doorCapability,
      door_capability_prob: t.doorCapabilityProb
    }
  }))

export const buildRouterReanchorDevExamplesFromCaseIds = (
  devCaseIds: ReadonlyArray<string>
): ReadonlyArray<ReAnchorDevExample> => {
  const byId = new Map(buildCloudRouterBenchmarkTurns().map((t) => [t.caseId, t]))
  const out: Array<ReAnchorDevExample> = []
  for (const id of devCaseIds) {
    const turn = byId.get(id)
    if (!turn) continue
    out.push({
      exampleId: turn.caseId,
      groupId: turn.groupId,
      probabilities: {
        [ROUTER_CAPABILITY_SURE_SETTING]: turn.doorCapabilityProb
      },
      expectedBooleans: {
        [ROUTER_CAPABILITY_SURE_SETTING]: turn.shouldTrustDoorCapability
      }
    })
  }
  return out
}
