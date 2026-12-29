import { afterEach, describe, expect, it } from "vitest"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { ChatSession } from "../src/chat/session.ts"
import { buildDesktopPluginSnapshot } from "../src/server/pluginRoutes.ts"
import {
  buildReconciledPluginAgentFileInputs,
  buildReconciledPluginCommands,
  buildReconciledPluginSkillRoots,
  reconcilePlugins
} from "../src/plugins/reconciler.ts"
import { disableAllPlugins } from "../src/plugins/trustStore.ts"
import {
  createOnDemandPluginManagementTool,
  ON_DEMAND_PLUGIN_TOOL_NAME,
  registerPluginLedgerMutationListener,
  resolvePluginIdsFromQueries,
  shouldExposeOnDemandPluginTool
} from "../src/plugins/onDemandPluginTool.ts"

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

function makeSseResponse(chunks: ReadonlyArray<Record<string, unknown>>): Response {
  const body =
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n"
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

describe("On-Demand Plugin Management Tool (manage_plugins)", () => {
  it("exposes manage_plugins ONLY when the user asks about plugins, bare mode, or enabling tools", () => {
    const shouldTrigger = [
      "do you kno wwhat plugins u have avialbe",
      "What plugins do you have enabled?",
      "enable the filesystem plugin",
      "add bash plugin and search plugin",
      "disable all plugins",
      "reset default plugins",
      "turn off bare mode",
      "how do I leave bare mode?",
      "enable your tools",
      "turn on all tools",
      "restore default capabilities"
    ]
    for (const prompt of shouldTrigger) {
      expect(shouldExposeOnDemandPluginTool(prompt), `expected true for: ${prompt}`).toBe(true)
    }

    const shouldNotTrigger = [
      "",
      "hi",
      "who are you",
      "who the fuck are you",
      "what tools u got",
      "explain how quicksort works",
      "fix the login button spacing",
      "write a bash script to sort files",
      "refactor src/auth.ts to use Effect",
      "what is 2 + 2?"
    ]
    for (const prompt of shouldNotTrigger) {
      expect(shouldExposeOnDemandPluginTool(prompt), `expected false for: ${prompt}`).toBe(false)
    }
  })

  it("resolves canonical plugin IDs, short names, and natural aliases cleanly", () => {
    const homeDir = makeTempDir("oa-plugin-resolve-")
    disableAllPlugins({ homeDir })
    const snap = buildDesktopPluginSnapshot({ homeDir })

    const res = resolvePluginIdsFromQueries(
      [
        "filesystem",
        ":core-shell",
        "psionic:core-search",
        "editor,grep",
        "nonexistent-xyz"
      ],
      snap
    )
    expect(res.resolvedIds).toContain("psionic/core-filesystem")
    expect(res.resolvedIds).toContain("psionic/core-shell")
    expect(res.resolvedIds).toContain("psionic/core-search")
    expect(res.unresolved).toEqual(["nonexistent-xyz"])
    expect(res.requestedAllDefaults).toBe(false)

    const allRes = resolvePluginIdsFromQueries(["defaults"], snap)
    expect(allRes.requestedAllDefaults).toBe(true)
  })

  it("lists, enables, disables, and resets plugins in trust-ledger.json and fires mutation listeners", async () => {
    const homeDir = makeTempDir("oa-plugin-tool-")
    disableAllPlugins({ homeDir })

    const mutatedEvents: Array<boolean> = []
    const broadcastEvents: Array<boolean> = []
    const unregister = registerPluginLedgerMutationListener(({ snapshot }) => {
      broadcastEvents.push(snapshot.bareModelMode)
    })

    try {
      const tool = createOnDemandPluginManagementTool({
        homeDir,
        onPluginsMutated: (snap) => {
          mutatedEvents.push(snap.bareModelMode)
        }
      })
      const dummyCtx = {} as never

      // 1) List while in Bare mode — must stay compact (< 1,800 chars, never mid-truncated!)
      const listRes = await Effect.runPromise(
        tool.executeRaw(JSON.stringify({ action: "list" }), dummyCtx)
      )
      expect(listRes.content.length).toBeLessThan(1_800)
      expect(tool.summarizeArgs?.(JSON.stringify({ action: "list" }))).toBe("plugins: list")
      const listJson = JSON.parse(listRes.content) as {
        ok: boolean
        bareModelMode: boolean
        enabledCount: number
        totalCount: number
        enabledPluginIds: Array<string>
        disabledDefaultPluginIds: Array<string>
        disabledOptionalPluginIds: Array<string>
      }
      expect(listRes.ok).toBe(true)
      expect(listJson.ok).toBe(true)
      expect(listJson.bareModelMode).toBe(true)
      expect(listJson.enabledCount).toBe(0)
      expect(listJson.enabledPluginIds).toEqual([])
      expect(listJson.disabledDefaultPluginIds).toContain("psionic/core-filesystem")
      expect(listJson.disabledDefaultPluginIds).toContain("psionic/core-shell")
      expect(
        listJson.enabledPluginIds.length +
          listJson.disabledDefaultPluginIds.length +
          listJson.disabledOptionalPluginIds.length
      ).toBe(listJson.totalCount)

      // 2) Enable filesystem + bash by short aliases — compact response (< 1,200 chars)
      const enRes = await Effect.runPromise(
        tool.executeRaw(
          JSON.stringify({ action: "enable", pluginIds: ["filesystem", "bash"] }),
          dummyCtx
        )
      )
      expect(enRes.content.length).toBeLessThan(1_200)
      expect(
        tool.summarizeArgs?.(JSON.stringify({ action: "enable", pluginIds: ["filesystem", "bash"] }))
      ).toBe("plugins: enable filesystem, bash")
      const enJson = JSON.parse(enRes.content) as {
        ok: boolean
        bareModelMode: boolean
        changedPluginIds: Array<string>
        enabledPluginIds: Array<string>
      }
      expect(enRes.ok).toBe(true)
      expect(enJson.ok).toBe(true)
      expect(enJson.bareModelMode).toBe(false)
      expect(enJson.changedPluginIds).toEqual(["psionic/core-filesystem", "psionic/core-shell"])
      expect(enJson.enabledPluginIds).toContain("psionic/core-filesystem")
      expect(enJson.enabledPluginIds).toContain("psionic/core-shell")
      expect(mutatedEvents).toEqual([false])
      expect(broadcastEvents).toEqual([false])

      // 3) Disable shell only
      const disRes = await Effect.runPromise(
        tool.executeRaw(JSON.stringify({ action: "disable", pluginIds: ["shell"] }), dummyCtx)
      )
      const disJson = JSON.parse(disRes.content) as {
        ok: boolean
        bareModelMode: boolean
        enabledPluginIds: Array<string>
      }
      expect(disRes.ok).toBe(true)
      expect(disJson.ok).toBe(true)
      expect(disJson.bareModelMode).toBe(false)
      expect(disJson.enabledPluginIds).toContain("psionic/core-filesystem")
      expect(disJson.enabledPluginIds).not.toContain("psionic/core-shell")

      // 4) Disable all -> back to Bare mode
      const allOff = await Effect.runPromise(
        tool.executeRaw(JSON.stringify({ action: "disable_all" }), dummyCtx)
      )
      const allOffJson = JSON.parse(allOff.content) as { ok: boolean; bareModelMode: boolean }
      expect(allOff.ok).toBe(true)
      expect(allOffJson.ok).toBe(true)
      expect(allOffJson.bareModelMode).toBe(true)

      // 5) Reset defaults — compact response (< 1,200 chars, never re-dumps verbose 33-plugin catalog)
      const resetRes = await Effect.runPromise(
        tool.executeRaw(JSON.stringify({ action: "reset_defaults" }), dummyCtx)
      )
      expect(resetRes.content.length).toBeLessThan(1_200)
      const resetJson = JSON.parse(resetRes.content) as {
        ok: boolean
        bareModelMode: boolean
        enabledPluginIds: Array<string>
      }
      expect(resetJson.ok).toBe(true)
      expect(resetJson.bareModelMode).toBe(false)
      expect(resetJson.enabledPluginIds.length).toBeGreaterThan(3)
    } finally {
      unregister()
    }
  })

  it("defines, installs, reconciles, updates, and deletes a user plugin directly from chat via action='create'/'delete'", async () => {
    const homeDir = makeTempDir("oa-plugin-create-")
    const workspaceDir = makeTempDir("oa-plugin-create-ws-")
    disableAllPlugins({ homeDir })

    const broadcastIds: Array<ReadonlyArray<string>> = []
    const unregister = registerPluginLedgerMutationListener(({ snapshot }) => {
      broadcastIds.push(snapshot.enabledPluginIds)
    })

    try {
      const tool = createOnDemandPluginManagementTool({ homeDir })
      const dummyCtx = {} as never

      // 1) Define a plugin with instructions + slash command + custom subagent (even with reserved prefix -> normalized to local/*)
      const createArgs = JSON.stringify({
        action: "create",
        name: "psionic/quick-review",
        description: "Fast diff & bug review checklist",
        instructions: "Always inspect changed hunks for edge cases, error paths, and missing tests.",
        commands: [
          {
            name: "/quick-review",
            description: "Review staged changes",
            prompt: "Run git diff --staged and list concrete bugs or missing tests."
          }
        ],
        agents: [
          {
            name: "diff-auditor",
            description: "Read-only diff bug hunter",
            prompt: "Inspect diffs strictly read-only and report verifiable bugs."
          }
        ]
      })
      expect(tool.summarizeArgs?.(createArgs)).toBe("plugins: create psionic/quick-review")
      const createdRes = await Effect.runPromise(tool.executeRaw(createArgs, dummyCtx))
      expect(createdRes.ok).toBe(true)
      expect(createdRes.content.length).toBeLessThan(1_200)

      const createdJson = JSON.parse(createdRes.content) as {
        ok: boolean
        pluginId: string
        enabled: boolean
        skills: Array<string>
        commands: Array<string>
        agents: Array<string>
        bareModelMode: boolean
      }
      expect(createdJson.ok).toBe(true)
      expect(createdJson.pluginId).toBe("local/quick-review")
      expect(createdJson.enabled).toBe(true)
      expect(createdJson.bareModelMode).toBe(false)
      expect(createdJson.skills).toEqual(["quick-review"])
      expect(createdJson.commands).toEqual(["quick-review"])
      expect(createdJson.agents).toEqual(["diff-auditor"])
      expect(broadcastIds[0]).toContain("local/quick-review")

      // 2) Desktop Plugins modal snapshot surfaces it with its real description
      const snap = buildDesktopPluginSnapshot({ homeDir })
      const entry = snap.plugins.find((p) => p.pluginId === "local/quick-review")
      expect(entry).toBeDefined()
      expect(entry?.category).toBe("installed")
      expect(entry?.enabled).toBe(true)
      expect(entry?.description).toBe("Fast diff & bug review checklist")

      // 3) Canonical PluginReconciler loads its skill, command, and custom agent cleanly
      const catalog = reconcilePlugins({ homeDir, cwd: workspaceDir })
      const skillRoots = buildReconciledPluginSkillRoots(catalog)
      const commands = buildReconciledPluginCommands(catalog)
      const agents = buildReconciledPluginAgentFileInputs(catalog)
      expect(skillRoots.some((r) => r.pluginId === "local/quick-review")).toBe(true)
      expect(
        commands.some((c) => c.pluginId === "local/quick-review" && c.commandId === "quick-review")
      ).toBe(true)
      expect(agents.some((a) => a.pluginId === "local/quick-review")).toBe(true)

      // 4) Refuses deleting built-in psionic/* plugins
      const refuseDel = await Effect.runPromise(
        tool.executeRaw(
          JSON.stringify({ action: "delete", pluginId: "psionic/core-filesystem" }),
          dummyCtx
        )
      )
      expect(refuseDel.ok).toBe(false)

      // 5) Deletes the user-defined plugin cleanly
      const delRes = await Effect.runPromise(
        tool.executeRaw(JSON.stringify({ action: "delete", name: "quick-review" }), dummyCtx)
      )
      expect(delRes.ok).toBe(true)
      const snapAfterDel = buildDesktopPluginSnapshot({ homeDir })
      expect(snapAfterDel.plugins.some((p) => p.pluginId === "local/quick-review")).toBe(false)
      expect(snapAfterDel.bareModelMode).toBe(true)
    } finally {
      unregister()
    }
  })

  it("ChatSession in Bare mode hides manage_plugins in normal chat, reveals it when asked about plugins, and activates enabled tools immediately on the next round of the SAME turn", async () => {
    const homeDir = makeTempDir("oa-session-bare-home-")
    const workspaceDir = makeTempDir("oa-session-bare-ws-")
    fs.writeFileSync(path.join(workspaceDir, "package.json"), '{"name":"bare-e2e"}\n', "utf8")
    disableAllPlugins({ homeDir })

    const capturedToolNamesByRequest: Array<Array<string>> = []
    let callIndex = 0
    let sawPackageJsonInSameTurn = false

    const mockFetch: typeof fetch = async (_input, init) => {
      const bodyStr = typeof init?.body === "string" ? init.body : ""
      if (bodyStr.includes("bare-e2e")) {
        sawPackageJsonInSameTurn = true
      }
      const parsed = JSON.parse(bodyStr) as {
        tools?: Array<{ function?: { name?: string }; name?: string }>
      }
      const names = (parsed.tools ?? [])
        .map((t) => t.function?.name ?? t.name ?? "")
        .filter((n) => n.length > 0)
      capturedToolNamesByRequest.push(names)
      callIndex += 1

      // Request 1: Turn 1 ("who are you") -> plain reply, no tools
      if (callIndex === 1) {
        return makeSseResponse([
          { choices: [{ delta: { content: "I am Zeratul." }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] }
        ])
      }

      // Request 2: Turn 2 round 0 ("enable the filesystem plugin and read package.json") -> model calls manage_plugins
      if (callIndex === 2) {
        return makeSseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_enable_fs_1",
                      type: "function",
                      function: {
                        name: ON_DEMAND_PLUGIN_TOOL_NAME,
                        arguments: JSON.stringify({
                          action: "enable",
                          pluginIds: ["filesystem"]
                        })
                      }
                    }
                  ]
                },
                finish_reason: null
              }
            ]
          },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] }
        ])
      }

      // Request 3: Turn 2 round 1 (SAME TURN!) -> `read` is ALREADY on the wire, model immediately invokes `read("package.json")`
      if (callIndex === 3) {
        return makeSseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_read_pkg_1",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({ filePath: "package.json" })
                      }
                    }
                  ]
                },
                finish_reason: null
              }
            ]
          },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] }
        ])
      }

      // Request 4: Turn 2 round 2 -> model finishes summarizing package.json
      if (callIndex === 4) {
        return makeSseResponse([
          {
            choices: [
              {
                delta: { content: "Enabled psionic/core-filesystem and read bare-e2e." },
                finish_reason: null
              }
            ]
          },
          { choices: [{ delta: {}, finish_reason: "stop" }] }
        ])
      }

      // Request 5: Turn 3 ("inspect package.json") -> now has filesystem tools and NO manage_plugins
      return makeSseResponse([
        { choices: [{ delta: { content: "Ready to read package.json." }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: "stop" }] }
      ])
    }

    const endpoint: ConstructorParameters<typeof ChatSession>[0] = {
      provider: "openai-compatible",
      protocol: "openai",
      executionStrategy: "zeratul-crafted",
      baseUrl: "http://127.0.0.1:19999/v1",
      model: "mock-model",
      apiKey: "test-key"
    }

    const session = new ChatSession(
      endpoint,
      undefined,
      undefined,
      "local",
      undefined,
      undefined,
      workspaceDir,
      undefined,
      {
        homeDir,
        permissionMode: "bypassPermissions"
      }
    )

    try {
      // Turn 1: normal conversation in Bare mode -> 0 tools on wire
      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("who are you", { fetchImpl: mockFetch }))
      )
      expect(capturedToolNamesByRequest[0]).toEqual([])

      // Turn 2: ask about plugins -> round 0 has only manage_plugins; round 1 IMMEDIATELY gets `read` in the SAME turn!
      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("enable the filesystem plugin and read package.json", {
            fetchImpl: mockFetch
          })
        )
      )
      expect(capturedToolNamesByRequest[1]).toEqual([ON_DEMAND_PLUGIN_TOOL_NAME])
      expect(capturedToolNamesByRequest[2]).toContain("read")
      expect(sawPackageJsonInSameTurn).toBe(true)
      const snapAfter = buildDesktopPluginSnapshot({ homeDir })
      expect(snapAfter.bareModelMode).toBe(false)
      expect(snapAfter.enabledPluginIds).toContain("psionic/core-filesystem")

      // Turn 3: normal request -> filesystem tools active, manage_plugins hidden again!
      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("inspect package.json", { fetchImpl: mockFetch }))
      )
      const turn3Tools = capturedToolNamesByRequest[capturedToolNamesByRequest.length - 1] ?? []
      expect(turn3Tools).toContain("read")
      expect(turn3Tools).not.toContain(ON_DEMAND_PLUGIN_TOOL_NAME)
    } finally {
      await session.close?.()
    }
  })
})
