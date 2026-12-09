# OpenAgents: One Composable General Agent Across `Local` (Agent Q) and `Cloud` (Routed Collective)

- **Date:** 2026-12-08
- **Status:** Canonical Product & Architecture Specification (Owner Decision, 2026-12-08)
- **Lineage:** Synthesizes [Episode 289 (`docs/transcripts/289.md`)](../transcripts/289.md) (*OpenAgents: composable general agent, System One routing, test-time capabilities*), [Episode 242 (`docs/transcripts/242.md`)](../transcripts/242.md) (*Collective Intelligence — retired name `Khala`, now realized as OpenAgents Cloud*), [One Router (`docs/router/README.md`)](../router/README.md), [Agent Q (`docs/agent-q/MASTER_SPEC.md`)](../agent-q/MASTER_SPEC.md), [OpenAgents Pro (`docs/pro/README.md`)](../pro/README.md), [Local vs. Pro Two-Track Audit (`docs/audits/2026-12-07-local-vs-pro-two-track-architecture-audit.md`)](../audits/2026-12-07-local-vs-pro-two-track-architecture-audit.md), and [DSPy + Jev / System One Plan (`docs/research/dspy-jev/README.md`)](../research/dspy-jev/README.md).
- **Scope:** All user-facing surfaces (`apps/desktop/`, `apps/web/`, `apps/ios/`, `apps/android/`, `apps/cli/`, `@OpenAgents` in Slack), `packages/{shared,ui,agent,voice,effect-acp}/`, `runtime/agent/`, `vendor/psionic/`, `protocols/proto/`.

---

## 1. The Product Decision: You Talk to `OpenAgents`

In OpenAgents, **the user does not pick between a zoo of models, harnesses, reasoning levels, or siloed vertical agents.** Across Desktop, Web (`openagents.com`), iOS, Android, CLI, Slack (`@OpenAgents`), and the `/v1` API, **you talk to one composable general agent: `OpenAgents`.**

There is one clean execution switch: **`Local` | `Cloud`**.

| Mode | What You Are Talking To | Engine & Execution Substrate | Billing & Egress Contract |
| :--- | :--- | :--- | :--- |
| **`OpenAgents · Local`** | **OpenAgents** running on your own hardware (**Agent Q**). | **Agent Q (`Q`)**: local-first `Qwen4-35B-A3B` / `Q-Inkling` / `Olmicro` on **Psionic**, Class-E `exec-vm-v1` exact cores, Fast-Path `R0–R2` (`< 15 ms`), `QSymbolicStateLedger`, local SQLite/filesystem, local Cohere Transcribe 2 Nano ASR, Tailscale / `@coax/p2p` Split Inference to your own GPUs, and optional BYO local delegates (`agy` / `claude`). | **`$0.00` always.** Zero OpenAgents account required. Fail-closed offline-capable via `#authority mode-authority.coax` (no silent cloud egress, no Convex WS, no metered API calls). |
| **`OpenAgents · Cloud`** | **OpenAgents** running through the **Routed Cloud Collective** (Episode 289 + Episode 242). | **One Router** (System One / Jev decision model: `gemini-decision-1` → `elephant-1` → `mammoth-1` + ReAnchor-calibrated thresholds + `#authority` policy walls) dispatching across frontier models, `world.cloud-boat` sandboxes, Pro primitives (Projects, Memory, Work Graph, MCP Apps, Vaults, `@OpenAgents` Slack, Company-Aligned Operators), steerable long-running workflows, confidential cloud GPUs, and enrolled self-hosted **Agent Q** / Pylon hosts. | **Pay-as-you-go USD credits (`costUsdMicros`)** in v1.0 UI (strictly `$` USD; zero Bitcoin/sats/Wallet UI in v1.0). Enrolled local Agent Q compute runs at `$0.00` compute cost. |

