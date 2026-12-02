/**
 * Isolated child-process document text extraction service.
 *
 * Runs `documentTextWorker.mjs` in a fresh Node.js child process with:
 * - `NODE_OPTIONS="--max-old-space-size=192"` (strict V8 heap ceiling)
 * - 15-second default wall-clock timeout (hard SIGKILL on expiry)
 * - 16 MiB input file cap checked BEFORE spawning
 * - Max 2 concurrent extraction child processes
 */
import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Context, Effect, Layer } from "effect"
import { extractExtension, MAX_DOCUMENT_UPLOAD_BYTES } from "@openagentsinc/shared/composer.ts"

export const DEFAULT_EXTRACTION_TIMEOUT_MS = 15_000
export const MAX_CONCURRENT_EXTRACTIONS = 2
export const WORKER_HEAP_LIMIT_MB = 192
const MAX_STDOUT_BYTES = 6 * 1024 * 1024

export type DocumentTextErrorCode =
  | "oversized"
  | "timeout"
  | "unsupported"
  | "encrypted"
  | "zip_bomb"
  | "invalid_archive"
  | "invalid_pdf"
  | "invalid_json"
  | "extraction_failed"

export class DocumentTextError {
  readonly _tag = "DocumentTextError"
  readonly code: DocumentTextErrorCode
  readonly message: string
  readonly status: number
  constructor(message: string, code: DocumentTextErrorCode = "extraction_failed", status = 422) {
    this.message = message
    this.code = code
    this.status = status
  }
}

export interface DocumentExtractionResult {
  readonly text: string
  readonly truncated: boolean
  readonly charCount: number
}

export interface DocumentExtractOptions {
  readonly fileName?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly workerPath?: string | undefined
}

export interface DocumentTextServiceApi {
  readonly extractFile: (
    filePath: string,
    opts?: DocumentExtractOptions | undefined
  ) => Effect.Effect<DocumentExtractionResult, DocumentTextError>
  readonly extractBuffer: (
    bytes: Uint8Array,
    fileName: string,
    opts?: Omit<DocumentExtractOptions, "fileName"> | undefined
  ) => Effect.Effect<DocumentExtractionResult, DocumentTextError>
}

export const resolveDefaultWorkerPath = (): string => {
  const candidates: Array<string> = []
  try {
    candidates.push(fileURLToPath(new URL("./documentTextWorker.mjs", import.meta.url)))
  } catch {
    // ignore URL resolution edge cases
  }
  candidates.push(path.resolve(process.cwd(), "src/server/documentTextWorker.mjs"))
  candidates.push(path.resolve(process.cwd(), "dist/server/documentTextWorker.mjs"))
  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate)) {
      return candidate
    }
  }
  return candidates[0]!
}

const createConcurrencyGate = (limit: number) => {
  let active = 0
  const waiters: Array<() => void> = []

  const acquire = (): Promise<void> =>
    new Promise((resolve) => {
      if (active < limit) {
        active += 1
        resolve()
      } else {
        waiters.push(() => {
          active += 1
          resolve()
        })
      }
    })

  const release = (): void => {
    active = Math.max(0, active - 1)
    const next = waiters.shift()
    if (next) next()
  }

  return <A, E>(eff: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.acquireUseRelease(
      Effect.promise(acquire),
      () => eff,
      () => Effect.sync(release)
    )
}

const parseWorkerStderr = (stderr: string): { readonly code: DocumentTextErrorCode; readonly message: string } => {
  const trimmed = stderr.trim()
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { code?: unknown; message?: unknown }
      const message =
        typeof parsed.message === "string" && parsed.message.length > 0
          ? parsed.message
          : "Document extraction failed."
      const rawCode = typeof parsed.code === "string" ? parsed.code : "extraction_failed"
      const allowed: ReadonlyArray<DocumentTextErrorCode> = [
        "oversized",
        "timeout",
        "unsupported",
        "encrypted",
        "zip_bomb",
        "invalid_archive",
        "invalid_pdf",
        "invalid_json",
        "extraction_failed"
      ]
      const code: DocumentTextErrorCode = allowed.includes(rawCode as DocumentTextErrorCode)
        ? (rawCode as DocumentTextErrorCode)
        : "extraction_failed"
      return { code, message }
    } catch {
      // fall through
    }
  }
  return {
    code: "extraction_failed",
    message: trimmed.length > 0 ? trimmed.slice(0, 400) : "Document extraction worker failed."
  }
}

export interface DocumentTextConfig {
  readonly timeoutMs?: number | undefined
  readonly maxConcurrency?: number | undefined
  readonly workerPath?: string | undefined
}

