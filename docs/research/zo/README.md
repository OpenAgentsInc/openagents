# Zo Cloud (`zo.computer` + `EX 05` Dogfood Blueprint): Architecture, Service Catalog & OpenAgents Gap Analysis

Audited **2026-12-07** against Zo Computer Company's public launch of **Zo Cloud** (`cloud.zo.computer`, `api.zo.computer/zo-system-api/v1/*`), its `$20M` Series A announcement (`$28.5M` total raised, led by Decibel), the complete Zo Cloud documentation corpus (`462` guide, pattern, and API reference sections via `zo.computer/docs`), Zo's vendor-neutral exploded internal operating blueprint **`EX 05 — Complete Exploded System Architecture (20 Systems · 152 Stages)`** ([`ex-05-zo-exploded-architecture.jpg`](./ex-05-zo-exploded-architecture.jpg)), and Zo's live unlisted **Reference Architecture Atlas** at [`https://atlas-zo-company.zo.site/ext/`](https://atlas-zo-company.zo.site/ext/) (`10` Reference Architecture Sheets `EXT 01`–`EXT 10`, `34` schematics, `atlas.js`, and `~400 KB` of executable `agent-build-prompt` specifications).

---

## Why Zo Cloud Matters

Eighteen months after shipping **[Zo Computer](https://old.zo.computer/)** (a persistent single-tenant Linux server for one personal agent — the architecture model later adopted by OpenClaw, Grok Bot, and Meta's Muse), Zo Computer Company (founded `2024`, Brooklyn & San Francisco) launched **[Zo Cloud](https://www.zo.computer/)** on December 7, 2026 alongside a **`$20M` Series A led by Decibel** (`$28.5M` total raised, with Lightspeed, Lorimer Ventures, South Park Commons, Patrick & John Collison, Guillermo Rauch, Clem Delangue, Harrison Chase, and others): a multi-principal programmable cloud designed to run **autonomous software** ("Type II" / "neuro-symbolic" software — stateful, path-dependent distributed systems that embed LLM judgment inside deterministic code, durable workflows, shared storage, and hard policy rails, scaling from single-machine agents up to systems resembling a city or company).

Rather than selling another single-player coding harness or chat wrapper, Zo makes three strong architectural bets:

1. **Headless, harness-agnostic workspace substrate (+ accountless collaborator keys):** Claude Code, Codex, Cursor, Antigravity, CI jobs, web apps, existing Zo Computers (`kind: "zo_host"`), and Zo's own `zo.native` cloud agents all call the **exact same versioned `zo.*` action catalog** across five surfaces (`CLI`, `HTTP POST/GET /zo-system-api/v1/invoke`, stateless Streamable HTTP `MCP 2025-11-25`, `TypeScript SDK`, and `Python SDK`), governed by per-hop **Cedar** authorization. Bringing an external teammate or friend onto a project requires **no Zo account at all** — they connect straight from their own AI harness with a narrow, boundary-scoped key.
2. **Dogfooding the company as autonomous software (`EX 05`):** Zo runs its own engineering, release pipeline, bare-metal CI fleet, customer support, product feedback synthesis, data warehouse, marketing, design previews, documentation maintenance, skill sync, and architecture diagram generation inside **one live Zo Cloud workspace** comprising **20 systems, 152 semantic stages, 150 flows, and 17 inter-system handoffs**.
3. **Quantified infrastructure lift on frontier benchmarks:** Using Zo Cloud's multi-principal orchestration + `$0/hr` enrolled bare-metal Ryzen servers, Zo hit a **new world SOTA on the Hutter Prize (`93.27 MB` on `1 GB` `enwik9`, `$3,685` total spend across `99,745` billing entries)** and lifted **`gemini-4-neon` (`xhigh`) on the 10-brief Remote Labor Index from `3/10` (`$32.51`/pass in single-run `agy`) to `10/10` (`$29.43`/pass)** ([`00 — Company Background, Thesis & Benchmarks`](./00-company-background-thesis-and-benchmarks.md)).

### Live Zo Workspace Snapshot (`EX 05`, as of `2026-12-07`)

| Metric | Count | Notes |
| --- | ---: | --- |
| **Operating areas** | `5` | `01 Customers` (`2`), `02 Shipping` (`7`), `03 Data` (`1`), `04 Outreach` (`3`), `05 Commons` (`7`) |
| **Documented systems** | `20` | `19` active in live registry + `1` paused (`02.4 Production Watch`) |
| **Semantic stages / flows** | `152` / `150` | `17` explicit inter-system handoffs; only `~23` stages (`~15%`) invoke AI judgment |
| **Cloud Agents (`zo.agent`)** | `23` | Scoped workload principals; zero inherited caller authority |
| **Durable Workflows (`zo.workflow`)** | `15` | Declarative multi-step orchestration + zero-token event waits |
| **Serverless Functions (`zo.function`)** | `186` | Python `3.12` / Node.js `22` handlers with immutable JSON Schema contracts |
| **Managed Postgres DBs (`zo.database`)** | `9` | Serverless Postgres `18` (scale-to-zero after `300s` idle) |
| **Schedules (`zo.schedule`)** | `67` | `39` active / `28` paused iCalendar `RRULE` clocks |
| **Hosted Websites (`zo.website`)** | `24` | `<slug>-<workspace>.zo.site` internal dashboards, review apps, and webhook receivers |

---

## Top 7 Architectural Takeaways

1. **85% Deterministic Plumbing, 15% Bounded AI Judgment ("Crystallization").**
   Across Zo's 152 internal stages, **roughly 85% are deterministic Functions, Workflows, Schedules, Decision Gates, or Durable Stores**, and only ~15% are AI Agents (marked with vermilion stripes on `EX 05`). Teams explore open-ended tasks with an Agent first, then *crystallize* settled procedures into typed Python/Node `Functions` (`186` in Zo's workspace) and `Workflows` (`15`) that cost zero model tokens while running or waiting.
