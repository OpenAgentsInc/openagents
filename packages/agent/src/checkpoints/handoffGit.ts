// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Wave T3-N4 HandoffGit portable workspace & transcript bundle #14419)
import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { promisify } from "node:util"
import { Schema } from "effect"
import {
  buildSanitizedChildEnv,
  redactProviderSecrets
} from "@openagentsinc/shared/provider-security.ts"
import { scrubSplitEgressText } from "../q/secretScrubber.ts"
import type { QSymbolicStateLedger } from "../q/symbolicLedger.ts"
import { checkGitBusyState, sanitizeCheckpointId } from "./gitCheckpointer.ts"

const execFileAsync = promisify(execFile)

export const WORKSPACE_HANDOFF_SCHEMA_ID = "openagents.workspace.handoff.v1" as const
export const WORKSPACE_HANDOFF_VERSION = 1 as const

// Exact parity with `runtime/agent/checkpoint-policy.coax` (`#authority`, 0 surviving mutants)
export const CP_MAX_HANDOFF_BUNDLE_BYTES = 67_108_864 as const // 64 MiB
export const CP_LFS_SCAN_MAX_BYTES = 1024 as const // 1 KiB (#49963)
export const CP_LFS_POINTER_HEADER = "version https://git-lfs.github.com/spec/v1\n" as const
export const CP_LFS_POINTER_HEADER_CRLF = "version https://git-lfs.github.com/spec/v1\r\n" as const

export const CP_HANDOFF_DENY_NO_COMMIT = 0 as const
export const CP_HANDOFF_DENY_SIZE = 1 as const
export const CP_HANDOFF_DENY_LFS_POINTER = 2 as const
export const CP_HANDOFF_DENY_DIRTY_TARGET = 3 as const
export const CP_HANDOFF_DENY_BRANCH_CHECKED_OUT = 4 as const
export const CP_HANDOFF_ADMIT_FULL = 5 as const
export const CP_HANDOFF_ADMIT_FENCED = 6 as const

export type CpHandoffAdmissionVerdict =
  | typeof CP_HANDOFF_DENY_NO_COMMIT
  | typeof CP_HANDOFF_DENY_SIZE
  | typeof CP_HANDOFF_DENY_LFS_POINTER
  | typeof CP_HANDOFF_DENY_DIRTY_TARGET
  | typeof CP_HANDOFF_DENY_BRANCH_CHECKED_OUT
  | typeof CP_HANDOFF_ADMIT_FULL
  | typeof CP_HANDOFF_ADMIT_FENCED

/**
 * TypeScript mirror of `#authority` `cp_is_git_lfs_pointer_blob` in `runtime/agent/checkpoint-policy.coax`.
 * Checks blobs strictly under `1024` bytes (`CP_LFS_SCAN_MAX_BYTES`, `#49963`).
 */
export const cpIsGitLfsPointerBlob = (blob: string | Uint8Array): boolean => {
  const byteLen = typeof blob === "string" ? Buffer.byteLength(blob, "utf8") : blob.byteLength
  if (byteLen === 0 || byteLen >= CP_LFS_SCAN_MAX_BYTES) {
    return false
  }
  const text =
    typeof blob === "string" ? blob : Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength).toString("utf8")
  return (
    text.startsWith(CP_LFS_POINTER_HEADER) || text.startsWith(CP_LFS_POINTER_HEADER_CRLF)
  )
}

/**
 * TypeScript mirror of `#authority` `cp_auth_admit_handoff_bundle` in `runtime/agent/checkpoint-policy.coax`.
 */
export const cpAuthAdmitHandoffBundle = (
  hasCommit: boolean,
  bundleBytes: number,
  hasUnresolvedLfsPointer: boolean,
  targetHasDirtyEdits: boolean,
  targetBranchCheckedOutElsewhere: boolean,
  peerFullAccess: boolean
): CpHandoffAdmissionVerdict => {
  if (!hasCommit) {
    return CP_HANDOFF_DENY_NO_COMMIT
  }
  if (bundleBytes <= 0 || bundleBytes > CP_MAX_HANDOFF_BUNDLE_BYTES) {
    return CP_HANDOFF_DENY_SIZE
  }
  if (hasUnresolvedLfsPointer) {
    return CP_HANDOFF_DENY_LFS_POINTER
  }
  if (targetHasDirtyEdits) {
    return CP_HANDOFF_DENY_DIRTY_TARGET
  }
  if (targetBranchCheckedOutElsewhere) {
    return CP_HANDOFF_DENY_BRANCH_CHECKED_OUT
  }
  return peerFullAccess ? CP_HANDOFF_ADMIT_FULL : CP_HANDOFF_ADMIT_FENCED
}

export const HandoffSanitizedMessageSchema = Schema.Struct({
  role: Schema.Literals(["user", "assistant", "system", "reasoning"]),
  text: Schema.String,
  createdAtMs: Schema.Number
})
export type HandoffSanitizedMessage = typeof HandoffSanitizedMessageSchema.Type

export const WorkspaceHandoffEnvelopeV1Schema = Schema.Struct({
  schema: Schema.Literal(WORKSPACE_HANDOFF_SCHEMA_ID),
  version: Schema.Literal(WORKSPACE_HANDOFF_VERSION),
  bundleBytes: Schema.Number,
  branch: Schema.NullOr(Schema.String),
  tipSha: Schema.String,
  stagedTreeSha: Schema.NullOr(Schema.String),
  snapshotCommitSha: Schema.String,
  baseRemoteUrl: Schema.NullOr(Schema.String),
  fenced: Schema.Boolean,
  adoptedAtMs: Schema.NullOr(Schema.Number),
  sanitizedMessages: Schema.Array(HandoffSanitizedMessageSchema)
})
export type WorkspaceHandoffEnvelopeV1 = typeof WorkspaceHandoffEnvelopeV1Schema.Type

export interface HandoffTranscriptMessageInput {
  readonly role: "user" | "assistant" | "system" | "reasoning"
  readonly text: string
  readonly createdAtMs?: number | undefined
}

const LEADING_OR_INLINE_SLASH_CMD_RE = /(^|\s)(\/[A-Za-z][A-Za-z0-9_-]*)(?=\s|$)/g

