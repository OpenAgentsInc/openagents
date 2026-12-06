// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Session-scoped disk-backed tool-output spilling (`50 MiB` LRU quota, `0600` permissions)
 * and live terminal YAML frontmatter + scrollback mirrors (`#14255`).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const DEFAULT_TOOL_OUTPUT_QUOTA_BYTES = 50 * 1024 * 1024 // 50 MiB
export const DEFAULT_TOOL_OUTPUT_EVICTION_HEADROOM_BYTES = 1 * 1024 * 1024 // 1 MiB
export const DEFAULT_TERMINAL_MIRROR_MAX_SCROLLBACK_CHARS = 32_000

let monotonicSpillClockMs = 0
let atomicTmpCounter = 0
const MAX_SPILL_SEQ_CACHE_DIRS = 1_024
const lastSpillSeqByDir = new Map<string, number>()

export const resetSpillSequenceCacheForTests = (): void => {
  lastSpillSeqByDir.clear()
}

export const sanitizeSpillToolSlug = (toolName?: string): string => {
  if (!toolName) return ""
  const trimmed = toolName.trim()
  if (trimmed.length === 0) return ""
  const leaf = trimmed.includes(".") ? (trimmed.split(".").pop() ?? trimmed) : trimmed
  return leaf
    .toLowerCase()
    .replace(/\d{5,}/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20)
    .replace(/-+$/g, "")
}

const allocateNextSpillFilename = (toolOutputsDir: string, toolName?: string): string => {
  const dirKey = path.resolve(toolOutputsDir)
  let dirExists = false
  let maxDiskSeq = 0
  try {
    const entries = fs.readdirSync(toolOutputsDir)
    dirExists = true
    for (const name of entries) {
      if (name.includes(".tmp.")) continue
      const match = /^out-(\d+)(?:-[a-z0-9-]+)?\.txt$/i.exec(name)
      if (!match?.[1]) continue
      const parsed = Number.parseInt(match[1], 10)
      if (Number.isSafeInteger(parsed) && parsed > maxDiskSeq) {
        maxDiskSeq = parsed
      }
    }
  } catch {
    dirExists = false
  }

  const inMemorySeq = dirExists ? (lastSpillSeqByDir.get(dirKey) ?? 0) : 0
  let nextSeq = Math.max(maxDiskSeq, inMemorySeq) + 1
  const slug = sanitizeSpillToolSlug(toolName)
  const formatName = (seq: number): string => {
    const padded = String(seq).padStart(4, "0")
    return slug.length > 0 ? `out-${padded}-${slug}.txt` : `out-${padded}.txt`
  }

  while (dirExists && fs.existsSync(path.join(toolOutputsDir, formatName(nextSeq)))) {
    nextSeq += 1
  }

  lastSpillSeqByDir.delete(dirKey)
  lastSpillSeqByDir.set(dirKey, nextSeq)
  if (lastSpillSeqByDir.size > MAX_SPILL_SEQ_CACHE_DIRS) {
    const oldest = lastSpillSeqByDir.keys().next().value
    if (oldest !== undefined) lastSpillSeqByDir.delete(oldest)
  }

  return formatName(nextSeq)
}

export const resolveOpenAgentsSessionsRoot = (overrideDir?: string): string => {
  const explicit = overrideDir?.trim() || process.env["OA_SESSIONS_DIR"]?.trim()
  if (explicit && explicit.length > 0) {
    return path.resolve(explicit)
  }
  return path.join(os.homedir(), ".openagents", "sessions")
}

export const sanitizeArtifactSegment = (raw: string, fallback = "default"): string => {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/^\.+$/, "_")
    .slice(0, 128)
  return cleaned.length > 0 ? cleaned : fallback
}

export const resolveSessionArtifactsDir = (sessionId: string, sessionsRoot?: string): string =>
  path.join(resolveOpenAgentsSessionsRoot(sessionsRoot), sanitizeArtifactSegment(sessionId, "session"))

export const resolveSessionToolOutputsDir = (sessionId: string, sessionsRoot?: string): string =>
  path.join(resolveSessionArtifactsDir(sessionId, sessionsRoot), "tool-outputs")

