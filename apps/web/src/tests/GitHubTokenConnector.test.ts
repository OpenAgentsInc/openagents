import http from "node:http"
import type { AddressInfo } from "node:net"
import { GITHUB_TOOL_NAMES } from "@openagentsinc/agent/tools/githubTools.ts"
import { Effect, Layer, Redacted } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const prevGitHubApiBaseUrl = process.env["GITHUB_API_BASE_URL"]

afterEach(() => {
  if (prevGitHubApiBaseUrl === undefined) {
    delete process.env["GITHUB_API_BASE_URL"]
  } else {
    process.env["GITHUB_API_BASE_URL"] = prevGitHubApiBaseUrl
  }
})

describe("GitHub Personal Access Token Connector Routes (/api/integrations/github/token)", () => {
  it("verifies PAT against GitHub /user, stores encrypted without leaking secret bytes, and toggles toolsEnabled on save/delete", async () => {
    const validToken = "ghp_validConnectorSecret1234567890"
    const ghServer = http.createServer((req, res) => {
      const auth = String(req.headers["authorization"] ?? "")
      if (req.url === "/user" && auth === `Bearer ${validToken}`) {
        res.writeHead(200, {
          "content-type": "application/json",
          "x-oauth-scopes": "repo, read:user"
        })
        res.end(
          JSON.stringify({
            login: "octocat",
            name: "The Octocat",
            email: "octocat@github.com"
          })
        )
        return
      }
      res.writeHead(401, { "content-type": "application/json" })
      res.end(JSON.stringify({ message: "Bad credentials" }))
    })

    await new Promise<void>((resolve) => ghServer.listen(0, "127.0.0.1", () => resolve()))
    const port = (ghServer.address() as AddressInfo).port
    process.env["GITHUB_API_BASE_URL"] = `http://127.0.0.1:${port}`

    const ghStore = GitHubConnectionStore.makeMemory({
      encryptionKey: Buffer.alloc(32, 0x42).toString("base64")
    })

    const appLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(
                Auth,
                Auth.make({
                  mode: "dev",
                  sessionSecret: "test_secret_32_bytes_minimum_padding!!",
                  apiTokens: new Map(),
                  defaultDevAccount: "acct_local_dev"
                })
              ),
              Layer.succeed(GitHubConnectionStore, ghStore),
              SessionEventStore.layerMemory,
              EnvironmentStore.layerMemory,
              Layer.succeed(
                WorkerBackend,
                WorkerBackend.makeRemote({
                  baseUrl: "https://sandbox.test",
                  token: "sbx_tok",
                  fetchImpl: async () => new Response("{}", { status: 200 })
                })
              ),
              WorkspaceService.layerFromEnv
            )
          )
        )
      ),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(appLayer)
    try {
      // 1. Initially disconnected -> toolsEnabled: false
      const getInitial = await handler(
        new Request("http://localhost/api/integrations/github/token")
      )
      expect(getInitial.status).toBe(200)
      const initialJson = (await getInitial.json()) as Record<string, unknown>
      expect(initialJson).toMatchObject({
        ok: true,
        connected: false,
        login: null,
        toolsEnabled: false,
        toolNames: []
      })

      // 2. Invalid token -> rejected with 401 and NOT stored
      const postBad = await handler(
        new Request("http://localhost/api/integrations/github/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: "ghp_invalidToken0000000000" })
        })
      )
      expect(postBad.status).toBe(401)
      const badJson = (await postBad.json()) as Record<string, unknown>
      expect(String(badJson["error"] ?? "")).toContain("Invalid or expired GitHub token")

      // 3. Valid token -> verified, encrypted in store, toolsEnabled: true
      const postGood = await handler(
        new Request("http://localhost/api/integrations/github/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: validToken })
        })
      )
      expect(postGood.status).toBe(200)
      const goodRaw = await postGood.text()
      expect(goodRaw).not.toContain(validToken)
      const goodJson = JSON.parse(goodRaw) as Record<string, unknown>
      expect(goodJson).toMatchObject({
        ok: true,
        connected: true,
        source: "token",
        login: "octocat",
        scopes: ["repo", "read:user"],
        toolsEnabled: true,
        toolNames: [...GITHUB_TOOL_NAMES]
      })

      // Verify store holds encrypted token and decrypts cleanly for turn auth
      const stored = await Effect.runPromise(ghStore.get("acct_local_dev"))
      expect(stored).not.toBeNull()
      expect(Redacted.value(stored!.token)).toBe(validToken)
      expect(stored!.login).toBe("octocat")

      // 4. GET status reflects connected state with zero secret bytes
      const getConnected = await handler(
        new Request("http://localhost/api/integrations/github/token")
      )
      const connectedText = await getConnected.text()
      expect(connectedText).not.toContain(validToken)
      expect(JSON.parse(connectedText)).toMatchObject({
        ok: true,
        connected: true,
        source: "token",
        login: "octocat",
        toolsEnabled: true
      })

      // 5. DELETE removes token and disables GitHub tools
      const delRes = await handler(
        new Request("http://localhost/api/integrations/github/token", { method: "DELETE" })
      )
      expect(delRes.status).toBe(200)
      expect(await delRes.json()).toMatchObject({
        ok: true,
        connected: false,
        toolsEnabled: false,
        toolNames: []
      })
      expect(await Effect.runPromise(ghStore.get("acct_local_dev"))).toBeNull()
    } finally {
      await dispose()
      await new Promise<void>((resolve) => ghServer.close(() => resolve()))
    }
  })
})
