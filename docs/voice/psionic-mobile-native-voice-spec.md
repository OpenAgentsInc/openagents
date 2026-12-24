# Psionic Code Mobile — Native Voice & On-Device Dictation Specification

- **Status:** Architecture & Engineering Specification (`Waves V1–V4` — Tracked in Epic [`#15077`](https://github.com/OpenAgentsInc/openagents/issues/15077): [`#15073`](https://github.com/OpenAgentsInc/openagents/issues/15073), [`#15074`](https://github.com/OpenAgentsInc/openagents/issues/15074), [`#15075`](https://github.com/OpenAgentsInc/openagents/issues/15075), [`#15076`](https://github.com/OpenAgentsInc/openagents/issues/15076))
- **Date:** `2026-12-24`
- **Target Applications:** **Psionic Code Mobile** (`apps/psionic-mobile` `v0.7.x` — iOS `18.0+` / `26.0+` & Android `10+ / API 29+` `arm64-v8a`, **Zeratul Mode ONLY** via `zeratulMode.ts`; legacy Full Mode `composerBar.ts` is being retired and receives zero new voice UI)
- **Shared Native Substrates:** `runtime/local/mobile/` (`#authority` Coax → C11 `libpsionic_mobile_core.{a,so}`), `vendor/psionic/psionic/lib/{parakeet,whisper,incremental,voice-pipeline,voice-steer}` (`@psionic/*`), `apps/psionic-mobile/native-zealot/` (`FeZealotQ8` + `ZCT1` cartridges), and Coalesce's `120 Hz` 3-tier GPU stack (`CoalesceGpuCompositor` Tier-2 underlay + Tier-3 `mode: "pure-gpu"` Coax 3D HUD — see [coalesce-spec.md](../mobile/coalesce-spec.md) and [2026-12-24-effect-in-coax-and-coalesce-3d-ui-spec.md](../architecture/2026-12-24-effect-in-coax-and-coalesce-3d-ui-spec.md))
- **Reference Benchmarks:** Incorporates every verified mobile/desktop voice invariant from `anomalyco/hex` (`v3.9.1` @ `08619739`, `HEX-01`..`HEX-22`), `anomalyco/opencode-mobile` (`ios/v0.575.12` @ `d69d73f`, `OVGAP-01`), and historical `Coder` local Parakeet dictation (`#12665`–`#12673`).

---

## 1. Problem Statement & Core Invariants

As of `origin/main` (`a2f6d4d1cb`, `0.7.0` build `11`), `apps/psionic-mobile` ships hardware-AEC full-duplex capture (`AudioDuplexHost.swift` / `AudioDuplexHost.kt`) and `#authority` Coax Q15 VAD / echo barge-in (`runtime/local/mobile/voice-vad.coax`), **but `AudioDuplexHost` only streams base64 PCM16 over WebSocket to a remote endpoint** (`wss://openagents.com/api/v1/realtime` or a paired workstation). It has **zero on-device speech-to-text**, no Hex-style hold-to-talk / tap-to-toggle composer dictation, no offline/Airplane-mode recognition, and no repo-symbol biasing. Meanwhile, Zeratul Mode's empty state literally invites the user: *"Speak, and Zeratul shall act."* (`zeratulMode.ts:26`).

This specification defines **Coalesce Native Voice**: a Hex-grade, local-first native voice stack built **100% inside Psionic Code Mobile** across iOS and Android under seven non-negotiable invariants:

1. **Local-First & Offline-Capable by Default:** Holding or tapping `Mic` in the composer transcribes speech **on the phone** with zero network traffic, working identically on Airplane mode, subway tunnels, and zero-GMS **GrapheneOS / AOSP** devices.
2. **Zero Audio Persistence & Immediate Zeroization:** Raw PCM lives strictly in a bounded native ring buffer (`<= 60 s` = `1,920,000` `s16le` bytes at `16 kHz`) and is explicitly zeroized (`pmc_voice_clear`) after transcription, cancellation (`✕`), or app backgrounding. Audio never touches `WKWebView` / Android `WebView` JS heaps, `localStorage`, diagnostic logs, or iCloud / Auto Backup.
3. **Dictation Inserts Drafts by Default (`bypassPermissions` Safe):** Composer dictation inserts text at the active `<textarea>` selection (`setRangeText`, preserving cursor, surrounding text, and 1-tap `Undo dictation`) without clobbering DOM IME ownership (anti-`3470da0bd7`). In Zeratul Mode, an optional user toggle (**Send on release**, default `off`) enables 1-gesture hold-speak-release dispatch under Psionic Code's standard `bypassPermissions` (`allow-all`) default.
4. **First-Party `#authority` Coax + Psionic Kernels Only:** All VAD, timeline gating, resamplers, mel frontends, FastConformer/Whisper encoders, TDT/beam decoders, transducer vocabulary rescoring (`vocab.coax` / `rescore.coax`), and `surface_locked` code-cleanup rules live in Coax (`vendor/psionic/` + `runtime/local/mobile/`), compiled to C11 + Metal (`coax metal-compute`) on iOS and C11 + ARM64 `armv8.2-a+dotprod` NEON (plus optional Vulkan) on Android. **Zero** third-party `transcribe.cpp`, `ggml`, `FluidAudio`, or `sherpa-onnx` C++/Rust forks are linked.
5. **Zero-Jetsam `PROT_READ` Clean `mmap` + `150 ms` Background GPU Drain:** Reuses `ZealotGymHost`'s proven mobile ML contract: weights are verified once against `#authority` SHA-256 + byte-count pins, mapped `PROT_READ, MAP_PRIVATE` (`0 B` against iOS XNU Jetsam `phys_footprint`), admitted through `pmc_voice_admit_jetsam_headroom`, and drained off Metal within `150 ms` on `UIApplication.willResignActiveNotification` (falling back to NEON to finish `< 1 s` in-flight decodes without `0xdead10cc` kills).
6. **Coexisting Remote Routing with Zero Silent Fallback (`HEX-03`):** Users may explicitly opt into remote transcription via their **authenticated paired workstation** (`LAN / Tailscale / Blind TLS`) or **OpenAgents Cloud** (`https://openagents.com/api/v1/audio/transcriptions`). Per `AGENTS.md`, **100% of cloud inference routes through `https://openagents.com/api/v1`** (zero direct `generativelanguage.googleapis.com`, `api.openai.com`, `deepgram`, or `elevenlabs` calls). When remote routing is explicitly enabled and unreachable, it fails visibly with a 1-tap `"Transcribe on device"` button—never silently switching backends behind the user's back.
7. **All Inside `apps/psionic-mobile` (8-Root Repo Invariant `#14812`):** Every Swift, Kotlin, JNI, Metal, C11, and `@openagentsinc/ui` Darklit v2 (`<= 35w`) surface lives inside `apps/psionic-mobile/`, `runtime/local/mobile/`, `packages/{shared,voice}/`, and `protocols/proto/mobile/`—adding zero root directories and zero bytes to the standalone `psionic-code` CLI. System-wide quick triggers (iPhone Action Button `AppIntent`, Control Center Widget, Android `TileService` Quick Settings sheet) launch straight into `PsionicMobile` without shipping a separate QWERTY keyboard replacement app.

---

## 2. Current Baseline vs. Target Parity (`Hex` `v3.9.1` & `OpenCode Mobile` `v0.575.12`)

| Capability | Current `psionic-mobile` (`0.7.0` b11) | `anomalyco/hex` (`v3.9.1` iOS + Android) | Target `psionic-mobile` (`Waves V1–V4`) |
| :--- | :--- | :--- | :--- |
| **Audio Capture & Hardware AEC** | **Shipped** (`AudioDuplexHost.{swift,kt}`: `AVAudioEngine` VoiceProcessingIO; Android `VOICE_COMMUNICATION` + `AcousticEchoCanceler`) | `AVAudioEngine` (iOS) / `AudioRecord` + HFP/BLE (Android) | **Reused & unified** in `PsionicVoiceHost.{swift,kt}` with lossless `60 s` native ring buffer + Bluetooth HFP/BLE hot-swap |
| **On-Device Offline Dictation** | **Missing** (WebSocket-only) | **Shipped** (iOS: `SpeechTranscriber` / Parakeet v2; Android: Whisper tiny/small Q5_1 + Parakeet 110M Q8_0) | **Shipped:** Day-0 iOS system bootstrap + bundled/1-tap quantized **Psionic Parakeet 110M `.pq8`** (`~118 MB`) & **Whisper Small `q5_1`** (`~182 MB`) |
| **Hold-to-Talk & Tap-to-Toggle UX** | **Missing** (sheet toggle only) | **Shipped** (`450 ms` pre-roll, `300 ms` hold, `200 ms` tail, `✓` / `✕` cancel-in-flight, `KEEP_SCREEN_ON`, `1 m` cap) | **Shipped** in **Zeratul Mode** (`zeratulMode.ts`: morphing `Mic ↔ Send` + inline Dot-Scope + `✕` / `✓`) |
| **Code & Repo Vocabulary Bias** | **Missing** | Static `.hexwords` + `transcribe.cpp` RNN-T boost | **Psionic Ahead:** Live top-64 workspace filenames/symbols + `vocabulary.tsv` fed into `#authority vocab.coax` / `rescore.coax` (4-nat TDT forward sum) |
| **Post-ASR Filler & Self-Repair Cleanup** | **Missing** | Desktop `CleanupTaggerV3.1` (`27–30 MB` ONNX/CoreML); mobile regex rules | **Psionic Ahead:** `#authority dictation-cleanup.coax` (`surface_locked` code/flag/negation vetoes) + `1.75 MB` `oa.zealot.dictation-clean.v1.zct1` on already-resident `FeZealotQ8` (`0 MB` extra backbone!) |
| **Full-Screen Duplex Voice Call** | Partial (`voiceAndMcpSheet.ts` + WS PCM) | None (dictation/meetings only) | **Shipped (`OVGAP-01`):** Pure-OLED full-screen call sheet + `CoalesceGpuCompositor` `120 Hz` `LivingOrb` + `< 250 ms` barge-in + `Share Screen Once` consent |
| **GrapheneOS / Zero-GMS Android** | Works only online | **Shipped** (bundled Whisper tiny + Wi-Fi Range `ModelStore`) | **Shipped** (zero `android.speech.SpeechRecognizer` dependency; pure NDK C11/NEON + `noBackupFilesDir` `ModelStore`) |

---

## 3. Architectural Evaluation: Selecting the Optimal Mobile Speech Stack

### 3.1 Why Three Candidate Shortcuts Fail

1. **Reject OS-Only Speech APIs (`SFSpeechRecognizer` / Android `SpeechRecognizer`) as Primary Engine:**
   - On Android, `android.speech.SpeechRecognizer` delegates to Google Speech Services (`GMS`): it is **completely absent on GrapheneOS / de-Googled AOSP**, varies wildly across OEM ROMs, cannot guarantee audio stays offline on older API levels, and mangles snake_case/camelCase/CLI flags with zero transducer vocabulary biasing.
   - On iOS, `SpeechTranscriber` requires `iOS 26+`, while `SFSpeechRecognizer` (`iOS 18–25`) enforces undocumented ~60 s session throttling and offers no token-level logit rescoring.
   - *Correct Role:* Use `SpeechTranscriber` (`iOS 26+`) / `SFSpeechRecognizer` (`requiresOnDeviceRecognition = true`, `iOS 18–25`) **strictly as an optional `0 MB` Day-0 instant bootstrap on iOS** before the user's `118 MB` Psionic Parakeet pack finishes downloading on Wi-Fi. Never use `android.speech.SpeechRecognizer`.
2. **Reject Linking Third-Party `transcribe.cpp` / `FluidAudio` / `sherpa-onnx`:**
   - Violates `AGENTS.md` (*Coax is canonical for Psionic ML & `#authority`; C = platform effects only*), duplicates `~120K` LOC of C++/CoreML/ONNX runtime alongside `pmc_zealot`, and sacrifices bitwise/reference parity with `vendor/psionic`.
3. **Reject Shipping Desktop Unquantized `parakeet-tdt-0.6b-v3` F32 (`2.51 GB`) to Phones:**
   - Desktop `psionic-parakeet` maps `2,508,311,120` bytes of F32 weights (`parakeet.md:34`). Alongside `WKWebView` + `FeZealotQ8` (`95.2 MB`), `2.51 GB` exceeds cellular/Wi-Fi onboarding budgets and risks page-thrash / LMK eviction on 6–8 GB mobile devices.

### 3.2 Selected Architecture: Quantized `.pq8` / `ggml` Coax Speech Packs + Shared `FeZealotQ8` Backbone

We unify mobile speech around **the exact same Coax + C11 + Metal/NEON runtime architecture already proven in production by `ZealotGymHost` (`#15059`)**:

| Tier | Pack ID | Architecture & Quantization | Disk / Clean `mmap` | Peak Dirty Scratch | Languages & Role | Target 5 s Clip Latency |
| :--- | :--- | :--- | ---: | ---: | :--- | ---: |
| **Tier 0 (iOS Day-0)** | `apple-system-ondevice` | `SpeechTranscriber` (iOS 26+) / `SFSpeechRecognizer` (`requiresOnDeviceRecognition = true`, iOS 18–25) | `0 MB` | `< 15 MB` | System locales; active **only** until Tier 1/2 is installed (refuses if `supportsOnDeviceRecognition == false`) | `< 120 ms` (streaming) |
| **Tier 0 (Android Offline Floor)** | `psionic-whisper-tiny-q5_1` | `@psionic/whisper` (`ggml` `q5_1`, `39M` params) | `31.2 MB` | `~42 MB` | 99 languages; ultra-light instant download (even over cellular) or optional APK asset flavor so Airplane-mode works immediately | `< 220 ms` (ARM64 NEON) |
| **Tier 1 (Default Recommended)** | **`psionic-parakeet-tdt-110m-q8`** | `@psionic/parakeet` FastConformer + TDT (`d=512, L=17`, `114M` params, symmetric `.pq8` int8 + fp16 block-32 scales) | **`118.4 MB`** | **`~46 MB`** | **Default English & Code** (`26×` faster CPU than `whisper-small` on short clips; full `#authority` 4-nat `vocab.coax` rescoring) | **`< 75 ms` (iOS Metal)** / **`< 175 ms` (Android `dotprod` NEON)** |
| **Tier 2A (Multilingual Default)** | **`psionic-whisper-small-q5_1`** | `@psionic/whisper` (`ggml` `q5_1`, `244M` params, beam-5 + 3 ms window-0 lang-ID + `--words` bias) | **`181.9 MB`** | **`~110 MB`** | **99 languages + Speech→English translation** (`5.26%` WER on 40-clip mobile benchmark) | `< 160 ms` (iOS Metal) / `< 420 ms` (Android NEON/Vulkan) |
| **Tier 2B (Pro Multilingual)** | `psionic-parakeet-tdt-0.6b-v3-q8` | `@psionic/parakeet` (`d=1024, L=24`, `600M` params, `.pq8` quantized from pinned `541d1f99`) | `614.8 MB` | `~92 MB` | **25 European languages** auto-detect (`avail_headroom >= 1.2 GB` gate: iPhone 15 Pro+ / M-iPad / `>= 8 GB` Android) | `< 140 ms` (iOS Metal) / `< 380 ms` (Android) |
| **Tier 3 (Wave V4 Causal Live)** | `psionic-nemotron-streaming-en-q8` | `@psionic/incremental` (`nemotron-speech-streaming-en-0.6b` `.pq8`, `160 ms` causal chunks, 70-row KV + 8-row conv cache) | `598.0 MB` | `~64 MB` | True causal `160 ms` live partial words on high-headroom devices (Waves V1–V3 emit `650 ms` yielding sliding-window partials on Tier 1) | `< 35 ms` / `160 ms` chunk |

**Why `.pq8` (Block-32 Symmetric INT8 + FP16 Scale) Is Ideal:**
- Identical memory layout and dequantize-dot SIMD/Metal primitives to `FeZealotQ8` (`.zq8` in `apps/psionic-mobile/native-zealot/pmc_zealot.c` & `pmc_zealot_metal.m`: `vdotq_s32` on ARMv8.2 `+dotprod` and Metal simdgroup matrix/vec4 kernels).
- Shrinks `parakeet-tdt-0.6b-v3` `4×` (`2.51 GB → 615 MB`) and `parakeet-tdt_ctc-110m` to `118 MB`, mapped `PROT_READ, MAP_PRIVATE` so XNU/Linux can evict and page-in clean weight pages with **`0 B` Jetsam dirty cost**.
- Moving Parakeet's TDT decoder onto Metal (`device-tdt.coax` ported from CUDA to `coax metal-compute`) eliminates the `559 ms` Mac CPU-decoder bottleneck noted in `vendor/psionic/psionic/docs/verification/parakeet-2026-11-02/optimization/README.md`, comfortably beating the `< 300 ms` key-release-to-text target on iPhone.

---

## 4. End-to-End System Topology

```mermaid
flowchart TB
  subgraph UI["@openagentsinc/ui WebView (Zeratul Mode ONLY — Full Mode Retiring)"]
    ZCOMP["Zeratul Composer (Morphing Mic <-> Send + Hold/Tap Dot-Scope Strip)"]
    VCALL["Zeratul Full-Screen Voice Call Overlay (OVGAP-01: Captions + Mute/Cam/End)"]
    VSET["Zeratul Voice Drawer (Local Pack, Language, Style, Vocabulary, Explicit Remote)"]
  end

  subgraph HOST["Thin Native OS Host: PsionicVoiceHost.{swift,kt}"]
    AUD["Hardware-AEC 16kHz Capture & 24kHz Playback\n(AVAudioEngine VoiceProcessingIO | AudioRecord VOICE_COMMUNICATION + AEC)"]
    RING["60s Lock-Free Native PCM Ring Buffer\n(450ms Pre-Roll · 300ms Hold · 200ms Tail · 120ms Cue Zeroing)"]
    MSTORE["Resumable Wi-Fi Range ModelStore\n(noBackupFilesDir / ExcludedFromBackup + SHA-256 Pin Gate)"]
    GPU["CoalesceGpuCompositor (120Hz MTKView / AGSL)\ngpu.surface.set: dot_scope | voice_orb"]
  end

  subgraph COAX["libpsionic_mobile_core.{a,so} (#authority Coax + Psionic Metal/NEON)"]
    VAD["voice-vad.coax + voice-pipeline.coax + voice-steer.coax\n(Q15 RMS, 120-250ms Echo Barge-In, Speculative Partial Prefill)"]
    ASR["pmc_voice_asr (Single-Owner Worker)\n• Parakeet 110M / 0.6B .pq8 (Metal + ARM64 dotprod NEON)\n• Whisper tiny/small q5_1 + 3ms Lang-ID Probe"]
    VOCAB["vocab.coax + rescore.coax (#authority)\nTop-64 Repo Symbols + vocabulary.tsv (4-nat TDT Rescore)"]
    CLEAN["dictation-cleanup.coax (#authority surface_locked Vetoes)\n+ Optional 1.75MB oa.zealot.dictation-clean.v1.zct1 on FeZealotQ8\n+ Zealot-Redact (<|q:redact|>)"]
  end

  subgraph REMOTE["Explicit Opt-In Remote Targets (0 Silent Fallback)"]
    PAIR["Paired Workstation psionic-code\n(LAN / Tailscale / Blind TLS: /api/voice/transcribe & /realtime)"]
    CLOUD["OpenAgents Cloud ONLY\n(https://openagents.com/api/v1/audio/transcriptions & /realtime)"]
  end

  ZCOMP & VCALL <-->|"15-20Hz Coalesced Telemetry + Final/Partial Text (0 PCM in JS)"| HOST
  HOST --> GPU
  AUD --> RING --> VAD --> ASR --> VOCAB --> CLEAN --> HOST
  MSTORE -->|"PROT_READ mmap (0B Jetsam)"| ASR
  HOST -.->|"Only when remote.useFor == true OR Voice Call"| PAIR & CLOUD
```

---

## 5. Audio Capture Timeline, Gestures & Three Operating Modes

### 5.1 Hex-Calibrated Hold-to-Talk & Tap-to-Toggle State Machine (`#authority voice-dictation-fsm.coax`)

Every timing constant is governed by a pure `#authority` Coax state machine (`runtime/local/mobile/voice-dictation-fsm.coax`, mutated to `0` survivors) shared identically by Swift and Kotlin:

1. **Warm Pre-Roll & Instant Gesture Recognition:**
   - Touch-down (`pointerdown` / native gesture) immediately sends `voice.dictation.begin({ gesture: "press", repoTerms })` and plays a crisp light haptic (`UIImpactFeedbackGenerator(.light)` / `VibrationEffect.EFFECT_TICK`).
   - If optional audio chimes are enabled (`voice.sounds = true`, default `false` on mobile in favor of haptics), captured PCM samples from `[0 .. chime_end_ms + 120 ms]` are **zeroed in place** (`HEX-14`) so speaker bleed is never transcribed.
2. **Hold vs. Tap Disambiguation (`300 ms` Threshold):**
   - **Release `< 300 ms` after touch-down → Tap-to-Toggle (Hands-Free Dictation):** Recording continues hands-free! The composer morphs into the active **Dictation Bar**: live `20 Hz` Dot-Scope waveform + `mm:ss` timer + **`✕` Cancel** (left) + **`✓` Finish** (right).
   - **Hold `>= 300 ms` → Push-to-Talk:** Releasing the finger after `>= 300 ms` captures a **`200 ms` release tail** (preserving final stop consonants like *"-t"*, *"-k"*, *"-s"*), closes capture, runs final decode, and inserts at the cursor. Sliding the finger `> 48 px` away (`✕ Slide to cancel`) discards immediately.
3. **Cancellation Kills In-Flight Inference (`✕`):**
   - Tapping `✕` during `listening` **or** `transcribing` increments the atomic `epoch`, drops the native decode ticket so late results cannot publish into `<textarea>`, and calls `pmc_voice_clear()` immediately.
4. **Silence Gate, `60 s` Cap, & Screen/Interruption Guards:**
   - **Pure-Math LevelGate:** If peak Q15 RMS across the clip never exceeds `noise_floor + 320` (`< -54 dBFS`), skip neural decode, show a transient `1.5 s` `"No speech heard"` hint, and leave `<textarea>` untouched.
   - **`60 s` Utterance Cap (`HEX-14`):** At `60,000 ms`, capture stops cleanly, transcribes and inserts the spoken text, and displays a non-blocking `"Stopped at 1m"` pill. (For multi-minute thoughts, Hands-Free Voice Call Mode 3 handles arbitrarily long turns.)
   - **Screen Sleep Lock:** `isIdleTimerDisabled = true` (iOS) / `FLAG_KEEP_SCREEN_ON` (Android) is held **strictly** while `state ∈ {opening, listening, transcribing}` and released on every exit path (`idle`, `cancelled`, `error`, background).
   - **Phone Call / Siri / Route Change:** `AVAudioSession.interruptionNotification` (`.began`) or Android `AudioManager.AUDIOFOCUS_LOSS_TRANSIENT` **finishes and transcribes** speech captured up to the interruption (never discarding a 40-second dictated prompt!), whereas Bluetooth HFP / AirPods / BLE Audio connect/disconnect hot-swaps input bus format seamlessly via `pmc_voice_resample_to_16k` (Kaiser-windowed sinc, `beta = 9`, `2.6e-5` RMS parity with `ffmpeg`).

### 5.2 Live Yielding Partials Without Slowing Key-Up (`< 150 ms` Release Latency)

While the user holds or speaks in hands-free mode (`duration >= 900 ms`):
- Every `650 ms`, if the single-owner `pmc_voice_asr` worker is idle, it runs a background pass over the active window (`<= 12 s` trailing speech) and emits `{ stable, tentative }` partial words (`docs/streams.md` convention) rendered in muted ink inside the composer preview.
- If the user releases the button (`finish`) while a partial pass is mid-flight (`<= 40–120 ms` remaining on Metal/NEON), the final decode queues immediately behind it and reuses already-computed mel frames (`front.coax` append-only mel ring), delivering final text in **`< 150 ms` p50 (`< 280 ms` p95)** from finger release.

### 5.3 Mode 2 — Explicit Remote Dictation (`paired_host` & `openagents_cloud`, Zero Silent Fallback)

Following `anomalyco/hex` (`HEX-03`) and `AGENTS.md`:
- `voice.localModelId` and `voice.remote` (`backend: "paired_host" | "openagents_cloud"`, `useForDictation: boolean`, default `false`) are stored independently.
- **`paired_host`:** Sends `16 kHz` mono PCM WAV (or live `/api/voice/streams` chunks over `ServerLinkManager`'s active LAN / Tailscale / Blind-TLS link) to the user's paired `psionic-code` daemon, which transcribes on the desktop GPU (`parakeet-tdt-0.6b-v3` F32 Metal/CUDA) and applies workspace-wide symbol rescoring.
- **`openagents_cloud`:** Sends authenticated `POST https://openagents.com/api/v1/audio/transcriptions` (after on-device `Zealot-Redact` check if enabled; **never** calls third-party ASR hosts directly).
- **Timeout Hygiene (Fixing `HEX-20`):** Enforces `10 s` connect timeout + `15 s` inter-progress stall timeout (`TurnTimeoutPolicy`), failing cleanly with `"Remote host unreachable · Transcribe on device"` rather than wedging the worker queue or silently changing privacy boundaries.

### 5.4 Mode 3 — Full-Screen Hands-Free Voice Call (`OVGAP-01`)

Triggered by **long-pressing `Mic` when composer is empty (or from the Thread header `Voice call` action)**:
- Mounts a pure-OLED `#000000` full-screen voice surface (`voiceCallSheet.ts` over `CoalesceGpuCompositor` `gpu.surface.set({ scene: "voice_orb", rmsQ15, orbState })` in Tier 2, and directly via single-source Coax `voice_scene.coax` in Tier 3 `mode: "pure-gpu"` with `0` WebView RAM and zero-JSON in-process `pmc_voice` energy reads) at `120 Hz` ProMotion (`0%` idle GPU when closed).
- Combines hardware AEC (`VoiceProcessingIO` / `AcousticEchoCanceler`), `#authority pmc_echo_barge_in_admit` (`< 250 ms` speaker cutoff + `{"type":"response-cancel"}`), and `voice-pipeline.coax` (`vp-pipeline-v1` speculative partial prefill on `VpConfig.quiet`), modeled under Effect-in-Coax service contracts (`Clock`, `AudioInput`, `PsionicAsr`, `GpuSurface`) testable deterministically with `SimClock`.
- **Reverse `client-mcp` Visual Context (`VoiceScreenRequestCard`):** When the agent requests `mobile.capture_photo` or `mobile.capture_screen` mid-call, renders an explicit one-time **`Share once` / `Decline`** card (`MobileClientMcpConsentCoordinator`) — zero silent background captures.
- Syncs turn phase (`listening` / `thinking` / `speaking` / `needs_input`) to iOS **Dynamic Island / Live Activity** (`LiveActivityThrottleController`, `1.5 s` throttle) and Android **Foreground Service Notification** (`TurnProgressNotifier`, `foregroundServiceType="microphone"`).

---

## 6. Code-Aware Vocabulary, `surface_locked` Cleanup & `FeZealotQ8` Synergy

Coding dictation fails in consumer voice apps because standard ASR/cleanup deletes flags, splits identifiers, or "fixes" casing on code tokens. Psionic Code Mobile solves this in three layered stages:

### Stage 1 — Live Workspace Symbol Harvesting + 4-Nat Transducer Rescoring
1. Before capture starts, `collectVoiceWorkspaceVocabulary()` snapshots up to **`64` prioritized entries** (`TERM<TAB>SOUNDS|LIKE`, matching `psionic_parakeet_vocabulary` in `vendor/psionic/psionic/lib/parakeet/vocab.coax`):
   - Pinned user `vocabulary.tsv` entries + `"Learn from my fixes"` promoted pairs (highest priority).
   - Active thread touched/diffed basenames and exported symbols (`composerBar.ts`, `ZealotGymHost`, `pmc_zealot`, `SessionHost`).
   - Built-in Psionic/repo terms (`Zeratul`, `Coax`, `Darklit`, `PMU1`, `OA3E`, `bypassPermissions`, `vitest`, `pnpm`).
2. During Parakeet decode, `#authority vocab.coax` + `rescore.coax` identifies 1–3 word acoustic look-alike spans (without digits) and **rescores candidate tokenizations using Parakeet's own TDT forward log-likelihood**, substituting the code symbol **only when within `4.0` nats** (`0` false replacements on held-out prose in `dictation-vocab-2026-11-03`). On Whisper packs, terms map to `--words` token bonuses (`+2.0` initial, `+3.0` continuation).

### Stage 2 — Deterministic `#authority dictation-cleanup.coax` (`0` Surviving Mutants)
Runs in `< 0.3 ms` with three selectable styles (**`Code` (default)**, **`Prose`**, **`Verbatim`**):
- **Spoken Developer Grammar (`Code` style):**
  - Leading slash commands: `"slash plan …"` → `/plan …`, `"slash review"` → `/review`.
  - File mentions: `"at composer bar dot ts"` (matched against fuzzy `MobileFsItem[]`) → `@apps/psionic-mobile/src/composerBar.ts` (or `@composerBar.ts`).
  - Explicit casing & delimiters: `"snake case user id"` → `user_id`, `"camel case host id"` → `hostId`, `"kebab case dry run"` → `dry-run`, `"dash dash port"` → `--port`, `"backtick bridge dot ts"` → `` `bridge.ts` ``, `"new line"` → `\n`, `"new paragraph"` → `\n\n`.
- **Permanent `surface_locked` Safety Vetoes (Adopted from `HEX-04`):**
  - Any atom containing `/`, `\`, `@`, `_`, `` ` ``, leading `--`, internalcamelCase transitions, semver/decimal digits (`0.7.0`, `3.14`), URLs (`://`), CJK ideographs, or **negations** (`no`, `not`, `never`, `none`, `nothing`, `without`, `don't`, `can't`, `won't` — exempting closed vocal backchannels `uh-huh`, `mm-hmm`) is **hard-locked against deletion, repunctuation, and recasing**.
  - **All-Delete Restoration:** If filler/restart stripping would empty a line, the exact raw recognizer line is restored verbatim.

### Stage 3 — Zero-Backbone-Overhead `FeZealotQ8` Cartridge (`oa.zealot.dictation-clean.v1.zct1`) & `"Learn From My Fixes"`
- **Shared Backbone Advantage:** Because `apps/psionic-mobile` already ships the `95.19 MB` `FeZealotQ8` engine with `1.75 MB` `ZCT1` cartridges (`ZealotGymHost`), Wave V3 adds **`oa.zealot.dictation-clean.v1.zct1` (`~1.75 MB`)** — a 15-action (`KEEP`, `FILLER`, `RESTART`, `REPARANDUM`, `CUE`) + punctuation/case head sharing `FeZealotQ8`'s quantized layers (`0 MB` extra backbone RAM, `< 5 ms` on Metal/NEON), decoded through `#authority` hard CRF transition masks and joint span-posterior gating (`min_span_prob = 0.50`) *before* `surface_locked` vetoes!
- **On-Device `"Learn From My Fixes"` (`HEX-14`):** After inserting a dictated span `[start..end]`, composer diff tracking watches edits within that span for `60 s` (until send or thread switch). If the user makes the identical word-pair correction **twice** across sessions, `(heard -> meant)` is recorded locally in `vocabulary.tsv` (manageable & 1-tap erasable in Voice Settings; disabled in password/incognito inputs; `0` network bytes).
- **Tier-0 `< 1 ms` Inline `"rewrite this"` Trigger (`HEX-16`):** Saying *"<dictated draft> … rewrite this <instruction>"* splits `{ text, instruction }` word-aligned (`>= 2` words, `>= 6` letters); when paired or online, rewrites `text` via Zeratul / paired session before insertion, falling back to `text` if offline.

---

## 7. Zeratul Mode Composer & UI Specification (Darklit v2 Compliant)

All UI lives **exclusively in Zeratul Mode (`apps/psionic-mobile/src/zeratulMode.ts`)** (legacy Full Mode `composerBar.ts` is being retired and receives zero new voice controls) and adheres strictly to `DESIGN-BIBLE.md` (`#000000` ground, `Psionic Sans` chrome, `Psionic Mono` code, `0` ALL-CAPS labels, `Button <= 3w`, `Heading <= 4w`, `Placeholder <= 5w`, `<= 35` visible words per inspector, `>= 44×44 px` touch targets):

- **Idle Empty Draft:** Single-row uncontrolled `<textarea id="pm-composer-input" placeholder="Ask or hold mic…">` (`4w`) + trailing `44×44 px` circular **`Mic` button** (`aria-label="Dictate"`, `data-testid="zeratul-composer-mic"`).
- **Idle Non-Empty Draft:** Trailing primary circle morphs to **`Send` (`↑`)**, while a compact `36×44 px` ghost `Mic` icon sits immediately to its left so users can dictate additional sentences at the cursor without losing `Send`.
- **Active Dictation (Hold `>= 300 ms` or Tap `< 300 ms` Latched):**
  - Row morphs smoothly in place: **`✕`** (`Cancel`, left `44×44` — cancels both recording and in-flight decode) · **16-bar cyan Dot-Scope level strip + `0:04`** (center, plus live muted partial words above if `>= 1s`) · **`✓`** (`Done`, right `44×44`, accented primary; releasing finger in Hold mode triggers `✓` automatically).
- **Full-Screen Voice Call Entry:** **Long-pressing (`>= 650 ms`) `Mic`** while stationary with `0` speech (or tapping `Voice call` in Zeratul's Menu drawer) opens the **Full-Screen 120 Hz Zeratul Voice Call (`OVGAP-01`)** overlay.
- **Zeratul Menu Drawer Addition:** Single `Row` **`Voice`** (`1w`) opening the compact Voice & Speech Model sheet (`Model`, `Language`, `Style`, `Send on release`).

---

## 8. Native Bridge Contract (`oa.psionic.mobile.v1`) & C11 ABI

### 8.1 Additive `PSIONIC_MOBILE_RPC_METHODS` (`packages/shared/src/mobile-bridge.ts`)

Checked in 1:1 lockstep across TypeScript, Swift (`MobileBridgeHost.swift`), and Kotlin (`MobileBridgeHost.kt`) by `scripts/check-psionic-mobile-bridge.mjs` (automatically bumping `runtimeFingerprint` for `PMU1` OTA safety):

```ts
// Additive RPCs on PSIONIC_MOBILE_RPC_METHODS (preserving existing voice.startDuplex / voice.stopDuplex):
| "voice.getStatus"          // Installed/verified speech packs, active model, mic permission, headroom, RTF history
| "voice.prepareModel"       // Wi-Fi / allowCellular HTTP Range download + SHA-256 #authority pin verify + mmap prewarm
| "voice.deleteModel"        // Unmaps & removes pack from noBackupFilesDir / Application Support
| "voice.dictationStart"     // Starts 16kHz capture (gesture: "press" | "tap", language, style, repoTerms[])
| "voice.dictationFinish"    // Captures 200ms tail -> final decode -> returns { rawText, cleanedText, durationMs, decodeMs, backend }
| "voice.dictationCancel"    // Aborts capture OR in-flight decode epoch & zeroizes PCM ring buffer
| "voice.setVocabulary"      // Syncs user vocabulary.tsv + learned correction pairs (<= 256 entries)
```

**Coalesced Native → WebView Event Stream (`__psionicMobileVoiceEvent`, capped at `20 Hz` / `50 ms`):**
- `{ kind: "dictation_state", epoch, state: "opening" | "listening" | "transcribing" | "idle" | "error", mode: "hold" | "tap", elapsedMs, barsQ8?: number[16], reason?: string }`
- `{ kind: "dictation_partial", epoch, stable: string, tentative: string }` (emitted only on text change)
- `{ kind: "dictation_result", epoch, rawText: string, text: string, durationMs: number, decodeMs: number, modelId: string, cappedAt60s?: boolean }`
- Existing duplex events (`state`, `vad`, `barge_in`, `transcript`) remain 100% backward-compatible, with `vad` throttled to `20 Hz` instead of per-buffer `50 Hz`.

### 8.2 Native C11 / Coax Exports (`apps/psionic-mobile/native-voice/pmc_voice.h`)

```c
/* Linked strictly into main app target (PsionicMobile & libpsionic_mobile_core.so),
   never into NotificationExtension / ShareExtension / LiveActivityExtension (24 MB cap). */
bool pmc_voice_admit_model_pins(const char *model_id, const char *weights_sha256, int64_t weights_bytes,
                                const char *tok_sha256, int64_t tok_bytes);
bool pmc_voice_admit_jetsam_headroom(int64_t avail_bytes, int64_t required_dirty_bytes);

int  pmc_voice_load(const char *model_id, const char *model_dir, int preferred_backend,
                    int64_t avail_headroom_bytes, double *out_load_ms, char *err, size_t err_cap);
void pmc_voice_unload(void);
int64_t pmc_voice_notify_background_drain(double max_wait_ms); /* <= 150ms Metal fence + scratch free */

int  pmc_voice_begin_utterance(uint64_t epoch, int sample_rate_hz, const char *vocab_tsv, size_t vocab_len);
int  pmc_voice_push_pcm_f32(uint64_t epoch, const float *samples, size_t count, uint8_t out_bars16[16]);
int  pmc_voice_poll_partial_json(uint64_t epoch, char **out_json, size_t *out_len);
int  pmc_voice_finish_json(uint64_t epoch, int style_mode, char **out_json, size_t *out_len,
                           char *err, size_t err_cap);
void pmc_voice_cancel(uint64_t epoch);
void pmc_voice_clear(void); /* Zeroizes PCM, mel, and decode scratch arenas while keeping mmap weights */
```

---

## 9. Repository File Map & Phased Execution Plan

### 9.1 Bounded File Locations (0 New Root Directories)

- **`runtime/local/mobile/` (`#authority` Coax, `0` mutants):**
  - `voice-dictation-fsm.coax` — `450/300/200/120/60000 ms` gesture/pre-roll/tail/cap/epoch state machine & LevelGate.
  - `dictation-cleanup.coax` — Spoken code tokens, `surface_locked` vetoes, negation guards, and all-delete restoration.
  - `voice-model-policy.coax` — Pack SHA-256/size pins, Jetsam/LMK headroom gates, and adaptive `ModelChoice` median RTF rule.
- **`vendor/psionic/psionic/lib/parakeet/`:**
  - `pq8.coax` & `device-tdt-metal.coax` — Block-32 `.pq8` weight reader + Metal TDT decoder (`parakeet-tdt-110m-q8` & `0.6b-v3-q8`).
- **`apps/psionic-mobile/native-voice/`:**
  - `pmc_voice.{h,c}` + `pmc_voice_metal.m` — Single-owner C11/Metal/NEON worker, lock-free `60 s` PCM ring buffer, `PROT_READ` `mmap`, and `150 ms` background GPU drain (`-Wl,-z,max-page-size=16384` on Android 15+).
- **`apps/psionic-mobile/ios/Sources/` & `android/app/src/main/java/com/openagents/psioniccode/`:**
  - `PsionicVoiceHost.{swift,kt}` (absorbing `AudioDuplexHost.{swift,kt}`), `AppleOnDeviceSpeechBootstrap.swift` (`SpeechTranscriber` / `SFSpeechRecognizer` Day-0 fallback), `VoiceQuickTileService.kt` (opt-in Android Quick Settings tile), and `StartVoicePromptIntent.swift` (iPhone Action Button / Control Center).
- **`apps/psionic-mobile/src/` (Zeratul Mode ONLY):**
  - `voiceDictationController.ts`, `voiceSettingsSheet.ts`, `zeratulVoiceCall.ts` (`OVGAP-01`), plus `zeratulMode.ts` inline hold/tap bar and `CoalesceGpuCompositor` `dot_scope` / `voice_orb` wiring (`0` new controls in retiring `composerBar.ts`).

### 9.2 Four-Wave Delivery Roadmap & Hard Acceptance Gates (Epic [`#15077`](https://github.com/OpenAgentsInc/openagents/issues/15077))

| Wave | Scope | Hard Done & Verification Gates (`AGENTS.md`) |
| :--- | :--- | :--- |
| **Wave V1 ([`#15073`](https://github.com/OpenAgentsInc/openagents/issues/15073)): Native Zeratul Hold/Tap Pipeline, `#authority` FSM/Cleanup & Day-0 Offline Packs** | `voice-dictation-fsm.coax`, `dictation-cleanup.coax`, `PsionicVoiceHost.{swift,kt}`, `psionic-whisper-tiny-q5_1` (`31 MB` Android/iOS) + iOS Day-0 `AppleOnDeviceSpeechBootstrap`, Zeratul composer (`zeratulMode.ts`) hold/tap + `✓`/`✕` + cursor `setRangeText` + `Undo dictation`. | • `coax test` + `coax mutate --changed origin/main` = **`0` surviving mutants**.<br>• `@anomaly/tear` `voiceDictationLifecycle.tear.ts` (planted bug caught + `--fixed` + `test:tear:determinism`).<br>• Live iOS Simulator `XCUITest` + Android test feeding deterministic `PSIONIC_AUDIO_FIXTURE=<wav>` -> real Zeratul composer insertion & `✕` mid-decode abort. |
| **Wave V2 ([`#15074`](https://github.com/OpenAgentsInc/openagents/issues/15074)): Quantized `psionic-parakeet-tdt-110m-q8` (`118 MB`) + Metal/NEON TDT & Live Repo Vocabulary** | `.pq8` converter & `#authority` chunk/pin manifest, Metal TDT decoder (`device-tdt-metal.coax`) + ARM64 `dotprod` NEON, Wi-Fi `Range` `ModelStore`, top-64 Zeratul workspace symbol harvesting + 4-nat `vocab.coax` / `rescore.coax`, `psionic-whisper-small-q5_1` (`182 MB`) + `0.6b-v3-q8` (`615 MB`), and adaptive `ModelChoice`. | • Exact token/text parity within tolerance against `vendor/psionic` F32 reference on 29-clip frozen corpus.<br>• 5 s English clip decode **`< 100 ms` on iPhone Metal** and **`< 200 ms` on Android ARM64**, `0 B` clean mmap Jetsam growth across `10×` load/unload leak drill, `150 ms` background Metal drain verified. |
| **Wave V3 ([`#15075`](https://github.com/OpenAgentsInc/openagents/issues/15075)): `FeZealotQ8` `dictation-clean.v1.zct1`, Explicit Remote Routing & System Entrypoints** | `1.75 MB` `oa.zealot.dictation-clean.v1.zct1` CRF/BIO cartridge on resident `FeZealotQ8`, `"Learn from my fixes"`, `"rewrite this"` inline split, explicit `paired_host` / `openagents.com/api/v1` remote dictation (`0` silent fallback), iPhone Action Button `AppIntent`, and Android Quick Settings `TileService`. | • `surface_locked` 100% preservation on 200-case code/flag/path/negation red-team corpus (`0` corrupted identifiers/negations).<br>• Wordiness & Darklit v2 gates (`pnpm audit:wordiness:check && pnpm design:lint:check`). |
| **Wave V4 ([`#15076`](https://github.com/OpenAgentsInc/openagents/issues/15076)): Zeratul Full-Screen 120 Hz Voice Call (`OVGAP-01`) & Causal `160 ms` Streaming** | `zeratulVoiceCall.ts` + `CoalesceGpuCompositor` `voice_orb` shader (iOS Metal + Android AGSL/Vulkan), `vp-pipeline-v1` speculative partial prefill, `< 250 ms` hardware-AEC barge-in, `VoiceScreenRequestCard` one-time screen consent, Live Activity / Foreground Service sync, and `nemotron-streaming-en-q8` Metal/NEON port. | • Barge-in speaker cutoff `< 250 ms` verified on fixture & hardware.<br>• Physical iPhone + Android (including zero-GMS GrapheneOS) microphone, AirPods/Bluetooth HFP, and phone-call interruption checklist recorded in `NEEDS_OWNER.md`. |
