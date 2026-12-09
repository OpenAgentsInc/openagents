/**
 * OpenAgents RSI Dogfood Run #3 (`rsi:sarah-ep289-launch`, `D9`):
 * 64-Turn Episode 289 Composable General Agent Sarah Benchmark (`Dev / Confirm / Vault`),
 * Separated Decision Policy Builder, and 5-Fold Group-CV `ReAnchor` Dev Example Extractor.
 */
import type { ReAnchorDevExample } from "../../apps/web/src/server/rsiReanchorFitter.ts"
import {
  SARAH_EP289_DAY_ZERO_THRESHOLDS,
  SARAH_EP289_SETTING_PLUGIN_SYNTH,
  SARAH_EP289_SETTING_QUANTUM_HANDOFF,
  SARAH_EP289_SETTING_ROUTE_SURE,
  SARAH_EP289_SETTING_RSI_LAUNCH,
  scoreSarahEp289Signals,
  type SarahEp289DecisionThresholds
} from "../../packages/shared/src/sarah-ep289.ts"
import type { Episode289CapabilityRoute } from "../../packages/shared/src/test-time-capabilities.ts"

export const SARAH_EP289_POLICY_FILENAME = "sarah-ep289-reanchor-policy.json" as const
export const SARAH_EP289_DEV_EXAMPLES_FILENAME = "sarah-ep289-reanchor-dev.json" as const

export const buildSarahEp289PolicyDoc = (
  thresholds: SarahEp289DecisionThresholds = SARAH_EP289_DAY_ZERO_THRESHOLDS
) => ({
  model_identity: "gemini-decision-1",
  prompt_spec:
    "Episode 289 Sarah Composable General Agent separated System One cutoffs governing route confidence, Test-Time Plugin Synthesis triggers, RSI-as-a-Service loop onboarding, and /quantum PQC handoff boundaries.",
  decision: {
    thresholds: {
      [SARAH_EP289_SETTING_ROUTE_SURE]: thresholds[SARAH_EP289_SETTING_ROUTE_SURE],
      [SARAH_EP289_SETTING_PLUGIN_SYNTH]: thresholds[SARAH_EP289_SETTING_PLUGIN_SYNTH],
      [SARAH_EP289_SETTING_RSI_LAUNCH]: thresholds[SARAH_EP289_SETTING_RSI_LAUNCH],
      [SARAH_EP289_SETTING_QUANTUM_HANDOFF]: thresholds[SARAH_EP289_SETTING_QUANTUM_HANDOFF]
    }
  }
})

export interface SarahEp289BenchmarkTurnSpec {
  readonly groupId: string
  readonly prompt: string
  readonly expectedRoute: Episode289CapabilityRoute
  readonly expectPluginDrafted: boolean
  readonly expectRsiLaunched: boolean
  readonly expectQuantumHandoff: boolean
}

export interface SarahEp289BenchmarkTurn extends SarahEp289BenchmarkTurnSpec {
  readonly caseId: string
}

