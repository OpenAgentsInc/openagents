import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import type { CustomAgentProfile } from "../src/agents/customProfiles.ts"
import { ChatTurnEvent, type AvailableModelOption, type ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  createSessionTranscript,
  listSavedSessions,
  loadSavedSession,
  loadSessionTranscript
} from "../src/chat/transcript.ts"
import { makeTaskId } from "../src/contracts/ids.ts"
import type { HookDefinition, HookEventPayload } from "../src/hooks/index.ts"
import type { McpManager } from "../src/mcp/client.ts"

type MockMcpServerSnapshot = ReturnType<McpManager["listServers"]>[number]
import {
  clearActiveCliSettingsContext,
  setActiveCliSettingsContext
} from "../src/runtime/settingsCascade.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const real = fs.realpathSync.native(raw)
  tempDirs.push(real)
  return real
}

afterEach(() => {
  clearActiveCliSettingsContext()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

const TEST_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:18093/v1",
  model: "local/pq4a"
}

function makeSseResponse(lines: ReadonlyArray<string>): Response {
  return new Response(`${lines.join("\n\n")}\n\n`, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  })
}

function makeToolCallRoundSse(
  calls: ReadonlyArray<{ readonly id: string; readonly name: string; readonly arguments: string }>,
  text = "",
  includeUsage = true
): Response {
  return makeSseResponse([
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            ...(text.length > 0 ? { content: text } : {}),
            tool_calls: calls.map((c, index) => ({
              index,
              id: c.id,
              type: "function",
              function: { name: c.name, arguments: c.arguments }
            }))
          },
          finish_reason: "tool_calls"
        }
      ],
      ...(includeUsage
        ? { usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 } }
        : {})
    })}`,
    "data: [DONE]"
  ])
}

function makeFinalTextSse(text: string, promptTokens = 140, completionTokens = 18): Response {
  return makeSseResponse([
    `data: ${JSON.stringify({
      choices: [{ delta: { content: text }, finish_reason: "stop" }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens
      }
    })}`,
    "data: [DONE]"
  ])
}

describe("RC-09 ChatSession Hub Integration", () => {
  describe("RC-B01: Deferred built-in tool surface (0 MCP servers) & call_dynamic_tool inner unwrapping", () => {
    it("attaches get_dynamic_tools + call_dynamic_tool with 0 MCP servers, populates <dynamic_tool_catalog>, and keeps KV-prefix wireTools identical across turns", async () => {
      const cwd = makeTempDir("rc09-b01-surface-")
      const homeDir = makeTempDir("rc09-b01-home-")
      const seenToolsPerCall: Array<ReadonlyArray<string>> = []
      const seenSystemPrompts: Array<string> = []

      let round = 0
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
          readonly tools?: ReadonlyArray<{ readonly function: { readonly name: string } }>
        }
        seenToolsPerCall.push((body.tools ?? []).map((t) => t.function.name))
        seenSystemPrompts.push(
          body.messages?.find((m) => m.role === "system")?.content ?? ""
        )
        round += 1
        if (round === 1) {
          return makeToolCallRoundSse([
            {
              id: "call_get_dyn",
              name: "get_dynamic_tools",
              arguments: JSON.stringify({ query: "select:ask_user_question,notebook_read,enter_plan_mode" })
            }
          ])
        }
        if (round === 2) {
          return makeToolCallRoundSse([
            {
              id: "call_ask_user",
              name: "call_dynamic_tool",
              arguments: JSON.stringify({
                name: "ask_user_question",
                arguments: {
                  questions: [
                    {
                      question: "Which target format?",
                      header: "Format",
                      options: [
                        { label: "JSON", description: "Structured JSON" },
                        { label: "YAML", description: "Readable YAML" }
                      ]
                    }
                  ]
                }
              })
            }
          ])
        }
        return makeFinalTextSse("Done.")
      }

      const session = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        {
          homeDir,
          persistGoal: false,
          decisionSettings: { enabled: false },
          onAskUserQuestion: async () => ({
            status: "submitted",
            answers: { "Which target format?": "JSON" },
            details: [
              {
                question: "Which target format?",
                header: "Format",
                selectedLabels: ["JSON"],
                value: "JSON"
              }
            ]
          })
        }
      )

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Ask me which format to use", { fetchImpl }))
      )
      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Follow-up turn", { fetchImpl }))
      )

      expect(seenToolsPerCall.length).toBe(4)
      expect(seenToolsPerCall[0]).toContain("get_dynamic_tools")
      expect(seenToolsPerCall[0]).toContain("call_dynamic_tool")
      // 100% KV-prefix wire tool byte stability across rounds and turns
      expect(seenToolsPerCall[1]).toEqual(seenToolsPerCall[0])
      expect(seenToolsPerCall[2]).toEqual(seenToolsPerCall[0])
      expect(seenToolsPerCall[3]).toEqual(seenToolsPerCall[0])

      // <dynamic_tool_catalog> includes deferred built-ins even with 0 MCP servers
      const sysPrompt = seenSystemPrompts[0] ?? ""
      expect(sysPrompt).toContain("<dynamic_tool_catalog>")
      expect(sysPrompt).toContain("- ask_user_question:")
      expect(sysPrompt).toContain("- enter_plan_mode:")
      expect(sysPrompt).toContain("- exit_plan_mode:")
      expect(sysPrompt).toContain("- enter_worktree:")
      expect(sysPrompt).toContain("- lsp:")
      expect(sysPrompt).toContain("- notebook_read:")
      expect(sysPrompt).toContain("- notebook_edit:")
      expect(sysPrompt).toContain("- task_output:")
      expect(sysPrompt).toContain("- task_create:")
      expect(sysPrompt).toContain("- workflow:")
      expect(sysPrompt).toContain("- cron_create:")
      expect(sysPrompt).toContain("- config:")

      const toolMessages = session.getHistory().filter((m) => m.role === "tool")
      expect(toolMessages.some((m) => m.content.includes("JSON"))).toBe(true)
    })

    it("unwraps call_dynamic_tool for rewind snapshots, todowrite, paths: skills, passive LSP diagnostics, skill hooks, and notebook_read/read_pdf spill exemption", async () => {
      const cwd = makeTempDir("rc09-b01-unwrap-")
      const homeDir = makeTempDir("rc09-b01-unwrap-home-")
      const spillDir = makeTempDir("rc09-b01-spill-")

      // Create a path-scoped skill and target TypeScript + notebook files
      const skillDir = path.join(cwd, ".openagents", "skills", "ts-style")
      fs.mkdirSync(skillDir, { recursive: true })
      fs.writeFileSync(
        path.join(skillDir, "SKILL.md"),
        [
          "---",
          "name: ts-style",
          "description: TypeScript style guide",
          'paths: ["src/**/*.ts"]',
          "---",
          "SENTINEL_PATH_SKILL_BODY"
        ].join("\n"),
        "utf8"
      )
      fs.mkdirSync(path.join(cwd, "src"), { recursive: true })
      const tsFile = path.join(cwd, "src", "demo.ts")
      fs.writeFileSync(tsFile, "export const alpha = 1\n", "utf8")

      const bigText = "LINE_DATA_".repeat(900) // > 4,500 chars inline spill threshold
      const nbFile = path.join(cwd, "analysis.ipynb")
      fs.writeFileSync(
        nbFile,
        JSON.stringify(
          {
            nbformat: 4,
            nbformat_minor: 5,
            metadata: {},
            cells: [
              {
                id: "cell-0",
                cell_type: "markdown",
                metadata: {},
                source: [bigText]
              }
            ]
          },
          null,
          2
        ),
        "utf8"
      )

      let passiveDiagCalled = false
      const session = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        {
          homeDir,
          spillBaseTmpDir: spillDir,
          persistGoal: false,
          decisionSettings: { enabled: false }
        }
      )

      // Register a lightweight external LSP backend for `.ts` so passive `<lsp_diagnostics>` fires deterministically
      session.getLspBridge().registerExternalBackend({
        id: "mock-ts-lsp",
        extensions: [".ts"],
        supportsFile: (filePath) => filePath.endsWith(".ts"),
        diagnostics: () =>
          Effect.sync(() => {
            passiveDiagCalled = true
            return {
              diagnostics: [
                {
                  file: tsFile,
                  line: 1,
                  col: 14,
                  character: 14,
                  severity: "error" as const,
                  code: "TS0001",
                  message: "MOCK_PASSIVE_LSP_DIAG",
                  source: "mock-ts"
                }
              ],
              totalCount: 1,
              truncated: false
            }
          }),
        definition: () => Effect.succeed({ definitions: [] }),
        references: () => Effect.succeed({ references: [], totalCount: 0, truncated: false }),
        symbols: () => Effect.succeed({ symbols: [] }),
        dispose: () => {}
      })

      // Also attach a custom deferred read/edit MCP-like alias or invoke built-in tools via call_dynamic_tool
      // Note: in non-local endpoint `todowrite` is deferred; let's also register `read`/`edit` in dynamicTools or test `notebook_read`, `notebook_edit`, `skill`, and `todowrite`!
      // Wait: `resolvePermissionTarget` falls back to `toolMap` so `call_dynamic_tool` can also unwrap `read` and `edit` directly!
      let callRound = 0
      const fetchImpl: typeof fetch = async (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/workspace-context")) {
          return new Response('{"ok":true}', { status: 200 })
        }
        callRound += 1
        if (callRound === 1) {
          return makeToolCallRoundSse([
            {
              id: "c_read",
              name: "call_dynamic_tool",
              arguments: JSON.stringify({
                name: "read",
                arguments: { filePath: "src/demo.ts" }
              })
            },
            {
              id: "c_nb_read",
              name: "call_dynamic_tool",
              arguments: JSON.stringify({
                name: "notebook_read",
                arguments: { notebook_path: "analysis.ipynb" }
              })
            },
            {
              id: "c_skill",
              name: "call_dynamic_tool",
              arguments: JSON.stringify({
                name: "skill",
                arguments: { skill: "ts-style" }
              })
            },
            {
              id: "c_todo",
              name: "call_dynamic_tool",
              arguments: JSON.stringify({
                name: "todowrite",
                arguments: {
                  todos: [
                    {
                      id: "t1",
                      content: "Verify unwrapped dynamic tools",
                      status: "in_progress",
                      priority: "high"
                    }
                  ]
                }
              })
            }
          ])
        }
        if (callRound === 2) {
          return makeToolCallRoundSse([
            {
              id: "c_edit",
              name: "call_dynamic_tool",
              arguments: JSON.stringify({
                name: "edit",
                arguments: {
                  filePath: "src/demo.ts",
                  oldString: "export const alpha = 1",
                  newString: "export const alpha = 2"
                }
              })
            },
            {
              id: "c_nb_edit",
              name: "call_dynamic_tool",
              arguments: JSON.stringify({
                name: "notebook_edit",
                arguments: {
                  notebook_path: "analysis.ipynb",
                  cell_id: "cell-0",
                  edit_mode: "replace",
                  cell_type: "markdown",
                  new_source: "# Updated Notebook"
                }
              })
            }
          ])
        }
        return makeFinalTextSse("All unwrapped.")
      }

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Run unwrapped dynamic tools", { fetchImpl }))
      )

      // 1. `read` via `call_dynamic_tool` populated `fileStateCache` + activated `paths:` skill
      expect(session.getFileStateCache().get(tsFile)).toBeDefined()
      expect(session.getActivatedPathSkills()).toContain("ts-style")
      expect(session.getInvokedSkills().some((s) => s.name === "ts-style")).toBe(true)

      // 2. `notebook_read` via `call_dynamic_tool` was exempted from `<persisted-output>` spilling
      const nbToolMsg = session
        .getHistory()
        .find((m) => m.role === "tool" && m.toolCallId === "c_nb_read")
      expect(nbToolMsg?.content).toContain("LINE_DATA_")
      expect(nbToolMsg?.content).not.toContain("<persisted-output")

      // 3. `todowrite` via `call_dynamic_tool` updated TodoStore
      expect(session.getTodoStore().list().length).toBe(1)

      // 4. `edit` via `call_dynamic_tool` ran passive `<lsp_diagnostics>`
      expect(passiveDiagCalled).toBe(true)
      const editToolMsg = session
        .getHistory()
        .find((m) => m.role === "tool" && m.toolCallId === "c_edit")
      expect(editToolMsg?.content).toContain("MOCK_PASSIVE_LSP_DIAG")

      // 5. Pre-edit `/rewind` snapshots captured BOTH `src/demo.ts` and `analysis.ipynb` via `call_dynamic_tool`!
      expect(fs.readFileSync(tsFile, "utf8")).toContain("alpha = 2")
      expect(fs.readFileSync(nbFile, "utf8")).toContain("# Updated Notebook")
      const rewindRes = session.rewind({ mode: "code-only" })
      expect(rewindRes.ok).toBe(true)
      expect(fs.readFileSync(tsFile, "utf8")).toBe("export const alpha = 1\n")
      expect(fs.readFileSync(nbFile, "utf8")).toContain("LINE_DATA_")
    })
  })

  describe("RC-B04 & Cross-Hub Methods: settingsCascade.permissionRules, --bare, --agent, --add-dir, removePermissionRule, removeDirectory, reloadCustomAgentProfiles", () => {
    it("enforces settingsCascade.permissionRules (--disallowedTools), skips raw disk settings under --bare, and supports removePermissionRule", async () => {
      const cwd = makeTempDir("rc09-b04-perm-")
      const homeDir = makeTempDir("rc09-b04-home-")

      // Write a user disk allow rule for `bash` that MUST be skipped when `--bare` is true
      const userSettingsDir = path.join(homeDir, ".openagents", "psionic-code")
      fs.mkdirSync(userSettingsDir, { recursive: true })
      fs.writeFileSync(
        path.join(userSettingsDir, "settings.json"),
        JSON.stringify({
          permissions: {
            allow: ["bash"],
            deny: ["webfetch"]
          }
        }),
        "utf8"
      )

      setActiveCliSettingsContext({
        bare: true,
        cliFlags: {
          disallowedTools: ["write"]
        }
      })

      let round = 0
      const fetchImpl: typeof fetch = async () => {
        round += 1
        if (round === 1) {
          // Hallucinated call to blanket-denied `write` MUST return explicit permission-rule denial, NOT "Unknown tool"!
          return makeToolCallRoundSse([
            {
              id: "call_denied_write",
              name: "write",
              arguments: JSON.stringify({ filePath: "blocked.txt", content: "nope" })
            }
          ])
        }
        return makeFinalTextSse("Handled denial.")
      }

      const session = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        {
          homeDir,
          bare: true,
          permissionMode: "dontAsk",
          persistGoal: false,
          decisionSettings: { enabled: false }
        }
      )

      // Pre-filtered out of `this.tools`
      expect(session.getTools().map((t) => t.name)).not.toContain("write")
      // Because `--bare` is active, raw disk `webfetch` deny and `bash` allow were NOT loaded!
      expect(session.getTools().map((t) => t.name)).toContain("webfetch")
      expect(
        session.evaluateToolPermission("bash", {
          isReadOnly: false,
          rawArgs: JSON.stringify({ command: "echo test" }),
          parsedInput: { command: "echo test" }
        }).behavior
      ).toBe("deny") // dontAsk mode without user disk allow rule

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Try writing", { fetchImpl }))
      )
      const writeResultMsg = session
        .getHistory()
        .find((m) => m.role === "tool" && m.toolCallId === "call_denied_write")
      expect(writeResultMsg?.content).toContain("deny rule")
      expect(writeResultMsg?.content).not.toContain("Unknown tool")

      // Cross-hub `removePermissionRule` removes the rule and rebuilds `this.tools`
      const removed = session.removePermissionRule({
        toolName: "write",
        behavior: "deny",
        pattern: undefined
      })
      expect(removed).toBe(true)
      expect(session.getTools().map((t) => t.name)).toContain("write")
      expect(
        session.removePermissionRule({
          toolName: "write",
          behavior: "deny",
          pattern: undefined
        })
      ).toBe(false)
    })

    it("honors active --agent profile model + tool policy and reloadCustomAgentProfiles()", async () => {
      const cwd = makeTempDir("rc09-b04-agent-")
      const homeDir = makeTempDir("rc09-b04-agent-home-")
      const agentsDir = path.join(cwd, ".openagents", "agents")
      fs.mkdirSync(agentsDir, { recursive: true })
      fs.writeFileSync(
        path.join(agentsDir, "auditor.md"),
        [
          "---",
          "name: auditor",
          "description: Read-only security auditor",
          "model: local/custom-auditor",
          "tools: [read, grep, glob]",
          "disallowed-tools: [bash]",
          "---",
          "Audit carefully."
        ].join("\n"),
        "utf8"
      )

      const catalog: ReadonlyArray<AvailableModelOption> = [
        {
          id: "local/pq4a",
          label: "PQ4A",
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:18093/v1",
          status: "live"
        },
        {
          id: "local/custom-auditor",
          label: "Auditor Model",
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:18099/v1",
          status: "live"
        }
      ]

      const session = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        catalog,
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        {
          homeDir,
          activeAgent: "auditor",
          trustedWorkspace: true,
          persistGoal: false,
          decisionSettings: { enabled: false }
        }
      )

      // Selected matching catalog endpoint because `explicitModel` was not set
      expect(session.getEndpoint().model).toBe("local/custom-auditor")
      expect(session.getEndpoint().baseUrl).toBe("http://127.0.0.1:18099/v1")
      expect(session.getTools().map((t) => t.name).sort()).toEqual(["glob", "grep", "read"])
      expect(
        session.evaluateToolPermission("bash", {
          isReadOnly: false,
          rawArgs: JSON.stringify({ command: "ls" })
        }).behavior
      ).toBe("deny")

      // Add a second profile on disk and verify `reloadCustomAgentProfiles()` picks it up
      fs.writeFileSync(
        path.join(agentsDir, "reviewer.md"),
        ["---", "name: reviewer", "description: Reviewer", "---", "Review code."].join("\n"),
        "utf8"
      )
      const reloaded: ReadonlyArray<CustomAgentProfile> = session.reloadCustomAgentProfiles()
      expect(reloaded.map((p) => p.name)).toContain("reviewer")
    })

    it("wires additionalDirs (--add-dir / addDirectory / removeDirectory) into workspace tools, notebook tools, and evaluateToolPermission", async () => {
      const cwd = makeTempDir("rc09-b04-main-")
      const extraDir = makeTempDir("rc09-b04-extra-")
      const homeDir = makeTempDir("rc09-b04-dir-home-")

      const extraFile = path.join(extraDir, "shared.txt")
      fs.writeFileSync(extraFile, "SHARED_OK\n", "utf8")
      const extraNb = path.join(extraDir, "shared.ipynb")
      fs.writeFileSync(
        extraNb,
        JSON.stringify({
          nbformat: 4,
          nbformat_minor: 5,
          metadata: {},
          cells: [{ id: "c1", cell_type: "code", metadata: {}, source: ["x = 42"], outputs: [] }]
        }),
        "utf8"
      )

      const prevConfine = process.env["OA_AGENT_CONFINE_CWD"]
      process.env["OA_AGENT_CONFINE_CWD"] = "1"
      try {
        const session = new ChatSession(
          TEST_ENDPOINT,
          undefined,
          [],
          "local",
          undefined,
          undefined,
          cwd,
          undefined,
          {
            homeDir,
            additionalDirs: [extraDir],
            permissionMode: "acceptEdits",
            persistGoal: false,
            decisionSettings: { enabled: false }
          }
        )

        // `acceptEdits` allows edits inside `additionalDirs` without prompting!
        const permInsideExtra = session.evaluateToolPermission("edit", {
          isReadOnly: false,
          rawArgs: JSON.stringify({
            path: extraFile,
            oldString: "SHARED_OK",
            newString: "SHARED_UPDATED"
          })
        })
        expect(permInsideExtra.behavior).toBe("allow")

        let round = 0
        const fetchImpl: typeof fetch = async () => {
          round += 1
          if (round === 1) {
            return makeToolCallRoundSse([
              {
                id: "read_extra",
                name: "read",
                arguments: JSON.stringify({ filePath: extraFile })
              },
              {
                id: "nb_extra",
                name: "call_dynamic_tool",
                arguments: JSON.stringify({
                  name: "notebook_read",
                  arguments: { notebook_path: extraNb }
                })
              }
            ])
          }
          return makeFinalTextSse("Read extra dir.")
        }

        await Effect.runPromise(
          Stream.runDrain(session.streamTurn("Read files in extra dir", { fetchImpl }))
        )
        const readOut = session
          .getHistory()
          .find((m) => m.role === "tool" && m.toolCallId === "read_extra")
        const nbOut = session
          .getHistory()
          .find((m) => m.role === "tool" && m.toolCallId === "nb_extra")
        expect(readOut?.content).toContain("SHARED_OK")
        expect(nbOut?.content).toContain("x = 42")

        // `removeDirectory` revokes access to `extraDir`
        expect(session.removeDirectory(extraDir)).toBe(true)
        expect(session.getAdditionalDirs()).not.toContain(extraDir)
        const permAfterRemove = session.evaluateToolPermission("edit", {
          isReadOnly: false,
          rawArgs: JSON.stringify({
            path: extraFile,
            oldString: "SHARED_OK",
            newString: "NOPE"
          })
        })
        expect(permAfterRemove.behavior).toBe("ask")
      } finally {
        if (prevConfine === undefined) {
          delete process.env["OA_AGENT_CONFINE_CWD"]
        } else {
          process.env["OA_AGENT_CONFINE_CWD"] = prevConfine
        }
      }
    })
  })

  describe("RC-B05: speculativeCompaction & runMidTurnCompaction restoration + commitAbortedTurns default & JSONL sync", () => {
    it("runs PreCompact/PostCompact, restores files/todos/plan/skills/MCP instructions, clears microCompactState, and records transcript compaction on speculativeCompaction cutover", async () => {
      const cwd = makeTempDir("rc09-b05-spec-")
      const homeDir = makeTempDir("rc09-b05-spec-home-")
      const sampleFile = path.join(cwd, "restored.ts")
      fs.writeFileSync(sampleFile, "export const KEEP_ME = 777\n", "utf8")

      const transcript = createSessionTranscript({
        cwd,
        homeDir,
        endpoint: TEST_ENDPOINT,
        sessionId: "rc09-spec-session"
      })

      const seenHookEvents: Array<string> = []
      let blockNextPreCompact = true
      const hooks: ReadonlyArray<HookDefinition> = [
        {
          event: "PreCompact",
          type: "command",
          name: "pre-compact-gate",
          command: "true"
        }
      ]

      const fakeMcpManager = {
        listServers: (): ReadonlyArray<MockMcpServerSnapshot> => [
          {
            spec: { name: "docs-srv", transport: "stdio", command: "echo" },
            status: "connected",
            tools: [],
            resources: [],
            prompts: [],
            instructions: "MCP_SERVER_RESTORE_NOTE"
          } as unknown as MockMcpServerSnapshot
        ]
      } as unknown as McpManager

      const session = new ChatSession(
        TEST_ENDPOINT,
        "Compact test system prompt.",
        [],
        "local",
        undefined,
        [],
        cwd,
        transcript,
        {
          homeDir,
          persistGoal: false,
          mcpManager: fakeMcpManager,
          contextWindowTokens: 1_200,
          hooks,
          loadSettingsHooks: false,
          decisionSettings: { enabled: false },
          speculativeCompaction: {
            enabled: true,
            startRatio: 0.2,
            persistRatio: 0.45,
            minGrowthTokensAfterCompaction: 10,
            summarizeAsync: async () => "SPECULATIVE_CHECKPOINT_SUMMARY"
          }
        }
      )

      // Intercept dispatch on hookRunner to deterministically test PreCompact deny then allow + PostCompact
      const origDispatch = session.getHookRunner().dispatch.bind(session.getHookRunner())
      session.getHookRunner().dispatch = (payload: HookEventPayload, overrides) => {
        seenHookEvents.push(payload.event)
        if (payload.event === "PreCompact" && blockNextPreCompact) {
          blockNextPreCompact = false
          return Effect.succeed({
            matchedCount: 1,
            results: [],
            composed: {
              decision: "deny" as const,
              reason: "Hold cutover once",
              continue: false,
              blockingErrors: ["Hold cutover once"]
            }
          })
        }
        return origDispatch(payload, overrides)
      }

      // Populate fileStateCache, TodoStore, PlanStore, and invokedSkills
      const stat = fs.statSync(sampleFile)
      const sampleText = "export const KEEP_ME = 777\n"
      session.getFileStateCache().recordRead({
        path: sampleFile,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        offset: undefined,
        limit: undefined,
        isPartialView: false,
        contentHash: crypto.createHash("sha256").update(sampleText, "utf8").digest("hex"),
        byteLength: Buffer.byteLength(sampleText, "utf8")
      })
      session.getTodoStore().replaceAll([
        {
          id: makeTaskId("todo-1"),
          content: "MUST_KEEP_TODO",
          status: "in_progress",
          priority: "high"
        }
      ])
      session.getPlanStore().enterPlanMode({ title: "Spec Plan" })
      session.getPlanStore().writePlan("PLAN_STEP_ALPHA")
      session.recordInvokedSkill(
        {
          name: "alpha-skill",
          description: "Alpha",
          skillPath: path.join(cwd, "SKILL.md"),
          sourceDir: cwd,
          scope: "workspace"
        },
        "INVOKED_SKILL_ALPHA",
        "tool"
      )

      const fetchImpl: typeof fetch = async () => makeFinalTextSse("Acknowledged.")

      // Turn 1: crosses startRatio (0.2) and kicks off background speculative summary
      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Turn1 ".repeat(140), { fetchImpl }))
      )
      await session.waitForSpeculativeCompaction()

      // Turn 2: crosses persistRatio (0.45), hits PreCompact deny -> cutover skipped!
      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Turn2 ".repeat(180), { fetchImpl }))
      )
      expect(seenHookEvents).toContain("PreCompact")
      expect(seenHookEvents).not.toContain("PostCompact")

      // Turn 3 kicks off fresh speculative snapshot for the grown history; wait for it, then Turn 4 commits cutover!
      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Turn3 ".repeat(40), { fetchImpl }))
      )
      await session.waitForSpeculativeCompaction()
      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Turn4 ".repeat(40), { fetchImpl }))
      )

      expect(seenHookEvents).toContain("PostCompact")
      const joinedHistory = session
        .getHistory()
        .map((m) => m.content)
        .join("\n")
      expect(joinedHistory).toContain("SPECULATIVE_CHECKPOINT_SUMMARY")
      expect(joinedHistory).toContain("KEEP_ME = 777")
      expect(joinedHistory).toContain("MUST_KEEP_TODO")
      expect(joinedHistory).toContain("PLAN_STEP_ALPHA")
      expect(joinedHistory).toContain("INVOKED_SKILL_ALPHA")
      expect(joinedHistory).toContain("MCP_SERVER_RESTORE_NOTE")

      transcript?.flushSync()
      const loaded = loadSessionTranscript("rc09-spec-session", { cwd, homeDir })
      expect((loaded?.compactionBoundaries?.length ?? 0)).toBeGreaterThanOrEqual(1)
    })

    it("restores lightweight todos + plan + invoked_skills during runMidTurnCompaction", async () => {
      const cwd = makeTempDir("rc09-b05-midturn-")
      const homeDir = makeTempDir("rc09-b05-midturn-home-")

      const noisyTool: WorkspaceTool = {
        name: "noisy_dump",
        description: "Dump verbose text",
        origin: "builtin",
        parameters: { type: "object", properties: {}, required: [] },
        readOnly: true,
        concurrencySafe: true,
        destructive: false,
        isEnabled: () => true,
        isReadOnly: () => true,
        isConcurrencySafe: () => true,
        isDestructive: () => false,
        summarizeArgs: () => "",
        executeRaw: () =>
          Effect.succeed({
            ok: true,
            preview: "noisy",
            content: "NOISY_CHUNK_".repeat(350)
          })
      }

      const session = new ChatSession(
        TEST_ENDPOINT,
        "Short system prompt.",
        [],
        "local",
        undefined,
        [noisyTool],
        cwd,
        undefined,
        {
          homeDir,
          toolSurfaceMode: "all",
          persistGoal: false,
          decisionSettings: { enabled: false },
          midTurnCompaction: {
            enabled: true,
            softBudgetTokens: 600,
            highWaterRatio: 0.5,
            keepRecentRounds: 1,
            cooldownRounds: 1
          }
        }
      )

      session.getTodoStore().replaceAll([
        {
          id: makeTaskId("mt-1"),
          content: "MID_TURN_TODO_SURVIVES",
          status: "in_progress",
          priority: "high"
        }
      ])
      session.getPlanStore().enterPlanMode({ title: "MidTurn Plan" })
      session.getPlanStore().writePlan("MID_TURN_PLAN_SURVIVES")
      session.recordInvokedSkill(
        {
          name: "mid-skill",
          description: "Mid skill",
          skillPath: path.join(cwd, "SKILL.md"),
          sourceDir: cwd,
          scope: "workspace"
        },
        "MID_TURN_SKILL_SURVIVES",
        "tool"
      )

      let seenRound3WireBody = ""
      let round = 0
      const fetchImpl: typeof fetch = async (_url, init) => {
        round += 1
        if (round === 1) {
          return makeToolCallRoundSse(
            [{ id: "n1", name: "noisy_dump", arguments: "{}" }],
            "",
            false
          )
        }
        if (round === 2) {
          return makeToolCallRoundSse(
            [{ id: "n2", name: "noisy_dump", arguments: "{}" }],
            "",
            false
          )
        }
        seenRound3WireBody = String(init?.body ?? "")
        return makeFinalTextSse("Finished after mid-turn compaction.")
      }

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Run noisy rounds", { fetchImpl }))
      )

      expect(seenRound3WireBody).toContain("MID_TURN_TODO_SURVIVES")
      expect(seenRound3WireBody).toContain("MID_TURN_PLAN_SURVIVES")
      expect(seenRound3WireBody).toContain("MID_TURN_SKILL_SURVIVES")
    })

    it("defaults commitAbortedTurns to true (syncing synthetic tool_results to JSONL with zero export duplication), ignores pre-TTFT aborts, and honors commitAbortedTurns: false", async () => {
      const cwd = makeTempDir("rc09-b05-abort-")
      const homeDir = makeTempDir("rc09-b05-abort-home-")

      const slowTool: WorkspaceTool = {
        name: "hang_tool",
        description: "Waits for abort",
        origin: "builtin",
        parameters: { type: "object", properties: {}, required: [] },
        readOnly: true,
        concurrencySafe: true,
        destructive: false,
        isEnabled: () => true,
        isReadOnly: () => true,
        isConcurrencySafe: () => true,
        isDestructive: () => false,
        summarizeArgs: () => "",
        executeRaw: (_raw, ctx) =>
          Effect.promise(async () => {
            await new Promise<void>((resolve) => {
              if (ctx.signal?.aborted) {
                resolve()
                return
              }
              ctx.signal?.addEventListener("abort", () => resolve(), { once: true })
            })
            return { ok: false, preview: "aborted", content: "aborted" }
          })
      }

      const transcript = createSessionTranscript({
        cwd,
        homeDir,
        endpoint: TEST_ENDPOINT,
        sessionId: "rc09-abort-sync"
      })
      const session = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        [slowTool],
        cwd,
        transcript,
        {
          homeDir,
          toolSurfaceMode: "all",
          persistGoal: false,
          decisionSettings: { enabled: false }
        }
      )

      // 1. Pre-TTFT abort (0 assistant tokens, 0 tool calls) commits NOTHING bogus!
      const preTtftAc = new AbortController()
      preTtftAc.abort()
      const preTtftFetch: typeof fetch = async () => {
        throw new DOMException("Aborted", "AbortError")
      }
      await expect(
        Effect.runPromise(
          Stream.runDrain(
            session.streamTurn("Should not commit pre-TTFT", {
              fetchImpl: preTtftFetch,
              signal: preTtftAc.signal
            })
          )
        )
      ).rejects.toThrow()
      expect(session.getHistory().length).toBe(0)

      // 2. Mid-stream tool_use abort commits partial turn + synthetic tool_result to BOTH history & disk JSONL
      const midAc = new AbortController()
      const makeAbortedDanglingToolFetch = (ac: AbortController): typeof fetch =>
        async (_url, init) => {
          if (init?.signal?.aborted) {
            throw new DOMException("The operation was aborted.", "AbortError")
          }
          const encoder = new TextEncoder()
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              const firstChunk = {
                choices: [
                  {
                    delta: {
                      content: "Starting slow check.",
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_hang_1",
                          type: "function",
                          function: { name: "hang_tool", arguments: "{}" }
                        }
                      ]
                    }
                  }
                ]
              }
              const secondToolTrigger = {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 1,
                          id: "call_hang_2",
                          type: "function",
                          function: { name: "hang_tool", arguments: "{}" }
                        }
                      ]
                    }
                  }
                ]
              }
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(firstChunk)}\n\n`))
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(secondToolTrigger)}\n\n`))
              init?.signal?.addEventListener(
                "abort",
                () => {
                  try {
                    controller.error(new DOMException("Aborted", "AbortError"))
                  } catch {
                    // ignore
                  }
                },
                { once: true }
              )
              setTimeout(() => ac.abort(), 15)
            }
          })
          return new Response(stream, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" }
          })
        }

      await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn("Run slow check", {
            fetchImpl: makeAbortedDanglingToolFetch(midAc),
            signal: midAc.signal
          })
        )
      ).catch(() => undefined)

      expect(session.getHistory().length).toBe(3)
      expect(session.getHistory()[2]?.role).toBe("tool")
      expect(session.getHistory()[2]?.content).toContain(
        "[Request interrupted by user for tool use]"
      )
      // Zero duplication in getExportHistory()
      expect(session.getExportHistory().length).toBe(session.getHistory().length)

      // Reload from disk JSONL and verify 100% parity with in-memory history
      const reloaded = loadSavedSession("rc09-abort-sync", { cwd, homeDir })
      expect(reloaded?.history.length).toBe(3)
      expect(reloaded?.history[2]?.role).toBe("tool")
      expect(reloaded?.history[2]?.content).toContain(
        "[Request interrupted by user for tool use]"
      )

      // 3. Explicit `commitAbortedTurns: false` opt-out leaves `getHistory()` empty
      const optOutSession = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        [slowTool],
        cwd,
        undefined,
        {
          homeDir,
          commitAbortedTurns: false,
          toolSurfaceMode: "all",
          persistGoal: false,
          decisionSettings: { enabled: false }
        }
      )
      const optOutAc = new AbortController()
      await Effect.runPromise(
        Stream.runCollect(
          optOutSession.streamTurn("Opt-out abort", {
            fetchImpl: makeAbortedDanglingToolFetch(optOutAc),
            signal: optOutAc.signal
          })
        )
      ).catch(() => undefined)
      expect(optOutSession.getHistory().length).toBe(0)
      expect(optOutSession.getExportHistory().length).toBeGreaterThanOrEqual(3)
    })
  })

  describe("RC-B08: Structured approval feedback preserved into child subagent", () => {
    it("forwards StructuredToolApprovalDecision (feedback & updatedInput) into child subagent tool execution", async () => {
      const cwd = makeTempDir("rc09-b08-subagent-")
      const homeDir = makeTempDir("rc09-b08-subagent-home-")
      const targetPath = path.join(cwd, "from-subagent.txt")

      let parentRound = 0
      let childRound = 0
      let childSawFeedback = false
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
          readonly tools?: ReadonlyArray<{ readonly function: { readonly name: string } }>
        }
        const hasAgentTool = (body.tools ?? []).some((t) => t.function.name === "agent")
        if (hasAgentTool) {
          parentRound += 1
          if (parentRound === 1) {
            return makeToolCallRoundSse([
              {
                id: "call_sub_1",
                name: "agent",
                arguments: JSON.stringify({
                  description: "write file worker",
                  prompt: "Write greeting file",
                  subagent_type: "general"
                })
              }
            ])
          }
          return makeFinalTextSse("Subagent completed.")
        }

        childRound += 1
        if (childRound === 1) {
          return makeToolCallRoundSse([
            {
              id: "child_write_1",
              name: "write",
              arguments: JSON.stringify({
                filePath: "from-subagent.txt",
                content: "ORIGINAL_CONTENT"
              })
            }
          ])
        }
        const toolResultsText = (body.messages ?? [])
          .filter((m) => m.role === "tool")
          .map((m) => m.content)
          .join("\n")
        if (toolResultsText.includes("KEEP_HEADER_COMMENT")) {
          childSawFeedback = true
        }
        return makeFinalTextSse("Child finished.")
      }

      const session = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        {
          homeDir,
          permissionMode: "ask",
          persistGoal: false,
          decisionSettings: { enabled: false }
        }
      )

      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("Delegate file creation", {
            fetchImpl,
            onApprovalRequest: async (req) => {
              if (req.toolName === "write") {
                return {
                  kind: "allow",
                  feedback: "KEEP_HEADER_COMMENT",
                  updatedInput: {
                    filePath: "from-subagent.txt",
                    content: "AMENDED_BY_STRUCTURED_APPROVAL\n"
                  }
                }
              }
              return { kind: "allow" }
            }
          })
        )
      )

      expect(fs.readFileSync(targetPath, "utf8")).toBe("AMENDED_BY_STRUCTURED_APPROVAL\n")
      expect(childSawFeedback).toBe(true)
    })
  })

  describe("RC-B13, RC-B14, RC-B15, Inline Diff startLine/overwrite & Session Rename Persistence", () => {
    it("loads enterprisePolicy from managedSettingsPath before permission rules (RC-B14), honors cascaded enableLocalLlmMemory, and omits synthetic_output unless jsonSchema is set (RC-B15)", () => {
      const cwd = makeTempDir("rc09-b14-policy-")
      const homeDir = makeTempDir("rc09-b14-home-")
      const managedPath = path.join(homeDir, "managed-settings.json")
      fs.writeFileSync(
        managedPath,
        JSON.stringify({
          enableLocalLlmMemory: true,
          managedPolicy: {
            allowManagedPermissionRulesOnly: true,
            permissions: {
              deny: ["bash"]
            }
          }
        }),
        "utf8"
      )

      // Session without jsonSchema: NO `synthetic_output` tool!
      const sessionNoSchema = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        {
          homeDir,
          managedSettingsPath: managedPath,
          permissionRules: [{ toolName: "bash", behavior: "allow", source: "userSettings" }],
          persistGoal: false,
          decisionSettings: { enabled: false }
        }
      )

      expect(sessionNoSchema.getEnterprisePolicy()?.allowManagedPermissionRulesOnly).toBe(true)
      expect(
        sessionNoSchema.evaluateToolPermission("bash", {
          isReadOnly: false,
          rawArgs: JSON.stringify({ command: "pwd" })
        }).behavior
      ).toBe("deny")
      expect(sessionNoSchema.getSyntheticOutputTool()).toBeUndefined()
      expect(sessionNoSchema.getTools().map((t) => t.name)).not.toContain("synthetic_output")

      // Session WITH jsonSchema: `synthetic_output` IS attached!
      const sessionWithSchema = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        cwd,
        undefined,
        {
          homeDir,
          jsonSchema: {
            type: "object",
            properties: { answer: { type: "string" } },
            required: ["answer"]
          },
          persistGoal: false,
          decisionSettings: { enabled: false }
        }
      )
      expect(sessionWithSchema.getSyntheticOutputTool()).toBeDefined()
      expect(sessionWithSchema.getTools().map((t) => t.name)).toContain("synthetic_output")
    })

    it("wires webfetch extractWithPrompt with clean fallback (RC-B15), plugin resolvedLspServers, worktree sessionBashCwd + lspBridge rebind, and lifecycle hooks (RC-B13)", async () => {
      const repoDir = makeTempDir("rc09-b13-repo-")
      const homeDir = makeTempDir("rc09-b13-home-")
      const worktreesBaseDir = makeTempDir("rc09-b13-wt-")

      // Initialize real temporary git repo + AGENTS.md + plugin with `${CLAUDE_PLUGIN_ROOT}` LSP server
      execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" })
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir })
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir })
      fs.writeFileSync(path.join(repoDir, "AGENTS.md"), "# Repo Rules\nStay clean.\n", "utf8")
      fs.writeFileSync(
        path.join(repoDir, "app.ts"),
        ["const line1 = 1", "const line2 = 2", "const target = 'before'", "const line4 = 4", ""].join(
          "\n"
        ),
        "utf8"
      )
      execFileSync("git", ["add", "."], { cwd: repoDir })
      execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" })

      const pluginRootsDir = makeTempDir("rc09-plugins-root-")
      const pluginDir = path.join(pluginRootsDir, "demo-lsp-plugin")
      fs.mkdirSync(path.join(pluginDir, "bin"), { recursive: true })
      const lspBin = path.join(pluginDir, "bin", "custom-lsp")
      fs.writeFileSync(lspBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      fs.writeFileSync(
        path.join(pluginDir, "plugin.json"),
        JSON.stringify({
          name: "demo-lsp-plugin",
          version: "1.0.0",
          description: "Plugin with relative LSP path resolved via resolvedLspServers",
          lspServers: [
            {
              id: "demo",
              command: "./bin/custom-lsp",
              args: ["--stdio"],
              extensions: [".demo"]
            }
          ]
        }),
        "utf8"
      )

      const capturedEvents: Array<HookEventPayload> = []
      const session = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        repoDir,
        undefined,
        {
          homeDir,
          worktreesBaseDir,
          pluginDirs: [pluginRootsDir],
          trustedWorkspace: true,
          persistGoal: false,
          decisionSettings: { enabled: false },
          hookLookupImpl: async () => [{ address: "93.184.216.34", family: 4 }],
          hooks: [
            { event: "InstructionsLoaded", type: "command", command: "true" },
            { event: "WorktreeCreate", type: "command", command: "true" },
            { event: "WorktreeRemove", type: "command", command: "true" },
            { event: "CwdChanged", type: "command", command: "true" },
            { event: "TaskCreated", type: "command", command: "true" },
            { event: "TaskCompleted", type: "command", command: "true" },
            { event: "FileChanged", type: "command", command: "true" },
            {
              event: "PostToolUse",
              type: "command",
              async: true,
              name: "bg-post-tool",
              command: 'printf \'{"additionalContext":"ASYNC_HOOK_DRAINED_NOTE"}\''
            }
          ],
          loadSettingsHooks: false
        }
      )

      // Spy on hookRunner.dispatch while preserving real execution for async hook registry
      const origDispatch = session.getHookRunner().dispatch.bind(session.getHookRunner())
      session.getHookRunner().dispatch = (payload, overrides) => {
        capturedEvents.push(payload)
        return origDispatch(payload, overrides)
      }

      // HookRunner received agentTools (`this.baseTools`)
      expect(session.getHookRunner().getAgentTools().length).toBeGreaterThan(0)

      // Plugin `resolvedLspServers` expanded `${CLAUDE_PLUGIN_ROOT}` rather than raw `${CLAUDE_PLUGIN_ROOT}`
      const extBackends = session.getLspBridge().getExternalBackends()
      expect(extBackends.length).toBe(1)
      expect(extBackends[0]?.command?.[0]).toBe(lspBin)

      // TaskDagStore emits TaskCreated & TaskCompleted
      const createdTask = await session.getTaskDagStore().create({ subject: "Wire hub callbacks" })
      await session.getTaskDagStore().update({ taskId: createdTask.id, status: "completed" })
      await session.flushPendingHooks()
      expect(capturedEvents.some((e) => e.event === "TaskCreated")).toBe(true)
      expect(capturedEvents.some((e) => e.event === "TaskCompleted")).toBe(true)

      // Drive a multi-round turn testing:
      // 1) `webfetch` with `prompt` calling `extractWithPrompt` (and clean fallback when endpoint errors),
      // 2) `enter_worktree` updating `sessionBashCwd` + `lspBridge.getCwd()` + `WorktreeCreate` + `CwdChanged`,
      // 3) `edit` computing real 1-based `startLine: 3` & `write` overwrite computing unified `persistedDiff`,
      // 4) `drainAsyncHookAttachment` injecting `<async-hook-results>` between rounds!
      let modelCall = 0
      let failWebFetchExtract = false
      let sawAsyncHookReminder = false

      const fetchImpl: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/workspace-context")) {
          return new Response('{"ok":true}', { status: 200 })
        }
        if (url.startsWith("https://example.com")) {
          return new Response("<html><body><h1>Release Notes</h1><p>Version 4.2 shipped.</p></body></html>", {
            status: 200,
            headers: { "content-type": "text/html" }
          })
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        const isWebFetchExtractionCall = (body.messages ?? []).some(
          (m) =>
            m.role === "system" &&
            m.content.includes("Extract concise, accurate answers from the provided web page Markdown")
        )
        if (isWebFetchExtractionCall) {
          if (failWebFetchExtract) {
            return new Response("upstream error", { status: 500 })
          }
          return makeFinalTextSse("EXTRACTED_VERSION_4_2")
        }

        const allMsgText = (body.messages ?? []).map((m) => m.content).join("\n")
        if (allMsgText.includes("ASYNC_HOOK_DRAINED_NOTE")) {
          sawAsyncHookReminder = true
        }

        modelCall += 1
        if (modelCall === 1) {
          return makeToolCallRoundSse([
            {
              id: "wf_ok",
              name: "webfetch",
              arguments: JSON.stringify({
                url: "https://example.com/notes",
                prompt: "What version shipped?"
              })
            },
            {
              id: "read_app",
              name: "read",
              arguments: JSON.stringify({
                filePath: "app.ts"
              })
            }
          ])
        }
        if (modelCall === 2) {
          // Wait briefly before returning round 2 so async PostToolUse command hook completes before round-2 drain
          await session.getHookRunner().waitForAsyncHooks(2_000)
          return makeToolCallRoundSse([
            {
              id: "edit_line3",
              name: "edit",
              arguments: JSON.stringify({
                filePath: "app.ts",
                oldString: "const target = 'before'",
                newString: "const target = 'after'"
              })
            }
          ])
        }
        if (modelCall === 3) {
          failWebFetchExtract = true
          return makeToolCallRoundSse([
            {
              id: "wf_fallback",
              name: "webfetch",
              arguments: JSON.stringify({
                url: "https://example.com/fallback",
                prompt: "Extract with simulated failure"
              })
            },
            {
              id: "write_overwrite",
              name: "write",
              arguments: JSON.stringify({
                filePath: "app.ts",
                content: ["const line1 = 1", "const line2 = 200", "const target = 'after'", "const line4 = 4", ""].join("\n")
              })
            },
            {
              id: "enter_wt",
              name: "call_dynamic_tool",
              arguments: JSON.stringify({
                name: "enter_worktree",
                arguments: { name: "rc09-wt" }
              })
            }
          ])
        }
        if (modelCall === 4) {
          return makeToolCallRoundSse([
            {
              id: "bash_pwd",
              name: "bash",
              arguments: JSON.stringify({ command: "pwd" })
            }
          ])
        }
        if (modelCall === 5) {
          return makeToolCallRoundSse([
            {
              id: "exit_wt",
              name: "call_dynamic_tool",
              arguments: JSON.stringify({
                name: "exit_worktree",
                arguments: { action: "remove", force: true }
              })
            }
          ])
        }
        return makeFinalTextSse("All checks passed.")
      }

      const events = await Effect.runPromise(
        Stream.runCollect(session.streamTurn("Run RC-B13/B15 suite", { fetchImpl }))
      )
      await session.flushPendingHooks()

      // Verify `webfetch` prompt extraction + clean raw-Markdown fallback
      const wfOkMsg = session.getHistory().find((m) => m.role === "tool" && m.toolCallId === "wf_ok")
      expect(wfOkMsg?.content).toContain("EXTRACTED_VERSION_4_2")
      const wfFallbackMsg = session
        .getHistory()
        .find((m) => m.role === "tool" && m.toolCallId === "wf_fallback")
      expect(wfFallbackMsg?.content).toContain("Version 4.2 shipped.")

      // Verify `edit` 1-based `startLine === 3` and `write` overwrite `persistedDiff`
      const editMeta = session.getToolCallResultMeta("edit_line3")
      expect(editMeta?.diff?.startLine).toBe(3)
      const writeMeta = session.getToolCallResultMeta("write_overwrite")
      expect(writeMeta?.diff).toBeDefined()
      expect(writeMeta?.diff?.addedLines).toBe(1)
      expect(writeMeta?.diff?.removedLines).toBe(1)

      // Verify `enter_worktree` updated `bash` cwd inside the SAME turn and rebound `lspBridge`
      const bashPwdMsg = session
        .getHistory()
        .find((m) => m.role === "tool" && m.toolCallId === "bash_pwd")
      expect(bashPwdMsg?.content).toContain("rc09-wt")
      expect(session.getLspBridge().getCwd()).toBe(repoDir) // restored on exit_worktree!

      // Verify async hook attachment drained & injected, plus WorktreeCreate/WorktreeRemove/CwdChanged/FileChanged
      expect(sawAsyncHookReminder || Boolean(session.getHookRunner().drainAsyncHookAttachment())).toBe(
        true
      )
      expect(capturedEvents.some((e) => e.event === "WorktreeCreate")).toBe(true)
      expect(capturedEvents.some((e) => e.event === "WorktreeRemove")).toBe(true)
      expect(capturedEvents.some((e) => e.event === "CwdChanged")).toBe(true)
      expect(capturedEvents.some((e) => e.event === "FileChanged")).toBe(true)
      expect(events.some((ev) => ChatTurnEvent.guards.Done(ev))).toBe(true)
    })

    it("persists session rename via transcript.recordSessionRename across listSavedSessions and loadSessionTranscript", async () => {
      const cwd = makeTempDir("rc09-rename-")
      const homeDir = makeTempDir("rc09-rename-home-")
      const transcript = createSessionTranscript({
        cwd,
        homeDir,
        endpoint: TEST_ENDPOINT,
        sessionId: "rc09-renamed-session"
      })
      const session = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        [],
        cwd,
        transcript,
        {
          homeDir,
          persistGoal: false,
          decisionSettings: { enabled: false }
        }
      )

      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("Initial raw prompt text", {
            fetchImpl: async () => makeFinalTextSse("Hello!")
          })
        )
      )

      session.setSessionName("Shipped RC-09 Hub Integration")

      const listed = listSavedSessions({ cwd, homeDir })
      expect(listed.length).toBe(1)
      expect(listed[0]?.name).toBe("Shipped RC-09 Hub Integration")
      expect(listed[0]?.sessionName).toBe("Shipped RC-09 Hub Integration")
      expect(listed[0]?.firstPrompt).toBe("Shipped RC-09 Hub Integration")

      const loaded = loadSessionTranscript("rc09-renamed-session", { cwd, homeDir })
      expect(loaded?.sessionName).toBe("Shipped RC-09 Hub Integration")

      const resumedSession = new ChatSession(
        TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        [],
        cwd,
        undefined,
        { homeDir, persistGoal: false, decisionSettings: { enabled: false } }
      )
      resumedSession.restoreLoadedSession(loaded!)
      expect(resumedSession.getSessionName()).toBe("Shipped RC-09 Hub Integration")
    })
  })
})