/**
 * Strips executable leading and inline slash commands (`/compact`, `/goal`, `/swarm`, `/teamwork`, etc.)
 * into inert backtick-quoted literals (`#49005`) while leaving filesystem paths (`/Users/foo/bar`)
 * and URLs (`https://...`) untouched, and scrubs leaked provider/fleet secrets.
 */
export const sanitizeImportedHandoffText = (
  rawText: string,
  opts?: { readonly scrubSecrets?: boolean | undefined }
): { readonly text: string; readonly slashCommandsNeutralized: number; readonly secretsRedacted: number } => {
  let slashCommandsNeutralized = 0
  const slashSafe = rawText.replace(
    LEADING_OR_INLINE_SLASH_CMD_RE,
    (_full, prefix: string, cmd: string) => {
      slashCommandsNeutralized += 1
      return `${prefix}\`${cmd}\``
    }
  )

  if (opts?.scrubSecrets === false) {
    return { text: slashSafe, slashCommandsNeutralized, secretsRedacted: 0 }
  }

  const splitScrubbed = scrubSplitEgressText(slashSafe)
  const providerScrubbed = redactProviderSecrets(splitScrubbed.text)
  const extraRedacted = providerScrubbed !== splitScrubbed.text ? 1 : 0
  return {
    text: providerScrubbed,
    slashCommandsNeutralized,
    secretsRedacted: splitScrubbed.redactedCount + extraRedacted
  }
}

export const sanitizeImportedHandoffMessages = (
  messages: ReadonlyArray<HandoffTranscriptMessageInput>,
  opts?: { readonly scrubSecrets?: boolean | undefined }
): ReadonlyArray<HandoffSanitizedMessage> =>
  messages.slice(0, 512).map((msg) => {
    const cleanCreatedAt =
      msg.createdAtMs !== undefined && Number.isFinite(msg.createdAtMs) && msg.createdAtMs >= 0
        ? Math.floor(msg.createdAtMs)
        : 0
    const sanitized = sanitizeImportedHandoffText(msg.text, {
      scrubSecrets: msg.role === "system" ? false : opts?.scrubSecrets
    })
    return {
      role: msg.role,
      text: sanitized.text,
      createdAtMs: cleanCreatedAt
    }
  })

export const isHandoffSessionFenced = (envelope: WorkspaceHandoffEnvelopeV1): boolean =>
  envelope.fenced === true

/**
 * Promotes a fenced peer-imported handoff session to a full native session once the
 * local user explicitly adopts it (`ThreadHandoff.adopt`).
 */
export const adoptHandoffSession = (
  envelope: WorkspaceHandoffEnvelopeV1,
  adoptedAtMs: number = Date.now()
): WorkspaceHandoffEnvelopeV1 => {
  const safeTs = Math.max(0, Math.floor(adoptedAtMs))
  return Schema.decodeUnknownSync(WorkspaceHandoffEnvelopeV1Schema)({
    ...envelope,
    fenced: false,
    adoptedAtMs: safeTs
  })
}

const HANDOFF_GIT_TIMEOUT_MS = 60_000
const HANDOFF_REF_PREFIX = "refs/openagents-handoff/"

/**
 * Neutralizes all repository hooks, LFS smudge/clean/process filters, and submodule recursion
 * on every git subprocess (`HandoffGit.ts` security contract).
 */
const SAFE_GIT_CONFIG_ARGS: ReadonlyArray<string> = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "filter.lfs.process=",
  "-c",
  "filter.lfs.smudge=",
  "-c",
  "filter.lfs.clean=",
  "-c",
  "submodule.recurse=false"
]

const HANDOFF_COMMIT_IDENTITY: Readonly<Record<string, string>> = {
  GIT_AUTHOR_NAME: "OpenAgents Handoff",
  GIT_AUTHOR_EMAIL: "handoff@openagents.com",
  GIT_COMMITTER_NAME: "OpenAgents Handoff",
  GIT_COMMITTER_EMAIL: "handoff@openagents.com"
}

interface HandoffGitExecResult {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
}

async function runHandoffGit(
  cwd: string,
  args: ReadonlyArray<string>,
  extraEnv?: Readonly<Record<string, string>>,
  timeoutMs: number = HANDOFF_GIT_TIMEOUT_MS
): Promise<HandoffGitExecResult> {
  const cleanEnv = buildSanitizedChildEnv(process.env, {
    GCM_INTERACTIVE: "never",
    GIT_ASKPASS: "",
    GIT_LFS_SKIP_SMUDGE: "1",
    GIT_TERMINAL_PROMPT: "0",
    SSH_ASKPASS: "",
    SSH_ASKPASS_REQUIRE: "never",
    ...extraEnv
  })
  try {
    const { stdout, stderr } = await execFileAsync("git", [...SAFE_GIT_CONFIG_ARGS, ...args], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      env: cleanEnv as NodeJS.ProcessEnv
    })
    return { ok: true, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }
  } catch (err) {
    const stdout =
      err && typeof err === "object" && "stdout" in err ? String(err.stdout ?? "") : ""
    const stderr =
      err && typeof err === "object" && "stderr" in err
        ? String(err.stderr ?? "")
        : err instanceof Error
          ? err.message
          : String(err)
    return { ok: false, stdout, stderr }
  }
}

async function runHandoffGitBuffer(
  cwd: string,
  args: ReadonlyArray<string>,
  timeoutMs: number = HANDOFF_GIT_TIMEOUT_MS
): Promise<{ readonly ok: boolean; readonly stdout: Buffer; readonly stderr: string }> {
  const cleanEnv = buildSanitizedChildEnv(process.env, {
    GCM_INTERACTIVE: "never",
    GIT_ASKPASS: "",
    GIT_LFS_SKIP_SMUDGE: "1",
    GIT_TERMINAL_PROMPT: "0",
    SSH_ASKPASS: "",
    SSH_ASKPASS_REQUIRE: "never"
  })
  try {
    const { stdout, stderr } = await execFileAsync("git", [...SAFE_GIT_CONFIG_ARGS, ...args], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      encoding: "buffer",
      windowsHide: true,
      env: cleanEnv as NodeJS.ProcessEnv
    })
    return {
      ok: true,
      stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? ""), "utf8"),
      stderr: Buffer.isBuffer(stderr) ? stderr.toString("utf8") : String(stderr ?? "")
    }
  } catch (err) {
    const stderr =
      err && typeof err === "object" && "stderr" in err
        ? Buffer.isBuffer(err.stderr)
          ? err.stderr.toString("utf8")
          : String(err.stderr ?? "")
        : err instanceof Error
          ? err.message
          : String(err)
    return { ok: false, stdout: Buffer.alloc(0), stderr }
  }
}

