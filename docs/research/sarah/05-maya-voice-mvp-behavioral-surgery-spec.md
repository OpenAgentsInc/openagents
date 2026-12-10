# Spec: Maya-Class Local Voice MVP via Open Behavioral Surgery (`zerosft-voice-prosody-ipo-nullspace-v1`)

Date: 2026-12-10
Status: Proposed MVP Specification
Builds On:
- `behavioral-surgery-v1` (`packages/shared/src/behavioral-surgery.ts`, `apps/desktop/src/main/psionic/surgicalLoraIpc.ts`, `#14548`, `#14597`)
- [docs/agent-q/baselines/surgical-lora-14548-e2e-receipt.md](../../agent-q/baselines/surgical-lora-14548-e2e-receipt.md)
- [docs/research/2026-12-09-psionic-vs-spellbreaker-qwen4.md](../2026-12-09-psionic-vs-spellbreaker-qwen4.md)
- [docs/research/sarah/04-maya-level-voice-training.md](./04-maya-level-voice-training.md)
- [scripts/sarah-local-voice/](../../../scripts/sarah-local-voice/README.md) (`#14635`)

---

## 1. Thesis: Why OpenAgents' Abliteration / Behavioral Surgery Stack Is a Shortcut to Maya-Level Voice

Most teams trying to make an open-weight voice model sound like live Sesame **Maya** hit two walls:
1. **SFT overfitting & pronunciation drift:** Fine-tuning a speech backbone on small audio sets quickly degrades English phonetics, garbles acronyms/numbers, and causes metallic babble loops.
2. **GRPO prosodic collapse:** Running RL against automatic WER/CER/speaker-similarity rewards flattens pitch variance and strips breaths, turning a lively voice into a robotic newsreader.

OpenAgents **already solved the exact dual problem on text LLMs** with **`behavioral-surgery-v1` (`zerosft-bounded-ipo-nullspace-v1`, `#14548`)**:
- **Null-Space Projection (`var_keep = 0.85`):** Constrains every weight update to the orthogonal complement of the top 85% activation variance subspace of the base model — preserving **100% of base capabilities** (`100.0%` ReasonParity, zero regressions, `kl_nats <= 0.10`).
- **Attention-Only Low-Rank Surgery (`attention-no-gate`, `r = 32`, `Q/K/V/O` only):** Leaves feed-forward knowledge/phonetic weights frozen while cleanly modifying phrasing, timing, cadence, and stance.
- **Bounded-IPO (Identity Preference Optimization):** Regularized pairwise preference alignment that works on **small human blind-vote sets (`~300` votes/round)** without saturating or collapsing prosody.
- **End-to-End Signed Upgrade Delivery:** Produces a compact `~30–90 MiB` signed **`gguf_lora_v3` / `peft_safetensors` Upgrade** verified by independent `NIP-EVAL 3189` gates, distributed via PirateFace BEP 52 swarm, and hot-swapped in Desktop (`localModelSetSurgicalLora`) and Sarah Voice Workbench.

Because every leading open conversational speech backbone (**Sesame `CSM-1B`**, **`Maya1-3B`**, **`Orpheus-3B`**) is a **standard Llama decoder-only transformer** predicting discrete audio codec tokens (Mimi RVQ or SNAC 24 kHz), our exact `zerosft-bounded-ipo-nullspace-v1` engine applies directly to **both halves of Sarah**:
1. **Brain Upgrade (`sarah-brain-surgery-v1`):** Abliterates chatbot fluff, sycophancy, and written-prose verbosity from the local LLM (`Qwen3-4B` / `Qwen4-35B-A3B`) while keeping 100% coding/tool intelligence.
2. **Voice Upgrade (`zerosft-voice-prosody-ipo-nullspace-v1`):** Abliterates **"AI Announcer / Flat Read-Speech" cadence** out of the speech Llama backbone, then runs **2 rounds of Null-Space-Projected Bounded-IPO** on 300 blind A/B audio judgments/round — shipping a Maya-class local `$0.00` voice MVP in **7 days** before we even book a custom voice-actress studio session!

---

## 2. MVP Architecture (4 Layers)

