# 04 — Prioritized Execution Roadmap: Closing the Gaps & Running OpenAgents on OpenAgents

This roadmap sequences the 10 infrastructure gaps identified in [03 — OpenAgents Infra Mapping & Gap Analysis](./03-openagents-infra-mapping-and-gap-analysis.md) into three execution waves (**`P0` Governance, Action Bus & Event Spine -> `P1` Elastic Execution, SQL, Websites & Observability -> `P2` First-Wave "OpenAgents-on-OpenAgents" Dogfood Systems**), mapped strictly to OpenAgents' bounded contexts (`contexts.txt`) and repository invariants (`AGENTS.md`, `INVARIANTS.md`).

---

## 1. Non-Negotiable OpenAgents Architectural Constraints

When adapting Zo Cloud ideas into OpenAgents, five house rules govern every design choice:

1. **Keep OpenAgents' Asymmetric Strengths Intact:** Never regress native local-first UX (`apps/desktop/` Electron + `@opencode/sdk/effect`, `apps/ios/`, `apps/android/`, `@openagentsinc/voice`), sovereign inference (`vendor/psionic/`, Gemini 4 Neon, Inkling, Pylon GPU mesh), or `ATIF-v1.8` trajectory evaluation (`evals/session-history/`).
2. **Effect v4 / TypeScript Control Plane + Coax `#authority` Policies:** Product surfaces, MCP servers, and Confect/Convex persistence live in `apps/web/` and `packages/@openagentsinc/*` (`web` context). Money, admission, and security boundary decisions live in `#authority` modules (`runtime/pay/`, `runtime/cloud/*-policy.coax`) verified with zero surviving mutants (`./vendor/coax/coax/bin/coax mutate FILE --changed origin/main`).
3. **Wire Registry First:** Every new persisted or cross-process wire shape starts in `protocols/proto/` and is registered in `protocols/proto/registry.json` (`./vendor/coax/coax/web/tool.sh wire-check`).
4. **USD Credits Only in v1.0 Product UI:** All workspace billing, `summarize_usage`, `get_credit_balance`, and `credit_low` / `credit_exhausted` surfaces expose USD credits only (e.g. `$20.00` via `CreditLedgerService.ts` + `runtime/pay/usd-credit-policy.coax`), never sats/Bitcoin/Lightning in v1 UI.
5. **Open Self-Host Core + Thin Hosted Cloud Shell:** Keep the programmable workspace catalog, schemas, Effect MCP server, and open sandbox runtime Apache-2.0 in `OpenAgentsInc/openagents` (`apps/web/`), while vendor-specific multi-tenant cloud provisioning glue (GCP Cloud Run, Neon/managed DBs, Steel, hosted quotas) plugs in cleanly via Effect `Layer`s in `OpenAgentsInc/openagents.com`.

---

## 2. Wave `P0` — Uniform Action Spine, Per-Hop Security & Event/Workflow Bus

`P0` turns what OpenAgents *already* has in `apps/web/confect/` and `apps/web/src/{mcp,server}/` into a cohesive, secure, multi-principal automation substrate without waiting on new cloud hypervisors.

```mermaid
flowchart LR
    CLI["openagents CLI\nHTTP /v1/invoke · MCP · TS SDK"] -->|"expectedRevision +\n<=5m Workload Token"| GATE["Action Catalog & Policy Gate\n#authority + forbid + protected"]
    GATE -->|"non-transitive hop"| WORK["effect/workflow +\nEvents & Subscriptions"]
    GATE -->|"outbound_network_policies"| PROXY["Sandbox Egress Proxy\nHeader Injection Outside VM"]
    WORK -->|"credit_low / exhausted"| GUARD["Zero-LLM Cutoff Guard\nPauses Routines & VMs"]
```

