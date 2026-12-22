import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { validateHooksInSettingsJson } from "../src/hooks/schema.ts"
import { runDoctorChecks } from "../src/modes/doctorCli.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"
import { computePairedWaldCi95 } from "../src/plugins/eval/waldCi.ts"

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

describe("Issue #15006 — Round-4 polish (malformed hooks, --permission-prompt-tool, Gym Wald CI)", () => {
  it("flags malformed settings hook entries missing nested hooks array or type, naming file and event", async () => {
    const tmp = makeTempDir("oa-15006-hooks-")
    const homeDir = path.join(tmp, "home")
    const cwd = path.join(tmp, "repo")
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(path.join(cwd, ".psionic"), { recursive: true })

    const settingsPath = path.join(cwd, ".psionic", "settings.json")
    const malformedJson = JSON.stringify({
      hooks: {
        SessionStart: [{ command: "echo hi" }],
        UnknownEvent: [{ matcher: "", hooks: [{ type: "command", command: "echo nope" }] }]
      }
    })
    fs.writeFileSync(settingsPath, malformedJson, "utf8")

    const directWarnings = validateHooksInSettingsJson(malformedJson, settingsPath)
    expect(directWarnings.length).toBe(2)
    expect(directWarnings[0]).toContain(settingsPath)
    expect(directWarnings[0]).toContain("SessionStart")
    expect(directWarnings[0]).toContain("will not execute")
    expect(directWarnings[1]).toContain(settingsPath)
    expect(directWarnings[1]).toContain("UnknownEvent")

    const report = await runDoctorChecks({
      cwd,
      homeDir,
      managedSettingsDir: path.join(tmp, "managed"),
      probeTimeoutMs: 50,
      execImpl: async () => ({ ok: true, stdout: "ok", stderr: "", code: 0 })
    })
    const settingsCheck = report.checks.find((c) => c.id === "settings-policy")
    expect(settingsCheck).toBeDefined()
    expect(settingsCheck!.status).toBe("warn")
    expect(settingsCheck!.detail).toContain(settingsPath)
    expect(settingsCheck!.detail).toContain("SessionStart")
    expect(settingsCheck!.detail).toContain("UnknownEvent")

    // Valid Claude-style nested hook form passes cleanly with zero warnings
    const validJson = JSON.stringify({
      hooks: {
        SessionStart: [{ matcher: "", hooks: [{ type: "command", command: "echo ok" }] }]
      }
    })
    expect(validateHooksInSettingsJson(validJson, settingsPath)).toEqual([])
  })

  it("fails fast before any model call when --permission-prompt-tool does not match a connected MCP tool", async () => {
    const tmp = makeTempDir("oa-15006-ppt-")
    const stdoutChunks: Array<string> = []
    const stderrChunks: Array<string> = []
    let chatTurnCalls = 0

    const exitCode = await runHeadlessPrompt({
      cwd: tmp,
      homeDir: tmp,
      standalone: true,
      bare: true,
      noSessionPersistence: true,
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a",
      prompt: "hello",
      outputFormat: "json",
      permissionPromptTool: "bogus_tool",
      writeStdout: (chunk) => stdoutChunks.push(chunk),
      writeStderr: (chunk) => stderrChunks.push(chunk),
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes("/chat/completions") || url.includes("/responses") || url.includes("/messages")) {
          chatTurnCalls += 1
          throw new Error("model turn should never be called when --permission-prompt-tool is unknown")
        }
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }) as unknown as typeof fetch
    })

    expect(exitCode).toBe(2)
    expect(chatTurnCalls).toBe(0)
    const parsed = JSON.parse(stdoutChunks.join("").trim()) as {
      readonly ok: boolean
      readonly exitCode: number
      readonly stopReason?: string
      readonly error?: string
    }
    expect(parsed.ok).toBe(false)
    expect(parsed.exitCode).toBe(2)
    expect(parsed.stopReason).toBe("invalid_permission_prompt_tool")
    expect(parsed.error).toContain("bogus_tool")
    expect(parsed.error).toContain("--permission-prompt-tool")
  })

  it("clamps paired Gym 95% Wald CI bounds strictly within [-1, 1] (and [0%, 100%] for full Reach lift)", () => {
    const allPositive = Array.from({ length: 8 }, (_, i) => ({
      caseId: `reach_${i}`,
      withoutScore: 0,
      withScore: 1
    }))
    const pos = computePairedWaldCi95(allPositive)
    expect(pos.wald.mean).toBe(1)
    expect(pos.wald.ci95Lower).toBeGreaterThan(0)
    expect(pos.wald.ci95Lower).toBeLessThanOrEqual(1)
    expect(pos.wald.ci95Upper).toBe(1)

    const allNegative = Array.from({ length: 8 }, (_, i) => ({
      caseId: `regress_${i}`,
      withoutScore: 1,
      withScore: 0
    }))
    const neg = computePairedWaldCi95(allNegative)
    expect(neg.wald.mean).toBe(-1)
    expect(neg.wald.ci95Lower).toBe(-1)
    expect(neg.wald.ci95Upper).toBeLessThan(0)
    expect(neg.wald.ci95Upper).toBeGreaterThanOrEqual(-1)
  })
})