2. **One Versioned Action Catalog Across Five Client Surfaces.**
   Every capability (`zo.machine.exec`, `zo.database.query`, `zo.workflow.publish`, `zo.task.update`, `zo.logs.get_trace`) is a single schema-validated action contract (`options.version`) with optimistic concurrency (`expected_revision`) exposed identically over HTTP, CLI, MCP (`zo--domain--verb`), TypeScript, and Python — plus a built-in grant-free `read_zo_docs` MCP tool (`zo-docs:///index.md`).
3. **Non-Transitive Per-Hop Cedar Policies + `protected` Holdout Visibility.**
   Authority never carries across hops: messaging an Agent does not lend it your permissions, and invoking a Function does not expose the Function's bound secrets. Newly created Agents start with only 2 built-in event-subscription grants. Cedar `permit` + `forbid` + credential `boundaries` enforce hard rails, while `"visibility": "protected"` isolates personal logins and **benchmark holdout vaults** even from workspace owners.
4. **Raw Credentials Never Enter Sandboxes (`outbound_network_policies` + Scoped Tool Functions).**
   External API keys and OAuth tokens stay AES-256/KMS-sealed in `Connections`. Workloads consume them either by invoking a narrow `Function` wrapper (`Scoped tool`) or via a managed machine's **outbound HTTPS proxy**, which injects `Authorization` headers *outside* the VM so untrusted repo/test code inside the machine can never exfiltrate the token.
5. **Pragmatic Multi-Provider Tenant Isolation Under One Control Plane.**
   Rather than building hypervisors, SQL engines, and cloud browsers from scratch, Zo composes best-of-breed tenant-isolated infrastructure behind one API and Metronome USD credit ledger:
   - **Managed Machines & `*.zo.site` Edge:** **Cloudflare** CDN -> **Modal** function workers (`modal-function-call-id` on `*.zo.site`) + Modal sandboxes (dedicated VMs for CPU; gVisor containers + `/mnt/zo/` persistent weights for GPUs up to `H200`/`B200`/`B300`) + enrolled BYO Mac/Linux hosts (`zo machine enroll`).
   - **Functions & Workflows:** Google Cloud Run (IAM-private services) + Google Cloud Workflows (parked up to 28d–1yr at zero compute).
   - **Databases, Telemetry & Knowledge:** Isolated **Neon** Postgres `18` projects per database + **Pydantic Logfire** OpenTelemetry spine (`logfire-us.pydantic.dev`, rolled up into 24-bin log-scale Postgres histograms) + Google Cloud Storage versioned blobs (`<= 5 GiB`).
   - **Cloud Browsers:** Isolated **Steel** Chromium projects with `live_view` human MFA takeover and sealed `browser_profile` cookie reuse.
6. **90-Day Metadata-Only Cross-Boundary Span Store + Auto-Recharge-Safe 4-Tripwire Cutoffs.**
   `zo.logs.{query,get_trace,query_aggregate,write}` stitches one causal trace across `website.request -> function.run -> workflow.step -> agent.turn -> model_request -> tool_call -> action.call` without logging prompts or bodies (`$1 / 1M` spans). Because `credit_exhausted` alone fails when `auto_recharge` is enabled, every Zo reference architecture wires **four independent zero-LLM cutoff tripwires**: (1) `credit_low`/`credit_exhausted` events, (2) a minimum USD balance floor, (3) a **tag-scoped monthly spend cap** via `zo.billing.summarize_usage`, and (4) a `>= 3` consecutive failure streak per lane.
