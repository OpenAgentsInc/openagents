/**
 * Mobile Workbench HTTP Routes (`#15037` -> `#15039` -> `#15040`).
 *
 * Pure Effect v4 route handlers (`0` interior `Effect.run*` calls, `0` cloud URLs,
 * `< 2,000` LOC) delegated from `mobilePairingRoutes.ts`.
 *
 * Wave 1 (`#15037`):
 * - `GET /api/session/:sessionID/diff?scope=all|uncommitted|turn&turn=<n>`
 */
import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Stream from "effect/Stream"
import { type EngineFileDiff } from "../psionic-engine/contracts.ts"
import { computeSimpleEngineFileDiff } from "../psionic-engine/turnLoopToolExecutor.ts"
import type { ApprovalRequestSnapshot, SessionLogEntry } from "../protocol/events.ts"
import type { SessionSummaryInfo } from "../protocol/session.ts"
import type { ExternalHarnessCatalog } from "./externalHarnessCatalog.ts"
import { handleAuthenticatedMobileUploadRoutesEffect } from "./mobileAttachmentUpload.ts"
import { handleAuthenticatedFenixHttpfsRoutesEffect } from "./mobileWorkspaceFsRoutes.ts"
import {
  handleAuthenticatedMobileWorkspaceRoutesEffect,
  tryDecodeUriSegment
} from "./mobileWorkspaceRoutes.ts"
import type { FenixCowfsWorkspace, FenixNamespace } from "../fenix/index.ts"
import { SessionHost } from "./sessionHost.ts"
import type { SessionHostShape } from "./sessionTypes.ts"

const MAX_DIFF_FILE_BYTES = 512 * 1024
const MAX_GIT_FILES = 80
const GIT_TIMEOUT_MS = 4_000

export type SessionDiffScope = "all" | "uncommitted" | "turn"

export interface SessionDiffTurnSummary {
  readonly turn: number
  readonly fileCount: number
  readonly additions: number
  readonly deletions: number
}

export interface SessionDiffResponse {
  readonly sessionID: string
  readonly branch?: string | undefined
  readonly diffs: ReadonlyArray<EngineFileDiff>
  readonly availableTurns?: ReadonlyArray<SessionDiffTurnSummary> | undefined
}

export interface MobileWorkbenchRoutesOptions {
  readonly corsHeaders: Readonly<Record<string, string>>
  readonly masterSecret?: string | undefined
  readonly uploadsRoot?: string | undefined
  readonly catalog?: ExternalHarnessCatalog | undefined
  readonly defaultDirectory?: string | undefined
  readonly allowedWorkspaceRoots?: ReadonlyArray<string> | undefined
  readonly fenixWorkspace?: FenixCowfsWorkspace | undefined
  readonly fenixNamespace?: FenixNamespace | undefined
}

const EDIT_TOOL_NAMES = new Set([
  "edit",
  "edit_file",
  "write",
  "write_file",
  "patch",
  "multi_edit"
])

function execGitEffect(
  cwd: string,
  args: ReadonlyArray<string>
): Effect.Effect<{ readonly ok: true; readonly stdout: Buffer } | { readonly ok: false }> {
  return Effect.tryPromise({
    try: () =>
      new Promise<{ readonly ok: true; readonly stdout: Buffer } | { readonly ok: false }>(
        (resolve) => {
          execFile(
            "git",
            ["--no-optional-locks", ...args],
            {
              cwd,
              encoding: "buffer",
              timeout: GIT_TIMEOUT_MS,
              maxBuffer: 8 * 1024 * 1024
            },
            (err, stdout) => {
              if (err) {
                resolve({ ok: false })
                return
              }
              resolve({
                ok: true,
                stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout))
              })
            }
          )
        }
      ),
    catch: () => ({ ok: false as const })
  }).pipe(Effect.orElseSucceed(() => ({ ok: false as const })))
}

function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.byteLength, 8_192)
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true
  }
  return false
}

