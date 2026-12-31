/**
 * Vercel Fluid Compute Serverless Function entrypoint for the unified
 * OpenAgents Cloud Agent backend (`/api/cloud-agents/*`).
 */
import { createCloudAgentHandler } from "../src/server/cloudAgentVercel/app.ts"
import { VercelSandboxController } from "../src/server/cloudAgentVercel/sandboxManager.ts"
import { VercelBlobCloudStore } from "../src/server/cloudAgentVercel/store.ts"
import { createVercelWebHandlers } from "../src/server/cloudAgentVercel/vercelAdapter.ts"

function buildHandler() {
  const store = new VercelBlobCloudStore(process.env.BLOB_READ_WRITE_TOKEN)
  const sandbox = new VercelSandboxController()
  return createCloudAgentHandler({
    store,
    sandbox,
    config: {
      apiToken: process.env.CLOUD_AGENT_API_TOKEN ?? "",
      vaultKey: process.env.CLOUD_AGENT_VAULT_KEY ?? "",
      publicBaseUrl: process.env.CLOUD_AGENT_PUBLIC_URL,
      ownerEmail: process.env.CLOUD_AGENT_OWNER_EMAIL ?? "chris@openagents.com",
      openAgentsOrigin: process.env.OPENAGENTS_AUTH_ORIGIN ?? "https://openagents.com"
    }
  })
}

const handlers = createVercelWebHandlers(buildHandler)

export const GET = handlers.GET
export const POST = handlers.POST
export const PUT = handlers.PUT
export const PATCH = handlers.PATCH
export const DELETE = handlers.DELETE
export const OPTIONS = handlers.OPTIONS
