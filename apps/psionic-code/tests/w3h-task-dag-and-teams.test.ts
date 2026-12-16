import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  SYNTHETIC_OUTPUT_TOOL_NAME,
  TASK_CREATE_TOOL_NAME,
  TASK_GET_TOOL_NAME,
  TASK_LIST_TOOL_NAME,
  TASK_UPDATE_TOOL_NAME,
  TaskDagStore,
  createSyntheticOutputTool,
  createTaskDagTools,
  validateJsonAgainstSchema
} from "../src/tools/taskDagTools.ts"
import {
  LIST_AGENTS_TOOL_NAME,
  SEND_MESSAGE_TOOL_NAME,
  TEAM_CREATE_TOOL_NAME,
  TEAM_DELETE_TOOL_NAME,
  createLocalTeamConfig,
  createTeamLifecycleTools,
  listLocalTeams,
  readLocalTeamConfig,
  resolveLocalTeamDir,
  upsertLocalTeamMember
} from "../src/tools/teamTools.ts"
import type { WorkspaceTool, WorkspaceToolContext } from "../src/tools/workspaceTools.ts"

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

function runTool(
  tool: WorkspaceTool,
  args: Record<string, unknown>,
  cwd = os.tmpdir()
) {
  const ctx: WorkspaceToolContext = { cwd, sessionId: "test-session", agentId: "lead-agent" }
  return Effect.runPromise(tool.executeRaw(JSON.stringify(args), ctx))
}

describe("Wave 3H — Multi-Agent Task DAG Tools & SyntheticOutput", () => {
  it("supports persistent CRUD, bidirectional blocks/blockedBy, openBlockedBy, owner & metadata merge", async () => {
    const homeDir = makeTempDir("oa-w3h-dag-")
    const createdEvents: Array<string> = []
    const completedEvents: Array<string> = []
    const store = new TaskDagStore({
      homeDir,
      boardId: "wave-3h",
      onTaskCreated: (t) => {
        createdEvents.push(t.id)
      },
      onTaskCompleted: (t) => {
        completedEvents.push(t.id)
      }
    })

    const tools = createTaskDagTools(store)
    const byName = new Map(tools.map((t) => [t.name, t]))
    const createTool = byName.get(TASK_CREATE_TOOL_NAME)!
    const updateTool = byName.get(TASK_UPDATE_TOOL_NAME)!
    const getTool = byName.get(TASK_GET_TOOL_NAME)!
    const listTool = byName.get(TASK_LIST_TOOL_NAME)!

    const res1 = await runTool(createTool, {
      subject: "Design schema",
      description: "Define Effect Schema contracts",
      activeForm: "Designing schema",
      metadata: { priority: "p0", area: "core" }
    })
    expect(res1.ok).toBe(true)
    const parsed1 = JSON.parse(res1.content)
    expect(parsed1.task.id).toBe("1")
    expect(parsed1.task.status).toBe("pending")

    const res2 = await runTool(createTool, {
      subject: "Implement parser",
      description: "Build parser using schema",
      blockedBy: ["1"],
      owner: "worker-a"
    })
    expect(res2.ok).toBe(true)
    const parsed2 = JSON.parse(res2.content)
    expect(parsed2.task.id).toBe("2")
    expect(parsed2.task.blockedBy).toEqual(["1"])

    // Bidirectional edge: task #1 now lists #2 in blocks
    const got1 = JSON.parse((await runTool(getTool, { taskId: "1" })).content)
    expect(got1.task.blocks).toEqual(["2"])

    // task_list shows #2 has openBlockedBy: ["1"]
    const listedBefore = JSON.parse((await runTool(listTool, {})).content)
    expect(listedBefore.count).toBe(2)
    expect(listedBefore.tasks[1].openBlockedBy).toEqual(["1"])

    // Update task #1: assign owner, merge metadata (delete `area`), transition to completed
    const upd1 = await runTool(updateTool, {
      taskId: "1",
      owner: "lead-agent",
      status: "completed",
      metadata: { area: null, reviewed: true }
    })
    expect(upd1.ok).toBe(true)
    const upd1Body = JSON.parse(upd1.content)
    expect(upd1Body.task.owner).toBe("lead-agent")
    expect(upd1Body.task.metadata).toEqual({ priority: "p0", reviewed: true })
    expect(completedEvents).toEqual(["1"])
    expect(createdEvents).toEqual(["1", "2"])

    // Reload from disk in a fresh store instance — state persists & openBlockedBy is now empty!
    const reloaded = new TaskDagStore({ homeDir, boardId: "wave-3h" })
    const summaryAfter = reloaded.list()
    expect(summaryAfter).toHaveLength(2)
    expect(summaryAfter.find((t) => t.id === "2")?.openBlockedBy).toEqual([])
  })

  it("rejects self-loops and transitive dependency cycles cleanly without corrupting DAG", async () => {
    const homeDir = makeTempDir("oa-w3h-cycle-")
    const store = new TaskDagStore({ homeDir, boardId: "cycles" })
    const tools = createTaskDagTools(store)
    const updateTool = tools.find((t) => t.name === TASK_UPDATE_TOOL_NAME)!

    const t1 = await store.create({ subject: "Step 1" })
    const t2 = await store.create({ subject: "Step 2", blockedBy: [t1.id] })
    const t3 = await store.create({ subject: "Step 3", blockedBy: [t2.id] })

    // Self-loop: 1 blocks 1
    const selfLoop = await runTool(updateTool, { taskId: t1.id, addBlocks: [t1.id] })
    expect(selfLoop.ok).toBe(false)
    expect(selfLoop.content).toContain("cycle")

    // Transitive cycle: 3 blocks 1 (1 -> 2 -> 3 -> 1)
    const transitive = await runTool(updateTool, { taskId: t3.id, addBlocks: [t1.id] })
    expect(transitive.ok).toBe(false)
    expect(transitive.content).toContain("cycle")

    // Reverse transitive cycle via addBlockedBy: 1 blockedBy 3
    const reverseCycle = await runTool(updateTool, { taskId: t1.id, addBlockedBy: [t3.id] })
    expect(reverseCycle.ok).toBe(false)
    expect(reverseCycle.content).toContain("cycle")

    // Verify graph edges remained uncorrupted
    expect(store.get(t1.id)?.blocks).toEqual([t2.id])
    expect(store.get(t1.id)?.blockedBy).toEqual([])
    expect(store.get(t3.id)?.blocks).toEqual([])

    // Deleting task #2 detaches reciprocal edges from #1 and #3
    await store.update({ taskId: t2.id, status: "deleted" })
    expect(store.get(t1.id)?.blocks).toEqual([])
    expect(store.get(t3.id)?.blockedBy).toEqual([])
    expect(store.list()).toHaveLength(2)
    expect(store.list({ includeDeleted: true })).toHaveLength(3)
  })

  it("validates structured JSON payloads in synthetic_output tool", async () => {
    const schema = {
      type: "object",
      properties: {
        verdict: { type: "string", enum: ["pass", "fail"] },
        score: { type: "integer", minimum: 0, maximum: 100 },
        findings: {
          type: "array",
          items: { type: "string", minLength: 1 }
        }
      },
      required: ["verdict", "score"],
      additionalProperties: false
    } as const

    let captured: unknown
    const tool = createSyntheticOutputTool({
      schema,
      onStructuredOutput: (payload) => {
        captured = payload
      }
    })
    expect(tool.name).toBe(SYNTHETIC_OUTPUT_TOOL_NAME)

    // Invalid payload (wrong enum, extra property, non-integer score)
    const bad = await runTool(tool, {
      verdict: "maybe",
      score: 101.5,
      extra: true
    })
    expect(bad.ok).toBe(false)
    expect(bad.content).toContain("validationErrors")
    expect(captured).toBeUndefined()

    // Valid payload
    const good = await runTool(tool, {
      verdict: "pass",
      score: 98,
      findings: ["zero cycles", "all local"]
    })
    expect(good.ok).toBe(true)
    expect(captured).toEqual({
      verdict: "pass",
      score: 98,
      findings: ["zero cycles", "all local"]
    })
    expect(tool.getLastValidatedOutput()).toEqual(captured)

    // Direct schema validator check
    expect(validateJsonAgainstSchema({ verdict: "fail", score: 0 }, schema).ok).toBe(true)
  })
})

