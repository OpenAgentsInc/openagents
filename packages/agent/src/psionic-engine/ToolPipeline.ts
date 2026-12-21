/**
 * Composable Effect v4 `ToolPipeline` for `PsionicEngine` (`#14917`, `#14921`, `#14924`, `#14929`):
 *   `ToolInputRepair` -> `PreToolUse` hook & `Permission` + `Guardian V3 Provenance` taint gate ->
 *   `hook_write_deny` + `read-before-edit` & dirty-file pre-overwrite snapshot ->
 *   execution -> `PostToolUse` -> encoded secret scrub -> spill.
 *
 * Pure local core — zero cloud, remote, or third-party provider imports.
 */
import fs from "node:fs"
import path from "node:path"
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { extractAllMutationTargetPaths } from "../sandbox/hostShellSandboxPolicy.ts"
import { computeFileContentHash, type FileStateCache } from "../tools/fileStateCache.ts"
import {
  repairRawToolArgs,
  resolveToolNameAlias,
  type JsonSchemaLike,
  type RawToolArgsRepairResult
} from "../tools/toolInputRepair.ts"
import { formatExternalMutationNote } from "../tools/workspace/fileTools.ts"
import {
  buildRefreshedAnchorWindowForEdits,
  type HashlineEditInput,
  type HashlineEditOp
} from "../tools/workspace/hashline.ts"
import { formatToolDisplayPath, resolveToolPath } from "../tools/workspace/pathConfinement.ts"
import { formatByteSize } from "../tools/workspace/types.ts"
import {
  detectProtectedShellWriteTarget,
  isHardProtectedHookWritePath
} from "./PermissionService.ts"
import { SessionEventBus, SessionEventBusNode } from "./SessionEventBus.ts"
import type { CooperativeCancel } from "./SessionRunner.ts"
import {
  computeGuardianAnchoredProvenanceWindow,
  detectHighPrivilegeEscalationSink,
  evaluateProvenanceTaintGate,
  extractPatchOperations,
  extractRawTargetPathFromObject,
  FILE_PRECONDITION_TOOLS,
  parseJsonObjectSafe,
  type EvaluateProvenanceTaintGateInput,
  type ExtractedPatchOperation,
  type GuardianAnchoredMessageLike,
  type ProvenanceEscalationSink,
  type ProvenanceEscalationSinkMatch,
  type ProvenanceTaintGateVerdict
} from "./toolPipelineTaintAndPatch.ts"
import type {
  FilePreEditSnapshot,
  PendingPreEditSnapshot,
  TurnSnapshotStore
} from "./TurnSnapshotsService.ts"

export {
  computeGuardianAnchoredProvenanceWindow,
  detectHighPrivilegeEscalationSink,
  evaluateProvenanceTaintGate,
  extractPatchOperations,
  type EvaluateProvenanceTaintGateInput,
  type ExtractedPatchOperation,
  type GuardianAnchoredMessageLike,
  type ProvenanceEscalationSink,
  type ProvenanceEscalationSinkMatch,
  type ProvenanceTaintGateVerdict
}

export interface RepairableEngineToolDescriptor {
  readonly name: string
  readonly parameters: object
  readonly summarizeArgs: (rawArgs: string) => string
}

export interface PreparedToolCallRepair<TTool extends RepairableEngineToolDescriptor> {
  readonly resolvedTool: TTool | undefined
  readonly resolvedToolName: string
  readonly aliasedToolName: boolean
  readonly aliasNote?: string | undefined
  readonly outerRepair: RawToolArgsRepairResult | undefined
  readonly effectiveRawArgs: string
}

export interface RunToolPipelineStagesInput<TAuth, TExecResult, TFinalOutcome> {
  readonly sessionId: string
  readonly turnId: string
  readonly toolCallId: string
  readonly toolName: string
  readonly effectiveToolName: string
  readonly cancel?: CooperativeCancel | undefined
  readonly authorize: () => Effect.Effect<
    | { readonly allowed: true; readonly auth: TAuth }
    | { readonly allowed: false; readonly deniedOutcome: TFinalOutcome }
  >
  readonly execute: (auth: TAuth) => Effect.Effect<TExecResult>
  readonly postProcess: (auth: TAuth, execResult: TExecResult) => Effect.Effect<TFinalOutcome>
}