| Track | Target Contexts & Files | Concrete Deliverables |
| --- | --- | --- |
| **`P0.1` Uniform Action Registry, CAS Revisions & Tags** | `web` (`apps/web/src/mcp/ProgressiveGatewayPaths.ts`, `apps/web/src/server/`, `packages/shared/`), `coder` (`apps/cli/api.coax`), `protocol` (`protocols/proto/registry.json`) | Promote `OPENAGENTS_TOOL_PATHS` into a single Effect `Schema`-backed action catalog (`openagents.<domain>.<verb>`, `version: 1`) served identically on `POST /api/v1/invoke`, Streamable HTTP MCP (`openagents--domain--verb` + `read_openagents_docs`), `openagents rpc <action>`, and generated TS client types. Enforce `expectedRevision` CAS on mutable resources and add cross-resource `resourceTags` (`assign`/`unassign`/`items`). |
| **`P0.2` Non-Transitive Workload Principals, `forbid` Rules & `protected` Holdouts** | `identity` & `chat` (`runtime/cloud/{agent,tool,auth}-policy.coax`), `web` (`ProGovernanceService.ts`, `capabilitiesAndVaults.spec.ts`) | Give every `agent_`, `workflow_`, `routine_`, and `environment_` its own workload principal (`<= 5m` run token) starting with **zero inherited caller grants** and dynamic grant-filtered MCP `tools/list`. Add explicit `forbid` rules + credential boundaries under `#authority` (mutated to 0 surviving mutants), plus `"visibility": "protected"` on `vaults`, `memoryStores`, and `browserSessions` so evaluation holdouts and personal logins remain opaque even to team owners. |
| **`P0.3` Outbound Sandbox Credential Proxy** | `web` (`apps/web/src/sandbox/bridge-local-proxies.ts`, `ProGovernanceService.ts`), `coder` (`apps/daemon/host-execution.coax`), `identity` (`runtime/cloud/agent-proxy-policy.coax`) | Extend `bridge-local-proxies.ts` + `agent-proxy-policy.coax` (`#authority`) with `outboundNetworkPolicies`: attach vault credentials to allowed target hostnames (`api.github.com`, `slack.com`, custom APIs) and inject `Authorization` headers in the host proxy *outside* `Dockerfile.sandbox` so guest processes never read raw secrets. |
| **`P0.4` Public Pub/Sub Event Bus, Decoupled `RRULE` Schedules & Validated `effect/workflow` DSL** | `web` (`apps/web/confect/{events,workflows,crons}.ts`, `AutonomousOrchestrator.ts`), `packages/shared/` | Expose custom + built-in workspace events (`task.assigned`, `task.commented`, `workflow.run_finished`, `schedule.due`, `billing.credit_low`, `billing.credit_exhausted`, `billing.credit_topped_up`) with 30-day idempotency dedupe and filtered subscriptions (`new | fixed | per_conversation` agent sessions). Promote `projectWorkflows.definitionJson` into a schema-validated workflow DAG (`call`, `for_each`, `parallel`, zero-token `wait`, `call.agent` with `outputSchema`, and transient-only retries). |
| **`P0.5` Live USD Budget Introspection & Zero-LLM Cutoff Guards** | `payments` (`runtime/pay/usd-credit-policy.coax`), `web` (`CreditLedgerService.ts`) | Expose `openagents.billing.{get_credit_balance,summarize_usage,list_rates}` and `openagents.quota.{list,get}` (delegatable read policy), emit `credit_low` / `credit_exhausted` / `credit_topped_up` from `CreditLedgerService`, and ship a built-in zero-LLM `Automatic cutoff` guard template. |

---

## 3. Wave `P1` — Serverless Functions, Workspace SQL, Elastic Machines & Hosted Sites

`P1` supplies the missing data and compute building blocks that let agents crystallize repeatable logic into cheap deterministic services and publish live internal tools.

