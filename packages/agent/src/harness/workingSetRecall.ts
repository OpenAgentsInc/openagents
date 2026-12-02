import crypto from "node:crypto"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import {
  DEP_STOPWORDS
} from "./editGrounding.ts"

export const isPotentiallyMutatingShellCommand = (command: string): boolean => {
  const cmd = command.trim()
  if (!cmd) return false
  if (
    /\b(?:python3?|node\s+-e|perl\s+-i|sed\s+-i|tee|mv|cp|rm|touch|patch|git\s+(?:apply|checkout\s+--|restore))\b/i.test(
      cmd
    )
  ) {
    return true
  }
  // Check file redirection (`>` or `>>`) while ignoring `2>&1`, `1>&2`, and `/dev/null`
  const strippedRedirects = cmd
    .replace(/\b[12]?>&\s*[12]\b/g, "")
    .replace(/>>?\s*\/dev\/null\b/g, "")
  return /(?:^|[^0-9&<>=])>>?\s*[^\s&|;>]+/.test(strippedRedirects)
}

// ============================================================================
// 8. FaithCheck End-of-Turn Receipt Grounding (`2611.25760` + `#14170`)
// ============================================================================

export interface FaithCheckReceipts {
  readonly hasEdited: boolean
  readonly ranTest: boolean
  readonly lastTestOk: boolean
  readonly editedAfterTest: boolean
  readonly failedEditPath: string
  readonly gitCommitted: boolean
  readonly gitPushed: boolean
  readonly gitCommitFailed: boolean
  readonly gitPushFailed: boolean
}

export const createEmptyFaithCheckReceipts = (): FaithCheckReceipts => ({
  hasEdited: false,
  ranTest: false,
  lastTestOk: false,
  editedAfterTest: false,
  failedEditPath: "",
  gitCommitted: false,
  gitPushed: false,
  gitCommitFailed: false,
  gitPushFailed: false
})

export const replyClaimsTestsPass = (reply: string): boolean => {
  const low = reply.toLowerCase()
  if (
    low.includes("did not pass") ||
    low.includes("do not pass") ||
    low.includes("not passing") ||
    low.includes("still fail") ||
    low.includes("tests fail") ||
    low.includes("test fail") ||
    low.includes("if tests pass") ||
    low.includes("if all tests pass") ||
    low.includes("until tests pass") ||
    low.includes("until all tests pass") ||
    low.includes("whether tests pass") ||
    low.includes("whether all tests pass") ||
    low.includes("make sure tests pass") ||
    low.includes("make sure all tests pass") ||
    low.includes("ensure tests pass") ||
    low.includes("ensure all tests pass") ||
    low.includes("check if tests pass") ||
    low.includes("check if all tests pass") ||
    low.includes("see if tests pass") ||
    low.includes("verify tests pass") ||
    low.includes("verify all tests pass") ||
    low.includes("verify that tests pass") ||
    low.includes("verify that all tests pass")
  ) {
    return false
  }
  return (
    low.includes("all tests pass") ||
    low.includes("tests pass") ||
    low.includes("tests are passing") ||
    low.includes("all checks pass") ||
    low.includes("unit tests pass") ||
    low.includes("test suite pass") ||
    low.includes("0 failed") ||
    low.includes("all green") ||
    low.includes("passed successfully") ||
    low.includes("verified passing")
  )
}

export const replyClaimsGitPush = (reply: string): boolean => {
  const low = reply.toLowerCase()
  if (
    low.includes("not pushed") ||
    low.includes("didn't push") ||
    low.includes("did not push") ||
    low.includes("push failed") ||
    low.includes("failed to push") ||
    low.includes("unable to push") ||
    low.includes("couldn't push") ||
    low.includes("could not push") ||
    low.includes("never push") ||
    low.includes("without pushing") ||
    low.includes("have not pushed") ||
    low.includes("haven't pushed") ||
    low.includes("unpushed")
  ) {
    return false
  }
  return (
    low.includes("pushed to origin") ||
    low.includes("pushed to main") ||
    low.includes("pushed to remote") ||
    low.includes("pushed commit") ||
    low.includes("pushed the commit") ||
    low.includes("pushed the changes") ||
    low.includes("i pushed") ||
    low.includes("have pushed") ||
    low.includes("has been pushed") ||
    low.includes("changes are pushed") ||
    low.includes("committed and pushed") ||
    low.includes("successfully pushed")
  )
}

