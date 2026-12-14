import { describe, expect, it } from "vitest"
import {
  buildOpenAgentsModelSystemPrompt,
  isOpenAgentsHostedModelId,
  prependOpenAgentsIdentityIfMissing
} from "../src/modelIdentity.ts"

describe("OpenAgents model identity system prompts", () => {
  it("anchors PQ4A TEE and TPU identity in OpenAgents and forbids third-party self-identification", () => {
    const tee = buildOpenAgentsModelSystemPrompt("confidential/psionic-qwen4")
    expect(tee).toContain("PQ4A (Psionic Qwen 4 Abliterated)")
    expect(tee).toContain("OpenAgents")
    expect(tee).toContain("Confidential Cloud")
    expect(tee).toContain("never claim to be Claude")

    const tpu = buildOpenAgentsModelSystemPrompt("psionic-qwen4")
    expect(tpu).toContain("PQ4A (Psionic Qwen 4 Abliterated)")
    expect(tpu).toContain("Cloud TPU")
    expect(tpu).toContain("never claim to be Claude")

    const inkling = buildOpenAgentsModelSystemPrompt("inkling-2-mini")
    expect(inkling).toContain("Inkling 2 Mini")
    expect(inkling).toContain("OpenAgents")
  })

  it("prepends identity only for OpenAgents hosted models when caller omits system messages", () => {
    expect(isOpenAgentsHostedModelId("confidential/psionic-qwen4")).toBe(true)
    expect(isOpenAgentsHostedModelId("psionic-qwen4")).toBe(true)
    expect(isOpenAgentsHostedModelId("google/gemini-4-neon")).toBe(false)

    const userOnly = [{ role: "user", content: "what do you know about your environment" }]
    const withIdentity = prependOpenAgentsIdentityIfMissing(userOnly, "confidential/psionic-qwen4")
    expect(withIdentity).toHaveLength(2)
    expect(withIdentity[0]?.role).toBe("system")
    expect((withIdentity[0] as { content: string }).content).toContain("PQ4A")

    const customSys = [
      { role: "system", content: "Custom caller prompt" },
      { role: "user", content: "hi" }
    ]
    const preserved = prependOpenAgentsIdentityIfMissing(customSys, "confidential/psionic-qwen4")
    expect(preserved).toBe(customSys)

    const external = prependOpenAgentsIdentityIfMissing(userOnly, "google/gemini-4-neon")
    expect(external).toBe(userOnly)
  })
})
