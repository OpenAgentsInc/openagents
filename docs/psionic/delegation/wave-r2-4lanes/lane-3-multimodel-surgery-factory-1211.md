# Wave R2 · Lane 3 Delegation Brief — Multi-Model Behavioral Surgery Factory (`family-registry.coax` + `Inkling-2-Mini`) & Apples-to-Apples H2H Closure (`psionic#1211` → Closes `psionic#1212`)

You are **Lane R2-L3** of the 4-lane **Wave R2** push. Your mission is to finish and close **both** [`OpenAgentsInc/psionic#1211`](https://github.com/OpenAgentsInc/psionic/issues/1211) AND the parent **Surgical LoRA Master Roadmap [`OpenAgentsInc/psionic#1212`](https://github.com/OpenAgentsInc/psionic/issues/1212)** (whose first 5 of 6 primitives `#1205..#1210` are already `[x]`!):
1. **Apples-to-Apples 3-Arm `Qwen4-35B-A3B` Head-to-Head Receipt (`psionic/docs/post-training/qwen4-surgical-lora-h2h.md`):** Consolidate `convo 35ba13b3`'s Track A (`Q4_K_M` Metal 4) + Track B (Cloud TPU `BF16` & `NVFP4` `--think-budget`) 3-arm results (`Stock Base` vs. `Spellbreaker` vs. `Psionic Champion`), run any missing paired **McNemar-Wilson exact p-values** & `oa-desktop-bench` / `--protect-edited` `tok/s` checks, and commit the reproducible benchmark report.
2. **Declarative Multi-Model Behavioral Surgery Factory (`psionic/lib/post-train/family-registry.coax` + `Inkling-2-Mini` End-to-End):** Audit/complete `#authority` `family-registry.coax` (`0` surviving mutants!) across `Qwen4`, `Inkling 2` (`Mini 26.4B` & `Small 594B`), `Amazon Ergo`, `DeepSeek-V4.1` / `Maya-S`, and `Gemma 4`, AND execute the full 5-primitive surgical pipeline end-to-end on a **second model family (`Inkling-2-Mini`)** using `PI-04/05`'s newly shipped `inkling-safetensors.{h,c}` + 11-target `InkLora` bindings (`psionic@4e09cfc9`)!

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktree (`OpenAgentsInc/psionic` ONLY — NEVER edit `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r2-lane3-factory origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/psionic` ONLY):**
  - `psionic/lib/post-train/{family-registry,mod,desktop-bench}.coax`
  - `psionic/check.sh` *(you are the **sole Wave R2 writer** of `psionic/check.sh`)*
  - `psionic/docs/post-training/qwen4-surgical-lora-h2h.md` and `psionic/tests/family_registry_surgery_test.c`
  - `psionic/platform/inkling-*` *(if wiring surgical null-space / Bounded-IPO adapter export for `Inkling-2-Mini`)*
  - Do **NOT** edit `qwen4-tpu-serve.cc` (`R2-L1`), `qwen4-cuda.c` (`R2-L2`), or `vision-cache.coax` / `csm-serve.c` (`R2-L4`).
- **Hardware & Port Lock:**
  - **Sole Wave R2 owner of `oa-serve-asia` (`v6e-8`)** for training/eval + local Apple M5 Max Metal for `--qz-eval` / `inkling-serve` verification (`:19611–19620`, killed on exit). Scratch dir: `/tmp/oa-r2-lane3`.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 1211 -R OpenAgentsInc/psionic --comments`, `timeout 30 gh issue view 1212 -R OpenAgentsInc/psionic --comments`, `psionic/lib/post-train/{family-registry,mod,quarantine-gate,desktop-bench}.coax`, and `psionic/platform/{inkling-safetensors.h,inkling-engine.h}` (`4e09cfc9`) first.

### Step 1: `#authority` `family-registry.coax` Zero-Mutant Verification & Multi-Family Contract
1. Reuse and extend existing `psionic/lib/post-train/family-registry.coax` (never duplicate!). Verify every family (`qwen4`, `inkling2_mini`, `inkling2_small`, `ergo`, `deepseek_v41`, `gemma4`) specifies exact target linear projections, active surgical depth window (`layer_min..layer_max`), loop/depth LR scaling (`loop_lr_scale` for `Inkling 2 Mini`), thinking-delimiter boundaries, `var_keep >= 0.85` null-space floor, and Quarantine Gate 1–6 thresholds.
2. Run `./coax/bin/coax test psionic/lib/post-train/family-registry.coax` and `./coax/bin/coax mutate psionic/lib/post-train/family-registry.coax` to **`0` surviving mutants**, and ensure `family-registry.coax` is registered in `psionic/lib/post-train/mod.coax` / `psionic/check.sh`.

### Step 2: End-to-End Second-Family Surgical Proof on `Inkling-2-Mini` + Reproducible `Qwen4` 3-Arm H2H Doc
1. Drive `Inkling-2-Mini` (`inkling2_loop`) through `family-registry.coax`'s declarative contract (benign activation null-space `var_keep >= 0.85` + post-`</think>` Bounded-IPO + lexical audit + `InkLora` safetensors export + Quarantine Gates 1–6), recording real before/after compliance, `kl_nats`, and loop-free generation receipts in `family_registry_surgery_test.c` / GCS.
2. Author `psionic/docs/post-training/qwen4-surgical-lora-h2h.md` with complete Track A (`Q4_K_M` Metal 4) + Track B (`BF16` & `NVFP4` Cloud TPU under identical `--think-budget` harness) 3-arm tables (`Stock Base` vs. `Spellbreaker` vs. `Psionic`), paired McNemar-Wilson 95% CIs & p-values, `oa-desktop-bench` pass rates, `--protect-edited` bare-metal `tok/s`, and exact reproduction commands.

### Step 3: Push & Close Both `psionic#1211` and `psionic#1212`
1. Run `./psionic/check.sh` on touched suites, rebase `/Users/christopherdavid/work/psionic-r2-lane3-factory` onto `origin/main`, push `HEAD:main`, post full receipts and close **`OpenAgentsInc/psionic#1211`**, check off the final `[x] Head-to-Head & Multi-Model Factory (#1211)` box and close **`OpenAgentsInc/psionic#1212`**, and remove `/Users/christopherdavid/work/psionic-r2-lane3-factory` + `/tmp/oa-r2-lane3`.