/**
 * Scans candidate blobs strictly `< 1024` bytes (`CP_LFS_SCAN_MAX_BYTES`, `#49963`) across the
 * provided trees for Git LFS pointer headers without reading large binary blobs into memory.
 */
async function detectLfsPointerInTrees(
  repoRoot: string,
  trees: ReadonlyArray<string>
): Promise<{ readonly found: boolean; readonly pointerPath?: string | undefined; readonly blobOid?: string | undefined }> {
  const candidateBlobs = new Map<string, string>()
  for (const tree of new Set(trees)) {
    if (!tree) continue
    const lsRes = await runHandoffGit(repoRoot, ["ls-tree", "-r", "-l", "-z", "--full-tree", tree])
    if (!lsRes.ok) {
      return { found: true, pointerPath: "<unreadable-tree>" }
    }
    for (const entry of lsRes.stdout.split("\0")) {
      if (!entry) continue
      const tabIdx = entry.indexOf("\t")
      if (tabIdx < 0) continue
      const meta = entry.slice(0, tabIdx).trim().split(/\s+/)
      const entryPath = entry.slice(tabIdx + 1)
      const objType = meta[1]
      const oid = meta[2]
      const sizeNum = Number(meta[3])
      if (
        objType === "blob" &&
        oid &&
        Number.isFinite(sizeNum) &&
        sizeNum > 0 &&
        sizeNum < CP_LFS_SCAN_MAX_BYTES
      ) {
        if (!candidateBlobs.has(oid)) {
          candidateBlobs.set(oid, entryPath)
        }
      }
    }
  }

  for (const [oid, entryPath] of candidateBlobs) {
    const blobRes = await runHandoffGitBuffer(repoRoot, ["cat-file", "blob", oid])
    if (!blobRes.ok) {
      return { found: true, pointerPath: entryPath, blobOid: oid }
    }
    if (cpIsGitLfsPointerBlob(blobRes.stdout)) {
      return { found: true, pointerPath: entryPath, blobOid: oid }
    }
  }

  return { found: false }
}

async function scanAddedDiffLinesForSecrets(
  repoRoot: string,
  fromRev: string | null,
  toRev: string
): Promise<{ readonly detectedSecretCount: number }> {
  const diffArgs =
    fromRev !== null
      ? ["diff", "--no-color", "--no-ext-diff", fromRev, toRev]
      : ["show", "--no-color", "--no-ext-diff", "--format=", toRev]
  const diffRes = await runHandoffGit(repoRoot, diffArgs)
  if (!diffRes.ok || !diffRes.stdout) {
    return { detectedSecretCount: 0 }
  }

  const addedLines: Array<string> = []
  for (const line of diffRes.stdout.split(/\r?\n/)) {
    if (line.startsWith("+") && !line.startsWith("+++ ")) {
      addedLines.push(line.slice(1))
    }
  }
  if (addedLines.length === 0) {
    return { detectedSecretCount: 0 }
  }

  const joined = addedLines.join("\n")
  const splitRes = scrubSplitEgressText(joined)
  const providerRedacted = redactProviderSecrets(splitRes.text)
  const extraCount = providerRedacted !== splitRes.text ? 1 : 0
  return { detectedSecretCount: splitRes.redactedCount + extraCount }
}

async function resolveRemoteExclusionAndBaseUrl(
  repoRoot: string,
  branch: string | null
): Promise<{
  readonly hasRemoteTrackingRefs: boolean
  readonly baseRemoteUrl: string | null
}> {
  const remoteRefsRes = await runHandoffGit(repoRoot, [
    "for-each-ref",
    "--format=%(refname)",
    "refs/remotes/"
  ])
  const hasRemoteTrackingRefs =
    remoteRefsRes.ok &&
    remoteRefsRes.stdout
      .split(/\r?\n/)
      .some((line) => line.trim().length > 0 && !line.trim().endsWith("/HEAD"))

  const candidateRemotes: Array<string> = []
  if (branch !== null) {
    const upstreamRemoteRes = await runHandoffGit(repoRoot, [
      "config",
      "--get",
      `branch.${branch}.remote`
    ])
    const configured = upstreamRemoteRes.ok ? upstreamRemoteRes.stdout.trim() : ""
    if (configured) candidateRemotes.push(configured)
  }
  candidateRemotes.push("origin")
  const allRemotesRes = await runHandoffGit(repoRoot, ["remote"])
  if (allRemotesRes.ok) {
    for (const r of allRemotesRes.stdout.split(/\r?\n/)) {
      const name = r.trim()
      if (name && !candidateRemotes.includes(name)) {
        candidateRemotes.push(name)
      }
    }
  }

  let baseRemoteUrl: string | null = null
  for (const remoteName of candidateRemotes) {
    const urlRes = await runHandoffGit(repoRoot, ["remote", "get-url", remoteName])
    const rawUrl = urlRes.ok ? urlRes.stdout.trim() : ""
    if (rawUrl.length > 0 && rawUrl.length <= 1024) {
      baseRemoteUrl = rawUrl
      break
    }
  }

  return { hasRemoteTrackingRefs, baseRemoteUrl }
}

export interface CreateWorkspaceHandoffOptions {
  readonly cwd: string
  readonly outDir: string
  readonly handoffId?: string | undefined
  readonly messages?: ReadonlyArray<HandoffTranscriptMessageInput> | undefined
  readonly symbolicLedger?: QSymbolicStateLedger | undefined
  readonly peerFullAccess?: boolean | undefined
  readonly allowSecretEgress?: boolean | undefined
  readonly includeFullHistory?: boolean | undefined
  readonly maxBundleBytes?: number | undefined
}

export interface CreateWorkspaceHandoffResult {
  readonly ok: boolean
  readonly verdict: CpHandoffAdmissionVerdict
  readonly handoffId: string
  readonly bundlePath?: string | undefined
  readonly envelope?: WorkspaceHandoffEnvelopeV1 | undefined
  readonly symbolicLedger?: QSymbolicStateLedger | undefined
  readonly detectedSecretCount: number
  readonly error?: string | undefined
}

