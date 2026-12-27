# Fenix × Wanix × Tassadar: Unified Execution Environment & Closed-Loop Training Architecture (`FTE-v1.1`)

- **Date:** `2026-12-26`
- **Status:** Canonical Architecture & Integration Specification (`FTE-v1.1`, Reordered Waves: `FT-1 + FT-2` → `FT-5` → `FT-4` → `FT-3`)
- **Primary Repositories:** `OpenAgentsInc/openagents` (`apps/psionic-mobile`, `apps/psionic-desktop`, `apps/psionic-code`, `packages/agent`, `runtime/local`, `protocols/proto`) & `OpenAgentsInc/psionic` (`psionic/lib/{exec-vm*,wasm-*,exec-call-decode-policy}.coax`, `psionic/platform/psionic-exec-call.{h,c}`)
- **Companion Specs & Evidence Anchors:**
  - [Mobile Compressed Repo Pack (`OARP1`), Fenix CoW Workspace & 1-HTTP GitHub Sync](../mobile/2026-12-26-mobile-compressed-repo-sandbox-spec.md)
  - [Psionic Agent `Zeratul` — System-1-Centric Co-Designed Agent Spec](./2026-12-23-zeratul-system-one-agent-spec.md)
  - [Dual Ironwood TPU7x Compute Plan & Live Receipts (`Dragoon-Tassadar-300M v3/v4`, `Zealot-Large-350M v5`, `PRM v4.1`)](./2026-12-23-ironwood-7d-168h-compute-plan.md)
  - `OpenAgentsInc/psionic`: `psionic/lib/exec-vm.coax`, `psionic/lib/wasm-exec.coax`, `psionic/lib/wasm-cartridge.coax`, `psionic/platform/psionic-exec-call.{h,c}`, `books/psionic/ch334-deterministic-wasm-in-weights-and-clean-room-provenance.md`
  - Reverse-Engineering Audits (`~/work/re`):
    - `investigations/wanix/{README,01,02,03}.md` (`tractordev/wanix` `dd17950e`, `apptron` `c4cb2dba`, `webframe` `422f561e`, `WNX-01..22`) and `teardowns/2026-08-13-wanix-apptron-teardown.md`
    - `investigations/extism/{02-security-isolation-and-defect-audit,03-openagents-history-comparison-and-psionic-adaptations}.md` (`extism/extism` `v1.42.0` @ `1a5bde17`, `EXT-08..20`, `EXT-A1..A7`, `EXT-S1..S5`)

---

## 1. Executive Summary

Today, OpenAgents already ships **three powerful but disconnected islands**:

1. **Fenix (`OARP1` + CoW Workspace + 1-Request GitHub Sync)** — shipped on iOS (`apps/psionic-mobile/ios/Sources/RepoPackWorkspace.swift`, `ZeratulMobileToolRuntime.swift`) and macOS Desktop (`apps/psionic-desktop/macos/Sources/PureGpuDesktopFenixSandbox.swift`). Fenix packs `~2,100` OpenAgents files into a `~6.1 MiB` single-frame `zstd -19` `OARP1` snapshot, maps it read-only at `~0 MiB` dirty Jetsam RAM, layers a writable Copy-on-Write (`CoW`) overlay + whiteouts on top, exports unified diffs, and syncs any public/private GitHub repo in `1` HTTP request. **Gap:** Fenix has no real deterministic compute substrate — `ZeratulMobileToolRuntime.swift:383` literally aliases `case "js_eval", "eval", "exec_vm":` to `JavaScriptCore`, and Desktop runs ephemeral out-of-process `bun`/`node` snapshots.
2. **Tassadar (`exec-vm-v1`, `wasm-exec-v1`, Class-E `wasm-cartridge.coax`, and `Dragoon-Tassadar-300M`)** — shipped in `OpenAgentsInc/psionic` and validated live on Ironwood TPU7x. `exec-vm-v1` executes deterministic `256`-op programs (`PSEC_EV_VALUE_MAX = 2^26`, `32`-stack, `8`-local, `64`-cell) with compiled `EvModel` transformer weights, exact C11 oracle parity, and Ch. 234 receipts (`span_sha256`, `vm_commit_sha256`, `loss_mask = 0` on injected `<exec_result>`). Class-E `wasm-cartridge.coax` compiles `wasm-core-i32-v1` verifiers (`ast-delim-balance`, `secret-entropy-luhn`, `conservation-check`) into F64 safetensors weights. Live on Ironwood (`2026-12-26`), **`Dragoon-Tassadar-300M v3`** (`220 MB` CPU-only at `half_1408`) achieved **`98/100 (98.0%)` bit-exact and `100/100 (100.0%)` zero-trap execution** on strictly unseen `Tassadar-Hard-100 v2` (`9/10` domains at `10/10`), beating 35B `PQ4A`'s `87/100` mental baseline by `+11` points at `1/100th` the size. **Gap:** Today `exec-vm-v1` only operates on inline integer constants pasted into prompts (`push 12; push 30; add; out; ret`) — it has zero structured binding into Fenix files, diff hunks, SQLite pages, or CoW overlays.
3. **Wanix & Webframe Patterns (`tractordev/wanix` + `webframe`, audited in `~/work/re`)** — demonstrate the exact **Plan 9 capability-namespace + `cowfs` speculative overlay + lazy hidden ephemeral `WKWebView` OMG-JIT WASI + `HTTPFS` tar-patch sync** architecture needed to turn Fenix into a real cross-platform execution environment — while our static security audit also proved exactly which Wanix/Apptron pieces must be **rejected** (`v86` x86 Linux, `16 KiB` `SharedArrayBuffer` `CallBuffer` deadlocks, `#js` `globalThis` inheritance, unauthenticated `CheckOrigin: true` WS 9P / shared `vnet`).

