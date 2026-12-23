# Experimental Specification: Psionic Code in Blood (`apps/psionic-code-blood/`)

- **Date:** 2026-12-22
- **Status:** Experimental Hybrid Native Client (`v0.2.0` — `Phase 0`, `Phase 1`, and `Phase 2` live in `apps/psionic-code-blood/`, `#15051`; canonical shipped product remains `apps/psionic-code/`)
- **Target Toolchain:** `anomalyco/blood` `v0.0.19` (`#54f5e63e`, store vintage `#c0ae8ad1`, `darwin-arm64` / `linux-x86_64` / `linux-arm64`)
- **Comparison Baseline:** `@openagentsinc/psionic-code` (`v0.6.0` @ `dd20744fe1`, Bun standalone Mach-O + `@opentui/core@0.9.18` `libopentui.dylib` + Effect `4.2.0`)

---

## 1. Motivation: The OpenCode Bun-to-Blood Signal

In the Blood `v0.0.19` launch announcement (`2026-12-22`, `[00:49]`–`[01:04]`), Kit Langton disclosed that Anomaly rewrote the **OpenCode TUI client** (excluding the server) from Bun/TypeScript into Blood (`pkg/tui` + `pkg/terminal` + `pkg/vt`):

| Metric (OpenCode TUI Client, Without Server) | Bun + OpenTUI | Blood (`v0.0.19`) | Reported Improvement |
| --- | ---: | ---: | --- |
| **Standalone Executable Footprint** | `111 MB` | `5 MB` | **`22.2x` smaller** |
| **Conversation Cold-Open Latency** | `267 ms` | `10 ms` | **`26.7x` faster** |
| **Resident Memory (RSS)** | Baseline (`100` units) | `5` units | **`~20x` less RAM** |

**Psionic Code (`apps/psionic-code/`)** shares the exact same runtime substrate that made the Bun OpenCode TUI heavy:
1. **Binary Footprint (`observed` on `darwin-arm64`):** The compiled Bun CLI binary (`psionic-code` in `@openagentsinc/psionic-code-darwin-arm64/bin/`) is **`188,163,314` bytes (`179.4 MiB`)**, paired with **`6,912,640` bytes (`6.59 MiB`)** for `libopentui.dylib` — **`195.08 MB` (`186.0 MiB`)** just for the client/TUI binary before counting local Metal sidecars (`psionic-qwen4-serve` at `3.1 MiB`).
2. **Cold Startup & Session Hydration Tax:** Every cold CLI invocation boots JavaScriptCore inside Bun, initializes the Effect `4.2.0` module graph, and `dlopen`s `libopentui.dylib`. Opening or exporting a saved multi-hundred-turn conversation (`~/.openagents/psionic-code/sessions/<sessionId>.jsonl` — over `11,300` session files on active developer machines) allocates tens of thousands of short-lived V8/JSC strings and `Schema.fromJsonString` AST objects before painting frame `0`.
3. **Developer Inner-Loop Recheck Speed:** Blood's `"K2"` content-addressed `store_v2` + precompiled `sysroot.k2` rechecks single-file edits across million-line workspaces in **`78–200 ms`** and skips unchanged pure tests (`executed=0 cached=N`).

This specification defines **`apps/psionic-code-blood/`** (`psi-blood`): an experimental, clean-room **Blood** client, session reader/exporter, fuzzy workspace picker, and Darklit v2 `pkg/tui` renderer that speaks **100% byte-compatible Psionic Code v0.6.0 disk and loopback wire formats** so we can measure real, apples-to-apples speedups on our own workloads.

---

## 2. Architectural Split: What Belongs in Blood vs. `PsionicEngine` & `Coax`

Notice the load-bearing qualifier in Kit's transcript: **"Without the server, the Bun version is over 100 megabytes, and the Blood version is 5."**

A successful experimental Blood port of Psionic Code must draw a crisp architectural boundary across three layers:

