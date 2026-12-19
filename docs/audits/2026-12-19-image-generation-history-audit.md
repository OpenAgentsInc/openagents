# Image Generation History & Infrastructure Audit

- **Date:** 2026-12-19
- **Baseline:** `origin/main` at `9e1bcb28c1`
- **Scope:** Full git-history excavation across pre-nuke (`0b401561a0^`), post-nuke, and current `origin/main` trees covering Google Generative Imaging (Gemini Native Image + Imagen 4 + Vertex AI), object storage, web UI, Coax/Sarah media tooling, agent tool/job hooks, and live `/api/v1` gateway posture.

---

## Executive Summary

**Yes — OpenAgents previously built and shipped two separate Google generative imaging stacks, both of which were later removed during architectural consolidations, leaving zero active image-generation endpoints or models on `origin/main` today:**

1. **June–August 2026 — Full-Stack Google Generative Imaging Platform (`apps/openagents.com/`):**
   An Effect v4 TypeScript service (`image-generation.ts`, `image-generation-routes.ts`, `artifacts-binding.ts`), operator-gated HTTP API (`POST /api/images/generate`, `GET /api/images/:encodedKey`), Foldkit/Effect `/images` web studio UI, and Cloudflare R2 → Google Cloud Storage (GCS) HMAC artifact storage. It supported both **Google Gemini native image generation** (`:generateContent`, initially `gemini-2.5-flash-image` and later `gemini-3.5-flash-image`, with reference-image editing) and **Google Imagen 4** (`:predict`, `imagen-4.0-generate-001`, `imagen-4.0-fast-generate-001`, `imagen-4.0-ultra-generate-001`). The `/images` UI was dropped during the July 14, 2026 Start cutover (`67adbe523c`), and the backend API + docs were deleted on August 28, 2026 in Wave 1 TypeScript removal (`d613b8ea22`).
2. **November 2026 — Pure-Coax Vertex AI Portrait Synthesis (`coax/web/sarah.coax` → `metaverse/tools/sarah.coax`):**
   A Coax CLI subcommand (`sarah portrait`) calling **Vertex AI `gemini-2.5-flash-image:generateContent`** on GCP project `openagentsgemini` (`us-central1`) with GCP OAuth tokens and `responseModalities: ["IMAGE"]`, feeding GCS V4 signed URLs into Segmind Async V2 (`p-video-avatar` / Pruna) for talking-avatar videos. Extracted out of this repository with `metaverse/` on December 3, 2026 (`9c1455fc90`) and purged from `docs/sarah/` on December 17, 2026 (`4e8ff27cb4`).
3. **Current State on `origin/main` (`9e1bcb28c1`):**
   There are **0 active image-generation routes, tools, or catalog models** (`packages/shared/src/gateway.ts` `modelType` is limited to `"text" | "embedding" | "transcription" | "speech"`). Only dormant plumbing remains: `"image"` as a typed background job kind (`packages/shared/src/wire.ts`, `packages/agent/src/engine/backgroundJobTracker.ts`, `apps/web/src/client/app/schemas.ts`), a unit-test job stub referencing `model: "imagen-4"` (`apps/web/src/tests/OpenAgentsApp.test.ts`), and a local-Qwen tool filter that excludes `"generate_image"` (`packages/agent/src/plugin/promptAndContextHooks.ts`).

---

## Chronological Timeline