> **Key Naming Rule:**
> - **User-facing agent identity everywhere:** **`OpenAgents`** (with inline **`Local` | `Cloud`** switch).
> - **Internal/local engine name:** **`Agent Q`** (`Q`) is our flagship **local** agent powering `OpenAgents · Local` (and enrolled self-hosted machines).
> - **Retired name:** **`Khala`** (Episode 242) is retired as a product brand; its core architecture—a single OpenAI/Managed-Agents-compatible routed collective of composable plugins, long-running steerable agents, open compute/verification, confidential nodes, and independently optimizable typed programs—lives directly inside **`OpenAgents · Cloud`**.

---

## 2. Unified Architecture Diagram

```mermaid
flowchart TB
  User["User / Team / SDK\n(Desktop · Web · iOS · Android · CLI · Slack · /v1 API)"]
  Switch["Single Identity: OpenAgents\nInline Switch: Local | Cloud\n(#authority mode-authority.coax)"]

  User --> Switch

  subgraph Local["OpenAgents · Local ($0.00 · Agent Q)"]
    direction TB
    L_FP["Fast-Path R0-R2 (<15ms)\n#authority q_fastpath.coax + Olmicro/Q-Inkling"]
    L_Q["Agent Q Core (Psionic)\nQwen4-35B-A3B + QSymbolicStateLedger + Class-E Cores"]
    L_EXEC["Local World & Personal Mesh\nworld.local-host · Micro-VM · Docker /tbench\nTailscale / @coax/p2p Split GPU · Optional BYO agy/claude"]
    L_FP --> L_Q --> L_EXEC
  end

  subgraph Cloud["OpenAgents · Cloud (Routed Collective · Ep. 289 + Ep. 242)"]
    direction TB
    C_RTR["One Router (Zero Model/Effort Pickers)\nSystem One / Jev (gemini-decision-1 / elephant-1 / mammoth-1)\n+ ReAnchor Thresholds + #authority route-policy.coax"]
    C_CAP["Composable Capability Graph\nKnowledge RAG · Coder · Plugins & Test-Time Capabilities\nPro Primitives (Projects, Memory, Work, MCP Apps, Vaults)\nCompany-Aligned Operators & @OpenAgents Slack"]
    C_EXEC["Routed Execution Substrate\nFrontier LLMs · world.cloud-boat · Confidential Cloud GPUs\nLong-Running Steerable Workflows · Enrolled Agent Q / Pylon Hosts"]
    C_OPT["Compounding Improvement Loop\nTyped Signatures + ReAnchor Calibration\nRSI-as-a-Service (L-A -> L-F) + Ch 274 Quarantine"]
    C_RTR --> C_CAP --> C_EXEC
    C_EXEC -. "recorded traces & outcomes" .-> C_OPT
    C_OPT -. "calibrated settings / skills / code / LoRAs" .-> C_RTR
  end

  Switch -->|"Local"| Local
  Switch -->|"Cloud"| Cloud
  Local <-->|"Explicit Escalation / Opt-In Selective Sync\n(never silent)"| Cloud
  C_EXEC -. "Enrolled Machine Dispatch\n(DescribeStation + world.remote-host)" .-> L_EXEC
```

---

## 3. How `OpenAgents · Cloud` Realizes Episode 289 + Episode 242

### 3.1 Episode 289: One Composable General Agent Behind System One Routing
- **Everything behind one agent:** Knowledge base, Coder/repos, subagents, plugins, evals, projects, and operational tools sit behind `OpenAgents`. You never manually switch apps or pick models/effort.
- **System One / Jev routing (`docs/router/README.md`):** Every incoming turn is mapped to routes (`station`, `engine`, `difficulty`, `effort`, `capability`, `continue`) in a single zero-output-token pass (`gemini-decision-1` → local `elephant-1` → `mammoth-1`) gated by `#authority` policy (`route-policy.coax`, `availability.coax`).
- **Test-time capabilities (contra test-time compute):** When you ask `OpenAgents` to do something it lacks a plugin for (e.g., *"Turn my meeting notes into Linear tickets"*), it offers to draft the capability as a typed plugin + eval suite, runs the evals live, and—once verified under Ch 274 quarantine—registers it into the shared capability graph.

