/**
 * Layer 4/8 — OpenAgents Cloud Control-Plane API client & workspace binding (`#14942`).
 *
 * Cloud-only module (never imported in `local-psionic` bundles). Authenticates strictly
 * through `loadValidOpenAgentsAuth()` (`~/.openagents/psionic-code/auth.json`) and targets
 * only the user's configured OpenAgents Cloud origin (`https://openagents.com` or
 * `OPENAGENTS_ORIGIN`), enforcing hard timeouts and never printing raw credentials.
 */
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import {
  fetchOpenAgentsWhoami,
  loadValidOpenAgentsAuth,
  type OpenAgentsStoredAuth,
  type OpenAgentsWhoamiResult
} from "../auth/openagentsAuth.ts"

const DEFAULT_CLOUD_API_TIMEOUT_MS = 15_000
export const WORKSPACE_CLOUD_BINDING_REL_PATH = path.join(".openagents", "cloud.json")

export const CloudApiMethodSchema = Schema.Literals(["GET", "POST", "PATCH", "PUT", "DELETE"])
export type CloudApiMethod = typeof CloudApiMethodSchema.Type

declare const OpenAgentsCloudApiErrorBrand: unique symbol

export class OpenAgentsCloudApiError extends Schema.TaggedError<
  OpenAgentsCloudApiError,
  { readonly [OpenAgentsCloudApiErrorBrand]: typeof OpenAgentsCloudApiErrorBrand }
>()("OpenAgentsCloudApiError", {
  code: Schema.String,
  message: Schema.String,
  status: Schema.optionalKey(Schema.Number),
  path: Schema.optionalKey(Schema.String)
}) {}

export interface CloudApiClientOptions {
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly homeDir?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}

export interface CloudTeamSummary {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly description?: string | undefined
  readonly role?: string | undefined
  readonly plan?: string | undefined
  readonly visibility?: string | undefined
  readonly status?: string | undefined
  readonly memberCount?: number | undefined
  readonly projectCount?: number | undefined
  readonly defaultEnvironmentId?: string | null | undefined
  readonly defaultModel?: string | null | undefined
}

export interface CloudTeamMember {
  readonly accountId: string
  readonly displayName?: string | undefined
  readonly email?: string | undefined
  readonly role: string
  readonly joinedAtMs?: number | undefined
}

export interface CloudTeamDetail {
  readonly team: CloudTeamSummary
  readonly currentUserRole?: string | undefined
  readonly members: ReadonlyArray<CloudTeamMember>
  readonly invitations: ReadonlyArray<unknown>
}

export interface CloudEnvironmentRepo {
  readonly slug: string
  readonly ref?: string | undefined
  readonly dir?: string | undefined
}

export interface CloudEnvironmentSummary {
  readonly id: string
  readonly teamId?: string | undefined
  readonly name: string
  readonly description?: string | undefined
  readonly image?: string | undefined
  readonly repos: ReadonlyArray<CloudEnvironmentRepo>
  readonly setupCommand?: string | undefined
  readonly isDefault?: boolean | undefined
  readonly builtIn?: boolean | undefined
  readonly updatedAtMs?: number | undefined
}

export interface CloudHostWorkspace {
  readonly workspace_id: string
  readonly name: string
  readonly local_path?: string | undefined
  readonly repo_remote?: string | undefined
  readonly branch?: string | undefined
}

export interface CloudHostEnvironment {
  readonly host_pubkey: string
  readonly display_name: string
  readonly os?: string | undefined
  readonly online?: boolean | undefined
  readonly last_seen_ms?: number | undefined
  readonly workspaces: ReadonlyArray<CloudHostWorkspace>
}

export interface CloudConversationSummary {
  readonly id: string
  readonly title?: string | undefined
  readonly workspace?: string | undefined
  readonly branchName?: string | undefined
  readonly projectId?: string | undefined
  readonly teamId?: string | undefined
  readonly updatedAtMs?: number | undefined
}

export interface CloudApiCallResult {
  readonly ok: boolean
  readonly status: number
  readonly method: CloudApiMethod
  readonly path: string
  readonly origin: string
  readonly data: unknown
}

export const WorkspaceCloudBindingRepoSchema = Schema.Struct({
  slug: Schema.String,
  ref: Schema.optionalKey(Schema.String),
  dir: Schema.optionalKey(Schema.String)
})

export const WorkspaceCloudBindingSchema = Schema.Struct({
  origin: Schema.String,
  teamId: Schema.String,
  teamSlug: Schema.String,
  teamName: Schema.String,
  environmentId: Schema.optionalKey(Schema.String),
  environmentName: Schema.optionalKey(Schema.String),
  repos: Schema.Array(WorkspaceCloudBindingRepoSchema),
  updatedAt: Schema.String
})
export type WorkspaceCloudBinding = typeof WorkspaceCloudBindingSchema.Type

