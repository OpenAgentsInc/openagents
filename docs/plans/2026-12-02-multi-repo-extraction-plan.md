# Four-Repo Extraction Plan: `coax`, `psionic`, `gamebuilder`, and `openagents`

- **Date:** 2026-12-02
- **Baseline commit:** `701655bd35` (`origin/main`, 26,373+ tracked files across 14 root dirs)
- **Status:** Drafted & ready for phased execution
- **Target GitHub Repositories:**
  1. **`OpenAgentsInc/coax`** — **PUBLIC** (created empty: `https://github.com/OpenAgentsInc/coax`)
  2. **`OpenAgentsInc/psionic`** — **PUBLIC** (existing repo with **19 GitHub stars**, last pushed 2026-10-10 as old Rust stack; **nuke in-place to pure Coax while preserving stars & archive tag**)
  3. **`OpenAgentsInc/gamebuilder`** — **PRIVATE** (created empty: `https://github.com/OpenAgentsInc/gamebuilder`; supersedes `OpenAgentsInc/gamebuilder-prev`)
  4. **`OpenAgentsInc/openagents`** — **PUBLIC** (this repo, slimmed to the Effect v4 / `@effect/ui` product apps, `@openagentsinc/*` packages, CLI/daemon/API/protocols, and non-extracted books)

---

## 1. Goal & Target Topology

Today, `coax/` (5,693 files), `psionic/` (7,735 files), and `metaverse/` (6,344 files) account for **75.0%** (`19,772` / `26,373`) of tracked files in `OpenAgentsInc/openagents`, while the entire Effect/TS product (`apps/{desktop,web,ios,android}` + `packages/@openagentsinc/*`) is **~5%**.

Splitting into four strictly acyclic repositories gives each project an honest boundary, independent release cadence, clean public/private visibility, and fast local clones/checks:

```text
                       ┌───────────────────────────────┐
                       │     OpenAgentsInc/coax        │  PUBLIC
                       │  Compiler, stdlib, generic    │
                       │  web host, remote runner,     │
                       │  Coax book                    │
                       └───────▲───────────────▲───────┘
                               │               │
             vendor/coax (git  │               │  vendor/coax (git submodule)
             submodule + bin)  │               │  + released coax binary
                               │               │
      ┌────────────────────────┴───┐       ┌───┴────────────────────────────┐
      │   OpenAgentsInc/psionic    │       │    OpenAgentsInc/openagents    │  PUBLIC
      │   PUBLIC (19★ preserved)   │       │  Effect/TS Desktop, Web, iOS,  │
      │   Pure-Coax ML inference & │◄──────┤  Android, @openagentsinc/*,    │
      │   training (Metal/CUDA/CPU)│  bin  │  CLI, daemon, API, bitcoin,    │
      │   + Psionic book           │ rel.  │  nostr, pay, proto, evals      │
      └────────────▲───────────────┘       └────────────────────────────────┘
                   │
                   │ vendor/coax + vendor/psionic (git submodules)
                   │
      ┌────────────┴────────────────────────────────────────────────────────┐
      │                  OpenAgentsInc/gamebuilder                          │  PRIVATE
      │  Metaverse Engine, Everglade, GameBuilder, worlds, rooms,           │
      │  game web surfaces, 3D asset registry, Metaverse + Everglade books  │
      └─────────────────────────────────────────────────────────────────────┘
```

### Strict Dependency Direction (Zero Cycles)
1. **`coax`** depends on **nothing** (pure language, compiler, core stdlib, open protocol libs, generic Wasm/WebGPU browser host).
2. **`psionic`** depends ONLY on **`coax`** (`vendor/coax`). Zero dependency on `gamebuilder` or `openagents`.
3. **`gamebuilder`** depends ONLY on **`coax`** (`vendor/coax`) and **`psionic`** (`vendor/psionic`). Zero dependency on `openagents` product apps.
4. **`openagents`** depends on **`coax`** (`vendor/coax` for `apps/cli`, `apps/daemon`, `pay/`, `coax-api`, `bitcoin/`, `nostr/`) and consumes **`psionic`** as a **versioned compiled binary release** (`psionic-inkling-serve` in `apps/desktop/script/stage-psionic.ts`, with optional `PSIONIC_DIR` local override for co-development) plus optional `vendor/psionic` only where `apps/cli` (`pylon` / `dictate`) still compiles Psionic libs from source.

---

## 2. Exact File Ownership Matrix

