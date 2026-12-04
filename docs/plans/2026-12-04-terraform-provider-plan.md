# OpenAgents Terraform Provider Plan (`openagentsinc/openagents`)

- **Date:** 2026-12-04
- **Baseline commit:** `b6389c7a53` (`origin/main`)
- **Status:** Drafted & ready for phased execution
- **Reference studied:** [Anthropic Terraform Provider Docs](https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/terraform) (`terraform`, `authentication`, `behavior`, `operations`) and [`anthropics/terraform-provider-anthropic`](https://github.com/anthropics/terraform-provider-anthropic)
- **Target Provider Repository:** `OpenAgentsInc/terraform-provider-openagents` (public, Apache-2.0)
- **Target Registry Address:** `openagentsinc/openagents` (HashiCorp Terraform Registry + OpenTofu Registry)

---

## 1. Thesis & Why This Matters

**Agents are infrastructure.** Teams should be able to declare OpenAgents teams, projects, sandbox environments, agent definitions, pluggable ACP/model runtimes, skills, memory ledgers, scoped OAuth/MCP connector mounts, capability grants, enterprise managed policies, service accounts, OIDC federation rules, and scheduled/event-driven workflows in HCL — versioned in Git, reviewed in pull requests with `terraform plan`, pinned in `.terraform.lock.hcl`, and reconciled continuously for drift.

Studying Anthropic's public-beta Terraform provider (`anthropics/terraform-provider-anthropic`) surfaces both the **table-stakes operational contracts** enterprises expect from an agent IaC provider and the **strategic advantages** OpenAgents already holds by design:

| Dimension | Anthropic (`anthropics/anthropic`) | OpenAgents (`openagentsinc/openagents`) |
| --- | --- | --- |
| **Core stack** | Go + `terraform-plugin-framework` (Protocol v6), `anthropic-sdk-go/v2`, Terraform >= 1.11 | Go + `terraform-plugin-framework` (Protocol v6), typed Go client generated/synced from Effect `Schema` / OpenAPI 3.1, Terraform >= 1.11 + OpenTofu >= 1.11 |
| **Model / harness lock-in** | Claude models & Claude Managed Agents only | **Multi-provider & multi-harness**: native `oa-worker`, 40+ Official ACP Registry agents (`AgentRuntime`), BYOK (`google`, `openai`, `anthropic`, `fireworks`, `psionic`, `subq`), `openai_compat`, `a2a` |
| **Deployment topology** | Anthropic cloud (+ AWS / GCP / Bedrock clouds) | **Hosted (`https://openagents.com`) AND self-hosted `apps/web/` control plane** (`base_url`), plus hybrid cloud + enrolled `desktop` hosts & local Psionic offload |
| **Automation & scheduling** | `anthropic_beta_deployment` (scheduled runs) | Existing durable **`effect/workflow`** workflows (`cron`, `every`, `daily`, `webhook`, `github_pr`, `github_issue`), project routines, and PR automation |
| **Security & governance** | Org workspaces, WIF OIDC, CMEK, deletion protection, write-only `_wo` secrets | All of the above **plus** NIP-CAP separated authority grants (`reads`, `writes`, `network`, `process`, `delegates`), enterprise `ManagedPolicy`, scoped OAuth/MCP mounts (`account`/`team`/`project`), and hash-chained memory with fail-closed secret scanning |
| **Billing / spend guardrails** | `anthropic_beta_spend_limit` | USD credit budgets & spend caps per team/project/service account (v1.0 USD credits only — zero sats/crypto in v1 provider billing resources) |

---

## 2. Behavioral Contracts Learned from Anthropic (Must-Have Invariants)

Anthropic's Terraform provider docs codify hard-won Terraform operational invariants. OpenAgents MUST adopt every one of these from `v0.1.0`:

1. **Mandatory Scope Pinning (`organization_id` / `team_id`, optional `project_id`)**
   - Every `provider "openagents" {}` block pins the target tenant (`team_id` or `organization_id`, and optionally `project_id`).
   - Before planning or applying, the provider calls `GET /api/v1/auth/context` and **refuses to proceed** if the active credential belongs to a different organization, team, or project.
   - Provider-block pinning reads ONLY from the provider block (never silently overridden by env vars meant for credential selection).

2. **Explicit, Deterministic Credential Lookup Order**
   1. `profile`, `api_key`, or `auth_token` explicitly set on the `provider "openagents"` block (if `profile` is set, ignore all env credentials; never recommend hardcoding secrets in `.tf` files because they land in plan files).
   2. `OPENAGENTS_API_KEY` environment variable (scoped `oa_key_` agent/service-account key).
   3. `OPENAGENTS_AUTH_TOKEN` environment variable (short-lived bearer / WorkOS / WIF access token).
   4. Profile named by `OPENAGENTS_PROFILE`.
   5. Workload Identity Federation (WIF) environment variables (`OPENAGENTS_WIF_*`).
   6. Active `openagents` CLI profile (`~/.openagents/profiles/<active>.json`, created by `openagents login`).

3. **Workload Identity Federation (WIF) Profile Caching for CI/CD**
   - `terraform apply` authenticates **twice** (once for plan, once for apply). GitHub Actions OIDC tokens are single-use by default; exchanging raw env vars fails on the second leg unless the exchanged short-lived access token is cached in a federation profile (`~/.openagents/profiles/<name>.json`, mode `0600`).
   - Federation rules MUST prefer immutable numeric ID claims (`repository_id`, `repository_owner_id`, `ref`, `event_name`) over mutable repo names or multi-format `sub` strings, and the API MUST reject unscoped shared-issuer rules (e.g., GitHub Actions / GitLab.com without an owner/repo claim).

4. **Two-Step Deletion Protection (`deletion_protection = true` by Default)**
   - Stateful/high-blast-radius resources (`openagents_team`, `openagents_project`, `openagents_agent`, `openagents_environment`, `openagents_service_account`, `openagents_federation_rule`, `openagents_skill`, `openagents_memory_store`, `openagents_workflow`) default to `deletion_protection = true` (including on `import`).
   - The provider checks `deletion_protection` from **prior state**, not only planned config — so deleting a `.tf` block or flipping `deletion_protection = false` in the same apply as a destroy/replacement **fails safely**.
   - Destroying or replacing a protected resource requires: (a) set `deletion_protection = false` and `terraform apply`, then (b) `terraform destroy` or replace, then (c) restore `deletion_protection = true`.

5. **Write-Only Secret Arguments (`*_wo` + `*_wo_version`) & Ephemeral Variables (Terraform >= 1.11)**
   - Secrets NEVER enter `.tfstate` or saved plans: provider API keys (`api_key_wo`), MCP/vault credentials (`token_wo`, `client_secret_wo`, `secret_value_wo`), webhook signing secrets (`secret_wo`), and telemetry destination auth headers (`headers_wo`).
   - Every `*_wo` field has a companion `*_wo_version` (int/string) attribute; rotating a secret means passing the new ephemeral value and bumping `*_wo_version`.
   - Document `variable "..." { ephemeral = true }` for every secret input.

6. **Monotonic Versioning & Pinning for Agents and Skills**
   - Every mutation to `openagents_agent` publishes a new immutable server-side `version` (`1, 2, 3, ...`), exported as a computed attribute.
   - Downstream references (`openagents_workflow`, `openagents_routine`, multiagent `subagents`) can bind:
     - `version = openagents_agent.reviewer.version` (auto-rolls forward when the agent changes),
     - a literal `version = 3` (strictly pinned), or
     - omit `version` (uses latest at bind time / stays pinned unless explicitly updated).
   - `openagents_skill` supports `file { path = "...", source = "..." | content = "..." }` blocks: `source` stores only its SHA-256 hash in state (supporting binary assets), warns on out-of-band versions ("Skill changed outside Terraform"), and publishes a new `latest_version_id` on change.

7. **Safe Handling of Agent-Mutated State, Partial Failures & Imports**
   - **Agent-edited memory:** `openagents_memory_fact` documents `lifecycle { ignore_changes = [content] }` when agents update facts during live sessions so `terraform apply` does not clobber runtime learning.
   - **No blind retries on `Create`:** After a 5xx or dropped connection on `POST`, the provider does NOT blindly retry create (which risks duplicates) unless an explicit `Idempotency-Key` guarantees exactly-once semantics; otherwise it directs the operator to check and `import`.
   - **Universal `import` + config generation:** Every resource implements `ImportState` so `import { to = ... id = ... }` and `terraform plan -generate-config-out=generated.tf` work cleanly (leaving write-only secrets, skill file payloads, and sensitive URLs intentionally omitted to be filled in).
   - **Sessions are NOT Terraform resources:** Ephemeral conversations/turns are never Terraform resources. Instead, configs emit structured outputs (`agent_id`, `agent_version`, `environment_id`, `project_id`, `session_request` JSON) for SDKs/CLI/workflows to start sessions.
   - **Structured diagnostics & redaction:** Every API error surfaces `{ message, type/code, endpoint, request_id }`. `TF_LOG_PROVIDER=DEBUG` logs request/response traces with all auth headers, tokens, API keys, and schema-sensitive attributes redacted.

---

## 3. Mapping OpenAgents Existing Control Plane to Terraform Resources

OpenAgents already implements most of the underlying persistence and HTTP control plane in `apps/web/confect/tables/`, `packages/shared/src/`, and `apps/web/src/server/routes/`. The table below maps every planned Terraform resource to what already exists on `origin/main` and the exact gaps to close:

| Planned Terraform Resource | Existing OpenAgents Tables / Schemas | Existing HTTP Routes (`apps/web/src/server/`) | Destroy Semantics | Gaps to Close for Terraform |
| --- | --- | --- | --- | --- |
| `openagents_environment` | `confect/tables/environments.ts`, `packages/shared/src/environments.ts` (`SandboxEnvironment`) | `GET/POST /api/environments`, `DELETE /api/environments/:id` (`apiRoutes.ts`) | Delete environment (refuse on built-ins like `env_empty`) | Add `GET /api/v1/environments/:id`, `PATCH`, networking policy (`unrestricted` / `limited` + `allowed_hosts` + `allow_package_managers`), `Idempotency-Key` |
| `openagents_agent` | *(Partial)* `openagents.json` (`coordinator`/`thread`/`pathScope`), `packages/agent/src/OpenAgentsEngine.ts`, `confect/tables/projects.ts` | *(None — currently embedded in project/session launch)* | Archive agent permanently (and pause its workflows/routines) | **New first-class `agents` + `agentVersions` tables & `/api/v1/agents` CRUD** (name, description, model, provider/harness, runtime_id, system prompt, tools, MCP/connector mounts, skills, multiagent subagents, capability_grant_id, monotonic `version`) |
| `openagents_project` | `confect/tables/projects.ts`, `packages/shared/src/teams-projects.ts` | `GET/POST /api/projects`, `GET/PATCH/DELETE /api/projects/:id` (`projectsRoutes.ts`) | Archive project permanently | Stabilize under `/api/v1/projects`, expose `status` (`active`/`archived`), ensure clean `DELETE`/archive semantics & `ETag` |
| `openagents_agent_runtime` | `confect/tables/agentRuntimes.ts`, `packages/shared/src/agent-runtimes.ts` (`native`, `acp_registry`, `acp_local`, `acp_remote`, `openai_compat`, `a2a`) | `GET/POST /api/runtimes`, `GET/PATCH/DELETE /api/runtimes/:id`, `/api/runtimes/offload-policy` (`runtimeRoutes.ts`) | Delete runtime registration | Expose under `/api/v1/runtimes`, make remote auth tokens write-only (`auth_token_wo`), support `openagents_offload_policy` singleton |
| `openagents_workflow` | `confect/tables/projectWorkflows.ts`, `packages/shared/src/workflows.ts` (`cron`, `every`, `daily`, `webhook`, `github_pr`, `github_issue`) | `GET/POST /api/projects/:projectId/workflows`, `GET/PATCH/DELETE .../:workflowId` (`workflowRoutes.ts`) | Archive/disable workflow (cancels future triggers) | Bind optional `agent_id` + `agent_version`, expose read-only `status` (`active`/`paused`) + `paused_reason`, write-only webhook signing secret `webhook_secret_wo` |
| `openagents_routine` | `confect/tables/projectRoutines.ts` | `POST /api/projects/:id/routines`, `PATCH/DELETE .../:routineId` (`projectsRoutes.ts`) | Delete/archive routine schedule | Add `GET /api/v1/projects/:id/routines/:routineId` and `agent_id`/`agent_version` binding |
| `openagents_provider_account` | `confect/tables/providerAccounts.ts`, `providerAccountSecrets.ts`, `ProviderVaultCrypto.ts` | `GET /api/provider-accounts`, `POST /api/provider-accounts/api-key`, `DELETE /api/provider-accounts/:id` (`providerAccountRoutes.ts`) | Delete provider account & encrypted key | Add `GET /api/v1/provider-accounts/:id` & `PATCH` rotation endpoint accepting write-only `api_key_wo` (never returning key plaintext) |
| `openagents_oauth_connection` & `openagents_connector_mount` | `confect/tables/oauthConnections.ts`, `connectorMounts.ts`, `projectConnectorOverrides.ts`, `packages/shared/src/scoped-connectors.ts` | `/api/oauth-connections/*`, `/api/scopes/:scope/:scopeId/connectors/*` (`scopedConnectorsRoutes.ts`) | Delete mount / revoke service-account connection | Add `GET` by ID, write-only `credentials_wo` for service-account connections (`POST /api/oauth-connections/:provider/service-account`), `project_connector_override` resource |
| `openagents_mcp_credential` | `confect/tables/mcpCredentials.ts`, `apps/web/src/mcp/CredentialVault.ts` | MCP Gateway routes (`GatewayRoutes.ts`) | Delete credential | Expose `/api/v1/mcp-credentials` CRUD with write-only `token_wo` / `client_secret_wo` + `*_wo_version`, matched by `mcp_server_url` |
| `openagents_skill` | `.agents/skills/*/SKILL.md` format (convention exists; no control-plane store yet) | *(New)* | Delete skill and all versions | **New `skills` + `skillVersions` tables + blob storage & `/api/v1/skills` CRUD** with `SKILL.md` frontmatter validation and SHA-256 content addressing |
| `openagents_memory_store` & `openagents_memory_fact` | `confect/tables/memoryFacts.ts`, `memoryEvents.ts`, `packages/shared/src/memory-ledger.ts` | `/api/memory/facts`, `/api/memory/verify`, `/api/projects/:id/memory` (`memoryChatInternalRoutes.ts`) | Delete fact/store (tombstone in hash-chained ledger) | Add named `memoryStores` scoping + `GET/PUT/DELETE /api/v1/memory-stores/:storeId/facts/:factId` preserving hash-chain verification & secret scanner |
| `openagents_capability_grant` | `packages/shared/src/capability-grants.ts` (NIP-CAP: `reads`, `writes`, `network`, `process`, `delegates`, `allowedPaths`, `allowedHosts`, `maxCallsPerRun`) | `capabilityRoutes.ts` | Revoke grant | Expose clean `/api/v1/capability-grants` CRUD with explicit `purpose` (`evaluation`/`operational`) and immutable audit log |
| `openagents_managed_policy` | `packages/shared/src/managed-policy.ts` (`maxRuntimeMode`, `allowedProviders`, `allowedRuntimes`, `allowCustomLocalAcp`, `disableWebhooks`, `lockedSettings`) | `ManagedPolicy.ts` (currently env/file loaded) | Reset org/team policy to unmanaged | Persist org/team-scoped `managedPolicies` in Confect + `/api/v1/managed-policy` CRUD for `org:admin` |
| `openagents_team` & `openagents_team_member` | `confect/tables/teams.ts`, `teamMembers.ts`, `teamInvitations.ts`, `WorkOSContract.ts` | `GET/POST /api/teams`, `GET/PATCH/DELETE /api/teams/:id`, `.../members` (`teamsRoutes.ts`) | Archive team / remove member | Align role changes & member lookup by email/accountId; add `openagents_organization_user` data source |
| `openagents_service_account` & `openagents_team_service_account` | `docs/auth/identity-and-methods.md` (`acct_`, `oa_key_`), `apps/cli/agent.coax`, `runtime/cloud/agent-wire.coax` | Coax account API `/settings/agents` (`agent-wire.coax`) | Archive service account permanently / remove from team | **Unify in Control Plane `/api/v1/service-accounts`** with team memberships, roles (`team_developer`, `team_admin`, `team_viewer`), and `create_before_destroy` rename safety |
| `openagents_federation_issuer`, `openagents_federation_rule`, `openagents_federation_rule_team` | *(New — builds on `apps/web/src/server/Auth.ts` + `/.well-known/jwks.json`)* | *(New)* | Archive issuer/rule permanently; disable rule in team | **New OIDC WIF tables & `/api/v1/federation/*` + `POST /api/v1/auth/wif/exchange`** with OIDC discovery JWKS, claim matching, and refusal to archive issuer/SA while active rules reference them |
| `openagents_telemetry_destination` | `confect/tables/atifTraces.ts`, `apps/web/src/server/TraceArchiveStore.ts`, `apps/web/src/mcp/Telemetry.ts` | `traceRoutes.ts` (`/api/v1/traces/*`) | Delete destination | **New `telemetryDestinations` table & `/api/v1/telemetry-destinations` CRUD** for OTel/ATIF push export with write-only `headers_wo` |
| `openagents_webhook` | `confect/tables/webhookDeliveries.ts`, `webhookState.ts` | `projectAutomationRoutes.ts`, `workflowRoutes.ts` | Delete webhook | **New `/api/v1/webhooks` CRUD** for outbound org/team/project event webhooks with write-only `secret_wo` |
| `openagents_spend_limit` | `confect/tables/accountBalances.ts`, `creditLedger.ts`, `CreditLedgerService.ts` | `/api/credits/status` (`githubAuthRoutes.ts`) | Remove override (revert to default cap) | **New `/api/v1/spend-limits` CRUD** enforcing USD credit caps (`monthly_usd_limit`, `daily_usd_limit`, `alert_threshold_pct`) — strictly USD credits |
| `openagents_desktop_host_grant` | `confect/tables/desktopHosts.ts`, `desktopGrants.ts` | `desktopHostRoutes.ts` (`/api/desktop/hosts/:id/grants`) | Revoke host grant | Clean `GET/PUT/DELETE /api/v1/desktop/hosts/:id/grants` for declarative hybrid desktop delegation |

---

## 4. Architecture & Repository Design

### 4.1 Repository Topology (Aligned with Multi-Repo Extraction)

Consistent with [2026-12-02-multi-repo-extraction-plan.md](2026-12-02-multi-repo-extraction-plan.md), the Terraform provider lives in its own **public, Apache-2.0 repository** with zero cyclic dependencies:

```text
OpenAgentsInc/openagents (this repo)
├── packages/shared/src/control-plane/   # Effect Schemas for /api/v1/* contracts
├── apps/web/confect/                    # Confect/Convex tables & mutations
├── apps/web/src/server/routes/v1/       # Versioned REST Control-Plane API (/api/v1/*)
├── protocols/openapi/control-plane-v1.json  # Generated OpenAPI 3.1 contract (checked in CI)
└── apps/cli/                            # `openagents login --profile`, `profile activate`, `auth status`

        │  publishes OpenAPI 3.1 contract + versioned /api/v1/* API
        ▼

OpenAgentsInc/terraform-provider-openagents (new public repo)
├── main.go                              # Protocol v6 plugin server (`providerserver.Serve`)
├── internal/
│   ├── client/                          # Typed Go HTTP client (retries on GET/idempotent only,
│   │                                    # request_id surfacing, auth chain, WIF token cache, redaction)
│   ├── provider/                        # Provider schema, pre-flight org/team/project pin check
│   ├── modifiers/                       # Shared DeletionProtection, WriteOnlyVersion, SemanticJSON
│   ├── resources/                       # One package per resource (`agent`, `environment`, `project`, ...)
│   └── datasources/                     # Read-only lookups (`models`, `acp_registry`, `team`, ...)
├── examples/                            # Runnable HCL examples (quickstart, coding-agent, wif-ci, self-hosted)
├── docs/                                # Generated by `terraform-plugin-docs` for Terraform Registry
├── .goreleaser.yml                      # Cross-compiled signed release binaries + checksums
└── terraform-registry-manifest.json     # Protocol 6.0 manifest
```

### 4.2 Why Go + `terraform-plugin-framework` (Not Coax or TypeScript)?

- Terraform and OpenTofu execute providers as local binaries speaking **Terraform Plugin Protocol v6 (gRPC)**.
- HashiCorp's official `github.com/hashicorp/terraform-plugin-framework` (Protocol v6) is the only SDK with native, first-class support for:
  - **Write-only attributes** (`WriteOnly: true` introduced in Terraform 1.11),
  - **Ephemeral values & resources**,
  - **Plan modifiers** (essential for state-backed `deletion_protection`, `RequiresReplace`, `UseStateForUnknown`),
  - **`terraform-plugin-testing`** acceptance test harness (multi-step apply, drift detection, `ConfigPlanChecks`, `ExpectError`, `ImportStateVerify`, state-file secret assertions),
  - **`terraform-plugin-docs`** automatic Registry documentation generation, and
  - Standard GoReleaser + GPG release workflow required by the **HashiCorp Terraform Registry** and **OpenTofu Registry**.
- Because `terraform-provider-openagents` lives in its own Go repository and communicates solely over HTTP with `OpenAgentsInc/openagents`'s versioned `/api/v1/*` Control-Plane API, it keeps `OpenAgentsInc/openagents` 100% clean of Go build chains while still adhering strictly to contract-first schemas in `packages/shared/` and `protocols/openapi/`.

### 4.3 Control-Plane API Contract Rules (`/api/v1/*`)

Every endpoint consumed by the Terraform provider MUST satisfy these API invariants before a resource ships:

1. **Full CRUD + Stable Opaque IDs:** `POST /api/v1/<plural>`, `GET /api/v1/<plural>/:id`, `PATCH /api/v1/<plural>/:id` (or `PUT` where full replacement is cleaner), `DELETE /api/v1/<plural>/:id`, and paginated `GET /api/v1/<plural>`.
2. **Uniform Error Envelope & Request Tracing:** Every response carries `X-Request-Id`. Every 4xx/5xx returns:
   ```json
   {
     "error": {
       "type": "conflict | not_found | forbidden | validation_error | rate_limited | internal_error",
       "code": "agent_name_taken",
       "message": "Human-readable remediation message",
       "request_id": "req_01J..."
     }
   }
   ```
3. **Clear 404 vs. 403 Semantics:** Never mask a `403 Forbidden` (missing `org:admin` scope) as `404 Not Found` if it can be distinguished safely, OR document explicitly when the provider must stop with `"Cannot tell whether the resource exists"` rather than silently scheduling recreation (matching Anthropic's fail-safe state protection rule).
4. **Archive vs. Hard-Delete Distinction:** Resources that archive (`team`, `project`, `agent`, `service_account`, `federation_issuer`, `federation_rule`, `workflow`) return `status: "archived"` (or 404 on active GET unless `?include_archived=1`) so Terraform knows an externally archived object is gone and proposes recreation only when authorized.
5. **No Secret Echoing:** Write-only secret endpoints NEVER return secret plaintext on `GET`, `POST`, or `PATCH`; they return metadata only (`has_secret: true`, `secret_fingerprint`, `updated_at_ms`).
6. **Idempotency on Create:** Support `Idempotency-Key` header (24h window) on `POST` endpoints; in the Go client, still refuse blind retries on ambiguous 5xx without an idempotency match.
7. **Self-Hosted Parity:** Every `/api/v1/*` endpoint works identically on hosted `https://openagents.com` AND local/self-hosted `apps/web/` (`http://127.0.0.1:5173` or custom domain).

---

## 5. Target HCL Ergonomics (Concrete Examples)

### 5.1 Quickstart: Sandbox Environment + Versioned Agent

```hcl
terraform {
  required_version = ">= 1.11"
  required_providers {
    openagents = {
      source  = "openagentsinc/openagents"
      version = "~> 0.1"
    }
  }
}

variable "team_id" {
  type = string
}

provider "openagents" {
  # Pins all operations to one team; pre-flight checks fail if credentials
  # belong to another team. Set `base_url` to target a self-hosted apps/web/.
  team_id = var.team_id
}

resource "openagents_environment" "sandbox" {
  name        = "quickstart-sandbox"
  description = "Isolated cloud container for repo work."
  image       = "oa-sandbox:trixie-coax"

  repos = [
    {
      slug = "acme/backend"
      ref  = "main"
    }
  ]

  networking = {
    mode                   = "limited"
    allow_package_managers = true
    allowed_hosts          = ["api.github.com"]
  }
}

resource "openagents_agent" "triage" {
  name        = "support-triage"
  description = "Triages incoming GitHub issues and opens draft PRs."

  model = {
    provider = "google"
    id       = "gemini-4-neon"
    effort   = "medium"
  }

  harness = "oa-worker"
  system  = "You triage support tickets concisely and never push directly to main."

  path_scope = {
    forbidden_path_globs = [".env", ".env.*", "**/*.pem", "**/*.key"]
  }

  capability_grant = {
    reads     = true
    writes    = true
    network   = false
    process   = true
    delegates = false
  }
}

output "agent_id" {
  value = openagents_agent.triage.id
}

output "agent_version" {
  value = openagents_agent.triage.version
}

output "environment_id" {
  value = openagents_environment.sandbox.id
}
```

### 5.2 Multi-Provider ACP Runtime + Scheduled Workflow + Write-Only Secrets

```hcl
variable "anthropic_api_key" {
  type      = string
  ephemeral = true
}

resource "openagents_provider_account" "anthropic_byok" {
  provider_kind      = "anthropic"
  label              = "prod-anthropic"
  api_key_wo         = var.anthropic_api_key
  api_key_wo_version = 1
}

resource "openagents_agent_runtime" "claude_acp" {
  name        = "claude-acp-cloud"
  kind        = "acp_registry"
  registry_id = "claude-acp"
  host_scope  = "cloud"
}

resource "openagents_project" "payments" {
  name                   = "payments-service"
  default_environment_id = openagents_environment.sandbox.id
  visibility             = "team"
}

resource "openagents_workflow" "nightly_audit" {
  project_id = openagents_project.payments.id
  name       = "nightly-security-audit"

  agent = {
    id      = openagents_agent.triage.id
    version = openagents_agent.triage.version # Tracks new agent versions automatically
  }

  runtime_id       = openagents_agent_runtime.claude_acp.id
  execution_target = "cloud"

  trigger = {
    kind            = "cron"
    cron_expression = "0 3 * * *"
    timezone        = "UTC"
  }
}
```

### 5.3 Team + GitHub Actions Workload Identity Federation (Admin Bootstrap)

```hcl
provider "openagents" {
  alias           = "admin"
  organization_id = var.organization_id
  profile         = "admin" # From `openagents login --profile admin --scope org:admin`
}

resource "openagents_team" "research" {
  provider = openagents.admin
  name     = "research"
  slug     = "research"
}

resource "openagents_service_account" "ci" {
  provider    = openagents.admin
  name        = "research-ci"
  description = "Deploys research team agents from GitHub Actions."

  lifecycle {
    create_before_destroy = true
  }
}

resource "openagents_team_service_account" "ci" {
  provider           = openagents.admin
  team_id            = openagents_team.research.id
  service_account_id = openagents_service_account.ci.id
  team_role          = "admin"
}

resource "openagents_federation_issuer" "github" {
  provider   = openagents.admin
  name       = "github-actions"
  issuer_url = "https://token.actions.githubusercontent.com"
}

resource "openagents_federation_rule" "deploy" {
  provider  = openagents.admin
  name      = "research-deploy"
  issuer_id = openagents_federation_issuer.github.id
  team_id   = openagents_team.research.id

  match = {
    claims = {
      repository_id       = var.github_repository_id
      repository_owner_id = var.github_repository_owner_id
      ref                 = "refs/heads/main"
      event_name          = "push"
    }
  }

  oauth_scope        = "team:developer"
  service_account_id = openagents_service_account.ci.id
}
```

---

## 6. Phased Implementation Plan

### Phase 0 — Control-Plane API & CLI Auth Foundations (in `OpenAgentsInc/openagents`)

**Goal:** Make OpenAgents' Effect/Confect control plane cleanly consumable by any IaC client (Terraform, OpenTofu, SDKs, CLI) with rock-solid auth, versioning, and error contracts.

1. **Versioned Control-Plane API (`/api/v1/*`) & OpenAPI 3.1 Spec**
   - Add `packages/shared/src/control-plane/` defining Effect Schemas for all v1 request/response/error shapes (`X-Request-Id`, uniform `{ error: { type, code, message, request_id } }`, pagination cursors, `Idempotency-Key` support).
   - Add `apps/web/src/server/routes/v1/` mounting clean REST CRUD routes over existing Confect stores (`EnvironmentStore`, `TeamProjectStore`, `AgentRuntimeStore`, `WorkflowStore`, `ProviderAccountService`, `MemoryLedgerStore`, `ScopedConnectors`).
   - Emit `protocols/openapi/control-plane-v1.json` from the Effect schemas and add a drift check (`pnpm --dir apps/web check:openapi`).
2. **Pre-Flight Auth Context & Scoped Tokens**
   - Add `GET /api/v1/auth/context` returning `{ account_id, principal_type, organization_id, team_id, project_id, role, scopes, auth_method }`.
   - Extend `apps/web/src/server/Auth.ts` to validate scoped `oa_key_` API keys (unifying with `apps/cli/agent.coax` / `docs/auth/identity-and-methods.md`) and short-lived WIF bearer tokens alongside existing session cookies and NIP-98 signatures.
3. **First-Class Versioned `agents` Table & Routes**
   - Add Confect tables `apps/web/confect/tables/agents.ts` and `agentVersions.ts` (`id: agt_...`, `teamId`, `projectId?`, `name`, `description`, `status: "active" | "archived"`, `latestVersion`, immutable `versions` snapshots of model/provider/harness/runtime/system/tools/mcp/skills/multiagent/pathScope/capabilityGrant).
   - Wire `OpenAgentsEngine` / `ProjectCoordinator` / `WorkflowAgentBridge` so sessions and workflows can launch directly from `{ agent_id, version? }`.
4. **CLI Named Profiles & Token Cache (`apps/cli/`)**
   - Standardize `~/.openagents/profiles/<name>.json` (mode `0600`) + `~/.openagents/active-profile` written by `openagents login --profile <name> [--team ID] [--scope ...]` and switched via `openagents profile activate <name>` / inspected via `openagents auth status --json`.
   - Document the shared profile JSON schema so `apps/cli` and `terraform-provider-openagents` read/write the exact same format.

**Phase 0 Exit Gate:**
- `pnpm check:packages && pnpm test:packages && pnpm --dir apps/web verify` pass.
- Live HTTP integration tests hit `/api/v1/auth/context`, `/api/v1/environments`, `/api/v1/agents` (create + update -> `version == 2` + archive), `/api/v1/projects`, `/api/v1/runtimes`, and `/api/v1/workflows` against a real local `apps/web/` server.

---

### Phase 1 — Core Terraform Provider MVP (`v0.1.0-beta.1`)

**Goal:** Ship a real, installable `openagentsinc/openagents` Terraform provider that provisions environments, agents, projects, runtimes, workflows/routines, provider accounts, and MCP credentials end-to-end on both hosted `openagents.com` and self-hosted `apps/web/`.

1. **Scaffold `OpenAgentsInc/terraform-provider-openagents`**
   - Go 1.24+, `terraform-plugin-framework` (Protocol v6), `terraform-plugin-testing`, `terraform-plugin-docs`, `terraform-plugin-log`, `.goreleaser.yml`, `terraform-registry-manifest.json`, Apache-2.0 `LICENSE`.
2. **Core Client & Provider Block (`internal/client`, `internal/provider`)**
   - Provider attributes: `base_url` (default `https://openagents.com`), `organization_id`, `team_id`, `project_id`, `profile`, `api_key`, `auth_token`, `timeout_seconds`.
   - Full 6-step credential lookup precedence + profile pinning.
   - Pre-flight `GET /api/v1/auth/context` check enforcing `organization_id` / `team_id` / `project_id` pins before any plan or apply.
   - Structured HTTP logging via `tflog` (`TF_LOG_PROVIDER=DEBUG`) redacting `Authorization`, `X-Api-Key`, `oa_key_*`, and all schema-marked sensitive values.
   - Safe retry policy: retry transient 429/502/503/504 with `Retry-After` on `GET` and idempotent `PUT`/`DELETE`; **never blindly retry `POST` create** without an `Idempotency-Key`.
3. **Shared Modifiers (`internal/modifiers`)**
   - State-backed `DeletionProtection` plan modifier + delete guard (`deletion_protection` defaults to `true`, checked against prior state so single-apply disable+destroy fails cleanly).
   - Write-only `_wo` + `_wo_version` helper pattern (using Terraform 1.11 `WriteOnly: true` schema attribute flag).
4. **MVP Resources (8 resources + 5 data sources)**
   - Resources:
     1. `openagents_environment`
     2. `openagents_agent` (monotonic `version` + `multiagent` subagent references)
     3. `openagents_project`
     4. `openagents_agent_runtime` (`native`, `acp_registry`, `acp_remote`, `openai_compat`, `a2a`)
     5. `openagents_workflow` (scheduled & webhook/GitHub durable workflows with `agent.version` tracking)
     6. `openagents_routine` (project recurring routines)
     7. `openagents_provider_account` (BYOK with `api_key_wo` + `api_key_wo_version`)
     8. `openagents_mcp_credential` (vaulted MCP auth with `token_wo` / `client_secret_wo` + `*_wo_version`)
   - Data sources: `openagents_models`, `openagents_acp_registry_agent`, `openagents_environment`, `openagents_project`, `openagents_team`.
5. **Examples & Docs**
   - Runnable examples: `examples/quickstart`, `examples/coding-agent` (including `session_request` JSON output), `examples/multi-provider-acp`, `examples/self-hosted`.
   - Generated Registry docs via `go generate ./...` (`terraform-plugin-docs`).

**Phase 1 Exit Gate (Real E2E):**
- `TF_ACC=1 go test ./...` passes against a live local `apps/web/` control plane AND staging `openagents.com`.
- Real `terraform init && terraform plan && terraform apply` succeeds with both Terraform 1.11+ and OpenTofu 1.11+.
- Immediate second `terraform plan` reports `No changes. Your infrastructure matches the configuration.`
- Automated state-file check asserts **zero** plaintext occurrences of `api_key_wo`, `token_wo`, or `client_secret_wo` in `.tfstate` and saved `.tfplan`.
- `terraform destroy` refuses protected resources with a clear remediation message; two-step `deletion_protection = false` -> `terraform destroy` succeeds cleanly.
- `import { ... }` + `terraform plan -generate-config-out=generated.tf` passes for every MVP resource.

---

### Phase 2 — Skills, Hash-Chained Memory, Scoped Connectors, Capabilities & Policies (`v0.2.0-beta.1`)

**Goal:** Achieve full parity with Anthropic's Managed Agents surface (`skill`, `memory_store`, `memory`, `vault`) **plus** OpenAgents' unique governance primitives (`capability_grant`, `managed_policy`, `connector_mount`, `desktop_host_grant`).

1. **Control-Plane Additions (`OpenAgentsInc/openagents`)**
   - `skills` + `skillVersions` tables & `/api/v1/skills` API (multipart/JSON bundle upload, `SKILL.md` frontmatter `name` validation matching root folder, immutable versions, SHA-256 file digests).
   - `memoryStores` scoping over existing `memoryFacts` / `memoryEvents` hash-chained ledger (`packages/shared/src/memory-ledger.ts`), retaining the fail-closed secret scanner on API writes.
   - Persistent org/team `managedPolicies` table (`packages/shared/src/managed-policy.ts`) & `/api/v1/managed-policy`.
   - Clean `/api/v1/capability-grants` CRUD over NIP-CAP (`packages/shared/src/capability-grants.ts`).
2. **Provider Resources (`terraform-provider-openagents`)**
   - `openagents_skill` (`file { path, source | content }`, hash-only state for `source`, out-of-band drift warning, `latest_version_id`).
   - `openagents_memory_store` & `openagents_memory_fact` (documented `lifecycle { ignore_changes = [content] }` pattern for agent-maintained facts).
   - `openagents_oauth_connection` (service-account / bearer connections with `credentials_wo`) & `openagents_connector_mount` (`account`/`team`/`project` scoped resource filters, e.g., Google Drive folder mounts) + `openagents_project_connector_override`.
   - `openagents_capability_grant` & `openagents_managed_policy`.
   - `openagents_desktop_host_grant` (declarative hybrid desktop execution grants).

---

### Phase 3 — Organization Admin, Teams, Service Accounts, OIDC WIF & Observability (`v0.3.0-beta.1`)

**Goal:** Enable zero-static-secret CI/CD pipelines and full enterprise organization-as-code matching Anthropic's Admin API & WIF Terraform surface.

1. **Control-Plane Additions (`OpenAgentsInc/openagents`)**
   - Unified `serviceAccounts` + `teamServiceAccounts` tables & `/api/v1/service-accounts` CRUD (supporting `org:admin` vs `team:developer` vs `team:viewer` permission boundaries; refusing archive while active federation rules reference the service account).
   - OIDC Workload Identity Federation (`federationIssuers`, `federationRules`, `federationRuleTeams`) + `POST /api/v1/auth/wif/exchange`:
     - OIDC discovery (`/.well-known/openid-configuration` + JWKS caching, SSRF-hardened — HTTPS only, block RFC1918/link-local/metadata IPs).
     - Strict shared-issuer guardrails rejecting overly broad rules on `token.actions.githubusercontent.com`, `gitlab.com`, etc.
     - Scope ceiling enforcement: API-managed rules limited to `team:developer` / `team:inference`; `org:admin` rules require interactive console/L2-fresh approval.
   - `telemetryDestinations` (OTel / ATIF export endpoints with write-only `headers_wo`), `webhooks` (write-only `secret_wo`), and `spendLimits` (USD credit caps only).
2. **Provider Resources & WIF Auth (`terraform-provider-openagents`)**
   - WIF profile authentication + automatic token cache refresh in `~/.openagents/profiles/<name>.json` so GitHub Actions two-connection `terraform apply` works out of the box.
   - Multi-identity / aliased provider support (`provider = openagents.admin` for org/team resources alongside default team-scoped provider).
   - Resources:
     - `openagents_team`, `openagents_team_member`
     - `openagents_service_account`, `openagents_team_service_account`
     - `openagents_federation_issuer`, `openagents_federation_rule`, `openagents_federation_rule_team`
     - `openagents_telemetry_destination`
     - `openagents_webhook`
     - `openagents_spend_limit` (USD credits)
   - Data sources: `openagents_organization_user`, `openagents_organization_users`, `openagents_rate_limits`.

---

### Phase 4 — Registry Launch, Documentation, Security Audit & CLI Bootstrap (`v1.0.0`)

1. **Terraform & OpenTofu Registry Publishing**
   - Register `OpenAgentsInc/terraform-provider-openagents` on the HashiCorp Terraform Registry (`openagentsinc/openagents`) and OpenTofu Registry.
   - Configure dedicated GPG release signing key (owner action -> `NEEDS_OWNER.md`) and automated GoReleaser tag pipeline.
2. **Documentation Suite (4-Page Structure Matching Industry Best Practice)**
   - Publish under OpenAgents docs (`docs/terraform/` and product docs site):
     - `overview.md` (install, provider block, quickstart environment + agent, verify no-op plan, two-step cleanup)
     - `authentication.md` (WIF GitHub Actions/GitLab pipelines, `openagents login` profiles, multi-identity aliases, two-config workspace bootstrap, self-hosted auth)
     - `behavior.md` (credential lookup order, tenant pinning, resource destroy table, deletion protection, forced replacements, versioning, drift behavior, write-only state guarantees)
     - `operations.md` (`.terraform.lock.hcl` pinning, module `required_providers`, `moved`/`removed` refactoring, `import` + `-generate-config-out`, failed-create recovery, remote encrypted state backends, scheduled drift detection, `TF_LOG_PROVIDER=DEBUG`)
3. **CLI Ergonomics Helper (`apps/cli/`)**
   - Add `openagents tf export --team <id> --out main.tf` to generate `import {}` blocks for an existing team/project/environments/workflows so existing users can adopt Terraform in minutes.
4. **Security & Compliance Verification**
   - Automated tests verifying:
     - Zero secrets in `.tfstate`, `.tfplan`, and `TF_LOG_PROVIDER=DEBUG` output.
     - Pre-flight pin rejects cross-team / cross-org credentials before any mutating API call.
     - WIF rejects unscoped GitHub Actions rules and replays across orgs; OIDC discovery blocks private/metadata IPs.
     - All `#authority` policy rules (if any live in Coax) pass `coax mutate --changed` with zero surviving mutants.
     - No third-party branding leaks and zero sats/Bitcoin/Lightning fields in v1 USD credit billing resources.

---

## 7. Security & Operational Risks to Watch

| Risk | Mitigation |
| --- | --- |
| **Secrets leaking into `.tfstate` or CI plan comments** | Strictly enforce Terraform 1.11 `WriteOnly: true` (`*_wo` + `*_wo_version`) for all keys/tokens/headers/webhook secrets; fail CI acceptance tests if any secret fixture string appears anywhere in `.tfstate` or debug logs. |
| **Accidental deletion of production teams/agents** | Default `deletion_protection = true` read from prior state on every stateful resource; refuse destroy/replace until explicitly disabled in a standalone prior apply. |
| **GitHub Actions OIDC single-use token failure on `apply`** | Cache exchanged short-lived WIF access tokens in the named federation profile file (mode `0600`) so plan + apply reuse the session token cleanly. |
| **Duplicate resource creation after network timeout** | Never blindly retry `POST` create without an `Idempotency-Key`; surface `request_id` and document `import` recovery. |
| **Over-broad OIDC federation rules on shared issuers** | Enforce server-side claim validation requiring `repository_id`/`repository_owner_id` (GitHub) or `project_id`/`namespace_id` (GitLab) on known multi-tenant OIDC issuers. |
| **Provider drift vs. agent runtime memory edits** | Explicitly separate declarative seed facts from agent-owned memory and document `lifecycle { ignore_changes = [content] }`. |
| **Control-plane API schema drift between TS and Go** | Generate `protocols/openapi/control-plane-v1.json` directly from `packages/shared/src/control-plane/` Effect Schemas and run contract tests in CI whenever `/api/v1/*` changes. |

---

## 8. Owner Decisions Needed Before Phase 1 Release

Record final calls before publishing to the public registries (and place release-key / registry-account steps in `NEEDS_OWNER.md`):

1. **Registry Namespace:** Confirm `openagentsinc/openagents` (matches GitHub org `OpenAgentsInc` automatically on Terraform Registry) vs. reserving `openagents/openagents`.
2. **Self-Hosted Support in `v0.1.0`:** Recommended **yes** — supporting `base_url` + bearer/NIP-98/dev-local auth from day one lets `TF_ACC=1` run deterministically against local `apps/web/` and differentiates OpenAgents immediately from closed-cloud providers.
3. **Go Client Strategy:** Recommended **thin, idiomatic Go client in `internal/client/` validated against `protocols/openapi/control-plane-v1.json`** (matching Anthropic's pattern of typed SDK + curated `terraform-plugin-framework` resources rather than brittle raw OpenAPI-to-Terraform auto-generation).
4. **GPG Signing Key & Registry Onboarding:** Owner creates the dedicated release GPG key and connects `OpenAgentsInc/terraform-provider-openagents` to HashiCorp Terraform Registry + OpenTofu Registry when Phase 1 is ready to tag `v0.1.0-beta.1`.
