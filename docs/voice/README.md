# OpenAgents & Psionic Voice Documentation

Canonical specifications and references for on-device dictation, hardware-AEC audio, real-time duplex voice calls, and speech model execution across **Psionic Code Mobile** (`apps/psionic-mobile`), **Psionic Code** (`apps/psionic-code`), and **OpenAgents**.

## Specifications

- **[Psionic Code Mobile — Native Voice & On-Device Dictation Specification](psionic-mobile-native-voice-spec.md)** — Complete iOS (`18+` / `26+`) and Android (`10+ / API 29+`, including zero-GMS GrapheneOS/AOSP) architecture for Hex-grade hold-to-talk / tap-to-toggle local dictation, quantized `.pq8` / `ggml` **Psionic Parakeet & Whisper** execution (`PROT_READ` `0 B` Jetsam clean mmap + Metal / ARM64 `dotprod` NEON), repo-aware transducer vocabulary rescoring (`vocab.coax` / `rescore.coax`), `#authority` `surface_locked` cleanup + `FeZealotQ8` `ZCT1` cartridge integration, explicit zero-silent-fallback remote routing, and 120 Hz `CoalesceGpuCompositor` full-screen hands-free Voice Calls.

## Companion Components & References

- **Shared Cloud & Local CSM Voice SDK:** [`packages/voice/`](../../packages/voice/README.md) (`@openagentsinc/voice` — Effect v4 `gemini-4-live` via `https://openagents.com/api/v1` and local `psionic-csm` streaming TTS).
- **Psionic Speech Recognition Engines (`vendor/psionic`):**
  - [`vendor/psionic/psionic/docs/parakeet.md`](../../vendor/psionic/psionic/docs/parakeet.md) — Clean-room Coax FastConformer + TDT v3 (`parakeet-tdt-0.6b-v3`), 4-nat forward-sum vocabulary rescoring, and `nemotron-speech-streaming-en-0.6b` causal RNNT streaming.
  - [`vendor/psionic/psionic/docs/transcribe.md`](../../vendor/psionic/psionic/docs/transcribe.md) — Clean-room Coax quantized `ggml` Whisper (`tiny`–`large-v3-turbo`) on Metal and CPU NEON.
  - `vendor/psionic/psionic/lib/{voice-pipeline,voice-steer}.coax` — `#authority` `10 ms`-tick speculative partial-transcript prefill (`vp-pipeline-v1`) and cost-calibrated turn-end / barge-in steering (`vs-steer-v1`).
- **Mobile Architecture & Coalesce Framework:**
  - [`docs/mobile/psionic-code-mobile-spec.md`](../mobile/psionic-code-mobile-spec.md)
  - [`docs/mobile/coalesce-spec.md`](../mobile/coalesce-spec.md) — unifies Native Voice (`#15077`), Psionic, **Effect-in-Coax**, and **3-tier Coax UI/3D rendering** (including Tier-3 cross-platform GPUI-style Pure-GPU HUDs with `0` WebView RAM for Pair & full-screen Voice Calls)
  - [`docs/architecture/2026-12-24-effect-in-coax-and-coalesce-3d-ui-spec.md`](../architecture/2026-12-24-effect-in-coax-and-coalesce-3d-ui-spec.md) — companion Effect-in-Coax (`#service`/`#layer`/`#provide`, `#budget(heap_allocs = 0)`) & 4-phase Coax 3D `slab` specification
  - [`docs/mobile/pure-gpu-pair-hud-spec.md`](../mobile/pure-gpu-pair-hud-spec.md) — shipped zero-WebKit Pure-GPU Pair HUD reference (`0.7.0` build `12`) and cross-platform backend table
