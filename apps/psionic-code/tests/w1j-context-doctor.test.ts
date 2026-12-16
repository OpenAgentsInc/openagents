import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  CONTEXT_CATEGORY_IDS,
  calculateContextBreakdown,
  formatContextBreakdownText
} from "../src/chat/contextBreakdown.ts"
import type { ChatMessage } from "../src/chat/provider.ts"
import {
  formatDoctorReport,
  runDoctorChecks,
  runDoctorCli,
  type DoctorExecImpl
} from "../src/modes/doctorCli.ts"

const tempDirs: Array<string> = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // ignore cleanup error
      }
    }
  }
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe("Wave 1J — `/context` Token-Budget Breakdown (`contextBreakdown.ts`)", () => {
  it("computes exact counts, percentages, and a 100-cell grid across all 9 canonical categories", () => {
    const messages: ReadonlyArray<ChatMessage> = [
      {
        role: "user",
        content: "Inspect src/app.ts and fix the bug.",
        images: [
          {
            mediaType: "image/png",
            dataBase64: "A".repeat(4_000),
            label: "screenshot.png"
          }
        ]
      },
      {
        role: "assistant",
        content: "Reading src/app.ts now.",
        reasoningContent: "Let me trace the state machine carefully. ".repeat(40),
        toolCalls: [{ id: "tc1", name: "read", arguments: '{"path":"src/app.ts"}' }]
      },
      {
        role: "tool",
        toolCallId: "tc1",
        toolName: "read",
        content: "export function main() { return 42 }\n".repeat(30)
      }
    ]

    const report = calculateContextBreakdown({
      contextWindowTokens: 100_000,
      model: "local/pq4a",
      provider: "psionic-pq4a",
      systemPrompt: "You are Psionic Code.".repeat(80),
      toolDefinitions: [
        { name: "read", tokens: 600 },
        { name: "bash", tokens: 1_200 }
      ],
      mcpTools: [
        { name: "mcp__github__search", serverName: "github", tokens: 2_500 }
      ],
      memoryInstructions: [
        { path: "AGENTS.md", scope: "workspace", tokens: 3_000 }
      ],
      skills: [
        { name: "verify", tokens: 800 }
      ],
      messages,
      attachments: [
        { label: "external-diff:src/app.ts", kind: "file_change", tokens: 400 }
      ],
      autocompactThresholdRatio: 0.85
    })

    expect(report.categories.map((c) => c.id)).toEqual([...CONTEXT_CATEGORY_IDS])
    expect(report.grid).toHaveLength(100)

    const cellSum = report.categories.reduce((acc, c) => acc + c.gridCells, 0)
    expect(cellSum).toBe(100)

    // Verify grid coordinates span 10x10 cleanly
    expect(report.grid[0]).toMatchObject({ index: 0, row: 0, col: 0 })
    expect(report.grid[99]).toMatchObject({ index: 99, row: 9, col: 9 })

    // Verify exact category token attribution
    const byId = new Map(report.categories.map((c) => [c.id, c]))
    expect(byId.get("tool_definitions")?.tokens).toBe(1_800)
    expect(byId.get("mcp_tools")?.tokens).toBe(2_500)
    expect(byId.get("memory_instructions")?.tokens).toBe(3_000)
    expect(byId.get("skills")?.tokens).toBe(800)
    expect(byId.get("messages")?.tokens).toBeGreaterThan(0)
    expect(byId.get("reasoning_attachments")?.tokens).toBeGreaterThan(1_600) // image + reasoning + attachment
    expect(byId.get("autocompact_buffer")?.tokens).toBe(15_000)
    expect(report.usedTokens + report.reservedBufferTokens + report.freeTokens).toBe(100_000)
    expect(report.overflowTokens).toBe(0)

    const formatted = formatContextBreakdownText(report)
    expect(formatted).toContain("Context Usage · local/pq4a")
    expect(formatted).toContain("System Prompt")
    expect(formatted).toContain("MCP Tools")
    expect(formatted).toContain("Autocompact Buffer")
    expect(formatted).toContain("AGENTS.md")
  })

  it("emits advisories for oversized MCP tools, oversized instructions, and context overflow", () => {
    const report = calculateContextBreakdown({
      contextWindowTokens: 32_000,
      mcpTools: 12_000,
      memoryInstructions: 11_000,
      messages: 15_000
    })

    expect(report.overflowTokens).toBeGreaterThan(0)
    expect(report.freeTokens).toBe(0)
    expect(report.grid).toHaveLength(100)
    expect(report.warnings.some((w) => w.includes("exceeds context window"))).toBe(true)
    expect(report.warnings.some((w) => w.includes("MCP tool definitions"))).toBe(true)
    expect(report.warnings.some((w) => w.includes("Instruction / memory files"))).toBe(true)
  })
})