### 3.2 Episode 242 (Formerly *Khala*): Routed Collective Intelligence That Compounds
- **Standard API front door:** `openagents.com/api` (`/v1/chat/completions`, `/v1/messages`, `/v1/responses`, `/v1/sessions` Managed Agents parity) exposes `OpenAgents` as a single model/agent endpoint—no caller needs to hardcode frontier model IDs.
- **Steerable long-running execution:** A single turn can resolve in `< 1 s` (fast route / System One decision) or spawn a 15-minute multi-agent software build or research run with live streaming events, mid-run steering (`< 5 ms` abort/redirect), and `Interaction` approval cards.
- **Open, heterogeneous execution pool:** The Cloud Router can dispatch to hosted frontier models, ephemeral `world.cloud-boat` sandboxes, confidential cloud GPUs (`TDX`/`SEV-SNP` + `--zdr` RAM-only for sensitive legal/enterprise workflows), or your own enrolled **Agent Q** / Pylon nodes (`DescribeStation` reporting disk, RAM, load, running agents, and logged-in accounts).
- **Compounds instead of depreciating:** Static pre-trained checkpoints depreciate the day a newer model ships. Because `OpenAgents` separates **typed task signatures** from **implementations** (`docs/research/dspy-jev/README.md`), new models slot behind the router immediately while ReAnchor threshold calibration and RSI-as-a-Service (`L-A -> L-F`) continuously improve routing, tools, code, and sovereign LoRAs against verified outcomes.

---

## 4. How `Local` (Agent Q) and `Cloud` (OpenAgents) Work Together

### 4.1 UX & Surface Contract (Darklit Minimalism, `DESIGN-BIBLE.md:230`)
- **Zero login gate on Desktop boot:** Desktop boots directly into `OpenAgents · Local` (Agent Q, `$0.00`, `#000000` quiet floor).
- **No model / harness / effort pickers by default:** Users see **`OpenAgents`** with a crisp 2-word inline switcher **`Local | Cloud`** in the composer/header (not a heavy global mode banner).
  - In **`Local`**, the subtle status line shows what Agent Q is doing locally (e.g. `Local · Agent Q · $0.00`, or `Local · Instant · 1ms · $0.00` on Fast-Path).
  - In **`Cloud`**, the subtle status line shows what the router picked transparently *after* routing (e.g. `Cloud · Routed -> Coder / Mac Studio`, or `Cloud · $0.02`), obeying `docs/router/README.md` (*"One router decides what handles it, and the product shows what it chose"*).
  - Power-user rules (connected accounts, machine rules like *"keep this Mac clear"*, spend caps, or explicit `/agy` / `/claude` / `/tbench` slash commands) remain available as constraints/overrides, never mandatory upfront pickers.

### 4.2 Crossing the `Local <-> Cloud` Boundary (Fail-Closed & Explicit)
1. **Default isolation (`#authority mode-authority.coax`):**
   - `OA_MODE_LOCAL`: Zero cloud inference, zero Convex sync, zero metered spend. Only loopback, user's own Tailnet / `@coax/p2p` mesh, and explicit user-initiated BYO delegates.
   - `OA_MODE_CLOUD`: Authenticated WorkOS session + USD credit ledger (`#authority usd-credit-policy.coax`) + One Router + Convex real-time sync + Pro primitives.