```mermaid
flowchart LR
  subgraph Client["apps/psionic-code-blood (psi-blood, ~1-4 MB Pure Blood)"]
    CLI["@derive(cli.Command)\nCLI & Subcommands"]
    TUI["Darklit v2 pkg/tui\n+ pkg/terminal + VList"]
    SES["Zero-DOM std.json.Cursor\nSession DAG & ATIF-v2.0"]
    FUZ["pkg/fuzzy @file &\n/command Picker"]
  end

  subgraph Disk["~/.openagents/psionic-code/ (Byte-Identical Disk State)"]
    JSONL["sessions/<id>.jsonl\n+ history.jsonl"]
    SQL["sessions/catalog.sqlite\n(pkg/bsqlite WAL)"]
    SVC["service.json\n(127.0.0.1 Daemon Lease)"]
  end

  subgraph Engine["Execution & Inference Backends (Unchanged)"]
    DAE["PsionicEngine Daemon\n(HTTP + SSE on 127.0.0.1)"]
    LOC["Local Psionic Sidecars\n(psionic-qwen4-serve Coax/Metal/CUDA)"]
    API["OpenAgents Cloud API\n(https://openagents.com/api/v1)"]
  end

  CLI --> SES
  CLI --> TUI
  TUI --> FUZ
  SES <--> JSONL
  SES <--> SQL
  TUI <--> SVC
  SVC --> DAE
  DAE --> LOC
  DAE --> API
  TUI -. "Direct loopback HTTP SSE (--local)" .-> LOC
```

### 2.1 Why This Boundary Is Optimal
1. **GPU/ML Kernels Stay in Coax (`vendor/psionic/` & `vendor/coax/`):** Blood `v0.0.19` has **no GPU compute kernel backend** (no CUDA PTX/MMA, no Apple Metal 4 TensorOps). Local model serving (`psionic-qwen4-serve`, `psionic-glimmer-serve`, `psionic-nemochonk-serve`, `openagents-swarm`) already ships as `461 KB`–`3.1 MB` native Coax binaries and remains untouched.
2. **Unaudited `pkg/tls` Never Touches WAN Traffic:** Blood `v0.0.19` explicitly marks `pkg/tls` and `std.crypto` as **unaudited pre-alpha — do not use in production**. By speaking plaintext HTTP/SSE strictly over `127.0.0.1` (`~/.openagents/psionic-code/service.json` to `PsionicEngine` or `127.0.0.1:8093/v1` to `psionic-qwen4-serve`), `psi-blood` needs **zero unaudited TLS** while preserving OpenAgents' mandatory rule that 100% of cloud Google/Gemini traffic routes through `https://openagents.com/api/v1` via the host daemon.
3. **Zero Migration Friction (Shared `~/.openagents/psionic-code/` State):** Because `psi-blood` reads the exact same `sessions/*.jsonl` DAG records (`session_start`, `prefix_snapshot`, `user_prompt`, `assistant_tool_calls`, `tool_call`, `assistant_turn`, `compaction`, `turn_error`) and `history.jsonl`, a developer can run `psi` (Bun) and `psi-blood` (Blood) side-by-side against the exact same sessions.

---

## 3. Subsystem-by-Subsystem Mapping (`apps/psionic-code` → `apps/psionic-code-blood`)

