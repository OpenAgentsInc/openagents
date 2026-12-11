# Lane 7 Delegation Brief — Sarah Local Voice Engine (`psionic-csm-serve`: CSM-1B + Mimi 24 kHz + Smart Turn v3.2 + `/v1/lora`)

> **STATUS: COMPLETED & SHIPPED in conversation `bbb30851-de8a-480e-8a50-2116c7d57837`** (`OpenAgentsInc/psionic` `0da01330` + `@openagentsinc/voice/psionic-csm` + [07-psionic-csm-serve-m5max-receipt.md](../../../research/sarah/07-psionic-csm-serve-m5max-receipt.md), closing `OpenAgentsInc/openagents#14638`). **Do NOT re-run Lane 7.**

---

You are **Lane 7** of a 7-agent parallel Wave 1 push. Your mission is to build and ship **`OpenAgentsInc/openagents#14638`** (`psionic-csm-serve`: zero-Python Coax/Metal local speech engine with CSM-1B + Mimi 24 kHz streaming decoder + Smart Turn v3.2 endpointing + `/v1/lora` hot-swap), directly unblocking Sarah Voice MVP (`#14635`, `#14637`).

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

Six sibling agents are running concurrently on this Mac and GCP project. Stay strictly inside your lane:

- **Git Worktrees (NEVER edit main checkouts `/Users/christopherdavid/work/openagents` or `/Users/christopherdavid/work/psionic`):**
  - `psionic` worktree: `/Users/christopherdavid/work/psionic-lane7-voice` (`git -C /Users/christopherdavid/work/psionic fetch origin main && git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-lane7-voice origin/main`)
  - `openagents` worktree (for `@openagentsinc/voice` client wiring & docs): `/Users/christopherdavid/work/oa-lane7-voice` (`git -C /Users/christopherdavid/work/openagents fetch origin main && git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-lane7-voice origin/main`)
- **Exclusive Allowed File Write Scope:**
  - `OpenAgentsInc/psionic`: `psionic/lib/csm/**` (new), `psionic/platform/csm-*` (new), `psionic/tests/csm_*` (new)
  - `OpenAgentsInc/openagents`: `packages/voice/**`, `docs/research/sarah/**`
- **FORBIDDEN Files (owned by sibling lanes):**
  - Do NOT touch ANY Qwen4 LLM files in `OpenAgentsInc/psionic` (`psionic/lib/qwen4/*`, `psionic/platform/qwen4-*`, `psionic/lib/serve-batch.coax`, `psionic/platform/batch-scheduler.*`, `psionic/lib/tpu/*`).
  - Do NOT touch `apps/desktop/**`, `apps/web/**`, `packages/agent/**`, `runtime/gateway/**`, `evals/**`, or `scripts/gcp-confidential-gpu/**` (Lanes 4, 5, 6).
- **Exclusive Local Metal Voice Ownership & Resource Caps:**
  - You own local Apple Silicon Metal **voice** models (`CSM-1B` + `Mimi` + `Smart Turn` ≈ `4–6 GB` Unified Memory). Lane 4 runs one local `~22 GB` Qwen4 Metal instance concurrently; on this `128 GB` Mac both fit comfortably with `> 80 GB` free.
  - **NEVER play audible audio through Mac speakers!** Use headless WAV file outputs / loopback PCM capture + `psionic-parakeet` transcript verification (`--mute-audio` if any browser check).
  - Dedicated loopback port: **`18701`** (range `18701–18710` ONLY). Kill your test server on exit!
  - Build/scratch dir: `/tmp/oa-lane7-build`.
  - CPU build cap: `COAX_JOBS_LOAD=4`, `make -j4`.
  - **FORBIDDEN Cloud Hardware:** Do NOT SSH into `oa-conf-h100-us-1` (Lane 2), `oa-serve-us`/`oa-serve-asia` (Lane 1), or any GCP VM (Lane 3).

---

## 2. Step-by-Step Mission

Read `gh issue view 14638`, `14637`, and `14635` in `OpenAgentsInc/openagents` plus `docs/research/sarah/` (read-only via `git show origin/main:...` or inside your worktree) in full first.

