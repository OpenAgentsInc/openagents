import { Effect, Layer } from "effect"
import type {
  IssueActor,
  IssueComment,
  IssueDetail,
  IssueLabel,
  IssueLinkedPullRequest,
  IssueState,
  IssueSummary
} from "@openagentsinc/shared/issue-trackers.ts"
import { parseGitLabRepoSlug } from "@openagentsinc/shared/source-control.ts"
import {
  IssueTracker,
  IssueTrackerError,
  type IssueTrackerApi,
  type IssueTrackerCredential
} from "./IssueTracker.ts"

const DEFAULT_GITLAB_API_BASE_URL = "https://gitlab.com/api/v4"
const DEFAULT_TIMEOUT_MS = 10_000

export interface GitLabIssueTrackerOptions {
  readonly apiBaseUrl?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}

const GITLAB_STATES: ReadonlyArray<IssueState> = [
  { category: "open", name: "Open" },
  { category: "closed", name: "Closed" }
]

const toActor = (raw: unknown): IssueActor | null => {
  if (typeof raw !== "object" || raw === null) return null
  const rec = raw as Record<string, unknown>
  const login =
    typeof rec["username"] === "string" && rec["username"].trim().length > 0
      ? rec["username"].trim()
      : ""
  if (login.length === 0) return null
  return {
    login,
    name: typeof rec["name"] === "string" ? rec["name"] : null,
    avatarUrl: typeof rec["avatar_url"] === "string" ? rec["avatar_url"] : null,
    ...(rec["bot"] === true ? { isBot: true } : {})
  }
}

const toLabels = (raw: unknown): Array<IssueLabel> => {
  if (!Array.isArray(raw)) return []
  const out: Array<IssueLabel> = []
  for (const item of raw) {
    if (typeof item === "string" && item.trim().length > 0) {
      out.push({ name: item.trim(), color: null, description: null })
    } else if (typeof item === "object" && item !== null && typeof (item as Record<string, unknown>)["name"] === "string") {
      const rec = item as Record<string, unknown>
      out.push({
        name: String(rec["name"]),
        color: typeof rec["color"] === "string" ? rec["color"] : null,
        description: typeof rec["description"] === "string" ? rec["description"] : null
      })
    }
  }
  return out
}

const toSummary = (
  rec: Record<string, unknown>,
  host: string,
  scope: string
): IssueSummary => {
  const iid = typeof rec["iid"] === "number" ? rec["iid"] : 0
  const stateStr = typeof rec["state"] === "string" ? rec["state"].toLowerCase() : "opened"
  const assignees = Array.isArray(rec["assignees"])
    ? (rec["assignees"] as ReadonlyArray<unknown>).map(toActor).filter((a): a is IssueActor => a !== null)
    : []
  return {
    tracker: "gitlab",
    host,
    scope,
    key: String(iid),
    displayKey: `#${iid}`,
    title: typeof rec["title"] === "string" ? rec["title"] : "",
    url: typeof rec["web_url"] === "string" ? rec["web_url"] : `https://${host}/${scope}/-/issues/${iid}`,
    author: toActor(rec["author"]),
    state:
      stateStr === "closed"
        ? { category: "closed", name: "Closed" }
        : { category: "open", name: "Open" },
    createdAt: typeof rec["created_at"] === "string" ? rec["created_at"] : new Date(0).toISOString(),
    updatedAt: typeof rec["updated_at"] === "string" ? rec["updated_at"] : new Date(0).toISOString(),
    closedAt: typeof rec["closed_at"] === "string" ? rec["closed_at"] : null,
    assignees,
    labels: toLabels(rec["labels"]),
    commentCount: typeof rec["user_notes_count"] === "number" ? rec["user_notes_count"] : 0,
    linkedThreads: []
  }
}

