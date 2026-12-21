/**
 * Unit tests for OpenAgents Cloud Control-Plane API client, `psi cloud` CLI,
 * `openagents_cloud` agent tool, and live `GET /api/auth/me` credit/principal parsing (`#14942`).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { fetchOpenAgentsWhoami, type OpenAgentsStoredAuth } from "../src/auth/openagentsAuth.ts"
import {
  bindWorkspaceToCloudTeam,
  callOpenAgentsApi,
  clearWorkspaceCloudBinding,
  getCloudEnvironment,
  getCloudTeam,
  listCloudConversations,
  listCloudEnvironments,
  listCloudHostEnvironments,
  listCloudTeams,
  normalizeCloudApiPath,
  readWorkspaceCloudBinding
} from "../src/cloud/openagentsApi.ts"
import { parseCliArgs } from "../src/cliArgs.ts"
import { runCloudCli } from "../src/modes/cloudCli.ts"
import { createOpenAgentsCloudTool } from "../src/capabilities/openagentsCloudTool.ts"

const TEST_AUTH: OpenAgentsStoredAuth = {
  origin: "https://openagents.com",
  accountId: "wos_user_test_1",
  email: "chris@openagents.com",
  label: "Christopher David",
  accessToken: "oa_at_test_secret_token",
  authKind: "workos"
}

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

function makeMockFetch() {
  const seenCalls: Array<{ readonly url: string; readonly method: string; readonly authHeader: string | null }> = []
  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    const method = (init?.method ?? "GET").toUpperCase()
    const headers = new Headers(init?.headers)
    seenCalls.push({ url, method, authHeader: headers.get("authorization") })

    if (url === "https://openagents.com/api/auth/me") {
      return new Response(
        JSON.stringify({
          authenticated: true,
          signedIn: true,
          isAdmin: true,
          principal: {
            accountId: "wos_user_test_1",
            email: "chris@openagents.com",
            label: "Christopher David"
          },
          github: { connected: true, login: "AtlantisPleb" },
          credits: { balanceUsdMicros: 434_119_225 }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    if (url === "https://openagents.com/api/teams") {
      return new Response(
        JSON.stringify({
          teams: [
            {
              id: "2ba68830-1e66-4e8d-9c82-efca9a553d9a",
              slug: "graphene-grotto",
              name: "Graphene Grotto",
              role: "owner",
              plan: "pro",
              visibility: "private",
              defaultEnvironmentId: "a8edfb75-21a1-43ad-b466-1fcb789ab4b0",
              memberCount: 2,
              projectCount: 0
            }
          ],
          pendingInvitations: []
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    if (url === "https://openagents.com/api/teams/2ba68830-1e66-4e8d-9c82-efca9a553d9a") {
      return new Response(
        JSON.stringify({
          currentUserRole: "owner",
          invitations: [],
          members: [
            {
              accountId: "wos_user_test_1",
              displayName: "Christopher David",
              email: "chris@openagents.com",
              role: "owner"
            },
            {
              accountId: "wos_user_test_2",
              displayName: "kikidesignsfun@gmail.com",
              email: "kikidesignsfun@gmail.com",
              role: "member"
            }
          ],
          team: {
            id: "2ba68830-1e66-4e8d-9c82-efca9a553d9a",
            slug: "graphene-grotto",
            name: "Graphene Grotto",
            description: "Shared workspace for Graphene Grotto",
            role: "owner",
            plan: "pro",
            visibility: "private",
            defaultEnvironmentId: "a8edfb75-21a1-43ad-b466-1fcb789ab4b0"
          }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    if (url === "https://openagents.com/api/environments") {
      return new Response(
        JSON.stringify({
          environments: [
            {
              id: "a8edfb75-21a1-43ad-b466-1fcb789ab4b0",
              teamId: "2ba68830-1e66-4e8d-9c82-efca9a553d9a",
              name: "Graphene Grotto",
              image: "oa-sandbox:trixie-coax",
              repos: [
                { slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" },
                { slug: "OpenAgentsInc/SPLICEBOTS", ref: "main", dir: "SPLICEBOTS" }
              ]
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    if (url === "https://openagents.com/api/chat/environments/v1") {
      return new Response(
        JSON.stringify({
          environments: [
            {
              host_pubkey: "host-test-1",
              display_name: "Test MacBook Pro",
              os: "darwin/arm64",
              online: true,
              workspaces: [{ workspace_id: "ws_1", name: "SPLICEBOTS", local_path: "/tmp/SPLICEBOTS" }]
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    if (url.startsWith("https://openagents.com/api/v1/conversations")) {
      return new Response(
        JSON.stringify({
          conversations: [{ id: "conv_1", title: "Salt Flat Dusk UE5", workspace: "/tmp/SPLICEBOTS" }]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers: { "content-type": "application/json" }
    })
  }) as unknown as typeof fetch

  return { mockFetch, seenCalls }
}

describe("OpenAgents Cloud API client, CLI & agent tool (#14942)", () => {
  it("parses live /api/auth/me principal, GitHub login, and credits.balanceUsdMicros", async () => {
    const homeDir = makeTempDir("oa-auth-home-")
    const authFile = path.join(homeDir, ".openagents", "psionic-code", "auth.json")
    fs.mkdirSync(path.dirname(authFile), { recursive: true })
    fs.writeFileSync(authFile, JSON.stringify(TEST_AUTH), "utf8")

    const { mockFetch } = makeMockFetch()
    const whoami = await fetchOpenAgentsWhoami({ homeDir, fetchImpl: mockFetch, env: {} })
    expect(whoami.loggedIn).toBe(true)
    expect(whoami.email).toBe("chris@openagents.com")
    expect(whoami.githubLogin).toBe("AtlantisPleb")
    expect(whoami.isAdmin).toBe(true)
    expect(whoami.usdCredits).toBeCloseTo(434.119225, 4)
  })

  it("rejects external URLs and path traversal in normalizeCloudApiPath", async () => {
    const ext = await Effect.runPromise(
      normalizeCloudApiPath("https://evil.example.com/steal").pipe(Effect.flip)
    )
    expect(ext.code).toBe("forbidden_external_url")

    const trav = await Effect.runPromise(
      normalizeCloudApiPath("/api/../secret").pipe(Effect.flip)
    )
    expect(trav.code).toBe("invalid_path")

    const ok = await Effect.runPromise(normalizeCloudApiPath("api/teams"))
    expect(ok).toBe("/api/teams")
  })

  it("lists teams, resolves graphene-grotto by slug, lists envs/hosts/conversations, and binds workspace", async () => {
    const cwd = makeTempDir("oa-cloud-ws-")
    const { mockFetch, seenCalls } = makeMockFetch()
    const opts = { cloudAuth: TEST_AUTH, fetchImpl: mockFetch }

    const teams = await Effect.runPromise(listCloudTeams(opts))
    expect(teams).toHaveLength(1)
    expect(teams[0]!.slug).toBe("graphene-grotto")

    const detail = await Effect.runPromise(getCloudTeam("graphene-grotto", opts))
    expect(detail.team.id).toBe("2ba68830-1e66-4e8d-9c82-efca9a553d9a")
    expect(detail.members).toHaveLength(2)

    const envs = await Effect.runPromise(listCloudEnvironments(opts))
    expect(envs[0]!.repos.map((r) => r.slug)).toContain("OpenAgentsInc/SPLICEBOTS")

    const envOne = await Effect.runPromise(getCloudEnvironment("graphene-grotto", opts))
    expect(envOne.id).toBe("a8edfb75-21a1-43ad-b466-1fcb789ab4b0")

    const hosts = await Effect.runPromise(listCloudHostEnvironments(opts))
    expect(hosts[0]!.display_name).toBe("Test MacBook Pro")

    const convs = await Effect.runPromise(listCloudConversations({ limit: 5 }, opts))
    expect(convs[0]!.id).toBe("conv_1")

    const bound = await Effect.runPromise(
      bindWorkspaceToCloudTeam({ cwd, teamSelector: "graphene-grotto" }, opts)
    )
    expect(bound.binding.teamSlug).toBe("graphene-grotto")
    expect(bound.binding.environmentId).toBe("a8edfb75-21a1-43ad-b466-1fcb789ab4b0")
    expect(bound.binding.repos.map((r) => r.slug)).toContain("OpenAgentsInc/SPLICEBOTS")

    const reread = readWorkspaceCloudBinding(cwd)
    expect(reread?.teamId).toBe("2ba68830-1e66-4e8d-9c82-efca9a553d9a")
    expect(clearWorkspaceCloudBinding(cwd)).toBe(true)
    expect(readWorkspaceCloudBinding(cwd)).toBeUndefined()

    expect(seenCalls.every((c) => c.authHeader === "Bearer oa_at_test_secret_token")).toBe(true)
  })

  it("supports psi cloud CLI commands including --json and authenticated api calls", async () => {
    const cwd = makeTempDir("oa-cloud-cli-")
    const { mockFetch } = makeMockFetch()
    const run = async (argv: ReadonlyArray<string>) => {
      let stdout = ""
      let stderr = ""
      const code = await runCloudCli(argv, {
        cwd,
        cloudAuth: TEST_AUTH,
        fetchImpl: mockFetch,
        runEffect: Effect.runPromise,
        stdout: (s) => { stdout += s },
        stderr: (s) => { stderr += s }
      })
      return { code, stdout, stderr }
    }

    const r1 = await run(["teams", "--json"])
    expect(r1.code).toBe(0)
    expect(JSON.parse(r1.stdout).teams[0].slug).toBe("graphene-grotto")

    const r2 = await run(["use", "graphene-grotto", "--json"])
    expect(r2.code).toBe(0)
    expect(JSON.parse(r2.stdout).binding.environmentId).toBe("a8edfb75-21a1-43ad-b466-1fcb789ab4b0")

    const r3 = await run(["api", "GET", "/api/teams", "--json"])
    expect(r3.code).toBe(0)
    expect(JSON.parse(r3.stdout).status).toBe(200)

    const r4 = await run(["api", "GET", "https://evil.example.com/x", "--json"])
    expect(r4.code).toBe(1)
    expect(JSON.parse(r4.stdout).error.code).toBe("forbidden_external_url")

    const parsed = parseCliArgs(["cloud", "team", "graphene-grotto", "--json"])
    if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
      expect(parsed.mode).toBe("cloud")
      expect(parsed.cloudArgs).toEqual(["team", "graphene-grotto", "--json"])
    } else {
      expect(parsed.mode).toBe("error")
    }
  })

  it("exposes openagents_cloud WorkspaceTool for agent sessions", async () => {
    const cwd = makeTempDir("oa-cloud-tool-")
    const { mockFetch } = makeMockFetch()
    const tool = createOpenAgentsCloudTool({
      getCloudAuth: () => TEST_AUTH,
      getCwd: () => cwd,
      getFetchImpl: () => mockFetch
    })

    const toolCtx = { cwd, allowedRoots: [cwd], sessionId: "sess_test", agentId: "agent_test" }
    const teamsOut = await Effect.runPromise(
      tool.executeRaw(JSON.stringify({ action: "teams" }), toolCtx)
    )
    expect(teamsOut.ok).toBe(true)
    expect(teamsOut.content).toContain("graphene-grotto")

    const useOut = await Effect.runPromise(
      tool.executeRaw(JSON.stringify({ action: "use", team: "graphene-grotto" }), toolCtx)
    )
    expect(useOut.ok).toBe(true)
    expect(readWorkspaceCloudBinding(cwd)?.teamSlug).toBe("graphene-grotto")

    const apiOut = await Effect.runPromise(
      callOpenAgentsApi({ method: "GET", path: "/api/auth/me" }, { cloudAuth: TEST_AUTH, fetchImpl: mockFetch })
    )
    expect(apiOut.ok).toBe(true)
    expect(apiOut.status).toBe(200)
  })
})
