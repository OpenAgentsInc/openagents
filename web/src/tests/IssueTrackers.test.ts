import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  adfToMarkdown,
  hasUnwritableContent,
  IssueThreadLinkStore,
  IssueTrackerRegistry,
  makeGitHubIssueTracker,
  makeGitLabIssueTracker,
  makeJiraIssueTracker,
  makeLinearIssueTracker,
  markdownToAdf,
  normalizeJiraSiteOrigin
} from "../server/issueTrackers/index.ts"

const jsonRes = (body: unknown, status = 200, headers?: Record<string, string>): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers }
  })

describe("Multi-Tracker IssueTracker Drivers (GitHub, GitLab, Linear, Jira + ADF) (#37)", () => {
  it("converts Markdown <-> Jira ADF bidirectionally and flags unwritable nodes", () => {
    const markdown = [
      "# Root Cause",
      "",
      "Check **auth** and *scopes* with `strict` mode and [docs](https://openagents.com).",
      "",
      "- First item",
      "- Second item",
      "",
      "1. Step one",
      "2. Step two",
      "",
      "> Always fail closed.",
      "",
      "```ts",
      "export const ok = true",
      "```",
      "",
      "---"
    ].join("\n")

    const adf = markdownToAdf(markdown)
    expect(adf.type).toBe("doc")
    expect(adf.version).toBe(1)
    expect(adf.content?.some((n) => n.type === "heading")).toBe(true)
    expect(adf.content?.some((n) => n.type === "bulletList")).toBe(true)
    expect(adf.content?.some((n) => n.type === "orderedList")).toBe(true)
    expect(adf.content?.some((n) => n.type === "blockquote")).toBe(true)
    expect(adf.content?.some((n) => n.type === "codeBlock")).toBe(true)
    expect(adf.content?.some((n) => n.type === "rule")).toBe(true)
    expect(hasUnwritableContent(adf)).toBe(false)

    const roundTripped = adfToMarkdown(adf)
    expect(roundTripped).toContain("# Root Cause")
    expect(roundTripped).toContain("**auth**")
    expect(roundTripped).toContain("*scopes*")
    expect(roundTripped).toContain("`strict`")
    expect(roundTripped).toContain("[docs](https://openagents.com)")
    expect(roundTripped).toContain("- First item")
    expect(roundTripped).toContain("1. Step one")
    expect(roundTripped).toContain("> Always fail closed.")
    expect(roundTripped).toContain("```ts")
    expect(roundTripped).toContain("export const ok = true")

    // Unwritable Jira media/extension nodes are detected safely
    const docWithMedia = {
      type: "doc",
      version: 1,
      content: [
        {
          type: "mediaSingle",
          content: [{ type: "media", attrs: { id: "abc", type: "file" } }]
        }
      ]
    }
    expect(hasUnwritableContent(docWithMedia)).toBe(true)
  })

  it("validates Jira Cloud siteOrigin strictly (HTTPS-only)", () => {
    expect(normalizeJiraSiteOrigin("acme.atlassian.net")).toBe("https://acme.atlassian.net")
    expect(normalizeJiraSiteOrigin("https://acme.atlassian.net/jira")).toBe(
      "https://acme.atlassian.net"
    )
    expect(normalizeJiraSiteOrigin("http://acme.atlassian.net")).toBeNull()
    expect(normalizeJiraSiteOrigin("https://user:pass@acme.atlassian.net")).toBeNull()
    expect(normalizeJiraSiteOrigin("not a url")).toBeNull()
  })

  it.effect(
    "GitHub & GitLab IssueTrackers list, fetch details, create, comment, and transition issues",
    () =>
      Effect.gen(function*() {
        const ghFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          const method = (init?.method ?? "GET").toUpperCase()
          if (method === "GET" && url.includes("/repos/acme/app/issues?")) {
            return jsonRes([
              {
                number: 10,
                title: "Fix SSE reconnect",
                html_url: "https://github.com/acme/app/issues/10",
                state: "open",
                created_at: "2026-11-28T09:00:00Z",
                updated_at: "2026-11-28T10:00:00Z",
                user: { login: "alice" },
                labels: [{ name: "bug" }],
                assignees: [{ login: "bob" }],
                comments: 1
              },
              {
                number: 11,
                title: "PR should be excluded",
                html_url: "https://github.com/acme/app/pull/11",
                state: "open",
                pull_request: { url: "https://api.github.com/repos/acme/app/pulls/11" },
                created_at: "2026-11-28T09:00:00Z",
                updated_at: "2026-11-28T10:00:00Z"
              }
            ])
          }
          if (method === "GET" && url.endsWith("/repos/acme/app/issues/10")) {
            return jsonRes({
              number: 10,
              title: "Fix SSE reconnect",
              body: "Drops events after idle timeout.",
              html_url: "https://github.com/acme/app/issues/10",
              state: "open",
              created_at: "2026-11-28T09:00:00Z",
              updated_at: "2026-11-28T10:00:00Z",
              user: { login: "alice" },
              labels: [{ name: "bug" }],
              assignees: [{ login: "bob" }],
              comments: 1
            })
          }
          if (method === "GET" && url.includes("/issues/10/comments")) {
            return jsonRes([
              { id: 1, body: "Reproduced locally", created_at: "2026-11-28T09:30:00Z", user: { login: "bob" } }
            ])
          }
          if (method === "POST" && url.endsWith("/repos/acme/app/issues")) {
            return jsonRes({ number: 15, html_url: "https://github.com/acme/app/issues/15" }, 201)
          }
          if (method === "POST" && url.endsWith("/repos/acme/app/issues/10/comments")) {
            return jsonRes({ id: 2, html_url: "https://github.com/acme/app/issues/10#issuecomment-2" }, 201)
          }
          if (method === "PATCH" && url.endsWith("/repos/acme/app/issues/10")) {
            return jsonRes({ number: 10, state: "closed" })
          }
          return jsonRes({ message: "Not found" }, 404)
        }) as typeof fetch

        const glFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          const method = (init?.method ?? "GET").toUpperCase()
          if (method === "GET" && url.includes("/issues?")) {
            return jsonRes([
              {
                iid: 7,
                title: "Support subgroup hooks",
                web_url: "https://gitlab.com/acme/sub/web/-/issues/7",
                state: "opened",
                created_at: "2026-11-28T09:00:00Z",
                updated_at: "2026-11-28T10:00:00Z",
                author: { username: "carol" },
                labels: ["gitlab"],
                assignees: [],
                user_notes_count: 1
              }
            ])
          }
          if (method === "GET" && url.endsWith("/issues/7")) {
            return jsonRes({
              iid: 7,
              title: "Support subgroup hooks",
              description: "Handle nested group paths.",
              web_url: "https://gitlab.com/acme/sub/web/-/issues/7",
              state: "opened",
              created_at: "2026-11-28T09:00:00Z",
              updated_at: "2026-11-28T10:00:00Z",
              author: { username: "carol" },
              labels: ["gitlab"],
              assignees: [],
              user_notes_count: 1
            })
          }
          if (method === "GET" && url.includes("/issues/7/notes")) {
            return jsonRes([
              { id: 9, body: "Looking into this", created_at: "2026-11-28T09:40:00Z", author: { username: "dave" }, system: false }
            ])
          }
          if (method === "GET" && url.includes("/issues/7/related_merge_requests")) {
            return jsonRes([
              {
                iid: 42,
                title: "Nested group fix",
                web_url: "https://gitlab.com/acme/sub/web/-/merge_requests/42",
                state: "opened",
                draft: false
              }
            ])
          }
          if (method === "PUT" && url.endsWith("/issues/7")) {
            return jsonRes({ iid: 7, state: "closed" })
          }
          return jsonRes({ message: "Not found" }, 404)
        }) as typeof fetch

        const gh = makeGitHubIssueTracker({ fetchImpl: ghFetch })
        const gl = makeGitLabIssueTracker({ fetchImpl: glFetch })

        const ghList = yield* gh.listIssues({ token: "gh_t" }, { scope: "acme/app" })
        expect(ghList.items).toHaveLength(1)
        expect(ghList.items[0]?.displayKey).toBe("#10")

        const ghDetail = yield* gh.getIssue({ token: "gh_t" }, { scope: "acme/app", key: "10" })
        expect(ghDetail.comments).toHaveLength(1)

        const ghCreated = yield* gh.createIssue(
          { token: "gh_t" },
          { scope: "acme/app", title: "New ticket", body: "Details" }
        )
        expect(ghCreated.displayKey).toBe("#15")

        const ghClosed = yield* gh.transitionIssue(
          { token: "gh_t" },
          { scope: "acme/app", key: "10", state: "closed" }
        )
        expect(ghClosed.state.category).toBe("closed")

        const glDetail = yield* gl.getIssue({ token: "gl_t" }, { scope: "acme/sub/web", key: "7" })
        expect(glDetail.displayKey).toBe("#7")
        expect(glDetail.linkedPullRequests).toHaveLength(1)
        expect(glDetail.linkedPullRequests[0]?.provider).toBe("gitlab")
      })
  )

  it.effect(
    "Linear GraphQL IssueTracker lists, gets details + workflow transitions, creates, comments, transitions, and handles rate limits",
    () =>
      Effect.gen(function*() {
        let lastMutation = ""
        const linearFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
          const payload = JSON.parse(String(init?.body ?? "{}")) as {
            query: string
            variables?: Record<string, unknown>
          }
          const q = payload.query

          if (q.includes("issues(")) {
            return jsonRes({
              data: {
                issues: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      id: "lin_uuid_1",
                      identifier: "ENG-104",
                      title: "Ship multi-forge review pane",
                      url: "https://linear.app/acme/issue/ENG-104",
                      createdAt: "2026-11-28T09:00:00Z",
                      updatedAt: "2026-11-28T11:00:00Z",
                      completedAt: null,
                      canceledAt: null,
                      state: { id: "st_1", name: "In Progress", type: "started" },
                      creator: { name: "Alice", displayName: "alice", email: "alice@acme.com" },
                      assignee: { name: "Bob", displayName: "bob" },
                      labels: { nodes: [{ id: "lbl_1", name: "frontend", color: "#000000" }] },
                      comments: { nodes: [{ id: "c1" }] }
                    }
                  ]
                }
              }
            })
          }

          if (q.includes("issue(id:")) {
            return jsonRes({
              data: {
                issue: {
                  id: "lin_uuid_1",
                  identifier: "ENG-104",
                  title: "Ship multi-forge review pane",
                  description: "Needs Summary, Timeline, Code, and Guide tabs.",
                  url: "https://linear.app/acme/issue/ENG-104",
                  createdAt: "2026-11-28T09:00:00Z",
                  updatedAt: "2026-11-28T11:00:00Z",
                  completedAt: null,
                  canceledAt: null,
                  team: {
                    id: "team_eng",
                    key: "ENG",
                    states: {
                      nodes: [
                        { id: "st_0", name: "Todo", type: "unstarted" },
                        { id: "st_1", name: "In Progress", type: "started" },
                        { id: "st_2", name: "Done", type: "completed" }
                      ]
                    }
                  },
                  state: { id: "st_1", name: "In Progress", type: "started" },
                  creator: { name: "Alice", displayName: "alice" },
                  assignee: { name: "Bob", displayName: "bob" },
                  labels: { nodes: [{ id: "lbl_1", name: "frontend" }] },
                  comments: {
                    nodes: [
                      {
                        id: "c1",
                        body: "Drafting UI now",
                        createdAt: "2026-11-28T10:00:00Z",
                        url: "https://linear.app/acme/issue/ENG-104#c1",
                        user: { name: "Bob", displayName: "bob" }
                      }
                    ]
                  },
                  attachments: {
                    nodes: [
                      {
                        title: "PR #37",
                        url: "https://github.com/OpenAgentsInc/openagents.com/pull/37",
                        sourceType: "github",
                        metadata: { number: 37, status: "open" }
                      }
                    ]
                  },
                  history: { nodes: [] }
                }
              }
            })
          }

          if (q.includes("teams(")) {
            return jsonRes({
              data: {
                teams: {
                  nodes: [
                    {
                      id: "team_eng",
                      key: "ENG",
                      labels: { nodes: [{ id: "lbl_1", name: "frontend" }] },
                      states: {
                        nodes: [
                          { id: "st_0", name: "Todo", type: "unstarted", position: 0 },
                          { id: "st_1", name: "In Progress", type: "started", position: 1 },
                          { id: "st_2", name: "Done", type: "completed", position: 2 }
                        ]
                      }
                    }
                  ]
                }
              }
            })
          }

          if (q.includes("issueCreate")) {
            lastMutation = "issueCreate"
            return jsonRes({
              data: {
                issueCreate: {
                  success: true,
                  issue: {
                    id: "lin_uuid_2",
                    identifier: "ENG-105",
                    url: "https://linear.app/acme/issue/ENG-105"
                  }
                }
              }
            })
          }

          if (q.includes("commentCreate")) {
            lastMutation = "commentCreate"
            return jsonRes({
              data: {
                commentCreate: {
                  success: true,
                  comment: { id: "c2", url: "https://linear.app/acme/issue/ENG-104#c2" }
                }
              }
            })
          }

          if (q.includes("issueUpdate")) {
            lastMutation = "issueUpdate"
            return jsonRes({
              data: {
                issueUpdate: {
                  success: true,
                  issue: {
                    identifier: "ENG-104",
                    state: { id: "st_2", name: "Done", type: "completed" }
                  }
                }
              }
            })
          }

          return jsonRes({ errors: [{ message: "Unknown GraphQL op" }] }, 400)
        }) as typeof fetch

        const linear = makeLinearIssueTracker({ fetchImpl: linearFetch })

        const list = yield* linear.listIssues({ token: "lin_api_key" }, { scope: "ENG", state: "open" })
        expect(list.items).toHaveLength(1)
        expect(list.items[0]?.displayKey).toBe("ENG-104")

        const detail = yield* linear.getIssue({ token: "lin_api_key" }, { scope: "ENG", key: "ENG-104" })
        expect(detail.states.map((s) => s.name)).toEqual(["Todo", "In Progress", "Done"])
        expect(detail.linkedPullRequests).toHaveLength(1)
        expect(detail.linkedPullRequests[0]?.number).toBe(37)

        const created = yield* linear.createIssue(
          { token: "lin_api_key" },
          { scope: "ENG", title: "Add tests", labels: ["frontend"] }
        )
        expect(created.displayKey).toBe("ENG-105")
        expect(lastMutation).toBe("issueCreate")

        const commented = yield* linear.addComment(
          { token: "lin_api_key" },
          { scope: "ENG", key: "ENG-104", body: "Verified green!" }
        )
        expect(commented.id).toBe("c2")
        expect(lastMutation).toBe("commentCreate")

        const transitioned = yield* linear.transitionIssue(
          { token: "lin_api_key" },
          { scope: "ENG", key: "ENG-104", state: "Done" }
        )
        expect(transitioned.state.category).toBe("closed")
        expect(transitioned.state.name).toBe("Done")
        expect(lastMutation).toBe("issueUpdate")

        // Rate limit handling
        const rateLimitedLinear = makeLinearIssueTracker({
          fetchImpl: (async () => jsonRes({ errors: [{ message: "Rate limit" }] }, 429, { "retry-after": "30" })) as typeof fetch
        })
        const err = yield* rateLimitedLinear
          .listIssues({ token: "lin_api_key" }, { scope: "ENG" })
          .pipe(Effect.flip)
        expect(err.reason).toBe("rate_limited")
        expect(err.status).toBe(429)
      })
  )

  it.effect(
    "Jira Cloud IssueTracker handles JQL search, ADF body & JSM internal comments, transitions, and rejects ambiguous transitions",
    () =>
      Effect.gen(function*() {
        let lastCommentPayload: Record<string, unknown> | null = null
        let lastCreatedPayload: Record<string, unknown> | null = null

        const jiraFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          const method = (init?.method ?? "GET").toUpperCase()
          const body =
            typeof init?.body === "string" && init.body.length > 0
              ? (JSON.parse(init.body) as Record<string, unknown>)
              : undefined

          if (method === "POST" && url.includes("/rest/api/3/search/jql")) {
            return jsonRes({
              isLast: true,
              issues: [
                {
                  id: "10001",
                  key: "OPS-42",
                  fields: {
                    summary: "Investigate webhook retry storm",
                    status: { name: "In Progress", statusCategory: { key: "indeterminate" } },
                    created: "2026-11-28T08:00:00Z",
                    updated: "2026-11-28T11:30:00Z",
                    labels: ["p1"],
                    reporter: { accountId: "u1", displayName: "Alice" },
                    assignee: { accountId: "u2", displayName: "Bob" },
                    comment: { total: 1 }
                  }
                }
              ]
            })
          }

          if (method === "GET" && url.includes("/rest/api/3/issue/OPS-42/comment?")) {
            return jsonRes({
              total: 1,
              comments: [
                {
                  id: "cm_1",
                  author: { accountId: "u2", displayName: "Bob" },
                  body: markdownToAdf("Internal triage note."),
                  created: "2026-11-28T10:00:00Z",
                  jsdPublic: false
                }
              ]
            })
          }

          if (method === "GET" && url.includes("/rest/api/3/issue/OPS-42?")) {
            return jsonRes({
              id: "10001",
              key: "OPS-42",
              fields: {
                summary: "Investigate webhook retry storm",
                project: { key: "OPS", projectTypeKey: "service_desk" },
                description: markdownToAdf("Check **idempotency** key handling."),
                status: { name: "In Progress", statusCategory: { key: "indeterminate" } },
                created: "2026-11-28T08:00:00Z",
                updated: "2026-11-28T11:30:00Z",
                labels: ["p1"],
                reporter: { accountId: "u1", displayName: "Alice" },
                assignee: { accountId: "u2", displayName: "Bob" },
                comment: {
                  total: 1,
                  comments: [
                    {
                      id: "cm_1",
                      author: { accountId: "u2", displayName: "Bob" },
                      body: markdownToAdf("Internal triage note."),
                      created: "2026-11-28T10:00:00Z",
                      jsdPublic: false
                    }
                  ]
                }
              },
              transitions: [
                { id: "t_done", name: "Resolve Issue", to: { name: "Done", statusCategory: { key: "done" } } },
                { id: "t_amb_1", name: "Review A", to: { name: "Review", statusCategory: { key: "indeterminate" } } },
                { id: "t_amb_2", name: "Review B", to: { name: "Review", statusCategory: { key: "indeterminate" } } }
              ],
              changelog: { histories: [] }
            })
          }

          if (method === "GET" && url.includes("/rest/api/3/issue/createmeta/OPS/issuetypes")) {
            return jsonRes({
              issueTypes: [
                { id: "10001", name: "Task", subtask: false },
                { id: "10002", name: "Sub-task", subtask: true }
              ]
            })
          }

          if (method === "POST" && url.endsWith("/rest/api/3/issue")) {
            lastCreatedPayload = body ?? null
            return jsonRes({ id: "10002", key: "OPS-43" }, 201)
          }

          if (method === "POST" && url.endsWith("/rest/api/3/issue/OPS-42/comment")) {
            lastCommentPayload = body ?? null
            return jsonRes({ id: "cm_2" }, 201)
          }

          if (method === "GET" && url.endsWith("/rest/api/3/issue/OPS-42/transitions")) {
            return jsonRes({
              transitions: [
                { id: "t_done", name: "Resolve Issue", to: { name: "Done", statusCategory: { key: "done" } } },
                { id: "t_amb_1", name: "Review A", to: { name: "Review", statusCategory: { key: "indeterminate" } } },
                { id: "t_amb_2", name: "Review B", to: { name: "Review", statusCategory: { key: "indeterminate" } } }
              ]
            })
          }

          if (method === "POST" && url.endsWith("/rest/api/3/issue/OPS-42/transitions")) {
            return new Response(null, { status: 204 })
          }

          return jsonRes({ errorMessages: [`Unhandled ${method} ${url}`] }, 404)
        }) as typeof fetch

        const jira = makeJiraIssueTracker({ fetchImpl: jiraFetch })
        const cred = {
          token: "jira_tok",
          email: "alice@acme.com",
          site: "https://acme.atlassian.net"
        }

        const list = yield* jira.listIssues(cred, { scope: "OPS", state: "open" })
        expect(list.items).toHaveLength(1)
        expect(list.items[0]?.displayKey).toBe("OPS-42")

        const detail = yield* jira.getIssue(cred, { scope: "OPS", key: "OPS-42" })
        expect(detail.body).toContain("**idempotency**")
        expect(detail.supportsInternalComments).toBe(true)
        expect(detail.comments[0]?.internal).toBe(true)

        const created = yield* jira.createIssue(cred, {
          scope: "OPS",
          title: "Add circuit breaker",
          body: "Stop after **3** failures."
        })
        expect(created.displayKey).toBe("OPS-43")
        const createdFields = (lastCreatedPayload as unknown as Record<string, unknown> | null)?.[
          "fields"
        ] as Record<string, unknown> | undefined
        expect((createdFields?.["description"] as Record<string, unknown> | undefined)?.["type"]).toBe("doc")

        // JSM internal comment sets sd.public.comment property
        yield* jira.addComment(cred, {
          scope: "OPS",
          key: "OPS-42",
          body: "Agent-only note",
          audience: "internal"
        })
        expect(lastCommentPayload?.["properties"]).toEqual([
          { key: "sd.public.comment", value: { internal: true } }
        ])

        // Unambiguous transition succeeds
        const doneRes = yield* jira.transitionIssue(cred, {
          scope: "OPS",
          key: "OPS-42",
          state: "Done"
        })
        expect(doneRes.state.category).toBe("closed")

        // Ambiguous transition fails loudly instead of guessing
        const ambErr = yield* jira
          .transitionIssue(cred, { scope: "OPS", key: "OPS-42", state: "Review" })
          .pipe(Effect.flip)
        expect(ambErr.reason).toBe("validation")
        expect(ambErr.message.toLowerCase()).toContain("multiple transitions")

        // Registry exposes all 4 trackers
        const registry = IssueTrackerRegistry.make({
          github: makeGitHubIssueTracker(),
          gitlab: makeGitLabIssueTracker(),
          linear: makeLinearIssueTracker(),
          jira
        })
        expect(registry.listTrackers().map((t) => t.kind)).toEqual([
          "github",
          "gitlab",
          "linear",
          "jira"
        ])
      })
  )

  it.effect("IssueThreadLinkStore maintains idempotent bidirectional issue <-> project thread links", () =>
    Effect.gen(function*() {
      const store = IssueThreadLinkStore.makeMemory()
      yield* store.linkThread({
        projectId: "prj_1",
        tracker: "linear",
        scope: "ENG",
        key: "ENG-104",
        displayKey: "ENG-104",
        issueTitle: "Ship review pane",
        issueUrl: "https://linear.app/acme/issue/ENG-104",
        conversationId: "conv_work_1",
        threadTitle: "ENG-104: Ship review pane",
        branchName: "oa/eng-104-ship-review-pane",
        linkedAtMs: 1000
      })

      const threads = yield* store.listThreadsForIssue({
        projectId: "prj_1",
        tracker: "linear",
        scope: "ENG",
        key: "ENG-104"
      })
      expect(threads).toHaveLength(1)
      expect(threads[0]?.conversationId).toBe("conv_work_1")

      const issues = yield* store.listIssuesForThread("prj_1", "conv_work_1")
      expect(issues).toHaveLength(1)
      expect(issues[0]?.displayKey).toBe("ENG-104")

      const unlinked = yield* store.unlinkThread({
        projectId: "prj_1",
        tracker: "linear",
        scope: "ENG",
        key: "ENG-104",
        conversationId: "conv_work_1"
      })
      expect(unlinked).toBe(true)
      expect(
        yield* store.listThreadsForIssue({
          projectId: "prj_1",
          tracker: "linear",
          scope: "ENG",
          key: "ENG-104"
        })
      ).toHaveLength(0)
    })
  )
})
