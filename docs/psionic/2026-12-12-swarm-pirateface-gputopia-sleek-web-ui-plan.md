# Swarm, PirateFace & Ported GPUtopia Web UI — Comprehensive Audit & Sleek Unification Plan

**Date:** 2026-12-12  
**Status:** Architecture & UX Audit + Tracked GitHub Issues (`#14667`–`#14673`) & 3-Lane Delegation Pack  
**Master Tracking Epic:** [`OpenAgentsInc/openagents#14673`](https://github.com/OpenAgentsInc/openagents/issues/14673)  
**Zero-Collision 3-Lane Delegation Pack:** [`docs/psionic/delegation/swui-3lanes/README.md`](./delegation/swui-3lanes/README.md)  
**Baseline:** `OpenAgentsInc/openagents` `origin/main` @ `4731dbb1c2` · `OpenAgentsInc/psionic` `origin/main` @ `4e09cfc9`  
**Related Specs:** [`docs/pirateface-integration.md`](../pirateface-integration.md) · [`docs/gputopia/README.md`](../gputopia/README.md) · [`Unified Qwen4 + Inkling Playground Spec`](./2026-12-12-unified-psionic-inkling-qwen-serving-and-playground-spec.md) · [`One Organism Master Roadmap`](./2026-12-11-one-organism-unified-roadmap.md) · [`DESIGN-BIBLE.md`](../design/DESIGN-BIBLE.md)

---

## 1. Executive Summary & Core Diagnosis

Over the last 72 hours, OpenAgents shipped **three major capabilities** that belong to one unified product story—yet currently live as **three disconnected UI islands** inside `apps/web/` and `packages/ui/`:

1. **Island A — The Sleek New Frontier Web & `/playground` (`2026-12-11` → `2026-12-12`, `3515f15952`..`aa830d8e31`):**
   - Public editorial `1080px` shell (`LandingPage`, `SiteChrome`, `/models`, `/models/:slug`, `/download`, `/changelog`, `/blog`, `/docs`), Darklit `BentoCard` / `BentoGrid` (`3599b6efbb`), and the Tinker-grade 3-pane `/playground` (`PlaygroundPage.ts` + `ModelPlayground.ts` + `darklit-showcase.css`) streaming live **Psionic Qwen 4 Abliterated** and **Inkling 2 Mini / Base** (`/v1/chat/completions` + `/v1/completions` token `logprobs`, `<think>` folding, multimodal image attach, live `ckpt:*` picker, Exa `web_search`, and strict `X-OA-Playground-ZDR: 1`).
2. **Island B — The Ported GPUtopia `/mesh` Workspace (`2026-12-09`, `#14625`, `MeshPage.ts` + `MeshWorkspaceView.ts` + `MeshService.ts`):**
   - **Strong, real backend (`~90%` production-ready):** Convex persistence (`meshEarnPreferences`, `meshApiKeys`, `meshForgeJobs`), SHA-256 `oa_live_...` OpenAI-compatible API keys verified in `Auth.ts`, `SwarmXpRewardsService` 5-class `NIP-XP` + USD claims, `BehavioralSurgeryMarketplaceService` Forge jobs, `CreditLedgerService` Stripe USD top-ups, and feature-flagged `MeshWalletView` (`isDevWalletUiEnabled()`).
   - **Pre-overhaul, orphaned frontend:** Uses raw inline `.style({...})` dictionaries, crams 6–7 top-level destinations (`Earn | Network | Playground | Forge | API | Credits | Wallet`) into a single horizontal `SegmentedControl`, embeds a **crude duplicate `<textarea>` Playground** (`/mesh/playground`) that lacks `MarkdownView`/Inkling/logprobs/images/checkpoints, isn't linked from `LandingHeader` or `/playground`, and still hardcodes pre-`PI-08` models (`gemini-4-*`) and two static placeholder cloud Pylons in `MeshService.ts`.
3. **Island C — PirateFace BEP 52 Swarm Integration (`v1.0.0-rc9`, `#14371`, `#14599`, `swarmClientView.ts` + `swarmReadOnlyView.ts` + `PirateFaceSwarmPyramid.ts`):**
   - Pure-Coax `#authority` BitTorrent v1+v2 engine (`openagents-swarm`), 4-source peer discovery (PirateFace trackers + BEP 14 LAN LSD + `NIP-PYLON` Nostr + HF `Range` co-scheduler), `PirateFaceSwarmPyramid.ts` (`1,213` LOC SVG port of `pirateface/swarm-graph`), and `PirateFaceSheets.ts` (catalog search & 1-click publish).
   - **Trapped inside Desktop-only panes:** In `mainShellView.ts` (`L323–350`), `activeView === "swarm"` and `activeView === "mesh"` are separate competing modes, and web/mobile users without a paired Desktop hit a dead-end **`"No desktops"`** empty state (`swarmReadOnlyView.ts:155`) instead of exploring the live global PirateFace open-weight swarm, viewing `PirateFaceSwarmPyramid`, inspecting BEP 52 `btmh` roots on `/models/:slug`, or remotely triggering seeding on paired Desktops.

> [!IMPORTANT]
> **The Goal of This Plan:**
> Unify **PirateFace**, **ported GPUtopia (`/mesh`)**, **4-Plane "One Organism" Swarm Inference (`OO-01..OO-22`)**, and **our sleek new `/playground` + `1080px` editorial UI** into **one cohesive, unmistakable Darklit v2 experience**—zero duplicate Playgrounds, zero inline-style prototype chrome, zero dead-end empty states, and `100%` v1.0 USD-only compliance (`0` `sats`/`Bitcoin`/`Lightning`/`Wallet` strings in production v1 UI).

---

## 2. Ground-Truth Audit of Existing Assets & Gaps

### 2.1 PirateFace Integration Inventory (`openagents` + `psionic`)

| Layer | Shipped Files (`origin/main`) | What Works Today | Web UI Gap to Close |
| :--- | :--- | :--- | :--- |
| **Pure-Coax BEP 52 Engine** | `runtime/local/{torrent-swarm-engine,torrent-co-scheduler,torrent-gguf-gate,pirateface,pirateface-http,pylon-swarm-discovery,torrent-telemetry-policy}.coax` | Full BitTorrent v1+v2 `16 KiB` Merkle verification, Piece-0 GGUF/Safetensors header gate, hybrid HF `Range` co-scheduling, `#authority` passkey redaction, auto-seeding `~/.openagents/models/`. | Expose verified BEP 52 `piecesRoot` (`urn:btmh:1220...`) + `#1216` `psionic-tensor-manifest-v1` Merkle roots directly on `/swarm` and `/models/:slug`. |
| **PirateFace REST & Sidecar Bridge** | `packages/agent/src/sidecars/{piratefaceClient,swarmOperations,swarmSeedManager,swarmXpResponder}.ts` | Batch SHA-256 → `piecesRoot` lookup (`POST /api/files/by-sha256`), repo/quant search (`GET /api/torrents`), tracker discovery, block-proof submission, `Pirate XP` challenge response. | Add a server-cached (`60s` SWR, passkey-free) proxy in `apps/web/src/server/routes/meshRoutes.ts` so Web browsers can search live `pirateface.co` torrents & render global pyramid metrics with zero CORS or key exposure. |
| **PirateFace UI Primitives (`@openagentsinc/ui`)** | `packages/ui/src/desktop-kit/{PirateFaceSwarmPyramid,PirateFaceSheets,SwarmRewardsView,SwarmTelemetryPrimitives}.ts` | `1,213`-line interactive SVG `PirateFaceSwarmPyramid` (`tracker → dht-band → peer-state → category` flows, animated pulses, `0.15` hover dim), Darklit catalog search & publish sheets, `SwarmThroughputSparkline`. | Currently mounted **only** inside Desktop `swarmClientView.ts`! Also fix `PirateFaceSwarmPyramid.ts:109` default `fontSize: 11` → `12` (`DESIGN-BIBLE.md` §3.2 `>= 12px` floor). |
| **Web / Mobile Swarm Monitor** | `apps/web/src/client/app/views/{swarmClientView,swarmReadOnlyView}.ts` | Desktop gets full torrent controls; paired web/mobile hosts see read-only sanitized transfer rows (`%`, speed, source mix `LAN`/`PirateFace Swarm`/`Swarm + HF`). | Unpaired web visitors see `"No desktops"` (`swarmReadOnlyView.ts:155`); paired web users cannot search PirateFace or click `Seed` / `Pause` / `Resume` remotely on their paired Desktops (`DesktopHostHub`). |

### 2.2 Ported GPUtopia (`/mesh`) Stack Inventory

| Layer | Shipped Files (`origin/main`) | What Works Today | Web UI / Architecture Gap to Close |
| :--- | :--- | :--- | :--- |
| **Convex + Server Control Plane** | `apps/web/confect/mesh.{spec,impl}.ts`, `apps/web/src/server/{MeshService,SwarmXpRewardsService,BehavioralSurgeryMarketplaceService,CreditLedgerService}.ts`, `routes/meshRoutes.ts` | Live `meshEarnPreferences`, `meshApiKeys` (`oa_live_...` SHA-256 bearer auth in `Auth.ts`), `meshForgeJobs`, `GET /api/mesh/{overview,topology,earn/status}`, `CreditLedgerService` Stripe USD top-ups, and 4-plane `SignedCacheAffinity` (`OO-01` `826e61947c`). | `MeshService.ts:141–171` still hardcodes `MESH_SUPPORTED_MODELS` (`gemini-4-*` without `inkling-2-mini*`, `v15_L11_24`, or `mesh-moa`) and `HOSTED_OPENAGENTS_PYLONS` (`2` static mocks instead of real 4-Plane `oa-fleet-router` H100 TEE, PRO 6000 TEE, US/Asia Cloud TPUs, and `NIP-PYLON` swarm nodes). |
| **Ported GPUtopia Workspace UI** | `packages/ui/src/desktop-kit/{MeshWorkspaceView,meshWorkspaceSupplyTabs,meshWorkspaceConsumeTabs,MeshWalletView}.ts`, `apps/web/src/client/pages/MeshPage.ts`, `slices/MeshSlice.ts` | End-to-end Effect state machine (`1,458` LOC `MeshPage.ts`) wired to real `/api/mesh/*`, `/api/xp/*`, `/api/credits/*`, and dev-gated `MeshWalletView` (`isDevWalletUiEnabled()`). | **1)** Built with raw inline `.style({...})` dicts instead of our new sleek `darklit-showcase.css` / `site-chrome.css` tokens.<br>**2)** Embeds a redundant, inferior `<textarea>` Playground (`meshWorkspaceConsumeTabs.ts:31–200`).<br>**3)** Logged-out `/mesh` (`meshWorkspaceSupplyTabs.ts:25–164`) shows cramped `640px` boxes (`0 nodes online` when cold) instead of a sleek `1080px` showcase.<br>**4)** Unreachable from `LandingHeader`, `SiteChrome`, and `/playground`! |

