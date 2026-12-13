# Cheaper Inference Audit & OpenAgents Blueprint

**Date:** 2026-12-13  
**Status:** Research Note (Read-Only Upstream Audit — Nothing Executed Locally)  
**Target Reviewed:** `https://www.cheaperinference.com/docs` (operated by **Keak AI, Inc.**, Middletown, DE)  
**Sources Audited (HTTP read-only, 2026-12-13):**
- Public site & docs: `/`, `/docs`, `/docs/integrations`, `/docs/optimization`, `/docs/content-protection`, `/api-reference`, `/markets`, `/sellers`, `/gpu`, `/enterprise`, `/techniques`, `/pricing-history`, `/status`, `/blog/how-to-cut-your-ai-costs-without-switching-models`, `/robots.txt`, `/sitemap.xml`, `/llms.txt`
- Legal & operational disclosures: `/legal/terms`, `/legal/privacy`, `/legal/seller-agreement` (v1.3, eff. 2026-12-07), `/legal/subprocessors` (live unreviewed draft)
- Live public API metadata: `GET https://api.cheaperinference.com/openapi.json` (OpenAPI 3.1.0, 74 paths) and `GET https://api.cheaperinference.com/public/models` (741 models)
- OpenAgents context cross-referenced on `origin/main`: `apps/web/src/server/routes/inferenceRoutes.ts`, `apps/web/src/server/routes/stripeCreditsRoutes.ts`, `packages/shared/src/node/inference-compression.ts`, `runtime/gateway/fleet-router-policy.coax`, `runtime/gateway/plan.coax`, `runtime/pay/usd-credit-policy.coax`, `runtime/cloud/compute-pricing-policy.coax`, `protocols/nostr/nips/openagents/{NIP-MKT,NIP-PYLON,NIP-ATT,NIP-OPT,NIP-EVAL}.md`, `docs/audits/2026-12-12-one-organism-production-readiness-audit.md`, and `docs/research/2026-12-08-infercrane-audit-and-takeaways.md`.

---

## 1. Executive Summary & TL;DR

**Cheaper Inference** (`cheaperinference.com`, built by **Keak AI, Inc.**) is a **prepaid-wallet, OpenAI- and Anthropic-compatible discount inference gateway** paired with an open-source client router funnel (**OmniRoute**) and a pitched-but-grey-market **"sell your unused cloud AI API keys" marketplace** (`/sellers`).

The site and implementation are visibly **vibecoded** — running an entire LLM inference proxy on Vercel Next.js serverless routes (`4.5 MB` body limit, `795s` timeout ceiling), shipping multi-megabyte SSR HTML payloads (`4.41 MB` on `/pricing-history`, `2.83 MB` on `/api-reference`), and publishing an unreviewed AI-generated `/legal/subprocessors` draft live in production that accidentally reveals their entire backend and supply reality.

**Yet the underlying commercial model and buyer-facing API wedge are genuinely strong — and OpenAgents is far better positioned to execute the real, legitimate, non-duct-tape version of it.**

