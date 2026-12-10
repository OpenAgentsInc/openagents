# Training Sarah to Match (and Beat) Live Sesame Maya & Block's Dessa

Date: 2026-12-10
Companion to: [README.md](./README.md), [02-personality-and-voice-presence.md](./02-personality-and-voice-presence.md), [scripts/sarah-local-voice/](../../../scripts/sarah-local-voice/README.md)
Related issue: `OpenAgentsInc/openagents#14635`

---

## Executive Summary: Why Live Maya Sounds Dramatically Better Than Local `csm-1b`

When you run the open-weight `sesame/csm-1b` (`mlx-community/csm-1b`) checkpoint locally, it sounds noticeably flatter, more inconsistent, and slower to start than Sesame's live hosted **Maya** demo. That is **not** a bug in MLX or Mimi — it is a deliberate gap between a **1B raw pretraining base checkpoint** and a **scaled, studio-fine-tuned, preference-aligned, multi-turn streaming production system**.

Specifically, **seven concrete factors** account for the entire quality gap between local `csm-1b` and live Maya — and every single one of them is reproducible on OpenAgents' own hardware and training stack:

| # | Gap Between Local `csm-1b` and Live Maya | Estimated Share of "Human Presence" Gap | Fixable Without Retraining? |
|---|---|---|---|
| **1** | **Raw base checkpoint vs. single-persona unscripted studio SFT** (`csm-1b` was trained on ~1M hrs of noisy/heterogeneous web audio and intentionally released *un-fine-tuned* on any voice) | **~35%** | No — requires SFT on clean unscripted 2-person dialogue |
| **2** | **Single reference clip vs. live multi-turn acoustic context (`Segment[]`)** (passing only `conversational_a.wav` instead of the user's real voice audio + Sarah's prior Mimi audio tokens across turns) | **~20%** | **Yes — immediate inference upgrade (`$0`)** |
| **3** | **Backbone scale (1B Tiny vs. 3B Small / 8.3B Medium)** (Sesame trained 1B, 3B, and 8.3B backbones; only the 1B Tiny checkpoint was released) | **~15%** | Partially — test open 3B backbones (`Maya1-3B`, `Orpheus-3B`) |
| **4** | **No preference alignment (Iterative Prosody DPO)** (raw MLE/NLL predicts average prose cadence; human-preference DPO removes "AI announcer" intonation without GRPO prosodic collapse) | **~12%** | No — requires 2–3 rounds of Iterative DPO |
| **5** | **Written-prose LLM text vs. spoken conversational phrasing & paralinguistics** (ellipses, self-corrections, micro-laughs, sighs, breaths, backchannels) | **~8%** | **Yes — prompt + text normalizer + tagger (`$0`)** |
| **6** | **Non-streaming full-utterance synthesis vs. sub-350ms streaming Mimi chunks + Smart Turn + instant barge-in** | **~6%** | **Yes — `MimiStreamingDecoder` (`$0`)** |
| **7** | **Sampling & codebook tuning** (temperature/top-k separation between semantic codebook 0 and acoustic codebooks 1–31, plus acoustic reranking) | **~4%** | **Yes — inference sampler tuning (`$0`)** |

> **Key takeaway:** You can recover **~38% of the live Maya gap today with zero retraining** (multi-turn user+Sarah acoustic context, streaming Mimi output, spoken text normalization, and testing 3B Apache-2.0 models like `maya-research/maya1` and `canopylabs/orpheus-3b-0.1-ft`). Closing the remaining **~62%** to genuinely match or beat live Maya requires a focused **2-stage post-training pipeline**: **(1) Unscripted Studio Conversational SFT (4–10 hrs of Sarah)** + **(2) Iterative Human-Preference Prosody DPO (200–400 pairwise audio judgments/round)** with an automated `psionic-parakeet` WER floor.

---

## 1. Architectural Anatomy of Sesame CSM & Live Maya

In Sesame's technical report (*"Crossing the Uncanny Valley of Conversational Voice"*, Feb 2025), CSM treats conversational speech as a **single-stage autoregressive multimodal sequence** rather than a cascaded Text → Prosody → Mel → Vocoder pipeline:

1. **Split-RVQ Audio Tokenization (Kyutai Mimi, 12.5 Hz, 24 kHz output):**
   - Every 80ms frame is encoded into **32 discrete RVQ codebooks**: **1 semantic codebook ($c_0$)** distilled from WavLM capturing words, timing, emphasis, laughter, and intonation + **31 acoustic codebooks ($c_1 \dots c_{31}$)** capturing timbre, breath texture, and room acoustics.
