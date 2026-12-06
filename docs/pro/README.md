# OpenAgents Pro — Team Coordination, Shared Context, Peer Agent Mesh & Live Decision Surfaces

- **Date:** 2026-12-06
- **Status:** Specification
- **Scope:** `packages/shared`, `packages/ui`, `packages/agent`, `apps/web` (`confect/`, `src/mcp/`, `src/client/`, `src/server/`), `apps/desktop`, `apps/ios`, `apps/android`, `apps/cli`, `runtime/`

---

## 1. Problem Statement & Product Thesis

As small, high-output organizations adopt coding and operational agents across multiple repositories, the primary bottleneck shifts from **writing code** to **closing decisions, sharing context across silos, and unblocking cross-functional teammates**. Today, six structural failure modes stall teams running parallel agentic workflows:

1. **The Unavailable Decision-Maker & Dangling-Session Tax:** While implementing features or fixing bugs across multiple repositories, agents frequently surface product, policy, or architectural ambiguities that the builder cannot answer unilaterally. When key decision-makers (such as executives, product owners, finance leads, or operations managers) are in back-to-back external meetings with less than an hour per week of synchronous availability, the builder faces two bad choices: guess and risk expensive rework, or send an ad-hoc external message and leave the session paused. Context-switching across dozens of stalled threads accumulates weeks of cognitive debt.
2. **Single-Repo & Ephemeral Personal Memory:** Team members work across many repositories and agent threads, yet standing instructions (*"always structure migrations this way"*, *"use this verification flow moving forward"*) remain trapped inside individual chat transcripts or single-directory config files instead of following the person everywhere they work.
3. **Fragmented Institutional Context:** Organizational knowledge is scattered across individual laptops, isolated chat histories, draft spec files, and shared cloud storage folders. Teams lack a unified, access-controlled semantic store that combines personal cross-project memory with meaning-based organization-wide retrieval.
4. **Siloed Personal Agents:** Power users and leadership often accumulate rich local context, workflows, notes, and historical transcripts on their own machines. Teammates have no safe, policy-governed way for their agents to consult a colleague's agent—forcing human interruptions for questions the colleague's existing context could already answer or pre-draft.
5. **Data & Operational Bottlenecks for Non-Engineering Roles:** Go-to-market, onboarding, support, and operations staff routinely need targeted lookups or bounded state changes in production databases and internal applications. Granting direct database credentials exposes sensitive customer or financial records, turning engineers into manual bottlenecks for routine operational requests.
6. **Localhost-Only Synthesis Surfaces & Deadline Scope Overload:** Plain text transcripts break down when triaging dozens of concurrent launch workstreams, UX trade-offs, and third-party vendor integrations against a fixed engineering calendar. Dynamic local HTML decision tools cannot be shared with non-local collaborators, while proprietary vendor artifact viewers lock teams in and sever the live execution loop back to the local coding workspace.

**OpenAgents Pro** solves all six problems in one open-source, self-hostable and cloud-synced product layer built natively on `@openagentsinc/*`, `@effect/ui`, WorkOS team identity, Convex/Confect real-time state, Enrolled Desktop Hosts, and the Unified MCP Tool Gateway.

---

## 2. End-to-End Architecture

