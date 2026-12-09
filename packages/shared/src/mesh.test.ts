import { describe, expect, it } from "vitest"
import * as Schema from "effect/Schema"
import {
  DEFAULT_MESH_EARN_CLASSES,
  MeshApiKeySummarySchema,
  MeshEarnPreferencesSchema,
  MeshForgeJobSchema,
  MeshOverviewSchema,
  meshPrivacyTierSatisfies,
  parseModelAndPrivacyTier,
  resolveStrongerMeshPrivacyTier
} from "./mesh.ts"

describe("Model Mesh shared contracts (@openagentsinc/shared/mesh)", () => {
  it("parses @tier:* suffixes, X-OpenAgents-Min-Tier headers, and prevents key minTier downgrade", () => {
    const parsed = parseModelAndPrivacyTier({
      rawModel: "google/gemini-4-neon@tier:private",
      headerMinTier: "hardened-os",
      keyMinTier: "bare-metal"
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.baseModel).toBe("google/gemini-4-neon")
    expect(parsed.value.modelTier).toBe("private")
    expect(parsed.value.headerTier).toBe("hardened-os")
    expect(parsed.value.keyMinTier).toBe("bare-metal")
    expect(parsed.value.effectiveMinTier).toBe("bare-metal")

    const upgraded = parseModelAndPrivacyTier({
      rawModel: "openagents@tier:tee",
      keyMinTier: "private"
    })
    expect(upgraded.ok).toBe(true)
    if (!upgraded.ok) return
    expect(upgraded.value.baseModel).toBe("openagents")
    expect(upgraded.value.effectiveMinTier).toBe("tee")

    const invalidSuffix = parseModelAndPrivacyTier({
      rawModel: "openagents@tier:quantum-magic"
    })
    expect(invalidSuffix.ok).toBe(false)

    const invalidHeader = parseModelAndPrivacyTier({
      rawModel: "openagents",
      headerMinTier: "unknown-tier"
    })
    expect(invalidHeader.ok).toBe(false)
  })

  it("orders privacy tiers monotonically", () => {
    expect(resolveStrongerMeshPrivacyTier("auto", "private")).toBe("private")
    expect(resolveStrongerMeshPrivacyTier("tee", "hardened-os")).toBe("tee")
    expect(meshPrivacyTierSatisfies("private", "auto")).toBe(true)
    expect(meshPrivacyTierSatisfies("private", "private")).toBe(true)
    expect(meshPrivacyTierSatisfies("private", "tee")).toBe(false)
    expect(meshPrivacyTierSatisfies("tee", "bare-metal")).toBe(true)
  })

  it("decodes Effect Schema contracts for preferences, keys, forge jobs, and overview", () => {
    const prefs = Schema.decodeUnknownSync(MeshEarnPreferencesSchema)({
      enabled: true,
      mode: "both_me_first",
      classes: DEFAULT_MESH_EARN_CLASSES,
      updatedAtMs: 1_760_000_000_000
    })
    expect(prefs.mode).toBe("both_me_first")

    const key = Schema.decodeUnknownSync(MeshApiKeySummarySchema)({
      keyId: "mkey_01",
      accountId: "acct_1",
      label: "CI Key",
      prefix: "oa_live_12345678",
      minTier: "private",
      scopes: ["mesh:inference", "mesh:read"],
      createdAtMs: 1_760_000_000_000,
      lastUsedAtMs: null,
      revokedAtMs: null
    })
    expect(key.prefix).toBe("oa_live_12345678")

    const job = Schema.decodeUnknownSync(MeshForgeJobSchema)({
      jobId: "forge_01",
      accountId: "acct_1",
      name: "repo-coder",
      baseModel: "google/gemini-4-neon",
      mode: "surgical_lora",
      status: "running",
      trainedTokens: 0,
      epochs: 3,
      manifestName: "repo-coder.surgery.json",
      adapterSha256: null,
      surgeryJobId: "surg_01",
      events: [
        {
          atMs: 1_760_000_000_000,
          stage: "validate",
          summary: "ok",
          state: "done"
        }
      ],
      createdAtMs: 1_760_000_000_000,
      updatedAtMs: 1_760_000_000_000
    })
    expect(job.mode).toBe("surgical_lora")

    const overview = Schema.decodeUnknownSync(MeshOverviewSchema)({
      authenticated: false,
      onlineNodes: 2,
      hostedPylons: 2,
      seededModels: 3,
      supportedModels: [],
      account: null,
      updatedAtMs: 1_760_000_000_000
    })
    expect(overview.account).toBeNull()
  })
})
