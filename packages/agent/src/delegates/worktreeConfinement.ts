// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — confined git worktree approval check)
import fsSync from "node:fs"
import path from "node:path"

/**
 * Determines whether a tool call or command inside an isolated disposable git worktree
 * (`worktree_patch`) is confined to `worktreeRoot` and free of external/destructive actions.
 */
export const isSafeWorktreeConfinedApproval = (input: {
  readonly toolOrTitle: string
  readonly commandText: string
  readonly filePaths: ReadonlyArray<string>
  readonly worktreeRoot: string
  readonly hasSecurityWarning?: boolean | undefined
  readonly readOnlyMode?: boolean | undefined
}): boolean => {
  if (input.hasSecurityWarning) return false

  const combinedCmd = `${input.toolOrTitle} ${input.commandText}`.trim()
  const DANGEROUS_RE =
    /(?:^|[;&|\s])(?:git\s+push\b|gh\s+(?:pr|issue|release)\s+(?:create|comment|close|merge)\b|npm\s+publish\b|rm\s+-[a-zA-Z]*r[a-zA-Z]*f\b|git\s+reset\s+--hard\b|git\s+clean\s+-[a-zA-Z]*f|sudo\b|ssh\s|scp\s|launchctl\b)/i
  if (DANGEROUS_RE.test(combinedCmd)) {
    return false
  }

  if (input.readOnlyMode) {
    const lowerTool = input.toolOrTitle.trim().toLowerCase()
    if (
      lowerTool.includes("edit") ||
      lowerTool.includes("write") ||
      lowerTool.includes("patch") ||
      lowerTool.includes("delete")
    ) {
      return false
    }
  }

  const canonize = (p: string): string => {
    const abs = path.resolve(p)
    try {
      return fsSync.realpathSync(abs)
    } catch {
      const parent = path.dirname(abs)
      try {
        return path.join(fsSync.realpathSync(parent), path.basename(abs))
      } catch {
        return abs
      }
    }
  }

  const canonRoot = canonize(input.worktreeRoot)
  for (const rawPath of input.filePaths) {
    const trimmed = rawPath.trim()
    if (!trimmed || trimmed === ".") continue
    // Only check filesystem paths (skip bare tool names like "Bash" or shell command strings with spaces)
    if (trimmed.includes(" ") && !fsSync.existsSync(trimmed)) continue
    const resolvedCandidate = path.isAbsolute(trimmed)
      ? canonize(trimmed)
      : canonize(path.join(canonRoot, trimmed))
    const rel = path.relative(canonRoot, resolvedCandidate)
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      return false
    }
  }

  return true
}