| Date | Commit | Subsystem / Area | What Happened | Fate |
|---|---|---|---|---|
| 2023-10 *(recorded in pre-nuke docs)* | `0b401561a0^` (`docs/compute/compute-for-bitcoin.md`) | Historical origin | First recorded OpenAgents paid agent job: a Bitcoin/Lightning bounty to generate an image with DALL-E. | Historical lore only (pre-monorepo). |
| 2026-02-25 | `243187bdc8`, `2c1a4ba625` | `apps/openagents.com` (Laravel + Prism PHP) | Vendored `prism-php/prism` included `docs/core-concepts/image-generation.md` and `docs/providers/gemini.md`; `config/prism.php` configured a `gemini` provider. No OpenAgents image-generation routes or controllers were written in Laravel. | `vendor/` deleted same day (`2c1a4ba625`); Laravel app replaced in June 2026 (`f5919c7669`). |
| 2026-06-04 – 2026-06-09 | `f5919c7669`, `df60c772b4` | `apps/openagents.com/` (Bun + Effect v4 + Cloudflare Worker + Foldkit Web) | Built full Google Generative Imaging stack: `image-generation.ts`, `image-generation-routes.ts`, R2 `ARTIFACTS` storage, `/images` logged-in studio UI, spec (`docs/gemini.md`), and task ledger (`2026-06-04-gemini-image-generation-implementation.md`). Supported `gemini-2.5-flash-image` + 3 Imagen 4 models. | UI retired 2026-07-14 (`67adbe523c`); API retired 2026-08-28 (`d613b8ea22`). |
| 2026-07-06 | `2a5bbdc0b7`, `906c329b65`, `f43be792fb` | `apps/openagents.com/workers/api` | Removed Cloudflare R2 `ARTIFACTS` binding after a second account-level Cloudflare deploy freeze (`2a5bbdc0b7`), restored `ARTIFACTS` persistence on **Google Cloud Storage via HMAC S3-compatible client** (`artifacts-binding.ts`, `906c329b65`), and added Cloud Run Bun monolith entry (`f43be792fb`). | Deleted 2026-08-28 (`d613b8ea22`). |
| 2026-07-07 | `eb6082258c` | `apps/openagents.com/workers/api` + web | Swapped `gemini-2.5-flash-image` → `gemini-3.5-flash-image` across the repo as part of the repo-wide Gemini 3.5 Flash rollout. | Deleted 2026-08-28 (`d613b8ea22`). |
| 2026-07-14 | `67adbe523c` | `apps/openagents.com/apps/web` | Cut over retained web UI to Start; deleted `page/loggedIn/page/images.ts`, `images/transitions.ts`, and `images/transitions.test.ts` (662 LOC). Backend `/api/images/*` remained wired but had no web caller. | UI gone; backend orphaned until `d613b8ea22`. |
| 2026-08-28 | `d613b8ea22` | `apps/openagents.com/` | Wave 1 deletion of TypeScript product roots (`#266`). Deleted the entire `image-generation*` API, `artifacts-binding.ts`, tests, `docs/gemini.md`, and `2026-06-04-gemini-image-generation-implementation.md`. | Preserved in git at `d613b8ea22^`. |
| 2026-10 *(pre-nuke)* | `0b401561a0^` | `docs/research/ppq.md`, `crates/psionic/` | Competitive research cataloged PayPerQ's OpenAI-compatible `POST /v1/images/generations` (71 image models, e.g., `gpt-image-1`, `nano-banana-2`). Meanwhile, Rust `psionic` only implemented multimodal **vision input** (`qwen38_multimodal_server`), never image generation. | Reset in Nuke `0b401561a0` (2026-10-27). |
| 2026-11-11 – 2026-11-20 | `11ad506200`, `28b5c98338` | `apps/everglade-desktop/`, `coax/lib/agent/cursor/` | External agent harness sandboxing explicitly barred `generate_image` in Antigravity Golemancy (`NP_AGY_BARRED`) and ignored `cursor/generate_image` in Cursor parity. | `everglade-desktop` retired 2026-11-20 (`28b5c98338`). |
| 2026-11-23 – 2026-11-24 | `bf3353ef82`, `d107a9435c`, `ccd4a3c873`, `ae4db7ece9` | `coax/web/sarah.coax`, `docs/sarah/` | Built pure-Coax `sarah portrait` calling **Vertex AI `gemini-2.5-flash-image:generateContent`** (`openagentsgemini` / `us-central1`) with `responseModalities: ["IMAGE"]`, integrated with GCS V4 signed URLs and Segmind Pruna talking-avatar video synthesis. | Moved to `metaverse/tools/sarah.coax` (`1cbc5cbb9f`, 2026-12-02), extracted to `OpenAgentsInc/worlds` (`9c1455fc90`, 2026-12-03), `docs/sarah/` purged (`4e8ff27cb4`, 2026-12-17). |
| 2026-12-01 | `94025d1df9` | `packages/agent`, `packages/shared`, `apps/desktop`, `apps/web` | Added Desktop Background Jobs UI with `"image"` (and `"video"`) job kinds (`"Image generation"` label) and unit-test fixtures referencing `model: "imagen-4"`. No producer tool was wired to emit `"image"` jobs. | Dormant schema + UI plumbing still present on `origin/main`. |
| 2026-12-07 | `9456e569ad`, `7ddb960c9a` | Team Docs (`apps/web`, `packages/shared`) | Added `teamDocs.generateImageUploadUrl` — **image upload** into Convex storage (not image generation; noted to avoid false positives in searches). | Active for image uploads only. |
| 2026-12-19 | `9e1bcb28c1` | `origin/main` | Current repository state: zero active image-generation endpoints, tools, or models. Server-side Vertex AI auth (`inferenceUpstreamVertexAndUsage.ts`) and `/api/v1` gateway billing (`GatewayV1Service.ts`) exist for text/embedding/speech/transcription. | Active baseline. |