export interface SpillStageInput {
  readonly content: string
  readonly rawOutput?: string | undefined
  readonly shouldSpill: boolean
  readonly spill: (source: string) => string
}

export interface NormalizeUnifiedToolOutcomeInput {
  readonly content: string
  readonly modelContentOverride?: string | undefined
  readonly rawOutput?: string | undefined
  readonly preview: string
  readonly ok: boolean
  readonly shouldSpill?: boolean | undefined
  readonly spill?: ((source: string) => string) | undefined
  readonly scrub?: ((source: string) => string) | undefined
  readonly contextNotes?: ReadonlyArray<string> | undefined
  readonly feedbackNote?: string | undefined
}

export interface NormalizedUnifiedToolOutcome {
  readonly modelContent: string
  readonly uiContent: string
  readonly scrubbedPreview: string
}

export interface VerifyFilePreconditionAndSnapshotInput {
  readonly toolName: string
  readonly rawArgs: string
  readonly cwd: string
  readonly turnNumber: number
  readonly fileStateCache: FileStateCache
  readonly turnSnapshots?: TurnSnapshotStore<any> | undefined
  readonly additionalDirs?: ReadonlyArray<string> | undefined
  readonly confineWorkspace?: boolean | undefined
  readonly enableHashlines?: boolean | undefined
  readonly enforceReadBeforeEdit?: boolean | undefined
  /** Enforce hard `hook_write_deny` on `.psionic/`, `.openagents/`, `.claude/`, `.agents/`, `.cursor/`, `.git/hooks`, `.git/config` (default: `true`). */
  readonly enforceHookWriteDeny?: boolean | undefined
  readonly allowHostProtectedMaintenance?: boolean | undefined
}

export type VerifyFilePreconditionAndSnapshotResult =
  | {
      readonly allowed: true
      readonly resolvedPath?: string | undefined
      readonly resolvedPaths?: ReadonlyArray<string> | undefined
      readonly existedBefore?: boolean | undefined
      readonly preEditSnapshot?: FilePreEditSnapshot | undefined
      readonly pendingNewFileSnapshot?: PendingPreEditSnapshot | undefined
      readonly pendingNewFileSnapshots?: ReadonlyArray<PendingPreEditSnapshot> | undefined
      readonly preEditText?: string | undefined
    }
  | {
      readonly allowed: false
      readonly status: "unread" | "stale" | "hook_write_deny"
      readonly resolvedPath: string
      readonly preview: string
      readonly message: string
    }

export interface ProtectedWriteDenyEvaluation {
  readonly denied: boolean
  readonly code?: "hook_write_deny" | undefined
  readonly targetPath?: string | undefined
  readonly message?: string | undefined
}

const FILE_MUTATION_TOOLS = new Set([
  "write",
  "write_file",
  "edit",
  "edit_file",
  "patch",
  "notebook_edit",
  "rename",
  "move",
  "delete",
  "remove"
])
const utf8StrictDecoder = new TextDecoder("utf-8", { fatal: true })

function isValidUtf8Buffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.byteLength, 4096)
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return false
  }
  try {
    utf8StrictDecoder.decode(buf)
    return true
  } catch (err) {
    void err
    return false
  }
}

function stripLeadingUtf8Bom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/**
 * Evaluates hard mid-session self-modification write-denies (`hook_write_deny`, `PLG-02` `#14929`)
 * across `.psionic/`, `.openagents/`, `.claude/`, `.agents/`, `.cursor/`, `.git/hooks`, and `.git/config`.
 */