Measured directly from `origin/main` (`f658d9947a` / `701655bd35`):

### A. `OpenAgentsInc/coax` (PUBLIC — ~4,600 files)

> **Rule:** Only language, compiler, general-purpose stdlib, open wire/protocol libs, generic Coax Native Web host, remote build runner, and the Coax book go here. Product-specific APIs, game rooms, and OpenAgents agent harnesses do **not** move into `coax`.

| Current Path in `openagents` | Destination in `OpenAgentsInc/coax` | Notes |
| --- | --- | --- |
| `coax/src/`, `coax/bootstrap/`, `coax/platform/`, `coax/generated/` | `src/`, `bootstrap/`, `platform/`, `generated/` | C++20 `coax0` bootstrap + C platform runtime |
| `coax/lib/compiler/` | `lib/compiler/` | Self-hosted Coax compiler passes |
| `coax/build.sh`, `bootstrap-build.sh`, `provenance*`, `publish*`, `refresh-*`, `release*`, `mutation-gate.sh`, `seed-portability.sh`, `check-proto-cap.sh`, `changelog*` | repo root | Compiler build, provenance & release pipeline (releases now publish to `OpenAgentsInc/coax` GitHub Releases + GCS cache) |
| `coax/*.md`, `coax/grammar.ebnf`, `coax/docs/`, `coax/reviews/`, `coax/audits/` | repo root / `docs/` | Language spec, grammar, invariants, memory/borrow verification docs |
| `coax/tests/`, `coax/examples/`, `coax/tools/`, `coax/perf/` | `tests/`, `examples/`, `tools/`, `perf/` | Compiler & stdlib test suites |
| `coax/lib/{bounded,clip,clock,handle,ieee,kept,quantity,sequence,checker-checks}.coax`, `coax/lib/{sys,net,json,encoding,text,image,qr,crypto,gpu,proto,compute,nn,ui_core,script,media,tui,nostr,bitcoin,lightning,lnaddr,x402,mcp}/` | `lib/...` | Core stdlib + reusable open protocol libraries (loaded by `psionic`, `gamebuilder`, and `openagents`) |
| `coax/web/{wasm.sh,tool.sh,serve.c,serve.sh,serve-*.h,coax.h,*.js,wasm-chrome.coax,shot.coax,web.md,HTTP.md,STORAGE.md}` | `web/...` | Generic Coax Native Web runtime & Wasm/WebGPU host (NO product routes) |
| `coax/remote/` | `remote/` | Generic remote build host runner & reusable git hook templates |
| `books/coax/` + `scripts/coax-release.sh` + `scripts/publish-coax-book.py` | `book/` + `scripts/` | The Coax Book (`books/coax` checks run natively inside `OpenAgentsInc/coax`) |

**What stays OUT of `OpenAgentsInc/coax` (relocated inside `openagents` or `gamebuilder` before Phase 1):**
- `coax/web/api/` (667 files), `coax/web/{agent,project,repo,boat,voice,unlock,compat,goldens,tests}/` → `services/api/` (or `server/`) in `openagents`
- `coax/web/room/` (418 files), `coax/web/flyover/`, `coax/web/script-job/`, `coax/web/everglade-parity*` → `room/` & `tools/` in `gamebuilder`
- `coax/lib/{agent,workos,gateway,microcoder,rlm,lean,systemone,inky,convex-sync,boat,gbench,project,access,repo,tbench,dictation,cloud,local}/` (737 files) → `coax-libs/` (or `libs/`) in `openagents`

### B. `OpenAgentsInc/psionic` (PUBLIC, 19★ — ~8,000 files)

| Current Path in `openagents` | Destination in `OpenAgentsInc/psionic` | Notes |
| --- | --- | --- |
| `psionic/{lib,kernels,platform,examples,tests,fixtures,tools,docs,apple-fm,web}/` | repo root (`lib/`, `kernels/`, `platform/`, `examples/`, `tests/`, `fixtures/`, `tools/`, `docs/`, `apple-fm/`, `web/`) | Entire pure-Coax ML inference & training stack (Metal 4 / CUDA / CPU) |
| `psionic/{README.md,INVARIANTS.md,NOTICE,check.sh,run-*.sh,serve-gptoss.sh}` | repo root | Entrypoints & invariants |
| `books/psionic/` (273 files) + `psionic/tests/book.py` + `psionic/tests/pytorch_matrix.py` | `book/` + `tests/` | The Psionic Book (self-contained verification) |
| `assets/registry/collections/psionic-fixtures.lock.json` | `fixtures/psionic-fixtures.lock.json` | Removes the only non-metaverse file from root `assets/` |
| `pay/executor-settlement.coax` *(or pure settlement codec copy)* | `lib/peer/executor-settlement.coax` | Breaks the 4 `psionic -> pay/` `#load`s (see §3.2) |
| `proto/openagents/psionic/` + `proto/psionic/` | `proto/` | Psionic wire schemas & golden profiles |
| *(new)* `vendor/coax` | `vendor/coax` (git submodule) | Pinned `OpenAgentsInc/coax` commit + `vendor/coax/build.sh` |

