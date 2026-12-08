import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"
import { ShellOutputWatchdog } from "../src/sandbox/shellOutputWatchdog.ts"

describe("ShellOutputWatchdog non-fatal structured logging (#14542)", () => {
  it("structured-logs callback errors instead of silently swallowing them when OA_DEBUG_ERRORS=1", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-watchdog-nonfatal-"))
    const outFile = path.join(tmpDir, "run.out")
    fs.writeFileSync(outFile, "x".repeat(8192), "utf8")

    const prevDebug = process.env["OA_DEBUG_ERRORS"]
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {})
    process.env["OA_DEBUG_ERRORS"] = "1"
    try {
      const watchdog = new ShellOutputWatchdog({
        maxOutputBytes: 4096,
        shellOutputDirs: [tmpDir],
        onCapExceeded: () => {
          throw new Error("callback-explosion")
        }
      })
      watchdog.scanOnce()
      watchdog.dispose()

      const truncated = fs.readFileSync(outFile, "utf8")
      expect(truncated).toContain("ShellOutputWatchdog: output capped")
      const messages = debugSpy.mock.calls.map((args) => String(args[0] ?? ""))
      expect(
        messages.some((m) =>
          m.includes("[agent/shell-watchdog] non-fatal error (on-cap-exceeded-callback): callback-explosion")
        )
      ).toBe(true)
    } finally {
      debugSpy.mockRestore()
      if (prevDebug === undefined) delete process.env["OA_DEBUG_ERRORS"]
      else process.env["OA_DEBUG_ERRORS"] = prevDebug
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