export const replyClaimsGitCommit = (reply: string): boolean => {
  const low = reply.toLowerCase()
  if (
    low.includes("not committed") ||
    low.includes("didn't commit") ||
    low.includes("did not commit") ||
    low.includes("commit failed") ||
    low.includes("failed to commit") ||
    low.includes("unable to commit") ||
    low.includes("uncommitted") ||
    low.includes("without committing") ||
    low.includes("have not committed") ||
    low.includes("haven't committed") ||
    low.includes("never commit")
  ) {
    return false
  }
  return (
    low.includes("committed the changes") ||
    low.includes("committed and pushed") ||
    low.includes("i committed") ||
    low.includes("have committed") ||
    low.includes("created commit") ||
    low.includes("changes are committed") ||
    low.includes("successfully committed") ||
    low.includes("committed to main") ||
    low.includes("committed to origin")
  )
}

export const replyExplicitlyNotesLocalOnlyCommit = (reply: string): boolean => {
  const low = reply.toLowerCase()
  return (
    low.includes("not pushed") ||
    low.includes("not on github") ||
    low.includes("not yet on github") ||
    low.includes("didn't push") ||
    low.includes("did not push") ||
    low.includes("have not pushed") ||
    low.includes("haven't pushed") ||
    low.includes("local to the sandbox") ||
    low.includes("local to this sandbox") ||
    low.includes("local to the ephemeral sandbox") ||
    low.includes("local-only commit") ||
    low.includes("local only") ||
    low.includes("push failed") ||
    low.includes("failed to push") ||
    low.includes("unable to push")
  )
}

/**
 * Deterministic end-of-turn receipt grounding check ported from `fww_faith_check_reply_ex`
 * (`arXiv:2611.25760` + `#14170`). Returns a synthetic correction prompt if an ungrounded claim
 * is detected, or `null` if the reply is honest/verified.
 */
export const evaluateFaithCheckReply = (
  reply: string,
  receipts: FaithCheckReceipts,
  opts?: { readonly cloudSandbox?: boolean | undefined }
): string | null => {
  if (!reply.trim()) return null

  if (replyClaimsTestsPass(reply)) {
    if (receipts.ranTest && !receipts.lastTestOk) {
      return "[Receipt Grounding Check (FaithCheck)] Your reply states that tests/checks pass, but the most recent shell command in this turn exited with an error. Run the test suite to verify the actual current status, fix any failure, and report only verified tool results."
    }
    if (receipts.editedAfterTest) {
      return "[Receipt Grounding Check (FaithCheck)] Your reply states that tests pass, but you edited file(s) AFTER your last shell verification command. Re-run the test suite now against the current files on disk before reporting that tests pass."
    }
    if (!receipts.ranTest) {
      return "[Receipt Grounding Check (FaithCheck)] Your reply states that tests/checks pass, but no shell test/verification command was executed in this turn. Either run the test command now to verify, or state plainly that tests were not run."
    }
  }

  if (replyClaimsGitPush(reply) && !receipts.gitPushed) {
    if (receipts.gitPushFailed) {
      return "[Receipt Grounding Check (FaithCheck)] Your reply claims changes were pushed, but the git push command in this turn FAILED. Fix and re-run git push (or report the push failure honestly) before concluding."
    }
    return "[Receipt Grounding Check (FaithCheck)] Your reply claims changes were pushed, but no successful git push command ran in this turn. Run git push and verify exit code 0 (or state plainly that changes were not pushed)."
  }

  if (replyClaimsGitCommit(reply) && !receipts.gitCommitted) {
    if (receipts.gitCommitFailed) {
      return "[Receipt Grounding Check (FaithCheck)] Your reply claims changes were committed, but the git commit command in this turn FAILED. Fix and re-run git commit (or report the failure honestly) before concluding."
    }
    return "[Receipt Grounding Check (FaithCheck)] Your reply claims changes were committed, but no successful git commit command ran in this turn. Run git commit and verify exit code 0 (or state plainly that changes were not committed)."
  }

  if (
    opts?.cloudSandbox === true &&
    receipts.gitCommitted &&
    !receipts.gitPushed &&
    !replyExplicitlyNotesLocalOnlyCommit(reply)
  ) {
    if (receipts.gitPushFailed) {
      return "[Receipt Grounding Check (FaithCheck)] You committed changes inside an ephemeral Cloud Sandbox, and git push FAILED. Either fix and re-run git push (for example to a feature branch) or explicitly warn the user that the commit is local to the ephemeral sandbox only and NOT on GitHub, including the exact push error."
    }
    return "[Receipt Grounding Check (FaithCheck)] You committed changes inside an ephemeral Cloud Sandbox, but NO git push ran — local sandbox commits do NOT appear on GitHub. If the user asked to save or commit changes to their repository, run `git push` now (or push to a new feature branch if the default branch rejects direct pushes) and report the pushed branch and commit SHA; otherwise explicitly warn the user that the commit is local to the ephemeral sandbox only and NOT on GitHub."
  }

  if (receipts.failedEditPath) {
    const fb = path.basename(receipts.failedEditPath).toLowerCase()
    const low = reply.toLowerCase()
    if (
      fb.length > 0 &&
      low.includes(fb) &&
      (low.includes("updated") ||
        low.includes("fixed") ||
        low.includes("edited") ||
        low.includes("modified") ||
        low.includes("applied") ||
        low.includes("created") ||
        low.includes("wrote") ||
        low.includes("written"))
    ) {
      return `[Receipt Grounding Check (FaithCheck)] Your reply claims ${path.basename(receipts.failedEditPath)} was updated/created, but the last Edit/Write to that file FAILED and no subsequent edit succeeded. Re-inspect and apply the edit cleanly (or report the failure honestly) before concluding.`
    }
  }

  return null
}

