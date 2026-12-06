# Agent Q — Phase Q4 `#authority` Taint/Escalation, Rank-8 LoRA Quarantine & Sovereign Delegates Receipt

- **Recorded At:** `2026-12-06T12:25:55.045Z`
- **`#authority` Coax Policy Proof (`runtime/agent/q_authority.coax`):** **`100` mutants, `99` killed, `0` survived, `1` marked equivalent** (`q_authority_lora_ok rank=8 correct=8/8 generation=2`)
- **Ch 247 `ATIF-v1.8` Decontamination & Secret Redaction:** `48` clean traces admitted, **`4/4`** held-out eval traces blocked, **`48`** credentials redacted

## 1. `H2_ROUTING_ONLY` Rank-8 LoRA & Ch 274 4-Gate Quarantine

| Metric | Base (`B = 0`) | Rank-8 LoRA Candidate | Ch 274 Gate Verdict |
| :--- | ---: | ---: | :--- |
| **Untouched Held-Out Routing Accuracy** | `0/48` (`0%`) | **`48/48` (`100%`)** | Gate 1 (`decision-v1` `> 2σ`): **PASS** |
| **Cross-Entropy + Brier Loss** | `1.7226` | **`0`** | Gate 2 (`probability-v2`): **PASS** |
| **Class-E Exact Replay & `<exec_refuse>`** | `100%` | **`100%`** | Gate 3 (`Ch 234 Exactness`): **PASS** |
| **Training Latency / Adapter Digest** | — | **`19.33 ms`** (`a2a574077b68…`) | Gate 4 (`ext-eval-v2`): **`PROMOTED`** (gen `2`) |

## 2. Unified Sovereign Delegation (`LoopbackProviderProxy` + Isolated Worktree + Class-E Diff Verify)

| Delegate | Isolated Worktree + `SSH_CONNECTION=1` | Raw Keys in Child Env | Local Verify Exit | Class-E Diff Receipt | Admitted |
| :--- | :---: | :---: | :---: | :--- | :---: |
| `q.delegate.antigravity` | **YES** | `0` (`oa_lbp_*` RAM token) | `0` | `20ebd967cda9…` | **PASS** |
| `q.delegate.codex` | **YES** | `0` (`oa_lbp_*` RAM token) | `0` | `20ebd967cda9…` | **PASS** |
| `q.delegate.claude` | **YES** | `0` (`oa_lbp_*` RAM token) | `0` | `20ebd967cda9…` | **PASS** |
