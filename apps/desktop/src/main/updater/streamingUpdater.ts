// Firm reason: 6 (Out-of-process utilityProcess streaming update unpacker and transactional original-fs .app swap #14342).
import { spawn } from "node:child_process"
import { createPublicKey, verify as cryptoVerify } from "node:crypto"
import fsNode from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import { fileURLToPath } from "node:url"
import { Data, Duration, Effect, ManagedRuntime, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  resolveOriginalFsPromises,
  streamVerifyAndUnpackTarGz,
  type RawFsPromises
} from "./streamingArchive.ts"

export type ElevatedAppReplace = (paths: {
  readonly source: string
  readonly destination: string
}) => Promise<void>

export interface StreamingUpdateDownloadRequest {
  readonly archiveUrl: string
  readonly stagingDir: string
  readonly expectedSha256Hex: string
  readonly signatureBase64?: string | undefined
  readonly ed25519PublicKeyPem?: string | undefined
  readonly stripComponents?: number | undefined
  readonly onProgress?: ((progress: {
    readonly downloadedBytes: number
    readonly contentLength: number | null
  }) => void) | undefined
}

export interface StreamingUpdateDownloadResult {
  readonly extractedAppDir: string
  readonly downloadedBytes: number
  readonly sha256Hex: string
  readonly extractedFiles: number
}

function isPermissionDeniedError(err: unknown): boolean {
  return (
    err instanceof Error &&
    "code" in err &&
    (err.code === "EACCES" || err.code === "EPERM")
  )
}

function shellQuoteSingle(val: string): string {
  return `'${val.replaceAll("'", `'\\''`)}'`
}

function appleScriptQuote(val: string): string {
  return `"${val.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
}

export const defaultMacElevatedReplace: ElevatedAppReplace = async ({ source, destination }) => {
  const cmd = `[ -d ${shellQuoteSingle(source)} ] && rm -rf ${shellQuoteSingle(destination)} && mv -f ${shellQuoteSingle(source)} ${shellQuoteSingle(destination)}`
  const script = `do shell script ${appleScriptQuote(cmd)} with administrator privileges`
  const ok = await new Promise<boolean>((resolve) => {
    const child = spawn("/usr/bin/osascript", ["-e", script], { stdio: "ignore" })
    child.once("error", () => resolve(false))
    child.once("exit", (code) => resolve(code === 0))
  })
  if (!ok) {
    throw new Error("Elevated administrator app bundle replacement failed")
  }
}

export function bundlePathFromExecutable(executablePath: string): string {
  const dir = path.dirname(executablePath)
  if (dir.includes("Contents/MacOS")) {
    return path.dirname(path.dirname(dir))
  }
  return dir
}

/**
 * Verifies optional Ed25519 signature over the canonical SHA-256 hex digest before or
 * after streaming extraction.
 */
export function verifyUpdateEd25519Signature(opts: {
  readonly sha256Hex: string
  readonly signatureBase64: string
  readonly publicKeyPem: string
}): boolean {
  try {
    const key = createPublicKey(opts.publicKeyPem)
    const sig = Buffer.from(opts.signatureBase64, "base64")
    return cryptoVerify(null, Buffer.from(opts.sha256Hex.toLowerCase(), "utf8"), key, sig)
  } catch {
    return false
  }
}

/**
 * Downloads and unpacks an `.app.tar.gz` update concurrently. When `runInWorkerProcess`
 * is true (default in packaged Electron), runs inside a separate Node/utility process
 * so decompression and file I/O never stall the Electron UI main thread.
 */
const streamingHttpRuntime = ManagedRuntime.make(FetchHttpClient.layer)

