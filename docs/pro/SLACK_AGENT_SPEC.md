# OpenAgents in Slack (`@OpenAgents`) — Multiplayer Team Agent Specification

- **Date:** 2026-12-06
- **Status:** Specification (Built atop Shipped Pro Confect Primitives & Agent Q Phases Q0–Q7)
- **Scope:** `docs/pro`, `apps/web/confect`, `apps/web/src/server`, `packages/shared`, `packages/agent`, `packages/effect-acp`, `packages/ui`, `apps/desktop`, `apps/daemon`, `runtime/agent`, `runtime/cloud`, `runtime/pay`
- **Companion Specifications:** [`docs/pro/README.md`](README.md) · [`docs/agent-q/MASTER_SPEC.md`](../agent-q/MASTER_SPEC.md) · [`docs/agent-q/symbolic-reasoning-lessons.md`](../agent-q/symbolic-reasoning-lessons.md) · [`docs/agent-q/PROGRAMMATIC_CONTROL.md`](../agent-q/PROGRAMMATIC_CONTROL.md)

> **Verification & scope note (`AGENTS.md`):** Every section below distinguishes **foundations already shipped on `origin/main`** (`apps/web/confect` Pro primitives & `/v1` Managed Agents tables from `0f74c74982`, `#authority` webhook/scheduler/taint policies, and Agent Q Phases `Q0–Q7`) from **Slack transport, proxy, and governance deliverables (`Phases S0–S4`)** specified here for implementation and live workspace E2E qualification.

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

### 8.2 Phased Implementation & E2E Verification Roadmap (`S0 -> S4`)

In strict compliance with `AGENTS.md` (*Done means the real installed thing works end-to-end; zero surviving `#authority` mutants*), implementation proceeds across five verifiable slices:

| Phase | Scope & Concrete Deliverables | Falsifiable Verification & Exit Gate |
| :--- | :--- | :--- |
| **S0 — `#authority` Policy & Confect Binding Foundation** | Add `#authority` `runtime/cloud/{slack-webhook-policy,slack-channel-policy,agent-proxy-policy}.coax` (`v0` HMAC-SHA256 + 300s replay window, asymmetric private/public cross-channel rules, Slack Connect/guest `clean -> tainted` transitions, USD-micro cap math, host/path/method proxy matching); add `apps/web/confect/tables/slackChannelBindings.ts` + Confect specs/impls for pre-join config, spend caps, and thread->`sesn_` binding. | `./vendor/coax/coax/bin/coax test` + `coax mutate ... --changed origin/main` (**`0` surviving mutants** across all 3 `#authority` modules); `pnpm --dir apps/web test` (`SlackConfectBindings.test.ts` covering pre-join config, 75%/95%/100% cap transitions, and `ACL-Before-Rank` private channel isolation). |
| **S1 — Multiplayer Thread Engine, Agent Proxy & Block Kit Coalescer** | Build `apps/web/src/server/slack/` (`SlackOAuthController`, `SlackEventsController`, `SlackInteractivityController`, `BlockKitStreamCoalescer`, `SlackHandleAliasMap` for short `msg-01`/`file-01` IDs); wire `@OpenAgents` mentions, zero-mention thread `steer` (`< 5 ms`), Stop / `!restart`, `/openagents access`, `/v1/files` auto-upload, and the Zero-Secret Agent Proxy + Repo-Scoped GitHub App Proxy. | `Effect.Story.explore` concurrency tests on multiplayer steer/stop races + **live Slack sandbox workspace E2E** (real OAuth install, `@OpenAgents` bug-to-draft-PR in ephemeral sandbox, 2-account zero-mention mid-turn steer, credential-free sandbox env check, and proxy audit backlink verification). |
| **S2 — Notification-Aware `Interactions`, Ambient Gate & `Deployments`** | Wire `Interaction` (`ixn_`) Slack Block Kit cards (`question`, `tool_approval`, `action_approval`, `disclosure_signoff`) with bidirectional Web/Mobile/Slack sync; wire `$0.00` `Olmicro` / `System One` ambient channel gate (`100`-message hibernate + `ambientMode` toggle); wire Slack-created `Deployment`s (`depl_` cron digests + PR/incident webhook watches) and 1-click `MCP App` (`/surface`) canvases. | Live E2E: trigger a `writeApprovalPolicy: "always"` action in Slack -> verify real Slack reply notification -> click `[Approve]` -> verify automatic fiber resume; verify `100`-message ambient window sleep; verify cron `DeploymentRun` delivery and live `MCP App` canvas vote round-trip. |
| **S3 — Self-Hosted Enrolled Agent Q (`$0.00`), Personal Connectors & `@teammate` ACP** | Bind Slack channels to `envKind: "self_hosted"` Enrolled Hosts (`apps/desktop` / `openagents-host` + `psionic-qwen4-serve` + `world.macos-microvm` / `world.linux-seccomp`); wire `ephemeral_personal` personal `ConnectorMount`s in channels and `@teammate` read-only `@openagentsinc/effect-acp` consultation; ship Assistant split-view (`assistant_thread_*`). | Packaged `OpenAgents.app` + live `psionic-qwen4-serve` E2E: tag `@OpenAgents` in Slack -> execute locally on `Qwen4-35B-A3B` inside Micro-VM at `$0.00` `creditLedger` debit -> verify `QSymbolicStateLedger` persistence, Class-E `<exec_call>` receipt, and non-leakage of personal connector payloads into channel `MemoryStore`. |
| **S4 — Slack Connect Taint Sandbox, Enterprise API & Compliance Export** | Ship opt-in Slack Connect & guest channel taint enforcement, federated AWS/GCP/OAuth workload token minting in Agent Proxy, Web **Team Slack Console** (pre-join channel table, `Skills View` run counts, Activity Log, chargeback CSV/UI), `/v1/workspaces/:ws/slack/*` config endpoints, and `/v1/workspaces/:ws/compliance/sessions` (full session + single-message JSONL export). | Full `pnpm verify` (`check:packages`, `test:packages`, `apps/web verify`, `apps/desktop typecheck && test`), adversarial SSRF/DNS-rebinding/Slack-Connect prompt-injection red-team suite, and live Enterprise/Compliance API round-trip check. |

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