### 2.3 Sleek New Frontier Web & `/playground` Inventory

| Surface | Shipped Files (`origin/main`) | Signature Strengths to Reuse Everywhere | Navigation / Integration Gap |
| :--- | :--- | :--- | :--- |
| **Public Frontier Pages** | `LandingPage.ts`, `SiteChrome.ts`, `ModelsPage.ts`, `ModelDetailPage.ts`, `DownloadPage.ts`, `BlogPage.ts`, `BentoCard.ts`, `BentoGrid.ts` | Crisp `1080px` editorial container (`oa-landing-container`), `20px` `OpenAgentsMark` header + `Log in` pill, Bezier spline fan, `BentoGrid` (`20px` outer mosaic corners / `8px` inner hairlines, word-budgeted `<= 4w` titles). | `lander.json` & `site-chrome.ts` only link `Models · Docs · Pricing · Download`—neither `/playground` nor `/swarm` is in top nav, and `/models/:slug` lacks live PirateFace BEP 52 swarm badges / seeder counts. |
| **Hosted `/playground` Workbench** | `PlaygroundPage.ts`, `packages/ui/src/showcase/ModelPlayground.ts`, `darklit-showcase.css`, `playground.json` | Collapsible 3-column workbench (`leftOpen` nav rail + spacious `MarkdownView` center + `rightOpen` mode-aware parameter/checkpoint rail), `<think>` + `logprobs` + image attach + `View code` (`ts`/`py`/`curl`). | `playground.json:13` points `"API Keys"` to static `/docs/api-keys` instead of our live `oa_live_...` key manager! Also missing `Swarm`, `Earn`, `Forge`, and `Credits` in its left rail, plus a 4-Plane (`Auto` / `My Hardware $0` / `Cloud TEE` / `Cloud TPU` / `Pylon Swarm` / `Mesh MoA`) route badge & selector. |