class StreamingUpdateError extends Data.TaggedError("StreamingUpdateError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const writeStreamChunkEffect = (passThrough: PassThrough, chunk: Uint8Array): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    if (passThrough.destroyed || passThrough.writableEnded) {
      resume(Effect.void)
      return
    }
    if (passThrough.write(chunk)) {
      resume(Effect.void)
      return
    }
    const onDone = () => {
      passThrough.off("drain", onDone)
      passThrough.off("close", onDone)
      passThrough.off("error", onDone)
      resume(Effect.void)
    }
    passThrough.once("drain", onDone)
    passThrough.once("close", onDone)
    passThrough.once("error", onDone)
    return Effect.sync(() => {
      passThrough.off("drain", onDone)
      passThrough.off("close", onDone)
      passThrough.off("error", onDone)
    })
  })

export interface UtilityProcessChildLike {
  readonly stdout?: NodeJS.ReadableStream | null | undefined
  readonly stderr?: NodeJS.ReadableStream | null | undefined
  readonly on?: (event: string, listener: (...args: Array<unknown>) => void) => unknown
  readonly once: (event: string, listener: (...args: Array<unknown>) => void) => unknown
  readonly kill?: (() => boolean) | undefined
}

export interface UtilityProcessApiLike {
  readonly fork: (
    modulePath: string,
    args?: Array<string>,
    options?: {
      readonly stdio?: "pipe" | "ignore" | Array<"pipe" | "ignore" | "inherit"> | undefined
      readonly serviceName?: string | undefined
      readonly env?: Record<string, string | undefined> | undefined
      readonly execArgv?: Array<string> | undefined
    }
  ) => UtilityProcessChildLike
}

export function resolveStreamingUpdaterWorkerPath(
  baseUrl: string = import.meta.url,
  existsSyncImpl: (filePath: string) => boolean = fsNode.existsSync
): { readonly workerPath: string; readonly isTypeScript: boolean } | null {
  for (const [candidate, isTypeScript] of [
    ["./streamingUpdateWorker.js", false],
    ["./streamingUpdateWorker.mjs", false],
    ["./streamingUpdateWorker.ts", true]
  ] as const) {
    try {
      const candidatePath = fileURLToPath(new URL(candidate, baseUrl))
      if (existsSyncImpl(candidatePath)) {
        return { workerPath: candidatePath, isTypeScript }
      }
    } catch {
      // continue
    }
  }
  return null
}

function getElectronUtilityProcess(): UtilityProcessApiLike | undefined {
  if (typeof process === "undefined" || !process.versions || !("electron" in process.versions)) {
    return undefined
  }
  try {
    const req = createRequire(import.meta.url)
    const mod = req("electron") as Partial<typeof import("electron")> | undefined
    if (mod && typeof mod === "object" && typeof mod.utilityProcess?.fork === "function") {
      return mod.utilityProcess as unknown as UtilityProcessApiLike
    }
  } catch {
    // ignore outside Electron main process
  }
  return undefined
}

