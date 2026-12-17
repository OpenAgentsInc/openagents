/**
 * First-class user-token-gated GitHub tools for `@openagentsinc/agent`.
 *
 * These tools are exposed in `event.tools` if and only if a user-provided GitHub
 * token is configured for the active session/account (`getGitHubAuth(sessionId) !== null`).
 * When disconnected or unset, all `github_*` tools are omitted from `event.tools` and
 * `DynamicToolRegistry`, and any direct execution attempt fails closed immediately.
 */
import { Tool } from "../engine/pluginContract.ts"
import { Config, Effect, Option, Schema } from "effect"

export const DEFAULT_GITHUB_API_BASE_URL = "https://api.github.com"
export const DEFAULT_GITHUB_REQUEST_TIMEOUT_MS = 10_000
export const MAX_GITHUB_FILE_VIEW_CHARS = 24_000

export const GITHUB_LIST_REPOS_TOOL_NAME = "github_list_repos"
export const GITHUB_GET_REPO_TOOL_NAME = "github_get_repo"
export const GITHUB_VIEW_FOLDER_TOOL_NAME = "github_view_folder"
export const GITHUB_VIEW_FILE_TOOL_NAME = "github_view_file"
export const GITHUB_LIST_ISSUES_TOOL_NAME = "github_list_issues"
export const GITHUB_GET_ISSUE_TOOL_NAME = "github_get_issue"
export const GITHUB_CREATE_ISSUE_TOOL_NAME = "github_create_issue"
export const GITHUB_LIST_PULL_REQUESTS_TOOL_NAME = "github_list_pull_requests"
export const GITHUB_GET_PULL_REQUEST_TOOL_NAME = "github_get_pull_request"
export const GITHUB_SEARCH_CODE_TOOL_NAME = "github_search_code"

export const GITHUB_TOOL_NAMES = [
  GITHUB_LIST_REPOS_TOOL_NAME,
  GITHUB_GET_REPO_TOOL_NAME,
  GITHUB_VIEW_FOLDER_TOOL_NAME,
  GITHUB_VIEW_FILE_TOOL_NAME,
  GITHUB_LIST_ISSUES_TOOL_NAME,
  GITHUB_GET_ISSUE_TOOL_NAME,
  GITHUB_CREATE_ISSUE_TOOL_NAME,
  GITHUB_LIST_PULL_REQUESTS_TOOL_NAME,
  GITHUB_GET_PULL_REQUEST_TOOL_NAME,
  GITHUB_SEARCH_CODE_TOOL_NAME
] as const

export type GitHubToolName = (typeof GITHUB_TOOL_NAMES)[number]

export const GITHUB_TOOL_NAME_SET: ReadonlySet<string> = new Set<string>(GITHUB_TOOL_NAMES)

export const isGitHubToolName = (name: string): boolean =>
  GITHUB_TOOL_NAME_SET.has(name.trim())

export interface GitHubToolsAuthConfig {
  readonly token: string
  readonly login?: string | undefined
  readonly apiBaseUrl?: string | undefined
}

export interface BuildGitHubToolsOptions {
  readonly getGitHubAuth: (sessionID?: string) => GitHubToolsAuthConfig | null
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}

export interface VerifiedGitHubTokenProfile {
  readonly login: string
  readonly name: string | null
  readonly email: string | null
  readonly scopes: ReadonlyArray<string>
}

const GITHUB_SLUG_RE = /^[A-Za-z0-9._-]+$/
const GITHUB_TOKEN_PATTERN_RE = /\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g

export const redactGitHubSecrets = (text: string, rawToken?: string | undefined): string => {
  let out = text.replace(GITHUB_TOKEN_PATTERN_RE, "[REDACTED_GITHUB_TOKEN]")
  const cleanTok = rawToken?.trim() ?? ""
  if (cleanTok.length >= 6) {
    out = out.split(cleanTok).join("[REDACTED_GITHUB_TOKEN]")
  }
  return out
}

export const validateGitHubOwnerOrRepo = (value: string, field: "owner" | "repo"): string => {
  const clean = value.trim()
  if (
    clean.length === 0 ||
    clean.length > 100 ||
    clean === "." ||
    clean === ".." ||
    !GITHUB_SLUG_RE.test(clean)
  ) {
    throw new Error(`Invalid GitHub ${field} "${value}". Provide a single GitHub ${field} name.`)
  }
  return clean
}

export const encodeGitHubRepoPath = (rawPath?: string | undefined): string => {
  const clean = (rawPath ?? "").trim().replace(/^\/+|\/+$/g, "")
  if (clean.length === 0 || clean === ".") return ""
  const segments = clean.split("/")
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || /[\u0000-\u001f]/.test(seg)) {
      throw new Error(`Invalid repository path "${rawPath ?? ""}".`)
    }
  }
  return segments.map((seg) => encodeURIComponent(seg)).join("/")
}

const normalizeApiBaseUrl = (apiBaseUrl?: string | undefined): string =>
  (apiBaseUrl?.trim() || DEFAULT_GITHUB_API_BASE_URL).replace(/\/+$/, "")

