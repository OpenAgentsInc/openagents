import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import * as Schema from "effect/Schema"
import { checkBroadOrTccScan } from "../../harness/tccAndOutput.ts"
import { checkEditIntegrity } from "../../harness/editGrounding.ts"
import {
  computeFileContentHash,
  normalizeFileStatePath
} from "../fileStateCache.ts"
import {
  applyHashlineEdits,
  buildRefreshedAnchorWindowForEdits,
  formatHashline,
  type HashlineEditInput,
  type HashlineEditOp
} from "./hashline.ts"
import { resolveHostShellSandboxStatus } from "./osSandbox.ts"
import {
  formatToolDisplayPath,
  isWorkspaceConfined,
  resolveToolPath
} from "./pathConfinement.ts"
import {
  formatByteSize,
  makeWorkspaceTool,
  MAX_LIST_ENTRIES,
  MAX_READ_BYTES,
  MAX_READ_LINES,
  truncateOutput,
  type WorkspaceTool,
  type WorkspaceToolImageAttachment
} from "./types.ts"
import {
  alignLines,
  buildPostEditDiffSnippet,
  computeTrigramDiceSimilarity,
  countNewlinesBefore,
  DEFAULT_TRIGRAM_DICE_MIN_SIMILARITY,
  detectImageMediaType,
  detectIndentationMismatch,
  ensureImageWithinMultimodalBudget,
  extractHtmlEntities,
  FILE_MUTATION_NOTE,
  fileMutationMutex,
  findBestTrigramDiceWindow,
  findOccurrences,
  formatExternalMutationNote,
  getRecordedFileSnapshot,
  getSessionFallbackTracker,
  hasUtf8Bom,
  HIGH_CONFIDENCE_TRIGRAM_DICE_SIMILARITY,
  IMAGE_EXTENSION_TO_MEDIA_TYPE,
  isUtf8,
  joinUtf8Bom,
  matchEditView,
  MAX_BATCH_READ_PATHS,
  missHint,
  normalizeForMatch,
  readImageDimensionsFromBuffer,
  recordFileSnapshot,
  splitUtf8Bom,
  unescapeHtmlEntities,
  UTF8_BOM_CHAR,
  utf8BodyDecoder,
  withRegionEndings,
  writeBufferAtomicallySync,
  type EditRegionMatch,
  type ImageDimensions,
  type MissHintOptions,
  type SupportedImageMediaType,
  type TrigramDiceWindowMatch
} from "./fileToolsHelpers.ts"

export {
  alignLines,
  buildPostEditDiffSnippet,
  computeTrigramDiceSimilarity,
  DEFAULT_TRIGRAM_DICE_MIN_SIMILARITY,
  detectImageMediaType,
  detectIndentationMismatch,
  extractHtmlEntities,
  FILE_MUTATION_NOTE,
  fileMutationMutex,
  findBestTrigramDiceWindow,
  formatExternalMutationNote,
  hasUtf8Bom,
  HIGH_CONFIDENCE_TRIGRAM_DICE_SIMILARITY,
  isUtf8,
  joinUtf8Bom,
  matchEditView,
  MAX_BATCH_READ_PATHS,
  missHint,
  normalizeForMatch,
  readImageDimensionsFromBuffer,
  splitUtf8Bom,
  unescapeHtmlEntities,
  withRegionEndings,
  type EditRegionMatch,
  type ImageDimensions,
  type MissHintOptions,
  type SupportedImageMediaType,
  type TrigramDiceWindowMatch
}

const execFileAsync = promisify(execFile)

const ReadInput = Schema.Struct({
  filePath: Schema.optionalKey(Schema.String),
  file_path: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  paths: Schema.optionalKey(Schema.Array(Schema.String)),
  offset: Schema.optionalKey(Schema.Number),
  limit: Schema.optionalKey(Schema.Number)
})

const ListInput = Schema.Struct({
  path: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Number)
})

const EnvInfoInput = Schema.Struct({})

const WriteInput = Schema.Struct({
  filePath: Schema.optionalKey(Schema.String),
  file_path: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  content: Schema.String
})

const EditHunkInput = Schema.Struct({
  startAnchor: Schema.optionalKey(Schema.String),
  start_anchor: Schema.optionalKey(Schema.String),
  endAnchor: Schema.optionalKey(Schema.String),
  end_anchor: Schema.optionalKey(Schema.String),
  op: Schema.Literals(["replace", "insert_after", "delete"]),
  content: Schema.optionalKey(Schema.String)
})

const EditInput = Schema.Struct({
  filePath: Schema.optionalKey(Schema.String),
  file_path: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  oldString: Schema.optionalKey(Schema.String),
  old_string: Schema.optionalKey(Schema.String),
  newString: Schema.optionalKey(Schema.String),
  new_string: Schema.optionalKey(Schema.String),
  replaceAll: Schema.optionalKey(Schema.Boolean),
  replace_all: Schema.optionalKey(Schema.Boolean),
  edits: Schema.optionalKey(Schema.Array(EditHunkInput))
})