export async function downloadAndUnpackAppUpdate(
  req: StreamingUpdateDownloadRequest & {
    readonly fsImpl?: RawFsPromises | undefined
    readonly runInSubprocess?: boolean | undefined
    readonly utilityProcessImpl?: UtilityProcessApiLike | null | undefined
  }
): Promise<StreamingUpdateDownloadResult> {
  const fsImpl = req.fsImpl ?? resolveOriginalFsPromises()

  if (req.ed25519PublicKeyPem && req.signatureBase64) {
    const valid = verifyUpdateEd25519Signature({
      sha256Hex: req.expectedSha256Hex,
      signatureBase64: req.signatureBase64,
      publicKeyPem: req.ed25519PublicKeyPem
    })
    if (!valid) {
      throw new Error("Update archive Ed25519 signature verification failed")
    }
  }

  if (req.runInSubprocess === true) {
    return runDownloadUnpackSubprocess(req)
  }

  const extractedAppDir = path.join(path.resolve(req.stagingDir), "app")

  const unpacked = await streamingHttpRuntime.runPromise(
    Effect.gen(function*() {
      const http = yield* HttpClient.HttpClient
      const resp = yield* http.execute(HttpClientRequest.get(req.archiveUrl)).pipe(
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "follow" })
      )
      if (resp.status < 200 || resp.status >= 300) {
        return yield* Effect.fail(
          new StreamingUpdateError({
            message: `Update archive HTTP ${resp.status} from ${req.archiveUrl}`
          })
        )
      }
      const lenHeader = resp.headers["content-length"]
      const contentLength =
        typeof lenHeader === "string" ? Number.parseInt(lenHeader, 10) || null : null

      const passThrough = new PassThrough()
      const pumpEffect = Stream.runForEach(resp.stream, (chunk) =>
        writeStreamChunkEffect(passThrough, chunk)
      ).pipe(
        Effect.tap(() => Effect.sync(() => { passThrough.end() })),
        Effect.tapError((err) =>
          Effect.sync(() => {
            passThrough.destroy(err instanceof Error ? err : new Error(String(err)))
          })
        )
      )

      const unpackEffect = Effect.tryPromise({
        try: () =>
          streamVerifyAndUnpackTarGz({
            source: passThrough,
            destinationDir: extractedAppDir,
            expectedSha256Hex: req.expectedSha256Hex,
            stripComponents: req.stripComponents ?? 1,
            fsImpl,
            onProgress: ({ downloadedBytes }) => {
              req.onProgress?.({ downloadedBytes, contentLength })
            }
          }),
        catch: (err) =>
          new StreamingUpdateError({
            message: err instanceof Error ? err.message : String(err),
            cause: err
          })
      }).pipe(
        Effect.tapError((err) =>
          Effect.sync(() => {
            passThrough.destroy(err)
          })
        )
      )

      const [, result] = yield* Effect.all([pumpEffect, unpackEffect], {
        concurrency: "unbounded"
      })
      return result
    }).pipe(Effect.timeout(Duration.minutes(10)))
  )

  return {
    extractedAppDir,
    downloadedBytes: unpacked.downloadedBytes,
    sha256Hex: unpacked.sha256Hex,
    extractedFiles: unpacked.extractedFiles
  }
}

async function runDownloadUnpackSubprocess(
  req: StreamingUpdateDownloadRequest & {
    readonly fsImpl?: RawFsPromises | undefined
    readonly utilityProcessImpl?: UtilityProcessApiLike | null | undefined
  }
): Promise<StreamingUpdateDownloadResult> {
  const utilityProc =
    req.utilityProcessImpl === null
      ? undefined
      : (req.utilityProcessImpl ?? getElectronUtilityProcess())
  const resolvedWorker = resolveStreamingUpdaterWorkerPath()

  if (!utilityProc || typeof utilityProc.fork !== "function" || !resolvedWorker) {
    return downloadAndUnpackAppUpdate({ ...req, runInSubprocess: false })
  }

  // Strip ELECTRON_RUN_AS_NODE and NODE_OPTIONS so FuseV1-hardened Electron utilityProcess
  // forks cleanly without relying on disabled Node CLI/env fuses.
  const childEnv: Record<string, string | undefined> = { ...process.env }
  delete childEnv["ELECTRON_RUN_AS_NODE"]
  delete childEnv["NODE_OPTIONS"]

  const serializedConfig = JSON.stringify({
    archiveUrl: req.archiveUrl,
    stagingDir: req.stagingDir,
    expectedSha256Hex: req.expectedSha256Hex,
    stripComponents: req.stripComponents ?? 1
  })

  return await new Promise<StreamingUpdateDownloadResult>((resolve, reject) => {
    const child = utilityProc.fork(resolvedWorker.workerPath, [serializedConfig], {
      stdio: "pipe",
      serviceName: "OpenAgents Streaming Updater",
      env: childEnv,
      ...(resolvedWorker.isTypeScript ? { execArgv: ["--experimental-strip-types"] } : {})
    })

    let buf = ""
    let stderr = ""
    let doneResult: StreamingUpdateDownloadResult | null = null
    let workerErrMessage = ""
    let settled = false

    const settleResolve = (res: StreamingUpdateDownloadResult) => {
      if (settled) return
      settled = true
      resolve(res)
    }
    const settleReject = (err: Error) => {
      if (settled) return
      settled = true
      reject(err)
    }

    child.on?.("message", (raw: unknown) => {
      const msg = raw as {
        readonly type?: string
        readonly progress?: { readonly downloadedBytes: number; readonly contentLength: number | null }
        readonly result?: StreamingUpdateDownloadResult
        readonly error?: string
      }
      if (msg?.type === "progress" && msg.progress) {
        req.onProgress?.(msg.progress)
      } else if (msg?.type === "done" && msg.result) {
        doneResult = msg.result
      } else if (msg?.type === "error" && typeof msg.error === "string") {
        workerErrMessage = msg.error
      }
    })

    child.stdout?.on("data", (chunk: Buffer | string) => {
      buf += typeof chunk === "string" ? chunk : chunk.toString("utf8")
      const lines = buf.split("\n")
      buf = lines.pop() ?? ""
      for (const line of lines) {
        if (line.startsWith("PROGRESS=")) {
          try {
            req.onProgress?.(JSON.parse(line.slice("PROGRESS=".length)))
          } catch (err) {
            recordNonFatalError("desktop/streaming-updater", err, "parse-progress-line")
          }
        } else if (line.startsWith("DONE=")) {
          doneResult = JSON.parse(line.slice("DONE=".length)) as StreamingUpdateDownloadResult
        }
      }
    })

    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += typeof chunk === "string" ? chunk : chunk.toString("utf8")
    })

    child.once("error", (err: unknown) => {
      settleReject(err instanceof Error ? err : new Error(String(err)))
    })

    child.once("exit", (code: unknown) => {
      if (code === 0 && doneResult) {
        settleResolve(doneResult)
      } else {
        const detail = (workerErrMessage || stderr).trim()
        settleReject(
          new Error(`Streaming update utilityProcess exited with code ${String(code)}: ${detail}`)
        )
      }
    })
  })
}