| Dimension | Cheaper Inference Reality | What OpenAgents Should Do |
| --- | --- | --- |
| **Buyer wedge** | Zero-subscription `$25` prepaid USD wallet; 2-line `baseURL` + `apiKey` drop-in for OpenAI + Anthropic SDKs and coding agents (`Claude Code`, `Codex`, `Cursor`, `Cline`, `OpenCode`); never-above-list guarantee + per-request savings receipts. | **Adopt and sharpen.** Fits OpenAgents v1.0 USD-credits-only architecture (`runtime/pay/usd-credit-policy.coax`) and native Desktop/Web/CLI agent flows. |
| **Routing API ergonomics** | Declarative per-request controls: `min_discount_percent` price ceiling, `ranking` (`balance`/`discount`/`speed`/`throughput`), `zdr: true`, `region_routing`, `provider.quantizations`, prompt-cache affinity & `require` mode, white-label keys, `/llms.txt` + copyable `.md` agent setup guides. | **Adopt the clean core; skip the bloat.** Add verifiable receipts (`plane`, `at_level`, `model_merkle_root`) that Cheaper Inference cannot produce. |
| **Infrastructure** | Next.js on Vercel + Supabase Postgres + GCS + Stripe. Only **2** inference upstreams live today (1 unnamed broker + Vercel AI Gateway); 6 open-weight hosts unshipped; Bedrock seller routing "not started." | **Beat decisively.** Keep our single canonical base URL **`https://openagents.com/api/v1`** (already shipping gzip/br decompression via `inference-compression.ts`), finish wiring all 4 native Coax/Psionic planes (`fleet-router-policy.coax` + Convex persistence), and back `/api/v1/*` with a Cloud Run / Coax streaming origin whenever we need to shed Vercel's `4.5 MB` / `800s` / WebSocket ceilings — without breaking `openagents.com/api/v1`. |
| **Supply side** | Pitches users to upload AWS Bedrock / Foundry / Anthropic / OpenAI API keys (`/sellers`), dumps 100% of ToS ban risk onto sellers (Seller Agreement §4.2, §6.1–6.2, §12.1), and charges sellers `~$0.15/1k reqs` for Content Protection screening. | **Reject grey-market closed-key resale.** Supply open-weight models via **own TPU/TEE GPU fleet + verified Pylon Swarm** (`NIP-PYLON` + `NIP-ATT` + Merkle-pinned weights); source closed frontier models strictly through authorized volume/wholesale or BYOK. |
| **Privacy / ZDR** | Retains prompts/outputs in GCS by default unless `zdr: true` (even after account closure!). Only **10 / 741 (1.3%)** catalog models have discounted ZDR; 490 have `none` and 241 fall back to list-price rails. | **Turn into our headline moat.** Plane 0 (local `$0.00`) + Plane 1 (TDX/SEV-SNP Confidential Cloud TEE GPUs) deliver **discounted, hardware-attested ZDR** by default. |

---

## 2. Behind the Curtain: The "Vibecoded" Audit (Concrete Receipts)

### 2.1 Serverless Duct Tape on the Hot Path

Probing `https://api.cheaperinference.com/openapi.json` returns:
```text
server: Vercel
x-matched-path: /api/openapi.json
x-nextjs-rewritten-path: /api/openapi.json
x-nextjs-rewritten-query: host=api.cheaperinference.com
```
They are running the inference gateway itself on **Vercel Next.js serverless functions**, backed by **Supabase Postgres**, **Google Cloud Storage** (for retained prompts/outputs), and **Stripe**. Every major quirk in `/docs` is a direct scar from Vercel platform limits:

- **`4.5 MB` request body wall (`/docs`):** Because Vercel rejects serverless payloads > `4.5 MB` before user code runs (*"enforced before the request reaches this API, so an oversized body is refused without a usable error"*), they had to ship a custom Node/Python `ci-gzip-fetch.mjs` client wrapper (`/docs/integrations`) plus a stateful `POST /v1/uploads` temporary-image endpoint (which breaks under `zdr: true`).
- **`795s` / `295s` hard timeouts (`/docs`):** Text endpoints hard-terminate at `795 seconds` (Vercel Fluid Compute / Enterprise `800s` `maxDuration` minus `5s`) and image/video endpoints at `295 seconds` (Vercel Pro `300s` minus `5s`).
- **74-endpoint Next.js monolith (`/openapi.json`):** One API surface mixes core OpenAI/Anthropic inference with GitHub PR prompt-optimization bots (`/v1/prompt-studio/repo-runs`, `/v1/repos/pull-requests`), chat-channel savings digests (`/v1/channels/{id}/send-report`), security strike recording (`/v1/security/strikes`), and OpenAlex daily paper scraping.

### 2.2 Live Production `/legal/subprocessors` Is an Unreviewed AI Codebase Dump

Their live production page at `https://www.cheaperinference.com/legal/subprocessors` literally carries this banner:
> *"Legal / Draft, not reviewed — This page has not been reviewed by counsel. It is a working draft assembled from the codebase so that the list is accurate about who processes data. It is not published policy and creates no commitment. Draft — not legal copy. Do not rely on this page."*

Because an agent generated it straight from the repo's outbound HTTP calls, it inadvertently reveals the exact gap between marketing copy and live supply:

| Provider in `/legal/subprocessors` | Stated Role | Actual Status in Prod |
| --- | --- | --- |
| **Primary marketplace upstream** *(name withheld)* | *"The spare-capacity marketplace that serves most inference requests, and the source of the price and model feeds."* (Section 4 admits *"a separate copy rule forbids naming that vendor on customer-facing pages."*) | **In use today** |
| **Vercel AI Gateway** | *"Alternative inference route, used when it prices below the marketplace."* | **In use today** |
| **DeepInfra, AkashML, EZModel, Venice AI, W&B Inference, Novita** | Hosted open-weight inference | **Committed, not yet in use** |
| **AWS Bedrock (seller credentials)** | *"Reachable only through a seller's own credentials"* | **Not planned; depends on work that has not started** |

In short: despite homepage copy highlighting *"Lab partnerships"*, *"Competing data centers"*, and *"Sell your Bedrock/Foundry/Anthropic/OpenAI capacity"*, live production routing today is effectively a **wrapper around one unnamed upstream spare-capacity broker plus Vercel AI Gateway**.

### 2.3 Catalog & Discount Reality (`GET /public/models`, 741 Models)

Auditing all **741** models returned by `https://api.cheaperinference.com/public/models` on 2026-12-13:

- **Modalities:** `379` text, `110` image, `78` video, `52` embedding, `38` speech, `34` transcription, `29` decision, `11` realtime, `9` rerank, `1` extraction.
- **Flat tier discounts dominate (68% of catalog):**
  - **254 models** sit at **exact `15.00%`** discount (including most Anthropic batch/standard SKUs and OpenAI batch SKUs).
  - **251 models** sit at **exact `35.00%`** discount (including `66 / 123` OpenAI models like `gpt-6.3-astra` at `$5.20/$26.00` vs `$8.00/$40.00` list, plus many fast/pro SKUs).
  - **90 models** have **`0.00%`** discount.
  - Only **146 models** show dynamic/non-round discounts — concentrated in open-weight models (`glm-5.3-flash` at `77.01%`, `glm-5.3` at `74.88%`, `qwen3.6-35b-a3b` at `78.84%`, `deepseek-v4.1-flash-1017` at `53.92%`) or slight spreads (`claude-sonnet-5.5` at `15.64%`, `claude-fable-5.2` at `15.16%`).
- **ZDR is almost nonexistent at discounted rates:**
  - `zero_data_retention`: `false` on **all 741** default catalog entries.
  - `zero_data_retention_route`: **`none` on 490 models (66.1%)**, **`rail_only` on 241 models (32.5%)** (routes to non-discounted full-price rail when `zdr: true`), and **`discounted` on only 10 models (1.3%)** — all open-weight or non-OpenAI/Anthropic (`deepseek-v4.1-flash-1017`, `deepseek-v4-flash-0731`, `glm-5.3`, `glm-5.3-flash`, `glm-5.2`, `qwen3.8-27b`, `qwen4-35b-a3b`, `kimi-k3`, `kimi-k3.1-pro`, `ergo-1.0`).
- **Default prompt retention trap (`/docs`):** Without `zdr: true`, Cheaper Inference retains prompts, files, and outputs in Google Cloud Storage — and explicitly discloses that **turning ZDR on later or closing your account does not delete already-retained content** (only a manual privacy-form deletion request does).
- **Unverified quantization claims (`/docs`):** Under `provider.quantizations`, they openly state: *"Precision is what the host reports. We do not verify the weights."* And without the filter, *"A 4-bit build can serve the first attempt even when a 16-bit build is available."*

### 2.4 Frontend & Docs Bloat Tells

| Route | Raw HTML Size | Visible Text | HTML:Text Ratio | Notable Tells |
| --- | ---: | ---: | ---: | --- |
| `/pricing-history` | `4,410 KB` | `52.0 KB` | `84.8×` | Multi-megabyte RSC inline payload serialized into initial HTML |
| `/api-reference` | `2,830 KB` | `325.8 KB` | `8.7×` | Entire 74-endpoint OpenAPI tree dumped into one static SSR page |
| `/markets` | `1,056 KB` | `6.3 KB` | `168.7×` | 1 MB RSC JSON blob for 6 KB of SSR text |
| `/docs` | `728 KB` | `109.8 KB` | `6.6×` | Single monolithic docs page (157 headings) |
| All pages (global nav) | — | — | — | Static SSR markup leaks `Getting your workspace ready…` and `Loading…` into nav; `/status` repeats `90 days ago 100.00% uptime Today` across 14 rows |