### Step 1: Coax `#authority` Speech Contracts & Metal Kernels (`psionic/lib/csm/`)
1. Design `#authority` Coax contract module (`psionic/lib/csm/csm-policy.coax` or `mod.coax`) enforcing:
   - Multi-turn `Segment[]` acoustic context window framing & bounded ring eviction
   - Streaming `24 kHz` Mimi RVQ codebook frame scheduling (`TTFA <= 350 ms`, steady `RTF <= 0.80`)
   - Smart Turn v3.2 endpointing + `< 5 ms` barge-in cancellation state machine
   - `/v1/lora` hot-swap admission & continuous `scale` clamping (`[0.0, 2.0]`, zero-NaN guard)
2. Write `#test` and `#forall` checks first; verify `COAX_JOBS_LOAD=4 ./coax/bin/coax test` + `coax mutate --changed` hit **0 surviving mutants**.
3. Emit Metal kernels for CSM-1B backbone + depth decoder + Mimi streaming audio decoder via Coax (reusing existing `psionic/lib/` RoPE/RMSNorm/attention/quant primitives — never hand-roll what already exists!).

### Step 2: Native Zero-Python `psionic-csm-serve` Binary (`psionic/platform/csm-*`)
1. Build `psionic-csm-serve` (`-Wall -Wextra -Werror`, C11 + Objective-C ARC Metal host, zero Python) exposing:
   - `GET /health` (lock-free, reports model readiness, active LoRA, `ttfa_ms`, `rtf`, `mem_mb`)
   - `POST /v1/speak` (streaming `24 kHz` PCM/WAV chunked response accepting multi-turn `Segment[]` acoustic context + interrupt/abort on client `POLLHUP`)
   - `POST /v1/lora` (live hot-swap of voice persona LoRA + continuous `scale` control with zero server restart)
2. Add build script `psionic/platform/csm-build.sh` (with `Firm reason: 5` header) compiling cleanly to `/tmp/oa-lane7-build/psionic-csm-serve`.

### Step 3: Wire `@openagentsinc/voice` Client (`packages/voice/`) & End-to-End Verify
1. Add Effect-TS client bindings in `packages/voice/` (consult `effect-solutions` first per `AGENTS.md`) to talk to `psionic-csm-serve` (`health`, streaming `speak` with `Segment[]` history & `AbortSignal` barge-in, and `setLora`).
2. **Real End-to-End Verification (honest receipts — if local CSM-1B/Mimi GGUF/Safetensors weights are not present on disk, check `~/.openagents/models/` first; if missing, download public weights if unauthenticated/small or report exact blocker clearly without faking readiness!):**
   - Run `coax test` + `coax mutate --changed` (`0` survivors) + `tools-check`.
   - Run ASan/UBSan C integration tests on port `18701` verifying `/health`, streaming 24 kHz WAV framing, multi-turn `Segment[]`, `< 5 ms` barge-in cancel, and `/v1/lora` hot-swap.
   - If real CSM-1B + Mimi weights are available locally: run live synthesis on port `18701`, measure real `TTFA` (`<= 350 ms`), steady `RTF` (`<= 0.80`), and verify intelligible speech via `psionic-parakeet` transcript check on the output WAV file!
   - Run `pnpm check:packages && pnpm test:packages` in `/Users/christopherdavid/work/oa-lane7-voice`.

### Step 4: Ship, Close & Clean Up
- Rebase and push `/Users/christopherdavid/work/psionic-lane7-voice` → `OpenAgentsInc/psionic` `origin/main` and `/Users/christopherdavid/work/oa-lane7-voice` → `OpenAgentsInc/openagents` `origin/main` (with `Co-Authored-By:` and `Agent: antigravity`).
- Close `OpenAgentsInc/openagents#14638` ONLY if every acceptance box holds with live weights (otherwise post full verified progress receipt and leave open with the exact remaining blocker).
- Remove `/Users/christopherdavid/work/psionic-lane7-voice`, `/Users/christopherdavid/work/oa-lane7-voice`, and `/tmp/oa-lane7-build`.