**The Synthesis (`FTE-v1`):** Flesh out **Fenix** into a **deny-by-default Plan 9 capability namespace (`FenixNS`)** governed by `#authority` Coax C11 policy, mounting **four explicit execution tiers** directly over Fenix's `OARP1` + forkable `cowfs` overlay:
- **Tier 0A (`/dev/tassadar`)** — Tassadar in-weights / C11 exact core (`exec-vm-v1` & `wasm-exec-v1` Class-E cartridges) with **typed `OARP1`-to-VM data bindings (`#bind`)**, `< 0.05–2 ms`, `0` OS processes, `0` WebKit.
- **Tier 0B (`/dev/zealot`)** — Native Coax C11 + Zealot-96M/350M + `Dragoon-Tassadar-300M` / `Dragoon-Compact-300M` CPU/Metal sidecars (`< 2 ms`, `0` WebKit).
- **Tier 1 (`/dev/wasi`)** — Wanix×Webframe **Lazy Ephemeral WASI Sandbox** (`nonPersistent()` hidden `WKWebView` OMG-JIT on iOS with `connect-src 'none'` CSP & `<= 150 ms` `willResignActive` teardown; `wasmtime`/`node:wasi` on Desktop/CLI/Linux), fed zero-base64 via `CSHM` (`psionic-sandbox://shm/`) with signed `PMW1` WASI cartridges (`psionic-rc.wasm`, `jq`, `rg`, `sqlite3`, `tree-sitter`, `coax-check.wasm`) returning structured `cowfs` diffs.
- **Tier 2 (`/dev/host`)** — Authenticated paired-host / `oa-containers` Docker / Firecracker sandbox via `ServerLinkManager` (`pss1.*` HMAC) + Wanix `HTTPFS` multipart tree streaming (`GET /dir/...`) + atomic `application/x-tar` `PATCH` delta sync.

Running the **same `FenixNS` + `OARP1` + `cowfs` + `/dev/tassadar` substrate** on iPhone, macOS Desktop, CLI/TUI, Thelio Mira TB-4.1 evals, and Ironwood/Fireworks RL training clusters gives us **zero train-serve skew**, **`< 1 ms` speculative `cowfs` branching for Best-of-N (`K=8`) + `Zealot-PRM`**, and a **`1,000+` forks/sec deterministic RL rollout factory** emitting Ch. 234 cryptographic receipts.

---

## 2. Ground-Truth Audit: What Exists Today & What to Harvest vs. Reject

### 2.1 Existing Fenix Implementation in `OpenAgentsInc/openagents`

| Surface | Canonical Files | Shipped Capabilities | Missing Execution Pieces |
| :--- | :--- | :--- | :--- |
| **Mobile Fenix (`iOS` b33+)** | `apps/psionic-mobile/ios/Sources/RepoPackWorkspace.swift`, `ZeratulMobileToolRuntime.swift` | `OARP1` single-frame `zstd -19` (`pmc_zstd_decompress`, `~0 MiB` dirty `mmap`), CoW overlay + whiteouts, `repo_{map,log,diff,reset}`, `github_sync` (`1`-HTTP tarball + compare delta), `glob`/`grep` over `2,000+` files, `JavaScriptCore` `js_eval` (`repo.*`) | `exec_vm` is aliased to `js_eval` (`ZeratulMobileToolRuntime.swift:383`); no native `exec-vm-v1`/`wasm-exec-v1` bridge; no CoW branch `fork()`/`merge()`; no Tier-1 WASI (`psionic-rc.wasm`, `sqlite3.wasm`, `tree-sitter.wasm`); no Ch. 234 receipts |
| **Desktop Fenix (`macOS`)** | `apps/psionic-desktop/macos/Sources/PureGpuDesktopFenixSandbox.swift` | Shares `RepoPackWorkspace.swift`, mounts local folders/git repos into `OARP1`, materializes merged CoW tree for Zeratul daemon `cwd`, exports `.patch` + clipboard, runs out-of-process `bun`/`node` `repo.*` JS snapshots (`0` WebKit) | No Plan 9 capability mount table; materializing full trees to disk on every speculative edit is $O(N)$ I/O instead of `< 1 ms` in-memory `cowfs` forks; no `/dev/tassadar` C11/Class-E binding; no `HTTPFS` tar-patch sync with Mobile |
| **CLI / TUI (`psionic-code`)** | `apps/psionic-code/plugins/first-party/oa-containers/`, `packages/agent/src/psionic-engine/zeratul/` | Full Docker / local bash containers, `Zeratul` S1/S1.5/S2 orchestration (`PQ4A` `:8093`, `Zealot` `:8094`, `Dragoon` `:8095`) | Heavy Docker containers (`seconds` per boot, hundreds of MB) used even for pure-compute / file-transform / verification steps that Tassadar Tier-0A (`< 1 ms`) or Fenix `cowfs` + WASI Tier-1 (`~15 ms`) can execute deterministically |

### 2.2 Wanix & Webframe Audit (`~/work/re`): Strict Harvest vs. Reject Contract