function readConfinedTextFile(rootReal: string, candidatePath: string): string | undefined {
  if (!candidatePath || candidatePath.includes("\0")) return undefined
  try {
    const resolved = path.resolve(rootReal, candidatePath)
    if (!fs.existsSync(resolved)) return undefined
    const realTarget = fs.realpathSync(resolved)
    if (realTarget !== rootReal && !realTarget.startsWith(`${rootReal}${path.sep}`)) {
      return undefined
    }
    const st = fs.statSync(realTarget)
    if (!st.isFile() || st.size > MAX_DIFF_FILE_BYTES) return undefined
    const buf = fs.readFileSync(realTarget)
    if (isBinaryBuffer(buf)) return undefined
    return buf.toString("utf8")
  } catch {
    return undefined
  }
}

function normalizeDisplayPath(cwd: string, rawFile: string): string {
  const trimmed = rawFile.trim()
  if (!trimmed) return "unknown"
  try {
    const realCwd = fs.existsSync(cwd) ? fs.realpathSync(cwd) : path.resolve(cwd)
    const candidate = path.isAbsolute(trimmed) ? trimmed : path.resolve(realCwd, trimmed)
    const normalized = fs.existsSync(candidate) ? fs.realpathSync(candidate) : candidate
    if (normalized.startsWith(`${realCwd}${path.sep}`)) {
      return path.relative(realCwd, normalized).split(path.sep).join("/")
    }
  } catch {
    // Keep original display path on non-existent target
  }
  return trimmed.replace(/^\.\//, "").split(path.sep).join("/")
}

function isEngineFileDiffLike(val: unknown): val is EngineFileDiff {
  if (typeof val !== "object" || val === null) return false
  const rec = val as Record<string, unknown>
  return (
    typeof rec["file"] === "string" &&
    typeof rec["before"] === "string" &&
    typeof rec["after"] === "string" &&
    typeof rec["additions"] === "number" &&
    typeof rec["deletions"] === "number" &&
    (rec["status"] === "added" || rec["status"] === "modified" || rec["status"] === "deleted")
  )
}

export function persistedDiffToEngineFileDiff(
  cwd: string,
  val: unknown
): EngineFileDiff | undefined {
  if (typeof val !== "object" || val === null) return undefined
  const rec = val as Record<string, unknown>
  if (typeof rec["filePath"] !== "string" || !Array.isArray(rec["hunks"])) return undefined
  const beforeLines: Array<string> = []
  const afterLines: Array<string> = []
  for (const hunk of rec["hunks"]) {
    if (typeof hunk !== "object" || hunk === null) continue
    const lines = (hunk as Record<string, unknown>)["lines"]
    if (!Array.isArray(lines)) continue
    for (const ln of lines) {
      if (typeof ln !== "object" || ln === null) continue
      const lRec = ln as Record<string, unknown>
      const kind = lRec["kind"]
      const content = typeof lRec["content"] === "string" ? lRec["content"] : ""
      if (kind === "del") {
        beforeLines.push(content)
      } else if (kind === "add") {
        afterLines.push(content)
      } else if (kind === "context") {
        beforeLines.push(content)
        afterLines.push(content)
      }
    }
  }
  const file = normalizeDisplayPath(cwd, rec["filePath"])
  const additions = typeof rec["addedLines"] === "number" ? rec["addedLines"] : 0
  const deletions = typeof rec["removedLines"] === "number" ? rec["removedLines"] : 0
  const status: EngineFileDiff["status"] =
    rec["toolName"] === "write" && deletions === 0 && beforeLines.length === 0
      ? "added"
      : "modified"
  return {
    file,
    before: beforeLines.join("\n"),
    after: afterLines.join("\n"),
    additions,
    deletions,
    status
  }
}

export function previewEditApprovalFileDiff(
  cwd: string,
  approval: Pick<ApprovalRequestSnapshot, "toolName" | "rawArgs" | "kind">
): EngineFileDiff | undefined {
  if (approval.kind === "question" || approval.kind === "plan") return undefined
  const toolLower = approval.toolName.trim().toLowerCase()
  if (!EDIT_TOOL_NAMES.has(toolLower)) return undefined
  let args: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(approval.rawArgs)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return undefined
    }
    args = parsed as Record<string, unknown>
  } catch {
    return undefined
  }

  const rawPath =
    (typeof args["filePath"] === "string" ? args["filePath"] : undefined) ??
    (typeof args["file_path"] === "string" ? args["file_path"] : undefined) ??
    (typeof args["path"] === "string" ? args["path"] : undefined)
  if (!rawPath || !rawPath.trim()) return undefined

  const displayFile = normalizeDisplayPath(cwd, rawPath)
  const rootReal = fs.existsSync(cwd) ? fs.realpathSync(cwd) : undefined
  const diskBefore = rootReal ? readConfinedTextFile(rootReal, rawPath) : undefined

  if (toolLower === "write" || toolLower === "write_file") {
    const content = typeof args["content"] === "string" ? args["content"] : undefined
    if (content === undefined) return undefined
    return computeSimpleEngineFileDiff(displayFile, diskBefore, content)
  }

  const oldStr =
    (typeof args["oldString"] === "string" ? args["oldString"] : undefined) ??
    (typeof args["old_string"] === "string" ? args["old_string"] : undefined) ??
    (typeof args["target"] === "string" ? args["target"] : undefined)
  const newStr =
    (typeof args["newString"] === "string" ? args["newString"] : undefined) ??
    (typeof args["new_string"] === "string" ? args["new_string"] : undefined) ??
    (typeof args["replacement"] === "string" ? args["replacement"] : undefined)
  if (oldStr === undefined || newStr === undefined) return undefined

  if (diskBefore !== undefined && oldStr.length > 0 && diskBefore.includes(oldStr)) {
    const idx = diskBefore.indexOf(oldStr)
    const after = `${diskBefore.slice(0, idx)}${newStr}${diskBefore.slice(idx + oldStr.length)}`
    return computeSimpleEngineFileDiff(displayFile, diskBefore, after)
  }
  return computeSimpleEngineFileDiff(displayFile, oldStr, newStr)
}

