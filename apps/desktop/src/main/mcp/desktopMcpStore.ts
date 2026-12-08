// Firm reason: 6 (Electron main-process SQLite persistence for centralized MCP servers, encrypted Vault secrets, local MCP discovery/import, per-repo exclusions, external sessions, and diff comments #14345 #14417).
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Config, ConfigProvider, Data, Effect, FileSystem, ManagedRuntime, Path } from "effect"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import {
  RECOMMENDED_LOCAL_MCP_CATALOG,
  type DiffCommentRecord,
  type ManagedMcpOAuthMetadata,
  type ManagedMcpServerRecord,
  type ManagedMcpTransportKind,
  type McpRepositoryExclusion
} from "@openagentsinc/agent"
import {
  discoverLocalAgentMcpServers,
  isPureEnvReference,
  type DiscoverLocalAgentMcpOptions,
  type DiscoveredLocalMcpServer,
  type DiscoveredMcpVariable
} from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import {
  isLocalEncryptedField,
  openLocalField,
  sealLocalField
} from "../localEncryptionKeyManager.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

export interface McpSecretCipher {
  readonly isEncryptionAvailable: () => boolean
  readonly encryptString: (plainText: string) => Buffer
  readonly decryptString: (encrypted: Buffer) => string
}

export interface ImportableMcpServerCandidate extends DiscoveredLocalMcpServer {
  readonly alreadyManaged: boolean
}

export interface ImportDiscoveredMcpServerItem {
  readonly server?: DiscoveredLocalMcpServer | undefined
  readonly name?: string | undefined
  readonly displayName?: string | undefined
  readonly transport?: "stdio" | "http" | "sse" | undefined
  readonly unsupported?: "sse" | undefined
  readonly command?: string | undefined
  readonly args?: ReadonlyArray<string> | undefined
  readonly url?: string | undefined
  readonly headers?:
    | ReadonlyArray<DiscoveredMcpVariable>
    | Readonly<Record<string, string>>
    | undefined
  readonly env?:
    | ReadonlyArray<DiscoveredMcpVariable>
    | Readonly<Record<string, string>>
    | undefined
  readonly enteredValues?: Readonly<Record<string, string>> | undefined
  readonly secrets?: Readonly<Record<string, string>> | undefined
  readonly accessToken?: string | undefined
  readonly oauth?: ManagedMcpOAuthMetadata | undefined
  readonly enabled?: boolean | undefined
}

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

const McpPlaintextSecretConfig = Config.all({
  allowInsecure: Config.String("OA_ALLOW_INSECURE_PLAINTEXT_SECRETS").pipe(Config.withDefault("")),
  nodeEnv: Config.String("NODE_ENV").pipe(Config.withDefault(""))
})

function allowInsecurePlaintextSecrets(): boolean {
  const parsed = mcpPersistenceRuntime.runSync(
    McpPlaintextSecretConfig.parse(ConfigProvider.fromEnv()).pipe(
      Effect.catch(() => Effect.succeed({ allowInsecure: "", nodeEnv: "" }))
    )
  )
  return parsed.allowInsecure === "1" && parsed.nodeEnv !== "production"
}

const mcpPersistenceRuntime = ManagedRuntime.make(NodePersistenceLayer)

class DesktopMcpFsError extends Data.TaggedError("DesktopMcpFsError")<{
  readonly cause: unknown
}> {}

export const hardenSqlitePermissionsEffect = (
  dbPath: string
): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    if (dbPath === ":memory:") return
    const fsSvc = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    yield* Effect.tryPromise({
      try: () => fsp.chmod(pathSvc.dirname(dbPath), 0o700),
      catch: (cause) => new DesktopMcpFsError({ cause })
    }).pipe(
      Effect.catch((err) => {
        recordNonFatalError("desktopMcpStore", err.cause)
        return Effect.void
      })
    )
    for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      const present = yield* fsSvc.exists(candidate).pipe(Effect.catch(() => Effect.succeed(false)))
      if (!present) continue
      yield* Effect.tryPromise({
        try: () => fsp.chmod(candidate, 0o600),
        catch: (cause) => new DesktopMcpFsError({ cause })
      }).pipe(
        Effect.catch((err) => {
          recordNonFatalError("desktopMcpStore", err.cause)
          return Effect.void
        })
      )
    }
  })

export const securelyWipeAndUnlinkFileEffect = (
  filePath: string
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const exists = yield* fsSvc.exists(filePath).pipe(Effect.catch(() => Effect.succeed(false)))
    if (!exists) return
    const size = yield* fsSvc.stat(filePath).pipe(
      Effect.map((st) => Math.max(32, Number(st.size))),
      Effect.catch(() => Effect.succeed(32))
    )
    const zeros = Buffer.alloc(size, 0)
    yield* Effect.tryPromise({
      try: async () => {
        const fh = await fsp.open(filePath, "r+")
        try {
          await fh.write(zeros, 0, zeros.byteLength, 0)
          await fh.sync()
        } finally {
          await fh.close()
        }
      },
      catch: (cause) => new DesktopMcpFsError({ cause })
    }).pipe(
      Effect.catch(() =>
        fsSvc.writeFile(filePath, new Uint8Array(zeros)).pipe(
          Effect.catch((err) => {
            recordNonFatalError("desktopMcpStore", err)
            return Effect.void
          })
        )
      )
    )
    yield* fsSvc.remove(filePath, { force: true }).pipe(
      Effect.catch((err) => {
        recordNonFatalError("desktopMcpStore", err)
        return Effect.void
      })
    )
  })