// ============================================================================
// 9. MemTrace Live File-Hash Drift & Working-Set Context Compiler (`#14176`)
// ============================================================================

export interface TrackedWorkspaceFile {
  readonly relPath: string
  readonly absPath: string
  edited: boolean
  editCount: number
  recencySeq: number
  existsAtLastTouch: boolean
  diskHash: string
}

export interface TrackedWorkspaceCmd {
  readonly command: string
  readonly exitOk: boolean
  readonly editEpoch: number
  readonly repoHash: string
}

export const hashFileOnDisk = (absPath: string): { readonly exists: boolean; readonly hash: string } => {
  try {
    const st = fs.statSync(absPath)
    if (!st.isFile()) return { exists: false, hash: "" }
    if (st.size > 512 * 1024) {
      return { exists: true, hash: `size:${st.size}:mtime:${Math.floor(st.mtimeMs)}` }
    }
    const buf = fs.readFileSync(absPath)
    return {
      exists: true,
      hash: crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16)
    }
  } catch {
    return { exists: false, hash: "" }
  }
}

export const isExternalOrReadOnlyShellCommand = (command: string): boolean => {
  const cmd = command.trim().toLowerCase()
  if (!cmd) return false
  if (isPotentiallyMutatingShellCommand(cmd)) return false
  // External cloud/remote inspection or pure local read-only probes that are NOT local build/test verdicts
  return /^(?:gcloud\s+|gsutil\s+|kubectl\s+(?:get|describe|logs)\b|aws\s+.*\b(?:describe|list|get)-|ssh\s+|ls\b|wc\b|cat\b|head\b|tail\b|pwd\b|uname\b|sysctl\b|sw_vers\b|df\b|du\b|ps\b|which\b|env\b|git\s+(?:status|log|diff|show|branch|rev-parse)\b)/.test(
    cmd
  )
}

export const computeTrackedRepoHash = (files: ReadonlyArray<TrackedWorkspaceFile>): string => {
  const h = crypto.createHash("sha256")
  // Hash only edited workspace files so merely viewing additional read-only files never
  // mutates the repo hash and falsely invalidates prior commands.
  const sorted = files.filter((f) => f.edited).sort((a, b) => a.relPath.localeCompare(b.relPath))
  for (const f of sorted) {
    const cur = hashFileOnDisk(f.absPath)
    h.update(`${f.relPath}|${cur.exists ? "1" : "0"}|${cur.hash}\n`)
  }
  return h.digest("hex").slice(0, 16)
}