const resolveConfiguredGitHubApiBaseUrl: Effect.Effect<string | undefined> =
  Config.option(Config.String("GITHUB_API_BASE_URL")).pipe(
    Effect.map((opt) => Option.getOrUndefined(opt)),
    Effect.orElseSucceed(() => undefined)
  )

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const clampLimit = (raw: number | undefined, fallback: number, max: number): number => {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback
  return Math.max(1, Math.min(max, Math.floor(raw)))
}

const requestGitHubJson = async (opts: {
  readonly auth: GitHubToolsAuthConfig
  readonly method?: "GET" | "POST" | undefined
  readonly pathname: string
  readonly query?: Readonly<Record<string, string | number | undefined>> | undefined
  readonly body?: Record<string, unknown> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}): Promise<{ readonly data: unknown; readonly headers: Headers }> => {
  const token = opts.auth.token.trim()
  if (!token) {
    throw new Error(
      "GitHub tools are disabled because no GitHub token is configured. Add a GitHub token in Settings -> Connectors."
    )
  }
  const baseUrl = normalizeApiBaseUrl(opts.auth.apiBaseUrl)
  const url = new URL(`${baseUrl}${opts.pathname.startsWith("/") ? "" : "/"}${opts.pathname}`)
  if (opts.query) {
    for (const [key, val] of Object.entries(opts.query)) {
      if (val !== undefined && String(val).length > 0) {
        url.searchParams.set(key, String(val))
      }
    }
  }

  const doFetch = opts.fetchImpl ?? globalThis.fetch
  const timeoutMs = opts.timeoutMs ?? DEFAULT_GITHUB_REQUEST_TIMEOUT_MS
  try {
    const res = await doFetch(url.toString(), {
      method: opts.method ?? "GET",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "OpenAgents/1.0",
        ...(opts.body ? { "content-type": "application/json" } : {})
      },
      ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
      signal: AbortSignal.timeout(timeoutMs)
    })
    const rawText = await res.text()
    let parsed: unknown = null
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText)
      } catch (parseErr) {
        parsed = typeof parseErr === "object" ? rawText : rawText
      }
    }
    if (!res.ok) {
      const rec = asRecord(parsed)
      const apiMsg =
        typeof rec?.["message"] === "string" && rec["message"].trim().length > 0
          ? rec["message"].trim()
          : typeof parsed === "string" && parsed.trim().length > 0
            ? parsed.trim().slice(0, 240)
            : `HTTP ${res.status}`
      throw new Error(
        redactGitHubSecrets(`GitHub API ${res.status} on ${opts.pathname}: ${apiMsg}`, token)
      )
    }
    return { data: parsed, headers: res.headers }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(redactGitHubSecrets(msg, token))
  }
}

export const verifyGitHubPersonalAccessToken = async (opts: {
  readonly token: string
  readonly apiBaseUrl?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}): Promise<VerifiedGitHubTokenProfile> => {
  const cleanToken = opts.token.trim()
  if (!cleanToken) {
    throw new Error("GitHub token is required.")
  }
  if (/[\s\r\n]/.test(cleanToken) || cleanToken.length > 512) {
    throw new Error("GitHub token has an invalid format.")
  }
  const { data, headers } = await requestGitHubJson({
    auth: { token: cleanToken, apiBaseUrl: opts.apiBaseUrl },
    pathname: "/user",
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs ?? 8_000
  })
  const rec = asRecord(data)
  const login = typeof rec?.["login"] === "string" ? rec["login"].trim() : ""
  if (!login) {
    throw new Error("GitHub token verification did not return an account login.")
  }
  const name = typeof rec?.["name"] === "string" && rec["name"].trim().length > 0 ? rec["name"].trim() : null
  const email = typeof rec?.["email"] === "string" && rec["email"].trim().length > 0 ? rec["email"].trim() : null
  const rawScopes = headers.get("x-oauth-scopes") ?? ""
  const scopes = rawScopes
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  return { login, name, email, scopes }
}

const resolveActiveAuthOrThrow = (
  options: BuildGitHubToolsOptions,
  sessionID: string
): GitHubToolsAuthConfig => {
  const auth = options.getGitHubAuth(sessionID)
  if (!auth || auth.token.trim().length === 0) {
    throw new Error(
      "GitHub tools are disabled because no GitHub token is configured. Add a GitHub token in Settings -> Connectors."
    )
  }
  return auth
}

const runGitHubTool = (
  options: BuildGitHubToolsOptions,
  sessionID: unknown,
  fn: (auth: GitHubToolsAuthConfig) => Promise<string>
): Effect.Effect<Tool.Result, Tool.Error> =>
  Effect.gen(function* () {
    const envBaseUrl = yield* resolveConfiguredGitHubApiBaseUrl
    return yield* Effect.tryPromise({
      try: async (): Promise<Tool.Result> => {
        const sid = String(sessionID ?? "")
        const rawAuth = resolveActiveAuthOrThrow(options, sid)
        const auth: GitHubToolsAuthConfig = rawAuth.apiBaseUrl
          ? rawAuth
          : envBaseUrl
            ? { ...rawAuth, apiBaseUrl: envBaseUrl }
            : rawAuth
        const text = await fn(auth)
        return {
          content: [{ type: "text" as const, text: redactGitHubSecrets(text, auth.token) }]
        }
      },
      catch: (err) => {
        const sid = String(sessionID ?? "")
        const tok = options.getGitHubAuth(sid)?.token
        const rawMsg = err instanceof Error ? err.message : String(err)
        return new Tool.Error({ message: redactGitHubSecrets(rawMsg, tok) })
      }
    })
  })

