import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { McpManager } from "../src/mcp/client.ts"
import { installDefaultFirstPartyPlugin } from "../src/plugins/defaultCatalog.ts"
import {
  CALL_DYNAMIC_TOOL_NAME,
  DEFERRED_BUILTIN_TOOL_NAMES,
  GET_DYNAMIC_TOOLS_NAME,
  LEAN_CORE_TOOL_NAMES,
  LOCAL_STABLE_EXTRA_TOOL_NAMES,
  createCallDynamicToolMetaTool,
  createDeferredDynamicTools,
  createGetDynamicToolsMetaTool,
  formatDynamicToolCatalog,
  formatDynamicToolCatalogBlock,
  hasDeferredToolSurface,
  lexicalToolMatchScore,
  mergeDeferredToolCandidates,
  partitionToolSurface,
  selectDynamicToolsDecision,
  summarizeToolDescription
} from "../src/systemone/toolSurface.ts"
import { createSyntheticOutputTool } from "../src/tools/taskDagTools.ts"
import type { WorkspaceTool, WorkspaceToolParameters } from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeMockTool(
  name: string,
  description: string,
  options: {
    readonly origin?: "builtin" | "mcp"
    readonly readOnly?: boolean
    readonly parameters?: WorkspaceToolParameters
    readonly onExecute?: (rawArgs: string) => string
  } = {}
): WorkspaceTool {
  const readOnly = options.readOnly ?? true
  return {
    name,
    description,
    origin: options.origin ?? (name.startsWith("mcp__") ? "mcp" : "builtin"),
    parameters: options.parameters ?? {
      type: "object",
      properties: {
        input: { type: "string", description: `Input for ${name}` }
      },
      required: []
    },
    readOnly,
    concurrencySafe: readOnly,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => readOnly,
    isConcurrencySafe: () => readOnly,
    isDestructive: () => false,
    summarizeArgs: (raw) => raw.trim().slice(0, 40),
    executeRaw: (rawArgs) =>
      Effect.succeed({
        ok: true,
        preview: `${name}:ok`,
        content: options.onExecute ? options.onExecute(rawArgs) : `executed:${name}:${rawArgs}`
      })
  }
}

function buildRealSessionTools(
  cwd: string,
  options: { readonly installNotebooksPlugin?: boolean | undefined } = {}
): ReadonlyArray<WorkspaceTool> {
  const ep: ChatEndpoint = {
    provider: "psionic-qwen4",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:8093/v1",
    model: "qwen4-35b-a3b"
  }
  const homeDir = makeTempDir("rc03-home-")
  if (options.installNotebooksPlugin) {
    installDefaultFirstPartyPlugin("psionic/oa-notebooks", { homeDir })
  }
  const mcpManager = new McpManager({ cwd, homeDir })
  const session = new ChatSession(ep, undefined, [], "local", undefined, undefined, cwd, undefined, {
    persistGoal: false,
    enableMemory: false,
    homeDir,
    mcpManager
  })
  const syntheticOutput = createSyntheticOutputTool({
    schema: {
      type: "object",
      properties: { answer: { type: "string" } },
      required: ["answer"]
    }
  })
  const baseTools = session.getTools()
  return baseTools.some((t) => t.name === syntheticOutput.name)
    ? baseTools
    : [...baseTools, syntheticOutput]
}