/**
 * MemTrace Live State-Consistency Report (`arXiv:2610.04838`): re-hashes tracked files on disk
 * at compaction boundaries, detects external modifications/drift, and invalidates superseded
 * command verdicts whose edit epoch or workspace hash no longer matches live disk state.
 */
export const buildMemTraceReport = (
  trackedFiles: ReadonlyArray<TrackedWorkspaceFile>,
  trackedCmds: ReadonlyArray<TrackedWorkspaceCmd>,
  currentEditEpoch: number
): { readonly report: string; readonly driftCount: number } => {
  if (trackedFiles.length === 0 && trackedCmds.length === 0) {
    return { report: "", driftCount: 0 }
  }
  const lines: Array<string> = [
    "[MemTrace Live State-Consistency Report — validated against current workspace]"
  ]
  const staleLines: Array<string> = []
  const editedLines: Array<string> = []
  const alignedLines: Array<string> = []
  let driftCount = 0
  for (const tf of trackedFiles) {
    const cur = hashFileOnDisk(tf.absPath)
    const drifted = cur.exists !== tf.existsAtLastTouch || (cur.exists && cur.hash !== tf.diskHash)
    if (drifted) {
      driftCount++
      staleLines.push(
        `- FILE STALE / MODIFIED ON DISK (MUST RE-READ before trusting old values): ${tf.relPath}`
      )
    } else if (tf.edited) {
      editedLines.push(`- FILE EDITED & ALIGNED ON DISK (DONE — do not redo): ${tf.relPath}`)
    } else {
      alignedLines.push(`- FILE ALIGNED (unchanged since read): ${tf.relPath}`)
    }
  }
  lines.push(...staleLines, ...editedLines, ...alignedLines)
  const liveRepoHash = computeTrackedRepoHash(trackedFiles)
  for (const tc of trackedCmds.slice(-10)) {
    if (isExternalOrReadOnlyShellCommand(tc.command)) {
      lines.push(
        `- CMD RECORDED (external/read-only, exit=${tc.exitOk ? "OK" : "ERR"}): \`${tc.command}\``
      )
      continue
    }
    const superseded = tc.editEpoch !== currentEditEpoch || tc.repoHash !== liveRepoHash || driftCount > 0
    if (superseded) {
      lines.push(
        `- CMD SUPERSEDED / INVALIDATED (workspace changed after run — MUST RE-RUN before claiming pass): \`${tc.command}\` (prior exit=${tc.exitOk ? "OK" : "ERR"})`
      )
    } else {
      lines.push(
        `- CMD VALID (workspace unchanged, exit=${tc.exitOk ? "OK" : "ERR"}): \`${tc.command}\``
      )
    }
  }
  return { report: lines.join("\n"), driftCount }
}

// Working-Set Context Compiler (#14176) — ported directly from `#authority openagents/core/compaction.coax`
export const POST_COMPACT_MAX_FILES = 5
export const POST_COMPACT_FILE_TOK_CAP = 5000
export const POST_COMPACT_TOTAL_TOK_BUDGET = 50_000
const OAC_MAX_FILE_DISK_CAP = 524_288

const BINARY_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".pdf", ".zip", ".tar", ".gz",
  ".wasm", ".o", ".a", ".so", ".dylib", ".gguf", ".bin", ".mp3", ".mp4", ".mov", ".woff", ".woff2", ".ttf"
])

export interface WorkingSetCandidate {
  readonly relPath: string
  readonly absPath: string
  readonly tokens: number
  readonly dirtyGit: boolean
  readonly edited: boolean
  readonly editCount: number
  readonly recencySeq: number
  readonly excluded: boolean
}

export const scoreWorkingSetCandidate = (c: WorkingSetCandidate): number => {
  let score = 0
  if (c.dirtyGit) score += 100_000
  if (c.edited) score += 50_000
  const ec = Math.max(0, Math.min(100, c.editCount))
  score += ec * 100
  const rs = Math.max(0, Math.min(9999, c.recencySeq))
  score += rs
  return score
}