function parseTurnNumberFromId(turnId: unknown): number | undefined {
  if (typeof turnId !== "string") return undefined
  const match = /(?:^|:)turn_(\d+)$/.exec(turnId.trim())
  if (!match) return undefined
  const parsed = Number.parseInt(match[1]!, 10)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined
}

export function extractAvailableDiffTurns(input: {
  readonly cwd: string
  readonly entries: ReadonlyArray<SessionLogEntry>
  readonly fallbackLatestTurn: number
}): ReadonlyArray<SessionDiffTurnSummary> {
  let runningTurn = 0
  const perTurnFiles = new Map<number, Map<string, EngineFileDiff>>()

  for (const entry of input.entries) {
    if (typeof entry.turnNumber === "number" && entry.turnNumber > 0) {
      runningTurn = entry.turnNumber
    }
    if (entry.type !== "turn_event" || !entry.event || typeof entry.event !== "object") {
      continue
    }
    const ev = entry.event as Record<string, unknown>
    const evTurn = parseTurnNumberFromId(ev["turnId"]) ?? runningTurn
    if (evTurn <= 0) continue

    if (ev["_tag"] === "ToolCallResult" && ev["ok"] !== false) {
      let extracted: EngineFileDiff | undefined
      if (isEngineFileDiffLike(ev["fileDiff"])) {
        const raw = ev["fileDiff"]
        extracted = {
          ...raw,
          file: normalizeDisplayPath(input.cwd, raw.file)
        }
      } else if (ev["diff"] !== undefined) {
        extracted = persistedDiffToEngineFileDiff(input.cwd, ev["diff"])
      }
      if (extracted) {
        let bucket = perTurnFiles.get(evTurn)
        if (!bucket) {
          bucket = new Map<string, EngineFileDiff>()
          perTurnFiles.set(evTurn, bucket)
        }
        bucket.set(extracted.file, extracted)
      }
    }
  }

  if (perTurnFiles.size === 0 && input.fallbackLatestTurn > 0) {
    return []
  }

  return [...perTurnFiles.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([turn, files]) => {
      let additions = 0
      let deletions = 0
      for (const d of files.values()) {
        additions += d.additions
        deletions += d.deletions
      }
      return {
        turn,
        fileCount: files.size,
        additions,
        deletions
      }
    })
}

