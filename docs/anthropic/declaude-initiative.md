# The "Declaude" Initiative: Drop-In Replacements for the Anthropic Stack

- **Date:** `2026-12-28`
- **Status:** Canonical Go-To-Market & Migration Architecture Proposal (Master Plan Pillar 6 Wedge)
- **Companion Dossier & Master Plan Links:**
  - [The Case Against Anthropic](./the-case-against-anthropic.md) · [Frontier Ledger](./frontier-ledger.md) · [Transcript Index](./transcript-index.md)
  - [Opus 5.6 Pretraining Safeguards Empirical Audit (`3,459` probes)](./2026-12-21-opus-5-6-pretraining-safeguards-results.md) · [Psionic Pretraining Textbook Response](./2026-12-21-psionic-pretraining-handbook-response.md)
  - [The OpenAgents Master Plan — Pillar 6: GTM, Network Effects & Long Horizon](../master-plan/07-gtm-network-effects-and-long-horizon.md) ([Master Plan Index](../master-plan/README.md))
  - Historical wire-surface & Projects import provenance: `git show 7984006e59:docs/anthropic/api.md` & `git show 7984006e59:docs/anthropic/implementation-plan.md`

---

## 1. Thesis: Turn Institutional Risk Into a 60-Second Drop-In Wedge

Critique alone does not move engineering organizations; **zero-friction drop-in replacements** do.

The primary public records compiled in [`docs/anthropic/`](./README.md) document why startups, ML labs, and enterprises already want an exit ramp from Anthropic's closed stack:

1. **Unilateral Operational Risk ("Breaking Userspace"):** Overnight zero-notice cutoffs of third-party OAuth workflows (*Ep. 204–205*), **11.4 million banned accounts** in Jan–June 2026 ([`frontier-ledger.md`](./frontier-ledger.md) §6), and overbroad *"competing products"* Consumer (§3.2) / Commercial (§D.4) terms.
2. **Mid-Stream Research & Systems Censorship:** Our `3,459`-probe live audit ([`2026-12-21-opus-5-6-pretraining-safeguards-results.md`](./2026-12-21-opus-5-6-pretraining-safeguards-results.md)) proved `Opus 5.6` blocks **`92%–100%`** of five foundational AI research domains (`174` mid-stream kills, zero small-model exemption even at `1M` params, spilling into GPU kernels, distributed training, mechanistic interpretability, and `10/10` protein-LM `bio` refusals) — while exempting Anthropic's own internal models.
3. **Runaway Enterprise Spend & `$0` Ecosystem Return:** Anthropic's Form S-1/A (`p. 199`) discloses **20×** enterprise spend among top-5% Claude Code users driven by uncompacted frontier token burn, alongside **`$0`** revenue sharing for third-party tool/plugin authors.
4. **Governance, Runtime & Lock-In Concentration:** `50.1%` single-share founder voting control (`424B4`), vertical expansion into customers' own application surfaces, and runtime capture via Anthropic-acquired **Bun** (`Codeblog Corp.`).

**The Declaude Initiative** turns every one of those pain points into a concrete **demand, distribution, and enterprise GTM wedge**: give developers and businesses **drop-in replacements across every layer of the Anthropic stack** — routing existing SDKs, Claude Code repos, Claude Projects, skills, and managed agent workflows cleanly onto **Psionic Code (`Zeratul`)**, **local `Psionic` open weights**, **OpenAgents Cloud (`https://openagents.com/api/v1`)**, and **`Effuse` + `Coalesce`**.

> [!IMPORTANT]
> **Strict Clean-Room & Policy Boundary (`AGENTS.md`):** Declaude is a **strictly one-way exit ramp OFF Anthropic**. It does **not** relax our repository rule banning Anthropic models, agents, crawlers, or Anthropic-authored code. OpenAgents accepts incoming Anthropic-shaped client payloads (`POST /v1/messages`), repo files (`CLAUDE.md`, `.claude/*`), and user data exports **solely at the compatibility/import boundary** to execute them on **Psionic local models (`PQ4A`, `Zealot`, `Dragoon`, `Tassadar`)** and **OpenAgents Cloud (`google/gemini-4-{neon,carbon,helium}` via `https://openagents.com/api/v1`)**.

---

## 2. Full 7-Layer Drop-In Replacement Matrix

Anthropic's lock-in spans far beyond a single chat completion endpoint (`7984006e59:docs/anthropic/api.md` mapped 14 API families across `https://api.anthropic.com`). OpenAgents replaces every layer cleanly:

| # | Anthropic Stack Layer | Drop-In OpenAgents Replacement (**Declaude**) | Customer Migration Path |
| :-: | :--- | :--- | :--- |
| **1** | **Messages & Inference API** (`POST /v1/messages`, `/count_tokens`, `/batches`, `/models`) | **OpenAgents Anthropic-Wire Compatibility Adapter** on `https://openagents.com/api/anthropic` (and local `PsionicDaemonServer` loopback) translating Messages SSE/tools/thinking directly to **`psionic/zeratul`**, **`local/pq4a`**, **`--zdr` Confidential TEE**, or **`google/gemini-4-{neon,carbon,helium}`** via OpenAgents API | **1-line env swap:** change `ANTHROPIC_BASE_URL` + `ANTHROPIC_API_KEY` (OpenAgents PAT) in existing TypeScript, Python, or Go SDKs — zero code rewrite |
| **2** | **Coding Harness** (`Claude Code` CLI, IDE, Desktop, Web, Mobile) | **OpenAgents & Psionic Code (`psi`)** across the consolidated surface lineup (`apps/desktop` OpenAgents Desktop Electron + StyleX consuming Psionic Code headless/ACP, `apps/mobile` Nitro UI `0.6.1`, `apps/psionic-code` TUI & headless/daemon/ACP, `apps/web` 100% Vercel web & backend, and `apps/storybook` StyleX UI workbench) with **`/agent zeratul`** (`15–20%+` `$0` local turns, `40–65%` lower published GA cost, `0` `frontier_llm` censorship) | **Zero-breakage repo adoption:** reads `AGENTS.md` + `CLAUDE.md` fallback, `.claude/agents/` & `.claude-plugin/` (already ingested in `apps/psionic-code/src/agents/customProfiles.ts`), `.claude/rules/`, `SKILL.md`, and `.mcp.json` |
| **3** | **Claude Projects, Knowledge & Chat Exports** (`projects.json`, `conversations.json`, `/v1/files`) | **Effuse + Coalesce Projects, Indexed Knowledge & `OA3E v3` Sync (`#15140` `EC-M2b`/`M2d`)** + **`psi declaude import`** preview-first export importer writing `ATIF-v2.0` portable transcripts & SigV4 `storage_blobs` (`EC-M1`) | Upload Claude export ZIP → inspect preview → import into owned PostgreSQL 17 (`khala-sync-pg`) or self-hosted `node:sqlite` with post-quantum E2EE |
| **4** | **Managed Agents, Sessions, Environments & Vaults** (`/v1/agents`, `/v1/sessions`, `/v1/environments`, vaults) | **Scale-to-Zero Cloud Agents (`#15124`, `RFC 8693` passes)** + **`Fenix × Tassadar` (`FTE-v1.1` `<1 ms` `cowfs` + `/dev/tassadar`)** + open `Dockerfile.sandbox` + **`LastHopCredentialProxy`** + Effuse Encrypted Vaults (`EC-M2d`) | Same persistent agent + sandbox + secret-isolation semantics, 100% open source and self-hostable |
| **5** | **Skills & Plugin Ecosystem** (`/v1/skills`, MCP) | **Open `SKILL.md` + `FenixNS` Plugin Sandbox (`#15125`) + `/api/v1/tools/*` Managed Tool Gateway (`#15124`)** with live **`70/20/10` Bitcoin royalties** | Existing MCP servers & skills run unchanged; authors earn `70%` royalties instead of `$0` |
| **6** | **Organizations, Admin, Analytics & Compliance** (`/v1/organizations/...`, usage/cost, ZDR) | **Effuse Teams & Workspaces (`EC-M2a`)**, Enterprise `GET /api/v1/policy/self` (`#15124`), **Zero Per-Seat Tax (`#15123`)**, SQL `daily_credit_rollups` analytics (`EC-M2d`), **`--zdr` Confidential H100/Blackwell GPU TEEs**, and `OA3E v3` / CMEK | Predictable USD credit tiers (`$0/$20/$100/$200` / PAYG / Enterprise) + hardware-attested Zero Data Retention |
| **7** | **Runtime & Supply Chain** (Anthropic-owned **Bun** + closed SDKs) | **Node `>= 24` + pnpm + Effect `4.2.0` + Pure Coax / Psionic** (`MITNC-1.0` / `MIT`, Node `>= 24` for production servers & Effuse, `bun` strictly limited to build-time single-file CLI bundling for `apps/psionic-code`, zero Anthropic SDKs) | Full source inspectability, self-hosting, and zero single-vendor runtime leverage |

---

## 3. Phased Engineering Roadmap (`DC-1` → `DC-4`)

Declaude layers cleanly on top of our active epics (`#15128` and `#15140`) without slowing either down:

```mermaid
flowchart LR
    DC1["DC-1: Repo & CLI Declaude<br/>psi declaude audit | migrate<br/>CLAUDE.md · .claude/* · .mcp.json · SKILL.md"]
    DC2["DC-2: Drop-In /v1/messages Wire Adapter<br/>1-Line ANTHROPIC_BASE_URL Swap<br/>SSE · Tools · Thinking · count_tokens · Model Map"]
    DC3["DC-3: Claude Export & Files Importer<br/>Preview-First Projects/Chats -> Effuse PG17<br/>ATIF-v2.0 + OA3E v3 E2EE + /v1/files + /batches"]
    DC4["DC-4: Enterprise Managed Agents & Proof Reports<br/>/v1/agents · /sessions · /environments · /organizations<br/>psi declaude verify (GA Cost + Latency + 0-Refusal Receipt)"]

    DC1 --> DC2 --> DC3 --> DC4
```

