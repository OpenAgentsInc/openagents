# Hex (`anomalyco/hex`) Deep Dive & Comparison to OpenAgents Cloud Voice

> Read-only codebase analysis of [Hex](https://anoma.ly/hex/) ([`github.com/anomalyco/hex`](https://github.com/anomalyco/hex), v3.5.2, MIT license, by Anomaly / the OpenCode team) compared against OpenAgents' **One Cloud Voice Agent, Live Everywhere** architecture ([`architecture.md`](architecture.md)) powered by **Gemini 4 Live** ([`gemini-4-live.md`](gemini-4-live.md)).

## Executive Summary

**Hex** and **OpenAgents Cloud Voice** solve fundamentally different halves of the voice stack — and are largely complementary:

- **Hex is a 100% local, offline, unidirectional voice input & capture appliance.** You hold a key (or tap a mobile keyboard key), speak, and Hex transcribes on-device and pastes text into any app — plus records botless meetings, captures screen+voice annotations (`.hexannotation`) routed into running OpenCode sessions, runs deterministic JS text transforms (`hex.config.ts`), and exposes local transcription via HTTP `/streams` + `@kitlangton/hex` (Effect v4) + read-only `hex mcp`. It **never talks back**, has no cloud account, no cross-device sync, and no conversational reasoning loop.
- **OpenAgents Cloud Voice (`gemini-4-live`) is a persistent, full-duplex, cloud-synced conversational agent.** One agent identity spans Web, Desktop, iOS, Android, and CLI; it responds in voice in ~0.39s, reasons in the background (`thinking_level`), drives `NON_BLOCKING` multi-step coding agents (`@opencode/sdk/effect`), narrates live progress (`send_context_update`), supports barge-in and Proactive Video, and translates live across 70+ languages (`gemini-4-live-translate`).

---

## 1. Full Architecture Analysis of `anomalyco/hex` (v3.5.2)

### A. Runtime, UI & Platform Stack
Hex maintains **three separate native UI stacks** rather than a shared web UI:
- **Desktop (`src/rune_ui/`, `src/rune_hud/`, `src/macos_rune/`, `src/windows/`, `src/linux/`):** Native Rust (Edition 2024) using Anomaly's custom GPU UI framework **Rune** (`rune`, `rune-kit`, `rune-theme-opencode`, `rune-motion`, `wgpu`, `winit`, `accesskit`). Ships on Apple Silicon macOS, Windows (x64/ARM64), and Linux (x64/ARM64, X11 + Wayland portals via `wl-copy` / `wtype` / RemoteDesktop / GlobalShortcuts — no compositor-specific hacks or `uinput`).
- **iOS (`ios/HEXMobile/`, `ios/HEXKeyboard/`, `ios/HEXShared/`, `ios/HEXWidgets/`):** Native SwiftUI containing app + custom system keyboard extension + ActivityKit Live Activity & Control Center widgets. Includes a full local keyboard engine with swipe typing (`HXTM` typing models), autocorrect, adaptive touch offsets, and in-keyboard dictation (Apple Speech `SpeechTranscriber` on iOS 26+, FluidAudio Parakeet V2 on iOS 18+, `SFSpeechRecognizer` fallback).
- **Android (`android/`):** Native Kotlin app + IME keyboard sharing the exact same `HXTM` typing/swipe decoder (`SwipeDecoder.kt`, 96.9% English top-1 accuracy, 1.0–1.4 ms median decode) with on-device dictation.

### B. Local Speech Inference Engine (`src/transcription/`, `src/parakeet/`, `src/audio/`)
- **Single-owner inference thread:** One `TranscriptionEngine` thread owns the loaded model with strict **dictation-first priority** — meeting chunks, Annotate word chunks, and `/streams` API clients yield to live dictation and never load a second model copy.
- **Forked `transcribe.cpp` (`anomalyco/transcribe.cpp`, ggml Metal/Vulkan/CPU):** Patched with Parakeet vocabulary rescoring (sublinear contextual bonuses), Metal idle residency heartbeat, Fluid Speech Pro pre-Conformer encoder block, and minimal Vulkan shader compilation (`GGML_VULKAN_SHADER_TYPES`).
- **Model Catalog (all local / offline):**
  - Default English: **Parakeet Unified English** (streams partial text as you speak).
  - Multi/specialized: **Parakeet v2/v3** (25 European languages + auto-detect), **Cohere Transcribe** (14 languages, 35s chunk cap), **Whisper large-v3-turbo**, **Qwen3-ASR 0.6B** (30 languages), **SenseVoice Small** (CJK+EN), **Nemotron 3.5 ASR** (streaming, 27 languages), **Granite Speech 5.0**, single-language Whisper/GigaAM models, **Apple Speech**, plus user-supplied GGUF files.
- **Lossless bounded audio capture:** `cpal` / CoreAudio / WASAPI / PipeWire capture never stalls on UI, context lookup, inference, or paste; accepted dictation jobs finish in submission order.

### C. Output Pipeline & Personal Transforms (`src/personal_commands/`, `src/desktop/opencode_service.rs`)
Every dictation passes through per-app or per-website modes:
1. Word replacements & built-in cleanups (`lowercase`, `no-trailing-punctuation`, etc.).
2. **Embedded QuickJS (`rquickjs` + `oxc_parser`)** running user transforms from `~/.config/hex/hex.config.ts` on a dedicated worker thread with strict timeouts (1s pure JS, 30s I/O, 60s max). Scripts using `fetch` or `node:child_process` are blocked until the user approves the exact content hash (`personal_commands/trust`).
3. **Optional OpenCode V2 HTTP rewrite:** Connects *only* to an already-running loopback (or WSL2 on Windows) OpenCode service discovered via owner-only `service*.json` (`GET /api/info` PID check + `/api/experimental/generate/text`). Hex **never spawns or probes** an OpenCode binary.

### D. Botless Meetings & Read-Only MCP (`src/meeting/`, `src/meeting/mcp.rs`)
- Captures microphone + system loopback audio (CoreAudio / WASAPI / PipeWire) with echo cancellation (`echo.rs`), mic-activity / call detection (`microphone_activity/`), calendar integration, automatic chapters, and local notes (including `apple_intelligence.swift` on macOS).
- **`hex mcp` (stdio MCP server):** Runs directly against local storage without launching the GUI app, zero network/API keys, exposing:
  - `list_meetings`, `search_transcripts` (stemmed, fuzzy, BM25-ranked), `get_transcript` (`You`/`Them` turns with speaker/time filtering), `get_meeting_notes`, `get_chapters`, and `hex-meeting://<meeting_id>` Markdown resources.
- Privacy & safety: Meeting expiry and deletion move folders to the OS Trash (never `rm`) and never touch exported Markdown.

### E. Annotate & Session Router (`crates/{capture,capture-core,router}/`, `docs/hex-annotation.md`)
- Records screen, window, or area + microphone + normalized vector ink strokes while you draw and talk.
- Writes an atomic directory package (`<unix-ms>-<rand>.hexannotation/` containing `annotation.json`, `summary.md`, keyframes, `contact-sheet.png`, optional `recording.mp4` + `audio.wav`).
- **`scrawl_router::Router` (`crates/router/`):** Routes captures or dictations to running OpenCode sessions (`auto_send`: `rules` | `confident` | `never`; `delivery`: `steer` | `queue`), with an undo window (`undo_window_sec`), private retry outbox, and learned routing corrections.

### F. Local Streaming API (`/streams`) & Effect v4 TypeScript SDK (`sdk/typescript/`)
- Owner-only loopback discovery (`local-api.json` with `port`, `token`, `apiVersion`).
- **`POST /streams` + `POST /streams/{id}/audio` + `GET /streams/{id}/events` (SSE):** Accepts 16 kHz mono PCM (`f32le` or `s16le`), emits `ready`, `partial` (`stable` + `tentative`), `segment`, and `final` events, and optionally runs Global output processing (`?process=global`) or word/segment timestamps.
- **`@kitlangton/hex` & `@kitlangton/hex/effect`:** Publishes both Promise and **Effect v4 (`>=4.0.0-rc.112 <5.0.0`)** clients (`Effect.scoped`, tagged schema errors, progress `Stream`, stdin-lease child lifecycle) against `hex service --embedded` or the running app.

### G. Labs › Voice Remote (`src/voice_remote/`)
- Dev-only macOS experiment implementing a **Tier 0 `<1 ms` deterministic spoken command FSM** (hard cap of 7 words, zero network/process I/O) for silent cursor-free scrolling (`scroll_up`/`down`/`top`/`bottom`), switching OpenCode/Rune sessions by name, and MRU "go back". Ordinary prose passes through untouched.

### H. Engineering & Privacy Discipline
- **Labs gate (`src/labs/feature.rs`):** Unproven features ship in Labs off by default, gated where work starts (threads/capture), not just in UI.
- **Zero audio retention by default:** Captured dictation audio is discarded immediately; logs (`live.ndjson`, `process.log`, <10 MB) never record dictated text, URLs, window titles, or transform payloads.
- **Settings resilience:** Corrupt settings never block launch; invalid files are backed up to `settings.json.unreadable-<sha256>` and every persisted setting has a `hex settings` CLI key.

---

## 2. Side-by-Side Comparison

| Dimension | Hex (`anomalyco/hex`) | OpenAgents Cloud Voice (`gemini-4-live`) |
| --- | --- | --- |
| **Core Paradigm** | Local-first voice **input & capture appliance** (unidirectional: voice → text / meeting archive / screen annotation) | Persistent **cloud voice agent** (full-duplex: voice + vision ↔ AI speech + background agent orchestration) |
| **AI Speaks Back?** | **No** (no TTS, no conversational loop) | **Yes** (~0.39s TTFA, 2,000+ preset voices, barge-in, affective dialog) |
| **Reasoning & Tools** | Optional one-shot OpenCode text rewrite; `<1 ms` Tier 0 scroll/session-switch FSM; Annotate router sends prompt to OpenCode | Native multi-step reasoning (`thinking_level: MINIMAL..HIGH`), `NON_BLOCKING` `@opencode/sdk/effect` tool execution, live progress narration (`send_context_update`) |
| **Video / Vision** | **Annotate:** record screen + draw vector ink + talk → package routed to OpenCode | **Proactive Video:** live camera/screen stream (≤ 1 FPS) where the agent watches and speaks up automatically when the scene changes |
| **Translation** | Local detected-language text translation (mobile) | **Real-time speech-to-speech** (`gemini-4-live-translate`, 70+ languages, <2s start, speaker voice mirroring, echo reduction) |
| **Cross-Device Continuity** | **None** — strictly isolated per device (local files only) | **Native ("Live Everywhere")** — one Convex/Confect thread & agent session across Desktop, Web, iOS, Android, CLI |
| **Meetings** | **Built-in botless recorder** (mic + system loopback + AEC + chapters + `hex mcp` BM25 search) | Not in MVP (can consume `hex mcp` or add optional meeting capture later) |
| **System-Wide Dictation** | **First-class** — pastes at cursor in any OS app + full custom iOS/Android swipe keyboards | Out of scope for Cloud Voice (handled separately by local dictation `coax/lib/dictation/`) |
| **UI Architecture** | 3 separate native UIs: **Rune** (Rust/wgpu) + **SwiftUI** (iOS) + **Kotlin** (Android) | 1 shared **`@effect/ui`** frontend (`web/src/ui/`) across Web, Electron Desktop, iOS WKWebView, Android + thin native audio bridges |
| **Network & Privacy** | **100% offline** after model download; zero account; MIT license | Cloud WebSocket (ephemeral tokens, SynthID watermarking) metered via **USD credits** |
| **Agent / SDK Interop** | Loopback `/streams`, `@kitlangton/hex/effect` (Effect v4!), read-only `hex mcp` | Native `@opencode/sdk/effect` + Convex/Confect + MCP |

---

## 3. What OpenAgents Should Borrow, Differentiate, or Integrate

### Patterns Worth Borrowing from Hex
1. **Lossless bounded audio capture & single-owner priority:** Keep mic capture completely decoupled from UI, network reconnects, and tool execution so user speech is never dropped during stalls.
2. **Tier 0 `<1 ms` local voice interrupts/commands:** Inspired by `src/voice_remote/`, simple deterministic triggers (e.g., mute, stop, approve/cancel gesture, switch session) can respond instantly on-device without waiting for a cloud turn.
3. **Annotate-style multimodal handoff (Screen + Voice + Ink → Agent):** Combining Hex's "draw on screen while talking" workflow with Gemini 4 Live's Proactive Video gives developers both live pair-debugging *and* structured visual bug reports for coding agents.
4. **Strict privacy & operational hygiene:** Never persist raw audio by default; never log transcripts/window titles into diagnostic logs; keep ephemeral tokens/discovery files owner-only (`0600`).
5. **Read-only local MCP for meeting memory:** Exposing recorded meetings/voice sessions as searchable BM25 MCP resources (`list_meetings`, `search_transcripts`, `get_transcript`) makes voice history immediately useful to every coding agent.

### Where OpenAgents Cloud Voice Deliberately Differentiates
- **Full-duplex conversation & background agent steering:** Hex is a great *microphone for your OS*; OpenAgents Cloud Voice is a *live collaborator* that talks back, reasons, executes multi-file tasks asynchronously, and lets you steer mid-flight from any device.
- **One cloud session across every surface:** Starting a voice session on Desktop and picking it up seamlessly on iOS/Android (with shared `@effect/ui` controls and Convex/Confect state) is something a local-only appliance cannot do.
- **Single UI codebase (`web/src/ui/`):** Avoids maintaining three divergent native UIs (Rust Rune + SwiftUI + Kotlin) while still using thin native audio bridges for hardware AEC and mobile background audio.

### Direct Integration Opportunity (Best of Both Worlds)
Because Hex is MIT-licensed and already ships:
- **`hex mcp`** (read-only stdio MCP server for local meetings), and
- **`@kitlangton/hex/effect`** (an **Effect v4** TypeScript client matching `web/`'s Effect v4 runtime),

OpenAgents can treat Hex as a natural local companion:
- Users who run Hex locally can attach `hex mcp` to OpenAgents so their **Cloud Voice agent** can query local meeting transcripts hands-free ("What did we decide in yesterday's design call?").
- OpenAgents Desktop can keep **local offline dictation** (either `coax/lib/dictation/` or optional local `/streams` / `@kitlangton/hex/effect`) for instant zero-cost text input while reserving **Gemini 4 Live** for full-duplex cloud voice conversations, Proactive Video, and cross-device agent orchestration.