const WorkspaceCloudBindingJson = Schema.fromJsonString(WorkspaceCloudBindingSchema)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined
}

/**
 * Validates that a control-plane API path is strictly relative to the OpenAgents Cloud origin
 * so bearer credentials can never be sent to an external host or path-traversed outside `/`.
 */
export function normalizeCloudApiPath(rawPath: string): Effect.Effect<string, OpenAgentsCloudApiError> {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) {
    return Effect.fail(
      new OpenAgentsCloudApiError({
        code: "invalid_path",
        message: "API path must not be empty (expected e.g. /api/teams)."
      })
    )
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.startsWith("//")) {
    return Effect.fail(
      new OpenAgentsCloudApiError({
        code: "forbidden_external_url",
        message: "API path must be a relative path starting with '/' (external URLs are rejected to protect OpenAgents credentials).",
        path: trimmed
      })
    )
  }
  const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`
  if (normalized.includes("\0") || /(?:^|\/)\.\.(?:\/|$)/.test(normalized)) {
    return Effect.fail(
      new OpenAgentsCloudApiError({
        code: "invalid_path",
        message: "API path must not contain NUL bytes or '..' traversal segments.",
        path: trimmed
      })
    )
  }
  return Effect.succeed(normalized)
}

function resolveAuthEffect(
  options: CloudApiClientOptions = {}
): Effect.Effect<OpenAgentsStoredAuth, OpenAgentsCloudApiError> {
  return Effect.tryPromise({
    try: async () => {
      const auth =
        options.cloudAuth ??
        (await loadValidOpenAgentsAuth({
          env: options.env,
          homeDir: options.homeDir,
          fetchImpl: options.fetchImpl
        }))
      if (!auth) {
        throw new OpenAgentsCloudApiError({
          code: "not_authenticated",
          message: "Not logged in to OpenAgents Cloud. Run 'psi login' first."
        })
      }
      return auth
    },
    catch: (err) =>
      err instanceof OpenAgentsCloudApiError
        ? err
        : new OpenAgentsCloudApiError({
            code: "auth_error",
            message: err instanceof Error ? err.message : String(err)
          })
  })
}

export function callOpenAgentsApi(
  input: {
    readonly method: CloudApiMethod
    readonly path: string
    readonly body?: unknown | undefined
  },
  options: CloudApiClientOptions = {}
): Effect.Effect<CloudApiCallResult, OpenAgentsCloudApiError> {
  return Effect.gen(function* () {
    const cleanPath = yield* normalizeCloudApiPath(input.path)
    const auth = yield* resolveAuthEffect(options)
    const fetchImpl = options.fetchImpl ?? fetch
    const timeoutMs = options.timeoutMs ?? DEFAULT_CLOUD_API_TIMEOUT_MS
    const url = `${auth.origin.replace(/\/+$/, "")}${cleanPath}`

    const result = yield* Effect.tryPromise({
      try: async () => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const headers: Record<string, string> = {
            accept: "application/json",
            authorization: `Bearer ${auth.accessToken}`
          }
          let bodyStr: string | undefined
          if (input.body !== undefined && input.method !== "GET") {
            headers["content-type"] = "application/json"
            bodyStr = typeof input.body === "string" ? input.body : JSON.stringify(input.body)
          }
          const resp = await fetchImpl(url, {
            method: input.method,
            headers,
            ...(bodyStr !== undefined ? { body: bodyStr } : {}),
            signal: controller.signal
          })
          const text = await resp.text()
          let parsed: unknown = text
          if (text.trim().length > 0) {
            try {
              parsed = JSON.parse(text) as unknown
            } catch {
              parsed = text
            }
          } else {
            parsed = null
          }
          return {
            ok: resp.ok,
            status: resp.status,
            method: input.method,
            path: cleanPath,
            origin: auth.origin,
            data: parsed
          } satisfies CloudApiCallResult
        } finally {
          clearTimeout(timer)
        }
      },
      catch: (err) =>
        new OpenAgentsCloudApiError({
          code: err instanceof Error && err.name === "AbortError" ? "timeout" : "network_error",
          message:
            err instanceof Error && err.name === "AbortError"
              ? `OpenAgents API request timed out after ${timeoutMs}ms (${input.method} ${cleanPath}).`
              : err instanceof Error
                ? err.message
                : String(err),
          path: cleanPath
        })
    })

    return result
  })
}

function requireOk(res: CloudApiCallResult): Effect.Effect<unknown, OpenAgentsCloudApiError> {
  if (res.ok) return Effect.succeed(res.data)
  const detail =
    isRecord(res.data)
      ? (asString(res.data["detail"]) ?? asString(res.data["error"]) ?? asString(res.data["message"]))
      : typeof res.data === "string" && res.data.trim().length > 0
        ? res.data.trim().slice(0, 300)
        : undefined
  return Effect.fail(
    new OpenAgentsCloudApiError({
      code: isRecord(res.data) ? (asString(res.data["code"]) ?? `http_${res.status}`) : `http_${res.status}`,
      status: res.status,
      path: res.path,
      message: detail ?? `OpenAgents API ${res.method} ${res.path} failed with HTTP ${res.status}.`
    })
  )
}

function decodeTeamSummary(raw: unknown): CloudTeamSummary | undefined {
  if (!isRecord(raw)) return undefined
  const id = asString(raw["id"])
  const slug = asString(raw["slug"])
  const name = asString(raw["name"])
  if (!id || !slug || !name) return undefined
  return {
    id,
    slug,
    name,
    description: asString(raw["description"]),
    role: asString(raw["role"]),
    plan: asString(raw["plan"]),
    visibility: asString(raw["visibility"]),
    status: asString(raw["status"]),
    memberCount: asNumber(raw["memberCount"]),
    projectCount: asNumber(raw["projectCount"]),
    defaultEnvironmentId:
      typeof raw["defaultEnvironmentId"] === "string"
        ? raw["defaultEnvironmentId"]
        : raw["defaultEnvironmentId"] === null
          ? null
          : undefined,
    defaultModel:
      typeof raw["defaultModel"] === "string"
        ? raw["defaultModel"]
        : raw["defaultModel"] === null
          ? null
          : undefined
  }
}

function decodeEnvironmentSummary(raw: unknown): CloudEnvironmentSummary | undefined {
  if (!isRecord(raw)) return undefined
  const id = asString(raw["id"])
  const name = asString(raw["name"])
  if (!id || !name) return undefined
  const rawRepos = Array.isArray(raw["repos"]) ? raw["repos"] : []
  const repos: Array<CloudEnvironmentRepo> = []
  for (const r of rawRepos) {
    if (!isRecord(r)) continue
    const slug = asString(r["slug"])
    if (!slug) continue
    repos.push({
      slug,
      ref: asString(r["ref"]),
      dir: asString(r["dir"])
    })
  }
  return {
    id,
    teamId: asString(raw["teamId"]),
    name,
    description: asString(raw["description"]),
    image: asString(raw["image"]),
    repos,
    setupCommand: asString(raw["setupCommand"]),
    isDefault: asBoolean(raw["isDefault"]),
    builtIn: asBoolean(raw["builtIn"]),
    updatedAtMs: asNumber(raw["updatedAtMs"])
  }
}

export function listCloudTeams(
  options: CloudApiClientOptions = {}
): Effect.Effect<ReadonlyArray<CloudTeamSummary>, OpenAgentsCloudApiError> {
  return Effect.gen(function* () {
    const res = yield* callOpenAgentsApi({ method: "GET", path: "/api/teams" }, options)
    const data = yield* requireOk(res)
    const rawTeams = isRecord(data) && Array.isArray(data["teams"]) ? data["teams"] : []
    const out: Array<CloudTeamSummary> = []
    for (const item of rawTeams) {
      const parsed = decodeTeamSummary(item)
      if (parsed) out.push(parsed)
    }
    return out
  })
}

export function getCloudTeam(
  selector: string,
  options: CloudApiClientOptions = {}
): Effect.Effect<CloudTeamDetail, OpenAgentsCloudApiError> {
  return Effect.gen(function* () {
    const clean = selector.trim()
    if (!clean) {
      return yield* Effect.fail(
        new OpenAgentsCloudApiError({ code: "invalid_selector", message: "Team slug or ID is required." })
      )
    }
    const teams = yield* listCloudTeams(options)
    const needle = clean.toLowerCase()
    const match = teams.find(
      (t) =>
        t.id.toLowerCase() === needle ||
        t.slug.toLowerCase() === needle ||
        t.name.toLowerCase() === needle
    )
    const targetId = match?.id ?? clean
    const res = yield* callOpenAgentsApi(
      { method: "GET", path: `/api/teams/${encodeURIComponent(targetId)}` },
      options
    )
    const data = yield* requireOk(res)
    const team = isRecord(data) ? decodeTeamSummary(data["team"]) : undefined
    if (!team) {
      return yield* Effect.fail(
        new OpenAgentsCloudApiError({
          code: "team_not_found",
          message: `Team '${clean}' not found or returned an unexpected payload.`,
          path: `/api/teams/${targetId}`
        })
      )
    }
    const rawMembers = isRecord(data) && Array.isArray(data["members"]) ? data["members"] : []
    const members: Array<CloudTeamMember> = []
    for (const m of rawMembers) {
      if (!isRecord(m)) continue
      const accountId = asString(m["accountId"])
      if (!accountId) continue
      members.push({
        accountId,
        displayName: asString(m["displayName"]),
        email: asString(m["email"]),
        role: asString(m["role"]) ?? "member",
        joinedAtMs: asNumber(m["joinedAtMs"])
      })
    }
    const invitations =
      isRecord(data) && Array.isArray(data["invitations"]) ? data["invitations"] : []
    return {
      team,
      currentUserRole: isRecord(data) ? asString(data["currentUserRole"]) : undefined,
      members,
      invitations
    }
  })
}

export function listCloudEnvironments(
  options: CloudApiClientOptions = {}
): Effect.Effect<ReadonlyArray<CloudEnvironmentSummary>, OpenAgentsCloudApiError> {
  return Effect.gen(function* () {
    const res = yield* callOpenAgentsApi({ method: "GET", path: "/api/environments" }, options)
    const data = yield* requireOk(res)
    const rawEnvs = isRecord(data) && Array.isArray(data["environments"]) ? data["environments"] : []
    const out: Array<CloudEnvironmentSummary> = []
    for (const item of rawEnvs) {
      const parsed = decodeEnvironmentSummary(item)
      if (parsed) out.push(parsed)
    }
    return out
  })
}

export function getCloudEnvironment(
  selector: string,
  options: CloudApiClientOptions = {}
): Effect.Effect<CloudEnvironmentSummary, OpenAgentsCloudApiError> {
  return Effect.gen(function* () {
    const clean = selector.trim()
    if (!clean) {
      return yield* Effect.fail(
        new OpenAgentsCloudApiError({ code: "invalid_selector", message: "Environment name or ID is required." })
      )
    }
    const envs = yield* listCloudEnvironments(options)
    const needle = clean.toLowerCase()
    const match = envs.find(
      (e) =>
        e.id.toLowerCase() === needle ||
        e.name.toLowerCase() === needle ||
        e.name.toLowerCase().replace(/\s+/g, "-") === needle ||
        (e.teamId !== undefined && e.teamId.toLowerCase() === needle)
    )
    if (!match) {
      return yield* Effect.fail(
        new OpenAgentsCloudApiError({
          code: "environment_not_found",
          message: `Environment '${clean}' not found. Run 'psi cloud envs' to list available environments.`
        })
      )
    }
    return match
  })
}

export function listCloudHostEnvironments(
  options: CloudApiClientOptions = {}
): Effect.Effect<ReadonlyArray<CloudHostEnvironment>, OpenAgentsCloudApiError> {
  return Effect.gen(function* () {
    const res = yield* callOpenAgentsApi(
      { method: "GET", path: "/api/chat/environments/v1" },
      options
    )
    const data = yield* requireOk(res)
    const rawHosts = isRecord(data) && Array.isArray(data["environments"]) ? data["environments"] : []
    const out: Array<CloudHostEnvironment> = []
    for (const h of rawHosts) {
      if (!isRecord(h)) continue
      const hostPubkey = asString(h["host_pubkey"])
      const displayName = asString(h["display_name"])
      if (!hostPubkey || !displayName) continue
      const rawWs = Array.isArray(h["workspaces"]) ? h["workspaces"] : []
      const workspaces: Array<CloudHostWorkspace> = []
      for (const w of rawWs) {
        if (!isRecord(w)) continue
        const wsId = asString(w["workspace_id"])
        const wsName = asString(w["name"])
        if (!wsId || !wsName) continue
        workspaces.push({
          workspace_id: wsId,
          name: wsName,
          local_path: asString(w["local_path"]),
          repo_remote: asString(w["repo_remote"]),
          branch: asString(w["branch"])
        })
      }
      out.push({
        host_pubkey: hostPubkey,
        display_name: displayName,
        os: asString(h["os"]),
        online: asBoolean(h["online"]),
        last_seen_ms: asNumber(h["last_seen_ms"]),
        workspaces
      })
    }
    return out
  })
}

export function listCloudConversations(
  input: { readonly limit?: number | undefined } = {},
  options: CloudApiClientOptions = {}
): Effect.Effect<ReadonlyArray<CloudConversationSummary>, OpenAgentsCloudApiError> {
  return Effect.gen(function* () {
    const limit = input.limit !== undefined && input.limit > 0 ? Math.min(input.limit, 100) : 20
    const res = yield* callOpenAgentsApi(
      { method: "GET", path: `/api/v1/conversations?limit=${limit}` },
      options
    )
    const data = yield* requireOk(res)
    const rawList =
      isRecord(data) && Array.isArray(data["conversations"])
        ? data["conversations"]
        : Array.isArray(data)
          ? data
          : []
    const out: Array<CloudConversationSummary> = []
    for (const c of rawList) {
      if (!isRecord(c)) continue
      const id = asString(c["id"])
      if (!id) continue
      out.push({
        id,
        title: asString(c["title"]),
        workspace: asString(c["workspace"]),
        branchName: asString(c["branchName"]),
        projectId: asString(c["projectId"]),
        teamId: asString(c["teamId"]),
        updatedAtMs: asNumber(c["updatedAtMs"])
      })
    }
    return out.slice(0, limit)
  })
}

export function readWorkspaceCloudBinding(cwd: string): WorkspaceCloudBinding | undefined {
  const filePath = path.join(path.resolve(cwd), WORKSPACE_CLOUD_BINDING_REL_PATH)
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    return Schema.decodeUnknownSync(WorkspaceCloudBindingJson)(raw)
  } catch {
    return undefined
  }
}

export function writeWorkspaceCloudBinding(
  cwd: string,
  binding: WorkspaceCloudBinding
): string {
  const filePath = path.join(path.resolve(cwd), WORKSPACE_CLOUD_BINDING_REL_PATH)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify(binding, null, 2)}\n`, "utf8")
  return filePath
}

