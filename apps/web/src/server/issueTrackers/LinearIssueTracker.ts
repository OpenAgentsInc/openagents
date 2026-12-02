import { Effect, Layer } from "effect"
import type {
  IssueActor,
  IssueComment,
  IssueDetail,
  IssueEvent,
  IssueLabel,
  IssueLinkedPullRequest,
  IssueState,
  IssueSummary
} from "@openagentsinc/shared/issue-trackers.ts"
import {
  IssueTracker,
  IssueTrackerError,
  type IssueTrackerApi,
  type IssueTrackerCredential
} from "./IssueTracker.ts"

const DEFAULT_LINEAR_API_URL = "https://api.linear.app/graphql"
const DEFAULT_TIMEOUT_MS = 15_000
const CLOSED_STATE_TYPES = ["completed", "canceled", "duplicate"]
const STATE_TYPE_ORDER = [
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
  "duplicate"
]

export interface LinearIssueTrackerOptions {
  readonly apiUrl?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}

interface LinearWorkflowStateRaw {
  readonly id: string
  readonly name: string
  readonly type: string
  readonly position?: number | null | undefined
}

interface LinearUserRaw {
  readonly id: string
  readonly displayName?: string | null | undefined
  readonly name?: string | null | undefined
  readonly email?: string | null | undefined
  readonly avatarUrl?: string | null | undefined
}

const LINEAR_ISSUE_FIELDS = `
  id
  identifier
  title
  description
  url
  createdAt
  updatedAt
  completedAt
  canceledAt
  state { id name type position }
  creator { id displayName name email avatarUrl }
  assignee { id displayName name email avatarUrl }
  labels { nodes { id name color description } }
`

const QUERY_LIST_ISSUES = `
query OpenAgentsListIssues($first: Int!, $after: String, $filter: IssueFilter, $orderBy: PaginationOrderBy) {
  issues(first: $first, after: $after, filter: $filter, orderBy: $orderBy) {
    nodes { ${LINEAR_ISSUE_FIELDS} }
    pageInfo { hasNextPage endCursor }
  }
}
`

const QUERY_GET_ISSUE = `
query OpenAgentsGetIssue($id: String!) {
  issue(id: $id) {
    ${LINEAR_ISSUE_FIELDS}
    team {
      id
      key
      states { nodes { id name type position } }
    }
    comments(first: 50) {
      nodes {
        id
        body
        createdAt
        url
        user { id displayName name email avatarUrl }
      }
    }
    history(first: 50) {
      nodes {
        id
        createdAt
        actor { id displayName name email avatarUrl }
        fromState { id name type }
        toState { id name type }
        fromTitle
        toTitle
        addedLabels { id name }
        removedLabels { id name }
      }
    }
    attachments(first: 25) {
      nodes { id title url metadata }
    }
  }
}
`

const QUERY_GET_TEAM = `
query OpenAgentsGetTeam($key: String!) {
  teams(filter: { key: { eq: $key } }, first: 1) {
    nodes {
      id
      key
      name
      states { nodes { id name type position } }
      labels { nodes { id name color description } }
      members { nodes { id displayName name email avatarUrl } }
    }
  }
  issueLabels(first: 100) {
    nodes { id name color description }
  }
}
`

const MUTATION_CREATE_ISSUE = `
mutation OpenAgentsCreateIssue($input: IssueCreateInput!) {
  issueCreate(input: $input) {
    success
    issue { id identifier url }
  }
}
`

const MUTATION_CREATE_COMMENT = `
mutation OpenAgentsCreateComment($input: CommentCreateInput!) {
  commentCreate(input: $input) {
    success
    comment { id url }
  }
}
`

const MUTATION_UPDATE_ISSUE = `
mutation OpenAgentsUpdateIssue($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) {
    success
    issue { id identifier state { id name type } }
  }
}
`

