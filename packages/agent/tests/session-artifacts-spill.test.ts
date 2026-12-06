// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 workspace exception #14321)
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  checkBroadOrTccScan,
  extractBackgroundOutputPathFromText,
  resetSpillSequenceCacheForTests,
  resolveSessionToolOutputsDir,
  sanitizeSpillToolSlug,
  spillOversizedToolOutput
} from "../src/index.ts"

describe("@openagentsinc/agent sequential tool-output spill filenames & background path extraction (#14375)", () => {
  const tempDirs: Array<string> = []

  const makeTempDir = (prefix: string): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    resetSpillSequenceCacheForTests()
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it("replaces 20-digit provider call IDs with short sequential out-NNNN[-tool].txt filenames", () => {
    const sessionsRoot = makeTempDir("oa-spill-seq-")
    const rawText = Array.from({ length: 400 }, (_, i) => `row-${i + 1}: ${"a".repeat(60)}`).join("\n")

    const first = spillOversizedToolOutput({
      sessionId: "ses_db65ba6b2ffejxCE4ySIIpB5kt",
      callId: "call_10390297284950717341",
      toolName: "shell",
      rawText,
      targetChars: 4_000,
      sessionsRoot
    })
    expect(path.basename(first.spillPath)).toBe("out-0001-shell.txt")
    expect(first.spillPath).not.toContain("10390297284950717341")
    expect(first.truncatedText).toContain(first.spillPath)
    expect(first.truncatedText).not.toContain("10390297284950717341")
    expect(fs.readFileSync(first.spillPath, "utf8")).toBe(rawText)

    const second = spillOversizedToolOutput({
      sessionId: "ses_db65ba6b2ffejxCE4ySIIpB5kt",
      callId: "call_10390297284950718782",
      toolName: "grep",
      rawText,
      targetChars: 4_000,
      sessionsRoot
    })
    expect(path.basename(second.spillPath)).toBe("out-0002-grep.txt")
    expect(second.spillPath).not.toContain("10390297284950718782")

    const thirdNoTool = spillOversizedToolOutput({
      sessionId: "ses_db65ba6b2ffejxCE4ySIIpB5kt",
      callId: "call_99887766554433221100",
      rawText,
      targetChars: 8_000,
      sessionsRoot
    })
    expect(path.basename(thirdNoTool.spillPath)).toBe("out-0003.txt")

    const fourthMcp = spillOversizedToolOutput({
      sessionId: "ses_db65ba6b2ffejxCE4ySIIpB5kt",
      callId: "toolu_01A09q90qw90lq917835lq9",
      toolName: "mcp.github.search_code_10390297284950717341",
      rawText,
      targetChars: 8_000,
      sessionsRoot
    })
    expect(path.basename(fourthMcp.spillPath)).toBe("out-0004-search-code.txt")
    expect(sanitizeSpillToolSlug("execute_batch")).toBe("execute-batch")
    expect(sanitizeSpillToolSlug(undefined)).toBe("")
  })

  it("increments monotonically across process restarts and ignores legacy 20-digit call_*.txt sequence numbers", () => {
    const sessionsRoot = makeTempDir("oa-spill-restart-")
    const sessionId = "ses_restart_test"
    const toolOutputsDir = resolveSessionToolOutputsDir(sessionId, sessionsRoot)
    fs.mkdirSync(toolOutputsDir, { recursive: true, mode: 0o700 })

    // Pre-populate prior-process sequential file + legacy 20-digit call_*.txt file
    fs.writeFileSync(path.join(toolOutputsDir, "out-0007-shell.txt"), "prior-output-7\n", "utf8")
    fs.writeFileSync(
      path.join(toolOutputsDir, "call_10390297284950717341.txt"),
      "legacy-call-id-output\n",
      "utf8"
    )

    resetSpillSequenceCacheForTests()

    const afterRestart = spillOversizedToolOutput({
      sessionId,
      callId: "call_10390297284950799999",
      toolName: "shell",
      rawText: "fresh-output-after-restart\n".repeat(200),
      targetChars: 2_000,
      sessionsRoot
    })
    expect(path.basename(afterRestart.spillPath)).toBe("out-0008-shell.txt")
    expect(fs.existsSync(path.join(toolOutputsDir, "out-0007-shell.txt"))).toBe(true)

    // Simulate a second cold process restart on the same directory
    resetSpillSequenceCacheForTests()
    const secondRestart = spillOversizedToolOutput({
      sessionId,
      callId: "call_20390297284950799999",
      toolName: "grep",
      rawText: "second-restart-output\n".repeat(200),
      targetChars: 2_000,
      sessionsRoot
    })
    expect(path.basename(secondRestart.spillPath)).toBe("out-0009-grep.txt")
  })

  it("enforces LRU quota eviction across sequential and legacy spill files without reusing evicted sequence numbers in-process", () => {
    const sessionsRoot = makeTempDir("oa-spill-lru-")
    const sessionA = "ses_lru_a"
    const sessionB = "ses_lru_b"
    const dirA = resolveSessionToolOutputsDir(sessionA, sessionsRoot)
    fs.mkdirSync(dirA, { recursive: true, mode: 0o700 })

    const legacyPath = path.join(dirA, "call_10390297284950717341.txt")
    fs.writeFileSync(legacyPath, "L".repeat(6_000), "utf8")
    const pastTs = (Date.now() - 60_000) / 1000
    fs.utimesSync(legacyPath, pastTs, pastTs)

    const maxQuotaBytes = 20_000
    const chunk8k = "X".repeat(8_000)

    const a1 = spillOversizedToolOutput({
      sessionId: sessionA,
      callId: "call_10000000000000000001",
      toolName: "shell",
      rawText: chunk8k,
      targetChars: 1_500,
      sessionsRoot,
      maxQuotaBytes,
      evictionHeadroomBytes: 2_000
    })
    expect(path.basename(a1.spillPath)).toBe("out-0001-shell.txt")

    const a2 = spillOversizedToolOutput({
      sessionId: sessionA,
      callId: "call_10000000000000000002",
      toolName: "shell",
      rawText: chunk8k,
      targetChars: 1_500,
      sessionsRoot,
      maxQuotaBytes,
      evictionHeadroomBytes: 2_000
    })
    expect(path.basename(a2.spillPath)).toBe("out-0002-shell.txt")
    expect(a2.totalDirectoryBytes).toBeLessThanOrEqual(maxQuotaBytes)
    expect(fs.existsSync(legacyPath)).toBe(false)

    // Evict a1 and a2 via cross-session spills in sessionB
    const b1 = spillOversizedToolOutput({
      sessionId: sessionB,
      callId: "call_20000000000000000001",
      toolName: "grep",
      rawText: "Y".repeat(9_000),
      targetChars: 1_500,
      sessionsRoot,
      maxQuotaBytes,
      evictionHeadroomBytes: 2_000
    })
    const b2 = spillOversizedToolOutput({
      sessionId: sessionB,
      callId: "call_20000000000000000002",
      toolName: "grep",
      rawText: "Z".repeat(9_000),
      targetChars: 1_500,
      sessionsRoot,
      maxQuotaBytes,
      evictionHeadroomBytes: 2_000
    })
    expect(path.basename(b1.spillPath)).toBe("out-0001-grep.txt")
    expect(path.basename(b2.spillPath)).toBe("out-0002-grep.txt")
    expect(fs.existsSync(a1.spillPath)).toBe(false)
    expect(fs.existsSync(a2.spillPath)).toBe(false)
    expect(fs.existsSync(b2.spillPath)).toBe(true)

    // Subsequent spill in sessionA must advance to out-0003-shell.txt rather than reusing evicted out-0001
    const a3 = spillOversizedToolOutput({
      sessionId: sessionA,
      callId: "call_10000000000000000003",
      toolName: "shell",
      rawText: "W".repeat(5_000),
      targetChars: 1_500,
      sessionsRoot,
      maxQuotaBytes,
      evictionHeadroomBytes: 2_000
    })
    expect(path.basename(a3.spillPath)).toBe("out-0003-shell.txt")
    expect(a3.totalDirectoryBytes).toBeLessThanOrEqual(maxQuotaBytes)
  })

  it("permits confined read/grep on current session out-NNNN*.txt while blocking writes and foreign sessions", () => {
    const fakeHome = "/Users/tester"
    const cwd = "/Users/tester/work/repo"
    const sessionsRoot = "/Users/tester/.openagents/sessions"
    const activeToolOutDir = resolveSessionToolOutputsDir("ses_active", sessionsRoot)
    const foreignToolOutDir = resolveSessionToolOutputsDir("ses_foreign", sessionsRoot)
    const activeSpill = path.join(activeToolOutDir, "out-0001-shell.txt")
    const foreignSpill = path.join(foreignToolOutDir, "out-0001-shell.txt")

    const opts = {
      confineCwd: true,
      allowedReadPrefixes: [activeToolOutDir],
      allowedWritePrefixes: [],
      readOnlyManagedPrefixes: [sessionsRoot]
    }

    expect(checkBroadOrTccScan("read", { path: activeSpill, offset: 1, limit: 80 }, cwd, fakeHome, opts)).toBeNull()
    expect(checkBroadOrTccScan("grep", { path: activeSpill, pattern: "ERROR" }, cwd, fakeHome, opts)).toBeNull()
    expect(checkBroadOrTccScan("write", { path: activeSpill, content: "tamper" }, cwd, fakeHome, opts)).toMatch(
      /read-only/
    )
    expect(checkBroadOrTccScan("read", { path: foreignSpill }, cwd, fakeHome, opts)).toMatch(/escapes confined workspace/)
  })

  it("extracts background streaming and spilled out-NNNN*.txt paths via extractBackgroundOutputPathFromText", () => {
    const sessionsRoot = makeTempDir("oa-bg-extract-")
    const rawBig = Array.from({ length: 300 }, (_, i) => `line-${i + 1}: ${"q".repeat(70)}`).join("\n")

    // 1. Standard OpenCode background shell output (including macOS Application Support space in path)
    const bgText = [
      "Command moved to the background (shell ID: sh_42).",
      "PID: 9876",
      "Output is streaming to: /Users/tester/Library/Application Support/opencode/shell/sh_42.txt",
      "",
      "The command did not finish within its timeout of 10 seconds."
    ].join("\n")
    expect(extractBackgroundOutputPathFromText(bgText)).toBe(
      "/Users/tester/Library/Application Support/opencode/shell/sh_42.txt"
    )

    // 2. Spilled standard (>6K targetChars) marker with out-0001-shell.txt
    const spilledStandard = spillOversizedToolOutput({
      sessionId: "ses_bg_1",
      callId: "call_10390297284950717341",
      toolName: "shell",
      rawText: rawBig,
      targetChars: 8_000,
      sessionsRoot
    })
    expect(extractBackgroundOutputPathFromText(spilledStandard.truncatedText)).toBe(spilledStandard.spillPath)

    // 3. Spilled compact (<=6K targetChars) marker with out-0002-shell.txt
    const spilledCompact = spillOversizedToolOutput({
      sessionId: "ses_bg_1",
      callId: "call_10390297284950718782",
      toolName: "shell",
      rawText: rawBig,
      targetChars: 4_000,
      sessionsRoot
    })
    expect(extractBackgroundOutputPathFromText(spilledCompact.truncatedText)).toBe(spilledCompact.spillPath)

    // 4. Non-trimmed full-save marker with out-0003-shell.txt
    const spilledFullSave = spillOversizedToolOutput({
      sessionId: "ses_bg_1",
      callId: "call_10390297284950719999",
      toolName: "shell",
      rawText: "short output\nline 2",
      targetChars: 8_000,
      sessionsRoot
    })
    expect(extractBackgroundOutputPathFromText(spilledFullSave.truncatedText)).toBe(spilledFullSave.spillPath)

    // 5. Empty when no path marker is present
    expect(extractBackgroundOutputPathFromText("plain stdout without markers")).toBe("")
  })
})