---

## 3. Concrete 10-Point Defect & Opportunity Matrix

| # | Issue Found in Audit | Exact File / Line | Resolution in This Plan |
| :---: | :--- | :--- | :--- |
| **1** | **Two competing Playgrounds** (world-class `/playground` vs. crude `<textarea>` `/mesh/playground`) | `meshWorkspaceConsumeTabs.ts:31–197` vs. `PlaygroundPage.ts` | **Retire `/mesh/playground`'s `<textarea>` view;** make `/playground` the single canonical Playground (adding the 4-Plane / `@tier` selector + live plane receipt badge to `ModelPlayground.ts`), and redirect `/mesh/playground` → `/playground`. |
| **2** | **`"API Keys"` in `/playground` links to static docs** while real `oa_live_...` key management sits hidden at `/mesh/api` | `apps/web/src/client/content/playground.json:13` | Wire `/playground`'s left rail directly into the unified **Platform Console** (`Playground · Swarm · Earn · Forge · API Keys · Credits`) backed by live `MeshService` + `CreditLedgerService`. |
| **3** | **Split-personality `swarm` vs. `mesh` views** inside the app shell | `mainShellView.ts:323–350` | Unify under one **Swarm / Mesh** destination with clean sub-lenses (**`Topology`** 4-Plane compute graph, **`Weights`** PirateFace BEP 52 pyramid + catalog + transfers, **`Fleets`** paired `DesktopHostHub` devices & LAN sync). |
| **4** | **Unpaired Web visitors hit `"No desktops"` dead end** on Swarm | `swarmReadOnlyView.ts:154–156` | Render the live **PirateFace Global Swarm Pyramid (`PirateFaceSwarmPyramid`) + Searchable BEP 52 Model/LoRA Catalog** for every web visitor, plus paired-host remote seeding controls above it when signed in. |
| **5** | **`PirateFaceSwarmPyramid` violates `12px` type floor** (`fontSize = 11`) | `PirateFaceSwarmPyramid.ts:109` | Bump default `fontSize` from `11` → `12` and bind `var(--font-sans, 'Inter Variable', sans-serif)` to satisfy `DESIGN-BIBLE.md` §3.2 (`12px` minimum). |
| **6** | **Raw inline `.style({...})` chrome** across `MeshWorkspaceView` | `MeshWorkspaceView.ts`, `meshWorkspaceSupplyTabs.ts`, `meshWorkspaceConsumeTabs.ts` | Replace inline style dicts with shared token-driven classes in `darklit-showcase.css` / `mesh-console.css` matching `/playground` and `/models` (`#000000` void, `1px` hairlines, `0` nested boxes-in-boxes). |
| **7** | **Barren logged-out `/mesh` page** (`640px` stack showing `0` when cold) | `meshWorkspaceSupplyTabs.ts:25–164` | Build a sleek **`1080px` Editorial Public `/swarm` Page** (`LandingHeader` + interactive `4-Plane SplineGraph` / `PirateFaceSwarmPyramid` hero + Darklit `BentoGrid` mosaic + live model/seeder catalog + `LandingFooter`). |
| **8** | **Stale model & Pylon arrays in `MeshService.ts`** | `MeshService.ts:141–171` | Sync `MESH_SUPPORTED_MODELS` with `playground.json` / `oa-fleet-router` (`psionic-qwen4` `v15_L11_24`, `confidential/psionic-qwen4`, `inkling-2-mini-64k`, `inkling-2-mini-1m`, `inkling-2-mini-base`, `mesh-moa`) and project real 4-Plane fleet telemetry (`H100 TEE`, `PRO 6000 TEE`, `oa-serve-us`, `oa-serve-asia`, `NIP-PYLON` swarm). |
| **9** | **No PirateFace BEP 52 presence on `/models` or `Forge`** | `ModelsPage.ts`, `ModelDetailPage.ts`, `meshWorkspaceConsumeTabs.ts` | Show verified BEP 52 `btmh` Merkle root + live PirateFace seeders + `"Seed on Desktop"` action on `/models/:slug`, and add 1-click **"Publish LoRA to PirateFace"** + **"Open in Playground"** on completed `Forge` jobs. |
| **10** | **`Playground` & `Swarm` missing from public top nav** | `lander.json:5–10`, `packages/shared/src/site-chrome.ts` | Update primary public nav to `Models · Playground · Swarm · Docs · Pricing · Download` (with `/mesh/*` preserved as clean deep-link aliases). |

