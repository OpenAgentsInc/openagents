import { describe, expect, it } from "vitest"
import {
  AGENT_SETUP_PROMPTS,
  buildAgentSetupPrompt,
  buildAgentSetupUrl,
  type AgentSetupIntentId
} from "../src/agent-setup-prompts.ts"

describe("agent-setup-prompts (@openagentsinc/shared, #14424)", () => {
  const allIds = Object.keys(AGENT_SETUP_PROMPTS) as ReadonlyArray<AgentSetupIntentId>

  it("keeps every shortLabel <= 3 words for crisp icon-centric UI budgets", () => {
    for (const id of allIds) {
      const spec = AGENT_SETUP_PROMPTS[id]
      const wordCount = spec.shortLabel.trim().split(/\s+/).length
      expect(wordCount, `${id} shortLabel "${spec.shortLabel}" exceeds 3 words`).toBeLessThanOrEqual(3)
      expect(spec.playbookPath.endsWith(".md")).toBe(true)
    }
  })

  it("builds canonical URLs and prompts pointing at /AGENTS.md and focused playbooks", () => {
    expect(buildAgentSetupUrl("bootstrap")).toBe("https://openagents.com/AGENTS.md")
    expect(buildAgentSetupUrl("cloud-gpu")).toBe("https://openagents.com/agents/gpu-tunnels.md")

    const boot = buildAgentSetupPrompt("bootstrap", { cwd: "/tmp/my-app" })
    expect(boot).toContain("https://openagents.com/AGENTS.md")
    expect(boot).toContain("oa-desktop doctor --json")
    expect(boot).toContain("`/tmp/my-app`")

    const gpu = buildAgentSetupPrompt("tailscale-gpu", { origin: "http://127.0.0.1:4173/" })
    expect(gpu).toContain("http://127.0.0.1:4173/AGENTS.md")
    expect(gpu).toContain("http://127.0.0.1:4173/agents/gpu-tunnels.md")
  })

  it("refuses to embed secret-like tokens into generated prompts", () => {
    expect(() =>
      buildAgentSetupPrompt("cloud-gpu", { cwd: "oat1_super_secret_invite_value" })
    ).toThrow(/secret/i)
  })
})
