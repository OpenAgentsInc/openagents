# OpenAgents Monorepo (`openagents`) vs. Private Hosted Repo (`openagents.com`) — Boundary Audit & Consolidation Proposal

> **Date:** 2026-11-29  
> **Scope:** Full architectural and file-level audit comparing `OpenAgentsInc/openagents` (public, Apache 2.0) and `OpenAgentsInc/openagents.com` (private, `origin/main` @ `5387ca7`, ~503k LOC across 828 files).  
> **Companion Docs:** [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md), [`docs/2026-11-29-master-three-app-scope.md`](./2026-11-29-master-three-app-scope.md), [`docs/2026-11-29-ade-as-browser-audit.md`](./2026-11-29-ade-as-browser-audit.md).

---

## 1. Executive Summary

**Today's split is inverted.** Roughly **93% (~468,000 of ~503,000 lines)** of the private `OpenAgentsInc/openagents.com` repository is general-purpose, open-protocol, self-hostable product code — the unified `@effect/ui` ADE frontend (already embedded inside our public Desktop and iOS apps), our pure Effect v4 ACP v1+v2 SDK, our Effect MCP 2026 server and progressive gateway, our Confect/Convex reactive schema, our runtime adapters, our local/sandbox execution bridges, and our ADE evals.

Only **~5–7%** of `openagents.com` is genuinely proprietary to operating the hosted `https://openagents.com` service: production GCP/Vercel topology and canary CD runbooks, WorkOS production tenant configuration, `oa_analytics` financial/referral warehouse ETL, hosted quota/anti-abuse rules, and hosted marketing/legal assets.

### Recommended Target State

1. **Move all main product, protocol, UI, SDK, control-plane, sandbox, Confect/Convex, and eval code into the public `OpenAgentsInc/openagents` monorepo (Apache 2.0)** inside an isolated, bounded TypeScript/Effect workspace (`web/`, registered in `contexts.txt`) so Coax/C/Swift builds remain fast and Node-free unless building UI surfaces.
2. **Eliminate cross-repo binary tarballs (`web-ui.tar.gz` + `web-ui.lock.json`)** in `apps/openagents-desktop/` and `apps/openagents-ios/` by building the shared `@effect/ui` Web, Desktop, and Mobile bundles directly from source in the same monorepo.
3. **Shrink `OpenAgentsInc/openagents.com` into a thin private hosted deployment shell** that pins `OpenAgentsInc/openagents` (via Git submodule) and layers on only hosted production infrastructure (`vercel.json`, GCP Convex & Cloud Run canary CD, WorkOS production auth adapter, `oa_analytics` billing/referral sync, hosted quotas/abuse rules, marketing/legal copy, and private canary fixtures) through explicit Effect `ServiceMap.Service` extension points.

---

## 2. Five Concrete Inversions Happening Today

Audit of both live repositories (`openagents` @ `ff27a06f76`, `openagents.com` @ `5387ca7`) surfaces five structural costs caused by keeping the main application logic in the private repo:

| # | Structural Inversion | Concrete Evidence in Both Repos Today |
|---|---|---|
| **1** | **Public Desktop & iOS apps cannot be built from public source** | `apps/openagents-desktop` (`1e37a63b4d`) and `apps/openagents-ios` (`0fc2377f4b`) in the public Apache-2.0 monorepo embed prebuilt opaque `web-ui.tar.gz` archives (`368 KB` and `387 KB`) pinned via `web-ui.lock.json` to private `openagents.com` commits (`b8db8f4` and `5656599`). External contributors cloning `OpenAgentsInc/openagents` cannot modify or compile the UI of either native app from source. |
| **2** | **Chronic cross-repo lockstep & SHA drift across 8 active contracts** | Desktop is already pinned to `b8db8f4`, iOS to `5656599`, and `openagents.com` is 30+ commits ahead (`5387ca7`). Eight wire/build contracts cross the repo wall: `DesktopBridgeHost.swift ↔ DesktopBridge.ts`, `MobileBridgeHost.swift ↔ MobileBridge.ts`, `mcworker-wire.coax ↔ src/shared/wire.ts`, `openagents.chat.event.v2 ↔ CloudChatSync.swift / confect/`, `coax/lib/nostr/atif/digest.coax ↔ src/shared/atif-traces.ts`, `coax/lib/boat/sandbox-policy.coax ↔ src/sandbox/`, `scripts/desktop-host-bridge.mjs`, and `Dockerfile.sandbox` (which compiles Coax-emitted `oa-worker.c` & `gitguard.c` from `openagents`!). |
| **3** | **Open-standard libraries trapped in a private repo** | `src/acp/` (`50,028 LOC` — pure Effect v4 ACP v1+v2 SDK, zero Zod, Stdio/HTTP/WS transports, full capabilities, TCK), `src/mcp/` (`18,589 LOC` — Effect MCP 2026 server, progressive gateway, OAuth 2.1), `src/ui/` + `src/styles/` (`44,175 LOC` — complete `@effect/ui` monochrome design system), and `src/shared/` (`43,014 LOC` — wire codecs, browser safety policy, NIP-CAP/NIP-EXT grants, hybrid offload, ATIF) are pure open-source infrastructure with zero hosted secrets. |
| **4** | **Self-hosting is artificially impossible** | Despite `openagents.com` already having zero Postgres runtime deps, self-hostable Confect/Convex functions, Nostr `NIP-98`/`NIP-AGENT`/`NIP-ATIF` sovereignty, local `OaWorkerProcess`, and Docker sandbox execution, users cannot self-host OpenAgents Web + Control Plane on their own server/Tailnet because the code is private. |
| **5** | **Duplicate & competing web directories across repos** | The monorepo still contains `apps/metaverse-web/` (392 files of legacy Coax/WebGPU web app), `apps/openagents-effect-spike/` (prototype), `apps/openagents-site/` (static landing), and `apps/openagents-macos/` alongside `apps/openagents-desktop/`, while the real unified `@effect/ui` frontend lives in the private repo. |

