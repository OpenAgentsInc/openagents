# Sarah 100% Local Apple Silicon Voice Runtime (`#14635`)

Local-only `$0.00` speech-to-speech + live residual-stream persona-vector steering runtime for Apple Silicon (Metal GPU). Tooling / local workbench only — never shipped inside Web/Desktop bundles.

## Local Weights (`~/.openagents/models/`)

| Stage | Model | Local Path |
|---|---|---|
| STT | Psionic Parakeet TDT 0.6B v3 (`--gpu` Metal) | `~/.openagents/models/parakeet/parakeet-tdt-0.6b-v3-541d1f99` |
| Turn EOU | Pipecat Smart Turn v3.2 ONNX | `~/.openagents/models/smart-turn-v3/smart-turn-v3.2-cpu.onnx` |
| Brain + Steering | `mlx-community/Qwen3-4B-4bit` | `~/.openagents/models/qwen3-4b-4bit` |
| Persona Vectors | 4 contrast-pair residual vectors (`wit`, `conciseness`, `anti_sycophancy`, `warmth`) | `~/.openagents/models/sarah-persona-vectors/qwen3-4b-vectors.npz` |
| Speech Synth | `mlx-community/csm-1b` + `kyutai/mimi` (24kHz) | `~/.openagents/models/csm-1b` & `~/.openagents/models/mimi` |

## Commands

```bash
# 1. Extract / refresh residual-stream persona vectors + deterministic steering sweep
~/.openagents/venvs/sarah-local-voice/bin/python scripts/sarah-local-voice/persona_vectors.py --sweep

# 2. Start the local Metal voice server on http://127.0.0.1:8795
~/.openagents/venvs/sarah-local-voice/bin/python scripts/sarah-local-voice/local_voice_server.py

# 3. Run full end-to-end verification (Smart Turn + Steering + Parakeet GPU + CSM-1B/Mimi 24kHz)
~/.openagents/venvs/sarah-local-voice/bin/python scripts/sarah-local-voice/verify_local_pipeline.py
```

## HTTP API (`127.0.0.1:8795`)

- `GET /health` — hardware, loaded models, active residual-stream vector weights & layers.
- `GET /v1/steering` / `POST /v1/steering` — read or live-update `wit`, `conciseness`, `anti_sycophancy`, `warmth` (`[-2.5, +2.5]`) with zero model reload.
- `POST /v1/smart-turn` — multipart WAV upload -> Smart Turn v3.2 semantic end-of-utterance probability.
- `POST /v1/transcribe` — multipart WAV upload -> Psionic Parakeet Metal GPU transcript + Smart Turn score.
- `POST /v1/chat` — steered Qwen3-4B Metal reply using `docs/sarah/SOUL.md`.
- `POST /v1/speak` — Sesame CSM-1B + Kyutai Mimi 24kHz RIFF WAV synthesis.
- `POST /v1/voice-turn` — complete end-to-end speech-to-speech turn (WAV/text in -> Smart Turn + Parakeet + Steered Qwen3 + CSM-1B/Mimi 24kHz WAV out).
