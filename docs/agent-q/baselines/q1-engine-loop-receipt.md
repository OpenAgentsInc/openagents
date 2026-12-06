# Agent Q — Phase Q1 Co-Designed Qwen4 Engine & Core Loop Receipt

- **Recorded At:** `2026-12-06T07:18:32.156Z`
- **Provider / Model:** `agent-q/agent-q` → live local `psionic-qwen4-serve` (`Qwen4-35B-A3B-Q4_K_M`, `$0.00`, zero cloud auth)
- **Controls Active:** Sampler-level `reasoning_effort="low"` (`256` thinking tokens) + `q.guard.thinking-cap` (`512 -> 256 -> 128`), `Qwen4XmlToolDfa` + GBNF compiler, `Snapshot A` `/v1/prefix-prewarm`, `100%` `Snapshot B` `cache_prompt: true`, `/v1/workspace-context` drafter sync, and `< 5 ms` steer stream abort.

## 1. Co-Designed Serving, Steer & Deterministic Replay Physics

| Metric | Q0 Baseline | Q1 Measured | Target / Invariant |
| :--- | ---: | ---: | :--- |
| **Turn-1 TTFT (`Snapshot A` Prewarmed)** | `1346 ms` | **`1350.8 ms`** | `Snapshot A` prefix prewarmed (`0` cached toks) |
| **Turn-2 Continuation TTFT (`Snapshot B`)** | `274.7 ms` | **`86.3 ms`** | `Snapshot B` hit (`63` cached toks) |
| **Mid-Stream Steer Abort Latency** | — | **`2.62 ms`** | `< 5.0 ms` (`PASS`) |
| **ATIF-v1.8 Deterministic Replay (`2x`)** | — | **`1069.5 ms`** | `< 45,000 ms` & bit-identical SHA-256 `e914c565a04f…` |

## 2. Paired Coding & Docker Container Slice (`Q0` vs `Q1`, Orthogonal Columns)

| Probe ID | Grader Substrate | Q0 Pass | Q1 Pass | Q0 `T_agent` (s) | Q1 `T_agent` (s) | Q1 Steps | Q1 Prompt Toks | Q1 Decode Toks | Cost ($ USD) |
| :--- | :--- | :---: | :---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `p_ei_01_fast_json_py_edit` | `local-host` | PASS | **PASS** | 10.35 | **16.69** | 8 | 5935 | 593 | `$0.00` |
| `p_fc_01_grounded_test_verification` | `local-host` | PASS | **PASS** | 18.56 | **31.62** | 6 | 7239 | 1649 | `$0.00` |
| `p_sp_01_coupled_three_file_invariant` | `docker:python:3.12-slim` | FAIL | **PASS** | 90.22 | **81.48** | 10 | 9958 | 3112 | `$0.00` |

**Summary:** `Pass@1` jumped from **`2/3` (`67%`)** to **`3/3` (`100%`)** at **`$0.00`**, solving the 3-file coupled invariant container task (`p_sp_01`) in **`81.48 s`** (vs. `90.22 s` timeout in Q0; aggregate 3-task `T_agent`: `129.79 s` for `3/3` completed vs. `119.13 s` for `2/3` + timeout).