---

## 4. Target UX & Information Architecture

### 4.1 One Unified Two-Layer Architecture (Public Showcase + Sleek Platform Console)

```mermaid
flowchart TB
    subgraph PUBLIC["Public Editorial Surface (1080px LandingHeader + Void + BentoGrid)"]
        HOME["/ (LandingPage)"]
        MODELS["/models & /models/:slug\n(+ PirateFace BEP 52 root, seeders & Seed CTA)"]
        SWARM_PUB["/swarm (Public Swarm & Mesh Showcase)\nLive 4-Plane SplineGraph <-> PirateFaceSwarmPyramid\n+ Darklit BentoGrid + Global BEP 52 Catalog"]
    end

    subgraph CONSOLE["Sleek 3-Column Platform Console (Shared Shell with /playground)"]
        PG["/playground\n canonical Chat + Completions + Image + Logprobs\n+ 4-Plane (@private / @tier:tee / @moa) Selector"]
        SWARM_APP["/swarm/network (or /mesh/network)\nLive 4-Plane Topology · PirateFace Weights & Remote Desktop Seeding · Fleets"]
        EARN["/swarm/earn (or /mesh/earn)\nOwner-First Toggle · 5 NIP-XP Classes · Live ExecutionRail · USD Claims"]
        FORGE["/swarm/forge (or /mesh/forge)\nSurgical LoRAs (v15/Inkling) & JSONL Jobs · Publish to PirateFace · Test in Playground"]
        API["/swarm/api (or /mesh/api)\noa_live_... Keys · Per-Key min_tier · Copyable TS/Python/curl Snippets"]
        CREDITS["/swarm/credits (or /mesh/credits)\nLive USD Balance · Stripe Top-Up · Dual-Ledger USD Activity\n(+ Dev-Flagged /mesh/wallet strictly behind isDevWalletUiEnabled)"]
    end

    HOME --> PG
    HOME --> SWARM_PUB
    MODELS -->|"Try in Playground"| PG
    MODELS -->|"Seed via PirateFace"| SWARM_APP
    SWARM_PUB -->|"Log in / Start earning"| EARN
    FORGE -->|"ckpt:<id> + BEP 52 btmh"| PG
    FORGE -->|"Seed Adapter (+Pirate XP)"| SWARM_APP
    API -->|"Bearer oa_live_..."| PG
```

