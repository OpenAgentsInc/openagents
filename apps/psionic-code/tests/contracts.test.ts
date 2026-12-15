import { execFileSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import { runCli } from "../src/cli.ts"
import { BUILTIN_COMMANDS, parseSlashCommand } from "../src/contracts/command.ts"
import { AgentId, SessionId, TaskId, ToolCallId, TurnId } from "../src/contracts/ids.ts"
import { evaluatePermission, type PermissionRule } from "../src/contracts/permission.ts"
import { assembleToolPool, defineTool } from "../src/contracts/tool.ts"
import { PSIONIC_CODE_VERSION } from "../src/version.ts"

const here = path.dirname(fileURLToPath(import.meta.url))
const cliPath = path.resolve(here, "../src/cli.ts")

describe("Layer 0 — Branded IDs", () => {
  it("accepts non-empty IDs and rejects empty strings", () => {
    expect(Schema.decodeUnknownSync(SessionId)("ses_1")).toBe("ses_1")
    expect(Schema.decodeUnknownSync(TurnId)("turn_1")).toBe("turn_1")
    expect(Schema.decodeUnknownSync(AgentId)("agent_1")).toBe("agent_1")
    expect(Schema.decodeUnknownSync(ToolCallId)("call_1")).toBe("call_1")
    expect(Schema.decodeUnknownSync(TaskId)("task_1")).toBe("task_1")

    expect(() => Schema.decodeUnknownSync(SessionId)("")).toThrow()
  })
})

describe("Layer 1 — Tool Contract & Cache-Stable Pool", () => {
  it("applies fail-closed defaults via defineTool()", () => {
    const tool = defineTool({
      name: "Bash",
      description: "Run shell commands",
      inputSchema: Schema.Struct({ command: Schema.NonEmptyString }),
      execute: ({ command }) => Effect.succeed(command)
    })

    expect(tool.origin).toBe("builtin")
    expect(tool.isEnabled()).toBe(true)
    expect(tool.isConcurrencySafe({ command: "ls" })).toBe(false)
    expect(tool.isReadOnly({ command: "ls" })).toBe(false)
    expect(tool.isDestructive({ command: "rm -rf /" })).toBe(false)
    expect(tool.backgrounding).toBe("never")
    expect(tool.remoteExecution).toBe(false)
    expect(tool.userFacingName()).toBe("Bash")
  })

  it("sorts built-in and dynamic MCP tools in separate cache-stable partitions", () => {
    const make = (name: string, origin: "builtin" | "mcp" | "plugin", enabled = true) =>
      defineTool({
        name,
        origin,
        description: name,
        inputSchema: Schema.Struct({}),
        isEnabled: () => enabled,
        execute: () => Effect.void
      })

    const pool = assembleToolPool(
      [
        make("mcp__alpha__query", "mcp"),
        make("Write", "builtin"),
        make("Bash", "builtin"),
        make("Read", "builtin"),
        make("mcp__zeta__ping", "mcp"),
        make("DisabledTool", "builtin", false),
        make("DeniedTool", "builtin")
      ],
      new Set(["DeniedTool"])
    )

    expect(pool.map((t) => t.name)).toEqual([
      "Bash",
      "Read",
      "Write",
      "mcp__alpha__query",
      "mcp__zeta__ping"
    ])
  })
})

describe("Layer 1 — Slash Commands", () => {
  it("parses slash commands and ignores plain prompts", () => {
    expect(parseSlashCommand("/compact focus on tests")).toEqual({
      name: "compact",
      args: "focus on tests"
    })
    expect(parseSlashCommand("  /usage  ")).toEqual({ name: "usage", args: "" })
    expect(parseSlashCommand("hello world")).toBeUndefined()
    expect(parseSlashCommand("/")).toBeUndefined()
    expect(BUILTIN_COMMANDS.some((c) => c.name === "model")).toBe(true)
    expect(BUILTIN_COMMANDS.some((c) => c.name === "harness")).toBe(true)
  })
})

describe("Layer 4 — Bypass-Immune Permission Evaluation", () => {
  it("never allows bypassPermissions to override an explicit deny or ask rule", () => {
    const denyRule: PermissionRule = {
      toolName: "Bash",
      behavior: "deny",
      source: "policy"
    }
    const denied = evaluatePermission({
      toolName: "Bash",
      isReadOnly: false,
      isFileEdit: false,
      mode: "bypassPermissions",
      rules: [denyRule]
    })
    expect(denied.behavior).toBe("deny")
    expect(denied.reason._tag).toBe("Rule")

    const askRule: PermissionRule = {
      toolName: "mcp__prod__*",
      behavior: "ask",
      source: "projectSettings"
    }
    const asked = evaluatePermission({
      toolName: "mcp__prod__deploy",
      isReadOnly: false,
      isFileEdit: false,
      mode: "bypassPermissions",
      rules: [askRule]
    })
    expect(asked.behavior).toBe("ask")
    expect(asked.reason._tag).toBe("Rule")
  })

  it("enforces mode policies for plan, acceptEdits, and manual", () => {
    expect(
      evaluatePermission({
        toolName: "Edit",
        isReadOnly: false,
        isFileEdit: true,
        mode: "plan",
        rules: []
      }).behavior
    ).toBe("deny")

    expect(
      evaluatePermission({
        toolName: "Edit",
        isReadOnly: false,
        isFileEdit: true,
        mode: "acceptEdits",
        rules: []
      }).behavior
    ).toBe("allow")

    expect(
      evaluatePermission({
        toolName: "Bash",
        isReadOnly: false,
        isFileEdit: false,
        mode: "manual",
        rules: []
      }).behavior
    ).toBe("ask")
  })
})

describe("Layer 8 — CLI Cold-Start Fast Paths", () => {
  it("handles --version and --help directly and via real Node execution", () => {
    const v = runCli(["--version"])
    expect(v.exitCode).toBe(0)
    expect(v.stdout).toContain(PSIONIC_CODE_VERSION)

    const vPassthrough = runCli(["--", "--version"])
    expect(vPassthrough.exitCode).toBe(0)
    expect(vPassthrough.stdout).toContain(PSIONIC_CODE_VERSION)

    const h = runCli(["--help"])
    expect(h.exitCode).toBe(0)
    expect(h.stdout).toContain("psionic-code")

    const realStdout = execFileSync(
      process.execPath,
      ["--experimental-strip-types", cliPath, "--version"],
      { encoding: "utf8" }
    )
    expect(realStdout.trim()).toBe(`${PSIONIC_CODE_VERSION} (Psionic Code)`)
  })
})
