import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import * as Effect from "effect/Effect"
import { TaskRuntime } from "../src/runtime/taskRuntime.ts"
import {
  WebFetchUrlCache,
  createWebFetchTool,
  isCrossHostRedirect
} from "../src/tools/extraTools.ts"
import {
  TASK_OUTPUT_TOOL_NAME,
  TASK_STOP_TOOL_NAME,
  createTaskOutputTool,
  createTaskTools
} from "../src/tools/taskTools.ts"
import {
  createWebSearchWorkspaceTool,
  filterWebSearchResultsByDomains,
  matchesSearchDomain,
  normalizeSearchDomain
} from "../src/tools/webSearchTool.ts"
import {
  ENTER_WORKTREE_TOOL_NAME,
  EXIT_WORKTREE_TOOL_NAME,
  MainSessionWorktreeManager,
  createWorktreeTools
} from "../src/tools/worktreeTools.ts"

const tempDirs: Array<string> = []
const runtimes: Array<TaskRuntime> = []

afterEach(async () => {
  while (runtimes.length > 0) {
    const rt = runtimes.pop()
    await rt?.dispose()
  }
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

function makeTempGitRepo(): string {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1j-git-"))
  tempDirs.push(repoDir)
  execFileSync("git", ["init", "-q"], { cwd: repoDir })
  execFileSync("git", ["config", "user.email", "test@psionic.local"], { cwd: repoDir })
  execFileSync("git", ["config", "user.name", "Psionic Test"], { cwd: repoDir })
  fs.writeFileSync(path.join(repoDir, "README.md"), "# W1J Test Repo\n", "utf8")
  execFileSync("git", ["add", "README.md"], { cwd: repoDir })
  execFileSync("git", ["commit", "-q", "-m", "initial commit"], { cwd: repoDir })
  return fs.realpathSync.native(repoDir)
}

const dummyToolCtx = {
  cwd: os.tmpdir(),
  sessionId: "sess-w1j-tools",
  agentId: "agent-main"
}

describe("Wave 1J — Main-Session Worktree Tools (`enter_worktree`, `exit_worktree`)", () => {
  it("creates, tracks, and cleanly removes a clean worktree while switching session cwd", async () => {
    const repoDir = makeTempGitRepo()
    const wtBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1j-wtbase-"))
    tempDirs.push(wtBaseDir)

    const cwdTransitions: Array<{ readonly next: string; readonly prev: string }> = []
    let createdCount = 0
    let removedEvents: Array<{ readonly removed: boolean; readonly keptChanges: boolean }> = []

    const { manager, tools } = createWorktreeTools({
      initialCwd: repoDir,
      worktreesBaseDir: wtBaseDir,
      onCwdChange: (next, prev) => cwdTransitions.push({ next, prev }),
      onWorktreeCreate: () => {
        createdCount += 1
      },
      onWorktreeRemove: (info) => {
        removedEvents.push({ removed: info.removed, keptChanges: info.keptChanges })
      }
    })

    const enterTool = tools.find((t) => t.name === ENTER_WORKTREE_TOOL_NAME)!
    const exitTool = tools.find((t) => t.name === EXIT_WORKTREE_TOOL_NAME)!
    expect(enterTool).toBeDefined()
    expect(exitTool).toBeDefined()

    const entered = await Effect.runPromise(
      enterTool.executeRaw(JSON.stringify({ name: "feature-a" }), dummyToolCtx)
    )
    expect(entered.ok).toBe(true)
    const enterJson = JSON.parse(entered.content) as {
      readonly worktreePath: string
      readonly branch: string
    }
    expect(fs.existsSync(enterJson.worktreePath)).toBe(true)
    expect(enterJson.branch).toContain("feature-a")
    expect(manager.isInWorktree()).toBe(true)
    expect(createdCount).toBe(1)
    expect(cwdTransitions[0]).toEqual({ next: enterJson.worktreePath, prev: repoDir })

    // Nested enter_worktree is rejected cleanly
    const secondEnter = await Effect.runPromise(
      enterTool.executeRaw(JSON.stringify({ name: "nested" }), dummyToolCtx)
    )
    expect(secondEnter.ok).toBe(false)
    expect(secondEnter.content).toContain("already inside active worktree")

    // Clean exit removes worktree and restores original cwd
    const exited = await Effect.runPromise(
      exitTool.executeRaw(JSON.stringify({ action: "remove" }), dummyToolCtx)
    )
    expect(exited.ok).toBe(true)
    const exitJson = JSON.parse(exited.content) as {
      readonly removed: boolean
      readonly restoredCwd: string
    }
    expect(exitJson.removed).toBe(true)
    expect(exitJson.restoredCwd).toBe(repoDir)
    expect(fs.existsSync(enterJson.worktreePath)).toBe(false)
    expect(manager.isInWorktree()).toBe(false)
    expect(removedEvents).toEqual([{ removed: true, keptChanges: false }])
  })

  it("refuses removing a dirty worktree (uncommitted file or new commit) unless `keep` or `discard_changes: true`", async () => {
    const repoDir = makeTempGitRepo()
    const wtBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1j-dirty-"))
    tempDirs.push(wtBaseDir)

    const manager = new MainSessionWorktreeManager({
      initialCwd: repoDir,
      worktreesBaseDir: wtBaseDir
    })
    const { tools } = createWorktreeTools(manager)
    const enterTool = tools[0]!
    const exitTool = tools[1]!

    const entered = await Effect.runPromise(
      enterTool.executeRaw(JSON.stringify({ name: "dirty-test" }), dummyToolCtx)
    )
    expect(entered.ok).toBe(true)
    const wtPath = (JSON.parse(entered.content) as { readonly worktreePath: string }).worktreePath

    // Create uncommitted dirty file
    fs.writeFileSync(path.join(wtPath, "uncommitted.txt"), "wip\n", "utf8")

    const refused = await Effect.runPromise(
      exitTool.executeRaw(JSON.stringify({ action: "remove" }), dummyToolCtx)
    )
    expect(refused.ok).toBe(false)
    const refusedJson = JSON.parse(refused.content) as {
      readonly refusedDirty: boolean
      readonly dirtyFiles: number
    }
    expect(refusedJson.refusedDirty).toBe(true)
    expect(refusedJson.dirtyFiles).toBe(1)
    expect(fs.existsSync(wtPath)).toBe(true)
    expect(manager.isInWorktree()).toBe(true)

    // Commit the file — still dirty relative to baseHead (new commit)
    execFileSync("git", ["add", "uncommitted.txt"], { cwd: wtPath })
    execFileSync("git", ["commit", "-q", "-m", "worktree commit"], { cwd: wtPath })

    const refusedCommit = await Effect.runPromise(
      exitTool.executeRaw(JSON.stringify({ action: "remove" }), dummyToolCtx)
    )
    expect(refusedCommit.ok).toBe(false)
    expect(JSON.parse(refusedCommit.content).newCommits).toBe(1)

    // `action: "keep"` exits safely without deleting the worktree
    const kept = await Effect.runPromise(
      exitTool.executeRaw(JSON.stringify({ action: "keep" }), dummyToolCtx)
    )
    expect(kept.ok).toBe(true)
    expect(JSON.parse(kept.content).keptChanges).toBe(true)
    expect(fs.existsSync(wtPath)).toBe(true)
    expect(manager.isInWorktree()).toBe(false)

    // Re-enter a new worktree, make it dirty, and verify `discard_changes: true` removes it
    const entered2 = await Effect.runPromise(
      enterTool.executeRaw(JSON.stringify({ name: "discard-test" }), dummyToolCtx)
    )
    const wtPath2 = (JSON.parse(entered2.content) as { readonly worktreePath: string }).worktreePath
    fs.writeFileSync(path.join(wtPath2, "trash.txt"), "discard me\n", "utf8")

    const discarded = await Effect.runPromise(
      exitTool.executeRaw(JSON.stringify({ action: "remove", discard_changes: true }), dummyToolCtx)
    )
    expect(discarded.ok).toBe(true)
    expect(JSON.parse(discarded.content).removed).toBe(true)
    expect(fs.existsSync(wtPath2)).toBe(false)
  })
})

describe("Wave 1J — Blocking `task_output` Tool", () => {
  it("supports blocking wait, non-blocking poll, timeout, abort, and clean task_stop", async () => {
    const tasksDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1j-tasks-"))
    tempDirs.push(tasksDir)

    const runtime = new TaskRuntime({
      sessionId: "sess-w1j-taskout",
      tasksDir
    })
    runtimes.push(runtime)

    const tools = createTaskTools(runtime)
    expect(tools.map((t) => t.name)).toEqual([TASK_OUTPUT_TOOL_NAME, TASK_STOP_TOOL_NAME])
    const taskOutputTool = createTaskOutputTool(runtime)
    const taskStopTool = tools[1]!

    // 1. Unknown task returns error
    const missing = await Effect.runPromise(
      taskOutputTool.executeRaw(JSON.stringify({ task_id: "nonexistent" }), dummyToolCtx)
    )
    expect(missing.ok).toBe(false)

    // 2. Blocking wait for fast background bash task
    const fastTask = runtime.launchLocalBash({
      command: "printf 'hello-from-bg-task\\n'",
      cwd: tasksDir,
      shell: "/bin/sh",
      shellFlag: "-c"
    })
    const waited = await Effect.runPromise(
      taskOutputTool.executeRaw(
        JSON.stringify({ task_id: fastTask.id, block: true, timeout: 5_000 }),
        dummyToolCtx
      )
    )
    expect(waited.ok).toBe(true)
    const waitedJson = JSON.parse(waited.content) as {
      readonly status: string
      readonly completed: boolean
      readonly timedOut: boolean
      readonly output: string
      readonly exitCode: number
      readonly eof: boolean
    }
    expect(waitedJson.status).toBe("completed")
    expect(waitedJson.completed).toBe(true)
    expect(waitedJson.timedOut).toBe(false)
    expect(waitedJson.exitCode).toBe(0)
    expect(waitedJson.output).toContain("hello-from-bg-task")
    expect(waitedJson.eof).toBe(true)

    // 3. Non-blocking poll + timeout + abort on a longer background bash task
    const slowTask = runtime.launchLocalBash({
      command: "printf 'started\\n'; sleep 5",
      cwd: tasksDir,
      shell: "/bin/sh",
      shellFlag: "-c"
    })

    const polled = await Effect.runPromise(
      taskOutputTool.executeRaw(
        JSON.stringify({ task_id: slowTask.id, block: false }),
        dummyToolCtx
      )
    )
    expect(polled.ok).toBe(true)
    expect(JSON.parse(polled.content).status).toBe("running")
    expect(JSON.parse(polled.content).timedOut).toBe(false)

    const timedOutRes = await Effect.runPromise(
      taskOutputTool.executeRaw(
        JSON.stringify({ task_id: slowTask.id, block: true, timeout: 60 }),
        dummyToolCtx
      )
    )
    expect(timedOutRes.ok).toBe(true)
    expect(JSON.parse(timedOutRes.content).timedOut).toBe(true)
    expect(JSON.parse(timedOutRes.content).status).toBe("running")

    const abortController = new AbortController()
    setTimeout(() => abortController.abort(), 30)
    const abortedRes = await Effect.runPromise(
      taskOutputTool.executeRaw(
        JSON.stringify({ task_id: slowTask.id, block: true, timeout: 5_000 }),
        { ...dummyToolCtx, signal: abortController.signal }
      )
    )
    expect(abortedRes.ok).toBe(true)
    expect(JSON.parse(abortedRes.content).aborted).toBe(true)

    const stopped = await Effect.runPromise(
      taskStopTool.executeRaw(JSON.stringify({ taskId: slowTask.id }), dummyToolCtx)
    )
    expect(stopped.ok).toBe(true)
  })
})

describe("Wave 1J — `WebFetch` Cache, Prompt Extraction & Cross-Host Redirect Detection", () => {
  const publicDns = async () => [{ address: "93.184.216.34" }]

  it("caches fetched URLs for 15 minutes with bounded LRU eviction and runs secondary-model prompt extraction", async () => {
    let nowMs = 1_000_000
    let networkCalls = 0
    const cache = new WebFetchUrlCache({
      ttlMs: 15 * 60 * 1000,
      maxEntries: 2,
      now: () => nowMs
    })

    const extractCalls: Array<{ readonly prompt: string; readonly cached: boolean }> = []
    const tool = createWebFetchTool(
      async (input) => {
        networkCalls += 1
        const u = typeof input === "string" ? input : input.toString()
        return new Response(`<h1>Page</h1><p>Body for ${u}</p>`, {
          status: 200,
          headers: { "content-type": "text/html" }
        })
      },
      {
        lookupImpl: publicDns,
        cache,
        extractWithPrompt: async ({ prompt, content, cached }) => {
          extractCalls.push({ prompt, cached })
          return `Extracted[${prompt}]: ${content.slice(0, 40)}`
        }
      }
    )

    // 1st fetch populates cache
    const first = await Effect.runPromise(
      tool.executeRaw(
        JSON.stringify({ url: "https://docs.example.com/a", prompt: "Summarize" }),
        dummyToolCtx
      )
    )
    expect(first.ok).toBe(true)
    expect(first.content).toContain("Extracted[Summarize]")
    expect(networkCalls).toBe(1)
    expect(extractCalls[0]).toEqual({ prompt: "Summarize", cached: false })

    // 2nd fetch within 15 min hits cache with different prompt (0 extra network calls)
    nowMs += 5 * 60 * 1000
    const second = await Effect.runPromise(
      tool.executeRaw(
        JSON.stringify({ url: "https://docs.example.com/a", prompt: "List endpoints" }),
        dummyToolCtx
      )
    )
    expect(second.ok).toBe(true)
    expect(second.preview).toContain("cached")
    expect(second.content).toContain("Extracted[List endpoints]")
    expect(networkCalls).toBe(1)
    expect(extractCalls[1]).toEqual({ prompt: "List endpoints", cached: true })

    // LRU eviction: add /b and /c with maxEntries=2 -> /a evicted (after touching /b? no, /a is oldest)
    await Effect.runPromise(
      tool.executeRaw(JSON.stringify({ url: "https://docs.example.com/b" }), dummyToolCtx)
    )
    await Effect.runPromise(
      tool.executeRaw(JSON.stringify({ url: "https://docs.example.com/c" }), dummyToolCtx)
    )
    expect(cache.size).toBe(2)
    expect(cache.getStats().evictions).toBe(1)

    // Advance past 15-min TTL -> /c expires and refetches
    nowMs += 16 * 60 * 1000
    const beforeCalls = networkCalls
    await Effect.runPromise(
      tool.executeRaw(JSON.stringify({ url: "https://docs.example.com/c" }), dummyToolCtx)
    )
    expect(networkCalls).toBe(beforeCalls + 1)
  })

  it("detects cross-host redirects instead of blindly following, while preserving SSRF checks & same-host follows", async () => {
    expect(
      isCrossHostRedirect(new URL("https://a.example/x"), new URL("https://a.example/y"))
    ).toBe(false)
    expect(
      isCrossHostRedirect(new URL("http://a.example/x"), new URL("https://a.example/x"))
    ).toBe(false)
    expect(
      isCrossHostRedirect(new URL("https://a.example/x"), new URL("https://b.example/y"))
    ).toBe(true)
    expect(
      isCrossHostRedirect(new URL("https://a.example/x"), new URL("http://a.example/x"))
    ).toBe(true)

    const visited: Array<string> = []
    const fetchMock: typeof fetch = async (input) => {
      const u = typeof input === "string" ? input : input.toString()
      visited.push(u)
      if (u === "https://a.example/cross") {
        return new Response("", {
          status: 302,
          headers: { location: "https://b.example/target" }
        })
      }
      if (u === "https://a.example/ssrf") {
        return new Response("", {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data" }
        })
      }
      if (u === "http://a.example/upgrade") {
        return new Response("", {
          status: 301,
          headers: { location: "https://a.example/upgraded" }
        })
      }
      return new Response(`final:${u}`, { status: 200, headers: { "content-type": "text/plain" } })
    }

    const tool = createWebFetchTool(fetchMock, { lookupImpl: publicDns, cache: false })

    // Cross-host redirect returns structured re-approval notice and does NOT fetch b.example
    const cross = await Effect.runPromise(
      tool.executeRaw(JSON.stringify({ url: "https://a.example/cross" }), dummyToolCtx)
    )
    expect(cross.ok).toBe(false)
    expect(cross.preview).toBe("redirect -> b.example")
    const notice = JSON.parse(cross.content) as {
      readonly redirectRequired: boolean
      readonly reason: string
      readonly fromHost: string
      readonly toHost: string
      readonly toUrl: string
    }
    expect(notice.redirectRequired).toBe(true)
    expect(notice.reason).toBe("cross_host_redirect")
    expect(notice.fromHost).toBe("a.example")
    expect(notice.toHost).toBe("b.example")
    expect(notice.toUrl).toBe("https://b.example/target")
    expect(visited).toEqual(["https://a.example/cross"])

    // SSRF redirect STILL fails with private host blocked (before cross-host check)
    const ssrf = await Effect.runPromise(
      tool.executeRaw(JSON.stringify({ url: "https://a.example/ssrf" }), dummyToolCtx)
    )
    expect(ssrf.ok).toBe(false)
    expect(ssrf.preview).toBe("private host blocked")

    // Same-host http -> https upgrade auto-follows
    const upgraded = await Effect.runPromise(
      tool.executeRaw(JSON.stringify({ url: "http://a.example/upgrade" }), dummyToolCtx)
    )
    expect(upgraded.ok).toBe(true)
    expect(upgraded.content).toContain("final:https://a.example/upgraded")

    // Explicit `onCrossHostRedirect` approval allows following
    const approvedTool = createWebFetchTool(fetchMock, {
      lookupImpl: publicDns,
      cache: false,
      onCrossHostRedirect: (info) => info.toHost === "b.example"
    })
    const approved = await Effect.runPromise(
      approvedTool.executeRaw(JSON.stringify({ url: "https://a.example/cross" }), dummyToolCtx)
    )
    expect(approved.ok).toBe(true)
    expect(approved.content).toContain("final:https://b.example/target")
  })
})

describe("Wave 1J — `WebSearch` Domain Filters (`allowed_domains`, `blocked_domains`)", () => {
  it("normalizes domains and honors subdomains cleanly without suffix spoofing", () => {
    expect(normalizeSearchDomain("https://Docs.Example.com/api")).toBe("docs.example.com")
    expect(normalizeSearchDomain("*.example.com")).toBe("example.com")
    expect(matchesSearchDomain("https://docs.example.com/guide", "example.com")).toBe(true)
    expect(matchesSearchDomain("https://example.com/", "example.com")).toBe(true)
    expect(matchesSearchDomain("https://evil-example.com/", "example.com")).toBe(false)
    expect(matchesSearchDomain("https://example.com/", "docs.example.com")).toBe(false)
  })

  it("filters results by allowed_domains and blocked_domains (blocklist takes precedence)", async () => {
    const sampleItems = [
      { title: "Root", url: "https://example.com/home", snippet: "root" },
      { title: "Docs", url: "https://docs.example.com/v2", snippet: "docs" },
      { title: "Forum", url: "https://forum.example.com/thread", snippet: "forum" },
      { title: "Spoof", url: "https://badexample.com/phish", snippet: "spoof" },
      { title: "Other", url: "https://other.org/page", snippet: "other" }
    ]

    const filtered = filterWebSearchResultsByDomains(sampleItems, {
      allowedDomains: ["example.com"],
      blockedDomains: ["forum.example.com"]
    })
    expect(filtered.map((i) => i.title)).toEqual(["Root", "Docs"])

    let forwardedAllowed: ReadonlyArray<string> | undefined
    let forwardedBlocked: ReadonlyArray<string> | undefined
    const tool = createWebSearchWorkspaceTool({
      providers: [
        {
          id: "mock",
          query: async ({ allowedDomains, blockedDomains }) => {
            forwardedAllowed = allowedDomains
            forwardedBlocked = blockedDomains
            return sampleItems
          }
        }
      ],
      preferredOrder: ["mock"]
    })

    const res = await Effect.runPromise(
      tool.executeRaw(
        JSON.stringify({
          query: "effect schema",
          allowed_domains: ["https://example.com/"],
          blocked_domains: ["forum.example.com"]
        }),
        dummyToolCtx
      )
    )
    expect(res.ok).toBe(true)
    expect(forwardedAllowed).toEqual(["example.com"])
    expect(forwardedBlocked).toEqual(["forum.example.com"])
    expect(res.content).toContain("https://example.com/home")
    expect(res.content).toContain("https://docs.example.com/v2")
    expect(res.content).not.toContain("forum.example.com")
    expect(res.content).not.toContain("badexample.com")
    expect(res.content).not.toContain("other.org")
  })
})
