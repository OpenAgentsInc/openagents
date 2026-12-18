# Gemini 4 Helium Support, Free Launch Promo & Psionic Code `v0.3` Local/Cloud Cutover

- **Date:** 2026-12-18
- **Status:** Canonical Specification (Ready for Phased Implementation)
- **Baseline Audited:** `origin/main` @ `eef9f1560c` (`psionic-code` `v0.2.2` shipped as the final `v0.2` local-only release)
- **Scope:** Cross-monorepo (`packages/shared/`, `packages/agent/`, `apps/web/`, `apps/web/confect/`, `apps/desktop/`, `apps/psionic-code/`, `docs/`)
- **Related Specs:**
  - [OpenAgents Unified Local + Cloud Spec](2026-12-08-openagents-unified-local-cloud-spec.md)
  - [Psionic Code `v0.2` Local-Psionic-Only Audit](../../apps/psionic-code/docs/08-v02-local-only-audit.md)
  - [Pluggable Subagent Delegation & Dual Neon Harnesses](../../apps/psionic-code/docs/13-pluggable-subagent-delegation-and-neon-harnesses.md)
  - [Terminal-Bench Neon/Carbon Delegation Report](../../apps/psionic-code/docs/14-tbench-neon-carbon-delegation-report.md)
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

This specification locks **three coordinated deliverables** to ship immediately:

1. **First-Class Gemini 4 Helium Support (`google/gemini-4-helium`) Across All OpenAgents Surfaces:**
   Add `google/gemini-4-helium` to the canonical gateway catalog, credit ledger, inference router, Web app (`apps/web`), Desktop app (`apps/desktop`), shared agent engine (`packages/agent`), and Psionic Code (`apps/psionic-code`) — including primary turns, `Shift+Tab` cycling, and parallel subagent delegation.
2. **Time-Bounded Free Gemini Helium Launch Promo (`$0.00` Credit Burn):**
   Run an abuse-guarded promotional window where authenticated OpenAgents users (including `$0.00` balance accounts) can run `google/gemini-4-helium` for **`$0.00`** across Web, Desktop, and Psionic Code `v0.3`, with layered per-user / IP / global-spend guardrails, full usage telemetry, and zero-deploy fallback to standard USD credit billing when the promo ends or a user's daily free quota is exhausted.
3. **Immediate `v0.2` → `v0.3` Local/Cloud Cutover for Psionic Code (`apps/psionic-code`):**
   Retire the `v0.2` local-only release series (`v0.2.2` is the final `v0.2` release). Cut over immediately to **`v0.3.0`**, shipping the unified **Local + Cloud** binary (`--profile cloud`) as the default npm artifact while preserving strict `--local` / `/mode local` runtime isolation and keeping `--profile local-psionic` as an opt-in build/CI target.

---

## 2. Canonical Model Contract: `google/gemini-4-helium`

### 2.1 Identifiers, Limits & Capabilities

| Field | Canonical Value | Notes |
| :--- | :--- | :--- |
| **Canonical Model ID** | `google/gemini-4-helium` | Matches `google/gemini-4-{neon,carbon,hydrogen}` naming |
| **Accepted Aliases** | `helium`, `gemini-4-helium`, `gemini-helium`, `openagents/helium`, `openagents/google/gemini-4-helium` | Case-insensitive normalization in gateway, `parseModelRef`, and CLI |
| **Display Label** | `Gemini 4 Helium` | During active promo in pickers: `Gemini 4 Helium · Free` (no ALL-CAPS badges) |
| **Upstream Model Mapping** | Env-overridable via `OA_HELIUM_UPSTREAM_MODEL` (default `google/gemini-4-helium`) | Verified against live upstream provider (Google Gemini API / Vertex AI / OpenRouter) before rollout; allows instant alias swap if upstream uses a dated/preview slug |
| **Context Window** | `1_048_576` (`1M` tokens) | Verified by GraphWalks 256k–1M benchmark |
| **Max Output Tokens** | `65_536` | Matches Gemini 4 family (`neon`, `carbon`, `hydrogen`) |
| **Thinking / Reasoning Effort** | `low`, `medium`, `high`, `xhigh` (default: provider default / `medium`) | Honors existing Gemini 4 `thinkingConfig` / `reasoning.effort` forwarding |
| **Capabilities** | `supportsVision: true`, `supportsReasoning: true`, `supportsStreaming: true`, `supportsTools: true`, `promptCacheVerified: true`, `byokSupported: true` | Multimodal (images + native PDF) + function calling + parallel tool calls |
| **Serving Plane & Privacy** | `planes: [4]`, `minTier: "private"`, `zdr: false`, `zdrRoute: "rail_only"`, `atLevel: 2` | Identical privacy/routing tier to `google/gemini-4-{neon,carbon,hydrogen}` |
| **Endpoints** | `/api/v1/chat/completions`, `/api/v1/messages`, `/api/v1/responses` | Not served on raw `/api/v1/completions` |