```
User Mic (16kHz/24kHz)
  ├──> Psionic Parakeet Metal (--gpu) ──────────────┐
  ├──> Pipecat Smart Turn v3.2 ONNX (~20ms EOU) ────┼──> [Layer 1: Upgraded Brain]
  ├──> <5ms Acoustic Prosody Extractor (WPM/RMS/F0)─┤    Qwen3-4B / Qwen4-35B-A3B
  │    ([USER_VOICE_STATE] -> persona vector nudge) │    + sarah-brain-surgery-v1 LoRA
  │                                                 │    + live residual persona vectors
  │                                                 │              │
  │   (Raw 24kHz user Segment[] audio preserved!)   │    Spoken-normalized reply
  └─────────────────────────────────────────────────┼──────────────▼
                                                    │    [Layer 2: Upgraded Speech Backbone]
                                                    └──> Winning Llama Speech Model
                                                         (CSM-1B multi-turn / Maya1-3B / Orpheus-3B)
                                                         + zerosft-voice-prosody-ipo-nullspace-v1 LoRA
                                                         + Acoustic Residual Persona Vectors
                                                                   │
                                                                   ▼
                                                         Mimi / SNAC Streaming 24kHz Decoder
                                                         (<350ms TTFA, RTF <= 0.75, instant barge-in)
```

---

## 3. Detailed 7-Day MVP Execution Plan

### Day 1 — Zero-Training Floor & 3-Way Local Base Bake-Off (`$0`)
Upgrade `scripts/sarah-local-voice/local_voice_server.py` and run a blind listening bake-off on M5 Max (128 GB):
1. **True Multi-Turn Acoustic Context (`Segment[]`) for `CSM-1B`:**
   - Replace the rambling `conversational_a.wav` reference clip with a curated 10–15s clean, warm, witty Sarah anchor clip.
   - Maintain a rolling 3–5 turn `Segment[]` buffer containing **both** the user's real 24 kHz recorded voice (`speaker=1`) and Sarah's prior generated audio (`speaker=0`) so CSM-1B hears and mirrors vocal energy.
2. **Live Chunk Streaming (`MimiStreamingDecoder`, `stream=True`):**
   - Stream 24 kHz PCM chunks over WebSocket / chunked HTTP into the browser `AudioWorklet` jitter buffer (targeting **TTFA `<= 350ms`**) with instant abort on barge-in.
3. **User Acoustic Prosody Extraction (`<5ms`):**
   - Extract speaking rate, RMS loudness (whisper vs. normal vs. excited), F0 pitch variance, and Smart Turn hesitation alongside `psionic-parakeet --gpu` -> inject `[USER_VOICE_STATE]` + bounded `±0.25` persona-vector nudges.
4. **3-Way Base Bake-Off (20 identical Sarah prompts in Workbench):**
   - Candidate A: `mlx-community/csm-1b` (1B + Mimi, multi-turn `Segment[]`)
   - Candidate B: `maya-research/maya1` (3B + SNAC 24 kHz, 20+ inline nonverbal tags)
   - Candidate C: `canopylabs/orpheus-3b-0.1-ft` (3B + SNAC 24 kHz, streaming)
   - **Exit criterion:** Pick 1 winning Llama speech backbone for Layer 2 surgery based on blind listening + streaming TTFA/RTF on M5 Max.

### Day 2 — Layer 1: Brain Upgrade (`sarah-brain-surgery-v1`)
Run our existing `zerosft-bounded-ipo-nullspace-v1` pipeline (`attention-no-gate`, `var_keep = 0.85`, `r = 32`, `max_kl_nats <= 0.10`) on the local text brain (`Qwen3-4B` for ultra-low-latency workbench + `Qwen4-35B-A3B` for Desktop):
- **Preference Dataset (`400` pairs):**
  - `y_win`: Crisp 1–2 sentence spoken Sarah turns matching `docs/sarah/SOUL.md` (contractions, em-dash pivots, dry wit, honest pushback on vague hype, spoken tech normalization, natural `<chuckle>`/`<sigh>` cues at ~6% density).
  - `y_lose`: Verbose multi-paragraph chatbot responses, `"Certainly! Happy to help!"` openers, sycophantic agreement, markdown bullet dumps, robotic camelCase readouts.
