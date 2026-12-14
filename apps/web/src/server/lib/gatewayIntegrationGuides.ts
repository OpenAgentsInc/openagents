// Firm reason: 1 (Copyable coding-agent integration setup guides and /llms-full.txt for https://openagents.com/api/v1 — #14709 GW-05).
import {
  computeModelDiscountPercent,
  formatPerMillionUsd6,
  GATEWAY_MODEL_CATALOG
} from "@openagentsinc/shared/gateway.ts"

export interface GatewayIntegrationGuide {
  readonly slug: string
  readonly path: `/docs/integrations/${string}.md`
  readonly title: string
  readonly summary: string
  readonly render: (origin: string) => string
}

const cleanOrigin = (origin: string): string =>
  origin.trim().replace(/\/+$/, "") || "https://openagents.com"

export const GATEWAY_INTEGRATION_GUIDES: ReadonlyArray<GatewayIntegrationGuide> = [
  {
    slug: "claude-code",
    path: "/docs/integrations/claude-code.md",
    title: "Claude Code setup",
    summary: "Connect Claude Code to https://openagents.com/api/v1 via Anthropic Messages API.",
    render: (origin) => {
      const base = `${cleanOrigin(origin)}/api/v1`
      return `# Claude Code — OpenAgents Inference Gateway

Point Claude Code at OpenAgents' Anthropic-compatible Messages endpoint on \`${base}\`.

## 1. Set environment variables
\`\`\`sh
export ANTHROPIC_BASE_URL="${base}"
export ANTHROPIC_API_KEY="oa_live_YOUR_API_KEY"
\`\`\`

## 2. Verify with a live request
\`\`\`sh
curl -sS "${base}/messages" \\
  -H "x-api-key: $ANTHROPIC_API_KEY" \\
  -H "anthropic-version: 2023-06-01" \\
  -H "content-type: application/json" \\
  -d '{
    "model": "openagents/pq4a-confidential",
    "max_tokens": 128,
    "messages": [{"role": "user", "content": "Reply with: connected"}]
  }'
\`\`\`

## Notes
- Both \`Authorization: Bearer oa_live_...\` and \`x-api-key: oa_live_...\` are accepted.
- Zero prompt retention is active by default; add \`"zdr": true\` to enforce hardware-attested AtLevel-4 TEE GPUs.
- Send \`x-oa-prompt-cache-session: <stable-id>\` for sticky KV/prompt-cache routing across turns.
`
    }
  },
  {
    slug: "codex",
    path: "/docs/integrations/codex.md",
    title: "Codex setup",
    summary: "Connect Codex to https://openagents.com/api/v1 via OpenAI Responses API.",
    render: (origin) => {
      const base = `${cleanOrigin(origin)}/api/v1`
      return `# Codex — OpenAgents Inference Gateway

Point Codex at OpenAgents' OpenAI Responses endpoint on \`${base}\`.

## 1. Configure \`~/.codex/config.toml\`
\`\`\`toml
model_provider = "openagents"
model = "openagents/pq4a"

[model_providers.openagents]
name = "OpenAgents"
base_url = "${base}"
env_key = "OPENAGENTS_API_KEY"
wire_api = "responses"
\`\`\`

## 2. Export your key and verify
\`\`\`sh
export OPENAGENTS_API_KEY="oa_live_YOUR_API_KEY"
curl -sS "${base}/responses" \\
  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"openagents/pq4a","input":"Reply with: connected","max_output_tokens":64}'
\`\`\`
`
    }
  },
  {
    slug: "cursor",
    path: "/docs/integrations/cursor.md",
    title: "Cursor setup",
    summary: "Connect Cursor to https://openagents.com/api/v1 via OpenAI Chat Completions.",
    render: (origin) => {
      const base = `${cleanOrigin(origin)}/api/v1`
      return `# Cursor — OpenAgents Inference Gateway

1. Open **Settings → Models → OpenAI API Key**.
2. Set **Override OpenAI Base URL** to \`${base}\`.
3. Paste your \`oa_live_...\` API key.
4. Add custom model IDs such as \`openagents/pq4a-confidential\`, \`openagents/pq4a\`, or \`google/gemini-4-neon\`.
`
    }
  },
  {
    slug: "cline",
    path: "/docs/integrations/cline.md",
    title: "Cline setup",
    summary: "Connect Cline to https://openagents.com/api/v1.",
    render: (origin) => {
      const base = `${cleanOrigin(origin)}/api/v1`
      return `# Cline — OpenAgents Inference Gateway

1. Open Cline **Settings → API Provider → OpenAI Compatible**.
2. Set **Base URL** to \`${base}\`.
3. Set **API Key** to \`oa_live_YOUR_API_KEY\`.
4. Set **Model ID** to \`openagents/pq4a\` or \`openagents/pq4a-confidential\`.
`
    }
  },
  {
    slug: "roo-code",
    path: "/docs/integrations/roo-code.md",
    title: "Roo Code setup",
    summary: "Connect Roo Code to https://openagents.com/api/v1.",
    render: (origin) => {
      const base = `${cleanOrigin(origin)}/api/v1`
      return `# Roo Code — OpenAgents Inference Gateway

1. Open Roo Code **Provider Settings → OpenAI Compatible**.
2. Set **Base URL** to \`${base}\`.
3. Set **API Key** to \`oa_live_YOUR_API_KEY\`.
4. Select \`openagents/pq4a\` (TPU/Swarm) or \`openagents/pq4a-confidential\` (AtLevel-4 TEE ZDR).
`
    }
  },
  {
    slug: "opencode",
    path: "/docs/integrations/opencode.md",
    title: "OpenCode setup",
    summary: "Connect OpenCode to https://openagents.com/api/v1.",
    render: (origin) => {
      const base = `${cleanOrigin(origin)}/api/v1`
      return `# OpenCode — OpenAgents Inference Gateway

\`\`\`sh
export OPENAI_BASE_URL="${base}"
export OPENAI_API_KEY="oa_live_YOUR_API_KEY"
\`\`\`

Select \`openagents/pq4a\`, \`openagents/pq4a-confidential\`, or \`openagents\` in your OpenCode provider config.
`
    }
  },
  {
    slug: "openai-node",
    path: "/docs/integrations/openai-node.md",
    title: "OpenAI Node SDK setup",
    summary: "Drop-in OpenAI Node/TypeScript SDK configuration for https://openagents.com/api/v1.",
    render: (origin) => {
      const base = `${cleanOrigin(origin)}/api/v1`
      return `# OpenAI Node SDK — OpenAgents Inference Gateway

\`\`\`ts
import OpenAI from "openai"

const client = new OpenAI({
  baseURL: "${base}",
  apiKey: process.env.OPENAGENTS_API_KEY
})

const res = await client.chat.completions.create({
  model: "openagents/pq4a-confidential",
  messages: [{ role: "user", content: "Reply with: connected" }]
})

console.log(res.choices[0]?.message.content)
\`\`\`
`
    }
  },
  {
    slug: "openai-python",
    path: "/docs/integrations/openai-python.md",
    title: "OpenAI Python SDK setup",
    summary: "Drop-in OpenAI Python SDK configuration for https://openagents.com/api/v1.",
    render: (origin) => {
      const base = `${cleanOrigin(origin)}/api/v1`
      return `# OpenAI Python SDK — OpenAgents Inference Gateway

\`\`\`python
import os
from openai import OpenAI

client = OpenAI(
    base_url="${base}",
    api_key=os.environ["OPENAGENTS_API_KEY"],
)

resp = client.chat.completions.create(
    model="openagents/pq4a-confidential",
    messages=[{"role": "user", "content": "Reply with: connected"}],
)
print(resp.choices[0].message.content)
\`\`\`
`
    }
  }
]