---

## 3. Baseline Inventory of `OpenAgentsInc/openagents.com` (`5387ca7`)

Exact file and line counts across `origin/main` right now:

| Directory | Files | Lines | Current Role | Proposed Destination |
|---|---:|---:|---|---|
| `src/tests/` | 134 | 103,655 | Unit, Play UI, SSR, ACP TCK, MCP, security, and workflow tests | **Public** (except hosted-only WorkOS/canary ops tests) |
| `src/server/` | 97 | 95,683 | Control plane, `SessionHub`, runtime/remote adapters, workflows, auth, vaults, HTTP routes | **~95% Public**; ~5% hosted adapters (`WorkOS`, hosted branding/policy hooks) stay **Private** |
| `src/client/` | 64 | 52,896 | Unified `@effect/ui` ADE frontend (Web + Desktop + Mobile entrypoints) | **Public** (one canonical app in `openagents`) |
| `src/acp/` | 27 | 50,028 | Pure Effect v4 ACP v1+v2 SDK, codegen schemas, transports, capabilities | **Public** (standalone package `@openagentsinc/effect-acp`) |
| `src/shared/` | 67 | 43,014 | Effect Schemas, wire codecs, policies (`browser-policy`, `capability-grants`, `hybrid-offload`, `atif-traces`, etc.) | **Public** (standalone package `@openagentsinc/shared`) |
| `confect/` + `convex/` | 215 | 36,363 | Confect v10 + Convex reactive tables, mutations, queries, crons, auth middleware | **Public** (self-hostable backend; hosted billing projections stay optional/pluggable) |
| `src/ui/` + `src/styles/` | 110 | 44,188 | `@effect/ui` monochrome design system, AI transcript components, Ghostty WASM terminal | **Public** (standalone package `@openagentsinc/ui`) |
| `scripts/` | 25 | 29,656 | Mixed: local bridge (`desktop-host-bridge.mjs`), build/check/eval scripts vs. GCP/Convex/Cloud Run deploy & ETL scripts | **Split:** product/build/bridge/check/eval scripts → **Public**; GCP/Vercel/Convex/Cloud SQL ops scripts → **Private** |
| `src/sandbox/` | 14 | 23,004 | Sandbox bridge server, preview manager, PTY, provider drivers, CLI shims | **Public** (generic sandbox runtime & base Dockerfile) |
| `src/mcp/` | 26 | 18,589 | Effect MCP 2026 server, progressive gateway, OAuth 2.1, control-plane toolkits | **Public** (standalone package `@openagentsinc/effect-mcp` + control plane tools) |
| `docs/` | 40 | 3,575 | Architecture, audits, roadmaps, protocol specs, ops notes | **Split:** architecture/protocol/product specs → **Public**; hosted ops/incident/commercial docs → **Private** |
| `deploy/` | 11 | 1,581 | GCP Convex VM/systemd/backup/restore drill, Cloud Run canary CD, `oa_analytics` SQL DDL | **Private** (hosted production topology & runbooks) |
| `evals/` | 2+ | 725+ | Multi-repo truthfulness, projects workspace, and upcoming `eval:ade` held-out suites | **Public** (public benchmark harness; private canary fixtures stay **Private**) |
| Root ops (`vercel.json`, `Dockerfile.sandbox`, etc.) | ~10 | ~400 | Vercel Build Output config, production sandbox image with pre-baked private repo bundle | **Split:** generic `Dockerfile.sandbox.base` → **Public**; `vercel.json` + hosted image overlay → **Private** |
| **Total** | **~828** | **~503k** | | **~93% Public / ~7% Private** |

