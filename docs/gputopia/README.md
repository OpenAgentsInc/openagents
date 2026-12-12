# GPUtopia Historical Audit & Darklit Model Mesh Reboot

- **Date:** 2026-12-09
- **Status:** Full Repository Audit & Darklit UX Reboot Specification
- **Cloned Read-Only Baselines (`~/work/projects/repos/`):** All six historical `OpenAgentsInc` (formerly `ArcadeLabsInc`) GPUtopia repositories inspected read-only (zero upstream scripts executed):

| Repository | Visibility / Status | Primary Stack | Commits | Final Commit | Role in 2023 GPUtopia |
| :--- | :--- | :--- | :---: | :--- | :--- |
| **`gputopia`** | Public | Next.js 14, React 18, TypeScript, Tailwind, shadcn-ui, WebLLM (`@mlc-ai/web-llm`), NextAuth/Alby, Stripe, MySQL, Pusher | 211 | `22f8de4` (2023-11-15) | v4 Web App & Marketplace UI (Buy / Sell menus, Chat, Fine-Tune, Playground, API Key, Billing, WebGPU seller) |
| **`queenbee`** | Public | Python, FastAPI, WebSockets, S3, SSE | 177 | `f344108` (2023-11-20) | OpenAI-compatible AI fan-out hub (`/v1/chat/completions`, `/v1/embeddings`, `/v1/images/generations`, `/v1/fine_tuning/jobs`, `/worker`) |
| **`workerbee`** | Public | Python, `llama-cpp-python`, PyTorch/bitsandbytes, SDXL, FastEmbed, `pynvml`/`pyopencl`, coincurve, PyInstaller | 179 | `dfdd4f7` (2023-11-12) | Cross-platform desktop/GPU worker CLI executing chat, embeddings, SDXL image gen, LoRA fine-tuning, and quantization |
| **`gputopia-laravel`** | Private archive | PHP, Laravel, Livewire, Blade, Pusher | 643 | `21d32a0` (2023-09-18) | Original v1–v3 beta web app: 1-click "Load Model" → "Listening for jobs" loop, live earnings feed, connected users, demo cron, `Apex` admin |
| **`databee`** | Public archive | Python, FastAPI | 24 | `dc79356` (2023-11-01) | Early PDF ingestion & topic-modeling daemon for dataset prep |
| **`meshcontroller`** | Private archive | Rust | 4 | `e5e1460` (2023-08-27) | Earliest 4-commit Rust MVP scheduler spec (`Task`, `TaskQueue`, `Status`) before pivoting to Laravel and Python Queenbee |

---

## Companion OpenAgents Specifications

- **Darklit Design System:** [`DESIGN-BIBLE.md`](../design/DESIGN-BIBLE.md) · [`COPY-AND-ICON-PLAYBOOK.md`](../design/COPY-AND-ICON-PLAYBOOK.md) · [`COMPONENT-LIBRARY.md`](../design/COMPONENT-LIBRARY.md) · [`01-darklit-ui.md`](../../.agents/rules/01-darklit-ui.md)
- **Model Mesh & Swarm Architecture:** [`Mesh-LLM Spec & Psionic/XP/Bitcoin Integration`](../research/2026-12-08-mesh-llm-spec-psionic-xp-bitcoin-integration.md) · [`OpenAgents × PirateFace Integration`](../pirateface-integration.md) · [`NIP-PYLON`](../../protocols/nostr/nips/openagents/NIP-PYLON.md)
- **Earn Mode & Two-Ledger Economics:** [`Pirate XP MVP`](../xp/01-torrent-seeding-xp-and-pro-credits-spec.md) · [`Unified Earn Mode & Multi-Class NIP-XP Roadmap`](../xp/02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md) · [`NIP-XP`](../../protocols/nostr/nips/openagents/NIP-XP.md)
- **Encryption & Confidential Compute:** [`RFC-001`](../encryption/RFC-001-openagents-encryption-and-pqc.md) · [`RFC-002 · Confidential Inference (OACI v1)`](../encryption/RFC-002-confidential-inference.md) · [`RFC-003 · Sovereign Meeting Spaces (OASM v1)`](../encryption/RFC-003-sovereign-meeting-spaces.md)

---

## Documents in This Folder

