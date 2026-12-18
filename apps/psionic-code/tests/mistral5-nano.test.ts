import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  buildLocalPsionicLaunchPlans,
  discoverInstalledLocalPsionicModels,
  localPsionicProviderName
} from "../src/chat/localPsionic.ts"
import {
  buildProviderRequestSpec,
  isLocalPsionicNemochonkEndpoint,
  isSupportedLocalMistral5NanoModel,
  isSupportedLocalModel,
  resolveLocalEndpointSlotLimit
} from "../src/chat/provider.ts"
import { formatEndpointBackend, formatModelDisplayName } from "../src/tui/layout.ts"

describe("Mistral 5 Nano (NemoChonk) local Metal/CUDA integration", () => {
  it("recognizes Mistral 5 Nano aliases and keeps single-slot GPU guard", () => {
    expect(isSupportedLocalMistral5NanoModel("local/mistral-5-nano")).toBe(true)
    expect(isSupportedLocalMistral5NanoModel("mistral-5-nano")).toBe(true)
    expect(isSupportedLocalMistral5NanoModel("nemochonk")).toBe(true)
    expect(isSupportedLocalModel("local/mistral-5-nano")).toBe(true)
    expect(isSupportedLocalModel("local/pq4a")).toBe(true)
    expect(isSupportedLocalModel("gpt-5")).toBe(false)
    expect(localPsionicProviderName("nemochonk")).toBe("psionic-nemochonk")
    expect(resolveLocalEndpointSlotLimit({ provider: "psionic-nemochonk" })).toBe(1)
    expect(formatModelDisplayName({ model: "local/mistral-5-nano", provider: "psionic-nemochonk" })).toBe(
      "Mistral 5 Nano"
    )
    const expectedBackend =
      process.platform === "linux"
        ? "Local CUDA"
        : process.platform === "win32"
          ? "Local GPU"
          : "Local Metal"
    expect(formatEndpointBackend({ model: "local/mistral-5-nano", provider: "psionic-nemochonk" })).toBe(
      expectedBackend
    )
  })

  it("discovers CUDA .ptxb kernel bundle when installed", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-nc-cuda-test-"))
    try {
      const binDir = path.join(tmpHome, ".openagents", "bin")
      const modelDir = path.join(tmpHome, ".openagents", "models", "mistral-5-nano")
      fs.mkdirSync(binDir, { recursive: true })
      fs.mkdirSync(modelDir, { recursive: true })

      const binPath = path.join(binDir, process.platform === "win32" ? "psionic-nemochonk-serve.exe" : "psionic-nemochonk-serve")
      const ptxbPath = path.join(binDir, "nemochonk-kernels-cuda.ptxb")
      fs.writeFileSync(binPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      fs.writeFileSync(ptxbPath, "PSPTX1")
      fs.writeFileSync(path.join(modelDir, "params.json"), "{}\n")
      fs.writeFileSync(path.join(modelDir, "tekken.json"), "{}\n")

      const discovered = discoverInstalledLocalPsionicModels(tmpHome, {
        PSIONIC_EXPERIMENTAL_MISTRAL_5_NANO: "1"
      })
      const nano = discovered.find((m) => m.id === "local/mistral-5-nano")
      expect(nano).toBeDefined()
      expect(nano?.kernelsPath).toBe(ptxbPath)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("discovers installed psionic-nemochonk-serve + mistral-5-nano weights and builds launch plan", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-nc-test-"))
    try {
      const binDir = path.join(tmpHome, ".openagents", "bin")
      const modelDir = path.join(tmpHome, ".openagents", "models", "mistral-5-nano")
      fs.mkdirSync(binDir, { recursive: true })
      fs.mkdirSync(modelDir, { recursive: true })

      const binPath = path.join(binDir, process.platform === "win32" ? "psionic-nemochonk-serve.exe" : "psionic-nemochonk-serve")
      const kernelsPath = path.join(binDir, "nemochonk-kernels.metal")
      fs.writeFileSync(binPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      fs.writeFileSync(kernelsPath, "// metal\n")
      fs.writeFileSync(path.join(modelDir, "params.json"), "{}\n")
      fs.writeFileSync(path.join(modelDir, "tekken.json"), "{}\n")

      // Hidden by default unless experimental dev flag is enabled
      expect(discoverInstalledLocalPsionicModels(tmpHome, {}).some((m) => m.id === "local/mistral-5-nano")).toBe(false)

      const discovered = discoverInstalledLocalPsionicModels(tmpHome, {
        PSIONIC_EXPERIMENTAL_MISTRAL_5_NANO: "1"
      })
      const nano = discovered.find((m) => m.id === "local/mistral-5-nano")
      expect(nano).toBeDefined()
      expect(nano?.kind).toBe("nemochonk")
      expect(nano?.port).toBe(8095)
      expect(nano?.binaryPath).toBe(binPath)
      expect(nano?.kernelsPath).toBe(kernelsPath)
      expect(nano?.modelPath).toBe(modelDir)

      const plans = buildLocalPsionicLaunchPlans(nano!, undefined, "--model --port --kernels --model-id")
      expect(plans.length).toBe(1)
      expect(plans[0]?.args).toEqual([
        "--model",
        modelDir,
        "--host",
        "127.0.0.1",
        "--port",
        "8095",
        "--kernels",
        kernelsPath,
        "--model-id",
        "local/mistral-5-nano"
      ])
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("preserves reasoning_content, sets greedy temp=0, and keeps stable reasoning_effort on psionic-nemochonk", () => {
    const endpoint = {
      provider: "psionic-nemochonk",
      protocol: "openai" as const,
      baseUrl: "http://127.0.0.1:8095/v1",
      model: "local/mistral-5-nano"
    }
    expect(isLocalPsionicNemochonkEndpoint(endpoint)).toBe(true)

    const spec = buildProviderRequestSpec(
      endpoint,
      [
        { role: "system", content: "You are a coding agent." },
        { role: "user", content: "List files" },
        {
          role: "assistant",
          content: "",
          reasoningContent: "Let me run ls first.",
          toolCalls: [{ id: "call_nc_0", name: "bash", arguments: '{"command":"ls"}' }]
        },
        { role: "tool", toolCallId: "call_nc_0", toolName: "bash", content: "README.md\n" }
      ],
      [],
      undefined,
      "auto",
      undefined,
      true,
      "ses_test"
    )
    const body = JSON.parse(spec.body) as {
      max_tokens: number
      temperature: number
      reasoning_effort: string
      messages: Array<{ role: string; reasoning_content?: string }>
    }
    expect(body.max_tokens).toBe(8192)
    expect(body.temperature).toBe(0)
    expect(body.reasoning_effort).toBe("low")
    expect(body.messages[2]?.reasoning_content).toBe("Let me run ls first.")

    const recoverySpec = buildProviderRequestSpec(
      endpoint,
      [{ role: "user", content: "Retry" }],
      [],
      undefined,
      "high",
      undefined,
      true,
      "ses_test",
      "escape-attractor"
    )
    const recoveryBody = JSON.parse(recoverySpec.body) as {
      temperature: number
      reasoning_effort: string
    }
    expect(recoveryBody.temperature).toBe(0.35)
    expect(recoveryBody.reasoning_effort).toBe("high")
  })
})
