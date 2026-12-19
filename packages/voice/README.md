# `@openagentsinc/voice`

Real-time cloud voice SDK for OpenAgents Desktop, Web, iOS, Android, and CLI, built on **Effect v4** and Google's **Gemini 4 Live** (`gemini-4-live`) and **Gemini 4 Live Translate** (`gemini-4-live-translate`).

## Subpath Exports

| Subpath | Contents |
| --- | --- |
| `@openagentsinc/voice` | Root barrel exporting contracts, protocol, audio, client, and tokens |
| `@openagentsinc/voice/contracts` | Pure Effect `Schema` types, tagged errors, and voice presets (`SARAH_VOICE_PRESET` → `Sulafat`) |
| `@openagentsinc/voice/protocol` | Pure `BidiGenerateContent` WebSocket URL builders, setup/audio/text/video encoders, and server message parser |
| `@openagentsinc/voice/audio` | Zero-WASM PCM16/Float32 resampling, base64 codec, RMS metering, and browser WebAudio `AudioWorklet` capture + 24 kHz barge-in playback |
| `@openagentsinc/voice/client` | `GeminiLiveVoiceSession` real-time bidirectional conversation manager |
| `@openagentsinc/voice/tokens` | Server / Electron-Main ephemeral token minter (`POST /v1beta/auth_tokens`) and prebuilt voice catalog helper |
| `@openagentsinc/voice/psionic-csm` | Local Apple Metal `psionic-csm-serve` Effect v4 client (`health`, `speakWav`, `speakStream` 24 kHz PCM16/Float32 with `Segment[]` context & `< 5 ms` `AbortSignal` barge-in, `setLora`, `smartTurn`) |

## Sarah (`Sulafat`) Default Preset

Defaults to **`gemini-4-live`** with voice **`Sulafat`** (`en-US`, fast default `MINIMAL` thinking level, dual input/output audio transcription, and Sarah's grounded conversational collaborator direction from `docs/sarah/sarah-direction.json`).

## License

MIT + NO CLAUDE License (`MITNC-1.0`, `LicenseRef-MITNC-1.0`) — see [LICENSE](LICENSE).
