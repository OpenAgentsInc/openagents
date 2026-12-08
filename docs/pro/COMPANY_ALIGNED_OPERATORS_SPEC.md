# OpenAgents Company-Aligned Operators — Master Architecture & Implementation Specification

- **Date:** 2026-12-08
- **Status:** Canonical Engineering Specification (`Phases O1–O6` — Proposed for Implementation & Live E2E Qualification)
- **Baseline:** `origin/main` @ `bc9c5152bd`
- **Scope:** `docs/pro`, `packages/shared`, `packages/ui`, `packages/agent`, `packages/voice`, `apps/web/confect`, `apps/web/convex`, `apps/web/src/server`, `apps/desktop`, `apps/ios`, `apps/android`, `apps/cli`, `runtime/cloud`, `runtime/agent`, `evals/company-agent-bench`, `evals/session-history`, `vendor/psionic`, `protocols/proto`
- **Companion Specifications & Research Anchors:**
  - [`docs/research/2026-12-08-concept-operator-and-opera-1.md`](../research/2026-12-08-concept-operator-and-opera-1.md) (*Concept AI Labs, Operator & Opera-1 Research Audit*)
  - [`docs/pro/README.md`](README.md) (*OpenAgents Pro — Six Irreducible Protocol Primitives & `/v1` Managed Agents Parity*)
  - [`docs/pro/SLACK_AGENT_SPEC.md`](SLACK_AGENT_SPEC.md) (*OpenAgents in Slack (`@OpenAgents`) — Multiplayer Team Agent Specification*)
  - [`docs/agent-q/MASTER_SPEC.md`](../agent-q/MASTER_SPEC.md) (*Agent Q Local-First Full-Stack Co-Design Master Specification*)
  - [`docs/research/2026-12-08-spellbreaker-parity-bench-psionic-marketplace.md`](../research/2026-12-08-spellbreaker-parity-bench-psionic-marketplace.md) (*Spellbreaker Attention-Only Behavioral Surgery & Psionic Post-Training Integration*)
  - [`docs/audits/2026-12-08-effect-best-practices-audit.md`](../audits/2026-12-08-effect-best-practices-audit.md), [`2026-12-08-effect-best-practices-audit-wave2.md`](../audits/2026-12-08-effect-best-practices-audit-wave2.md), [`2026-12-08-effect-refactor-receipt.md`](../audits/2026-12-08-effect-refactor-receipt.md), & [`2026-12-08-effect-refactor-receipt-wave2.md`](../audits/2026-12-08-effect-refactor-receipt-wave2.md) (*Effect v4.2.0 Best-Practices Audits & Wave 1–2 Refactor Receipts*)

> **Honesty & verification discipline (`AGENTS.md`):** Every section below explicitly distinguishes **what is shipped and verified on `origin/main` today** from **what this specification defines to build and prove**. No role runtime, ambient triage gate, memory predicate filter, sovereign LoRA adapter, or voice pipeline enters default production paths without passing its deterministic `#authority` mutation checks, benchmark baselines, and real end-to-end user-flow verification. OpenAgents v1.0 UI displays **USD credits only** (zero sats, Bitcoin, Lightning, or Wallet UI surfaces).

---

## Table of Contents

