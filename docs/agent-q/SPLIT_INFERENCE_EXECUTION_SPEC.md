# Agent Q Split Inference & Tool Execution Specification

**Date:** 2026-12-06  
**Status:** Architecture & Implementation Specification (`v1.0`, targeting `v1.0.0-rc12+`)  
**Baseline:** `origin/main` @ `5d46598ea6`  
**Scope:** Decoupling **where Agent Q runs inference** (`QLlmRoute` — e.g., a Tailscale-connected Linux CUDA box running `psionic-qwen4-serve`) from **where Agent Q executes tools** (`QExecutionWorld` — e.g., the user's current local repo on macOS, or any other connected computer, Cowork micro-VM, or `/tbench` container), across OpenAgents Desktop (`apps/desktop/`), Web (`apps/web/`), Mobile (`apps/ios/`, `apps/android/`), CLI (`oa-desktop agent-q`), SDK (`AgentQClient`), and resident daemon (`apps/daemon/host.coax` / `openagents-host`).

**Companion Specifications:**
- [`MASTER_SPEC.md`](MASTER_SPEC.md) — Agent Q 5-layer full-stack architecture, three-role capability seams (`QLlmRoute` ⊥ `QExecutionWorld`), `#authority` policy wall, and Effect v4 / Coax boundary
- [`PROGRAMMATIC_CONTROL.md`](PROGRAMMATIC_CONTROL.md) — Two-way Desktop UI ↔ Programmatic Control (`AgentQClient`, `oa-desktop agent-q`, `/v1/*`, `/mcp/openagents`) and `/tbench` container tool routing
- [`symbolic-reasoning-lessons.md`](symbolic-reasoning-lessons.md) — Epoch-Compiled Context (`QSymbolicStateLedger`), Step-0 probes, and Contract 1–8 physics
- [`protocols/nostr/nips/openagents/NIP-HOST.md`](../../protocols/nostr/nips/openagents/NIP-HOST.md) — Host identity, device grants, revocation epochs, and tailnet admission
- [`docs/desktop/2026-12-04-qwen4-psionic-acceleration-spec.md`](../desktop/2026-12-04-qwen4-psionic-acceleration-spec.md) — Psionic `psionic-qwen4-serve` HTTP endpoints, `Snapshot A`/`B`, `/v1/workspace-context`, MTP, and CUDA/Metal serving physics

> **Honesty & verification discipline (`AGENTS.md`):** Nothing in this specification is marked shipped until verified end-to-end on real hardware. Section 1 explicitly separates **what exists on `origin/main` today** from **what Waves S0–S5 build and verify**.

---

## Table of Contents

1. [Motivation, Topologies & Current Codebase Gap Audit](#1-motivation-topologies--current-codebase-gap-audit)
2. [Core Abstraction: Orthogonal `(InferenceTarget, ExecutionTarget)` Binding](#2-core-abstraction-orthogonal-inferencetarget-executiontarget-binding)
3. [Architecture & Dataflow Across Split Planes](#3-architecture--dataflow-across-split-planes)
4. [Remote Inference Host Architecture (`openagents-host` + Linux CUDA `psionic-qwen4-serve`)](#4-remote-inference-host-architecture-openagents-host--linux-cuda-psionic-qwen4-serve)
5. [Discovery, Transport, Identity & `#authority` Security Model](#5-discovery-transport-identity--authority-security-model)
6. [Streaming Inference Plane (`QLlmRoute` & `agentQProviderPlugin.ts` Refactor)](#6-streaming-inference-plane-qllmroute--agentqproviderplugints-refactor)
7. [Tool Execution Plane (`QExecutionWorld` & `world.remote-host`)](#7-tool-execution-plane-qexecutionworld--worldremote-host)
8. [Preserving Full-Stack Co-Design Physics Across the Split](#8-preserving-full-stack-co-design-physics-across-the-split)
9. [Wire Contracts & Registry Additions (`protocols/proto/`)](#9-wire-contracts--registry-additions-protocolsproto)
10. [User Experience Across Desktop, Web, Mobile, CLI, SDK & MCP](#10-user-experience-across-desktop-web-mobile-cli-sdk--mcp)
11. [Failure Modes, Resilience & Invariants Matrix](#11-failure-modes-resilience--invariants-matrix)
12. [Phased Implementation Roadmap (Waves S0–S5) & Verification Gates](#12-phased-implementation-roadmap-waves-s0s5--verification-gates)

---

## 1. Motivation, Topologies & Current Codebase Gap Audit

### 1.1 The Headline User Workflow

When talking to **Agent Q**, inference silicon and working repositories frequently live on different machines:

- Your **current repo** is checked out locally on a thin laptop (for example, a MacBook Air or M-series MacBook at `/Users/you/work/openagents`, with your uncommitted edits, local editor, local git credentials, and local test fixtures).
- Your **heaviest GPU** is a Tailscale-connected Linux box at home or in the office (for example, an RTX 5090, dual-GPU workstation, Grace Blackwell `GB10`, or H100/B200 server running native CUDA `psionic-qwen4-serve` at `$0.00` marginal cost and `262K` context).
- Or conversely, your Mac Studio / M5 Max (`128 GB`) runs fast local Qwen4 inference while you want Agent Q to inspect, edit, and run tests inside a repository on a remote Linux build box or Mac mini.

Agent Q must let the user choose **where inference streams from** and **where tool calls execute** as two independent, first-class choices—with **zero repository copying**, **zero cloud relay hops on Tailscale**, **zero paid API charges (`$0.00`)**, and **full preservation of Agent Q's Phase Q1–Q7 co-design physics** (`Snapshot A`/`B`, `/v1/workspace-context` `O(1)` drafter, XML `<tool_call>` DFA, thinking cap, `<exec_call>` Class-E exact cores, `< 20 ms` mid-turn `steer`, `QSymbolicStateLedger`, and live 3D Qwen4 telemetry HUD).

### 1.2 Supported Split Topology Matrix

Because Agent Q mediates every turn through two orthogonal Effect v4 `Context.Service` seams (`QLlmRoute` and `QExecutionWorld`), **all four quadrants** emerge from a single architecture:

| Quadrant | Inference Host (`QLlmRoute`) | Execution Host (`QExecutionWorld`) | Controller (`OpenAgentsEngine`) | Headline Use Case |
| :--- | :--- | :--- | :--- | :--- |
| **Q-Local (Default)** | This computer (`local`) | This computer (`local` repo, Cowork VM, or `/tbench`) | This computer | Offline solo work on local Metal 4 / CUDA (`$0.00`) |
| **Q-Remote-Brain** *(Primary target)* | Tailscale-connected Linux GPU box (e.g., `linux-5090`, CUDA `psionic-qwen4-serve`) | **This computer** (`local`, current repo `/Users/.../repo`) | **This computer** (Desktop / CLI) | Stream fast CUDA Qwen4 tokens into Desktop while running `read`/`edit`/`write`/`shell`/`git` directly in your local repo with `0 ms` file-access overhead |
| **Q-Remote-Hands** | This computer (`local`, e.g., M5 Max `128 GB`) | Connected computer B (Linux server / Mac mini repo) | This computer | Use local Apple Silicon Qwen4 to inspect, patch, and test a repo living on a remote machine |
| **Q-Split-Fleet** | Connected computer B (Linux GPU box) | Connected computer C (build host, remote `/tbench` container, or B itself) | This computer (Desktop, CLI, Web, or Mobile) | Converse from a laptop or phone while GPU box B thinks and computer C executes tools *(optional co-located controller fast-path when `B == C`)* |

### 1.3 Ground-Truth Audit: Shipped Today (`origin/main @ 5d46598ea6`) vs. Missing Gaps

| Subsystem | Shipped Today on `origin/main` | Exact Gap Blocking Split Inference & Execution |
| :--- | :--- | :--- |
| **Capability seams (`packages/agent/src/q/seams.ts`)** | `QLlmRoute` and `QExecutionWorld` already exist as separate Effect `Context.Service` tags. | Only `world.local-host` is implemented in `seams.ts`; no `world.remote-host` provider or remote `QLlmRoute` implementation exists yet. |
| **Agent Q provider (`packages/agent/src/agentQProviderPlugin.ts` & `packages/agent/src/providers/qwen4WorkspaceContext.ts`)** | Full Q1–Q7 Qwen4 pipeline (`Snapshot A` `/v1/prefix-prewarm`, `Snapshot B` `cache_prompt` + `preserve_thinking`, `/v1/workspace-context`, `Qwen4XmlToolDfa`, `wrapResponseWithThinkingCap`, Class-E `<exec_call>`, `registerActiveStreamCanceller`). | `resolvePsionicQwen4ChatCompletionsUrl()`, `resolvePsionicQwen4PrefixPrewarmUrl()`, and `resolvePsionicQwen4WorkspaceContextUrl()` **hard-reject any host except `127.0.0.1` / `localhost`**. No auth header injection, no remote cancel RPC, and no per-session remote cache namespace header. |
| **Qwen4 server supervisor (`apps/desktop/src/main/psionic/qwen4-local.ts` & `desktopRuntime.ts`)** | Already resolves Linux `x64`/`arm64` CUDA (`psionic-qwen4-serve` + `qwen4-kernels-cuda.ptxb`) alongside macOS arm64 Metal 4 and Windows x64 CUDA, plus `/props` and `/qualify` RPC helpers (`qwen4-local-rpc.ts`). | Always spawns locally with `--host 127.0.0.1`. `createDesktopSidecarMutualExclusion()` assumes local GPU contention and will boot/stop local sidecars even when the user wants remote inference. |
| **Resident Tailscale daemon (`apps/daemon/host-tailnet.coax`, `host-fleet.coax`, `host-exec.coax`)** | `openagents-host` runs headlessly on Linux & macOS (`install-host-service.sh`), listens on Tailscale port `47109` with same-owner untagged CGNAT admission (`100.64.0.0/10` + `tailscale whois`), runs detached resumable `host-exec.coax` jobs with byte cursors (`rr_exec_*`), and heartbeats CPU/RAM/disk/GPU telemetry via `DesktopHostHub`. | No **Inference Gateway** (`host-infer.coax`) supervising `psionic-qwen4-serve` on headless Linux, no `infer` NIP-HOST right, no SSE streaming reverse-proxy over Tailscale, and no typed atomic remote filesystem tool RPCs (`FsRead`/`FsWrite`/`FsEdit`/`FsGlob`/`FsGrep`/`StepZeroProbe`). |
| **Tool routing plugins (`coworkOpenCodePlugin.ts`, `containerToolRouter.ts`)** | Proven `ctx.tool.transform` and proxy-tool interception pattern routing `shell`/`bash`/`read`/`write`/`edit`/`glob`/`grep` transparently into Cowork arm64 micro-VMs and `/tbench` Docker containers while preserving `@opencode/core` typed `Output` schemas. | No `createRemoteHostToolRouterPlugin()` bridging OpenCode tools to `openagents-host` / `DesktopHostHub` on a chosen connected computer. |
| **Connected computer schema (`packages/shared/src/desktop-host.ts` & `desktop-host-telemetry.ts`)** | `DesktopHostPresence` tracks `id`, `label`, `hostname`, `platform`, `arch`, `epoch`, `workspaceRoots`, `capabilities`, `activeGrants` (`observe`, `consult_read`, `operate`, `terminal`), `gpu`, `localRepos`, `swarmSummary`. | Missing `infer` right, structured `tailnet` reachability descriptor, and structured `inference` capability summary (installed Qwen4 variants, backend, VRAM free/total, max ctx, MTP, vision, measured tok/s, queue depth). |
| **UI, Prefs & Programmatic Control (`ModelPicker.ts`, `Composer.ts`, `storage.ts`, `programmaticControl.ts`, `oa-desktop/agent-q.ts`)** | Model picker, single `activeCwd`, web `desktopHostId` handoff, `/tbench` slash command, `AgentQClient`, `oa-desktop agent-q`, `/v1/*`, `/mcp/openagents`. | No decoupled `(inferenceHost, executionHost, executionWorkspace)` selection in Composer, `DesktopPrefs`, `/infer` & `/exec` slash commands, `AgentQClient`, CLI flags, or 3D `Qwen4TelemetryHub` remote-node banner. |

---

## 2. Core Abstraction: Orthogonal `(InferenceTarget, ExecutionTarget)` Binding

### 2.1 Shared Schema (`packages/shared/src/agent-q-routing.ts`)

Every Agent Q conversation carries an explicit, persisted **`QSplitSessionBinding`** separating the inference node from the tool execution world:

```ts
import { Schema } from "effect"

export const QInferenceTransportKind = Schema.Literals([
  "local_loopback",
  "tailscale_direct",
  "tailscale_https",
  "host_relay"
])
export type QInferenceTransportKind = typeof QInferenceTransportKind.Type

export const QSplitFailoverPolicy = Schema.Literals([
  "ask",            // Default: surface actionable reconnect / switch-to-local prompt; never silently swap
  "fail_closed",    // Hard error on disconnect (required for deterministic evals & strict GPU routing)
  "fallback_local"  // Opt-in: automatically fall back to local psionic-qwen4-serve if installed
])
export type QSplitFailoverPolicy = typeof QSplitFailoverPolicy.Type

export const QSecretEgressPolicy = Schema.Literals([
  "scrub_secrets",  // Default on split hops: mask .env / API keys / private keys via secretMasker before wire egress
  "raw_owner_only"  // Opt-in for same-owner tailnet debugging when exact token inspection is needed
])
export type QSecretEgressPolicy = typeof QSecretEgressPolicy.Type

export const QInferenceTarget = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("local"),
    variantId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("connected_host"),
    hostId: Schema.String,
    hostLabel: Schema.String,
    modelId: Schema.optional(Schema.String),      // default: "qwen4-35b-a3b"
    variantId: Schema.optional(Schema.String),
    preferredTransport: Schema.optional(QInferenceTransportKind),
    tailnetAddress: Schema.optional(Schema.String), // e.g. "100.88.14.22:47110" or "linux-5090.tailnet.ts.net"
    grantId: Schema.optional(Schema.String),
    grantEpoch: Schema.optional(Schema.Number)
  })
])
export type QInferenceTarget = typeof QInferenceTarget.Type

export const QExecutionTarget = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("local"),
    cwd: Schema.String,
    sandbox: Schema.optional(Schema.Literals(["host", "cowork_vm", "tbench_container"]))
  }),
  Schema.Struct({
    kind: Schema.Literal("connected_host"),
    hostId: Schema.String,
    hostLabel: Schema.String,
    cwd: Schema.String,                             // must resolve inside host's granted workspaceRoots
    grantId: Schema.optional(Schema.String),
    grantEpoch: Schema.optional(Schema.Number),
    sandbox: Schema.optional(Schema.Literals(["host", "tbench_container"]))
  })
])
export type QExecutionTarget = typeof QExecutionTarget.Type

export const QSplitSessionBinding = Schema.Struct({
  version: Schema.Literal(1),
  conversationId: Schema.String,
  inference: QInferenceTarget,
  execution: QExecutionTarget,
  failoverPolicy: QSplitFailoverPolicy,
  secretEgressPolicy: QSecretEgressPolicy,
  updatedAtMs: Schema.Number
})
export type QSplitSessionBinding = typeof QSplitSessionBinding.Type
```

### 2.2 Mid-Conversation Switching Semantics

Users must be able to switch either axis mid-conversation without losing chat history:

1. **Switching `inference` host mid-conversation** (e.g., laptop unplugged → move inference from local Metal to Tailscale Linux RTX 5090, or vice versa):
   - Allowed immediately between turns (if a turn is active, queued via `awaiting_turn_settle`, reusing `#14360` turn-safe hot-swap discipline).
   - Preserves the entire canonical `SessionEvent` transcript, `QSymbolicStateLedger`, and `execution` world.
   - Binds a fresh remote `X-OA-Session-Key` on the new inference host and triggers one non-blocking `/v1/prefix-prewarm` (`Snapshot A`) plus a fresh `/v1/workspace-context` push from the controller's active snippet cache.
   - Records a durable `system/notice` event (`inference_target_changed`) for full `ATIF-v1.8` auditability without invalidating `QSymbolicStateLedger` facts.
2. **Switching `execution` host or `cwd` mid-conversation**:
   - Allowed between turns.
   - Explicitly marks prior execution-environment facts stale by appending a `<context_delta kind="execution_host_changed">` epoch boundary, re-running `q.probe.step-zero` on the **new** execution host (`uname`, `pwd`, git branch, toolchains), and updating the `<epoch_ledger>` environment header so Agent Q never applies macOS paths to a Linux host or edits the wrong checkout.
   - Clears stale `/v1/workspace-context` drafter snippets from the old repository before pushing snippets from the new execution host.

---

## 3. Architecture & Dataflow Across Split Planes

### 3.1 Headline Topology: Tailscale Linux GPU Box (Inference) + Local Mac Repo (Tools)

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│  LOCAL COMPUTER (e.g. macOS Laptop · OpenAgents Desktop or `oa-desktop`)     │
│                                                                              │
│  ┌──────────────────────────────┐     ┌───────────────────────────────────┐  │
│  │  @effect/ui Composer & Chat  │     │  Qwen4TelemetryHub + 3D HUD       │  │
│  │  [Agent Q]                   │◀────┤  "linux-5090 · RTX 5090 · CUDA    │  │
│  │  Brain: linux-5090 (Tailnet) │     │   118 tok/s · 2.1 ms RTT · $0"    │  │
│  │  Tools: This Mac (openagents)│     └───────────────────────────────────┘  │
│  └──────────────┬───────────────┘                                            │
│                 ▼                                                            │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │  CONTROLLER: OpenAgentsEngine + Agent Q Harness                        │  │
│  │  • q.loop.driver · QSymbolicStateLedger · Step-0 Probe (LOCAL macOS)   │  │
│  │  • Qwen4XmlToolDfa · ThinkingCap · Class-E <exec_call> (local exact)   │  │
│  │  • #authority Policy Wall (deny > ask > allow · taint · secretMasker)  │  │
│  │  • createQwen4WorkspaceContextTracker (tracks local read/edit/write)   │  │
│  └───────────┬──────────────────────────────────────────────┬─────────────┘  │
│              │ (A) QLlmRoute                                │ (B) QExecutionWorld
│              │     RemoteQwen4InferenceClient               │     world.local-host (0 ms)
│              ▼                                              ▼                │
│  ┌────────────────────────────────────┐    ┌──────────────────────────────┐  │
│  │ Tailscale WireGuard E2EE Tunnel    │    │ LOCAL REPO (/Users/.../repo) │  │
│  │ • Direct 100.64.0.0/10:47110       │    │ • shell / bash / pty         │  │
│  │ • POST /v1/chat/completions (SSE)  │    │ • read / write / edit        │  │
│  │ • POST /v1/prefix-prewarm          │    │ • glob / grep / git / lsp    │  │
│  │ • POST /v1/workspace-context (64K) │    │ • (or local Cowork / tbench) │  │
│  │ • POST /v1/infer/cancel (<20 ms)   │    │ • NEVER exposed to Linux box │  │
│  └──────────────────┬─────────────────┘    └──────────────────────────────┘  │
└─────────────────────┼────────────────────────────────────────────────────────┘
                      │ Tailscale WireGuard (direct P2P, zero cloud relay, $0)
                      ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  CONNECTED LINUX GPU BOX (e.g. `linux-5090` · Headless systemd daemon)       │
│                                                                              │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │  openagents-host (`apps/daemon/host.coax` + `host-infer.coax`)         │  │
│  │  • Bound STRICTLY to Tailscale IP (100.x.y.z:47110), NEVER 0.0.0.0     │  │
│  │  • #authority Gate: ht_srv_admit_peer (same-owner untagged tailnet)    │  │
│  │    + NIP-HOST grant check (right == "infer", epoch fresh, MAC valid)   │  │
│  │  • GPU Slot Scheduler + Priority Cancel + On-Demand Idle Unload        │  │
│  │  • Per-session KV & drafter namespace (X-OA-Session-Key)               │  │
│  └──────────────────────────┬─────────────────────────────────────────────┘  │
│                             │ loopback only (127.0.0.1:8093)                 │
│                             ▼                                                │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │  psionic-qwen4-serve (Linux CUDA · qwen4-kernels-cuda.ptxb)            │  │
│  │  • Qwen4-35B-A3B (Q4_K_M / Q8_0) + MTP + Vision + 262K ctx             │  │
│  │  • Zero access to MacBook filesystem, shell, or git credentials        │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 3.2 End-to-End Turn Sequence (Streaming + Tool Loop + Mid-Turn Steer)

```mermaid
sequenceDiagram
    participant UI as "Desktop UI (@effect/ui)"
    participant Ctrl as "OpenAgentsEngine (Local Controller)"
    participant Exec as "QExecutionWorld (Local Repo or Host C)"
    participant GW as "openagents-host Gateway (Linux 100.x:47110)"
    participant ML as "psionic-qwen4-serve (Linux 127.0.0.1:8093)"

    UI->>Ctrl: "Submit prompt (inference=linux-5090, exec=local)"
    Ctrl->>Exec: "Step-0 probe (uname, cwd, git status, toolchains)"
    Exec-->>Ctrl: "darwin/arm64, /Users/you/repo, branch main"
    Ctrl->>GW: "POST /v1/infer/ensure (Signed NIP-HOST infer grant)"
    GW->>GW: "#authority admit: tailscale whois same-owner + grant + epoch"
    GW->>ML: "Ensure CUDA sidecar ready (stream startup phases if cold)"
    GW-->>Ctrl: "200 OK (leaseId, ctx=262144, mtp=true, queuePos=0)"

    loop Agentic Turn Steps
        Ctrl->>Ctrl: "Scrub secrets (secretMasker) + attach X-OA-Session-Key"
        Ctrl->>GW: "POST /v1/chat/completions (stream=true, cache_prompt=true)"
        GW->>ML: "Proxy stream on 127.0.0.1:8093 (register requestId)"
        loop Token Stream
            ML-->>GW: "SSE chunk (reasoning / XML <tool_call> / text / timings)"
            GW-->>Ctrl: "SSE chunk (zero-buffering flush)"
            Ctrl->>Ctrl: "Qwen4XmlToolDfa + ThinkingCap + Class-E <exec_call>"
            Ctrl-->>UI: "Live thought / token / 3D telemetry frame"
        end
        alt Model emits tool call
            Ctrl->>Ctrl: "#authority tool policy wall (deny > ask > allow + taint)"
            Ctrl->>Exec: "Execute read / edit / write / shell in chosen repo"
            Exec-->>Ctrl: "Typed tool result"
            Ctrl-->>GW: "Async POST /v1/workspace-context (<=64 KiB scrubbed snippets)"
            GW-->>ML: "Update session-scoped 3/4-gram drafter table"
        else User clicks Steer mid-stream
            UI->>Ctrl: "Steer prompt"
            Ctrl->>GW: "Abort TCP stream + POST /v1/infer/cancel {requestId}"
            GW->>ML: "Immediate CUDA decode abort (<20 ms)"
        end
    end
    Ctrl-->>UI: "Turn completed ($0.00 · linux-5090 -> This Mac)"
```

### 3.3 Co-Located Controller Fast-Path (Thin Mobile / Web Clients)

When the user operates from **OpenAgents iOS**, **Android**, or **Web** (`openagents.com`) without a local repo:
- **Case 1 (`inference.hostId === execution.hostId`):** The client does **not** need to hair-pin every 200 KiB shell output over cellular/WAN. The client dispatches the turn to that computer's `openagents-host` / Desktop `AgentQControlCoordinator`, which runs both `QLlmRoute` and `QExecutionWorld` locally on that machine and streams canonical `openagents.chat.event.v2` events back.
- **Case 2 (`inference.hostId !== execution.hostId`, e.g., iPhone → Linux GPU B + Mac repo C):** The **execution host (C)** is preferred as the turn controller whenever C has an active Tailscale route to B and holds an `infer` delegation grant (eliminating double WAN hops for file reads and `workspace-context` pushes). If C cannot reach B directly, Desktop/Web acts as relay controller with explicit transport badge `Relay Controller`.

---

## 4. Remote Inference Host Architecture (`openagents-host` + Linux CUDA `psionic-qwen4-serve`)

### 4.1 Hard Separation: Loopback ML Binary + Tailscale Auth Gateway

`psionic-qwen4-serve` MUST remain a lean, single-purpose inference binary bound **strictly to `127.0.0.1:<port>`** (default `8093`). It must NEVER bind `0.0.0.0`, NEVER manage user accounts, and NEVER expose unauthenticated HTTP endpoints onto LAN or Tailscale.

Instead, the resident **`openagents-host`** daemon (`apps/daemon/host.coax` + new `apps/daemon/host-infer.coax`) owns the network boundary on the Linux (or macOS/Windows) inference machine:

1. **Strict Tailscale Interface Bind:** Resolves the local host's `100.64.0.0/10` Tailscale IPv4 (and optional `fd7a:115c:a1e0::/48` Tailscale IPv6) via `ht_srv_load_owner()` (`apps/daemon/host-tailnet.coax`) and binds the **Inference Gateway** exclusively to `<tailnet-ip>:47110` (`HT_INFER_DEFAULT_PORT :: 47110`, overridable via `OA_INFER_PORT`). If Tailscale is down, the gateway does **not** fall back to `0.0.0.0` or LAN NICs; it stays unbound and retries cleanly until Tailscale returns.
2. **Optional `tailscale serve` HTTPS Mode:** For browser/WebView clients or users requiring TLS termination on `https://<node>.<tailnet>.ts.net`, `openagents-host infer enable --https` configures `tailscale serve --https=47110 http://127.0.0.1:47111` where `127.0.0.1:47111` is the local **auth-enforcing** `openagents-host` gateway (never raw `psionic-qwen4-serve`), validating Tailscale `Tailscale-User-Login` headers plus the signed `NIP-HOST` `infer` grant header on every request.
3. **Headless `psionic-qwen4-serve` Supervision (Linux CUDA + macOS Metal 4):**
   - `host-infer.coax` supervises `psionic-qwen4-serve` using the exact binary/kernel/model discovery rules in `apps/desktop/src/main/psionic/qwen4-local.ts` (`~/.openagents/bin/psionic-qwen4-serve`, `qwen4-kernels-cuda.ptxb` / `qwen4-kernels.metal`, `~/.openagents/models/qwen4-35b-a3b/*.gguf`, optional `mtp-*.gguf` and `mmproj-*.gguf`, and `~/.openagents/cache/psionic`).
   - On Linux with Desktop closed (headless server), `openagents-host` spawns and owns the child process, captures `[psionic-qwen4-status]` stderr JSON lines for streaming boot progress to connecting clients, and enforces the same multi-GPU VRAM contention probe (`#14358`, `nvidia-smi` / CUDA driver floor `>= 535`, Blackwell `>= 570`, `GB10` unified memory).
   - On macOS/Linux where OpenAgents Desktop is *also* open, `openagents-host` checks `~/.openagents/run/qwen4-serve.pid` + `qwen4-serve.port` first and proxies to the already-warm Desktop-owned loopback sidecar rather than spawning a second ~25 GB GPU copy!

### 4.2 Inference Gateway HTTP/SSE API (`/v1/infer/*` + OpenAI Proxy)

All routes on `<tailnet-ip>:47110` require `#authority` admission (`ht_srv_admit_peer` + signed `NIP-HOST` `infer` grant header), except `GET /v1/infer/info` which still requires `ht_srv_admit_peer` (same-owner untagged Tailscale peer) so strangers on any shared subnet receive connection refusal.

| Method & Path | Purpose | Streaming / Timeout Behavior |
| :--- | :--- | :--- |
| `GET /v1/infer/info` | Fast capability & readiness probe (`hostId`, `label`, `backend`, `gpuName`, `vramFreeGb`, `vramTotalGb`, `state`, `models[]`, `activeModelId`, `contextTokens`, `mtpReady`, `visionReady`, `measuredTokPerSec`, `queueDepth`, `protocolVersion: 1`) | `< 50 ms` JSON response; zero GPU lock needed |
| `POST /v1/infer/ensure` | Wakes/boots `psionic-qwen4-serve` (if `stopped` or `idle_unloaded`) and acquires/checks readiness. Accepts `{ modelId?, variantId?, ctxTokens?, streamProgress?: boolean }` | If `streamProgress: true`, streams SSE `startup_status` frames (`Compiling CUDA kernels…`, `Repacking Q4 trunk…`) until `ready` |
| `GET /v1/infer/props` | Authenticated proxy to loopback `psionic-qwen4-serve /props` (model path stripped to basename — zero host filesystem path leaks!) | JSON |
| `POST /v1/infer/qualify` | Runs live `P1–P6` capability qualification (reusing `qwen4-local-rpc.ts` semantics) and returns `measuredTokPerSec`, `prefillTokPerSec`, `ttftMs`, `verifiedChat`, `verifiedTools`, `verifiedVision` | Bounded `60 s` timeout |
| `POST /v1/chat/completions` | Zero-buffering SSE streaming proxy to loopback `127.0.0.1:8093/v1/chat/completions` with `X-OA-Request-Id`, `X-OA-Session-Key`, GPU slot queueing, `: oa-keepalive` SSE comments every `5 s` during long prefill, and `X-OA-Remote-*` timing headers | Full SSE streaming; respects `Transfer-Encoding: chunked`, `TCP_NODELAY` |
| `POST /v1/prefix-prewarm` | Authenticated proxy to loopback `/v1/prefix-prewarm` (`Snapshot A`) scoped to `X-OA-Session-Key`; returns `409 busy` immediately if another turn holds the GPU slot (never preempts an active turn!) | Bounded `30 s` timeout |
| `POST /v1/workspace-context` | Authenticated proxy to loopback `/v1/workspace-context` (`<= 64 KiB` hard cap enforced at gateway before forwarding) scoped to `X-OA-Session-Key` | `< 50 ms`, fire-and-forget safe |
| `POST /v1/infer/cancel` | Immediately cancels an in-flight `{ requestId }` by closing the upstream loopback connection and issuing loopback abort to `psionic-qwen4-serve` | Target `< 20 ms` RTT cancel on LAN Tailscale |
| `POST /v1/infer/unload` | Explicit operator/idle VRAM release (`openagents-host infer unload` or Settings button) | Refuses with `409` if turn active unless `force: true` |

### 4.3 Multi-Client GPU Slot Scheduler & Idle VRAM Lifecycle

Because `psionic-qwen4-serve` executes one heavy decode/prefill stream per active GPU slot:

1. **Fair FIFO Slot Queue:** Each `POST /v1/chat/completions` acquires a slot lease (`leaseId`) bounded by `maxQueueDepth = 8`. If another device (e.g., an iPad or a second laptop) is mid-turn, the gateway immediately flushes an SSE comment/status event `event: oa_queue\ndata: {"position":1,"activeClient":"macbook-pro","estimatedWaitSec":4}\n\n` so the UI shows `"Queued on linux-5090 (1 turn ahead)…"` instead of appearing hung.
2. **Prewarm Yield Rule:** `POST /v1/prefix-prewarm` runs strictly at lower priority than active turns and immediately returns `409 { "code": "gpu_busy" }` if any turn or queue item is active.
3. **Idle Unload Policy:** Configured via `~/.openagents/coder/host/infer.json` (`idleUnloadMinutes: 30` default on desktop workstations, `0` = stay warm forever on dedicated GPU boxes). After N idle minutes with `activeRequests == 0`, the daemon gracefully stops `psionic-qwen4-serve` to return VRAM to other CUDA jobs, keeping `state: "idle_unloaded"` in `DesktopHostPresence.inference` so clients know the node is available and will auto-wake on demand.
4. **Drain Integration:** When `host-fleet.coax` enters `draining` (for a signed daemon or Psionic kernel upgrade), the inference gateway finishes in-flight turns and rejects new slot acquisitions with `503 { "code": "draining" }`.

### 4.4 Headless Linux One-Command Setup

On a Tailscale-connected Linux GPU machine (Ubuntu/Debian/Arch/NixOS, NVIDIA driver `>= 535` or `>= 570` for Blackwell):

```sh
# 1. Install/upgrade openagents-host resident systemd service + Linux CUDA psionic-qwen4-serve
curl -fsSL https://openagents.com/install-host.sh | sh -s -- --with-psionic-cuda

# 2. Download Qwen4-35B-A3B + MTP companion via BEP 52 Swarm / HF into ~/.openagents/models/qwen4-35b-a3b/
openagents-host infer pull qwen4-35b-a3b-q4km

# 3. Enable Tailscale-only authenticated inference sharing (strictly binds Tailscale 100.x.y.z:47110)
openagents-host infer enable --tailnet-only --idle-unload-min 0

# 4. Verify live CUDA health + P1-P6 qualification
openagents-host infer status
openagents-host infer qualify
```

*(Note: Because `openagents-host` automatically checks `tailscale status --json`, any Mac or Linux client logged into the same Tailscale user account discovers this box automatically in both signed-in and `localOnlyMode` zero-cloud setups.)*

---

## 5. Discovery, Transport, Identity & `#authority` Security Model

### 5.1 Three-Tier Zero-Cloud-First Discovery

Agent Q's local-first thesis (`MASTER_SPEC.md` §1.1) means split inference over Tailscale MUST work **even when signed out of OpenAgents Cloud (`localOnlyMode: true`, `$0.00`, zero Convex dependency)**:

| Tier | Mechanism | Works Offline / Signed-Out? | What It Discovers |
| :--- | :--- | :---: | :--- |
| **Tier 1 (Zero-Cloud Tailnet Discovery)** | Client runs bounded `tailscale status --json` (`timeout 3s`, `TAILSCALE_BE_CLI=1`, `SSH_CONNECTION=1`, `BROWSER=/usr/bin/true`), filters online peers belonging to the **same Tailscale `UserID`** (`!Tagged`, `Online == true`), and probes `GET http://<peer-100.x>:47110/v1/infer/info` in parallel (bounded `1.5 s` timeout, cached 30 s + manual refresh) | **Yes (100% offline / local-only)** | Every same-owner Linux/macOS/Windows Tailscale machine running `openagents-host infer`, its GPU, VRAM, Qwen4 readiness, RTT, and live queue depth |
| **Tier 2 (Enrolled Account Fleet Directory)** | Existing `DesktopHostHub` / Convex `DesktopHostPresence` stream (`apps/web/src/server/DesktopHostHub.ts`, `host-fleet.coax`, `desktopHostSwarmSync.ts`), extended with additive `tailnet` + `inference` fields | Requires OpenAgents sign-in | All enrolled computers across accounts, active NIP-HOST grants & epochs, `workspaceRoots`, `localRepos`, `gpu`, `inference` capability, and `tailnet` coordinates (enables instant discovery from Web/iOS without local `tailscale` CLI) |
| **Tier 3 (Explicit Host Pin)** | User-configured entry in Settings or CLI (`--inference-host linux-5090.tailnet.ts.net:47110` or `100.88.14.22:47110`), validated by the `#authority` URL admission gate | **Yes** | Custom Tailscale MagicDNS names, `tailscale serve` `https://*.ts.net` URLs, or explicitly paired LAN peers |

### 5.2 New `NIP-HOST` Right: `"infer"` (Principle of Least Privilege)

Extend `DesktopHostRight` (`packages/shared/src/desktop-host.ts`) and `apps/daemon/host_grants.coax`:

```ts
export const DesktopHostRight = Schema.Literals([
  "observe",
  "consult_read",
  "operate",
  "terminal",
  "infer" // NEW: permits authenticated inference streaming ONLY; grants ZERO fs/shell/terminal access
])
```

**Security invariant:** Granting a laptop or phone the `"infer"` right on your Linux GPU box **never** implies `"observe"`, `"consult_read"`, `"operate"`, or `"terminal"`. Conversely, holding `"operate"` on a build box never implicitly grants `"infer"` unless enabled.

### 5.3 Mutual Authentication & Replay Protection

Every inference request crossing Tailscale carries two independent authentication layers:

1. **Network Identity Layer (WireGuard + `tailscale whois`):**
   - `openagents-host` accepts TCP connections only on its `100.64.0.0/10` / `fd7a:115c:a1e0::/48` Tailscale socket and runs `ht_srv_admit_peer()` (`apps/daemon/host-tailnet.coax`), verifying via `tailscale whois <peer-ip>` that the connecting peer is an **untagged node owned by the exact same Tailscale `UserID`** (closing shared/tagged-node lateral movement).
2. **Cryptographic Application Layer (`NIP-HOST` Grant + Per-Request MAC):**
   - On first connection over Tailscale, the client obtains (or renews) a scoped `infer` grant via `host-tailnet.coax`'s direct grant handshake (`HtGrantRequest` / `HtGrantAnswer`, signed under the host's `~/.openagents/coder/host/key`), receiving `(hostId, grantId, epoch, expiresAtMs, sessionKeyMaterial)`.
   - Every HTTP request includes:
     - `X-OA-Host-Id`: `<64-hex hostId>`
     - `X-OA-Grant-Id`: `<grantId>`
     - `X-OA-Grant-Epoch`: `<uint>`
     - `X-OA-Device-Pubkey`: `<64-hex x-only pubkey>`
     - `X-OA-Timestamp-Ms`: `<unix-ms>` (rejected if `|now - ts| > 60_000 ms`)
     - `X-OA-Request-Id`: `<uuid-v7>` (deduped in a 60 s sliding replay ring)
     - `X-OA-Signature`: `HMAC-SHA256(grantSecret, method + "\n" + path + "\n" + timestamp + "\n" + requestId + "\n" + sha256(body))` *(or Ed25519 / dual `BIP-340 + ML-DSA-65` signature when `pqcStrictMode` is enabled, reusing `runtime/agent/q_pqc_evolution.coax`)*
   - Revoking the device (`openagents-host forget <device>` or bumping `epoch`) terminates new requests immediately and aborts active streams within 1 tick (`<= 150 ms`).

### 5.4 `#authority` Coax Policy Wall (`runtime/agent/q_split_routing.coax`, 0 Surviving Mutants)

Following `AGENTS.md` and `docs/INVARIANTS-CROSS-CUTTING.md`, all security-critical split-routing admission rules live in a new `#authority;` Coax module **`runtime/agent/q_split_routing.coax`** (tested via `#test` / `#forall` and mutated to **0 surviving mutants** with `./vendor/coax/coax/bin/coax mutate runtime/agent/q_split_routing.coax --changed origin/main`), with an exact TypeScript parity validator in `packages/agent/src/providers/qwen4WorkspaceContext.ts`:

```coax
#authority;

// Target URL classes for Psionic Qwen4 / Agent Q inference routes
QS_TARGET_DENY            :: 0;
QS_TARGET_LOOPBACK        :: 1; // http://127.0.0.1:<p> or http://localhost:<p>
QS_TARGET_TAILNET_DIRECT  :: 2; // http://100.64.0.0/10:<p> or http://[fd7a:115c:a1e0::/48]:<p>
QS_TARGET_TAILNET_HTTPS   :: 3; // https://<node>.<tailnet>.ts.net[:<p>]

// Trust tiers for inference egress policy
QS_TRUST_LOCAL_PROCESS    :: 0; // Same machine loopback
QS_TRUST_OWNER_TAILNET    :: 1; // Same-owner untagged Tailscale peer with valid `infer` grant
QS_TRUST_EXTERNAL_CLOUD   :: 2; // Third-party/cloud endpoint (governed by q_auth_two_gate_escalation)

// 1. Admits an inference target URL & credentials (fail-closed):
//    - Refuses link-local (169.254.0.0/16, fe80::/10), multicast, unspecified (0.0.0.0),
//      non-tailnet private/public plaintext http://, userinfo-bearing URLs, and missing grants
//      for non-loopback targets.
q_split_admit_inference_target :: (
  target_class: int,
  has_verified_host_id: bool,
  has_valid_infer_grant: bool,
  grant_epoch_current: bool,
  same_owner_tailnet_peer: bool
) -> int #effects(all);

// 2. Gates prompt & workspace-context egress when inference != execution:
//    - Owner tailnet stays local-first ($0.00, no cloud escalation required)
//    - Enforces mandatory secret scrubbing unless operator explicitly selected raw_owner_only
//    - Blocks tainted session egress to any non-owner trust tier unless explicitly approved (ASK)
q_split_admit_egress :: (
  trust_tier: int,
  session_tainted: bool,
  secret_scrub_enabled: bool,
  operator_raw_override: bool
) -> int #effects(all);

// 3. Verifies execution isolation invariant across split turns:
//    - Inference host identity NEVER elevates tool permissions on execution host.
//    - Execution host evaluates its own workspace confinement, NIP-HOST grant (operate/terminal),
//      and q_auth_taint_gate independently.
q_split_admit_tool_exec :: (
  configured_decision: int,
  capability: int,
  session_tainted: bool,
  inside_exec_workspace: bool,
  exec_is_remote: bool,
  exec_grant_valid: bool,
  exec_has_required_right: bool
) -> int #effects(all);
```

### 5.5 Zero-Trust Separation Between Brain & Hands

- **Inference host cannot touch files or shell on the execution host.** It returns only token streams (including proposed XML `<tool_call>` JSON). Every proposed tool call is parsed by `Qwen4XmlToolDfa` on the controller and evaluated by the execution host's `#authority` policy gate (`deny > ask > allow`, dynamic taint narrowing, workspace root confinement, `git-guard.coax`, and user approval UI for gated commands).
- **Outbound secret scrubbing (`QSecretEgressPolicy = "scrub_secrets"` default):** Whenever `inference` and `execution` are on different machines, `agentQProviderPlugin.ts` passes prompt tool outputs and `/v1/workspace-context` snippets through `secretMasker` (`apps/desktop/src/main/vm/secretMasker.ts`, lifted into `@openagentsinc/agent` so CLI and Desktop share one implementation) before serializing the HTTP body. High-entropy credentials (`sk-*`, `ghp_*`, `AKIA*`, PEM private keys, `Bearer` tokens, `pfct_*`, `.env` secret values) are replaced with deterministic reversible/opaque placeholders (`[REDACTED_SECRET_1]`) so credentials in local `.env` files never leave your laptop even over your own tailnet unless you explicitly opt into `raw_owner_only`.

---

## 6. Streaming Inference Plane (`QLlmRoute` & `agentQProviderPlugin.ts` Refactor)

### 6.1 Lifting the Loopback Hardlock Safely (`qwen4WorkspaceContext.ts`)

Currently `resolvePsionicQwen4ChatCompletionsUrl()` throws if `hostname !== "127.0.0.1" && hostname !== "localhost"`. We evolve it into a typed, policy-checked resolver:

```ts
export interface ResolvedPsionicQwen4Endpoint {
  readonly targetClass: "loopback" | "tailnet_direct" | "tailnet_https"
  readonly origin: string
  readonly chatCompletionsUrl: string
  readonly prefixPrewarmUrl: string
  readonly workspaceContextUrl: string
  readonly cancelUrl: string | null
  readonly propsUrl: string
  readonly isRemote: boolean
}
```

- Existing callers passing a bare loopback URL continue to work with zero breaking changes (`allowRemote: false` default!).
- Remote URLs are ONLY accepted when `allowRemote: true` **and** `targetClass` passes the exact `q_split_admit_inference_target` rules:
  - `http://<100.64.0.0/10>:<port>` (RFC 6598 Tailscale CGNAT IPv4)
  - `http://[fd7a:115c:a1e0::/48]:<port>` (Tailscale IPv6 ULA)
  - `https://<label>.<tailnet>.ts.net[:<port>]` (Tailscale MagicDNS HTTPS)
  - **Explicitly rejected:** `169.254.0.0/16`, `fe80::/10`, `0.0.0.0`, arbitrary public IPs over `http://`, embedded `user:pass@` URLs, or any remote target lacking a verified `hostId` + `infer` grant signer.

### 6.2 `AgentQProviderPluginOptions` Extension (`packages/agent/src/agentQProviderPlugin.ts`)

Replace the single local-only `ensureQwen4ServerBaseUrl` assumption with a per-session route resolver (keeping backward compatibility when omitted):

```ts
export interface ResolvedAgentQInferenceRoute {
  readonly kind: "local" | "remote_tailnet" | "remote_relay"
  readonly hostId: string                  // "local" or connected hostId
  readonly hostLabel: string               // e.g. "This Mac" or "linux-5090"
  readonly baseUrl: string
  readonly cancelUrl?: string | undefined
  readonly authHeaders?: (() => Readonly<Record<string, string>>) | undefined
  readonly signRequest?: ((req: {
    readonly method: string
    readonly path: string
    readonly bodyBytes: Uint8Array
    readonly requestId: string
  }) => Readonly<Record<string, string>>) | undefined
  readonly sessionCacheKey: string         // sha256(deviceId:sessionId:execHostId:cwdHash)
  readonly contextLimit: number
  readonly visionReady: boolean
  readonly mtpActive: boolean
  readonly backend: "metal" | "cuda" | "unknown"
  readonly gpuName?: string | undefined
  readonly secretEgressPolicy: QSecretEgressPolicy
  readonly failoverPolicy: QSplitFailoverPolicy
}
```

Inside `agentQProviderPlugin.ts`:
1. On every `chat.request` / `request` hook, resolve `const route = await resolveInferenceRoute(sessionId)`.
2. Attach `X-OA-Session-Key: route.sessionCacheKey`, `X-OA-Request-Id: requestId`, and signed `NIP-HOST` headers (`route.signRequest(...)`).
3. If `route.kind !== "local"` and `route.secretEgressPolicy === "scrub_secrets"`, scrub outgoing user/tool content and `/v1/workspace-context` snippets before transmission.
4. Keep **100% of Agent Q's streaming transforms** identical on the controller side:
   - `wrapPsionicQwen4ResponseForToolCalls` (`Qwen4XmlToolDfa`)
   - `wrapResponseWithThinkingCap` (`low = 256` default + retry escalation)
   - `wrapResponseWithClassEStreamInterception` (`exec-vm-v1` exact cores)
   - `telemetryTracker.wrapResponse`
5. Enhance `registerActiveStreamCanceller(sessionId, cancel)` so that calling `steer()` or `interrupt()` both aborts the local `AbortController` **and** fires a non-blocking `POST route.cancelUrl` (`{ requestId }`, `timeout 1.5 s`) so the remote Linux CUDA server immediately halts token generation rather than waiting for TCP RST.
6. Bypass local GPU mutual exclusion (`createDesktopSidecarMutualExclusion` in `apps/desktop/src/main/desktopRuntime.ts`): when `route.kind !== "local"`, **never** boot local `psionic-qwen4-serve` (and never tear down another local model unless local inference is actually requested).

### 6.3 Remote `Qwen4TelemetryHub` Projection

Extend `Qwen4InferenceTelemetryFrame` (`packages/shared/src/qwen4-inference-telemetry.ts`) with optional additive remote-host fields so the 3D Qwen4 HUD and Composer status footer work seamlessly when streaming from Linux:

```ts
readonly inferenceLocation?: "local" | "remote_tailnet" | "remote_relay" | undefined
readonly inferenceHostId?: string | undefined
readonly inferenceHostLabel?: string | undefined   // e.g. "linux-5090"
readonly inferenceBackend?: "metal" | "cuda" | undefined
readonly inferenceGpuName?: string | undefined     // e.g. "NVIDIA RTX 5090 32GB"
readonly networkRttMs?: number | undefined         // measured Tailscale RTT
readonly remoteQueuePosition?: number | undefined  // 0 = active, >0 = queued
readonly executionHostLabel?: string | undefined   // e.g. "MacBook Pro"
```

---

## 7. Tool Execution Plane (`QExecutionWorld` & `world.remote-host`)

### 7.1 Local Execution (Zero-Overhead Fast Path for User's Headline Case)

When `binding.execution.kind === "local"` (inference on Linux box, tools in your current local repo):
- **Zero proxy hops.** OpenCode executes `shell`, `bash`, `read`, `write`, `edit`, `glob`, `grep`, `git`, `lsp`, and `q.probe.step-zero` directly against `activeCwd` (or local Cowork micro-VM / local `/tbench` Docker container if selected).
- File watchers, git diff review pane, integrated terminal, and local LSP work natively with `0 ms` latency.

### 7.2 Remote Computer Execution (`world.remote-host` + `createRemoteHostToolRouterPlugin`)

When `binding.execution.kind === "connected_host"` (e.g., inference on MacBook or Linux Box B, tools on Connected Computer C):

1. **Concrete `QExecutionWorld` Provider (`packages/agent/src/q/remoteExecutionWorld.ts`):**
   - Implements `QExecutionWorldApi` with `worldId: "world.remote-host"` and `isolationKind: "remote-host"` (added to `QExecutionWorldApi["isolationKind"]` union in `packages/agent/src/q/seams.ts`).
   - Transport priority:
     1. **Direct Tailscale RPC** to Computer C's `openagents-host` (`<tailnet-ip>:47109`, sub-ms to ~20 ms RTT, zero cloud relay, works in `localOnlyMode`).
     2. **Enrolled `DesktopHostHub` fallback** via Convex / HTTP control plane (`apps/web/src/server/DesktopHostHub.ts`, matching `oa-desktop exec` & `NIP-TERM`/`NIP-WS`) when Tailscale direct is unreachable.
2. **OpenCode Tool Router Plugin (`packages/agent/src/sandbox/remoteHostToolRouter.ts`):**
   - Mirrors the exact `ctx.tool.transform` pattern proven in `apps/desktop/src/main/vm/coworkOpenCodePlugin.ts` and `packages/agent/src/sandbox/containerToolRouter.ts`.
   - Intercepts `shell`, `bash`, `read`, `write`, `edit`, `glob`, `grep` whenever `resolveSessionExecutionTarget(sessionID).kind === "connected_host"`.
   - Evaluates the controller's `#authority` permission hooks (`ctx.permission.hook("evaluate")`) FIRST, so interactive approval cards ("Allow `rm -rf build` on `linux-build-box`?") still prompt the user cleanly before sending any RPC over the wire.
   - Maps each tool to a **typed, path-confined remote host operation** (NEVER shell-escaping file contents through `/bin/sh -c`):

| OpenCode Tool | Remote `openagents-host` RPC | Security & Output Guarantees |
| :--- | :--- | :--- |
| `shell` / `bash` | `StartExec` → streaming `PollExec` / `StreamExec` → `KillExec` (`apps/daemon/host-exec.coax`) | Requires `terminal` right; `ex_path_allowed(cwd, real_roots)`; `setsid()` detached job survives transient Wi-Fi/Tailscale blips and resumes from exact byte cursor (`rr_exec_plan_read`); `abort` signal sends `KillExec` (`TERM` → 2s → `KILL` to `-pgid`) |
| `read` | `FsRead { path, offset, limit }` | Requires `consult_read` or `operate`; `fs_realpath` verified strictly inside granted `workspaceRoots`; returns exact `{ type: "text", offset, content }` schema + binary/oversize guards |
| `write` | `FsWrite { path, contentBase64, createDirs }` | Requires `operate`; rejects symlink escapes (`O_NOFOLLOW` + parent realpath check); atomic `fs_replace_durable` write; returns canonical unified diff summary |
| `edit` | `FsEdit { path, edits: [{ target, replacement }] }` | Requires `operate`; exact atomic multi-hunk edit on host (avoids transferring multi-MB files twice and guarantees all-or-nothing match semantics matching OpenCode's `edit` tool) |
| `glob` | `FsGlob { pattern, cwd, maxEntries }` | Requires `consult_read` or `operate`; confined to `workspaceRoots`, respects `.gitignore`, hard-capped result count |
| `grep` | `FsGrep { query, path, glob, regex, maxMatches }` | Requires `consult_read` or `operate`; runs bounded `rg` (or built-in scanner) confined to `workspaceRoots`, returns exact `{ entry, line, offset, text, submatches }` OpenCode grep shape |
| `q.probe.step-zero` | `StepZeroProbe { cwd }` | Single `< 150 ms` batched RPC returning `{ os, arch, shell, cwd, gitBranch, gitHead, gitDirtyCount, topLevelEntries, toolchains }` so Step-0 pays only **1 RTT** instead of 6! |

### 7.3 Remote Execution + `/tbench` Container Compatibility

If a user runs `/tbench fix-git` while `inference` is set to a Tailscale Linux GPU box:
- The Docker container boots on the chosen `execution` host (local macOS Docker/OrbStack or remote Linux Docker).
- `containerToolRouter.ts` routes tools into the container while `agentQProviderPlugin.ts` streams inference from the Linux GPU box.
- Result: you can run full **Terminal-Bench 4.1** evaluations from a MacBook Air powered by a remote Linux RTX 5090/H100 box without burning laptop battery or RAM!

---

## 8. Preserving Full-Stack Co-Design Physics Across the Split

A naive HTTP proxy would break half of Agent Q's Phase Q1–Q7 speed and accuracy wins. This specification preserves every single co-design invariant across the split boundary:

| Agent Q Physics Mechanism | Why Naive Split Breaks It | Exact Solution in This Spec |
| :--- | :--- | :--- |
| **OS & Path Truthfulness (System Prompt + `Step-0`)** | Inference runs on Linux (`x86_64`), tools run on macOS (`arm64` `/Users/...`). Without explicit anchoring, model hallucinates `/home/...` or `apt-get` on macOS. | `q.probe.step-zero` ALWAYS runs on the **`execution` host**. System prompt & `<epoch_ledger>` explicitly inject `Execution Environment: darwin/arm64 · cwd=/Users/.../openagents` and **never** leak the inference node's OS/paths into the model's workspace section. |
| **`Snapshot A` (`/v1/prefix-prewarm`) & `Snapshot B` (`cache_prompt: true`, `preserve_thinking: true`)** | Two laptops sharing one Linux GPU box could overwrite each other's prefix cache or thrash KV states on every turn. | Gateway passes `X-OA-Session-Key = sha256(deviceId + ":" + sessionId + ":" + execHostId + ":" + cwdHash)` to `psionic-qwen4-serve` (mapping to multi-slot / LRU disk-backed prefix cache in `~/.openagents/cache/psionic/sessions/<key>`). Zero cross-client invalidation, zero cross-repo leakage. |
| **`O(1)` 3/4-Gram Workspace Context Drafter (`/v1/workspace-context`, `#14357`)** | Linux inference box cannot read files from your local MacBook repo! | `createQwen4WorkspaceContextTracker` runs on the **controller** immediately after every `read`/`edit`/`write` completion on the execution host, scrubs secrets (if enabled), packs `<= 64 KiB` JSON, and asynchronously `POST`s it to `<remote>/v1/workspace-context` keyed by `X-OA-Session-Key` — keeping speculative copy-drafting fast with zero remote FS mounts! |
| **Mid-Turn `< 20 ms` Steer Preemption** | Aborting local `fetch()` over WAN/Tailscale can leave remote CUDA decoding for seconds before TCP FIN/RST unwinds. | `registerActiveStreamCanceller` simultaneously aborts the local HTTP stream AND sends `POST /v1/infer/cancel { requestId }` over a keep-alive control connection, halting CUDA decode within `1 RTT + < 5 ms`. |
| **Tassadar Class-E Exact Cores (`<exec_call>` / `<exec_return>`)** | Exact `binary64` weight cores (`exec-vm-v1`) execute deterministic arithmetic/parsing mid-stream. | `wrapResponseWithClassEStreamInterception` continues running locally on the controller (deterministic Ch 234 bit-exact parity in `2.6–10.4 µs`, zero extra network round-trips for controller-side interception); if the remote `psionic-qwen4-serve` executes Seam-2 inline `<exec_call>` natively, it stamps `X-OA-ClassE-Inline: 1` so the controller logs the receipt without double-evaluating. |
| **Long-Prefill Keepalive (`100K–262K` ctx)** | Processing a `150K`-token cold prompt takes several seconds before the first token arrives; Electron `fetch` / intermediate proxies can time out idle connections. | `openagents-host` inference gateway emits SSE comment frames (`: oa-keepalive\n\n`) every `5 s` during prefill and sets `headersTimeout` / `bodyTimeout` appropriately (`120 s` prefill budget). |
| **Clean `assistant/attempt` Isolation (`#14374`)** | A Wi-Fi blip or laptop lid close during a remote Tailscale stream could corrupt `deriveMessages()` or trigger false tool-failure streaks. | Any mid-stream transport cut settles strictly as log-only `assistant/attempt` (`ending: "stream_interrupted"`, `transportError`), preserving clean message history and exact retry / failover UX. |

---

## 9. Wire Contracts & Registry Additions (`protocols/proto/`)

Per `AGENTS.md` ("Start protocol changes in `protocols/proto/` and the spec; version new contracts instead of mutating in place; register every wire/stored shape in `protocols/proto/registry.json`"), Wave S0 registers three versioned schemas verified by `./vendor/coax/coax/web/tool.sh wire-check`:

1. **`openagents.agent-q.split-route.v1`** (`protocols/proto/coder/agent-q-split-route-v1.json`)
   - Shapes: `QSplitSessionBinding`, `QInferenceTarget`, `QExecutionTarget`, `QSplitFailoverReceipt`.
2. **`openagents.host.infer-gateway.v1`** (`protocols/proto/coder/host-infer-gateway-v1.json`)
   - Shapes: `HostInferInfoResponse`, `HostInferEnsureRequest`, `HostInferCancelRequest`, `HostInferQueueEvent`, `DesktopHostInferenceSummary`, `DesktopHostTailnetInfo`.
3. **`openagents.host.workspace-tool.v1`** (`protocols/proto/coder/host-workspace-tool-v1.json`)
   - Shapes: `HostFsReadRequest/Response`, `HostFsWriteRequest/Response`, `HostFsEditRequest/Response`, `HostFsGlobRequest/Response`, `HostFsGrepRequest/Response`, `HostStepZeroProbeRequest/Response`.

### Additive `DesktopHostPresence` & `DesktopHostTelemetry` Extensions

In `packages/shared/src/desktop-host.ts` and `packages/shared/src/desktop-host-telemetry.ts` (strictly optional additive fields — zero breaking changes for older daemons):

```ts
export const DesktopHostTailnetInfo = Schema.Struct({
  ipv4: Schema.optional(Schema.String),           // 100.64.0.0/10
  ipv6: Schema.optional(Schema.String),           // fd7a:115c:a1e0::/48
  magicDnsName: Schema.optional(Schema.String),   // e.g. "linux-5090.tailnet.ts.net"
  rpcPort: Schema.Number,                         // default 47109
  inferPort: Schema.optional(Schema.Number),      // default 47110
  httpsServeUrl: Schema.optional(Schema.String)   // optional https://<node>.<tailnet>.ts.net
})

export const DesktopHostInferenceModelSummary = Schema.Struct({
  id: Schema.String,                              // e.g. "qwen4-35b-a3b"
  variantId: Schema.optional(Schema.String),      // e.g. "qwen4-35b-a3b-q4km"
  displayName: Schema.String,
  quantization: Schema.optional(Schema.String),
  contextTokens: Schema.Number,
  mtpReady: Schema.Boolean,
  visionReady: Schema.Boolean,
  measuredTokPerSec: Schema.optional(Schema.Number)
})

export const DesktopHostInferenceSummary = Schema.Struct({
  enabled: Schema.Boolean,
  state: Schema.Literals(["stopped", "starting", "ready", "busy", "idle_unloaded", "draining", "error"]),
  backend: Schema.Literals(["metal", "cuda", "none"]),
  gpuName: Schema.optional(Schema.String),
  vramTotalGb: Schema.optional(Schema.Number),
  vramFreeGb: Schema.optional(Schema.Number),
  activeModelId: Schema.optional(Schema.String),
  queueDepth: Schema.Number,
  models: Schema.Array(DesktopHostInferenceModelSummary),
  updatedAtMs: Schema.Number
})
```

---

## 10. User Experience Across Desktop, Web, Mobile, CLI, SDK & MCP

All product UI uses `@effect/ui` (`@openagentsinc/ui` + `apps/web/`), respects the v1.0 USD-only / `$0.00` personal-compute display rule, and never leaks third-party or retired product branding.

### 10.1 Composer Split Pills (`Composer.ts` & `ModelPicker.ts`)

When **Agent Q** (`agent-q/agent-q`) or a local Psionic model is selected in the Composer:

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Ask Agent Q to inspect, edit, or test your repo…                           │
│                                                                            │
│ [ Agent Q ▾ ]  [ ⚡ Brain: linux-5090 (RTX 5090 · $0) ▾ ]                  │
│                [ 💻 Tools: This Mac (openagents) ▾ ]          [ Send ↵ ]   │
└────────────────────────────────────────────────────────────────────────────┘
```

- **Default zero-noise behavior:** When both Brain and Tools are `This Mac` and no other inference-capable computer is connected, the Composer shows the standard compact `Agent Q` chip plus the current workspace chip (zero visual clutter for single-machine users). As soon as one or more connected computers advertise inference capability (or when the user clicks "Compute Target" in the Model Picker), the compact **Brain** and **Tools** split pills appear.
- **Brain Picker (Inference Target):**
  - Lists `This Computer (Local · Apple M5 Max · $0)` first, followed by every discovered online Tailscale / enrolled computer with Psionic inference (`linux-5090 · Tailscale 2.1 ms · RTX 5090 · 262K ctx · 118 tok/s · $0`).
  - Displays live state pill (`Ready`, `Idle — wakes on send`, `Busy (1 queued)`, `Offline`, `Needs infer grant`).
  - Includes a one-click **"Test & Qualify"** action (`POST /v1/infer/qualify`) and **"Add Tailscale Host…"** link to Settings.
- **Tools Picker (Execution Target):**
  - Lists `This Computer (current folder: ~/work/openagents)` first, plus local `Cowork Linux VM` and `/tbench` Docker container, followed by every connected computer's granted `workspaceRoots` (`linux-build-box · ~/src/api`, `mac-mini · ~/work/app`).
- **Clear Split Telemetry Strip:**
  - Thread header and per-turn footer show exact provenance:  
    `Agent Q · Inference: linux-5090 (Tailscale · CUDA · 118 tok/s · 2.1 ms RTT) → Tools: MacBook Pro (~/work/openagents) · $0.00`
  - Every tool activity card on a remote execution host clearly tags the host badge (`[linux-build-box] $ cargo test`) so the user never mistakes which machine ran a command.

### 10.2 Settings → Connected Computers & Inference Sharing

- **On a GPU host (Desktop Settings → Local Models / Connected Computers):**
  - Toggle: **"Share Agent Q Inference over Tailscale"** (strictly Tailscale same-owner, never public internet).
  - Idle VRAM unload slider (`Never` / `15 min` / `30 min` / `60 min`).
  - Per-device grant table showing paired devices and independent checkboxes for `Infer`, `Read`, `Operate`, `Terminal` + one-click `Revoke`.
  - **"Set up a Linux GPU Box"** drawer showing the copyable 3-line setup command from §4.4 and live Tailscale discovery refresh.

### 10.3 Slash Commands in Chat

- `/infer` or `/infer list` — Lists local + discovered Tailscale/enrolled inference hosts with GPU, backend, RTT, queue depth, and readiness.
- `/infer <host|local>` — Switches this conversation's inference host (e.g., `/infer linux-5090`, `/infer local`).
- `/infer status` — Shows current split binding, transport kind, RTT, KV `Snapshot B` hit stats, and remote GPU metrics.
- `/infer qualify [host]` — Runs `P1–P6` live qualification on the target inference node and streams measured `tok/s` into chat.
- `/exec` or `/exec list` — Lists local repo + connected computers and their granted `workspaceRoots`.
- `/exec <host|local> [path]` — Switches this conversation's tool execution host/directory (e.g., `/exec local`, `/exec linux-build-box /srv/repo`).

### 10.4 Programmatic Control Parity (`PROGRAMMATIC_CONTROL.md`)

All five programmatic surfaces gain first-class split routing parameters:

1. **TypeScript SDK (`AgentQClient` in `@openagentsinc/agent`):**
   ```ts
   const q = AgentQClient.connectDesktop()
   for await (const ev of q.streamTurn({
     prompt: "Run the failing vitest suite and fix the parser regression",
     inferenceHost: "linux-5090", // Tailscale Linux CUDA box
     executionHost: "local",      // Current local MacBook repo
     cwd: "/Users/you/work/openagents",
     syncUi: true
   })) {
     // Live tokens stream from linux-5090; tool calls run in local repo
   }
   ```
2. **CLI (`oa-desktop agent-q`):**
   ```sh
   oa-desktop agent-q hosts --infer
   oa-desktop agent-q run "Fix parser.ts and run tests" \
     --inference-host linux-5090 \
     --exec-host local \
     --cwd . \
     --stream --sync-ui
   oa-desktop agent-q ui set-routing --inference-host linux-5090 --exec-host local
   ```
3. **Loopback REST + SSE (`/v1/*`):**
   - `GET /v1/agent-q/hosts` — Unified list of discovered inference & execution hosts (Tailscale + DesktopHostHub).
   - `POST /v1/agent-q/sessions/:id/turns` — Accepts optional `inferenceTarget` and `executionTarget`.
   - `POST /v1/ui/control` — Adds `action: "set_inference_target"` and `action: "set_execution_target"`.
4. **OpenAI-Compatible Endpoint (`POST /v1/chat/completions`):**
   - Accepts optional request headers `X-OA-Inference-Host` and `X-OA-Execution-Host` (plus `x_openagents_q` response metadata reporting exact `inferenceHost`, `executionHost`, `transportKind`, `networkRttMs`).
5. **MCP Host Control (`POST /mcp/openagents`):**
   - `ListModels` / `ListConnectedHosts` expose discovered inference & execution hosts; `CreateSession` accepts `inferenceHost` and `executionHost`.

### 10.5 Persistence (`DesktopPrefs` in `apps/desktop/src/main/storage.ts`)

Add four additive preferences to `DesktopPrefs`:
- `agentQDefaultInferenceHostId: string` (`""` / `"local"` default)
- `agentQFailoverPolicy: QSplitFailoverPolicy` (`"ask"` default)
- `agentQSecretEgressPolicy: QSecretEgressPolicy` (`"scrub_secrets"` default)
- `agentQShareInferenceOverTailnet: boolean` (`false` default — strictly opt-in!)

---

## 11. Failure Modes, Resilience & Invariants Matrix

| # | Failure Mode / Edge Case | Required System Behavior |
| :--- | :--- | :--- |
| **F1** | **Tailscale drop / Wi-Fi roam mid-stream** | Controller settles partial output strictly as log-only `assistant/attempt` (`stream_interrupted`), never corrupts `assistant/message` or local repo. If `0` tokens emitted, retries once after `500 ms`. Otherwise obeys `failoverPolicy` (`ask`: shows inline *"Connection to `linux-5090` dropped — [Retry on linux-5090] [Switch to This Mac]"*; `fail_closed`: errors cleanly; `fallback_local`: retries turn locally if installed). **Never** silently falls back to a paid cloud model. |
| **F2** | **Tailscale DERP relay vs. Direct P2P** | Gateway + client inspect `tailscale status --json` (`CurAddr` vs `Relay`) and display `Tailscale Direct (2.1 ms)` vs `Tailscale DERP Relay (48 ms)` in the status badge so high TTFT is immediately explainable. |
| **F3** | **Remote Linux GPU busy or OOM contention** | Slot scheduler queues with live `oa_queue` SSE position updates; if `psionic-qwen4-serve` reports `LM_HW_VRAM_CONTENTION`, gateway surfaces retryable `503 vram_contention` with live `vramFreeGb` rather than marking the node permanently unsupported. |
| **F4** | **Cold Linux GPU wake (idle unloaded)** | `POST /v1/infer/ensure` streams live `[psionic-qwen4-status]` progress (`Loading Qwen4 CUDA weights…`, `Repacking Q4 trunk…`) straight into the Desktop chat transcript (`turn_status` event) before token streaming begins. |
| **F5** | **Cross-OS hallucination (Linux brain, macOS tools)** | System prompt & `<epoch_ledger>` strictly reflect the **`execution` host's** `Step-0` facts (`darwin/arm64`, `/Users/...`). Switching execution host injects `<context_delta kind="execution_host_changed">` and re-runs `Step-0`. |
| **F6** | **Mid-turn steer burn on remote GPU** | `steer()` sends both TCP abort AND `POST /v1/infer/cancel { requestId }`. Gateway cancels loopback upstream immediately; verified remote cancel latency `< 20 ms` on LAN Tailscale. |
| **F7** | **Multi-client KV / workspace-context collision** | Every request carries `X-OA-Session-Key` hashed from `(deviceId, sessionId, execHostId, cwdHash)`. Remote drafter table and prefix cache slots are strictly isolated per session key. |
| **F8** | **Symlink / path traversal escape on remote `FsRead`/`FsEdit`** | `openagents-host` canonicalizes every path with `fs_realpath` and verifies containment inside granted `workspaceRoots` (`ex_path_allowed` / `resolveConfinedWorkspacePath`), returning `outside_workspace` on any escape attempt. |
| **F9** | **Stale or revoked `NIP-HOST` grant** | Host checks `epoch` and `revokedAtMs` on every request (`host_admit`). Revocation returns `403 revoked` / `403 stale_epoch`, terminates active stream within `150 ms`, and Desktop clears cached grant credentials. |
| **F10** | **Local secrets in `.env` sent to remote inference box** | Default `QSecretEgressPolicy = "scrub_secrets"` masks recognized secrets in tool outputs and `/v1/workspace-context` before crossing Tailscale, logging a redaction count in diagnostics without ever printing raw secret values. |
| **F11** | **Unauthenticated exposure on `0.0.0.0` or LAN** | `psionic-qwen4-serve` binds `127.0.0.1` only. `openagents-host` inference gateway binds strictly to `100.64.0.0/10` / `fd7a:115c:a1e0::/48` (never `0.0.0.0`) and enforces `ht_srv_admit_peer` (`tailscale whois` same-owner untagged) + signed `NIP-HOST` `infer` grant. |
| **F12** | **Dual-ownership GPU double-load on Desktop + Daemon machine** | If OpenAgents Desktop already owns a warm `psionic-qwen4-serve` via `~/.openagents/run/qwen4-serve.pid` + `.port`, `openagents-host` proxies to that single loopback instance instead of spawning a second 25 GB process. |

---

## 12. Phased Implementation Roadmap (Waves S0–S5) & Verification Gates

Every wave ends with falsifiable verification commands and real-artifact checks (`AGENTS.md`). **Wave S2 already unlocks the user's headline workflow** (inference streaming from a Tailscale-connected Linux box while executing tools in your current local repo).

### Wave S0 — Schemas, `#authority` Policy Wall & Wire Registry

- **Files to add / update:**
  - `runtime/agent/q_split_routing.coax` (`#authority`, `#test` + `#forall` checks, `0` surviving mutants)
  - `protocols/proto/coder/agent-q-split-route-v1.json`, `host-infer-gateway-v1.json`, `host-workspace-tool-v1.json` + `protocols/proto/registry.json`
  - `packages/shared/src/agent-q-routing.ts`, `packages/shared/src/desktop-host.ts` (add `"infer"` right, `DesktopHostTailnetInfo`, `DesktopHostInferenceSummary`), `packages/shared/src/desktop-host-telemetry.ts`
  - `packages/agent/src/providers/qwen4WorkspaceContext.ts` (policy-gated `resolvePsionicQwen4Endpoint` supporting `loopback`, `tailnet_direct`, `tailnet_https` with SSRF denial tests)
- **Verification Gate:**
  - `./vendor/coax/coax/bin/coax test runtime/agent/q_split_routing.coax --library`
  - `./vendor/coax/coax/bin/coax mutate runtime/agent/q_split_routing.coax --changed origin/main` → **`0` surviving mutants**
  - `./vendor/coax/coax/web/tool.sh wire-check`
  - `pnpm check:packages && pnpm test:packages`

### Wave S1 — Remote Inference Gateway on `openagents-host` (Linux CUDA & macOS Metal)

- **Files to add / update:**
  - `apps/daemon/host-infer.coax` (strict Tailscale-IP bind `:47110`, `ht_srv_admit_peer` + `infer` grant HMAC/Ed25519 verification, loopback proxy to `127.0.0.1:8093`, zero-buffering SSE chunk forwarding + `5 s` `: oa-keepalive`, FIFO slot scheduler + `oa_queue` events, `/v1/infer/cancel`, headless `psionic-qwen4-serve` supervision + idle VRAM unload + Desktop PID reuse)
  - `apps/daemon/host_grants.coax` (add `HA_INFER` right bit), `apps/daemon/host.coax` (`openagents-host infer enable|disable|status|pull|qualify|unload`), `apps/daemon/host-fleet.coax` (publish `tailnet` + `inference` fields in heartbeat), `apps/daemon/install-host-service.sh` (`--with-psionic-cuda`)
  - `vendor/psionic/` (follow-up PR/pin if needed: ensure `psionic-qwen4-serve` honors `X-OA-Session-Key` prefix-cache/workspace-context namespacing and loopback `/v1/cancel` request-id abort)
- **Verification Gate:**
  - `./vendor/coax/coax/bin/coax test apps/daemon/host.coax`
  - Live test on Tailscale-connected Linux CUDA box: `openagents-host infer enable --tailnet-only`, verify `ss -tlnp` binds ONLY `100.x.y.z:47110` and `127.0.0.1:8093` (zero `0.0.0.0`), verify unauthenticated/wrong-owner peer receives refusal, verify `openagents-host infer qualify` passes `P1–P6` with real CUDA `tok/s`.

### Wave S2 — Controller Remote `QLlmRoute` & Local-Repo Split Streaming *(Headline Milestone!)*

- **Files to add / update:**
  - `packages/agent/src/q/remoteInferenceDiscovery.ts` (Tier-1 `tailscale status --json` zero-cloud discovery + Tier-2 `DesktopHostHub` merge + Tier-3 explicit pins + RTT probes)
  - `packages/agent/src/q/remoteQwen4Client.ts` (signed `NIP-HOST` `infer` requests, SSE keepalive handling, `/v1/infer/ensure` progress bridge, `/v1/infer/cancel`, secret scrubbing via shared `secretMasker`)
  - `packages/agent/src/agentQProviderPlugin.ts` (`resolveInferenceRoute(sessionId)` integration, remote `/v1/prefix-prewarm` + `/v1/workspace-context`, remote cancel on steer, clean `assistant/attempt` disconnect handling)
  - `apps/desktop/src/main/desktopRuntime.ts` & `apps/desktop/src/main/desktop.ts` (bypass local sidecar mutex when `inference.kind !== "local"`, wire `Qwen4TelemetryHub` remote-host metadata)
  - `packages/shared/src/qwen4-inference-telemetry.ts` & `apps/desktop/src/main/psionic/qwen4-telemetry-hub.ts`
- **Verification Gate:**
  - `pnpm --dir packages/agent test` & `pnpm --dir apps/desktop test`
  - **Real Cross-Machine E2E:** macOS Desktop talking to Agent Q with `inferenceHost = <Tailscale Linux CUDA box>` and `executionHost = local` (`~/work/openagents`):
    - Verify local `psionic-qwen4-serve` does **not** spawn (`0 MB` local GPU VRAM used).
    - Verify live SSE thoughts, XML `<tool_call>` parsing, local `read`/`edit`/`shell` execution in the Mac repo, remote `/v1/workspace-context` sync, `Snapshot B` `0` intra-epoch invalidations, and `< 20 ms` mid-turn `steer` aborting remote CUDA decode.

### Wave S3 — Remote Execution World (`world.remote-host` & Typed Workspace RPCs)

- **Files to add / update:**
  - `apps/daemon/host-workspace.coax` (typed path-confined `FsRead`, `FsWrite`, `FsEdit`, `FsGlob`, `FsGrep`, `StepZeroProbe` over Tailscale `47109` + Convex fallback)
  - `packages/agent/src/q/seams.ts` & `packages/agent/src/q/remoteExecutionWorld.ts` (`world.remote-host` `QExecutionWorld` implementation)
  - `packages/agent/src/sandbox/remoteHostToolRouter.ts` (`createRemoteHostToolRouterPlugin` using `ctx.tool.transform` + `host-exec.coax` resumable streaming)
  - `packages/agent/src/OpenAgentsEngine.ts` & `packages/agent/src/engine/openCodeLayer.ts` (per-session `QSplitSessionBinding` management, `<context_delta kind="execution_host_changed">` epoch boundary, remote `Step-0`)
- **Verification Gate:**
  - `./vendor/coax/coax/bin/coax test apps/daemon/host-workspace.coax` (including symlink-escape & `..` traversal refusal tests)
  - Real E2E test of all 4 quadrants: Local→Local, Linux→Mac, Mac→Linux, and Linux B→Mac C (including mid-exec Wi-Fi blip resuming `host-exec.coax` byte cursor without lost stdout).

### Wave S4 — `@effect/ui` Split Pickers, Settings, Slash Commands & Programmatic Parity

- **Files to add / update:**
  - `packages/ui/src/ModelPicker.ts`, `apps/web/src/client/components/Composer.ts`, `apps/web/src/client/app/views/mainShellView.ts`, `apps/web/src/client/components/ConnectedRuntimesSection.ts` (Brain & Tools split pills, remote host badges, Settings inference sharing & per-device `infer` grant toggles)
  - `apps/desktop/src/main/storage.ts` (additive `DesktopPrefs`), `apps/desktop/src/main/ipc/desktopMessageRouter.ts` & `session.ts` (`/infer` & `/exec` slash commands, routing IPC)
  - `packages/agent/src/q/programmaticTypes.ts`, `programmaticControl.ts`, `programmaticClient.ts`, `programmaticHttpRouter.ts`, `apps/web/src/standalone/oa-desktop/agent-q.ts`, `packages/agent/src/mcp/hostControlMcpTools.ts`
- **Verification Gate:**
  - `pnpm check:packages && pnpm test:packages`
  - `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test`
  - `pnpm --dir apps/web verify`
  - Packaged Electron build (`apps/desktop/build.sh`) + live UI smoke test switching Brain to a Tailscale Linux host and Tools to the current local repo, streaming a live turn, and verifying `oa-desktop agent-q run --inference-host ... --exec-host local`.

### Wave S5 — Hardening, Multi-Client Stress & `/tbench` Split Verification

- **Deliverables:**
  - Dual-client simultaneous turn stress test against one Linux GPU host (verifying FIFO `oa_queue` events, zero cross-session KV/drafter contamination, and clean steer cancellation).
  - Split `/tbench` run (inference on Tailscale Linux CUDA box, Harbor Docker container on Mac or secondary Linux host) verifying clean snapshot grading and `$0.00` cost accounting.
  - Record empirical latency/throughput receipts under `docs/agent-q/baselines/split-inference-receipt.md` and promote new invariants into `apps/INVARIANTS.md`.
