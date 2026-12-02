import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  DynamicToolRegistry,
  FileOperationLockManager,
  OPENAGENTS_DYNAMIC_NAMESPACE,
  PROGRAMMATIC_BATCH_MAX_TIMEOUT_MS,
  PROGRAMMATIC_BATCH_TOOL_NAME,
  TIER1_STATIC_CORE_TOOLS,
  checkBroadOrTccScan,
  createEmptyFaithCheckReceipts,
  evaluateFaithCheckReply,
  resolveOaWorkerHarnessConfig,
  stripOpenCodeCodeModeSection
} from "@openagentsinc/agent"
import { describe, expect, it } from "vitest"

describe("Tier-2 programmatic batch tool & codemode security parity (#14268)", () => {
  it("keeps execute strictly out of Tier 1 and gates openagents.execute_batch behind programmaticBatchTool", () => {
    expect(TIER1_STATIC_CORE_TOOLS.has("execute")).toBe(false)
    expect(TIER1_STATIC_CORE_TOOLS.has(PROGRAMMATIC_BATCH_TOOL_NAME)).toBe(false)

    const defaultCfg = resolveOaWorkerHarnessConfig(undefined, {})
    expect(defaultCfg.programmaticBatchTool).toBe(false)

    const optInCfg = resolveOaWorkerHarnessConfig(undefined, { OA_PROGRAMMATIC_BATCH_TOOL: "1" })
    expect(optInCfg.programmaticBatchTool).toBe(true)

    const mockTools = [
      {
        id: "execute",
        name: "execute",
        description: "OpenCode codemode runner",
        input: {} as any,
        execute: (() => {}) as any
      },
      {
        id: "read",
        name: "read",
        description: "Read file",
        input: {} as any,
        execute: (() => {}) as any
      }
    ]

    const regDisabled = new DynamicToolRegistry()
    regDisabled.syncOpenCodeTools(mockTools, { allowProgrammaticBatchTool: false })
    expect(regDisabled.lookup({ namespace: OPENAGENTS_DYNAMIC_NAMESPACE })).not.toContain(
      PROGRAMMATIC_BATCH_TOOL_NAME
    )

    const regEnabled = new DynamicToolRegistry()
    regEnabled.syncOpenCodeTools(mockTools, { allowProgrammaticBatchTool: true })
    const overview = regEnabled.lookup({
      namespace: OPENAGENTS_DYNAMIC_NAMESPACE,
      toolName: PROGRAMMATIC_BATCH_TOOL_NAME
    })
    expect(overview).toContain(PROGRAMMATIC_BATCH_TOOL_NAME)
    expect(overview).toContain("USE ONLY WHEN:")
    expect(overview).toContain("NEVER USE FOR:")
    expect(overview).toContain("120s")

    const resolved = regEnabled.resolveCall({
      namespace: OPENAGENTS_DYNAMIC_NAMESPACE,
      toolName: PROGRAMMATIC_BATCH_TOOL_NAME,
      arguments: { code: "return 42", timeout: 999_999 }
    })
    expect(resolved.ok).toBe(true)
    if (resolved.ok) {
      expect(resolved.entry.targetId).toBe("execute")
      expect(PROGRAMMATIC_BATCH_MAX_TIMEOUT_MS).toBe(120_000)
    }

    // System prompt keeps OpenCode's verbose `# Code Mode` block stripped (0 Tier-1 overhead)
    const systemBlocks = [
      {
        type: "text" as const,
        text: "Header\n\n# Code Mode\nUse execute for everything\n\n# Next Section\nKeep this"
      }
    ]
    stripOpenCodeCodeModeSection(systemBlocks)
    expect(systemBlocks[0]!.text).not.toContain("# Code Mode")
    expect(systemBlocks[0]!.text).toContain("Header")
  })

  it("enforces TCC/CWD confinement, FIFO file locks, and FaithCheck receipt invalidation for codemode inner calls", async () => {
    const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "oa-batch-sec-"))
    try {
      // 1. TCC / CWD confinement blocks escape attempts regardless of codemode origin
      const tccRefusal = checkBroadOrTccScan(
        "read",
        { path: path.join(os.homedir(), "Library", "Keychains", "login.keychain-db") },
        tmpWorkspace,
        os.homedir(),
        { confineCwd: true }
      )
      expect(tccRefusal).not.toBeNull()

      const escapeRefusal = checkBroadOrTccScan(
        "read",
        { path: "/etc/passwd" },
        tmpWorkspace,
        os.homedir(),
        { confineCwd: true }
      )
      expect(escapeRefusal).not.toBeNull()

      // 2. FIFO FileOperationLockManager serializes concurrent inner writes to the same path
      const lockMgr = new FileOperationLockManager()
      const targetPath = path.join(tmpWorkspace, "shared.ts")
      const order: Array<string> = []
      const release1 = await lockMgr.acquireFileLock(targetPath)
      order.push("start-1")
      const secondPromise = lockMgr.acquireFileLock(targetPath).then((release2) => {
        order.push("start-2")
        release2()
      })
      await new Promise((r) => setTimeout(r, 15))
      order.push("end-1")
      release1()
      await secondPromise
      expect(order).toEqual(["start-1", "end-1", "start-2"])

      // 3. FaithCheck catches unverified completion claims after inner edits
      const receipts = createEmptyFaithCheckReceipts()
      receipts.hasEdited = true
      const verdict = evaluateFaithCheckReply(
        "I edited shared.ts and all tests pass.",
        receipts
      )
      expect(verdict).not.toBeNull()
    } finally {
      fs.rmSync(tmpWorkspace, { recursive: true, force: true })
    }
  })
})