export const resolveSessionTerminalsDir = (sessionId: string, sessionsRoot?: string): string =>
  path.join(resolveSessionArtifactsDir(sessionId, sessionsRoot), "terminals")

export const resolveSessionMcpsDir = (sessionId: string, sessionsRoot?: string): string =>
  path.join(resolveSessionArtifactsDir(sessionId, sessionsRoot), "mcps")

/**
 * Candidate global `tool-output` directories used by upstream `@opencode/core` (`ToolOutput`).
 * Whitelisted read-only as defense-in-depth so confined workspaces (`OA_AGENT_CONFINE_CWD=1`)
 * never deadlock if any upstream/non-plugin path emits a `tool_<id>` spill artifact (#14262).
 */
export const resolveOpenCodeGlobalToolOutputDirs = (homedir = os.homedir()): Array<string> => {
  const candidates: Array<string> = []
  const xdgDataHome = process.env["XDG_DATA_HOME"]?.trim()
  if (xdgDataHome) {
    candidates.push(path.resolve(xdgDataHome, "opencode", "tool-output"))
  }
  const localAppData = process.env["LOCALAPPDATA"]?.trim()
  if (localAppData) {
    candidates.push(path.resolve(localAppData, "opencode", "tool-output"))
  }
  candidates.push(path.resolve(homedir, ".local", "share", "opencode", "tool-output"))
  candidates.push(path.resolve(homedir, "Library", "Application Support", "opencode", "tool-output"))
  return Array.from(new Set(candidates))
}

export const countTextLines = (text: string): number => {
  if (text.length === 0) return 0
  let lines = 1
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines += 1
  }
  return lines
}

const writeUtf8Atomically0600 = (targetPath: string, content: string): void => {
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  atomicTmpCounter = (atomicTmpCounter + 1) % 1_000_000
  const tmpPath = `${targetPath}.tmp.${process.pid}.${atomicTmpCounter}`
  try {
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 })
    if (process.platform !== "win32") {
      try {
        fs.chmodSync(tmpPath, 0o600)
      } catch {
        // ignore chmod failures on synthetic filesystems
      }
    }
    fs.renameSync(tmpPath, targetPath)
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true })
    } catch {
      // ignore cleanup failure
    }
    throw err
  }
}

interface ExistingSpillFile {
  readonly absPath: string
  readonly sizeBytes: number
  readonly mtimeMs: number
}