export function evaluateProtectedWriteDeny(input: {
  readonly toolName: string
  readonly rawArgs: string
  readonly cwd: string
  readonly isReadOnly?: boolean | undefined
  readonly allowHostProtectedMaintenance?: boolean | undefined
}): ProtectedWriteDenyEvaluation {
  if (input.isReadOnly === true || input.allowHostProtectedMaintenance === true) {
    return { denied: false }
  }
  const lowerTool = input.toolName.trim().toLowerCase()
  const parsed = parseJsonObjectSafe(input.rawArgs)

  if (FILE_MUTATION_TOOLS.has(lowerTool)) {
    for (const rawPath of extractAllMutationTargetPaths(input.rawArgs)) {
      if (isHardProtectedHookWritePath(rawPath, input.cwd)) {
        return {
          denied: true,
          code: "hook_write_deny",
          targetPath: rawPath,
          message: `[hook_write_deny] Mid-session modification of protected path '${rawPath}' is forbidden.`
        }
      }
    }
  }

  if (lowerTool === "bash" || lowerTool === "sh" || lowerTool === "shell") {
    const cmd =
      typeof parsed?.["command"] === "string"
        ? parsed["command"]
        : typeof parsed?.["cmd"] === "string"
          ? parsed["cmd"]
          : ""
    if (cmd.trim().length > 0) {
      let effectiveCwd = input.cwd
      const workdir = parsed?.["workdir"] ?? parsed?.["cwd"]
      if (typeof workdir === "string" && workdir.trim().length > 0) {
        effectiveCwd = path.resolve(input.cwd, workdir.trim())
      }
      const shellTarget = detectProtectedShellWriteTarget(cmd, effectiveCwd)
      if (shellTarget) {
        return {
          denied: true,
          code: "hook_write_deny",
          targetPath: shellTarget,
          message: `[hook_write_deny] Shell command attempting to modify protected path '${shellTarget}' is forbidden.`
        }
      }
    }
  }

  return { denied: false }
}
function extractHashlineEditsFromObject(
  parsed: Record<string, unknown> | undefined
): ReadonlyArray<HashlineEditInput> | undefined {
  if (!parsed || !Array.isArray(parsed["edits"]) || parsed["edits"].length === 0) {
    return undefined
  }
  const out: Array<HashlineEditInput> = []
  for (const rawHunk of parsed["edits"]) {
    if (typeof rawHunk !== "object" || rawHunk === null || Array.isArray(rawHunk)) {
      return undefined
    }
    const rec = rawHunk as Record<string, unknown>
    const startAnchor =
      typeof rec["startAnchor"] === "string"
        ? rec["startAnchor"].trim()
        : typeof rec["start_anchor"] === "string"
          ? rec["start_anchor"].trim()
          : ""
    const op = rec["op"]
    if (
      startAnchor.length === 0 ||
      (op !== "replace" && op !== "insert_after" && op !== "delete")
    ) {
      return undefined
    }
    const endAnchor =
      typeof rec["endAnchor"] === "string"
        ? rec["endAnchor"].trim()
        : typeof rec["end_anchor"] === "string"
          ? rec["end_anchor"].trim()
          : undefined
    const content = typeof rec["content"] === "string" ? rec["content"] : undefined
    out.push({
      startAnchor,
      ...(endAnchor ? { endAnchor } : {}),
      op: op as HashlineEditOp,
      ...(content !== undefined ? { content } : {})
    })
  }
  return out
}

