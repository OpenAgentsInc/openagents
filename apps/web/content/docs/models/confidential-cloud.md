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

Models prefixed with `confidential/` (such as `confidential/psionic-qwen4`) execute strictly inside hardware-isolated Intel TDX Trust Domains paired with NVIDIA H100 Confidential Computing GPUs.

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
    "model": "confidential/psionic-qwen4",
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
| Intel TDX + H100 CC | `confidential/psionic-qwen4` | 111.6 tok/s | Hardware enclave + VRAM zeroing |
| Cloud TPU v6e-8 | `psionic-qwen4` | 3,238 tok/s | High-throughput batch & streaming |
