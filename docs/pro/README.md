# OpenAgents Pro — Project-Centric Protocol Primitives & `/v1` Managed Agents Parity

- **Date:** 2026-12-14
- **Status:** Waves 1–5, Slack Agent v1 (`2223647657`), Pro Console UI, and Headless AI Agent Self-Registration (`$5.00` GitHub Credit + `/AGENTS.md` / `/skill.md`) Implemented · Next-Wave Autonomous Lifecycle, Action Review & Workspace Snapshot Roadmap Specified (`SLACK_AGENT_SPEC.md` §10–§18)
- **Headless AI Agent Self-Registration (Zero UI):** Autonomous agents can self-register at `POST https://openagents.com/api/auth/agent/register`, send their human owner the returned `claim_url` (`GET /api/auth/agent/github/start?code=OA-XXXX-XXXX`) to link GitHub (`read:user`, `user:email`, zero OpenAgents login UI) for a one-time **$5.00** (`5,000,000` micros, 30-day) onboarding credit per GitHub user ID, poll `POST /api/auth/agent/register/poll` once for their live `oa_live_...` API key, check status at `GET /api/auth/agent/status`, and call `POST /api/v1/chat/completions`, `POST /api/v1/messages`, and `POST /api/v1/responses`. Canonical agent docs live at `https://openagents.com/AGENTS.md`, `https://openagents.com/skill.md`, and `https://openagents.com/agents/register.md`.
- **Scope:** `docs/pro`, `apps/web/confect`, `apps/web/convex`, `packages/shared`, `packages/ui`, `packages/agent`, `packages/effect-acp`, `apps/desktop`, `apps/ios`, `apps/android`, `apps/cli`
- **Companion Specifications:** [`../architecture/2026-12-08-openagents-unified-local-cloud-spec.md`](../architecture/2026-12-08-openagents-unified-local-cloud-spec.md) (*OpenAgents: One Composable General Agent Across `Local` (Agent Q) and `Cloud` (Routed Collective)*) · [`../rsi/MASTER_SPEC.md`](../rsi/MASTER_SPEC.md) (*OpenAgents RSI — Recursive Self-Improvement as a Service, Guided Benchmark Synthesis, Sealed Holdout Promotion & Cloud USD Credits*) · [`COMPANY_ALIGNED_OPERATORS_SPEC.md`](COMPANY_ALIGNED_OPERATORS_SPEC.md) (*Company-Aligned Operators — Role/Mission Onboarding, Promise Ledger, Ambient Triage, Colleague Engine, Scoped Implicit Learning, Sovereign `Opera-1` LoRAs on Psionic & Open Company Agent Bench*) · [`SLACK_AGENT_SPEC.md`](SLACK_AGENT_SPEC.md) (*OpenAgents in Slack (`@OpenAgents`) — Multiplayer Team Agent, Zero-Secret Agent Proxy, Action Review & `$0.00` Self-Hosted Agent Q Fleet*) · [`../agent-q/MASTER_SPEC.md`](../agent-q/MASTER_SPEC.md) · [`../agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md`](../agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md) · [`../audits/2026-12-07-local-vs-pro-two-track-architecture-audit.md`](../audits/2026-12-07-local-vs-pro-two-track-architecture-audit.md) (*Two-Track `Local` vs. `Pro` Full Codebase Audit & Architecture Spec*)

---

## 1. Architectural Thesis: Primitives Over Workflow Silos

Small, high-velocity teams running parallel coding and operational agents across multiple repositories hit six recurring coordination walls:

1. **Unavailable Decision-Makers & Dangling Sessions:** Ambiguities during multi-repo implementation stall threads when key stakeholders have minimal synchronous availability, causing builders to accumulate dozens of paused sessions and heavy context-switching debt.
2. **Single-Repo Ephemeral Memory:** Standing personal instructions stay trapped inside single chat threads or single repository directories instead of following the individual across every codebase and runtime.
3. **Fragmented Organizational Context:** Institutional knowledge is scattered across personal machines, chat histories, draft specs, and shared cloud storage folders without unified, ACL-enforced semantic retrieval.
4. **Siloed Teammate Agents:** Colleagues accumulate rich local workflows, session histories, and curated notes on their machines, yet teammates' agents have no policy-governed way to consult that context or request pre-drafted confirmations.
5. **Non-Engineering Data & Action Bottlenecks:** Go-to-market, onboarding, support, and operations teammates need safe lookups and bounded mutations against production systems where raw database credentials cannot be shared.
6. **Localhost-Only Visual Synthesis & Deadline Scope Overload:** Synthesizing dozens of concurrent launch workstreams, third-party vendor integrations, customer messaging rollouts, and UX trade-offs requires interactive visual surfaces and capacity-bounded work graphs that live on shared infrastructure—without proprietary cloud artifact lock-in.

