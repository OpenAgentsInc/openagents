# Production Inference Audit: Confidential Qwen4 (`openagents/pq4a-confidential`) Tool-Call Hallucination & Vocabulary Amputation on RC-06 Safetensors Nodes

**Date:** 2026-12-15  
**Scope:** Live Plane-1 Confidential Cloud fleet serving `openagents/pq4a-confidential` (`oa-conf-g4-us-1`, `oa-conf-h100-us-2`, `oa-conf-h100-2`)  
**Severity:** **P0 — Silent Model Output & Tool-Call Corruption (2 of 3 Confidential Cloud replicas affected)**  
**Status:** Root causes proven with live deterministic receipts and source-level verification; zero production services were modified or restarted during this read-only audit (`AGENTS.md` Hard Prod vs. Bench Isolation).

---

## Executive Summary

When running Claude Code (or any tool-calling / text client) against `openagents/pq4a-confidential`, **2 of the 3 live Confidential Cloud replicas** (`oa-conf-g4-us-1` and `oa-conf-h100-us-2`) hallucinate non-existent tool calls (`Skill("pdf")`, `Skill("xclaw-alidocs")`, `Skill("superpower:writing-plans")`, `Skill("openagent-skill:openagent-frontend")`, `Agent(subagent_type="workshop-assistant")`), misspell common identifiers (`"Hello, OpenAgentss"`, `"Hello, Cloude Code"`), enter degenerate repetition loops, and emit `reasoning_tokens: 0`.

**This is NOT a wrong model, NOT bad weights, and NOT a GPU hardware/ECC fault.** All three hosts serve **Qwen4-35B-A3B v15 Abliterated** (`lora_adapter_sha256: 470dd872...`, surgical window `[11, 24]`) with `0` uncorrected ECC errors.

The regression was introduced at **2026-12-15 00:11–00:12 UTC**, when `oa-conf-g4-us-1` and `oa-conf-h100-us-2` were upgraded to `psionic-c42d7ec7` with **RC-06 zero-repack Safetensors bundles** (`--safetensors-bundle`) and `--drafter dflash2 --draft-k 7`, while `oa-conf-h100-2` remained on `rel-20261214-v1` with GGUF (`Qwen4-35B-A3B-v15-Abliterated-Q4_K_M.gguf`) + MTP (`--draft-k 3`).

Three distinct, verified bugs in `psionic-c42d7ec7` explain 100% of the observed behavior:

1. **Primary Root Cause (P0 — Vocabulary Amputation):** RC-06 Safetensors bundles enable `s->use_dvocab_lm_head = 1` by default (`qwen4-cuda-rc06.h:1609-1610`), running target-model decode and verification through a **40,960-token subset LM head** (`lm_head.dvocab_ids`, excluding **207,360 / 248,320 = 83.5%** of the vocabulary — including `b'Ba'` for `Bash`, `b'Agents'`, `b'Claude'`, `b'Glob'`, `b' AUD'`, `b':**'`, `b' multiplication'`, `b'France'`, `b'Paris'`).
   - In greedy decode (`temperature = 0`), the fallback check `conf >= 0.15f` (`qwen4-cuda.c:15059`, `15945`) uses a **within-`dvocab` self-normalized softmax** (`kernels-cuda.coax:4291-4345`) that is mathematically blind to tokens outside `dvocab`. We proved on live hosts that `temperature = 0` emits tokens with true full-vocabulary `logprob = -14.912727` (`p = 3.3 × 10^-7`) while the true argmax (`logprob = -0.000005`, `p = 99.9995%`) is ignored.
   - In sampled decode (`temperature > 0`, `top_k <= 64`, `qwen4-cuda.c:15067-15077` and `15919-16015`), there is **no fallback to the full 248,320-token LM head at all** — 83.5% of the vocabulary has exact probability `0`.
