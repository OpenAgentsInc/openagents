import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  indexDiffFilesForReviewGuide,
  normalizeReviewGuide,
  PullRequestReviewGuide,
  ReviewGuideGeneratedPayload,
  type PullRequestDetail
} from "@openagentsinc/shared/source-control.ts"
import { Auth, SESSION_COOKIE_NAME, signSessionToken } from "../server/Auth.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import {
  IssueThreadLinkStore,
  IssueTrackerRegistry,
  makeGitHubIssueTracker,
  makeGitLabIssueTracker,
  makeJiraIssueTracker,
  makeLinearIssueTracker
} from "../server/issueTrackers/index.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ProviderAccountService } from "../server/ProviderAccountService.ts"
import { isValidRouteAuthScope } from "../server/routes/routeAuth.ts"
import {
  SOURCE_CONTROL_ROUTE_SPECS,
  SourceControlRoutes
} from "../server/routes/sourceControlRoutes.ts"
import {
  buildHeuristicReviewGuide,
  extractJsonPayload,
  makeGitHubSourceControlDriver,
  makeGitLabSourceControlDriver,
  makePullRequestReviewGuideService,
  PullRequestReviewGuideService,
  SourceControlRegistry
} from "../server/sourceControl/index.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"

const samplePrDetail = (overrides?: Partial<PullRequestDetail>): PullRequestDetail => ({
  provider: "github",
  host: "github.com",
  repoSlug: "OpenAgentsInc/openagents.com",
  prNumber: 37,
  title: "Multi-forge source control & review guides",
  body: "Adds GitLab driver, Linear/Jira trackers, and AI review guides.",
  url: "https://github.com/OpenAgentsInc/openagents.com/pull/37",
  status: "open",
  draft: false,
  author: { login: "alice" },
  headBranch: "feat/wp-4-3",
  baseBranch: "main",
  headSha: "sha_head_001",
  additions: 140,
  deletions: 12,
  mergeable: true,
  mergeableState: "clean",
  labels: [{ name: "enhancement" }],
  reviewers: [{ login: "bob" }],
  checks: [{ name: "pnpm verify", status: "success" }],
  commits: [
    {
      oid: "sha_head_001",
      message: "Add source control routes and review guide service",
      committedAt: "2026-11-28T10:00:00Z"
    }
  ],
  comments: [],
  reviewThreads: [],
  files: [
    {
      path: "src/server/routes/sourceControlRoutes.ts",
      status: "added",
      additions: 80,
      deletions: 0,
      patch: "@@ -1,3 +1,8 @@\n export const a = 1\n+export const b = 2\n+export const c = 3\n+export const d = 4\n+export const e = 5"
    },
    {
      path: "src/shared/source-control.ts",
      status: "added",
      additions: 40,
      deletions: 0,
      patch: "@@ -10,2 +10,5 @@\n export const x = 1\n+export const y = 2\n+export const z = 3"
    },
    {
      path: "src/tests/SourceControlDrivers.test.ts",
      status: "added",
      additions: 20,
      deletions: 0,
      patch: "@@ -1,2 +1,4 @@\n describe('x', () => {\n+  it('works', () => {})\n })"
    }
  ],
  ciPassed: 1,
  ciInProgress: 0,
  ciFailed: 0,
  approvedByLogins: [],
  changesRequestedByLogins: [],
  createdAt: "2026-11-28T09:00:00Z",
  updatedAt: "2026-11-28T11:00:00Z",
  ...overrides
})

const jsonRes = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  })