**What does NOT move into `OpenAgentsInc/psionic`:**
- The 18 Everglade/Veyr/Verse NPC files (`psionic/examples/{guard-*,transcribe-incremental,veyr-dialogue}.coax`, `psionic/lib/{motion-verse,villain-dialogue}.coax`, `psionic/tests/guard-*/*`) move to **`gamebuilder`** first, severing the `psionic → metaverse` cycle (see §3.1).

### C. `OpenAgentsInc/gamebuilder` (PRIVATE — ~7,100 files)

| Current Path in `openagents` | Destination in `OpenAgentsInc/gamebuilder` | Notes |
| --- | --- | --- |
| `metaverse/{engine,worlds,everglade,gamebuilder,rules,assets}/` | `engine/`, `worlds/`, `everglade/`, `gamebuilder/`, `rules/`, `assets/` | Full Coax/WebGPU Game Engine, Everglade, GameBuilder, SRD 5.2.1 rules |
| `metaverse/web/` *(game/realm/Everglade/WorldBuilder pages)* | `web/` | Split out non-game lab/NIP/book pages first (see §3.3) |
| `coax/web/room/` (418 files), `coax/web/{flyover,script-job}/`, `coax/web/everglade-parity*`, `coax/web/drive-hit-check*` | `room/`, `tools/` | Multiplayer room server & Everglade/game verification gates |
| `assets/registry/` (24 of 25 lockfiles + schemas + previews + scenes) | `assets/registry/` | 3D mesh/pack lockfiles (`fantasy`, `dungeon`, `village`, `ual1/2`, `character-create`, etc.) |
| `books/metaverse-engine/` (112) + `books/everglade/` (40) | `books/metaverse-engine/`, `books/everglade/` | Game Engine & Everglade books |
| `proto/{metaverse,metaverse-engine,aethyr,aethyrforge,world,verse}/` + `proto/openagents/{metaverse,everglade,gamebuilder,world,room}/` | `proto/` | Game/world/room wire contracts & goldens |
| Everglade NPC files moved from `psionic/` (§3.1) | `everglade/npc/examples/` & `everglade/npc/tests/` | Eliminates circular dependency with `psionic` |
| *(new)* `vendor/coax`, `vendor/psionic` | `vendor/coax`, `vendor/psionic` (git submodules) | Pinned compiler/stdlib + 5 Psionic ML libs |

### D. `OpenAgentsInc/openagents` (PUBLIC — ~4,200 files after extraction, ~1,500 TS/Effect core)

What stays in `OpenAgentsInc/openagents`:
- **Effect v4 / `@effect/ui` Product Apps & Packages:** `apps/{desktop,web,ios,android}/`, `packages/@openagentsinc/{shared,ui,agent,voice,effect-acp,effect-3d}/`, root `package.json` / `pnpm-workspace.yaml`
- **CLI, Daemon & Backend Coax Services (pinned to `vendor/coax`):** `apps/cli/`, `apps/daemon/`, `services/api/` (moved out of `coax/web/api/`), `coax-libs/` (OpenAgents-specific Coax libs moved out of `coax/lib/`), `pay/` (or `coax-libs/pay/`)
- **Open Protocols, Evals & Remaining Books:** `bitcoin/`, `nostr/`, `proto/` (OpenAgents/CLI/wallet/auth/chat/agent/nostr/bitcoin protos), `evals/`, `books/{coder,bitcoin,nostr,claude-code}/`, `docs/`, `scripts/`
- **External Pins:**
  - `vendor/coax` (git submodule pinning `OpenAgentsInc/coax`)
  - `psionic-inkling-serve` binary version + SHA-256 manifest in `apps/desktop/script/stage-psionic.ts` (downloaded from `OpenAgentsInc/psionic` Releases, with `PSIONIC_DIR` local source override; optional `vendor/psionic` submodule if `apps/cli` `pylon`/`dictate` continues building Psionic Coax libs directly until CLI switches to released binaries or Psionic sidecar)