| Decision | Pattern / Component | Source Evidence (`~/work/re`) | How `FTE-v1` Uses (or Rejects) It |
| :---: | :--- | :--- | :--- |
| **HARVEST** | **Plan 9 Per-Task Bind Table (`vfs.NS`) + Recursive Directory Unions** | `wanix/fs/vfs/vfs.go:183-263` (`WNX-02`) | Model agent/executor visibility as an explicit `#authority` bind table (`FenixNS`) rather than prompt instructions. Every task/branch clones the table **deny-by-default** (empty root + explicitly granted mounts only). |
| **HARVEST** | **Portable `cowfs` with Whiteouts & Cycle-Guarded Rename Chains** | `wanix/fs/cowfs/cowfs.go:1-282` (`WNX-09`) | Upgrade Fenix's overlay with rename chains (`maxHops = 1000`), persistent `.wh/{deletes,renames}`, and **multi-branch `fork()`** so `K=8` Best-of-N rollouts run concurrently over one `mmap` `OARP1` base at `~0` RAM cost. |
| **HARVEST** | **Execution Tier Offload Inversion (`binfmt_misc` -> host JIT)** | `apptron/system/cmd/aptn/exec.go` (`WNX-14`) | Never run compute inside a slower layer when a faster contained layer exists: route exact integer/verifier math to Tier-0A Tassadar (`< 1 ms`), POSIX/SQLite/AST tools to Tier-1 OMG-JIT WASI (`~15 ms`), and native toolchains (`cargo`/`gcc`) to Tier-2 Host/Container. |
| **HARVEST** | **`webframe` Lazy Ephemeral `nonPersistent()` `WKWebView` + `CSHM`** | `webframe/webframe.go:125-237` (`WNX-17`, `WNX-21`) | On iOS (where App Store §2.5.2 & W^X forbid in-process `MAP_JIT`), spawn a hidden `1×1` `WKWebsiteDataStore.nonPersistent()` `WKWebView` **only on first Tier-1 WASI call** (`0` WebView on boot, `connect-src 'none'` CSP, `<= 150 ms` `willResignActive` teardown), fed zero-base64 via `psionic-sandbox://shm/`. |
| **HARVEST** | **`HTTPFS` Multipart Tree Stream (`GET /dir/...`) + `application/x-tar` `PATCH`** | `wanix/fs/httpfs/SPEC.md`, `r2fs.ts` (`WNX-11`) | Sync Fenix overlays across iPhone <-> Mac Desktop <-> Pylon <-> Cloud in 1 round-trip instead of $O(N)$ `stat`/`PUT` storms, with PAX `delete` tombstones and strict `..` path rejection. |
| **HARVEST** | **`p9kit` Wire-Cost Frame Counter Regression Tests** | `wanix/fs/p9kit/wirecost_test.go` (`WNX-12`) | Pin exact RPC/frame budgets on Mobile <-> Daemon remote FS calls (`countingConn`-style tests in Vitest/Tear) so cellular RTT never regresses. |
| **REJECT** | **`v86` 32-bit x86 Alpine Linux VM** | `WNX-S1`, `2026-08-13` teardown §4.2 | `512 MB–1 GB` RAM kills iOS Jetsam alongside `EdgeDecoderHost`/`Zealot`/`Dragoon`, and provides no real microVM isolation. |
| **REJECT** | **Wanix 2-Worker `16 KiB` `SharedArrayBuffer` `CallBuffer`** | `wasi/callbuffer.ts:26-40` (`WNX-05`, `WNX-S2`) | Unguarded overflow deadlocks `Atomics.wait`, `stdin` is disabled, `at` offsets are commented out, `dirCache` is stale for `1000 ms`, and `COOP`/`COEP` is fragile on custom `WKURLSchemeHandler`. Replace with **zero-SAB `CSHM`-staged in-memory `cowfs` snapshot + diff return**. |
| **REJECT** | **Default `#js` (`globalThis`) Inheritance, `CheckOrigin: true` WS 9P, Shared `vnet`, Apptron Source** | `WNX-08`, `WNX-13`, `WNX-16`, `WNX-S3..S5` | Hard security failures + unlicensed Apptron tree + unnecessary Go/TinyGo runtime bloat. Implement `FenixNS` directly in `#authority` Coax C11 + Swift + Effect v4 TypeScript. |

### 2.3 Extism `v1.42.0` Audit (`~/work/re/investigations/extism/`): Plugin & Sandbox Intersections (`EXT-A1..A7` vs `EXT-S1..S5`)

To unify Fenix execution with Psionic Code's 4-tier plugin runtime (`PluginGrantRecord`, `OpaqueHandleTable`, `LastHopCredentialProxy`, `modWorker.ts`, `sabHangWatchdog.ts`), `FTE-v1.1` locks the following Extism harvest/skip contract:

| Decision | ID | Pattern / Defect Anchor | Hard `FTE-v1.1` Requirement |
| :---: | :---: | :--- | :--- |
| **ADOPT** | **`EXT-A1`** | Dual Initialization vs Call Budgets (`plugin.rs:54-56`) | Enforce separate `initSliceMs`/`initFuel` (cold module/cartridge boot) and `callSliceMs`/`callFuel` (per-invocation execution). An init budget **cannot** be configured without a bounded call budget. |
| **ADOPT** | **`EXT-A2`** | `ro:` Read-Only Preopen Mount Semantics (`current_plugin.rs:354-367`) | Align `FenixNS` mount grammar (`ro:<src> -> <dst>`, `rw:<src> -> <dst>`) with `PluginGrantRecord` / `PMW1` manifests. **Deny-by-default & `ro:`-by-default** (inverting Extism's default-`rw` posture). |
| **ADOPT** | **`EXT-A3`** | Mandatory SHA-256 + Streaming Cap Before Instantiation (`manifest.rs:18-34`, fixing `EXT-13`) | Require SHA-256 digest verification + strict streaming `maxArtifactBytes` cap + `LastHopCredentialProxy` pinned-IP fetch *during* download before any `PMW1` WASI or Class-E cartridge is instantiated. |
| **ADOPT** | **`EXT-A4`** | `CompiledModule` / `InstancePre` Caching with Per-Branch Deadlines (fixing `EXT-11`) | Cache compiled modules by `(releaseDigest, engineAbi)` and pre-wire imports, while enforcing **strictly per-branch isolated cancellation** (monotonic ticker + per-instance deadline + per-branch `AtomicBool` cancel). Never kill sibling `K=8` `cowfs` forks via a shared global epoch increment. |
| **ADOPT** | **`EXT-A5`** | Opt-In Secret-Scrubbed `--dump-on-trap` + `get_log_level` Short-Circuit | Capture sanitized trap snapshots (`stack top`, `PC`, `last op`, `/bind` digest, last opaque handle call — zero host pointers/secrets) on `--dump-on-trap` to feed `psi plugin eval`, `Dragoon-Tassadar-300M` trap-recovery SFT, and `Zealot-PRM` LUPI traces. |
| **ADOPT** | **`EXT-A6`** | Guest-Inaccessible Per-Call Host Context (`extism_context` `externref`) | Keep session IDs, opaque handles (`OpaqueHandleTable`), and `x402`/credential state strictly host-side keyed by opaque call ID; clear per-call context unconditionally in an Effect `Scope` / `finally` finalizer. |
| **ADOPT** | **`EXT-A7`** | Load-Time Export/Schema Verification + Checked Zero-Copy Views (fixing `EXT-09`, `EXT-10`) | Verify required exports & input/output schema signatures at load/reconcile time (fail-fast). Every host slice (`CSHM`, `/bind`, linear memory) uses checked half-open bounds (`start <= end && end <= cap` via overflow-safe arithmetic; zero `p + len - 1` wraparound or unchecked `from_raw_parts`). |
| **SKIP** | **`EXT-S1..S5`** | `extism`/`libextism` runtime, guest-writable `MemoryBlock` allocator headers (`EXT-09`/`10`), untagged `DataPtrLength` manifests (`EXT-08`), initial-URL-only `glob::Pattern` egress (`EXT-12`), shared `Engine::increment_epoch()` (`EXT-11`) | Permanently rejected. All HTTP egress routes strictly through `LastHopCredentialProxy` (re-validating 30x redirects + pinned public IPs + `x402` spend caps); zero guest-owned allocator headers; zero raw pointers in JSON/TOML manifests. |

---

## 3. Unified Architecture: The Fenix-Tassadar Execution Environment (`FTE-v1.1`)

### 3.1 System Topology: One Namespace, Four Execution Tiers, One Receipt Ledger

```text
                    ┌────────────────────────────────────────────────────────────┐
                    │   Zeratul / PQ4A / Qwen3-1.7B / Fireworks System-2 Agent   │
                    │        + S1 Zealot-ExecRoute (100% valAcc, <2 ms)          │
                    └─────────────────────────────┬──────────────────────────────┘
                                                  │  Tool Call / <exec_call> / Speculative Fork(k=1..8)
                                                  ▼
┌─────────────────────────────────────────────────────────────────────────────────────────────────┐
│                     DENY-BY-DEFAULT FENIX PLAN 9 NAMESPACE  (FenixNS)                           │
│                  Gated by #authority runtime/local/fenix/fenix-ns-policy.coax                   │
│                                                                                                 │
│   /repo          -> Read-Only mmap OARP1 Base Pack (pack_sha256, ~0 MiB dirty Jetsam)           │
│   /work          -> Writable cowfs Overlay (writes + renames + .wh tombstones, <0.2 ms fork())  │
│   /bind          -> Typed Deterministic Projections from /repo + /work -> Tassadar mem[0..N]    │
│   /dev/receipt   -> Ch. 234 Cryptographic Receipt Stream (fenix_exec_receipt.v1, loss_mask=0)   │
└───────────────┬──────────────────────┬───────────────────────┬──────────────────────┬───────────┘
                │                      │                       │                      │
                ▼                      ▼                       ▼                      ▼
   ┌────────────────────────┐ ┌────────────────────┐ ┌──────────────────────┐ ┌───────────────────┐
   │ TIER 0A: /dev/tassadar │ │ TIER 0B: /dev/zeal │ │ TIER 1: /dev/wasi    │ │ TIER 2: /dev/host │
   │ In-Weights / C11 Exact │ │ Native Coax + S1/  │ │ Wanix×Webframe Lazy  │ │ Paired Host /     │
   │                        │ │ S1.5 Sidecars      │ │ Ephemeral WASI JIT   │ │ Container / VM    │
   ├────────────────────────┤ ├────────────────────┤ ├──────────────────────┤ ├───────────────────┤
   │ • exec-vm-v1 (2^26,    │ │ • Dragoon-Tassadar │ │ • iOS: hidden 1×1    │ │ • ServerLink      │
   │   256-op, 64-cell)     │ │   300M v3/v4/v5    │ │   nonPersistent()    │ │   (pss1.* HMAC)   │
   │ • wasm-exec-v1 Class-E │ │   (220 MB CPU-only,│ │   WKWebView OMG JIT  │ │ • Wanix HTTPFS    │
   │   F64 safetensors      │ │   98-100% exact!)  │ │   connect-src 'none' │ │   GET /dir/... +  │
   │   (ast-delim, luhn,    │ │ • Zealot-96M/350M  │ │   <=150 ms teardown  │ │   tar PATCH delta │
   │   conservation, diff)  │ │   (v3.6-v5 fleet)  │ │ • Desktop/Linux:     │ │ • oa-containers   │
   │ • <0.05-2 ms, 0 WebKit │ │ • Zealot-PRM v4.1  │ │   wasmtime/node:wasi │ │   Docker /        │
   │ • 100% bit-exact       │ │ • Dragoon-Compact  │ │ • Zero-SAB CSHM snap │ │   Firecracker     │
   │   iPhone==M5==TPU!     │ │ • <2 ms, 0 WebKit  │ │ • PMW1: rc,jq,rg,sql │ │ • cargo,gcc,xcode │
   └────────────────────────┘ └────────────────────┘ └──────────────────────┘ └───────────────────┘
```

### 3.2 Bridging the Critical Missing Seam: Typed Fenix-to-Tassadar Bindings (`/bind`) & Memory-Cell Contract

Today, Tassadar's `exec-vm-v1` (`psionic-exec-call.c`) is isolated from repository state: the model must transcribe every number from a file or diff into literal `push <int>` instructions inside `<exec_call>`. That breaks down on real multi-file repos and wastes hundreds of decode tokens.

**`FTE-v1.1` introduces deterministic typed Fenix bindings (`#bind`)** that project structured slices of `/repo` + `/work` directly into Tassadar's linear memory *before* step `0` of VM execution, committing the exact input bytes into the Ch. 234 digest (`bind_spec_sha256`).

**Hard Memory-Cell & Bounds Contract (`64`-cell `exec-vm-v1` vs `256`-cell `wasm-exec-v1`, closing `EXT-09` & `EXT-10`):**
- **`exec-vm-v1` (`64` signed `2^26` cells, `mem[0..63]`):** Header occupies `mem[0]` (count/length) and optional `mem[1..3]` metadata, leaving **`60` payload cells (`mem[1..60]` or `mem[4..63]`)**:
  - `bind_bytes(path, off, len)` in **1-byte/cell mode** accepts `0 <= len <= 60` (`mem[0] = len`, `mem[1..len] = byte[i] & 0xFF`).
  - `bind_bytes_packed3(path, off, len)` in **3-bytes/cell mode** packs 3 bytes little-endian into each `< 2^24 < 2^26` cell (`cell = b0 | (b1 << 8) | (b2 << 16)`), supporting **`0 <= len <= 180`** bytes across `<= 60` cells while staying strictly below `PSEC_EV_VALUE_MAX = 2^26`!
  - Any unpacked `bind_bytes(len > 60)` (`61..240` bytes) or full `i32` (`|v| >= 2^26`) payload **MUST** route explicitly to **`wasm-exec-v1` / Class-E cartridges (`256` `i32` cells, `mem[0..255]`)** — never silently truncate or wrap!
- **Overflow-Safe Slice Validation (Zero `EXT-09`/`EXT-10` Wraparound):** Every `/bind` slice check MUST enforce `off >= 0`, `len >= 0`, `len <= max_len`, and `off <= file_len && len <= file_len - off` (using subtraction, NEVER `off + len` or `off + len - 1` which wrap modulo $2^{64}$ or underflow at `len == 0`). Unchecked host pointer slices (`from_raw_parts`, `DataPtrLength`) are banned across C11, Swift, and TypeScript.

| Binding Primitive | Input From Fenix `/repo` or `/work` | Deterministic Layout & Target Core | Concrete Zeratul / TB-4.1 / Mobile Use Cases |
| :--- | :--- | :--- | :--- |
| **`bind_bytes(path, off, len)`** | Slice of any file in `/repo` or `/work` (`len <= 60` unpacked or `<= 180` `packed3` on `exec-vm-v1`; `len <= 240` unpacked on `wasm-exec-v1`) | `exec-vm-v1`: `mem[0] = len`, `mem[1..len]` (`<= 60`) or `packed3` (`<= 180 B` in `60` cells). `wasm-exec-v1`: `mem[0] = len`, `mem[1..len]` (`<= 240`). | Binary TLV forensics, varint decoding, SQLite page-header / WAL frame inspection, CRC/rolling polynomial hashes, secret/Luhn scanning (`oa.wasm.secret-entropy-luhn.v1`) |
| **`bind_diff_hunks(path)`** | Active `cowfs` unified diff hunks for `path` (or proposed patch; `<= 15` hunks on `exec-vm-v1`, `<= 63` on `wasm-exec-v1`) | `mem[0] = n_hunks`, 4-tuples `(old_start, old_count, new_start, new_count)` (`4` cells/hunk) | Exact multi-hunk post-patch line/byte offset tracking (`diff_hunk_offsets_hard`), verifying patch non-overlap before applying to `/work` |
| **`bind_ints(path, query)`** | Parsed integer vector from CSV column, JSON pointer, or ledger table (`<= 60` ints with `\|v\| < 2^26` on `exec-vm-v1`; `<= 250` full `i32` on `wasm-exec-v1`) | `mem[0] = count`, `mem[1..count] = vals[i]` | Financial/credit conservation checks (`oa.wasm.conservation-check.v1`), MILP constraint/slack audits (`milp_slack_audit_16`), portfolio/ledger replay (`ledger_replay_16tx`) |
| **`bind_ast_tokens(path, range)`** | Lexical delimiter / bracket token stream from Fenix file slice (`<= 60` tokens on `exec-vm-v1`, `<= 240` on `wasm-exec-v1`) | `mem[0] = count`, `mem[1..count] = tok_kind` (`1=(`, `2=)`, `3=[`, `4=]`, `5={`, `6=}`) | Zero-WebKit instant syntax/delimiter balance verification (`oa.wasm.ast-delim-balance.v1`) after every Mobile/Desktop `edit` |
| **`bind_struct_layout(spec)`** | Field `(size, align)` pairs extracted from C/Coax struct declaration (`<= 30` fields on `exec-vm-v1`, `<= 120` on `wasm-exec-v1`) | `mem[0] = n_fields`, pairs `(size, align)` (`2` cells/field) | Exact C ABI nested struct offset/padding audits (`c_struct_nested_offset`, `build_c_multifile_abi`) |

And on VM exit:
1. If `status == "ok"`, an optional **`#commit` rule** lets verified Tassadar outputs either return directly as an injected **`<exec_result status="ok" fuel="..." exit_code="0" receipt="...">...</exec_result>`** token span (`loss_mask = 0` in Ch. 234!) OR materialize an exact byte patch / structured report into `/work/.fenix/artifacts/<call_id>.json` inside the active `cowfs` branch.
2. If `status != "ok"` (trap/fuel/OOB) and **`--dump-on-trap`** (`EXT-A5`) is enabled, emit a strictly secret-scrubbed, bounded `TrapSnapshot` (`trap_kind`, `pc`, `last_op`, `stack_top[0..7]`, `fuel_used`, `bind_spec_sha256` — zero host paths, zero host pointers, zero raw secrets) into the receipt for `psi plugin eval`, `Dragoon-Tassadar-300M` trap-recovery SFT, and `Zealot-PRM` LUPI traces.

### 3.3 Replacing the Fake Mobile `exec_vm` Alias & Upgrading Desktop Fenix

1. **In `apps/psionic-mobile/ios/Sources/ZeratulMobileToolRuntime.swift`:**
   - Remove `"exec_vm"` from `case "js_eval", "eval", "exec_vm":` (line `383`).
   - Route **`exec_vm`** directly into compiled C11 **`psionic-exec-call.c`** + **`wasm-cartridge.coax`** (`#export_c` `wc_admit_c_desc` / `ps_exec_eval`), bound to the active `RepoPackWorkspace`! On iPhone this executes in **`< 0.5 ms`**, uses **`0` `WKWebView`s**, passes **App Store §2.5.2** (static AOT C11 + pure F64 safetensors weights), and works 100% offline!
   - Wire **`Dragoon-Tassadar-300M` (`DQ8V0001`, `~220 MB` at `half_1408`)** as an optional S1.5 sidecar on desktop/Pylon (and high-RAM iPads/Macs) so `Zeratul` can pass natural-language math/binary/diff-offset subproblems to `Dragoon-Tassadar-300M` → `<exec_call>` → `/dev/tassadar` → verified exact output!
   - Add **`cowfs` branch fork/commit/discard** (`forkBranch(id)`, `diffBranch(id)`, `commitBranch(id)`, `discardBranch(id)`) directly to `RepoPackWorkspace.swift`, shared by BOTH iOS Mobile and macOS Desktop (`PureGpuDesktopFenixSandbox.swift`).
2. **In `apps/psionic-mobile` Tier 1 (`MobileWasmSandboxHost.swift`, `WNX-A1..A3` — STRICTLY iOS-ONLY):**
   - Hidden `nonPersistent()` `WKWebView` OMG-JIT is **strictly iOS-only** (where App Store §2.5.2 & W^X forbid in-process `MAP_JIT`). Only when a tool requires full POSIX pipelines (`psionic-rc.wasm`), SQL (`sqlite3.wasm`), AST parsing (`tree-sitter.wasm`), `jq`/`rg`, or `#authority` checking (`coax-check.wasm`), `FenixNS` verifies the Ed25519 signature + SHA-256 + streaming `maxArtifactBytes` cap (`EXT-A3`), packs the admitted `ro:`/`rw:` `/repo + /work` slice into a `CSHM` slot (`psionic-sandbox://shm/<slotId>?gen=<u64>`), lazily boots the hidden `nonPersistent()` `WKWebView` (`connect-src 'none'`), enforces dual `initSliceMs`/`callSliceMs` + per-branch isolated cancellation (`EXT-A1`, `EXT-A4`), executes over an in-memory `cowfs` overlay (zero `SharedArrayBuffer`!), applies the returned `{ writes, deletes, renames }` back into the Fenix branch, and tears down on `willResignActive` / `60 s` idle (`<= 150 ms`).
3. **In `apps/psionic-desktop` & `apps/psionic-code` (Zero-WebKit Purity & Lazy Materialization):**
   - `PsionicCodeDesktop.app` MUST remain **`0 WebKit / 0 JavaScriptCore / 0 Electron`** (`build.sh` `otool -L` gate). Tier-1 WASI on Desktop/CLI executes strictly out-of-process via native `wasmtime` / `node:wasi` with cached `CompiledModule`/`InstancePre` and per-branch isolated deadlines (`EXT-A4`, zero shared-engine epoch kills).
   - Mount the **exact same `FenixNS` API** (`ro:`-by-default grants aligned with `PluginGrantRecord` + `OpaqueHandleTable` + `LastHopCredentialProxy`, `OARP1` + forkable `cowfs` + `/dev/tassadar` C11 + Tier-1 `wasmtime`/`node:wasi` + Tier-2 `oa-containers` Docker/local shell).
   - **`forkBranch()` is strictly in-memory (`0` disk I/O):** Desktop NEVER writes `2,000+` files to disk during speculative `K=4..8` branch evaluation — it forks in memory in `< 0.2 ms`, runs Tier-0A/Tier-0B/Tier-1 checks, and lazily materializes to `~/.openagents/desktop/workspaces/` **only** on `commitBranch()` or when Tier-2 `bash` requires a real OS `cwd`.

### 3.4 Ch. 234 Unified Cryptographic Receipt (`fenix_exec_receipt.v1`)

Every Tier-0A (`exec-vm-v1` / `wasm-exec-v1`) and Tier-1 (`WASI`) execution emits a single deterministic receipt registered in `protocols/proto/registry.json`:

```json
{
  "schema": "fenix_exec_receipt.v1",
  "tier": "tier0a_exec_vm_v1",
  "pack_sha256": "<sha256 of OARP1 base>",
  "overlay_in_sha256": "<sha256 of sorted cowfs writes + tombstones before call>",
  "bind_spec_sha256": "<sha256 of /bind projection inputs>",
  "core_module_sha256": "<sha256 of EvModel or Class-E F64 safetensors or PMW1 wasm>",
  "call_payload_sha256": "<sha256 of <exec_call> assembly or WASI argv+stdin>",
  "exit_code": 0,
  "trap_kind": "ok",
  "fuel_used": 142,
  "exec_ms": 0.31,
  "overlay_out_sha256": "<sha256 of cowfs state after call>",
  "vm_commit_sha256": "<Ch. 234 SHA-256(bytecode || stdin || stdout || le32(exit) || le64(fuel))>",
  "trap_snapshot": {
    "enabled": false,
    "pc": 0,
    "last_op": 0,
    "stack_top": [],
    "bind_spec_sha256": "<sha256 of /bind projection inputs>"
  },
  "loss_mask": 0
}
```

---

## 4. Five Strategic Advantages This Unlocks for OpenAgents

1. **Zero Train-Serve Skew Across Every Device & Cluster:**
   - The **exact same** `OARP1` + `cowfs` + `FenixNS` + `/dev/tassadar` (`exec-vm-v1` / `wasm-exec-v1`) binary semantics execute on **iPhone (offline, App Store §2.5.2 legal)**, **macOS Pure-GPU Desktop**, **Psionic Code CLI/TUI**, **Thelio Mira TB-4.1 benchmarks**, and **Ironwood TPU7x / Fireworks RL training factories**. Bugs like Wave 1b's `2^53` vs. `PSEC_EV_VALUE_MAX = 2^26` mismatch become structurally impossible because the runtime *is* the training oracle.
2. **Sub-Millisecond Speculative `cowfs` Branching for Best-of-N (`K=8`) + `Zealot-PRM`:**
   - On Ironwood Wave 12, `octa_b`'s held-out `160`-problem accuracy jumped from **`58.1%` Greedy (`Pass@1`) → `74.4%` (`Pass@4`) → `81.2%` (`Pass@8`)**! With Fenix `cowfs`, Zeratul can fork `K = 4..8` parallel candidate workspaces over one `mmap` `OARP1` base in **`< 1 ms`** and `~0` extra RAM, run Tier-0A Tassadar verifiers + Tier-1 WASI checks + **`Zealot-PRM v4.1-True2048`** on every branch in parallel, discard losing branches cleanly, and commit only the verified winning diff!
3. **Solves Exact Arithmetic, Binary, Offset & Constraint Verification at `220 MB` CPU-Only:**
   - Ironwood Wave 16/19 proved that **`Dragoon-Tassadar-300M v3`** (`220 MB` CPU-only) hits **`98/100` bit-exact (`100/100` zero-trap)** on unseen 10-domain problems while 35B `PQ4A` Bounded-IPO struggled with GDN drift (`18/100`). Mounting `Dragoon-Tassadar-300M` + `/dev/tassadar` directly inside Fenix gives *every* agent (`Qwen3-1.7B` on iPhone, `PQ4A` 35B on Mac/Mira, `GLM-5.3-Flash` / `Inkling 2 Small` / `Neon` in cloud) a `98–100%` accurate, cryptographically receipted deterministic co-processor!
4. **Genuine Airplane-Mode Mobile Autonomy + 1-Request Cloud/Desktop Sync:**
   - Pairing Fenix `OARP1` (`6.1 MiB` for `2,100` OpenAgents files) + Tier-0A `/dev/tassadar` (`< 1 ms`, `0` WebKit) + Tier-1 `MobileWasmSandboxHost` (`psionic-rc.wasm`, `sqlite3.wasm`, `tree-sitter.wasm`) + Wanix `HTTPFS` `application/x-tar` `PATCH` turns an offline phone into a verifiable coding & data-analysis workstation that reconciles clean unified patches back to Desktop/GitHub in a single request.
5. **`100×–1,000×` Faster, Cheaper, Deterministic RL & Self-Play Factory:**
   - Docker-based RL rollouts cost seconds per episode and gigabytes of host RAM. Clean-room Fenix `OARP1` + `cowfs` + Tier-0A Tassadar / Tier-1 WASI rollouts execute at **`1,000+` isolated forks/sec per CPU core** with bit-identical replay from `(pack_sha256, seed, program)` — directly feeding Ironwood TPU7x self-play and `$0` Fireworks Serverless GRPO RL!

---

## 5. Closed-Loop Training Synchronization (Ironwood TPU7x + Fireworks RL)

The highest-leverage payoff of `FTE-v1` is **wiring the execution environment directly into our live model-training loop** while strictly obeying the **Ch. 247 Blind Firewall (`ExposureLedger`)** (`0` sealed TB-2/TB-4.1 holdouts; clean-room synthetic `OARP1` packs strictly `seed % 100000 < 90000`).

### 5.1 Clear Separation of Model Roles (Informed by Ironwood Waves 1–19 Laws)

| Model Component | Where It Trains | Exact Fenix-Tassadar Training Signal | Runtime Role in `FTE-v1` |
| :--- | :--- | :--- | :--- |
| **`Dragoon-Tassadar-300M` (`v3` `98/100` → `v4` → `v5-Fenix`)** | Ironwood **Chip #1** (direct token-level CE SFT, `seq_len = 1280`, `{2816, 1408}` MatFormer) | `(task + /bind schema + Fenix file/diff/header summary) -> <exec_call>asm</exec_call>` + trap-recovery pairs generated directly from live `/dev/tassadar` C11 execution! | **Dedicated CPU-only (`220 MB`) Tassadar compiler sidecar.** Compiles exact `exec-vm-v1` programs from Fenix `/bind` projections without touching 35B `PQ4A`'s coding weights. |
| **`PQ4A` (`35B`, `octa_b` + future `v54+`) & Fireworks `GLM-5.3-Flash` (`320B`) / `Inkling 2 Small` (`594B`)** | Ironwood **Chip #2** + **Free Fireworks Serverless GRPO RL (`$0`)** | Multi-turn ATIF v1.6 trajectories over **Fenix `OARP1` + `cowfs` sandboxes**: `repo_map` → `tassadar_bind_exec` (`loss_mask = 0` on `<exec_result>`) → `edit` → Tier-1 WASI / Tier-2 verifier → exact binary reward + partial sub-criteria + `vm_commit_sha256` receipt! | **System-2 planner & patch author.** Learns *when* to delegate exact computation to `/dev/tassadar`, *how* to inspect `/repo` via Fenix, and *how* to repair failures using real `cowfs` diff + trap feedback. |
| **`Zealot-PRM v4.1-True2048` (`350M`, `SEQ_LEN = 2048`)** | Ironwood **Chip #1** (on `v5-2048ctx`, Focal BCE + Bradley-Terry pairwise ranking + LUPI `EXEC_TRACE`) | Pairs of `(passing_cowfs_branch > failing_cowfs_branch)` forked from the same Fenix `OARP1` pack, with LUPI `EXEC_TRACE` sourced directly from real `/dev/tassadar` traps & Tier-1 WASI stderr! | **Speculative branch selector.** Scores `K=4..8` parallel Fenix `cowfs` candidate branches in `< 10 ms` before committing the winner. |
| **`Zealot-ExecRoute` (`v3.6-v5`, `100.0%` valAcc, `maxCos = 0.094`)** | Ironwood **Chip #1** (`Null(U_benign)` rank-16 cartridge) | Ground-truth tier-success labels across `(Tier 0A Tassadar, Tier 0B Zealot, Tier 1 WASI, Tier 2 Host/Docker)` measured on real Fenix episodes. | **Sub-2ms Tier Router.** Prevents wasting Tier-2 Docker boots on Tier-0A/Tier-1 tasks, and prevents wasting Tier-0A calls on full native C/Rust builds. |
| **Class-E Wasm Weight Cartridges (`wasm-cartridge.coax`)** | Deterministic Coax compiler (`0` SGD, `>= 20` conformance vectors, 1-byte tamper refusal) | Compile new deterministic Fenix verifiers into F64 safetensors: `oa.wasm.oarp1-diff-apply.v1`, `oa.wasm.json-schema-check.v1`, `oa.wasm.milp-slack-audit.v1` alongside the 3 shipped cores. | **Zero-drift exact verifiers** running identically inside `/dev/tassadar` on every device and as exact RL reward functions during training! |

### 5.2 The Daily Data-Flywheel Loop

```text
1. Clean-Room OARP1 Task Factory (seeds < 90000, Ch. 247 ExposureLedger clean)
       │
       ▼
2. Fenix cowfs K=8 Parallel Fork Rollouts (1,000+ forks/s)
   • System-2 (PQ4A / GLM-5.3-Flash / Inkling 2 Small) plans + edits /work
   • Dragoon-Tassadar-300M compiles /bind -> <exec_call> -> /dev/tassadar (loss_mask=0)
   • Tier-1 WASI / Class-E Wasm Cartridge verifies post-state & emits fenix_exec_receipt.v1
       │
       ├──► Failing / Trap Traces ──► Trap-Recovery SFT for Dragoon-Tassadar-300M v5-Fenix (Chip #1)
       ├──► (Pass, Fail) Branch Pairs + LUPI stderr ──► Zealot-PRM v4.1+ & ExecRoute (Chip #1)
       ├──► Verified Shortest-Pass Traces (320B/594B) ──► Distill into local PQ4A (Chip #2)
       └──► Exact Binary + Receipt Rewards ──► Free Fireworks GRPO RL on GLM-5.3-Flash & Inkling 2 Small
```

### 5.3 Hard Training Invariants (Zero Regressions)
1. **`loss_mask = 0` on ALL injected `<exec_result>` & `/dev/wasi` observation spans** (enforced by Ch. 234 `PsExecSpan` in `psionic-exec-call.h`).
2. **Exact Bit-Parity Across Training & Serving VMs:** `Dragoon-Tassadar-300M` training generators and Fireworks RL reward evaluators MUST call the exact compiled C11 `psionic-exec-call.c` / `wasm-exec.coax` oracle (or a unit-tested 1:1 mirror verified on `>= 1,000` randomized Tear PBT vectors) — never an unverified Python approximation.
3. **Never Static-SVD-Merge Native Assembly into `octa_b`:** Wave 1b proved static SVD merging `tassadar` into `octa_b` drops `r3_80` (`47/80 → 15/80`), and Wave 2 proved unfrozen GDN drift (`141.84%`) wrecks assembly coherence. Keep `Dragoon-Tassadar-300M` as the dedicated `220 MB` compiler sidecar (and any `PQ4A` Tassadar LoRA as a hot-swappable cartridge), while training `PQ4A` itself on **high-level delegation + Fenix tool use**.
4. **Strict Ch. 247 Blind Firewall:** Every `OARP1` training pack records `source_kind: "clean_room_synth" | "opted_in_dev_log"` and passes `ExposureLedger` canary checks before entering any training shard.

---

## 6. Reordered Pragmatic Rollout Plan (`FT-1 + FT-2` → `FT-5` → `FT-4` → `FT-3`) & E2E Acceptance Gates

Canonical execution order prioritizes shipping the **shared `FenixNS` + `cowfs` + `/dev/tassadar` vertical slice (`FT-1 + FT-2`)** first, followed immediately by **1-HTTP Desktop↔Mobile delta sync (`FT-5`)** and **parallel training sync (`FT-4`)**, deferring the heavier 5-cartridge iOS/Desktop WASI bundle (`FT-3`) until the core execution and sync loop is already proven live:

| Order | Wave | Scope & Primary Files | Hard E2E Verification Gate |
| :---: | :---: | :--- | :--- |
| **1** | **`FT-1 + FT-2`** | **Unified Vertical Slice — Deny-by-Default `FenixNS` Policy + Multi-Branch `cowfs` + Receipt Schema + Native Tier-0A `/dev/tassadar` & `/bind`:** `#authority runtime/local/fenix/fenix-ns-policy.coax` (`0` surviving mutants, `ro:`-by-default mount rules, overflow-safe `/bind` slice validation, dual init/call budgets); in-memory `forkBranch()`/`diffBranch()`/`commitBranch()`/`discardBranch()` + cycle-guarded rename chains (`maxHops = 1000`) in `RepoPackWorkspace.swift` (lazy disk materialization only on commit/Tier-2) & 1:1 TS twin in `packages/agent/src/fenix/`; `fenix_exec_receipt.v1` in `protocols/proto/registry.json`; link `psionic-exec-call.c` + `wasm-cartridge.coax` + 5 `/bind` primitives + `--dump-on-trap` into macOS Desktop (`0` WebKit/`0` JSC) and iOS (replacing `exec_vm -> js_eval` in `ZeratulMobileToolRuntime.swift:383`) + wire Desktop Minimal Chat & local `Dragoon-Tassadar-300M` (`:8095`). | `coax mutate` `0` surviving mutants; `wire-check` green; Tear PBT (`fenixCowfsBranch.pbt.test.ts`) + registered Tear model test (`fenixNs.tear.ts` `--fixed` + `pnpm test:tear:planted`) prove `0` cross-branch bleed across `K=8` concurrent forks; bit-exact `vm_commit_sha256` parity across macOS Desktop, iOS Simulator, and Node/TS on `>= 50` `/bind` + `exec-vm-v1` + 3 Class-E Wasm vectors; `< 2 ms` p95 latency; `apps/psionic-desktop/build.sh` `0 WebKit / 0 JSC` gate passes. |
| **2** | **`FT-5`** | **Tier-2 Authenticated `HTTPFS` Multipart Streaming + `application/x-tar` `PATCH` Delta Sync (`WNX-A5`, `WNX-A6`):** Expose `FenixNS` over `ServerLinkManager` (`pss1.*` HMAC) with `GET /dir/...` tree streaming, atomic tar-patch push with PAX `delete` tombstones, `ro:`/`rw:` grant enforcement, and `p9kit`-style wire-cost frame regression tests. | Live Mobile <-> macOS Desktop round-trip syncs a `2,000+`-file repo manifest in `1` HTTP call and applies a multi-file `cowfs` tar patch atomically; `..` traversal & unauthenticated origins fail closed; wire-cost regression suite green. |
| **3** | **`FT-4`** | **Training Sync (Parallelizable immediately after `FT-1 + FT-2`):** Train `Dragoon-Tassadar-300M v5-Fenix` on Ironwood Chip #1 with live `/bind` projections & `--dump-on-trap` recovery pairs; run Fenix `cowfs` `K=8` speculative branching + `Zealot-PRM v4.1+` in Zeratul; run clean-room Fenix verifier rewards in Free Fireworks GRPO RL (`GLM-5.3-Flash`, `Inkling 2 Small`) and distill winners into local `PQ4A` on Chip #2. | Live unseen `/bind` benchmark `>= 95/100` bit-exact (`100%` zero-trap) on `Dragoon-Tassadar-300M v5-Fenix`; live `TB 2.0 Core-12` & `TB 4.1 Canary-8` A/B confirms net resolution lift or GA-list cost reduction with `0` Ch. 247 contamination & `loss_mask = 0` verified. |
| **4** | **`FT-3`** | **Tier-1 Ephemeral WASI Cartridge Sandbox & Plugin-System Unification (`WNX-A1..A4`, `EXT-A1..A7`):** iOS-only lazy hidden `nonPersistent()` `WKWebView` (`connect-src 'none'`, `<= 150 ms` `willResignActive` teardown, zero-SAB `CSHM`-staged `cowfs`); Desktop/CLI out-of-process `wasmtime`/`node:wasi` (`0` WebKit) with `CompiledModule`/`InstancePre` caching + per-branch isolated deadlines (`EXT-A4`, no shared epoch kill); dual init/call budgets (`EXT-A1`); `ro:`-default grants aligned with `PluginGrantRecord` + `OpaqueHandleTable` + `LastHopCredentialProxy`; SHA-256 + `maxArtifactBytes` Ed25519-signed `PMW1` cartridges (`psionic-rc.wasm`, `jq.wasm`, `rg.wasm`, `sqlite3.wasm`, `tree-sitter.wasm`). | Offline iOS Simulator E2E executes `psionic-rc.wasm` + `sqlite3.wasm` over bundled `openagents-demo.oarp1.zst` and returns a clean `cowfs` diff card; `0` `WKWebView`s before first Tier-1 call; teardown `<= 150 ms`; network fetch blocked by CSP; Desktop remains `0 WebKit / 0 JSC` with zero collateral cancellation across concurrent `K=8` branches. |
