/**
 * Pure, zero-dependency deterministic path-scope policy evaluator for autonomous
 * project guardrails (`allowedPathGlobs` / `forbiddenPathGlobs`).
 *
 * Runs identically in browser bundles, SSR, Vercel serverless functions, Confect,
 * and Vitest with zero Node-only imports.
 */

export type PathScopeViolationReason =
  | "forbidden_glob"
  | "outside_allowed_globs"
  | "invalid_path"

export interface PathScopeViolation {
  readonly file: string
  readonly reason: PathScopeViolationReason
  readonly matchedGlob?: string | undefined
}

export interface PathScopePolicy {
  readonly allowedPathGlobs?: ReadonlyArray<string> | undefined
  readonly forbiddenPathGlobs?: ReadonlyArray<string> | undefined
}

export interface PathScopeEvaluationResult {
  readonly ok: boolean
  readonly violations: ReadonlyArray<PathScopeViolation>
  readonly summary: string
}

/**
 * Normalizes a repository-relative POSIX path:
 * - Rejects NUL bytes, CR/LF, backslashes, leading `/`, empty paths, and `..` traversal segments.
 * - Strips leading `./` prefixes and redundant `.` or empty internal segments.
 * - Preserves dotfiles and dot-directories (e.g. `.github/workflows/ci.yml`, `psionic/.env`).
 */
export const normalizeRepoRelativePath = (raw: string): string | null => {
  if (typeof raw !== "string") return null
  if (
    raw.includes("\0") ||
    raw.includes("\\") ||
    raw.includes("\r") ||
    raw.includes("\n")
  ) {
    return null
  }

  let candidate = raw.trim()
  if (candidate.length === 0) return null
  if (candidate.startsWith("/")) return null

  while (candidate.startsWith("./")) {
    candidate = candidate.slice(2)
  }
  if (candidate.length === 0 || candidate === ".") return null
  if (candidate.startsWith("/")) return null

  const rawSegments = candidate.split("/")
  const normalizedSegments: Array<string> = []
  for (const segment of rawSegments) {
    if (segment === "..") return null
    if (segment.length === 0 || segment === ".") continue
    normalizedSegments.push(segment)
  }

  if (normalizedSegments.length === 0) return null
  return normalizedSegments.join("/")
}

const normalizeGlobSegments = (rawGlob: string): ReadonlyArray<string> | null => {
  if (typeof rawGlob !== "string") return null
  if (
    rawGlob.includes("\0") ||
    rawGlob.includes("\\") ||
    rawGlob.includes("\r") ||
    rawGlob.includes("\n")
  ) {
    return null
  }

  let candidate = rawGlob.trim()
  if (candidate.length === 0) return null
  if (candidate.startsWith("/")) return null

  while (candidate.startsWith("./")) {
    candidate = candidate.slice(2)
  }
  if (candidate.length === 0 || candidate === ".") return null
  if (candidate.startsWith("/")) return null

  const rawSegments = candidate.split("/")
  const segments: Array<string> = []
  for (const segment of rawSegments) {
    if (segment === "..") return null
    if (segment.length === 0 || segment === ".") continue
    // Collapse redundant consecutive `**` segments to avoid extra work.
    if (segment === "**" && segments[segments.length - 1] === "**") continue
    segments.push(segment)
  }

  return segments.length > 0 ? segments : null
}

/**
 * Matches a single POSIX path segment (containing no `/`) against a glob segment
 * supporting `*` (0+ chars) and `?` (exactly 1 char) in O(N*M) time without regex
 * backtracking risk.
 */