export const makeGitLabIssueTracker = (
  opts?: GitLabIssueTrackerOptions
): IssueTrackerApi => {
  const apiBaseUrl = (
    opts?.apiBaseUrl ??
    process.env["GITLAB_API_BASE_URL"] ??
    DEFAULT_GITLAB_API_BASE_URL
  ).replace(/\/+$/, "")
  const fetchFn = opts?.fetchImpl ?? fetch
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS

  const request = (
    operation: string,
    credential: IssueTrackerCredential,
    method: "GET" | "POST" | "PUT",
    path: string,
    body?: Record<string, unknown> | undefined
  ): Effect.Effect<unknown, IssueTrackerError> => {
    const token = credential.token.trim()
    if (token.length === 0) {
      return Effect.fail(
        new IssueTrackerError("gitlab", operation, "unauthenticated", "GitLab access token is required.", { status: 401 })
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
              Accept: "application/json",
              "User-Agent": "OpenAgents-ControlPlane/1.0",
              "PRIVATE-TOKEN": token,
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
                : `GitLab API returned HTTP ${res.status}`
            const reason =
              res.status === 401
                ? "unauthenticated"
                : res.status === 429
                  ? "rate_limited"
                  : res.status === 403
                    ? "forbidden"
                    : res.status === 404
                      ? "not_found"
                      : "failed"
            throw new IssueTrackerError("gitlab", operation, reason, msg, { status: res.status })
          }
          return parsed
        } finally {
          clearTimeout(timer)
        }
      },
      catch: (err) => {
        if (err instanceof IssueTrackerError) return err
        return new IssueTrackerError(
          "gitlab",
          operation,
          "failed",
          err instanceof Error ? err.message : "GitLab issues request failed."
        )
      }
    })
  }

  const requireScope = (operation: string, scope: string, hostOverride?: string) => {
    const parsed = parseGitLabRepoSlug(scope, hostOverride ?? "gitlab.com")
    if (!parsed) {
      return Effect.fail(
        new IssueTrackerError("gitlab", operation, "validation", `Invalid GitLab project path: "${scope}"`, { status: 400 })
      )
    }
    return Effect.succeed({
      host: parsed.host,
      projectPath: parsed.projectPath,
      encoded: encodeURIComponent(parsed.projectPath)
    })
  }

  const requireIid = (operation: string, key: string) => {
    const clean = key.trim().replace(/^#/, "")
    if (!/^[1-9]\d*$/.test(clean)) {
      return Effect.fail(
        new IssueTrackerError("gitlab", operation, "not_found", `Invalid GitLab issue IID: "${key}"`, { status: 404 })
      )
    }
    return Effect.succeed(Number(clean))
  }

  return {
    kind: "gitlab",
    displayName: "GitLab Issues",
    defaultHost: "gitlab.com",

    listIssues: (credential, input) =>
      Effect.gen(function*() {
        const { host, projectPath, encoded } = yield* requireScope("listIssues", input.scope, credential.host)
        const glState = input.state === "closed" ? "closed" : input.state === "all" ? "all" : "opened"
        const perPage = Math.min(Math.max(Math.floor(input.limit ?? 30), 1), 100)
        const page = input.cursor && /^[1-9]\d*$/.test(input.cursor) ? Number(input.cursor) : 1
        const qs = new URLSearchParams({
          state: glState,
          per_page: String(perPage),
          page: String(page),
          order_by: input.sort === "created" ? "created_at" : "updated_at",
          sort: "desc",
          with_labels_details: "true"
        })
        if (input.query && input.query.trim().length > 0) qs.set("search", input.query.trim())
        if (input.labels && input.labels.length > 0) qs.set("labels", input.labels.join(","))
        if (input.assignee && input.assignee.trim().length > 0) qs.set("assignee_username", input.assignee.trim())

        const raw = yield* request(
          "listIssues",
          credential,
          "GET",
          `/projects/${encoded}/issues?${qs.toString()}`
        )
        const arr = Array.isArray(raw) ? (raw as ReadonlyArray<Record<string, unknown>>) : []
        return {
          items: arr.map((item) => toSummary(item, host, projectPath)),
          nextCursor: arr.length < perPage ? null : String(page + 1)
        }
      }),

    getIssue: (credential, input) =>
      Effect.gen(function*() {
        const { host, projectPath, encoded } = yield* requireScope("getIssue", input.scope, credential.host)
        const iid = yield* requireIid("getIssue", input.key)
        const basePath = `/projects/${encoded}/issues/${iid}`
        const [issueRaw, notesRaw, relatedMrsRaw] = yield* Effect.all(
          [
            request("getIssue", credential, "GET", basePath),
            request("getIssue", credential, "GET", `${basePath}/notes?per_page=100&sort=asc`).pipe(
              Effect.orElseSucceed(() => [])
            ),
            request("getIssue", credential, "GET", `${basePath}/related_merge_requests`).pipe(
              Effect.orElseSucceed(() => [])
            )
          ],
          { concurrency: 3 }
        )
        const rec = (issueRaw ?? {}) as Record<string, unknown>
        const summary = toSummary(rec, host, projectPath)
        const comments: Array<IssueComment> = Array.isArray(notesRaw)
          ? (notesRaw as ReadonlyArray<Record<string, unknown>>)
              .filter((n) => n["system"] !== true)
              .map((n) => ({
                id: String(n["id"] ?? ""),
                author: toActor(n["author"]),
                body: typeof n["body"] === "string" ? n["body"] : "",
                createdAt: typeof n["created_at"] === "string" ? n["created_at"] : new Date(0).toISOString(),
                url: `${summary.url}#note_${String(n["id"] ?? "")}`
              }))
          : []

        const linkedPullRequests: Array<IssueLinkedPullRequest> = Array.isArray(relatedMrsRaw)
          ? (relatedMrsRaw as ReadonlyArray<Record<string, unknown>>).map((mr) => ({
              provider: "gitlab",
              repoSlug: projectPath,
              number: typeof mr["iid"] === "number" ? mr["iid"] : 0,
              title: typeof mr["title"] === "string" ? mr["title"] : "",
              url: typeof mr["web_url"] === "string" ? mr["web_url"] : "",
              state:
                mr["state"] === "merged"
                  ? "merged"
                  : mr["state"] === "closed"
                    ? "closed"
                    : "open",
              isDraft: mr["draft"] === true || mr["work_in_progress"] === true
            }))
          : []

        const detail: IssueDetail = {
          ...summary,
          body: typeof rec["description"] === "string" ? rec["description"] : "",
          states: [...GITLAB_STATES],
          comments,
          events: [],
          linkedPullRequests
        }
        return detail
      }),

    createIssue: (credential, input) =>
      Effect.gen(function*() {
        const { host, projectPath, encoded } = yield* requireScope("createIssue", input.scope, credential.host)
        const title = input.title.trim()
        if (title.length === 0) {
          return yield* Effect.fail(
            new IssueTrackerError("gitlab", "createIssue", "validation", "Issue title is required.", { status: 400 })
          )
        }
        const raw = yield* request(
          "createIssue",
          credential,
          "POST",
          `/projects/${encoded}/issues`,
          {
            title,
            ...(input.body !== undefined ? { description: input.body } : {}),
            ...(input.labels && input.labels.length > 0 ? { labels: input.labels.join(",") } : {})
          }
        )
        const rec = (raw ?? {}) as Record<string, unknown>
        const iid = typeof rec["iid"] === "number" ? rec["iid"] : 0
        return {
          key: String(iid),
          displayKey: `#${iid}`,
          url: typeof rec["web_url"] === "string" ? rec["web_url"] : `https://${host}/${projectPath}/-/issues/${iid}`
        }
      }),

    addComment: (credential, input) =>
      Effect.gen(function*() {
        const { host, projectPath, encoded } = yield* requireScope("addComment", input.scope, credential.host)
        const iid = yield* requireIid("addComment", input.key)
        const body = input.body.trim()
        if (body.length === 0) {
          return yield* Effect.fail(
            new IssueTrackerError("gitlab", "addComment", "validation", "Comment body is required.", { status: 400 })
          )
        }
        const raw = yield* request(
          "addComment",
          credential,
          "POST",
          `/projects/${encoded}/issues/${iid}/notes`,
          { body }
        )
        const rec = (raw ?? {}) as Record<string, unknown>
        const id = String(rec["id"] ?? "")
        return {
          id,
          url: id ? `https://${host}/${projectPath}/-/issues/${iid}#note_${id}` : null
        }
      }),

    transitionIssue: (credential, input) =>
      Effect.gen(function*() {
        const { encoded } = yield* requireScope("transitionIssue", input.scope, credential.host)
        const iid = yield* requireIid("transitionIssue", input.key)
        const lower = input.state.trim().toLowerCase()
        const isClose = lower === "closed" || lower === "close" || lower === "done"
        yield* request(
          "transitionIssue",
          credential,
          "PUT",
          `/projects/${encoded}/issues/${iid}`,
          { state_event: isClose ? "close" : "reopen" }
        )
        return {
          key: String(iid),
          state: isClose
            ? { category: "closed" as const, name: "Closed" }
            : { category: "open" as const, name: "Open" }
        }
      })
  }
}

export const GitLabIssueTrackerLayer = (
  opts?: GitLabIssueTrackerOptions
): Layer.Layer<IssueTracker> =>
  Layer.sync(IssueTracker, () => makeGitLabIssueTracker(opts))
