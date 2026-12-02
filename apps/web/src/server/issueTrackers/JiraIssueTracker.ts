import { Effect, Layer } from "effect"
import type {
  IssueActor,
  IssueComment,
  IssueDetail,
  IssueEvent,
  IssueState,
  IssueSummary
} from "@openagentsinc/shared/issue-trackers.ts"
import {
  IssueTracker,
  IssueTrackerError,
  type IssueTrackerApi,
  type IssueTrackerCredential
} from "./IssueTracker.ts"
import { adfToMarkdown, hasUnwritableContent, markdownToAdf } from "./JiraAdf.ts"

const DEFAULT_TIMEOUT_MS = 15_000
const CATEGORY_ORDER = ["new", "indeterminate", "done"]
const ISSUE_FIELDS = [
  "summary",
  "status",
  "project",
  "reporter",
  "assignee",
  "labels",
  "created",
  "updated",
  "resolutiondate"
]

export interface JiraIssueTrackerOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}

/**
 * Normalizes a Jira Cloud site name (`acme`, `acme.atlassian.net`, or full HTTPS URL)
 * to its strict HTTPS origin. Rejects non-HTTPS URLs so Basic credentials never leave TLS.
 */
export const normalizeJiraSiteOrigin = (site: string): string | null => {
  const trimmed = site.trim()
  if (trimmed.length === 0) return null
  const named = /^[a-z0-9-]+$/i.test(trimmed) ? `${trimmed}.atlassian.net` : trimmed
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(named) ? named : `https://${named}`)
  } catch {
    return null
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    !url.hostname.includes(".")
  ) {
    return null
  }
  return url.origin
}

const normalizeIso = (value: string): string => {
  const spelled = value.replace(/([+-]\d{2})(\d{2})$/u, "$1:$2")
  const d = new Date(spelled)
  return Number.isNaN(d.getTime()) ? value : d.toISOString()
}

const quoteJql = (value: string): string =>
  `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`

interface JiraStatusRaw {
  readonly name: string
  readonly statusCategory?: { readonly key?: string | undefined } | null | undefined
}

interface JiraUserRaw {
  readonly accountId?: string | undefined
  readonly displayName?: string | null | undefined
  readonly emailAddress?: string | null | undefined
  readonly accountType?: string | null | undefined
  readonly avatarUrls?: Readonly<Record<string, string>> | null | undefined
}

const isClosedStatus = (status: JiraStatusRaw): boolean =>
  status.statusCategory?.key === "done"

const toIssueState = (status: JiraStatusRaw): IssueState => ({
  category: isClosedStatus(status) ? "closed" : "open",
  name: status.name
})

const toActor = (user: JiraUserRaw | null | undefined): IssueActor | null => {
  if (!user) return null
  const login = (user.displayName?.trim() || user.accountId || "").trim()
  if (login.length === 0) return null
  return {
    login,
    name: user.displayName ?? null,
    avatarUrl: user.avatarUrls?.["48x48"] ?? null,
    ...(user.accountType === "app" ? { isBot: true } : {})
  }
}

const toSummary = (
  issue: Record<string, unknown>,
  origin: string,
  host: string,
  scope: string,
  commentCount = 0
): IssueSummary => {
  const key = typeof issue["key"] === "string" ? issue["key"] : ""
  const fields = (issue["fields"] ?? {}) as Record<string, unknown>
  const status = (fields["status"] ?? { name: "To Do" }) as JiraStatusRaw
  const assignee = toActor(fields["assignee"] as JiraUserRaw | null | undefined)
  const rawLabels = Array.isArray(fields["labels"]) ? (fields["labels"] as ReadonlyArray<string>) : []
  return {
    tracker: "jira",
    host,
    scope: scope.trim().toUpperCase(),
    key,
    displayKey: key,
    title: typeof fields["summary"] === "string" ? fields["summary"] : "",
    url: `${origin}/browse/${key}`,
    author: toActor(fields["reporter"] as JiraUserRaw | null | undefined),
    state: toIssueState(status),
    createdAt:
      typeof fields["created"] === "string" ? normalizeIso(fields["created"]) : new Date(0).toISOString(),
    updatedAt:
      typeof fields["updated"] === "string" ? normalizeIso(fields["updated"]) : new Date(0).toISOString(),
    closedAt:
      isClosedStatus(status) && typeof fields["resolutiondate"] === "string"
        ? normalizeIso(fields["resolutiondate"])
        : null,
    assignees: assignee ? [assignee] : [],
    labels: rawLabels.map((name) => ({ name, color: null, description: null })),
    commentCount,
    linkedThreads: []
  }
}

