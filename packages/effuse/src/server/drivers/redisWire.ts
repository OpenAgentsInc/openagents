/**
 * Zero-External-Dependency Pure `node:net` / `node:tls` RESP2 Redis Client (`#15086`).
 *
 * Supports `PING`, `GET`, `SET` (`NX`, `XX`, `EX`, `PX`), `DEL`, `RPUSH`, `LPOP`,
 * `LLEN`, `LRANGE`, `ZADD`, `ZRANGEBYSCORE`, `ZREM`, `INCR`, `PEXPIRE`, `EVAL`, and `FLUSHDB`.
 */
import * as net from "node:net"
import * as tls from "node:tls"
import { Effect, Schema } from "effect"

export class RedisWireError extends Schema.TaggedError<RedisWireError>()(
  "RedisWireError",
  {
    code: Schema.Literals([
      "connect_failed",
      "auth_failed",
      "protocol_error",
      "command_error",
      "socket_closed",
      "timeout"
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export type RespValue = string | number | null | ReadonlyArray<RespValue>

export interface RedisConnectionOptions {
  readonly url?: string | undefined
  readonly host?: string | undefined
  readonly port?: number | undefined
  readonly username?: string | undefined
  readonly password?: string | undefined
  readonly db?: number | undefined
  readonly tls?: boolean | undefined
  readonly connectTimeoutMs?: number | undefined
  readonly commandTimeoutMs?: number | undefined
}

export interface RedisSetOptions {
  readonly nx?: boolean | undefined
  readonly xx?: boolean | undefined
  readonly px?: number | undefined
  readonly ex?: number | undefined
}

interface ParsedRespFrame {
  readonly value: RespValue
  readonly bytesConsumed: number
}

function parseRespFrame(buf: Buffer, offset = 0): ParsedRespFrame | null {
  if (offset >= buf.length) return null
  const prefix = buf[offset]
  const lineEnd = buf.indexOf("\r\n", offset)
  if (lineEnd === -1) return null

  const headerText = buf.subarray(offset + 1, lineEnd).toString("utf8")
  const nextOffset = lineEnd + 2

  // '+' Simple String
  if (prefix === 0x2b) {
    return { value: headerText, bytesConsumed: nextOffset - offset }
  }

  // '-' Error (encoded as Error marker thrown by caller)
  if (prefix === 0x2d) {
    throw new RedisWireError({
      code: "command_error",
      message: headerText
    })
  }

  // ':' Integer
  if (prefix === 0x3a) {
    return { value: Number(headerText), bytesConsumed: nextOffset - offset }
  }

  // '$' Bulk String
  if (prefix === 0x24) {
    const byteLen = Number(headerText)
    if (byteLen === -1) {
      return { value: null, bytesConsumed: nextOffset - offset }
    }
    if (!Number.isInteger(byteLen) || byteLen < 0) {
      throw new RedisWireError({
        code: "protocol_error",
        message: `Invalid RESP2 bulk length: ${headerText}`
      })
    }
    const endOfBulk = nextOffset + byteLen + 2
    if (buf.length < endOfBulk) return null
    const str = buf.subarray(nextOffset, nextOffset + byteLen).toString("utf8")
    return { value: str, bytesConsumed: endOfBulk - offset }
  }

  // '*' Array
  if (prefix === 0x2a) {
    const count = Number(headerText)
    if (count === -1) {
      return { value: null, bytesConsumed: nextOffset - offset }
    }
    if (!Number.isInteger(count) || count < 0) {
      throw new RedisWireError({
        code: "protocol_error",
        message: `Invalid RESP2 array count: ${headerText}`
      })
    }
    const items: Array<RespValue> = []
    let cursor = nextOffset
    for (let i = 0; i < count; i++) {
      const elem = parseRespFrame(buf, cursor)
      if (elem === null) return null
      items.push(elem.value)
      cursor += elem.bytesConsumed
    }
    return { value: items, bytesConsumed: cursor - offset }
  }

  throw new RedisWireError({
    code: "protocol_error",
    message: `Unexpected RESP2 prefix byte: 0x${(prefix ?? 0).toString(16)}`
  })
}

export function encodeRespCommand(args: ReadonlyArray<string | number | Uint8Array>): Buffer {
  const chunks: Array<Buffer> = [Buffer.from(`*${args.length}\r\n`, "utf8")]
  for (const arg of args) {
    const payload =
      arg instanceof Uint8Array
        ? Buffer.from(arg.buffer, arg.byteOffset, arg.byteLength)
        : Buffer.from(String(arg), "utf8")
    chunks.push(Buffer.from(`$${payload.length}\r\n`, "utf8"), payload, Buffer.from("\r\n", "utf8"))
  }
  return Buffer.concat(chunks)
}

interface PendingRedisReply {
  readonly resolve: (value: RespValue) => void
  readonly reject: (err: RedisWireError) => void
  readonly timer: ReturnType<typeof setTimeout>
}

function normalizeRedisOptions(options: RedisConnectionOptions): {
  readonly host: string
  readonly port: number
  readonly username: string | undefined
  readonly password: string | undefined
  readonly db: number
  readonly useTls: boolean
  readonly connectTimeoutMs: number
  readonly commandTimeoutMs: number
} {
  let host = options.host ?? "127.0.0.1"
  let port = options.port ?? 6379
  let username = options.username
  let password = options.password
  let db = options.db ?? 0
  let useTls = options.tls ?? false

  if (options.url) {
    const parsed = new URL(options.url)
    useTls = parsed.protocol === "rediss:"
    if (parsed.hostname) host = parsed.hostname
    if (parsed.port) port = Number(parsed.port)
    if (parsed.username) username = decodeURIComponent(parsed.username)
    if (parsed.password) password = decodeURIComponent(parsed.password)
    const pathTrimmed = parsed.pathname.replace(/^\/+/, "")
    if (pathTrimmed.length > 0 && /^[0-9]+$/.test(pathTrimmed)) {
      db = Number(pathTrimmed)
    }
  }

  return {
    host,
    port,
    username,
    password,
    db,
    useTls,
    connectTimeoutMs: options.connectTimeoutMs ?? 5_000,
    commandTimeoutMs: options.commandTimeoutMs ?? 10_000
  }
}

const RELEASE_IF_OWNER_LUA =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end'

export class RedisWireClient {
  private readonly socket: net.Socket
  private readonly commandTimeoutMs: number
  private readonly pending: Array<PendingRedisReply> = []
  private recvBuffer: Buffer = Buffer.alloc(0)
  private closed = false

  private constructor(socket: net.Socket, commandTimeoutMs: number) {
    this.socket = socket
    this.commandTimeoutMs = commandTimeoutMs

    socket.on("data", (chunk: Buffer) => {
      this.recvBuffer =
        this.recvBuffer.length === 0 ? chunk : Buffer.concat([this.recvBuffer, chunk])
      this.drainFrames()
    })

    socket.on("error", (err) => {
      this.failAll(
        new RedisWireError({
          code: "socket_closed",
          message: `Redis socket error: ${err.message}`,
          cause: err
        })
      )
    })

    socket.on("close", () => {
      this.closed = true
      this.failAll(
        new RedisWireError({
          code: "socket_closed",
          message: "Redis connection closed unexpectedly."
        })
      )
    })
  }

  static connectPromise(options: RedisConnectionOptions = {}): Promise<RedisWireClient> {
    const cfg = normalizeRedisOptions(options)
    return new Promise<RedisWireClient>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          rawSocket.destroy()
          reject(
            new RedisWireError({
              code: "timeout",
              message: `Redis connect timed out after ${cfg.connectTimeoutMs}ms (${cfg.host}:${cfg.port})`
            })
          )
        }
      }, cfg.connectTimeoutMs)

      const onReady = async () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const client = new RedisWireClient(rawSocket, cfg.commandTimeoutMs)
        try {
          if (cfg.password !== undefined && cfg.password.length > 0) {
            if (cfg.username !== undefined && cfg.username.length > 0) {
              await client.sendRawPromise(["AUTH", cfg.username, cfg.password])
            } else {
              await client.sendRawPromise(["AUTH", cfg.password])
            }
          }
          if (cfg.db > 0) {
            await client.sendRawPromise(["SELECT", cfg.db])
          }
          resolve(client)
        } catch (err) {
          await client.closePromise()
          reject(
            err instanceof RedisWireError
              ? new RedisWireError({
                  code: "auth_failed",
                  message: err.message,
                  cause: err
                })
              : new RedisWireError({
                  code: "auth_failed",
                  message: `Redis AUTH/SELECT failed: ${String(err)}`,
                  cause: err
                })
          )
        }
      }

      const rawSocket: net.Socket = cfg.useTls
        ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host }, onReady)
        : net.createConnection({ host: cfg.host, port: cfg.port }, onReady)

      rawSocket.setNoDelay(true)
      rawSocket.once("error", (err) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(
            new RedisWireError({
              code: "connect_failed",
              message: `Failed connecting to Redis at ${cfg.host}:${cfg.port}: ${err.message}`,
              cause: err
            })
          )
        }
      })
    })
  }

  static connect(
    options: RedisConnectionOptions = {}
  ): Effect.Effect<RedisWireClient, RedisWireError> {
    return Effect.tryPromise({
      try: () => RedisWireClient.connectPromise(options),
      catch: (cause) =>
        cause instanceof RedisWireError
          ? cause
          : new RedisWireError({
              code: "connect_failed",
              message: `Redis connect failed: ${String(cause)}`,
              cause
            })
    })
  }

  private failAll(err: RedisWireError): void {
    while (this.pending.length > 0) {
      const waiter = this.pending.shift()!
      clearTimeout(waiter.timer)
      waiter.reject(err)
    }
  }

  private drainFrames(): void {
    while (this.pending.length > 0 && this.recvBuffer.length > 0) {
      try {
        const parsed = parseRespFrame(this.recvBuffer, 0)
        if (parsed === null) break
        this.recvBuffer = this.recvBuffer.subarray(parsed.bytesConsumed)
        const waiter = this.pending.shift()!
        clearTimeout(waiter.timer)
        waiter.resolve(parsed.value)
      } catch (err) {
        const wireErr =
          err instanceof RedisWireError
            ? err
            : new RedisWireError({
                code: "protocol_error",
                message: String(err),
                cause: err
              })
        if (wireErr.code === "command_error") {
          const lineEnd = this.recvBuffer.indexOf("\r\n")
          if (lineEnd !== -1) {
            this.recvBuffer = this.recvBuffer.subarray(lineEnd + 2)
          }
          const waiter = this.pending.shift()
          if (waiter) {
            clearTimeout(waiter.timer)
            waiter.reject(wireErr)
          }
          continue
        }
        this.socket.destroy()
        this.failAll(wireErr)
        break
      }
    }
  }

  sendRawPromise(args: ReadonlyArray<string | number | Uint8Array>): Promise<RespValue> {
    if (this.closed) {
      return Promise.reject(
        new RedisWireError({
          code: "socket_closed",
          message: "Cannot execute command on closed Redis connection."
        })
      )
    }
    const encoded = encodeRespCommand(args)
    return new Promise<RespValue>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.pending.indexOf(entry)
        if (idx >= 0) this.pending.splice(idx, 1)
        this.socket.destroy()
        reject(
          new RedisWireError({
            code: "timeout",
            message: `Redis command ${String(args[0] ?? "")} timed out after ${this.commandTimeoutMs}ms`
          })
        )
      }, this.commandTimeoutMs)

      const entry: PendingRedisReply = { resolve, reject, timer }
      this.pending.push(entry)
      this.socket.write(encoded, (writeErr) => {
        if (writeErr) {
          const idx = this.pending.indexOf(entry)
          if (idx >= 0) {
            this.pending.splice(idx, 1)
            clearTimeout(timer)
            reject(
              new RedisWireError({
                code: "socket_closed",
                message: `Redis socket write failed: ${writeErr.message}`,
                cause: writeErr
              })
            )
          }
        }
      })
    })
  }

  sendRaw(
    args: ReadonlyArray<string | number | Uint8Array>
  ): Effect.Effect<RespValue, RedisWireError> {
    return Effect.tryPromise({
      try: () => this.sendRawPromise(args),
      catch: (cause) =>
        cause instanceof RedisWireError
          ? cause
          : new RedisWireError({
              code: "command_error",
              message: String(cause),
              cause
            })
    })
  }

  ping(): Effect.Effect<string, RedisWireError> {
    return Effect.map(this.sendRaw(["PING"]), (v) => String(v ?? "PONG"))
  }

  get(key: string): Effect.Effect<string | null, RedisWireError> {
    return Effect.map(this.sendRaw(["GET", key]), (v) => (v === null ? null : String(v)))
  }

  set(
    key: string,
    value: string,
    options?: RedisSetOptions | undefined
  ): Effect.Effect<boolean, RedisWireError> {
    const args: Array<string | number> = ["SET", key, value]
    if (options?.ex !== undefined) args.push("EX", Math.max(1, Math.trunc(options.ex)))
    if (options?.px !== undefined) args.push("PX", Math.max(1, Math.trunc(options.px)))
    if (options?.nx) args.push("NX")
    if (options?.xx) args.push("XX")
    return Effect.map(this.sendRaw(args), (v) => v === "OK")
  }

  setNxPx(key: string, value: string, ttlMs: number): Effect.Effect<boolean, RedisWireError> {
    return this.set(key, value, { nx: true, px: ttlMs })
  }

  del(...keys: ReadonlyArray<string>): Effect.Effect<number, RedisWireError> {
    if (keys.length === 0) return Effect.succeed(0)
    return Effect.map(this.sendRaw(["DEL", ...keys]), (v) => Number(v ?? 0))
  }

  rpush(key: string, ...values: ReadonlyArray<string>): Effect.Effect<number, RedisWireError> {
    return Effect.map(this.sendRaw(["RPUSH", key, ...values]), (v) => Number(v ?? 0))
  }

  lpop(key: string): Effect.Effect<string | null, RedisWireError> {
    return Effect.map(this.sendRaw(["LPOP", key]), (v) => (v === null ? null : String(v)))
  }

  llen(key: string): Effect.Effect<number, RedisWireError> {
    return Effect.map(this.sendRaw(["LLEN", key]), (v) => Number(v ?? 0))
  }

  zadd(key: string, score: number, member: string): Effect.Effect<number, RedisWireError> {
    return Effect.map(this.sendRaw(["ZADD", key, score, member]), (v) => Number(v ?? 0))
  }

  zrangebyscore(
    key: string,
    min: number | "-inf",
    max: number | "+inf",
    limit?: { readonly offset: number; readonly count: number } | undefined
  ): Effect.Effect<ReadonlyArray<string>, RedisWireError> {
    const args: Array<string | number> = ["ZRANGEBYSCORE", key, min, max]
    if (limit) {
      args.push("LIMIT", limit.offset, limit.count)
    }
    return Effect.map(this.sendRaw(args), (v) =>
      Array.isArray(v) ? v.map((item) => String(item ?? "")) : []
    )
  }

  zrem(key: string, ...members: ReadonlyArray<string>): Effect.Effect<number, RedisWireError> {
    if (members.length === 0) return Effect.succeed(0)
    return Effect.map(this.sendRaw(["ZREM", key, ...members]), (v) => Number(v ?? 0))
  }

  incr(key: string): Effect.Effect<number, RedisWireError> {
    return Effect.map(this.sendRaw(["INCR", key]), (v) => Number(v ?? 0))
  }

  pexpire(key: string, ttlMs: number): Effect.Effect<boolean, RedisWireError> {
    return Effect.map(
      this.sendRaw(["PEXPIRE", key, Math.max(1, Math.trunc(ttlMs))]),
      (v) => Number(v ?? 0) === 1
    )
  }

  releaseLockIfOwner(key: string, ownerToken: string): Effect.Effect<boolean, RedisWireError> {
    return Effect.map(
      this.sendRaw(["EVAL", RELEASE_IF_OWNER_LUA, 1, key, ownerToken]),
      (v) => Number(v ?? 0) === 1
    )
  }

  flushDb(): Effect.Effect<void, RedisWireError> {
    return Effect.asVoid(this.sendRaw(["FLUSHDB"]))
  }

  closePromise(): Promise<void> {
    if (this.closed) return Promise.resolve()
    this.closed = true
    return new Promise<void>((resolve) => {
      this.socket.once("close", () => resolve())
      this.socket.end()
      setTimeout(() => {
        if (!this.socket.destroyed) this.socket.destroy()
        resolve()
      }, 100).unref()
    })
  }

  close(): Effect.Effect<void> {
    return Effect.promise(() => this.closePromise())
  }
}