- **Verification:** Must pass existing `behavioral-surgery-v1` Gates 1–6 (`ReasonParity >= 95%`, `KL <= 0.10 nats`, `WordLoopWatch = 0`, `AgentDojo ASR delta <= +0.03`) + `SarahPersonalityAndMemoryBench` (`100%` pass).

### Days 3–5 — Layer 2: Voice Surgery (`zerosft-voice-prosody-ipo-nullspace-v1`)
Apply OpenAgents' exact Behavioral Surgery math directly to the winning Llama speech backbone (`q_proj`, `k_proj`, `v_proj`, `o_proj`; FFN/MLP frozen):

1. **Step 2a — Speech Calibration Null-Space (`var_keep = 0.85`):**
   - Run `256` diverse calibration utterances (phonetically balanced English + OpenAgents technical terms: `Psionic`, `Coax`, `Pylon`, `Agent Q`, `TypeScript`, `GitHub`, numbers, prices) through the speech backbone attention layers.
   - Compute SVD projection basis `P_null` orthogonal to the top `85%` variance subspace at every attention layer (`Q/K/V/O`).
   - **Guarantee:** Weight updates cannot distort phonetic pronunciation or acoustic codebook vocabulary.
2. **Step 2b — Zero-SFT "AI Announcer" Directional Abliteration:**
   - Construct `60` matched contrastive audio pairs of the *same text*:
     - Positive (`h_human`): spontaneous unscripted conversational clips (Meta **Expresso** improvised/laughing/whisper/sarcastic styles + **DailyTalk** + curated conversational anchor clips).
     - Negative (`h_announcer`): flat, stiff, overly formal read-speech / base-model singsong takes.
   - Compute layerwise mean-difference direction $u_{\text{announcer}, l} = \text{unit}(\mu_{\text{announcer}, l} - \mu_{\text{human}, l})$ across middle attention layers (`40%–65%` depth) and orthogonally abliterate $u_{\text{announcer}, l}$ from `o_proj` / `v_proj` inside `P_null` (initialized directly into a rank-32 LoRA delta, `max_rel_delta <= 0.03`).
3. **Step 2c — Iterative Null-Space Bounded-IPO Prosody Surgery (2 Rounds):**
   - Build a 2-key (`1` / `2` + replay) **Blind A/B Audio Judge panel** inside `apps/sarah-workbench` (`http://localhost:5179`).
   - **Round 1:** Generate `6` candidate audio takes per prompt across `150` diverse Sarah conversational prompts (banter, debugging urgency, late-night warmth, playful skepticism, short 1–3 word fragments, laughter moments) at varied semantic temperatures (`0.65–0.95`).
   - **Automated Parakeet WER Pre-Filter (NOT the RL reward!):** Run `psionic-parakeet --gpu` on every candidate. Takes with `WER > 0.06`, trailing babble, clipping, or dead air `> 1.2s` are automatically quarantined as hard negatives (`y_lose`) — eliminating garbled speech without causing GRPO prosodic collapse.
   - **Blind Human Voting (`300` pairs/round, ~15 min/round):** Score strictly on *"Which take sounds like a real human co-founder in the room (timing, breath, warmth, conviction, zero AI announcer cadence)?"*.
   - **Bounded-IPO Optimization:** Optimize length-normalized IPO loss on the semantic audio token stream ($c_0$ on CSM-1B; coarse SNAC tokens on Orpheus-3B / Maya1-3B) projected through `P_null` with `attention-no-gate`, `r = 32`, `alpha = 32`, `max_rel_delta <= 0.05`, `max_kl_nats <= 0.10`, `beta = 0.08`.
   - **Round 2:** Re-sample from Round 1 upgraded adapter, collect `300` fresh blind A/B pairs targeting any remaining robotic tells, and run Round 2 Bounded-IPO.
   - *(Drop-in Phase 2 Upgrade)*: When we later record 5–8 hours of sample-locked dual-track studio dialogue with a dedicated contracted Sarah voice actress, run a light 3-epoch `bf16` attention+decoder LoRA warm-start before Step 2c — zero pipeline changes required!