export function extractLogAndPendingDiffs(input: {
  readonly cwd: string
  readonly entries: ReadonlyArray<SessionLogEntry>
  readonly pendingApprovals: ReadonlyArray<ApprovalRequestSnapshot>
  readonly scope: SessionDiffScope
  readonly requestedTurn?: number | undefined
  readonly fallbackLatestTurn: number
}): ReadonlyArray<EngineFileDiff> {
  if (input.scope === "uncommitted") {
    return []
  }

  let runningTurn = 0
  let maxObservedTurn = input.fallbackLatestTurn
  const perTurnRecords: Array<{ readonly turn: number; readonly diff: EngineFileDiff }> = []

  for (const entry of input.entries) {
    if (typeof entry.turnNumber === "number" && entry.turnNumber > 0) {
      runningTurn = entry.turnNumber
      if (runningTurn > maxObservedTurn) maxObservedTurn = runningTurn
    }
    if (entry.type !== "turn_event" || !entry.event || typeof entry.event !== "object") {
      continue
    }
    const ev = entry.event as Record<string, unknown>
    const evTurn = parseTurnNumberFromId(ev["turnId"]) ?? runningTurn
    if (evTurn > maxObservedTurn) maxObservedTurn = evTurn

    if (ev["_tag"] === "ToolCallResult" && ev["ok"] !== false) {
      let extracted: EngineFileDiff | undefined
      if (isEngineFileDiffLike(ev["fileDiff"])) {
        const raw = ev["fileDiff"]
        extracted = {
          ...raw,
          file: normalizeDisplayPath(input.cwd, raw.file)
        }
      } else if (ev["diff"] !== undefined) {
        extracted = persistedDiffToEngineFileDiff(input.cwd, ev["diff"])
      }
      if (extracted) {
        perTurnRecords.push({ turn: evTurn, diff: extracted })
      }
    }
  }

  const targetTurn = input.requestedTurn ?? maxObservedTurn
  const filtered =
    input.scope === "turn"
      ? perTurnRecords.filter((rec) => rec.turn === targetTurn)
      : perTurnRecords

  const merged = new Map<string, EngineFileDiff>()
  for (const { diff } of filtered) {
    const prev = merged.get(diff.file)
    if (!prev) {
      merged.set(diff.file, diff)
    } else {
      const coalesced = computeSimpleEngineFileDiff(
        diff.file,
        prev.status === "added" ? undefined : prev.before,
        diff.status === "deleted" ? undefined : diff.after
      )
      if (coalesced) {
        merged.set(diff.file, coalesced)
      } else {
        merged.delete(diff.file)
      }
    }
  }

  const includePending =
    input.scope === "all" ||
    (input.scope === "turn" &&
      (input.requestedTurn === undefined || input.requestedTurn === maxObservedTurn))
  if (includePending) {
    for (const appr of input.pendingApprovals) {
      const preview = previewEditApprovalFileDiff(input.cwd, appr)
      if (preview) {
        merged.set(preview.file, preview)
      }
    }
  }

  return [...merged.values()]
}