const toWorkflowStates = (issue: Record<string, unknown>): Array<IssueState> => {
  const fields = (issue["fields"] ?? {}) as Record<string, unknown>
  const current = fields["status"] as JiraStatusRaw | undefined
  const transitions = Array.isArray(issue["transitions"])
    ? (issue["transitions"] as ReadonlyArray<{ readonly to?: JiraStatusRaw }>)
    : []
  const byName = new Map<string, JiraStatusRaw>()
  if (current) byName.set(current.name, current)
  for (const t of transitions) {
    if (t.to) byName.set(t.to.name, t.to)
  }
  const rank = (s: JiraStatusRaw) => {
    const idx = CATEGORY_ORDER.indexOf(s.statusCategory?.key ?? "")
    return idx === -1 ? 1 : idx
  }
  return [...byName.values()].sort((a, b) => rank(a) - rank(b)).map(toIssueState)
}

const toChangelogEvents = (histories: ReadonlyArray<Record<string, unknown>>): Array<IssueEvent> => {
  const events: Array<IssueEvent> = []
  for (const entry of histories) {
    const id = String(entry["id"] ?? "")
    const actor = toActor(entry["author"] as JiraUserRaw | null | undefined)
    const createdAt =
      typeof entry["created"] === "string" ? normalizeIso(entry["created"]) : new Date(0).toISOString()
    const items = Array.isArray(entry["items"])
      ? (entry["items"] as ReadonlyArray<Record<string, unknown>>)
      : []
    const resolution = items.find((it) => it["field"] === "resolution")
    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx]!
      const field = String(it["field"] ?? "")
      const from = typeof it["fromString"] === "string" ? it["fromString"] : null
      const to = typeof it["toString"] === "string" ? it["toString"] : null
      if (field === "status") {
        events.push({
          id: `${id}:status${idx}`,
          kind:
            resolution === undefined
              ? "state-changed"
              : resolution["toString"] != null
                ? "closed"
                : "reopened",
          actor,
          createdAt,
          detail: to
        })
      } else if (field === "summary" && to !== null) {
        events.push({ id: `${id}:summary${idx}`, kind: "renamed", actor, createdAt, detail: to })
      } else if (field === "assignee") {
        if (from !== null) events.push({ id: `${id}:unassigned${idx}`, kind: "unassigned", actor, createdAt, detail: from })
        if (to !== null) events.push({ id: `${id}:assigned${idx}`, kind: "assigned", actor, createdAt, detail: to })
      } else if (field === "labels") {
        const before = new Set((from ?? "").split(/\s+/u).filter((w) => w.length > 0))
        const after = new Set((to ?? "").split(/\s+/u).filter((w) => w.length > 0))
        for (const l of after) {
          if (!before.has(l)) events.push({ id: `${id}:label+${l}`, kind: "labeled", actor, createdAt, detail: l })
        }
        for (const l of before) {
          if (!after.has(l)) events.push({ id: `${id}:label-${l}`, kind: "unlabeled", actor, createdAt, detail: l })
        }
      }
    }
  }
  return events
}

