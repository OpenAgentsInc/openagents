import { describe, expect, it } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  MUSE_GLIMMER_1_5_COMPANIONS,
  MUSE_GLIMMER_1_5_INT4_FQ4_VARIANT,
  MUSE_GLIMMER_1_5_MODEL_CATALOG,
  MUSE_GLIMMER_1_5_NVFP4_SPEC,
  MUSE_GLIMMER_1_5_PG15A_COMPANIONS,
  MUSE_GLIMMER_1_5_PG15A_CONFIG_COMPANION,
  MUSE_GLIMMER_1_5_PG15A_LORA_COMPANION,
  PSIONIC_COMPANION_CATALOG,
  PSIONIC_MODEL_CATALOG,
  QWEN4_COMPANIONS,
  QWEN4_DFLASH2_COMPANION,
  QWEN4_DFLASH2_CONFIG_COMPANION,
  QWEN4_MODEL_CATALOG,
  QWEN4_RADIXARK_BASE_DFLASH2_BYTES,
  DRAGOON_APPLY_300M_V43_2048CTX_SPEC,
  DRAGOON_COMPACT_300M_V6_2048CTX_SPEC,
  DRAGOON_COMPACT_300M_V62_2048CTX_SPEC,
  DRAGOON_EVAL_300M_V2_2048CTX_SPEC,
  ZEALOT_LARGE_350M_V5_SPEC,
  ZEALOT_V5_AND_DRAGOON_2048CTX_SPECS,
  ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES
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
    expect(QWEN4_DFLASH2_COMPANION.downloadURL).toContain(
      "https://huggingface.co/OpenAgents/psionic-qwen4-dflash2/resolve/"
    )
    expect(QWEN4_DFLASH2_COMPANION.expectedBytes).toBe(790_326_328)
    expect(QWEN4_DFLASH2_COMPANION.expectedBytes).not.toBe(QWEN4_RADIXARK_BASE_DFLASH2_BYTES)
    expect(QWEN4_DFLASH2_COMPANION.sha256).toBe(
      "40dd3fc7aa8072e70ac5a47e1711b9690f22d0399b1a9040b0ec936b128e7e97"
    )
    expect(QWEN4_DFLASH2_COMPANION.swarm?.piecesRoot).toBe(
      "a663bc12d69a0331c1449c901ee033db5c8b696028d4e5c9a04a5b744e53c71f"
    )
    expect(QWEN4_DFLASH2_COMPANION.swarm?.infohashV2).toBe(
      "62f427a800a5b4f8d2509eeed1a22ee5503a17fc5038ae25070c3ab97065968a"
    )
    expect(QWEN4_DFLASH2_CONFIG_COMPANION.downloadURL).toContain(
      "https://huggingface.co/OpenAgents/psionic-qwen4-dflash2/resolve/"
    )
    expect(QWEN4_DFLASH2_CONFIG_COMPANION.expectedBytes).toBe(2_072)
  })

  it("keeps Muse Glimmer 1.5 Q4_K, fractional_q4 W4A8, NVFP4, and BEP-52 swarm locators consistent while excluding fleet BF16 from end-user catalogs", () => {
    const hex64 = /^[0-9a-f]{64}$/
    expect(MUSE_GLIMMER_1_5_MODEL_CATALOG.length).toBe(2)
    for (const v of MUSE_GLIMMER_1_5_MODEL_CATALOG) {
      expect(v.downloadURL.startsWith("https://")).toBe(true)
      expect(v.sha256).toMatch(hex64)
      expect(v.swarm?.piecesRoot).toMatch(hex64)
      expect(v.swarm?.infohashV2).toMatch(hex64)
      if (v.shards && v.shards.length > 0) {
        const sum = v.shards.reduce((acc, s) => acc + s.expectedBytes, 0)
        expect(sum).toBe(v.expectedBytes)
        for (const s of v.shards) {
          expect(s.sha256).toMatch(hex64)
          expect(s.swarm?.piecesRoot).toMatch(hex64)
          expect(s.swarm?.infohashV2).toMatch(hex64)
        }
      }
    }
    expect(MUSE_GLIMMER_1_5_INT4_FQ4_VARIANT.expectedBytes).toBe(16_020_236_592)
    expect(MUSE_GLIMMER_1_5_NVFP4_SPEC.shards.reduce((acc, s) => acc + s.bytes, 0)).toBe(
      MUSE_GLIMMER_1_5_NVFP4_SPEC.totalBytes
    )
    for (const c of MUSE_GLIMMER_1_5_COMPANIONS) {
      expect(c.downloadURL.startsWith("https://")).toBe(true)
      expect(c.sha256).toMatch(hex64)
      expect(c.expectedBytes).toBe(c.bytes)
    }
    expect(MUSE_GLIMMER_1_5_PG15A_COMPANIONS).toHaveLength(2)
    expect(MUSE_GLIMMER_1_5_PG15A_LORA_COMPANION.expectedBytes).toBe(56_555_016)
    expect(MUSE_GLIMMER_1_5_PG15A_LORA_COMPANION.swarm?.piecesRoot).toMatch(hex64)
    expect(MUSE_GLIMMER_1_5_PG15A_LORA_COMPANION.swarm?.infohashV2).toMatch(hex64)
    expect(MUSE_GLIMMER_1_5_PG15A_CONFIG_COMPANION.expectedBytes).toBe(356)
    expect(MUSE_GLIMMER_1_5_PG15A_CONFIG_COMPANION.swarm?.piecesRoot).toMatch(hex64)
    // Fleet BF16 golden reference (4bc2b405...) must never appear in end-user model catalogs
    for (const v of PSIONIC_MODEL_CATALOG) {
      if (v.modelFamily === "muse-glimmer-1.5") {
        expect(v.quantization).not.toBe("BF16")
        expect(v.downloadURL).not.toContain("4bc2b4050e6e7ea0d989131dbe55d7eb5b1a72aa")
      }
    }
    for (const c of PSIONIC_COMPANION_CATALOG) {
      expect(c.downloadURL).not.toContain("f8417c127ef82fd30337acd210ea2a89c9f9f65c")
    }
  })

  it("keeps Zealot-Large 350M v5 FeQ8 & Dragoon 2048ctx specs pinned with valid SHA-256 and quarantine flags", () => {
    const hex64 = /^[0-9a-f]{64}$/
    expect(ZEALOT_V5_AND_DRAGOON_2048CTX_SPECS).toHaveLength(9)
    for (const spec of ZEALOT_V5_AND_DRAGOON_2048CTX_SPECS) {
      expect(spec.tokenizerSha256).toMatch(hex64)
      expect(spec.shards.length).toBeGreaterThan(0)
      const sum = spec.shards.reduce((acc, s) => acc + s.bytes, 0)
      expect(sum).toBe(spec.totalBytes)
      for (const s of spec.shards) {
        expect(s.bytes).toBeGreaterThan(0)
        expect(s.sha256).toMatch(hex64)
      }
    }
    expect(ZEALOT_LARGE_350M_V5_SPEC.precision).toBe("FeQ8")
    expect(ZEALOT_LARGE_350M_V5_SPEC.name).toContain("ZQ8L0001")
    expect(DRAGOON_COMPACT_300M_V6_2048CTX_SPEC.id).toContain("experimental")
    expect(DRAGOON_COMPACT_300M_V6_2048CTX_SPEC.revision).toContain("quarantined")
    expect(DRAGOON_COMPACT_300M_V62_2048CTX_SPEC.id).toContain("experimental")
    expect(DRAGOON_COMPACT_300M_V62_2048CTX_SPEC.name).toContain("[QUARANTINED / EXPERIMENTAL]")
    expect(DRAGOON_COMPACT_300M_V62_2048CTX_SPEC.revision).toContain("quarantined")
    expect(DRAGOON_COMPACT_300M_V62_2048CTX_SPEC.shards[0]?.sha256).toBe(
      "86590e12e8c13db4d9be03fd7fa520997e85638c1d1b8478ed68cc462e241157"
    )
    expect(DRAGOON_APPLY_300M_V43_2048CTX_SPEC.shards[0]?.sha256).toBe(
      "f917f1400712b2d9e64cd6273150a58aafe58534e744d50e1e9910b6adb7c54b"
    )
    expect(DRAGOON_EVAL_300M_V2_2048CTX_SPEC.shards[0]?.sha256).toBe(
      "ea7d468737891324c635af5bbd4ba04963d161c92232e3735d79041cdf283856"
    )
    expect(ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES).toHaveLength(8)
    for (const c of ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES) {
      expect(c.sha256).toMatch(hex64)
      expect(c.expectedBytes).toBeGreaterThan(0)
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
