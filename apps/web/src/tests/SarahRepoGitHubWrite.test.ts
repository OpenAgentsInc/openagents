import { Effect, Option } from "effect"
import { describe, expect, it } from "vitest"
import { executeSarahCloudAgentTool } from "../server/SarahCloudAgentBridge.ts"
import {
  buildUnifiedDiffPatch,
  executeSarahGitHubRepoTool,
  formatNumberedCodePreview
} from "../server/SarahRepoGitHubWrite.ts"

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  })
}

describe("SarahRepoGitHubWrite voice coding tools", () => {
  it("returns needsGitHubAuth when edit_repo_file is called without a GitHub token", async () => {
    const out = await executeSarahGitHubRepoTool({
      toolName: "edit_repo_file",
      args: {
        repoSlug: "OpenAgentsInc/openagents",
        filePath: "apps/web/src/client/pages/SarahEp289Page.ts",
        targetText: "Talk",
        replacementText: "Speak"
      },
      currentView: null,
      githubAccessToken: null
    })
    expect(out.handled).toBe(true)
    expect(out.ok).toBe(false)
    expect(out.result["needsGitHubAuth"]).toBe(true)
  })

  it("auto-creates branch, commits targetText edit, opens PR, and merges PR via GitHub API", async () => {
    const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = []
    let branchCreated = false
    const originalFile = "const a = 1\nconst label = \"Talk\"\nconst b = 2\n"

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? "GET").toUpperCase()
      const body =
        typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined
      calls.push({ method, url, ...(body ? { body } : {}) })

      if (method === "GET" && url === "https://api.github.com/repos/OpenAgentsInc/openagents") {
        return jsonRes({ default_branch: "main" })
      }
      if (method === "GET" && url.endsWith("/git/ref/heads/sarah/tweak-label")) {
        return branchCreated ? jsonRes({ object: { sha: "base111" } }) : jsonRes({ message: "Not Found" }, 404)
      }
      if (method === "GET" && url.endsWith("/git/ref/heads/main")) {
        return jsonRes({ object: { sha: "base111" } })
      }
      if (method === "POST" && url.endsWith("/git/refs")) {
        branchCreated = true
        return jsonRes({ ref: body?.["ref"], object: { sha: "base111" } }, 201)
      }
      if (method === "GET" && url.includes("/contents/apps/web/src/client/pages/SarahEp289Page.ts")) {
        return jsonRes({
          sha: "fileSha999",
          content: Buffer.from(originalFile, "utf8").toString("base64")
        })
      }
      if (method === "PUT" && url.endsWith("/contents/apps/web/src/client/pages/SarahEp289Page.ts")) {
        return jsonRes({
          commit: {
            sha: "commitabc123456",
            html_url: "https://github.com/OpenAgentsInc/openagents/commit/commitabc123456"
          }
        })
      }
      if (method === "POST" && url.endsWith("/pulls")) {
        return jsonRes(
          {
            number: 42,
            html_url: "https://github.com/OpenAgentsInc/openagents/pull/42",
            title: body?.["title"]
          },
          201
        )
      }
      if (method === "PUT" && url.endsWith("/pulls/42/merge")) {
        return jsonRes({
          merged: true,
          sha: "mergesha7890123",
          message: "Pull Request successfully merged"
        })
      }
      return jsonRes({ message: `Unhandled ${method} ${url}` }, 404)
    }

    const editOut = await executeSarahGitHubRepoTool({
      toolName: "edit_repo_file",
      args: {
        repoSlug: "OpenAgentsInc/openagents",
        filePath: "apps/web/src/client/pages/SarahEp289Page.ts",
        branch: "sarah/tweak-label",
        targetText: 'const label = "Talk"',
        replacementText: 'const label = "Speak"',
        commitMessage: "feat(sarah): tweak button label"
      },
      currentView: null,
      githubAccessToken: "gho_test_token",
      githubLogin: "christopherdavid",
      fetchImpl: mockFetch
    })

    expect(editOut.ok).toBe(true)
    expect(editOut.result["createdBranch"]).toBe(true)
    expect(editOut.result["shortSha"]).toBe("commita")
    expect(editOut.nextView?.activeFileContent).toContain('const label = "Speak"')
    expect(editOut.nextView?.lastCommitSha).toBe("commitabc123456")
    expect(editOut.nextView?.lastCommitPatch).toContain('@@ -1,3 +1,3 @@')
    expect(editOut.nextView?.lastCommitPatch).toContain('-const label = "Talk"')
    expect(editOut.nextView?.lastCommitPatch).toContain('+const label = "Speak"')
    expect(editOut.nextView?.lastCommitAdditions).toBe(1)
    expect(editOut.nextView?.lastCommitDeletions).toBe(1)

    const directDiff = buildUnifiedDiffPatch("a.ts", "one\ntwo\nthree", "one\ntwo-edited\nthree\nfour")
    expect(directDiff.added).toBe(2)
    expect(directDiff.removed).toBe(1)
    expect(directDiff.patch).toContain("-two")
    expect(directDiff.patch).toContain("+two-edited")
    expect(directDiff.patch).toContain("+four")

    const putCall = calls.find((c) => c.method === "PUT" && c.url.includes("/contents/"))
    expect(putCall?.body?.["branch"]).toBe("sarah/tweak-label")
    expect(putCall?.body?.["sha"]).toBe("fileSha999")

    const prOut = await executeSarahGitHubRepoTool({
      toolName: "create_pull_request",
      args: {
        headBranch: "sarah/tweak-label",
        title: "Tweak Talk label"
      },
      currentView: editOut.nextView,
      githubAccessToken: "gho_test_token",
      fetchImpl: mockFetch
    })
    expect(prOut.ok).toBe(true)
    expect(prOut.result["prNumber"]).toBe(42)
    expect(prOut.nextView?.lastPrState).toBe("open")

    const mergeOut = await executeSarahGitHubRepoTool({
      toolName: "merge_pull_request",
      args: { prNumber: 42 },
      currentView: prOut.nextView,
      githubAccessToken: "gho_test_token",
      fetchImpl: mockFetch
    })
    expect(mergeOut.ok).toBe(true)
    expect(mergeOut.result["merged"]).toBe(true)
    expect(mergeOut.nextView?.lastPrState).toBe("merged")
    expect(mergeOut.nextView?.branch).toBe("main")
  })

  it("supports line-range edits via startLine/endLine and formats numbered code previews", async () => {
    const sample = "line1\nline2\nline3\nline4"
    const preview = formatNumberedCodePreview(sample, 2, 100)
    expect(preview.text).toBe("2: line2\n3: line3\n4: line4")
    expect(preview.totalLines).toBe(4)

    let committedText = ""
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? "GET").toUpperCase()
      if (method === "GET" && url === "https://api.github.com/repos/OpenAgentsInc/openagents") {
        return jsonRes({ default_branch: "main" })
      }
      if (method === "GET" && url.includes("/contents/README.md")) {
        return jsonRes({
          sha: "sha123",
          content: Buffer.from(sample, "utf8").toString("base64")
        })
      }
      if (method === "PUT" && url.endsWith("/contents/README.md")) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>
        committedText = Buffer.from(String(body["content"]), "base64").toString("utf8")
        return jsonRes({ commit: { sha: "deadbeef", html_url: "https://github.com/OpenAgentsInc/openagents/commit/deadbeef" } })
      }
      return jsonRes({ message: "Not Found" }, 404)
    }

    const res = await executeSarahGitHubRepoTool({
      toolName: "edit_repo_file",
      args: {
        repoSlug: "OpenAgentsInc/openagents",
        filePath: "README.md",
        startLine: 2,
        endLine: 3,
        replacementText: "patched2\npatched3"
      },
      currentView: null,
      githubAccessToken: "gho_test_token",
      fetchImpl: mockFetch
    })
    expect(res.ok).toBe(true)
    expect(committedText).toBe("line1\npatched2\npatched3\nline4")
  })

  it("bridges Sarah cloud agent tools to real SessionHub, DesktopHostHub, and WorkerBackend", async () => {
    const unauth = await Effect.runPromise(
      executeSarahCloudAgentTool({
        deps: {
          sessionHub: Option.none(),
          eventStore: Option.none(),
          desktopHub: Option.none(),
          workerBackend: Option.none()
        },
        principal: null,
        origin: "https://openagents.com",
        toolName: "run_coding_agent",
        args: { task: "Fix tests" },
        linkedConversationId: null,
        defaultRepoSlug: null
      })
    )
    expect(unauth.ok).toBe(false)
    expect(unauth.result["needsSignIn"]).toBe(true)

    let startedTask = ""
    let steeredTask = ""
    let status: "idle" | "running" = "idle"
    const makeSnap = (sessionId: string) =>
      ({
        sessionId,
        seq: 1,
        status,
        activeTurn: 1,
        title: "Fix tests",
        cwd: "OpenAgentsInc/openagents",
        model: "google/gemini-4-neon",
        executionTarget: "cloud",
        messages: [
          { id: "m1", role: "user", turn: 1, thinking: "", text: startedTask || "Fix tests", tools: [] },
          {
            id: "m2",
            role: "assistant",
            turn: 1,
            thinking: "",
            text: "Running vitest now.",
            tools: [{ id: "t1", kind: "command", command: "vitest run", path: "", found: true, exit: null, timedOut: false, output: "" }]
          }
        ],
        pendingPermit: null,
        todos: [],
        stats: null
      }) as any

    const fakeDeps: any = {
      sessionHub: Option.some({
        getSnapshot: (id: string) => Effect.succeed(makeSnap(id)),
        startTurn: (id: string, req: { readonly task: string }) => {
          startedTask = req.task
          status = "running"
          return Effect.succeed(makeSnap(id))
        },
        steer: (id: string, req: { readonly steer: string }) => {
          steeredTask = req.steer
          return Effect.succeed(makeSnap(id))
        },
        stop: (id: string) => {
          status = "idle"
          return Effect.succeed(makeSnap(id))
        }
      }),
      eventStore: Option.some({
        createConversation: (_acct: string, req: { readonly id?: string }) =>
          Effect.succeed({ id: req.id ?? "conv_test_1" }),
        listConversations: () =>
          Effect.succeed([
            { id: "conv_test_1", title: "Fix tests", workspace: "OpenAgentsInc/openagents", executionTarget: "cloud" }
          ])
      }),
      desktopHub: Option.some({
        listHosts: () =>
          Effect.succeed({
            hosts: [{ id: "host_mac_1", label: "Chris Mac", hostname: "mac.local", platform: "darwin", online: true }],
            audit: []
          })
      }),
      workerBackend: Option.some({
        workspace: {
          getDiff: () =>
            Effect.succeed({
              files: [
                {
                  path: "apps/web/src/client/pages/SarahEp289Page.ts",
                  additions: 12,
                  deletions: 4,
                  patch: "@@ -1,2 +1,2 @@\n-old\n+new"
                }
              ]
            })
        }
      })
    }

    const principal = { accountId: "acct_1", kind: "person" as const, label: "Chris" }

    const listed = await Effect.runPromise(
      executeSarahCloudAgentTool({
        deps: fakeDeps,
        principal,
        origin: "https://openagents.com",
        toolName: "list_sessions_and_machines",
        args: {},
        linkedConversationId: null,
        defaultRepoSlug: "OpenAgentsInc/openagents"
      })
    )
    expect(listed.ok).toBe(true)
    expect(listed.liveSessionView?.machines).toHaveLength(1)
    expect(listed.liveSessionView?.recentSessions).toHaveLength(1)

    const started = await Effect.runPromise(
      executeSarahCloudAgentTool({
        deps: fakeDeps,
        principal,
        origin: "https://openagents.com",
        toolName: "run_coding_agent",
        args: { task: "Add unit test", repoSlug: "OpenAgentsInc/openagents" },
        linkedConversationId: null,
        defaultRepoSlug: null
      })
    )
    expect(started.ok).toBe(true)
    expect(startedTask).toBe("Add unit test")
    expect(started.liveSessionView?.status).toBe("running")
    expect(started.liveSessionView?.diffFiles).toHaveLength(1)

    const steered = await Effect.runPromise(
      executeSarahCloudAgentTool({
        deps: fakeDeps,
        principal,
        origin: "https://openagents.com",
        toolName: "run_coding_agent",
        args: { task: "Also run check:ui" },
        linkedConversationId: started.linkedConversationId,
        defaultRepoSlug: null
      })
    )
    expect(steered.ok).toBe(true)
    expect(steeredTask).toBe("Also run check:ui")
    expect(steered.result["steered"]).toBe(true)

    const stopped = await Effect.runPromise(
      executeSarahCloudAgentTool({
        deps: fakeDeps,
        principal,
        origin: "https://openagents.com",
        toolName: "stop_coding_agent",
        args: {},
        linkedConversationId: started.linkedConversationId,
        defaultRepoSlug: null
      })
    )
    expect(stopped.ok).toBe(true)
    expect(stopped.liveSessionView?.status).toBe("idle")
  })
})
