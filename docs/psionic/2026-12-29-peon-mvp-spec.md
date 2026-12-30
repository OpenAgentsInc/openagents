# Peon MVP Specification — The Tiny Coding Agent in the Browser (`https://peon.openagents.com`)

- **Date:** `2026-12-29`
- **Product & Domain:** **`Peon`** — standalone browser coding agent at **`https://peon.openagents.com`** (`apps/peon-site/` + `@openagentsinc/peon`)
- **Status:** Definitive MVP v0.1 Architecture & Ship Specification (**M1–M4 Shipped & Deployed to GCP Cloud Run `peon-site` + Cloudflare `peon.openagents.com`**)
- **Baseline:** `OpenAgentsInc/openagents` `origin/main` (`ab179fe2fb`), `OpenAgentsInc/coax` (`vendor/coax`), `OpenAgentsInc/psionic` (`vendor/psionic`)
- **Direct Inputs & Audits:**
  - [Peon — The Tiny Coding Agent in the Browser (Forensic Audit & Progressive WebGPU/WASM Blueprint)](./2026-12-29-peon-tiny-browser-coding-agent-audit.md)
  - Conversation `cb806092-1de9-49b8-a3d4-0a64f3d04a15` (`apps/zeratul-site` + `@openagentsinc/coalesce-zeron-gpu`)
  - Conversation `e3b96069-bfd1-4e9f-912f-3ceb5c476213` & completed 6-chapter `vercel-labs/fx` dossier (`v0.0.21` @ `7dbaf978a6`, `investigations/fx/` commit `321f14e`: `FX-01`..`FX-30`, 18 verified defects `FX-D01`..`FX-D18`, 16 adaptations `FX-A1`..`FX-A16`, 8 skips `FX-S1`..`FX-S8`)
  - [Zeratul Constrained Tool Selection & Classifier-First Action Architecture Audit (`#15164`, `#15166`, `#15167`)](./2026-12-29-zeratul-constrained-tool-selection-audit.md)
  - [Mobile Compressed Repo Pack (`OARP1`), CoW Workspace & 1-Request GitHub Sync Spec](../mobile/2026-12-26-mobile-compressed-repo-sandbox-spec.md)
  - [Darklit v2 Design Bible](../design/DESIGN-BIBLE.md)

---

## 1. Product Thesis & First-3-Seconds Experience

**Peon** is **the tiny coding agent in the browser** — a standalone, zero-install, zero-login-required web app at **`https://peon.openagents.com`** engineered from first principles as the browser-native sibling of **Zeratul**.

Unlike cloud-only browser demos that wrap an opaque API key in a slow emulated terminal (`xterm.js`), Peon is a **true Zeratul-class System-One-first agent built natively for the browser**:

1. **Instant First Load (`< 300 ms` TTI, `<= 1.8 MB` initial payload):** Opening `https://peon.openagents.com` drops the visitor straight into a live, focused **Peon Workbench** with zero marketing wall, zero mandatory sign-in, and zero mandatory desktop pairing.
2. **Real Codebases in 1 Click (`OARP1` + Fenix CoW Overlay):** Boots with a curated real slice of `OpenAgentsInc/openagents` (`~1.2 MB` Zstd-compressed `OARP1` pack → `~400` real files + symbol outline + 60 commits) and lets anyone type any public GitHub `owner/repo` to load it in **1 HTTP request** into a Copy-on-Write OPFS workspace with live unified diffs and `< 1 ms` reset.
3. **Real Local In-Browser ML + Seamless Cloud Escalation (Zero Lying UI):**
   - **Mode 1 — `Peon Sandbox` (Instant, `~1.4 MB`, `t = 0 ms`):** Real `#authority` `peon-core.wasm` tools (`repo_map`, `repo_log`, `glob`, `grep`, `read`, `edit`, `write`, `repo_diff`, `repo_reset`, `js_eval` Worker), `#authority` secret scrubbing, live CoW diffs, OPFS session persistence, and `/trace` export.
   - **Mode 2 — `Peon Hybrid` (`+~75 MB` zstd wire / `~98 MB` OPFS cache):** Real in-browser **S1 `Zealot-96M` (`FeZealotQ8` + `ZCT1` cartridges) on WebGPU** (`~4–18 ms`/pass; WASM SIMD128 fallback) performs local BIO secret redaction, routing, file ranking, and verification *before* compiling a `<= 4K` crafted micro-context for Cloud **`openagents/pq4a`** via `https://openagents.com/api/v1` (rate-limited anonymous demo quota or OpenAgents sign-in).
   - **Mode 3 — `Peon Offline` (`+~330 MB` zstd wire / `~365 MB` OPFS cache):** 100% airplane-mode standalone coding agent adding **S2 `Qwen3-0.6B-Q4_0` on WebGPU** (`70–130 tok/s` desktop), grammar-locked by `#authority` `peon-core.wasm` (Stage A closed-enum logit scoring → Stage B `JsSchema` jump-forward with grounded repo paths → Stage C `forbid_tool_open`). Zero network calls after cache warm.

---

## 2. Lessons Learned from `vercel-labs/fx` (`e3b96069`) — Adopt vs. Reject Matrix

Conversation `e3b96069-bfd1-4e9f-912f-3ceb5c476213` audited `vercel-labs/fx` (`v0.0.21` @ `7dbaf978a6`, `libfx`, `fx-core.wasm`, `fx-term.wasm`, `fx.sh/try`). That audit gives Peon an exact blueprint of **what works brilliantly in a browser agent** and **which `fx` traps Peon must structurally eliminate from Day 1**.

### 2.1 High-Leverage Patterns Peon Adopts (Upgraded onto `#authority` Coax + Effect 4.2.0)

