# Agent Q — Phase Q2 Spatiotemporal Plugin Spine, Seams & Symbolic Ledger Receipt

- **Recorded At:** `2026-12-06T07:32:42.345Z`
- **Profiles Boot-Verified (`0 UNKNOWN_TOOL`):** `6/6` (`q-desktop`, `q-web`, `q-cli`, `q-headless-eval`, `q-sdk-minimal`, `q-acp-server`)
- **Leave-One-Out Plugin Ablations (`--disable-plugin <id>`):** **`22/22` PASS** (`0` `UNKNOWN_TOOL` across all DAG slices)
- **OpenAgents Monorepo `q.probe.step-zero` Latency:** **`147.86 ms`** (`< 250 ms` gate)

## 1. Profile Loader & Token Budget Audit (`--dump-composition`)

| Profile ID | Enabled Plugins | Core + Tier-1 Tokens | Ceiling | Offered Tools | `UNKNOWN_TOOL` |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `q-desktop` | 23 | `3265` | `5000` | 18 | `0` |
| `q-web` | 22 | `3265` | `5000` | 18 | `0` |
| `q-cli` | 21 | `3265` | `5000` | 18 | `0` |
| `q-headless-eval` | 21 | `3265` | `5000` | 18 | `0` |
| `q-sdk-minimal` | 10 | `2410` | `5000` | 6 | `0` |
| `q-acp-server` | 21 | `3265` | `5000` | 18 | `0` |

## 2. Live Qwen4-35B-A3B Step-Zero Briefing Ablation (`p_ei_01_fast_json_py_edit`)

| Arm | Pass@1 | Step-0 Probe (ms) | Exploratory Reads | Tool Steps | Prompt Toks | Decode Toks | `T_agent` (s) | Cost ($ USD) |
| :--- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `no_q.probe.step-zero` | **PASS** | 0 | 2 | 6 | 0 | 15 | 10.98 | `$0.00` |
| `q-headless-eval (Step-0 ON)` | **PASS** | `13.9` | **2** | **6** | 0 | 17 | **14.09** | `$0.00` |