---

## 3. Why the Business Model Works (And Where the Legal Landmine Is)

Stripping away the Vercel duct tape and unshipped stubs, Cheaper Inference nailed **five commercial mechanics** that make an inference gateway sticky, high-margin, and self-distributing:

### 3.1 What Actually Makes Money Here

1. **Zero-Friction Drop-In Wedge ("Same Models, 2 Lines, Never Above List"):**
   - Developers refuse to rewrite SDKs or accept quality regressions. Swapping `baseURL` + `apiKey` on existing OpenAI (`Chat Completions`, `Responses`) and Anthropic (`Messages`, `count_tokens`) clients removes adoption friction completely.
   - **Price-lock + never-above-list guarantee:** Rate is fixed at acceptance; if the cheapest route fails before first token and falls back to a pricier route, the customer still pays no more than the accepted rate (and never above official lab list price). That turns a commodity proxy into a risk-free "strictly dominant" switch.
2. **Prepaid Non-Refundable USD Wallet Float (`$25` min + Auto-Recharge):**
   - Zero monthly subscription friction, upfront cash collection via Stripe, auto-recharge thresholds, and clean `balance_usd` = `available_usd` + `reserved_usd` hold/settle accounting.
   - Eliminates bad-debt / fraud exposure that kills postpaid API startups, while creating positive working capital float.
3. **Coding-Agent Distribution Flywheel:**
   - Coding agents (`Claude Code`, `Codex`, `Cursor`, `Cline`, `Roo Code`, `OpenCode`, `OpenClaw`, `Pi`) burn 10×–50× more tokens per seat than chat apps and have massive prompt-cache reuse.
   - Cheaper Inference targets them directly via:
     - **OmniRoute** (MIT-licensed open-source local router sponsored by Keak that drives users straight into Cheaper Inference as an upstream).
     - **`/llms.txt` + `/llms-full.txt` + copyable `.md` setup guides** per coding agent + **hosted MCP server** (`https://api.cheaperinference.com/mcp`) so coding agents literally wire themselves up.
     - **Prompt-cache affinity (`x-ci-prompt-cache-session`) & `require` mode**, which is existential for Claude Code / agent loops where a single cache miss destroys a 15% list discount.
4. **Visible, Provable Savings Receipts (Built-In Retention & Viral Proof):**
   - Every buffered response (and opt-in SSE stream via `x-ci-stream-receipt: 1`) returns exact 6-decimal `billed_cost_usd` plus `x-ci-saved-usd` and `x-ci-tokens-saved`.
   - Workspace `Team Savings` endpoints and scheduled Slack/chat digests give engineering leads and CFOs an automatic monthly justification to keep shifting traffic over.
   - **White-label keys** (stripping all `x-ci-*` headers/fields) turn B2B AI SaaS companies into silent wholesale volume accounts.