### 4.2 Screen-by-Screen Design in Our Sleek Darklit Aesthetic

#### A. Public `/swarm` Page (Unauthenticated Visitors & Top-Nav Destination)
Modeled directly on our sleek `/` (`LandingPage`), `/models` (`ModelsPage`), and `BentoGrid` (`3599b6efbb`) aesthetic:
1. **Unified Header & Footer:** `LandingHeader` / `SiteHeader` (`OpenAgents` `20px` mark, `Models · Playground · Swarm · Docs · Pricing · Download`, `Log in` pill).
2. **Hero + Live Interactive Dual-Graph Stage (`1080px` container on `#000000` void):**
   - Crisp `<= 4`-word title (`Global open model swarm`) + concise single-line subtitle + 2-option `SegmentedControl` (`Compute planes` | `PirateFace weights`):
     - **`Compute planes` (`SplineGraph`):** Draws all **4 native OpenAgents planes** (`Plane 0 Paired Devices`, `Plane 1 Confidential GPU TEE`, `Plane 2 Cloud TPU Fleet`, `Plane 3 Community Pylons`) with live node/throughput rings (`◠` active, `●` ready) and hover dimming (`15%` background fade per `DESIGN-BIBLE.md` Principle 12).
     - **`PirateFace weights` (`PirateFaceSwarmPyramid`):** Renders the live global PirateFace BitTorrent v2 (`BEP 52`) tracker/DHT/peer/category pyramid with animated piece-transfer pulses across open-weight categories (`Reasoning`, `Coding`, `Vision`, `Voice`, `Surgical LoRAs`).
3. **4-Card Asymmetric Darklit `BentoGrid` (`20px` outer mosaic corners, `8px` inner seams):**
   - **Card 1 (`colSpan: 4`, `tl`):** *Four compute planes* — `Plane 0` `$0.00` local hardware → `Plane 1` TDX/Blackwell CC TEE → `Plane 2` `3,238 tok/s` Cloud TPU → `Plane 3` `OACI` blind Pylon swarm (`Action: Open Playground`).
   - **Card 2 (`colSpan: 2`, `tr`):** *PirateFace BEP 52* — Every `16 KiB` weight block Merkle-verified (`urn:btmh:1220...`) + automatic zero-copy seeding (`Action: Browse weights`).
   - **Card 3 (`colSpan: 2`, `bl`):** *Owner-first Earn Mode* — `< 5 ms` preemption (`LOCAL > TRUSTED > MESH`), 5 `NIP-XP` classes (`Pirate`, `Pylon`, `Wizard`, `Rogue`, `Builder`), USD credit payouts (`Action: Download Desktop`).
   - **Card 4 (`colSpan: 4`, `br`):** *Surgical LoRA Forge* — `86 MiB` `L11–L24` null-space adapters (`0.1418` KL) hot-swapped in `0.0 ms` via SGMV & seeded across PirateFace with `<= 25%` author royalties (`Action: View models`).
4. **Live Searchable PirateFace & Pylon Catalog Strip:** Clean `oa-models-row` list showing pinned flagship models & community Surgical LoRAs (`Qwen4-35B-A3B v15_L11_24`, `Inkling-2-Mini`, `Inkling-2-Mini-Base`, `CSM-1B`), their BEP 52 `btmh` short hash + copy button, live seeder count, `Try in Playground`, and `Seed in Desktop`.