describe("AI PR Review Guide Service & SourceControlRoutes Contract (#37)", () => {
  it("normalizes AI review guide payloads: drops hallucinated paths, clamps/merges excerpts, and appends Other files", () => {
    const detail = samplePrDetail()
    const index = indexDiffFilesForReviewGuide(detail.files)

    const rawPayload = Schema.decodeUnknownSync(ReviewGuideGeneratedPayload)({
      overview: "Introduces multi-forge drivers and routes.",
      stops: [
        {
          title: "Route authorization",
          summary: "Check tenant checks and route specs.",
          attention: { kind: "risk", note: "Verify auth on every endpoint." },
          excerpts: [
            { path: "src/server/routes/sourceControlRoutes.ts", side: "new", start: 1, end: 4, caption: "Routes" },
            { path: "src/server/routes/sourceControlRoutes.ts", side: "new", start: 5, end: 200 },
            { path: "src/does-not-exist.ts", side: "new", start: 1, end: 10 }
          ],
          files: [
            { path: "src/does-not-exist.ts", note: "Hallucinated" },
            { path: "src/shared/source-control.ts", note: "Schemas" }
          ],
          notes: [
            { path: "src/server/routes/sourceControlRoutes.ts", line: 3, title: "Good", body: "In-range note" },
            { path: "src/server/routes/sourceControlRoutes.ts", line: 99, title: "Out of range", body: "Dropped" }
          ],
          questions: ["Is every route declared in SOURCE_CONTROL_ROUTE_SPECS?"]
        },
        {
          title: "   ",
          summary: "Empty title stop should be dropped",
          attention: null,
          excerpts: [],
          files: [],
          notes: [],
          questions: []
        }
      ]
    })

    const normalized = normalizeReviewGuide(rawPayload, index)
    expect(normalized.stops).toHaveLength(2)
    expect(normalized.stops[0]?.title).toBe("Route authorization")
    // Adjacent excerpts merged and clamped to real hunk end (1..8)
    expect(normalized.stops[0]?.excerpts).toHaveLength(1)
    expect(normalized.stops[0]?.excerpts[0]).toMatchObject({
      path: "src/server/routes/sourceControlRoutes.ts",
      start: 1,
      end: 8,
      caption: "Routes"
    })
    // Out-of-range note dropped, in-range note kept
    expect(normalized.stops[0]?.notes).toHaveLength(1)
    expect(normalized.stops[0]?.notes[0]?.line).toBe(3)
    // Hallucinated file dropped
    expect(normalized.stops[0]?.files.map((f) => f.path)).toEqual(["src/shared/source-control.ts"])
    // Uncovered test file appended under "Other files"
    expect(normalized.stops[1]?.title).toBe("Other files")
    expect(normalized.stops[1]?.files.map((f) => f.path)).toEqual([
      "src/tests/SourceControlDrivers.test.ts"
    ])

    // Heuristic builder produces valid schema output with "Look closely" risk callout for route/auth files
    const heuristic = buildHeuristicReviewGuide(detail)
    expect(heuristic.stops.length).toBeGreaterThanOrEqual(2)
    expect(heuristic.stops[0]?.attention?.kind).toBe("risk")
    expect(extractJsonPayload("Here is the guide:\n```json\n{\"overview\":\"ok\",\"stops\":[]}\n```")).toBe(
      "{\"overview\":\"ok\",\"stops\":[]}"
    )
  })

  it.effect(
    "generates validated guides via connected Anthropic (Claude), OpenAI (Codex), and Google (Gemini) providers and detects stale head SHA",
    () =>
      Effect.gen(function*() {
        const providerAccounts = ProviderAccountService.makeMemory({
          verifyLiveCredentialsOnSave: false
        })
        const accountId = "acct_reviewer"
        const claudeAcc = yield* providerAccounts.saveCredential(accountId, {
          provider: "anthropic",
          authKind: "api_key",
          label: "Claude Key",
          apiKey: "sk-ant-test-123"
        })
        const codexAcc = yield* providerAccounts.saveCredential(accountId, {
          provider: "openai",
          authKind: "api_key",
          label: "Codex Key",
          apiKey: "sk-openai-test-456"
        })
        const geminiAcc = yield* providerAccounts.saveCredential(accountId, {
          provider: "google",
          authKind: "api_key",
          label: "Gemini Key",
          apiKey: "AIza-test-789"
        })

        const validGuideJson = JSON.stringify({
          overview: "Clean multi-forge PR.",
          stops: [
            {
              title: "Source control routes",
              summary: "Tenant-authorized HTTP routes for PR review and issues.",
              attention: { kind: "risk", note: "Confirm webhook token verification is constant-time." },
              excerpts: [{ path: "src/server/routes/sourceControlRoutes.ts", side: "new", start: 1, end: 6 }],
              files: [],
              notes: [],
              questions: ["Are error statuses normalized?"]
            }
          ]
        })

        const hitUrls: Array<string> = []
        const mockFetch = (async (input: RequestInfo | URL) => {
          const url = String(input)
          hitUrls.push(url)
          if (url.includes("api.anthropic.com")) {
            return jsonRes({ content: [{ type: "text", text: validGuideJson }] })
          }
          if (url.includes("api.openai.com")) {
            return jsonRes({ choices: [{ message: { content: validGuideJson } }] })
          }
          if (url.includes("generativelanguage.googleapis.com")) {
            return jsonRes({ candidates: [{ content: { parts: [{ text: validGuideJson }] } }] })
          }
          return jsonRes({ error: "unexpected" }, 500)
        }) as typeof fetch

        const svc = makePullRequestReviewGuideService({
          providerAccounts,
          fetchImpl: mockFetch,
          env: {}
        })

        const detail = samplePrDetail()

        // 1. Anthropic / Claude
        const resClaude = yield* svc.generate({
          accountId,
          detail,
          providerAccountId: claudeAcc.providerAccountId
        })
        expect(resClaude.guide?.modelProvider).toBe("anthropic")
        expect(resClaude.stale).toBe(false)
        expect(Schema.decodeUnknownSync(PullRequestReviewGuide)(resClaude.guide)).toBeTruthy()

        // 2. OpenAI / Codex
        const resCodex = yield* svc.generate({
          accountId,
          detail,
          providerAccountId: codexAcc.providerAccountId
        })
        expect(resCodex.guide?.modelProvider).toBe("openai")

        // 3. Google / Gemini
        const resGemini = yield* svc.generate({
          accountId,
          detail,
          providerAccountId: geminiAcc.providerAccountId
        })
        expect(resGemini.guide?.modelProvider).toBe("google")

        expect(hitUrls.some((u) => u.includes("anthropic.com"))).toBe(true)
        expect(hitUrls.some((u) => u.includes("openai.com"))).toBe(true)
        expect(hitUrls.some((u) => u.includes("generativelanguage.googleapis.com"))).toBe(true)

        // 4. Stale head SHA detection
        const staleCheck = yield* svc.get({
          provider: "github",
          repoSlug: detail.repoSlug,
          prNumber: detail.prNumber,
          currentHeadSha: "sha_head_002_pushed"
        })
        expect(staleCheck.stale).toBe(true)
        expect(staleCheck.guide?.headSha).toBe("sha_head_001")
      })
  )

  it("declares valid static RouteAuthScope policies for all SourceControlRoutes and handles HTTP PR review guide & Work on issue + bidirectional thread linking", async () => {
    expect(SOURCE_CONTROL_ROUTE_SPECS).toHaveLength(20)
    for (const spec of SOURCE_CONTROL_ROUTE_SPECS) {
      expect(isValidRouteAuthScope(spec.authScope)).toBe(true)
      expect(spec.summary.length).toBeGreaterThan(10)
    }
    const glWebhookSpec = SOURCE_CONTROL_ROUTE_SPECS.find((s) => s.path === "/api/webhooks/gitlab")
    expect(glWebhookSpec?.authScope).toBe("public")
    const authSpecs = SOURCE_CONTROL_ROUTE_SPECS.filter((s) => s.path !== "/api/webhooks/gitlab")
    expect(authSpecs.every((s) => s.authScope === "authenticated")).toBe(true)

    const TEST_SECRET = "test-secret-source-control-routes-37"
    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: TEST_SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })
    )
    const teamStore = TeamProjectStore.makeMemory()
    const workspaceStore = ProjectWorkspaceStore.makeMemory(teamStore)
    const linkStore = IssueThreadLinkStore.makeMemory()

    const project = await Effect.runPromise(
      teamStore.upsertProject("acct_alice", {
        name: "Multi-Forge Project",
        githubRepo: "OpenAgentsInc/openagents.com"
      })
    )
    const pr = await Effect.runPromise(
      workspaceStore.upsertPullRequest("acct_alice", project.id, {
        conversationId: project.coordinatorConversationId ?? "coord_1",
        repoSlug: "OpenAgentsInc/openagents.com",
        prNumber: 37,
        title: "Multi-forge PR review",
        url: "https://github.com/OpenAgentsInc/openagents.com/pull/37",
        branchName: "feat/wp-4-3",
        status: "open"
      })
    )

    const appLayer = SourceControlRoutes.pipe(
      Layer.provide([
        authLayer,
        Layer.succeed(TeamProjectStore, teamStore),
        Layer.succeed(ProjectWorkspaceStore, workspaceStore),
        SourceControlRegistry.layerFromDrivers({
          github: makeGitHubSourceControlDriver({ githubPrService: GitHubPrService.make() }),
          gitlab: makeGitLabSourceControlDriver()
        }),
        IssueTrackerRegistry.layerFromTrackers({
          github: makeGitHubIssueTracker(),
          gitlab: makeGitLabIssueTracker(),
          linear: makeLinearIssueTracker(),
          jira: makeJiraIssueTracker()
        }),
        Layer.succeed(IssueThreadLinkStore, linkStore),
        PullRequestReviewGuideService.layerStandalone({ env: {} }),
        HttpServer.layerServices
      ])
    )

    const { handler, dispose } = HttpRouter.toWebHandler(appLayer)
    try {
      const aliceCookie = `${SESSION_COOKIE_NAME}=${signSessionToken(
        { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
        TEST_SECRET
      )}`

      // Unauthenticated request rejected with 401
      const unauth = await handler(
        new Request(`http://localhost/api/projects/${project.id}/prs/${pr.id}/detail`)
      )
      expect(unauth.status).toBe(401)

      // Authenticated PR detail falls back cleanly to cached metadata when no forge token connected
      const detailRes = await handler(
        new Request(`http://localhost/api/projects/${project.id}/prs/${pr.id}/detail`, {
          headers: { cookie: aliceCookie }
        })
      )
      expect(detailRes.status).toBe(200)
      const detailJson = (await detailRes.json()) as { detail: PullRequestDetail; source: string }
      expect(detailJson.detail.prNumber).toBe(37)

      // Generate heuristic review guide via POST /review-guide
      const guideRes = await handler(
        new Request(`http://localhost/api/projects/${project.id}/prs/${pr.id}/review-guide`, {
          method: "POST",
          headers: { cookie: aliceCookie, "content-type": "application/json" },
          body: JSON.stringify({ provider: "heuristic" })
        })
      )
      expect(guideRes.status).toBe(200)
      const guideJson = (await guideRes.json()) as { guide: PullRequestReviewGuide | null; stale: boolean }
      expect(guideJson.guide).not.toBeNull()
      expect(guideJson.stale).toBe(false)

      // One-click "Work on issue" spawns a project thread and records bidirectional link
      const workRes = await handler(
        new Request(`http://localhost/api/projects/${project.id}/issues/linear/ENG-104/work`, {
          method: "POST",
          headers: { cookie: aliceCookie, "content-type": "application/json" },
          body: JSON.stringify({
            scope: "ENG",
            displayKey: "ENG-104",
            title: "Ship multi-forge review pane",
            url: "https://linear.app/acme/issue/ENG-104",
            body: "Add Summary, Timeline, Code, Guide tabs."
          })
        })
      )
      expect(workRes.status).toBe(201)
      const workJson = (await workRes.json()) as {
        thread: { conversationId: string; title: string; branchName: string }
        link: { key: string; conversationId: string }
      }
      expect(workJson.thread.title).toContain("ENG-104")
      expect(workJson.thread.branchName).toContain("eng-104")
      expect(workJson.link.conversationId).toBe(workJson.thread.conversationId)

      // Bidirectional lookup returns the spawned thread for the issue AND the issue for the thread
      const linkedThreads = await Effect.runPromise(
        linkStore.listThreadsForIssue({
          projectId: project.id,
          tracker: "linear",
          scope: "ENG",
          key: "ENG-104"
        })
      )
      expect(linkedThreads).toHaveLength(1)
      expect(linkedThreads[0]?.conversationId).toBe(workJson.thread.conversationId)
    } finally {
      await dispose()
    }
  })
})