const matchSegmentWildcard = (value: string, pattern: string): boolean => {
  let vi = 0
  let pi = 0
  let starIdx = -1
  let matchIdx = 0

  while (vi < value.length) {
    const pChar = pattern[pi]
    if (pi < pattern.length && (pChar === "?" || pChar === value[vi])) {
      vi += 1
      pi += 1
    } else if (pi < pattern.length && pChar === "*") {
      starIdx = pi
      matchIdx = vi
      pi += 1
    } else if (starIdx !== -1) {
      pi = starIdx + 1
      matchIdx += 1
      vi = matchIdx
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
 * Matches a repository-relative file path against a POSIX path glob supporting
 * `*`, `**`, `?`, and exact paths (dotfiles included).
 */
export const matchPathGlob = (filePath: string, glob: string): boolean => {
  const normalizedPath = normalizeRepoRelativePath(filePath)
  if (normalizedPath === null) return false

  const globSegments = normalizeGlobSegments(glob)
  if (globSegments === null) return false

  const pathSegments = normalizedPath.split("/")
  const pLen = pathSegments.length
  const gLen = globSegments.length

  // Memoized segment-level DP: 0 = unvisited, 1 = false, 2 = true
  const stride = gLen + 1
  const memo = new Uint8Array((pLen + 1) * stride)

  const matchAt = (pi: number, gi: number): boolean => {
    const key = pi * stride + gi
    const cached = memo[key]
    if (cached !== 0) return cached === 2

    let result = false
    if (gi === gLen) {
      result = pi === pLen
    } else if (globSegments[gi] === "**") {
      if (gi === gLen - 1) {
        // Standalone `**` matches any file; trailing `<prefix>/**` requires at least
        // one path segment beneath `<prefix>/` so `psionic/**` does not match a file
        // literally named `psionic`.
        result = pi < pLen
      } else {
        // `**` before further segments matches 0 or more intermediate directories.
        result = matchAt(pi, gi + 1) || (pi < pLen && matchAt(pi + 1, gi))
      }
    } else if (pi < pLen) {
      result =
        matchSegmentWildcard(pathSegments[pi]!, globSegments[gi]!) &&
        matchAt(pi + 1, gi + 1)
    }

    memo[key] = result ? 2 : 1
    return result
  }

  return matchAt(0, 0)
}

const cleanGlobList = (globs: ReadonlyArray<string> | undefined): ReadonlyArray<string> =>
  (globs ?? []).map((g) => g.trim()).filter((g) => g.length > 0)

/**
 * Returns true when either `allowedPathGlobs` or `forbiddenPathGlobs` contains
 * at least one non-empty glob pattern.
 */
export const hasActivePathScopePolicy = (
  policy: PathScopePolicy | null | undefined
): boolean => {
  if (!policy) return false
  return (
    cleanGlobList(policy.allowedPathGlobs).length > 0 ||
    cleanGlobList(policy.forbiddenPathGlobs).length > 0
  )
}

/**
 * Evaluates a set of changed repository-relative file paths against an optional
 * `allowedPathGlobs` / `forbiddenPathGlobs` policy:
 * - Invalid / traversal paths are always rejected (`invalid_path`).
 * - If `forbiddenPathGlobs` is non-empty, ANY matching file is rejected (`forbidden_glob`).
 * - If `allowedPathGlobs` is non-empty, EVERY file must match at least one allowed glob (`outside_allowed_globs`).
 * - If both are empty/undefined, all valid repo-relative paths are allowed.
 */
export const evaluatePathScopePolicy = (
  changedFiles: ReadonlyArray<string>,
  policy: PathScopePolicy = {}
): PathScopeEvaluationResult => {
  const allowedGlobs = cleanGlobList(policy.allowedPathGlobs)
  const forbiddenGlobs = cleanGlobList(policy.forbiddenPathGlobs)
  const violations: Array<PathScopeViolation> = []

  for (const rawFile of changedFiles) {
    const normalized = normalizeRepoRelativePath(rawFile)
    if (normalized === null) {
      violations.push({
        file: rawFile,
        reason: "invalid_path"
      })
      continue
    }

    if (forbiddenGlobs.length > 0) {
      const matchedForbidden = forbiddenGlobs.find((glob) => matchPathGlob(normalized, glob))
      if (matchedForbidden !== undefined) {
        violations.push({
          file: normalized,
          reason: "forbidden_glob",
          matchedGlob: matchedForbidden
        })
        continue
      }
    }

    if (allowedGlobs.length > 0) {
      const allowed = allowedGlobs.some((glob) => matchPathGlob(normalized, glob))
      if (!allowed) {
        violations.push({
          file: normalized,
          reason: "outside_allowed_globs"
        })
      }
    }
  }

  if (violations.length === 0) {
    const count = changedFiles.length
    return {
      ok: true,
      violations,
      summary:
        count === 0
          ? "Path-scope policy passed (no changed files)."
          : `Path-scope policy passed (${count} file${count === 1 ? "" : "s"} checked).`
    }
  }

  const MAX_LISTED = 10
  const listed = violations.slice(0, MAX_LISTED).map((v) => {
    switch (v.reason) {
      case "forbidden_glob":
        return `${v.file} (forbidden by "${v.matchedGlob ?? ""}")`
      case "outside_allowed_globs":
        return `${v.file} (outside allowed globs)`
      case "invalid_path":
        return `${v.file} (invalid repo-relative path)`
    }
  })
  const overflow =
    violations.length > MAX_LISTED ? `, +${violations.length - MAX_LISTED} more` : ""

  return {
    ok: false,
    violations,
    summary: `Path-scope policy rejected ${violations.length} file${violations.length === 1 ? "" : "s"}: ${listed.join(", ")}${overflow}`
  }
}
