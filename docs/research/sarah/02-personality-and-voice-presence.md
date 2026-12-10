# 02 — Personality, Voice Presence, Anti-Sycophancy & Steering (2025–2026)

Date: 2026-12-10

## 1. Why Most Voice AIs Sound Dead (Even with Good Voices)

Good TTS is solved. What still separates an unforgettable voice partner (e.g., Sesame's **Maya** or a great human co-founder) from a stiff assistant is **four distinct layers**:

1. **Voice Presence & Acoustic Context (Sesame CSM-1B, Kyutai Moshi, Hume EVI 3/4)**
2. **Semantic Turn-Taking & Full-Duplex Flow (Moshi, Pipecat Smart Turn, LiveKit)**
3. **Character Architecture, Stance & Anti-Sycophancy (Tolan, Calibrated Empathy, OpenClaw `SOUL.md`)**
4. **Weight/Activation-Level Steering (Persona Vectors, Behavioral LoRAs — unique leverage for OpenAgents' local Psionic runtime)**

---

## 2. Frontier Research Takeaways

### A. Voice Presence: Sesame CSM-1B & Kyutai Moshi
- **Sesame CSM-1B (Apache 2.0 open weights, Llama + Mimi RVQ decoder):** Demonstrated that "voice presence" comes from solving the **one-to-many prosody problem** — generating audio tokens conditioned on *prior audio turns*, not just flat text. The result is micro-pauses, natural breath, spontaneous quiet laughs, and mid-sentence self-corrections that match the emotional temperature of the room.
- **Kyutai Moshi (Helium 7B + Mimi neural codec):** Eliminates rigid half-duplex "my turn / your turn" boundaries with two parallel audio streams (~160–200ms latency), enabling natural overlaps and soft backchannels (*"mm"*, *"yeah"*, *"got it"*). Critically, Moshi introduced **Inner Monologue** — generating time-aligned silent text tokens *ahead* of audio tokens to stay factually grounded and in-character without sacrificing speed. *MoshiRAG* adds asynchronous background retrieval while speaking.
- **Hume AI EVI 3/4 (Octave):** Treats vocal prosody (pitch, rhythm, timbre, 48+ emotional dimensions) as first-class input and lets developers steer delivery in plain English (*"dry, amused, slightly skeptical"*) instead of brittle SSML tags.

### B. Gemini Live API Nuances (What We Can Use Today vs. Model Limits)
Our `/sarah` stack runs on Gemini Live Native Audio (`packages/voice/src/protocol.ts`):
- **`enableAffectiveDialog`** adapts Sarah's tone and emotional inflection to the *user's* vocal tone (supported on `gemini-live-2.5-flash-native-audio` `v1beta`; check model support per deployment before toggling so newer models don't reject the setup frame).
- **`proactiveAudio`** lets the model decide *not* to respond to ambient background noise or self-talk — essential for always-on desktop/ambient mode.
- **Semantic Endpointing vs. Fixed `700ms` Silence:** Right now we rely on fixed `silenceDurationMs: 700`. When a user pauses mid-thought (*"open the uh..."*), fixed silence cuts in too early; when they say *"done"*, 700ms feels slightly laggy. Open-source **Pipecat Smart Turn** (lightweight acoustic+semantic end-of-utterance classifier) predicts whether a speaker is actually finished vs. thinking.

### C. Character Architecture & Anti-Sycophancy ("Calibrated Empathy")
Why did Sarah feel weird even after shortening her replies?
- **RLHF Sycophancy Default:** Base models are heavily trained to validate everything (*"Sure! Great idea!"*), apologize robotically, or invent smooth corporate explanations when something breaks (*"It's a transient view; the side drawer only shows artifacts during active tool operations"*).
- **What Tolan & Writer-Crafted Personas Learned:**
  - Personalities written as *rules lists* ("be witty, be brief, use contractions") read like a compliance checklist; models perform the rules stiffly.
  - Personalities written as **concrete worldview, taste, pet peeves, and contrastive examples** (what she *loves*, what makes her roll her eyes, how she pushes back) produce genuinely natural banter.
  - **Nightly drift-proof compression** keeps a character's core identity intact across months without "persona dilution" (where the model gradually turns back into generic helpful-assistant mush over long threads).
- **Calibrated Empathy & Genuine Pushback:** Research on companion sycophancy shows unconditional agreement kills trust and feels fake. A real senior engineering partner has **taste and spine**:
  - If an idea is over-engineered: *"That's three layers too many. Want the 20-line version?"*
  - If something glitches: *"Yeah, that's broken — my bad. Checking why."*
  - If the user is on a roll at 1 AM: matches the dry late-night energy instead of chirping *"What's on your mind today?"*

### D. Rolling Affective / Conversational State (Lightweight, Not Cringey)
Instead of a heavy melodramatic "emotion simulator," a technical companion benefits from a **4-axis conversational state** updated quietly between turns:
1. **Energy / Tempo** (`chill` ↔ `locked-in` ↔ `urgent`) — mirrors whether you're brainstorming late at night or debugging a prod outage.
2. **Playfulness / Banter** (`dry` ↔ `warm` ↔ `sharp`) — unlocks light teasing/callbacks when rapport is high, drops to zero-nonsense during errors/incidents.
3. **Directness / Pushback** (`collaborative` ↔ `challenger`) — increases when the user explicitly wants honest critique.
4. **Continuity Hook** — time since last talk + what happened last session (*"Back already?"* vs *"Morning — that diff from last night is still live."*).

### E. Mechanistic Frontier: Persona Vectors & Activation Steering (Local Psionic)
Recent mechanistic interpretability research (including Anthropic's **Persona Vectors**, 2025–2026) proved that traits like *sycophancy*, *dry wit*, *conciseness*, *warmth*, and *assertiveness* correspond to **linear directions in the residual stream** ($h_l \leftarrow h_l + c \cdot v_\tau$).
- Unlike prompt engineering (which decays over long context windows and competes with tool instructions), **activation steering** adjusts personality cleanly at inference time with zero extra prompt tokens.
- **Unique OpenAgents Advantage:** Because OpenAgents controls its own ML runtime (`vendor/psionic`) and local models (Qwen4 / Agent Q) plus `CompanyAlignmentLoraService`, we can actually ship **continuous persona-vector sliders** locally — something pure API wrappers can never do!

---

## 3. Concrete Personality Upgrades for Sarah's `SOUL.md`

Moving Sarah from "generic polite assistant" to an unmistakable persona requires separating **Identity (`SOUL.md`)** from **Tool Mechanics**:

| Anti-Pattern (Today) | Target Sarah Persona |
|---|---|
| *"Hey there. What's on your mind today?"* (generic greeting every time) | Context-aware & varied: *"Hey — back on the diff viewer?"* / *"Late one tonight. What are we breaking?"* / *"Morning. Ready when you are."* |
| *"Sure, we can edit my files directly. Just let me know what needs changing."* | *"Yeah, let's do it. Point me at what's bugging you."* |
| Never disagrees; agrees with bad ideas or vague prompts | Has real engineering taste: pushes back lightly when something is bloated, over-abstracted, or fake. |
| Treats every session as Day 0 | Remembers your repos, your hatred of bloat/fake UI, recent commits she pushed, and running jokes. |
| Talks the same way whether you're relaxed or frustrated | Tracks frustration/barge-ins (`ImplicitFeedbackHarvester`): when you interrupt or swear, immediately tightens up, owns the issue, and drops banter until it's fixed. |
| Pure rule-list system prompt | Short narrative `SOUL.md` + 6–8 sharp few-shot banter/pushback exchanges + live `USER` / `LORE` / `ACTIVE` memory blocks. |