---

## 4. The Four-Question Boundary Litmus Test

Use this rule for every existing file and every future PR:

1. **Does Desktop, iOS, CLI, or a self-hosted user need it to build or run OpenAgents?** → **Public (`openagents`)**.
2. **Is it a protocol, SDK, schema, UI component, agent runtime adapter, safety policy, MCP/ACP server, or deterministic eval?** → **Public (`openagents`)**.
3. **Does it encode `openagents.com`'s live cloud topology, GCP/Vercel/WorkOS production bindings, financial/referral warehouse ETL, commercial tier limits, anti-abuse heuristics, or company legal/marketing pages?** → **Private (`openagents.com`)**.
4. **Does it touch money/ledger authority (`pay/`, `oa_analytics`)?** → Core verifiable payment/policy rules already live in public `openagents/pay/`; **only** live production credentials, database connection wiring, and hosted operational sync/billing ETL stay in private `openagents.com`.

---

## 5. Detailed Classification Matrix

### A. Move to Public Monorepo (`OpenAgentsInc/openagents`, Apache 2.0)

#### 1. Standalone Reusable Libraries (`web/packages/*`)
- **`packages/effect-acp`** (from `src/acp/` + `scripts/generate-acp-schemas.mjs`):
  - Deterministic v1+v2 JSON-Schema → Effect `Schema` codegen, zero Zod, Stdio / Streamable HTTP / WebSocket transports, `AcpClient`, normalizer, client capabilities (`elicitation/create`, Terminal Auth, MCP-over-ACP, policy-gated `fs/*` + `terminal/*`), and `acp-tck` test suite.
  - High strategic value as an open-source reference Effect v4 ACP implementation for the broader ecosystem.
- **`packages/effect-mcp`** (from `src/mcp/`):
  - Effect MCP 2026 server, `ProgressiveGateway`, `OAuthServer` / `OAuthClient` / `OAuthPolicy`, `CredentialVault` interface, `Subscriptions`, `OutputSchemaValidator`, `ext/{Apps,Elicitation,Events,Tasks}`, stdio entry (`scripts/run-mcp-stdio.mjs`), and all `openagents.*` control-plane toolsets (`Projects`, `Runtimes`, `Browser`, `Capabilities`, `Preview`, `Traces`, `PersonalConnectors`, `Briefings`).
- **`packages/openagents-ui`** (from `src/ui/` + `src/styles/` + `scripts/check-ui-only.mjs`):
  - Full `@effect/ui` + Tailwind v4 monochrome design system, semantic tokens, AI transcript/composer/card components (`ApprovalCard`, `FireLoopNotice`, `BrowserSignInCard`, `CapabilityAdmissionCard`, `DraftApprovalCard`, `SecretRequestCard`, `MruThreadSwitcher`, etc.), Ghostty WASM terminal mount, and `check:ui` linter.
- **`packages/openagents-shared`** (from `src/shared/`):
  - All 67+ pure Effect `Schema` and policy modules (`wire.ts`, `cloud-wire.ts`, `agent-runtimes.ts`, `atif-traces.ts`, `browser-policy.ts`, `capability-grants.ts`, `hybrid-offload.ts`, `context-handoff.ts`, `coordinator-decision.ts`, `coordinator-planning.ts`, `memory-distillation.ts`, `memory-ledger.ts`, `desktop-bridge.ts`, `desktop-host.ts`, `mobile-notifications.ts`, `keybindings.ts`, `workflows.ts`, etc.).
  - Putting this in the same repo as `coax/` allows single-commit parity tests against `mcworker-wire.coax`, `coax/lib/nostr/atif/digest.coax`, and `apps/shared/`.

#### 2. Unified Frontend App (`web/apps/openagents-app`)
- From `src/client/`, `index.html`, `desktop.html`, `mobile.html`, `public/`, `vite.config.ts`, `vite.desktop.config.ts`, `vite.mobile.config.ts`, `scripts/build-desktop.mjs`, `scripts/build-mobile.mjs`, `scripts/desktop-host-bridge.mjs`:
  - **One canonical `@effect/ui` app** compiling three targets directly inside `openagents`:
    1. **Web SSR/SPA** (for self-hosting and for `openagents.com` to deploy to Vercel)
    2. **Desktop WKWebView bundle** (`dist/desktop/` consumed directly by `apps/openagents-desktop/build.sh`)
    3. **Mobile WKWebView bundle** (`dist/mobile/` consumed directly by `apps/openagents-ios/generate.sh`)
  - Removes `apps/openagents-desktop/web-ui.tar.gz`, `apps/openagents-desktop/web-ui.lock.json`, `apps/openagents-ios/web-ui.tar.gz`, and `apps/openagents-ios/web-ui.lock.json` permanently.