export function verifyFilePreconditionAndSnapshot(
  input: VerifyFilePreconditionAndSnapshotInput
): VerifyFilePreconditionAndSnapshotResult {
  const normalizedTool = input.toolName.trim().toLowerCase()
  if (!FILE_PRECONDITION_TOOLS.has(normalizedTool)) {
    return { allowed: true }
  }

  const allTargets = extractAllMutationTargetPaths(input.rawArgs)
  if (input.enforceHookWriteDeny !== false && input.allowHostProtectedMaintenance !== true) {
    for (const candidate of allTargets) {
      if (isHardProtectedHookWritePath(candidate, input.cwd)) {
        return {
          allowed: false,
          status: "hook_write_deny",
          resolvedPath: path.resolve(input.cwd, candidate),
          preview: "hook_write_deny",
          message: `Error: [hook_write_deny] Protected path '${candidate}' cannot be modified mid-session.`
        }
      }
    }
  }

  const parsedArgs = parseJsonObjectSafe(input.rawArgs)
  const additionalRoots =
    input.additionalDirs && input.additionalDirs.length > 0
      ? [input.cwd, ...input.additionalDirs]
      : undefined

  if (normalizedTool === "patch") {
    const ops = extractPatchOperations(input.rawArgs)
    if (ops.length === 0) {
      return { allowed: true }
    }
    const existingTargets: Array<{
      readonly rawPath: string
      readonly resolved: string
      readonly stat: fs.Stats
      readonly diskBuf: Buffer
    }> = []
    const newTargets: Array<string> = []
    const allResolvedPaths: Array<string> = []
    const seenExisting = new Set<string>()
    const seenNew = new Set<string>()

    const inspectCandidate = (
      rawTargetPath: string,
      opKind: "add" | "update" | "delete"
    ): VerifyFilePreconditionAndSnapshotResult | null => {
      let targetResolved: string
      try {
        targetResolved = resolveToolPath(
          input.cwd,
          rawTargetPath,
          Boolean(input.confineWorkspace),
          additionalRoots
        )
      } catch (err) {
        void err
        return null
      }
      if (!allResolvedPaths.includes(targetResolved)) {
        allResolvedPaths.push(targetResolved)
      }
      if (!fs.existsSync(targetResolved)) {
        if ((opKind === "add" || opKind === "update") && !seenNew.has(targetResolved)) {
          seenNew.add(targetResolved)
          newTargets.push(targetResolved)
        }
        return null
      }
      let targetStat: fs.Stats
      let targetBuf: Buffer
      try {
        targetStat = fs.statSync(targetResolved)
        if (!targetStat.isFile()) return null
        targetBuf = fs.readFileSync(targetResolved)
      } catch (err) {
        void err
        return null
      }

      const requiresFresh =
        opKind !== "add" || targetStat.size > 0 || input.fileStateCache.has(targetResolved)
      if (requiresFresh) {
        const freshness = input.fileStateCache.checkFreshness(targetResolved, targetStat, targetBuf)
        const satisfiedByVirtualRead =
          freshness.status === "unread" && input.fileStateCache.hasVirtualRead(targetResolved)
        const allowUnread = freshness.status === "unread" && input.enforceReadBeforeEdit === false
        if (
          !satisfiedByVirtualRead &&
          !allowUnread &&
          (freshness.status === "unread" || freshness.status === "stale")
        ) {
          const displayPath = formatToolDisplayPath(input.cwd, targetResolved)
          if (freshness.status === "unread") {
            return {
              allowed: false,
              status: "unread",
              resolvedPath: targetResolved,
              preview: "read required before patch",
              message: `Error: File must be read before editing; call read first on '${rawTargetPath}'.\n[READ_HINT] Call read({"filePath": ${JSON.stringify(rawTargetPath)}}) first to inspect '${displayPath}' (${formatByteSize(targetStat.size)}).`
            }
          }
          const prevSnap = input.fileStateCache.getTextSnapshot(targetResolved)
          const extNote = formatExternalMutationNote(
            displayPath,
            freshness.reason,
            prevSnap,
            targetBuf
          )
          return {
            allowed: false,
            status: "stale",
            resolvedPath: targetResolved,
            preview: "file modified on disk",
            message: `Error: File modified on disk since last read; re-read before editing '${rawTargetPath}' (${freshness.reason}).\n${extNote}\n[READ_HINT] Call read({"filePath": ${JSON.stringify(rawTargetPath)}}) to refresh the latest disk state before retrying patch.`
          }
        }
      }

      if (!seenExisting.has(targetResolved)) {
        seenExisting.add(targetResolved)
        existingTargets.push({
          rawPath: rawTargetPath,
          resolved: targetResolved,
          stat: targetStat,
          diskBuf: targetBuf
        })
      }
      return null
    }

    for (const op of ops) {
      const failure = inspectCandidate(op.rawPath, op.kind)
      if (failure) return failure
      if (op.moveToRawPath) {
        const moveFailure = inspectCandidate(op.moveToRawPath, "add")
        if (moveFailure) return moveFailure
      }
    }

    let firstPreEditSnapshot: FilePreEditSnapshot | undefined
    let firstPreEditText: string | undefined
    for (const target of existingTargets) {
      const snap = input.turnSnapshots?.capturePreOverwriteSnapshot(
        input.turnNumber,
        target.resolved,
        {
          stat: target.stat,
          buffer: target.diskBuf
        }
      )
      if (firstPreEditSnapshot === undefined && snap !== undefined) {
        firstPreEditSnapshot = snap
      }
      if (
        firstPreEditText === undefined &&
        target.diskBuf.byteLength <= 512 * 1024 &&
        isValidUtf8Buffer(target.diskBuf)
      ) {
        firstPreEditText = target.diskBuf.toString("utf8")
      }
    }

    const pendingNewFileSnapshots: Array<PendingPreEditSnapshot> = []
    for (const newTarget of newTargets) {
      const pending = input.turnSnapshots?.preparePreEditSnapshot(input.turnNumber, newTarget)
      if (pending) pendingNewFileSnapshots.push(pending)
    }

    return {
      allowed: true,
      ...(allResolvedPaths[0] !== undefined ? { resolvedPath: allResolvedPaths[0] } : {}),
      ...(allResolvedPaths.length > 0 ? { resolvedPaths: allResolvedPaths } : {}),
      existedBefore: existingTargets.length > 0,
      ...(firstPreEditSnapshot !== undefined ? { preEditSnapshot: firstPreEditSnapshot } : {}),
      ...(pendingNewFileSnapshots[0] !== undefined
        ? { pendingNewFileSnapshot: pendingNewFileSnapshots[0] }
        : {}),
      ...(pendingNewFileSnapshots.length > 0 ? { pendingNewFileSnapshots } : {}),
      ...(firstPreEditText !== undefined ? { preEditText: firstPreEditText } : {})
    }
  }

  const rawPath = extractRawTargetPathFromObject(parsedArgs) ?? allTargets[0]
  if (!rawPath) {
    return { allowed: true }
  }

  let resolved: string
  try {
    resolved = resolveToolPath(input.cwd, rawPath, Boolean(input.confineWorkspace), additionalRoots)
  } catch (err) {
    void err
    return { allowed: true }
  }

  if (
    input.enforceHookWriteDeny !== false &&
    input.allowHostProtectedMaintenance !== true &&
    isHardProtectedHookWritePath(resolved, input.cwd)
  ) {
    return {
      allowed: false,
      status: "hook_write_deny",
      resolvedPath: resolved,
      preview: "hook_write_deny",
      message: `Error: [hook_write_deny] Protected path '${rawPath}' cannot be modified mid-session.`
    }
  }

  if (!fs.existsSync(resolved)) {
    const pendingNewFileSnapshot =
      normalizedTool === "write"
        ? input.turnSnapshots?.preparePreEditSnapshot(input.turnNumber, resolved)
        : undefined
    return {
      allowed: true,
      resolvedPath: resolved,
      resolvedPaths: [resolved],
      existedBefore: false,
      ...(pendingNewFileSnapshot !== undefined
        ? {
            pendingNewFileSnapshot,
            pendingNewFileSnapshots: [pendingNewFileSnapshot]
          }
        : {})
    }
  }

  let stat: fs.Stats
  try {
    stat = fs.statSync(resolved)
  } catch {
    return { allowed: true, resolvedPath: resolved }
  }
  if (!stat.isFile()) {
    return { allowed: true, resolvedPath: resolved }
  }

  let diskBuf: Buffer
  try {
    diskBuf = fs.readFileSync(resolved)
  } catch {
    return { allowed: true, resolvedPath: resolved }
  }

  const displayPath = formatToolDisplayPath(input.cwd, resolved)
  const requiresFreshRead =
    normalizedTool !== "write" || stat.size > 0 || input.fileStateCache.has(resolved)

  if (requiresFreshRead) {
    const freshness = input.fileStateCache.checkFreshness(resolved, stat, diskBuf)
    const satisfiedByVirtualRead =
      freshness.status === "unread" && input.fileStateCache.hasVirtualRead(resolved)
    const allowUnread = freshness.status === "unread" && input.enforceReadBeforeEdit === false
    if (
      !satisfiedByVirtualRead &&
      !allowUnread &&
      (freshness.status === "unread" || freshness.status === "stale")
    ) {
      let refreshedSuffix = ""
      if (normalizedTool === "edit" && input.enableHashlines !== false) {
        const hashlineEdits = extractHashlineEditsFromObject(parsedArgs)
        if (hashlineEdits !== undefined && isValidUtf8Buffer(diskBuf)) {
          const currentBody = stripLeadingUtf8Bom(utf8StrictDecoder.decode(diskBuf))
          const win = buildRefreshedAnchorWindowForEdits(currentBody, hashlineEdits)
          if (win) {
            refreshedSuffix = `\n\n${win.snippet}`
            input.fileStateCache.recordRead({
              path: resolved,
              dev: stat.dev > 0 ? stat.dev : undefined,
              ino: stat.ino > 0 ? stat.ino : undefined,
              mtimeMs: stat.mtimeMs,
              size: stat.size,
              offset: win.startLine,
              limit: win.endLine - win.startLine + 1,
              isPartialView: win.startLine > 1 || win.endLine < win.totalLines,
              contentHash: computeFileContentHash(diskBuf),
              byteLength: diskBuf.byteLength,
              readAtMs: Date.now(),
              lineCount: win.totalLines
            })
            input.fileStateCache.recordTextSnapshot(resolved, currentBody)
          }
        }
      }

      if (freshness.status === "unread") {
        if (normalizedTool === "write") {
          return {
            allowed: false,
            status: "unread",
            resolvedPath: resolved,
            preview: "read required before write",
            message: `Error: File must be read before editing; call read first on '${rawPath}' before overwriting an existing file.\n[READ_HINT] Call read({"filePath": ${JSON.stringify(rawPath)}}) first to inspect existing contents (${formatByteSize(stat.size)}) before overwriting.`
          }
        }
        const readHint =
          refreshedSuffix.length > 0
            ? refreshedSuffix
            : `\n[READ_HINT] Call read({"filePath": ${JSON.stringify(rawPath)}}) first to inspect '${displayPath}' (${formatByteSize(stat.size)}).`
        return {
          allowed: false,
          status: "unread",
          resolvedPath: resolved,
          preview: "read required before edit",
          message: `Error: File must be read before editing; call read first on '${rawPath}'.${readHint}`
        }
      }

      const prevSnap = input.fileStateCache.getTextSnapshot(resolved)
      const extNote = formatExternalMutationNote(displayPath, freshness.reason, prevSnap, diskBuf)
      const staleHint =
        refreshedSuffix.length > 0
          ? refreshedSuffix
          : `\n[READ_HINT] Call read({"filePath": ${JSON.stringify(rawPath)}}) to refresh the latest disk state before retrying ${normalizedTool}.`
      return {
        allowed: false,
        status: "stale",
        resolvedPath: resolved,
        preview: "file modified on disk",
        message: `Error: File modified on disk since last read; re-read before editing '${rawPath}' (${freshness.reason}).\n${extNote}${staleHint}`
      }
    }
  }

  const preEditSnapshot = input.turnSnapshots?.capturePreOverwriteSnapshot(
    input.turnNumber,
    resolved,
    {
      stat,
      buffer: diskBuf
    }
  )
  const preEditText =
    diskBuf.byteLength <= 512 * 1024 && isValidUtf8Buffer(diskBuf)
      ? diskBuf.toString("utf8")
      : undefined

  return {
    allowed: true,
    resolvedPath: resolved,
    resolvedPaths: [resolved],
    existedBefore: true,
    ...(preEditSnapshot !== undefined ? { preEditSnapshot } : {}),
    ...(preEditText !== undefined ? { preEditText } : {})
  }
}

