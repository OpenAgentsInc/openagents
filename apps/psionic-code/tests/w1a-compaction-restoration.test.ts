import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { FileStateCache, computeFileContentHash } from "@openagentsinc/agent/tools/fileStateCache.ts"
import {
  DEFAULT_POST_COMPACTION_MAX_CHARS,
  buildPostCompactionRestoration,
  buildPostCompactionRestorationMessages,
  collectRecentFilesForRestoration,
  isCompactionImmuneMessage
} from "../src/chat/compaction.ts"
import type { ChatMessage } from "../src/chat/provider.ts"

const tempDirs: Array<string> = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1a-compact-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Wave 1A — Post-Compaction Working-State Restoration (R2-01 / S6-40)", () => {
  it("restores top-5 recently read files, active todos, active plan, invoked skills, and MCP instructions", () => {
    const recentFiles = Array.from({ length: 7 }, (_, i) => ({
      path: `src/file-${i + 1}.ts`,
      content: `export const fileNum = ${i + 1}\n// body for file ${i + 1}`,
      readAtMs: 1_000 + i * 100,
      lastOp: "read" as const
    }))

    const result = buildPostCompactionRestoration({
      mode: "auto",
      recentFiles,
      todos: [
        { id: "t1", content: "Wire failover options", status: "in_progress", priority: "high" },
        { id: "t2", content: "Add unit tests", status: "pending", priority: "medium" },
        { id: "t3", content: "Read specs", status: "completed" }
      ],
      plan: {
        path: "~/.openagents/psionic-code/plans/ses-1.md",
        content: "# Migration Plan\n1. Update provider.ts\n2. Verify tests",
        active: true,
        status: "approved"
      },
      invokedSkills: [
        {
          name: "effect-v4",
          skillPath: ".agents/skills/effect/SKILL.md",
          source: "project",
          content: "Use Effect.gen and Schema.Struct."
        }
      ],
      mcpInstructions: [
        { serverName: "github", instructions: "Use github_search for PR lookups." },
        { serverName: "github", instructions: "Duplicate server entry should be deduped." },
        { serverName: "postgres", instructions: "Read-only SQL queries only." }
      ]
    })

    expect(result.restoredFiles).toEqual([
      "src/file-7.ts",
      "src/file-6.ts",
      "src/file-5.ts",
      "src/file-4.ts",
      "src/file-3.ts"
    ])
    expect(result.restoredTodoCount).toBe(3)
    expect(result.restoredPlan).toBe(true)
    expect(result.restoredSkillCount).toBe(1)
    expect(result.restoredMcpServerCount).toBe(2)
    expect(result.skippedHeavyFiles).toBe(false)
    expect(result.messages).toHaveLength(2)

    const restorationMsg = result.messages[0]!
    expect(restorationMsg.role).toBe("user")
    expect(restorationMsg.content).toContain('<post_compaction_restoration mode="auto">')
    expect(restorationMsg.content).toContain("<restored_todos")
    expect(restorationMsg.content).toContain("Wire failover options")
    expect(restorationMsg.content).toContain("<restored_plan")
    expect(restorationMsg.content).toContain("# Migration Plan")
    expect(restorationMsg.content).toContain("<restored_mcp_instructions>")
    expect(restorationMsg.content).toContain('name="github"')
    expect(restorationMsg.content).toContain('name="postgres"')
    expect(restorationMsg.content).not.toContain("Duplicate server entry")
    expect(restorationMsg.content).toContain('<restored_files count="5">')
    expect(restorationMsg.content).not.toContain("src/file-1.ts")
    expect(restorationMsg.content).not.toContain("src/file-2.ts")

    const skillsMsg = result.messages[1]!
    expect(skillsMsg.role).toBe("user")
    expect(skillsMsg.content).toContain("<invoked_skills>")
    expect(skillsMsg.content).toContain("Use Effect.gen and Schema.Struct.")
    expect(isCompactionImmuneMessage(skillsMsg)).toBe(true)
  })

  it("enforces the 50K char/token cap across large restored files and working state", () => {
    const hugeFiles = Array.from({ length: 6 }, (_, i) => ({
      path: `src/huge-${i + 1}.ts`,
      content: `// file ${i + 1}\n` + "x".repeat(30_000),
      readAtMs: 10_000 + i
    }))

    const result = buildPostCompactionRestoration({
      mode: "manual",
      recentFiles: hugeFiles,
      plan: { content: "P".repeat(20_000), active: true },
      mcpInstructions: [{ serverName: "srv", instructions: "M".repeat(12_000) }],
      invokedSkills: [
        {
          name: "big-skill",
          skillPath: "/tmp/SKILL.md",
          source: "user",
          content: "S".repeat(25_000)
        }
      ]
    })

    // Wrapper tags add a small constant overhead; payload content stays tightly bounded near 50K chars
    expect(result.totalChars).toBeLessThanOrEqual(DEFAULT_POST_COMPACTION_MAX_CHARS + 500)
    expect(result.estimatedTokens).toBeLessThanOrEqual(50_000)
    expect(result.restoredFiles.length).toBeLessThanOrEqual(5)
    expect(result.restoredFiles.length).toBeGreaterThan(0)
  })

  it("deduplicates <invoked_skills> against existing compacted messages and omits inactive todos/plans", () => {
    const existing: ReadonlyArray<ChatMessage> = [
      {
        role: "user",
        content: "<invoked_skills>\n<skill name=\"already\" path=\"/p\" source=\"project\">ok</skill>\n</invoked_skills>"
      }
    ]

    const messages = buildPostCompactionRestorationMessages({
      mode: "manual",
      existingMessages: existing,
      todos: [
        { id: "done1", content: "Already finished", status: "completed" },
        { id: "cancel1", content: "Dropped task", status: "cancelled" }
      ],
      plan: { content: "# Old plan", active: false },
      invokedSkills: [
        { name: "already", skillPath: "/p", source: "project", content: "ok" }
      ]
    })

    expect(messages).toHaveLength(0)
  })

  it("skips heavy file re-reads on reactive overflow attempt >= 2 while retaining active todos and compact plan", () => {
    const files = [
      { path: "src/a.ts", content: "export const a = 1\n".repeat(100), readAtMs: 5_000 }
    ]

    const attempt1 = buildPostCompactionRestoration({
      mode: "reactive",
      overflowAttempt: 1,
      recentFiles: files,
      todos: [{ id: "t1", content: "Fix overflow", status: "in_progress" }],
      plan: { content: "Step 1: shrink context", active: true }
    })
    expect(attempt1.skippedHeavyFiles).toBe(false)
    expect(attempt1.restoredFiles).toEqual(["src/a.ts"])

    const attempt2 = buildPostCompactionRestoration({
      mode: "reactive",
      overflowAttempt: 2,
      recentFiles: files,
      todos: [{ id: "t1", content: "Fix overflow", status: "in_progress" }],
      plan: { content: "Step 1: shrink context\n" + "z".repeat(4_000), active: true },
      mcpInstructions: [{ serverName: "docs", instructions: "Search docs" }],
      invokedSkills: [{ name: "s", skillPath: "/s", source: "project", content: "skill body" }]
    })
    expect(attempt2.skippedHeavyFiles).toBe(true)
    expect(attempt2.restoredFiles).toEqual([])
    expect(attempt2.restoredTodoCount).toBe(1)
    expect(attempt2.restoredPlan).toBe(true)
    expect(attempt2.restoredMcpServerCount).toBe(1)
    expect(attempt2.restoredSkillCount).toBe(1)

    const attempt3 = buildPostCompactionRestoration({
      mode: "reactive",
      overflowAttempt: 3,
      recentFiles: files,
      todos: [{ id: "t1", content: "Fix overflow", status: "in_progress" }],
      mcpInstructions: [{ serverName: "docs", instructions: "Search docs" }],
      invokedSkills: [{ name: "s", skillPath: "/s", source: "project", content: "skill body" }]
    })
    expect(attempt3.skippedHeavyFiles).toBe(true)
    expect(attempt3.restoredSkillCount).toBe(0)
    expect(attempt3.restoredMcpServerCount).toBe(0)
    expect(attempt3.restoredTodoCount).toBe(1)
  })

  it("collectRecentFilesForRestoration reads MRU text files from FileStateCache and skips binary/missing files", () => {
    const dir = makeTempDir()
    const cache = new FileStateCache()

    const textA = path.join(dir, "a.ts")
    const textB = path.join(dir, "b.ts")
    const binFile = path.join(dir, "image.png")
    const missingFile = path.join(dir, "deleted.ts")

    fs.writeFileSync(textA, "export const a = 1\n", "utf8")
    fs.writeFileSync(textB, "export const b = 2\n", "utf8")
    fs.writeFileSync(binFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]))

    const statA = fs.statSync(textA)
    const statB = fs.statSync(textB)
    const statBin = fs.statSync(binFile)

    cache.recordRead({
      path: textA,
      mtimeMs: statA.mtimeMs,
      size: statA.size,
      offset: undefined,
      limit: undefined,
      isPartialView: false,
      contentHash: computeFileContentHash("export const a = 1\n"),
      byteLength: statA.size,
      readAtMs: 1_000
    })
    cache.recordRead({
      path: binFile,
      mtimeMs: statBin.mtimeMs,
      size: statBin.size,
      offset: undefined,
      limit: undefined,
      isPartialView: false,
      contentHash: computeFileContentHash(fs.readFileSync(binFile)),
      byteLength: statBin.size,
      readAtMs: 2_000
    })
    cache.recordRead({
      path: missingFile,
      mtimeMs: 100,
      size: 10,
      offset: undefined,
      limit: undefined,
      isPartialView: false,
      contentHash: "deadbeef",
      byteLength: 10,
      readAtMs: 3_000
    })
    cache.recordRead({
      path: textB,
      mtimeMs: statB.mtimeMs,
      size: statB.size,
      offset: undefined,
      limit: undefined,
      isPartialView: false,
      contentHash: computeFileContentHash("export const b = 2\n"),
      byteLength: statB.size,
      readAtMs: 4_000
    })

    const collected = collectRecentFilesForRestoration(cache, { cwd: dir, maxFiles: 5 })
    expect(collected.map((f) => f.path)).toEqual(["b.ts", "a.ts"])
    expect(collected[0]?.content).toContain("export const b = 2")
    expect(collected[1]?.content).toContain("export const a = 1")
  })
})
