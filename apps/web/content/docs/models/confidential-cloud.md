---
path: /docs/models/confidential-cloud
mdPath: /docs/models/confidential-cloud.md
title: Confidential Cloud
navLabel: Confidential Cloud
group: Models
order: 40
description: "Hardware-attested inference on Intel TDX and NVIDIA H100 Confidential Computing with per-request VRAM zeroing and zero data retention."
schemaType: TechArticle
keywords: confidential cloud, tdx, h100, attestation, privacy, vram zeroing, enclave
---
# Confidential Cloud

Models prefixed with `confidential/` (such as `openagents/pq4a-confidential`) execute strictly inside hardware-isolated Intel TDX Trust Domains paired with NVIDIA H100 Confidential Computing GPUs.

## Security guarantees

- **Encrypted memory**: Prompts, KV caches, and generated tokens stay encrypted in CPU RAM (Intel TDX) and GPU HBM (NVIDIA H100 CC) and are inaccessible to the cloud host OS or hypervisor.
- **Per-request VRAM zeroing**: KV-cache pages are scrubbed immediately when a request finishes or disconnects.
- **Zero data retention**: Request bodies and completions are never logged, cached on disk, or used for training.
- **Native zero-Python binary**: `psionic-qwen4-serve` runs directly inside the measured enclave image with a minimal trusted computing base.

## Enforce TEE-only routing

Pin requests strictly to hardware-attested Confidential Cloud nodes using the `confidential/` model prefix, the `@tier:tee` selector, or the `X-OpenAgents-Min-Tier: tee` header so requests never fall back to non-enclave hosts:

```sh
curl -sS {{origin}}/api/v1/chat/completions \
  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \
  -H "Content-Type: application/json" \
  -H "X-OpenAgents-Min-Tier: tee" \
  -d '{
    "model": "openagents/pq4a-confidential",
    "messages": [
      { "role": "user", "content": "Review this authentication handler for timing side channels." }
    ]
  }'
```

> [!IMPORTANT]
> If no TEE node is available, the router fails closed rather than downgrading isolation.

## Choosing between Confidential Cloud and TPU

| Backend | Model ID | Throughput | Isolation |
| --- | --- | --- | --- |
| Intel TDX + H100 CC | `openagents/pq4a-confidential` | 111.6 tok/s | Hardware enclave + VRAM zeroing |
| Cloud TPU v6e-8 | `openagents/pq4a` | 3,238 tok/s | High-throughput batch & streaming |

## Gateway controls and wire compatibility

All Confidential Cloud and 4-plane models are served under `{{origin}}/api/v1` with both OpenAI (`POST /api/v1/chat/completions`, `POST /api/v1/responses`) and Anthropic (`POST /api/v1/messages`, `POST /api/v1/messages/count_tokens`) wire compatibility using either `Authorization: Bearer oa_live_...` or `x-api-key: oa_live_...`.

- **Strict ZDR (`"zdr": true`)**: Enforces AtLevel-4 isolation (Plane 0 local or Plane 1 Confidential Cloud TEE) with zero default prompt retention.
- **Price ceilings (`min_discount_percent`, `max_input_usd_per_million`, `max_output_usd_per_million`)**: Fails closed with HTTP `503` when no eligible plane meets the ceiling; preflight with `GET /api/v1/models/supply`.
- **Verified quantizations (`provider.quantizations`)**: Filters strictly against verified Psionic/BEP-52 builds; never silently downgrades precision.
- **Live pricing & catalog**: Compare live USD per-1M rates, reference list discounts, and attested ZDR status at `{{origin}}/markets` or machine-readable `GET /api/v1/models` (`sha256` `pricing_version`).
- **Coding-agent setup guides**: Copyable drop-in guides live at `{{origin}}/llms-full.txt`, `{{origin}}/docs/integrations/claude-code.md`, `{{origin}}/docs/integrations/codex.md`, `{{origin}}/docs/integrations/cursor.md`, `{{origin}}/docs/integrations/cline.md`, `{{origin}}/docs/integrations/roo-code.md`, `{{origin}}/docs/integrations/opencode.md`, `{{origin}}/docs/integrations/openai-node.md`, and `{{origin}}/docs/integrations/openai-python.md`.