export async function createWorkspaceHandoffPackage(
  opts: CreateWorkspaceHandoffOptions
): Promise<CreateWorkspaceHandoffResult> {
  const rawId = opts.handoffId ?? `hoff_${randomBytes(8).toString("hex")}`
  const cleanId = sanitizeCheckpointId(rawId)
  const peerFullAccess = opts.peerFullAccess ?? true
  const maxBytes = Math.min(
    CP_MAX_HANDOFF_BUNDLE_BYTES,
    opts.maxBundleBytes ?? CP_MAX_HANDOFF_BUNDLE_BYTES
  )

  const busy = await checkGitBusyState(opts.cwd)
  if (!busy.workTreeRoot || !busy.gitDir) {
    const verdict = cpAuthAdmitHandoffBundle(false, 0, false, false, false, peerFullAccess)
    return {
      ok: false,
      verdict,
      handoffId: cleanId,
      detectedSecretCount: 0,
      error: busy.reason ?? `${opts.cwd} is not a git repository.`
    }
  }
  if (busy.busy) {
    return {
      ok: false,
      verdict: CP_HANDOFF_DENY_NO_COMMIT,
      handoffId: cleanId,
      detectedSecretCount: 0,
      error: busy.reason ?? "Repository has an active rebase, merge, or unmerged index."
    }
  }

  const repoRoot = busy.workTreeRoot
  const gitDir = busy.gitDir

  const headRes = await runHandoffGit(repoRoot, ["rev-parse", "--verify", "HEAD^{commit}"])
  const tipSha = headRes.ok ? headRes.stdout.trim() : ""
  if (!tipSha) {
    const verdict = cpAuthAdmitHandoffBundle(false, 0, false, false, false, peerFullAccess)
    return {
      ok: false,
      verdict,
      handoffId: cleanId,
      detectedSecretCount: 0,
      error: "Repository has no commits to hand off."
    }
  }

  const tipTreeRes = await runHandoffGit(repoRoot, ["rev-parse", "--verify", `${tipSha}^{tree}`])
  const tipTreeSha = tipTreeRes.ok ? tipTreeRes.stdout.trim() : ""

  const symRefRes = await runHandoffGit(repoRoot, ["symbolic-ref", "--quiet", "HEAD"])
  const fullHeadRef = symRefRes.ok ? symRefRes.stdout.trim() : ""
  const branch = fullHeadRef.startsWith("refs/heads/")
    ? fullHeadRef.slice("refs/heads/".length)
    : null

  const tmpRoot = path.join(gitDir, "openagents-handoff-tmp")
  fs.mkdirSync(tmpRoot, { recursive: true, mode: 0o700 })
  const tmpDir = path.join(tmpRoot, `pack-${process.pid}-${randomBytes(6).toString("hex")}`)
  fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 })

  const stagedTempIndex = path.join(tmpDir, "index-staged")
  const worktreeTempIndex = path.join(tmpDir, "index-worktree")
  const createdRefs: Array<string> = []

  try {
    // 1. Capture staged Git index tree (`#50135`) from a private copy of `.git/index`
    const realIndexRes = await runHandoffGit(repoRoot, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index"
    ])
    const realIndexPath = realIndexRes.ok
      ? realIndexRes.stdout.replace(/\r?\n$/, "")
      : path.join(gitDir, "index")

    let stagedTreeSha: string | null = null
    let stagedIndexCommitSha: string | null = null
    if (realIndexPath && fs.existsSync(realIndexPath)) {
      fs.copyFileSync(realIndexPath, stagedTempIndex)
      const writeStagedRes = await runHandoffGit(repoRoot, ["write-tree"], {
        GIT_INDEX_FILE: stagedTempIndex,
        ...HANDOFF_COMMIT_IDENTITY
      })
      if (!writeStagedRes.ok || !writeStagedRes.stdout.trim()) {
        return {
          ok: false,
          verdict: CP_HANDOFF_DENY_NO_COMMIT,
          handoffId: cleanId,
          detectedSecretCount: 0,
          error: writeStagedRes.stderr.trim() || "Failed to capture staged git index tree."
        }
      }
      stagedTreeSha = writeStagedRes.stdout.trim()
      if (stagedTreeSha !== tipTreeSha) {
        const indexCommitRes = await runHandoffGit(
          repoRoot,
          ["commit-tree", stagedTreeSha, "-p", tipSha, "-m", `OpenAgents handoff index ${cleanId}`],
          { GIT_INDEX_FILE: stagedTempIndex, ...HANDOFF_COMMIT_IDENTITY }
        )
        if (!indexCommitRes.ok || !indexCommitRes.stdout.trim()) {
          return {
            ok: false,
            verdict: CP_HANDOFF_DENY_NO_COMMIT,
            handoffId: cleanId,
            detectedSecretCount: 0,
            error: indexCommitRes.stderr.trim() || "Failed to write staged index commit."
          }
        }
        stagedIndexCommitSha = indexCommitRes.stdout.trim()
      }
    }

    // 2. Capture working-tree + untracked files (`git add --all -- :/`) in a private index
    const wtEnv = { GIT_INDEX_FILE: worktreeTempIndex, ...HANDOFF_COMMIT_IDENTITY }
    const readHeadRes = await runHandoffGit(repoRoot, ["read-tree", "HEAD"], wtEnv)
    if (!readHeadRes.ok) {
      return {
        ok: false,
        verdict: CP_HANDOFF_DENY_NO_COMMIT,
        handoffId: cleanId,
        detectedSecretCount: 0,
        error: readHeadRes.stderr.trim() || "Failed to initialize temporary handoff index."
      }
    }
    const addAllRes = await runHandoffGit(repoRoot, ["add", "--all", "--", ":/"], wtEnv)
    if (!addAllRes.ok) {
      return {
        ok: false,
        verdict: CP_HANDOFF_DENY_NO_COMMIT,
        handoffId: cleanId,
        detectedSecretCount: 0,
        error: addAllRes.stderr.trim() || "Failed to stage working tree and untracked files."
      }
    }
    const snapshotTreeRes = await runHandoffGit(repoRoot, ["write-tree"], wtEnv)
    const snapshotTreeSha = snapshotTreeRes.ok ? snapshotTreeRes.stdout.trim() : ""
    if (!snapshotTreeSha) {
      return {
        ok: false,
        verdict: CP_HANDOFF_DENY_NO_COMMIT,
        handoffId: cleanId,
        detectedSecretCount: 0,
        error: snapshotTreeRes.stderr.trim() || "Failed to write working-tree snapshot tree."
      }
    }

    const snapshotCommitRes = await runHandoffGit(
      repoRoot,
      [
        "commit-tree",
        snapshotTreeSha,
        "-p",
        tipSha,
        "-m",
        `OpenAgents handoff snapshot ${cleanId}`
      ],
      wtEnv
    )
    const snapshotCommitSha = snapshotCommitRes.ok ? snapshotCommitRes.stdout.trim() : ""
    if (!snapshotCommitSha) {
      return {
        ok: false,
        verdict: CP_HANDOFF_DENY_NO_COMMIT,
        handoffId: cleanId,
        detectedSecretCount: 0,
        error: snapshotCommitRes.stderr.trim() || "Failed to create working-tree snapshot commit."
      }
    }

    // 3. Scan `< 1 KiB` blobs across tip, staged index, and working-tree snapshot for Git LFS pointers (`#49963`)
    const lfsCheck = await detectLfsPointerInTrees(repoRoot, [
      tipTreeSha,
      ...(stagedTreeSha ? [stagedTreeSha] : []),
      snapshotTreeSha
    ])
    if (lfsCheck.found) {
      const verdict = cpAuthAdmitHandoffBundle(true, 1, true, false, false, peerFullAccess)
      return {
        ok: false,
        verdict,
        handoffId: cleanId,
        detectedSecretCount: 0,
        error: `Workspace handoff does not support Git LFS pointer files (${lfsCheck.pointerPath ?? "blob"}).`
      }
    }

    // 4. Scan snapshot working-tree + staged diffs for leaked secrets (`secretScrubber` / `redactProviderSecrets`)
    const wtSecrets = await scanAddedDiffLinesForSecrets(repoRoot, tipSha, snapshotCommitSha)
    const stagedSecrets =
      stagedIndexCommitSha !== null
        ? await scanAddedDiffLinesForSecrets(repoRoot, tipSha, stagedIndexCommitSha)
        : { detectedSecretCount: 0 }
    const detectedSecretCount = wtSecrets.detectedSecretCount + stagedSecrets.detectedSecretCount
    if (detectedSecretCount > 0 && opts.allowSecretEgress !== true) {
      return {
        ok: false,
        verdict: CP_HANDOFF_DENY_NO_COMMIT,
        handoffId: cleanId,
        detectedSecretCount,
        error: `Workspace handoff refused: detected ${detectedSecretCount} leaked secret(s) in uncommitted workspace diff.`
      }
    }

    // 5. Create temporary handoff refs and pack `git bundle create` (`#49968`, `#49970`)
    const tipRef = `${HANDOFF_REF_PREFIX}${cleanId}/tip`
    const snapshotRef = `${HANDOFF_REF_PREFIX}${cleanId}/snapshot`
    const stagedRef = `${HANDOFF_REF_PREFIX}${cleanId}/index`

    for (const [refName, sha] of [
      [tipRef, tipSha],
      [snapshotRef, snapshotCommitSha],
      ...(stagedIndexCommitSha !== null ? [[stagedRef, stagedIndexCommitSha] as const] : [])
    ] as const) {
      const upRes = await runHandoffGit(repoRoot, ["update-ref", refName, sha])
      if (!upRes.ok) {
        return {
          ok: false,
          verdict: CP_HANDOFF_DENY_NO_COMMIT,
          handoffId: cleanId,
          detectedSecretCount,
          error: upRes.stderr.trim() || `Failed to write temporary ref ${refName}.`
        }
      }
      createdRefs.push(refName)
    }

    const { hasRemoteTrackingRefs, baseRemoteUrl } = await resolveRemoteExclusionAndBaseUrl(
      repoRoot,
      branch
    )
    fs.mkdirSync(opts.outDir, { recursive: true })
    const bundlePath = path.join(opts.outDir, `${cleanId}.bundle`)

    const useRemoteExclusion = hasRemoteTrackingRefs && opts.includeFullHistory !== true
    const bundleArgs = [
      "bundle",
      "create",
      bundlePath,
      tipRef,
      snapshotRef,
      ...(stagedIndexCommitSha !== null ? [stagedRef] : []),
      ...(useRemoteExclusion ? ["--not", "--remotes"] : [])
    ]
    const bundleRes = await runHandoffGit(repoRoot, bundleArgs)
    if (!bundleRes.ok || !fs.existsSync(bundlePath)) {
      return {
        ok: false,
        verdict: CP_HANDOFF_DENY_NO_COMMIT,
        handoffId: cleanId,
        detectedSecretCount,
        error: bundleRes.stderr.trim() || "Failed to pack git bundle."
      }
    }

    const bundleBytes = fs.statSync(bundlePath).size
    if (bundleBytes <= 0 || bundleBytes > maxBytes) {
      fs.rmSync(bundlePath, { force: true })
      const verdict = cpAuthAdmitHandoffBundle(
        true,
        bundleBytes > maxBytes ? CP_MAX_HANDOFF_BUNDLE_BYTES + 1 : bundleBytes,
        false,
        false,
        false,
        peerFullAccess
      )
      return {
        ok: false,
        verdict,
        handoffId: cleanId,
        detectedSecretCount,
        error: `Handoff bundle size (${bundleBytes} bytes) exceeds maximum allowed (${maxBytes} bytes).`
      }
    }

    const verdict = cpAuthAdmitHandoffBundle(
      true,
      bundleBytes,
      false,
      false,
      false,
      peerFullAccess
    )
    const fenced = verdict === CP_HANDOFF_ADMIT_FENCED
    const sanitizedMessages = sanitizeImportedHandoffMessages(opts.messages ?? [])

    const envelope = Schema.decodeUnknownSync(WorkspaceHandoffEnvelopeV1Schema)({
      schema: WORKSPACE_HANDOFF_SCHEMA_ID,
      version: WORKSPACE_HANDOFF_VERSION,
      bundleBytes,
      branch,
      tipSha,
      stagedTreeSha,
      snapshotCommitSha,
      baseRemoteUrl,
      fenced,
      adoptedAtMs: fenced ? null : Date.now(),
      sanitizedMessages
    })

    return {
      ok: true,
      verdict,
      handoffId: cleanId,
      bundlePath,
      envelope,
      symbolicLedger: opts.symbolicLedger,
      detectedSecretCount
    }
  } finally {
    // `#49970`: Always delete temporary handoff refs & private index files even on error/interrupt
    for (const refName of createdRefs) {
      await runHandoffGit(repoRoot, ["update-ref", "-d", refName]).catch(() => undefined)
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // best-effort temp cleanup
    }
  }
}