### Design Rule: Compose Inside `Project` & `Scope`, Never Encode App Logic as Top-Level Silos

Rather than inventing separate top-level REST silos (`asks`, `surfaces`, `launch-tracker`, `operator-inbox`, `peer-consult`, `operational-toolsets`), OpenAgents Pro solves all six problems by combining:

1. **Six irreducible OpenAgents Protocol (`v1`) primitives** ([openagents-protocol-spec.md](../protocol/openagents-protocol-spec.md)) scoped under **Projects** (`prj_`) and hierarchical **`Scope` (`session -> project -> user -> team`)**.
2. **Full `/v1` Messages & Managed Agents Platform API parity (`2026-10-21` + Beta)** ([projects-api-v1alpha1.md](../protocol/projects-api-v1alpha1.md)) so standard `/v1` SDKs, CLI harnesses, and enterprise integrations run unmodified against OpenAgents Cloud or self-hosted deployments.
3. **User-space composition** (`Skill`, `Workflow`, `DecisionFunction`, `MCP App`, `Projection`) for channel formatting, routing rules, visual canvases, launch boards, and staged customer inboxes.

---

## 2. Unified System Architecture

```mermaid
flowchart TD
  subgraph Clients["Client & SDK Surfaces"]
    UI["Web, Desktop, iOS & Android (@effect/ui)"]
    CLI["CLI & Loopback SDK (openagents / oa-desktop)"]
    ExtSDK["/v1 Compatible SDKs (2026-10-21 + Managed Agents Beta)"]
  end

  subgraph Primitives["Six Irreducible Protocol Primitives (Confect / Convex)"]
    Ixn["1. Interaction (ixn_ — Question | Approval | CustomTool | Signoff)"]
    Ctx["2. Context & Memory (memoryFacts + memoryStores + contextChunks RAG)"]
    Cap["3. Capability, Grant & DisclosurePolicy (cap_ / grnt_ / dpol_ + Vaults vlt_)"]
    Art["4. Revisioned Resource & MCP App Bridge (projectLibraryItems + Revisions artv_)"]
    Wrk["5. Work Graph (work_ — openagents.work.v1 Initiative | Milestone | Work | Decision)"]
    Prj["6. Projection & ActivitySummary (Cross-Project Attention Rollups)"]
  end

  subgraph Managed["/v1 Platform & Managed Agents Runtime"]
    Ag["Agents & Versions (agent_)"]
    Ses["Managed Sessions, Threads, Events & Resources (sesn_ / sthr_ / sevt_ / sres_)"]
    Env["Environments (env_ — Cloud Sandbox & Self-Hosted Enrolled Hosts)"]
    Dep["Deployments, Runs, Batches, Files, Skills & Webhooks (depl_ / batch_ / file_ / skill_ / whk_)"]
  end

  subgraph AppLayer["Pure Application Compositions (Zero Bespoke Backend Silos)"]
    SlackAgent["OpenAgents in Slack (@OpenAgents Multiplayer Team Agent)"]
    AskSkill["/email & /slack Digest Skills + Webhook Signal Resume"]
    Canvas["Shared Live Decision Surfaces (io.modelcontextprotocol/ui)"]
    PeerACP["Peer Agent Consultation (@effect-acp + DisclosurePolicy)"]
    OpMCP["Role-Scoped Operational MCP Views & Gated Actions"]
    Tracker["Launch Scope & Capacity View + Progressive Messaging Workflow"]
  end

  Clients <--> Primitives
  Clients <--> Managed
  Managed <--> Primitives
  AppLayer --> Primitives
  AppLayer --> Managed
```

---

## 3. Primitive vs. Application Composition Matrix