#### 3. Self-Hostable Control Plane, Backend & Sandbox (`web/packages/control-plane`, `web/packages/confect`, `web/packages/sandbox`)
- **`packages/confect`** (from `confect/` + `convex/`):
  - Complete Confect v10 domain schema and Convex functions (`accounts`, `agentRuntimes`, `browserSessions`, `briefings`, `conversations`, `desktop`, `environments`, `events`, `github`, `mcpCredentials`, `memory`, `notifications`, `projects`, `projectWorkspace`, `providerAccounts`, `snapshots`, `sync`, `teams`, `traces`, `turns`, `webhookState`, `workflows`).
  - Note: keep `analytics.impl.ts` / `accountBalances` / `referralStats` generic optional tables so self-hosters get full reactive sync without needing GCP Cloud SQL `oa_analytics`.
- **`packages/control-plane`** (from `src/server/` — ~92 of 97 files):
  - `SessionHub`, `OaWorkerProcess`, `DesktopHostHub`, `SandboxBridge`, `AcpRegistryService`, `AgentRuntimeStore`, `RuntimeHealthProbe`, `RemoteRuntimeAdapter`s (`DevinCloudAdapter`, `OpenClawGatewayAdapter`, `OpenAiCompatAgentAdapter`, `A2aAgentAdapter`, `ExternalSessionSync`), `BrowserSessionVault`, `TestTimeCapabilityService`, `CapabilityGrantService`, `HybridOffloadRouter`, `FireLoopMonitor`, `NostrIdentityService`, `AtifPrivacyService`, `UrlReaderService`, `BriefingService`, `WorkflowEngine`/`WorkflowService`/`WorkflowPrimitives`, `ProjectCoordinator`, `GoalVerifier`, `AutonomousOrchestrator`, `MemoryLedgerStore`, `MobilePushService`, `PreviewService`, `TerminalService`, `WorkspaceService`, `GitHub/GitLab/Jira/Linear` issue trackers & source control drivers, `OnePasswordSecretProvider`, `SideEffectOutbox`, `SyncTokenService`, and all `src/server/routes/*`.
  - **Key Refactor for Clean Boundary:** Extract hosted-specific seams into explicit Effect `ServiceMap.Service` interfaces with open defaults:
    - `AuthProvider` → open defaults: `DevLocalAuthLive`, `Nip98NostrAuthLive`, generic `OidcAuthLive`; private `openagents.com` plugs in `WorkOsHostedAuthLive`.
    - `SandboxProvisioner` → open defaults: `LocalOaWorkerLive`, `DockerSandboxLive`, `HttpSandboxBridgeLive`; private `openagents.com` plugs in `GcpCloudRunCanarySandboxLive`.
    - `HostedQuotaAndAbusePolicy` → open default: `PermissiveSelfHostPolicyLive` (with basic configurable limits); private `openagents.com` plugs in `HostedTierQuotaAndAbuseLive`.
    - `HostedCatalogOverlay` → open default: empty/self-hosted metadata; private `openagents.com` plugs in hosted `AgentReadyData`, legal/terms links, and marketing routes.
- **`packages/sandbox`** (from `src/sandbox/` + generic `Dockerfile.sandbox.base`):
  - `bridge-server.ts`, `convex-client.ts`, `preview-manager.ts`, `pty-manager.ts`, `provider-drivers.ts`, `workspace.ts`, `handoff.ts`, and sandbox CLI shims (`oa-chats.cjs`, `oa-desktop.cjs`, `oa-mcp.cjs`, `oa-workspace.cjs`, `git-credential-oa.cjs`).
  - **Huge win:** Inside `OpenAgentsInc/openagents`, the generic `Dockerfile.sandbox.base` builds `oa-worker` and `gitguard` directly from the same repo's `openagents/runtime/oa-worker.coax` and `openagents/workers/gitguard.coax` — zero manual copying of C artifacts across repos! (Note: GCP-specific `gcloud-metadata-shim.cjs` and pre-baking `openagents.com.bundle` move to the private hosted overlay Dockerfile!)
