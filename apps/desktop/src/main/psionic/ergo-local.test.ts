// Firm reason: 6 (Unit tests for local Psionic Ergo Metal 4 sidecar discovery, model selection predicates, and OpenCode provider routing).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS,
  DEFAULT_ERGO_LOCAL_OUTPUT_TOKENS,
  PSIONIC_ERGO_LOCAL_MODEL_ID,
  PSIONIC_PROVIDER_ID,
  isPsionicErgoLocalModelId,
  isPsionicErgoModelId,
  normalizePsionicErgoRequestBody,
  parseModelRef
} from "@openagentsinc/agent"
import {
  ERGO_LOCAL_MODEL_OPTION_ID,
  buildDesktopModelsList,
  isErgoLocalModelSelection,
  isErgoModelSelection,
  isLocalModelSelection,
  isTextOnlyModelSelection,
  shouldBypassCloudAuthForSubmit,
  shouldEnterOfflineLocalOnlyMode
} from "../providers/byokDesktopHelpers.ts"
import { resolveErgoLocalPaths } from "./ergo-local.ts"

describe("Local Psionic Ergo E32 Maya-S (Metal 4 + DSpark)", () => {
  it("wires psionic/ergo-e32-maya-s into Desktop models, bypasses cloud auth without triggering Inkling prewarm, and routes parseModelRef cleanly", () => {
    expect(ERGO_LOCAL_MODEL_OPTION_ID).toBe("psionic/ergo-e32-maya-s")
    expect(isPsionicErgoLocalModelId("ergo-e32-maya-s")).toBe(true)
    expect(isPsionicErgoLocalModelId("psionic/ergo-e32-maya-s")).toBe(true)
    expect(isPsionicErgoModelId("psionic/ergo-e32-maya-s")).toBe(false)

    const ref = parseModelRef(ERGO_LOCAL_MODEL_OPTION_ID)
    expect(ref.providerID).toBe(PSIONIC_PROVIDER_ID)
    expect(ref.id).toBe(PSIONIC_ERGO_LOCAL_MODEL_ID)

    expect(isErgoLocalModelSelection(ERGO_LOCAL_MODEL_OPTION_ID)).toBe(true)
    expect(isErgoModelSelection(ERGO_LOCAL_MODEL_OPTION_ID)).toBe(false)
    expect(isLocalModelSelection(ERGO_LOCAL_MODEL_OPTION_ID)).toBe(false)
    expect(isTextOnlyModelSelection(ERGO_LOCAL_MODEL_OPTION_ID)).toBe(true)
    expect(shouldBypassCloudAuthForSubmit(ERGO_LOCAL_MODEL_OPTION_ID)).toBe(true)
    expect(
      shouldEnterOfflineLocalOnlyMode({
        offline: true,
        selectedModel: ERGO_LOCAL_MODEL_OPTION_ID,
        hasInstalledLocalWeights: false
      })
    ).toBe(true)

    const modelsReady = buildDesktopModelsList(null, null, null, null, true)
    const ergoLocalReadyOpt = modelsReady.find((m) => m.id === ERGO_LOCAL_MODEL_OPTION_ID)
    expect(ergoLocalReadyOpt).toBeDefined()
    expect(ergoLocalReadyOpt?.local).toBe(true)
    expect(ergoLocalReadyOpt?.ready).toBe(true)
    expect(ergoLocalReadyOpt?.contextLimit).toBe(DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS)
    expect(ergoLocalReadyOpt?.outputLimit).toBe(DEFAULT_ERGO_LOCAL_OUTPUT_TOKENS)

    const modelsNotReady = buildDesktopModelsList(null, null, null, null, false)
    const ergoLocalMissingOpt = modelsNotReady.find((m) => m.id === ERGO_LOCAL_MODEL_OPTION_ID)
    expect(ergoLocalMissingOpt).toBeDefined()
    expect(ergoLocalMissingOpt?.ready).toBe(false)

    const normalized = normalizePsionicErgoRequestBody(
      {
        model: "psionic/ergo-e32-maya-s",
        messages: [{ role: "user", content: "hello" }],
        stream: true
      },
      PSIONIC_ERGO_LOCAL_MODEL_ID
    )
    expect(normalized["model"]).toBe("ergo-e32-maya-s")
    expect(normalized["stream_options"]).toEqual({ include_usage: true })
    expect(normalized["frequency_penalty"]).toBeUndefined()
    expect(normalized["presence_penalty"]).toBeUndefined()

    const bumped = normalizePsionicErgoRequestBody(
      {
        model: "psionic/ergo-e32-maya-s",
        messages: [{ role: "user", content: "hello" }],
        stream: true
      },
      PSIONIC_ERGO_LOCAL_MODEL_ID,
      { repeatSamplingBump: 2 }
    )
    expect(Number(bumped["frequency_penalty"])).toBeGreaterThan(0)
    expect(Number(bumped["presence_penalty"])).toBeGreaterThan(0)
    expect(Number(bumped["repetition_penalty"])).toBeGreaterThan(1)

    const postTool = normalizePsionicErgoRequestBody(
      {
        model: "psionic/ergo-e32-maya-s",
        messages: [
          { role: "user", content: "Read quant-recipe.coax" },
          {
            role: "assistant",
            reasoning_content: "I will read quant-recipe.coax.",
            tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: "{}" } }]
          },
          { role: "tool", tool_call_id: "call_1", content: "ER_PHASE2_BOUND_KL :: 0.20;" },
          { role: "user", content: "<system-reminder>\n<context_delta sections=\"memory\"></context_delta>\n</system-reminder>" }
        ],
        stream: true
      },
      PSIONIC_ERGO_LOCAL_MODEL_ID
    )
    expect(Number(postTool["presence_penalty"])).toBeGreaterThanOrEqual(0.65)
    expect(Number(postTool["frequency_penalty"])).toBeGreaterThanOrEqual(0.45)

    const turn2User = normalizePsionicErgoRequestBody(
      {
        model: "psionic/ergo-e32-maya-s",
        messages: [
          ...(postTool["messages"] as Array<unknown>),
          { role: "assistant", content: "ER_PHASE2_BOUND_KL is 0.20." },
          { role: "user", content: "Now report ER_PHASE2_BOUND_AGREEMENT." }
        ],
        stream: true
      },
      PSIONIC_ERGO_LOCAL_MODEL_ID
    )
    expect(turn2User["presence_penalty"]).toBeUndefined()
    expect(turn2User["frequency_penalty"]).toBeUndefined()
  })

  it("discovers staged psionic-ergo-metal + ergo-kernels.metal + QPack checkpoint directory on darwin-arm64", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ergo-local-test-"))
    try {
      const binDir = path.join(tmp, "resources", "psionic", "darwin-arm64")
      const modelDir = path.join(tmp, "home", ".openagents", "models", "ergo-e32-maya-s")
      fs.mkdirSync(binDir, { recursive: true })
      fs.mkdirSync(modelDir, { recursive: true })
      fs.writeFileSync(path.join(binDir, "psionic-ergo-metal"), "#!/bin/sh\nexit 0\n")
      fs.writeFileSync(path.join(binDir, "ergo-kernels.metal"), "// metal kernels\n")
      fs.writeFileSync(path.join(modelDir, "shard-00.qpack"), "QPK1")
      fs.writeFileSync(path.join(modelDir, "qz_card.json"), "{\"promoted\":true}\n")
      fs.writeFileSync(path.join(modelDir, "dspark.qpack"), "DSPK")

      const resolved = resolveErgoLocalPaths({
        resourcesPath: path.join(tmp, "resources"),
        homeDir: path.join(tmp, "home"),
        platform: "darwin",
        arch: "arm64",
        env: {}
      })
      expect(resolved.supported).toBe(true)
      expect(resolved.installed).toBe(true)
      expect(resolved.dsparkPresent).toBe(true)
      expect(resolved.binaryPath).toBe(path.join(binDir, "psionic-ergo-metal"))
      expect(resolved.kernelsPath).toBe(path.join(binDir, "ergo-kernels.metal"))
      expect(resolved.modelDir).toBe(modelDir)

      const linuxResolved = resolveErgoLocalPaths({
        resourcesPath: path.join(tmp, "resources"),
        homeDir: path.join(tmp, "home"),
        platform: "linux",
        arch: "x64",
        env: {}
      })
      expect(linuxResolved.supported).toBe(false)
      expect(linuxResolved.installed).toBe(false)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
