import { describe, expect, it } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  QWEN4_COMPANIONS,
  QWEN4_MODEL_CATALOG
} from "./catalog.ts"
import {
  mcpServerNeedsAuth,
  RECOMMENDED_LOCAL_MCP_CATALOG
} from "../mcp/mcpTypes.ts"

describe("Model & MCP catalog integrity + Tear PBT invariants", () => {
  it("keeps every Qwen4 variant shard sum, HTTPS URL, and swarm locator consistent", () => {
    const downloadable = QWEN4_MODEL_CATALOG.filter((v) => !v.isCustom)
    expect(downloadable.length).toBeGreaterThan(0)
    for (const v of downloadable) {
      expect(v.downloadURL.startsWith("https://")).toBe(true)
      expect(v.expectedBytes).toBeGreaterThan(0)
      expect(v.fileName.trim().length).toBeGreaterThan(0)
      if (v.shards && v.shards.length > 0) {
        const shardTotal = v.shards.reduce((acc, s) => acc + s.expectedBytes, 0)
        expect(shardTotal).toBe(v.expectedBytes)
        for (const s of v.shards) {
          expect(s.downloadURL.startsWith("https://")).toBe(true)
          expect(s.expectedBytes).toBeGreaterThan(0)
          expect(s.fileName.trim().length).toBeGreaterThan(0)
        }
        // Multi-shard variants must never ship a stale single-file swarm torrent locator
        expect(v.fileName).toBe(v.shards[0]?.fileName)
        if (v.swarm?.pathInRepoTorrent) {
          expect(v.swarm.pathInRepoTorrent.endsWith(v.shards[0]!.fileName)).toBe(true)
        }
      }
    }
    expect(QWEN4_COMPANIONS.length).toBeGreaterThan(0)
    for (const companion of QWEN4_COMPANIONS) {
      expect(companion.downloadURL.startsWith("https://")).toBe(true)
      expect(companion.expectedBytes).toBeGreaterThan(0)
      expect(companion.fileName.trim().length).toBeGreaterThan(0)
    }
  })

  it("keeps RECOMMENDED_LOCAL_MCP_CATALOG free of deprecated Linear SSE URLs", () => {
    const linear = RECOMMENDED_LOCAL_MCP_CATALOG.find((c) => c.catalogId === "linear")
    expect(linear).toBeDefined()
    expect(linear?.url).toBe("https://mcp.linear.app/mcp")
    expect(linear?.supportsOAuth).toBe(true)
    for (const entry of RECOMMENDED_LOCAL_MCP_CATALOG) {
      if (entry.url) {
        expect(entry.url.startsWith("https://")).toBe(true)
        expect(entry.url.toLowerCase()).not.toContain("mcp.linear.app/sse")
      }
    }
  })

  propTest(
    "mcpServerNeedsAuth never lies for OAuth connectors (Linear/GitHub/Sentry/Notion/Figma)",
    property(
      gen.record({
        catalogId: gen.constantFrom("linear", "github", "sentry", "notion", "figma", "context7", ""),
        transport: gen.constantFrom("http" as const, "sse" as const, "stdio" as const),
        hasAccessToken: gen.bool(),
        signInRequired: gen.bool(),
        hasOAuthMeta: gen.bool(),
        hasAuthHeader: gen.bool()
      }),
      (spec) => {
        const entry = RECOMMENDED_LOCAL_MCP_CATALOG.find((c) => c.catalogId === spec.catalogId)
        const needs = mcpServerNeedsAuth({
          transport: spec.transport,
          hasAccessToken: spec.hasAccessToken,
          signInRequired: spec.signInRequired,
          oauth: spec.hasOAuthMeta ? { clientId: "cid" } : undefined,
          headers: spec.hasAuthHeader ? { Authorization: "Bearer tok" } : undefined,
          catalogId: spec.catalogId || undefined,
          url: entry?.url
        })

        if (spec.signInRequired) {
          expect(needs).toBe(true)
        } else if (spec.transport === "stdio") {
          expect(needs).toBe(false)
        } else if (spec.hasAccessToken || spec.hasAuthHeader) {
          expect(needs).toBe(false)
        } else if (spec.hasOAuthMeta || entry?.supportsOAuth) {
          expect(needs).toBe(true)
        } else {
          expect(needs).toBe(false)
        }
      }
    ).example([
      // Jordan's exact scenario: Linear HTTP connector without access token must report needsAuth=true
      {
        catalogId: "linear",
        transport: "http",
        hasAccessToken: false,
        signInRequired: false,
        hasOAuthMeta: false,
        hasAuthHeader: false
      }
    ])
  )
})
