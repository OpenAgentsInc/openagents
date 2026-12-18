# Terminal-Bench Pareto Frontier (tb2_anchor6_fast)

- **X-axis:** USD per task (total cost)
- **Points evaluated:** 5 (1 on Pareto frontier, 4 dominated)
- **Generated:** `2026-12-18T09:26:39.415Z`

## 1. All Configurations (Sorted by Cost / Latency)

| Status | Config | Tasks (k) | Pass@1 (95% Wilson CI) | Cost / Task | Cost / Solved | Cache Hit | Mean Turns | Mean T_agent |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Frontier #1** | `qwen4-35b-a3b (off) [exp-20261218-local-qwen4-off]` | 6 (k=1) | **50.0%** [18.8%, 81.2%] | $0.0226 | $0.0453 | 70.9% | 13.3 | 54.3s |
| Dominated | `qwen4-35b-a3b (low)` | 6 (k=1) | **33.3%** [9.7%, 70.0%] | $0.0325 | $0.0974 | 52.7% | 15.3 | 77.9s |
| Dominated | `qwen4-35b-a3b (off) [exp-20261218-local-qwen4-off-180s]` | 6 (k=1) | **50.0%** [18.8%, 81.2%] | $0.0476 | $0.0951 | 96.4% | 13.5 | 114.2s |
| Dominated | `qwen4-35b-a3b (high)` | 6 (k=1) | **33.3%** [9.7%, 70.0%] | $0.0587 | $0.1761 | 16.1% | 10.2 | 140.9s |
| Dominated | `qwen4-35b-a3b (medium)` | 6 (k=1) | **33.3%** [9.7%, 70.0%] | $0.0606 | $0.1819 | 17.9% | 12.8 | 145.5s |

## 3. Dominated Configurations

- `qwen4-35b-a3b (low)` (33.3% at $0.0325) — dominated by `qwen4-35b-a3b (off) [exp-20261218-local-qwen4-off]` (50.0% at $0.0226)
- `qwen4-35b-a3b (off) [exp-20261218-local-qwen4-off-180s]` (50.0% at $0.0476) — dominated by `qwen4-35b-a3b (off) [exp-20261218-local-qwen4-off]` (50.0% at $0.0226)
- `qwen4-35b-a3b (high)` (33.3% at $0.0587) — dominated by `qwen4-35b-a3b (off) [exp-20261218-local-qwen4-off]` (50.0% at $0.0226)
- `qwen4-35b-a3b (medium)` (33.3% at $0.0606) — dominated by `qwen4-35b-a3b (off) [exp-20261218-local-qwen4-off]` (50.0% at $0.0226)
