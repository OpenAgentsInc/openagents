import type { WorkspaceFunctionRuntime } from "@openagentsinc/shared/workspace-functions.ts"

/**
 * Canonical starter templates for `WorkspaceFunctionService` (`nodejs24` and `python3`)
 * dogfooding the generated `@openagentsinc/workspace-sdk` client pattern with
 * `OA_WORKLOAD_TOKEN` and `OA_API_ORIGIN` (`#14561`).
 */
export const WORKSPACE_FUNCTION_NODEJS24_STARTER_TEMPLATE = `// OpenAgents Workspace Function Starter (nodejs24)
// Uses the canonical generated createOpenAgentsWorkspaceClient with OA_WORKLOAD_TOKEN & OA_API_ORIGIN.
import { createOpenAgentsWorkspaceClient } from "@openagentsinc/workspace-sdk"

export async function handler(input, ctx) {
  const origin = process.env.OA_API_ORIGIN || process.env.OA_CONTROL_PLANE_ORIGIN || ctx.apiOrigin || ctx.controlPlaneOrigin
  const bearerToken = process.env.OA_WORKLOAD_TOKEN || ctx.workloadToken
  const client = createOpenAgentsWorkspaceClient({
    origin,
    bearerToken,
    defaultScope: ctx.scope,
    defaultScopeId: ctx.scopeId
  })

  const docs = await client.docs.catalogRead({})
  return {
    ok: true,
    received: input,
    catalogTopicCount: Array.isArray(docs.result?.topics) ? docs.result.topics.length : 0
  }
}
`

export const WORKSPACE_FUNCTION_PYTHON3_STARTER_TEMPLATE = `# OpenAgents Workspace Function Starter (python3)
# Uses the canonical generated OpenAgentsWorkspaceClient pattern with OA_WORKLOAD_TOKEN & OA_API_ORIGIN.
import os
from workspace_client import OpenAgentsWorkspaceClient


def handler(payload, ctx):
    origin = (
        os.environ.get("OA_API_ORIGIN")
        or os.environ.get("OA_CONTROL_PLANE_ORIGIN")
        or ctx.get("apiOrigin")
        or ctx.get("controlPlaneOrigin")
    )
    bearer_token = os.environ.get("OA_WORKLOAD_TOKEN") or ctx.get("workloadToken")
    client = OpenAgentsWorkspaceClient(
        origin=origin,
        bearer_token=bearer_token,
        default_scope=ctx.get("scope"),
        default_scope_id=ctx.get("scopeId"),
    )

    docs = client.docs.catalog_read({})
    topics = docs.get("result", {}).get("topics", [])
    return {
        "ok": True,
        "received": payload,
        "catalogTopicCount": len(topics) if isinstance(topics, list) else 0,
    }
`

export const getWorkspaceFunctionStarterTemplate = (
  runtime: WorkspaceFunctionRuntime
): {
  readonly runtime: WorkspaceFunctionRuntime
  readonly entrypoint: string
  readonly sdkPackage: string
  readonly envVars: ReadonlyArray<string>
  readonly sourceCode: string
} =>
  runtime === "python3"
    ? {
        runtime: "python3",
        entrypoint: "handler",
        sdkPackage: "packages/workspace-sdk/Generated/py/workspace_client.py",
        envVars: ["OA_API_ORIGIN", "OA_WORKLOAD_TOKEN", "OA_SCOPE", "OA_SCOPE_ID"],
        sourceCode: WORKSPACE_FUNCTION_PYTHON3_STARTER_TEMPLATE
      }
    : {
        runtime: "nodejs24",
        entrypoint: "handler",
        sdkPackage: "@openagentsinc/workspace-sdk",
        envVars: ["OA_API_ORIGIN", "OA_WORKLOAD_TOKEN", "OA_SCOPE", "OA_SCOPE_ID"],
        sourceCode: WORKSPACE_FUNCTION_NODEJS24_STARTER_TEMPLATE
      }