/**
 * Transactionally replaces `targetAppPath` with `extractedAppDir` using Electron's
 * `original-fs`: moves the existing bundle into a temporary backup first and restores
 * it automatically if moving the new bundle fails.
 */
export async function installExtractedAppBundle(opts: {
  readonly extractedAppDir: string
  readonly targetAppPath: string
  readonly fsImpl?: RawFsPromises | undefined
  readonly elevatedReplace?: ElevatedAppReplace | undefined
}): Promise<void> {
  const fsImpl = opts.fsImpl ?? resolveOriginalFsPromises()
  const elevatedReplace = opts.elevatedReplace ?? defaultMacElevatedReplace
  const backupRoot = await fsImpl.mkdtemp(path.join(os.tmpdir(), "openagents_current_app_"))
  let keepBackup = false

  try {
    const backupPath = path.join(backupRoot, "current_app")
    let needsAdmin = false
    try {
      await fsImpl.rename(opts.targetAppPath, backupPath)
    } catch (err) {
      if (!isPermissionDeniedError(err)) {
        throw err
      }
      needsAdmin = true
    }

    if (needsAdmin) {
      await elevatedReplace({
        source: opts.extractedAppDir,
        destination: opts.targetAppPath
      })
    } else {
      try {
        await fsImpl.rename(opts.extractedAppDir, opts.targetAppPath)
      } catch (swapErr) {
        try {
          await fsImpl.rename(backupPath, opts.targetAppPath)
        } catch (restoreErr) {
          keepBackup = true
          throw new Error(
            `Failed to install update (${swapErr instanceof Error ? swapErr.message : String(swapErr)}) ` +
              `and failed to restore previous app (${restoreErr instanceof Error ? restoreErr.message : String(restoreErr)}). ` +
              `Previous app kept at ${backupPath}.`
          )
        }
        throw swapErr
      }
    }

    const now = new Date()
    await fsImpl.utimes(opts.targetAppPath, now, now).catch((err) => {
      recordNonFatalError("desktop/streaming-updater", err, "touch-target-app")
    })
  } finally {
    if (!keepBackup) {
      await fsImpl.rm(backupRoot, { recursive: true, force: true }).catch((err) => {
        recordNonFatalError("desktop/streaming-updater", err, "remove-backup-root")
      })
    }
  }
}