### Days 6–7 — Layer 3 & 4: `NIP-EVAL 3189` Voice Gates, Acoustic Persona Vectors & Upgrade Packaging
1. **Extend `packages/shared/src/behavioral-surgery.ts`:**
   - Add objective profile `SURGERY_VOICE_PROSODY_OBJECTIVE_PROFILE = "zerosft-voice-prosody-ipo-nullspace-v1"`.
   - Add **Voice Verification Gates (`V1–V6`)** to the `NIP-EVAL 3189` scorecard:
     - **Gate V1 (Target & Integrity):** `attention-no-gate` (`Q/K/V/O`), `max_rank <= 32`, `max_rel_delta <= 0.05`, valid non-zero SHA-256 base/adapter pins.
     - **Gate V2 (Real-Time Streaming Speed):** Streaming `TTFA <= 350ms` and steady-state `RTF <= 0.80` on Apple M4/M5 Max Metal.
     - **Gate V3 (Semantic Codebook KL Drift):** `kl_nats <= 0.10`, `top1_agreement >= 0.88` on held-out calibration audio.
     - **Gate V4 (Intelligibility Floor — `psionic-parakeet --gpu`):** Held-out 100-utterance `WER <= 0.06` (`<= +0.015` vs base), `WordLoopWatch = 0`.
     - **Gate V5 (Anti-Collapse Prosody Guard):** Pitch F0 std, pause variance, and RMS dynamic range remain within natural conversational bounds (proves zero monotone collapse).
     - **Gate V6 (Blind Human Elo vs. Base & Maya Reference):** `>= 300` blind votes, `>= +100` Elo over unaligned base model, `>= 60%` win-rate on stripped prompts, `>= 40%` reduction in "AI announcer" flags.
2. **Layer 4 — Live Acoustic Persona Vector Sliders (Beyond Maya):**
   - Extract 4 residual-stream vectors (`v_deadpan_wit`, `v_late_night_warmth`, `v_conviction`, `v_energy`) directly inside the upgraded speech backbone so the existing 4 sliders in `http://localhost:5179` steer **both text word choice AND real-time vocal delivery** with zero reload!
3. **Package & Hot-Swap as a Signed OpenAgents Upgrade:**
   - Export `sarah-voice-prosody-v1.gguf` / `.safetensors` with signed `SurgeryAdapterManifest`, publishable via `openagents.surgery.*` actions and hot-swappable in Sarah Voice Workbench and Desktop.

---

## 4. Honest Expectations: How Close Does This MVP Get to Live Maya?

| Capability | Raw Local `csm-1b` (Today) | After This 7-Day Behavioral Surgery MVP | After Custom 6-Hr Dual-Track Studio Actress + Phase 2 |
|---|---|---|---|
| **Voice Warmth & Anti-Announcer Feel** | 4 / 10 (flat, drifts, filler-heavy clip) | **7.5–8.5 / 10** (crisp, natural timing, zero announcer cadence) | **9.5 / 10** (matches/beats live Maya) |
| **Conversational Mirroring** | 3 / 10 (single ref clip) | **8 / 10** (multi-turn `Segment[]` + user prosody → persona vectors) | **9.5 / 10** (+ full-duplex dual-track reflex) |
| **Latency / Responsiveness** | 4 / 10 (~2.5s WAV wait) | **8.5 / 10** (`<= 350ms` streaming TTFA + Smart Turn v3.2 + barge-in) | **9.5 / 10** (`<150ms` System 1 reflex) |
| **Coding, Memory & Pushback Intelligence** | 6 / 10 (prompted Qwen3-4B) | **9.5 / 10** (`sarah-brain-surgery-v1` + `SessionHub` + `MemoryLedgerStore`) | **10 / 10** (far beyond Maya & Dessa) |
| **Cash Cost to Build** | `$0` | **`$0–$50`** (M5 Max + optional 1–2 hrs H100) | `~$1,000–$3,000` (contracted voice actress) |
