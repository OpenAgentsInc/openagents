# Gemini 4 Helium Support, `$50` 3-Day Helium Credits & Psionic Code `v0.3` Local/Cloud Cutover

- **Date:** 2026-12-18
- **Status:** Canonical Specification (Updated to `$50` / 3-Day Model-Scoped **Helium Credits** with GitHub Account-Age Anti-Sybil)
- **Baseline Audited:** `origin/main` @ `9a6bedbffc` (`google/gemini-4-helium` base model wiring landed in `68febe2277`; `psionic-code` `v0.2.2` is the final `v0.2` local-only release)
- **Scope:** Cross-monorepo (`packages/shared/`, `packages/agent/`, `apps/web/`, `apps/web/confect/`, `apps/desktop/`, `apps/psionic-code/`, `docs/`)
- **Related Specs & Rules:**
  - [OpenAgents Unified Local + Cloud Spec](2026-12-08-openagents-unified-local-cloud-spec.md)
  - [Psionic Code `v0.2` Local-Psionic-Only Audit](../../apps/psionic-code/docs/08-v02-local-only-audit.md)
  - [Pluggable Subagent Delegation & Dual Neon Harnesses](../../apps/psionic-code/docs/13-pluggable-subagent-delegation-and-neon-harnesses.md)
  - [Cross-Cutting Invariant #10](../INVARIANTS-CROSS-CUTTING.md) — 100% of Google/Gemini inference across all apps, subagents, evals, and CLI tests routes strictly through `https://openagents.com/api/v1`
  - [DESIGN-BIBLE.md](../design/DESIGN-BIBLE.md) & [DEPLOY.md](../../DEPLOY.md)

---

## 1. Executive Summary & Product Mandate

On **2026-12-18**, Google launched **Gemini Helium** across the Gemini API, Google AI Studio, Gemini for business, Google Antigravity, and the Gemini app. Per Google's launch benchmarks, Gemini Helium combines frontier-class coding and agentic intelligence with high speed and efficiency tailored for **high-volume workloads, parallel subagents, and complex everyday tasks**:

| Benchmark | Gemini Helium | Gemini Hydrogen | Delta vs. Hydrogen |
| :--- | :---: | :---: | :--- |
| Artificial Analysis Intelligence Index v5.1 (`xhigh`) | **55** | 50 | `+5` |
| SWE-sweep (`mini-SWE` / `Antigravity CLI`) | **9.5% / 18.9%** | 5.3% / 13.6% | `+4.2 pp / +5.3 pp` |
| Terminal-Bench 4.1 (Creating-adjusted) | **60.0%** | 59.7% | `+0.3 pp` (up to `2×` faster turns at `xhigh`) |
| Agents' Last Exam v1.1 (ALE Core) | **74.3%** | 67.3% | `+7.0 pp` |
| AutomationBench v1.5 (`Pass^5`) | **62.0%** | 44.0% | `+18.0 pp` |
| GraphWalks (256k–1M, BFS F1) | **86.8%** | 58.5% | `+28.3 pp` (1M context verified) |
| Terminal-Bench Science / HLE Diamond | **61.0% / 64.7%** | 52.9% / 58.8% | `+8.1 pp / +5.9 pp` |
| Multimodal (`MKA` / `Video-MME-v2`) | **53.8% / 64.6%** | 53.4% / 64.1% | `+0.4 pp / +0.5 pp` |
| Output token efficiency (default thinking) | **>40% fewer output tokens** | baseline | Matches Hydrogen top intelligence at lower latency & cost |

This specification locks **three coordinated deliverables**:

1. **First-Class Gemini 4 Helium Support (`google/gemini-4-helium`) Across All OpenAgents Surfaces *(base catalog/gateway/CLI wiring shipped in `68febe2277`)*:**
   Support `google/gemini-4-helium` across the canonical gateway catalog, credit ledger, inference router, Web app (`apps/web`), Desktop app (`apps/desktop`), shared agent engine (`packages/agent`), and Psionic Code (`apps/psionic-code`) — routed strictly through `https://openagents.com/api/v1`.
2. **Expiring `$50.00` 3-Day Model-Scoped `Helium Credits` (NOT Free/Unmetered):**
   Instead of an unmetered free tier, issue expiring **`$50.00` Helium Credits** (`50_000_000` micros, **3-day expiry**, **strictly usable for `google/gemini-4-helium` ONLY** — never usable on Neon, Carbon, Hydrogen, PQ4A, Claude, or OpenAI). Self-claim enforces the **exact same anti-Sybil permissions and restrictions as our previous GitHub starter credit giveaway** (connected GitHub account `>= 30 days` old via `evaluateGitHubAccountAge`, strictly 1 claim per immutable numeric `githubUserId` and per OpenAgents `accountId`, plus configurable global claim cap), while also supporting explicit operator/admin grants to any recipient account. Every Helium turn is metered at real USD token rates against the user's Helium Credits balance until spent or expired.
3. **Immediate `v0.2` → `v0.3` Local/Cloud Cutover for Psionic Code (`apps/psionic-code`):**
   Retire the `v0.2` local-only release series (`v0.2.2` is the final `v0.2` release). Cut over immediately to **`v0.3.0`**, shipping the unified **Local + Cloud** binary (`--profile cloud`) as the default npm artifact while preserving strict `--local` / `/mode local` runtime isolation and keeping `--profile local-psionic` as an opt-in build/CI target.

---

## 2. Canonical Model Contract: `google/gemini-4-helium`

### 2.1 Identifiers, Limits & Capabilities

| Field | Canonical Value | Notes |
| :--- | :--- | :--- |
| **Canonical Model ID** | `google/gemini-4-helium` | Matches `google/gemini-4-{neon,carbon,hydrogen}` naming |
| **Accepted Aliases** | `helium`, `gemini-4-helium`, `gemini-helium`, `openagents/helium`, `openagents/google/gemini-4-helium` | Case-insensitive normalization in gateway, `parseModelRef`, and CLI |
| **Display Label** | `Gemini 4 Helium` | Compact TUI/picker label; shows Helium Credits badge when account holds active Helium Credits |
| **Upstream Model Mapping** | Env-overridable via `OA_HELIUM_UPSTREAM_MODEL` (default `google/gemini-4-helium`) | Verified against live upstream provider before rollout; clients always call `https://openagents.com/api/v1` |
| **Context Window** | `1_048_576` (`1M` tokens) | Verified by GraphWalks 256k–1M benchmark |
| **Max Output Tokens** | `65_536` | Matches Gemini 4 family (`neon`, `carbon`, `hydrogen`) |
| **Thinking / Reasoning Effort** | `low`, `medium`, `high`, `xhigh` (default: provider default / `medium`) | Honors existing Gemini 4 `thinkingConfig` / `reasoning.effort` forwarding |
| **Capabilities** | `supportsVision: true`, `supportsReasoning: true`, `supportsStreaming: true`, `supportsTools: true`, `promptCacheVerified: true`, `byokSupported: true` | Multimodal (images + native PDF) + function calling + parallel tool calls |
| **Serving Plane & Privacy** | `planes: [4]`, `minTier: "private"`, `zdr: false`, `zdrRoute: "rail_only"`, `atLevel: 2` | Identical privacy/routing tier to `google/gemini-4-{neon,carbon,hydrogen}` |
| **Endpoints** | `/api/v1/chat/completions`, `/api/v1/messages`, `/api/v1/responses` | Not served on raw `/api/v1/completions` |

### 2.2 USD Credit Pricing (Metered on Every Turn)

Unlike an unmetered free tier, **every `google/gemini-4-helium` turn is metered at real USD credit rates** (deducted first from active **Helium Credits**, then from general USD credits once Helium Credits are spent or expired):

- **Rate policy:** Set to `10%` below Google's published GA list price for Gemini Helium (strictly below `google/gemini-4-hydrogen` at `$0.85 / $3.40` per 1M in `gateway.ts` / `$1.00 / $4.00` in `credits.ts`).
- **Initial wired baseline (`68febe2277`):** `$0.45 / $1.80 / $0.1125` per 1M in `gateway.ts` (`$0.50 / $2.00 / $0.125` in `credits.ts` & `confect/shared/credits.ts`); lock to exact `10%`-below-Google-GA rates in Wave 4 (#14832) once Google's final Helium API price sheet is confirmed.

### 2.3 Cross-Monorepo Wiring Matrix

| Layer | Exact Files | Status / Required Changes |
| :--- | :--- | :--- |
| **Shared Catalog & Pricing** | `packages/shared/src/gateway.ts`<br>`packages/shared/src/credits.ts`<br>`packages/shared/src/provider-accounts.ts` | **Model wired (`68febe2277`).** Add `HELIUM_CREDITS_*` constants, `allowedModels` grant helpers, and `heliumCreditsUsdMicros` summary fields in `credits.ts` (#14827). |
| **Shared Agent Engine** | `packages/agent/src/neonProviderPlugin.ts`<br>`packages/agent/src/engine/parseModelRef.ts`<br>`packages/agent/src/tbench/tbenchPareto.ts` | **Shipped (`68febe2277`).** |
| **Convex / Confect Ledger** | `apps/web/confect/tables/creditGrants.ts`<br>`apps/web/confect/shared/credits.ts`<br>`apps/web/confect/accounts.impl.ts`<br>`apps/web/confect/accounts.spec.ts` | **Rate wired (`68febe2277`).** Add `allowedModels` model-scope enforcement, separate `heliumCreditsUsdMicros` balance accounting, and `claimGitHubHeliumCreditsInternal` (#14827). **(Convex-before-Vercel lockstep required!)** |
| **Web Inference Gateway** | `apps/web/src/server/lib/inferenceRequestNormalization.ts`<br>`apps/web/src/server/mesh/meshTypesAndCatalog.ts`<br>`apps/web/src/server/OpenAgentsCloudRouter.ts`<br>`apps/web/src/server/routes/inferenceRoutes.ts`<br>`apps/web/src/server/lib/inferenceChatResponseExecution.ts`<br>`apps/web/src/server/CreditLedgerService.ts`<br>`apps/web/src/server/routes/billingRoutes.ts` | **Model wired (`68febe2277`).** Enforce model-scoped admission & deduction (Helium Credits usable **only** for `google/gemini-4-helium`), add claim endpoint reusing GitHub 30-day age + immutable `githubUserId` checks, and expose `heliumCredits` in account credit status (#14827). |
| **Web Client & Docs** | `apps/web/src/client/app/schemas.ts`<br>`apps/web/src/client/app/helpers.ts`<br>`apps/web/src/client/content/models.json`<br>`apps/web/src/client/content/playground.json`<br>`apps/web/content/docs/psionic-code/{models-and-reasoning,subagents}.md` | Surface `Gemini 4 Helium`, claim flow, and `Helium Credits · $50.00 · 3d left · Helium only` line item per Darklit v2 (#14828). |
| **Desktop App** | `apps/desktop/src/main/mcp/desktopHostControlBackend.ts`<br>Desktop model picker & account balance view | Surface `Gemini 4 Helium` and account `Helium Credits` balance + expiry (#14829). |
| **Psionic Code (`v0.3`)** | `apps/psionic-code/src/chat/*`, `src/modes/setupCli.ts`, `src/telemetry/costLedger.ts`, `src/tui/layout.ts`, `scripts/build-npm.ts`, `scripts/verify-cloud-bundle.ts` | **Model & harnesses wired (`68febe2277`).** Cut over `v0.3.0` default build profile to `cloud`, fix `__PSIONIC_FEATURE_DELEGATES__=true`, add `verify:cloud`, 2-path Local/Cloud onboarding, strict `--local` isolation, and Helium Credits status display (#14830, #14831). |

---

## 3. `$50` 3-Day Model-Scoped `Helium Credits` Architecture

### 3.1 Core Policy & Constants (`packages/shared/src/credits.ts` & `apps/web/confect/shared/credits.ts`)

| Constant | Value | Meaning |
| :--- | :--- | :--- |
| `HELIUM_CREDITS_DOLLARS` | `50` | **`$50.00`** per grant |
| `HELIUM_CREDITS_MICROS` | `50_000_000` | `$50.00` in USD micros (`1 USD = 1_000_000`) |
| `HELIUM_CREDITS_EXPIRY_DAYS` | `3` | Expires **3 days** (`72h`) after claim/grant (`3 * 86_400_000` ms) |
| `HELIUM_CREDITS_GRANT_TYPE` | `"helium_credits_50"` | Distinct from retired `github_starter_100` / `github_starter_50` |
| `HELIUM_CREDITS_ALLOWED_MODELS` | `["google/gemini-4-helium"]` | **Strict model lock** — cannot pay for any other model |
| `HELIUM_CREDITS_GITHUB_MIN_AGE_DAYS` | `30` (`STARTER_GITHUB_MIN_AGE_DAYS`) | Same 30-day GitHub account-age gate via `evaluateGitHubAccountAge` |
| `HELIUM_CREDITS_MAX_CLAIMS` | Configurable via `OA_HELIUM_CREDITS_MAX_CLAIMS` (default `50`) | Global cap on self-serve claims (same pattern as `STARTER_MAX_CLAIMS = 50`; worst-case bounded exposure = `maxClaims × $50`) |

### 3.2 Anti-Sybil Permissions & Restrictions (Exact Parity With Prior Starter Credit Giveaway)

Self-serve claiming of `$50` **Helium Credits** enforces the **exact same permissions and restrictions** previously enforced for `github_starter_100` / `github_starter_50`:

1. **Authenticated OpenAgents Account + Connected GitHub OAuth Required:**
   No anonymous or unauthenticated claims; user must have a verified GitHub identity connected to their account.
2. **GitHub Account Age Gate (`>= 30 days`):**
   Evaluated strictly via `evaluateGitHubAccountAge(githubCreatedAtMs, nowMs)` (`STARTER_GITHUB_MIN_AGE_DAYS = 30`). Accounts newer than 30 days (or with missing/unparseable `created_at`) fail closed with `code: "github_account_too_new"`.
3. **Strictly One Claim Per Immutable Numeric `githubUserId` AND Per OpenAgents `accountId`:**
   Enforced transactionally inside Confect against `creditGrants` indexes `by_githubUserId` and `by_accountId` scoped to `grantType === "helium_credits_50"`:
   - Renaming a GitHub login or spinning up a new OpenAgents account and relinking the same GitHub ID is rejected (`code: "github_already_claimed"`).
   - Claiming twice on the same OpenAgents account is idempotent / rejected (`code: "already_claimed"`).
   - Prior `github_starter_100` / `github_starter_50` recipients **are eligible** to claim `helium_credits_50` once (disjoint `grantType`), so existing developers can try Helium too.
4. **Global Self-Serve Claim Cap (`OA_HELIUM_CREDITS_MAX_CLAIMS`) + Master Kill-Switch (`OA_HELIUM_CREDITS_CLAIM_ENABLED`):**
   Transactional count on `creditGrants.index("by_grantType", q => q.eq("grantType", "helium_credits_50"))` refuses claims once the cap is reached (`code: "helium_credits_cap_reached"`), giving a **hard deterministic dollar ceiling** (`cap × $50`) with zero risk of runaway spend.
5. **Operator / Admin Grants ("Give to Whomever"):**
   `executeCreditGrantInTx` / `grantCreditsInternal` accepts `allowedModels: ["google/gemini-4-helium"]` with `grantType: "helium_credits_50"` (or `"helium_credits_admin"`) and `expiresAtMs = now + 3 * 86_400_000`, so operators can grant `$50` 3-day Helium Credits directly to any `accountId` (VIPs, testers, partners, promo codes) regardless of the self-serve cap while keeping the exact same strict **Helium-only** restriction and 3-day expiry!

### 3.3 Strict Helium-Only Isolation (Zero Cross-Model Leakage)

This is a **hard security & accounting invariant** enforced at schema, balance-read, admission, and deduction layers:

1. **Schema (`apps/web/confect/tables/creditGrants.ts`):**
   Add `allowedModels: Schema.optional(Schema.Array(Schema.String))` to `creditGrants`:
   - Omitted / empty array → **unrestricted** general USD credit grant (100% backwards-compatible with all existing rows).
   - Non-empty array (e.g. `["google/gemini-4-helium"]`) → **model-scoped** grant eligible **only** for the listed canonical model IDs.
2. **Canonical Eligibility Helper (`isGrantEligibleForModel(grant, canonicalModel)`):**
   - Unrestricted grant → `true`.
   - Model-scoped grant → `true` **iff** `canonicalModel` is non-empty AND its normalized canonical ID matches an entry in `grant.allowedModels`.
   - **Fail-closed:** if `canonicalModel` is missing, empty, or unknown during deduction, model-scoped grants are **never** eligible.
3. **Disjoint Balance Fields (Never Pollute General `balanceUsdMicros`):**
   - `balanceUsdMicros` (general USD balance in `accountBalances.promoMicros` and credit summaries) sums **ONLY unrestricted active grants**.
   - `heliumCreditsUsdMicros` + `heliumCreditsExpiresAtMs` sums **ONLY active grants scoped to `google/gemini-4-helium`**.
   - Therefore, an account with `$0.00` general credits and `$50.00` Helium Credits has:
     - General balance = **`$0.00`**
     - Helium Credits = **`$50.00`** (expires in 3 days)
4. **Admission Check (`apps/web/src/server/routes/inferenceRoutes.ts`):**
   - For `canonicalModel === "google/gemini-4-helium"`: admit if `(summary.balanceUsdMicros + summary.heliumCreditsUsdMicros) > 0`.
   - For **every other paid model** (`Neon`, `Carbon`, `Hydrogen`, `PQ4A`, Claude, OpenAI, etc.): admit **ONLY** if `summary.balanceUsdMicros > 0`.
   - If a user with `$0.00` general balance and `> $0.00` Helium Credits calls a non-Helium model (e.g. `google/gemini-4-neon`), reject with **`402`** (`code: "credits_exhausted_or_expired"`, message: `"Your $50.00 Helium Credits can only be used with Gemini 4 Helium. Select google/gemini-4-helium or add USD credits."`).
5. **Deduction Order (`deductAccountCreditsInTx` in `apps/web/confect/shared/credits.ts`):**
   - Filter active grants (`nowMs < g.expiresAtMs && g.remainingMicros > 0`) by `isGrantEligibleForModel(g, canonicalModel)`.
   - Sort eligible grants: **model-scoped grants FIRST** (soonest `expiresAtMs` first), **unrestricted general grants SECOND** (soonest `expiresAtMs` first).
   - Result:
     - On `google/gemini-4-helium`: burns expiring 3-day **Helium Credits** first, then seamlessly spills over into permanent general USD credits once Helium Credits hit `$0.00` or expire after 3 days.
     - On any other model: **never** touches Helium Credits — deducts strictly from unrestricted general USD grants.
   - Record `creditSource: "helium_credits" | "general_credits" | "mixed"` (or clear `reason`) on `creditLedger` debit entries so users see transparent per-turn token + USD receipts.

### 3.4 UI & Copy Discipline (Darklit v2 Compliance)

Per [DESIGN-BIBLE.md](../design/DESIGN-BIBLE.md):
- **Dedicated USD line item:** `Helium Credits · $50.00 · 3d left · Helium only` (never misrepresent Helium Credits as general USD balance!).
- **Model picker item:** `Gemini 4 Helium` (with concise `Helium Credits` indicator when the account holds an active balance; zero ALL-CAPS badges, zero chrome monospace, zero rest-state marketing paragraphs).
- **USD-only money copy:** strictly `$` USD; zero sats/Bitcoin/Wallet references anywhere in v1 UI.
- **Auth copy:** `"Log in"` (never `"Sign in"`).
- **Gates:** Pass `pnpm audit:wordiness:check`, `pnpm design:lint:check`, `pnpm --dir apps/web check:ui`, and inspect `pnpm --dir apps/web shots`.

---

## 4. Psionic Code `v0.2` → `v0.3` Local / Cloud Cutover

### 4.1 Why Cut Over Now

During `v0.2.0`–`v0.2.2`, `apps/psionic-code/` enforced a strict local-Psionic-only npm bundle (`--profile local-psionic`) that dead-code-eliminated `#capabilities/cloud` and `#capabilities/delegates` so the local PQ4A + Mistral 5 Nano harness could harden without cloud coupling.

**`v0.2.2` completes the `v0.2` local-only series.** All cloud infrastructure (`src/capabilities/cloud.live.ts`, `src/capabilities/delegates.live.ts`, `src/chat/providerCloud.ts`, `src/chat/harnesses/psionicCloudHarness.ts`, `src/delegates/antigravityHarnessAdapter.ts`, `src/auth/openagentsAuth.ts`, `src/chat/delegationCommands.ts`, and `vitest.cloud.config.ts`) is **already built and green in-tree**. Cutting over to **`v0.3.0`** unlocks:
- **Local + Cloud in one binary:** Local Psionic (`PQ4A`, `Mistral 5 Nano`) works out-of-the-box at `$0.00` offline, while `/login` unlocks Cloud models (`Gemini 4 Helium` with `$50` Helium Credits, `Neon`, `Carbon`, `Hydrogen`) and pluggable subagents.
- **Hero onboarding hook:** Users without an Apple Silicon / CUDA GPU (`darwin-x64`, `win32-x64` CPU-only, thin laptops) can run `npx psionic-code`, `/login`, claim `$50` 3-day Helium Credits (with a 30d+ GitHub account), and code immediately.
- **Hybrid Local + Cloud delegation:** Local `PQ4A` can orchestrate fast parallel `Gemini 4 Helium` subagents (or escalate to `Neon` / `Carbon`) via `/delegation` and `agent(...)`.

### 4.2 Build Profile & Package Changes (`apps/psionic-code`)

| Area | `v0.2.x` Behavior | `v0.3.0` Behavior |
| :--- | :--- | :--- |
| **Package Version** | `0.2.2` | Bump to `0.3.0-rc.1` (staging) → `0.3.0` (`latest`) |
| **Default `build-npm.ts` `--profile`** | `"local-psionic"` | **`"cloud"`** (unified Local + Cloud binary) |
| **Compile-time flags in `buildProfileCompileArgs("cloud")`** | Missing `__PSIONIC_FEATURE_DELEGATES__=true` *(bug!)* | Explicitly define:<br>`--conditions=psionic-cloud`<br>`--conditions=psionic-delegates`<br>`--conditions=psionic-dev-tbench`<br>`__PSIONIC_BUILD_PROFILE__="cloud"`<br>`__PSIONIC_FEATURE_CLOUD__=true`<br>`__PSIONIC_FEATURE_DELEGATES__=true`<br>`__PSIONIC_FEATURE_REMOTE__=true`<br>`__PSIONIC_FEATURE_OTEL__=true`<br>`__PSIONIC_FEATURE_UPDATER__=true`<br>`__PSIONIC_FEATURE_DEV_TBENCH__=true`<br>`__PSIONIC_FEATURE_WORKSPACE_TRUST__=true` |
| **Strict Local-Only Build (`--profile local-psionic`)** | Default npm build | **Preserved** as an explicit build flag (`bun scripts/build-npm.ts --profile local-psionic`) and CI gate (`pnpm --dir apps/psionic-code test:local && pnpm --dir apps/psionic-code verify:purity`) |
| **Cloud Bundle Verification Gate** | None (only `verify-local-bundle.ts`) | Add **`scripts/verify-cloud-bundle.ts`** (`pnpm --dir apps/psionic-code verify:cloud`) verifying compiled `v0.3` binary smoke tests (§4.5) |
| **Re-enabled User Surfaces in `v0.3`** | Gated out in `v0.2` | `/login`, `/logout`, `/whoami`, `/provider`, `/remote-control`, `/delegation`, `auto\|local\|cloud` in `/mode` & `/config`, `psionic-code login\|logout\|whoami\|update`, OpenAgents Cloud models & USD / Helium Credits telemetry |

### 4.3 Runtime Local / Cloud Split Contract

Having both Local and Cloud in one binary must **never** blur privacy or egress guarantees. `v0.3` enforces an explicit 3-state execution mode (`auto` | `local` | `cloud`):

| Mode | Trigger | Inference Egress Policy | Model Availability |
| :--- | :--- | :--- | :--- |
| **`local`** *(strict fail-closed)* | `--local`, `PSIONIC_MODE=local`, `/mode local` | **Zero cloud inference egress.** Refuses any `google/*` or cloud subagent dispatch with an actionable error (`"Local-only mode is active. Switch with /mode auto or /mode cloud."`). Loopback Psionic servers (`:8093`, `:18794`, `:8094`) only. | Local Psionic models (`local/pq4a`, `local/mistral-5-nano`, installed packs) |
| **`auto`** *(default in `v0.3`)* | Default when neither `--local` nor `--cloud` is passed | **Explicit per-model routing.** Local models (`local/*`) stay 100% on loopback; cloud models (`google/gemini-4-*`, `openagents/*`) route strictly to `https://openagents.com/api/v1` when authenticated. **Never silently falls back from a local model to cloud** without user action or an explicit `/delegation` policy. | Local Psionic + (if logged in) OpenAgents Cloud (`Helium`, `Neon`, `Carbon`, `Hydrogen`) + configured BYOK |
| **`cloud`** | `--cloud`, `PSIONIC_MODE=cloud`, or `/mode cloud` | Routes primary turns to `https://openagents.com/api/v1` (requiring `/login`); fails fast with `/login` guidance if unauthenticated. | OpenAgents Cloud (`google/gemini-4-helium`, `Neon`, `Carbon`, `Hydrogen`, `openagents/pq4a`) |

### 4.4 First-Run Onboarding, Model Cycle & Subagent Defaults

1. **First-Run Onboarding (`src/modes/setupCli.ts`):**
   - Present a clean 2-option Local / Cloud choice on first run:
     - **Local Psionic** — `PQ4A` / `Mistral 5 Nano` on Apple Silicon Metal or Linux CUDA (offline, `$0.00`, no account).
     - **OpenAgents Cloud** — **Gemini 4 Helium (`$50` Helium Credits · 3 days · 30d+ GitHub)**, Neon, Carbon via `/login` (works on any CPU/OS, zero local GPU required).
   - On platforms without local Psionic GPU acceleration (`darwin-x64`, `win32-x64` without CUDA), highlight **OpenAgents Cloud** as the fastest zero-setup path while still allowing local setup.
2. **Primary Model Cycle (`src/chat/primaryModelCycle.ts` — `Shift+Tab`):**
   - Already wired (`68febe2277`): cycles seamlessly across installed Local Psionic models (`local/pq4a`, `local/mistral-5-nano`) and Cloud models (`google/gemini-4-neon`, `google/gemini-4-carbon`, `google/gemini-4-helium`) when authenticated.
3. **Subagent & Delegation Defaults (`delegates.live.ts`, `delegationCommands.ts`, `psionicCloudHarness.ts`, `antigravityHarnessAdapter.ts`):**
   - Already registered (`68febe2277`) on both `psionic-cloud` and `antigravity-acp` harnesses; expose `google/gemini-4-helium` (`helium`) as the recommended fast parallel subagent option in `delegationCommands.ts` & `subagent.ts`.
4. **TUI Status & Credit Display (`src/tui/layout.ts`, `src/telemetry/costLedger.ts`):**
   - Show active `Helium Credits` remaining & expiry in `/status` and `/usage` (distinct from general USD balance) alongside per-turn token counts and exact USD spend.

### 4.5 `v0.3` Verification Gate (`scripts/verify-cloud-bundle.ts`)

Every `v0.3.x` npm build must pass **both**:
1. **Compiled `cloud` binary smoke suite (`verify:cloud`):**
   - `--version` reports `0.3.x` and build profile `cloud`.
   - `--local -p "/model"` succeeds offline with zero cloud calls and refuses cloud model selection fail-closed.
   - `/login`, `/logout`, `/whoami`, `/delegation`, `/provider`, `/remote-control`, `/bench` are present in command help.
   - `google/gemini-4-helium` resolves via `/model helium`, `primaryModelCycle`, `psionic-cloud` harness, and `antigravity-acp` harness.
   - Live authenticated streaming turn against `https://openagents.com/api/v1/chat/completions` with `model: "google/gemini-4-helium"` debits **Helium Credits** and reports exact tokens & USD cost.
2. **Non-regression of local-only build (`test:local` + `verify:purity`):**
   - `pnpm --dir apps/psionic-code test:local` and `bun scripts/verify-local-bundle.ts` continue to pass with `0` forbidden cloud bytes when built with `--profile local-psionic`.

---

## 5. Phased Implementation Plan & Tracked GitHub Issues

- **Done (`68febe2277`):** Base `google/gemini-4-helium` catalog, pricing baseline, gateway normalization + `OA_HELIUM_UPSTREAM_MODEL`, `packages/agent`, and `apps/psionic-code` CLI/harness support.
- **Wave 1B ([#14827](https://github.com/OpenAgentsInc/openagents/issues/14827)):** `$50` 3-day model-scoped **Helium Credits** (`allowedModels: ["google/gemini-4-helium"]`), strict non-Helium isolation at admission & deduction, GitHub 30-day age + immutable `githubUserId` self-claim + admin grant, and account credit status API.
- **Wave 2A ([#14828](https://github.com/OpenAgentsInc/openagents/issues/14828)):** Web UI, Playground, `/docs`, and Darklit v2 `Helium Credits` claim & balance UI.
- **Wave 2B ([#14829](https://github.com/OpenAgentsInc/openagents/issues/14829)):** OpenAgents Desktop model picker, host control, and `Helium Credits` balance/expiry display.
- **Wave 3A/3B ([#14830](https://github.com/OpenAgentsInc/openagents/issues/14830), [#14831](https://github.com/OpenAgentsInc/openagents/issues/14831)):** Psionic Code `v0.3.0` build-profile cutover (`cloud` default, `__PSIONIC_FEATURE_DELEGATES__=true` fix, `verify:cloud`), 2-path Local/Cloud onboarding, fail-closed `--local` audit, and Helium Credits `/status` + `/usage` UX.
- **Wave 4 ([#14832](https://github.com/OpenAgentsInc/openagents/issues/14832)):** Live upstream slug & token verification through `https://openagents.com/api/v1`, final GA rate lock, **Convex-before-Vercel lockstep** in `~/work/openagents.com`, Desktop build, and `psionic-code@0.3.0` npm `staging` → `latest` rollout.

---

## 6. Owner Parameters to Confirm Before Wave 4

| # | Parameter | Recommended Default | Why It Matters |
| ---: | :--- | :--- | :--- |
| **1** | **Upstream Provider & Model Slug** | Verify live slug via OpenAgents gateway and set `OA_HELIUM_UPSTREAM_MODEL` | Launch-day slugs sometimes carry a `-preview` or versioned suffix |
| **2** | **Self-Serve Claim Cap (`OA_HELIUM_CREDITS_MAX_CLAIMS`)** | `50` claims (`$2,500` max self-serve exposure; matches prior `STARTER_MAX_CLAIMS = 50`) | Deterministic dollar cap on self-serve giveaway; admin grants remain unlimited |
| **3** | **Grant Amount & Expiry** | **`$50.00`** (`50_000_000` micros) · **3 days** (`72h`) · **Helium only** | Locked per owner decision (2026-12-18) |
| **4** | **GitHub Eligibility Gate** | Connected GitHub account **`>= 30 days` old** + 1 claim per immutable `githubUserId` | Exact same anti-Sybil restrictions as prior starter credit giveaway |
| **5** | **Final Helium USD Rate Card** | `10%` below Google's published Helium GA list price | Accurate burn rate against each user's `$50.00` Helium Credits balance |