7. **Pace Layering, Provable `403` Negative Probes & Executable Architecture Sheets.**
   Borrowing Stewart Brand's *Pace Layers*, Zo separates fast agent-mutable state (drafts on machines, task queues, in-place `PLAYBOOK.md` / `Field Guide` rewrites) from slow owner-locked rails (`CHARTER.md`, SHA-256 spec pinning, two-hop merge Refineries, Cedar `forbid` policies verified hourly by **negative-probe `403` audits**, `protected` evaluation holdouts, and `"Copy prompt for agent"` executable build sheets on `atlas-zo-company.zo.site/ext/`).

---

## Executive Comparison: Zo Cloud vs. OpenAgents (`2026-12-07`)

| Dimension | Zo Cloud (`zo.computer`) | OpenAgents (`OpenAgentsInc/openagents` + `openagents.com`) | Posture |
| --- | --- | --- | --- |
| **Native Client Surfaces** | Web dashboard (`cloud.zo.computer`), `zo` CLI, external MCP clients; no first-party desktop IDE or mobile app | **Unified `@effect/ui` across Electron Desktop (`apps/desktop/`), Web (`apps/web/`), iOS (`apps/ios/`), Android (`apps/android/`), Coax CLI (`apps/cli/`), & Realtime Voice (`@openagentsinc/voice`)** | **OpenAgents Ahead** |
| **Local-First Coding Engine** | Relies on cloud VMs or external harnesses (Claude Code/Codex) calling Zo over MCP | **Embedded `@opencode/sdk/effect` engine (`packages/agent/`), SQLite event log, git worktrees, ACP (`@openagentsinc/effect-acp`), + `openagents-host` NIP-HOST daemon** | **OpenAgents Ahead** |
| **ML & Inference Stack** | Pure reseller/gateway (`zo.model.*`) over third-party model APIs + rented Modal GPUs (`2.5x` markup on Hobby) | **Sovereign pure-Coax `vendor/psionic` engine, Gemini 4 Neon, Inkling/Agent Q, System One Decisions API, Split Inference, & Pylon GPU mesh** | **OpenAgents Ahead** |
| **Policy & Financial Authority** | Runtime Cedar `permit`/`forbid` + boundaries + `protected` visibility; Metronome USD billing | **Compile-time Coax `#authority` + zero-surviving-mutant verification (`runtime/pay/`, `runtime/cloud/*-policy.coax`), Confect USD `creditLedger`, hash-chained memory (`#14172`), & `DisclosurePolicy` PII redaction** | **Complementary (Gap on runtime Cedar `forbid` + `protected` holdouts)** |
| **Trajectory Evals & Benchmarks** | Pattern docs (`Auto Research`, `Blind-scored trials`); Hutter Prize showcase | **In-repo `ATIF-v1.8` trajectory ingest/sanitize/friction pipeline (`evals/session-history/`), `evals/terminal-bench/`, & `apps/web` `eval:ade` scorecard** | **OpenAgents Ahead** |
| **Elastic Cloud Compute (`Machines`)** | Per-second Linux & GPU VMs (`idle_stop`, `auto_wake`, `max_run_seconds`, snapshots) + `zo machine enroll` | `Dockerfile.sandbox` + `SandboxBridge` + `environments` table + `openagents-host` (`apps/daemon/`); **lacks self-serve per-second elastic CPU/GPU VM lifecycle & snapshot API** | **Zo Ahead (Infra Gap)** |
| **Serverless User Functions** | First-class `zo.function.*` (Python 3.12 / Node 22 source -> contract -> build -> deploy -> activate) | `capabilities` metadata + internal Convex functions; **no user/agent-deployable isolated Python/Node serverless Function runtime** | **Zo Ahead (Infra Gap)** |
| **Durable Workflows & Event Bus** | Declarative JSON `zo.workflow.*` (fan-out `1,700`, `parallel`, zero-token `wait` up to 1yr) + `zo.event.*` / `zo.subscription.*` | `projectWorkflows` / `workflowRuns` / `workflowSignals` + `projectRoutines` + `events.impl.ts` exist in Confect, **but lack a public validated workflow DSL, event-subscription router, and zero-compute multi-day waits** | **Zo Ahead (Partial -> Gap)** |
| **Workspace SQL Databases** | Self-serve serverless Postgres 18 (`zo.database.{create,describe,query,execute,migrate}`) | Shared Confect/Convex control-plane tables + local SQLite; **no workspace-provisionable SQL database primitive for agent-built apps/pipelines** | **Zo Ahead (Infra Gap)** |
| **Outbound VM Secret Proxy** | `outbound_network_policies` injects auth headers outside the VM; raw token never enters guest | `vaults` / `vaultCredentials` AES-256-GCM + `git-credential-oa.cjs`; **lacks general host-scoped outbound HTTPS header-injection proxy outside sandboxes** | **Zo Ahead (Security Gap)** |
| **Hosted Workspace Websites** | `<slug>-<workspace>.zo.site` + custom domains serving Functions, VM ports, or Knowledge with workspace OAuth | `PreviewService` + `pro_surface_publish` + `PublicProjectService`; **lacks multi-route `<slug>-<team>.openagents.site` hosting over Functions/Knowledge/ports** | **Zo Ahead (Product Gap)** |
| **Company-on-Platform Dogfooding** | **20 live systems (`EX 05`)** running CI, release gates, support, docs, data, design, and health on Zo | Strong coding/eval loops (`prepush`, `check-books.sh`, `transcript-hillclimb`), **but company ops are not yet unified as declarative event-driven workspace systems** | **Zo Ahead (Dogfood Target)** |