describe("Wave 3H — Explicit Team Lifecycle Tools (team_create / team_delete)", () => {
  it("preserves existing teamTools exports and manages local team config & active-member delete guard", async () => {
    expect(SEND_MESSAGE_TOOL_NAME).toBe("send_message")
    expect(LIST_AGENTS_TOOL_NAME).toBe("list_agents")

    const homeDir = makeTempDir("oa-w3h-teams-")
    const tools = createTeamLifecycleTools({ homeDir, leadAgentId: "coord-1" })
    const createTool = tools.find((t) => t.name === TEAM_CREATE_TOOL_NAME)!
    const deleteTool = tools.find((t) => t.name === TEAM_DELETE_TOOL_NAME)!

    // Reject path traversal team names
    const badName = await runTool(createTool, { team_name: "../escape" })
    expect(badName.ok).toBe(false)

    // Create team with one active member
    const created = await runTool(createTool, {
      team_name: "alpha-squad",
      description: "Parallel Wave 3 builders",
      members: [{ name: "worker-1", agent_type: "general", status: "active" }]
    })
    expect(created.ok).toBe(true)
    const teamDir = resolveLocalTeamDir("alpha-squad", { homeDir })
    expect(fs.existsSync(path.join(teamDir, "config.json"))).toBe(true)
    expect(fs.existsSync(path.join(teamDir, "inboxes"))).toBe(true)

    const loaded = readLocalTeamConfig("alpha-squad", { homeDir })
    expect(loaded?.name).toBe("alpha-squad")
    expect(loaded?.members).toHaveLength(1)
    expect(listLocalTeams({ homeDir }).map((t) => t.name)).toEqual(["alpha-squad"])

    // Duplicate team creation fails unless allow_existing: true
    const dup = await runTool(createTool, { team_name: "alpha-squad" })
    expect(dup.ok).toBe(false)

    // Delete fails while active member exists and force is not set
    const blockedDelete = await runTool(deleteTool, { team_name: "alpha-squad" })
    expect(blockedDelete.ok).toBe(false)
    expect(blockedDelete.content).toContain("active member")
    expect(fs.existsSync(teamDir)).toBe(true)

    // Force delete succeeds even with active members
    const forcedDelete = await runTool(deleteTool, { team_name: "alpha-squad", force: true })
    expect(forcedDelete.ok).toBe(true)
    expect(fs.existsSync(teamDir)).toBe(false)

    // Create second team, mark member stopped, delete cleanly without force
    createLocalTeamConfig(
      {
        name: "beta-squad",
        members: [{ name: "w2", agentId: "w2", status: "active" }]
      },
      { homeDir }
    )
    upsertLocalTeamMember(
      "beta-squad",
      { name: "w2", agentId: "w2", agentType: "general", status: "stopped" },
      { homeDir }
    )
    const cleanDelete = await runTool(deleteTool, { team_name: "beta-squad" })
    expect(cleanDelete.ok).toBe(true)
    expect(listLocalTeams({ homeDir })).toEqual([])
  })
})