export interface ImportWorkspaceHandoffOptions {
  readonly cwd: string
  readonly bundlePath: string
  readonly envelope: WorkspaceHandoffEnvelopeV1
  readonly handoffId?: string | undefined
  readonly peerFullAccess?: boolean | undefined
  readonly symbolicLedger?: QSymbolicStateLedger | undefined
  readonly allowNetworkFetch?: boolean | undefined
}

export interface ImportWorkspaceHandoffResult {
  readonly ok: boolean
  readonly verdict: CpHandoffAdmissionVerdict
  readonly branch: string | null
  readonly tipSha: string
  readonly envelope: WorkspaceHandoffEnvelopeV1
  readonly symbolicLedger?: QSymbolicStateLedger | undefined
  readonly error?: string | undefined
}

const canonicalizePath = (p: string): string => {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

async function isBranchCheckedOutInOtherWorktree(
  repoRoot: string,
  branch: string,
  tipSha: string
): Promise<boolean> {
  const wtRes = await runHandoffGit(repoRoot, ["worktree", "list", "--porcelain"])
  if (!wtRes.ok) return true
  const targetReal = canonicalizePath(repoRoot)
  const targetRef = `refs/heads/${branch}`

  let currentWtPath: string | null = null
  let currentHeadSha: string | null = null
  let currentBranchRef: string | null = null

  const flushBlock = (): boolean => {
    if (currentWtPath && currentBranchRef === targetRef) {
      const blockReal = canonicalizePath(currentWtPath)
      if (blockReal !== targetReal) {
        // Git forbids two worktrees checking out the same local branch, and T3 refuses when
        // another worktree holds the branch (especially at a differing commit).
        if (currentHeadSha !== tipSha || blockReal !== targetReal) {
          return true
        }
      }
    }
    return false
  }

  for (const rawLine of wtRes.stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === "") {
      if (flushBlock()) return true
      currentWtPath = null
      currentHeadSha = null
      currentBranchRef = null
      continue
    }
    if (line.startsWith("worktree ")) {
      currentWtPath = line.slice("worktree ".length)
    } else if (line.startsWith("HEAD ")) {
      currentHeadSha = line.slice("HEAD ".length)
    } else if (line.startsWith("branch ")) {
      currentBranchRef = line.slice("branch ".length)
    }
  }
  return flushBlock()
}

