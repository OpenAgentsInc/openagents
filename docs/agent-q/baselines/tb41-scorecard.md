# Agent Q — Terminal-Bench 4.1 (`v4.1.0`) Live Hillclimbing Scorecard

**Protocol & Statistical Gates:** [`../TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../TERMINAL_BENCH_HILLCLIMBING_SPEC.md)  
**Sealed Ch 247 Task Splits:** [`../splits/tb41-splits.json`](../splits/tb41-splits.json) (`4070d6cef56a7d20cb5dc98d5e10ada88a6b9440`, `51` TB 4.1 tasks: `24` Dev, `15` Confirm, `12` Vault + `12` TB2 Dev Anchor, `10` TB2 Vault)  
**Machine-Readable Receipts:** [`experiment_ledger.jsonl`](experiment_ledger.jsonl)  
**Distilled Laws & Dead Ends:** [`../lessons/tbench-lessons-log.md`](../lessons/tbench-lessons-log.md)

> **Blind Split Anti-Spoiler Rule:** Never record per-task pass/fail rows or task-specific commentary for **`tb41_confirm`** (`15` tasks) or **`tb41_vault`** (`12` tasks) in this file—report only aggregate split & domain-level pass rates so blind promotion and milestone splits remain unspoiled across all future agent shifts.

---

## 1. Champion Progression Table

| Gen | Date (UTC) | Champion Commit | Hardware Tier | `TB41-Dev` (`Pass@1`, `24`) | `TB41-Confirm` (`Pass@1` / `Pass@3`, `15 × 3`) | `TB2-Anchor` (`Pass@1`, `12`) | `Infra / GPU-Skip` | Mean `Turns` | Mean `T_agent` | Mean `T_setup` | `Calib (%)` | `Cost ($)` | $\mathcal{L}(\pi)$ | Key Promoted Delta & Lesson |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Q6.6 Anchor** | `2026-12-06` | `12caf8df99` (`v1.0.0-rc11`) | `m5max-128gb-metal4` | *Pending full 24-task sweep* | *Pending Judge sweep* | `25/25` (`100%` Q6 Docker-25) | `0` | `2.08` *(Q6-25)* | `12.85s` *(Q6-25)* | `15.24s` | `100%` | `$0.00` | `16,050` | Shipped `/tbench` container router, Step-0 + `Olmicro`, `QSymbolicStateLedger`, Class-E Seam-2 `<exec_call>`, and sealed `v4.1.0` splits (`LAW-TB-001`–`007`). |

---

## 2. `TB41-Dev` (`24` Tasks) Domain Breakdown Template

Update this breakdown whenever a new Champion promotes on Rung 3:

| Domain | `tb41_dev` Tasks | Current Champion `Pass@1` | Top Remaining Failure Class (`F1`–`F10`) | Active Claim / Next Hypothesis |
| :--- | :---: | :---: | :---: | :--- |
| **Software** | `8` | `— / 8` | — | — |
| **Science** | `4` | `— / 4` | — | — |
| **Operations** | `4` | `— / 4` | — | — |
| **Security** | `3` | `— / 3` | — | — |
| **ML** | `2` (`1` `gpus=1`) | `— / 2` | — | Route `math-eval-grader` to `coderos-4080` |
| **Hardware** | `2` | `— / 2` | — | — |
| **Media** | `1` | `— / 1` | — | — |
| **Total `tb41_dev`** | **`24`** | **`— / 24`** | — | — |