---

## 3. Exact Coupling Seams to Sever Before Extracting (Phase 0)

Every cross-tree `#load` on `origin/main` has been enumerated. None are architectural blockers, and all should be resolved in `openagents` **before** extracting any repo so every extraction wave lands green on the first commit.

### 3.1 Break `psionic/` → `metaverse/` Cycle (21 `#load`s across 18 files)
Move these Everglade/Veyr/Verse-coupled files from `psionic/` into `metaverse/`:
- `psionic/examples/{guard-directions,guard-evaluation,guard-gives-directions,veyr-dialogue}.coax` → `metaverse/everglade/npc/examples/`
- `psionic/examples/transcribe-incremental.coax` → decouple from `metaverse/engine/audio/voice.coax` (inline PCM fixture or move to `metaverse/worlds/voice-host/examples/`)
- `psionic/lib/{motion-verse,villain-dialogue}.coax` → `metaverse/worlds/ai/`
- `psionic/tests/{guard-directions,guard-guide,guard-guide-session,guard-live}/*` → `metaverse/everglade/npc/tests/`
- Update `books/psionic/examples.json` & `books/psionic/chapters.json` to drop those Metaverse-owned chapters/examples (or move those chapters to `books/everglade/`).

### 3.2 Break `psionic/` → `pay/` & `coax/tests/` & OpenAgents `coax/lib/` (8 `#load`s)
1. **`psionic/lib/peer/{author-royalty-wire,module-author,pay,settled-feed}.coax` → `pay/executor-settlement.coax` (4 loads):**
   Move `executor-settlement.coax` (`#authority`, 0 surviving mutants) into `psionic/lib/peer/executor-settlement.coax` (Psionic Pylon owns compute settlement), and have `apps/cli/pylon-settle.coax` load it via `vendor/psionic` (or pin its schema via `proto/openagents/psionic/`).
2. **`psionic/tests/peer-link-checks.coax` → `coax/tests/nostr/schnorr_sign_vectors.coax` (1 load):**
   Copy the small BIP-340 test vector constants into `psionic/tests/` (or export them from `coax/lib/nostr/`).
3. **`psionic/lib/peer/trust.coax` → `coax/lib/agent/engine/consent.coax` (1 load):**
   Extract the tiny generic consent primitive into `coax/lib/crypto/` or `coax/lib/nostr/` (or keep a self-contained copy in `psionic/lib/peer/`).
4. **`psionic/tools/executor-h7-qual.coax` → `coax/lib/agent/redact-trajectory.coax` & `coax/lib/microcoder/tools.coax` (2 loads):**
   Move `executor-h7-qual.coax` to `evals/` in `openagents` (it is a coding-harness qualification script, not a Psionic kernel).

### 3.3 Break `metaverse/` → `apps/`, `bitcoin/`, `nostr/`, and OpenAgents `coax/lib/` (21 `#load`s)
1. **`metaverse/engine/tools/agent-help-count.coax` → `apps/cli/help-generated.coax` & `psionic/lib/harmony/tokenizer.coax`:**
   Move `agent-help-count.coax` to `apps/cli/tests/` in `openagents` (it checks CLI `--help` token counts).
2. **`metaverse/gamebuilder/cli/account.coax` → `apps/cli/account_rules.coax`:**
   Inline the account handle validation rule (or move `account_rules.coax` into `coax/lib/nostr/`).
3. **Non-game pages in `metaverse/web/` (8 loads into `bitcoin/` & `nostr/`):**
   - `metaverse/web/labs/bitcoin-lab-remote.coax` (3 loads from `bitcoin/lab/`)
   - `metaverse/web/nip/nip-guide-observe.coax`, `metaverse/web/nostr-lab-{relays,social,agents}.coax` (5 loads from `nostr/relay/` + 1 from `psionic/lib/mesh/receipt.coax`)
   - `metaverse/web/projects.coax` (1 load from `coax/lib/project/draft.coax`)
   - `metaverse/web/books-build.coax` & `metaverse/web/changelog-*`
   - **Action:** Separate non-game site/lab/book generators out of `metaverse/web/` into `apps/coax-site/` (or retire them where `apps/web/` supersedes them) in `openagents` **before** moving `metaverse/` to private `gamebuilder`.
