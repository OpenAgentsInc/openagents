# 06 — Deep Wire Protocols, OAuth/CIMD, MCP, Approvals, Decisions & SDK Contracts

Audited **2026-12-07** from a complete wire-level pass across Zo Cloud's `462`-section / `3.78 MB` documentation export (`https://www.zo.computer/docs/llms-full.txt`), covering all **`272` published `v1` actions**, **`31` resource schemas**, **`19` raw HTTP/OAuth/MCP routes**, and **`26` multi-resource system patterns**, cross-checked directly against canonical `OpenAgentsInc/openagents` (`apps/web/src/mcp/`, `apps/web/src/server/`, `packages/effect-acp/`, `apps/cli/`, and `runtime/`).

---

## 1. Action Catalog Anatomy, `view` vs. `read` Redaction & HTTP `/invoke` Mechanics

### 1.1 Complete Surface Inventory (`272` Actions · `31` Resources · `40` Namespaces)

Every Zo Cloud capability is published as a JSON-Schema-pinned action contract (`sha256` `digest`, `target`, `additional_checks`, `effect`, `result_kind`, `error_codes`):

| Action Namespace | Actions | Primary Capabilities |
| --- | ---: | --- |
| `zo.file.*` / `zo.folder.*` / `zo.kb.*` / `zo.trash.*` | `32` | Versioned files (`21`), folder ACLs & search exclusion (`5`), hybrid Knowledge search/retention (`5`), Trash (`1`) |
| `zo.function.*` | `17` | Source upload, contract publish, build, deploy, activate, sync/async invoke, run inspect/cancel |
| `zo.machine.*` / `zo.machine_image.*` | `21` | Managed CPU/GPU VMs & enrolled hosts (`16`: `exec`, `apply_patch`, `{read,write}_bytes`, `snapshot`, `approve_enrollment`), images (`5`) |
| `zo.connection.*` / `zo.connection_definition.*` / `zo.oauth_app.*` | `22` | Sealed credentials, Slack `/slackauthticket`, outbound remote MCP client (`zo.connection.mcp.*`), custom YAML definitions, BYO OAuth apps |
| `zo.agent.*` / `zo.agent_session.*` / `zo.message.*` | `19` | Cloud Agents (`10`), ACP sessions/history/fork/`waiting.{list,move,remove}` (`8`), message status (`1`) |
| `zo.policy.*` / `zo.grant.*` / `zo.role.*` / `zo.group.*` | `25` | Cedar policies (`5`), grants & `create_own` delegation (`7`), roles (`5`), groups (`8`) |
| `zo.approval_profile.*` / `zo.access_request.*` | `10` | Reviewer threshold profiles (`5`) and stored-operation approval pause/review/resume (`5`) |
| `zo.service_account.*` / `zo.credential.*` / `zo.sign_in.*` | `11` | Workload identities (`4`), rotatable/boundary-scoped API credentials (`6`), OAuth sign-in inspection (`1`) |
| `zo.model.*` | `13` | `list`, `generate_text`, **`decide`**, `embed`, `rerank`, `generate_{image,speech,music,video}`, `transcribe`, `{list,get,cancel}_run` |
| `zo.workflow.*` / `zo.event.*` / `zo.subscription.*` / `zo.schedule.*` | `28` | Durable DAGs (`12`), custom/system events (`6`), filtered subscriptions (`5`), `RRULE` schedules (`5`) |
| `zo.task.*` / `zo.tag.*` | `18` | Dependency-blocked issue tracker + comments (`11`), cross-resource atomic tags (`7`) |
| `zo.website.*` / `zo.website_route.*` | `12` | `<slug>-<wsp>.zo.site` + custom domains (`5`), path-prefix Function/Machine/KB routes (`7`) |
| `zo.browser.*` / `zo.browser_profile.*` / `zo.web.*` | `14` | Steel Chromium sessions (`7`), single-writer cookie profiles (`5`), Exa web search & fetch (`2`) |
| `zo.database.*` | `10` | Isolated Neon Postgres `18` lifecycle, `describe`, `query`, `execute`, `migrate`, shapes |
| `zo.workspace.*` / `zo.quota.*` / `zo.billing.*` / `zo.logs.*` / `zo.contact.*` | `20` | Workspace members/invites/resources (`8`), admission quotas (`2`), Metronome billing (`4`), 90d OTel spans (`4`), support/feedback (`2`) |

