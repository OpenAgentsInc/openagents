---
path: /docs/sdk
mdPath: /docs/sdk.md
title: Workspace SDK
navLabel: Workspace SDK (TS & Python)
group: CLI & SDKs
order: 90
description: "Zero-dependency TypeScript and Python 3.11+ Workspace SDKs generated deterministically from /api/v1/catalog/export."
schemaType: TechArticle
keywords: sdk, workspace-sdk, typescript, python, codegen, catalog
---
# Workspace SDK (`@openagentsinc/workspace-sdk`)

OpenAgents generates deterministic, zero-dependency **TypeScript** and **Python 3.11+** clients directly from `GET {{origin}}/api/v1/catalog/export` so SDK methods stay 100% synchronized with the Workspace Action Bus.

## Generate or check freshness

```sh
oa-pro sdk generate --lang ts --origin {{origin}} --out ./sdk/ts
oa-pro sdk generate --lang py --origin {{origin}} --out ./sdk/py
oa-pro sdk generate --lang ts --origin {{origin}} --out ./sdk/ts --check
```

In the monorepo, `pnpm --dir apps/web generate:sdk` regenerates `packages/workspace-sdk/Generated/{ts,py,catalog.json}` and `pnpm --dir apps/web check:sdk` fails closed on any catalog drift.

## TypeScript usage

The snippet below is verified by `pnpm doctest` (`@effect/doctest`) against the live `@openagentsinc/workspace-sdk` package:

```ts import.meta.vitest name="createOpenAgentsWorkspaceClient invokes typed Action Bus methods"
import { createOpenAgentsWorkspaceClient } from "@openagentsinc/workspace-sdk"

const calls: Array<string> = []
const mockFetch: typeof fetch = async (input) => {
  calls.push(String(input))
  return new Response(
    JSON.stringify({
      request_id: "req_demo_1",
      action: "openagents.memory.list_facts",
      version: 1,
      result: { facts: [] }
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  )
}

const sdk = createOpenAgentsWorkspaceClient({
  origin: "https://openagents.com",
  bearerToken: "oa_demo_token",
  defaultScope: "project",
  defaultScopeId: "prj_demo",
  fetchImpl: mockFetch
})

const response = await sdk.memory.listFacts({})
if (response.action !== "openagents.memory.list_facts" || calls.length !== 1) {
  throw new Error("Expected typed Workspace Action Bus invocation")
}
```

## Python 3.11+ usage

```python
from workspace_client import OpenAgentsWorkspaceClient
import os

sdk = OpenAgentsWorkspaceClient(
    origin="{{origin}}",
    bearer_token=os.environ["OPENAGENTS_TOKEN"],
    default_scope="project",
    default_scope_id=os.environ["OA_PROJECT_ID"],
)

facts = sdk.memory.list_facts({})
print(facts)
```

Browse all generated actions on the [Workspace Action Bus]({{origin}}/docs/api/actions) reference page.
