# Agent Q Phase Q6.6 — Axis 6 Out-of-Distribution Symbolic Memory Stress Test Receipt (`#14381`)

- **Generated At:** `2026-12-06T15:26:58.886Z`
- **Git Commit:** `ff532cac13`
- **Profile:** `q-sdk-minimal` (`QBootstrapSpine`)
- **Live Local Backbone:** `qwen4-35b-a3b` (`psionic-metal`, `$0.00` compute cost)

## 1. Contract 8 Unblended Comparison (`Standard Stateless` vs. `Stateful QSymbolicStateLedger + Micro-Emulator`)

| Harness Regime | `Pass@1` | Mean `Turns` (Actions) | `Prompt / Decode Tokens` | `T_agent (s)` | `T_setup (s)` | `Prediction Calibration (%)` | `Compute Cost ($ USD)` | Mean `RHAE` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Standard (Stateless)** | `3/5` (`60%`) | `11.4` | `8480 / 10760` | `234.77s` | `0s` | `23.8%` | `$0.00` | `27.3%` |
| **Stateful `QSymbolicStateLedger` + Emulator** | **`5/5` (`100%`)** | **`11.8`** | `30992 / 9798` | `245.67s` | `0s` | **`40.5%`** | **`$0.00`** | **`25.7%`** |

## 2. Per-Environment Breakdown

| Environment | Human Optimal | Standard Solved (`Actions`, `RHAE`) | Stateful `QSymbolicStateLedger` Solved (`Actions`, `RHAE`, `Calibration`) |
| :--- | :---: | :---: | :---: |
| `env_1_modulo_latch` | `5` | `true` (`9`, `0.309`) | **`true`** (`14`, `0.128`, `50%`) |
| `env_2_dual_valve` | `5` | `false` (`16`, `0`) | **`true`** (`7`, `0.51`, `57.1%`) |
| `env_3_parity_gate` | `6` | `false` (`16`, `0`) | **`true`** (`11`, `0.298`, `27.3%`) |
| `env_4_phase_ring` | `6` | `true` (`10`, `0.36`) | **`true`** (`16`, `0.141`, `50%`) |
| `env_5_interlock_counter` | `5` | `true` (`6`, `0.694`) | **`true`** (`11`, `0.207`, `18.2%`) |