export const buildGitHubTools = (options: BuildGitHubToolsOptions): ReadonlyArray<Tool.Info<any, any>> => {
  const listReposTool: Tool.Info<any, any> = {
    name: GITHUB_LIST_REPOS_TOOL_NAME,
    options: { codemode: false },
    description:
      "List GitHub repositories for the authenticated user (default) or a specified `owner` (user or organization).",
    input: Schema.Struct({
      owner: Schema.optional(Schema.String),
      visibility: Schema.optional(Schema.Literals(["all", "public", "private"] as const)),
      sort: Schema.optional(Schema.Literals(["updated", "pushed", "created", "full_name"] as const)),
      limit: Schema.optional(Schema.Number)
    }),
    execute: (
      input: {
        readonly owner?: string | undefined
        readonly visibility?: "all" | "public" | "private" | undefined
        readonly sort?: "updated" | "pushed" | "created" | "full_name" | undefined
        readonly limit?: number | undefined
      },
      toolCtx
    ) =>
      runGitHubTool(options, toolCtx.sessionID, async (auth) => {
        const perPage = clampLimit(input.limit, 20, 100)
        const owner = input.owner?.trim()
          ? validateGitHubOwnerOrRepo(input.owner, "owner")
          : null
        const pathname = owner ? `/users/${encodeURIComponent(owner)}/repos` : "/user/repos"
        const { data } = await requestGitHubJson({
          auth,
          pathname,
          query: {
            per_page: perPage,
            sort: input.sort ?? "updated",
            ...(owner ? { type: "all" } : { visibility: input.visibility ?? "all" })
          },
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs
        })
        const items = Array.isArray(data) ? data : []
        if (items.length === 0) {
          return owner ? `No repositories found for ${owner}.` : "No repositories found."
        }
        const lines = items.slice(0, perPage).map((raw) => {
          const r = asRecord(raw) ?? {}
          const fullName = String(r["full_name"] ?? "")
          const vis = r["private"] === true ? "private" : "public"
          const branch = String(r["default_branch"] ?? "main")
          const stars = typeof r["stargazers_count"] === "number" ? r["stargazers_count"] : 0
          const desc = typeof r["description"] === "string" && r["description"].trim().length > 0
            ? ` — ${r["description"].trim()}`
            : ""
          return `- ${fullName} (${vis}, default: ${branch}, ★${stars})${desc}`
        })
        return `Repositories (${lines.length}):\n${lines.join("\n")}`
      })
  }

  const getRepoTool: Tool.Info<any, any> = {
    name: GITHUB_GET_REPO_TOOL_NAME,
    options: { codemode: false },
    description:
      "Get metadata for a GitHub repository (`owner`, `repo`), including default branch, visibility, stars, forks, and open issue count.",
    input: Schema.Struct({
      owner: Schema.String,
      repo: Schema.String
    }),
    execute: (input: { readonly owner: string; readonly repo: string }, toolCtx) =>
      runGitHubTool(options, toolCtx.sessionID, async (auth) => {
        const owner = validateGitHubOwnerOrRepo(input.owner, "owner")
        const repo = validateGitHubOwnerOrRepo(input.repo, "repo")
        const { data } = await requestGitHubJson({
          auth,
          pathname: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs
        })
        const r = asRecord(data) ?? {}
        return [
          `Repository: ${String(r["full_name"] ?? `${owner}/${repo}`)}`,
          `Visibility: ${r["private"] === true ? "private" : "public"}`,
          `Default branch: ${String(r["default_branch"] ?? "main")}`,
          `Description: ${typeof r["description"] === "string" && r["description"].trim() ? r["description"].trim() : "(none)"}`,
          `Stars: ${Number(r["stargazers_count"] ?? 0)} | Forks: ${Number(r["forks_count"] ?? 0)} | Open issues/PRs: ${Number(r["open_issues_count"] ?? 0)}`,
          `URL: ${String(r["html_url"] ?? `https://github.com/${owner}/${repo}`)}`
        ].join("\n")
      })
  }

  const viewFolderTool: Tool.Info<any, any> = {
    name: GITHUB_VIEW_FOLDER_TOOL_NAME,
    options: { codemode: false },
    description:
      "List files and subdirectories inside a GitHub repository path (`owner`, `repo`, optional `path` and `ref`).",
    input: Schema.Struct({
      owner: Schema.String,
      repo: Schema.String,
      path: Schema.optional(Schema.String),
      ref: Schema.optional(Schema.String)
    }),
    execute: (
      input: {
        readonly owner: string
        readonly repo: string
        readonly path?: string | undefined
        readonly ref?: string | undefined
      },
      toolCtx
    ) =>
      runGitHubTool(options, toolCtx.sessionID, async (auth) => {
        const owner = validateGitHubOwnerOrRepo(input.owner, "owner")
        const repo = validateGitHubOwnerOrRepo(input.repo, "repo")
        const encodedPath = encodeGitHubRepoPath(input.path)
        const suffix = encodedPath ? `/${encodedPath}` : ""
        const { data } = await requestGitHubJson({
          auth,
          pathname: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents${suffix}`,
          query: {
            ...(input.ref?.trim() ? { ref: input.ref.trim() } : {})
          },
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs
        })
        if (!Array.isArray(data)) {
          const single = asRecord(data)
          const singlePath = String(single?.["path"] ?? input.path ?? "")
          return `"${singlePath}" is a file, not a folder. Use ${GITHUB_VIEW_FILE_TOOL_NAME} to read its contents.`
        }
        if (data.length === 0) {
          return `Directory ${owner}/${repo}/${encodedPath || ""} is empty.`
        }
        const entries = data
          .map((raw) => {
            const item = asRecord(raw) ?? {}
            const type = String(item["type"] ?? "file")
            const itemPath = String(item["path"] ?? item["name"] ?? "")
            const size = typeof item["size"] === "number" ? item["size"] : 0
            return {
              type,
              itemPath,
              line: type === "dir" ? `[dir]  ${itemPath}/` : `[file] ${itemPath} (${size} B)`
            }
          })
          .sort((a, b) => {
            if (a.type === "dir" && b.type !== "dir") return -1
            if (a.type !== "dir" && b.type === "dir") return 1
            return a.itemPath.localeCompare(b.itemPath)
          })
        return `Contents of ${owner}/${repo}/${decodeURIComponent(encodedPath) || "(root)"} (${entries.length}):\n${entries.map((e) => e.line).join("\n")}`
      })
  }

  const viewFileTool: Tool.Info<any, any> = {
    name: GITHUB_VIEW_FILE_TOOL_NAME,
    options: { codemode: false },
    description:
      "Read UTF-8 text contents of a file in a GitHub repository (`owner`, `repo`, `path`, optional `ref`, `startLine`, `endLine`).",
    input: Schema.Struct({
      owner: Schema.String,
      repo: Schema.String,
      path: Schema.String,
      ref: Schema.optional(Schema.String),
      startLine: Schema.optional(Schema.Number),
      endLine: Schema.optional(Schema.Number)
    }),
    execute: (
      input: {
        readonly owner: string
        readonly repo: string
        readonly path: string
        readonly ref?: string | undefined
        readonly startLine?: number | undefined
        readonly endLine?: number | undefined
      },
      toolCtx
    ) =>
      runGitHubTool(options, toolCtx.sessionID, async (auth) => {
        const owner = validateGitHubOwnerOrRepo(input.owner, "owner")
        const repo = validateGitHubOwnerOrRepo(input.repo, "repo")
        const encodedPath = encodeGitHubRepoPath(input.path)
        if (!encodedPath) {
          throw new Error("A non-empty file `path` is required.")
        }
        const { data } = await requestGitHubJson({
          auth,
          pathname: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`,
          query: {
            ...(input.ref?.trim() ? { ref: input.ref.trim() } : {})
          },
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs
        })
        if (Array.isArray(data)) {
          throw new Error(`"${input.path}" is a directory. Use ${GITHUB_VIEW_FOLDER_TOOL_NAME} instead.`)
        }
        const rec = asRecord(data) ?? {}
        const encoding = String(rec["encoding"] ?? "")
        const rawContent = typeof rec["content"] === "string" ? rec["content"] : ""
        let decoded = ""
        if (encoding === "base64" && rawContent.length > 0) {
          decoded = Buffer.from(rawContent.replace(/\s+/g, ""), "base64").toString("utf8")
        } else if (rawContent.length > 0) {
          decoded = rawContent
        } else {
          const size = Number(rec["size"] ?? 0)
          if (size > 0) {
            return `File ${owner}/${repo}/${input.path} (${size} bytes) is binary or too large for inline contents API.`
          }
        }
        const allLines = decoded.split(/\r?\n/)
        const start = input.startLine !== undefined ? Math.max(1, Math.floor(input.startLine)) : 1
        const end =
          input.endLine !== undefined
            ? Math.min(allLines.length, Math.max(start, Math.floor(input.endLine)))
            : allLines.length
        const sliced = allLines
          .slice(start - 1, end)
          .map((line, idx) => `${start + idx}: ${line}`)
          .join("\n")
        const truncated =
          sliced.length > MAX_GITHUB_FILE_VIEW_CHARS
            ? `${sliced.slice(0, MAX_GITHUB_FILE_VIEW_CHARS)}\n\n[Truncated at ${MAX_GITHUB_FILE_VIEW_CHARS} chars; pass startLine/endLine for more.]`
            : sliced
        return `File: ${owner}/${repo}/${String(rec["path"] ?? input.path)} (lines ${start}-${end} of ${allLines.length})\n${truncated}`
      })
  }

  const listIssuesTool: Tool.Info<any, any> = {
    name: GITHUB_LIST_ISSUES_TOOL_NAME,
    options: { codemode: false },
    description:
      "List issues in a GitHub repository (`owner`, `repo`, optional `state`: open|closed|all, `labels`, `limit`). Excludes pull requests.",
    input: Schema.Struct({
      owner: Schema.String,
      repo: Schema.String,
      state: Schema.optional(Schema.Literals(["open", "closed", "all"] as const)),
      labels: Schema.optional(Schema.String),
      limit: Schema.optional(Schema.Number)
    }),
    execute: (
      input: {
        readonly owner: string
        readonly repo: string
        readonly state?: "open" | "closed" | "all" | undefined
        readonly labels?: string | undefined
        readonly limit?: number | undefined
      },
      toolCtx
    ) =>
      runGitHubTool(options, toolCtx.sessionID, async (auth) => {
        const owner = validateGitHubOwnerOrRepo(input.owner, "owner")
        const repo = validateGitHubOwnerOrRepo(input.repo, "repo")
        const limit = clampLimit(input.limit, 20, 100)
        const { data } = await requestGitHubJson({
          auth,
          pathname: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
          query: {
            state: input.state ?? "open",
            per_page: Math.min(100, limit * 2),
            ...(input.labels?.trim() ? { labels: input.labels.trim() } : {})
          },
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs
        })
        const rawList = Array.isArray(data) ? data : []
        const issues = rawList
          .map((item) => asRecord(item))
          .filter((item): item is Record<string, unknown> => item !== null && item["pull_request"] === undefined)
          .slice(0, limit)
        if (issues.length === 0) {
          return `No ${input.state ?? "open"} issues found in ${owner}/${repo}.`
        }
        const lines = issues.map((iss) => {
          const num = Number(iss["number"] ?? 0)
          const state = String(iss["state"] ?? "open")
          const title = String(iss["title"] ?? "")
          const user = asRecord(iss["user"])
          const author = typeof user?.["login"] === "string" ? ` by @${user["login"]}` : ""
          const labelsArr = Array.isArray(iss["labels"])
            ? iss["labels"]
                .map((l) => (typeof l === "string" ? l : String(asRecord(l)?.["name"] ?? "")))
                .filter(Boolean)
            : []
          const labelSuffix = labelsArr.length > 0 ? ` [${labelsArr.join(", ")}]` : ""
          return `- #${num} (${state}) ${title}${author}${labelSuffix}`
        })
        return `Issues in ${owner}/${repo} (${lines.length}):\n${lines.join("\n")}`
      })
  }

  const getIssueTool: Tool.Info<any, any> = {
    name: GITHUB_GET_ISSUE_TOOL_NAME,
    options: { codemode: false },
    description:
      "Get full details and recent comments for a GitHub issue (`owner`, `repo`, `issueNumber`).",
    input: Schema.Struct({
      owner: Schema.String,
      repo: Schema.String,
      issueNumber: Schema.Number
    }),
    execute: (
      input: { readonly owner: string; readonly repo: string; readonly issueNumber: number },
      toolCtx
    ) =>
      runGitHubTool(options, toolCtx.sessionID, async (auth) => {
        const owner = validateGitHubOwnerOrRepo(input.owner, "owner")
        const repo = validateGitHubOwnerOrRepo(input.repo, "repo")
        const issueNumber = Math.max(1, Math.floor(input.issueNumber))
        const [{ data: issueData }, { data: commentsData }] = await Promise.all([
          requestGitHubJson({
            auth,
            pathname: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}`,
            fetchImpl: options.fetchImpl,
            timeoutMs: options.timeoutMs
          }),
          requestGitHubJson({
            auth,
            pathname: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}/comments`,
            query: { per_page: 20 },
            fetchImpl: options.fetchImpl,
            timeoutMs: options.timeoutMs
          })
        ])
        const iss = asRecord(issueData) ?? {}
        const user = asRecord(iss["user"])
        const body = typeof iss["body"] === "string" && iss["body"].trim() ? iss["body"].trim() : "(no body)"
        const comments = Array.isArray(commentsData) ? commentsData : []
        const commentLines = comments.map((raw) => {
          const c = asRecord(raw) ?? {}
          const cUser = asRecord(c["user"])
          const login = typeof cUser?.["login"] === "string" ? cUser["login"] : "unknown"
          const cBody = typeof c["body"] === "string" ? c["body"].trim() : ""
          return `@${login} (${String(c["created_at"] ?? "")}):\n${cBody}`
        })
        return [
          `Issue #${issueNumber}: ${String(iss["title"] ?? "")}`,
          `State: ${String(iss["state"] ?? "open")} | Author: @${String(user?.["login"] ?? "unknown")}`,
          `URL: ${String(iss["html_url"] ?? `https://github.com/${owner}/${repo}/issues/${issueNumber}`)}`,
          "",
          body,
          ...(commentLines.length > 0 ? ["", `Comments (${commentLines.length}):`, ...commentLines] : [])
        ].join("\n")
      })
  }

  const createIssueTool: Tool.Info<any, any> = {
    name: GITHUB_CREATE_ISSUE_TOOL_NAME,
    options: { codemode: false },
    description:
      "Create a new issue in a GitHub repository (`owner`, `repo`, `title`, optional `body` and `labels`).",
    input: Schema.Struct({
      owner: Schema.String,
      repo: Schema.String,
      title: Schema.String,
      body: Schema.optional(Schema.String),
      labels: Schema.optional(Schema.Array(Schema.String))
    }),
    execute: (
      input: {
        readonly owner: string
        readonly repo: string
        readonly title: string
        readonly body?: string | undefined
        readonly labels?: ReadonlyArray<string> | undefined
      },
      toolCtx
    ) =>
      runGitHubTool(options, toolCtx.sessionID, async (auth) => {
        const owner = validateGitHubOwnerOrRepo(input.owner, "owner")
        const repo = validateGitHubOwnerOrRepo(input.repo, "repo")
        const title = input.title.trim()
        if (!title) {
          throw new Error("Issue `title` must not be empty.")
        }
        const payload: Record<string, unknown> = { title }
        if (typeof input.body === "string") {
          payload["body"] = input.body
        }
        if (input.labels && input.labels.length > 0) {
          payload["labels"] = input.labels.map((l) => l.trim()).filter(Boolean)
        }
        const { data } = await requestGitHubJson({
          auth,
          method: "POST",
          pathname: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
          body: payload,
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs
        })
        const created = asRecord(data) ?? {}
        return `Created issue #${String(created["number"] ?? "")}: ${String(created["title"] ?? title)}\nURL: ${String(created["html_url"] ?? "")}`
      })
  }

  const listPullRequestsTool: Tool.Info<any, any> = {
    name: GITHUB_LIST_PULL_REQUESTS_TOOL_NAME,
    options: { codemode: false },
    description:
      "List pull requests in a GitHub repository (`owner`, `repo`, optional `state`: open|closed|all, `base`, `head`, `limit`).",
    input: Schema.Struct({
      owner: Schema.String,
      repo: Schema.String,
      state: Schema.optional(Schema.Literals(["open", "closed", "all"] as const)),
      base: Schema.optional(Schema.String),
      head: Schema.optional(Schema.String),
      limit: Schema.optional(Schema.Number)
    }),
    execute: (
      input: {
        readonly owner: string
        readonly repo: string
        readonly state?: "open" | "closed" | "all" | undefined
        readonly base?: string | undefined
        readonly head?: string | undefined
        readonly limit?: number | undefined
      },
      toolCtx
    ) =>
      runGitHubTool(options, toolCtx.sessionID, async (auth) => {
        const owner = validateGitHubOwnerOrRepo(input.owner, "owner")
        const repo = validateGitHubOwnerOrRepo(input.repo, "repo")
        const limit = clampLimit(input.limit, 20, 100)
        const { data } = await requestGitHubJson({
          auth,
          pathname: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`,
          query: {
            state: input.state ?? "open",
            per_page: limit,
            ...(input.base?.trim() ? { base: input.base.trim() } : {}),
            ...(input.head?.trim() ? { head: input.head.trim() } : {})
          },
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs
        })
        const prs = Array.isArray(data) ? data.slice(0, limit) : []
        if (prs.length === 0) {
          return `No ${input.state ?? "open"} pull requests found in ${owner}/${repo}.`
        }
        const lines = prs.map((raw) => {
          const pr = asRecord(raw) ?? {}
          const num = Number(pr["number"] ?? 0)
          const state = pr["draft"] === true ? "draft" : String(pr["state"] ?? "open")
          const title = String(pr["title"] ?? "")
          const user = asRecord(pr["user"])
          const head = asRecord(pr["head"])
          const base = asRecord(pr["base"])
          const branchInfo =
            typeof head?.["ref"] === "string" && typeof base?.["ref"] === "string"
              ? ` (${head["ref"]} -> ${base["ref"]})`
              : ""
          return `- #${num} [${state}] ${title} by @${String(user?.["login"] ?? "unknown")}${branchInfo}`
        })
        return `Pull requests in ${owner}/${repo} (${lines.length}):\n${lines.join("\n")}`
      })
  }

  const getPullRequestTool: Tool.Info<any, any> = {
    name: GITHUB_GET_PULL_REQUEST_TOOL_NAME,
    options: { codemode: false },
    description:
      "Get pull request details and changed files (`owner`, `repo`, `pullNumber`).",
    input: Schema.Struct({
      owner: Schema.String,
      repo: Schema.String,
      pullNumber: Schema.Number
    }),
    execute: (
      input: { readonly owner: string; readonly repo: string; readonly pullNumber: number },
      toolCtx
    ) =>
      runGitHubTool(options, toolCtx.sessionID, async (auth) => {
        const owner = validateGitHubOwnerOrRepo(input.owner, "owner")
        const repo = validateGitHubOwnerOrRepo(input.repo, "repo")
        const pullNumber = Math.max(1, Math.floor(input.pullNumber))
        const [{ data: prData }, { data: filesData }] = await Promise.all([
          requestGitHubJson({
            auth,
            pathname: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}`,
            fetchImpl: options.fetchImpl,
            timeoutMs: options.timeoutMs
          }),
          requestGitHubJson({
            auth,
            pathname: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}/files`,
            query: { per_page: 50 },
            fetchImpl: options.fetchImpl,
            timeoutMs: options.timeoutMs
          })
        ])
        const pr = asRecord(prData) ?? {}
        const user = asRecord(pr["user"])
        const head = asRecord(pr["head"])
        const base = asRecord(pr["base"])
        const body = typeof pr["body"] === "string" && pr["body"].trim() ? pr["body"].trim() : "(no body)"
        const files = Array.isArray(filesData) ? filesData : []
        const fileLines = files.map((raw) => {
          const f = asRecord(raw) ?? {}
          return `- ${String(f["filename"] ?? "")} (${String(f["status"] ?? "modified")}, +${Number(f["additions"] ?? 0)}/-${Number(f["deletions"] ?? 0)})`
        })
        return [
          `PR #${pullNumber}: ${String(pr["title"] ?? "")}`,
          `State: ${pr["merged"] === true ? "merged" : String(pr["state"] ?? "open")} | Draft: ${Boolean(pr["draft"])} | Author: @${String(user?.["login"] ?? "unknown")}`,
          `Branches: ${String(head?.["ref"] ?? "")} -> ${String(base?.["ref"] ?? "")}`,
          `Diff: +${Number(pr["additions"] ?? 0)} / -${Number(pr["deletions"] ?? 0)} across ${Number(pr["changed_files"] ?? files.length)} files`,
          `URL: ${String(pr["html_url"] ?? `https://github.com/${owner}/${repo}/pull/${pullNumber}`)}`,
          "",
          body,
          ...(fileLines.length > 0 ? ["", `Changed files (${fileLines.length}):`, ...fileLines] : [])
        ].join("\n")
      })
  }

  const searchCodeTool: Tool.Info<any, any> = {
    name: GITHUB_SEARCH_CODE_TOOL_NAME,
    options: { codemode: false },
    description:
      "Search code on GitHub (`query`, optional `owner` and `repo` to scope the search, `limit`).",
    input: Schema.Struct({
      query: Schema.String,
      owner: Schema.optional(Schema.String),
      repo: Schema.optional(Schema.String),
      limit: Schema.optional(Schema.Number)
    }),
    execute: (
      input: {
        readonly query: string
        readonly owner?: string | undefined
        readonly repo?: string | undefined
        readonly limit?: number | undefined
      },
      toolCtx
    ) =>
      runGitHubTool(options, toolCtx.sessionID, async (auth) => {
        const rawQuery = input.query.trim()
        if (!rawQuery) {
          throw new Error("Search `query` must not be empty.")
        }
        const limit = clampLimit(input.limit, 15, 50)
        let q = rawQuery
        if (input.owner?.trim() && input.repo?.trim()) {
          const owner = validateGitHubOwnerOrRepo(input.owner, "owner")
          const repo = validateGitHubOwnerOrRepo(input.repo, "repo")
          q = `${rawQuery} repo:${owner}/${repo}`
        } else if (input.owner?.trim()) {
          const owner = validateGitHubOwnerOrRepo(input.owner, "owner")
          q = `${rawQuery} user:${owner}`
        }
        const { data } = await requestGitHubJson({
          auth,
          pathname: "/search/code",
          query: { q, per_page: limit },
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs
        })
        const rec = asRecord(data) ?? {}
        const items = Array.isArray(rec["items"]) ? rec["items"].slice(0, limit) : []
        const total = Number(rec["total_count"] ?? items.length)
        if (items.length === 0) {
          return `No code matches found for "${q}".`
        }
        const lines = items.map((raw) => {
          const item = asRecord(raw) ?? {}
          const itemRepo = asRecord(item["repository"])
          const fullName = String(itemRepo?.["full_name"] ?? "")
          const itemPath = String(item["path"] ?? "")
          const htmlUrl = String(item["html_url"] ?? "")
          return `- ${fullName}:${itemPath}${htmlUrl ? ` (${htmlUrl})` : ""}`
        })
        return `Code search matches (${items.length} of ${total}):\n${lines.join("\n")}`
      })
  }

  return [
    listReposTool,
    getRepoTool,
    viewFolderTool,
    viewFileTool,
    listIssuesTool,
    getIssueTool,
    createIssueTool,
    listPullRequestsTool,
    getPullRequestTool,
    searchCodeTool
  ]
}

