import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  ManagedRuntime,
  Option,
  PubSub,
  Schema,
  Stream
} from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { buildSanitizedChildEnv } from "@openagentsinc/shared/provider-security.ts"
import { sandboxRuntime } from "./sandbox-runtime.ts"

export const logPreviewDebug = (op: string, err: unknown): void => {
  recordNonFatalError("sandbox-preview", err, op)
}

export interface CdpEventMessage {
  readonly method: string
  readonly params: Record<string, unknown>
  readonly sessionId?: string | undefined
}

export class CdpConnectionError extends Schema.TaggedError<CdpConnectionError>()(
  "CdpConnectionError",
  {
    message: Schema.String,
    method: Schema.optional(Schema.String)
  }
) {}

export class CdpConnection {
  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private readonly ws: WebSocket
  private nextId = 0
  private readonly pending = new Map<number, Deferred.Deferred<unknown, CdpConnectionError>>()
  private readonly listeners = new Map<
    string,
    Set<(params: Record<string, unknown>, sessionId?: string) => void>
  >()
  private readonly eventPubSub: PubSub.PubSub<CdpEventMessage>
  private closed = false

  readonly eventStream: Stream.Stream<CdpEventMessage>

  private constructor(ws: WebSocket) {
    this.ws = ws
    this.eventPubSub = this.runtime.runSync(PubSub.sliding<CdpEventMessage>(256))
    this.eventStream = Stream.fromPubSub(this.eventPubSub)

    ws.addEventListener("message", (event) => {
      const text = typeof event.data === "string" ? event.data : String(event.data ?? "")
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(text) as Record<string, unknown>
      } catch (err) {
        logPreviewDebug("cdp.parseMessage", err)
        return
      }
      if (typeof msg["id"] === "number") {
        const waiter = this.pending.get(msg["id"])
        if (!waiter) return
        this.pending.delete(msg["id"])
        if (msg["error"] && typeof msg["error"] === "object") {
          const errRec = msg["error"] as Record<string, unknown>
          this.runtime.runSync(
            Deferred.done(
              waiter,
              Exit.fail(
                new CdpConnectionError({
                  message: String(errRec["message"] ?? "CDP command failed")
                })
              )
            )
          )
        } else {
          this.runtime.runSync(Deferred.done(waiter, Exit.succeed(msg["result"] ?? {})))
        }
        return
      }
      if (typeof msg["method"] === "string") {
        const method = msg["method"]
        const params =
          typeof msg["params"] === "object" && msg["params"] !== null
            ? (msg["params"] as Record<string, unknown>)
            : {}
        const sid = typeof msg["sessionId"] === "string" ? msg["sessionId"] : undefined
        this.runtime.runSync(
          PubSub.publish(this.eventPubSub, {
            method,
            params,
            ...(sid !== undefined ? { sessionId: sid } : {})
          })
        )
        const handlers = this.listeners.get(method)
        if (handlers) {
          for (const fn of handlers) {
            try {
              fn(params, sid)
            } catch (err) {
              logPreviewDebug(`cdp.listener.${method}`, err)
            }
          }
        }
      }
    })
    ws.addEventListener("close", () => {
      this.failAllPending("CDP connection closed")
    })
  }

  private failAllPending(reason: string): void {
    this.closed = true
    const err = new CdpConnectionError({ message: reason })
    for (const [, waiter] of this.pending) {
      this.runtime.runSync(Deferred.done(waiter, Exit.fail(err)))
    }
    this.pending.clear()
  }

  static connectEffect(
    wsUrl: string,
    timeoutMs = 8_000
  ): Effect.Effect<CdpConnection, CdpConnectionError> {
    return Effect.gen(function*() {
      if (typeof WebSocket !== "function") {
        return yield* Effect.fail(
          new CdpConnectionError({
            message: "Global WebSocket API is unavailable in this Node runtime."
          })
        )
      }
      const ws = new WebSocket(wsUrl)
      const opened = Effect.callback<CdpConnection, CdpConnectionError>((resume) => {
        const onOpen = () => {
          resume(Effect.succeed(new CdpConnection(ws)))
        }
        const onError = () => {
          resume(
            Effect.fail(
              new CdpConnectionError({
                message: "Failed to connect to Chromium CDP WebSocket."
              })
            )
          )
        }
        ws.addEventListener("open", onOpen, { once: true })
        ws.addEventListener("error", onError, { once: true })
        return Effect.sync(() => {
          ws.removeEventListener("open", onOpen)
          ws.removeEventListener("error", onError)
        })
      })

      const maybeConn = yield* opened.pipe(
        Effect.timeoutOption(Duration.millis(timeoutMs))
      )
      if (Option.isNone(maybeConn)) {
        try {
          ws.close()
        } catch (err) {
          logPreviewDebug("cdp.connectTimeoutClose", err)
        }
        return yield* Effect.fail(
          new CdpConnectionError({
            message: "Timed out connecting to Chromium CDP WebSocket."
          })
        )
      }
      return maybeConn.value
    })
  }

  static scopedConnect(wsUrl: string, timeoutMs = 8_000) {
    return Effect.acquireRelease(CdpConnection.connectEffect(wsUrl, timeoutMs), (conn) =>
      Effect.sync(() => conn.close())
    )
  }

  static connect(wsUrl: string, timeoutMs = 8_000): Promise<CdpConnection> {
    return sandboxRuntime.runPromise(CdpConnection.connectEffect(wsUrl, timeoutMs))
  }

  get isOpen(): boolean {
    return !this.closed && this.ws.readyState === WebSocket.OPEN
  }

  on(
    method: string,
    handler: (params: Record<string, unknown>, sessionId?: string) => void
  ): () => void {
    let set = this.listeners.get(method)
    if (!set) {
      set = new Set()
      this.listeners.set(method, set)
    }
    set.add(handler)
    return () => {
      set?.delete(handler)
    }
  }

  sendEffect<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 10_000
  ): Effect.Effect<T, CdpConnectionError> {
    const self = this
    return Effect.gen(function*() {
      if (!self.isOpen) {
        return yield* Effect.fail(
          new CdpConnectionError({ method, message: "CDP connection is not open." })
        )
      }
      const id = ++self.nextId
      const deferred = yield* Deferred.make<unknown, CdpConnectionError>()
      self.pending.set(id, deferred)
      const payload: Record<string, unknown> = { id, method, params }
      if (sessionId) payload["sessionId"] = sessionId
      try {
        self.ws.send(JSON.stringify(payload))
      } catch (err) {
        self.pending.delete(id)
        return yield* Effect.fail(
          new CdpConnectionError({
            method,
            message: err instanceof Error ? err.message : String(err)
          })
        )
      }

      const resultOpt = yield* Deferred.await(deferred).pipe(
        Effect.timeoutOption(Duration.millis(timeoutMs)),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            self.pending.delete(id)
          })
        )
      )
      if (Option.isNone(resultOpt)) {
        self.pending.delete(id)
        return yield* Effect.fail(
          new CdpConnectionError({
            method,
            message: `CDP ${method} timed out after ${timeoutMs}ms`
          })
        )
      }
      return resultOpt.value as T
    })
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 10_000
  ): Promise<T> {
    return this.runtime.runPromise(this.sendEffect<T>(method, params, sessionId, timeoutMs))
  }

  close(): void {
    this.failAllPending("CDP connection closed")
    try {
      this.ws.close()
    } catch (err) {
      logPreviewDebug("cdp.close", err)
    }
    void this.runtime.dispose().catch((err) => logPreviewDebug("cdp.disposeRuntime", err))
  }
}