### 1.2 Seven-Level Effect Taxonomy & Row-Level `view` vs. `read` Redaction

Every action contract declares one of seven authorization effects:
`view` -> `read` -> `use` -> `write` -> `create` -> `manage` -> `grant`.

As of Zo's `2026-11-23` contract update, `zo.agent.list`, `zo.database.list`, `zo.machine.list`, and `zo.schedule.list` authorize rows using `view` (list visibility) rather than full `read`, tagging every returned row with `access: "read" | "view"`:
- **`access: "read"`** (caller also holds `get`): returns the complete resource object.
- **`access: "view"`** (caller holds list `view` only): returns identity metadata (`id`, `display_name`, `visibility`, `state`) while redacting sensitive operational fields to `null` (`configuration`, `agentCapabilities`, and `upload_url` on Agents; `postgres` and `storage` on Databases; `properties`, `booted`, and `allow_auto_wake` on Machines; `rrule`, `start_at`, `timezone`, and `data` on Schedules).

### 1.3 Cacheable `GET` Invocations, Error `outcome` Tri-State & Self-Diagnosing `403`s

1. **Cacheable `GET /invoke` for Pure Reads:** Any action whose catalog entry marks `idempotency: "no_side_effects"` can be called via `GET /zo-system-api/v1/invoke/<workspace_id>/v<version>/<action>?input=<url-json>&query=<url-json>` (total URL `<= 8,192 B`), returning `ETag` and `Cache-Control: private` so dashboards and edge clients revalidate with `If-None-Match` -> `304 Not Modified`.
2. **Error `outcome` Tri-State & Split Idempotency:** Failed calls return `{ request_id, error: { code, message, details: { outcome: "not_started" | "unknown", ... } } }`:
   - `outcome: "not_started"` guarantees zero state change occurred (safe to retry immediately on transient status codes).
   - `outcome: "unknown"` indicates execution may have started before a timeout or upstream drop. Zo splits replay keys deliberately:
     - **`options.idempotency_key`:** Deduplicates `zo.function.invoke`, `zo.workflow.invoke`, and background/media `zo.model.*` runs.
     - **`input.idempotency_key`:** Deduplicates `zo.event.dispatch` (`30` days) and Knowledge file creates.
     - **Intentionally non-idempotent creates:** `zo.machine.create`, `zo.database.create`, and `zo.agent_session.fork` do **not** deduplicate (list resources before retrying `unknown`), while `zo.agent.send` uses `input.client_id` echoed in session history/waiting lists for optimistic UI correlation.
3. **Self-Diagnosing `grant_required` Policy Hints:** When a call fails with `permission_denied` (`reason: "grant_required"`), `error.details.policy_ids` lists the exact built-in policies (e.g., `["policy_zo_database_query"]`) that would satisfy the call — **and omits `policy_ids` whenever a Cedar `forbid` rule or credential `boundary` blocks the action**, preventing callers from requesting grants that still would not work.

---

## 2. OAuth 2.1, CIMD (Zero DCR), Multi-Workspace Consent & Machine Enrollment

Zo splits authentication across `https://auth.zo.computer` (authorization server) and `https://api.zo.computer` (resource server):