### Phase `DC-1` — Drop-In Repo & Coding-Harness Migration (`psi declaude`)
- **`psi declaude audit`:** Scans a business repository and prints a crisp migration readiness report covering `CLAUDE.md` files, `.claude/agents/`, `.claude/rules/`, `.claude/commands/`, `.claude/settings.json` hooks/permissions, `.mcp.json`, and `SKILL.md` directories — flagging any Claude-specific hook assumptions.
- **`psi declaude migrate`:** Generates clean `AGENTS.md` / Psionic Code config alongside existing files (or runs natively via zero-config fallback) so teams can test `psi --agent zeratul` in parallel on day 1 with zero repo disruption.

### Phase `DC-2` — Drop-In `/v1/messages` Wire Compatibility (The 60-Second API Swap)
- Expose an opt-in **Anthropic Messages wire adapter** on OpenAgents Cloud (`https://openagents.com/api/anthropic/v1/messages`) and local `PsionicDaemonServer` (`http://127.0.0.1:<port>/api/anthropic/v1/messages`):
  - Endpoints: `POST /v1/messages` (streaming SSE `message_start` / `content_block_delta` / `tool_use` / `thinking` / `message_stop` + non-streaming), `POST /v1/messages/count_tokens`, `GET /v1/models`.
  - **Deterministic Model-Alias Routing:** Maps incoming legacy model strings (`claude-opus-*` → `google/gemini-4-carbon` or `psionic/zeratul-deep`, `claude-sonnet-*` → `psionic/zeratul` or `google/gemini-4-neon`, `claude-haiku-*` → `local/pq4a` or `google/gemini-helium`), strictly routed through `https://openagents.com/api/v1` or local `Psionic` — **never** forwarding upstream to Anthropic.
  - **Zero Mid-Stream `frontier_llm` Kills:** ML researchers, kernel engineers, and bio/protein teams get zero surprise mid-stream refusals.

### Phase `DC-3` — Migration-First Claude Projects, Conversations & Files Importer (On Effuse `#15140`)
- Modernize the Nov 2026 migration-first import blueprint (`7984006e59:docs/anthropic/implementation-plan.md`) directly onto **Effuse (`khala-sync-pg` PG17 + SigV4 `storage_blobs`)**:
  - One isolated parser at the import boundary (`projects.json`, `conversations.json`, attachments) with a mandatory **Import Preview** before writing.
  - Preserves revisioned project instructions, indexed knowledge collections, and `ATIF-v2.0` conversation history under `OA3E v3` E2EE, plus drop-in `/v1/files` and asynchronous `/v1/messages/batches` endpoints.

### Phase `DC-4` — Enterprise Managed Agents, Admin Analytics & Before/After Verification
- Wire compatibility adapters from `/v1/agents`, `/v1/sessions`, `/v1/environments`, and `/v1/organizations/analytics/{usage,cost}` straight onto OpenAgents' native Scale-to-Zero Cloud Agents (`#15124`), `Fenix × Tassadar` / `Dockerfile.sandbox`, and Effuse SQL `daily_credit_rollups` (`EC-M2d`).
- **`psi declaude verify`:** Runs a customer's own anonymized repo tasks or eval suite head-to-head and produces a signed, CFO-ready receipt comparing **Accuracy**, **Wall-Clock Speed**, **Refusal Rate (`0%` `frontier_llm` blocks)**, and **Spend priced strictly at published vendor GA On-Demand list rates**.

---

## 4. Go-To-Market Playbook: Winning Businesses Off Anthropic

1. **`openagents.com/declaude` ("Declaude in 60 Seconds"):** Interactive landing page showing the 1-line `ANTHROPIC_BASE_URL` swap, the `psi declaude audit` CLI flow, live side-by-side `Zeratul` vs. standalone frontier GA cost savings, and the empirical `3,459`-probe Opus 5.6 censorship map.
2. **Three High-Urgency Initial Buyer Segments:**
   - **AI/ML & Systems Engineering Teams** directly hit by `Opus 5.6`'s `92%–100%` pretraining/GPU-kernel/protein-LM blocks (already our natural audience via *Psionic: ML From Scratch* & *Pretraining Uncensored*).
   - **High-Spend Engineering Orgs (`>$5K–$100K/mo` on Claude Code)** experiencing S-1/A's **20×** top-5% token burn — offered zero per-seat tax (`#15123`), `40–65%` hybrid `Zeratul` GA cost cuts, and `$0` local Apple Silicon / workstation offload (`Saved $X.XX` telemetry).
   - **Privacy- & Sovereignty-Sensitive Enterprises** requiring hardware-attested `--zdr` Confidential GPU TEEs, `OA3E v3` post-quantum E2EE, self-hosting (`Effuse` + `node:sqlite`/PG17), and zero risk of overnight OAuth or regional cutoffs.
3. **White-Glove Migration Concierge + Open Source Pull:** Free migration audits for teams replacing `Claude Code` or `/v1/messages` in production, paired with open-source `70/20/10` plugin incentives so former Claude MCP/skill builders actively pull their users onto OpenAgents.