export const collectGitUncommittedDiffsEffect = (
  cwd: string
): Effect.Effect<{
  readonly branch?: string | undefined
  readonly diffs: ReadonlyArray<EngineFileDiff>
}> =>
  Effect.gen(function* () {
    if (!cwd || !fs.existsSync(cwd)) {
      return { diffs: [] }
    }
    let realCwd: string
    try {
      realCwd = fs.realpathSync(cwd)
    } catch {
      return { diffs: [] }
    }

    const topRes = yield* execGitEffect(realCwd, ["rev-parse", "--show-toplevel"])
    if (!topRes.ok) {
      return { diffs: [] }
    }
    const rawTop = topRes.stdout.toString("utf8").trim()
    if (!rawTop || !fs.existsSync(rawTop)) {
      return { diffs: [] }
    }
    const repoRoot = fs.realpathSync(rawTop)

    const branchRes = yield* execGitEffect(realCwd, ["symbolic-ref", "--short", "-q", "HEAD"])
    let branch: string | undefined
    if (branchRes.ok) {
      branch = branchRes.stdout.toString("utf8").trim() || undefined
    } else {
      const revRes = yield* execGitEffect(realCwd, ["rev-parse", "--short", "HEAD"])
      if (revRes.ok) {
        branch = revRes.stdout.toString("utf8").trim() || undefined
      }
    }

    const statusRes = yield* execGitEffect(realCwd, [
      "status",
      "--porcelain=v1",
      "-z",
      "-uall",
      "--",
      "."
    ])
    if (!statusRes.ok || statusRes.stdout.byteLength === 0) {
      return { ...(branch ? { branch } : {}), diffs: [] }
    }

    const tokens = statusRes.stdout.toString("utf8").split("\0")
    const diffs: Array<EngineFileDiff> = []
    let idx = 0
    while (idx < tokens.length && diffs.length < MAX_GIT_FILES) {
      const entry = tokens[idx] ?? ""
      idx += 1
      if (entry.length < 4) continue
      const xy = entry.slice(0, 2)
      const repoRelPath = entry.slice(3)
      // Porcelain v1 `-z` emits the original path in the next NUL token for renames/copies (`R`/`C`)
      const origRepoRelPath =
        xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C"
          ? tokens[idx++]
          : undefined

      const candidateAbs = path.resolve(repoRoot, repoRelPath)
      if (
        candidateAbs !== realCwd &&
        !candidateAbs.startsWith(`${realCwd}${path.sep}`)
      ) {
        continue
      }
      const displayFile = path.relative(realCwd, candidateAbs).split(path.sep).join("/")
      if (!displayFile || displayFile.startsWith("..")) continue

      const isUntracked = xy === "??"
      const headLookupPath = origRepoRelPath ?? repoRelPath
      let before: string | undefined
      if (!isUntracked) {
        const showRes = yield* execGitEffect(repoRoot, ["show", `HEAD:${headLookupPath}`])
        if (showRes.ok) {
          if (showRes.stdout.byteLength > MAX_DIFF_FILE_BYTES || isBinaryBuffer(showRes.stdout)) {
            continue
          }
          before = showRes.stdout.toString("utf8")
        }
      }

      const isDeleted = xy[0] === "D" || xy[1] === "D" || !fs.existsSync(candidateAbs)
      let after: string | undefined
      if (!isDeleted) {
        after = readConfinedTextFile(realCwd, displayFile)
        if (after === undefined) {
          continue
        }
      }

      const computed = computeSimpleEngineFileDiff(displayFile, before, after)
      if (computed) {
        diffs.push(computed)
      }
    }

    return {
      ...(branch ? { branch } : {}),
      diffs
    }
  })

export const computeSessionDiffsEffect = (input: {
  readonly host: SessionHostShape
  readonly session: SessionSummaryInfo
  readonly scope: SessionDiffScope
  readonly requestedTurn?: number | undefined
}): Effect.Effect<SessionDiffResponse> =>
  Effect.gen(function* () {
    const entries: ReadonlyArray<SessionLogEntry> = yield* Effect.scoped(
      input.host
        .followSessionLog(input.session.id, { after: 0, follow: false })
        .pipe(Effect.flatMap(Stream.runCollect))
    ).pipe(Effect.orElseSucceed((): ReadonlyArray<SessionLogEntry> => []))

    const gitInfo = yield* collectGitUncommittedDiffsEffect(input.session.cwd)
    const availableTurns = extractAvailableDiffTurns({
      cwd: input.session.cwd,
      entries,
      fallbackLatestTurn: input.session.turns
    })

    if (input.scope === "uncommitted") {
      return {
        sessionID: input.session.id,
        ...(gitInfo.branch ? { branch: gitInfo.branch } : {}),
        diffs: gitInfo.diffs,
        availableTurns
      }
    }

    const logAndPending = extractLogAndPendingDiffs({
      cwd: input.session.cwd,
      entries,
      pendingApprovals: input.session.pendingApprovals,
      scope: input.scope,
      requestedTurn: input.requestedTurn,
      fallbackLatestTurn: input.session.turns
    })

    if (input.scope === "turn") {
      return {
        sessionID: input.session.id,
        ...(gitInfo.branch ? { branch: gitInfo.branch } : {}),
        diffs: logAndPending,
        availableTurns
      }
    }

    // `scope === "all"`: combine authoritative uncommitted git diffs with session log & pending approval previews
    const combined = new Map<string, EngineFileDiff>()
    for (const d of gitInfo.diffs) {
      combined.set(d.file, d)
    }
    for (const d of logAndPending) {
      if (!combined.has(d.file)) {
        combined.set(d.file, d)
      }
    }
    // Always overlay unapplied pending edit approval previews on top of working-tree state
    for (const appr of input.session.pendingApprovals) {
      const preview = previewEditApprovalFileDiff(input.session.cwd, appr)
      if (preview) {
        combined.set(preview.file, preview)
      }
    }

    return {
      sessionID: input.session.id,
      ...(gitInfo.branch ? { branch: gitInfo.branch } : {}),
      diffs: [...combined.values()],
      availableTurns
    }
  })