| User / Team Workflow | Core Primitives Used | Application-Layer Composition (No Custom Backend Silo) |
| :--- | :--- | :--- |
| **Multiplayer Slack team agent (`@OpenAgents`, [`SLACK_AGENT_SPEC.md`](SLACK_AGENT_SPEC.md))** | `ManagedSession` (`sesn_` / `sthr_`) + `Agent` (`agent_`) + `Vault` (`vlt_`) + `CapabilityGrant` (`grnt_`) + `Interaction` (`ixn_`) + `MemoryStore` (`memstore_`) + `Deployment` (`depl_`) + `Environment` (`env_`) | Shared channel & thread sessions with `< 5 ms` zero-mention multiplayer steering, `$0.00` `Olmicro` / `System One` ambient channel triage, department service-account personas + Zero-Secret `#authority` Agent Proxy, notification-aware `Interaction` approvals, durable `/v1/files` + `MCP App` surfaces, USD spend caps, and dual execution across ephemeral Cloud Sandboxes or `$0.00` Self-Hosted Enrolled **Agent Q** hardware. |
| **Outbound `/email` & `/slack` decision digests + auto-resume** | `Interaction` (`ixn_`) + `Project` webhook/connector signal + `ActivitySummary` | A `Skill` (`openagents.skill.v1`) extracts open `Interaction` choices + recommendations, renders a mobile-first `[ASK]` HTML digest or interactive chat blocks via a scoped `ConnectorMount`, records `externalBindings`, and resolves `ixn_` when the inbound webhook/connector reply lands—waking the paused thread or workflow automatically (`resumeMode: "auto" \| "confirm"`). |
| **Incoming ask inbox, session picker & persistent routing rules** | `Interaction` + `Projection` (`attention = input \| approval`) + `Workflow` (`effect/workflow`) + `DecisionFunction` (`gemini-decision-1`) | Cross-project inbox reads `Projection`; persistent routing rules are declarative Project `Workflows` or `ProjectCoordinator` `DecisionFunction` rules (`route_followup \| spawn_threads`) triggered on incoming `Interaction` or webhook events. |
| **"Remember moving forward" across all repos + org semantic RAG** | Hash-chained `memoryFacts`/`memoryEvents` (`scope: "user" \| "project" \| "team"`), `/v1/memory_stores` (`memstore_`), and `contextChunks` (`searchIndex` + `vectorIndex`) | `scope: "user"` memories auto-hydrate into every session regardless of `cwd`/repo; `context.select` runs ACL-filtered hybrid lexical + vector retrieval across `memory`, `projectLibraryItems`, repo docs, and `ConnectorMount` shared cloud folders, surfacing `EvidenceGraph` `contradicts \| supersedes` edges. |
| **Cross-teammate agent-to-agent context consultation** | `@openagentsinc/effect-acp` (`transport: "acp"`, `ChildSession`) + `CapabilityGrant` (`effects.delegates = true`, `DesktopHost` `consult_read`) + `DisclosurePolicy` (`HistoryObserverGrant`) + `Interaction` | Calling `@teammate` dispatches a read-only ACP consultation to the teammate's authorized Cloud or Enrolled Desktop runtime. High-confidence allowed scopes return grounded citations immediately; `requireSignoff` scopes emit a pre-drafted `Interaction` (`disclosure_signoff`) for 5-second mobile/chat approval. |
| **Least-privilege internal DB/app tools for sales & ops** | `Capability` (`cap_`, `transport: "mcp"`) + `Vault` (`vlt_` / `OAuthConnection`) + `CapabilityGrant` (`reads`, `writes`, `Bounds`) + `DisclosurePolicy` (`redactedFields`) + `Interaction` (`action_approval`) | Engineers publish narrow read views and parameterized actions on a Project/Team. Server-side `Vault` holds DB/API credentials; `DisclosurePolicy` strips PII columns; `conditional \| always` write policies suspend on an `Interaction` approval card before executing. |
| **Shared interactive decision surfaces (live canvases)** | `projectLibraryItems` (`kind: "artifact"`, `mimeType: "text/html;profile=mcp-app"`) + `projectLibraryRevisions` (`artv_`, `expectedRevision`) + `MCP Apps` (`io.modelcontextprotocol/ui`) | `/surface` publishes a sandboxed interactive `@effect/ui` / HTML surface into the Project Library with visual diagrams, multiple-choice recommendation cards, collaborator comments (`MessageAuthor`), and a host JSON-RPC bridge (`POST /api/projects/:id/library/:itemId/bridge`) that resolves `Interactions` or submits a `TurnIntent` to emit `revision + 1`. |
| **Multi-workstream launch tracker & capacity dial** | `workItems` (`openagents.work.v1.Item`: `kind`, `state`, `disposition`, `relations`, `resources`, `dueAtMs`, `timeboxEstimateDays`) + `projects` (`targetLaunchMs`, `availableEngineerDays`, `riskBufferPct`) | Spec triage boards (`keep_full \| keep_reduced \| defer \| cut`) and engineering capacity gauges are Project Projections / `mcp-app` views over the `workItems` graph—linked directly to repo paths, PRs, threads, and `Interactions`. |
| **Customer messaging inbox (`human -> draft -> autonomous`)** | `Project` (`WorkspaceMode = "knowledge"`) + `ConnectorMount` + `Workflow` (`webhook` -> `agent` -> `ask` `Interaction` -> `step`) + `CapabilityGrant` | Day 1 runs with `ask()` always enabled (human staff inbox with agent context sidecar & draft); graduating intents to autonomous execution adjusts the `DecisionFunction` confidence gate and `CapabilityGrant` without changing APIs. |

