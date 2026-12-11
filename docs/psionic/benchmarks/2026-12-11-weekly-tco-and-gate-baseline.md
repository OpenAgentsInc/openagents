# Weekly Inference TCO, Unit Economics & Scale Gate Report

- **Window:** Rolling `7 days` (generated `2026-12-11T14:09:35.298Z`)
- **Net Fleet Inference Spend:** `$3616.64` · **USD Credits Billed:** `$4680.00` · **Gross Margin:** `22.72%`

## 1. Fleet Unit Economics Leaderboard (`$/1M` Tokens & SLA)

| Node / SKU | TEE | Rate (`$/hr`) | Peak Out (`tok/s`) | Ceiling Out (`$/1M`) | 7d Effective In / Cached / Out (`$/1M`) | P95 TTFT / P99 ITL | SLA |
|---|---|---:|---:|---:|---:|---:|---|
| `oa-serve-us` (tpu-v5litepod-8) | `NO` | `$11.33` | `1920` | `$1.64` | `$0.24` / `$0.037` / `$2.32` | `420 ms` / `19.4 ms` | `PASS` |
| `oa-serve-asia` (tpu-v6e-8) | `NO` | `$25.92` | `3239` | `$2.22` | `$0.23` / `$0.065` / `$2.40` | `310 ms` / `14.2 ms` | `PASS` |
| `oa-conf-h100-us-1` (h100-sxm-80gb-cc) | `YES` | `$5.23` | `221` | `$6.57` | `$2.48` / `$0.026` / `$14.29` | `1710 ms` / `28.5 ms` | `PASS` |

## 2. Scale Gate Indicators (Ch. 5.4 `TP`/`EP` & Ch. 5.5 `xPyD`)

- **Daily Token Volume vs. `100M` Threshold:** `52,142,857` (`52.14%`)
- **Multi-GPU `TP` / `EP`:** `DEFERRED (1x GPU horizontal replicas optimal for 35B-A3B)`
- **Conditional `xPyD` Disaggregation:** `DEFERRED (keep unified P+D replicas)`
- **`G4` Networked KV Tier:** `DEFERRED (sticky G1/G2 routing sufficient)`
