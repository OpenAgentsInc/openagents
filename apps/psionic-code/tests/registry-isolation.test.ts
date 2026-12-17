/**
 * Regression suite for Issue #14789:
 * - Isolated `homeDir` prevents subagent and `context: fork` skill flows from ever touching
 *   `os.homedir()`'s `~/.openagents/psionic-code/teams/registry.json`.
 * - Dead-PID entries (`ESRCH` via `process.kill(pid, 0)`) are pruned cleanly on registry
 *   load (`listRegisteredAgents` / `list_agents`) and save (`registerAgent` / `updateAgentStatus` /
 *   `unregisterAgent` / `pruneDeadAgents`), so dead ghosts never accumulate or surface.
 * - `disposeLsp()` / `ImplicitTeamManager.disposeSync()` unregisters leader, teammates, and
 *   recorded subagents for the session atomically.
 * - The Vitest real-teams write guard blocks unisolated writes to `os.homedir()` before
 *   touching the filesystem.
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  TeamMailboxStore,
  assertTeamsWriteAllowed,
  getTeamsWriteGuardForTests,
  isRegistryEntryPidAlive,
  resolveTeamsDir,
  setTeamsWriteGuardForTests
} from "../src/agents/mailbox.ts"
import { ChatSession, createDefaultWorkspaceTools, type ChatEndpoint } from "../src/index.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

const mockEndpoint: ChatEndpoint = {
  provider: "mock-local",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:9999/v1",
  model: "local/pq4a"
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const payload = [...chunks.map((c) => `data: ${c}\n\n`), "data: [DONE]\n\n"].join("")
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function getGuaranteedDeadPid(): number {
  const res = spawnSync(process.execPath, ["-e", "process.exit(0)"])
  const pid = res.pid
  if (typeof pid === "number" && pid > 1 && !isRegistryEntryPidAlive(pid)) {
    return pid
  }
  return 99_999_999
}

describe("Issue #14789 — Registry Isolation & Dead-PID Pruning", () => {
  it("isolates subagent delegation and forked skill execution to the provided homeDir and never touches os.homedir()", async () => {
    const workspaceDir = makeTempDir("psionic-14789-ws-")
    const isolatedHome = makeTempDir("psionic-14789-home-")
    const isolatedRegistryPath = path.join(
      isolatedHome,
      ".openagents",
      "psionic-code",
      "teams",
      "registry.json"
    )
    const realRegistryPath = path.join(
      os.homedir(),
      ".openagents",
      "psionic-code",
      "teams",
      "registry.json"
    )
    const realBeforeStat = fs.existsSync(realRegistryPath) ? fs.statSync(realRegistryPath) : undefined

    // 1. Subagent delegation inside ChatSession with isolated homeDir
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      workspaceDir,
      undefined,
      {
        homeDir: isolatedHome,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      }
    )

    try {
      let parentStep = 0
      const fetchImpl: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        const sys = body.messages?.[0]?.content ?? ""
        if (sys.includes("Explore subagent")) {
          return makeSseResponse([
            JSON.stringify({ choices: [{ delta: { content: "Subagent isolated ok." }, finish_reason: "stop" }] })
          ])
        }
        parentStep += 1
        if (parentStep === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_iso_sub_1",
                        function: {
                          name: "agent",
                          arguments: JSON.stringify({
                            subagent_type: "explore",
                            description: "Isolated subagent audit",
                            prompt: "Verify isolation."
                          })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Parent done." }, finish_reason: "stop" }] })
        ])
      }

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Run isolated subagent", { fetchImpl }))
      )

      // Isolated registry under isolatedHome recorded leader + subagent
      expect(fs.existsSync(isolatedRegistryPath)).toBe(true)
      const duringRaw = JSON.parse(fs.readFileSync(isolatedRegistryPath, "utf8")) as {
        readonly agents: ReadonlyArray<{ readonly name: string; readonly sessionId: string }>
      }
      expect(duringRaw.agents.some((a) => a.name === "Isolated subagent audit")).toBe(true)
    } finally {
      session.disposeLsp()
    }

    // Disposing the session cleaned up both leader and subagent from isolated registry.json
    const afterDisposeRaw = JSON.parse(fs.readFileSync(isolatedRegistryPath, "utf8")) as {
      readonly agents: ReadonlyArray<{ readonly name: string }>
    }
    expect(afterDisposeRaw.agents).toHaveLength(0)

    // 2. Forked SKILL.md (`context: fork`) via runHeadlessPrompt with isolated homeDir
    const forkSkillDir = path.join(workspaceDir, ".openagents", "skills", "iso-fork-check")
    fs.mkdirSync(forkSkillDir, { recursive: true })
    fs.writeFileSync(
      path.join(forkSkillDir, "SKILL.md"),
      `---\nname: iso-fork-check\ndescription: Isolated fork check\ncontext: fork\n---\nVerify isolation.\n`,
      "utf8"
    )

    let out = ""
    const exitCode = await runHeadlessPrompt({
      prompt: "/iso-fork-check target.ts",
      cwd: workspaceDir,
      homeDir: isolatedHome,
      trustWorkspace: true,
      outputFormat: "json",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      writeStdout: (c) => {
        out += c
      },
      writeStderr: () => {},
      fetchImpl: async (input) => {
        if (String(input).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), { status: 200 })
        }
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Forked skill isolated ok." }, finish_reason: "stop" }] })
        ])
      }
    })
    expect(exitCode).toBe(0)
    expect(out).toContain("Forked skill isolated ok.")

    // After headless exit + disposeLsp, no stale `skill:iso-fork-check` ghost remains in isolated registry
    const afterSkillRaw = JSON.parse(fs.readFileSync(isolatedRegistryPath, "utf8")) as {
      readonly agents: ReadonlyArray<{ readonly name: string }>
    }
    expect(afterSkillRaw.agents.some((a) => a.name === "skill:iso-fork-check")).toBe(false)

    // Real ~/.openagents/psionic-code/teams/registry.json was untouched (guard also enforces zero writes)
    if (realBeforeStat) {
      const realAfterStat = fs.statSync(realRegistryPath)
      expect(realAfterStat.mtimeMs).toBe(realBeforeStat.mtimeMs)
      expect(realAfterStat.size).toBe(realBeforeStat.size)
    }
  })

  it("prunes dead-PID entries (ESRCH via process.kill(pid, 0)) on registry load (list_agents) and save", async () => {
    const tmpHome = makeTempDir("psionic-14789-prune-")
    const teamsDir = resolveTeamsDir({ homeDir: tmpHome })
    const registryPath = path.join(teamsDir, "registry.json")
    const deadPid = getGuaranteedDeadPid()

    expect(isRegistryEntryPidAlive(process.pid)).toBe(true)
    expect(isRegistryEntryPidAlive(deadPid)).toBe(false)
    expect(isRegistryEntryPidAlive(0)).toBe(false)
    expect(isRegistryEntryPidAlive(-42)).toBe(false)

    // Seed registry.json with 2 dead-PID ghost entries and 1 live-PID entry
    fs.mkdirSync(teamsDir, { recursive: true })
    const seeded = {
      schemaVersion: 1,
      agents: [
        {
          agentId: "ghost-subagent-1",
          sessionId: "psionic-session",
          teamId: "psionic-session",
          name: "skill:fork-check",
          role: "fork",
          cwd: "/tmp/dead-1",
          status: "completed",
          pid: deadPid,
          updatedAt: "2026-12-16T01:00:00.000Z"
        },
        {
          agentId: "ghost-invalid-pid",
          sessionId: "psionic-session",
          teamId: "psionic-session",
          name: "Edit in worktree",
          role: "general",
          cwd: "/tmp/dead-2",
          status: "completed",
          pid: 0,
          updatedAt: "2026-12-16T01:01:00.000Z"
        },
        {
          agentId: "live-peer",
          sessionId: "live-session-1",
          teamId: "live-session-1",
          name: "live-peer",
          role: "leader",
          cwd: tmpHome,
          status: "idle",
          pid: process.pid,
          updatedAt: "2026-12-16T01:02:00.000Z"
        }
      ]
    }
    fs.writeFileSync(registryPath, `${JSON.stringify(seeded, null, 2)}\n`, "utf8")

    const store = new TeamMailboxStore({ homeDir: tmpHome })

    // Calling with includeStale: true inspects without prematurely deleting
    const withStale = await store.listRegisteredAgents({ includeStale: true })
    expect(withStale).toHaveLength(3)

    // Default load (`includeStale: false`) filters AND prunes dead PIDs from registry.json on disk!
    const liveAgents = await store.listRegisteredAgents()
    expect(liveAgents).toHaveLength(1)
    expect(liveAgents[0]?.agentId).toBe("live-peer")

    const onDiskAfterLoad = JSON.parse(fs.readFileSync(registryPath, "utf8")) as {
      readonly agents: ReadonlyArray<{ readonly agentId: string; readonly pid: number }>
    }
    expect(onDiskAfterLoad.agents).toHaveLength(1)
    expect(onDiskAfterLoad.agents[0]?.agentId).toBe("live-peer")

    // Re-seed a dead ghost and verify saving a new agent prunes dead PIDs on write as well
    fs.writeFileSync(registryPath, `${JSON.stringify(seeded, null, 2)}\n`, "utf8")
    await store.registerAgent({
      agentId: "fresh-worker",
      sessionId: "live-session-2",
      teamId: "live-session-2",
      name: "fresh-worker",
      role: "general",
      cwd: tmpHome,
      status: "running",
      pid: process.pid
    })

    const onDiskAfterSave = JSON.parse(fs.readFileSync(registryPath, "utf8")) as {
      readonly agents: ReadonlyArray<{ readonly agentId: string; readonly pid: number }>
    }
    expect(onDiskAfterSave.agents.map((a) => a.agentId).sort()).toEqual([
      "fresh-worker",
      "live-peer"
    ])

    // Verify ImplicitTeamManager.listAgents() (`list_agents`) never surfaces dead ghosts
    fs.writeFileSync(registryPath, `${JSON.stringify(seeded, null, 2)}\n`, "utf8")
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      tmpHome,
      undefined,
      {
        homeDir: tmpHome,
        agentId: "leader-prune-check",
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      }
    )
    try {
      const team = session.getTeamManager()!
      const discovered = await team.listAgents({ scope: "all" })
      expect(discovered.some((a) => a.agentId === "ghost-subagent-1")).toBe(false)
      expect(discovered.some((a) => a.agentId === "ghost-invalid-pid")).toBe(false)
      expect(discovered.some((a) => a.agentId === "live-peer")).toBe(true)
      expect(discovered.some((a) => a.agentId === "leader-prune-check")).toBe(true)

      const onDiskAfterTeamList = JSON.parse(fs.readFileSync(registryPath, "utf8")) as {
        readonly agents: ReadonlyArray<{ readonly agentId: string }>
      }
      expect(onDiskAfterTeamList.agents.some((a) => a.agentId === "ghost-subagent-1")).toBe(false)
      expect(onDiskAfterTeamList.agents.some((a) => a.agentId === "ghost-invalid-pid")).toBe(false)
    } finally {
      session.disposeLsp()
    }
  })

  it("enforces the teams write guard hook when targeting real ~/.openagents/psionic-code/teams", () => {
    const blocked: Array<{ readonly targetPath: string; readonly operation: string }> = []
    const realTarget = path.join(os.homedir(), ".openagents", "psionic-code", "teams", "registry.json")

    const prevGuard = getTeamsWriteGuardForTests()
    try {
      setTeamsWriteGuardForTests((targetPath, operation) => {
        blocked.push({ targetPath, operation })
        throw new Error(`guard-blocked:${operation}`)
      })
      expect(() => assertTeamsWriteAllowed(realTarget, "registerAgentSync")).toThrow(
        "guard-blocked:registerAgentSync"
      )
      expect(blocked).toHaveLength(1)
      expect(blocked[0]?.targetPath).toBe(realTarget)
    } finally {
      setTeamsWriteGuardForTests(prevGuard)
    }
  })
})