2. **Thread-level switching:** A user can flip a conversation from `Local` -> `Cloud` (explicitly confirming selective context upload of the thread/ledger) to bring in Cloud routing, frontier synthesis, or multiplayer Slack/Pro sharing—or flip `Cloud` -> `Local` to continue offline on Agent Q.
3. **Cloud -> Enrolled Local dispatch:** When in `Cloud` mode, One Router can route repo-local or Mac-only tasks (e.g., iOS builds, local git repos, `$0.00` enrolled RTX 4080/M5 Max GPUs) directly to the user's enrolled **Agent Q** host via `world.remote-host` / `Split Inference`, keeping sensitive files on the machine while preserving unified Cloud orchestration.
4. **Local -> Cloud escalation (opt-in):** When in `Local` mode with a connected Cloud account and explicit escalation enabled, Agent Q's calibrated confidence cascade (`docs/research/dspy-jev/README.md` P2) can offer or trigger Cloud escalation when expected total loss $\mathcal{L}(\pi_{\text{cloud}}) < \mathcal{L}(\pi_{\text{local}})$ under `#authority q_auth_delegate_gate`.

### 4.3 Shared Decision & Optimization Backbone (`DSPy + Jev / System One`)
Both tracks share the exact same **Four-Kind Step Algebra** (`Operation` | `Judgment` | `Session` | `Controller`) and **System One + ReAnchor** decision plane:
- **In `Local`:** `Olmicro-275M-Agentic-CPT` / `Q-Inkling` / local `elephant-1` (`$0.00`) run Fast-Path R2 judgment, Step-0 evidence curation, and escalation gating.
- **In `Cloud`:** `gemini-decision-1` → `elephant-1` → `mammoth-1` run One Router (`station` / `engine` / `capability` / `effort`), `@OpenAgents` Slack ambient wake gating, `S2` Action Review, and verifier cascades.
- **Shared offline calibration:** Separated `decision` settings + native ReAnchor 5-fold group-CV fitting (`docs/research/dspy-jev/README.md` §4A) calibrate thresholds on recorded traces for both Local and Cloud at `$0.00` API cost.

---

## 5. Phased Implementation Plan

| Phase | Deliverable | Key Seams |
| :--- | :--- | :--- |
| **U1 — Mode Contract & Composer Switch** | Add canonical `OA_MODE_LOCAL \| OA_MODE_CLOUD` (`#authority mode-authority.coax` + `openagents.mode.state.v1`), boot Desktop directly into `OpenAgents · Local` (Agent Q), and expose the crisp inline **`Local \| Cloud`** switch in `@effect/ui` Composer (hiding model/effort pickers by default behind `OpenAgents`). | `runtime/agent/mode-authority.coax`, `packages/shared/`, `packages/ui/`, `apps/desktop/` |
| **U2 — Wire One Router into `OpenAgents · Cloud`** | Connect `OpenAgents · Cloud` turns to `runtime/agent/engine/route.coax` (`gemini-decision-1` → `elephant-1` → `mammoth-1`), add `DescribeStation` facts (disk, RAM, load, active agents, account capacity) from enrolled `openagents-host` machines, and surface transparent post-route telemetry (`Cloud · Routed -> ...`). | `runtime/agent/engine/route.coax`, `runtime/agent/router/`, `apps/daemon/`, `apps/web/` |
| **U3 — Calibrated Thresholds & Seamless Handoff** | Port separated `decision` settings + native ReAnchor 5-fold CV fitter (`docs/research/dspy-jev/README.md` §4A) to replace static `0.5` / `0.78` / `9200 bps` guesses across One Router, Fast-Path R2, Slack triage, and Local↔Cloud escalation; wire explicit `Local -> Cloud` selective thread/project promotion. | `@coax/systemone/decision.coax`, `runtime/agent/reanchor.coax`, `runtime/convex-sync/` |
| **U4 — 289 Routes & Test-Time Capabilities** | Expand One Router beyond coding-agent delegation to full Episode 289 capability routes (Knowledge Base, Pro Projects/Work/MCP Apps, Operators, Plugins) plus the interactive *"missing capability -> draft plugin + evals -> Ch 274 promote"* loop and `/v1` `model: "openagents"` API endpoint. | `apps/web/`, `packages/agent/`, `docs/rsi/MASTER_SPEC.md`, `docs/pro/` |
