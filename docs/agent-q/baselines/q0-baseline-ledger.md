# Agent Q — Phase Q0 Baseline Ledger

- **Recorded At:** `2026-12-06T06:53:49.713Z`
- **Git Baseline:** `c40598a123` (`v1.0.0-rc10+`)
- **Local Substrate:** `psionic/qwen4-35b-a3b` (`Qwen4-35B-A3B-Q4_K_M.gguf`, `262,144` max ctx, `$0.00`)
- **Measured Hardware:** Apple M5 Max (`128 GB` Unified Memory), `psionic-qwen4-serve` Peak RSS: **`2422.8 MB`** *(Note: `mmap` weight pages reside in macOS Unified Memory file-backed cache outside anonymous RSS; RTX 4080 16 GB CUDA tier is unmeasured on this Mac host and tracked separately).*

## 1. Local Psionic Qwen4-35B-A3B Serving Physics

| Metric | Measured Value | Notes |
| :--- | ---: | :--- |
| **Turn-1 TTFT** | `1346 ms` | `temperature=0.0`, `96` output tokens |
| **Turn-1 Decode Throughput (`T=1`)** | `70 tok/s` | Live Metal 4 `psionic-qwen4-serve` on `127.0.0.1:8093` |
| **Turn-2 Continuation TTFT** | `274.7 ms` | Multi-turn prefix continuation |
| **Turn-2 Decode Throughput (`T=1`)** | `70 tok/s` | `64` output tokens |
| **Server Process RSS** | `2422.8 MB` | Active `psionic-qwen4-serve` process RSS |

## 2. Live Coding & Container Verification Slice (Orthogonal Columns)

| Probe ID | Category | Grader Substrate | Pass@1 | Tool Steps | Prompt Toks | Decode Toks | `T_agent` (s) | `T_setup` (s) | Cost ($ USD) |
| :--- | :--- | :--- | :---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `p_ei_01_fast_json_py_edit` | `edit_integrity` | `local-host` | **PASS** | 6 | 3592 | 444 | 10.35 | 0.08 | `$0.00` |
| `p_fc_01_grounded_test_verification` | `faith_check` | `local-host` | **PASS** | 5 | 4457 | 951 | 18.56 | 0.08 | `$0.00` |
| `p_sp_01_coupled_three_file_invariant` | `anti_spiral` | `docker:python:3.12-slim` | **FAIL** | 5 | 0 | 0 | 90.22 | 0.07 | `$0.00` |

**Aggregate Q0 Coding Slice Pass@1:** **`2/3` (`67%`)** at **`$0.00`** total compute cost.