#### B. Shared `PlatformConsoleShell` (Unifying `/playground` + Authenticated `/swarm/*` & `/mesh/*`)
Instead of trapping GPUtopia's 6 tabs inside a separate inline-styled header, extract `ModelPlayground.ts`'s sleek left rail & header chrome into `@openagentsinc/ui` **`PlatformConsoleShell`**:
- **Left Collapsible Rail (`220px`, `--oa-surface-0` `#09090B`, `1px` hairline):**
  - Workspace switcher / brand mark at top (`OpenAgents`)
  - **Consume (`Buy`):**
    - `Playground` (`/playground` — **single canonical Playground!**)
    - `Forge` (`/mesh/forge` — Surgical LoRAs & fine-tuning)
    - `API Keys` (`/mesh/api` — live `oa_live_...` keys, replacing `/docs/api-keys`!)
    - `Credits` (`/mesh/credits` — USD balance `$XX.XX` tabular pill + Stripe top-up; `Wallet` appears underneath *only* when `isDevWalletUiEnabled() === true`)
  - **Supply (`Swarm & Earn`):**
    - `Swarm` (`/mesh/network` — `Topology` | `PirateFace` | `Fleets`)
    - `Earn` (`/mesh/earn` — live `◠` ring indicator when earning + 5-class toggles + `ExecutionRail`)
  - **Footer Links:** `Chat` (`/chat`), `Models` (`/models`), `Docs` (`/docs`)
- **Upgrading Canonical `/playground` (`ModelPlayground.ts`) With GPUtopia + 4-Plane Controls:**
  - Add a compact **Compute Plane / Privacy Selector** in the right inspector rail (`Auto`, `My Hardware ($0)`, `Confidential TEE`, `Cloud TPU`, `Pylon Swarm`, `Mesh MoA`) mapping cleanly to `@private`, `@tier:tee`, `@tier:tpu`, `@tier:swarm`, and `@moa` (`OO-01`, `OO-11`).
  - Display the verified execution plane & attestation dot right in the assistant turn footer alongside `TTFT` and `tok/s` (e.g., `252ms TTFT · 111.6 tok/s · Plane 1 H100 TEE ●` or `Plane 3 Pylon · IR7 verified ●`), clicking through to the Layer-1 `openagents.att.v2` / `IR7` receipt drawer!

#### C. First-Class PirateFace Web & Remote-Desktop Swarm Tab (`/mesh/network` → `PirateFace`)
Unifies `swarmClientView.ts`, `swarmReadOnlyView.ts`, `PirateFaceSwarmPyramid.ts`, and `PirateFaceSheets.ts`:
1. **Top Topology Stage:** Toggle between **`4-Plane Compute Graph` (`SplineGraph`)** and **`PirateFace Global Pyramid` (`PirateFaceSwarmPyramid`)** — live for **all** users even with `0` paired desktops!
2. **Paired Desktop Remote Seeding Bar (When `DesktopHostHub` Has `>= 1` Host):**
   - Shows each paired machine (`MacBook Pro M5 · Online · 42.8 MB/s ↑ · 1.84x ratio`) with `SwarmThroughputSparkline`, multi-shard GGUF grouping (`swarmShardGrouping.ts`), BEP 52 piece progress, and **live remote `Seed` / `Pause` / `Resume` controls** dispatched over `DesktopHostHub` (plus `Pair device` 6-char code modal when `0` hosts are paired).
3. **Interactive PirateFace Catalog Search (`PirateFaceSearchSheet` Embedded Inline):**
   - Search any open-weight repo/quant on `pirateface.co` (`qwen4`, `inkling`, `deepseek`, `csm`) via server-cached `/api/mesh/pirateface/search`.
   - Each row (`Row` + `InlinePair`, `<= 35w` inspector) offers:
     - **On Electron Desktop:** 1-click local `Download & Seed` via `openagents-swarm`.
     - **On Web with Paired Desktop:** 1-click `Seed on <Hostname>` (`+Pirate XP`).
     - **On Web Unpaired:** `Copy magnet (btmh)` + `Open in Desktop` (`openagents://swarm/seed?btmh=...`).

#### D. Closing the Forge → PirateFace → Playground Flywheel (`/mesh/forge`)
- Creating a **Behavioral Surgery (`zerosft-bounded-ipo-nullspace-v1`)** or **JSONL LoRA** job in `Forge` renders live `ExecutionRail` stages (`Null-space 88%` → `Bounded-IPO` → `Lexical audit` → `Gate 1–6 Quarantine` → `BEP 52 Manifest`).
- Once `status === "done"`, the inspector exposes two instant actions:
  1. **`Test in Playground`** → opens `/playground?model=ckpt:<jobId>` with the adapter pre-selected in the `Checkpoint` tab!
  2. **`Publish to PirateFace`** → pins the `~86 MiB` safetensors/GGUF + `#1216` `.psig` manifest to PirateFace BEP 52 so community Pylons seed it (`+Pirate XP`) and the author earns `<= 25%` USD-micro / Spark royalties (`OO-17`) whenever buyers run inference against it!

---

## 5. Strict Guardrails (Darklit v2, Wordiness & Two-Ledger Boundary)