### 2.2 Standard Post-Promo Pricing (USD Micros per 1M Tokens)

During the active Free Helium Promo (§3), the gateway charges **`0` micros (`$0.00`)** within free-tier quota. Standard USD credit rates are pre-wired in both `packages/shared/src/credits.ts` and `apps/web/confect/shared/credits.ts` so ending the promo requires **zero code deploy**:

- **Post-promo rate policy:** Set to `10%` below Google's published GA list price for Gemini Helium (matching OpenAgents' Gemini 4 pricing discipline, and strictly below `google/gemini-4-hydrogen` at `$0.85 / $3.40` per 1M in `gateway.ts` / `$1.00 / $4.00` in `credits.ts`).
- **Pre-GA placeholder guardrail:** Before activating post-promo paid billing, confirm Google's final published Gemini API / Vertex AI list price for Helium and set exact `inputPerMillionMicros`, `outputPerMillionMicros`, `cacheReadPerMillionMicros`, and `cacheWritePerMillionMicros` in `packages/shared/src/gateway.ts`, `packages/shared/src/credits.ts`, and `apps/web/confect/shared/credits.ts`.

### 2.3 Cross-Monorepo Wiring Matrix

Every surface below must be updated in lockstep so no client, worker, or doc drifts:

| Layer | Exact Files | Required Changes |
| :--- | :--- | :--- |
| **Shared Catalog & Pricing** | `packages/shared/src/gateway.ts`<br>`packages/shared/src/credits.ts`<br>`packages/shared/src/provider-accounts.ts`<br>`packages/shared/src/vertex-thoughts.ts` | Register `google/gemini-4-helium` entry, aliases, 1M context, `65_536` max output, standard post-promo `MODEL_RATES`, and `promoFree: boolean` catalog metadata flag. |
| **Shared Agent Engine** | `packages/agent/src/neonProviderPlugin.ts`<br>`packages/agent/src/engine/parseModelRef.ts`<br>`packages/agent/src/tbench/tbenchPareto.ts` | Add `google/gemini-4-helium` to provider model list, alias parser (`helium`, `gemini-4-helium`, `oa:gemini-4-helium`), and Terminal-Bench Pareto cost table. |
| **Convex / Confect Ledger** | `apps/web/confect/shared/credits.ts` | Add `"google/gemini-4-helium"` and `"gemini-4-helium"` to `MODEL_RATES`; record `promoTag` on zero-charge usage rows. **(Convex-before-Vercel lockstep required!)** |
| **Web Inference Gateway** | `apps/web/src/server/lib/inferenceRequestNormalization.ts`<br>`apps/web/src/server/mesh/meshTypesAndCatalog.ts`<br>`apps/web/src/server/OpenAgentsCloudRouter.ts`<br>`apps/web/src/server/routes/inferenceRoutes.ts`<br>`apps/web/src/server/lib/inferenceChatResponseExecution.ts`<br>`apps/web/src/server/ServerEnvConfig.ts` | Map `google/gemini-4-helium` (+ aliases) to `OA_HELIUM_UPSTREAM_MODEL`; add `freeTierKind: "inkling_64k" \| "helium_promo" \| null`; wire promo admission, layered rate/quota limits, `$0.00` metering, and response headers (§3). |
| **Web Client & Docs** | `apps/web/src/client/app/schemas.ts`<br>`apps/web/src/client/app/helpers.ts`<br>`apps/web/src/client/content/models.json`<br>`apps/web/src/client/content/playground.json`<br>`apps/web/content/docs/psionic-code/models-and-reasoning.md`<br>`apps/web/content/docs/psionic-code/subagents.md` | Add `Gemini 4 Helium` to model schema, formatter, playground, and docs; run `pnpm --dir apps/web generate:docs`, `pnpm --dir apps/web check:docs`, `pnpm audit:wordiness:check`, `pnpm design:lint:check`, and `pnpm --dir apps/web check:ui`. |
| **Desktop App** | `apps/desktop/src/main/mcp/desktopHostControlBackend.ts`<br>Desktop model picker & prefs sync | Surface `google/gemini-4-helium` in model catalog and picker alongside Neon/Carbon/Hydrogen and local PQ4A. |
| **Psionic Code (`v0.3`)** | `apps/psionic-code/src/chat/provider.ts`<br>`apps/psionic-code/src/chat/providerCloud.ts`<br>`apps/psionic-code/src/chat/primaryModelCycle.ts`<br>`apps/psionic-code/src/chat/preferences.ts`<br>`apps/psionic-code/src/chat/delegationCommands.ts`<br>`apps/psionic-code/src/chat/subagent.ts`<br>`apps/psionic-code/src/capabilities/delegates.live.ts`<br>`apps/psionic-code/src/chat/harnesses/psionicCloudHarness.ts`<br>`apps/psionic-code/src/delegates/antigravityHarnessAdapter.ts`<br>`apps/psionic-code/src/telemetry/costLedger.ts`<br>`apps/psionic-code/src/tui/layout.ts` | Add `OPENAGENTS_HELIUM_MODEL_ID = "google/gemini-4-helium"`, aliases, `Shift+Tab` cycle entry, `psionic-cloud` and `antigravity-acp` harness entries, `$0.00` promo-aware cost ledger display, and compact TUI label (`Helium`). |

