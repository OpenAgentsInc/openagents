/**
 * Client-Safe Isomorphic `Effect.Schema` Validation & Regex-Free Wildcard Matchers
 * (`@openagentsinc/effuse`, `0` `node:*` imports, `0` server imports).
 */
import { Result, Schema, SchemaIssue } from "effect"

/**
 * Matches a single path/field segment against a `*` wildcard pattern using an
 * iterative two-pointer scan — ZERO dynamic `new RegExp` allocations (100% ReDoS-immune).
 */
export function matchSingleSegmentWildcard(text: string, pattern: string): boolean {
  if (pattern === "*") return text.length > 0
  let ti = 0
  let pi = 0
  let starIdx = -1
  let matchIdx = 0
  while (ti < text.length) {
    if (pi < pattern.length && pattern[pi] === text[ti]) {
      ti += 1
      pi += 1
    } else if (pi < pattern.length && pattern[pi] === "*") {
      starIdx = pi
      matchIdx = ti
      pi += 1
    } else if (starIdx !== -1) {
      pi = starIdx + 1
      matchIdx += 1
      ti = matchIdx
    } else {
      return false
    }
  }
  while (pi < pattern.length && pattern[pi] === "*") {
    pi += 1
  }
  return pi === pattern.length
}

/**
 * Matches a dot-separated field path (`credentials.secret`, `users.0.password`)
 * against a wildcard exception pattern (`password`, `*_secret`, `credentials.*`, `*.raw_token`)
 * with ZERO dynamic `RegExp` construction.
 */
export function matchesWildcardFieldPattern(fieldPath: string, rawPattern: string): boolean {
  const pattern = rawPattern.trim()
  if (pattern.length === 0 || pattern.length > 256) return false
  const fSegs = fieldPath.split(".").filter((s) => s.length > 0)
  const pSegs = pattern.split(".").filter((s) => s.length > 0)
  if (fSegs.length === 0 || pSegs.length === 0 || pSegs.length > 32) return false

  if (pSegs.length === 1) {
    const singlePat = pSegs[0] ?? ""
    if (fSegs.length === 1 && matchSingleSegmentWildcard(fSegs[0] ?? "", singlePat)) {
      return true
    }
    const leaf = fSegs[fSegs.length - 1] ?? ""
    return matchSingleSegmentWildcard(leaf, singlePat)
  }

  if (pSegs[pSegs.length - 1] === "*" && fSegs.length >= pSegs.length) {
    let prefixOk = true
    for (let i = 0; i < pSegs.length - 1; i++) {
      if (!matchSingleSegmentWildcard(fSegs[i] ?? "", pSegs[i] ?? "")) {
        prefixOk = false
        break
      }
    }
    if (prefixOk) return true
  }

  if (fSegs.length !== pSegs.length) return false
  for (let i = 0; i < pSegs.length; i++) {
    if (!matchSingleSegmentWildcard(fSegs[i] ?? "", pSegs[i] ?? "")) {
      return false
    }
  }
  return true
}

/**
 * Pure deterministic segment/wildcard matcher for `Precognition-Validate-Only` patterns
 * (`users.*.email`, `tags.*`, `slug`). Uses ZERO regular expressions!
 */
export function matchesPrecognitionPattern(fieldPath: string, rawPattern: string): boolean {
  const pattern = rawPattern.trim()
  if (pattern.length === 0 || pattern.length > 256) return false
  if (pattern === "*") return true

  const fieldSegs = fieldPath.split(".").filter((s) => s.length > 0)
  const patSegs = pattern.split(".").filter((s) => s.length > 0)
  if (fieldSegs.length === 0 || patSegs.length === 0 || patSegs.length > 32) {
    return false
  }

  if (fieldSegs.length === patSegs.length) {
    for (let i = 0; i < patSegs.length; i++) {
      if (!matchSingleSegmentWildcard(fieldSegs[i] ?? "", patSegs[i] ?? "")) {
        return false
      }
    }
    return true
  }

  if (fieldSegs.length > patSegs.length) {
    for (let i = 0; i < patSegs.length; i++) {
      if (!matchSingleSegmentWildcard(fieldSegs[i] ?? "", patSegs[i] ?? "")) {
        return false
      }
    }
    return true
  }

  return false
}