- **Public Verification & Evals (`web/evals/` + `web/scripts/`):**
  - `evals/ade-browser.eval.ts`, `evals/multirepo-truthfulness.eval.ts` (public fixtures), `evals/projects-workspace.eval.ts`, `scripts/check-architecture.mjs`, `scripts/check-ui-only.mjs`, `scripts/eval-*.mjs`, `scripts/prove-scenario.mjs`, `scripts/oa-project.mjs`, `scripts/openagents-mcp.mjs`.

---

### B. Keep Private in `OpenAgentsInc/openagents.com` (Thin Hosted SaaS Shell)

Everything left in `OpenAgentsInc/openagents.com` has a clear operational, security, or commercial reason to remain private:

| Category | Exact Files / Modules to Keep Private | Why Private |
|---|---|---|
| **1. Production Cloud Infrastructure & Canary CD** | `vercel.json`, `scripts/build-vercel.mjs`, `deploy/convex/*` (`setup-vm.sh`, `docker-compose.yml`, `backup-convex.sh`, `restore-drill-staging.sh`, systemd units), `deploy/sandbox/cloudbuild-canary.yaml`, `deploy/sandbox/README.md`, `scripts/deploy-convex-gcp.sh`, `scripts/deploy-sandbox-bridge.sh`, `scripts/verify-sandbox-canary.mjs`, hosted `Dockerfile.sandbox` overlay (GCP `gcloud-metadata-shim.cjs` + private repo warm cache) | Contains production GCP project topology (`openagentsgemini`, `us-central1`, VM names, IAP tunnel layout, backup buckets, Cloud Build triggers) and operational attack-surface details. |
| **2. Hosted Auth, Billing, Credits & Warehouse ETL** | `WorkOSService` production tenant/SSO/Pipes wiring (`WorkOsHostedAuthLive`), `scripts/sync-oa-analytics-to-convex.mjs`, `scripts/export-convex-analytics.mjs`, `scripts/migrate-neon-to-convex.mjs`, `deploy/convex/oa-analytics-tables.sql`, hosted Convex deployment wiring (`ConvexAdminClient` prod env config) | Production customer identity bindings, Cloud SQL financial/referral warehouse synchronization, and hosted credit/tier accounting. |
| **3. Hosted Retail Gateway, Quotas & Anti-Abuse** | Hosted LLM retail proxy/routing tables, per-tier rate limits, abuse/fraud detection rules, IP/account throttling, `ManagedPolicy` hosted enterprise overrides | Exposing anti-abuse thresholds and hosted gateway routing rules makes automated abuse trivial. |
| **4. Hosted Site Brand, Legal, Directory & Private Ops** | `openagents.com` marketing landing/pricing/legal/subprocessors pages, hosted `AgentReadyData` overrides, private customer/prod canary eval fixtures, internal operator runbooks, incident postmortems | Company brand/legal assets and internal operational records. |
| **5. Thin Production Composition Root** | `src/hosted/entry.server.ts`, `src/hosted/entry.client.ts`, `package.json` pointing at pinned `vendor/openagents/web/` submodule | Composes the open `@openagentsinc/control-plane` + `@openagentsinc/app` layers with the 4 private hosted service layers and builds `.vercel/output/`. |

---

### C. Clean Up / Retire Inside `OpenAgentsInc/openagents`

Consolidating into `openagents` also lets us remove legacy clutter that currently confuses humans and agents:

| Path in `OpenAgentsInc/openagents` | Current State | Consolidation Action |
|---|---|---|
| `apps/openagents-desktop/web-ui.tar.gz` & `web-ui.lock.json` | Pinned binary tarball from private repo (`b8db8f4`) | **Delete.** `apps/openagents-desktop/build.sh` builds directly from `web/apps/openagents-app` (`pnpm --dir web build:desktop`). |
| `apps/openagents-ios/web-ui.tar.gz` & `web-ui.lock.json` | Pinned binary tarball from private repo (`5656599`) | **Delete.** `apps/openagents-ios/generate.sh` builds directly from `web/apps/openagents-app` (`pnpm --dir web build:mobile`). |
| `apps/openagents-effect-spike/` | Early `@effect/ui` spike | **Delete.** Superseded completely by `web/apps/openagents-app`. |
| `apps/metaverse-web/` | 392 files of legacy Coax/WebGPU web app | **Archive or clearly quarantine** behind an explicit legacy boundary (`docs/REPO-MAP.md`) once `web/` is live; keep only shared Coax web/API/metaverse pieces still used by `coax/web/api/` and `everglade/`/`metaverse/`. |
| `apps/openagents-macos/` | Separate Antigravity-over-Tailscale macOS SwiftUI app | **Fold or clarify** per [`docs/2026-11-29-master-three-app-scope.md`](./2026-11-29-master-three-app-scope.md) ("One Desktop App"): absorb its Tailscale Host Server / NIP-44 direct-grant transport into `apps/openagents-desktop/` so there is literally one macOS app. |
| `apps/openagents-site/` | Static marketing landing page (`openagents.com`) | **Decide explicitly:** either keep public as lightweight static landing or move marketing copy to private `openagents.com` while `web/apps/openagents-app` serves the product app. |