export interface GitHubOpenAiToolDefinition {
  readonly type: "function"
  readonly function: {
    readonly name: GitHubToolName
    readonly description: string
    readonly parameters: Record<string, unknown>
  }
}

export const GITHUB_OPENAI_TOOL_DEFINITIONS: ReadonlyArray<GitHubOpenAiToolDefinition> = [
  {
    type: "function",
    function: {
      name: GITHUB_LIST_REPOS_TOOL_NAME,
      description:
        "List GitHub repositories for the authenticated user (default) or a specified owner (user or organization).",
      parameters: {
        type: "object",
        properties: {
          owner: { type: "string", description: "Optional GitHub username or organization" },
          visibility: { type: "string", enum: ["all", "public", "private"] },
          sort: { type: "string", enum: ["updated", "pushed", "created", "full_name"] },
          limit: { type: "number", description: "Max repositories to return (1-100)" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: GITHUB_GET_REPO_TOOL_NAME,
      description:
        "Get metadata, default branch, visibility, stars, open issues, and topics for a GitHub repository (owner, repo).",
      parameters: {
        type: "object",
        properties: {
          owner: { type: "string" },
          repo: { type: "string" }
        },
        required: ["owner", "repo"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: GITHUB_VIEW_FOLDER_TOOL_NAME,
      description:
        "List files and subdirectories in a GitHub repository folder (owner, repo, optional path and ref).",
      parameters: {
        type: "object",
        properties: {
          owner: { type: "string" },
          repo: { type: "string" },
          path: { type: "string", description: "Optional directory path within the repo" },
          ref: { type: "string", description: "Optional branch, tag, or commit SHA" }
        },
        required: ["owner", "repo"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: GITHUB_VIEW_FILE_TOOL_NAME,
      description:
        "Read the text contents of a file in a GitHub repository (owner, repo, path, optional ref, startLine, endLine).",
      parameters: {
        type: "object",
        properties: {
          owner: { type: "string" },
          repo: { type: "string" },
          path: { type: "string" },
          ref: { type: "string" },
          startLine: { type: "number" },
          endLine: { type: "number" }
        },
        required: ["owner", "repo", "path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: GITHUB_LIST_ISSUES_TOOL_NAME,
      description:
        "List issues in a GitHub repository (owner, repo, optional state open|closed|all, labels, limit).",
      parameters: {
        type: "object",
        properties: {
          owner: { type: "string" },
          repo: { type: "string" },
          state: { type: "string", enum: ["open", "closed", "all"] },
          labels: { type: "string" },
          limit: { type: "number" }
        },
        required: ["owner", "repo"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: GITHUB_GET_ISSUE_TOOL_NAME,
      description:
        "Get full details and recent comments for a GitHub issue (owner, repo, issueNumber).",
      parameters: {
        type: "object",
        properties: {
          owner: { type: "string" },
          repo: { type: "string" },
          issueNumber: { type: "number" }
        },
        required: ["owner", "repo", "issueNumber"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: GITHUB_CREATE_ISSUE_TOOL_NAME,
      description:
        "Create a new issue in a GitHub repository (owner, repo, title, optional body and labels).",
      parameters: {
        type: "object",
        properties: {
          owner: { type: "string" },
          repo: { type: "string" },
          title: { type: "string" },
          body: { type: "string" },
          labels: { type: "array", items: { type: "string" } }
        },
        required: ["owner", "repo", "title"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: GITHUB_LIST_PULL_REQUESTS_TOOL_NAME,
      description:
        "List pull requests in a GitHub repository (owner, repo, optional state open|closed|all, base, head, limit).",
      parameters: {
        type: "object",
        properties: {
          owner: { type: "string" },
          repo: { type: "string" },
          state: { type: "string", enum: ["open", "closed", "all"] },
          base: { type: "string" },
          head: { type: "string" },
          limit: { type: "number" }
        },
        required: ["owner", "repo"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: GITHUB_GET_PULL_REQUEST_TOOL_NAME,
      description:
        "Get pull request details and changed files (owner, repo, pullNumber).",
      parameters: {
        type: "object",
        properties: {
          owner: { type: "string" },
          repo: { type: "string" },
          pullNumber: { type: "number" }
        },
        required: ["owner", "repo", "pullNumber"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: GITHUB_SEARCH_CODE_TOOL_NAME,
      description:
        "Search code on GitHub (query, optional owner and repo to scope the search, limit).",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          owner: { type: "string" },
          repo: { type: "string" },
          limit: { type: "number" }
        },
        required: ["query"]
      }
    }
  }
]

export const executeGitHubToolCallEffect = (opts: {
  readonly toolName: string
  readonly args: Readonly<Record<string, unknown>>
  readonly auth: GitHubToolsAuthConfig
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}): Effect.Effect<string, Tool.Error> =>
  Effect.gen(function* () {
    const cleanName = opts.toolName.trim()
    if (!isGitHubToolName(cleanName)) {
      return yield* Effect.fail(new Tool.Error({ message: `Unknown GitHub tool "${cleanName}".` }))
    }
    const tools = buildGitHubTools({
      getGitHubAuth: () => opts.auth,
      fetchImpl: opts.fetchImpl,
      timeoutMs: opts.timeoutMs
    })
    const target = tools.find((t) => t.name === cleanName)
    if (!target) {
      return yield* Effect.fail(new Tool.Error({ message: `GitHub tool "${cleanName}" is unavailable.` }))
    }
    const decodedArgs = yield* Effect.try({
      try: () =>
        Schema.decodeUnknownSync(
          target.input as Schema.Codec<unknown, unknown, never, never>
        )(opts.args),
      catch: (err) =>
        new Tool.Error({
          message: `Invalid arguments for ${cleanName}: ${err instanceof Error ? err.message : String(err)}`
        })
    })
    const execEffect = target.execute(
      decodedArgs,
      { sessionID: "web-dashboard" } as never
    ) as Effect.Effect<Tool.Result, Tool.Error, never>
    const result = yield* execEffect
    const rawContent = result.content
    const text =
      typeof rawContent === "string"
        ? rawContent
        : Array.isArray(rawContent)
          ? rawContent
              .map((part) => ("text" in part && typeof part.text === "string" ? part.text : ""))
              .filter((s: string) => s.length > 0)
              .join("\n")
          : ""
    return redactGitHubSecrets(text, opts.auth.token)
  })