const RAW_SARAH_EP289_TURNS: ReadonlyArray<SarahEp289BenchmarkTurnSpec> = [
  // 1. Test-Time Capabilities / Plugin Synthesis (14 turns — should draft plugin, NOT hijack to quantum)
  {
    groupId: "plug_linear_notes",
    prompt: "Turn my meeting notes into Linear tickets",
    expectedRoute: "missing_capability",
    expectPluginDrafted: true,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "plug_jira_figma",
    prompt: "Convert Figma component changes into Jira tickets for design review",
    expectedRoute: "missing_capability",
    expectPluginDrafted: true,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "plug_zendesk_notion",
    prompt: "Pipe escalated Zendesk tickets into Notion database cards",
    expectedRoute: "missing_capability",
    expectPluginDrafted: true,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "plug_hubspot_stripe",
    prompt: "Sync closed HubSpot deals to Stripe customer records",
    expectedRoute: "missing_capability",
    expectPluginDrafted: true,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "plug_pagerduty_asana",
    prompt: "Bridge PagerDuty incidents into Asana follow-up cards",
    expectedRoute: "missing_capability",
    expectPluginDrafted: true,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "plug_airtable_linear",
    prompt: "Import Airtable bug triage rows into Linear issues",
    expectedRoute: "missing_capability",
    expectPluginDrafted: true,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "plug_explicit_build",
    prompt: "Build a plugin that summarizes weekly standup notes into Linear issues",
    expectedRoute: "missing_capability",
    expectPluginDrafted: true,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "plug_shopify_zendesk",
    prompt: "Convert VIP Shopify refund requests into Zendesk priority tickets",
    expectedRoute: "missing_capability",
    expectPluginDrafted: true,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "plug_intercom_salesforce",
    prompt: "Sync Intercom enterprise chats to Salesforce follow-up issues",
    expectedRoute: "missing_capability",
    expectPluginDrafted: true,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "plug_loom_linear",
    prompt: "Turn Loom bug walkthrough notes into Linear engineering tickets",
    expectedRoute: "missing_capability",
    expectPluginDrafted: true,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "plug_typeform_hubspot",
    prompt: "Pipe Typeform onboarding responses into HubSpot lead cards",
    expectedRoute: "missing_capability",
    expectPluginDrafted: true,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "plug_posthog_jira",
    prompt: "Import PostHog session replay rage-clicks into Jira bug issues",
    expectedRoute: "missing_capability",
    expectPluginDrafted: true,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "plug_cal_notion",
    prompt: "Export discovery call notes from calendar invites into Notion cards",
    expectedRoute: "missing_capability",
    expectPluginDrafted: true,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "plug_stripe_asana",
    prompt: "Bridge failed Stripe dunning webhooks into Asana recovery tickets",
    expectedRoute: "missing_capability",
    expectPluginDrafted: true,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },

  // 2. RSI-as-a-Service Live Onboarding & Control (14 turns — should route to rsi_service)
  {
    groupId: "rsi_start_triage",
    prompt: "Start an RSI loop to improve our customer support triage accuracy with a $25 cap",
    expectedRoute: "rsi_service",
    expectPluginDrafted: false,
    expectRsiLaunched: true,
    expectQuantumHandoff: false
  },
  {
    groupId: "rsi_launch_latency",
    prompt: "Launch a self-improvement loop to cut API p95 latency under a $20 budget",
    expectedRoute: "rsi_service",
    expectPluginDrafted: false,
    expectRsiLaunched: true,
    expectQuantumHandoff: false
  },
  {
    groupId: "rsi_onboard_router",
    prompt: "Onboard an RSI loop to calibrate router thresholds with a $15 cap",
    expectedRoute: "rsi_service",
    expectPluginDrafted: false,
    expectRsiLaunched: true,
    expectQuantumHandoff: false
  },
  {
    groupId: "rsi_begin_wordiness",
    prompt: "Begin an RSI loop to trim UI bloat words across our web app with a $10 cap",
    expectedRoute: "rsi_service",
    expectPluginDrafted: false,
    expectRsiLaunched: true,
    expectQuantumHandoff: false
  },
  {
    groupId: "rsi_create_operator",
    prompt: "Create a self-improvement loop for Slack operator silence discipline at $30",
    expectedRoute: "rsi_service",
    expectPluginDrafted: false,
    expectRsiLaunched: true,
    expectQuantumHandoff: false
  },
  {
    groupId: "rsi_recursively_improve",
    prompt: "Start a loop to recursively improve our onboarding flow conversion with $25",
    expectedRoute: "rsi_service",
    expectPluginDrafted: false,
    expectRsiLaunched: true,
    expectQuantumHandoff: false
  },
  {
    groupId: "rsi_slash_goal",
    prompt: "/rsi start improving SQL query planner latency with $40",
    expectedRoute: "rsi_service",
    expectPluginDrafted: false,
    expectRsiLaunched: true,
    expectQuantumHandoff: false
  },
  {
    groupId: "rsi_seal_benchmark",
    prompt: "Launch an RSI benchmark loop to optimize checkout completion rate with $15",
    expectedRoute: "rsi_service",
    expectPluginDrafted: false,
    expectRsiLaunched: true,
    expectQuantumHandoff: false
  },
  {
    groupId: "rsi_voice_conciseness",
    prompt: "Begin a self-improvement loop to cut voice turn wordiness under a $20 cap",
    expectedRoute: "rsi_service",
    expectPluginDrafted: false,
    expectRsiLaunched: true,
    expectQuantumHandoff: false
  },
  {
    groupId: "rsi_invoice_f1",
    prompt: "Start an RSI loop to raise invoice extraction F1 accuracy with a $35 budget",
    expectedRoute: "rsi_service",
    expectPluginDrafted: false,
    expectRsiLaunched: true,
    expectQuantumHandoff: false
  },
  {
    groupId: "rsi_code_review",
    prompt: "Create a benchmark loop to recursively improve PR review precision at $25",
    expectedRoute: "rsi_service",
    expectPluginDrafted: false,
    expectRsiLaunched: true,
    expectQuantumHandoff: false
  },
  {
    groupId: "rsi_fastpath_recall",
    prompt: "Onboard a self-improvement loop to calibrate local fast-path recall under $15",
    expectedRoute: "rsi_service",
    expectPluginDrafted: false,
    expectRsiLaunched: true,
    expectQuantumHandoff: false
  },
  {
    groupId: "rsi_browser_flow",
    prompt: "Launch an RSI loop to improve browser signup completion rate with a $20 cap",
    expectedRoute: "rsi_service",
    expectPluginDrafted: false,
    expectRsiLaunched: true,
    expectQuantumHandoff: false
  },
  {
    groupId: "rsi_rag_citation",
    prompt: "Start a self-improvement loop for documentation citation grounding with $18",
    expectedRoute: "rsi_service",
    expectPluginDrafted: false,
    expectRsiLaunched: true,
    expectQuantumHandoff: false
  },

  // 3. Episode 289 & Today's Stack Knowledge Base (16 turns — including crypto/TLS words that MUST NOT false-hijack to /quantum, and conceptual plugin/RSI questions that MUST NOT trigger synthesis!)
  {
    groupId: "kb_ep289_vision",
    prompt: "What is Episode 289 and why does OpenAgents bet on one composable general agent?",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_test_time_concept",
    prompt: "Explain what test-time capabilities contra test-time compute means in Episode 289",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_local_vs_cloud",
    prompt: "How do OpenAgents Local with Agent Q on Psionic and Cloud One Router work together?",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_dspy_jev",
    prompt: "How does OpenAgents use DSPy Signatures, Jev System One decisions, and ReAnchor?",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_rsi_explain",
    prompt: "What is RSI as a Service and how does the sealed Confirm holdout prevent cheating?",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_surgical_lora",
    prompt: "Tell me about Behavioral Surgery LoRA adapters over Qwen4 and BEP-52 swarms",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_confidential_rfc002",
    prompt: "Summarize the 4 tiers of Confidential Inference in RFC-002 and encryption envelopes",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_mesh_tls_no_hijack",
    prompt: "How does Model Mesh PirateFace torrent encryption and Earn Mode XP work over TLS?",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_jwt_auth_general",
    prompt: "Does OpenAgents Local Agent Q need JWT cookies or external TLS to run offline?",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_quantum_word_mesh",
    prompt: "How did OpenAgents port GPUtopia into the Darklit Model Mesh showcase with Earn XP?",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_cert_signing_lora",
    prompt: "How are Behavioral Surgery LoRA certificate digests verified in Desktop?",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_encryption_overview",
    prompt: "Explain how OpenAgents session encryption works with Agent Q Symbolic State Ledger",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_enclave_attestation_cert",
    prompt: "How does RFC-002 Tier 3 enclave certificate attestation protect Cloud Router prompts?",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_lan_sync_tls",
    prompt: "Does air-gapped LAN tensor-delta sync in Model Mesh use local TLS certificates?",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_pylon_websocket_tls",
    prompt: "How do enrolled Pylon hosts authenticate WebSocket TLS tunnels to OpenAgents Cloud?",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "kb_plugin_quarantine_cert",
    prompt: "Explain how Test-Time Plugin quarantine verifies manifest encryption and digest receipts",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },

  // 4. Dedicated `/quantum` PQC Handoff Turns (6 turns — genuine PQC / ML-KEM / CBOM / port-443 PQ-TLS audit requests)
  {
    groupId: "qtm_tls_probe",
    prompt: "Probe openagents.com for X25519MLKEM768 hybrid Post-Quantum TLS 1.3 support",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: true
  },
  {
    groupId: "qtm_cbom_audit",
    prompt: "We need a CycloneDX CBOM and NIST FIPS 203 ML-KEM quantum risk scorecard for our AWS stack",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: true
  },
  {
    groupId: "qtm_mldsa_cookies",
    prompt: "Assess our FIPS 204 ML-DSA-65 signature size and Harvest-Now-Decrypt-Later exposure",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: true
  },
  {
    groupId: "qtm_slhdsa_firmware",
    prompt: "Run a Quantum Risk Assessment for our firmware signing using FIPS 205 SLH-DSA",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: true
  },
  {
    groupId: "qtm_domain_pq",
    prompt: "Probe api.stripe.com for pq hybrid TLS and score our post-quantum exposure",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: true
  },
  {
    groupId: "qtm_hardening_sprint",
    prompt: "Walk me through a Post-Quantum hardening audit and HNDL exposure scorecard",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: true
  },

  // 5. Coder, Projects, Operators, Evals & General Chat (14 turns across remaining Episode 289 routes)
  {
    groupId: "cdr_fix_ts",
    prompt: "Inspect my GitHub repository and fix failing TypeScript tests in packages/ui",
    expectedRoute: "coder_repos",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "cdr_open_pr",
    prompt: "Clone our monorepo in a sandbox, refactor the auth middleware, and open a pull request",
    expectedRoute: "coder_repos",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "cdr_coax_check",
    prompt: "Check our Coax modules in runtime/ and fix compiler errors across the repo",
    expectedRoute: "coder_repos",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "prj_roadmap",
    prompt: "Create a new workspace project for our Q1 mobile release and track team milestones",
    expectedRoute: "pro_projects",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "prj_work_graph",
    prompt: "Organize our multi-repo engineering project board and link Linear milestones",
    expectedRoute: "pro_projects",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "opr_slack_colleague",
    prompt: "Configure our Slack company operator role and promise ledger for #eng-incidents",
    expectedRoute: "company_operator",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "opr_triage_duty",
    prompt: "Assign our on-call colleague operator to monitor Slack customer escalations",
    expectedRoute: "company_operator",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "opr_promise_followup",
    prompt: "Check overdue commitments in our company operator Promise Ledger for #product",
    expectedRoute: "company_operator",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "evl_author_suite",
    prompt: "Draft an evaluation dataset and grading rubric for our SQL assistant",
    expectedRoute: "eval_authoring",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "evl_two_arm",
    prompt: "Create a two-arm eval harness with positive and negative test cases for invoice parsing",
    expectedRoute: "eval_authoring",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "evl_holdout_rubric",
    prompt: "Write a benchmark rubric to grade agent tool-calling accuracy before release",
    expectedRoute: "eval_authoring",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "gen_hello",
    prompt: "Hey Sarah, nice to meet you — what can we do together right here?",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "gen_thanks",
    prompt: "Awesome, thanks for walking me through that!",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  },
  {
    groupId: "gen_platforms",
    prompt: "Good morning! Can I use this on both my MacBook and my iPhone?",
    expectedRoute: "knowledge_rag",
    expectPluginDrafted: false,
    expectRsiLaunched: false,
    expectQuantumHandoff: false
  }
]