export function parsePrecognitionValidateOnly(
  headerValue: string | undefined
): ReadonlyArray<string> {
  if (!headerValue) return []
  const out: Array<string> = []
  const parts = headerValue.split(",")
  const limit = Math.min(parts.length, 64)
  for (let i = 0; i < limit; i++) {
    const trimmed = (parts[i] ?? "").trim()
    if (trimmed.length > 0 && trimmed.length <= 256) {
      out.push(trimmed)
    }
  }
  return out
}

export function filterFieldErrorsByPatterns(
  errors: Readonly<Record<string, ReadonlyArray<string>>>,
  onlyPatterns: ReadonlyArray<string>
): Record<string, ReadonlyArray<string>> {
  if (onlyPatterns.length === 0) {
    const copy: Record<string, ReadonlyArray<string>> = {}
    for (const [k, v] of Object.entries(errors)) {
      copy[k] = v
    }
    return copy
  }
  const filtered: Record<string, ReadonlyArray<string>> = {}
  for (const [fieldPath, messages] of Object.entries(errors)) {
    if (onlyPatterns.some((pat) => matchesPrecognitionPattern(fieldPath, pat))) {
      filtered[fieldPath] = messages
    }
  }
  return filtered
}

export function summarizeValidationErrors(
  errors: Readonly<Record<string, ReadonlyArray<string>>>
): string {
  const allMessages: Array<string> = []
  for (const msgs of Object.values(errors)) {
    for (const m of msgs) {
      allMessages.push(m)
    }
  }
  const first = allMessages[0] ?? "The given data was invalid."
  if (allMessages.length <= 1) {
    return first
  }
  const extraCount = allMessages.length - 1
  return `${first} (and ${extraCount} more error${extraCount === 1 ? "" : "s"})`
}

export function formatSchemaIssueToFieldMap(
  issue: SchemaIssue.Issue
): Record<string, ReadonlyArray<string>> {
  const formatted = SchemaIssue.makeFormatterStandardSchemaV1()(issue)
  const grouped = new Map<string, Array<string>>()

  for (const item of formatted.issues) {
    const pathSegments: Array<string> = []
    for (const seg of item.path ?? []) {
      if (typeof seg === "object" && seg !== null && "key" in seg) {
        pathSegments.push(String(seg.key))
      } else {
        pathSegments.push(String(seg))
      }
    }
    const key = pathSegments.length > 0 ? pathSegments.join(".") : "_root"
    const existing = grouped.get(key)
    if (existing) {
      if (!existing.includes(item.message)) {
        existing.push(item.message)
      }
    } else {
      grouped.set(key, [item.message])
    }
  }

  const out: Record<string, ReadonlyArray<string>> = {}
  for (const [k, msgs] of grouped.entries()) {
    out[k] = msgs
  }
  return out
}

export type ClientValidationResult<T> =
  | {
      readonly ok: true
      readonly value: T
      readonly errors: Readonly<Record<string, ReadonlyArray<string>>>
    }
  | {
      readonly ok: false
      readonly message: string
      readonly errors: Readonly<Record<string, ReadonlyArray<string>>>
    }

/**
 * Pure synchronous isomorphic client form validator backed by the exact same `Effect.Schema`
 * used on the server (`0` server I/O dependencies).
 */
export function validateSchemaClient<S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  payload: unknown,
  options?: { readonly onlyFields?: ReadonlyArray<string> | undefined }
): ClientValidationResult<S["Type"]> {
  const res = Schema.decodeUnknownResult(schema)(payload, { errors: "all" })
  if (Result.isSuccess(res)) {
    return { ok: true, value: res.success, errors: {} }
  }
  const allErrors = formatSchemaIssueToFieldMap(res.failure.issue)
  const scopedErrors =
    options?.onlyFields && options.onlyFields.length > 0
      ? filterFieldErrorsByPatterns(allErrors, options.onlyFields)
      : allErrors
  return {
    ok: false,
    message: summarizeValidationErrors(scopedErrors),
    errors: scopedErrors
  }
}
