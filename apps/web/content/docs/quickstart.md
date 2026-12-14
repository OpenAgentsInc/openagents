---
path: /docs/quickstart
mdPath: /docs/quickstart.md
title: Quickstart
navLabel: Quickstart
group: Get started
order: 20
description: "Create an API key, run your first Psionic Qwen 4 Abliterated completion, or launch OpenAgents Desktop locally."
schemaType: TechArticle
keywords: quickstart, getting started, api key, sdk, desktop, setup
---
# Quickstart

Go from zero to your first completion on `openagents/pq4a-confidential` or a local coding agent in 60 seconds.

> [!TIP]
> Local Agent Q on OpenAgents Desktop requires zero cloud account and costs `$0.00`. Create an API key only when calling hosted Confidential Cloud or Cloud TPU models.

## 1. Create an API key

Log in at [{{origin}}/login]({{origin}}/login), open **Settings → API keys**, and create a scoped key. Export it in your shell:

```sh
export OPENAGENTS_API_KEY="oa_live_..."
```

New accounts can add pay-as-you-go credits under **Billing**, or run models locally for `$0.00` with no account required.

## 2. Run your first completion

OpenAgents exposes an OpenAI-compatible `/api/v1/chat/completions` endpoint, so existing SDKs work by swapping `baseURL` and `apiKey`:

```ts
import OpenAI from "openai"

const client = new OpenAI({
  baseURL: "{{origin}}/api/v1",
  apiKey: process.env.OPENAGENTS_API_KEY
})

const response = await client.chat.completions.create({
  model: "openagents/pq4a-confidential",
  messages: [
    { role: "system", content: "You are a concise systems engineer." },
    { role: "user", content: "Explain how Intel TDX protects inference prompts." }
  ]
})

console.log(response.choices[0]?.message.content)
```

## 3. Stream responses

Set `stream: true` to receive Server-Sent Events (SSE) as tokens are generated:

```sh
curl -sN {{origin}}/api/v1/chat/completions \
  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openagents/pq4a-confidential",
    "stream": true,
    "messages": [{ "role": "user", "content": "List three properties of lock-free ring buffers." }]
  }'
```

## 4. Or install OpenAgents Desktop

Download the signed macOS, Windows, or Linux app from [{{origin}}/download]({{origin}}/download). Local Agent Q works out of the box on Apple Silicon with zero cloud login required.