| Track | Target Contexts & Files | Concrete Deliverables |
| --- | --- | --- |
| **`P1.1` User-Deployable Serverless Functions (`openagents.function.*`)** | `web` (`apps/web/confect/`, `apps/web/src/server/`), `OpenAgentsInc/openagents.com` Cloud Run adapter | Add `functions`, `functionSources`, `functionBuilds`, `functionDeployments`, and `functionRuns`: immutable TypeScript/Node 22 & Python 3.12 handlers with JSON Schema input/output contracts, run-scoped principal tokens, bound vault slots, sync (`<= 60s`) and background (`<= 29m`) invocation, plus local Docker/worker execution in self-hosted mode and IAM-private Cloud Run in hosted mode. |
| **`P1.2` Workspace Serverless SQL Databases (`openagents.database.*`)** | `web` (`apps/web/src/server/`, `apps/web/src/mcp/`), `OpenAgentsInc/openagents.com` | Expose `openagents.database.{create,describe,query,execute,migrate,delete}` with zero raw connection strings and three separate permission policies (`read`/`query`, `use`/`execute` 1–100 statements, `full`/`migrate` DDL). Backed by isolated local SQLite/libSQL files in self-hosted mode and isolated scale-to-zero Neon Postgres 18 (or Turso) instances per database in hosted mode. |
| **`P1.3` Unified Hybrid Machine Interface (`openagents.machine.*`)** | `web` (`SandboxBridge.ts`, `DesktopHostHub.ts`, `PlatformV1ManagedService.ts`), `coder` (`apps/daemon/host-*.coax`), `psionic` (Pylon) | Unify cloud sandboxes/GPU machines and enrolled `openagents-host` Macs/Linux boxes behind one exact action contract: `exec` (`<= 120s`), `read_bytes`, `write_bytes`, atomic `apply_patch`, `list_files`, `stop`, `resume`, `snapshot`, and `machine_image.import`, with `idle_stop_enabled`, `auto_wake`, and `max_run_seconds` lifecycle timers. |
| **`P1.4` Multi-Route Workspace Websites (`openagents.website.*`)** | `web` (`PreviewService.ts`, `ProWorkAndSurfaceService.ts`, `PublicProjectService.ts`) | Evolve `pro_surface_publish` + `PreviewService` into persistent `<slug>-<team>.openagents.site` (+ custom domains) with path-prefix routes targeting HTTP `Functions`, `Machine` ports (auto-waking stopped VMs), or `Workspace Files/Docs` under `authenticated` (WorkOS + grant check), `access_code`, or `public` visibility. |
| **`P1.5` Unified Versioned Knowledge Tree & 90-Day Metadata Span Store** | `web` (`ProContextService.ts`, `PlatformV1CoreService.ts`, `teamDocs.impl.ts`, `traces.impl.ts`) | Unify `/workspace`, `/shared`, and `/private/users/<id>` folder semantics across `workspaceFiles` and `teamDocs` (with `<= 5 GiB` signed uploads, immutable versions, and `version_lease` holds), extend `openagents.context.select` to rank files + `workItems` + named resources together, and add `openagents.logs.{query,get_trace,query_aggregate,write}` 90-day metadata-only span rollups alongside full `ATIF-v1.8` opt-in trajectories. |

---

## 4. Wave `P2` — First-Wave "OpenAgents-on-OpenAgents" Dogfood Systems

Once `P0` and `P1` land, we shouldn't stop at offering primitives — we should run OpenAgents' own engineering, reliability, docs, support, and architecture auditing as live workspace systems modeled on the highest-ROI loops in Zo's `EX 05`:

1. **System A — Cloud Change & Release Factory (`EX 05` `02.1` + `02.2`):**
   - Connect `workItems` (`Ready`) -> per-PR `@opencode/sdk/effect` cloud session (using VM-external GitHub proxy) -> cold read-only **Independent Reviewer** agent + our existing Coax `#authority` / `prepush` gates -> post-deploy **After-Deploy Telemetry Probe** -> live pipeline status surface.
2. **System B — Self-Maintaining Repository Books & Runbooks (`EX 05` `05.5`):**
   - Trigger a read-only-prod **Docs Maintainer** agent on every `origin/main` push + daily drift schedule: inspect merged diffs against `docs/REPO-MAP.md`, `docs/architecture/contexts.md`, and `docs/books/{coder,bitcoin,nostr,claude-code}/`, run `scripts/check-books.sh --check`, and either open an in-place doc PR or create a clarifying `Interaction` for maintainers when intent is ambiguous.
3. **System C — Daily API, Desktop & Fleet Reliability Triage (`EX 05` `02.3` + `02.5` + `02.7`):**
   - Combine a 15-minute build-host / Pylon-node health check + `CI Helper` runbook agent with a daily `7:30am` `ATIF-v1.8` friction + control-plane span regression report (`evals/session-history/run.sh friction` + `logs.query_aggregate`) published to an authenticated team surface.
4. **System D — Support Desk, Alpha Feedback Clustering & Monday Playbook (`EX 05` `01.1` + `01.2` + `05.1`):**
   - Route Slack/Discord/email support threads through `slackThreadSessions` to a read-only `Support Ops` agent backed by `ProContextService`; escalate non-routine cases via `InteractionService` tasks and distill resolved edge cases every Monday into a bounded `SUPPORT_PLAYBOOK.md`.
5. **System E — Live Workspace & `contexts.txt` Schematic Studio (`EX 05` `05.6` + `05.7`):**
   - Ship `openagents sync skills` (bridging `.agents/skills/` <-> `/v1/skills`) and `openagents arch describe` + deterministic schematic SVG generation so our own live systems, bounded contexts, and active routines render into a continuously drift-checked OpenAgents `EX 05` atlas.