---

## Deep Dive 1: June–August 2026 Google Generative Imaging Infrastructure (`apps/openagents.com`)

This is the main Google generative imaging infrastructure built roughly six months ago. Every file is recoverable verbatim from git history (`d613b8ea22^` for backend/docs; `f5919c7669` for the `/images` web UI).

### File Inventory (3,197 Total LOC Across Backend, UI, Tests & Docs)

| Layer | Historical Path | Snapshot | Lines | Role |
|---|---|---|---:|---|
| Core service | `apps/openagents.com/workers/api/src/image-generation.ts` | `d613b8ea22^` | 563 | Effect v4 `ImageGenerationService`, schemas, normalization, Google REST clients (`generateContent` & `predict`), base64 decode, bucket persistence |
| Core tests | `apps/openagents.com/workers/api/src/image-generation.test.ts` | `d613b8ea22^` | 236 | Request validation, Gemini/Imagen payload builders, error mapping, storage persistence |
| HTTP routes | `apps/openagents.com/workers/api/src/image-generation-routes.ts` | `d613b8ea22^` | 384 | `POST /api/images/generate` and `GET /api/images/:encodedKey` with session + operator access gating |
| Route tests | `apps/openagents.com/workers/api/src/image-generation-routes.test.ts` | `d613b8ea22^` | 112 | Auth/operator rejection, generation roundtrip, key decode & retrieval |
| Storage adapter | `apps/openagents.com/workers/api/src/artifacts-binding.ts` | `d613b8ea22^` | 104 | `ARTIFACTS` bucket resolver migrating R2 → GCS HMAC (`makeGcsArtifactsBucket`) |
| Storage tests | `apps/openagents.com/workers/api/src/artifacts-binding.test.ts` | `d613b8ea22^` | 81 | GCS HMAC cache/fallback behavior |
| Web UI page | `apps/openagents.com/apps/web/src/page/loggedIn/page/images.ts` | `f5919c7669` | 366 | Foldkit/Effect `/images` logged-in image generation view |
| Web UI state | `apps/openagents.com/apps/web/src/page/loggedIn/images/transitions.ts` | `f5919c7669` | 184 | Model/provider transitions and `POST /api/images/generate` command |
| Web UI tests | `apps/openagents.com/apps/web/src/page/loggedIn/images/transitions.test.ts` | `f5919c7669` | 112 | State-machine tests for prompt/provider/submission/success/failure |
| Architecture spec | `apps/openagents.com/docs/gemini.md` | `d613b8ea22^` | 636 | Design spec contrasting Gemini native image generation ("Nano Banana") vs Imagen 4 |
| Implementation ledger | `apps/openagents.com/docs/autopilot-tasks/done/2026-06-04-gemini-image-generation-implementation.md` | `d613b8ea22^` | 419 | Completed task spec, acceptance criteria, and verification notes |

### Supported Google Providers, Models & Wire Contracts

1. **Google Gemini Native Image Generation (`provider: 'google-gemini'`):**
   - **Models:** `gemini-2.5-flash-image` at launch (`f5919c7669`, 2026-06-09), updated to `gemini-3.5-flash-image` on 2026-07-07 (`eb6082258c`). (The design spec in `docs/gemini.md` also listed `gemini-3.1-flash-image` and `gemini-3-pro-image`.)
   - **Upstream Endpoint:** `POST https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`
   - **Request Shape (`buildGeminiGenerateContentBody`):** Text prompt + optional up to `4` reference images (`image/png`, `image/jpeg`, `image/webp`; max `8 MiB` base64 chars each; max `4,000` prompt chars), with `generationConfig.responseModalities: ['Image']` and `aspectRatio` / `imageSize` options.
   - **Response Parsing (`extractGeminiImages`):** Walks `candidates[].content.parts[]` for `inlineData` (`data` + `mimeType`, defaulting to `image/png`).

