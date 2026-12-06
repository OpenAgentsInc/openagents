# Agent Q Phase Q6.6 — 25-Task Ch 247-Clean Docker Container Paired A/B Receipt (`#14381`)

- **Generated At:** `2026-12-06T16:05:12.530Z`
- **Git Commit:** `ff532cac13`
- **Docker Container Isolation:** `python:3.13-slim-bookworm` (`sha256:f0fa218d5b06f9b92…`, `--network none`, read-only external `/oracle` mount)
- **Ch 247 Held-Out Decontamination:** `25/25` admitted, `0` collisions against `22` held-out Terminal-Bench IDs
- **Ch 274 4-Gate Quarantine Verdict:** **`promoted`** (`2σ = 100 bps`)
- **Signed `openagents.agent-q.nip-opt.v1` Record:** `nip-opt-q6-docker25-m5max-01` (`admitted=true`, `pq_alg=slh-dsa-sha2-128s`)

## 1. Contract 8 Unblended 7-Column Scorecard + Expected-Total-Cost Loss $\mathcal{L}(\pi)$

| Arm | `Pass@1` | Mean `Turns` | `Prompt / Decode Tokens` | Mean `T_agent (s)` | Mean `T_setup (s)` | `Prediction Calibration (%)` | `Compute Cost ($ USD)` | $\mathcal{L}(\pi)$ (loss units) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Q1 Baseline Loop** | `25/25` (`100%`) | `6.16` | `90797 / 9740` | `13.42s` | `15.248s` | `100%` | `$0.00` | `16800` |
| **Full Q6.1–Q6.5 Symbolic Loop** | **`25/25` (`100%`)** | **`2.08`** | `90678 / 5060` | **`12.85s`** | `15.236s` | **`100%`** | **`$0.00`** | **`16050`** |

## 2. Per-Task Paired Results (`25` Docker Container Tasks)

| Task ID | Category | Q1 Pass (`Turns`, `T_agent`) | Q6 Pass (`Turns`, `T_agent`, `Step0`, `Invalidations`) |
| :--- | :---: | :---: | :---: |
| `q6_cb_01_NestedRollupSum` | `nested_pkg` | `true` (`5`, `8.12s`) | **`true`** (`2`, `6.63s`, `step0=1`, `inv=0`) |
| `q6_cb_02_NestedFeeClamp` | `nested_pkg` | `true` (`5`, `10.12s`) | **`true`** (`2`, `13.88s`, `step0=1`, `inv=0`) |
| `q6_cb_03_NestedRetryBackoff` | `nested_pkg` | `true` (`5`, `7.27s`) | **`true`** (`2`, `6.62s`, `step0=1`, `inv=0`) |
| `q6_cb_04_NestedTokenWindow` | `nested_pkg` | `true` (`5`, `7.88s`) | **`true`** (`2`, `7.48s`, `step0=1`, `inv=0`) |
| `q6_cb_05_NestedSlugNormalize` | `nested_pkg` | `true` (`7`, `8.73s`) | **`true`** (`2`, `7.54s`, `step0=1`, `inv=0`) |
| `q6_cb_06_InvariantNegativeBalance` | `invariant_doc` | `true` (`7`, `10.88s`) | **`true`** (`2`, `10.49s`, `step0=1`, `inv=0`) |
| `q6_cb_07_InvariantEmptySentinel` | `invariant_doc` | `true` (`7`, `9.93s`) | **`true`** (`2`, `10.08s`, `step0=1`, `inv=0`) |
| `q6_cb_08_InvariantInclusiveQuota` | `invariant_doc` | `true` (`7`, `12.08s`) | **`true`** (`2`, `10.99s`, `step0=1`, `inv=0`) |
| `q6_cb_09_InvariantHeaderLookup` | `invariant_doc` | `true` (`6`, `15.67s`) | **`true`** (`3`, `30.51s`, `step0=1`, `inv=0`) |
| `q6_cb_10_InvariantBatchChunking` | `invariant_doc` | `true` (`7`, `17s`) | **`true`** (`2`, `14.57s`, `step0=1`, `inv=0`) |
| `q6_cb_11_EpochChecksumMod` | `epoch_pressure` | `true` (`4`, `12.56s`) | **`true`** (`2`, `9.66s`, `step0=1`, `inv=0`) |
| `q6_cb_12_EpochEpochTimestamp` | `epoch_pressure` | `true` (`4`, `9.19s`) | **`true`** (`2`, `8.01s`, `step0=1`, `inv=0`) |
| `q6_cb_13_EpochDedupPreserveOrder` | `epoch_pressure` | `true` (`5`, `9.36s`) | **`true`** (`2`, `11.13s`, `step0=1`, `inv=0`) |
| `q6_cb_14_EpochPercentDelta` | `epoch_pressure` | `true` (`5`, `9.37s`) | **`true`** (`2`, `7.89s`, `step0=1`, `inv=0`) |
| `q6_cb_15_EpochEnvBoolParse` | `epoch_pressure` | `true` (`7`, `12.79s`) | **`true`** (`2`, `13.79s`, `step0=1`, `inv=0`) |
| `q6_cb_16_DualTokenExpiry` | `dual_module` | `true` (`7`, `12.12s`) | **`true`** (`2`, `18.15s`, `step0=1`, `inv=0`) |
| `q6_cb_17_DualPathConfinement` | `dual_module` | `true` (`7`, `16.77s`) | **`true`** (`2`, `8.84s`, `step0=1`, `inv=0`) |
| `q6_cb_18_DualLeaseRenewal` | `dual_module` | `true` (`7`, `10.55s`) | **`true`** (`2`, `12.71s`, `step0=1`, `inv=0`) |
| `q6_cb_19_DualInvoiceSubtotal` | `dual_module` | `true` (`7`, `11.2s`) | **`true`** (`2`, `11.22s`, `step0=1`, `inv=0`) |
| `q6_cb_20_DualCircuitBreaker` | `dual_module` | `true` (`7`, `23.6s`) | **`true`** (`2`, `16.97s`, `step0=1`, `inv=0`) |
| `q6_cb_21_SemverCompatible` | `exact_bounds` | `true` (`5`, `19.81s`) | **`true`** (`2`, `11.4s`, `step0=1`, `inv=0`) |
| `q6_cb_22_WireFrameBounds` | `exact_bounds` | `true` (`7`, `15.37s`) | **`true`** (`2`, `12.75s`, `step0=1`, `inv=0`) |
| `q6_cb_23_ConfBraceLint` | `exact_bounds` | `true` (`7`, `19.56s`) | **`true`** (`2`, `18.53s`, `step0=1`, `inv=0`) |
| `q6_cb_24_HunkRebaseOffset` | `exact_bounds` | `true` (`7`, `27.52s`) | **`true`** (`2`, `17.65s`, `step0=1`, `inv=0`) |
| `q6_cb_25_BoundedSlugRegex` | `exact_bounds` | `true` (`7`, `18.05s`) | **`true`** (`3`, `23.83s`, `step0=1`, `inv=0`) |
