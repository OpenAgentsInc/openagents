# Phase Q8 — Sovereign External Delegation Live E2E Receipt (`#14403`–`#14409`)

- **Recorded At:** `2026-12-07T05:12:59.976Z`
- **Local Parent Model:** `psionic-qwen4-serve` (`agent-q/agent-q`, `qwen4-35b-a3b`, `$0.00` local compute)
- **External Delegates Verified Live:**
  - **Google Antigravity ACP:** `/Users/christopherdavid/.local/bin/agy` (`v1.5.17`, `oauth_personal`, `--stdio --process-per-session`)
  - **Anthropic Claude Agent SDK:** `@anthropic-ai/claude-agent-sdk` + `/Users/christopherdavid/.local/bin/claude` (`v2.1.337`, `local_cli`, `mcpServersDelivery: "initialize"`)
- **Platform:** `darwin/arm64` (`Node v24.13.1`)
- **`#authority` Policy Mutation (`runtime/agent/q_authority.coax`):** `19` mutants, `19` killed, **`0` survived**
- **Prefix Invalidations (`Snapshot B`):** **`0`**

## 1. Live End-to-End Verification Matrix

| Leg | Surface / Path | Task & Verification Gate | Pass | Wall Time (ms) | Receipt / Telemetry |
| :--- | :--- | :--- | :---: | ---: | :--- |
| **1** | `oa-desktop.cjs agent-q delegates --json` | Auto-discover & probe local `agy` + `claude` runtimes | `true` | `100.52` | `enabledTargets: ["antigravity", "claude"]` |
| **2a** | **Google Antigravity ACP** (`worktree_patch` cold) | Fix `src/checksum.mjs` + `node verify-agy.mjs` (`PASS_AGY_208`) + `git apply --3way` | `true` | `36,236.86` | `sub-01`, Class-E SHA-256 `1a065fee...`, `$0.00` |
| **2b** | **Google Antigravity ACP** (`warmPool` reuse) | Follow-up `read_only` turn reusing warm `--process-per-session` router | `true` | `4,867.46` | **`7.44x` speedup**, `warmReuseCount=1`, `AGY_WARM_OK` |
| **3** | **Claude Agent SDK** (`worktree_patch`) | Fix `src/slug.mjs` + `node verify-claude.mjs` (`PASS_CLAUDE_SLUG`) + `git apply --3way` | `true` | `5,989.56` | `sub-01`, Class-E SHA-256 `a1b99154...`, `$0.32` |
| **4** | **Live `psionic-qwen4-serve` -> `delegate_agent`** | Autonomous `<function=delegate_agent>` XML tool call -> isolated worktree -> `node verify-port.mjs` (`PASS_PORT_8093`) -> synthesis | `true` | `29,539.86` | `prefixInvalidations=0`, `qStepZeroBriefings=1`, `AGENT_Q_DELEGATED_OK sub-01` |

## 2. Security & Reliability Invariants Verified

1. **Zero-Mutant `#authority` Gate (`#14403`):** `q_auth_delegate_gate` classifies external delegation under `QA_CAP_SEND` (`taintSource: null` so clean sessions stay clean, while tainted sessions narrow `"Always Allow"` to `"ask"`), admits `worktree_patch` (`2`) while `unlocked_subgoals > 0`, and narrows direct `in_place` (`3`) to `"ask"`.
2. **Zero-Buffering SSE `LoopbackProviderProxy` v2 (`#14404`):** Streams SSE chunks immediately (`TCP_NODELAY`), routes `/anthropic/*` (`x-api-key`) and `/gemini/*` (`x-goog-api-key`), isolates `0700` `GEMINI_HOME` in API-key mode, strips `GEMINI_API_KEY`/`ANTHROPIC_API_KEY` in OAuth/CLI modes, and aborts active streams immediately on `revokeToken`.
3. **Quarantined Worktree Patch Landing (`#14404`):** Neutralizes git hooks/filters, overlays uncommitted tracked + untracked parent files, parses real unified diff hunks into Class-E `oa-exec-diff-verify`, runs 1-shot objective `Judge Channel-Break` repair on verify failure, lands passing diffs via `git apply --3way` under `FileOperationLockManager`, and preserves failed worktrees + records `falsifiedDeadEnds` without mutating the parent repo.
4. **`Snapshot B` Continuity & Recursion Guard (`#14405`, `#14406`):** `0` `delegate_agent` tokens when disabled, `0` `prefixInvalidations` on mid-session delegate toggles (`<context_delta>`), reactive `waitForIdleTree` external subagent awaiting, scrubbed `/mcp/q-context` symbolic ledger projection, and `delegateDepth >= 1` recursion blocking.
