---
path: /docs/psionic-code/models-and-reasoning
mdPath: /docs/psionic-code/models-and-reasoning.md
title: Models, Cloud Auth & Reasoning Levels — Psionic Code
navLabel: Models, Cloud & Reasoning
group: Psionic Code
order: 42
description: "Configure OpenAgents Cloud (Gemini 4 Neon, Gemini 4 Carbon, PQ4A, DeepSeek V4.1), local Apple Silicon Metal auto-boot, BYOK providers, reasoning effort levels, and PQ4A decoder harness profiles in Psionic Code."
schemaType: TechArticle
keywords: psionic code models, gemini 4 neon, gemini 4 carbon, pq4a, reasoning effort, openagents cloud, local metal, decoder harness
---
# Models, Cloud Auth & Reasoning Levels

Psionic Code discovers **both OpenAgents Cloud and Local Apple Silicon Metal models** into a single grouped `/model` catalog, remembers your preferred model and reasoning settings across restarts, and lets you switch providers live without leaving the terminal.

## Execution modes

Choose how Psionic Code discovers and selects endpoints via CLI flags or `/mode` inside chat:

| Mode | CLI flag | Behavior |
|---|---|---|
| `auto` (default) | `--mode auto` | Discovers both OpenAgents Cloud and Local Metal models; prefers an already-running flagship local Metal server, then authenticated OpenAgents Cloud, then auto-booted local Metal. |
| `cloud` | `--cloud` | Restricts discovery and routing to OpenAgents Cloud Gateway (`{{origin}}/api/v1`) and BYOK cloud API keys. |
| `local` | `--local` | Restricts discovery to local Psionic Metal servers and loopback OpenAI-compatible chat servers (`$0.00`, zero network calls). |

Switch live inside any session with `/mode auto`, `/mode cloud`, or `/mode local`.

## OpenAgents Cloud authentication

Psionic Code supports three authentication methods against `{{origin}}`:

1. **Browser OAuth (WorkOS AuthKit PKCE):**
   ```sh
   psionic-code login
   psionic-code login --provider google
   ```
2. **Headless 6-digit email code (SSH / remote servers):**
   ```sh
   psionic-code login --email you@domain.com
   ```
3. **API key or environment variable:**
   ```sh
   psionic-code login --api-key oa_live_...
   # Or per-command via environment:
   export OPENAGENTS_TOKEN=oa_live_...
   ```

Inside the TUI, use `/login`, `/login email <addr>`, `/login code <addr> <6-digits>`, `/login key <token>`, `/whoami` (displays account email and USD credits), and `/logout`. Credentials are stored with `0600` permissions in `~/.openagents/psionic-code/auth.json` (or created via `psionic-code login`).

## Supported models

### OpenAgents Cloud Gateway (`{{origin}}/api/v1`)

Once logged in, Psionic Code queries `{{origin}}/api/v1/models` and enriches flagship entries with short aliases for fast switching in both the main session and subagents:

| Model ID | Short alias | Description |
|---|---|---|
| `google/gemini-helium` | `helium` | Gemini Helium via OpenAgents Cloud (1M context, fast high-volume coding & subagents) |
| `google/gemini-4-neon` | `neon` | Gemini 4 Neon via OpenAgents Cloud (1M context, reasoning levels, tool calling) |
| `google/gemini-4-carbon` | `carbon` | Gemini 4 Carbon via OpenAgents Cloud (1M context, reasoning levels, tool calling) |
| `openagents/pq4a` | `pq4a` | Psionic Qwen 4 Abliterated on OpenAgents TPU & Swarm fleet |
| `openagents/pq4a-confidential` | `pq4a-confidential` | Hardware-attested Confidential Cloud PQ4A (Intel TDX + NVIDIA H100 CC) |
| `openagents/psionic-deepseek-v41-1214` | `deepseek-v41` | DeepSeek V4.1 Flash 1214 on OpenAgents TPU fleet |
| `openagents/inkling-2-mini-64k` | `inkling-2-mini` | Inkling 2 Mini 64K fast coding model |

Even if `/api/v1/models` transiently times out while authenticated, Psionic Code preserves core cloud entries (`google/gemini-helium`, `google/gemini-4-neon`, `google/gemini-4-carbon`, `openagents/pq4a-confidential`, `openagents/pq4a`) so Helium, Neon, Carbon, and Cloud PQ4A remain immediately selectable. Requesting `helium`, `neon`, `carbon`, or `pq4a-confidential` while unauthenticated or in `--local` mode fails fast with an actionable `/login` prompt instead of silently forwarding to a local server.

### Cloud Confidential PQ4A with Zeratul & Mobile Pairing

