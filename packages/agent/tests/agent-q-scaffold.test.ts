import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  AGENT_Q_MODEL_OPTION_ID,
  AGENT_Q_PROVIDER_ID,
  OpenAgentsEngine,
  buildAgentQPingPongReply,
  buildDesktopModelsList,
  isAgentQModelId,
  isAgentQModelSelection,
  parseModelRef,
  shouldBypassCloudAuthForSubmit
} from "../src/index.ts"

describe("Phase Q0 — agentQProviderPlugin vertical slice", () => {
  it("recognizes Agent Q model aliases and parses into agent-q provider ref", () => {
    expect(isAgentQModelId("agent-q")).toBe(true)
    expect(isAgentQModelId("agent-q/agent-q")).toBe(true)
    expect(isAgentQModelId("q")).toBe(true)
    expect(isAgentQModelId("oa:q")).toBe(true)
    expect(isAgentQModelId("google/gemini-4-neon")).toBe(false)

    const ref = parseModelRef(AGENT_Q_MODEL_OPTION_ID)
    expect(String(ref.providerID)).toBe(AGENT_Q_PROVIDER_ID)
    expect(String(ref.id)).toBe("agent-q")
  })

  it("bypasses cloud auth and surfaces Agent Q first in desktop models list", () => {
    expect(isAgentQModelSelection(AGENT_Q_MODEL_OPTION_ID)).toBe(true)
    expect(shouldBypassCloudAuthForSubmit(AGENT_Q_MODEL_OPTION_ID)).toBe(true)

    const models = buildDesktopModelsList(null)
    expect(models[0]?.id).toBe(AGENT_Q_MODEL_OPTION_ID)
    expect(models[0]?.name).toBe("Agent Q")
    expect(models[0]?.local).toBe(true)
    expect(models[0]?.ready).toBe(true)
  })

  it("produces deterministic ping-pong replies in offline scaffold mode", () => {
    expect(buildAgentQPingPongReply("ping")).toBe("pong")
    expect(buildAgentQPingPongReply("PING!")).toBe("pong")
    expect(buildAgentQPingPongReply("pong")).toBe("ping")
    expect(buildAgentQPingPongReply("hello Q")).toBe("pong: hello Q")
  })

  it("streams an offline turn through OpenAgentsEngine with requireAuth=true and zero cloud auth", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-agent-q-q0-"))
    const events: Array<unknown> = []
    const engine = new OpenAgentsEngine({
      cwd: tmpDir,
      configDir: path.join(tmpDir, "opencode"),
      databasePath: ":memory:",
      requireAuth: true,
      onEvent: (ev) => {
        events.push(ev)
      }
    })
    try {
      await engine.start()
      await engine.sendPrompt("ping", { model: AGENT_Q_MODEL_OPTION_ID })
      await engine.waitForIdle()
      const reply = events.find(
        (e): e is { readonly kind: "reply"; readonly text: string } =>
          typeof e === "object" && e !== null && (e as { kind?: unknown }).kind === "reply"
      )
      const ended = events.find(
        (e): e is { readonly kind: "ended"; readonly ending: string } =>
          typeof e === "object" && e !== null && (e as { kind?: unknown }).kind === "ended"
      )
      expect(reply?.text).toBe("pong")
      expect(ended?.ending).toBe("finished")
    } finally {
      await engine.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 15_000)
})