const collectAllSessionToolOutputFiles = (sessionsRoot: string): Array<ExistingSpillFile> => {
  const files: Array<ExistingSpillFile> = []
  let sessionDirs: Array<fs.Dirent> = []
  try {
    sessionDirs = fs.readdirSync(sessionsRoot, { withFileTypes: true })
  } catch {
    return files
  }

  for (const sDir of sessionDirs) {
    if (!sDir.isDirectory()) continue
    const toolOutDir = path.join(sessionsRoot, sDir.name, "tool-outputs")
    let entries: Array<fs.Dirent> = []
    try {
      entries = fs.readdirSync(toolOutDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (entry.name.includes(".tmp.")) continue
      const absPath = path.join(toolOutDir, entry.name)
      try {
        const st = fs.statSync(absPath)
        files.push({
          absPath,
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs
        })
      } catch {
        // file may have been concurrently evicted
      }
    }
  }

  files.sort((a, b) => {
    if (a.mtimeMs !== b.mtimeMs) return a.mtimeMs - b.mtimeMs
    return a.absPath.localeCompare(b.absPath)
  })
  return files
}

const sliceUtf8ToMaxBytes = (text: string, maxBytes: number): string => {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text
  const buf = Buffer.from(text, "utf8")
  return buf.subarray(0, Math.max(0, maxBytes)).toString("utf8")
}

export interface SpillOversizedToolOutputInput {
  readonly sessionId: string
  readonly callId?: string | undefined
  readonly toolName?: string | undefined
  readonly rawText: string
  readonly targetChars: number
  readonly targetLines?: number | undefined
  readonly sessionsRoot?: string | undefined
  readonly maxQuotaBytes?: number | undefined
  readonly evictionHeadroomBytes?: number | undefined
}

export interface SpillOversizedToolOutputResult {
  readonly spillPath: string
  readonly truncatedText: string
  readonly totalBytes: number
  readonly storedBytes: number
  readonly totalLines: number
  readonly omittedChars: number
  readonly omittedLines: number
  readonly evictedFiles: number
  readonly totalDirectoryBytes: number
}

/**
 * Atomically writes complete oversized tool/MCP output (`0600`) to a short sequential
 * file in `<sessionsRoot>/<sessionId>/tool-outputs/out-NNNN[-<tool>].txt` (#14375), enforces the
 * `50 MiB` LRU quota across `<sessionsRoot>/*\/tool-outputs/`, and returns a
 * head+tail preview embedding the exact spill path, byte count, and line count.
 */
export const spillOversizedToolOutput = (
  input: SpillOversizedToolOutputInput
): SpillOversizedToolOutputResult => {
  const root = resolveOpenAgentsSessionsRoot(input.sessionsRoot)
  const maxQuotaBytes = Math.max(4_096, input.maxQuotaBytes ?? DEFAULT_TOOL_OUTPUT_QUOTA_BYTES)
  const headroomBytes = Math.min(
    Math.floor(maxQuotaBytes * 0.25),
    Math.max(0, input.evictionHeadroomBytes ?? DEFAULT_TOOL_OUTPUT_EVICTION_HEADROOM_BYTES)
  )

  const toolOutputsDir = resolveSessionToolOutputsDir(input.sessionId, root)
  const spillFilename = allocateNextSpillFilename(toolOutputsDir, input.toolName)
  const spillPath = path.join(toolOutputsDir, spillFilename)

  const totalBytes = Buffer.byteLength(input.rawText, "utf8")
  const totalLines = countTextLines(input.rawText)
  const payloadToWrite =
    totalBytes > maxQuotaBytes ? sliceUtf8ToMaxBytes(input.rawText, maxQuotaBytes) : input.rawText
  const storedBytes = Buffer.byteLength(payloadToWrite, "utf8")

  const existing = collectAllSessionToolOutputFiles(root).filter((f) => f.absPath !== spillPath)
  let currentBytes = existing.reduce((acc, f) => acc + f.sizeBytes, 0)
  let evictedFiles = 0

  if (currentBytes + storedBytes > maxQuotaBytes) {
    const targetCeiling = Math.max(0, maxQuotaBytes - headroomBytes - storedBytes)
    for (const victim of existing) {
      if (currentBytes <= targetCeiling) break
      try {
        fs.rmSync(victim.absPath, { force: true })
        currentBytes = Math.max(0, currentBytes - victim.sizeBytes)
        evictedFiles += 1
      } catch {
        // ignore concurrent deletion
      }
    }
  }

  writeUtf8Atomically0600(spillPath, payloadToWrite)
  monotonicSpillClockMs = Math.max(Date.now(), monotonicSpillClockMs + 1)
  try {
    const tsSec = monotonicSpillClockMs / 1000
    fs.utimesSync(spillPath, tsSec, tsSec)
  } catch {
    // ignore utimes failures on read-only/virtual mounts
  }

  const totalDirectoryBytes = currentBytes + storedBytes

  // Build head+tail stub preserving 60% for deep error tails (matching shrinkHeadTail) while
  // embedding exact spill path, omitted chars/lines, and total bytes/lines.
  const isCompactTarget = input.targetChars <= 6_000
  const buildMarker = (
    omittedC: number,
    omittedL: number,
    startLine?: number,
    endLine?: number
  ): string => {
    const lineRange =
      startLine !== undefined && endLine !== undefined ? `, lines ${startLine}..${endLine}` : ""
    return isCompactTarget
      ? `\n... [trimmed tool output: omitted ${omittedC.toLocaleString("en-US")} chars / ${omittedL.toLocaleString("en-US")} lines${lineRange} (${totalBytes.toLocaleString("en-US")} bytes, ${totalLines.toLocaleString("en-US")} lines total) — full output saved to ${spillPath}] ...\n`
      : `\n... [trimmed tool output: omitted ${omittedC.toLocaleString("en-US")} chars / ${omittedL.toLocaleString("en-US")} lines${lineRange} (${totalBytes.toLocaleString("en-US")} bytes, ${totalLines.toLocaleString("en-US")} lines total) — full output saved to ${spillPath}; use \`grep\` or \`read\` (offset/limit) on that path without re-running the command] ...\n`
  }

  const preliminaryMarker = buildMarker(input.rawText.length, totalLines, 1, totalLines)
  const avail = Math.max(128, input.targetChars - preliminaryMarker.length - 96)
  const headLen = Math.max(48, Math.floor(avail * 0.4))
  const tailLen = Math.max(48, avail - headLen)

  const exceedsChars = input.rawText.length > headLen + tailLen
  const targetLines =
    typeof input.targetLines === "number" && Number.isFinite(input.targetLines) && input.targetLines > 0
      ? Math.floor(input.targetLines)
      : 0
  const exceedsLines = targetLines > 0 && totalLines > targetLines

  let truncatedText: string
  let omittedChars = 0
  let omittedLines = 0

  if (!exceedsChars && !exceedsLines) {
    truncatedText = `${input.rawText}\n[trimmed tool output: full output (${totalBytes.toLocaleString("en-US")} bytes, ${totalLines.toLocaleString("en-US")} lines) saved to ${spillPath}]`
  } else {
    let headEnd = exceedsChars ? headLen : input.rawText.length
    let tailStart = exceedsChars ? input.rawText.length - tailLen : 0

    if (exceedsLines) {
      const rawLines = input.rawText.split("\n")
      const headLineBudget = Math.max(4, Math.floor(targetLines * 0.4))
      const tailLineBudget = Math.max(4, targetLines - headLineBudget)
      if (rawLines.length > headLineBudget + tailLineBudget) {
        const lineHeadLen = rawLines.slice(0, headLineBudget).join("\n").length
        const lineTailLen = rawLines.slice(rawLines.length - tailLineBudget).join("\n").length
        headEnd = exceedsChars ? Math.min(headEnd, lineHeadLen) : lineHeadLen
        tailStart = exceedsChars
          ? Math.max(tailStart, input.rawText.length - lineTailLen)
          : input.rawText.length - lineTailLen
      }
    }

    if (tailStart <= headEnd) {
      headEnd = Math.min(headLen, Math.floor(input.rawText.length * 0.4))
      tailStart = Math.max(headEnd + 1, input.rawText.length - Math.min(tailLen, Math.floor(input.rawText.length * 0.4)))
    }

    const head = input.rawText.slice(0, headEnd)
    const middle = input.rawText.slice(headEnd, tailStart)
    const tail = input.rawText.slice(tailStart)
    omittedChars = middle.length
    omittedLines = countTextLines(middle)
    const startLine = Math.max(1, countTextLines(head))
    const endLine = Math.max(startLine, totalLines - countTextLines(tail) + 1)
    const marker = buildMarker(omittedChars, omittedLines, startLine, endLine)
    truncatedText = `${head}${marker}${tail}`
  }

  return {
    spillPath,
    truncatedText,
    totalBytes,
    storedBytes,
    totalLines,
    omittedChars,
    omittedLines,
    evictedFiles,
    totalDirectoryBytes
  }
}

export interface TerminalMirrorMetadata {
  readonly sessionId: string
  readonly shellId: string
  readonly pid: number | null
  readonly cwd: string
  readonly active: boolean
  readonly lastCommand: string
  readonly lastExitCode: number | null
  readonly startedAt: string | number
  readonly scrollback: string
  readonly sessionsRoot?: string | undefined
  readonly maxScrollbackChars?: number | undefined
}

const yamlScalar = (val: string): string => JSON.stringify(val)

export const formatTerminalMirrorContent = (meta: TerminalMirrorMetadata): string => {
  const startedIso =
    typeof meta.startedAt === "number"
      ? new Date(meta.startedAt).toISOString()
      : meta.startedAt.trim() || new Date(0).toISOString()
  const maxScroll = Math.max(512, meta.maxScrollbackChars ?? DEFAULT_TERMINAL_MIRROR_MAX_SCROLLBACK_CHARS)
  const cleanScroll =
    meta.scrollback.length > maxScroll ? meta.scrollback.slice(-maxScroll) : meta.scrollback

  const headerLines = [
    "---",
    `shell_id: ${yamlScalar(meta.shellId)}`,
    `pid: ${meta.pid !== null && Number.isFinite(meta.pid) ? meta.pid : "null"}`,
    `cwd: ${yamlScalar(meta.cwd)}`,
    `active: ${meta.active ? "true" : "false"}`,
    `last_command: ${yamlScalar(meta.lastCommand)}`,
    `last_exit_code: ${meta.lastExitCode !== null && Number.isFinite(meta.lastExitCode) ? meta.lastExitCode : "null"}`,
    `started_at: ${yamlScalar(startedIso)}`,
    "---"
  ]

  return cleanScroll.length > 0
    ? `${headerLines.join("\n")}\n${cleanScroll.endsWith("\n") ? cleanScroll : `${cleanScroll}\n`}`
    : `${headerLines.join("\n")}\n`
}

export const writeTerminalMirror = (meta: TerminalMirrorMetadata): string => {
  const terminalsDir = resolveSessionTerminalsDir(meta.sessionId, meta.sessionsRoot)
  const safeShellId = sanitizeArtifactSegment(meta.shellId, "shell")
  const mirrorPath = path.join(terminalsDir, `${safeShellId}.txt`)
  const rendered = formatTerminalMirrorContent(meta)
  writeUtf8Atomically0600(mirrorPath, rendered)
  return mirrorPath
}

export const removeTerminalMirror = (
  sessionId: string,
  shellId: string,
  sessionsRoot?: string
): void => {
  const terminalsDir = resolveSessionTerminalsDir(sessionId, sessionsRoot)
  const safeShellId = sanitizeArtifactSegment(shellId, "shell")
  const mirrorPath = path.join(terminalsDir, `${safeShellId}.txt`)
  try {
    fs.rmSync(mirrorPath, { force: true })
  } catch {
    // ignore missing file
  }
}

export interface ProjectedMcpToolDescriptor {
  readonly name: string
  readonly description: string
  readonly jsonSchema: Record<string, unknown>
}

export interface ProjectedMcpNamespaceDescriptor {
  readonly namespace: string
  readonly source: "builtin" | "mcp"
  readonly description: string
  readonly instructions?: string | undefined
  readonly tools: ReadonlyArray<ProjectedMcpToolDescriptor>
}

export const projectMcpCatalogToDisk = (input: {
  readonly sessionId: string
  readonly namespaces: ReadonlyArray<ProjectedMcpNamespaceDescriptor>
  readonly sessionsRoot?: string | undefined
}): { readonly mcpsDir: string; readonly namespaceCount: number; readonly toolFileCount: number } => {
  const mcpsDir = resolveSessionMcpsDir(input.sessionId, input.sessionsRoot)
  fs.mkdirSync(mcpsDir, { recursive: true, mode: 0o700 })
  let toolFileCount = 0

  for (const ns of input.namespaces) {
    const safeNs = sanitizeArtifactSegment(ns.namespace, "mcp")
    const nsDir = path.join(mcpsDir, safeNs)
    const toolsDir = path.join(nsDir, "tools")
    fs.mkdirSync(toolsDir, { recursive: true, mode: 0o700 })

    writeUtf8Atomically0600(
      path.join(nsDir, "SERVER_METADATA.json"),
      `${JSON.stringify(
        {
          namespace: ns.namespace,
          source: ns.source,
          description: ns.description,
          toolCount: ns.tools.length
        },
        null,
        2
      )}\n`
    )

    if (ns.instructions && ns.instructions.trim().length > 0) {
      writeUtf8Atomically0600(
        path.join(nsDir, "INSTRUCTIONS.md"),
        `${ns.instructions.trim()}\n`
      )
    }

    for (const tool of ns.tools) {
      const safeTool = sanitizeArtifactSegment(tool.name, "tool")
      writeUtf8Atomically0600(
        path.join(toolsDir, `${safeTool}.json`),
        `${JSON.stringify(
          {
            namespace: ns.namespace,
            name: tool.name,
            description: tool.description,
            inputSchema: tool.jsonSchema
          },
          null,
          2
        )}\n`
      )
      toolFileCount += 1
    }
  }

  return {
    mcpsDir,
    namespaceCount: input.namespaces.length,
    toolFileCount
  }
}