2. **Google Imagen 4 (`provider: 'google-imagen'`):**
   - **Models:**
     - `imagen-4.0-generate-001` (default for Imagen)
     - `imagen-4.0-fast-generate-001`
     - `imagen-4.0-ultra-generate-001`
   - **Upstream Endpoint:** `POST https://generativelanguage.googleapis.com/v1beta/models/${model}:predict`
   - **Request Shape (`buildImagenPredictBody`):** `{ instances: [{ prompt }], parameters: { sampleCount, aspectRatio, imageSize } }` with `ImageAspectRatio` in `['1:1', '3:4', '4:3', '9:16', '16:9']` and `ImageSize` in `['512', '1K', '2K', '4K']` (default `'1K'`).
   - **Response Parsing (`extractImagenImages`):** Decodes `predictions[].bytesBase64Encoded` + `mimeType`.

3. **Effect Error Taxonomy (9 `Schema.TaggedErrorClass` types):**
   `ImageGenerationInvalidRequest`, `ProviderRejectedPrompt`, `ProviderRateLimited`, `ProviderAuthFailed`, `ProviderUnavailable`, `ProviderInvalidRequest`, `StorageFailed`, `UnknownImageGenerationError`, and `ProviderNoImageReturned`.

4. **HTTP API, Auth & Object Storage:**
   - **Routes (mounted in `workers/api/src/worker-routes.ts`):**
     - `POST /api/images/generate` — validated via `decodeGenerateImageRequest`, gated behind authenticated session **and** `requireOperatorAccess` (never opened to general public metered usage).
     - `GET /api/images/:encodedKey` — URL-decodes object key, validates `generated-images/...` prefix & ownership/operator access, streams binary bytes from the `ARTIFACTS` bucket with `no-store` error responses.
   - **Storage Key Layout:** `generated-images/<scope>/<yyyy-mm-dd>/<id>.<png|jpg|webp>`.
   - **Storage Migration (2026-07-06):** Originally backed by Cloudflare R2 (`ARTIFACTS` binding). After a second Cloudflare account-level deploy freeze forced removal of the R2 binding (`2a5bbdc0b7`), commit `906c329b65` introduced `artifacts-binding.ts`, backing `ARTIFACTS` with **Google Cloud Storage** via an S3-compatible HMAC client (`ARTIFACTS_GCS_BUCKET`, `ARTIFACTS_GCS_HMAC_ACCESS_KEY_ID`, `ARTIFACTS_GCS_HMAC_SECRET`, optional `ARTIFACTS_GCS_ENDPOINT`). The same day, `f43be792fb` added the Cloud Run Bun monolith entry.

5. **Web Studio UI (`/images`, removed 2026-07-14):**
   - Foldkit/Effect view in `apps/openagents.com/apps/web/src/page/loggedIn/page/images.ts` with provider selector (`Gemini` / `Imagen`), model selector, aspect ratio (`1:1`, `3:4`, `4:3`, `9:16`, `16:9`), image size (`512`, `1K`, `2K`, `4K`), sample count, prompt input, submission state machine (`ImageGenerationSubmitting` / `ImageGenerationSucceeded` / `ImageGenerationFailed`), and rendered `/api/images/<encodedKey>` gallery.
   - Dropped during the Start web cutover (`67adbe523c`, 2026-07-14) without a replacement route in the Start app.

---

## Deep Dive 2: November 2026 Pure-Coax Vertex AI Portrait Generation (`sarah.coax`)

After the October 27, 2026 repository reset (`0b401561a0`), a second Google generative imaging implementation was built in pure Coax for the Sarah avatar media pipeline:

- **Commits:**
  - `bf3353ef82` (2026-11-23): `docs/sarah/2026-11-23-sarah-media-google-lipsync-audit.md` — audited Sarah's earlier mid-2026 Midjourney master still + 10 clips and mapped the full Google Cloud media stack.
  - `d107a9435c` (2026-11-23): `coax/web/sarah.coax` (`cmd_portrait`) and `coax/web/sarah-lib.coax` — implemented end-to-end portrait synthesis, TTS, audio QA, GCS V4 signing, and Segmind Async V2 lip-sync.
  - `ccd4a3c873` & `ae4db7ece9` (2026-11-24): upgraded TTS to `gemini-2.5-pro-tts`, locked `p-video-avatar` (Pruna) over Kling, added 400 ms lead-in and Ep298 vertical portrait slice.
