# Terminal-Bench Pareto Frontier (tb2_anchor6_fast)

- **X-axis:** USD per task (total cost)
- **Points evaluated:** 8 (3 on Pareto frontier, 5 dominated)
- **Generated:** `2026-12-18T15:03:00.167Z`

## 1. All Configurations (Sorted by Cost / Latency)

| Status | Config | Tasks (k) | Pass@1 (95% Wilson CI) | Cost / Task | Cost / Solved | Cache Hit | Mean Turns | Mean T_agent |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Frontier #1** | `qwen4-35b-a3b (off) [exp-20261218-local-qwen4-off]` | 6 (k=1) | **50.0%** [18.8%, 81.2%] | $0.0226 | $0.0453 | 70.9% | 13.3 | 54.3s |
| **Frontier #2** | `qwen4-35b-a3b (off) [exp-20261218-climb2-qwen4-off]` | 6 (k=1) | **66.7%** [30.0%, 90.3%] | $0.0235 | $0.0352 | 93.0% | 14.7 | 56.4s |
| **Frontier #3** | `qwen4-35b-a3b (low) [exp-20261218-climb2-qwen4-low]` | 6 (k=1) | **83.3%** [43.6%, 97.0%] | $0.0282 | $0.0338 | 79.3% | 12.3 | 67.6s |
| Dominated | `qwen4-35b-a3b (low) [exp-20261218-local-qwen4-low]` | 6 (k=1) | **33.3%** [9.7%, 70.0%] | $0.0325 | $0.0974 | 52.7% | 15.3 | 77.9s |
| Dominated | `qwen4-35b-a3b (off) [exp-20261218-local-qwen4-off-180s]` | 6 (k=1) | **50.0%** [18.8%, 81.2%] | $0.0476 | $0.0951 | 96.4% | 13.5 | 114.2s |
| Dominated | `qwen4-35b-a3b (medium) [exp-20261218-climb2-qwen4-medium]` | 6 (k=1) | **66.7%** [30.0%, 90.3%] | $0.0477 | $0.0715 | 58.1% | 11.2 | 114.4s |
| Dominated | `qwen4-35b-a3b (high)` | 6 (k=1) | **33.3%** [9.7%, 70.0%] | $0.0587 | $0.1761 | 16.1% | 10.2 | 140.9s |
| Dominated | `qwen4-35b-a3b (medium) [exp-20261218-local-qwen4-medium]` | 6 (k=1) | **33.3%** [9.7%, 70.0%] | $0.0606 | $0.1819 | 17.9% | 12.8 | 145.5s |

## 2. Adjacent Frontier Step Analysis

| Step | Δ Pass@1 | Cost Ratio | Marginal Cost / +1pp | Paired McNemar (Rescues/Reg) | Statistically Resolved? |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `qwen4-35b-a3b (off) [exp-20261218-local-qwen4-off]` -> `qwen4-35b-a3b (off) [exp-20261218-climb2-qwen4-off]` | +16.7 pp | 1.04× | $0.00005 | p=0.5000 (1/0 on 6 tasks) | No (unresolved at α=0.05) |
| `qwen4-35b-a3b (off) [exp-20261218-climb2-qwen4-off]` -> `qwen4-35b-a3b (low) [exp-20261218-climb2-qwen4-low]` | +16.7 pp | 1.20× | $0.00028 | p=0.5000 (1/0 on 6 tasks) | No (unresolved at α=0.05) |

## 3. Dominated Configurations

- `qwen4-35b-a3b (low) [exp-20261218-local-qwen4-low]` (33.3% at $0.0325) — dominated by `qwen4-35b-a3b (low) [exp-20261218-climb2-qwen4-low]` (83.3% at $0.0282)
- `qwen4-35b-a3b (off) [exp-20261218-local-qwen4-off-180s]` (50.0% at $0.0476) — dominated by `qwen4-35b-a3b (low) [exp-20261218-climb2-qwen4-low]` (83.3% at $0.0282)
- `qwen4-35b-a3b (medium) [exp-20261218-climb2-qwen4-medium]` (66.7% at $0.0477) — dominated by `qwen4-35b-a3b (low) [exp-20261218-climb2-qwen4-low]` (83.3% at $0.0282)
- `qwen4-35b-a3b (high)` (33.3% at $0.0587) — dominated by `qwen4-35b-a3b (low) [exp-20261218-climb2-qwen4-low]` (83.3% at $0.0282)
- `qwen4-35b-a3b (medium) [exp-20261218-local-qwen4-medium]` (33.3% at $0.0606) — dominated by `qwen4-35b-a3b (low) [exp-20261218-climb2-qwen4-low]` (83.3% at $0.0282)
