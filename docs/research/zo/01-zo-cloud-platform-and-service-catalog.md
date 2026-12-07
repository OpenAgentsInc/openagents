# 01 — Zo Cloud Platform Primitives, Vendor Stack & API Catalog

This document catalogs every platform service, execution primitive, security boundary, pricing rule, and architectural pattern in **Zo Cloud** (`cloud.zo.computer` / `api.zo.computer/zo-system-api/v1/*`) as launched on **2026-12-07**.

---

## 1. Core Architectural Model: The Workspace & Uniform Action Bus

Zo Cloud replaces single-player session sandboxes with a **Workspace** (`wsp_…`) — a multi-tenant organizational container that owns compute, state, credentials, membership, observability, and USD credit billing independent of any individual chat window or machine lifecycle.

```mermaid
flowchart LR
    CALL["Callers\nWeb App · CLI · MCP · TS/Py SDK\nClaude Code · Codex · Cursor"] -->|"Bearer Token (<=5m)\nPOST /zo-system-api/v1/invoke"| API["Zo Cloud API & Cedar Gate\nOpaque IDs + expected_revision"]
    API -->|"invoke"| COMP["Compute Plane\nAgents · Functions · Workflows · Machines"]
    API -->|"direct R/W"| STATE[("Workspace State\nKnowledge · Postgres 18 · Tasks · Tags")]
    AUTO["Automation Bus\nEvents · Subscriptions · Schedules"] -->|"triggers"| COMP
    COMP <-->|"scoped grants"| STATE
    COMP -->|"use_credential"| CONN["Sealed Connections\nFunction Context · VM Outbound Proxy"]
    CONN -->|"upstream API"| EXT["External Systems\nGitHub · Slack · Linear · Stripe · Web"]
```

### 1.1 One Action, Five Surfaces

Every platform operation is defined once as a versioned **action** (`zo.<domain>.<verb>`, e.g. `zo.machine.exec`, `zo.database.query`, `zo.workflow.publish`) and exposed identically across five client interfaces:

| Interface | Invocation Shape | Naming & Envelope Details |
| --- | --- | --- |
| **HTTP API** | `POST /zo-system-api/v1/invoke` (or cacheable `GET` for side-effect-free reads, query `<= 8 KiB`) | Header `Zo-Workspace-Id: <wsp_id>`; body `{ action, input, options: { version, idempotency_key?, query? } }`; `20 MiB` max body, `1 MiB` max inline response, `210s` HTTP deadline. |
| **Streamable HTTP MCP** | `POST /zo-system-api/v1/mcp?catalog=scoped` (`MCP-Protocol-Version: 2025-11-25` or stateless `2026-07-28` `server/discover`) | Dots map to `--` (`zo.workspace.get` -> `zo--workspace--get`). Merges multi-workspace logins with a dynamically injected `workspace_id` enum, returns `structuredContent.result`, and exposes a built-in grant-free `read_zo_docs` tool (`zo-docs:///index.md`, `query=...`). |
| **Zo CLI (`zo`)** | `zo <resource> <verb>` or `zo rpc <action> --json` | Auto-updating standalone binary (`zo.computer/install.sh`); supports RFC 8628 device-code login & `zo machine enroll`, `--preview`, `zo docs {index,search,read,list}`, `zo auth token --headers`, and typed exit codes (`0, 2, 3, 4, 5, 130`). |
| **TypeScript SDK** | `await client.call("zo.workspace.get", input, { version: 1 })` | Package `zo-cloud`; supports `callJson` + `JsonNumber` (`> 2^53` precision safety), `ZO_MACHINE_TOKEN_SOCKET` auto-refresh, and offline CI `--check` codegen from `GET /zo-system-api/v1/catalog/export`. |
| **Python SDK** | `client.call("zo.workspace.get", input, version=1)` | Sync and async clients with `call_json`, `decode_database_rows` (`numeric`/`bigint`/`timestamptz`), and workspace catalog codegen. |

### 1.2 Dual Versioning: Contract `version` vs. State `expected_revision`

Zo separates **wire contract evolution** from **concurrent state mutation**:

- **Action `options.version` (integer, default `1`):** Pins the JSON Schema input/output contract of the API action itself (while user `Functions` independently pin `input.contract_version`, and custom `Events` pin immutable schema `version` integers).
- **Resource `expected_revision` (monotonic counter):** Every mutable resource (`machine`, `task`, `workflow`, `website_route`, `grant`, `database`, `comment`) increments `revision` on write. Passing `expected_revision` turns updates/deletes into compare-and-swap (CAS) operations that fail closed with `conflict` instead of silently clobbering a teammate's or parallel agent's edit.
- **Stable Opaque IDs + Cross-Cutting Tags:** Resources use permanent prefixed IDs (`wsp_…`, `res_…`, `mch_…`, `kb_fil_…`, `kb_folder_…`, `tsk_…`, `scd_…`) unaffected by renames, while workspace-wide `zo.tag.*` (`assign`/`unassign` up to 200 objects atomically) groups heterogeneous resources belonging to one logical system.

---

## 2. Underlying Cloud Vendor Stack & Tenant Isolation

Zo explicitly documents its sub-processor and compute substrate architecture (`Security` and `Data ownership` guides). Rather than operating raw multi-tenant processes inside its own control plane, Zo provisions isolated upstream tenant environments per customer/resource:

| Zo Cloud Layer | Underlying Infrastructure / Vendor | Isolation & Runtime Characteristics |
| --- | --- | --- |
| **Marketing & Docs Edge** | **Vercel** + Next.js App Router | Serves `www.zo.computer`, `/docs`, `/docs/llms.txt`, and `/docs/llms-full.txt`. |
| **`*.zo.site` Website Edge** | **Cloudflare** CDN -> **Modal** Function Workers | Live headers on `atlas-zo-company.zo.site` (`server: cloudflare`, `modal-function-call-id: fc-…`, `s-maxage=60, proxy-revalidate`) confirm Cloudflare-cached Modal gateway routing + OAuth/access-code enforcement. |
| **Control-Plane OTel Spine** | **Pydantic Logfire** (`logfire-us.pydantic.dev`) | Stores raw OpenTelemetry spans (~31-day retention) across edge workers, System API, machines, functions, and workflows; folded every 5m into 24-bin log-scale Postgres histograms (`EXT 05`). |
| **Authorization Engine** | **Cedar** (`zo.policy.*`) | Live evaluation on every request, pagination cursor, and MCP `tools/list` refresh. |
| **Usage Metering & Ledger** | **Metronome** (`zo.billing.*`) | Real-time USD credit balance, SKU rate cards, auto-recharge triggers, and usage rollups. |
| **Managed CPU Machines** | **Modal** Sandboxes (dedicated VMs) | Per-second Linux VMs, root `/bin/sh` (`dash`), public IPv4 outbound only (RFC1918, loopback, metadata IPs, and IPv6 blocked). |
| **Managed GPU Machines** | **Modal** Sandboxes (**gVisor** containers) | Attached GPUs (up to H200/B200 class; up to 32 GPUs on Team), persistent `/mnt/zo/` weight volume across stops. |
| **Serverless Functions** | **Google Cloud Run** (IAM-private services) | Dedicated customer-tenant GCP accounts; Python `3.12` (ASGI/callable) & Node.js `22` (`fetch`/callable), `min_instances: 0`, up to `29m` (`1,740s`). |
| **Durable Workflows** | **Google Cloud Workflows** | JSON step compiler; zero-cost sleep on `wait` steps up to `28 days` default (`365 days` max); OIDC-only access to Zo Cloud API (no raw internet). |
| **Knowledge Blob Store & Search** | **Google Cloud Storage** + **Turbopuffer** + **Vercel AI Gateway** | Signed `PUT`/`GET` URLs (`X-Goog-Hash`, `<= 5 GiB`/file), immutable versions, `<= 1,740s` version leases, provenance artifacts; indexed in **Turbopuffer** (`protected` folders excluded by default) and reranked via **Vercel AI Gateway**. |
| **Managed SQL Databases** | **Neon** Serverless Postgres `18` | **One isolated Neon project per Zo Database** (`vector`, `postgis`, `pg_trgm`, `pgcrypto`, `citext`); scales `1–4 GiB` RAM, sleeps after `300s` idle, and maps Cedar policies to `default_read` / `default_write` / `default_admin` roles with zero raw connection strings. |
| **Model, Decision & Voice Routing** | **Vercel AI Gateway** + **TypeSafe AI** + **AssemblyAI** | Text/embed/rerank/image/speech/music/video routed via **Vercel AI Gateway**; `zo.model.decide` runs **`typesafe-ai/jev-1.14.0`**; `zo.model.transcribe` runs **AssemblyAI** (auto-deleting upstream audio on completion/cancellation). |
| **Web Search, Fetch & Cloud Browsers** | **Exa** (`zo.web.*`) + **Steel** (`zo.browser.*`) | `zo.web.search` (`$0.007`/base) & `zo.web.fetch` (`$0.001`/ok page) run on **Exa**; Chromium sessions run on **Steel** with `live_view` takeover and sealed `browser_profile` cookies (note: Steel retains session video & visited URLs with no deletion API). |

