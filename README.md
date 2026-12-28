# OpenAgents

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

OpenAgents builds **Psionic Code** — a vertically co-designed, 100% open-source coding agent, multi-surface app suite, ML runtime, and contributor economy that developers can own, inspect, self-host, and extend across **Terminal, Pure-GPU Desktop (macOS & Linux), Web, and Mobile (iOS & Android)**.

[**Master Plan**](docs/master-plan/README.md) · [openagents.com](https://openagents.com/) · [Effuse](https://effuse.openagents.com/) · [Coalesce](https://coalesce.openagents.com/) · [iOS TestFlight](https://testflight.apple.com/join/dvQdns5B) · [Coax](https://github.com/OpenAgentsInc/coax) · [Psionic](https://github.com/OpenAgentsInc/psionic) · [Books](docs/books/README.md) · [Contributing](CONTRIBUTING.md)

---

## Our Tech Stack (In Plain English)

OpenAgents is built on a vertically integrated, 100% open-source stack designed to eliminate React/Electron bloat, forked native UIs, Python ML runtimes, and third-party SaaS lock-in:

| Layer | Technology | What It Is (Plain English) |
| --- | --- | --- |
| **Systems & GPU Language** | [**Coax**](https://github.com/OpenAgentsInc/coax) (`vendor/coax`) | Our compiled systems & GPU language with built-in compile-time proofs (`#test`, `#forall`) and `#authority` mutation testing (used for money, safety, admission, and layout math). Compiles one source file to **C11, WebAssembly, Apple Metal, NVIDIA CUDA, WebGPU (`WGSL`), and Vulkan (`SPIR-V`)**. |
| **ML Runtime & Models** | [**Psionic**](https://github.com/OpenAgentsInc/psionic) (`vendor/psionic`) | Our pure-Coax machine-learning inference & training engine (zero Python/PyTorch shipping runtime) running natively on **Apple Silicon Metal 4, NVIDIA Hopper/Blackwell CUDA (`NVFP4`/`MXFP8`), Cloud TPU PJRT, and CPU**. Powers our local model fleet: **`Zealot`** (`~2 ms` System-One decision encoders), **`Dragoon`** (`300M` fast mechanical specialists), **`Tassadar`** (exact execution VM + neural compiler), and **`PQ4A`** (local 35B MoE coding model). |
| **TypeScript & UI Core** | **Effect `4.2.0`** + **`@openagentsinc/ui`** | Structured concurrency, typed errors, explicit `Context.Service` + `Layer` dependency injection, and React-free HTML/DOM rendering (`effect/ui/html`) with self-hosted `Psionic Sans` & `Psionic Mono` variable fonts. |
| **Layer-1 Web Framework** | [**Effuse**](packages/effuse/README.md) (`@openagentsinc/effuse`) | **"Laravel for Effect v4."** Our standalone, React-free full-stack web & backend framework whose sole runtime dependency is `effect` (zero Coax or native deps). Provides HTTP routing, `EffusePage` SSR/SPA, PostgreSQL/SQLite/MySQL ORM & migrations, realtime WebSockets (`LiveQuery` + broadcast), auth/policies, queues, crons, 5-table durable workflows, S3/GCS storage, and provider-agnostic AI. Replaces Convex/Confect. |
| **Layer-2 App & GPU Framework** | [**Coalesce**](docs/mobile/coalesce-spec.md) (`@openagentsinc/coalesce`) | **Our cross-platform GPU UI, native-app & ML framework composed directly atop Effuse.** Lets one codebase ship across **Web, Pure-GPU Desktop (macOS & Linux), and Mobile (iOS & Android)** with zero React and zero forked SwiftUI/Compose/Electron apps — adding **3-tier GPU rendering** (WebGPU, Metal/Vulkan underlays, and `120 Hz` Pure-GPU zero-WebKit desktop), a **dual-plane native bridge** (typed RPC + zero-copy `psionic://shm/` binary memory), **`#authority` Coax C11 kernels & shaders**, and **3-tier `PsionicService` ML** (`LocalOnDevice` → `PairedHost` → `OpenAgentsCloud`). |
| **Sandbox & Exact Execution** | [**Fenix × Tassadar**](docs/psionic/2026-12-26-fenix-wanix-tassadar-execution-env-spec.md) (`FTE-v1.1`) | **Fenix** packs an entire repo into a `~6 MiB` copy-on-write capability sandbox (`OARP1` + `<1 ms` forkable `cowfs`), and **Tassadar** mounts an exact C11/Wasm VM (`/dev/tassadar`) so coding agents compute math, binary offsets, and diffs deterministically instead of guessing in prose. |
| **Product, Agent & Payments** | **Psionic Code** + **`Zeratul`** + **Breez Spark L2** | Our flagship coding-agent suite (`apps/psionic-*`, `apps/web`) powered by **Psionic Agent `Zeratul`** (local System One + hybrid `Neon`/`Carbon` escalation via `openagents.com/api/v1`), backed by **PostgreSQL 17** (`khala-sync-pg`) + **Cloud Run**, **Stripe USD credits** for buyers, and self-custodial zero-fee **Bitcoin L2 (Breez Spark `0.32.0`)** + **Nostr** for contributor payouts. |

---

## The OpenAgents Master Plan

Start with [**`docs/master-plan/`**](docs/master-plan/README.md) for the complete architecture, verified benchmarks, and active execution roadmap uniting all four pillars:

1. [**Intelligence & `Zeratul`**](docs/master-plan/01-intelligence-and-zeratul.md) — **Psionic Agent `Zeratul`** (`/agent zeratul`): breaks append-only KV-cache bloat with manually crafted `1K–4K` micro-contexts, millisecond on-device **System One** encoders (**`Zealot-96M`/`350M`** + orthogonal `ZCT1` cartridges + `Zealot-PRM`), exact in-weights/C11 execution (**`Fenix × Tassadar`** `FTE-v1.1` `/dev/tassadar` + `<1 ms` `cowfs`), fast **`Dragoon-300M`** specialists (`DFlash2`, `Compact`, `Apply`, `Think`, `Repair`, `Eval`, `UI-Jarvis`), local **`PQ4A`**, and proactive hybrid System Two escalation (`Neon`/`Carbon` via `https://openagents.com/api/v1`).
2. [**100% Coalesce 4-Surface Continuum**](docs/master-plan/02-surfaces-and-coalesce.md) — One open-source stack (`Effect 4.2.0` + `@openagentsinc/ui` + `#authority` Coax C11 + multi-target shaders) across **OpenTUI CLI**, **Pure-GPU Zero-WebKit Desktop**, **React-free Web**, and **Dual-Plane Mobile** (`psionic://shm/`, `120 Hz` on-device voice), with `< 50 ms` zero-flash returning launch and `bypassPermissions` default everywhere.
3. [**USD → Bitcoin Contributor Flywheel**](docs/master-plan/03-economy-and-bitcoin-flywheel.md) — Strict two-ledger currency boundary: mainstream **USD subscriptions & PAYG credits** (`$0 / $20 / $100 / $200`, zero per-seat tax) for buyers, funding an automated **`25%` gross-margin `L0` treasury**, open **`70/20/10` plugin royalties**, and **5 live Bitcoin Earn lanes** settled via zero-fee **Breez Spark `0.32.0` L2** and audited publicly on `openagents.com/explorer`.
4. [**Effuse + Coalesce Stack Sovereignty**](docs/master-plan/04-infrastructure-effuse-sovereignty.md) — Retiring self-hosted Convex/Confect onto our own **`@openagentsinc/effuse`** + **`@openagentsinc/coalesce`** framework backed directly by PostgreSQL 17 (`khala-sync-pg`) in prod, `node:sqlite` locally, and a single stateful Cloud Run origin.
5. [**Execution Roadmap & Open-Issue Ledger**](docs/master-plan/05-execution-roadmap-and-gates.md) — Cross-program parallelism DAG, live GitHub issue tracker, and explicit [`NEEDS_OWNER.md`](NEEDS_OWNER.md) hardware/credential gates.
6. [**Post-Quantum Privacy, Data Rights & Open Protocols**](docs/master-plan/06-security-privacy-and-open-protocols.md) — Four explicit trust tiers (`--local`, `OA3E v3` `X25519+ML-KEM-768` E2EE, `--zdr` Confidential GPU TEEs, CMEK), opt-in trace privacy, Nostr open registries (`NIP-06/35/MKT/PYLON/OPT/SOV`), and multipolar `BEP-52` open-weight resilience.
7. [**Go-To-Market, "Agentic npm", Assurance & Long Horizon**](docs/master-plan/07-gtm-network-effects-and-long-horizon.md) — Demand-first GTM, the **Declaude** wedge, Reed's Law compounding reusable knowledge, operator inspectability (`ProductSpec`/`Assurance`/`Fire Loop`), accepted-outcome bounties, and scoped Horizon 2–3 tracks.
8. [**Full Anthropic Stack Parity & Frontier Harness Laws**](docs/master-plan/08-anthropic-parity-and-harness-laws.md) — 10-domain drop-in parity matrix (API, CLI, Code Mode, Desktop/Diffs, Projects, Signed Plugins, Cloud Agents/Sandboxes, Voice/Mobile, Enterprise Identity/ZDR), 8 convergent harness engineering laws, and **Thin Core, Monetized Edges** anti-patterns.

---

## Core Product Surfaces (`apps/`)

| Surface | Path | Description |
| --- | --- | --- |
| **Psionic Code CLI & Daemon** | [`apps/psionic-code/`](apps/psionic-code/README.md) | Core product (`psi` / `psionic-code`): Effect `4.2.0` + `@opentui/core` terminal coding agent & ACP/HTTP/SSE daemon supporting `Zeratul`, Mode-1 `--local` zero-cloud-bytes purity, OpenAgents Cloud, `/goal` & `/persistent` loops, MCP, and Earn Mode. |
| **Psionic Code Desktop (Pure-GPU)** | [`apps/psionic-desktop/`](apps/psionic-desktop/README.md) | **Coalesce Tier-3 Pure-GPU** native desktop client for **macOS (Metal + CoreText)** and **Linux (SDL3 + OpenGL 3.3 + FreeType2)** — `0` Electron, `0` WebKit/JSC, `0.0%` idle CPU/GPU, `#authority` Coax C11 UI/3D kernel, instant zero-loader boot. |
| **Psionic Code Mobile** | `apps/psionic-mobile/` ([spec](docs/mobile/psionic-code-mobile-spec.md)) | **Coalesce** iOS (`18+`) & Android (`10+`) app with dual-plane typed RPC + zero-copy `psionic://shm/` bridge, 3-tier `PsionicService` (`LocalOnDevice` / `PairedHost` / `CloudGateway`), Fenix `OARP1` offline repo sandbox, and `120 Hz` on-device voice ([TestFlight](https://testflight.apple.com/join/dvQdns5B)). |
| **Web & Control Plane** | [`apps/web/`](apps/web/README.md) | React-free `CoalescePage` / `@effect/ui` web app, Effect MCP 2026 server, public `/explorer`, remote GPU `DesktopHostHub`, and open sandbox runtime (`Dockerfile.sandbox`). |
| **Framework Sites & Supporting Apps** | `apps/effuse-site/`, `apps/coalesce-site/`, [`apps/desktop/`](apps/desktop/README.md), `apps/storybook/` | Docs & showcase portals for [Effuse](https://effuse.openagents.com/) and [Coalesce](https://coalesce.openagents.com/), Electron cross-platform Desktop client (`apps/desktop/`), and `@effect/ui` Storybook. |

---

## Shared `@openagentsinc/*` Packages (`packages/`)

| Package | Path | Description |
| --- | --- | --- |
| `@openagentsinc/effuse` & `effuse-cli` | [`packages/effuse/`](packages/effuse/README.md), `packages/effuse-cli/` | Greenfield Effect `4.2.0` full-stack web, SQL/ORM (`postgres`/`sqlite`/`mysql`), 5-table durable workflows, realtime WS/LiveQuery, storage, and AI framework (`0` Coax/Psionic deps). |
| `@openagentsinc/coalesce` & `coalesce-cli` | `packages/coalesce/`, `packages/coalesce-cli/` | Layer-2 framework atop Effuse adding Tier 1–3 GPU surfaces, `#authority` Coax C11/shader compilation, 3-tier `PsionicService` ML, and native mobile/desktop bridges ([spec](docs/mobile/coalesce-spec.md)). |
| `@openagentsinc/agent` | `packages/agent/` | `PsionicEngine`, `Zeratul` System-One controller, tool/MCP/sandbox runtime, `70/20/10` clearing, `ComputeGovernor`, and local/cloud provider plugins. |
| `@openagentsinc/ui` | `packages/ui/` | React-free `@effect/ui` component library (`Psionic`, `Darklit`, `Arcade` themes), `<GpuCanvas>`, and self-hosted `Psionic Sans` & `Psionic Mono` variable fonts. |
| `@openagentsinc/shared` | `packages/shared/` | Shared Effect `Schema` contracts, wire types, provider/model catalogs, and turn routing primitives. |
| `@openagentsinc/wallet` | `packages/wallet/` | Self-custodial **Breez Spark `0.32.0`** Bitcoin / Lightning / Spark L2 wallet (`bun:sqlite`, lazy WASM boot, spend policies). |
| `@openagentsinc/trace-seller` | `packages/trace-seller/` | Opt-in ATIF-v2.0 verified trajectory seller ("Dave") MCP/CLI/skill plugin. |
| `@openagentsinc/voice` | `packages/voice/` | Realtime voice client, audio/screen capture, and live streaming pipeline. |
| `@openagentsinc/effect-acp` | `packages/effect-acp/` | Pure Effect v4 Agent Client Protocol (ACP) SDK & TCK conformance suite. |
| `@openagentsinc/storybook-effect-ui` | `packages/storybook-effect-ui/` | Storybook renderer and tooling for `@effect/ui`. |

---

## Repository Layout & Companion Repositories

This monorepo maintains **8 root directories** (plus `.agents/`):

| Directory | Purpose |
| --- | --- |
| `apps/` | Shipped Psionic Code apps (CLI/daemon, Pure-GPU Desktop, Mobile, Web, Electron Desktop, Effuse/Coalesce sites) |
| `packages/` | Shared `MITNC-1.0` / `MIT` Effect `4.2.0` packages under `@openagentsinc/*` |
| `runtime/` | `runtime/local/` — BEP-52 `openagents-swarm` model pack seeder (`runtime/local/swarm-build.sh`) and single-source `#authority` Coax mobile/desktop GPU UI kernels |
| `protocols/` | `protocols/proto/` — Protobuf wire schemas, descriptors, and `registry.json` (`tool.sh wire-check`) |
| `docs/` | [**Master Plan**](docs/master-plan/README.md), [Repository Map](docs/REPO-MAP.md), [Psionic & Zeratul specs](docs/psionic/README.md), [Coalesce & Mobile specs](docs/mobile/README.md), [Earn specs](docs/earn/README.md), [Design Bible](docs/design/DESIGN-BIBLE.md), [Cross-Cutting Invariants](docs/INVARIANTS-CROSS-CUTTING.md), and [Books](docs/books/README.md) |
| `evals/` | Automated evals: `terminal-bench/`, `day-to-day/` (`DayToDay-24`), `real-repo/`, `zealot-gate/`, `session-history/` (`ATIF-v2.0`), `inference-bench/` |
| `scripts/` | Repo gates & tooling (`check.sh`, `check-books.sh`, `proto.sh`, `tear-runner.mjs`, `psionic-perf-guard.mjs`, `bump-vendor.sh`, `join-pylon.sh`) |
| `vendor/` | Pinned git submodules resolved via [`coax.toml`](coax.toml): `vendor/coax` (`@coax`) & `vendor/psionic` (`@psionic`) |

### Companion Open-Source Repositories

- [**OpenAgentsInc/coax**](https://github.com/OpenAgentsInc/coax) (`vendor/coax`) — Coax systems & GPU programming language: bounded compile-time verification (`#test`, `#forall`), `#authority` mutation testing, and C11 / Wasm / Metal / CUDA / WGSL / SPIR-V backends.
- [**OpenAgentsInc/psionic**](https://github.com/OpenAgentsInc/psionic) (`vendor/psionic`) — Pure-Coax ML inference & training engine for Apple Silicon Metal 4, NVIDIA Hopper/Blackwell CUDA (`NVFP4`/`MXFP8`), Cloud TPU PJRT, and CPU.
- Standalone extracted Coax repos: [**coax-runtime**](https://github.com/OpenAgentsInc/coax-runtime) · [**coax-bitcoin**](https://github.com/OpenAgentsInc/coax-bitcoin) · [**coax-nostr**](https://github.com/OpenAgentsInc/coax-nostr) · [**coax-coder**](https://github.com/OpenAgentsInc/coax-coder).

---

## Quick Start

Prerequisites: **Node `>= 24`** and **`pnpm` `12.14.0`**; C/C++ compiler + submodules for Coax/Desktop native builds; Xcode (iOS) or Android SDK (Android) for Mobile.

```sh
pnpm install && pnpm build:packages

# Run Psionic Code CLI / TUI (interactive, local-only $0 mode, or Zeratul):
pnpm dev:psionic-code
# or with global `psi` installed:
psi --local
psi --agent zeratul

# Build & launch Pure-GPU Psionic Code Desktop (macOS Metal or Linux SDL3/OpenGL):
git submodule update --init vendor/coax vendor/psionic
vendor/coax/coax/build.sh
pnpm --dir apps/psionic-desktop build

# Run local web app (with WorkOS auth on :5179 — see AGENTS.md for staging env):
pnpm dev:web
```

---

## Verification & Quality Gates

```sh
# Packages, TypeScript / Effect diagnostics, Lint & Tear PBT/DST:
pnpm check:packages && pnpm test:packages
pnpm test:tear && pnpm test:tear:dst && pnpm test:tear:pins:check
pnpm lint && pnpm perf:psionic:check

# Psionic Code CLI & Local Purity Gate:
pnpm --dir apps/psionic-code check
pnpm --dir apps/psionic-code test:local && pnpm --dir apps/psionic-code test:cloud
pnpm --dir apps/psionic-code verify:purity

# Pure-GPU Desktop, Web & Contributor Suite:
pnpm --dir apps/psionic-desktop self-test && pnpm --dir apps/psionic-desktop test
pnpm --dir apps/web verify
scripts/proto.sh check && scripts/check-books.sh --check
scripts/check.sh
```

See [**docs/REPO-MAP.md**](docs/REPO-MAP.md) for the full command reference and bounded-context layout ([contexts.txt](contexts.txt)).

---

## Books

[The OpenAgents Books](docs/books/README.md) ([glossary](docs/books/glossary.md)):

- **In this repository (`docs/books/`):** [*Pretraining Uncensored*](docs/books/pretraining-uncensored/README.md) · [*Reverse Engineering Claude Code*](docs/books/claude-code/README.md)
- **In companion repositories:** [*The Coax Programming Language*](https://github.com/OpenAgentsInc/coax) · [*Psionic: ML From Scratch*](https://github.com/OpenAgentsInc/psionic) · [*Bitcoin From Scratch*](https://github.com/OpenAgentsInc/coax-bitcoin) · [*Nostr From Scratch*](https://github.com/OpenAgentsInc/coax-nostr) · [*Coder: Coding Agents From Scratch*](https://github.com/OpenAgentsInc/coax-coder)

---

## Contributing & License

- **Contributors:** See [CONTRIBUTING.md](CONTRIBUTING.md) and run `scripts/check.sh` before opening a pull request.
- **Agents working in this repo:** Start with [AGENTS.md](AGENTS.md), [INVARIANTS.md](INVARIANTS.md), [docs/master-plan/README.md](docs/master-plan/README.md), and [docs/REPO-MAP.md](docs/REPO-MAP.md).
- **License:** MIT + NO CLAUDE License (`MITNC-1.0`, `LicenseRef-MITNC-1.0`) — see [LICENSE](LICENSE).