export function clearWorkspaceCloudBinding(cwd: string): boolean {
  const filePath = path.join(path.resolve(cwd), WORKSPACE_CLOUD_BINDING_REL_PATH)
  try {
    if (!fs.existsSync(filePath)) return false
    fs.unlinkSync(filePath)
    return true
  } catch {
    return false
  }
}

export function bindWorkspaceToCloudTeam(
  input: {
    readonly cwd: string
    readonly teamSelector: string
    readonly envSelector?: string | undefined
  },
  options: CloudApiClientOptions = {}
): Effect.Effect<
  { readonly binding: WorkspaceCloudBinding; readonly filePath: string },
  OpenAgentsCloudApiError
> {
  return Effect.gen(function* () {
    const auth = yield* resolveAuthEffect(options)
    const teamDetail = yield* getCloudTeam(input.teamSelector, options)
    const envs = yield* listCloudEnvironments(options)

    let chosenEnv: CloudEnvironmentSummary | undefined
    if (input.envSelector) {
      const needle = input.envSelector.trim().toLowerCase()
      chosenEnv = envs.find(
        (e) =>
          e.id.toLowerCase() === needle ||
          e.name.toLowerCase() === needle ||
          e.name.toLowerCase().replace(/\s+/g, "-") === needle
      )
      if (!chosenEnv) {
        return yield* Effect.fail(
          new OpenAgentsCloudApiError({
            code: "environment_not_found",
            message: `Environment '${input.envSelector}' not found.`
          })
        )
      }
    } else if (teamDetail.team.defaultEnvironmentId) {
      chosenEnv = envs.find((e) => e.id === teamDetail.team.defaultEnvironmentId)
    } else {
      chosenEnv = envs.find((e) => e.teamId === teamDetail.team.id)
    }

    const binding: WorkspaceCloudBinding = {
      origin: auth.origin,
      teamId: teamDetail.team.id,
      teamSlug: teamDetail.team.slug,
      teamName: teamDetail.team.name,
      ...(chosenEnv ? { environmentId: chosenEnv.id, environmentName: chosenEnv.name } : {}),
      repos: (chosenEnv?.repos ?? []).map((r) => ({
        slug: r.slug,
        ...(r.ref ? { ref: r.ref } : {}),
        ...(r.dir ? { dir: r.dir } : {})
      })),
      updatedAt: new Date().toISOString()
    }
    const filePath = writeWorkspaceCloudBinding(input.cwd, binding)
    return { binding, filePath }
  })
}

export async function fetchCloudStatusSummary(
  cwd: string,
  options: CloudApiClientOptions = {}
): Promise<{
  readonly whoami: OpenAgentsWhoamiResult
  readonly binding?: WorkspaceCloudBinding | undefined
}> {
  const whoami = await fetchOpenAgentsWhoami({
    env: options.env,
    homeDir: options.homeDir,
    fetchImpl: options.fetchImpl
  })
  const binding = readWorkspaceCloudBinding(cwd)
  return { whoami, ...(binding ? { binding } : {}) }
}
