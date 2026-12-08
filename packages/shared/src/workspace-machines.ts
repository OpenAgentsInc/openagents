/**
 * Shared types, `#authority` policy mirror (`runtime/cloud/workspace-machine-policy.coax`),
 * confined relative-path sanitizer, and atomic unified-diff patch applier for Foundation 7 (#14494).
 */

export type MachineBackendKind = "cloud_sandbox" | "byo_host" | "gpu_worker"
export type MachineLifecycleState = "running" | "stopped"
export type MachineIoKind = "exec" | "file_rw" | "apply_patch"
export type MachineShutdownDanceDecision =
  | "keep_running"
  | "force_stop"
  | "refuse_busy_pid"
  | "max_run_cutoff"
  | "idle_stop"

export const MACHINE_MAX_EXEC_CMD_BYTES = 65_536
export const MACHINE_MAX_EXEC_TIMEOUT_SEC = 120
export const MACHINE_MAX_INLINE_FILE_BYTES = 1_048_576
export const MACHINE_MAX_PATCH_BYTES = 524_288
export const MACHINE_SLICE_HEARTBEAT_SEC = 45
export const MACHINE_MAX_SALVAGE_FILES = 256
export const MACHINE_MAX_SALVAGE_BYTES = 16_777_216

export const isValidMachineSlug = (slug: string): boolean =>
  slug.length >= 2 && slug.length <= 48 && /^[a-z][a-z0-9_-]*$/.test(slug)

export const isValidMachineImageDigest = (digest: string): boolean =>
  digest.length === 71 && /^sha256:[0-9a-f]{64}$/.test(digest)

export const backendKindToCode = (kind: string): number => {
  if (kind === "cloud_sandbox") return 1
  if (kind === "byo_host") return 2
  if (kind === "gpu_worker") return 3
  return 0
}

export const admitMachineProfile = (params: {
  readonly backendKind: string
  readonly vcpu: number
  readonly memoryMib: number
  readonly idleTimeoutSec: number
  readonly maxRunSec: number
}): boolean => {
  const code = backendKindToCode(params.backendKind)
  return (
    code >= 1 &&
    code <= 3 &&
    Number.isInteger(params.vcpu) &&
    params.vcpu >= 1 &&
    params.vcpu <= 64 &&
    Number.isInteger(params.memoryMib) &&
    params.memoryMib >= 512 &&
    params.memoryMib <= 262_144 &&
    Number.isInteger(params.idleTimeoutSec) &&
    params.idleTimeoutSec >= 60 &&
    params.idleTimeoutSec <= 86_400 &&
    Number.isInteger(params.maxRunSec) &&
    params.maxRunSec >= params.idleTimeoutSec &&
    params.maxRunSec <= 604_800
  )
}

export const admitMachineIo = (params: {
  readonly opKind: MachineIoKind
  readonly payloadBytes: number
  readonly timeoutSec: number
}): boolean => {
  if (!Number.isInteger(params.payloadBytes) || !Number.isInteger(params.timeoutSec)) {
    return false
  }
  if (params.opKind === "exec") {
    return (
      params.payloadBytes >= 1 &&
      params.payloadBytes <= MACHINE_MAX_EXEC_CMD_BYTES &&
      params.timeoutSec >= 1 &&
      params.timeoutSec <= MACHINE_MAX_EXEC_TIMEOUT_SEC
    )
  }
  if (params.opKind === "file_rw") {
    return (
      params.payloadBytes >= 0 &&
      params.payloadBytes <= MACHINE_MAX_INLINE_FILE_BYTES &&
      params.timeoutSec === 0
    )
  }
  if (params.opKind === "apply_patch") {
    return (
      params.payloadBytes >= 1 &&
      params.payloadBytes <= MACHINE_MAX_PATCH_BYTES &&
      params.timeoutSec === 0
    )
  }
  return false
}

export const decideMachineShutdownDance = (params: {
  readonly force: boolean
  readonly activePidAlive: boolean
  readonly inFlightExecCount: number
  readonly idleStopEnabled: boolean
  readonly idleElapsedSec: number
  readonly idleTimeoutSec: number
  readonly runElapsedSec: number
  readonly maxRunSec: number
}): MachineShutdownDanceDecision => {
  if (params.force) return "force_stop"
  if (params.runElapsedSec >= params.maxRunSec) return "max_run_cutoff"
  if (params.activePidAlive || params.inFlightExecCount > 0) return "refuse_busy_pid"
  if (params.idleStopEnabled && params.idleElapsedSec >= params.idleTimeoutSec) return "idle_stop"
  return "keep_running"
}

