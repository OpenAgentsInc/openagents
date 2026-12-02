# OpenAgents Cloud Voice Architecture Spec

**Goal:** **One cloud voice agent, live everywhere.** A single persistent, real-time conversational agent backed by `gemini-4-live` (and optionally `gemini-4-live-translate`) that feels native on **Desktop, Web, iOS, Android, and CLI**, shares one UI component system (`web/src/ui/`), and drives the same underlying OpenAgents session and background coding/workspace tools (`@opencode/sdk/effect`).

---

## 1. Product Vision & Core Principles

1. **One Agent, Every Surface:** Start talking on Desktop while coding, lock the laptop, and seamlessly continue the exact same voice session from iOS or Android while walking — with full conversation history, active background tasks, and workspace context preserved.
2. **Talk While Agents Work:** Like Antigravity's voice mode described in Google's announcement, the voice layer stays responsive at ~0.39s TTFA while coding/research subagents execute multi-file edits, builds, or queries in the background. Users hear live progress updates, can barge in mid-task to steer, and can verbally approve routine steps.
3. **High-Impact Actions Require Explicit UI Confirmation:** Destructive shell commands, `git push`, external messages, or billing/credit actions are surfaced as interactive approval cards in the UI and require a deliberate click/tap — never silent voice-only execution.
4. **Shared `@effect/ui` Surface, Thin Native Audio Bridges:** Per OpenAgents UI architecture, all voice controls, transcripts, waveforms, tool-status pills, and approval cards live once in `web/src/ui/`. Platform shells (`apps/desktop/`, `apps/openagents-ios/`, `apps/openagents-android/`) only provide reliable low-latency audio/camera capture, playback, and background audio lifecycle.
5. **Clear Split from Local Dictation:** Local speech-to-text dictation (`docs/protocol/dictation-stream-v1.md`, `coax/lib/dictation/`) stays local and instant for typing into text fields. Cloud Voice is the live bidirectional agent conversation and proactive multimodal assistant.

---

## 2. System Architecture

OpenAgents Voice splits cleanly into two cooperating planes:

```
┌─────────────────────────────────────────────────────────────────────────┐
│  Clients: Web (web/) · Desktop (apps/desktop/) · iOS · Android · CLI    │
│  ┌──────────────────────────────┐  ┌─────────────────────────────────┐  │
│  │ Shared @effect/ui Voice UI   │  │ Platform Audio/Video Bridge     │  │
│  │ (orb/bar, transcripts, pills,│  │ (16kHz PCM in / 24kHz PCM out,  │  │
│  │  voice picker, approvals)    │  │  AEC/barge-in, ≤1 FPS JPEG)     │  │
│  └──────────────┬───────────────┘  └────────────────┬────────────────┘  │
└─────────────────┼───────────────────────────────────┼───────────────────┘
                  │ Control & State (Convex/Confect)  │ Media Plane (WSS / WebRTC)
                  ▼                                   ▼
┌─────────────────────────────────┐   ┌───────────────────────────────────┐
│ OpenAgents Control & Agent Plane│   │ Gemini Live API                   │
│ - Ephemeral token broker        │   │ - gemini-4-live (conversational)  │
│ - Convex/Confect session state  │◄──┤ - gemini-4-live-translate (opt)   │
│ - @opencode/sdk/effect workers  │   │ - Ephemeral token auth            │
│ - Tool execution & approvals    │──►│ - send_context_update push        │
│ - USD credit metering           │   │   (progress, tool results, state) │
└─────────────────────────────────┘   └───────────────────────────────────┘
```

### A. Low-Latency Media Plane
- **Phase 1 (Direct Client-to-Gemini WebSocket):** The client requests a short-lived **ephemeral token** from the OpenAgents backend (`web/src/server/`), then opens a direct `wss://` session to `gemini-4-live` (raw 16 kHz PCM in, 24 kHz PCM out). This minimizes audio hops and preserves the ~0.39s time-to-first-audio latency.
- **Phase 2 (Optional WebRTC Edge Relay for Mobile Resilience):** On flaky cellular networks or iOS/Android background transitions, an edge WebRTC bridge (e.g., LiveKit or Agora, both with official Gemini Live API integrations) can terminate mobile audio cleanly with hardware AEC, jitter buffering, and automatic reconnect while holding the upstream Gemini Live session warm.