async function readSingleTargetFile(
  rawPath: string,
  input: typeof ReadInput.Type,
  ctx: Parameters<WorkspaceTool["executeRaw"]>[1],
  perFileMaxBytes = MAX_READ_BYTES
): Promise<{
  readonly content: string
  readonly preview: string
  readonly ok: boolean
  readonly images?: ReadonlyArray<WorkspaceToolImageAttachment> | undefined
}> {
  const resolved = resolveToolPath(
    ctx.cwd,
    rawPath,
    isWorkspaceConfined(ctx),
    ctx.allowedRoots
  )
  const stat = fs.statSync(resolved)
  if (!stat.isFile()) {
    return {
      content: `Error: '${rawPath}' is not a regular file.`,
      preview: "not a file",
      ok: false
    }
  }
  const rawBuf = fs.readFileSync(resolved)
  const displayPath = formatToolDisplayPath(ctx.cwd, resolved)

  // Detect PNG/JPEG/GIF/WebP images before rejecting NUL bytes as binary
  const detectedImageType = detectImageMediaType(rawBuf, resolved)
  if (detectedImageType !== null) {
    const origDims = readImageDimensionsFromBuffer(rawBuf, detectedImageType)
    const prepared = await ensureImageWithinMultimodalBudget(
      rawBuf,
      detectedImageType,
      resolved,
      origDims
    )
    if (!prepared.ok) {
      return {
        content: `Error reading image '${rawPath}': ${prepared.error}`,
        preview: "image too large",
        ok: false
      }
    }
    const dims = prepared.dimensions
    const dimLabel = dims ? ` ${dims.width}x${dims.height}` : ""
    const formatLabel = prepared.mediaType.replace("image/", "").toUpperCase()
    const attachment: WorkspaceToolImageAttachment = {
      mediaType: prepared.mediaType,
      dataBase64: prepared.bytes.toString("base64"),
      label: displayPath
    }
    const detailLines = [
      `Image: ${displayPath} (${prepared.mediaType}${dimLabel}, ${formatByteSize(prepared.bytes.byteLength)})`
    ]
    if (prepared.downscaled) {
      const origDimStr = origDims ? `${origDims.width}x${origDims.height}, ` : ""
      detailLines.push(
        `Downscaled from ${origDimStr}${formatByteSize(rawBuf.byteLength)} to fit multimodal budget (<5MB, <=2000px).`
      )
    }
    detailLines.push("Image attached for multimodal inspection.")
    return {
      content: detailLines.join("\n"),
      preview: `${formatLabel}${dimLabel} · ${formatByteSize(prepared.bytes.byteLength)}${prepared.downscaled ? " (downscaled)" : ""}`,
      ok: true,
      images: [attachment]
    }
  }

  const probeLen = Math.min(rawBuf.length, 4096)
  for (let i = 0; i < probeLen; i += 1) {
    if (rawBuf[i] === 0) {
      const ext = path.extname(resolved).toLowerCase()
      const expectedImageType = IMAGE_EXTENSION_TO_MEDIA_TYPE[ext]
      if (expectedImageType) {
        return {
          content: `Error: '${rawPath}' has image extension '${ext}' (${expectedImageType}) but invalid or unsupported image header (${formatByteSize(stat.size)}).`,
          preview: "invalid image",
          ok: false
        }
      }
      return {
        content: `Error: '${rawPath}' appears to be a binary file (${formatByteSize(stat.size)}).`,
        preview: "binary file",
        ok: false
      }
    }
  }

  const start = Math.max(1, Math.floor(input.offset ?? 1))
  const count = Math.max(1, Math.min(MAX_READ_LINES, Math.floor(input.limit ?? MAX_READ_LINES)))
  const contentHash = computeFileContentHash(rawBuf)
  const activeTracker = ctx.fileStateCache ?? getSessionFallbackTracker(ctx)

  if (ctx.fileStateCache && ctx.fileStateCache.isUnchangedRead(resolved, start, count, stat, contentHash)) {
    const prev = ctx.fileStateCache.peek(resolved)
    ctx.fileStateCache.touch(resolved, Date.now())
    const totalLines = prev?.lineCount ?? rawBuf.toString("utf8").split(/\r?\n/).length
    const endLine = Math.min(totalLines, start + count - 1)
    return {
      content: `[File unchanged since last read: ${displayPath} (${totalLines} lines, ${formatByteSize(stat.size)}, lines ${start}-${endLine}). Refer to earlier read output.]`,
      preview: "unchanged (cached)",
      ok: true
    }
  }

  const allLines = rawBuf.toString("utf8").split(/\r?\n/)
  const end = Math.min(allLines.length, start + count - 1)
  const slice = allLines.slice(start - 1, end)
  const useHashlines = ctx.enableHashlines !== false
  const padWidth = String(Math.max(1, end)).length
  const numbered = slice.map((line, idx) =>
    useHashlines
      ? formatHashline(start + idx, line, padWidth)
      : `${String(start + idx).padStart(4, " ")} | ${line}`
  )
  const body = truncateOutput(numbered.join("\n"), perFileMaxBytes)
  activeTracker.recordRead({
    path: resolved,
    dev: stat.dev > 0 ? stat.dev : undefined,
    ino: stat.ino > 0 ? stat.ino : undefined,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    offset: start,
    limit: count,
    isPartialView: start > 1 || end < allLines.length,
    contentHash,
    byteLength: rawBuf.byteLength,
    readAtMs: Date.now(),
    lineCount: allLines.length
  })
  recordFileSnapshot(activeTracker, resolved, rawBuf)
  return {
    content: `File: ${displayPath} (lines ${start}-${end} of ${allLines.length})\n${body}`,
    preview: `${slice.length} lines`,
    ok: true
  }
}