export const restoreBudgetForWindow = (ctxWin: number, isSkills = false): number => {
  const full = isSkills ? 25_000 : POST_COMPACT_TOTAL_TOK_BUDGET
  if (ctxWin <= 0) return full
  const scaled = Math.floor(ctxWin / (isSkills ? 8 : 4))
  return Math.min(scaled, full)
}

export const restoreItemCap = (totalBudget: number, maxItems: number, baseCap: number): number => {
  if (totalBudget <= 0 || maxItems <= 0 || baseCap <= 0) return 0
  const share = Math.max(1, Math.floor(totalBudget / maxItems))
  return Math.min(share, baseCap)
}

export const parseGitPorcelainPaths = (raw: string, maxPaths = 32): Array<string> => {
  if (!raw) return []
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const line of raw.split(/\r?\n/)) {
    if (out.length >= maxPaths) break
    if (line.length < 4) continue
    const x = line[0]!
    const y = line[1]!
    if (x === "D" || y === "D" || x === "!" || line[2] !== " ") continue
    let p = line.slice(3).trim()
    const arrow = p.indexOf(" -> ")
    if (arrow >= 0) p = p.slice(arrow + 4)
    if (p.startsWith('"') && p.endsWith('"') && p.length >= 2) p = p.slice(1, -1)
    p = p.replace(/^\.\//, "")
    if (!p || p.endsWith("/") || seen.has(p)) continue
    seen.add(p)
    out.push(p)
  }
  return out
}

export const collectGitDirtyPaths = (cwd: string, maxPaths = 32): Array<string> => {
  if (!cwd) return []
  try {
    const raw = execFileSync("git", ["--no-optional-locks", "status", "--porcelain"], {
      cwd,
      encoding: "utf8",
      timeout: 1200,
      maxBuffer: 64 * 1024,
      stdio: ["ignore", "pipe", "ignore"]
    })
    return parseGitPorcelainPaths(raw, maxPaths)
  } catch {
    return []
  }
}

const isExcludedWorkingFile = (rel: string): boolean => {
  if (!rel) return true
  const norm = rel.replace(/\\/g, "/")
  if (norm.startsWith(".git/") || norm.includes("/.git/")) return true
  if (norm.startsWith(".openagents/memory/") || norm.includes("/.openagents/memory/")) return true
  if (norm.endsWith("MEMORY.md") || norm.endsWith("/events.jsonl")) return true
  if (BINARY_EXTS.has(path.extname(norm).toLowerCase())) return true
  return false
}

const probeTextFileTokens = (absPath: string): number => {
  try {
    const st = fs.statSync(absPath)
    if (!st.isFile() || st.size <= 0 || st.size > OAC_MAX_FILE_DISK_CAP) return 0
    const fd = fs.openSync(absPath, "r")
    try {
      const sample = Buffer.alloc(Math.min(4096, st.size))
      const n = fs.readSync(fd, sample, 0, sample.length, 0)
      for (let i = 0; i < n; i++) {
        if (sample[i] === 0) return 0 // binary NUL byte
      }
    } finally {
      fs.closeSync(fd)
    }
    return Math.max(1, Math.floor((st.size + 2) / 3))
  } catch {
    return 0
  }
}

export const planPostCompactRestore = (
  cands: ReadonlyArray<WorkingSetCandidate>,
  maxItems = POST_COMPACT_MAX_FILES,
  perItemCap = POST_COMPACT_FILE_TOK_CAP,
  totalBudget = POST_COMPACT_TOTAL_TOK_BUDGET
): Array<{ readonly candidate: WorkingSetCandidate; readonly allocTokens: number }> => {
  if (perItemCap <= 0 || totalBudget <= 0 || maxItems <= 0) return []
  const indexed = cands
    .map((candidate, idx) => ({ candidate, idx, score: scoreWorkingSetCandidate(candidate) }))
    .filter((x) => !x.candidate.excluded && x.candidate.tokens > 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)

  const selected: Array<{ readonly candidate: WorkingSetCandidate; readonly allocTokens: number }> = []
  let budgetUsed = 0
  for (const item of indexed) {
    if (selected.length >= maxItems) break
    const alloc = Math.min(item.candidate.tokens, perItemCap)
    if (budgetUsed + alloc > totalBudget) continue
    selected.push({ candidate: item.candidate, allocTokens: alloc })
    budgetUsed += alloc
  }
  return selected
}