- **Technical Details (`coax/web/sarah.coax` lines 41–45, 351–430 at `ccd4a3c873`):**
  - **Vertex AI Endpoint:** `https://us-central1-aiplatform.googleapis.com/v1/projects/openagentsgemini/locations/us-central1/publishers/google/models/${model}:generateContent`
  - **Default Model:** `SR_DEFAULT_IMAGEN :: "gemini-2.5-flash-image"`
  - **Auth:** Minted Google Cloud OAuth access tokens via `sr_gcp_token` (no consumer `GEMINI_API_KEY`).
  - **Payload:** `generationConfig.responseModalities: ["IMAGE"]` with configurable `--aspect` (default `16:9`) and `--prompt`, writing the decoded PNG directly to `--out`.
  - **Downstream Pipeline:** Uploaded the generated portrait and mastered WAV to GCS bucket `openagentsgemini-oa-artifacts` using pure-Coax GCS V4 request signing (`sarah-lib.coax`), then dispatched to Segmind Async V2 (`p-video-avatar` / Pruna).
- **Disposition:** Relocated to `metaverse/tools/sarah.coax` (`1cbc5cbb9f`, 2026-12-02), extracted out of `openagents` with `metaverse/` into `OpenAgentsInc/worlds` (`9c1455fc90`, 2026-12-03), and remaining `docs/sarah/` files were removed during the Wave 1 monorepo refocus (`4e8ff27cb4`, 2026-12-17).

---

## Adjacent Findings & Non-Generation Lookalikes

To prevent confusion during future searches, several nearby references in git history and on `origin/main` are **not** active image-generation stacks:

1. **Psionic (`crates/psionic/` pre-nuke & `vendor/psionic/` today):**
   - Pre-nuke `crates/psionic/crates/psionic-serve/examples/qwen38_multimodal_server.rs` and current `apps/web/src/server/lib/vlmImageDecoder.ts` handle **vision input** (decoding user-attached images for VLM inference), not image generation.
   - `psionic/lib/pixels.coax` (`px_imagenet()`) is ImageNet input preprocessing; `DFlash2` in `docs/desktop/2026-12-06-qwen4-rtx-pro-6000-audit-and-optimization-plan.md` is **block-diffusion text token speculation**, not image diffusion.
   - Psionic has never shipped local text-to-image diffusion weights (SDXL, Flux, etc.) or an OpenAI `/v1/images/generations` server.
2. **Team Docs `generateImageUploadUrl` (`9456e569ad`, `7ddb960c9a`, 2026-12-07):**
   - Generates a Convex signed **upload URL** for user-uploaded images embedded in collaborative ProseMirror documents.
3. **External Harness Tool Blocks (Nov 2026):**
   - `apps/everglade-desktop/next.coax` (`NP_AGY_BARRED` in `11ad506200` / `28b5c98338^`) explicitly barred Antigravity's `generate_image` tool during coding-agent Golemancy runs.
   - `coax/lib/agent/cursor/PARITY.md` noted that `cursor/generate_image` was intentionally ignored.

---

## Current State on `origin/main` (`9e1bcb28c1`)

### What Does NOT Exist Today
- **Gateway Catalog (`packages/shared/src/gateway.ts:74`):** `GatewayCatalogModel.modelType` is strictly `"text" | "embedding" | "transcription" | "speech"` — no `"image"` modality.
- **Gateway Routes (`apps/web/src/server/routes/routeAuth.ts`):** `GATEWAY_V1_ROUTE_AUTH_SPECS` exposes models, pricing, supply, OpenAPI, balance, auto-recharge, usage, and task-budget endpoints — no `/api/v1/images/generations` or `/api/images/generate`.
- **Public Model Catalog (`apps/web/src/generated/docs/models.json`):** 15 models, 0 image-generation models.
- **Agent Tools (`apps/psionic-code/`, `packages/agent/`):** No `generate_image` built-in tool or MCP server registered.

### Dormant Hooks & Reusable Infrastructure Already on `origin/main`

