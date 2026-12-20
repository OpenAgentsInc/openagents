// Firm reason: 6 (Electron utilityProcess worker entrypoint for off-main-thread streaming tar.gz update verification & original-fs extraction #14947).
import path from "node:path"
import { Readable } from "node:stream"
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web"
import { resolveOriginalFsPromises, streamVerifyAndUnpackTarGz } from "./streamingArchive.ts"

interface WorkerUpdatePayload {
  readonly archiveUrl: string
  readonly stagingDir: string
  readonly expectedSha256Hex: string
  readonly stripComponents?: number | undefined
}

interface ParentPortLike {
  readonly postMessage?: ((message: unknown) => void) | undefined
}

const getParentPort = (): ParentPortLike | undefined =>
  (process as NodeJS.Process & { readonly parentPort?: ParentPortLike | undefined }).parentPort

const emitWorkerMessage = (msg: Record<string, unknown>, legacyStdoutLine?: string): void => {
  try {
    getParentPort()?.postMessage?.(msg)
  } catch {
    // ignore if parentPort closed
  }
  if (legacyStdoutLine && process.stdout?.writable) {
    try {
      process.stdout.write(`${legacyStdoutLine}\n`)
    } catch {
      // ignore closed pipe
    }
  }
}

async function runWorkerMain(): Promise<void> {
  const rawCfg = process.argv[2]
  if (!rawCfg) {
    throw new Error("Missing streaming update worker configuration argument.")
  }
  const cfg = JSON.parse(rawCfg) as WorkerUpdatePayload
  const resp = await fetch(cfg.archiveUrl, { redirect: "follow" })
  if (!resp.ok || !resp.body) {
    throw new Error(`HTTP ${resp.status}`)
  }
  const contentLength =
    Number.parseInt(resp.headers.get("content-length") ?? "", 10) || null
  const extractedAppDir = path.join(path.resolve(cfg.stagingDir), "app")

  const res = await streamVerifyAndUnpackTarGz({
    source: Readable.fromWeb(resp.body as unknown as NodeWebReadableStream<Uint8Array>),
    destinationDir: extractedAppDir,
    expectedSha256Hex: cfg.expectedSha256Hex,
    stripComponents: cfg.stripComponents ?? 1,
    fsImpl: resolveOriginalFsPromises(),
    onProgress: ({ downloadedBytes }) => {
      const progress = { downloadedBytes, contentLength }
      emitWorkerMessage(
        { type: "progress", progress },
        `PROGRESS=${JSON.stringify(progress)}`
      )
    }
  })

  const result = {
    extractedAppDir,
    downloadedBytes: res.downloadedBytes,
    sha256Hex: res.sha256Hex,
    extractedFiles: res.extractedFiles
  }
  emitWorkerMessage({ type: "done", result }, `DONE=${JSON.stringify(result)}`)
}

if (process.argv[2]) {
  runWorkerMain().catch((err) => {
    const message = err instanceof Error ? err.message : String(err)
    emitWorkerMessage({ type: "error", error: message })
    try {
      process.stderr?.write(`${message}\n`)
    } catch {
      // ignore
    }
    process.exitCode = 1
  })
}