---

## Document Index

| Document | Scope |
| --- | --- |
| **[00 — Company Background, Thesis & Benchmarks](./00-company-background-thesis-and-benchmarks.md)** | Zo Computer Company history (`old.zo.computer` -> `Zo Cloud`), `$20M` Decibel Series A & investor roster, "Autonomous / Type II Software" philosophy, accountless external collaborator keys, and launch benchmark receipts (`93.27 MB` Hutter Prize SOTA at `$3,685` + `3/10 -> 10/10` Remote Labor Index lift over single-run `agy` on `gemini-4-neon`). |
| **[01 — Zo Cloud Platform & Service Catalog](./01-zo-cloud-platform-and-service-catalog.md)** | Deep dive into Zo Cloud's 17 service families, 190+ `zo.*` actions, five client interfaces, Cedar + `protected` security model, underlying cloud vendor stack (Modal, GCP, Neon, Steel, Metronome), pricing/quotas, and all 26 composable system patterns. |
| **[02 — `EX 05` Exploded 20-System Blueprint](./02-ex05-20-systems-exploded-architecture.md)** | Complete stage-by-stage decoding of `EX 05` (*How Zo Is Run on Zo*): all 5 operating areas, all 20 systems (`01.1`–`05.7`), all 152 semantic stages, all 17 inter-system handoffs, schematic grammar, and Mermaid reconstructions. |
| **[03 — OpenAgents Infra Mapping & Gap Analysis](./03-openagents-infra-mapping-and-gap-analysis.md)** | Exact file-level mapping of every Zo Cloud service and all 20 internal systems against `OpenAgentsInc/openagents` (`apps/`, `packages/`, `runtime/`, `protocols/`, `evals/`), separating shipped strengths, partial Wave 1–5 control-plane scaffolding, and the 10 true infrastructure gaps. |
| **[04 — OpenAgents Execution Roadmap](./04-openagents-execution-roadmap.md)** | Prioritized `P0 -> P1 -> P2` architecture plan to close the gaps inside OpenAgents' bounded contexts (`web`, `coder`, `identity`, `chat`, `projects`, `payments`, `protocol`) and stand up the first wave of *OpenAgents-on-OpenAgents* autonomous operating systems. |
| **[05 — Zo Company Atlas (`/ext/` Sheets & Build Specs)](./05-atlas-reference-architectures-and-build-specs.md)** | Deep dive into `atlas-zo-company.zo.site/ext/`: Cloudflare->Modal edge & Pydantic Logfire OTel findings, all `10` Reference Architecture Sheets (`EXT 01`–`EXT 10`: Full Self-Driving Company, Gas Town, Continuous Pentesting, Hutter Prize, RLI Studio, Systems Dashboard, Atlas/Diagram Studio, YC Series A, 3D Film & Chimera Studios), and the `12` battle-tested mechanics extracted from `~400 KB` of `agent-build-prompt` specs. |
| **[`ex-05-zo-exploded-architecture.jpg`](./ex-05-zo-exploded-architecture.jpg)** | Original uploaded `EX 05` vendor-neutral exploded blueprint (`2026-12-07`). |
