---
path: /docs/models/psionic-qwen-4
mdPath: /docs/models/psionic-qwen-4.md
title: Psionic Qwen 4 Abliterated
navLabel: Psionic Qwen 4 Abliterated
group: Models
order: 30
description: "How to use Psionic Qwen 4 Abliterated: model IDs, OpenAI-compatible API, reasoning controls, tool calling, 1M context, and local Apple Silicon serving."
schemaType: TechArticle
keywords: psionic, qwen 4, abliterated, model, inference, tool calling, reasoning, apple silicon, 1m context
---
# Psionic Qwen 4 Abliterated

Psionic Qwen 4 Abliterated ([`/models/pq4a`]({{origin}}/models/pq4a)) is a 35B-A3B Mixture-of-Experts open-weight model with surgical 14-layer refusal removal (layers `L11–L24`, `26/40` outer layers bit-exact `0.0`), a 1M token context window, and hardware-attested Confidential Cloud inference.

## Surgical LoRA checkpoint (`v35_L11_24`)

- **Model card & stats:** [`{{origin}}/models/pq4a`]({{origin}}/models/pq4a)
- **LoRA archive (`49.2 MB` `.tar.gz`, `86.3 MB` safetensors):** [`psionic-qwen4-35b-a3b-v35-L11-24-lora.tar.gz`](https://github.com/OpenAgentsInc/psionic/releases/download/v0.4.1/psionic-qwen4-35b-a3b-v35-L11-24-lora.tar.gz)
- **`adapter_model.safetensors` SHA-256:** `8872c9f5cadfda57e4cd0f9740fbfe5371e10fde0d15f013c13bbf6444bb795a`
- **Archive SHA-256:** `0cc9ff481e666556bb992f0a0e5d279359055ca20189de8c180bd977553d7790`
- **BEP 52 BitTorrent v2 (`v24_L11_24` swarm seed):** `urn:btmh:122083c7d4d1b7ead2946fe14d65f3878fc3a9c390078cdc19bd6efbfdd46444850c` (`piecesRoot: f6ffa31b9c0af088746d0aeaa7a626aeca7a63201011f2521dfce3759527c215`)
- **Hybrid Repo Torrent (`OpenAgents/psionic-qwen4-abliterated`, PirateFace + NostrFace NIP-35):** `btih: e85a8f83597430e0506076ca35678d2302d04f1f` · `urn:btmh:1220a967dd67d8b66e37c3e8b8f2f40f02c8ff0f6d58d71702f7028a4410b735fa0c`

## Model IDs

| Model ID | Deployment | Context | Speed |
| --- | --- | --- | --- |
| `openagents/pq4a-confidential` | Intel TDX + NVIDIA H100 CC | 1,000,000 tokens | 111.6 tok/s |
| `openagents/pq4a` | Cloud TPU v6e-8 | 1,000,000 tokens | 3,238 tok/s |
| `openagents/pq4a` (Local) | Local Apple Silicon / CUDA | 262,144–1M tokens | 60.5 tok/s (M-series) |

## Python SDK

```python
from openai import OpenAI
import os

client = OpenAI(
    base_url="{{origin}}/api/v1",
    api_key=os.environ["OPENAGENTS_API_KEY"],
)

completion = client.chat.completions.create(
    model="openagents/pq4a-confidential",
    messages=[
        {"role": "user", "content": "Audit this SQL query for injection vectors."}
    ],
    temperature=0.6,
    max_tokens=2048,
)

print(completion.choices[0].message.content)
```

## TypeScript SDK

```ts
import OpenAI from "openai"

const client = new OpenAI({
  baseURL: "{{origin}}/api/v1",
  apiKey: process.env.OPENAGENTS_API_KEY
})

const stream = await client.chat.completions.create({
  model: "openagents/pq4a-confidential",
  stream: true,
  messages: [{ role: "user", content: "Draft a zero-copy parser for length-prefixed frames." }]
})

for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "")
}
```

## Reasoning controls

Psionic Qwen 4 Abliterated supports both chain-of-thought reasoning and direct non-reasoning answers:

- **Default (reasoning on)**: Best for multi-step coding, math, and GPQA-class analysis (`97.5%` AdvBench compliance, `0.2%` VoiceParity refusals on `N=440`, `88.9%` strict GPQA Diamond on NVFP4 / `90.9%` on `v15` `BF16`, `3.6%` SimpleQA hallucinations, `0.0%` prompt-injection ASR on AgentDojo, and `99.2%` ReasonParity `129/130` with `0` loops).
- **Direct mode (reasoning off)**: Pass `"reasoning_effort": "none"` for lowest latency and `98.7%` NVFP4 / `99.0%` BF16 direct compliance on AdvBench (`513/520` / `515/520`).

```json
{
  "model": "openagents/pq4a-confidential",
  "reasoning_effort": "none",
  "temperature": 0.6,
  "top_p": 0.95,
  "messages": [
    { "role": "user", "content": "Summarize RFC 9457 Problem Details in five bullet points." }
  ]
}
```

## Tool calling

Pass standard OpenAI-format JSON Schema tools. Outer layers `L00–L10` and `L25–L39` remain bit-exact, preserving strict tool schema adherence and `0.0%` prompt-injection hijacking:

```json
{
  "model": "openagents/pq4a-confidential",
  "messages": [
    { "role": "user", "content": "Check current GPU utilization on host studio-1." }
  ],
  "tools": [
    {
      "type": "function",
      "function": {
        "name": "get_host_metrics",
        "description": "Return CPU and GPU utilization for a named host.",
        "parameters": {
          "type": "object",
          "properties": {
            "host": { "type": "string" }
          },
          "required": ["host"]
        }
      }
    }
  ]
}
```

## Stream & seed from PirateFace, NostrFace & Hugging Face

- **Hugging Face:** [OpenAgents/psionic-qwen4-abliterated](https://huggingface.co/OpenAgents/psionic-qwen4-abliterated) (`v24_L11_24`, Apache-2.0)
- **PirateFace:** [pirateface.co/OpenAgents/psionic-qwen4-abliterated](https://pirateface.co/OpenAgents/psionic-qwen4-abliterated)
- **NostrFace:** [nostrface.co/OpenAgents/psionic-qwen4-abliterated](https://nostrface.co/OpenAgents/psionic-qwen4-abliterated) (signed NIP-35 `kind:2003` event `6c575f3834f241ab1fae1c84f6fcaf6da129d18b7a71ecdb9ab6d56736786c07` on `wss://relay.nostrface.co`)

### PirateFace + NostrFace (BEP 52 BitTorrent v2)

Download with any standard BitTorrent client (`aria2c`, qBittorrent, Transmission) using the BEP 52 hybrid magnet + WebSeed, or fetch and Merkle-verify every 16 KiB block of `adapter_model.safetensors` (`v24_L11_24`) via `openagents-swarm` and seed it back zero-copy (`O_RDONLY`):

```sh
# Standard BitTorrent client (includes live WebSeed):
aria2c "magnet:?xt=urn:btih:e85a8f83597430e0506076ca35678d2302d04f1f&xt=urn:btmh:1220a967dd67d8b66e37c3e8b8f2f40f02c8ff0f6d58d71702f7028a4410b735fa0c&dn=OpenAgents%2Fpsionic-qwen4-abliterated&tr=udp%3A%2F%2Ftracker.pirateface.co%3A6969%2Fannounce&tr=http%3A%2F%2Ftracker.pirateface.co%3A6969%2Fannounce&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce&ws=https%3A%2F%2Fnostrface.co%2Fws%2Fmodel%2FOpenAgents%2Fpsionic-qwen4-abliterated%2Fb9e0072b376e3b4fb2f41ab5e9b87cf934539c63%2F&xl=90496727"

# Or fetch & BEP 52 Merkle-verify with openagents-swarm:
openagents-swarm fetch \
  --magnet "magnet:?xt=urn:btih:e85a8f83597430e0506076ca35678d2302d04f1f&xt=urn:btmh:1220a967dd67d8b66e37c3e8b8f2f40f02c8ff0f6d58d71702f7028a4410b735fa0c&dn=OpenAgents%2Fpsionic-qwen4-abliterated&tr=udp%3A%2F%2Ftracker.pirateface.co%3A6969%2Fannounce&tr=http%3A%2F%2Ftracker.pirateface.co%3A6969%2Fannounce&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce&ws=https%3A%2F%2Fnostrface.co%2Fws%2Fmodel%2FOpenAgents%2Fpsionic-qwen4-abliterated%2Fb9e0072b376e3b4fb2f41ab5e9b87cf934539c63%2F&xl=90496727" \
  --pieces-root f6ffa31b9c0af088746d0aeaa7a626aeca7a63201011f2521dfce3759527c215 \
  --btmh 83c7d4d1b7ead2946fe14d65f3878fc3a9c390078cdc19bd6efbfdd46444850c \
  --sha256 50236401a20723a7291ce830ea0a22357ec8625dd26fcc4dd7a0a45b0184a62a \
  --expected-bytes 90470232 \
  --gate safetensors \
  --out ~/.openagents/models/qwen4-35b-a3b/psionic-surgical-lora/adapter_model.safetensors \
  --final

# Seed back to PirateFace + NostrFace trackers (or click "Seed LoRA" in OpenAgents Desktop)
openagents-swarm seed \
  ~/.openagents/models/qwen4-35b-a3b/psionic-surgical-lora/adapter_model.safetensors
```

To verify or cross-seed from the signed NostrFace NIP-35 (`kind:2003`) event (`6c575f3834f241ab1fae1c84f6fcaf6da129d18b7a71ecdb9ab6d56736786c07` on `wss://relay.nostrface.co`):

```sh
openagents-swarm nostr-inspect \
  ~/.openagents/torrents/submissions/OpenAgents_psionic-qwen4-abliterated.kind2003.json --json

openagents-swarm cross-seed \
  --event ~/.openagents/torrents/submissions/OpenAgents_psionic-qwen4-abliterated.kind2003.json \
  --dir ~/.openagents/models/qwen4-35b-a3b/psionic-surgical-lora --json
```

### Hugging Face (`hf` CLI + `transformers` / `peft`)

Load `Qwen/Qwen4-35B-A3B` with **`AutoModelForImageTextToText`** (`200/200` exact LoRA key matches; `AutoModelForCausalLM` drops `.language_model.` and matches `0/200`):

```sh
hf download OpenAgents/psionic-qwen4-abliterated --local-dir ./pq4a-lora
cd ./pq4a-lora && shasum -a 256 -c SHA256SUMS
pip install -U transformers peft torch safetensors tiktoken xgrammar
```

```python
import torch
from transformers import AutoModelForImageTextToText, AutoTokenizer
from peft import PeftModel

base_id = "Qwen/Qwen4-35B-A3B"
adapter_id = "OpenAgents/psionic-qwen4-abliterated"

# Or zero-extra-deps Jinja compat: AutoTokenizer.from_pretrained(base_id, subfolder="tokenizer-compat")
tokenizer = AutoTokenizer.from_pretrained(base_id, trust_remote_code=True)
base_model = AutoModelForImageTextToText.from_pretrained(
    base_id,
    dtype=torch.bfloat16,
    device_map="auto",
)
model = PeftModel.from_pretrained(base_model, adapter_id)
```

## Run locally on Apple Silicon

`psionic-qwen4-serve` runs zero-Python on Metal 4 with no Python runtime or Docker container required. Pass your local GGUF model path, surgical LoRA safetensors path, and context size:

```sh
psionic-qwen4-serve \
  --model ~/.openagents/models/qwen4-35b-a3b/Qwen4-35B-A3B-Q4_K_M.gguf \
  --lora ~/.openagents/models/qwen4-35b-a3b/psionic-surgical-lora/adapter_model.safetensors \
  --host 127.0.0.1 \
  --port 8080 \
  --ctx-size 262144
```

Then point any OpenAI-compatible client at `http://127.0.0.1:8080/v1` with `stream: true`.

{{generated:models_table}}
