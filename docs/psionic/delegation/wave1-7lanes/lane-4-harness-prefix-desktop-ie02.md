# Lane 4 Delegation Brief — Harness Prefix Stability & Desktop Local Snapshot A `mmap` Prewarm (`IE-02`)

> **STATUS: COMPLETED & SHIPPED (`2254454cf9` on `OpenAgentsInc/openagents` `main`, `openagents#14645` closed) in conversation `6fbea517-80bd-4435-88ab-573187a41c97`.** Delivered 100% byte-identical `Snapshot A + B` tool/schema/prompt canonicalization (`0` invalidations across 10-turn multi-tool + MCP sessions), `confidential/psionic-qwen4` `reasoning_content` replay + `X-Psionic-Cache-Salt` parity, greedy GPU `dvocab` sampling defaults, and Desktop `68.14 MiB` `QW4PMMAP` Snapshot A `--prefix-snapshot-load` `mmap` boot prewarm (`97 ms` Cold Launch-2 Turn-1 TTFT, `98.88%` Turn-1 & `98.32%` Turns 2–5 prefix cache hit on Apple M5 Max Metal 4). **Do NOT start a duplicate Lane 4 chat.**

---

You are **Lane 4** of a 7-agent parallel Wave 1 push. Your mission is to ship **`IE-02` (`OpenAgentsInc/openagents#14645`)**: eliminate every accidental prompt-prefix cache buster in the OpenAgents agent harness (multiplying cache hit rates across BOTH CUDA `IE-01` and TPU `IE-17`), and add local Desktop Snapshot A `mmap` boot prewarm (`< 120 ms` cold TTFT on Turn 1).

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

Six sibling agents are running concurrently on this Mac and GCP project. Stay strictly inside your lane:

- **Git Worktree (NEVER edit main checkout `/Users/christopherdavid/work/openagents`):**
  - `openagents` worktree: `/Users/christopherdavid/work/oa-lane4-harness` (`git -C /Users/christopherdavid/work/openagents fetch origin main && git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-lane4-harness origin/main`)
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/openagents` ONLY):**
  - `packages/agent/**` (prompt assembly, tool-schema serialization, system-prompt ordering, prefix-stability tests)
  - `apps/desktop/**` (local `psionic-qwen4-serve` Snapshot A `.q4p` boot prewarm & Desktop verification)
  - `packages/shared/**` (ONLY if a shared deterministic prompt/schema helper is needed; coordinate minimal diff)
- **FORBIDDEN Files (owned by sibling lanes):**
  - Do NOT edit `apps/web/src/server/**`, `runtime/gateway/**`, `scripts/gcp-confidential-gpu/**` (Lane 5).
  - Do NOT edit `evals/**` or `scripts/bench/**` (Lane 6).
  - Do NOT edit `packages/voice/**` (Lane 7).
  - Do NOT edit anything in `OpenAgentsInc/psionic` (Lanes 1, 2, 3, 7).
- **Exclusive Local Metal LLM Ownership & Resource Caps:**
  - You are the **sole owner of local Metal `psionic-qwen4-serve` testing** on this Mac (`~22 GB` Unified Memory). Lane 7 runs only small `~5 GB` CSM-1B voice models alongside you.
  - Dedicated loopback port: **`18401`** (range `18401–18410` ONLY — NEVER bind `8091`, `8093`, or `8080`). Always kill your local test server process on exit!
  - Build/scratch dir: `/tmp/oa-lane4-build`.
  - CPU build cap: `-j4`.
  - **FORBIDDEN Cloud Hardware:** Do NOT SSH into `oa-conf-h100-us-1` (Lane 2), `oa-serve-us`/`oa-serve-asia` (Lane 1), or any GCP VM (Lane 3). Do NOT run `openagents` UI screenshot flows unless you touch `apps/web/src/client/` (avoid touching UI unless strictly required).

---

## 2. Step-by-Step Mission

Read `gh issue view 14645 --repo OpenAgentsInc/openagents` and `docs/psionic/2026-12-11-inference-engineering-psionic-strategy.md` (§W1.2) in full first. Also read `.agents/skills/desktop-ship-verify/SKILL.md` before building/verifying Desktop.

### Step 1: Full Agent Harness Prefix-Stability Audit (`packages/agent/`, `apps/desktop/`)
Audit EVERY byte emitted into `system`, `tools`, and multi-turn `messages` across Turn 1 → Turn N in `@openagentsinc/agent` and OpenAgents Desktop:
1. **Hunt & Eliminate All Dynamic Prefix Busters:**
   - Timestamps, ISO dates, session/turn UUIDs, ephemeral git status/branch diffs, or changing memory snippets injected inside the static `system` prefix (move any dynamic per-turn context to the **end** of the latest `user` message or a late trailer block!).
   - Non-deterministic JSON key order or shifting tool list order in `tools[]` (sort tool definitions deterministically by name + canonicalize JSON schema keys!).
   - Unintended `reasoning_content` / `<think>` stripping or whitespace mutations when replaying prior `assistant` turns that break token-ID prefix equality with Psionic's saved turn-boundary snapshot.
   - Missing or unstable `X-Psionic-Cache-Salt` header per session/workspace (ensure stable per-user/session salt is passed consistently across turns).
2. **Add Deterministic Prefix-Stability Property/Regression Tests:**
   - Add a Vitest test suite in `packages/agent/` asserting that across a 10-turn tool-calling conversation (with changing clock time, new tool outputs, and dynamic workspace edits), Turn `k+1`'s serialized `system + tools + messages[0..2k]` is **100% byte-identical** to Turn `k`'s prefix!

### Step 2: Desktop Local Snapshot A `mmap` Boot Prewarm (`apps/desktop/`)
1. Wire OpenAgents Desktop's local `psionic-qwen4-serve` launcher to persist and reload **Snapshot A** (canonical static system prompt + sorted tool definitions) into `~/.openagents/desktop/prefix-cache/` keyed by `(model_sha256, system_tools_sha256)` using `psionic-qwen4-serve`'s existing encrypted/mmap snapshot flags (`--prefix-snapshot-save` / `--prefix-snapshot-load` or `--prefix-cache-dir --auto-prefix-cache`).
2. Ensure clean cache invalidation whenever the model GGUF, system prompt, or tool schema hash changes (zero stale prompt poisoning, zero lying UI markers).
3. Verify cold Desktop launch → Turn 1 against local `psionic-qwen4-serve` (on port `18401`) achieves **`>= 95%` Turn 1 system+tools cache hit** and **`< 120 ms` cold Turn 1 TTFT** on Apple Silicon!

### Step 3: Real End-to-End Verification
1. Run `pnpm check:packages && pnpm test:packages` and `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test`.
2. Run a live multi-turn test against local `psionic-qwen4-serve` on port `18401` (with hard OS `timeout 120` and `trap` killing the server):
   - Cold boot with Snapshot A prewarm → verify Turn 1 TTFT `< 120 ms` and `cached_tokens` covers the full system+tools prefix.
   - 5-turn coding tool-call loop → verify **`>= 95%` prefix cache hit rate** on Turns 2–5 with zero prefix invalidations.
3. If `apps/desktop` changed, verify `apps/desktop/build.sh` builds cleanly (do not touch `apps/web/src/client/` unless needed; if touched, run wordiness + design lint + shots).

### Step 4: Ship, Close & Clean Up
- Rebase `/Users/christopherdavid/work/oa-lane4-harness` onto `origin/main`, verify `git show --stat`, commit with `Co-Authored-By:` and `Agent: antigravity`, push directly to `OpenAgentsInc/openagents` `origin/main`.
- Close `OpenAgentsInc/openagents#14645` (`IE-02`) citing exact verification commands and measured Turn 1 TTFT / Turn 2–5 cache hit %; check off `IE-02` in `OpenAgentsInc/openagents#14651` & `#14655`.
- Remove `/Users/christopherdavid/work/oa-lane4-harness` and `/tmp/oa-lane4-build`, and confirm zero orphaned local `psionic-qwen4-serve` processes remain.
