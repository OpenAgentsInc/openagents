# 01 · Comprehensive Audit of the Six GPUtopia Repositories

This document audits all six historical GPUtopia repositories cloned read-only under `~/work/projects/repos/`:
`gputopia`, `queenbee`, `workerbee`, `gputopia-laravel`, `databee`, and `meshcontroller`.

---

## 1. `gputopia` — Next.js 14 Web App & Marketplace UI

- **Baseline:** `OpenAgentsInc/gputopia` @ `22f8de4` (2023-11-15, 211 commits)
- **Stack:** Next.js 14 App Router, React 18, TypeScript 5.2, Tailwind CSS, shadcn-ui / Radix primitives, Zustand (`useStore`), NextAuth (custom Alby OAuth 2.0), Stripe (`@stripe/stripe-js`), MySQL (`mysql2`), Vercel KV, Pusher (`pusher-js`), Stream Chat (trollbox), `@mlc-ai/web-llm` (`0.2.8` patched).

### 1.1 Route & Feature Inventory

| Route | Side | Purpose & Implemented UX | Audit Verdict |
| :--- | :---: | :--- | :--- |
| `/` | Public | Hero ("Your GPU Marketplace"), blog pill, single primary CTA ("Join the Beta") over full-bleed background image. | **Retire visual noise; keep crisp positioning** |
| `/beta` | Onboarding | Seller onboarding explainer: 3 checkmarks (no special software, desktop/laptop, auto payouts), WebGPU compatibility check. | **Upgrade** → 1-click Desktop / CLI Pylon onboarding + live `earn doctor` posture probe |
| `/chat`, `/chat/[id]`, `/chat-share/[id]` | **Buy** | Streaming AI chat workspace backed by GPUtopia workers, sidebar thread list, shareable thread links, prompt composer. | **Already surpassed** by OpenAgents Chat; add `@private` / `@tier:<level>` mesh selector |
| `/finetune`, `/finetune/[id]` | **Buy** | Job list with status filters (`All`, `Queued`, `Running`, `Successful`, `Failed`), `CreateJob` modal (base model selector + training/validation JSONL file upload), detail pane showing job ID, base model, trained tokens, epochs, training/validation files, and live event stream. | **Keep UX structure & revive** → **Forge / Fine-Tune** view for Surgical LoRAs (`#14548`) & custom fine-tuning |
| `/playground` | **Buy** | OpenAI Playground-style workbench: Complete/Insert/Edit mode tabs, preset selector/save/share, **View Code** snippet modal, right rail sliders (Model, Temperature, Max Length, Top P). *(Was a non-functional demo in 2023.)* | **Keep & make real** → Darklit **Model Mesh Playground** hitting live Pylons + tier/latency/cost inspector + copyable `curl`/SDK code |
| `/api-key` | **Buy** | Secret API key reveal/hide, one-click copy, destructive **Generate New Token** rotation, OpenAI drop-in `baseURL` doc link (`https://queenbee.gputopia.ai/v1`). | **Keep verbatim UX** → OpenAgents API key & OpenAI-compatible mesh gateway endpoint |
| `/billing` & `/balance` | **Buy / Sell** | Stripe `Elements` payment methods + `AccountCredit` USD top-up (`balance_cents`) alongside legacy Alby Lightning `balance` / `total_sats_earned` & withdraw flow. | **Keep USD credits rail** (Convex `CreditLedgerService` + Stripe); keep Bitcoin/Spark strictly headless/protocol-layer per v1.0 UI rule |
| `/stats` | Global | Intended real-time Pusher network stats canvas (left mostly scaffolded in Next.js v4; real widgets lived in `src/components/widgets/stats.tsx`). | **Upgrade** → Darklit live **Mesh Graph & Network Telemetry** |
| `/docs/*` & `/blog/*` | Docs | MDX guides (`buying`, `selling`, `opensource`, `bounties`, `custom-deployments`, `faq`) + announcement posts. | **Reference** for clear buyer/seller copy and open-source ethos |

### 1.2 Signature Navigation & Component Patterns

