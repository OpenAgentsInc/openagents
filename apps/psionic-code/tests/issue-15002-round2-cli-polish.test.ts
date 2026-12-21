import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createIsolatedWorktree } from "../src/chat/worktreeIsolation.ts"
import { getCommandHelpDoc, parseCliArgs } from "../src/cliArgs.ts"
import { McpManager } from "../src/mcp/client.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"
import {
  listConfiguredMcpServers,
  mcpConfigPathForScope,
  runMcpCli
} from "../src/modes/mcpCli.ts"
import { setTestBundledCoreSpecsOverride } from "../src/plugins/bundledCoreCatalog.ts"
import {
  formatPluginCliHelp,
  runPluginCli,
  runPluginCliAsync
} from "../src/plugins/cliController.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeMockOpenAiResponse(text: string): typeof fetch {
  return (async () => {
    const sse = [
      `data: ${JSON.stringify({
        id: "chatcmpl-test",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }]
      })}\n\n`,
      `data: ${JSON.stringify({
        id: "chatcmpl-test",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      })}\n\n`,
      "data: [DONE]\n\n"
    ].join("")
    return new Response(sse, {
      status: 200,
      headers: { "content-type": "text/event-stream" }
    })
  }) as unknown as typeof fetch
}

function initTempGitRepo(): string {
  const repoDir = makeTempDir("psionic-15002-git-")
  execFileSync("git", ["init", "-q"], { cwd: repoDir })
  execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: repoDir })
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: repoDir })
  fs.writeFileSync(path.join(repoDir, "README.md"), "hello\n", "utf8")
  execFileSync("git", ["add", "README.md"], { cwd: repoDir })
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir })
  return repoDir
}

function createSampleLocalPlugin(rootDir: string, namespace: string, name: string): string {
  const pluginDir = path.join(rootDir, `${namespace}-${name}`)
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.writeFileSync(
    path.join(pluginDir, "openagents-plugin.json"),
    JSON.stringify(
      {
        schema: "openagents.plugin.manifest.v2",
        pluginId: `${namespace}/${name}`,
        namespace,
        name,
        version: "1.0.0",
        description: "Sample local plugin for issue #15002 validation.",
        trustTier: "declarative",
        startupEstimatedTokens: 16,
        capabilities: {}
      },
      null,
      2
    ),
    "utf8"
  )
  return pluginDir
}

