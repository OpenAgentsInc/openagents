/**
 * Real GitHub write operations for Sarah voice coding on `/sarah`:
 * - `editGitHubRepoFile`: create/update file on an existing or auto-created branch via GitHub Contents API
 * - `createGitHubPullRequest`: open a real GitHub pull request
 * - `mergeGitHubPullRequest`: merge an open GitHub pull request
 */
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  inspectGitHubRepoCode,
  normalizeGitHubRepoSlug,
  type SarahRepoCodeView
} from "./SarahRepoAndArchive.ts"

const GITHUB_API_BASE = "https://api.github.com"
const WRITE_TIMEOUT_MS = 12_000

interface GitHubJsonResult {
  readonly status: number
  readonly ok: boolean
  readonly data: Record<string, unknown> | null
  readonly message: string | null
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "User-Agent": "OpenAgents-Sarah-VoiceCode/1.0",
    "X-GitHub-Api-Version": "2022-11-28"
  }
}

async function githubRequestJson(options: {
  readonly fetchFn: typeof fetch
  readonly token: string
  readonly method: "GET" | "POST" | "PUT"
  readonly url: string
  readonly body?: Record<string, unknown> | undefined
}): Promise<GitHubJsonResult> {
  try {
    const res = await options.fetchFn(options.url, {
      method: options.method,
      headers: {
        ...githubHeaders(options.token),
        ...(options.body ? { "Content-Type": "application/json" } : {})
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(WRITE_TIMEOUT_MS)
    })
    const text = await res.text()
    let data: Record<string, unknown> | null = null
    if (text.trim().length > 0) {
      try {
        const parsed = JSON.parse(text) as unknown
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          data = parsed as Record<string, unknown>
        }
      } catch (err) {
        recordNonFatalError("web/sarah-github-write", err, "parse-github-json")
      }
    }
    const msg =
      typeof data?.["message"] === "string" && data["message"].trim().length > 0
        ? data["message"].trim()
        : null
    return { status: res.status, ok: res.ok, data, message: msg }
  } catch (err) {
    recordNonFatalError("web/sarah-github-write", err, "github-request")
    return {
      status: 0,
      ok: false,
      data: null,
      message: err instanceof Error ? err.message : "GitHub network request failed."
    }
  }
}

function sanitizeRepoFilePath(raw: string): string | null {
  const cleaned = raw.trim().replace(/^\/+/, "").replace(/\\/g, "/")
  if (!cleaned || cleaned.includes("\0")) return null
  const normalized = path.posix.normalize(cleaned)
  if (normalized === "." || normalized === ".." || normalized.startsWith("../") || normalized.startsWith("/")) {
    return null
  }
  return normalized
}