| Psionic Code Layer (`apps/psionic-code/`) | Current Stack (`v0.6.0`) | Experimental Blood Stack (`apps/psionic-code-blood/`) | Structural Win |
| --- | --- | --- | --- |
| **DI & Capability Wiring** | Effect `4.2.0` (`Context.Service`, `Layer`, `Effect.gen`) | Blood static `service`, `layer`, `needs { ... }`, `provide { ... }`, and `package.blood` `Grant { via }` | **Zero runtime fiber/tag allocation**; `provide { std.sys.MemFs }` memoizes pure tests (`cached=N`). |
| **CLI Argument Parsing** | `effect/cli` (`src/cli.ts`, `src/cli/commands.ts`) | `@derive(cli.Command)` (`std.cli`) | Compile-time flag/help generation; **`~1–3 ms` cold `--version` / `--help`** vs. `~55–90 ms` Bun boot. |
| **Terminal UI & Layout** | `@opentui/core@0.9.18` (`6.91 MB` Zig/FFI `libopentui.dylib`) | Pure-Blood `pkg/tui` + `pkg/terminal` (`0` C sources, `16 B` two-lane cells, `tui.VList` Fenwick scrollback) | Single static binary (`0` `.dylib` sidecars); **`@budget(max_heap_allocs: 0)`** warm frames; `is_following_tail()` separated from `vr.at_bottom`. |
| **Terminal Escape Safety** | JS regex/string sanitizers | `terminal.has_term_hazard(s)` + `v.text_untrusted(s)` + `u.keys_from_host(h)` | Zero-allocation scan on clean text; untrusted tool/LLM stdout cannot spoof CSI/OSC or resize events. |
| **Session `.jsonl` Hydration** | `fs.readFileSync` + `Schema.fromJsonString` per line (`transcriptJsonlCodec.ts`) | Streaming `std.json.Cursor` over reusable line slices (`session.blood`) | Skips unused megabyte fields (`sentSystemPrompt`, `sentInlineToolsJson`, raw `thoughtSignature`) in-place without building a JSON DOM. |
| **Session Catalog SQLite** | `@effect/sql-sqlite-bun` / `node:sqlite` (`catalog.sqlite`) | Pure-Blood `pkg/bsqlite` (`201K` LOC, `0 unsafe`, `linear` `bsqlite.Statement`) | Interoperates with WAL-mode SQLite 3 files with compile-time linear statement finalization and frozen-clock deterministic tests. |
| **Workspace `@file` & `/` Fuzzy** | TS scorer + freestanding Coax Wasm leaf (`coaxFuzzyRanker.ts`) | Pure-Blood `pkg/fuzzy` (`fuzzy.CaseMode.Smart`) | Native SIMD/scalar scoring directly on borrowed path slices with bounded top-$K$ selection. |
| **Edit Diffing & Patch Match** | `src/tui/diff.ts` + Myers line ops | `pkg/diff` (`edit_match.blood`, direct port of OpenCode `edit.ts` multi-pass fuzzy matcher) | Native multi-pass fuzzy hunk matching and unified diff rendering. |
| **Trajectory Export (`ATIF-v2.0`)** | `src/chat/atif/` (`documentBuilder.ts`) | Streaming `std.bytes.Bytes` JSONL/Markdown writer (`atif.blood`) | Single pre-sized `Bytes` buffer emit (`push_str_with` JSON escaping) with near-zero intermediate heap churn. |
| **Testing & Model Checking** | `vitest` + `@anomaly/tear@0.4.0` | `blood test` + `std.Tape` PBT + `pkg/verify` (`Model<S,A>`) | Built-in shrinking (`--replay`) + exhaustive finite-state concurrency checking + `<200 ms` incremental `blood check`. |

---

## 4. Darklit v2 & Blood `v0.0.19` Safety Invariants

Every screen and module inside `apps/psionic-code-blood/` must obey both OpenAgents' **Darklit v2** design rules (`docs/design/DESIGN-BIBLE.md`) and Blood `0.0.19`'s pre-alpha safety discipline:

1. **Darklit v2 Terminal Fidelity:**
   - Ground background is pure `#000000` (`tui.Color.rgb(0, 0, 0)`), elevated cards `#0A0A0C` / `#111114`, muted chrome `#8A8F98`, primary ink `#F2F4F8`, accent `#5E9EFF` / `#34D399`.
   - **Zero ALL-CAPS chrome headers or badges** (sentence/title case only: `Psionic Code`, `Session`, `Turns`, `Context`, `Ready`, never `SESSION` or `READY`), **zero `■` bullets** (use `·` or `○`/`●` ring glyphs), `"Log in"` (never `"Sign in"`), and **USD `$` formatting only** (e.g. `$0.00` local, `$0.04` cloud — never `sats` or `Wallet` in v1.0 UI).
   - Every frame rendered in tests must pass both `tui.lint_layout(decl, laid)` (`0` collapsed interactive controls) and `tui.audit_frame(decl, laid, grid)` (`0` sibling overlaps).