export const buildGatewayLlmsFullTxt = (origin: string): string => {
  const o = cleanOrigin(origin)
  const base = `${o}/api/v1`
  const rows = GATEWAY_MODEL_CATALOG.map((m) => {
    const disc = computeModelDiscountPercent(m).toFixed(2)
    return `| \`${m.id}\` | $${formatPerMillionUsd6(m.inputPerMillionMicros)} | $${formatPerMillionUsd6(m.outputPerMillionMicros)} | ${disc}% | ${m.zdr ? `AtLevel ${m.atLevel} TEE` : "Standard"} | ${m.verifiedQuantizations.join(", ")} |`
  }).join("\n")

  const guideLinks = GATEWAY_INTEGRATION_GUIDES.map(
    (g) => `- [${g.title}](${o}${g.path}): ${g.summary}`
  ).join("\n")

  return `# OpenAgents Inference Gateway — Full Documentation

> Prepaid USD-credit, OpenAI- and Anthropic-compatible 4-plane inference gateway at \`${base}\`. Zero prompt retention by default, hardware-attested AtLevel-4 TEE ZDR, never-above-list rate-lock, and verified open-weight models.

## Base URL & Authentication
- Base URL: \`${base}\`
- Auth headers: \`Authorization: Bearer oa_live_...\` or \`x-api-key: oa_live_...\` (\`Authorization\` wins if both are sent).
- Scopes: \`mesh:inference\` (inference), \`usage:read\` (usage & savings reports), \`account:read\` (balance & auto-recharge).
- White-label keys: enable \`whiteLabel: true\` on an API key to strip \`x-oa-*\` headers and \`billing\` fields while keeping \`request_id\` / \`x-request-id\`.

## Core Wire Endpoints
- \`POST ${base}/chat/completions\` — OpenAI Chat Completions (buffered & SSE)
- \`POST ${base}/completions\` — OpenAI raw text Completions
- \`POST ${base}/messages\` & \`POST ${base}/messages/count_tokens\` — Anthropic Messages API (Claude Code compatible)
- \`POST ${base}/responses\` — OpenAI Responses API (Codex compatible)
- \`GET ${base}/models\` (public) & \`GET ${base}/pricing/changes?since=<RFC3339>\`
- \`GET ${base}/models/supply?model=...&min_discount_percent=...&zdr=true\`
- \`GET ${base}/openapi.json\` — OpenAPI 3.1 specification
- \`GET ${base}/account/balance\` & \`GET/PUT ${base}/account/auto-recharge\`
- \`GET ${base}/usage/requests\`, \`GET ${base}/usage/daily\`, \`GET ${base}/usage/team-savings\`
- \`GET/POST ${base}/keys/:keyId/task-budgets\`, \`GET/PATCH .../task-budgets/:budgetId\`, \`POST .../close\`
- \`GET/POST ${base}/experiments\`, \`GET ${base}/experiments/:experimentId\`, \`POST ${base}/feedback\`

## Declarative Per-Request Controls
- \`min_discount_percent\` (\`0..99.99\`), \`max_input_usd_per_million\`, \`max_output_usd_per_million\` — fail-closed \`503 min_discount_unavailable\`.
- \`ranking\`: \`balance\` (default) | \`discount\` (\`cost\`) | \`speed\` (\`ttft\`) | \`throughput\` (\`tps\`) | \`privacy\` | \`local_first\` (Plane 0 \`$0.00\` first).
- \`zdr: true\` — strict AtLevel-4 hardware-attested ZDR (Plane 0 Local / Plane 1 Confidential Cloud TEE / TEE Pylons).
- \`provider.quantizations\` — verified Psionic/BEP-52 builds only (fail-closed \`400 no_capable_providers_available\`).
- \`x-oa-prompt-cache-session\` & \`x-oa-prompt-cache: on|off|passthrough|require\` — sticky prompt-cache routing.
- \`X-OA-Task-Budget\` — atomic per-task USD cap (\`402 task_budget_exceeded\`).
- \`X-OA-Experiment\` + \`X-OA-End-User\` — deterministic sticky A/B routing + \`POST ${base}/feedback\`.

## Live Model Catalog (USD per 1M tokens)
| Model | Input | Output | Discount vs. List | ZDR / Privacy | Verified Quantizations |
| --- | ---: | ---: | ---: | --- | --- |
${rows}

## Integration Setup Guides
${guideLinks}
`
}