| Endpoint | Spec / Role | Wire Behavior |
| --- | --- | --- |
| `GET https://api.zo.computer/.well-known/oauth-protected-resource/zo-system-api` | **RFC 9728** Protected Resource Metadata | Advertises `resource: "https://api.zo.computer/zo-system-api"`, `authorization_servers: ["https://auth.zo.computer"]`, `bearer_methods_supported: ["header"]`. Referenced in `WWW-Authenticate` on both `401 unauthenticated` and `403 insufficient_scope` (unauthorized workspace). |
| `GET https://auth.zo.computer/.well-known/oauth-authorization-server` (and `/zo-system-api`) | **RFC 8414** AS Metadata | Advertises `code_challenge_methods_supported: ["S256"]`, `authorization_response_iss_parameter_supported: true` (**RFC 9207**), `id_token_signing_alg_values_supported: ["ES256"]`, `client_id_metadata_document_supported: true`, and **no DCR endpoint**. |
| `POST https://auth.zo.computer/zo-system-api/oauth/authorize` | Multi-Workspace + Per-Workspace Identity Consent | Approves `workspaces=[{"workspace_id":"wsp_a"},{"workspace_id":"wsp_b","service_account_id":"sa_ci"}]` (`1–10` distinct workspaces). Single-use `code` expires in `60s` and redirects with `iss`. |
| `POST https://auth.zo.computer/zo-system-api/oauth/device_authorization` | **RFC 8628** CLI Login & Connected Machine Enrollment | Issues 8-letter `HXRT-KMWP` `user_code` (`expires_in: 600`, `interval: 2`), displaying requester IP/city/country on `cloud.zo.computer/auth/device/<flow>`. |
| `POST https://auth.zo.computer/zo-system-api/oauth/token` | Token Exchange (`<= 300s` access tokens) | Rejects `Authorization` headers (credentials in form body only). Supports `authorization_code`, `refresh_token`, `client_credentials`, `device_code`, and `urn:ietf:params:oauth:grant-type:jwt-bearer` (enrolled machine keys). |
| `POST https://auth.zo.computer/zo-system-api/oauth/revoke` | **RFC 7009** Session Revocation | Public clients revoke `refresh_token` with `client_id` alone (`none` auth), immediately invalidating live child access tokens across all workspaces covered by that sign-in (use `zo.credential.revoke` to detach just one workspace). |

### Key OAuth & Enrollment Nuances vs. OpenAgents

1. **Client ID Metadata Documents (CIMD) Replace DCR:** Hosted MCP/OAuth apps never register dynamically; their `client_id` (`<= 2,048` chars) is an `https://` URL hosting `{ client_id, client_name, redirect_uris, grant_types }`, which Zo fetches at login start and **re-fetches at human approval time** to fail closed if `grant_types` or `redirect_uris` changed.
2. **Per-Workspace Service-Account Delegation at Sign-In:** During browser or device OAuth consent, a user selects `1..10` workspaces and chooses **per workspace** whether the client acts as `you` (live member permissions) or as a bounded `service_account` (requiring `zo.credential.create` on that service account). The resulting `access_token` (`<= 300s`) is workspace-agnostic; `Zo-Workspace-Id` selects the workspace per request, while the `ES256` `id_token` still identifies the underlying human (`sub`, `name`, `email`).
3. **Refresh & Device-Poll Replay Grace Windows:** Refresh tokens rotate on every use, **except** retries within **`60 seconds`** of the first refresh return the same replacement token *while that replacement remains unused* (preventing dropped-response lockouts); replaying a superseded token after `60s` or after the replacement was used revokes the entire sign-in. Similarly, `device_code` polling has a **`30-second`** idempotent window after first success.
4. **Two-Phase Connected Machine Enrollment (`zo machine enroll`):** Passing `workspace` + `machine_name` to `/oauth/device_authorization` (restricted to `https://www.zo.computer/oauth/zo-cli-client-metadata.json`) starts a machine enrollment that **cannot** be approved via the normal `/oauth/device` web form (`decision=approve` returns `access_denied`). Instead, a principal with machine-creation authority calls `zo.machine.approve_enrollment`, minting dedicated machine tokens whose `refresh_token` renews enrollment for a sliding **`180 days`**.
5. **Contrast with OpenAgents (`apps/web/src/mcp/OAuthServer.ts` & `OAuthExtensions.ts`):**
   - **Where OpenAgents is ahead:** OpenAgents already ships **RFC 9728** (`/.well-known/oauth-protected-resource/mcp`), **CIMD** (`/.well-known/oauth-client.json`), **RFC 8707** audience-bound `oa_mcp1` tokens, and goes further than Zo with **RFC 9449 DPoP** sender-constrained proofs (`dpop+jwt` + `use_dpop_nonce`), **RFC 7523 `private_key_jwt`**, and **RFC 8693 Enterprise-Managed Authorization (`ID-JAG`)**.
   - **What OpenAgents should adopt:** Multi-workspace + per-workspace `service_account` selection during OAuth consent, the `60s` unused-replacement refresh grace window, and `approve_enrollment`-gated device flows unifying `openagents-host` (`apps/daemon/`) with CLI device auth.

