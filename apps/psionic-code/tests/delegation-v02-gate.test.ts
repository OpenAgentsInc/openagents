import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { delegatesCapabilities } from "#capabilities/delegates"
import { ChatSession } from "../src/chat/session.ts"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"

const LOCAL_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("v0.2 vs v0.3 compile-time delegation capability gate (#14819, #14820)", () => {
  it("keeps ALL v0.3 delegation surfaces completely absent in v0.2 local-psionic builds and live in v0.3 builds", () => {
    const cwd = makeTempDir("psionic-v02-gate-cwd-")
    const homeDir = makeTempDir("psionic-v02-gate-home-")

    const session = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, bareMode: true }
    )

    const toolNames = session.getTools().map((t) => t.name)
    const agentTool = session.getTools().find((t) => t.name === "agent")
    const agentPropKeys = agentTool ? Object.keys(agentTool.parameters.properties) : []
    const systemPrompt = session.getResolvedSystemPrompt()
    const hasDelegationCommand = BUILTIN_COMMANDS.some((cmd) => cmd.name === "delegation")
    const slashResult = session.handleInput("/delegation")

    if (!delegatesCapabilities.delegatesEnabled) {
      // STRICT v0.2 local-psionic invariants: ZERO live v0.3 delegation surface
      expect(session.getDelegationHost()).toBeUndefined()
      expect(hasDelegationCommand).toBe(false)
      expect(slashResult.kind === "output" ? slashResult.text : "").toMatch(/unknown/i)
      expect(toolNames).not.toContain("get_delegation_policy")
      expect(toolNames).not.toContain("update_delegation_policy")
      expect(agentPropKeys).not.toContain("harness")
      expect(agentPropKeys).not.toContain("tier")
      expect(agentPropKeys).not.toContain("resume")
      expect(systemPrompt).not.toContain("<delegation_policy")
    } else {
      // v0.3+ invariants: delegation host, tools, /delegation command, schema fields & prompt block active at depth 0
      expect(session.getDelegationHost()).toBeDefined()
      expect(hasDelegationCommand).toBe(true)
      expect(toolNames).toContain("get_delegation_policy")
      expect(toolNames).toContain("update_delegation_policy")
      expect(agentPropKeys).toContain("harness")
      expect(agentPropKeys).toContain("tier")
      expect(agentPropKeys).toContain("resume")
      expect(systemPrompt).toContain("<delegation_policy")

      // Child subagents (depth >= 1) MUST NEVER receive delegation policy mutation tools or host
      const childSession = new ChatSession(
        LOCAL_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        { homeDir, bareMode: true, depth: 1 }
      )
      expect(childSession.getDelegationHost()).toBeUndefined()
      const childToolNames = childSession.getTools().map((t) => t.name)
      expect(childToolNames).not.toContain("get_delegation_policy")
      expect(childToolNames).not.toContain("update_delegation_policy")
    }
  })
})
