import { describe, expect, it } from "vitest"
import { parseAppMcpConnectors } from "../client/app/chatInfoSchemas.ts"

describe("Truthful Linear MCP connector parsing", () => {
  it("marks Linear as needsAuth=true when hasAccessToken is false and needsAuth=false once authenticated", () => {
    const unauth = parseAppMcpConnectors({
      servers: [
        {
          id: "srv_linear",
          name: "linear",
          displayName: "Linear",
          catalogId: "linear",
          transport: "http",
          url: "https://mcp.linear.app/mcp",
          enabled: true,
          hasAccessToken: false
        }
      ]
    })
    expect(unauth).toHaveLength(1)
    expect(unauth[0]?.needsAuth).toBe(true)
    expect(unauth[0]?.hasAccessToken).toBe(false)
    expect(unauth[0]?.displayName).toBe("Linear")

    const auth = parseAppMcpConnectors({
      servers: [
        {
          id: "srv_linear",
          name: "linear",
          displayName: "Linear",
          catalogId: "linear",
          transport: "http",
          url: "https://mcp.linear.app/mcp",
          enabled: true,
          hasAccessToken: true,
          needsAuth: false
        }
      ]
    })
    expect(auth).toHaveLength(1)
    expect(auth[0]?.needsAuth).toBe(false)
    expect(auth[0]?.hasAccessToken).toBe(true)

    const stdio = parseAppMcpConnectors({
      servers: [
        {
          id: "srv_pw",
          name: "playwright",
          transport: "stdio",
          enabled: true,
          hasAccessToken: false
        }
      ]
    })
    expect(stdio[0]?.needsAuth).toBe(false)
  })
})
