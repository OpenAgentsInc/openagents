# OpenAgents Voice (`docs/voice/`)

Documentation and product/architecture specs for **OpenAgents Cloud Voice** — one persistent cloud voice agent, live everywhere across Web, Desktop, iOS, Android, and CLI, powered by Google's **Gemini 4 Live** (`gemini-4-live`) and **Gemini 4 Live Translate** (`gemini-4-live-translate`).

## Documents

- [gemini-4-live.md](gemini-4-live.md) — Summary of Google's Dec 2, 2026 announcement, model capabilities, latency/benchmark numbers, Live API specifications, availability, and primary links.
- [architecture.md](architecture.md) — Architecture and product spec for **One Cloud Voice Agent, Live Everywhere**: shared `@effect/ui` voice surface, ephemeral-token / WebSocket & WebRTC media plane, `NON_BLOCKING` tool bridge to `@opencode/sdk/effect`, cross-device continuity, platform notes (Web, Desktop, iOS, Android, CLI), safety, and phased rollout.
- [command-center-spec.md](command-center-spec.md) — Full-context Voice Command Center spec: Account Context Pack, 11 parallel `NON_BLOCKING` tools, live Action Cards, floating header mini-pill, and normal Convex conversation persistence.
- [hex-comparison.md](hex-comparison.md) — Deep dive into [Hex (`anomalyco/hex`)](https://github.com/anomalyco/hex) (v3.5.2, MIT) and side-by-side comparison to OpenAgents Cloud Voice (`gemini-4-live`), including patterns to borrow and direct MCP / Effect v4 integration opportunities.

## Related Internal Docs

- [../protocol/dictation-stream-v1.md](../protocol/dictation-stream-v1.md) — Local speech-to-text dictation stream protocol (distinct from Cloud Voice; dictation remains local/fast for text insertion).
- [../REPO-MAP.md](../REPO-MAP.md) — Repository layout across `web/`, `apps/desktop/`, `apps/ios/`, `apps/android/`, and `apps/cli/`.

## Primary External Links

- Google Blog Announcement (Dec 2, 2026): https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-4-live-gemini-4-live-translate/
- Gemini Live API Overview: https://ai.google.dev/gemini-api/docs/live-api
- Model Reference — `gemini-4-live`: https://ai.google.dev/gemini-api/docs/models/gemini-4-live
- Model Reference — `gemini-4-live-translate`: https://ai.google.dev/gemini-api/docs/models/gemini-4-live-translate
- Live API Capabilities & Thinking Guides: https://ai.google.dev/gemini-api/docs/live-api/capabilities · https://ai.google.dev/gemini-api/docs/live-api/thinking
- Live Translation Guide: https://ai.google.dev/gemini-api/docs/live-api/live-translate
- Gemini 4 Audio Model Card: https://deepmind.google/models/model-cards/gemini-4-audio
- Try in Google AI Studio: https://aistudio.google.com/live?model=gemini-4-live
