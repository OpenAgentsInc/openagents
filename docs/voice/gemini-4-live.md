# Gemini 4 Live & Gemini 4 Live Translate Summary

> Announced by Google on **December 2, 2026** ([blog post](https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-4-live-gemini-4-live-translate/)). Succeeds `gemini-3.8-live` and `gemini-3.5-live-translate-preview`.

## Models at a Glance

| Model | Model ID | Primary Use Case | Latency Improvement | Availability (as of Dec 2, 2026) |
| --- | --- | --- | --- | --- |
| **Gemini 4 Live** | `gemini-4-live` | Real-time conversational voice + vision agents with tool use | **>3x faster** Time to First Audio (**0.39s**, down from >1s on Gemini 3.8 Live) | Preview today in Google AI Studio, Gemini Live API, Antigravity, Gemini app; rolling out in Search Live; intelligent eyewear Dec 10. Enterprise / Vertex AI ("Gemini for business via API") **coming soon**. |
| **Gemini 4 Live Translate** | `gemini-4-live-translate` | Continuous speech-to-speech live translation across 70+ languages (4,900+ pairs) | **~2x faster** start offset (**<2s**, down from >3s on Gemini 3.5 Live Translate) | Today in Google AI Studio, Gemini Live API, Google Translate (Android/iOS), Google Meet (eligible tiers), intelligent eyewear (U.S. & Korea). Enterprise API **coming soon**. |

---

## Gemini 4 Live (`gemini-4-live`)

A unified real-time audio/multimodal model on the [Gemini Live API](https://ai.google.dev/gemini-api/docs/live-api) that combines low-latency dialogue with configurable background reasoning on a single endpoint.

### Key Capabilities

- **Adjustable `thinking_level` on one endpoint:**
  - **Fast default** (omit `thinking_level` or set `MINIMAL`): Lowest latency (0.39s TTFA). Supports both `NON_BLOCKING` and `BLOCKING` function calls as well as function response scheduling.
  - **Deeper thinking** (`LOW`, `MEDIUM`, `HIGH`): Runs background reasoning for multi-step tasks while acknowledging the user immediately and narrating progress. Reaches **79.6% on Tau Voice v2** (up from 65.1% on Gemini 3.8 Live). Requires `NON_BLOCKING` function declarations and `server_content.interaction_status` tracking (`BLOCKING` calls and function response scheduling are not supported in deeper thinking modes).
- **2,000+ Expressive Preset Voices:** Browsable in Google AI Studio or selectable directly in the Live API (`speechConfig`). Designed voices are not supported on `gemini-4-live`.
- **Custom Voice Replication (Tier 3):** Available to Tier 3 Gemini API projects with verbal consent verification and safety guardrails ([voice replication docs](https://ai.google.dev/gemini-api/docs/voice-replication)).
- **Proactive Video (Preview):** Analyzes a live camera or screen stream and speaks up automatically when the scene changes without waiting for a user prompt. Leads reported streaming systems on `OmniInteract` and `ProactiveVideoQA`.
- **Mid-Session Context Updates:** `send_context_update` updates system instructions and available tools mid-session without tearing down the WebSocket.
- **Upgraded Voice & Conversation Controls:** Native barge-in (interruptions), affective dialog (tone/style matching), upgraded telephony Voice Activity Detection (VAD), dual input/output audio transcripts, and built-in SynthID watermarking on all generated audio.

---

## Gemini 4 Live Translate (`gemini-4-live-translate`)

A dedicated real-time speech-to-speech interpreter across **70+ languages (4,900+ language pairs)**, evaluated on FLORAS, ACL 60/60, and MCIF benchmarks (S2S AutoMQM, UTMOSv2, WavLM Similarity/Consistency, Start Offset, S2S YAAL).

### Key Capabilities

- **Under-2-second start offset:** Cuts initial wait time nearly in half while maintaining strong accuracy on structurally divergent language pairs (e.g., English ↔ Hindi).
- **Instant Voice Mirroring or Fixed Preset Voice:** Defaults to instant voice replication that preserves the speaker's tone, pitch, and pacing; optionally accepts any of the 2,000+ preset voices via `speechConfig` (custom Voices API voices via `POST /v1beta/voices` are not supported).
- **Improved Echo Reduction:** Better suppresses self-retranslation when playing audio out loud on phone speakers or wearables.
- **Modalities:** Speech audio input → translated speech audio + text transcript output.

---

## Technical Specifications (Gemini Live API)

- **Protocol:** Stateful WebSocket (`wss://`).
- **Audio Input:** Raw 16-bit PCM, 16 kHz, little-endian.
- **Audio Output:** Raw 16-bit PCM, 24 kHz, little-endian.
- **Visual Input (`gemini-4-live`):** JPEG frames at ≤ 1 FPS (camera or screen share).
- **Client Security:** Direct client-to-server WebSocket connections are recommended for lowest latency using short-lived [ephemeral tokens](https://ai.google.dev/gemini-api/docs/live-api/ephemeral-tokens) minted by the backend (never raw API keys in clients).
- **Partner WebRTC / Telephony Integrations:** Official integrations available for LiveKit, Agora, Stream (Vision Agents), Pipecat, Fishjam, and Voximplant.
- **Safety & Provenance:** Every generated audio stream carries an imperceptible [SynthID](https://deepmind.google/science/synthid/) watermark. Full evaluations and safeguards are documented in the [Gemini 4 Audio Model Card](https://deepmind.google/models/model-cards/gemini-4-audio).

---

## Links

- Announcement: https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-4-live-gemini-4-live-translate/
- Live API Overview: https://ai.google.dev/gemini-api/docs/live-api
- `gemini-4-live` Docs: https://ai.google.dev/gemini-api/docs/models/gemini-4-live
- `gemini-4-live-translate` Docs: https://ai.google.dev/gemini-api/docs/models/gemini-4-live-translate
- Live API Capabilities: https://ai.google.dev/gemini-api/docs/live-api/capabilities
- Thinking in the Live API: https://ai.google.dev/gemini-api/docs/live-api/thinking
- Live Translation Guide: https://ai.google.dev/gemini-api/docs/live-api/live-translate
- Ephemeral Tokens: https://ai.google.dev/gemini-api/docs/live-api/ephemeral-tokens
- Model Card: https://deepmind.google/models/model-cards/gemini-4-audio
- Example Apps: https://github.com/google-gemini/gemini-live-api-examples