1. **[`01-repo-audit.md`](./01-repo-audit.md)** — Deep technical and UX audit of all 6 GPUtopia repos: routes, widgets, worker/hub protocols, EMA scheduler, fine-tuning loop, database/billing mechanics, security & scaling limitations from 2023, and an explicit **Keep / Upgrade / Retire** disposition matrix.
2. **[`02-darklit-model-mesh-ux-spec.md`](./02-darklit-model-mesh-ux-spec.md)** — Concrete **Darklit UX Reboot Specification** reimagining GPUtopia's two-sided marketplace (`Buy` + `Sell` + `Mesh` + `Swarm`) inside OpenAgents' Darklit Design System (`#000000` void, Ring primitive, `InlinePair` / ≤ 640 px measure, zero descriptions at rest, USD-only v1.0 UI) backed by Psionic, `@coax/p2p`, PirateFace BEP-52 swarms, 5-class `Earn Mode`, `RFC-002`/`RFC-003`, and air-gapped tensor-delta sync.
3. **[`03-mesh-web-mvp-spec.md`](./03-mesh-web-mvp-spec.md)** — Implementation-ready **`/mesh` Web App MVP Specification** wiring all 6 default v1.0 Darklit tabs (`Earn`, `Network`, `Forge`, `API`, `Credits`, and canonical `/playground`) plus the feature-flagged 7th **`Wallet`** tab (`/mesh/wallet`, restoring & porting our `#14554` cross-platform Breez Spark Wallet UI behind `isDevWalletUiEnabled()`) to live `apps/web` Effect services, Convex persistence, `/api/v1/chat/completions`, `SwarmXpRewardsService`, `DesktopHostHub`, `BehavioralSurgeryMarketplaceService`, `@openagentsinc/wallet`, and Stripe USD credits.
4. **[`Swarm, PirateFace & Ported GPUtopia Sleek Web UI Unification Plan`](../psionic/2026-12-12-swarm-pirateface-gputopia-sleek-web-ui-plan.md)** — **2026-12-12 Audit & Next-Gen Plan (`SWUI-01`–`SWUI-06`):** Unifies the shipped `#14625` `/mesh` MVP, `PirateFaceSwarmPyramid` / BEP 52 catalog, 4-Plane `oa-fleet-router` (`OO-01..OO-22`), and our sleek new `/playground` + `1080px` editorial `LandingHeader` / `BentoGrid` shell into one seamless Web & Desktop experience.

---

## Executive Verdict: 2023 GPUtopia → 2026 OpenAgents Model Mesh

GPUtopia proved the **product intuition** three years early: everyday users will share idle GPUs if onboarding takes one click, the network visibly feels alive, and buyers get a drop-in OpenAI-compatible endpoint (`chat`, `fine-tuning`, `embeddings`, `playground`). What held GPUtopia back in 2023 was the **underlying infrastructure** — Python/PyInstaller worker pain, centralized FastAPI/WebSocket/Pusher hubs, unencrypted prompts, hardcoded flat billing, and slow browser WebGPU 7B models.

In December 2026, OpenAgents has replaced every fragile 2023 component with native `#authority` Coax, Psionic, Effect v4 TypeScript, and Darklit UI:

| Capability | 2023 GPUtopia | 2026 OpenAgents Model Mesh Reboot |
| :--- | :--- | :--- |
| **Core UX Loop** | Two-sided `Buy` / `Sell` menu, 1-click "Load Model" → "Listening for jobs", live earnings & online count | **Kept & elevated in Darklit:** Ring-driven `Buy` + `Sell (Earn Mode)` + `Swarm` + `Mesh` graph, enabled by default (`both_me_first`), zero prose clutter |
| **Worker Runtime** | Python `workerbee` (`llama-cpp-python`, PyTorch, PyInstaller) + browser WebLLM | **Psionic** (native Coax Metal 4 / CUDA / TPU) + `openagents earn` / `openagents pylon` + owner-first tiers (`LOCAL > TRUSTED > MESH`) |
| **Model Distribution** | Single-origin Hugging Face downloads + S3 fine-tune uploads | **PirateFace BEP-52 pure-Coax P2P swarms** + planned signed per-tensor GGUF/Safetensors manifests & `--airgapped` LAN tensor-delta fanout (`psionic#1216`, `openagents#14624`) |
| **Orchestration & Routing** | Centralized Python `queenbee` WebSocket hub + Pusher channels + MySQL | **`@coax/p2p`** (pure-Coax Iroh port) + origin-signed `NIP-PYLON` gossip + passive `/openagents/pylon-route/1` pull + `#authority` DLB routing + 4 pooled compute product IDs |
| **Privacy & Trust** | Plaintext prompts to any random worker; fixed-seed spot benchmark | **`RFC-002` `OACI v1`** (4-tier blind inference, GPU slot zeroing, `openagents.att.v2`) + **`RFC-003`** post-lattice hedge + **IR7 top-128 sparse logprob Merkle audits** |
| **Reputation & Incentives** | Flat 1 sat/job availability reward (25 sats/min cap), hardcoded `+6 / -8` MySQL rows | **Two-Ledger architecture:** Ledger 1 = non-spendable verifiable **5-class `NIP-XP`** (`Pirate`, `Pylon`, `Wizard`, `Rogue`, `Builder`, `kind: 3194` strike revocations); Ledger 2 = **USD credits in v1.0 UI** + `#authority` N-leg split-stage **Bitcoin/Spark** under the hood |
| **Fine-Tuning & Data Prep** | S3 JSONL upload → `bitsandbytes` LoRA → `q6_k` quantize (`workerbee` + `databee`) | **Wizard / Behavioral Surgery** (`#14548`) producing ~30–100 MiB Surgical LoRAs pinned to BEP-52 swarms and hot-swapped via `--lora` (bound into `lora_sha256` attestation) |
