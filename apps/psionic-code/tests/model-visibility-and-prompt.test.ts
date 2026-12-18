import { describe, expect, it } from "vitest"
import {
  DEFAULT_SYSTEM_PROMPT,
  filterModelsForUserVisibility,
  isOpenAgentsFullCatalogAdmin,
  OPENAGENTS_CARBON_MODEL_ID,
  OPENAGENTS_HELIUM_MODEL_ID,
  OPENAGENTS_NEON_MODEL_ID,
  type AvailableModelOption
} from "../src/chat/provider.ts"
import { ensureCloudPrimaryModelsInCatalog } from "../src/chat/primaryModelCycle.ts"

const SAMPLE_MODELS: ReadonlyArray<AvailableModelOption> = [
  {
    id: "local/pq4a",
    label: "PQ4A",
    provider: "psionic-pq4a",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:8093/v1",
    status: "live",
    aliases: ["pq4a"]
  },
  {
    id: "local/mistral-5-nano",
    label: "Mistral 5 Nano",
    provider: "psionic-nemochonk",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:8095/v1",
    status: "local-installed",
    aliases: ["mistral-5-nano"]
  },
  {
    id: OPENAGENTS_HELIUM_MODEL_ID,
    label: "Gemini Helium",
    provider: "openagents",
    protocol: "openai",
    baseUrl: "https://openagents.com/api/v1",
    status: "cloud",
    aliases: ["helium"]
  },
  {
    id: OPENAGENTS_NEON_MODEL_ID,
    label: "Gemini 4 Neon",
    provider: "openagents",
    protocol: "openai",
    baseUrl: "https://openagents.com/api/v1",
    status: "cloud",
    aliases: ["neon"]
  },
  {
    id: OPENAGENTS_CARBON_MODEL_ID,
    label: "Gemini 4 Carbon",
    provider: "openagents",
    protocol: "openai",
    baseUrl: "https://openagents.com/api/v1",
    status: "cloud",
    aliases: ["carbon"]
  },
  {
    id: "deepseek-v4.1-flash-fast",
    label: "DeepSeek V4.1 Flash Fast",
    provider: "opencode",
    protocol: "openai",
    baseUrl: "https://opencode.ai/inference/openai/v1",
    status: "cloud",
    aliases: ["deepseek"]
  }
]

describe("Model visibility gating (chris@openagents.com vs general users) & harness issue prompt", () => {
  it("hides all models except local/pq4a, local/mistral-5-nano, and google/gemini-helium for non-admin users", () => {
    expect(isOpenAgentsFullCatalogAdmin(undefined)).toBe(false)
    expect(isOpenAgentsFullCatalogAdmin({ email: "alice@example.com" })).toBe(false)
    expect(isOpenAgentsFullCatalogAdmin({ email: "chris@openagents.com" })).toBe(true)
    expect(isOpenAgentsFullCatalogAdmin({ email: "CHRIS@OPENAGENTS.COM" })).toBe(true)

    const anonVisible = filterModelsForUserVisibility(SAMPLE_MODELS, undefined).map((m) => m.id)
    expect(anonVisible).toEqual(["local/pq4a", "local/mistral-5-nano", "google/gemini-helium"])

    const regularAuth = {
      origin: "https://openagents.com",
      accessToken: "tok",
      accountId: "acct_alice",
      email: "alice@example.com",
      label: "Alice",
      authKind: "workos" as const,
      savedAtMs: Date.now()
    }
    const regularCatalog = ensureCloudPrimaryModelsInCatalog(SAMPLE_MODELS, regularAuth).map((m) => m.id)
    expect(regularCatalog).toEqual(["local/pq4a", "local/mistral-5-nano", "google/gemini-helium"])

    const adminAuth = {
      ...regularAuth,
      accountId: "acct_chris",
      email: "chris@openagents.com",
      label: "Chris"
    }
    const adminCatalog = ensureCloudPrimaryModelsInCatalog(SAMPLE_MODELS, adminAuth).map((m) => m.id)
    expect(adminCatalog).toContain("google/gemini-4-neon")
    expect(adminCatalog).toContain("google/gemini-4-carbon")
    expect(adminCatalog).toContain("deepseek-v4.1-flash-fast")
    expect(adminCatalog).toContain("google/gemini-helium")
    expect(adminCatalog).toContain("local/pq4a")
    expect(adminCatalog).toContain("local/mistral-5-nano")
  })

  it("appends harness issue-reporting instructions pointing to OpenAgentsInc/openagents/issues", () => {
    expect(DEFAULT_SYSTEM_PROMPT).toContain("https://github.com/OpenAgentsInc/openagents/issues")
  })
})
