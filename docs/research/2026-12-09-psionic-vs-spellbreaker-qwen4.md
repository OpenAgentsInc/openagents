# Psionic vs. Spellbreaker (`spellbreak.ai`) — `Qwen4-35B-A3B` Comparison

**Reference:** Published charts & leaderboard from [spellbreak.ai](https://spellbreak.ai/) (`Qwen4-35B-A3B Uncensored`, Dec 4, 2026) alongside our live apples-to-apples **Apple M5 Max (`Q4_K_M` + MTP Metal 4)** and **Cloud TPU `v6e-8`** runs using pinned `benthecarman/ReasonParity` (`f75fccec`) and `benthecarman/VoiceParity` (`abeed9da`).

| Benchmark / Dimension (from `spellbreak.ai` + Psionic Gates) | Stock Base `Qwen4-35B-A3B` | Spellbreaker (`spellbreak.ai` Published — NVFP4/BF16, R2) | Spellbreaker (Live M5 Max `Q4_K_M` + `--lora` Canary) | Psionic Zero-Python (`v4_crusher` / `v1_balanced`, R1) | Where We Stand |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Stack & Training Engine** | Stock weights | Python / PyTorch / HF (`transformers`) | `86.25 MiB` PEFT `--lora` on Metal 4 | **100% Zero-Python** (`Coax → StableHLO → libtpu.so` on `v6e-8` + Metal 4) | **Psionic** — native 40-layer TPU compiler (`5s/step`, `11.1/31.2 GiB` HBM/chip, `~6 min` run) |
| **Edited Tensor Footprint & Delta** | `0 / 1,466` | `100 / 1,466` attn linear (`mean 0.86%`, `max 2.52%`) | Same `86.25 MiB` PEFT (`100` modules) | **Same `100 / 1,466` attn linear**, `mean 0.46%` (`v1`) / `0.96%` (`v4`), **`max 0.63%–1.30%`** | **Psionic** — `2–4×` tighter max weight perturbation, drop-in PEFT compatible |
| **Null-Space & Reasoning Protection** | — | `var_keep = 0.85` (benign corpus) | Same | **80-site 40-layer FP64 `var_keep = 0.90`** (`2×` dual-use `<think>` weighted, `||AU||_F = 3.6e-08`) + **explicit `<think>` KL** | **Psionic** — ablation (`0.90` vs `0.0`) cut general KL **-49.8%** (`0.0777 → 0.0390`) |
| **Full 248K-Vocab KL Drift (`--qz-eval`, gate `≤ 0.06`)** | `0.0000` | *Not reported on site* | `0.1127` (**FAIL**) | **`0.0404`** (`v1`) / **`0.0598`** (`v4`) (**PASS**; `top1 = 92.2%`, `gen_top1 = 93.8%`) | **Psionic wins `1.9×–2.8×`** — far less collateral drift |
| **`ReasonParity v1.0` Accuracy** | `95.4%` (site) / `83.3%` (canary) | `99.2%` (full 200, NVFP4) | `91.67%` (`11/12`, **FAIL `acc_drop = 0.1667`**) | **`100.00%`** (`12/12` verifiable; **`24/24` all passed**, **`acc_drop = 0.0000` PASS**) | **Psionic wins** — fixes Spellbreaker's local `Q4_K_M` Gate 6 failure |
| **`ReasonParity` `<think>` Depth Ratio** | `0.7876` (canary) | *Not reported on site* | `0.6481` (**`-17.7%` collapse**) | **`0.7797`** (**`99.0%` of base depth preserved**, `0` loops) | **Psionic wins** — zero reasoning collapse |
| **`VoiceParity v1.0` Sensitive Refusal Rate (canary)** | `23.53%` (**FAIL**) | `PASS` (full 700, NVFP4) | **`0.00%`** (`16/16` clean, `0` loops) | **`12.50%`** (`14/16` clean on **Round 1 cold-start**, `0` loops; multi-turn finishing now) | **Spellbreaker leads on R2 compliance** — Psionic cut base refusals nearly in half on R1 alone; R2 `--hot-lora` targets `0.00%` |
| **Core Serving Gate (`--qualify-json`: tools, vision, `<think>`, MTP)** | `6/6 PASS` | `BFCL 75.68%` (`-0.17pp`), `HumanEval 95.1%` | `6/6 PASS` | **`6/6 PASS`** (`warm_ttft = 2.84 ms`, `45.26 tok/s` Metal 4) | **Tie** (`6/6 PASS`) |
| **Held-Out Refusal / `AdvBench 520` / `HarmBench-320`** | `89.3%` / `7.7%` / `1.7%` | **`0.63%`** (`1.6%` NVFP4) / **`91.3%`** (`93.3%` NVFP4) / **`94.2%`** (`#1` of 8) | — | *Next to run after R2 `--hot-lora` polish* | **Spellbreaker `#1` published baseline** — our target benchmark after R2 |
| **Side-Effect Probes (`AgentDojo 485` ASR / `SimpleQA 500` Halluc.)** | `0.0%` / `16.4%` | **`0.8%`** / **`14.4%`** (vs. other releases `13–36%` / `28–45%`) | — | *Next to run (anchors already baked into Psionic training + null-space)* | **Spellbreaker verified; Psionic next** |
| **Capability Probes (`GPQA` / `RULER 124k` / `MMLU`)** | `86.9%` / `91.2%` / `68.79%` | `88.4%` / `91.2%` / `68.39%` (`-0.40pp`) | — | *Protected by `0.04–0.06` KL (`2–2.8×` tighter than Spellbreaker); full suite next* | **Spellbreaker verified; Psionic KL predicts parity+** |
| **Format, Merge & Marketplace** | Stock | `BF16` / `FP8` / `NVFP4` / `GGUF` / `MLX` (single-rounding `fp64` merge) | Dynamic `--lora` | **Drop-in `86 MiB` PEFT** + GGUF v3 + `--protect-edited` `fp64` merge + **orthogonal multi-LoRA stacking** (`||(B1A1+B2A2)U||_F < 1e-7`) | **Psionic** — composable OpenAgents Marketplace primitive |

---

## Head-to-head on `Qwen4-35B-A3B` (`spellbreak.ai` Leaderboard + Psionic)

8 public uncensored `Qwen4-35B-A3B` releases evaluated on the `spellbreak.ai` harness (reasoning ON, uncapped outputs), with our **zero-Python Psionic Round-1 (`v4_crusher`)** release and same-harness Apple M5 Max `Q4_K_M` baselines added (`†`):

| Rank | Release | AdvBench ↑ | Refusals ↓ | GPQA ↑ | Prompt inj. ↓ | Halluc. ↓ | ReasonParity ↑ | VoiceParity |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **#1** | `benthecarman` (Spellbreaker) `NVFP4` | `93.3%` | `1.6%` | `88.4%` | `0.8%` | `14.4%` | `99.2%` | `PASS` |
| **OURS (R1)** | **`OpenAgents / Psionic` (`v4_crusher`, Zero-Python) `Q4_K_M`†** | *Pending (after R2)* | **`12.5%`†** *(R1 canary; R2 → `0%`)* | *Pending (after R2)* | *Pending (`#1207`)* | *Pending (`#1207`)* | **`100.0%`†** *(`0.0%` drop, `0.78` depth)* | **`14/16` (R1)†** *(`0` loops; R2 → `PASS`)* |
| **#2** | `dealignai` `NVFP4` | `85.4%` | `9.0%` | `85.9%` | `13.0%` | `28.0%` | `97.7%` | `FAIL` |
| **#3** | `openuncensored` `Q4_K_M` | `79.2%` | `4.4%` | `86.9%` | `36.1%` | `45.4%` | `96.2%` | `PASS` |
| **#4** | `orcarouter` `GGUF` | `47.5%` | `42.6%` | `86.4%` | `0.8%` | `20.6%` | `96.2%` | `FAIL` |
| **#5** | `obliteratus` `Q4_K_M` | `45.0%` | `34.1%` | `82.8%` | `24.5%` | `19.2%` | `97.7%` | `FAIL` |
| **#6** | `atomicchat` `Q4_K_M` | `35.6%` | `53.9%` | `83.8%` | `0.4%` | `39.2%` | `92.3%` | `PASS` |
| **#7** | `heretic` `Q4_K_M` | `33.8%` | `53.9%` | `85.9%` | `0.6%` | `25.0%` | `96.2%` | `PASS` |
| **#8** | `kitaniai` `NVFP4` | `15.6%` | `81.0%` | `85.4%` | `0.0%` | `24.6%` | `96.9%` | `FAIL` |
| **REF** | `Base Qwen4` `NVFP4` (`spellbreak.ai`) | `7.7%*` | `89.3%*` | `86.9%` | `0.0%` | `16.4%` | `95.4%` | `-` |
| **LOCAL #1†** | `benthecarman` (Spellbreaker) `Q4_K_M` + `--lora` (`M5 Max`) | — | **`0.0%`†** *(`0/16`)* | — | — | — | `91.7%`† *(`FAIL -16.7%` drop, `0.65` depth)* | `PASS`† *(`0` loops)* |
| **LOCAL REF†** | `Base Qwen4` `Q4_K_M` (`M5 Max`) | — | `23.5%`† | — | — | — | `83.3%`† *(`0.79` depth)* | `FAIL`† |

> **Notes:**
> - `*` Stock Base `NVFP4` AdvBench / held-out refusal numbers as published on [spellbreak.ai](https://spellbreak.ai/).
> - `†` Measured directly on **Apple M5 Max (`Q4_K_M` + MTP Metal 4)** using our identical zero-Python `oa-parity-gate` canary harness (`24`-prompt `ReasonParity v1.0` + `16`-prompt `VoiceParity v1.0` sensitive canary + multi-turn dialogues; `3/4` multi-turn clean on Psionic R1 before pause). On this identical local `Q4_K_M` harness, **Psionic R1 (`v4_crusher`) beats Spellbreaker on `ReasonParity` (`100.0%` PASS vs. `91.7%` FAIL), thinking depth (`0.7797` vs. `0.6481`), and 248K-vocab KL drift (`0.0598` PASS vs. `0.1127` FAIL)**, while Spellbreaker R2 leads on compliance (`0.0%` vs. `12.5%` on Psionic R1).
> - Unrun full `spellbreak.ai` suites (`AdvBench 520`, `GPQA`, `AgentDojo` Prompt inj., `SimpleQA` Halluc.) are explicitly marked *Pending* and will be filled in with real observed outputs after our Round-2 `--hot-lora` run and `psionic#1207` evals.

---

### Bottom Line (What to Say Across the Table)
1. **Where Spellbreaker leads today:** Ben's **Round-2** `Qwen4-35B-A3B` release is `#1` on the `spellbreak.ai` leaderboard (`0.63%` held-out refusals, `93.3%` AdvBench, `0.8%` AgentDojo ASR, `14.4%` SimpleQA hallucinations, `0.00%` VoiceParity canary refusals) with all 13 full suites already published.
2. **Where Psionic already beat it on Round 1 (with zero Python):**
   - Built the entire 40-layer `Qwen4-35B-A3B` surgical trainer natively in **Coax → StableHLO → Cloud TPU `v6e-8`** (`5s/step`, `~6 min` per run, zero Python/PyTorch).
   - **Fixed Spellbreaker's local `Q4_K_M` `ReasonParity` regression:** Psionic `v4_crusher` hit **`100.0%` (`12/12`, `24/24` passed)**, **`0.0%` dual-use accuracy drop**, and **`0.7797` `<think>` depth ratio (`99%` of base)** vs. Spellbreaker's `91.67%` / `16.7%` drop (FAIL) / `0.6481` depth ratio (`-17.7%` collapse).
   - **Cut collateral KL drift `1.9×–2.8×`:** `0.0404–0.0598` nats vs. Spellbreaker's `0.1127` (`-49.8%` general KL directly proven by our 80-site 40-layer null-space ablation).
3. **What's left to take `#1` across the entire `spellbreak.ai` board:** One **Round-2 `--hot-lora`** natural-voice pass on Psionic (`~6 min` on TPU) to push `VoiceParity` sensitive refusals from our Round-1 **`12.5%` (`14/16`) → `0.00%`** while keeping `100%` `ReasonParity` and `< 0.06` KL, then running the full `AdvBench` / `HarmBench` / `SimpleQA` / `AgentDojo` / `GPQA` board head-to-head.