- **Two-Sided Top Nav (`src/components/top-nav.tsx`, `main-nav.tsx`, `sell-menu.tsx`):**
  - Left: Brand + Docs + **`Buy` dropdown** (`AI Chat`, `Fine-tuning`, `Playground`, `API Key`) + **`Sell` dropdown** (`Load model`, `Set model`, `Unload model`, plus inline loading `%` progress indicator).
  - Right: `OnlineUsers` live counter + `SatsBalance` live counter + `UserNav` profile menu.
- **Dashboard Widgets (`src/components/widgets/`):**
  - `stats.tsx`: 4-card KPI strip (`Model` status, `Online` count, `Total Earned`, `Balance` + withdraw action).
  - `payment-history.tsx`: Scrollable chronological payout feed.
  - `trollbox.tsx`: Stream-Chat live community feed (social aliveness).
  - `webgpu-checker.tsx`: Immediate client hardware capability check.
- **Browser WebGPU Worker (`src/lib/AiWorker.ts`):**
  - Instantiated `@mlc-ai/web-llm` `ChatModule` in the browser tab, connected via WebSocket to `queenbee`, sent `{ busy: true/false }`, ran `chat.reload(model)` and streamed OpenAI-shaped chunks back over the socket.

### 1.3 Critical 2023 Engineering & Security Defects (Do NOT Repeat)

1. **Hardcoded / stubbed accounting (`src/app/api/worker/route.ts`):** Credited workers a flat `+6` sats and debited buyers a flat `-8` sats per job (`// todo: use the real billing numbers from the spider`), checking only `balance > 5`, with non-transactional raw MySQL queries.
2. **Hardcoded credentials in source (`src/app/api/finetuning-jobs/route.ts`):** Embedded a static Queenbee bearer token (`ac4a9ce1c028c7a1e652d11f4d7e009e`) directly in the API route.
3. **Zero prompt confidentiality:** Buyer prompts crossed Pusher channels (`private-v3jobs`) and centralized Queenbee servers in plaintext to arbitrary anonymous workers.
4. **Alby OAuth single-point coupling (`docs/auth-flow.md`):** Required every user to create an Alby wallet and grant OAuth scopes before logging in — high friction for mainstream developers/buyers.
5. **Visual clutter vs. Darklit:** Full-bleed background images, green glow buttons (`big-green-button`), cyan links, shadcn cards inside cards, emoji badges, and explanatory wall-of-text banners at rest.

---

## 2. `queenbee` — Python FastAPI Fan-Out Hub

- **Baseline:** `OpenAgentsInc/queenbee` @ `f344108` (2023-11-20, 177 commits)
- **Stack:** Python 3.11, FastAPI, Uvicorn, WebSockets, SSE (`sse-starlette`), AWS S3, httpx.

### 2.1 Core Architecture
- **OpenAI-Compatible Surface (`ai_spider/app.py`, `files.py`, `fine_tune.py`):** Exposed `/v1/chat/completions` (streaming SSE + non-streaming), `/v1/embeddings`, `/v1/images/generations`, `/v1/files`, and `/v1/fine_tuning/jobs` (with event streaming).
- **Open Worker Registration (`/worker` WebSocket):** Any worker connected with capabilities, GPU inventory, disk/VRAM, pubkey/sig, and Lightning address. First job was unpaid proof-of-work to deter fake registrations.
- **Model Aliasing (`MODEL_MAP`):** Normalized user model strings to either Hugging Face GGUF (`TheBloke/vicuna-7B-v1.5-GGUF:Q4_K_M`) for native workers or `webgpu/...` for browser workers.
- **EMA Performance Scheduler (`ai_spider/stats.py`):**
  - Tracked seconds-per-token via exponential moving average (`STATS_EMA_ALPHA = 0.8`) bucketed by `int(round(math.sqrt(msize)))`.
  - Extrapolated unseen model sizes conservatively (`(msize / close_size) ** 1.5` downsize, `** 1.8` upsize).
  - Applied a 15-minute penalty (`PUNISH_SECS = 900`, `PUNISH_BAD_PERF = 9999`) on failed jobs and 30s cooldown (`PUNISH_BUSY_SECS = 30`) on busy workers.
  - Serialized anonymized worker telemetry (`anon_info`: `worker_version`, `capabilities`, `gpu_cnt`, `perf`, `cnt`) without exposing private identifiers.