const readFallbackAesKeyEffect = (
  keyPath: string
): Effect.Effect<Buffer | null, never, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const exists = yield* fsSvc.exists(keyPath).pipe(Effect.catch(() => Effect.succeed(false)))
    if (!exists) return null
    return yield* fsSvc.readFile(keyPath).pipe(
      Effect.map((raw) => (raw.byteLength === 32 ? Buffer.from(raw) : null)),
      Effect.catch(() => Effect.succeed(null))
    )
  })

const writeFallbackAesKeyEffect = (
  keyPath: string,
  key: Buffer
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    yield* fsSvc.writeFile(keyPath, new Uint8Array(key)).pipe(
      Effect.catch((err) => {
        recordNonFatalError("desktopMcpStore", err)
        return Effect.void
      })
    )
    yield* Effect.tryPromise({
      try: () => fsp.chmod(keyPath, 0o600),
      catch: (cause) => new DesktopMcpFsError({ cause })
    }).pipe(
      Effect.catch((err) => {
        recordNonFatalError("desktopMcpStore", err.cause)
        return Effect.void
      })
    )
  })

export interface ExternalSessionRecord {
  readonly id: string
  readonly harness: string
  readonly externalSessionId: string | null
  readonly workspacePath: string
  readonly title: string
  readonly status: string
  readonly model: string | null
  readonly targetBranch: string | null
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export class DesktopMcpAndReviewStore {
  readonly dbPath: string
  readonly ready: Promise<void>
  private readonly homeDir: string
  private readonly db: DatabaseSync
  private readonly defaultCipher: McpSecretCipher | undefined
  private readonly localKey: Uint8Array | undefined
  private fallbackAesKey: Buffer | null = null
  private closed = false

  constructor(opts?: {
    readonly dbPath?: string | undefined
    readonly homeDir?: string | undefined
    readonly cipher?: McpSecretCipher | undefined
    readonly localKey?: Uint8Array | undefined
    readonly _dirReady?: boolean | undefined
    readonly _skipAutoPostInit?: boolean | undefined
  }) {
    this.homeDir = opts?.homeDir ?? os.homedir()
    this.dbPath = opts?.dbPath ?? defaultDesktopMcpDbPath(this.homeDir)
    this.defaultCipher = opts?.cipher
    this.localKey = opts?.localKey
    if (this.dbPath !== ":memory:" && !opts?._dirReady) {
      const dir = path.dirname(this.dbPath)
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    }
    this.db = new DatabaseSync(this.dbPath)
    this.initSchema()
    if (opts?._skipAutoPostInit) {
      this.ready = Promise.resolve()
    } else {
      this.ready = mcpPersistenceRuntime.runPromise(this.postInitEffect())
    }
  }

  /**
   * Composable Effect constructor that prepares parent directories, hardens
   * SQLite permissions, and migrates/shreds any legacy `.vault.key` sidecar
   * entirely via Effect `FileSystem` & `Path` with zero blocking `fs.*Sync` I/O.
   */
  static createEffect(opts?: {
    readonly dbPath?: string | undefined
    readonly homeDir?: string | undefined
    readonly cipher?: McpSecretCipher | undefined
    readonly localKey?: Uint8Array | undefined
  }): Effect.Effect<DesktopMcpAndReviewStore, unknown, FileSystem.FileSystem | Path.Path> {
    return Effect.gen(function*() {
      const fsSvc = yield* FileSystem.FileSystem
      const pathSvc = yield* Path.Path
      const homeDir = opts?.homeDir ?? os.homedir()
      const dbPath = opts?.dbPath ?? defaultDesktopMcpDbPath(homeDir)
      if (dbPath !== ":memory:") {
        yield* fsSvc.makeDirectory(pathSvc.dirname(dbPath), { recursive: true, mode: 0o700 })
      }
      const store = new DesktopMcpAndReviewStore({
        ...opts,
        homeDir,
        dbPath,
        _dirReady: true,
        _skipAutoPostInit: true
      })
      yield* store.postInitEffect()
      return store
    })
  }

  static create(opts?: {
    readonly dbPath?: string | undefined
    readonly homeDir?: string | undefined
    readonly cipher?: McpSecretCipher | undefined
    readonly localKey?: Uint8Array | undefined
  }): Promise<DesktopMcpAndReviewStore> {
    return mcpPersistenceRuntime.runPromise(DesktopMcpAndReviewStore.createEffect(opts))
  }

  private postInitEffect(): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> {
    const self = this
    return Effect.gen(function*() {
      if (self.closed) return
      yield* hardenSqlitePermissionsEffect(self.dbPath)
      if (self.defaultCipher && self.defaultCipher.isEncryptionAvailable()) {
        yield* self.migrateLegacyFallbackSecretsEffect(self.defaultCipher)
      }
    })
  }

  private fallbackKeyPath(): string | null {
    return this.dbPath === ":memory:" ? null : `${this.dbPath}.vault.key`
  }

  private readExistingFallbackAesKeyEffect(): Effect.Effect<
    Buffer | null,
    never,
    FileSystem.FileSystem
  > {
    const self = this
    return Effect.gen(function*() {
      if (self.fallbackAesKey) return self.fallbackAesKey
      const keyPath = self.fallbackKeyPath()
      if (!keyPath) return null
      const loaded = yield* readFallbackAesKeyEffect(keyPath)
      if (loaded) {
        self.fallbackAesKey = loaded
      }
      return loaded
    })
  }

  private getOrInitFallbackAesKey(): Buffer {
    if (this.fallbackAesKey) return this.fallbackAesKey
    const fresh = randomBytes(32)
    this.fallbackAesKey = fresh
    const keyPath = this.fallbackKeyPath()
    if (keyPath) {
      mcpPersistenceRuntime.runFork(writeFallbackAesKeyEffect(keyPath, fresh))
    }
    return fresh
  }

  /**
   * When `safeStorage` is available and legacy `aes_256_gcm` secrets or a plaintext
   * `.vault.key` sidecar exist on disk, transparently re-encrypt all fallback secrets
   * under `safeStorage`, zero-fill the key in memory, and securely overwrite + unlink
   * the `.vault.key` file via Effect `FileSystem`.
   */
  migrateLegacyFallbackSecretsEffect(
    cipher?: McpSecretCipher
  ): Effect.Effect<number, never, FileSystem.FileSystem> {
    const self = this
    return Effect.gen(function*() {
      if (self.closed) return 0
      const activeCipher = cipher ?? self.defaultCipher
      if (!activeCipher || !activeCipher.isEncryptionAvailable()) return 0

      const legacyRows = self.db
        .prepare(
          `SELECT server_id, secret_kind, secret_key, ciphertext_b64, iv_b64, auth_tag_b64
           FROM mcp_server_secrets
           WHERE enc_mode = 'aes_256_gcm'`
        )
        .all() as Array<{
        server_id: string
        secret_kind: string
        secret_key: string
        ciphertext_b64: string
        iv_b64: string | null
        auth_tag_b64: string | null
      }>

      let migratedCount = 0
      let failedCount = 0
      if (legacyRows.length > 0) {
        const aesKey = yield* self.readExistingFallbackAesKeyEffect()
        if (!aesKey) {
          return 0
        }
        const updateStmt = self.db.prepare(
          `UPDATE mcp_server_secrets
           SET enc_mode = 'safe_storage',
               ciphertext_b64 = ?,
               iv_b64 = NULL,
               auth_tag_b64 = NULL,
               updated_at_ms = ?
           WHERE server_id = ? AND secret_kind = ? AND secret_key = ?`
        )
        const now = Date.now()
        for (const row of legacyRows) {
          if (!row.iv_b64 || !row.auth_tag_b64 || !row.ciphertext_b64) {
            failedCount += 1
            continue
          }
          try {
            const decipher = createDecipheriv(
              "aes-256-gcm",
              aesKey,
              Buffer.from(row.iv_b64, "base64")
            )
            decipher.setAuthTag(Buffer.from(row.auth_tag_b64, "base64"))
            const plain = Buffer.concat([
              decipher.update(Buffer.from(row.ciphertext_b64, "base64")),
              decipher.final()
            ]).toString("utf8")
            const reEncrypted = activeCipher.encryptString(plain).toString("base64")
            updateStmt.run(reEncrypted, now, row.server_id, row.secret_kind, row.secret_key)
            migratedCount += 1
          } catch {
            failedCount += 1
          }
        }
      }

      if (failedCount === 0) {
        if (self.fallbackAesKey) {
          self.fallbackAesKey.fill(0)
          self.fallbackAesKey = null
        }
        const keyPath = self.fallbackKeyPath()
        if (keyPath) {
          yield* securelyWipeAndUnlinkFileEffect(keyPath)
        }
      }

      return migratedCount
    })
  }

  migrateLegacyFallbackSecrets(cipher?: McpSecretCipher): Promise<number> {
    return mcpPersistenceRuntime.runPromise(this.migrateLegacyFallbackSecretsEffect(cipher))
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA secure_delete = ON;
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

      CREATE TABLE IF NOT EXISTS mcp_server_secrets (
        server_id TEXT NOT NULL,
        secret_kind TEXT NOT NULL,
        secret_key TEXT NOT NULL,
        enc_mode TEXT NOT NULL,
        ciphertext_b64 TEXT NOT NULL,
        iv_b64 TEXT,
        auth_tag_b64 TEXT,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (server_id, secret_kind, secret_key)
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
      UPDATE mcp_servers
      SET transport = 'http', url = 'https://mcp.linear.app/mcp'
      WHERE LOWER(RTRIM(COALESCE(url, ''), '/')) = 'https://mcp.linear.app/sse';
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

  setServerSecret(opts: {
    readonly serverId: string
    readonly kind: "token" | "header" | "env" | "oauth_client_secret"
    readonly key: string
    readonly value: string
    readonly cipher?: McpSecretCipher | undefined
  }): void {
    const serverId = opts.serverId.trim()
    const key = opts.key.trim()
    const value = opts.value
    if (!serverId || !key || !value) return
    const cipher = opts.cipher ?? this.defaultCipher
    const now = Date.now()

    if (cipher && cipher.isEncryptionAvailable()) {
      mcpPersistenceRuntime.runFork(this.migrateLegacyFallbackSecretsEffect(cipher))
      const encrypted = cipher.encryptString(value).toString("base64")
      this.db
        .prepare(
          `INSERT INTO mcp_server_secrets (
            server_id, secret_kind, secret_key, enc_mode, ciphertext_b64, iv_b64, auth_tag_b64, updated_at_ms
          ) VALUES (?, ?, ?, 'safe_storage', ?, NULL, NULL, ?)
          ON CONFLICT(server_id, secret_kind, secret_key) DO UPDATE SET
            enc_mode = excluded.enc_mode,
            ciphertext_b64 = excluded.ciphertext_b64,
            iv_b64 = NULL,
            auth_tag_b64 = NULL,
            updated_at_ms = excluded.updated_at_ms`
        )
        .run(serverId, opts.kind, key, encrypted, now)
      mcpPersistenceRuntime.runFork(hardenSqlitePermissionsEffect(this.dbPath))
      return
    }

    if (!allowInsecurePlaintextSecrets()) {
      throw new Error(
        "Desktop MCP secret encryption unavailable: OS keyring/safeStorage is not available"
      )
    }

    const aesKey = this.getOrInitFallbackAesKey()
    const iv = randomBytes(12)
    const aes = createCipheriv("aes-256-gcm", aesKey, iv)
    const ciphertext = Buffer.concat([aes.update(value, "utf8"), aes.final()])
    const authTag = aes.getAuthTag()
    this.db
      .prepare(
        `INSERT INTO mcp_server_secrets (
          server_id, secret_kind, secret_key, enc_mode, ciphertext_b64, iv_b64, auth_tag_b64, updated_at_ms
        ) VALUES (?, ?, ?, 'aes_256_gcm', ?, ?, ?, ?)
        ON CONFLICT(server_id, secret_kind, secret_key) DO UPDATE SET
          enc_mode = excluded.enc_mode,
          ciphertext_b64 = excluded.ciphertext_b64,
          iv_b64 = excluded.iv_b64,
          auth_tag_b64 = excluded.auth_tag_b64,
          updated_at_ms = excluded.updated_at_ms`
      )
      .run(
        serverId,
        opts.kind,
        key,
        ciphertext.toString("base64"),
        iv.toString("base64"),
        authTag.toString("base64"),
        now
      )
    mcpPersistenceRuntime.runFork(hardenSqlitePermissionsEffect(this.dbPath))
  }

  getServerSecret(opts: {
    readonly serverId: string
    readonly kind: "token" | "header" | "env" | "oauth_client_secret"
    readonly key: string
    readonly cipher?: McpSecretCipher | undefined
  }): string | null {
    const cipher = opts.cipher ?? this.defaultCipher
    if (cipher && cipher.isEncryptionAvailable()) {
      mcpPersistenceRuntime.runFork(this.migrateLegacyFallbackSecretsEffect(cipher))
    }

    const row = this.db
      .prepare(
        `SELECT enc_mode, ciphertext_b64, iv_b64, auth_tag_b64
         FROM mcp_server_secrets
         WHERE server_id = ? AND secret_kind = ? AND secret_key = ?`
      )
      .get(opts.serverId.trim(), opts.kind, opts.key.trim()) as
      | {
          enc_mode?: string
          ciphertext_b64?: string
          iv_b64?: string | null
          auth_tag_b64?: string | null
        }
      | undefined
    if (!row || !row.ciphertext_b64) return null

    try {
      if (row.enc_mode === "safe_storage") {
        if (!cipher || !cipher.isEncryptionAvailable()) return null
        return cipher.decryptString(Buffer.from(row.ciphertext_b64, "base64"))
      }
      if (row.enc_mode === "aes_256_gcm" && row.iv_b64 && row.auth_tag_b64) {
        const aesKey = this.fallbackAesKey
        if (!aesKey) return null
        const decipher = createDecipheriv(
          "aes-256-gcm",
          aesKey,
          Buffer.from(row.iv_b64, "base64")
        )
        decipher.setAuthTag(Buffer.from(row.auth_tag_b64, "base64"))
        const plain = Buffer.concat([
          decipher.update(Buffer.from(row.ciphertext_b64, "base64")),
          decipher.final()
        ])
        return plain.toString("utf8")
      }
      return null
    } catch {
      return null
    }
  }

  getAccessTokenForServer(serverId: string, cipher?: McpSecretCipher): string | null {
    return this.getServerSecret({
      serverId,
      kind: "token",
      key: "access_token",
      cipher
    })
  }

  getSecretHeadersForServer(
    serverId: string,
    cipher?: McpSecretCipher
  ): Readonly<Record<string, string>> {
    const rows = this.db
      .prepare(
        `SELECT secret_key FROM mcp_server_secrets WHERE server_id = ? AND secret_kind = 'header'`
      )
      .all(serverId.trim()) as Array<{ secret_key: string }>
    const out: Record<string, string> = {}
    for (const r of rows) {
      const val = this.getServerSecret({
        serverId,
        kind: "header",
        key: r.secret_key,
        cipher
      })
      if (val !== null) out[r.secret_key] = val
    }
    return out
  }

  getSecretEnvForServer(
    serverId: string,
    cipher?: McpSecretCipher
  ): Readonly<Record<string, string>> {
    const rows = this.db
      .prepare(
        `SELECT secret_key FROM mcp_server_secrets WHERE server_id = ? AND secret_kind = 'env'`
      )
      .all(serverId.trim()) as Array<{ secret_key: string }>
    const out: Record<string, string> = {}
    for (const r of rows) {
      const val = this.getServerSecret({
        serverId,
        kind: "env",
        key: r.secret_key,
        cipher
      })
      if (val !== null) out[r.secret_key] = val
    }
    return out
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

  getServerByName(name: string): ManagedMcpServerRecord | null {
    const cleanName = name.trim().replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase()
    if (!cleanName) return null
    const row = this.db
      .prepare(`SELECT * FROM mcp_servers WHERE name = ?`)
      .get(cleanName) as Record<string, unknown> | undefined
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
    const id = String(r["id"])
    const args = parseJson<ReadonlyArray<string>>(r["args_json"])
    const headers = parseJson<Readonly<Record<string, string>>>(r["headers_json"])
    const env = parseJson<Readonly<Record<string, string>>>(r["env_json"])
    const oauth = parseJson<ManagedMcpOAuthMetadata>(r["oauth_json"])
    const transportRaw = String(r["transport"] ?? "http")
    const transport: ManagedMcpTransportKind =
      transportRaw === "stdio" || transportRaw === "sse" ? transportRaw : "http"

    const secretRows = this.db
      .prepare(`SELECT secret_kind, secret_key FROM mcp_server_secrets WHERE server_id = ?`)
      .all(id) as Array<{ secret_kind: string; secret_key: string }>
    const secretHeaderKeys = secretRows
      .filter((s) => s.secret_kind === "header")
      .map((s) => s.secret_key)
    const secretEnvKeys = secretRows
      .filter((s) => s.secret_kind === "env")
      .map((s) => s.secret_key)
    const hasVaultToken = secretRows.some((s) => s.secret_kind === "token")

    return {
      id,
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
      hasAccessToken: Number(r["has_access_token"]) !== 0 || hasVaultToken,
      ...(secretHeaderKeys.length > 0 ? { secretHeaderKeys } : {}),
      ...(secretEnvKeys.length > 0 ? { secretEnvKeys } : {}),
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
      const mapped = this.mapServerRow(existing)
      if (
        entry.url &&
        mapped.url?.trim().toLowerCase().replace(/\/+$/, "") === "https://mcp.linear.app/sse"
      ) {
        return this.upsertServer({
          id: mapped.id,
          name: mapped.name,
          displayName: mapped.displayName,
          transport: entry.transport,
          url: entry.url,
          enabled: mapped.enabled,
          catalogId: mapped.catalogId ?? entry.catalogId
        })
      }
      return { server: mapped, revision: this.getRevision() }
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

  /**
   * Separates pure `${ENV_VAR}` references (safe for JSON columns) from literal secrets
   * (sealed into `mcp_server_secrets` — never written in plaintext JSON).
   */
  private splitSafeRefsAndSecrets(
    record: Readonly<Record<string, string>> | undefined
  ): {
    readonly safeRefs: Record<string, string> | undefined
    readonly literalSecrets: Array<readonly [string, string]>
  } {
    if (!record) return { safeRefs: undefined, literalSecrets: [] }
    const safeRefs: Record<string, string> = {}
    const literalSecrets: Array<readonly [string, string]> = []
    for (const [rawKey, rawVal] of Object.entries(record)) {
      const key = rawKey.trim()
      if (!key || typeof rawVal !== "string") continue
      if (isPureEnvReference(rawVal)) {
        safeRefs[key] = rawVal
      } else if (rawVal.length > 0) {
        literalSecrets.push([key, rawVal] as const)
      }
    }
    return {
      safeRefs: Object.keys(safeRefs).length > 0 ? safeRefs : undefined,
      literalSecrets
    }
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
    readonly cipher?: McpSecretCipher | undefined
  }): { readonly server: ManagedMcpServerRecord; readonly revision: number } {
    const cleanName = input.name.trim().replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase()
    if (!cleanName) throw new Error("MCP server name is required.")
    const now = Date.now()
    const existingById = input.id ? this.getServer(input.id) : this.getServerByName(cleanName)
    const id = existingById?.id ?? input.id?.trim() ?? `mcp_${randomUUID().slice(0, 12)}`
    const createdAtMs = existingById?.createdAtMs ?? now
    const enabled = input.enabled ?? existingById?.enabled ?? true
    const oauth = input.oauth ?? existingById?.oauth

    const splitHeaders =
      input.headers !== undefined
        ? this.splitSafeRefsAndSecrets(input.headers)
        : { safeRefs: existingById?.headers, literalSecrets: [] }
    const splitEnv =
      input.env !== undefined
        ? this.splitSafeRefsAndSecrets(input.env)
        : { safeRefs: existingById?.env, literalSecrets: [] }

    let hasAccessToken = input.hasAccessToken ?? existingById?.hasAccessToken ?? false

    for (const [hdrKey, hdrVal] of splitHeaders.literalSecrets) {
      if (hdrKey.toLowerCase() === "authorization" && /^bearer\s+/i.test(hdrVal)) {
        const rawBearer = hdrVal.replace(/^bearer\s+/i, "").trim()
        if (rawBearer) {
          this.setServerSecret({
            serverId: id,
            kind: "token",
            key: "access_token",
            value: rawBearer,
            cipher: input.cipher
          })
          hasAccessToken = true
          continue
        }
      }
      this.setServerSecret({
        serverId: id,
        kind: "header",
        key: hdrKey,
        value: hdrVal,
        cipher: input.cipher
      })
    }

    for (const [envKey, envVal] of splitEnv.literalSecrets) {
      this.setServerSecret({
        serverId: id,
        kind: "env",
        key: envKey,
        value: envVal,
        cipher: input.cipher
      })
    }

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
        splitHeaders.safeRefs ? JSON.stringify(splitHeaders.safeRefs) : null,
        splitEnv.safeRefs ? JSON.stringify(splitEnv.safeRefs) : null,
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

  /**
   * Read-only scan of local agent MCP configs (`~/.claude.json`, `.mcp.json`,
   * `~/.gemini/*`, `~/.cursor/mcp.json`, `.cursor/mcp.json`, `~/.codex/config.toml`),
   * annotated with whether OpenAgents already manages each server.
   */
  discoverImportableMcpServers(
    opts?: DiscoverLocalAgentMcpOptions & {
      readonly includeAlreadyManaged?: boolean | undefined
    }
  ): ReadonlyArray<ImportableMcpServerCandidate> {
    const existingNames = new Set(
      this.listServers().map((s) => s.name.trim().toLowerCase())
    )
    const discovered = discoverLocalAgentMcpServers({
      homeDir: opts?.homeDir ?? this.homeDir,
      workspaceDir: opts?.workspaceDir,
      geminiHome: opts?.geminiHome,
      env: opts?.env
    })
    const annotated = discovered.map((srv) => {
      const normalized = srv.name.trim().replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase()
      return {
        ...srv,
        alreadyManaged: existingNames.has(normalized)
      }
    })
    if (opts?.includeAlreadyManaged === false) {
      return annotated.filter((c) => !c.alreadyManaged)
    }
    return annotated
  }

  /**
   * Imports selected discovered MCP servers into `DesktopMcpAndReviewStore`, keeping
   * plain `${ENV_VAR}` references in config while sealing any user-entered secrets
   * (`enteredValues` / `secrets` / `accessToken`) into `safeStorage` / encrypted Vault
   * — NEVER writing plaintext secrets into SQLite JSON columns!
   */
  importDiscoveredMcpServers(input: {
    readonly servers: ReadonlyArray<ImportDiscoveredMcpServerItem>
    readonly cipher?: McpSecretCipher | undefined
    readonly onStoreExternalSecret?: ((secretKey: string, value: string) => void) | undefined
  }): {
    readonly imported: ReadonlyArray<ManagedMcpServerRecord>
    readonly skipped: ReadonlyArray<{ readonly name: string; readonly reason: string }>
    readonly revision: number
  } {
    const imported: Array<ManagedMcpServerRecord> = []
    const skipped: Array<{ readonly name: string; readonly reason: string }> = []

    const normalizeVarsToSafeMap = (
      raw:
        | ReadonlyArray<DiscoveredMcpVariable>
        | Readonly<Record<string, string>>
        | undefined
    ): Record<string, string> | undefined => {
      if (!raw) return undefined
      const safe: Record<string, string> = {}
      if (Array.isArray(raw)) {
        for (const v of raw) {
          if (v && typeof v.name === "string" && typeof v.value === "string" && !v.sensitive) {
            if (isPureEnvReference(v.value)) {
              safe[v.name.trim()] = v.value
            }
          }
        }
      } else {
        for (const [k, v] of Object.entries(raw)) {
          if (typeof v === "string" && isPureEnvReference(v)) {
            safe[k.trim()] = v
          }
        }
      }
      return Object.keys(safe).length > 0 ? safe : undefined
    }

    for (const item of input.servers) {
      const base = item.server
      const rawName = (item.name ?? base?.name ?? "").trim()
      if (!rawName) {
        skipped.push({ name: "<unnamed>", reason: "missing_name" })
        continue
      }

      const unsupported = item.unsupported ?? base?.unsupported
      const transport = item.transport ?? base?.transport
      if (unsupported === "sse" || transport === "sse") {
        skipped.push({ name: rawName, reason: "unsupported_sse" })
        continue
      }
      if (transport !== "stdio" && transport !== "http") {
        skipped.push({ name: rawName, reason: "unsupported_transport" })
        continue
      }

      const command = item.command ?? base?.command
      const args = item.args ?? base?.args
      const url = item.url ?? base?.url
      const safeHeaders = normalizeVarsToSafeMap(item.headers ?? base?.headers)
      const safeEnv = normalizeVarsToSafeMap(item.env ?? base?.env)
      const enabled = item.enabled ?? (base ? !base.disabled : true)

      const { server } = this.upsertServer({
        name: rawName,
        displayName: item.displayName ?? rawName,
        transport,
        ...(command ? { command } : {}),
        ...(args ? { args } : {}),
        ...(url ? { url } : {}),
        ...(safeHeaders ? { headers: safeHeaders } : {}),
        ...(safeEnv ? { env: safeEnv } : {}),
        enabled,
        ...(item.oauth ? { oauth: item.oauth } : {}),
        cipher: input.cipher
      })

      const entered = {
        ...(item.secrets ?? {}),
        ...(item.enteredValues ?? {})
      }

      let storedBearerToken: string | null = item.accessToken?.trim() || null

      for (const [rawKey, rawSecret] of Object.entries(entered)) {
        const cleanKey = rawKey.replace(/\s+header$/i, "").trim()
        const secretVal = typeof rawSecret === "string" ? rawSecret.trim() : ""
        if (!cleanKey || !secretVal) continue

        if (transport === "http") {
          if (cleanKey.toLowerCase() === "authorization") {
            const strippedBearer = secretVal.replace(/^bearer\s+/i, "").trim()
            if (/^bearer\s+/i.test(secretVal) || !/^(basic|token)\s+/i.test(secretVal)) {
              storedBearerToken = strippedBearer
              continue
            }
          }
          this.setServerSecret({
            serverId: server.id,
            kind: "header",
            key: cleanKey,
            value: secretVal,
            cipher: input.cipher
          })
          input.onStoreExternalSecret?.(`mcp.header.${server.id}.${cleanKey}`, secretVal)
        } else {
          this.setServerSecret({
            serverId: server.id,
            kind: "env",
            key: cleanKey,
            value: secretVal,
            cipher: input.cipher
          })
          input.onStoreExternalSecret?.(`mcp.env.${server.id}.${cleanKey}`, secretVal)
        }
      }

      if (storedBearerToken) {
        this.setServerSecret({
          serverId: server.id,
          kind: "token",
          key: "access_token",
          value: storedBearerToken,
          cipher: input.cipher
        })
        input.onStoreExternalSecret?.(`mcp.oauth.${server.id}`, storedBearerToken)
        this.upsertServer({
          id: server.id,
          name: server.name,
          transport: server.transport,
          hasAccessToken: true,
          cipher: input.cipher
        })
      }

      imported.push(this.getServer(server.id) ?? server)
    }

    return {
      imported,
      skipped,
      revision: this.getRevision()
    }
  }

  removeServer(serverId: string): { readonly ok: boolean; readonly revision: number } {
    const clean = serverId.trim()
    this.db.prepare(`DELETE FROM mcp_server_secrets WHERE server_id = ?`).run(clean)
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

  private sealRowField(table: string, id: string, plain: string): string {
    if (!this.localKey) return plain
    return sealLocalField(this.localKey, `mcp-and-reviews.sqlite\0${table}\0${id}`, plain)
  }

  private openRowField(table: string, id: string, stored: string): string {
    if (!isLocalEncryptedField(stored)) return stored
    if (!this.localKey) {
      throw new Error(`Encrypted mcp-and-reviews.sqlite column in ${table} requires localKey`)
    }
    return openLocalField(this.localKey, `mcp-and-reviews.sqlite\0${table}\0${id}`, stored)
  }

  upsertExternalSession(input: {
    readonly id?: string | undefined
    readonly harness: string
    readonly externalSessionId?: string | null | undefined
    readonly workspacePath: string
    readonly title: string
    readonly status: string
    readonly model?: string | null | undefined
    readonly targetBranch?: string | null | undefined
  }): ExternalSessionRecord {
    const id = input.id?.trim() || `ext_${randomUUID().slice(0, 12)}`
    const now = Date.now()
    const existing = this.db
      .prepare(`SELECT created_at_ms FROM external_sessions WHERE id = ?`)
      .get(id) as { created_at_ms?: number } | undefined
    const createdAtMs = existing?.created_at_ms ?? now
    const externalSessionId = input.externalSessionId?.trim() || null
    const workspacePath = input.workspacePath.trim()
    const title = input.title.trim() || "External session"
    const model = input.model?.trim() || null
    const targetBranch = input.targetBranch?.trim() || null
    this.db
      .prepare(
        `INSERT INTO external_sessions (
          id, harness, external_session_id, workspace_path, title, status, model, target_branch, created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          harness = excluded.harness,
          external_session_id = excluded.external_session_id,
          workspace_path = excluded.workspace_path,
          title = excluded.title,
          status = excluded.status,
          model = excluded.model,
          target_branch = excluded.target_branch,
          updated_at_ms = excluded.updated_at_ms`
      )
      .run(
        id,
        input.harness.trim(),
        externalSessionId !== null
          ? this.sealRowField("external_sessions", id, externalSessionId)
          : null,
        this.sealRowField("external_sessions", id, workspacePath),
        this.sealRowField("external_sessions", id, title),
        input.status.trim(),
        model,
        targetBranch !== null ? this.sealRowField("external_sessions", id, targetBranch) : null,
        createdAtMs,
        now
      )
    return {
      id,
      harness: input.harness.trim(),
      externalSessionId,
      workspacePath,
      title,
      status: input.status.trim(),
      model,
      targetBranch,
      createdAtMs,
      updatedAtMs: now
    }
  }

  listExternalSessions(): ReadonlyArray<ExternalSessionRecord> {
    const rows = this.db
      .prepare(`SELECT * FROM external_sessions ORDER BY updated_at_ms DESC`)
      .all() as Array<Record<string, unknown>>
    const migrateStmt = this.db.prepare(
      `UPDATE external_sessions
          SET external_session_id = ?, workspace_path = ?, title = ?, target_branch = ?
        WHERE id = ?`
    )
    return rows.map((r) => {
      const id = String(r["id"])
      const rawExtId = typeof r["external_session_id"] === "string" ? r["external_session_id"] : null
      const rawWsPath = String(r["workspace_path"])
      const rawTitle = String(r["title"])
      const rawBranch = typeof r["target_branch"] === "string" ? r["target_branch"] : null
      const externalSessionId =
        rawExtId !== null ? this.openRowField("external_sessions", id, rawExtId) : null
      const workspacePath = this.openRowField("external_sessions", id, rawWsPath)
      const title = this.openRowField("external_sessions", id, rawTitle)
      const targetBranch =
        rawBranch !== null ? this.openRowField("external_sessions", id, rawBranch) : null
      if (
        this.localKey &&
        ((rawExtId !== null && !isLocalEncryptedField(rawExtId)) ||
          !isLocalEncryptedField(rawWsPath) ||
          !isLocalEncryptedField(rawTitle) ||
          (rawBranch !== null && !isLocalEncryptedField(rawBranch)))
      ) {
        migrateStmt.run(
          externalSessionId !== null
            ? this.sealRowField("external_sessions", id, externalSessionId)
            : null,
          this.sealRowField("external_sessions", id, workspacePath),
          this.sealRowField("external_sessions", id, title),
          targetBranch !== null ? this.sealRowField("external_sessions", id, targetBranch) : null,
          id
        )
      }
      return {
        id,
        harness: String(r["harness"]),
        externalSessionId,
        workspacePath,
        title,
        status: String(r["status"]),
        model: typeof r["model"] === "string" ? r["model"] : null,
        targetBranch,
        createdAtMs: Number(r["created_at_ms"]),
        updatedAtMs: Number(r["updated_at_ms"])
      }
    })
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
    const cleanFilePath = input.filePath.trim()
    const cleanBody = input.body.trim()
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
        this.sealRowField("diff_comments", id, cleanFilePath),
        Math.max(1, Math.floor(input.line)),
        side,
        this.sealRowField("diff_comments", id, cleanBody),
        author,
        this.sealRowField("diff_comments", id, authorName),
        input.prNumber ?? null,
        createdAtMs
      )
    return {
      id,
      repoRoot: repoKey,
      workspaceId: wsId,
      filePath: cleanFilePath,
      line: Math.max(1, Math.floor(input.line)),
      side,
      body: cleanBody,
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
    const migrateStmt = this.db.prepare(
      `UPDATE diff_comments SET file_path = ?, body = ?, author_name = ? WHERE id = ?`
    )
    return rows.map((r) => {
      const id = String(r["id"])
      const rawFilePath = String(r["file_path"])
      const rawBody = String(r["body"])
      const rawAuthorName = String(r["author_name"])
      const filePath = this.openRowField("diff_comments", id, rawFilePath)
      const body = this.openRowField("diff_comments", id, rawBody)
      const authorName = this.openRowField("diff_comments", id, rawAuthorName)
      if (
        this.localKey &&
        (!isLocalEncryptedField(rawFilePath) ||
          !isLocalEncryptedField(rawBody) ||
          !isLocalEncryptedField(rawAuthorName))
      ) {
        migrateStmt.run(
          this.sealRowField("diff_comments", id, filePath),
          this.sealRowField("diff_comments", id, body),
          this.sealRowField("diff_comments", id, authorName),
          id
        )
      }
      return {
        id,
        repoRoot: String(r["repo_root"]),
        workspaceId: String(r["workspace_id"]),
        filePath,
        line: Number(r["line"]),
        side: r["side"] === "LEFT" ? "LEFT" : "RIGHT",
        body,
        author: r["author"] === "user" || r["author"] === "github" ? r["author"] : "agent",
        authorName,
        resolved: Number(r["resolved"]) !== 0,
        ...(typeof r["pr_number"] === "number" ? { prNumber: r["pr_number"] } : {}),
        createdAtMs: Number(r["created_at_ms"])
      }
    })
  }

  resolveDiffComment(commentId: string, resolved = true): boolean {
    const res = this.db
      .prepare(`UPDATE diff_comments SET resolved = ? WHERE id = ?`)
      .run(resolved ? 1 : 0, commentId.trim())
    return res.changes > 0
  }

  close(): void {
    this.closed = true
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);")
    } catch (err) { recordNonFatalError("desktopMcpStore", err) }
    try {
      this.db.close()
    } catch (err) { recordNonFatalError("desktopMcpStore", err) }
  }
}

export { DesktopMcpAndReviewStore as DesktopMcpStore }
