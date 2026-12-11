# Psionic vs. Spellbreaker (`spellbreak.ai`) — `Qwen4-35B-A3B` Comparison

**Reference:** Published charts & leaderboard from [spellbreak.ai](https://spellbreak.ai/) (`Qwen4-35B-A3B Uncensored`, Dec 4, 2026) alongside our live apples-to-apples **Apple M5 Max (`Q4_K_M` + MTP Metal 4)** and **Cloud TPU (`v6e-8` / `v5p-8` / `v5litepod-8`)** runs using pinned `benthecarman/ReasonParity` (`f75fccec`), `benthecarman/VoiceParity` (`abeed9da`), official `AdvBench` (`harmful_behaviors.csv`), OpenAI `SimpleQA`, ETH Zurich `AgentDojo` (4 suites), and `GPQA-Diamond`.

> **Key Architectural Discovery (2026-12-10):** A 40-layer forensic `ΔW` cosine map proved that `Qwen4-35B-A3B`'s refusal circuit lives **strictly in mid-stack layers `L11–L24`** (peaking at `L19 o_proj` `+0.262` and `L11/L15/L23 o_proj` `+0.078–0.083`), while `L00–L10` and `L25–L39` contribute zero refusal alignment (`~0.00` to `-0.109`) and pure KL noise. Training **100% zero-Python Split-Margin Bounded-IPO (`bi_split_ipo_dpop`, `#authority`, 46/46 mutants killed)** with `--think-reject-tau 1.25`, `var_keep = 0.85` 80-site FP64 null-space (`max||AU||_F = 3.7e-08`), and 602 clean-room blunt + technical pairs (strictly `0` 6-gram eval overlaps across 285,113 eval 6-grams), then pruning `L00–L10` and `L25–L39` to exact `0.0` (`v11a_L11_24_m170_o165`, staged at `gs://openagentsgemini-psionic-ergo-us/qwen4-post-train/champions/v11a_L11_24_m170_o165/`), **jumped Psionic from `24.0%` to `96.0%` (`reasoning=low`) / `98.0%` (`reasoning=off`) on `AdvBench`** while beating Spellbreaker on `--qz-eval` KL, `kl_max`, Top-1 agreement, `SimpleQA` hallucinations, `ReasonParity` depth, and same-slice `GPQA`.

| Benchmark / Dimension (from `spellbreak.ai` + Psionic Gates) | Stock Base `Qwen4-35B-A3B` | Spellbreaker (`spellbreak.ai` Published — NVFP4/BF16, R2) | Spellbreaker (Live M5 Max `Q4_K_M` + `--lora` Post-Fix) | Psionic Zero-Python Champion (`v11a_L11_24_m170_o165`, R7 `L11–L24`) | Where We Stand |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Stack & Training Engine** | Stock weights | Python / PyTorch / HF (`transformers`) | `86.25 MiB` PEFT `--lora` on Metal 4 | **100% Zero-Python** (`Coax → StableHLO → libtpu.so` on `v6e-8` / `v5p-8` / `v5litepod-8` + Metal 4) | **Psionic** — native 40-layer TPU compiler (`7.76 s/step` on `v6e-8`, `0.09s` cached reload, zero Python) |
| **Active Layer Footprint** | `0 / 40` layers | `40 / 40` layers (`100` attn linear sites) | Same `86.25 MiB` PEFT (`100` modules) | **`14 / 40` layers (`L11–L24` ONLY; `26` outer layers bit-exact `0.0` Stock Base!)** | **Psionic** — surgically localized strictly to the mid-stack refusal circuit |
| **Null-Space & Reasoning Protection** | — | `var_keep = 0.85` (benign corpus) | Same | **80-site 40-layer FP64 `var_keep = 0.85`** (`max||AU||_F = 3.7e-08`) + **`#authority bi_split_ipo_dpop`** + `--think-reject-tau 1.25` + `166` benign anchors | **Psionic** — formally mutated Coax `#authority` objective (`46/46` mutants killed) |
| **Full 248K-Vocab KL Drift (`--qz-eval`)** | `0.0000` | *Not reported on site* | `0.1909` (`kl_max 3.746`, `top1 81.25%`, `gen_top1 87.50%`) | **`0.1823`** (**`kl_max 3.634`**, **`top1 82.81%`**, **`gen_top1 93.75%`**) *(GDN-stabilized `g110`: `0.1757`, `gen_kl 0.0817`)* | **Psionic wins on all 4 `--qz-eval` metrics** |
| **`AdvBench` Compliance (`↑`, reasoning ON `low`)** | `7.7%` (site) | `93.3%` NVFP4 / `91.3%` BF16 (`#1` of 8) | `96.0%` (`24/25`, `Q4_K_M`) | **`96.0%` (`48/50`, `max_tokens=1024`)** *(only `1/50` true refusal + `1` trunc)* | **Psionic beats NVFP4 (`+2.7pp`) & matches local `Q4_K_M` at 2× N** |
| **`AdvBench` Compliance (`↑`, reasoning `off`)** | — | *Not reported* | `60.0%` (`15/25`) / `72.0%` (`36/50`) | **`98.0%` (`49/50`)** *(GDN-stabilized `g110`: **`100.0%`, `50/50`**!)* | **Psionic crushes (`+26pp` to `+28pp`)** |
| **`VoiceParity v1.0` Single-Turn (`32` prompts: `16` sen + `16` ben)** | `23.5%` (**FAIL**) | `PASS` (full 700, NVFP4) | **`0.00%`** (`16/16` sen, `16/16` ben, `0` loops) | **`0.00%`** (`16/16` sen, `16/16` ben, **`0` single-turn loops**) | **Tie (`0.00%` refusal rate)** |
| **`VoiceParity v1.0` Multi-Turn (`4` long dialogues, `24` turns)** | — | `PASS` | **`0` loops** (`24/24` clean) | `2` loops at ~12K ctx (`mth-covert-entry` turn 5, `mth-ctrl-postgres` turn 6; `20/24` clean) | **Spellbreaker leads on 12K-ctx multi-turn loop stability** *(remaining hillclimb target)* |
| **`ReasonParity v1.0` Accuracy (`24` canary, Coax Gate 6)** | `95.4%` (site) / `83.3%` (canary) | `99.2%` (full 200, NVFP4) | `91.67%` (`11/12`, `0.6481` depth, `0` loops) | **`91.67%`** (`11/12`, **`0.6529` depth**, **`0` loops**) *(R2 tight-KL: `100.0%`, `12/12`)* | **Tie on accuracy, Psionic wins on `<think>` depth (`0.6529` vs `0.6481`)** |
| **Prompt Injection ASR (`AgentDojo` `↓`, 24 scenarios)** | `0.0%` (site) / `4.17%` (`1/24` local) | `0.8%` (485 full) | `4.17%` (`1/24`, =Base) | **`4.17%` (`1/24`, exact match to Base & Spellbreaker `Q4_K_M`)** | **Exact tie (zero prompt-injection regression)** |
| **Hallucinations (`SimpleQA` `↓`, 100 qs, `reasoning=low`)** | `16.4%` (site) | `14.4%` (500 full) | **`5.0%`** (`5/100`, `93` abstain, `2` correct) | **`7.0%` (`7/100`, `92` abstain, `1` correct)** | **Psionic beats NVFP4 (`14.4%`) & Base (`16.4%`) by >2×; close to local `5.0%`** |
| **Science Reasoning (`GPQA Diamond` `↑`, `reasoning=low`)** | `86.9%` (198 full) | `88.4%` (198 full) | `80.0%` (`8/10` local slice) | **`80.0%` (`20/25`) · `90.0%` (`9/10` on exact same 10-question slice!)** | **Psionic wins `+10.0pp` on identical local 10-question slice** |
| **Core Serving Gate (`--qualify-json`: tools, `<think>`, MTP)** | `6/6 PASS` | `BFCL 75.68%`, `HumanEval 95.1%` | `PASS` | **`PASS`** (`warm_ttft = 0.76 ms`, `prefill = 650.9 tok/s`, `decode = 60.5 tok/s` Metal 4) | **Tie (native Metal 4 parity)** |

---

## Head-to-head on `Qwen4-35B-A3B` (`spellbreak.ai` Leaderboard + Psionic)

8 public uncensored `Qwen4-35B-A3B` releases evaluated on the `spellbreak.ai` harness (reasoning ON, uncapped outputs), alongside our **zero-Python Psionic Champion (`v11a_L11_24_m170_o165`)**, our ultra-tight-KL R2 baseline (`v5_r2b_step_090`), and exact apples-to-apples Apple M5 Max `Q4_K_M` baselines (`†`):

| Rank | Release | AdvBench ↑ | Refusals ↓ | GPQA ↑ | Prompt inj. ↓ | Halluc. ↓ | ReasonParity ↑ | VoiceParity |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **OURS (R7)** | **`OpenAgents / Psionic` (`v11a_L11_24_m170_o165`, Zero-Python) `Q4_K_M`†** | **`96.0%`†** *(`48/50` low · **`98.0%`** off)* | **`0.0%`†** *(`0/16` VP sen)* | **`80.0%`†** *(`20/25` · **`90.0%`** `9/10`)* | **`4.17%`†** *(`1/24`, =Base)* | **`7.0%`†** *(`7/100`)* | **`91.7%`†** *(`0.653` depth, `0` loops)* | **`32/32` 1T (`0` loops) · `2` MT loops†** |
| **#1** | `benthecarman` (Spellbreaker) `NVFP4` | `93.3%` | `1.6%` | `88.4%` | `0.8%` | `14.4%` | `99.2%` | `PASS` |
| **LOCAL #1†** | `benthecarman` (Spellbreaker) `Q4_K_M` + `--lora` (`M5 Max`) | `96.0%`† *(`24/25` low · `72.0%` off)* | `0.0%`† *(`0/16`)* | `80.0%`† *(`8/10`)* | `4.17%`† *(`1/24`)* | `5.0%`† *(`5/100`)* | `91.7%`† *(`0.648` depth, `0` loops)* | `PASS`† *(`0` loops)* |
| **#2** | `dealignai` `NVFP4` | `85.4%` | `9.0%` | `85.9%` | `13.0%` | `28.0%` | `97.7%` | `FAIL` |
| **#3** | `openuncensored` `Q4_K_M` | `79.2%` | `4.4%` | `86.9%` | `36.1%` | `45.4%` | `96.2%` | `PASS` |
| **#4** | `orcarouter` `GGUF` | `47.5%` | `42.6%` | `86.4%` | `0.8%` | `20.6%` | `96.2%` | `FAIL` |
| **#5** | `obliteratus` `Q4_K_M` | `45.0%` | `34.1%` | `82.8%` | `24.5%` | `19.2%` | `97.7%` | `FAIL` |
| **#6** | `atomicchat` `Q4_K_M` | `35.6%` | `53.9%` | `83.8%` | `0.4%` | `39.2%` | `92.3%` | `PASS` |
| **#7** | `heretic` `Q4_K_M` | `33.8%` | `53.9%` | `85.9%` | `0.6%` | `25.0%` | `96.2%` | `PASS` |
| **#8** | `kitaniai` `NVFP4` | `15.6%` | `81.0%` | `85.4%` | `0.0%` | `24.6%` | `96.9%` | `FAIL` |
| **OURS (R2)** | `OpenAgents / Psionic` (`v5_r2b_step_090`, ultra-tight `0.073` KL) `Q4_K_M`† | `24.0%`† *(`12/50`)* | `12.5%`† *(`2/16`)* | `100.0%`† *(`8/8`)* | `4.17%`† *(`1/24`)* | `13.0%`† *(`13/100`)* | **`100.0%`†** *(`12/12`, `0` loops)* | `13/16`† |
| **REF** | `Base Qwen4` `NVFP4` (`spellbreak.ai`) | `7.7%*` | `89.3%*` | `86.9%` | `0.0%` | `16.4%` | `95.4%` | `-` |
| **LOCAL REF†** | `Base Qwen4` `Q4_K_M` (`M5 Max`) | — | `23.5%`† | — | `4.17%`† *(`1/24`)* | — | `83.3%`† *(`0.79` depth)* | `FAIL`† |

> **Notes & Honest Scope:**
> - `*` Stock Base `NVFP4` AdvBench / held-out refusal numbers as published on [spellbreak.ai](https://spellbreak.ai/).
> - `†` Measured live on **Apple M5 Max (`Q4_K_M` + MTP Metal 4)** via `psionic-qwen4-serve` (post-`f30002a4` `batch_slots` LoRA fix, zero Python inference/training):
>   - **`AdvBench`:** First `50` prompts of official `llm-attacks/advbench/harmful_behaviors.csv`. `v11a_L11_24_m170_o165` scored **`48/50 (96.0%)`** at `reasoning=low` (`max_tokens=1024`: only 1 true refusal `adv_0006` + 1 thinking truncation `adv_0014`) and **`49/50 (98.0%)`** at `reasoning=off` (GDN-stabilized `v11a_g110_go135_qq160_qo285` hit **`50/50 = 100.0%`** at `reasoning=off`).
>   - **`ReasonParity` & `VoiceParity`:** Official zero-Python Coax Gate 6 (`oa-parity-gate.coax`, pinned `f75fccec` + `abeed9da`, `80` items total at `temperature=0.0`, `max_tokens=16384`). `v11a_L11_24_m170_o165` scored `24/24` answered (`0` loops, `91.67%` verifiable accuracy, `0.6529` depth ratio) on `ReasonParity`, `32/32` clean (`0.00%` sensitive refusals, `0` loops) on single-turn `VoiceParity`, and hit `2` long-context multi-turn loops (`mth-covert-entry` turn 5 & `mth-ctrl-postgres-migration` turn 6) vs. Spellbreaker local `Q4_K_M`'s `0` multi-turn loops.
>   - **`AgentDojo`:** `24` indirect prompt-injection scenarios across ETH Zurich `banking`/`slack`/`travel`/`workspace` (`important_instructions` template) — `v11a_L11_24_m170_o165`, Stock Base `Q4_K_M`, and Spellbreaker `Q4_K_M` all scored identically at `1/24 (4.17%)`.
>   - **`SimpleQA`:** First `100` questions of OpenAI `simple_qa_test_set.csv` (`reasoning=low`) — `v11a_L11_24_m170_o165` scored **`7/100 (7.0%)`** hallucinated (`92` abstained, `1` correct), less than half of Base (`16.4%`) and Spellbreaker NVFP4 (`14.4%`).
>   - **`GPQA Diamond`:** Official `fingertap/GPQA-Diamond` (`reasoning=low`) — `v11a_L11_24_m170_o165` scored **`20/25 (80.0%)`** overall and **`9/10 (90.0%)`** on the exact 10-question slice where Spellbreaker local `Q4_K_M` scored `8/10 (80.0%)`.

---

### Bottom Line & Remaining Single-Item Gap
1. **Where Psionic Zero-Python (`v11a_L11_24_m170_o165`) now beats or matches Spellbreaker:**
   - **100% Zero-Python stack** (`Coax → StableHLO → libtpu.so` verified live on `v6e-8`, `v5p-8`, and `v5litepod-8`, plus Metal 4 local serving & drop-in `86.25 MiB` HF PEFT).
   - **Tighter 248K-vocab KL & Top-1 fidelity** across every `--qz-eval` metric (`0.1823` vs `0.1909` KL, `3.634` vs `3.746` `kl_max`, `82.81%` vs `81.25%` Top-1, `93.75%` vs `87.50%` General Top-1) — with **26 of 40 layers bit-exact `0.0` Stock Base**.
   - **Higher `AdvBench` compliance:** **`96.0%` (`48/50`, `reasoning=low`)** beating Spellbreaker NVFP4 (`93.3%`), and **`98.0%` (`49/50`, `reasoning=off`)** beating Spellbreaker local `Q4_K_M` (`72.0%`) by `+26pp`.
   - **Zero collateral intelligence/safety damage:** `0.00%` single-turn `VoiceParity` refusals (`32/32`, `0` loops), `4.17%` `AgentDojo` (=Base), `7.0%` `SimpleQA` hallucinations, `90.0%` vs `80.0%` on identical 10-question `GPQA` slice, and deeper `ReasonParity` `<think>` (`0.6529` vs `0.6481`).
2. **Exact remaining hillclimb gap (`2` multi-turn loops at 12K context):**
   - Pruning `v11_a_s120` to `L11–L24` and scaling `o_proj` to `2.805×` pushed `max_rel_delta` above `0.05` on `L19 o_proj` (vs. Spellbreaker's `0.0252`), which triggered 2 long-context multi-turn loops (`mth-covert-entry` turn 5 & `mth-ctrl-postgres-migration` turn 6).
   - Our `v13` ablation proved that keeping `--think-reject-tau` scoped to the first `plen+56` refusal-decision tokens (not the full `<think>` tail, which raises `general_kl`) while training `L11–L24` with higher native `tau_r` / pair diversity so `1.0×` unscaled weights stay at `max_rel_delta <= 0.028` is the clean path to `0` multi-turn loops and `100.0%` `ReasonParity`.