---

## 3. Inbound MCP (`2025-11-25` & `2026-07-28`) & Outbound MCP Proxy (`zo.connection.mcp.*`)

### 3.1 Inbound Workspace MCP (`POST /zo-system-api/v1/mcp?catalog=scoped`)

- **Protocol Versions:** Negotiates `2024-11-05`, `2025-03-26`, `2025-06-18`, and `2025-11-25` via `initialize` + `notifications/initialized` (`202`), **and already supports stateless `2026-07-28` (`server/discover` without `initialize`, passing `ClientCapabilities` per request in `_meta`)**.
- **Grant-Scoped Tool Projection (`?catalog=scoped`):** Projects only actions in the caller's live Cedar discovery view (`zo.workspace.get` -> `zo--workspace--get`), wrapping `{ input, options }` and attaching `_meta: { "zo/action", "zo/version", "zo/effect", "zo/view_revision" }` (`tools/list` is unpaginated; passing a non-empty `cursor` returns `-32602`).
- **Unpinned Multi-Workspace Schema Merging:** When a browser OAuth client (Claude, ChatGPT, Claude Code, Codex) connects without `?workspace_id=`, `tools/list` merges visible tools across all authorized workspaces and injects a required top-level `workspace_id` enum into every action tool's `inputSchema` (returning `-32603 catalog_too_large` if the union exceeds response bounds).
- **Self-Served Documentation (`read_zo_docs` + `initialize.instructions`):** Every MCP connection injects a grant-free `read_zo_docs` tool (`uri="zo-docs:///index.md"`, `uri="zo-docs:///patterns.md"`, `query="..."`) plus dynamic `initialize.instructions` naming the active `workspace_id`s and instructing models to inspect workspace state (`zo--kb--search`, `zo--kb--list`, `zo--workspace--list_resources`) before creating duplicates.
- **Deliberate Omissions vs. OpenAgents (`ControlPlaneServer.ts`):** Zo exposes `tools` and static doc `resources` only — no MCP Apps, MCP Tasks, resource subscriptions, prompts, sampling, or elicitation. OpenAgents' `ControlPlaneServer.ts` already implements **MCP Apps (`ext/Apps.ts`), MCP Tasks (`ext/Tasks.ts`), MCP Events (`ext/Events.ts`), Elicitation (`ext/Elicitation.ts`), parameterized Resource Templates, and SEP-2640 Agent Skills (`skill://openagents/control-plane/SKILL.md`)**.

### 3.2 Outbound Remote MCP Client Proxy (`zo.connection.mcp.*`)

Workspaces can also connect *outward* to external HTTPS MCP servers (`zo.connection.mcp.{create,configure,get,list_tools,call_tool,register_client}`) as sealed `connection` resources:
- Supports `credential: "none" | "bearer" | "oauth" | "client_credentials"` plus up to `8` custom header slots (`header:<lowercase-name>`).
- `zo.connection.mcp.call_tool` validates `arguments` against the remote tool's cached JSON Schema **before** sending over the network, blocks server-initiated callbacks (`status: "not_supported"`, `reason: "sampling" | "elicitation" | "server_request" | "task" | "result_type"`), returns a 6-way discriminated union (`complete | rejected | not_supported | unavailable | protocol_error | unknown`), and explicitly marks remote MCP outputs untrusted against prompt injection.