Cross-workspace enumeration is hardened: calling with an unauthorized workspace returns `insufficient_scope`, while probing another tenant's resource ID returns `resource_not_found` (indistinguishable from nonexistent IDs).

---

## 3. Identity, Non-Transitive Cedar Permissions & `protected` Visibility

Zo's security thesis is that **permissions are what unlock autonomy**: you can only let an agent loop unattended if it is physically incapable of crossing its lane regardless of prompt injection.

### 3.1 Principals & Short-Lived Credentials

Every API call authenticates as one **principal**:
- `user` (human workspace member; OAuth 2.1 PKCE `S256` with single-use rotating refresh tokens, or device-code flow `POST /zo-system-api/oauth/device_authorization` for SSH/headless hosts)
- `service_account` (`zo.service_account.*` + SHA-256 hashed `zo.credential.*` secrets with fixed subject, expiry, and Cedar boundaries; rotatable in place via `zo.credential.rotate`)
- Workload principals: every created `agent`, `function`, `workflow`, and `machine` has its own distinct principal ID and receives short-lived run/turn tokens (**all Zo Cloud bearer access tokens expire in `<= 5 minutes`**).

### 3.2 Non-Transitive Per-Hop Evaluation

Authority **stops at every hop**:
1. Human messages Coordinator Agent -> checked against Human's permission on `agent`.
2. Coordinator Agent reads `/workspace/Docs` -> checked solely against Agent's own `policy_zo_knowledge_read` grant.
3. Coordinator Agent calls `post_slack_alert` Function -> checked against Agent's `zo.function.invoke` grant.
4. `post_slack_alert` Function uses Slack token -> checked against Function's `zo.connection.use_credential` grant + upstream Slack token scopes.