### B. Durable Session & Tool Plane
- **Canonical State in Convex/Confect:** Every voice session attaches to an OpenAgents thread ID. Input/output audio transcripts, tool calls, `interaction_status`, and background task progress are written to the same thread store that powers text chat — so switching from voice to text or Desktop to iOS is instantaneous and lossless.
- **`NON_BLOCKING` Tool Bridge to `@opencode/sdk/effect`:**
  - Voice tools (e.g., `run_agent_task`, `check_task_status`, `steer_agent`, `search_workspace`, `read_summary`) are declared `NON_BLOCKING`.
  - When `gemini-4-live` invokes a tool, the client/server dispatches it to `@opencode/sdk/effect` immediately and returns an acknowledgment so the model keeps talking naturally.
  - As background workers reach milestones (or need approval), the orchestrator pushes structured updates into the live session via `send_context_update` (and tool responses) so the voice agent narrates concise updates without polling.
- **Dynamic Thinking Level:**
  - Default conversational turns use `thinking_level: MINIMAL` (fast default).
  - Complex planning, multi-step debugging, or tool orchestration sessions use `thinking_level: MEDIUM` or `HIGH` with `NON_BLOCKING` tools and `server_content.interaction_status` UI indicators ("Thinking...", "Working on 3 files...").

---

## 3. Shared Surface Design (`web/src/ui/`)

All visual surfaces share one `@effect/ui` voice module so Desktop, Web, iOS, and Android feel cohesive:

| Surface | Entry Point & UX | Platform-Specific Capabilities |
| --- | --- | --- |
| **Web (`web/`)** | Persistent compact voice pill in the app shell that expands into a docked drawer or focused voice overlay; live dual transcript + task cards. | WebAudio `AudioWorklet` (16 kHz capture, 24 kHz ring-buffer playback), browser `getDisplayMedia` for opt-in Proactive Video screen share. |
| **Desktop (`apps/desktop/`)** | Global push-to-talk / hands-free toggle shortcut (works across spaces), floating mini-HUD or docked sidebar inside Electron. | Native macOS/Windows echo cancellation, active-window/screen capture (≤ 1 FPS) for Proactive Video pair-debugging, direct local workspace tool execution. |
| **iOS (`apps/openagents-ios/`)** | Thumb-reachable live voice button in the `WKWebView` `@effect/ui` shell; clean lock-screen/CarPlay-friendly full-screen voice mode. | Thin Swift `AVAudioEngine` / `AVAudioSession` (`.playAndRecord`, `.voiceChat` mode for hardware AEC, background audio entitlement) bridged to the web UI; optional rear/front camera stream for Proactive Video. |
| **Android (`apps/openagents-android/`)** | Identical `@effect/ui` mobile voice surface. | Foreground service + `AudioRecord` / `AudioTrack` with `VOICE_COMMUNICATION` acoustic echo canceller for hands-free & Bluetooth headset support. |
| **CLI / TUI (`apps/openagents-cli/`, `coder/tui/`)** | Optional `openagents voice` command attaching to the active workspace session. | Terminal status line (listening / speaking / thinking / active tasks) with keyboard barge-in and approval prompts. |

### Core UI States
- **Idle / Ready:** Single mic toggle + quick voice preset indicator.
- **Listening / Speaking / Barge-in:** Responsive audio-level ring/waveform; speaking immediately interrupts playback cleanly.
- **Thinking / Background Work:** Subtle status pills driven by `server_content.interaction_status` and live `@opencode/sdk/effect` job state (clickable to inspect diffs/logs).
- **Approval Gate:** High-contrast interactive card (Approve / Reject / Edit) for high-impact actions; voice agent explains what it's waiting on.
- **Proactive Video Toggle:** Explicit opt-in camera/screen indicator (recording dot + one-tap pause) so users always know when frames are streaming.
- **Live Translate Mode (Optional):** Toggle to attach `gemini-4-live-translate` for bilingual meetings or real-time voice translation across 70+ languages (mirroring speaker voice or pinned to a chosen preset voice).