To run interactive inference against hardware-attested Cloud PQ4A (`openagents/pq4a-confidential` via `https://openagents.com/api/v1`) without contending on the local Apple Silicon Metal GPU lock (`/tmp/psionic-metal-heavy.lock`):

```sh
# Interactive TUI on Confidential Cloud PQ4A (with Zeratul crafted Working Memory + local Zealot)
psionic-code --agent zeratul -m openagents/pq4a-confidential
# Or equivalently in cloud mode:
psionic-code --cloud --agent zeratul

# Raw kv-append transcript mode on Confidential Cloud PQ4A
psionic-code -m openagents/pq4a-confidential

# Headless one-shot turn
psionic-code -p "Summarize git status" --agent zeratul -m openagents/pq4a-confidential

# Pair Psionic Code Mobile (iOS) so iPhone Zeratul threads run on Confidential Cloud PQ4A
psionic-code pair --cloud
# Or pin explicitly:
psionic-code pair -m openagents/pq4a-confidential --agent zeratul
```

Inside an active TUI session on `openagents/pq4a-confidential`, `/agent zeratul` toggles Zeratul's crafted Working Memory strategy (`strategy=zeratul-crafted`) while keeping inference on OpenAgents Cloud, and `/agent pq4a` returns to standard `kv-append` history.

### BYOK cloud providers

Setting any of these environment variables adds the provider to `/model` automatically:

- `ANTHROPIC_API_KEY` — Anthropic Messages API
- `OPENAI_API_KEY` — OpenAI Chat Completions
- `OPENROUTER_API_KEY` — OpenRouter
- `FIREWORKS_API_KEY` — Fireworks AI

### Local Apple Silicon Metal (`$0.00`)

Psionic Code automatically detects running local Psionic servers (`127.0.0.1:8093` for PQ4A / Qwen4, `127.0.0.1:18794` for Inkling, `127.0.0.1:18197` for Pylon) as well as installed models under `~/.openagents/models/`:

- Selecting `local/pq4a` or `local/psionic-inkling-2-mini` from `/model` (or passing `-m local/pq4a`) automatically boots the native local Metal inference server on demand.
- Non-chat models (audio/music models, embeddings, ASR, and completions-only endpoints) are strictly filtered out of the chat catalog.

Switch models anytime with `/model` (lists numbered Cloud and Local groups) or `/model <number|id|alias>`:

```text
/model neon
/model carbon
/model local/pq4a
```

## Reasoning levels (`--effort` / `/effort`)

Psionic Code gives you explicit control over model reasoning depth across **both Cloud and Local models**:

| Level | Cloud behavior (`Neon`, `Carbon`, `PQ4A`, …) | Local PQ4A behavior |
|---|---|---|
| `off` | Sends `reasoning_effort: "off"` | Disables thinking tokens |
| `low` | Sends `reasoning_effort: "low"` (Gemini `LOW`) | 256-token fast thinking |
| `medium` | Sends `reasoning_effort: "medium"` (Gemini `MEDIUM`) | 1024-token balanced reasoning |
| `high` | Sends `reasoning_effort: "high"` (Gemini `HIGH`) | 4096-token deep reasoning |
| `xhigh` | Sends `reasoning_effort: "xhigh"` (max reasoning) | 8192-token maximum reasoning |
| `auto` | Omits `reasoning_effort` (uses cloud gateway default) | Round-adaptive IR6 effort (fast `low` on discovery/synthesis, escalates to `medium`/`high` on tool errors) |

```sh
# Set reasoning level from CLI
psionic-code --cloud -m neon --effort high
psionic-code --cloud -m carbon --effort low -p "Summarize git diff --stat"

# Configure independent reasoning level for delegated subagents
psionic-code --cloud -m neon --effort high --subagent-model carbon --subagent-effort low
```

Inside chat, switch live with `/effort <off|low|medium|high|xhigh|auto>` or `/agents effort <off|low|medium|high|xhigh|auto|inherit>`. Toggle visible thinking traces in the TUI anytime with `Ctrl+O`.

## PQ4A decoder harness profiles (`--harness` / `/harness`)

When running local Apple Silicon Metal `local/pq4a`, you can tune the in-decoder repetition & syntax guard profile:

- `/harness auto` (default) — Adaptive decoder guard profile
- `/harness off | fast | balanced | peak` — Explicit guard strength

## Persisted preferences

Your last selected `mode`, `model`, `subagentModel`, `subagentEffort`, `reasoningEffort`, `decoderHarness`, and `theme` are saved atomically to `~/.openagents/psionic-code/preferences.json` so restarting `psionic-code` always boots right back into your chosen configuration.