export const readTool: WorkspaceTool = makeWorkspaceTool({
  name: "read",
  description:
    "Read one UTF-8 text file (`filePath`) or up to 16 files in one batch (`paths`) with 1-based `<line>#<hash> | <content>` Hashline anchors (up to 250 lines per file), or read PNG/JPEG/GIF/WebP images returning multimodal image attachments (auto-downscaled to <5MB and <=2000px).",
  parameters: {
    type: "object",
    properties: {
      filePath: {
        type: "string",
        description: "Workspace-relative, `~/`, or absolute path to a file or image"
      },
      paths: {
        type: "array",
        items: { type: "string" },
        description: "Optional batch of up to 16 file paths to read in a single call"
      },
      offset: { type: "number", description: "Optional 1-based starting line number (default: 1)" },
      limit: {
        type: "number",
        description: "Optional maximum number of lines to read (default: 250)"
      }
    },
    required: []
  },
  inputSchema: ReadInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  validate: (i) => {
    if (i.paths !== undefined) {
      if (i.paths.length === 0) {
        return {
          ok: false,
          error: "Invalid arguments for read: 'paths' array must contain at least one path."
        }
      }
      if (i.paths.length > MAX_BATCH_READ_PATHS) {
        return {
          ok: false,
          error: `Invalid arguments for read: 'paths' supports at most ${MAX_BATCH_READ_PATHS} files per call (received ${i.paths.length}).`
        }
      }
      if (i.paths.some((p) => p.trim().length === 0)) {
        return {
          ok: false,
          error: "Invalid arguments for read: every entry in 'paths' must be a non-empty path."
        }
      }
      return { ok: true }
    }
    return i.filePath?.trim() || i.file_path?.trim() || i.path?.trim()
      ? { ok: true }
      : { ok: false, error: "Invalid arguments for read: Missing required parameter 'filePath'." }
  },
  summarize: (i) => {
    if (i.paths && i.paths.length > 0) {
      const cleaned = i.paths.map((p) => p.trim()).filter((p) => p.length > 0)
      return cleaned.length <= 3
        ? cleaned.join(", ")
        : `${cleaned.slice(0, 2).join(", ")} (+${cleaned.length - 2} more)`
    }
    const target = i.filePath?.trim() || i.file_path?.trim() || i.path?.trim() || ""
    if (i.offset !== undefined) {
      const end = i.limit !== undefined ? i.offset + i.limit - 1 : undefined
      return `${target}:${i.offset}${end !== undefined ? `-${end}` : ""}`
    }
    return target
  },
  run: async (input, ctx) => {
    if (input.paths !== undefined) {
      if (input.paths.length === 0) {
        return {
          content: "Error: 'paths' array must contain at least one file path.",
          preview: "empty paths",
          ok: false
        }
      }
      if (input.paths.length > MAX_BATCH_READ_PATHS) {
        return {
          content: `Error: 'paths' supports at most ${MAX_BATCH_READ_PATHS} files per call (received ${input.paths.length}).`,
          preview: "too many paths",
          ok: false
        }
      }
      const trimmedPaths = input.paths.map((p) => p.trim())
      if (trimmedPaths.some((p) => p.length === 0)) {
        return {
          content: "Error: every entry in 'paths' must be a non-empty file path.",
          preview: "invalid path",
          ok: false
        }
      }

      if (isWorkspaceConfined(ctx)) {
        const extraRoots =
          typeof ctx.allowedRoots === "function" ? ctx.allowedRoots() : (ctx.allowedRoots ?? [])
        for (const candidate of trimmedPaths) {
          const refusal = checkBroadOrTccScan("read", { filePath: candidate }, ctx.cwd, os.homedir(), {
            confineCwd: true,
            ...(extraRoots.length > 0
              ? { allowedReadPrefixes: extraRoots, allowedWritePrefixes: extraRoots }
              : {})
          })
          if (refusal) {
            return {
              content: refusal,
              preview: "blocked by workspace guard",
              ok: false
            }
          }
        }
      }

      const sections: Array<string> = []
      const allImages: Array<WorkspaceToolImageAttachment> = []
      let okCount = 0
      for (const itemPath of trimmedPaths) {
        try {
          const single = await readSingleTargetFile(itemPath, input, ctx, MAX_READ_BYTES)
          sections.push(single.content)
          if (single.ok) okCount += 1
          if (single.images) allImages.push(...single.images)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (isWorkspaceConfined(ctx) && /escapes|Refused|outside/i.test(msg)) {
            return { content: `Error: ${msg}`, preview: "blocked by workspace guard", ok: false }
          }
          sections.push(`File: ${itemPath}\nError: ${msg}`)
        }
      }

      return {
        content: sections.join("\n\n---\n\n"),
        preview:
          okCount === trimmedPaths.length
            ? `${trimmedPaths.length} file${trimmedPaths.length === 1 ? "" : "s"}`
            : `${okCount}/${trimmedPaths.length} files read`,
        ok: okCount > 0,
        ...(allImages.length > 0 ? { images: allImages } : {})
      }
    }

    const rawPath = input.filePath?.trim() || input.file_path?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    return readSingleTargetFile(rawPath, input, ctx, MAX_READ_BYTES)
  }
})