export const admitMachineSalvage = (params: {
  readonly timedOut: boolean
  readonly dirtyFileCount: number
  readonly totalSalvageBytes: number
}): boolean =>
  params.timedOut &&
  Number.isInteger(params.dirtyFileCount) &&
  params.dirtyFileCount >= 1 &&
  params.dirtyFileCount <= MACHINE_MAX_SALVAGE_FILES &&
  Number.isInteger(params.totalSalvageBytes) &&
  params.totalSalvageBytes >= 1 &&
  params.totalSalvageBytes <= MACHINE_MAX_SALVAGE_BYTES

export const normalizeConfinedRelativePath = (
  rawPath: string
): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly reason: string } => {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: "Path must not be empty." }
  }
  if (trimmed.includes("\0") || trimmed.includes("\\")) {
    return { ok: false, reason: "Path contains forbidden characters." }
  }
  if (trimmed.startsWith("/")) {
    return { ok: false, reason: "Path must be relative to the machine workspace root." }
  }
  const parts = trimmed.split("/").filter((seg) => seg.length > 0 && seg !== ".")
  if (parts.length === 0) {
    return { ok: false, reason: "Path must target a file or subdirectory inside the workspace." }
  }
  for (const seg of parts) {
    if (seg === ".." || seg === ".oa_slice_run.pid") {
      return { ok: false, reason: `Forbidden path segment '${seg}'.` }
    }
  }
  return { ok: true, path: parts.join("/") }
}

interface ParsedHunk {
  readonly oldStart: number
  readonly oldCount: number
  readonly newStart: number
  readonly newCount: number
  readonly lines: ReadonlyArray<string>
}

interface ParsedFilePatch {
  readonly oldPath: string | null
  readonly newPath: string | null
  readonly hunks: ReadonlyArray<ParsedHunk>
}

const stripDiffPrefix = (headerPath: string): string | null => {
  const token = headerPath.trim().split(/\t|\s+/)[0] ?? ""
  if (!token || token === "/dev/null") return null
  if (token.startsWith("a/") || token.startsWith("b/")) return token.slice(2)
  return token
}

export const parseUnifiedDiff = (
  patchText: string
):
  | { readonly ok: true; readonly files: ReadonlyArray<ParsedFilePatch> }
  | { readonly ok: false; readonly reason: string } => {
  const rawLines = patchText.replace(/\r\n/g, "\n").split("\n")
  const files: Array<ParsedFilePatch> = []
  let idx = 0

  while (idx < rawLines.length) {
    const line = rawLines[idx]!
    if (!line.startsWith("--- ")) {
      idx += 1
      continue
    }
    const nextLine = rawLines[idx + 1]
    if (!nextLine || !nextLine.startsWith("+++ ")) {
      return { ok: false, reason: `Malformed unified diff: missing '+++' header near line ${idx + 1}.` }
    }
    const oldPath = stripDiffPrefix(line.slice(4))
    const newPath = stripDiffPrefix(nextLine.slice(4))
    if (oldPath !== null) {
      const check = normalizeConfinedRelativePath(oldPath)
      if (!check.ok) return { ok: false, reason: check.reason }
    }
    if (newPath !== null) {
      const check = normalizeConfinedRelativePath(newPath)
      if (!check.ok) return { ok: false, reason: check.reason }
    }
    if (oldPath === null && newPath === null) {
      return { ok: false, reason: "Patch file entry cannot have both old and new paths as /dev/null." }
    }
    idx += 2
    const hunks: Array<ParsedHunk> = []
    while (idx < rawLines.length && rawLines[idx]!.startsWith("@@ ")) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(rawLines[idx]!)
      if (!m) {
        return { ok: false, reason: `Malformed hunk header at line ${idx + 1}: '${rawLines[idx]}'.` }
      }
      const oldStart = Number.parseInt(m[1]!, 10)
      const oldCount = m[2] !== undefined ? Number.parseInt(m[2], 10) : 1
      const newStart = Number.parseInt(m[3]!, 10)
      const newCount = m[4] !== undefined ? Number.parseInt(m[4], 10) : 1
      idx += 1
      const hunkLines: Array<string> = []
      let seenOld = 0
      let seenNew = 0
      while (idx < rawLines.length && (seenOld < oldCount || seenNew < newCount)) {
        const hl = rawLines[idx]!
        if (hl.startsWith("\\ No newline at end of file")) {
          idx += 1
          continue
        }
        const prefix = hl[0]
        if (prefix === " ") {
          seenOld += 1
          seenNew += 1
          hunkLines.push(hl)
        } else if (prefix === "-") {
          seenOld += 1
          hunkLines.push(hl)
        } else if (prefix === "+") {
          seenNew += 1
          hunkLines.push(hl)
        } else {
          return {
            ok: false,
            reason: `Unexpected line in hunk near line ${idx + 1}: expected ' ', '+', or '-'.`
          }
        }
        idx += 1
      }
      if (seenOld !== oldCount || seenNew !== newCount) {
        return {
          ok: false,
          reason: `Truncated hunk: expected -${oldCount}/+${newCount}, got -${seenOld}/+${seenNew}.`
        }
      }
      while (idx < rawLines.length && rawLines[idx]!.startsWith("\\ No newline at end of file")) {
        idx += 1
      }
      hunks.push({ oldStart, oldCount, newStart, newCount, lines: hunkLines })
    }
    if (hunks.length === 0) {
      return { ok: false, reason: `File patch for '${newPath ?? oldPath}' contains zero hunks.` }
    }
    files.push({ oldPath, newPath, hunks })
  }

  if (files.length === 0) {
    return { ok: false, reason: "Unified diff contains zero file patches." }
  }
  return { ok: true, files }
}