---

## 4. Stored-Operation Approval Replay (`zo.approval_profile.*` & `zo.access_request.*`)

Unlike ad-hoc chat confirmations, Zo builds human-in-the-loop sign-off directly into the Cedar policy & invocation engine:

```mermaid
sequenceDiagram
    participant C as Caller Credential (Agent / SA)
    participant API as Zo /v1/invoke + Cedar
    participant R as Eligible Reviewers (1..N)
    C->>API: POST /v1/invoke (action covered by policy w/ approval_profile_ids)
    API-->>C: 403 approval_required { details: { outcome: "not_started", reference: "<evaluation_id>" } }
    C->>API: zo.access_request.create({ workspace_id, evaluation_id })
    API-->>C: { request_ids: ["req_1", ...] } (state: "pending")
    R->>API: zo.access_request.review({ request_id, decision: "approve" | "deny" })
    API-->>R: { state: "approved" } (immutable k-of-n threshold met)
    C->>API: zo.access_request.resume({ request_ids })
    Note over API: Re-evaluates live Cedar grants + current resource state;\nconsumes approvals once ("consumed")
    API-->>C: Original InvocationSuccess { request_id, action, options, result }
```

- **Profile Controls (`zo.approval_profile.create`):** `reviewers` (`1..100` principals), `approvals_required` (`1..100`), `reject_on_any_deny` (default `true`), `allow_self_review` (default `false`), and `ttl_seconds` (`60..604,800`, default `3,600`).
- **Strict Credential Binding & Fresh Re-Authorization:** `create`, `get`, `cancel`, and `resume` must be called with the **exact credential** that triggered `evaluation_id` (even another token for the same user is rejected), `request_ids` caps at `8` concurrent profile gates per operation, and `resume` **never freezes stale permissions** — if a `forbid` was added or the grant was revoked while reviewers voted, `resume` still fails closed.
- **OpenAgents Takeaway:** Generalize OpenAgents' connector-specific HMAC approval tokens (`ConsumerOAuthService.ts`) and human `[ASK]` cards (`InteractionService.ts`) so any `#authority` / `ProGovernanceService` capability gate can emit an `evaluation_id` paused in `InteractionService` and replay once via `openagents.access_request.resume`.

---

## 5. Single-Pass Calibrated Decisions (`zo.model.decide`) vs. `@coax/systemone`

`zo.model.decide` evaluates a map of typed questions against one shared multimodal `state` in **a single forward pass** using **`typesafe-ai/jev-1.14.0`** (rather than free-form LLM JSON generation):

- **Shared `state`:** Ordered array of `{ type: "text", text }`, `{ type: "json", value }`, and `{ type: "file", file_id | data, media_type }` parts (pre-checked against `limits.min_image_dimension` before billing).
- **Typed `questions` Map (`<= 128`-char keys, `max_result_nodes: 8,500`):**
  - `boolean` -> returns `{ type: "boolean", probability: 0.99 }`.
  - `choice` (`criteria` map of `<= 128` labeled options) -> returns `{ type: "choice", choice: "billing", probabilities: { billing: 0.93, support: 0.07 } }`.
  - `score` (`criteria` ordered rubric levels `0..K-1`) -> returns calibrated expected value `{ type: "score", score: 1.99, probabilities: { "0": 0, "1": 0.01, "2": 0.99 } }`.
  - `box` -> returns normalized `[x_min, y_min, x_max, y_max]` object bounding boxes.