export interface RunningChromium {
  readonly proc: ChildProcess
  readonly cdp: CdpConnection
  readonly devtoolsPort: number
  readonly userDataDir: string
}

export const buildHeadlessChromiumArgs = (opts: {
  readonly userDataDir: string
  readonly noSandbox: boolean
}): ReadonlyArray<string> => [
  "--headless=new", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
  "--no-first-run", "--no-default-browser-check",
  "--use-mock-keychain", "--password-store=basic",
  "--disable-gpu", "--disable-dev-shm-usage", "--mute-audio",
  "--disable-background-networking", "--disable-sync", "--metrics-recording-only",
  ...(opts.noSandbox ? ["--no-sandbox", "--disable-setuid-sandbox"] : []),
  `--user-data-dir=${opts.userDataDir}`,
  "about:blank"
]

export interface LazyChromiumHostOptions {
  readonly extraBlockedPorts: Set<number>
  readonly chromeBinOverride?: string | null | undefined
  readonly chromeUid?: number | undefined
  readonly chromeGid?: number | undefined
  readonly detectExecutable: () => string | null
}

export class LazyChromiumHost {
  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private running: RunningChromium | null = null
  private launching: Promise<RunningChromium | null> | null = null
  private readonly extraBlockedPorts: Set<number>
  private readonly chromeBinOverride: string | null | undefined
  private readonly chromeUid: number | undefined
  private readonly chromeGid: number | undefined
  private readonly detectExecutable: () => string | null