---

## 6. Target Architecture & Monorepo Workspace Layout

### Keeping Coax/Native Builds Fast and Isolated

`OpenAgentsInc/openagents` was intentionally reset (`0b401561a0`) to stay Coax-first and avoid root-level Node/Rust bloat. Therefore, **do not put `package.json` or `node_modules/` at the repo root of `openagents`.**

Instead, isolate all TypeScript / Effect v4 / `@effect/ui` / Confect code inside a single bounded context directory **`web/`** registered in `contexts.txt`:

```text
OpenAgentsInc/openagents/                 # PUBLIC (Apache 2.0) — Single Source of Truth
├── coax/                                 # Coax compiler, stdlib, #authority web API
├── openagents/                           # oa-worker, gitguard, daemon, agent-core
├── psionic/                              # Local Metal/GPU inference & Inkling
├── protocols/nostr/                                # OpenAgents NIPs (NIP-ATIF, NIP-AGENT, NIP-CAP, NIP-EXT, NIP-VAULT)
├── pay/                                  # #authority payment & settlement rules
├── apps/
│   ├── openagents-desktop/               # ONE Desktop App (Swift/macOS + Coax + WKWebView -> web/apps/openagents-app)
│   ├── openagents-ios/                   # ONE Mobile App (Swift/iOS + Coax + WKWebView -> web/apps/openagents-app)
│   └── openagents-cli/                   # Native Coax CLI
└── web/                                  # NEW bounded context in contexts.txt (isolated pnpm-workspace.yaml!)
    ├── pnpm-workspace.yaml
    ├── package.json                      # pnpm verify (check, check:ui, check:arch, test, build:*)
    ├── packages/
    │   ├── effect-acp/                   # Pure Effect v4 ACP v1+v2 SDK (zero Zod)
    │   ├── effect-mcp/                   # Effect MCP 2026 server, Progressive Gateway, OAuth 2.1
    │   ├── openagents-shared/            # Schemas, wire codecs, policies (browser, capabilities, offload, ATIF)
    │   ├── openagents-ui/                # @effect/ui monochrome design system + Tailwind v4 tokens
    │   ├── openagents-confect/           # Confect v10 + Convex reactive schema & functions
    │   ├── openagents-control-plane/     # SessionHub, runtime adapters, vaults, workflows, HTTP routes, pluggable auth/sandbox
    │   └── openagents-sandbox/           # Sandbox bridge, preview/PTY manager, Dockerfile.sandbox.base
    ├── apps/
    │   └── openagents-app/               # ONE @effect/ui frontend (Web SSR/SPA + Desktop + Mobile bundles)
    ├── evals/                            # Public deterministic held-out evals (ade-browser, truthfulness, etc.)
    └── scripts/                          # desktop-host-bridge.mjs, check-ui-only, check-architecture, codegen

OpenAgentsInc/openagents.com/             # PRIVATE — Thin Hosted SaaS Deployment Shell
├── vendor/openagents/                    # Git submodule pinned to exact public OpenAgentsInc/openagents SHA
├── src/hosted/
│   ├── WorkOsHostedAuth.ts               # Implements public AuthProvider for openagents.com WorkOS tenant
│   ├── GcpCloudRunSandbox.ts             # Implements public SandboxProvisioner for Cloud Run canary pool
│   ├── HostedQuotaAndAbuse.ts            # Commercial tier quotas, rate limits, anti-abuse guards
│   ├── HostedCatalogOverlay.ts           # Hosted marketing/legal/AgentReady routes
│   └── entry.server.ts                   # Composes public control-plane + private hosted layers
├── deploy/                               # GCP Convex VM, Cloud Run canary CD, oa_analytics SQL DDL
├── scripts/                              # deploy-convex-gcp.sh, deploy-sandbox-bridge.sh, oa_analytics ETL, build-vercel.mjs
├── Dockerfile.sandbox                    # FROM public sandbox base + GCP ADC shim + private repo warm cache
└── vercel.json                           # Vercel Build Output API v3 deployment config
```

### Dependency & Build Graph

