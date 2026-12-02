import { Effect, Layer } from "effect"
import type {
  IssueActor,
  IssueComment,
  IssueDetail,
  IssueLabel,
  IssueState,
  IssueSummary
} from "@openagentsinc/shared/issue-trackers.ts"
import { parseGitHubRepoSlug } from "../GitHubPrService.ts"
import {
  IssueTracker,
  IssueTrackerError,
  type IssueTrackerApi,
  type IssueTrackerCredential
} from "./IssueTracker.ts"

const DEFAULT_GITHUB_API_BASE_URL = "https://api.github.com"
const DEFAULT_TIMEOUT_MS = 10_000
const GITHUB_API_VERSION = "2022-11-28"

export interface GitHubIssueTrackerOptions {
  readonly apiBaseUrl?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}

const GITHUB_STATES: ReadonlyArray<IssueState> = [
  { category: "open", name: "Open" },
  { category: "closed", name: "Closed" }
]

const toActor = (raw: unknown): IssueActor | null => {
  if (typeof raw !== "object" || raw === null) return null
  const rec = raw as Record<string, unknown>
  const login = typeof rec["login"] === "string" ? rec["login"].trim() : ""
  if (login.length === 0) return null
  return {
    login,
    name: typeof rec["name"] === "string" ? rec["name"] : null,
    avatarUrl: typeof rec["avatar_url"] === "string" ? rec["avatar_url"] : null,
    ...(rec["type"] === "Bot" || login.endsWith("[bot]") ? { isBot: true } : {})
  }
}

const toLabels = (raw: unknown): Array<IssueLabel> => {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((l): l is Record<string, unknown> => typeof l === "object" && l !== null && typeof (l as Record<string, unknown>)["name"] === "string")
    .map((l) => ({
      name: String(l["name"]),
      color: typeof l["color"] === "string" ? l["color"] : null,
      description: typeof l["description"] === "string" ? l["description"] : null
    }))
}

const toIssueState = (state: string, reason?: string | null): IssueState =>
  state.toLowerCase() === "closed"
    ? {
        category: "closed",
        name: "Closed",
        ...(typeof reason === "string" && reason.length > 0 ? { closeReason: reason } : {})
      }
    : { category: "open", name: "Open" }

const toSummary = (
  rec: Record<string, unknown>,
  host: string,
  scope: string
): IssueSummary => {
  const num = typeof rec["number"] === "number" ? rec["number"] : 0
  const assignees = Array.isArray(rec["assignees"])
    ? (rec["assignees"] as ReadonlyArray<unknown>).map(toActor).filter((a): a is IssueActor => a !== null)
    : []
  return {
    tracker: "github",
    host,
    scope,
    key: String(num),
    displayKey: `#${num}`,
    title: typeof rec["title"] === "string" ? rec["title"] : "",
    url: typeof rec["html_url"] === "string" ? rec["html_url"] : `https://${host}/${scope}/issues/${num}`,
    author: toActor(rec["user"]),
    state: toIssueState(
      typeof rec["state"] === "string" ? rec["state"] : "open",
      typeof rec["state_reason"] === "string" ? rec["state_reason"] : null
    ),
    createdAt: typeof rec["created_at"] === "string" ? rec["created_at"] : new Date(0).toISOString(),
    updatedAt: typeof rec["updated_at"] === "string" ? rec["updated_at"] : new Date(0).toISOString(),
    closedAt: typeof rec["closed_at"] === "string" ? rec["closed_at"] : null,
    assignees,
    labels: toLabels(rec["labels"]),
    commentCount: typeof rec["comments"] === "number" ? rec["comments"] : 0,
    linkedThreads: []
  }
}