export const listTool: WorkspaceTool = makeWorkspaceTool({
  name: "list",
  description:
    "List files and directories inside a directory (workspace-relative or explicit absolute/`~/` path).",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Directory path (relative, `~/`, or absolute; default: '.')"
      },
      limit: { type: "number", description: "Maximum number of entries to return (default: 100)" }
    },
    required: []
  },
  inputSchema: ListInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  summarize: (i) => i.path?.trim() || ".",
  run: async (input, ctx) => {
    const resolved = resolveToolPath(
      ctx.cwd,
      input.path,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    const stat = fs.statSync(resolved)
    if (!stat.isDirectory()) {
      return {
        content: `Error: '${input.path ?? "."}' is not a directory.`,
        preview: "not a directory",
        ok: false
      }
    }
    const limit = Math.max(1, Math.min(MAX_LIST_ENTRIES, Math.floor(input.limit ?? 100)))
    const entries = fs
      .readdirSync(resolved, { withFileTypes: true })
      .filter((e) => e.name !== ".git" && e.name !== "node_modules")
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
        return a.name.localeCompare(b.name)
      })

    const shown = entries.slice(0, limit)
    const lines = shown.map((entry) => {
      if (entry.isDirectory()) return `[dir]  ${entry.name}/`
      try {
        const size = fs.statSync(path.join(resolved, entry.name)).size
        return `[file] ${entry.name} (${formatByteSize(size)})`
      } catch (statErr) {
        void statErr
        return `[file] ${entry.name}`
      }
    })
    if (entries.length > shown.length) {
      lines.push(`… (${entries.length - shown.length} more entries omitted)`)
    }
    const rel = path.relative(fs.realpathSync(ctx.cwd), resolved) || "."
    return {
      content: `Directory: ${rel} (${entries.length} entries)\n${lines.join("\n")}`,
      preview: `${entries.length} entries`,
      ok: true
    }
  }
})

export const envInfoTool: WorkspaceTool = makeWorkspaceTool({
  name: "env_info",
  description:
    "Return read-only runtime & environment details: active model/provider/mode, current working directory, OS/architecture, runtime versions, and git HEAD/branch (never exposes secrets).",
  parameters: {
    type: "object",
    properties: {},
    required: []
  },
  inputSchema: EnvInfoInput,
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  summarize: () => "",
  run: async (_input, ctx) => {
    let gitBranch = "(not a git repo)"
    let gitHead = ""
    try {
      const branchRes = await execFileAsync(
        "git",
        ["-C", ctx.cwd, "rev-parse", "--abbrev-ref", "HEAD"],
        { timeout: 3000 }
      )
      const headRes = await execFileAsync("git", ["-C", ctx.cwd, "rev-parse", "--short", "HEAD"], {
        timeout: 3000
      })
      gitBranch = branchRes.stdout.trim()
      gitHead = headRes.stdout.trim()
    } catch (gitErr) {
      void gitErr
    }

    const runtime =
      "Bun" in globalThis ? `Bun ${process.versions["bun"] ?? ""}` : `Node ${process.versions.node}`
    const modelLine = ctx.model
      ? `${ctx.model}${ctx.modelLabel && ctx.modelLabel !== ctx.model ? ` — ${ctx.modelLabel}` : ""}`
      : undefined
    const lines: Array<string> = []
    if (modelLine) lines.push(`model:     ${modelLine}`)
    if (ctx.provider) {
      lines.push(`provider:  ${ctx.provider}${ctx.mode ? ` (mode: ${ctx.mode})` : ""}`)
    }
    if (ctx.endpointBaseUrl) lines.push(`endpoint:  ${ctx.endpointBaseUrl}`)
    const sandboxStatus = resolveHostShellSandboxStatus(ctx.sandbox)
    lines.push(
      `cwd:       ${ctx.cwd}`,
      `platform:  ${process.platform} (${os.release()}) · ${process.arch}`,
      `cpus:      ${os.cpus().length}`,
      `runtime:   ${runtime.trim()}`,
      `sandbox:   ${sandboxStatus}`,
      `git:       ${gitBranch}${gitHead ? ` @ ${gitHead}` : ""}`
    )

    return {
      content: lines.join("\n"),
      preview: ctx.model
        ? `${ctx.model} · ${process.platform}/${process.arch}`
        : `${process.platform}/${process.arch}`,
      ok: true
    }
  }
})