---

## 4. `/v1` Platform & Managed Agents API Parity (`2026-10-21` + Beta)

In addition to first-party Project routes (`/api/projects/:id/*`, `/api/scopes/:scope/:scopeId/*`), OpenAgents Pro provides full schema and behavioral parity with the `/v1` Messages & Managed Agents API surface so external SDKs and harnesses operate against the same Confect/Convex backing store:

| API Family | `/v1` Endpoints | Canonical ID Prefix & Confect Backing Tables |
| :--- | :--- | :--- |
| **Messages & Token Counting** | `POST /v1/messages`, `POST /v1/messages/count_tokens`, `POST /v1/responses`, `POST /v1/responses/count` | Stateless or stored turns (`turns`, `turnEvents`, `streamDeltas`); enforces `2026-10-21` version header semantics |
| **Async Batches** | `POST/GET /v1/messages/batches`, `GET /v1/messages/batches/:id{/results}`, `POST .../cancel` (mirrored on `/v1/responses/batches`) | `batch_` — `inferenceBatches`, `inferenceBatchItems` |
| **Models** | `GET /v1/models`, `GET /v1/models/:id` | Shared catalog (`@openagentsinc/shared`) + workspace rate/capability descriptors |
| **Files** | `POST/GET /v1/files`, `GET /v1/files/:id{/content}`, `DELETE /v1/files/:id` (`?scope_id=sesn_...` for `/mnt/session/outputs/`) | `file_` / `genf_` — `workspaceFiles` |
| **Skills & Versions** | `POST/GET /v1/skills`, `GET/DELETE /v1/skills/:id`, `POST/GET /v1/skills/:id/versions`, `GET/DELETE .../versions/:version` | `skill_` / `skillv_` — `skills`, `skillVersions` |
| **User Profiles** | `POST/GET /v1/user_profiles`, `GET/POST/DELETE /v1/user_profiles/:id` | `usrp_` — `userProfiles` |
| **Managed Agents** | `POST/GET /v1/agents`, `GET/POST /v1/agents/:id`, `POST /v1/agents/:id/archive`, `GET /v1/agents/:id/versions` | `agent_` — `agents`, `agentVersions` |
| **Managed Sessions** | `POST/GET /v1/sessions`, `GET/POST/DELETE /v1/sessions/:id`, `POST /v1/sessions/:id/archive` | `sesn_` — `managedSessions` |
| **Session Events & Threads** | `POST/GET /v1/sessions/:id/events`, `GET .../events/stream`, `GET /v1/sessions/:id/threads{/:tid}`, `POST .../archive`, `GET .../events`, `GET .../stream` | `sevt_` / `sthr_` — `managedSessionEvents`, `managedSessionThreads`, `interactions` |
| **Session Resources** | `POST/GET /v1/sessions/:id/resources`, `GET/POST/DELETE /v1/sessions/:id/resources/:rid` | `sres_` — `managedSessionResources` |
| **Environments & Self-Hosted Work** | `POST/GET /v1/environments`, `GET/POST/DELETE /v1/environments/:id`, `POST .../archive`, `GET .../work{/stats}`, `POST .../work/:wid/stop` | `env_` / `envk_` — `environments`, `desktopHosts`, `desktopExecs` |
| **Deployments & Runs** | `POST/GET /v1/deployments`, `GET/POST /v1/deployments/:id`, `POST .../{pause,unpause,run,archive}`, `GET /v1/deployment_runs{/:id}` | `depl_` / `drun_` — `deployments`, `deploymentRuns` |
| **Vaults & Credentials** | `POST/GET /v1/vaults`, `GET/POST/DELETE /v1/vaults/:id`, `POST .../archive`, `POST/GET /v1/vaults/:id/credentials{/:cid}`, `POST .../{archive,mcp_oauth_validate}` | `vlt_` / `vcrd_` — `vaults`, `vaultCredentials` (secrets AES-256-GCM encrypted, write-only) |
| **Memory Stores & Versions** | `POST/GET /v1/memory_stores{/:id}`, `POST .../archive`, `POST/GET/PATCH/DELETE .../memories{/:mid}`, `GET .../memory_versions{/:vid}`, `POST .../redact` | `memstore_` / `mem_` / `memver_` — `memoryStores`, `memoryStoreEntries`, `memoryStoreVersions` |
| **Webhook Endpoints** | `POST/GET /v1/webhook_endpoints`, `GET/POST/DELETE /v1/webhook_endpoints/:id`, `POST .../{rotate_secret,disable,enable}` | `whk_` / `whe_` — `webhookEndpoints`, `webhookDeliveries` |
| **Workspaces & Projects** | `/v1/workspaces/:ws/{members,invitations,keys,limits,audit}`, `/api/projects/:id/{workspace,interactions,work,library,context,acp,workflows}` | `ws_` / `prj_` — `teams`, `teamMembers`, `projects`, `workItems`, `projectLibraryItems` |