export const makeGitHubIssueTracker = (
  opts?: GitHubIssueTrackerOptions
): IssueTrackerApi => {
  const apiBaseUrl = (opts?.apiBaseUrl ?? DEFAULT_GITHUB_API_BASE_URL).replace(/\/+$/, "")
  const fetchFn = opts?.fetchImpl ?? fetch
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS

  const request = (
    operation: string,
    credential: IssueTrackerCredential,
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: Record<string, unknown> | undefined
  ): Effect.Effect<unknown, IssueTrackerError> => {
    const token = credential.token.trim()
    if (token.length === 0) {
      return Effect.fail(
        new IssueTrackerError("github", operation, "unauthenticated", "GitHub access token is required.", { status: 401 })
      )
    }
    return Effect.tryPromise({
      try: async () => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const res = await fetchFn(`${apiBaseUrl}${path}`, {
            method,
            headers: {
              Accept: "application/vnd.github+json",
              "X-GitHub-Api-Version": GITHUB_API_VERSION,
              "User-Agent": "OpenAgents-ControlPlane/1.0",
              Authorization: `Bearer ${token}`,
              ...(body !== undefined ? { "Content-Type": "application/json" } : {})
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            signal: controller.signal
          })
          const text = await res.text()
          let parsed: unknown = null
          if (text.length > 0) {
            try {
              parsed = JSON.parse(text) as unknown
            } catch {
              parsed = { message: text.slice(0, 400) }
            }
          }
          if (!res.ok) {
            const msg =
              typeof parsed === "object" && parsed !== null && typeof (parsed as Record<string, unknown>)["message"] === "string"
                ? String((parsed as Record<string, unknown>)["message"])
                : `GitHub API returned HTTP ${res.status}`
            const reason =
              res.status === 401
                ? "unauthenticated"
                : res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0"
                  ? "rate_limited"
                  : res.status === 429
                    ? "rate_limited"
                    : res.status === 403
                      ? "forbidden"
                      : res.status === 404
                        ? "not_found"
                        : "failed"
            throw new IssueTrackerError("github", operation, reason, msg, { status: res.status })
          }
          return parsed
        } finally {
          clearTimeout(timer)
        }
      },
      catch: (err) => {
        if (err instanceof IssueTrackerError) return err
        return new IssueTrackerError(
          "github",
          operation,
          "failed",
          err instanceof Error ? err.message : "GitHub issues request failed."
        )
      }
    })
  }

  const requireScope = (operation: string, scope: string) => {
    const parsed = parseGitHubRepoSlug(scope)
    if (!parsed) {
      return Effect.fail(
        new IssueTrackerError("github", operation, "validation", `Invalid GitHub repo scope: "${scope}"`, { status: 400 })
      )
    }
    return Effect.succeed({
      owner: parsed.owner,
      repo: parsed.repo,
      canonical: `${parsed.owner}/${parsed.repo}`
    })
  }

  const requireIssueNumber = (operation: string, key: string) => {
    const clean = key.trim().replace(/^#/, "")
    if (!/^[1-9]\d*$/.test(clean)) {
      return Effect.fail(
        new IssueTrackerError("github", operation, "not_found", `Invalid GitHub issue number: "${key}"`, { status: 404 })
      )
    }
    return Effect.succeed(Number(clean))
  }

  return {
    kind: "github",
    displayName: "GitHub Issues",
    defaultHost: "github.com",

    listIssues: (credential, input) =>
      Effect.gen(function*() {
        const { owner, repo, canonical } = yield* requireScope("listIssues", input.scope)
        const host = credential.host?.trim() || "github.com"
        const state = input.state ?? "open"
        const perPage = Math.min(Math.max(Math.floor(input.limit ?? 30), 1), 100)
        const page = input.cursor && /^[1-9]\d*$/.test(input.cursor) ? Number(input.cursor) : 1
        const qs = new URLSearchParams({
          state,
          per_page: String(perPage),
          page: String(page),
          sort: input.sort === "created" ? "created" : "updated",
          direction: "desc"
        })
        if (input.labels && input.labels.length > 0) {
          qs.set("labels", input.labels.join(","))
        }
        if (input.assignee && input.assignee.trim().length > 0) {
          qs.set("assignee", input.assignee.trim())
        }
        const raw = yield* request(
          "listIssues",
          credential,
          "GET",
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?${qs.toString()}`
        )
        const arr = Array.isArray(raw) ? (raw as ReadonlyArray<Record<string, unknown>>) : []
        // GitHub `/issues` includes PRs; filter them out cleanly
        const queryLower = input.query?.trim().toLowerCase() ?? ""
        const items = arr
          .filter((item) => item["pull_request"] === undefined)
          .map((item) => toSummary(item, host, canonical))
          .filter(
            (issue) =>
              queryLower.length === 0 ||
              issue.title.toLowerCase().includes(queryLower) ||
              issue.displayKey.toLowerCase().includes(queryLower)
          )
        return {
          items,
          nextCursor: arr.length < perPage ? null : String(page + 1)
        }
      }),

    getIssue: (credential, input) =>
      Effect.gen(function*() {
        const { owner, repo, canonical } = yield* requireScope("getIssue", input.scope)
        const num = yield* requireIssueNumber("getIssue", input.key)
        const host = credential.host?.trim() || "github.com"
        const basePath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${num}`
        const [issueRaw, commentsRaw] = yield* Effect.all(
          [
            request("getIssue", credential, "GET", basePath),
            request("getIssue", credential, "GET", `${basePath}/comments?per_page=100`).pipe(
              Effect.orElseSucceed(() => [])
            )
          ],
          { concurrency: 2 }
        )
        const rec = (issueRaw ?? {}) as Record<string, unknown>
        const summary = toSummary(rec, host, canonical)
        const comments: Array<IssueComment> = Array.isArray(commentsRaw)
          ? (commentsRaw as ReadonlyArray<Record<string, unknown>>).map((c) => ({
              id: String(c["id"] ?? ""),
              author: toActor(c["user"]),
              body: typeof c["body"] === "string" ? c["body"] : "",
              createdAt: typeof c["created_at"] === "string" ? c["created_at"] : new Date(0).toISOString(),
              url: typeof c["html_url"] === "string" ? c["html_url"] : null
            }))
          : []
        const detail: IssueDetail = {
          ...summary,
          body: typeof rec["body"] === "string" ? rec["body"] : "",
          states: [...GITHUB_STATES],
          comments,
          events: [],
          linkedPullRequests: []
        }
        return detail
      }),

    createIssue: (credential, input) =>
      Effect.gen(function*() {
        const { owner, repo, canonical } = yield* requireScope("createIssue", input.scope)
        const title = input.title.trim()
        if (title.length === 0) {
          return yield* Effect.fail(
            new IssueTrackerError("github", "createIssue", "validation", "Issue title is required.", { status: 400 })
          )
        }
        const raw = yield* request(
          "createIssue",
          credential,
          "POST",
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
          {
            title,
            ...(input.body !== undefined ? { body: input.body } : {}),
            ...(input.labels && input.labels.length > 0 ? { labels: [...input.labels] } : {}),
            ...(input.assignees && input.assignees.length > 0 ? { assignees: [...input.assignees] } : {})
          }
        )
        const rec = (raw ?? {}) as Record<string, unknown>
        const num = typeof rec["number"] === "number" ? rec["number"] : 0
        const host = credential.host?.trim() || "github.com"
        return {
          key: String(num),
          displayKey: `#${num}`,
          url: typeof rec["html_url"] === "string" ? rec["html_url"] : `https://${host}/${canonical}/issues/${num}`
        }
      }),

    addComment: (credential, input) =>
      Effect.gen(function*() {
        const { owner, repo } = yield* requireScope("addComment", input.scope)
        const num = yield* requireIssueNumber("addComment", input.key)
        const body = input.body.trim()
        if (body.length === 0) {
          return yield* Effect.fail(
            new IssueTrackerError("github", "addComment", "validation", "Comment body is required.", { status: 400 })
          )
        }
        const raw = yield* request(
          "addComment",
          credential,
          "POST",
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${num}/comments`,
          { body }
        )
        const rec = (raw ?? {}) as Record<string, unknown>
        return {
          id: String(rec["id"] ?? ""),
          url: typeof rec["html_url"] === "string" ? rec["html_url"] : null
        }
      }),

    transitionIssue: (credential, input) =>
      Effect.gen(function*() {
        const { owner, repo } = yield* requireScope("transitionIssue", input.scope)
        const num = yield* requireIssueNumber("transitionIssue", input.key)
        const lower = input.state.trim().toLowerCase()
        const targetState =
          lower === "closed" || lower === "close" || lower === "done" ? "closed" : "open"
        yield* request(
          "transitionIssue",
          credential,
          "PATCH",
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${num}`,
          { state: targetState }
        )
        return {
          key: String(num),
          state:
            targetState === "closed"
              ? { category: "closed" as const, name: "Closed" }
              : { category: "open" as const, name: "Open" }
        }
      })
  }
}

export const GitHubIssueTrackerLayer = (
  opts?: GitHubIssueTrackerOptions
): Layer.Layer<IssueTracker> =>
  Layer.sync(IssueTracker, () => makeGitHubIssueTracker(opts))