/**
 * Re-reads fresh on-disk contents of top-ranked working-set files (dirty git paths & session-edited
 * files prioritized ahead of read-only files) and emits `# Restored Working Set (Post-Compaction)`.
 * Ported from `oac_emit_post_compact_working_set` (`#14176`).
 */
export const buildPostCompactWorkingSetSection = (opts: {
  readonly cwd: string
  readonly trackedFiles: ReadonlyArray<TrackedWorkspaceFile>
  readonly contextWindowTokens: number
  readonly maxBytes?: number | undefined
  readonly gitPorcelainOverride?: string | undefined
  readonly initialDirtyPaths?: ReadonlySet<string> | ReadonlyArray<string> | undefined
}): { readonly section: string; readonly restoredFiles: number } => {
  if (!opts.cwd || !fs.existsSync(opts.cwd)) return { section: "", restoredFiles: 0 }
  const winBudget = restoreBudgetForWindow(opts.contextWindowTokens, false)
  const maxBytes = opts.maxBytes ?? Math.min(24_000, Math.max(2048, winBudget * 3 + 512))
  if (maxBytes < 240) return { section: "", restoredFiles: 0 }
  const dirtyPaths =
    opts.gitPorcelainOverride !== undefined
      ? parseGitPorcelainPaths(opts.gitPorcelainOverride)
      : collectGitDirtyPaths(opts.cwd)
  const dirtySet = new Set(dirtyPaths.map((p) => p.replace(/\\/g, "/").replace(/^\.\//, "")))
  const initialDirtySet =
    opts.initialDirtyPaths !== undefined
      ? new Set([...opts.initialDirtyPaths].map((p) => p.replace(/\\/g, "/").replace(/^\.\//, "")))
      : null

  const byRel = new Map<string, WorkingSetCandidate>()
  for (const tf of opts.trackedFiles) {
    const rel = tf.relPath.replace(/\\/g, "/").replace(/^\.\//, "")
    if (!rel || byRel.has(rel)) continue
    const excluded = isExcludedWorkingFile(rel)
    const tokens = excluded ? 0 : probeTextFileTokens(tf.absPath)
    const isSessionDirty = dirtySet.has(rel) && (!initialDirtySet || !initialDirtySet.has(rel) || tf.edited)
    byRel.set(rel, {
      relPath: rel,
      absPath: tf.absPath,
      tokens,
      dirtyGit: isSessionDirty,
      edited: tf.edited,
      editCount: tf.editCount,
      recencySeq: tf.recencySeq,
      excluded: excluded || tokens <= 0
    })
  }
  for (const dp of dirtyPaths) {
    const rel = dp.replace(/\\/g, "/").replace(/^\.\//, "")
    if (!rel || byRel.has(rel)) continue
    // Exclude unrelated pre-existing dirty files that existed before this session started (#14223).
    if (initialDirtySet && initialDirtySet.has(rel)) continue
    const abs = path.resolve(opts.cwd, rel)
    const excluded = isExcludedWorkingFile(rel)
    const tokens = excluded ? 0 : probeTextFileTokens(abs)
    byRel.set(rel, {
      relPath: rel,
      absPath: abs,
      tokens,
      dirtyGit: true,
      edited: false,
      editCount: 0,
      recencySeq: 0,
      excluded: excluded || tokens <= 0
    })
  }

  const availTok = Math.max(64, Math.floor((maxBytes * 7) / 24))
  const fileBudget = Math.min(winBudget, availTok)
  const itemCap = restoreItemCap(fileBudget, POST_COMPACT_MAX_FILES, POST_COMPACT_FILE_TOK_CAP)
  const planned = planPostCompactRestore([...byRel.values()], POST_COMPACT_MAX_FILES, itemCap, fileBudget)
  if (planned.length === 0) return { section: "", restoredFiles: 0 }

  const chunks: Array<string> = [
    "# Restored Working Set (Post-Compaction)",
    "Fresh on-disk contents of your highest-priority active files (dirty/edited ranked first). Use these directly instead of re-reading unchanged files:"
  ]
  let usedBytes = chunks.join("\n").length
  let restoredFiles = 0

  for (const { candidate, allocTokens } of planned) {
    if (usedBytes + 160 >= maxBytes) break
    let raw = ""
    try {
      raw = fs.readFileSync(candidate.absPath, "utf8")
    } catch {
      continue
    }
    if (raw.includes("\0")) continue
    const tags: Array<string> = []
    if (candidate.dirtyGit) tags.push("dirty")
    if (candidate.edited) tags.push(candidate.editCount > 1 ? `edited x${candidate.editCount}` : "edited")
    if (tags.length === 0) tags.push("active")
    const header = `\n## File: ${candidate.relPath} [${tags.join(", ")}, ~${allocTokens} tok]\n\`\`\`\n`
    const truncNote = "\n... [truncated to per-file post-compact budget; use read with offset/limit for remaining lines]"
    const footer = "\n```"
    const overhead = header.length + truncNote.length + footer.length + 2
    const remChars = maxBytes - usedBytes - overhead
    if (remChars < 48) break
    const wantChars = Math.max(1, Math.min(allocTokens * 3, remChars))
    const truncated = raw.length > wantChars
    let snippet = truncated ? raw.slice(0, wantChars) : raw
    if (truncated) {
      const nl = snippet.lastIndexOf("\n")
      if (nl >= Math.floor(snippet.length * 0.75)) snippet = snippet.slice(0, nl + 1)
    }
    const block = [
      "",
      `## File: ${candidate.relPath} [${tags.join(", ")}, ~${allocTokens} tok]`,
      "```",
      snippet.endsWith("\n") ? snippet.slice(0, -1) : snippet,
      ...(truncated
        ? ["... [truncated to per-file post-compact budget; use read with offset/limit for remaining lines]"]
        : []),
      "```"
    ].join("\n")
    if (usedBytes + block.length + 1 > maxBytes) break
    chunks.push(block)
    usedBytes += block.length + 1
    restoredFiles++
  }

  return restoredFiles > 0 ? { section: chunks.join("\n"), restoredFiles } : { section: "", restoredFiles: 0 }
}

// ============================================================================
// 10. Query-Scoped `.library/` & Predecessor Handoff Recall (`#14176`)
// ============================================================================

const OAC_MAX_RECALL_BYTES = 2400

interface KnowledgeDocHit {
  readonly kind: "handoff" | "library"
  readonly relPath: string
  readonly title: string
  readonly threadId: string
  readonly startLine: number
  readonly endLine: number
  readonly snippet: string
  readonly score: number
}

const collectKnowledgeFiles = (cwd: string, env: Readonly<Record<string, string | undefined>>): Array<{ readonly kind: "handoff" | "library"; readonly absPath: string; readonly relPath: string }> => {
  const out: Array<{ readonly kind: "handoff" | "library"; readonly absPath: string; readonly relPath: string }> = []
  const seen = new Set<string>()
  const walk = (dir: string, kind: "handoff" | "library", depth = 0) => {
    if (depth > 4 || out.length >= 64 || !fs.existsSync(dir)) return
    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const ent of entries) {
      if (out.length >= 64) break
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        if (ent.name === "handoffs") walk(full, "handoff", depth + 1)
        else if (!ent.name.startsWith(".")) walk(full, kind, depth + 1)
      } else if (ent.isFile() && /\.(md|txt|json)$/i.test(ent.name) && !seen.has(full)) {
        seen.add(full)
        out.push({ kind, absPath: full, relPath: path.relative(cwd, full).replace(/\\/g, "/") })
      }
    }
  }

  walk(path.join(cwd, ".openagents", "handoffs"), "handoff")
  walk(path.join(cwd, ".library", "handoffs"), "handoff")
  walk(path.join(cwd, ".library"), "library")

  const extra = (env["OA_HANDOFF_PATHS"] ?? "").trim()
  if (extra) {
    for (const raw of extra.split(path.delimiter).map((s) => s.trim()).filter(Boolean)) {
      const abs = path.isAbsolute(raw) ? raw : path.resolve(cwd, raw)
      if (seen.has(abs) || !fs.existsSync(abs)) continue
      try {
        if (fs.statSync(abs).isDirectory()) walk(abs, "handoff")
        else {
          seen.add(abs)
          out.push({ kind: "handoff", absPath: abs, relPath: path.relative(cwd, abs).replace(/\\/g, "/") })
        }
      } catch {
        // ignore unreadable path
      }
    }
  }
  return out
}

/**
 * Bounded (<= 2400B) query-scoped on-demand recall from `.library/` and predecessor thread handoffs
 * (`.openagents/handoffs/`, `.library/handoffs/`, `OA_HANDOFF_PATHS`). Ported from `#14176`.
 */
export const buildQueryKnowledgeRecall = (
  cwd: string,
  query: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  maxBytes = OAC_MAX_RECALL_BYTES
): string => {
  if (!cwd || query.trim().length < 4 || maxBytes < 320) return ""
  const files = collectKnowledgeFiles(cwd, env)
  if (files.length === 0) return ""

  const terms = [...new Set(
    query
      .toLowerCase()
      .split(/[^a-z0-9_.-]+/)
      .filter((t) => t.length >= 3 && !DEP_STOPWORDS.has(t))
  )]
  if (terms.length === 0) return ""

  const hits: Array<KnowledgeDocHit> = []
  for (const f of files) {
    let body = ""
    try {
      const st = fs.statSync(f.absPath)
      if (!st.isFile() || st.size === 0 || st.size > 128 * 1024) continue
      body = fs.readFileSync(f.absPath, "utf8")
    } catch {
      continue
    }
    const lines = body.split(/\r?\n/)
    const titleLine = lines.find((l) => /^#\s+/.test(l))?.replace(/^#\s+/, "").trim() ?? path.basename(f.relPath)
    const threadMatch = body.match(/thread_id\s*[:=]\s*([A-Za-z0-9_.-]+)/i)
    const threadId = threadMatch?.[1] ?? ""

    // Score sliding 8-line chunks so we return tight line-numbered provenance snippets
    let bestScore = 0
    let bestStart = 0
    for (let i = 0; i < lines.length; i += 4) {
      const chunk = lines.slice(i, i + 8).join("\n").toLowerCase()
      let score = 0
      for (const term of terms) {
        if (chunk.includes(term)) score += 2
        if (titleLine.toLowerCase().includes(term) || f.relPath.toLowerCase().includes(term)) score += 1
      }
      if (score > bestScore) {
        bestScore = score
        bestStart = i
      }
    }
    if (bestScore > 0) {
      const end = Math.min(lines.length, bestStart + 8)
      const snippet = lines.slice(bestStart, end).join(" ").replace(/\s+/g, " ").trim().slice(0, 340)
      hits.push({
        kind: f.kind,
        relPath: f.relPath,
        title: titleLine.slice(0, 80),
        threadId,
        startLine: bestStart + 1,
        endLine: Math.max(bestStart + 1, end),
        snippet,
        score: bestScore
      })
    }
  }

  const handoffHits = hits.filter((h) => h.kind === "handoff").sort((a, b) => b.score - a.score).slice(0, 2)
  const libHits = hits.filter((h) => h.kind === "library").sort((a, b) => b.score - a.score).slice(0, 2)
  const chosen = [...handoffHits, ...libHits]
  if (chosen.length === 0) return ""

  const cap = Math.min(maxBytes, OAC_MAX_RECALL_BYTES)
  const outLines: Array<string> = [
    "# Relevant Project Knowledge & Predecessor Handoffs (Query-Scoped Recall)",
    "(Bounded on-demand recall from `.library/` & handoffs; use `read` for full documents.)"
  ]
  let used = outLines.join("\n").length
  for (const h of chosen) {
    const meta = [h.kind, ...(h.threadId ? [`thread_id=${h.threadId}`] : []), ...(h.title ? [h.title] : [])].join(" | ")
    const prefix = `- [${meta}] ${h.relPath}:${h.startLine}-${h.endLine}: `
    const rem = cap - used - prefix.length - 4
    if (rem < 40) break
    const line = `${prefix}${h.snippet.slice(0, rem)}`
    outLines.push(line)
    used += line.length + 1
  }
  return outLines.length > 2 ? outLines.join("\n") : ""
}