---

## 5. Project-Centric & Scoped Primitive HTTP Endpoints

Alongside `/v1/*` parity endpoints, OpenAgents' first-party UI (`@effect/ui`) and CLI (`openagents`, `oa-project`) operate over Project-scoped and `Scope`-addressed routes:

- **Interactions & Attention Projections:**
  - `GET  /api/projects/:id/interactions` · `POST /api/projects/:id/interactions` · `POST /api/projects/:id/interactions/:interactionId/resolve` · `POST .../withdraw`
  - `GET  /api/projections/attention` — Cross-project `ActivitySummary` & open `Interaction` feed for the signed-in principal
- **Scoped Memory & `openagents.context.v1` Selection:**
  - `GET  /api/scopes/:scope/:scopeId/memory` · `POST /api/scopes/:scope/:scopeId/memory` (`remember | revise | forget`)
  - `POST /api/projects/:id/context/select` — Hybrid BM25 (`searchIndex`) + vector (`vectorIndex`) `ContextSelection` & `EvidenceGraph` across `session + project + user + team` sources
- **Revisioned Project Library & `MCP Apps` Live Surfaces:**
  - `PUT  /api/projects/:id/library/:itemId` — Conditional `DocumentReplacement` (`expectedRevision`) writing `projectLibraryRevisions`
  - `GET  /api/projects/:id/library/:itemId/revisions` — List/fetch immutable artifact revisions (`artv_`)
  - `POST /api/projects/:id/library/:itemId/bridge` — `io.modelcontextprotocol/ui` action bridge (`resolve_interactions | submit_turn | patch_work_items`)
- **Project Work Graph (`openagents.work.v1`):**
  - `GET  /api/projects/:id/work` · `POST /api/projects/:id/work` (`create | replace` with optimistic `expectedRevision`)
- **Capabilities, Grants, Disclosure Policies & ACP Delegation:**
  - `GET/POST /api/scopes/:scope/:scopeId/capabilities` · `GET/POST /api/scopes/:scope/:scopeId/grants` · `PUT /api/scopes/:scope/:scopeId/disclosure-policy`
  - `POST /api/projects/:id/acp` — `@openagentsinc/effect-acp` delegated consultation/execution under active `CapabilityGrant` + `DisclosurePolicy`

---

## 6. Confect / Convex Schema Catalog (`apps/web/confect/tables/`)

All new schemas are strictly additive (`Schema.optional` on extended existing tables; dedicated indexed tables for new protocol & `/v1` resources) so live Convex deployments upgrade with zero downtime:

1. **Interactions & Work Graph (`openagents.session.v1`, `openagents.work.v1`, `openagents.workspace.v1`):**
   - `interactions` (`by_interactionId`, `by_project_state`, `by_account_state`, `by_recipient_state`, `by_target`, `by_replyTokenDigest`)
   - `workItems` (`by_workItemId`, `by_project_updated`, `by_project_kind_state`, `by_project_disposition`, `by_accountable`)
   - `projectLibraryRevisions` (`by_revisionId`, `by_item_revision`, `by_project_created`)
   - Additive fields on `projects`, `projectLibraryItems`, `conversations`, `environments`, and `desktopGrants` (`"consult_read"` right)
2. **Context, Memory Stores & Hybrid RAG (`openagents.context.v1`, `/v1/memory_stores`):**
   - `memoryStores`, `memoryStoreEntries`, `memoryStoreVersions`
   - `contextChunks` (with `.index(...)`, `.searchIndex("by_text", ...)`, and `.vectorIndex("by_embedding", { dimensions: 1536, ... })`)
3. **Capabilities, Policy & Vaults (`openagents.capability.v1`, `openagents.policy.v1`, `/v1/vaults`):**
   - `capabilities`, `capabilityGrants`, `disclosurePolicies`
   - `vaults`, `vaultCredentials` (strictly server-internal encrypted secret storage)
4. **Managed Agents, Sessions, Files, Skills, Batches, Profiles, Deployments & Webhooks (`/v1/*`):**
   - `agents`, `agentVersions`
   - `managedSessions`, `managedSessionThreads`, `managedSessionEvents`, `managedSessionResources`
   - `workspaceFiles`, `skills`, `skillVersions`, `inferenceBatches`, `inferenceBatchItems`, `userProfiles`
   - `deployments`, `deploymentRuns`, `webhookEndpoints`

---

## 7. Security & Non-Negotiable Invariants

1. **Fail-Closed Secret Isolation:** Vault credentials (`vaultCredentials.secretEnc`), OAuth tokens (`oauthConnections.tokenEnc`), and webhook secrets (`webhookEndpoints.secretEnc`) are encrypted server-side (AES-256-GCM + AAD) and exposed exclusively through `internalQuery` / `internalMutation` Confect specs—never returned in public queries, client snapshots, or model prompts. Memory writes, outbound interaction digests, and context chunks run deterministic secret scanning before persistence.
2. **ACL-Before-Rank Retrieval:** Both `searchIndex` and `vectorIndex` queries on `contextChunks` filter by `(scope, ownerId, visibility)` prior to ranking; private mounts and personal conversations never leak across principals.
3. **Optimistic Concurrency & Idempotency:** Shared mutations on `projects`, `projectLibraryItems`, `workItems`, `agents`, `memoryStoreEntries`, and `disclosurePolicies` enforce monotonic `revision` / `contentSha256` preconditions (`409 revision_conflict`) and `Idempotency-Key` deduplication.
4. **USD Credits Only in Product UI:** All user-facing usage, budget ceilings, and balance readouts across Web, Desktop, and Mobile display USD credits (`$`) only (`budgetUsdMicros` / `costUsdMicros`), with zero third-party branding leaks.

---

## 8. Next-Wave Platform & Slack Agent Roadmap (`Phases S2–S8`, [`SLACK_AGENT_SPEC.md`](SLACK_AGENT_SPEC.md) §10–§18)

With Pro Primitives Waves 1–5 (`43faa51167`), Global Attention Inbox (`7eb67a6883`), Live MCP Apps Surfaces (`829cdcb8f4`), Enrolled Desktop `consult_read` ACP (`8b5240cdb5`), and Slack Agent v1 (`2223647657`) shipped on `origin/main`, the next architectural waves extend both `@OpenAgents` in Slack and the shared Pro control plane across seven tightly scoped slices ([`SLACK_AGENT_SPEC.md`](SLACK_AGENT_SPEC.md) §10–§18):