4. **Remaining 10 loads from `metaverse/` into OpenAgents-specific `coax/lib/`:**
   - `coax/lib/agent/world/turn.coax` (only loaded by `metaverse/engine/editor/shell.coax`) → move directly into `metaverse/engine/editor/`.
   - `coax/lib/lean/rh-math.coax` (only loaded by `metaverse/worlds/rh-flythrough.coax`) → move or keep in `coax/lib/lean/` or `metaverse/worlds/`.
   - `metaverse/gamebuilder/{core/runner,core/decide,cli/cloud,tests/player/policy,tools/engine-list}.coax` and `metaverse/worlds/aethyrforge/{chat-run,setup}.coax` (7 files calling Claude/Codex/Microcoder/SystemOne runners) → either define a thin HTTP/CLI agent-invocation boundary to `openagents` (recommended: GameBuilder shells out to `openagents` or Claude/Codex CLI via `coax/lib/sys/proc.coax`), or carry minimal local driver shims in `gamebuilder/tools/agent/`.

### 3.4 Separate Product Services from `coax/` Inside `openagents` First
Before extracting `OpenAgentsInc/coax`, split product code out of `coax/` right inside `openagents`:
1. Move `coax/web/api/` + `coax/web/{agent,project,repo,boat,voice,unlock,compat,goldens,tests}/` → `services/api/` (leaving `coax/web/` strictly the generic Coax Native Web runtime!).
2. Move `coax/web/room/` + `coax/web/{flyover,script-job}/` + `coax/web/everglade-parity*` + `coax/web/drive-hit-check*` → `metaverse/room/` & `metaverse/tools/`.
3. Move OpenAgents-specific `coax/lib/{agent,workos,gateway,microcoder,rlm,systemone,inky,convex-sync,boat,gbench,project,access,repo,tbench,dictation,cloud,local}/` → `coax-libs/` in `openagents`.
4. Decouple `coax/web/layer-check.coax`, `coax/web/wire-check.coax`, `coax/web/prepush.coax`, and `coax/web/tools-check.coax` so generic rule runners live in `coax/tools/` (taking config files like `contexts.txt`, `proto/registry.json`, `tools-port.txt` as CLI flags) instead of hardcoding `openagents` / `metaverse` paths inside `coax/`.

### 3.5 Add Package-Root `#load` Resolution to Coax (Small Compiler Feature, Huge Payoff)
Right now, every `#load` is relative (`#load "../../coax/lib/json/json.coax"`). Across repos, relative paths break whenever a consumer lives at a different depth or vendors dependencies under `vendor/`.

Add **package-prefixed `#load` search paths** to `coax` in Phase 0:
- Syntax: `#load "@coax/json/json.coax";` and `#load "@psionic/spectral.coax";` (resolved via `coax.toml` at repo root or `--pkg coax=vendor/coax/lib`, falling back cleanly so existing relative `#load`s keep working during migration).
- **Fallback if you want zero compiler changes before splitting:** standard symlink/submodule convention (`vendor/coax/` at repo root, updating `#load` prefixes once during each repo extraction). Even with pure relative paths to `vendor/coax/lib/`, the extraction works immediately; `@pkg/` simply eliminates path-depth brittleness forever.

---

## 4. Phased Execution Plan

Execute strictly in dependency order: **Phase 0 (Prep) → Phase 1 (`coax`) → Phase 2 (`psionic`) → Phase 3 (`gamebuilder`) → Phase 4 (`openagents` cleanup)**. Never extract two repos in the same week before the upstream repo's CI and release binary are verified green.

### Phase 0 — In-Repo Boundary Cleanup (in `OpenAgentsInc/openagents`)
1. Execute seams §3.1, §3.2, §3.3, and §3.4 in focused, individually verified commits on `openagents/main`.
2. Parameterize `layer-check`, `wire-check`, `tools-check`, and `prepush` to read repo-local config rather than hardcoded `openagents`/`metaverse` directory names.
3. *(Recommended)* Land `--pkg NAME=DIR` / `coax.toml` `#load` resolution in `coax` and publish a new checked compiler release.
4. **Exit gate:** `coax/` has **zero** references to `metaverse/`, `psionic/`, `apps/`, `pay/`, or `services/`; `psionic/` has **zero** references to `metaverse/`, `pay/`, or `apps/`; `metaverse/` has **zero** references to `apps/`, `bitcoin/`, `nostr/`, or `coax-libs/`. All existing `openagents` tests & book checks pass green.