const PULL_REQUEST_URL_RE =
  /^https:\/\/(?:github\.com\/([^/]+\/[^/]+)\/pull|gitlab\.com\/(.+?)\/-\/merge_requests)\/(\d+)\/?(?:[?#]|$)/u

const parseLinearIdentifier = (key: string): string | null =>
  /^[A-Za-z][A-Za-z0-9]*-[1-9]\d*$/.test(key.trim()) ? key.trim().toUpperCase() : null

const toActor = (user: LinearUserRaw | null | undefined): IssueActor | null => {
  if (!user) return null
  const login = (user.displayName ?? user.name ?? user.email ?? user.id ?? "").trim()
  if (login.length === 0) return null
  return {
    login,
    name: user.name ?? null,
    avatarUrl: user.avatarUrl ?? null
  }
}

const toState = (state: LinearWorkflowStateRaw): IssueState =>
  CLOSED_STATE_TYPES.includes(state.type)
    ? { category: "closed", name: state.name, closeReason: state.type }
    : { category: "open", name: state.name }

const sortWorkflowStates = (
  states: ReadonlyArray<LinearWorkflowStateRaw>
): Array<LinearWorkflowStateRaw> =>
  [...states].sort(
    (a, b) =>
      STATE_TYPE_ORDER.indexOf(a.type) - STATE_TYPE_ORDER.indexOf(b.type) ||
      (a.position ?? 0) - (b.position ?? 0)
  )

const toSummary = (
  node: Record<string, unknown>,
  scope: string,
  commentCount = 0
): IssueSummary => {
  const identifier = typeof node["identifier"] === "string" ? node["identifier"] : ""
  const stateObj = (node["state"] ?? { id: "", name: "Open", type: "unstarted" }) as LinearWorkflowStateRaw
  const labelsObj = (node["labels"] ?? { nodes: [] }) as { readonly nodes?: ReadonlyArray<Record<string, unknown>> }
  const labels: Array<IssueLabel> = (labelsObj.nodes ?? []).map((l) => ({
    name: String(l["name"] ?? ""),
    color: typeof l["color"] === "string" ? l["color"] : null,
    description: typeof l["description"] === "string" ? l["description"] : null
  }))
  const assignee = toActor(node["assignee"] as LinearUserRaw | null | undefined)
  return {
    tracker: "linear",
    host: "linear.app",
    scope: scope.trim().toUpperCase(),
    key: identifier,
    displayKey: identifier,
    title: typeof node["title"] === "string" ? node["title"] : "",
    url: typeof node["url"] === "string" ? node["url"] : `https://linear.app/issue/${identifier}`,
    author: toActor(node["creator"] as LinearUserRaw | null | undefined),
    state: toState(stateObj),
    createdAt: typeof node["createdAt"] === "string" ? node["createdAt"] : new Date(0).toISOString(),
    updatedAt: typeof node["updatedAt"] === "string" ? node["updatedAt"] : new Date(0).toISOString(),
    closedAt:
      typeof node["completedAt"] === "string"
        ? node["completedAt"]
        : typeof node["canceledAt"] === "string"
          ? node["canceledAt"]
          : null,
    assignees: assignee ? [assignee] : [],
    labels,
    commentCount,
    linkedThreads: []
  }
}

const toLinkedPrs = (attachments: ReadonlyArray<Record<string, unknown>>): Array<IssueLinkedPullRequest> => {
  const seen = new Set<string>()
  const out: Array<IssueLinkedPullRequest> = []
  for (const att of attachments) {
    const url = typeof att["url"] === "string" ? att["url"] : ""
    const match = PULL_REQUEST_URL_RE.exec(url)
    if (!match || seen.has(url)) continue
    seen.add(url)
    const meta =
      typeof att["metadata"] === "object" && att["metadata"] !== null
        ? (att["metadata"] as Record<string, unknown>)
        : {}
    const status = meta["status"]
    const isGitLab = match[2] !== undefined
    out.push({
      provider: isGitLab ? "gitlab" : "github",
      repoSlug: match[1] ?? match[2]!,
      number: Number(match[3]),
      title: typeof att["title"] === "string" && att["title"].trim().length > 0 ? att["title"].trim() : url,
      url,
      state: status === "merged" ? "merged" : status === "closed" ? "closed" : "open",
      isDraft: status === "draft" || meta["draft"] === true
    })
  }
  return out
}

const toEvents = (history: ReadonlyArray<Record<string, unknown>>): Array<IssueEvent> => {
  const events: Array<IssueEvent> = []
  for (const entry of history) {
    const id = String(entry["id"] ?? "")
    const createdAt = typeof entry["createdAt"] === "string" ? entry["createdAt"] : new Date(0).toISOString()
    const actor = toActor(entry["actor"] as LinearUserRaw | null | undefined)
    const fromState = entry["fromState"] as LinearWorkflowStateRaw | null | undefined
    const toStateObj = entry["toState"] as LinearWorkflowStateRaw | null | undefined
    if (toStateObj && toStateObj.id !== fromState?.id) {
      const wasClosed = fromState != null && CLOSED_STATE_TYPES.includes(fromState.type)
      const isClosed = CLOSED_STATE_TYPES.includes(toStateObj.type)
      events.push({
        id: `${id}:state`,
        kind: isClosed && !wasClosed ? "closed" : wasClosed && !isClosed ? "reopened" : "state-changed",
        actor,
        createdAt,
        detail: toStateObj.name
      })
    }
    const addedLabels = Array.isArray(entry["addedLabels"])
      ? (entry["addedLabels"] as ReadonlyArray<Record<string, unknown>>)
      : []
    for (const lbl of addedLabels) {
      events.push({
        id: `${id}:label+${String(lbl["id"] ?? lbl["name"])}`,
        kind: "labeled",
        actor,
        createdAt,
        detail: String(lbl["name"] ?? "")
      })
    }
    const removedLabels = Array.isArray(entry["removedLabels"])
      ? (entry["removedLabels"] as ReadonlyArray<Record<string, unknown>>)
      : []
    for (const lbl of removedLabels) {
      events.push({
        id: `${id}:label-${String(lbl["id"] ?? lbl["name"])}`,
        kind: "unlabeled",
        actor,
        createdAt,
        detail: String(lbl["name"] ?? "")
      })
    }
    if (typeof entry["toTitle"] === "string" && entry["toTitle"] !== entry["fromTitle"]) {
      events.push({
        id: `${id}:title`,
        kind: "renamed",
        actor,
        createdAt,
        detail: entry["toTitle"]
      })
    }
  }
  return events
}

export const makeLinearIssueTracker = (
  opts?: LinearIssueTrackerOptions
): IssueTrackerApi => {
  const apiUrl = (opts?.apiUrl ?? process.env["LINEAR_API_URL"] ?? DEFAULT_LINEAR_API_URL).trim()
  const fetchFn = opts?.fetchImpl ?? fetch
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS

  const graphql = <T>(
    operation: string,
    credential: IssueTrackerCredential,
    query: string,
    variables: Record<string, unknown>
  ): Effect.Effect<T, IssueTrackerError> => {
    const token = credential.token.trim()
    if (token.length === 0) {
      return Effect.fail(
        new IssueTrackerError("linear", operation, "unauthenticated", "Linear API key is required.", { status: 401 })
      )
    }
    return Effect.tryPromise({
      try: async () => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const res = await fetchFn(apiUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
              Authorization: token
            },
            body: JSON.stringify({ query, variables }),
            signal: controller.signal
          })
          const text = await res.text()
          let payload: { readonly data?: unknown; readonly errors?: ReadonlyArray<{ readonly message?: string; readonly extensions?: Record<string, unknown> }> } = {}
          if (text.length > 0) {
            try {
              payload = JSON.parse(text) as typeof payload
            } catch {
              throw new IssueTrackerError("linear", operation, "failed", `Linear returned invalid JSON (HTTP ${res.status}).`, { status: res.status })
            }
          }
          const errors = Array.isArray(payload.errors) ? payload.errors : []
          const hasCode = (code: string) => errors.some((e) => e.extensions?.["code"] === code)

          if (res.status === 429 || hasCode("RATELIMITED")) {
            const resetRaw =
              res.headers.get("x-ratelimit-requests-reset") ??
              res.headers.get("x-ratelimit-complexity-reset")
            const parsedReset = resetRaw && /^\d+$/.test(resetRaw.trim()) ? Number(resetRaw.trim()) : undefined
            throw new IssueTrackerError("linear", operation, "rate_limited", "Linear API rate limit reached.", {
              status: 429,
              retryAtMs: parsedReset
            })
          }
          if (res.status === 401 || res.status === 403 || hasCode("AUTHENTICATION_ERROR")) {
            throw new IssueTrackerError("linear", operation, "unauthenticated", "Linear rejected the API key.", { status: 401 })
          }
          if (!res.ok || errors.length > 0) {
            const msg = errors[0]?.message?.trim() || `Linear GraphQL error (HTTP ${res.status}).`
            const isNotFound = /not found/i.test(msg)
            throw new IssueTrackerError(
              "linear",
              operation,
              isNotFound ? "not_found" : "failed",
              msg,
              { status: isNotFound ? 404 : res.status >= 400 ? res.status : 502 }
            )
          }
          return payload.data as T
        } finally {
          clearTimeout(timer)
        }
      },
      catch: (err) => {
        if (err instanceof IssueTrackerError) return err
        return new IssueTrackerError(
          "linear",
          operation,
          "failed",
          err instanceof Error ? err.message : "Linear GraphQL request failed."
        )
      }
    })
  }

  const fetchTeam = (
    operation: string,
    credential: IssueTrackerCredential,
    scope: string
  ) =>
    graphql<{
      readonly teams: {
        readonly nodes: ReadonlyArray<{
          readonly id: string
          readonly key: string
          readonly name: string
          readonly states: { readonly nodes: ReadonlyArray<LinearWorkflowStateRaw> }
          readonly labels: { readonly nodes: ReadonlyArray<{ readonly id: string; readonly name: string }> }
          readonly members: { readonly nodes: ReadonlyArray<LinearUserRaw> }
        }>
      }
      readonly issueLabels: { readonly nodes: ReadonlyArray<{ readonly id: string; readonly name: string }> }
    }>(operation, credential, QUERY_GET_TEAM, { key: scope.trim().toUpperCase() }).pipe(
      Effect.flatMap((data) => {
        const team = data.teams?.nodes?.[0]
        if (!team) {
          return Effect.fail(
            new IssueTrackerError("linear", operation, "not_found", `No Linear team found with key "${scope}".`, { status: 404 })
          )
        }
        return Effect.succeed({
          team,
          workspaceLabels: data.issueLabels?.nodes ?? []
        })
      })
    )

  return {
    kind: "linear",
    displayName: "Linear",
    defaultHost: "linear.app",

    listIssues: (credential, input) =>
      Effect.gen(function*() {
        const teamKey = input.scope.trim().toUpperCase()
        if (teamKey.length === 0) {
          return yield* Effect.fail(
            new IssueTrackerError("linear", "listIssues", "validation", "Linear team key scope is required.", { status: 400 })
          )
        }
        const state = input.state ?? "open"
        const filter: Record<string, unknown> = {
          team: { key: { eq: teamKey } }
        }
        if (state !== "all") {
          filter["state"] = {
            type: state === "closed" ? { in: CLOSED_STATE_TYPES } : { nin: CLOSED_STATE_TYPES }
          }
        }
        const andClauses: Array<Record<string, unknown>> = []
        if (input.assignee && input.assignee.trim().length > 0) {
          andClauses.push({ assignee: { displayName: { eq: input.assignee.trim() } } })
        }
        for (const label of input.labels ?? []) {
          if (label.trim().length > 0) {
            andClauses.push({ labels: { some: { name: { eq: label.trim() } } } })
          }
        }
        if (andClauses.length > 0) filter["and"] = andClauses

        const q = input.query?.trim() ?? ""
        if (q.length > 0) {
          const refMatch = /^(?:([A-Za-z][A-Za-z0-9]*)-|#)?(\d+)$/.exec(q)
          const refNum =
            refMatch && (refMatch[1] === undefined || refMatch[1].toUpperCase() === teamKey)
              ? Number(refMatch[2])
              : undefined
          filter["or"] = [
            { title: { containsIgnoreCase: q } },
            { description: { containsIgnoreCase: q } },
            ...(refNum !== undefined ? [{ number: { eq: refNum } }] : [])
          ]
        }

        const data = yield* graphql<{
          readonly issues: {
            readonly nodes: ReadonlyArray<Record<string, unknown>>
            readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null }
          }
        }>("listIssues", credential, QUERY_LIST_ISSUES, {
          first: Math.min(Math.max(Math.floor(input.limit ?? 30), 1), 100),
          after: input.cursor ?? null,
          filter,
          orderBy: input.sort === "created" ? "createdAt" : "updatedAt"
        })

        return {
          items: (data.issues?.nodes ?? []).map((n) => toSummary(n, teamKey)),
          nextCursor: data.issues?.pageInfo?.hasNextPage ? data.issues.pageInfo.endCursor : null
        }
      }),

    getIssue: (credential, input) =>
      Effect.gen(function*() {
        const identifier = parseLinearIdentifier(input.key)
        if (!identifier) {
          return yield* Effect.fail(
            new IssueTrackerError("linear", "getIssue", "not_found", `Invalid Linear identifier: "${input.key}".`, { status: 404 })
          )
        }
        const data = yield* graphql<{ readonly issue: Record<string, unknown> | null }>(
          "getIssue",
          credential,
          QUERY_GET_ISSUE,
          { id: identifier }
        )
        if (!data.issue) {
          return yield* Effect.fail(
            new IssueTrackerError("linear", "getIssue", "not_found", `Linear issue ${identifier} not found.`, { status: 404 })
          )
        }
        const issue = data.issue
        const team = (issue["team"] ?? { key: input.scope, states: { nodes: [] } }) as {
          readonly key: string
          readonly states?: { readonly nodes?: ReadonlyArray<LinearWorkflowStateRaw> }
        }
        const rawComments =
          ((issue["comments"] as { readonly nodes?: ReadonlyArray<Record<string, unknown>> } | undefined)?.nodes) ?? []
        const rawHistory =
          ((issue["history"] as { readonly nodes?: ReadonlyArray<Record<string, unknown>> } | undefined)?.nodes) ?? []
        const rawAttachments =
          ((issue["attachments"] as { readonly nodes?: ReadonlyArray<Record<string, unknown>> } | undefined)?.nodes) ?? []

        const summary = toSummary(issue, team.key || input.scope, rawComments.length)
        const comments: Array<IssueComment> = rawComments.map((c) => ({
          id: String(c["id"] ?? ""),
          author: toActor(c["user"] as LinearUserRaw | null | undefined),
          body: typeof c["body"] === "string" ? c["body"] : "",
          createdAt: typeof c["createdAt"] === "string" ? c["createdAt"] : new Date(0).toISOString(),
          url: typeof c["url"] === "string" ? c["url"] : null
        }))

        const detail: IssueDetail = {
          ...summary,
          body: typeof issue["description"] === "string" ? issue["description"] : "",
          states: sortWorkflowStates(team.states?.nodes ?? []).map(toState),
          comments,
          events: toEvents(rawHistory),
          linkedPullRequests: toLinkedPrs(rawAttachments)
        }
        return detail
      }),

    createIssue: (credential, input) =>
      Effect.gen(function*() {
        const title = input.title.trim()
        if (title.length === 0) {
          return yield* Effect.fail(
            new IssueTrackerError("linear", "createIssue", "validation", "Issue title is required.", { status: 400 })
          )
        }
        const { team, workspaceLabels } = yield* fetchTeam("createIssue", credential, input.scope)
        const allLabels = [...team.labels.nodes, ...workspaceLabels]
        const labelIds: Array<string> = []
        for (const name of input.labels ?? []) {
          const found = allLabels.find((l) => l.name.toLowerCase() === name.trim().toLowerCase())
          if (!found) {
            return yield* Effect.fail(
              new IssueTrackerError("linear", "createIssue", "validation", `Unknown Linear label "${name}".`, { status: 400 })
            )
          }
          labelIds.push(found.id)
        }
        let assigneeId: string | undefined
        if (input.assignees && input.assignees.length > 0) {
          if (input.assignees.length > 1) {
            return yield* Effect.fail(
              new IssueTrackerError("linear", "createIssue", "validation", "A Linear issue supports one assignee.", { status: 400 })
            )
          }
          const target = input.assignees[0]!.trim().toLowerCase()
          const member = team.members.nodes.find(
            (m) =>
              m.id.toLowerCase() === target ||
              (m.displayName ?? "").toLowerCase() === target ||
              (m.email ?? "").toLowerCase() === target
          )
          if (!member) {
            return yield* Effect.fail(
              new IssueTrackerError("linear", "createIssue", "validation", `"${input.assignees[0]}" is not a member of team ${team.key}.`, { status: 400 })
            )
          }
          assigneeId = member.id
        }

        const data = yield* graphql<{
          readonly issueCreate: {
            readonly success: boolean
            readonly issue: { readonly id: string; readonly identifier: string; readonly url: string } | null
          }
        }>("createIssue", credential, MUTATION_CREATE_ISSUE, {
          input: {
            teamId: team.id,
            title,
            description: input.body ?? "",
            ...(labelIds.length > 0 ? { labelIds } : {}),
            ...(assigneeId !== undefined ? { assigneeId } : {})
          }
        })
        if (!data.issueCreate?.success || !data.issueCreate.issue) {
          return yield* Effect.fail(
            new IssueTrackerError("linear", "createIssue", "failed", "Linear did not create the issue.")
          )
        }
        return {
          key: data.issueCreate.issue.identifier,
          displayKey: data.issueCreate.issue.identifier,
          url: data.issueCreate.issue.url
        }
      }),

    addComment: (credential, input) =>
      Effect.gen(function*() {
        const identifier = parseLinearIdentifier(input.key)
        if (!identifier) {
          return yield* Effect.fail(
            new IssueTrackerError("linear", "addComment", "not_found", `Invalid Linear identifier: "${input.key}".`, { status: 404 })
          )
        }
        const body = input.body.trim()
        if (body.length === 0) {
          return yield* Effect.fail(
            new IssueTrackerError("linear", "addComment", "validation", "Comment body is required.", { status: 400 })
          )
        }
        const issueData = yield* graphql<{ readonly issue: { readonly id: string; readonly team?: { readonly key: string } } | null }>(
          "addComment",
          credential,
          QUERY_GET_ISSUE,
          { id: identifier }
        )
        if (!issueData.issue) {
          return yield* Effect.fail(
            new IssueTrackerError("linear", "addComment", "not_found", `Linear issue ${identifier} not found.`, { status: 404 })
          )
        }
        const expectedTeam = input.scope.trim().toUpperCase()
        if (expectedTeam && issueData.issue.team?.key && issueData.issue.team.key !== expectedTeam) {
          return yield* Effect.fail(
            new IssueTrackerError(
              "linear",
              "addComment",
              "forbidden",
              `${identifier} belongs to Linear team ${issueData.issue.team.key}, not ${expectedTeam}.`,
              { status: 403 }
            )
          )
        }
        const data = yield* graphql<{
          readonly commentCreate: {
            readonly success: boolean
            readonly comment?: { readonly id: string; readonly url?: string | null } | null
          }
        }>("addComment", credential, MUTATION_CREATE_COMMENT, {
          input: { issueId: issueData.issue.id, body }
        })
        if (!data.commentCreate?.success) {
          return yield* Effect.fail(
            new IssueTrackerError("linear", "addComment", "failed", "Linear did not create the comment.")
          )
        }
        return {
          id: data.commentCreate.comment?.id ?? "",
          url: data.commentCreate.comment?.url ?? null
        }
      }),

    transitionIssue: (credential, input) =>
      Effect.gen(function*() {
        const identifier = parseLinearIdentifier(input.key)
        if (!identifier) {
          return yield* Effect.fail(
            new IssueTrackerError("linear", "transitionIssue", "not_found", `Invalid Linear identifier: "${input.key}".`, { status: 404 })
          )
        }
        const { team } = yield* fetchTeam("transitionIssue", credential, input.scope)
        const ordered = sortWorkflowStates(team.states?.nodes ?? [])
        const targetLower = input.state.trim().toLowerCase()
        const matched =
          ordered.find((s) => s.name.toLowerCase() === targetLower) ??
          (targetLower === "closed" || targetLower === "done"
            ? ordered.find((s) => s.type === "completed")
            : targetLower === "canceled" || targetLower === "cancelled"
              ? ordered.find((s) => s.type === "canceled")
              : targetLower === "open"
                ? ordered.find((s) => !CLOSED_STATE_TYPES.includes(s.type))
                : undefined)
        if (!matched) {
          return yield* Effect.fail(
            new IssueTrackerError(
              "linear",
              "transitionIssue",
              "validation",
              `Team ${team.key} has no workflow state "${input.state}".`,
              { status: 400 }
            )
          )
        }
        const data = yield* graphql<{ readonly issueUpdate: { readonly success: boolean } }>(
          "transitionIssue",
          credential,
          MUTATION_UPDATE_ISSUE,
          { id: identifier, input: { stateId: matched.id } }
        )
        if (!data.issueUpdate?.success) {
          return yield* Effect.fail(
            new IssueTrackerError("linear", "transitionIssue", "failed", "Linear did not update issue state.")
          )
        }
        return {
          key: identifier,
          state: toState(matched)
        }
      })
  }
}

export const LinearIssueTrackerLayer = (
  opts?: LinearIssueTrackerOptions
): Layer.Layer<IssueTracker> =>
  Layer.sync(IssueTracker, () => makeLinearIssueTracker(opts))
