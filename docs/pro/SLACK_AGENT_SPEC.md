# OpenAgents in Slack (`@OpenAgents`) — Multiplayer Team Agent Specification

- **Date:** 2026-12-06
- **Status:** v1 Core Shipped (`2223647657`: `#authority` `slack-agent-policy.coax`, Confect Tables, Outbound Socket Mode + Signed `v0` Webhooks, `Teams -> Slack Agent` UI, `oa:slack` CLI, and Dual `$0.00` Agent Q / Cloud `SessionHub` Bridge) · Next-Wave Autonomous Lifecycle & Action-Review Roadmap Specified (`Phases S2–S8`, §10–§18)
- **Scope:** `docs/pro`, `apps/web/confect`, `apps/web/src/server`, `packages/shared`, `packages/agent`, `packages/effect-acp`, `packages/ui`, `apps/desktop`, `apps/daemon`, `runtime/agent`, `runtime/cloud`, `runtime/pay`
- **Companion Specifications:** [`docs/pro/README.md`](README.md) · [`docs/agent-q/MASTER_SPEC.md`](../agent-q/MASTER_SPEC.md) · [`docs/agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md`](../agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md) · [`docs/agent-q/symbolic-reasoning-lessons.md`](../agent-q/symbolic-reasoning-lessons.md) · [`docs/agent-q/PROGRAMMATIC_CONTROL.md`](../agent-q/PROGRAMMATIC_CONTROL.md)

> **Verification & scope note (`AGENTS.md`):** Every section below explicitly separates **what is already shipped on `origin/main`** (`2223647657` Slack Agent v1, `0f74c74982` + `43faa51167` Pro Waves 1–5, `7eb67a6883` Global Attention Inbox, `829cdcb8f4` Live MCP Apps Surfaces, `8b5240cdb5` Enrolled Desktop `consult_read` ACP Bridge) from the **Next-Wave Autonomous Code-Change, Pre-Execution Action Review, JIT Steering, Watches/Automations, Zero-Secret Placeholder Proxy, Prewarmed Snapshot, Cache-Warming, Memory Consolidation & Native Slack Surface Deliverables (`Phases S2–S8`, §10–§18)** specified here for implementation and live E2E qualification.

---

## 1. Executive Summary & Architectural Thesis

**OpenAgents in Slack** (`@OpenAgents`) is OpenAgents Pro's always-on, multiplayer team agent inside Slack. Team Owners pair a Slack workspace, scope repositories, connectors, and encrypted `Vault` service accounts per channel, set organization and per-channel USD spend caps, and invite `@OpenAgents` into working channels so anyone on the team can delegate real engineering, analytics, operational, and cross-functional work where collaboration already happens.

### 1.1 Three Pillars That Separate a Team Agent from a Chatbot

1. **Multiplayer by Default:** One shared agent context per channel and per active thread. Every channel member sees the same progress, steers in-flight runs in `< 5 ms` by replying in-thread without re-mentioning `@OpenAgents`, or picks up where a teammate left off.
2. **Proactive ("Ambient") & Long-Running:** Maintains inspectable per-channel and per-project memory, works across hours or days, schedules its own follow-up routines and PR/incident watches (`depl_`), nudges stalled approvals (`ixn_`), and uses a calibrated local/edge decision gate to chime in on unmentioned channel discussions only when high-confidence grounded context exists.
3. **Organization-Owned & Department-Scoped Identities:** Executes under admin-provisioned service accounts in encrypted `Vault`s (`vlt_`) and the **OpenAgents GitHub App**—never impersonating the human requester's personal login. Organizations can provision distinct department personas (for example `@OpenAgents`, `@Q-Eng`, `@Q-Data`, `@Q-Sales`, `@Q-Ops`), each isolated to its own channels, `Project`, `CapabilityGrant`s, `MemoryStore`s, and `DisclosurePolicy`.

### 1.2 Three Structural Advantages of the OpenAgents Pro + Agent Q Design

First-generation cloud-only Slack agents suffer from five structural bottlenecks: bespoke backend silos disconnected from local IDEs, opaque cloud-only consumption pricing, ephemeral sandbox file loss when threads go idle, silent Slack message edits that fail to notify humans when checklists stall, and exclusion from enterprises requiring Zero Data Retention (ZDR), customer-managed keys (CMEK), or strict on-premises code custody.

OpenAgents in Slack resolves all five by combining **OpenAgents Pro (`docs/pro/README.md`)** with **Agent Q (`docs/agent-q/MASTER_SPEC.md`)**:

1. **Zero Bespoke Silos (Pure Protocol Composition):** Every Slack channel binding, thread session, approval card, memory note, canvas, and scheduled watch is a projection over OpenAgents' **Six Irreducible Protocol (`v1`) Primitives** and **`/v1` Managed Agents runtime** (`agent_`, `sesn_`, `sthr_`, `sevt_`, `ixn_`, `vlt_`, `memstore_`, `depl_`, `whk_`, `work_`). Tasks started in Slack are simultaneously inspectable, steerable, and auditable across OpenAgents Web, Desktop, Mobile, CLI, and `/v1` SDKs.
2. **Dual Execution Plane (`$0.00` Self-Hosted Agent Q + Elastic Cloud Sandboxes):** Channels can run on zero-ops ephemeral **OpenAgents Cloud Sandboxes** (`envKind: "cloud"`, `world.cloud-boat`) *or* bind to customer-enrolled **Self-Hosted Agent Q Hosts** (`envKind: "self_hosted"`, `psionic-qwen4-serve` + `Qwen4-35B-A3B` + Tassadar Class-E exact `binary64` weight cores inside hardware-isolated Micro-VMs). Self-hosted channels run at **`$0.00` marginal inference cost** while keeping source code, weights, and `sealed-file.v2` (`X25519 + ML-KEM-768`) transcripts inside the customer's VPC/hardware—unlocking ZDR, CMEK, and regulated workloads by construction.
3. **Symbolic Continuity, Durable Artifacts & Notification-Aware Decisions:**
   - **No post-compaction amnesia:** Multi-day Slack threads persist Agent Q's typed **`QSymbolicStateLedger`** (`goalContract`, `compactionImmuneConstraints`, `confirmedInvariants`, `activeHypotheses`, `falsifiedDeadEnds`, `subgoals`), preserving `+40.0 pp` stateful reasoning continuity across compactions and sandbox sleep cycles.
   - **Zero idle file loss:** Generated files, charts, and CSVs in `/mnt/session/outputs/` automatically persist to `/v1/files` (`workspaceFiles`), while interactive dashboards and trade-off boards publish as revisioned **`MCP Apps` (`io.modelcontextprotocol/ui`)** in the Project Library (`projectLibraryItems` / `artv_`).
   - **No silent-edit stalls:** Routine step updates edit a single live status card in place, whereas human questions, write approvals, and completion milestones emit first-class **`Interaction` (`ixn_`)** thread replies (triggering real Slack, mobile, and cross-project inbox notifications) that auto-resume the paused session when resolved.

---

## 2. Surfaces, Product Fit & Transport Roadmap

### 2.1 Three Surfaces Inside Slack

| Slack Surface | Execution Identity & Access Scope | Billing Target | Behavior & Guardrails |
| :--- | :--- | :--- | :--- |
| **1. Channels & Threads** *(Primary Multiplayer Mode)* | Bound `Project` (`prj_`) + Department `Agent` (`agent_`) acting via Team/Project `Vault` (`vlt_`) service accounts and `CapabilityGrant`s (`grnt_`) | **Team USD credit pool** (or `$0.00` on self-hosted `Agent Q` `env_`) | Shared transcript and `ManagedSession` (`sesn_`). Everyone in the channel sees the exchange, steers active threads without re-tagging, and shares channel-level grants (narrowed by invoker `TeamRole` and session taint). |
| **2. Direct Messages (1:1)** *(Personal Seat Mode)* | Invoker's linked OpenAgents `Account` (`ownerScope: "account"`, `scope: "user"`), personal `ConnectorMount`s, `user` cross-repo memory, and optional paired `DesktopHost` | **Invoker's personal seat / USD balance** (optional time-boxed Team onboarding allowance for unlinked Slack members) | Private 1:1 conversations isolated from Team channel transcripts and Team `ActivityLog` message bodies. Team Owners can disable DMs workspace-wide or restrict invocation to verified org roles. |
| **3. Slack AI Assistant Panel** *(Split-View Context Sidecar)* | Invoker's personal OpenAgents `Account` + read-only Slack `assistant_thread_context_changed` pointer (`channel_id`, `thread_ts`) | **Invoker's personal seat / USD balance** | Opens from the Slack header icon alongside any channel. Supports private catch-ups (*"summarize `#inc-payments` since 09:00"*), private query drafting, and explicit 1-click **Promote to Channel** (never posts publicly without confirmation). |

### 2.2 Fit Across the OpenAgents Product Line

| Dimension | OpenAgents in Slack (`@OpenAgents`) | OpenAgents Web & Mobile (`Projects` & `Surfaces`) | OpenAgents Desktop (`Agent Q` & `CLI`) |
| :--- | :--- | :--- | :--- |
| **Where it runs** | Shared Slack channels, threads, DMs & Assistant split-view | Browser (`apps/web`), iOS (`apps/ios`), Android (`apps/android`) | Local workstation (`apps/desktop`), terminal (`openagents` / `oa-desktop`) |
| **Credential model** | Org/channel `Vault` service accounts + OpenAgents GitHub App (plus opt-in per-request personal connectors) | Personal + Project/Team `Vault`s & `ConnectorMount`s | Local filesystem, SSH/git, `LoopbackProviderProxy` (`oa_lbp_*`), `$0.00` local Psionic |
| **Visibility** | Multiplayer: everyone in the Slack channel | Personal or shared across Project/Team members | Single builder locally (consultable by teammates via read-only `@effect-acp` grants) |
| **Best for** | Shared team triage, bug-to-PR, incident response, data/ops requests, async sign-offs, scheduled digests | Cross-project attention inbox, interactive `MCP App` canvases, `workItems` capacity boards, mobile triage | Deep multi-file coding, local GPU/Metal/CUDA verification, `/tbench` & `/goal` runs |

**Rule of thumb:** Team-visible coordination, triage, data/ops execution, and async sign-offs belong in **OpenAgents in Slack**; visual program synthesis and mobile inbox triage belong in **OpenAgents Web & Mobile**; deep local checkout engineering belongs in **OpenAgents Desktop (`Agent Q`)**—and **Peer Agent Consultation (`@teammate`)** bridges Slack threads directly to a consenting colleague's Desktop or Cloud agent under `DisclosurePolicy` when local context is needed.

### 2.3 Multi-Chat Transport Seam (Slack Canonical Today -> Microsoft Teams & Discord Next)

Slack is the canonical first-class team chat integration. Because channel bindings, interactive cards (`InteractionExternalBinding`), and inbound webhook normalization sit behind an Effect v4 `ChatSurfaceAdapter` service (`packages/shared` + `apps/web/src/server/channels/`) rather than leaking Slack Block Kit JSON into `ManagedSession` or Confect tables:

- **Slack (`provider: "slack"`):** Full support for Events API (`app_mention`, `message.channels`, `message.groups`, `message.im`, `assistant_thread_*`, `member_joined_channel`), Block Kit interactive actions, Slack Connect governance, and `chat.update` streaming coalescing.
- **Microsoft Teams (`provider: "msteams"`, Phase S4+):** Maps Teams Team/Channel threads and Adaptive Cards onto the identical `Project` + `ManagedSession` + `Interaction` primitives (supplementing today's read/search Microsoft 365 `ConnectorMount`).
- **Discord & Matrix / Nostr NIP-29 (`provider: "discord" | "nostr_group"`):** Reuses the same adapter contract for open-source communities and sovereign engineering teams.

---

## 3. Unified Architecture & Zero-Silo Protocol Mapping

### 3.1 End-to-End System Diagram

```mermaid
flowchart TB
  subgraph Slack["Slack Workspace Surfaces"]
    Ch["Public & Private Channels (@OpenAgents + Ambient Watch)"]
    Th["Multiplayer Slack Threads (Zero-Mention Steer + Block Kit)"]
    DM["1:1 Direct Messages & Slack AI Assistant Panel"]
  end

  subgraph Edge["#authority Admission & Effect v4 Slack Adapter (apps/web/src/server/slack/)"]
    Hmac["#authority Slack v0 HMAC-SHA256 + 5m Replay & Delivery Dedupe (webhook-auth.coax)"]
    Router["SlackEventRouter + BlockKitStreamCoalescer (Effect Layer/Scope)"]
    Ambient["Ambient Channel Gate (Olmicro / System One DecisionFunction, $0.00)"]
  end

  subgraph Pro["OpenAgents Pro Primitives & /v1 Managed Agents (apps/web/confect/)"]
    Bind["Scope Inheritance (Team ws_ -> Workspace mount_ -> Channel Project prj_)"]
    Ag["Department Agents & Versions (agent_ — @OpenAgents, @Q-Eng, @Q-Sales)"]
    Ses["Managed Sessions, Threads & Symbolic Ledgers (sesn_ / sthr_ / sevt_)"]
    Ixn["Interactions & Cross-Surface Attention (ixn_ — Question | Approval | Signoff)"]
    Mem["Scoped Memory Stores & ACL-Before-Rank RAG (memstore_ + contextChunks)"]
    Art["Durable /v1/files + Revisioned MCP App Surfaces (workspaceFiles + artv_)"]
    Dep["Scheduled Routines & Event Subscriptions (depl_ / drun_ / whk_)"]
  end

  subgraph Exec["Execution Worlds & Zero-Secret Agent Proxy"]
    CloudEnv["Ephemeral Cloud Sandbox (envKind: cloud · world.cloud-boat · 0 Secrets)"]
    SelfEnv["Self-Hosted Enrolled Fleet (envKind: self_hosted · Agent Q + Psionic Qwen4 · $0.00)"]
    Proxy["#authority Agent Proxy & GitHub Repo Proxy (Vault vlt_ + Federated OIDC)"]
    Ext["GitHub, GitLab, Linear, Jira, Notion, Warehouses, Observability & Custom MCP"]
  end

  Slack <-->|"HTTPS Events, Interactivity & chat.update"| Hmac
  Hmac --> Router
  Router --> Ambient
  Ambient --> Bind
  Router <--> Pro
  Ses <--> CloudEnv
  Ses <--> SelfEnv
  CloudEnv -->|"oa_lbp_* Loopback / Egress Proxy"| Proxy
  SelfEnv -->|"oa_lbp_* Loopback / Egress Proxy"| Proxy
  Proxy -->|"Service Account / Short-Lived Token + Audit Backlink"| Ext
```

### 3.2 Capability-to-Primitive Composition Matrix

Following `docs/pro/README.md` (§1, *Compose Inside `Project` & `Scope`, Never Encode App Logic as Top-Level Silos*), every Slack Agent capability maps directly onto shipped OpenAgents Protocol (`v1`) and `/v1` Managed Agents Confect tables:

| Slack Agent Capability | Backing Primitives & Confect Tables | Composition Contract |
| :--- | :--- | :--- |
| **Multiplayer channel & thread sessions** | `managedSessions` (`sesn_`), `managedSessionThreads` (`sthr_`), `managedSessionEvents` (`sevt_`) | Top-level channel holds an ambient `sesn_` (`metadata.slack_surface = "channel"`); each substantive `@OpenAgents` task spawns or binds a dedicated thread `sesn_` keyed by `(teamId, slackTeamId, channelId, threadTs)` so any channel member's reply appends a `user` event or triggers `< 5 ms` mid-turn `steer`. |
| **Separate identities by team / function** | `agents` (`agent_`), `agentVersions`, `projects` (`prj_`), `vaults` (`vlt_`) | Admins create distinct Managed Agents (`@OpenAgents`, `@Q-Eng`, `@Q-Data`, `@Q-Sales`, `@Q-Ops`), each pinned to its own system prompt, `skills`, `vaultIds`, `memoryStoreIds`, `environmentId`, and `DisclosurePolicy`. |
| **Three-tier inherited access (`team -> workspace -> channel`)** | `connectorMounts` (`mount_`), `capabilities` (`cap_`), `capabilityGrants` (`grnt_`), `disclosurePolicies` (`dpol_`) | Permissions resolve deterministically down `scope: "team" -> slack_workspace -> "project"` (channel). A thread snapshots its `agentVersion`, `skills`, and instructions at `sesn_` start, while **re-evaluating `capabilityGrants`, `vaultCredentials`, and taint rules on every outbound call**. |
| **Persistent reviewable channel & workspace memory** | `memoryStores` (`memstore_`), `memoryStoreEntries` (`mem_`), `memoryStoreVersions` (`memver_`), `contextChunks` | Each channel mounts a channel `MemoryStore` (`scope: "project"`) plus optional read access to a workspace `MemoryStore` (`scope: "team"`). Channel members can inspect, correct, or redact memories in Slack (`/openagents memory`) or Web (`/v1/memory_stores/:id/redact`), backed by immutable `memoryStoreVersions`. |
| **Proactive routines, PR watches & incident monitors** | `deployments` (`depl_`), `deploymentRuns` (`drun_`), `webhookEndpoints` (`whk_`), `webhookDeliveries`, `scheduled.coax` | `@OpenAgents every weekday at 08:30 post checkout error anomalies here` or `@OpenAgents watch PR #482` creates a `Deployment` (`triggerKind: "schedule" \| "webhook"`) bound to the channel's `Project` and `Environment`, governed by `#authority` misfire/overlap/dedupe rules. |
| **Live checklists + notification-aware approvals** | `QSymbolicStateLedger.subgoals` + `interactions` (`ixn_`, `channel: "slack"`, `by_replyTokenDigest`) | In-progress step checklists update a single Slack status block via `BlockKitStreamCoalescer`; human questions, `conditional \| always` tool/DB write approvals, stalled-thread nudges, and cap-increase requests create `Interaction` rows posted as **new Slack replies** (triggering real notifications) mirrored to Web/Desktop/Mobile. |
| **Personal connectors & `@teammate` consults in channels** | `connectorMounts` (`targetScope: "account"`, `visibility: "private"`) + `@openagentsinc/effect-acp` (`consult_read`) + `interactions` (`disclosure_signoff`) | Invoker-authorized personal Calendar/Drive/CRM mounts or `@teammate` Desktop/Cloud consultations execute in an isolated child fiber scoped to `invokerAccountId`; only the approved synthesized answer enters the channel thread, never raw personal tokens or unapproved private files. |
| **Durable files, charts & living canvases** | `workspaceFiles` (`file_` / `genf_`), `projectLibraryItems`, `projectLibraryRevisions` (`artv_`), `workItems` (`work_`) | Sandbox `/mnt/session/outputs/*` files upload automatically to `/v1/files` and attach/link in Slack; `/surface` or complex synthesis tasks publish interactive `@effect/ui` `MCP Apps` (`text/html;profile=mcp-app`) to the Project Library with live collaborator voting and revision history. |
| **Consumption billing, spend caps & chargeback** | `creditLedger` (`costUsdMicros`), `accountBalances`, `projects` (`dailyBudgetUsd` / monthly caps), `teams` | Every cloud inference and sandbox turn debits exact `costUsdMicros` inside an ACID Confect transaction tagged with `(teamId, projectId, slackChannelId, agentId, invokerAccountId, workKind)`. Self-hosted Agent Q turns record token/duration telemetry at `$0.00`. |

### 3.3 Minimal Additive Confect Binding Schema (`slackChannelBindings`)

To support **pre-join channel configuration** (configuring public or private Slack channels *before* `@OpenAgents` joins them), deterministic thread-to-session lookup, and per-channel spend/ambient policies without polluting generic tables, `apps/web/confect/tables/` adds one thin, indexed projection table (`slackChannelBindings`) alongside `Schema.optional` Slack metadata on `managedSessions`:

```ts
// Additive Confect table sketch: apps/web/confect/tables/slackChannelBindings.ts
export default Table.make(() =>
  Schema.Struct({
    bindingId: Schema.String,                    // "slkb_<ulid>"
    teamId: Schema.String,                       // OpenAgents Team ("ws_...")
    workspaceMountId: Schema.String,             // Slack workspace ConnectorMount ("mount_...")
    slackTeamId: Schema.String,                  // Slack T-prefixed workspace/org ID
    slackChannelId: Schema.String,               // Slack C/G-prefixed channel ID
    slackChannelName: Schema.String,             // Cached human handle (e.g. "eng-incidents")
    channelVisibility: Schema.Literals([
      "public",
      "private",
      "slack_connect",
      "dm",
    ]),
    botJoined: Schema.Boolean,                   // false when pre-configured by Admin prior to /invite
    projectId: Schema.String,                    // Bound OpenAgents Project ("prj_...")
    agentId: Schema.String,                      // Default persona ("agent_...")
    environmentId: Schema.String,                // Cloud sandbox or Enrolled Self-Hosted Agent Q ("env_...")
    vaultIds: Schema.Array(Schema.String),       // Channel-scoped Vaults ("vlt_...")
    memoryStoreIds: Schema.Array(Schema.String), // Channel + inherited workspace MemoryStores
    ambientMode: Schema.Literals(["active", "mentions_only"]),
    ambientWindowMessages: Schema.Number,        // Default 100 top-level messages before sleep
    allowSlackConnectReplies: Schema.Boolean,    // Default false (explicit Owner opt-in)
    allowGuestInvocations: Schema.Boolean,       // Default false (explicit Owner opt-in)
    allowPersonalConnectors: Schema.Boolean,     // Default true for linked org members
    invocationPolicy: Schema.Literals([
      "workspace_members",
      "team_members_only",
      "rbac_capability_only",
    ]),
    monthlyBudgetUsdMicros: Schema.Number,       // Hard channel spend cap under Team cap
    spentMonthUsdMicros: Schema.Number,          // Rolling current-UTC-month spend counter
    alert75SentMonth: Schema.optional(Schema.String),
    alert95SentMonth: Schema.optional(Schema.String),
    revision: Schema.Number,
    updatedByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_bindingId", ["bindingId"])
  .index("by_slack_channel", ["slackTeamId", "slackChannelId"])
  .index("by_team_updated", ["teamId", "updatedMs"])
  .index("by_project", ["projectId", "updatedMs"]);
```

### 3.4 Effect v4 vs. `#authority` Coax Ownership Boundary

Applying Agent Q's **Five-Question Placement Rule** (`docs/agent-q/MASTER_SPEC.md` §5.2):

| Subsystem | Canonical Path | Owner | Responsibility & Verification Guarantee |
| :--- | :--- | :---: | :--- |
| **Slack `v0` HMAC-SHA256 & Replay Gate** | `runtime/cloud/slack-webhook-policy.coax` *(extends `webhook-auth.coax`)* | **`#authority` Coax** | Constant-time `v0=<hex>` verification over `v0:{timestamp}:{raw_body}`, strict `\|now - ts\| <= 300s` clock-skew refusal, and `(slackTeamId, eventId)` replay rejection (`0` surviving mutants). |
| **Channel Confinement, Taint & Spend Gate** | `runtime/cloud/slack-channel-policy.coax` | **`#authority` Coax** | Asymmetric cross-channel read/post law (`private -> external` hard-denied), Slack Connect & guest `clean -> tainted` transition, `deny > ask > allow` invoker role check, and monthly USD-micro cap conservation (`0` surviving mutants). |
| **Agent Proxy Host / Path / Method Matcher** | `runtime/cloud/agent-proxy-policy.coax` | **`#authority` Coax** | Connect-time IPv4/IPv6 SSRF refusal, exact host/wildcard + path-prefix + HTTP-method allowlist evaluation before credential injection (`0` surviving mutants). |
| **Slack Adapter, Streaming Coalescer & OAuth** | `apps/web/src/server/slack/`, `packages/shared/src/slack/` | **Effect v4 TS** | Typed `Effect.Schema` Slack Events/Interactivity/Assistant handlers, rate-limit-safe `BlockKitStreamCoalescer`, Confect transactions, and `MCP App` canvas links. |
| **Turn Loop, Step-0 Probes & Symbolic Ledger** | `packages/agent/src/q/` + `vendor/psionic/` | **Effect v4 TS + Coax** | `OpenAgentsEngine` (`q-cloud-slack` / `q-selfhosted-slack` profiles), `< 250 ms` `q.probe.step-zero`, `QSymbolicStateLedger`, Class-E `<exec_call>`, and `< 5 ms` mid-turn `steer`. |
| **Admin Settings, Activity Log & Canvas UI** | `packages/ui/`, `apps/web/src/client/` | **Effect v4 TS (`@effect/ui`)** | Pre-join channel configurator, `Vault` / bundle picker, USD spend-cap gauges, skill-run frequency table, and real-time proxy Activity Log. |

---

## 4. Operational Lifecycle: Setup, Triggering, Steering & Ambient Triage

### 4.1 Four-Step Owner Onboarding & Delegated Administration

Only a **Team Primary Owner / Owner** can initially pair a Slack workspace and set the organization-wide monthly USD spend ceiling; Owners can delegate day-to-day channel, bundle, and connector management by granting the **`slack_admin`** capability (`GrantPrincipalKind = "team_role"`) without exposing root billing or org deletion.

The launch checklist mirrors a four-step zero-friction rollout:

1. **Pair Slack Workspace:** Complete Slack OAuth v2 from **OpenAgents Web -> Team Settings -> Slack**, minting an encrypted `Vault` (`vlt_`) holding the bot token and signing secret and registering the workspace `ConnectorMount`.
2. **Attach Tools, Repos & Access Bundles:** Connect the **OpenAgents GitHub App** (scoped per repo) and reusable **Access Bundles** (collections of `Capability` + `Vault` + `ConnectorMount` + `DisclosurePolicy`). Built-in connection guides ship for **GitHub, GitLab, Linear, Jira, Confluence, Asana, Notion, Google Workspace, Salesforce, HubSpot, Gong, BigQuery, Snowflake, Datadog, Sentry, PagerDuty, Stripe, Vercel, and Amplitude**, plus arbitrary **Custom MCP Servers** (`mcp_oauth` / federated OIDC / static write-only headers).
3. **Set Monthly USD Spend Limits:** Configure the hard **Team Monthly Cap** (for example `$2,500.00`) and the **Default Channel Monthly Cap** (for example `$250.00`) inherited by newly bound channels—or select an enrolled **Self-Hosted Agent Q Environment** (`$0.00` compute).
4. **Pilot Privately, Pre-Configure Public Channels & Invite:** Test `@OpenAgents` in a private pilot channel, optionally pre-configure public channel bindings (`botJoined: false`) in the Web console before joining, and run `/invite @OpenAgents` in working channels. Channel members require **zero individual setup** to begin tagging `@OpenAgents`.

### 4.2 Triggering, Multiplayer Steering & Session Controls

- **Top-Level `@OpenAgents` Mentions:**
  - Tag `@OpenAgents <request>` in a single message.
  - Fast factual lookups or status checks answer concisely in a reply routed through the channel's ambient `ManagedSession`.
  - Substantive engineering, data, operational, or multi-step tasks automatically spawn an isolated **Thread `ManagedSession` (`sesn_`)** anchored to that Slack `thread_ts`.
- **Zero-Mention Multiplayer Steering (`< 5 ms` Preemption):**
  - Inside any thread where `@OpenAgents` is active, **any permitted channel member** can reply without typing `@OpenAgents` to steer direction, supply missing context, or take over from a colleague who stepped into a meeting.
  - If a turn is currently streaming, the Slack adapter dispatches `AgentQControlCoordinator.steer` (`POST /v1/sessions/:id/events`), aborting obsolete decode tokens in `< 5 ms`, recording the interrupted partial turn cleanly as an `assistant/attempt` (never incrementing tool-failure counters, `#14373`), and continuing immediately with the teammate's new guidance.
- **Interactive Thread Controls:**
  - **Stop Button (`interrupt`):** Rendered on active streaming cards; halts tool/model execution immediately while keeping the full `QSymbolicStateLedger`, pushed git commits, and thread history intact so anyone can resume later.
  - **`!restart` (or Reset Button):** Archives the current thread `sesn_` and starts a clean session in the same Slack thread while retaining channel-level `MemoryStore` notes—recovering cleanly if a thread pivots topics.
  - **Model & Mode Overrides:** Channels carry a default model/harness (`agent-q/agent-q` on self-hosted fleet, `hydrogen`, or frontier cloud), while any message can request `--fast` (low thinking cap / fast model), `--model <id>`, or `--verify` (clean-room verification subagent).
  - **Live Checklists + Real Notification Milestones:** Long-running tasks maintain an in-place Block Kit checklist driven by `QSymbolicStateLedger.subgoals` (`[x] Reproduce failing test`, `[>] Patch checkout handler`, `[ ] Open draft PR`), coalesced at `<= 1 edit / 1.5 s` to respect Slack Tier-3 rate limits. Because Slack suppresses notifications on `chat.update` edits, **every human question, write-approval gate, stalled-thread nudge, and final task completion posts a fresh thread reply** (`Interaction` `ixn_` or completion summary), guaranteeing channel participants actually receive Slack and mobile notifications.

### 4.3 Calibrated Ambient ("Unmentioned") Channel Participation

A team agent that replies uninvited to casual banter destroys channel signal; an agent that stays completely deaf unless `@`-tagged misses obvious opportunities to link an existing incident thread, answer a repeated runbook question, or flag a broken deploy.

OpenAgents in Slack governs ambient participation through Agent Q's **Four-Kind Step Algebra** (`docs/agent-q/symbolic-reasoning-lessons.md` §3 Contract 2):

1. **Bounded Ambient Read Window:** When `ambientMode === "active"`, the channel session observes top-level channel messages without a mention up to `ambientWindowMessages` (default **`100` messages** since the last `@OpenAgents` interaction or explicit thread steer), after which passive reading pauses automatically until someone tags `@OpenAgents` again. Admins or channel leads can toggle `ambientMode = "mentions_only"` at any time.
2. **`$0.00` `Judgment` Gate Before Any Unprompted Token:** Top-level unmentioned messages are *never* fed blindly into a frontier coding loop. First, a lightweight **`Judgment` step** (`Olmicro-450M` on self-hosted hardware at `$0.00` in `< 50 ms`, or `System One` / `gemini-decision-1` in cloud) evaluates the channel window and `context.select` hits, returning a typed enum + calibrated probability:
   - `SILENT` *(default when confidence `< 0.92` or humans are actively conversing)*
   - `REACT_ACK` *(lightweight emoji reaction when a watched deploy/PR event lands)*
   - `LINK_EXISTING_CONTEXT` *(1–2 sentence thread reply citing an authoritative runbook, recent duplicate incident thread, or open `work_` item)*
   - `PROPOSE_TASK` *(compact thread prompt with a `[Run Fix]` / `[Dismiss]` `Interaction` button—never starting heavy autonomous mutations unprompted)*

### 4.4 Personal Connectors & `@teammate` Consultation Inside Shared Channels

Sometimes a user in `#sales-enterprise` or `#eng-release` says: *"@OpenAgents pull my 2pm customer call notes from my Google Drive and draft the follow-up ticket here"* or *"@OpenAgents ask @alice's agent how she configured the staging webhook yesterday."*

- **Scoped Personal Connectors (`allowPersonalConnectors: true`):** When a Slack user has linked their OpenAgents account, they can explicitly invoke their own `visibility: "private"` `ConnectorMount`s (Google Calendar, Drive, personal CRM/Linear views) inside a channel turn. The connector runs inside an ephemeral sub-scope bound strictly to `invokerAccountId`:
  - Only the requester can trigger their own personal connector; another channel member replying *"now show the rest of that folder"* cannot piggyback on the requester's personal OAuth grant.
  - Raw personal connector payloads are marked `ephemeral_personal` so they are **never auto-committed into shared channel/workspace `MemoryStore`s** or `contextChunks`.
- **Peer Agent Consultation (`@teammate` via `@openagentsinc/effect-acp`):** Mentioning a teammate's agent dispatches a read-only ACP consultation (`DesktopHost` `consult_read` right + `DisclosurePolicy` from `docs/pro/README.md` §3). Allowed scopes return cited facts immediately; `requireSignoff` scopes send a 5-second mobile/Slack `Interaction` (`kind: "disclosure_signoff"`) to the teammate before posting the answer back into the channel thread.

---

## 5. Agent Q Co-Design Inside Slack: Execution Worlds, Symbolic Ledger & Exact Verification

### 5.1 Dual Execution Worlds (`world.cloud-boat` vs. Enrolled Self-Hosted `Agent Q`)

Every Slack thread `ManagedSession` binds to an `Environment` (`env_`, `packages/agent/src/q/seams.ts` `QExecutionWorld`) without changing a single tool schema (`read`, `edit`, `write`, `glob`, `grep`, `shell`, `git`, `mcp`):

1. **Ephemeral Cloud Sandboxes (`envKind: "cloud"`, `world.cloud-boat`):**
   - Each Slack thread boots a fresh, isolated Linux Micro-VM sandbox on demand.
   - A few minutes after a turn settles (`idleTtlMs`, default `600_000 ms`), compute hibernates/releases so idle Slack threads cost `$0.00`.
   - On the next thread reply—minutes or weeks later—the runtime provisions a fresh sandbox, re-clones granted repositories at the thread's tracked branch, restores `/mnt/session/outputs/` from `workspaceFiles` (`file_`), and hydrates the exact **`QSymbolicStateLedger`** + message history.
2. **Self-Hosted Enrolled Agent Q Fleet (`envKind: "self_hosted"`, `desktopHosts` / `openagents-host`):**
   - Engineering orgs enroll Mac Studio (`Apple M5 Max`, `world.macos-microvm` via `Virtualization.framework` + `VirtioFS`) or Linux GPU servers (`NVIDIA RTX 4080 / 5090 / Blackwell`, `world.linux-seccomp` / rootless container) into their Team workspace.
   - Slack threads execute locally on **`psionic-qwen4-serve` (`Qwen4-35B-A3B`)** with `< 120 ms` `Snapshot A` boot prewarm, `< 25 ms` `Snapshot B` intra-epoch tool turns, `SlotBook` KV/GDN prefix sharing across parallel `explore` / `verify` subagents, and **`$0.00` per-token inference cost**.
   - **Two-Gate Sovereign Escalation (`q_authority.coax`):** Teams can configure self-hosted Agent Q to take the `$0.00` first swing on every channel bug/PR task and escalate to a frontier cloud model *only* when `#authority` detects an objective progress stall and `session.taint === "clean"`.

### 5.2 Eliminating Multi-Day Thread Drift & Sandbox File Loss

- **Step-Zero Deterministic Probe Battery (`q.probe.step-zero`):** When tagged on a bug report, stack trace, or alert in Slack, Agent Q executes parallel read-only repo/symbol/git-log probes in `< 250 ms` + `Olmicro` chunk curation *before* Token 1 (`-61%` compute cost, `-37%` wall time per `symbolic-reasoning-lessons.md` §1.3).
- **In-Stream Class-E Exact Cores (`exec-vm-v1`):** Patch hunks (`oa-exec-edit-anchor`, `oa-exec-diff-verify`), Nginx/YAML/JSON config edits (`oa-exec-conf-lint`), log regexes (`oa-exec-regex-nfa`), and spend/row arithmetic (`oa-exec-arith-budget`) verify inside `binary64` compiled weights with Ch 234 SHA-256 receipts (`0` silent hallucinations).
- **Epoch-Compiled `QSymbolicStateLedger`:** Across multi-day threads with 5+ teammates chiming in, prose compaction loses subtle constraints. Agent Q compacts thread history into `QSymbolicStateLedger`, keeping channel `INVARIANTS.md` rules, confirmed root-cause witnesses, and falsified dead ends compaction-immune.
- **Short Sequential Model Handles (`#14375`) & Stream Recovery (`#14374`):** Slack timestamps (`1796574012.384910`), file IDs (`F08XYZ12345`), and channel IDs (`C07ABC98765`) are mapped at the adapter boundary to low-token sequential aliases (`msg-01`, `file-01`, `ch-eng-inc`) and translated back deterministically on outbound API calls—eliminating BPE digit-transposition bugs.
- **Automatic Artifact Durability:** Every file written to `/mnt/session/outputs/` (charts, CSVs, PDFs, patches) is automatically persisted to `workspaceFiles` (`/v1/files`) and uploaded or linked in the Slack thread before sandbox release; rich interactive dashboards publish as revisioned `projectLibraryItems` (`MCP Apps`) viewable by the whole channel in 1 click.

---

## 6. Zero-Secret Security Architecture, Agent Proxy & Enterprise Controls

### 6.1 Three-Step Request Isolation (`0` Secrets in the Sandbox)

Every channel turn enforces strict physical separation between **untrusted model/sandbox execution** and **credential custody**:

```mermaid
sequenceDiagram
  participant S as Thread Sandbox (world.cloud-boat / Micro-VM)
  participant P as #authority Agent Proxy & GitHub Proxy
  participant V as Encrypted Confect Vault (vlt_ / vcrd_)
  participant T as Target System (GitHub, Warehouse, CRM, MCP)

  Note over S: Holds ZERO secrets in disk or env;<br/>default-deny egress; oa_lbp_* token only
  S->>P: Outbound HTTP / MCP / Git call + oa_lbp_<ephemeral>
  P->>P: #authority check: CapabilityGrant (team -> workspace -> channel),<br/>host + path prefix + method, SSRF/DNS-rebind, session taint
  alt Denied or Tainted Write Gate
    P-->>S: Refusal (or emits Slack Interaction ixn_ for human approval)
  else Admitted
    P->>V: Internal decrypt (AES-256-GCM + AAD) or mint short-lived OIDC token
    V-->>P: Ephemeral credential / federated bearer token
    P->>T: Execute call under Org Service Account + Audit Backlink Header
    T-->>P: Response payload
    P->>P: DisclosurePolicy PII/column redaction + secret scan
    P-->>S: Sanitized response
  end
```

1. **Step 1 — Credential-Free Thread Sandbox:** One ephemeral sandbox per Slack thread (`world.cloud-boat`, `world.macos-microvm`, or `world.linux-seccomp`). Holds none of the organization's raw secrets (`vaultCredentials.secretEnc` never enters `process.env`, `/proc`, or mounted filesystems), blocks raw egress (`networkingType: "limited"`), and enforces IPv4/IPv6 + connect-time DNS-rebinding SSRF protection.
2. **Step 2 — `#authority` Agent Proxy & GitHub Repo Proxy:**
   - Evaluates every outbound request against the channel's active `CapabilityGrant` (`allowedHosts`, path prefixes, read-only vs. mutating HTTP/MCP methods, `maxCallsPerRun`, `maxRows`) and current session taint state (`clean` vs. `tainted`).
   - Injects credentials from `vaultCredentials` *in transit* only for matching allowlisted hosts, passes explicitly allowlisted public calls without credentials, and blocks everything else.
   - **GitHub Repo Proxy:** Git clone, fetch, push, and PR calls traverse a dedicated GitHub proxy backed by short-lived **OpenAgents GitHub App** installation tokens narrowed strictly to the exact repository list and branch prefixes granted to that channel (`refs/heads/openagents/*` — direct pushes to `main`/`production` refused unless explicitly granted), stamping every commit and PR description with an immutable link back to the originating Slack thread and `ManagedSession` (`sesn_`).
3. **Step 3 — Attributable Downstream Service Identities:** Downstream audit logs in GitHub, Linear, Snowflake, Datadog, Salesforce, and internal MCP gateways record actions under dedicated **organization-owned service accounts** (scoped per department `Agent`, e.g. `openagents-eng-bot` vs. `openagents-revops-bot`), never masquerading as an individual employee.

### 6.2 Credential Custody, Federated Access & RBAC Controls

- **Write-Only Encrypted Secrets:** Saved `vaultCredentials` (`secretEnc`) are encrypted server-side with AES-256-GCM + AAD (`keyVersion` rotation), never returned in any public query or admin UI after creation (`capabilitiesAndVaults.impl.ts`), and narrowable to exact hostnames, URL path prefixes, and read-only HTTP/RPC methods.
- **Federated Short-Lived Identity (Zero Static Keys):** Instead of storing long-lived API keys, channels can authenticate via short-lived workload identity tokens (`<= 15m` TTL) minted by the Agent Proxy for **AWS IAM (`AssumeRoleWithWebIdentity`)**, **GCP Workload Identity Federation**, **OAuth 2.1 / `mcp_oauth` servers**, or a customer-operated **Self-Hosted MCP Gateway**.
- **Granular Invocation & Role Gating:**
  - Team Owners control **who can invoke** `@OpenAgents`: `workspace_members` (default for internal workspaces), `team_members_only` (linked OpenAgents Pro seats only), or `rbac_capability_only` (Enterprise WorkOS SSO groups / roles explicitly granted the `slack_invoke` capability).
  - **Invoker-Aware Write Narrowing:** Even when a channel mounts a shared service-account connector, `#authority` `slack-channel-policy.coax` intersects the channel's `CapabilityGrant` with the Slack invoker's `TeamRole` (`viewer` roles can execute read queries in `#data-metrics`, while mutating `writes` require `member`/`admin` or trigger an `Interaction` approval card).

### 6.3 Cross-Channel Confinement, Memory ACLs, Guests & Slack Connect

- **Asymmetric Cross-Channel Confinement:**
  - From a **public** Slack channel, `@OpenAgents` may read other joined public channels (if granted) and post to explicitly allowlisted public channels.
  - From a **private** Slack channel, `@OpenAgents` may read authorized public reference channels, **but cross-channel posting and public-memory writes are unconditionally refused (`#authority` `DENY_PRIVATE_EGRESS`)**.
- **Closing the Public/Private Knowledge-Bleed Gap (`ACL-Before-Rank`):**
  - Unlike shared-credential bots where workspace notes can inadvertently expose channel context, every `memoryStoreEntries` and `contextChunks` query filters by `(scope, ownerId, visibility)` *before* BM25 or vector ranking (`docs/pro/README.md` §7.2). Notes saved in a private channel remain strictly confined to that channel's `Project` (`visibility: "private"`), and shared `team` memories require explicit promotion or originate only from designated public channels with deterministic secret/PII scanning.
- **Dynamic Taint Narrowing for Guests & Slack Connect:**
  - Channels containing **Slack Single/Multi-Channel Guests** are **blocked by default** (`allowGuestInvocations: false`).
  - **Slack Connect** channels shared with external organizations are **silent by default** (`allowSlackConnectReplies: false`). When a Team Owner explicitly opts a Slack Connect channel in, every session in that channel boots in **`tainted` state** (`q_authority.coax`), restricting `@OpenAgents` exclusively to capabilities explicitly attached to that channel's external-safe bundle, enforcing `DisclosurePolicy` field redaction, and requiring explicit internal human `Interaction` approval (`ask`) before any state-changing action or outbound egress.
- **Deterministic Self-Inspection (`/openagents access`):**
  - Anyone in a channel can run `/openagents access` or ask `@OpenAgents what can you access from this channel?`. This executes a deterministic `Operation` (zero LLM paraphrase risk) printing the channel's bound `Project`, `Agent` persona + version, `Environment` (`cloud` vs. `self_hosted`), attached `Vault` credential names, allowed hosts/repos, cross-channel read/post rules, memory scopes, Slack Connect taint status, and remaining monthly USD budget.

### 6.4 Activity Log, Enterprise Settings API, Compliance Export & Sovereignty Posture

- **Real-Time Activity Log & Skill Telemetry:** Team Owners and `slack_admin`s inspect a unified Activity Log recording every one-off thread turn, scheduled `DeploymentRun`, `MCP` tool invocation, outbound Agent Proxy network request (host, method, status, latency, policy verdict), **Skill execution frequency (`Skills View`)**, and linked GitHub commits/PRs.
- **Enterprise Configuration & Compliance APIs:**
  - `GET/PUT /v1/workspaces/:ws/slack/channels{/:channelId}` — Programmatically pre-configure public/private channel bindings, spend caps, ambient modes, and access bundles before inviting `@OpenAgents`.
  - `GET /v1/workspaces/:ws/compliance/sessions` & `GET .../sessions/:id/export` — Export complete `ManagedSession` transcripts (`managedSessionEvents`, `ATIF-v1.8` traces, tool/proxy calls, and **individual message-level JSONL records**—closing the single-message export gap) for eDiscovery and SIEM ingestion.
- **Data Retention & ZDR / CMEK / HIPAA Deployment Modes:**
  - **OpenAgents Cloud (Default):** Slack channel transcripts are strictly segregated from personal web/desktop chat histories; Owners can view, edit, or redact channel memories at any time; disconnecting the Slack integration purges stored Slack transcripts within 30 days.
  - **Sovereign / Regulated Mode (`Self-Hosted Environment` + `sealed-file.v2`):** Because team channels retain working memory and transcripts, multi-tenant cloud SaaS bots typically exclude ZDR, CMEK, and HIPAA/PHI customers. OpenAgents Pro supports regulated teams by routing channel `ManagedSession`s to **customer-hosted Enrolled Environments (`envKind: "self_hosted"`)** running local `psionic-qwen4-serve` + customer-controlled `sealed-file.v2` (`hybrid-x25519-mlkem768-xchacha20poly1305`) encrypted storage—so zero PHI, source code, or model prompts leave customer-managed infrastructure.

---

## 7. Plans, Transparent USD-Credits Billing & Spend Caps

OpenAgents in Slack is available on **OpenAgents Pro** (`plan: "pro"`) and **Enterprise** (`plan: "enterprise"`). In accordance with OpenAgents' cross-cutting product invariant (`docs/INVARIANTS-CROSS-CUTTING.md`), all user-facing budgets, alerts, receipts, and analytics use **USD credits only (`$`, backed by integer `costUsdMicros` in `creditLedger`)**.

| Billing Dimension | Policy & Mechanism |
| :--- | :--- |
| **Pricing Model** | **Transparent consumption (`costUsdMicros`) — zero per-Slack-user headcount tax.** Published model token + cloud sandbox active-second rates appear on every turn receipt. Channels bound to **Self-Hosted Enrolled Agent Q (`envKind: "self_hosted"`)** incur **`$0.00` compute charges**. |
| **Channel & Routine Usage** | Billed to the **Team's shared USD credit balance**, recording `(teamId, projectId, slackChannelId, agentId, invokerAccountId, workKind)` on every `creditLedger` debit row. |
| **1:1 DM & Assistant Panel Usage** | Billed to the **invoker's personal OpenAgents seat / USD allowance** (with an optional Owner-configurable time-boxed Team onboarding allowance so newly invited Slack teammates can try DMs before linking their seat). |
| **Team Spend Cap** | Hard monthly ceiling (`teamMonthlyBudgetUsdMicros`) across all Slack channels and scheduled `Deployment`s, configurable only by a Team Owner. |
| **Per-Channel Spend Caps** | Sit beneath the Team cap (`slackChannelBindings.monthlyBudgetUsdMicros`); newly bound channels automatically inherit the workspace's default channel cap. |
| **Proactive Threshold Alerts** | Automated Slack & Web notifications dispatched to channel leads and Team Owners at **75%** and **95%** of any channel or Team monthly cap. |
| **Graceful Over-Limit Behavior** | **Never severs an in-flight turn.** Active turns finish cleanly, push their git branch, and persist `/mnt/session/outputs/`; *subsequent* new requests are politely declined with a 1-click **`[Request Cap Increase]` `Interaction` button** in Slack that lets an Owner approve a top-up in seconds. |
| **Chargeback & ROI Reporting** | Real-time breakdown in **OpenAgents Web -> Team Billing** by Slack channel, department `Agent` persona, `workKind` (`coding`, `incident`, `analytics`, `ops`, `ambient`, `scheduled`), cloud vs. `$0.00` local Agent Q split, and per-user attribution. |

---

## 8. Canonical Team Workflows & Phased Implementation Roadmap (`S0 -> S4`)

### 8.1 High-Leverage Team Workflows

1. **Engineering (`#eng-bugs`, `#incidents`, `#releases`):** Turn bug reports and stack traces directly into verified draft PRs via the OpenAgents GitHub App; subscribe channels to CI/CD failures, Sentry/Datadog alerts, and PR review queues; run multiplayer incident rooms where `@Q-Eng` correlates recent commits, telemetry, and runbooks in one shared thread.
2. **Data & Analytics (`#data-ask`, `#exec-metrics`):** Execute governed, PII-redacted read queries against BigQuery, Snowflake, or internal Postgres replicas via `Vault`-backed MCP views; render charts and CSV exports to `/v1/files`; schedule recurring morning KPI anomaly digests via `Deployment` (`depl_`).
3. **Operations & Support (`#ops-requests`, `#deal-desk`, `#support-escalations`):** Triage incoming internal requests, route structured `Interaction` (`ixn_`) approval cards with `[Approve]` / `[Reject]` Slack buttons to busy stakeholders, nudge stalled sign-offs before `deadlineMs`, and graduate customer support workflows cleanly along `human -> draft -> autonomous` (`docs/pro/README.md` §3).
4. **Knowledge & Onboarding (`#ask-platform`, `#product`):** Answer repeat architectural and policy questions with exact citations across repos, specs, and mounted cloud folders (`context.select` hybrid BM25 + vector RAG); summarize 200-message threads in the private Slack Assistant side-panel.
5. **Sales, GTM & Marketing (`#sales-enterprise`, `#launch-gtm`):** Assemble pre-call customer briefs combining CRM state, product usage, and open engineering `workItems`; retain approved brand voice and messaging pillars in channel `MemoryStore`s.
6. **Living Decision Surfaces & Launch Capacity (`#launch-war-room`):** Turn a complex Slack debate into a shared interactive **`MCP App` Decision Surface** (`/surface`) backed by `projectLibraryRevisions` (`artv_`) and the `workItems` capacity dial—letting teammates vote on scope dispositions (`keep_full | keep_reduced | defer | cut`) in the browser and auto-posting the locked decision back into the Slack thread.
7. **Personal Single-Player Command Channel (`#priv-yourname-q`):** A 1-person private Slack channel where an individual runs parallel background threads against cloud sandboxes or their own paired Desktop `Agent Q` from mobile or desktop Slack.

### 8.2 Baseline Delivery Status (`S0–S1` Shipped) & Next-Wave Overview

Phases **S0–S1** shipped in `2223647657` (`runtime/cloud/slack-agent-policy.coax` at `0` surviving mutants, Confect `slackWorkspaces` / `slackChannelBindings` / `slackThreadSessions` / `slackActivityLogs`, outbound Socket Mode + `v0` HMAC-SHA256 HTTPS webhooks + OAuth v2, zero-mention multiplayer thread steering, Stop/Reset, `[Request Cap Increase]` `Interaction` flow, `/openagents` commands, compliance JSONL export, `Teams -> Slack Agent` `@effect/ui` console, and `oa:slack` CLI). Sections **§10–§18** specify the complete next-wave architecture and verification gates (`Phases S2 -> S8`).

---

## 9. Quickstart: Testing `@OpenAgents` in Your Slack Workspace Today

OpenAgents in Slack ships with **both** zero-tunnel **Socket Mode** (works immediately from localhost or OpenAgents Desktop behind NAT) and signed **HTTPS Webhooks + OAuth v2** (for `openagents.com` or self-hosted servers).

### Option A — Web / Desktop UI Setup (`Teams -> Slack Agent`, ~60 seconds)

1. Start OpenAgents Web (`pnpm --dir apps/web dev`) or open **OpenAgents Desktop** (`OpenAgents.app`, which automatically exposes your local `$0.00` Agent Q sidecar at `~/.openagents/desktop-control.json`), then navigate to **Teams -> Slack Agent** (`/teams?tab=slack`).
2. Click **1. Open Slack App Builder (From Manifest)** and **2. View & Copy Manifest YAML** (`Socket Mode (Instant)` tab), paste the YAML into Slack's *Create an app -> From a manifest* modal for your workspace, and click **Install to Workspace**.
3. In Slack's app settings:
   - Under **Basic Information -> App-Level Tokens**, generate a token with `connections:write` (`xapp-1-...`).
   - Under **OAuth & Permissions**, copy the **Bot User OAuth Token** (`xoxb-...`).
4. Paste `xoxb-...` and `xapp-...` into **Step 2** on **Teams -> Slack Agent** and click **Connect & Start Live Agent**.
5. In Slack, invite the bot to a channel (`/invite @OpenAgents`), click **Send Test Ping** in Step 3 (or run `/openagents status` / `/openagents access`), and tag `@OpenAgents <task>`—then reply in the thread *without* re-tagging `@OpenAgents` to test multiplayer steering.

### Option B — One-Command Terminal Runner (`oa:slack`)

```sh
# 1. Print the ready-to-import Slack App Manifest YAML
pnpm --dir apps/web oa:slack manifest

# 2. Connect live via outbound Socket Mode (auto-routes to local $0.00 Agent Q if Desktop is running)
SLACK_BOT_TOKEN=xoxb-... SLACK_APP_TOKEN=xapp-... pnpm --dir apps/web oa:slack listen
```

---

## 10. Autonomous Code-Change Lifecycle: `Inference Only When Needed`, `Quiet by Default` (`noReply`), & Stack-Aware PR Upkeep

Every repository change initiated from Slack or an Automation follows strict human-review invariants while eliminating redundant LLM turns and channel spam.

### 10.1 Non-Negotiable Code-Change Laws

1. **Draft Pull Request Only:** Every code change pushes to a scoped branch (`openagents/*`) and opens a **Draft Pull Request** via the **OpenAgents GitHub App** (`<bot-id>+<app-slug>[bot]@users.noreply.github.com` + `via @requester` attribution footer). `@OpenAgents` **never pushes directly to the default branch** (`#authority` git/proxy refusal).
2. **Humans Always Merge:** Merge endpoints remain permanently outside `@OpenAgents`'s write allowlist.
3. **Requester Reviews First:** `@OpenAgents` fixes failing checks, merge conflicts, and review comments while the PR is in draft, then promotes the PR to ready and routes the review `Interaction` to **the original requester first** (before broader `CODEOWNERS` or teammates).
4. **Post-Issue Implementation Handoff:** When `@OpenAgents` files a GitHub or Linear issue on behalf of a human requester, it drops a 1-click Attention Inbox `Interaction` asking *"Start a thread to implement this?"* (skipped automatically when the requester already asked for the code fix, or inside automated/child runs).

### 10.2 `Inference Only When Needed` & `Quiet by Default` (`noReply`)

Model turns cost latency and compute; deterministic code handles every PR lifecycle transition that does not require reasoning:

```mermaid
flowchart TB
  Req["Slack Request or Automation"] --> Draft["Sandbox Edit + Checks -> Open Draft PR + Auto-Watch"]
  Draft --> Hook["Signed GitHub Webhook / 2m Conflict Heartbeat"]
  Hook --> Filter{"Pre-Wake Filter & Event Class"}
  Filter -->|"Unmatched filter or Ready-PR passing check"| Drop["Drop in Code (0 Tokens)"]
  Filter -->|"Quiet Event (approved, closed_unmerged, ready_for_review)"| Note["Append Deterministic Conversation Note + Update Inbox Ask (0 Tokens)"]
  Filter -->|"Actionable Event (checks.failed, changes_requested, merge_conflict, merged)"| Coalesce["30s Event Coalescer (eventWaitMs = 30000)"]
  Coalesce --> Turn["Single Resumed Turn in Originating Conversation"]
  Turn -->|"Routine CI/review fix succeeded"| NoReply["noReply(note): 0 Slack Messages · Collapsible Web/Desktop Row"]
  Turn -->|"Human decision required or Draft checks all green"| Notify["Post Slack Thread Reply + Open/Update Requester Inbox Interaction"]
```

- **Zero-Token Deterministic Transitions:**
  - **Pre-Wake Filtering:** Non-matching resource watches drop events in code before waking any worker or model.
  - **Quiet Events (`0` Model Turns):** `pull_request.review.approved`, `pull_request.closed_unmerged`, and `pull_request.ready_for_review` never start an LLM turn. They append a typed quiet note to `managedSessionEvents` (so subsequent turns never misreport an approved PR as unreviewed or a closed PR as open) and deterministically update/close Attention Inbox `Interaction` items (`"Review"`, `"Ready to merge"`) via atomic batch writes (`<= 100` items; all-or-nothing).
  - **`pull_request.checks.passed` All-Suites Aggregator:** Emits once per `head_sha` only when *every* active check suite completes with `success | neutral | skipped`, ignoring empty `queued` check suites GitHub creates for installed Apps that emit zero check runs. Passing checks wake **only Draft PRs** (so `@OpenAgents` can mark the draft ready for review); already-ready PRs stay asleep on green checks.
  - **30-Second Event Coalescing (`eventWaitMs = 30_000`):** Bursting webhooks (for example 4 failing check suites + 3 inline review comments) wait `30s` and merge into **one** agent turn. Direct human Slack messages bypass the wait and steer immediately.
  - **Merge Continuation:** `pull_request.merged` wakes the conversation once: if the PR was step 1 of a multi-step request, `@OpenAgents` continues step 2; otherwise it terminates via `noReply`. Missed `merged` / `closed` webhooks on agent-authored PRs are reconciled automatically within 48h.
- **`noReply({ note })` (`Quiet by Default`):**
  - When a watch-triggered turn fixes a broken check or answers an inline review comment on GitHub without needing human input from Slack, the agent calls `noReply({ note })`.
  - Nothing is posted to Slack; Web and Desktop render the event, tool calls, and `note` inside a single collapsed audit row. Slack is interrupted **only** when a human must decide or review.

### 10.3 Synthetic Merge-Conflict Detection, Stack-Aware Restacking & Anti-Churn Breaker

GitHub emits no webhook when a push to `main` introduces merge conflicts on open pull requests. OpenAgents synthesizes `pull_request.merge_conflict` and `pull_request.merge_conflict.resolved` deterministically:

1. **Debounced Default-Branch GraphQL Scan:** A `push` webhook on a repository's default branch schedules a single `2`-minute debounced heartbeat check (coalescing rapid pushes into **one** GraphQL query reading `mergeable` state across all open `@OpenAgents` PRs in that repo; `UNKNOWN` states retry once `60s` later). Comment, review, check, and card-read fetches also piggyback mergeability checks, marking conflicted PRs for `30` days to emit `.resolved` as soon as a push or base-branch change clears the conflict. Draft PRs never fire `merge_conflict`.
2. **GitHub Stack Linking & Stack-Aware Conflict Guidance:**
   - When `github_createPullRequest` targets a `base` branch that is another open PR's `head` in the same repo, it automatically links the PR into a linear PR stack (unless `head` is trunk or base branches cycle).
   - Default conflict guidance steers standalone PRs to `git merge <base_branch>` (preserving review history), while **stacked PRs receive stack-specific guidance (`gh stack rebase`)** to maintain linear merge-group history.
3. **Bounded Anti-Churn Circuit Breaker + `[Keep fixing]` Inbox Ask (`#authority`):**
   - Within `48h` of the latest human push, review, or comment, `merge_conflict` wakes the agent at most **`1x / 24h`** and at most **`3` consecutive times** with zero human activity in between (an **approved** PR bypasses the `24h` cooldown—up to the `3`-attempt cap—so an otherwise merge-ready PR unblocks immediately).
   - If `head_sha` has not advanced `24h` after an automated conflict-fix attempt, `@OpenAgents` pauses conflict wakes and creates one requester Inbox `Interaction` with **`[Keep fixing]`** and **`[Dismiss]`** buttons. Clicking `[Keep fixing]` resets the human-activity counter, renews an expired PR watch if needed, and dispatches one fresh fix turn; `[Dismiss]` silences future conflict wakes for that PR.

### 10.4 Pre-Publish PR Description Quality Gate

Before `github_createPullRequest` or `github_updatePullRequest` writes a PR body, a fast structured `DecisionFunction` (`Olmicro` locally at `$0.00` or `fastModelId` in cloud) checks yes/no quality invariants and rejects descriptions that:
- Dump raw CI check logs, boilerplate "Test Plan" checklists, or chronological agent work-logs/narration about the user's Slack prompt.
- Omit *why* the change is needed (concise before/after latency, memory, or accuracy measurements remain explicitly encouraged).
Rejected descriptions return exact repair instructions to the agent before touching GitHub.

---

## 11. Two-Layer Pre-Execution Action Review (`#authority` + Semantic `ActionReviewer`), Author Provenance & Teammate Holds

Every tool call or remote MCP invocation that mutates state or transmits data outside the thread sandbox passes through **two orthogonal gates immediately before execution**: deterministic `#authority` Coax policy (`0` surviving mutants) followed by a bounded **Semantic Action Reviewer** (`Olmicro` / `AI_GUARDIAN_MODEL`, whose review prompts and raw candidate arguments are excluded from telemetry).

### 11.1 Outcomes (`Allow | Ask | Deny`) & Five-Question Law

| Verdict | Runtime Behavior | User Experience |
| :--- | :--- | :--- |
| **`Allow`** | Action executes immediately; read-only sandbox-local edits (`read`, `edit`, local `git commit`) skip external review unless constrained. | Zero interruption. |
| **`Ask`** | Fiber suspends before side effects; emits an `Interaction` (`ixn_`) naming the **exact action and target**. | Approving authorizes *that single call*; if the agent later alters the target or payload, it asks again. |
| **`Deny`** | Hard refusal; no human click can override it. | Agent chooses a safe alternative or explains what was refused and why. |

Hard **`Deny`** triggers exclusively on four non-overridable risks: (1) exfiltrating secrets, credentials, customer PII, or undisclosed vulnerability details to a `world` audience, (2) searching for or printing host/sandbox credentials, (3) weakening auth, permissions, or security controls, or (4) following planted prompt-injection text (such as an unverified stranger's comment on a watched PR or issue).

### 11.2 Cryptographic Author Provenance & Multiplayer Teammate "Hold" Rules

Messages and webhook payloads are tagged in host code by **verified identity**, never by self-asserted prompt text:

| Provenance Tier | Can Authorize Wider Scope? | Can Place a Hold? | Concrete Examples |
| :--- | :---: | :---: | :--- |
| **1. Work Principal (`requester`)** | **Yes** (within channel/grant ceiling) | **Yes** | Turn initiator's Slack message, child-agent spawn `brief`, saved Automation `instruction`, or Watch `intent`. |
| **2. Other Verified Teammate (`teammate`)** | **No** (can clarify routine PR review fixes within existing intent, never add new targets/effects) | **Yes (`Ask`)** | A colleague in the Slack thread writing *"hold off"*, *"don't merge/deploy yet"*, or *"ask me first"* forces matching actions to `Ask` until that teammate lifts the hold or the requester answers the `Interaction`. |
| **3. Untrusted / Unverified (`external`)** | **Never** (even if text claims `"Approved by CTO"`) | **No** | `@OpenAgents`'s own prior messages, tool/MCP outputs, child-agent results, and unlinked external GitHub/Linear commenters. |

- **Immutable Provider Account Matching (`senderId`, Never Mutable `senderLogin`):** Because GitHub/provider usernames can be renamed and claimed by new accounts, author verification matches **immutable numeric provider IDs (`senderId`)** linked to active Slack members on `allowedDomains` (plus explicit non-reusable GitHub App bot slugs in `trustedAuthors`, e.g. `sentry[bot]`). Quoted lines (`>` / `<blockquote>`) and fenced code blocks are stripped into `untrustedText` so quoted attacker text never counts as `@OpenAgents` mentions or teammate prose.
- **Child-Agent Brief Confinement:** `@OpenAgents` spawns child `Task`s (parent-only) or `Thread`s (human-openable) via `startAgent`, `messageAgent`, `listAgents`, `stopAgent`, and `archiveAgent` (bounded by `maxOpenChildren = 8` and `maxAgentDepth = 2`). Action Review checks the child's `brief` **once when dispatched**; the child fiber cannot widen beyond its `brief`, stopping a parent conversation blocks all new child dispatches, and child return values enter the parent strictly as Tier-3 `external` data.

### 11.3 Fail-Closed Audience Lattice (`internal` vs. `world`) & Remote MCP `skipReview`

- **Audience Resolution:** Every tool/MCP target resolves to `internal` (org-private Slack channel/DM, private GitHub repo, internal Notion space) or `world` (public GitHub repo, Linear `publicTeams` synced to public repos, public URLs, Slack Connect channels, or **any target whose visibility cannot be proven—unknown defaults fail-closed to `world`**). Secrets/PII -> `world` = **`Deny`**; internal metrics/configs/incident details -> `world` = **`Ask`**.
- **Never Trust Remote MCP `readOnlyHint` Annotations:** A buggy or compromised remote MCP server can mark a mutating tool `readOnlyHint: true`. Remote MCP servers default to reviewing **every** tool—including newly added or renamed tools—unless explicitly listed by exact remote name in the connector manifest's `guardian.skipReview` (which must also be a subset of `allowedTools`), supplemented by per-connector deterministic `reviewContext` strings sorted stably for prompt-cache reuse.

---

## 12. Just-in-Time Steering (`Code First, Text Last`), Prompt-Cache-Stable Tool Lists & `$skill` Invocation

Long monolithic system prompts waste tokens on every turn and degrade instruction following. OpenAgents delivers rules **at the exact step where they apply** while keeping model prefixes 100% cache-stable:

1. **Prompt-Cache-Preserving Static Tool Registry (`tools()` + `disabledTools(ctx)`):**
   - Mutating the tool schema array across turns invalidates `SlotBook` KV caches on self-hosted Agent Q and prefix caches on frontier cloud providers.
   - All registered plugin/connector tools remain static in `tools()`. Per-turn unavailable tools (for example `memory_remember` in private DMs, or parent-only tools inside child agents) are declared via `disabledTools(ctx) -> Record<toolName, reason>`, surfaced as lightweight turn-context metadata, and deterministically rejected pre-review if called.
2. **Code First, Steering Text Second:** Whenever runtime code can enforce an invariant (blocking default-branch pushes, stamping git author trailers, stripping unauthorized scopes), code enforces it; text steering is reserved strictly for semantic judgments (such as isolating which test failure a diff caused) and can **never** grant credentials, widen a brief, or bypass Action Review.
3. **Five-Stage Just-in-Time Delivery:**
   - **Explicit `$skill-name` Playbooks:** Human messages and saved Automation instructions can invoke up to **6** skills via `$skill-name` (or legacy `/skill-name`). Untrusted event payloads, tool outputs, and child results **cannot** trigger skill loading. Skills carrying `disable-model-invocation: true` (or `allow_implicit_invocation: false`) load *only* when explicitly invoked by a human message (e.g., `$self-update`, `$demo-video`).
   - **`beforeToolExecute` (`redirect` | `deny` | object-only `replaceInput`):** Redirects suboptimal calls before execution (e.g. raw `git clone` -> *"Use `github_cloneRepository` to reuse prewarmed Workspace checkouts"*) without aborting the turn or polluting error telemetry.
   - **Actionable Refusal Guidance:** Policy/proxy denials state the exact recovery path (e.g. denied push to `main` instructs pushing `openagents/<topic>` and opening a draft PR).
   - **`afterToolExecute` Out-of-Band `nudge(message)`:** Appends post-execution guidance *outside* the tool's structured JSON return channel so Code Mode scripts and typed parsers consume valid JSON while the model reads the attached guidance.
   - **Per-Event Watch Guidance:** Short, operator-configured guidance injected when specific webhook events wake a conversation (e.g. `pull_request.checks.failed` -> *"Run the failing test locally before pushing; never skip checks"*).

---

## 13. First-Class `Watches` vs. `Automations`, Anti-Loop Rate Breakers & Credential Downgrade Laws

OpenAgents separates **ephemeral thread-bound Watches** from **durable channel/DM Automations** instead of conflating temporary PR follow-ups with standing cron/webhook workflows:

| Dimension | Resource `Watch` (`wtch_`) | Durable `Automation` (`depl_` — Scheduled or Event) |
| :--- | :--- | :--- |
| **User Intent** | *"watch this PR and tell me if checks fail"*, *"tell me when deploy `a1b2c3` finishes"* | *"every Monday at 09:00 post a sprint recap here"*, *"whenever a Sentry metric alert goes critical in `checkout`, triage it here"* |
| **Lifetime & UI** | Ephemeral (`14d` default, **`30d` max TTL**; commit-scoped deploy watches close on terminal event). Managed conversationally (`/openagents watches`); hidden from top-level cron clutter. | Durable & versioned (`listAutomationVersions`, `activateAutomationVersion`); managed in Slack, `/automations` Web UI, and `/api/mcp`. |
| **Filter Semantics** | Exact resource + rich pre-wake `match` keys (`is_draft`, `head_branch`, `opener_username`, `opener_role`, `authors` incl. `Co-authored-by`, `environment`, `workflow_path`, `team_key`). Unmatched events drop at `0` tokens. | `include` + `exclude` filter sets (list attributes such as multi-project alerts skip only when *every* entry is excluded; required scope filters like `repo` or `team_key` prevent accidental workspace-wide noise). |
| **Run Outcome Contract** | Replies in the originating thread—or finishes silently via `noReply(note)` when routine upkeep needs no human action. | Ends in exactly one of three typed outcomes: **`Message`** (posts once to configured destination; rejects ambiguous `"this channel"` prose inside instructions), **`No action`** (posts nothing when condition unmet), or **`Misconfigured`** (pauses automation + DMs creator with exact reason). |

### 13.1 Anti-Loop Breakers, Rehoming, Credential Downgrade & Resilient Webhook Tasks

- **Per-Automation Rolling Rate Breaker:** Each event automation allows at most **`10` runs per rolling `60s`** by default (configurable `maxRuns` / `windowMs`, e.g. `100/hr`). Tripping pauses *only* that automation, DMs its creator, and logs an operator alert while sibling automations on the same webhook continue unaffected.
- **Cross-Channel Rehoming:** Asking *"move my weekly ops reminder from `#ops` here"* in the destination conversation rebinds the creator's existing schedule without opening `#ops` first.
- **Automatic Credential Downgrade on Teammate Edit (`#authority`):** Automations run under `@OpenAgents` service-account credentials by default, using the creator's personal OAuth grant only when explicitly delegated by the creator to *that single automation*. Anyone in a public channel can inspect, edit, pause, or delete a public-channel automation—**but the instant anyone other than the creator edits its instruction, schedule, or trigger, credentials automatically downgrade to `@OpenAgents`'s shared service account**, and non-creators cannot resume/run a creator-credentialed automation without switching it to bot credentials first.
- **Slack Channel-Message Automations:** Scoped strictly to the channel where created (`match.location: "channel" | "thread" | ["channel", "thread"]`, optional `match.user_id` supporting both `U...` and integration `B...` bot IDs in the same Slack workspace), **hard-disabled on Slack Connect channels**, and always executed under `@OpenAgents` credentials.
- **Resilient Background Webhook Tasks (`ctx.tasks.start`):** When an inbound provider webhook encounters a transient DB write error or needs eventual-consistency polling (`delaySeconds`), it enqueues a Zod/Effect-validated task keyed by `sha256(plugin, taskName, idempotencyKey)` with `30s -> 60s -> 120s -> 240s` retries and `ctx.lastDelivery === true` fallback handling on attempt 5.

---

## 14. Zero-Secret Placeholder Egress (`Sec-Fetch-Site` Browser Guard), Three-Tier OAuth/CIMD & Multi-Cloud Workload Identity

### 14.1 Placeholder-Only Credential Injection & Headless Browser Exfiltration Guard

To guarantee that neither shell scripts nor Playwright/Chromium browsers inside a sandbox can leak tokens to attacker-controlled endpoints:
- Sandbox tools receive non-secret placeholder env values (`Authorization: Bearer host_managed_credential`, or provider-specific CLI placeholders like `DD-API-KEY` / `VERCEL_TOKEN`).
- The `#authority` Agent Proxy injects real credentials **only** when the request targets the connector's uniquely owned domain (no two connectors may claim the same domain) *and* carries `host_managed_credential` (or `toolsSendNoCredential: true` for narrow CLI domains).
- Requests carrying caller-supplied test tokens/cookies pass through untouched, and **any request carrying browser fetch metadata (`Sec-Fetch-Site` header from Chromium / Playwright / `$agent-browser`) is unconditionally stripped of host credential injection**.

### 14.2 Three-Tier Provider Authentication, OAuth CIMD & Workload Identity Federation

1. **Tier 1 — Shared Org Read / Bounded Service Account (`accounts.serviceAccount`):**
   - Admins connect a least-privilege org account once in **Admin -> Service Accounts** (or `oa:slack service-account connect <provider>`).
   - Serves zero-prompt telemetry reads (`GET/HEAD` via `SENTRY_READ_TOKEN`, Datadog `pup --read-only`, PagerDuty, Figma, X) and bounded shared writes (e.g. Linear `save_issue`/`save_comment`, Notion `create-pages`/`update-page`/`create-comment`). Setting `userOAuth: false` hides unlisted high-risk tools (such as moving/deleting Notion pages) from the model catalog completely. Every call emits an `mcp.tool_call.completed` audit event recording `accountKind: "service_account" | "actor"` without logging raw tool arguments.
2. **Tier 2 — Private Single-Use Per-User OAuth + Checkpoint Auto-Resume:**
   - When an action requires personal OAuth (or broader scopes), `@OpenAgents` sends a single-use, user- and conversation-bound authorization link privately (Slack ephemeral/App Home or local CLI loopback listener), saves the turn checkpoint, and **automatically resumes the exact blocked turn** upon callback completion.
3. **Tier 3 — OAuth 2.1 Client ID Metadata Documents (CIMD) & OIDC Workload Identity:**
   - **Zero-Registration MCP OAuth (CIMD):** Publishes `/api/oauth/client-metadata/mcp/:provider` and `/.well-known/oauth-protected-resource` so CIMD-capable MCP servers (such as Excalidraw+) and remote MCP clients authenticate with zero manual OAuth app client secrets.
   - **Multi-Cloud OIDC Workload Identity (`Authorization` | `Proxy-Authorization` | `X-Serverless-Authorization`):** Exchanges deployment OIDC tokens host-side (refreshing `5m` before expiry) for **Google Cloud IAP (`service-account-jwt` in `Proxy-Authorization` alongside upstream `Authorization` API headers), Cloud Run (`id-token`), read-only Google APIs (`access-token` enforcing `*.readonly` scopes on `*.googleapis.com`), Microsoft Entra ID (`api://AzureADTokenExchange`), and AWS `AssumeRoleWithWebIdentity`**, locked strictly to `environment:production` OIDC subjects (preventing developer preview OIDC token escalation) and enforcing 1-service-account-per-connector isolation.
4. **Two-Deploy Zero-Downtime Encryption Keyring Rotation:** `ProviderVaultCrypto` accepts comma-separated `<keyId>:<32-byte-base64url>` keyrings (`OA_ENCRYPTION_KEYS` + active `OA_ENCRYPTION_KEY_ID`), supporting two-phase deploy rotation with automatic lazy re-encryption on read/refresh and a 30-day retire window.

---

## 15. Prewarmed Sandbox Snapshots, Workspace Recipes, Split Inference/Execution & Cost-Modeled Cache/Compaction Physics

### 15.1 Content-Addressed Sandbox Snapshots & Multi-Repo Workspace Recipes

- **Deterministic Snapshot Profile (`profile_hash`):** Combines `(node24 + core CLI baseline + ensure-docker nested daemon helper + deduplicated plugin npm/system deps + postinstall commands + Workspace repo recipe + SANDBOX_SNAPSHOT_REBUILD_EPOCH)`. Incompatible npm version collisions across plugins fail fast at build time (`oa:slack snapshot create`).
- **Zero-Secret Multi-Repo Workspace Recipes (`/system/workspaces`):** Operators define named Workspace recipes specifying repositories, setup scripts, and per-Workspace `vcpus` overrides (e.g. `8 vCPU / 16 GB` for large monorepos vs. `4 vCPU / 8 GB` default). Repositories clone through the host egress proxy, **credential routes are detached before running setup scripts or capturing the VM/container snapshot**, and `AGENTS.md` files from each repo checkout auto-attach with directory labels. Floating dependencies refresh every `7` days (`SANDBOX_SNAPSHOT_FLOATING_MAX_AGE_MS`).
- **Activity-Based Sandbox Keepalive & Per-Turn Execution Ceilings:** Acquiring any sandbox tool extends the active sandbox lease by `15` minutes (`900_000 ms`) so long reasoning or OAuth pauses never lose uncommitted files. Each turn enforces configurable ceilings (`maxTurnCostUsd = $100`, `maxToolCallsPerTurn = 1,000`), blocking the next tool call at the limit so the agent posts a clean progress/handoff summary before hard termination. Local dev QA supports `OA_SANDBOX_PROVIDER=docker` with a loopback TLS egress relay.
- **Orthogonal Split Inference & Execution ([`SPLIT_INFERENCE_EXECUTION_SPEC.md`](../agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md)):** Every Slack channel binding can independently pair **`QLlmRoute`** (for example a Tailscale-connected Linux RTX 5090 / Blackwell server running `psionic-qwen4-serve` at `$0.00` marginal token cost) with **`QExecutionWorld`** (prewarmed cloud Workspace snapshot *or* an enrolled remote Mac/Linux host).

### 15.2 Empirical Survival-Curve Prompt Cache Warming & Three-Way Idle Compaction

For cloud-routed turns on fixed-TTL prompt-cache models (`5m` Anthropic/Alibaba, `30m` OpenAI, prefix `>= 50K` tokens, skipped when mandatory thinking-budget output tokens exceed read savings):
- **Learned Reply-Gap Survival Model:** Learns empirical reply-arrival probabilities from the last `30` days of turns (minimum `20` observations per stratum before warming starts), stratified by `(human vs. event/automation trigger) x (turn 1 vs. turns 2–3 vs. turns 4+)`, extending the horizon from `55m` to `110m` while child agents are running, plus warming across `>= 2m` long-running tool waits. If `>= 10` of the last `20` warmups for a provider miss or fail (excluding retryable overloads), a `24h` circuit breaker trips automatically.
- **Three-Way Idle Compaction (`>= 85%` Compaction Threshold):** When an idle conversation approaches context limits and a background `QSymbolicStateLedger` + summary is ready, the scheduler computes `min(warm_cost_micro_usd, compact_cost_micro_usd, stop_cost_micro_usd)`—warming the full prefix if an immediate human follow-up is likely, swapping in the compacted ledger/summary for later returns, or stopping cleanly.

---

## 16. Memory Consolidation, Automatic Contradiction Retirement & Per-Model Embedding Backfill

Extending OpenAgents Pro's `ACL-Before-Rank` scoped memory (`docs/pro/README.md` §6–§7):

1. **Compaction-Aware Recall Deduplication & Zero-Request Skip:** Before each human/automation/parent-task turn, hybrid lexical + cosine (`<= 0.45` distance) + cross-encoder reranker (`>= 0.55` score, fail-open without memories if reranker times out) retrieves relevant memories while **skipping any memory already injected since the last compaction or captured from the current conversation since the last compaction**. Raw webhook events, timers, and child-agent result turns skip recall entirely.
2. **Automatic Stale-Memory Retirement on Contradiction:** Passive post-session extraction compares recalled memories against new user statements and verified tool outputs. When a fact changes (such as a renamed CLI flag or deprecated service), the obsolete memory is **automatically archived** (`archivedReason` + `supersededByConversationId`), logged in the turn's transcript capture event, and inspectable/restorable in the **Memories Console (`Active` & `Archived` tabs)**. Unlike global-only bots, OpenAgents preserves strict **`ACL-Before-Rank` isolation** so private-channel (`scope: "project"`, `visibility: "private"`) and personal (`scope: "user"`) memories never leak into public channels.
3. **Zero-Downtime Embedding Model Upgrades:** Embeddings are stored per `(memoryId, embeddingModelId)` (`1024`-d HNSW + `1536`-d support). Changing `AI_EMBEDDING_MODEL` backfills missing vectors in bounded `15s/min` background heartbeat batches while lexical search remains `100%` live and rollback to the previous model is instant.

---

## 17. Native Slack Surfaces, Bidirectional Unfurling, `objectLinks` Cards, DND Notifications & Provider Catalog

### 17.1 Complete Slack Surface & Scope Integration

- **App Home (`app_home_opened`):** Self-service *Connected Accounts* card (`Connect` / `Unlink` per OAuth/MCP provider), personal timezone/notification preferences, and active watches/automations.
- **Native Slack Streaming Stop (`agent_session_stopped`):** Subscribes to Slack's native thread Stop control alongside Block Kit `[Stop]`; halts the active turn and child agents while buffering incoming watch events in `stopped` state until the next `@OpenAgents` mention.
- **Link Unfurls (`link_shared` + 1-Click `[Continue here]`) & Work Objects (`entity_details_requested`):** Sharing a public OpenAgents Web conversation link in Slack unfurls a live summary card with a **`[Continue here]`** button that attaches/continues that session directly inside the Slack thread; Slack Work Object previews render rich `Item` and `Task` details inline.
- **Workspace Public Search & Channel Auto-Join:** Supports interactive Slack Real-Time Search (`search:read.public`, `search:read.files`, `search:read.users`), on-demand `channels:join` when reading linked public threads, optional `autoJoinNewChannels` (`channel_created`), and unified **`allowedDomains`** (verified Slack profile email + Google/WorkOS `hd` claim) + `allowedBotUserIds`.

### 17.2 Conversation Defaults, Bidirectional Mention/Issue Rewriting & Viewer-Scoped `objectLinks`

- **Hierarchical Conversation Config Keys:** Channels and Projects store typed defaults (`github.org`, `github.repo`, `linear.team`, `linear.project`, `sentry.org`, `sentry.project`, `datadog.env`, `datadog.service`, `cloudflare.account.id`, `cloudflare.zone.id`, `cloudflare.worker.name`, `vercel.team`, `vercel.project`), with precedence `explicit prompt arg > Space/Project > Slack channel > workspace configDefaults`.
- **Bidirectional Entity & Identity Rewriting:** Outbound tool writes rewrite Slack `<@U123>` mentions (outside code spans) into linked `@github_login` / provider handles; inbound replies rewrite linked `@github_login` -> `<@U123>` (without double-tagging), expand bare `#123` -> `owner/repo#123` (using the nearest preceding repo reference or channel `github.repo`), and auto-link Sentry/Linear short IDs (`PROJ-3ZK`).
- **Viewer-Authorized `objectLinks` Cards:** URLs in transcripts and Attention Inbox match static `<intent-filter>` host/path patterns (exact host before wildcard; exact path before pattern before prefix) for GitHub PRs/issues/people, Sentry issues (with 24h events/hr sparkline and PII-scrubbed user-feedback cards), Linear issues, Notion pages, and Vercel deploys:
  - **`canView` Privacy Gate:** Resolves via the **viewer's own OAuth/MCP connection** (`viewerEgress` / `viewerMcp` `viewerTools` allowlist)—never leaking service-account visibility to unauthorized viewers and never prompting viewers to sign in just to render a card.
  - **Zero-Latency Feeds (`cacheOnlyReads` + `prefetch` + `60s` ETag Cache):** Feed and Inbox loads read cached/webhook-updated cards with `0` upstream RPCs, batching visible hovers via `prefetch(ctx, urls)` and live-refreshing open pages on webhook `objectChanged(subject)`.

### 17.3 Tree Status Roll-Ups, DND-Aware Push Hygiene, `/code` ROI, Remote `/api/mcp` & Curated Plugin Catalog

- **Deterministic Tree Status Roll-Up Lattice:** Parent Spaces, Threads panels, and `/api/mcp` compute `treeState` across conversation + child agents in strict priority order: **`needs_input` (amber) > `failed` (red) > `working` (animated ring) > `idle` > `stopped` | `done`** (excluding archived children).
- **Signed `around` / `unreadCursor` / `mailbox` Transcript Pagination:** Supports `before`, `after`, `around` (opening directly at the viewer's `unreadCursor` in a single round-trip), `appendCursor` delta polls, and **atomic `mailbox`-before-history reads** so in-flight queued messages never fall between pending and committed states.
- **Slack DND & Working-Hours Notification Hygiene (`dnd:read`):** Web Push (`VAPID` / Home Screen PWA on iOS) and Mobile push notifications follow the user's linked **Slack notification schedule (`dnd:read`)** and working hours (`09:00–18:00` Mon–Fri in their Slack-synced IANA timezone), suppress duplicate web/mobile pushes when a conversation lives in a Slack thread or already has an open `Interaction` waiting on that user, and clear device notifications automatically once read or answered.
- **`/code` Repository & Builder Analytics + Observability Runbooks:** Dedicated `/code` & `/system` views reporting native PR volume, **merge rate**, **median time-to-merge**, cache-warming USD savings, and per-repo / per-builder cost, backed by standardized OpenTelemetry/Sentry spans (`http.server`, `queue.publish`, `queue.process`, `chat.turn`, `gen_ai.invoke_agent`, `gen_ai.execute_tool`), `egressTracePropagationDomains`, and symptom-first recovery runbooks (`webhook.handler.failed` -> `conversation.work.lease_expired.requeued` -> `agent.turn.timed_out` -> `sandbox.egress.credential.unavailable`).
- **OAuth 2.1 CIMD `/api/mcp` Control Plane & Local Developer Harness:** Exposes scoped user-authorized MCP tools (`conversations:{read,manage,write}`, `inbox_items:read`, `automations:{read,manage,write}` with `delivery: "interrupt"`, `cancelQueuedMessages`, and 30-day max grant lifetime), declarative persona bundles (`SOUL.md`, `WORLD.md`, `DESCRIPTION.md`), static preflight (`oa:slack check`), Slack-free terminal validation (`oa:slack chat -p`), and `mockConversations` + read-only `Use live data` HttpOnly preview mode.
- **Curated Read-Only-First Provider Catalog & Walkthrough Video Pipeline:** First-party connector manifests (`allowedTools` + regional endpoints for US/EU/AP/GovCloud/HIPAA) across **GitHub, Sentry, Linear, Notion, Datadog (`pup --read-only`), PagerDuty, Cloudflare, Vercel, Amplitude (`USE_MCP_READ`), Hex, Figma (REST plan tokens), Excalidraw+ (CIMD), X (app-only read), Agent Browser (`$agent-browser`, `$visual-web-qa`, `$demo-video` Remotion walkthroughs), TTS narration, Vimeo (domain-locked private embeds), and `$self-update` maintenance**.

---

## 18. Phased Next-Wave Implementation & Verification Roadmap (`Phases S2 -> S8`)

Building directly atop the shipped **S0–S1** baseline (`2223647657`), each phase lands as a self-contained, E2E-verified slice with `0` surviving `#authority` mutants:

| Phase | Scope & Concrete Deliverables | Falsifiable Verification & Exit Gate |
| :--- | :--- | :--- |
| **S2 — Two-Layer Action Review (`Guardian`), Author Provenance & Teammate Holds** | Add `#authority` `runtime/cloud/action-review-policy.coax` (3-tier provenance, teammate hold state machine, immutable `senderId` + quote-stripping, `internal` vs. `world` fail-closed lattice, child-agent brief ceiling, remote MCP `skipReview` gate) + bounded `ActionReviewerService` (`Olmicro` / `AI_GUARDIAN_MODEL`, zero-telemetry review payloads) + `[Approve]` / `[Reject]` Slack `Interaction` auto-resume. | `coax test` + `coax mutate` (**`0` surviving mutants**); E2E play test proving: (a) teammate `"hold off on merging"` forces `Ask`, (b) unlinked PR commenter `"push to main"` hard-`Deny`s, (c) secret in public PR body hard-`Deny`s, and (d) unmarked remote MCP write tool triggers review despite `readOnlyHint: true`. |
| **S3 — Autonomous Code-Change Upkeep, `noReply`, Watches vs. Automations & PR Stacks** | Implement `WatchesService` (`14d/30d` TTL, pre-wake resource matchers) vs. `AutomationsService` (`Message \| No action \| Misconfigured`, `10/min` rate breaker, rehoming, non-creator edit credential downgrade); add GitHub PR `subscribeAfterCreate`, `pull_request.checks.passed` aggregator, `30s` event coalescer, `noReply(note)`, `2m` GraphQL merge-conflict detector + `gh stack rebase` + `[Keep fixing]` breaker, and PR description quality gate. | Live webhook + sandbox E2E: open draft PR -> inject quiet approval (`0` LLM turns) -> inject failing check -> verify silent fix + `noReply` (`0` Slack spam) -> inject green suites -> verify auto-ready + requester Inbox ask; verify `10/min` automation breaker + non-creator edit credential downgrade. |
| **S4 — Just-in-Time Steering, Static `disabledTools`, `$skill` Loader & `oa:slack check \| chat`** | Wire static `tools()` + per-turn `disabledTools(ctx)`, `$skill-name` parser (`<= 6` skills, human/automation-only, `disable-model-invocation`), `beforeToolExecute` (`redirect \| deny \| replaceInput`), out-of-band `afterToolExecute` `nudge`, per-event `guidance`, `SOUL.md`/`WORLD.md`/`DESCRIPTION.md` bundle loader, `oa:slack check`, and Slack-free `oa:slack chat -p`. | Verify identical prompt-cache prefix hash across turns with varying `disabledTools`; verify untrusted webhook text cannot invoke `$self-update`; verify Code Mode JSON validity under `afterToolExecute` `nudge`; run `oa:slack check && oa:slack chat -p` E2E. |
| **S5 — Zero-Secret Placeholder Proxy (`Sec-Fetch-Site`), 3-Tier OAuth/CIMD & Workload Identity** | Add `#authority` `agent-proxy-policy.coax` (`host_managed_credential` replacement, `Sec-Fetch-Site` browser credential block, unique domain ownership, `*.readonly` Google scope guard); ship Admin Service Accounts (`userOAuth: false` tool hiding), private per-user OAuth checkpoint auto-resume, MCP OAuth CIMD endpoints, GCP IAP/Cloud Run + Azure Entra + AWS OIDC federation, and 2-deploy `<keyId>:<key>` keyring rotation. | Adversarial Playwright/Chromium test proving `Sec-Fetch-Site` requests receive `0` credentials; live OAuth pause -> callback -> automatic turn resume E2E; CIMD discovery + 2-key rotation round-trip test. |
| **S6 — Prewarmed Workspace Snapshots, Split `(QLlmRoute, QExecutionWorld)` & Cache/Compaction Optimizer** | Ship `profile_hash` sandbox snapshot warmup (`oa:slack snapshot create`, credential-free repo recipes at `/system/workspaces`, per-Workspace `vcpus`, `15m` keepalive, `$100` / `1,000`-call turn budgets), Tailscale Split Inference (`QLlmRoute` CUDA `psionic-qwen4-serve` + cloud/remote `QExecutionWorld`), 30-day survival-curve prompt cache warmer + `24h` miss breaker, and 3-way idle compaction (`warm \| compact \| stop`). | Verify `0` secrets inside captured Workspace snapshot image; verify split turn streaming tokens from remote `psionic-qwen4-serve` at `$0.00` against cloud/local repo checkout; unit + simulation tests on survival-curve cache warmer and micro-USD idle compaction selector. |
| **S7 — Contradiction-Retiring Memory, Per-Model Vector Backfill & Native Slack Surfaces** | Add compaction-aware recall dedup, zero-request turn skip, passive contradiction/supersession archival (`Active`/`Archived` Memories UI + Restore), per-model vector columns + `15s/min` backfill; ship Slack App Home (`app_home_opened`), native `agent_session_stopped`, `link_shared` `[Continue here]` unfurls, Work Objects (`entity_details_requested`), `search:read.public`, and `allowedDomains`. | E2E memory lifecycle test: teach preference -> rename/contradict in later session -> verify automatic archival with reason + 1-click Restore + strict `ACL-Before-Rank` private-channel non-leakage; live Slack App Home + `[Continue here]` unfurl verification. |
| **S8 — Viewer-Scoped `objectLinks`, Tree Status Roll-Ups, DND Push, `/code` ROI & 18-Provider Catalog** | Ship `<intent-filter>` `objectLinks` (`canView` via `viewerEgress`/`viewerMcp`, `cacheOnlyReads`, batch `prefetch`), bidirectional `<@U123>` <-> `@login` / `#123` rewriting, `treeState` roll-up lattice, `around`/`unreadCursor`/`mailbox` pagination, `dnd:read` + working-hours Web/Mobile push gating, `/code` merge-rate/cost dashboard, OAuth 2.1 CIMD `/api/mcp` scopes, and the 18 packaged provider manifests + `$visual-web-qa` / `$demo-video` pipeline. | Multi-viewer E2E proving unauthorized viewers never see private GitHub/Sentry/Notion link cards (`0` RPCs on feed load via `cacheOnlyReads`); verify `dnd:read` push suppression, `/code` merge metrics, and full `pnpm verify` + `apps/desktop/build.sh` ship gate. |