| # | Proven Pattern in `vercel-labs/fx` (`e3b96069`) | How Peon Adopts & Upgrades It |
| :-: | :--- | :--- |
| **1** | **Pure, zero-I/O kernel state machines (`step(state, event) -> Decision`)** (`LiveSteering`, `Recovery`, `Continuation`, `Quiesce`, `ToolRepair`) | Author in **`0`-mutant `#authority` Coax** (`zeratul-local-loop.coax`, `peon-steering.coax`, `peon-recovery.coax`, `peon-tool-repair.coax`, `qwen4/constrained-decode.coax`) and compile to a single synchronous **`peon-core.wasm`** reactor. |
| **2** | **Strict CI byte ceilings & lazy subpath barrels** (`sdk/tests/package-size-ceilings.json`, `sdk/browser.js` separating agent vs. terminal) | Enforce hard CI ceilings (`peon-core.wasm <= 180 KB` gz — **`12×` smaller** than `fx-core.wasm`'s `2.28 MiB` ceiling — and `@openagentsinc/peon` JS+WGSL `<= 65 KB` gz). Split `@openagentsinc/peon/{core,zealot,qwen3,repo}` so Tier 0 never pulls ML kernels until requested. |
| **3** | **Content-hashed immutable assets + streaming WASM compile** (`sdk/scripts/package-term-demo.mjs`, `wasm-module.js`) | `apps/peon-site/scripts/deploy-cloudrun.sh` builds content-hashed Vite assets and serves `application/wasm` with `Cache-Control: public, max-age=31536000, immutable` directly from the standalone Node 24 Cloud Run server for `WebAssembly.instantiateStreaming()`. |
| **4** | **Append-only CRC32C session journal + 64 KiB snapshots + 300 ms debounced draft autosave** (`session_manager`, `draft_saver.zig`) | Persist every Peon thread in **OPFS (`peon-sessions/<id>/log.jsonl` + `snapshot.bin` + `draft.json`)** so reloading or closing the tab restores threads, CoW edits, and unsent drafts with zero data loss and crash-safe ambiguous-tool recovery (`idempotent: boolean` per tool). |
| **5** | **Live mid-turn steering + `Fast Talker` over `task_snapshot`** (`live_steering.zig`, `talker.zig`, `task_snapshot.zig`, **`FX-A4`**) | `peon-steering.coax` maintains a bounded FIFO steering queue (`max_inputs = 16`, `max_queued_bytes = 64 KiB`, `0` mutants) admitted cleanly at step boundaries without incrementing round count. In M2+, local **S1 `Zealot-96M` (`4–18 ms`) acts as Peon's `Fast Talker`** over a bounded `task_snapshot` (`<= 24` redacted facts, `<= 256 B` each, zero full history) classifying mid-turn user input into strict `status` (answers immediately without interrupting S2!), `redirect` (queues into `peon-steering.coax`), or `clarify` (non-blocking inline card). |
| **6** | **6-pass validate-then-repair tool args + O(N) rolling-hash `RepetitionDetector` + 3-stage `request_deadlines` + `SaveBeforeSend` crash-loop guard** (`tool_repair.zig`, `sse.zig`, `request_deadlines.zig`, `recovery.zig`, **`FX-A6`, `FX-A12`**) | `peon-tool-repair.coax` runs pure validate-then-repair coercion (never mutating valid args). `peon-recovery.coax` adds: (a) **`O(N)` lazy `16 KiB` ring-buffer `32 B` rolling-hash `RepetitionDetector`** (`scan_budget_per_byte = 8`, period `1..8192 B`, `8 KiB` cut relaxing to `64 KiB` only after 2 identical SHA-256 `cutFingerprint` cuts) guarding *both* local `0.6B` WebGPU decoding and Cloud SSE streams; (b) monotonic 3-stage `request_deadlines` (`connecting → awaiting_head → streaming`, saturating clock safe across laptop sleep); and (c) **32-byte OPFS `SaveBeforeSend` marker** (`crash_loop_after = 3`) so WebGPU device-lost/OOM tab crashes never loop infinitely on reload. |
| **7** | **Private client-only `/trace` export + unified strict RFC 3986/WHATWG URL redactor + `maskSecretsAndPieces` + `RULES S8` control-char escaping** (`trace_report.zig`, `url_reader.zig`, `text_utils.zig`, **`FX-A8`**) | One-click `/trace` downloads a sanitized local JSONL diagnostic bundle (never auto-uploaded!). Combines `#authority` `secret-scrub.coax` + S1 `Zealot-96M` BIO redaction + display-fragment re-masking (`maskSecretsAndPieces`) + a **strict RFC 3986/WHATWG intersection URL redactor** (`[redacted URL]` on unparseable URLs, scrubbing userinfo, key-bearing paths including Google `1//0`, and query/fragment tokens) + `RULES S8` C0/DEL/C1 escaping before journal persistence or rendering, and completely omits `web_fetch` URLs/bodies. |
| **8** | **Zero-LLM post-compaction/synthesis citation & exact-value linter + pinned `RFDSO` rules + lossless BM25 tool archive** (`lint.zig`, `ledger.zig`, `records.zig`, **`FX-A1`**) | Complement `ZllWorkingMemory` (`<= 4K` active micro-context) with a pinned user-rules slot (`R`), lossless OPFS tool-output archive (`read_tool_result` by ID or BM25), AND a **pure zero-LLM deterministic linter in `peon-core.wasm`** that verifies every cited file path, line number, `>= 3`-digit exact value, backticked symbol, and failed-tool truth against real tool outputs before rendering S2's final answer — appending `[check: ...]` or triggering repair at `0` token cost (especially high leverage for local `0.6B` WebGPU!). |
| **9** | **Deterministic control-tag escaping + two-lane frozen KV-cache prefix stability for `Peon Hybrid`** (`carryContextNotes`, `sent_rules.zig`, `effort_anchor.zig`, **`FX-A2`**) | Escape `<|`, `<tool_call>`, `<scoped-rules>`, and `<peon-context>` in untrusted outputs inside `peon-core.wasm`. For `Peon Hybrid` (`openagents/pq4a`), keep Turn-0 instructions, workspace-relative `AGENTS.md` (with `same-as` dedup stubs + Wyhash `sourceStamp` tail deltas), frozen `ToolboxMenu`, and frozen `EffortAnchor` byte-immutable across rounds for 100% Cloud KV-cache hits (explicitly skipping background `CacheWarming` pings so browser tabs never burn anonymous demo quota). |
| **10** | **Optional cryptographic `edit_range` SHA-256 anchors + deterministic `tool_call_ids`** (`edit_range.zig`, `tool_call_ids.zig`, **`FX-A9`, `FX-A14`**) | `read(path, for_edit=true)` optionally emits `v1:<start>:<count>:<sha256>` binding `(canonical_path, file_sha256, start_line, line_count)` so `edit` verifies exact preimage integrity with zero stale-line drift (plus 1-shot `unescapeCarried` `&lt;`→`<` retry when raw match count is 0). Portable `[A-Za-z0-9_-]{1,64}` tool call IDs pass through zero-alloc while non-portable IDs hash deterministically and `provider_executed` IDs stay untouched. |
| **11** | **Bidirectional Tear + planted-bug self-checks & tamper-resistant base-commit `+32 KiB` size ratchets** (`tests/tla/drivers`, `scripts/binary_size.py`, `ci/arch-v2`, **`FX-A7`**) | Every Peon `@anomaly/tear` model suite carries a harness-only planted bug verified to FAIL under `--plant-bug` (already enforced on M1 `peonJournalCrash.tear.ts`), and CI enforces hard byte ceilings + a **`+32 KiB` PR growth guard** on `peon-core.wasm` and `apps/peon-site` assets evaluated from the base commit. |

### 2.2 Critical `fx` Limitations & Defects Peon Structurally Eliminates

| # | Observed `fx` Limitation / Defect (`e3b96069`) | Peon Structural Fix |
| :-: | :--- | :--- |
| **1** | **JSPI (`WebAssembly.Suspending`) locks `fx-core.wasm` to Chrome/Edge 137+ — completely broken on Safari, iOS Safari, and Firefox.** | **`peon-core.wasm` uses ZERO JSPI and ZERO WASI async imports.** It is a pure synchronous reactor (`peon_step(...)`) called by an async Effect TS driver inside `PeonWorker`. Works across **100% of browsers (Chrome, Safari macOS/iOS, Firefox, Edge)** with zero flags and zero COOP/COEP headers. |
| **2** | **Stale `Uint8Array` view held across async suspension (`fx` Defect #2) + unchecked linear-memory writes (`fx` Defect #7).** | Because `peon-core.wasm` never suspends, JS copies inputs in and outputs out synchronously within a single checked slice helper (`checkedView(mem, ptr, len)`), re-acquiring `memory.buffer` on every call. |
| **3** | **`5.33 MiB` `fx-term.wasm` VT100 emulation inside `xterm.js`, exposing only 1 browser tool (`shell`), sequential-only tool calls, and `gitAvailable: false`.** | **Native Coalesce + Effuse browser workbench** (`#000000` / `#03060b` Darklit/UNN, real file explorer, inline GPU/DOM unified diff cards, native IME/a11y composer) + **16 real in-browser tools** with **parallel read-only batching** (`Promise.all`) + real `OARP1` CoW git diffs & 1-request `github_sync`. |
| **4** | **Zero local ML in browser (`fx.sh/try` cannot run offline and requires cloud API key; `term-demo.html` reads `FX_API_KEY` from `localStorage` — XSS risk, `fx` Defect #8).** | **Real local WebGPU ML (`Zealot-96M` S1 + `Qwen3-0.6B-Q4_0` S2)** runs 100% offline in `PeonWorker`. Cloud `openagents/pq4a` auth uses HttpOnly session cookies or anonymous IP-throttled edge proxy on `peon.openagents.com` — **never `localStorage` API keys**. |
| **5** | **Unbounded append-only context requires frontier LLMs + 6-layer KV-cache + 80% compaction.** | **Zeratul-class `<= 2K–4K` External Working Memory (`zeratul-local-loop.coax`)** compiles a surgical micro-context every round so a **`365 MB` `0.6B` local model** (or ultra-cheap Cloud `PQ4A`) solves real codebase tasks cleanly. |
| **6** | **Default fail-open `auto` LLM permission reviewer with zero OS sandbox (`FX-D01`, `FX-D02`, `FX-S1`).** | **Skip completely.** Peon's default is `bypassPermissions` (`AGENTS.md` Rule 1) inside real browser origin + OPFS CoW + isolated `Blob` Worker (`connect-src 'none'`) containment — zero hidden reviewer latency/cost and zero fail-open classifier downgrades. |
| **7** | **WASM `ReleaseSmall` silently dropping runtime safety checks (`FX-D16`), single-alloc `512 MiB` blob copy (`FX-D14`), CRLF `SKILL.md` silent drop (`FX-D11`), & missing `redirect: "manual"` (`FX-D17`).** | `peon-core.wasm` keeps Coax `#authority` bounds/overflow checks compiled in (`33.5 KiB` raw even WITH checks!); OPFS weight/repo copies stream in `<= 8 MiB` chunks; all `AGENTS.md`/`SKILL.md` frontmatter parsers normalize `\r\n`→`\n`; `/api/peon/github-tarball` and Edge `web_fetch` enforce `redirect: "manual"` + strict IPv4/IPv6 public-address SSRF checks. |

---

## 3. Standalone System Architecture (`https://peon.openagents.com`)

```mermaid
flowchart TB
    subgraph BROWSER["Browser Tab — https://peon.openagents.com (Zero JSPI · Zero COOP/COEP · 100% Chrome/Safari/Firefox)"]
        UI["apps/peon-site · Coalesce + Effuse SSR Workbench\n(Darklit/UNN · File Tree · Inline Diff Cards · Accessible Composer · WebGPU Ring/Telemetry Canvas)"]
        CLIENT["PeonClient (Effect 4.2.0 Stream · Mid-Turn Steering · 300 ms Draft Autosave)"]
        UI <--> CLIENT

        subgraph WORKER["Dedicated PeonWorker (Web Worker — Zero Main-Thread Jank)"]
            CORE["peon-core.wasm (<= 180 KB gz · 0 WASI imports · 0 JSPI)\n#authority zeratul-local-loop + qwen4/constrained-decode + peon-{steering,recovery,tool-repair} + secret-scrub + gguf-header + pmc_zstd"]
            REPO["PeonRepoPackWorkspace + PeonToolRuntime\n(16 Canonical Tools · Parallel Read Batching · OARP1 + OPFS CoW Overlay · BM25 Archive)"]
            S1["Tier 1: PeonZealotHost (WebGPU 10 WGSL Kernels / WASM SIMD128)\nZealot-96M ZQ8 + ZCT1 Cartridges (~4-18 ms/pass · BIO Redact · Route · Action · Evidence · Verify)"]
            S2["Tier 2: PeonQwen3Host (WebGPU 9 WGSL Kernels · <= 64 MiB Buffer Shards)\nQwen3-0.6B-Q4_0 (~365 MB OPFS · 70-130 tok/s · Stage A/B/C Constrained)"]
            CORE <--> REPO
            CORE <--> S1
            CORE <--> S2
        end

        JSW["Isolated Blob Web Worker (js_eval · connect-src 'none' · 2 s Hard Terminate)"]
        OPFS[("OPFS Persistence\n• peon-models/cas/<sha256> (Ed25519 + SHA-256 Verified)\n• peon-repos/<repoKey>/{base.oarp1, overlay/, whiteouts.json}\n• peon-sessions/<id>/{log.jsonl, snapshot.bin, draft.json, archive/}")]

        CLIENT <--> WORKER
        REPO <--> JSW
        WORKER --- OPFS
    end

    subgraph CLOUDRUN["https://peon.openagents.com (GCP Cloud Run `peon-site` · Global HTTPS LB · apps/peon-site)"]
        STATIC["SSR HTML + Content-Hashed JS/CSS + `application/wasm` (`peon-core.wasm`)"]
        TAR["GET /api/peon/github-tarball (Public Repo 1-Req Stream · <= 25 MiB · SSRF-Safe)"]
        CHAT["POST /api/peon/chat (Cloud Run Proxy -> openagents.com/api/v1)"]
        MAN["GET /api/peon/models/manifest.json (Pinned SHA-256 Weight Catalog)"]
    end

    subgraph CLOUD["OpenAgents Cloud & Immutable Model CDN"]
        OA["https://openagents.com/api/v1/chat/completions\n(openagents/pq4a · pq4a-confidential · strict: true)"]
        CDN["CORS-Enabled Immutable Model CDN (releases.openagents.com/models + HF Mirror · HTTP Range)"]
    end

    BROWSER --> CLOUDRUN
    CHAT --> OA
    WORKER -. "Streaming 8 MiB Range Fetch (1st Visit Only)" .-> CDN
```

### 3.1 Workspace Layout (New Packages & Directories)

Following `AGENTS.md` (Effect `4.2.0` TS + single-source `#authority` Coax + zero React):

```text
runtime/local/peon/
  peon-steering.coax               # #authority FIFO mid-turn steering FSM (0 mutants)
  peon-recovery.coax               # #authority jittered backoff, runaway cut, crash-loop guard (0 mutants)
  peon-tool-repair.coax            # #authority validate-then-repair JSON arg coercion (0 mutants)
  peon-core-face.c                 # C11 freestanding WASM ABI linking all Coax units + pmc_zstd.c
  build-peon-wasm.sh               # coax c --freestanding + clang --target=wasm32 + wasm-opt -Oz -> peon-core.wasm

packages/peon/                     # @openagentsinc/peon (reusable browser coding-agent SDK)
  package.json                     # Subpaths: ., ./core, ./repo, ./zealot, ./qwen3, ./worker
  src/
    core/
      peonCoreWasm.ts              # Checked-bounds sync reactor wrapper (0 JSPI, 0 stale views)
      opfsJournal.ts               # CRC32C append-only log.jsonl + 64 KiB snapshots + 300 ms draft.json
      traceExport.ts               # Private local /trace JSONL + maskSecretsAndPieces
    repo/
      oarp1Codec.ts                # OARP1 header/slice reader + pmc_zstd decompress + symbol extractor
      peonRepoWorkspace.ts         # OPFS Base + Fenix CoW overlay + unified diff + 1-req github_sync
      toolArchiveBm25.ts           # Lossless tool-result archive + BM25 read_tool_result
    tools/
      peonToolRuntime.ts           # 16 canonical tools + parallel read batching + idempotency metadata
      jsEvalSandbox.ts             # Isolated Blob Web Worker (connect-src 'none', 2 s kill, repo.* API)
    storage/
      opfsWeightCas.ts             # Ed25519 manifest + streaming SHA-256 + HTTP Range OPFS CAS
    zealot/
      zealotBpe.ts                 # zealot-bpe-32k.zbpe tokenizer
      zealotWgsl.ts                # 10 WGSL compute kernels (ZQ8 + ZCT1 LoRA superposition)
      zealotWebGpu.ts              # WebGPU Worker executor (< 26 MB max buffer) + WASM SIMD128 fallback
    qwen3/
      qwen3Bpe.ts                  # Qwen3 GPT-2 byte-level BPE tokenizer
      qwen3Wgsl.ts                 # 9 WGSL compute kernels (Q4_0 / Q8_0 / Q6_K, <= 64 MiB shards)
      qwen3WebGpu.ts               # Streaming 8 MiB OPFS->VRAM loader + Stage A/B/C constrained loop
    worker/
      peonWorker.ts                # Dedicated Web Worker orchestrating Tiers 0..3
      peonClient.ts                # Main-thread Effect Stream client + typed event contract
      cloudPq4aClient.ts           # Strict-schema client for /api/peon/chat -> openagents.com/api/v1
  tests/
    peonCoreParity.test.ts         # Bit-exact parity: peon-core.wasm vs native coax test
    peonJournalCrash.tear.ts       # @anomaly/tear DST: crash/reload at every step k
    peonToolsAndCow.pbt.test.ts    # @anomaly/tear PBT: CoW overlay, path confinement, diff/reset
    peonZealotParity.test.ts       # WebGPU/WASM Zealot vs native pmc_zealot (cos >= 0.9999)
    peonConstrainedLoop.test.ts    # Adversarial Stage A/B/C (0 hallucinated tools, 0 empty replies)

apps/peon-site/                    # Standalone site deployed to https://peon.openagents.com
  bootstrap/app.ts                 # CoalesceApp + Effuse SSR (effect/ui/html, zero React)
  scripts/cloudrunMain.ts          # Standalone Node 24 ESM Cloud Run server entrypoint
  scripts/deploy-cloudrun.sh       # Builds dist/ + peon-server.mjs -> Cloud Build -> Cloud Run `peon-site`
  scripts/build-demo-pack.mjs      # Builds public/demo/openagents-peon-demo.oarp1.zst (~1.2 MB)
  src/
    App.ts                         # Full-viewport Darklit/UNN Peon Workbench (file tree, thread, diff, composer)
    components/                    # Psionic Sans/Mono chrome, WebGPU Ring/Telemetry strip, Model Drawer
    api/                           # Edge route handlers: /api/peon/{chat,github-tarball,models/manifest.json}
```

---

## 4. Detailed Technical Specification

### 4.1 `peon-core.wasm` — Synchronous `#authority` Reactor (`<= 180 KB` gz, `0` JSPI)

`peon-core.wasm` links six verified C11/`#authority` units with `0` WASI imports and `0` async suspension:

| Compiled Unit | Exports Exposed to `PeonWorker` | Key Guarantee |
| :--- | :--- | :--- |
| `runtime/local/mobile/zeratul-local-loop.coax` | `zll_plan_round`, `zll_admit_tool_call`, `zll_record_tool_outcome`, `zll_wm_*`, `zll_compile_micro_context` | Closed 17-tool enum, `<= 4,096` tok micro-context, guaranteed `FORCE_ANSWER`, duplicate cycle breaker |
| `vendor/psionic/psionic/lib/qwen4/constrained-decode.coax` + `json-schema.coax` | `q4_js_compile`, `q4_js_step`, `q4_js_mask_vocab`, `q4_js_jump_forward`, `q4_tt_*` | `0%` invalid tool names, `0%` malformed JSON args, grounded repo-path enums, `forbid_tool_open` |
| `runtime/local/peon/peon-steering.coax` | `peon_steer_push`, `peon_steer_take_at_boundary`, `peon_steer_confirm` | Strict FIFO mid-turn steering without losing inputs across reload |
| `runtime/local/peon/peon-recovery.coax` | `peon_rec_step`, `peon_rec_check_runaway`, `peon_rec_deadline_phase`, `peon_rec_crash_guard` | Bounded backoff, `O(N)` rolling-hash 8 KiB/64 KiB `RepetitionDetector`, monotonic 3-stage `request_deadlines`, OPFS `SaveBeforeSend` `crash_loop_after = 3` |
| `runtime/local/peon/peon-tool-repair.coax` | `peon_repair_tool_args`, `peon_lint_citations` | Pure validate-then-repair for Cloud S2 tool calls (never mutates valid JSON) + zero-LLM post-synthesis citation/value/failed-tool linter (`FX-A1`) |
| `runtime/local/kernels/{secret-scrub,gguf-header,fuzzy-kernel}.coax` + `pmc_zstd.c` | `peon_scrub_secrets`, `peon_redact_url`, `peon_validate_gguf`, `peon_fuzzy_rank`, `peon_zstd_decompress` | Zero-copy header validation, secret + RFC 3986/WHATWG URL redaction (`FX-A8`), `RULES S8` control-char escaping, fast `OARP1`/`.zq8.zst` decompression |

**Memory-safety invariant (eliminating `fx` Defects #2 & #7):**
- Every call into `peon-core.wasm` copies input into a fixed scratch region, executes synchronously, checks return status `< 0` for error codes, and copies output out **before** returning to any `await`. No `Uint8Array` view into `WebAssembly.Memory` ever survives across a microtask boundary.

### 4.2 The 16-Tool Browser Surface (`PeonToolRuntime`)

Peon matches the exact 17-entry closed enum in `zeratul-local-loop.coax` (`ANSWER = 0` + 16 canonical tools), plus internal `read_tool_result` archive recall:

| Tool | Idempotent? | Parallel Batch? | Browser Implementation |
| :--- | :---: | :---: | :--- |
| `repo_map` | Yes | Yes | `< 1 ms` manifest + directory counts + pre-extracted `s[]` symbol outline from `OARP1` + CoW overlay |
| `repo_log` | Yes | Yes | `< 1 ms` filterable log over `OARP1` `recentCommits[]` (60 commits) |
| `list_dir` | Yes | Yes | Merges `OARP1` Base + OPFS CoW overlay + `whiteouts.json` |
| `glob` | Yes | Yes | Full-repo fuzzy-ranked search via `peon_fuzzy_rank` (no 60-file cap) |
| `read` | Yes | Yes | Line-ranged read (`start_line`, `end_line`) from CoW overlay or `OARP1` slice; optional `for_edit: true` emits `v1:<start>:<count>:<sha256>` anchor (`FX-A9`) |
| `grep` | Yes | Yes | Full-repo substring/regex scan over all tracked files (capped at `64 KiB` UTF-8-safe preview; full output archived for `read_tool_result`) |
| `write` | No | Serial | Writes to OPFS CoW overlay `overlay/<relPath>`, returns unified diff hunk |
| `edit` | No | Serial | Exact unique match replace in CoW overlay (verifying optional `edit_range` SHA-256 anchor + 1-shot `&lt;`→`<` retry), returns unified diff hunk (`@@ -a,b +c,d @@`) |
| `delete` | No | Serial | Deletes overlay file + records tombstone in `whiteouts.json` |
| `repo_diff` | Yes | Yes | Generates full `git diff`-compatible unified patch across all CoW changes vs. Base `OARP1` |
| `repo_reset` | No | Serial | Wipes one file or entire CoW overlay + `whiteouts.json` in `< 1 ms` |
| `github_sync` | No | Serial | 1 GET `/api/peon/github-tarball?repo=owner/name&ref=main` → browser `DecompressionStream('gzip')` + `ustar`/PAX parser → compiles `OARP1` in OPFS + mounts immediately |
| `exec_vm` | Yes | Yes | Deterministic bytecode/JSON/math/hash verifier inside `peon-core.wasm` |
| `js_eval` | Yes | Serial | Isolated `Blob` Web Worker (`connect-src 'none'`, read-only `repo.*` RPC bridge, hard `2 s` `worker.terminate()`) |
| `device_status` | Yes | Yes | Reports WebGPU adapter, `maxStorageBufferBindingSize`, `shader-f16`/`subgroups`, OPFS usage, loaded S1/S2 models, and active repo summary |
| `web_fetch` | Yes | Yes | Read-only public HTTPS fetch via SSRF-safe edge proxy (`<= 128 KiB`, HTML-to-Markdown stripped, control-tag escaped; URL/body omitted from `/trace`) |

- **Default permission mode (`AGENTS.md` contract):** `bypassPermissions` (`Allow all`) for all sandboxed browser tools (workspace is inherently isolated in OPFS CoW overlay; zero host filesystem access!). Users can export their CoW changes as a downloadable `.patch` file (`git apply`) at any time.

### 4.3 Cloud Run HTTP API Routes on `https://peon.openagents.com`

Served directly by the standalone Node 24 Effuse/Coalesce server on GCP Cloud Run (`peon-site`, `us-central1`, `openagentsgemini` — zero Vercel / zero edge functions):

| Route | Purpose | Security & Rate-Limit Contract |
| :--- | :--- | :--- |
| `GET /up` | Health check | Returns `200 OK` `{ ok: true, service: "peon-site" }`. |
| `GET /api/peon/models/manifest.json` | Signed model pack catalog | Returns Ed25519-signed JSON with exact byte counts, SHA-256 hashes, and CORS CDN URLs (`releases.openagents.com/models/` + HF mirror) for `zealot-gate-96m-q8-v1`, `ZCT1` cartridges, and `Qwen3-0.6B-Q4_0.gguf`. |
| `GET /api/peon/github-tarball` | 1-request public repo loader (`github_sync`) | Validates `owner/repo` regex (`^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$`), fetches `https://codeload.github.com/<owner>/<repo>/tar.gz/<ref>` with `redirect: "manual"` (explicitly allowing only `codeload.github.com`), enforces `<= 25 MiB` streaming cap, `0` user cookies/tokens forwarded, IPv6 `/64` rate limit. |
| `POST /api/peon/chat` | Cloud S2 proxy (`Peon Hybrid`) | Routes **strictly** to `https://openagents.com/api/v1/chat/completions` (`openagents/pq4a`, `strict: true` tool schemas). Supports authenticated OpenAgents HttpOnly session cookie OR anonymous IPv6 `/64` rate-limited demo turns (`max_tokens <= 1024`, `<= 32 KiB` body, zero direct Google API calls, zero `localStorage` keys). |

### 4.4 UI / UX Design for `https://peon.openagents.com` (`DESIGN-BIBLE.md` Compliant)

Peon is a **tool-first coding workbench**, not a marketing brochure:

- **Ground & Typography:** `#000000` / `#03060b` obsidian ground, `#6bc3d8` ice cyan active accents, **`Psionic Sans`** (`PsionicSans-Variable.woff2`) for all UI chrome, **`Psionic Mono`** (`PsionicMono-Variable.woff2`) strictly for code, unified diffs, and telemetry numbers. Zero ALL-CAPS UI chrome labels, zero `■` bullets, zero rest descriptions, `"Log in"` (never `"Sign in"`).
- **3-Zone Workbench Layout (Desktop) / Compact Stacked Tabs (Mobile):**
  1. **Top Status Strip (`44 px`):** `Peon` mark · Active Repo Pill (`OpenAgentsInc/openagents` + `Load GitHub repo`) · **Honest Mode Switcher Pill** (`Sandbox` · `Hybrid` · `Offline` with live OPFS cache progress ring) · `Diff (N)` badge + `Download .patch` · `/trace` export · Optional `Log in`.
  2. **Left Collapsible Rail (`260 px` desktop, drawer on mobile):** Instant fuzzy file search (`peon_fuzzy_rank`) + `OARP1` file tree with CoW modified (`M`), added (`A`), deleted (`D`) indicators + active S1 `Zealot-96M` cartridge toggles (`route`, `action.v1`, `flag-sec`, `evidence`, `meta-attn`, `verify`).
  3. **Main Split Stage:**
     - **Left/Center — Thread & Composer:** Streaming Markdown replies, coalesced tool-call cards (expandable), inline **unified diff cards** with syntax-clear green/red hunks, live S1/S2 telemetry drawer (`Info`: backend, `ms`, `tok/s`, crafted context tokens, redacted spans), and an accessible native DOM composer (native IME, clipboard, `Enter` submit, mid-turn live steering while Peon is running, `Esc` abort).
     - **Right Contextual Inspector (opens on file/diff click):** Clean read-only/CoW code viewer or unified diff viewer (`Psionic Mono`, line numbers, 1-click `Reset file`).
- **Pure-GPU Visual Accents:** Embeds lightweight `@openagentsinc/coalesce-zeron-gpu` WebGPU `Ring` / `VoiceWave` / `EffortField` status canvas strictly as a tiny non-blocking ambient indicator (never hijacking text selection, IME, or accessibility of the coding workbench!).

---

## 5. MVP v0.1 Ship Cut & Milestones (`M1–M4`)

### 5.1 Strictly IN MVP v0.1 vs. Deferred to v0.2+

| Scope | Included in MVP v0.1 (`https://peon.openagents.com`) | Deferred to v0.2+ |
| :--- | :--- | :--- |
| **Control Plane & Storage** | `peon-core.wasm` (`<= 180 KB` gz, `0` JSPI), OPFS `log.jsonl` + snapshots + 300 ms `draft.json`, `/trace` export, mid-turn steering | Multi-tab sync / cloud session sync across devices |
| **Repo & Tools** | Curated `~1.2 MB` `OARP1` demo pack, 1-request public `github_sync`, OPFS CoW overlay, `.patch` download, all 16 tools + `js_eval` Worker + BM25 `read_tool_result` | Private GitHub OAuth writeback / PR push (`git_push`), WASI `sqlite3.wasm` / `tree-sitter.wasm` cartridges |
| **S1 System One** | Real `Zealot-96M` (`ZQ8` + 8× verified orthogonal `ZCT1` cartridges incl. `oa.zealot.action.v1.1` & `oa.zealot.peon-steer.v1` M2 `Fast Talker`, see §5.3) on WebGPU Worker (`4–18 ms`/pass) + WASM SIMD128 fallback + OPFS streaming CAS | QAT-trained `zealot-gate-96m-q4-v1.zq4` for `ZCT1` cartridges (Wave 103 PTQ `53.36 MB` raw passed gate-only `0.999844` cos, failed `ZCT1` `<= 0.5 pp` gate so `ZQ8` stays canonical for M2), `coax wgsl --computes` single-source ML shader emission |
| **S2 Reasoner** | **Hybrid** (`openagents/pq4a` backed by `orth_v35_a070` `129/200` via `/api/peon/chat` → `openagents.com/api/v1`) **AND** **100% Offline `Peon-0.6B-v1-Q4_0.gguf`** (**SHIPPED to GCS in Chip #1 Wave 102**: `340,843,904` B / `325.1 MiB`, `19/20 = 95.0%` vs stock `Qwen3-0.6B` `7/20 = 35.0%`, `100%` valid tool calls & schema, `1.77 MB` max layer buffer `<< 64 MiB`, WebGPU 9 WGSL kernels, Stage A/B/C constrained) | Optional `Dragoon-Tassadar`/`Apply` `half_1408` (`~115 MB` Q4), `Qwen3.5-0.8B` / `Qwen3-1.7B` Pro model switcher, local Mac `psionic-code` daemon pairing, Peon subagents |

### 5.2 Execution Milestones (`M1–M4`)

| Milestone | Deliverables | Concrete Acceptance Gate |
| :--- | :--- | :--- |
| **M1 — `peon-core.wasm` + `OARP1` CoW Workbench** *(**SHIPPED @ `ab179fe2fb`**)* | Author `#authority` `peon-{steering,recovery,tool-repair}.coax` (`0` surviving mutants), build `peon-core.wasm` (`<= 180 KB` gz, `0` WASI imports, `0` JSPI); implement `PeonRepoPackWorkspace`, `PeonToolRuntime` (16 tools, parallel reads, `js_eval` Blob Worker), OPFS journal + `/trace`, and `apps/peon-site` Darklit/UNN workbench. | **Verified @ `ab179fe2fb`:** `peon-core.wasm` = **33,548 B raw / 15,655 B gz** (`0` WASI, `0` JSPI); `0` surviving mutants across all 3 `.coax` FSMs (`377/377` killed); initial page payload **~225 KiB** (86.5 KiB JS gz + 2.1 KiB CSS gz + 15.6 KiB wasm gz + 121.3 KiB demo pack); Vitest + Tear PBT (`8/8`) + Tear crash-recovery (`50/50` `--fixed`, planted bug caught in 3 steps); live headless Chrome E2E & OPFS reload persistence green. |
| **M2 — Real In-Browser S1 `Zealot-96M` WebGPU + CPU Fallback + `Fast Talker`** *(**SHIPPED**)* | Implemented `ZQ8V0001` parser, exact `zealot-bpe-32k.zbpe` tokenizer, `ZCT1` surgical L4..L14 Q/O LoRA cartridges, 7 core-WGSL compute shaders + exact CPU fallback (`packages/peon/src/zealot/`), streaming `<= 8 MiB` OPFS CAS (`packages/peon/src/storage/opfsWeightCas.ts`), and S1 `Fast Talker` (`status \| redirect \| clarify` over bounded redacted `task_snapshot`, `FX-A4`). | **Verified on real weights:** `zealot-gate-96m-q8-v1.zq8` (`95,171,520 B`) + real `oa.zealot.flag-sec.v3.4.zct1` cartridge pass Vitest (`<|cand|>` permutation delta `< 1e-4`, `0` NaN/Inf) AND live headless Chrome Apple Silicon Metal-3 WebGPU (`22.1–22.6 ms`/pass, `< 25 ms` gate); page reload hits OPFS CAS (`cachedHit: true`, `0 B` network). |
| **M3 — Peon Hybrid (`PQ4A`) + 100% Offline S2 (`Qwen3-0.6B` WebGPU) + Linter & Runaway Guards** *(**SHIPPED**)* | **M3a:** Wired `POST /api/peon/chat` → `https://openagents.com/api/v1/chat/completions` (`openagents/pq4a`) with pre-egress `maskSecretsAndPieces` + S1 BIO redaction, strict RFC 3986/WHATWG URL redactor (`FX-A8`), two-lane frozen KV prefix hash (`FX-A2`), and 3-stage `request_deadlines` (`FX-A6`).<br>**M3b:** Implemented streaming GGUF v3 reader + 151,936-token Qwen3 BPE + portable core-WGSL `Qwen3` engine (`Q8_0`/`Q4_0`/`Q6_K`, per-layer `4 MiB` KV cache, 4× `<= 48 MiB` `lm_head` shards), wired to `#authority peon-core.wasm` (`O(N)` `RepetitionDetector`, OPFS `SaveBeforeSend` crash-loop guard, `edit_range` SHA-256 anchors, zero-LLM synthesis linter). | **Verified:** `peon-core.wasm` = **`35,972 B` raw / `17,125 B` gz** (`0` WASI, `0` JSPI, `0` surviving mutants across `peon-recovery.coax` `64/64` & `peon-tool-repair.coax` `147/147`). **Offline E2E (Chrome DevTools `offline: true`, `0` network):** Real `Qwen3-0.6B-Q8_0.gguf` (`639 MB`) loads with `maxBufferBytes = 50,330,880 B` (`48.00 MiB <= 64 MiB`), synthesizes grounded English summary at **`43.7–44.5 tok/s`** on WebGPU (`metal-3`) with `0` `<tool_call>` leaks. `POST /api/peon/chat` fails closed honestly (`401`) when `OPENAGENTS_API_KEY` is unset. |
| **M4 — Live GCP Cloud Run Deploy + Cloudflare DNS (`https://peon.openagents.com`)** *(**SHIPPED**)* | Built standalone Node 24 ESM Cloud Run server (`apps/peon-site/scripts/cloudrunMain.ts` + `deploy-cloudrun.sh`), deployed `peon-site` on GCP Cloud Run (`us-central1`, `openagentsgemini`), provisioned Global External HTTPS Load Balancer (`peon-site-ip` `34.110.200.146`, `peon-site-neg`, `peon-openagents-cert`) + Cloudflare `A peon.openagents.com`, and enforced `scripts/check-peon-size-guard.mjs`. | **Verified:** Live Cloud Run `peon-site` serving `/`, `/up`, `/wasm/peon-core.wasm` (`application/wasm`), `/demo/openagents-peon-demo.oarp1.zst`, `/api/peon/models/manifest.json`, `/api/peon/github-tarball`, and `POST /api/peon/chat`; `scripts/check-peon-size-guard.mjs` passes (`296 KiB` total initial payload vs `1.8 MB` ceiling); live headless Chrome E2E passes against deployed Cloud Run URL with `0` console/page errors. |

### 5.3 Trained Ironwood Model Fleet Pinned for Peon (`M2–M3`)

All M2 System-One cartridges and the M3 offline S2 reasoner below are **trained on Ironwood Chip #1, orthogonalized in `Null(U_benign ∪ U_peers)` (`max|cos| < 0.02`, Q-rows `768..1023` zeroed for Desktop/Mobile/Browser bit-parity), verified on held-out suites, and archived to GCS** (`~14.0 MB` total across all 8 `ZCT1` cartridges; pinned in `packages/peon/src/core/modelsManifest.ts`):

| Artifact ID | Role in Peon | Exact Bytes | Verified SHA-256 | Status |
| --- | --- | ---: | --- | --- |
| `zealot-gate-96m-q8-v1.zq8` | Canonical S1 encoder trunk (`FeQ8`) | `95,171,520` | `a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88` | **Ready (GCS)** |
| `oa.zealot.action.v1.1.zct1` | Closed-enum 16-tool `OARP1` action gate (**Wave 101B + Wave 107A ZCT1 header fix**: `94.09%` Peon top-1, `0.00%` false-ANSWER & `0.00%` wrong-tool, `84.39%` overall, `max\|cos\|=0.001298`, `[AlreadyExecuted]` anti-dup, `#authority zc_admit_cartridge` live Metal 4 `admitted: true` with `q_alpha=0.824975` & `max_readonly_high_effort_rate=0.15`) | `1,748,712` | `4c5b8541ce09a8fd8f6e6915ab6b72f7c33861e6362d53ab9dc166c106205de7` | **Ready (GCS)** |
| `oa.zealot.peon-steer.v1.zct1` | M2 `Fast Talker` 4-class mid-turn steering (`status\|redirect\|clarify\|stop`, **Wave 101A**: `97.92%` held-out top-1, `96.21%` unseen templates, `max\|cos\|=0.001598`, `FX-A4`) | `1,751,040` | `545b9ef153fc864512e8993cd82422fae184309e2aad207d59bc0340f5f61fd5` | **Ready (GCS)** |
| `oa.zealot.evidence.v3.7.zct1` | Round-0 `OARP1` repo file prefetch ranker (replaces `select.v3` for filenames) | `1,748,712` | `e705320e89361c91b331e1ccdf71445e3b1ddf6f299d31e20af40160934d33b2` | **Ready (GCS)** |
| `oa.zealot.verify.v3.8.zct1` | Full `SEQ=768` post-edit / synthesis stop verifier | `1,750,264` | `48f77291ba2b1cb498b8f65434894d8d20e41aea8ee3fe0be55ad3eda621ef69` | **Ready (GCS)** |
| `oa.zealot.route-agy.v2.zct1` | Hybrid Local vs. Cloud `PQ4A` S1/S2 router (`91.89%` heavy-S2 recall) | `1,751,040` | `c72d86f6e366f8d10a1ee46327773fad1cf4e2f1334cd328f83634902cbca55e` | **Ready (GCS)** |
| `oa.zealot.flag-sec.v3.8.zct1` | In-browser BIO secret redaction & safety dominance pre-egress | `1,753,368` | `0809af3ecd6433030c158ddc49865653d89e865439f7f23051eb19ba41886a8b` | **Ready (GCS)** |
| `oa.zealot.route.v3.5.zct1` | Core safety/route dominance classifier | `1,750,264` | `80e3ec7a06f7287c39d78f2181a6d40ccaa76b2097bceb62f28d9386c3876355` | **Ready (GCS)** |
| `oa.zealot.meta-attn.v3.6.zct1` | Context attention / evidence focus ranker (C11/Metal-exact `line_4class`, `q768`, `WIN=256`, 10-peer orthogonal) | `1,751,040` | `7e95dedfa3710ffbeeb815225333ab53fb433bbc97e11f318bc9e60d36fed415` | **Ready (GCS)** |
| `Peon-0.6B-v1-Q4_0.gguf` | Custom-distilled offline S2 reasoner (**Wave 102**: `19/20 = 95.0%` vs stock `Qwen3-0.6B` `7/20 = 35.0%`, `100%` tool/schema/synth/rep-free, `valPpl=1.0168`, `1.77 MB` max layer buf) | `340,843,904` | `5ebe3e87c53881672214e1a5a6019381cfaf614530b3dd83b7dabc51f827a143` | **Ready (GCS)** |
| `Peon-1.7B-v2-Q4_0.gguf` | Custom-distilled high-spec Browser & Mobile iOS/Android S2 reasoner (**Wave 111A Q4_0-STE QAT**: `19/20 = 95.0%` OARP1 + `19/20 = 95.0%` Mobile = **`38/40 = 95.0%`** [`39/40` BF16] vs `v1-Q4_0` `37/40` & stock `Qwen3-1.7B` `9/40 = 22.5%`, `valPpl=1.0394`, `100%` tool/schema/synth/rep-free, `0` invented tools, `7.08 MB` max layer buf) | `973,589,888` | `613d8ec1312d56ac1c186c0395f6557d2759bd08e0a00729012ea3ed5c72f24a` | **Ready (GCS)** |
| `zealot-gate-96m-q4-v1.zq4` | Experimental group-32 `Q4` gate trunk (**Wave 103**: `49.75 MB` zstd-19; native 26-head gate passes `0.999844` cos, post-hoc PTQ `base` failed `ZCT1` `<= 0.5 pp` gate so `ZQ8` stays canonical) | `53,359,808` | `11565c06d5d082e15f4a845741478740de02962e01542ee1cf14f13ec53d6e65` | **Experimental (GCS)** |
| `zealot-base-96m-q4-qat-v1.zq4` | Experimental STE group-32 `Q4-QAT` base trunk (**Wave 105**: `49.72 MB` zstd-19; slashed `action.v1.1` gap `-6.90 pp → -0.87 pp`, `maxAbsDelta 6.90 → 1.52 pp`, `minCos 0.8786 → 0.9598`, `0` NaN/Inf; not promoted to M2 canonical since strict `>= 0.998` & `<= 0.5 pp` requires co-adapted cartridges) | `53,359,808` | `d609b429eb4cf834d293ad65dafb2cc3590d3e813c0067b85ac8a2227e8cb3ed` | **Experimental QAT (GCS)** |

**Verified Ironwood Chip #1 Waves 101–105 Archive (`gs://openagentsgemini-psionic-ergo-us/zealot-v1/`):**
1. **Wave 101 (`peon-steer-v1/` + `zealot-action-v1.1/`):** Both cartridges ADMITTED with post-Q8 `max|cos| <= 0.0016` across all 10 sibling peers, `maxBenignVResid <= 3.07e-8`, Q-rows `768..1023` zeroed, and `$0` `ReAnchor` 5-fold group-CV receipts (`action.v1.1` Round-0 `"Read package.json..."` probe: `p(read) = 0.5325` vs `p(ANSWER) = 0.0014`; Round-1 `[AlreadyExecuted]` probe: `p(ANSWER) = 0.9766` vs `p(read) = 0.0124`).
2. **Wave 102 (`peon-0.6b-v1/`):** `Peon-0.6B-v1-Q4_0.gguf` ADMITTED (`340,843,904` B, `19/20 = 95.0%` vs stock `Qwen3-0.6B` `7/20 = 35.0%`, `+60.0 pp`, `100%` valid tool call & JSON schema rate, `100%` synthesis pass, `100%` repetition-free, `pmc_qwen3` GGUF v3 round-trip verified).
3. **Wave 103 (`zealot-gate-96m-q4-v1/`):** `zealot-gate-96m-q4-v1.zq4` (`53,359,808` B raw / `49,748,989` B zstd-19) passed native 26-head gate parity (`hiddenCos = 0.999844`, `logitCos = 0.999994`, `0` NaN/Inf), while `zealot-base-96m-q4-v1.zq4` (`sha256: 2f6fce6030942b33d41606863b46cb83cbaad723f5081f5b8c41ebed19747a7f`) failed post-hoc PTQ `ZCT1` cartridge parity (`action.v1.1 -6.90 pp`, `verify.v3.8 -1.97 pp`, `peon-steer.v1 -1.89 pp`).
4. **Wave 104 (`peon-1.7b-v1/`):** `Peon-1.7B-v1-Q4_0.gguf` ADMITTED (`973,589,888` B / `928.5 MiB`, `maxLayerTensorBytes = 7,077,888` B `<< 64 MiB`, `pmc_qwen3` GGUF v3 round-trip verified) trained on `13,682` clean-room OARP1 + Mobile `ZeratulLocalDaemonHost` trajectories: **`19/20 (95.0%)` OARP1 + `18/20 (90.0%)` Mobile = `37/40 (92.5%, +70.0 pp)`** vs stock `Qwen3-1.7B` (`8/20` OARP1 + `1/20` Mobile = `9/40 = 22.5%`), **`100%` valid tool calls, `100%` JSON schema valid, `100%` repetition-free, `0` invented tool names (`repo_peek`/`repo_let`/roleplay)**.
5. **Wave 105 (`zealot-base-96m-q4-qat-v1/`):** STE Group-32 `ZQ4V0001` Q4-Aware QAT (`53,359,808` B raw / `49,719,392` B zstd-19, `700` joint multi-cartridge steps with all 6 `ZCT1` cartridges frozen at Q8) closed **`87.4%` of Wave 103's `action.v1.1` gap (`-6.90 pp → -0.87 pp`)**, brought `peon-steer.v1` (`+0.19 pp`), `evidence.v3.7` (`+0.25 pp`), and `verify.v3.8` (`-0.22 pp`) inside `<= 0.5 pp`, and tightened `maxAbsAccDeltaPp` `4.5×` (`6.90 → 1.52 pp`, `minHiddenCos 0.8786 → 0.9598`, `0` NaN/Inf). Because frozen-Q8 `ZCT1` cartridges did not clear the strict `>= 0.998` & `<= 0.5 pp` promotion bar across all 6 simultaneously, canonical M2 S1 remains `zealot-gate-96m-q8-v1.zq8`.
6. **Wave 111A (`peon-1.7b-v2/`):** `Peon-1.7B-v2-Q4_0.gguf` ADMITTED & PROMOTED over `v1-Q4_0` (`973,589,888` B / `928.5 MiB`, `sha256: 613d8ec1312d56ac1c186c0395f6557d2759bd08e0a00729012ea3ed5c72f24a`, `maxLayerTensorBytes = 7,077,888` B `<< 64 MiB`, `pmc_qwen3` GGUF v3 round-trip verified). Trained on `14,472` clean-room OARP1 + Mobile + surgical-edit/self-repair + direct `repo_map` layout-synthesis rows (`850` BF16 LoRA `r=32, alpha=64` steps + `250` bit-exact `Q4_0-STE` QAT steps against Q4_0 weights & Q4_0 embeddings): **`19/20 (95.0%)` OARP1 + `19/20 (95.0%)` Mobile = `38/40 (95.0%, +72.5 pp vs stock, +1 vs v1-Q4_0)`** (`20/20 + 19/20 = 39/40` in BF16), `valPpl = 1.0394` (vs `v1-Q4_0` `1.3868`), **`100%` valid tool calls, `100%` JSON schema valid, `100%` synthesis pass on both suites, `100%` repetition-free, `0` invented tool names**.

---

## 6. Hard CI Gates, Ceilings & Security Invariants

1. **Hard Bundle, Growth & Memory Ceilings (CI-Enforced from Base Commit, `FX-A7`):**
   - `peon-core.wasm`: **`<= 180 KB` gzipped** (`<= 450 KB` raw; M1 actual **`15.6 KB` gz / `33.5 KB` raw**), **`0` WASI imports**, **`0` JSPI usage**, Coax `#authority` bounds/overflow checks preserved (never stripped like `FX-D16`).
   - **PR growth guard:** Hard fail on **`+32 KiB`** net compressed growth in `peon-core.wasm` or `apps/peon-site` client bundle without a dedicated ceiling-update commit.
   - `@openagentsinc/peon` JS + WGSL runtime: **`<= 65 KB` gzipped** (M1 full site bundle incl. Effect `4.2.0` + Coalesce UI = `86.5 KB` gz).
   - Initial page load on `https://peon.openagents.com` (HTML + CSS + JS + `peon-core.wasm` + `openagents-peon-demo.oarp1.zst`): **`<= 1.8 MB` total** (M1 actual **`~225 KB`**).
   - Peak JS transfer heap during `1.01 GiB` GGUF upload: **`<= 16 MiB`** (streaming `<= 8 MiB` OPFS chunks → `queue.writeBuffer()`, avoiding `FX-D14` single-alloc spikes).
   - Max single WebGPU storage binding: **`<= 64 MiB`** (clears WebGPU's `128 MiB` spec floor with `2×` margin).
2. **Correctness, Crash-Loop & Mutation Gates:**
   - `coax mutate --changed` = **`0` surviving mutants** across all `#authority` units compiled into `peon-core.wasm`.
   - `@anomaly/tear` crash-matrix DST verifies reload/crash recovery at every step `k` (`idempotent: false` write/edit tools never double-apply; `idempotent: true` read tools safely replay) AND every Tear suite passes `--plant-bug` self-checks (`FX-A7`).
   - OPFS `SaveBeforeSend` circuit breaker (`crash_loop_after = 3`) prevents infinite WebGPU device-lost / OOM reload loops on low-VRAM devices (`FX-A12`).
   - Numerical parity gate: WebGPU `Zealot-96M` vs. native `pmc_zealot` (`cosine >= 0.9999`, `0` NaN/Inf, `<|cand|>` permutation delta `== 0`).
3. **Security & Privacy Invariants:**
   - **Zero `localStorage` API keys or bearer tokens.** Cloud auth uses HttpOnly session cookies or anonymous rate-limited edge demo.
   - **100% Cloud inference via `https://openagents.com/api/v1` ONLY** — never direct `generativelanguage.googleapis.com` or embedded browser vendor keys.
   - **Unified strict RFC 3986/WHATWG URL redaction + `RULES S8` control-char escaping (`FX-A8`):** Unparseable URLs emit `[redacted URL]`; all secrets/fragments are masked before `/trace` export or cloud egress; `web_fetch` URLs/bodies are omitted from `/trace`.
   - **Fail-closed OPFS CAS & Edge SSRF guards:** Ed25519 manifest signature + exact SHA-256 digest verified inside `peon-core.wasm` before uploading any weight bytes to WebGPU; `/api/peon/github-tarball` and Edge `web_fetch` enforce `redirect: "manual"` and strict IPv4/IPv6 public-address filtering (`FX-D17`).
   - **Sandboxed `js_eval`:** Opaque-origin `Blob` Worker, `connect-src 'none'`, `2 s` hard terminate, zero access to `window`, cookies, or auth state.
   - **Zero lying UI:** Every response and header badge reports the exact engine that executed (`Peon Sandbox`, `Peon WebGPU · Zealot-96M`, `Peon WASM SIMD`, `Peon Hybrid · Cloud PQ4A`, or `Peon Offline · Qwen3-0.6B`).