describe("RC-03 — Lean Tool-Surface Catalog, Deferred Built-In Discovery & Lexical Parity", () => {
  it("preserves 0.2.0-rc.4 LOCAL_STABLE_EXTRA_TOOL_NAMES while partitioning all ~28 deferred built-in tools into dynamicCandidates", () => {
    expect(LEAN_CORE_TOOL_NAMES).toEqual(["bash", "read", "edit", "write", "glob", "grep"])
    expect(LOCAL_STABLE_EXTRA_TOOL_NAMES).toEqual([
      "list",
      "agent",
      "webfetch",
      "websearch",
      "todowrite",
      "todoread"
    ])

    const cwd = makeTempDir("rc03-partition-")
    const allTools = buildRealSessionTools(cwd)
    const partition = partitionToolSurface(allTools, {
      surfaceMode: "lean",
      goalActive: false,
      rsiActive: false,
      persistentActive: false,
      coordinatorActive: false,
      stableLocalSurface: true,
      depth: 0
    })

    const visibleNames = new Set(partition.alwaysVisible.map((t) => t.name))
    for (const core of LEAN_CORE_TOOL_NAMES) {
      expect(visibleNames.has(core)).toBe(true)
    }
    for (const stableExtra of LOCAL_STABLE_EXTRA_TOOL_NAMES) {
      expect(visibleNames.has(stableExtra)).toBe(true)
    }

    const deferredNames = new Set(partition.dynamicCandidates.map((t) => t.name))
    const requiredDeferredBuiltIns = [
      "ask_user_question",
      "enter_worktree",
      "exit_worktree",
      "lsp",
      "skill",
      "task_output",
      "task_stop",
      "task_create",
      "task_update",
      "task_get",
      "task_list",
      "workflow",
      "send_message",
      "list_agents",
      "team_create",
      "team_delete",
      "list_mcp_resources",
      "read_mcp_resource",
      "config",
      "synthetic_output"
    ]
    for (const name of requiredDeferredBuiltIns) {
      expect(DEFERRED_BUILTIN_TOOL_NAMES).toContain(name)
      expect(deferredNames.has(name)).toBe(true)
    }
    for (const extracted of [
      "notebook_read",
      "notebook_edit",
      "read_pdf",
      "cron_create",
      "cron_list",
      "cron_delete",
      "sleep",
      "generate_image"
    ]) {
      expect(DEFERRED_BUILTIN_TOOL_NAMES).not.toContain(extracted)
      expect(deferredNames.has(extracted)).toBe(false)
    }
  })

  it("deterministically deduplicates and sorts mergeDeferredToolCandidates and gates hasDeferredToolSurface even with 0 MCP servers", () => {
    const cwd = makeTempDir("rc03-merge-")
    const allTools = buildRealSessionTools(cwd)
    const partition = partitionToolSurface(allTools, {
      surfaceMode: "lean",
      goalActive: false,
      rsiActive: false,
      persistentActive: false,
      stableLocalSurface: true,
      depth: 0
    })

    const mcpZ = makeMockTool("mcp__zeta__search", "Search Zeta documents.")
    const mcpA = makeMockTool("mcp__alpha__query", "Query Alpha index.")
    const metaTools = createDeferredDynamicTools(() => partition.dynamicCandidates)

    // Reverse / permute inputs and inject duplicates + meta-tools to prove deterministic KV stability
    const merged1 = mergeDeferredToolCandidates(
      [...partition.dynamicCandidates, ...metaTools],
      [mcpZ, mcpA, mcpZ]
    )
    const merged2 = mergeDeferredToolCandidates(
      [...partition.dynamicCandidates].reverse(),
      [mcpA, mcpZ]
    )
    // Also verify passing already-combined pool as first arg produces the exact same order
    const merged3 = mergeDeferredToolCandidates(
      [mcpZ, ...partition.dynamicCandidates, mcpA],
      [mcpZ]
    )

    expect(merged1.map((t) => t.name)).toEqual(merged2.map((t) => t.name))
    expect(merged1.map((t) => t.name)).toEqual(merged3.map((t) => t.name))
    expect(merged1.some((t) => t.name === GET_DYNAMIC_TOOLS_NAME)).toBe(false)
    expect(merged1.some((t) => t.name === CALL_DYNAMIC_TOOL_NAME)).toBe(false)

    // Built-in deferred tools come first in lexicographic order, followed by MCP tools in lexicographic order
    const names = merged1.map((t) => t.name)
    const firstMcpIdx = names.findIndex((n) => n.startsWith("mcp__"))
    expect(firstMcpIdx).toBeGreaterThan(0)
    const builtInSlice = names.slice(0, firstMcpIdx)
    const mcpSlice = names.slice(firstMcpIdx)
    expect(builtInSlice).toEqual([...builtInSlice].sort())
    expect(mcpSlice).toEqual(["mcp__alpha__query", "mcp__zeta__search"])

    // hasDeferredToolSurface is true when built-in deferred tools exist even with 0 MCP tools!
    expect(hasDeferredToolSurface(partition.dynamicCandidates, [])).toBe(true)
    expect(hasDeferredToolSurface(partition.dynamicCandidates, { depth: 0, surfaceMode: "lean" })).toBe(true)
    expect(
      hasDeferredToolSurface({
        builtInDeferred: partition.dynamicCandidates,
        mcpDynamic: [],
        depth: 0,
        surfaceMode: "lean"
      })
    ).toBe(true)
    expect(hasDeferredToolSurface(partition.dynamicCandidates, { depth: 1, surfaceMode: "lean" })).toBe(false)
    expect(hasDeferredToolSurface(partition.dynamicCandidates, { depth: 0, surfaceMode: "all" })).toBe(false)
    expect(hasDeferredToolSurface([], [])).toBe(false)
    expect(hasDeferredToolSurface(metaTools)).toBe(false)
  })

  it("formats concise 1-line deterministic <dynamic_tool_catalog> entries without omitting non-MCP deferred built-ins or mangling .ipynb", () => {
    const cwd = makeTempDir("rc03-catalog-")
    const allTools = buildRealSessionTools(cwd, { installNotebooksPlugin: true })
    const partition = partitionToolSurface(allTools, {
      surfaceMode: "lean",
      goalActive: false,
      rsiActive: false,
      persistentActive: false,
      stableLocalSurface: true,
      depth: 0
    })

    // 0 MCP tools connected — single array form AND `{ builtInTools }` option form
    const catalogSingle = formatDynamicToolCatalog(partition.dynamicCandidates)
    const catalogFromOpts = formatDynamicToolCatalogBlock([], {
      builtInTools: [...partition.dynamicCandidates].reverse()
    })
    expect(catalogSingle).toBe(catalogFromOpts)
    expect(catalogSingle).toContain("<dynamic_tool_catalog>")
    expect(catalogSingle).toContain("</dynamic_tool_catalog>")

    for (const tool of partition.dynamicCandidates) {
      expect(catalogSingle).toContain(`- ${tool.name}: `)
    }
    // Verify `.ipynb` in notebook_read / notebook_edit summaries is never split mid-extension
    expect(catalogSingle).toContain("- notebook_read: Read a Jupyter notebook (`.ipynb`)")
    expect(catalogSingle).toContain("- notebook_edit: Edit a Jupyter notebook (`.ipynb`)")

    const summarySample = summarizeToolDescription(
      "Create and enter an isolated Git worktree (e.g. 'fix-parser'). Second sentence omitted."
    )
    expect(summarySample).toBe("Create and enter an isolated Git worktree (e.g. 'fix-parser').")
    expect(formatDynamicToolCatalog([])).toBe("")
  })

  it("supports select:<name1>,<name2>, wildcard '*', and natural-language ranking (#1 accuracy) in createGetDynamicToolsMetaTool + invocation via createCallDynamicToolMetaTool", async () => {
    const cwd = makeTempDir("rc03-meta-tools-")
    const allTools = buildRealSessionTools(cwd, { installNotebooksPlugin: true })
    const partition = partitionToolSurface(allTools, {
      surfaceMode: "lean",
      goalActive: false,
      rsiActive: false,
      persistentActive: false,
      stableLocalSurface: true,
      depth: 0
    })

    let invokedCustomPayload = ""
    const mcpDocsTool = makeMockTool(
      "mcp__docs__fetch_guide",
      "Fetch architecture guide from internal docs MCP server.",
      {
        onExecute: (raw) => {
          invokedCustomPayload = raw
          return "GUIDE_OK"
        }
      }
    )
    // When 0 MCP servers are connected, the built-in deferred pool is <= 40 tools
    const builtInOnlyPool = mergeDeferredToolCandidates(partition.dynamicCandidates, [])
    expect(builtInOnlyPool.length).toBeLessThanOrEqual(40)

    const getBuiltInMeta = createGetDynamicToolsMetaTool(() => builtInOnlyPool)
    const deferredPool = mergeDeferredToolCandidates(partition.dynamicCandidates, [mcpDocsTool])

    const getMeta = createGetDynamicToolsMetaTool(() => deferredPool)
    const callMeta = createCallDynamicToolMetaTool(() => deferredPool)
    const ctx = { cwd, sessionId: "rc03-sess", agentId: "main" }

    // 1. `select:ask_user_question,enter_worktree` exact selection syntax
    const selectRes = await Effect.runPromise(
      getMeta.executeRaw(
        JSON.stringify({ query: "select:ask_user_question,enter_worktree,nonexistent_tool" }),
        ctx
      )
    )
    expect(selectRes.ok).toBe(true)
    const selectJson = JSON.parse(selectRes.content) as {
      readonly mode: string
      readonly count: number
      readonly notFound?: ReadonlyArray<string>
      readonly tools: ReadonlyArray<{
        readonly name: string
        readonly parameters: { readonly type: string }
      }>
    }
    expect(selectJson.mode).toBe("select")
    expect(selectJson.count).toBe(2)
    expect(selectJson.tools.map((t) => t.name)).toEqual(["ask_user_question", "enter_worktree"])
    expect(selectJson.tools[0]?.parameters.type).toBe("object")
    expect(selectJson.notFound).toEqual(["nonexistent_tool"])

    // 2. Wildcard `"*"` and empty `{}` list ALL available deferred tool names + brief summaries when pool <= 40
    const wildcardRes = await Effect.runPromise(
      getBuiltInMeta.executeRaw(JSON.stringify({ query: "*" }), ctx)
    )
    const emptyRes = await Effect.runPromise(getBuiltInMeta.executeRaw("{}", ctx))
    expect(wildcardRes.ok).toBe(true)
    expect(emptyRes.content).toBe(wildcardRes.content)
    const wildcardJson = JSON.parse(wildcardRes.content) as {
      readonly mode: string
      readonly totalAvailable: number
      readonly count: number
      readonly tools: ReadonlyArray<{ readonly name: string; readonly summary: string }>
    }
    expect(wildcardJson.mode).toBe("catalog")
    expect(wildcardJson.totalAvailable).toBe(builtInOnlyPool.length)
    expect(wildcardJson.count).toBe(builtInOnlyPool.length)
    expect(wildcardJson.tools.map((t) => t.name)).toEqual(builtInOnlyPool.map((t) => t.name))
    expect(wildcardJson.tools.every((t) => t.summary.length > 10)).toBe(true)

    // 3. Natural-language queries rank the exact right built-in tool at #1!
    const expectedTopOneQueries: ReadonlyArray<readonly [string, string]> = [
      ["jupyter ipynb cell", "notebook_read"],
      ["edit jupyter ipynb cell", "notebook_edit"],
      ["clarify ask user multiple choice", "ask_user_question"],
      ["git worktree", "enter_worktree"],
      ["exit git worktree", "exit_worktree"],
      ["background task output logs", "task_output"],
      ["stop background task", "task_stop"],
      ["create task on task dag", "task_create"],
      ["show task list on task board", "task_list"],
      ["create agent team", "team_create"],
      ["delete agent team", "team_delete"],
      ["list mcp resources", "list_mcp_resources"],
      ["read mcp resource uri", "read_mcp_resource"],
      ["return structured output matching json schema", "synthetic_output"]
    ]

    for (const [query, expectedTopTool] of expectedTopOneQueries) {
      const searchRes = await Effect.runPromise(
        getMeta.executeRaw(JSON.stringify({ query }), ctx)
      )
      expect(searchRes.ok).toBe(true)
      const parsed = JSON.parse(searchRes.content) as {
        readonly mode: string
        readonly tools: ReadonlyArray<{ readonly name: string }>
      }
      expect(parsed.mode).toBe("search")
      expect(parsed.tools[0]?.name, `Query "${query}" should rank ${expectedTopTool} at #1`).toBe(
        expectedTopTool
      )
    }

    // 4. Invoke both a deferred built-in tool (`synthetic_output`) and MCP tool via `call_dynamic_tool`
    const callBuiltIn = await Effect.runPromise(
      callMeta.executeRaw(
        JSON.stringify({
          name: "synthetic_output",
          arguments: { answer: "42" }
        }),
        ctx
      )
    )
    expect(callBuiltIn.ok).toBe(true)
    expect(callBuiltIn.content).toContain("42")

    const callMcp = await Effect.runPromise(
      callMeta.executeRaw(
        JSON.stringify({
          name: "mcp__docs__fetch_guide",
          arguments: { input: "routing" }
        }),
        ctx
      )
    )
    expect(callMcp.ok).toBe(true)
    expect(callMcp.content).toBe("GUIDE_OK")
    expect(JSON.parse(invokedCustomPayload)).toEqual({ input: "routing" })
  })

  it("scores >= 0.78 on all 15 Wave-2/3 tools in lexicalToolMatchScore, selects past index 16 offline, and never false-triggers on unrelated prompts", async () => {
    const cwd = makeTempDir("rc03-lexical-")
    const allTools = buildRealSessionTools(cwd, { installNotebooksPlugin: true })
    const byName = new Map(allTools.map((t) => [t.name, t]))

    const getTool = (name: string): WorkspaceTool => {
      const found = byName.get(name)
      expect(found, `Expected tool ${name} to exist`).toBeDefined()
      return found!
    }

    // Verify both `(tool, query)` and `(query, tool)` overload call orders return identical scores
    const askTool = getTool("ask_user_question")
    expect(lexicalToolMatchScore(askTool, "ask user")).toBe(
      lexicalToolMatchScore("ask user", askTool)
    )

    const wave2And3KeywordMatrix: ReadonlyArray<{
      readonly toolName: string
      readonly prompts: ReadonlyArray<string>
    }> = [
      {
        toolName: "ask_user_question",
        prompts: [
          "Need clarification on auth flow",
          "ask user before proceeding",
          "present a multiple choice prompt",
          "which option should we pick?",
          "requirements are ambiguous"
        ]
      },
      {
        toolName: "enter_worktree",
        prompts: [
          "create a worktree for this fix",
          "checkout an isolated branch",
          "use git worktree"
        ]
      },
      {
        toolName: "exit_worktree",
        prompts: [
          "clean up worktree",
          "isolated branch worktree",
          "exit git worktree"
        ]
      },
      {
        toolName: "task_output",
        prompts: [
          "read task output",
          "inspect background output",
          "show background log",
          "tail task stdout",
          "check task progress"
        ]
      },
      {
        toolName: "notebook_read",
        prompts: [
          "open analysis.ipynb",
          "inspect jupyter cells",
          "read notebook cell 3",
          "load colab notebook"
        ]
      },
      {
        toolName: "notebook_edit",
        prompts: [
          "patch train.ipynb",
          "edit jupyter code",
          "replace notebook cell",
          "update colab notebook"
        ]
      },
      {
        toolName: "task_create",
        prompts: [
          "initialize task board",
          "build task dag",
          "set blockedby edges",
          "add a subtask",
          "create task for migration"
        ]
      },
      {
        toolName: "task_update",
        prompts: [
          "sync task board",
          "update task dag node",
          "update blockedby dependency",
          "claim subtask",
          "update task status"
        ]
      },
      {
        toolName: "task_get",
        prompts: [
          "inspect task board item",
          "query task dag",
          "check blockedby list",
          "inspect subtask",
          "get task details"
        ]
      },
      {
        toolName: "task_list",
        prompts: [
          "view task board",
          "print task dag",
          "show blockedby blockers",
          "review subtasks",
          "show task list"
        ]
      },
      {
        toolName: "team_create",
        prompts: [
          "create team for backend audit",
          "spin up an agent team",
          "launch swarm team"
        ]
      },
      {
        toolName: "team_delete",
        prompts: [
          "delete team after completion",
          "agent team cleanup",
          "swarm team teardown"
        ]
      },
      {
        toolName: "list_mcp_resources",
        prompts: [
          "discover mcp resource catalog",
          "find resource uri",
          "list resources from connected servers",
          "check @mcp server resources"
        ]
      },
      {
        toolName: "read_mcp_resource",
        prompts: [
          "load mcp resource content",
          "fetch resource uri docs://api",
          "list resources and read",
          "inspect @mcp:docs/spec"
        ]
      },
      {
        toolName: "synthetic_output",
        prompts: [
          "validate against json schema",
          "emit structured output",
          "call synthetic_output with result"
        ]
      }
    ]

    expect(wave2And3KeywordMatrix).toHaveLength(15)
    for (const { toolName, prompts } of wave2And3KeywordMatrix) {
      const tool = getTool(toolName)
      for (const prompt of prompts) {
        const score = lexicalToolMatchScore(tool, prompt)
        expect(
          score,
          `Expected ${toolName} to score >= 0.78 on "${prompt}", got ${score}`
        ).toBeGreaterThanOrEqual(0.78)
      }
    }

    // Zero false triggers on ordinary coding/config-file prompts
    const unrelatedPrompts = [
      "Fix the off-by-one slice bug in src/lexer.ts and run unit tests",
      "Update tsconfig.json and vite.config.ts strictNullChecks compiler flags",
      "Refactor parseHeader helper in packages/shared/http.ts",
      "Search for unused imports in src/tui/components"
    ]
    const guardedTools = [
      ...wave2And3KeywordMatrix.map((entry) => getTool(entry.toolName)),
      getTool("config")
    ]
    for (const unrelated of unrelatedPrompts) {
      for (const tool of guardedTools) {
        const score = lexicalToolMatchScore(tool, unrelated)
        expect(
          score,
          `Expected ${tool.name} NOT to false-trigger on "${unrelated}", got ${score}`
        ).toBeLessThan(0.5)
      }
    }

    // Offline selectDynamicToolsDecision ranks tools past candidate index 16 cleanly
    const partition = partitionToolSurface(allTools, {
      surfaceMode: "lean",
      goalActive: false,
      rsiActive: false,
      persistentActive: false,
      stableLocalSurface: true,
      depth: 0
    })
    const earlyPoolPadding = [
      makeMockTool("aa_custom_alpha", "Alpha helper."),
      makeMockTool("ab_custom_beta", "Beta helper."),
      makeMockTool("ac_custom_gamma", "Gamma helper."),
      makeMockTool("ad_custom_delta", "Delta helper.")
    ]
    const sortedCandidates = mergeDeferredToolCandidates(
      [...partition.dynamicCandidates, ...earlyPoolPadding],
      []
    )
    expect(sortedCandidates.findIndex((t) => t.name === "synthetic_output")).toBeGreaterThan(16)
    expect(sortedCandidates.findIndex((t) => t.name === "team_create")).toBeGreaterThan(16)

    const offlineSel = await Effect.runPromise(
      selectDynamicToolsDecision(undefined, {
        userPrompt: "Return structured output matching the json schema",
        candidates: sortedCandidates
      })
    )
    expect(offlineSel.fallback).toBe(true)
    expect(offlineSel.selectedNames[0]).toBe("synthetic_output")
  })
})
