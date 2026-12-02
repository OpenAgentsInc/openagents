# OpenAgents Voice Command Center Spec

> Living spec for turning OpenAgents Cloud Voice (`@openagentsinc/voice` + `BareVoiceScreen`) into a full-context, action-taking Voice Command Center ("Do this, do this, do that") backed by **Gemini 4 Live** (`gemini-4-live`, default voice **`Sulafat`**) and persisted as normal Convex conversations.

## Locked Product Decisions (2026-12-02)

1. **Default Voice & Thinking Level:** Default voice is **`Sulafat`** (`Sarah (Sulafat)`) on `gemini-4-live` with `MINIMAL` fast default thinking (user selection of alternate voices like `Leda` or deeper thinking levels `LOW`/`MEDIUM`/`HIGH` persists across sessions).
2. **Tier 1 Auto-Execution:** Spawning project threads, messaging project coordinators, creating projects, launching local coding tasks, inspecting local repo/git, and navigating Desktop views execute immediately as `NON_BLOCKING` parallel tool calls with live **Action Cards** right in the Voice screen. Tier 2 (destructive/external/billing actions such as `git push`, deleting projects, sending external emails) never execute silently by voice.
3. **Normal Convex Conversation Persistence:** Every live voice session persists turns (`user` + `assistant` transcripts + tool `ActivityItem[]`) into a standard Convex conversation via `sync:applySync` (`model: "google/gemini-4-live"`), appearing in **Recent chats** and syncing seamlessly across Desktop, Web, and Mobile.

## Architecture Overview

- **`packages/voice/` (`@openagentsinc/voice`):**
  - `setup.tools`: Combines `{ googleSearch: {} }` + `NON_BLOCKING` `functionDeclarations`.
  - `toolCall` / `toolCallCancellation` / `toolResponse`: Executes 1..N tool calls in parallel without blocking 16 kHz mic capture or 24 kHz playback; attaches `scheduling: "WHEN_IDLE" | "INTERRUPT" | "SILENT"` in `MINIMAL` mode (omitted in `LOW`/`MEDIUM`/`HIGH`).
  - `sessionResumption`: Captures `SessionResumptionUpdate.newHandle` so long calls survive 10-minute WebSocket rotations cleanly.
  - `sendContextUpdate`: Pushes mid-session non-interrupting `clientContent` (`turnComplete: false`) deltas.
  - **Accurate TTFA:** Tracks `lastUserSpeechMs` across active speech frames so TTFA measures **end of user speech → first audio chunk** instead of first speech frame.
- **`apps/web/src/client/services/BareVoiceTools.ts`:**
  - `buildVoiceAccountContext`: Hydrates Sarah with live teams, projects, active project workspace, recent chats, running subagents/jobs, local `cwd`, and USD credits at connect time.
  - 11 real `NON_BLOCKING` tools (`list_projects`, `get_project_workspace`, `spawn_project_thread`, `message_project_coordinator`, `create_project`, `list_recent_conversations`, `read_conversation`, `start_coding_chat`, `inspect_local_workspace`, `get_running_work`, `open_view`).
- **`apps/web/src/client/components/BareVoiceScreen.ts` & `BareApp.ts`:**
  - Live **Action Cards** rail with status pills and one-click `Open` navigation to spawned threads/projects/chats.
  - **Floating Header Live Voice Mini-Pill** whenever Sarah stays connected while you view Projects or Chat (`Mute`, `End`, click to expand back).
  - Automatic Convex conversation sync (`SaveBareUserMessage` + `SaveBareAssistantTurn`).

## Next Phases (Post-MVP)

- Server-side `voiceRoutes.ts` ephemeral token broker + USD credit metering so Web, iOS, and Android connect with zero local API keys.
- Opt-in **Proactive Video** screen share (Desktop/Web) and camera share (Mobile) at ≤ 1 FPS.
- Mounted MCP Gateway tools (`call_mcp_tool`, including local `hex mcp` meeting transcripts) and Tier 2 visual Approval Cards (`git push`, PR merge, external email drafts).
- Global OS push-to-talk / hands-free hotkey and iOS `AVAudioSession` `.voiceChat` background audio.