| Path | Current Role | Relevance to Future Image Gen |
|---|---|---|
| `packages/shared/src/wire.ts:86,740` | `jobKind: Schema.Literals(["shell", "image", "video", "codemode"])` | Wire protocol already supports tracking async `"image"` background jobs. |
| `packages/agent/src/psionic-engine/layers/desktopPluginTypes.ts:104` | `kind: "subagent" \| "shell" \| "image" \| "video" \| "codemode"` | Engine snapshot type already models image jobs. |
| `packages/agent/src/engine/backgroundJobTracker.ts:207` | Default title `"Image generation"` for `kind === "image"` | Tracker already groups/updates image jobs. |
| `apps/web/src/client/app/schemas.ts:325` | Client fallback label `"Image generation"` | Web/Desktop Background Jobs UI already renders `"image"` job entries. |
| `apps/web/src/tests/OpenAgentsApp.test.ts:4265,4276,4369,4380` | Mock completed background job `{ kind: "image", path: "assets/arch.png", model: "imagen-4" }` | Existing UI regression coverage for completed image jobs. |
| `packages/agent/src/plugin/promptAndContextHooks.ts:135` | Filters out `"generate_image"` and `"generate_video"` from constrained local-Qwen tool lists | Shows expected canonical tool name (`generate_image`) for desktop/cloud agents. |
| `apps/web/src/server/lib/inferenceUpstreamVertexAndUsage.ts` | Server-side Google Vertex AI service-account loader & auth | Directly reusable for server-side Vertex Imagen / Gemini Image calls behind `/api/v1`. |
| `apps/web/src/server/GatewayV1Service.ts` | Prepaid USD-micros holds, settlement receipts, and `/api/v1` gateway plumbing | Directly reusable for metered `POST /api/v1/images/generations`. |

---

## Recovery Commands (Read-Only Git Inspection)

All historical implementations remain intact in git object history and can be inspected without altering branches:

```sh
# 1. June–August 2026 Effect v4 Google Gemini Image + Imagen 4 backend & design spec
git show d613b8ea22^:apps/openagents.com/workers/api/src/image-generation.ts
git show d613b8ea22^:apps/openagents.com/workers/api/src/image-generation-routes.ts
git show d613b8ea22^:apps/openagents.com/workers/api/src/artifacts-binding.ts
git show d613b8ea22^:apps/openagents.com/docs/gemini.md
git show d613b8ea22^:apps/openagents.com/docs/autopilot-tasks/done/2026-06-04-gemini-image-generation-implementation.md

# 2. June 2026 Foldkit/Effect /images web studio UI (deleted 2026-07-14 in 67adbe523c)
git show f5919c7669:apps/openagents.com/apps/web/src/page/loggedIn/page/images.ts
git show f5919c7669:apps/openagents.com/apps/web/src/page/loggedIn/images/transitions.ts

# 3. November 2026 pure-Coax Vertex AI gemini-2.5-flash-image portrait generator (Sarah)
git show ccd4a3c873:coax/web/sarah.coax
git show bf3353ef82:docs/sarah/2026-11-23-sarah-media-google-lipsync-audit.md
```

---

## Re-Enablement Notes (If Image Generation Is Restored)

If OpenAgents brings image generation back into Psionic Code, Desktop, and Web, the June 2026 code should be treated as a **reference design rather than pasted verbatim**, because four repository contracts have changed since August 2026:

1. **Mandatory OpenAgents API Gateway Routing (2026-12-18 policy):** The June 2026 Worker called `generativelanguage.googleapis.com` with `GEMINI_API_KEY`. Under the current contract (`AGENTS.md`), **100% of Google/Gemini/Imagen calls across apps, agents, scripts, and evals must route through `https://openagents.com/api/v1`** (e.g., an OpenAI-compatible `POST /api/v1/images/generations` endpoint). Only the server-side gateway in `apps/web/src/server/` may talk upstream to Google Vertex AI (reusing `inferenceUpstreamVertexAndUsage.ts`).
2. **USD-Micros Gateway Metering & Catalog:** Extend `GatewayCatalogModel.modelType` in `packages/shared/src/gateway.ts` with `"image"`, add per-image USD-micros pricing rules to `runtime/pay/usd-credit-policy.coax` (`#authority`), declare the route in `GATEWAY_V1_ROUTE_AUTH_SPECS`, and follow Convex-before-Vercel lockstep for any new Convex tables/functions.
3. **Storage & Delivery:** Follow the July 2026 GCS HMAC pattern (`906c329b65`) or Convex file storage rather than Cloudflare R2, and retain strict MIME allowlists (`image/png`, `image/jpeg`, `image/webp`), key-prefix guards, and per-user authorization checks from `image-generation-routes.ts`.
4. **First-Class Agent & Desktop Integration:** Expose a deferred `generate_image` tool in Psionic Code / `@openagentsinc/agent` that calls `https://openagents.com/api/v1/images/generations`, emits updates into the already-implemented `jobKind: "image"` background-job tracker (`packages/agent/src/engine/backgroundJobTracker.ts`), and saves outputs directly into the active workspace or session attachments.