```mermaid
flowchart TD
  subgraph Public["OpenAgentsInc/openagents (Public, Apache 2.0)"]
    Coax["coax/ + openagents/ (oa-worker, gitguard, daemon)"]
    Shared["web/packages/openagents-shared + effect-acp + effect-mcp"]
    UI["web/packages/openagents-ui"]
    App["web/apps/openagents-app (@effect/ui)"]
    CP["web/packages/openagents-control-plane + confect + sandbox"]
    Desktop["apps/openagents-desktop (WKWebView + DesktopBridge)"]
    Mobile["apps/openagents-ios (WKWebView + MobileBridge)"]

    Shared --> App
    UI --> App
    Shared --> CP
    Coax --> Desktop
    Coax --> CP
    App -->|"pnpm build:desktop (no tarball!)"| Desktop
    App -->|"pnpm build:mobile (no tarball!)"| Mobile
    App -->|"Web SSR/SPA"| CP
  end

  subgraph Private["OpenAgentsInc/openagents.com (Private Hosted Shell)"]
    Submod["vendor/openagents (pinned SHA)"]
    Hosted["src/hosted/ (WorkOS, GCP Cloud Run, Quotas/Abuse, Brand)"]
    Ops["deploy/ + vercel.json + oa_analytics ETL"]
    Prod["https://openagents.com (Vercel + GCP Convex + Cloud Run)"]

    Submod -.->|"pins"| Public
    Submod --> Hosted
    Hosted --> Prod
    Ops --> Prod
  end
```

---

## 7. How Private `openagents.com` Should Consume Public `openagents`

| Pattern | Pros | Cons | Verdict |
|---|---|---|---|
| **Option A: Pinned Git Submodule (`vendor/openagents`) + pnpm workspace** | Zero npm publish lag; atomic 1-commit rollback on `openagents.com`; Vercel clones public submodules natively with zero extra tokens; full TypeScript go-to-definition across hosted + core in one editor; works offline. | Developers running `openagents.com` run `git submodule update --init` once (or `git clone --recursive`). | **Recommended for Day 1.** Fastest loop, zero registry ceremony. |
| **Option B: Published `@openagentsinc/*` npm packages** | Clean semver consumption for external developers (`@openagentsinc/effect-acp`, `@openagentsinc/effect-mcp`, `@openagentsinc/ui`). | Adds publish/version-bump lag to every hosted bugfix if `openagents.com` depends on npm releases. | **Layer on in Phase 5** for external library consumers; don't gate `openagents.com` deploys on npm publishes. |
| **Option C: Private fork of `openagents`** | Single repo for hosted deploys. | Reintroduces constant merge/rebase tax and accidental private-into-public leakage risk. | **Reject.** Submodule + DI layers is strictly cleaner. |

---

## 8. Pre-Publicity Security & Sanitization Checklist (Mandatory Before Phase 2)

**Never push raw `openagents.com` git history into `OpenAgentsInc/openagents`.** Migrate via clean-history curated import commits after running every check below:

1. **Secret & Identifier Scan:** Run full `gitleaks` / `trufflehog` plus targeted regex audit over every file slated for public move. Verify zero API keys, webhook secrets, OAuth client secrets, JWT signing keys, or session cookies exist in code, tests, snapshots, or docs.
2. **Scrub Hosted Infra Identifiers:** Remove hardcoded GCP project IDs (`openagentsgemini`), internal Cloud Run URLs, staging/prod Convex deployment URLs, WorkOS org/client IDs, and internal VM hostnames — replace with documented env vars (e.g. `OA_CONVEX_URL`, `OA_SANDBOX_BRIDGE_URL`, `OA_AUTH_PROVIDER`).
3. **Scrub Private Repo References from `Dockerfile.sandbox`:** Replace `COPY build/openagents.com.bundle` and private repo pre-bake with optional build args (`ARG OA_PREBAKE_REPOS=""`) in the public `Dockerfile.sandbox.base`; keep `openagents.com.bundle` strictly in the private hosted overlay `Dockerfile.sandbox`.
4. **Audit `docs/` and `evals/`:** Move only public product/architecture/protocol docs and synthetic/public eval fixtures. Keep any doc referencing private customer data, internal metrics, security postmortems, or private billing figures in `openagents.com`.
5. **License Headers & Third-Party Attribution:** Confirm all dependencies in `web/package.json` (`effect`, `@effect/ui`, `@confect/*`, `convex`, `tailwindcss`, `vite`, `ghostty-vt` WASM) are Apache-2.0 compatible (and note `@workos-inc/node` moves ONLY to private `openagents.com` `package.json`, keeping the public repo 100% free of commercial auth vendor dependencies!).

---

## 9. Phased Consolidation Plan (Zero Downtime)

Execute in six crisp, reversible stages — starting **after Epic `#57` (`#49`–`#56`) closes cleanly** so in-flight branches aren't disrupted:

