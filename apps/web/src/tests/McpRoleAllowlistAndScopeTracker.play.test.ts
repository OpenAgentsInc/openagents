import { describe, expect, it } from "@effect/vitest"
import {
  isToolAllowedForMemberRole,
  parseToolPatternList
} from "@openagentsinc/shared/scoped-connectors.ts"
import { parseStoredResourceFilter } from "../server/connectors/ScopedConnectorStore.ts"

describe("Role-scoped custom MCP tool allowlists (#14493)", () => {
  it("enforces per-role tool allowlist patterns, negations, and admin/owner defaults, and round-trips filter JSON", () => {
    const patterns = parseToolPatternList("sales_*, lookup_account, !sales_delete_*\nread_metrics")
    expect(patterns).toEqual(["sales_*", "lookup_account", "!sales_delete_*", "read_metrics"])

    const allowlist = { member: patterns }

    // Sales/member role: allowed on matching positive patterns, denied on explicit negation or unmatched tools
    expect(isToolAllowedForMemberRole(allowlist, "member", "sales_list_deals").allowed).toBe(true)
    expect(isToolAllowedForMemberRole(allowlist, "member", "lookup_account").allowed).toBe(true)
    expect(isToolAllowedForMemberRole(allowlist, "member", "read_metrics").allowed).toBe(true)
    expect(isToolAllowedForMemberRole(allowlist, "member", "sales_delete_deal").allowed).toBe(false)
    expect(isToolAllowedForMemberRole(allowlist, "member", "db_query_raw").allowed).toBe(false)

    // Owners and admins keep full access unless explicitly restricted under their own role key
    expect(isToolAllowedForMemberRole(allowlist, "owner", "db_query_raw").allowed).toBe(true)
    expect(isToolAllowedForMemberRole(allowlist, "admin", "sales_delete_deal").allowed).toBe(true)

    // Explicit restriction on admin is honored when configured
    const strictAllowlist = { ...allowlist, admin: ["!db_drop_*"] }
    expect(isToolAllowedForMemberRole(strictAllowlist, "admin", "db_drop_table").allowed).toBe(false)
    expect(isToolAllowedForMemberRole(strictAllowlist, "admin", "sales_delete_deal").allowed).toBe(true)

    // Round-trip through ScopedConnectorStore.parseStoredResourceFilter
    const rawJson = JSON.stringify({
      kind: "generic",
      resourceId: "https://sales-mcp.internal",
      resourceName: "Sales CRM MCP",
      roleToolAllowlist: allowlist
    })
    const parsed = parseStoredResourceFilter(rawJson)
    expect(parsed.kind).toBe("generic")
    if (parsed.kind === "generic") {
      expect(parsed.roleToolAllowlist).toEqual(allowlist)
    }
  })
})