### Phase 1 — Extract `OpenAgentsInc/coax` (PUBLIC)
1. **History choice:** Export clean history with `git filter-repo` (preserving commit history of `coax/` + `books/coax/`) **or** a single clean snapshot commit citing `OpenAgentsInc/openagents@<SHA>` for full pre-split history. *(Recommended: `git filter-repo --path coax/ --path books/coax/ --path-rename coax/: --path-rename books/coax/:book/` so compiler provenance & changelog SHAs remain inspectable, with zero leaked secrets or non-coax files.)*
2. Set up `OpenAgentsInc/coax` root files: `README.md`, `LICENSE` (Apache-2.0), `AGENTS.md`, `INVARIANTS.md`, `coax/remote/hooks/` (`pre-push` running compiler tests, `#authority` mutation gate, and `book/` checks).
3. Update `scripts/coax-release.sh` and `build.sh` to publish/fetch release tarballs from **`OpenAgentsInc/coax` GitHub Releases** (and keep `~/.cache/coax-release` + GCS mirror).
4. Cut the first release tag `v0.x.y` on `OpenAgentsInc/coax` and verify clean fresh clone bootstrap (`./build.sh` + `coax/tests/run.sh` + `book/` checks pass on macOS arm64 + Linux x86_64).
5. In `OpenAgentsInc/openagents`: replace root `coax/` with git submodule `vendor/coax` pinned to `OpenAgentsInc/coax@<release-sha>` (plus compatibility shim or updated paths in `coax-libs/`, `apps/cli/`, `apps/daemon/`, `services/api/`, `pay/`, `psionic/`, `metaverse/`), delete `books/coax/`, verify every check passes, and push to `main`.

### Phase 2 — Nuke & Redo `OpenAgentsInc/psionic` as Pure Coax (PUBLIC, Keep 19★)
> **Critical rule:** **NEVER delete `OpenAgentsInc/psionic` on GitHub.** Deleting destroys its 19 stars, watchers, issues, and external links.

1. **Preserve the old Rust era cleanly on GitHub:**
   ```sh
   git clone git@github.com:OpenAgentsInc/psionic.git /tmp/psionic-migration
   cd /tmp/psionic-migration
   git tag -a archive/rust-2026-10-10 origin/main -m "Archive final Rust Psionic snapshot before pure-Coax reset"
   git push origin archive/rust-2026-10-10
   ```
   *(Optionally tag and prune stale Rust branches `codex/issue-1032-reward-traces`, `codex/issue-1033-grpo-trainer`, `codex/issue-1034-pylon-training-job-protocol`, `psionic-issue-947`, `w3-4749` after confirming nothing unmerged is needed.)*
2. **Nuke Rust & commit pure-Coax Psionic directly on `main`** (same pattern as `openagents` Nuke `0b401561a0`, zero force-push needed):
   - Remove all tracked Rust files (`git rm -rf .`).
   - Copy the cleaned pure-Coax `psionic/`, `books/psionic/` → `book/`, `psionic-fixtures.lock.json`, and Psionic `proto/` files from `OpenAgentsInc/openagents@<Phase-1-SHA>`.
   - Add `vendor/coax` submodule pointing at `OpenAgentsInc/coax@<release-sha>`.
   - Rewrite `#load` paths from `../../coax/lib/` → `../vendor/coax/lib/` (or `@coax/...`), add root `README.md`, `AGENTS.md`, `LICENSE` (Apache-2.0), and local `pre-push` hook (`check.sh` + `book/` checks).
   - Commit as a single milestone nuke+import commit referencing `archive/rust-2026-10-10` and `OpenAgentsInc/openagents@<Phase-1-SHA>`, then push cleanly to `origin main`.
3. **Update GitHub metadata:**
   ```sh
   gh repo edit OpenAgentsInc/psionic \
     --description "Psionic — pure-Coax ML inference & training engine (Metal 4 / CUDA / CPU)" \
     --add-topic coax --add-topic machine-learning --add-topic metal --add-topic cuda
   ```
4. **Publish versioned binary releases on `OpenAgentsInc/psionic`:**
   - Release `psionic-inkling-serve` artifacts (`macos-arm64`, `linux-x64-cuda`, `windows-x64-cuda`) + `SHA256SUMS.txt` on GitHub Releases.
   - Update `apps/desktop/script/stage-psionic.ts` in `OpenAgentsInc/openagents` to download & SHA-256-verify the pinned `OpenAgentsInc/psionic` release artifact by default (keeping `PSIONIC_DIR=/path/to/psionic` for local source co-development!).
