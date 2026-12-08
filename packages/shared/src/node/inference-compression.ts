// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
import zlib from "node:zlib"
import { recordNonFatalError } from "../error-format.ts"

const cancelQuietly = async (
  target: { readonly cancel: () => Promise<unknown> },
  scope: string
): Promise<void> => {
  await target.cancel().catch((err) => {
    recordNonFatalError(scope, err)
  })
}

export const MAX_INFERENCE_DECODED_BYTES = 32 * 1024 * 1024
const DECOMPRESS_CHUNK_BYTES = 64 * 1024

export type SupportedInferenceContentEncoding = "identity" | "zstd" | "gzip"

export type DecodeInferenceBodyResult =
  | {
      readonly ok: true
      readonly text: string
      readonly wireBytes: number
      readonly decodedBytes: number
      readonly encoding: SupportedInferenceContentEncoding
    }
  | {
      readonly ok: false
      readonly status: number
      readonly code: string
      readonly error: string
    }

const readHeaderCaseInsensitive = (
  headers: Readonly<Record<string, string | undefined>>,
  targetLower: string
): string | undefined => {
  const direct = headers[targetLower]
  if (typeof direct === "string") return direct
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === targetLower && typeof v === "string") {
      return v
    }
  }
  return undefined
}

export const decodeInferenceRequestBodyStream = async (
  stream: ReadableStream<Uint8Array>,
  headers: Readonly<Record<string, string | undefined>>,
  maxDecodedBytes: number = MAX_INFERENCE_DECODED_BYTES
): Promise<DecodeInferenceBodyResult> => {
  const ceiling = Math.max(1024, Math.floor(maxDecodedBytes))
  const rawEncodingHeader = (readHeaderCaseInsensitive(headers, "content-encoding") ?? "")
    .trim()
    .toLowerCase()
  let encoding: SupportedInferenceContentEncoding
  if (rawEncodingHeader === "" || rawEncodingHeader === "identity") {
    encoding = "identity"
  } else if (rawEncodingHeader === "zstd") {
    encoding = "zstd"
  } else if (rawEncodingHeader === "gzip" || rawEncodingHeader === "x-gzip") {
    encoding = "gzip"
  } else {
    await cancelQuietly(stream, "inference-compression.unsupported-encoding")
    return {
      ok: false,
      status: 415,
      code: "unsupported_encoding",
      error: `Unsupported Content-Encoding "${rawEncodingHeader}" (expected zstd, gzip, or identity).`
    }
  }

  const declaredDecodedRaw = readHeaderCaseInsensitive(headers, "x-decoded-content-length")
  if (declaredDecodedRaw !== undefined && declaredDecodedRaw.trim().length > 0) {
    const declaredDecoded = Number(declaredDecodedRaw.trim())
    if (Number.isFinite(declaredDecoded) && declaredDecoded > ceiling) {
      await cancelQuietly(stream, "inference-compression.declared-decoded-exceeded")
      return {
        ok: false,
        status: 413,
        code: "payload_too_large",
        error: `Request payload exceeds maximum decoded size (${ceiling} bytes).`
      }
    }
  }

  if (encoding === "identity") {
    const contentLengthRaw = readHeaderCaseInsensitive(headers, "content-length")
    if (contentLengthRaw !== undefined && contentLengthRaw.trim().length > 0) {
      const declaredLen = Number(contentLengthRaw.trim())
      if (Number.isFinite(declaredLen) && declaredLen > ceiling) {
        await cancelQuietly(stream, "inference-compression.content-length-exceeded")
        return {
          ok: false,
          status: 413,
          code: "payload_too_large",
          error: `Request payload exceeds maximum decoded size (${ceiling} bytes).`
        }
      }
    }
    const reader = stream.getReader()
    const chunks: Array<Buffer> = []
    let totalBytes = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > ceiling) {
          chunks.length = 0
          await cancelQuietly(reader, "inference-compression.identity-overflow")
          return {
            ok: false,
            status: 413,
            code: "payload_too_large",
            error: `Request payload exceeds maximum decoded size (${ceiling} bytes).`
          }
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
      }
    } catch {
      return {
        ok: false,
        status: 400,
        code: "invalid_request",
        error: "Unable to read request body."
      }
    }
    const text =
      chunks.length === 0
        ? ""
        : chunks.length === 1
          ? chunks[0]!.toString("utf8")
          : Buffer.concat(chunks, totalBytes).toString("utf8")
    return {
      ok: true,
      text,
      wireBytes: totalBytes,
      decodedBytes: totalBytes,
      encoding: "identity"
    }
  }

  const decompressor =
    encoding === "zstd"
      ? zlib.createZstdDecompress({ chunkSize: DECOMPRESS_CHUNK_BYTES })
      : zlib.createGunzip({ chunkSize: DECOMPRESS_CHUNK_BYTES })

  const chunks: Array<Buffer> = []
  let wireBytes = 0
  let decodedBytes = 0
  let overflowed = false
  let decompressError: Error | null = null
  let finished = false
  let wakeWaiter: (() => void) | null = null

  const notify = () => {
    const fn = wakeWaiter
    wakeWaiter = null
    fn?.()
  }

  decompressor.on("data", (chunk: Buffer) => {
    if (overflowed) return
    decodedBytes += chunk.byteLength
    if (decodedBytes > ceiling) {
      overflowed = true
      chunks.length = 0
      decompressor.destroy()
      notify()
      return
    }
    chunks.push(chunk)
  })
  decompressor.on("drain", notify)
  decompressor.on("error", (err) => {
    if (!overflowed) {
      decompressError = err instanceof Error ? err : new Error(String(err))
    }
    finished = true
    notify()
  })
  decompressor.on("end", () => {
    finished = true
    notify()
  })
  decompressor.on("close", () => {
    finished = true
    notify()
  })

  const waitSignal = () =>
    new Promise<void>((resolve) => {
      if (overflowed || decompressError !== null || finished) {
        resolve()
        return
      }
      wakeWaiter = resolve
    })

  const reader = stream.getReader()
  try {
    while (!overflowed && decompressError === null) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      wireBytes += value.byteLength
      const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      const canContinue = decompressor.write(buf)
      if (!canContinue && !overflowed && decompressError === null && !finished) {
        await waitSignal()
      }
    }
    if (!overflowed && decompressError === null) {
      decompressor.end()
      while (!finished && !overflowed && decompressError === null) {
        await waitSignal()
      }
    }
  } catch (err) {
    if (!overflowed && decompressError === null) {
      decompressError = err instanceof Error ? err : new Error(String(err))
    }
  } finally {
    decompressor.destroy()
    if (overflowed || decompressError !== null) {
      await cancelQuietly(reader, "inference-compression.decompressor-abort")
    }
  }

  if (overflowed) {
    return {
      ok: false,
      status: 413,
      code: "payload_too_large",
      error: `Request payload exceeds maximum decoded size (${ceiling} bytes).`
    }
  }
  if (decompressError === null && decodedBytes === 0 && wireBytes > 0) {
    decompressError = new Error(`Truncated or empty ${encoding} frame.`)
  }
  if (decompressError !== null) {
    return {
      ok: false,
      status: 400,
      code: "invalid_encoding",
      error: `Malformed ${encoding}-compressed request body.`
    }
  }

  const text =
    chunks.length === 0
      ? ""
      : chunks.length === 1
        ? chunks[0]!.toString("utf8")
        : Buffer.concat(chunks, decodedBytes).toString("utf8")
  return {
    ok: true,
    text,
    wireBytes,
    decodedBytes,
    encoding
  }
}
