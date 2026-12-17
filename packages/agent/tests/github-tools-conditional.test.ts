import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildGitHubTools,
  GITHUB_TOOL_NAMES,
  OpenAgentsEngine,
  QWEN4_LOCAL_MODEL_OPTION_ID,
  redactGitHubSecrets,
  validateGitHubOwnerOrRepo
} from "../src/index.ts"

const cleanupDirs: Array<string> = []
afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

const mkGitWorkspace = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  fs.mkdirSync(path.join(dir, "src"), { recursive: true })
  fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const ready = true;\n", "utf8")
  execFileSync("git", ["init", "-q"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "gh-test@openagents.local"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "GitHub Test"], { cwd: dir })
  execFileSync("git", ["add", "."], { cwd: dir })
  execFileSync("git", ["commit", "-qm", "init"], { cwd: dir })
  return dir
}

const createMockGitHubApiServer = async (expectedToken: string) => {
  const requests: Array<{
    readonly method: string
    readonly url: string
    readonly authHeader: string
    readonly body: Record<string, unknown> | null
  }> = []

  const server = http.createServer((req, res) => {
    let raw = ""
    req.on("data", (chunk) => {
      raw += String(chunk)
    })
    req.on("end", () => {
      const authHeader = String(req.headers["authorization"] ?? "")
      const urlObj = new URL(req.url ?? "/", "http://127.0.0.1")
      let parsedBody: Record<string, unknown> | null = null
      if (raw.trim().length > 0) {
        try {
          parsedBody = JSON.parse(raw) as Record<string, unknown>
        } catch {
          parsedBody = null
        }
      }
      requests.push({
        method: req.method ?? "GET",
        url: urlObj.pathname + urlObj.search,
        authHeader,
        body: parsedBody
      })

      if (authHeader !== `Bearer ${expectedToken}`) {
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ message: `Bad credentials for ${authHeader}` }))
        return
      }

      if (urlObj.pathname === "/user") {
        res.writeHead(200, {
          "content-type": "application/json",
          "x-oauth-scopes": "repo, read:user"
        })
        res.end(JSON.stringify({ login: "octocat", name: "The Octocat", email: "octo@github.com" }))
        return
      }

      if (urlObj.pathname === "/user/repos" || urlObj.pathname === "/users/octocat/repos") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify([
            {
              full_name: "octocat/hello-world",
              private: false,
              default_branch: "main",
              stargazers_count: 42,
              description: "Demo repo"
            }
          ])
        )
        return
      }

      if (urlObj.pathname === "/repos/octocat/hello-world") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            full_name: "octocat/hello-world",
            private: false,
            default_branch: "main",
            description: "Demo repo",
            stargazers_count: 42,
            forks_count: 7,
            open_issues_count: 3,
            html_url: "https://github.com/octocat/hello-world"
          })
        )
        return
      }

      if (urlObj.pathname === "/repos/octocat/hello-world/contents") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify([
            { type: "dir", path: "src", name: "src", size: 0 },
            { type: "file", path: "README.md", name: "README.md", size: 28 }
          ])
        )
        return
      }

      if (urlObj.pathname === "/repos/octocat/hello-world/contents/README.md") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            type: "file",
            path: "README.md",
            encoding: "base64",
            content: Buffer.from("# Hello World\nGitHub tools work!\n", "utf8").toString("base64")
          })
        )
        return
      }

      if (urlObj.pathname === "/repos/octocat/hello-world/issues" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify([
            {
              number: 11,
              state: "open",
              title: "First real issue",
              user: { login: "octocat" },
              labels: [{ name: "bug" }]
            },
            {
              number: 12,
              state: "open",
              title: "PR disguised in issues endpoint",
              pull_request: { url: "https://api.github.com/repos/octocat/hello-world/pulls/12" }
            }
          ])
        )
        return
      }

      if (urlObj.pathname === "/repos/octocat/hello-world/issues" && req.method === "POST") {
        res.writeHead(201, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            number: 99,
            title: parsedBody?.["title"] ?? "Untitled",
            html_url: "https://github.com/octocat/hello-world/issues/99"
          })
        )
        return
      }

      if (urlObj.pathname === "/repos/octocat/hello-world/issues/11") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            number: 11,
            state: "open",
            title: "First real issue",
            body: "Detailed bug report body.",
            user: { login: "octocat" },
            html_url: "https://github.com/octocat/hello-world/issues/11"
          })
        )
        return
      }

      if (urlObj.pathname === "/repos/octocat/hello-world/issues/11/comments") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify([
            {
              user: { login: "reviewer" },
              created_at: "2026-12-12T00:00:00Z",
              body: "Reproduced locally."
            }
          ])
        )
        return
      }

      if (urlObj.pathname === "/repos/octocat/hello-world/pulls") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify([
            {
              number: 5,
              state: "open",
              draft: false,
              title: "Add GitHub connector",
              user: { login: "octocat" },
              head: { ref: "feat/gh" },
              base: { ref: "main" }
            }
          ])
        )
        return
      }

      if (urlObj.pathname === "/repos/octocat/hello-world/pulls/5") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            number: 5,
            state: "open",
            merged: false,
            draft: false,
            title: "Add GitHub connector",
            body: "Wires conditional GitHub tools.",
            user: { login: "octocat" },
            head: { ref: "feat/gh" },
            base: { ref: "main" },
            additions: 120,
            deletions: 4,
            changed_files: 1,
            html_url: "https://github.com/octocat/hello-world/pull/5"
          })
        )
        return
      }

      if (urlObj.pathname === "/repos/octocat/hello-world/pulls/5/files") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify([
            { filename: "src/githubTools.ts", status: "added", additions: 120, deletions: 4 }
          ])
        )
        return
      }

      if (urlObj.pathname === "/search/code") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            total_count: 1,
            items: [
              {
                path: "src/githubTools.ts",
                html_url: "https://github.com/octocat/hello-world/blob/main/src/githubTools.ts",
                repository: { full_name: "octocat/hello-world" }
              }
            ]
          })
        )
        return
      }

      res.writeHead(404, { "content-type": "application/json" })
      res.end(JSON.stringify({ message: "Not Found" }))
    })
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as AddressInfo).port
  return {
    apiBaseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

const createScriptedQwen4Server = async (scriptedSteps: ReadonlyArray<string>) => {
  const capturedBodies: Array<Record<string, unknown>> = []
  let idx = 0
  const srv = http.createServer((req, res) => {
    if (req.url?.includes("/prefix-prewarm") || req.url?.includes("/workspace-context")) {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true }))
      return
    }
    let raw = ""
    req.on("data", (c) => {
      raw += String(c)
    })
    req.on("end", () => {
      try {
        capturedBodies.push(JSON.parse(raw) as Record<string, unknown>)
      } catch {
        // ignore
      }
      const reply = scriptedSteps[idx] ?? "Done."
      idx += 1
      res.writeHead(200, { "content-type": "text/event-stream" })
      const chunk = {
        id: `chatcmpl_gh_${idx}`,
        object: "chat.completion.chunk",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: reply },
            finish_reason: "stop"
          }
        ],
        usage: { prompt_tokens: 280, completion_tokens: 32, total_tokens: 312 }
      }
      res.write(`data: ${JSON.stringify(chunk)}\n\n`)
      res.write("data: [DONE]\n\n")
      res.end()
    })
  })
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
  const port = (srv.address() as AddressInfo).port
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    capturedBodies,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve()))
  }
}