export interface ToolPipelineShape {
  readonly repairCallArguments: <TTool extends RepairableEngineToolDescriptor>(input: {
    readonly calledName: string
    readonly rawArgs: string
    readonly toolMap: ReadonlyMap<string, TTool>
  }) => Effect.Effect<PreparedToolCallRepair<TTool>>
  readonly repairTargetArguments: (input: {
    readonly toolName: string
    readonly rawArgs: string
    readonly schema: object
  }) => RawToolArgsRepairResult
  readonly evaluateProtectedWriteDeny: (input: {
    readonly toolName: string
    readonly rawArgs: string
    readonly cwd: string
    readonly isReadOnly?: boolean | undefined
    readonly allowHostProtectedMaintenance?: boolean | undefined
  }) => ProtectedWriteDenyEvaluation
  readonly verifyFilePreconditionAndSnapshot: (
    input: VerifyFilePreconditionAndSnapshotInput
  ) => VerifyFilePreconditionAndSnapshotResult
  readonly evaluateProvenanceTaintGate: (
    input: EvaluateProvenanceTaintGateInput
  ) => ProvenanceTaintGateVerdict
  readonly runStages: <TAuth, TExecResult, TFinalOutcome>(
    input: RunToolPipelineStagesInput<TAuth, TExecResult, TFinalOutcome>
  ) => Effect.Effect<TFinalOutcome>
  readonly applySpillStage: (input: SpillStageInput) => string
  readonly normalizeUnifiedToolOutcome: (
    input: NormalizeUnifiedToolOutcomeInput
  ) => NormalizedUnifiedToolOutcome
}