  constructor(
    extraBlockedPorts: Set<number>,
    chromeBinOverride?: string | null | undefined,
    opts?: {
      readonly chromeUid?: number | undefined
      readonly chromeGid?: number | undefined
      readonly detectExecutable?: (() => string | null) | undefined
    }
  ) {
    this.extraBlockedPorts = extraBlockedPorts
    this.chromeBinOverride = chromeBinOverride
    this.chromeUid = opts?.chromeUid
    this.chromeGid = opts?.chromeGid
    this.detectExecutable = opts?.detectExecutable ?? (() => null)
  }

  get devtoolsPort(): number | null {
    return this.running?.devtoolsPort ?? null
  }

  async ensure(): Promise<RunningChromium | null> {
    if (this.chromeBinOverride === null) return null
    if (this.running && this.running.cdp.isOpen && this.running.proc.exitCode === null) {
      return this.running
    }
    if (this.launching) return this.launching
    this.launching = this.runtime.runPromise(this.launchEffect()).finally(() => {
      this.launching = null
    })
    return this.launching
  }

  private launchEffect(): Effect.Effect<RunningChromium | null> {
    const self = this
    return Effect.gen(function*() {
      const bin =
        self.chromeBinOverride === null
          ? null
          : typeof self.chromeBinOverride === "string" && self.chromeBinOverride.length > 0
            ? self.chromeBinOverride
            : self.detectExecutable()
      if (!bin) return null
      const userDataDir = yield* Effect.promise(() =>
        fs.mkdtemp(path.join(os.tmpdir(), "oa-preview-chrome-"))
      )
      yield* Effect.promise(() =>
        fs.chmod(userDataDir, 0o700).catch((err) => logPreviewDebug("chrome.chmodDataDir", err))
      )
      if (self.chromeUid !== undefined && self.chromeGid !== undefined) {
        yield* Effect.promise(() =>
          fs
            .chown(userDataDir, self.chromeUid!, self.chromeGid!)
            .catch((err) => logPreviewDebug("chrome.chownDataDir", err))
        )
      }
      const noSandbox =
        process.env["OA_PREVIEW_NO_SANDBOX"] === "1" ||
        process.env["OA_PREVIEW_NO_SANDBOX"] === "true" ||
        (process.platform === "linux" &&
          typeof process.getuid === "function" &&
          process.getuid() === 0)

      const args = [...buildHeadlessChromiumArgs({ userDataDir, noSandbox })]

      const proc = spawn(bin, args, {
        stdio: ["ignore", "ignore", "pipe"],
        env: buildSanitizedChildEnv(process.env, {
          HOME: userDataDir,
          TMPDIR: userDataDir,
          XDG_CONFIG_HOME: userDataDir,
          XDG_CACHE_HOME: userDataDir
        }),
        ...(self.chromeUid !== undefined ? { uid: self.chromeUid } : {}),
        ...(self.chromeGid !== undefined ? { gid: self.chromeGid } : {})
      })

      const wsUrlOpt = yield* Effect.callback<string | null>((resume) => {
        let stderrBuf = ""
        const onData = (chunk: Buffer) => {
          stderrBuf += chunk.toString("utf8")
          const match = /DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/[^\s\r\n]+)/.exec(stderrBuf)
          if (match && match[1]) {
            resume(Effect.succeed(match[1]))
          }
        }
        const onStop = () => {
          resume(Effect.succeed(null))
        }
        proc.stderr?.on("data", onData)
        proc.once("error", onStop)
        proc.once("exit", onStop)
        return Effect.sync(() => {
          proc.stderr?.off("data", onData)
          proc.off("error", onStop)
          proc.off("exit", onStop)
        })
      }).pipe(Effect.timeoutOption(Duration.millis(10_000)))
      const wsUrl = Option.isSome(wsUrlOpt) ? wsUrlOpt.value : null

      if (!wsUrl) {
        try {
          proc.kill("SIGKILL")
        } catch (err) {
          logPreviewDebug("chrome.killOnMissingWsUrl", err)
        }
        yield* Effect.promise(() =>
          fs
            .rm(userDataDir, { recursive: true, force: true })
            .catch((err) => logPreviewDebug("chrome.rmDataDir", err))
        )
        return null
      }

      const parsedWs = new URL(wsUrl)
      const devtoolsPort = Number.parseInt(parsedWs.port, 10)
      if (Number.isInteger(devtoolsPort) && devtoolsPort > 0) {
        self.extraBlockedPorts.add(devtoolsPort)
      }

      const cdpRes = yield* CdpConnection.connectEffect(wsUrl).pipe(Effect.result)
      if (cdpRes._tag === "Failure") {
        logPreviewDebug("chrome.connectCdp", cdpRes.failure)
        try {
          proc.kill("SIGKILL")
        } catch (err) {
          logPreviewDebug("chrome.killOnConnectFailure", err)
        }
        yield* Effect.promise(() =>
          fs
            .rm(userDataDir, { recursive: true, force: true })
            .catch((err) => logPreviewDebug("chrome.rmDataDirAfterFail", err))
        )
        return null
      }

      const instance: RunningChromium = { proc, cdp: cdpRes.success, devtoolsPort, userDataDir }
      self.running = instance
      proc.once("exit", () => {
        if (self.running === instance) {
          self.running = null
        }
        if (Number.isInteger(devtoolsPort) && devtoolsPort > 0) {
          self.extraBlockedPorts.delete(devtoolsPort)
        }
        void fs
          .rm(userDataDir, { recursive: true, force: true })
          .catch((err) => logPreviewDebug("chrome.rmDataDirOnExit", err))
      })
      return instance
    })
  }

  async dispose(): Promise<void> {
    const cur = this.running
    this.running = null
    if (cur) {
      cur.cdp.close()
      try {
        cur.proc.kill("SIGTERM")
      } catch (err) {
        logPreviewDebug("chrome.disposeSigterm", err)
      }
      if (cur.proc.exitCode === null) {
        try {
          cur.proc.kill("SIGKILL")
        } catch (err) {
          logPreviewDebug("chrome.disposeSigkill", err)
        }
      }
      this.extraBlockedPorts.delete(cur.devtoolsPort)
      await fs
        .rm(cur.userDataDir, { recursive: true, force: true })
        .catch((err) => logPreviewDebug("chrome.disposeRmDataDir", err))
    }
    await this.runtime.dispose().catch((err) => logPreviewDebug("chrome.disposeRuntime", err))
  }
}

export class LazyChromiumHostService extends Context.Service<
  LazyChromiumHostService,
  LazyChromiumHost
>()("openagents/sandbox/LazyChromiumHostService") {
  static readonly layer = (opts: LazyChromiumHostOptions): Layer.Layer<LazyChromiumHostService> =>
    Layer.effect(
      LazyChromiumHostService,
      Effect.acquireRelease(
        Effect.sync(
          () =>
            new LazyChromiumHost(opts.extraBlockedPorts, opts.chromeBinOverride, {
              chromeUid: opts.chromeUid,
              chromeGid: opts.chromeGid,
              detectExecutable: opts.detectExecutable
            })
        ),
        (host) => Effect.promise(() => host.dispose()).pipe(Effect.ignore)
      )
    )
}