export async function importWorkspaceHandoffPackage(
  opts: ImportWorkspaceHandoffOptions
): Promise<ImportWorkspaceHandoffResult> {
  const validEnvelope = Schema.decodeUnknownSync(WorkspaceHandoffEnvelopeV1Schema)(opts.envelope)
  const effectiveFullAccess =
    opts.peerFullAccess !== undefined ? opts.peerFullAccess : !validEnvelope.fenced
  const cleanId = sanitizeCheckpointId(
    opts.handoffId ?? `import_${randomBytes(6).toString("hex")}`
  )

  const sanitizedMessages = sanitizeImportedHandoffMessages(validEnvelope.sanitizedMessages)
  const stampedEnvelope = (fenced: boolean): WorkspaceHandoffEnvelopeV1 =>
    Schema.decodeUnknownSync(WorkspaceHandoffEnvelopeV1Schema)({
      ...validEnvelope,
      fenced,
      adoptedAtMs: fenced ? null : (validEnvelope.adoptedAtMs ?? Date.now()),
      sanitizedMessages
    })

  if (!fs.existsSync(opts.bundlePath)) {
    const verdict = cpAuthAdmitHandoffBundle(false, 0, false, false, false, effectiveFullAccess)
    return {
      ok: false,
      verdict,
      branch: validEnvelope.branch,
      tipSha: validEnvelope.tipSha,
      envelope: stampedEnvelope(!effectiveFullAccess),
      error: `Bundle file does not exist: ${opts.bundlePath}`
    }
  }

  const bundleBytes = fs.statSync(opts.bundlePath).size
  const busy = await checkGitBusyState(opts.cwd)
  if (!busy.workTreeRoot || !busy.gitDir || busy.busy) {
    return {
      ok: false,
      verdict: CP_HANDOFF_DENY_DIRTY_TARGET,
      branch: validEnvelope.branch,
      tipSha: validEnvelope.tipSha,
      envelope: stampedEnvelope(!effectiveFullAccess),
      error: busy.reason ?? "Destination checkout is not a clean git repository."
    }
  }

  const repoRoot = busy.workTreeRoot

  // 1. Refuse dirty destination checkouts (`git status --porcelain`, `#50112`) BEFORE touching anything
  const statusRes = await runHandoffGit(repoRoot, [
    "--no-optional-locks",
    "-c",
    "status.showStash=false",
    "status",
    "--porcelain=v1",
    "-uall"
  ])
  const targetHasDirtyEdits =
    !statusRes.ok || statusRes.stdout.replace(/[\r\n]+$/, "").length > 0

  // 2. Refuse conflicting branch checked out in another linked worktree
  const targetBranchCheckedOutElsewhere =
    validEnvelope.branch !== null
      ? await isBranchCheckedOutInOtherWorktree(
          repoRoot,
          validEnvelope.branch,
          validEnvelope.tipSha
        )
      : false

  const preflightVerdict = cpAuthAdmitHandoffBundle(
    true,
    bundleBytes,
    false,
    targetHasDirtyEdits,
    targetBranchCheckedOutElsewhere,
    effectiveFullAccess
  )
  if (
    preflightVerdict !== CP_HANDOFF_ADMIT_FULL &&
    preflightVerdict !== CP_HANDOFF_ADMIT_FENCED
  ) {
    const reason =
      preflightVerdict === CP_HANDOFF_DENY_DIRTY_TARGET
        ? "Destination checkout has uncommitted or untracked changes (#50112). Commit, stash, or clean before importing handoff."
        : preflightVerdict === CP_HANDOFF_DENY_BRANCH_CHECKED_OUT
          ? `Branch "${validEnvelope.branch}" is checked out in another worktree.`
          : `Handoff bundle admission denied (verdict=${preflightVerdict}).`
    return {
      ok: false,
      verdict: preflightVerdict,
      branch: validEnvelope.branch,
      tipSha: validEnvelope.tipSha,
      envelope: stampedEnvelope(!effectiveFullAccess),
      error: reason
    }
  }

  // If destination already has `refs/heads/<branch>`, ensure moving it to `tipSha` is a fast-forward
  if (validEnvelope.branch !== null) {
    const localBranchRef = `refs/heads/${validEnvelope.branch}`
    const existingBranchRes = await runHandoffGit(repoRoot, [
      "rev-parse",
      "--verify",
      "--quiet",
      localBranchRef
    ])
    const existingBranchSha = existingBranchRes.ok ? existingBranchRes.stdout.trim() : ""
    if (existingBranchSha && existingBranchSha !== validEnvelope.tipSha) {
      // We verify fast-forward after fetching the bundle below so `tipSha` objects are present.
    }
  }

  // 3. Verify bundle prerequisites (fetching remotes only if needed and allowed)
  let verifyRes = await runHandoffGit(repoRoot, ["bundle", "verify", opts.bundlePath])
  if (!verifyRes.ok && opts.allowNetworkFetch !== false) {
    const remotesRes = await runHandoffGit(repoRoot, ["remote"])
    const remotes = remotesRes.ok
      ? remotesRes.stdout
          .split(/\r?\n/)
          .map((r) => r.trim())
          .filter(Boolean)
      : []
    for (const remote of remotes) {
      await runHandoffGit(repoRoot, ["fetch", "--quiet", "--no-recurse-submodules", remote])
      verifyRes = await runHandoffGit(repoRoot, ["bundle", "verify", opts.bundlePath])
      if (verifyRes.ok) break
    }
  }
  if (!verifyRes.ok) {
    return {
      ok: false,
      verdict: CP_HANDOFF_DENY_NO_COMMIT,
      branch: validEnvelope.branch,
      tipSha: validEnvelope.tipSha,
      envelope: stampedEnvelope(!effectiveFullAccess),
      error:
        verifyRes.stderr.trim() ||
        "Destination repository is missing prerequisite commits required by this handoff bundle."
    }
  }

  const headsRes = await runHandoffGit(repoRoot, ["bundle", "list-heads", opts.bundlePath])
  if (!headsRes.ok) {
    return {
      ok: false,
      verdict: CP_HANDOFF_DENY_NO_COMMIT,
      branch: validEnvelope.branch,
      tipSha: validEnvelope.tipSha,
      envelope: stampedEnvelope(!effectiveFullAccess),
      error: "Could not read bundle heads."
    }
  }

  const importRefBase = `${HANDOFF_REF_PREFIX}import-${cleanId}`
  const importedTipRef = `${importRefBase}/tip`
  const importedSnapshotRef = `${importRefBase}/snapshot`
  const importedIndexRef = `${importRefBase}/index`
  const tempRefsToClean = [importedTipRef, importedSnapshotRef, importedIndexRef]

  try {
    const fetchSpecs: Array<string> = []
    let hasBundledIndexRef = false
    for (const line of headsRes.stdout.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const [, refName] = trimmed.split(/\s+/)
      if (!refName) continue
      if (refName.endsWith("/tip")) {
        fetchSpecs.push(`+${refName}:${importedTipRef}`)
      } else if (refName.endsWith("/snapshot")) {
        fetchSpecs.push(`+${refName}:${importedSnapshotRef}`)
      } else if (refName.endsWith("/index")) {
        fetchSpecs.push(`+${refName}:${importedIndexRef}`)
        hasBundledIndexRef = true
      }
    }

    if (fetchSpecs.length < 2) {
      return {
        ok: false,
        verdict: CP_HANDOFF_DENY_NO_COMMIT,
        branch: validEnvelope.branch,
        tipSha: validEnvelope.tipSha,
        envelope: stampedEnvelope(!effectiveFullAccess),
        error: "Bundle is missing required tip or snapshot refs."
      }
    }

    const fetchRes = await runHandoffGit(repoRoot, [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-recurse-submodules",
      opts.bundlePath,
      ...fetchSpecs
    ])
    if (!fetchRes.ok) {
      return {
        ok: false,
        verdict: CP_HANDOFF_DENY_NO_COMMIT,
        branch: validEnvelope.branch,
        tipSha: validEnvelope.tipSha,
        envelope: stampedEnvelope(!effectiveFullAccess),
        error: fetchRes.stderr.trim() || "Failed to fetch objects from handoff bundle."
      }
    }

    const fetchedTip = (await runHandoffGit(repoRoot, ["rev-parse", importedTipRef])).stdout.trim()
    const fetchedSnapshot = (
      await runHandoffGit(repoRoot, ["rev-parse", importedSnapshotRef])
    ).stdout.trim()
    if (fetchedTip !== validEnvelope.tipSha || fetchedSnapshot !== validEnvelope.snapshotCommitSha) {
      return {
        ok: false,
        verdict: CP_HANDOFF_DENY_NO_COMMIT,
        branch: validEnvelope.branch,
        tipSha: validEnvelope.tipSha,
        envelope: stampedEnvelope(!effectiveFullAccess),
        error: "Fetched bundle commits do not match handoff envelope digests."
      }
    }

    const lineageRes = await runHandoffGit(repoRoot, [
      "rev-list",
      "--parents",
      "-n",
      "1",
      fetchedSnapshot
    ])
    if (lineageRes.stdout.trim() !== `${validEnvelope.snapshotCommitSha} ${validEnvelope.tipSha}`) {
      return {
        ok: false,
        verdict: CP_HANDOFF_DENY_NO_COMMIT,
        branch: validEnvelope.branch,
        tipSha: validEnvelope.tipSha,
        envelope: stampedEnvelope(!effectiveFullAccess),
        error: "Snapshot commit parent does not match handoff tipSha."
      }
    }

    // Re-scan `< 1 KiB` blobs on receiver BEFORE checkout so untrusted senders cannot smuggle LFS pointers
    const receiverTreesToScan = [
      `${validEnvelope.tipSha}^{tree}`,
      `${validEnvelope.snapshotCommitSha}^{tree}`,
      ...(hasBundledIndexRef ? [`${importedIndexRef}^{tree}`] : []),
      ...(validEnvelope.stagedTreeSha ? [validEnvelope.stagedTreeSha] : [])
    ]
    const resolvedReceiverTrees: Array<string> = []
    for (const rev of receiverTreesToScan) {
      const r = await runHandoffGit(repoRoot, ["rev-parse", "--verify", rev])
      if (r.ok && r.stdout.trim()) resolvedReceiverTrees.push(r.stdout.trim())
    }
    const receiverLfs = await detectLfsPointerInTrees(repoRoot, resolvedReceiverTrees)
    if (receiverLfs.found) {
      const verdict = cpAuthAdmitHandoffBundle(
        true,
        bundleBytes,
        true,
        false,
        false,
        effectiveFullAccess
      )
      return {
        ok: false,
        verdict,
        branch: validEnvelope.branch,
        tipSha: validEnvelope.tipSha,
        envelope: stampedEnvelope(!effectiveFullAccess),
        error: `Refusing handoff bundle containing Git LFS pointer (${receiverLfs.pointerPath ?? "blob"}).`
      }
    }

    // Verify existing local branch is an ancestor of `tipSha` so local commits are never lost
    if (validEnvelope.branch !== null) {
      const localRef = `refs/heads/${validEnvelope.branch}`
      const existingRes = await runHandoffGit(repoRoot, [
        "rev-parse",
        "--verify",
        "--quiet",
        localRef
      ])
      const existingSha = existingRes.ok ? existingRes.stdout.trim() : ""
      if (existingSha && existingSha !== validEnvelope.tipSha) {
        const ffRes = await runHandoffGit(repoRoot, [
          "merge-base",
          "--is-ancestor",
          existingSha,
          validEnvelope.tipSha
        ])
        if (!ffRes.ok) {
          return {
            ok: false,
            verdict: CP_HANDOFF_DENY_BRANCH_CHECKED_OUT,
            branch: validEnvelope.branch,
            tipSha: validEnvelope.tipSha,
            envelope: stampedEnvelope(!effectiveFullAccess),
            error: `Local branch "${validEnvelope.branch}" has diverged from handoff tip.`
          }
        }
      }
    }

    // 4. Move HEAD to `branch` at `tipSha` (or detached `tipSha`)
    const checkoutTipArgs =
      validEnvelope.branch !== null
        ? ["checkout", "--quiet", "-B", validEnvelope.branch, validEnvelope.tipSha]
        : ["checkout", "--quiet", "--detach", validEnvelope.tipSha]
    const checkoutTipRes = await runHandoffGit(repoRoot, checkoutTipArgs)
    if (!checkoutTipRes.ok) {
      return {
        ok: false,
        verdict: CP_HANDOFF_DENY_NO_COMMIT,
        branch: validEnvelope.branch,
        tipSha: validEnvelope.tipSha,
        envelope: stampedEnvelope(!effectiveFullAccess),
        error: checkoutTipRes.stderr.trim() || "Failed to check out handoff tip commit."
      }
    }

    // 5. Materialize working tree + untracked files + deletions from `snapshotCommitSha`
    const snapshotHasEntries =
      (await runHandoffGit(repoRoot, ["ls-tree", "-z", "--name-only", validEnvelope.snapshotCommitSha]))
        .stdout.length > 0
    if (snapshotHasEntries) {
      const wtCheckoutRes = await runHandoffGit(repoRoot, [
        "checkout",
        "--no-overlay",
        "--ignore-skip-worktree-bits",
        validEnvelope.snapshotCommitSha,
        "--",
        "."
      ])
      if (!wtCheckoutRes.ok) {
        return {
          ok: false,
          verdict: CP_HANDOFF_DENY_NO_COMMIT,
          branch: validEnvelope.branch,
          tipSha: validEnvelope.tipSha,
          envelope: stampedEnvelope(!effectiveFullAccess),
          error: wtCheckoutRes.stderr.trim() || "Failed to materialize handoff working tree."
        }
      }
    } else {
      // Snapshot tree is empty (all tracked files were deleted in working tree)
      const trackedRes = await runHandoffGit(repoRoot, ["ls-files", "-z"])
      const rootReal = canonicalizePath(repoRoot)
      for (const rel of trackedRes.stdout.split("\0")) {
        if (!rel) continue
        const target = path.resolve(repoRoot, rel)
        if (target.startsWith(`${rootReal}${path.sep}`) && fs.existsSync(target)) {
          fs.rmSync(target, { recursive: true, force: true })
        }
      }
    }

    // 6. Restore exact staged Git index (`git read-tree <stagedTreeSha>`, `#50135`) without
    //    modifying any working-tree file, so `git diff --cached` and `git diff` match Machine A!
    const desiredIndexTree =
      validEnvelope.stagedTreeSha ??
      (hasBundledIndexRef
        ? (await runHandoffGit(repoRoot, ["rev-parse", `${importedIndexRef}^{tree}`])).stdout.trim()
        : `${validEnvelope.tipSha}^{tree}`)
    const readTreeRes = await runHandoffGit(repoRoot, ["read-tree", desiredIndexTree])
    if (!readTreeRes.ok) {
      return {
        ok: false,
        verdict: CP_HANDOFF_DENY_NO_COMMIT,
        branch: validEnvelope.branch,
        tipSha: validEnvelope.tipSha,
        envelope: stampedEnvelope(!effectiveFullAccess),
        error: readTreeRes.stderr.trim() || "Failed to restore staged git index."
      }
    }
    // Refresh stat cache best-effort so `git diff` / `git diff --cached` see clean stat entries
    await runHandoffGit(repoRoot, ["update-index", "-q", "--refresh"]).catch(() => undefined)

    const isFenced = preflightVerdict === CP_HANDOFF_ADMIT_FENCED
    return {
      ok: true,
      verdict: preflightVerdict,
      branch: validEnvelope.branch,
      tipSha: validEnvelope.tipSha,
      envelope: stampedEnvelope(isFenced),
      symbolicLedger: opts.symbolicLedger
    }
  } finally {
    for (const refName of tempRefsToClean) {
      await runHandoffGit(repoRoot, ["update-ref", "-d", refName]).catch(() => undefined)
    }
  }
}