export const makeJiraIssueTracker = (
  opts?: JiraIssueTrackerOptions
): IssueTrackerApi => {
  const fetchFn = opts?.fetchImpl ?? fetch
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS

  const resolveSite = (
    operation: string,
    credential: IssueTrackerCredential
  ): Effect.Effect<{ readonly origin: string; readonly host: string; readonly email: string; readonly token: string }, IssueTrackerError> => {
    const rawSite = (credential.site ?? credential.host ?? process.env["JIRA_SITE"] ?? "").trim()
    const origin = normalizeJiraSiteOrigin(rawSite)
    if (!origin) {
      return Effect.fail(
        new IssueTrackerError(
          "jira",
          operation,
          "unauthenticated",
          "Enter the Jira Cloud site as yourteam.atlassian.net.",
          { status: 401 }
        )
      )
    }
    const email = (credential.email ?? process.env["JIRA_EMAIL"] ?? "").trim()
    if (email.length === 0) {
      return Effect.fail(
        new IssueTrackerError("jira", operation, "unauthenticated", "Jira account email is required.", { status: 401 })
      )
    }
    const token = credential.token.trim()
    if (token.length === 0) {
      return Effect.fail(
        new IssueTrackerError("jira", operation, "unauthenticated", "Jira API token is required.", { status: 401 })
      )
    }
    return Effect.succeed({
      origin,
      host: new URL(origin).hostname,
      email,
      token
    })
  }

  const request = (
    operation: string,
    credential: IssueTrackerCredential,
    method: "GET" | "POST" | "PUT",
    path: string,
    body?: Record<string, unknown> | undefined
  ): Effect.Effect<{ readonly data: unknown; readonly origin: string; readonly host: string }, IssueTrackerError> =>
    Effect.gen(function*() {
      const site = yield* resolveSite(operation, credential)
      const authHeader = `Basic ${Buffer.from(`${site.email}:${site.token}`, "utf8").toString("base64")}`
      const data = yield* Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), timeoutMs)
          try {
            const res = await fetchFn(`${site.origin}${path}`, {
              method,
              headers: {
                Accept: "application/json",
                Authorization: authHeader,
                ...(body !== undefined ? { "Content-Type": "application/json" } : {})
              },
              ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
              signal: controller.signal
            })
            if (res.status === 204) return null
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
              const rec =
                typeof parsed === "object" && parsed !== null
                  ? (parsed as Record<string, unknown>)
                  : null
              const errMsgs = Array.isArray(rec?.["errorMessages"])
                ? (rec!["errorMessages"] as ReadonlyArray<unknown>).map(String)
                : []
              const fieldErrs =
                typeof rec?.["errors"] === "object" && rec["errors"] !== null
                  ? Object.values(rec["errors"] as Record<string, unknown>).map(String)
                  : []
              const detail =
                [...errMsgs, ...fieldErrs, typeof rec?.["message"] === "string" ? rec["message"] : ""]
                  .find((s) => s.trim().length > 0)
                  ?.trim() ?? `Jira returned HTTP ${res.status}.`
              if (res.status === 429) {
                const retryAfter = res.headers.get("retry-after")?.trim()
                const retrySecs = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined
                throw new IssueTrackerError("jira", operation, "rate_limited", detail, {
                  status: 429,
                  retryAtMs: retrySecs !== undefined ? Date.now() + retrySecs * 1000 : undefined
                })
              }
              const reason =
                res.status === 401
                  ? "unauthenticated"
                  : res.status === 403
                    ? "forbidden"
                    : res.status === 404
                      ? "not_found"
                      : "failed"
              throw new IssueTrackerError("jira", operation, reason, detail, { status: res.status })
            }
            return parsed
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) => {
          if (err instanceof IssueTrackerError) return err
          return new IssueTrackerError(
            "jira",
            operation,
            "failed",
            err instanceof Error ? err.message : "Jira REST request failed."
          )
        }
      })
      return { data, origin: site.origin, host: site.host }
    })

  const requireIssueKey = (operation: string, key: string) => {
    const clean = key.trim().toUpperCase()
    if (!/^[A-Z][A-Z0-9_]*-[1-9]\d*$/u.test(clean)) {
      return Effect.fail(
        new IssueTrackerError("jira", operation, "not_found", `Invalid Jira issue key: "${key}".`, { status: 404 })
      )
    }
    return Effect.succeed(clean)
  }

  return {
    kind: "jira",
    displayName: "Jira Cloud",
    defaultHost: "atlassian.net",

    listIssues: (credential, input) =>
      Effect.gen(function*() {
        const project = input.scope.trim().toUpperCase()
        if (project.length === 0) {
          return yield* Effect.fail(
            new IssueTrackerError("jira", "listIssues", "validation", "Jira project key is required.", { status: 400 })
          )
        }
        const state = input.state ?? "open"
        const q = input.query?.trim() ?? ""
        const refMatch =
          q.length > 0 ? new RegExp(`^(?:${project}-|#)?([1-9]\\d*)$`, "iu").exec(q) : null

        const buildJql = (withKeyLookup: boolean): string => {
          const clauses: Array<string> = [`project = ${quoteJql(project)}`]
          if (state !== "all") {
            clauses.push(`statusCategory ${state === "closed" ? "=" : "!="} Done`)
          }
          if (input.assignee && input.assignee.trim().length > 0) {
            clauses.push(`assignee = ${quoteJql(input.assignee.trim())}`)
          }
          for (const lbl of input.labels ?? []) {
            if (lbl.trim().length > 0) {
              clauses.push(`labels = ${quoteJql(lbl.trim())}`)
            }
          }
          if (q.length > 0) {
            clauses.push(
              refMatch && withKeyLookup
                ? `(text ~ ${quoteJql(q)} OR key = ${quoteJql(`${project}-${refMatch[1]}`)})`
                : `text ~ ${quoteJql(q)}`
            )
          }
          return `${clauses.join(" AND ")} ORDER BY ${input.sort === "created" ? "created" : "updated"} DESC`
        }

        const runSearch = (withKeyLookup: boolean) =>
          request("listIssues", credential, "POST", "/rest/api/3/search/jql", {
            jql: buildJql(withKeyLookup),
            maxResults: Math.min(Math.max(Math.floor(input.limit ?? 30), 1), 100),
            fields: ISSUE_FIELDS,
            ...(input.cursor ? { nextPageToken: input.cursor } : {})
          })

        const { data, origin, host } = yield* runSearch(true).pipe(
          Effect.catchIf(
            (err) => refMatch !== null && err.reason === "failed",
            () => runSearch(false)
          )
        )
        const rec = (data ?? {}) as Record<string, unknown>
        const issues = Array.isArray(rec["issues"])
          ? (rec["issues"] as ReadonlyArray<Record<string, unknown>>)
          : []
        return {
          items: issues.map((iss) => toSummary(iss, origin, host, project)),
          nextCursor: typeof rec["nextPageToken"] === "string" ? rec["nextPageToken"] : null
        }
      }),

    getIssue: (credential, input) =>
      Effect.gen(function*() {
        const key = yield* requireIssueKey("getIssue", input.key)
        const [issueRes, commentsRes] = yield* Effect.all(
          [
            request(
              "getIssue",
              credential,
              "GET",
              `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${encodeURIComponent([...ISSUE_FIELDS, "description"].join(","))}&expand=transitions,changelog`
            ),
            request(
              "getIssue",
              credential,
              "GET",
              `/rest/api/3/issue/${encodeURIComponent(key)}/comment?startAt=0&maxResults=50&orderBy=-created`
            ).pipe(
              Effect.orElseSucceed(() => ({ data: { comments: [], total: 0 }, origin: "", host: "" }))
            )
          ],
          { concurrency: 2 }
        )

        const issue = (issueRes.data ?? {}) as Record<string, unknown>
        const fields = (issue["fields"] ?? {}) as Record<string, unknown>
        const projectObj = (fields["project"] ?? {}) as Record<string, unknown>
        const commentPayload = (commentsRes.data ?? {}) as Record<string, unknown>
        const rawComments = Array.isArray(commentPayload["comments"])
          ? (commentPayload["comments"] as ReadonlyArray<Record<string, unknown>>)
          : []
        const totalComments =
          typeof commentPayload["total"] === "number" ? commentPayload["total"] : rawComments.length

        const scope =
          typeof projectObj["key"] === "string" && projectObj["key"].length > 0
            ? projectObj["key"]
            : input.scope
        const summary = toSummary(issue, issueRes.origin, issueRes.host, scope, totalComments)
        const comments: Array<IssueComment> = rawComments.map((c) => ({
          id: String(c["id"] ?? ""),
          author: toActor(c["author"] as JiraUserRaw | null | undefined),
          body: adfToMarkdown(c["body"]),
          createdAt:
            typeof c["created"] === "string" ? normalizeIso(c["created"]) : new Date(0).toISOString(),
          url: `${summary.url}?focusedCommentId=${String(c["id"] ?? "")}`,
          ...(c["jsdPublic"] === false ? { internal: true } : {})
        }))

        const changelog = (issue["changelog"] ?? {}) as Record<string, unknown>
        const histories = Array.isArray(changelog["histories"])
          ? (changelog["histories"] as ReadonlyArray<Record<string, unknown>>)
          : []

        const detail: IssueDetail = {
          ...summary,
          body: adfToMarkdown(fields["description"]),
          states: toWorkflowStates(issue),
          comments,
          events: toChangelogEvents(histories),
          linkedPullRequests: [],
          ...(projectObj["projectTypeKey"] === "service_desk"
            ? { supportsInternalComments: true }
            : {})
        }
        return detail
      }),

    createIssue: (credential, input) =>
      Effect.gen(function*() {
        const project = input.scope.trim().toUpperCase()
        const title = input.title.trim()
        if (project.length === 0 || title.length === 0) {
          return yield* Effect.fail(
            new IssueTrackerError("jira", "createIssue", "validation", "Jira project key and title are required.", { status: 400 })
          )
        }
        for (const label of input.labels ?? []) {
          if (/\s/u.test(label.trim())) {
            return yield* Effect.fail(
              new IssueTrackerError("jira", "createIssue", "validation", `Jira labels cannot contain spaces: "${label}".`, { status: 400 })
            )
          }
        }

        const typesRes = yield* request(
          "createIssue",
          credential,
          "GET",
          `/rest/api/3/issue/createmeta/${encodeURIComponent(project)}/issuetypes?maxResults=50`
        )
        const typesRec = (typesRes.data ?? {}) as Record<string, unknown>
        const types = Array.isArray(typesRec["issueTypes"])
          ? (typesRec["issueTypes"] as ReadonlyArray<{ readonly id: string; readonly name: string; readonly subtask?: boolean }>)
          : []
        const chosenType =
          types.find((t) => t.name === "Task") ?? types.find((t) => t.subtask !== true)
        if (!chosenType) {
          return yield* Effect.fail(
            new IssueTrackerError("jira", "createIssue", "failed", `Jira project ${project} has no creatable issue type.`)
          )
        }

        const bodyText = (input.body ?? "").trim()
        const createdRes = yield* request("createIssue", credential, "POST", "/rest/api/3/issue", {
          fields: {
            project: { key: project },
            issuetype: { id: chosenType.id },
            summary: title,
            ...(bodyText.length > 0 ? { description: markdownToAdf(bodyText) } : {}),
            ...(input.labels && input.labels.length > 0
              ? { labels: input.labels.map((l) => l.trim()) }
              : {})
          }
        })
        const createdRec = (createdRes.data ?? {}) as Record<string, unknown>
        const key = typeof createdRec["key"] === "string" ? createdRec["key"] : ""
        return {
          key,
          displayKey: key,
          url: `${createdRes.origin}/browse/${key}`
        }
      }),

    addComment: (credential, input) =>
      Effect.gen(function*() {
        const key = yield* requireIssueKey("addComment", input.key)
        const project = input.scope.trim().toUpperCase()
        if (project && !key.startsWith(`${project}-`)) {
          return yield* Effect.fail(
            new IssueTrackerError("jira", "addComment", "forbidden", `${key} does not belong to Jira project ${project}.`, { status: 403 })
          )
        }
        const bodyText = input.body.trim()
        if (bodyText.length === 0) {
          return yield* Effect.fail(
            new IssueTrackerError("jira", "addComment", "validation", "Comment body is required.", { status: 400 })
          )
        }

        const adfBody = markdownToAdf(bodyText)
        const payload: Record<string, unknown> =
          input.audience !== undefined
            ? {
                body: adfBody,
                properties: [
                  { key: "sd.public.comment", value: { internal: input.audience === "internal" } }
                ]
              }
            : { body: adfBody }

        const res = yield* request(
          "addComment",
          credential,
          "POST",
          `/rest/api/3/issue/${encodeURIComponent(key)}/comment`,
          payload
        )
        const rec = (res.data ?? {}) as Record<string, unknown>
        const id = String(rec["id"] ?? "")
        return {
          id,
          url: id ? `${res.origin}/browse/${key}?focusedCommentId=${id}` : null
        }
      }),

    transitionIssue: (credential, input) =>
      Effect.gen(function*() {
        const key = yield* requireIssueKey("transitionIssue", input.key)
        const project = input.scope.trim().toUpperCase()
        if (project && !key.startsWith(`${project}-`)) {
          return yield* Effect.fail(
            new IssueTrackerError("jira", "transitionIssue", "forbidden", `${key} does not belong to Jira project ${project}.`, { status: 403 })
          )
        }
        const issueRes = yield* request(
          "transitionIssue",
          credential,
          "GET",
          `/rest/api/3/issue/${encodeURIComponent(key)}?fields=status,description&expand=transitions`
        )
        const issue = (issueRes.data ?? {}) as Record<string, unknown>
        const fields = (issue["fields"] ?? {}) as Record<string, unknown>
        const currentStatus = (fields["status"] ?? { name: "" }) as JiraStatusRaw
        if (currentStatus.name.toLowerCase() === input.state.trim().toLowerCase()) {
          return { key, state: toIssueState(currentStatus) }
        }
        const transitions = Array.isArray(issue["transitions"])
          ? (issue["transitions"] as ReadonlyArray<{
              readonly id: string
              readonly name: string
              readonly to: JiraStatusRaw
            }>)
          : []

        const targetLower = input.state.trim().toLowerCase()
        const byMoveName = transitions.find((t) => t.name.toLowerCase() === targetLower)
        const reaching = transitions.filter((t) => t.to.name.toLowerCase() === targetLower)
        if (!byMoveName && reaching.length > 1) {
          return yield* Effect.fail(
            new IssueTrackerError(
              "jira",
              "transitionIssue",
              "validation",
              `Multiple transitions reach "${input.state}": ${reaching.map((t) => `"${t.name}"`).join(", ")}. Specify the transition name.`,
              { status: 400 }
            )
          )
        }
        const chosen = byMoveName ?? reaching[0]
        if (!chosen) {
          return yield* Effect.fail(
            new IssueTrackerError(
              "jira",
              "transitionIssue",
              "validation",
              `No Jira workflow transition to "${input.state}" from "${currentStatus.name}".`,
              { status: 400 }
            )
          )
        }
        yield* request(
          "transitionIssue",
          credential,
          "POST",
          `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`,
          { transition: { id: chosen.id } }
        )
        return {
          key,
          state: toIssueState(chosen.to)
        }
      })
  }
}

export { hasUnwritableContent }

export const JiraIssueTrackerLayer = (
  opts?: JiraIssueTrackerOptions
): Layer.Layer<IssueTracker> =>
  Layer.sync(IssueTracker, () => makeJiraIssueTracker(opts))
