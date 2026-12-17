// Firm reason: 6 (Desktop integration test verifying Linear MCP auth truthfulness and SessionMcpHost -> OpenAgentsEngine MCP sync).
import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import {
  mcpServerNeedsAuth,
  SessionMcpHost,
  type HostControlMcpBackend,
  type ManagedMcpServerRecord
} from "@openagentsinc/agent"
import { syncManagedMcpServers } from "@openagentsinc/agent/engine/sessionOperations.ts"
import { createOpenAgentsEngineContext } from "@openagentsinc/agent/engine/engineInternals.ts"

describe("Linear MCP truthfulness and OpenAgentsEngine sync", () => {
  it("excludes unauthenticated Linear from OpenCode sync, then registers relay once OAuth token is present, and removes on disconnect", async () => {
    const servers: Array<ManagedMcpServerRecord> = [
      {
        id: "srv_linear",
        name: "linear",
        displayName: "Linear",
        transport: "http",
        url: "https://mcp.linear.app/mcp",
        enabled: true,
        catalogId: "linear",
        hasAccessToken: false,
        createdAtMs: 1,
        updatedAtMs: 1
      }
    ]
    let storedToken: string | null = null

    const mcpHost = new SessionMcpHost({
      hostBackend: {} as HostControlMcpBackend,
      getWorkspaceDir: () => "/tmp/arena-os",
      getManagedServers: () => servers,
      getExcludedServerIdsForRepo: () => new Set(),
      getAccessTokenForServer: () => storedToken
    })

    await mcpHost.start()
    try {
      // 1. Before OAuth: Linear needs auth -> excluded from OpenCode sync
      expect(mcpServerNeedsAuth(servers[0]!)).toBe(true)
      const beforeAuthDecls = mcpHost.getOpenCodeMcpDeclarationsForWorkspace({
        repoRoot: "/tmp/arena-os"
      })
      expect(beforeAuthDecls.map((d) => d.name)).toEqual([])

      // 2. After OAuth completes: Linear has access token -> included as local /mcp/up/srv_linear relay
      storedToken = "lin_oauth_real_token"
      servers[0] = { ...servers[0]!, hasAccessToken: true }
      expect(mcpServerNeedsAuth(servers[0]!)).toBe(false)

      const afterAuthDecls = mcpHost.getOpenCodeMcpDeclarationsForWorkspace({
        repoRoot: "/tmp/arena-os"
      })
      expect(afterAuthDecls.map((d) => d.name)).toEqual(["linear"])
      expect(afterAuthDecls[0]?.type).toBe("http")
      if (afterAuthDecls[0]?.type === "http") {
        expect(afterAuthDecls[0].url).toContain("/mcp/up/srv_linear")
        // Upstream Linear token never enters OpenCode config; only scoped oa_mcp_ relay bearer does
        const authHdr = afterAuthDecls[0].headers?.find((h) => h.name === "Authorization")
        expect(authHdr?.value).toMatch(/^Bearer oa_mcp_/)
        expect(authHdr?.value).not.toContain("lin_oauth_real_token")
      }

      // 3. Reconcile into OpenAgentsEngine via oc.experimental.mcp.add / remove
      const addedCalls: Array<{ server: string; url?: string }> = []
      const removedCalls: Array<string> = []
      const fakeOc = {
        experimental: {
          mcp: {
            add: (input: { server: string; config: { type: string; url?: string } }) =>
              Effect.sync(() => {
                addedCalls.push({ server: input.server, url: input.config.url })
              }),
            remove: (input: { server: string }) =>
              Effect.sync(() => {
                removedCalls.push(input.server)
              })
          }
        }
      } as unknown as import("@openagentsinc/agent").PsionicRuntimeBackend

      const ctx = createOpenAgentsEngineContext(
        { cwd: "/tmp/arena-os" },
        {
          start: async () => fakeOc,
          setAuthHeader: () => {},
          emit: () => {},
          resolveActiveProviderAndContext: () => ({
            providerID: "openagents",
            modelID: "google/gemini-4-neon",
            contextTokens: 200_000
          }),
          resolveConversationForSession: () => "conv_1",
          getTrackedTools: () => new Map(),
          beginActiveTurn: () => {},
          recordHttpTurnTelemetry: () => {},
          recordTurnDeltaTiming: () => {},
          finalizeTurnStats: () => undefined,
          markTurnInactive: () => {},
          resolveTurnDone: () => {},
          finishActiveTurn: () => {}
        }
      )
      ctx.opencode = fakeOc

      const addRes = await syncManagedMcpServers(ctx, afterAuthDecls)
      expect(addRes.added).toEqual(["linear"])
      expect(addRes.removed).toEqual([])
      expect(addedCalls.length).toBe(1)
      expect(addedCalls[0]?.server).toBe("linear")
      expect(addedCalls[0]?.url).toContain("/mcp/up/srv_linear")

      // 4. Removing Linear from managed servers removes it from OpenCode too
      const rmRes = await syncManagedMcpServers(ctx, [])
      expect(rmRes.removed).toEqual(["linear"])
      expect(removedCalls).toEqual(["linear"])

      await ctx.runtime.dispose()
    } finally {
      await mcpHost.close()
    }
  })
})