**Default zero-privilege for created Agents:** A new `zo.native` Agent starts with **only two grants** (reading event definitions and subscribing its own sessions to built-in Zo events so it can wake on completion) plus `zo.logs.write` and `zo.contact.*`. Its MCP `tools/list` is dynamically generated from its active grants, keeping prompts small and unpolluted by forbidden tools. (The sole exception is each member's personal **Default Agent**, e.g. `"Erik's agent"`, which is `"visibility": "protected"` and acts with that human's live grants.)

### 3.3 Four-Condition Cedar Gate, `forbid` Policies & `protected` Resources

For any call to be permitted, all four conditions must hold simultaneously:
1. At least one matching `permit` grant at target scope.
2. **Zero matching Cedar `forbid` rules** (e.g. `@id("only_ops_deploys") forbid(principal in ?principal, action == Zo::Action::"zo.function.invoke@v1", resource in ?resource) unless { principal in Zo::Group::"<ops-id>" };`).
3. Every principal boundary and credential boundary satisfied.
4. If the resource was created with `"visibility": "protected"`, the caller must be its personal owner or hold an explicit grant issued by that owner — **even Workspace Owners (`Full access`) cannot read or override another member's `protected` resource** (used for personal OAuth logins, private `/private/users/<you>` folders, saved browser cookies, and **blind benchmark holdout sets**).

For high-risk human-in-the-loop gates, Zo also exposes first-class **Approval Profiles & Access Requests** (`zo.approval_profile.*`, `zo.access_request.{create,review,resume,cancel}`), letting a denied/gated operation pause for named reviewer sign-off and replay once with fresh authorization and recorded approval evidence.

---

## 4. Complete Catalog of Zo Cloud's 17 Service Families (`272` Published `v1` Actions · `31` Resources)

*(For exact wire schemas, OAuth/CIMD flows, MCP `2025-11-25`/`2026-07-28` projection, `zo.access_request.resume`, `zo.model.decide`, and all `18` admission quota keys, see [06 — Wire Protocols, OAuth/CIMD, MCP, Approvals, Decisions & SDK Contracts](./06-wire-protocols-oauth-mcp-sdk-and-contracts.md).)*

| # | Service Family | Key Actions (`v1`) | Architectural Highlights & Limits |
| --- | --- | --- | --- |
| **1** | **Workspaces & Quotas** | `zo.workspace.{get,list_resources,member.*,invitation.*}`, `zo.quota.{list,get}` | Multi-workspace membership; delegatable `policy_zo_quota_read` (independent of financial billing read) exposes live admission headroom including pending GPU/upload reservations. |
| **2** | **Identities, Cedar & Approvals** | `zo.service_account.*`, `zo.credential.*`, `zo.group.*`, `zo.role.*`, `zo.policy.*`, `zo.grant.*`, `zo.approval_profile.*`, `zo.access_request.*` | Built-in `Read-only`, `Builder`, and `Full access` roles + custom Cedar policies; `zo.grant.create_own` attenuates/delegates held permissions without owner intervention. |
| **3** | **Cloud Agents & ACP Sessions** | `zo.agent.{create,send,cancel,update,delete,set_mcp_connections}`, `zo.agent_session.{get,list,list_workspace,history,fork,waiting.*}`, `zo.message.get` | `zo.agent_session.history` returns **ACP updates**; `zo.agent_session.fork` branches from any completed reply; `waiting.{list,move,remove}` reorders queued messages (`Up now` / `Up next`) with CAS `expected_revision`; SSE live streaming. |
| **4** | **Serverless Functions** | `zo.function.{create,upload_source,complete_source,publish_contract,build,deploy,activate,invoke,get_run,cancel_run}` | Immutable pipeline (`Source <= 100 MiB` -> `Contract JSON Schema` -> `Build` -> `Deployment` -> `Active`). Direct sync return (`<= 60s`) or async background `run_id` (`<= 1,740s`). Supports both RPC `invoke` and ASGI/`fetch` `http` entrypoints. |
| **5** | **Durable Workflows** | `zo.workflow.{create,publish,activate,invoke,get_run,list_runs,cancel_run,revision.get}` | Validated JSON DAG (`1–100` steps): `call.function`, `for_each` (`<= 1,700` items, `max_parallel` `1–20`), `parallel` (`1–10` branches), `wait` on events (`<= 1 yr`, zero compute fee), and `call.agent` (with `output_schema`). Smart retry skips deterministic errors (`permission_denied`, `insufficient_credit`, `invalid_input`). |
| **6** | **Events & Subscriptions** | `zo.event.{create,dispatch,get,list,update,delete}`, `zo.subscription.{create,get,list,update,delete}` | Workspace publisher namespaces (`acme.*`) + built-in `zo.events.*`; `64 KiB` envelopes with 30-day `idempotency_key` dedupe; up to `10,000` in-flight deliveries/workspace. Subscriptions filter via 4-level predicates (`eq`, `in`, `exists`, `all`, `any`) and route to `function`, `workflow`, or `agent` (`new`, `fixed`, or `per_conversation` session policies). |
| **7** | **Schedules** | `zo.schedule.{create,get,list,update,delete}` | Pure iCalendar `RRULE` + IANA timezone clocks that emit `zo.events.schedule.due@v1` (plus `delayed` `>5m` and `missed` telemetry events) and preview the next 5 firing timestamps on creation. |
| **8** | **Hybrid Machines & Snapshots** | `zo.machine.{create,exec,read_bytes,write_bytes,apply_patch,list_files,stop,resume,snapshot,destroy,approve_enrollment,system_info}`, `zo.machine_image.*` | Three machine kinds under one API: (1) **Managed Cloud VMs/GPUs** (`idle_stop_enabled`, `auto_wake`, `max_run_seconds`, rootfs `snapshot`, digest-pinned registry `import`), (2) **Enrolled External Macs/Linux** (`zo machine enroll` 8-char code -> LaunchAgent/LaunchDaemon/`systemd --user` with 180-day sliding credential), (3) legacy **Zo Hosts** (`kind: "zo_host"`). `apply_patch` performs atomic exact-string edits (`<= 128 KiB` patch on `<= 4 MiB` UTF-8 files). |
| **9** | **Connections & Outbound Proxy** | `zo.connection.{create,authorize,update,disconnect,delete,register_resource,slack.*,mcp.*}`, `zo.connection_definition.*`, `zo.oauth_app.*` | Vault-sealed API keys, custom YAML connection manifests, BYO GitHub App expiring tokens, Slack `/slackauthticket` service tokens, and remote MCP server proxying (`zo.connection.mcp.call_tool` marks responses untrusted). Delivers secrets via Function `context.credentials`, VM env vars, or **VM-external `outbound_network_policies` HTTPS header injection**. |
| **10** | **Workspace Knowledge & Search** | `zo.file.{create,prepare_create,bulk_create,read,update,list_versions,read_version,restore_version,lease_version,add_artifact,delete,purge}`, `zo.folder.*`, `zo.kb.{list,search,info,setup,update_retention}`, `zo.trash.list` | Versioned cloud filesystem (`<= 5 GiB` blobs, permanent IDs, version leases to prevent GC during extraction, derived transcript/text artifacts). `zo.kb.search` runs unified ACL-filtered **hybrid (embedding + keyword + rerank)** search across files, tasks, and workspace resources in one call. |
| **11** | **Serverless Databases** | `zo.database.{create,describe,query,execute,migrate,update,delete,list_configurations}` | Isolated Neon Postgres `18` per DB. Separate Cedar policies map to distinct Postgres roles: `query` (read-only), `execute` (`1–100` DML statements in 1 tx), and `migrate` (`1–1,000` DDL statements in 1 tx). `describe` returns full schema + SQL `COMMENT ON` metadata for agents. |
| **12** | **Websites & Routes** | `zo.website.{create,get,list,update,delete}`, `zo.website_route.{create,publish,unpublish,update,delete,list}` | Publishes `<slug>-<workspace>.zo.site` or custom domains. Path-prefix routes target an HTTP `Function` (`1,000 req/min/route`), a `Machine` port (HTTP + WebSocket, auto-waking stopped VMs), or static `Knowledge` files/folders. Auth modes: `authenticated` (default Zo OAuth + Cedar check), `access_code` (30-day `__Host-` cookie), or `public`. |
| **13** | **Cloud Browsers & Profiles** | `zo.browser.{create,command,read,live_view,close,get,list}`, `zo.browser_profile.*` | Steel Chromium sessions with `1–50` batched commands (`navigate`, `click`, `fill`, `wait`, `tab`) over element refs (`e2`, `e4`), Markdown + Knowledge JPEG capture, `live_view` human interactive MFA/login URL, and vault-sealed `browser_profile` cookie persistence (single-writer lock `profile_in_use`). |
| **14** | **Stateless Model Gateway** | `zo.model.{list,generate_text,decide,embed,rerank,generate_image,generate_speech,generate_music,generate_video,transcribe,get_run,cancel_run}` | Multi-provider model inference billed to workspace USD credit at provider list price (returning exact `charge.usd` per call). Notably includes **`zo.model.decide`** — a first-class native decision-model action evaluating typed `boolean`, `choice`, `score`, and `box` questions! |
| **15** | **Tasks & Tags** | `zo.task.{create,get,list,update,delete,comment.*,blocker.*}`, `zo.tag.{assign,unassign,items,of,list,rename,delete}` | Shared human/agent issue tracker (`#42` / `tsk_…`) with `backlog | ready | in_progress | failed | done | cancelled`, parent/subtasks, dependency `blockers` (auto-blocking until resolved), Markdown comments, and emitted `task.{assigned,commented,status_changed}` events. |
| **16** | **Logs & Traces** | `zo.logs.{query,get_trace,query_aggregate,write}` | 90-day metadata-only span store across Website, Function, Workflow, Agent, Model, Tool, Compaction (`zo.agent.compaction`), Event, and Connection hops. Supports nested `parent_span_id` trace reconstruction (`get_trace`), custom attribute logging (`zo.logs.write`), and time-bucketed quantiles (`p95`, error rates, token sums via `query_aggregate`). Priced at `$1 / 1M` spans. |
| **17** | **Billing & Feedback** | `zo.billing.{get_credit_balance,summarize_usage,list_usage_entries,list_rates}`, `zo.contact.{create_support_ticket,send_feedback}` | Programmatic spend introspection (grouped by `product`, `model_id`, `resource_id`, `agent_session_id` over 366-day windows) + reactive `credit_low`, `credit_exhausted`, and `credit_topped_up` events. |

---

## 5. Plans, Quotas & Monetization Model (`2026-12-07`)

Zo monetizes via workspace seat/capacity tiers plus usage-based USD credits (Metronome):

| Plan | Base Price | Included Credit | Members | Concurrent Cloud Compute Ceiling | GPUs | Knowledge / Machine Disk | Usage Markup |
| --- | ---: | --- | --- | --- | ---: | --- | --- |
| **Hobby** | `$0 / mo` | `$20` once | `1` | `3` machines sharing `8 vCPU / 32 GiB` (`<= 4 vCPU / 16 GiB` each) | `1` | `100 GiB` / `300 GiB` | **Models at `1.0x` list; Machine compute & disk at `2.5x` list** |
| **Pro** | `$30 / mo` | `$20 / mo` | `<= 15` | `32` machines sharing `32 vCPU / 128 GiB` (`<= 16 vCPU / 32 GiB` each) | `8` | `500 GiB` / `3,200 GiB` | **`1.0x` published list price** |
| **Team** | `$500 / mo` | `$20 / mo` | Unlimited | `1,024` machines sharing `1,024 vCPU / 32 TiB` (`<= 32 vCPU / 128 GiB` each) | `32` | Unlimited / `100 TiB` | **`1.0x` published list price** + Priority support |
| **Enterprise** | Custom | Custom | Unlimited | Custom contract ceilings | Custom | Custom | Custom contract rates |

*(Note how Hobby deters free-tier crypto/compute abuse by pricing VM compute/storage at `2.5x` list while keeping Pro at `$30/mo` with `$20/mo` included credit — effectively `$10/mo` net platform fee for 15-person teams at `1.0x` passthrough rates.)*

---

## 6. Zo's 26-Pattern Composable System Language (`/docs/patterns`)

Zo's documentation pairs its low-level API with **26 normative architecture patterns** grouped into six categories — directly mirroring how Zo built its own 20 internal systems (`EX 05`):

1. **End-to-End Systems (8):** `Cloud coding agent`, `Software factory`, `Security audit swarm`, `Creative studio`, `Auto Research`, `Self-maintaining documentation`, `Support desk`, `Data science team`.
2. **Bringing Work In & Out (4):** `Incoming webhook` (HMAC verify on public Website Function -> deduplicated `zo.event.dispatch`), `Threaded chat bridge` (Postgres thread-to-`agent_session` map + delivery receipts), `Scoped tool` (Function or VM outbound proxy wrapping sealed Connection), `Shared workspace across tools` (local IDE MCP + CI + cloud Agents under separate principals).
3. **Splitting & Running Work (4):** `Split and collect` (`for_each` / worker pool), `Background queue` (Postgres lease table + Schedule tick that self-pauses when empty), `Adaptive compute` (pick VM/GPU tier after planning + quota headroom fallback + OOM resize), `Recorded browser replay` (Agent solves browser flow once -> deterministic Function replays steps, falling back to Agent only on DOM drift).
4. **Checking & Improving (4):** `Independent reviewer` (fresh read-only second Agent grades diffs/drafts cold), `Blind-scored trials` (parallel candidate wave scored by isolated Evaluator Function holding exclusive read grant on a `protected` holdout set), `Critique and revise` (fresh-eye critic + locked prior decisions), `Living playbook` (periodic consolidator rewrites a bounded handbook in place rather than appending logs).
5. **Keeping People in Charge (3):** `Lead Agent` (conversational front door orchestrating Workflows/Tasks), `Human handoff` (Agent opens assigned Task on ambiguity and wakes via `task.commented` subscription when answered), `Live review page` (authenticated Website backed by Postgres + Knowledge serving dashboards at zero VM wake cost).
6. **Staying Bounded & Safe (3):** `Pace layers` (6-speed authority stratification from fast sandbox trials down to immutable verifiers), `Automatic cutoff` (zero-LLM guard Function halting schedules/machines on `credit_low`, spend cap, or 3 consecutive failures), `Failure triage` (read-only Agent subscribed to `run_finished` error events diagnosing against runbooks into Tasks).
