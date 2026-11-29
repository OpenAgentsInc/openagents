/**
 * Zero-dependency Cloud ↔ Local Git Branch & Dirty Working-Tree Handoff Contract (#30).
 *
 * Shared across:
 *   - Cloud Sandbox Bridge (`src/sandbox/handoff.ts` & `src/sandbox/bridge-server.ts`)
 *   - Desktop Workstation Bridge (`scripts/desktop-host-bridge.mjs` & `public/desktop-host-bridge.mjs`)
 *   - Control Plane (`src/server/SandboxBridge.ts`, `src/server/DesktopHostHub.ts`, `src/server/SessionHub.ts`)
 */

export const DESKTOP_HANDOFF_COMMAND_PREFIX = "__oa_handoff__ "
export const DESKTOP_HANDOFF_CAPABILITY = "git_handoff"

export const GIT_HANDOFF_MAX_PATCH_BYTES = 1_500_000
export const GIT_HANDOFF_MAX_UNTRACKED_FILES = 64
export const GIT_HANDOFF_MAX_UNTRACKED_FILE_BYTES = 256 * 1024
export const GIT_HANDOFF_MAX_TOTAL_BYTES = 2_000_000

const SAFE_BRANCH_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/
const SAFE_REPO_DIR_RE = /^(?:\.|[a-zA-Z0-9][a-zA-Z0-9._-]{0,127})$/

export const isValidHandoffBranchName = (raw: unknown): raw is string => {
  if (typeof raw !== "string") return false
  if (raw !== raw.trim()) return false
  if (!SAFE_BRANCH_RE.test(raw)) return false
  if (raw === "HEAD") return false
  if (raw.includes("..") || raw.includes("//") || raw.includes("@{")) return false
  if (raw.endsWith("/") || raw.endsWith(".") || raw.endsWith(".lock")) return false
  for (const part of raw.split("/")) {
    if (!part || part.startsWith(".") || part.startsWith("-") || part.endsWith(".") || part.endsWith(".lock")) {
      return false
    }
  }
  return true
}

export const isSafeHandoffRepoDir = (raw: unknown): raw is string => {
  if (typeof raw !== "string") return false
  if (!SAFE_REPO_DIR_RE.test(raw)) return false
  if (raw.includes("..") || raw.includes("/") || raw.includes("\\")) return false
  return true
}

export const isSafeHandoffRelativePath = (relPath: unknown): relPath is string => {
  if (typeof relPath !== "string") return false
  if (relPath.length === 0 || relPath.length > 512) return false
  if (relPath.startsWith("/") || relPath.startsWith("\\") || relPath.includes("\0")) return false
  const parts = relPath.split(/[\\/]+/)
  for (const part of parts) {
    if (part === "" || part === "." || part === ".." || part === ".git") return false
  }
  return true
}

export interface GitHandoffUntrackedFile {
  readonly path: string
  readonly content: string
}

export interface GitHandoffRepoSnapshot {
  readonly repoDir: string
  readonly repoSlug?: string | undefined
  readonly branch: string
  readonly headSha: string
  readonly pushed: boolean
  readonly pushError?: string | undefined
  readonly patch: string
  readonly untrackedFiles: ReadonlyArray<GitHandoffUntrackedFile>
  readonly dirtyFiles: ReadonlyArray<string>
  readonly truncated?: boolean | undefined
}

export interface GitHandoffSnapshot {
  readonly version: 1
  readonly capturedAtMs: number
  readonly sessionId: string
  readonly source: "cloud" | "desktop"
  readonly branchName: string
  readonly headSha: string
  readonly repos: ReadonlyArray<GitHandoffRepoSnapshot>
}

export interface GitHandoffAppliedRepo {
  readonly repoDir: string
  readonly branch: string
  readonly headSha: string
  readonly fetched: boolean
  readonly patchApplied: boolean
  readonly untrackedWritten: number
  readonly worktreePath?: string | undefined
}

export interface GitHandoffFailedRepo {
  readonly repoDir: string
  readonly error: string
}

export interface GitHandoffApplyResult {
  readonly ok: boolean
  readonly target: "cloud" | "desktop"
  readonly branchName: string
  readonly headSha: string
  readonly appliedRepos: ReadonlyArray<GitHandoffAppliedRepo>
  readonly failedRepos: ReadonlyArray<GitHandoffFailedRepo>
}

export interface DesktopHandoffSnapshotRequest {
  readonly action: "snapshot"
  readonly threadId: string
  readonly repo?: string | undefined
  readonly cwd?: string | undefined
  readonly branchName?: string | undefined
  readonly pushBranch?: boolean | undefined
}

export interface DesktopHandoffApplyRequest {
  readonly action: "apply"
  readonly threadId: string
  readonly repo?: string | undefined
  readonly cwd?: string | undefined
  readonly branchName?: string | undefined
  readonly baseRef?: string | undefined
  readonly snapshot: GitHandoffSnapshot
}

export type DesktopHandoffRequest =
  | DesktopHandoffSnapshotRequest
  | DesktopHandoffApplyRequest

export interface DesktopHandoffSnapshotResponse {
  readonly ok: true
  readonly action: "snapshot"
  readonly snapshot: GitHandoffSnapshot
}

export interface DesktopHandoffApplyResponse {
  readonly ok: true
  readonly action: "apply"
  readonly result: GitHandoffApplyResult
}

export interface DesktopHandoffErrorResponse {
  readonly ok: false
  readonly status?: number | undefined
  readonly code: string
  readonly error: string
}

export type DesktopHandoffResponse =
  | DesktopHandoffSnapshotResponse
  | DesktopHandoffApplyResponse
  | DesktopHandoffErrorResponse

/**
 * Encodes a desktop handoff request using `b64:<base64url>` so arbitrary
 * multi-line unified diffs never collide with line/quote boundaries.
 */
export const encodeDesktopHandoffCommand = (req: DesktopHandoffRequest): string => {
  const json = JSON.stringify(req)
  const b64 = Buffer.from(json, "utf8").toString("base64url")
  return `${DESKTOP_HANDOFF_COMMAND_PREFIX}b64:${b64}`
}