const splitTextLines = (content: string): Array<string> => {
  if (content.length === 0) return []
  const normalized = content.replace(/\r\n/g, "\n")
  const lines = normalized.split("\n")
  if (lines[lines.length - 1] === "") lines.pop()
  return lines
}

export const applyUnifiedDiffInMemory = (
  existingFiles: ReadonlyMap<string, string | null>,
  patchText: string
):
  | {
      readonly ok: true
      readonly updatedFiles: ReadonlyMap<string, string | null>
      readonly touchedPaths: ReadonlyArray<string>
    }
  | { readonly ok: false; readonly reason: string } => {
  const parsed = parseUnifiedDiff(patchText)
  if (!parsed.ok) return parsed

  const working = new Map<string, string | null>(existingFiles)
  const touched: Array<string> = []

  for (const fp of parsed.files) {
    const sourceKey = fp.oldPath ? normalizeConfinedRelativePath(fp.oldPath) : null
    const targetKey = fp.newPath ? normalizeConfinedRelativePath(fp.newPath) : null
    if (sourceKey && !sourceKey.ok) return { ok: false, reason: sourceKey.reason }
    if (targetKey && !targetKey.ok) return { ok: false, reason: targetKey.reason }

    const srcRel = sourceKey ? sourceKey.path : null
    const dstRel = targetKey ? targetKey.path : null

    const currentContent = srcRel !== null ? (working.get(srcRel) ?? null) : ""
    if (srcRel !== null && currentContent === null) {
      return { ok: false, reason: `Target file '${srcRel}' does not exist for patch.` }
    }

    const srcLines = splitTextLines(currentContent ?? "")
    const outLines: Array<string> = []
    let cursor = 0

    for (const hunk of fp.hunks) {
      const hunkStartIdx = hunk.oldCount === 0 ? Math.max(0, hunk.oldStart) : hunk.oldStart - 1
      if (hunkStartIdx < cursor || hunkStartIdx > srcLines.length) {
        return {
          ok: false,
          reason: `Hunk start ${hunk.oldStart} out of bounds for '${srcRel ?? dstRel}'.`
        }
      }
      while (cursor < hunkStartIdx) {
        outLines.push(srcLines[cursor]!)
        cursor += 1
      }
      for (const hl of hunk.lines) {
        const tag = hl[0]
        const text = hl.slice(1)
        if (tag === " " || tag === "-") {
          if (cursor >= srcLines.length || srcLines[cursor] !== text) {
            return {
              ok: false,
              reason: `Patch context mismatch in '${srcRel ?? dstRel}' at line ${cursor + 1}.`
            }
          }
          if (tag === " ") outLines.push(text)
          cursor += 1
        } else if (tag === "+") {
          outLines.push(text)
        }
      }
    }
    while (cursor < srcLines.length) {
      outLines.push(srcLines[cursor]!)
      cursor += 1
    }

    if (dstRel === null && srcRel !== null) {
      working.set(srcRel, null)
      touched.push(srcRel)
    } else if (dstRel !== null) {
      if (srcRel !== null && srcRel !== dstRel) {
        working.set(srcRel, null)
        touched.push(srcRel)
      }
      const rendered = outLines.length > 0 ? `${outLines.join("\n")}\n` : ""
      working.set(dstRel, rendered)
      touched.push(dstRel)
    }
  }

  return { ok: true, updatedFiles: working, touchedPaths: Array.from(new Set(touched)) }
}