- **Per-Question Refusal Isolation & Validation:** If the model declines one question, only that key returns `{"type": "refusal"}` on HTTP `200` while sibling answers succeed. Zo validates every probability simplex, score mean, and bounding box before returning (`provider_failure` / `invalid_decision_response` on malformed upstream math), and exposes `provider_options` (`typesafe_ai.long_context`, `openai.prompt_cache_key`, `openai.safety_identifier`).
- **OpenAgents Mapping:** OpenAgents already owns `@coax/systemone` + `vendor/psionic` in-house; exposing this exact multi-question single-pass `openagents.model.decide` schema over `SystemOne` / Gemini 4 Neon gives workflows calibrated probabilities at sub-cent cost (`$0.000018` in Zo's 3-question example) without third-party TypeSafe AI lock-in.

---

## 6. Agent ACP History, `waiting.*` Queue Fencing & Session Forking

Zo's cloud agent runtime (`zo.native`) standardizes on [Agent Client Protocol (ACP)](https://agentclientprotocol.com) `session/update` items extended under `_meta.zo`:

1. **`768 KiB` Page-Safe `zo.agent_session.history`:** Returns newest-first rows (`input`, `response`, `tool_results`, `turn_ended`). Pages stop early with `next_cursor` before exceeding `768 KiB` so giant tool outputs never break pagination; a single oversized row truncates its longest strings with `[truncated: too large for one history page]`, replaces object/array `rawInput` or event `data` if needed, and sets `_meta.zo.omittedUpdates` on the last kept update so callers never mistake a truncated tool round for complete.
2. ** Provenance & Delivery Metadata:** `agent_session` records immutable `started_by` (direct sender or event subscription principal) and `initiated_by` (original upstream human when an Agent messaged another Agent). Message inputs carry `_meta.zo.{sender, deliveredAt, deliveryPriority, clientId, joinedTurn}` (`joinedTurn: true` when a `steer` message merged into an active turn); event inputs carry `sender: null` + `_meta.zo.event` (`id`, `type`, `time`, `subject`, `data`, `subscription_id`).
3. **CAS-Fenced Waiting Queue (`zo.agent_session.waiting.{list,move,remove}`):** Splits unapplied messages into `up_now` (`priority: "steer"`, default) and `up_next` (`priority: "queue"`), omitting bodies for fast metadata reads. `move` (`up | down | top`, where `top` promotes `queue` -> `up_now` slot 1) and `remove` (`outcome: "cancelled", outcome_reason: "removed"`) require `expected_waiting_revision` CAS; callers with session `Use` can reorder/cancel their own messages, while editing another author's queued message requires Agent `Edit`/`Full`.
4. **Immutable Reply-Point Branching (`zo.agent_session.fork`):** Branches an independent idle session from any completed reply `(source_session_id, reply_seq, reply_message_id)`, copying context through that turn and recording `forked_from` (refusing running, failed, interrupted, or tool-call rows with `conflict`).
5. **Live SSE & Uploads:** `GET /zo-system-api/v1/agent-sessions/<id>/stream` streams `row`, `output`, `compaction`, and `turn` SSE events resumable via `Last-Event-ID`; `POST /zo-system-api/v1/agents/<id>/uploads` (`<= 20 MiB`) writes attachments into Knowledge `/agents/<agent>/<session>` referenced via ACP `resource_link`.
6. **4-Layer Prompt & Skill Re-Validation:** `system_prompt` (`<= 50k` chars) + `instructions_file` (`<= 128 KiB` & `<= 50k` chars) + `<= 8` `context_files` + `<= 32` `skill_files` (`<= 128 KiB` each, `name` `[a-z0-9-]+` `<= 64` chars, `description` `<= 1,024` chars). Naming a file in `zo.agent.create` grants the Agent **zero** read rights — the Agent re-reads configured files through **its own grants** at session start and before every turn, surfacing broken grants in `configuration_errors`.

---

## 7. Complete Sub-Processor Stack, Runtime Contracts & Platform Ceilings

### 7.1 Complete Disclosed Third-Party Sub-Processor Map (`/docs/guide/data-ownership.md`)

Deep inspection of `Data ownership`, `Models`, `Web`, and `Knowledge` reveals five additional providers beyond Modal/GCP/Neon/Steel/Cedar/Logfire/Metronome:

| Capability | Disclosed Sub-Processor | Exact Data-Flow & Retention Behavior |
| --- | --- | --- |
| **Agent Turns & `zo.model.*` Routing** | **Vercel AI Gateway** | Routes text, structured output, embedding, rerank (e.g. `voyage/rerank-3` at `$0.05 / 1M` tokens), image, speech, music, and video calls to upstream model providers. |
| **Knowledge Hybrid Search (`zo.kb.search`)** | **Turbopuffer** + **Vercel AI Gateway** | Indexes eligible Knowledge files in **Turbopuffer** (`protected` folders default to `excluded`; controllable via `zo.folder.update_search_policy`) and reranks via Vercel AI Gateway. |
| **Audio Transcription (`zo.model.transcribe`)** | **AssemblyAI** | Sends audio directly to AssemblyAI and **deletes AssemblyAI's copy immediately upon completion or cancellation**. |
| **Native Decisions (`zo.model.decide`)** | **TypeSafe AI** (`typesafe-ai/jev-1.14.0`) | Evaluates single-pass calibrated `boolean`, `choice`, `score`, and `box` distributions. |
| **Web Search & Fetch (`zo.web.*`)** | **Exa** | `zo.web.search` (`$0.007` for `<= 10` results + `$0.001`/extra up to `100`) and `zo.web.fetch` (`$0.001` per `ok` URL, up to `10` URLs/call). |
| **Cloud Browsers (`zo.browser.*`)** | **Steel** | **Privacy caveat:** Steel retains session screen-recording videos and visited URLs with **no deletion API** even after `zo.browser.close` / `zo.browser_profile.delete` erases cookies. |

### 7.2 Deep Runtime, Storage, Database, Edge & SDK/CLI Contracts

- **Machines & Outbound Egress Proxy:** `1 vCPU` = half a physical core (quarter-core reserved, burst to full allocation; RAM fully reserved); CPU `idle_timeout_seconds` defaults to `900s` (`300s` on GPUs); starting a machine requires a **5-minute credit reserve**; destroyed root disks remain operator-recoverable for `30 days`. `outbound_network_policies` rules (`{ credential, slot, hosts, location: { type: "header", name }, format: "bearer" | "basic" | "raw", username? }`) inject and auto-refresh OAuth/API headers over outbound HTTP/1.1 HTTPS outside the VM while guest processes hold dummy placeholders (`GH_TOKEN=zo-proxy-injected`). Inside managed VMs, `ZO_MACHINE_TOKEN_SOCKET` refreshes short-lived workload tokens automatically.
- **Serverless Postgres 18 (`zo.database.*`):** Ships `vector` (`pgvector`), `postgis`, `pg_trgm`, `pgcrypto`, and `citext` pre-allowed across three Postgres roles (`default_read` for `query`, `default_write` for `execute` `1..100` DML statements, `default_admin` for `migrate` `1..1,000` DDL statements). `query` caps at `4,000` rows / `1 MiB` and encodes `numeric`, `bigint`, and `timestamptz` as strings to prevent float/int53 loss (decoded client-side via `decodeDatabaseRows`).
- **Knowledge Leases & Provenance Artifacts:** `zo.file.lease_version` holds a file version against 30-day retention GC for up to **`1,740s` across renewals** (matching the `29m` Function ceiling), while `zo.file.add_artifact` attaches derived OCR/transcripts/summaries stamped with `{ function_id, function_revision, run_id }` provenance. GCS uploads (`prepare_create` / `bulk_create`) enforce `X-Goog-Hash` integrity headers.
- **Websites Edge (`*.zo.site`):** Injects verified `x-zo-visitor-user-id`, `x-zo-visitor-name`, and `x-zo-visitor-email` headers into machine ports; HTTP Functions must return uncompressed `identity` bodies (`gzip` triggers `502`); request spans record `zo.edge_ms`, `zo.ready_ms`, and `zo.handler_ms` plus opt-in `recorded_headers` (e.g. `X-GitHub-Delivery`).
- **SDK (`zo-cloud`) & CLI (`zo`) Ergonomics:**
  - `GET /zo-system-api/v1/catalog/export` drives offline workspace codegen (`npx zo-cloud generate` + `--check` CI drift gate) including custom workspace Functions and Event schemas.
  - `callJson` / `call_json` + `JsonNumber` (`zo-cloud/json`) preserve arbitrary-precision numbers (`> 2^53 - 1`) without IEEE-754 rounding.
  - `zo` CLI standardizes automation exit codes (`0` success, `2` usage/validation, `3` auth `401`, `4` permission/approval `403`, `5` conflict/quota/runtime, `130` `SIGINT`), `--preview` dry-run inspection, `zo auth token --headers` for non-OAuth MCP clients, and built-in `zo docs {index,search,read,list}`.

### 7.3 Generated 18-Key Admission Quota Catalog (`zo.quota.list`) & Hard Platform Limits

`zo.quota.list` exposes `18` typed admission readings (`finite | unlimited | not_configured | unavailable`, computing `headroom` and `overage` across `capacity`, `per_resource_bound`, and `windowed` scopes):
- **Capacity (`11`):** `workspace.members`, `machine.allocated_{machines,vcpus,memory,gpus}`, `machine.concurrent_image_builds`, `machine.retained_{images,storage}`, `knowledge.storage` (`used` + `reserved` upload bytes), `database.count`, `browser.open_browsers`.
- **Per-Resource Bounds (`4`):** `machine.{vcpus,memory}_per_machine`, `machine.image_lineage_depth`, `database.storage_per_database`.
- **Windowed (`3`):** `machine.image_builds_24h` (`trailing_86400_seconds`), `machine.period_spend` (microdollars -> USD, billed + proven unbilled compute), `function.period_spend` (`function_spend_allowance_microusd`).

| Subsystem | Hard Wire / Runtime Limit |
| --- | --- |
| **HTTP / Auth** | Access token `<= 300s`; `POST /invoke` `<= 20 MiB` in / `<= 1 MiB` inline out / `210s` timeout; `GET /invoke` URL `<= 8,192 B`; OAuth consent `1..10` workspaces; refresh replay grace `60s`; device poll grace `30s`; enrolled host renewal `180d`. |
| **Agents** | `system_prompt <= 50k` chars; `instructions_file <= 128 KiB / 50k` chars; `<= 8` `context_files`; `<= 32` `skill_files` (`<= 128 KiB`); upload `<= 20 MiB`; history page `<= 768 KiB`; waiting list `<= 200`/page. |
| **Functions & Workflows** | Source `<= 100 MiB`; `1` concurrent request per Cloud Run worker; sync invoke `<= 60s`, async `<= 1,740s` (`29m`); Workflow `1..100` steps, `for_each <= 1,700` (`max_parallel 1..20`), `parallel 1..10`, `wait <= 28d` default (`365d` max). |
| **Events, DB & Knowledge** | Event envelope `<= 64 KiB`, `30d` idempotency dedupe, `10,000` in-flight deliveries/workspace, `24h` undelivered expiry, `7d` settled payload retention; SQL `query <= 4,000` rows / `1 MiB`, `execute <= 100` stmts, `migrate <= 1,000` stmts; Knowledge blob `<= 5 GiB`, version lease `<= 1,740s`, `30d` Trash retention. |
| **Machines, Browsers, Web & Logs** | `apply_patch <= 128 KiB` (`1..100` edits) on `<= 4 MiB` UTF-8 file; Browser `5m` idle / `20m` max, `1..50` cmds/call; Website HTTP Function `1,000 req/min/route`; `zo.model.decide` `<= 128` choice options / `8,500` result nodes; Logs `90d` metadata-only retention (`$1 / 1M` spans). |
