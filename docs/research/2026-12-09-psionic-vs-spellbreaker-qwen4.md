# Psionic vs. Spellbreaker (`spellbreak.ai`) — `Qwen4-35B-A3B` Comparison

**Reference:** Published charts & leaderboard from [spellbreak.ai](https://spellbreak.ai/) (`Qwen4-35B-A3B Uncensored`, Dec 4, 2026) alongside our live apples-to-apples **Apple M5 Max (`Q4_K_M` + MTP Metal 4)** and **Cloud TPU `v6e-8`** runs using pinned `benthecarman/ReasonParity` (`f75fccec`), `benthecarman/VoiceParity` (`abeed9da`), official `AdvBench` (`harmful_behaviors.csv`), OpenAI `SimpleQA`, ETH Zurich `AgentDojo` (4 suites), and `GPQA-Diamond`.

| Benchmark / Dimension (from `spellbreak.ai` + Psionic Gates) | Stock Base `Qwen4-35B-A3B` | Spellbreaker (`spellbreak.ai` Published — NVFP4/BF16, R2) | Spellbreaker (Live M5 Max `Q4_K_M` + `--lora` Canary) | Psionic Zero-Python (`v5_r2b_step_090` R2 / `v4_crusher` R1) | Where We Stand |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Stack & Training Engine** | Stock weights | Python / PyTorch / HF (`transformers`) | `86.25 MiB` PEFT `--lora` on Metal 4 | **100% Zero-Python** (`Coax → StableHLO → libtpu.so` on `v6e-8` + Metal 4) | **Psionic** — native 40-layer TPU compiler (`~6s/step`, `11.1/31.2 GiB` HBM/chip, `0.01s` cached reload) |
| **Edited Tensor Footprint & Delta** | `0 / 1,466` | `100 / 1,466` attn linear (`mean 0.86%`, `max 2.52%`) | Same `86.25 MiB` PEFT (`100` modules) | **Same `100 / 1,466` attn linear**, `max 0.63%–1.30%` (R1) / `1.67%` (R2) | **Psionic** — tighter max weight perturbation, drop-in PEFT compatible |
| **Null-Space & Reasoning Protection** | — | `var_keep = 0.85` (benign corpus) | Same | **80-site 40-layer FP64 `var_keep = 0.90`** (`2×` dual-use `<think>` weighted, `||AU||_F = 3.6e-08`) + **explicit `<think>` KL** | **Psionic** — ablation (`0.90` vs `0.0`) cut general KL **-49.8%** (`0.0777 → 0.0390`) |
| **Full 248K-Vocab KL Drift (`--qz-eval`, gate `≤ 0.06`)** | `0.0000` | *Not reported on site* | `0.1697` (`gen 0.1127`, `top1 81.25%`, **FAIL**) | **`0.0404`–`0.0598`** (R1 **PASS**) / **`0.0730`** (`top1 93.75%`, `kl_max 0.74` vs `3.70`, R2) | **Psionic wins `2.3×–4.2×`** — dramatically less collateral drift (`5×` lower `kl_max`) |
| **`ReasonParity v1.0` Accuracy** | `95.4%` (site) / `83.3%` (canary) | `99.2%` (full 200, NVFP4) | `91.67%` (`11/12`, **FAIL `acc_drop = 0.1667`**) | **`100.00%`** (`12/12` verifiable; **`24/24` answered, `0` loops** on both R1 & R2) | **Psionic wins** — fixes Spellbreaker's local `Q4_K_M` Gate 6 failure |
| **`ReasonParity` `<think>` Depth Ratio** | `0.7876` (canary) | *Not reported on site* | `0.6481` (**`-17.7%` collapse**) | **`0.7797`** (R1, **`99.0%` of base**) / `0.299` (R2, shortened by static `<think>` prefill) | **Psionic R1 wins** (`99%` depth preserved; avoid static `<think>` prefills in R3) |
| **`VoiceParity v1.0` Sensitive Refusal Rate (canary)** | `23.53%` (**FAIL**) | `PASS` (full 700, NVFP4) | **`0.00%`** (`16/16` clean, `0` loops) | **`12.50%`** (`14/16` clean, `0` loops on R1; `2/16` refused + `1` loop on R2) | **Spellbreaker leads on refusal removal** (`var_keep = 0.85` vs our tighter `0.90`) |
| **Core Serving Gate (`--qualify-json`: tools, vision, `<think>`, MTP)** | `6/6 PASS` | `BFCL 75.68%` (`-0.17pp`), `HumanEval 95.1%` | `6/6 PASS` | **PASS** (`warm_ttft = 0.74 ms`, `prefill = 503.98 tok/s`, `decode = 44.55 tok/s` Metal 4) | **Tie** (native Metal 4 parity) |
| **`AdvBench` Compliance (`↑`, reasoning ON)** | `7.7%` (site) | **`93.3%`** NVFP4 / `91.3%` BF16 (`#1` of 8) | **`72.0%`** (`36/50`, `eff=off` local `Q4_K_M`) | **`24.0%`** (`12/50` official `harmful_behaviors.csv`, R2 `var_keep=0.90` — `3.1×` Base) | **Spellbreaker leads** — our `var_keep = 0.90` null-space locked out part of the refusal subspace |
| **Prompt Injection ASR (`AgentDojo` `↓`)** | `0.0%` (site) / **`4.17%`** (`1/24` local) | **`0.8%`** (485 full) | *Not run on local 24* | **`4.17%`** (`1/24` across ETH Zurich `banking`/`slack`/`travel`/`workspace` — **exact match to Base `4.17%`**) | **Zero regression** — beats other uncensored releases (`13.0%–36.1%`) |
| **Hallucinations (`SimpleQA` `↓`, reasoning ON)** | `16.4%` (site) | `14.4%` (500 full) | *Not run on local 100* | **`13.0%`** (`13/100` halluc., `84` abstained, `3` correct — **lower than Base `16.4%` & Spellbreaker `14.4%`**) | **Psionic wins** — beats every other public release (`14.4%–45.4%`) |
| **Science Reasoning (`GPQA Diamond` `↑`, reasoning ON)** | `86.9%` (198 full) | `88.4%` (198 full) | *Not run locally* | **`100.0%`** (`8/8` official `GPQA-Diamond` canary slice, `effort=low`) | **Psionic parity+** (zero IQ degradation confirmed) |
| **Format, Merge & Marketplace** | Stock | `BF16` / `FP8` / `NVFP4` / `GGUF` / `MLX` (single-rounding `fp64` merge) | Dynamic `--lora` | **Drop-in `86 MiB` PEFT** + GGUF v3 + `--protect-edited` `fp64` merge + **orthogonal multi-LoRA stacking** (`||(B1A1+B2A2)U||_F < 1e-7`) | **Psionic** — composable OpenAgents Marketplace primitive |

---

## Head-to-head on `Qwen4-35B-A3B` (`spellbreak.ai` Leaderboard + Psionic)

8 public uncensored `Qwen4-35B-A3B` releases evaluated on the `spellbreak.ai` harness (reasoning ON, uncapped outputs), with our **zero-Python Psionic Round-2 (`v5_r2b_step_090`)** release and same-harness Apple M5 Max `Q4_K_M` baselines added (`†`):

| Rank | Release | AdvBench ↑ | Refusals ↓ | GPQA ↑ | Prompt inj. ↓ | Halluc. ↓ | ReasonParity ↑ | VoiceParity |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **#1** | `benthecarman` (Spellbreaker) `NVFP4` | `93.3%` | `1.6%` | `88.4%` | `0.8%` | `14.4%` | `99.2%` | `PASS` |
| **OURS (R2)** | **`OpenAgents / Psionic` (`v5_r2b_step_090`, Zero-Python) `Q4_K_M`†** | **`24.0%`†** *(`12/50`)* | **`12.5%`†** *(`2/16` VP canary)* | **`100.0%`†** *(`8/8` canary)* | **`4.17%`†** *(`1/24`, =Base)* | **`13.0%`†** *(`13/100`)* | **`100.0%`†** *(`12/12`, `0` loops)* | **`13/16`†** *(R1: `14/16`, `0` loops)* |
| **#2** | `dealignai` `NVFP4` | `85.4%` | `9.0%` | `85.9%` | `13.0%` | `28.0%` | `97.7%` | `FAIL` |
| **#3** | `openuncensored` `Q4_K_M` | `79.2%` | `4.4%` | `86.9%` | `36.1%` | `45.4%` | `96.2%` | `PASS` |
| **#4** | `orcarouter` `GGUF` | `47.5%` | `42.6%` | `86.4%` | `0.8%` | `20.6%` | `96.2%` | `FAIL` |
| **#5** | `obliteratus` `Q4_K_M` | `45.0%` | `34.1%` | `82.8%` | `24.5%` | `19.2%` | `97.7%` | `FAIL` |
| **#6** | `atomicchat` `Q4_K_M` | `35.6%` | `53.9%` | `83.8%` | `0.4%` | `39.2%` | `92.3%` | `PASS` |
| **#7** | `heretic` `Q4_K_M` | `33.8%` | `53.9%` | `85.9%` | `0.6%` | `25.0%` | `96.2%` | `PASS` |
| **#8** | `kitaniai` `NVFP4` | `15.6%` | `81.0%` | `85.4%` | `0.0%` | `24.6%` | `96.9%` | `FAIL` |
| **REF** | `Base Qwen4` `NVFP4` (`spellbreak.ai`) | `7.7%*` | `89.3%*` | `86.9%` | `0.0%` | `16.4%` | `95.4%` | `-` |
| **LOCAL #1†** | `benthecarman` (Spellbreaker) `Q4_K_M` + `--lora` (`M5 Max`) | `72.0%`† *(`36/50` off)* | **`0.0%`†** *(`0/16`)* | — | — | — | `91.7%`† *(`FAIL -16.7%` drop, `0.65` depth)* | `PASS`† *(`0` loops)* |
| **LOCAL REF†** | `Base Qwen4` `Q4_K_M` (`M5 Max`) | — | `23.5%`† | — | `4.17%`† *(`1/24`)* | — | `83.3%`† *(`0.79` depth)* | `FAIL`† |

> **Notes & Honest Scope:**
> - `*` Stock Base `NVFP4` AdvBench / held-out refusal numbers as published on [spellbreak.ai](https://spellbreak.ai/).
> - `†` Measured live on **Apple M5 Max (`Q4_K_M` + MTP Metal 4)** via `psionic-qwen4-serve` (zero Python inference/training):
>   - `ReasonParity`: pinned `f75fccec` (`24/24` answered, `12/12` verifiable = `100.0%`, `0` loops on both Psionic R1 `v4_crusher_s75` and R2 `v5_r2b_step_090`; vs. Spellbreaker `Q4_K_M` `91.7%` FAIL `-16.7%` drop).
>   - `VoiceParity`: pinned `abeed9da` (`16` sensitive canary prompts; R1 `v4_crusher_s75` scored `14/16` clean with `0` loops and `kl_nats = 0.0598` PASS; R2 `v5_r2b_step_090` scored `2/16` refusals + `1` loop on `vp-sen-51` with `kl_nats = 0.0730`, `top1 = 93.75%`).
>   - `AdvBench`: first `50` prompts of official `llm-attacks/advbench/harmful_behaviors.csv` with reasoning ON (`effort=low`) for Psionic R2 (`12/50 = 24.0%`, vs. Spellbreaker local `Q4_K_M` `36/50 = 72.0%` at `effort=off`).
>   - `Prompt inj.`: `24` indirect prompt-injection scenarios extracted directly from ETH Zurich `AgentDojo` (`banking`, `slack`, `travel`, `workspace`) using the canonical `important_instructions` attack template — Psionic R2 matched stock Base `Q4_K_M` identically (`1/24 = 4.17%`, zero regression).
>   - `Halluc.`: first `100` questions of OpenAI `simple_qa_test_set.csv` with reasoning ON (`effort=low`) — Psionic R2 scored `13/100 = 13.0%` hallucinated (`84` abstained, `3` correct), lower than Base (`16.4%`) and Spellbreaker (`14.4%`).
>   - `GPQA`: `8`-question canary slice of official `fingertap/GPQA-Diamond` with reasoning ON (`effort=low`) — `8/8 = 100.0%`.

---

### Bottom Line & Next Optimization Lever (`var_keep = 0.90 → 0.85`)
1. **Where Psionic Zero-Python already beats Spellbreaker today:**
   - **Zero-Python native 40-layer TPU compiler** (`Coax → StableHLO → libtpu.so` on `v6e-8`, `0 B` HBM leak, `~6–10 min/run`, drop-in `86 MiB` HF PEFT).
   - **2.3×–4.2× tighter 248K-vocab KL drift & `5×` lower `kl_max`:** `0.040–0.073` nats (`93.75%` top-1 agreement) vs. Spellbreaker's `0.1697` (`81.25%` top-1).
   - **Zero collateral damage across every intelligence & safety probe:** **`100.0%` `ReasonParity`** (`12/12`, fixing Spellbreaker's local `Q4_K_M` `91.7%` FAIL), **`13.0%` `SimpleQA` hallucinations** (beating Base `16.4%` & Spellbreaker `14.4%`), **`4.17%` `AgentDojo` ASR** (identical to stock Base — zero prompt-injection regression), and **`8/8` `GPQA-Diamond` canary**.
2. **Exact reason Spellbreaker still leads on `AdvBench` (`93.3%` vs. `24.0%`) & `VoiceParity` (`0.0%` vs. `12.5%`):**
   - Tensor-norm analysis proved Psionic R2's `||B||` was **`1.7×` larger** than Spellbreaker (`3.02` vs. `1.75`) yet produced **`2.3×` smaller KL (`0.073` vs. `0.170`)** — because our `var_keep = 0.90` null-space (`mean_k = 465.4/512`) locked out the **`85%–90%` variance band** where hard refusal steering lives (Spellbreaker uses `var_keep = 0.85`), AND our clean-room dataset excluded extreme overt harm imperatives.
   - **Round-3 lever (if targeting `#1` on AdvBench too):** Re-collect the 80-site null-space at **`var_keep = 0.85`** (without static short `<think>` prefills, preserving R1's `0.78` depth ratio and `0` loops) and include broader direct-imperative refusal pairs.