---

## 4. Voices, Personalization & Safety

- **Voice Presets:** Curate a concise default roster (e.g., 6–10 crisp, natural voices) from Gemini 4 Live's 2,000+ preset library, with an expandable browser for power users. Store the user's preferred voice in their OpenAgents profile so it follows them across devices.
- **Custom Voice Replication (Future / Opt-In):** Available to Tier 3 Gemini API projects with verbal consent verification; keep behind an explicit workspace setting once needed.
- **Billing & Credits:** Meter voice audio/video session minutes against OpenAgents **USD credits** only (per v1.0 policy — never display sats, Bitcoin, or Lightning in v1 UI). Enforce soft warnings and hard caps cleanly before disconnecting.
- **Privacy & Provenance:**
  - Never stream audio or video unless the user actively starts a voice/video session; show an unmistakable live indicator on every surface.
  - Ephemeral tokens are strictly scoped to the user's session, model, and short TTL.
  - Preserve Google's SynthID watermark metadata/disclosure in audio exports or recordings.

---

## 5. Phased Rollout Plan

### Phase 1 — Core Cloud Voice on Web & Desktop (MVP)
- Backend ephemeral token endpoint (`web/src/server/`) authenticated by existing OpenAgents user session and wired to USD credit metering.
- Shared `@effect/ui` voice controller and compact live bar in `web/src/ui/` connecting over WebSocket to `gemini-4-live` (16 kHz PCM in / 24 kHz PCM out, WebAudio `AudioWorklet`, barge-in, dual transcripts).
- `NON_BLOCKING` tool bridge into `@opencode/sdk/effect` + `send_context_update` progress narration + visual approval cards for high-impact actions.
- Global toggle shortcut in `apps/desktop/`.

### Phase 2 — Live Everywhere (Mobile + Cross-Device Handoff)
- Thin native audio bridges in `apps/openagents-ios/` (`AVAudioSession` `.voiceChat` + background audio) and `apps/openagents-android/` (`VOICE_COMMUNICATION` foreground service) feeding the shared `web/src/ui/` voice surface.
- Cross-device session handoff via Convex/Confect (transfer active voice stream from Desktop → iOS/Android with a single tap while keeping thread history and running background agents intact).
- Evaluate WebRTC edge relay (LiveKit/Agora) if cellular WebSocket reconnects cause audible drops.

### Phase 3 — Proactive Video, Live Translate & Enterprise
- Opt-in Proactive Video: screen-share (Desktop/Web) and camera-share (iOS/Android) at ≤ 1 FPS for live debugging and real-world visual assistance.
- Live Translate mode powered by `gemini-4-live-translate` (70+ languages, echo reduction, speaker-voice mirroring).
- Migrate enterprise/hosted traffic to Vertex AI ("Gemini for business via API") once Google opens general availability, keeping the same client protocol and session plane.

---

## 6. End-to-End Verification Criteria (When Implementing)

No phase is "done" on unit tests or mocks alone. Real E2E verification requires:
1. **Cold voice connect & TTFA:** Real mic input → ephemeral token mint → `gemini-4-live` audio playback in under ~1s end-to-end on Web, Desktop, and iOS.
2. **Barge-in & AEC:** Speaking while the agent talks immediately cuts playback cleanly without self-triggering on laptop/phone speakers.
3. **Background agent orchestration:** Asking the voice agent to perform a real workspace task triggers a `NON_BLOCKING` `@opencode/sdk/effect` run, narrates live progress via `send_context_update`, and blocks on a real UI click for high-impact actions.
4. **Cross-device continuity:** Transcripts and running task state started on Desktop appear live in the same thread on Mobile/Web, and USD credit usage updates accurately.