2. **Blood `v0.0.19` Pre-Alpha Ownership & Security Guardrails:**
   - **No Nested Mutable Aliasing in Call Args:** Because Blood `0.0.19` documents an open soundness gap on `f(p, g(mut p))` (`UPGRADE.md`), never nest a `mut` call inside another call reading the same binding; evaluate `let step = g(mut p)` on its own line first.
   - **Explicit Visibility & Zero `unsafe`:** Every item and struct field carries explicit `pub` or `priv` (`0` bare items, `0` `unsafe`, `0` C FFI in `psionic-code-blood`'s own sources).
   - **Zero Silent-Clone Traps:** Use `: view str` on string slices (`let rest: view str = line[a..b]`), `v.get_view(i)` over cloning `v.get(i)`, `std.json.Cursor` over cloning `Value.get`, and `std.bytes.Bytes.clear()` (never `str.clear()`, which taints pure tests as `HostEffectful`).
   - **Differential Equivalence Over Benchmark-Only Validation:** Learning directly from `anomalyco/blood` Issues `#27`–`#38` (`bawk` coercion bugs missed by 18 benchmark suites), every `session.blood` and `atif.blood` output shape is tested against real Psionic Code `v0.6.0` `.jsonl` records, including `parentUuid` branch rewinds, compaction boundaries, escaped UTF-8 quotes/newlines, and malformed/blank line resilience.

---

## 5. `Phase 0` Architecture & Directory Layout (`apps/psionic-code-blood/`)

`apps/psionic-code-blood/` is a self-contained Blood `v0.0.19` package outside the `pnpm` TypeScript workspace (zero Node/Bun dependencies):

```text
apps/psionic-code-blood/
├── .gitignore                  # Ignores .blood/, target/, and local bench/build binaries
├── README.md                   # Quickstart, CLI usage, and reproducible benchmark commands
├── package.blood               # Blood v0.0.19 manifest (deps: tui, terminal, fuzzy, ui.tokens; test_deps: verify)
├── package.lock                # Deterministic Blood stdlib/pkg lockfile
├── main.blood                  # @derive(cli.Command) CLI: sessions, open, render-frame, export, fuzzy, bench
├── session.blood               # Zero-DOM std.json.Cursor Psionic Code v0.6.0 .jsonl parser & DAG branch resolver
├── atif.blood                  # ATIF-v2.0 (.atif.jsonl) & Markdown (.md) trajectory exporter
├── tui_view.blood              # Darklit v2 (#000000) pkg/tui retained-frame session screen + Fenwick VList
├── fuzzy_files.blood           # @file & /command fuzzy matcher over pkg/fuzzy
└── psionic_blood_tests.blood   # MemFs unit tests, std.Tape property tests, tui.TestApp layout/frame audits, @budget(0)
```

### Supported CLI Verbs in `Phase 0` (`psi-blood`)
1. `psi-blood --version` / `psi-blood --help` — Instant native CLI metadata & flag dispatch.
2. `psi-blood sessions [--home DIR] [--cwd DIR] [--limit N] [--json]` — Scans `~/.openagents/psionic-code/sessions/*.jsonl`, extracts session metadata/turn counts/token totals/first-prompt previews, and prints either Darklit-aligned compact rows or JSON.
3. `psi-blood open [SESSION_ID_OR_PATH] [--cols W] [--rows H] [--ansi | --plain | --json]` — Opens a Psionic Code `.jsonl` session (by path, session ID, or `latest`), resolves the active `uuid` / `parentUuid` branch across compactions/rewinds, hydrates the `tui.VList` virtualized transcript, and renders the initial Darklit v2 `pkg/tui` viewport frame (`--ansi` emits exact terminal escape bytes; `--plain` emits plain rows; `--json` emits parse + layout + frame metrics). **This directly benchmarks Kit's "open a conversation" path end-to-end.**
4. `psi-blood export [SESSION_ID_OR_PATH] [-f atif|md] [-o OUT] [--force]` — Exports a saved Psionic Code `.jsonl` session to `ATIF-v2.0` JSONL or Markdown, matching `psionic-code export`.
5. `psi-blood fuzzy <QUERY> [FILE_LIST_PATH] [--limit K]` — Ranks workspace `@file` candidates using `pkg/fuzzy` smart-case scoring with a bounded top-$K$ buffer.
6. `psi-blood bench [--turns N] [--iters K] [--json]` — Built-in self-contained microbenchmark harness generating deterministic synthetic Psionic Code `.jsonl` sessions (with realistic multi-KB `sentSystemPrompt`, `sentInlineToolsJson`, `assistant_tool_calls`, `tool_call` diffs, and `assistant_turn` usage blocks) and timing in-process parse + DAG branch reconstruction + Darklit v2 `pkg/tui` frame rasterization + `ATIF-v2.0` serialization + `@file` fuzzy ranking.

---

## 6. Multi-Phase Roadmap Beyond `Phase 0`

- **`Phase 0` (This Commit — Spec + Core Vertical Slice + Legit Benchmarks):**
  - Ship `apps/psionic-code-blood/` (`session.blood`, `atif.blood`, `tui_view.blood`, `fuzzy_files.blood`, `main.blood`, `psionic_blood_tests.blood`) compiling cleanly to a single native `arm64` Mach-O under Blood `0.0.19` (`blood check`, `blood lint`, `blood test`, `blood build`).
  - Benchmark head-to-head against `@openagentsinc/psionic-code` (`188.16 MB` Bun Mach-O + `6.91 MB` `libopentui.dylib` and `bun apps/psionic-code/src/cli.ts`) across binary size, cold startup, 50/500/2,000-turn session open + frame render, `ATIF-v2.0` / Markdown export, `@file` 10K-path fuzzy search, and peak RSS (`/usr/bin/time -l`).
- **`Phase 1` & `Phase 2` (Shipped in `v0.2.0`, `#15051` — Interactive Darklit v2 TUI + `service.json` Loopback Daemon + `--local` Sidecars + `pkg/bsqlite` WAL Catalog + `pkg/verify` Proofs):**
  - Added `tui_app.blood` (`tui.run` + `terminal.WakeChannel` + `tui.TextInputState` composer with `@file` / `/command` autocomplete, `[y]/[a]/[n]` approval card, and mid-stream `Enter` steering), `loopback_http.blood` (strict `127.0.0.1` HTTP/1.1 + chunked SSE client blocking `https://` and non-loopback hosts with `0` `pkg/tls` code), `daemon_client.blood` (`0600` `service.json` attach, `health`, `ps`, `create`, `prompt`, `steer`, `approve`, `deny`, `logs --follow/--until-approval`), `local_psionic.blood` (`--local` auto-discovery & streaming `POST /v1/chat/completions` against `psionic-glimmer-serve` / `psionic-qwen4-serve`), `catalog_sql.blood` (`pkg/bsqlite` WAL `.session-catalog.sqlite` + `session_messages_fts` + punctuation-safe `INSTR` fallback + `history.jsonl`), and `verify_model_tests.blood` (`pkg/verify` exhaustive state-space proof catching `6/6` planted protocol mutants).
  - Verified release binary size **`3,112,272 B` (`2.97 MiB` / `3.11 MB` `<= 4 MB`)** with `0` external `.dylib`s, **`4.15 ms`–`5.07 ms`** 500-turn open at **`4.08 MiB` RSS**, `0` warm-frame heap allocations, `4/4` cross-runtime tests in `apps/psionic-code/tests/blood-client-interop.test.ts`, and live E2E turns against both `psionic-glimmer-serve` (`127.0.0.1:8096`) and `psi --serve` (`OpenAgents Cloud` `google/gemini-3.8-flash`).
- **`Phase 3` (Selective Adoption Gate):**
  - Evaluate whether `psi-blood` graduates to an official ultra-lightweight `psi-tui` client binary shipped alongside `PsionicEngine`, or serves as a fast native sidecar/reference driving AOT and startup wins back into `apps/psionic-code/`.

---

## 7. Benchmark Protocol & Reproducible Results

To keep benchmarks honest and reproducible (`AGENTS.md` — no synthetic strawmen or unrun numbers):
- **Hardware & OS:** Apple Silicon macOS (`arm64`), measured with warm filesystem cache, `SSH_CONNECTION=1`, isolated temporary `HOME` containing identical deterministic Psionic Code `v0.6.0` `.jsonl` session transcripts (including realistic `12 KB` `sentSystemPrompt` + `24 KB` `sentInlineToolsJson` on `session_start` so streaming field-skip is tested realistically, plus multi-round `assistant_tool_calls`, `tool_call` Myers diff metadata, and `assistant_turn` token metrics).
- **Competitors Measured:**
  1. **Compiled Bun Binary (`psionic-code`):** Shipped Mach-O (`188.16 MB` + `6.91 MB` `libopentui.dylib`).
  2. **Source Bun CLI (`bun apps/psionic-code/src/cli.ts`):** `v0.6.0` HEAD (`dd20744fe1`) on Bun.
  3. **Compiled Blood Release Binary (`psi-blood`):** `blood build` LLVM `-O3` native `arm64` Mach-O (`apps/psionic-code-blood/`).
- **Metrics Recorded (Populated in Section 7.1 After Live Execution):**
  1. Standalone executable bytes + dynamic library sidecars (`stat -f%z`, `otool -L`).
  2. Cold process wall time (`--version`, `--help`) across $N = 30$ spawns (median / p95).
  3. Cold **Session Open** wall time (process spawn → read `.jsonl` → reconstruct active `uuid`/`parentUuid` DAG branch → layout & rasterize 120×36 Darklit v2 TUI viewport → write ANSI frame) across `50`, `500`, and `2,000` turns.
  4. End-to-end **Session Export (`export --format md` & `--format atif`)** wall time & peak RSS (`/usr/bin/time -l` `maximum resident set size`) head-to-head against `psionic-code export`.
  5. **10,000-path `@file` Fuzzy Filter** latency and **Incremental `blood check` / `blood test`** recheck time.

*(Section 7.1 below records the live benchmark receipts measured on this host.)*

### 7.1 Live Measured Benchmark Receipts (Apple M5 Max, 18 Cores, 128 GB RAM, macOS 26.4)

- **Measured Artifacts:**
  - **Bun Compiled CLI (`psionic-code`):** `188,163,314 B` (`179.45 MiB`, SHA-256 `b32ea6c1de7badc535385d0beec8432e8b29fe4e0e90d929dfdaede15edcad27`) + **`libopentui.dylib`:** `6,912,640 B` (`6.59 MiB`, SHA-256 `ed4605399ab3202535e8a78b53bd48111248657bf07052691fa1396655cf39ef`) = **`195,075,954 B` (`186.04 MiB` / `195.08 MB`)**
  - **Blood Release CLI (`psi-blood`, `blood 0.0.19` `#54f5e63e`):** **`1,061,801 B` (`1.01 MiB` / `1.06 MB` unstripped; `1,073,808 B` stripped + ad-hoc `codesign`, SHA-256 `bf237fea122c07a03db3a554b88305482fa8ccba1f77d77f3a8cfaece56414ae`)**, linking **only** `/usr/lib/libSystem.B.dylib` (`0` external `.dylib` sidecars).

#### A. Binary Footprint & Cold CLI Startup ($N = 25$ Spawns, Warm FS Cache)

| Metric | Psionic Code (Bun + `libopentui.dylib`) | `psi-blood` (Blood `v0.0.19`) | Measured Improvement |
| --- | ---: | ---: | --- |
| **Client + TUI Binary Size** | `195,075,954 B` (`195.08 MB`) | `1,061,801 B` (`1.06 MB`) | **`183.7x` smaller** |
| **Cold `--version` Wall Time (Median / p95)** | `69.59 ms` / `76.69 ms` | `2.00 ms` / `2.23 ms` | **`34.8x` faster** |
| **Cold `--help` Wall Time (Median / p95)** | `70.28 ms` / `71.77 ms` | `2.11 ms` / `2.29 ms` | **`33.3x` faster** |
| **Cold `--version` Max RSS (`/usr/bin/time -l`)** | `194.56 MB` (`185.5 MiB`) | `1.87 MB` (`1.78 MiB`) | **`104.2x` less RSS** |
| **Cold `--version` Peak Footprint (macOS)** | `74.20 MB` (`70.8 MiB`) | `1.15 MB` (`1.09 MiB`) | **`64.7x` smaller footprint** |

#### B. Cold Conversation Open + 120×36 TUI Viewport Frame Render (Direct Match to Kit's `267 ms -> 10 ms` Metric)

Each session `.jsonl` includes a realistic `session_start` (`15 KB` `sentSystemPrompt` + `11 KB` `sentInlineToolsJson`) plus `4` DAG-linked JSONL records per turn (`user_prompt`, `assistant_tool_calls`, `tool_call` with Myers diff counts, `assistant_turn` with token usage). Bun runs `loadSavedSession` + `reconstructTurnsFromChatHistory` + `@opentui/core` 120×36 frame render; `psi-blood open` runs `std.json.Cursor` DAG projection + `tui.VList` Fenwick build + Darklit v2 `pkg/tui` 120×36 ANSI frame render:

| Session Scale | `.jsonl` Size | Bun + `@opentui/core` Median (p95) | `psi-blood open` Median (p95) | Speedup | Bun Max RSS / Footprint | `psi-blood` Max RSS / Footprint | Memory Win |
| --- | ---: | ---: | ---: | --- | ---: | ---: | --- |
| **`50` turns** (`201` records) | `88.9 KB` | `254.18 ms` (`287.60 ms`) | **`2.72 ms`** (`3.27 ms`) | **`93.4x` faster** | `172.31 MB` / `114.69 MB` | **`2.90 MB`** / **`1.70 MB`** | **`59.4x` less RSS** (`67.3x` fp) |
| **`500` turns** (`2,001` records) | `642.7 KB` | `263.31 ms` (`293.98 ms`) | **`6.65 ms`** (`7.08 ms`) | **`39.6x` faster** | `187.56 MB` / `116.98 MB` | **`4.85 MB`** / **`3.64 MB`** | **`38.7x` less RSS** (`32.2x` fp) |
| **`2,000` turns** (`8,001` records) | `2.50 MB` | `331.44 ms` (`355.75 ms`) | **`19.30 ms`** (`19.92 ms`) | **`17.2x` faster** | `209.31 MB` / `142.59 MB` | **`11.24 MB`** / **`10.06 MB`** | **`18.6x` less RSS** (`14.2x` fp) |

> **Comparison to Anomaly's OpenCode TUI Numbers:** Kit reported `267 ms -> 10 ms` (`26.7x`) and `~20x` less RAM on OpenCode's TUI rewrite. On Psionic Code's `500`-turn session (`642.7 KB`), Bun + `@opentui/core` measured **`263.31 ms`**, while `psi-blood` measured **`6.65 ms`** (**`39.6x` faster**) at **`38.7x` lower RSS** (`32.2x` lower macOS `peak memory footprint`).

#### C. End-to-End Compiled CLI `export` (`psionic-code` Mach-O vs. `psi-blood` Mach-O)

| Workload | `psionic-code` (Compiled Bun) | `psi-blood` (Compiled Blood) | Speedup & RSS Reduction |
| --- | ---: | ---: | --- |
| **`50`-turn `export -f md`** | `78.24 ms` (`210.60 MB` RSS) | **`11.11 ms`** (`2.52 MB` RSS) | **`7.0x` faster · `83.5x` less RSS** |
| **`500`-turn `export -f md`** | `90.89 ms` (`221.22 MB` RSS) | **`15.01 ms`** (`4.47 MB` RSS) | **`6.1x` faster · `49.5x` less RSS** |
| **`2,000`-turn `export -f md`** | `111.53 ms` (`250.05 MB` RSS) | **`27.20 ms`** (`11.70 MB` RSS) | **`4.1x` faster · `21.4x` less RSS** |
| **`50`-turn `export -f atif`** | `85.15 ms` (`219.27 MB` RSS) | **`12.76 ms`** (`2.52 MB` RSS) | **`6.7x` faster · `86.9x` less RSS** |
| **`500`-turn `export -f atif`** | `115.50 ms` (`242.96 MB` RSS) | **`14.98 ms`** (`4.47 MB` RSS) | **`7.7x` faster · `54.3x` less RSS** |
| **`2,000`-turn `export -f atif`** | `197.01 ms` (`285.02 MB` RSS) | **`29.15 ms`** (`11.93 MB` RSS) | **`6.8x` faster · `23.9x` less RSS** |

#### D. Warm In-Process Subsystems (`psi-blood bench`, 40 Iterations) & Developer Iteration Speed

| Subsystem / Gate | `50` Turns | `500` Turns | `2,000` Turns | Notes |
| --- | ---: | ---: | ---: | --- |
| **`std.json.Cursor` Parse + `uuid`/`parentUuid` DAG Walk** | `396.6 µs` | `3.86 ms` | `15.34 ms` | Skips `26 KB` `session_start` system/tool blobs in place (`~163 MB/s` effective JSONL throughput). |
| **Darklit v2 `pkg/tui` + Fenwick `VList` 120×36 Frame Render** | `42.5 µs` | `80.5 µs` | `175.5 µs` | `>5,600–23,500` frames/sec; `O(log N)` Fenwick viewport seek keeps 2,000-turn renders sub-`200 µs`. |
| **`ATIF-v2.0` Streaming Buffer Serialization** | `9.5 µs` | `97.8 µs` | `383.8 µs` | Single pre-sized `std.bytes.Bytes` buffer (`2.17 MB` ATIF output in `0.38 ms` = `~5.6 GB/s`). |
| **`pkg/fuzzy` `@file` Smart-Case Picker (`10,000` Paths)** | `107.2 µs` | `105.8 µs` | `104.6 µs` | `~0.11 ms` to rank 10,000 workspace paths (`<1/150th` of a 60 Hz frame budget). |
| **Incremental `blood check` (`apps/psionic-code-blood/`)** | — | **`23.44 ms`** | — | Warm `"K2"` store + `sysroot.k2` full package type + ownership check (`blood test` cached: `289.8 ms`). |