5. **Remove `psionic/` and `books/psionic/` from `OpenAgentsInc/openagents`:**
   - If `apps/cli` (`pylon` / `dictate`) or `metaverse/` (prior to Phase 3) still needs source `#load`s from Psionic, temporarily pin `vendor/psionic` submodule in `openagents` (dropping it from `openagents` completely once Phase 3 extracts `metaverse/` and `apps/cli` either migrates or pins its own binary/submodule).
   - Verify `apps/desktop/build.sh` stages and runs `psionic-inkling-serve` end-to-end against real local inference, plus `apps/cli/build.sh` and `scripts/check-books.sh --check`.

### Phase 3 — Extract `OpenAgentsInc/gamebuilder` (PRIVATE)
1. Populate empty `OpenAgentsInc/gamebuilder` (private) from `OpenAgentsInc/openagents@<Phase-2-SHA>`:
   - Move `metaverse/{engine,worlds,everglade,gamebuilder,rules,assets,web,room,tools}/`, `assets/registry/` (24 game lockfiles), `books/{metaverse-engine,everglade}/`, game `proto/` schemas, and the Everglade NPC examples moved in §3.1.
   - Add `vendor/coax` (`OpenAgentsInc/coax`) and `vendor/psionic` (`OpenAgentsInc/psionic`) submodules.
   - Rewrite `#load` paths to `vendor/coax/lib/` & `vendor/psionic/lib/` (or `@coax/` & `@psionic/`).
   - Add `AGENTS.md`, `README.md`, `INVARIANTS.md`, `contexts.txt`, and `pre-push` hook (`everglade-parity`, `layer-check`, `wire-check`, `wgsl-module --site --check`, `books-check`).
   - Push to `OpenAgentsInc/gamebuilder` `main` and verify real Wasm/WebGPU builds (`metaverse/web/build.sh`, headless Chrome smoke via `tool.sh shot`, room server build, and both books).
2. **Remove `metaverse/`, `assets/`, `books/metaverse-engine/`, and `books/everglade/` from `OpenAgentsInc/openagents`:**
   - Delete `metaverse/`, root `assets/`, `books/metaverse-engine/`, `books/everglade/`, and game-only `proto/` folders from `openagents`.
   - Update `AGENTS.md`, `docs/REPO-MAP.md`, `contexts.txt`, `scripts/check-books.sh`, `proto/registry.json`, and `prepush` to remove all Metaverse/Everglade/WGSL checks from `openagents`.
   - Verify `pnpm check:packages && pnpm test:packages`, `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test`, `pnpm --dir apps/web verify`, `apps/desktop/build.sh`, `apps/ios/build.sh && apps/ios/check.sh`, `apps/cli/build.sh`, and `scripts/check-books.sh --check` all pass green.

### Phase 4 — Post-Extraction Steady State & Cross-Repo Workflow
- **Final `OpenAgentsInc/openagents` root layout (~9–11 focused dirs, ~85% fewer files):**
  `apps/` (`desktop`, `web`, `ios`, `android`, `cli`, `daemon`), `packages/` (`@openagentsinc/*`), `services/` (Coax API, until migrated/retired), `coax-libs/`, `bitcoin/`, `nostr/`, `pay/`, `proto/`, `books/` (`coder`, `bitcoin`, `nostr`, `claude-code`), `docs/`, `evals/`, `scripts/`, `vendor/coax`.
- **Co-development workflow:**
  - `COAX_DIR=../coax` and `PSIONIC_DIR=../psionic` env overrides let any developer or agent test local uncommitted changes across repos without pushing intermediate commits.
  - Submodule bump PRs/commits use one helper (`scripts/bump-vendor.sh coax <sha>` / `scripts/bump-vendor.sh psionic <sha>`) that updates the pin, re-runs affected suites, and commits with the upstream commit summary.
- **Public/Private boundary hygiene:**
  - `OpenAgentsInc/coax`, `OpenAgentsInc/psionic`, and `OpenAgentsInc/openagents` are **PUBLIC** — never reference private `OpenAgentsInc/gamebuilder` URLs, secrets, or proprietary assets from any of the three public repos.
  - `OpenAgentsInc/gamebuilder` is **PRIVATE** and may freely consume public `coax` and `psionic` submodules.

---

## 5. Risks & Guardrails