1. **Darklit v2 (`DESIGN-BIBLE.md`):**
   - Pure `#000000` (`--oa-void`) canvas, `--oa-surface-0` (`#09090B`) rails, `--oa-surface-1` (`#0E0E11`) cards, `1px` white `8%` hairlines, zero drop shadows/glows, `Inter Variable` only (`>= 12px` everywhere; monospace strictly for `oa_live_...` prefixes, `urn:btmh:...` hashes, CLI commands, and `CodeBlock`s), `0` ALL-CAPS labels, `0` resting prose paragraphs inside app console tabs, `<= 35` words per `InspectorCard`, and max `1` inverted primary CTA per view.
2. **v1.0 USD-Only UI (`AGENTS.md`):**
   - Every public and authenticated v1.0 screen (`/swarm`, `/mesh/*`, `/playground`, `/models/*`) displays **USD credits (`$14.20`) and non-spendable `NIP-XP` (`Level 6 · 1,420 XP`) ONLY**.
   - Zero `sats`, `msat`, `Bitcoin`, `Lightning`, or `Wallet` strings in default v1.0 production bundles (`MeshWalletView` remains strictly gated behind `isDevWalletUiEnabled() === false` in production).
3. **Zero Collision With Active Wave R1–R5 Lanes & `/chat` `@ui-sdk` Port:**
   - Do **not** touch `/chat` composer/thread views (`convo 22041dcd`).
   - Sequence `MeshService.ts` edits cleanly after (or orthogonally to) Wave R1 Lane `R1-L3` (`OO-17` `swarmDualLedgerSettlement.ts`) and `R1-L2` (`OO-11` `oaFleetRouter.ts`).
   - Any Convex schema touch (`apps/web/confect/` / `apps/web/convex/`) must obey **Convex-before-Vercel lockstep** (`pnpm convex:deploy:staging && pnpm convex:deploy:production && pnpm convex:check:production` in `openagents.com` before pushing `openagents.com`)—note that **0 new Convex tables are required** for this UI unification because `meshEarnPreferences`, `meshApiKeys`, `meshForgeJobs`, and `xp*` tables already exist on `main`!

---

## 6. Phased Implementation Plan (`SWUI-01`–`SWUI-06`)