---

## 3. Free Gemini Helium Launch Promo Architecture

### 3.1 Goals & Non-Negotiables

- **Zero friction for real users:** Any authenticated OpenAgents user (WorkOS login on Web, Desktop, or `psionic-code /login`, or an authenticated OpenAgents API key) can use `google/gemini-4-helium` at **`$0.00`** during the promo window — **even with a `$0.00` USD credit balance and no credit card on file**.
- **Zero anonymous upstream bleed:** Unauthenticated requests are **rejected (`401`)**. Unlike self-hosted `inkling-2-mini-64k`, Helium incurs real upstream Google API spend per token, so every free call must bind to an authenticated `accountId`.
- **Fail-closed spend protection:** An automated global daily USD cap circuit breaker + per-account daily caps guarantee that abusive traffic or bot farms cannot create an unbounded upstream bill.
- **Zero-deploy start, adjust, and sunset:** Every promo threshold and kill-switch is environment-configurable in `ServerEnvConfig.ts`.

### 3.2 Server Configuration & Kill-Switches (`ServerEnvConfig.ts`)

| Env Var | Type / Default | Purpose |
| :--- | :--- | :--- |
| `OA_HELIUM_FREE_PROMO_ENABLED` | `boolean` (default `false` in code; `true` in staging/prod during promo) | Master kill-switch; flipping to `false` immediately reverts Helium to standard USD credit billing |
| `OA_HELIUM_FREE_PROMO_ENDS_AT` | ISO-8601 UTC string (e.g. `2027-01-18T00:00:00Z`) | Hard expiry timestamp; promo automatically deactivates once `Date.now() >= Date.parse(endsAt)` (fail-closed if unparseable) |
| `OA_HELIUM_FREE_PROMO_RPM` | `number` (default `15`) | Per-account requests-per-minute limit on the free promo rail |
| `OA_HELIUM_FREE_PROMO_IP_RPM` | `number` (default `45`) | Per-IP burst cap to blunt multi-account farm abuse |
| `OA_HELIUM_FREE_PROMO_DAILY_REQUESTS` | `number` (default `200`) | Per-account UTC daily free request cap |
| `OA_HELIUM_FREE_PROMO_DAILY_TOKENS` | `number` (default `2_000_000`) | Per-account UTC daily combined input+output free token cap (cached input weighted at `0.1×` so long coding sessions with prompt caching aren't penalized) |
| `OA_HELIUM_FREE_PROMO_GLOBAL_DAILY_USD_CAP` | `number` (default `250`) | Global daily estimated upstream USD spend circuit breaker across all promo users; once reached, new free-tier calls degrade gracefully (§3.4) |
| `OA_HELIUM_UPSTREAM_MODEL` | `string` (default `google/gemini-4-helium`) | Exact upstream model slug sent to Google / Vertex / OpenRouter |

### 3.3 Request Normalization, Admission & Metering Flow

Today, `apps/web/src/server/routes/inferenceRoutes.ts` (`L706–L745`) and `apps/web/src/server/lib/inferenceRequestNormalization.ts` (`L650–L665`) implement a single `isFreeTier: boolean` path that hardcodes `INKLING_2_MINI_64K_MODEL_ID` in its `429` error string and shares one `freeTierRateLimiter`.

We generalize this cleanly without breaking `inkling-2-mini-64k`:

1. **Typed Free-Tier Discriminator (`inferenceRequestNormalization.ts`):**
   Add `freeTierKind: "inkling_64k" | "helium_promo" | null` alongside `isFreeTier: boolean`:
   - `inkling-2-mini-64k` (`chat` endpoint) → `isFreeTier: true`, `freeTierKind: "inkling_64k"`.
   - `google/gemini-4-helium` when `isHeliumFreePromoActive(now, env)` is `true` AND request is authenticated → `isFreeTier: true`, `freeTierKind: "helium_promo"`.
   - Otherwise → `isFreeTier: false`, `freeTierKind: null` (standard paid USD credit path).
2. **Layered Guardrail Evaluation (`inferenceRoutes.ts`):**
   When `freeTierKind === "helium_promo"`:
   - Verify authenticated principal (`accountId` required; reject anonymous with `401`).
   - Check global daily USD circuit breaker (`heliumPromoMeter.checkGlobalCap()`).
   - Check per-IP RPM (`heliumPromoIpLimiter`) and per-account RPM (`heliumPromoAccountLimiter`).
   - Check per-account UTC daily request & weighted token quota (`heliumPromoDailyQuota.check(accountId)`).
3. **Graceful Quota Exhaustion & Paid Fallback:**
   - **If per-account free quota is reached OR global promo cap is reached:**
     - Check the account's paid/starter USD balance (`creditLedger.getAccountSummary(billingAccountId)`).
     - If `balanceUsdMicros > 0`, **seamlessly fall through to standard USD credit billing** for this turn (`effectiveIsFreeTier = false`) and attach header `x-openagents-helium-promo: quota_fallback_paid` so clients never break mid-coding-session!
     - If `balanceUsdMicros <= 0`, return `429` with `code: "helium_promo_quota_reached"`, `retryAfterSec` (seconds until UTC midnight reset or RPM window), and clear user-facing copy naming local `PQ4A` (`$0.00`) or adding USD credits as immediate alternatives.
4. **Zero-Charge Billing + Full Usage Accounting (`inferenceChatResponseExecution.ts`):**
   - `shouldBillTurn = meterCredits && chosenPlane !== 0 && !effectiveIsFreeTier` → charges **`$0.00` (`costMicros = 0`)** when `effectiveIsFreeTier === true`.
   - `shouldRecordUsage` remains `true`, recording `inputTokens`, `outputTokens`, `cachedInputTokens`, `costMicros: 0`, and `promoTag: "helium_free_launch"` so the daily token quota, global USD spend tracker, and admin dashboards stay 100% accurate.
   - Attach response headers on promo turns:
     - `x-openagents-helium-promo: active`
     - `x-openagents-helium-promo-remaining-requests: <n>`
     - `x-openagents-helium-promo-ends-at: <ISO-8601>`
5. **Catalog Discovery (`GET /api/v1/models`):**
   Include `promo: { active: true, label: "Free", endsAtIso }` on `google/gemini-4-helium` whenever the promo is active so Web, Desktop, and Psionic Code render promo status dynamically from the server with zero hardcoded expiry dates in clients.

### 3.4 UI & Copy Discipline (Darklit v2 Compliance)

Per [DESIGN-BIBLE.md](../design/DESIGN-BIBLE.md):
- **Model picker item:** `Gemini 4 Helium` with subtle inline `Free` status (`RingGlyph` / `InlinePair`, zero ALL-CAPS pills, zero chrome monospace, zero rest-state marketing paragraphs).
- **USD-only money copy:** `$0.00` during promo; zero sats/Bitcoin/Wallet references anywhere in v1 UI.
- **Unauthenticated prompt:** `"Log in"` (never `"Sign in"`).
- **Wordiness & lint gates:** Must pass `pnpm audit:wordiness:check`, `pnpm design:lint:check`, `pnpm --dir apps/web check:ui`, and `pnpm --dir apps/web shots` with inspected screenshots before shipping UI changes.

---

## 4. Psionic Code `v0.2` → `v0.3` Local / Cloud Cutover

### 4.1 Why Cut Over Now

During `v0.2.0`–`v0.2.2`, `apps/psionic-code/` enforced a strict local-Psionic-only npm bundle (`--profile local-psionic`) that dead-code-eliminated `#capabilities/cloud` and `#capabilities/delegates` so the local PQ4A + Mistral 5 Nano harness could harden without cloud coupling.

**`v0.2.2` completes the `v0.2` local-only series.** All cloud infrastructure (`src/capabilities/cloud.live.ts`, `src/capabilities/delegates.live.ts`, `src/chat/providerCloud.ts`, `src/chat/harnesses/psionicCloudHarness.ts`, `src/delegates/antigravityHarnessAdapter.ts`, `src/auth/openagentsAuth.ts`, `src/chat/delegationCommands.ts`, and `vitest.cloud.config.ts`) is **already built and green in-tree**. Cutting over to **`v0.3.0`** unlocks:
- **Local + Cloud in one binary:** Local Psionic (`PQ4A`, `Mistral 5 Nano`) works out-of-the-box at `$0.00` offline, while `/login` unlocks Cloud models (`Gemini 4 Helium` Free Promo, `Neon`, `Carbon`, `Hydrogen`) and pluggable subagents.
- **Hero onboarding hook:** Users without an Apple Silicon / CUDA GPU (e.g. `darwin-x64`, `win32-x64` CPU-only, thin laptops) can run `npx psionic-code`, `/login`, and immediately code with **Free Gemini 4 Helium** instead of hitting a hardware wall.
- **Hybrid Local + Cloud delegation:** Local `PQ4A` can orchestrate fast parallel `Gemini 4 Helium` subagents (or escalate to `Neon` / `Carbon`) via `/delegation` and `agent(...)`.

### 4.2 Build Profile & Package Changes (`apps/psionic-code`)

| Area | `v0.2.x` Behavior | `v0.3.0` Behavior |
| :--- | :--- | :--- |
| **Package Version** | `0.2.2` | Bump to `0.3.0-rc.1` (staging) → `0.3.0` (`latest`) |
| **Default `build-npm.ts` `--profile`** | `"local-psionic"` | **`"cloud"`** (unified Local + Cloud binary) |
| **Compile-time flags in `buildProfileCompileArgs("cloud")`** | Missing `__PSIONIC_FEATURE_DELEGATES__=true` *(bug!)* | Explicitly define:<br>`--conditions=psionic-cloud`<br>`--conditions=psionic-delegates`<br>`--conditions=psionic-dev-tbench`<br>`__PSIONIC_BUILD_PROFILE__="cloud"`<br>`__PSIONIC_FEATURE_CLOUD__=true`<br>`__PSIONIC_FEATURE_DELEGATES__=true`<br>`__PSIONIC_FEATURE_REMOTE__=true`<br>`__PSIONIC_FEATURE_OTEL__=true`<br>`__PSIONIC_FEATURE_UPDATER__=true`<br>`__PSIONIC_FEATURE_DEV_TBENCH__=true`<br>`__PSIONIC_FEATURE_WORKSPACE_TRUST__=true` |
| **Strict Local-Only Build (`--profile local-psionic`)** | Default npm build | **Preserved** as an explicit build flag (`bun scripts/build-npm.ts --profile local-psionic`) and CI gate (`pnpm --dir apps/psionic-code test:local && pnpm --dir apps/psionic-code verify:purity`) so air-gapped / zero-cloud builds never regress |
| **Cloud Bundle Verification Gate** | None (only `verify-local-bundle.ts`) | Add **`scripts/verify-cloud-bundle.ts`** (`pnpm --dir apps/psionic-code verify:cloud`) verifying compiled `v0.3` binary smoke tests (§4.5) |
| **Re-enabled User Surfaces in `v0.3`** | Gated out in `v0.2` | `/login`, `/logout`, `/whoami`, `/provider`, `/remote-control`, `/delegation`, `auto\|local\|cloud` in `/mode` & `/config`, `psionic-code login\|logout\|whoami\|update`, OpenAgents Cloud models & USD credit telemetry |

### 4.3 Runtime Local / Cloud Split Contract

Having both Local and Cloud in one binary must **never** blur privacy or egress guarantees. `v0.3` enforces an explicit 3-state execution mode (`auto` | `local` | `cloud`):

| Mode | Trigger | Inference Egress Policy | Model Availability |
| :--- | :--- | :--- | :--- |
| **`local`** *(strict fail-closed)* | `--local`, `PSIONIC_MODE=local`, `/mode local`, or selecting `local/*` when `mode=local` | **Zero cloud inference egress.** Refuses any `google/*` or cloud subagent dispatch with an actionable error (`"Local-only mode is active. Switch with /mode auto or /mode cloud."`). Loopback Psionic servers (`:8093`, `:18794`, `:8094`) only. | Local Psionic models (`local/pq4a`, `local/mistral-5-nano`, installed packs) |
| **`auto`** *(default in `v0.3`)* | Default when neither `--local` nor `--cloud` is passed | **Explicit per-model routing.** Local models (`local/*`) stay 100% on loopback; cloud models (`google/gemini-4-*`, `openagents/*`) route to OpenAgents Cloud when authenticated. **Never silently falls back from a local model to cloud** without user action or an explicit `/delegation` policy. | Local Psionic + (if logged in) OpenAgents Cloud (`Helium`, `Neon`, `Carbon`, `Hydrogen`) + configured BYOK |
| **`cloud`** | `--cloud`, `PSIONIC_MODE=cloud`, or `/mode cloud` | Routes primary turns to OpenAgents Cloud (requiring `/login`); fails fast with `/login` guidance if unauthenticated. | OpenAgents Cloud (`google/gemini-4-helium` default during promo, `Neon`, `Carbon`, `Hydrogen`, `openagents/pq4a`) |

### 4.4 First-Run Onboarding, Model Cycle & Subagent Defaults

1. **First-Run Onboarding (`src/modes/setupCli.ts`):**
   - Present a clean 2-option Local / Cloud choice on first run:
     - **Local Psionic** — `PQ4A` / `Mistral 5 Nano` on Apple Silicon Metal or Linux CUDA (offline, `$0.00`, no account).
     - **OpenAgents Cloud** — **Gemini 4 Helium (Free promo)**, Neon, Carbon via `/login` (works on any CPU/OS, zero local GPU required).
   - On platforms without local Psionic GPU acceleration (`darwin-x64`, `win32-x64` without CUDA), highlight **OpenAgents Cloud (Free Gemini 4 Helium)** as the fastest zero-setup path while still allowing local setup.
2. **Primary Model Cycle (`src/chat/primaryModelCycle.ts` — `Shift+Tab`):**
   - When authenticated (`cloudAuth` present): cycle seamlessly across installed Local Psionic models (`local/pq4a`, `local/mistral-5-nano`) **and** Cloud models (`google/gemini-4-helium`, `google/gemini-4-neon`, `google/gemini-4-carbon`).
   - When unauthenticated: cycle across Local Psionic models only (and `/model helium` gives a clear one-line `/login` prompt).
3. **Subagent & Delegation Defaults (`delegates.live.ts`, `delegationCommands.ts`, `psionicCloudHarness.ts`, `antigravityHarnessAdapter.ts`):**
   - Register `google/gemini-4-helium` (`aliases: ["helium", "gemini-4-helium", "openagents/helium"]`) on both `psionic-cloud` and `antigravity-acp` harnesses.
   - Make `google/gemini-4-helium` the recommended fast parallel subagent model (ideal for multi-file exploration, test synthesis, and parallel fan-out), keeping `google/gemini-4-neon` and `google/gemini-4-carbon` available for deep-reasoning escalation.
4. **TUI Status & Cost Display (`src/tui/layout.ts`, `src/telemetry/costLedger.ts`):**
   - Compact model pill: `Helium · Free` when `x-openagents-helium-promo: active` is observed (or `Helium` post-promo); `/usage` shows tokens + `$0.00 (Free promo)` for promo turns and exact USD micros for paid turns.

### 4.5 `v0.3` Verification Gate (`scripts/verify-cloud-bundle.ts`)

Every `v0.3.x` npm build must pass **both**:
1. **Compiled `cloud` binary smoke suite (`verify:cloud`):**
   - `--version` reports `0.3.x` and build profile `cloud`.
   - `--local -p "/model"` succeeds offline with zero cloud calls and refuses cloud model selection fail-closed.
   - `/login`, `/delegation`, `/provider`, `/remote-control`, `/bench` are present in command help.
   - `google/gemini-4-helium` resolves via `/model helium`, `primaryModelCycle`, `psionic-cloud` harness, and `antigravity-acp` harness.
   - Live authenticated streaming turn against `POST /api/v1/chat/completions` with `model: "google/gemini-4-helium"` completes end-to-end with tool calling and `$0.00` promo header.
2. **Non-regression of local-only build (`test:local` + `verify:purity`):**
   - `pnpm --dir apps/psionic-code test:local` and `bun scripts/verify-local-bundle.ts` continue to pass with `0` forbidden cloud bytes when built with `--profile local-psionic`.

---

## 5. Phased Implementation Plan

Execute in 4 sequential waves (lanes inside each wave are zero-collision and parallelizable):

### Wave 1 — Canonical Catalog, Confect/Convex Ledger & Free Helium Promo Gateway
- **Lane 1A (Shared + Confect):** Add `google/gemini-4-helium` to `packages/shared/src/{gateway,credits,provider-accounts,vertex-thoughts}.ts`, `packages/agent/src/{neonProviderPlugin,engine/parseModelRef,tbench/tbenchPareto}.ts`, and `apps/web/confect/shared/credits.ts`.
- **Lane 1B (Inference Gateway & Promo Guardrails):** Implement `OA_HELIUM_FREE_PROMO_*` in `ServerEnvConfig.ts`, `freeTierKind` in `inferenceRequestNormalization.ts`, layered RPM/daily/global-USD caps + paid fallback + promo headers in `inferenceRoutes.ts` and `inferenceChatResponseExecution.ts`, and `/api/v1/models` promo metadata in `meshTypesAndCatalog.ts` + `OpenAgentsCloudRouter.ts`.
- **Wave 1 Gate:** `pnpm check:packages && pnpm test:packages`, gateway + promo unit/integration tests (including `$0.00` balance admission, RPM `429`, daily cap → paid fallback, global USD circuit breaker, expired timestamp fail-closed).

### Wave 2 — Web, Desktop & Public Docs
- **Lane 2A (Web UI & Docs):** Add `Gemini 4 Helium` (with Darklit v2 `Free` indicator when promo active) to `apps/web/src/client/app/{schemas,helpers}.ts`, `models.json`, `playground.json`, and `apps/web/content/docs/psionic-code/{models-and-reasoning,subagents}.md`; regenerate docs (`pnpm --dir apps/web generate:docs`).
- **Lane 2B (Desktop):** Wire `google/gemini-4-helium` into `apps/desktop/src/main/mcp/desktopHostControlBackend.ts` and Desktop model selection/sync.
- **Wave 2 Gate:** `pnpm --dir apps/web verify`, `pnpm --dir apps/web check:docs`, `pnpm audit:wordiness:check && pnpm design:lint:check`, `pnpm --dir apps/web check:ui`, `pnpm --dir apps/web shots` (inspect generated screenshots), `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test`.

### Wave 3 — Psionic Code `v0.3.0` Local/Cloud Cutover
- **Lane 3A (Helium in Psionic Code):** Wire `google/gemini-4-helium` into `provider.ts`, `providerCloud.ts`, `primaryModelCycle.ts`, `preferences.ts`, `delegationCommands.ts`, `subagent.ts`, `delegates.live.ts`, `psionicCloudHarness.ts`, `antigravityHarnessAdapter.ts`, `costLedger.ts`, and `layout.ts`.
- **Lane 3B (`v0.3` Build Profile & Onboarding):** Flip `build-npm.ts` default `--profile` to `"cloud"`, fix missing `__PSIONIC_FEATURE_DELEGATES__=true` in `buildProfileCompileArgs("cloud")`, add `scripts/verify-cloud-bundle.ts` + `verify:cloud` script, update `setupCli.ts` with 2-path Local/Cloud onboarding, enforce strict fail-closed `--local` / `/mode local` guardrails, and bump `apps/psionic-code/package.json` to `0.3.0-rc.1`.
- **Wave 3 Gate:** `pnpm --dir apps/psionic-code check`, `test:local`, `test:cloud`, `verify:purity`, and `verify:cloud`.

### Wave 4 — Live Lockstep Rollout & E2E Verification (`DEPLOY.md`)
1. **Convex-before-Vercel lockstep:** Bump `vendor/openagents` in `~/work/openagents.com`, run `pnpm convex:deploy:staging && pnpm convex:deploy:production && pnpm convex:check:production`, set `OA_HELIUM_FREE_PROMO_*` + verified `OA_HELIUM_UPSTREAM_MODEL` env vars, deploy Vercel, and verify live `https://openagents.com` (`GET /api/v1/models` + live authenticated `$0.00`-balance `google/gemini-4-helium` streaming turn).
2. **Desktop:** Build & verify `apps/desktop/build.sh` with live Helium turn + local PQ4A switch.
3. **Psionic Code `v0.3.0` npm rollout:** Publish `0.3.0-rc.1` to `staging` dist-tag, verify `npx psionic-code@staging` across local (`--local`) and cloud (`/login` + Free Helium turn + parallel subagent) flows, then atomically promote `0.3.0` to `latest`.

---

## 6. Owner Decisions & Rollout Parameters to Confirm Before Wave 4

| # | Parameter | Recommended Default | Why It Matters |
| ---: | :--- | :--- | :--- |
| **1** | **Upstream Provider & Model Slug** | Verify live Google Gemini API / Vertex AI / OpenRouter slug and set `OA_HELIUM_UPSTREAM_MODEL` | Launch-day slugs sometimes carry a `-preview` or versioned suffix |
| **2** | **Promo Window Duration** | 30 days (`OA_HELIUM_FREE_PROMO_ENDS_AT=2027-01-18T00:00:00Z`) | Clear, finite launch campaign; auto-expires fail-closed |
| **3** | **Per-Account Daily Cap & Global Circuit Breaker** | `200` req/day, `2M` weighted tokens/day, `$250/day` global cap | Generous for real coding sessions, bounded worst-case upstream cost |
| **4** | **Default Cloud Model During Promo** | Keep `google/gemini-4-helium` as featured Free default for `$0.00`-balance & new cloud users; preserve existing users' saved `selectedModel` | Maximizes promo adoption without silently switching paying `Neon`/`Carbon` users |
| **5** | **Post-Promo USD Pricing** | `10%` below Google's published Helium GA list price | Matches OpenAgents' Gemini 4 pricing rule once Google publishes final Helium API rates |
