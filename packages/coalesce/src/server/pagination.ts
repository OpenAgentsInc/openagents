/**
 * Composite Row-Value `cursorPaginate` & Offset Pagination (`#15086`).
 *
 * Compiles composite tuple comparisons (`(created_at, id) < (?, ?)` / `> (?, ?)`)
 * backed by HMAC-SHA256 authenticated base64url cursor tokens bound to the sort signature.
 */
import { createHmac, timingSafeEqual } from "node:crypto"
import { Schema } from "effect"

export interface SortColumnSpec {
  readonly column: string
  readonly direction: "asc" | "desc"
}

export interface CursorPaginateOptions {
  readonly limit: number
  readonly cursor?: string | undefined
  readonly sort?: ReadonlyArray<SortColumnSpec> | undefined
  readonly secretKey?: string | undefined
}

export interface CursorPageMeta {
  readonly perPage: number
  readonly nextCursor: string | null
  readonly prevCursor: string | null
  readonly hasMore: boolean
}

export interface CursorPage<T> {
  readonly data: ReadonlyArray<T>
  readonly meta: CursorPageMeta
}

export interface OffsetPaginateOptions {
  readonly page: number
  readonly perPage: number
}

export interface OffsetPageMeta {
  readonly page: number
  readonly perPage: number
  readonly total: number
  readonly lastPage: number
  readonly hasMore: boolean
}

export interface OffsetPage<T> {
  readonly data: ReadonlyArray<T>
  readonly meta: OffsetPageMeta
}

export interface SimplePageMeta {
  readonly page: number
  readonly perPage: number
  readonly hasMore: boolean
}

export interface SimplePage<T> {
  readonly data: ReadonlyArray<T>
  readonly meta: SimplePageMeta
}

export class CursorPaginationError extends Schema.TaggedError<CursorPaginationError>()(
  "CursorPaginationError",
  {
    code: Schema.Literals(["invalid_cursor", "tampered_cursor", "sort_mismatch"]),
    status: Schema.Number,
    message: Schema.String
  }
) {}

interface CursorTokenPayloadV1 {
  readonly v: 1
  readonly sig: string
  readonly dir: "next" | "prev"
  readonly vals: ReadonlyArray<string | number | boolean | null>
}

const DEFAULT_CURSOR_SECRET = "coalesce-cursor-hmac-v1-default-key"

export function buildSortSignature(sort: ReadonlyArray<SortColumnSpec>): string {
  return sort.map((s) => `${s.column}:${s.direction}`).join(",")
}

function signCursorBody(bodyB64: string, secretKey: string): string {
  return createHmac("sha256", secretKey).update(bodyB64, "utf8").digest("base64url")
}

export function encodeCursorToken(params: {
  readonly sort: ReadonlyArray<SortColumnSpec>
  readonly values: ReadonlyArray<string | number | boolean | null>
  readonly direction?: "next" | "prev" | undefined
  readonly secretKey?: string | undefined
}): string {
  const payload: CursorTokenPayloadV1 = {
    v: 1,
    sig: buildSortSignature(params.sort),
    dir: params.direction ?? "next",
    vals: params.values
  }
  const bodyB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")
  const macB64 = signCursorBody(bodyB64, params.secretKey ?? DEFAULT_CURSOR_SECRET)
  return `${bodyB64}.${macB64}`
}

export function decodeCursorToken(
  token: string,
  expectedSort: ReadonlyArray<SortColumnSpec>,
  secretKey?: string | undefined
): CursorTokenPayloadV1 {
  const dotIdx = token.indexOf(".")
  if (dotIdx <= 0 || dotIdx === token.length - 1 || token.indexOf(".", dotIdx + 1) !== -1) {
    throw new CursorPaginationError({
      code: "invalid_cursor",
      status: 422,
      message: "Malformed pagination cursor format."
    })
  }
  const bodyB64 = token.slice(0, dotIdx)
  const macB64 = token.slice(dotIdx + 1)
  const expectedMac = signCursorBody(bodyB64, secretKey ?? DEFAULT_CURSOR_SECRET)

  const gotBuf = Buffer.from(macB64, "utf8")
  const wantBuf = Buffer.from(expectedMac, "utf8")
  if (gotBuf.length !== wantBuf.length || !timingSafeEqual(gotBuf, wantBuf)) {
    throw new CursorPaginationError({
      code: "tampered_cursor",
      status: 422,
      message: "Pagination cursor HMAC verification failed."
    })
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(bodyB64, "base64url").toString("utf8"))
  } catch {
    throw new CursorPaginationError({
      code: "invalid_cursor",
      status: 422,
      message: "Pagination cursor JSON payload could not be decoded."
    })
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as { readonly v?: unknown }).v !== 1 ||
    !Array.isArray((parsed as { readonly vals?: unknown }).vals)
  ) {
    throw new CursorPaginationError({
      code: "invalid_cursor",
      status: 422,
      message: "Unsupported pagination cursor envelope version."
    })
  }

  const envelope = parsed as CursorTokenPayloadV1
  const expectedSig = buildSortSignature(expectedSort)
  if (envelope.sig !== expectedSig || envelope.vals.length !== expectedSort.length) {
    throw new CursorPaginationError({
      code: "sort_mismatch",
      status: 422,
      message: `Pagination cursor sort signature mismatch (expected "${expectedSig}").`
    })
  }

  return envelope
}

/**
 * Compiles a composite row-value comparison predicate `(col1, col2) < (?, ?)` / `> (?, ?)`
 * when all sort directions match, or exact lexicographic expansion when mixed.
 */
export function compileCompositeCursorPredicate(params: {
  readonly qualifiedColumns: ReadonlyArray<string>
  readonly directions: ReadonlyArray<"asc" | "desc">
  readonly cursorValues: ReadonlyArray<unknown>
}): { readonly sql: string; readonly bindings: ReadonlyArray<unknown> } {
  const { qualifiedColumns, directions, cursorValues } = params
  const allDesc = directions.every((d) => d === "desc")
  const allAsc = directions.every((d) => d === "asc")

  if (allDesc || allAsc) {
    const op = allDesc ? "<" : ">"
    if (qualifiedColumns.length === 1) {
      return {
        sql: `${qualifiedColumns[0]} ${op} ?`,
        bindings: [cursorValues[0]]
      }
    }
    const lhs = `(${qualifiedColumns.join(", ")})`
    const rhs = `(${qualifiedColumns.map(() => "?").join(", ")})`
    return {
      sql: `${lhs} ${op} ${rhs}`,
      bindings: [...cursorValues]
    }
  }

  // Mixed sort directions fallback: `(c0 < ? OR (c0 = ? AND c1 > ?))`
  const clauses: Array<string> = []
  const bindings: Array<unknown> = []
  for (let i = 0; i < qualifiedColumns.length; i++) {
    const eqPrefix: Array<string> = []
    for (let j = 0; j < i; j++) {
      eqPrefix.push(`${qualifiedColumns[j]} = ?`)
      bindings.push(cursorValues[j])
    }
    const cmpOp = directions[i] === "desc" ? "<" : ">"
    eqPrefix.push(`${qualifiedColumns[i]} ${cmpOp} ?`)
    bindings.push(cursorValues[i])
    clauses.push(`(${eqPrefix.join(" AND ")})`)
  }
  return {
    sql: `(${clauses.join(" OR ")})`,
    bindings
  }
}