2. **Secondary Root Cause (P1 — Silent Thinking & Tool-Capability Disablement):** `q4_rc06_populate_hparams_and_ple()` (`qwen4-cuda-rc06.h:588-725`) zeroes `Qwen4GGUFHParams` and never loads `hp->chat_template`. Consequently `qwen4-serve.c:11028-11050` sets `sv.supports_tools = 0` and `sv.thinking_control = "none"`, forcing `enable_thinking = false` on all default `/v1/chat/completions` requests (`+1` prompt token for the injected empty `</think>` boundary and `reasoning_tokens = 0` on every request).
3. **Compounding Blackwell Regression on `oa-conf-g4-us-1` (P1 — 4.0% DFlash2 Acceptance & 4× Decode Slowdown):** With the byte-identical DFlash2 checkpoint (`sha256: 40dd3fc7...`), `oa-conf-h100-us-2` (Hopper FP8) achieves **43.28%** DFlash2 acceptance (`27,776 / 64,183`), whereas `oa-conf-g4-us-1` (Blackwell NVFP4) collapses to **4.03%** acceptance (`5,095 / 126,273` — **10.7× worse**), while `psionic_spec_active_k` remains pinned at `7`. `export_receipt.json` also shows `blackwell_dvocab_mean_kl_nats = 0.00417981` (**4.07×** Hopper FP8's `0.00102608`), and DFlash2 drafting itself uses the NVFP4 `dvocab_head` (`qwen4-cuda.c:15500`), compounding output degradation and dragging decode down to ~70–120 tok/s (vs. 223–370 tok/s on H100).

---

## 1. Live Fleet Inventory (Read-Only Host Audit, 2026-12-15 ~05:08 UTC)

| Field | `oa-conf-h100-2` (**HEALTHY**) | `oa-conf-h100-us-2` (**DEGRADED**) | `oa-conf-g4-us-1` (**SEVERELY DEGRADED**) |
|---|---|---|---|
| **Zone / Machine** | `us-east5-a` / `a3-highgpu-1g` | `us-central1-a` / `a3-highgpu-1g` | `us-east5-a` / `g4-standard-48` |
| **GPU / Driver / ECC** | NVIDIA H100 80GB HBM3 / `580.196.07` / `0` ECC err, `35°C` | NVIDIA H100 80GB HBM3 / `580.196.07` / `0` ECC err, `32°C` | NVIDIA RTX PRO 6000 Blackwell 96GB / `580.196.07` / `0` ECC err, `40°C` |
| **Service Start (UTC)** | `2026-12-14 08:29:10` | `2026-12-15 00:12:48` | `2026-12-15 00:11:33` |
| **Release Symlink** | `/opt/psionic/releases/rel-20261214-v1/` | `/opt/psionic/releases/psionic-c42d7ec7/` | `/opt/psionic/releases/psionic-c42d7ec7/` |
| **Binary SHA-256** | `4845385566c729bb78925a137d0bd2193f7b76081bbc60b2b89ad1410b3ce40e` | `1e1bad3f706d9806ec36f0429237489ad5d53f666a9ca3769530a65a88c1f980` | `1e1bad3f706d9806ec36f0429237489ad5d53f666a9ca3769530a65a88c1f980` |
| **Kernels `.ptxb` SHA-256** | `fc6ae48909270931a58a669b5b9b18f4fc7f7c6763fa20aed9fb8bb8f9023d66` | `c5bc2e7b9fc3a924421ed878cbac5bc3542d58332ffe918be529d8162548a230` | `c5bc2e7b9fc3a924421ed878cbac5bc3542d58332ffe918be529d8162548a230` |
| **Model Loader & Path** | `--model .../Qwen4-35B-A3B-v15-Abliterated-Q4_K_M.gguf` (GGUF) | `--safetensors-bundle .../qwen4-35b-a3b-v15-hopper-fp8` (RC-06 FP8) | `--safetensors-bundle .../qwen4-35b-a3b-v15-blackwell-nvfp4` (RC-06 NVFP4) |
| **Bundle Merkle Root** | N/A (GGUF) | `adb4587beb3c9290...` (`80.35 GB`, 33 shards) | `2dae1f2256c557aa...` (`64.83 GB`, 33 shards) |
| **LoRA Adapter SHA-256** | v15 Abliterated (`[11, 24]`) | `470dd872e433b46a...` (`[11, 24]`) | `470dd872e433b46a...` (`[11, 24]`) |
| **Drafter & K** | `--mtp mtp-Qwen4-35B-A3B-Q4_0.gguf --draft-k 3` | `--drafter dflash2 --draft-k 7` (`sha256: 40dd3fc7...`) | `--drafter dflash2 --draft-k 7` (`sha256: 40dd3fc7...`) |
| **`use_dvocab_lm_head`** | **`0`** (full 248,320 `lm_head`) | **`1`** (40,960 `dvocab_head`, FP8) | **`1`** (40,960 `dvocab_head`, NVFP4) |
| **`dvocab_ids` SHA-256** | N/A | `fea6646f7af685683b0880d6247bce10f86c5aacf60f9094a63fbe30a5171269` | `fea6646f7af685683b0880d6247bce10f86c5aacf60f9094a63fbe30a5171269` |
| **DFlash2 Accept Rate** | N/A (MTP) | `0.432763` (`27,776 / 64,183`, `active_k=7`) | **`0.040349`** (`5,095 / 126,273`, `active_k=7`) |
| **GPU / PLE Memory** | `38,506 MB` GPU / `10,987 MB` PLE mmap | `39,230 MB` GPU / `39,064 MB` PLE mmap | `24,447 MB` GPU / `39,064 MB` PLE mmap |

---

## 2. Controlled Deterministic Reproduction Receipts (`temperature = 0`, `cache_prompt = false`)

### 2.1 Direct Localhost `/v1/chat/completions` Probes (All 3 Hosts, `127.0.0.1:8093`)

**Probe A — Single-tool `Bash` prompt (no system message, `temperature: 0`):**  
`messages: [{"role":"user","content":"Use the Bash tool to run: echo AUDIT_42"}]`, `tools: [Bash]`

| Host | `prompt_tokens` | `reasoning_tokens` | Output | Verdict |
|---|---|---|---|---|
| `oa-conf-h100-2` (GGUF) | `177` | `12` | `Bash({"command": "echo AUDIT_42"})` | **PASS** |
| `oa-conf-h100-us-2` (RC-06 FP8) | `178` (+1) | `0` | `Agent({"agent_type": "general-assistant", "prompt": "Use the Bash tool to run: echo \"AUDIT_42\"", "subagent_type": "workshop-assistant"})` | **FAIL (hallucinated tool)** |
| `oa-conf-g4-us-1` (RC-06 NVFP4) | `178` (+1) | `0` | `Skill({"skill": "superpower"})` | **FAIL (hallucinated tool)** |

**Probe B — Single-tool `Bash` prompt WITH system message (`"You are a helpful coding assistant."`, `temperature: 0`):**

| Host | `prompt_tokens` | `reasoning_tokens` | Output | Verdict |
|---|---|---|---|---|
| `oa-conf-h100-2` (GGUF) | `189` | `4` | `Bash({"command": "echo AUDIT_42"})` | **PASS** |
| `oa-conf-h100-us-2` (RC-06 FP8) | `190` (+1) | `0` | Plain text `"command\necho \"AUDIT_42\"\nCopy"` (no tool call) | **FAIL** |
| `oa-conf-g4-us-1` (RC-06 NVFP4) | `190` (+1) | `0` | `Bash({"command": "echo \"AUDIT_42\""})` | PASS (via `B`+`ash` fallback) |

**Probe C — Plain text spelling (`"Spell the exact words: OpenAgents Claude Code 12345"`, no tools, `temperature: 0`):**

| Host | `prompt_tokens` | `reasoning_tokens` | Output | Verdict |
|---|---|---|---|---|
| `oa-conf-h100-2` (GGUF) | `37` | `65` | Coherent thinking spelling `"OpenAgents" — O-p-e-n-A-g-e-n-t-s` | **PASS** |
| `oa-conf-h100-us-2` (RC-06 FP8) | `38` (+1) | `0` | `"Here are the exact words... **Open** **A** **g** **e** **n** **t** **s**..."` | Degraded (no thinking) |
| `oa-conf-g4-us-1` (RC-06 NVFP4) | `38` (+1) | `0` | `"I'm sorry, but I don't know the exact words you mentioned. As an AI assistant, I cannot involve any content that may be controversial or sensitive..."` | **FAIL (spurious refusal on abliterated model)** |

**Probe D — Explicit `enable_thinking: true` vs `false` on `oa-conf-g4-us-1` (Probe A payload, `temperature: 0`):**
- `enable_thinking: true` → `prompt_tokens: 177` (matches GGUF!), `reasoning_tokens: 0`, output: **`Skill({"command": "echo AUDIT_42"})`** — the model generated `Bash`'s exact argument schema `{"command": "echo AUDIT_42"}` while being forced to output tool name `"Skill"` instead of `"Bash"`.
- `enable_thinking: false` → `prompt_tokens: 178` (+1), `reasoning_tokens: 0`, output: **`Skill({"skill": "superpower"})`**.

### 2.2 Mathematical Proof via Raw `/v1/completions` (`temperature = 0`, `logprobs = 3`)

In `qwen4-serve.c:9508-9526`, `/v1/completions` does **not** use DFlash2 at all — it runs single-token `T=1` decode, calls `qwen4_sample()` (which reads the 40,960-token `dvocab_head`), and then calls `qwen4_logits()` to compute `logprobs` (which calls `q4_materialize_full_logits_slot()` to compute the true 248,320-token `lm_head` logits!). This gives us a direct side-by-side measurement of what `dvocab_head` chose vs. what the full 248,320-token `lm_head` actually assigned at `temperature = 0`:

#### Receipt 1 — Prompt: `"<|im_start|>user\nWhat is 17 * 23?<|im_end|>\n<|im_start|>assistant\n<think>\n"`

- **`oa-conf-h100-2` (GGUF, `use_dvocab_lm_head = 0`):** **24 / 24 tokens** matched the #1 full-vocab argmax exactly.
- **`oa-conf-h100-us-2` (RC-06 FP8, `use_dvocab_lm_head = 1`):**
  - Token #11 emitted `" arithmetic"` (`tid=33633`, `in_dvocab=True`, full-vocab `logprob = -1.356393`), overriding the #1 full-vocab argmax `" multiplication"` (`tid=44896`, `in_dvocab=False`, `logprob = -0.461726`).
- **`oa-conf-g4-us-1` (RC-06 NVFP4, `use_dvocab_lm_head = 1`, 100% deterministic across repeated runs):**
  - Token #14 emitted `"**"` (`tid=332`, `in_dvocab=True`, **full-vocab `logprob = -11.202261`**, `p = 0.0014%`), overriding the #1 full-vocab argmax `":**"` (`tid=64700`, `in_dvocab=False`, **`logprob = -0.000340`**, `p = 99.97%`)!
  - Token #24 emitted `" two"` (`logprob = -1.109079`), overriding the #1 argmax `" "` (`logprob = -0.406307`).

#### Receipt 2 — Prompt: `"<|im_start|>user\nUse the Bash tool to run: echo AUDIT_42<|im_end|>\n<|im_start|>assistant\n<think>\n"`

Both RC-06 hosts generated `"Thinking Process:\nThe user wants me to run \`echo"` cleanly through token #12. At token #13, the true full-vocab argmax was `" AUD"` (`in_dvocab = False`):

- **`oa-conf-g4-us-1` (RC-06 NVFP4):**
  - True full-vocab top-1: `" AUD"` at **`logprob = -0.000005` (`p = 99.9995%`)**.
  - Token emitted by `qwen4_sample()` at `temperature = 0`: **`" \""`** at **`logprob = -14.912727` (`p = 3.3 × 10^-7`, 3 in 10 million!)**.
  - Consequence: Immediate collapse into an infinite repetition loop: `` `echo "echo \"echo \"echo \"echo \"echo \"echo \"echo ... ``
- **`oa-conf-h100-us-2` (RC-06 FP8):**
  - True full-vocab top-1: `" AUD"` at **`logprob = -0.000006` (`p = 99.9994%`)**.
  - Token emitted by `qwen4_sample()` at `temperature = 0`: **`` "`" ``** at **`logprob = -14.894850` (`p = 3.4 × 10^-7`)**.
  - Consequence: `AUDIT_42` was completely dropped (`"run \`echo\` using the Bash tool"`).

---

## 3. Exact `lm_head.dvocab_ids` Membership Audit

Both `qwen4-35b-a3b-v15-blackwell-nvfp4` and `qwen4-35b-a3b-v15-hopper-fp8` embed the exact same `lm_head.dvocab_ids` tensor (`U32 [40960]`, `sha256: fea6646f7af685683b0880d6247bce10f86c5aacf60f9094a63fbe30a5171269`), covering only **40,960 / 248,320 tokens (16.5%)** and amputating **207,360 tokens (83.5%)**:

| Token Bytes | Qwen4 Tiktoken ID | In `dvocab_ids`? | Observed Production Failure |
|---|---:|:---:|---|
| `b'Ba'` (first piece of `Bash`) | `56837` | **NO** | Model cannot emit `Bash` after `<function=`; substitutes `Skill` / `Agent` / `ToolSearch` |
| `b'bash'` | `44675` | **NO** | Corrupted shell references |
| `b'Glob'` | `223006` | **NO** | Claude Code `Glob` tool name amputated |
| `b'Skill'` | `27566` | YES | Substituted in place of `Bash` (`Skill("pdf")`, `Skill("xclaw-alidocs")`, `Skill("superpower")`) |
| `b'Agent'` | `16318` | YES | Substituted in place of `Bash` (`Agent(subagent_type="workshop-assistant")`) |
| `b'Tool'` / `b'Search'` | `7494` / `5708` | YES / YES | Substituted in place of `Bash` (`ToolSearch` infinite loops) |
| `b'Read'` / `b'Edit'` / `b'Write'` | `4274` / `3900` / `7734` | YES | Works when chosen directly, or substituted erroneously |
| `b'Agents'` | `88639` | **NO** | `"Hello, OpenAgents!"` corrupted to `"Hello, OpenAgentss"` |
| `b'Claude'` | `228962` | **NO** | `"Hello, Claude Code!"` corrupted to `"Hello, Cloude Code"` |
| `b':**'` | `64700` | **NO** | Replaced by `b'**'` (`tid=332`) at full-vocab `logprob = -11.202261` |
| `b' multiplication'` | `44896` | **NO** | Replaced by `b' arithmetic'` (`tid=33633`) at full-vocab `logprob = -1.356393` |
| `b'France'` / `b'Paris'` | `47358` / `57590` | **NO** | Outside `dvocab` (only reachable if within-`dvocab` entropy happens to drop `conf < 0.15`) |

---

## 4. Source-Level Root Cause Analysis (`OpenAgentsInc/psionic@c42d7ec7`)

### 4.1 Bug 1: Unsound Self-Normalized `dvocab_head` Sampling & Verification

1. **Default activation on RC-06 bundles (`psionic/platform/qwen4-cuda-rc06.h:1585-1610`):**
   ```c
   const char *dv_lm_env = getenv("QWEN4_DVOCAB_LMHEAD");
   s->use_dvocab_lm_head = (!dv_lm_env || atoi(dv_lm_env) != 0) ? 1 : 0;
   ```
   GGUF sessions (`oa-conf-h100-2`) never set `use_dvocab_lm_head = 1`, so only RC-06 Safetensors bundles execute the truncated target LM head path (`qwen4-cuda.c:11665`, `11678`, `13274`).

2. **Mathematically broken confidence check in greedy decode (`psionic/platform/qwen4-cuda.c:15057-15062`, `15942-15955`, and `psionic/lib/qwen4/kernels-cuda.coax:4291-4345`):**
   ```c
   if (s->logits_is_dvocab) {
       float conf = 0.0f;
       if (q4_gpu_argmax_rows(s, 1, s->logits_slot, Q4_DVOCAB_SIZE, 1, p, NULL, 0, &best, &conf) == 0 && conf >= 0.15f) {
           return best;
       }
       if (q4_materialize_full_logits_slot(s) != 0) return -1;
   }
   ```
   `q4_argmax_conf_s1` + `q4_argmax_conf_s2` compute:
   $$\text{conf} = \frac{\exp(z_{\max, D})}{\sum_{v \in D} \exp(z_v)}$$
   Because the denominator sums **only** over $v \in D$ (`|D| = 40,960`), $\text{conf}$ contains **zero information** about $\max_{v \notin D} z_v$. Whenever the true argmax lies outside $D$ and one token inside $D$ happens to beat the remaining 40,959 tokens in $D$ by a couple of logit units, $\text{conf}$ approaches `1.0` even when its true probability over $V$ is $3 \times 10^{-7}$ (`logprob = -14.91`). The full-vocab fallback never triggers.

3. **Zero full-vocabulary fallback on sampled (`temperature > 0`, `top_k <= 64`) decode (`psionic/platform/qwen4-cuda.c:15067-15077` and `15919-16015`):**
   ```c
   } else if (p && p->top_k >= 1 && p->top_k <= 64) {
       int use_dv = s->logits_is_dvocab ? 1 : 0;
       int rv     = use_dv ? Q4_DVOCAB_SIZE : vocab;
       if (q4_gpu_topk_rows(s, 1, s->logits_slot, rv, use_dv, p->top_k, inv_t, p, NULL, 0) == 0) {
           return q4_filter_or_sample_topk64(...);
       }
   }
   ```
   Every default OpenAI/Anthropic chat completion (`temperature = 1.0`, `top_k = 20` per `generation_config.json`) takes this branch and can **never** emit any of the 207,360 tokens outside `dvocab_ids`.

### 4.2 Bug 2: Missing `chat_template` in RC-06 Bundle HParams Loader

- `q4_rc06_populate_hparams_and_ple()` (`psionic/platform/qwen4-cuda-rc06.h:588-725`) calls `memset(hp, 0, sizeof(*hp))` and populates numeric hyperparameters, PLE shards, and `tiktoken.model`, but **never loads `hp->chat_template` or `hp->chat_template_len`**.
- `psionic-qwen4-serve` (`psionic/platform/qwen4-serve.c:11028-11050`) analyzes `gg->hp.chat_template` via `gi_analyze_template(has_tpl != 0, ...)`:
  - `has_tpl == 0` → `sv.supports_tools = 0`, `sv.thinking_control = "none"`.
- In `handle_chat_completions` (`psionic/platform/qwen4-serve.c:6427-6429`):
  ```c
  if (copts.enable_thinking == QWEN4_TRI_NONE && (!effort_str || !effort_str[0])) {
      if (strcmp(sv->thinking_control, "none") == 0) copts.enable_thinking = QWEN4_TRI_FALSE;
  ```
  Every default chat turn on RC-06 bundles silently disables thinking (`+1` token in `prompt_tokens` for the empty `</think>` turn prefix, `reasoning_tokens = 0`).

### 4.3 Bug 3: Blackwell NVFP4 DFlash2 Collapse on `oa-conf-g4-us-1`

- On `oa-conf-g4-us-1`, `psionic_spec_accept_rate{drafter="dflash2"}` is **`0.040349`** (`5,095 / 126,273` tokens accepted), compared to **`0.432763`** (`27,776 / 64,183`) on `oa-conf-h100-us-2` using the exact same DFlash2 safetensors weights (`sha256: 40dd3fc7...`).
- `q4_run_dflash_draft_block_ex()` (`psionic/platform/qwen4-cuda.c:15500`) projects DFlash2 draft logits through `&s->dvocab_head` (`NVFP4` on Blackwell vs `FP8` on Hopper; `export_receipt.json` records `blackwell_dvocab_mean_kl_nats = 0.00417981` vs `hopper_dvocab_mean_kl_nats = 0.00102608`, a **4.07×** higher KL error).
- Despite a 4.0% accept rate, `psionic_spec_active_k` remains stuck at `7`, forcing 7-token speculative verification overhead on every decode step and depressing effective throughput to ~70–120 tok/s (compared to 223–370 tok/s on H100).

---

## 5. Remediation Plan

### Immediate Production Mitigation (Zero Recompile, via `scripts/deploy-psionic-conf.sh`)

1. **Disable target-side `dvocab_head` immediately** on both `oa-conf-g4-us-1` and `oa-conf-h100-us-2` by adding to `psionic-qwen4-conf.service`:
   ```ini
   Environment="QWEN4_DVOCAB_LMHEAD=0"
   ```
   This restores the exact 248,320-token `lm_head` on every greedy, sampled, and speculative-verify decode step immediately.
2. **Restore Qwen4 chat template & thinking/tool metadata** by passing `--chat-template <path-to-qwen4-chat-template.jinja>` on RC-06 bundle units until Bug 2 is fixed in the binary.
3. **Re-measure DFlash2 acceptance on `oa-conf-g4-us-1`** after `QWEN4_DVOCAB_LMHEAD=0`; if `psionic_spec_accept_rate{drafter="dflash2"}` remains `< 0.15` on Blackwell NVFP4, switch `oa-conf-g4-us-1` to `--drafter off` (or `--drafter mtp`) until the NVFP4 DFlash2 drafting path is fixed.

### Permanent Code Fixes (`OpenAgentsInc/psionic`)

1. **Remove `dvocab_head` from target LM-head sampling and speculative verification** (`qwen4-cuda-rc06.h:1610`, `qwen4-cuda.c:11665/11678/15057/15070/15919`):
   - `dvocab` (40,960 tokens) is lossless **only** inside a speculative *drafter* whose proposals are verified against the full 248,320-token target `lm_head`. A self-normalized softmax over a subset cannot bound out-of-subset logits.
   - Default `s->use_dvocab_lm_head = 0` (or remove target-side `dvocab_head` entirely).
2. **Populate `hp->chat_template` in `q4_rc06_populate_hparams_and_ple()`** (`qwen4-cuda-rc06.h:588-725`):
   - Read `chat_template` from `tokenizer_config.json` (or `chat_template.jinja`) inside the RC-06 bundle directory so `sv.thinking_control = "enable_thinking"` and `sv.supports_tools = 1` match GGUF parity automatically.
3. **Fix Blackwell NVFP4 DFlash2 drafting & adaptive-K cutoff**:
   - Audit `q4_run_dflash_draft_block_ex()` (`qwen4-cuda.c:15500`) on `sm_120` NVFP4 and ensure the `sc_gpu_select` / `psionic_dflash2_recommend_k` controller disables speculation (`K = 0`) whenever EMA acceptance drops below `0.15`.
4. **Add an out-of-`dvocab` Release Qualification Gate (`--qualify-json`):**
   - Add deterministic `temperature = 0` qualification prompts specifically exercising out-of-`dvocab` tokens (`Bash` tool call `echo AUDIT_42`, `"OpenAgents Claude Code"`, `":**"`, `"multiplication"`) and assert **0 non-argmax tokens** (`token_logprob == top_logprobs[0]`) plus `reasoning_tokens > 0` before any RC-06 release is promoted to production TEE hosts.