export const writeTool: WorkspaceTool = makeWorkspaceTool({
  name: "write",
  description:
    "Create or overwrite a UTF-8 file inside the workspace (creates parent directories automatically and runs syntax integrity checks on .ts/.json/.py/.coax). For large files (~200+ lines) or multi-file documents, write one file per turn (or create a concise initial file and expand sections with edit) instead of batching multiple large writes in one response.",
  parameters: {
    type: "object",
    properties: {
      filePath: {
        type: "string",
        description: "Relative path to create or overwrite inside the workspace"
      },
      content: { type: "string", description: "Full UTF-8 file content to write" }
    },
    required: ["filePath", "content"]
  },
  inputSchema: WriteInput,
  readOnly: false,
  concurrencySafe: false,
  destructive: true,
  validate: (i) =>
    i.filePath?.trim() || i.file_path?.trim() || i.path?.trim()
      ? { ok: true }
      : { ok: false, error: "Invalid arguments for write: Missing required parameter 'filePath'." },
  summarize: (i) => i.filePath?.trim() || i.file_path?.trim() || i.path?.trim() || "",
  run: async (input, ctx) => {
    const rawPath = input.filePath?.trim() || input.file_path?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    const resolved = resolveToolPath(
      ctx.cwd,
      rawPath,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    const canonicalLockKey = normalizeFileStatePath(resolved)

    return fileMutationMutex.withLockPromise(canonicalLockKey, async () => {
      const displayPath = formatToolDisplayPath(ctx.cwd, resolved)
      const activeTracker = ctx.fileStateCache ?? getSessionFallbackTracker(ctx)
      let preserveExistingBom = false
      let externalMutationSuffix = ""
      if (fs.existsSync(resolved)) {
        const existingStat = fs.statSync(resolved)
        if (!existingStat.isFile()) {
          return {
            content: `Error: '${rawPath}' is not a regular file.`,
            preview: "not a file",
            ok: false
          }
        }
        const existingBuf = fs.readFileSync(resolved)
        preserveExistingBom = hasUtf8Bom(existingBuf)
        if (ctx.fileStateCache) {
          if (existingStat.size > 0 || ctx.fileStateCache.has(resolved)) {
            const freshness = ctx.fileStateCache.checkFreshness(resolved, existingStat, existingBuf)
            if (freshness.status === "unread") {
              return {
                content: `Error: File must be read before editing; call read first on '${rawPath}' before overwriting an existing file.\n[READ_HINT] Call read({"filePath": ${JSON.stringify(rawPath)}}) first to inspect existing contents (${formatByteSize(existingStat.size)}) before overwriting.`,
                preview: "read required before write",
                ok: false
              }
            }
            if (freshness.status === "stale") {
              const prevSnap = getRecordedFileSnapshot(ctx.fileStateCache, resolved)
              const extNote = formatExternalMutationNote(
                displayPath,
                freshness.reason,
                prevSnap,
                existingBuf
              )
              return {
                content: `Error: File modified on disk since last read; re-read before editing '${rawPath}' (${freshness.reason}).\n${extNote}\n[READ_HINT] Call read({"filePath": ${JSON.stringify(rawPath)}}) to refresh the latest disk state before overwriting.`,
                preview: "file modified on disk",
                ok: false
              }
            }
          }
        } else {
          const fallbackFreshness = activeTracker.checkFreshness(resolved, existingStat, existingBuf)
          if (fallbackFreshness.status === "stale") {
            const prevSnap = getRecordedFileSnapshot(activeTracker, resolved)
            externalMutationSuffix = `\n${formatExternalMutationNote(
              displayPath,
              fallbackFreshness.reason,
              prevSnap,
              existingBuf
            )}`
          }
        }
      }
      fs.mkdirSync(path.dirname(resolved), { recursive: true })
      const textToWrite = preserveExistingBom ? joinUtf8Bom(input.content, true) : input.content
      const postBuf = Buffer.from(textToWrite, "utf8")
      writeBufferAtomicallySync(resolved, postBuf)

      const logicalBody = splitUtf8Bom(textToWrite).text
      const lineCount = logicalBody.length === 0 ? 0 : logicalBody.split(/\r?\n/).length
      const postStat = fs.statSync(resolved)
      activeTracker.recordWrite({
        path: resolved,
        dev: postStat.dev > 0 ? postStat.dev : undefined,
        ino: postStat.ino > 0 ? postStat.ino : undefined,
        mtimeMs: postStat.mtimeMs,
        size: postStat.size,
        contentHash: computeFileContentHash(postBuf),
        byteLength: postBuf.byteLength,
        readAtMs: Date.now(),
        lastOp: "write",
        lineCount
      })
      recordFileSnapshot(activeTracker, resolved, postBuf)
      const integrityWarning = checkEditIntegrity(ctx.cwd, resolved)
      const baseMessage = integrityWarning
        ? `Wrote ${displayPath} (${lineCount} lines, ${formatByteSize(postBuf.byteLength)}).\n${integrityWarning}`
        : `Wrote ${displayPath} (${lineCount} lines, ${formatByteSize(postBuf.byteLength)}).`
      return {
        content: `${baseMessage}${externalMutationSuffix}`,
        preview: integrityWarning ? `${lineCount} lines · syntax warning` : `${lineCount} lines`,
        ok: true,
        mutated: true
      }
    })
  }
})

export const editTool: WorkspaceTool = makeWorkspaceTool({
  name: "edit",
  description:
    "Edit an existing UTF-8 file using either atomic Hashline anchor hunks (`edits: [{ startAnchor: '42#a7', endAnchor?: '45#c2', op: 'replace' | 'insert_after' | 'delete', content? }]`, preferred for duplicate blocks and multi-hunk updates) or exact string replacement (`oldString`/`newString`, preserves CRLF/LF line endings and UTF-8 BOM, runs syntax integrity checks).",
  parameters: {
    type: "object",
    properties: {
      filePath: {
        type: "string",
        description: "Path to the existing file (relative, `~/`, or absolute)"
      },
      oldString: {
        type: "string",
        description: "Exact existing text to replace (legacy mode when `edits` is omitted)"
      },
      newString: {
        type: "string",
        description: "Replacement text (legacy mode when `edits` is omitted)"
      },
      replaceAll: {
        type: "boolean",
        description: "Replace all occurrences instead of requiring a unique match (default: false)"
      },
      edits: {
        type: "array",
        description:
          "Optional atomic list of Hashline anchor hunks (`<line>#<2-char-hash>` from `read`), applied bottom-up so line offsets never shift",
        items: {
          type: "object",
          properties: {
            startAnchor: {
              type: "string",
              description: "1-based hashline anchor from `read` (e.g. `'42#a7'`, or `'0#00'` with `insert_after` for top of file)"
            },
            endAnchor: {
              type: "string",
              description: "Optional inclusive end hashline anchor for multi-line `replace` or `delete` (defaults to `startAnchor`)"
            },
            op: {
              type: "string",
              enum: ["replace", "insert_after", "delete"],
              description: "Anchor edit operation (`replace`, `insert_after`, or `delete`)"
            },
            content: {
              type: "string",
              description: "Replacement or inserted line(s) (required for `replace` and `insert_after`)"
            }
          },
          required: ["startAnchor", "op"]
        }
      }
    },
    required: ["filePath"]
  },
  inputSchema: EditInput,
  readOnly: false,
  concurrencySafe: false,
  destructive: true,
  validate: (i) => {
    const rawPath = i.filePath?.trim() || i.file_path?.trim() || i.path?.trim()
    if (!rawPath) {
      return { ok: false, error: "Invalid arguments for edit: Missing required parameter 'filePath'." }
    }
    if (i.edits !== undefined) {
      if (i.edits.length === 0) {
        return {
          ok: false,
          error: "Invalid arguments for edit: 'edits' array must contain at least one hunk."
        }
      }
      for (let idx = 0; idx < i.edits.length; idx += 1) {
        const hunk = i.edits[idx]!
        const startAnchor = hunk.startAnchor?.trim() || hunk.start_anchor?.trim()
        if (!startAnchor) {
          return {
            ok: false,
            error: `Invalid arguments for edit: Missing required parameter 'edits[${idx}].startAnchor'.`
          }
        }
        if (
          (hunk.op === "replace" || hunk.op === "insert_after") &&
          typeof hunk.content !== "string"
        ) {
          return {
            ok: false,
            error: `Invalid arguments for edit: Missing required parameter 'edits[${idx}].content' for op '${hunk.op}'.`
          }
        }
      }
      return { ok: true }
    }
    const oldStr = i.oldString ?? i.old_string
    if (oldStr === undefined) {
      return { ok: false, error: "Invalid arguments for edit: Missing required parameter 'oldString'." }
    }
    if (oldStr.length === 0) {
      return {
        ok: false,
        error: "Invalid arguments for edit: 'oldString' must not be empty. Use write to create or overwrite a file."
      }
    }
    const newStr = i.newString ?? i.new_string
    if (newStr === undefined) {
      return { ok: false, error: "Invalid arguments for edit: Missing required parameter 'newString'." }
    }
    return { ok: true }
  },
  summarize: (i) => i.filePath?.trim() || i.file_path?.trim() || i.path?.trim() || "",
  run: async (input, ctx) => {
    const rawPath = input.filePath?.trim() || input.file_path?.trim() || input.path?.trim()
    if (!rawPath) {
      return { content: "Error: 'filePath' is required.", preview: "missing path", ok: false }
    }
    const normalizedEdits: ReadonlyArray<HashlineEditInput> | undefined =
      input.edits !== undefined
        ? input.edits.map((hunk) => ({
            startAnchor: (hunk.startAnchor ?? hunk.start_anchor ?? "").trim(),
            endAnchor: (hunk.endAnchor ?? hunk.end_anchor)?.trim(),
            op: hunk.op as HashlineEditOp,
            content: hunk.content
          }))
        : undefined
    const oldStringRaw = input.oldString ?? input.old_string
    const newStringRaw = input.newString ?? input.new_string
    const replaceAll = (input.replaceAll ?? input.replace_all) === true

    if (normalizedEdits === undefined) {
      if (oldStringRaw === undefined || oldStringRaw.length === 0) {
        return {
          content: "Error: 'oldString' must not be empty. Use write to create or overwrite a file.",
          preview: "empty oldString",
          ok: false
        }
      }
      if (newStringRaw === undefined) {
        return { content: "Error: 'newString' is required.", preview: "missing newString", ok: false }
      }
      if (oldStringRaw === newStringRaw) {
        return {
          content: "Error: No changes to apply: oldString and newString are identical.",
          preview: "identical strings",
          ok: false
        }
      }
    }

    const resolved = resolveToolPath(
      ctx.cwd,
      rawPath,
      isWorkspaceConfined(ctx),
      ctx.allowedRoots
    )
    const canonicalLockKey = normalizeFileStatePath(resolved)

    return fileMutationMutex.withLockPromise(canonicalLockKey, async () => {
      const stat = fs.statSync(resolved)
      if (!stat.isFile()) {
        return {
          content: `Error: '${rawPath}' is not a regular file.`,
          preview: "not a file",
          ok: false
        }
      }
      const rawBuf = fs.readFileSync(resolved)
      const rel = formatToolDisplayPath(ctx.cwd, resolved)
      const activeTracker = ctx.fileStateCache ?? getSessionFallbackTracker(ctx)
      let externalMutationSuffix = ""

      if (ctx.fileStateCache) {
        const freshness = ctx.fileStateCache.checkFreshness(resolved, stat, rawBuf)
        if (freshness.status === "unread" || freshness.status === "stale") {
          const prevSnap =
            freshness.status === "stale"
              ? getRecordedFileSnapshot(ctx.fileStateCache, resolved)
              : undefined
          let refreshedSuffix = ""
          if (normalizedEdits !== undefined && isUtf8(rawBuf)) {
            const currentBody = splitUtf8Bom(utf8BodyDecoder.decode(rawBuf)).text
            const win = buildRefreshedAnchorWindowForEdits(currentBody, normalizedEdits)
            if (win) {
              refreshedSuffix = `\n\n${win.snippet}`
              ctx.fileStateCache.recordRead({
                path: resolved,
                dev: stat.dev > 0 ? stat.dev : undefined,
                ino: stat.ino > 0 ? stat.ino : undefined,
                mtimeMs: stat.mtimeMs,
                size: stat.size,
                offset: win.startLine,
                limit: win.endLine - win.startLine + 1,
                isPartialView: win.startLine > 1 || win.endLine < win.totalLines,
                contentHash: computeFileContentHash(rawBuf),
                byteLength: rawBuf.byteLength,
                readAtMs: Date.now(),
                lineCount: win.totalLines
              })
              recordFileSnapshot(ctx.fileStateCache, resolved, rawBuf)
            }
          }
          const readHint =
            refreshedSuffix.length > 0
              ? refreshedSuffix
              : `\n[READ_HINT] Call read({"filePath": ${JSON.stringify(rawPath)}}) first to inspect '${rel}' (${formatByteSize(stat.size)}).`
          if (freshness.status === "unread") {
            return {
              content: `Error: File must be read before editing; call read first on '${rawPath}'.${readHint}`,
              preview: "read required before edit",
              ok: false
            }
          }
          const extNote = formatExternalMutationNote(rel, freshness.reason, prevSnap, rawBuf)
          return {
            content: `Error: File modified on disk since last read; re-read before editing '${rawPath}' (${freshness.reason}).\n${extNote}${readHint}`,
            preview: "file modified on disk",
            ok: false
          }
        }
      } else {
        const fallbackFreshness = activeTracker.checkFreshness(resolved, stat, rawBuf)
        if (fallbackFreshness.status === "stale") {
          const prevSnap = getRecordedFileSnapshot(activeTracker, resolved)
          externalMutationSuffix = `\n${formatExternalMutationNote(
            rel,
            fallbackFreshness.reason,
            prevSnap,
            rawBuf
          )}`
        }
      }

      if (!isUtf8(rawBuf)) {
        return {
          content: `Error: Unable to edit '${rawPath}': file is not valid UTF-8. It was left unchanged because rewriting it as text would replace invalid bytes with U+FFFD.`,
          preview: "invalid utf-8",
          ok: false
        }
      }

      const fileHadBom = hasUtf8Bom(rawBuf)
      const source = splitUtf8Bom(utf8BodyDecoder.decode(rawBuf)).text

      if (normalizedEdits !== undefined) {
        const hashlineRes = applyHashlineEdits(source, normalizedEdits)
        if (!hashlineRes.ok) {
          return {
            content: hashlineRes.error,
            preview: hashlineRes.preview,
            ok: false
          }
        }

        const finalText = fileHadBom ? joinUtf8Bom(hashlineRes.content, true) : hashlineRes.content
        const postBuf = Buffer.from(finalText, "utf8")
        if (postBuf.equals(rawBuf)) {
          return {
            content: `Error: No changes to apply: edit leaves '${rawPath}' unchanged.`,
            preview: "no changes",
            ok: false
          }
        }

        writeBufferAtomicallySync(resolved, postBuf)

        const postStat = fs.statSync(resolved)
        const lineCount =
          hashlineRes.content.length === 0 ? 0 : hashlineRes.content.split(/\r?\n/).length
        activeTracker.recordWrite({
          path: resolved,
          dev: postStat.dev > 0 ? postStat.dev : undefined,
          ino: postStat.ino > 0 ? postStat.ino : undefined,
          mtimeMs: postStat.mtimeMs,
          size: postStat.size,
          contentHash: computeFileContentHash(postBuf),
          byteLength: postBuf.byteLength,
          readAtMs: Date.now(),
          lastOp: "edit",
          lineCount
        })
        recordFileSnapshot(activeTracker, resolved, postBuf)

        const integrityWarning = checkEditIntegrity(ctx.cwd, resolved)
        const countLabel =
          hashlineRes.appliedCount === 1
            ? "1 anchor hunk"
            : `${hashlineRes.appliedCount} anchor hunks`
        const relocatedNote =
          hashlineRes.relocatedCount > 0 ? `, ${hashlineRes.relocatedCount} relocated` : ""
        const summaryLabel = `${countLabel}${relocatedNote}`
        const diffSnippet = buildPostEditDiffSnippet(source, hashlineRes.content)
        const parts = [`Edited ${rel} (${summaryLabel}).`]
        if (integrityWarning) parts.push(integrityWarning)
        if (externalMutationSuffix) parts.push(externalMutationSuffix.trimStart())
        parts.push(diffSnippet, FILE_MUTATION_NOTE)
        return {
          content: parts.join("\n"),
          preview: integrityWarning ? `${countLabel} · syntax warning` : countLabel,
          ok: true,
          mutated: true
        }
      }

      const effectiveOldString =
        fileHadBom && oldStringRaw!.startsWith(UTF8_BOM_CHAR)
          ? oldStringRaw!.slice(1)
          : oldStringRaw!
      const effectiveNewString =
        fileHadBom && newStringRaw!.startsWith(UTF8_BOM_CHAR)
          ? newStringRaw!.slice(1)
          : newStringRaw!

      // Strings that differ only in `\r` explicitly request changing line endings on exact bytes;
      // every other edit matches against the LF view across 3 tiers (+ conditional HTML-entity tier)
      // and preserves region endings.
      const endingsOnly =
        effectiveOldString.replaceAll("\r", "") === effectiveNewString.replaceAll("\r", "")
      const { matches, replace, matchedViaHtmlEntities } = endingsOnly
        ? {
            matches: findOccurrences(source, effectiveOldString),
            replace: () => effectiveNewString,
            matchedViaHtmlEntities: false
          }
        : matchEditView(source, effectiveOldString, effectiveNewString)

      const occurrences = matches.length
      if (occurrences === 0) {
        const hint = missHint(source, effectiveOldString, effectiveNewString, {
          enableHashlines: ctx.enableHashlines !== false
        })
        return {
          content: `Error: oldString was not found in '${rawPath}'.${hint ? `\n\n${hint}` : " Read the file first to get exact text."}`,
          preview: "target not found",
          ok: false
        }
      }
      if (occurrences > 1 && (matchedViaHtmlEntities || !replaceAll)) {
        const matchLines = matches.map((m) => countNewlinesBefore(source, m.start) + 1)
        const lineSummary =
          matchLines.length <= 8
            ? matchLines.join(", ")
            : `${matchLines.slice(0, 8).join(", ")}, …`
        return {
          content: matchedViaHtmlEntities
            ? `Error: oldString matched ${occurrences} locations in '${rawPath}' after HTML-entity unescaping (lines ${lineSummary}). Provide more surrounding context for a unique match.`
            : `Error: oldString matched ${occurrences} locations in '${rawPath}' (lines ${lineSummary}). Provide more surrounding context or set replaceAll: true.`,
          preview: `ambiguous (${occurrences} matches)`,
          ok: false
        }
      }

      const selected = replaceAll ? matches : matches.slice(0, 1)
      const lastMatch = selected[selected.length - 1]
      const replacedBody = [
        ...selected.flatMap((match, index) => [
          source.slice(selected[index - 1]?.end ?? 0, match.start),
          replace(match)
        ]),
        source.slice(lastMatch?.end ?? 0)
      ].join("")

      const finalText = fileHadBom ? joinUtf8Bom(replacedBody, true) : replacedBody
      const postBuf = Buffer.from(finalText, "utf8")

      if (postBuf.equals(rawBuf)) {
        return {
          content: endingsOnly
            ? `Error: No changes to apply: '${rawPath}' already has those line endings.`
            : `Error: No changes to apply: edit leaves '${rawPath}' unchanged.`,
          preview: "no changes",
          ok: false
        }
      }

      writeBufferAtomicallySync(resolved, postBuf)

      const postStat = fs.statSync(resolved)
      const lineCount = replacedBody.length === 0 ? 0 : replacedBody.split(/\r?\n/).length
      activeTracker.recordWrite({
        path: resolved,
        dev: postStat.dev > 0 ? postStat.dev : undefined,
        ino: postStat.ino > 0 ? postStat.ino : undefined,
        mtimeMs: postStat.mtimeMs,
        size: postStat.size,
        contentHash: computeFileContentHash(postBuf),
        byteLength: postBuf.byteLength,
        readAtMs: Date.now(),
        lastOp: "edit",
        lineCount
      })
      recordFileSnapshot(activeTracker, resolved, postBuf)

      const integrityWarning = checkEditIntegrity(ctx.cwd, resolved)
      const appliedCount = selected.length
      const countLabel = appliedCount === 1 ? "1 replacement" : `${appliedCount} replacements`
      const diffSnippet = buildPostEditDiffSnippet(source, replacedBody)
      const parts = [`Edited ${rel} (${countLabel}).`]
      if (integrityWarning) parts.push(integrityWarning)
      if (externalMutationSuffix) parts.push(externalMutationSuffix.trimStart())
      parts.push(diffSnippet, FILE_MUTATION_NOTE)
      return {
        content: parts.join("\n"),
        preview: integrityWarning ? `${countLabel} · syntax warning` : countLabel,
        ok: true,
        mutated: true
      }
    })
  }
})
