# `@openagentsinc/workspace-sdk`

Canonical zero-dependency **TypeScript** and **Python 3.11+** clients for the OpenAgents Workspace Action Bus, deterministically generated from `/api/v1/catalog/export?mode=all` via `oa-pro sdk generate`.

## Files

- `Generated/ts/workspace-client.ts` — Zero-dependency strict TypeScript client (`OpenAgentsWorkspaceClient`).
- `Generated/py/workspace_client.py` — Zero-dependency Python 3.11+ client (`OpenAgentsWorkspaceClient`) using `urllib.request`.
- `Generated/catalog.json` — Deterministically sorted canonical action catalog export (`280+` actions).

## Quick Start

### TypeScript / Node 24+

```ts
import { createOpenAgentsWorkspaceClient } from "@openagentsinc/workspace-sdk"

const client = createOpenAgentsWorkspaceClient({
  origin: process.env.OA_API_ORIGIN ?? process.env.OA_CONTROL_PLANE_ORIGIN ?? "https://openagents.com",
  bearerToken: process.env.OA_WORKLOAD_TOKEN,
  defaultScope: "project",
  defaultScopeId: process.env.OA_SCOPE_ID
})

const docs = await client.docs.catalogRead({})
console.log(docs.result)
```

### Python 3.11+

```python
import os
from workspace_client import OpenAgentsWorkspaceClient

client = OpenAgentsWorkspaceClient(
    origin=os.environ.get("OA_API_ORIGIN") or os.environ.get("OA_CONTROL_PLANE_ORIGIN", "https://openagents.com"),
    bearer_token=os.environ.get("OA_WORKLOAD_TOKEN"),
    default_scope="project",
    default_scope_id=os.environ.get("OA_SCOPE_ID"),
)

docs = client.docs.catalog_read({})
print(docs["result"])
```

## Regenerating & Drift Verification

```bash
pnpm --dir apps/web generate:sdk   # Re-export catalog & regenerate TS + Python SDKs
pnpm --dir apps/web check:sdk      # Fail-closed drift, strict tsc, and py_compile gate
```