2. **Two Coupled Llama Transformers:**
   - **Multimodal Backbone** (1B in open `csm-1b`; 3B in CSM-Small; 8.3B in CSM-Medium): processes interleaved `[speaker_id] text_tokens` and summed Mimi audio embeddings across **multi-turn conversation history**, predicting the **zeroth semantic codebook ($c_0$)** at every 12.5 Hz frame.
   - **Audio Decoder** (100M in Tiny; 250M in Small; 300M in Medium): conditioned on the backbone's hidden state at frame $t$, autoregressively predicts codebooks $c_1 \dots c_{31}$ within that single 80ms frame.
3. **Compute Amortization During Training:**
   - The backbone trains on **100% of frames** for semantic codebook $c_0$.
   - The audio decoder trains on a **random 1/16th subset of frames** for acoustic codebooks $c_1 \dots c_{31}$, cutting training VRAM ~10× without degrading reconstruction fidelity.

### Why Raw Open `csm-1b` Sounds Worse Out of the Box

1. **Intentionally Unaligned Base Checkpoint:** Sesame explicitly released `csm-1b` as an unaligned base model with *no* baked-in Maya or Miles speaker weights. Without a locked speaker identity in the weights, the 1B backbone must infer timbre, accent, microphone proximity, and conversational energy solely from whatever short `ref_audio` clip you prepend — causing drift, slight voice warble, and occasional phonetic hallucinations on short utterances (e.g., `"Diff is up"` mispronounced on cold starts).
2. **Scale Gap (1B vs. 3B/8B):** Sesame's own ablation across 1B / 3B / 8.3B showed that 1B struggles with subtle homograph disambiguation, ironic/playful intonation shifts, and long-horizon rhythmic consistency across multi-sentence turns.
3. **Context Starvation in Naive Local Integrations:** Most local demos (including our initial `scripts/sarah-local-voice/local_voice_server.py` v1) call `csm.generate(text=reply, ref_audio=conversational_a.wav)` — throwing away the user's actual audio waveform! That forces CSM-1B to behave like a plain single-turn TTS engine instead of a **conversational** speech model.

---

## 1B. What Block's Dessa (`block.xyz/dessa`) Proves — And What Sarah Should Steal From It

In October 2026, Block's small internal AI research lab (**Team Dessa**, led by Ragavan Thurairatnam and speech-synthesis veterans including Rayhane Mama, reporting directly to Jack Dorsey) unveiled **[Dessa](https://block.xyz/dessa)** — an experimental **full-duplex, audio-only conversational model** that takes the opposite extreme from text-first LLM cascades.

### What Block Disclosed About Dessa
- **Zero-text, speech-only from scratch:** Trained *exclusively* on raw recordings of **two synchronized speaker tracks** — zero text tokens, zero transcripts, zero pretrained text LLM underneath.
- **True full-duplex simultaneous audio:** Listens and speaks at the same time on paired tracks rather than waiting for turn-end VAD gates. Because there is no ASR bottleneck, Dessa natively exhibits **mid-sentence laughter** the moment something is funny (not waiting for turn-end to laugh on cue), **spontaneous overlapping backchannels** (`"yeah!"`, `"got it!"`, `"ooh"`), **volume/energy mirroring** (ask it to speak up and it gets louder), **sentence completion** when a human blanks mid-thought, and sensitivity to sarcasm, sighs, and prosodic stress shifts (*"I didn't say she stole my CUDA code"*).
- **Accessible compute & local Apple Silicon footprint:** Trained from scratch by a 7-person lab on a **single NVIDIA GB200 NVL72 rack** (72 Blackwell GPUs), and compact enough to run **faster than real time locally on an Apple MacBook Pro M4 Max or better** (our dev hardware is already an **M5 Max 128 GB**).
- **Closed research preview:** No open weights, no API, and no published paper yet; restricted to a safety-researcher waitlist due to voice cloning / social-engineering risk.

### Sesame Maya vs. Block Dessa vs. OpenAgents Sarah

Block's own page casually nails the core trade-off for a coding agent: *"Dessa learned language from hundreds of times fewer words (**in fairness, LLMs also have to learn C++ and whatever the hell Angular is**)."*

| Dimension | Sesame Maya (Live) | Block Dessa (Preview) | OpenAgents Sarah (Target Hybrid) |
|---|---|---|---|
| **Training Paradigm** | Interleaved text + Mimi RVQ audio tokens (1B–8.3B) | **100% raw audio-only**, dual synchronized speaker tracks, zero text | **Split-Brain Hybrid:** Full-duplex audio presence (System 1) + grounded coding/memory LLM (System 2) |
| **Duplex & Timing** | Low-latency half-duplex streaming + fast barge-in | **True full-duplex** (mid-sentence laughs, live overlapping backchannels) | **Full-duplex System 1 reflex** (Moshi/CSM streaming + Smart Turn v3.2 + overlapping backchannels) |
| **Acoustic Emotion Hearing** | High (multi-turn Mimi audio context) | **Highest** (zero text bottleneck; hears pitch, sighs, stress, volume directly) | **High** (multi-turn raw audio tokens into speech model + real-time user prosody cues steering persona vectors) |
| **Coding, GitHub, Tools & Memory** | Weak (chat companion, not a repo operator) | **None** (zero text/code training; cannot edit files, run diffs, or call JSON tools) | **Frontier** (real `SessionHub`, GitHub edits/PRs, green/red diffs, bi-temporal `MemoryLedgerStore`, `SOUL.md`) |
| **Local Hardware Feasibility** | Cloud-only (3B/8B proprietary) | Faster than real time on **M4 Max** (closed weights) | Faster than real time on **M4/M5 Max** (`$0.00` offline, open weights + `vendor/psionic`) |

