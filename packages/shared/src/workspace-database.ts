/**
 * Self-Serve Workspace SQL Databases (`openagents.database.*`, #14471).
 *
 * Mirrors `#authority` `runtime/cloud/workspace-database-policy.coax`
 * (`112/112` mutants killed, `0` survived).
 */
import { Schema } from "effect"

export const DB_MAX_SQL_BYTES = 65_536
export const DB_MAX_QUERY_ROWS = 5_000
export const DB_MAX_RESPONSE_BYTES = 1_048_576
export const DB_MAX_EXECUTE_STMTS = 100
export const DB_MAX_MIGRATE_STMTS = 50

export type SqlStatementKind = "forbidden" | "read" | "dml" | "ddl"

/**
 * Mirrors `db_slug_valid` in `runtime/cloud/workspace-database-policy.coax`.
 */
export const isValidDatabaseSlug = (slug: string): boolean =>
  slug.length >= 2 && slug.length <= 63 && /^[a-z][a-z0-9_-]*$/.test(slug)

/**
 * Mirrors `db_classify_keyword` in `runtime/cloud/workspace-database-policy.coax`.
 */
export const classifySqlKeyword = (kw: string): SqlStatementKind => {
  const lower = kw.toLowerCase()
  if (lower === "select" || lower === "explain") return "read"
  if (lower === "insert" || lower === "update" || lower === "delete" || lower === "replace") {
    return "dml"
  }
  if (lower === "create" || lower === "alter" || lower === "drop") return "ddl"
  return "forbidden"
}

/**
 * Mirrors `db_classify_cte_body` in `runtime/cloud/workspace-database-policy.coax`.
 */
export const classifyCteBody = (params: {
  readonly hasDml: boolean
  readonly hasDdl: boolean
  readonly hasForbidden: boolean
  readonly hasSelect: boolean
}): SqlStatementKind => {
  if (params.hasForbidden || params.hasDdl) return "forbidden"
  if (params.hasDml) return "dml"
  if (params.hasSelect) return "read"
  return "forbidden"
}

const FORBIDDEN_SQL_WORDS = new Set([
  "attach",
  "detach",
  "pragma",
  "vacuum",
  "begin",
  "commit",
  "end",
  "rollback",
  "savepoint",
  "release",
  "reindex",
  "analyze",
  "load_extension",
  "fts3_tokenizer"
])

export interface ParsedSqlStatement {
  readonly sql: string
  readonly words: ReadonlyArray<string>
  readonly referencesInternalMeta: boolean
}

/**
 * Strips `--` and `/* ... * /` comments while preserving single/double/backtick-quoted
 * literals, splits top-level `;` statements, and extracts normalized unquoted SQL words.
 */
export const parseAndSplitSqlStatements = (
  rawSql: string
): { readonly ok: true; readonly statements: ReadonlyArray<ParsedSqlStatement> } | { readonly ok: false; readonly reason: string } => {
  const stmts: Array<ParsedSqlStatement> = []
  let current = ""
  let words: Array<string> = []
  let wordBuf = ""
  let referencesInternalMeta = false

  const flushWord = () => {
    if (wordBuf.length > 0) {
      const lower = wordBuf.toLowerCase()
      words.push(lower)
      if (lower === "_oa_migrations" || lower.startsWith("sqlite_")) {
        referencesInternalMeta = true
      }
      wordBuf = ""
    }
  }

  const flushStmt = () => {
    flushWord()
    const trimmed = current.trim()
    if (trimmed.length > 0) {
      stmts.push({ sql: trimmed, words, referencesInternalMeta })
    }
    current = ""
    words = []
    referencesInternalMeta = false
  }

  let i = 0
  const n = rawSql.length
  while (i < n) {
    const ch = rawSql[i]!
    const next = i + 1 < n ? rawSql[i + 1]! : ""

    // Line comment `-- ... \n`
    if (ch === "-" && next === "-") {
      flushWord()
      current += " "
      i += 2
      while (i < n && rawSql[i] !== "\n") i += 1
      continue
    }

    // Block comment `/* ... */`
    if (ch === "/" && next === "*") {
      flushWord()
      current += " "
      i += 2
      let closed = false
      while (i < n) {
        if (rawSql[i] === "*" && i + 1 < n && rawSql[i + 1] === "/") {
          i += 2
          closed = true
          break
        }
        i += 1
      }
      if (!closed) return { ok: false, reason: "Unterminated /* ... */ SQL block comment." }
      continue
    }

    // Quoted literal or identifier ('...', "...", `...`)
    if (ch === "'" || ch === '"' || ch === "`") {
      flushWord()
      const quote = ch
      current += ch
      i += 1
      let closed = false
      let inner = ""
      while (i < n) {
        const qc = rawSql[i]!
        current += qc
        if (qc === quote) {
          if (i + 1 < n && rawSql[i + 1] === quote) {
            current += rawSql[i + 1]!
            inner += quote
            i += 2
            continue
          }
          i += 1
          closed = true
          break
        }
        inner += qc
        i += 1
      }
      if (!closed) return { ok: false, reason: `Unterminated ${quote}...${quote} SQL literal.` }
      if (quote !== "'") {
        const lowIdent = inner.trim().toLowerCase()
        if (lowIdent === "_oa_migrations" || lowIdent.startsWith("sqlite_")) {
          referencesInternalMeta = true
        }
      }
      continue
    }

    if (ch === ";") {
      flushStmt()
      i += 1
      continue
    }

    current += ch
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9") || ch === "_") {
      wordBuf += ch
    } else {
      flushWord()
    }
    i += 1
  }

  flushStmt()
  return { ok: true, statements: stmts }
}

