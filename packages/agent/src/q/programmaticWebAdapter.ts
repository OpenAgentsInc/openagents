/**
 * Web `Request -> Promise<Response | null>` streaming adapter for `ProgrammaticControlHttpSurface`
 * so `/v1/*` programmatic HTTP, SSE, and OpenAI-compatible endpoints mount directly onto
 * `PsionicServer` (`ServerFetch` / `ServerProcess`) with zero duplicate HTTP servers (`Wave 4B` / `#14810`).
 */
import type http from "node:http"
import { PassThrough } from "node:stream"
import {
  dispatchProgrammaticHttpRequest,
  type ProgrammaticControlHttpSurface
} from "./programmaticHttpRouter.ts"

const encoder = new TextEncoder()

export async function dispatchProgrammaticWebRequest(
  surface: ProgrammaticControlHttpSurface,
  request: Request
): Promise<Response | null> {
  const parsed = new URL(request.url, "http://127.0.0.1")
  if (!parsed.pathname.startsWith("/v1/") && parsed.pathname !== "/v1") {
    return null
  }

  const reqStream = new PassThrough()
  const headersObj: Record<string, string> = {}
  request.headers.forEach((v, k) => {
    headersObj[k.toLowerCase()] = v
  })

  if (request.method !== "GET" && request.method !== "HEAD" && request.body) {
    const bytes = new Uint8Array(await request.arrayBuffer())
    reqStream.end(Buffer.from(bytes))
  } else {
    reqStream.end()
  }

  const fakeReq = Object.assign(reqStream, {
    method: request.method,
    url: `${parsed.pathname}${parsed.search}`,
    headers: headersObj
  }) as unknown as http.IncomingMessage

  let statusCode = 200
  const respHeaders = new Headers()
  let headersSent = false
  let writableEnded = false
  let destroyed = false
  let streamCtrl: ReadableStreamDefaultController<Uint8Array> | null = null
  const closeListeners = new Set<() => void>()

  let resolveHeadersReady!: () => void
  const headersReady = new Promise<void>((resolve) => {
    resolveHeadersReady = resolve
  })

  const notifyClosed = () => {
    if (destroyed) return
    destroyed = true
    writableEnded = true
    for (const fn of [...closeListeners]) {
      try {
        fn()
      } catch {
        // Ignore listener error
      }
    }
    closeListeners.clear()
  }

  const bodyStream = new ReadableStream<Uint8Array>({
    start(controller) {
      streamCtrl = controller
    },
    cancel() {
      notifyClosed()
      reqStream.emit("close")
    }
  })

  request.signal?.addEventListener(
    "abort",
    () => {
      notifyClosed()
      reqStream.emit("close")
      try {
        streamCtrl?.close()
      } catch {
        // Ignore if already closed
      }
    },
    { once: true }
  )

  const enqueueChunk = (chunk?: unknown) => {
    if (chunk === undefined || chunk === null || destroyed) return
    const bytes =
      chunk instanceof Uint8Array
        ? chunk
        : typeof chunk === "string"
          ? encoder.encode(chunk)
          : encoder.encode(String(chunk))
    try {
      streamCtrl?.enqueue(bytes)
    } catch {
      // Stream already closed
    }
  }

  const fakeRes = {
    get headersSent() {
      return headersSent
    },
    get writableEnded() {
      return writableEnded
    },
    get destroyed() {
      return destroyed
    },
    setHeader(name: string, value: string | ReadonlyArray<string>) {
      respHeaders.set(name, Array.isArray(value) ? value.join(", ") : String(value))
      return fakeRes
    },
    writeHead(status: number, hdrs?: Record<string, string>) {
      statusCode = status
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          respHeaders.set(k, v)
        }
      }
      if (!headersSent) {
        headersSent = true
        resolveHeadersReady()
      }
      return fakeRes
    },
    write(chunk: unknown) {
      if (!headersSent) {
        headersSent = true
        resolveHeadersReady()
      }
      enqueueChunk(chunk)
      return true
    },
    end(chunk?: unknown) {
      if (!headersSent) {
        headersSent = true
        resolveHeadersReady()
      }
      if (chunk !== undefined) enqueueChunk(chunk)
      if (!writableEnded) {
        writableEnded = true
        try {
          streamCtrl?.close()
        } catch {
          // Ignore
        }
      }
      return fakeRes
    },
    on(ev: string, listener: () => void) {
      if (ev === "close") closeListeners.add(listener)
      return fakeRes
    },
    once(ev: string, listener: () => void) {
      if (ev === "close") closeListeners.add(listener)
      return fakeRes
    },
    off(ev: string, listener: () => void) {
      if (ev === "close") closeListeners.delete(listener)
      return fakeRes
    }
  } as unknown as http.ServerResponse

  const dispatchPromise = dispatchProgrammaticHttpRequest(surface, fakeReq, fakeRes).then(
    (handled) => {
      if (!handled && !headersSent) {
        headersSent = true
        resolveHeadersReady()
      }
      return handled
    },
    (err) => {
      if (!headersSent) {
        statusCode = 500
        respHeaders.set("content-type", "application/json")
        headersSent = true
        resolveHeadersReady()
        enqueueChunk(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
      }
      if (!writableEnded) {
        writableEnded = true
        try {
          streamCtrl?.close()
        } catch {
          // Ignore
        }
      }
      return true
    }
  )

  await Promise.race([headersReady, dispatchPromise.then(() => undefined)])
  if (!headersSent) return null
  if (writableEnded && statusCode === 200 && respHeaders.get("content-type") === null) {
    const handled = await dispatchPromise
    if (!handled) return null
  }
  return new Response(bodyStream, {
    status: statusCode,
    headers: respHeaders
  })
}