export const handleAuthenticatedMobileWorkbenchRoutesEffect = (
  options: MobileWorkbenchRoutesOptions
): Effect.Effect<
  HttpServerResponse.HttpServerResponse | null,
  never,
  HttpServerRequest.HttpServerRequest | SessionHost
> =>
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const host = yield* SessionHost
    const cors = options.corsHeaders
    const urlObj = new URL(req.url, "http://127.0.0.1")
    const pathname = urlObj.pathname

    const diffMatch = /^\/(?:api\/)?session\/([^/]+)\/diff$/.exec(pathname)
    if (diffMatch && req.method === "GET") {
      const sessionId = tryDecodeUriSegment(diffMatch[1]!)
      if (sessionId === null) {
        return HttpServerResponse.jsonUnsafe(
          { _tag: "InvalidRequestError", message: "Malformed percent-encoded session ID" },
          { status: 400, headers: cors }
        )
      }
      const rawScope = urlObj.searchParams.get("scope")?.trim() || "all"
      if (rawScope !== "all" && rawScope !== "uncommitted" && rawScope !== "turn") {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "InvalidRequestError",
            field: "scope",
            message: "Query parameter 'scope' must be 'all', 'uncommitted', or 'turn'"
          },
          { status: 400, headers: cors }
        )
      }
      const rawTurn =
        urlObj.searchParams.get("turn")?.trim() ?? urlObj.searchParams.get("turnIndex")?.trim()
      const turnField = urlObj.searchParams.has("turn") ? "turn" : "turnIndex"
      let requestedTurn: number | undefined
      if (rawTurn !== undefined && rawTurn.length > 0) {
        const parsedTurn = Number.parseInt(rawTurn, 10)
        if (!Number.isInteger(parsedTurn) || parsedTurn < 0) {
          return HttpServerResponse.jsonUnsafe(
            {
              _tag: "InvalidRequestError",
              field: turnField,
              message: `Query parameter '${turnField}' must be a non-negative integer`
            },
            { status: 400, headers: cors }
          )
        }
        requestedTurn = parsedTurn
      }

      const sessionOpt = yield* host.getSession(sessionId).pipe(Effect.option)
      if (sessionOpt._tag === "None") {
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "SessionNotFoundError",
            sessionID: sessionId,
            message: "Session not found"
          },
          { status: 404, headers: cors }
        )
      }

      const payload = yield* computeSessionDiffsEffect({
        host,
        session: sessionOpt.value,
        scope: rawScope,
        requestedTurn
      })
      return HttpServerResponse.jsonUnsafe(payload, {
        status: 200,
        headers: { "cache-control": "no-store", ...cors }
      })
    }

    const uploadRes = yield* handleAuthenticatedMobileUploadRoutesEffect({
      corsHeaders: cors,
      masterSecret: options.masterSecret,
      uploadsRoot: options.uploadsRoot
    })
    if (uploadRes !== null) {
      return uploadRes
    }

    const workspaceRes = yield* handleAuthenticatedMobileWorkspaceRoutesEffect({
      corsHeaders: cors,
      catalog: options.catalog,
      defaultDirectory: options.defaultDirectory,
      allowedWorkspaceRoots: options.allowedWorkspaceRoots
    })
    if (workspaceRes !== null) {
      return workspaceRes
    }

    const fenixFsRes = yield* handleAuthenticatedFenixHttpfsRoutesEffect({
      corsHeaders: cors,
      workspace: options.fenixWorkspace,
      namespace: options.fenixNamespace
    })
    if (fenixFsRes !== null) {
      return fenixFsRes
    }

    return null
  })