| Phase | Goal | Deliverable & Verification Gate |
|---|---|---|
| **Phase 0: Freeze & Audit** | Finish Epic `#57` on `openagents.com`, then freeze new cross-repo bridge contract edits during cutover. | Epic `#57` closed; sanitization grep + `gitleaks` report clean. |
| **Phase 1: Carve Extension Seams (in `openagents.com`)** | Extract `AuthProvider`, `SandboxProvisioner`, `HostedQuotaAndAbusePolicy`, and `HostedCatalogOverlay` Effect `ServiceMap.Service` interfaces inside `openagents.com` while keeping all existing runtime behavior identical. | `pnpm verify` 100% green; zero production behavior change on `openagents.com`. |
| **Phase 2: Establish `web/` Bounded Context in `OpenAgentsInc/openagents`** | Add `web` to `openagents/contexts.txt` and `docs/REPO-MAP.md`. Import clean-history `packages/*`, `apps/openagents-app`, `evals/`, and `scripts/` under `web/`. Remove `@workos-inc/node` and hosted infra from public `web/package.json`. Add self-host `README.md` (`pnpm --dir web dev` + Docker sandbox). | `pnpm --dir web verify` 100% green inside `OpenAgentsInc/openagents`; `coax/web/tool.sh layer-check` passes; `coax/build.sh` remains untouched. |
| **Phase 3: Cut Desktop & iOS Directly onto `web/`** | Update `apps/openagents-desktop/build.sh` and `apps/openagents-ios/generate.sh` to invoke `pnpm --dir web build:desktop` / `build:mobile` directly. Delete `web-ui.tar.gz`, `web-ui.lock.json`, and `apps/openagents-effect-spike/`. | Desktop `--minimal` build + `v1-bundle-check` pass from pure public source; iOS build + tests pass from pure public source. |
| **Phase 4: Flip `OpenAgentsInc/openagents.com` to Thin Hosted Shell** | Add `vendor/openagents` submodule, wire `src/hosted/entry.server.ts` composing public `@openagentsinc/control-plane` + `@openagentsinc/app` with private `WorkOS`, `GCP Cloud Run`, `oa_analytics` ETL, and hosted branding/quotas. Delete duplicated migrated `src/` copies from `openagents.com`. | Full Vercel preview + staging canary + production Cloud Run canary (`scripts/verify-sandbox-canary.mjs`) + live Chrome smoke pass with zero regressions. |
| **Phase 5: Ecosystem Packaging & Legacy Cleanup** | Optionally publish `@openagentsinc/effect-acp`, `@openagentsinc/effect-mcp`, and `@openagentsinc/ui` to npm from `OpenAgentsInc/openagents`; archive/quarantine superseded `apps/metaverse-web/` pages and fold `apps/openagents-macos/` Tailscale host into `apps/openagents-desktop/`. | Published packages verified; `docs/REPO-MAP.md` and `AGENTS.md` updated across both repos. |

---

## 10. Open Decisions for Owner Sign-Off

Before executing Phase 1–4, confirm these four product/governance choices:

1. **License of the Control Plane & Confect Backend:** Keep 100% of `OpenAgentsInc/openagents` under **Apache 2.0** (maximizes contributor adoption, trust, and alignment with the existing repo `LICENSE`), or carve out any enterprise features under a separate commercial license inside private `openagents.com`? *(Recommended: pure Apache 2.0 in `openagents`; any future enterprise SSO/SCIM/compliance layers stay in private `openagents.com`.)*
2. **Marketing Site (`apps/openagents-site/`):** Keep the static `openagents.com` landing page in public `openagents` or consolidate all `openagents.com` marketing/pricing/legal pages into private `openagents.com`? *(Recommended: move marketing/pricing/legal to private `openagents.com` so copy/launch iterations stay decoupled from the open-source engine.)*
3. **Standalone Public npm Releases:** Should `@openagentsinc/effect-acp` and `@openagentsinc/effect-mcp` be published to npm as standalone open-source libraries in Phase 5? *(Recommended: yes for `@openagentsinc/effect-acp` — zero-Zod pure Effect v4 ACP v1+v2 is immediately valuable to the ACP and Effect ecosystems.)*
4. **Timing Relative to Epic `#63` (Desktop/Mobile Split):** Consolidating `web/` into `OpenAgentsInc/openagents` **before** executing Epic `#63` (`#58`–`#66`) avoids doing two-repo lockstep sync across Desktop, Mobile, and Web during `#63`. *(Recommended: finish Epic `#57` → execute Consolidation Phases 1–4 → execute Epic `#63` cleanly inside the single monorepo!)*