| Risk | Mitigation |
| --- | --- |
| Accidentally losing `OpenAgentsInc/psionic`'s 19 GitHub stars | Never delete/recreate `OpenAgentsInc/psionic`. Tag `archive/rust-2026-10-10`, push a normal nuke+import commit on `main`, and edit repo description/topics in place. |
| Private `gamebuilder` code or licensed 3D assets leaking into public repos | Keep `OpenAgentsInc/gamebuilder` private; run secret & boundary scan before pushing Phase 1 (`coax`) and Phase 2 (`psionic`); keep licensed `private-assets` out of git (content-addressed GCS cache only). |
| Compiler/stdlib changes breaking downstream repos silently | Keep a lightweight downstream smoke job on the remote build host (`coax` → runs `psionic` + `gamebuilder` check against candidate `coax` SHA before tagging a `coax` release). |
| Breaking `apps/desktop` local Inkling/Ergo packaging during Phase 2 | Keep `stage-psionic.ts` supporting both pinned GitHub Release binary download (default) AND `PSIONIC_DIR` local build fallback; verify a real packaged `/Applications/OpenAgents.app` end-to-end before deleting `psionic/` from `openagents`. |
| Breaking `OpenAgentsInc/openagents.com` (`vendor/openagents`) | Keep `apps/web/`, `packages/@openagentsinc/*`, `services/api/` (or update `openagents.com` deploy scripts in lockstep before deleting legacy paths) and bump `openagents.com`'s `vendor/openagents` pin after each phase. |
| `#authority` mutation coverage regressions during file moves | Run `coax mutate FILE --changed` (or `--root-only`) on every moved `#authority` file in its new repo and enforce zero surviving mutants in each repo's `pre-push` hook. |

---

## 6. Execution Checklist

- [x] Create empty public repo `OpenAgentsInc/coax`
- [x] Create empty private repo `OpenAgentsInc/gamebuilder`
- [x] Confirm existing public repo `OpenAgentsInc/psionic` (19 stars, `main` at 2026-10-10 Rust commit)
- [x] **Phase 0:** Sever cross-repo seams (§3.1–§3.4) and land `@pkg/` `#load` (or `vendor/` convention) on `openagents/main` (`9e2bb6d3aa`, `a13126b749`, `de6f2ad6b1`)
- [x] **Phase 1:** Populate `OpenAgentsInc/coax` (`v0.53.0` / `c39a2ed20e045c1cbb9a2794b8c51df1e995fd59`), cut first compiler release, switch `openagents` to `vendor/coax` (+ `coax -> vendor/coax/coax` + `coax.toml`)
- [x] **Phase 2:** Tag `archive/rust-2026-10-10` on `OpenAgentsInc/psionic`, nuke Rust & push pure-Coax Psionic to `main` (`9c0653d9ff6a12d390dba38f325d7dfaef562cbf` / `v0.1.0`, 19★ preserved), publish `psionic-sidecar-v0.1.0-darwin-arm64.tar.gz` + `psionic-inkling-serve-darwin-arm64` + `SHA256SUMS.txt` release, switch `openagents` Desktop (`stage-psionic.ts`) to pinned release binary by default (keeping `PSIONIC_DIR` override) & replace tracked `psionic/` + `books/psionic/` with `vendor/psionic` (+ `psionic -> vendor/psionic/psionic` + `coax.toml`)
- [x] **Phase 3:** Populate private `OpenAgentsInc/gamebuilder` (`8ffb763af9c920e6a5c76ff1ce1fb08a2774dd35`) with `metaverse/` + `assets/registry/` + `room/` + `docs/{metaverse,dnd}/` + `books/{metaverse-engine,everglade}/`, verify WebGPU/Wasm (`splash.wasm`, `fixture.wasm`), `metaverse/room/build.sh`, `everglade-parity`, `layer-check`, `wire-check`, `wgsl-module --site --check`, `agent-reference --check`, and 24/24 Everglade book runs, and remove `metaverse/`, `assets/`, `books/{metaverse-engine,everglade}/`, and game-only `proto/`/CLI/API code from `openagents`
- [x] **Phase 4:** Added `scripts/bump-vendor.sh`, verified public/private boundary hygiene across `coax`/`psionic`/`openagents`, updated `OpenAgentsInc/openagents.com` (`4c0a85c795`) `vendor/openagents` pin to slimmed `openagents` (`aa32d589a8`) with full `pnpm verify` + `build:vercel` green, and closed out root docs & CI hooks