export class DocumentText extends Context.Service<DocumentText, DocumentTextServiceApi>()(
  "openagents/DocumentText"
) {
  static readonly make = (config?: DocumentTextConfig): DocumentTextServiceApi => {
    const defaultTimeoutMs = config?.timeoutMs ?? DEFAULT_EXTRACTION_TIMEOUT_MS
    const defaultWorkerPath = config?.workerPath ?? resolveDefaultWorkerPath()
    const withSlot = createConcurrencyGate(config?.maxConcurrency ?? MAX_CONCURRENT_EXTRACTIONS)

    const runIsolatedWorker = (
      filePath: string,
      ext: string,
      timeoutMs: number,
      workerPath: string
    ): Effect.Effect<DocumentExtractionResult, DocumentTextError> =>
      Effect.tryPromise({
        try: () =>
          new Promise<DocumentExtractionResult>((resolve, reject) => {
            const child = execFile(
              process.execPath,
              [workerPath, filePath, ext],
              {
                timeout: Math.max(50, timeoutMs),
                killSignal: "SIGKILL",
                maxBuffer: MAX_STDOUT_BYTES,
                encoding: "utf8",
                env: {
                  PATH: process.env["PATH"] ?? "",
                  NODE_OPTIONS: `--max-old-space-size=${WORKER_HEAP_LIMIT_MB}`,
                  LC_ALL: "C.UTF-8"
                }
              },
              (error, stdout, stderr) => {
                if (error) {
                  const errRec = error as NodeJS.ErrnoException & {
                    readonly killed?: boolean
                    readonly signal?: NodeJS.Signals | null
                  }
                  if (errRec.killed === true || errRec.signal === "SIGKILL" || errRec.signal === "SIGTERM") {
                    reject(
                      new DocumentTextError(
                        `Document extraction timed out after ${timeoutMs}ms.`,
                        "timeout",
                        408
                      )
                    )
                    return
                  }
                  const parsed = parseWorkerStderr(stderr)
                  const status = parsed.code === "oversized" ? 413 : 422
                  reject(new DocumentTextError(parsed.message, parsed.code, status))
                  return
                }
                try {
                  const parsed = JSON.parse(stdout) as {
                    readonly text?: unknown
                    readonly truncated?: unknown
                  }
                  const text = typeof parsed.text === "string" ? parsed.text : ""
                  const truncated = parsed.truncated === true
                  resolve({
                    text,
                    truncated,
                    charCount: text.length
                  })
                } catch {
                  const plain = String(stdout ?? "")
                  resolve({
                    text: plain,
                    truncated: false,
                    charCount: plain.length
                  })
                }
              }
            )
            // Never keep parent event loop alive solely because of a stray child handle
            if (typeof child.unref === "function") {
              // Keep referenced while promise is pending; execFile handles termination
            }
          }),
        catch: (err) =>
          err instanceof DocumentTextError
            ? err
            : new DocumentTextError(
                err instanceof Error ? err.message : String(err),
                "extraction_failed",
                500
              )
      })

    const extractFile: DocumentTextServiceApi["extractFile"] = (filePath, opts) =>
      Effect.gen(function*() {
        const stat = yield* Effect.tryPromise({
          try: () => fs.stat(filePath),
          catch: (err) =>
            new DocumentTextError(
              `Unable to read file for extraction: ${err instanceof Error ? err.message : String(err)}`,
              "extraction_failed",
              400
            )
        })
        if (!stat.isFile()) {
          return yield* Effect.fail(
            new DocumentTextError("Extraction target must be a regular file.", "extraction_failed", 400)
          )
        }
        if (stat.size > MAX_DOCUMENT_UPLOAD_BYTES) {
          return yield* Effect.fail(
            new DocumentTextError(
              `File exceeds the 16 MiB document limit (${stat.size} bytes).`,
              "oversized",
              413
            )
          )
        }
        const ext = extractExtension(opts?.fileName ?? filePath)
        const timeoutMs = opts?.timeoutMs ?? defaultTimeoutMs
        const workerPath = opts?.workerPath ?? defaultWorkerPath
        return yield* withSlot(runIsolatedWorker(filePath, ext, timeoutMs, workerPath))
      })

    const extractBuffer: DocumentTextServiceApi["extractBuffer"] = (bytes, fileName, opts) =>
      Effect.gen(function*() {
        if (bytes.byteLength > MAX_DOCUMENT_UPLOAD_BYTES) {
          return yield* Effect.fail(
            new DocumentTextError(
              `File exceeds the 16 MiB document limit (${bytes.byteLength} bytes).`,
              "oversized",
              413
            )
          )
        }
        const ext = extractExtension(fileName)
        const tmpFile = path.join(
          os.tmpdir(),
          `oa-doc-extract-${crypto.randomUUID()}${ext || ".bin"}`
        )
        return yield* Effect.acquireUseRelease(
          Effect.tryPromise({
            try: () => fs.writeFile(tmpFile, bytes, { mode: 0o600 }),
            catch: (err) =>
              new DocumentTextError(
                `Failed to stage temp file for extraction: ${err instanceof Error ? err.message : String(err)}`,
                "extraction_failed",
                500
              )
          }),
          () => extractFile(tmpFile, { ...opts, fileName }),
          () => Effect.promise(() => fs.rm(tmpFile, { force: true }).catch(() => undefined))
        )
      })

    return DocumentText.of({
      extractFile,
      extractBuffer
    })
  }

  static readonly layer: Layer.Layer<DocumentText> = Layer.sync(DocumentText, () =>
    DocumentText.make()
  )
}