### Five Concrete Design Upgrades Folded From Dessa Into Sarah's Plan

1. **Never Throw Away User Prosody at the ASR Boundary (Dual-Channel User Perception):**
   - Block is right that converting user speech to text and discarding the waveform blinds the AI to emotion, sarcasm, fatigue, and urgency.
   - Alongside `psionic-parakeet --gpu` transcripts, extract a lightweight real-time **acoustic prosody summary** from the user's mic audio (speaking WPM, RMS loudness/whispering, pitch variance, laughter/sigh event via audio classifier, Smart Turn hesitation) AND feed raw 24 kHz user audio tokens into CSM's `Segment[]` context.
   - Feed `[USER_VOICE_STATE: quiet/tired | laughing | fast/urgent | frustrated]` both into the LLM prompt **and** as a gentle automatic nudge on Sarah's **live residual-stream persona vectors** (e.g., tired/quiet late-night voice → auto-nudge `warmth +0.25`, soften pacing; amused/laughing → nudge `wit +0.25`).
2. **Record & Preserve Synchronized Dual-Track Audio With Overlaps Intact (Not Single-Track Cut Turns):**
   - Every Dessa demo is explicitly built on **"two synchronized speaker tracks"**.
   - When we record Sarah's custom 5–8 hour studio dataset (Phase B), store **sample-locked stereo/dual-mono tracks (`Track 0 = Sarah`, `Track 1 = Partner`)** with **all overlaps, mid-sentence chuckles, and backchannels preserved**. That single studio capture trains *both* turn-based CSM-1B/Orpheus-3B SFT today *and* a true full-duplex Moshi/Dessa-style dual-stream presence model next!
3. **Adopt a Split-Brain "System 1 Full-Duplex Presence + System 2 Coding Brain" Architecture:**
   - Pure audio-only models (Dessa) cannot edit `FileEditor.ts` or emit valid tool JSON; pure text-first pipelines feel robotic and wait awkwardly for turn-end.
   - **System 1 (Local Full-Duplex Audio Reflex, `<100ms` on M4/M5 Max):** Continuously tracks the user's live audio stream using a dual-track speech model (evolved from Kyutai Moshi's Inner Monologue + CSM streaming + Smart Turn v3.2) to emit instant human timing — quiet backchannels (`"yeah"`, `"mm"`, `"ha"`, `"wait—"`), mid-sentence laughter, volume matching, and zero-latency barge-in yielding.
   - **System 2 (Grounded Reasoning & Coding Brain — Qwen4 / Agent Q / Cloud `SessionHub`):** Runs asynchronously over streaming transcripts + `USER_VOICE_STATE` + `MemoryLedgerStore`, executes real code/diff/PR tools, and streams concise spoken directives into System 1's inner-monologue channel.
4. **Independent Validation of Local M4/M5 Max Feasibility (`#14635`):**
   - Block independently confirmed that a frontier full-duplex speech-to-speech model runs **faster than real time on an M4 Max MacBook Pro**, and even full from-scratch pretraining fits on a single GB200 NVL72 rack. Continual dual-track post-training on open Moshi/CSM/Orpheus checkpoints is well within OpenAgents' compute budget and comfortably fits on M4/M5 Max unified memory.
5. **Safety & Consent Discipline From Day One:**
   - Block gated Dessa behind a safety preview specifically over voice impersonation risk. Sarah's voice training must exclusively use **contracted, consented original studio voice data** (never scraping or cloning unconsented speakers), retain audio watermarking on generated streams, and preserve clear identity disclosure in `docs/sarah/SOUL.md`.

---

## 2. Open-Weight Base Models Worth Benchmarking Before Training (2025–2026)

We have **128 GB unified memory on Apple M5 Max** (plus cloud H100/A100 access for training). We should not assume 1B `csm-1b` is the only base checkpoint to fine-tune. Compare the four strongest Apache-2.0 / permissive open bases:

| Base Model | Params | Audio Codec | Native Strength | Weakness Out-of-Box | Best Role for Sarah |
|---|---|---|---|---|---|
| **`sesame/csm-1b`** (`mlx-community/csm-1b`) | 1B + 100M | Mimi (32 RVQ, 12.5 Hz, 24 kHz) | **True multi-turn audio-in → audio-out conditioning** (hears the user's tone, laughter, pace directly) | Small 1B backbone; unaligned base; drifts without SFT + multi-turn context | **Best architecture for true conversational mirroring**; super fast to LoRA fine-tune |
| **`maya-research/maya1`** | **3B** (`LlamaForCausalLM`) | SNAC (24 kHz) | Built explicitly to rival Sesame Maya; **20+ inline nonverbal tags** (`<laugh>`, `<laugh_harder>`, `<sigh>`, `<gasp>`, `<chuckle>`) + natural-language voice description | Text-conditioned (doesn't natively ingest raw user Mimi audio tokens like CSM) | **Immediate high-realism 3B SFT/DPO candidate** on M5 Max |
| **`canopylabs/orpheus-3b-0.1-ft`** | **3B** (`Llama`) | SNAC (24 kHz) | Strongest 3B open expressiveness + zero-shot emotion tags + **~100–200ms streaming latency**; proven LoRA & DPO recipes | Single-turn TTS paradigm unless context-packed | **Strongest 3B streaming backbone** for fine-tuning Sarah's voice |
| **`nari-labs/Dia-1.6B`** | 1.6B | DAC (44.1 kHz) | Incredible scripted multi-speaker nonverbals (`[laughs]`, `[sighs]`, overlapping turns) | High latency; designed for offline dialogue scripts rather than live interactive turns | Useful for **synthetic dialogue data augmentation**, not live streaming |
| **Kyutai `Moshi` / `Hibiki` (`kyutai/moshiko-mlx-q4`)** | 7B | Mimi (12.5 Hz, 24 kHz) | **Closest open-weight architecture to Block's Dessa**: true full-duplex dual-stream audio + Inner Monologue text channel, runs locally on Apple Silicon MLX | Base voice is less sharp than Maya; text/tool reasoning is weaker than Qwen4/frontier LLMs | **Best open base for Phase D's System 1 Full-Duplex Presence Layer** |
| **Resemble `Chatterbox`** | 0.5B | Custom | Fast 5s voice cloning + scalar emotion exaggeration knob | Smaller capacity; less natural spontaneous turn-taking cadence | Lightweight mobile/fallback TTS |

**Recommendation:** Run a 3-way A/B listening bake-off inside our local Sarah Voice Workbench (`http://localhost:5179`) between:
1. **`csm-1b` with true multi-turn user+Sarah `Segment[]` context**
2. **`maya-research/maya1` (3B + SNAC 24kHz)**
3. **`canopylabs/orpheus-3b-0.1-ft` (3B + SNAC 24kHz)**

Pick the winner (likely **CSM-1B** if multi-turn acoustic mirroring dominates, or **Orpheus-3B / Maya1-3B** if 3B expressive richness dominates — or even distill 3B expressive speech into a multi-turn CSM architecture!) as the base for Stage 1 SFT and Stage 2 Iterative DPO.

---

## 3. Phase A — Immediate Zero-Training Upgrades (`$0`, 1–2 Days)

Before spending a dollar on studio recording or GPU training, four concrete changes to `scripts/sarah-local-voice/local_voice_server.py` immediately move local `csm-1b` dramatically closer to live Maya:

### A1. Feed Real Multi-Turn Acoustic Context (`Segment[]`) Into CSM-1B
Right now `local_voice_server.py` passes only one static prompt clip (`conversational_a.wav`). Instead:
- Maintain a rolling acoustic ring buffer of the **last 3–5 turns** as `List[Segment]`:
  - `Segment(speaker=0, text=ref_text, audio=ref_24k)` (pinned Sarah anchor clip, 8–12 seconds of clean, warm, witty conversational speech — **NOT** the default rambling `"like revising for an exam"` clip!)
  - `Segment(speaker=1, text=user_transcript_t-1, audio=user_mic_audio_24k_t-1)` (the user's **actual recorded voice** resampled to 24 kHz!)
  - `Segment(speaker=0, text=sarah_reply_t-1, audio=sarah_generated_24k_t-1)` (Sarah's own previous generated audio!)
- **Why this works:** CSM-1B attends directly across both speakers' Mimi embeddings. When you laugh, speak softly late at night, or talk fast while debugging, CSM-1B naturally shifts Sarah's pitch, tempo, and energy to match the room.
- **Anchor hygiene:** Replace `conversational_a.wav` (which says `"like"` 11 times in 20 seconds and induces filler-heavy British/revising prosody!) with a **curated 10–15 second Sarah anchor clip** featuring clean American/neutral cadence, crisp phrasing, a subtle warm laugh, and zero room reverb.

### A2. Stream Audio Chunks Live (`MimiStreamingDecoder`, Sub-350ms TTFA)
Half of Maya's "magic" is **latency and timing**: answering ~300–500ms after Smart Turn v3.2 fires `complete=true`, instead of waiting 2.5–4.0s for an entire WAV file to finish generating.
- `mlx_audio`'s `sesame.py` already instantiates `MimiStreamingDecoder` and supports `model.generate(..., stream=True, streaming_interval=0.4)` (yielding 400ms audio chunks as they decode at 20.4 frames/sec — 1.6× faster than real time on M5 Max!).
- Stream raw 24 kHz PCM chunks over WebSocket / chunked HTTP directly into the browser's `AudioWorklet` jitter buffer (which we already built in `@openagentsinc/voice`), and abort generation immediately on mic barge-in!

### A3. Spoken-First Text Formatting + Paralinguistic Tagging
Written English destroys TTS naturalness. Add a lightweight spoken-normalizer step between Qwen3-4B and CSM-1B / Orpheus-3B / Maya1:
- Expand technical shorthands to how engineers actually say them aloud (`$100k MRR` → `"a hundred K M R R"`, `24kHz` → `"twenty-four kilohertz"`, `PR #14635` → `"P R fourteen six thirty-five"`, `src/client` → `"the client folder"`).
- Encourage natural spoken punctuation in the LLM system prompt: em-dashes (`—`) for mid-thought pivots, contractions always, occasional natural discourse markers (`"Wait—"`, `"Yeah, honestly,"`, `"Ha, fair."`).
- Never send markdown, code identifiers, or bare URLs to the speech synthesizer.

### A4. Separate Semantic vs. Acoustic Sampling + Best-of-2 Parakeet Guard
- Sample codebook 0 (semantic/prosody) with slightly higher temperature (`temp=0.75–0.85, top_k=40–50`) to preserve expressive pitch movement, while keeping acoustic codebooks 1–31 tighter (`temp=0.6–0.7`) to eliminate metallic warble or voice drift.
- For offline / non-streaming benchmark takes (or async DPO candidate generation), run `psionic-parakeet --gpu` as a fast WER verifier to catch phonetic glitches.

### A5. Lightweight User Acoustic Prosody Extraction → Persona Vector Modulation (Dessa Lesson)
Stop discarding vocal affect at the `psionic-parakeet` STT boundary:
- Compute cheap (`<5ms`) acoustic features on every incoming user audio chunk: speaking rate (words/sec), RMS loudness (whispering vs. normal vs. excited), F0 pitch contour/variance, and Smart Turn hesitation score.
- Inject a compact `[USER_VOICE_STATE]` hint into the LLM turn context AND apply bounded automatic offsets (`±0.25`) to Sarah's live residual-stream persona vectors (`warmth`, `wit`, `conciseness`) so Sarah subtly slows down and softens when you sound exhausted late at night, or matches energy when you're hyped.

---

## 4. Phase B — Stage 1 Training: Curating a True "Maya-Grade" Sarah Dataset & SFT

Why do most fine-tuned TTS models still sound like audiobooks or corporate IVRs? **Because they were trained on read speech.** Humans use a completely different vocal register when reading text off a screen vs. riffing spontaneously with a friend.

### The Golden Rule of Maya-Level Data
> **5 hours of clean, unscripted, two-person studio conversation with one charismatic actor beats 500 hours of audiobooks or podcasts.**

### Option 1: Free Open Expressive Bootstrap Corpus (`$0`, Start Immediately)
Combine four high-signal open conversational/expressive datasets to pre-adapt `csm-1b` (or `Orpheus-3B` / `Maya1`) to spontaneous human prosody, laughter, sighs, and back-and-forth dialogue before locking onto Sarah's single voice:

| Dataset | License / Source | Size | Why It Matters |
|---|---|---|---|
| **Meta Expresso** | CC-BY-NC (check commercial terms for final ship; great for R&D/ablations) | 47 hrs (4 speakers) | Improvised **2-speaker conversations** + 26 expressive styles (`laughing`, `whisper`, `confused`, `sarcastic`, `bored`, `enunciated`, `sad`) |
| **Meta EARS** | CC-BY-NC (R&D) | 100 hrs (107 speakers) | Studio anechoic recordings of **non-verbal vocalizations** (laughs, sighs, gasps, hums) + emotional freeform speech |
| **DailyTalk** | CC-BY-SA 4.0 | 20 hrs (2,541 dialogues) | Clean multi-turn two-speaker conversational back-and-forth with turn context |
| **Open-License Conversational Podcasts / Emilia-EN subset** | Permissive / filtered | 50–200 hrs | Real unscripted multi-speaker turn-taking, interruptions, natural filler words (filter aggressively with DNSMOS > 3.5 + diarization) |

### Option 2: Custom Sarah Voice Actor Studio Dataset (The True Maya Unlock — `~$1,000–$3,000`)
To own a **100% commercially clean, Apache/OpenAgents-owned, unmistakable Maya-tier Sarah voice**:

1. **Cast for Conversational Intelligence, Not "Voiceover Announcer" Polish:**
   - Do **not** hire a commercial radio/IVR voice actor who projects like a trailer narrator.
   - Cast an actor / improv performer / sharp podcast co-host who naturally speaks with **close-mic warmth, dry wit, relaxed breathing, effortless sarcasm, and crisp timing**.
2. **Recording Spec (5 to 8 Hours Total Across 2–3 Sessions):**
   - **Format:** 48 kHz, 24-bit mono WAV (downsampled cleanly to 24 kHz for Mimi/SNAC), treated booth, close-mic large-diaphragm cardioid (6–8 inches off-axis with pop filter).
   - **CRITICAL:** **Disable aggressive noise gates and breath removal!** Soft inhalations before sentences, tiny mouth clicks, quiet chuckles, and trailing exhales are *literally* what signal "living human in the room" to the human ear.
   - **Two-Person Recording Setup (Sample-Locked Dual Synchronized Tracks — Dessa-Ready!):** Put a **real conversation partner** (e.g., founder / engineer) in a separate booth or on headphones on a separate isolated mic track! Record real back-and-forth technical & casual conversations as **frame-synchronized dual-mono tracks (`Track 0 = Sarah`, `Track 1 = Partner`)** with **overlaps, mid-sentence chuckles, and backchannels (`"yeah"`, `"wait—"`) preserved** — never hard-trim overlaps out of the master archive! That single studio capture trains *both* multi-turn CSM/Orpheus SFT now *and* a full-duplex dual-stream Moshi/Dessa-style System 1 reflex model later.
   - **Coverage Breakdown (6 Hours):**
     - `2.5 hrs` — Unscripted pair-programming & founder banter (reacting to bugs, architecture debates, playful pushback, quick 1-sentence answers like `"Done."`, `"Diff's up."`, `"Wait—seriously?"`).
     - `1.5 hrs` — Warm casual / late-night conversation (unhurried cadence, empathy, curiosity, storytelling, soft laughs, sighs).
     - `1.0 hr` — High-energy excitement, dry deadpan sarcasm, mild frustration/surprise, skeptical pushback.
     - `1.0 hr` — Clean pronunciation coverage of OpenAgents / software vocabulary (`Psionic`, `Coax`, `Pylon`, `Agent Q`, `TypeScript`, `Effect`, `WebSocket`, `Metal`, `PR`, `diff`, `MRR`, `GitHub`, numbers, dates) spoken *inside natural casual sentences*, never as a robotic word list.
3. **Dataset Processing & Multi-Turn Packing Pipeline:**
   - **Segment** into natural utterance turns (1.5s–12s) preserving ~150ms natural pre-breath lead-in and ~200ms trailing exhale.
   - **Transcribe** with `psionic-parakeet --gpu` + WhisperX word-level forced alignment.
   - **Annotate Paralinguistic Events** (via BEATs / AudioSet classifier + lightweight human pass) inline at exact aligned positions: `<laugh>`, `<chuckle>`, `<sigh>`, `<gasp>`, `<breath>`, `<uh>`. Keep natural density (~5–10% of utterances — over-tagging causes grotesque constant giggling!).
   - **Pack Multi-Turn Windows (Crucial for CSM!):** Do **not** train on isolated `(text_i, audio_i)` pairs! Pack rolling 3-to-6-turn conversation windows `[Partner_audio+text(t-2), Sarah_audio+text(t-1), Partner_audio+text(t)] -> Sarah_audio(t)`, computing loss **only** on Sarah's target Mimi tokens! This teaches the model *when* to laugh, *when* to drop its voice, and *how* to match the user's tempo.

### Stage 1 SFT Training Recipe (`CSM-1B` or `Orpheus-3B` / `Maya1-3B`)

- **Precision:** **Full `bf16` LoRA (or full-parameter fine-tune on 1B)** — avoid 4-bit QLoRA during audio codec SFT because quantization noise degrades fine RVQ codebook boundaries.
- **LoRA Config (for 4–8 hr single-speaker Sarah dataset):**
  - Backbone (`1B` or `3B`): `r = 64`, `lora_alpha = 64`, `lora_dropout = 0.05`, targets: `q_proj, k_proj, v_proj, o_proj, gate_proj, up_proj, down_proj`.
  - CSM Audio Decoder (`100M`): `r = 32`, `lora_alpha = 32` (or full-FT the 100M decoder directly — it's tiny and locks Sarah's exact breath/timbre texture!).
  - Preserve Sesame's **1/16th frame compute amortization** on the decoder, with loss weighting `w_c0 = 1.5` (semantic prosody/timing) and `w_c1..31 = 1.0` (acoustic timbre).
- **Hyperparameters:**
  - `lr = 1.5e-4` (cosine decay, 5% warmup), `weight_decay = 0.01`, effective batch size `16–32` windows, `max_seq_len = 2048` (~60–90 seconds of multi-turn audio+text context).
  - Train **3–6 epochs** (~600–1,500 steps on 6 hours of data). Early-stop by **listening** to held-out conversational prompts every 200 steps — audio SFT overfits fast past epoch 8 and loses spontaneous prosodic variety!
- **Hardware & Cost:**
  - **1× H100 (80 GB)** or **1× RTX 4090 (24 GB)** with Unsloth / PyTorch `bf16`: **~45 minutes to 2.5 hours** (`~$5–$15` cloud compute), OR **directly on our 128 GB Apple M5 Max** via MLX LoRA overnight (`$0`).

---

## 5. Phase C — Stage 2 Alignment: Iterative Prosody DPO (Avoid GRPO Collapse!)

Recent 2025–2026 speech RL research revealed a critical trap that separates amateur TTS fine-tunes from Maya-level conversational presence:

> **The GRPO Prosodic Collapse Trap:** Running GRPO / PPO with automatic rewards like **WER/CER** (intelligibility) or **speaker similarity (SIM)** aggressively flattens pitch variance, kills pauses, and eliminates subtle breaths — turning a lively SFT voice back into a monotone robotic newsreader!

### The Solution That Works: Iterative Length-Normalized DPO + WER Floor

1. **Candidate Sampling:** Take 250 diverse conversational prompts (banter, technical debugging, late-night empathy, sarcastic pushback, short fragments like `"Wait, seriously?"`). From the Stage 1 SFT model, sample **4–6 audio takes per prompt** across varied temperatures (`0.65` to `0.95`) and multi-turn contexts.
2. **Automated WER / Artifact Floor (Pre-Filter, NOT the Reward!):**
   - Run `~/.openagents/bin/psionic-parakeet --gpu` on every candidate take.
   - Automatically reject takes with `WER > 0.08`, clipping, trailing hallucinated babble, or dead silence > 1.2s — these become hard negatives (`y_lose`) if paired with a clean expressive take!
3. **Human-in-the-Loop Pairwise Preference Labeling (~200–300 pairs/round):**
   - Add a tiny **A/B Blind Listening tab** right inside our local Sarah Voice Workbench (`http://localhost:5179`) where you hit `1` or `2` (keyboard hotkeys, ~3 seconds per pair = 250 pairs in **15 minutes**!) choosing:
     - **Which take sounds like a real human co-founder in the room?**
     - Penalize: singsong AI cadence, over-eager customer-support cheerfulness, rushed clause stacking, flat robotic endings, unnatural breath cuts.
     - Reward: authentic timing, micro-pauses before punchlines, relaxed vocal weight, crisp conviction, natural warmth.
4. **Length-Normalized DPO Objective:**
   - Optimize DPO on the semantic codebook token sequence $c_0$ (with the frozen SFT checkpoint as $\pi_{\text{ref}}$, $\beta = 0.05\text{–}0.10$, length-normalized log-probs so DPO doesn't bias toward artificially short/clipped utterances):
     $$\mathcal{L}_{\text{DPO}}(\theta) = -\mathbb{E}_{(x, y_w, y_l)}\left[\log \sigma\!\left(\beta \left(\frac{\log \pi_\theta(y_w|x) - \log \pi_{\text{ref}}(y_w|x)}{|y_w|} - \frac{\log \pi_\theta(y_l|x) - \log \pi_{\text{ref}}(y_l|x)}{|y_l|}\right)\right)\right]$$
   - Run **2–3 online rounds** (re-sample from the Round $k$ DPO model, label 200 fresh pairs targeting remaining flaws, update). Research shows 2–3 rounds of 200 human pairs completely eliminates the "AI voice" tell while preserving or improving WER.

---

## 6. Phase D — The OpenAgents Superpower: Acoustic Residual-Stream Persona Vectors + Native `vendor/psionic`

Even live Sesame Maya has a static personality locked into its weights. Because we already proved live **residual-stream persona vector steering** ($h_l \leftarrow h_l + \sum_\tau c_\tau v_{\tau,l}$) works in 2.22s on M5 Max Metal for text (`scripts/sarah-local-voice/persona_vectors.py`), we can take this one step further than Maya:

1. **Acoustic Persona Vectors Inside the Speech Backbone:**
   - Extract contrast-pair activation vectors directly from the **middle layers of the speech transformer** (CSM-1B / Orpheus-3B / Maya1-3B) using paired audio turns of the *same* Sarah voice actress speaking the same sentences in contrastive styles:
     - `v_deadpan_wit` (dry, playful timing vs. earnest literal delivery)
     - `v_late_night_warmth` (soft, unhurried, close-mic breathy warmth vs. crisp daytime briefing)
     - `v_conviction` (firm, grounded pushback vs. hesitant polite hedging)
     - `v_energy` (lively excited pace vs. calm restrained pace)
   - Injecting $h_l \leftarrow h_l + \sum_\tau c_\tau v_{\tau, l}$ during live streaming synthesis gives Sarah **real-time continuous vocal emotion & presence sliders** with zero prompt tokens, zero reload, and zero latency overhead!
2. **Full-Duplex Native `vendor/psionic` Port (`#14635`):**
   - Port the winning 1B–3B speech backbone + Mimi/SNAC streaming decoder + acoustic persona vector addition into native Coax Metal/CUDA kernels under `vendor/psionic/`, paired with `psionic-parakeet --gpu` and `psionic-qwen4-serve` (with its own Qwen4 residual-stream persona vectors) for a **100% native, zero-Python, `$0.00` offline Maya-killer** inside OpenAgents Desktop & iOS!

---

## 7. Concrete Execution Roadmap & Cost Summary

| Milestone | Effort | Est. Cost | Expected Leap Toward Live Maya |
|---|---|---|---|
| **M1: Multi-Turn Acoustic Context + Streaming Mimi + Curated Anchor Clip + User Prosody Features** in `scripts/sarah-local-voice/` | 1–2 days | `$0` | Huge immediate jump: TTFA drops `~2.4s → ~350ms`; Sarah hears and mirrors your vocal energy & affect |
| **M2: 4-Way Local Bake-Off** (`CSM-1B multi-turn` vs `Maya1-3B` vs `Orpheus-3B` vs `Kyutai Moshi` full-duplex on M5 Max 128 GB) | 1–2 days | `$0` | Identifies strongest Apache-2.0 speech base + validates full-duplex System 1 reflex |
| **M3: Open Expressive SFT Prototype** (Expresso + DailyTalk multi-turn LoRA on winning base) | 2–3 days | `$0` (M5 Max) or `~$15` (H100) | Validates full multi-turn SFT + nonverbal tag pipeline end-to-end |
| **M4: Custom Sarah Voice Actress Studio Capture (6 hrs sample-locked dual-track unscripted dialogue) + Single-Persona SFT** | 1 week | `~$1,000–$3,000` (actor + studio) | **The Maya breakthrough (Dessa-ready master archive):** locks unmistakable, warm, witty, commercially clean Sarah voice with overlaps intact |
| **M5: 3 Rounds of Iterative Prosody DPO** (A/B listener inside local Sarah Workbench, 600 total human pairs + Parakeet WER floor) | 3 days | `~$20` compute + ~45 min listening | Eliminates remaining "AI announcer" tells; matches/beats live Maya presence |
| **M6: Full-Duplex System 1 Reflex (Moshi/Dessa-style dual-track) + Acoustic Persona Vectors + Native `vendor/psionic` Metal Port** | 2–3 weeks | `$0` | Mid-sentence laughs/backchannels + real-time vocal steering sliders + native offline OpenAgents Desktop/iOS shipping (with full System 2 coding/memory intact) |

---

## References

- Block, Inc. / Team Dessa (Oct 2026), *[Dessa — the Conversation Model trained only on speech](https://block.xyz/dessa)* — Zero-text full-duplex dual-track speech-to-speech model trained on a single NVIDIA GB200 NVL72, faster than real time locally on Apple M4 Max.

- Sesame AI (Feb 2025), *"Crossing the Uncanny Valley of Conversational Voice"* — CSM-1B/3B/8.3B architecture, Mimi split-RVQ 12.5 Hz tokenization, 1/16th decoder compute amortization, multi-turn interleaved audio+text context.
- Kyutai (2024–2025), *Moshi & Mimi Neural Audio Codec* — 12.5 Hz semantic+acoustic split-RVQ codec and streaming decoder.
- Maya Research (2025), *Maya1 (`maya-research/maya1`)* — 3B Apache-2.0 Llama+SNAC 24 kHz expressive conversational TTS with 20+ inline paralinguistic tags.
- Canopy Labs (2025), *Orpheus TTS (`canopylabs/orpheus-3b-0.1-ft`)* — 3B Apache-2.0 streaming speech-LLM with preference alignment and tag-guided emotion.
- Speech RL / Prosody Alignment Literature (2025–2026) — Empirical findings on GRPO reward-hacking prosodic collapse under WER/SIM rewards vs. length-normalized Iterative DPO with small human preference batches (~200 pairs/round).
- Anthropic / Chen et al. (2025), *Persona Vectors* — Contrast-pair residual-stream activation extraction and additive steering extended here from text LLMs to speech-language backbones.
- Open Expressive Conversational Datasets — Meta *Expresso* (47h improvised dialogue + 26 styles), Meta *EARS* (100h anechoic nonverbals), *DailyTalk* (20h two-speaker dialogue).