function sanitizeBranchName(raw: string): string | null {
  const cleaned = raw.trim().replace(/^refs\/heads\//, "")
  if (!cleaned || cleaned.length > 120) return null
  if (/[\s~^:?*\[\\]/.test(cleaned) || cleaned.includes("..") || cleaned.startsWith("/") || cleaned.endsWith("/")) {
    return null
  }
  return cleaned
}

function encodeRepoPath(filePath: string): string {
  return filePath.split("/").map(encodeURIComponent).join("/")
}

interface DiffOp {
  readonly kind: "ctx" | "add" | "del"
  readonly oldLine: number | null
  readonly newLine: number | null
  readonly text: string
}

/**
 * Generates an exact unified git diff (`@@ -a,b +c,d @@`) with 3 lines of context
 * using prefix/suffix trimming + exact LCS over the changed middle window.
 */
export function buildUnifiedDiffPatch(
  filePath: string,
  before: string,
  after: string,
  contextLines = 3
): { readonly patch: string; readonly added: number; readonly removed: number } {
  const splitDiffLines = (text: string): Array<string> => {
    if (!text) return []
    const norm = text.replace(/\r\n/g, "\n")
    return norm.endsWith("\n") ? norm.slice(0, -1).split("\n") : norm.split("\n")
  }
  const oldLines = splitDiffLines(before)
  const newLines = splitDiffLines(after)

  let prefix = 0
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1
  }

  let suffix = 0
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const oldMid = oldLines.slice(prefix, oldLines.length - suffix)
  const newMid = newLines.slice(prefix, newLines.length - suffix)

  const ops: Array<DiffOp> = []
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ kind: "ctx", oldLine: i + 1, newLine: i + 1, text: oldLines[i]! })
  }

  // Exact DP LCS when middle slice fits comfortably in memory; fallback to block replace for massive rewrites.
  const m = oldMid.length
  const n = newMid.length
  if (m === 0 && n === 0) {
    // identical
  } else if (m * n <= 250_000) {
    const stride = n + 1
    const dp = new Uint32Array((m + 1) * stride)
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (oldMid[i] === newMid[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)]! + 1
        } else {
          const a = dp[(i + 1) * stride + j]!
          const b = dp[i * stride + (j + 1)]!
          dp[i * stride + j] = a >= b ? a : b
        }
      }
    }
    let i = 0
    let j = 0
    while (i < m || j < n) {
      if (i < m && j < n && oldMid[i] === newMid[j]) {
        ops.push({ kind: "ctx", oldLine: prefix + i + 1, newLine: prefix + j + 1, text: oldMid[i]! })
        i += 1
        j += 1
      } else if (i < m && (j >= n || dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!)) {
        ops.push({ kind: "del", oldLine: prefix + i + 1, newLine: null, text: oldMid[i]! })
        i += 1
      } else if (j < n) {
        ops.push({ kind: "add", oldLine: null, newLine: prefix + j + 1, text: newMid[j]! })
        j += 1
      }
    }
  } else {
    for (let i = 0; i < m; i += 1) {
      ops.push({ kind: "del", oldLine: prefix + i + 1, newLine: null, text: oldMid[i]! })
    }
    for (let j = 0; j < n; j += 1) {
      ops.push({ kind: "add", oldLine: null, newLine: prefix + j + 1, text: newMid[j]! })
    }
  }

  for (let s = 0; s < suffix; s += 1) {
    const oi = oldLines.length - suffix + s
    const ni = newLines.length - suffix + s
    ops.push({ kind: "ctx", oldLine: oi + 1, newLine: ni + 1, text: oldLines[oi]! })
  }

  let added = 0
  let removed = 0
  const changeIndices: Array<number> = []
  for (let idx = 0; idx < ops.length; idx += 1) {
    const op = ops[idx]!
    if (op.kind === "add") {
      added += 1
      changeIndices.push(idx)
    } else if (op.kind === "del") {
      removed += 1
      changeIndices.push(idx)
    }
  }

  if (changeIndices.length === 0) {
    return { patch: "", added: 0, removed: 0 }
  }

  // Merge change windows into hunks with `contextLines` padding.
  const hunks: Array<{ start: number; end: number }> = []
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextLines)
    const end = Math.min(ops.length - 1, idx + contextLines)
    const prev = hunks[hunks.length - 1]
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end)
    } else {
      hunks.push({ start, end })
    }
  }

  const out: Array<string> = [`--- a/${filePath}`, `+++ b/${filePath}`]
  for (const hunk of hunks) {
    const slice = ops.slice(hunk.start, hunk.end + 1)
    let oldCount = 0
    let newCount = 0
    let oldStart: number | null = null
    let newStart: number | null = null
    for (const op of slice) {
      if (op.kind !== "add") {
        if (oldStart === null && op.oldLine !== null) oldStart = op.oldLine
        oldCount += 1
      }
      if (op.kind !== "del") {
        if (newStart === null && op.newLine !== null) newStart = op.newLine
        newCount += 1
      }
    }
    const os = oldStart ?? 0
    const ns = newStart ?? 0
    out.push(`@@ -${os},${oldCount} +${ns},${newCount} @@`)
    for (const op of slice) {
      const prefixChar = op.kind === "add" ? "+" : op.kind === "del" ? "-" : " "
      out.push(`${prefixChar}${op.text}`)
    }
  }

  return {
    patch: out.join("\n").slice(0, 24_000),
    added,
    removed
  }
}

export function formatNumberedCodePreview(
  content: string,
  startLine = 1,
  maxChars = 6_500
): { readonly text: string; readonly totalLines: number; readonly shownFrom: number; readonly shownTo: number; readonly truncated: boolean } {
  const lines = content.split(/\r?\n/)
  const from = Math.max(1, Math.min(lines.length || 1, Math.floor(startLine)))
  const out: Array<string> = []
  let charCount = 0
  let lastShown = from - 1
  for (let i = from - 1; i < lines.length; i += 1) {
    const formatted = `${i + 1}: ${lines[i] ?? ""}`
    if (out.length > 0 && charCount + formatted.length + 1 > maxChars) {
      break
    }
    out.push(formatted)
    charCount += formatted.length + 1
    lastShown = i + 1
  }
  return {
    text: out.join("\n"),
    totalLines: lines.length,
    shownFrom: from,
    shownTo: Math.max(from, lastShown),
    truncated: lastShown < lines.length
  }
}