export const classifyParsedSqlStatement = (stmt: ParsedSqlStatement): SqlStatementKind => {
  if (stmt.words.length === 0) return "forbidden"
  for (const w of stmt.words) {
    if (FORBIDDEN_SQL_WORDS.has(w)) return "forbidden"
  }
  const first = stmt.words[0]!
  if (first === "with") {
    let hasDml = false
    let hasDdl = false
    let hasForbidden = stmt.referencesInternalMeta
    let hasSelect = false
    for (let idx = 1; idx < stmt.words.length; idx += 1) {
      const w = stmt.words[idx]!
      if (w === "recursive") continue
      const k = classifySqlKeyword(w)
      if (k === "dml") hasDml = true
      else if (k === "ddl") hasDdl = true
      else if (w === "select") hasSelect = true
      else if (FORBIDDEN_SQL_WORDS.has(w)) hasForbidden = true
    }
    return classifyCteBody({ hasDml, hasDdl, hasForbidden, hasSelect })
  }

  const base = classifySqlKeyword(first)
  if (base === "forbidden") return "forbidden"
  if (base === "read") {
    for (let idx = 1; idx < stmt.words.length; idx += 1) {
      const k = classifySqlKeyword(stmt.words[idx]!)
      if (k === "dml" || k === "ddl") return "forbidden"
    }
    return "read"
  }
  if (stmt.referencesInternalMeta) return "forbidden"
  if (base === "ddl") {
    const second = stmt.words[1] ?? ""
    const third = stmt.words[2] ?? ""
    const allowedTarget =
      second === "table" ||
      second === "index" ||
      second === "view" ||
      (second === "unique" && third === "index")
    if (!allowedTarget) return "forbidden"
  }
  return base
}

export const admitDatabaseQuery = (params: {
  readonly sqlBytes: number
  readonly stmtCount: number
  readonly stmtKind: SqlStatementKind
  readonly maxRows: number
}): boolean =>
  Number.isInteger(params.sqlBytes) &&
  params.sqlBytes >= 1 &&
  params.sqlBytes <= DB_MAX_SQL_BYTES &&
  params.stmtCount === 1 &&
  params.stmtKind === "read" &&
  Number.isInteger(params.maxRows) &&
  params.maxRows >= 1 &&
  params.maxRows <= DB_MAX_QUERY_ROWS

export const admitDatabaseExecute = (params: {
  readonly sqlBytes: number
  readonly stmtCount: number
  readonly allDml: boolean
  readonly anyForbiddenOrDdl: boolean
}): boolean =>
  Number.isInteger(params.sqlBytes) &&
  params.sqlBytes >= 1 &&
  params.sqlBytes <= DB_MAX_SQL_BYTES &&
  params.stmtCount >= 1 &&
  params.stmtCount <= DB_MAX_EXECUTE_STMTS &&
  params.allDml &&
  !params.anyForbiddenOrDdl

export const admitDatabaseMigrate = (params: {
  readonly sqlBytes: number
  readonly stmtCount: number
  readonly allDdlOrDml: boolean
  readonly anyForbidden: boolean
  readonly expectedVersion: number
  readonly currentVersion: number
}): "ok" | "invalid" | "conflict" => {
  if (
    !Number.isInteger(params.sqlBytes) ||
    params.sqlBytes < 1 ||
    params.sqlBytes > DB_MAX_SQL_BYTES ||
    params.stmtCount < 1 ||
    params.stmtCount > DB_MAX_MIGRATE_STMTS ||
    !params.allDdlOrDml ||
    params.anyForbidden ||
    !Number.isInteger(params.expectedVersion) ||
    params.expectedVersion < 0 ||
    !Number.isInteger(params.currentVersion) ||
    params.currentVersion < 0
  ) {
    return "invalid"
  }
  if (params.expectedVersion !== params.currentVersion) return "conflict"
  return "ok"
}

export const WorkspaceDatabaseRecordSchema = Schema.Struct({
  database_id: Schema.String,
  slug: Schema.String,
  scope: Schema.Literals(["account", "team", "project"]),
  scope_id: Schema.String,
  description: Schema.String,
  engine: Schema.Literals(["sqlite_wal", "postgres_hosted"]),
  schema_version: Schema.Number,
  created_at_ms: Schema.Number,
  updated_at_ms: Schema.Number
})
export type WorkspaceDatabaseRecord = typeof WorkspaceDatabaseRecordSchema.Type