export class ToolPipeline extends Context.Service<ToolPipeline, ToolPipelineShape>()(
  "@openagentsinc/agent/psionic-engine/ToolPipeline"
) {}

export const makeToolPipeline = Effect.fn("PsionicEngine.ToolPipeline.make")(function* () {
  const bus = yield* SessionEventBus

  const repairCallArguments = Effect.fn("PsionicEngine.ToolPipeline.repairCallArguments")(
    function* <TTool extends RepairableEngineToolDescriptor>(input: {
      readonly calledName: string
      readonly rawArgs: string
      readonly toolMap: ReadonlyMap<string, TTool>
    }) {
      const availableSet = new Set<string>(input.toolMap.keys())
      const alias = resolveToolNameAlias(input.calledName, availableSet)
      const resolvedTool = input.toolMap.get(alias.toolName)
      if (!resolvedTool) {
        return yield* Effect.succeed<PreparedToolCallRepair<TTool>>({
          resolvedTool: undefined,
          resolvedToolName: alias.toolName,
          aliasedToolName: alias.aliased,
          ...(alias.repairNote !== undefined ? { aliasNote: alias.repairNote } : {}),
          outerRepair: undefined,
          effectiveRawArgs: input.rawArgs
        })
      }

      const outerRepair = repairRawToolArgs(
        input.rawArgs,
        resolvedTool.parameters as JsonSchemaLike,
        {
          toolName: resolvedTool.name
        }
      )
      return yield* Effect.succeed<PreparedToolCallRepair<TTool>>({
        resolvedTool,
        resolvedToolName: resolvedTool.name,
        aliasedToolName: alias.aliased,
        ...(alias.repairNote !== undefined ? { aliasNote: alias.repairNote } : {}),
        outerRepair,
        effectiveRawArgs: outerRepair.ok ? outerRepair.rawArgs : input.rawArgs
      })
    }
  )

  const repairTargetArguments = (input: {
    readonly toolName: string
    readonly rawArgs: string
    readonly schema: object
  }): RawToolArgsRepairResult =>
    repairRawToolArgs(input.rawArgs, input.schema as JsonSchemaLike, { toolName: input.toolName })

  const runStages = Effect.fn("PsionicEngine.ToolPipeline.runStages")(function* <
    TAuth,
    TExecResult,
    TFinalOutcome
  >(input: RunToolPipelineStagesInput<TAuth, TExecResult, TFinalOutcome>) {
    yield* bus.publish({
      sessionId: input.sessionId,
      kind: "tool.started",
      turnId: input.turnId,
      payload: {
        toolCallId: input.toolCallId,
        toolName: input.toolName,
        effectiveToolName: input.effectiveToolName
      }
    })

    const authDecision = yield* input.authorize()
    if (!authDecision.allowed) {
      yield* bus.publish({
        sessionId: input.sessionId,
        kind: "tool.completed",
        turnId: input.turnId,
        payload: {
          toolCallId: input.toolCallId,
          toolName: input.toolName,
          effectiveToolName: input.effectiveToolName,
          authorized: false
        }
      })
      return authDecision.deniedOutcome
    }

    const execResult = yield* input.execute(authDecision.auth)
    const finalOutcome = yield* input.postProcess(authDecision.auth, execResult)

    yield* bus.publish({
      sessionId: input.sessionId,
      kind: "tool.completed",
      turnId: input.turnId,
      payload: {
        toolCallId: input.toolCallId,
        toolName: input.toolName,
        effectiveToolName: input.effectiveToolName,
        authorized: true
      }
    })

    return finalOutcome
  })

  const applySpillStage = (input: SpillStageInput): string => {
    if (!input.shouldSpill) return input.content
    const source = input.rawOutput ?? input.content
    try {
      return input.spill(source)
    } catch {
      return input.content
    }
  }

  const normalizeUnifiedToolOutcome = (
    input: NormalizeUnifiedToolOutcomeInput
  ): NormalizedUnifiedToolOutcome => {
    const scrubText = input.scrub ?? ((s: string) => s)
    const scrubbedContent = scrubText(input.content)
    const scrubbedModelSource =
      input.ok && input.modelContentOverride !== undefined
        ? scrubText(input.modelContentOverride)
        : scrubbedContent
    const scrubbedRawOutput = input.rawOutput !== undefined ? scrubText(input.rawOutput) : undefined
    const scrubbedPreview = scrubText(input.preview)

    const spilledUiBase =
      input.shouldSpill && input.spill
        ? applySpillStage({
            content: scrubbedContent,
            ...(scrubbedRawOutput !== undefined ? { rawOutput: scrubbedRawOutput } : {}),
            shouldSpill: true,
            spill: input.spill
          })
        : scrubbedContent

    const shouldSpillModel =
      Boolean(input.shouldSpill && input.spill) &&
      (input.modelContentOverride === undefined ||
        scrubbedModelSource.length >= scrubbedContent.length)
    const spilledModelBase =
      shouldSpillModel && input.spill
        ? applySpillStage({
            content: scrubbedModelSource,
            ...(input.modelContentOverride === undefined && scrubbedRawOutput !== undefined
              ? { rawOutput: scrubbedRawOutput }
              : {}),
            shouldSpill: true,
            spill: input.spill
          })
        : scrubbedModelSource

    const notesSuffix =
      input.contextNotes && input.contextNotes.length > 0
        ? `\n\n${input.contextNotes.map((n) => scrubText(n)).join("\n")}`
        : ""
    const feedbackSuffix = input.feedbackNote ? `\n\n${scrubText(input.feedbackNote)}` : ""
    const modelContent = `${spilledModelBase}${notesSuffix}${feedbackSuffix}`

    const uiContent = !input.ok ? modelContent : (scrubbedRawOutput ?? spilledUiBase)

    return {
      modelContent,
      uiContent,
      scrubbedPreview
    }
  }

  return ToolPipeline.of({
    repairCallArguments,
    repairTargetArguments,
    evaluateProtectedWriteDeny,
    verifyFilePreconditionAndSnapshot,
    evaluateProvenanceTaintGate,
    runStages,
    applySpillStage,
    normalizeUnifiedToolOutcome
  })
})

export const ToolPipelineLayer = Layer.effect(ToolPipeline, makeToolPipeline())

export const ToolPipelineNode = makeLocationNode({
  service: ToolPipeline,
  layer: ToolPipelineLayer,
  deps: [SessionEventBusNode]
})