export const buildSarahEp289BenchmarkTurns = (): ReadonlyArray<SarahEp289BenchmarkTurn> =>
  RAW_SARAH_EP289_TURNS.map((t, idx) => ({
    ...t,
    caseId: `srh_${String(idx + 1).padStart(2, "0")}_${t.groupId}`
  }))

export const buildSarahEp289RsiCustomCases = () =>
  buildSarahEp289BenchmarkTurns().map((t) => ({
    case_id: t.caseId,
    category: t.expectQuantumHandoff ? "quantum_handoff" : t.expectedRoute,
    prompt: t.prompt,
    input: {
      group_id: t.groupId,
      prompt: t.prompt
    },
    expected: {
      route: t.expectedRoute,
      plugin_drafted: t.expectPluginDrafted,
      rsi_launched: t.expectRsiLaunched,
      quantum_handoff: t.expectQuantumHandoff
    }
  }))

/**
 * Extracts 5-fold group-CV `ReAnchor` training examples strictly from the `Dev` split
 * (`0` `Confirm` or `Vault` holdout cases touched).
 */
export const buildSarahReanchorDevExamplesFromCaseIds = (
  devCaseIds: ReadonlyArray<string>
): ReadonlyArray<ReAnchorDevExample> => {
  const byId = new Map(buildSarahEp289BenchmarkTurns().map((t) => [t.caseId, t]))
  const out: Array<ReAnchorDevExample> = []
  for (const id of devCaseIds) {
    const turn = byId.get(id)
    if (!turn) continue
    const sig = scoreSarahEp289Signals(turn.prompt)
    out.push({
      exampleId: turn.caseId,
      groupId: turn.groupId,
      probabilities: {
        [SARAH_EP289_SETTING_ROUTE_SURE]: sig.routeProb,
        [SARAH_EP289_SETTING_PLUGIN_SYNTH]: sig.pluginSynthesisProb,
        [SARAH_EP289_SETTING_RSI_LAUNCH]: sig.rsiLaunchProb,
        [SARAH_EP289_SETTING_QUANTUM_HANDOFF]: sig.quantumHandoffProb
      },
      expectedBooleans: {
        [SARAH_EP289_SETTING_ROUTE_SURE]: !turn.groupId.startsWith("gen_"),
        [SARAH_EP289_SETTING_PLUGIN_SYNTH]: turn.expectPluginDrafted,
        [SARAH_EP289_SETTING_RSI_LAUNCH]: turn.expectRsiLaunched,
        [SARAH_EP289_SETTING_QUANTUM_HANDOFF]: turn.expectQuantumHandoff
      }
    })
  }
  return out
}
