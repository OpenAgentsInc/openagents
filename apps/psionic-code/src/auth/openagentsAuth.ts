import { registerDefaultOpenAgentsAuthFetchResolver } from "@openagentsinc/agent/auth/openagentsAuth.ts"
import { resolveNetworkFetch } from "../runtime/network.ts"

registerDefaultOpenAgentsAuthFetchResolver((env) => resolveNetworkFetch(env))

export * from "@openagentsinc/agent/auth/openagentsAuth.ts"
