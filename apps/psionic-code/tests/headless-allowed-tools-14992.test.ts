import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  evaluatePermission,
  parsePermissionRuleSpec,
  type PermissionRule
} from "../src/chat/permissions.ts"
import {
  formatNonInteractiveApprovalDenial,
  suggestHeadlessAllowPattern
} from "../src/chat/sessionHooksBridge.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"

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

describe("Issue #14992 — Headless acceptEdits + --allowedTools shell execution & actionable denials", () => {
  it("matches case-insensitive tool names and colon command-prefix wildcards (Bash(node:*), bash(node *), Bash, bash)", () => {
    const specs = ["Bash(node:*)", "bash(node:*)", "Bash(node *)", "bash(node *)", "Bash", "bash"]
    for (const spec of specs) {
      const rule = parsePermissionRuleSpec(spec, "allow", "cli") as PermissionRule
      expect(rule).toBeDefined()
      const allowed = evaluatePermission({
        mode: "acceptEdits",
        toolName: "bash",
        isReadOnly: false,
        isFileEdit: false,
        rawArgs: JSON.stringify({ command: "node slugify.test.js" }),
        rules: [rule]
      })
      expect(allowed.behavior, `spec '${spec}' should allow 'node slugify.test.js'`).toBe("allow")
    }

    // Word-boundary safety: Bash(node:*) must NOT match unrelated commands like 'nodemon' or 'python3'
    const nodeRule = parsePermissionRuleSpec("Bash(node:*)", "allow", "cli") as PermissionRule
    const nodemonDecision = evaluatePermission({
      mode: "acceptEdits",
      toolName: "bash",
      isReadOnly: false,
      isFileEdit: false,
      rawArgs: JSON.stringify({ command: "nodemon server.js" }),
      rules: [nodeRule]
    })
    expect(nodemonDecision.behavior).toBe("ask")

    const pythonDecision = evaluatePermission({
      mode: "acceptEdits",
      toolName: "bash",
      isReadOnly: false,
      isFileEdit: false,
      rawArgs: JSON.stringify({ command: "python3 -c 'print(1)'" }),
      rules: [nodeRule]
    })
    expect(pythonDecision.behavior).toBe("ask")

    // Exact bare command 'node' also matches Bash(node:*)
    const bareNode = evaluatePermission({
      mode: "acceptEdits",
      toolName: "bash",
      isReadOnly: false,
      isFileEdit: false,
      rawArgs: JSON.stringify({ command: "node" }),
      rules: [nodeRule]
    })
    expect(bareNode.behavior).toBe("allow")
  })

  it("formats non-interactive denial messages naming the exact --allowedTools flag and permissions.allow setting", () => {
    expect(
      suggestHeadlessAllowPattern("bash", JSON.stringify({ command: "node slugify.test.js" }))
    ).toBe("Bash(node:*)")
    expect(
      suggestHeadlessAllowPattern("bash", JSON.stringify({ command: "NODE_ENV=test npm test" }))
    ).toBe("Bash(npm:*)")
    expect(suggestHeadlessAllowPattern("edit", JSON.stringify({ filePath: "a.js" }))).toBe("Edit")

    const msg = formatNonInteractiveApprovalDenial({
      toolName: "bash",
      summary: "node slugify.test.js",
      rawArgs: JSON.stringify({ command: "node slugify.test.js" }),
      reason: "Decision server unavailable; explicit user approval required (fail-closed fallback).",
      worktreeSafe: true
    })
    expect(msg).toContain("--allowedTools 'Bash(node:*)'")
    expect(msg).toContain("permissions.allow")
    expect(msg).toContain("--permission-prompt-tool")
  })

  it("allows matching bash command in headless acceptEdits + --allowedTools without --dangerously-skip-permissions, while blocking unallowed commands with actionable flag guidance", async () => {
    const projectDir = makeTempDir("psionic-14992-proj-")
    const homeDir = makeTempDir("psionic-14992-home-")
    fs.writeFileSync(
      path.join(projectDir, "slugify.test.js"),
      'console.log("SLUGIFY_TEST_OK_14992");\n',
      "utf8"
    )

    const runMockedBashPrompt = async (opts: {
      readonly command: string
      readonly allowedTools?: ReadonlyArray<string> | undefined
    }) => {
      let round = 0
      const observedToolResults: Array<string> = []
      const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const urlStr = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url
        if (urlStr.endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        for (const m of body.messages ?? []) {
          if (m.role === "tool" && typeof m.content === "string") {
            observedToolResults.push(m.content)
          }
        }
        round += 1
        const sse =
          round === 1
            ? [
                `data: ${JSON.stringify({
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: "call_bash_1",
                            type: "function",
                            function: {
                              name: "bash",
                              arguments: JSON.stringify({ command: opts.command })
                            }
                          }
                        ]
                      }
                    }
                  ]
                })}\n\n`,
                `data: ${JSON.stringify({
                  choices: [{ delta: {}, finish_reason: "tool_calls" }],
                  usage: { prompt_tokens: 50, completion_tokens: 15 }
                })}\n\n`,
                "data: [DONE]\n\n"
              ].join("")
            : [
                `data: ${JSON.stringify({
                  choices: [{ delta: { content: observedToolResults.at(-1) ?? "done" } }]
                })}\n\n`,
                `data: ${JSON.stringify({
                  choices: [{ delta: {}, finish_reason: "stop" }],
                  usage: { prompt_tokens: 70, completion_tokens: 10 }
                })}\n\n`,
                "data: [DONE]\n\n"
              ].join("")
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }) as typeof fetch

      const stdout: Array<string> = []
      const exitCode = await runHeadlessPrompt({
        prompt: `Run ${opts.command}`,
        cwd: projectDir,
        homeDir,
        permissionMode: "acceptEdits",
        ...(opts.allowedTools ? { allowedTools: opts.allowedTools } : {}),
        outputFormat: "json",
        standalone: true,
        baseUrl: "http://127.0.0.1:18093/v1",
        model: "local/pq4a",
        fetchImpl: mockFetch,
        noSessionPersistence: true,
        decisionSettings: { enabled: false },
        writeStdout: (s) => stdout.push(s),
        writeStderr: () => {}
      })
      return {
        exitCode,
        json: JSON.parse(stdout.join("")) as { readonly ok: boolean; readonly text: string },
        observedToolResults
      }
    }

    // 1. Matching command under acceptEdits + --allowedTools 'Bash(node:*)' EXECUTES without --dangerously-skip-permissions
    const allowedRun = await runMockedBashPrompt({
      command: "node slugify.test.js",
      allowedTools: ["Bash(node:*)"]
    })
    expect(allowedRun.exitCode).toBe(0)
    expect(allowedRun.json.ok).toBe(true)
    expect(allowedRun.observedToolResults.at(-1)).toContain("SLUGIFY_TEST_OK_14992")

    // 2. Unallowed command under acceptEdits + --allowedTools 'Bash(node:*)' remains safely blocked with actionable flag guidance
    const blockedRun = await runMockedBashPrompt({
      command: "python3 -c 'print(123)'",
      allowedTools: ["Bash(node:*)"]
    })
    expect(blockedRun.exitCode).toBe(0)
    const blockedToolResult = blockedRun.observedToolResults.at(-1) ?? ""
    expect(blockedToolResult).toContain("Blocked 'bash(")
    expect(blockedToolResult).toContain("--allowedTools 'Bash(python3:*)'")
    expect(blockedToolResult).toContain("permissions.allow")
  })
})