describe("Wave 1J — `/doctor` Local-Psionic Health-Check Engine (`doctorCli.ts`)", () => {
  it("reports healthy local Psionic environment with zero cloud references", async () => {
    const homeDir = makeTempDir("psionic-w1j-home-")
    const cwd = makeTempDir("psionic-w1j-cwd-")
    const managedDir = makeTempDir("psionic-w1j-managed-")

    // Create executable local Psionic binaries + fake installed model pack
    const binDir = path.join(homeDir, ".openagents", "bin")
    fs.mkdirSync(binDir, { recursive: true })
    for (const binName of ["psionic-qwen4-serve", "psionic-inkling-serve", "psionic-decision-serve"]) {
      const binPath = path.join(binDir, binName)
      fs.writeFileSync(binPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
    }
    const qwenModelDir = path.join(homeDir, ".openagents", "models", "qwen4")
    fs.mkdirSync(qwenModelDir, { recursive: true })
    fs.writeFileSync(path.join(qwenModelDir, "Qwen3.5-35B-A3B-Q4_K_M.gguf"), "stub", "utf8")

    // Valid settings, keybindings, MCP config, plugin, and AGENTS.md
    const userConfigDir = path.join(homeDir, ".openagents", "psionic-code")
    fs.mkdirSync(userConfigDir, { recursive: true })
    fs.writeFileSync(path.join(userConfigDir, "settings.json"), JSON.stringify({ theme: "dark" }), "utf8")
    fs.writeFileSync(path.join(userConfigDir, "keybindings.json"), JSON.stringify({ bindings: [] }), "utf8")
    fs.writeFileSync(
      path.join(cwd, ".mcp.json"),
      JSON.stringify({ mcpServers: { localfs: { command: "echo", args: ["ok"] } } }),
      "utf8"
    )
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), "# Project Instructions\nKeep builds fast.\n", "utf8")
    fs.writeFileSync(path.join(managedDir, "managed-settings.json"), JSON.stringify({ version: 1 }), "utf8")

    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url === "http://127.0.0.1:8093/v1/models") {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url === "http://127.0.0.1:8094/health") {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      throw new Error("ECONNREFUSED")
    }

    const execImpl: DoctorExecImpl = async (cmd, args) => {
      if (cmd === "rg") return { ok: true, stdout: "ripgrep 14.1.0", stderr: "", code: 0 }
      if (cmd === "git" && args[0] === "--version") {
        return { ok: true, stdout: "git version 2.45.0", stderr: "", code: 0 }
      }
      if (cmd === "git" && args[0] === "rev-parse") {
        return { ok: true, stdout: "main", stderr: "", code: 0 }
      }
      return { ok: false, stdout: "", stderr: "unexpected", code: 1 }
    }

    const report = await runDoctorChecks({
      cwd,
      homeDir,
      managedSettingsDir: managedDir,
      env: { PATH: binDir, OA_PSIONIC_QWEN4_MODEL_PATH: path.join(qwenModelDir, "Qwen3.5-35B-A3B-Q4_K_M.gguf") },
      fetchImpl,
      execImpl
    })

    expect(report.ok).toBe(true)
    expect(report.counts.fail).toBe(0)
    expect(report.counts.total).toBe(10)

    const byId = new Map(report.checks.map((c) => [c.id, c]))
    expect(byId.get("psionic-ports")?.status).toBe("pass")
    expect(byId.get("decision-8b")?.status).toBe("pass")
    expect(byId.get("ripgrep")?.status).toBe("pass")
    expect(byId.get("git")?.status).toBe("pass")
    expect(byId.get("settings-policy")?.status).toBe("pass")
    expect(byId.get("keybindings")?.status).toBe("pass")
    expect(byId.get("mcp")?.status).toBe("pass")
    expect(byId.get("plugins")?.status).toBe("pass")
    expect(byId.get("instructions")?.status).toBe("pass")

    // Verify CLI runner & strict v0.2 zero-cloud / zero-Ollama purity
    let capturedStdout = ""
    const exitCode = await runDoctorCli({
      cwd,
      homeDir,
      managedSettingsDir: managedDir,
      env: { PATH: binDir },
      fetchImpl,
      execImpl,
      stdout: (text) => {
        capturedStdout = text
      }
    })
    expect(exitCode).toBe(0)
    expect(capturedStdout).toContain("Local Health Diagnostics (/doctor)")
    expect(capturedStdout).not.toMatch(/openagents\.com\/api|workos|11434|1234|anthropic\.com|openai\.com/i)

    // Verify JSON mode
    let jsonStdout = ""
    await runDoctorCli({
      cwd,
      homeDir,
      managedSettingsDir: managedDir,
      env: { PATH: binDir },
      fetchImpl,
      execImpl,
      json: true,
      stdout: (text) => {
        jsonStdout = text
      }
    })
    const parsedJson = JSON.parse(jsonStdout) as { readonly ok: boolean; readonly checks: ReadonlyArray<unknown> }
    expect(parsedJson.ok).toBe(true)
    expect(parsedJson.checks).toHaveLength(10)
  })

  it("flags invalid JSON configs, non-loopback Decision URL, missing ripgrep, invalid plugins, and oversized instructions", async () => {
    const homeDir = makeTempDir("psionic-w1j-bad-home-")
    const cwd = makeTempDir("psionic-w1j-bad-cwd-")
    const managedDir = makeTempDir("psionic-w1j-bad-managed-")

    const userConfigDir = path.join(homeDir, ".openagents", "psionic-code")
    fs.mkdirSync(userConfigDir, { recursive: true })
    fs.writeFileSync(path.join(userConfigDir, "settings.json"), "{ invalid json", "utf8")
    fs.writeFileSync(path.join(userConfigDir, "keybindings.json"), "{ invalid json", "utf8")
    fs.writeFileSync(path.join(cwd, ".mcp.json"), "{ invalid mcp", "utf8")

    // Invalid plugin manifest
    const badPluginDir = path.join(userConfigDir, "plugins", "broken-plugin")
    fs.mkdirSync(badPluginDir, { recursive: true })
    fs.writeFileSync(path.join(badPluginDir, "plugin.json"), "{ not json", "utf8")

    // Oversized AGENTS.md
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), "x".repeat(45_000), "utf8")

    const report = await runDoctorChecks({
      cwd,
      homeDir,
      managedSettingsDir: managedDir,
      env: {
        PATH: "",
        OA_PSIONIC_DECISION_URL: "https://remote.example.com/decision"
      },
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED")
      },
      execImpl: async () => ({ ok: false, stdout: "", stderr: "command not found", code: 127 })
    })

    expect(report.ok).toBe(false)
    const byId = new Map(report.checks.map((c) => [c.id, c]))
    expect(byId.get("psionic-ports")?.status).toBe("warn")
    expect(byId.get("decision-8b")?.status).toBe("fail")
    expect(byId.get("ripgrep")?.status).toBe("fail")
    expect(byId.get("git")?.status).toBe("fail")
    expect(byId.get("settings-policy")?.status).toBe("fail")
    expect(byId.get("keybindings")?.status).toBe("fail")
    expect(byId.get("mcp")?.status).toBe("fail")
    expect(byId.get("plugins")?.status).toBe("fail")
    expect(byId.get("instructions")?.status).toBe("warn")

    const formatted = formatDoctorReport(report)
    expect(formatted).toContain("Fix:")
    expect(formatted).toContain("failed")

    let cliOut = ""
    const code = await runDoctorCli({
      cwd,
      homeDir,
      managedSettingsDir: managedDir,
      env: { PATH: "", OA_PSIONIC_DECISION_URL: "https://remote.example.com/decision" },
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED")
      },
      execImpl: async () => ({ ok: false, stdout: "", stderr: "not found", code: 127 }),
      stdout: (t) => {
        cliOut = t
      }
    })
    expect(code).toBe(1)
    expect(cliOut).toContain("✕ [FAIL]")
  })
})