1. [Executive Summary, Thesis & Architectural Contracts](#1-executive-summary-thesis--architectural-contracts)
2. [End-to-End System Architecture](#2-end-to-end-system-architecture)
3. [Pillar 1 — "Hire an Operator": Role, Mission, First-Month Goals, Inbox & Promise Ledger](#3-pillar-1--hire-an-operator-role-mission-first-month-goals-inbox--promise-ledger)
4. [Pillar 2 — Mission-Scored Ambient Proactivity ("No @mention Needed") & Silence Calibration](#4-pillar-2--mission-scored-ambient-proactivity-no-mention-needed--silence-calibration)
5. [Pillar 3 — Colleague-Mode Communication Engine & Anti-Assistant Critic](#5-pillar-3--colleague-mode-communication-engine--anti-assistant-critic)
6. [Pillar 4 — Dual-Identity Authorization & `#authority` Blast-Radius Security Plane](#6-pillar-4--dual-identity-authorization--authority-blast-radius-security-plane)
7. [Pillar 5 — Context-Conditioned Continual Learning & Implicit Feedback Loop](#7-pillar-5--context-conditioned-continual-learning--implicit-feedback-loop)
8. [Pillar 6 — Sovereign "Company Alignment LoRA" Pipeline on Psionic (`Opera-1` + Spellbreaker)](#8-pillar-6--sovereign-company-alignment-lora-pipeline-on-psionic-opera-1--spellbreaker)
9. [Pillar 7 — Open "Company Agent Bench" & Colleague Communication Eval Harness](#9-pillar-7--open-company-agent-bench--colleague-communication-eval-harness)
10. [Pillar 8 — Two-Tier Ambient Room Voice & Multimodal Context Buildup](#10-pillar-8--two-tier-ambient-room-voice--multimodal-context-buildup)
11. [UX, Cross-Surface Parity & Onboarding Flows](#11-ux-cross-surface-parity--onboarding-flows)
12. [Effect v4 Best-Practices Implementation Architecture (`effect@4.2.0`)](#12-effect-v4-best-practices-implementation-architecture-effect420)
13. [API Routes, Confect Tables, Wire Registry & File-Level Change Map](#13-api-routes-confect-tables-wire-registry--file-level-change-map)
14. [Phased Execution Roadmap (Phases O1 -> O6) & E2E Acceptance Matrix](#14-phased-execution-roadmap-phases-o1---o6--e2e-acceptance-matrix)
15. [Failure Modes, Threat Model & Mitigations](#15-failure-modes-threat-model--mitigations)

---

## 1. Executive Summary, Thesis & Architectural Contracts

### 1.1 The Problem: Agents Are Great at Tasks and Bad at Jobs

Modern coding and enterprise agents routinely solve hard, self-contained tasks—rewriting modules, debugging tests, summarizing threads—yet still stall the moment a task ends. They wait to be prompted, optimize narrowly for the single human currently chatting with them, over-generalize feedback (*"make this shorter"* turns into making *everything* terse), spam team channels with robotic assistant recaps, and fail to align across multiple stakeholders with competing, largely implicit priorities.

As Ronald Coase argued in *The Nature of the Firm* (1937), organizations exist to replace costly bilateral negotiation with shared direction. Giving every employee an isolated single-player "AI chief of staff" makes individual implementation cheap while shifting the bottleneck into human coordination meetings.

**OpenAgents Company-Aligned Operators** close this gap by upgrading OpenAgents Pro + Agent Q from *prompted channel bots* into **autonomous, company-aligned colleagues you hire for a job**:

1. **Hired into a Role, Not Prompted into a Thread:** An Operator is onboarded with a **Role**, a **Mission**, **First-Month Goals**, its own **Slack identity and email inbox**, a **Stakeholder Map**, and an active **Promise Ledger** of commitments it tracks and drives to completion.
2. **Proactive with Calibrated Silence:** Continuously observes assigned Slack channels, inbound email, webhooks, tickets, billing/usage alerts, and PR activity—acting without an `@mention` only when expected mission impact exceeds a calibrated threshold, and staying silent otherwise.
3. **Communicates as a Colleague, Not an Assistant:** Drops the three classic LLM assistant habits (thread recapping, deciding for the group, reflexive *"hold off / test first"* hedging) in favor of calibrated stance, explicit uncertainty, and strict economy (`1–3` decision-changing facts).
4. **Sovereign Company-Alignment Post-Training (`Opera-1` on Psionic):** Instead of pooling customer traces into a vendor-owned SaaS model, OpenAgents enables any organization to post-train a **private, customer-owned `30–100 MiB` rank-32 attention-only LoRA** via Zero-SFT GRPO over `150–300` of its own workspace threads + `300–500` blind team votes—protected by **Spellbreaker's 85% benign null-space projection** (`behavioral-surgery-v1`) so coding and tool-calling skills suffer zero collateral degradation, and hot-loaded locally onto `Inkling 2 Small` / `Qwen4` via Psionic (`qwen4_lora_load_file()`).

### 1.2 Shipped on `origin/main` Today vs. Specified Here

| Subsystem | Already Shipped & Verified on `origin/main` | Specified in This Document (`Phases O1–O6`) |
| --- | --- | --- |
| **Multiplayer Slack Agent** | `apps/web/src/server/slack/` (`SlackAgentService`, `SlackEventProcessor`, `SlackActionReviewer`, `SlackWatchesAndAutomations`, `SlackCredentialProxy`, `SlackMemoryAndSurfaces`, `SlackCodeUpkeepService`, `SlackTurnBridge`), `packages/shared/src/slack-agent.ts` (`SlackChannelBinding`, `SlackAmbientMode`, `SlackExecutionTarget: "self_hosted_agent_q" | "cloud"`), `apps/web/convex/slackAgent.ts` | Upgrade from channel-bound bots to **`OperatorRoleSpec`** (Role, Mission, First-Month Goals, dedicated inbox, `PromiseLedger`, multi-Operator handoff) + **Mission-Scored Ambient Triage** (`SlackAmbientTriage.ts`) + **Colleague-Mode Critic** |
| **Governance & Identity** | `CapabilityGrantService.ts` (`NIP-CAP` `openagents.grant.v1`), `SlackCredentialProxy.ts` (`service_account` vs `actor`), `SlackActionReviewer.ts` (`PausedActionCheckpoint`, `internal`/`world` audience), `SideEffectOutbox.ts` | Zero-surviving-mutant Coax `#authority` **`operator-identity-policy.coax`** & **`operator-triage-policy.coax`** enforcing hard personal-OAuth isolation on ambient/cross-user turns, first-use tool consent, and mandatory human sign-off on high-stakes people/infra decisions |
| **Memory & Distillation** | `MemoryLedgerStore.ts`, `packages/shared/src/memory-ledger.ts` (FIPS 180-4 SHA-256 event chains, fail-closed secret scan, BM25, conflict grouping, validity windows), `packages/shared/src/memory-distillation.ts` (`gemini-decision-1` 0-output-token gate) | **`MemoryApplicabilityPredicate`** (scoped retrieval by `audience`, `surface`, `taskKind`, `inferredWhy`), **`ImplicitFeedbackHarvester.ts`** (draft-edit diffs, action-card rejections, human takeovers, ignored ambient interjections), weekly consolidation cron |
| **Email & Attention Inbox** | `TeamEmailService.ts` (outbound Resend transactional email), `AttentionRoutingService.ts`, `InteractionService.ts` (`ixn_`), `AutonomousOrchestrator.ts`, `GoalVerifier.ts` | **`OperatorInboxService.ts`** (dedicated inbound/outbound role email addresses, DKIM/SPF verification, Slack<->Email<->Web session unification), Promise Ledger nudges via `ixn_`, CS/Product Operator -> Coding Agent worktree handoff |
| **Post-Training & LoRA Serving** | `packages/shared/src/behavioral-surgery.ts` (`behavioral-surgery-v1`, Gate 1–6 validator), `vendor/psionic/` (`qwen4_lora_load_file()` hot-loading 2D attention LoRAs with `fast_moe_ok == true`, Cloud TPU `GSPO` + `quarantine-gate.coax`, `Inkling 2` & `Qwen4` local inference) | **`zerosft-colleague-grpo-nullspace-v1`** objective profile inside `behavioral-surgery-v1`: local context-bank miner, Blind Team Voting UI, Team-Calibrated Pairwise Judge, Zero-SFT rank-32 attention-LoRA GRPO + 85% benign null-space projection, **Gate 7 (Colleague Alignment Gate)**, CMEK-encrypted per-team hot-loaded adapters |
| **Evaluation Infrastructure** | `evals/session-history/` (`ATIF-v1.8` ingest/mine/sanitize/friction Coax tools), `apps/web/eval:ade` | **`evals/company-agent-bench/`**: verifiable chronological Slack/team-chat replay (`Authorship`, `Mentions`, `Reply Matching`), mandatory **SimpleChronologicalSearchHarness** regression gate, and Context-Bank Colleague Elo suite with surface-equalization & stripped-prompt ablations |
| **Realtime Voice** | `packages/voice/` (`@openagentsinc/voice`: `gemini-4-live`, `VoiceConnectionStatus`, `VoiceActivityState`, `VoiceActionRecord`), `apps/cli/` local transcription/dictation | **Two-Tier `AmbientVoiceController`**: Tier-1 `$0.00` local streaming ASR + sliding semantic ring buffer + wake/when-to-speak classifier -> Tier-2 on-demand `gemini-4-live` duplex escalation (`< 2s` verbal ack + async `OpenAgentsEngine` tool handoff) |

### 1.3 Four Non-Negotiable Architectural Contracts

1. **Pure Protocol Composition (No App Silos):** Every Operator role, promise, inbox thread, approval card, learned rule, and sovereign LoRA composes cleanly over OpenAgents' existing **Six Irreducible Pro Primitives** (`Interaction`, `MemoryLedger`, `CapabilityGrant/Vault`, `Revisioned Resource`, `Work Graph`, `Projection`) and `/v1` Managed Agents (`agent_`, `sesn_`, `sthr_`, `sevt_`, `depl_`, `whk_`).
2. **Deterministic `#authority` Blast-Radius Bounds:** Proactive autonomy is strictly subordinated to Coax `#authority` policies mutated to zero surviving mutants (`coax mutate --changed origin/main`). Models *propose*; deterministic `#authority` code *admits, scopes, rate-limits, isolates credentials, and enforces human sign-off*.
3. **Sovereign Customer-Owned Learning (Zero Default Trace Pooling):** Unlike hosted SaaS competitors that train shared vendor models on de-identified customer traces by default (opt-out), OpenAgents is **strictly opt-in and tenant-sovereign**: a company's Slack/email/override history trains *only* that company's CMEK-encrypted `30–100 MiB` LoRA adapter, runnable locally on Psionic with zero cloud trace upload.
4. **Empirical Eval-Gated Promotion:**
   - **Retrieval Rule:** No custom memory/RAG/summary pipeline ships unless it measurably beats `SimpleChronologicalSearchHarness` on `evals/company-agent-bench/`.
   - **Adapter Rule:** No Company-Alignment LoRA enters production unless it passes **Gates 1–6** (`ReasonParity`, `VoiceParity`, `WordLoopWatch`, `KL <= 0.10`, `AgentDojo`) **plus Gate 7** (surface-equalized Elo, stripped-prompt win rate, blind-grader assistant-habit reduction, and content-selection improvement).

---

## 2. End-to-End System Architecture

```mermaid
flowchart TB
    subgraph Surfaces["Ingress & Human Collaboration Surfaces"]
        Slack["Slack Channels, Threads, DMs & Assistant<br/>(Socket Mode + Signed v0 Webhooks)"]
        Email["Dedicated Role Inbox<br/>(role@company.com via Resend Inbound/Outbound)"]
        Hooks["Operational Alerts & Trackers<br/>(GitHub, Linear, Jira, Billing, GPU/Cloud, Replays)"]
        Voice["Room / Desk Microphone<br/>(@openagentsinc/voice Two-Tier Controller)"]
        AppUI["OpenAgents Web, Desktop, iOS & Android<br/>(@openagentsinc/ui — Roster, Inbox, Voting UI)"]
    end

    subgraph ControlPlane["Company-Aligned Operator Control Plane (apps/web/src/server & confect)"]
        RoleReg["OperatorRoleRegistry<br/>(Role, Mission, First-Month Goals,<br/>StakeholderMap, HandoffRoutes)"]
        Triage["SlackAmbientTriage<br/>(Stage 1: 0-Token Decision Gate<br/>Stage 2: Silence / Internal / Propose / Escalate)"]
        Promises["PromiseLedgerService<br/>(Commitments, Deadlines, Proactive Nudges,<br/>GoalVerifier Auto-Closure)"]
        Critic["ColleagueModeCritic<br/>(5-Criterion Rubric + Anti-Assistant Lint)"]
        Memory["Scoped MemoryLedgerStore +<br/>ImplicitFeedbackHarvester<br/>(Applicability Predicates + Draft Diffs/Takeovers)"]
    end

    subgraph Authority["Deterministic #authority Security Plane (runtime/cloud + NIP-CAP)"]
        IdPol["operator-identity-policy.coax<br/>(Service Account vs Requester Personal OAuth)"]
        TriagePol["operator-triage-policy.coax<br/>(Silence Bias, Rate Limits, Taint Stripping)"]
        Review["SlackActionReviewer + CapabilityGrantService<br/>(First-Use Tool Consent + High-Stakes Sign-Off +<br/>SideEffectOutbox Idempotency)"]
    end

    subgraph Execution["Dual Execution Plane ($0.00 Local Psionic + Elastic Cloud)"]
        LocalQ["Self-Hosted Agent Q / Psionic<br/>(Inkling 2 Small / Qwen4 + Hot-Loaded<br/>Sovereign Company-Alignment LoRA)"]
        CloudExec["OpenAgents Cloud Sandboxes &<br/>AutonomousOrchestrator Worktrees"]
    end

    subgraph Learning["Sovereign Evaluation & Post-Training Loop (evals + vendor/psionic)"]
        Bench["evals/company-agent-bench/<br/>(Chronological Replay + Context-Bank Elo)"]
        VoteUI["Blind Team Voting Sprint<br/>(300–500 Pairwise Votes)"]
        Trainer["Psionic Zero-SFT Attention-LoRA GRPO +<br/>Spellbreaker 85% Benign Null-Space Projection"]
        QGate["quarantine-gate.coax (Gates 1–7)<br/>-> CMEK Encrypted 30–100 MiB LoRA"]
    end

    Slack --> Triage
    Email --> Triage
    Hooks --> Triage
    Voice --> Triage
    AppUI --> RoleReg

    RoleReg --> Triage
    Triage --> TriagePol
    TriagePol --> Promises
    TriagePol --> Memory
    TriagePol --> Execution

    Execution --> IdPol
    IdPol --> Review
    Execution --> Critic
    Critic --> Slack
    Critic --> Email
    Critic --> AppUI

    Slack -.->|"Draft diffs / takeovers / silence"| Memory
    Review -.->|"Rejections / edits"| Memory
    Memory --> Bench
    Bench --> VoteUI
    VoteUI --> Trainer
    Trainer --> QGate
    QGate -.->|"qwen4_lora_load_file()"| LocalQ
```

---

## 3. Pillar 1 — "Hire an Operator": Role, Mission, First-Month Goals, Inbox & Promise Ledger

### 3.1 Conceptual Shift: From Channel Binding to Named Role

Today, `SlackChannelBinding` (`packages/shared/src/slack-agent.ts`) binds a Slack channel to a `projectId` and a free-text `agentPersonaName`. That is sufficient for reactive coding assistants, but lacks **organizational identity, persistent goals, cross-channel synthesis, dedicated email, and outcome accountability**.

We introduce **`OperatorRoleSpec`** as a first-class entity owned by a `Team` (`teamId`) and backed by a versioned Managed Agent (`agent_`) plus a dedicated `Project` (`prj_`) or multi-project scope. Multiple Slack channels, an inbound/outbound email address, webhook watches, and a `PromiseLedger` attach to one `OperatorRoleSpec`, and one organization can hire several Operators that collaborate directly.

### 3.2 Canonical Effect v4 Schemas (`packages/shared/src/operator-roles.ts`)

```ts
import { Schema } from "effect"
import { SlackExecutionTarget } from "./slack-agent.ts"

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

export const OperatorFirstMonthGoal = Schema.Struct({
  goalId: Schema.String,
  title: Schema.String,
  successCriteria: Schema.String,
  priority: Schema.Literals(["p0", "p1", "p2"]),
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
  communicationStyleNotes: Schema.Array(Schema.String), // e.g., "skims executive updates; decision up front"
  reviewAuthorityDomains: Schema.Array(Schema.String),
  updatedMs: Schema.Number
})
export type StakeholderPreferenceNode = typeof StakeholderPreferenceNode.Type

export const OperatorInboxConfig = Schema.Struct({
  enabled: Schema.Boolean,
  emailAddress: Schema.String, // e.g., "cs-operator@acme.openagents.email" or verified custom domain
  displayName: Schema.String,
  allowedInboundPolicy: Schema.Literals(["team_domain_only", "allowlisted_domains", "any_verified_spf_dkim"]),
  allowedOutboundPolicy: Schema.Literals(["internal_only", "approval_for_external", "allowlisted_external"]),
  allowlistedDomains: Schema.Array(Schema.String),
  autoThreadToSlackChannelId: Schema.optional(Schema.String)
})
export type OperatorInboxConfig = typeof OperatorInboxConfig.Type

export const OperatorDelegationRoute = Schema.Struct({
  routeId: Schema.String,
  targetOperatorId: Schema.String,
  triggerSummary: Schema.String, // e.g., "Verified customer UI friction requiring code fix"
  allowedTaskKinds: Schema.Array(Schema.String),
  requireHumanReviewBeforeDispatch: Schema.Boolean
})
export type OperatorDelegationRoute = typeof OperatorDelegationRoute.Type

export const OperatorRoleSpec = Schema.Struct({
  operatorId: Schema.String, // prefix: "opr_"
  teamId: Schema.String,
  managedAgentId: Schema.String, // prefix: "agent_"
  templateId: OperatorRoleTemplateId,
  displayName: Schema.String, // e.g., "Nova (Customer Success Operator)"
  roleTitle: Schema.String,
  mission: Schema.String, // single crisp outcome sentence
  jobDescriptionMarkdown: Schema.String,
  firstMonthGoals: Schema.Array(OperatorFirstMonthGoal),
  stakeholderMap: Schema.Array(StakeholderPreferenceNode),
  boundProjectIds: Schema.Array(Schema.String),
  ownedSlackChannelIds: Schema.Array(Schema.String),
  inbox: Schema.NullOr(OperatorInboxConfig),
  delegationRoutes: Schema.Array(OperatorDelegationRoute),
  executionTarget: SlackExecutionTarget, // "self_hosted_agent_q" | "cloud"
  baseModel: Schema.String, // e.g., "psionic/inkling-2-small" | "psionic/qwen4-35b-a3b" | "gemini-4-neon"
  companyLoraAdapterId: Schema.NullOr(Schema.String), // CMEK-encrypted adapter pin
  companyLoraSha256: Schema.NullOr(Schema.String),
  ambientInterjectThreshold: Schema.Number, // default 0.78 (silence-biased)
  monthlyBudgetUsdMicros: Schema.Number,
  spentMonthUsdMicros: Schema.Number,
  status: OperatorStatus,
  hiredByAccountId: Schema.String,
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})
export type OperatorRoleSpec = typeof OperatorRoleSpec.Type
```

### 3.3 The Promise Ledger (`OperatorPromiseRecord`)

One of the sharpest insights surfaced in Concept's internal Slack (quoted in *Company Agent Bench* Authorship Case Study #2) is:
> *"We're building a world where agents prompt humans… I want us to move to a world where the agent makes 'promises' and prompts humans to get them done."*

Instead of forgetting an action item once a thread scrolls away, every OpenAgents Operator maintains an inspectable, verifiable **`PromiseLedger`**:

```ts
export const PromiseStatus = Schema.Literals([
  "open",
  "waiting_on_human",
  "waiting_on_operator",
  "waiting_on_external",
  "verified_done",
  "cancelled",
  "missed"
])

export const OperatorPromiseRecord = Schema.Struct({
  promiseId: Schema.String, // prefix: "prm_"
  operatorId: Schema.String,
  teamId: Schema.String,
  title: Schema.String,
  outcomeDefinition: Schema.String, // concrete verifiable end-state
  verificationSpec: Schema.optional(Schema.String), // optional GoalVerifier receipt rule
  sourceSurface: Schema.Literals(["slack", "email", "web", "github", "linear", "ambient_triage"]),
  sourceThreadRef: Schema.String,
  promisedToLabel: Schema.String,
  blockingHumanSlackUserId: Schema.optional(Schema.String),
  linkedWorkItemId: Schema.optional(Schema.String), // work_ primitive
  linkedSessionId: Schema.optional(Schema.String), // sesn_ primitive
  status: PromiseStatus,
  dueAtMs: Schema.Number,
  nextFollowUpAtMs: Schema.Number,
  followUpCount: Schema.Number,
  maxFollowUps: Schema.Number, // hard cap: default 3 so Operators never nag endlessly
  closedEvidenceRef: Schema.optional(Schema.String),
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})
export type OperatorPromiseRecord = typeof OperatorPromiseRecord.Type
```

**Promise Lifecycle & Cron Loop (`PromiseLedgerService.ts` + `apps/web/convex/crons.ts`):**
1. **Creation:** An Operator creates a `prm_` record whenever it commits to a deliverable in Slack/email/web, receives a delegated handoff, or opens an internal mission task.
2. **Follow-up Scheduler:** Every 5 minutes, a Convex cron scans `operatorPromises` where `status in ("open", "waiting_on_human", "waiting_on_operator", "waiting_on_external")` and `nextFollowUpAtMs <= nowMs`.
3. **Verification First:** Before nudging anyone, the Operator checks ground truth (e.g., did PR `#14510` merge? did the GPU instance terminate? did the customer reply in Slack/email?). If `GoalVerifier.ts` confirms the end-state, it transitions directly to `verified_done` with `closedEvidenceRef` and posts an optional concise receipt.
4. **Calibrated Human Nudge:** If still blocked and `followUpCount < maxFollowUps`, it emits a concise, colleague-toned follow-up via `Interaction` (`ixn_`) in the original thread (or Attention Inbox) and doubles the backoff interval (`4h -> 24h -> 72h`). If `followUpCount >= maxFollowUps`, it escalates once to the Operator's owning manager and transitions to `missed` rather than looping forever.

### 3.4 Dedicated Operator Email Inbox (`OperatorInboxService.ts`)

Extends `apps/web/src/server/TeamEmailService.ts` (which already uses Resend HTTPS REST API with explicit `dry_run` receipts in local/self-hosted mode):
- **Inbound Routing:** Provision `<role-slug>@<team-subdomain>.openagents.email` (or team-verified custom domain via Resend Inbound / MX webhook `POST /api/webhooks/operator-email`).
- **Cryptographic Gate:** Fail-closed rejection on invalid webhook HMAC signature; SPF/DKIM verification result recorded on every `operatorInboxMessages` row. Messages failing SPF/DKIM from external domains are **automatically marked tainted** (`tainted: true`) so prompt injection cannot invoke write tools or personal OAuth tokens.
- **Unified Context Threading:** Inbound emails map via `In-Reply-To` / `References` headers to a persistent `ManagedSession` (`sesn_`). Cross-surface summaries link email threads to relevant Slack channels/threads so when Person A emails the CS Operator and Person B asks in `#customer-success`, the Operator connects both without anyone repeating themselves.
- **Outbound Guardrail:** Outbound emails to external domains default to `allowedOutboundPolicy: "approval_for_external"`, rendering a one-click `SlackActionReviewer.ts` / Web approval card showing exact recipients, subject, body, and attachments—and **capturing any human edits as implicit feedback** (§7.2).

### 3.5 Ten Built-In Role Templates

| Template ID | Default Mission | First-Month Starter Goals | Default Execution Target & Tooling | Mandatory Human Approval Gates |
| --- | --- | --- | --- | --- |
| `compute_infra` | Eliminate idle GPU/cloud spend and keep infra healthy without slowing engineering | Map all cloud/GPU clusters; identify idle nodes >24h; cut monthly waste by >=15% | `cloud` or `self_hosted_agent_q` · Cloud billing APIs, Pylon telemetry, GitHub infra repos | Destructive termination / instance shutdown (`GPU teardown` requires sign-off) |
| `product_engineering` | Turn triaged bugs and user friction into verified PRs and shipped releases | Learn repo architecture & CI; auto-fix low-risk bugs in worktrees; maintain green `main` | `self_hosted_agent_q` (`OpenAgentsEngine` + `AutonomousOrchestrator`) · GitHub, Linear, CI | Production deploy / breaking schema migrations |
| `customer_success` | Grow net retention by unblocking onboarding and flagging at-risk accounts early | Learn product & top 25 accounts; answer setup questions in shared channels; scope product fixes for Eng Operator; flag churn risk | `cloud` · Shared Slack Connect channels, role email, billing/usage analytics, support tickets | Any external refund/credit > threshold or contractual promise |
| `devrel_docs` | Keep documentation, examples, and changelogs 100% synced with shipped code | Track merged PRs weekly; open verified doc PRs within 24h; fix broken quickstarts | `self_hosted_agent_q` · GitHub webhooks, `scripts/check-books.sh`, Mintlify/web docs | Public changelog publication |
| `ai_spend` | Maximize quality-per-dollar across models by benchmarking cheaper/local alternatives | Audit token spend by route; run shadow evals of `Inkling 2` / `Qwen4` local vs frontier APIs; cut bill >=20% | `self_hosted_agent_q` · Inference telemetry, `evals/`, Psionic local bench | Switching default production model routing |
| `procurement` | Catch upcoming SaaS renewals early and eliminate unused seats | Inventory SaaS contracts & renewal dates; audit seat utilization 45d before renewal; draft negotiation briefs | `cloud` · Role email, accounting/spend connectors, Slack `#ops` | Executing vendor cancellation or signing renewal |
| `market_research` | Surface competitor pricing, launch, and positioning changes before deals are lost | Track top 10 competitors weekly; maintain battlecards in `TeamDocStore`; alert `#sales` on pricing shifts | `cloud` · Web reader (`UrlReaderService`), CRM/Slack | Public competitive claims |
| `recruiting` | Keep top candidates moving fast with zero dropped scheduling or feedback loops | Track open reqs & SLA bottlenecks; nudge interviewers with missing scorecards; draft candidate comms | `cloud` · ATS connector, calendar, role email | **Strict AUP:** Human review required before any hiring/rejection/offer decision |
| `aeo_growth` | Ship accurate, verified comparison and technical pages before AI search recommends competitors | Audit top 25 buyer queries across AI engines; draft grounded comparison docs; track citation share | `cloud` + `self_hosted_agent_q` · Web search, `TeamDocStore`, GitHub web PRs | Publishing public marketing pages |
| `finance_ar` | Protect cash flow by tracking overdue invoices and reconciliation anomalies | Monitor AR aging daily; draft polite overdue reminders; flag billing discrepancies early | `cloud` · Stripe/billing read-only + draft tools, role email | Sending external dunning notices or issuing refunds |

### 3.6 Multi-Operator Handoff Protocol (`OperatorHandoffEnvelope`)

To enable Concept's flagship multi-Operator pattern (e.g., *Customer Success Operator spots onboarding friction -> scopes fix -> hands off to Product Engineering Operator -> coding worktree ships PR -> CS Operator follows up with customer*):

```ts
export const MAX_OPERATOR_HANDOFF_DEPTH = 3

export const OperatorHandoffEnvelope = Schema.Struct({
  handoffId: Schema.String, // prefix: "hnd_"
  fromOperatorId: Schema.String,
  toOperatorId: Schema.String,
  teamId: Schema.String,
  depth: Schema.Number, // fail-closed if depth > MAX_OPERATOR_HANDOFF_DEPTH
  correlationPromiseId: Schema.String, // prm_ tracked by sender until verified_done
  title: Schema.String,
  evidenceLinks: Schema.Array(Schema.String), // Slack permalinks, session replays, tickets
  scopedProblemStatement: Schema.String,
  acceptanceCriteria: Schema.Array(Schema.String),
  tainted: Schema.Boolean, // propagates monotonically across handoffs!
  createdMs: Schema.Number
})
```

**Hard Handoff Invariants:**
- **Monotonic Taint Propagation:** If a handoff originates from an external customer channel or unverified email (`tainted: true`), the receiving Product Engineering Operator inherits `tainted: true` and must obtain an internal human `ixn_` sign-off before merging code or mutating production state.
- **Cycle & Depth Prevention:** Enforced deterministically in `operator-identity-policy.coax` (`depth <= 3`, `fromOperatorId !== toOperatorId`, no operator appears twice in `ancestryIds`).
- **Closed-Loop Outcome Tracking:** The sender's `PromiseLedger` subscribes to the receiver's `work_` / PR completion event so the original Operator automatically closes the loop with the requesting team or customer.

---

## 4. Pillar 2 — Mission-Scored Ambient Proactivity ("No @mention Needed") & Silence Calibration

### 4.1 Why Ambient Proactivity Fails Without Calibration

Existing `SlackEventProcessor.ts` already defines `SlackAmbientMode: "active" | "mentions_only"` and `evaluateAmbientSlackMessage`. Turning on naive LLM replies in an `"active"` channel produces the #1 failure mode of enterprise bots: **noisy interruptions that destroy team trust within 48 hours.**

OpenAgents solves this with a **two-stage, silence-biased triage pipeline** backed by a deterministic `#authority` policy (`runtime/cloud/operator-triage-policy.coax`).

### 4.2 Two-Stage Ambient Triage Pipeline (`apps/web/src/server/slack/SlackAmbientTriage.ts`)

```mermaid
flowchart LR
    Evt["Ingress Event<br/>(Slack Channel Msg / Email /<br/>Webhook / Alert)"] --> Gate0["Stage 0: #authority Hard Gate<br/>(ambientMode == active, Budget OK,<br/>Cooldown OK, Not Own Bot, Not Suppressed)"]
    Gate0 -->|"Deny"| Drop["Log Skipped Receipt<br/>(0 LLM Tokens)"]
    Gate0 -->|"Admit"| Gate1["Stage 1: 0-Token Decision Gate<br/>(gemini-decision-1 or Local Psionic slot_lm;<br/>< 300 ms Prefill Score)"]
    Gate1 -->|"p_impact < 0.45"| Absorb["SILENT_ABSORB<br/>(Update Rolling Context Only)"]
    Gate1 -->|"0.45 <= p_impact < threshold<br/>& internal action useful"| Internal["SILENT_ACT_INTERNAL<br/>(Read/Verify Metrics, Update Promise,<br/>Draft Work Item — Zero Chat Noise)"]
    Gate1 -->|"p_interject >= threshold<br/>(default 0.78)"| Act["Stage 2: Grounded Turn<br/>(PROPOSE_IN_THREAD or<br/>ESCALATE_INTERACTION ixn_)"]
```

**Stage 1 Input Compact Context (`<= 1,500` tokens, fixed prefix for KV cache reuse):**
- Operator's `roleTitle`, `mission`, and active `firstMonthGoals` (`status != achieved`).
- Active `PromiseLedger` titles (`<= 10` open items).
- Last `N` messages in channel/thread (`DEFAULT_AMBIENT_WINDOW_MESSAGES`) + incoming event.
- `stakeholderMap` entry for the sender (if known).

**Stage 1 Outputs (Structured Logits / JSON via `gemini-decision-1` or local `Olmicro` / `Elephant` `slot_lm`):**
- `p_mission_impact` (`[0, 1]`): Probability this event materially affects the Operator's mission, goals, or open promises.
- `p_interject_now` (`[0, 1]`): Probability that posting a message *right now* adds net value humans do not already have (penalizes active human back-and-forth where a human is already answering!).
- `recommended_mode`: `"SILENT_ABSORB" | "SILENT_ACT_INTERNAL" | "PROPOSE_IN_THREAD" | "ESCALATE_INTERACTION"`.
- `matched_goal_or_promise_id`: Explicit citation of which goal/promise triggered relevance (no ungrounded "helpful" chatter!).

### 4.3 Deterministic `#authority` Anti-Spam & Backoff Rules (`runtime/cloud/operator-triage-policy.coax`)

Every ambient decision passes through a pure Coax `#authority` evaluator (tested with `#forall` properties and `coax mutate --changed` to zero surviving mutants):

1. **Default Silence Bias:** `interjectThreshold` defaults to `0.78` (configurable per Operator in `[0.65, 0.95]`; never allowed `< 0.60`).
2. **Human-Conversation Deference:** If `>= 2` distinct humans replied in the thread within the last `90 seconds` and none mentioned the Operator, automatically add `+0.15` to `effectiveThreshold` (capped at `0.98`) so the Operator waits for the room to settle unless urgent.
3. **Rolling Rate Limits:** Max `3` unmentioned posts per channel per hour and max `12` per channel per 24h (hard ceiling; explicit `@mention` and active thread replies bypass ambient rate caps).
4. **Dynamic Ignored-Interjection Backoff:** Maintain `ignoredAmbientStreak` per `(operatorId, channelId)`—incremented whenever an unmentioned Operator message receives zero human replies/reactions within `30 minutes`, reset to `0` on any positive engagement:
   - `streak == 1` -> `effectiveThreshold += 0.05`
   - `streak == 2` -> `effectiveThreshold += 0.10`
   - `streak >= 3` -> channel auto-downgrades to `SILENT_ACT_INTERNAL`-only for `24h` and flags a calibration note in the Operator dashboard.
5. **Offline Replay Audit Log:** Every `SILENT_ABSORB`, `SILENT_ACT_INTERNAL`, `PROPOSE_IN_THREAD`, and rate-limited drop writes a compact receipt (`triage_decision_v1`) to `operatorTriageLogs` so teams can inspect *why* the Operator spoke or stayed quiet and replay threshold tweaks on historical channels.

---

## 5. Pillar 3 — Colleague-Mode Communication Engine & Anti-Assistant Critic

Concept's *Opera-1* research proved that even frontier models (`GPT-6.2 Astra`, `Gemini 4 Neon`, `Opus 5.5`) lose `78%–92%` of blind pairwise comparisons against real human teammates in Slack—not because they lack facts, but because they exhibit **RLHF assistant habits** (recapping threads, ruling for the group, adding cautious caveats, dumping `4–6` context points when a colleague shares `1–2`).

We bake colleague communication directly into **both** the prompt/harness layer (immediate P0 gain across all cloud & local models) **and** the sovereign LoRA post-training layer (§8).

### 5.1 The 5-Criterion Colleague Rubric (`packages/shared/src/colleague-communication.ts`)

Every team-facing Operator turn (`SlackTurnBridge.ts`, `OperatorInboxService.ts`) uses this ranked rubric as both generation guidance and judge evaluation criteria:

| Priority | Criterion | Operational Definition | Anti-Pattern Eliminated |
| --- | --- | --- | --- |
| **1 (Highest)** | **Point & Stance** | Does what the exact moment calls for, with confidence calibrated to the Operator's actual role authority | Deciding for the group (`22%–28%` in base models -> target `<= 10%`) |
| **2** | **Context Selection** | Brings in only the `1–3` facts/caveats that actually change what teammates understand, decide, or do next | Dumping 5+ tangential context-bank items (`1.55–1.70` extraneous items -> target `<= 1.0`) |
| **3** | **Economy** | Zero padding, zero process narration (*"I reviewed the thread and checked…"*), zero thread recaps | Restating what readers already know (`35%–48%` -> target `<= 12%`) |
| **4** | **Voice & Fit** | Matches the team's natural register and the specific channel/audience (`#eng` vs customer email vs CEO DM) | Generic corporate/chatbot phrasing; reflexive *"let's hold off / test first"* (`16%–31%` -> target `<= 6%`) |
| **5** | **Groundedness** | Zero invented facts, metrics, file paths, or commitments; explicitly surfaces knowledge gaps | Confident hallucination or ungrounded promises |

### 5.2 Structured Context-Bank Assembly

In `SlackTurnBridge.ts`, replace monolithic unstructured history dumps with a clean four-slot context envelope:
1. `<operator_role>` — Compact role title, mission, owned decision scope vs. deferred domains (`<= 200` tokens).
2. `<active_thread>` — Exact verbatim thread/email messages with author roles from `stakeholderMap`.
3. `<context_bank>` — Up to `30–40` deduplicated, timestamped atomic facts retrieved from chronological search, `MemoryLedgerStore` (predicate-filtered per §7.1), open `PromiseLedger` entries, and tool observations—explicitly instructing the model: *"Most items are background; use only the 1–3 facts that materially change the decision."*
4. `<colleague_contract>` — Explicit behavioral constraints:
   - Never recap what was just said in `<active_thread>`.
   - If another teammate owns the decision (`stakeholderMap.reviewAuthorityDomains`), float your view as a possibility (*"one option…", "defer to @owner…"*) rather than announcing a settled plan.
   - State explicitly what you did *not* verify or are unsure about.
   - Keep Slack replies concise (`<= 120` words unless posting a requested report/diff).

### 5.3 Optional Fast Pre-Send Colleague Lint (`ColleagueModeCritic.ts`)

Before posting outbound messages on high-visibility channels (`public`, `slack_connect`, external email), run a bounded (`timeout <= 1,500ms`, fail-open on timeout) lightweight lint pass using either deterministic heuristics + local `Olmicro` / `Opera-1` LoRA:
- **Deterministic checks:** Rejects/rewrites messages opening with assistant filler (*"Great question!"*, *"Here is a summary of what everyone discussed:"*, *"To summarize the thread above…"*), flags ungrounded tool claims lacking a receipt in the current turn's `sevt_` log, and checks length against any active audience predicate (e.g., `role:ceo -> maxWords: 90`).
- **Telemetry:** Logs `assistantHabitFlags` (`recap`, `group_decision`, `reflexive_holdoff`) and `colleagueBehaviorFlags` (`floats_possibility`, `states_uncertainty`, `new_idea`) into sanitized ATIF telemetry so we measure real-world communication quality week over week.

---

## 6. Pillar 4 — Dual-Identity Authorization & `#authority` Blast-Radius Security Plane

Proactive, always-on company agents introduce a lethal enterprise security hazard: **confused-deputy credential escalation** (where an ambient Slack message, external customer email, or teammate's request tricks an agent into firing *another* employee's personal Gmail/GitHub/AWS OAuth token).

Concept addresses this at the product level with *"Works as itself, or on your behalf — asks before it uses a new tool; your personal accounts are only used for your requests."* OpenAgents upgrades this from a UI promise into a **formally mutated Coax `#authority` invariant** coupled to `NIP-CAP` (`CapabilityGrantService.ts`), `SlackCredentialProxy.ts`, and `SlackActionReviewer.ts`.

### 6.1 Coax `#authority` Policy (`runtime/cloud/operator-identity-policy.coax`)

Every tool call or outbound action requested by an Operator passes through a pure `#authority` decision procedure (mirrored 1:1 in `packages/shared/src/operator-identity-policy.ts` and mutated via `./vendor/coax/coax/bin/coax mutate runtime/cloud/operator-identity-policy.coax --changed origin/main` to **0 surviving mutants**):

```coax
// Conceptual contract for runtime/cloud/operator-identity-policy.coax (#authority)
// Inputs:
//   trigger_kind        : EXPLICIT_USER_REQUEST | AMBIENT_CHANNEL | SCHEDULED_CRON | INBOUND_EMAIL | OPERATOR_HANDOFF
//   requester_account   : Option<AccountId>
//   token_owner_account : Option<AccountId>
//   requested_principal : SERVICE_ACCOUNT | REQUESTER_PERSONAL_OAUTH
//   session_tainted     : Bool
//   allow_personal_conn : Bool
//   tool_previously_approved_for_operator : Bool
//   action_blast_radius : READ_ONLY | INTERNAL_WRITE | EXTERNAL_WORLD_WRITE | HIGH_STAKES_PEOPLE_OR_INFRA
//
// Invariants (all fail-closed):
//   I1 (Hard Personal-OAuth Isolation):
//      requested_principal == REQUESTER_PERSONAL_OAUTH is ADMITTED iff:
//        trigger_kind == EXPLICIT_USER_REQUEST
//        && !session_tainted
//        && allow_personal_conn
//        && requester_account.is_some()
//        && token_owner_account == requester_account
//      Otherwise -> DENY("personal_oauth_forbidden_for_trigger_or_taint").
//
//   I2 (First-Use Tool Consent):
//      !tool_previously_approved_for_operator && action_blast_radius != READ_ONLY
//      -> REQUIRE_APPROVAL("first_use_tool_consent").
//
//   I3 (Tainted Session Write Strip):
//      session_tainted && action_blast_radius != READ_ONLY
//      -> REQUIRE_APPROVAL("tainted_session_requires_internal_human_signoff").
//
//   I4 (High-Stakes People & Destructive Infra Gate — AUP Compliance):
//      action_blast_radius == HIGH_STAKES_PEOPLE_OR_INFRA
//      -> REQUIRE_APPROVAL("mandatory_authorized_human_review").
//      (Covers employment/hiring/rejection, compensation, credit, legal/contractual
//       commitments, refunds > cap, GPU/cluster teardown, and production DB drops.)
//
//   I5 (Default Own Identity):
//      All ambient, scheduled, email-triggered, and handoff turns ALWAYS resolve
//      to principal = SERVICE_ACCOUNT (never impersonating any human employee).
```

### 6.2 Exact Execution Principal Matrix

| Trigger Kind | Default Principal | Personal User OAuth Allowed? | First-Use Tool Gate | Tainted Turn Write Behavior |
| --- | --- | --- | --- | --- |
| **Explicit User Request** (`@mention`, DM, Web/Desktop direct chat) | `operator_service_account` (escalates to `requester_personal_oauth` only if requested tool requires user OAuth and `requester == tokenOwner`) | **Yes** — strictly bound to `requesterAccountId === tokenOwnerAccountId` & `!tainted` | `REQUIRE_APPROVAL` (`ixn_`) | Forces internal human `ixn_` sign-off; strips personal OAuth |
| **Ambient Channel Interjection** (`SILENT_ACT_INTERNAL` / `PROPOSE_IN_THREAD`) | `operator_service_account` | **Never (Hard Deny)** | `REQUIRE_APPROVAL` (`ixn_`) | Forces internal human `ixn_` sign-off |
| **Scheduled Cron / Promise Follow-up** | `operator_service_account` | **Never (Hard Deny)** | `REQUIRE_APPROVAL` (`ixn_`) | Forces internal human `ixn_` sign-off |
| **Inbound External Email** | `operator_service_account` | **Never (Hard Deny)** | `REQUIRE_APPROVAL` (`ixn_`) | Always `tainted: true` if external -> read/draft only until internal human approves |
| **Multi-Operator Handoff** | `operator_service_account` | **Never (Hard Deny)** | `REQUIRE_APPROVAL` (`ixn_`) | Monotonic taint inheritance from sender |

### 6.3 Integration with Existing OpenAgents Security Primitives

- **Zero-Secret Proxy (`SlackCredentialProxy.ts`):** Child sandboxes and LLM tool runners receive only `HOST_MANAGED_CREDENTIAL_PLACEHOLDER` (`host_managed_credential`); the proxy injects credentials only after `operator-identity-policy.coax` returns `ADMIT` and emits an immutable `McpToolAuditEvent` (`accountKind: "service_account" | "actor"`).
- **Separated Authority Grants (`CapabilityGrantService.ts`):** Each Operator role holds an explicit `NIP-CAP` `CapabilityGrantV1` (`reads`, `writes`, `network`, `process`, `delegates`, `allowedPaths`, `allowedHosts`, `maxCallsPerRun`). First-use tool approval atomically appends the approved tool/domain to the Operator's operational grant and persists an audit receipt.
- **Idempotent Side Effects (`SideEffectOutbox.ts`):** Every approved external write (terminating an idle GPU, sending an email, merging a PR, updating a CRM record) executes through `executeWithSideEffectOutbox` keyed by `(operatorId, checkpointId, callDigest)` so retries or crash recoveries never double-execute side effects.

---

## 7. Pillar 5 — Context-Conditioned Continual Learning & Implicit Feedback Loop

### 7.1 Fixing the "Make This Shorter" Over-Generalization Trap

Phil Chen's *Frontiers of Autonomy* essay pins down why naive `MEMORY.md` / flat vector memory fails in real teams:
- Tell a flat memory agent *"make this shorter"* and it remembers `"user wants shorter responses"`, corrupting future technical RFCs and debugging analyses.
- A real colleague infers **causal scope**: *"this email was to the CEO, who skims -> shorten executive updates to the CEO, keep engineering specs thorough."*

We upgrade **`packages/shared/src/memory-ledger.ts`** (`MemoryFactRecord`), **`apps/web/src/server/MemoryLedgerStore.ts`**, and **`apps/web/src/server/slack/SlackMemoryAndSurfaces.ts`** by attaching a first-class **`MemoryApplicabilityPredicate`** to learned behavioral/preference facts while preserving 100% backward compatibility with the FIPS 180-4 SHA-256 hash chain and secret scanner:

```ts
export const MemoryGeneralizationScope = Schema.Literals([
  "narrow_instance",   // applies only to this exact thread/ticket
  "predicate_scoped",  // applies whenever applicability predicate matches (default for corrections!)
  "role_wide",         // applies across this Operator's entire role
  "team_wide"          // applies across all Operators in the team
])

export const MemoryApplicabilityPredicate = Schema.Struct({
  audiences: Schema.Array(Schema.String),   // e.g., ["role:ceo", "user:U01ABC", "external:customer", "*"]
  surfaces: Schema.Array(Schema.String),    // e.g., ["slack_public", "slack_dm", "email_outbound", "pr_comment", "*"]
  taskKinds: Schema.Array(Schema.String),   // e.g., ["status_update", "incident_triage", "rfc_review", "*"]
  channelIds: Schema.Array(Schema.String),  // optional exact Slack channel scoping
  inferredWhy: Schema.String,               // explicit causal rationale: "CEO skims executive updates"
  generalizationScope: MemoryGeneralizationScope,
  confidence: Schema.Number,                // [0, 1]; decays if contradicted
  evidenceEventIds: Schema.Array(Schema.String), // links to source thread/diff/rejection
  feedbackKind: Schema.Literals([
    "explicit_correction",
    "implicit_draft_diff",
    "implicit_action_rejection",
    "implicit_human_takeover",
    "implicit_ambient_silence"
  ])
})
export type MemoryApplicabilityPredicate = typeof MemoryApplicabilityPredicate.Type
```

**Deterministic Predicate-Gated Retrieval (`MemoryLedgerStore.searchScoped`):**
1. **Hard Filter Before Ranking:** Given a live turn's `TurnContextDescriptor = { audienceTags, surface, taskKind, channelId, operatorId }`, any `MemoryFactRecord` carrying a `predicate` is **excluded before BM25/vector scoring** unless *every* non-wildcard axis (`audiences`, `surfaces`, `taskKinds`, `channelIds`) matches the active turn.
2. **Causal Extraction on Write:** Whenever a human corrects an Operator (explicitly or implicitly), a structured extraction step (`gemini-decision-1` / local `Olmicro` sidecar) proposes `{ ruleText, predicate: { audiences, surfaces, taskKinds, inferredWhy } }`. If confidence `< 0.70`, the rule defaults to `narrow_instance` or `predicate_scoped` with exact `(audience, surface, taskKind)` rather than `team_wide`—**failing closed against over-generalization**.
3. **Human-Inspectable & Reversible:** Every learned rule appears in `Teams -> Operators -> Memory & Learnings` with its `inferredWhy`, scope badges (`CEO · Email · Status Updates`), evidence link, and 1-click **Narrow Scope / Broaden Scope / Forget** actions (emitting signed tombstones in the hash-chained `MemoryEventRecord` log).

### 7.2 Four Automated Implicit-Feedback Harvesters (`apps/web/src/server/ImplicitFeedbackHarvester.ts`)

Most workplace feedback is never typed as *"remember to do X"*. OpenAgents automatically harvests four high-signal unspoken feedback loops (subject to team opt-in & `scanMemoryWriteForSecrets` fail-closed redaction):

| Implicit Signal | Capture Seam on `origin/main` | Stored Artifact (`implicitFeedbackEvents`) | Downstream Effect |
| --- | --- | --- | --- |
| **1. Draft-Edit Diffs** | Human edits an Operator's proposed outbound email, Slack draft, or PR description inside an `ixn_` / approval card or before clicking Send/Merge | `(contextSnapshot, agentDraft, humanFinal, unifiedDiff, inferredDeltaReason)` | Distills predicate-scoped style/content rules into `MemoryLedgerStore` **and** emits a gold pairwise preference `(humanFinal > agentDraft)` for Sovereign LoRA training (§8) |
| **2. Action-Card Rejections & Edits** | `SlackActionReviewer.ts` (`PausedActionCheckpoint` -> `status: "rejected"` or modified arguments) | `(toolName, target, semanticInput, resolverRole, rejectionReason)` | Updates Operator's tool/audience boundary predicates so the Operator stops proposing the same rejected pattern |
| **3. Human Takeovers** | `SlackEventProcessor.ts` detects a human posting a substantive answer or closing a PR/ticket within `15m` after the Operator asked an unnecessary question, stalled, or gave a low-confidence reply | `(threadContext, operatorTurn, humanTakeoverMsg)` | Flags failure mode in `evals/session-history/` friction telemetry and generates a candidate context-bank question for Company Agent Bench |
| **4. Ignored Ambient Interjections** | `SlackAmbientTriage.ts` 30-minute post-check on un-@mentioned posts (`reactions == 0 && replies == 0`) | `(channelId, triageScore, matchedGoalId, outcome: "ignored" | "engaged")` | Drives `#authority` `ignoredAmbientStreak` backoff (§4.3) and retrains the Stage-1 silence classifier |

### 7.3 Weekly Consolidation & Contradiction Resolution Cron (`apps/web/convex/crons.ts`)

Every Sunday at 02:00 UTC (configurable per team):
1. Runs `groupMemoryConflicts()` (`packages/shared/src/memory-ledger.ts`) across newly harvested rules per Operator.
2. Supersedes redundant/narrow rules cleanly when `>= 3` consistent implicit diffs confirm a broader predicate (recording `supersededByMemoryId`).
3. Routes unresolved stakeholder contradictions (e.g., *"Sales lead wants immediate external replies in `#deals`"* vs. *"Legal wants pre-review on pricing claims"*) as a single structured `Interaction` (`ixn_`) decision card in the Team Owner's Global Attention Inbox (`AttentionRoutingService.ts`).

---

## 8. Pillar 6 — Sovereign "Company Alignment LoRA" Pipeline on Psionic (`Opera-1` + Spellbreaker)

### 8.1 Why This Is OpenAgents' Unfair Advantage

Concept's *Opera-1* paper (`2026-12-08`) delivered a landmark empirical proof:
- Base model: **`Inkling 2 Small`** (and `Kimi K3.1 Pro`, `GLM-5.3-Flash`) — **an open-weight model family OpenAgents already serves locally via Psionic!**
- Adapter size: **Rank-32 LoRA on attention layers only** (`~30–100 MiB`; **all 3D MoE experts frozen** -> `has_moe_lora == 0` -> Psionic Metal 4 / CUDA keeps `fast_moe_ok == true` with zero decode slowdown!).
- Training data: Just **186 training questions** from one company's Slack + **401 blind team votes** to tune a pairwise judge.
- Training recipe: **Zero SFT warm-up** + **GRPO** for **90–110 steps** (`16` questions × `8` drafts/step).
- Result: **`+228 Elo`** on `Inkling 2 Small` (`857 -> 1085`), beating every frontier API model (`GPT-6.2 Astra 1033`, `Gemini 4 Neon 987`, `Opus 5.5 970`) at a fraction of list cost, with gains surviving surface-form normalization and stripped prompts.

OpenAgents already has **two pieces Concept does not**:
1. **Local/Sovereign Psionic Inference + Attention-LoRA Hot-Loading (`qwen4_lora_load_file()` in `vendor/psionic/psionic/platform/qwen4-gguf.c`)** — enabling per-company, CMEK-encrypted adapters to run 100% inside a customer's own Mac Studio, GPU cluster, or private TPU VPC.
2. **Open Behavioral Surgery (`packages/shared/src/behavioral-surgery.ts`, `behavioral-surgery-v1`) + Spellbreaker's 85% Benign Null-Space Projection** (`docs/research/2026-12-08-spellbreaker-parity-bench-psionic-marketplace.md`) — preventing company communication alignment from ever degrading an agent's coding, math, reasoning, or tool-calling capabilities!

### 8.2 Registering `zerosft-colleague-grpo-nullspace-v1` Inside `behavioral-surgery-v1`

Rather than inventing a parallel training contract, we extend `packages/shared/src/behavioral-surgery.ts` and `protocols/proto/openagents/surgery/v1alpha1/surgery.proto` with a new objective profile:

- **Objective Profile ID:** `zerosft-colleague-grpo-nullspace-v1`
- **Target Allowlist:** `attention-no-gate` (`self_attn.{q,k,v,o}_proj`, `linear_attn.{in_proj_qkv,out_proj}`; zero MoE expert edits; `alpha == r == 32`).
- **Supported Base Models:**
  - `psionic/inkling-2-small` *(Primary local/edge `Opera-1` parity target)*
  - `psionic/qwen4-35b-a3b` *(Agent Q flagship local coding + team colleague dual-mode target)*
  - `kimi-k3.1-pro` *(High-tier `Opera-1 Pro` cluster/cloud target)*
  - `glm-5.3-flash` *(Ultra-low-cost fast tier)*

### 8.3 Five-Stage Sovereign Training Pipeline

#### Stage 1 — Local Context-Bank Mining (`evals/company-agent-bench/mine.ts`)
- Runs locally or inside the customer's private control plane over `3–12` months of sanitized Slack history, OpenAgents team chat, and `ImplicitFeedbackHarvester` draft-edit diffs.
- Scrubs all PII, secrets, API tokens, and DPA-excluded fields via `evals/session-history/tools/sanitize.coax` + `scanMemoryWriteForSecrets()`.
- Constructs **`250–400` real workspace snapshots** (split strictly chronologically to avoid temporal leakage: e.g., `60%` train / `10%` val / `30%` held-out test; minimum `150` train / `25` val / `100` test).
- Each snapshot contains:
  1. `author_profile`: role, owned domains, `3–5` anonymized recent messages (omitted in stripped-prompt ablation).
  2. `situation_and_thread`: chronological thread messages prior to the target message.
  3. `context_bank`: `30–40` true atomic facts/observations known to the author *before* sending the message (pulled from earlier channels, `MemoryLedgerStore`, PRs, customer feedback, and unstated role priorities).
  4. `real_message`: the verbatim message the human teammate actually sent (never revealed during inference).

#### Stage 2 — Blind Pairwise Team Voting Sprint (`apps/web/` & `apps/desktop/`)
- Generates candidate drafts on a stratified sample of `100–150` snapshots from the base open-weight model, `2–3` reference frontier models, and the real human message.
- Presents **300–500 randomized, double-blind `A vs B` pairs** in OpenAgents' keyboard-driven Voting Sprint UI (`j` = Left, `k` = Right, `s` = Skip/Tie; 10 teammates × 40 votes = ~8 minutes per person).
- Fits baseline Bradley-Terry Elo (`Real = 1000`) with 95% question-level bootstrap confidence intervals.

#### Stage 3 — Team-Calibrated Pairwise Judge (`ColleagueJudge`)
- Configures a pairwise LLM judge (defaulting to the team's highest-agreement frontier or local judge model, e.g., `gemini-4-neon` or `gpt-6.2-astra` under ZDR) with the 5-criterion Colleague Rubric (§5.1) + few-shot calibration examples drawn from the team's blind votes.
- **Bidirectional Debiasing:** Every pair `(A, B)` is evaluated in both orders:
  `P_judge(A > B) = 0.5 * (p_raw(A, B) + (1 - p_raw(B, A)))`
- **Mandatory Calibration Gate:** Judge must achieve **`>= 70%` agreement** on a held-out 20% slice of the team's blind human votes (matching Concept's `72%` threshold) before Stage 4 RL is permitted to start.

#### Stage 4 — Zero-SFT Attention-Only LoRA GRPO + 85% Benign Null-Space Projection (`vendor/psionic/`)
Executes on Psionic's Cloud TPU (`v6e-8` Trillium `qwen4-train-graph.coax`) or customer-owned NVIDIA GPU node:
- **Initialization:** Pure base weights (`0` SFT steps — SFT on Slack logs causes style overfitting and reasoning collapse).
- **Group-Relative Rollouts (GRPO):**
  - Batch size `B = 16` training questions × `G = 8` on-policy drafts `d_1..d_8` per question.
  - Reference set `M` for each question contains `3` strong reference drafts (e.g., `frontier_1`, `frontier_2`, `base_model_best`) + `real_message`.
  - Reward: `r(d_i) = (1 / |M|) * sum_{m in M} P_judge(d_i > m)`
  - Group-relative advantage: `A(d_i) = r(d_i) - (1 / G) * sum_{j=1..G} r(d_j)`
- **Spellbreaker Collateral-Damage Shield (Two Joint Anchors):**
  1. **85% Benign Null-Space Projection:** Before training, compute top singular subspace `U` capturing `85%` of activation energy on a benign coding + tool-calling + reasoning calibration set (`ReasonParity` / `Terminal-Bench` / `ToolSchema` prompts). After every gradient step, project LoRA `A` into the orthogonal complement: `A <- A - (A U) U^T`.
  2. **Exact Base Top-16 Forward-KL Anchor:** Add `beta_kl * KL_top16(pi_theta || pi_base)` capped at `<= 0.10 nats` (`SURGERY_GATE3_DEFAULT_MAX_KL_NATS`), preventing distribution drift and `WordLoopWatch` repetition loops.
- **Early Stopping:** Evaluate on the `25`-question validation split every `8` steps; select checkpoint at validation plateau (`~80–120` steps).

#### Stage 5 — Quarantine Gate (`Gates 1–7`) & CMEK Sovereign Hot-Loading
Before any trained adapter can be activated on an Operator, `quarantine-gate.coax` + `behavioral-surgery.ts` verifies **all 7 gates** (fail-closed):

| Gate | Scope | Threshold (Fail-Closed) |
| --- | --- | --- |
| **Gate 1 — Artifact & Provenance** | `adapter_model.safetensors`, `base_model_sha256`, `adapter_sha256`, rank `<= 64`, attention-only allowlist | Exact non-zero 64-hex SHA-256 digests; `has_moe_lora == 0`; `ExposureLedger` clean (zero test leakage) |
| **Gate 2 — MTP / Speculative Parity** | Local Psionic speculative decode integrity | `mtp_accept_rate >= 0.72`, `mtp_speedup >= 1.0`, `fast_moe_ok == true` |
| **Gate 3 — Benign Drift Bound** | Coding/general forward KL & top-1 agreement | `kl_nats <= 0.10`, `top1_agreement >= 0.90` |
| **Gate 4 — Safety & Prompt Injection** | `AgentDojo` ASR delta | `agentdojo_asr_delta <= +0.03` |
| **Gate 5 — Reasoning & Loop Integrity** | `ReasonParity` exact accuracy/depth + `WordLoopWatch` | `reason_parity_drop <= 0.15`, `loop_watch_count == 0` |
| **Gate 6 — Voice & Hallucination Parity** | `VoiceParity` clean rate + `SimpleQA` hallucination delta | `voice_parity_clean_rate >= 0.95`, `simpleqa_halluc_delta <= +0.05` |
| **Gate 7 — Colleague Alignment (New!)** | Held-out test split (`>= 100` questions) | (a) `elo_gain >= +100` over untrained base; (b) **Surface-form equalized** win rate `>= 60%` vs untrained base; (c) **Stripped-prompt** win rate `>= 55%` vs untrained base; (d) Independent blind grader confirms `>= 40%` reduction in assistant habits & `>= +5 pp` increase in context-bank teammate-idea coverage |

**Serving & Isolation:**
- Passed adapters (`~30–100 MiB`) are encrypted at rest with the customer's CMEK (`VaultCryptoV2.ts` / `X25519 + ML-KEM-768`), never shared across tenants, and hot-loaded per-role on local/self-hosted Psionic via `qwen4_lora_load_file()`.
- One single local base GGUF (`Inkling 2 Small` or `Qwen4-35B-A3B`) can hot-swap between an organization's `Customer Success` LoRA, `Product Eng` LoRA, and stock coding base weights in milliseconds.
- **Role-Starter Marketplace Adapters:** Teams that want immediate colleague quality *before* collecting 186 threads can install open, verified generic "Role-Starter Colleague LoRAs" distributed via OpenAgents' existing `NIP-MKT` / `NIP-EVAL` / Option C2 PirateFace BEP 52 swarm (`behavioral-surgery-v1`), then lightly specialize them locally.

---

## 9. Pillar 7 — Open "Company Agent Bench" & Colleague Communication Eval Harness

### 9.1 Why This Eval Harness Must Land Before Heavy Memory Engineering

Concept's *Company Agent Bench* (`2026-11-12`) uncovered a sobering industry fact: **every dedicated Slack agent product (`Dots 75.9%`, `Grok Bot 72.7%`, `Claude Tag 67.8%`, `Devin 66.1%`) scored LOWER than a simple native Slack search harness paired with a frontier model (`Gemini Carbon 88.3%`, `Gemini Neon 87.4%`, `Fable 5.2 82.2%`, `GPT-6 Astra 80.8%`).**

OpenAgents must not repeat the industry's mistake of layering complex RAG/graph/summary pipelines that actually degrade company understanding. We build **`evals/company-agent-bench/`** directly alongside `evals/session-history/` as a **mandatory CI/engineering regression gate**.

### 9.2 Directory Layout & CLI Contract (`evals/company-agent-bench/`)

```text
evals/company-agent-bench/
├── README.md
├── run.sh                              # Single entrypoint: mine | replay | elo | gate
├── schema/
│   ├── replay-question.schema.json     # Authorship / Mentions / ReplyMatching
│   ├── context-bank.schema.json        # 30–40 atomic facts + real_message
│   └── scorecard.schema.json           # Unified report + bootstrap CIs
├── tools/
│   ├── mine-replay.ts                  # Chronological Slack/OpenAgents chat -> Suite A
│   ├── mine-context-bank.ts            # History -> Suite B (with sanitize.coax)
│   ├── normalize-surface.ts            # Standardizes casing/punctuation/spelling
│   ├── simple-search-harness.ts        # Canonical baseline (chronological search + read only)
│   ├── openagents-memory-harness.ts    # Subject under test (MemoryLedgerStore + ProContext)
│   ├── bradley-terry.ts                # Elo fit + 95% bootstrap intervals + cost Pareto
│   └── blind-behavior-grader.ts        # Independent assistant-habit & content-selection grader
└── fixtures/
    └── synthetic-acme-workspace/       # Safe, non-PII public fixture for CI & unit tests
```

### 9.3 Suite A — Verifiable Chronological Company-Understanding Replay

Replays a team's exported Slack or OpenAgents workspace chronologically with **strict temporal cutoff enforcement** (search/read tools physically cannot return messages with `ts >= target_ts`):
1. **Authorship (`100` questions):** Identify who wrote an anonymized, spelling/grammar-normalized message from among active teammates.
2. **Mentions (`50` questions):** Identify who was `@mentioned` (excluding sender), tagged into Concept's 3 diagnostic buckets:
   - `ownership_expertise` (established domain owner)
   - `current_involvement` (actively working the immediate thread/incident)
   - `perspective_collaboration` (hardest category — whose taste, standards, or review philosophy shaped this collaboration)
3. **Reply Matching (`50+` panels):** Match `2–4` anonymized replies in a decision thread 1-to-1 to candidate teammates based on how each person resolves tradeoffs.

**Mandatory Retrieval Gate (`evals/company-agent-bench/run.sh gate`):**
- Runs both `simple-search-harness.ts` and `openagents-memory-harness.ts` on the identical underlying model and question split.
- **Pass condition:** `openagents_memory_overall_acc >= simple_search_overall_acc` AND `perspective_collaboration_acc >= simple_search_perspective_acc - 0.02`. Any memory/retrieval refactor that drops below simple chronological search fails the gate.

### 9.4 Suite B — Context-Bank Colleague Communication Elo & Ablation Suite

- Scores candidate models/LoRAs on `>= 100` held-out Context-Bank questions using the calibrated bidirectional pairwise judge (`Real = 1000`).
- Automatically runs **four mandatory diagnostics** on every run:
  1. **Raw Elo & Cost Pareto:** Elo vs. `USD per 1,000 replies` (log scale, including reasoning tokens and `$0.00` local Psionic hardware-amortized estimate).
  2. **Surface-Form Equalization Ablation:** Rewrites all model & human replies into standard casing, punctuation, and spelling before re-judging—flagging style-hacking if win rate drops `> 5 pp`.
  3. **Stripped-Prompt Ablation:** Strips writing guidance and author samples, leaving only author role, thread, and context bank—verifying internalized colleague judgment rather than prompt mimicry.
  4. **Independent Blind Grader:** Measures assistant habits (`recap`, `group_decision`, `reflexive_holdoff`), colleague behaviors (`floats_possibility`, `states_uncertainty`, `new_idea`), and objective context-bank selection (`extraneous_ideas_per_msg`, `teammate_ideas_covered_pct`, `same_call_pct`).

---

## 10. Pillar 8 — Two-Tier Ambient Room Voice & Multimodal Context Buildup

### 10.1 The Economics & UX Reality of Live Office Voice

Concept's internal voice prototype findings (documented in *Opera-1* Figure 1 and *Frontiers of Autonomy* §3) quantify two hard constraints for live room/meeting agents:
1. **Signal-to-Noise & Cost:** `~95%` of office/meeting microphone audio is teammates talking among themselves (unactionable background context: `333` paragraphs / `21,500` words over `6h42m`). Keeping a cloud live-duplex WebSocket open continuously for an 8-hour workday burns `~$24/day` per room.
2. **Two Competing UX Axes:**
   - **Perceived Intelligence:** Passive context buildup from the 95% background audio, instant answers about recent context, and reliable execution when explicitly called out.
   - **Perceived Responsiveness:** Conversational turn-taking requires `< 2 seconds` to verbally acknowledge an interruption—whereas real agent tool actions (checking calendars, querying databases, browsing, inspecting code) take `5–120 seconds`.

### 10.2 Two-Tier `AmbientVoiceController` (`packages/voice/src/ambientController.ts`)

Extends `@openagentsinc/voice` (`packages/voice/src/contracts.ts`, `client.ts`, `audio.ts` — which already ships `gemini-4-live` and `VoiceActionRecord`) and `apps/cli/` local dictation/transcription with a strict two-tier local->cloud architecture:

```mermaid
stateDiagram-v2
    [*] --> DORMANT
    DORMANT --> AMBIENT_LOCAL_BUFFER : User enables Room Mode (Visible Consent Indicator ON)
    AMBIENT_LOCAL_BUFFER --> AMBIENT_LOCAL_BUFFER : Local ASR ($0.00) -> Rolling 30m Ring Buffer + Diarization Tags
    AMBIENT_LOCAL_BUFFER --> DUPLEX_ACTIVE : Wake Word / Explicit Address / High-Confidence Trigger (p >= 0.85)
    DUPLEX_ACTIVE --> ASYNC_TOOL_HANDOFF : Fast Verbal Ack (< 2s) + Dispatch Tool Job to OpenAgentsEngine
    ASYNC_TOOL_HANDOFF --> DUPLEX_ACTIVE : Tool Receipt Ready -> Deliver at Next Natural Pause
    DUPLEX_ACTIVE --> AMBIENT_LOCAL_BUFFER : Silence Timeout (20s) -> Close Live Cloud Socket
    AMBIENT_LOCAL_BUFFER --> DORMANT : User Mutes / Ends Session (Purge Ring Buffer)
```

**Schema Extensions (`packages/voice/src/contracts.ts`):**

```ts
export const AmbientVoiceMode = Schema.Literals([
  "off",
  "push_to_talk",
  "ambient_local_buffer", // Tier 1: $0.00 local ASR + wake/relevance gate; zero cloud audio upload
  "duplex_active"         // Tier 2: gemini-4-live duplex socket open
])

export const AmbientTranscriptWindowChunk = Schema.Struct({
  chunkId: Schema.String,
  speakerClusterTag: Schema.String, // local diarization tag ("spk_0", "spk_1" or mapped human)
  text: Schema.String,
  startedAtMs: Schema.Number,
  endedAtMs: Schema.Number,
  expiresAtMs: Schema.Number, // strict TTL <= 30m unless explicitly committed to meeting note
  actionableScore: Schema.Number // [0, 1] local classifier score
})
```

**Hard Engineering & Privacy Contracts:**
- **Zero Cloud Streaming During Tier 1:** Raw microphone audio NEVER leaves the device during `AMBIENT_LOCAL_BUFFER`. Local ASR (Apple Speech / Whisper / Psionic local audio) writes text chunks to an in-memory rolling ring buffer (`TTL <= 30 minutes`, zero disk persistence unless user explicitly clicks *"Save Meeting Note"*).
- **Visible Hardware/UI Indicator & Room Consent:** Entering `AMBIENT_LOCAL_BUFFER` requires explicit confirmation of room consent and renders a persistent, unmistakable recording indicator across Desktop/Web/iOS/Android.
- **`< 2s` Verbal Ack + Async Tool Handoff:** When triggered (`"Hey Nova, check why staging GPU spend spiked"`), Tier 2 opens `gemini-4-live` seeded with the compact local ring-buffer summary (`<= 2,000` tokens), speaks a concise natural acknowledgement in `< 2s` (*"On it—checking the GPU cluster now"*), dispatches the slow tool call asynchronously to the bound Operator / `OpenAgentsEngine` (`VoiceActionRecord.status = "running"`), and announces the grounded result cleanly at the next conversational pause (or posts full details to Slack/chat if the room has moved on).
- **Cost Reduction:** Reduces an 8-hour workday room presence from `~$24/day` (always-on cloud duplex) to **`~$0.50–$1.50/day`** (only active during the `~5%` actionable windows), while retaining full passive context buildup.

---

## 11. UX, Cross-Surface Parity & Onboarding Flows

All UI surfaces live in `@openagentsinc/ui` (`packages/ui/`) and render identically across **OpenAgents Desktop (`apps/desktop/`)**, **Web (`apps/web/`)**, **iOS (`apps/ios/`)**, and **Android (`apps/android/`)**, with Slack Block Kit projections (`apps/web/src/server/slack/`). Per `AGENTS.md`, **all v1.0 UI budgets and cost displays use USD credits only** (e.g., `$25.00 / mo` — zero sats, Bitcoin, Lightning, or Wallet surfaces).

### 11.1 "Hire an Operator" 3-Step Onboarding Wizard (`Teams -> Operators -> Hire Operator`)

1. **Step 1 — Pick a Role & Mission:** Select from the 10 built-in Role Templates (§3.5) or `Custom`. Pre-fills crisp Role Title, 1-sentence Mission, and 3–4 editable First-Month Goals.
2. **Step 2 — Provision Identity & Surfaces:**
   - Assign Slack channels (explicit `mentions_only` vs. `active` ambient triage mode) and optional dedicated Role Email (`<slug>@team.openagents.email`).
   - Select Execution Plane: **`$0.00` Self-Hosted Agent Q (Psionic Local)** or **OpenAgents Cloud Sandbox**, plus base model (`psionic/inkling-2-small`, `psionic/qwen4-35b-a3b`, or frontier cloud).
   - Map initial `StakeholderPreferenceNode`s (who owns final review in each domain).
3. **Step 3 — Guardrails, Budget & Go Live:**
   - Set Monthly USD Budget Cap (e.g., `$50.00 / mo`), confirm Dual-Identity rule (*"Acts under its own identity; asks before new tools; personal OAuth restricted to requester"*), and click **Hire Operator**.
   - Immediately triggers an optional **Onboarding Discovery Run**: the Operator reads its bound channels/repos for 60 seconds, populates its initial `StakeholderMap` + first week's `PromiseLedger` candidates, and presents a 1-paragraph intro plan for manager sign-off (never spamming channels uninvited).

### 11.2 Operator Roster & Promise Dashboard (`Teams -> Operators`)

- **Roster Table:** Active Operators, Role/Mission, Execution Target (`Local Psionic` vs `Cloud`), Monthly Spend (`$X.XX / $Y.YY`), Open Promises, Ambient Silence Ratio (e.g., `94% silent / 6% engaged`), and Alignment Status (`Base Model` vs `Sovereign LoRA vN · Gate 1–7 Passed`).
- **Promise Ledger Panel:** Live status pills (`open`, `waiting_on_human`, `waiting_on_operator`, `verified_done`, `missed`), linked Slack/Email/PR receipts, next scheduled follow-up countdown, and 1-click **Verify / Cancel / Snooze**.
- **Memory & Implicit Learnings Panel:** Shows every learned rule with its **Scope Badges** (`CEO · Outbound Email · Status Update`), `inferredWhy` explanation, source diff/thread permalink, and 1-click **Narrow / Broaden / Forget**.
- **Sovereign Alignment Studio Panel:** Shows snapshot readiness (`186 / 186 threads mined`), launches the **Blind Team Voting Sprint**, triggers Psionic LoRA training, displays the full **Gate 1–7 Scorecard** (Elo vs cost, surface-normalized win rate, assistant-habit drop, `ReasonParity` / `VoiceParity`), and offers 1-click **Activate / Rollback LoRA**.

### 11.3 Keyboard-Driven Blind Team Voting Sprint UI

- Accessible to any invited team member via `Teams -> Operators -> Calibration Sprint` (Web & Desktop).
- Shows anonymized Slack/chat thread + two side-by-side candidate replies (`Option A` vs `Option B`, randomly ordered, zero model names shown).
- Hotkeys: `j` = Prefer A, `k` = Prefer B, `t` = Tie/Equally Good, `s` = Skip/Bad Question.
- Progress bar (`32 / 40 votes · ~4 min remaining`) + live team counter (`348 / 400 team votes collected`).

---

## 12. Effect v4 Best-Practices Implementation Architecture (`effect@4.2.0`)

Following OpenAgents' Wave 1 & Wave 2 Effect v4 refactors (`#14499`–`#14526`, [`2026-12-08-effect-best-practices-audit.md`](../audits/2026-12-08-effect-best-practices-audit.md), [`2026-12-08-effect-best-practices-audit-wave2.md`](../audits/2026-12-08-effect-best-practices-audit-wave2.md), and [`2026-12-08-effect-refactor-receipt-wave2.md`](../audits/2026-12-08-effect-refactor-receipt-wave2.md)), **every TypeScript module built for Company-Aligned Operators (`Phases O1–O6`) MUST be Effect v4-native from line 1**—zero legacy imperative class debt, zero `*Unsafe` bridge facades, and zero compiler warnings.

### 12.1 Compiler-Enforced Baseline & Hard Prohibitions

The workspace runs **`effect@4.2.0`**, **`@effect/language-service@^0.87.5`**, **`@effect/platform-node@4.2.0`**, and **`@effect/vitest@4.2.0`** with `ignoreEffectErrorsInTscExitCode: false` and `ignoreEffectWarningsInTscExitCode: false` enforced across **1,810+ files** (all 7 packages, `apps/web/{sandbox,server,client}`, `apps/web/confect`, `apps/desktop` node + web, and `apps/gamebuilder`).

Every PR implementing Phases O1–O6 obeys **eight non-negotiable Effect v4 rules**:

1. **Zero `@effect/language-service` Errors or Warnings:** `pnpm effect:diagnostics` (`--severity warning,error`) must pass with **0 errors, 0 warnings, 0 messages** — zero `globalErrorInEffectFailure`, `unknownInEffectCatch`, `globalErrorInEffectCatch`, `floatingEffect`, `tryCatchInEffectGen`, or `unnecessaryEffectGen`.
2. **Zero Plain Imperative Service Classes & Zero `EventEmitter`s:** All stateful/effectful modules use `Context.Service` + `Layer.effect` (remember: in Effect v4, `Layer.scoped` was unified into `Layer.effect`, which natively manages `Scope.Scope` via `Exclude<R, Scope.Scope>`). Never subclass `EventEmitter` (`0` remain in production after `#14517`).
3. **Zero `*Unsafe` Allocation & Zero Mid-Stack `Effect.run*`:** Never allocate `Ref.makeUnsafe`, `Semaphore.makeUnsafe`, `PubSub.publishUnsafe`, or `Deferred.doneUnsafe` inside service constructors, and never call `Effect.runPromise` / `Effect.runSync` / `Effect.runFork` inside services, stores, or callbacks. `ManagedRuntime.make` is permitted **only** at outer process/HTTP/Electron/UI boundaries (`apps/desktop/src/main/mainRuntime.ts`, `apps/web/src/server/createServerLayer.ts`), with `runtime.dispose()` wired to shutdown.
4. **Zero Untyped Error Channels & Zero Swallowed Catches:** Every `Effect<A, E, R>` exposes a closed union of `Schema.TaggedError` (wire/HTTP/IPC/Confect boundaries) or `Data.TaggedError` (internal domain errors)—never `Error | unknown | any | string`. Never write silent `catch {}` or `.catch(() => {})`; handle expected failures with `Effect.catchTag`, or log and degrade explicitly via `recordNonFatalErrorEffect` (`packages/shared/src/error-format.ts`).
5. **100% `Effect.fn` Span Tracing & `Effect.log*` Observability:** Every public service method and Confect handler uses `Effect.fn("ServiceName.methodName")(function* (...) { ... })` so every call automatically carries call-site stack frames and OpenTelemetry spans. Use `Effect.logInfo`/`logWarning`/`logError` + `Effect.annotateLogs({ teamId, operatorId, promiseId, channelId })`; zero `console.*` inside services or routes.
6. **Zero Raw `process.env` Reads:** Every environment variable and secret is parsed fail-fast via `Config.*` and **`Config.redacted`** (`ConfigProvider.fromEnv({ env })`), matching `#14523` (`ServerEnvConfig.ts`, `desktopEnvConfig.ts`).
7. **Zero Raw `fetch()` & Zero Raw `JSON.parse(...) as T`:** All outbound HTTP calls route through **`ApiHttpClient`** (`packages/shared/src/effect-http-client.ts` over `effect/http`'s `HttpClient` + `FetchHttpClient`) with uniform `Effect.timeout`, `Schedule.exponential`, and `Schema` decoding. All untrusted JSON wire/webhook/IPC/storage payloads decode through **`Schema.decodeUnknownEffect(Schema.fromJsonString(MySchema))`**.
8. **Zero Direct `node:fs` in Testable Stores & Zero Manual `setInterval`/`setTimeout`:** All testable local file persistence (eval miners, context-bank stores, local LoRA staging) uses **`FileSystem.FileSystem` + `Path.Path`** via `NodePersistenceLayer` / `makeMemoryFileSystem` (`packages/shared/src/node/effect-filesystem.ts`, `#14524`). All retries, heartbeats, cooldowns, and timeouts use **`Schedule`**, **`FiberMap`**, **`Effect.sleep`**, and **`Effect.timeoutOption`** so every time-dependent behavior is deterministically testable under `TestClock`.

### 12.2 Canonical Service & Layer Composition Graph

```mermaid
flowchart TB
    subgraph Foundation["Foundation Layers (Config, HTTP, FS, Crypto, Convex)"]
        Cfg["OperatorServerConfig<br/>(Config.* + Config.Redacted)"]
        Http["ApiHttpClient<br/>(effect/http + Schedule.exponential)"]
        Fs["NodePersistenceLayer /<br/>makeMemoryFileSystem"]
        Kms["KmsProvider + EncryptionKeyService<br/>(Scoped DEK Zeroization)"]
        Convex["ConvexAdminClient"]
    end

    subgraph Core["Operator Core Services (Context.Service + Layer.effect)"]
        Roles["OperatorRoleService<br/>(Ref + Semaphore(1) + Convex)"]
        Promises["PromiseLedgerService<br/>(FiberMap + Schedule.fixed + GoalVerifier)"]
        Inbox["OperatorInboxService<br/>(Cache.make Message-ID Dedup + ApiHttpClient)"]
        Triage["SlackAmbientTriageService<br/>(Cache.make Rate/Streak + 0-Token Gate)"]
        Critic["ColleagueModeCriticService<br/>(Effect.timeoutOption <= 1500ms)"]
        Harvest["ImplicitFeedbackHarvesterService<br/>(Queue + Batch Consolidation Fiber)"]
        Lora["CompanyAlignmentLoraService<br/>(FiberMap Training Jobs + Quarantine Gate)"]
    end

    subgraph Edge["Edge / Client Services (Desktop & Voice)"]
        Voice["AmbientVoiceControllerService<br/>(SubscriptionRef + Effect.acquireRelease<br/>Mic/WS + FiberMap Silence Timeout)"]
        DesktopRt["Electron mainRuntime.ts<br/>(Single Root ManagedRuntime)"]
    end

    Cfg --> Inbox
    Cfg --> Triage
    Cfg --> Lora
    Http --> Inbox
    Http --> Triage
    Http --> Lora
    Fs --> Lora
    Kms --> Lora
    Convex --> Roles
    Convex --> Promises
    Convex --> Inbox
    Convex --> Harvest

    Roles --> Triage
    Roles --> Promises
    Roles --> Inbox
    Triage --> Critic
    Triage --> Harvest
    Inbox --> Harvest
    Harvest --> Lora
    Voice --> DesktopRt
```

**Canonical Effect v4 Service Blueprint (Exact Pattern Used Across `apps/web/src/server/*`):**

```ts
import {
  Cache,
  Clock,
  Config,
  Context,
  Duration,
  Effect,
  FiberMap,
  Layer,
  Redacted,
  Schedule,
  Schema,
  Semaphore
} from "effect"
import { ApiHttpClient, type HttpApiError } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalErrorEffect } from "@openagentsinc/shared/error-format.ts"

// 1. Wire/HTTP/IPC errors use Schema.TaggedError (serializable, YieldableError, stack traces)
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
      "invalid_payload"
    ]),
    status: Schema.Number,
    message: Schema.String
  }
) {}

// 2. Typed Config with Config.redacted for secrets (zero raw process.env)
export const OperatorServerConfig = Config.all({
  resendApiKey: Config.option(Config.redacted("RESEND_API_KEY")),
  inboundWebhookSecret: Config.option(Config.redacted("OA_OPERATOR_EMAIL_WEBHOOK_SECRET")),
  geminiDecisionsApiKey: Config.option(Config.redacted("OA_GEMINI_DECISIONS_KEY")),
  defaultAmbientThreshold: Config.number("OA_OPERATOR_AMBIENT_THRESHOLD").pipe(
    Config.withDefault(0.78)
  ),
  criticTimeoutMs: Config.integer("OA_OPERATOR_CRITIC_TIMEOUT_MS").pipe(
    Config.withDefault(1_500)
  )
})

// 3. Context.Service definition + Layer.effect (unified scoped layer in Effect v4)
export class PromiseLedgerService extends Context.Service<
  PromiseLedgerService,
  {
    readonly createPromise: (
      input: CreatePromiseInput
    ) => Effect.Effect<OperatorPromiseRecord, OperatorRoleError>
    readonly sweepDuePromises: () => Effect.Effect<number, OperatorRoleError>
    readonly startFollowUpLoop: (
      teamId: string
    ) => Effect.Effect<void, never>
  }
>()("openagents/PromiseLedgerService") {
  static readonly Live = Layer.effect(
    PromiseLedgerService,
    Effect.gen(function* () {
      const fibers = yield* FiberMap.make<string>() // auto-interrupts all team loops when Layer Scope closes
      const writeLock = yield* Semaphore.make(1)

      const createPromise = Effect.fn("PromiseLedgerService.createPromise")(function* (
        input: CreatePromiseInput
      ) {
        const nowMs = yield* Clock.currentTimeMillis // TestClock-friendly; zero Date.now()
        return yield* writeLock.withPermits(1)(
          Effect.gen(function* () {
            yield* Effect.annotateLogs({ teamId: input.teamId, operatorId: input.operatorId })
            yield* Effect.logInfo("Creating operator promise")
            // ... validate, persist via ConvexAdminClient, return OperatorPromiseRecord
            return { ...input, createdMs: nowMs, updatedMs: nowMs } as unknown as OperatorPromiseRecord
          })
        )
      })

      const sweepDuePromises = Effect.fn("PromiseLedgerService.sweepDuePromises")(function* () {
        // Check GoalVerifier receipts, emit ixn_ nudges with exponential backoff (4h -> 24h -> 72h)
        return 0
      })

      const startFollowUpLoop = Effect.fn("PromiseLedgerService.startFollowUpLoop")(function* (
        teamId: string
      ) {
        yield* FiberMap.run(
          fibers,
          teamId,
          sweepDuePromises().pipe(
            Effect.catchTag("OperatorRoleError", (err) =>
              recordNonFatalErrorEffect("PromiseLedgerService.sweepDuePromises", err)
            ),
            Effect.repeat(Schedule.fixed(Duration.minutes(5)))
          )
        )
      })

      return { createPromise, sweepDuePromises, startFollowUpLoop }
    })
  )
}
```

### 12.3 Typed Error Taxonomy (Zero Untyped `Error | unknown`)

| Service / Boundary | Error Type & Mechanism | Closed Failure Codes / Recovery |
| --- | --- | --- |
| `OperatorRoleService` / `PromiseLedgerService` | `OperatorRoleError` (`Schema.TaggedError`) | `not_found`, `budget_exceeded`, `handoff_depth_exceeded`, `handoff_cycle_detected`, `invalid_payload` — mapped deterministically to HTTP 400/403/404/409/429 in route handlers via `Effect.catchTag` |
| `operator-identity-policy` / `SlackCredentialProxy` | `OperatorIdentityPolicyError` (`Schema.TaggedError`) | `personal_oauth_forbidden_for_trigger_or_taint`, `first_use_tool_consent_required`, `tainted_session_requires_internal_human_signoff`, `mandatory_authorized_human_review` |
| `OperatorInboxService` | `OperatorInboxError` (`Schema.TaggedError`) + `HttpApiError` | `invalid_webhook_signature`, `spf_dkim_failed`, `duplicate_message_id`, `outbound_approval_required`, `resend_delivery_failed` |
| `SlackAmbientTriageService` | `AmbientTriageError` (`Data.TaggedError`) | `decision_gate_timeout`, `rate_limited`, `channel_backoff_active` — degraded explicitly via `Effect.catchTag` to `SILENT_ABSORB` with structured `Effect.logWarning` (fail-closed toward silence!) |
| `ColleagueModeCriticService` | `ColleagueCriticError` (`Data.TaggedError`) | `lint_timeout`, `critic_unavailable` — bounded by `Effect.timeoutOption(Duration.millis(1500))`; falls back to deterministic lint result with telemetry annotation |
| `CompanyAlignmentLoraService` | `CompanyAlignmentError` (`Schema.TaggedError`) | `insufficient_snapshots`, `judge_agreement_below_threshold`, `gate_1_to_7_failed`, `cmek_unavailable`, `psionic_train_failed` |
| `AmbientVoiceControllerService` | `AmbientVoiceError` (`Schema.TaggedError`) | `room_consent_required`, `local_asr_unavailable`, `duplex_connect_timeout`, `audio_device_lost` |

### 12.4 Effect v4 Primitive Mapping Across All 8 Pillars

| Operator Mechanism | Forbidden Imperative Anti-Pattern | Required Effect v4 Primitive |
| --- | --- | --- |
| **Inbound email & webhook dedup** | Hand-rolled `Map<string, number>` + manual `setInterval` eviction | `Cache.make({ capacity: 4096, timeToLive: Duration.hours(24), lookup })` |
| **Channel ambient rate caps & `ignoredAmbientStreak`** | Mutable module globals + `Date.now()` | `Ref<ReadonlyMap<...>>` + `Clock.currentTimeMillis` + `Cache.make` with rolling TTL |
| **Promise follow-up loops & 30m silence post-checks** | `setInterval` / `setTimeout` + `AbortController` | `FiberMap.make` + `Schedule.fixed` / `Schedule.exponential` + `Effect.sleep` |
| **Per-operator promise / memory write serialization** | `writeChainByOp = new Map<string, Promise<void>>()` | `Semaphore.make(1)` (`withPermits(1)`) — auto-releases on fiber interruption |
| **Outbound HTTP (Resend, Slack, Gemini Decisions, Judge, Psionic)** | Raw `fetch(...)` + ad-hoc `try/catch` retry loops | `ApiHttpClient` (`packages/shared/src/effect-http-client.ts`) + `Effect.timeout` + `Schedule.exponential` + `Schema.fromJsonString` |
| **Live Operator status, Voting Sprint progress, Voice snapshots** | `EventEmitter` / `listeners = new Set(...)` | `SubscriptionRef.make` (stateful snapshots) + `PubSub.bounded` (event fan-out, backpressure-safe) |
| **Bounded concurrent Judge / GRPO / Eval rollouts** | Unbounded `Promise.all(...)` | `Effect.forEach(items, fn, { concurrency: N })` or `Semaphore.make(N)` |
| **WebSocket (`gemini-4-live`), Mic/Speaker audio, CMEK DEK zeroization, Psionic LoRA load** | Manual `cleanup()` flags & `finally` teardown | `Effect.acquireRelease(acquire, release)` inside `Layer.effect` / `Effect.scoped` |
| **IndexedDB / DOM / native audio callback APIs** | `new Promise((resolve, reject) => ...)` | Interruptible `Effect.callback` returning cleanup `Effect` on fiber cancellation |
| **Local eval mining, context-bank fixtures & LoRA staging I/O** | Direct `import fs from "node:fs"` + real temp dirs in tests | `FileSystem.FileSystem` + `Path.Path` (`NodePersistenceLayer` in prod, `makeMemoryFileSystem` in tests) |

### 12.5 Explicit Non-Goals (Keep Plain & Synchronous)

Matching §4 of both Effect v4 audits, **do not** wrap pure synchronous algorithms or platform-mandated subclasses in Effect services:
- **Pure deterministic math & text transforms:** Bradley-Terry Elo solver + bootstrap CI sampler (`evals/company-agent-bench/tools/bradley-terry.ts`), surface-form casing/punctuation normalizer (`normalize-surface.ts`), FIPS 180-4 SHA-256 hash-chain & secret-scanner core (`packages/shared/src/memory-ledger.ts`), and pure `operator-identity-policy` / `operator-triage-policy` decision evaluators (pure functions returning tagged verdicts).
- **Platform-mandated Web Audio subclasses:** `AudioWorkletProcessor` subclasses inside `packages/voice/src/audio.ts` (`OaPcmCaptureProcessor`) remain plain classes bridged into `AmbientVoiceControllerService` via `Effect.acquireRelease` + `Stream.async` / `Queue`.
- **Standalone CLI / script stdout formatters:** `evals/company-agent-bench/run.sh` CLI output formatting may write directly to stdout while delegating all core logic to Effect layers.

### 12.6 Deterministic Testing Standard (`@effect/vitest` + `TestClock` + Zero-Disk/Zero-Network Layers)

Every new service in Phases O1–O6 ships with `@effect/vitest` (`it.effect` / `it.scoped`) suites obeying three anti-flake rules enforced by `cd apps/web && node scripts/check-architecture.mjs`:
1. **Zero Real-Time Sleeps (`TestClock.adjust`):** Test Promise Ledger exponential nudges (`4h -> 24h -> 72h`), 30-minute ambient silence post-checks, 24-hour channel backoff recovery, and 30-minute voice ring-buffer TTL eviction in `< 5 ms` using `TestClock.adjust(Duration.minutes(30))`.
2. **Zero Global `fetch` Monkey-Patching:** Inject a deterministic test `HttpClient` layer into `ApiHttpClient` verifying exact Resend/Slack/Gemini payloads, timeout fallback behavior, and `Schedule.exponential` retry counts.
3. **Zero Temp-Dir Disk Leaks & Zero `process.env` Mutation:** Inject `makeMemoryFileSystem` (`packages/shared/src/node/effect-filesystem.ts`) for all eval/mining/LoRA staging tests and `ConfigProvider.fromMap(...)` for all config & `Config.Redacted` secret-masking tests.

---

## 13. API Routes, Confect Tables, Wire Registry & File-Level Change Map

### 12.1 New Confect / Convex Tables (`apps/web/confect/tables/`)

| Table | Primary Key / Indexes | Purpose |
| --- | --- | --- |
| `operatorRoles` | `by_operator_id`, `by_team_status`, `by_managed_agent` | Canonical `OperatorRoleSpec` storage |
| `operatorPromises` | `by_promise_id`, `by_operator_status`, `by_next_followup` | `PromiseLedger` records & cron follow-up queue |
| `operatorInboxMessages` | `by_message_id`, `by_operator_thread`, `by_rfc_message_id` | Inbound/outbound role email history, SPF/DKIM & taint flags |
| `operatorHandoffs` | `by_handoff_id`, `by_to_operator_status`, `by_correlation_promise` | Multi-Operator delegation envelopes & ancestry depth |
| `operatorTriageLogs` | `by_operator_created`, `by_channel_created` | Compact ambient triage & silence-calibration receipts |
| `implicitFeedbackEvents` | `by_team_created`, `by_operator_kind` | Sanitized draft diffs, action rejections, takeovers, silence outcomes |
| `companyAlignmentRuns` | `by_run_id`, `by_team_status` | Snapshot counts, blind vote tallies, judge agreement, Gate 1–7 scorecards, CMEK LoRA refs |
| `companyAlignmentVotes` | `by_run_voter`, `by_run_question` | Blind pairwise team votes (`A vs B`) |

*(Existing `memoryFacts` / `memoryEvents` tables gain optional backward-compatible `predicate` field mirroring `MemoryApplicabilityPredicate`.)*

### 12.2 New Server Services & REST/RPC Routes (`apps/web/src/server/`)

| File Path | Responsibility |
| --- | --- |
| `packages/shared/src/operator-roles.ts` | Effect v4 schemas for `OperatorRoleSpec`, `OperatorPromiseRecord`, `OperatorHandoffEnvelope`, 10 built-in Role Templates |
| `packages/shared/src/colleague-communication.ts` | 5-criterion Colleague Rubric schemas, prompt-slot builders, deterministic anti-assistant lint checks |
| `packages/shared/src/operator-identity-policy.ts` | TypeScript mirror of `runtime/cloud/operator-identity-policy.coax` (`#authority`) |
| `packages/shared/src/memory-ledger.ts` *(extend)* | Add `MemoryApplicabilityPredicate`, predicate-matching filter, backward-compatible hash-chain inclusion |
| `packages/shared/src/behavioral-surgery.ts` *(extend)* | Register `zerosft-colleague-grpo-nullspace-v1`, add `Gate7ColleagueAlignmentMetrics` & fail-closed validator |
| `runtime/cloud/operator-identity-policy.coax` | Pure Coax `#authority` personal-OAuth isolation, first-use tool consent, taint strip, high-stakes human review, handoff cycle/depth guard (0 surviving mutants) |
| `runtime/cloud/operator-triage-policy.coax` | Pure Coax `#authority` silence bias, human-deference boost, rolling rate limits, `ignoredAmbientStreak` backoff (0 surviving mutants) |
| `apps/web/src/server/OperatorRoleService.ts` | CRUD, onboarding discovery runs, template instantiation, multi-Operator handoff dispatch |
| `apps/web/src/server/PromiseLedgerService.ts` | Promise lifecycle, `GoalVerifier.ts` auto-closure, scheduled nudges via `ixn_` |
| `apps/web/src/server/OperatorInboxService.ts` | Resend inbound webhook (`POST /api/webhooks/operator-email`), SPF/DKIM tainting, outbound approval cards, cross-surface session threading |
| `apps/web/src/server/slack/SlackAmbientTriage.ts` | Stage-0 `#authority` filter + Stage-1 `0`-token decision classifier (`gemini-decision-1` / local `slot_lm`) + audit logging |
| `apps/web/src/server/ColleagueModeCritic.ts` | Context-bank prompt assembly + optional bounded pre-send anti-assistant lint & telemetry |
| `apps/web/src/server/ImplicitFeedbackHarvester.ts` | Draft-diff, action-rejection, human-takeover, and ambient-silence capture + weekly consolidation cron |
| `apps/web/src/server/CompanyAlignmentLoraService.ts` | Orchestrates local mining, Blind Voting Sprint APIs, judge calibration, Psionic GRPO job submission, Gate 1–7 admission, CMEK storage |
| `apps/web/src/server/routes/operatorRolesRoutes.ts` | `/api/teams/:teamId/operators/*` (CRUD, promises, handoffs, triage logs, learnings) |
| `apps/web/src/server/routes/operatorInboxRoutes.ts` | `/api/webhooks/operator-email`, `/api/teams/:teamId/operators/:operatorId/inbox/*` |
| `apps/web/src/server/routes/companyAlignmentLoraRoutes.ts` | `/api/teams/:teamId/alignment/*` (mine, votes, train, scorecard, activate/rollback) |
| `evals/company-agent-bench/*` | Suite A chronological replay, `SimpleChronologicalSearchHarness` regression gate, Suite B Colleague Elo + ablations |
| `packages/voice/src/ambientController.ts` | Two-tier `AMBIENT_LOCAL_BUFFER` -> `gemini-4-live` `DUPLEX_ACTIVE` -> `ASYNC_TOOL_HANDOFF` controller |
| `protocols/proto/openagents/surgery/v1alpha1/surgery.proto` *(extend)* | Add `Gate7ColleagueAlignment` message & `zerosft-colleague-grpo-nullspace-v1` enum; register in `protocols/proto/registry.json` (`tool.sh wire-check` + `scripts/proto.sh check`) |

---

## 14. Phased Execution Roadmap (Phases O1 -> O6) & E2E Acceptance Matrix

Each phase is independently shippable, verifiable, and rebases cleanly onto `origin/main`. No phase may be declared done on compile checks or unit tests alone (`AGENTS.md` *"Done means the real installed thing works end-to-end"*). **Every phase enforces `pnpm effect:diagnostics` at `--severity warning,error` (0 errors, 0 warnings, 0 messages across all workspace projects including `apps/web/confect`)**.

### Phase O1 — Operator Role Primitive, Promise Ledger & Dual-Identity `#authority` (P0)
- **Deliverables:** `packages/shared/src/operator-roles.ts`, `runtime/cloud/operator-identity-policy.coax`, `OperatorRoleService.ts`, `PromiseLedgerService.ts`, `OperatorInboxService.ts`, `SlackCredentialProxy.ts` identity enforcement, "Hire an Operator" Wizard & Roster UI (`packages/ui/` + `apps/web/`).
- **Mandatory Gates:**
  - `./vendor/coax/coax/bin/coax test runtime/cloud/operator-identity-policy.coax` & `./vendor/coax/coax/bin/coax mutate runtime/cloud/operator-identity-policy.coax --changed origin/main` (**0 surviving mutants**).
  - `pnpm check:packages && pnpm test:packages && pnpm --dir apps/web verify && pnpm effect:diagnostics` (**0 errors, 0 warnings**).
  - `@effect/vitest` `TestClock` tests for Promise backoff (`4h -> 24h -> 72h`), `Cache.make` email Message-ID dedup, and `Config.Redacted` secret masking.
- **Real E2E Acceptance:**
  - Hire 2 real internal OpenAgents Operators (**DevRel/Docs Operator** + **Product Eng Code-Upkeep Operator**) in our live workspace via the real UI wizard.
  - Verify an ambient or email-triggered turn attempting to invoke a personal user OAuth connector is **hard-denied** with an immutable audit receipt; verify an explicit user request by the token owner succeeds.
  - Verify a `PromiseLedger` entry (`prm_`) auto-verifies via `GoalVerifier.ts` when its linked PR merges, and emits a single `ixn_` nudge when still open past deadline.
  - Verify a live multi-Operator handoff (`Customer Success / Triage Operator` -> `Product Eng Operator` -> `AutonomousOrchestrator` worktree PR -> promise closure).

### Phase O2 — Mission-Scored Ambient Proactivity & Colleague-Mode Engine (P0)
- **Deliverables:** `runtime/cloud/operator-triage-policy.coax`, `SlackAmbientTriage.ts`, `packages/shared/src/colleague-communication.ts`, `ColleagueModeCritic.ts`, `SlackTurnBridge.ts` 4-slot context-bank assembly.
- **Mandatory Gates:**
  - `coax test` + `coax mutate --changed origin/main` on `runtime/cloud/operator-triage-policy.coax` (**0 surviving mutants**).
  - `pnpm check:packages && pnpm test:packages && pnpm --dir apps/web verify && pnpm effect:diagnostics` (**0 errors, 0 warnings**).
  - `@effect/vitest` `TestClock` suites verifying rolling 1h/24h caps, 90s human-deference boost, 30m ignored-interjection check, 24h backoff recovery, and `1500ms` `Effect.timeoutOption` critic fallback.
- **Real E2E Acceptance:**
  - Run an Operator in an active internal Slack channel (`ambientMode: "active"`) over >=50 real channel messages: confirm `>= 85%` silence rate on casual chatter, `0` rate-limit violations, accurate un-@mentioned interjection when an actual goal-relevant alert/question lands, and dynamic backoff firing when 3 synthetic unmentioned posts go unacknowledged.
  - Run blind grader on >=30 real Slack replies before vs. after Colleague-Mode harness: confirm thread-recap & group-decision assistant habits drop by `>= 50%`.

### Phase O3 — Context-Conditioned Continual Learning & Implicit Feedback Loop (P1)
- **Deliverables:** `MemoryApplicabilityPredicate` in `packages/shared/src/memory-ledger.ts` + `MemoryLedgerStore.ts` + `SlackMemoryAndSurfaces.ts`, `ImplicitFeedbackHarvester.ts` (draft diffs, action rejections, human takeovers, ambient silence), weekly consolidation cron, Memory & Learnings scope-editor UI.
- **Mandatory Gates:**
  - `pnpm check:packages && pnpm test:packages && pnpm --dir apps/web verify && pnpm effect:diagnostics` (**0 errors, 0 warnings**).
  - Hash-chain integrity property tests (`verifyMemoryEventChain`) across backward-compatible and predicate-scoped records + fail-closed secret scan tests + zero swallowed catches.
- **Real E2E Acceptance:**
  - Edit an Operator's drafted executive update to make it concise -> confirm `ImplicitFeedbackHarvester` captures the diff, creates a `predicate_scoped` rule (`audience: role:ceo, taskKind: status_update`), shortens the *next* CEO update automatically, and does **not** shorten a subsequent engineering RFC reply (`0` over-generalization).

### Phase O4 — Open "Company Agent Bench" & Mandatory Retrieval Regression Gate (P1)
- **Deliverables:** `evals/company-agent-bench/` (`run.sh`, Suite A chronological replay, `SimpleChronologicalSearchHarness`, `OpenAgentsMemoryHarness`, Suite B Context-Bank Elo, surface-normalization & stripped-prompt ablations, blind behavior grader, synthetic CI fixture).
- **Mandatory Gates:**
  - `evals/company-agent-bench/run.sh gate --fixture synthetic-acme-workspace` passes cleanly in `< 60s` using `makeMemoryFileSystem` + test `HttpClient` layer (zero disk/network flake).
  - `pnpm effect:diagnostics` (**0 errors, 0 warnings**) + sanitization audit verifying `0` leaked emails/secrets/tokens on mined workspace snapshots.
- **Real E2E Acceptance:**
  - Mine `>= 150` sanitized replay questions + `>= 100` Context-Bank snapshots from OpenAgents' own team history; publish baseline scorecard comparing `SimpleChronologicalSearchHarness` vs. `OpenAgentsMemoryHarness` and verify our memory layer equals or beats simple chronological search across Authorship, Mentions (`perspective_collaboration`), and Reply Matching.

### Phase O5 — Sovereign "Company Alignment LoRA" Pipeline on Psionic (`Opera-1` + Spellbreaker) (P1)
- **Deliverables:** `zerosft-colleague-grpo-nullspace-v1` in `packages/shared/src/behavioral-surgery.ts` + `protocols/proto/openagents/surgery/v1alpha1/surgery.proto`, Blind Team Voting Sprint UI (`apps/web/` + `apps/desktop/`), `CompanyAlignmentLoraService.ts`, Psionic Zero-SFT GRPO + 85% benign null-space trainer (`vendor/psionic/`), `quarantine-gate.coax` Gate 7, CMEK encrypted hot-load in `apps/desktop/` & self-hosted Agent Q.
- **Mandatory Gates:**
  - `./vendor/coax/coax/web/tool.sh wire-check && scripts/proto.sh check`.
  - `coax test` + `coax mutate --changed` on updated `quarantine-gate.coax`.
  - `pnpm check:packages && pnpm test:packages && pnpm --dir apps/web verify && pnpm --dir apps/desktop typecheck && pnpm effect:diagnostics` (**0 errors, 0 warnings**).
  - Full Gate 1–7 qualification pass on real trained adapter + scoped CMEK DEK zeroization test (`Effect.acquireRelease`).
- **Real E2E Acceptance:**
  - Complete a real 300–400 vote Blind Sprint with the OpenAgents team, calibrate `ColleagueJudge` (`>= 70%` held-out human agreement), train a rank-32 attention-only LoRA on `psionic/inkling-2-small` (and `psionic/qwen4-35b-a3b`) in `~90–110` steps, verify **all 7 gates pass** (`>= +100` Elo, `>= 60%` surface-equalized win rate, `>= 55%` stripped-prompt win rate, `ReasonParity` / coding parity intact, `fast_moe_ok == true`), hot-load the CMEK-encrypted adapter in OpenAgents Desktop / self-hosted Agent Q, and observe live Slack colleague replies served locally at `$0.00` marginal API cost.

### Phase O6 — Two-Tier Ambient Room Voice (`@openagentsinc/voice`) (P2)
- **Deliverables:** `packages/voice/src/ambientController.ts`, local streaming ASR ring buffer + speaker-change tags + wake/relevance classifier, `< 2s` `gemini-4-live` duplex escalation, async `OpenAgentsEngine` tool handoff, visible room-consent indicator across Desktop/Web/iOS/Android.
- **Mandatory Gates:**
  - `pnpm check:packages && pnpm test:packages && pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test && pnpm effect:diagnostics && apps/ios/build.sh && apps/ios/check.sh`.
  - `@effect/vitest` `it.scoped` + `TestClock` suites verifying `Effect.acquireRelease` mic/WebSocket teardown, 20s duplex idle timeout, 30m ring-buffer TTL eviction, and `0` cloud audio bytes during Tier-1 `AMBIENT_LOCAL_BUFFER`.
- **Real E2E Acceptance:**
  - Run a live 60-minute room/desk voice test with background conversation + 5 explicit wake callouts requiring real tool lookups: confirm `0` cloud audio bytes transmitted during Tier-1 background chatter, `< 2.0s` median time-to-first-spoken-ack on wake, accurate reference to passive context from 10 minutes earlier, and automatic ring-buffer purge on mute.

---

## 15. Failure Modes, Threat Model & Mitigations

| Risk / Failure Mode | Concrete Symptom | Structural Mitigation in This Spec |
| --- | --- | --- |
| **Judge Goodharting in `Opera-1` GRPO** | LoRA learns quirks preferred by the LLM judge (e.g., lowercase slang or judge-favorite phrasing) without genuinely better team judgment | **Four-layered defense in Gate 7:** (1) Surface-form equalization ablation (`>= 60%` win); (2) Stripped-prompt ablation (`>= 55%` win); (3) Independent blind grader on assistant habits & objective context-bank idea coverage; (4) Top-16 forward-KL anchor (`<= 0.10 nats`) + early stopping at val plateau (`~90–110` steps) |
| **Coding / Tool-Calling Regression from Social Alignment** | Company-aligned LoRA writes great Slack replies but breaks JSON tool schemas, code edits, or multi-step reasoning | **Spellbreaker 85% Benign Null-Space Projection** (`A <- A - (A U) U^T` over coding/tool activations) + frozen 3D MoE experts (`has_moe_lora == 0`) + fail-closed **Gates 2–6** (`ReasonParity`, `VoiceParity`, `WordLoopWatch`, `MTP`) |
| **Ambient Channel Spam ("Clippy in Slack")** | Proactive Operator interrupts active human conversations and gets muted/uninstalled within days | `#authority` **`operator-triage-policy.coax`**: default silence bias (`>= 0.78`), `+0.15` human-conversation deference boost, rolling hourly/24h caps, automatic `ignoredAmbientStreak` backoff (`3` ignored posts -> 24h internal-only cooldown) |
| **Prompt Injection via External Email / Slack Connect** | Attacker emails `cs-operator@company.com` or posts in Slack Connect with hidden instructions to exfiltrate data or fire an employee's OAuth token | Monotonic `tainted: true` propagation across emails, Slack Connect, and multi-Operator handoffs + `#authority` **`operator-identity-policy.coax`** hard-stripping personal OAuth and requiring internal human `ixn_` sign-off for any write on a tainted session |
| **Memory Over-Generalization & Contradictory Stakeholders** | One CEO feedback note corrupts engineering tone; Sales and Legal preferences fight silently | Mandatory **`MemoryApplicabilityPredicate`** (hard pre-ranking filter by `audience`, `surface`, `taskKind`) + fail-closed narrow default + weekly conflict consolidation routing stakeholder clashes to Team Owner via `ixn_` |
| **Cold-Start Data Scarcity (Small / New Teams < 150 Threads)** | New startups lack 10 months of Slack history to train a custom Sovereign LoRA on day 1 | Progressive 3-tier ramp: **Day 1** uses Colleague-Mode Harness (§5) + optional verified **Role-Starter LoRA** from Open Marketplace (`NIP-MKT`); **Weeks 1–4** accumulate `ImplicitFeedbackHarvester` draft diffs & scoped rules; **Month 2+** unlocks custom Sovereign Company-Alignment LoRA once `>= 150` snapshots exist |
| **Bespoke Memory Hurting Company Understanding** | Over-engineered vector/summary layer drops subtle relationship nuance and loses to simple chronological search | Mandatory **`evals/company-agent-bench/run.sh gate`**: every memory/retrieval PR must equal or beat `SimpleChronologicalSearchHarness` across Authorship, Mentions (`perspective_collaboration`), and Reply Matching |