describe("User-token-gated GitHub tools (@openagentsinc/agent)", () => {
  it("executes all 10 basic GitHub tools, validates slugs, and scrubs token secrets from errors", async () => {
    const secretToken = "ghp_testSecretTokenValue9876543210"
    const ghMock = await createMockGitHubApiServer(secretToken)
    let currentToken: string | null = secretToken

    try {
      const tools = buildGitHubTools({
        getGitHubAuth: () =>
          currentToken ? { token: currentToken, login: "octocat", apiBaseUrl: ghMock.apiBaseUrl } : null
      })
      expect(tools.map((t) => t.name)).toEqual([...GITHUB_TOOL_NAMES])

      const byName = new Map(tools.map((t) => [t.name, t]))
      const fakeCtx = { sessionID: "sess_1" } as any

      const runToolText = async (name: string, input: Record<string, unknown>): Promise<string> => {
        const res = await Effect.runPromise(byName.get(name)!.execute(input, fakeCtx))
        if (!Array.isArray(res.content)) return String(res.content ?? "")
        return res.content.map((c) => ("text" in c ? c.text : "")).join("\n")
      }

      expect(await runToolText("github_list_repos", {})).toContain("octocat/hello-world")
      expect(await runToolText("github_get_repo", { owner: "octocat", repo: "hello-world" })).toContain(
        "Stars: 42"
      )
      expect(
        await runToolText("github_view_folder", { owner: "octocat", repo: "hello-world", path: "/" })
      ).toContain("[file] README.md")
      expect(
        await runToolText("github_view_file", {
          owner: "octocat",
          repo: "hello-world",
          path: "README.md"
        })
      ).toContain("GitHub tools work!")

      const issuesOut = await runToolText("github_list_issues", {
        owner: "octocat",
        repo: "hello-world"
      })
      expect(issuesOut).toContain("#11 (open) First real issue")
      expect(issuesOut).not.toContain("#12")

      expect(
        await runToolText("github_get_issue", {
          owner: "octocat",
          repo: "hello-world",
          issueNumber: 11
        })
      ).toContain("Reproduced locally.")

      expect(
        await runToolText("github_create_issue", {
          owner: "octocat",
          repo: "hello-world",
          title: "Shipped GitHub tools",
          body: "Verified end-to-end"
        })
      ).toContain("Created issue #99")

      expect(
        await runToolText("github_list_pull_requests", {
          owner: "octocat",
          repo: "hello-world"
        })
      ).toContain("#5 [open] Add GitHub connector")

      expect(
        await runToolText("github_get_pull_request", {
          owner: "octocat",
          repo: "hello-world",
          pullNumber: 5
        })
      ).toContain("src/githubTools.ts")

      expect(
        await runToolText("github_search_code", {
          query: "buildGitHubTools",
          owner: "octocat",
          repo: "hello-world"
        })
      ).toContain("octocat/hello-world:src/githubTools.ts")

      expect(() => validateGitHubOwnerOrRepo("../etc", "owner")).toThrow(/Invalid GitHub owner/)
      expect(redactGitHubSecrets(`Auth failed for ${secretToken}`, secretToken)).not.toContain(
        secretToken
      )

      // Fails closed when token is removed
      currentToken = null
      await expect(
        Effect.runPromise(byName.get("github_list_repos")!.execute({}, fakeCtx))
      ).rejects.toThrow(/no GitHub token is configured/)
    } finally {
      await ghMock.close()
    }
  })

  it("excludes github_* tools when disconnected, enables and executes them when token is set, and disables them again on disconnect", async () => {
    const ws = mkGitWorkspace("oa-gh-engine-")
    const secretToken = "ghp_liveEngineToken1234567890abcdef"
    const ghMock = await createMockGitHubApiServer(secretToken)
    const llmMock = await createScriptedQwen4Server([
      // Turn 1 (disconnected): no github_* tools should be passed to model
      "GitHub connector is not configured yet.",
      // Turn 2 Step 1 (connected): model invokes github_view_folder at "/" + github_view_file
      [
        "<tool_call>",
        "<function=github_view_folder>",
        "<parameter=owner>octocat</parameter>",
        "<parameter=repo>hello-world</parameter>",
        "<parameter=path>/</parameter>",
        "</function>",
        "</tool_call>",
        "<tool_call>",
        "<function=github_view_file>",
        "<parameter=owner>octocat</parameter>",
        "<parameter=repo>hello-world</parameter>",
        "<parameter=path>README.md</parameter>",
        "</function>",
        "</tool_call>"
      ].join("\n"),
      // Turn 2 Step 2: model summarizes fetched GitHub file
      "Read octocat/hello-world/README.md: GitHub tools work!",
      // Turn 3 (disconnected again): github_* tools removed immediately
      "GitHub tools are now disabled."
    ])

    const engine = new OpenAgentsEngine({
      cwd: ws,
      configDir: path.join(ws, ".opencode-cfg"),
      sessionsDir: path.join(ws, ".oa-sessions"),
      storesDir: path.join(ws, ".oa-stores"),
      searchDbPath: path.join(ws, ".oa-search", "conversations.db"),
      projectsDir: path.join(ws, ".oa-projects"),
      indexDir: path.join(ws, ".oa-index"),
      databasePath: ":memory:",
      psionic: {
        ensureServerBaseUrl: async () => llmMock.baseUrl,
        getContextLimit: () => 262_144,
        ensureQwen4ServerBaseUrl: async () => llmMock.baseUrl
      }
    })

    try {
      await engine.start()
      expect(engine.hasGitHubToken()).toBe(false)

      // Turn 1: Disconnected -> ZERO github_* tools in request tools array
      await engine.sendPrompt("Do you have GitHub tools enabled?", {
        model: QWEN4_LOCAL_MODEL_OPTION_ID
      })
      await engine.waitForIdle()

      const turn1Tools =
        (llmMock.capturedBodies[0]?.["tools"] as ReadonlyArray<{ function?: { name?: string } }>) ??
        []
      const turn1Names = turn1Tools.map((t) => t.function?.name ?? "")
      for (const ghName of GITHUB_TOOL_NAMES) {
        expect(turn1Names).not.toContain(ghName)
      }

      // User adds GitHub token in Settings -> Connectors
      engine.setGitHubToken(secretToken, {
        login: "octocat",
        apiBaseUrl: ghMock.apiBaseUrl
      })
      expect(engine.hasGitHubToken()).toBe(true)

      // Turn 2: Connected -> ALL 10 github_* tools are passed to model and execute live!
      await engine.sendPrompt("Inspect octocat/hello-world root and README.md.", {
        model: QWEN4_LOCAL_MODEL_OPTION_ID
      })
      await engine.waitForIdle()

      const turn2Step1Tools =
        (llmMock.capturedBodies[1]?.["tools"] as ReadonlyArray<{ function?: { name?: string } }>) ??
        []
      const turn2Names = turn2Step1Tools.map((t) => t.function?.name ?? "")
      for (const ghName of GITHUB_TOOL_NAMES) {
        expect(turn2Names).toContain(ghName)
      }

      const turn2Step2BodyJson = JSON.stringify(llmMock.capturedBodies[2] ?? {})
      expect(turn2Step2BodyJson).toContain("[GitHub Connector Updated]")
      expect(turn2Step2BodyJson).toContain("GitHub tools work!")
      expect(turn2Step2BodyJson).not.toContain(secretToken)
      expect(ghMock.requests.some((r) => r.url.startsWith("/repos/octocat/hello-world/contents"))).toBe(
        true
      )

      // User disconnects GitHub token in Settings -> Connectors
      engine.setGitHubToken(null)
      expect(engine.hasGitHubToken()).toBe(false)

      // Turn 3: Disconnected -> ZERO github_* tools passed to model
      await engine.sendPrompt("Check GitHub status after disconnect.", {
        model: QWEN4_LOCAL_MODEL_OPTION_ID
      })
      await engine.waitForIdle()

      const turn3Tools =
        (llmMock.capturedBodies[3]?.["tools"] as ReadonlyArray<{ function?: { name?: string } }>) ??
        []
      const turn3Names = turn3Tools.map((t) => t.function?.name ?? "")
      for (const ghName of GITHUB_TOOL_NAMES) {
        expect(turn3Names).not.toContain(ghName)
      }
    } finally {
      await engine.close()
      await llmMock.close()
      await ghMock.close()
    }
  })
})
