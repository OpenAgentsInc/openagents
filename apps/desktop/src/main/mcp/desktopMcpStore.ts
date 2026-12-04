// Firm reason: 6 (Electron main-process SQLite persistence for centralized MCP servers, per-repo exclusions, external sessions, and diff comments #14345).
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import {
  RECOMMENDED_LOCAL_MCP_CATALOG,
  type DiffCommentRecord,
  type ManagedMcpOAuthMetadata,
  type ManagedMcpServerRecord,
  type ManagedMcpTransportKind,
  type McpRepositoryExclusion
} from "@openagentsinc/agent"

export function defaultDesktopMcpDbPath(homeDir = os.homedir()): string {
  return path.join(homeDir, ".openagents", "desktop", "mcp-and-reviews.sqlite")
}

const canonicalRepoKey = (repoRoot: string): string => {
  const trimmed = repoRoot.trim()
  if (!trimmed) return ""
  try {
    return fs.realpathSync(path.resolve(trimmed))
  } catch {
    return path.resolve(trimmed)
  }
}

export class DesktopMcpAndReviewStore {
  readonly dbPath: string
  private readonly db: DatabaseSync

  constructor(opts?: { readonly dbPath?: string | undefined; readonly homeDir?: string | undefined }) {
    this.dbPath = opts?.dbPath ?? defaultDesktopMcpDbPath(opts?.homeDir)
    if (this.dbPath !== ":memory:") {
      const dir = path.dirname(this.dbPath)
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    }
    this.db = new DatabaseSync(this.dbPath)
    if (this.dbPath !== ":memory:") {
      try {
        fs.chmodSync(this.dbPath, 0o600)
      } catch {
        // ignore on platforms without POSIX chmod
      }
    }
    this.initSchema()
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        transport TEXT NOT NULL,
        command TEXT,
        args_json TEXT,
        url TEXT,
        headers_json TEXT,
        env_json TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        catalog_id TEXT,
        oauth_json TEXT,
        has_access_token INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mcp_server_repository_exclusions (
        repo_root TEXT NOT NULL,
        server_id TEXT NOT NULL,
        excluded_at_ms INTEGER NOT NULL,
        PRIMARY KEY (repo_root, server_id)
      );

      CREATE TABLE IF NOT EXISTS workspace_settings_revisions (
        scope_key TEXT PRIMARY KEY,
        revision INTEGER NOT NULL DEFAULT 0,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS external_sessions (
        id TEXT PRIMARY KEY,
        harness TEXT NOT NULL,
        external_session_id TEXT,
        workspace_path TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        model TEXT,
        target_branch TEXT,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS diff_comments (
        id TEXT PRIMARY KEY,
        repo_root TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        file_path TEXT NOT NULL,
        line INTEGER NOT NULL,
        side TEXT NOT NULL,
        body TEXT NOT NULL,
        author TEXT NOT NULL,
        author_name TEXT NOT NULL,
        resolved INTEGER NOT NULL DEFAULT 0,
        pr_number INTEGER,
        created_at_ms INTEGER NOT NULL
      );
    `)
  }

  private bumpRevision(scopeKey = "global"): number {
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO workspace_settings_revisions (scope_key, revision, updated_at_ms)
         VALUES (?, 1, ?)
         ON CONFLICT(scope_key) DO UPDATE SET revision = revision + 1, updated_at_ms = excluded.updated_at_ms`
      )
      .run(scopeKey, now)
    const row = this.db
      .prepare(`SELECT revision FROM workspace_settings_revisions WHERE scope_key = ?`)
      .get(scopeKey) as { revision?: number } | undefined
    return row?.revision ?? 1
  }

  getRevision(scopeKey = "global"): number {
    const row = this.db
      .prepare(`SELECT revision FROM workspace_settings_revisions WHERE scope_key = ?`)
      .get(scopeKey) as { revision?: number } | undefined
    return row?.revision ?? 0
  }

  listServers(): ReadonlyArray<ManagedMcpServerRecord> {
    const rows = this.db
      .prepare(`SELECT * FROM mcp_servers ORDER BY created_at_ms ASC`)
      .all() as Array<Record<string, unknown>>
    return rows.map((r) => this.mapServerRow(r))
  }

  getServer(id: string): ManagedMcpServerRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM mcp_servers WHERE id = ?`)
      .get(id.trim()) as Record<string, unknown> | undefined
    return row ? this.mapServerRow(row) : null
  }

  private mapServerRow(r: Record<string, unknown>): ManagedMcpServerRecord {
    const parseJson = <T>(raw: unknown): T | undefined => {
      if (typeof raw !== "string" || !raw.trim()) return undefined
      try {
        return JSON.parse(raw) as T
      } catch {
        return undefined
      }
    }
    const args = parseJson<ReadonlyArray<string>>(r["args_json"])
    const headers = parseJson<Readonly<Record<string, string>>>(r["headers_json"])
    const env = parseJson<Readonly<Record<string, string>>>(r["env_json"])
    const oauth = parseJson<ManagedMcpOAuthMetadata>(r["oauth_json"])
    const transportRaw = String(r["transport"] ?? "http")
    const transport: ManagedMcpTransportKind =
      transportRaw === "stdio" || transportRaw === "sse" ? transportRaw : "http"

    return {
      id: String(r["id"]),
      name: String(r["name"]),
      displayName: String(r["display_name"]),
      transport,
      ...(typeof r["command"] === "string" && r["command"] ? { command: r["command"] } : {}),
      ...(args ? { args } : {}),
      ...(typeof r["url"] === "string" && r["url"] ? { url: r["url"] } : {}),
      ...(headers ? { headers } : {}),
      ...(env ? { env } : {}),
      enabled: Number(r["enabled"]) !== 0,
      ...(typeof r["catalog_id"] === "string" && r["catalog_id"] ? { catalogId: r["catalog_id"] } : {}),
      ...(oauth ? { oauth } : {}),
      hasAccessToken: Number(r["has_access_token"]) !== 0,
      createdAtMs: Number(r["created_at_ms"]),
      updatedAtMs: Number(r["updated_at_ms"])
    }
  }

  addFromCatalog(catalogId: string): { readonly server: ManagedMcpServerRecord; readonly revision: number } {
    const entry = RECOMMENDED_LOCAL_MCP_CATALOG.find((c) => c.catalogId === catalogId.trim())
    if (!entry) {
      throw new Error(`Unknown recommended MCP server catalog entry: ${catalogId}`)
    }
    const existing = this.db
      .prepare(`SELECT * FROM mcp_servers WHERE name = ?`)
      .get(entry.name) as Record<string, unknown> | undefined
    if (existing) {
      return { server: this.mapServerRow(existing), revision: this.getRevision() }
    }
    return this.upsertServer({
      name: entry.name,
      displayName: entry.displayName,
      transport: entry.transport,
      command: entry.command,
      args: entry.args,
      url: entry.url,
      enabled: true,
      catalogId: entry.catalogId,
      ...(entry.supportsOAuth
        ? {
            oauth: {
              ...(entry.oauthScopes ? { scopes: entry.oauthScopes } : {})
            }
          }
        : {})
    })
  }

  upsertServer(input: {
    readonly id?: string | undefined
    readonly name: string
    readonly displayName?: string | undefined
    readonly transport: ManagedMcpTransportKind
    readonly command?: string | undefined
    readonly args?: ReadonlyArray<string> | undefined
    readonly url?: string | undefined
    readonly headers?: Readonly<Record<string, string>> | undefined
    readonly env?: Readonly<Record<string, string>> | undefined
    readonly enabled?: boolean | undefined
    readonly catalogId?: string | undefined
    readonly oauth?: ManagedMcpOAuthMetadata | undefined
    readonly hasAccessToken?: boolean | undefined
  }): { readonly server: ManagedMcpServerRecord; readonly revision: number } {
    const cleanName = input.name.trim().replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase()
    if (!cleanName) throw new Error("MCP server name is required.")
    const now = Date.now()
    const existingById = input.id ? this.getServer(input.id) : null
    const id = existingById?.id ?? input.id?.trim() ?? `mcp_${randomUUID().slice(0, 12)}`
    const createdAtMs = existingById?.createdAtMs ?? now
    const enabled = input.enabled ?? existingById?.enabled ?? true
    const hasAccessToken = input.hasAccessToken ?? existingById?.hasAccessToken ?? false
    const oauth = input.oauth ?? existingById?.oauth

    this.db
      .prepare(
        `INSERT INTO mcp_servers (
          id, name, display_name, transport, command, args_json, url, headers_json, env_json,
          enabled, catalog_id, oauth_json, has_access_token, created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          display_name = excluded.display_name,
          transport = excluded.transport,
          command = excluded.command,
          args_json = excluded.args_json,
          url = excluded.url,
          headers_json = excluded.headers_json,
          env_json = excluded.env_json,
          enabled = excluded.enabled,
          catalog_id = excluded.catalog_id,
          oauth_json = excluded.oauth_json,
          has_access_token = excluded.has_access_token,
          updated_at_ms = excluded.updated_at_ms`
      )
      .run(
        id,
        cleanName,
        (input.displayName ?? existingById?.displayName ?? cleanName).trim(),
        input.transport,
        input.command?.trim() ?? existingById?.command ?? null,
        (input.args ?? existingById?.args)
          ? JSON.stringify(input.args ?? existingById?.args)
          : null,
        input.url?.trim() ?? existingById?.url ?? null,
        (input.headers ?? existingById?.headers)
          ? JSON.stringify(input.headers ?? existingById?.headers)
          : null,
        (input.env ?? existingById?.env)
          ? JSON.stringify(input.env ?? existingById?.env)
          : null,
        enabled ? 1 : 0,
        input.catalogId ?? existingById?.catalogId ?? null,
        oauth ? JSON.stringify(oauth) : null,
        hasAccessToken ? 1 : 0,
        createdAtMs,
        now
      )

    const revision = this.bumpRevision()
    return { server: this.getServer(id)!, revision }
  }

  removeServer(serverId: string): { readonly ok: boolean; readonly revision: number } {
    const clean = serverId.trim()
    this.db.prepare(`DELETE FROM mcp_server_repository_exclusions WHERE server_id = ?`).run(clean)
    const res = this.db.prepare(`DELETE FROM mcp_servers WHERE id = ?`).run(clean)
    const revision = this.bumpRevision()
    return { ok: res.changes > 0, revision }
  }

  setServerEnabledForRepo(opts: {
    readonly repoRoot: string
    readonly serverId: string
    readonly enabled: boolean
  }): { readonly excludedServerIds: ReadonlyArray<string>; readonly revision: number } {
    const key = canonicalRepoKey(opts.repoRoot)
    if (!key) throw new Error("repoRoot is required")
    if (opts.enabled) {
      this.db
        .prepare(`DELETE FROM mcp_server_repository_exclusions WHERE repo_root = ? AND server_id = ?`)
        .run(key, opts.serverId.trim())
    } else {
      this.db
        .prepare(
          `INSERT INTO mcp_server_repository_exclusions (repo_root, server_id, excluded_at_ms)
           VALUES (?, ?, ?)
           ON CONFLICT(repo_root, server_id) DO UPDATE SET excluded_at_ms = excluded.excluded_at_ms`
        )
        .run(key, opts.serverId.trim(), Date.now())
    }
    const revision = this.bumpRevision(key)
    this.bumpRevision("global")
    return {
      excludedServerIds: [...this.getExcludedServerIdsForRepo(key)],
      revision
    }
  }

  getExcludedServerIdsForRepo(repoRoot: string): ReadonlySet<string> {
    const key = canonicalRepoKey(repoRoot)
    if (!key) return new Set<string>()
    const rows = this.db
      .prepare(`SELECT server_id FROM mcp_server_repository_exclusions WHERE repo_root = ?`)
      .all(key) as Array<{ server_id: string }>
    return new Set(rows.map((r) => r.server_id))
  }

  listExclusions(): ReadonlyArray<McpRepositoryExclusion> {
    const rows = this.db
      .prepare(`SELECT repo_root, server_id, excluded_at_ms FROM mcp_server_repository_exclusions`)
      .all() as Array<{ repo_root: string; server_id: string; excluded_at_ms: number }>
    return rows.map((r) => ({
      repoRoot: r.repo_root,
      serverId: r.server_id,
      excludedAtMs: r.excluded_at_ms
    }))
  }

  addDiffComment(input: {
    readonly repoRoot: string
    readonly workspaceId?: string | undefined
    readonly filePath: string
    readonly line: number
    readonly side?: "LEFT" | "RIGHT" | undefined
    readonly body: string
    readonly author?: "user" | "agent" | "github" | undefined
    readonly authorName?: string | undefined
    readonly prNumber?: number | null | undefined
  }): DiffCommentRecord {
    const id = `dcmt_${randomUUID().slice(0, 12)}`
    const repoKey = canonicalRepoKey(input.repoRoot)
    const wsId = (input.workspaceId ?? repoKey).trim()
    const createdAtMs = Date.now()
    const side = input.side === "LEFT" ? "LEFT" : "RIGHT"
    const author = input.author ?? "agent"
    const authorName = (input.authorName ?? (author === "user" ? "You" : "Agent")).trim()
    this.db
      .prepare(
        `INSERT INTO diff_comments (
          id, repo_root, workspace_id, file_path, line, side, body, author, author_name, resolved, pr_number, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        id,
        repoKey,
        wsId,
        input.filePath.trim(),
        Math.max(1, Math.floor(input.line)),
        side,
        input.body.trim(),
        author,
        authorName,
        input.prNumber ?? null,
        createdAtMs
      )
    return {
      id,
      repoRoot: repoKey,
      workspaceId: wsId,
      filePath: input.filePath.trim(),
      line: Math.max(1, Math.floor(input.line)),
      side,
      body: input.body.trim(),
      author,
      authorName,
      resolved: false,
      ...(input.prNumber !== undefined ? { prNumber: input.prNumber } : {}),
      createdAtMs
    }
  }

  listDiffComments(opts?: {
    readonly repoRoot?: string | undefined
    readonly workspaceId?: string | undefined
    readonly includeResolved?: boolean | undefined
  }): ReadonlyArray<DiffCommentRecord> {
    const clauses: Array<string> = []
    const vals: Array<string | number> = []
    if (opts?.repoRoot) {
      clauses.push("repo_root = ?")
      vals.push(canonicalRepoKey(opts.repoRoot))
    }
    if (opts?.workspaceId) {
      clauses.push("workspace_id = ?")
      vals.push(opts.workspaceId.trim())
    }
    if (opts?.includeResolved !== true) {
      clauses.push("resolved = 0")
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : ""
    const rows = this.db
      .prepare(`SELECT * FROM diff_comments ${whereSql} ORDER BY created_at_ms ASC`)
      .all(...vals) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      id: String(r["id"]),
      repoRoot: String(r["repo_root"]),
      workspaceId: String(r["workspace_id"]),
      filePath: String(r["file_path"]),
      line: Number(r["line"]),
      side: r["side"] === "LEFT" ? "LEFT" : "RIGHT",
      body: String(r["body"]),
      author: r["author"] === "user" || r["author"] === "github" ? r["author"] : "agent",
      authorName: String(r["author_name"]),
      resolved: Number(r["resolved"]) !== 0,
      ...(typeof r["pr_number"] === "number" ? { prNumber: r["pr_number"] } : {}),
      createdAtMs: Number(r["created_at_ms"])
    }))
  }

  resolveDiffComment(commentId: string, resolved = true): boolean {
    const res = this.db
      .prepare(`UPDATE diff_comments SET resolved = ? WHERE id = ?`)
      .run(resolved ? 1 : 0, commentId.trim())
    return res.changes > 0
  }

  close(): void {
    try {
      this.db.close()
    } catch {
      // ignore close errors
    }
  }
}
