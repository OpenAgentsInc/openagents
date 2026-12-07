import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { OpenAgentsEngine } from "../src/OpenAgentsEngine.ts"
import { AgentQControlCoordinator } from "../src/q/programmaticControl.ts"

describe("Agent Q-only engine and programmatic control lock (#14457)", () => {
  it("locks OpenAgentsEngine and AgentQControlCoordinator to agent-q/agent-q when enforceAgentQOnly is true", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-agent-q-lock-"))
    const engine = new OpenAgentsEngine({
      cwd: tmp,
      databasePath: path.join(tmp, "engine.db"),
      configDir: path.join(tmp, "cfg"),
      enforceAgentQOnly: true
    })
    const coordinator = new AgentQControlCoordinator({ engine })
    try {
      expect(engine.getModel()).toBe("agent-q/agent-q")
      engine.setModel("google/gemini-4-carbon")
      expect(engine.getModel()).toBe("agent-q/agent-q")
      engine.setModel("psionic/inkling-2-mini")
      expect(engine.getModel()).toBe("agent-q/agent-q")
      engine.setModel("agent-q/agent-q")
      expect(engine.getModel()).toBe("agent-q/agent-q")

      const selected = await coordinator.uiControl({
        action: "select_model",
        model: "google/gemini-4-neon"
      })
      expect(selected["selectedModel"]).toBe("agent-q/agent-q")
      expect(engine.getModel()).toBe("agent-q/agent-q")
    } finally {
      coordinator.dispose()
      await engine.close()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