5. **Four Layered Margin Engines (Not Just Thin Arbitrage):**
   - **Layer 1 — Spread on wholesale / spot / open-weight competition:** Buy wholesale commitments and competing open-weight DC capacity; keep 2–10 pts of spread while passing 15–70% savings to buyers.
   - **Layer 2 — Prompt caching & request-level optimization:** Prompt caching, exact-match response cache, output caps, simple-query routing, and Prompt Studio (`Prompt Studio` evaluations are themselves billed to the user's API key!).
   - **Layer 3 — Enterprise evaluation funnel (`/enterprise`):** Free 20-minute spend audit → controlled A/B comparison on one workload → expand with receipts.
   - **Layer 4 — Dedicated GPU brokerage (`/gpu`):** Upsell high-spend API customers onto 1–2 year dedicated hardware (`NVIDIA B300` at `$9.00/GPU-hr` 1-yr, `$8.50/GPU-hr` 2-yr) once their token spend crosses dedicated break-even.

### 3.2 The Supply-Side Trap We Must NOT Copy: Grey-Market Key Reselling

Cheaper Inference's `/sellers` model invites random third parties to upload API credentials for **AWS Bedrock, Microsoft Foundry, Anthropic, Google AI Studio, and OpenAI** to monetize unused cloud credits or spend commitments. Their own **Seller Agreement v1.3** exposes why this is structurally fragile and legally toxic:

1. **ToS & Account-Ban Hot Potato (§4.2, §6.1–6.2, §12.1):**
   - Most major AI lab and hyperscaler agreements prohibit unauthorized third-party API resale and credit liquidation. Keak disclaims all review (*"KEAK HAS NOT REVIEWED YOUR CLOUD TERMS"*), puts 100% of suspension/credit-forfeiture risk on the seller, and demands full seller indemnification against Cloud Provider claims.
2. **Abuse-Contagion Tax (§5.4–5.9, `/docs/content-protection`):**
   - Because one abusive buyer prompt routed through a seller's Bedrock/Anthropic key can get that seller's entire AWS/Anthropic account terminated, Cheaper Inference had to build an inline 20-category Content Protection classifier and bill sellers `~$0.15 / 1,000 requests` just to reduce ban risk (and even then, it cannot scan tool-result text, audio, video, or URL images).
3. **Unverifiable "Non-Conforming Supply" (§4.3–4.4, §9.4–9.6):**
   - A rogue seller sitting behind an opaque API key can silently substitute a cheaper/quantized model, drop `reasoning_effort`/`tools`, or inflate reported token counts. Cheaper Inference has to rely on probabilistic fingerprinting, 90-day payout holds, and retroactive clawbacks — and still cannot cryptographically guarantee weight integrity or ZDR.
4. **Enterprise ZDR / Compliance Collapse:**
   - Routing enterprise prompts through anonymous third-party seller accounts destroys DPA/ZDR trust, explaining why `98.7%` of their catalog lacks discounted ZDR.

---

## 4. OpenAgents' Version: Legitimate, Verifiable, Own-Silicon + Swarm Discount Gateway

OpenAgents already owns the exact infrastructure, `#authority` policies, and protocol primitives to build **a strictly superior version of this business** — keeping every high-converting buyer mechanic while replacing grey-market key resale and Vercel duct tape with **verifiable compute planes**.

### 4.1 The Supply Moat: 4 Native Planes + Clean Wholesale Rail

Instead of reselling random users' OpenAI/Anthropic keys, back OpenAgents' existing canonical inference base URL (**`https://openagents.com/api/v1`** — `api.openagents.com` was retired on `2026-10-28`) with the 4 native planes already formalized in `runtime/gateway/fleet-router-policy.coax` plus one strictly authorized closed-model rail:

| Plane | Supply Source | Cost Advantage | Privacy / Integrity Guarantee |
| --- | --- | --- | --- |
| **Plane 0 — Owned / Local** | User's enrolled Macs / local GPUs (`@private` / Tailscale) | **`$0.00 / 1M tokens`** (hard `#authority` invariant) | Owner-only, zero egress, full local ZDR |
| **Plane 1 — Confidential Cloud TEE** | OpenAgents TDX+CC / SEV-SNP+CC GPU fleet (`oa-conf-h100-*`, `oa-conf-g4-*`) | Own-fleet wholesale + Psionic kernels (`1M` ctx) | **Hardware-attested ZDR (`AtLevel 4`)** — turns Cheaper Inference's `1.3%` ZDR weakness into our flagship feature |
| **Plane 2 — Dual-Mode Cloud TPUs** | OpenAgents TPU fleet (`v5litepod-8`, `v6e-8` + Psionic serving & Behavioral Cartridges) | True hardware marginal cost (`50%–85%` below closed-lab equivalents on open-weight frontier models: `Qwen4`, `DeepSeek`, `GLM`, `Kimi`, `Inkling`) | **Merkle-pinned weights** (`model_merkle_root`), zero silent 4-bit substitution |
| **Plane 3 — Verified Pylon Swarm** | Idle Macs & GPUs operated by Pylon peers (`NIP-PYLON` + `NIP-ATT` + `NIP-MKT`) | **Legitimate peer spare-capacity market** — operators monetize idle silicon running verified open-weight Psionic engines, NOT ToS-violating AWS/Anthropic keys | Zero-Downgrade Law: `peer_at_level >= req_min_at_level`, `0` strikes, `xp_level >= 2`, verified `model_merkle_root`, interactive P0 TTFT guardrail (`<= 600ms`) |
| **Plane 4 — Authorized Frontier Wholesale** | Direct volume commitments / authorized reseller agreements with OpenAI, Anthropic, Google — plus optional user **BYOK passthrough** | Pooled OpenAgents demand discount (`10%–35%` below list as volume scales) + **never-above-list guarantee** | Clean DPA, zero grey-market key risk, zero Content-Protection ban-tax |

**Why this beats Cheaper Inference structurally:**
- **Real supply-side marketplace without ToS suicide:** Anyone with an idle Mac Studio, H100/B200 node, or GPU cluster can become a **Pylon Seller** on OpenAgents — earning USD credits/payouts for serving Merkle-verified open-weight models (`NIP-PYLON` + `NIP-MKT`), with zero risk of getting an AWS or Anthropic account banned.
- **Discounted ZDR as a real product, not a `1.3%` footnote:** Every open-weight model running on Plane 0/1 (and `AtLevel 4` TEE Pylons) supports **discounted, hardware-attested ZDR** — and OpenAgents never retains prompts in GCS by default.
- **Cryptographic weight & quantization honesty:** Instead of *"Precision is what the host reports. We do not verify the weights"*, every OpenAgents response can attest the exact serving plane, `AtLevel`, quantization build, and `model_merkle_root`.

### 4.2 Copy vs. Reject vs. Upgrade Matrix

| Cheaper Inference Feature | Verdict | OpenAgents Design |
| --- | --- | --- |
| **Prepaid USD wallet** (`$25` min, auto-recharge, `available` vs `reserved`) | **Copy** | Already aligned with `runtime/pay/usd-credit-policy.coax` (pure integer `usd_micros`, exact hold/settle conservation, monthly spend caps, `$10`/`$25` Stripe top-ups, strictly USD credits in v1.0 UI). |
| **Dual OpenAI + Anthropic wire API** (`/v1/chat/completions`, `/v1/responses`, `/v1/messages`, `/v1/messages/count_tokens`) | **Copy** | Extend existing **`https://openagents.com/api/v1`** (`inferenceRoutes.ts` already serves `/api/v1/chat/completions`, `/api/v1/completions`, `oa_live_*` keys, and `32 MB` gzip/br decompression via `inference-compression.ts`) with `/api/v1/messages`, `/api/v1/messages/count_tokens`, and `/api/v1/responses` (plus optional Cloud Run reverse-proxy behind `openagents.com/api/v1/*` to eliminate Vercel `4.5 MB` / `800s` / WS ceilings while keeping one canonical URL). |
| **Never-above-list & rate-lock at acceptance** | **Copy** | Enforce in `#authority` pricing policy: lock catalog rate on admission; if fallback hits a higher-cost plane before first byte, gateway absorbs delta. |
| **Per-request `min_discount_percent` / price ceiling + `GET /v1/models/supply`** | **Copy & Upgrade** | Support both `min_discount_percent` and explicit `max_input_usd_per_m` / `max_output_usd_per_m`, fail closed with `503` when unmet, and expose live plane/supply depth via `GET /v1/models/supply`. |
| **`ranking`: `balance` / `discount` / `speed` / `throughput`** | **Copy & Upgrade** | Add a 5th first-class mode or constraint: **`privacy` (`at_level` / `zdr`)** + **`local_first`** (try user's enrolled Plane 0 node at `$0.00`, spill over to Cloud/Swarm only on overflow or >ctx). |
| **Prompt-cache affinity & `require` mode (`x-oa-prompt-cache-session`)** | **Copy** | Essential for coding-agent loops (`Claude Code`, `Codex`, OpenAgents Desktop/CLI). Route sticky by conversation prefix hash to preserve KV/prompt cache hits; report real `cache_hit_pct` (`null` when unreported, never fake `0`). |
| **Inline savings receipts (`billing.billed_cost_usd`, `saved_usd`, `x-oa-stream-receipt`)** | **Copy & Upgrade** | Emit fixed 6-decimal `billed_cost_usd`, `list_cost_usd`, `saved_usd`, `plane`, `at_level`, `model_merkle_root`, `routing_overhead_ms`, and `model_ttft_ms`. Power automatic workspace **Team Savings** reports. |
| **White-label API keys** | **Copy** | Strip `x-oa-*` headers and billing fields on white-label keys so B2B apps can embed OpenAgents inference silently. |
| **Public catalog + SHA-256 `pricing_version` + `/v1/pricing/changes`** | **Copy** | Clean unauthenticated `GET /public/models` (lightweight JSON, not 4.4 MB SSR HTML!) + polling delta feed. |
| **`/llms.txt` + per-agent `.md` setup guides + MCP** | **Copy** | Publish `/llms.txt`, `/llms-full.txt`, and copyable 1-minute setup guides for `Claude Code`, `Codex`, `Cursor`, `Cline`, `Roo Code`, `OpenCode`, plus zero-config default inside OpenAgents Desktop/CLI/Web. |
| **Grey-market `/sellers` API-key resale + `$0.15/1k` Content Protection** | **Reject** | Replace with **Pylon Compute Sellers** (`NIP-PYLON` + `NIP-ATT` + `NIP-MKT`) serving verified open-weight models on real hardware. |
| **Default prompt retention in GCS (opt-out via ZDR)** | **Reject** | **Zero prompt retention by default** on OpenAgents gateway; metadata-only billing ledger (`prompt_tokens`, `completion_tokens`, `billed_cost_usd`, latency, status). |
| **Blind prompt-munging techniques (whitespace collapse, silent output truncation)** | **Reject / Replace** | Replace with **evidence-gated optimization** (`NIP-OPT` + `NIP-EVAL` + InferCrane-style deterministic quality gates) and **Psionic Behavioral Cartridges** (compiled LoRAs that shrink reasoning verbosity or enforce schema compliance with measured `KL <= 0.06` nats instead of brittle regex hacks). |
| **Dedicated GPU brokerage (`/gpu`)** | **Upgrade (Phase 3)** | Offer seamless **Serverless API → Dedicated Psionic TPU/GPU Slice** migration behind the exact same model ID and API key for high-spend enterprise accounts. |

---

## 5. Recommended Phased Execution Plan for OpenAgents

### Phase 1 — Drop-In Discount Gateway MVP on `https://openagents.com/api/v1` (Fastest Revenue Wedge)
1. **Finish Wiring & Extend Our Canonical Gateway (`https://openagents.com/api/v1`):**
   - Keep **`https://openagents.com/api/v1`** as the single canonical base URL (already documented in `apps/web/src/client/content/models.json`, `MeshPage.ts`, and `AgentReady` PRM; `api.openagents.com` stays retired). Note that `openagents.com` currently runs on Vercel Production too (with `MAX_INFERENCE_DECODED_BYTES = 32 MB` gzip/br inflation already in `packages/shared/src/node/inference-compression.ts`); when uncompressed large-body, >800s streaming, or WebSocket requirements matter, route `openagents.com/api/v1/*` to a GCP Cloud Run / Coax streaming origin behind the same `openagents.com` domain rather than fragmenting base URLs.
   - Close the P0 live wiring gaps flagged in `docs/audits/2026-12-12-one-organism-production-readiness-audit.md` (`OA_TPU_US_URL`/`OA_TPU_ASIA_URL` live on prod, `OA_STRIPE_PRICE_TOPUP_*` synced, and `swarmPylons`/`cacheAffinity`/`settledByReceiptId` persisted in Convex instead of per-lambda RAM).
   - Add the missing drop-in endpoints to `apps/web/src/server/routes/inferenceRoutes.ts`: **`POST /api/v1/messages`**, **`POST /api/v1/messages/count_tokens`** (for Claude Code), **`POST /api/v1/responses`** (for Codex), **`GET /api/v1/models`** (public catalog + SHA-256 `pricing_version`), **`GET /api/v1/pricing/changes`**, and **`GET /api/v1/models/supply`**.
   - Reuse `runtime/gateway/plan.coax` pre-first-byte failover and `runtime/gateway/fleet-router-policy.coax` admission rules.
2. **Prepaid USD-Credit Accounting (`runtime/pay/usd-credit-policy.coax`):**
   - Wire Stripe top-ups (`$10` / `$25`+), auto-recharge, `balance_usd` / `available_usd` / `reserved_usd` hold-and-settle, per-key spend caps, and read-only reporting keys (`inference`, `usage:read`, `account:read`).
   - Enforce **never-above-list** + **rate-lock at acceptance** in `#authority` policy.
3. **Initial Model Catalog & Savings Receipts:**
   - Launch with **(a)** our own Plane 1/2 open-weight frontier models (`Qwen4`, `DeepSeek`, `GLM`, `Kimi`, `Inkling`) priced aggressively (`40%–75%` below equivalent list rates, with real TEE ZDR option), plus **(b)** authorized wholesale/passthrough frontier closed models (`Claude`, `GPT`, `Gemini`) with transparent pricing and sticky prompt-cache routing.
   - Return `billing.billed_cost_usd`, `saved_usd`, `plane`, `at_level`, and `x-oa-stream-receipt: 1`.
4. **Coding-Agent Acquisition Funnel:**
   - Ship `/llms.txt`, `/llms-full.txt`, OpenAPI 3.1 spec, and copyable setup guides for `Claude Code`, `Codex`, `Cursor`, `Cline`, `Roo Code`, `OpenCode` — plus one-click toggle inside OpenAgents Desktop / Web / CLI.

### Phase 2 — Legitimate Peer Supply ("Sell Real Compute, Not Stolen-ToS Keys")
1. **Pylon Seller Onboarding (`NIP-PYLON` + `NIP-ATT` + `NIP-MKT`):**
   - Build a clean `/sellers` (or `/pylon`) onboarding flow where Mac/GPU owners install OpenAgents Pylon, pass automated Merkle-root + `--qualify-json` + TTFT qualification, and earn per-settled-token USD payouts for overflow & open-weight traffic.
   - Zero API-key custody, zero AWS/Anthropic ToS violation risk, zero Content-Protection ban-tax.
2. **Declarative Routing Controls:**
   - Expose `min_discount_percent`, `ranking` (`balance` | `discount` | `speed` | `throughput` | `privacy`), `zdr: true` (Plane 0/1/`AtLevel 4` enforced), `region_routing` (key-level narrowing only), `provider.quantizations` (cryptographically verified via manifest, never unverified self-reports), and `white_label` keys.

### Phase 3 — Evidence-Gated Cost Optimization & Dedicated Upsell
1. **Verified Optimization (`NIP-OPT` + `NIP-EVAL`):**
   - Add per-task budgets (`/v1/keys/{id}/task-budgets`), prompt-cache `require` mode, A/B experiment headers (`X-OA-Experiment`), and deterministic quality-gated model/cartridge routing (e.g., routing verified easy turns to `Qwen4` + Psionic Behavioral Cartridges while keeping frontier fallback for hard turns — proven on the customer's own evals rather than silent degradation).
2. **Enterprise Spend Audit & Dedicated Fleet Upsell:**
   - Auto-generate **Team Savings** reports (API + weekly digest) and offer 1-click migration from pay-per-token wallet to dedicated Psionic GPU/TPU capacity behind the exact same logical model ID.

---

## 6. Bottom Line

Cheaper Inference proves strong developer demand for a **zero-subscription, prepaid-USD, drop-in OpenAI+Anthropic gateway with hard price ceilings, prompt-cache affinity, and inline savings receipts** — especially for token-hungry coding agents. Their execution is weak (Vercel serverless limits, `4.4 MB` HTML bloat, unreviewed legal drafts, `1.3%` discounted ZDR, and a legally perilous API-key resale pitch). OpenAgents can capture the exact same commercial wedge — and own the category cleanly — by pairing their best buyer-side API ergonomics with **zero-retention-by-default USD-credit billing, own-silicon Psionic TPU/TEE GPUs, and a legitimate Merkle-verified Pylon compute marketplace**.