```mermaid
flowchart TD
  subgraph Clients["OpenAgents Client Surfaces (@effect/ui)"]
    Desktop["OpenAgents Desktop (Electron + Worktrees)"]
    Web["OpenAgents Web (Fleet Dashboard + Live Surfaces)"]
    Mobile["OpenAgents iOS & Android (Quick Triage & Sign-Off)"]
    CLI["CLI & SDK (openagents / oa-desktop)"]
  end

  subgraph ControlPlane["OpenAgents Pro Control Plane (apps/web + Confect)"]
    AskLedger["Async Ask Ledger & Reply Correlator (sessionAsks + askRoutingRules)"]
    SurfaceHub["Live Decision Surface Hub (decisionSurfaces + Revisions + Submissions)"]
    MemoryStore["Multi-Tier Memory & Semantic RAG (user + project + team + Cloud Mounts)"]
    PeerMesh["Peer Agent Consultation Broker (agentConsultGrants + Audit)"]
    LaunchTracker["Program Launch & Scope Tracker (workstreams + Capacity Dial)"]
  end

  subgraph Gateway["Governed Execution & External Channels"]
    McpGw["Unified MCP Tool Gateway (#authority Policy + Field Redaction)"]
    Comms["Comms Connectors (Email HTML Digests, Slack Blocks, Push, SMS Inbox)"]
    CloudMounts["Scoped Cloud Storage Mounts (Shared Drives, Folders, Specs, Repos)"]
    ProdSystems["Internal Apps, Databases & Vendor APIs"]
  end

  Desktop <--> ControlPlane
  Web <--> ControlPlane
  Mobile <--> ControlPlane
  CLI <--> ControlPlane

  AskLedger <--> Comms
  SurfaceHub --> AskLedger
  MemoryStore <--> CloudMounts
  PeerMesh <--> Desktop
  ControlPlane <--> McpGw
  McpGw <--> ProdSystems
```

---

## 3. Pillar 1: Closed-Loop Asynchronous Decision Asks (`/email`, `/slack`, `/ask`)

Pillar 1 eliminates dangling sessions by turning outbound stakeholder questions and inbound replies into a durable, session-bound state machine.

### 3.1 Outbound Ask Skills & Automatic Context Synthesis

From any active coding or planning session (Desktop, Web, Mobile, or CLI), a user or agent can invoke:

- `/email <recipient> [optional guidance]`
- `/slack <user-or-channel> [optional guidance]`
- `/ask <teammate-or-group> [--via email|slack|in_app|push] [optional guidance]`

When invoked without manual body text, the harness synthesizes an `AskDraft` directly from the active session's `QSymbolicStateLedger` and recent transcript:

1. **Pointed Questions First:** Extracts 1–N concrete blocking questions, structured multiple-choice options, trade-offs, and an explicit **Recommended** option with rationale.
2. **Bounded Supporting Context:** Summarizes relevant repository/feature context, architectural constraints, affected UX flows, and consequence of delay—strictly passing through the fail-closed secret scanner before dispatch.
3. **Channel-Native Rendering with `[ASK]` Prefixing:**
   - **Newsletter-Grade HTML Email (`/email`):** Sends a responsive, high-contrast HTML brief with subject `[ASK] <Project>: <Topic Summary>`. The pointed questions and one-tap signed choice links appear immediately at the top of the email (optimized for mobile reading between meetings), followed by structured context cards below the fold. Recipients can click options directly, reply inline by number/freeform text, or open the linked Live Decision Surface (§7).
   - **Interactive Chat Post (`/slack`):** Posts an `[ASK]`-badged message using structured blocks: top-level summary, interactive option buttons per question, freeform thread-reply correlation, and a deep link to the session or Decision Surface.
   - **OpenAgents Native & Push (`/ask`):** Delivers an interactive notification (`NotificationTriggerKindSchema` extended with `"ask_received"` and `"ask_replied"`) to Web, Desktop, and Mobile Live Activities.

### 3.2 Durable Ask Ledger & Session Triage States

Every outbound ask creates a durable record in `sessionAsks` binding the external thread to the exact originating session and turn:

```ts
export const SessionAskChannelSchema = Schema.Literals([
  "email",
  "slack",
  "in_app",
  "sms",
]);

export const SessionAskStatusSchema = Schema.Literals([
  "draft",
  "sent",
  "delivered",
  "viewed",
  "replied",
  "injected",
  "expired",
  "cancelled",
]);

export const AskInjectionPolicySchema = Schema.Literals([
  "manual_confirm",
  "auto_resume",
]);

export const SessionAskQuestionSchema = Schema.Struct({
  questionId: Schema.String,
  prompt: Schema.String,
  options: Schema.Array(
    Schema.Struct({
      optionId: Schema.String,
      label: Schema.String,
      tradeoff: Schema.optional(Schema.String),
      recommended: Schema.Boolean,
    }),
  ),
  allowFreeform: Schema.Boolean,
});

export const SessionAskDocSchema = Schema.Struct({
  askId: Schema.String,
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  sourceConversationId: Schema.String,
  sourceTurnId: Schema.optional(Schema.String),
  surfaceId: Schema.optional(Schema.String),
  requesterAccountId: Schema.String,
  recipientRef: Schema.String, // accountId, email address, or Slack user/channel ID
  channel: SessionAskChannelSchema,
  subject: Schema.String, // Prefixed with "[ASK] "
  questions: Schema.Array(SessionAskQuestionSchema),
  supportingContextMd: Schema.String,
  renderedHtmlDigest: Schema.optional(Schema.String),
  externalMessageId: Schema.optional(Schema.String),
  externalThreadId: Schema.optional(Schema.String),
  replyTokenDigest: Schema.String, // HMAC-verified reply-to / action token hash
  status: SessionAskStatusSchema,
  injectionPolicy: AskInjectionPolicySchema,
  parsedAnswers: Schema.optional(
    Schema.Array(
      Schema.Struct({
        questionId: Schema.String,
        selectedOptionIds: Schema.Array(Schema.String),
        freeformText: Schema.optional(Schema.String),
      }),
    ),
  ),
  rawReplyText: Schema.optional(Schema.String),
  repliedByLabel: Schema.optional(Schema.String),
  routedTargetConversationId: Schema.optional(Schema.String),
  createdMs: Schema.Number,
  repliedMs: Schema.optional(Schema.Number),
  injectedMs: Schema.optional(Schema.Number),
});
```

`ThreadTriageStateSchema` on `conversations` gains explicit lifecycle badges:

- `waiting_on_ask` — Session is cleanly parked awaiting external human or peer-agent answers (zero background token burn, worktree preserved).
- `ask_reply_ready` — One or more outbound asks have received answers ready for review or automatic injection.

### 3.3 Fleet Session Dashboard & One-Click / Auto-Resume Loop

The **Fleet Triage Dashboard** (`apps/web/` and `apps/desktop/`) provides a single command center across all repositories and worktrees:

- **Status Columns & Filters:** Group sessions by `Active`, `Reply Ready` (highlighted at the top), `Waiting on Ask` (showing recipient, channel, age, and one-click nudge), and `Completed`.
- **Inbound Connector Watchers:** Scoped Gmail/email connectors and Slack event webhooks (`webhookDeliveries`) match inbound replies via RFC 5322 `In-Reply-To`/`References`, signed reply-to sub-addressing, or Slack `thread_ts` + block action payloads.
- **Feed Back into Session:**
  - **Manual Confirm (`manual_confirm`):** Clicking **Feed into Session** injects an attributed structured turn (`[Ask Resolution via <Channel> from <Respondent>]`) into `sourceConversationId`—waking local Desktop worktrees via `desktopControlCommands` or Cloud/Sandbox sessions via `SessionHub.startTurn`.
  - **Automatic Resume (`auto_resume`):** Immediately resumes the originating session as soon as all required questions in the ask are answered and verified against anti-spoofing checks.

### 3.4 Recipient Ask Inbox, Session Picker & Persistent Routing Rules

When multiple teammates share an OpenAgents team workspace:

1. **Incoming Asks Queue:** Any `[ASK]` addressed to a user appears in their dashboard's **Incoming Asks** pane alongside email/Slack delivery.
2. **Interactive Session Picker:** Instead of answering cold, the recipient can click **Route to Session…** to forward the ask into an existing specialist session on their machine/cloud workspace (or spawn a fresh session pre-loaded with a selected project's context) so their own agent researches and drafts the response.
3. **Persistent Ask Routing Rules (`askRoutingRules`):** Recipients can save standing rules—for example, *"Route all incoming asks from `<Teammate A>` or tagged `<Billing / Schema>` into session `<Architecture Triage>` in `draft_reply` mode"*—automating recurring cross-team unblocking without manual sorting.

---

## 4. Pillar 2: Cross-Project Personal Memory & Org-Wide Semantic Context

Pillar 2 eliminates repetition across codebases and breaks down document silos while preserving cryptographic integrity and strict access boundaries.

### 4.1 Cross-Repository Personal Memory (`scope: "user"`)

Building on OpenAgents' hash-chained `memoryFacts` and `memoryEvents` ledger (`apps/web/confect/memory.spec.ts`):

- **Universal Personal Rules:** When a user says *"Remember to do X moving forward"* or runs `/remember --personal <rule>`, the fact is recorded under `scope: "user"`, `ownerKey: accountId`.
- **Repo-Agnostic Sync:** Personal memories sync automatically to OpenAgents Desktop (`AppConvexSync`), `openagents` CLI, Cloud Chat, and ephemeral Cloud Sandboxes. Switching from Repository A to Repository B immediately carries forward the user's personal workflow preferences, testing conventions, communication style, and tool rules without copying `.md` files between repos.
- **Inspectable & Auditable:** A dedicated **Memory Inspector** in Settings lets users search, edit (`revise`), pin, scope-narrow (restrict a memory to specific languages or teams), or cryptographically redact (`forget`) any stored fact.

### 4.2 Organization-Wide Semantic Context Store (`scope: "team"` + Hybrid RAG)

To support meaning-based discovery across an entire organization's knowledge base, OpenAgents Pro extends lexical fact lookup with a **Hybrid Semantic Index** (`knowledgeChunks` + `knowledgeEmbeddings`):

| Source Kind | How It Enters the Org Store | Visibility & Update Cadence |
| :--- | :--- | :--- |
| **Promoted Team Facts & Decisions** | Promoted from resolved `sessionAsks`, `DecisionSurfaces` (§7), or `/remember --team` | `team` — immediate on commit |
| **Scoped Cloud Storage Mounts** | `ConnectorMount` over shared cloud folders (Google Drive, cloud file sync folders, Notion workspaces, S3 buckets) via `connectorSyncedFiles` | `private`, `team`, or `public` — incremental webhook/delta sync with SHA-256 chunk dedupe |
| **Repository Docs & Specs** | Linked GitHub repositories (`docs/`, ADRs, schemas, READMEs) | Inherited from `project` / `team` membership — updated on push |
| **Opt-In Session Digests** | Sanitized architectural summaries published explicitly from completed threads | `team` or `project` — never raw private transcripts unless explicitly shared |

- **Hybrid Meaning-Based Retrieval:** Combines dense vector similarity (semantic meaning) with BM25 keyword precision, weighted by authority tier (`approved_spec` > `team_fact` > `cloud_doc` > `session_digest`) and recency, while automatically suppressing `superseded` or `forgotten` facts.
- **Unified Search Tool & UI (`memory.search` / `Cmd+K`):** Queries personal (`user`), active `project`, and global (`team`) stores simultaneously, returning grounded passages with clickable provenance citations (`sourceRef`, file link, author, timestamp) and surfacing any `MemoryConflictSummary` when team documents disagree.

---

## 5. Pillar 3: Peer Agent Consultation Mesh (Agent-to-Agent Context Federation)

Often the answer needed to unblock a session already lives in a colleague's accumulated workflows, local notes, or historical sessions—even when that colleague is unavailable in live meetings.

### 5.1 Policy-Governed `@teammate` Agent Queries

OpenAgents Pro introduces a **Peer Agent Consultation** protocol (`consult_peer_agent` MCP tool and `@<teammate>-agent` composer mention) that routes a structured question to a teammate's **Delegate Agent** over OpenAgents Cloud or their **Enrolled Desktop Host** (`desktopHosts` / `desktopGrants` extended with right `"consult_read"`).

```mermaid
sequenceDiagram
  participant EngSession as "Requester Session (Repo A)"
  participant Broker as "Pro Consultation Broker (Confect)"
  participant PeerAgent as "Teammate Delegate Agent (Cloud / Enrolled Host)"
  participant Stakeholder as "Teammate (Mobile / Slack / Email)"

  EngSession->>Broker: consult_peer_agent(target=Teammate, question, projectContext)
  Broker->>Broker: Verify agentConsultGrants & strip secrets
  Broker->>PeerAgent: Execute read-only grounded lookup over authorized scopes
  alt Policy = auto_answer_grounded & high confidence
    PeerAgent-->>Broker: Grounded answer + provenance citations
    Broker-->>EngSession: Inject cited answer & log audit receipt (0 human interruption)
  else Policy = draft_for_signoff (or medium confidence)
    PeerAgent-->>Broker: Proposed answer drafted from Teammate's context
    Broker->>Stakeholder: 1-tap Approve / Edit card ([ASK] pre-filled draft)
    Stakeholder-->>Broker: Tap "Approve" (5 seconds)
    Broker-->>EngSession: Inject human-confirmed answer & resume session
  end
```

### 5.2 Strict Privacy Firewall & Consultation Grants (`agentConsultGrants`)

Consulting a teammate's agent **never** grants raw shell, filesystem browse, or secret access to another person's computer:

1. **Explicit Allowlisted Scopes:** Each user chooses exactly what their Delegate Agent may read on behalf of teammates:
   - Team-shared memory facts and approved specs (on by default within a team).
   - Specific mounted cloud folders or designated workspace directories (`workspaceRoots` subset).
   - Opted-in session summaries (raw private DMs, personal `private` mounts, `.env` files, credentials, and unshared threads are unconditionally excluded).
2. **Pre-Drafted Stakeholder Unblocking (`draft_for_signoff`):** Even for high-judgment decisions where human sign-off is mandatory, the recipient's Delegate Agent gathers relevant prior context from their own workspace and attaches a **proposed answer** to the outbound `[ASK]`, turning a heavy research question for an overloaded leader into a 5-second mobile confirmation.
3. **Mutual Audit Log:** Every peer consultation records the exact question, matched sources, confidence score, and response in both the requester's and owner's `desktopAudit` / workspace activity logs.

---

## 6. Pillar 4: Governed Domain MCP Connectors for Cross-Functional Teams

To stop engineers from becoming manual data-fetching intermediaries for sales, support, onboarding, and operations teammates—without ever handing out raw production database credentials—OpenAgents Pro provides **Role-Scoped Operational Connectors**.

### 6.1 Server-Held Credentials, Narrowed Tool Contracts

Built on `OAuthConnection`, `ConnectorMount`, and the `#authority` Unified MCP Tool Gateway (`Action :: DISCOVER | READ | RUN | MANAGE | DATA`):

- **Zero Raw Database Exposure:** Engineering connects a production database (e.g., PostgreSQL / REST / GraphQL / internal admin API) once using a server-encrypted credential (`McpCredentialVault`). Connection strings, service-role keys, and raw SQL execution tools are **never** exposed to team members or models.
- **Curated Domain Toolsets:** Engineers publish typed, domain-specific MCP tools (either declaratively via parameterized read views / OpenAPI specs or as sandboxed Effect MCP handlers in `apps/web/src/mcp/`) such as:
  - *Read-only operational lookups:* account tier/eligibility checks, onboarding pipeline status, reservation/inventory availability, billing summary views.
  - *Bounded operational actions:* resend onboarding invite, update non-sensitive profile metadata, queue a fulfillment/vendor sync, or create a support escalation.

### 6.2 Redaction, Row Budgets & Approval-Gated Writes

Every operational tool enforces four `#authority` guardrails:

1. **Role & Team Grants:** Fine-grained assignment by WorkOS role or `teamMembers` group (e.g., `operations`, `sales`, `support`, `engineering`).
2. **Deterministic Column/Field Redaction:** Sensitive columns (tax IDs, raw payment tokens, private notes, auth hashes) are stripped or masked at the gateway boundary before results enter model context.
3. **Bounded Queries:** Mandatory row caps, rate limits, and pagination prevent accidental bulk data exfiltration.
4. **Human-in-the-Loop Write Gates (`approval_gated_write`):** Mutations above a configured risk threshold pause mid-turn and dispatch an approval card (via Pillar 1) to an engineering or operations lead; once approved, the suspended tool call executes idempotently and resumes the requester's session.

---

## 7. Pillar 5: Hosted Live Decision Surfaces ("Shared Interactive Canvases")

When synthesizing sprawling architectural plans, multi-vendor integrations, or UX workflows, static markdown walls fail. OpenAgents Pro ships **Live Decision Surfaces**—first-party, dynamically generated, shareable interactive web surfaces hosted directly on OpenAgents' shared team infrastructure with zero localhost networking hurdles and zero proprietary vendor lock-in.

### 7.1 Generating & Sharing a Surface (`/surface` / `publish_decision_surface`)

At any point in a Desktop, CLI, or Web session, a user can say:
> *"Spin up a decision surface to track all open threads on this feature, visualize the UX flow, and help us close out the remaining decisions."*

The agent invokes `publish_decision_surface`, compiling a typed `DecisionSurfaceSpec` into Convex (`decisionSurfaces` + `decisionSurfaceRevisions`) and returning an instant, WorkOS-protected team URL (`/t/<teamSlug>/surfaces/<surfaceId>`) rendered identically across Web, Desktop split-pane, and Mobile.

### 7.2 Anatomy of a Live Decision Surface

Each surface is rendered with `@openagentsinc/ui` components (plus sandboxed SVG/Mermaid/wireframe blocks) and organized into four synchronized regions:

1. **Visual Concept & UX Deck:** Interactive architecture diagrams, customer journey flows, side-by-side UX wireframe previews, and scope summary metrics so technical and non-technical collaborators share an immediate visual mental model.
2. **Structured Open Decision Cards:** Every unresolved decision renders as an interactive card containing:
   - Clear problem framing and linked spec/code references.
   - Discrete multiple-choice or multi-select options with explicit pros/cons and effort impact (`+0d`, `+3d`, `-5d`).
   - An explicit **Recommended** badge and rationale from the agent.
   - Per-card freeform nuance input (*"Option B, except keep manual override for staff on launch day"*).
3. **Queued Answer Tray & Multiplayer Presence:** As collaborators click options across cards, their selections accumulate in a **Queued Decisions Tray** alongside live collaborator avatars (`MessageAuthor` attribution). Multiple stakeholders (e.g., engineering, executive, operations, design) can review asynchronously or live on a call.
4. **Contextual Sidebar Thread & "Send Decisions to Session" Action:** A dedicated margin chat lets collaborators debate nuances or add freeform instructions. Clicking **Send to Agent Session** commits a typed `DecisionBatchSubmission` back into `sourceConversationId`.

### 7.3 Closed-Loop Surface Recomputation

```mermaid
sequenceDiagram
  participant Session as "Coding / Spec Session (Desktop or Cloud)"
  participant Surface as "Hosted Decision Surface (v1 -> v2)"
  participant Team as "Collaborators (Exec / Ops / Design / Eng)"

  Session->>Surface: publish_decision_surface() -> Revision v1
  Surface-->>Team: Shareable Team Link (+ optional [ASK] Email/Slack digest)
  Team->>Surface: Select choices, add freeform notes & sidebar comments
  Team->>Surface: Click "Send Decisions to Agent"
  Surface->>Session: Deliver DecisionBatchSubmission event & wake session
  Session->>Session: Update specs/code/memory & resolve dependencies
  Session->>Surface: Publish Revision v2 (closed cards archived, follow-ups updated)
```

- **Zero Vendor Lock-In:** Every `DecisionSurfaceRevision` is stored as an open, versioned JSON + Markdown schema in the repository/workspace (`docs/specs/` sync option) and exportable as standalone static HTML or ATIF trajectory artifacts—working identically on `openagents.com` or a self-hosted `apps/web` deployment.

---

## 8. Pillar 6: Capacity-Bounded Program Launch Tracker & Progressive Operator Inbox

For teams executing complex, fixed-date launches spanning dozens of parallel workstreams, third-party vendor integrations, and customer-facing operational rollouts, OpenAgents Pro combines Pillars 1–5 into two turnkey program surfaces.

### 8.1 Program Launch & Spec Triage Matrix (`ProjectLaunchTracker`)

Integrated into OpenAgents `Projects` (`apps/web/`), the Launch Tracker ingests scattered agent-generated spec documents into a single collaborative planning surface:

- **Unified Workstream Table & Board:** Tracks 10–100+ lines of work, each linked to its canonical spec file, owning repository, open `DecisionSurface` count, blocking `sessionAsks`, third-party vendor dependencies (e.g., payments, POS, scheduling, messaging providers), and live PR verification status (`projectPullRequests`).
- **Four-State Scope Triage Dial:** Every workstream is explicitly triaged into:
  - `keep_full` — Full spec ships for target launch date.
  - `keep_reduced` — Core happy-path ships for launch; non-critical polish split into a linked follow-up item.
  - `defer` — Explicitly moved to the post-launch milestone.
  - `cut` — Dropped with recorded rationale in team memory (`scope: "team"`).
- **Live Engineering Capacity Gauge:** Compares the summed effort of `keep_full` + `keep_reduced` workstreams (plus risk buffer for unclosed specs) against available builder weeks between `now` and the target launch date—giving builders objective leverage when collaborating with executives and operations leads on what fits in the window.

### 8.2 Progressive Human-to-Agent Messaging Inbox Blueprint (`OperatorInbox`)

Many high-touch businesses onboard customers or members into a direct messaging channel (SMS/RCS, business messaging bridges, or chat) that must start with human white-glove reliability on Day 1 and progressively automate over time. OpenAgents Pro includes a first-party **Operator Inbox & Handoff Runtime**:

1. **Phase 1 — Human Staff Inbox with Agent Context Sidecar:** Inbound customer messages route to a shared web/mobile **Staff Inbox** (`apps/web/` + `apps/ios/`/`apps/android/`), enriched automatically via Pillar 4 governed MCP tools (customer tier, profile, recent bookings/orders, onboarding contact-card status) with zero raw DB access.
2. **Phase 2 — Agent Co-Pilot (`draft_only`):** An OpenAgents background routine drafts replies and proposes tool actions (e.g., reservation hold, RSVP confirmation, FAQ answer) inline inside the staff thread for one-tap staff approval or edit.
3. **Phase 3 — `#authority`-Guarded Autonomous Intents with Instant Escalation:** Specific verified intents graduate to autonomous agent replies within strict `#authority` policy bounds, while low-confidence queries, VIP overrides, or billing/exception requests seamlessly route back to human staff with full conversation continuity.

---

## 9. Security, Privacy & Non-Negotiable Invariants

1. **Zero Secret Leakage Across Memory, Asks, or Surfaces:** All outbound `[ASK]` digests, `memoryFacts`, semantic RAG chunks, Peer Agent responses, and `DecisionSurfaces` pass through the deterministic fail-closed secret scanner (`MemorySecretDetectedError` parity) before persistence or transmission.
2. **ACL-Before-Retrieval Semantic Isolation:** Vector and keyword search over `knowledgeChunks` enforces `(accountId, teamId, projectId, visibility)` predicates *before* scoring. Private personal mounts (`visibility: "private"`) never leak into team RAG, peer consultations, or autonomous routines.
3. **`#authority` Policy Cores with Zero Surviving Mutants:** Consultation grant evaluation, operational MCP connector redaction/approval rules, and inbound `[ASK]` reply authentication (`HMAC-SHA256` token + sender principal match) are specified as deterministic policy cores verified with property tests and mutation checks.
4. **USD Credits Only in Product UI:** All OpenAgents Pro team metering, seat/usage budgets, and balance displays render strictly in USD credits (e.g., `$25.00`), adhering to the v1.0 UI invariant.
5. **Open, Portable State (Zero Lock-In):** Every Ask ledger entry, Memory chain, Decision Surface revision, and Launch Tracker matrix is backed by open Effect Schemas in `@openagentsinc/shared` and runs identically on self-hosted `apps/web` + Desktop or managed OpenAgents Cloud.

---

## 10. Phased Delivery & End-to-End Verification Plan

| Phase | Deliverables | End-to-End Verification Gate |
| :--- | :--- | :--- |
| **Phase P1 — Async Ask Loop & Triage Dashboard** | `sessionAsks` & `askRoutingRules` Confect tables; `/email`, `/slack`, `/ask` skills; HTML newsletter renderer; Gmail/Slack inbound reply webhooks; Fleet Triage Dashboard + `auto_resume` / 1-click inject | Trigger `/email` and `/slack` from a live Desktop worktree session; verify `[ASK]` HTML & Slack block delivery; reply externally; verify dashboard flips to `ask_reply_ready` and resumes the exact local session end-to-end. |
| **Phase P2 — Hosted Live Decision Surfaces** | `decisionSurfaces`, `decisionSurfaceRevisions`, `decisionSubmissions` tables; `/surface` tool; `@openagentsinc/ui` interactive cards, Recommendation badges, queued answer tray, multiplayer sidebar chat, and `v1 -> v2` recompute loop | Generate a Live Decision Surface from a multi-file spec session; open share URL as two distinct WorkOS team accounts; queue option choices + freeform notes; click **Send to Agent** and verify live session turn execution + `v2` surface update. |
| **Phase P3 — Cross-Repo User Memory & Team Semantic RAG** | Cross-repo `scope: "user"` auto-hydration in Desktop/CLI/Web; `knowledgeChunks` + `knowledgeEmbeddings` over `ConnectorMount` shared folders & repo docs; Memory Inspector UI | Record a personal rule in Repo A; open a fresh session in Repo B and verify rule enforcement; mount a shared team folder, run a meaning-based query, and verify cited retrieval + strict denial for unauthorized accounts. |
| **Phase P4 — Peer Agent Mesh & Scoped Operational MCP** | `agentConsultGrants` + `consult_peer_agent` over Enrolled Desktop Hosts (`consult_read`) & Cloud; `draft_for_signoff` mobile/Slack cards; declarative operational MCP views with column redaction & `approval_gated_write` | Query Teammate B's Delegate Agent from Teammate A's session (verify grounded citation & zero access to private paths); invoke a sales/ops MCP lookup + approval-gated mutation from a non-admin team member account. |
| **Phase P5 — Launch Tracker & Progressive Operator Inbox** | `ProjectLaunchTracker` workstream board, 4-state scope dial (`keep_full` / `keep_reduced` / `defer` / `cut`), live engineering capacity gauge, and 3-stage `OperatorInbox` messaging template | Import 20+ spec workstreams into a Project Launch Tracker, adjust scope dials collaboratively, verify capacity math and spec status sync, and exercise `human_monitored -> agent_drafted -> policy_autonomous` inbox handoff. |