### 2.2 What to Keep vs. What Replaced It
- **Keep:** Clean OpenAI-compatible API surface covering **chat, embeddings, image gen, files, and fine-tuning**; anonymized public fleet telemetry; fast local failure-penalty circuit breaker (already echoed in `NODE_REP.md` + `psionic/lib/fleet/dlb-route.coax`).
- **Replaced by:** Decentralized `@coax/p2p` + origin-signed `NIP-PYLON` gossip + passive `/openagents/pylon-route/1` route pull + `#authority` Google DLB P2C routing (`#1197`) — eliminating the single centralized FastAPI SPOF.

---

## 3. `workerbee` — Cross-Platform Python Worker CLI

- **Baseline:** `OpenAgentsInc/workerbee` @ `dfdd4f7` (2023-11-12, 179 commits)
- **Stack:** Python, `llama-cpp-python`, PyTorch + `bitsandbytes` + LoRA (`fine_tune.py`), SDXL (`sdxl.py`), `FastEmbed` (`fast_embed.py`), `pynvml` / `pyopencl` / `psutil`, `coincurve` (`key.py`), PyInstaller (`build-{mac,linux,windows}.sh`).

### 3.1 Core Capabilities
- **Single Worker, Multi-Workload (`ai_worker/main.py`):** Advertised capabilities dynamically based on hardware and `--enable` flags: LLM inference (GGUF via `llama.cpp`), fast embeddings, SDXL image generation, and 4/8/16-bit LoRA fine-tuning (producing `q6_k` or `f16` checkpoints uploaded to S3).
- **Hardware Introspection & Layer Estimation (`ConnectMessage`, `test_layer_est.py`):** Auto-detected NVIDIA (`pynvml`), OpenCL (`pyopencl`), VRAM, RAM, CPU count, disk space, and auto-estimated GPU offload layers (`--low_vram`, `--tensor_split`, `--layer_offset`).
- **Cryptographic Identity (`key.py`):** Generated a local secp256k1 keypair to sign worker registration messages.

