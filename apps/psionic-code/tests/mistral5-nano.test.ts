import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  buildLocalPsionicLaunchPlans,
  discoverInstalledLocalPsionicModels,
  isTransientGpuMemoryFailure,
  localPsionicProviderName
} from "../src/chat/localPsionic.ts"
import { LOCAL_PSIONIC_SERVING_PORTS } from "../src/modes/doctorCli.ts"
import {
  buildProviderRequestSpec,
  isLocalPsionicNemochonkEndpoint,
  isSupportedLocalMistral5NanoModel,
  isSupportedLocalModel,
  resolveChatSelection,
  resolveLocalEndpointSlotLimit,
  withDownloadableLocalModelsForPicker
} from "../src/chat/provider.ts"
import { createModelPickerState } from "../src/tui/interactivePickers.ts"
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

      // Selectable without experimental flag; can still be explicitly opted out with =0
      expect(
        discoverInstalledLocalPsionicModels(tmpHome, {
          PSIONIC_EXPERIMENTAL_MISTRAL_5_NANO: "0"
        }).some((m) => m.id === "local/mistral-5-nano")
      ).toBe(false)

      const discovered = discoverInstalledLocalPsionicModels(tmpHome, {})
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

  it("keeps PQ4A as the default model while always surfacing Mistral 5 Nano as selectable in /model", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-nc-picker-test-"))
    try {
      // 1. Even when both :8093 (PQ4A) and :8095 (Mistral 5 Nano) are live, default startup picks PQ4A
      const fakeLiveFetch: typeof fetch = async (input) => {
        const url = String(input)
        if (url === "http://127.0.0.1:8093/v1/models") {
          return new Response(
            JSON.stringify({ data: [{ id: "local/pq4a", name: "PQ4A" }] }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url === "http://127.0.0.1:8095/v1/models") {
          return new Response(
            JSON.stringify({ data: [{ id: "local/mistral-5-nano", name: "Mistral 5 Nano" }] }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("offline", { status: 503 })
      }

      const resolved = await Effect.runPromise(
        resolveChatSelection({
          mode: "local",
          homeDir: tmpHome,
          env: {},
          fetchImpl: fakeLiveFetch
        })
      )
      expect(resolved.endpoint.model).toBe("psionic/zeratul")
      expect(resolved.endpoint.provider).toBe("psionic-local")
      expect(resolved.catalog.map((m) => m.id)).toEqual(["psionic/zeratul", "local/pq4a", "local/mistral-5-nano"])

      const pickerLive = createModelPickerState({
        models: withDownloadableLocalModelsForPicker(resolved.catalog, { homeDir: tmpHome, env: {} }),
        activeModel: { id: resolved.endpoint.model, baseUrl: resolved.endpoint.baseUrl }
      })
      expect(pickerLive.items.map((i) => i.title)).toEqual(
        cloudCapabilities.cloudEnabled
          ? ["Zeratul", "PQ4A", "Mistral 5 Nano", "Muse Glimmer 1.5", "Gemini Helium"]
          : ["Zeratul", "PQ4A", "Mistral 5 Nano", "Muse Glimmer 1.5"]
      )
      expect(pickerLive.items[0]?.active).toBe(true)
      expect(pickerLive.items[1]?.active).toBe(false)
      expect(pickerLive.items[2]?.active).toBe(false)

      // 2. When only PQ4A is running and Mistral 5 Nano / Muse Glimmer 1.5 weights are not yet downloaded,
      //    /model still shows them with badge 'download' so they are always discoverable/selectable
      const pq4aOnlyCatalog = resolved.catalog.filter((m) => m.id === "local/pq4a")
      const pickerUninstalled = createModelPickerState({
        models: withDownloadableLocalModelsForPicker(pq4aOnlyCatalog, { homeDir: tmpHome, env: {} }),
        activeModel: { id: "local/pq4a", baseUrl: "http://127.0.0.1:8093/v1" }
      })
      expect(pickerUninstalled.items.map((i) => i.title)).toEqual(
        cloudCapabilities.cloudEnabled
          ? ["Zeratul", "PQ4A", "Mistral 5 Nano", "Muse Glimmer 1.5", "Gemini Helium"]
          : ["Zeratul", "PQ4A", "Mistral 5 Nano", "Muse Glimmer 1.5"]
      )
      expect(pickerUninstalled.items[2]?.badge).toBe("download")
      expect(pickerUninstalled.items[3]?.badge).toBe("download")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("classifies transient CUDA/Metal VRAM teardown races for retry and probes :8095 in /doctor", () => {
    expect(
      isTransientGpuMemoryFailure(
        1,
        "psionic-qwen4-serve: failed to open session: insufficient GPU VRAM: need >= 3745 MB for non-expert trunk + KV, free 1260 MB"
      )
    ).toBe(true)
    expect(isTransientGpuMemoryFailure(1, "CUDA_ERROR_OUT_OF_MEMORY")).toBe(true)
    expect(isTransientGpuMemoryFailure(2, "Usage: psionic-qwen4-serve --model ...")).toBe(false)
    expect(isTransientGpuMemoryFailure(0, "insufficient GPU VRAM")).toBe(false)
    expect(LOCAL_PSIONIC_SERVING_PORTS.map((p) => p.port)).toEqual([8093, 8095, 8096])
  })
})