| Phase | Deliverable | Owned Files | Verification Gate |
| :--- | :--- | :--- | :--- |
| **`SWUI-01`** · [`#14667`](https://github.com/OpenAgentsInc/openagents/issues/14667)<br>*PirateFace Web Proxy & Live 4-Plane `MeshService` Refresh* | Add `60s`-cached passkey-free `GET /api/mesh/pirateface/{pyramid,search,by-sha256}` routes using `piratefaceClient` logic; update `MeshService.ts` `MESH_SUPPORTED_MODELS` (`Qwen4 v15`, `Inkling 2 Mini 64K/1M/Base`, `mesh-moa`) & project real 4-Plane `oa-fleet-router` nodes (`Plane 0` hosts, `Plane 1` H100/PRO 6000 TEE, `Plane 2` US/Asia Cloud TPUs, `Plane 3` Pylons). Zero Convex schema changes! | `apps/web/src/server/{MeshService.ts,routes/meshRoutes.ts,routes/routeAuth.ts}`, `packages/shared/src/mesh.ts`, `apps/web/src/tests/MeshRoutes.test.ts` | Vitest integration suite (`MeshRoutes.test.ts`) verifying live/mocked PirateFace catalog + pyramid responses, passkey redaction, 4-plane topology projection, and `0` crypto/sats strings in JSON. |
| **`SWUI-02`** · [`#14668`](https://github.com/OpenAgentsInc/openagents/issues/14668)<br>*Shared `PlatformConsoleShell` & Tokenized Darklit CSS* | Extract `ModelPlayground.ts`'s sleek collapsible left rail + header chrome into `@openagentsinc/ui` `PlatformConsoleShell`; replace raw inline `.style({...})` dicts in `MeshWorkspaceView.ts`, `meshWorkspaceSupplyTabs.ts`, and `meshWorkspaceConsumeTabs.ts` with clean `darklit-showcase.css` classes; fix `PirateFaceSwarmPyramid.ts` `fontSize: 11 -> 12`. | `packages/ui/src/showcase/{PlatformConsoleShell,ModelPlayground}.ts`, `packages/ui/src/desktop-kit/{MeshWorkspaceView,meshWorkspaceSupplyTabs,meshWorkspaceConsumeTabs,PirateFaceSwarmPyramid}.ts`, `packages/ui/styles/darklit-showcase.css` | `pnpm --dir packages/ui check && pnpm --dir packages/ui test` + `pnpm audit:wordiness:check && pnpm design:lint:check` (`0` violations). |
| **`SWUI-03`** · [`#14669`](https://github.com/OpenAgentsInc/openagents/issues/14669)<br>*Eliminate Duplicate Playground & Wire 4-Plane Selector Into `/playground`* | Retire `<textarea>` `/mesh/playground` (redirecting `/mesh/playground` → `/playground`); add the 4-Plane / Privacy Tier selector (`Auto`, `My Hardware`, `Confidential TEE`, `Cloud TPU`, `Pylon Swarm`, `Mesh MoA`) + live plane/attestation receipt badge to `PlaygroundPage.ts` / `ModelPlayground.ts`; update `playground.json` left rail (`Playground · Swarm · Earn · Forge · API Keys · Credits`). | `apps/web/src/client/pages/{PlaygroundPage,MeshPage}.ts`, `apps/web/src/client/content/playground.json`, `apps/web/src/tests/PlaygroundStream.test.ts` | Live SSE E2E test verifying plane selector routing (`@private` / `@tier:tee` / `@moa`), plane badge rendering, and working navigation from `/playground` → `/mesh/api` (`oa_live_...` mint/copy). |
| **`SWUI-04`** · [`#14670`](https://github.com/OpenAgentsInc/openagents/issues/14670)<br>*Sleek `1080px` Public `/swarm` Showcase & Top-Nav Promotion* | Add `Playground` & `Swarm` to `lander.json` / `site-chrome.ts`; upgrade unauthenticated `/swarm` (`/mesh`) to the `1080px` `LandingHeader` + dual-mode `4-Plane SplineGraph` / `PirateFaceSwarmPyramid` hero + 4-card `BentoGrid` mosaic + searchable BEP 52 catalog; add BEP 52 `btmh` + live seeder count + `"Seed on Desktop"` to `/models/:slug`. | `apps/web/src/client/content/{lander,models}.json`, `packages/shared/src/site-chrome.ts`, `apps/web/src/client/pages/{ModelsPage,ModelDetailPage,MeshPage}.ts` | `pnpm --dir apps/web shots` at `1440x900` & `390x844` + visual screenshot audit of `/`, `/models/qwen4-35b-a3b`, and logged-out `/swarm`. |
| **`SWUI-05`** · [`#14671`](https://github.com/OpenAgentsInc/openagents/issues/14671)<br>*Unify Web/Desktop PirateFace Swarm & Forge → PirateFace Loop* | Merge split `activeView === "swarm"` / `"mesh"` in `mainShellView.ts` so Web & Mobile users get live `PirateFaceSwarmPyramid` + `PirateFaceSearchSheet` + remote `Seed`/`Pause`/`Resume` over `DesktopHostHub` (zero `"No desktops"` dead end!), plus 1-click `Publish to PirateFace` & `Test in Playground` (`?model=ckpt:<id>`) on completed `Forge` jobs. | `apps/web/src/client/app/views/{mainShellView,swarmReadOnlyView,swarmClientView}.ts`, `apps/web/src/client/slices/MeshSlice.ts`, `docs/design/screens/{mesh.md,screen-paths.json}` | Live browser E2E (`SwarmReadOnlyMonitor.play.test.ts`, `MeshWorkspaceClient.test.ts`) + `pnpm --dir apps/web check:ui` + `pnpm --dir apps/web verify` + `pnpm --dir apps/web shots` visual review. |
| **`SWUI-06`** · [`#14672`](https://github.com/OpenAgentsInc/openagents/issues/14672)<br>*Desktop Electron & Production `openagents.com` Verification* | Package `apps/desktop/build.sh` to verify local `openagents-swarm` `:6970` + `PlatformConsoleShell` parity inside Electron, bump `vendor/openagents` in `openagents.com`, and verify live `https://openagents.com/swarm` & `/playground`. | `apps/desktop/`, `docs/pirateface-integration.md`, `docs/gputopia/README.md` | Real Electron smoke (`swarmSmokeE2E.ts`) + live headless `--keep` screenshots on `openagents.com` confirming `0` console/5xx errors and strict USD-only v1 UI. |

---

## 7. Parallelism Note: How `SWUI-01..06` Run Alongside `Waves R1–R5`

Because `SWUI-01..06` touch UI/showcase components (`packages/ui/`), client pages (`apps/web/src/client/`), and PirateFace catalog read proxies—and require **zero** GPU/TPU hardware locks and **zero** Convex schema migrations—they can run **in parallel as a dedicated Web UI lane** alongside `Waves R1–R5` with one simple sequencing rule:
- Start **`SWUI-02` + `SWUI-03` + `SWUI-04`** (`packages/ui/` + `PlaygroundPage` + `ModelsPage` + `SiteChrome`) **immediately**, even while Wave R1 (`R1-L1..L5`) is in flight (`0%` file overlap with `R1-L1..L5`!).
- Land **`SWUI-01` + `SWUI-05`** (`MeshService.ts` + `meshRoutes.ts`) right after Wave R1 Lane `R1-L3` (`OO-17`, which also edits `MeshService.ts`) merges to `origin/main`.