afterEach(() => {
  setTestBundledCoreSpecsOverride(undefined)
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Issue #15002 — Round-2 CLI polish", () => {
  describe("1. plugin validate accepts installed plugin IDs + enriched --help", () => {
    it("resolves installed plugins by <namespace>/<name> in both sync and async plugin validate", async () => {
      const homeDir = makeTempDir("psionic-15002-plugin-home-")
      const srcRoot = makeTempDir("psionic-15002-plugin-src-")
      const unrelatedCwd = makeTempDir("psionic-15002-plugin-cwd-")
      const pluginDir = createSampleLocalPlugin(srcRoot, "acme", "sample-validate")

      // Install into blob store under homeDir
      const installOut: Array<string> = []
      const installExit = runPluginCli(
        ["plugin", "install", pluginDir, "--allow-unsigned-local", "--json"],
        {
          cwd: srcRoot,
          homeDir,
          writeStdout: (s) => installOut.push(s),
          writeStderr: () => {}
        }
      )
      expect(installExit).toBe(0)

      // Validate by installed plugin ID from an unrelated cwd (where ./acme/sample-validate does NOT exist)
      const syncOut: Array<string> = []
      const syncErr: Array<string> = []
      const syncExit = runPluginCli(["plugin", "validate", "acme/sample-validate", "--json"], {
        cwd: unrelatedCwd,
        homeDir,
        writeStdout: (s) => syncOut.push(s),
        writeStderr: (s) => syncErr.push(s)
      })
      expect(syncExit, syncErr.join("")).toBe(0)
      const syncReport = JSON.parse(syncOut.join("")) as { ok: boolean; pluginId: string }
      expect(syncReport.ok).toBe(true)
      expect(syncReport.pluginId).toBe("acme/sample-validate")

      const asyncOut: Array<string> = []
      const asyncErr: Array<string> = []
      const asyncExit = await runPluginCliAsync(
        ["plugin", "validate", "acme/sample-validate", "--json"],
        {
          cwd: unrelatedCwd,
          homeDir,
          writeStdout: (s) => asyncOut.push(s),
          writeStderr: (s) => asyncErr.push(s)
        }
      )
      expect(asyncExit, asyncErr.join("")).toBe(0)
      const asyncReport = JSON.parse(asyncOut.join("")) as { ok: boolean; pluginId: string }
      expect(asyncReport.ok).toBe(true)
      expect(asyncReport.pluginId).toBe("acme/sample-validate")
    })

    it("validates virtual bundled core plugins even when source directory is absent on disk", async () => {
      const homeDir = makeTempDir("psionic-15002-virtual-home-")
      const unrelatedCwd = makeTempDir("psionic-15002-virtual-cwd-")

      setTestBundledCoreSpecsOverride([
        {
          pluginId: "psionic/virtual-only-test",
          name: "virtual-only-test",
          dirName: "does-not-exist-on-disk-xyz",
          version: "1.0.0",
          description: "Synthetic virtual core plugin without on-disk manifest dir.",
          defaultEnabled: true,
          startupEstimatedTokens: 0,
          toolNames: []
        }
      ])

      const out: Array<string> = []
      const exit = await runPluginCliAsync(
        ["plugin", "validate", "psionic/virtual-only-test", "--json"],
        {
          cwd: unrelatedCwd,
          homeDir,
          writeStdout: (s) => out.push(s),
          writeStderr: () => {}
        }
      )
      expect(exit).toBe(0)
      const parsed = JSON.parse(out.join("")) as {
        ok: boolean
        pluginId: string
        pluginDir: string
      }
      expect(parsed.ok).toBe(true)
      expect(parsed.pluginId).toBe("psionic/virtual-only-test")
      expect(parsed.pluginDir).toBe("bundled://psionic/virtual-only-test")
    })

    it("emits an actionable error naming path usage and plugin inspect when target is missing", async () => {
      const homeDir = makeTempDir("psionic-15002-missing-home-")
      const cwd = makeTempDir("psionic-15002-missing-cwd-")

      const errId: Array<string> = []
      const exitId = await runPluginCliAsync(["plugin", "validate", "acme/missing-plugin"], {
        cwd,
        homeDir,
        writeStdout: () => {},
        writeStderr: (s) => errId.push(s)
      })
      expect(exitId).toBe(1)
      expect(errId.join("")).toContain("plugin directory path")
      expect(errId.join("")).toContain("psi plugin inspect acme/missing-plugin")

      const errPath: Array<string> = []
      const exitPath = await runPluginCliAsync(["plugin", "validate", "./no-such-dir"], {
        cwd,
        homeDir,
        writeStdout: () => {},
        writeStderr: (s) => errPath.push(s)
      })
      expect(exitPath).toBe(1)
      expect(errPath.join("")).toContain("expects a plugin directory path")
      expect(errPath.join("")).toContain("psi plugin inspect")
    })

    it("surfaces clear argument semantics and examples in plugin validate/inspect --help", () => {
      const validateDoc = getCommandHelpDoc(["plugin", "validate"])
      expect(validateDoc).toBeDefined()
      expect(validateDoc?.args?.some((a) => a.name === "path-or-plugin-id")).toBe(true)
      expect(validateDoc?.description).toContain("plugin directory path")
      expect(validateDoc?.examples?.length ?? 0).toBeGreaterThanOrEqual(2)

      const inspectDoc = getCommandHelpDoc(["plugin", "inspect"])
      expect(inspectDoc).toBeDefined()
      expect(inspectDoc?.args?.some((a) => a.name === "plugin-id")).toBe(true)
      expect(inspectDoc?.examples?.length ?? 0).toBeGreaterThanOrEqual(2)

      expect(formatPluginCliHelp()).toContain("validate <dir|namespace/name>")
    })
  })

  describe("2. PSIONIC_CONFIG_DIR honored consistently by mcp add/list/get/remove & discovery", () => {
    it("routes local and user MCP configs into PSIONIC_CONFIG_DIR without touching cwd/.psionic or homeDir", async () => {
      const cwd = makeTempDir("psionic-15002-mcp-cwd-")
      const homeDir = makeTempDir("psionic-15002-mcp-home-")
      const cfgDir = makeTempDir("psionic-15002-mcp-cfg-")
      const env = { PSIONIC_CONFIG_DIR: cfgDir }

      const execMcp = async (argv: ReadonlyArray<string>) => {
        let stdout = ""
        let stderr = ""
        const code = await runMcpCli(argv, {
          cwd,
          homeDir,
          env,
          writeStdout: (s) => {
            stdout += s
          },
          writeStderr: (s) => {
            stderr += s
          }
        })
        return { code, stdout, stderr }
      }

      // Default scope (local) writes inside PSIONIC_CONFIG_DIR/mcp.local.json
      const addRes = await execMcp(["add", "echo", "--", "node", "-e", "console.log(1)"])
      expect(addRes.code, addRes.stderr).toBe(0)
      const expectedLocalPath = path.join(cfgDir, "mcp.local.json")
      expect(addRes.stdout).toContain(expectedLocalPath)
      expect(fs.existsSync(expectedLocalPath)).toBe(true)
      expect(fs.existsSync(path.join(cwd, ".psionic", "mcp.local.json"))).toBe(false)
      expect(fs.existsSync(path.join(homeDir, ".psionic", "mcp.local.json"))).toBe(false)

      // User scope writes inside PSIONIC_CONFIG_DIR/mcp.json
      const addUserRes = await execMcp([
        "add",
        "--scope",
        "user",
        "user-echo",
        "--",
        "node",
        "-e",
        "console.log(2)"
      ])
      expect(addUserRes.code, addUserRes.stderr).toBe(0)
      const expectedUserPath = path.join(cfgDir, "mcp.json")
      expect(fs.existsSync(expectedUserPath)).toBe(true)
      expect(fs.existsSync(path.join(homeDir, ".openagents", "psionic-code", "mcp.json"))).toBe(
        false
      )

      // list & get see both servers from PSIONIC_CONFIG_DIR
      const listRes = await execMcp(["list", "--json"])
      expect(listRes.code).toBe(0)
      const listed = JSON.parse(listRes.stdout) as ReadonlyArray<{
        name: string
        scope: string
        filePath: string
      }>
      expect(listed.map((e) => e.name).sort()).toEqual(["echo", "user-echo"])
      expect(listed.find((e) => e.name === "echo")?.filePath).toBe(expectedLocalPath)
      expect(listed.find((e) => e.name === "user-echo")?.filePath).toBe(expectedUserPath)

      const getRes = await execMcp(["get", "echo"])
      expect(getRes.code).toBe(0)
      expect(getRes.stdout).toContain(expectedLocalPath)

      // McpManager runtime discovery also honors PSIONIC_CONFIG_DIR
      const mgr = new McpManager({ cwd, homeDir, env, trustedWorkspace: false })
      const discoveredNames = mgr.listServers().map((s) => s.spec.name)
      expect(discoveredNames).toContain("echo")
      expect(discoveredNames).toContain("user-echo")

      // remove cleans up from PSIONIC_CONFIG_DIR
      const rmLocal = await execMcp(["remove", "echo"])
      expect(rmLocal.code).toBe(0)
      expect(rmLocal.stdout).toContain(expectedLocalPath)
      const rmUser = await execMcp(["remove", "user-echo"])
      expect(rmUser.code).toBe(0)
      expect(rmUser.stdout).toContain(expectedUserPath)
      expect(listConfiguredMcpServers({ cwd, homeDir, env })).toEqual([])

      // Backward compatibility when PSIONIC_CONFIG_DIR is unset
      expect(mcpConfigPathForScope("local", { cwd, homeDir, env: {} })).toBe(
        path.join(cwd, ".psionic", "mcp.local.json")
      )
      expect(mcpConfigPathForScope("user", { cwd, homeDir, env: {} })).toBe(
        path.join(homeDir, ".openagents", "psionic-code", "mcp.json")
      )
    })
  })

  describe("3. Headless --worktree output & --worktree-cleanup", () => {
    it("parses --worktree and --worktree-cleanup CLI flags", () => {
      const parsed = parseCliArgs(["--worktree", "feat-x", "--worktree-cleanup", "-p", "hi"])
      expect(parsed.mode).toBe("print")
      expect(parsed.worktree).toBe("feat-x")
      expect(parsed.worktreeCleanup).toBe(true)
    })

    it("surfaces worktree path, branch, and merge/cleanup commands in text and json headless output", async () => {
      const repoDir = initTempGitRepo()
      const homeDir = makeTempDir("psionic-15002-wt-home-")

      // 1. Text mode (preserves worktree and prints path, branch, merge & cleanup on stderr)
      const createdText = createIsolatedWorktree({ parentCwd: repoDir, subagentId: "demo-text" })
      expect(createdText.ok).toBe(true)
      if (!createdText.ok) return
      const wtText = createdText.worktree
      tempDirs.push(wtText.tempBaseDir)

      let textOut = ""
      let textErr = ""
      const textExit = await runHeadlessPrompt({
        prompt: "say ok",
        cwd: wtText.childCwd,
        worktree: wtText,
        homeDir,
        mode: "local",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a",
        standalone: true,
        noSessionPersistence: true,
        installSignalHandlers: false,
        enforceWorkspaceTrust: false,
        outputFormat: "text",
        fetchImpl: makeMockOpenAiResponse("OK_TEXT"),
        writeStdout: (c) => {
          textOut += c
        },
        writeStderr: (c) => {
          textErr += c
        }
      })
      expect(textExit).toBe(0)
      expect(textOut).toContain("OK_TEXT")
      expect(textErr).toContain(wtText.worktreePath)
      expect(textErr).toContain(wtText.branchName)
      expect(textErr).toContain(`git merge ${wtText.branchName}`)
      expect(textErr).toContain(
        `git worktree remove ${wtText.worktreePath} && git branch -d ${wtText.branchName}`
      )
      expect(fs.existsSync(wtText.worktreePath)).toBe(true)

      // 2. JSON mode includes structured worktree fields
      const createdJson = createIsolatedWorktree({ parentCwd: repoDir, subagentId: "demo-json" })
      expect(createdJson.ok).toBe(true)
      if (!createdJson.ok) return
      const wtJson = createdJson.worktree
      tempDirs.push(wtJson.tempBaseDir)

      let jsonOut = ""
      const jsonExit = await runHeadlessPrompt({
        prompt: "say ok",
        cwd: wtJson.childCwd,
        worktree: wtJson,
        homeDir,
        mode: "local",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a",
        standalone: true,
        noSessionPersistence: true,
        installSignalHandlers: false,
        enforceWorkspaceTrust: false,
        outputFormat: "json",
        fetchImpl: makeMockOpenAiResponse("OK_JSON"),
        writeStdout: (c) => {
          jsonOut += c
        },
        writeStderr: () => {}
      })
      expect(jsonExit).toBe(0)
      const envJson = JSON.parse(jsonOut.trim()) as {
        ok: boolean
        worktree?: {
          path: string
          branch: string
          cleanedUp: boolean
          mergeCommand: string
          cleanupCommand: string
        }
      }
      expect(envJson.ok).toBe(true)
      expect(envJson.worktree).toBeDefined()
      expect(envJson.worktree?.path).toBe(wtJson.worktreePath)
      expect(envJson.worktree?.branch).toBe(wtJson.branchName)
      expect(envJson.worktree?.cleanedUp).toBe(false)
      expect(envJson.worktree?.mergeCommand).toContain(`git merge ${wtJson.branchName}`)
      expect(envJson.worktree?.cleanupCommand).toContain(`git worktree remove ${wtJson.worktreePath}`)

      // 3. --worktree-cleanup removes an unchanged worktree cleanly on exit 0
      const createdClean = createIsolatedWorktree({ parentCwd: repoDir, subagentId: "demo-clean" })
      expect(createdClean.ok).toBe(true)
      if (!createdClean.ok) return
      const wtClean = createdClean.worktree
      tempDirs.push(wtClean.tempBaseDir)

      let cleanJsonOut = ""
      const cleanExit = await runHeadlessPrompt({
        prompt: "say ok",
        cwd: wtClean.childCwd,
        worktree: wtClean,
        worktreeCleanup: true,
        homeDir,
        mode: "local",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a",
        standalone: true,
        noSessionPersistence: true,
        installSignalHandlers: false,
        enforceWorkspaceTrust: false,
        outputFormat: "json",
        fetchImpl: makeMockOpenAiResponse("OK_CLEAN"),
        writeStdout: (c) => {
          cleanJsonOut += c
        },
        writeStderr: () => {}
      })
      expect(cleanExit).toBe(0)
      const cleanParsed = JSON.parse(cleanJsonOut.trim()) as {
        worktree?: { cleanedUp: boolean; changed?: boolean }
      }
      expect(cleanParsed.worktree?.cleanedUp).toBe(true)
      expect(cleanParsed.worktree?.changed).toBe(false)
      expect(fs.existsSync(wtClean.worktreePath)).toBe(false)

      // 4. --worktree-cleanup preserves dirty worktree (never discards edits)
      const createdDirty = createIsolatedWorktree({ parentCwd: repoDir, subagentId: "demo-dirty" })
      expect(createdDirty.ok).toBe(true)
      if (!createdDirty.ok) return
      const wtDirty = createdDirty.worktree
      tempDirs.push(wtDirty.tempBaseDir)
      fs.writeFileSync(path.join(wtDirty.worktreePath, "uncommitted.txt"), "keep me\n", "utf8")

      let dirtyErr = ""
      const dirtyExit = await runHeadlessPrompt({
        prompt: "say ok",
        cwd: wtDirty.childCwd,
        worktree: wtDirty,
        worktreeCleanup: true,
        homeDir,
        mode: "local",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a",
        standalone: true,
        noSessionPersistence: true,
        installSignalHandlers: false,
        enforceWorkspaceTrust: false,
        outputFormat: "text",
        fetchImpl: makeMockOpenAiResponse("OK_DIRTY"),
        writeStdout: () => {},
        writeStderr: (c) => {
          dirtyErr += c
        }
      })
      expect(dirtyExit).toBe(0)
      expect(fs.existsSync(wtDirty.worktreePath)).toBe(true)
      expect(dirtyErr).toContain("preserved (--worktree-cleanup skipped because changes exist)")
      expect(dirtyErr).toContain(`git merge ${wtDirty.branchName}`)
    })
  })
})
