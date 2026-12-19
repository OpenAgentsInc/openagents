import { describe, expect, it } from "vitest"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  DEFAULT_SYSTEM_PROMPT,
  GIT_SAFETY_AND_REVERSIBILITY_RULES,
  filterModelsForUserVisibility,
  isOpenAgentsFullCatalogAdmin,
  OPENAGENTS_CARBON_MODEL_ID,
  OPENAGENTS_HELIUM_MODEL_ID,
  OPENAGENTS_NEON_MODEL_ID,
  withDownloadableLocalModelsForPicker,
  type AvailableModelOption
} from "../src/chat/provider.ts"
import { buildSubagentSystemPrompt, selectSubagentTools } from "../src/chat/subagent.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"
import { ensureCloudPrimaryModelsInCatalog } from "../src/chat/primaryModelCycle.ts"
import { createModelPickerState } from "../src/tui/interactivePickers.ts"
import { ChatSession } from "../src/chat/session.ts"
import { buildOnboardingModelChoices } from "../src/modes/setupCli.ts"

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
    id: "local/muse-glimmer-1.5",
    label: "Muse Glimmer 1.5",
    provider: "psionic-glimmer",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:8096/v1",
    status: "local-installed",
    aliases: ["muse-glimmer-1.5", "glimmer"]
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
  it("hides all models except local/pq4a, local/mistral-5-nano, local/muse-glimmer-1.5, and google/gemini-helium for non-admin users", () => {
    expect(isOpenAgentsFullCatalogAdmin(undefined)).toBe(false)
    expect(isOpenAgentsFullCatalogAdmin({ email: "alice@example.com" })).toBe(false)
    expect(isOpenAgentsFullCatalogAdmin({ email: "chris@openagents.com" })).toBe(true)
    expect(isOpenAgentsFullCatalogAdmin({ email: "CHRIS@OPENAGENTS.COM" })).toBe(true)

    const anonVisible = filterModelsForUserVisibility(SAMPLE_MODELS, undefined).map((m) => m.id)
    expect(anonVisible).toEqual([
      "local/pq4a",
      "local/mistral-5-nano",
      "local/muse-glimmer-1.5",
      "google/gemini-helium"
    ])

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
    expect(regularCatalog).toEqual([
      "local/pq4a",
      "local/mistral-5-nano",
      "local/muse-glimmer-1.5",
      "google/gemini-helium"
    ])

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

  it("shows Gemini Helium with 'login required' in /model when logged out and enters login flow on select", () => {
    const localOnly = SAMPLE_MODELS.filter((m) => m.id.startsWith("local/"))
    const pickerModels = withDownloadableLocalModelsForPicker(localOnly, {
      cloudAuth: undefined
    })
    const heliumOpt = pickerModels.find((m) => m.id === OPENAGENTS_HELIUM_MODEL_ID)
    if (!cloudCapabilities.cloudEnabled) {
      expect(heliumOpt).toBeUndefined()
      return
    }
    expect(heliumOpt).toBeDefined()
    expect(heliumOpt?.status).toBe("login-required")

    const pickerState = createModelPickerState({ models: pickerModels })
    const heliumItem = pickerState.items.find((item) => item.payload.id === OPENAGENTS_HELIUM_MODEL_ID)
    expect(heliumItem).toBeDefined()
    expect(heliumItem?.category).toBe("OpenAgents Cloud")
    expect(heliumItem?.badge).toBe("login required")

    const interactiveSession = new ChatSession(
      {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      },
      DEFAULT_SYSTEM_PROMPT,
      localOnly,
      "auto",
      undefined,
      undefined,
      process.cwd(),
      undefined,
      { headless: false }
    )
    const selectRes = interactiveSession.handleInput(`/model ${OPENAGENTS_HELIUM_MODEL_ID}`)
    expect(selectRes.kind).toBe("login-browser")
    if (selectRes.kind === "login-browser") {
      expect(selectRes.postLoginModel).toBe(OPENAGENTS_HELIUM_MODEL_ID)
    }

    const headlessSession = new ChatSession(
      {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      },
      DEFAULT_SYSTEM_PROMPT,
      localOnly,
      "local",
      undefined,
      undefined,
      process.cwd(),
      undefined,
      { headless: true }
    )
    const headlessRes = headlessSession.handleInput(`/model ${OPENAGENTS_HELIUM_MODEL_ID}`)
    expect(headlessRes.kind).toBe("output")
  })

  it("shows clean Gemini Helium onboarding copy on cloud-only hardware without Neon/Carbon leaks", () => {
    const choices = buildOnboardingModelChoices(
      {
        tier: "cloud-only",
        reason: "Insufficient RAM for local base models.",
        summary: "Requires >= 24 GB RAM."
      },
      true
    )
    expect(choices).toHaveLength(1)
    expect(choices[0]?.kind).toBe("cloud")
    expect(choices[0]?.detail).toContain("Gemini Helium")
    expect(choices[0]?.detail).not.toContain("Neon")
    expect(choices[0]?.detail).not.toContain("Carbon")
  })

  it("includes Git Safety & Reversibility rules in DEFAULT_SYSTEM_PROMPT and write/shell subagent prompts while keeping read-only subagents concise", () => {
    const requiredDestructiveCommands = [
      "git reset --hard",
      "git push --force",
      "git checkout -- .",
      "git restore .",
      "git clean -f",
      "git branch -D",
      "git commit --no-verify"
    ]

    expect(DEFAULT_SYSTEM_PROMPT).toContain("Git Safety & Reversibility:")
    expect(DEFAULT_SYSTEM_PROMPT).toContain(GIT_SAFETY_AND_REVERSIBILITY_RULES)
    for (const cmd of requiredDestructiveCommands) {
      expect(DEFAULT_SYSTEM_PROMPT).toContain(cmd)
    }
    expect(DEFAULT_SYSTEM_PROMPT).toContain("isolated worktree")

    const mockEndpoint = {
      provider: "openagents",
      protocol: "openai" as const,
      baseUrl: "https://openagents.com/api/v1",
      model: OPENAGENTS_NEON_MODEL_ID
    }
    const baseTools = createDefaultWorkspaceTools()

    const generalPrompt = buildSubagentSystemPrompt({
      subagentType: "general",
      description: "Implement feature",
      cwd: "/tmp/repo",
      endpoint: mockEndpoint,
      mode: "auto",
      tools: selectSubagentTools(baseTools, "general")
    })
    expect(generalPrompt).toContain(GIT_SAFETY_AND_REVERSIBILITY_RULES)
    for (const cmd of requiredDestructiveCommands) {
      expect(generalPrompt).toContain(cmd)
    }

    const explorePrompt = buildSubagentSystemPrompt({
      subagentType: "explore",
      description: "Search files",
      cwd: "/tmp/repo",
      endpoint: mockEndpoint,
      mode: "auto",
      tools: selectSubagentTools(baseTools, "explore")
    })
    expect(explorePrompt).not.toContain("Git Safety & Reversibility:")

    const planPrompt = buildSubagentSystemPrompt({
      subagentType: "plan",
      description: "Draft plan",
      cwd: "/tmp/repo",
      endpoint: mockEndpoint,
      mode: "auto",
      tools: selectSubagentTools(baseTools, "plan")
    })
    expect(planPrompt).not.toContain("Git Safety & Reversibility:")
  })
})
