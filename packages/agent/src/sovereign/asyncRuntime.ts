import { once } from "node:events"
import fsPromises from "node:fs/promises"
import type http from "node:http"
import type net from "node:net"
import path from "node:path"
import { setTimeout as delayMs } from "node:timers/promises"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { normalizeFetch, type FetchLike } from "../client/psionicClient.ts"

export function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
  return delayMs(ms, undefined, signal ? { signal } : undefined)
}

export interface CancellableDeadline {
  readonly cancel: () => void
}

export function startCancellableDeadline(
  timeoutMs: number,
  onTimeout: () => void
): CancellableDeadline {
  const ac = new AbortController()
  delayMs(timeoutMs, undefined, { signal: ac.signal }).then(
    () => {
      if (!ac.signal.aborted) {
        onTimeout()
      }
    },
    () => undefined
  )
  return {
    cancel: () => {
      ac.abort()
    }
  }
}

export interface DeferredPromise<T> {
  readonly promise: Promise<T>
  readonly resolve: (value: T | PromiseLike<T>) => void
  readonly reject: (reason?: unknown) => void
}

interface PromiseConstructorWithResolvers {
  withResolvers<T>(): DeferredPromise<T>
}

export function makeDeferredPromise<T = void>(): DeferredPromise<T> {
  return (Promise as unknown as PromiseConstructorWithResolvers).withResolvers<T>()
}

export interface AsyncMutex {
  readonly runExclusive: <T>(fn: () => Promise<T>) => Promise<T>
}

export function createAsyncMutex(scope: string): AsyncMutex {
  let tail: Promise<void> = Promise.resolve()
  return {
    runExclusive: async <T>(fn: () => Promise<T>): Promise<T> => {
      const prev = tail
      const { promise, resolve } = makeDeferredPromise<void>()
      tail = promise
      await prev.catch((err) => {
        recordNonFatalError(scope, err, "mutex-predecessor")
      })
      try {
        return await fn()
      } finally {
        resolve()
      }
    }
  }
}

export async function listenLoopbackServer(
  server: http.Server | net.Server,
  port = 0,
  host = "127.0.0.1"
): Promise<void> {
  server.listen(port, host)
  await once(server, "listening")
}

export async function closeLoopbackServer(server: http.Server | net.Server): Promise<void> {
  server.close()
  await once(server, "close")
}

export async function pathExistsAsync(filePath: string): Promise<boolean> {
  return await fsPromises.access(filePath).then(
    () => true,
    () => false
  )
}

export async function writeAtomicFile0600(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath)
  await fsPromises.mkdir(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
  try {
    await fsPromises.writeFile(tmpPath, content, { mode: 0o600 })
    await fsPromises.rename(tmpPath, filePath)
  } catch (err) {
    recordNonFatalError("sovereign/writeAtomicFile0600", err, filePath)
    await fsPromises.writeFile(filePath, content, { mode: 0o600 })
  }
}

export async function executeSovereignFetch(
  url: string,
  init?: RequestInit,
  customFetch?: FetchLike
): Promise<Response> {
  const runFetch = normalizeFetch(customFetch)
  return await runFetch(new Request(url, init))
}