### 3.2 Why Retired & What Replaced It
- **2023 Pain Points:** Multi-GB PyInstaller bundles, fragile CUDA/PyTorch/bitsandbytes dependency breaks across Linux/Windows/macOS, single-origin Hugging Face downloads, no owner-first scheduling (a remote job could freeze the user's machine), and plaintext prompt exposure.
- **2026 Replacement:** Native, single-binary `#authority` Coax **Psionic** + **`openagents earn` / `openagents pylon`** (`apps/cli/{earn,pylon,pylon-settle}.coax`) — zero Python/C++ packaging nightmares, PirateFace BEP-52 P2P weights, `LOCAL > TRUSTED > MESH` owner-first scheduling, `OACI v1` blind inference + GPU slot zeroing, and Behavioral Surgery Surgical LoRAs (`#14548`).

---

## 4. `gputopia-laravel` — Original v1–v3 Beta App (643 Commits)

- **Baseline:** `OpenAgentsInc/gputopia-laravel` @ `21d32a0` (2023-09-18, 643 commits)
- **Stack:** PHP, Laravel, Livewire, Blade, Pusher, MySQL.

### 4.1 Why This Repo Still Matters for UX
Even though the stack is retired, `gputopia-laravel` had the **cleanest emotional seller loop** of any GPUtopia iteration (`resources/views/livewire/`):
- **`model-status.blade.php`:** One unmistakable state machine — **`Load Model`** button → live monospace `%` progress → **`Listening for jobs`** pulsing indicator.
- **`stats.blade.php`:** Just two bold hero numbers: **Total earned** and **Connected users**.
- **`activity-feed.blade.php`:** A clean vertical timeline rail showing real jobs processed and verified payout ticks (`"You were paid X ... · 2m ago"`).
- **`docs/availability-rewards.md` & `Beta2Cron.php`:** Solved the cold-start supply problem by sending periodic heartbeat/canary jobs and rewarding idle availability (1 sat/job up to 25 sats/min) so new sellers immediately saw proof that their machine worked.
  - **2026 Upgrade:** Instead of synthetic cron jobs that invite Sybil farming, OpenAgents uses **verifiable third-party challenges**: active BEP-52 seeding challenges (**Pirate XP**, live today) and blind-canary / IR7 top-128 checks (**Pylon XP**, `RFC-002` §9), rewarding capped USD promo quests + real metered buyer revenue.

---

## 5. `databee` & `meshcontroller` — Early Companion Prototypes

- **`databee` (`dc79356`, 24 commits, Python/FastAPI):** Early prototype for PDF ingestion (`ingest.py`) and topic modeling (`topics.py`) aimed at auto-building JSONL fine-tuning datasets from user documents.
  - **2026 Replacement:** OpenAgents workspace ingestion, Memory/KB extraction, and **Wizard / Behavioral Surgery** dataset curation & LoRA forging (`#14548`).
- **`meshcontroller` (`e5e1460`, 4 commits, Rust):** A 4-commit Rust scaffold (`Task`, `TaskQueue`, `Status`) whose README envisioned a fast, memory-safe mesh orchestrator for task queues, scheduling, status tracking, and telemetry.
  - **2026 Fulfillment:** `#authority` Coax **`@coax/p2p` + `NIP-PYLON` + `psionic/lib/fleet/dlb-route.coax`** + `runtime/local/pylon-route-policy.coax` (4 pooled product IDs, origin-signed gossip, passive route pull, and `--airgapped` LAN tensor-delta fanout in `openagents#14624`).

---

## 6. Master Disposition Matrix (Keep / Upgrade / Retire)

| 2023 GPUtopia Concept | Disposition | 2026 OpenAgents Model Mesh Mapping |
| :--- | :---: | :--- |
| Two-sided **`Buy` / `Sell`** mental model | **KEEP** | Top-level Darklit destinations: **Buy** (`Chat`, `Playground`, `Fine-Tune`, `API Key`, `Credits`) & **Sell / Earn** (`Earn Mode`, `Swarm`, `Mesh Graph`) |
| 1-click **Load → Listening → Live Activity Rail** loop | **KEEP** | Darklit Ring state machine (`○` Idle → `◠` Syncing/Working → `●` Live) + verified `NIP-XP` / USD payout rail |
| Drop-in **OpenAI-compatible API key & Playground** | **KEEP & COMPLETE** | Live OpenAI-compatible Model Mesh endpoint + real Darklit Playground with `@tier` selector & code export |
| **Fine-Tuning** job list, JSONL upload & event stream | **UPGRADE** | **Forge / Fine-Tune** supporting both classic JSONL LoRA jobs and **Wizard Behavioral Surgery LoRAs** (`#14548`) pinned to BEP-52 swarms |
| **Availability rewards** (cold-start seller retention) | **UPGRADE** | Verifiable **Pirate XP** seeding quests + **Pylon XP** blind-canary checks + budget-capped USD promo stipends (`docs/xp/02`) |
| **EMA worker perf & failure penalty** (`queenbee/stats.py`) | **UPGRADE** | `#authority` Google DLB P2C routing (`psionic/lib/fleet/dlb-route.coax`) + local circuit breaker + `NIP-XP` Sybil-resistant cold priors |
| **Live connected count & community pulse** | **UPGRADE** | Darklit **Mesh Topology Graph** (nodes, Pylons, seeders, pooled stages — Principle 7: *Draw relationships*) |
| **Alby-only auth & sats/Bitcoin in web UI** | **RETIRE IN v1 UI** | Standard OpenAgents auth + **USD credits only in v1.0 UI** (`CreditLedgerService` + Stripe); Bitcoin/Spark lives strictly on headless CLI/protocol rails |
| **Browser WebGPU 7B seller (`AiWorker.ts`)** | **RETIRE AS PRIMARY** | Native **Psionic** Desktop (`apps/desktop/`) & standalone **`openagents pylon`** CLI (Metal 4 / CUDA / TPU); optional lightweight browser mode only for demos |
| **Centralized `queenbee` + Pusher + flat MySQL billing** | **RETIRE** | Decentralized `@coax/p2p` + `NIP-PYLON` + `OACI v1` blind inference + IR7 audits + Convex ACID USD ledger & `#authority` N-leg Spark settlement |