export type EditGitHubRepoFileResult =
  | {
      readonly ok: true
      readonly repoSlug: string
      readonly branch: string
      readonly createdBranch: boolean
      readonly filePath: string
      readonly commitSha: string
      readonly commitUrl: string
      readonly commitMessage: string
      readonly updatedContent: string
      readonly patch: string
      readonly linesAdded: number
      readonly linesRemoved: number
    }
  | {
      readonly ok: false
      readonly needsGitHubAuth?: boolean | undefined
      readonly error: string
    }

export async function editGitHubRepoFile(options: {
  readonly repoSlug: string
  readonly filePath: string
  readonly targetText?: string | null | undefined
  readonly startLine?: number | null | undefined
  readonly endLine?: number | null | undefined
  readonly replacementText: string
  readonly commitMessage?: string | null | undefined
  readonly branch?: string | null | undefined
  readonly baseBranch?: string | null | undefined
  readonly githubAccessToken?: string | null | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<EditGitHubRepoFileResult> {
  if (!options.githubAccessToken || !options.githubAccessToken.trim()) {
    return {
      ok: false,
      needsGitHubAuth: true,
      error: "GitHub isn't connected yet. Click Connect GitHub in the side panel so I can push edits."
    }
  }
  const parsed = normalizeGitHubRepoSlug(options.repoSlug)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  const cleanPath = sanitizeRepoFilePath(options.filePath)
  if (!cleanPath) return { ok: false, error: "Invalid file path." }

  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const token = options.githubAccessToken.trim()
  const repoUrl = `${GITHUB_API_BASE}/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`

  const repoMeta = await githubRequestJson({ fetchFn, token, method: "GET", url: repoUrl })
  if (!repoMeta.ok) {
    return {
      ok: false,
      needsGitHubAuth: repoMeta.status === 401,
      error: repoMeta.message
        ? `Could not access ${parsed.slug}: ${repoMeta.message}`
        : `Could not access ${parsed.slug} (HTTP ${repoMeta.status}).`
    }
  }
  const defaultBranch =
    typeof repoMeta.data?.["default_branch"] === "string" && repoMeta.data["default_branch"].trim()
      ? repoMeta.data["default_branch"].trim()
      : "main"

  const requestedBranch = options.branch?.trim() ? sanitizeBranchName(options.branch) : null
  if (options.branch?.trim() && !requestedBranch) {
    return { ok: false, error: "Invalid branch name." }
  }
  const targetBranch = requestedBranch ?? defaultBranch
  const baseBranch = (options.baseBranch?.trim() && sanitizeBranchName(options.baseBranch)) || defaultBranch

  let createdBranch = false
  if (targetBranch !== defaultBranch) {
    const refCheck = await githubRequestJson({
      fetchFn,
      token,
      method: "GET",
      url: `${repoUrl}/git/ref/heads/${encodeRepoPath(targetBranch)}`
    })
    if (refCheck.status === 404) {
      const baseRef = await githubRequestJson({
        fetchFn,
        token,
        method: "GET",
        url: `${repoUrl}/git/ref/heads/${encodeRepoPath(baseBranch)}`
      })
      const baseSha =
        baseRef.data?.["object"] && typeof (baseRef.data["object"] as Record<string, unknown>)["sha"] === "string"
          ? ((baseRef.data["object"] as Record<string, unknown>)["sha"] as string)
          : null
      if (!baseRef.ok || !baseSha) {
        return {
          ok: false,
          error: `Could not read base branch '${baseBranch}' to create '${targetBranch}'.`
        }
      }
      const createRef = await githubRequestJson({
        fetchFn,
        token,
        method: "POST",
        url: `${repoUrl}/git/refs`,
        body: { ref: `refs/heads/${targetBranch}`, sha: baseSha }
      })
      if (!createRef.ok) {
        return {
          ok: false,
          needsGitHubAuth: createRef.status === 401,
          error: createRef.message
            ? `Failed to create branch '${targetBranch}': ${createRef.message}`
            : `Failed to create branch '${targetBranch}' (HTTP ${createRef.status}).`
        }
      }
      createdBranch = true
    } else if (!refCheck.ok) {
      return {
        ok: false,
        needsGitHubAuth: refCheck.status === 401,
        error: refCheck.message ?? `Could not check branch '${targetBranch}'.`
      }
    }
  }

  const contentsUrl = `${repoUrl}/contents/${encodeRepoPath(cleanPath)}`
  const existingRes = await githubRequestJson({
    fetchFn,
    token,
    method: "GET",
    url: `${contentsUrl}?ref=${encodeURIComponent(targetBranch)}`
  })

  let existingSha: string | null = null
  let originalContent = ""
  if (existingRes.ok && existingRes.data) {
    existingSha = typeof existingRes.data["sha"] === "string" ? existingRes.data["sha"] : null
    const b64 = typeof existingRes.data["content"] === "string" ? existingRes.data["content"] : ""
    if (b64) {
      originalContent = Buffer.from(b64.replace(/\s+/g, ""), "base64").toString("utf8")
    }
  } else if (existingRes.status !== 404) {
    return {
      ok: false,
      needsGitHubAuth: existingRes.status === 401,
      error: existingRes.message ?? `Could not read ${cleanPath} on ${targetBranch}.`
    }
  }

  const targetText = options.targetText ?? null
  let updatedContent: string
  if (targetText !== null && targetText.length > 0) {
    if (!existingSha) {
      return {
        ok: false,
        error: `${cleanPath} does not exist on ${targetBranch}. Omit targetText to create it.`
      }
    }
    const idx = originalContent.indexOf(targetText)
    if (idx >= 0) {
      const secondIdx = originalContent.indexOf(targetText, idx + targetText.length)
      if (secondIdx >= 0) {
        return {
          ok: false,
          error: `targetText matched multiple places in ${cleanPath}. Include one more surrounding line or pass startLine/endLine.`
        }
      }
      updatedContent =
        originalContent.slice(0, idx) + options.replacementText + originalContent.slice(idx + targetText.length)
    } else {
      const normOrig = originalContent.replace(/\r\n/g, "\n")
      const normTarget = targetText.replace(/\r\n/g, "\n")
      const normIdx = normOrig.indexOf(normTarget)
      if (normIdx < 0) {
        return {
          ok: false,
          error: `targetText didn't match ${cleanPath} (${originalContent.split(/\r?\n/).length} lines). Inspect the exact lines or pass startLine/endLine.`
        }
      }
      updatedContent =
        normOrig.slice(0, normIdx) +
        options.replacementText.replace(/\r\n/g, "\n") +
        normOrig.slice(normIdx + normTarget.length)
    }
  } else if (typeof options.startLine === "number" && Number.isFinite(options.startLine) && options.startLine >= 1) {
    if (!existingSha) {
      return { ok: false, error: `${cleanPath} does not exist on ${targetBranch}.` }
    }
    const lines = originalContent.split(/\r?\n/)
    const startIdx = Math.max(0, Math.min(lines.length, Math.floor(options.startLine) - 1))
    const rawEnd =
      typeof options.endLine === "number" && Number.isFinite(options.endLine)
        ? Math.floor(options.endLine)
        : Math.floor(options.startLine)
    const endIdx = Math.max(startIdx, Math.min(lines.length, rawEnd))
    const replacementLines = options.replacementText.length > 0 ? options.replacementText.replace(/\r\n/g, "\n").split("\n") : []
    lines.splice(startIdx, endIdx - startIdx, ...replacementLines)
    updatedContent = lines.join("\n")
  } else {
    updatedContent = options.replacementText
  }

  if (existingSha && updatedContent === originalContent) {
    return { ok: false, error: `No changes to commit in ${cleanPath}.` }
  }

  const commitMessage =
    options.commitMessage?.trim() ||
    `chore(sarah): update ${path.posix.basename(cleanPath)}`

  const putRes = await githubRequestJson({
    fetchFn,
    token,
    method: "PUT",
    url: contentsUrl,
    body: {
      message: commitMessage,
      content: Buffer.from(updatedContent, "utf8").toString("base64"),
      branch: targetBranch,
      ...(existingSha ? { sha: existingSha } : {})
    }
  })

  if (!putRes.ok) {
    return {
      ok: false,
      needsGitHubAuth: putRes.status === 401,
      error: putRes.message
        ? `GitHub commit failed: ${putRes.message}`
        : `GitHub commit failed (HTTP ${putRes.status}).`
    }
  }

  const commitObj =
    putRes.data?.["commit"] && typeof putRes.data["commit"] === "object"
      ? (putRes.data["commit"] as Record<string, unknown>)
      : null
  const commitSha = typeof commitObj?.["sha"] === "string" ? commitObj["sha"] : ""
  const commitUrl =
    typeof commitObj?.["html_url"] === "string"
      ? commitObj["html_url"]
      : `https://github.com/${parsed.slug}/commit/${commitSha}`
  const diff = buildUnifiedDiffPatch(cleanPath, originalContent, updatedContent)

  return {
    ok: true,
    repoSlug: parsed.slug,
    branch: targetBranch,
    createdBranch,
    filePath: cleanPath,
    commitSha,
    commitUrl,
    commitMessage,
    updatedContent,
    patch: diff.patch,
    linesAdded: diff.added,
    linesRemoved: diff.removed
  }
}

export type CreateGitHubPrResult =
  | {
      readonly ok: true
      readonly repoSlug: string
      readonly prNumber: number
      readonly prUrl: string
      readonly title: string
      readonly headBranch: string
      readonly baseBranch: string
      readonly state: "open"
    }
  | {
      readonly ok: false
      readonly needsGitHubAuth?: boolean | undefined
      readonly error: string
    }

export async function createGitHubPullRequest(options: {
  readonly repoSlug: string
  readonly headBranch: string
  readonly baseBranch?: string | null | undefined
  readonly title: string
  readonly body?: string | null | undefined
  readonly githubAccessToken?: string | null | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<CreateGitHubPrResult> {
  if (!options.githubAccessToken || !options.githubAccessToken.trim()) {
    return {
      ok: false,
      needsGitHubAuth: true,
      error: "GitHub isn't connected yet. Click Connect GitHub in the side panel first."
    }
  }
  const parsed = normalizeGitHubRepoSlug(options.repoSlug)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  const head = sanitizeBranchName(options.headBranch)
  if (!head) return { ok: false, error: "Invalid headBranch." }

  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const token = options.githubAccessToken.trim()
  const repoUrl = `${GITHUB_API_BASE}/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`

  let base = options.baseBranch?.trim() ? sanitizeBranchName(options.baseBranch) : null
  if (!base) {
    const repoMeta = await githubRequestJson({ fetchFn, token, method: "GET", url: repoUrl })
    base =
      typeof repoMeta.data?.["default_branch"] === "string" && repoMeta.data["default_branch"].trim()
        ? repoMeta.data["default_branch"].trim()
        : "main"
  }
  if (head === base) {
    return { ok: false, error: `headBranch ('${head}') must be different from baseBranch ('${base}').` }
  }

  const title = options.title.trim() || `Update from Sarah (${head})`
  const createRes = await githubRequestJson({
    fetchFn,
    token,
    method: "POST",
    url: `${repoUrl}/pulls`,
    body: {
      title,
      head,
      base,
      body: options.body?.trim() || "Created via Sarah voice coding on OpenAgents."
    }
  })

  if (createRes.ok && createRes.data && typeof createRes.data["number"] === "number") {
    return {
      ok: true,
      repoSlug: parsed.slug,
      prNumber: createRes.data["number"],
      prUrl:
        typeof createRes.data["html_url"] === "string"
          ? createRes.data["html_url"]
          : `https://github.com/${parsed.slug}/pull/${createRes.data["number"]}`,
      title: typeof createRes.data["title"] === "string" ? createRes.data["title"] : title,
      headBranch: head,
      baseBranch: base,
      state: "open"
    }
  }

  // If a PR already exists for this branch, look it up and return it cleanly.
  if (createRes.status === 422) {
    try {
      const existingListRes = await fetchFn(
        `${repoUrl}/pulls?head=${encodeURIComponent(`${parsed.owner}:${head}`)}&state=open`,
        { headers: githubHeaders(token), signal: AbortSignal.timeout(WRITE_TIMEOUT_MS) }
      )
      if (existingListRes.ok) {
        const arr = (await existingListRes.json()) as unknown
        if (Array.isArray(arr) && arr.length > 0 && arr[0] && typeof arr[0] === "object") {
          const pr = arr[0] as Record<string, unknown>
          if (typeof pr["number"] === "number") {
            return {
              ok: true,
              repoSlug: parsed.slug,
              prNumber: pr["number"],
              prUrl:
                typeof pr["html_url"] === "string"
                  ? pr["html_url"]
                  : `https://github.com/${parsed.slug}/pull/${pr["number"]}`,
              title: typeof pr["title"] === "string" ? pr["title"] : title,
              headBranch: head,
              baseBranch: base,
              state: "open"
            }
          }
        }
      }
    } catch (err) {
      recordNonFatalError("web/sarah-github-write", err, "lookup-existing-pr")
    }
  }

  return {
    ok: false,
    needsGitHubAuth: createRes.status === 401,
    error: createRes.message
      ? `Could not open PR: ${createRes.message}`
      : `Could not open PR (HTTP ${createRes.status}).`
  }
}

export type MergeGitHubPrResult =
  | {
      readonly ok: true
      readonly repoSlug: string
      readonly prNumber: number
      readonly merged: true
      readonly sha: string
      readonly prUrl: string
      readonly message: string
    }
  | {
      readonly ok: false
      readonly needsGitHubAuth?: boolean | undefined
      readonly error: string
    }

export async function mergeGitHubPullRequest(options: {
  readonly repoSlug: string
  readonly prNumber: number
  readonly mergeMethod?: "squash" | "merge" | "rebase" | undefined
  readonly commitTitle?: string | null | undefined
  readonly githubAccessToken?: string | null | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<MergeGitHubPrResult> {
  if (!options.githubAccessToken || !options.githubAccessToken.trim()) {
    return {
      ok: false,
      needsGitHubAuth: true,
      error: "GitHub isn't connected yet. Click Connect GitHub in the side panel first."
    }
  }
  const parsed = normalizeGitHubRepoSlug(options.repoSlug)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  const prNumber = Math.floor(options.prNumber)
  if (!Number.isFinite(prNumber) || prNumber < 1) {
    return { ok: false, error: "Valid prNumber is required." }
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const token = options.githubAccessToken.trim()
  const repoUrl = `${GITHUB_API_BASE}/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`
  const mergeMethod =
    options.mergeMethod === "merge" || options.mergeMethod === "rebase" ? options.mergeMethod : "squash"

  const mergeRes = await githubRequestJson({
    fetchFn,
    token,
    method: "PUT",
    url: `${repoUrl}/pulls/${prNumber}/merge`,
    body: {
      merge_method: mergeMethod,
      ...(options.commitTitle?.trim() ? { commit_title: options.commitTitle.trim() } : {})
    }
  })

  if (!mergeRes.ok || mergeRes.data?.["merged"] === false) {
    return {
      ok: false,
      needsGitHubAuth: mergeRes.status === 401,
      error: mergeRes.message
        ? `Could not merge PR #${prNumber}: ${mergeRes.message}`
        : `Could not merge PR #${prNumber} (HTTP ${mergeRes.status}).`
    }
  }

  return {
    ok: true,
    repoSlug: parsed.slug,
    prNumber,
    merged: true,
    sha: typeof mergeRes.data?.["sha"] === "string" ? mergeRes.data["sha"] : "",
    prUrl: `https://github.com/${parsed.slug}/pull/${prNumber}`,
    message: typeof mergeRes.data?.["message"] === "string" ? mergeRes.data["message"] : "Pull request merged."
  }
}

export function applyEditToCodeView(
  prev: SarahRepoCodeView | null,
  edit: Extract<EditGitHubRepoFileResult, { readonly ok: true }>
): SarahRepoCodeView {
  const existingPaths = prev && prev.repoSlug === edit.repoSlug ? prev.matchedPaths : []
  const matchedPaths = existingPaths.includes(edit.filePath)
    ? existingPaths
    : [edit.filePath, ...existingPaths].slice(0, 10)
  return {
    repoSlug: edit.repoSlug,
    branch: edit.branch,
    query: prev?.query ?? null,
    matchedPaths,
    activeFilePath: edit.filePath,
    activeFileContent: edit.updatedContent.slice(0, 28_000),
    activeFileTruncated: edit.updatedContent.length > 28_000,
    fetchedAtIso: new Date().toISOString(),
    lastCommitSha: edit.commitSha,
    lastCommitUrl: edit.commitUrl,
    lastCommitMessage: edit.commitMessage,
    lastCommitPatch: edit.patch,
    lastCommitAdditions: edit.linesAdded,
    lastCommitDeletions: edit.linesRemoved,
    lastPrNumber: prev?.repoSlug === edit.repoSlug ? prev.lastPrNumber ?? null : null,
    lastPrUrl: prev?.repoSlug === edit.repoSlug ? prev.lastPrUrl ?? null : null,
    lastPrState: prev?.repoSlug === edit.repoSlug ? prev.lastPrState ?? null : null
  }
}

export function applyPrToCodeView(
  prev: SarahRepoCodeView | null,
  pr: {
    readonly repoSlug: string
    readonly branch?: string | undefined
    readonly prNumber: number
    readonly prUrl: string
    readonly state: "open" | "merged"
    readonly commitSha?: string | undefined
  }
): SarahRepoCodeView {
  return {
    repoSlug: pr.repoSlug,
    branch: pr.branch ?? prev?.branch ?? "main",
    query: prev?.query ?? null,
    matchedPaths: prev?.repoSlug === pr.repoSlug ? prev.matchedPaths : [],
    activeFilePath: prev?.repoSlug === pr.repoSlug ? prev.activeFilePath : null,
    activeFileContent: prev?.repoSlug === pr.repoSlug ? prev.activeFileContent : null,
    activeFileTruncated: prev?.repoSlug === pr.repoSlug ? prev.activeFileTruncated : false,
    fetchedAtIso: new Date().toISOString(),
    lastCommitSha: pr.commitSha || prev?.lastCommitSha || null,
    lastCommitUrl: prev?.lastCommitUrl ?? null,
    lastCommitMessage: prev?.lastCommitMessage ?? null,
    lastCommitPatch: prev?.lastCommitPatch ?? null,
    lastCommitAdditions: prev?.lastCommitAdditions ?? null,
    lastCommitDeletions: prev?.lastCommitDeletions ?? null,
    lastPrNumber: pr.prNumber,
    lastPrUrl: pr.prUrl,
    lastPrState: pr.state
  }
}

export async function executeSarahGitHubRepoTool(options: {
  readonly toolName: string
  readonly args: Record<string, unknown>
  readonly currentView: SarahRepoCodeView | null
  readonly githubAccessToken?: string | null | undefined
  readonly githubLogin?: string | null | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<{
  readonly handled: boolean
  readonly ok: boolean
  readonly result: Record<string, unknown>
  readonly nextView: SarahRepoCodeView | null
  readonly openRepoTab: boolean
}> {
  const str = (key: string): string | null => {
    const v = options.args[key]
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : null
  }
  const num = (key: string): number | null => {
    const v = options.args[key]
    return typeof v === "number" && Number.isFinite(v) ? v : null
  }
  const hasGitHubWrite = Boolean(options.githubAccessToken && options.githubAccessToken.trim().length > 0)
  const defaultSlug = options.currentView?.repoSlug ?? "OpenAgentsInc/openagents"

  switch (options.toolName) {
    case "inspect_repo_code": {
      const inspected = await inspectGitHubRepoCode({
        repoSlug: str("repoSlug") ?? defaultSlug,
        branch: str("branch") ?? options.currentView?.branch ?? null,
        query: str("query") ?? (str("filePath") ? null : "sarah"),
        filePath: str("filePath"),
        githubAccessToken: options.githubAccessToken,
        fetchImpl: options.fetchImpl
      })
      if (!inspected.ok) {
        return {
          handled: true,
          ok: false,
          result: { ok: false, error: inspected.error, githubConnected: hasGitHubWrite },
          nextView: options.currentView,
          openRepoTab: true
        }
      }
      const previewInfo = inspected.view.activeFileContent
        ? formatNumberedCodePreview(inspected.view.activeFileContent, num("startLine") ?? 1, 6_500)
        : null
      return {
        handled: true,
        ok: true,
        result: {
          ok: true,
          openTab: "repo",
          repoSlug: inspected.view.repoSlug,
          branch: inspected.view.branch,
          matchedPaths: inspected.view.matchedPaths,
          activeFilePath: inspected.view.activeFilePath,
          totalLines: previewInfo?.totalLines ?? 0,
          shownLines: previewInfo ? `${previewInfo.shownFrom}-${previewInfo.shownTo}` : null,
          truncated: previewInfo?.truncated ?? false,
          preview: previewInfo?.text ?? null,
          githubConnected: hasGitHubWrite,
          githubLogin: options.githubLogin ?? null
        },
        nextView: inspected.view,
        openRepoTab: true
      }
    }

    case "open_repo_workspace_flow": {
      const requestedSlug = str("repoSlug")
      const focusNotes = str("focusNotes")
      const slugToInspect =
        requestedSlug ??
        (!focusNotes || /sarah|openagents|core|voice|ui|page|codebase/i.test(focusNotes)
          ? defaultSlug
          : null)
      let nextView = options.currentView
      if (slugToInspect) {
        const inspected = await inspectGitHubRepoCode({
          repoSlug: slugToInspect,
          query: focusNotes ?? "sarah",
          githubAccessToken: options.githubAccessToken,
          fetchImpl: options.fetchImpl
        })
        if (inspected.ok) nextView = inspected.view
      }
      return {
        handled: true,
        ok: true,
        result: {
          ok: true,
          openTab: "repo",
          repoSlug: nextView?.repoSlug ?? requestedSlug,
          branch: nextView?.branch ?? "main",
          focusNotes,
          matchedPaths: nextView?.matchedPaths ?? [],
          activeFilePath: nextView?.activeFilePath ?? null,
          githubConnected: hasGitHubWrite,
          githubLogin: options.githubLogin ?? null
        },
        nextView,
        openRepoTab: true
      }
    }

    case "edit_repo_file": {
      const filePath = str("filePath") ?? options.currentView?.activeFilePath ?? ""
      const replacementText =
        typeof options.args["replacementText"] === "string"
          ? options.args["replacementText"]
          : typeof options.args["content"] === "string"
            ? options.args["content"]
            : null
      if (!filePath) {
        return {
          handled: true,
          ok: false,
          result: { ok: false, error: "filePath is required." },
          nextView: options.currentView,
          openRepoTab: true
        }
      }
      if (replacementText === null) {
        return {
          handled: true,
          ok: false,
          result: { ok: false, error: "replacementText is required." },
          nextView: options.currentView,
          openRepoTab: true
        }
      }
      const edited = await editGitHubRepoFile({
        repoSlug: str("repoSlug") ?? defaultSlug,
        filePath,
        targetText: typeof options.args["targetText"] === "string" ? options.args["targetText"] : null,
        startLine: num("startLine"),
        endLine: num("endLine"),
        replacementText,
        commitMessage: str("commitMessage"),
        branch: str("branch"),
        baseBranch: str("baseBranch"),
        githubAccessToken: options.githubAccessToken,
        fetchImpl: options.fetchImpl
      })
      if (!edited.ok) {
        return {
          handled: true,
          ok: false,
          result: {
            ok: false,
            error: edited.error,
            ...(edited.needsGitHubAuth ? { needsGitHubAuth: true } : {}),
            githubConnected: hasGitHubWrite
          },
          nextView: options.currentView,
          openRepoTab: true
        }
      }
      const nextView = applyEditToCodeView(options.currentView, edited)
      return {
        handled: true,
        ok: true,
        result: {
          ok: true,
          openTab: "repo",
          repoSlug: edited.repoSlug,
          branch: edited.branch,
          createdBranch: edited.createdBranch,
          filePath: edited.filePath,
          commitSha: edited.commitSha,
          shortSha: edited.commitSha.slice(0, 7),
          commitUrl: edited.commitUrl,
          commitMessage: edited.commitMessage,
          linesAdded: edited.linesAdded,
          linesRemoved: edited.linesRemoved
        },
        nextView,
        openRepoTab: true
      }
    }

    case "create_pull_request": {
      const headBranch = str("headBranch") ?? options.currentView?.branch ?? ""
      const title = str("title") ?? `Update from Sarah (${headBranch})`
      const created = await createGitHubPullRequest({
        repoSlug: str("repoSlug") ?? defaultSlug,
        headBranch,
        baseBranch: str("baseBranch"),
        title,
        body: str("body"),
        githubAccessToken: options.githubAccessToken,
        fetchImpl: options.fetchImpl
      })
      if (!created.ok) {
        return {
          handled: true,
          ok: false,
          result: {
            ok: false,
            error: created.error,
            ...(created.needsGitHubAuth ? { needsGitHubAuth: true } : {}),
            githubConnected: hasGitHubWrite
          },
          nextView: options.currentView,
          openRepoTab: true
        }
      }
      const nextView = applyPrToCodeView(options.currentView, {
        repoSlug: created.repoSlug,
        branch: created.headBranch,
        prNumber: created.prNumber,
        prUrl: created.prUrl,
        state: "open"
      })
      return {
        handled: true,
        ok: true,
        result: {
          ok: true,
          openTab: "repo",
          repoSlug: created.repoSlug,
          prNumber: created.prNumber,
          prUrl: created.prUrl,
          title: created.title,
          headBranch: created.headBranch,
          baseBranch: created.baseBranch
        },
        nextView,
        openRepoTab: true
      }
    }

    case "merge_pull_request": {
      const prNumber = num("prNumber") ?? options.currentView?.lastPrNumber ?? 0
      const mergeMethodRaw = str("mergeMethod")
      const mergeMethod =
        mergeMethodRaw === "merge" || mergeMethodRaw === "rebase" ? mergeMethodRaw : "squash"
      const merged = await mergeGitHubPullRequest({
        repoSlug: str("repoSlug") ?? defaultSlug,
        prNumber,
        mergeMethod,
        commitTitle: str("commitTitle"),
        githubAccessToken: options.githubAccessToken,
        fetchImpl: options.fetchImpl
      })
      if (!merged.ok) {
        return {
          handled: true,
          ok: false,
          result: {
            ok: false,
            error: merged.error,
            ...(merged.needsGitHubAuth ? { needsGitHubAuth: true } : {}),
            githubConnected: hasGitHubWrite
          },
          nextView: options.currentView,
          openRepoTab: true
        }
      }
      const nextView = applyPrToCodeView(options.currentView, {
        repoSlug: merged.repoSlug,
        branch: "main",
        prNumber: merged.prNumber,
        prUrl: merged.prUrl,
        state: "merged",
        commitSha: merged.sha
      })
      return {
        handled: true,
        ok: true,
        result: {
          ok: true,
          openTab: "repo",
          repoSlug: merged.repoSlug,
          prNumber: merged.prNumber,
          merged: true,
          sha: merged.sha,
          shortSha: merged.sha.slice(0, 7),
          prUrl: merged.prUrl,
          message: merged.message
        },
        nextView,
        openRepoTab: true
      }
    }

    default:
      return {
        handled: false,
        ok: false,
        result: {},
        nextView: options.currentView,
        openRepoTab: false
      }
  }
}