1. **Two-Layer Pre-Execution Action Review (`S2`):** Deterministic `#authority` Coax policy + bounded semantic `ActionReviewer` (`Allow | Ask | Deny`) before every external-effect tool or remote MCP call—enforcing 3-tier cryptographic author provenance (`requester` vs. `teammate` vs. `external`), multiplayer **teammate holds** (*"hold off"*, *"ask me first"*), immutable numeric provider `senderId` matching (with quote/code stripping), child-agent `brief` confinement, fail-closed `internal` vs. `world` audience classification, and explicit `skipReview` allowlists over untrusted remote MCP `readOnlyHint` annotations.
2. **Autonomous Code-Change Upkeep, `noReply` & Watches vs. Automations (`S3`):** Draft-PR-only code changes where human merges and requester reviews first; zero-token quiet webhook transitions (`approved`, `closed_unmerged`, `ready_for_review`) + `30s` event coalescing + `pull_request.checks.passed` suite aggregation; `noReply(note)` silent upkeep turns (`0` Slack spam); `2m` debounced GraphQL merge-conflict detection with stack-aware `gh stack rebase` + `[Keep fixing]` anti-churn circuit breaker; PR description quality gate; and first-class separation of ephemeral thread **Watches** (`14d/30d` TTL) from durable **Automations** (`Message | No action | Misconfigured`, `10/min` rate breaker, cross-channel rehoming, and automatic credential downgrade when edited by a non-creator).
3. **Just-in-Time Steering & Prompt-Cache-Stable Tooling (`S4`):** Static `tools()` across every turn paired with dynamic `disabledTools(ctx)` reasons (preserving `SlotBook` KV and cloud prefix caches), `$skill-name` explicit playbooks (`<= 6` skills, human/automation-only, `disable-model-invocation`), `beforeToolExecute` (`redirect | deny | replaceInput`), out-of-band `afterToolExecute` `nudge(message)` preserving valid JSON for Code Mode scripts, per-event watch `guidance`, declarative `SOUL.md`/`WORLD.md`/`DESCRIPTION.md` bundles, and `oa:slack check | chat -p` Slack-free local validation.
4. **Zero-Secret Placeholder Proxy, 3-Tier OAuth/CIMD & Workload Identity (`S5`):** `host_managed_credential` placeholder replacement with unconditional `Sec-Fetch-Site` browser credential stripping (blocking Playwright/Chromium exfiltration), Admin Service Accounts (`userOAuth: false` high-risk tool hiding) + private per-user OAuth checkpoint auto-resume, OAuth 2.1 **Client ID Metadata Documents (CIMD)**, GCP IAP/Cloud Run + Azure Entra ID + AWS OIDC federation (`environment:production` locked), and two-deploy `<keyId>:<key>` encryption keyring rotation.
5. **Prewarmed Workspace Snapshots, Split `(QLlmRoute, QExecutionWorld)` & Cost-Modeled Cache/Compaction (`S6`):** Content-addressed `profile_hash` sandbox snapshot warmup (`oa:slack snapshot create`) with credential-free multi-repo Workspace recipes (`/system/workspaces`, per-Workspace `vcpus`, `15m` activity keepalive, `$100` / `1,000`-call turn budgets), Tailscale Split Inference (`$0.00` CUDA `psionic-qwen4-serve` + cloud/remote repo execution per [`SPLIT_INFERENCE_EXECUTION_SPEC.md`](../agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md)), 30-day survival-curve prompt cache warming (`24h` miss breaker), and 3-way micro-USD idle compaction (`warm | compact | stop`).
6. **Contradiction-Retiring Memory & Native Slack Surfaces (`S7`):** Compaction-aware recall dedup, zero-request turn skip, automatic stale-memory archival on contradiction/supersession (`Active`/`Archived` Memories UI with 1-click Restore under strict `ACL-Before-Rank` private isolation), zero-downtime per-model vector backfill (`15s/min`), Slack App Home (`app_home_opened`), native `agent_session_stopped`, `link_shared` `[Continue here]` session handoff unfurls, Work Objects (`entity_details_requested`), `search:read.public`, and `allowedDomains`.
7. **Viewer-Scoped `objectLinks`, Tree Status Roll-Ups, DND Push, `/code` ROI & 18-Provider Catalog (`S8`):** `<intent-filter>` `objectLinks` (`canView` via `viewerEgress`/`viewerMcp`, `cacheOnlyReads` `0`-RPC feed loads, batch `prefetch`), bidirectional `<@U123>` <-> `@login` / `#123` / `PROJ-123` rewriting, `treeState` roll-up lattice (`needs_input > failed > working > idle > stopped | done`), `around`/`unreadCursor`/`mailbox` pagination, `dnd:read` + working-hours push notification hygiene, `/code` merge-rate/cost analytics, OAuth 2.1 CIMD `/api/mcp` scopes, and 18 read-only-first provider manifests + `$visual-web-qa` / `$demo-video` walkthrough media pipeline.
